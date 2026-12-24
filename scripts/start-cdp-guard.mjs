import { execFile, spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createSourceUpdateDetector } from '../lib/source-update.mjs';
import { prepareCdp } from './start-cdp.mjs';

const execute = promisify(execFile);
const workspace = fileURLToPath(new URL('../', import.meta.url));
// Packaged snapshots are switched by the desktop updater after its idle check.
const watchSource = process.env.MORAI_WATCH_SOURCE !== '0';
let web;
let watcher;
let retryTimer;
let stableTimer;
let updateTimer;
let retryDelay = 1000;
let updating = false;
let closing = false;
let dependencyUpdate = false;
let serverArgs;
let serverEnv;

function launch() {
  if (web || updating || closing) return;
  const child = spawn(process.execPath, serverArgs, {
    cwd: workspace, env: serverEnv, stdio: 'inherit', windowsHide: true,
    detached: process.platform !== 'win32'
  });
  web = child;
  console.log(`MORAI 服务已启动（PID ${child.pid}），已启用进程守护${watchSource ? '和源码更新监听' : ''}。`);
  stableTimer = setTimeout(() => { retryDelay = 1000; }, 30_000);
  child.once('error', error => console.error(`MORAI 服务启动失败：${error.message}`));
  child.once('exit', (code, signal) => {
    if (web !== child) return;
    web = undefined;
    clearTimeout(stableTimer);
    if (updating || closing) return;
    const reason = signal ? `信号 ${signal}` : `退出码 ${code}`;
    console.warn(`MORAI 服务已停止（${reason}），将在 ${retryDelay / 1000} 秒后自动拉起。`);
    retryTimer = setTimeout(launch, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30_000);
  });
}

async function stopWeb() {
  const child = web;
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 10_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      if (process.platform === 'win32') {
        execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
      } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch {}
      }
    });
  }
  if (web === child) web = undefined;
}

async function applyUpdate() {
  if (updating || closing) return;
  updating = true;
  clearTimeout(retryTimer);
  try {
    if (dependencyUpdate) {
      console.log('检测到依赖清单更新，正在执行 npm ci。');
      const [command, args] = process.platform === 'win32' ?
        [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm ci --no-audit --no-fund']] :
        ['npm', ['ci', '--no-audit', '--no-fund']];
      const { stdout, stderr } = await execute(command, args, {
        cwd: workspace, windowsHide: true, maxBuffer: 4 * 1024 * 1024
      });
      if (stdout.trim()) console.log(stdout.trim());
      if (stderr.trim()) console.warn(stderr.trim());
    }
    console.log('检测到运行文件更新，正在重启 MORAI。');
    await stopWeb();
    process.exit(42);
  } catch (error) {
    updating = false;
    dependencyUpdate = false;
    console.error(`自动更新失败，保留当前服务：${error.message}`);
    if (!web) retryTimer = setTimeout(launch, retryDelay);
  }
}

function scheduleUpdate(kind) {
  if (!kind || closing) return;
  dependencyUpdate ||= kind === 'dependencies';
  clearTimeout(updateTimer);
  updateTimer = setTimeout(() => void applyUpdate(), 1000);
}

async function shutdown() {
  if (closing) return;
  closing = true;
  clearTimeout(retryTimer);
  clearTimeout(stableTimer);
  clearTimeout(updateTimer);
  watcher?.close();
  await stopWeb();
  process.exit(0);
}

async function main() {
  const { args, env } = await prepareCdp();
  serverArgs = args;
  serverEnv = env;
  if (watchSource) {
    const detect = createSourceUpdateDetector(workspace);
    watcher = watch(workspace, { recursive: true }, (_event, file) => {
      if (file) scheduleUpdate(detect(file));
    });
  }
  launch();
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

try { await main(); }
catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
