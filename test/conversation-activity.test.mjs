import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { WebSocket } from 'ws';
import { createActivityAccess } from '../lib/activity-access.mjs';
import { createAccountStore } from '../lib/accounts.mjs';
import { codexPendingAction, createActivityFeed, createConversationActivity, createReplyTracker } from '../lib/conversation-activity.mjs';
import { createThreadReads } from '../lib/thread-reads.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';
import { createActivityNotifier } from '../public/notifications.js';

test('会话动态只返回状态摘要，隔离账号和异常，保留未读直到查看结果', async t => {
  let now = 10;
  const reads = createThreadReads(':memory:', () => now);
  t.after(() => reads.close());
  const machine = { id: 'one', name: '家庭电脑', capabilities: { sensitive: true } };
  const agents = ['kimi', 'kimi-2'].map(id => ({
    id, label: id, listThreads: () => ({ threads: [
      { id: 'same', title: '同一标题', resultAt: 20, preview: 'sensitive', cwd: 'sensitive' },
      { id: 'work', running: true, resultAt: 21 },
      { id: 'pending', pending: 'approval', running: true, approvals: [{ command: 'sensitive' }] },
      { id: 'seen', nativeRead: true, resultAt: 19 },
      { id: 'old', resultAt: 1 }
    ] })
  }));
  agents.push({ id: 'broken', listThreads() { throw Error('sensitive'); } });
  agents.push({ id: 'stuck', listThreads: () => new Promise(() => {}) });
  const activity = createConversationActivity({ machine, sources: () => agents, reads, timeout: 15 });
  for (const agent of agents) reads.decorate(agent.id, { threads: [] });
  now = 100;
  const result = await activity();
  assert.equal(JSON.stringify(result).includes('sensitive'), false);
  assert.deepEqual(result.agents[0].threads.map(row => row.status), ['unread', 'running', 'approval']);
  assert.ok(result.agents.slice(2).every(agent => agent.unavailable));
  reads.mark('kimi', 'same', 20);
  const next = await activity();
  assert.deepEqual(next.agents.slice(0, 2).map(agent => agent.threads.length), [2, 3]);
  assert.deepEqual(next.agents[0].recent.map(row => row.id), ['same', 'seen']);
  now += 86_400_000;
  assert.deepEqual((await activity()).agents[0].recent, []);
});

test('共用工作区按会话合并，优先跳到实际处理账号，任一账号已读后只保留一条记录', async t => {
  let now = 10, resultAt = 20;
  const reads = createThreadReads(':memory:', () => now);
  t.after(() => reads.close());
  const source = (id, client, workspaceMode) => ({
    id, client, workspaceMode, label: id,
    listThreads: () => ({ threads: [
      { id: 'reply', title: '相同标题', workspace: 'ERP', resultAt },
      { id: 'other', title: '相同标题', workspace: 'ERP', resultAt: 19 },
      { id: 'live', running: true, activeHere: id === 'kimi-b' },
      { id: 'action', running: true, pending: id === 'kimi-a' ? 'approval' : undefined }
    ] })
  });
  const providers = [source('kimi-a', 'kimi', 'shared'), source('kimi', 'kimi', 'isolated'),
    source('kimi-b', 'kimi', 'shared'), source('kimi-c', 'kimi', 'isolated'), source('codex', 'codex', 'isolated')];
  for (const provider of providers.slice(1)) reads.decorate(provider.id, { threads: [] });
  now = 100;
  const activity = createConversationActivity({ machine: { id: 'desktop' }, sources: () => providers, reads });
  const first = await activity();
  assert.deepEqual(first.agents.map(agent => agent.threads.map(row => row.id)),
    [['action'], ['reply', 'other'], ['live'], ['reply', 'other', 'live', 'action'], ['reply', 'other', 'live', 'action']]);
  const events = [];
  const notify = createActivityNotifier({ post: alert => events.push(alert) });
  notify(first, {});
  assert.deepEqual(events.filter(event => event.event === 'approval').map(event => event.agent), ['kimi-a']);
  reads.mark('kimi-b', 'reply', resultAt);
  const next = await activity();
  assert.deepEqual(next.agents.flatMap(agent => agent.recent.map(row => row.id)), ['reply']);
  assert.deepEqual(next.agents.filter(agent => agent.threads.some(row => row.id === 'reply')).map(agent => agent.id),
    ['kimi-c', 'codex']);
  notify(next, {});
  assert.equal(events.at(-1).action, 'clear');
  assert.equal(events.at(-1).agent, 'kimi');
  resultAt++;
  assert.equal((await activity()).agents[1].threads.find(row => row.id === 'reply').status, 'unread');
});

test('Work 与 Codex 对同一条本地会话只报一次完成，已读同步，下一轮独立通知', async t => {
  let now = 10;
  const reads = createThreadReads(':memory:', () => now);
  t.after(() => reads.close());
  const native = { id: 'same', title: '本地标题', running: true, resultAt: 0 };
  const work = { id: 'same', title: '工作标题', running: true, work: true, resultAt: 0 };
  const sources = [
    { id: 'codex', listThreads: () => ({ threads: [native] }) },
    { id: 'chatgpt', listThreads: () => ({ threads: [work] }) }
  ];
  const activity = createConversationActivity({ machine: { id: 'pc' }, reads,
    sources: includeChatgpt => includeChatgpt ? sources : sources.slice(0, 1) });
  const notices = [];
  const notify = createActivityNotifier({ post: item => notices.push(item) });
  async function scan() {
    const data = await activity(true);
    notify(data, {});
    return data.agents.flatMap(a => [...a.threads, ...a.recent].map(r => [a.id, r.status, r.resultAt]));
  }
  assert.deepEqual(await scan(), [['codex', 'running', 0]]);
  native.pending = 'approval';
  assert.deepEqual(await scan(), [['codex', 'approval', 0]]);
  delete native.pending;
  now = 1000;
  Object.assign(native, { running: false, resultAt: 500 });
  Object.assign(work, { running: false, resultAt: 768 });
  assert.deepEqual(await scan(), [['codex', 'unread', 500]]);
  reads.mark('codex', native.id, 500);
  assert.deepEqual(await scan(), [['codex', 'complete', 500]]);
  assert.equal((await activity(false)).agents[0].recent[0].resultAt, 500);
  native.resultAt = 501;
  assert.deepEqual(await scan(), [['codex', 'unread', 501]]);
  work.resultAt = 769;
  assert.deepEqual(await scan(), [['codex', 'unread', 501]]);
  assert.deepEqual(notices.filter(item => item.action === 'show').map(item => [item.agent, item.event]),
    [['codex', 'approval'], ['codex', 'complete'], ['codex', 'complete']]);
});

test('Work 重开和后台完成沿用本地结果时间，迟到的回执不能读掉下一轮，Instant 不共享回执', async t => {
  const reads = createThreadReads(':memory:', () => 1000);
  t.after(() => reads.close());
  const native = { id: 'one', resultAt: 500, nativeUnread: true };
  const tracker = createReplyTracker(undefined, id => id === 'one' ? native.resultAt : undefined);
  const activity = createConversationActivity({ machine: { id: 'pc' }, reads, sources: () => [
    { id: 'codex', listThreads: () => ({ threads: [native] }) },
    { id: 'chatgpt', listThreads: () => ({ threads: tracker.visible(new Set(['one'])) }) }
  ] });
  const receipt = tracker.observe('one', false, '重新打开', true);
  assert.equal(receipt, 500);
  assert.equal(tracker.isWorkResult('one', receipt), true);
  assert.equal(tracker.isWorkResult('one', receipt + 1), false);
  assert.equal(tracker.isWorkResult('other', receipt), false);
  tracker.observe('window-only', true, '窗口会话', true);
  const inferred = tracker.observe('window-only', false);
  assert.ok(inferred > 0);
  assert.equal(tracker.isWorkResult('window-only', inferred), false);
  tracker.forget('window-only');
  reads.mark('codex', 'one', receipt);
  assert.deepEqual((await activity()).agents.map(a => [a.threads.length, a.recent.length]), [[0, 1], [0, 0]]);
  tracker.observe('one', true, undefined, true);
  native.resultAt = 501;
  assert.equal(tracker.isWorkResult('one', receipt), false);
  assert.equal(tracker.observe('one', false), 501);
  assert.equal(tracker.isWorkResult('one', receipt), false);
  assert.deepEqual((await activity()).agents.flatMap(a => a.threads.map(r => [a.id, r.status])), [['codex', 'unread']]);
  tracker.observe('instant', true, '即时', false);
  const at = tracker.observe('instant', false, '即时', false);
  assert.ok(at > 0);
  assert.equal(tracker.isWorkResult('instant', at), false);
  tracker.forget('one');
  assert.equal(tracker.isWorkResult('one', 501), false);
});

test('只合并明确的 Work 本地会话，Instant、独立账号、同名异号和仅 Work 可见的条目保持独立', async t => {
  const reads = createThreadReads(':memory:');
  t.after(() => reads.close());
  const row = (id, work) => ({ id, work, title: '同名', running: true });
  const activity = createConversationActivity({ machine: {}, reads, sources: () => [
    { id: 'codex', listThreads: () => ({ threads: [row('local'), row('instant')] }) },
    { id: 'isolated', client: 'codex', workspaceMode: 'isolated', listThreads: () => ({ threads: [row('local')] }) },
    { id: 'chatgpt', listThreads: () => ({ threads: [row('local', true), row('instant', false), row('other', true)] }) }
  ] });
  assert.deepEqual((await activity()).agents.map(a => a.threads.map(r => r.id)),
    [['local', 'instant'], ['local'], ['instant', 'other']]);
});

test('Codex 原生聚合与共享账号同时发现相同会话时回到聚合，独立工作区不受影响', async t => {
  const reads = createThreadReads(':memory:');
  t.after(() => reads.close());
  const provider = (id, workspaceMode) => ({ id, client: 'codex', workspaceMode,
    listThreads: () => ({ threads: [{ id: 'test', running: true }] }) });
  const activity = createConversationActivity({ machine: {}, reads, sources: () => [
    provider('codex'), provider('codex-a', 'shared'), provider('codex-pool', 'shared'), provider('codex-b', 'isolated')
  ] });
  assert.deepEqual((await activity()).agents.filter(agent => agent.threads.length).map(a => a.id), ['codex-pool', 'codex-b']);
});

test('首次打开保留客户端明确的未读结果，查看后不会因客户端状态滞后而重复出现', t => {
  const reads = createThreadReads(':memory:', () => 500);
  t.after(() => reads.close());
  const view = () => reads.decorate('codex', { threads: [{ id: 'one', resultAt: 300, nativeUnread: true }] });
  assert.equal(view().threads[0].unread, true);
  reads.mark('codex', 'one', 300);
  assert.equal(view().threads[0].unread, false);
});

test('系统通知按电脑、账号和会话去重，处理后撤下提醒，离线和重载不重复通知', () => {
  const messages = [], data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  const setup = () => createActivityNotifier({ storage, post: message => messages.push(message) });
  let observe = setup();
  function send(machine, agent, status, resultAt, at, unavailable = false) {
    const row = { id: 'same', status, resultAt, title: '保密标题', preview: '正文' };
    observe({ at, machine: { id: machine, name: machine }, agents: [{ id: agent, label: agent, unavailable,
      threads: status && status !== 'complete' ? [row] : [], recent: status === 'complete' ? [row] : [] }] },
    { relayHost: 'host-' + machine });
  }
  send('A', 'kimi', 'running', 0, 10);
  send('A', 'kimi-2', 'complete', 5, 10);
  assert.deepEqual(messages, []);
  send('A', 'kimi', 'approval', 0, 20);
  send('A', 'kimi-2', 'question', 0, 20);
  send('B', 'kimi', 'attention', 0, 20);
  send('A', 'kimi', null, 0, 30, true);
  observe = setup();
  send('A', 'kimi', 'approval', 0, 40);
  send('A', 'kimi-2', 'running', 0, 40);
  send('A', 'kimi-2', 'unread', 44, 50);
  send('A', 'kimi-2', 'complete', 44, 60);
  send('A', 'kimi-2', 'complete', 62, 65);
  send('A', 'kimi-2', 'complete', 62, 70);
  assert.deepEqual(messages.map(row => [row.relayHost, row.agent, row.event || row.action]), [
    ['host-A', 'kimi', 'approval'], ['host-A', 'kimi-2', 'question'], ['host-B', 'kimi', 'attention'],
    ['host-A', 'kimi-2', 'clear'], ['host-A', 'kimi-2', 'complete'], ['host-A', 'kimi-2', 'clear'],
    ['host-A', 'kimi-2', 'complete']
  ]);
  assert.equal([...data.values()].join('').includes('保密标题'), false);
  assert.equal(JSON.stringify(messages).includes('正文'), false);
});

test('保留无人查看的审批、提问和桌面确认，已处理的请求不再提示', () => {
  const request = { method: 'item/commandExecution/requestApproval', id: 'approve', params: { threadId: 'one' } };
  const state = { id: 'one', requests: [request], turns: [] };
  const first = codexPendingAction(state);
  assert.equal(first.pending, 'approval');
  assert.notEqual(first.requestKey, 'approve');
  assert.notEqual(first.requestKey, codexPendingAction({ ...state, requests: [{ ...request, id: 'next' }] }).requestKey);
  assert.equal(codexPendingAction(state, { decided: new Set(['approve']) }), undefined);
  state.requests = [{ method: 'item/tool/requestUserInput', id: 2,
    params: { threadId: 'one', questions: [{ id: 'ask', question: '继续？' }] } }];
  assert.equal(codexPendingAction(state).pending, 'question');
  assert.equal(codexPendingAction(null, { cdpView: { desktopPrompt: true } }).pending, 'attention');
  const tracker = createReplyTracker();
  assert.equal(tracker.observe('first', false), 0);
  tracker.observe('first', true);
  assert.deepEqual(tracker.visible(new Set(['other'])), []);
  const result = tracker.observe('first', false);
  assert.ok(result > 0);
  assert.equal(tracker.observe('first', false), result);
});

test('Kimi 只检查已经运行的 KAP，不启动客户端或切换会话', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-activity-kimi-'));
  const dir = join(home, 'sessions', 'test', 'working-session');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'wire.jsonl'), '{"type":"turn.prompt"}\n');
  const options = [];
  const provider = createKimiProvider({ home, acpClient: { close() {} }, kapClient: {
    async findSession(id, opts) {
      options.push(opts);
      return { session: { id, pending_interaction: 'question' }, prompts: {} };
    }, close() {}
  } });
  t.after(async () => { await provider.close(); await rm(home, { recursive: true, force: true }); });
  const { threads } = await provider.listThreads({ overview: true });
  assert.equal(threads[0].pending, 'question');
  assert.deepEqual(options, [{ start: false }]);
});

test('只有已确认在 KAP 运行的 Kimi 轮次允许自动重启，等待审批仍保持阻塞', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-activity-kap-'));
  const dir = join(home, 'sessions', 'test', 'active');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'wire.jsonl'), '{"type":"turn.prompt"}\n');
  const reads = createThreadReads(':memory:');
  let runtime;
  const provider = createKimiProvider({ home, acpClient: { close() {} }, kapClient: {
    findSession: async () => runtime, close() {}
  } });
  t.after(async () => { reads.close(); await provider.close(); await rm(home, { recursive: true, force: true }); });
  const activity = createConversationActivity({ machine: {}, sources: () => [provider], reads });
  const row = async () => (await activity()).agents[0].threads[0];
  assert.equal((await row()).restartSafe, undefined);
  runtime = { session: { activity: 'turn' }, prompts: { active: { status: 'running' } } };
  assert.equal((await row()).restartSafe, true);
  runtime.session.pending_interaction = 'approval';
  assert.equal((await row()).status, 'approval');
  assert.equal((await row()).restartSafe, undefined);
});

test('消息推送按权限合并扫描，只发送变化，断开最后一个订阅即停止', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  let count = 0, status = 'running', authorized = true;
  const feed = createActivityFeed(includeChatgpt => ({
    at: ++count, machine: { id: 'one' }, agents: [{ id: 'codex', status }, ...(includeChatgpt ? [{ id: 'chatgpt' }] : [])]
  }));
  t.after(() => feed.close());
  const records = [[], [], []];
  const stop = records.map((rows, index) => feed.subscribe(index !== 0, {
    allowed: () => index !== 1 || authorized,
    send: text => rows.push(JSON.parse(text)),
    close: () => rows.push('closed')
  }));
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(count, 2);
  assert.deepEqual(records.map(rows => rows[0].agents.length), [1, 2, 2]);
  t.mock.timers.tick(3000);
  await Promise.resolve();
  assert.equal(count, 4);
  assert.deepEqual(records.map(rows => rows.length), [1, 1, 1]);
  status = 'approval';
  authorized = false;
  feed.changed();
  feed.changed();
  t.mock.timers.tick(150);
  await Promise.resolve();
  assert.equal(count, 6);
  assert.equal(records[1].at(-1), 'closed');
  assert.equal(records[2].at(-1).agents[0].status, 'approval');
  for (const unsubscribe of stop) unsubscribe();
  feed.changed();
  t.mock.timers.tick(30000);
  await Promise.resolve();
  assert.equal(count, 6);
  assert.deepEqual(records.map(rows => rows.length), [2, 2, 2]);
});

test('局域网动态授权只允许指定来源和目标，配对变更后失效', async t => {
  let revision = 1, calls = 0;
  const read = async () => ({ calls: ++calls, agents: [{ id: 'codex', status: calls }] });
  const feed = createActivityFeed(read);
  t.after(() => feed.close());
  const access = createActivityAccess(read, () => revision, feed);
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const endpoint = { origin: 'http://127.0.0.1:' + server.address().port };
  server.on('upgrade', (req, socket, head) => access.upgrade(req, socket, head, endpoint));
  const viewer = 'http://127.0.0.1:9876';
  const { token } = access.grant(endpoint, viewer);
  async function check(origin, value) {
    const ws = new WebSocket(endpoint.origin.replace('http:', 'ws:'), { origin });
    ws.on('open', () => ws.send(value));
    return (await once(ws, 'close'))[0];
  }
  assert.equal(await check('https://untrusted.test', token), 4001);
  assert.equal(await check(viewer, access.grant({ origin: 'https://other.test' }, viewer).token), 4001);
  await check(viewer, token);
  const stream = new WebSocket(endpoint.origin.replace('http:', 'ws:') + '/api/activity/shared?stream=1', { origin: viewer });
  t.after(() => stream.terminate());
  stream.on('open', () => stream.send(token));
  const [first] = await once(stream, 'message');
  assert.equal(JSON.parse(first).calls, 2);
  revision++;
  feed.changed();
  assert.equal((await once(stream, 'close'))[0], 4001);
  assert.equal(await check(viewer, token), 4001);
  assert.equal(calls, 3);
});

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

async function startComputer(t, name, sharedAccounts = 0) {
  const dir = await mkdtemp(join(tmpdir(), 'morai-activity-host-'));
  const accounts = createAccountStore(dir);
  for (let i = 0; i < sharedAccounts; i++) accounts.create({ client: 'kimi', label: '共用' + i, workspaceMode: 'shared' });
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const origin = 'http://127.0.0.1:' + socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const home = join(dir, 'kimi');
  const session = join(home, 'sessions', 'test', 'working-session');
  await mkdir(session, { recursive: true });
  await writeFile(join(session, 'state.json'), JSON.stringify({ title: '整理文档', updatedAt: Date.now() }));
  const wire = join(session, 'wire.jsonl');
  await writeFile(wire, '{"type":"turn.prompt","turnId":1,"input":[{"type":"text","text":"整理"}]}\n');
  const child = spawn(process.execPath, ['server.mjs', '--host', '127.0.0.1', '--port', new URL(origin).port,
    '--machine-name', name, '--kimi-home', home, '--kimi-cli', join(dir, 'missing'), '--codex-home', join(dir, 'empty')],
  { cwd: new URL('../', import.meta.url), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, MORAI_DATA_DIR: dir, MORAI_ENABLED_ENGINES: 'kimi' } });
  const finished = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await finished;
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  for (let n = 0; n < 120 && child.exitCode == null; n++) {
    const ready = await fetch(origin + '/api/activity').catch(() => null);
    if (ready?.status === 401) {
      assert.equal((await fetch(origin + '/api/activity/events')).status, 401);
      assert.equal((await fetch(origin + '/api/activity/log')).status, 401);
      const { code } = JSON.parse(await readFile(join(dir, 'pairing.json')));
      return { origin, wire, code };
    }
    await pause(100);
  }
  assert.fail(errors || '电脑端未启动');
}

test('旧电脑重复返回共用会话时，手机只统计和通知一次，滚动时固定数量和筛选按钮', {
  skip: !chrome || !['win32', 'darwin'].includes(process.platform), timeout: 30000
}, async t => {
  const { origin, code } = await startComputer(t, '共用测试', 2);
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 760 }, hasTouch: true });
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => {
    window.alerts = [];
    window.moraiTaskNotifications = {
      postMessage(text) {
        const message = JSON.parse(text);
        if (message.action === 'permission') this.onmessage({ data: 'granted' });
        if (message.action === 'show') window.alerts.push(message);
      }
    };
  });
  await page.route('**/api/activity', async route => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const data = await response.json();
    delete data.events; // Older hosts only support the one-shot summary.
    for (const [i, agent] of data.agents.filter(agent => agent.id.startsWith('kimi')).entries()) {
      agent.threads = Array.from({ length: 24 }, (_, j) => ({
        id: 'thread-' + j, title: 'ERP 表单联动与输入记忆', workspace: 'ERP',
        status: j === 0 && i === 2 ? 'approval' : j < 2 ? 'running' : 'unread',
        resultAt: j < 2 ? 0 : j, updatedAt: 100 - j
      }));
    }
    await route.fulfill({ response, json: data });
  });
  await page.goto(origin + '/#pair=' + code);
  await page.click('#activity-trigger');
  const rows = page.locator('.activity-row');
  await rows.nth(23).waitFor();
  assert.equal(await rows.count(), 24);
  assert.equal(await page.locator('.activity-count').textContent(), '1');
  assert.equal(await page.locator('.activity-count').getAttribute('data-pending'), 'true');
  assert.deepEqual(await page.locator('.activity-filters b').allTextContents(), ['24', '1', '1', '22']);
  await page.click('#sheet button[data-tab=shares]');
  await page.locator('#sheet .share-manager').waitFor();
  await page.click('#sheet button[data-tab=messages]');
  await rows.nth(23).waitFor();
  assert.equal(await page.locator('#sheet .share-manager').count(), 0);
  assert.match(await rows.first().innerText(), /共用1/);
  await page.getByRole('button', { name: '开启系统通知' }).click();
  await page.waitForFunction(() => window.alerts.length >= 23);
  assert.equal(await page.evaluate(() => window.alerts.length), 23);
  for (const [width, height] of [[390, 760], [740, 360], [1280, 840]]) {
    await page.setViewportSize({ width, height });
    const layout = await page.locator('.activity-list').evaluate(list => {
      const sheet = list.closest('dialog');
      const filters = sheet.querySelector('.activity-filters');
      const boxes = () => [...filters.querySelectorAll('button')].map(b => b.getBoundingClientRect().top);
      list.scrollTop = 0;
      const before = boxes();
      list.scrollTop = list.scrollHeight;
      return { before, after: boxes(), scroll: list.scrollTop, outer: sheet.scrollTop,
        visible: list.clientHeight >= 52 && filters.getBoundingClientRect().bottom <= list.getBoundingClientRect().top };
    });
    assert.ok(layout.visible && layout.scroll > 0 && !layout.outer, JSON.stringify(layout));
    assert.deepEqual(layout.before, layout.after);
  }
  await page.locator('.activity-filters button').filter({ hasText: '已完成未读' }).click();
  assert.equal(await rows.count(), 22);
  assert.equal(await page.locator('.activity-list').evaluate(list => list.scrollTop), 0);
  await page.getByRole('button', { name: '刷新状态' }).click();
  await page.waitForSelector('.activity-filters .icon-button:enabled');
  assert.equal(await page.evaluate(() => window.alerts.length), 23);
});

test('两台直连电脑同名会话分别显示，授权后能从未读筛选跳到正确电脑和客户端', {
  skip: !chrome || !['win32', 'darwin'].includes(process.platform), timeout: 40000
}, async t => {
  const first = await startComputer(t, '家庭电脑');
  const second = await startComputer(t, '工作电脑', 2);
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, hasTouch: true });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const { origin, code } of [second, first]) {
    await page.goto(origin + '/#pair=' + code);
    await page.locator('#activity-trigger .activity-count').waitFor();
  }
  await page.evaluate(origin => localStorage.setItem('morai:machines', JSON.stringify([{ origin, name: '工作电脑' }])), second.origin);
  await page.reload();
  await page.click('#activity-trigger');
  const opened = page.waitForEvent('popup');
  await page.getByText('授权查看', { exact: true }).click();
  const popup = await opened;
  await popup.click('#allow', { timeout: 4000 });
  const rows = page.locator('.activity-row');
  await rows.nth(1).waitFor();
  const grant = await page.evaluate(origin => JSON.parse(localStorage.getItem('morai:activity-grant:' + origin)).token, second.origin);
  assert.equal((await fetch(second.origin + '/api/activity/log', { headers: { authorization: 'Bearer ' + grant } })).status, 401);
  assert.deepEqual(await page.evaluate(async () => {
    const response = await fetch('/api/activity/log');
    const invalid = await fetch('/api/activity/log?thread=invalid');
    return [response.status, response.headers.get('cache-control'), Array.isArray((await response.json()).events), invalid.status];
  }), [200, 'no-store', true, 400]);
  assert.equal(await rows.count(), 2);
  assert.equal(await page.locator('.activity-count').textContent(), '2');
  assert.equal(await page.locator('#sheet').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  const resultAt = Date.now();
  await Promise.all([first, second].map(({ wire }) =>
    appendFile(wire, JSON.stringify({ type: 'turn.ended', turnId: 1, timestamp: resultAt }) + '\n')));
  // Both the current computer (SSE) and the shared computer (WebSocket) update
  // without opening a thread or requesting a refresh. A separate reader then
  // acknowledges only the current computer, which must push the receipt too.
  await page.locator('[data-kind=unread]').nth(1).waitFor();
  assert.equal(await page.evaluate(async resultAt => (await fetch('/api/agents/kimi/threads/working-session/read', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resultAt })
  })).status, resultAt), 200);
  await page.locator('.activity-count').filter({ hasText: /^1$/ }).waitFor();
  await page.locator('.activity-filters button').filter({ hasText: '已完成未读' }).click();
  assert.equal(await rows.count(), 1);
  assert.match(await page.locator('.activity-host').innerText(), /工作电脑/);
  const acknowledged = page.waitForResponse(response => response.request().method() === 'POST' &&
    response.url() === second.origin + '/api/agents/kimi/threads/working-session/read', { timeout: 6000 });
  await rows.click();
  await page.waitForURL(url => url.origin === second.origin && url.searchParams.get('agent') === 'kimi' &&
    url.searchParams.get('thread') === 'working-session');
  await page.locator('#thread-name').getByText('整理文档').or(page.getByText('整理文档', { exact: true })).first().waitFor();
  assert.equal((await acknowledged).status(), 200);
  const aliases = await page.evaluate(async () => {
    const { agents } = await (await fetch('/api/activity')).json();
    return Promise.all(agents.filter(agent => agent.id.startsWith('kimi')).map(async agent => {
      const { threads } = await (await fetch('/api/agents/' + agent.id + '/threads')).json();
      return threads.find(thread => thread.id === 'working-session').unread;
    }));
  });
  assert.deepEqual(aliases, [false, false, false]);
  await page.getByRole('button', { name: '消息中心' }).click();
  await page.locator('.activity-recent summary').first().click();
  await page.locator('.activity-row[data-kind=complete]').waitFor();
  assert.equal(await page.locator('.activity-row[data-kind=complete]').count(), 1);
  assert.equal(await page.locator('.activity-count').isVisible(), false);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('morai:client-list:'))), false);
  assert.deepEqual(errors, []);
});
