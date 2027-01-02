import { execFile, spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { access, copyFile, lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { checkRelease, downloadRelease, newer, targetFor } from './updates.mjs';

const run = promisify(execFile);

export function automaticTarget(platform, arch, portable) {
  const target = targetFor(platform, arch, portable);
  if (target.kind === 'mac') target.file = target.file.replace(/\.dmg$/, '.zip');
  return target;
}

export async function fileDigest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function startWindowsUpdate(file, release, installed) {
  // Run outside the application directory, which the installer replaces.
  const helper = join(dirname(file), 'MORAI-Update.exe');
  await copyFile(join(process.resourcesPath, 'MORAI-Update.exe'), helper);
  return new Promise((resolve, reject) => {
    const child = spawn(helper, [release.kind, String(process.pid), release.digest, installed], {
      detached: true, windowsHide: true, cwd: dirname(file), stdio: ['ignore', 'pipe', 'ignore']
    });
    let text = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(Error('安装助手没有响应，请在本机重试。'));
    }, 90000);
    child.stdout.on('data', data => {
      text += data;
      if (!text.includes('READY')) return;
      clearTimeout(timer);
      child.stdout.destroy();
      child.unref();
      resolve();
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(Error(({ 3: '不是有效的 MORAI 安装包。', 4: '上次便携版备份仍在，请检查目录。',
        5: '安装包校验失败，保留原版本。' })[code] || '安装助手启动失败，请检查写入权限和系统提示。'));
    });
  });
}

// Stage on the same volume. Only the new, private staging folder is removed
// after failure. A successful switch retains the old .app until the next boot.
export async function replaceMacApp(file, appPath, release, execute = run) {
  const parent = dirname(appPath);
  if (basename(appPath) !== 'MORAI.app' || !(await lstat(appPath)).isDirectory()) throw Error('请先将 MORAI 放入「应用程序」再更新。');
  await access(parent, constants.W_OK);
  const staging = await mkdtemp(join(parent, '.morai-install-'));
  const next = join(staging, 'MORAI.app');
  const backup = appPath + '.' + release.digest + '.morai-previous';
  let moved = false;
  try {
    await execute('/usr/bin/ditto', ['-x', '-k', file, staging]);
    if (!(await lstat(next)).isDirectory()) throw Error('Mac 更新包缺少应用。');
    const plist = join(next, 'Contents', 'Info.plist');
    const read = async key => (await execute('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist])).stdout.trim();
    if (await read('CFBundleIdentifier') !== 'com.huivos.morai' || await read('CFBundleShortVersionString') !== release.version) {
      throw Error('Mac 应用标识或版本不匹配。');
    }
    const binary = join(next, 'Contents', 'MacOS', 'MORAI');
    const info = await execute('/usr/bin/file', ['-b', binary]);
    if (!info.stdout.includes(release.arch === 'arm64' ? 'arm64' : 'x86_64')) {
      throw Error('Mac 应用芯片类型不匹配。');
    }
    await execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', next]);
    await access(binary, constants.X_OK);
    if (await lstat(backup).catch(() => null)) throw Error('上一次安装的备份仍在，请检查应用目录。');
    await rename(appPath, backup);
    moved = true;
    await rename(next, appPath);
    moved = false;
  } catch (error) {
    if (moved) await rename(backup, appPath);
    throw error;
  } finally { await rm(staging, { recursive: true, force: true }).catch(() => {}); }
}

export function nativeInstaller({ dir, version, relaunch, quit, packaged, platform = process.platform,
  arch = process.arch, portable = process.env.PORTABLE_EXECUTABLE_FILE, executable = process.execPath,
  check = checkRelease, download = downloadRelease, windows = startWindowsUpdate, mac = replaceMacApp }) {
  const target = () => automaticTarget(platform, arch, portable);
  const folder = join(dir, 'official');
  const binary = () => platform === 'darwin' ? resolve(executable, '../../..') : (portable || executable);
  const path = () => join(folder, target().file);
  async function prepare(progress) {
    if (!packaged) throw Error('开发环境不能自动替换安装包，请使用打包后的桌面版。');
    const release = await check(target());
    if (!newer(release.version, version)) return null;
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await rm(path() + '.part', { force: true });
    const digest = await download(release, path(), progress);
    return { version: release.version, kind: release.kind, digest, arch };
  }
  async function install(release) {
    if (!packaged || release.kind !== target().kind || release.arch !== arch || !newer(release.version, version) ||
        !/^[a-f0-9]{64}$/.test(release.digest) || await fileDigest(path()) !== release.digest) {
      throw Error('安装包内容或系统类型已改变，请重新检查。');
    }
    if (release.kind === 'mac') {
      await mac(path(), binary(), release);
      relaunch();
    } else await windows(path(), release, binary());
    quit();
  }
  async function finish(release) {
    if (!release || !/^[a-f0-9]{64}$/.test(release.digest) || newer(release.version, version) ||
        target().kind !== release.kind) return;
    await rm(path(), { force: true }).catch(() => {});
    if (platform === 'win32') await rm(join(folder, 'MORAI-Update.exe'), { force: true }).catch(() => {});
    if (release.kind === 'Setup') return;
    const backup = binary() + '.' + release.digest + '.morai-previous';
    await rm(backup, { recursive: release.kind === 'mac', force: true }).catch(() => {});
  }
  return { prepare, install, finish };
}
