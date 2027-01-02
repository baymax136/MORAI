import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { digestOf, syncRoute } from '../desktop/update-channel.mjs';
import { apkBlock, apkName, stagedAndroid } from '../desktop/update-android.mjs';
import { createMobileLauncher, createMobileUpdates, mobileRoute } from '../desktop/update-mobile.mjs';
import { writeRecord } from '../desktop/update-storage.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));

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
  const assets = [...readFileSync(join(repo, 'server.mjs'), 'utf8').matchAll(/'\.\/(public\/[^']+)'/g)].map(m => m[1]);
  const paths = new Set([...assets, 'server.mjs', 'lib/cdp-history.mjs', 'assets/酱酱.mp3', 'build/icon.png', 'build/tray.ico', 'desktop/main.mjs',
    'desktop/preload.cjs', 'desktop/index.html', 'scripts/start-cdp.mjs', 'scripts/start-cdp-guard.mjs', 'scripts/start-shared.mjs']);
  const source = join(tmp, 'source'), base = join(tmp, 'base');
  for (const root of [source, base]) {
    for (const path of ['package.json', ...paths]) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), readFileSync(join(repo, path)));
    }
    mkdirSync(join(root, 'node_modules'));
  }
  const css = readFileSync(join(base, 'public/app.css'), 'utf8') + '\n:root { --test-morai: green; }';
  writeFileSync(join(source, 'public/app.css'), css);
  const settings = join(publisher, 'launcher.json');
  writeRecord(settings, {});
  writeRecord(join(publisher, 'relay-config.json'), config);
  writeRecord(join(publisher, 'settings.json'), { origins: [], ipv6Mode: 'auto' });
  child = spawn(process.execPath, [join(repo, 'server.mjs'), '--local-only', '--host', '192.168.1.2', '--ipv6',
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
  const { origin, port } = new URL(management);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const configuration = createConfigurationClient(() => management);
  const view = await configuration.view();
  assert.equal(view.port, Number(port));
  assert.equal(view.localOnly, true);
  assert.equal(view.config.ipv6Mode, 'auto');
  assert.equal(view.ipv6Mode, 'off');
  assert.equal(view.restartRequired, false);
  assert.deepEqual(view.listenHosts, ['127.0.0.1']);
  assert.deepEqual(view.endpoints, []);
  assert.ok(view.relay.endpoints[0].qrCode);
  const original = await (await fetch(origin + '/api/desktop-assets')).json();
  assert.match(await (await fetch(origin)).text(), /morai-desktop-assets/);
  const untrusted = await fetch(origin + syncRoute, { method: 'POST', headers: { origin, 'Content-Type': 'application/json',
    'x-morai-update-owner': '1' }, body: '{}' });
  assert.equal(untrusted.status, 401);
  const untrustedReserve = await fetch(origin + '/api/configuration/desktop-updates/local', {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'force-reserve' })
  });
  assert.equal(untrustedReserve.status, 401);
  let clock = 1000;
  const switched = [];
  const installed = [];
  async function device(name, invite) {
    const dir = join(tmp, name);
    writeRecord(join(dir, 'relay-config.json'), config);
    await loadOrCreateHostIdentity(dir);
    const store = join(dir, 'desktop-updates');
    const slots = createUpdateSlots({ base, dir: store, temp: tmp });
    slots.boot();
    const client = createDesktopUpdates({
      dir: store, dataDir: dir, slots, version: '0.1.31', name, platform: name, now: () => clock, healthy: () => true,
      async busy(reserve, forced) {
        if (!forced) return '电脑仍在使用';
        return (await configuration.desktopUpdate(reserve ? 'force-reserve' : 'force-ready')).busy;
      },
      installer: {
        async prepare() { return { version: '0.1.32' }; },
        async install() { installed.push(name); }
      },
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
  assert.equal((await configuration.desktopUpdate('force-ready')).busy, '');
  // Hold a real configuration POST open. A stale revision keeps it read-only.
  const headers = { origin, 'Content-Type': 'application/json' };
  const key = new URLSearchParams(new URL(management).hash.slice(1)).get('manage');
  const unlock = await fetch(origin + '/api/configuration/unlock', { method: 'POST', headers, body: JSON.stringify({ key }) });
  headers.cookie = unlock.headers.get('set-cookie').split(';')[0];
  let stream;
  const writing = fetch(origin + '/api/configuration', { method: 'POST', headers, duplex: 'half',
    body: new ReadableStream({ start(controller) {
      stream = controller;
      stream.enqueue(Buffer.from('{"revision":"stale"}'));
    } })
  });
  try {
    for (let i = 0; i < 30 && !(await configuration.desktopUpdate('force-ready')).busy; i++) await delay(20);
    assert.match((await configuration.desktopUpdate('force-reserve')).busy, /正在写入/);
  } finally { stream.close(); }
  assert.equal((await writing).status, 409);
  assert.equal((await configuration.desktopUpdate('force-ready')).busy, '');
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
  for (const peer of hub.status().members) {
    assert.equal(peer.hostId, (await loadOrCreateHostIdentity(join(tmp, peer.name))).hostId);
    assert.equal(peer.hostPublicKey, undefined);
  }

  // The phone can use its current trusted group member without navigating
  // away from a conversation. Only the launcher can take the command.
  const unpaired = await fetch(origin + mobileRoute, { method: 'POST',
    headers: { origin, 'Content-Type': 'application/json', 'x-morai-update-owner': '1' },
    body: JSON.stringify({ action: 'status' }) });
  assert.equal(unpaired.status, 401);
  const secondary = join(tmp, 'Windows');
  const member = createMobileUpdates({ dir: join(secondary, 'desktop-updates'), dataDir: secondary });
  t.after(() => member.close());
  assert.equal((await member.request({ action: 'status' })).state, 'disabled');
  hub.setMobile(true);
  hub.setSource(source);
  const commands = [];
  const launcher = createMobileLauncher({
    updates: hub, exchange: message => configuration.desktopUpdate('mobile', message),
    onError(error) { throw error; },
    async run(action, guard, batch) {
      guard();
      commands.push(action);
      if (action === 'retry') hub.retry();
      else if (action === 'force') hub.force(batch);
      else hub.publish(makeBundle(source, [...paths], privateKey, { title: '手机发起' }));
    }
  });
  await launcher.tick();
  const snapshot = await member.request({ action: 'status' });
  assert.equal(snapshot.devices.length, 3);
  assert.equal(snapshot.ready, true);
  assert.equal(snapshot.source, true);
  assert.equal(JSON.stringify(snapshot).includes('hostPublicKey'), false);
  assert.equal(JSON.stringify(snapshot).includes(JSON.stringify(source).slice(1, -1)), false);
  await member.request({ action: 'retry', group: snapshot.group, batch: snapshot.batch });
  await launcher.tick();
  await hub.tick();
  await launcher.tick();
  assert.deepEqual(commands, ['retry']);
  const next = await member.request({ action: 'status' });
  assert.notEqual(next.batch, snapshot.batch);
  assert.equal(next.pending, '');
  if (page) {
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const errors = [];
    phone.on('pageerror', error => errors.push(error.message));
    phone.setDefaultTimeout(8000);
    await phone.goto(management);
    const nav = phone.locator('#config-nav a[href="#config-updates"]');
    await phone.waitForFunction(() => !document.getElementById('config-updates').hidden);
    if (await phone.isVisible('#config-nav-toggle')) await phone.tap('#config-nav-toggle');
    if (!await nav.isVisible()) await phone.tap('#config-advanced summary');
    await nav.tap();
    await phone.waitForSelector('#updates-devices .update-device');
    assert.equal(await phone.locator('#updates-devices .update-device').count(), 3);
    await phone.tap('#updates-all');
    await phone.tap('#updates-cancel');
    assert.equal((await member.request({ action: 'status' })).pending, '');
    await phone.tap('#updates-all');
    await phone.tap('#updates-submit');
    await phone.waitForFunction(() => document.getElementById('updates-all').disabled);
    assert.equal((await member.request({ action: 'status' })).pending, 'source');
    await launcher.tick();
    await hub.tick();
    await launcher.tick();
    assert.deepEqual(commands, ['retry', 'source']);
    const published = await member.request({ action: 'status' });
    assert.equal(published.error, '');
    assert.equal(published.title, '手机发起');
    await phone.tap('#updates-refresh');
    await phone.waitForFunction(() => document.getElementById('updates-summary').textContent === '手机发起')
      .catch(async () => assert.fail(JSON.stringify([errors, await phone.innerText('#config-updates')])));
    for (const width of [320, 390, 768]) {
      await phone.setViewportSize({ width, height: 800 });
      assert.ok(await phone.evaluate(() => ['config-updates', 'updates-devices', 'updates-body'].every(id => {
        const el = document.getElementById(id);
        return el.scrollWidth <= el.clientWidth + 1;
      })));
    }
    assert.deepEqual(errors, []);
    await phone.close();
  }
  // A full-sized block must fit the actual relay. After a retry the old
  // batch is invalid but the same content can resume from its next block.
  const packageDir = join(source, 'release', 'android-update');
  const payload = randomBytes(apkBlock + 123);
  const android = { version: '0.1.35', code: 35, size: payload.length, id: digestOf(payload) };
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(join(packageDir, apkName(android.version)), payload);
  writeRecord(join(packageDir, 'current.json'), android);
  hub.publish(makeBundle(source, [...paths], privateKey, { title: '带 Android 包的修复' }), stagedAndroid(source));
  await hub.tick();
  await launcher.tick();
  const first = await member.request({ action: 'status' });
  assert.deepEqual(first.android, android);
  const read = (batch, offset) => member.request({ action: 'apk', group: first.group, batch, id: android.id, offset });
  const start = await read(first.batch, 0);
  assert.equal(Buffer.from(start.chunk, 'base64').length, apkBlock);
  hub.retry();
  await hub.tick();
  await launcher.tick();
  const retry = await member.request({ action: 'status' });
  assert.notEqual(retry.batch, first.batch);
  assert.deepEqual(retry.android, android);
  await assert.rejects(read(first.batch, apkBlock), /批次/);
  const end = await read(retry.batch, apkBlock);
  assert.equal(end.offset, apkBlock);
  assert.ok(Buffer.concat([start, end].map(part => Buffer.from(part.chunk, 'base64'))).equals(payload));
  // The real relay must route the new signed snapshot only to the selected
  // desktop. Other devices continue polling their previous group offer.
  clock += 25000;
  await Promise.all([win.tick(), mac.tick()]);
  const before = hub.status().self.batch;
  const macId = hub.status().members.find(row => row.name === 'Mac').deviceId;
  writeFileSync(join(source, 'public/app.css'), css + '\n:root { --mac-only: 1; }');
  const onlyMac = hub.publishTo(macId, makeBundle(source, [...paths], privateKey, { title: '只更新 Mac' }));
  const count = switched.length;
  for (let i = 0; i < 3; i++) {
    clock += 25000;
    await Promise.all([hub.tick(), win.tick(), mac.tick()]);
    if (hub.status().members.some(row => row.batch === onlyMac && row.phase === 'done')) break;
  }
  assert.equal(mac.status().self.batch, onlyMac);
  assert.equal(mac.status().self.phase, 'done', mac.status().self.detail);
  assert.equal(win.status().self.batch, before);
  assert.equal(hub.status().self.batch, before);
  assert.deepEqual(switched.slice(count), ['Mac']);
  assert.equal((await member.request({ action: 'status' })).devices.find(row => row.name === 'Mac').targetBatch, onlyMac);
  // Use the real publisher service clock for the short-lived request.
  clock = Date.now();
  hub.publish();
  await hub.tick();
  await win.tick();
  await win.tick();
  await launcher.tick();
  const waiting = await member.request({ action: 'status' });
  assert.equal(waiting.canForce, true);
  assert.equal(waiting.busy, true);
  assert.deepEqual(installed, []);
  await member.request({ action: 'force', group: waiting.group, batch: waiting.batch });
  await launcher.tick();
  assert.equal(commands.at(-1), 'force');
  hub.setMobile(false);
  await assert.rejects(read(retry.batch, 0), /允许手机/);
  clock += 25000;
  await hub.tick();
  await win.tick();
  await mac.tick();
  assert.deepEqual(installed, ['publisher', 'Windows']);
  assert.equal(mac.status().self.phase, 'waiting');
  member.close();
});
