import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { defaultLauncherMode, launcherModes, launcherScript, migrateLauncherPreferences, parseLauncherLine } from '../desktop/launcher-utils.mjs';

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
