import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { addressLiteral } from './listen-addresses.mjs';

const codeAlphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function createPairingCode(groupCount = 3) {
  const groups = Array.from({ length: groupCount }, () =>
    Array.from({ length: 4 }, () => codeAlphabet[randomInt(codeAlphabet.length)]).join(''));
  return groups.join('-');
}

export function pairingLink(endpoint, code) {
  return endpoint.origin + '/#pair=' + encodeURIComponent(code);
}

function equalSecret(value, expected) {
  if (typeof value !== 'string' || value.length !== expected.length) return false;
  const bytes = Buffer.from(value);
  return bytes.length === expected.length && timingSafeEqual(bytes, Buffer.from(expected));
}

export function matchesCode(value, expected) {
  if (typeof value !== 'string' || value.length > 64) return false;
  const normalize = code => code.replace(/[\s-]/g, '').toUpperCase();
  return equalSecret(normalize(value), normalize(expected));
}

export function longSession(endpoint, revision) {
  const token = createHmac('sha256', endpoint.sessionSecret).update(revision).digest('base64url');
  return `${endpoint.sessionName}=${token}`;
}

export function sessionCookie(endpoint, session) {
  return `${session}; HttpOnly; SameSite=Strict; Path=/${endpoint.secure ? '; Secure' : ''}`;
}

export function publicOrigin(value) {
  if (typeof value !== 'string' || value.length > 512 || !/^https?:\/\/[^/\s?#\\@]+\/?$/i.test(value) || !URL.canParse(value)) {
    throw new Error('--public-origin 需要完整的 http:// 或 https:// 地址，可带端口，请省略路径和查询参数');
  }
  return new URL(value).origin;
}

function createEndpoint(url, isPublic, secure) {
  const originKey = createHash('sha256').update(url.origin).digest('hex').slice(0, 12);
  const sessionName = (isPublic ? 'morai_public_' : 'morai_') + originKey;
  const session = `${sessionName}=${randomBytes(24).toString('base64url')}`;
  const endpoint = {
    label: isPublic ? `公网 ${url.host}` : url.hostname.startsWith('[') ? '本地 IPv6' : '本地',
    origin: url.origin, sessionName, session, secure,
    sessionSecret: randomBytes(32)
  };
  endpoint.cookie = sessionCookie(endpoint, session);
  return endpoint;
}

export function webAccess(host, port, publicOrigins, ipv6Host, previous) {
  const local = new URL(`http://${addressLiteral(host)}:${port}`);
  const ipv6 = ipv6Host && ipv6Host !== host ? new URL(`http://${addressLiteral(ipv6Host)}:${port}`) : null;
  const external = [].concat(publicOrigins ?? []).map(value => [new URL(publicOrigin(value)), true]);
  const endpoints = [];
  const byHost = new Map();
  for (const [url, isPublic] of [[local, false], [ipv6, false], ...external]) {
    if (!url || endpoints.some(entry => url.origin === entry.origin)) continue;
    const secure = url.protocol === 'https:';
    const hosts = new Set([url.host, `${url.hostname}:${url.port || (secure ? 443 : 80)}`]);
    if ([...hosts].some(address => byHost.has(address))) {
      throw new Error('公网访问地址和本地地址不能使用相同的 Host 和端口');
    }
    const existing = previous?.byHost.get(url.host);
    const endpoint = existing?.origin === url.origin ? existing : createEndpoint(url, isPublic, secure);
    endpoints.push(endpoint);
    for (const address of hosts) byHost.set(address, endpoint);
  }
  return { endpoints, byHost };
}
