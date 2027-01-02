import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export function desktopExecutable(archive, platform = process.platform) {
  const resources = dirname(archive);
  const desktopDir = platform === 'darwin' ? join(resources, '..', 'MacOS') : dirname(resources);
  const desktopName = (platform === 'darwin' ? ['ChatGPT', 'Codex'] : ['ChatGPT.exe', 'Codex.exe'])
    .find(name => existsSync(join(desktopDir, name)));
  if (!desktopName) throw new Error('找不到 Codex 桌面启动程序。');
  return { desktopDir, desktopName, desktopPath: join(desktopDir, desktopName) };
}

function processEntry(command) {
  return { command, port: Number(command.match(/(?:^|\s)"?--remote-debugging-port=(\d{1,5})"?(?=\s|$)/)?.[1] || 0) };
}

function isChildProcessCommand(command) {
  return /(?:^|\s)"?--(?:type|import)=/.test(command || '');
}

export function parseUnixDesktopProcesses(stdout, desktopPath) {
  const workBuddy = /\/(?:WorkBuddy(?:-app)?|WorkBuddy\.app\/Contents\/MacOS\/Electron)$/i.test(desktopPath);
  return stdout.split(/\r?\n/).map(line => line.trim().match(/^(\d+)\s+(.+)$/)?.slice(1)).filter(Boolean)
    .filter(([, command]) => (command === desktopPath || command.startsWith(desktopPath + ' ')) && !isChildProcessCommand(command) &&
      !(workBuddy && /(?:^|\s)--stdio(?:\s|$)/.test(command)))
    .map(([pid, command]) => ({ pid: Number(pid), path: desktopPath, ...processEntry(command) }));
}

// A Store update can register a new package while the old desktop is still
// running. Allow only its version component to differ, never the publisher,
// architecture, install root or executable. Both versions count as multiple.
const storeCodexPath = /^([a-z]:\\(?:program files\\)?windowsapps\\openai\.codex_)\d+\.\d+\.\d+\.\d+(_(?:x64|arm64|x86)__[a-z0-9]{13}\\app\\(?:chatgpt|codex)\.exe)$/;

export function matchesWindowsDesktop(expectedPath, processPath) {
  if (!processPath) return false;
  const expected = win32.normalize(expectedPath).toLowerCase();
  const actual = win32.normalize(processPath).toLowerCase();
  if (expected === actual) return true;
  const installed = storeCodexPath.exec(expected);
  const running = installed && storeCodexPath.exec(actual);
  return Boolean(running && installed[1] === running[1] && installed[2] === running[2]);
}

export function parseWindowsTasklistImageNames(stdout) {
  const names = new Set();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const match = line.trim().match(/^"([^"]+)"/);
    if (match?.[1]) names.add(match[1].toLowerCase());
  }
  return names;
}

async function runningWindowsImageNames(targets) {
  // Single-client checks should not enumerate every process on a busy desktop.
  const names = new Set(targets.flatMap(target => target.processNames));
  const [name] = names;
  const filter = names.size === 1 && /^[\w .()-]+\.exe$/i.test(name) ? ['/FI', 'IMAGENAME eq ' + name] : [];
  try {
    const { stdout } = await execute('tasklist.exe', [...filter, '/FO', 'CSV', '/NH'], {
      windowsHide: true,
      timeout: 6000,
      maxBuffer: 4 * 1024 * 1024
    });
    return parseWindowsTasklistImageNames(stdout);
  } catch {
    return null;
  }
}

// Query only visible top-level windows of matched desktop applications.
// Do not collect titles, command lines or paths in the public process view.
const windowProbe = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class MoraiWindow {
  public bool hung, focused, minimized;
  private delegate bool Callback(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Callback fn, IntPtr data);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool IsHungAppWindow(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  public static MoraiWindow[] Read(uint process) {
    var result=new List<MoraiWindow>();
    EnumWindows(delegate(IntPtr handle,IntPtr data) {
      uint pid;
      GetWindowThreadProcessId(handle,out pid);
      if(pid==process && IsWindowVisible(handle))
        result.Add(new MoraiWindow { hung=IsHungAppWindow(handle), focused=handle==GetForegroundWindow(), minimized=IsIconic(handle) });
      return true;
    },IntPtr.Zero);
    return result.ToArray();
  }
}
'@
`;

export async function runningAppProcessesBatch(targets, { health = false } = {}) {
  const results = Object.fromEntries(targets.map(item => [item.key, undefined]));
  if (!targets.length) return results;

  if (process.platform === 'darwin') {
    const { stdout } = await execute('/bin/ps', ['-axww', '-o', 'pid=,args='], { maxBuffer: 8 * 1024 * 1024, timeout: 5000 });
    for (const target of targets) {
      const matches = parseUnixDesktopProcesses(stdout, target.desktopPath);
      results[target.key] = matches.length ? { ...matches[0], multiple: matches.length > 1 } : undefined;
    }
    return results;
  }

  // Native Windows pre-check: avoid spawning PowerShell/WMI when target apps are not running.
  const activeImages = await runningWindowsImageNames(targets);
  const activeTargets = activeImages
    ? targets.filter(target => target.processNames.some(name => activeImages.has(name.toLowerCase())))
    : targets;
  if (!activeTargets.length) return results;

  const uniqueNames = [...new Set(activeTargets.flatMap(target => target.processNames.map(name => name.replace(/'/g, ''))))];
  const filter = uniqueNames.map(name => `Name = '${name}'`).join(' OR ');
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    __WINDOWS__
    $processes = Get-CimInstance Win32_Process -Filter "__FILTER__"
    ConvertTo-Json -Depth 5 -Compress -InputObject @($processes | ForEach-Object {
      if ($_.CommandLine -notmatch '(?:^|\s)"?--(?:type|import)=') {
        $entry = @{ pid = $_.ProcessId; path = $_.ExecutablePath; command = $_.CommandLine; started = $_.CreationDate.ToFileTimeUtc().ToString() }
        if (__HEALTH__) { $entry.windows = [MoraiWindow]::Read($_.ProcessId) }
        $entry
      }
    })
  `.replace('__FILTER__', filter).replace('__WINDOWS__', health ? windowProbe : '').replace('__HEALTH__', health ? '$true' : '$false')],
  { windowsHide: true, timeout: 15000 });

  const entries = JSON.parse(stdout || '[]');
  for (const target of activeTargets) {
    const matches = entries
      .filter(entry => matchesWindowsDesktop(target.desktopPath, entry.path) &&
        !(/WorkBuddy(?:-app)?\.exe$/i.test(entry.path) && /(?:^|\s)--stdio(?:\s|$)/.test(entry.command)))
      .map(entry => ({ ...entry, ...processEntry(entry.command) }));
    results[target.key] = matches.length ? { ...matches[0], multiple: matches.length > 1 } : undefined;
  }
  return results;
}

export async function runningAppProcess(desktopPath, processNames = ['ChatGPT.exe', 'Codex.exe']) {
  const batch = await runningAppProcessesBatch([{ key: 'app', desktopPath, processNames }]);
  return batch.app;
}

export async function runningDesktop(desktopPath) {
  return runningAppProcess(desktopPath, ['ChatGPT.exe', 'Codex.exe']);
}

export async function desktopProcessRunning(desktopName) {
  if (process.platform === 'darwin') {
    try {
      await execute('pgrep', ['-x', desktopName]);
      return true;
    } catch (error) {
      if (error.code === 1) return false;
      throw error;
    }
  }
  const { stdout } = await execute('tasklist.exe', ['/FI', 'IMAGENAME eq ' + desktopName, '/FO', 'CSV', '/NH'], {
    windowsHide: true, timeout: 6000
  });
  return stdout.trim().startsWith('"');
}
