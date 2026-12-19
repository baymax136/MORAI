import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { desktopProcessRunning, runningAppProcess } from './desktop-process.mjs';
import { desktopCdpPort, verifyDesktopCdp } from '../scripts/cdp-port.mjs';

const failure = (message, status = 409) => Object.assign(new Error(message), { status });

export async function launchWithCdp({ desktopPath, desktopDir }, sourceEnv = process.env) {
  const debug = await desktopCdpPort();
  const env = { ...sourceEnv };
  for (const name of ['ELECTRON_RUN_AS_NODE', 'CODEX_APP_SERVER_WS_URL', 'MORAI_SHARED_APP_SERVER_URL',
    'MORAI_SHARED_APP_SERVER_TOKEN', 'MORAI_CDP_ENDPOINT', 'MORAI_ANTIGRAVITY_CDP_ENDPOINT']) delete env[name];
  const desktop = spawn(desktopPath, debug.args, { cwd: desktopDir, env, detached: true, windowsHide: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    desktop.once('spawn', resolve);
    desktop.once('error', reject);
  });
  desktop.unref();
  await verifyDesktopCdp(debug.port, desktop);
  return { endpoint: debug.endpoint, port: debug.port, pid: desktop.pid };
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
  async function check(id) {
    const client = target(id);
    const installation = client.install();
    if (!installation) throw failure('未找到 ' + client.label + ' 安装程序。');
    const proc = await probe(installation);
    if (proc.multiple) throw failure('检测到多个桌面主进程，请先在电脑上确认目标应用。');
    const action = proc.ready ? 'connect' : proc.pid ? 'restart' : 'start';
    if (action === 'restart') {
      if (!client.close || !client.tasks) throw failure('请先保存工作并从托盘或应用菜单退出 ' + client.label + '（无需退出登录），再回来点「重新检查」和「启动并连接」。');
      let running;
      try { running = await client.tasks(); } catch { throw failure('无法核实运行中的任务，已取消重启。请在电脑端确认任务状态。'); }
      if (running) throw failure('检测到 ' + client.label + ' 仍有任务在运行，请等任务完成后再重启。');
    }
    return { installation, proc, action };
  }
  async function prepare(id, authorized) {
    allowed(authorized);
    if (jobs.get(id)?.state === 'working') return jobs.get(id);
    const { proc, installation, action } = await check(id);
    allowed(authorized);
    const token = randomUUID();
    for (const [key, value] of pending) if (value.until <= now() || pending.size >= 64) pending.delete(key);
    pending.set(token, { id, pid: proc.pid, port: proc.port, path: installation.desktopPath, action, until: now() + 90_000 });
    return { action, token };
  }
  async function perform(ticket, authorized) {
    const { id } = ticket;
    const client = target(id);
    const { installation, proc, action } = await check(id);
    if (installation.desktopPath !== ticket.path || proc.pid !== ticket.pid || proc.port !== ticket.port || action !== ticket.action) {
      throw failure('桌面状态已变化，请重新检查后再操作。');
    }
    allowed(authorized);
    let connection;
    if (action === 'connect') {
      await verify(proc.port, proc);
      connection = { port: proc.port, pid: proc.pid, endpoint: 'http://127.0.0.1:' + proc.port };
    } else {
      if (action === 'restart') {
        const current = await probe(installation);
        if (current.pid !== proc.pid || current.multiple || current.ready) throw failure('桌面进程已变化，已取消重启。');
        if (await client.tasks()) throw failure('检测到新的任务，已取消重启。');
        allowed(authorized);
        await client.close(proc.pid);
        if ((await probe(installation)).pid) throw failure('应用仍在运行，请检查是否有未保存的工作或退出提示。');
      }
      connection = await launch(installation);
    }
    allowed(authorized);
    await client.attach(connection);
  }
  function start(id, body, authorized) {
    allowed(authorized);
    target(id);
    const ticket = pending.get(body?.token);
    if (!ticket || ticket.id !== id || ticket.until <= now() || body.confirm !== true ||
      Object.keys(body).some(key => !['confirm', 'token'].includes(key))) throw failure('确认已过期，请重新检查桌面连接。');
    pending.delete(body.token);
    if (jobs.get(id)?.state === 'working') return jobs.get(id);
    const job = { job: randomUUID(), state: 'working' };
    jobs.set(id, job);
    void perform(ticket, authorized).then(() => { job.state = 'connected'; }, e => {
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
  return { prepare, start, progress };
}
