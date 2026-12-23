import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { createAccountPool } from '../lib/providers/account-pool.mjs';
import { createContinuityProvider } from '../lib/providers/continuity.mjs';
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
async function setup(t, client) {
  const moraiData = await mkdtemp(join(tmpdir(), 'morai-routed-'));
  const calls = [];
  let latest;
  const native = new Map();
  const accounts = ['A','B','C'].map(label => {
    const id = client + '-' + label;
    const account = { id, client, label, homeDir: join(moraiData, id), auth: { loggedIn: true } };
    const history = { turns: [], items: [] };
    let channel;
    native.set(id, {
      id, client, accountLabel: label,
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
  const provider = createContinuityProvider({ client, moraiData, pool, lookup: key => native.get(key) });
  const { threadId } = await provider.createThread({ cwd: moraiData, name: '示例' });
  const stream = Object.assign(new EventEmitter(), {
    writeHead() {}, write(data) { latest = JSON.parse(data.split('data: ')[1]); }, end() { this.emit('close'); }
  });
  provider.stream(threadId, stream);
  t.after(async () => { await provider.close(); await rm(moraiData, { recursive: true, force: true, maxRetries: 3 }); });
  return { provider, pool, calls, threadId, latest: () => latest, send: text => provider.send(threadId, { text }),
    emit: (label, ...args) => native.get(client + '-' + label).emit(...args) };
}

for (const client of ['kimi', 'antigravity']) {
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
    async createThread({ cwd, name }) { calls.push({ cwd, name }); return { threadId: 'native' }; },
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
  assert.equal(calls.length, 0);
  await view.route(key).send(key, { text: '下一步' });
  assert.deepEqual(calls[0], { cwd: root, name: '已导入' });
  assert.equal(calls[1].key, 'native');
  assert.match(calls[1].body.text, /原会话/);
  const updated = await source.listThreads();
  assert.deepEqual(updated.threads.map(t => t.id), [key]);
  assert.equal(updated.workspaces[0].count, 1);
});
