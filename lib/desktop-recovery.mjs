import { randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { desktopProcessRunning, runningAppProcess } from './desktop-process.mjs';
import { desktopCdpPort, verifyDesktopCdp } from '../scripts/cdp-port.mjs';

const failure = (message, status = 409) => Object.assign(new Error(message), { status });

export async function launchWithCdp({ desktopPath, desktopDir }, sourceEnv = process.env, useCdp = true) {
  const debug = useCdp ? await desktopCdpPort() : { args: [] };
  const env = { ...sourceEnv };
  for (const name of ['ELECTRON_RUN_AS_NODE', 'CODEX_APP_SERVER_WS_URL']) delete env[name];
  for (const key of Object.keys(env)) if (key.startsWith('MORAI_')) delete env[key];
  const desktop = spawn(desktopPath, debug.args, { cwd: desktopDir, env, detached: true, windowsHide: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    desktop.once('spawn', resolve);
    desktop.once('error', reject);
  });
  desktop.unref();
  if (useCdp) await verifyDesktopCdp(debug.port, desktop);
  else if (desktop.exitCode !== null) throw failure('桌面程序启动失败。');
  return { endpoint: debug.endpoint, port: debug.port, pid: desktop.pid };
}

// A watchdog kill still requires an unresponsive window. The separate
// owner-confirmed force restart can also terminate a responsive Codex.
export async function closeInstalledDesktop(proc, hung = false, force = false) {
  if (!Number.isSafeInteger(proc.pid) || proc.pid <= 0 || proc.multiple) throw failure('无法确认主进程。');
  if (process.platform === 'win32') {
    if (!/^\d+$/.test(proc.started)) throw failure('无法确认进程启动时间。');
    await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`
      $ErrorActionPreference = 'Stop'
      $app = Get-Process -Id ${proc.pid}
      # Win32_Process.CreationDate truncates to microseconds.
      if ([Math]::Abs($app.StartTime.ToFileTimeUtc() - [long]'${proc.started}') -ge 10) { throw 'changed' }
      if (${hung || force ? '$true' : '$false'}) {
        if (${hung ? '$true' : '$false'} -and $app.Responding) { throw 'recovered' }
        $app.Kill()
      } else { $null = $app.CloseMainWindow() }
      if (!$app.WaitForExit(9000)) { throw 'waiting' }
    `], { windowsHide: true, timeout: 18000 }).catch(() => {
      throw failure('进程已变化或应用尚未退出，请检查未保存的工作及托盘中的应用。');
    });
    return;
  }
  process.kill(proc.pid, hung || force ? 'SIGKILL' : 'SIGTERM');
  for (let i = 0; i < 40; i++) {
    await delay(200);
    try { process.kill(proc.pid, 0); } catch { return; }
  }
  throw failure('应用尚未退出，请检查未保存的工作。');
}

async function inspect(installation) {
  const { desktopPath, desktopName } = installation;
  const proc = await runningAppProcess(desktopPath, [desktopName]);
  if (proc?.multiple) throw failure('检测到多个桌面主进程，请先在电脑上确认目标应用。');
  if (!proc && await desktopProcessRunning(desktopName)) throw failure('当前运行的应用与安装位置不一致，请在电脑上确认。');
  if (!proc?.port || proc.port > 65535) return proc || {};
  const ready = await fetch('http://127.0.0.1:' + proc.port + '/json/version', {
    redirect: 'error', signal: AbortSignal.timeout(1500)
  }).then(r => r.ok && r.json()).then(data => Boolean(data?.webSocketDebuggerUrl)).catch(() => false);
  return { ...proc, ready };
}

// The browser can confirm only a short-lived action against a server-selected, fixed installation.
export function createDesktopRecovery(targets, { probe = inspect, launch = launchWithCdp, verify = verifyDesktopCdp, now = Date.now } = {}) {
  const pending = new Map();
  const jobs = new Map();
  const allowed = authorized => {
    if (!authorized()) throw failure('请先解锁配置中心，再管理桌面连接。', 403);
  };
  function target(id) {
    if (!Object.hasOwn(targets, id)) throw failure('此客户端不支持远程接入。', 404);
    return targets[id];
  }
  async function checkTasks(client, proc, intent) {
    let running;
    try { running = await client.tasks(proc, intent); }
    catch { throw failure('无法核实运行中的任务，已取消重启。请在电脑端确认任务状态。'); }
    if (running) throw failure(typeof running === 'string' ? running : '检测到 ' + client.label + ' 仍有任务在运行，请等任务完成后再重启。');
  }
  async function check(id, intent, preparing = false) {
    const client = target(id);
    if (client.nativeOnly && (!intent || intent === 'cdp')) throw failure('此客户端仅支持普通模式。');
    const installation = client.install();
    if (!installation) throw failure('未找到 ' + client.label + ' 安装程序。');
    const proc = await probe(installation);
    if (proc.multiple) throw failure('检测到多个桌面主进程，请先在电脑上确认目标应用。');
    const force = intent === 'force-restart-all';
    if (force && (id !== 'codex' || !client.restartWindows || !proc.pid)) throw failure('请刷新并确认正在运行的 Codex 主进程。');
    if (intent === 'restart-all' && (id !== 'codex' || !client.restartWindows || !proc.pid || !proc.ready || !proc.port)) {
      throw failure('请先将 Codex 接入 CDP，再关闭全部窗口并重启。');
    }
    const action = proc.ready && !intent ? 'connect' : proc.pid ? 'restart' : 'start';
    if (intent === 'start' && proc.pid || intent === 'restart' && !proc.pid) throw failure('应用状态已变化，请刷新。');
    if (action === 'restart') {
      if (!client.close || !client.tasks) throw failure('请先保存工作并从托盘或应用菜单退出 ' + client.label + '（无需退出登录），再回来点「重新检查」和「启动并连接」。');
      // When preparing a full restart, report the specific blocked windows
      // before checking for additional tasks without an open window.
      if (!force && (!preparing || intent !== 'restart-all')) await checkTasks(client, proc, intent);
    }
    return { installation, proc, action };
  }
  async function prepare(id, authorized, intent, expected) {
    allowed(authorized);
    if (intent && !['start', 'restart', 'restart-all', 'force-restart-all', 'cdp', 'hung'].includes(intent)) throw failure('无效的进程操作。');
    if (jobs.get(id)?.state === 'working') return jobs.get(id);
    const { proc, installation, action } = await check(id, intent, true);
    if (intent === 'hung' && (!expected || !proc.pid || proc.pid !== expected.pid || proc.started !== expected.started))
      throw failure('进程已经变化。');
    const force = intent === 'force-restart-all';
    const cdp = !target(id).nativeOnly && (!intent || intent === 'cdp' || force || Boolean(proc.port));
    let keys, modes;
    if (intent === 'restart-all') {
      await verify(proc.port, proc, AbortSignal.timeout(5000));
      const client = target(id);
      keys = await client.restartWindows({ port: proc.port, authorized, onPlan: counts => { modes = counts; } });
      await checkTasks(client, proc, intent);
      if (!keys?.length) throw failure('未找到可以重启的 Codex 窗口。');
    }
    allowed(authorized);
    const token = randomUUID();
    for (const [key, value] of pending) if (value.until <= now() || pending.size >= 64) pending.delete(key);
    pending.set(token, { id, pid: proc.pid, port: proc.port, started: proc.started, path: installation.desktopPath,
      intent, cdp, action, keys, modes, until: now() + 90_000 });
    return { action, token, ...(intent && { cdp }), ...(force && { forceRestartAll: true }), ...(keys && { windowCount: keys.length, modes }) };
  }
  async function perform(ticket, authorized, job) {
    const { id } = ticket;
    const force = ticket.intent === 'force-restart-all';
    const client = target(id);
    const { installation, proc, action } = await check(id, ticket.intent);
    if (installation.desktopPath !== ticket.path || proc.pid !== ticket.pid || proc.port !== ticket.port ||
        proc.started !== ticket.started || action !== ticket.action) {
      throw failure('桌面状态已变化，请重新检查后再操作。');
    }
    allowed(authorized);
    let connection;
    if (action === 'connect') {
      await verify(proc.port, proc);
      connection = { port: proc.port, pid: proc.pid, endpoint: 'http://127.0.0.1:' + proc.port };
    } else {
      if (action === 'restart') {
        if (ticket.keys) {
          await verify(proc.port, proc, AbortSignal.timeout(5000));
          job.phase = 'closing';
          await client.restartWindows({ port: proc.port, authorized, keys: ticket.keys, modes: ticket.modes });
        }
        const current = await probe(installation);
        if (current.pid !== proc.pid || current.multiple || current.started !== proc.started || current.port !== proc.port ||
            current.ready && (!ticket.intent || ticket.intent === 'hung' && process.platform !== 'win32')) throw failure('桌面进程已变化，已取消重启。');
        if (!force && await client.tasks(current, ticket.intent)) throw failure('检测到新的任务，已取消重启。');
        if (ticket.keys) {
          if (!current.ready) throw failure('Codex 连接已断开，已取消重启。');
          const remaining = await client.restartWindows({ port: proc.port, authorized });
          if (remaining.length !== 1 || !ticket.keys.includes(remaining[0])) throw failure('Codex 窗口已变化，已取消重启。');
        }
        allowed(authorized);
        if (ticket.keys || force) job.phase = 'quitting';
        await client.close(proc.pid, current, ticket.intent === 'hung', force);
        if ((await probe(installation)).pid) throw failure('应用仍在运行，请检查是否有未保存的工作或退出提示。');
      }
      if (ticket.keys || force) job.phase = 'launching';
      connection = await launch(installation, process.env, ticket.cdp);
      if ((ticket.keys || force) && (!connection.pid || connection.pid === proc.pid))
        throw failure('未能核实 Codex 新进程，请检查窗口列表。');
    }
    allowed(authorized);
    if (ticket.cdp) await client.attach(connection);
    else if (!(await probe(installation)).pid) throw failure('尚未检测到桌面进程，请稍后刷新。');
    if (ticket.keys) {
      job.phase = 'checking';
      await client.restartWindows({ port: connection.port, authorized, startup: true, modes: ticket.modes });
    }
  }
  function start(id, body, authorized, { forceRestartAll = false } = {}) {
    allowed(authorized);
    target(id);
    const ticket = pending.get(body?.token);
    if (!ticket || ticket.id !== id || ticket.until <= now() || body.confirm !== true ||
      Object.keys(body).some(key => !['confirm', 'token', 'includeChatgpt'].includes(key))) throw failure('确认已过期，请重新检查桌面连接。');
    if ((ticket.intent === 'force-restart-all') !== forceRestartAll) throw failure('请单独确认强制重启全部 Codex 窗口。');
    const mixed = ticket.modes?.work || ticket.modes?.instant;
    if (mixed ? body.includeChatgpt !== true : 'includeChatgpt' in body) {
      throw failure('请刷新页面并确认同时关闭 Work 和 Instant 窗口。');
    }
    pending.delete(body.token);
    if (jobs.get(id)?.state === 'working') return jobs.get(id);
    const job = { job: randomUUID(), state: 'working' };
    jobs.set(id, job);
    void perform(ticket, authorized, job).then(() => { job.state = 'connected'; }, e => {
      job.state = 'failed';
      job.error = e.status && e.status < 500 ? e.message : '桌面连接失败，请检查应用能否正常启动及是否有退出提示。';
      console.warn(target(id).label + ' 接入失败', e.message);
    });
    return job;
  }
  function progress(id, key, authorized) {
    allowed(authorized);
    const job = jobs.get(id);
    if (!job || job.job !== key) throw failure('操作已结束，请重新检查桌面连接。');
    return job;
  }
  return { prepare, start, progress, latest: id => jobs.get(id) };
}
