import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { WebSocket } from 'ws';
import { createRelayAuthStore } from '../relay-server/auth-store.mjs';
import { createRelayServer } from '../relay-server/server.mjs';
import { createRelayClient } from '../lib/relay-client.mjs';
import { loadOrCreateHostIdentity } from '../lib/relay-devices.mjs';
import { createVoiceBroker } from '../lib/voice3-bridge.mjs';
import { createPrimaryServices, followModel, sharedPreferences } from '../lib/primary-services.mjs';

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
const scopes = ['speech', 'tts', 'translation', 'preferences', 'notifications'];
const file = (dir, name) => join(dir, name + '.json');
const write = (dir, name, data) => writeFileSync(file(dir, name), JSON.stringify(data));
const read = (dir, name) => JSON.parse(readFileSync(file(dir, name)));
const listen = async server => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
};
async function waitFor(predicate) {
  for (let i = 0; i < 100; i++) {
    if (await predicate()) return;
    await delay(60);
  }
  assert.fail('等待本地服务超时');
}

test('跟随的默认模型必须可用，不能改变副机的权限、客户端或设备偏好', () => {
  const local = { model: 'A', permissionMode: 'manual', effort: 'high' };
  const payload = sharedPreferences({ shared: { theme: 'dark', 'send-behavior': 'immediate', token: 'secret' } },
    { codex: { model: 'B', effort: 'max', permissionMode: 'full-access', apiKey: 'secret' } });
  assert.doesNotMatch(JSON.stringify(payload), /secret|full-access|immediate/);
  assert.equal(followModel('codex', local, payload.clients.codex, []), local);
  assert.deepEqual(followModel('codex', local, payload.clients.codex, [{ id: 'B', efforts: ['low'] }]),
    { model: 'B', permissionMode: 'manual', effort: '' });
});

test('邀请一次性、过期失效、绑定设备及范围，换身份后不沿用旧授权', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-primary-auth-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const identity = await loadOrCreateHostIdentity(dir);
  const other = await loadOrCreateHostIdentity(join(dir, 'member'));
  let now = Date.now(), cloud = [];
  const options = { file: file(dir, 'primary-services'), name: 'A', identity: () => identity,
    relay: () => ({ enabled: true, accessToken: 'mrk_1234567890_abcdefghijklmnopqrstuvwxyz' }),
    snapshot: () => ({ cloud, speech: {} }), now: () => now };
  const instance = createPrimaryServices(options);
  await instance.manage({ action: 'primary' });
  const device = 'service-' + other.publicKeyB64;
  const invite = async () => {
    const { code } = await instance.manage({ action: 'invite', scopes: ['speech'] });
    await assert.rejects(instance.manage({ action: 'preview', code }), /另一台/);
    return { nonce: JSON.parse(Buffer.from(code.split('.')[1], 'base64url')).nonce, scopes: ['speech'] };
  };
  const expired = await invite();
  now += 600001;
  await assert.rejects(instance.handshake(device, 'join', expired), /失效/);
  const grant = await invite();
  await assert.rejects(instance.handshake(device, 'join', { ...grant, scopes }), /失效/);
  const { id } = await instance.handshake(device, 'join', grant);
  assert.equal(instance.status().members[0].lastSeen, now);
  assert.equal(instance.status().members[0].online, true);
  now += 50001;
  assert.equal(instance.status().members[0].online, false);
  await assert.rejects(instance.handshake(device, 'join', grant), /失效/);
  const restarted = createPrimaryServices(options);
  assert.throws(() => restarted.authorize(device, id, 'speak'), /未授权/);
  assert.throws(() => restarted.authorize('service-' + identity.publicKeyB64, id, 'stream'), /未授权/);
  cloud = ['speech.audio'];
  assert.throws(() => restarted.authorize(device, id, 'transcribe'), /未授权/);
  const state = await restarted.handshake(device, 'status', { id });
  assert.deepEqual(state.profile.blocked, ['speech']);
  assert.deepEqual(restarted.status().members[0].blocked, ['speech']);
  assert.equal(state.profile.speech, undefined);
  assert.equal(createPrimaryServices({ ...options, identity: () => other }).status().role, 'standalone');
});

test('两套 MORAI 通过同账号中继代调识别、朗读、纠错、翻译和通知，主机密钥不离开服务端', { timeout: 60000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'morai-primary-e2e-'));
  const authStore = await createRelayAuthStore({ sqlitePath: ':memory:', trialDays: 3, allowRegistration: true });
  const relay = createRelayServer({ authStore, serveStatic: false, stunUrls: [], logger: { log() {} } });
  const calls = [], children = [];
  const vendor = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({ url: req.url, auth: req.headers.authorization || req.headers['ocp-apim-subscription-key'], body });
    if (req.url.endsWith('/reject')) return res.writeHead(502).end('fixture-webhook-secret');
    if (req.url.endsWith('/speech')) {
      if (body.includes('fail-audio')) return res.writeHead(500).end('fixture-tts-secret');
      return res.writeHead(200, { 'content-type': 'audio/mpeg' }).end('audio-fixture');
    }
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/transcriptions')) return res.end(JSON.stringify({ text: '测试语音' }));
    res.end(JSON.stringify({ choices: [{ message: { content: '测试翻译' } }] }));
  });
  let broker, browser, restricted;
  t.after(async () => {
    await browser?.close();
    restricted?.close();
    broker?.close();
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode) continue;
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    vendor.close();
    await relay.close();
    await authStore.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { relayKey, user } = await authStore.registerUser({ email: 'primary-test@example.com', password: randomUUID() });
  await authStore.adminUpdateUser(user.id, { plan: 'basic' });
  const port = (await relay.listen({ host: '127.0.0.1', port: 0 })).port;
  const relays = ['http://127.0.0.1:' + port];
  const baseUrl = await listen(vendor) + '/v1';
  // Exercise the real Azure request builder without using a live subscription.
  const mock = 'const original = globalThis.fetch; globalThis.fetch = (url, init) => original(' +
    'String(url).startsWith("https://eastasia.tts.speech.microsoft.com/") ? "' + baseUrl + '/azure/speech" : url, init);';
  const intercept = 'data:text/javascript;base64,' + Buffer.from(mock).toString('base64');
  const speech = { mode: 'cloud', apiKey: 'fixture-asr-secret', baseUrl, model: 'asr-unit', polishEnabled: true,
    polishBaseUrl: baseUrl, polishModel: 'polish-unit', polishApiKey: 'fixture-polish-secret' };
  const tts = { mode: 'cloud', apiKey: 'fixture-tts-secret', baseUrl, model: 'tts-unit', voice: 'test-voice', speed: 1.3 };
  const start = async (name, env = {}) => {
    const dir = join(root, name);
    const fresh = !existsSync(dir);
    mkdirSync(dir, { recursive: true });
    write(dir, 'relay-config', { enabled: true, accessToken: relayKey, relays, enableP2p: false });
    if (fresh && name === 'main') {
      write(dir, 'speech-config', speech);
      write(dir, 'tts-config', tts);
      write(dir, 'translation-config', { engine: 'llm', llmBaseUrl: baseUrl, llmModel: 'translate-unit', llmApiKey: 'fixture-llm-secret' });
      write(dir, 'ui-preferences', { shared: { theme: 'dark', 'send-behavior': 'immediate' } });
    } else if (fresh) {
      write(dir, 'tts-config', { mode: 'browser' });
      write(dir, 'ui-preferences', { shared: { theme: 'light', 'send-behavior': 'queue' } });
    }
    const identity = await loadOrCreateHostIdentity(dir);
    const holder = createServer(), origin = await listen(holder);
    await new Promise(resolve => holder.close(resolve));
    const child = spawn(process.execPath, ['--import', intercept, 'server.mjs', '--host', '127.0.0.1', '--port', new URL(origin).port,
      '--machine-name', name, '--codex-home', join(dir, 'empty'), '--codex-bin', join(dir, 'absent'),
      '--kimi-home', join(dir, 'kimi'), '--antigravity-home', join(dir, 'agy')], {
      cwd: new URL('../', import.meta.url), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, MORAI_DATA_DIR: dir, MORAI_ENABLED_ENGINES: '', MORAI_SHARED_APP_SERVER_URL: '',
        MORAI_SHARED_APP_SERVER_TOKEN: '', ...env }
    });
    children.push(child);
    let errors = '';
    child.stdout.resume();
    child.stderr.on('data', chunk => { errors += chunk; });
    await waitFor(() => {
      if (child.exitCode !== null) assert.fail(errors);
      return relay.stats().hostIds.includes(identity.hostId);
    });
    const headers = { origin, 'content-type': 'application/json' };
    const req = (path, body, extra) => fetch(origin + '/api/' + path, { method: body === undefined ? 'GET' : 'POST',
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body), headers: { ...headers, ...extra } });
    const paired = await req('pair', { code: read(dir, 'pairing').code });
    headers.cookie = paired.headers.get('set-cookie').split(';')[0];
    const api = async (path, body, extra) => {
      const response = await req(path, body, extra);
      const data = await response.json();
      assert.equal(response.status, 200, path + ' ' + data.error);
      return data;
    };
    return { dir, child, identity, origin, req, api, cookie: headers.cookie, primary: body => api('configuration/primary', body) };
  };

  const packets = [];
  if (process.platform === 'win32') {
    broker = await createVoiceBroker({
      open(options, emit) {
        return { push(data) { packets.push(data.length); }, close() {},
          finish() { emit({ event: 'done', text: '主机识别完成', draft: '测试' }); } };
      }
    }, () => ({ paired: true, mode: 'exact', silenceMs: 0 }));
  }
  let main = await start('main', broker?.environment());
  const side = await start('side');
  const testNotification = 'configuration/notifications/test';
  const sharedTest = { usePrimary: true, primaryFingerprint: main.identity.fingerprint };
  await side.api('configuration/notifications', { enabled: true, webhookType: 'custom', webhookUrl: baseUrl + '/local' });
  await main.api('configuration/notifications', { enabled: true, webhookType: 'custom',
    webhookUrl: baseUrl + '/events', secret: 'fixture-webhook-secret', onComplete: true });
  await main.primary({ action: 'primary' });
  // The paired management page can request an invitation from a saved
  // computer without transferring its general access rights to the follower.
  const manager = await loadOrCreateHostIdentity(join(root, 'manager'));
  const paired = createRelayClient({ hostId: main.identity.hostId, hostPublicKey: main.identity.publicKeyB64,
    clientKeyPair: manager.keyPair, accessToken: relayKey, relays, enableP2p: false });
  let code;
  try {
    const invitation = await paired.fetch('/api/configuration/primary', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'invite', scopes }) });
    assert.equal(invitation.status, 200);
    code = (await invitation.json()).code;
  } finally { paired.close(); }
  const preview = await side.primary({ action: 'preview', code });
  assert.equal(preview.fingerprint, main.identity.fingerprint);
  const result = await side.primary({ action: 'join', code, scopes });
  assert.equal(result.source, 'main');
  assert.equal(result.online, true);
  assert.equal((await main.primary()).members.length, 1);
  assert.deepEqual((await main.primary()).members[0].confirmed, []);
  assert.deepEqual(result.confirmed, scopes);
  await side.primary({ action: 'refresh' });
  assert.deepEqual((await main.primary()).members[0].confirmed, scopes);
  assert.doesNotMatch(JSON.stringify(await main.primary()), /fixture-|\/v1\/events/);
  assert.equal((await side.api('machine')).capabilities.ttsMode, 'cloud');
  assert.deepEqual((await side.api('ui-preferences')).shared, { theme: 'dark', 'send-behavior': 'queue' });
  assert.equal((await side.api('ui-preferences', { shared: { theme: 'dark' } })).shared.theme, 'dark');
  assert.equal(read(side.dir, 'ui-preferences').shared.theme, 'light');
  assert.equal((await main.req('primary/status', {}, { 'x-morai-update-owner': '1' })).status, 403);
  restricted = createRelayClient({ servicePeer: true, hostId: main.identity.hostId, hostPublicKey: main.identity.publicKeyB64,
    clientKeyPair: side.identity.keyPair, accessToken: relayKey, relays, enableP2p: false });
  assert.equal((await restricted.fetch('/api/configuration')).status, 403);
  assert.equal((await restricted.fetch('/api/configuration/transfer/backup', { method: 'POST', body: '{}' })).status, 403);
  const notify = () => restricted.fetch('/api/primary/notify', { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-morai-grant': read(side.dir, 'primary-services').id },
    body: JSON.stringify({ event: 'complete', dedupKey: '123', threadTitle: 'fixture', agentLabel: 'test',
      detail: 'ok', webhookUrl: 'https://ignored.invalid' }) });
  assert.equal((await (await notify()).json()).sent, true);
  assert.equal(calls.at(-1).url, '/v1/events');
  assert.equal(JSON.parse(calls.at(-1).body).agent, 'side · test');
  assert.equal((await (await notify()).json()).deduped, true);
  assert.equal(calls.length, 1);
  restricted.close();
  assert.equal(result.settings.canTestNotifications, true);
  assert.equal((await side.req(testNotification, { usePrimary: false })).status, 409);
  assert.equal((await side.req(testNotification, { ...sharedTest, primaryFingerprint: 'old' })).status, 409);
  await main.api('configuration/notifications', { enabled: false });
  assert.equal((await side.req(testNotification, sharedTest)).status, 409);
  assert.equal(calls.length, 1);
  await main.api('configuration/notifications', { enabled: true });
  // An old mobile client may still send the entire local form. Never relay or use it.
  const sent = await side.api(testNotification, { webhookUrl: baseUrl + '/override', secret: 'ignored', detail: 'ignored' });
  assert.deepEqual(sent, { ok: true, shared: true, source: 'main' });
  assert.equal(calls.at(-1).url, '/v1/events');
  const testEvent = JSON.parse(calls.at(-1).body);
  assert.equal(testEvent.event, 'test');
  assert.match(testEvent.detail, /side.*main/);
  assert.doesNotMatch(calls.at(-1).body, /ignored|override|fixture-webhook-secret/);
  assert.equal((await side.req(testNotification, sharedTest)).status, 429);
  assert.equal(calls.length, 2);

  const audio = await side.req('tts/speak', { text: '朗读测试', baseUrl: 'https://ignored.invalid', model: 'ignored' });
  assert.equal(await audio.text(), 'audio-fixture');
  assert.equal(calls.at(-1).auth, 'Bearer fixture-tts-secret');
  assert.equal(JSON.parse(calls.at(-1).body).model, 'tts-unit');
  await main.api('configuration/tts', { ...tts, apiKey: 'fixture-changed-secret' });
  await side.req('tts/speak', { text: '更换密钥' });
  assert.equal(calls.at(-1).auth, 'Bearer fixture-changed-secret');
  assert.doesNotMatch(await (await side.req('tts/speak', { text: 'fail-audio' })).text(), /fixture-/);
  assert.equal((await side.primary()).activity.tts.ok, false);
  await main.api('configuration/tts', { mode: 'azure', azureRegion: 'eastasia', azureVoice: 'zh-CN-YunxiNeural',
    azureKey: 'fixture-azure-secret' });
  assert.deepEqual((await main.primary()).members[0].confirmed, scopes.filter(scope => scope !== 'tts'));
  await side.primary({ action: 'refresh' });
  await side.primary({ action: 'refresh' });
  assert.deepEqual((await main.primary()).members[0].confirmed, scopes);
  assert.equal((await side.api('machine')).capabilities.ttsMode, 'azure');
  assert.equal(await (await side.req('tts/speak', { text: '跨机朗读' })).text(), 'audio-fixture');
  assert.equal(calls.at(-1).auth, 'fixture-azure-secret');
  assert.match(calls.at(-1).body, /zh-CN-YunxiNeural/);
  await main.api('configuration/tts', { mode: 'cloud' });
  const text = await side.api('transcribe', Buffer.alloc(64000), { 'content-type': 'application/octet-stream', 'x-morai-audio-format': 'audio/webm' });
  assert.match(text.text, /测试语音/);
  assert.equal(calls.at(-1).auth, 'Bearer fixture-asr-secret');
  assert.equal((await side.api('transcribe/polish', { text: '测试语音' })).engine, 'llm');
  assert.equal(calls.at(-1).auth, 'Bearer fixture-polish-secret');
  const translation = await side.api('translate', { items: [{ id: 1, text: 'Hello there' }], targetLang: 'zh-CN' });
  assert.equal(translation.results[0].translated, '测试翻译');
  assert.equal(calls.at(-1).auth, 'Bearer fixture-llm-secret');
  await side.primary({ action: 'refresh' });
  const recent = (await main.primary()).members[0].activity;
  for (const key of ['speech','translation','tts','notifications']) {
    assert.equal(recent[key].ok, true);
    assert.ok(recent[key].at > 0);
    assert.deepEqual(Object.keys(recent[key]).sort(), ['at','ok']);
  }
  assert.doesNotMatch(JSON.stringify([read(side.dir, 'primary-services'), await side.api('configuration'), result]), /fixture-\w+-secret|\/v1\/events/);
  assert.equal(existsSync(file(side.dir, 'speech-config')), false);
  assert.deepEqual(read(side.dir, 'tts-config'), { mode: 'browser' });
  const stopped = once(main.child, 'exit');
  main.child.kill();
  await stopped;
  await waitFor(() => !relay.stats().hostIds.includes(main.identity.hostId));
  assert.equal((await side.primary({ action: 'refresh' })).online, false);
  const offlineCalls = calls.length;
  assert.notEqual((await side.req(testNotification, {})).status, 200);
  assert.equal(calls.length, offlineCalls);
  assert.equal((await side.api('machine')).capabilities.ttsMode, 'browser');
  assert.equal((await side.api('ui-preferences')).shared.theme, 'light');
  main = await start('main', broker?.environment());
  assert.equal((await side.primary({ action: 'refresh' })).online, true);
  assert.equal((await main.primary()).members.length, 1);
  await main.api('configuration/notifications', { webhookUrl: baseUrl + '/reject' });
  const rejected = await side.req(testNotification, sharedTest);
  assert.equal(rejected.status, 502);
  assert.doesNotMatch(await rejected.text(), /fixture-webhook-secret|\/reject/);
  assert.equal((await side.primary()).activity.notifications.ok, false);
  await main.api('configuration/notifications', { webhookUrl: baseUrl + '/events' });
  assert.equal(await (await side.req('tts/speak', { text: '重连' })).text(), 'audio-fixture');
  assert.equal(calls.at(-1).auth, 'Bearer fixture-changed-secret');
  if (broker) {
    await main.api('configuration/speech', { mode: 'local-stream', localEngine: 'voice3' });
    await side.primary({ action: 'refresh' });
    assert.equal((await side.api('machine')).capabilities.voice3, true);
    const ws = new WebSocket(main.origin.replace('http', 'ws') + '/api/primary/stream', { origin: main.origin, headers: { cookie: main.cookie } });
    const [err] = await once(ws, 'error');
    assert.match(err.message, /403/);
    const client = new WebSocket(side.origin.replace('http', 'ws') + '/api/transcribe/stream?voice3=1&context=1',
      { origin: side.origin, headers: { cookie: side.cookie } });
    const messages = [];
    client.on('message', frame => {
      const msg = JSON.parse(frame);
      messages.push(msg);
      if (msg.type === 'ready') {
        client.send(Buffer.alloc(16000));
        client.send('{"type":"end"}');
      }
    });
    await once(client, 'open');
    client.send(JSON.stringify({ type: 'context', thread: 'only-on-side', words: ['MORAI'] }));
    await once(client, 'close');
    assert.deepEqual(packets, [16000]);
    assert.ok(messages.some(message => message.text === '主机识别完成'), JSON.stringify(messages));
    assert.ok((await side.primary({ action: 'refresh' })).activity.speech.at > recent.speech.at);

    const active = new WebSocket(side.origin.replace('http', 'ws') + '/api/transcribe/stream?voice3=1',
      { origin: side.origin, headers: { cookie: side.cookie } });
    const [first] = await once(active, 'message');
    assert.equal(JSON.parse(first).type, 'ready');
    const closed = once(active, 'close', { signal: AbortSignal.timeout(4000) });
    await main.primary({ action: 'revoke', id: (await main.primary()).members[0].id });
    await closed;
    assert.equal((await side.primary({ action: 'refresh' })).online, false);
    const again = await main.primary({ action: 'invite', scopes });
    assert.equal((await side.primary({ action: 'join', code: again.code, scopes })).online, true);
    await main.api('configuration/speech', { mode: 'local-stream', localEngine: 'auto', localModel: 'paraformer-zh-en',
      voice3Mode: 'edit', localOnly: false, polishEnabled: false });
    const changed = await side.primary({ action: 'refresh' });
    assert.ok(changed.cloud.includes('speech.terms'));
    assert.deepEqual(changed.blocked, ['speech']);
    await main.api('configuration/speech', { mode: 'local-stream', localEngine: 'voice3' });
    assert.deepEqual((await side.primary({ action: 'refresh' })).blocked, []);
  }
  if (chrome) {
    browser = await chromium.launch({ executablePath: chrome });
    const page = await browser.newPage({ viewport: { width: 390, height: 820 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.context().addCookies([{ url: side.origin, name: side.cookie.split('=')[0], value: side.cookie.slice(side.cookie.indexOf('=') + 1) }]);
    await page.goto(side.origin + '/settings#manage=&section=config-primary');
    await page.getByText('副机 · 已连接').waitFor();
    assert.match(await page.locator('#primary-info').textContent(), /main/);
    assert.equal(new URL(page.url()).hash, '#config-primary');
    assert.match(await page.locator('#primary-services').textContent(), /主题 深色/);
    assert.match(await page.locator('#primary-overview').textContent(), /最近联系/);
    assert.equal(await page.locator('#config-primary').evaluate(panel => panel.scrollWidth <= panel.clientWidth + 1), true);
    page.on('dialog', dialog => dialog.accept());
    await page.locator('#primary-leave').click();
    await page.getByText('独立使用', { exact: true }).waitFor();
    await waitFor(async () => (await main.primary()).members.length === 0);
    const invite = await main.primary({ action: 'invite', scopes: ['tts'] });
    await page.locator('#primary-code').fill(invite.code);
    await page.locator('#primary-join').click();
    await page.getByText('副机 · 已连接').waitFor();
    assert.deepEqual((await side.primary()).scopes, ['tts']);
    assert.equal(await page.locator('#primary-code').inputValue(), '');
    assert.equal(await page.locator('#primary-services [data-followed=true]').count(), 1);
    assert.equal(await page.locator('#primary-services [data-followed=false]').count(), 4);
    assert.match(await page.locator('#primary-services [data-service=tts]').textContent(), /主机代调/);
    await page.setViewportSize({ width: 1200, height: 850 });
    await page.getByRole('link', { name: '语音中心', exact: true }).click();
    await page.locator('[href="#config-tts"]').click();
    await page.locator('#config-tts .primary-source').waitFor();
    assert.match(await page.locator('#config-tts .primary-source').textContent(), /main/);
    await side.primary({ action: 'refresh' });
    await page.context().addCookies([{ url: main.origin, name: main.cookie.split('=')[0], value: main.cookie.slice(main.cookie.indexOf('=') + 1) }]);
    await page.setViewportSize({ width: 390, height: 840 });
    await page.goto(main.origin + '/settings#config-primary');
    await page.getByText('1/1 项已确认', { exact: true }).waitFor();
    assert.equal(await page.locator('#config-primary').evaluate(panel => panel.scrollWidth <= panel.clientWidth + 1), true);
    assert.deepEqual(errors, []);
  }
  const member = (await main.primary()).members[0];
  await main.primary({ action: 'revoke', id: member.id });
  const before = calls.length;
  assert.notEqual((await side.req('tts/speak', { text: '已撤销' })).status, 200);
  assert.equal(calls.length, before);
  assert.equal((await side.primary({ action: 'refresh' })).online, false);
  assert.equal((await side.api('machine')).capabilities.ttsMode, 'browser');
  await side.primary({ action: 'leave' });
  assert.equal((await side.api('ui-preferences')).shared.theme, 'light');
  assert.equal((await side.primary()).role, 'standalone');
  const beforeLocal = calls.length;
  assert.equal((await side.req(testNotification, sharedTest)).status, 409);
  assert.equal(calls.length, beforeLocal);
  assert.deepEqual(await side.api(testNotification, { usePrimary: false, webhookUrl: baseUrl + '/draft' }),
    { ok: true, shared: false, source: 'side' });
  assert.equal(calls.at(-1).url, '/v1/draft');
  await side.api(testNotification, {});
  assert.equal(calls.at(-1).url, '/v1/local');

  // Reverse roles. A new primary never inherits credentials from the old one.
  await main.primary({ action: 'leave' });
  await side.primary({ action: 'primary' });
  const otherInvite = await side.primary({ action: 'invite', scopes: ['tts', 'preferences'] });
  await main.primary({ action: 'join', code: otherInvite.code, scopes });
  assert.equal((await main.api('machine')).capabilities.ttsMode, 'browser');
  assert.equal((await main.api('ui-preferences')).shared.theme, 'light');
  await side.api('configuration/tts', tts);
  assert.deepEqual((await main.primary({ action: 'refresh' })).blocked, ['tts']);
  const count = calls.length;
  assert.notEqual((await main.req('tts/speak', { text: '未同意云端' })).status, 200);
  assert.equal(calls.length, count);
  await main.primary({ action: 'leave' });
  assert.equal((await main.api('machine')).capabilities.ttsMode, 'cloud');
  assert.equal(read(main.dir, 'tts-config').apiKey, 'fixture-changed-secret');
});
