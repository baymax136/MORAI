import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, shell, Tray } from 'electron';
import QRCode from 'qrcode';
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rmdir, writeFile } from 'node:fs/promises';
import { checkRelease, downloadRelease, newer, targetFor } from './updates.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { createDesktopUpdates } from './update-controller.mjs';
import { serveControl } from './control.mjs';
import { createMobileLauncher } from './update-mobile.mjs';
import { stagedAndroid } from './update-android.mjs';
import { nativeInstaller } from './update-installer.mjs';
import { parseGroup, resolveUpdateDevice } from './update-channel.mjs';
import { updateDirectory } from './update-storage.mjs';
import { dataDirectory } from '../lib/platform.mjs';
import { machineIdentity } from '../lib/machine.mjs';
import { machineAvatar } from '../lib/machine-avatar.mjs';
import { bundleLimit } from './update-bundle.mjs';
import { checkSource, packInBackground } from './update-source.mjs';
import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createVoiceInput } from './voice-input.mjs';
import { shortcutLabel } from './voice-shortcuts.js';
import { promisify } from 'node:util';
import { defaultLauncherMode, launcherModes, launcherScript, loadListener, migrateLauncherPreferences,
  parseLauncherLine, saveListener } from './launcher-utils.mjs';
import { closeActionForDialog, validCloseAction } from './close-action.mjs';
import { createConfigurationClient } from './configuration.mjs';
import { createClientDiagnostics } from './client-diagnostics.mjs';
import { prioritizeQrEndpoints, qrPairingUrl } from './qr-endpoints.mjs';
import { closeAntigravityDesktop, closeCodexDesktop, detectAntigravityCdp, detectCodexCdp, detectDesktopCdpStates,
  discoverDesktopEngines, startDesktopChat, launchAntigravityCdp, runningAntigravityTaskCount, runningCodexTasks } from './cdp.mjs';
import { launcherModeFor, validateEngines } from '../lib/engine-selection.mjs';
import { portConflictExit } from '../lib/listen-addresses.mjs';
import { checkMacNetwork, createMacFolderPicker, macSettingsUrl } from './mac-access.mjs';

const execute = promisify(execFile);
const workspace = fileURLToPath(new URL('../', import.meta.url));
let serviceRoot = workspace;
let updates, mobileTimer, closeControl, publishing = false, rendererReady = false;
const settingsPath = join(app.getPath('userData'), 'launcher.json');
const relaySiteUrl = 'https://morai.huivos.com/';
const relayPortalUrl = new URL('/portal', relaySiteUrl).href;
const communityUrl = new URL('/community.html', relaySiteUrl).href;
const state = {
  clientPreview: Boolean(app[Symbol.for('morai.clientPreview')]),
  version: app.getVersion(),
  platformLabel: process.platform === 'win32' ? 'Windows（10 / 11，64 位）' :
    `macOS（${process.arch === 'arm64' ? 'Apple 芯片（M 系列）' : 'Intel 芯片（x86）'}）`,
  modes: launcherModes(),
  mode: defaultLauncherMode(),
  engines: [],
  chats: {},
  server: 'stopped',
  closeAction: 'ask',
  qrEndpoints: [],
  qrOrigin: '',
  cdp: { supported: ['win32', 'darwin'].includes(process.platform), running: false, cdp: false },
  antigravityCdp: { supported: ['win32', 'darwin'].includes(process.platform), installed: false, running: false, cdp: false },
  kimiState: { supported: ['win32', 'darwin'].includes(process.platform), desktopInstalled: false, desktopRunning: false, cliReady: false, hasData: false },
  logs: []
};
const configuration = createConfigurationClient(() => state.managementUrl);
let lastSoftwareAlert;
async function checkSoftwareAlerts() {
  if (quitting || state.server !== 'running' || !state.managementUrl) return;
  const { alerts } = await configuration.softwareAlerts();
  const latest = alerts?.[0];
  if (lastSoftwareAlert === latest?.id) return;
  lastSoftwareAlert = latest?.id;
  state.softwareAlerts = alerts.length;
  publish();
  if (latest && Notification.isSupported()) {
    new Notification({ title: 'MORAI · ' + latest.label, body: latest.detail }).show();
  }
}
let mainWindow;
let runtime;
let operation = Promise.resolve();
let cdpTimer;
let publishTimer;
let lastCdpProbeAt = 0;
let probing = false;
let quitting = false;
let rendererUnresponsive = false;
const diagnostics = createClientDiagnostics({
  engines: () => state.engines,
  async confirmOnce(labels) {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question', title: '仅本次测试', message: '允许 MORAI 本次检查这些客户端？',
      detail: labels.join('、') + '。\n将读取窗口连接状态、运行已安装的命令并进行本机模拟测试。不会发送真实账号消息，也不会更改手机或网页的接入权限。',
      buttons: ['取消', '仅本次允许'], defaultId: 0, cancelId: 0, noLink: true
    });
    return !quitting && response === 1;
  },
  async confirmLive(label) {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning', title: '真实对话测试', message: '使用 ' + label + ' 的当前账号发送两条测试消息？',
      detail: '这会新建一个真实会话，可能消耗额度并保留历史。只会发送随机测试码和一条追问，沿用客户端工具权限。日常自检无需这一步。',
      buttons: ['取消', '发送测试消息'], defaultId: 0, cancelId: 0, noLink: true
    });
    return !quitting && response === 1;
  }
});
const voiceInput = createVoiceInput({
  directory: dirname(settingsPath),
  publish(value) {
    const previous = state.voiceInput;
    state.voiceInput = value;
    if (tray && (previous?.shortcut !== value.shortcut || previous?.trigger !== value.trigger ||
        previous?.registered !== value.registered)) setTrayMenu();
    publish();
  }
});

async function refreshMacNetwork() {
  if (process.platform !== 'darwin' || quitting || state.macNetwork === 'checking') return;
  state.macNetwork = 'checking';
  publish();
  const result = await checkMacNetwork();
  if (state.macNetwork === 'checking') state.macNetwork = result;
  if (!quitting) publish();
}

async function checkUpdates(manual = false) {
  if (quitting || publishing || state.updating || updates?.status().active) return;
  const status = label => {
    state.updateLabel = label;
    publish();
  };
  state.updating = true;
  status('正在检查…');
  let label = '检查更新';
  let directory;
  try {
    const target = targetFor(process.platform, process.arch, process.env.PORTABLE_EXECUTABLE_FILE);
    const release = await checkRelease(target);
    if (quitting) return;
    if (!newer(release.version, state.version)) {
      if (manual) await dialog.showMessageBox(mainWindow, { message: `当前已是最新版本（${state.version}）` });
      return;
    }
    label = `更新至 ${release.version}`;
    if (!manual) return;
    const detail = {
      Setup: '下载并校验后将打开 Windows 安装程序。请按提示完成升级。',
      Portable: '下载并校验后将打开文件所在目录。退出 MORAI 后，用新版替换原便携文件。',
      mac: '下载并校验后将打开磁盘映像。退出 MORAI 后，将新版拖入“应用程序”并确认替换。'
    }[target.kind];
    const { response } = await dialog.showMessageBox(mainWindow, {
      message: `发现新版本 MORAI ${release.version}`, detail,
      buttons: ['下载更新', '稍后'], cancelId: 1
    });
    if (response !== 0 || quitting) return;
    status('正在下载…');
    directory = await mkdtemp(join(app.getPath('downloads'), `MORAI-${release.version}-`));
    const file = join(directory, target.file);
    await downloadRelease(release, file, percent => status(percent ? `下载中 ${percent}%` : '正在下载…'));
    if (quitting) return;
    const action = target.kind === 'Portable' ? '退出并显示文件' : '退出并安装';
    const result = await dialog.showMessageBox(mainWindow, {
      message: '更新包校验通过', detail: `退出 MORAI 会暂时中断手机连接。\n${detail}\n${file}`,
      buttons: [action, '稍后安装'], cancelId: 1
    });
    if (quitting) return;
    if (result.response !== 0 || target.kind === 'Portable') shell.showItemInFolder(file);
    else {
      const error = await shell.openPath(file);
      if (error) throw new Error(error);
    }
    if (result.response === 0) app.quit();
  } catch (error) {
    if (directory) await rmdir(directory).catch(() => {});
    if (manual && !quitting) await dialog.showMessageBox(mainWindow, {
      type: 'warning', message: '更新未完成，请稍后重试', detail: error.message
    });
  } finally {
    state.updating = false;
    status(label);
  }
}

app.setName('MORAI');

function publish(immediate = true) {
  state.closeAction = closeAction;
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return;
  if (immediate) {
    if (publishTimer) { clearTimeout(publishTimer); publishTimer = undefined; }
    mainWindow.webContents.send('state:changed', state);
    return;
  }
  if (publishTimer) return;
  publishTimer = setTimeout(() => {
    publishTimer = undefined;
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      mainWindow.webContents.send('state:changed', state);
    }
  }, 50);
}

function isNoisyNativeLog(line) {
  return /\bsherpa-onnx\b.*(?:Ignore OOV|OOV (?:word|character) skipped|is deprecated)/i.test(line);
}

let videoStatus = '';
function appendLog(line) {
  // Only a fixed capability summary may be shown in the update group.
  if (/^视频自检 · (?:正在准备转码组件|转码未就绪|(?:独立|系统) FFmpeg · (?:FFprobe|单程序探测) · (?:Apple|CPU|GPU) 切片通过)$/.test(line)) {
    videoStatus = line;
  }
  if (isNoisyNativeLog(line)) return;
  state.logs.push(line);
  if (state.logs.length > 300) state.logs.splice(0, state.logs.length - 300);
  const parsed = parseLauncherLine(line);
  let urgent = false;
  if (parsed?.managementUrl) {
    state.managementUrl = parsed.managementUrl;
    state.server = 'running';
    urgent = true;
    void refreshQrEndpoints();
  }
  if (parsed?.pairingUrl) {
    state.pairingUrl = parsed.pairingUrl;
    urgent = true;
    void updateQr(parsed.pairingUrl);
  }
  if (parsed?.pairingCode) {
    state.pairingCode = parsed.pairingCode;
    urgent = true;
  }
  publish(urgent);
}

let qrRefresh = 0;

function selectQrEndpoint(origin) {
  const endpoint = state.qrEndpoints.find(item => item.origin === origin);
  if (!endpoint) return false;
  state.qrOrigin = endpoint.origin;
  state.qrCode = endpoint.qrCode;
  state.qrError = endpoint.qrError || '';
  state.pairingUrl = endpoint.qrCode ? qrPairingUrl(endpoint) : '';
  state.pairingCode = endpoint.pairingCode;
  publish();
  return true;
}

async function refreshQrEndpoints() {
  const request = ++qrRefresh;
  try {
    const result = await configuration.view();
    if (request !== qrRefresh) return;
    const relayEndpoints = result.relay?.config?.enabled ? (result.relay.endpoints || []) : [];
    state.qrEndpoints = prioritizeQrEndpoints([...relayEndpoints, ...result.endpoints]);
    if (!state.qrEndpoints.some(endpoint => endpoint.origin === state.qrOrigin)) {
      state.qrOrigin = state.qrEndpoints[0]?.origin || '';
    }
    if (state.qrOrigin) selectQrEndpoint(state.qrOrigin);
    else if (result.localOnly) {
      state.pairingUrl = state.qrCode = '';
      state.qrError = '仅本机监听。请启用公网 E2EE 或切换到局域网监听。';
      publish();
    }
  } catch (error) {
    appendLog(`入口二维码读取失败：${error.message}`);
  }
}

async function updateQr(url) {
  try {
    const qrCode = await QRCode.toDataURL(url, { width: 420, margin: 2, color: { dark: '#17211b', light: '#ffffff' } });
    if (state.qrEndpoints.length || state.pairingUrl !== url) return;
    state.qrCode = qrCode;
    publish();
  } catch (error) {
    appendLog(`二维码生成失败：${error.message}`);
  }
}

let closeAction = 'ask';

async function saveMode(engines = state.engines, mode = state.mode) {
  await mkdir(dirname(settingsPath), { recursive: true });
  await writeFile(settingsPath, JSON.stringify({ mode, closeAction, engines }), 'utf8');
}

async function selectEngines(ids) {
  const engines = validateEngines(ids);
  if (JSON.stringify(engines) === JSON.stringify(state.engines)) return;
  const mode = launcherModeFor(engines, state.mode);
  await saveMode(engines, mode);
  state.engines = engines;
  state.mode = mode;
  state.chats = {};
  publish(true);
  if (runtime) await startServer(mode);
  await refreshCdp(true);
}

async function childProcesses(pid) {
  const command = `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${pid}" | Select-Object ProcessId,Name,CommandLine)`;
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true, timeout: 6000
  });
  return JSON.parse(stdout || '[]');
}

async function stopProcessTree(child) {
  if (process.platform === 'win32') {
    const children = await childProcesses(child.pid).catch(() => []);
    for (const process of children) {
      if (['chatgpt.exe', 'codex.exe', 'antigravity.exe', 'kimi code.exe'].includes(process.Name?.toLowerCase())) continue;
      await execute('taskkill.exe', ['/PID', String(process.ProcessId), '/T', '/F'], { windowsHide: true }).catch(() => {});
    }
    if (child.exitCode === null && child.signalCode === null) {
      await execute('taskkill.exe', ['/PID', String(child.pid), '/F'], { windowsHide: true }).catch(() => {});
    }
    return;
  }
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
}

function clearServiceLinks() {
  state.managementUrl = '';
  state.pairingUrl = '';
  state.pairingCode = '';
  state.qrCode = '';
  state.qrEndpoints = [];
  state.qrOrigin = '';
  state.qrError = '';
  qrRefresh++;
}

async function stopServer() {
  const current = runtime;
  clearServiceLinks();
  if (!current) {
    state.server = 'stopped';
    publish();
    return;
  }
  current.intentional = true;
  current.stopGuard?.();
  state.server = 'stopping';
  publish();
  if (current.stopGuard) {
    await Promise.race([new Promise(resolve => current.child.once('exit', resolve)), delay(4500)]);
  }
  if (current.child.exitCode === null && !current.child.signalCode) {
    await stopProcessTree(current.child).catch(error => appendLog(`停止进程时出现问题：${error.message}`));
  }
  if (runtime === current) runtime = undefined;
  state.server = 'stopped';
  publish();
}

async function startServer(mode) {
  if (mode !== launcherModeFor(state.engines, mode)) throw new Error('请先在「选择引擎」中允许 Codex，再切换到共享模式。');
  const script = launcherScript(mode);
  if (runtime) await stopServer();
  state.mode = mode;
  videoStatus = '';
  state.server = 'starting';
  state.activeListener = state.listener;
  state.error = '';
  if (process.platform === 'darwin') {
    if (state.activeListener.localOnly) state.macNetwork = 'skipped';
    else if (state.macNetwork === 'skipped') void refreshMacNetwork();
  }
  publish();
  await saveMode().catch(() => {});

  const guarded = mode === 'cdp-guard';
  const child = spawn(process.execPath, [join(serviceRoot, 'scripts', script)], {
    cwd: serviceRoot,
    env: { ...process.env, ...voiceInput.env(), ELECTRON_RUN_AS_NODE: '1', MORAI_DESKTOP_LAUNCHER: '1',
      MORAI_PORT: state.activeListener.port, MORAI_LOCAL_ONLY: state.activeListener.localOnly ? '1' : '0',
      MORAI_WATCH_SOURCE: app.isPackaged ? '0' : '1', MORAI_GUARD: guarded ? '1' : '0',
      MORAI_LAUNCHER_SETTINGS_FILE: settingsPath, MORAI_ENABLED_ENGINES: state.engines.join(',') },
    windowsHide: true,
    // The watchdog must outlive an unexpected exit of the Windows launcher.
    // Its pipes and private IPC channel still belong to this launcher.
    detached: guarded || process.platform !== 'win32',
    stdio: guarded ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe']
  });
  const current = { child, mode, root: serviceRoot, intentional: false };
  runtime = current;
  if (guarded) {
    const send = type => { if (child.connected) child.send(type, () => {}); };
    const pulse = setInterval(() => {
      if (!rendererUnresponsive || state.updating || publishing || updates?.status().active) send('alive');
    }, 5000);
    child.once('exit', () => clearInterval(pulse));
    current.stopGuard = () => { clearInterval(pulse); send('stop'); };
    child.on('message', message => {
      if (message !== 'relaunch' || runtime !== current || current.intentional ||
          quitting || publishing || state.updating || updates?.status().active) return;
      relaunchDesktop();
      app.quit();
    });
    send('alive');
  }
  appendLog(`正在以「${state.modes.find(item => item.id === mode)?.label}」启动 MORAI。`);
  for (const stream of [child.stdout, child.stderr]) {
    const lines = createInterface({ input: stream });
    lines.on('line', line => { if (runtime === current && !current.intentional) appendLog(line); });
  }
  child.once('error', error => {
    if (runtime !== current) return;
    state.error = error.message;
    state.server = 'failed';
    publish();
  });
  child.once('exit', (code, signal) => {
    if (runtime !== current) return;
    runtime = undefined;
    clearServiceLinks();
    const reason = signal ? `信号 ${signal}` : `退出码 ${code}`;
    appendLog(`MORAI 启动器已退出（${reason}）。`);
    state.server = current.intentional || code === 0 ? 'stopped' : 'failed';
    if (!current.intentional && code === portConflictExit) {
      state.error = '服务端口不可用，请打开「网络与配对设置」更换端口，再启动服务。';
    } else if (!current.intentional && mode === 'cdp-guard' && !quitting) {
      state.server = 'starting';
      setTimeout(() => {
        if (!runtime && state.mode === mode && !quitting) void enqueue(() => startServer(mode));
      }, code === 42 ? 150 : 2000);
    }
    publish();
  });
}

function enqueue(work) {
  const result = operation.then(work, work);
  operation = result.catch(() => {});
  return result.then(() => state);
}

function desktopHealthy() {
  return !quitting && rendererReady && state.server === 'running' && Boolean(state.managementUrl);
}

async function restartService() {
  await startServer(state.mode);
  const child = runtime;
  for (let i = 0; i < 180 && !quitting && runtime === child; i++) {
    if (desktopHealthy()) {
      await configuration.desktopUpdate('ready');
      return;
    }
    await delay(250);
  }
  throw Error('MORAI 后台服务未能正常启动，请查看桌面运行日志。');
}

function switchService(root) {
  return enqueue(async () => {
    const previous = serviceRoot;
    serviceRoot = root;
    try {
      await restartService();
    } catch (error) {
      serviceRoot = previous;
      if (!quitting) await startServer(state.mode);
      throw Error('已退回旧版服务。' + error.message);
    }
  });
}

async function packTrustedSource(source) {
  if (checkSource(source).root !== source) throw Error('源码路径已变化，请重新选择。');
  const bytes = await packInBackground(source, {
    dataDir: dataDirectory(), installed: app.isPackaged ? app.getAppPath() : undefined
  });
  if (quitting || updates.status().source !== source || checkSource(source).root !== source) throw Error('更新组已更改，请重新打包。');
  return bytes;
}

function controlStatus() {
  const slots = app[Symbol.for('morai.updateSlots')]?.snapshot();
  const view = updates?.status();
  return {
    version: state.version, pid: process.pid, mode: state.mode, server: state.server,
    webPort: state.server === 'running' ? Number(new URL(state.managementUrl).port || 80) : undefined,
    localOnly: state.activeListener?.localOnly,
    servicePid: runtime?.child.pid, ready: desktopHealthy(), activeBatch: slots?.active?.batch,
    codex: state.engines.includes('codex') ? { running: state.cdp.running, cdp: state.cdp.cdp } : undefined,
    trialBatch: slots?.trial?.batch, failedBatch: slots?.failure?.batch,
    group: view && {
      role: view.role, hasSource: Boolean(view.source), active: Boolean(view.active || publishing),
      canForce: view.canForce, forcing: view.forcing, self: view.self,
      members: view.members.map(({ deviceId, name, platform, version, phase, detail, batch, targetBatch, targetTitle, online, progress, supportsForce, forced, page }) =>
        ({ deviceId, name, platform, version, phase, detail, batch, targetBatch, targetTitle, online, progress, supportsForce, forced, ...(page && { page }) }))
    }
  };
}

async function maintenanceBusy(reserve, forced, automatic = true) {
  if (!desktopHealthy() || state.updating) return '正在等待桌面服务就绪';
  if (!forced && state.voiceInput?.activity && state.voiceInput.activity !== 'idle') return '语音输入正在使用';
  if (automatic && !forced && powerMonitor.getSystemIdleTime() < 30) return '电脑仍在使用';
  const action = reserve ? 'reserve' : 'ready';
  const result = await configuration.desktopUpdate(forced ? 'force-' + action : action);
  if (typeof result.busy !== 'string') throw Error('旧版服务不支持空闲检测。');
  return result.busy;
}

async function controlDesktop({ action, forced, batch, device }) {
  if (action === 'status') return controlStatus();
  if (quitting || publishing || state.updating || (action !== 'force' && updates?.status().active)) {
    throw Error('正在处理更新，请稍后重试。');
  }
  if (action === 'restart' || action === 'update') {
    if (!updates) throw Error('本机更新组件不可用，请查看桌面运行日志。');
    publishing = true;
    let result;
    try {
      await enqueue(async () => {
        result = await updates.maintain({
          pack: action === 'update' ? packTrustedSource : undefined,
          async reserve() {
            if (quitting) throw Error('MORAI 正在退出。');
            if (state.mode === 'shared' && runtime) throw Error('共享模式下请先结束任务并退出桌面 Codex，再启动服务。');
            if (!runtime) return;
            const busy = await maintenanceBusy(true, forced, false);
            if (busy) throw Error(busy);
          },
          restart: restartService
        });
      });
    } finally { publishing = false; }
    return { ...controlStatus(), ...result };
  }
  const value = device ? resolveUpdateDevice(updates.status().members, device).deviceId : batch;
  await updateAction(action, value, () => {
    if (quitting) throw Error('MORAI 正在退出。');
  });
  return controlStatus();
}

function relaunchDesktop() {
  const portable = process.env.PORTABLE_EXECUTABLE_FILE;
  if (portable) app.relaunch({ execPath: portable, args: [] });
  else app.relaunch();
}

function setupUpdates() {
  const slots = app[Symbol.for('morai.updateSlots')];
  if (!slots) return;
  const dir = updateDirectory(settingsPath);
  const relaunch = relaunchDesktop;
  const version = state.version;
  updates = createDesktopUpdates({
    slots, dir, dataDir: dataDirectory(), version, healthy: desktopHealthy, videoStatus: () => videoStatus,
    platform: process.platform === 'darwin' ? 'Mac · ' + (process.arch === 'arm64' ? 'Apple 芯片' : 'Intel')
      : 'Windows · ' + (process.env.PORTABLE_EXECUTABLE_FILE ? '便携版' : '安装版'),
    installer: nativeInstaller({ dir, version, relaunch, quit: () => app.quit(), packaged: app.isPackaged }),
    relaunch() { relaunch(); app.quit(); },
    switchService,
    async changePage(batch, next) {
      const result = await configuration.desktopUpdate('apply', batch);
      if (!result.style || !result.page) throw Error('服务未确认本次页面切换。');
      const previous = serviceRoot;
      serviceRoot = next;
      if (previous !== workspace && previous !== runtime?.root) {
        try { slots.dispose(previous); } catch { /* Retry at exit. */ }
      }
    },
    busy: maintenanceBusy
  });
  updates.start();
  const mobile = createMobileLauncher({
    updates,
    exchange: message => configuration.desktopUpdate('mobile', message),
    run: (action, guard, value) => updateAction(action, value, guard),
    onError: error => appendLog('手机发起更新失败：' + error.message)
  });
  mobileTimer = setInterval(() => {
    if (desktopHealthy() && !state.updating) void mobile.tick().catch(() => {});
  }, 2200).unref();
}

async function updateAction(action, value, guard) {
  if (action === 'ready') { rendererReady = true; return; }
  if (!updates) throw Error('当前桌面版不支持同步更新，请先更新完整安装包。');
  if (action === 'status') return { ...updates.status(), ...publishing && { active: true } };
  if (publishing || state.updating || quitting) throw Error('正在处理更新，请稍后重试。');
  publishing = true;
  try { return await performUpdate(action, value, guard); }
  finally { publishing = false; }
}

async function performUpdate(action, value, guard) {
  const single = ['official-device', 'source-device', 'local-device'].includes(action);
  const target = single && updates.status().members.find(row => row.deviceId === value);
  if (single) {
    if (!value || !target) throw Error('指定设备已不在更新组，请刷新。');
    action = action.replace(/-device$/, '');
    if (target.android && action === 'local') throw Error('Android 不支持桌面修复包。');
  }
  const confirm = async (message, detail, label) => (await dialog.showMessageBox(mainWindow, {
    type: 'question', message, detail, buttons: [label, '取消'], defaultId: 1, cancelId: 1
  })).response === 0;
  if (action === 'create') {
    if (await confirm('将本机设为更新发起端？', '加入的同账号电脑会接收你发起的官网正式版和本机签名的修复包，并在空闲时自动安装。邀请只发给自己的电脑。', '创建更新组')) updates.enable();
  } else if (action === 'join') {
    const { trusted } = parseGroup(value);
    if (await confirm('信任此发起端并允许更新？',
      '请与发起电脑核对完整指纹。发布者可在这台电脑上安装并运行代码。默认空闲时更新，发起端也能强制更新并立即重启 MORAI。\n\n' + trusted,
      '核对无误，加入')) updates.enable(value);
  } else if (action === 'copy') {
    clipboard.writeText(updates.invitation());
  } else if (action === 'leave') {
    if (await confirm('退出当前更新组？', '本机将停止同步并取消尚未安装的更新。已生效的修复会保留。发起端退出后，原邀请失效。', '退出更新组')) updates.forget();
  } else if (action === 'mobile') {
    const enabled = updates.status().mobile;
    if (enabled || await confirm('允许已授权的手机发起单台和整组更新？',
      '同账号的公网管理端和已解锁配置中心的直连设备可以请求更新，包括跳过空闲检查的强制更新。源码修复会签名并运行选定目录中未提交的代码。手机不能改目录或上传程序。', '允许手机更新')) {
      updates.setMobile(!enabled);
    }
  } else if (action === 'force') {
    const view = updates.status();
    if (!view.canForce || !value || view.self.batch !== value) throw Error('等待中的设备或批次已改变，请刷新。');
    if (guard) guard();
    else if (!await confirm(view.role === 'publisher' ? '强制更新本批等待空闲的在线设备？' : '强制更新本机？',
      '将跳过空闲检查，MORAI 可能立即重启。运行中的任务、终端和录音可能中断，请先保存内容。传输、备份和写入仍受保护，安装提示仍须在本机确认。', '强制更新')) return updates.status();
    updates.force(value);
  } else if (action === 'official') {
    guard?.();
    if (single) updates.publishTo(value);
    else updates.publish();
  } else if (action === 'directory' || action === 'source') {
    const before = updates.status();
    if (before.role !== 'publisher') throw Error('仅发起端可打包本地修复。');
    let source = before.source;
    if (guard && !source) throw Error('请先在发起端选择并信任源码目录。');
    if (!source || action === 'directory') {
      const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
        title: '选择本机 MORAI 源码仓库', properties: ['openDirectory']
      });
      if (canceled) return updates.status();
      source = checkSource(filePaths[0]).root;
      if (!await confirm('使用此目录签名并分发代码？', source +
        '\n\n请只选择你信任的 MORAI 源码仓库。源码更新会包含当前工作区未提交的运行代码，接收更新的电脑将自动执行。', '信任此目录')) return updates.status();
      updates.setSource(source);
    }
    if (action === 'source') {
      const bytes = target?.android ? undefined : await packTrustedSource(source);
      guard?.();
      if (single) {
        const apk = target.android ? stagedAndroid(source) : undefined;
        if (target.android && !apk) throw Error('请先准备与已安装应用签名一致的 Android 安装包。');
        updates.publishTo(value, bytes, apk);
      } else updates.publish(bytes, stagedAndroid(source));
    }
  } else if (action === 'local') {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: '选择已签名的本地修复包', buttonLabel: single ? '仅更新 ' + target.name : '全部更新', properties: ['openFile'],
      filters: [{ name: 'MORAI 修复包', extensions: ['morai'] }]
    });
    if (!canceled) {
      const file = filePaths[0];
      if ((await stat(file)).size > bundleLimit) throw Error('修复包过大，请使用完整安装包。');
      const bytes = await readFile(file);
      if (single) updates.publishTo(value, bytes);
      else updates.publish(bytes);
    }
  } else if (action === 'retry') { guard?.(); updates.retry(); }
  else if (action !== 'status') throw Error('不支持的更新操作。');
  if (!single && action !== 'status') void updates.tick();
  return updates.status();
}

async function restartToCdp() {
  if (!state.engines.includes('codex')) throw new Error('请先允许接入 Codex。');
  const desktop = await detectCodexCdp();
  if (!desktop.supported) throw new Error('当前系统暂不支持 CDP 启动器。');
  if (desktop.multiple) throw new Error('检测到多个 Codex 桌面主进程，请先只保留一个窗口。');
  if (desktop.running && !desktop.cdp) {
    const running = runningCodexTasks();
    if (running) throw new Error(`检测到 ${running} 条仍在运行的 Codex 任务，请等任务结束后再重启桌面。`);
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '重启 Codex 到 CDP 模式',
      message: '需要关闭并重新打开 Codex 桌面，才能启用 CDP 代理。',
      detail: '当前没有检测到运行中的任务。MORAI 服务也会切换到 CDP 模式。',
      buttons: ['取消', '关闭并重启'],
      defaultId: 0,
      cancelId: 0
    });
    if (choice.response !== 1) return;
    await stopServer();
    await closeCodexDesktop(desktop.pid);
  }
  await startServer('cdp');
  await refreshCdp(true);
}

async function restartAntigravityToCdp() {
  if (!state.engines.includes('antigravity')) throw new Error('请先允许接入 Antigravity。');
  const desktop = await detectAntigravityCdp();
  if (!desktop.supported) throw new Error('当前系统暂不支持 Antigravity CDP 启动器。');
  if (!desktop.installed) throw new Error('当前电脑未检测到 Antigravity 桌面安装包。');
  if (desktop.multiple) throw new Error('检测到多个 Antigravity 桌面主进程，请先只保留一个窗口。');
  if (desktop.running && !desktop.cdp) {
    const running = runningAntigravityTaskCount();
    if (running) throw new Error(`检测到 ${running} 条仍在运行的 Antigravity 任务，请等任务结束后再重启。`);
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '重启 Antigravity 到 CDP 模式',
      message: '需要关闭并重新打开 Antigravity 桌面，才能启用 CDP 代理。',
      detail: '当前没有检测到运行中的任务。重启后 MORAI 将自动接入 Antigravity。',
      buttons: ['取消', '关闭并重启'],
      defaultId: 0,
      cancelId: 0
    });
    if (choice.response !== 1) return;
    await closeAntigravityDesktop(desktop.pid);
  }
  if (!desktop.cdp) {
    await launchAntigravityCdp();
  }
  await refreshCdp(true);
  if (runtime) await startServer(state.mode);
}

async function refreshCdp(force = false) {
  if (probing || !['win32', 'darwin'].includes(process.platform)) return;
  if (!force && (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible() || mainWindow.isMinimized())) return;
  probing = true;
  lastCdpProbeAt = Date.now();
  try {
    const prevCodex = JSON.stringify(state.cdp);
    const prevAgy = JSON.stringify(state.antigravityCdp);
    const prevKimi = JSON.stringify(state.kimiState);
    const engines = state.engines;
    const prevChats = JSON.stringify(state.chats);
    const { codex, antigravity, kimi, chats } = await detectDesktopCdpStates({
      codex: state.cdp,
      antigravity: state.antigravityCdp,
      chats: state.chats
    }, engines);
    if (engines !== state.engines) return;
    state.chats = chats;
    state.cdp = codex;
    state.antigravityCdp = antigravity;
    if (kimi) state.kimiState = kimi;
    if (JSON.stringify(codex) !== prevCodex || JSON.stringify(antigravity) !== prevAgy ||
        JSON.stringify(state.kimiState) !== prevKimi || JSON.stringify(chats) !== prevChats) {
      publish();
    }
  } finally {
    probing = false;
  }
}

function stopCdpPolling() {
  if (cdpTimer) {
    clearInterval(cdpTimer);
    cdpTimer = undefined;
  }
}

function startCdpPolling() {
  if (quitting || cdpTimer) return;
  cdpTimer = setInterval(() => void refreshCdp(), 15_000);
}

let tray;
let closePrompt = false;

async function chooseCloseAction() {
  if (closePrompt) return;
  closePrompt = true;
  try {
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: '关闭 MORAI',
      message: '要最小化到系统托盘，还是退出 MORAI？',
      detail: '最小化后服务会继续在后台运行。勾选记住后，以后关闭窗口将直接执行同一操作。',
      buttons: ['最小化到托盘', '退出'],
      defaultId: 0,
      cancelId: 0,
      checkboxLabel: '记住我的选择，以后不再询问',
      checkboxChecked: false
    });
    const remembered = closeActionForDialog(choice.response, choice.checkboxChecked);
    if (remembered) {
      closeAction = remembered;
      await saveMode().catch(() => {});
    }
    if (choice.response === 0) mainWindow?.hide();
    else if (choice.response === 1) app.quit();
  } finally {
    closePrompt = false;
  }
}

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  mainWindow = new BrowserWindow({
    width: 980,
    height: 820,
    minWidth: 740,
    minHeight: 620,
    frame: false,
    transparent: true,
    hasShadow: false,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#00000000',
    title: 'MORAI',
    icon: join(workspace, 'build', 'icon.png'),
    webPreferences: {
      preload: join(workspace, 'desktop', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url === relaySiteUrl || url === relayPortalUrl || url === communityUrl) {
      void shell.openExternal(url).catch(error => appendLog(`无法打开链接：${error.message}`));
    }
    return { action: 'deny' };
  });
  const syncMaximized = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:maximized', mainWindow.isMaximized());
    }
  };
  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.show();
    syncMaximized();
    if (!state.listener.localOnly) void refreshMacNetwork();
  });
  mainWindow.on('maximize', syncMaximized);
  mainWindow.on('unmaximize', syncMaximized);
  mainWindow.loadFile(join(workspace, 'desktop', 'index.html'));
  mainWindow.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    if (closeAction === 'quit') app.quit();
    else if (closeAction === 'tray') mainWindow.hide();
    else void chooseCloseAction();
  });
  mainWindow.on('show', () => {
    publish(true);
    startCdpPolling();
    void refreshCdp(true);
  });
  mainWindow.on('restore', () => {
    publish(true);
    startCdpPolling();
    void refreshCdp(true);
  });
  mainWindow.on('focus', () => {
    if (Date.now() - lastCdpProbeAt > 5000) void refreshCdp(true);
  });
  mainWindow.on('hide', () => stopCdpPolling());
  mainWindow.on('unresponsive', () => { rendererUnresponsive = true; });
  mainWindow.on('responsive', () => { rendererUnresponsive = false; });
  mainWindow.on('minimize', () => stopCdpPolling());
  mainWindow.on('closed', () => {
    rendererUnresponsive = false;
    stopCdpPolling();
    if (publishTimer) { clearTimeout(publishTimer); publishTimer = undefined; }
    mainWindow = undefined;
  });
}

function createTray() {
  let trayIcon = join(workspace, 'build', process.platform === 'win32' ? 'tray.ico' : 'icon.png');
  if (process.platform === 'darwin') {
    const icon = nativeImage.createFromPath(trayIcon);
    const size = 16;
    trayIcon = icon.resize({ width: size });
    trayIcon.addRepresentation({
      scaleFactor: 2,
      dataURL: icon.resize({ width: size * 2 }).toDataURL()
    });
  }
  tray = new Tray(trayIcon);
  tray.setToolTip('MORAI - 后台运行');
  setTrayMenu();
  tray.on('click', () => createWindow());
}

function setTrayMenu() {
  const input = state.voiceInput;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示 MORAI', click: () => createWindow() },
    ...(input ? [{
      label: input.registered ? '语音输入设置    ' + (input.trigger === 'hold' ? '按住 ' : '') +
        shortcutLabel(input.shortcut) : '语音输入设置',
      click() {
        createWindow();
        const contents = mainWindow.webContents;
        const show = () => contents.send('voice-input:settings');
        if (contents.isLoadingMainFrame()) contents.once('did-finish-load', show);
        else show();
      }
    }] : []),
    { label: '检查更新', click: () => { createWindow(); void checkUpdates(true); } },
    { type: 'separator' },
    { label: '退出 MORAI', click: () => app.quit() }
  ]));
}

const singleInstance = app.hasSingleInstanceLock() || app.requestSingleInstanceLock();
if (!singleInstance) app.quit();
else {
  app.on('second-instance', () => createWindow());
  app.on('activate', () => createWindow());
  app.on('window-all-closed', () => {});
  app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    runtime?.stopGuard?.();
    closeControl?.();
    clearInterval(mobileTimer);
    updates?.close();
    stopCdpPolling();
    if (publishTimer) { clearTimeout(publishTimer); publishTimer = undefined; }
    void Promise.allSettled([stopServer(), voiceInput.close(), diagnostics.close()]).finally(() => {
      tray?.destroy();
      app.exit(0);
    });
  });

  app.whenReady().then(async () => {
    try { state.listener = loadListener(dirname(settingsPath)); }
    catch {
      state.listener = { port: '', localOnly: true };
      appendLog('本机监听设置无法读取，本次仅监听本机。请在「设置 → 网络入口」重新保存。');
    }
    if (!app.commandLine.hasSwitch('user-data-dir')) {
      try {
        if (await migrateLauncherPreferences(app.getPath('appData'), dirname(settingsPath))) {
          appendLog('已沿用旧版 MORAI 的本机启动设置。');
        }
      } catch { appendLog('旧版设置未能完整迁移，请核对引擎选择和语音输入设置。'); }
    }
    try {
      const settings = JSON.parse(await readFile(settingsPath, 'utf8'));
      if (state.modes.some(mode => mode.id === settings.mode)) state.mode = settings.mode;
      closeAction = validCloseAction(settings.closeAction);
      state.engines = validateEngines(settings.engines ?? []);
    } catch (error) {
      state.firstRun = error.code === 'ENOENT';
    }
    state.mode = launcherModeFor(state.engines, state.mode);
    ipcMain.handle('window:minimize', () => {
      mainWindow?.minimize();
    });
    ipcMain.handle('window:toggle-maximize', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
      return mainWindow.isMaximized();
    });
    ipcMain.handle('window:close', () => {
      mainWindow?.close();
    });
    ipcMain.handle('window:is-maximized', () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()));
    ipcMain.handle('state:get', () => ({ ...state, closeAction }));
    const trustedSettings = event => mainWindow && !mainWindow.isDestroyed() &&
      event.sender === mainWindow.webContents && event.senderFrame === mainWindow.webContents.mainFrame &&
      event.senderFrame.url === pathToFileURL(join(workspace, 'desktop', 'index.html')).href;
    ipcMain.handle('speech:plans', event => {
      if (!trustedSettings(event)) throw new Error('仅桌面设置窗口可查看语音方案。');
      return configuration.speechPlans();
    });
    ipcMain.handle('speech:apply', (event, id, revision) => {
      if (!trustedSettings(event)) throw new Error('仅桌面设置窗口可修改语音方案。');
      return configuration.applySpeechPlan(id, revision);
    });
    ipcMain.handle('voice-input:save', (event, config) => {
      if (!trustedSettings(event)) throw new Error('仅桌面设置窗口可修改语音输入。');
      return voiceInput.save(config);
    });
    ipcMain.handle('voice-input:refresh', event => {
      if (trustedSettings(event)) voiceInput.refresh();
    });
    if (process.platform === 'darwin') {
      const pickFolders = createMacFolderPicker(options => dialog.showOpenDialog(mainWindow, options));
      const handleAccess = (channel, action) => ipcMain.handle(channel, (event, section) => {
        if (quitting || !trustedSettings(event)) throw Error('仅桌面设置窗口可管理 macOS 权限。');
        return action(section);
      });
      handleAccess('mac-access:folders', pickFolders);
      handleAccess('mac-access:network', refreshMacNetwork);
      handleAccess('mac-access:settings', section => shell.openExternal(macSettingsUrl(section, process.getSystemVersion())));
    }
    ipcMain.handle('engines:discover', () => discoverDesktopEngines());
    ipcMain.handle('engines:select', (_event, ids) => enqueue(() => selectEngines(ids)));
    ipcMain.handle('engines:connect', (_event, id) => enqueue(async () => {
      if (!state.engines.includes(id)) throw new Error('请先允许接入此引擎。');
      await startDesktopChat(id);
      await refreshCdp(true);
    }));
    ipcMain.handle('updates:check', () => checkUpdates(true));
    ipcMain.handle('updates:group', async (event, action, value) => {
      if (!trustedSettings(event)) throw Error('仅桌面设置窗口可操作同步更新。');
      try { return await updateAction(action, value); }
      catch (error) { return { error: error.message }; }
    });
    ipcMain.handle('mode:set', (_event, mode) => enqueue(() => startServer(mode)));
    ipcMain.handle('server:start', (_event, mode) => enqueue(() => startServer(mode)));
    ipcMain.handle('server:stop', () => enqueue(() => stopServer()));
    ipcMain.handle('settings:listener', (event, value) => {
      if (!trustedSettings(event)) throw Error('仅桌面设置窗口可修改本机监听设置。');
      return enqueue(async () => {
        state.listener = await saveListener(dirname(settingsPath), value,
          state.server === 'running' ? state.managementUrl : undefined);
        publish();
      });
    });
    ipcMain.handle('desktop:restart-cdp', () => enqueue(() => restartToCdp()));
    ipcMain.handle('desktop:restart-antigravity-cdp', () => enqueue(() => restartAntigravityToCdp()));
    ipcMain.handle('settings:close-action', async (_event, value) => {
      closeAction = validCloseAction(value);
      await saveMode();
      publish();
      return { ...state, closeAction };
    });
    ipcMain.handle('settings:avatar', (event, input) => {
      if (!trustedSettings(event)) throw Error('请从桌面设置修改电脑头像。');
      const dir = dataDirectory();
      return machineAvatar(dir, machineIdentity(dir), input);
    });
    ipcMain.handle('configuration:get', () => configuration.view());
    ipcMain.handle('codex:dialog', (event, choice) => {
      if (!trustedSettings(event) || !state.engines.includes('codex') || state.server !== 'running' || !state.cdp.cdp) {
        throw Error('请在电脑端接入 Codex 的 CDP 窗口。');
      }
      if (choice && (typeof choice.operation !== 'string' || !choice.operation.startsWith('dialog:'))) {
        throw Error('不支持此弹窗操作。');
      }
      return configuration.codexDialog(choice);
    });
    ipcMain.handle('client:diagnostics', async (event, body) => {
      if (quitting || !trustedSettings(event)) throw Error('请从本机桌面端发起自检。');
      if (body?.action === 'export') {
        const report = diagnostics.view();
        if (report.running || !report.rows.length) throw Error('请先完成自检。');
        const { filePath, canceled } = await dialog.showSaveDialog(mainWindow, {
          title: '导出功能自检报告', defaultPath: 'MORAI-功能自检-' + Date.now() + '.json',
          filters: [{ name: 'JSON', extensions: ['json'] }]
        });
        if (!canceled && filePath && trustedSettings(event)) {
          await writeFile(filePath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
          return { saved: true };
        }
        return { saved: false };
      }
      return diagnostics.request(body);
    });
    ipcMain.handle('configuration:software', async (event, body) => {
      if (!trustedSettings(event)) throw Error('请从桌面设置管理客户端。');
      const result = await configuration.software(body);
      if (!result.job?.running) {
        if (body?.action === 'ack') void checkSoftwareAlerts().catch(() => {});
        if (['install', 'upgrade'].includes(result.job?.action)) void refreshCdp(true);
      }
      return result;
    });
    ipcMain.handle('configuration:primary-status', (event, refresh) => {
      if (!trustedSettings(event)) throw Error('仅桌面设置窗口可查看共享状态。');
      return configuration.primaryStatus(refresh);
    });
    ipcMain.handle('configuration:save', (_event, revision, config) => configuration.save(revision, config));
    ipcMain.handle('configuration:pair', (_event, action, revision, code) => configuration.pair(action, revision, code));
    ipcMain.handle('configuration:long-code', () => configuration.longCode());
    ipcMain.handle('relay:get', () => configuration.relayGet());
    ipcMain.handle('relay:save', async (_event, payload) => {
      const res = await configuration.relaySave(payload);
      void refreshQrEndpoints();
      return res;
    });
    ipcMain.handle('relay:revoke-device', (_event, id) => configuration.relayRevokeDevice(id));
    ipcMain.handle('relay:delete-device', (_event, id) => configuration.relayDeleteDevice(id));
    ipcMain.handle('relay:rotate-identity', async () => {
      const res = await configuration.relayRotateIdentity();
      void refreshQrEndpoints();
      return res;
    });
    ipcMain.handle('pairing:origin', (_event, origin) => selectQrEndpoint(origin));
    ipcMain.handle('link:open', async (event, kind) => {
      if (['speech', 'tts', 'primary'].includes(kind)) {
        if (!trustedSettings(event) || !state.managementUrl) throw new Error('请先启动 MORAI 服务。');
        const url = new URL(state.managementUrl);
        const fragment = new URLSearchParams(url.hash.slice(1));
        if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/settings' || !fragment.get('manage'))
          throw new Error('配置中心链接不可用，请重启服务。');
        fragment.set('section', 'config-' + kind);
        url.hash = fragment.toString();
        await shell.openExternal(url.href);
        return;
      }
      if (kind === 'relay-portal') {
        await shell.openExternal(relayPortalUrl);
        return;
      }
      if (kind !== 'pairing') return;
      const url = state.pairingUrl && new URL(state.pairingUrl);
      if (url && ['http:', 'https:'].includes(url.protocol)) await shell.openExternal(url.href);
    });
    Menu.setApplicationMenu(null);
    if (!state.clientPreview) await voiceInput.start().catch(() => appendLog('语音输入启动失败，请检查本地 Voice 3.0 组件。'));
    createTray();
    createWindow();
    void refreshCdp(true);
    startCdpPolling();
    setInterval(() => void checkSoftwareAlerts().catch(() => {}), 90000).unref();
    if (state.clientPreview) return;
    void enqueue(() => startServer(state.mode));
    try { setupUpdates(); } catch (error) { appendLog('多电脑更新未启用。' + error.message); }
    try { closeControl = await serveControl(dirname(settingsPath), controlDesktop); }
    catch (error) { appendLog('本机命令控制未启用。' + error.message); }
    if (app.isPackaged) {
      setTimeout(() => void checkUpdates(), 5000).unref();
      setInterval(() => void checkUpdates(), 6 * 3600000).unref();
    }
  });
}
