import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { workspaceFolders } from './create-native.mjs';
import { portableHistory, readConversation } from './portable-history.mjs';
import { pathKey } from './thread-index.mjs';

const chunkBytes = 384 * 1024;
const conversationLimit = 64 * 1024 * 1024;
const fail = message => Object.assign(new Error(message), { status: 409 });
const validClients = ['codex', 'kimi', 'antigravity'];
const skipAlways = /^(\.ssh|\.gnupg|\.aws|\.kimi|\.codex|\.morai|\.gemini|auth\.json|id_rsa|id_ed25519)$/i;
const skipNormally = /^(\.git|node_modules|\.venv|\.env(?:\..*)?|.*\.(?:pem|pfx|key|keystore|jks))$/i;
const inside = (root, path) => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};
function segment(value) {
  if (typeof value !== 'string' || !value || value.length > 240 || /[\\/:*?"<>|\p{Cc}]|[. ]$/u.test(value) ||
      /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(value)) throw fail('文件名无法在目标电脑上安全创建。');
  return value;
}
function safePath(root, name) {
  if (typeof name !== 'string' || name.length > 4096) throw fail('文件路径无效。');
  const parts = name.split('/').map(segment);
  if (parts.some(part => skipAlways.test(part))) throw fail('不能导入登录目录或凭证。');
  return join(root, ...parts);
}
async function manifest(root, includeExtra, privateDirs) {
  const entries = [];
  let skipped = 0;
  let bytes = 0;
  async function walk(dir, prefix) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const name = prefix + item.name;
      const path = join(dir, item.name);
      if (item.isSymbolicLink() || skipAlways.test(item.name) || !includeExtra && skipNormally.test(item.name) ||
          privateDirs.some(dir => inside(dir, path)) || !(item.isFile() || item.isDirectory())) {
        skipped++;
        continue;
      }
      segment(item.name);
      if (item.isDirectory()) {
        entries.push({ kind: 'dir', name });
        await walk(path, name + '/');
      } else {
        const stat = await lstat(path);
        entries.push({ kind: 'file', name, size: stat.size, mtime: stat.mtimeMs, mode: stat.mode & 0o111 });
        bytes += stat.size;
      }
    }
  }
  await walk(root, '');
  return { entries, skipped, bytes };
}
async function* records(job) {
  for (const thread of job.threads) {
    const history = portableHistory(await readConversation(job.provider, thread.id));
    const data = Buffer.from(JSON.stringify({ title: thread.title, history, folder: thread.folder }));
    if (data.length > conversationLimit) throw fail('单条会话记录超过 64 MB。');
    yield* encode({ kind: 'thread', name: randomUUID(), size: data.length }, [data]);
  }
  for (const item of job.files) {
    const { name, size, mode, kind } = item;
    if (kind === 'dir') { yield { name, kind }; continue; }
    const path = safePath(job.root, name);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size !== size || stat.mtimeMs !== item.mtime || await realpath(path) !== path) {
      throw fail('传输期间文件发生变化，请重新复制。');
    }
    yield* encode({ name, size, mode, kind }, createReadStream(path, { highWaterMark: chunkBytes }));
    if ((await lstat(path)).mtimeMs !== item.mtime) throw fail('源文件已更新，请重新复制。');
  }
}
async function* encode(header, source) {
  const hash = createHash('sha256');
  let offset = 0;
  for await (const buffer of source) {
    for (let pos = 0; pos < buffer.length; pos += chunkBytes) {
      const part = buffer.subarray(pos, pos + chunkBytes);
      hash.update(part);
      yield { ...header, offset, data: part.toString('base64') };
      offset += part.length;
    }
  }
  if (offset !== header.size) throw fail('源文件大小发生变化。');
  yield { ...header, offset, hash: hash.digest('hex') };
}
async function batch(job) {
  const parts = [];
  let length = 0;
  while (parts.length < 256 && length < 490000) {
    const next = await job.reader.next();
    if (next.done) return { parts, done: true };
    length += (next.value.data?.length ?? 0) + next.value.name.length * 4 + 192;
    parts.push(next.value);
  }
  return { parts, done: false };
}

async function receive(job, part) {
  const { kind, name, size, data, offset, hash, mode } = part;
  const message = kind === 'thread';
  if (!message && !job.withFiles) throw fail('此次只允许复制会话。');
  if (kind === 'dir') {
    if (job.pending) throw fail('上一文件传输未完成。');
    const dir = safePath(job.stage, name);
    if (await realpath(dirname(dir)) !== dirname(dir)) throw fail('目录无效。');
    await mkdir(dir);
    return;
  }
  if (!['thread', 'file'].includes(kind) || !Number.isSafeInteger(size) || size < 0 ||
      message && size > conversationLimit) throw fail('传输记录无效。');
  if (!job.pending) {
    const path = message ? join(job.notes, randomUUID() + '.json') : safePath(job.stage, name);
    if (await realpath(dirname(path)) !== dirname(path)) throw fail('目标路径已变更。');
    const file = await open(path, 'wx', mode && !message ? 0o755 : 0o600);
    job.pending = { kind, name, size, file, path, offset: 0, hash: createHash('sha256') };
  }
  const current = job.pending;
  if (current.kind !== kind || current.name !== name || current.size !== size || current.offset !== offset) throw fail('分块顺序异常。');
  if (hash) {
    if (offset !== size || current.hash.digest('hex') !== hash) throw fail('文件校验失败。');
    await current.file.close();
    job.pending = null;
    if (message) {
      const value = JSON.parse(await readFile(current.path, 'utf8'));
      const history = portableHistory(value.history);
      const title = String(value.title || '接收的会话').slice(0, 80);
      const folder = value.folder && job.withFiles ? value.folder : '';
      if (folder) safePath(job.stage, folder);
      job.conversations.push({ title, folder, history });
      await writeFile(current.path, JSON.stringify({ title, folder, history }));
    } else job.fileCount++;
    return;
  }
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || offset + bytes.length > size) throw fail('分块长度无效。');
  await current.file.writeFile(bytes);
  current.hash.update(bytes);
  current.offset += bytes.length;
  if (!message) job.bytes += bytes.length;
}

export function createWorkspaceCopy({ machineId, source, targets, register, privateDirs = [] }) {
  const jobs = new Map();
  const protectedPaths = privateDirs.filter(Boolean).map(path => resolve(path));
  async function discard(job) {
    jobs.delete(job.id);
    clearTimeout(job.timer);
    await job.reader?.return().catch(() => {});
    await job.pending?.file.close().catch(() => {});
    if (job.stage) await rm(job.stage, { recursive: true, force: true, maxRetries: 3 });
  }
  function touch(job) {
    clearTimeout(job.timer);
    job.timer = setTimeout(() => { if (!job.busy) void discard(job).catch(() => {}); }, 10 * 60_000).unref();
  }
  function start(info) {
    const job = { ...info, id: randomUUID(), seq: 0 };
    jobs.set(job.id, job);
    touch(job);
    return job;
  }
  async function prepare(body) {
    const provider = source(body.agent);
    if (!provider || !validClients.includes(provider.client)) throw fail('当前客户端不支持跨电脑复制。');
    const index = await provider.listThreads();
    const single = body.threadId && index.threads.find(t => t.id === body.threadId);
    const key = single ? single.workspaceId : body.workspaceId;
    const ws = index.workspaces.find(w => w.id === key || w.aliases?.includes(key));
    if (body.threadId ? !single : !ws) throw fail('未找到对应的会话或工作区。');
    const selected = single ? [single] : index.threads.filter(t => t.workspaceId === ws.id || ws.aliases?.includes(t.workspaceId));
    if (!selected.length && !body.withFiles) throw fail('工作区内没有会话。');
    const threads = selected.map(row => {
      if (row.running || row.pending) throw fail('请先结束运行中的会话和待处理审批。');
      return { id: row.id, title: row.title, cwd: provider.findThread(row.id)?.cwd };
    });
    const path = (single && threads[0].cwd) || ws?.path;
    const root = body.withFiles && path ? await realpath(path) : '';
    if (body.withFiles && (!root || root === parse(root).root || pathKey(root) === pathKey(homedir()) ||
        protectedPaths.some(p => inside(p, root)))) throw fail('请选择具体的项目文件夹，不能复制系统、登录或用户根目录。');
    if (root) for (const row of threads) {
      if (!row.cwd) continue;
      const cwd = await realpath(row.cwd);
      if (!inside(root, cwd)) throw fail('该工作区包含多个项目根目录，请分别复制相应会话。');
      row.folder = relative(root, cwd).split(sep).join('/');
    }
    const { entries, skipped, bytes } = root ? await manifest(root, body.includeExtra === true, protectedPaths)
      : { entries: [], skipped: 0, bytes: 0 };
    const job = start({ root, provider, threads, files: entries });
    job.reader = records(job);
    return { id: job.id, machineId, client: provider.client, root, name: basename(root) || ws?.name || 'MORAI',
      threads: threads.length, withFiles: !!root, skipped, bytes, files: entries.filter(e => e.kind === 'file').length };
  }
  async function begin(body) {
    const meta = body.meta;
    if (!meta?.machineId || meta.machineId === machineId || !targets(meta.client).some(t => t.id === body.agent)) {
      throw fail('请选择另一台已配对电脑上可用的同类客户端。');
    }
    if (!isAbsolute(body.directory || '')) throw fail('请选择目标电脑上的绝对路径。');
    const parent = await realpath(body.directory);
    if (protectedPaths.some(dir => inside(dir, parent))) throw fail('不能写入 MORAI 或客户端数据目录。');
    const withFiles = meta.withFiles === true;
    const dest = join(parent, withFiles ? segment(body.name) : 'MORAI-会话-' + randomUUID().slice(0, 8));
    if (existsSync(dest)) throw fail('目标已存在，请修改项目文件夹名称。');
    const stage = await mkdtemp(join(parent, '.morai-receive-'));
    const job = start({ parent, stage, dest, withFiles, meta, agent: body.agent, conversations: [], bytes: 0, fileCount: 0 });
    try {
      job.notes = withFiles ? join(stage, '.morai-conversations-' + randomUUID().slice(0, 8)) : stage;
      if (withFiles) await mkdir(job.notes);
      return { id: job.id, dest };
    } catch (error) { await discard(job); throw error; }
  }
  async function finish(job) {
    const { meta, parent, dest, stage, withFiles, conversations } = job;
    if (job.pending || meta.threads !== conversations.length || meta.files !== job.fileCount || meta.bytes !== job.bytes) {
      throw fail('文件或会话数不匹配，已停止导入。');
    }
    for (const row of conversations) {
      const dir = row.folder ? safePath(stage, row.folder) : stage;
      if (!(await lstat(dir)).isDirectory()) throw fail('项目中的会话目录不存在。');
      row.cwd = withFiles ? join(dest, row.folder) : parent;
    }
    if (existsSync(dest) || await realpath(parent) !== parent) throw fail('目标目录发生变化，已停止导入。');
    await rename(stage, dest);
    job.stage = undefined;
    const result = await register(meta.client, job.agent, conversations, withFiles ? dest : parent);
    return { ok: true, dest, ...result };
  }
  async function request(action, input) {
    if (action === 'targets') return { machineId, agents: validClients.includes(input.client) ? targets(input.client) : [] };
    if (action === 'folders') return workspaceFolders(input.path);
    if (action === 'prepare') return prepare(input);
    if (action === 'begin') return begin(input);
    const job = jobs.get(input.id);
    if (!job || job.busy) throw fail('传输已过期或正在处理，请重试。');
    if (action === 'cancel') { await discard(job); return { ok: true }; }
    if (input.seq !== job.seq) throw fail('传输顺序异常。');
    job.busy = true;
    try {
      let value;
      if (action === 'read' && job.reader) {
        value = await batch(job);
        if (value.done) await discard(job);
      } else if (action === 'write' && job.stage && Array.isArray(input.parts)) {
        for (const part of input.parts) await receive(job, part);
        value = { ok: true, bytes: job.bytes };
        if (input.done === true) { value = await finish(job); await discard(job); }
      } else throw fail('无效的复制操作。');
      job.seq++;
      return value;
    } catch (error) {
      await discard(job);
      throw error;
    } finally {
      job.busy = false;
      if (jobs.has(job.id)) touch(job);
    }
  }
  return { request, close: () => Promise.allSettled([...jobs.values()].map(discard)) };
}
