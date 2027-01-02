import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { automaticTarget, nativeInstaller, replaceMacApp } from '../desktop/update-installer.mjs';
import { latest } from '../desktop/updates.mjs';

const downloadPage = readFileSync(new URL('../public/download.html', import.meta.url), 'utf8');
const digest = text => createHash('sha256').update(text).digest('hex');
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'morai-installer-qa-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));
  return dir;
}

test('在线批次按 Windows 安装方式、Mac 芯片各自匹配官网下载页', () => {
  for (const [platform, arch, portable, name] of [
    ['win32', 'x64', '', 'MORAI-Windows-x64-Setup.exe'],
    ['win32', 'x64', 'custom.exe', 'MORAI-Windows-x64-Portable.exe'],
    ['darwin', 'arm64', '', 'MORAI-Mac-arm64.zip'],
    ['darwin', 'x64', '', 'MORAI-Mac-x64.zip']
  ]) {
    const target = automaticTarget(platform, arch, portable);
    assert.equal(latest(downloadPage, target).file, name);
  }
  assert.throws(() => automaticTarget('linux', 'x64'));
});

test('安装前再次验证实际文件，区分安装版和便携版，启动助手前不关闭桌面', async t => {
  const dir = folder(t);
  for (const portable of ['', join(dir, 'MORAI Portable.exe')]) {
    const executable = join(dir, 'Program Files', 'MORAI.exe');
    let installed, quit = false, path;
    const options = { dir, version: '1.0.0', platform: 'win32', arch: 'x64', portable, executable,
      packaged: true, check: async target => ({ ...target, version: '1.0.1' }),
      download: async (_, file) => { path = file; writeFileSync(file, 'verified'); return digest('verified'); },
      windows: async (file, release, dest) => { installed = { file, release, dest }; }, quit: () => { quit = true; } };
    const installer = nativeInstaller(options);
    const release = await installer.prepare();
    writeFileSync(path, 'corrupt');
    await assert.rejects(installer.install(release), /已改变/);
    assert.equal(installed, undefined);
    assert.equal(quit, false);
    writeFileSync(path, 'verified');
    await assert.rejects(nativeInstaller({ ...options, windows: async () => { throw Error('权限不足'); } }).install(release));
    assert.equal(quit, false);
    await installer.install(release);
    assert.equal(installed.dest, portable || executable);
    assert.equal(installed.release.kind, portable ? 'Portable' : 'Setup');
    assert.equal(quit, true);
    await installer.finish(release);
    assert.ok(existsSync(path));
    await nativeInstaller({ ...options, version: '1.0.1' }).finish(release);
    assert.ok(!existsSync(path));
    assert.equal(await nativeInstaller({ ...options, version: '1.0.2' }).prepare(), null);
    await assert.rejects(nativeInstaller({ ...options, packaged: false }).prepare(), /开发环境/);
  }
});

test('Mac 更新核对标识、版本、架构和签名，验证失败保留原应用，成功后保留上一版至确认启动', async t => {
  const dir = folder(t);
  const base = join(dir, 'MORAI.app');
  const exe = root => join(root, 'Contents', 'MacOS', 'MORAI');
  const populate = (root, content) => {
    mkdirSync(dirname(exe(root)), { recursive: true });
    writeFileSync(exe(root), content);
    chmodSync(exe(root), 0o755);
  };
  populate(base, 'original');
  let invalid;
  const run = async (command, args) => {
    if (command.endsWith('/ditto')) return populate(join(args.at(-1), 'MORAI.app'), 'updated');
    if (command.endsWith('/plutil')) {
      if (invalid === args[1]) return { stdout: 'invalid' };
      return { stdout: args[1] === 'CFBundleIdentifier' ? 'com.huivos.morai' : '1.0.1' };
    }
    if (command.endsWith('/file')) return { stdout: invalid === 'arch' ? 'x86_64' : 'arm64' };
    assert.equal(command, '/usr/bin/codesign');
    assert.deepEqual(args.slice(0, 3), ['--verify', '--deep', '--strict']);
    if (invalid === 'codesign') throw Error('签名无效');
  };
  const options = { dir, platform: 'darwin', arch: 'arm64', version: '1.0.0', executable: exe(base), packaged: true,
    check: async target => ({ ...target, version: '1.0.1' }),
    download: async (_, path) => { writeFileSync(path, 'zip'); return digest('zip'); },
    mac: (...args) => replaceMacApp(...args, run), relaunch() {}, quit() {} };
  const installer = nativeInstaller(options);
  const release = await installer.prepare();
  for (invalid of ['CFBundleIdentifier', 'CFBundleShortVersionString', 'arch', 'codesign']) {
    await assert.rejects(installer.install(release));
    assert.equal(readFileSync(exe(base), 'utf8'), 'original');
    assert.ok(!readdirSync(dir).some(name => name.startsWith('.morai-install-')));
  }
  invalid = '';
  await installer.install(release);
  const backup = base + '.' + release.digest + '.morai-previous';
  assert.equal(readFileSync(exe(base), 'utf8'), 'updated');
  assert.equal(readFileSync(exe(backup), 'utf8'), 'original');
  await nativeInstaller({ ...options, version: '1.0.1' }).finish(release);
  assert.ok(!existsSync(backup));
});

const compiler = join(process.env.SystemRoot || '', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
test('真实 Windows 助手在父进程退出后启动安装包，或替换便携版并保留备份', {
  skip: process.platform !== 'win32' || !existsSync(compiler), timeout: 45000
}, async t => {
  const root = folder(t);
  writeFileSync(join(root, 'Probe.cs'), [
    'using System.IO; using System.Reflection;',
    '[assembly: AssemblyProduct("MORAI")]',
    'class Probe { static void Main(string[] args) {',
    'var folder = Path.GetDirectoryName(Assembly.GetEntryAssembly().Location);',
    'File.WriteAllText(Path.Combine(folder, "started.txt"), "started " + string.Join(" ", args));',
    '} }'
  ].join('\n'));
  for (const [name, source] of [
    ['Probe.exe', join(root, 'Probe.cs')],
    ['MORAI-Update.exe', fileURLToPath(new URL('../build/DesktopUpdate.cs', import.meta.url))]
  ]) execFileSync(compiler, ['/nologo', '/target:winexe', '/out:' + name, source], { cwd: root, windowsHide: true });
  const url = new URL('../desktop/update-installer.mjs', import.meta.url).href;
  for (const portable of [false, true]) {
    const dir = join(root, portable ? 'Portable' : 'Setup');
    mkdirSync(dir);
    const exe = join(dir, 'Test App.exe');
    writeFileSync(exe, readFileSync(join(root, 'Probe.exe')));
    const script = [
      'import { nativeInstaller, fileDigest } from ' + JSON.stringify(url),
      'import { copyFileSync } from "node:fs"',
      'process.resourcesPath = ' + JSON.stringify(root),
      'const exe = ' + JSON.stringify(exe),
      'const installer = nativeInstaller({dir:' + JSON.stringify(dir) + ',version:"1.0.0",arch:"x64",',
      'packaged:true,portable:' + (portable ? 'exe' : '""') + ',executable:exe,',
      'check:async target=>({...target,version:"1.0.1"}),',
      'download:async (_,path)=>{copyFileSync(exe,path);return fileDigest(path)},quit(){}})',
      'await installer.install(await installer.prepare())'
    ].join('\n');
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { windowsHide: true, timeout: 10000 });
    const result = join(portable ? dir : join(dir, 'official'), 'started.txt');
    for (let i = 0; i < 100; i++) {
      if (existsSync(result) && readFileSync(result, 'utf8').startsWith('started')) break;
      await delay(50);
    }
    assert.equal(readFileSync(result, 'utf8'), portable ? 'started ' : 'started /S --updated --force-run');
    if (portable) assert.ok(readdirSync(dir).some(name => name.endsWith('.morai-previous')));
  }
});
