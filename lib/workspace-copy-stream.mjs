import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, utimes, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gunzipSync, gzip, gzipSync } from 'node:zlib';
import { addressLiteral } from './listen-addresses.mjs';
import { portableHistory, readConversation } from './portable-history.mjs';
import { copyMetadata, copySource } from './conversation-import.mjs';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);
const yieldTick = () => new Promise(resolve => setImmediate(resolve));

const STREAM_MAGIC = Buffer.from('MRCP1');
const ENC_CHUNK_SIZE = 256 * 1024;
const FILE_CHUNK_SIZE = 1024 * 1024; // 1 MB per binary frame for LAN streaming
const MAX_FRAME_HEADER = 64 * 1024;
const MAX_FRAME_PAYLOAD = 8 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 2200;
const RESUME_FILE = '.morai-resume.json';

export const FRAME_TYPE = Object.freeze({
  DIR: 1,
  THREAD: 2,
  FILE_CHUNK: 3,
  FILE_END: 4,
  DONE: 5
});

const INCOMPRESSIBLE_EXT = new Set([
  '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.zst', '.lz4', '.br',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.heic', '.ico',
  '.mp4', '.mkv', '.mov', '.avi', '.webm', '.mp3', '.aac', '.m4a', '.ogg', '.opus', '.flac',
  '.pdf', '.woff', '.woff2', '.otf', '.ttf',
  '.onnx', '.gguf', '.safetensors', '.pt', '.pth', '.ckpt', '.pkl', '.bin', '.wasm',
  '.exe', '.dll', '.so', '.dylib', '.dmg', '.pkg', '.deb', '.rpm', '.apk', '.ipa', '.jar', '.nupkg', '.asar'
]);

export function shouldCompress(name, size = 0) {
  if (size < 512) return false;
  const ext = extname(name || '').toLowerCase();
  return !INCOMPRESSIBLE_EXT.has(ext);
}

export function compressMaybe(buffer, name) {
  if (!buffer.length || !shouldCompress(name, buffer.length)) {
    return { codec: 'raw', payload: buffer };
  }
  const zipped = gzipSync(buffer, { level: 3 });
  if (zipped.length < buffer.length * 0.94) {
    return { codec: 'gzip', payload: zipped };
  }
  return { codec: 'raw', payload: buffer };
}

export async function compressMaybeAsync(buffer, name) {
  if (!buffer.length || !shouldCompress(name, buffer.length)) {
    return { codec: 'raw', payload: buffer };
  }
  const zipped = await gzipAsync(buffer, { level: 3 });
  if (zipped.length < buffer.length * 0.94) {
    return { codec: 'gzip', payload: zipped };
  }
  return { codec: 'raw', payload: buffer };
}

export function decompressPayload(buffer, codec) {
  if (codec === 'gzip') return gunzipSync(buffer);
  if (codec === 'raw' || !codec) return buffer;
  throw Object.assign(new Error('不支持的压缩格式。'), { status: 400 });
}

export async function decompressPayloadAsync(buffer, codec) {
  if (codec === 'gzip') return await gunzipAsync(buffer);
  if (codec === 'raw' || !codec) return buffer;
  throw Object.assign(new Error('不支持的压缩格式。'), { status: 400 });
}

export function encodeFrame(type, header, payload = Buffer.alloc(0)) {
  const headBuf = Buffer.from(JSON.stringify(header || {}), 'utf8');
  const prefix = Buffer.allocUnsafe(9);
  prefix[0] = type & 0xff;
  prefix.writeUInt32BE(headBuf.length, 1);
  prefix.writeUInt32BE(payload.length, 5);
  return Buffer.concat([prefix, headBuf, payload]);
}

function isPrivateIpv4(ip) {
  return /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
}

function isLanIpv6(ip) {
  return /^(?:f[cd][\da-f]{2}:|[23][\da-f]{3}:)/i.test(ip) && !ip.includes('%');
}

function ipv4Subnet24(ip) {
  const parts = String(ip || '').split('.');
  return parts.length === 4 ? parts.slice(0, 3).join('.') : '';
}

export function collectLanAddresses(interfaces = networkInterfaces()) {
  const ipv4 = [];
  const ipv6 = [];
  for (const [ifaceName, entries] of Object.entries(interfaces || {})) {
    const virtualHint = /vethernet|wsl|hyper-v|docker|vbox|vmware|loopback|tailscale|zerotier|utun/i.test(ifaceName);
    for (const entry of entries || []) {
      if (entry.internal || !entry.address) continue;
      if (entry.family === 'IPv4' && isPrivateIpv4(entry.address)) {
        ipv4.push({ address: entry.address, virtual: virtualHint });
      } else if (entry.family === 'IPv6' && isLanIpv6(entry.address) && !entry.scopeid) {
        ipv6.push({ address: entry.address, virtual: virtualHint });
      }
    }
  }
  const sortGroup = list => list
    .sort((a, b) => Number(a.virtual) - Number(b.virtual) || a.address.localeCompare(b.address))
    .map(item => item.address);
  return [...new Set([...sortGroup(ipv4), ...sortGroup(ipv6)])];
}

export function sortLanCandidates(urls, localAddresses = collectLanAddresses()) {
  const localSubnets = new Set(localAddresses.filter(ip => isIP(ip) === 4).map(ipv4Subnet24));
  const localFirstOctets = new Set(localAddresses.filter(ip => isIP(ip) === 4).map(ip => ip.split('.')[0]));
  const score = raw => {
    try {
      const host = new URL(raw).hostname.replace(/^\[|\]$/g, '');
      if (host === '127.0.0.1' || host === '::1') return 4;
      if (isIP(host) === 4) {
        if (localSubnets.has(ipv4Subnet24(host))) return 0;
        if (localFirstOctets.has(host.split('.')[0])) return 1;
        return 2;
      }
      return 3;
    } catch {
      return 9;
    }
  };
  return [...new Set(urls.filter(Boolean))].sort((a, b) => score(a) - score(b));
}

export function normalizeManualLanUrl(input, defaultPort) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  let candidate = raw;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = 'http://' + candidate;
  }
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw Object.assign(new Error('局域网地址格式无效，请输入如 192.168.1.10 或 192.168.1.10:端口。'), { status: 400 });
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw Object.assign(new Error('仅支持 HTTP/HTTPS 局域网地址。'), { status: 400 });
  }
  if (!url.port && defaultPort) {
    url.port = String(defaultPort);
  }
  if (!url.port) {
    throw Object.assign(new Error('请包含目标接收端口号，或留空以自动发现。'), { status: 400 });
  }
  return url.origin;
}

function tokenEquals(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function encryptChunk(key, plaintext) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const header = Buffer.allocUnsafe(16);
  iv.copy(header, 0);
  header.writeUInt32BE(encrypted.length, 12);
  return Buffer.concat([header, tag, encrypted]);
}

function createEncryptedStreamWriter(req, key) {
  let pending = [];
  let pendingBytes = 0;

  async function writeRaw(buf) {
    if (req.destroyed || req.writableEnded) {
      throw new Error('局域网传输连接已关闭。');
    }
    if (!req.write(buf)) {
      await new Promise((resolve, reject) => {
        if (req.destroyed || req.writableEnded) {
          return reject(new Error('局域网传输连接已关闭。'));
        }
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error('局域网写入背压等待超时。'));
        }, 60_000);
        const onDrain = () => { cleanup(); resolve(); };
        const onError = err => { cleanup(); reject(err); };
        const onClose = () => { cleanup(); reject(new Error('局域网传输连接已关闭。')); };
        const cleanup = () => {
          clearTimeout(timer);
          req.off('drain', onDrain);
          req.off('error', onError);
          req.off('close', onClose);
        };
        req.once('drain', onDrain);
        req.once('error', onError);
        req.once('close', onClose);
      });
    }
  }

  async function flush() {
    if (!pendingBytes) return;
    const plain = pending.length === 1 ? pending[0] : Buffer.concat(pending, pendingBytes);
    pending = [];
    pendingBytes = 0;
    for (let pos = 0; pos < plain.length; pos += ENC_CHUNK_SIZE) {
      const slice = plain.subarray(pos, pos + ENC_CHUNK_SIZE);
      await writeRaw(encryptChunk(key, slice));
      if (pos > 0) await yieldTick();
    }
  }

  return {
    async start() {
      await writeRaw(STREAM_MAGIC);
    },
    async flush() {
      await flush();
    },
    async writeFrame(type, header, payload = Buffer.alloc(0)) {
      const frame = encodeFrame(type, header, payload);
      pending.push(frame);
      pendingBytes += frame.length;
      if (pendingBytes >= ENC_CHUNK_SIZE) await flush();
    },
    async end() {
      await flush();
      req.end();
    }
  };
}

class EncryptedFrameParser {
  constructor(key) {
    this.key = key;
    this.encBuf = Buffer.alloc(0);
    this.plainBuf = Buffer.alloc(0);
    this.magicChecked = false;
  }

  push(chunk) {
    this.encBuf = this.encBuf.length ? Buffer.concat([this.encBuf, chunk]) : Buffer.from(chunk);
    if (!this.magicChecked) {
      if (this.encBuf.length < STREAM_MAGIC.length) return [];
      if (!this.encBuf.subarray(0, STREAM_MAGIC.length).equals(STREAM_MAGIC)) {
        throw Object.assign(new Error('传输协议标识无效。'), { status: 400 });
      }
      this.encBuf = this.encBuf.subarray(STREAM_MAGIC.length);
      this.magicChecked = true;
    }

    const decryptedParts = [];
    while (this.encBuf.length >= 32) {
      const cipherLen = this.encBuf.readUInt32BE(12);
      if (cipherLen > ENC_CHUNK_SIZE + 65536) {
        throw Object.assign(new Error('加密块长度超出限制。'), { status: 400 });
      }
      const total = 32 + cipherLen;
      if (this.encBuf.length < total) break;
      const iv = this.encBuf.subarray(0, 12);
      const tag = this.encBuf.subarray(16, 32);
      const ciphertext = this.encBuf.subarray(32, total);
      const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
      decipher.setAuthTag(tag);
      let plain;
      try {
        plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      } catch {
        throw Object.assign(new Error('局域网加密数据校验失败，请检查传输令牌。'), { status: 403 });
      }
      decryptedParts.push(plain);
      this.encBuf = this.encBuf.subarray(total);
    }

    if (decryptedParts.length) {
      this.plainBuf = this.plainBuf.length
        ? Buffer.concat([this.plainBuf, ...decryptedParts])
        : (decryptedParts.length === 1 ? decryptedParts[0] : Buffer.concat(decryptedParts));
    }

    const frames = [];
    while (this.plainBuf.length >= 9) {
      const type = this.plainBuf[0];
      const headLen = this.plainBuf.readUInt32BE(1);
      const payloadLen = this.plainBuf.readUInt32BE(5);
      if (headLen > MAX_FRAME_HEADER || payloadLen > MAX_FRAME_PAYLOAD) {
        throw Object.assign(new Error('数据帧尺寸超出限制。'), { status: 400 });
      }
      const frameLen = 9 + headLen + payloadLen;
      if (this.plainBuf.length < frameLen) break;
      const header = headLen ? JSON.parse(this.plainBuf.subarray(9, 9 + headLen).toString('utf8')) : {};
      const payload = Buffer.from(this.plainBuf.subarray(9 + headLen, frameLen));
      frames.push({ type, header, payload });
      this.plainBuf = this.plainBuf.subarray(frameLen);
    }
    return frames;
  }

  verifyDrained() {
    if (!this.magicChecked || this.encBuf.length !== 0 || this.plainBuf.length !== 0) {
      throw Object.assign(new Error('传输流不完整，已中断。'), { status: 400 });
    }
  }
}

async function readResumeState(stage) {
  try {
    const raw = JSON.parse(await readFile(join(stage, RESUME_FILE), 'utf8'));
    return {
      dirs: new Set(Array.isArray(raw.dirs) ? raw.dirs : []),
      files: new Map(Object.entries(raw.files || {})),
      threads: new Set(Array.isArray(raw.threads) ? raw.threads : [])
    };
  } catch {
    return { dirs: new Set(), files: new Map(), threads: new Set() };
  }
}

async function writeResumeState(stage, state) {
  const payload = {
    dirs: [...state.dirs],
    files: Object.fromEntries(state.files),
    threads: [...state.threads]
  };
  await writeFile(join(stage, RESUME_FILE), JSON.stringify(payload), { mode: 0o600 });
}

export async function createLanReceiverServer({
  machineId,
  job,
  safePath,
  conversationLimit,
  onProgress,
  onFinish,
  bindHost = '0.0.0.0'
}) {
  const token = randomBytes(24).toString('hex');
  const key = randomBytes(32);
  const resumeState = await readResumeState(job.stage);
  let activeStream = false;
  let closed = false;
  const openSockets = new Set();

  // Reconnects read the live maps through /state. Bound the cost of rewriting
  // the growing on-disk manifest, and always flush at a stream boundary.
  let lastCheckpoint = 0;
  async function saveState(force = false) {
    if (!job.stage || (!force && Date.now() - lastCheckpoint < 2000)) return;
    lastCheckpoint = Date.now();
    await writeResumeState(job.stage, resumeState).catch(() => {});
  }

  async function closePendingFile() {
    if (job.pending?.file) {
      await job.pending.file.close().catch(() => {});
    }
    job.pending = null;
  }

  async function handleFrame(frame) {
    const { type, header, payload } = frame;
    if (type === FRAME_TYPE.DIR) {
      if (!job.withFiles) throw Object.assign(new Error('此次只允许复制会话。'), { status: 409 });
      if (job.pending) throw Object.assign(new Error('上一文件传输未完成。'), { status: 409 });
      const dir = safePath(job.stage, header.name);
      if (await realpath(dirname(dir)) !== dirname(dir)) throw Object.assign(new Error('目录无效。'), { status: 409 });
      await mkdir(dir, { recursive: true });
      resumeState.dirs.add(header.name);
      return;
    }

    if (type === FRAME_TYPE.THREAD) {
      if (job.pending) throw Object.assign(new Error('上一文件传输未完成。'), { status: 409 });
      const threadKey = String(header.name || '');
      if (!threadKey) throw Object.assign(new Error('会话标识无效。'), { status: 409 });
      if (resumeState.threads.has(threadKey)) return;
      const raw = await decompressPayloadAsync(payload, header.codec);
      if (raw.length > conversationLimit) throw Object.assign(new Error('单条会话记录超过 64 MB。'), { status: 409 });
      const digest = createHash('sha256').update(raw).digest('hex');
      if (digest !== header.hash) throw Object.assign(new Error('会话校验失败。'), { status: 409 });
      const value = JSON.parse(raw.toString('utf8'));
      const history = portableHistory(value.history);
      const title = String(value.title || '接收的会话').slice(0, 80);
      const folder = value.folder && (job.withFiles || job.sessionSync) ? value.folder : '';
      if (folder) safePath(job.stage, folder);
      const targetPath = join(job.notes, randomUUID() + '.json');
      await writeFile(targetPath, JSON.stringify({ title, folder, history }), { mode: 0o600 });
      job.conversations.push({ title, folder, history, ...copyMetadata(job, value) });
      resumeState.threads.add(threadKey);
      await saveState();
      onProgress?.({ phase: 'receiving', currentFile: '会话：' + title, bytes: job.bytes, fileCount: job.fileCount });
      return;
    }

    if (type === FRAME_TYPE.FILE_CHUNK) {
      if (!job.withFiles) throw Object.assign(new Error('此次只允许复制会话。'), { status: 409 });
      const { name, size, offset, mode, codec } = header;
      if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(offset) || offset < 0) {
        throw Object.assign(new Error('文件分块参数无效。'), { status: 409 });
      }
      if (resumeState.files.has(name)) return;
      const raw = await decompressPayloadAsync(payload, codec);
      if (!job.pending) {
        const destPath = safePath(job.stage, name);
        await mkdir(dirname(destPath), { recursive: true });
        if (await realpath(dirname(destPath)) !== dirname(destPath)) {
          throw Object.assign(new Error('目标路径已变更。'), { status: 409 });
        }
        const file = await open(destPath, 'w', mode ? 0o755 : 0o600);
        job.pending = {
          kind: 'file',
          name,
          size,
          file,
          path: destPath,
          offset: 0,
          hash: createHash('sha256')
        };
      }
      const current = job.pending;
      if (current.name !== name || current.size !== size || current.offset !== offset) {
        throw Object.assign(new Error('文件分块顺序异常。'), { status: 409 });
      }
      if (offset + raw.length > size) {
        throw Object.assign(new Error('文件分块长度超出声明大小。'), { status: 409 });
      }
      if (raw.length) {
        await current.file.writeFile(raw);
        current.hash.update(raw);
        current.offset += raw.length;
        job.bytes += raw.length;
        onProgress?.({ phase: 'receiving', currentFile: name, bytes: job.bytes, fileCount: job.fileCount });
      }
      return;
    }

    if (type === FRAME_TYPE.FILE_END) {
      if (!job.withFiles) throw Object.assign(new Error('此次只允许复制会话。'), { status: 409 });
      const { name, size, hash, mode, mtime } = header;
      if (resumeState.files.has(name)) return;
      if (!job.pending && size === 0) {
        const destPath = safePath(job.stage, name);
        await mkdir(dirname(destPath), { recursive: true });
        if (await realpath(dirname(destPath)) !== dirname(destPath)) {
          throw Object.assign(new Error('目标路径已变更。'), { status: 409 });
        }
        const file = await open(destPath, 'w', mode ? 0o755 : 0o600);
        await file.close();
        if (Number.isFinite(mtime) && mtime > 0) {
          const dt = new Date(mtime);
          await utimes(destPath, dt, dt).catch(() => {});
        }
        const emptyHash = createHash('sha256').digest('hex');
        if (hash !== emptyHash) throw Object.assign(new Error('空文件校验失败。'), { status: 409 });
        job.fileCount++;
        resumeState.files.set(name, { size: 0, hash, mtime });
        await saveState();
        onProgress?.({ phase: 'receiving', currentFile: name, bytes: job.bytes, fileCount: job.fileCount });
        return;
      }
      const current = job.pending;
      if (!current || current.name !== name || current.size !== size || current.offset !== size) {
        throw Object.assign(new Error('文件结束校验异常。'), { status: 409 });
      }
      if (current.hash.digest('hex') !== hash) {
        throw Object.assign(new Error('文件 SHA-256 校验失败：' + name), { status: 409 });
      }
      await current.file.close();
      if (Number.isFinite(mtime) && mtime > 0) {
        const dt = new Date(mtime);
        await utimes(current.path, dt, dt).catch(() => {});
      }
      job.pending = null;
      job.fileCount++;
      resumeState.files.set(name, { size, hash, mtime });
      await saveState();
      onProgress?.({ phase: 'receiving', currentFile: name, bytes: job.bytes, fileCount: job.fileCount });
      return;
    }

    if (type === FRAME_TYPE.DONE) {
      if (job.pending) throw Object.assign(new Error('存在未关闭的文件流。'), { status: 409 });
      await saveState(true);
      return 'DONE';
    }

    throw Object.assign(new Error('未知的数据帧类型。'), { status: 400 });
  }

  const server = http.createServer(async (req, res) => {
    const sendJson = (status, body) => {
      if (res.writableEnded) return;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };

    try {
      const providedToken = req.headers['x-morai-copy-token'];
      if (!tokenEquals(token, Array.isArray(providedToken) ? providedToken[0] : providedToken)) {
        return sendJson(403, { error: '无效的局域网传输令牌。' });
      }

      const url = new URL(req.url || '/', 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/probe') {
        return sendJson(200, { ok: true, machineId, jobId: job.id });
      }

      if (req.method === 'GET' && url.pathname === '/state') {
        return sendJson(200, {
          ok: true,
          jobId: job.id,
          bytes: job.bytes,
          fileCount: job.fileCount,
          completedDirs: [...resumeState.dirs],
          completedFiles: [...resumeState.files.keys()],
          completedThreads: [...resumeState.threads]
        });
      }

      if (req.method === 'POST' && url.pathname === '/stream') {
        if (activeStream) return sendJson(409, { error: '已有活跃的传输流正在写入。' });
        activeStream = true;
        let sawDone = false;
        try {
          // If a previous attempt broke mid-file, discard partial bytes for that single file before resuming
          if (job.pending) {
            job.bytes = Math.max(0, job.bytes - job.pending.offset);
            await closePendingFile();
          }
          const parser = new EncryptedFrameParser(key);
          for await (const chunk of req) {
            const frames = parser.push(chunk);
            for (const frame of frames) {
              const signal = await handleFrame(frame);
              if (signal === 'DONE') sawDone = true;
            }
          }
          parser.verifyDrained();
          if (!sawDone) {
            // Stream ended cleanly before DONE (e.g. partial batch); keep state for resume
            await saveState(true);
            return sendJson(200, { ok: true, partial: true, bytes: job.bytes, fileCount: job.fileCount });
          }
          const result = await onFinish();
          return sendJson(200, result);
        } catch (error) {
          // On mid-stream disconnect or error, keep completed files intact for resume unless fatally corrupted
          if (job.pending) {
            job.bytes = Math.max(0, job.bytes - job.pending.offset);
            await closePendingFile();
          }
          await saveState(true);
          return sendJson(error.status || 500, { error: error.message || '局域网接收失败。' });
        } finally {
          activeStream = false;
        }
      }

      sendJson(404, { error: '未知的局域网传输端点。' });
    } catch (error) {
      sendJson(error.status || 500, { error: error.message || '局域网服务错误。' });
    }
  });

  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 60_000;

  server.on('connection', socket => {
    openSockets.add(socket);
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 10_000);
    socket.on('close', () => openSockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: bindHost, port: 0 }, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const port = server.address().port;
  const addresses = collectLanAddresses();
  const urls = addresses.map(addr => `http://${addressLiteral(addr)}:${port}`);
  if (!urls.length) {
    urls.push(`http://127.0.0.1:${port}`);
  }

  return {
    port,
    token,
    key: key.toString('base64'),
    urls,
    resumeFile: RESUME_FILE,
    close() {
      if (closed) return Promise.resolve();
      closed = true;
      for (const socket of openSockets) socket.destroy();
      openSockets.clear();
      return new Promise(resolve => server.close(() => resolve()));
    }
  };
}

async function httpJsonRequest(urlString, { method = 'GET', headers = {}, timeoutMs = PROBE_TIMEOUT_MS, signal } = {}) {
  const url = new URL(urlString);
  return new Promise((resolve, reject) => {
    const req = http.request({
      protocol: url.protocol,
      hostname: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port,
      path: url.pathname + url.search,
      method,
      agent: false,
      headers,
      timeout: timeoutMs
    }, res => {
      const chunks = [];
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('局域网状态响应中断。')));
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = JSON.parse(text); } catch { /* ignore */ }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ status: res.statusCode, data });
        } else {
          reject(Object.assign(new Error(data?.error || `HTTP ${res.statusCode}`), { status: res.statusCode }));
        }
      });
    });

    const onAbort = () => {
      req.destroy(Object.assign(new Error('已取消。'), { name: 'AbortError' }));
    };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('timeout', () => req.destroy(new Error('局域网探测超时。')));
    req.on('error', err => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.on('close', () => signal?.removeEventListener('abort', onAbort));
    req.end();
  });
}

export async function probeLanEndpoint({ urls = [], manualAddress = '', port, token, expectedMachineId, signal }) {
  const ordered = [];
  if (manualAddress) {
    ordered.push(normalizeManualLanUrl(manualAddress, port));
  }
  for (const url of sortLanCandidates(urls)) {
    if (!ordered.includes(url)) ordered.push(url);
  }
  if (!ordered.length) {
    throw Object.assign(new Error('目标电脑没有可用的局域网候选地址。'), { code: 'LAN_UNREACHABLE' });
  }

  const probeOne = async baseUrl => {
    const { data } = await httpJsonRequest(baseUrl + '/probe', {
      headers: { 'x-morai-copy-token': token },
      timeoutMs: PROBE_TIMEOUT_MS,
      signal
    });
    if (!data?.ok || (expectedMachineId && data.machineId !== expectedMachineId)) {
      throw new Error('目标电脑身份不匹配。');
    }
    return baseUrl;
  };

  if (manualAddress) {
    try {
      return await probeOne(ordered[0]);
    } catch (error) {
      if (signal?.aborted) throw error;
      throw Object.assign(new Error('无法连接到指定的局域网地址 ' + ordered[0] + '：' + error.message), { code: 'LAN_UNREACHABLE' });
    }
  }

  try {
    return await Promise.any(ordered.map(probeOne));
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error('复制已取消。'), { name: 'AbortError' });
    const reasons = error?.errors?.map(e => e.message).filter(Boolean).slice(0, 2).join('；') || '连接超时';
    throw Object.assign(new Error('局域网直连探测失败（' + reasons + '）。'), { code: 'LAN_UNREACHABLE' });
  }
}

export async function pushOverLan({
  job,
  safePath,
  conversationLimit,
  lan,
  endpoint: preProbedEndpoint = '',
  manualAddress = '',
  signal,
  onProgress,
  maxRetries = 6
}) {
  const totalFiles = job.files.filter(item => item.kind === 'file').length;
  const totalBytes = job.files.reduce((sum, item) => sum + (item.kind === 'file' ? item.size : 0), 0);

  const emitPhase = (currentFile, extra = {}) => {
    onProgress?.({
      phase: 'preparing',
      transport: 'lan',
      endpoint: preProbedEndpoint || '',
      bytes: 0,
      totalBytes,
      files: 0,
      totalFiles,
      currentFile,
      ...extra
    });
  };

  const endpoint = preProbedEndpoint || await probeLanEndpoint({
    urls: lan.urls,
    manualAddress,
    port: lan.port,
    token: lan.token,
    expectedMachineId: lan.machineId,
    signal
  });

  const key = Buffer.from(lan.key, 'base64');
  if (key.length !== 32) throw new Error('局域网加密密钥无效。');

  // Pre-materialize thread records once with single-process session reuse, live progress & timeout protection
  if (!job.threadPayloads) {
    const payloads = [];
    const materializeAll = async session => {
      for (let i = 0; i < job.threads.length; i++) {
        if (signal?.aborted) throw Object.assign(new Error('复制已取消。'), { name: 'AbortError' });
        const thread = job.threads[i];
        const label = String(thread.title || thread.id).slice(0, 48);
        emitPhase(`正在读取会话历史 (${i + 1} / ${job.threads.length})：${label}`, { endpoint });
        let timer, onAbort, history;
        const deadline = new Promise((_, reject) => {
          timer = setTimeout(() => reject(Object.assign(
            new Error('读取超时。如只需要项目文件，请新建转移并选择「仅复制项目文件」。'),
            { fatal: true, status: 408 }
          )), 120_000).unref();
          onAbort = () => reject(Object.assign(new Error('复制已取消。'), { name: 'AbortError' }));
          signal?.addEventListener('abort', onAbort, { once: true });
        });
        try {
          const conversation = await Promise.race([
            readConversation(job.provider, thread.id, undefined, {
              session,
              onPage: ({ turns }) => emitPhase(`正在读取会话历史 (${i + 1} / ${job.threads.length} · 已读 ${turns} 轮)：${label}`, { endpoint })
            }),
            deadline
          ]);
          history = portableHistory(conversation);
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          throw Object.assign(new Error(`第 ${i + 1}/${job.threads.length} 条会话「${label}」${error.message}`, { cause: error }),
            { fatal: true, status: error.status || 409 });
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        }
        const data = Buffer.from(JSON.stringify({
          title: thread.title,
          copySource: copySource(job.sourceMeta, thread.id),
          history,
          folder: thread.folder,
          sourceClient: job.provider.client
        }));
        if (data.length > conversationLimit) throw Object.assign(new Error('单条会话记录超过 64 MB。'), { status: 409, fatal: true });
        const hash = createHash('sha256').update(data).digest('hex');
        payloads.push({
          key: `thread-${i}`,
          title: thread.title,
          data,
          hash
        });
        await yieldTick();
      }
    };
    if (job.threads.length > 0 && typeof job.provider?.withHistorySession === 'function') {
      await job.provider.withHistorySession(materializeAll);
    } else if (job.threads.length > 0) {
      await materializeAll(null);
    }
    job.threadPayloads = payloads;
  }

  let lastError;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) throw Object.assign(new Error('复制已取消。'), { name: 'AbortError' });

    try {
      emitPhase(attempt > 0 ? `正在重连目标电脑核对断点（第 ${attempt} 次重试）…` : '正在核对目标端接收状态…', { endpoint });
      const stateRes = await httpJsonRequest(endpoint + '/state', {
        headers: { 'x-morai-copy-token': lan.token },
        timeoutMs: 12000,
        signal
      });
      const completedDirs = new Set(stateRes.data?.completedDirs || []);
      const completedFiles = new Set(stateRes.data?.completedFiles || []);
      const completedThreads = new Set(stateRes.data?.completedThreads || []);

      let sentBytes = 0;
      let sentWireBytes = 0;
      let sentFiles = 0;
      for (const item of job.files) {
        if (item.kind === 'file' && completedFiles.has(item.name)) {
          sentBytes += item.size;
          sentFiles++;
        }
      }

      const startedAt = Date.now();
      const baseBytes = sentBytes;
      const report = (currentFile, extra = {}) => {
        const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
        const deltaBytes = Math.max(0, sentBytes - baseBytes);
        const speedBps = Math.round(deltaBytes / elapsedSec);
        const remainingBytes = Math.max(0, totalBytes - sentBytes);
        const etaSeconds = speedBps > 0 ? Math.ceil(remainingBytes / speedBps) : null;
        onProgress?.({
          phase: attempt > 0 ? 'retrying' : 'transferring',
          transport: 'lan',
          endpoint,
          attempt,
          bytes: sentBytes,
          totalBytes,
          wireBytes: sentWireBytes,
          files: sentFiles,
          totalFiles,
          speedBps,
          etaSeconds,
          currentFile,
          resumedFiles: completedFiles.size,
          ...extra
        });
      };

      report(attempt > 0 ? `正在断点续传（第 ${attempt} 次重试）…` : '已建立局域网加密直连');

      const url = new URL(endpoint + '/stream');
      const result = await new Promise((resolve, reject) => {
        const req = http.request({
          protocol: url.protocol,
          hostname: url.hostname.replace(/^\[|\]$/g, ''),
          port: url.port,
          path: url.pathname,
          method: 'POST',
          agent: false,
          headers: {
            'x-morai-copy-token': lan.token,
            'content-type': 'application/octet-stream'
          }
        }, res => {
          const chunks = [];
          res.on('error', reject);
          res.on('aborted', () => reject(new Error('目标电脑保存回执中断，正在核对接收状态。')));
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let data = null;
            try { data = JSON.parse(text); } catch { /* ignore */ }
            if (res.statusCode >= 200 && res.statusCode < 300 && data?.ok && data.dest && !data.partial) {
              resolve(data);
            } else {
              reject(Object.assign(new Error(data?.error || `局域网写入失败 (HTTP ${res.statusCode})`), {
                status: res.statusCode,
                fatal: res.statusCode >= 400 && res.statusCode < 500 && res.statusCode !== 408
              }));
            }
          });
        });

        req.on('socket', socket => {
          socket.setNoDelay(true);
          socket.setKeepAlive(true, 10_000);
        });

        const onAbort = () => req.destroy(Object.assign(new Error('复制已取消。'), { name: 'AbortError' }));
        if (signal) {
          if (signal.aborted) return onAbort();
          signal.addEventListener('abort', onAbort, { once: true });
        }
        req.on('error', err => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        });
        req.on('close', () => signal?.removeEventListener('abort', onAbort));

        (async () => {
          const writer = createEncryptedStreamWriter(req, key);
          await writer.start();

          for (const thread of job.threadPayloads) {
            if (signal?.aborted) throw Object.assign(new Error('复制已取消。'), { name: 'AbortError' });
            if (completedThreads.has(thread.key)) continue;
            const { codec, payload } = await compressMaybeAsync(thread.data, thread.key + '.json');
            sentWireBytes += payload.length;
            await writer.writeFrame(FRAME_TYPE.THREAD, {
              name: thread.key,
              size: thread.data.length,
              codec,
              hash: thread.hash
            }, payload);
            await writer.flush();
            report('会话：' + thread.title);
          }

          for (let index = 0; index < job.files.length; index++) {
            if (signal?.aborted) throw Object.assign(new Error('复制已取消。'), { name: 'AbortError' });
            const item = job.files[index];
            if (item.kind === 'dir') {
              if (completedDirs.has(item.name)) continue;
              await writer.writeFrame(FRAME_TYPE.DIR, { name: item.name });
              continue;
            }
            if (completedFiles.has(item.name)) continue;

            const fullPath = safePath(job.root, item.name);
            const stat = await lstat(fullPath);
            if (!stat.isFile() || stat.size !== item.size || stat.mtimeMs !== item.mtime || await realpath(fullPath) !== fullPath) {
              throw Object.assign(new Error('传输期间文件发生变化，请重新复制：' + item.name), { fatal: true, status: 409 });
            }

            const hash = createHash('sha256');
            let offset = 0;
            if (item.size > 0) {
              const stream = createReadStream(fullPath, { highWaterMark: FILE_CHUNK_SIZE });
              for await (const rawChunk of stream) {
                if (signal?.aborted) {
                  stream.destroy();
                  throw Object.assign(new Error('复制已取消。'), { name: 'AbortError' });
                }
                for (let pos = 0; pos < rawChunk.length; pos += FILE_CHUNK_SIZE) {
                  const part = rawChunk.subarray(pos, pos + FILE_CHUNK_SIZE);
                  hash.update(part);
                  const { codec, payload } = await compressMaybeAsync(part, item.name);
                  sentWireBytes += payload.length;
                  await writer.writeFrame(FRAME_TYPE.FILE_CHUNK, {
                    index,
                    name: item.name,
                    size: item.size,
                    offset,
                    mode: item.mode,
                    codec
                  }, payload);
                  offset += part.length;
                  sentBytes += part.length;
                  report(item.name);
                  await yieldTick();
                }
              }
            }
            if (offset !== item.size || (await lstat(fullPath)).mtimeMs !== item.mtime) {
              throw Object.assign(new Error('源文件已更新，请重新复制：' + item.name), { fatal: true, status: 409 });
            }
            await writer.writeFrame(FRAME_TYPE.FILE_END, {
              index,
              name: item.name,
              size: item.size,
              mode: item.mode,
              mtime: item.mtime,
              hash: hash.digest('hex')
            });
            sentFiles++;
            report(item.name);
          }

          await writer.writeFrame(FRAME_TYPE.DONE, {
            threads: job.threadPayloads.length,
            files: totalFiles,
            bytes: totalBytes
          });
          await writer.end();
        })().catch(err => {
          req.destroy(err);
          reject(err);
        });
      });

      report('已完成校验与保存', { phase: 'done', bytes: totalBytes, files: totalFiles, etaSeconds: 0 });
      return { ...result, transport: 'lan', endpoint, wireBytes: sentWireBytes };
    } catch (error) {
      lastError = error;
      if (signal?.aborted || error.name === 'AbortError' || error.fatal || attempt >= maxRetries) {
        throw error;
      }
      // Wait briefly before automatic resume retry
      await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }

  throw lastError || new Error('局域网传输失败。');
}
