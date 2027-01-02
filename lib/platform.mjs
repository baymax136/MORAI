import { execFile, execFileSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';
import { promisify } from 'node:util';

const findWindowsPackage = ['-NoProfile', '-Command',
  '(Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation'];
const exec = promisify(execFile);
// Electron exposes ASAR archives as directories through node:fs.
const statArchive = process.versions.electron ? createRequire(import.meta.url)('original-fs').statSync : statSync;

function archiveExists(path) {
  try { return Boolean(path && statArchive(path, { throwIfNoEntry: false })?.isFile()); }
  catch { return false; }
}

function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch { return false; }
}

function macInstall(archive) {
  if (!archiveExists(archive)) return;
  const resources = dirname(archive);
  const binary = [
    join(resources, 'codex-cli', 'bin', 'codex'),
    join(resources, 'codex')
  ].find(executable);
  if (binary) return { archive, binary };
}

export function dataDirectory(platform = process.platform, env = process.env, home = homedir()) {
  if (env.MORAI_DATA_DIR) return env.MORAI_DATA_DIR;
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support', 'MORAI');
  return join(env.LOCALAPPDATA || home, 'MORAI');
}

export function codexInstall(override) {
  let archive = override;
  if (process.platform === 'darwin') {
    if (archive) {
      const install = macInstall(archive);
      if (install) return install;
      throw new Error('指定的 Codex 安装包缺少 app.asar 或内置 codex 程序。');
    }
    for (const app of ['ChatGPT.app', 'Codex.app']) {
      for (const folder of ['/Applications', join(homedir(), 'Applications')]) {
        const install = macInstall(join(folder, app, 'Contents', 'Resources', 'app.asar'));
        if (install) return install;
      }
    }
  }
  if (!archive && process.platform === 'win32') {
    const root = execFileSync('powershell.exe', findWindowsPackage, { encoding: 'utf8', windowsHide: true, timeout: 6000 }).trim();
    if (root) archive = join(root, 'app', 'resources', 'app.asar');
  }
  if (!archiveExists(archive)) throw new Error('找不到 Codex 安装包，请使用 --archive 指定 app.asar。');
  const binary = join(dirname(archive), process.platform === 'win32' ? 'codex.exe' : 'codex');
  if (!executable(binary)) throw new Error('找不到安装包旁的 Codex 可执行文件。请等待 Codex 更新完成后重试，或检查 MORAI_CODEX_BIN 设置。');
  return { archive, binary };
}

// Store updates can leave the running desktop's app.asar behind while moving
// the CLI. Only an explicit archive is a pin, even across guard restarts.
export function createCodexInstallResolver({ archive, hint, discover = codexInstall } = {}) {
  let current;
  return () => {
    if (current && executable(current.binary) && archiveExists(current.archive)) return current;
    if (archive) current = codexInstall(archive);
    else if (hint) {
      try { current = codexInstall(hint); }
      catch { current = discover(); }
      finally { hint = undefined; }
    } else {
      current = discover();
    }
    return current;
  };
}

export async function detectCodexInstall(archive) {
  if (archive || process.platform !== 'win32') return codexInstall(archive);
  const { stdout } = await exec('powershell.exe', findWindowsPackage, { windowsHide: true, timeout: 6000 });
  const root = stdout.trim();
  if (!root) throw new Error('找不到 Codex 安装包。');
  return codexInstall(join(root, 'app', 'resources', 'app.asar'));
}

export function nativeWorkspacePath(value, platform = process.platform, home = homedir()) {
  const input = typeof value === 'string' ? value.trim() : '';
  if (platform === 'win32') {
    const local = input.replace(/^\\\\\?\\(?=[a-z]:[\\/])/i, '');
    if (!/^[a-z]:[\\/]/i.test(local) || /[<>:"|?*\p{Cc}]/u.test(local.slice(2))) {
      throw new Error('请输入电脑上带盘符的完整文件夹路径，例如 D:\\Projects\\demo。');
    }
    return win32.normalize(local);
  }
  const expanded = input === '~' ? home : input.startsWith('~/') ? posix.join(home, input.slice(2)) : input;
  if (!posix.isAbsolute(expanded) || /\p{Cc}/u.test(expanded)) throw new Error('请输入绝对文件夹路径，例如 /Users/你的用户名/Projects/demo。');
  return posix.normalize(expanded);
}
