import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { webAccess, longSession, matchesCode, pairingLink, sessionCookie } from '../lib/web-access.mjs';
import { listenerHosts, matchingIpv6, normalizeHost } from '../lib/listen-addresses.mjs';
import { changeLongPairing, loadLongPairing } from '../lib/long-pairing.mjs';

test('public HTTP uses a distinct address and credentials from LAN access', () => {
  const { byHost, endpoints } = webAccess('192.168.31.15', 8787, 'http://morai.example.com:7080');
  const [local, external] = endpoints;
  assert.equal(byHost.get('192.168.31.15:8787'), local);
  assert.equal(byHost.get('morai.example.com:7080').origin, 'http://morai.example.com:7080');
  assert.equal(byHost.get('morai.example.com'), undefined);
  assert.notEqual(local.sessionSecret, external.sessionSecret);
  assert.notEqual(local.session.split('=')[1], external.session.split('=')[1]);
  assert.doesNotMatch(external.cookie, /; Secure/);
});

test('HTTPS uses a Secure cookie and recognizes the default port', () => {
  const { byHost } = webAccess('127.0.0.1', 8787, 'https://MORAI.example.com:443/');
  const external = byHost.get('morai.example.com');
  assert.equal(external.origin, 'https://morai.example.com');
  assert.equal(byHost.get('morai.example.com:443'), external);
  assert.match(external.cookie, /; Secure$/);
});

test('QR links carry the long code and temporary pairing fields are not generated', () => {
  const { endpoints: [, external] } = webAccess('127.0.0.1', 8787, 'https://morai.example.com');
  const code = 'ABCD-EFGH-JKLM-NPQR-STUV';
  assert.equal(pairingLink(external, code), 'https://morai.example.com/#pair=ABCD-EFGH-JKLM-NPQR-STUV');
  assert.equal(external.pairingCode, undefined);
  assert.equal(external.pairingKey, undefined);
  assert.equal(matchesCode(code.replaceAll('-', ' ').toLowerCase(), code), true);
  assert.equal(matchesCode('ABCD-EFGH-JKLM-NPQR-AAAA', code), false);
  assert.equal(matchesCode('', code), false);
});

test('an external address is opt-in and must unambiguously match one Host', () => {
  const { endpoints, byHost } = webAccess('127.0.0.1', 80);
  assert.equal(endpoints.length, 1);
  assert.equal(byHost.get('127.0.0.1'), byHost.get('127.0.0.1:80'));
  for (const invalid of ['morai.example.com', 'ftp://morai.example.com', 'https://a@morai.example.com', 'https://morai.example.com/app', 'http://morai.example.com/?']) {
    assert.throws(() => webAccess('127.0.0.1', 8787, invalid), /--public-origin/);
  }
  assert.throws(() => webAccess('127.0.0.1', 8787, 'https://127.0.0.1:8787'), /相同的 Host/);
});

test('an IPv6 hostname and an existing HTTPS tunnel can pair independently', () => {
  const { byHost } = webAccess('192.168.31.15', 8787,
    ['https://api.huivos.com', 'http://win.huivos.com:8787'], '2001:db8::1');
  const tunnel = byHost.get('api.huivos.com');
  const direct = byHost.get('win.huivos.com:8787');
  assert.equal(direct.origin, 'http://win.huivos.com:8787');
  assert.match(tunnel.cookie, /; Secure$/);
  assert.doesNotMatch(direct.cookie, /; Secure/);
  assert.notEqual(tunnel.sessionSecret, direct.sessionSecret);
});

test('automatic IPv6 listening accepts changing local addresses and keeps explicit bindings', () => {
  assert.deepEqual(listenerHosts('192.168.31.15', { ipv6: true, loopback: true }), ['192.168.31.15', '::', '127.0.0.1']);
  assert.deepEqual(listenerHosts('192.168.31.15', { ipv6: true, ipv6Host: '2001:db8::18', loopback: true }),
    ['192.168.31.15', '2001:db8::18', '127.0.0.1', '::1']);
  assert.deepEqual(listenerHosts('127.0.0.1', { ipv6: true, loopback: true }), ['127.0.0.1', '::']);
  assert.deepEqual(listenerHosts('127.0.0.1', { loopback: true }), ['127.0.0.1']);
});

test('IPv6 local and reverse proxy origins use bracketed hosts and separate credentials', () => {
  const address = normalizeHost('[2001:0db8:0:0::18]');
  const { byHost } = webAccess('192.168.31.15', 8787, 'https://[2001:db8::29]', address);
  assert.equal(byHost.get('[2001:db8::18]:8787').origin, 'http://[2001:db8::18]:8787');
  const external = byHost.get('[2001:db8::29]:443');
  assert.equal(external.origin, 'https://[2001:db8::29]');
  assert.match(external.cookie, /; Secure$/);
  assert.throws(() => normalizeHost('fe80::1%4'), /单播 IPv6/);
  assert.equal(matchingIpv6('192.168.31.15', { Ethernet: [
    { family: 'IPv4', address: '192.168.31.15' },
    { family: 'IPv6', address: 'fe80::a', scopeid: 5 },
    { family: 'IPv6', address: '2001:db8::33', cidr: '2001:db8::33/128' },
    { family: 'IPv6', address: '2001:db8::18', cidr: '2001:db8::18/64' }
  ] }), '2001:db8::18');
});

test('long pairing persists, rotates its session, and keeps its code when toggled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-long-pairing-'));
  try {
    const path = join(dir, 'pairing.json');
    const first = loadLongPairing(path);
    assert.equal(first.enabled, true);
    assert.deepEqual(loadLongPairing(path), first);
    assert.equal(matchesCode(first.code.replaceAll('-', '').toLowerCase(), first.code), true);
    const { endpoints: [endpoint] } = webAccess('::1', 8787);
    const firstSession = longSession(endpoint, first.revision);
    assert.notEqual(firstSession, endpoint.session);
    assert.match(sessionCookie(endpoint, firstSession), /; HttpOnly/);
    const off = changeLongPairing('toggle', path);
    assert.equal(off.enabled, false);
    assert.equal(off.code, first.code);
    const rotated = changeLongPairing('regenerate', path);
    assert.equal(rotated.enabled, false);
    assert.notEqual(rotated.code, first.code);
    const on = changeLongPairing('toggle', path);
    assert.equal(on.enabled, true);
    assert.equal(on.code, rotated.code);
    assert.notEqual(firstSession, longSession(endpoint, on.revision));
    assert.deepEqual(loadLongPairing(path), on);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
