import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, statfs, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { workspaceFolders } from './create-native.mjs';
import { portableHistory, readConversation } from './portable-history.mjs';
import { copyMetadata, copySource } from './conversation-import.mjs';
import { pathKey } from './thread-index.mjs';
import { diffEntries, reviewChoices, selectPlan, summarizePlan } from './workspace-copy-plan.mjs';
import { conversationDigest, createCopyReceipts, fileDigest } from './workspace-copy-recovery.mjs';
import {
  compressMaybeAsync,
  createLanReceiverServer,
  decompressPayloadAsync,
  probeLanEndpoint,
  pushOverLan
} from './workspace-copy-stream.mjs';

const chunkBytes = 384 * 1024;
const compressedChunkBytes = 512 * 1024;
const conversationLimit = 64 * 1024 * 1024;
const fail = message => Object.assign(new Error(message), { status: 409 });
const validClients = ['codex', 'kimi', 'antigravity'];
const skipAlways = /^(\.ssh|\.gnupg|\.aws|\.kimi|\.codex|\.morai(?:-.*)?|\.gemini|auth\.json|id_rsa|id_ed25519)$/i;
const skipSecrets = /^(\.env(?:\..*)?|.*\.(?:pem|pfx|key|keystore|jks))$/i;
const skipBuildAndDeps = /^(node_modules|\.venv|venv|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.next|\.nuxt|\.svelte-kit|\.turbo|\.parcel-cache|\.cache|coverage|\.gradle|DerivedData|Pods|\.DS_Store|Thumbs\.db|.*\.pyc)$/i;
const yieldTick = () => new Promise(resolve => setImmediate(resolve));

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

async function estimateSkippedDir(dir, budget) {
  let bytes = 0;
  async function walk(current) {
    if (budget.steps-- <= 0) return;
    if (budget.steps % 400 === 0) await yieldTick();
    let list;
    try { list = await readdir(current, { withFileTypes: true }); } catch { return; }
    for (const item of list) {
      if (budget.steps <= 0) return;
      const full = join(current, item.name);
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) {
        await walk(full);
      } else if (item.isFile()) {
        const stat = await lstat(full).catch(() => null);
        if (stat) bytes += stat.size;
      }
    }
  }
  await walk(dir);
  return bytes;
}

async function manifest(root, { includeBuild = false, includeSecrets = false, includeGit = false } = {}, privateDirs = []) {
  const entries = [];
  let skipped = 0;
  let skippedBytes = 0;
  let bytes = 0;
  let scanned = 0;
  const skipBudget = { steps: 6000 };

  async function walk(dir, prefix, inGit = false) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (++scanned % 500 === 0) await yieldTick();
      const name = prefix + item.name;
      const path = join(dir, item.name);
      const isPrivate = privateDirs.some(p => inside(p, path));
      const gitEntry = item.name.toLowerCase() === '.git';
      const blocked = item.isSymbolicLink()
        || skipAlways.test(item.name)
        || (gitEntry && !includeGit)
        || (!inGit && !includeBuild && skipBuildAndDeps.test(item.name))
        || (!inGit && !includeSecrets && skipSecrets.test(item.name))
        || isPrivate
        || !(item.isFile() || item.isDirectory());

      if (blocked) {
        skipped++;
        if (!item.isSymbolicLink() && !isPrivate) {
          if (item.isDirectory()) {
            skippedBytes += await estimateSkippedDir(path, skipBudget);
          } else if (item.isFile()) {
            const stat = await lstat(path).catch(() => null);
            if (stat) skippedBytes += stat.size;
          }
        }
        continue;
      }
      segment(item.name);
      if (item.isDirectory()) {
        entries.push({ kind: 'dir', name });
        await walk(path, name + '/', inGit || gitEntry);
      } else {
        const stat = await lstat(path);
        if (gitEntry) {
          const gitDir = stat.size < 8192 && /^gitdir:\s*(.+)$/im.exec(await readFile(path, 'utf8'))?.[1]?.trim();
          const target = gitDir && !isAbsolute(gitDir) && await realpath(resolve(dir, gitDir)).catch(() => '');
          if (!target || !inside(root, target)) {
            throw fail('此 Git 工作树的仓库位于项目外或不可用，请改用主仓库或取消勾选 Git。');
          }
        }
        entries.push({ kind: 'file', name, size: stat.size, mtime: stat.mtimeMs, mode: stat.mode & 0o111 });
        bytes += stat.size;
      }
    }
  }
  await walk(root, '');
  return { entries, skipped, skippedBytes, bytes };
}

async function* records(job) {
  const sizePerChunk = job.compress ? compressedChunkBytes : chunkBytes;
  if (job.threads.length) {
    const readAll = async session => {
      const list = [];
      for (const thread of job.threads) {
        const history = portableHistory(await readConversation(job.provider, thread.id, undefined, { session }));
        const data = Buffer.from(JSON.stringify({
          title: thread.title,
          copySource: copySource(job.sourceMeta, thread.id),
          history,
          folder: thread.folder,
          sourceClient: job.provider.client
        }));
        if (data.length > conversationLimit) throw fail('单条会话记录超过 64 MB。');
        list.push(data);
      }
      return list;
    };
    const payloads = typeof job.provider?.withHistorySession === 'function'
      ? await job.provider.withHistorySession(readAll)
      : await readAll(null);
    for (const data of payloads) {
      yield* encode({ kind: 'thread', name: randomUUID(), size: data.length }, [data], sizePerChunk, job.compress);
    }
  }
  for (const item of job.files) {
    const { name, size, mode, mtime, kind } = item;
    if (kind === 'dir') { yield { name, kind }; continue; }
    const path = safePath(job.root, name);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size !== size || stat.mtimeMs !== item.mtime || await realpath(path) !== path) {
      throw fail('传输期间文件发生变化，请重新复制。');
    }
    yield* encode({ name, size, mode, mtime, kind }, createReadStream(path, { highWaterMark: sizePerChunk }), sizePerChunk, job.compress);
    if ((await lstat(path)).mtimeMs !== item.mtime) throw fail('源文件已更新，请重新复制。');
  }
}

async function* encode(header, source, sizePerChunk = chunkBytes, compress = false) {
  const hash = createHash('sha256');
  let offset = 0;
  for await (const buffer of source) {
    for (let pos = 0; pos < buffer.length; pos += sizePerChunk) {
      const part = buffer.subarray(pos, pos + sizePerChunk);
      hash.update(part);
      if (compress) {
        const { codec, payload } = await compressMaybeAsync(part, header.kind === 'thread' ? 'thread.json' : header.name);
        yield codec === 'gzip'
          ? { ...header, offset, codec: 'gzip', data: payload.toString('base64') }
          : { ...header, offset, data: payload.toString('base64') };
      } else {
        yield { ...header, offset, data: part.toString('base64') };
      }
      offset += part.length;
    }
  }
  if (offset !== header.size) throw fail('源文件大小发生变化。');
  yield { ...header, offset, hash: hash.digest('hex') };
}

async function batch(job) {
  const parts = [];
  let length = 0;
  const maxBatchLength = job.compress ? 1200000 : 490000;
  while (parts.length < 256 && length < maxBatchLength) {
    const next = await job.reader.next();
    if (next.done) return { parts, done: true };
    length += (next.value.data?.length ?? 0) + next.value.name.length * 4 + 192;
    parts.push(next.value);
  }
  return { parts, done: false };
}

async function receive(job, part) {
  const { kind, name, size, data, offset, hash, mode, mtime, codec } = part;
  const message = kind === 'thread';
  if (!message && !job.withFiles) throw fail('此次只允许复制会话。');
  if (kind === 'dir') {
    if (job.pending) throw fail('上一文件传输未完成。');
    const dir = safePath(job.stage, name);
    if (await realpath(dirname(dir)) !== dirname(dir)) throw fail('目录无效。');
    await mkdir(dir, { recursive: true });
    return;
  }
  if (!['thread', 'file'].includes(kind) || !Number.isSafeInteger(size) || size < 0 ||
      message && size > conversationLimit) throw fail('传输记录无效。');
  if (!job.pending) {
    const path = message ? join(job.notes, randomUUID() + '.json') : safePath(job.stage, name);
    await mkdir(dirname(path), { recursive: true });
    if (await realpath(dirname(path)) !== dirname(path)) throw fail('目标路径已变更。');
    const file = await open(path, 'wx', mode && !message ? 0o755 : 0o600);
    job.pending = { kind, name, size, mtime, file, path, offset: 0, hash: createHash('sha256') };
  }
  const current = job.pending;
  if (current.kind !== kind || current.name !== name || current.size !== size || current.offset !== offset) throw fail('分块顺序异常。');
  if (hash) {
    if (offset !== size || current.hash.digest('hex') !== hash) throw fail('文件校验失败。');
    await current.file.close();
    if (!message && Number.isFinite(current.mtime) && current.mtime > 0) {
      const dt = new Date(current.mtime);
      await utimes(current.path, dt, dt).catch(() => {});
    }
    job.pending = null;
    if (message) {
      const value = JSON.parse(await readFile(current.path, 'utf8'));
      const history = portableHistory(value.history);
      const title = String(value.title || '接收的会话').slice(0, 80);
      const folder = value.folder && (job.withFiles || job.sessionSync) ? value.folder : '';
      if (folder) safePath(job.stage, folder);
      job.conversations.push({ title, folder, history, ...copyMetadata(job, value) });
      await writeFile(current.path, JSON.stringify({ title, folder, history }));
    } else job.fileCount++;
    return;
  }
  const rawBytes = Buffer.from(data, 'base64');
  const bytes = codec === 'gzip' ? await decompressPayloadAsync(rawBytes, 'gzip') : rawBytes;
  if (!bytes.length || offset + bytes.length > size) throw fail('分块长度无效。');
  await current.file.writeFile(bytes);
  current.hash.update(bytes);
  current.offset += bytes.length;
  if (!message) job.bytes += bytes.length;
}

async function mergeStageIntoDest(stage, dest, excludeDirName = '') {
  async function walk(srcDir, dstDir) {
    await mkdir(dstDir, { recursive: true });
    if (await realpath(dstDir) !== dstDir) throw fail('目标目录发生变化或指向链接，已停止同步。');
    for (const item of await readdir(srcDir, { withFileTypes: true })) {
      if (srcDir === stage && (item.name === '.morai-resume.json' || (excludeDirName && item.name === excludeDirName))) {
        continue;
      }
      const srcPath = join(srcDir, item.name);
      const dstPath = join(dstDir, item.name);
      if (item.isDirectory()) {
        await walk(srcPath, dstPath);
      } else if (item.isFile()) {
        const st = await lstat(srcPath);
        await rename(srcPath, dstPath);
        const dt = new Date(st.mtimeMs);
        await utimes(dstPath, dt, dt).catch(() => {});
      }
    }
  }
  await walk(stage, dest);
}

function validateProjectRoot(root, protectedPaths) {
  if (!root || root === parse(root).root || pathKey(root) === pathKey(homedir()) ||
      protectedPaths.some(p => inside(p, root))) {
    throw fail('请选择具体的项目文件夹，不能复制或同步系统、登录或用户根目录。');
  }
}
function formatMiB(bytes) {
  return (bytes / 1048576).toFixed(1) + ' MB';
}

async function checkDiskSpace(parent, neededBytes) {
  if (!neededBytes || neededBytes <= 0) return;
  const stats = await statfs(parent).catch(() => null);
  if (!stats || !Number.isFinite(stats.bavail) || !Number.isFinite(stats.bsize)) return;
  const available = stats.bavail * stats.bsize;
  const required = Math.ceil(neededBytes * 1.05) + 32 * 1024 * 1024;
  if (available < required) {
    throw fail(`目标磁盘剩余空间不足（约需 ${formatMiB(required)}，当前仅剩 ${formatMiB(available)}）。`);
  }
}

export function createWorkspaceCopy({ machineId, source, targets, register, received, dataDir, privateDirs = [], lanBindHost = '0.0.0.0' }) {
  const jobs = new Map();
  const receipts = createCopyReceipts(dataDir, machineId);
  const protectedPaths = privateDirs.filter(Boolean).map(path => resolve(path));

  function listTargets(client, all = false) {
    if (all || !client) {
      const raw = targets(null) || [];
      if (raw.length) return raw;
      const merged = [];
      const seen = new Set();
      for (const c of validClients) {
        for (const item of targets(c) || []) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          merged.push({ ...item, client: item.client || c });
        }
      }
      return merged;
    }
    return (targets(client) || []).map(item => ({ ...item, client: item.client || client }));
  }

  async function discard(job, { keepResult = false } = {}) {
    if (!keepResult) jobs.delete(job.id);
    clearTimeout(job.timer);
    job.pushAbort?.abort();
    await job.reader?.return().catch(() => {});
    await job.pending?.file.close().catch(() => {});
    if (job.lanServer) {
      const srv = job.lanServer;
      job.lanServer = undefined;
      await srv.close().catch(() => {});
    }
    if (job.stage) {
      const stageDir = job.stage;
      job.stage = undefined;
      await rm(stageDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }

  function touch(job) {
    clearTimeout(job.timer);
    const ttl = (job.pushing || job.review || job.peerId ? 30 : 10) * 60_000;
    job.timer = setTimeout(() => { if (!job.busy && !job.pushing) void discard(job).catch(() => {}); }, ttl).unref();
  }

  function start(info) {
    const job = { ...info, id: randomUUID(), seq: 0 };
    jobs.set(job.id, job);
    touch(job);
    return job;
  }

  async function scanDir(body) {
    if (!isAbsolute(body.directory || '')) throw fail('请提供绝对路径。');
    const root = await realpath(body.directory);
    validateProjectRoot(root, protectedPaths);
    const includeExtra = body.includeExtra === true;
    const includeBuild = includeExtra || body.includeBuild === true;
    const includeSecrets = includeExtra || body.includeSecrets === true;
    const scanned = await manifest(root, { includeBuild, includeSecrets }, protectedPaths);
    return {
      ok: true,
      machineId,
      root,
      entries: body.compact === true
        ? scanned.entries.map(e => e.kind === 'dir' ? [e.name] : [e.name, e.size, Math.trunc(e.mtime)])
        : scanned.entries.map(e => e.kind === 'dir' ? { kind: 'dir', name: e.name } : { kind: 'file', name: e.name, size: e.size, mtime: e.mtime }),
      files: scanned.entries.filter(e => e.kind === 'file').length,
      bytes: scanned.bytes,
      skipped: scanned.skipped,
      skippedBytes: scanned.skippedBytes
    };
  }

  async function prepare(body) {
    const isSyncDir = body.sync === true && Boolean(body.sourceDir);
    const sync = isSyncDir || Array.isArray(body.targetEntries);
    const review = body.review === true;
    if (sync && body.includeGit) throw fail('增量同步不能合并 Git 内部文件，请使用 Git 同步提交历史。');
    let provider = null;
    let threads = [];
    let root = '';
    let resolvedSourcePath = '';
    let wsName = '';

    if (isSyncDir) {
      if (!isAbsolute(body.sourceDir || '')) throw fail('请提供有效的源项目目录路径。');
      root = await realpath(body.sourceDir);
      validateProjectRoot(root, protectedPaths);
      resolvedSourcePath = root;
      wsName = basename(root) || 'MORAI';
    } else {
      provider = source(body.agent);
      if (!provider || !validClients.includes(provider.client)) throw fail('当前客户端不支持跨电脑或跨客户端复制。');
      const index = await provider.listThreads({ overview: body.withThreads !== false });
      const single = body.threadId && index.threads.find(t => t.id === body.threadId);
      const key = single ? single.workspaceId : body.workspaceId;
      const ws = index.workspaces.find(w => w.id === key || w.aliases?.includes(key));
      if (body.threadId ? !single : !ws) throw fail('未找到对应的会话或工作区。');
      const withThreads = body.withThreads !== false;
      const selected = withThreads
        ? (single ? [single] : index.threads.filter(t => t.workspaceId === ws.id || ws.aliases?.includes(t.workspaceId)))
        : [];
      if (!selected.length && !body.withFiles) throw fail('工作区内没有会话。');
      threads = selected.map(row => {
        if (row.running || row.pending) {
          if (!review || single) throw fail('请先结束运行中的会话和待处理审批。');
          return { id: row.id, title: row.title, blocked: row.pending ? '待处理' : '运行中' };
        }
        return { id: row.id, title: row.title, cwd: row.cwd || provider.findThread(row.id)?.cwd };
      });
      const sourcePath = (single && (threads[0]?.cwd || single.cwd || provider.findThread(single.id)?.cwd)) || ws?.path || '';
      root = body.withFiles && sourcePath ? await realpath(sourcePath) : '';
      resolvedSourcePath = sourcePath ? await realpath(sourcePath).catch(() => sourcePath) : '';
      wsName = ws?.name || '';
      if (body.withFiles) validateProjectRoot(root, protectedPaths);
      const folderRoot = root || (body.sessionSync && body.keepFolders && resolvedSourcePath);
      if (folderRoot) for (const row of threads) {
        if (!row.cwd) continue;
        const cwd = await realpath(row.cwd).catch(() => '');
        if (!cwd || !inside(folderRoot, cwd)) {
          if (!review || single) throw fail('会话目录不可用或不在项目内，请分别复制相应会话。');
          row.blocked = '目录不可用或不在项目内';
          continue;
        }
        row.folder = relative(folderRoot, cwd).split(sep).join('/');
      }
    }

    const includeExtra = body.includeExtra === true;
    const includeBuild = includeExtra || body.includeBuild === true;
    const includeSecrets = includeExtra || body.includeSecrets === true;
    const includeGit = !sync && body.includeGit === true;
    const scanned = root
      ? await manifest(root, { includeBuild, includeSecrets, includeGit }, protectedPaths)
      : { entries: [], skipped: 0, skippedBytes: 0 };

    const { entries, unchangedFiles, unchangedBytes } = sync
      ? diffEntries(scanned.entries, body.targetEntries || [])
      : { entries: scanned.entries, unchangedFiles: 0, unchangedBytes: 0 };
    const sourceMeta = {
      machineId,
      sessionSync: body.sessionSync === true,
      resumeVersion: 1,
      agent: body.agent || '',
      client: provider?.client || body.client || 'codex',
      root: root || resolvedSourcePath,
      name: basename(root || resolvedSourcePath) || wsName || 'MORAI',
      withFiles: !!root,
      sync,
      skipped: scanned.skipped,
      skippedBytes: scanned.skippedBytes,
      unchangedFiles,
      unchangedBytes
    };
    const info = {
      root, provider, agent: body.agent || '', threads: threads.filter(row => !row.blocked),
      files: entries, sync, sourceMeta, review, compress: body.compress === true
    };
    if (!review) {
      const plan = selectPlan(info, body.selection);
      return finalize(start(info), plan);
    }
    const job = start(info);
    return {
      id: job.id, ...sourceMeta, ...summarizePlan(job.threads, entries, sync),
      choices: reviewChoices(threads, entries, sync)
    };
  }

  function finalize(job, { threads, files, summary }) {
    job.review = false;
    job.threads = threads;
    if (threads.length && threads.every(row => job.provider?.isImported?.(row.id))) {
      // A portable-only workspace needs no native history process or login.
      job.provider = { ...job.provider, withHistorySession: undefined };
    }
    job.files = files;
    job.progress = { phase: 'prepared', bytes: 0, totalBytes: summary.bytes, files: 0, totalFiles: summary.files };
    job.reader = records(job);
    touch(job);
    return { id: job.id, ...job.sourceMeta, ...summary };
  }

  async function proofFor(job) {
    if (!job.reader || !job.root || job.sync || job.seq || !job.threads.length) throw fail('当前任务无法核对旧副本。');
    const read = async session => {
      const digests = [];
      for (const thread of job.threads) {
        const history = portableHistory(await readConversation(job.provider, thread.id, undefined, { session }));
        digests.push(conversationDigest(thread.title, thread.folder, history));
      }
      return digests.sort();
    };
    const conversations = job.provider.withHistorySession ? await job.provider.withHistorySession(read) : await read();
    return { conversations, files: await fileDigest(job.root, job.files, safePath) };
  }

  async function verifyExisting(body) {
    const { meta, proof } = body;
    const conflict = () => fail('目标已存在，未能核对为同一份已接收项目。已保留原目录，请检查接收端或另选名称。');
    if (!meta?.withFiles || meta.sync || !meta.threads || !isAbsolute(body.directory || '') ||
        !Array.isArray(proof?.conversations) || proof.conversations.length !== meta.threads || !proof.files) throw conflict();
    const target = listTargets(null, true).find(item => item.id === body.agent);
    const inbox = target && received?.(target.client || meta.client, body.agent);
    if (!inbox?.importedHistory) throw conflict();
    const parent = await realpath(body.directory);
    const dest = join(parent, segment(body.name));
    validateProjectRoot(dest, protectedPaths);
    if (await realpath(dest).catch(() => '') !== dest) throw conflict();
    const ids = [], conversations = [];
    for (const { id } of (await inbox.listThreads()).threads) {
      const row = inbox.findThread(id);
      if (!row?.history || (inbox.id !== body.agent && row.accountId !== body.agent) || !inside(dest, row.cwd)) continue;
      const folder = relative(dest, row.cwd).split(sep).join('/');
      conversations.push(conversationDigest(row.title, folder, inbox.importedHistory(id)));
      ids.push(id);
    }
    if (ids.length !== meta.threads || conversations.sort().some((value, i) => value !== proof.conversations[i])) throw conflict();
    const scan = await manifest(dest, {
      includeGit: Boolean(meta.gitFiles), includeBuild: body.includeBuild === true, includeSecrets: body.includeSecrets === true
    }, protectedPaths);
    if (scan.bytes !== meta.bytes || scan.entries.filter(f => f.kind === 'file').length !== meta.files ||
        await fileDigest(dest, scan.entries, safePath) !== proof.files) throw conflict();
    return { ok: true, verified: true, dest, ids, label: target.label, agent: body.agent, targetClient: inbox.client };
  }

  async function begin(body) {
    const meta = body.meta;
    const sameMachine = body.sameMachine === true;
    const syncMode = body.syncMode === 'incremental' ? 'incremental' : 'create';
    if (!meta?.machineId) throw fail('请选择另一台已配对电脑上可用的客户端。');
    if (meta.machineId === machineId) {
      if (!sameMachine) throw fail('请选择另一台已配对电脑上可用的同类客户端。');
      if (meta.withFiles === true) throw fail('本机转移会话无需复制项目文件，请选择“仅复制会话”。');
      if (meta.agent && meta.agent === body.agent) throw fail('本机转移请选择不同的目标客户端或账号。');
    } else if (sameMachine) throw fail('本机转移的源电脑与接收电脑不一致。');

    let targetClient = meta.client || 'codex';
    if (syncMode !== 'incremental' || (meta.threads || 0) > 0) {
      const availableTargets = listTargets(null, true);
      const chosen = availableTargets.find(t => t.id === body.agent)
        || listTargets(meta.client, false).find(t => t.id === body.agent);
      if (!chosen) throw fail('目标电脑上未找到所选的接手客户端或账号。');
      targetClient = chosen.client || meta.client;
      if (!validClients.includes(targetClient)) throw fail('目标客户端不支持接手会话。');
    }

    if (!isAbsolute(body.directory || '')) throw fail('请选择目标电脑上的绝对路径。');
    const parent = await realpath(body.directory);
    if (protectedPaths.some(dir => inside(dir, parent))) throw fail('不能写入 MORAI 或客户端数据目录。');
    if (!(await lstat(parent)).isDirectory()) throw fail('请选择有效的项目目录。');

    const withFiles = meta.withFiles === true;
    const sessionSync = meta.sessionSync === true;
    if (sessionSync && (withFiles || !meta.threads || !meta.agent)) throw fail('同步会话只允许更新原任务的会话。');
    if (withFiles) await checkDiskSpace(parent, meta.bytes);

    let dest;
    let stage;
    if (syncMode === 'incremental') {
      if (!withFiles) throw fail('增量同步需要指定目标项目文件夹。');
      validateProjectRoot(parent, protectedPaths);
      dest = parent;
      const stageParent = dirname(dest);
      stage = await mkdtemp(join(stageParent, '.morai-sync-')).catch(() => mkdtemp(join(dest, '.morai-sync-')));
    } else {
      dest = join(parent, withFiles ? segment(body.name) : 'MORAI-会话-' + randomUUID().slice(0, 8));
      if (existsSync(dest)) throw fail('目标已存在，请修改项目文件夹名称。');
      if (!withFiles && dataDir) await mkdir(dataDir, { recursive: true });
      stage = await mkdtemp(join(!withFiles && dataDir ? dataDir : parent, '.morai-receive-'));
    }

    const job = start({
      parent,
      stage,
      dest,
      peerId: meta.id,
      sessionSync,
      syncMode,
      withFiles,
      meta,
      agent: body.agent || '',
      targetClient,
      conversations: [],
      bytes: 0,
      fileCount: 0,
      progress: {
        phase: 'ready',
        bytes: 0,
        totalBytes: meta.bytes || 0,
        files: 0,
        totalFiles: meta.files || 0
      }
    });
    try {
      job.notesName = '.morai-conversations-' + randomUUID().slice(0, 8);
      job.notes = withFiles ? join(stage, job.notesName) : stage;
      if (withFiles) await mkdir(job.notes);

      let lan = null;
      const wantLan = !sameMachine && body.transport !== 'relay' && body.enableLan !== false;
      if (wantLan) {
        try {
          const lanServer = await createLanReceiverServer({
            machineId,
            job,
            safePath,
            conversationLimit,
            bindHost: lanBindHost,
            onProgress(info) {
              touch(job);
              job.progress = { ...job.progress, ...info, totalBytes: meta.bytes || 0, totalFiles: meta.files || 0 };
            },
            async onFinish() {
              const result = await finish(job);
              job.result = result;
              receipts.record(job, result);
              job.progress = { ...job.progress, phase: 'done', bytes: meta.bytes || job.bytes, files: meta.files || job.fileCount };
              // Close the temporary LAN socket quickly after response flushes, but keep result queryable via status for 30s
              setTimeout(() => {
                const srv = job.lanServer;
                job.lanServer = undefined;
                void srv?.close().catch(() => {});
              }, 300).unref();
              setTimeout(() => void discard(job).catch(() => {}), 30_000).unref();
              return result;
            }
          });
          job.lanServer = lanServer;
          lan = {
            port: lanServer.port,
            token: lanServer.token,
            key: lanServer.key,
            urls: lanServer.urls,
            machineId,
            jobId: job.id
          };
        } catch {
          // If LAN port binding fails (e.g. restricted sandbox), gracefully fall back to normal relay/direct transfer
          lan = null;
        }
      }

      return { id: job.id, dest, targetClient, syncMode, lan, resumeVersion: 1 };
    } catch (error) {
      await discard(job);
      throw error;
    }
  }

  async function finish(job) {
    const { meta, parent, dest, stage, withFiles, conversations, targetClient, syncMode } = job;
    if (job.pending || meta.threads !== conversations.length || meta.files !== job.fileCount || meta.bytes !== job.bytes) {
      throw fail('文件或会话数不匹配，已停止导入。');
    }
    if (job.lanServer?.resumeFile) {
      await rm(join(stage, job.lanServer.resumeFile), { force: true }).catch(() => {});
    }
    if (syncMode === 'incremental') {
      await mergeStageIntoDest(stage, dest, job.notesName);
      await rm(stage, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      job.stage = undefined;
      let result = { ids: [], label: '' };
      if (conversations.length > 0 && job.agent) {
        for (const row of conversations) row.cwd = row.folder ? join(dest, row.folder) : dest;
        result = await register(targetClient, job.agent, conversations, dest);
      }
      return { ok: true, dest, targetClient, syncMode, files: job.fileCount, bytes: job.bytes, ...result };
    }
    for (const row of conversations) {
      if (job.sessionSync) {
        if (!row.copySource) throw fail('未找到来源标识，请更新发送端后再同步会话。');
        row.cwd = row.folder ? safePath(parent, row.folder) : parent;
        continue;
      }
      const dir = row.folder ? safePath(stage, row.folder) : stage;
      if (!(await lstat(dir)).isDirectory()) throw fail('项目中的会话目录不存在。');
      row.cwd = withFiles ? join(dest, row.folder) : parent;
    }
    if (existsSync(dest) || await realpath(parent) !== parent) throw fail('目标目录发生变化，已停止导入。');
    if (!listTargets(null, true).some(t => t.id === job.agent && (!t.client || t.client === targetClient))) {
      throw fail('所选接收账号或聚合已停用，未导入项目，请重新选择目标。');
    }
    if (!withFiles) {
      const result = await register(targetClient, job.agent, conversations, parent);
      await rm(stage, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      job.stage = undefined;
      return { ok: true, dest: parent, targetClient, ...result };
    }
    await rename(stage, dest);
    job.stage = undefined;
    const result = await register(targetClient, job.agent, conversations, dest, { createdProject: true });
    return { ok: true, dest, targetClient, ...result };
  }

  async function startLanPush(job, input) {
    if (!job.reader || job.pushing || job.result || job.seq) throw fail('当前任务无法启动局域网直传。');
    if (input.resume) {
      if (!job.retryLan || !job.error || input.peerId !== job.peerId) throw fail('原直传任务已失效，请重新检查传输。');
      input = job.retryLan;
    }
    const lan = input.lan;
    if (!lan?.token || !lan?.key || (!Array.isArray(lan.urls) && !input.manualAddress)) {
      return { ok: false, fallback: 'relay', reason: '目标电脑未开启局域网接收端点。' };
    }

    const abort = new AbortController();
    job.pushAbort = abort;
    job.peerId = lan.jobId;
    let endpoint;
    try {
      endpoint = await probeLanEndpoint({
        urls: lan.urls || [],
        manualAddress: input.manualAddress || '',
        port: lan.port,
        token: lan.token,
        expectedMachineId: lan.machineId,
        signal: abort.signal
      });
    } catch (error) {
      job.pushAbort = null;
      if (input.transport === 'lan') throw fail(error.message || '局域网直连失败。');
      return { ok: false, fallback: 'relay', reason: error.message || '局域网直连不可达。' };
    }

    if (abort.signal.aborted || !jobs.has(job.id)) throw fail('复制已取消。');
    job.pushing = true;
    job.error = null;
    job.retryLan = null;
    job.progress = {
      phase: 'transferring',
      transport: 'lan',
      endpoint,
      bytes: 0,
      totalBytes: job.files.reduce((sum, item) => sum + (item.kind === 'file' ? item.size : 0), 0),
      files: 0,
      totalFiles: job.files.filter(item => item.kind === 'file').length,
      speedBps: 0,
      etaSeconds: null,
      currentFile: '正在建立局域网加密流…'
    };
    touch(job);

    void pushOverLan({
      job,
      safePath,
      conversationLimit,
      lan: { ...lan, urls: [endpoint] },
      endpoint,
      manualAddress: '',
      signal: abort.signal,
      onProgress(info) {
        touch(job);
        job.progress = { ...job.progress, ...info };
      }
    }).then(result => {
      job.pushing = false;
      job.result = result;
      receipts.record(job, result);
      job.threadPayloads = undefined;
      job.progress = { ...job.progress, phase: 'done', etaSeconds: 0 };
      touch(job);
    }).catch(error => {
      job.pushing = false;
      job.error = abort.signal.aborted ? '复制已取消。' : (error.message || '局域网传输失败。');
      if (!error.fatal && !abort.signal.aborted && job.peerId) {
        // LAN keys never leave this job. On retry pushOverLan asks /state for
        // the files and threads the receiver has already verified.
        job.retryLan = { lan, transport: 'lan', manualAddress: input.manualAddress };
      }
      job.progress = { ...job.progress, phase: 'error', error: job.error };
      touch(job);
    });

    return { ok: true, transport: 'lan', endpoint };
  }

  async function request(action, input = {}) {
    if (action === 'targets') {
      const all = input.all === true || !input.client;
      return {
        machineId,
        workspacePicker: true,
        sessionSync: true,
        agents: all
          ? listTargets(null, true)
          : (validClients.includes(input.client) ? listTargets(input.client, false) : [])
      };
    }
    if (action === 'workspaces') {
      if (!listTargets(null, true).some(t => t.id === input.agent)) throw fail('目标客户端或聚合不可用。');
      const provider = source(input.agent);
      const index = await provider.listThreads({ overview: true });
      return { workspaces: index.workspaces.filter(ws => isAbsolute(ws.path || '') &&
        !protectedPaths.some(dir => inside(dir, ws.path))).map(({ name, path }) => ({ name, path })) };
    }
    if (action === 'folders') return workspaceFolders(input.path);
    if (action === 'scan-dir') return scanDir(input);
    if (action === 'prepare') return prepare(input);
    if (action === 'begin') return begin(input);
    if (action === 'verify' && !input.id) return verifyExisting(input);
    const job = jobs.get(input.id);
    if (!job && action === 'write' && input.done === true && input.peerId) {
      const saved = receipts.find(input.id, input.peerId);
      if (saved) return saved;
    }
    if (action === 'reconnect') {
      if (!input.id || !input.peerId || (job && job.peerId !== input.peerId)) {
        return { ok: true, phase: 'missing' };
      }
      if (!job) {
        const result = receipts.find(input.id, input.peerId);
        return result ? { ok: true, phase: 'done', result } : { ok: true, phase: 'missing' };
      }
    }
    if (!job) throw fail('传输已过期或不存在。MORAI 重启或预览超时后，请从消息中心重试或重新检查复制内容。');
    if (action === 'status' || action === 'reconnect') {
      touch(job);
      const snapshot = {
        ok: true,
        phase: job.result ? 'done' : job.error ? 'error' : job.progress?.phase === 'done' ? 'finishing' : (job.progress?.phase || 'ready'),
        progress: job.progress || null,
        result: job.result || null,
        error: job.error || null,
        pushing: Boolean(job.pushing || job.busy && job.pushAbort),
        retryLan: Boolean(job.retryLan),
        seq: job.seq,
        firstSeq: job.replay?.keys().next().value ?? job.seq
      };
      if ((job.result || job.error && !job.retryLan) && !job.releasing) {
        job.releasing = true;
        setTimeout(() => void discard(job).catch(() => {}), 30_000).unref();
      }
      return snapshot;
    }
    if (action === 'cancel') {
      await discard(job);
      return { ok: true };
    }
    if (action === 'select' && job.review) return finalize(job, selectPlan(job, input.selection));
    if (action === 'select' || job.review) throw fail('请先检查并确认本次传输范围。');
    if (action === 'push' || action === 'verify') {
      if (job.busy) throw fail('传输任务正在处理中，请稍候。');
      job.busy = true;
      try { return await (action === 'push' ? startLanPush(job, input) : proofFor(job)); }
      finally { job.busy = false; if (jobs.has(job.id)) touch(job); }
    }
    const paired = Boolean(input.peerId && (action === 'read' || action === 'write'));
    if (paired) {
      if (action === 'read' && job.reader && !job.peerId && !job.seq) job.peerId = input.peerId;
      if (job.peerId !== input.peerId) throw fail('传输任务与接收端不匹配。');
      if (job.processing) {
        await job.processing;
        return request(action, input);
      }
      if (action === 'read' && job.replay?.has(input.seq)) return job.replay.get(input.seq);
      if (action === 'write' && job.stage && input.seq === job.seq - 1 && job.seq > 0) {
        return { ok: true, bytes: job.bytes, files: job.fileCount };
      }
    }
    if (job.busy || job.pushing) throw fail('传输已过期或正在处理，请重试。');
    if (input.seq !== job.seq) throw fail('传输顺序异常。');
    job.busy = true;
    let release;
    job.processing = new Promise(resolve => { release = resolve; });
    try {
      let value;
      if (action === 'read' && job.reader) {
        if (input.compress === true && job.seq === 0 && !job.compress) {
          job.compress = true;
          job.reader = records(job);
        }
        value = await batch(job);
        if (paired) {
          // The browser may have one outstanding write and one prefetched read.
          // The receiver's next sequence number is the only commit point.
          job.replay ??= new Map();
          job.replay.set(job.seq, value);
          job.replay.delete(job.seq - 2);
          job.progress.phase = 'streaming';
        } else if (value.done) await discard(job);
      } else if (action === 'write' && job.stage && Array.isArray(input.parts)) {
        for (const part of input.parts) await receive(job, part);
        value = { ok: true, bytes: job.bytes, files: job.fileCount };
        job.progress = { ...job.progress, phase: 'receiving', bytes: job.bytes, files: job.fileCount };
        if (input.done === true) {
          value = await finish(job);
          receipts.record(job, value);
          await discard(job);
        }
      } else throw fail('无效的复制操作。');
      job.seq++;
      return value;
    } catch (error) {
      await discard(job);
      throw error;
    } finally {
      release();
      job.processing = null;
      job.busy = false;
      if (jobs.has(job.id)) touch(job);
    }
  }

  return {
    request,
    busy: () => [...jobs.values()].some(job => job.busy || job.pushing || (!job.result && !job.error)),
    close: () => Promise.allSettled([...jobs.values()].map(job => discard(job)))
  };
}
