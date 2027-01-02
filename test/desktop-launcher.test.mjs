import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { defaultLauncherMode, launcherModes, launcherScript, loadListener, migrateLauncherPreferences,
  parseLauncherLine, saveListener } from '../desktop/launcher-utils.mjs';
import { localServerArgs, preferredLanHost } from '../scripts/start-local.mjs';

const launcher = { mode: 'cdp', closeAction: 'tray', engines: ['codex', 'antigravity', 'kimi', 'doubao', 'workbuddy'] };
const voice = { enabled: true, paired: true, shortcut: 'Mouse5', trigger: 'hold', mode: 'auto',
  silenceMs: 2300, mic: 'default', resident: false, onlineTerms: false };
const save = (dir, name, value) => writeFile(join(dir, name), JSON.stringify(value));
const load = async (dir, name) => JSON.parse(await readFile(join(dir, name), 'utf8'));

async function profiles(t) {
  const base = await mkdtemp(join(tmpdir(), 'morai-launcher-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const old = join(base, 'morai-desktop-probe');
  const current = join(base, 'MORAI');
  await mkdir(old);
  return { base, old, current };
}

test('监听设置仅保存在本机，端口冲突、非法输入或浏览器禁用的端口不会覆盖原配置', async t => {
  const { current } = await profiles(t);
  assert.deepEqual(loadListener(current, {}), { localOnly: false, port: '' });
  assert.deepEqual(loadListener(current, { MORAI_PORT: '8888' }), { localOnly: false, port: '8888' });
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const port = String(server.address().port);
  const prefs = { localOnly: true, port };
  assert.deepEqual(await saveListener(current, prefs, 'http://127.0.0.1:' + port + '/settings'), prefs);
  await assert.rejects(saveListener(current, { localOnly: false, port }), /已被占用/);
  for (const invalid of ['0', '-1', '65536', '1e4', '1.5', '0x80', '80 80', 9999, null]) {
    await assert.rejects(saveListener(current, { localOnly: false, port: invalid }), /整数端口号|设置无效/);
  }
  await assert.rejects(saveListener(current, { localOnly: false, port: '6000' }), /浏览器禁止/);
  assert.deepEqual(loadListener(current, {}), prefs);
  await saveListener(current, { localOnly: true, port: ' ' });
  assert.deepEqual(loadListener(current, {}), { localOnly: true, port: '' });
});

test('Windows 局域网优先使用有网关的实体网卡，虚拟隧道同时有网关时仍能直连', () => {
  const ipv4 = address => [{ family: 'IPv4', address, internal: false }];
  const interfaces = {
    singbox_tun: ipv4('172.18.0.1'), '以太网': ipv4('192.168.31.15'), WLAN: ipv4('10.0.0.8'),
    unrelated: ipv4('203.0.113.1'), unused: undefined
  };
  const adapters = [
    { addresses: ['172.18.0.1'], hardware: false, gateway: true },
    { addresses: ['192.168.31.15'], hardware: true, gateway: true },
    { addresses: ['10.0.0.8'], hardware: true, gateway: false }
  ];
  assert.equal(preferredLanHost(interfaces, adapters), '192.168.31.15');
  assert.equal(preferredLanHost({ ...interfaces, '以太网': [] }, adapters), '10.0.0.8');
  assert.equal(preferredLanHost(interfaces, []), '192.168.31.15');
  assert.equal(preferredLanHost({ singbox_tun: interfaces.singbox_tun }, adapters), '172.18.0.1');
  assert.equal(preferredLanHost({ unrelated: interfaces.unrelated }, adapters), '127.0.0.1');
  assert.equal(preferredLanHost(interfaces), '172.18.0.1');
});

test('桌面三种启动模式共用自定义端口，仅本机时忽略外部地址并支持自动分配', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = String(server.address().port);
  await new Promise(resolve => server.close(resolve));
  const env = { MORAI_PORT: port, MORAI_HOST: '192.168.1.2', MORAI_IPV6_HOST: 'fd00::2' };
  const lan = await localServerArgs(env);
  assert.equal(lan[lan.indexOf('--port') + 1], port);
  assert.equal(lan[lan.indexOf('--host') + 1], env.MORAI_HOST);
  assert.ok(lan.includes('--ipv6-host') && !lan.includes('--local-only'));
  const local = await localServerArgs({ ...env, MORAI_LOCAL_ONLY: '1' });
  assert.equal(local[local.indexOf('--port') + 1], port);
  assert.equal(local[local.indexOf('--host') + 1], '127.0.0.1');
  assert.ok(local.includes('--local-only') && !local.includes('--ipv6-host') && !local.includes('--ipv6'));
  const auto = await localServerArgs({ MORAI_LOCAL_ONLY: '1' });
  assert.ok(!auto.includes('--port') && auto.includes('--local-only'));
});

test('first launch after Electron profile rename restores engine choices and the voice shortcut only', async t => {
  const { base, old, current } = await profiles(t);
  await save(old, 'launcher.json', { ...launcher, extra: 'ignored' });
  await save(old, 'voice-input.json', { ...voice, extra: 42 });
  await save(old, 'unrelated.json', {});
  assert.equal(await migrateLauncherPreferences(base, current), true);
  assert.deepEqual(await load(current, 'launcher.json'), launcher);
  assert.deepEqual(await load(current, 'voice-input.json'), voice);
  assert.deepEqual((await readdir(current)).sort(), ['launcher.json', 'voice-input.json']);
  assert.equal((await load(old, 'launcher.json')).extra, 'ignored');
  assert.equal(await migrateLauncherPreferences(base, current), false);
});

test('an explicit empty allow-list in the current profile remains empty and never re-enables voice', async t => {
  const { base, old, current } = await profiles(t);
  await mkdir(current);
  await save(current, 'launcher.json', { engines: [] });
  await save(old, 'launcher.json', launcher);
  await save(old, 'voice-input.json', voice);
  assert.equal(await migrateLauncherPreferences(base, current), false);
  assert.deepEqual(await load(current, 'launcher.json'), { engines: [] });
  assert.deepEqual(await readdir(current), ['launcher.json']);
});

test('restoring the launcher does not overwrite a voice setting already saved in the new profile', async t => {
  const { base, old, current } = await profiles(t);
  await mkdir(current);
  await save(old, 'launcher.json', launcher);
  await save(old, 'voice-input.json', voice);
  await save(current, 'voice-input.json', { enabled: false });
  assert.equal(await migrateLauncherPreferences(base, current), true);
  assert.deepEqual(await load(current, 'voice-input.json'), { enabled: false });
});

test('no migration from missing, corrupt or unknown engine configurations or into an isolated profile', async t => {
  const { base, old, current } = await profiles(t);
  assert.equal(await migrateLauncherPreferences(base, current), false);
  await writeFile(join(old, 'launcher.json'), '{');
  assert.equal(await migrateLauncherPreferences(base, current), false);
  await save(old, 'launcher.json', { ...launcher, engines: ['unknown'] });
  assert.equal(await migrateLauncherPreferences(base, current), false);
  await save(old, 'launcher.json', launcher);
  assert.equal(await migrateLauncherPreferences(base, join(base, 'isolated')), false);
  assert.deepEqual(await readdir(base), ['morai-desktop-probe']);
  await save(old, 'voice-input.json', { enabled: true });
  assert.equal(await migrateLauncherPreferences(base, current), true);
  assert.deepEqual(await readdir(current), ['launcher.json']);
});

test('migration refuses to write to a linked profile directory', async t => {
  const { base, old, current } = await profiles(t);
  const elsewhere = join(base, 'elsewhere');
  await mkdir(elsewhere);
  await symlink(elsewhere, current, process.platform === 'win32' ? 'junction' : 'dir');
  await save(old, 'launcher.json', launcher);
  assert.equal(await migrateLauncherPreferences(base, current), false);
  assert.deepEqual(await readdir(elsewhere), []);
});

test('desktop launcher recommends guarded CDP on both Windows and macOS', () => {
  assert.deepEqual(launcherModes('win32').map(mode => mode.id), ['cdp-guard', 'cdp', 'shared']);
  assert.deepEqual(launcherModes('darwin').map(mode => mode.id), ['cdp-guard', 'cdp', 'shared']);
  assert.equal(defaultLauncherMode('win32'), 'cdp-guard');
  assert.equal(defaultLauncherMode('darwin'), 'cdp-guard');
  assert.equal(launcherScript('cdp-guard', 'win32'), 'start-cdp-guard.mjs');
  assert.ok(launcherModes('darwin').every(mode => mode.detail.length > 40 && mode.drawback.length > 10));
  assert.equal(launcherScript('cdp', 'darwin'), 'start-cdp.mjs');
});

test('desktop launcher extracts management, pairing QR and long code from existing service output', () => {
  assert.deepEqual(parseLauncherLine('管理页面 http://192.168.1.2:8787/settings#manage=abc'), {
    managementUrl: 'http://192.168.1.2:8787/settings#manage=abc'
  });
  assert.deepEqual(parseLauncherLine('手机配对链接 http://192.168.1.2:8787/#pair=abc'), {
    pairingUrl: 'http://192.168.1.2:8787/#pair=abc'
  });
  assert.deepEqual(parseLauncherLine('长效配对码 ABCD-EFGH-JKLM-NPQR-STUV'), { pairingCode: 'ABCD-EFGH-JKLM-NPQR-STUV' });
  assert.equal(parseLauncherLine('手机连接方式 桌面 CDP'), undefined);
});
