import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { writeConfig } from './bridge-config.mjs';
import { runningAppProcessesBatch } from './desktop-process.mjs';
import { verifyDesktopCdp } from '../scripts/cdp-port.mjs';

const failure = message => Object.assign(Error(message), { status: 409 });
async function cdpAvailable(proc) {
  const port = proc?.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  return verifyDesktopCdp(port, proc, AbortSignal.timeout(3000)).then(() => true, () => false);
}

// No PID, executable, argument or debugger address is accepted from the network.
export function createProcessManager({ targets, recovery, config, supervised, windows,
  probe = runningAppProcessesBatch, now = Date.now, platform = process.platform }) {
  const supported = supervised && platform === 'win32';
  const watched = new Set(), samples = new Map(), attempts = new Map(), issues = new Map();
  try {
    const { enabled } = JSON.parse(readFileSync(config, 'utf8'));
    if (Array.isArray(enabled)) for (const id of enabled) if (typeof id === 'string') watched.add(id);
  } catch (e) { if (e.code !== 'ENOENT') console.warn('守护设置不可用，客户端自动重启已暂停。'); }
  let stopped = false, pending;
  const enabled = id => !stopped && supported && watched.has(id) && Object.hasOwn(targets, id);
  function watch(id, on) {
    if (!supported || !Object.hasOwn(targets, id) || typeof on !== 'boolean') throw failure('当前无法设置此应用的守护模式。');
    const next = new Set(watched);
    if (on) next.add(id); else next.delete(id);
    writeConfig(config, { enabled: [...next] });
    if (on) watched.add(id); else watched.delete(id);
    samples.delete(id);
    issues.delete(id);
    return { ok: true };
  }
  async function scan() {
    const apps = [];
    for (const [key, client] of Object.entries(targets)) {
      try {
        const app = client.install();
        if (app?.desktopPath) apps.push({ ...app, key, processNames: [app.desktopName || basename(app.desktopPath)] });
      } catch { /* A missing installation must never be launched by the watcher. */ }
    }
    return probe(apps, { health: true });
  }
  function snapshot() {
    return pending ??= scan().catch(() => { throw failure('无法读取客户端进程，请稍后刷新。'); })
      .finally(() => { pending = undefined; });
  }
  async function view() {
    const procs = await snapshot();
    // A web service started with an existing CDP endpoint can manage its
    // windows even if the desktop launcher/recovery service is not installed.
    const ids = new Set(Object.keys(procs));
    if (windows) ids.add('codex');
    const apps = await Promise.all([...ids].map(async id => {
      const proc = procs[id], target = targets[id] ?? { label: 'Codex' };
      const verified = !target.nativeOnly && !proc?.multiple && await cdpAvailable(proc);
      const state = id === 'codex' && windows && !proc?.multiple && (verified || !proc?.pid)
        ? await windows(proc).catch(() => null) : null;
      const windowsOnly = !Object.hasOwn(procs, id) || Boolean(state && !proc?.pid);
      const cdp = verified || Boolean(state);
      const job = recovery.latest(id);
      return { id, label: target.label, nativeOnly: !!target.nativeOnly, pid: proc?.pid || state?.pid, multiple: !!proc?.multiple,
        cdp, windowsOnly, cdpEnabled: !!proc?.port, restartAll: verified && !!target.restartWindows, watching: enabled(id), issue: issues.get(id),
        forceRestartAll: id === 'codex' && !!target.restartWindows && !!proc?.pid && !proc.multiple,
        job: job?.job, phase: job?.phase, state: job?.state, error: job?.error, hung: !!proc?.windows?.some(w => w.hung),
        cdpPort: state?.cdpPort, clients: state?.clients, unbound: state?.unbound,
        windows: state?.windows ?? proc?.windows?.map(({ focused, minimized, hung }) =>
          ({ focused, minimized, hung })) };
    }));
    return { supervised, supported, webPid: process.pid, ...(supervised && {
      desktopPid: Number(process.env.MORAI_DESKTOP_PID), guardPid: process.ppid
    }), apps };
  }
  async function check(id, proc) {
    if (!enabled(id) || !proc?.pid || !proc.started || proc.multiple || !proc.windows?.some(w => w.hung)) {
      samples.delete(id);
      if (recovery.latest(id)?.state !== 'failed') issues.delete(id);
      return;
    }
    const time = now(), prev = samples.get(id);
    if (!prev || prev.pid !== proc.pid || prev.started !== proc.started || time - prev.last > 35000) {
      samples.set(id, { pid: proc.pid, started: proc.started, since: time, last: time });
      return;
    }
    prev.last = time;
    if (time - prev.since < 60000 || (attempts.get(id) ?? 0) > time || recovery.latest(id)?.state === 'working') return;
    samples.delete(id);
    attempts.set(id, time + 300000);
    const authorized = () => enabled(id);
    try {
      const ticket = await recovery.prepare(id, authorized, 'hung', proc);
      if (ticket.token) recovery.start(id, { token: ticket.token, confirm: true }, authorized);
    } catch (error) {
      issues.set(id, error.status === 409 ? error.message : '未能安全重启，将稍后重试。');
    }
  }
  let checking = false;
  async function tick() {
    if (checking || ![...watched].some(enabled)) return;
    checking = true;
    try {
      const procs = await snapshot();
      for (const id of watched) await check(id, procs[id]);
    } catch { samples.clear(); }
    finally { checking = false; }
  }
  return { view, watch, tick, stop() { stopped = true; } };
}
