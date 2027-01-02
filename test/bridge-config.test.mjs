import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { bridgeConfig, hasLocalIpv6, loadConfig, managementGrant, managementSession, writeConfig } from '../lib/bridge-config.mjs';
import { changeLongPairing, loadLongPairing } from '../lib/long-pairing.mjs';
import { webAccess } from '../lib/web-access.mjs';

const defaults = { origins: ['https://mac.example.com'], ipv6Mode: 'auto', ipv6Address: '' };

test('saved machine settings supersede startup defaults, including an empty domain list', () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-config-'));
  try {
    const file = join(root, 'settings.json');
    assert.deepEqual(loadConfig(file, defaults), defaults);
    const saved = bridgeConfig({ ...defaults, origins: [], ipv6Mode: 'off', consoleQr: false, code: 'private' });
    writeConfig(file, saved);
    assert.deepEqual(loadConfig(file, defaults), saved);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /private|consoleQr/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('config validates complete origins and normalizes local manual IPv6', () => {
  const config = bridgeConfig({ ...defaults, origins: ['HTTPS://Mac.EXAMPLE.com:443/', ...defaults.origins],
    ipv6Mode: 'manual', ipv6Address: '[2001:db8:0:0::a]' });
  assert.deepEqual(config.origins, defaults.origins);
  assert.equal(config.ipv6Address, '2001:db8::a');
  assert.equal(hasLocalIpv6(config.ipv6Address, { a: [{ family: 'IPv6', address: '2001:db8:0:0::a' }] }), true);
  assert.equal(hasLocalIpv6(config.ipv6Address, {}), false);
  for (const invalid of ['ftp://example.com', 'https://u:p@example.com', 'https://example.com/path', 'https://example.com/#pair=key', null]) {
    assert.throws(() => bridgeConfig({ ...defaults, origins: [invalid] }));
  }
  for (const invalid of ['0.0.0.0', '::', 'fe80::5%en0', '']) {
    assert.throws(() => bridgeConfig({ ...defaults, ipv6Mode: 'manual', ipv6Address: invalid }));
  }
});

test('changing domains preserves retained credentials and revokes removed origins on re-add', () => {
  const host = '127.0.0.1', port = 8788;
  const initial = webAccess(host, port, defaults.origins);
  const [local, external] = initial.endpoints;
  assert.notEqual(managementSession(local), managementSession(external));
  assert.notEqual(managementSession(local), local.session);
  const changed = webAccess(host, port, [], undefined, initial);
  assert.equal(changed.endpoints[0], local);
  assert.equal(changed.byHost.get('mac.example.com'), undefined);
  const restored = webAccess(host, port, defaults.origins, undefined, changed);
  assert.notEqual(restored.endpoints[1].sessionSecret, external.sessionSecret);
  assert.notEqual(managementSession(restored.endpoints[1]), managementSession(external));
});

test('setting long pairing to its current value keeps existing sessions', () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-config-'));
  try {
    const file = join(root, 'pairing.json');
    const initial = loadLongPairing(file);
    assert.deepEqual(changeLongPairing('enable', file), initial);
    const disabled = changeLongPairing('disable', file);
    assert.notEqual(disabled.revision, initial.revision);
    assert.deepEqual(changeLongPairing('disable', file), disabled);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('startup link grants management on its own origin and enabled long codes grant revocable sessions', () => {
  const [local, remote] = webAccess('127.0.0.1', 8788, defaults.origins).endpoints;
  const startup = { origin: local.origin, key: 'test-startup-key' };
  const pairing = { enabled: true, code: 'ABCD-EFGH-JKMN-PQRS-TUVW', revision: 'first' };
  const link = { key: startup.key }, long = { code: pairing.code };
  assert.equal(managementGrant(local, link, startup, null), managementSession(local));
  assert.equal(managementGrant(remote, link, startup, pairing), undefined);
  assert.equal(managementGrant(remote, { code: 'invalid' }, startup, pairing), undefined);
  assert.equal(managementGrant(local, { key: 'invalid' }, startup, pairing), undefined);
  const session = managementGrant(remote, long, startup, pairing);
  assert.equal(session, managementSession(remote, pairing.revision));
  assert.notEqual(session, managementSession(remote));
  assert.notEqual(session, managementSession(remote, 'second'));
  assert.equal(managementGrant(remote, long, startup, { ...pairing, enabled: false }), undefined);
});

test('manual code changes persist and validate before revoking the previous revision', () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-code-'));
  try {
    const file = join(root, 'pairing.json');
    const before = loadLongPairing(file);
    for (const input of ['', '0'.repeat(20), 'A'.repeat(21), null]) {
      assert.throws(() => changeLongPairing('set', file, input), /20 位/);
    }
    assert.deepEqual(loadLongPairing(file), before);
    const next = changeLongPairing('set', file, 'abcd efgh jkmn pqrs tuvw');
    assert.equal(next.code, 'ABCD-EFGH-JKMN-PQRS-TUVW');
    assert.notEqual(before.revision, next.revision);
    assert.deepEqual(changeLongPairing('set', file, next.code), next);
    assert.deepEqual(loadLongPairing(file), next);
    const disabled = changeLongPairing('disable', file);
    assert.equal(changeLongPairing('set', file, before.code).enabled, disabled.enabled);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
