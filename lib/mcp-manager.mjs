import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const MCP_CLIENTS = ['codex', 'antigravity', 'kimi'];
export const MCP_SERVER_NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

function atomicWrite(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, filePath);
}

function readJsonSafe(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function resolveAntigravityMcpPath(antigravityHome) {
  if (!antigravityHome) return '';
  const siblingConfig = join(dirname(antigravityHome), 'config', 'mcp_config.json');
  const legacyPath = join(antigravityHome, 'mcp_config.json');
  if (existsSync(siblingConfig)) return siblingConfig;
  if (existsSync(legacyPath)) return legacyPath;
  // Antigravity stores mcp_config.json under ~/.gemini/config/mcp_config.json by default.
  if (existsSync(join(dirname(antigravityHome), 'config'))) return siblingConfig;
  return legacyPath;
}

export function maskSecretValue(value) {
  const str = String(value ?? '');
  if (!str) return '';
  if (str.length <= 8) return '••••';
  const bearer = /^(Bearer\s+)(.+)$/i.exec(str);
  if (bearer) {
    const token = bearer[2];
    if (token.length <= 8) return `${bearer[1]}••••`;
    return `${bearer[1]}${token.slice(0, 3)}••••${token.slice(-4)}`;
  }
  return `${str.slice(0, 3)}••••${str.slice(-4)}`;
}

function isSensitiveKey(key) {
  return /(?:auth|token|secret|key|pass|cookie|credential)/i.test(String(key || ''));
}

function tomlBareKeySafe(key) {
  return /^[A-Za-z0-9_-]+$/.test(key);
}

function formatTomlKey(key) {
  return tomlBareKeySafe(key) ? key : JSON.stringify(String(key));
}

function formatTomlString(value) {
  const str = String(value ?? '');
  if (!str.includes("'") && !/[\r\n\t\x00-\x1f]/.test(str) && str.includes('\\')) {
    return `'${str}'`;
  }
  return JSON.stringify(str);
}

function parseTomlStringToken(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function splitTopLevel(input, delimiter = ',') {
  const parts = [];
  let cur = '';
  let quote = '';
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      cur += ch;
      if (quote === '"' && !escaped && ch === '\\') {
        escaped = true;
      } else if (ch === quote && !escaped) {
        quote = '';
      } else {
        escaped = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '[' || ch === '{') {
      depth++;
      cur += ch;
      continue;
    }
    if (ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      cur += ch;
      continue;
    }
    if (ch === '#' && depth === 0) break;
    if (ch === delimiter && depth === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function stripInlineComment(raw) {
  let quote = '';
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (quote === '"' && !escaped && ch === '\\') escaped = true;
      else if (ch === quote && !escaped) quote = '';
      else escaped = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#') return raw.slice(0, i).trim();
  }
  return raw.trim();
}

function parseTomlValue(raw) {
  const value = stripInlineComment(raw);
  if (!value) return '';
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return parseTomlStringToken(value);
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1);
    return splitTopLevel(inner, ',').map(item => parseTomlValue(item)).filter(v => v !== '');
  }
  if (value.startsWith('{') && value.endsWith('}')) {
    const obj = {};
    const inner = value.slice(1, -1);
    for (const pair of splitTopLevel(inner, ',')) {
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const k = parseTomlStringToken(pair.slice(0, eq));
      const v = parseTomlValue(pair.slice(eq + 1));
      if (k) obj[k] = String(v ?? '');
    }
    return obj;
  }
  return value;
}

function parseTomlSectionHeader(header) {
  const segments = [];
  let cur = '';
  let quote = '';
  let escaped = false;
  for (let i = 0; i < header.length; i++) {
    const ch = header[i];
    if (quote) {
      if (quote === '"' && !escaped && ch === '\\') {
        escaped = true;
        cur += ch;
      } else if (ch === quote && !escaped) {
        quote = '';
        cur += ch;
      } else {
        escaped = false;
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '.') {
      segments.push(parseTomlStringToken(cur));
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(parseTomlStringToken(cur));
  return segments;
}

function balanceBrackets(raw) {
  let quote = '';
  let escaped = false;
  let sq = 0;
  let br = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (quote === '"' && !escaped && ch === '\\') escaped = true;
      else if (ch === quote && !escaped) quote = '';
      else escaped = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#') break;
    if (ch === '[') sq++;
    else if (ch === ']') sq--;
    else if (ch === '{') br++;
    else if (ch === '}') br--;
  }
  return sq <= 0 && br <= 0;
}

export function parseCodexMcpToml(raw) {
  const servers = new Map();
  if (!raw || typeof raw !== 'string') return servers;
  const lines = raw.split(/\r?\n/);
  let currentServer = '';
  let currentSub = '';

  const ensure = name => {
    if (!servers.has(name)) {
      servers.set(name, {
        name,
        transport: 'stdio',
        command: '',
        args: [],
        url: '',
        env: {},
        headers: {},
        enabled: true,
        startupTimeoutSec: undefined,
        toolTimeoutSec: undefined,
        envVars: undefined
      });
    }
    return servers.get(name);
  };

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const secMatch = /^\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(trimmed);
    if (secMatch) {
      const segs = parseTomlSectionHeader(secMatch[1].trim());
      if (segs[0] === 'mcp_servers' && segs[1]) {
        currentServer = segs[1];
        currentSub = segs[2] || '';
        ensure(currentServer);
      } else {
        currentServer = '';
        currentSub = '';
      }
      continue;
    }
    if (!currentServer) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = parseTomlStringToken(trimmed.slice(0, eq));
    let valBuf = trimmed.slice(eq + 1).trim();
    while (!balanceBrackets(valBuf) && i + 1 < lines.length) {
      i++;
      valBuf += '\n' + lines[i];
    }
    const parsedVal = parseTomlValue(valBuf);
    const entry = ensure(currentServer);
    if (currentSub === 'env') {
      entry.env[key] = String(parsedVal ?? '');
    } else if (currentSub === 'http_headers') {
      entry.headers[key] = String(parsedVal ?? '');
    } else if (!currentSub) {
      if (key === 'command') {
        entry.command = String(parsedVal ?? '');
        entry.transport = 'stdio';
      } else if (key === 'args' && Array.isArray(parsedVal)) {
        entry.args = parsedVal.map(v => String(v));
      } else if (key === 'url') {
        entry.url = String(parsedVal ?? '');
        entry.transport = /\/sse(?:[/?#]|$)/i.test(entry.url) ? 'sse' : 'http';
      } else if (key === 'enabled') {
        entry.enabled = parsedVal !== false;
      } else if (key === 'startup_timeout_sec' && Number.isFinite(Number(parsedVal))) {
        entry.startupTimeoutSec = Number(parsedVal);
      } else if (key === 'tool_timeout_sec' && Number.isFinite(Number(parsedVal))) {
        entry.toolTimeoutSec = Number(parsedVal);
      } else if (key === 'env_vars' && Array.isArray(parsedVal)) {
        entry.envVars = parsedVal.map(v => String(v));
      } else if (key === 'http_headers' && parsedVal && typeof parsedVal === 'object' && !Array.isArray(parsedVal)) {
        Object.assign(entry.headers, parsedVal);
      } else if (key === 'env' && parsedVal && typeof parsedVal === 'object' && !Array.isArray(parsedVal)) {
        Object.assign(entry.env, parsedVal);
      }
    }
  }
  return servers;
}

function serializeCodexMcpServer(server) {
  const key = formatTomlKey(server.name);
  const lines = [`[mcp_servers.${key}]`];
  if (server.transport === 'stdio') {
    lines.push(`command = ${formatTomlString(server.command)}`);
    lines.push(`args = [${(server.args || []).map(a => formatTomlString(a)).join(', ')}]`);
  } else {
    lines.push(`url = ${formatTomlString(server.url)}`);
  }
  if (server.enabled === false) lines.push('enabled = false');
  if (Array.isArray(server.envVars) && server.envVars.length) {
    lines.push(`env_vars = [${server.envVars.map(v => formatTomlString(v)).join(', ')}]`);
  }
  if (Number.isFinite(server.startupTimeoutSec) && server.startupTimeoutSec > 0) {
    lines.push(`startup_timeout_sec = ${Math.round(server.startupTimeoutSec)}`);
  }
  if (Number.isFinite(server.toolTimeoutSec) && server.toolTimeoutSec > 0) {
    lines.push(`tool_timeout_sec = ${Math.round(server.toolTimeoutSec)}`);
  }
  const envEntries = Object.entries(server.env || {}).filter(([k]) => Boolean(k));
  if (envEntries.length) {
    lines.push('');
    lines.push(`[mcp_servers.${key}.env]`);
    for (const [k, v] of envEntries) {
      lines.push(`${formatTomlKey(k)} = ${formatTomlString(v)}`);
    }
  }
  const headerEntries = Object.entries(server.headers || {}).filter(([k]) => Boolean(k));
  if (headerEntries.length && server.transport !== 'stdio') {
    lines.push('');
    lines.push(`[mcp_servers.${key}.http_headers]`);
    for (const [k, v] of headerEntries) {
      lines.push(`${formatTomlKey(k)} = ${formatTomlString(v)}`);
    }
  }
  return lines.join('\n');
}

export function upsertCodexMcpToml(raw, serverName, nextServer) {
  const existing = typeof raw === 'string' ? raw : '';
  const lines = existing.split(/\r?\n/);
  const kept = [];
  let skipping = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const secMatch = /^\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(trimmed);
    if (secMatch) {
      const segs = parseTomlSectionHeader(secMatch[1].trim());
      if (segs[0] === 'mcp_servers' && segs[1] === serverName) {
        skipping = true;
        continue;
      }
      skipping = false;
    }
    if (!skipping) kept.push(lines[i]);
  }
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  if (nextServer) {
    if (kept.length) kept.push('');
    kept.push(serializeCodexMcpServer(nextServer));
  }
  return kept.length ? kept.join('\n') + '\n' : '';
}

function readJsonMcpServers(filePath, client) {
  const servers = new Map();
  const doc = readJsonSafe(filePath);
  const rawMap = doc?.mcpServers && typeof doc.mcpServers === 'object' ? doc.mcpServers : {};
  for (const [name, cfg] of Object.entries(rawMap)) {
    if (!name || !cfg || typeof cfg !== 'object') continue;
    const rawUrl = typeof cfg.url === 'string' && cfg.url.trim()
      ? cfg.url.trim()
      : (typeof cfg.serverUrl === 'string' ? cfg.serverUrl.trim() : '');
    const rawCommand = typeof cfg.command === 'string' ? cfg.command.trim() : '';
    let transport = String(cfg.transport || cfg.type || '').toLowerCase();
    if (!['stdio', 'http', 'sse'].includes(transport)) {
      if (rawUrl) transport = /\/sse(?:[/?#]|$)/i.test(rawUrl) ? 'sse' : 'http';
      else transport = 'stdio';
    }
    const enabled = client === 'antigravity'
      ? cfg.disabled !== true
      : cfg.enabled !== false && cfg.disabled !== true;
    const toolTimeoutSec = Number.isFinite(Number(cfg.toolTimeoutMs)) && Number(cfg.toolTimeoutMs) > 0
      ? Math.round(Number(cfg.toolTimeoutMs) / 1000)
      : (Number.isFinite(Number(cfg.toolTimeoutSec)) && Number(cfg.toolTimeoutSec) > 0 ? Number(cfg.toolTimeoutSec) : undefined);
    servers.set(name, {
      name,
      transport,
      command: rawCommand,
      args: Array.isArray(cfg.args) ? cfg.args.map(a => String(a)) : [],
      url: rawUrl,
      env: cfg.env && typeof cfg.env === 'object' ? Object.fromEntries(Object.entries(cfg.env).map(([k, v]) => [k, String(v ?? '')])) : {},
      headers: cfg.headers && typeof cfg.headers === 'object' ? Object.fromEntries(Object.entries(cfg.headers).map(([k, v]) => [k, String(v ?? '')])) : {},
      enabled,
      startupTimeoutSec: undefined,
      toolTimeoutSec
    });
  }
  return servers;
}

function formatAntigravityServerEntry(server) {
  const entry = {};
  if (server.transport === 'stdio') {
    entry.command = server.command;
    if (server.args?.length) entry.args = [...server.args];
    if (server.env && Object.keys(server.env).length) entry.env = { ...server.env };
  } else {
    entry.serverUrl = server.url;
    if (server.headers && Object.keys(server.headers).length) entry.headers = { ...server.headers };
  }
  if (server.enabled === false) entry.disabled = true;
  return entry;
}

function formatKimiServerEntry(server) {
  const entry = {};
  if (server.transport === 'stdio') {
    entry.transport = 'stdio';
    entry.command = server.command;
    if (server.args?.length) entry.args = [...server.args];
    if (server.env && Object.keys(server.env).length) entry.env = { ...server.env };
  } else {
    entry.transport = server.transport === 'sse' ? 'sse' : 'http';
    entry.url = server.url;
    if (server.headers && Object.keys(server.headers).length) entry.headers = { ...server.headers };
  }
  if (server.enabled === false) entry.enabled = false;
  if (Number.isFinite(server.toolTimeoutSec) && server.toolTimeoutSec > 0) {
    entry.toolTimeoutMs = Math.round(server.toolTimeoutSec * 1000);
  }
  return entry;
}

function upsertJsonMcpFile(filePath, client, serverName, nextServer) {
  const existing = readJsonSafe(filePath) || {};
  const mcpServers = existing.mcpServers && typeof existing.mcpServers === 'object'
    ? { ...existing.mcpServers }
    : {};
  if (nextServer) {
    mcpServers[serverName] = client === 'antigravity'
      ? formatAntigravityServerEntry(nextServer)
      : formatKimiServerEntry(nextServer);
  } else {
    delete mcpServers[serverName];
  }
  const nextDoc = { ...existing, mcpServers };
  atomicWrite(filePath, JSON.stringify(nextDoc, null, 2) + '\n');
}

export function listConfiguredMcpForClient(client, home) {
  if (!home) return [];
  if (client === 'codex') {
    const filePath = join(home, 'config.toml');
    if (!existsSync(filePath)) return [];
    const map = parseCodexMcpToml(readFileSync(filePath, 'utf8'));
    return [...map.values()].map(s => ({
      name: s.name,
      status: s.enabled === false ? 'disabled' : 'configured',
      transport: s.transport,
      toolCount: 0,
      tools: [],
      error: ''
    }));
  }
  if (client === 'antigravity') {
    const mcpPath = resolveAntigravityMcpPath(home);
    const configured = readJsonMcpServers(mcpPath, 'antigravity');
    const mcpDir = join(home, 'mcp');
    const result = new Map();
    if (existsSync(mcpDir)) {
      try {
        for (const dir of readdirSync(mcpDir, { withFileTypes: true })) {
          if (!dir.isDirectory()) continue;
          const tools = readdirSync(join(mcpDir, dir.name))
            .filter(f => f.endsWith('.json'))
            .map(f => f.slice(0, -5));
          const cfg = configured.get(dir.name);
          result.set(dir.name, {
            name: dir.name,
            status: cfg?.enabled === false ? 'disabled' : 'loaded',
            transport: cfg?.transport || '',
            toolCount: tools.length,
            tools: tools.slice(0, 60),
            error: ''
          });
        }
      } catch {}
    }
    for (const [name, cfg] of configured) {
      if (result.has(name)) continue;
      result.set(name, {
        name,
        status: cfg.enabled === false ? 'disabled' : 'configured',
        transport: cfg.transport,
        toolCount: 0,
        tools: [],
        error: ''
      });
    }
    return [...result.values()];
  }
  if (client === 'kimi') {
    const filePath = join(home, 'mcp.json');
    if (!existsSync(filePath)) return [];
    const map = readJsonMcpServers(filePath, 'kimi');
    return [...map.values()].map(s => ({
      name: s.name,
      status: s.enabled === false ? 'disabled' : 'configured',
      transport: s.transport,
      toolCount: 0,
      tools: [],
      error: ''
    }));
  }
  return [];
}

function normalizeStringMap(raw, existingMap = {}) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    const key = String(rawKey || '').trim();
    if (!key) continue;
    const val = String(rawVal ?? '');
    // Preserve existing secret when client submits unchanged sentinel.
    if (val === '__MORAI_KEEP__' && Object.prototype.hasOwnProperty.call(existingMap, key)) {
      out[key] = existingMap[key];
    } else if (val !== '__MORAI_KEEP__') {
      out[key] = val;
    }
  }
  return out;
}

export function createMcpManager({
  codexHome,
  antigravityHome,
  kimiHome,
  listSecondaryHomes = () => ({ codex: [], kimi: [], antigravity: [] })
} = {}) {
  function paths() {
    const secondary = listSecondaryHomes() || {};
    return {
      codex: {
        primary: codexHome ? join(codexHome, 'config.toml') : '',
        secondary: (secondary.codex || []).map(dir => join(dir, 'config.toml'))
      },
      antigravity: {
        primary: resolveAntigravityMcpPath(antigravityHome),
        secondary: (secondary.antigravity || []).map(dir => resolveAntigravityMcpPath(dir)).filter(Boolean)
      },
      kimi: {
        primary: kimiHome ? join(kimiHome, 'mcp.json') : '',
        secondary: (secondary.kimi || []).map(dir => join(dir, 'mcp.json'))
      }
    };
  }

  function readAllRaw() {
    const p = paths();
    const codexMap = p.codex.primary && existsSync(p.codex.primary)
      ? parseCodexMcpToml(readFileSync(p.codex.primary, 'utf8'))
      : new Map();
    const agMap = p.antigravity.primary && existsSync(p.antigravity.primary)
      ? readJsonMcpServers(p.antigravity.primary, 'antigravity')
      : new Map();
    const kimiMap = p.kimi.primary && existsSync(p.kimi.primary)
      ? readJsonMcpServers(p.kimi.primary, 'kimi')
      : new Map();
    return { paths: p, byClient: { codex: codexMap, antigravity: agMap, kimi: kimiMap } };
  }

  function pickSourceConfig(name, byClient, preferredOrder = ['codex', 'kimi', 'antigravity']) {
    for (const c of preferredOrder) {
      const hit = byClient[c]?.get(name);
      if (hit) return hit;
    }
    return null;
  }

  function mergeSecretMaps(name, byClient) {
    const env = {};
    const headers = {};
    for (const c of ['antigravity', 'kimi', 'codex']) {
      const hit = byClient[c]?.get(name);
      if (!hit) continue;
      Object.assign(env, hit.env || {});
      Object.assign(headers, hit.headers || {});
    }
    return { env, headers };
  }

  function writeClientServer(client, serverName, nextServer, p) {
    const targets = [p[client].primary, ...(p[client].secondary || [])]
      .filter((fp, idx, arr) => Boolean(fp) && arr.indexOf(fp) === idx);
    for (const fp of targets) {
      if (client === 'codex') {
        const raw = existsSync(fp) ? readFileSync(fp, 'utf8') : '';
        const updated = upsertCodexMcpToml(raw, serverName, nextServer);
        atomicWrite(fp, updated);
      } else {
        upsertJsonMcpFile(fp, client, serverName, nextServer);
      }
    }
  }

  function list() {
    const { paths: p, byClient } = readAllRaw();
    const allNames = new Set([
      ...byClient.codex.keys(),
      ...byClient.antigravity.keys(),
      ...byClient.kimi.keys()
    ]);

    const servers = [...allNames].sort((a, b) => a.localeCompare(b)).map(name => {
      const base = pickSourceConfig(name, byClient);
      const mergedSecrets = mergeSecretMaps(name, byClient);
      const envPreview = Object.entries(mergedSecrets.env).map(([k, v]) => ({
        key: k,
        masked: isSensitiveKey(k) ? maskSecretValue(v) : v,
        sensitive: isSensitiveKey(k)
      }));
      const headersPreview = Object.entries(mergedSecrets.headers).map(([k, v]) => ({
        key: k,
        masked: maskSecretValue(v),
        sensitive: true
      }));
      return {
        name,
        transport: base.transport,
        command: base.command,
        args: base.args,
        url: base.url,
        env: envPreview,
        headers: headersPreview,
        startupTimeoutSec: base.startupTimeoutSec ?? null,
        toolTimeoutSec: base.toolTimeoutSec ?? null,
        clients: Object.fromEntries(MCP_CLIENTS.map(c => {
          const hit = byClient[c].get(name);
          return [c, { installed: Boolean(hit), enabled: hit ? hit.enabled !== false : false }];
        }))
      };
    });

    return {
      clients: {
        codex: {
          label: 'Codex',
          path: p.codex.primary,
          exists: Boolean(p.codex.primary && existsSync(p.codex.primary)),
          count: byClient.codex.size,
          secondaryCount: p.codex.secondary.length
        },
        antigravity: {
          label: 'Antigravity',
          path: p.antigravity.primary,
          exists: Boolean(p.antigravity.primary && existsSync(p.antigravity.primary)),
          count: byClient.antigravity.size,
          secondaryCount: p.antigravity.secondary.length
        },
        kimi: {
          label: 'Kimi Code',
          path: p.kimi.primary,
          exists: Boolean(p.kimi.primary && existsSync(p.kimi.primary)),
          count: byClient.kimi.size,
          secondaryCount: p.kimi.secondary.length
        }
      },
      servers
    };
  }

  function saveServer(body) {
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const originalName = typeof body?.originalName === 'string' ? body.originalName.trim() : '';
    if (!MCP_SERVER_NAME_RE.test(name)) {
      throw Object.assign(new Error('MCP 名称仅支持字母、数字、点、冒号、下划线和短横线（最多 64 字）。'), { status: 400 });
    }
    const transport = ['stdio', 'http', 'sse'].includes(body?.transport) ? body.transport : 'stdio';
    const command = typeof body?.command === 'string' ? body.command.trim() : '';
    const url = typeof body?.url === 'string' ? body.url.trim() : '';
    if (transport === 'stdio' && !command) {
      throw Object.assign(new Error('stdio 类型的 MCP 请填写启动命令（command）。'), { status: 400 });
    }
    if (transport !== 'stdio' && !/^https?:\/\//i.test(url)) {
      throw Object.assign(new Error('HTTP / SSE 类型的 MCP 请填写以 http:// 或 https:// 开头的地址。'), { status: 400 });
    }
    const args = Array.isArray(body?.args)
      ? body.args.map(a => String(a)).filter(a => a.length > 0)
      : [];
    const startupTimeoutSec = Number(body?.startupTimeoutSec);
    const toolTimeoutSec = Number(body?.toolTimeoutSec);

    const { paths: p, byClient } = readAllRaw();
    const existingName = originalName || name;
    const existingSecrets = mergeSecretMaps(existingName, byClient);
    const env = normalizeStringMap(body?.env, existingSecrets.env);
    const headers = normalizeStringMap(body?.headers, existingSecrets.headers);

    const clientsInput = body?.clients && typeof body.clients === 'object' ? body.clients : {};
    for (const c of MCP_CLIENTS) {
      const target = clientsInput[c];
      if (originalName && originalName !== name && byClient[c].has(originalName)) {
        writeClientServer(c, originalName, null, p);
      }
      if (!target) continue;
      if (target.installed === false) {
        if (byClient[c].has(name)) writeClientServer(c, name, null, p);
        continue;
      }
      const prev = byClient[c].get(name);
      const serverObj = {
        name,
        transport,
        command: transport === 'stdio' ? command : '',
        args: transport === 'stdio' ? args : [],
        url: transport !== 'stdio' ? url : '',
        env: transport === 'stdio' ? env : {},
        headers: transport !== 'stdio' ? headers : {},
        enabled: target.enabled !== false,
        startupTimeoutSec: Number.isFinite(startupTimeoutSec) && startupTimeoutSec > 0 ? Math.round(startupTimeoutSec) : prev?.startupTimeoutSec,
        toolTimeoutSec: Number.isFinite(toolTimeoutSec) && toolTimeoutSec > 0 ? Math.round(toolTimeoutSec) : prev?.toolTimeoutSec,
        envVars: prev?.envVars
      };
      writeClientServer(c, name, serverObj, p);
    }
    return list();
  }

  function toggleServer({ name, client, installed, enabled }) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!MCP_SERVER_NAME_RE.test(cleanName)) {
      throw Object.assign(new Error('MCP 名称无效。'), { status: 400 });
    }
    if (!MCP_CLIENTS.includes(client)) {
      throw Object.assign(new Error('目标客户端无效。'), { status: 400 });
    }
    const { paths: p, byClient } = readAllRaw();
    const current = byClient[client].get(cleanName);
    if (installed === false) {
      writeClientServer(client, cleanName, null, p);
      return list();
    }
    const base = current || pickSourceConfig(cleanName, byClient);
    if (!base) {
      throw Object.assign(new Error(`找不到名为 ${cleanName} 的 MCP 配置。`), { status: 404 });
    }
    const secrets = mergeSecretMaps(cleanName, byClient);
    const nextEnabled = typeof enabled === 'boolean' ? enabled : (current ? !current.enabled : true);
    writeClientServer(client, cleanName, {
      ...base,
      name: cleanName,
      env: Object.keys(base.env || {}).length ? base.env : secrets.env,
      headers: Object.keys(base.headers || {}).length ? base.headers : secrets.headers,
      enabled: nextEnabled
    }, p);
    return list();
  }

  function syncServers({ name, targets = MCP_CLIENTS } = {}) {
    const validTargets = Array.isArray(targets) ? targets.filter(c => MCP_CLIENTS.includes(c)) : MCP_CLIENTS;
    const { paths: p, byClient } = readAllRaw();
    const names = name
      ? [String(name).trim()].filter(n => MCP_SERVER_NAME_RE.test(n))
      : [...new Set([...byClient.codex.keys(), ...byClient.antigravity.keys(), ...byClient.kimi.keys()])];
    for (const serverName of names) {
      const base = pickSourceConfig(serverName, byClient);
      if (!base) continue;
      const secrets = mergeSecretMaps(serverName, byClient);
      for (const c of validTargets) {
        const existing = byClient[c].get(serverName);
        writeClientServer(c, serverName, {
          ...(existing || base),
          name: serverName,
          transport: base.transport,
          command: base.command,
          args: base.args,
          url: base.url,
          env: base.transport === 'stdio' ? secrets.env : {},
          headers: base.transport !== 'stdio' ? secrets.headers : {},
          enabled: existing ? existing.enabled !== false : base.enabled !== false,
          startupTimeoutSec: existing?.startupTimeoutSec ?? base.startupTimeoutSec,
          toolTimeoutSec: existing?.toolTimeoutSec ?? base.toolTimeoutSec,
          envVars: existing?.envVars
        }, p);
      }
    }
    return list();
  }

  function syncSecondaryAccounts() {
    const { paths: p, byClient } = readAllRaw();
    // Mirror primary Kimi mcp.json to all secondary Kimi accounts so every account has the exact same MCPs.
    if (p.kimi.primary && existsSync(p.kimi.primary)) {
      const raw = readFileSync(p.kimi.primary, 'utf8');
      for (const fp of p.kimi.secondary) {
        atomicWrite(fp, raw);
      }
    }
    // Mirror primary Codex MCP sections to secondary Codex accounts.
    for (const fp of p.codex.secondary) {
      let raw = existsSync(fp) ? readFileSync(fp, 'utf8') : '';
      for (const server of byClient.codex.values()) {
        raw = upsertCodexMcpToml(raw, server.name, server);
      }
      atomicWrite(fp, raw);
    }
    return list();
  }

  function deleteServer({ name, clients = MCP_CLIENTS }) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!MCP_SERVER_NAME_RE.test(cleanName)) {
      throw Object.assign(new Error('MCP 名称无效。'), { status: 400 });
    }
    const targetClients = Array.isArray(clients) ? clients.filter(c => MCP_CLIENTS.includes(c)) : MCP_CLIENTS;
    const { paths: p } = readAllRaw();
    for (const c of targetClients) {
      writeClientServer(c, cleanName, null, p);
    }
    return list();
  }

  return {
    list,
    saveServer,
    toggleServer,
    syncServers,
    syncSecondaryAccounts,
    deleteServer
  };
}
