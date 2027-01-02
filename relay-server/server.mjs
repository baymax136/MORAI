import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';
import { createShareManager } from './share-manager.mjs';
import { adminLifetime } from './admin-auth.mjs';
import { highlightAssets } from '../lib/highlight-assets.mjs';
import { previewAssets } from '../lib/preview-assets.mjs';
import {
  computeKeyFingerprint,
  computeRelayHostAuthProof,
  computeUserClientAuthProofFromHash,
  computeUserHostAuthProofFromHash
} from '../lib/tunnel-crypto.mjs';
import {
  PLANS,
  createRelayAuthStore,
  isSubscriptionActive,
  publicUserView,
  signSessionToken,
  verifySessionToken
} from './auth-store.mjs';

const HERE = resolve(fileURLToPath(new URL('.', import.meta.url)));
const REPO_ROOT = resolve(HERE, '..');
// A standalone relay gets these two scripts from its prebuilt static tree.
// Source mode serves public/ directly and needs the same CSP-safe split.
const l2dEntry = join(REPO_ROOT, 'node_modules', 'l2d', 'dist', 'index.js');
const l2dVendor = existsSync(l2dEntry) && existsSync(join(REPO_ROOT, 'public', 'index.html'))
  ? await import('../lib/pet-store.mjs') : null;

const MAX_WS_PAYLOAD = 128 * 1024;
const MAX_JSON_BODY = 64 * 1024;
const HEARTBEAT_INTERVAL_MS = 25_000;
const HOST_STALE_TIMEOUT_MS = 75_000;
const CLIENT_CONNECT_TIMEOUT_MS = 15_000;
const MAX_CLIENTS_PER_HOST_DEFAULT = 16;
const MAX_HOSTS = 2048;
const CONN_ID_BYTES = 16;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function uuidToBytes(uuid) {
  const hex = String(uuid || '').replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(hex)) return null;
  return Buffer.from(hex, 'hex');
}

function bytesToUuid(buf) {
  if (!buf || buf.length < CONN_ID_BYTES) return '';
  const hex = buf.subarray(0, CONN_ID_BYTES).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function safeEqualText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function normalizeOriginList(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,]+/);
  const out = [];
  for (const item of list) {
    const trimmed = String(item || '').trim();
    if (!trimmed) continue;
    try {
      const u = new URL(trimmed);
      if (['http:', 'https:'].includes(u.protocol) && !out.includes(u.origin)) {
        out.push(u.origin);
      }
    } catch { /* ignore invalid origin */ }
  }
  return out;
}

function normalizeIceUrlList(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,]+/);
  return list
    .map(item => String(item || '').trim())
    .filter(item => /^(?:stuns?|turns?):/i.test(item));
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function buildCookieHeader(name, value, { maxAge = 7 * 86400, secure = false } = {}) {
  return `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

async function readRawBody(req, limit = MAX_JSON_BODY) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw Object.assign(new Error('请求体过大。'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  const buf = await readRawBody(req, MAX_JSON_BODY);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('JSON 格式无效。'), { status: 400 });
  }
}

export function buildTurnCredentials({ turnSecret, turnUrls, stunUrls, connectionId, allowTurn = true, ttlSeconds = 600 }) {
  const iceServers = [];
  if (stunUrls?.length) {
    iceServers.push({ urls: stunUrls });
  }
  if (allowTurn && turnSecret && turnUrls?.length) {
    const expiry = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(3600, ttlSeconds));
    const safeId = String(connectionId || 'morai').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'morai';
    const username = `${expiry}:${safeId}`;
    const credential = createHmac('sha1', turnSecret).update(username).digest('base64');
    iceServers.push({ urls: turnUrls, username, credential });
  }
  return { iceServers, ttlSeconds };
}

function loadPageAsset(fileName) {
  const full = join(HERE, fileName);
  if (!existsSync(full)) return null;
  const body = readFileSync(full);
  return { type: 'text/html; charset=utf-8', body, gzip: gzipSync(body) };
}

function loadStaticAssets(staticDir) {
  const map = new Map();
  const addEntry = (urlPath, filePath, explicitType) => {
    if (!existsSync(filePath)) return;
    const body = readFileSync(filePath);
    const type = explicitType || MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream';
    map.set(urlPath, { type, body, gzip: gzipSync(body) });
  };

  if (staticDir && existsSync(join(staticDir, 'index.html'))) {
    const walk = (dir, prefix = '') => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : `/${entry.name}`;
        if (entry.isDirectory()) walk(full, rel);
        else addEntry(rel, full);
      }
    };
    walk(staticDir);
    if (map.has('/index.html')) {
      map.set('/', map.get('/index.html'));
      map.set('/settings', map.get('/index.html'));
    }
    return map;
  }

  const publicDir = join(REPO_ROOT, 'public');
  if (existsSync(join(publicDir, 'index.html'))) {
    for (const entry of readdirSync(publicDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      addEntry('/' + entry.name, join(publicDir, entry.name));
    }
    if (map.has('/index.html')) {
      map.set('/', map.get('/index.html'));
      map.set('/settings', map.get('/index.html'));
    }
    addEntry('/task-complete.mp3', join(REPO_ROOT, 'assets', '酱酱.mp3'), 'audio/mpeg');
    addEntry('/chatgpt-page.js', join(REPO_ROOT, 'lib', 'chatgpt-page.mjs'), 'text/javascript; charset=utf-8');
    addEntry('/tunnel-crypto.mjs', join(REPO_ROOT, 'lib', 'tunnel-crypto.mjs'), 'text/javascript; charset=utf-8');
    addEntry('/tunnel-mux.mjs', join(REPO_ROOT, 'lib', 'tunnel-mux.mjs'), 'text/javascript; charset=utf-8');
    addEntry('/relay-origins.mjs', join(REPO_ROOT, 'lib', 'relay-origins.mjs'), 'text/javascript; charset=utf-8');
    addEntry('/relay-client.mjs', join(REPO_ROOT, 'lib', 'relay-client.mjs'), 'text/javascript; charset=utf-8');

    for (const [route, body, type] of previewAssets()) map.set(route, { type, body, gzip: gzipSync(body) });
    if (l2dVendor) {
      const { moduleBytes, cubism2Bytes } = l2dVendor.loadL2dVendorAssets(l2dEntry);
      for (const [route, body] of [['/vendor/l2d.js', moduleBytes], ['/vendor/l2d-cubism2.js', cubism2Bytes]]) {
        map.set(route, { type: 'text/javascript; charset=utf-8', body, gzip: gzipSync(body) });
      }
    }
    const vendorMap = [
      ['/vendor/xlsx.js', join(REPO_ROOT, 'node_modules', '@e965', 'xlsx', 'dist', 'xlsx.full.min.js')],
      ['/vendor/marked.js', join(REPO_ROOT, 'node_modules', 'marked', 'lib', 'marked.esm.js')],
      ['/vendor/dompurify.js', join(REPO_ROOT, 'node_modules', 'dompurify', 'dist', 'purify.es.mjs')],
      ['/vendor/jsqr.js', join(REPO_ROOT, 'node_modules', 'jsqr', 'dist', 'jsQR.js')],
      ['/vendor/highlight.js', join(REPO_ROOT, 'node_modules', '@highlightjs', 'cdn-assets', 'es', 'highlight.min.js')],
      ...highlightAssets.map(([route, file]) => [route, join(REPO_ROOT, file)]),
      ['/vendor/katex/katex.mjs', join(REPO_ROOT, 'node_modules', 'katex', 'dist', 'katex.mjs')],
      ['/vendor/katex/katex.css', join(REPO_ROOT, 'node_modules', 'katex', 'dist', 'katex.min.css')]
    ];
    for (const [route, file] of vendorMap) addEntry(route, file);
    const katexFonts = join(REPO_ROOT, 'node_modules', 'katex', 'dist', 'fonts');
    if (existsSync(katexFonts)) {
      for (const name of readdirSync(katexFonts)) {
        if (name.endsWith('.woff2')) addEntry(`/vendor/katex/fonts/${name}`, join(katexFonts, name), 'font/woff2');
      }
    }
  }
  return map;
}

class IpRateLimiter {
  constructor(limitPerMinute = 180) {
    this.limit = limitPerMinute;
    this.buckets = new Map();
  }
  allow(ip) {
    const now = Date.now();
    const key = ip || 'unknown';
    let entry = this.buckets.get(key);
    if (!entry || now - entry.windowStart >= 60_000) {
      entry = { windowStart: now, count: 0 };
      this.buckets.set(key, entry);
    }
    entry.count += 1;
    if (this.buckets.size > 4096) {
      for (const [k, v] of this.buckets) {
        if (now - v.windowStart >= 60_000) this.buckets.delete(k);
      }
    }
    return entry.count <= this.limit;
  }
}

export function createRelayServer(options = {}) {
  const nodeId = options.nodeId || process.env.RELAY_NODE_ID || `relay-${randomBytes(3).toString('hex')}`;
  const publicOrigin = options.publicOrigin || process.env.RELAY_PUBLIC_ORIGIN || '';
  const peerOrigins = normalizeOriginList(options.peerOrigins ?? process.env.RELAY_PEER_ORIGINS);
  const accessToken = typeof options.accessToken === 'string'
    ? options.accessToken.trim()
    : String(process.env.RELAY_ACCESS_TOKEN || '').trim();
  const authStore = options.authStore || null;
  const authMode = authStore ? 'subscription' : (accessToken ? 'token' : 'open');
  const sessionSecret = options.sessionSecret || process.env.RELAY_SESSION_SECRET || accessToken || randomBytes(32).toString('hex');
  // Optional machine API credential, independent of interactive login.
  const adminApiToken = String(options.adminToken ?? process.env.RELAY_ADMIN_API_TOKEN ?? '').trim();
  const billingWebhookSecret = typeof options.billingWebhookSecret === 'string'
    ? options.billingWebhookSecret.trim()
    : String(process.env.BILLING_WEBHOOK_SECRET || '').trim();
  const turnSecret = typeof options.turnSecret === 'string'
    ? options.turnSecret.trim()
    : String(process.env.TURN_SECRET || '').trim();
  const stunUrls = normalizeIceUrlList(
    options.stunUrls ?? (process.env.STUN_URLS || 'stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478')
  );
  const turnUrls = normalizeIceUrlList(options.turnUrls ?? process.env.TURN_URLS);
  const staticDir = options.staticDir ?? process.env.RELAY_STATIC_DIR ?? join(HERE, 'static');
  // Releases swap the static directory atomically. Refresh the whole snapshot
  // on the first GET after a swap, including when rolling back a release.
  const serveStatic = options.serveStatic !== false;
  const staticIndex = serveStatic && staticDir ? join(staticDir, 'index.html') : null;
  const indexStat = () => staticIndex && statSync(staticIndex, { throwIfNoEntry: false });
  let snapshot = indexStat();
  let staticAssets = serveStatic ? loadStaticAssets(staticDir) : new Map();
  function getStaticAsset(pathname) {
    const current = indexStat();
    if (current && (current.ino !== snapshot?.ino || current.dev !== snapshot?.dev ||
        current.mtimeMs !== snapshot?.mtimeMs || current.size !== snapshot?.size)) {
      staticAssets = loadStaticAssets(staticDir);
      snapshot = current;
    }
    return staticAssets.get(pathname);
  }
  const portalAsset = loadPageAsset('portal.html');
  const adminAsset = loadPageAsset('admin.html');
  const logger = options.logger ?? console;
  const startedAt = Date.now();
  const rateLimiter = new IpRateLimiter(options.rateLimitPerMinute ?? 300);
  const authRateLimiter = new IpRateLimiter(options.authRateLimitPerMinute ?? 40);
  const adminRateLimiter = new IpRateLimiter(options.adminRateLimitPerMinute ?? 8);

  // hosts: hostId -> { hostId, hostPubKey, machineName, ownerUserId, keyId, maxClients, allowTurn, ws, lastSeen, lastAuthCheck, clients: Set<connectionId> }
  const hosts = new Map();
  // connections: connectionId -> { connectionId, connBytes, hostId, ownerUserId, host, clientWs, turnToken, allowTurn, state, createdAt, connectTimer }
  const connections = new Map();
  const shares = createShareManager({ store: authStore?.shares, node: publicOrigin || nodeId, hosts, connections,
    sendJson, closeConnection, logger });

  function sendJson(ws, payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function clientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
    return req.socket?.remoteAddress || 'unknown';
  }

  function isSecureRequest(req) {
    return publicOrigin.startsWith('https://') || req.headers['x-forwarded-proto'] === 'https';
  }

  function allowedCorsOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return '';
    if (publicOrigin && origin === publicOrigin) return origin;
    if (peerOrigins.includes(origin)) return origin;
    const reqHost = req.headers.host;
    if (reqHost && (origin === `https://${reqHost}` || origin === `http://${reqHost}`)) return origin;
    return '';
  }

  function applyCommonHeaders(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    const corsOrigin = allowedCorsOrigin(req);
    if (corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', corsOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Admin-Token');
      res.setHeader('Vary', 'Origin');
    }
  }

  function respondJson(res, status, data, extraHeaders = {}) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders
    });
    res.end(JSON.stringify(data));
  }

  function serveHtmlAsset(req, res, asset) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    );
    const acceptsGzip = req.headers['accept-encoding']?.includes('gzip');
    const payload = acceptsGzip ? asset.gzip : asset.body;
    const headers = {
      'Content-Type': asset.type,
      'Content-Length': payload.length,
      'Cache-Control': 'no-cache',
      Vary: 'Accept-Encoding'
    };
    if (acceptsGzip) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    res.end(payload);
  }

  function closeConnection(connectionId, reason = 'CLOSED', notifyHost = true, notifyClient = true) {
    const conn = connections.get(connectionId);
    if (!conn) return;
    connections.delete(connectionId);
    clearTimeout(conn.connectTimer);
    conn.host?.clients.delete(connectionId);
    if (notifyHost && conn.host?.ws?.readyState === WebSocket.OPEN) {
      sendJson(conn.host.ws, { type: 'peer.closed', connectionId, reason });
    }
    if (notifyClient && conn.clientWs?.readyState === WebSocket.OPEN) {
      sendJson(conn.clientWs, { type: 'peer.closed', connectionId, reason });
      try { conn.clientWs.close(1000, reason.slice(0, 64)); } catch {}
    }
  }

  function removeHost(hostId, expectedWs, reason = 'HOST_DISCONNECTED') {
    const existing = hosts.get(hostId);
    if (!existing || (expectedWs && existing.ws !== expectedWs)) return;
    hosts.delete(hostId);
    for (const cid of [...existing.clients]) {
      closeConnection(cid, reason, false, true);
    }
  }

  function countOnlineHostsForUser(userId) {
    let count = 0;
    for (const h of hosts.values()) {
      if (h.ownerUserId === userId && h.ws.readyState === WebSocket.OPEN) count++;
    }
    return count;
  }

  function kickUserSessions(userId, code = 'SUBSCRIPTION_EXPIRED', message = '您的公网中继访问授权已变更或到期。') {
    let kicked = 0;
    for (const [hostId, host] of [...hosts]) {
      if (host.ownerUserId !== userId) continue;
      kicked++;
      if (host.ws.readyState === WebSocket.OPEN) {
        sendJson(host.ws, { type: 'error', code, message });
        try { host.ws.close(4003, code.slice(0, 64)); } catch {}
      }
      for (const cid of [...host.clients]) {
        const conn = connections.get(cid);
        if (conn?.clientWs?.readyState === WebSocket.OPEN) {
          sendJson(conn.clientWs, { type: 'error', code, message });
        }
        closeConnection(cid, code, false, true);
      }
      hosts.delete(hostId);
    }
    return kicked;
  }

  function readAuthenticatedUserId(req, { portalOnly = false } = {}) {
    const cookies = parseCookies(req);
    const cookieToken = cookies.morai_portal_session;
    const authHeader = req.headers.authorization || '';
    const bearer = !portalOnly && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const verified = verifySessionToken(cookieToken || bearer, sessionSecret);
    if (portalOnly && verified?.scope !== 'portal') return '';
    return verified?.role === 'user' && verified.uid ? verified.uid : '';
  }

  function hasAdminApiToken(req) {
    const headerToken = typeof req.headers['x-admin-token'] === 'string' ? req.headers['x-admin-token'].trim() : '';
    return Boolean(adminApiToken && headerToken && safeEqualText(headerToken, adminApiToken));
  }

  async function handleAccountAndAdminRoutes(req, res, url) {
    const ip = clientIp(req);
    const secure = isSecureRequest(req);

    if (req.method === 'GET' && url.pathname === '/portal') {
      if (!portalAsset) return respondJson(res, 404, { error: '用户门户页面未启用。' });
      return serveHtmlAsset(req, res, portalAsset);
    }
    if (req.method === 'GET' && url.pathname === '/admin') {
      if (!adminAsset) return respondJson(res, 404, { error: '管理后台页面未启用。' });
      return serveHtmlAsset(req, res, adminAsset);
    }

    if (!authStore) {
      return respondJson(res, 503, { error: '当前中继节点未启用用户订阅模式。' });
    }

    // ---- User Portal APIs ----
    if (req.method === 'POST' && url.pathname === '/api/account/register') {
      if (!authRateLimiter.allow(ip)) return respondJson(res, 429, { error: '操作过于频繁，请稍后再试。' });
      const body = await readJsonBody(req);
      const { user, relayKey } = await authStore.registerUser(body);
      const token = signSessionToken({ role: 'user', uid: user.id, scope: 'portal' }, sessionSecret);
      return respondJson(
        res,
        201,
        { ok: true, user: publicUserView(user), relayKey, trialDays: authStore.trialDays },
        { 'Set-Cookie': buildCookieHeader('morai_portal_session', token, { secure }) }
      );
    }

    if (req.method === 'POST' && url.pathname === '/api/account/login') {
      if (!authRateLimiter.allow(ip)) return respondJson(res, 429, { error: '登录尝试过于频繁，请稍后再试。' });
      const body = await readJsonBody(req);
      const user = await authStore.loginUser(body);
      const token = signSessionToken({ role: 'user', uid: user.id, scope: 'portal' }, sessionSecret);
      return respondJson(
        res,
        200,
        { ok: true, user: publicUserView(user) },
        { 'Set-Cookie': buildCookieHeader('morai_portal_session', token, { secure }) }
      );
    }

    if (req.method === 'POST' && url.pathname === '/api/account/logout') {
      return respondJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': buildCookieHeader('morai_portal_session', '', { maxAge: 0, secure }) }
      );
    }

    if (url.pathname.startsWith('/api/account/')) {
      const keyAction = ['/api/account/relay-key', '/api/account/rotate-key'].includes(url.pathname);
      const onlineHostsRequest = req.method === 'GET' && url.pathname === '/api/account/online-hosts';
      const bearer = onlineHostsRequest && /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
      const directorySession = bearer && verifySessionToken(bearer, sessionSecret);
      const localDirectoryOnly = directorySession?.role === 'relay-directory' && directorySession.aud === publicOrigin;
      const uid = localDirectoryOnly ? directorySession.uid : readAuthenticatedUserId(req, { portalOnly: keyAction });
      if (!uid) return respondJson(res, 401, { error: keyAction ? '请重新登录用户中心后管理密钥。' : '请先登录用户中心。' });

      if (req.method === 'GET' && url.pathname === '/api/account/relay-key') {
        const relayKey = await authStore.readUserRelayKey(uid);
        return respondJson(res, 200, { ok: true, relayKey });
      }

      const user = await authStore.findById(uid);
      if (!user) return respondJson(res, 401, { error: '账号不存在，请重新登录。' });

      if (req.method === 'GET' && url.pathname === '/api/account/me') {
        return respondJson(res, 200, {
          ok: true,
          user: publicUserView(user),
          onlineHosts: countOnlineHostsForUser(user.id),
          plans: PLANS,
          relays: [...new Set([publicOrigin, ...peerOrigins].filter(Boolean))]
        });
      }

      if (onlineHostsRequest) {
        const sub = isSubscriptionActive(user);
        const list = [];
        for (const h of hosts.values()) {
          if (h.ownerUserId !== user.id || h.ws.readyState !== WebSocket.OPEN) continue;
          let fingerprint = '';
          try { fingerprint = await computeKeyFingerprint(h.hostPubKey); } catch {}
          list.push({
            hostId: h.hostId,
            machineName: h.machineName || 'MORAI',
            hostPublicKey: h.hostPubKey,
            fingerprint,
            online: true,
            lastSeen: h.lastSeen,
            clientsCount: h.clients.size
          });
        }
        if (localDirectoryOnly) return respondJson(res, 200, { hosts: sub.ok ? list : [] });

        if (sub.ok) {
          const known = new Set(list.map(host => host.hostId));
          const directories = await Promise.allSettled(peerOrigins.filter(origin => origin !== publicOrigin).map(async origin => {
            const token = signSessionToken({ role: 'relay-directory', uid: user.id, aud: origin }, sessionSecret, 30);
            const response = await fetch(`${origin}/api/account/online-hosts`, {
              headers: { Authorization: `Bearer ${token}` },
              redirect: 'error',
              signal: AbortSignal.timeout(2000)
            });
            if (!response.ok) return [];
            const { hosts } = await response.json();
            return Array.isArray(hosts) ? hosts : [];
          }));
          for (const result of directories) {
            if (result.status !== 'fulfilled') continue;
            for (const host of result.value) {
              if (!host || host.online !== true || typeof host.hostId !== 'string' || typeof host.hostPublicKey !== 'string'
                || known.has(host.hostId)) continue;
              list.push(host);
              known.add(host.hostId);
            }
          }
        }
        const relaySessionToken = sub.ok
          ? signSessionToken({ role: 'user', uid: user.id }, sessionSecret, 7 * 86400)
          : '';
        return respondJson(res, 200, {
          ok: true,
          user: publicUserView(user),
          subscription: sub,
          relays: [...new Set([publicOrigin, ...peerOrigins].filter(Boolean))],
          relaySessionToken,
          hosts: list
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/account/rotate-key') {
        const result = await authStore.rotateUserKey(user.id);
        kickUserSessions(user.id, 'KEY_REVOKED', '您已重置公网中继密钥，请在电脑端更新新密钥后重连。');
        return respondJson(res, 200, {
          ok: true,
          user: publicUserView(result.user),
          relayKey: result.relayKey
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/account/redeem') {
        const body = await readJsonBody(req);
        const result = await authStore.redeemCodeForUser(user.id, body?.code);
        return respondJson(res, 200, {
          ok: true,
          user: publicUserView(result.user),
          redeemed: result.redeemed
        });
      }

      return respondJson(res, 404, { error: '找不到该账号操作。' });
    }

    // ---- Payment Gateway Webhook (Idempotent & HMAC-SHA256 Verified) ----
    if (req.method === 'POST' && url.pathname === '/api/billing/webhook') {
      if (!billingWebhookSecret) return respondJson(res, 503, { error: '未配置支付回调密钥。' });
      const rawBuf = await readRawBody(req, MAX_JSON_BODY);
      const sigHeader = String(req.headers['x-billing-signature'] || '').trim();
      const expected = 'sha256=' + createHmac('sha256', billingWebhookSecret).update(rawBuf).digest('hex');
      if (!safeEqualText(sigHeader, expected)) {
        return respondJson(res, 403, { error: '支付回调签名校验失败。' });
      }
      const payload = JSON.parse(rawBuf.toString('utf8'));
      const result = await authStore.applyPaymentOrder(payload);
      return respondJson(res, 200, {
        ok: true,
        duplicate: result.duplicate,
        user: publicUserView(result.user)
      });
    }

    // ---- Admin APIs ----
    if (url.pathname.startsWith('/api/admin/')) {
      const post = req.method === 'POST';
      const authPath = post && ['/api/admin/login', '/api/admin/setup', '/api/admin/credentials', '/api/admin/logout'].includes(url.pathname);
      const sid = parseCookies(req).morai_admin_session;
      const admin = authStore.admin;
      const change = url.pathname === '/api/admin/credentials';
      const current = !authPath || change ? await admin.session(sid) : null;
      if (!current && (change || (!authPath && !hasAdminApiToken(req)))) {
        return respondJson(res, 401, { error: '请先登录管理后台。' });
      }
      const origin = req.headers.origin;
      if (post && (origin && origin !== publicOrigin && origin !== (secure ? 'https://' : 'http://') + req.headers.host ||
          !/^application\/json\b/i.test(req.headers['content-type'] || ''))) {
        return respondJson(res, 403, { error: '请从管理后台提交请求。' });
      }
      if (authPath) {
        const cookie = (value, maxAge) => ({ 'Set-Cookie': buildCookieHeader('morai_admin_session', value, { maxAge, secure }) });
        if (url.pathname === '/api/admin/logout') {
          await admin.logout(sid);
          return respondJson(res, 200, { ok: true }, cookie('', 0));
        }
        if (!adminRateLimiter.allow(ip)) return respondJson(res, 429, { error: '尝试过于频繁，请稍后再试。' });
        const body = await readJsonBody(req);
        const result = url.pathname === '/api/admin/login' ? await admin.login(body)
          : url.pathname === '/api/admin/setup' ? await admin.setup(body) : await admin.change(body, current);
        await admin.logout(sid);
        return respondJson(res, 200, { ok: true, username: result.username }, cookie(result.token, adminLifetime));
      }

      if (req.method === 'GET' && url.pathname === '/api/admin/signup-metrics') {
        return respondJson(res, 200, await authStore.signupMetrics(url.searchParams.get('days')));
      }
      if (req.method === 'GET' && url.pathname === '/api/admin/shares') {
        const params = Object.fromEntries(url.searchParams);
        await shares.flush();
        return respondJson(res, 200, await authStore.shares.list(params));
      }
      if (req.method === 'POST' && url.pathname === '/api/admin/shares/update') {
        const result = await authStore.shares.update(await readJsonBody(req));
        shares.update(result);
        return respondJson(res, 200, result);
      }
      if (url.pathname === '/api/admin/shares/policy') {
        if (req.method === 'GET') return respondJson(res, 200, { words: await shares.words() });
        if (req.method === 'POST') {
          const words = await authStore.shares.setWords((await readJsonBody(req))?.words);
          shares.syncPolicy(words);
          return respondJson(res, 200, { words });
        }
      }

      if (req.method === 'GET' && url.pathname === '/api/admin/overview') {
        const search = url.searchParams.get('search') || '';
        const users = await authStore.listUsers({ search, limit: 150 });
        const redeemCodes = await authStore.listRedeemCodes({ limit: 150 });
        const betaBatches = await authStore.listBetaBatches();
        return respondJson(res, 200, {
          ok: true,
          nodeId,
          dbBackend: authStore.backend,
          adminUsername: current?.username,
          plans: PLANS,
          stats: {
            onlineHosts: hosts.size,
            activeTunnels: connections.size,
            totalUsers: users.length
          },
          users: users.map(u => ({ ...u, onlineHosts: countOnlineHostsForUser(u.id) })),
          redeemCodes,
          betaBatches
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/admin/users/update') {
        const body = await readJsonBody(req);
        const updated = await authStore.adminUpdateUser(body?.userId, body);
        const check = isSubscriptionActive(updated);
        if (!check.ok) kickUserSessions(updated.id, check.code, check.message);
        return respondJson(res, 200, { ok: true, user: publicUserView(updated) });
      }

      if (req.method === 'POST' && url.pathname === '/api/admin/codes/generate') {
        const body = await readJsonBody(req);
        const codes = await authStore.createRedeemCodes(body || {});
        return respondJson(res, 201, { ok: true, codes });
      }

      if (req.method === 'GET' && url.pathname === '/api/admin/beta-codes') {
        const codes = await authStore.listBetaCodes(url.searchParams.get('batchId'));
        return respondJson(res, 200, { ok: true, codes });
      }

      if (req.method === 'POST' && url.pathname === '/api/admin/beta-codes/generate') {
        const codes = await authStore.createBetaCodes(await readJsonBody(req) || {});
        return respondJson(res, 201, { ok: true, codes });
      }

      if (req.method === 'POST' && url.pathname === '/api/admin/beta-codes/close') {
        const body = await readJsonBody(req);
        await authStore.closeBetaBatch(body?.batchId);
        await sweepExpiredSubscriptions();
        return respondJson(res, 200, { ok: true });
      }

      return respondJson(res, 404, { error: '找不到该管理接口。' });
    }

    return null;
  }

  const httpServer = createServer(async (req, res) => {
    applyCommonHeaders(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    const ip = clientIp(req);
    if (!rateLimiter.allow(ip)) {
      return respondJson(res, 429, { error: '请求过于频繁，请稍后重试。' });
    }

    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      return respondJson(res, 400, { error: '请求地址无效。' });
    }

    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        return respondJson(res, 200, {
          ok: true,
          mode: 'relay',
          authMode,
          dbBackend: authStore?.backend || 'none',
          nodeId,
          onlineHosts: hosts.size,
          activeTunnels: connections.size,
          hasTurn: Boolean(turnSecret && turnUrls.length),
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000)
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/relay/info') {
        return respondJson(res, 200, {
          mode: 'relay',
          authMode,
          protocolVersion: 1,
          nodeId,
          publicOrigin: publicOrigin || null,
          peers: peerOrigins,
          portalUrl: publicOrigin ? `${publicOrigin}/portal` : '/portal',
          requiresAccessToken: Boolean(authStore || accessToken),
          stunUrls,
          hasTurn: Boolean(turnSecret && turnUrls.length)
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/relay/turn-credentials') {
        const connectionId = url.searchParams.get('connectionId') || '';
        const token = url.searchParams.get('token') || '';
        const conn = connections.get(connectionId);
        if (!conn || !safeEqualText(token, conn.turnToken)) {
          return respondJson(res, 403, { error: '无效的 TURN 临时凭据请求。' });
        }
        return respondJson(res, 200, buildTurnCredentials({
          turnSecret,
          turnUrls,
          stunUrls,
          connectionId,
          allowTurn: conn.allowTurn !== false
        }));
      }

      if (url.pathname === '/portal' || url.pathname === '/admin' ||
          url.pathname.startsWith('/api/account/') || url.pathname.startsWith('/api/admin/') ||
          url.pathname === '/api/billing/webhook') {
        await handleAccountAndAdminRoutes(req, res, url);
        return;
      }

      const file = req.method === 'GET' && serveStatic && getStaticAsset(url.pathname);
      if (file) {
        const isSw = url.pathname === '/sw.js';
        const isHtml = file.type.startsWith('text/html');
        const connectTargets = ["'self'", 'ws:', 'wss:', 'blob:', 'data:', ...peerOrigins, ...peerOrigins.map(o => o.replace(/^http/, 'ws'))];
        if (url.pathname === '/tts-request.js') connectTargets.push('https:');
        res.setHeader(
          'Content-Security-Policy',
          `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; font-src 'self' data:; connect-src ${connectTargets.join(' ')}; img-src 'self' blob: data:; media-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`
        );
        if (url.pathname === '/workspace-runner.html') {
          res.setHeader('X-Frame-Options', 'SAMEORIGIN');
          res.setHeader('Content-Security-Policy', "sandbox allow-scripts allow-forms allow-downloads allow-modals; frame-ancestors 'self'; object-src 'none'");
        }
        if (isSw) res.setHeader('Service-Worker-Allowed', '/');
        const acceptsGzip = req.headers['accept-encoding']?.includes('gzip');
        const payload = acceptsGzip ? file.gzip : file.body;
        const headers = {
          'Content-Type': file.type,
          'Content-Length': payload.length,
          'Cache-Control': isHtml || isSw ? 'no-cache' : 'public, max-age=300',
          Vary: 'Accept-Encoding'
        };
        if (acceptsGzip) headers['Content-Encoding'] = 'gzip';
        res.writeHead(200, headers);
        res.end(payload);
        return;
      }

      return respondJson(res, 404, { error: 'Not Found' });
    } catch (error) {
      if (!res.headersSent) {
        const internalAdminError = url.pathname.startsWith('/api/admin/') && !error.status;
        respondJson(res, error.status || 500, { error: internalAdminError ? '后台服务暂不可用，请稍后重试。' : error.message || '服务内部错误。' });
      }
    }
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD
  });

  httpServer.on('upgrade', (req, socket, head) => {
    const ip = clientIp(req);
    if (!rateLimiter.allow(ip)) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      socket.destroy();
      return;
    }
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    if (url.pathname !== '/ws/relay') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      wss.emit('connection', ws, req);
    });
  });

  async function authenticateHostRegistration({ hostId, hostPubKey, keyId, proof, challenge }) {
    // 1. Per-user subscription key authentication (when authStore is enabled and keyId is provided)
    if (authStore && keyId) {
      const user = await authStore.findByKeyId(keyId, { useCache: false });
      if (!user) {
        return { ok: false, code: 'RELAY_AUTH_FAILED', message: '个人中继密钥无效或已重置，请前往用户中心核对。' };
      }
      const expected = await computeUserHostAuthProofFromHash({
        keyHashHex: user.keyHash,
        hostId,
        hostStaticPubB64: hostPubKey,
        challenge
      });
      if (!safeEqualText(proof, expected)) {
        return { ok: false, code: 'RELAY_AUTH_FAILED', message: '个人中继密钥校验失败，请核对是否复制完整。' };
      }
      const sub = isSubscriptionActive(user);
      if (!sub.ok) return sub;
      return {
        ok: true,
        ownerUserId: user.id,
        keyId: user.keyId,
        maxHosts: user.maxHosts,
        maxClients: user.maxClientsPerHost,
        allowTurn: user.allowTurn,
        betaActive: user.betaActive,
        subscription: publicUserView(user)
      };
    }

    // 2. Legacy shared RELAY_ACCESS_TOKEN fallback (if configured)
    if (accessToken) {
      const expected = await computeRelayHostAuthProof({
        hostId,
        hostStaticPubB64: hostPubKey,
        hostAuthSecret: accessToken,
        challenge
      });
      if (safeEqualText(proof, expected)) {
        return {
          ok: true,
          ownerUserId: '__cluster__',
          keyId: '',
          maxHosts: MAX_HOSTS,
          maxClients: MAX_CLIENTS_PER_HOST_DEFAULT,
          allowTurn: true,
          subscription: null
        };
      }
    }

    if (authStore) {
      return {
        ok: false,
        code: 'RELAY_AUTH_FAILED',
        message: '请先在用户中心注册获取个人中继密钥（mrk_...），再填入电脑端 MORAI。'
      };
    }

    if (accessToken) {
      return { ok: false, code: 'RELAY_AUTH_FAILED', message: '中继节点访问密钥校验失败。' };
    }

    return {
      ok: true,
      ownerUserId: '__open__',
      keyId: '',
      maxHosts: MAX_HOSTS,
      maxClients: MAX_CLIENTS_PER_HOST_DEFAULT,
      allowTurn: true,
      subscription: null
    };
  }

  async function authenticateClientConnect({ host, hostId, keyId, clientProof, sessionToken, cookieUserId, legacyToken, challenge, shareId }) {
    // Only the authenticated host can advertise a guest route. The second
    // secret is checked by that host inside the encrypted handshake.
    if (shareId !== undefined) {
      if (!await shares.allowed(host, shareId)) {
        return { ok: false, code: 'SHARE_CLOSED', message: '分享链接已失效或已被禁用。请联系分享者。' };
      }
      if (authStore && !host.ownerUserId.startsWith('__')) {
        const user = await authStore.findById(host.ownerUserId);
        if (!user) return { ok: false, code: 'SHARE_CLOSED', message: '分享已停止。' };
        const sub = isSubscriptionActive(user);
        if (!sub.ok) return sub;
        // Apply the owner's current connection limit, including active beta
        // entitlements. A guest still has no pairing or TURN access.
        return { ok: true, shareId, allowTurn: false, betaActive: user.betaActive };
      }
      return { ok: true, shareId, allowTurn: false };
    }
    // 1. Per-user multi-tenant check
    if (authStore && host.ownerUserId && !host.ownerUserId.startsWith('__')) {
      // 1a. Per-user relay key proof (from QR code #mrelay=...)
      if (keyId && clientProof) {
        const user = await authStore.findByKeyId(keyId, { useCache: true });
        if (!user) {
          return { ok: false, code: 'KEY_REVOKED', message: '中继密钥无效或已重置，请重新扫码配对。' };
        }
        const expected = await computeUserClientAuthProofFromHash({
          keyHashHex: user.keyHash,
          hostId,
          challenge
        });
        if (!safeEqualText(clientProof, expected)) {
          return { ok: false, code: 'RELAY_AUTH_FAILED', message: '用户中继密钥验证失败。' };
        }
        if (user.id !== host.ownerUserId) {
          return { ok: false, code: 'HOST_OFFLINE', message: '目标电脑当前不在线或不属于当前订阅账号。' };
        }
        const sub = isSubscriptionActive(user);
        if (!sub.ok) return sub;
        return { ok: true, ownerUserId: user.id, allowTurn: user.allowTurn, betaActive: user.betaActive, ownerVerified: true };
      }

      // 1b. Account login session (HttpOnly cookie or cross-node signed relaySessionToken)
      let sessionUid = cookieUserId || '';
      if (!sessionUid && sessionToken) {
        const verified = verifySessionToken(sessionToken, sessionSecret);
        if (verified?.role === 'user' && verified.uid) sessionUid = verified.uid;
      }
      if (sessionUid) {
        const user = await authStore.findById(sessionUid);
        if (!user) {
          return { ok: false, code: 'RELAY_AUTH_FAILED', message: '账号登录已失效，请重新登录。' };
        }
        // Strict multi-tenant isolation: User B can NEVER connect to User A's Host!
        if (user.id !== host.ownerUserId) {
          return { ok: false, code: 'HOST_OFFLINE', message: '目标电脑当前不在线或不属于当前登录账号。' };
        }
        const sub = isSubscriptionActive(user);
        if (!sub.ok) return sub;
        return { ok: true, ownerUserId: user.id, allowTurn: user.allowTurn, betaActive: user.betaActive, ownerVerified: true };
      }

      return { ok: false, code: 'RELAY_AUTH_FAILED', message: '请登录中继账号，或扫描电脑端公网二维码建立连接。' };
    }

    // 2. Legacy shared RELAY_ACCESS_TOKEN mode
    if (accessToken && !safeEqualText(String(legacyToken || ''), accessToken)) {
      return { ok: false, code: 'RELAY_AUTH_FAILED', message: '中继访问密钥无效。' };
    }
    return { ok: true, ownerUserId: host.ownerUserId, allowTurn: host.allowTurn };
  }

  wss.on('connection', (ws, req) => {
    const cookieUserId = req ? readAuthenticatedUserId(req) : '';
    const challenge = randomBytes(24).toString('base64url');
    let role = 'pending';
    let boundHostId = '';
    let boundConnectionId = '';
    let lastActivity = Date.now();

    sendJson(ws, {
      type: 'relay.hello',
      protocolVersion: 1,
      authMode,
      nodeId,
      challenge,
      requiresAccessToken: Boolean(authStore || accessToken),
      peers: peerOrigins,
      hasTurn: Boolean(turnSecret && turnUrls.length)
    });

    const authTimer = setTimeout(() => {
      if (role === 'pending') {
        try { ws.close(4001, 'AUTH_TIMEOUT'); } catch {}
      }
    }, 12_000);
    authTimer.unref?.();

    ws.on('pong', () => {
      lastActivity = Date.now();
      if (role === 'host' && boundHostId) {
        const h = hosts.get(boundHostId);
        if (h && h.ws === ws) h.lastSeen = lastActivity;
      }
    });

    ws.on('message', async (data, isBinary) => {
      lastActivity = Date.now();

      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (role === 'client') {
          const conn = connections.get(boundConnectionId);
          if (!conn || conn.state !== 'active' || conn.host.ws.readyState !== WebSocket.OPEN) return;
          if (!shares.forward(conn, 'up', buf.length)) return;
          const framed = Buffer.concat([conn.connBytes, buf]);
          conn.host.ws.send(framed, { binary: true });
          return;
        }
        if (role === 'host') {
          if (buf.length <= CONN_ID_BYTES) return;
          const cid = bytesToUuid(buf);
          const conn = connections.get(cid);
          if (!conn || conn.host.ws !== ws || conn.clientWs.readyState !== WebSocket.OPEN ||
              conn.shareId && conn.state !== 'active' || !shares.forward(conn, 'down', buf.length - CONN_ID_BYTES)) return;
          conn.clientWs.send(buf.subarray(CONN_ID_BYTES), { binary: true });
          return;
        }
        return;
      }

      let msg;
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch {
        try { ws.close(4002, 'INVALID_JSON'); } catch {}
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'ping') {
        if (role === 'host' && boundHostId) {
          const h = hosts.get(boundHostId);
          if (h && h.ws === ws) h.lastSeen = lastActivity;
        }
        sendJson(ws, { type: 'pong', ts: msg.ts || Date.now() });
        return;
      }

      if (role === 'pending') {
        if (msg.type === 'host.register') {
          const hostId = typeof msg.hostId === 'string' ? msg.hostId.trim() : '';
          const hostPubKey = typeof msg.hostPubKey === 'string' ? msg.hostPubKey.trim() : '';
          const machineName = typeof msg.machineName === 'string' ? msg.machineName.slice(0, 64) : '';
          const keyId = typeof msg.keyId === 'string' ? msg.keyId.trim() : '';
          const proof = typeof msg.proof === 'string' ? msg.proof : '';
          if (!/^[a-zA-Z0-9_-]{8,64}$/.test(hostId) || !/^[A-Za-z0-9_-]{40,128}$/.test(hostPubKey)) {
            sendJson(ws, { type: 'error', code: 'INVALID_HOST', message: '主机标识或公钥格式无效。' });
            ws.close(4003, 'INVALID_HOST');
            return;
          }

          const auth = await authenticateHostRegistration({ hostId, hostPubKey, keyId, proof, challenge });
          if (!auth.ok) {
            sendJson(ws, { type: 'error', code: auth.code, message: auth.message });
            ws.close(4003, auth.code.slice(0, 64));
            return;
          }

          const managedShares = msg.shareLinks === 2 && Boolean(getStaticAsset('/share.html') && getStaticAsset('/share-view.js'));
          let shareWords;
          if (managedShares) {
            try { shareWords = await shares.words(); }
            catch { ws.close(1011, 'SHARE_POLICY_UNAVAILABLE'); return; }
          }
          if (role !== 'pending' || ws.readyState !== WebSocket.OPEN) return;
          const existing = hosts.get(hostId);
          if (existing && (existing.hostPubKey !== hostPubKey || existing.ownerUserId !== auth.ownerUserId) &&
              existing.ws.readyState === WebSocket.OPEN) {
            sendJson(ws, { type: 'error', code: 'HOST_ID_CONFLICT', message: '该主机 ID 已被其他设备占用。' });
            ws.close(4009, 'HOST_ID_CONFLICT');
            return;
          }
          if (!existing && hosts.size >= MAX_HOSTS) {
            sendJson(ws, { type: 'error', code: 'RELAY_FULL', message: '当前中继节点已达容量上限。' });
            ws.close(4013, 'RELAY_FULL');
            return;
          }
          // Enforce per-user maxHosts subscription quota
          if (!existing && !auth.betaActive && !auth.ownerUserId.startsWith('__')) {
            const currentCount = countOnlineHostsForUser(auth.ownerUserId);
            if (currentCount >= auth.maxHosts) {
              sendJson(ws, {
                type: 'error',
                code: 'HOST_QUOTA_EXCEEDED',
                message: `当前订阅套餐最多同时在线 ${auth.maxHosts} 台电脑，请升级套餐或下线其他电脑。`
              });
              ws.close(4013, 'HOST_QUOTA_EXCEEDED');
              return;
            }
          }
          if (existing && existing.ws !== ws) {
            try { existing.ws.close(4000, 'REPLACED_BY_NEW_SESSION'); } catch {}
            removeHost(hostId, existing.ws, 'HOST_RECONNECTED');
          }

          clearTimeout(authTimer);
          role = 'host';
          boundHostId = hostId;
          const now = Date.now();
          hosts.set(hostId, {
            hostId,
            hostPubKey,
            machineName,
            ownerUserId: auth.ownerUserId,
            keyId: auth.keyId,
            maxClients: auth.maxClients,
            allowTurn: auth.allowTurn,
            betaActive: auth.betaActive,
            ws,
            lastSeen: now,
            lastAuthCheck: now,
            clients: new Set(),
            managedShares,
            shares: new Map()
          });
          sendJson(ws, {
            type: 'host.registered',
            shareLinks: managedShares ? 2 : 0,
            shareWords,
            nodeId,
            hostId,
            peers: peerOrigins,
            hasTurn: Boolean(auth.allowTurn && turnSecret && turnUrls.length),
            subscription: auth.subscription
          });
          logger.log?.(`[relay:${nodeId}] host online ${hostId.slice(0, 8)} owner=${auth.ownerUserId.slice(0, 8)} (${machineName || 'MORAI'})`);
          return;
        }

        if (msg.type === 'client.connect') {
          const hostId = typeof msg.hostId === 'string' ? msg.hostId.trim() : '';
          const host = hosts.get(hostId);
          if (!host || host.ws.readyState !== WebSocket.OPEN) {
            sendJson(ws, { type: 'error', code: 'HOST_OFFLINE', message: '目标电脑当前不在线，请确认电脑端 MORAI 已启动。' });
            ws.close(4004, 'HOST_OFFLINE');
            return;
          }

          const clientAuth = await authenticateClientConnect({
            host,
            hostId,
            shareId: msg.shareId,
            keyId: typeof msg.keyId === 'string' ? msg.keyId.trim() : '',
            clientProof: typeof msg.clientProof === 'string' ? msg.clientProof : '',
            sessionToken: typeof msg.sessionToken === 'string' ? msg.sessionToken.trim() : '',
            cookieUserId,
            legacyToken: msg.accessToken,
            challenge
          });
          if (role !== 'pending' || ws.readyState !== WebSocket.OPEN) return;
          if (!clientAuth.ok) {
            sendJson(ws, { type: 'error', code: clientAuth.code, message: clientAuth.message });
            ws.close(4003, clientAuth.code.slice(0, 64));
            return;
          }

          if (!clientAuth.betaActive && host.clients.size >= (host.maxClients || MAX_CLIENTS_PER_HOST_DEFAULT)) {
            sendJson(ws, { type: 'error', code: 'TOO_MANY_CLIENTS', message: '该电脑并发公网连接数已达当前套餐上限。' });
            ws.close(4013, 'TOO_MANY_CLIENTS');
            return;
          }

          clearTimeout(authTimer);
          role = 'client';
          const connectionId = randomUUID();
          const connBytes = uuidToBytes(connectionId);
          const turnToken = randomBytes(24).toString('base64url');
          boundConnectionId = connectionId;
          const connectTimer = setTimeout(() => {
            const c = connections.get(connectionId);
            if (c && c.state === 'handshaking') {
              sendJson(ws, { type: 'error', code: 'HANDSHAKE_TIMEOUT', message: '与电脑端安全握手超时。' });
              closeConnection(connectionId, 'HANDSHAKE_TIMEOUT', true, true);
            }
          }, CLIENT_CONNECT_TIMEOUT_MS);
          connectTimer.unref?.();

          if (clientAuth.betaActive) host.betaActive = true;
          const allowTurn = !clientAuth.shareId && Boolean(clientAuth.betaActive || (host.allowTurn && clientAuth.allowTurn));
          const conn = {
            connectionId,
            connBytes,
            hostId,
            ownerUserId: host.ownerUserId,
            shareId: clientAuth.shareId,
            verifiedUser: clientAuth.ownerVerified && !clientAuth.shareId ? clientAuth.ownerUserId : undefined,
            visitorId: typeof msg.visitorId === 'string' && /^[\w-]{16,64}$/.test(msg.visitorId) ? msg.visitorId : connectionId,
            host,
            clientWs: ws,
            turnToken,
            allowTurn,
            state: 'handshaking',
            createdAt: Date.now(),
            connectTimer
          };
          connections.set(connectionId, conn);
          host.clients.add(connectionId);

          const ice = buildTurnCredentials({ turnSecret, turnUrls, stunUrls, connectionId, allowTurn });
          sendJson(ws, {
            type: 'connect.assigned',
            connectionId,
            nodeId,
            turnToken,
            iceServers: ice.iceServers
          });
          sendJson(host.ws, {
            type: 'connect.incoming',
            connectionId,
            ...(clientAuth.shareId && { shareId: clientAuth.shareId }),
            iceServers: ice.iceServers,
            ownerVerified: Boolean(clientAuth.ownerVerified)
          });
          return;
        }

        sendJson(ws, { type: 'error', code: 'UNEXPECTED_MESSAGE', message: '请先完成角色注册或连接请求。' });
        ws.close(4002, 'UNEXPECTED_MESSAGE');
        return;
      }

      if (role === 'client') {
        const conn = connections.get(boundConnectionId);
        if (!conn || conn.host.ws.readyState !== WebSocket.OPEN) {
          closeConnection(boundConnectionId, 'HOST_OFFLINE', false, true);
          return;
        }
        if (['handshake.init', 'signal.offer', 'signal.ice', 'transport.mode'].includes(msg.type)) {
          sendJson(conn.host.ws, { ...msg, connectionId: boundConnectionId });
        }
        return;
      }

      if (role === 'host') {
        if (msg.type === 'host.shares') {
          const host = hosts.get(boundHostId);
          if (host?.ws === ws) shares.advertise(host, msg.links);
          return;
        }
        const cid = typeof msg.connectionId === 'string' ? msg.connectionId : '';
        const conn = connections.get(cid);
        if (!conn || conn.host.ws !== ws) return;
        if (msg.type === 'handshake.resp') {
          if (conn.state !== 'handshaking') return;
          if (conn.shareId) {
            conn.state = 'verifying';
            if (!await shares.opened(conn)) return closeConnection(cid, 'SHARE_CLOSED');
            if (!connections.has(cid)) return;
          }
          conn.state = 'active';
          if (conn.verifiedUser) void authStore?.ownerConnected?.(conn.verifiedUser).catch(() => {});
          clearTimeout(conn.connectTimer);
          sendJson(conn.clientWs, { type: 'handshake.resp', connectionId: cid, payload: msg.payload });
          return;
        }
        if (msg.type === 'handshake.reject') {
          sendJson(conn.clientWs, {
            type: 'handshake.reject',
            connectionId: cid,
            code: msg.code || 'AUTH_REQUIRED',
            message: msg.message || '设备未授权。'
          });
          closeConnection(cid, msg.code || 'AUTH_REQUIRED', false, true);
          return;
        }
        if (['signal.answer', 'signal.ice', 'transport.mode'].includes(msg.type)) {
          sendJson(conn.clientWs, { ...msg, connectionId: cid });
          return;
        }
        if (msg.type === 'peer.close') {
          closeConnection(cid, msg.reason || 'HOST_CLOSED', false, true);
        }
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (role === 'host' && boundHostId) {
        logger.log?.(`[relay:${nodeId}] host offline ${boundHostId.slice(0, 8)}`);
        removeHost(boundHostId, ws, 'HOST_DISCONNECTED');
      } else if (role === 'client' && boundConnectionId) {
        closeConnection(boundConnectionId, 'CLIENT_DISCONNECTED', true, false);
      }
    });

    ws.on('error', () => {
      clearTimeout(authTimer);
      if (role === 'host' && boundHostId) removeHost(boundHostId, ws, 'HOST_ERROR');
      else if (role === 'client' && boundConnectionId) closeConnection(boundConnectionId, 'CLIENT_ERROR', true, false);
    });
  });

  async function sweepExpiredSubscriptions() {
    if (!authStore) return;
    const betaOwners = new Set([...hosts.values()].filter(host => host.betaActive).map(host => host.ownerUserId));
    const checkedUsers = new Set();
    for (const host of [...hosts.values()]) {
      if (!host.ownerUserId || host.ownerUserId.startsWith('__') || checkedUsers.has(host.ownerUserId)) continue;
      checkedUsers.add(host.ownerUserId);
      try {
        const user = await authStore.findById(host.ownerUserId);
        if (!user) {
          kickUserSessions(host.ownerUserId, 'KEY_REVOKED', '账号不存在或已注销。');
          continue;
        }
        if (host.keyId && user.keyId !== host.keyId) {
          kickUserSessions(user.id, 'KEY_REVOKED', '您的中继密钥已重置，请在电脑端更新新密钥。');
          continue;
        }
        const sub = isSubscriptionActive(user);
        if (!sub.ok) {
          kickUserSessions(user.id, sub.code, sub.message);
        } else if (betaOwners.has(user.id) && !user.betaActive) {
          kickUserSessions(user.id, 'BETA_ENDED', '公测已结束，请通过现有订阅重新连接。');
        }
      } catch { /* keep online during transient DB blip */ }
    }
  }

  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const [hostId, host] of [...hosts]) {
      if (host.ws.readyState !== WebSocket.OPEN || now - host.lastSeen > HOST_STALE_TIMEOUT_MS) {
        try { host.ws.terminate(); } catch {}
        removeHost(hostId, host.ws, 'HOST_TIMEOUT');
      } else {
        try { host.ws.ping(); } catch {}
      }
    }
    for (const conn of [...connections.values()]) {
      if (conn.clientWs.readyState === WebSocket.OPEN) {
        try { conn.clientWs.ping(); } catch {}
      }
    }
    void sweepExpiredSubscriptions();
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref?.();

  async function listen({ host = '0.0.0.0', port = 8790 } = {}) {
    await new Promise((resolveListen, rejectListen) => {
      httpServer.once('error', rejectListen);
      httpServer.listen({ host, port }, () => {
        httpServer.off('error', rejectListen);
        resolveListen();
      });
    });
    const addr = httpServer.address();
    return {
      host: typeof addr === 'object' && addr ? addr.address : host,
      port: typeof addr === 'object' && addr ? addr.port : port,
      nodeId
    };
  }

  async function close() {
    clearInterval(heartbeat);
    for (const cid of [...connections.keys()]) closeConnection(cid, 'SERVER_SHUTDOWN', false, true);
    for (const host of [...hosts.values()]) {
      try { host.ws.close(1001, 'SERVER_SHUTDOWN'); } catch {}
    }
    hosts.clear();
    await shares.close();
    await new Promise(done => wss.close(() => done()));
    await new Promise(done => httpServer.close(() => done()));
  }

  return {
    nodeId,
    authMode,
    httpServer,
    wss,
    listen,
    close,
    sweepExpiredSubscriptions,
    kickUserSessions,
    stats: () => ({
      nodeId,
      authMode,
      onlineHosts: hosts.size,
      activeTunnels: connections.size,
      hostIds: [...hosts.keys()]
    })
  };
}

export async function openSubscriptionStore() {
  const envCandidates = [
    process.env.MORAI_RELAY_ENV_FILE,
    resolve(HERE, '../config/.env'),
    resolve(HERE, '../../config/.env'),
    resolve(HERE, '.env')
  ].filter(Boolean);
  for (const envFile of envCandidates) {
    if (existsSync(envFile) && typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(envFile);
      break;
    }
  }

  let authStore = null;
  const authModeEnv = String(process.env.RELAY_AUTH_MODE || '').trim().toLowerCase();
  const hasMysql = Boolean(process.env.MYSQL_HOST);
  const sqlitePath = process.env.RELAY_SQLITE_PATH || '';
  if (authModeEnv === 'subscription' || hasMysql || sqlitePath) {
    authStore = await createRelayAuthStore({
      mysql: hasMysql ? {
        host: process.env.MYSQL_HOST,
        port: Number(process.env.MYSQL_PORT || 3306),
        user: process.env.MYSQL_USER,
        password: process.env.MYSQL_PASSWORD,
        database: process.env.MYSQL_DATABASE,
        ssl: String(process.env.MYSQL_SSL || '').toLowerCase() === 'true',
        sslCaFile: process.env.MYSQL_SSL_CA_FILE
      } : null,
      sqlitePath: sqlitePath || resolve(HERE, '../../config/relay-auth.sqlite')
    });
  }
  return authStore;
}

// Standalone CLI entry
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const authStore = await openSubscriptionStore();
  if (authStore) console.log(`[MORAI Relay] 已启用用户订阅模式（存储后端：${authStore.backend}，新用户试用 ${authStore.trialDays} 天）`);
  const host = process.env.RELAY_BIND_HOST || '0.0.0.0';
  const port = Number(process.env.RELAY_PORT || 8790);
  const relay = createRelayServer({ authStore });
  const bound = await relay.listen({ host, port });
  console.log(`[MORAI Relay] 节点 ${bound.nodeId} 已启动：http://${bound.host}:${bound.port}`);
  const shutdown = () => {
    void relay.close().finally(() => authStore?.close?.()).finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
