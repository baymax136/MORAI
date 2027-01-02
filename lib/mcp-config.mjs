import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'smol-toml';
import { checkProjectFile } from './mcp-projects.mjs';

const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const stringMap = values => Object.fromEntries(Object.entries(object(values) ? values : {}).map(([k, v]) => [k, String(v ?? '')]));
const text = value => typeof value === 'string' ? value.trim() : '';
const seconds = value => Number(value) > 0 && Number.isFinite(Number(value)) ? Number(value) : undefined;

export function mcpEnabled(client, entry) {
  return entry.disabled !== true && (client === 'antigravity' || entry.enabled !== false);
}

function decode(client, name, cfg, project) {
  const url = text(cfg.url) || text(cfg.serverUrl);
  const command = text(cfg.command);
  const partial = project && client === 'kimi' && !url && !command;
  const type = text(cfg.transport || cfg.type).toLowerCase();
  const transport = partial ? '' : ['http', 'sse', 'stdio'].includes(type) ? type
    : !url ? 'stdio' : /\/sse(?:[/?#]|$)/i.test(url) ? 'sse' : 'http';
  return {
    name, transport, command, url,
    args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
    env: stringMap(cfg.env),
    headers: stringMap(client === 'codex' ? cfg.http_headers : cfg.headers),
    bearerEnv: text(cfg.bearer_token_env_var || cfg.bearerTokenEnvVar),
    envHttpHeaders: cfg.env_http_headers,
    enabled: mcpEnabled(client, cfg),
    inherited: partial && cfg.enabled == null && cfg.disabled == null,
    startupTimeoutSec: seconds(cfg.startup_timeout_sec) ?? seconds(cfg.startupTimeoutMs / 1000),
    toolTimeoutSec: seconds(cfg.tool_timeout_sec) ?? seconds(cfg.toolTimeoutMs / 1000) ?? seconds(cfg.toolTimeoutSec) ?? seconds(cfg.timeoutSeconds),
    envVars: Array.isArray(cfg.env_vars) ? cfg.env_vars.map(String) : undefined
  };
}

function setEnabled(client, entry, enabled) {
  if (client === 'antigravity') {
    entry.disabled = !enabled;
  } else {
    delete entry.disabled;
    entry.enabled = enabled;
  }
}

function encode(client, server, previous) {
  if (client === 'kimi' && !server.transport) {
    const partial = {};
    for (const key of ['deferred', 'enabledTools', 'disabledTools']) {
      if (previous?.[key] !== undefined) partial[key] = previous[key];
    }
    if (!server.inherited) partial.enabled = server.enabled;
    return partial;
  }
  // Keep client-only options (tool filters, cwd, environment variable references, etc.).
  const entry = { ...previous };
  for (const key of ['transport', 'type', 'url', 'serverUrl', 'command', 'args', 'env', 'headers', 'http_headers']) delete entry[key];
  if (server.startupTimeoutSec === null) {
    delete entry.startup_timeout_sec;
    delete entry.startupTimeoutMs;
  }
  if (server.toolTimeoutSec === null) {
    delete entry.tool_timeout_sec;
    delete entry.toolTimeoutMs;
    delete entry.toolTimeoutSec;
    if (entry.timeoutSeconds > 0) delete entry.timeoutSeconds;
  }
  const stdio = server.transport === 'stdio';
  delete entry.bearer_token_env_var;
  delete entry.bearerTokenEnvVar;
  delete entry.env_http_headers;
  if (stdio) {
    entry.command = server.command;
    if (server.args?.length || client === 'codex') entry.args = server.args || [];
    if (Object.keys(server.env || {}).length) entry.env = server.env;
  } else if (server.transport) {
    delete entry.cwd;
    delete entry.env_vars;
    entry[client === 'antigravity' ? 'serverUrl' : 'url'] = server.url;
    if (Object.keys(server.headers || {}).length) entry[client === 'codex' ? 'http_headers' : 'headers'] = server.headers;
    if (server.bearerEnv && client !== 'antigravity') {
      entry[client === 'codex' ? 'bearer_token_env_var' : 'bearerTokenEnvVar'] = server.bearerEnv;
    }
  }
  if (client === 'codex') {
    if (stdio && server.envVars?.length) entry.env_vars = server.envVars;
    if (!stdio && server.envHttpHeaders) entry.env_http_headers = server.envHttpHeaders;
    if (server.startupTimeoutSec) entry.startup_timeout_sec = server.startupTimeoutSec;
    if (server.toolTimeoutSec) entry.tool_timeout_sec = server.toolTimeoutSec;
  } else if (client === 'kimi' && server.transport) {
    entry.transport = server.transport;
    if (server.startupTimeoutSec) entry.startupTimeoutMs = Math.round(server.startupTimeoutSec * 1000);
    if (server.toolTimeoutSec) entry.toolTimeoutMs = Math.round(server.toolTimeoutSec * 1000);
  } else if (client === 'antigravity' && server.toolTimeoutSec) {
    entry.timeoutSeconds = Math.ceil(server.toolTimeoutSec);
  }
  if (!server.inherited) setEnabled(client, entry, server.enabled !== false);
  return entry;
}

function parseDocument(raw, client) {
  const body = raw.replace(/^\uFEFF/, '');
  const doc = !raw ? Object.create(null) : client === 'codex' ? parse(body) : JSON.parse(body);
  const key = client === 'codex' ? 'mcp_servers' : 'mcpServers';
  if (!object(doc) || (Object.hasOwn(doc, key) && !object(doc[key]))) throw new Error('Invalid MCP document');
  const entries = doc[key] || Object.create(null);
  return { doc, key, entries };
}

function decodeEntries(client, entries, project) {
  const result = new Map();
  for (const [name, entry] of Object.entries(entries)) {
    if (!name || !object(entry)) throw new Error('Invalid MCP entry');
    result.set(name, decode(client, name, entry, project));
  }
  return result;
}

export function parseCodexMcpToml(raw) {
  return decodeEntries('codex', parseDocument(raw || '', 'codex').entries, false);
}

export function replaceMcpEntries(raw, client, rows, capture) {
  const { entries } = parseDocument(raw, client);
  for (const { name, entry } of rows) {
    capture?.(name, Object.hasOwn(entries, name) ? entries[name] : null);
    raw = applyChange(raw, client, { name, exact: entry });
  }
  return raw;
}

// Regenerate only the requested server's tables. Check the whole document after
// splicing so unusual TOML layouts can never silently remove unrelated settings.
function replaceToml(raw, name, next) {
  const expected = parse(raw.replace(/^\uFEFF/, ''));
  const section = next ? stringify({ mcp_servers: { [name]: next } }) : '';
  const kept = [];
  let skip = false;
  for (const line of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) {
      try {
        const header = parse(line.trim());
        skip = Boolean(header.mcp_servers && Object.hasOwn(header.mcp_servers, name));
      } catch { /* A multiline value can contain a line starting with "[". */ }
    }
    if (!skip) kept.push(line);
  }
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const result = [kept.join('\n').trimEnd(), section.trimEnd()].filter(Boolean).join('\n\n');
  const updated = (raw.startsWith('\uFEFF') ? '\uFEFF' : '') + (result ? (result + '\n').replaceAll('\n', eol) : '');
  const parsed = parse(updated.replace(/^\uFEFF/, ''));
  if (next) {
    expected.mcp_servers ??= Object.create(null);
    expected.mcp_servers[name] = parse(section).mcp_servers[name];
  } else if (expected.mcp_servers) {
    delete expected.mcp_servers[name];
    if (!Object.keys(expected.mcp_servers).length && !parsed.mcp_servers) delete expected.mcp_servers;
  }
  if (!isDeepStrictEqual(parsed, expected)) throw new Error('TOML round-trip failed');
  return updated;
}

export function upsertCodexMcpToml(raw, name, server) {
  const previous = parseDocument(raw || '', 'codex').entries[name];
  return replaceToml(raw || '', name, server ? encode('codex', server, previous) : null);
}

export function readMcpFile(path, client, root, local) {
  if (!path) return { servers: new Map(), raw: null };
  try {
    if (root) checkProjectFile(root, path);
    const original = existsSync(path) ? readFileSync(path, 'utf8') : null;
    // A file made entirely of proxies can have an empty local representation.
    const raw = local ? local.text(path, original ?? '') : original;
    const { entries } = parseDocument(raw ?? '', client);
    return { raw: original === null && !raw ? null : raw, original, entries, servers: decodeEntries(client, entries, Boolean(root)) };
  } catch (error) {
    return { servers: new Map(), raw: null, error: error.status ? error.message : '配置文件无法读取或格式错误，请先检查原文件。' };
  }
}

function applyChange(raw, client, { name, server, originalName = name, toggle = false, exact }) {
  const { doc, key, entries } = parseDocument(raw, client);
  const previous = Object.hasOwn(entries, originalName) ? entries[originalName] : undefined;
  if (!server && !previous && !exact) return raw;
  let next = exact ?? null;
  if (server) {
    if (toggle && previous) {
      next = { ...previous };
      setEnabled(client, next, server.enabled);
    } else next = encode(client, server, previous);
  }
  if (client === 'codex') {
    if (originalName !== name) raw = replaceToml(raw, originalName, null);
    return replaceToml(raw, name, next);
  }
  doc[key] = { ...entries };
  delete doc[key][originalName];
  if (next) Object.defineProperty(doc[key], name, { value: next, enumerable: true, configurable: true });
  return JSON.stringify(doc, null, 2) + '\n';
}

function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}

// Prepare every target before writing any of them. Renames happen in one file replacement.
export function writeMcpChanges(scope, changes) {
  const pending = [];
  for (const [client, edits] of changes) {
    const { primary, secondary } = scope.paths[client];
    for (const path of new Set([primary, ...secondary].filter(Boolean))) {
      const before = readMcpFile(path, client, scope.root, scope.local);
      if (before.error) throw Object.assign(new Error(path + ' · ' + before.error), { status: 409 });
      if (path === primary && before.raw !== scope.files[client].raw) {
        throw Object.assign(new Error('配置已变更，请刷新后重试。'), { status: 409 });
      }
      let raw = before.raw ?? '';
      for (const change of edits) {
        if (change.originalName && change.originalName !== change.name && before.servers.has(change.name)) {
          throw Object.assign(new Error('目标名称已存在，请换一个名称。'), { status: 409 });
        }
        try { raw = change.mirror ?? applyChange(raw, client, change); }
        catch { throw Object.assign(new Error('无法安全更新配置，请检查文件格式。' + path), { status: 409 }); }
      }
      if (scope.root && Buffer.byteLength(raw) > 1024 * 1024) {
        throw Object.assign(new Error('项目 MCP 配置文件超过 1 MB。'), { status: 413 });
      }
      if (raw !== (before.raw ?? '')) pending.push({ path, raw, original: before.original });
    }
  }
  // Edit the local configuration underneath the proxy. Write the new originals
  // and the still-active overlays in the same rollback group as the clients.
  let commit;
  if (scope.local && pending.length) {
    const files = new Map(pending.map(item => [item.path, item.raw]));
    commit = scope.local.prepare(files);
    for (const item of pending) {
      item.raw = files.get(item.path);
      files.delete(item.path);
    }
    for (const [path, raw] of files) {
      pending.push({ path, raw, original: existsSync(path) ? readFileSync(path, 'utf8') : null });
    }
  }
  const written = [];
  try {
    for (const item of pending) {
      if (item.raw === item.original) continue;
      if (scope.root) checkProjectFile(scope.root, item.path);
      if ((existsSync(item.path) ? readFileSync(item.path, 'utf8') : null) !== item.original) {
        throw Object.assign(new Error('配置已变更，请刷新后重试。'), { status: 409 });
      }
      atomicWrite(item.path, item.raw);
      written.push(item);
    }
    commit?.();
  } catch (error) {
    for (const item of written.reverse()) {
      if (scope.root) checkProjectFile(scope.root, item.path);
      if (readFileSync(item.path, 'utf8') !== item.raw) continue;
      if (item.original === null) unlinkSync(item.path);
      else atomicWrite(item.path, item.original);
    }
    throw error;
  }
}
