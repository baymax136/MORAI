import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { createAccountPool } from '../lib/providers/account-pool.mjs';
import { createContinuityProvider } from '../lib/providers/continuity.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';
import { parseKimiQuotaPayload } from '../lib/providers/kimi/quota.mjs';
import { accountImports } from '../lib/workspace-imports.mjs';
import { createConversationActivity } from '../lib/conversation-activity.mjs';
import { createThreadReads } from '../lib/thread-reads.mjs';

async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await wait(10);
  }
  assert.fail('未收到会话更新。');
}
async function setup(t, client, defaults = {}) {
  const moraiData = await mkdtemp(join(tmpdir(), 'morai-routed-'));
  const calls = [];
  let latest;
  const native = new Map();
  const applied = [];
  const accounts = ['A','B','C'].map(label => {
    const id = client + '-' + label;
    const account = { id, client, label, homeDir: join(moraiData, id), auth: { loggedIn: true } };
    const history = { turns: [], items: [] };
    let channel;
    native.set(id, {
      id, client, accountLabel: label,
      async getNewThreadSettings() {
        return { current: { model: 'account', effort: 'low' }, models: [{ id: 'pool-model', efforts: ['low', 'high'], speeds: [] }] };
      },
      async setSettings(key, settings) { assert.equal(key, id); applied.push([label, settings]); },
      async createThread({ cwd }) { assert.equal(cwd, moraiData); return { threadId: id }; },
      async activate() {},
      stream(key, stream) { channel = stream; },
      readHistoryPage: () => structuredClone(history),
      async send(key, { text }) {
        calls.push({ label, text });
        const turn = id + '-' + calls.length;
        history.turns.push({ id: turn, status: 'inProgress' });
        history.items.push({ kind: 'userMessage', id: turn + '-user', turnId: turn, text });
      },
      async interrupt() {},
      running(extra = {}) {
        channel.write('event: state\ndata: ' + JSON.stringify({ ...history, active: true, canSend: true, queueAction: 'steer', ...extra }) + '\n\n');
      },
      emit(error, extra = {}) {
        const turn = history.turns.at(-1);
        Object.assign(turn, { status: error ? 'failed' : 'completed', error });
        if (!error) history.items.push({ id: turn.id + '-reply', turnId: turn.id, kind: 'agentMessage', text: '完成' });
        channel.write('event: state\ndata: ' + JSON.stringify({ ...history, ...extra, active: false }) + '\n\n');
      }
    });
    return account;
  });
  for (const account of accounts) await mkdir(account.homeDir);
  const options = { client, moraiData, accounts: () => accounts };
  const pool = createAccountPool(options);
  pool.save({ enabled: true, memberIds: accounts.map(a => a.id), revision: '' });
  const provider = createContinuityProvider({ client, moraiData, pool, lookup: key => native.get(key),
    getClientDefaults: key => defaults[key] });
  const { threadId } = await provider.createThread({ cwd: moraiData, name: '示例' });
  const stream = Object.assign(new EventEmitter(), {
    writeHead() {}, write(data) { latest = JSON.parse(data.split('data: ')[1]); }, end() { this.emit('close'); }
  });
  provider.stream(threadId, stream);
  t.after(async () => { await provider.close(); await rm(moraiData, { recursive: true, force: true, maxRetries: 3 }); });
  return { provider, pool, calls, native, applied, threadId, latest: () => latest, send: text => provider.send(threadId, { text }),
    emit: (label, ...args) => native.get(client + '-' + label).emit(...args) };
}

test('Kimi 聚合交接跳过旧轮次遗留的工具状态，当前轮次的未完成操作仍然阻止续跑', async t => {
  for (const pending of ['old', 'current']) {
    const { provider, native, threadId, latest, send, calls } = await setup(t, 'kimi');
    const account = native.get('kimi-A');
    const home = provider.findThread(threadId).cwd;
    const dir = join(home, 'sessions', 'project', account.id);
    await mkdir(dir, { recursive: true });
    const tool = { type: 'context.append_loop_event', event: { type: 'tool.call', name: 'Bash',
      args: { command: 'check' }, toolCallId: 'one' } };
    const wire = [
      { type: 'turn.prompt', turnId: 1, input: '先做检查' },
      ...(pending === 'old' ? [tool] : []),
      { type: 'turn.ended', reason: 'completed' },
      { type: 'turn.prompt', turnId: 2, input: '继续当前任务' },
      ...(pending === 'current' ? [tool] : []),
      { type: 'turn.ended', reason: 'failed', error: { name: 'APIProviderQuotaExhaustedError',
        message: "You've reached your 5-hour usage limit." } }
    ];
    await writeFile(join(dir, 'wire.jsonl'), wire.map(row => JSON.stringify(row)).join('\n'));
    const kimi = createKimiProvider({ home, acpClient: { close() {} } });
    t.after(() => kimi.close());
    Object.assign(account, { withHistorySession: kimi.withHistorySession, readFullHistory: kimi.readFullHistory });
    await send('继续当前任务');
    const live = await kimi.readHistoryPage(account.id);
    assert.equal(live.items.find(item => item.kind === 'commandExecution').status, 'inProgress');
    account.running({ ...live, active: false });
    await until(() => calls.length > 1 || latest().error);
    if (pending === 'current') {
      assert.match(latest().error, /未完成的操作/);
      assert.equal(calls.length, 1);
    } else {
      assert.equal(latest().error, undefined);
      assert.equal(calls[1].label, 'B');
      assert.match(calls[1].text, /历史操作未记录结果/);
      assert.equal(calls[1].text.match(/继续当前任务/g)?.length, 1);
      assert.equal(live.items.find(item => item.kind === 'commandExecution').status, 'inProgress');
    }
  }
});

test('Kimi 备用账号提交前也明确耗尽时继续换号，限流或未确认的请求不重发', async t => {
  for (const error of [
    Object.assign(new Error("You've reached your weekly (7-day) usage limit."), { beforeSend: true }),
    Object.assign(new Error('Internal error'), { beforeSend: true, data: { details: { name: 'APIProviderQuotaExhaustedError' } } }),
    Object.assign(new Error('Too Many Requests'), { beforeSend: true, status: 429 }),
    Object.assign(new Error('Weekly usage limit reached'), { beforeSend: true, willRetry: true }),
    new Error('Weekly usage limit reached')
  ]) {
    const { native, send, calls, emit, latest } = await setup(t, 'kimi');
    const backup = native.get('kimi-B');
    backup.send = async () => { throw error; };
    await send('原始需求');
    emit('A', '本月额度已用完');
    await until(() => calls.length > 1 || latest().error);
    if (error.beforeSend && !error.willRetry && !error.status) {
      assert.equal(calls[1].label, 'C');
      assert.equal(calls[1].text.match(/原始需求/g)?.length, 1);
      emit('C');
      assert.equal(latest().active, false);
    } else {
      assert.equal(calls.length, 1);
      assert.equal(latest().error, error.message);
    }
  }
});

test('Kimi 区分显示为零和真实耗尽的窗口，无重置时间也暂时跳过耗尽的账号', async t => {
  const moraiData = await mkdtemp(join(tmpdir(), 'morai-kimi-windows-'));
  t.after(() => rm(moraiData, { recursive: true, force: true }));
  const accounts = ['a', 'b'].map(id => ({ id, homeDir: join(moraiData, id), client: 'kimi', auth: { loggedIn: true } }));
  let stale = true;
  const pool = createAccountPool({ client: 'kimi', moraiData, accounts: () => accounts, readQuota: id => ({
    ...parseKimiQuotaPayload({ usages: {
      limit_5h: { used_ratio: 0.999 }, limit_7d: { used_ratio: id === 'a' ? 1 : 0.95 }
    } }), stale
  }) });
  pool.save({ enabled: true, memberIds: ['a', 'b'], revision: '' });
  await pool.quota();
  assert.equal(pool.choose('test').id, 'a');
  stale = false;
  await pool.quota();
  assert.equal(pool.choose('test').id, 'b');
});

test('Kimi 聚合提交后没有启动迹象会超时，重试后不限制长任务或审批等待时间', async t => {
  const { provider, native, threadId, latest, calls } = await setup(t, 'kimi');
  const account = native.get('kimi-A');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const send = requestId => provider.send(threadId, { text: '按工种显示对应的工序和领料', delivery: 'queue', requestId });
  const first = send('first');
  await new Promise(setImmediate);
  account.running({ active: false, turns: [{ id: 'old', promptId: 'old', status: 'completed' }], items: [] });
  t.mock.timers.tick(45_000);
  await assert.rejects(first, { beforeSend: false, message: /发送超时/ });
  assert.equal(provider.busy(), false);
  assert.equal(latest().canSend, true);
  assert.equal(latest().active, false);
  assert.equal(calls.length, 1);
  const second = send('second');
  await new Promise(setImmediate);
  account.running({ approvals: [{ id: 'pending' }] });
  await second;
  t.mock.timers.tick(600_000);
  assert.equal(latest().active, true);
  assert.equal(latest().canSend, true);
  assert.equal(calls.length, 2);
  account.emit();
  assert.equal(provider.busy(), false);
});

test('Kimi 聚合建会话超时允许重试，旧建会话结果不能覆盖新绑定或补发消息', async t => {
  const { provider, native, threadId, send, calls } = await setup(t, 'kimi');
  const account = native.get('kimi-A');
  const pending = Promise.withResolvers();
  const create = account.createThread;
  account.createThread = () => pending.promise;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = send('未送达');
  t.mock.timers.tick(45_000);
  await assert.rejects(first, { beforeSend: true });
  assert.equal(provider.restartBlocker(), '');
  account.createThread = create;
  await send('重试');
  pending.resolve({ threadId: 'late' });
  await new Promise(setImmediate);
  assert.deepEqual(calls, [{ label: 'A', text: '重试' }]);
  assert.equal(provider.findThread(threadId).nativeId, 'kimi-A');
  account.emit();
});

test('Kimi 聚合引导超时不停止原任务，迟到的 KAP 查找结果不再触发请求', async t => {
  const { provider, native, threadId, send, latest } = await setup(t, 'kimi');
  const account = native.get('kimi-A');
  await send('原任务');
  account.running();
  const pending = Promise.withResolvers();
  const requests = [];
  const kimi = createKimiProvider({ home: provider.findThread(threadId).cwd, acpClient: { close() {} },
    kapClient: { available: () => true, close() {}, findSession: () => pending.promise } });
  t.after(() => kimi.close());
  account.send = kimi.send;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = provider.send(threadId, { text: '引导', delivery: 'immediate', requestId: 'followup' });
  await new Promise(setImmediate);
  t.mock.timers.tick(45_000);
  await assert.rejects(first, /发送超时/);
  pending.resolve({ server: { request(path) { requests.push(path); } }, prompts: { active: { status: 'running' } } });
  await new Promise(setImmediate);
  assert.deepEqual(requests, []);
  assert.equal(latest().active, true);
  assert.equal(latest().canSend, true);
  account.emit();
  assert.equal(provider.busy(), false);
});

test('Kimi 聚合把引导和排队交给原生会话，原任务结束后正常解除运行状态', async t => {
  const { provider, native, threadId, latest, send, emit, calls } = await setup(t, 'kimi');
  await send('原任务');
  const account = native.get('kimi-A');
  account.running();
  const requests = [];
  const prompts = { active: { prompt_id: 'first', status: 'running' }, queued: [] };
  const server = { async request(path, body) {
    requests.push([path, body]);
    if (path.endsWith('/prompts')) prompts.queued.push({ ...body, status: 'queued' });
    if (path.endsWith(':abort')) { prompts.queued.length = 0; return { aborted: true }; }
  } };
  const kimi = createKimiProvider({ home: provider.findThread(threadId).cwd, acpClient: { close() {} },
    kapClient: { available: () => true, close() {}, findSession: async () => ({ prompts, server, session: {} }) } });
  t.after(() => kimi.close());
  Object.assign(account, { send: kimi.send, promote: kimi.promote, cancelQueued: kimi.cancelQueued });
  const steer = { text: '只处理前两项', delivery: 'immediate', requestId: 'second' };
  assert.deepEqual(await provider.send(threadId, steer), { delivery: 'steered' });
  assert.equal(latest().active, true);
  assert.equal(latest().queueAction, 'steer');
  assert.equal(requests[0][1].prompt_id, 'second');
  assert.equal(requests[0][1].content[0].text, steer.text);
  await provider.send(threadId, { text: '再复核', delivery: 'queue', requestId: 'third' });
  assert.equal((await provider.cancelQueued(threadId, { itemId: 'third' })).text, '再复核');
  assert.deepEqual(requests.map(([path]) => path), ['steer', 'prompts', 'prompts/third:abort'].map(p => '/api/v1/sessions/kimi-A/' + p));
  assert.equal(calls.length, 1);
  emit('A');
  assert.equal(latest().active, false);
  assert.equal(provider.busy(), false);
});

test('Kimi 引导失败保留原任务和账号，审批或并发发送时避免重复提交', async t => {
  const { provider, native, threadId, latest, send, emit } = await setup(t, 'kimi');
  await send('原任务');
  const account = native.get('kimi-A');
  const steer = () => provider.send(threadId, { delivery: 'immediate', text: '追加' });
  account.running({ approvals: [{ id: 'approval' }] });
  await assert.rejects(steer(), /等待当前任务/);
  account.running();
  const pending = Promise.withResolvers();
  account.send = () => pending.promise;
  const first = steer();
  await assert.rejects(steer(), /等待当前任务/);
  pending.reject(Object.assign(new Error('额度已用完'), { beforeSend: true }));
  await assert.rejects(first, /额度/);
  assert.equal(latest().active, true);
  assert.equal(provider.findThread(threadId).accountId, 'kimi-A');
  emit('A');
  assert.equal(provider.busy(), false);
});

for (const client of ['kimi', 'antigravity']) {
  test(client + ' 首次发送前可以读写聚合设置，新会话单独继承，绑定和额度切换都应用会话覆盖值', async t => {
    const defaults = {
      [client]: { model: 'account', effort: 'low', permissionMode: 'default' },
      [client + '-pool']: { model: 'pool-model', permissionMode: 'auto' }
    };
    const { provider, threadId, calls, applied, latest, emit, send } = await setup(t, client, defaults);
    const cwd = provider.findThread(threadId).cwd;
    assert.equal(latest().model, 'pool-model');
    assert.equal(latest().currentPermission, 'auto');
    const catalog = await provider.getSettings(threadId);
    assert.equal(catalog.current.model, 'pool-model');
    assert.equal(catalog.models[0].id, 'pool-model');
    assert.equal((await provider.getSettings(threadId, true)).desktopPermissions.current, 'auto');
    await provider.setSettings(threadId, { effort: 'high' });
    await provider.setSettings(threadId, { permissionMode: 'default', confirmFullAccess: false });
    await assert.rejects(provider.setSettings(threadId, { permissionMode: 'invalid' }), /权限/);
    assert.equal(latest().effort, 'high');
    assert.equal(latest().currentPermission, 'default');
    assert.equal(provider.findThread(threadId).nativeId, undefined);
    assert.equal(provider.findThread(threadId).accountId, undefined);
    assert.deepEqual([calls, applied], [[], []]);
    defaults[client + '-pool'].model = 'next';
    const next = await provider.createThread({ cwd });
    assert.equal((await provider.getSettings(next.threadId)).current.model, 'next');
    assert.equal((await provider.getSettings(threadId)).current.model, 'pool-model');
    await send('任务');
    assert.deepEqual(applied, [['A', { permissionMode: 'default' }], ['A', { model: 'pool-model', effort: 'high' }]]);
    emit('A');
    await provider.setSettings(threadId, { permissionMode: 'auto' });
    assert.deepEqual(applied.at(-1), ['A', { permissionMode: 'auto' }]);
    await send('继续');
    emit('A', 'usage_limit_reached');
    await until(() => calls.length === 3);
    assert.deepEqual(applied.slice(-2), [['B', { permissionMode: 'auto' }], ['B', { model: 'pool-model', effort: 'high' }]]);
    assert.equal(defaults[client].model, 'account');
    emit('B');
  });

  test(client + ' 已移出聚合的原账号不会收到设置写入，重启后新成员接手', async t => {
    const { provider, threadId, pool, native, applied, emit, send } = await setup(t, client);
    await send('任务');
    emit('A');
    const moraiData = provider.findThread(threadId).cwd;
    pool.save({ enabled: true, memberIds: [client + '-B', client + '-C'], revision: pool.view().revision });
    await provider.setSettings(threadId, { model: 'pool-model', effort: 'high' });
    assert.equal((await provider.getSettings(threadId)).current.effort, 'high');
    assert.deepEqual(applied, []);
    await provider.close();
    const reopened = createContinuityProvider({ client, moraiData, pool, lookup: id => native.get(id) });
    t.after(() => reopened.close());
    await reopened.send(threadId, { text: '继续' });
    assert.deepEqual(applied, [['B', { model: 'pool-model', effort: 'high' }]]);
    emit('B');
  });

  test(client + ' 聚合按真实绑定合并成员动态，保留独立同名任务和待处理请求，重启后沿用聚合入口', async t => {
    const { provider, pool, threadId, send } = await setup(t, client);
    let now = 100;
    const reads = createThreadReads(':memory:', () => now);
    t.after(() => reads.close());
    const nativeId = client + '-A';
    const activity = { running: true };
    const member = (id, shared) => ({ id, client, workspaceMode: shared ? 'shared' : 'isolated',
      listThreads: () => ({ threads: [{ id: nativeId, title: '示例', ...activity }] }) });
    let current = provider;
    const scan = createConversationActivity({ machine: {}, reads, sources: () => [
      member(client, true), member(nativeId, true), member(client + '-C', false), current
    ] });
    await send('测试');
    const statuses = async () => (await scan()).agents.map(a => a.threads.map(r => [r.id, r.status]));
    assert.deepEqual(await statuses(), [[], [], [[nativeId, 'running']], [[threadId, 'running']]]);
    activity.pending = 'approval';
    activity.requestKey = 'request';
    assert.equal((await scan()).agents.at(-1).threads[0].requestKey, 'request');
    await provider.close();
    current = createContinuityProvider({ client, moraiData: provider.findThread(threadId).cwd,
      pool, lookup: assert.fail });
    t.after(() => current.close());
    delete activity.pending;
    assert.deepEqual(await statuses(), [[], [], [[nativeId, 'running']], [[threadId, 'running']]]);
    activity.running = false;
    activity.resultAt = ++now;
    assert.deepEqual((await statuses()).at(-1), [[threadId, 'unread']]);
    reads.mark(current.id, threadId, now);
    const result = await scan();
    assert.equal(result.agents.at(-1).recent[0].id, threadId);
    assert.ok(!JSON.stringify(result).includes('nativeId'));
    assert.equal(result.agents[0].threads.length, 0);
    assert.equal(result.agents[1].threads.length, 0);
  });

  test(client + ' 直接导入聚合只保存历史，首次发送由成员接手并可按额度切换', async t => {
    const { provider, calls, threadId, emit } = await setup(t, client);
    const cwd = provider.findThread(threadId).cwd;
    const [id] = provider.importConversations([{ title: '历史', cwd, history: {
      turns: [{ id: 't', status: 'completed' }],
      items: [{ id: 'u', turnId: 't', kind: 'userMessage', text: '原始问题' }]
    } }]);
    assert.equal((await provider.readHistoryPage(id)).items[0].text, '原始问题');
    assert.equal(calls.length, 0);
    assert.equal(provider.findThread(id).accountId, undefined);
    await provider.send(id, { text: '接着处理' });
    assert.equal(calls[0].label, 'A');
    assert.match(calls[0].text, /原始问题/);
    assert.match(calls[0].text, /接着处理/);
    emit('A', '当前账号额度已用完，请等额度恢复后重试，或切换账号。');
    await until(() => calls.length === 2);
    assert.equal(calls[1].label, 'B');
    assert.equal(provider.findThread(id).accountId, client + '-B');
    assert.match(calls[1].text, /原始问题/);
    emit('B');
  });

  test(client + ' 多账号沿用同一 MORAI 会话，衔接历史并依次停止', async t => {
    const { calls, latest, send, emit, threadId, pool } = await setup(t, client);
    await send('先做检查');
    emit('A');
    await send('再继续任务');
    emit('A', '当前账号额度已用完，请等额度恢复后重试，或切换账号。');
    await until(() => calls.length === 3 || latest().error);
    assert.equal(latest().error, undefined);
    assert.equal(calls[2].label, 'B');
    assert.match(calls[2].text, /先做检查.*完成.*再继续任务/);
    assert.equal(latest().threadId, threadId);
    emit('B', 'usage_limit_reached');
    await until(() => calls.length === 4);
    assert.deepEqual(calls.map(c => c.label), ['A', 'A', 'B', 'C']);
    assert.equal(calls[3].text.match(/再继续任务/g)?.length, 1);
    emit('C', '配额耗尽');
    await until(() => !latest().active);
    assert.equal(pool.view().members.some(m => m.available), false);
    assert.match(latest().error, /暂无可用/);
    assert.equal(calls.length, 4);
  });

  test(client + ' 暂时限流、等待审批和用户中止均不切换', async t => {
    for (const state of ['rate', 'approval', 'stop']) {
      const { calls, provider, threadId, send, emit } = await setup(t, client);
      await send('原指令');
      if (state === 'stop') await provider.interrupt(threadId);
      emit('A', state === 'rate' ? '请求过于频繁，请稍后重试。' : '额度用完',
        state === 'approval' ? { approvals: [{ id: 'pending' }] } : {});
      await wait(15);
      assert.equal(calls.length, 1);
    }
  });
}

test('Codex 聚合使用独立导入记录，在原项目启动原生聚合会话且不重复显示续聊条目', async t => {
  const root = await mkdtemp(join(tmpdir(), 'morai-import-view-'));
  const calls = [];
  const agent = {
    id: 'codex-pool', label: 'Codex · 聚合', client: 'codex',
    async getNewThreadSettings() { return { models: [{ id: 'test' }], approvalPolicies: ['on-request'] }; },
    async createThread({ cwd, name }, { poolSettings }) { calls.push({ cwd, name, poolSettings }); return { threadId: 'native' }; },
    stream() {}, async send(key, body) { calls.push({ key, body }); },
    async listThreads() {
      return { threads: calls.length ? [{ id: 'native', workspaceId: 'project:1' }] : [],
        workspaces: [{ id: 'project:1', name: '现有项目', path: root }] };
    },
    findThread: () => undefined, readFullHistory: () => assert.fail('不应调用原生空历史')
  };
  const store = createContinuityProvider({ client: 'codex', storageName: 'codex-pool-imports',
    moraiData: root, lookup: id => id === agent.id ? agent : null });
  t.after(async () => { await store.close(); await rm(root, { recursive: true, force: true, maxRetries: 3 }); });
  const [key] = store.importConversations([{ title: '已导入', cwd: root, history: {
    turns: [{ id: 't', status: 'completed' }], items: [{ id: 'q', turnId: 't', kind: 'userMessage', text: '原会话' }]
  } }], agent.id);
  const view = accountImports(agent, store);
  assert.equal(accountImports({ ...agent, id: 'codex' }, store).route(key), null);
  const source = view.source();
  assert.equal((await source.readFullHistory(key)).items[0].text, '原会话');
  const index = await source.listThreads();
  assert.equal(index.workspaces.length, 1);
  assert.equal(index.threads[0].workspaceId, 'project:1');
  await view.route(key).setSettings(key, { model: 'test', effort: 'low', serviceTier: 'priority' });
  await view.route(key).setSettings(key, { approvalPolicy: 'on-request', permissions: ':workspace' });
  assert.equal((await view.route(key).getSettings(key, true)).current.permissionProfile, ':workspace');
  assert.equal(calls.length, 0);
  await view.route(key).send(key, { text: '下一步' });
  assert.deepEqual(calls[0], { cwd: root, name: '已导入', poolSettings: {
    model: 'test', effort: 'low', serviceTier: 'priority', approvalPolicy: 'on-request', permissions: ':workspace'
  } });
  assert.equal(calls[1].key, 'native');
  assert.match(calls[1].body.text, /原会话/);
  const updated = await source.listThreads();
  assert.deepEqual(updated.threads.map(t => t.id), [key]);
  assert.equal(updated.workspaces[0].count, 1);
});
