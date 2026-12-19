import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { createAccountPool } from '../lib/providers/account-pool.mjs';
import { createContinuityProvider } from '../lib/providers/continuity.mjs';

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
