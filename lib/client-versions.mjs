import { execFile } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { desktopExecutable, runningAppProcessesBatch } from './desktop-process.mjs';
import { engineCatalog } from './engine-selection.mjs';
import { detectCodexInstall } from './platform.mjs';
import { detectAntigravityInstall } from './providers/antigravity/platform.mjs';
import { desktopChatInstall } from './providers/desktop-chat/platform.mjs';
import { detectKimiDesktopInstall } from './providers/kimi/platform.mjs';
import { kimiCompatibility, kimiVersion, testedKimiVersions } from './providers/kimi/compatibility.mjs';
import { moraiVersion } from './version.mjs';

const execute = promisify(execFile);
const version = value => typeof value === 'string' && /^v?\d+(?:\.\d+){1,3}(?:[-+][\w.+-]+)?$/i.test(value) &&
  value.length <= 64 ? value.replace(/^v/i, '') : '';

async function desktopPath(id, archive) {
  if (id === 'codex') return desktopExecutable((await detectCodexInstall(archive)).archive).desktopPath;
  if (id === 'kimi') return detectKimiDesktopInstall()?.desktopPath;
  if (id === 'antigravity') return detectAntigravityInstall()?.desktopPath;
  return desktopChatInstall(id)?.desktopPath;
}

// Store Codex.exe may report Chromium's file version. Use the installed and
// running package paths separately, including when both builds still exist.
export function packagedVersion(id, path) {
  if (id === 'codex') return version(/\\OpenAI\.Codex_(\d+\.\d+\.\d+\.\d+)_/i.exec(path)?.[1]);
  if (id === 'workbuddy') return version(/\\versions\\([\d.]+)\\WorkBuddy-app\.exe$/i.exec(path)?.[1]);
  return '';
}

export async function windowsVersions(targets) {
  // Treat local paths as data, including paths containing spaces and quotes.
  const script = [
    '$items = $env:MORAI_VERSION_FILES | ConvertFrom-Json',
    '$result = @{}',
    'foreach ($item in $items) {',
    '  $file = Get-Item -LiteralPath $item.path -ErrorAction SilentlyContinue',
    '  if (!$file) { continue }',
    '  $version = $file.VersionInfo.FileVersion',
    '  if ($item.key -eq "doubao" -and $file.Directory.Name -eq "app") {',
    '    $manifest = Get-Item -LiteralPath (Join-Path $file.DirectoryName "manifest.json") -ErrorAction SilentlyContinue',
    '    $version = if ($manifest) { (Get-Content -LiteralPath $manifest.FullName -Encoding UTF8 -Raw | ConvertFrom-Json).version }',
    '    if ($manifest.LastWriteTime -gt $file.LastWriteTime) { $file = $manifest }',
    '  }',
    '  $started = if ($item.pid) { (Get-Process -Id $item.pid -ErrorAction SilentlyContinue).StartTime }',
    '  $result[$item.key] = @{ installed = $version; active = if ($started -and $started -ge $file.LastWriteTime) { $version } }',
    '}',
    'ConvertTo-Json -Compress -InputObject $result'
  ].join('\n');
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, timeout: 5000, env: { ...process.env, MORAI_VERSION_FILES: JSON.stringify(targets) }
  });
  return JSON.parse(stdout);
}

export async function readDesktopVersions(ids, archive, probe) {
  const targets = [];
  for (const key of ids) {
    const path = await desktopPath(key, archive).catch(() => '');
    if (path) targets.push({ key, desktopPath: path, processNames: [basename(path)] });
  }
  if (!targets.length) return {};
  const running = await runningAppProcessesBatch(targets).catch(() => null);
  const files = targets.map(({ key, desktopPath: path }) => ({ key, path, pid: running?.[key]?.pid }));
  const versions = process.platform === 'win32' ? await windowsVersions(files).catch(() => ({})) : {};
  if (process.platform === 'darwin') {
    await Promise.all(files.map(async ({ key, path }) => {
      const plist = join(dirname(path), '..', 'Info.plist');
      const info = await execute('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist],
        { timeout: 3000 }).catch(() => null);
      versions[key] = { installed: info?.stdout.trim() };
    }));
  }
  return Object.fromEntries(await Promise.all(files.map(async ({ key, path }) => {
    const proc = running?.[key];
    const installed = packagedVersion(key, path) || version(versions[key]?.installed);
    const active = proc && !proc.multiple ? packagedVersion(key, proc.path) || version(versions[key]?.active) : '';
    const test = probe && await probe(key, proc);
    return [key, { installed, active, running: running ? Boolean(proc) : null, multiple: Boolean(proc?.multiple), ...(test && { test }) }];
  })));
}

async function kimiAccount(provider) {
  const info = await provider.versionInfo().catch(() => null);
  const installed = kimiVersion(info?.installed);
  const runtimes = (info?.runtimes ?? []).map(item => {
    const source = ['desktop', 'cli', 'acp'].includes(item.source) ? item.source : 'kap';
    const version = kimiVersion(item.version);
    const notice = kimiCompatibility(version, item.issue, { installed, source });
    return { source, version, ...(notice && { notice: notice.summary + '。' + notice.detail }) };
  });
  return { label: provider.accountLabel, installed, runtimes, unavailable: !info };
}

// Only probe enabled clients on demand. Never return raw process records,
// home directories, credentials or endpoints to the configuration page.
export async function clientVersions({ engines, providers, archive, readDesktops = readDesktopVersions }) {
  const allowed = engineCatalog.filter(item => engines.includes(item.id));
  const [desktops, accounts] = await Promise.all([
    readDesktops(allowed.map(item => item.id), archive),
    Promise.all(providers.filter(p => engines.includes('kimi') && p.client === 'kimi' && p.versionInfo).map(kimiAccount))
  ]);
  const clients = allowed.map(({ id, label, cli }) => ({
    id, label, desktop: desktops[id] ?? null, ...(cli && { cli: true }),
    ...(id === 'kimi' && { accounts, tested: testedKimiVersions })
  }));
  return { moraiVersion, clients };
}
