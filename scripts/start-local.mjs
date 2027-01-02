import { execFile, spawn } from 'node:child_process';
import { checkWebPort, portInUse, webPort } from '../lib/listen-addresses.mjs';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export function preferredLanHost(interfaces, windowsAdapters) {
  const candidates = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry?.family !== 'IPv4' || entry.internal || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(entry.address)) continue;
      const adapter = windowsAdapters?.find(item => item?.addresses?.includes(entry.address));
      // A TUN adapter can have a default gateway too. Keep it available when
      // it is the only candidate, including on virtual machines.
      const tunnel = windowsAdapters && /(?:^|[\s_-])(?:tun\d*|tap\d*|wintun|vpn|vethernet|wireguard|tailscale)\b/i.test(name);
      const hardware = adapter?.hardware === true ? 2 : adapter?.hardware === false || tunnel ? 0 : 1;
      candidates.push({ address: entry.address, rank: 2 * hardware + Number(Boolean(adapter?.gateway)) });
    }
  }
  return candidates.sort((a, b) => b.rank - a.rank)[0]?.address || '127.0.0.1';
}

async function localLanHost() {
  const interfaces = networkInterfaces();
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-NetIPConfiguration | ForEach-Object { [pscustomobject]@{ addresses=@($_.IPv4Address.IPAddress); ' +
        'hardware=$_.NetAdapter.HardwareInterface; gateway=[bool]$_.IPv4DefaultGateway } } | ConvertTo-Json -Compress'
      ], { windowsHide: true, timeout: 6000 });
      return preferredLanHost(interfaces, [JSON.parse(stdout)].flat());
    } catch {
      return preferredLanHost(interfaces, []);
    }
  }
  return preferredLanHost(interfaces);
}

export async function localServerArgs(env = process.env) {
  const localOnly = env.MORAI_LOCAL_ONLY === '1';
  const host = localOnly ? '127.0.0.1' : env.MORAI_HOST || await localLanHost();
  let port = env.MORAI_PORT ? webPort(env.MORAI_PORT) : localOnly ? 0 : 8787;
  // A loopback-only application can occupy the default port even when the LAN address is free.
  if (!env.MORAI_PORT && !env.MORAI_PUBLIC_ORIGIN && !env.MORAI_DIRECT_ORIGIN &&
      host !== '127.0.0.1' && await portInUse('127.0.0.1', 8787) && !await portInUse(host, 8787)) {
    port = 8788;
  }
  const args = ['server.mjs', '--host', host, '--loopback'];
  if (port) {
    await checkWebPort(port);
    args.push('--port', String(port));
  }
  if (env.MORAI_DESKTOP_LAUNCHER === '1') args.push('--console-pair-link');
  if (localOnly) args.push('--local-only');
  else if (env.MORAI_IPV6_HOST) args.push('--ipv6-host', env.MORAI_IPV6_HOST);
  else if (host !== '127.0.0.1') args.push('--ipv6');
  for (const [name, value] of [
    ['--public-origin', env.MORAI_PUBLIC_ORIGIN], ['--public-origin', env.MORAI_DIRECT_ORIGIN],
    ['--archive', env.MORAI_CODEX_ARCHIVE]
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
