import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createNotificationDispatcher, sendWebhookNotification } from '../lib/notifications.mjs';
import { createDesktopTaskNotifications, petStatusStream } from '../lib/task-notifications.mjs';
import { createConversationActivity } from '../lib/conversation-activity.mjs';
import { createTaskAlertMonitor, notificationSound, playNotificationTone, requestTaskNotificationPermission,
  saveNotificationSound } from '../public/notifications.js';

const old = { id: 'old', status: 'completed', saved: true };
const running = { id: 'current', desktopTurnId: 'native-current', status: 'inProgress' };
const started = { threadId: 'thread-a', connection: 'live', cdp: true, active: true, turns: [old, running] };
const context = { threadId: 'thread-a', agentLabel: 'Codex' };

test('pet stream omits content and repeated snapshots while preserving approval and completion events', () => {
  const monitor = createTaskAlertMonitor();
  const events = [];
  const sink = petStatusStream({ write(chunk) {
    assert.ok(!chunk.includes('private'));
    events.push(monitor.observe(JSON.parse(chunk.split('data: ')[1]), context)?.event);
  } });
  const emit = state => sink.write('event: state\ndata: ' + JSON.stringify(state) + '\n\n');
  emit(started);
  emit({ ...started, items: [{ text: 'private' }] });
  emit({ ...started, approvals: [{ id: 'a', command: 'private' }] });
  emit({ ...started, active: false, turns: [{ ...running, status: 'completed' }],
    items: [{ kind: 'agentMessage', phase: 'final_answer', turnId: running.id, text: 'private' }] });
  assert.deepEqual(events, [undefined, 'approval', 'complete']);
});

test('手机聊天与桌宠生成相同的提醒标识，原生播放无需启用系统通知', t => {
  const native = [];
  const overlay = [];
  const pet = createTaskAlertMonitor({ onAlert: alert => overlay.push(alert.dedupKey) });
  const chat = createTaskAlertMonitor({ soundEnabled: () => { throw Error('手机不应读取网页音效'); } });
  const sink = petStatusStream({ write(chunk) {
    pet.observe(JSON.parse(chunk.split('data: ')[1]), context);
  } });
  t.after(() => { delete globalThis.moraiPetSounds; });
  for (const state of [started, { ...started, approvals: [{ id: 'item' }] },
    { ...started, active: false, turns: [{ ...running, status: 'completed', saved: true }] }]) {
    globalThis.moraiPetSounds = { postMessage: raw => native.push(JSON.parse(raw)) };
    chat.observe(state, context);
    delete globalThis.moraiPetSounds;
    sink.write('event: state\ndata: ' + JSON.stringify(state) + '\n\n');
  }
  assert.deepEqual(native.map(m => m.event), ['approval', 'complete']);
  assert.deepEqual(native.map(m => m.dedupKey), overlay);
});

test('网页仅在默认提示音开启时允许浏览器通知发声', t => {
  const silent = [];
  globalThis.document = { hidden: true };
  globalThis.Notification = class {
    static permission = 'granted';
    constructor(title, options) { silent.push(options.silent); }
  };
  t.after(() => { delete globalThis.Notification; delete globalThis.document; delete globalThis.localStorage; });
  for (const mode of ['browser', 'soft', 'off', 'disabled']) {
    globalThis.localStorage = { getItem: () => JSON.stringify({ mode }) };
    const monitor = createTaskAlertMonitor({ systemEnabled: () => true, soundEnabled: () => mode !== 'disabled' });
    monitor.observe(started, context);
    monitor.observe({ ...started, approvals: [{ id: 'item' }] }, context);
  }
  assert.deepEqual(silent, [false, true, true, true]);
});

test('三类提示音独立记忆音量，浏览器通知、合成音、文件和解码失败回退均遵守百分比', async t => {
  const prefs = new Map(), levels = [], banners = [], starts = [];
  globalThis.localStorage = { getItem: k => prefs.get(k), setItem: (k, v) => prefs.set(k, v) };
  globalThis.document = { hidden: true };
  globalThis.Notification = class {
    static permission = 'granted';
    constructor(_, { silent }) { banners.push(silent); }
  };
  const source = name => ({ frequency: { setValueAtTime() {} }, connect() {}, start() { starts.push(name); }, stop() {} });
  globalThis.window = { AudioContext: class {
    destination = {};
    currentTime = 0;
    createGain() {
      const destination = this.destination;
      return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect(target) { if (target === destination) levels.push(this.gain.value); } };
    }
    createOscillator() { return source('tone'); }
    createBufferSource() { return source('file'); }
    async decodeAudioData(data) {
      if (!data.byteLength) throw Error('invalid');
      return {};
    }
  } };
  t.after(() => {
    delete globalThis.Notification; delete globalThis.document; delete globalThis.window; delete globalThis.localStorage;
  });
  prefs.set('morai:tone:approval', JSON.stringify({ mode: 'browser' }));
  assert.equal(notificationSound('approval').volume, 100);
  const alert = () => {
    const monitor = createTaskAlertMonitor({ systemEnabled: () => true, soundEnabled: () => true });
    monitor.observe(started, context);
    monitor.observe({ ...started, approvals: [{ id: 'ask' }] }, context);
  };
  alert();
  await saveNotificationSound('approval', 'browser', undefined, 32);
  alert();
  await saveNotificationSound('approval', 'browser', undefined, 0);
  alert();
  assert.deepEqual(banners, [false, true, true]);
  assert.deepEqual(levels, [0.32]);
  assert.equal(starts.length, 3);
  prefs.set('morai:tone:complete', JSON.stringify({ mode: 'file', name: 'custom.wav', data: 'AQ==' }));
  await saveNotificationSound('complete', 'short', undefined, 46);
  await saveNotificationSound('complete', 'file');
  playNotificationTone('complete');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts.at(-1), 'file');
  prefs.set('morai:tone:error', JSON.stringify({ mode: 'file', data: '!!!', volume: 77 }));
  playNotificationTone('error');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts.at(-1), 'tone');
  assert.deepEqual(levels, [0.32, 0.46, 0.77]);
  assert.equal(notificationSound('approval').volume, 0);
  for (const [raw, value] of [[-5, 0], [135, 100], [null, 100], ['bad', 100]]) {
    prefs.set('morai:tone:error', JSON.stringify({ mode: 'tone', volume: raw }));
    assert.equal(notificationSound('error').volume, value);
  }
});

test('Feishu delivery uses the bot result code when HTTP succeeds', async () => {
  const config = { webhookType: 'feishu', webhookUrl: 'https://example.test/hook' };
  const botResponse = body => ({ fetchImpl: async () => Response.json(body) });
  assert.deepEqual(await sendWebhookNotification(config, {}, botResponse({ code: 0 })), { ok: true, status: 200 });
  await assert.rejects(sendWebhookNotification(config, {}, botResponse({ code: 19024 })), /错误码 19024/);
  await assert.rejects(sendWebhookNotification(config, {}, botResponse({})), /飞书机器人未确认送达/);
});

test('switching views and reconnecting do not complete a running task', () => {
  const events = [];
  const alerts = createTaskAlertMonitor({ onAlert: event => events.push(event) });
  alerts.observe(started, context);
  alerts.observe({ ...started, connection: 'history', reconnecting: true, active: false }, context);
  alerts.observe({ ...started, connection: 'history', active: false, turns: [old] }, context);
  alerts.observe({ ...started, threadId: 'thread-b', active: false, turns: [old] }, context);
  alerts.observe({ ...started, active: false, turns: [old, { ...running, status: 'completed' }] }, context);
  assert.equal(events.length, 0);

  const finished = { ...started, active: false, turns: [old, { ...running, status: 'completed' }],
    items: [{ turnId: running.id, kind: 'agentMessage', phase: 'final_answer', text: '真实结果' }] };
  assert.equal(alerts.observe(finished, context)?.event, 'complete');
  assert.equal(alerts.observe(finished, context), null);
  assert.deepEqual(events.map(event => event.detail), ['真实结果']);

  alerts.reset();
  assert.equal(alerts.observe(finished, context), null);
  assert.equal(events.length, 1);
});

test('a saved failure is reported after a turn and a stop is not counted as completion', () => {
  const alerts = createTaskAlertMonitor();
  alerts.observe(started, context);
  assert.equal(alerts.observe({ ...started, active: false, turns: [old, { id: 'saved', status: 'failed', saved: true }] }, context)?.event, 'error');
  alerts.reset();
  alerts.observe(started, context);
  assert.equal(alerts.observe({ ...started, active: false, turns: [old, { ...running, status: 'interrupted', saved: true }] }, context), null);
});

test('Android requests system permission and handles live task notifications through the native bridge', async t => {
  const messages = [];
  const bridge = {
    postMessage(text) {
      const message = JSON.parse(text);
      messages.push(message);
      if (message.action === 'permission') this.onmessage({ data: 'granted' });
    }
  };
  globalThis.moraiTaskNotifications = bridge;
  t.after(() => { delete globalThis.moraiTaskNotifications; });
  assert.equal(await requestTaskNotificationPermission(), 'granted');
  const alerts = createTaskAlertMonitor({ systemEnabled: () => true });
  const route = { ...context, agent: 'codex', relayHost: 'relay-host-a' };
  alerts.observe(started, route);
  alerts.observe({ ...started, approvals: [{ id: 'approval-a' }] }, route);
  assert.deepEqual(messages, [
    { action: 'permission' },
    { action: 'show', event: 'approval', agent: 'codex', thread: 'thread-a', relayHost: 'relay-host-a' }
  ]);
});

test('the desktop discovers a busy conversation and sends Webhooks with no connected phone', async t => {
  const messages = [];
  const hook = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    messages.push(JSON.parse(body));
    response.end(JSON.stringify({ code: 0, msg: 'success' }));
  });
  await new Promise(resolve => hook.listen(0, '127.0.0.1', resolve));
  t.after(() => hook.close());
  let config = {
    enabled: true,
    webhookUrl: `http://127.0.0.1:${hook.address().port}`,
    webhookType: 'feishu',
    onApproval: true,
    onComplete: true,
    onError: true
  };
  const dispatch = createNotificationDispatcher(() => config);
  const deliveries = [];
  let listener;
  let subscriptions = 0;
  const emit = state => listener.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
  const source = {
    id: 'codex',
    label: 'Codex',
    listThreads: async () => ({ threads: [{ id: 'thread-a', running: true }, { id: 'idle', running: false }] }),
    stream(threadId, sink) {
      assert.equal(threadId, 'thread-a');
      subscriptions++;
      listener = sink;
      sink.once('close', () => { listener = undefined; });
      emit({ ...started, title: '电脑任务', approvals: [{ id: 'a1', reason: '请确认第一项' }] });
    }
  };
  const sources = () => [source];
  const desktop = createDesktopTaskNotifications({
    enabled: () => config.enabled,
    sources,
    activity: createConversationActivity({ machine: {}, sources, reads: { decorate: (_, index) => index } }),
    notify: event => deliveries.push(dispatch(event))
  });
  t.after(() => desktop.close());
  desktop.sync();
  await new Promise(resolve => setImmediate(resolve));
  desktop.watch(source, 'thread-a');
  assert.equal(subscriptions, 1);
  emit({ ...started, title: '电脑任务', approvals: [{ id: 'a2', reason: '请确认第二项' }] });
  const finished = {
    ...started, title: '电脑任务', active: false,
    turns: [{ ...running, status: 'completed', saved: true }]
  };
  emit(finished);
  emit(finished);
  assert.deepEqual(await Promise.all(deliveries), Array(3).fill({ sent: true }));
  const texts = messages.map(message => message.content.text);
  assert.ok(texts.some(text => text.includes('请确认第一项')));
  assert.ok(texts.some(text => text.includes('请确认第二项')));
  assert.ok(texts.some(text => text.includes('任务已完成')));
  config = { ...config, enabled: false };
  desktop.sync();
  assert.equal(listener, undefined);
});
