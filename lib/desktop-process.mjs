import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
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
  return stdout.split(/\r?\n/).map(line => line.trim().match(/^(\d+)\s+(.+)$/)?.slice(1)).filter(Boolean)
    .filter(([, command]) => (command === desktopPath || command.startsWith(desktopPath + ' ')) && !isChildProcessCommand(command) &&
      !(/\/WorkBuddy(?:-app)?$/i.test(desktopPath) && /(?:^|\s)--stdio(?:\s|$)/.test(command)))
    .map(([pid, command]) => ({ pid: Number(pid), path: desktopPath, ...processEntry(command) }));
}

export function parseWindowsTasklistImageNames(stdout) {
  const names = new Set();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const match = line.trim().match(/^"([^"]+)"/);
    if (match?.[1]) names.add(match[1].toLowerCase());
  }
  return names;
}

async function runningWindowsImageNames() {
  try {
    const { stdout } = await execute('tasklist.exe', ['/FO', 'CSV', '/NH'], {
      windowsHide: true,
      timeout: 6000,
      maxBuffer: 4 * 1024 * 1024
    });
    return parseWindowsTasklistImageNames(stdout);
  } catch {
    return null;
  }
}

export async function runningAppProcessesBatch(targets) {
  const results = Object.fromEntries(targets.map(item => [item.key, undefined]));
  if (!targets.length) return results;

  if (process.platform === 'darwin') {
    const { stdout } = await execute('ps', ['-axo', 'pid=,args=']);
    for (const target of targets) {
      const matches = parseUnixDesktopProcesses(stdout, target.desktopPath);
      results[target.key] = matches.length ? { ...matches[0], multiple: matches.length > 1 } : undefined;
    }
    return results;
  }

  // Fast ~35ms native Windows pre-check: avoid spawning PowerShell/WMI when target apps are not running.
  const activeImages = await runningWindowsImageNames();
  const activeTargets = activeImages
    ? targets.filter(target => target.processNames.some(name => activeImages.has(name.toLowerCase())))
    : targets;
  if (!activeTargets.length) return results;

  const uniqueNames = [...new Set(activeTargets.flatMap(target => target.processNames.map(name => name.replace(/'/g, ''))))];
  const filter = uniqueNames.map(name => `Name = '${name}'`).join(' OR ');
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $processes = Get-CimInstance Win32_Process -Filter "__FILTER__"
    ConvertTo-Json -Compress -InputObject @($processes | ForEach-Object {
      if ($_.CommandLine -notmatch '(?:^|\s)"?--(?:type|import)=') {
        @{ pid = $_.ProcessId; path = $_.ExecutablePath; command = $_.CommandLine }
      }
    })
  `.replace('__FILTER__', filter)], { windowsHide: true, timeout: 15000 });

  const entries = JSON.parse(stdout || '[]');
  for (const target of activeTargets) {
    const expectedPath = normalize(target.desktopPath).toLowerCase();
    const matches = entries
      .filter(entry => entry.path && normalize(entry.path).toLowerCase() === expectedPath &&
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
