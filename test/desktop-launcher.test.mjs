import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultLauncherMode, launcherModes, launcherScript, parseLauncherLine } from '../desktop/launcher-utils.mjs';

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
