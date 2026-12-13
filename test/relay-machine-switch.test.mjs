import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createRelayDeviceStore, loadOrCreateHostIdentity } from '../lib/relay-devices.mjs';
import { createRelayHostManager } from '../lib/relay-host.mjs';
import { createRelayAuthStore } from '../relay-server/auth-store.mjs';
import { createRelayServer } from '../relay-server/server.mjs';

const chrome = [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'
].find(existsSync);

test('the public computer picker switches between two same-name account hosts on the same origin', { skip: !chrome }, async t => {
  const authStore = await createRelayAuthStore({ sqlitePath: ':memory:', trialDays: 3, allowRegistration: true });
  t.after(() => authStore.close());
  const credentials = { email: 'switch@example.com', password: 'switch-test-password' };
  const { user, relayKey } = await authStore.registerUser(credentials);
  await authStore.adminUpdateUser(user.id, { plan: 'basic' });
  const relay = createRelayServer({ authStore, staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const origin = `http://127.0.0.1:${port}`;
  const pairingCode = 'SWITCH-PAIRING';

  async function startHost(hostId, name) {
    const dir = await mkdtemp(join(tmpdir(), 'morai-switch-host-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const identity = await loadOrCreateHostIdentity(dir, hostId);
    const devices = createRelayDeviceStore(dir);
    const machine = { id: hostId, name, capabilities: {} };
    const app = createServer((req, res) => {
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (pathname === '/api/threads') return res.end(JSON.stringify({ machine, threads: [], workspaces: [] }));
      if (pathname === '/api/machine') return res.end(JSON.stringify(machine));
      res.end('{}');
    });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    t.after(() => { app.closeAllConnections(); app.close(); });
    const localPort = app.address().port;
    const host = createRelayHostManager({
      getIdentity: () => identity,
      deviceStore: devices,
      getConfig: () => ({ enabled: true, relays: [origin], accessToken: relayKey, enableP2p: false }),
      getMachineName: () => '同步电脑',
      verifyPairingCode: code => code === pairingCode,
      localOrigin: `http://127.0.0.1:${localPort}`,
      localHost: `127.0.0.1:${localPort}`,
      localConnectHost: '127.0.0.1',
      localPort,
      internalAuthToken: 'fixture-internal-auth',
      logger: { log() {} }
    });
    t.after(() => host.close());
    host.sync();
    for (let attempt = 0; attempt < 100 && host.status().nodes[0]?.status !== 'connected'; attempt++) await delay(40);
    assert.equal(host.status().nodes[0]?.status, 'connected');
    return { identity, devices };
  }

  const { identity: first } = await startHost('fixture-switch-a', '主机甲');
  const { identity: second, devices: secondDevices } = await startHost('fixture-switch-b', '主机乙');
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 420, height: 800 } });
  await page.goto(`${origin}/?view=home`);
  await page.getByRole('button', { name: '电脑列表', exact: true }).click({ timeout: 5000 });
  await page.getByRole('button', { name: '添加电脑', exact: true }).waitFor();
  await page.locator('#sheet-close').click();
  await page.locator('#relay-email').fill(credentials.email, { timeout: 5000 });
  await page.locator('#relay-password').fill(credentials.password);
  await page.locator('#relay-account-submit').click();
  const firstCard = page.locator('#relay-host-list .relay-host-card').filter({ hasText: first.fingerprint });
  await firstCard.getByRole('button', { name: '连接' }).click({ timeout: 5000 });

  async function openPicker(name) {
    await page.locator(`#machine-trigger[title="切换电脑 · ${name}"]`).waitFor({ timeout: 5000 });
    if (await page.locator('#sheet').isVisible()) await page.locator('#sheet-close').click();
    await page.getByRole('button', { name: '切换电脑' }).click();
  }

  const currentRow = page.locator('.machine-choice[aria-current="true"]');
  const otherRow = page.locator('.machine-choice[aria-current="false"]');
  await openPicker('主机甲');
  await otherRow.filter({ hasText: second.fingerprint }).click({ timeout: 5000 });
  await page.waitForURL(`${origin}/?relayHost=${second.hostId}`);
  await openPicker('主机乙');
  await currentRow.filter({ hasText: second.fingerprint }).waitFor({ timeout: 5000 });
  assert.equal((await page.evaluate(async () => (await fetch('/api/machine')).json())).id, second.hostId);

  await otherRow.filter({ hasText: first.fingerprint }).click();
  await page.waitForURL(`${origin}/?relayHost=${first.hostId}`);
  await openPicker('主机甲');
  await currentRow.filter({ hasText: first.fingerprint }).waitFor({ timeout: 5000 });
  assert.equal((await page.evaluate(async () => (await fetch('/api/machine')).json())).id, first.hostId);

  // Android shows saved profiles immediately and must keep them when the online list arrives.
  await page.evaluate(() => { window.__moraiAndroid = {}; });
  await openPicker('主机甲');
  await otherRow.filter({ hasText: second.fingerprint }).waitFor({ timeout: 5000 });
  assert.equal(await otherRow.count(), 1);
  const pet = await page.locator('.morai-pet').elementHandle();
  await otherRow.filter({ hasText: second.fingerprint }).click();
  await openPicker('主机乙');
  assert.equal(await pet.evaluate(node => node === document.querySelector('.morai-pet')), true);
  assert.equal(await page.evaluate(async () => (await (await fetch('/api/machine')).json()).id), second.hostId);
  await otherRow.filter({ hasText: first.fingerprint }).click();
  await openPicker('主机甲');
  assert.equal(await pet.evaluate(node => node.isConnected), true);
  await page.evaluate(([a, b]) => {
    window.__moraiRelay.switchSavedMachine(b);
    window.__moraiRelay.switchSavedMachine(a);
  }, [first.hostId, second.hostId]);
  await page.locator('#thread-trigger:enabled').waitFor({ state: 'attached', timeout: 5000 });
  assert.equal(await page.evaluate(async () => (await (await fetch('/api/machine')).json()).id), first.hostId);
  await openPicker('主机甲');
  await otherRow.filter({ hasText: second.fingerprint }).waitFor();
  await page.evaluate(() => { delete window.__moraiAndroid; });

  const [device] = secondDevices.list();
  secondDevices.revoke(device.id);
  await otherRow.filter({ hasText: second.fingerprint }).click();
  const authCode = page.locator('#relay-host-auth-code');
  await authCode.fill(pairingCode, { timeout: 5000 });
  assert.equal(new URL(page.url()).searchParams.get('relayHost'), second.hostId);
  await page.locator('#relay-host-auth-submit').click();
  await openPicker('主机乙');
  await currentRow.filter({ hasText: second.fingerprint }).waitFor({ timeout: 5000 });

  await page.context().clearCookies();
  await openPicker('主机乙');
  await page.getByRole('link', { name: '前往账号登录' }).waitFor({ timeout: 5000 });
  assert.equal(await currentRow.count(), 1);
  assert.equal(await otherRow.count(), 0);
});
