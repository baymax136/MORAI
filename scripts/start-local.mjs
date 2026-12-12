import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);

async function localLanHost() {
  const candidates = Object.values(networkInterfaces()).flat().filter(entry =>
    entry?.family === 'IPv4' && !entry.internal && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(entry.address)
  ).map(entry => entry.address);
  if (process.platform === 'win32' && candidates.length) {
    // Windows lists connected non-virtual adapters by default. Prefer ones with a gateway.
    try {
      const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-NetIPConfiguration | Sort-Object { -not $_.IPv4DefaultGateway } | ForEach-Object { $_.IPv4Address.IPAddress }'
      ], { windowsHide: true, timeout: 6000 });
      const preferred = stdout.trim().split(/\s+/).find(address => candidates.includes(address));
      if (preferred) return preferred;
    } catch {
      // Node still supplies the local addresses if Windows networking cmdlets are unavailable.
    }
  }
  return candidates[0] || '127.0.0.1';
}

export function portInUse(address, port) {
  return new Promise((resolve, reject) => {
    const probe = createServer(socket => socket.destroy());
    probe.once('error', error => error.code === 'EADDRINUSE' ? resolve(true) : reject(error));
    probe.listen({ host: address, port }, () => probe.close(() => resolve(false)));
  });
}
export async function localServerArgs() {
  const host = process.env.MORAI_HOST || await localLanHost();
  let port = process.env.MORAI_PORT || '8787';
  // A loopback-only application can occupy the default port even when the LAN address is free.
  if (!process.env.MORAI_PORT && !process.env.MORAI_PUBLIC_ORIGIN && !process.env.MORAI_DIRECT_ORIGIN &&
      host !== '127.0.0.1' && await portInUse('127.0.0.1', 8787) && !await portInUse(host, 8787)) {
    port = '8788';
  }
  const args = ['server.mjs', '--host', host, '--port', port, '--loopback'];
  if (process.env.MORAI_DESKTOP_LAUNCHER === '1') args.push('--console-pair-link');
  if (process.env.MORAI_IPV6_HOST) args.push('--ipv6-host', process.env.MORAI_IPV6_HOST);
  else if (host !== '127.0.0.1') args.push('--ipv6');
  for (const [name, value] of [
    ['--public-origin', process.env.MORAI_PUBLIC_ORIGIN], ['--public-origin', process.env.MORAI_DIRECT_ORIGIN],
    ['--archive', process.env.MORAI_CODEX_ARCHIVE]
  ]) if (value) args.push(name, value);
  return args;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const child = spawn(process.execPath, await localServerArgs(), {
    cwd: fileURLToPath(new URL('../', import.meta.url)), stdio: 'inherit'
  });
  child.once('error', error => { console.error(error.message); process.exitCode = 1; });
  child.once('exit', (code, signal) => { process.exitCode = signal === 'SIGINT' ? 0 : code ?? 1; });
  process.on('SIGINT', () => child.kill('SIGINT'));
  process.on('SIGTERM', () => child.kill('SIGTERM'));
}
