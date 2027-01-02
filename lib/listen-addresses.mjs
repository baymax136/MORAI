import { createServer, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

// A port conflict needs a settings change, not the guard's crash retry loop.
export const portConflictExit = 78;

// Both the desktop management client and browsers use Fetch.
// https://fetch.spec.whatwg.org/#port-blocking
const blockedPorts = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
  512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995,
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6679, 6697, 10080
]);

export function webPort(value) {
  if (typeof value !== 'string' || !/^\d{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw Error('请输入 1 到 65535 之间的整数端口号。');
  }
  const port = Number(value);
  if (blockedPorts.has(port)) throw Error(`浏览器禁止访问端口 ${port}，请换一个端口。`);
  return port;
}

export function portInUse(address, port) {
  return new Promise((resolve, reject) => {
    const probe = createServer(socket => socket.destroy());
    probe.once('error', error => {
      if (error.code === 'EADDRINUSE') resolve(true);
      else if (error.code === 'EACCES') reject(Object.assign(Error(`系统不允许使用端口 ${port}，请换一个端口。`), { exitCode: portConflictExit }));
      else reject(error);
    });
    probe.listen({ host: address, port }, () => probe.close(() => resolve(false)));
  });
}

export async function checkWebPort(port, address = '127.0.0.1') {
  if (await portInUse(address, port)) {
    throw Object.assign(Error(`MORAI 端口 ${port} 已被占用，请在「设置 → 网络入口」中更换端口。`), { exitCode: portConflictExit });
  }
}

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
