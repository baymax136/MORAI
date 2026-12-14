import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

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

export async function streamWorkspaceFile(rootDir, relPath, request, response, download) {
  const info = readWorkspaceFileInfo(rootDir, relPath);
  const file = await open(info.fullPath, 'r');
  let stream;
  try {
    // Bind the validator and the byte range to the same open file, even across a rename.
    const stat = await file.stat({ bigint: true });
    const size = Number(stat.size);
    const identity = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    const etag = '"' + createHash('sha256').update(identity).digest('hex') + '"';
    const headers = { 'Content-Type': info.mime, 'Accept-Ranges': 'bytes', ETag: etag };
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
    if (!size) return response.end();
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
