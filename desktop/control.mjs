import { randomBytes, randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRecord, writeRecord } from './update-storage.mjs';

const descriptor = dir => join(dir, 'desktop-control.json');
const endpoint = id => process.platform === 'win32' ? '\\\\.\\pipe\\morai-' + id : join(tmpdir(), 'morai-' + id);
const unavailable = '未连接到本机 MORAI。请确认已启动支持命令控制的桌面版。';
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

export function desktopProfile() {
  if (process.platform === 'win32') return join(process.env.APPDATA, 'MORAI');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'MORAI');
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'MORAI');
}

// Both ends validate the complete argument list. Never accept a path, URL,
// command line, group invitation or executable from the control client.
export function parseControl(args) {
  if (Array.isArray(args) && args.every(arg => typeof arg === 'string')) {
    const [action, option, extra] = args;
    if (args.length === 1 && action === 'status') return { action };
    if (['restart', 'update'].includes(action) && (args.length === 1 || args.length === 2 && option === '--force')) {
      return { action, forced: option === '--force' };
    }
    if (action === 'update' && option === '--all' && (args.length === 2 || args.length === 3 && extra === '--official')) {
      return { action: extra ? 'official' : 'source' };
    }
    if (action === 'update' && option === '--device' && (args.length === 3 || args.length === 4 && args[3] === '--official') &&
        extra?.trim() && extra.length <= 80 && !/^\s*--|[\p{Cc}\p{Cf}]/u.test(extra)) {
      return { action: args[3] ? 'official-device' : 'source-device', device: extra.trim() };
    }
    if (action === 'force' && args.length === 2 && uuid(option)) return { action, batch: option };
  }
  throw Error('用法为 npm run morai -- status | restart [--force] | update [--force] | update --all [--official] | update --device <设备名或设备ID> [--official] | force <批次编号>');
}

// One bounded JSON line per connection, no listeners on TCP or the phone API.
function receive(socket, limit, timeout) {
  return new Promise((resolve, reject) => {
    let data = '';
    const timer = setTimeout(() => socket.destroy(Error('等待 MORAI 响应超时。')), timeout);
    socket.once('error', reject);
    socket.once('close', () => { clearTimeout(timer); reject(Error('MORAI 已断开连接。')); });
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      data += chunk;
      if (data.length > limit) return socket.destroy(Error('MORAI 控制消息过长。'));
      if (!data.includes('\n')) return;
      clearTimeout(timer);
      socket.pause();
      try { resolve(JSON.parse(data)); } catch { reject(Error('无效的 MORAI 控制消息。')); }
    });
  });
}

export async function serveControl(dir, run) {
  const id = randomUUID(), token = randomBytes(32).toString('hex');
  const server = createServer(async socket => {
    let reply;
    try {
      const message = await receive(socket, 1024, 3000);
      if (message?.token !== token) return socket.destroy();
      reply = { result: await run(parseControl(message.args)) };
    } catch (error) {
      reply = { error: error.message || '本机操作失败。' };
    }
    if (!socket.destroyed) socket.end(JSON.stringify(reply) + '\n', () => socket.destroy());
  });
  server.maxConnections = 12;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint(id), resolve);
  });
  try { writeRecord(descriptor(dir), { id, token }); }
  catch (error) { server.close(); throw error; }
  return () => {
    server.close();
    try {
      if (readRecord(descriptor(dir))?.id === id) rmSync(descriptor(dir));
    } catch { /* A new instance replaces stale metadata on startup. */ }
  };
}

export async function sendControl(args, dir = desktopProfile()) {
  parseControl(args);
  const info = readRecord(descriptor(dir));
  if (!uuid(info?.id) || !/^[a-f0-9]{64}$/.test(info.token)) throw Error(unavailable);
  const socket = createConnection(endpoint(info.id));
  try {
    socket.write(JSON.stringify({ token: info.token, args }) + '\n');
    const response = await receive(socket, 128 * 1024, args[0] === 'status' ? 5000 : 90000);
    if (response.error) throw Error(response.error);
    return response.result;
  } catch (error) {
    if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw Error(unavailable);
    throw error;
  } finally { socket.destroy(); }
}
