import { randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { open, readFile } from 'node:fs/promises';
import { brotliDecompressSync, gunzipSync, gzipSync, inflateSync } from 'node:zlib';
import { BlockList, connect, isIPv4 } from 'node:net';
import { basename, dirname, extname, join } from 'node:path';
import { createServer as createTlsServer } from 'node:tls';
import { createSelfSignedCertificate, HashAlgorithm, SignatureAlgorithm } from 'werift';
import { WebSocketServer } from 'ws';
import { WEB_STREAM_WINDOW } from './tunnel-mux.mjs';
import { collectLanAddresses } from './workspace-copy-stream.mjs';
import { readWorkspaceFileInfo, streamWorkspaceFile, workspaceDirectoryPath } from './workspace-files.mjs';
import { serveFileVideo, serveProjectVideo, videoSelector } from './workspace-video.mjs';

// Project responses never run on a MORAI origin. A session serves either one
// static tree, one media file, or the explicitly selected loopback HTTP app.
const types = new Map(Object.entries({
  html: 'text/html', htm: 'text/html', xhtml: 'application/xhtml+xml',
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', geojson: 'application/geo+json', webmanifest: 'application/manifest+json',
  wasm: 'application/wasm', xml: 'application/xml', txt: 'text/plain', vtt: 'text/vtt', csv: 'text/csv',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', obj: 'model/obj', mtl: 'model/mtl',
  m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t', m4s: 'video/iso.segment',
  bin: 'application/octet-stream', data: 'application/octet-stream', atlas: 'text/plain',
  frag: 'text/plain', vert: 'text/plain', glsl: 'text/plain', webp: 'image/webp'
}));
const secret = () => randomBytes(24).toString('base64url');
const idle = 15 * 60_000;
const fail = (message, status = 400) => { throw Object.assign(Error(message), { status }); };
const clean = path => !/[\\:\0]/.test(path) && path.split('/').every(part =>
  part && !part.startsWith('.') && !/^(?:secrets?|credentials?|passwords?|tokens?|auth|package(?:-lock)?\.json|composer\.json)(?:[.-]|$)/i.test(part));
export const localPath = path => typeof path === 'string' && /^\/(?!\/)[^\s\\#]*$/.test(path) && path.length <= 8192;
const mediaKind = info => ['audio', 'video'].includes(info.kind);

// Only navigation responses on the isolated project origin get a player.
// Source downloads, fetch(), the public share sandbox and Range stay untouched.
const videoDocument = (req, res, mime) => res.videoRoute && req.method === 'GET' && !req.headers.range &&
  (['document', 'iframe'].includes(req.headers['sec-fetch-dest']) || (!req.headers['sec-fetch-dest'] &&
    req.headers.accept?.includes('text/html'))) && /^text\/html\b/i.test(mime);
function enhanceDocument(bytes, route) {
  const tag = '<script type="module" src="/.morai-video/player.js?route=' + route + '"></script>';
  const head = bytes.subarray(0, 4096).toString('latin1');
  const match = /<head(?:\s[^>]*)?>/i.exec(head) || /<!doctype[^>]*>/i.exec(head);
  const pos = match ? match.index + match[0].length : 0;
  return Buffer.concat([bytes.subarray(0, pos), Buffer.from(tag), bytes.subarray(pos)]);
}
const scripts = new Map();
async function playerScript(req, res, path) {
  if (req.method !== 'GET' || !res.videoRoute) return res.writeHead(404).end();
  const library = path === '/.morai-video/hls.js';
  const id = library ? 'hls' : res.videoRoute;
  if (!scripts.has(id)) {
    let data = await readFile(new URL(library ? '../public/hls-light.js' : '../public/video-player.js', import.meta.url));
    if (!library) data = Buffer.concat([data, Buffer.from('\nvideoEngine().observe({ local: ' + (id === 'lan') +
      ', load: () => import("/.morai-video/hls.js") });')]);
    scripts.set(id, { data, gzip: gzipSync(data) });
  }
  const { data, gzip } = scripts.get(id);
  const compress = /\bgzip\b/i.test(req.headers['accept-encoding']);
  if (compress) res.setHeader('Content-Encoding', 'gzip');
  const bytes = compress ? gzip : data;
  res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': bytes.length, Vary: 'Accept-Encoding' });
  res.end(bytes);
}

const reviewLimit = 4 * 1024 ** 2;
const tooLarge = () => fail('单个文本资源超过 4 MB，无法完成分享检查。', 413);
const reviewText = (type = '') => !/^text\/event-stream\b/i.test(type) &&
  (!type || /^(?:text\/|application\/(?:.*(?:json|xml)|(?:x-)?javascript|x-www-form-urlencoded|vnd\.apple\.mpegurl)|image\/svg\+xml|model\/(?:gltf\+json|obj|mtl))/i.test(type));

// Review the very bytes that will be sent, without streaming an unchecked
// prefix or re-opening a possibly changed file after inspection.
async function reviewedFile(info, review) {
  if (info.size > reviewLimit) tooLarge();
  const handle = await open(info.fullPath, 'r');
  try {
    const bytes = Buffer.alloc(info.size);
    let n = 0;
    while (n < bytes.length) {
      const { bytesRead } = await handle.read(bytes, n, bytes.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n !== bytes.length || (await handle.stat()).size !== n) fail('文件已变化，请重试。', 409);
    review(bytes.toString('utf8'), true);
    return bytes;
  } finally { await handle.close(); }
}

async function reviewedResponse(reply, review) {
  if (reply.statusCode === 206 || reply.headers['content-range']) fail('无法检查分段文本。', 403);
  const parts = [];
  let total = 0;
  for await (const part of reply) {
    if ((total += part.length) > reviewLimit) tooLarge();
    parts.push(part);
  }
  const bytes = Buffer.concat(parts);
  const encoding = reply.headers['content-encoding']?.toLowerCase();
  const charset = /charset=["']?([-\w]+)/i.exec(reply.headers['content-type'])?.[1] || 'utf-8';
  let text;
  try {
    const decompress = new Map([['gzip', gunzipSync], ['br', brotliDecompressSync], ['deflate', inflateSync]]);
    const raw = encoding && encoding !== 'identity' ? decompress.get(encoding)(bytes, { maxOutputLength: reviewLimit }) : bytes;
    text = new TextDecoder(charset).decode(raw);
  } catch { fail('无法检查此文本编码。', 403); }
  review(text, true);
  return bytes;
}

function staticSite(cwd, file, review) {
  if (typeof file !== 'string' || !clean(file)) fail('请选择项目中的网页或音视频文件。');
  const entry = readWorkspaceFileInfo(cwd, file);
  if (entry.fullPath !== join(workspaceDirectoryPath(cwd), file)) fail('请选择项目中的实际文件。', 403);
  const media = mediaKind(entry);
  if (!media && !/^\.x?html?$/.test(entry.ext)) fail('请选择 HTML 入口文件。');
  const root = workspaceDirectoryPath(cwd, dirname(file));
  const start = '/' + encodeURIComponent(basename(file));
  return {
    entry: media ? '/' : start,
    preflight: review && !media ? () => reviewedFile(entry, review) : undefined,
    info: media ? { kind: entry.kind, mime: entry.mime, size: entry.size, entry: start } : { kind: 'html', entry: start },
    async serve(req, res, path) {
      if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end('静态页面没有后端，请选择电脑上的服务端口。');
      if (path === '/.morai-video/player.js' || path === '/.morai-video/hls.js') return playerScript(req, res, path);
      if (media && path === '/') {
        const tag = entry.kind;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        const page = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
          '<style>body{margin:0;background:#111}video,audio{width:100%;height:100vh}</style>' +
          '<' + tag + ' playsinline controls autoplay preload="metadata" ' +
          (tag === 'video' && res.videoRoute ? 'data-morai-video' : 'src') + '="' + start + '"></' + tag + '>';
        return res.end(res.videoRoute && tag === 'video' ? enhanceDocument(Buffer.from(page), res.videoRoute) : page);
      }
      let rel;
      try { rel = decodeURIComponent(path.slice(1)); } catch { fail('路径无效。'); }
      if (rel.endsWith('/') || !rel) rel += 'index.html';
      if (!clean(rel) || media && rel !== entry.name) fail('文件不可用。', 403);
      const info = readWorkspaceFileInfo(root, rel);
      // A symlink cannot turn a public-looking asset into a hidden file.
      if (info.fullPath !== join(root, rel)) {
        fail('请使用目录内的实际文件。', 403);
      }
      const mime = types.get(extname(rel).slice(1).toLowerCase()) ||
        (mediaKind(info) || info.kind === 'image' ? info.mime : null);
      if (!mime) fail('此类型不属于静态网页资源。', 403);
      if (videoSelector(req) != null) return serveFileVideo(req, res, info);
      if (videoDocument(req, res, mime) && info.size <= reviewLimit) {
        const original = review ? await reviewedFile(info, review) : await readFile(info.fullPath);
        const bytes = enhanceDocument(original, res.videoRoute);
        return res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8', 'Content-Length': bytes.length }).end(bytes);
      }
      if (review && reviewText(mime)) {
        const bytes = await reviewedFile(info, review);
        res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8', 'Content-Length': bytes.length });
        return res.end(req.method === 'HEAD' ? undefined : bytes);
      }
      return streamWorkspaceFile(root, rel, req, res, false, mime);
    }
  };
}

// Some development servers bind localhost to ::1 only. Never resolve a
// user-supplied hostname or retry a POST after it has reached the app.
function projectRequest(target, method, path, headers, callback) {
  return httpRequest({ hostname: 'localhost', port: target, path, method, headers, agent: false,
    autoSelectFamily: true, lookup(_host, options, done) {
      if (!options.all) return done(null, '127.0.0.1', 4);
      done(null, [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }]);
    }
  }, callback);
}

function developmentSite({ port, apiPort, path = '/' }, blocked, review) {
  for (const value of [port, ...(apiPort == null ? [] : [apiPort])]) {
    if (!Number.isInteger(value) || value < 1 || value > 65535 ||
        blocked.includes(value) || [2375, 2376, 9222, 9229].includes(value)) fail('请选择有效的本机 HTTP 项目端口。');
  }
  if (!localPath(path) || /[^\x21-\x7e]/.test(path)) fail('请填写以 / 开始的页面路径。');
  const jars = new Map();
  const videoSession = secret();
  const destination = pathname => apiPort && /^\/api(?:\/|$)/.test(pathname) ? apiPort : port;
  return {
    entry: path,
    info: { kind: 'site', entry: path },
    preflight: review && (() => new Promise((resolve, reject) => {
      const target = destination(path.split('?', 1)[0]);
      const request = projectRequest(target, 'GET', path, { host: '127.0.0.1:' + target, accept: 'text/html' }, reply => {
        if (!reviewText(reply.headers['content-type'])) { reply.destroy(); resolve(); return; }
        reviewedResponse(reply, review).then(resolve, reject).finally(() => reply.destroy());
      });
      const timeout = setTimeout(() => request.destroy(Error('网站入口检查超时。')), 15000).unref();
      request.on('close', () => clearTimeout(timeout));
      request.on('error', () => reject(Object.assign(Error('无法检查网站入口，请确认项目正在运行。'), { status: 502 })));
      request.end();
    })),
    upgrade(req, socket, head) {
      const target = destination(req.url.split('?', 1)[0]);
      const host = '127.0.0.1:' + target;
      const headers = { host, origin: 'http://' + host, connection: 'Upgrade', upgrade: 'websocket' };
      for (const key of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol']) {
        if (req.headers[key]) headers[key] = req.headers[key];
      }
      const jar = jars.get(target);
      if (jar?.size) headers.cookie = [...jar.values()].join('; ');
      const request = projectRequest(target, 'GET', req.url, headers, reply => { reply.destroy(); socket.destroy(); });
      request.on('error', () => socket.destroy());
      socket.on('error', () => socket.destroy());
      socket.on('close', () => request.destroy());
      request.setTimeout(10000, () => request.destroy());
      request.on('upgrade', (reply, peer, initial) => {
        const accept = reply.headers['sec-websocket-accept'];
        if (socket.destroyed || reply.statusCode !== 101 || !accept) { socket.destroy(); peer.destroy(); return; }
        peer.setTimeout(0);
        peer.on('error', () => socket.destroy());
        socket.on('close', () => peer.destroy());
        const protocol = reply.headers['sec-websocket-protocol'];
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
          'Sec-WebSocket-Accept: ' + accept + '\r\n' + (protocol ? 'Sec-WebSocket-Protocol: ' + protocol + '\r\n' : '') + '\r\n');
        if (initial.length) socket.write(initial);
        if (head.length) peer.write(head);
        peer.pipe(socket).pipe(peer);
      });
      request.end();
    },
    serve(req, res, pathname) {
      if (pathname === '/.morai-video/player.js' || pathname === '/.morai-video/hls.js') return playerScript(req, res, pathname);
      if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(req.method)) return res.writeHead(405).end();
      const target = destination(pathname);
      const host = '127.0.0.1:' + target;
      const origin = 'http://' + host;
      const headers = { host };
      // Never forward the tunnel credentials, browser cookies or proxy headers.
      for (const key of ['accept', 'accept-language', 'content-type', 'content-length', 'range', 'if-range',
        'if-none-match', 'if-modified-since', 'authorization', 'x-requested-with', 'x-csrf-token', 'x-xsrf-token']) {
        if (req.headers[key]) headers[key] = req.headers[key];
      }
      if (req.headers.origin) headers.origin = origin;
      if (req.headers.referer) headers.referer = origin + '/';
      const jar = jars.get(target) || new Map();
      jars.set(target, jar);
      if (jar.size) headers.cookie = [...jar.values()].join('; ');
      if (videoSelector(req) != null) {
        if (req.method !== 'GET' || !/[?&]__morai_hls=[\w.-]+$/.test(req.url)) return res.writeHead(400).end();
        const resource = req.url.replace(/[?&]__morai_hls=[\w.-]+$/, '');
        const mediaHeaders = { host, accept: 'video/*' };
        for (const key of ['cookie', 'authorization']) if (headers[key]) mediaHeaders[key] = headers[key];
        return serveProjectVideo(req, res, {
          format: extname(pathname).toLowerCase(), identity: JSON.stringify([videoSession, resource, mediaHeaders]),
          request: (range, callback) => projectRequest(target, 'GET', resource,
            range ? { ...mediaHeaders, range } : mediaHeaders, callback)
        });
      }
      const upstream = projectRequest(target, req.method, req.url, headers, reply => {
        for (const cookie of reply.headers['set-cookie'] || []) {
          const pair = cookie.split(';', 1)[0], key = pair.split('=', 1)[0];
          if (/;\s*max-age=0(?:;|$)/i.test(cookie)) jar.delete(key);
          else if (key && pair.length <= 4096 && (jar.size < 64 || jar.has(key))) jar.set(key, pair);
        }
        const out = {};
        for (const key of ['content-type', 'content-length', 'content-encoding', 'content-range', 'accept-ranges',
          'etag', 'last-modified', 'content-language', 'content-disposition', 'allow']) {
          if (reply.headers[key]) out[key] = reply.headers[key];
        }
        if (reply.headers.location) {
          let url;
          try { url = new URL(reply.headers.location, origin + req.url); } catch {}
          if (!url || ![origin, 'http://localhost:' + target].includes(url.origin) || !localPath(url.pathname)) {
            reply.destroy();
            return res.writeHead(502).end('网页跳转超出所选服务。');
          }
          out.location = url.pathname + url.search + url.hash;
        }
        const enhance = reply.statusCode === 200 && videoDocument(req, res, out['content-type']) &&
          !out['content-encoding'] && Number(out['content-length'] || 0) <= reviewLimit;
        if (enhance || review && req.method !== 'HEAD' && reviewText(out['content-type'])) {
          reviewedResponse(reply, review || (() => {})).then(bytes => {
            if (enhance) {
              bytes = enhanceDocument(bytes, res.videoRoute);
              out['content-length'] = bytes.length;
              delete out.etag;
            }
            res.writeHead(reply.statusCode, out);
            res.end(bytes);
          }).catch(error => {
            reply.destroy();
            if (res.headersSent) return res.destroy();
            res.writeHead(error.status || 502, { 'Content-Type': 'text/plain; charset=utf-8' }).end('分享内容未通过文字检查。');
          });
          return;
        }
        res.writeHead(reply.statusCode, out);
        reply.on('error', () => res.destroy());
        reply.pipe(res);
      });
      upstream.on('error', () => {
        if (res.headersSent) return res.destroy();
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }).end('无法连接电脑上的 HTTP 服务，请检查项目是否运行在 127.0.0.1:' + target + '。');
      });
      upstream.setTimeout(120_000, () => upstream.destroy());
      res.on('close', () => upstream.destroy());
      req.pipe(upstream);
    }
  };
}

export function createProjectSite(cwd, data, blocked = [], review) {
  return data.file != null ? staticSite(cwd, data.file, review) : developmentSite(data, blocked, review);
}

// A socket carries HTTP only to the session's own server. A bounded window
// keeps a paused video from filling the relay or the WebView's message queue.
function tunnel(ws, port, windowSize) {
  const socket = connect(port, '127.0.0.1');
  let pending = 0, ended = false;
  function pump() {
    // Respect the phone's queue even if a single TCP read spans many packets.
    while (pending < windowSize && ws.readyState === 1 && socket.readableLength) {
      const data = socket.read(Math.min(socket.readableLength, 32768));
      if (!data) break;
      ws.send(data);
      pending++;
    }
  }
  socket.on('readable', pump);
  ws.on('message', (bytes, binary) => {
    if (binary) {
      socket.write(bytes, () => { if (ws.readyState === 1) ws.send('read'); });
    } else if (bytes.toString() === 'written' && pending > 0) {
      if (--pending === 0 && ended) ws.close();
      else pump();
    } else ws.close();
  });
  socket.on('error', () => ws.close());
  socket.on('close', () => { ended = true; if (!pending) ws.close(); });
  ws.on('close', () => socket.destroy());
  ws.on('error', () => socket.destroy());
}

// Only the paired shell gets the pin and token. The LAN listener never serves
// plain HTTP or accepts a destination from the phone. The same loopback site
// checks the Host, session cookie and origin for either transport.
async function lanTunnel(network, addresses, port, clients, lanPorts) {
  const match = typeof network === 'string' && /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(network);
  if (!match || !isIPv4(match[1]) || +match[2] < 8 || +match[2] > 30) return;
  const subnet = new BlockList();
  subnet.addSubnet(match[1], +match[2]);
  const address = addresses().find(ip => isIPv4(ip) && subnet.check(ip));
  if (!address) return;

  const { keyPem, certPem } = await createSelfSignedCertificate({
    signature: SignatureAlgorithm.ecdsa_3, hash: HashAlgorithm.sha256_4
  });
  const pin = new X509Certificate(certPem).fingerprint256.replaceAll(':', '');
  const token = Buffer.from(secret());
  const listener = createTlsServer({ key: keyPem, cert: certPem, handshakeTimeout: 2000 }, socket => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(2000, () => socket.destroy());
    socket.setNoDelay(true);
    function authenticate() {
      const bytes = socket.read(token.length);
      if (!bytes) return;
      socket.off('readable', authenticate);
      if (bytes.length !== token.length || !timingSafeEqual(bytes, token)) return socket.destroy();
      const local = connect(port, '127.0.0.1');
      local.on('error', () => socket.destroy());
      socket.on('close', () => local.destroy());
      local.once('connect', () => {
        const localPort = local.localPort;
        lanPorts.add(localPort);
        local.once('close', () => lanPorts.delete(localPort));
        socket.setTimeout(0);
        // The phone waits for this byte before sending any HTTP data.
        socket.write(Buffer.from([1]));
        socket.pipe(local).pipe(socket);
      });
    }
    socket.on('readable', authenticate);
  });
  listener.maxConnections = 24;
  listener.prependListener('connection', socket => {
    if (socket.remoteAddress !== match[1]) return socket.destroy();
    clients.add(socket);
    socket.once('close', () => clients.delete(socket));
  });
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, address, resolve);
  });
  listener.unref();
  return { listener, route: { address, port: listener.address().port, pin, token: token.toString() } };
}

export function createWorkspaceWeb({ addresses = collectLanAddresses, allowLan = true } = {}) {
  const sessions = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 48 * 1024 });
  async function start(owner, cwd, data, blocked = [], loopback = false) {
    if (!data || (!cwd && data.file != null) || !['android', 'lan'].includes(data.mode)) fail('请选择工作区和连接方式。');
    if (sessions.size >= 16) fail('网页调试数量已达上限，请先停止不用的网页。', 429);
    const native = data.mode === 'android';
    if (native && (!Number.isInteger(data.phonePort) || data.phonePort < 1024 || data.phonePort > 65535)) fail('手机调试端口无效。');
    const address = native || loopback ? '127.0.0.1' : allowLan && addresses().find(ip => !ip.includes(':'));
    if (!address) fail('未找到局域网地址，请让手机和电脑连接同一网络，或使用新版安卓 App。');
    const site = createProjectSite(cwd, data, blocked);
    const id = secret(), cookie = 'mw_' + secret().slice(0, 10) + '=' + secret();
    const boot = '/.morai-open/' + secret();
    const clients = new Set();
    const lanPorts = new Set();
    let host, timer, lan, opened = false;
    const server = createServer(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'");
      try {
        if (!host || req.headers.host !== host || !localPath(req.url) || req.headers['service-worker']) return res.writeHead(403).end();
        const authorized = req.headers.cookie?.split(/;\s*/).includes(cookie);
        if (req.url === boot && req.method === 'GET' && (!opened || authorized)) {
          opened = true;
          return res.writeHead(303, { 'Set-Cookie': cookie + '; HttpOnly; SameSite=Lax; Max-Age=7200; Path=/', Location: site.entry }).end();
        }
        if (!authorized || req.headers.origin && req.headers.origin !== 'http://' + host ||
            ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) && req.headers['sec-fetch-mode'] !== 'navigate') {
          return res.writeHead(403).end();
        }
        timer.refresh();
        // An open-ended Range can carry an entire film in one request.
        // Backpressure draining is activity even without a second GET.
        res.on('drain', () => timer.refresh());
        res.videoRoute = !native || lanPorts.has(req.socket.remotePort) ? 'lan' : 'tunnel';
        await site.serve(req, res, req.url.split('?', 1)[0]);
      } catch (error) {
        if (res.headersSent) return res.destroy();
        res.writeHead(error.status || 404).end();
      }
    });
    server.maxConnections = 40;
    server.on('upgrade', (req, socket, head) => {
      if (!site.upgrade || !host || req.headers.host !== host || req.method !== 'GET' || !localPath(req.url) ||
          req.headers.upgrade?.toLowerCase() !== 'websocket' || req.headers.origin !== 'http://' + host ||
          !req.headers.cookie?.split(/;\s*/).includes(cookie)) return socket.destroy();
      timer.refresh();
      site.upgrade(req, socket, head);
    });
    server.on('connection', socket => {
      clients.add(socket);
      socket.on('close', () => clients.delete(socket));
    });
    function close() {
      clearTimeout(timer);
      sessions.delete(id);
      lan?.listener.close();
      server.close();
      for (const socket of clients) socket.destroy();
    }
    // Reserve a slot before the async listen/certificate work. Revocation
    // while opening must also invalidate the soon-to-be-issued credentials.
    sessions.set(id, { owner, close: () => sessions.delete(id) });
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, address, resolve);
      });
    } catch (error) {
      sessions.delete(id);
      throw error;
    }
    const port = server.address().port;
    host = address + ':' + (native ? data.phonePort : port);
    if (native && allowLan && data.webLan) {
      // Missing interfaces, certificate or firewall support must not prevent
      // opening the project over the paired tunnel.
      lan = await lanTunnel(data.webLan, addresses, port, clients, lanPorts).catch(() => undefined);
    }
    if (!sessions.has(id)) {
      close();
      fail('网页调试已停止。', 410);
    }
    // Older Android releases have a 20-packet queue. Never increase their window.
    const windowSize = data.webWindow === WEB_STREAM_WINDOW ? WEB_STREAM_WINDOW : 12;
    sessions.set(id, { owner, native, port, close, windowSize });
    timer = setTimeout(close, idle);
    timer.unref();
    server.unref();
    return { id, url: 'http://' + host + boot, ...(lan && { lan: lan.route }) };
  }
  function stop(owner, id) {
    const session = sessions.get(id);
    if (session?.owner === owner) session?.close();
  }
  function upgrade(owner, id, req, socket, head) {
    const session = sessions.get(id);
    if (!session?.native || owner !== session.owner) return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => tunnel(ws, session.port, session.windowSize));
  }
  // A LAN connection can outlive the relay socket that authorized the session.
  function close(matches = () => true) {
    for (const session of sessions.values()) if (matches(session.owner)) session.close();
  }
  return { start, stop, upgrade, close };
}
