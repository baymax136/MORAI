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
  const downloadHosts = [];

  async function startHost(hostId, name) {
    const dir = await mkdtemp(join(tmpdir(), 'morai-switch-host-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const identity = await loadOrCreateHostIdentity(dir, hostId);
    const devices = createRelayDeviceStore(dir);
    const machine = { id: hostId, name, capabilities: {}, agents: [
      { id: 'kimi-2', label: 'Kimi Code · 工作' }, { id: 'codex', label: 'Codex' }
    ] };
    const target = { id: 'shared-thread', title: name + '的任务', workspace: '研发项目', status: 'approval' };
    const other = { id: 'shared-thread', title: '整理测试报告', status: 'running' };
    const subscribers = new Set();
    const summary = () => JSON.stringify({ machine, events: true, at: Date.now(),
      agents: machine.agents.map(agent => ({ ...agent, threads: [agent.id === 'kimi-2' ? target : other] })) });
    const push = () => {
      for (const client of subscribers) client.write('data: ' + summary() + '\n\n');
    };
    const app = createServer((req, res) => {
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      if (pathname === '/api/threads/shared-thread/file') {
        downloadHosts.push(hostId);
        const start = Number(/^bytes=(\d+)-/.exec(req.headers.range)[1]);
        const end = start === 0 ? 262143 : 262655;
        res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/262656`, 'Content-Length': end - start + 1,
          ETag: '"same-name"' });
        return res.end(Buffer.alloc(end - start + 1, name === '主机甲' ? 1 : 2));
      }
      if (pathname === '/api/activity/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        subscribers.add(res);
        res.once('close', () => subscribers.delete(res));
        res.write('data: ' + summary() + '\n\n');
        return;
      }
      if (pathname.endsWith('/stream')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('event: state\ndata: ' + JSON.stringify({ threadId: target.id, connection: 'live',
          active: true, turns: [], items: [], approvals: [], questions: [] }) + '\n\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (pathname === '/api/activity') return res.end(summary());
      if (pathname.endsWith('/threads')) return res.end(JSON.stringify({
        machine, threads: [pathname === '/api/threads' ? other : target], workspaces: []
      }));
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
    return { identity, devices, target, subscribers, push };
  }

  const { identity: first, subscribers: localStreams } = await startHost('fixture-switch-a', '主机甲');
  const { identity: second, devices: secondDevices, target: remote, subscribers: remoteStreams, push } =
    await startHost('fixture-switch-b', '主机乙');
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 420, height: 800 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.alerts = [];
    window.moraiTaskNotifications = {
      postMessage(text) {
        const message = JSON.parse(text);
        if (message.action === 'permission') this.onmessage({ data: 'granted' });
        else window.alerts.push(message);
      }
    };
  });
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
    const avatar = page.locator('.topbar .current-machine-name');
    assert.equal(await avatar.innerText(), Array.from(name)[0].toUpperCase());
    assert.equal(await avatar.getAttribute('title'), name);
    if (await page.locator('#sheet').isVisible()) await page.locator('#sheet-close').click();
    await page.getByRole('button', { name: '切换电脑' }).click();
  }

  const currentRow = page.locator('.machine-choice[aria-current="true"]');
  const otherRow = page.locator('.machine-choice[aria-current="false"]');
  await openPicker('主机甲');
  await page.click('#sheet-close');
  await page.click('#activity-trigger');
  const activity = page.locator('.activity-row');
  await activity.nth(3).waitFor({ timeout: 6000 });
  assert.equal(await activity.count(), 4);
  await page.getByRole('button', { name: '开启系统通知' }).click();
  await page.waitForFunction(() => window.alerts.filter(row => row.action === 'show').length === 2, null, { timeout: 6000 });
  const alert = await page.evaluate(id => window.alerts.find(row => row.relayHost === id), second.hostId);
  assert.equal(alert.machineName, '主机乙');
  assert.equal(alert.agent, 'kimi-2');
  assert.equal(alert.event, 'approval');
  assert.equal(alert.thread, 'shared-thread');
  await page.waitForSelector('.activity-filters .icon-button:enabled');
  for (let n = 0; n < 100 && (!localStreams.size || !remoteStreams.size); n++) await delay(30);
  assert.equal(localStreams.size, 1);
  assert.equal(remoteStreams.size, 1);
  remote.title = '跨电脑实时更新';
  push();
  await activity.filter({ hasText: remote.title }).waitFor({ timeout: 2500 });
  remote.title = '主机乙的任务';
  remote.status = 'unread';
  remote.resultAt = Date.now();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('morai:message-check'));
  });
  push();
  await page.waitForFunction(id => window.alerts.some(row => row.relayHost === id && row.event === 'complete'),
    second.hostId, { timeout: 6000 });
  assert.equal(await page.evaluate(() => window.alerts.filter(row => row.action === 'show').length), 3);
  remote.status = 'approval';
  push();
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.getByRole('button', { name: '关闭系统通知' }).click();
  assert.equal(await page.evaluate(() => window.alerts.findLast(row => row.action === 'watch').enabled), false);
  await page.locator('.activity-row[data-kind=pending]').nth(1).waitFor();
  assert.equal(await page.evaluate(() => window.__moraiRelay.getStatus().hostId), first.hostId);
  await page.locator('.activity-filters button').filter({ hasText: '待处理' }).click();
  assert.equal(await activity.count(), 2);
  await activity.filter({ hasText: '主机甲的任务' }).click();
  await page.locator('#thread-name').filter({ hasText: '主机甲的任务' }).waitFor({ timeout: 5000 });
  assert.equal(new URL(page.url()).searchParams.get('agent'), 'kimi-2');
  await page.click('#activity-trigger');
  await activity.filter({ hasText: '主机乙的任务' }).click({ timeout: 6000 });
  await page.locator('#thread-name').filter({ hasText: '主机乙的任务' }).waitFor({ timeout: 6000 });
  assert.equal(new URL(page.url()).searchParams.get('relayHost'), second.hostId);
  assert.equal(new URL(page.url()).searchParams.get('agent'), 'kimi-2');
  assert.equal(new URL(page.url()).searchParams.get('thread'), 'shared-thread');
  await openPicker('主机乙');
  await otherRow.filter({ hasText: first.fingerprint }).click();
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
  // Hold back the first write, then switch before requesting the next range.
  // Both machines expose the same thread, path and validator.
  await page.evaluate(async () => {
    const { downloadWorkspaceFile } = await import('/workspace-files.js?v=file-access-1');
    let size = 0;
    window.moraiFileSaver = {
      postMessage(data) {
        const { action, bytes } = JSON.parse(data);
        const reply = () => this.onmessage({ data: '{}' });
        if (action === 'write') {
          const part = atob(bytes);
          if (part.charCodeAt(0) !== 1) throw Error('混入其他电脑的内容');
          size += part.length;
          if (!window.resumeWrite) { window.resumeWrite = reply; return; }
        }
        queueMicrotask(reply);
      }
    };
    window.transfer = downloadWorkspaceFile('/api/threads/shared-thread/file?path=same.bin&download=1', 'same.bin')
      .then(() => size);
  });
  await page.waitForFunction(() => window.resumeWrite);
  await otherRow.filter({ hasText: second.fingerprint }).click();
  await openPicker('主机乙');
  assert.equal(await page.evaluate(async () => {
    window.resumeWrite();
    try { return await window.transfer; } finally { delete window.moraiFileSaver; }
  }), 262656);
  assert.deepEqual(downloadHosts, [first.hostId, first.hostId]);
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

  // A native notification may open the app on the pairing screen or on a different computer.
  const android = await page.context().newPage();
  android.setDefaultTimeout(6000);
  await android.addInitScript(() => {
    const get = window.fetch.bind(window);
    window.tunnels = [];
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        if (new URL(this.url).pathname === '/ws/relay') window.tunnels.push(this);
      }
      send(data) {
        if (!this.stalled) super.send(data);
      }
    };
    localStorage.setItem('morai:notify-browser', 'false');
    window.__moraiAndroid = {
      dictationAvailable: async () => false,
      relayRequest: async (path, options) => (await get(path, options)).json(),
      loadIdentity: async () => JSON.parse(localStorage.getItem('morai:relay:client-identity:v1')),
      directActivity: async () => ({ status: 200, data: { machine: { id: 'lan', name: '直连电脑' }, agents: [
        { id: 'chatgpt', label: 'ChatGPT', threads: [{ id: 'local-chat', title: '直连会话', status: 'question' }] }
      ] } }),
      openDirect: url => { window.openedDirect = url; }
    };
    localStorage.setItem('morai:machines', JSON.stringify([{ name: '直连电脑', origin: 'http://192.168.2.5:8787' }]));
  });
  async function checkHostTabs(client, count) {
    const sheet = client.locator('#sheet');
    const tabs = sheet.getByRole('tablist', { name: '切换电脑' });
    const active = tabs.locator('[aria-selected=true]');
    await client.locator('#thread-name').filter({ hasText: '主机乙的任务' }).waitFor({ timeout: 6000 });
    await client.fill('#input', '只在乙上的草稿', { timeout: 6000 });
    await client.click('#thread-trigger');
    await tabs.getByText('主机甲', { exact: true }).waitFor({ timeout: 6000 });
    assert.equal(await tabs.locator('button').count(), count);
    assert.equal(await active.innerText(), '主机乙');
    await tabs.getByText('主机甲', { exact: true }).click();
    await active.filter({ hasText: '主机甲' }).waitFor({ timeout: 6000 });
    await sheet.locator('.thread-row').filter({ hasText: '主机甲的任务' }).waitFor({ timeout: 6000 });
    assert.equal(await sheet.getByText('主机乙的任务').count(), 0);
    assert.equal(await client.inputValue('#input'), '');
    assert.equal(new URL(client.url()).searchParams.get('relayHost'), first.hostId);
    await tabs.getByText('主机乙', { exact: true }).click({ timeout: 6000 });
    await active.filter({ hasText: '主机乙' }).waitFor({ timeout: 6000 });
    assert.equal(await client.inputValue('#input'), '只在乙上的草稿');
    assert.equal(new URL(client.url()).searchParams.get('relayHost'), second.hostId);
    await client.click('#sheet-close');
  }
  const enableClients = () => {
    for (const host of ['fixture-switch-a', 'fixture-switch-b']) {
      for (const platform of ['android', 'browser']) {
        localStorage.setItem('morai:client-list:v1:' + platform + ':' + host, '["kimi-2"]');
      }
    }
  };

  await android.addInitScript(enableClients);
  await android.goto(origin + '/?view=home');
  await android.locator('#pairing .activity-count[data-pending=true]').filter({ hasText: /^3$/ }).waitFor();
  await android.locator('#pairing').getByRole('button', { name: '消息中心' }).click();
  await android.locator('.activity-row').nth(4).waitFor();
  await android.locator('.activity-row').filter({ hasText: '直连会话' }).click();
  const direct = new URL(await android.evaluate(() => window.openedDirect));
  assert.equal(direct.searchParams.get('mode'), 'chatgpt');
  assert.equal(direct.searchParams.get('chat'), 'local-chat');
  assert.equal(direct.searchParams.get('activity'), 'lan');
  await android.evaluate(() => {
    window.EventSource = class extends EventSource {
      constructor(...args) {
        super(...args);
        if (args[0] === '/api/activity/events') return;
        window.currentStream = this;
        this.addEventListener('state', () => { this.received = true; });
      }
    };
  });
  for (const [host, title] of [[first.hostId, '主机甲的任务'], [second.hostId, '主机乙的任务']]) {
    if (host === second.hostId) {
      // Switch hosts while the first machine's foreground probe is still pending.
      await android.waitForFunction(() => window.currentStream?.received);
      await android.evaluate(() => {
        for (const socket of tunnels) socket.stalled = true;
        window.dispatchEvent(new Event('morai:foreground'));
      });
    }
    const href = origin + '/?' + new URLSearchParams({ relayHost: host, activity: host, agent: 'kimi-2', thread: 'shared-thread' });
    assert.equal(await android.evaluate(url => window.__moraiAndroid.openConversation(url), href), true);
    await android.locator('#thread-name').filter({ hasText: title }).waitFor();
    assert.equal(await android.locator('#sheet').isVisible(), false);
  }
  // Android may signal foreground without a DOM visibility change. A silent
  // connection must be replaced and the selected thread resubscribed right away.
  await android.waitForFunction(() => window.currentStream?.received && currentStream.readyState === EventSource.OPEN);
  await android.evaluate(() => {
    window.previousStream = currentStream;
    window.wakeStates = [];
    window.addEventListener('morai:relay-status', event => {
      wakeStates.push(event.detail.state);
      if (event.detail.state === 'connected') window.resubscribed ??= currentStream !== previousStream;
    });
    for (const socket of tunnels) socket.stalled = true;
    window.dispatchEvent(new Event('morai:foreground'));
  });
  await android.waitForFunction(() => currentStream !== previousStream && currentStream.received);
  assert.deepEqual(await android.evaluate(() => [...new Set(wakeStates)]), ['reconnecting', 'connected']);
  assert.equal(await android.evaluate(() => window.resubscribed), true);
  assert.equal(await android.evaluate(() => window.__moraiRelay.getStatus().hostId), second.hostId);
  assert.equal(await android.locator('#thread-name').innerText(), '主机乙的任务');
  await checkHostTabs(android, 3);
  await android.evaluate(() => localStorage.removeItem('morai:machines'));
  await android.close();

  const [device] = secondDevices.list();
  secondDevices.revoke(device.id);
  await otherRow.filter({ hasText: second.fingerprint }).click();
  const authCode = page.locator('#relay-host-auth-code');
  await authCode.fill(pairingCode, { timeout: 5000 });
  assert.equal(new URL(page.url()).searchParams.get('relayHost'), second.hostId);
  await page.locator('#relay-host-auth-submit').click();
  await openPicker('主机乙');
  await currentRow.filter({ hasText: second.fingerprint }).waitFor({ timeout: 5000 });

  await page.addInitScript(enableClients);
  await page.reload();
  await checkHostTabs(page, 2);
  await page.context().clearCookies();
  await openPicker('主机乙');
  await page.getByRole('link', { name: '前往账号登录' }).waitFor({ timeout: 5000 });
  assert.equal(await currentRow.count(), 1);
  assert.equal(await otherRow.count(), 0);
});
