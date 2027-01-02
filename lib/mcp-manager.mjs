import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { readMcpFile, writeMcpChanges } from './mcp-config.mjs';
import { discoverMcpProjects, localRoot, projectFile, repositoryRoot } from './mcp-projects.mjs';
import { pathKey } from './thread-index.mjs';

export { parseCodexMcpToml, upsertCodexMcpToml } from './mcp-config.mjs';
export const MCP_CLIENTS = ['codex', 'antigravity', 'kimi'];
export const MCP_SERVER_NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const labels = { codex: 'Codex', antigravity: 'Antigravity', kimi: 'Kimi Code' };
const preference = ['codex', 'kimi', 'antigravity'];
const perClient = fn => Object.fromEntries(MCP_CLIENTS.map(client => [client, fn(client)]));
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

export function resolveAntigravityMcpPath(antigravityHome) {
  if (!antigravityHome) return '';
  const siblingConfig = join(dirname(antigravityHome), 'config', 'mcp_config.json');
  const legacyPath = join(antigravityHome, 'mcp_config.json');
  if (existsSync(siblingConfig)) return siblingConfig;
  if (existsSync(legacyPath)) return legacyPath;
  return basename(dirname(antigravityHome)) === '.gemini' || existsSync(dirname(siblingConfig)) ? siblingConfig : legacyPath;
}

function globalFile(client, home) {
  if (!home) return '';
  if (client === 'antigravity') return resolveAntigravityMcpPath(home);
  return join(home, client === 'codex' ? 'config.toml' : 'mcp.json');
}

export function maskSecretValue(value) {
  const str = String(value ?? '');
  if (!str) return '';
  if (str.length <= 8) return '••••';
  const bearer = /^(Bearer\s+)(.+)$/i.exec(str);
  if (bearer) {
    const token = bearer[2];
    if (token.length <= 8) return bearer[1] + '••••';
    return bearer[1] + token.slice(0, 3) + '••••' + token.slice(-4);
  }
  return str.slice(0, 3) + '••••' + str.slice(-4);
}

function preview(server) {
  const { command, args, transport, url, inherited } = server;
  const entries = (values, headers) => Object.entries(values).map(([key, value]) => {
    const sensitive = headers || /auth|token|secret|key|pass|cookie|credential/i.test(key);
    return { key, sensitive, masked: sensitive ? maskSecretValue(value) : value };
  });
  return {
    command, args, transport, url, inherited,
    env: entries(server.env, false), headers: entries(server.headers, true),
    startupTimeoutSec: server.startupTimeoutSec ?? null,
    toolTimeoutSec: server.toolTimeoutSec ?? null
  };
}

function submittedMap(input, saved) {
  const result = Object.create(null);
  if (!input || typeof input !== 'object') return result;
  for (const [rawKey, rawValue] of Object.entries(input)) {
    const key = rawKey.trim();
    if (!key) continue;
    if (rawValue === '__MORAI_KEEP__') {
      if (!saved || !Object.hasOwn(saved, key)) fail('原密钥已变更，请刷新后重试。', 409);
      result[key] = saved[key];
    } else result[key] = String(rawValue ?? '');
  }
  return result;
}

function configured(server) {
  return {
    name: server.name, status: server.enabled ? 'configured' : 'disabled',
    transport: server.transport, toolCount: 0, tools: [], error: ''
  };
}

// Only names and status go to chat sessions. A project never changes the account's base map.
export function listConfiguredMcpForClient(client, home, cwd, fallbackHome) {
  if (!home || !MCP_CLIENTS.includes(client)) return [];
  let servers = readMcpFile(globalFile(client, home), client).servers;
  if (!servers.size && fallbackHome && fallbackHome !== home) {
    servers = readMcpFile(globalFile(client, fallbackHome), client).servers;
  }
  const result = new Map([...servers].map(([name, server]) => [name, configured(server)]));
  if (client === 'antigravity') {
    const dir = join(home, 'mcp');
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const tools = readdirSync(join(dir, entry.name)).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5));
        const cfg = result.get(entry.name);
        result.set(entry.name, {
          name: entry.name, status: cfg?.status === 'disabled' ? 'disabled' : 'loaded',
          transport: cfg?.transport || '', toolCount: tools.length, tools: tools.slice(0, 60), error: ''
        });
      }
    } catch { /* No tool cache yet. */ }
  }
  const folder = localRoot(cwd);
  if (folder) {
    const root = client === 'antigravity' ? folder : repositoryRoot(folder);
    const roots = [root];
    if (client === 'codex') {
      for (let dir = folder; dir !== root; dir = dirname(dir)) roots.splice(1, 0, dir);
    }
    for (const dir of roots) {
      const path = projectFile(dir, client);
      if ([home, fallbackHome].some(h => h && pathKey(resolve(globalFile(client, h))) === pathKey(path))) continue;
      for (const [name, server] of readMcpFile(path, client, dir).servers) {
        const previous = result.get(name);
        if (!server.transport && !previous) continue;
        const row = configured(server);
        if (!server.transport) row.transport = previous.transport;
        if (server.inherited) row.status = previous.status;
        result.set(name, { ...row, project: true });
      }
    }
  }
  return [...result.values()];
}

function nameOf(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!MCP_SERVER_NAME_RE.test(name)) fail('MCP 名称仅支持字母、数字、点、冒号、下划线和短横线（最多 64 字）。');
  return name;
}

function scopeFor(paths, project, local) {
  const root = project?.path;
  const files = perClient(client => readMcpFile(paths[client].primary, client, root, local));
  const names = [...new Set(MCP_CLIENTS.flatMap(c => [...files[c].servers.keys()]))].sort((a, b) => a.localeCompare(b));
  const hash = createHash('sha256');
  if (local) hash.update(local.revision);
  for (const c of MCP_CLIENTS) hash.update(JSON.stringify([paths[c], files[c].raw, files[c].error]));
  return { root, paths, files, names, local, revision: hash.digest('hex') };
}

function sourceOf(scope, name, requested) {
  if (requested !== undefined) {
    if (!MCP_CLIENTS.includes(requested) || !scope.files[requested].servers.has(name)) {
      fail('所选来源没有此 MCP，请刷新后重试。', 409);
    }
    return requested;
  }
  return preference.find(c => scope.files[c].servers.has(name));
}

function targets(scope, clients) {
  if (!Array.isArray(clients) || !clients.length) fail('请至少选择一个客户端。');
  for (const client of clients) {
    if (!MCP_CLIENTS.includes(client) || !scope.paths[client].primary) fail('目标客户端无效或未启用。');
    if (scope.files[client].error) fail(labels[client] + ' · ' + scope.files[client].error, 409);
  }
  return [...new Set(clients)];
}

function validateConnection(server, client, root) {
  if (!server.transport) {
    if (client !== 'kimi' || !root) fail('Kimi 局部覆盖没有独立连接信息，请先填写完整连接配置。');
  } else if (server.transport === 'stdio') {
    if (!server.command) fail('stdio 类型的 MCP 请填写启动命令。');
  } else if (!['http', 'sse'].includes(server.transport) || !/^https?:\/\/[^\s]+$/i.test(server.url)) {
    fail('请填写以 http:// 或 https:// 开头的服务地址。');
  }
}

function describe(scope) {
  const clients = perClient(c => ({
    label: labels[c], path: scope.paths[c].primary, exists: scope.files[c].raw !== null,
    count: scope.files[c].servers.size, secondaryCount: scope.paths[c].secondary.length,
    error: scope.files[c].error
  }));
  const servers = scope.names.map(name => {
    const source = sourceOf(scope, name);
    const states = perClient(c => {
      const server = scope.files[c].servers.get(name);
      return server ? { installed: true, enabled: server.enabled, config: preview(server) }
        : { installed: false, enabled: false };
    });
    return { name, source, ...states[source].config, clients: states };
  });
  return { clients, servers, revision: scope.revision };
}

export function createMcpManager({
  codexHome, antigravityHome, kimiHome,
  localSettings = () => undefined,
  listSecondaryHomes = () => ({}),
  listWorkspaces = () => []
} = {}) {
  const primary = { codex: codexHome, antigravity: antigravityHome, kimi: kimiHome };
  const active = MCP_CLIENTS.filter(c => primary[c]);

  function globalPaths() {
    const secondary = listSecondaryHomes() || {};
    const homes = perClient(c => primary[c] ? [...(secondary[c] || []), primary[c]].filter(Boolean) : []);
    const global = perClient(c => ({
      primary: globalFile(c, primary[c]),
      secondary: homes[c].slice(0, -1).map(home => globalFile(c, home))
    }));
    return { homes, global };
  }

  function catalog() {
    const { homes, global } = globalPaths();
    const paths = MCP_CLIENTS.flatMap(c => [global[c].primary, ...global[c].secondary]);
    const projects = discoverMcpProjects(homes, listWorkspaces(), paths);
    function select(projectId) {
      if (projectId === undefined || projectId === '') return scopeFor(global, undefined, localSettings());
      const project = projects.get(projectId);
      if (!project) fail('项目不存在或已移除，请刷新项目列表。', 404);
      return scopeFor(perClient(c => ({
        primary: primary[c] ? projectFile(project.path, c) : '', secondary: []
      })), project);
    }
    return { projects, select };
  }

  function list({ projectId = '' } = {}) {
    const { projects, select } = catalog();
    const scope = select(projectId);
    const summaries = [...projects.values()].map(project => {
      const item = project.id === projectId ? scope : select(project.id);
      return { ...project, servers: item.names, counts: perClient(c => item.files[c].servers.size),
        hasError: active.some(c => item.files[c].error) };
    }).sort((a, b) => Number(Boolean(b.servers.length)) - Number(Boolean(a.servers.length)) || a.name.localeCompare(b.name, 'zh-CN'));
    return { ...describe(scope), projectId, projects: summaries };
  }

  function update(body, plan) {
    const scope = catalog().select(body.projectId);
    if (body.revision !== undefined && body.revision !== scope.revision) fail('配置已在其他地方修改，请刷新后重试。', 409);
    const changes = new Map();
    const add = (client, change) => {
      if (!changes.has(client)) changes.set(client, []);
      changes.get(client).push(change);
    };
    plan(scope, add);
    writeMcpChanges(scope, changes);
    return list({ projectId: body.projectId });
  }

  function saveServer(body) {
    const name = nameOf(body.name);
    const originalName = body.originalName ? nameOf(body.originalName) : name;
    return update(body, (scope, add) => {
      const source = sourceOf(scope, originalName, body.source);
      if (body.originalName && !source) fail('原 MCP 已被删除，请刷新后重试。', 409);
      const base = source && scope.files[source].servers.get(originalName);
      const clients = targets(scope, Object.keys(body.clients || {}));
      const transport = body.transport === 'inherit' ? '' : body.transport || 'stdio';
      const timeout = (value, previous) => value === null ? null
        : Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : previous;
      for (const c of clients) {
        const target = body.clients[c];
        if (!target) continue;
        const previous = scope.files[c].servers.get(originalName);
        if (target.installed === false) {
          if (previous) add(c, { name: originalName, server: null });
          continue;
        }
        if ((!body.originalName || name !== originalName) && scope.files[c].servers.has(name)) {
          fail(labels[c] + ' 已有同名 MCP，请编辑现有配置。', 409);
        }
        const saved = previous || base;
        const server = {
          name, transport,
          command: String(body.command || '').trim(), url: String(body.url || '').trim(),
          args: Array.isArray(body.args) ? body.args.map(String) : [],
          env: transport === 'stdio' ? submittedMap(body.env, saved?.env) : {},
          headers: transport && transport !== 'stdio' ? submittedMap(body.headers, saved?.headers) : {},
          bearerEnv: saved?.bearerEnv,
          envHttpHeaders: saved?.envHttpHeaders,
          enabled: target.enabled ?? previous?.enabled ?? true,
          inherited: !transport && target.enabled === undefined,
          startupTimeoutSec: timeout(body.startupTimeoutSec, previous?.startupTimeoutSec),
          toolTimeoutSec: timeout(body.toolTimeoutSec, previous?.toolTimeoutSec),
          envVars: previous?.envVars
        };
        validateConnection(server, c, scope.root);
        if (!transport && !readMcpFile(globalFile('kimi', kimiHome), 'kimi').servers.has(name)) {
          fail('沿用全局连接需要 Kimi 全局配置中已有同名服务。');
        }
        add(c, { name, originalName, server });
      }
    });
  }

  function toggleServer(body) {
    const name = nameOf(body.name);
    return update(body, (scope, add) => {
      const [c] = targets(scope, [body.client]);
      const current = scope.files[c].servers.get(name);
      if (body.installed === false) return add(c, { name, server: null });
      const source = sourceOf(scope, name, body.source);
      if (!source) fail('找不到该 MCP 配置。', 404);
      const base = current || scope.files[source].servers.get(name);
      const enabled = typeof body.enabled === 'boolean' ? body.enabled : !current?.enabled;
      if (!current) validateConnection(base, c, scope.root);
      add(c, { name, server: { ...base, enabled }, toggle: Boolean(current) });
    });
  }

  function syncServers(body = {}) {
    return update(body, (scope, add) => {
      const clients = targets(scope, body.targets ?? active);
      const names = body.name === undefined ? scope.names : [nameOf(body.name)];
      for (const name of names) {
        const source = sourceOf(scope, name, body.source);
        if (!source) fail('找不到要同步的 MCP。', 404);
        const base = scope.files[source].servers.get(name);
        for (const c of clients) {
          if (c === source && !scope.paths[c].secondary.length) continue;
          const previous = scope.files[c].servers.get(name);
          validateConnection(base, c, scope.root);
          add(c, { name, server: { ...base, enabled: previous?.enabled ?? base.enabled, envVars: previous?.envVars } });
        }
      }
    });
  }

  function syncSecondaryAccounts(body = {}) {
    if (body.projectId !== undefined && body.projectId !== '') fail('项目配置由同一目录共享，无需同步到账号目录。');
    const scope = catalog().select();
    if (body.revision !== undefined && body.revision !== scope.revision) fail('全局配置已变更，请刷新后重试。', 409);
    const changes = new Map();
    for (const c of ['kimi', 'codex']) {
      if (!scope.paths[c].secondary.length) continue;
      if (scope.files[c].error) fail(scope.files[c].error, 409);
      scope.paths[c].primary = '';
      if (c === 'kimi' && scope.files[c].raw !== null) changes.set(c, [{ mirror: scope.files[c].raw }]);
      if (c === 'codex') changes.set(c, [...scope.files[c].servers].map(([name, server]) => ({ name, server })));
    }
    writeMcpChanges(scope, changes);
    return list();
  }

  function deleteServer(body) {
    const name = nameOf(body.name);
    return update(body, (scope, add) => {
      for (const c of targets(scope, body.clients ?? active)) add(c, { name, server: null });
    });
  }

  return { list, saveServer, toggleServer, syncServers, syncSecondaryAccounts, deleteServer,
    sharingPaths: () => globalPaths().global };
}
