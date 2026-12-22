import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { createRelayAuthStore } from '../relay-server/auth-store.mjs';
import { createRelayServer } from '../relay-server/server.mjs';
import { loadOrCreateHostIdentity } from '../lib/relay-devices.mjs';
import { createConfigurationClient } from '../desktop/configuration.mjs';
import { loadPublisher } from '../desktop/update-publisher.mjs';
import { makeBundle } from '../desktop/update-bundle.mjs';
import { createDesktopUpdates } from '../desktop/update-controller.mjs';
import { createUpdateSlots } from '../desktop/update-slots.mjs';
import { syncRoute } from '../desktop/update-channel.mjs';
import { writeRecord } from '../desktop/update-storage.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
async function freePort() {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
}

test('真实个人密钥中继把同一份签名包发到两台接收端，本地服务在线热换样式，公网端无启动权限', { timeout: 45000 }, async t => {
  const tmp = mkdtempSync(join(tmpdir(), 'morai-update-e2e-'));
  const authStore = await createRelayAuthStore({ sqlitePath: ':memory:', trialDays: 3, allowRegistration: true });
  const relay = createRelayServer({ authStore, serveStatic: false, stunUrls: [], logger: { log() {} } });
  let child, browser, page;
  const clients = [];
  t.after(async () => {
    await browser?.close();
    for (const { client, slots } of clients) { client.close(); slots.cleanup(); }
    if (child && child.exitCode == null && child.signalCode == null) {
      const done = once(child, 'exit');
      child.kill();
      await done;
    }
    await relay.close();
    await authStore.close();
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { relayKey } = await authStore.registerUser({ email: 'update-test@example.com', password: randomUUID() });
  const relayPort = (await relay.listen({ host: '127.0.0.1', port: 0 })).port;
  const config = { enabled: true, accessToken: relayKey, relays: ['http://127.0.0.1:' + relayPort],
    enableP2p: false, policy: { allowConfiguration: true } };
  const publisher = join(tmp, 'publisher');
  const origin = 'http://127.0.0.1:' + await freePort();
  const assets = [...readFileSync(join(repo, 'server.mjs'), 'utf8').matchAll(/'\.\/(public\/[^']+)'/g)].map(m => m[1]);
  const paths = new Set([...assets, 'server.mjs', 'assets/酱酱.mp3', 'build/icon.png', 'build/tray.ico', 'desktop/main.mjs',
    'desktop/preload.cjs', 'desktop/index.html', 'scripts/start-cdp.mjs', 'scripts/start-cdp-guard.mjs', 'scripts/start-shared.mjs']);
  const source = join(tmp, 'source'), base = join(tmp, 'base');
  for (const root of [source, base]) {
    for (const path of ['package.json', ...paths]) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), readFileSync(join(repo, path)));
    }
    for (const folder of ['lib', 'node_modules']) mkdirSync(join(root, folder));
  }
  const css = ':root { --test-morai: green; }';
  writeFileSync(join(source, 'public/app.css'), css);
  const settings = join(publisher, 'launcher.json');
  writeRecord(settings, {});
  writeRecord(join(publisher, 'relay-config.json'), config);
  child = spawn(process.execPath, [join(repo, 'server.mjs'), '--host', '127.0.0.1', '--port', new URL(origin).port,
    '--codex-home', join(tmp, 'empty'), '--codex-bin', join(tmp, 'no-bin')], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, MORAI_ENABLED_ENGINES: '', MORAI_DATA_DIR: publisher, MORAI_DESKTOP_LAUNCHER: '1',
      MORAI_LAUNCHER_SETTINGS_FILE: settings, MORAI_SHARED_APP_SERVER_URL: '', MORAI_SHARED_APP_SERVER_TOKEN: '' }
  });
  let management, errors = '';
  createInterface({ input: child.stdout }).on('line', line => {
    if (line.startsWith('管理页面 ')) management = line.slice(5).trim();
  });
  child.stderr.on('data', line => { errors += line; });
  for (let i = 0; i < 200 && !management && child.exitCode == null; i++) await delay(50);
  assert.ok(management, '本地服务启动失败 ' + errors.slice(-300));
  const configuration = createConfigurationClient(() => management);
  const original = await (await fetch(origin + '/api/desktop-assets')).json();
  assert.match(await (await fetch(origin)).text(), /morai-desktop-assets/);
  const untrusted = await fetch(origin + syncRoute, { method: 'POST', headers: { origin, 'Content-Type': 'application/json',
    'x-morai-update-owner': '1' }, body: '{}' });
  assert.equal(untrusted.status, 401);
  let clock = 1000;
  const switched = [];
  async function device(name, invite) {
    const dir = join(tmp, name);
    writeRecord(join(dir, 'relay-config.json'), config);
    await loadOrCreateHostIdentity(dir);
    const store = join(dir, 'desktop-updates');
    const slots = createUpdateSlots({ base, dir: store, temp: tmp });
    slots.boot();
    const client = createDesktopUpdates({
      dir: store, dataDir: dir, slots, version: '0.1.31', name, platform: name, now: () => clock, healthy: () => true,
      async changePage(batch) {
        if (!invite) await configuration.desktopUpdate('apply', batch);
        switched.push(name);
      }
    });
    clients.push({ client, slots });
    client.enable(invite);
    return client;
  }
  const hub = await device('publisher');
  const win = await device('Windows', hub.invitation());
  const mac = await device('Mac', hub.invitation());
  const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
  if (chrome) {
    browser = await chromium.launch({ executablePath: chrome });
    page = await browser.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => performance.getEntriesByType('resource')
      .some(item => item.name.endsWith('/desktop-refresh.js')), null, { timeout: 8000 });
    await page.evaluate(() => {
      const field = document.createElement('textarea');
      field.id = 'qa-draft';
      field.value = '还没发送的文字';
      document.body.append(field);
    });
  }
  const { privateKey } = loadPublisher(publisher);
  const bundle = makeBundle(source, [...paths], privateKey, { title: '样式修复' });
  hub.publish(bundle);
  await hub.tick();
  assert.equal(hub.status().self.phase, 'done', hub.status().self.detail);
  assert.equal(await (await fetch(origin + '/app.css')).text(), css);
  const updated = await (await fetch(origin + '/api/desktop-assets')).json();
  assert.equal(updated.page, original.page);
  assert.notEqual(updated.style, original.style);
  if (page) {
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForFunction(() => getComputedStyle(document.documentElement)
      .getPropertyValue('--test-morai').trim() === 'green', null, { timeout: 6000 });
    assert.equal(await page.inputValue('#qa-draft'), '还没发送的文字');
  }
  assert.equal((await configuration.desktopUpdate('ready')).busy, '');
  for (let i = 0; i < 6; i++) {
    clock += 25000;
    await Promise.all([win.tick(), mac.tick()]);
    if (hub.status().members.filter(item => item.phase === 'done').length === 2) break;
    await delay(150);
  }
  assert.equal(win.status().self.phase, 'done', win.status().connection + win.status().self.detail);
  assert.equal(mac.status().self.phase, 'done', mac.status().connection + mac.status().self.detail);
  assert.deepEqual(switched.sort(), ['Mac', 'Windows', 'publisher']);
  assert.deepEqual(hub.status().members.map(item => item.phase), ['done', 'done']);
  assert.ok(hub.status().members.every(item => item.batch === hub.status().self.batch));
});
