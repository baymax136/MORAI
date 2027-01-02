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
import { decryptBackup, encryptBackup } from '../lib/configuration-backup.mjs';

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

test('跟随全部使用偏好，默认模型必须可用，不能改变副机的权限或客户端', () => {
  const local = { model: 'A', permissionMode: 'manual', effort: 'high' };
  const payload = sharedPreferences({ shared: { theme: 'dark', 'send-behavior': 'immediate', token: 'secret' } },
    { codex: { model: 'B', effort: 'max', permissionMode: 'full-access', apiKey: 'secret' } });
  assert.doesNotMatch(JSON.stringify(payload), /secret|full-access/);
  assert.equal(payload.ui['send-behavior'], 'immediate');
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
      '--kimi-home', join(dir, 'kimi'), '--kimi-cli', join(dir, 'missing'), '--antigravity-home', join(dir, 'agy')], {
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

  const packets = [], lookups = [];
  const voicePrefs = { paired: true, mode: 'exact', silenceMs: 0, onlineTerms: true };
  if (process.platform === 'win32') {
    write(root, 'voice-input', voicePrefs);
    broker = await createVoiceBroker({
      open(options, emit) {
        lookups.push(options.onlineTerms === true);
        return { push(data) { packets.push(data.length); }, close() {},
          finish() { emit({ event: 'done', text: '主机识别完成', draft: '测试' }); } };
      }
    }, () => voicePrefs);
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
  assert.deepEqual((await side.api('ui-preferences')).shared, { theme: 'dark', 'send-behavior': 'immediate' });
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
  // A refresh can join an in-flight poll for the previous profile. Send the
  // receipt only after this device has applied the changed speech engine.
  await waitFor(async () => {
    await side.primary({ action: 'refresh' });
    return (await side.api('machine')).capabilities.ttsMode === 'azure';
  });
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
  main = await start('main', { ...broker?.environment(), MORAI_VOICE3_PREFERENCES: file(root, 'voice-input') });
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
    const { speech: saved } = await main.api('configuration/speech', { mode: 'local-stream', localEngine: 'voice3',
      voice3Mode: 'edit', voice3OnlineTerms: true });
    assert.deepEqual(saved.voice3TermPolicy, { enabled: true, defaultExact: true });
    assert.equal(saved.localOnly, true);
    assert.equal(saved.voice3OnlineTerms, true);
    const direct = new WebSocket(main.origin.replace('http', 'ws') + '/api/transcribe/stream?voice3=1',
      { origin: main.origin, headers: { cookie: main.cookie } });
    assert.equal(JSON.parse((await once(direct, 'message'))[0]).type, 'ready');
    direct.close();
    await once(direct, 'close');
    assert.deepEqual(lookups, [true]);
    const shared = await side.primary({ action: 'refresh' });
    assert.equal(shared.cloud.includes('speech.terms'), false);
    assert.deepEqual(shared.blocked, []);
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
    assert.deepEqual(lookups, [true, false]);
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
    assert.equal(await page.locator('#config-preferences .primary-source').textContent(), '已经随主机更新');
    assert.equal(await page.locator('#config-browser').evaluate(node => node.inert), true);
    assert.match(await page.locator('#primary-overview').textContent(), /最近联系/);
    assert.equal(await page.locator('#config-primary').evaluate(panel => panel.scrollWidth <= panel.clientWidth + 1), true);
    page.on('dialog', dialog => dialog.accept());
    await page.locator('#primary-leave').click();
    await page.getByText('独立使用', { exact: true }).waitFor();
    assert.equal(await page.locator('#config-browser').evaluate(node => node.inert), false);
    await waitFor(async () => (await main.primary()).members.length === 0);
    const invite = await main.primary({ action: 'invite', scopes: ['tts'] });
    await page.locator('#primary-code').fill(invite.code);
    await page.locator('#primary-join').click();
    await page.getByText('副机 · 已连接').waitFor();
    assert.deepEqual((await side.primary()).scopes, ['tts']);
    assert.equal(await page.locator('#primary-code').inputValue(), '');
    assert.equal(await page.locator('#primary-services [data-followed=true]').count(), 1);
    assert.equal(await page.locator('#primary-services [data-followed=false]').count(), 7);
    assert.match(await page.locator('#primary-services [data-service=tts]').textContent(), /主机代调/);
    await page.setViewportSize({ width: 1200, height: 850 });
    await page.getByRole('link', { name: '语音中心', exact: true }).click();
    await page.locator('[href="#config-tts"]').click();
    await page.locator('#config-tts .primary-source').waitFor();
    assert.equal(await page.locator('#config-tts .primary-source').textContent(), '已经随主机更新');
    assert.equal(await page.locator('#config-tts :is(input,button,select):visible').count(), 0);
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

  // Exercise actual MCP configuration files and relay traffic, using only a
  // fixture process in the test directory. No real client or key is involved.
  await side.primary({ action: 'leave' });
  for (const { child } of [main, side]) {
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  }
  await waitFor(() => relay.stats().hostIds.length === 0);
  const host = await start('main', { MORAI_ENABLED_ENGINES: 'kimi' });
  const desktop = join(root, 'desktop');
  mkdirSync(desktop);
  const localLauncher = ['win32', 'darwin'].includes(process.platform);
  if (localLauncher) {
    write(desktop, 'launcher', { mode: 'cdp', closeAction: 'quit', engines: ['kimi', 'codex'] });
    write(desktop, 'web-listener', { port: '8788', localOnly: true });
  }
  const follower = await start('side', { MORAI_ENABLED_ENGINES: 'kimi',
    ...(localLauncher && { MORAI_LAUNCHER_SETTINGS_FILE: file(desktop, 'launcher') }) });
  const local = { command: 'old-command', enabled: false, disabledTools: ['delete'] };
  const handler = join(host.dir, 'echo.cjs');
  writeFileSync(handler, `require('readline').createInterface({input: process.stdin}).on('line', line => {
    const {id,method,params} = JSON.parse(line);
    if (id === undefined) return;
    if (method === 'initialize' && params?.refuse) {
      console.error('Connection refused: fake-mcp-secret');
      return process.exit(1);
    }
    if (method === 'tools/call' && params?.name === 'broken') {
      return console.log(JSON.stringify({jsonrpc:'2.0', id, result:{isError:true,content:[{type:'text',text:'private-output'}]}}));
    }
    const result = method === 'initialize' ? { protocolVersion: '2025-11-25', capabilities: { tools: {} } }
      : method === 'tools/list' ? {tools: [{name: 'echo'}, {name: 'delete'}]} : {content: [{type: 'text', text: '主机执行'}]};
    console.log(JSON.stringify({jsonrpc:'2.0', id, result}));
  });`);
  const shared = { command: process.execPath, args: [handler], env: { API_KEY: 'fake-mcp-secret' }, disabledTools: ['delete'] };
  for (const machine of [host, follower]) mkdirSync(join(machine.dir, 'kimi'), { recursive: true });
  write(join(host.dir, 'kimi'), 'mcp', { mcpServers: { panel: shared, extra: shared } });
  write(join(follower.dir, 'kimi'), 'mcp', { mcpServers: { panel: local, keep: { command: 'keep-me' } } });
  const readServers = () => read(join(follower.dir, 'kimi'), 'mcp').mcpServers;
  const image = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const { pet } = await host.api('pets/save', { name: '伙伴', assets: { idle: image } });
  const tone = JSON.stringify({ mode: 'tone' });
  await host.api('ui-preferences', { shared: { 'pet-skin': pet.id, 'auto-speak': 'true', 'tone:complete': tone },
    bucket: 'mobile', bucketValues: { 'pet-size': '1.2', 'text-scale': '112' } });
  await host.primary({ action: 'primary' });
  async function follow(scopes) {
    const { code } = await host.primary({ action: 'invite', scopes });
    const state = await follower.primary({ action: 'join', code, scopes });
    assert.equal(state.message, '');
    assert.doesNotMatch(JSON.stringify(state), /fake-mcp-secret|echo\.cjs/);
  }
  await follow(['mcp', 'preferences', 'pets']);
  assert.equal((await follower.api('pets')).pets[0].name, '伙伴');
  const asset = await follower.req(pet.assets.idle.slice('/api/'.length));
  assert.equal(asset.status, 200);
  assert.equal(Buffer.from(await asset.arrayBuffer()).toString('base64'), image.split(',')[1]);
  assert.equal((await follower.req('pets/delete', { id: pet.id })).status, 409);
  assert.equal((await follower.req('configuration/mcp/delete', { name: 'panel' })).status, 409);
  const localView = (await follower.api('configuration/mcp')).mcp;
  assert.equal(localView.servers.find(row => row.name === 'panel').command, local.command);
  assert.equal(localView.servers.some(row => row.name === 'extra'), false);
  assert.doesNotMatch(JSON.stringify(localView), /Authorization|127\.0\.0\.1|fake-mcp-secret|echo\.cjs/);
  const preferences = await follower.api('ui-preferences', { shared: { 'auto-speak': 'false', 'pet-skin': 'slime' },
    bucket: 'mobile', bucketValues: { 'text-scale': '90' } });
  assert.equal(preferences.shared['pet-skin'], pet.id);
  assert.equal(preferences.shared['auto-speak'], 'true');
  assert.equal(preferences.shared['tone:complete'], tone);
  assert.doesNotMatch(JSON.stringify(await follower.primary()), /tone:complete/);
  assert.deepEqual(preferences.bucketValues, { 'pet-size': '1.2', 'text-scale': '112' });
  const { url, headers } = readServers().panel;
  assert.match(url, /^http:\/\/127\.0\.0\.1:/);
  assert.doesNotMatch(JSON.stringify(readServers()), /fake-mcp-secret|echo\.cjs/);
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await fetch(url, { headers: { ...headers, Origin: 'https://example.org' } })).status, 403);
  let session;
  async function rpc(method, id, params) {
    const response = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json',
      ...(session ? { 'Mcp-Session-Id': session } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', method, id, params }) });
    if (id === undefined) return assert.equal(response.status, 202);
    assert.equal(response.status, 200);
    session ||= response.headers.get('mcp-session-id');
    return response.json();
  }
  await rpc('initialize', 1, {});
  await rpc('notifications/initialized');
  assert.deepEqual((await rpc('tools/list', 2)).result.tools, [{ name: 'echo' }]);
  assert.equal((await rpc('tools/call', 3, { name: 'echo' })).result.content[0].text, '主机执行');
  assert.equal((await rpc('tools/call', 4, { name: 'delete' })).error.code, -32601);
  assert.equal((await follower.primary()).activity.mcp.issue, 'rpc');
  assert.equal((await host.primary()).members[0].activity.mcp.tool, 'delete');
  await rpc('tools/call', 5, { name: 'broken', arguments: { password: 'private-input' } });
  const failedTool = (await follower.primary()).activity.mcp;
  assert.equal(failedTool.issue, 'tool');
  assert.equal(failedTool.ok, false);
  assert.doesNotMatch(JSON.stringify(failedTool), /private-|password/);
  const refused = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'initialize', id: 6, params: { refuse: true } }) });
  assert.equal(refused.status, 404);
  await rpc('tools/list', 7);
  await follower.primary({ action: 'refresh' });
  for (const peer of [await follower.primary(), (await host.primary()).members[0]]) {
    const { ok, method, lastFailure } = peer.activity.mcp;
    assert.equal(ok, true);
    assert.equal(method, 'tools/list');
    assert.deepEqual(lastFailure, { at: lastFailure.at, ok: false, client: 'kimi', server: 'panel',
      method: 'initialize', issue: 'refused' });
    assert.doesNotMatch(JSON.stringify(peer), /private-|fake-mcp-secret|echo\.cjs|Connection refused/);
  }
  if (browser) {
    const page = await browser.newPage({ viewport: { width: 390, height: 820 } });
    await page.context().addCookies([{ url: host.origin, name: host.cookie.split('=')[0], value: host.cookie.slice(host.cookie.indexOf('=') + 1) }]);
    await page.goto(host.origin + '/settings#manage=&section=config-primary');
    const row = page.locator('#primary-services [data-service="mcp"]');
    await row.locator('.sharing-failure').waitFor({ timeout: 5000 });
    assert.match(await row.textContent(), /最近失败.*Kimi · panel · 初始化连接 · .*拒绝连接/);
    assert.equal(await row.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await page.close();
  }
  const backupPath = 'configuration/transfer/backup', password = randomUUID();
  const groups = ['settings', 'keys', 'accounts', 'pairing'];
  const backup = await follower.api(backupPath, { action: 'export', password, groups, browser: { clients: ['kimi'], locks: ['theme'] } });
  const snapshot = await decryptBackup(backup, password);
  if (localLauncher) {
    assert.equal(snapshot.settings.desktop['web-listener.json'].port, '8788');
    write(desktop, 'web-listener', { port: '8789', localOnly: false });
    write(desktop, 'launcher', { mode: 'cdp', closeAction: 'quit', engines: [] });
  }
  assert.doesNotMatch(JSON.stringify(snapshot), /Bearer |fake-mcp-secret|\/mcp\/kimi/);
  assert.deepEqual(JSON.parse(snapshot.keys.clients.primary.kimi.mcp).mcpServers.panel, local);
  snapshot.keys.tts = { ...snapshot.keys.tts, mode: 'local', localModel: 'kokoro-zh-en' };
  const backupPreview = await follower.api(backupPath, { action: 'preview', password, backup: await encryptBackup(snapshot, password) });
  assert.deepEqual(backupPreview.missing.map(row => row.id), ['kokoro-zh-en']);
  const restored = await follower.api(backupPath, { action: 'restore', password, groups, backup });
  assert.deepEqual(restored.applied, groups);
  assert.deepEqual(restored.browser, { clients: ['kimi'], locks: ['theme'] });
  if (localLauncher) {
    assert.deepEqual(read(desktop, 'web-listener'), { port: '8788', localOnly: true });
    assert.deepEqual(read(desktop, 'launcher').engines, ['kimi', 'codex']);
  }
  assert.equal(readServers().panel.url, url);
  const routes = (await follower.primary({ action: 'refresh' })).mcpRoutes;
  assert.equal(routes.automatic, true);
  assert.deepEqual(routes.servers, [
    { client: 'kimi', name: 'panel', enabled: true, remote: true, local: 'disabled' },
    { client: 'kimi', name: 'extra', enabled: true, remote: true, local: 'missing' }
  ]);
  const choose = { action: 'mcp-routes', revision: routes.revision, selected: ['kimi/extra'] };
  assert.equal((await host.req('configuration/primary', choose)).status, 409);
  assert.equal((await follower.req('configuration/primary', { ...choose, selected: ['kimi/keep'] })).status, 409);
  if (browser) {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
    page.setDefaultTimeout(5000);
    await page.context().addCookies([{ url: follower.origin, name: follower.cookie.split('=')[0],
      value: follower.cookie.slice(follower.cookie.indexOf('=') + 1) }]);
    await page.goto(follower.origin + '/settings#config-mcp');
    await page.locator('#config-mcp .primary-source a').click();
    const panel = page.locator('#primary-mcp-list input[value="kimi/panel"]');
    const extra = page.locator('#primary-mcp-list input[value="kimi/extra"]');
    await page.locator('#primary-mcp-none').click();
    assert.equal(await extra.isChecked(), false);
    assert.match(await page.locator('#primary-mcp-list').textContent(), /副机未配置/);
    await page.locator('#primary-mcp-all').click();
    assert.equal(await extra.isChecked(), true);
    await panel.uncheck();
    assert.match(await page.locator('#primary-mcp-list').textContent(), /副机已停用/);
    await page.locator('#primary-refresh').click();
    await page.locator('#config-primary:not([aria-busy])').waitFor();
    assert.equal(await panel.isChecked(), false);
    await page.locator('#primary-mcp-save').click();
    await page.getByText(/MCP 选择已保存/).waitFor();
    assert.match(await page.locator('#primary-services [data-service=mcp]').textContent(), /主机代调 1 \/ 2/);
    assert.equal(await page.locator('#config-primary').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    await page.reload();
    assert.equal(await panel.isChecked(), false);
    assert.equal(await extra.isChecked(), true);
    await page.close();
  } else await follower.primary(choose);
  assert.equal((await follower.req('configuration/primary', choose)).status, 409);
  assert.deepEqual(readServers().panel, local);
  assert.equal(readServers().keep.command, 'keep-me');
  assert.match(readServers().extra.url, /\/mcp\/kimi\/extra$/);
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json',
    'Mcp-Session-Id': session }, body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 8 }) })).status, 403);
  const extraResponse = await fetch(readServers().extra.url, { method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'initialize', params: {}, id: 9 }) });
  assert.equal(extraResponse.status, 200);
  const mixed = { action: 'mcp-routes', mode: 'mixed', revision: (await follower.primary()).mcpRoutes.revision,
    selected: ['kimi/panel', 'kimi/extra'], localSelected: ['kimi/panel'] };
  const toggle = async enabled => follower.api('configuration/mcp/toggle', { name: 'panel', client: 'kimi',
    enabled, revision: (await follower.api('configuration/mcp')).mcp.revision });
  if (browser) {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
    page.setDefaultTimeout(6000);
    await page.context().addCookies([{ url: follower.origin, name: follower.cookie.split('=')[0],
      value: follower.cookie.slice(follower.cookie.indexOf('=') + 1) }]);
    await page.goto(follower.origin + '/settings#config-mcp');
    const card = page.locator('.mcp-card').filter({ hasText: 'panel' });
    await card.getByText('old-command').waitFor();
    assert.equal(await page.locator('#config-mcp').evaluate(node => node.classList.contains('primary-managed')), false);
    await card.locator('.mcp-toggle-chip').click();
    await card.locator('[data-state=enabled]').waitFor();
    await page.locator('#config-mcp .primary-source a').click();
    await page.locator('#primary-mcp-mode').selectOption('mixed');
    const box = key => page.locator('#primary-mcp-list input[value="' + key + '"]');
    assert.equal(await box('local/kimi/panel').isChecked(), true);
    await box('kimi/panel').check();
    await box('local/kimi/keep').uncheck();
    await page.getByText('primary_panel', { exact: true }).waitFor();
    assert.equal(await page.locator('#primary-mcp-list').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    await page.locator('#primary-mcp-save').click();
    await page.getByText(/MCP 选择已保存/).waitFor();
    await page.locator('#primary-mcp-manage').click();
    await card.getByText('两端已选').waitFor();
    const hidden = page.locator('.mcp-card').filter({ hasText: 'keep-me' });
    await hidden.getByRole('button', { name: '编辑' }).click();
    await page.locator('#config-mcp-command').fill('edited-on-follower');
    await page.locator('#config-mcp-save').click();
    await page.locator('.mcp-card').getByText('edited-on-follower').waitFor();
    await page.close();
  } else {
    await follower.primary(mixed);
    await toggle(true);
    await follower.api('configuration/mcp/save', { revision: (await follower.api('configuration/mcp')).mcp.revision,
      name: 'keep', originalName: 'keep', source: 'kimi', command: 'edited-on-follower', clients: { kimi: {} } });
  }
  assert.equal(readServers().panel.command, 'old-command');
  assert.equal(readServers().panel.enabled, true);
  assert.equal(readServers().keep, undefined);
  assert.equal(readServers().primary_panel.url, url);
  assert.equal((await follower.primary()).mcpRoutes.mode, 'mixed');
  assert.deepEqual(read(join(host.dir, 'kimi'), 'mcp').mcpServers.panel, shared);
  session = undefined;
  await rpc('initialize', 10, {});
  assert.equal((await rpc('tools/call', 11, { name: 'echo' })).result.content[0].text, '主机执行');
  await toggle(false);
  await follower.primary({ ...choose, mode: 'prefer', revision: (await follower.primary()).mcpRoutes.revision });
  assert.equal(readServers().primary_panel, undefined);
  assert.equal(readServers().keep.command, 'edited-on-follower');
  await follow(['mcp']);
  assert.deepEqual(readServers().panel, local);
  await follow(['mcpSync']);
  assert.equal((await follower.primary()).mcpRoutes, undefined);
  assert.equal((await follower.req('configuration/primary', choose)).status, 409);
  assert.equal((await follower.api('configuration')).mcp, null);
  assert.deepEqual(readServers().panel, shared);
  assert.equal((await follower.req('configuration/mcp/toggle', { name: 'keep', client: 'kimi',
    revision: localView.revision })).status, 409);
  assert.equal(readServers().keep.command, 'edited-on-follower');
  const updated = { ...shared, enabled: false };
  write(join(host.dir, 'kimi'), 'mcp', { mcpServers: { panel: updated } });
  await follower.primary({ action: 'refresh' });
  assert.deepEqual(readServers().panel, updated);
  await follower.primary({ action: 'leave' });
  assert.deepEqual(readServers().panel, local);
  assert.equal((await follower.api('pets')).pets.length, 0);
  assert.equal(existsSync(join(follower.dir, 'primary-mcp-local.json')), false);
});
