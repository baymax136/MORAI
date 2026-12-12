import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

export function addressLiteral(host) {
  return isIP(host) === 6 ? `[${host}]` : host;
}

export function normalizeHost(value) {
  const host = value.replace(/^\[(.*)\]$/, '$1');
  const ip = isIP(host);
  if (ip === 4 && /^(?:127\.0\.0\.1$|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)) return host;
  if (ip === 6 && !host.includes('%')) {
    const canonical = new URL(`http://[${host}]`).hostname.slice(1, -1);
    if (canonical === '::1' || /^(?:[23][\da-f]{3}|f[cd][\da-f]{2}):/.test(canonical)) return canonical;
  }
  throw new Error('请指定本机回环地址、局域网 IPv4 或有效的单播 IPv6 地址。');
}

export function matchingIpv6(ipv4, interfaces = networkInterfaces()) {
  const adapter = Object.values(interfaces).find(entries => entries?.some(entry => entry.address === ipv4));
  const addresses = (adapter ?? []).filter(entry => entry.family === 'IPv6' && !entry.internal &&
    /^(?:[23][\da-f]{3}|f[cd][\da-f]{2}):/i.test(entry.address) && !entry.scopeid);
  return addresses.find(entry => entry.cidr?.endsWith('/64'))?.address ?? addresses[0]?.address;
}

export function listenerHosts(host, { ipv6 = false, ipv6Host, loopback = false } = {}) {
  const automaticIpv6 = ipv6 && isIP(host) === 4 && !ipv6Host;
  const ipv6Listener = automaticIpv6 ? '::' : ipv6Host;
  return [...new Set([
    host,
    ipv6Listener,
    loopback && '127.0.0.1',
    loopback && !automaticIpv6 && (ipv6Host || isIP(host) === 6 || ipv6) && '::1'
  ].filter(Boolean))];
}
