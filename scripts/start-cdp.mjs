import { execFile, spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { launchWithCdp } from '../lib/desktop-recovery.mjs';
import { enabledEngines } from '../lib/engine-selection.mjs';
import { detectCodexInstall } from '../lib/platform.mjs';
import { desktopExecutable, desktopProcessRunning, runningAppProcess, runningDesktop } from '../lib/desktop-process.mjs';
import { detectAntigravityInstall } from '../lib/providers/antigravity/platform.mjs';
import { localServerArgs, portInUse } from './start-local.mjs';
import { desktopCdpPort, verifyDesktopCdp } from './cdp-port.mjs';

const execute = promisify(execFile);
const loopback = '127.0.0.1';
const launchOptions = { windowsHide: true, timeout: 15000 };

export async function prepareCdp() {
  if (!['win32', 'darwin'].includes(process.platform)) throw new Error('桌面 CDP 启动器目前适用于 Windows 和 macOS。');
  if (process.platform === 'win32') {
    const { stdout: elevation } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'
    ], launchOptions);
    if (elevation.trim() === 'True') throw new Error('请用普通权限启动 MORAI CDP 模式。');
  }

  const engines = enabledEngines(process.env);
  // Package and network discovery are independent and can both be slow on Windows.
  const codexLookup = engines.includes('codex') ?
    detectCodexInstall(process.env.MORAI_CODEX_ARCHIVE).catch(() => undefined) : undefined;
  const args = [...await localServerArgs(), '--console-pair-link'];
  if (await portInUse(loopback, Number(args[args.indexOf('--port') + 1]))) {
    throw new Error('MORAI 网页端口已占用，请先关闭正在运行的 MORAI 窗口。');
  }

  const env = { ...process.env };
  delete env.CODEX_APP_SERVER_WS_URL;
  delete env.MORAI_SHARED_APP_SERVER_URL;
  delete env.MORAI_SHARED_APP_SERVER_TOKEN;

  let antigravityEndpoint = engines.includes('antigravity') && env.MORAI_ANTIGRAVITY_CDP_ENDPOINT || '';
  const antigravityInstall = engines.includes('antigravity') && detectAntigravityInstall();
  if (!antigravityEndpoint && antigravityInstall) {
    const runningAgy = await runningAppProcess(antigravityInstall.desktopPath, ['Antigravity.exe']).catch(() => undefined);
    if (runningAgy && runningAgy.port >= 1 && runningAgy.port <= 65535) {
      try {
        await verifyDesktopCdp(runningAgy.port, runningAgy);
        antigravityEndpoint = `http://${loopback}:${runningAgy.port}`;
        console.log(`已接入正在运行的桌面 Antigravity（PID ${runningAgy.pid}，CDP 端口 ${runningAgy.port}）。`);
      } catch {}
    } else if (!runningAgy && env.MORAI_ANTIGRAVITY_CDP === '1') {
      const debugAgy = await desktopCdpPort();
      const agyProc = spawn(antigravityInstall.desktopPath, debugAgy.args, {
        cwd: antigravityInstall.desktopDir, env, detached: true, windowsHide: true, stdio: 'ignore'
      });
      await new Promise((resolve, reject) => {
        agyProc.once('spawn', resolve);
        agyProc.once('error', reject);
      });
      agyProc.unref();
      await verifyDesktopCdp(debugAgy.port, agyProc);
      antigravityEndpoint = debugAgy.endpoint;
      console.log('桌面 Antigravity 已开启本机 CDP。');
    }
  }

  let endpoint = '';
  const codexInfo = await codexLookup;
  if (codexLookup && !codexInfo) {
    console.warn('未检测到 Codex 桌面端，可在「选择引擎」中更改接入设置。');
  }

  if (codexInfo) {
    const { desktopDir, desktopName, desktopPath } = desktopExecutable(codexInfo.archive);
    const existing = await runningDesktop(desktopPath);
    if (existing?.multiple) throw new Error('检测到多个 Codex 桌面主进程，无法确定要接入哪个窗口。');
    if (existing) {
      if (existing.port < 1 || existing.port > 65535) {
        console.warn('当前 Codex 未开启 CDP。已保留网页和 APP 连接，可在「桌面端接入」中重启到 CDP 模式。');
      } else {
        try {
          await verifyDesktopCdp(existing.port, existing, AbortSignal.timeout(5000));
          endpoint = `http://${loopback}:${existing.port}`;
          console.log(`已接入正在运行的桌面 Codex（PID ${existing.pid}，CDP 端口 ${existing.port}）。`);
        } catch (error) {
          console.warn(error.code?.startsWith('CDP_OWNER_') ? 'Codex 接入失败，' + error.message :
            '当前 Codex 的本机 CDP 无法接入，可在「桌面端接入」中重新检查。');
        }
      }
    } else {
      if (await desktopProcessRunning(desktopName)) {
        throw new Error('无法确认正在运行的 Codex 安装位置。请等桌面任务结束，退出 Codex 后再启动。');
      }
      ({ endpoint } = await launchWithCdp({ desktopPath, desktopDir }, env));
      console.log('桌面 Codex 已开启本机 CDP。');
    }
  }

  return {
    args,
    env: {
      ...env,
      MORAI_CDP_RECOVERY: '1',
      MORAI_CODEX_RECOVERY: codexInfo ? '1' : '',
      // Reuse the verified installation. Querying Get-AppxPackage again in
      // the web process would block all subscriptions on its first read.
      ...(codexInfo && { MORAI_CODEX_ARCHIVE_HINT: codexInfo.archive }),
      MORAI_CDP_ENDPOINT: endpoint,
      MORAI_DESKTOP_CONTROL_ENDPOINT: '',
      MORAI_ANTIGRAVITY_CDP_ENDPOINT: antigravityEndpoint
    }
  };
}

async function main() {
  const { args, env } = await prepareCdp();
  console.log('正在启动 MORAI。请保留本窗口，手机可继续连接。');
  const web = spawn(process.execPath, args, {
    cwd: fileURLToPath(new URL('../', import.meta.url)), env, stdio: 'inherit', windowsHide: true
  });
  web.once('error', failure => { console.error(failure.message); process.exitCode = 1; });
  web.once('exit', (code, signal) => {
    const reason = signal ? `信号 ${signal}` : `退出码 ${code}`;
    console.log(`[${new Date().toLocaleString()}] MORAI 服务已停止（${reason}）。`);
    process.exitCode = signal === 'SIGINT' ? 0 : code ?? 1;
  });
  process.on('SIGINT', () => web.kill('SIGINT'));
  process.on('SIGTERM', () => web.kill('SIGTERM'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); }
  catch (failure) {
    console.error(failure.message);
    process.exitCode = 1;
  }
}
