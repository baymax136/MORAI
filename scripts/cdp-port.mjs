import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const loopback = '127.0.0.1';
const ownershipErrorMessage = '无法确认 CDP 端口由目标桌面进程独占并仅监听本机。';

export function parseWindowsNetstatListeners(stdout, port) {
  const targetPort = Number(port);
  if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) return [];
  const suffix = `:${targetPort}`;
  const listeners = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const cols = rawLine.trim().split(/\s+/);
    if (cols.length < 5) continue;
    const [proto, localEndpoint, , state, pidText] = cols;
    if (proto.toUpperCase() !== 'TCP' || state.toUpperCase() !== 'LISTENING') continue;
    if (!localEndpoint.endsWith(suffix)) continue;
    const address = localEndpoint.slice(0, -suffix.length);
    if (!address) continue;
    const pid = Number(pidText);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    listeners.push({ address, port: targetPort, pid });
  }
  return listeners;
}

export function verifyWindowsNetstatListeners(stdout, port, expectedPid) {
  const listeners = parseWindowsNetstatListeners(stdout, port);
  const pid = Number(expectedPid);
  const ok = Number.isInteger(pid) && pid > 0 && listeners.length > 0 && listeners.every(item =>
    item.pid === pid && (item.address === '127.0.0.1' || item.address === '[::1]')
  );
  return { ok, listeners };
}

async function verifyWindowsCdpOwner(port, expectedPid, signal) {
  try {
    const { stdout } = await execute('netstat.exe', ['-ano'], {
      windowsHide: true,
      timeout: 6000,
      maxBuffer: 8 * 1024 * 1024,
      signal
    });
    const result = verifyWindowsNetstatListeners(stdout, port, expectedPid);
    if (result.ok) return { verified: true, conflict: false };
    if (result.listeners.length > 0) return { verified: false, conflict: true };
    return { verified: false, conflict: false };
  } catch (netstatError) {
    if (signal?.aborted) throw netstatError;
    const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$tcp = @(Get-NetTCPConnection -State Listen -LocalPort ${Number(port)} -ErrorAction SilentlyContinue); ` +
      `$tcp.Count -gt 0 -and @($tcp | Where-Object { $_.OwningProcess -ne ${Number(expectedPid)} ` +
      '-or $_.LocalAddress -notin @("127.0.0.1","::1") }).Count -eq 0'
    ], { windowsHide: true, timeout: 15000, signal });
    return { verified: stdout.trim() === 'True', conflict: false };
  }
}

export async function desktopCdpPort() {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, loopback, resolve);
  });
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return { port, endpoint: `http://${loopback}:${port}`, args: [
    '--remote-debugging-address=' + loopback, '--remote-debugging-port=' + port
  ] };
}

export async function verifyDesktopCdp(port, desktop, signal) {
  let lastVerifyError;
  for (let attempt = 0; attempt < 50 && desktop.exitCode == null; attempt++) {
    const endpoint = `http://${loopback}:${port}/json/version`;
    const version = await fetch(endpoint, { redirect: 'error', signal: AbortSignal.timeout(500) })
      .then(response => response.ok ? response.json() : undefined).catch(() => undefined);
    if (version?.['Protocol-Version'] && version.webSocketDebuggerUrl?.startsWith(`ws://${loopback}:${port}/`)) {
      if (process.platform === 'darwin') {
        const { stdout } = await execute('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], { signal });
        const listeners = stdout.trim().split(/\r?\n/).slice(1).filter(Boolean);
        if (!listeners.length || listeners.some(line => {
          const fields = line.trim().split(/\s+/);
          return Number(fields[1]) !== desktop.pid || !/127\.0\.0\.1|localhost|\[::1\]/.test(line);
        })) throw new Error(ownershipErrorMessage);
        return;
      }
      try {
        const check = await verifyWindowsCdpOwner(port, desktop.pid, signal);
        if (check.verified) return;
        if (check.conflict) throw new Error(ownershipErrorMessage);
        lastVerifyError = new Error(ownershipErrorMessage);
      } catch (error) {
        if (signal?.aborted || error.message === ownershipErrorMessage) throw error;
        lastVerifyError = error;
      }
    }
    await delay(200, undefined, { signal });
  }
  throw lastVerifyError || new Error('Codex 窗口未提供可用的本机 CDP 连接。');
}
