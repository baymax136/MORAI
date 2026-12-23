import { execFile, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { codexInstall } from '../lib/platform.mjs';
import { enabledEngines } from '../lib/engine-selection.mjs';
import { desktopExecutable, desktopProcessRunning } from '../lib/desktop-process.mjs';
import { startSharedRuntime } from '../lib/shared-runtime.mjs';
import { localServerArgs, portInUse } from './start-local.mjs';
import { desktopCdpPort, verifyDesktopCdp } from './cdp-port.mjs';

const execute = promisify(execFile);
const workspace = fileURLToPath(new URL('../', import.meta.url));

async function main() {
  if (!enabledEngines().includes('codex')) throw new Error('共享模式需要先在「选择引擎」中允许 Codex。');
  if (!['win32', 'darwin'].includes(process.platform)) throw new Error('共享模式启动器目前适用于 Windows 和 macOS。');
  if (process.platform === 'win32') {
    const { stdout: elevation } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
      '$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())',
      '$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'
    ].join('; ')], { windowsHide: true, timeout: 6000 });
    if (elevation.trim() === 'True') {
      throw new Error('请用普通权限启动 MORAI 共享模式。管理员启动会导致桌面 Codex 重新以普通权限启动，丢失共享连接。');
    }
  }
  const install = codexInstall(process.env.MORAI_CODEX_ARCHIVE);
  const { desktopDir, desktopName, desktopPath } = desktopExecutable(install.archive);
  if (await desktopProcessRunning(desktopName)) throw new Error('请等当前桌面任务结束并退出 Codex，再启动共享模式。');

  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  const binary = process.env.MORAI_CODEX_BIN ? resolve(process.env.MORAI_CODEX_BIN) : install.binary;
  const args = [...await localServerArgs(), '--console-pair-link'];
  if (await portInUse('127.0.0.1', Number(args[args.indexOf('--port') + 1]))) {
    throw new Error('MORAI 网页端口已占用。请先关闭正在运行的 MORAI 服务窗口。');
  }
  const debug = await desktopCdpPort();
  const runtime = await startSharedRuntime(binary, home);
  const stopping = new AbortController();
  const stop = () => stopping.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  void runtime.exited.then(stop);

  let controlEndpoint;
  function launchMORAI() {
    const child = spawn(process.execPath, args, {
      cwd: workspace, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        ...process.env, CODEX_HOME: home, MORAI_CODEX_ARCHIVE_HINT: install.archive,
        ...(process.env.MORAI_CODEX_BIN && { MORAI_CODEX_BIN: binary }),
        MORAI_SHARED_APP_SERVER_URL: runtime.endpoint.url, MORAI_SHARED_APP_SERVER_TOKEN: runtime.endpoint.token,
        MORAI_CDP_ENDPOINT: '', MORAI_DESKTOP_CONTROL_ENDPOINT: controlEndpoint ?? ''
      }
    });
    const ready = Promise.withResolvers();
    const exited = new Promise(resolve => child.once('close', resolve));
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      console.log(line);
      if (line.startsWith('管理页面 ')) ready.resolve();
    });
    child.once('error', ready.reject);
    void exited.then(() => ready.reject(new Error('MORAI 网页服务启动失败。如果已有其他 MORAI 服务窗口在运行，请先关闭。')));
    const terminate = () => child.kill('SIGTERM');
    stopping.signal.addEventListener('abort', terminate, { once: true });
    void exited.then(() => stopping.signal.removeEventListener('abort', terminate));
    return { ready: ready.promise, exited, terminate };
  }

  let site;
  try {
    const env = { ...process.env, CODEX_HOME: home, CODEX_APP_SERVER_WS_URL: runtime.desktopUrl };
    delete env.CODEX_APP_SERVER_FORCE_CLI;
    const desktop = spawn(desktopPath, debug.args, {
      cwd: desktopDir, env, detached: true, windowsHide: true, stdio: 'ignore'
    });
    await new Promise((resolve, reject) => {
      desktop.once('spawn', resolve);
      desktop.once('error', reject);
    });
    desktop.unref();
    try {
      await verifyDesktopCdp(debug.port, desktop, stopping.signal);
      controlEndpoint = debug.endpoint;
    } catch (error) {
      if (stopping.signal.aborted) throw error;
      console.warn('远程画面暂不可用。' + error.message);
    }
    site = launchMORAI();
    await site.ready;
    console.log('等待 Codex 桌面连接共享 App Server。');
    const connected = await Promise.race([
      runtime.desktopConnected.then(() => true), delay(15000, false, { signal: stopping.signal, ref: false })
    ]);
    if (connected) console.log('桌面 Codex 和 MORAI 已接入同一个本机 App Server。');
    else {
      console.warn('桌面 Codex 尚未接入共享 App Server。桌面占用的会话只能查看历史，请检查桌面是否由本启动器打开。');
      void runtime.desktopConnected.then(() => console.log('桌面 Codex 已接入共享 App Server。'));
    }
    while (!stopping.signal.aborted) {
      await site.exited;
      if (stopping.signal.aborted) break;
      await delay(2000, undefined, { signal: stopping.signal });
      console.log('正在重新启动 MORAI 网页服务，共享 App Server 继续运行。');
      site = launchMORAI();
      await site.ready.catch(error => console.error(error.message));
    }
  } finally {
    site?.terminate();
    stop();
    await runtime.close();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

try { await main(); }
catch (error) {
  if (error.name !== 'AbortError') {
    console.error(error.message);
    process.exitCode = 1;
  }
}
