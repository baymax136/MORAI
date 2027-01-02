import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { desktopExecutable, matchesWindowsDesktop, parseUnixDesktopProcesses, parseWindowsTasklistImageNames, runningAppProcessesBatch } from '../lib/desktop-process.mjs';

test('desktop executable resolution covers macOS bundles and Windows installations', () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-desktop-process-'));
  try {
    const macResources = join(root, 'ChatGPT.app', 'Contents', 'Resources');
    const macBinaries = join(root, 'ChatGPT.app', 'Contents', 'MacOS');
    mkdirSync(macResources, { recursive: true });
    mkdirSync(macBinaries, { recursive: true });
    const macArchive = join(macResources, 'app.asar');
    const macBinary = join(macBinaries, 'ChatGPT');
    writeFileSync(macArchive, '');
    writeFileSync(macBinary, '');
    assert.deepEqual(desktopExecutable(macArchive, 'darwin'), {
      desktopDir: macBinaries, desktopName: 'ChatGPT', desktopPath: macBinary
    });

    const windowsApp = join(root, 'windows', 'app');
    const windowsResources = join(windowsApp, 'resources');
    mkdirSync(windowsResources, { recursive: true });
    const windowsArchive = join(windowsResources, 'app.asar');
    const windowsBinary = join(windowsApp, 'ChatGPT.exe');
    writeFileSync(windowsArchive, '');
    writeFileSync(windowsBinary, '');
    assert.deepEqual(desktopExecutable(windowsArchive, 'win32'), {
      desktopDir: windowsApp, desktopName: 'ChatGPT.exe', desktopPath: windowsBinary
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('macOS process parsing keeps only the matching main desktop and extracts CDP port', () => {
  const path = '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
  const processes = parseUnixDesktopProcesses(`
    321 ${path} --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222
    322 ${path} --type=renderer --remote-debugging-port=9222
    999 /Applications/Other.app/Contents/MacOS/Other
  `, path);
  assert.equal(processes.length, 1);
  assert.equal(processes[0].pid, 321);
  assert.equal(processes[0].port, 9222);
});

test('macOS 只识别 WorkBuddy 自己的 Electron 主进程，排除 stdio 后台进程', () => {
  const path = '/Applications/WorkBuddy.app/Contents/MacOS/Electron';
  const processes = parseUnixDesktopProcesses(`
    123 ${path} --experimental-async-context-frame /Applications/WorkBuddy.app/Contents/Resources/app.asar/main/daemon-app-server-entry.js --stdio
    124 /Applications/Other.app/Contents/MacOS/Electron --remote-debugging-port=1234
    125 ${path} --remote-debugging-port=5678
    126 ${path} --type=renderer`, path);
  assert.deepEqual(processes.map(({pid, port}) => [pid, port]), [[125, 5678]]);
});

test('Windows 商店更新后只允许同一 Codex 包的版本目录变化', () => {
  const current = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1209.5187.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe';
  const previous = current.replace('5187', '2770');
  assert.ok(matchesWindowsDesktop(current, previous.toUpperCase()));
  assert.ok(matchesWindowsDesktop('C:\\Tools\\Example.exe', 'c:/tools/example.exe'));
  for (const path of [
    undefined, previous.replace('C:', 'D:'), previous.replace('Program Files', 'Users'),
    previous.replace('2p2nqsd0c76g0', 'otherfirm0000'), previous.replace('x64', 'arm64'),
    previous.replace('ChatGPT.exe', 'Codex.exe'), previous.replace('OpenAI.Codex', 'Other.Codex'),
    previous.replace('2770', 'preview'), previous.replace('app\\', 'app\\resources\\')
  ]) assert.equal(matchesWindowsDesktop(current, path), false, path);
  assert.equal(matchesWindowsDesktop('C:\\Temp\\app-2\\ChatGPT.exe', 'C:\\Temp\\app-1\\ChatGPT.exe'), false);
});

test('Windows tasklist parsing extracts lowercase image names and batch check skips PowerShell for absent apps', async () => {
  const names = parseWindowsTasklistImageNames([
    '"System Idle Process","0","Services","0","8 K"',
    '"Antigravity.exe","66772","Console","1","200,000 K"',
    '"Codex.exe","12345","Console","1","150,000 K"'
  ].join('\r\n'));
  assert.equal(names.has('antigravity.exe'), true);
  assert.equal(names.has('codex.exe'), true);
  assert.equal(names.has('chatgpt.exe'), false);

  if (process.platform === 'win32') {
    const start = Date.now();
    const res = await runningAppProcessesBatch([
      { key: 'absent', desktopPath: 'C:\\Nonexistent\\MoraiFakeApp999.exe', processNames: ['MoraiFakeApp999.exe'] }
    ]);
    assert.equal(res.absent, undefined);
    assert.ok(Date.now() - start < 3000, 'absent app should short-circuit via tasklist without spawning PowerShell');
  }
});
