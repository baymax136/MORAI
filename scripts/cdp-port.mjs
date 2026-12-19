import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const loopback = '127.0.0.1';
const ownershipErrorMessage = '无法确认 CDP 端口由目标桌面进程独占并仅监听本机。';

function validTarget(port, pid) {
  return Number.isInteger(port) && port > 0 && port <= 65535 && Number.isSafeInteger(pid) && pid > 0;
}

// A Codex helper can inherit the already-bound descriptor from its parent.
// Only count that reference once when lsof identifies the *same* socket.
function inheritedMacListener(row, owner) {
  return ['ChatGPT', 'Codex'].includes(owner.c) && row.c === 'SkyComputerUseService' &&
    row.R === String(owner.pid) && row.u && row.u === owner.u && row.g && row.g === owner.g &&
    row.d && !/^0x0+$/.test(row.d) && row.d === owner.d &&
    row.fd === owner.fd && row.address === owner.address;
}

// Query all listeners as structured fields. Filtering by PID would hide conflicts.
export function verifyMacLsofListeners(stdout, port, expectedPid) {
  const listeners = [];
  const records = [];
  const fail = reason => ({ ok: false, reason, listeners });
  if (!validTarget(port, expectedPid)) return fail('invalid');
  const suffix = ':' + port;
  let proc, file, needsFile = false;
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    if (!line) continue;
    if (/^p[1-9]\d*$/.test(line) && !file && !needsFile) {
      proc = { pid: Number(line.slice(1)) };
      if (!Number.isSafeInteger(proc.pid)) return fail('incomplete');
      needsFile = true;
    } else if (needsFile && /^(?:[Rgu]\d+|c.+)$/.test(line) && !Object.hasOwn(proc, line[0])) {
      proc[line[0]] = line.slice(1);
    } else if (/^f\d+[ruw]?$/.test(line) && proc && !file) {
      needsFile = false;
      file = { fd: line.slice(1) };
    } else if (file && !file.d && /^d0x[0-9a-f]+$/i.test(line)) {
      file.d = line.slice(1).toLowerCase();
    } else if (line.startsWith('n') && file) {
      const endpoint = line.slice(1).replace(/ \(LISTEN\)$/, '');
      if (!endpoint.endsWith(suffix) || endpoint.includes('->')) return fail('incomplete');
      const address = endpoint.slice(0, -suffix.length);
      if (!address) return fail('incomplete');
      listeners.push({ pid: proc.pid, address, port });
      records.push({ ...proc, ...file, address });
      file = undefined;
    } else if (line !== 'TST=LISTEN' || needsFile || file || !listeners.length) {
      return fail('incomplete');
    }
  }
  if (file || needsFile) return fail('incomplete');
  if (!listeners.length) return fail('missing');
  if (listeners.some(item => !['127.0.0.1', '[::1]', '::1'].includes(item.address))) return fail('address');
  const owners = records.filter(item => item.pid === expectedPid);
  if (records.some(item => item.pid !== expectedPid && !owners.some(owner => inheritedMacListener(item, owner)))) return fail('owner');
  // The actual HTTP and WebSocket endpoints use 127.0.0.1. An IPv6-only
  // snapshot cannot establish who answered the IPv4 request.
  if (!listeners.some(item => item.address === loopback)) return fail('missing');
  return { ok: true, listeners };
}

function macOwnerError(port, expectedPid, result) {
  const owners = [...new Set(result.listeners?.map(row => row.pid))].slice(0, 5).join('、');
  const reasons = {
    owner: '监听进程 PID 为 ' + owners + '，与目标进程 PID ' + expectedPid + ' 不一致。请检查是否打开了多个客户端实例。',
    address: '存在非本机或未识别的监听地址。请保存工作，正常退出客户端后通过 MORAI 启动并连接。',
    missing: '暂时查不到对应的本机监听记录，请稍后重新检查。',
    incomplete: 'macOS 返回的监听记录不完整，请重新检查。',
    unavailable: '无法运行 macOS 的 lsof 检查，请确认当前用户可执行 /usr/sbin/lsof。',
    timeout: 'macOS 查询监听进程超时，请稍后重新检查。',
    invalid: '进程或端口无效，请重新检测桌面客户端。'
  };
  // Only send a controlled diagnostic to the paired client, never process
  // command lines, full lsof output or the debugger URL.
  return Object.assign(new Error('无法确认 CDP 端口 ' + port + ' 的归属。' + reasons[result.reason]),
    { status: 409, code: result.reason === 'owner' ? 'CDP_OWNER_MISMATCH' : 'CDP_OWNER_' + result.reason.toUpperCase() });
}

export async function verifyMacCdpOwner(port, expectedPid, signal, run = execute) {
  if (!validTarget(port, expectedPid)) throw macOwnerError(port, expectedPid, { reason: 'invalid' });
  const args = ['-nP', '-a', '-iTCP:' + port, '-sTCP:LISTEN', '-FpRgucfdn'];
  for (let attempt = 0; attempt < 3; attempt++) {
    signal?.throwIfAborted();
    let check;
    try {
      const { stdout } = await run('/usr/sbin/lsof', args, { signal, timeout: 1800, maxBuffer: 256 * 1024 });
      check = verifyMacLsofListeners(stdout, port, expectedPid);
    } catch (error) {
      signal?.throwIfAborted();
      check = { reason: error.killed ? 'timeout' : error.code === 1 && !error.stdout?.trim() ? 'missing' : 'unavailable' };
    }
    signal?.throwIfAborted();
    if (check.ok) return;
    if (attempt === 2 || !['missing', 'incomplete'].includes(check.reason)) throw macOwnerError(port, expectedPid, check);
    await delay(150 * (attempt + 1), undefined, { signal });
  }
}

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
  if (!validTarget(port, desktop?.pid)) throw new Error(ownershipErrorMessage);
  let lastVerifyError;
  for (let attempt = 0; attempt < 50 && desktop.exitCode == null; attempt++) {
    signal?.throwIfAborted();
    const endpoint = `http://${loopback}:${port}/json/version`;
    const version = await fetch(endpoint, { redirect: 'error', signal: AbortSignal.timeout(500) })
      .then(response => response.ok ? response.json() : undefined).catch(() => undefined);
    if (version?.['Protocol-Version'] && version.webSocketDebuggerUrl?.startsWith(`ws://${loopback}:${port}/`)) {
      if (process.platform === 'darwin') {
        return verifyMacCdpOwner(port, desktop.pid, signal);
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
