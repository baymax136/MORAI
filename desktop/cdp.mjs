import { execFile, spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { threadActivity } from '../lib/thread-activity.mjs';
import { codexInstall } from '../lib/platform.mjs';
import { desktopExecutable, desktopProcessRunning, runningAppProcess, runningAppProcessesBatch, runningDesktop } from '../lib/desktop-process.mjs';
import { defaultAntigravityHome, detectAntigravityInstall } from '../lib/providers/antigravity/platform.mjs';
import { runningAntigravityTasks } from '../lib/providers/antigravity/index-store.mjs';
import { defaultKimiHome, detectKimiCli, detectKimiDesktopInstall, kimiDataExists } from '../lib/providers/kimi/platform.mjs';
import { desktopCdpPort, verifyDesktopCdp } from '../scripts/cdp-port.mjs';
import { localizeError } from '../public/error-text.js';
import { engineCatalog } from '../lib/engine-selection.mjs';
import { detectCli } from '../lib/providers/cli/platform.mjs';
import { desktopChatInstall, desktopChatLabels } from '../lib/providers/desktop-chat/platform.mjs';
import { launchWithCdp } from '../lib/desktop-recovery.mjs';

export { runningAntigravityTasks };

const execute = promisify(execFile);
const INSTALL_CACHE_MS = 5 * 60_000;
let codexInstallCache = { checkedAt: 0, desktopPath: '', error: '' };
let antigravityInstallCache = { checkedAt: 0, install: null };
let kimiInstallCache = { checkedAt: 0, desktop: null, cli: null, hasData: false };

function cachedCodexDesktopPath(force = false) {
  const now = Date.now();
  if (!force && codexInstallCache.checkedAt && now - codexInstallCache.checkedAt < INSTALL_CACHE_MS) {
    if (codexInstallCache.error) throw new Error(codexInstallCache.error);
    return codexInstallCache.desktopPath;
  }
  try {
    const install = codexInstall(process.env.MORAI_CODEX_ARCHIVE);
    const { desktopPath } = desktopExecutable(install.archive);
    codexInstallCache = { checkedAt: now, desktopPath, error: '' };
    return desktopPath;
  } catch (error) {
    codexInstallCache = { checkedAt: now, desktopPath: '', error: localizeError(error, '未检测到 Codex 桌面安装。') };
    throw error;
  }
}

function cachedAntigravityInstall(force = false) {
  const now = Date.now();
  if (!force && antigravityInstallCache.checkedAt && now - antigravityInstallCache.checkedAt < INSTALL_CACHE_MS) {
    return antigravityInstallCache.install;
  }
  const install = detectAntigravityInstall();
  antigravityInstallCache = { checkedAt: now, install };
  return install;
}

function cachedKimiInstall(force = false) {
  const now = Date.now();
  if (!force && kimiInstallCache.checkedAt && now - kimiInstallCache.checkedAt < INSTALL_CACHE_MS) {
    return kimiInstallCache;
  }
  const home = defaultKimiHome();
  kimiInstallCache = {
    checkedAt: now,
    desktop: detectKimiDesktopInstall(),
    cli: detectKimiCli({ home }),
    hasData: kimiDataExists(home)
  };
  return kimiInstallCache;
}

async function probeCdpPort(port) {
  if (!port || port < 1 || port > 65535) return false;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      redirect: 'error', signal: AbortSignal.timeout(1200)
    });
    if (!response.ok) return false;
    const version = await response.json();
    return Boolean(version?.webSocketDebuggerUrl);
  } catch {
    return false;
  }
}

async function finalizeCdpResult(base, proc) {
  if (!proc) return base;
  const result = { ...base, running: true, cdp: false, pid: proc.pid, multiple: proc.multiple };
  if (await probeCdpPort(proc.port)) {
    result.cdp = true;
    result.port = proc.port;
  }
  return result;
}

export async function detectCodexCdp() {
  if (!['win32', 'darwin'].includes(process.platform)) return { supported: false, running: false, cdp: false };
  const desktopPath = cachedCodexDesktopPath();
  const desktop = await runningDesktop(desktopPath);
  return finalizeCdpResult({ supported: true, running: false, cdp: false }, desktop);
}

// Discovery only checks installation paths. It must not connect, start an app or read its conversations.
export function discoverDesktopEngines() {
  return engineCatalog.map(entry => {
    let installed = false;
    try {
      if (entry.cli) installed = Boolean(detectCli(entry.id));
      else if (entry.id === 'codex') installed = Boolean(cachedCodexDesktopPath(true));
      else if (entry.id === 'antigravity') installed = Boolean(cachedAntigravityInstall(true));
      else if (entry.id === 'kimi') {
        const kimi = cachedKimiInstall(true);
        installed = Boolean(kimi.desktop || kimi.cli || kimi.hasData);
      } else installed = Boolean(desktopChatInstall(entry.id));
    } catch { /* Missing installations remain listed in the picker only. */ }
    return { ...entry, installed };
  });
}

export async function startDesktopChat(id) {
  const app = desktopChatInstall(id);
  if (!app) throw new Error('未找到该桌面应用，请安装后重新检测。');
  const current = await runningAppProcess(app.desktopPath, [app.desktopName]);
  if (current?.multiple || !current && await desktopProcessRunning(app.desktopName)) throw new Error('无法确认桌面进程，请在电脑上检查。');
  if (current?.port) return verifyDesktopCdp(current.port, current, AbortSignal.timeout(4500));
  if (current) throw new Error('请先保存工作，从托盘或应用菜单退出 ' + desktopChatLabels[id] + '，再点「启动并接入」。');
  await launchWithCdp(app);
}

export async function detectDesktopCdpStates(previous = {}, engines = []) {
  if (!['win32', 'darwin'].includes(process.platform)) {
    return {
      codex: { supported: false, running: false, cdp: false },
      antigravity: { supported: false, installed: false, running: false, cdp: false },
      kimi: { supported: false, desktopInstalled: false, desktopRunning: false, cliReady: false, hasData: false }
    };
  }

  let codexPath = '';
  let codexError = '';
  try { if (engines.includes('codex')) codexPath = cachedCodexDesktopPath(); }
  catch (error) { codexError = error.message; }

  const agyInstall = engines.includes('antigravity') && cachedAntigravityInstall();
  const kimiInstall = engines.includes('kimi') ? cachedKimiInstall() : {};
  let codexResult = !codexPath
    ? { supported: true, running: false, cdp: false, error: codexError }
    : null;
  let agyResult = !agyInstall
    ? { supported: true, installed: false, running: false, cdp: false }
    : null;

  // Fast path: if CDP was already connected on a known port, verify via ~2ms loopback HTTP instead of spawning PowerShell.
  const [codexAlive, agyAlive] = await Promise.all([
    !codexResult && previous?.codex?.cdp && previous.codex.port ? probeCdpPort(previous.codex.port) : false,
    !agyResult && previous?.antigravity?.cdp && previous.antigravity.port ? probeCdpPort(previous.antigravity.port) : false
  ]);
  if (codexAlive) codexResult = { ...previous.codex };
  if (agyAlive) agyResult = { ...previous.antigravity, installed: true };

  const batchTargets = [];
  const chats = {};
  for (const entry of engineCatalog.filter(item => item.cli && engines.includes(item.id))) {
    chats[entry.id] = { installed: Boolean(detectCli(entry.id)) };
  }
  for (const id of engines.filter(id => Object.hasOwn(desktopChatLabels, id))) {
    const app = desktopChatInstall(id);
    chats[id] = { installed: Boolean(app), running: false, cdp: false };
    if (!app) continue;
    const old = previous.chats?.[id];
    if (old?.cdp && await probeCdpPort(old.port)) chats[id] = old;
    else batchTargets.push({ key: id, desktopPath: app.desktopPath, processNames: [app.desktopName] });
  }
  if (!codexResult && codexPath) {
    batchTargets.push({ key: 'codex', desktopPath: codexPath, processNames: ['ChatGPT.exe', 'Codex.exe'] });
  }
  if (!agyResult && agyInstall) {
    batchTargets.push({ key: 'antigravity', desktopPath: agyInstall.desktopPath, processNames: ['Antigravity.exe'] });
  }
  if (kimiInstall.desktop) {
    batchTargets.push({ key: 'kimi', desktopPath: kimiInstall.desktop.desktopPath, processNames: ['Kimi Code.exe'] });
  }

  let kimiProc = null;
  if (batchTargets.length) {
    const procs = await runningAppProcessesBatch(batchTargets).catch(() => ({}));
    if (!codexResult) {
      codexResult = await finalizeCdpResult({ supported: true, running: false, cdp: false }, procs.codex);
    }
    if (!agyResult) {
      agyResult = await finalizeCdpResult({ supported: true, installed: true, running: false, cdp: false }, procs.antigravity);
    }
    kimiProc = procs.kimi || null;
    for (const id of Object.keys(chats)) {
      if (procs[id]) chats[id] = await finalizeCdpResult(chats[id], procs[id]);
    }
  }

  const kimiResult = {
    supported: true,
    desktopInstalled: Boolean(kimiInstall.desktop),
    desktopRunning: Boolean(kimiProc),
    desktopPid: kimiProc?.pid,
    cliReady: Boolean(kimiInstall.cli),
    cliPath: kimiInstall.cli?.displayPath || '',
    hasData: Boolean(kimiInstall.hasData)
  };

  return {
    codex: codexResult || { supported: true, running: false, cdp: false },
    antigravity: agyResult || { supported: true, installed: Boolean(agyInstall), running: false, cdp: false },
    kimi: kimiResult, chats
  };
}

export function runningCodexTasks(codexHome = join(homedir(), '.codex')) {
  const db = new DatabaseSync(join(codexHome, 'state_5.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare('SELECT rollout_path FROM threads WHERE archived = 0').all();
    return rows.filter(row => threadActivity(row.rollout_path).running).length;
  } finally {
    db.close();
  }
}

export async function closeCodexDesktop(pid, { force = true } = {}) {
  if (process.platform === 'darwin') {
    process.kill(pid, 'SIGTERM');
    for (let attempt = 0; attempt < 40; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 200));
      try { process.kill(pid, 0); }
      catch { return; }
    }
    if (!force) throw Object.assign(new Error('应用尚未退出，请在电脑上检查未保存的工作或退出提示。'), { status: 409 });
    process.kill(pid, 'SIGKILL');
    return;
  }
  await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
    if ($null -ne $p) {
      if ($p.Name -notin @('ChatGPT.exe', 'Codex.exe') -or $p.CommandLine -match '(?:^|\s)--type=') { throw '桌面进程身份已变化' }
      $null = (Get-Process -Id $PID).CloseMainWindow()
      try { Wait-Process -Id $PID -Timeout 8 -ErrorAction Stop } catch { if ($FORCE) { Stop-Process -Id $PID } else { throw } }
    }
  `.replaceAll('$PID', String(pid)).replace('$FORCE', force ? '$true' : '$false')], { windowsHide: true, timeout: 15000 });
}

export async function detectAntigravityCdp() {
  if (!['win32', 'darwin'].includes(process.platform)) return { supported: false, installed: false, running: false, cdp: false };
  const install = cachedAntigravityInstall();
  if (!install) return { supported: true, installed: false, running: false, cdp: false };
  const proc = await runningAppProcess(install.desktopPath, ['Antigravity.exe']);
  return finalizeCdpResult({ supported: true, installed: true, running: false, cdp: false }, proc);
}

export async function closeAntigravityDesktop(pid, { force = true } = {}) {
  if (process.platform === 'darwin') {
    process.kill(pid, 'SIGTERM');
    for (let attempt = 0; attempt < 40; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 200));
      try { process.kill(pid, 0); }
      catch { return; }
    }
    if (!force) throw Object.assign(new Error('应用尚未退出，请在电脑上检查未保存的工作或退出提示。'), { status: 409 });
    process.kill(pid, 'SIGKILL');
    return;
  }
  await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
    if ($null -ne $p) {
      if ($p.Name -ne 'Antigravity.exe' -or $p.CommandLine -match '(?:^|\s)--(?:type|import)=') { throw 'Antigravity 进程身份已变化' }
      $null = (Get-Process -Id $PID).CloseMainWindow()
      try { Wait-Process -Id $PID -Timeout 8 -ErrorAction Stop } catch { if ($FORCE) { Stop-Process -Id $PID } else { throw } }
    }
  `.replaceAll('$PID', String(pid)).replace('$FORCE', force ? '$true' : '$false')], { windowsHide: true, timeout: 15000 });
}

export async function launchAntigravityCdp() {
  const install = detectAntigravityInstall();
  if (!install) throw new Error('未找到 Antigravity 桌面安装包。');
  const debug = await desktopCdpPort();
  const child = spawn(install.desktopPath, debug.args, {
    cwd: install.desktopDir, env: process.env, detached: true, windowsHide: true, stdio: 'ignore'
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
  await verifyDesktopCdp(debug.port, child);
  return debug.endpoint;
}

export function runningAntigravityTaskCount() {
  return runningAntigravityTasks(defaultAntigravityHome());
}
