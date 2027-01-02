import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { basename, join } from 'node:path';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { readRecord, writeRecord } from '../desktop/update-storage.mjs';
import { sharePolicy, shareTitle } from './share-policy.mjs';
import { workspaceDirectoryPath } from './workspace-files.mjs';
import { collectLanAddresses } from './workspace-copy-stream.mjs';
import { createProjectSite, localPath } from './workspace-web.mjs';

const secret = () => randomBytes(24).toString('base64url');
const fail = (message, status = 400) => { throw Object.assign(Error(message), { status }); };
const escapeText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// A snapshot is intentionally independent of thread IDs, workspaces, live
// history, attachment URLs and all other paired APIs.
function snapshot(messages, title) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 1000) fail('请选择 1 到 1000 条文字消息。');
  const rows = messages.map(message => {
    const { kind, text } = message || {};
    if (!['userMessage', 'agentMessage'].includes(kind) || typeof text !== 'string' || !text.trim()) fail('只能分享提问和助手回复的文字。');
    const user = kind === 'userMessage';
    return '<section' + (user ? ' class="user"' : '') + '><h2>' + (user ? '提问' : '助手回复') +
      '</h2><div>' + escapeText(text) + '</div></section>';
  });
  const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escapeText(title) + ' · MORAI</title>' +
    '<style>html{color-scheme:light dark}body{margin:0 auto;padding:28px 18px;max-width:740px;' +
    'font:16px/1.7 system-ui,sans-serif;overflow-wrap:anywhere}header{font-size:14px;color:light-dark(#536174,#b6c4d4)}' +
    'strong{letter-spacing:.12em;margin-right:12px}section{margin:24px 0;padding:0 16px}h2{margin:0 0 6px;font-size:14px;' +
    'color:light-dark(#17605d,#7ddcd1)}div{white-space:pre-wrap}.user{border-radius:16px;padding:16px;' +
    'background:light-dark(#eff4f7,#242d38)}</style><header><strong>MORAI</strong>' + escapeText(title) + ' · 只读 · ' +
    rows.length + ' 条消息</header><main>' + rows.join('') + '</main></html>';
  return {
    entry: '/', info: { kind: 'chat', entry: '/' },
    serve(req, res) {
      if (req.method !== 'GET' || req.url !== '/') return res.writeHead(404).end();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" }).end(html);
    }
  };
}

// Each grant has a distinct listener. A relay visitor is forwarded exclusively
// to that loopback port. LAN browsers receive their own session cookie, never
// the reusable link secret or a paired MORAI cookie from this listener.
export function createShareLinks({ allowLan = true, addresses = collectLanAddresses, dir,
  relayOrigin = () => '', identity, changed = () => {}, stamp = () => undefined } = {}) {
  const links = new Map();
  const file = id => join(dir, id + '.json');
  // Ended entries never contain a grant, a path or conversation text.
  let history = [];
  function saveHistory(rows) {
    history = rows.slice(0, 50);
    if (!dir) return;
    try { writeRecord(file('history'), history); }
    catch { console.warn('无法保存分享历史摘要，请检查数据目录权限。'); }
  }
  function rememberEnd({ owner, origin, id, createdAt, title, kind, scope }, state, endedAt = Date.now()) {
    saveHistory([{ owner, origin, stamp: stamp(owner, origin), id, createdAt, title, kind, scope, state, endedAt },
      ...history.filter(row => row.id !== id)]);
  }
  function forget(owner, id) {
    saveHistory(history.filter(row => row.owner !== owner || row.id !== id));
  }
  const policies = new Map();
  let fallback = sharePolicy();
  if (dir) {
    try { fallback = sharePolicy(readRecord(file('policy'))?.words); } catch {}
  }
  function setPolicy(origin, words) {
    const policy = sharePolicy(words);
    policies.set(origin, policy);
    if (!relayOrigin() || relayOrigin() === origin) {
      fallback = policy;
      if (dir) {
        try { writeRecord(file('policy'), { words: policy.words }); }
        catch { console.warn('无法缓存分享词表，本次仍使用最新词表。'); }
      }
    }
    for (const link of links.values()) {
      if (link.origin ? origin !== link.origin : fallback !== policy) continue;
      try { link.check(); } catch { link.close(); }
    }
  }
  function control(origin, states) {
    if (!Array.isArray(states)) return;
    for (const entry of states) {
      const { id, state } = entry || {};
      const link = links.get(id);
      if (!origin || !link?.result || link.origin !== origin) continue;
      if (['terminated', 'expired', 'revoked'].includes(state)) link.close();
      else if (['active', 'disabled'].includes(state) && link.disabled !== (state === 'disabled')) {
        link.disabled = state === 'disabled';
        if (state === 'disabled') link.disconnect();
        try { link.save(); } catch { link.close(); }
      }
    }
  }
  const lanAddress = () => allowLan && addresses().find(ip => !ip.includes(':'));
  function list(owner) {
    return {
      relay: Boolean(relayOrigin()), lan: Boolean(lanAddress()), management: true,
      history: history.filter(row => row.owner === owner && row.stamp === stamp(owner, row.origin))
        .map(({ id, createdAt, title, kind, scope, state, endedAt }) => ({ id, createdAt, title, kind, scope, state, endedAt })),
      links: [...links.values()].filter(link => link.owner === owner && link.result && link.expiresAt > Date.now())
        .map(link => link.result)
    };
  }
  function advertised(origin) {
    // Keep paused IDs registered. Omitting one permanently revokes it at the
    // relay. The host rejects new visits and closes existing sessions itself.
    return [...links.values()].filter(link => link.origin === origin && link.result && link.expiresAt > Date.now())
      .map(({ id, expiresAt, createdAt, info }) => ({ id, expiresAt, createdAt, title: info.title, kind: info.kind }));
  }
  function authorize(origin, id, token) {
    const link = links.get(id);
    if (!origin || link?.result?.state !== 'active' || link.origin !== origin || link.expiresAt <= Date.now() ||
        typeof token !== 'string' || !/^[\w-]{32}$/.test(token) ||
        !timingSafeEqual(Buffer.from(link.token), Buffer.from(token))) return;
    const generation = link.generation;
    return { port: link.port, key: link.key, info: link.info,
      active: () => links.get(id) === link && link.generation === generation &&
        link.result.state === 'active' && link.expiresAt > Date.now() };
  }
  async function create(owner, data, project, saved, replace) {
    if (!owner || !['lan', 'relay'].includes(data?.scope)) fail('请选择分享网络和有效期。');
    const createdAt = saved?.createdAt ?? Date.now();
    const expiresAt = data.expiresAt ?? ([10, 60, 1440, 10080].includes(data.minutes) ? createdAt + data.minutes * 60000 : 0);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || !Number.isFinite(new Date(expiresAt).getTime())) {
      fail('请选择未来的到期时间。');
    }
    if (links.size >= 16 && !replace) fail('分享链接已达上限，请先撤销不用的链接。', 429);
    const remote = data.scope === 'relay';
    const origin = remote ? saved?.origin || relayOrigin() : '';
    if (remote && !origin) fail('未连接支持链接分享的公网中继，请检查中继版本和连接状态。', 409);
    const address = remote ? '127.0.0.1' : saved ? allowLan && saved.address : lanAddress();
    if (!address) fail('当前无法使用局域网分享，请检查局域网地址和仅本机模式。', 409);
    const review = (text, markup) => {
      if ((policies.get(origin) || fallback).matches(text, markup)) fail('分享内容命中敏感词，请修改后重试。', 403);
    };
    const cwd = project && data.file != null ? saved?.cwd || workspaceDirectoryPath(project.cwd) : project?.cwd;
    if (replace && data.file != null && cwd !== project.cwd) fail('项目路径已变化。', 403);
    const makeSite = () => project ? createProjectSite(cwd, data, project.blocked, review) :
      snapshot(data.messages, shareTitle(data.title, 'chat'));
    // A removable drive may mount after login. Keep the grant but revalidate
    // the original real path, type and file boundaries on each request.
    const site = saved?.staticSite && data.file != null ? {
      ...saved.staticSite,
      serve(req, res, path) {
        if (workspaceDirectoryPath(cwd) !== cwd) fail('项目路径已变化。', 403);
        const current = makeSite();
        if (current.info.kind !== saved.staticSite.info.kind) fail('文件类型已变化。', 403);
        return current.serve(req, res, path);
      }
    } : makeSite();
    const id = saved?.id || secret(), token = saved?.token || secret(), key = secret();
    const title = shareTitle(data.title, site.info.kind);
    if (replace && replace.link.info.kind !== site.info.kind) fail('文件类型已变化。', 403);
    const info = { ...site.info, title, expiresAt };
    const source = !project ? { messages: data.messages.map(({ kind, text }) => ({ kind, text })) } :
      data.file != null ? { file: data.file } : { port: data.port, apiPort: data.apiPort, path: site.entry };
    function check() {
      review(title);
      if (source.messages) review(source.messages.map(m => m.text).join('\n'));
      else review(source.file ? basename(source.file) : source.path);
    }
    check();
    const label = !project ? '会话 · ' + data.messages.length + ' 条消息' :
      data.file != null ? basename(data.file) : '网站 · ' + data.port + site.entry.split('?')[0];
    const boot = '/.morai-open/' + token;
    const cookie = 'ml_' + secret().slice(0, 12) + '=';
    const visitors = new Map(), sockets = new Set();
    let host, timer, retry;
    const valid = req => link.result?.state === 'active' && links.has(id) && expiresAt > Date.now() && host && req.headers.host === host &&
      localPath(req.url) && !req.headers['service-worker'];
    const browser = req => req.headers.cookie?.split(/;\s*/).find(pair => pair.startsWith(cookie));
    function visitor(name) {
      // Never share a development server's upstream login cookies across browsers.
      if (!visitors.has(name)) {
        if (visitors.size >= 128) visitors.delete(visitors.keys().next().value);
        visitors.set(name, info.kind === 'site' ? makeSite() : site);
      }
      return visitors.get(name);
    }
    const server = createServer(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'");
      try {
        if (!valid(req)) return res.writeHead(403).end();
        let current;
        if (remote) {
          const name = req.headers['x-share-visitor'];
          if (req.headers['x-share-key'] !== key || !name) return res.writeHead(403).end();
          current = visitor(name);
        } else {
          const name = browser(req);
          if (req.url === boot && req.method === 'GET') {
            const session = visitors.has(name) ? name : cookie + secret();
            visitor(session);
            return res.writeHead(303, { 'Set-Cookie': session + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=' +
              Math.ceil((expiresAt - Date.now()) / 1000), Location: site.entry }).end();
          }
          current = visitors.get(name);
          if (!current || req.headers.origin && req.headers.origin !== 'http://' + host ||
              ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) && req.headers['sec-fetch-mode'] !== 'navigate') {
            return res.writeHead(403).end();
          }
        }
        if (!remote) res.videoRoute = 'lan';
        await current.serve(req, res, req.url.split('?', 1)[0]);
      } catch (error) {
        if (res.headersSent) return res.destroy();
        res.writeHead(error.status || 404).end();
      }
    });
    server.maxConnections = 48;
    server.on('upgrade', (req, socket, head) => {
      const current = visitors.get(browser(req));
      if (remote || !valid(req) || !current?.upgrade || req.headers.origin !== 'http://' + host ||
          req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket') return socket.destroy();
      current.upgrade(req, socket, head);
    });
    server.on('connection', socket => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    function disconnect() {
      link.generation++;
      visitors.clear();
      for (const socket of sockets) socket.destroy();
    }
    function save() {
      if (dir) writeRecord(file(id), { id, owner, token, origin, createdAt, cwd, stamp: stamp(owner, origin),
        staticSite: data.file != null && project ? { entry: site.entry, info: site.info } : undefined,
        state: link.disabled ? 'disabled' : link.result.state, paused: link.paused,
        address, port: link.port, hostKey: remote ? identity().publicKeyB64 : undefined,
        data: { scope: data.scope, title, expiresAt, ...source } });
    }
    function close(preserve = false, ended) {
      clearTimeout(timer);
      clearTimeout(retry);
      links.delete(id);
      server.close();
      disconnect();
      if (!preserve && link.result) {
        if (ended) rememberEnd({ owner, origin, ...link.result }, ended, ended === 'expired' ? expiresAt : Date.now());
        if (remote) changed();
        if (dir) {
          try { rmSync(file(id), { force: true }); }
          catch { console.error('无法删除已结束的分享记录，请检查数据目录权限。'); }
        }
      }
    }
    function schedule() {
      const left = expiresAt - Date.now();
      if (left <= 0) return close(false, 'expired');
      timer = setTimeout(schedule, Math.min(2147483647, left)).unref();
    }
    const link = { id, owner, origin, createdAt, expiresAt, token, key, info, close, disconnect, save, check,
      generation: 0, disabled: saved?.state === 'disabled', paused: saved?.paused === true,
      reissue(input, verify) {
        return create(owner, { ...source, title: input.title ?? title, scope: data.scope,
          expiresAt: input.expiresAt, minutes: input.minutes }, project && { cwd, blocked: project.blocked },
        undefined, { link, verify });
      }
    };
    function listen() {
      return new Promise((resolve, reject) => {
        function error(err) { server.off('listening', ready); reject(err); }
        function ready() {
          server.off('error', error);
          if (!links.has(id)) { server.close(); reject(Error('分享已取消。')); return; }
          server.unref();
          link.port = server.address().port;
          host = address + ':' + link.port;
          resolve();
        }
        if (!remote && saved && !addresses().includes(address)) return reject(Error('等待局域网连接。'));
        server.once('error', error);
        server.once('listening', ready);
        server.listen(!remote && saved ? saved.port : 0, address);
      });
    }
    async function resumeLan() {
      try {
        await listen();
      } catch {
        if (links.has(id)) retry = setTimeout(resumeLan, 10000).unref();
      }
    }
    links.set(id, link);
    try {
      // A development service can start after MORAI. On restore the actual
      // responses still pass through the same checks before any bytes leave.
      if (!saved) await site.preflight?.();
      if (!links.has(id)) fail('分享已取消。', 409);
      if (!remote && saved) await resumeLan();
      else await listen();
      if (!links.has(id) || expiresAt <= Date.now() || remote && !saved && origin !== relayOrigin()) fail('分享连接已变更，请重试。', 409);
      const url = remote ? origin + '/share.html#' + [identity().hostId, identity().publicKeyB64, id, token].join('.') :
        'http://' + (host || address + ':' + saved.port) + boot;
      // A slow website check must not recreate a link that was revoked,
      // paused by another tab, or disabled by a moderator in the meantime.
      replace?.verify();
      check();
      link.result = { id, url, title, createdAt, expiresAt, scope: data.scope, kind: info.kind, label,
        get state() { return link.disabled ? 'disabled' : link.paused ? 'paused' : !host ? 'offline' : 'active'; } };
      if (!saved) save();
      schedule();
      if (replace) replace.link.close(false, 'replaced');
      else if (remote && !saved) changed();
      return link.result;
    } catch (error) {
      close();
      throw error;
    }
  }
  function revoke(owner, id) {
    const link = links.get(id);
    if (link && link.owner === owner) link.close(false, 'revoked');
  }
  async function manage(owner, action, input, permitted = () => true) {
    const link = links.get(input?.id);
    function allowed() {
      if (!link?.result || link.owner !== owner || links.get(link.id) !== link || link.expiresAt <= Date.now()) {
        fail('分享已结束或不属于当前连接。', 404);
      }
      if (link.disabled) fail('此分享已被禁用。', 403);
      if (action !== 'pause' && !permitted(link.result)) fail('电脑端已限制共享项目端口或局域网访问。', 403);
    }
    allowed();
    if (action === 'reshare') {
      if (link.reissuing) fail('正在重新分享，请稍后刷新。', 409);
      const generation = link.generation, paused = link.paused;
      link.reissuing = true;
      try {
        return await link.reissue(input, () => {
          allowed();
          if (generation !== link.generation || paused !== link.paused) fail('分享状态已变化，请刷新。', 409);
        });
      } finally { link.reissuing = false; }
    }
    if (action !== 'pause' && action !== 'resume') fail('不支持的分享操作。');
    const paused = action === 'pause';
    if (link.paused !== paused) {
      if (!paused) link.check();
      link.paused = paused;
      try { link.save(); }
      catch (error) { link.paused = !paused; throw error; }
      if (paused) link.disconnect();
      if (link.origin) changed();
    }
    return link.result;
  }
  function close(matches = () => true) {
    for (const link of links.values()) if (matches(link.owner, link.origin)) link.close();
    if (history.some(row => matches(row.owner, row.origin))) saveHistory(history.filter(row => !matches(row.owner, row.origin)));
  }
  async function restore({ allowed = () => true, blocked = [] } = {}) {
    if (!dir || !existsSync(dir)) return;
    try {
      const rows = readRecord(file('history'), []);
      history = rows.filter(row => row.stamp === stamp(row.owner, row.origin) &&
        allowed({ ...row, data: { scope: row.scope, port: row.kind === 'site' ? true : null } }));
      if (history.length !== rows.length) saveHistory(history);
    } catch { console.warn('无法读取分享历史摘要。'); }
    for (const name of readdirSync(dir)) {
      if (!/^[\w-]{32}\.json$/.test(name)) continue;
      const path = join(dir, name);
      try {
        const row = readRecord(path);
        if (!row || name !== row.id + '.json' || !/^[\w-]{32}$/.test(row.token) ||
            row.stamp !== stamp(row.owner, row.origin) ||
            row.data.scope === 'relay' && (!row.origin || row.hostKey !== identity().publicKeyB64) ||
            row.data.scope === 'lan' && (!Number.isInteger(row.port) || row.port < 1 || row.port > 65535) ||
            !allowed(row)) throw Error('分享授权已失效');
        if (row.data.expiresAt <= Date.now()) {
          const kind = row.staticSite?.info?.kind || (row.data.messages ? 'chat' : 'site');
          rememberEnd({ ...row, title: row.data.title, kind, scope: row.data.scope }, 'expired', row.data.expiresAt);
          rmSync(path, { force: true });
        } else {
          // Port shares can be created without selecting a workspace.
          const project = row.cwd || row.data.port != null ? { cwd: row.cwd, blocked } : undefined;
          await create(row.owner, row.data, project, row);
        }
      } catch {
        rmSync(path, { force: true });
      }
    }
  }
  function shutdown() {
    for (const link of links.values()) link.close(true);
  }
  return { create, list, advertised, authorize, manage, forget, revoke, close, setPolicy, control, restore, shutdown };
}
