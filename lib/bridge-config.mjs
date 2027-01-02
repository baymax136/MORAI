import { createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname } from 'node:path';
import { normalizeHost } from './listen-addresses.mjs';
import { matchesCode, publicOrigin } from './web-access.mjs';

export function bridgeConfig(value) {
  if (!Array.isArray(value?.origins) || value.origins.length > 64) throw new Error('最多可配置 64 个公网地址。');
  const origins = [...new Set(value.origins.map(publicOrigin))];
  const { ipv6Mode } = value;
  if (!['auto', 'manual', 'off'].includes(ipv6Mode)) throw new Error('请选择有效的 IPv6 模式。');
  let ipv6Address = '';
  if (ipv6Mode === 'manual') {
    if (typeof value.ipv6Address !== 'string' || isIP(value.ipv6Address.trim().replace(/^\[(.*)\]$/, '$1')) !== 6) {
      throw new Error('请输入这台电脑的 IPv6 地址。');
    }
    ipv6Address = normalizeHost(value.ipv6Address.trim());
  }
  return { origins, ipv6Mode, ipv6Address };
}

export function hasLocalIpv6(address, interfaces = networkInterfaces()) {
  return Object.values(interfaces).flat().some(entry => entry?.family === 'IPv6' && !entry.scopeid && !entry.address.includes('%') &&
    new URL('http://[' + entry.address + ']').hostname === '[' + address + ']');
}

export function loadConfig(path, defaults) {
  try { return bridgeConfig(JSON.parse(readFileSync(path, 'utf8'))); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return bridgeConfig(defaults);
  }
}

export function writeConfig(path, config) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}

export function managementSession(endpoint, revision = 'startup') {
  const token = createHmac('sha256', endpoint.sessionSecret).update('MORAI:configuration:' + revision).digest('base64url');
  return 'manage_' + endpoint.sessionName + '=' + token;
}

export function managementGrant(endpoint, credentials, startup, pairing) {
  if (endpoint.origin === startup.origin && matchesCode(credentials?.key, startup.key)) return managementSession(endpoint);
  if (pairing?.enabled && matchesCode(credentials?.code, pairing.code)) return managementSession(endpoint, pairing.revision);
}
