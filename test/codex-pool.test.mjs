import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createCodexPool, poolQuotaError, showPoolHandoffs } from '../lib/providers/codex/pool.mjs';
import { createManagedThreads } from '../lib/managed-threads.mjs';

const quota = { codexErrorInfo: 'usageLimitExceeded', message: 'usage limit reached' };
const ids = ['codex', 'codex-b', 'codex-c'];

function fixture(t, options = {}) {
  const moraiData = mkdtempSync(join(tmpdir(), 'morai-codex-pool-'));
  t.after(() => rmSync(moraiData, { recursive: true, force: true, maxRetries: 5 }));
  const accounts = ids.map(id => {
    const homeDir = join(moraiData, id);
    mkdirSync(homeDir);
    writeFileSync(join(homeDir, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'never-export-' + id }));
    return { client: 'codex', id, label: id, homeDir };
  });
  const setup = { moraiData, accounts: () => accounts, ...options };
  const pool = createCodexPool(setup);
  const save = (memberIds = ids, enabled = true) => pool.save({ enabled, memberIds, revision: pool.view().revision });
  return { pool, setup, save, accounts };
}

test('保存顺序会清除 Codex 会话的切换偏好，下一次选账号时跳过额度耗尽的成员', t => {
  const { pool, save, accounts } = fixture(t);
  save();
  pool.prefer('thread', accounts[1].id);
  assert.equal(pool.route('thread').info().id, accounts[1].id);
  save(ids.toReversed());
  assert.equal(pool.route('thread').info().id, accounts[2].id);
  assert.ok(pool.needsReconnect('thread', accounts[1].id));
  pool.exhaust(accounts[2], { resets_in_seconds: 600 });
  save([accounts[2].id, accounts[0].id, accounts[1].id]);
  assert.equal(pool.route('thread').info().id, accounts[0].id);
  assert.equal(pool.route('new').info().id, accounts[0].id);
});

test('聚合默认关闭，只能按明确顺序添加已登录的 Codex 账号，配置不含凭证和目录', t => {
  const { pool, setup, save, accounts } = fixture(t);
  assert.equal(pool.enabled(), false);
  for (const bad of [null, [], ['codex'], ['codex', 'codex'], ['codex', 'kimi'], ['codex', 'codex-pool']]) {
    assert.throws(() => save(bad), { status: 400 });
  }
  save(ids.toReversed());
  assert.equal(pool.route('abc').info().id, 'codex-c');
  assert.throws(() => pool.save({ enabled: false, memberIds: [], revision: '' }), { status: 409 });
  assert.deepEqual(createCodexPool(setup).view(), pool.view());
  assert.doesNotMatch(readFileSync(join(setup.moraiData, 'codex-pool.json'), 'utf8'), /never-export|homeDir|auth\.json/);
  assert.doesNotMatch(JSON.stringify(pool.view()), /never-export|homeDir/);
  rmSync(join(accounts[2].homeDir, 'auth.json'));
  assert.equal(pool.route('new').info().id, 'codex-b');
  assert.throws(() => save(), { status: 400 });
  save([], false);
  assert.equal(createCodexPool(setup).enabled(), false);
});

test('聚合保留各账号额度窗口，短暂读取失败时标注缓存并能重新刷新', async t => {
  const windows = [{ id: '5h', percent: 72 }, { id: 'weekly', percent: 58 }];
  let failed = false;
  const { pool, save } = fixture(t, { readQuota: async id => {
    if (id !== 'codex') return { percent: 85 };
    if (failed) throw Error('offline');
    return { percent: 58, windows, privateData: 'never-export' };
  } });
  save();
  const first = await pool.quota();
  assert.deepEqual(first.pool[0].windows, windows);
  assert.doesNotMatch(JSON.stringify(first), /never-export/);
  failed = true;
  const cached = await pool.quota();
  assert.equal(cached.pool[0].stale, true);
  assert.equal(cached.pool[0].percent, 58);
  assert.equal(cached.pool[1].percent, 85);
  failed = false;
  assert.ok(!(await pool.quota({ force: true })).pool[0].stale);
});

test('真实耗尽会隔离账号并按重置时间恢复，临时 429、服务错误和重试通知不触发', async t => {
  let clock = 100000;
  const { pool, setup, save } = fixture(t, { now: () => clock, readQuota: async id => id === 'codex'
    ? { percent: 0, usedPercent: 100, resetsAt: 110 } : { percent: 0, usedPercent: 99.6, resetsAt: 125 } });
  save();
  for (const error of [{ status: 429 }, { message: 'quota exceeded' }, { code: 'rate_limit_exceeded' },
    { code: 'server_error' }, { ...quota, willRetry: true }, { code: 'subscription_sharing_usage_limit_exceeded' }]) {
    assert.equal(poolQuotaError(error), false);
  }
  assert.equal(poolQuotaError({ code: 'insufficient_quota' }), true);
  assert.equal(poolQuotaError({ codexErrorInfo: { usageLimitExceeded: {} } }), true);
  assert.equal((await pool.quota()).available, 2);
  const route = pool.route('one');
  assert.equal(route.info().id, 'codex-b');
  route.fail({ ...quota, resets_at: 130 });
  assert.equal(createCodexPool(setup).route('two').info().id, 'codex-c');
  clock = 111000;
  assert.equal(pool.route('two').info().id, 'codex');
  assert.equal(pool.view().members[1].available, false);
  clock = 131000;
  assert.equal(pool.view().members[1].available, true);
});

async function managedFixture(t, { onResume, onRead, onBegin, count = 3 } = {}) {
  const connections = [];
  const starts = [];
  const turns = [];
  let problem;
  const threadId = 'pool-thread';
  const { pool, save, accounts } = fixture(t, {
    connect: async (_, home, work, notify, stateHome) => {
      assert.equal(stateHome, pool.home);
      const member = accounts.find(a => a.homeDir === home)?.id;
      const emit = (method, params, id) => notify({ id, method, params: { threadId, ...params } });
      const connection = { member, emit, closed: false };
      if (connections.length) assert.ok(connections.at(-1).closed);
      connections.push(connection);
      async function request(method, params) {
        if (method === 'thread/resume') {
          await onResume?.(member, file);
          return { thread: { id: threadId, cwd: pool.home, path: file, modelProvider: 'openai' },
            approvalPolicy: 'on-request', sandbox: { type: 'readOnly' }, model: 'mock-model' };
        }
        if (method === 'thread/turns/list') {
          const data = structuredClone(turns).reverse();
          await onRead?.(member, data);
          return { data };
        }
        if (method === 'turn/start') {
          const turn = { id: 'turn' + starts.length, status: 'inProgress', rootTurnId: params.rootTurnId,
            items: params.input.length ? [{ type: 'userMessage', content: params.input }] : [] };
          turns.push(turn);
          starts.push({ member, ...params });
          emit('turn/started', { turn });
          await onBegin?.(member, turn);
          return { turn };
        }
        if (method === 'turn/interrupt') return {};
        if (method === 'thread/goal/get' || method === 'thread/unsubscribe') return {};
        throw new Error(method);
      }
      try { return await work(request, async () => {}, new Promise(() => {})); }
      finally { connection.closed = true; }
    }
  });
  save(ids.slice(0, count));
  mkdirSync(join(pool.home, 'sessions'), { recursive: true });
  const file = join(pool.home, 'sessions', 'mock.jsonl');
  writeFileSync(file, 'mock');
  const manager = createManagedThreads(pool.control, (_id, _state, error) => { if (error) problem = error; }, () => false,
    false, undefined, pool);
  t.after(() => manager.close());
  await manager.resume(threadId);
  await manager.send(threadId, '只执行一次', [], []);
  const emit = (...args) => connections.at(-1).emit(...args);
  function fail(error = quota) {
    const turn = turns.at(-1);
    Object.assign(turn, { status: 'failed', error });
    emit('error', { turnId: turn.id, error, willRetry: false });
    emit('turn/completed', { turn });
  }
  return { manager, pool, emit, starts, fail, turns, threadId, connections, problem: () => problem };
}

async function until(ok) {
  for (let i = 0; i < 150; i++) {
    if (ok()) return;
    await delay(10);
  }
  assert.fail('没有在预期时间内完成切换');
}

test('Codex 回复结束后调整聚合顺序，原会话从新账号恢复历史并只提交下一条', async t => {
  const { manager, pool, threadId, turns, emit, starts } = await managedFixture(t);
  const turn = turns[0];
  turn.items.push({ type: 'agentMessage', id: 'answer', text: '上一轮已完成' });
  turn.status = 'completed';
  emit('turn/completed', { turn });
  await until(() => !manager.state(threadId)?.managedTurnId);
  pool.save({ enabled: true, memberIds: ids.toReversed(), revision: pool.view().revision });
  assert.equal(starts.length, 1);
  assert.ok(pool.needsReconnect(threadId, manager.state(threadId)?.pool?.id));
  await manager.release(threadId);
  await manager.resume(threadId);
  assert.equal(manager.state(threadId).turns[0].items.at(-1).text, '上一轮已完成');
  await manager.send(threadId, '从这里继续', [], []);
  assert.deepEqual(starts.map(row => row.member), [ids[0], ids[2]]);
  assert.equal(starts[1].threadId, threadId);
  assert.equal(starts[1].input[0].text, '从这里继续');
});

test('已完成工具结果保留，原会话只提交一次用户指令，耗尽到最后一人后不循环', async t => {
  const { manager, starts, fail, turns, threadId, pool } = await managedFixture(t);
  turns[0].items.push({ type: 'commandExecution', id: 'done', status: 'completed', aggregatedOutput: 'ok' });
  fail();
  assert.equal(manager.state(threadId).pool.switching, true);
  await until(() => starts.length === 2);
  assert.equal(manager.state(threadId).turns[0].items[1].aggregatedOutput, 'ok');
  fail();
  await until(() => starts.length === 3);
  fail();
  await delay(20);
  assert.deepEqual(starts.map(x => x.member), ids);
  assert.deepEqual(starts.slice(1).map(x => x.parentTurnId), ['turn0', 'turn1']);
  for (const call of starts.slice(1)) {
    assert.equal(call.rootTurnId, 'turn0');
    assert.equal(call.threadId, threadId);
    assert.deepEqual(call.input, []);
    assert.equal(call.model, 'mock-model');
    assert.equal(call.approvalPolicy, 'on-request');
    assert.deepEqual(call.sandboxPolicy, { type: 'readOnly' });
  }
  assert.equal(manager.state(threadId).managedTurnId, null);
  assert.equal(manager.state(threadId).pool.paused, true);
  assert.equal(pool.view().members.some(m => m.available), false);
  await assert.rejects(manager.send(threadId, '新请求', [], []), /暂无可用额度/);
});

test('错误仍在重试或限流、等待审批、用户主动停止时不自动换号', async t => {
  for (const condition of ['rateLimit', 'pending', 'cancel']) {
    const { manager, emit, starts, fail, threadId } = await managedFixture(t);
    emit('error', { turnId: 'turn0', error: quota, willRetry: true });
    if (condition === 'pending') emit('item/commandExecution/requestApproval', { turnId: 'turn0' }, 41);
    if (condition === 'cancel') await manager.interrupt(threadId, 'turn0');
    fail(condition === 'rateLimit' ? { code: 'rate_limit_exceeded' } : quota);
    await delay(20);
    assert.equal(starts.length, 1, condition);
  }
});

test('历史被截断、原文件被改写或执行状态不明时停止，不向备号重放', async t => {
  for (const blocked of ['missing', 'running', 'rewrite', 'unrecorded', 'changed']) {
    const { turns, fail, problem, starts } = await managedFixture(t, {
      onResume(member, file) {
        if (member === 'codex-b' && blocked === 'rewrite') writeFileSync(file, 'edit');
      },
      onRead(member, data) {
        if (member !== 'codex-b') return;
        if (blocked === 'missing') data.length = 0;
        if (blocked === 'changed') data[0].status = 'completed';
      }
    });
    if (blocked === 'running') turns[0].items.push({ type: 'fileChange', status: 'inProgress' });
    if (blocked === 'unrecorded') turns[0].items.length = 0;
    fail();
    await until(() => problem());
    assert.match(problem().error.message, /保留原会话/);
    assert.equal(starts.length, 1);
  }
});

test('额度通知早于对话落盘时等待最终记录，已交接的轮次只显示一次切换提示', async t => {
  let reads = 0;
  const { fail, starts, turns } = await managedFixture(t, {
    onRead(member, data) {
      if (member === 'codex' && data.length && ++reads === 1) data[0].status = 'inProgress';
    }
  });
  fail();
  await until(() => starts.length === 2);
  assert.ok(reads >= 2);
  const view = { turns: structuredClone(turns), items: [{ turnId: 'turn0', kind: 'userMessage' }] };
  showPoolHandoffs(view, turns);
  showPoolHandoffs(view, turns);
  assert.equal(view.turns[0].status, 'continued');
  assert.equal(view.items.filter(item => item.kind === 'event').length, 1);
  assert.equal(turns[0].status, 'failed');
  const retry = { turns: structuredClone(turns), items: [] };
  retry.turns[1].rootTurnId = 'other';
  showPoolHandoffs(retry, retry.turns);
  assert.equal(retry.turns[0].status, 'failed');
  assert.equal(retry.items.length, 0);
});

test('切换过程中仍然可以停止任务，延迟完成的恢复不能继续发起下一轮', async t => {
  const hold = Promise.withResolvers();
  const { manager, fail, threadId, starts, connections } = await managedFixture(t, {
    onResume(member) { if (member === 'codex-b') return hold.promise; }
  });
  fail();
  await until(() => connections.length === 2);
  const stopping = manager.interrupt(threadId, 'turn0');
  hold.resolve();
  await stopping;
  assert.equal(starts.length, 1);
  assert.equal(manager.state(threadId), undefined);
});
