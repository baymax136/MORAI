import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname } from 'node:path';
import { BUILTIN_RELAY_ORIGINS, canonicalRelayOrigin, uniqueRelayOrigins } from './relay-origins.mjs';
import { CLIENT_DEFAULT_KEYS } from './client-defaults.mjs';

export { BUILTIN_RELAY_ORIGINS };

export const DEFAULT_RELAY_POLICY = Object.freeze({
  allowTerminal: true,
  allowRemoteControl: true,
  allowConfiguration: true,
  allowFullAuto: true
});

export const DEFAULT_RELAY_CONFIG = Object.freeze({
  enabled: false,
  relays: [...BUILTIN_RELAY_ORIGINS],
  accessToken: '',
  enableP2p: true,
  policy: { ...DEFAULT_RELAY_POLICY }
});

const FULL_AUTO_MODES = new Set(['full-access', 'yolo', 'turbo', 'never', ':danger-full-access']);

function isPrivateOrLoopbackHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '::1') return true;
  if (isIP(host) === 4) {
    return host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  }
  if (isIP(host) === 6) {
    return host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:');
  }
  return false;
}

export function normalizeRelayOrigin(raw) {
  if (typeof raw !== 'string') throw Object.assign(new Error('公网中继地址格式无效。'), { status: 400 });
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) {
    throw Object.assign(new Error('公网中继地址长度无效。'), { status: 400 });
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw Object.assign(new Error(`无效的中继地址：${trimmed}`), { status: 400 });
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw Object.assign(new Error('中继地址必须使用 https:// 协议。'), { status: 400 });
  }
  if (url.protocol === 'http:' && !isPrivateOrLoopbackHost(url.hostname)) {
    throw Object.assign(new Error(`公网中继地址必须使用 https:// 安全协议：${trimmed}`), { status: 400 });
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/')) {
    throw Object.assign(new Error(`中继地址请仅填写协议和域名（不含路径和参数）：${trimmed}`), { status: 400 });
  }
  return url.origin;
}

export function normalizeRelayPolicy(input, previous = DEFAULT_RELAY_POLICY) {
  const prev = { ...DEFAULT_RELAY_POLICY, ...(previous || {}) };
  const raw = input && typeof input === 'object' ? input : {};
  return {
    allowTerminal: typeof raw.allowTerminal === 'boolean' ? raw.allowTerminal : prev.allowTerminal,
    allowRemoteControl: typeof raw.allowRemoteControl === 'boolean' ? raw.allowRemoteControl : prev.allowRemoteControl,
    allowConfiguration: typeof raw.allowConfiguration === 'boolean' ? raw.allowConfiguration : prev.allowConfiguration,
    allowFullAuto: typeof raw.allowFullAuto === 'boolean' ? raw.allowFullAuto : prev.allowFullAuto
  };
}

export function normalizeRelayConfig(input, previous = DEFAULT_RELAY_CONFIG) {
  const prev = {
    ...DEFAULT_RELAY_CONFIG,
    ...(previous || {}),
    policy: normalizeRelayPolicy(previous?.policy, DEFAULT_RELAY_POLICY)
  };
  const raw = input && typeof input === 'object' ? input : {};
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : prev.enabled;
  const enableP2p = typeof raw.enableP2p === 'boolean' ? raw.enableP2p : prev.enableP2p;

  let relays = uniqueRelayOrigins(prev.relays?.length ? prev.relays : BUILTIN_RELAY_ORIGINS);
  if (raw.useBuiltinRelays === true) {
    relays = [...BUILTIN_RELAY_ORIGINS];
  } else if (raw.relays !== undefined) {
    const items = Array.isArray(raw.relays)
      ? raw.relays
      : String(raw.relays || '').split(/\r?\n|,/);
    const normalized = [];
    for (const item of items) {
      const text = String(item || '').trim();
      if (!text) continue;
      const origin = canonicalRelayOrigin(normalizeRelayOrigin(text));
      if (!normalized.includes(origin)) normalized.push(origin);
    }
    if (normalized.length > 6) {
      throw Object.assign(new Error('最多配置 6 个公网主备中继节点。'), { status: 400 });
    }
    relays = normalized.length ? normalized : [...BUILTIN_RELAY_ORIGINS];
  }

  let accessToken = prev.accessToken;
  if (typeof raw.accessToken === 'string') {
    const trimmed = raw.accessToken.trim();
    if (trimmed === '__CLEAR__') accessToken = '';
    else if (trimmed && trimmed !== '__KEEP__') {
      if (trimmed.length > 256) {
        throw Object.assign(new Error('中继访问密钥长度不能超过 256 字符。'), { status: 400 });
      }
      accessToken = trimmed;
    }
  }

  if (enabled && !relays.length) {
    throw Object.assign(new Error('启用公网安全中继前，请至少填写 1 个中继服务器地址。'), { status: 400 });
  }

  return {
    enabled,
    relays,
    accessToken,
    enableP2p,
    policy: normalizeRelayPolicy(raw.policy, prev.policy)
  };
}

export function loadRelayConfig(filePath) {
  if (!filePath || !existsSync(filePath)) {
    return { ...DEFAULT_RELAY_CONFIG, relays: [...BUILTIN_RELAY_ORIGINS], policy: { ...DEFAULT_RELAY_POLICY } };
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return normalizeRelayConfig(parsed, DEFAULT_RELAY_CONFIG);
  } catch {
    return { ...DEFAULT_RELAY_CONFIG, relays: [...BUILTIN_RELAY_ORIGINS], policy: { ...DEFAULT_RELAY_POLICY } };
  }
}

export function writeRelayConfig(filePath, config) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, filePath);
}

function maskToken(token) {
  const value = String(token || '');
  if (!value) return '';
  if (value.length <= 6) return '••••••';
  return value.slice(0, 3) + '••••' + value.slice(-3);
}

export function publicRelayConfig(config) {
  const safe = config || DEFAULT_RELAY_CONFIG;
  return {
    enabled: Boolean(safe.enabled),
    relays: [...(safe.relays || [])],
    hasAccessToken: Boolean(safe.accessToken),
    accessTokenPreview: maskToken(safe.accessToken),
    enableP2p: safe.enableP2p !== false,
    policy: normalizeRelayPolicy(safe.policy, DEFAULT_RELAY_POLICY)
  };
}

export function isSettingsWrite(path) {
  return path === '/api/client-defaults' || path === '/api/configuration/client-defaults' || /\/settings$/.test(path);
}

function containsFullAutoMode(body) {
  if (!body || typeof body !== 'object') return false;
  const checkVal = val => typeof val === 'string' && FULL_AUTO_MODES.has(val.trim().toLowerCase());
  const blocked = entry => checkVal(entry?.permissionMode) || checkVal(entry?.approvalPolicy) ||
    checkVal(entry?.permissions) || checkVal(entry?.sandbox);
  return blocked(body) || CLIENT_DEFAULT_KEYS.some(key => blocked(body[key]));
}

export function enforceRelayPolicy(policy, method, rawPath, parsedBody = null) {
  const p = normalizeRelayPolicy(policy, DEFAULT_RELAY_POLICY);
  const path = String(rawPath || '').split('?', 1)[0];

  if (!p.allowTerminal && path === '/api/terminal/ws') {
    return {
      allowed: false,
      status: 403,
      code: 'RELAY_POLICY_BLOCKED',
      message: '电脑端安全策略已禁止通过公网打开 Web 终端，请在电脑端 MORAI 设置中开启。'
    };
  }

  if (!p.allowRemoteControl && (path.startsWith('/api/control/') || /^\/api\/agents\/[^/]+\/control\//.test(path))) {
    return {
      allowed: false,
      status: 403,
      code: 'RELAY_POLICY_BLOCKED',
      message: '电脑端安全策略已禁止通过公网控制远程画面，请在电脑端 MORAI 设置中开启。'
    };
  }

  if (!p.allowConfiguration && (path === '/api/configuration' || path.startsWith('/api/configuration/') ||
      path === '/api/workspaces/folders' || path === '/api/workspaces/folder-match')) {
    return {
      allowed: false,
      status: 403,
      code: 'RELAY_POLICY_BLOCKED',
      message: '电脑端安全策略已禁止通过公网访问配置中心，请在电脑端 MORAI 本地修改设置。'
    };
  }

  if (!p.allowFullAuto && method === 'POST' && parsedBody &&
      isSettingsWrite(path) &&
      containsFullAutoMode(parsedBody)) {
    return {
      allowed: false,
      status: 403,
      code: 'RELAY_POLICY_BLOCKED',
      message: '电脑端安全策略已禁止通过公网开启「完全自动」权限，请在电脑端手动切换。'
    };
  }

  return { allowed: true };
}
