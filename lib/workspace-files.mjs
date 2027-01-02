import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { marked } from 'marked';
import { readRecord, writeRecord } from '../desktop/update-storage.mjs';
import { codexVisualizationPath, parseWorkspaceLink, temporaryFilePath } from '../public/workspace-link.js';

const IGNORED_SEARCH_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'target', '.next', '.nuxt', '.vite',
  '__pycache__', '.venv', 'venv', '.gradle', '.idea', 'release', 'out'
]);

const IMAGE_MIME = {
  '.avif': 'image/avif',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon'
};

const MEDIA_MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.ogv': 'video/ogg', '.mkv': 'video/x-matroska', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac'
};

const TEXT_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.md', '.markdown', '.txt',
  '.html', '.htm', '.xhtml', '.css', '.scss', '.less', '.xml', '.yml', '.yaml', '.toml', '.ini',
  '.env', '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd', '.py', '.java', '.kt', '.go',
  '.rs', '.c', '.h', '.cpp', '.hpp', '.cs', '.rb', '.php', '.sql', '.vue', '.svelte',
  '.dart', '.swift', '.gradle', '.properties', '.conf', '.cfg', '.log', '.csv', '.tsv',
  '.gitignore', '.dockerignore', '.editorconfig', '.pbtxt', '.jsonl'
]);

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

export function isPathInside(rootDir, targetPath) {
  if (!rootDir || !targetPath) return false;
  const normRoot = resolve(rootDir);
  const normTarget = resolve(targetPath);
  const a = process.platform === 'win32' ? normRoot.toLowerCase() : normRoot;
  const b = process.platform === 'win32' ? normTarget.toLowerCase() : normTarget;
  if (a === b) return true;
  const prefix = a.endsWith(sep) ? a : a + sep;
  return b.startsWith(prefix);
}

export function resolveSafeWorkspacePath(rootDir, relPath = '') {
  if (!rootDir || !existsSync(rootDir)) {
    throw Object.assign(new Error('当前会话没有可访问的工作区目录。'), { status: 404 });
  }
  const cleanRel = String(relPath || '').replace(/^[/\\]+/, '');
  const target = cleanRel ? resolve(rootDir, cleanRel) : resolve(rootDir);
  if (!isPathInside(rootDir, target)) {
    throw Object.assign(new Error('禁止访问工作区之外的路径。'), { status: 403 });
  }
  return target;
}

function systemTempRoots() {
  return [tmpdir(), process.env.TEMP, process.env.TMP,
    ...(process.platform === 'win32' ? [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Temp')] :
      ['/tmp', '/var/tmp', ...(process.platform === 'darwin' ? ['/private/tmp', '/private/var/tmp'] : [])])];
}

// A link can trigger a prompt, never a grant. Only the authenticated owner
// who saw the prompt can approve its exact file or its displayed parent.
function fileGrants(store) {
  const pending = new Map();
  const records = () => store ? readRecord(store, []) : [];
  const list = owner => records().filter(row => row.owner === owner).map(({ id, path, scope }) => ({ id, path, scope }));
  function covers(owner, path, rows = records()) {
    return rows.some(entry => entry.owner === owner && (entry.scope === 'folder' ? isPathInside(entry.path, path) :
      entry.scope === 'file' && !relative(entry.path, path)));
  }
  function request(owner, path) {
    const id = randomUUID();
    const parent = dirname(path);
    const folder = parent === parse(parent).root || !relative(parent, homedir()) ? null : parent.split(sep).join('/');
    pending.set(id, { owner, path, folder, expires: Date.now() + 5 * 60_000 });
    if (pending.size > 128) pending.delete(pending.keys().next().value);
    return { id, path, folder };
  }
  function update(owner, { action, id, scope } = {}) {
    if (!owner || !store) throw Object.assign(Error('打开工作区外的文件需要电脑管理权限。'), { status: 403 });
    const rows = records();
    if (action === 'revoke') {
      writeRecord(store, rows.filter(row => row.owner !== owner || row.id !== id));
    } else {
      const item = pending.get(id);
      if (action !== 'grant' || !item || item.owner !== owner || item.expires < Date.now() ||
          !(scope === 'file' || scope === 'folder' && item.folder)) {
        throw Object.assign(Error('授权请求无效或已过期，请重新打开文件。'), { status: 403 });
      }
      if (!covers(owner, item.path, rows)) {
        const path = scope === 'folder' ? item.folder : item.path;
        writeRecord(store, [...rows, { id: randomUUID(), owner, path, scope }]);
      }
      pending.delete(id);
    }
  }
  return { list, covers, request, update };
}

// Only index host-side assistant messages. Outside the system temp directories
// require an explicit file link for a new prompt, never prose or a tool result.
export function createThreadFileAccess({ store, tempRoots = systemTempRoots(), privateDirs = [] } = {}) {
  const grants = fileGrants(store);
  const locations = [...new Set(tempRoots.filter(dir => dir && isAbsolute(dir)).map(dir => resolve(dir)))]
    .filter(dir => dir !== parse(dir).root);
  const protectedDirs = privateDirs.filter(Boolean).map(dir => resolve(dir));
  const byThread = new Map();
  const key = path => process.platform === 'win32' ? path.toLowerCase() : path;
  const tempRoot = path => locations.find(dir => isPathInside(dir, path));
  const mayContainLink = /(?:temp|tmp|folders)[\\/]|%2f|\]\s*\(|:codex-file-citation\{|data-file-reference|\]:\s*(?:<|file:|\/|[a-z]:)/i;
  function remember(thread, items) {
    function add(raw, explicit = false) {
      const path = parseWorkspaceLink(raw, { fileReference: true })?.path;
      if (!path || path.length > 4096 || !isAbsolute(path) || !explicit && !(temporaryFilePath(path) && tempRoot(path))) return;
      const files = byThread.get(thread) || new Set();
      byThread.delete(thread);
      byThread.set(thread, files);
      files.add(key(path));
      if (files.size > 256) files.delete(files.values().next().value);
      if (byThread.size > 128) byThread.delete(byThread.keys().next().value);
    }
    for (const item of items || []) {
      if (item?.kind === 'fileChange') {
        for (const change of item.changes || []) add(change?.path);
        continue;
      }
      if (item?.kind !== 'agentMessage') continue;
      const text = typeof item.text === 'string' ? item.text : '';
      const html = typeof item.html === 'string' ? item.html : '';
      if (!mayContainLink.test(text + html)) continue;
      // A desktop-rendered file chip carries the original target in href.
      for (const [anchor] of html.matchAll(/<a\b[^>]*\bdata-file-reference\b[^>]*>/gi)) {
        const href = /\shref\s*=\s*(["'])(.*?)\1/i.exec(anchor)?.[2];
        if (href) add(href.replaceAll('&amp;', '&'), true);
      }
      for (const match of (html + '\n' + text).matchAll(/(?:\b(?:href|src)\s*=|:codex-file-citation\{[^{}\n]*?\bpath=)\s*(["'])([^\n]*?)\1/gi)) {
        add(match[2].replaceAll('&amp;', '&'));
      }
      for (const match of text.matchAll(/\ue200visualize\ue202([^\ue201\n]+)\ue201/g)) {
        try { add(JSON.parse(match[1]).path); } catch {}
      }
      marked.walkTokens(marked.lexer(text), token => {
        if (token.type === 'link' || token.type === 'image') add(token.href, token.type === 'link');
        if (token.type === 'codespan') add(token.text);
        if (token.type === 'text') {
          for (const match of token.text.matchAll(/:codex-file-citation\{[^{}\n]*?\bpath="([^"\n]+)"[^{}\n]*\}/g)) {
            add(match[1], true);
          }
          for (const match of token.text.matchAll(/(?:^|[\s（(：])((?:[a-z]:[\\/]|\/)[^\s<>"'|，。；：！？（）【】()]+)/gi)) {
            add(match[1].replace(/[.,;]+$/, ''));
          }
        }
      });
    }
  }
  // Use the local record when the conversation is no longer streaming, e.g.
  // after a restart during a background download. Never ask the AI to reopen it.
  async function rememberRollout(thread, path, found) {
    const file = await open(path, 'r').catch(() => null);
    if (!file) return;
    try {
      for await (const line of file.readLines()) {
        if (!mayContainLink.test(line)) continue;
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        const item = row?.payload;
        if (row?.type === 'response_item' && item?.type === 'message' && item.role === 'assistant') {
          const text = Array.isArray(item.content) ? item.content.map(part => part?.text).join('\n') : item.content;
          remember(thread, [{ kind: 'agentMessage', text }]);
        } else if (row?.type === 'event_msg' && item?.type === 'agent_message') {
          remember(thread, [{ kind: 'agentMessage', text: item.message }]);
        }
        if (found()) break;
      }
    } finally { await file.close(); }
  }
  async function lookup(thread, path, load, rollout, { owner, preview = false } = {}) {
    const root = tempRoot(path);
    const forbidden = () => Object.assign(Error(root ? '只能打开当前会话中 AI 引用的临时文件。' :
      '工作区外只能打开当前会话中 AI 明确链接的普通文件。'), { status: 403 });
    if (!isAbsolute(path) || path.length > 4096 || /[\\\p{Cc}\p{Bidi_Control}]|(?:^|\/)\.{1,2}(?:\/|$)|\/\//u.test(path) ||
        path.replace(/^[a-z]:/i, '').includes(':') || process.platform === 'win32' && !/^[a-z]:\//i.test(path)) throw forbidden();
    if (!root) {
      if (!owner) throw Object.assign(Error('打开工作区外的文件需要电脑管理权限。'), { status: 403 });
      if (protectedDirs.some(dir => isPathInside(dir, path)) ||
          /^(?:[a-z]:\/(?:Windows|ProgramData|Program Files(?: \(x86\))?)|\/(?:etc|proc|dev|sys|private|System))\//i.test(path) ||
          /\/(?:\.|AppData\/|Library\/)|(?:^|\/)(?:auth\.json|id_rsa|id_ed25519)$|\.(?:pem|key|pfx|jks|keystore)$/i.test(path) ||
          process.platform === 'win32' && /[. ](?:\/|$)|\/(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|\/|$)/i.test(path)) throw forbidden();
    }
    const granted = !root && grants.covers(owner, path);
    if (!granted) {
      if (!root && !preview) throw Object.assign(Error('请先授权读取这个文件。'), { status: 403 });
      const referenced = () => byThread.get(thread)?.has(key(path));
      if (!referenced()) await load(items => remember(thread, items), referenced);
      if (!referenced() && rollout) await rememberRollout(thread, rollout, referenced);
      if (!referenced()) throw forbidden();
    }
    const relPath = root ? relative(root, path) : basename(path);
    let actual, expected, stat;
    try {
      expected = root ? join(realpathSync(root), relPath) : resolve(path);
      actual = realpathSync(path);
      stat = statSync(actual);
    } catch {
      throw Object.assign(Error(root ? '临时文件已被清理或移动，请让 AI 重新生成。' : '找不到会话引用的文件，请确认文件是否已移动。'), { status: 404 });
    }
    if (!stat.isFile() || stat.nlink !== 1 || relative(expected, actual)) throw forbidden();
    if (!root && !granted) return { permission: grants.request(owner, path) };
    return root ? { root, relPath, temporary: true } : { root: dirname(actual), relPath, external: true };
  }
  return { remember, lookup, list: grants.list, update: grants.update };
}

export function resolveThreadFile(thread, codexHome, path) {
  const visual = codexVisualizationPath(path);
  if (!visual) {
    if (isAbsolute(path)) throw Object.assign(new Error('此文件不在当前会话的工作区内。'), { status: 403 });
    if (!thread?.cwd) throw Object.assign(new Error('该会话未绑定本地工作区目录。'), { status: 404 });
    return { root: thread.cwd, relPath: path };
  }

  // Rebuild the path under the selected account, never grant access to its
  // whole home or follow a link to another thread (including a linked folder).
  const forbidden = () => Object.assign(new Error('该可视化文件不属于当前会话。'), { status: 403 });
  if (!codexHome || visual.threadId !== thread?.id || visual.name.startsWith('.') ||
      /(?:^|\/)\.{1,2}\//.test(path) || path.includes('\\')) throw forbidden();
  const folder = join('visualizations', visual.date, thread.id);
  const root = resolve(codexHome, folder);
  const file = join(root, visual.name);
  if (relative(file, path)) throw forbidden();
  let actual, expected;
  try {
    expected = join(realpathSync(codexHome), folder, visual.name);
    actual = realpathSync(file);
  } catch {
    throw Object.assign(new Error('在生成此文件的电脑上找不到该可视化文件。'), { status: 404 });
  }
  if (relative(expected, actual)) throw forbidden();
  return { root, relPath: visual.name, visualization: true };
}

function classifyFile(filePath, ext) {
  const lower = ext.toLowerCase();
  if (IMAGE_MIME[lower]) return { kind: 'image', mime: IMAGE_MIME[lower] };
  if (MEDIA_MIME[lower]) return { kind: MEDIA_MIME[lower].split('/')[0], mime: MEDIA_MIME[lower] };
  if (['.xlsx', '.xls', '.xlsm', '.xlsb', '.ods'].includes(lower)) return { kind: 'sheet', mime: 'application/octet-stream' };
  if (['.docx', '.pptx', '.odt', '.odp', '.zip'].includes(lower)) return { kind: 'binary', mime: 'application/octet-stream' };
  if (lower === '.pdf') return { kind: 'pdf', mime: 'application/pdf' };
  if (lower === '.apk') return { kind: 'binary', mime: 'application/vnd.android.package-archive' };
  const name = basename(filePath).toLowerCase();
  if (TEXT_EXTENSIONS.has(lower) || ['dockerfile', 'makefile', 'readme', 'license', 'gemfile', 'procfile'].includes(name)) {
    return { kind: 'text', mime: 'text/plain; charset=utf-8' };
  }
  return { kind: 'unknown', mime: 'application/octet-stream' };
}

function toRelPosix(rootDir, fullPath) {
  return relative(resolve(rootDir), resolve(fullPath)).split(sep).join('/');
}

export function workspaceDirectoryPath(rootDir, relPath = '') {
  const target = resolveSafeWorkspacePath(rootDir, relPath);
  let folder;
  try { folder = realpathSync(target); }
  catch { throw Object.assign(new Error('找不到该目录。'), { status: 404 }); }
  if (!isPathInside(realpathSync(rootDir), folder)) {
    throw Object.assign(new Error('请选择工作区内的文件夹。'), { status: 403 });
  }
  if (!statSync(folder).isDirectory()) throw Object.assign(new Error('目标路径不是目录。'), { status: 400 });
  return folder;
}

export function listWorkspaceFiles(rootDir, { rel = '', query = '', showHidden = false, limit = 200, focus = '' } = {}) {
  workspaceDirectoryPath(rootDir, rel);
  const baseDir = resolveSafeWorkspacePath(rootDir, rel);

  const needle = String(query || '').trim().toLowerCase();
  const entries = [];

  if (needle) {
    let truncated = false;
    function walk(dir, depth) {
      if (depth > 6 || entries.length >= limit) {
        if (entries.length >= limit) truncated = true;
        return;
      }
      let items;
      try { items = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const item of items) {
        if (entries.length >= limit) { truncated = true; return; }
        if (!showHidden && item.name.startsWith('.')) continue;
        const full = join(dir, item.name);
        if (item.isDirectory()) {
          if (IGNORED_SEARCH_DIRS.has(item.name)) continue;
          if (item.name.toLowerCase().includes(needle)) {
            entries.push({
              name: item.name,
              relPath: toRelPosix(rootDir, full),
              isDir: true,
              size: 0,
              mtimeMs: 0,
              ext: ''
            });
          }
          walk(full, depth + 1);
        } else if (item.isFile()) {
          if (item.name.toLowerCase().includes(needle)) {
            let fstat = null;
            try { fstat = statSync(full); } catch {}
            const ext = extname(item.name).toLowerCase();
            entries.push({
              name: item.name,
              relPath: toRelPosix(rootDir, full),
              isDir: false,
              size: fstat?.size ?? 0,
              mtimeMs: fstat?.mtimeMs ?? 0,
              ext,
              kind: classifyFile(full, ext).kind
            });
          }
        }
      }
    }
    walk(baseDir, 0);
    return {
      root: resolve(rootDir),
      relPath: toRelPosix(rootDir, baseDir),
      searching: true,
      truncated,
      entries
    };
  }

  let dirEntries = [];
  try { dirEntries = readdirSync(baseDir, { withFileTypes: true }); }
  catch (err) { throw Object.assign(new Error('无法读取目录内容：' + err.message), { status: 403 }); }

  for (const item of dirEntries) {
    if (!showHidden && item.name.startsWith('.')) continue;
    const full = join(baseDir, item.name);
    let fstat = null;
    try { fstat = statSync(full); } catch { continue; }
    const isDir = fstat.isDirectory();
    const ext = isDir ? '' : extname(item.name).toLowerCase();
    entries.push({
      name: item.name,
      relPath: toRelPosix(rootDir, full),
      isDir,
      size: isDir ? 0 : fstat.size,
      mtimeMs: fstat.mtimeMs,
      ext,
      kind: isDir ? 'dir' : classifyFile(full, ext).kind
    });
  }

  entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || collator.compare(a.name, b.name));
  // Reveal an existing directory entry even when it falls beyond the page limit.
  const focused = focus && entries.findIndex(entry => entry.relPath === focus);
  if (focused >= limit && limit > 0) entries.splice(limit - 1, 0, ...entries.splice(focused, 1));
  return {
    root: resolve(rootDir),
    relPath: toRelPosix(rootDir, baseDir),
    searching: false,
    truncated: entries.length > limit,
    entries: entries.slice(0, limit)
  };
}

export function readWorkspaceFileInfo(rootDir, relPath, { kindOnly = false } = {}) {
  const requested = resolveSafeWorkspacePath(rootDir, relPath);
  let fullPath;
  let realRoot;
  let st;
  try {
    realRoot = realpathSync(rootDir);
    fullPath = realpathSync(requested);
    st = statSync(fullPath);
  } catch {
    throw Object.assign(new Error('找不到该文件。'), { status: 404 });
  }
  if (!isPathInside(realRoot, fullPath)) {
    throw Object.assign(new Error('禁止访问工作区之外的路径。'), { status: 403 });
  }
  if (kindOnly && st.isDirectory()) return { directory: true };
  if (!st.isFile()) {
    throw Object.assign(new Error('目标路径不是文件。'), { status: 400 });
  }
  if (kindOnly) return { directory: false };
  const ext = extname(requested).toLowerCase();
  return {
    fullPath, name: basename(requested), relPath: toRelPosix(rootDir, requested), ext,
    ...classifyFile(requested, ext), size: st.size, mtimeMs: st.mtimeMs
  };
}

function workspaceRange(range, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { start, end } : null;
}

export async function streamWorkspaceFile(rootDir, relPath, request, response, download, contentType) {
  const info = readWorkspaceFileInfo(rootDir, relPath);
  const file = await open(info.fullPath, 'r');
  let stream;
  try {
    // Bind the validator and the byte range to the same open file, even across a rename.
    const stat = await file.stat({ bigint: true });
    const size = Number(stat.size);
    const identity = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    const etag = '"' + createHash('sha256').update(identity).digest('hex') + '"';
    const headers = { 'Content-Type': contentType || info.mime, 'Accept-Ranges': 'bytes', ETag: etag };
    if (download) {
      const encoded = encodeURIComponent(info.name).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16));
      headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encoded}`;
    }
    const { range, 'if-match': match, 'if-range': resume } = request.headers;
    if (match && match !== '*' && match !== etag) return response.writeHead(412, { ETag: etag }).end();
    const partial = size > 0 && range && (!resume || resume === etag);
    const bounds = partial ? workspaceRange(range, size) : { start: 0, end: size - 1 };
    if (!bounds) return response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
    const { start, end } = bounds;
    if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    headers['Content-Length'] = end - start + 1;
    if (response.destroyed) return;
    response.writeHead(partial ? 206 : 200, headers);
    if (!size || request.method === 'HEAD') return response.end();
    stream = file.createReadStream(bounds);
    stream.once('error', () => response.destroy());
    response.once('close', () => stream.destroy());
    return stream.pipe(response);
  } finally {
    if (!stream) await file.close();
  }
}

export function readWorkspaceFilePreview(rootDir, relPath, { maxBytes = 256 * 1024 } = {}) {
  const { fullPath, ...info } = readWorkspaceFileInfo(rootDir, relPath);
  if (['image', 'pdf', 'binary', 'video', 'audio', 'sheet'].includes(info.kind)) return info;

  const buffer = Buffer.alloc(Math.min(info.size, maxBytes));
  const file = openSync(fullPath, 'r');
  let slice;
  try { slice = buffer.subarray(0, readSync(file, buffer)); }
  finally { closeSync(file); }
  const utf16 = slice[0] === 0xff && slice[1] === 0xfe || slice[0] === 0xfe && slice[1] === 0xff;
  const isBinary = !utf16 && slice.includes(0);
  if (isBinary) return { ...info, kind: 'binary' };
  return {
    ...info,
    ...(/^\.x?html?$/.test(info.ext) && info.relPath.split('/').every(part => !part.startsWith('.'))
      ? { projectHtml: true } : {}),
    kind: info.ext === '.md' || info.ext === '.markdown' ? 'markdown' : 'text',
    mime: 'text/plain; charset=utf-8',
    truncated: info.size > maxBytes,
    text: new TextDecoder(utf16 ? (slice[0] === 0xff ? 'utf-16le' : 'utf-16be') : 'utf-8')
      .decode(slice, { stream: info.size > maxBytes })
  };
}

export function collectThreadArtifacts(rootDir, items = []) {
  const byRel = new Map();
  if (!rootDir || !existsSync(rootDir)) return [];
  const normRoot = resolve(rootDir);

  for (const item of items || []) {
    if (item?.kind !== 'fileChange' || !Array.isArray(item.changes)) continue;
    for (const change of item.changes) {
      const rawPath = typeof change?.path === 'string' ? change.path.trim() : '';
      if (!rawPath) continue;
      const absPath = isAbsolute(rawPath) ? resolve(rawPath) : resolve(normRoot, rawPath);
      if (!isPathInside(normRoot, absPath)) continue;
      const relPath = toRelPosix(normRoot, absPath);
      if (!relPath) continue;
      const existing = byRel.get(relPath) || {
        name: basename(absPath),
        relPath,
        added: 0,
        removed: 0,
        exists: false,
        size: 0,
        mtimeMs: 0,
        ext: extname(absPath).toLowerCase(),
        kind: classifyFile(absPath, extname(absPath).toLowerCase()).kind
      };
      existing.added += Number(change.added) || 0;
      existing.removed += Number(change.removed) || 0;
      try {
        const st = statSync(absPath);
        if (st.isFile()) {
          existing.exists = true;
          existing.size = st.size;
          existing.mtimeMs = st.mtimeMs;
        }
      } catch {
        existing.exists = false;
      }
      byRel.set(relPath, existing);
    }
  }
  return [...byRel.values()].sort((a, b) => (b.mtimeMs - a.mtimeMs) || collator.compare(a.relPath, b.relPath));
}
