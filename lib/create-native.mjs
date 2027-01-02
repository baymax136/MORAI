import { execFile, spawn } from 'node:child_process';
import { mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { nativeWorkspacePath } from './platform.mjs';
import { moraiVersion } from './version.mjs';

const execute = promisify(execFile);
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export async function workspaceDirectory(value, create) {
  const path = nativeWorkspacePath(value);
  try {
    if (!(await stat(path)).isDirectory()) throw new Error('该路径指向文件，请选择文件夹。');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!create) throw new Error('该文件夹不存在。请检查路径，或勾选创建文件夹。');
    await mkdir(path, { recursive: true });
  }
  return realpath(path);
}

// Dragging a directory into a browser usually exposes only its name and mtime.
// Probe a bounded set of known locations. Never walk the directory or read its files.
export async function matchWorkspaceFolder({ name, modified, hint, roots } = {}, home = homedir()) {
  if (typeof name !== 'string' || !name || name.length > 255 || name === '.' || name === '..' ||
      /[\\/\p{Cc}]/u.test(name) || (process.platform === 'win32' && /[<>:"|?*]/.test(name))) {
    throw Error('文件夹名称无效。');
  }
  const key = text => process.platform === 'win32' ? text.toLowerCase() : text;
  const candidates = new Map();
  function add(value, explicit = false) {
    if (!value) return;
    let path;
    try { path = resolve(nativeWorkspacePath(value)); } catch { return; }
    if (key(basename(path)) !== key(name) || candidates.has(key(path))) return;
    candidates.set(key(path), { path, explicit });
  }
  add(hint, true);
  const locations = Array.isArray(roots) ? roots.slice(0, 16) : [];
  locations.push(home, ...['Desktop', 'Documents', 'Downloads'].map(part => join(home, part)));
  for (const value of locations) {
    let root;
    try { root = nativeWorkspacePath(value); } catch { continue; }
    add(root);
    add(join(root, name));
    add(join(dirname(root), name));
  }
  const matches = await Promise.all([...candidates.values()].map(async ({ path, explicit }) => {
    const info = await stat(path).catch(() => null);
    if (!info?.isDirectory()) return;
    const sameTime = Number.isSafeInteger(modified) && modified > 0 && Math.trunc(info.mtimeMs) === modified;
    return { path, explicit, sameTime };
  }));
  return { matches: matches.filter(Boolean) };
}

export async function workspaceFolders(value) {
  if (value === undefined || value === null || value === '') {
    let locations = [
      { name: '系统磁盘', path: '/' },
      { name: '已挂载的磁盘', path: '/Volumes' }
    ];
    if (process.platform === 'win32') {
      const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '[Environment]::GetLogicalDrives()'], { timeout: 4000, windowsHide: true }).catch(() => ({
        stdout: (process.env.SystemDrive || 'C:') + '\\'
      }));
      locations = stdout.split(/\s+/).filter(path => /^[a-z]:\\$/i.test(path)).sort().map(path => ({
        name: '磁盘 ' + path.slice(0, 2), path
      }));
    }
    return { path: null, parent: null, folders: [{ name: '用户文件夹', path: homedir() }, ...locations] };
  }
  const path = await workspaceDirectory(value, false);
  const parent = dirname(path);
  let entries;
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch {
    throw new Error('无法读取这个文件夹，请选择其他位置。');
  }
  const folders = entries.filter(entry => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map(entry => ({ name: entry.name, path: join(path, entry.name) }));
  return { path, parent: parent === path ? null : parent, folders };
}

async function usingCodexRpc(send, listen, work, onEvent) {
  const pending = new Map();
  let sequence = 0;
  let failure;
  const disconnected = Promise.withResolvers();
  function disconnect(error) {
    if (failure) return;
    failure = error;
    disconnected.resolve(error);
    for (const task of pending.values()) task(error);
    pending.clear();
  }
  listen(line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const task = pending.get(message.id);
    if (task && ('result' in message || 'error' in message)) {
      task(message.error ? Object.assign(new Error(message.error.message), {
        code: message.error.code, data: message.error.data
      }) : null, message.result);
    } else if (typeof message.method === 'string') onEvent?.(message);
  }, disconnect);
  function respond(id, response) {
    if (failure) return Promise.reject(failure);
    return send(JSON.stringify({ id, ...response }));
  }
  function request(method, params) {
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      function done(error, result) {
        clearTimeout(timer);
        pending.delete(id);
        if (error) reject(error);
        else resolve(result);
      }
      const timer = setTimeout(() => done(Object.assign(new Error('Codex 操作暂未确认，请先查看会话状态。'), {
        code: 'CODEX_TIMEOUT'
      })), 15_000);
      pending.set(id, done);
      void send(JSON.stringify({ id, method, params })).catch(error => done(error));
    });
  }
  await request('initialize', {
    clientInfo: { name: 'morai', title: 'MORAI', version: moraiVersion },
    capabilities: { experimentalApi: true }
  });
  await send('{"method":"initialized"}');
  return work(request, respond, disconnected.promise);
}

// The desktop may expose sendMessageFromView but reject the legacy RPC on
// first use. Only retry an explicit rejection, never an unconfirmed write.
export async function usingCodexHost(desktop, connect, work) {
  const request = desktop && await desktop.appRequester().catch(() => undefined);
  if (request) {
    try { return await work(request); }
    catch (error) {
      if (error.code !== 'CDP_LEGACY_REQUEST_UNSUPPORTED' || error.uncertain) throw error;
    }
  }
  return connect(work);
}

export function startNamedCodexThread({ desktop, connect, creation, params, name, platform = process.platform }) {
  // On macOS the desktop bridge can accept a write without returning its
  // response. Choose App Server before sending anything, never after timeout.
  const host = platform === 'darwin' ? undefined : desktop;
  return usingCodexHost(host, connect, async request => {
    if (!creation.threadId) {
      const { thread } = await request('thread/start', params);
      creation.threadId = thread.id;
    }
    // Empty threads only persist after naming. Keep the id across retries so
    // a rejected name request never causes a second thread/start.
    await request('thread/name/set', { threadId: creation.threadId, name });
    return creation.threadId;
  });
}

export async function usingCodexServer(binary, home, work, onEvent, stateHome) {
  const executable = typeof binary === 'function' ? binary() : binary;
  const args = ['app-server', '--listen', 'stdio://'];
  const env = { ...process.env, CODEX_HOME: home };
  if (stateHome) {
    // The pool owns the history. Only Codex opens the member's login store.
    args.push('-c', 'sqlite_home=' + JSON.stringify(stateHome));
    env.CODEX_SQLITE_HOME = stateHome;
    delete env.OPENAI_API_KEY;
    delete env.CODEX_API_KEY;
  }
  const child = spawn(executable, args, {
    env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
  });
  const lines = createInterface({ input: child.stdout });
  const closed = new Promise(resolve => child.once('close', resolve));
  const send = text => new Promise((resolve, reject) => child.stdin.write(text + '\n',
    error => error ? reject(error) : resolve()));
  try {
    return await usingCodexRpc(send, (receive, disconnect) => {
      lines.on('line', receive);
      child.once('error', disconnect);
      child.once('exit', () => disconnect(new Error('Codex App Server 已退出。')));
      child.stdin.on('error', disconnect);
    }, work, onEvent);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) {
      child.stdin.end();
      const cleanup = setTimeout(() => child.kill(), 2000);
      try { await closed; } finally { clearTimeout(cleanup); }
    }
  }
}

export function sharedCodexEndpoint(value, token) {
  if (!value && !token) return;
  const address = URL.canParse(value ?? '') ? new URL(value) : null;
  if (!address || address.protocol !== 'ws:' || address.hostname !== '127.0.0.1' || !address.port ||
      address.username || address.password || address.search || address.hash || address.pathname !== '/' ||
      !/^[a-f\d]{64}$/i.test(token ?? '')) {
    throw new Error('共享 App Server 需要本机回环地址和有效的本机凭据。');
  }
  return { url: address.href, token };
}

export async function usingSharedCodexServer(endpoint, work, onEvent) {
  const socket = new WebSocket(endpoint.url, {
    headers: { Authorization: 'Bearer ' + endpoint.token }, handshakeTimeout: 5000, maxPayload: 32 * 1024 * 1024
  });
  const opened = Promise.withResolvers();
  const unavailable = () => new Error('无法连接本机共享 Codex App Server。');
  socket.once('open', opened.resolve);
  socket.on('error', () => opened.reject(unavailable()));
  socket.once('close', () => opened.reject(unavailable()));
  const send = text => new Promise((resolve, reject) => socket.send(text,
    error => error ? reject(unavailable()) : resolve()));
  try {
    await opened.promise;
    let responsive = true;
    socket.on('pong', () => { responsive = true; });
    const heartbeat = setInterval(() => {
      if (!responsive) return socket.terminate();
      responsive = false;
      if (socket.readyState === WebSocket.OPEN) socket.ping();
    }, 15_000).unref();
    socket.once('close', () => clearInterval(heartbeat));
    return await usingCodexRpc(send, (receive, disconnect) => {
      socket.on('message', data => receive(data.toString()));
      socket.once('close', () => disconnect(unavailable()));
      socket.on('error', error => disconnect(Object.assign(unavailable(), { code: error.code })));
    }, work, onEvent);
  } finally { socket.close(); }
}

export async function readCodexTurnPage(request, threadId, { limit = 16, itemsView = 'full', cursor } = {}) {
  const legacy = 'legacy:';
  try {
    if (!cursor?.startsWith(legacy)) {
      const result = await request('thread/turns/list', { threadId, limit, sortDirection: 'desc', itemsView, ...(cursor ? { cursor } : {}) });
      return { turns: result.data.toReversed(), cursor: result.nextCursor ?? null };
    }
  } catch (error) {
    if (cursor || ![-32601, -32602].includes(error.code)) throw error;
  }
  const { thread } = await request('thread/read', { threadId, includeTurns: true });
  const end = cursor ? thread.turns.findIndex(turn => turn.id === cursor.slice(legacy.length)) : thread.turns.length;
  if (end < 0) return { turns: [], cursor: null };
  const start = Math.max(0, end - limit);
  const turns = thread.turns.slice(start, end);
  return { turns, cursor: start && turns[0]?.id ? legacy + turns[0].id : null };
}

export async function readAllCodexTurns(request, threadId, { pageSize = 50, itemsView = 'full', onPage } = {}) {
  try {
    const pages = [];
    const seen = new Set();
    let cursor;
    let totalTurns = 0;
    do {
      const result = await request('thread/turns/list', {
        threadId,
        limit: pageSize,
        sortDirection: 'desc',
        itemsView,
        ...(cursor ? { cursor } : {})
      });
      const turns = Array.isArray(result?.data) ? result.data.toReversed() : [];
      pages.push(turns);
      totalTurns += turns.length;
      onPage?.({ pages: pages.length, turns: totalTurns });
      cursor = result?.nextCursor ?? null;
      if (cursor && seen.has(cursor)) break;
      if (cursor) seen.add(cursor);
    } while (cursor);
    return pages.reverse().flat();
  } catch (error) {
    if (![-32601, -32602].includes(error.code)) throw error;
  }
  const { thread } = await request('thread/read', { threadId, includeTurns: true });
  const turns = Array.isArray(thread?.turns) ? thread.turns : [];
  onPage?.({ pages: 1, turns: turns.length });
  return turns;
}

export async function readCodexTurns(request, threadId, options) {
  return (await readCodexTurnPage(request, threadId, options)).turns;
}

export async function openDesktopChat(id) {
  if (!uuid.test(id)) throw new Error('无效的 Codex 会话编号。');
  const url = 'codex://threads/' + id;
  if (process.platform === 'darwin') await execute('/usr/bin/open', [url], { timeout: 6000 });
  else await execute('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, timeout: 6000 });
}
