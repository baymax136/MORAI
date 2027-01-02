import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { writeConfig } from './bridge-config.mjs';
import { MCP_CLIENTS, MCP_SERVER_NAME_RE } from './mcp-manager.mjs';
import { mcpEnabled, readMcpFile, replaceMcpEntries, writeMcpChanges } from './mcp-config.mjs';
import { connectMcp } from './mcp-transport.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
const methods = new Set(['initialize', 'ping', 'notifications/initialized', 'notifications/cancelled',
  'tools/list', 'tools/call', 'prompts/list', 'prompts/get', 'resources/list', 'resources/read',
  'resources/templates/list', 'completion/complete']);
const invalid = (mcpIssue = 'config') => Object.assign(Error('主力机 MCP 不可用，请刷新共享状态。'),
  { status: 409, mcpIssue });
const validName = name => typeof name === 'string' && MCP_SERVER_NAME_RE.test(name) &&
  !['__proto__', 'constructor', 'prototype'].includes(name);
const sessionPattern = /^[a-f0-9-]{36}$/;
const routeKey = ({ client, name }) => client + '/' + name;

function directCatalog({ revision, servers }) {
  const keys = new Set();
  const rows = servers.map(({ client, name, enabled }) => {
    if (!MCP_CLIENTS.includes(client) || !validName(name)) throw invalid();
    const key = routeKey({ client, name });
    if (keys.has(key)) throw invalid();
    keys.add(key);
    return { client, name, enabled: enabled !== false };
  });
  return { revision, servers: rows };
}

export function createMcpSharing({ directory, primary, paths }) {
  const file = join(directory, 'primary-mcp-local.json');
  const sessions = new Map();
  let listener, pending, applied, direct, status = '', stopped = false;
  let record;
  try {
    record = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { originals: [] };
    if (!Array.isArray(record?.originals) || record.selection && (!Array.isArray(record.selection.keys) ||
        record.selection.muted !== undefined && !Array.isArray(record.selection.muted))) record = null;
  } catch { record = null; }

  function catalog(sync) {
    const locations = paths(), servers = [];
    for (const client of MCP_CLIENTS) {
      const current = readMcpFile(locations[client].primary, client);
      if (current.error) throw invalid();
      for (const [name, server] of current.servers) {
        if (!validName(name)) continue;
        servers.push({ client, name, ...(sync ? { entry: current.entries[name] } : { enabled: server.enabled }) });
      }
    }
    return { servers, revision: digest(servers) };
  }

  function describe(sync) {
    try {
      const { servers, revision } = catalog(sync);
      return { revision, description: servers.length + ' 个全局 MCP 配置' };
    } catch { return { revision: 'invalid', description: '请检查客户端 MCP 配置文件' }; }
  }

  function drop(key) {
    const item = sessions.get(key);
    if (!item) return;
    sessions.delete(key);
    clearTimeout(item.timer);
    item.connection.close();
  }

  async function call({ id: memberId, device }, { client, name, session, message, close }) {
    if (!MCP_CLIENTS.includes(client) || !validName(name) || typeof session !== 'string' || !sessionPattern.test(session)) throw invalid();
    const key = JSON.stringify([memberId, client, name, session]);
    if (close === true) { drop(key); return {}; }
    if (message?.jsonrpc !== '2.0' || !methods.has(message.method) ||
        message.id !== undefined && !['string', 'number'].includes(typeof message.id)) throw invalid();
    const current = readMcpFile(paths()[client].primary, client);
    const server = current.servers.get(name);
    if (!server?.enabled) { drop(key); throw invalid(); }
    const entry = current.entries[name], revision = digest(entry);
    let item = sessions.get(key);
    if (message.method === 'initialize') {
      if (item || sessions.size >= 96 || [...sessions.values()].filter(row => row.memberId === memberId).length >= 32) throw invalid('busy');
      const connection = connectMcp(server, entry);
      item = { connection, memberId, device, revision };
      sessions.set(key, item);
      connection.signal.addEventListener('abort', () => drop(key), { once: true });
      // The one-way bridge cannot serve roots, sampling or elicitation requests.
      message = { ...message, params: { ...message.params, capabilities: {} } };
    }
    if (!item || item.revision !== revision) { drop(key); throw invalid('session'); }
    clearTimeout(item.timer);
    item.timer = setTimeout(() => drop(key), 30 * 60_000).unref();
    try {
      const result = await item.connection.request(message);
      return { result };
    } catch (error) { drop(key); throw invalid(error.mcpIssue || 'transport'); }
  }

  async function proxy(req, res) {
    const deny = code => res.writeHead(code).end();
    if (req.headers.host !== '127.0.0.1:' + record.port || req.headers.origin !== undefined ||
        !record.token || req.headers.authorization !== 'Bearer ' + record.token ||
        record.source !== primary.sourceId() || !primary.follows('mcp')) return deny(403);
    const match = /^\/mcp\/(codex|antigravity|kimi)\/([A-Za-z0-9_.:-]{1,64})$/.exec(req.url);
    if (!match) return deny(404);
    if (!['POST', 'DELETE'].includes(req.method)) return res.writeHead(405, { Allow: 'POST, DELETE' }).end();
    const [, client, name] = match;
    let session = req.headers['mcp-session-id'];
    const source = record.source;
    // Clients can keep using an old URL after their config has been restored.
    const allowed = () => applied?.routes?.has(routeKey({ client, name })) && primary.sourceId() === source;
    if (!allowed()) return deny(403);
    if (req.method === 'DELETE') {
      if (!sessionPattern.test(session)) return deny(404);
      await primary.request('mcp-call', { client, name, session, close: true });
      return deny(204);
    }
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return deny(415);
    let body = '';
    for await (const part of req.setEncoding('utf8')) {
      body += part;
      if (body.length > 1024 * 1024) return deny(413);
    }
    let message;
    try { message = JSON.parse(body); } catch { return deny(400); }
    if (message?.method === 'initialize') session = randomUUID();
    if (!sessionPattern.test(session) || !allowed()) return deny(404);
    const { result } = await primary.request('mcp-call', { client, name, session, message });
    if (!result) return deny(202);
    res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': session });
    res.end(JSON.stringify(result));
  }

  function stopProxy() {
    listener?.close();
    listener?.closeAllConnections();
    listener = undefined;
    direct = undefined;
  }

  async function startProxy(source) {
    if (record.source !== source) {
      stopProxy();
      record.token = randomBytes(32).toString('base64url');
      record.source = source;
    }
    if (listener?.listening) return;
    const server = createServer((req, res) => {
      void proxy(req, res).catch(error => res.writeHead(error.status === 409 ? 404 : 502).end());
    });
    server.listen(record.port || 0, '127.0.0.1');
    try { await once(server, 'listening'); }
    catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    if (stopped || primary.sourceId() !== source) { server.close(); throw invalid(); }
    listener = server;
    record.port = server.address().port;
  }

  function proxyEntry(client, name, enabled) {
    const url = 'http://127.0.0.1:' + record.port + '/mcp/' + client + '/' + name;
    const headers = { Authorization: 'Bearer ' + record.token };
    if (client === 'codex') return { url, http_headers: headers, enabled };
    if (client === 'antigravity') return { serverUrl: url, headers, disabled: !enabled };
    return { url, headers, transport: 'http', enabled };
  }

  // Save only the replaced entries, before editing. Local-only services and
  // unrelated client settings remain untouched even if changed during sharing.
  function apply(servers, sync) {
    const locations = paths();
    const jobs = [];
    const retained = [];
    for (const client of MCP_CLIENTS) {
      const desired = servers.filter(row => row.client === client);
      const { primary: main, secondary } = locations[client];
      const targets = new Set([main, ...secondary].filter(Boolean));
      // Do not open a path outside the current client catalog. Keep its
      // original entry so it can be restored if that client is re-enabled.
      retained.push(...record.originals.filter(row => row.client === client && !targets.has(row.path)));
      for (const path of targets) {
        const previous = record.originals.filter(row => row.client === client && row.path === path);
        if (!previous.length && !desired.length) continue;
        const before = readMcpFile(path, client);
        if (before.error) throw invalid();
        const edits = [];
        for (const { name, entry, enabled, upstream = name, hide } of desired) {
          if (!validName(name) || sync && (!entry || typeof entry !== 'object' || Array.isArray(entry))) throw invalid();
          let original = previous.find(row => row.name === name);
          if (!original) {
            if (hide && !Object.hasOwn(before.entries, name)) continue;
            original = { client, path, name, entry: Object.hasOwn(before.entries, name) ? before.entries[name] : null };
            record.originals.push(original);
          }
          retained.push(original);
          edits.push({ name, exact: hide ? null : sync ? entry : proxyEntry(client, upstream, enabled !== false) });
        }
        for (const row of previous) {
          if (!desired.some(server => server.name === row.name)) edits.push({ name: row.name, exact: row.entry });
        }
        jobs.push({ client, path, before, edits });
      }
    }
    if (jobs.length || record.token) writeConfig(file, record);
    for (const { client, path, before, edits } of jobs) {
      writeMcpChanges({ paths: { [client]: { primary: path, secondary: [] } }, files: { [client]: before } },
        new Map([[client, edits]]));
    }
    record.originals = retained;
    if (retained.length || record.token) writeConfig(file, record);
    else rmSync(file, { force: true });
  }

  function localRevision() {
    const sources = new Map();
    const locations = paths();
    // In mixed mode an edit in an account without proxies can introduce
    // an alias collision. Otherwise only watch files with active overlays.
    const covered = new Set(record.originals.map(row => row.path));
    for (const client of MCP_CLIENTS) {
      const { primary: main, secondary } = locations[client];
      for (const path of new Set([main, ...secondary].filter(Boolean))) {
        if (!record.selection?.muted && !covered.has(path)) continue;
        const current = readMcpFile(path, client);
        sources.set(path, current.error || current.entries);
      }
    }
    return digest([locations, ...sources]);
  }

  function localStates(client, path) {
    const current = readMcpFile(path, client);
    const states = new Map([...current.servers].map(([name, server]) => [name, server.enabled ? 'enabled' : 'disabled']));
    for (const row of record.originals) {
      if (row.client !== client || row.path !== path) continue;
      if (!row.entry) states.delete(row.name);
      else states.set(row.name, mcpEnabled(client, row.entry) ? 'enabled' : 'disabled');
    }
    return { states, error: current.error };
  }

  const usesPrimary = row => !record.selection || record.selection.keys.includes(routeKey(row));

  // Keep a real local name when both are selected. The proxy gets a distinct
  // client name, but the request still uses the original name on the primary.
  function inventory() {
    const locations = paths(), servers = [], locals = [], aliases = {};
    const mode = record.selection?.muted ? 'mixed' : 'prefer';
    for (const client of MCP_CLIENTS) {
      const { primary: main, secondary } = locations[client];
      if (!main) continue;
      const rows = direct.servers.filter(row => row.client === client);
      const files = [...new Set([main, ...secondary])].map(path => localStates(client, path));
      const state = name => {
        const values = files.map(file => file.error ? 'unknown' : file.states.get(name) || 'missing');
        return values.every(value => value === values[0]) ? values[0] : 'mixed';
      };
      const names = [...new Set(files.flatMap(file => [...file.states.keys()]))].filter(validName).sort();
      const reserved = new Set([...names, ...rows.map(row => row.name)].map(name => name.toLowerCase()));
      const remote = new Set(rows.filter(usesPrimary).map(row => row.name));
      for (const row of rows) {
        servers.push({ ...row, remote: remote.has(row.name), local: state(row.name) });
      }
      const shared = new Set(rows.map(row => row.name));
      for (const name of names) {
        const key = routeKey({ client, name });
        const selected = mode === 'mixed' ? !record.selection.muted.includes(key) : !remote.has(name);
        locals.push({ client, name, local: state(name), selected });
        if (!shared.has(name)) continue;
        let alias = ('primary_' + name).slice(0, 64);
        for (let i = 2; reserved.has(alias.toLowerCase()); i++) {
          const suffix = '_' + i;
          alias = ('primary_' + name).slice(0, 64 - suffix.length) + suffix;
        }
        reserved.add(alias.toLowerCase());
        aliases[key] = alias;
      }
    }
    return { mode, servers, locals, aliases };
  }

  function routes() {
    if (!direct || !primary.follows('mcp') || record.source !== primary.sourceId() ||
        direct.revision !== primary.data('mcp')?.revision) return;
    const view = inventory();
    const automatic = !record.selection;
    return { revision: digest([record.source, direct.revision, automatic, view]), automatic, ...view };
  }

  function setRoutes({ revision, selected, mode, localSelected }) {
    const view = routes();
    if (!view || view.revision !== revision || !view.servers.length && !view.locals.length) {
      throw Object.assign(Error('MCP 列表已变化，请刷新后重新选择。'), { status: 409 });
    }
    if (mode === undefined && view.mode === 'prefer') mode = 'prefer';
    if (!['mixed', 'prefer'].includes(mode)) throw invalid();
    function validate(values, rows) {
      const keys = new Set(rows.map(routeKey));
      if (!Array.isArray(values) || values.length > keys.size || new Set(values).size !== values.length ||
          values.some(key => !keys.has(key))) throw invalid();
    }
    validate(selected, view.servers);
    // Selecting everything restores the original behavior, including future
    // additions. An explicit empty selection keeps every service local.
    const next = { ...record };
    if (mode === 'prefer' && selected.length === view.servers.length) delete next.selection;
    else {
      next.selection = { owner: primary.status(false).fingerprint, keys: selected };
      if (mode === 'mixed') {
        validate(localSelected, view.locals);
        const keep = new Set(localSelected);
        next.selection.muted = view.locals.map(routeKey).filter(key => !keep.has(key));
      }
    }
    writeConfig(file, next);
    record = next;
    applied = undefined;
  }

  async function reconcile() {
    for (const [key, item] of sessions) {
      try { primary.check(item.device, item.memberId, 'mcp-call'); } catch { drop(key); }
    }
    if (stopped) return;
    if (!record) throw invalid();
    const sync = primary.follows('mcpSync');
    const remote = primary.follows('mcp');
    const source = primary.sourceId();
    const scope = sync ? 'mcpSync' : 'mcp';
    const info = primary.data(scope);
    const inactive = (!sync && !remote) || primary.denied();
    if (!remote || inactive || record.source !== source) {
      stopProxy();
      // A new invitation for the same primary changes the grant, not the user's choices.
      if (!remote || inactive || record.selection && record.selection.owner !== primary.status(false).fingerprint) {
        delete record.selection;
      }
      delete record.token;
      delete record.source;
    }
    if (inactive) {
      applied = undefined;
      if (record.originals.length || existsSync(file)) apply([], false);
      return;
    }
    if (!info) return;
    const target = digest([source, sync, info.revision]);
    if (target === applied?.target && localRevision() === applied.local && (!remote || listener?.listening)) return;
    const result = remote && direct?.revision === info.revision ? direct
      : await primary.request(sync ? 'mcp-config' : 'mcp-list', {});
    if (!Array.isArray(result.servers) || result.servers.length > 512 || result.revision !== info.revision) throw invalid();
    if (stopped || primary.sourceId() !== source) return;
    if (remote) await startProxy(source);
    if (stopped || primary.sourceId() !== source || primary.data(scope)?.revision !== info.revision) return;
    let servers = result.servers;
    if (remote) {
      if (result !== direct) direct = directCatalog(result);
      const view = inventory();
      servers = view.servers.filter(row => row.remote);
      if (view.mode === 'mixed') {
        const selected = new Set(view.locals.filter(row => row.selected).map(routeKey));
        const viaPrimary = new Set(servers.map(routeKey));
        servers = servers.map(row => selected.has(routeKey(row))
          ? { ...row, upstream: row.name, name: view.aliases[routeKey(row)] } : row);
        for (const row of view.locals) {
          if (!row.selected && !viaPrimary.has(routeKey(row))) servers.push({ ...row, hide: true });
        }
      }
    }
    apply(servers, sync);
    applied = { target, local: localRevision(), routes: remote ? new Set(servers.filter(row => row.enabled)
      .map(row => routeKey({ client: row.client, name: row.upstream ?? row.name }))) : undefined };
  }

  function refresh() {
    const operation = (pending || Promise.resolve()).then(reconcile).then(() => { status = ''; }, () => {
      status = 'MCP 同步未完成，请检查两台电脑的全局 MCP 配置并刷新。';
    });
    pending = operation;
    return operation;
  }
  // Back up local settings underneath the shared entries. Loopback tokens and
  // host-specific proxy ports must never travel in a configuration backup.
  function backupText(path, text) {
    if (!record) throw invalid();
    const rows = record.originals.filter(row => row.path === path);
    return rows.length ? replaceMcpEntries(text, rows[0].client, rows) : text;
  }

  function prepareRestore(files) {
    if (!record) throw invalid();
    const next = structuredClone(record);
    let updated = false;
    for (const [path, text] of files) {
      const rows = next.originals.filter(row => row.path === path);
      if (!rows.length) continue;
      const client = rows[0].client;
      const current = readMcpFile(path, client);
      if (current.error) throw invalid();
      const overlay = rows.map(({ name }) => ({ name, entry: current.entries[name] }));
      const content = replaceMcpEntries(text, client, overlay, (name, entry) => {
        rows.find(row => row.name === name).entry = entry;
      });
      files.set(path, content);
      updated = true;
    }
    if (!updated) return;
    files.set(file, JSON.stringify(next));
    return () => {
      record = next;
      if (applied) applied.local = null;
    };
  }

  function localSettings() {
    if (!record || primary.follows('mcpSync')) throw invalid();
    if (!record.originals.length && !primary.follows('mcp')) return;
    return { text: backupText, prepare: prepareRestore, revision: digest([record.source, record.selection]) };
  }

  return { catalog, describe, refresh, call, routes, setRoutes, backupText, prepareRestore, localSettings, status: () => status,
    close() {
      stopped = true;
      stopProxy();
      for (const key of sessions.keys()) drop(key);
    } };
}
