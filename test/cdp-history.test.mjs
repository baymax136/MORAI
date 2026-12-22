import assert from 'node:assert/strict';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createCdpHistoryReader } from '../lib/cdp-history.mjs';

test('连续切换只启动一个只读历史连接，按请求编号分流并在空闲后释放', async t => {
  const sessions = [], reads = [];
  const pause = Promise.withResolvers();
  const reader = createCdpHistoryReader(async work => {
    const session = { closed: Promise.withResolvers() };
    sessions.push(session);
    try {
      await work(async (method, { threadId, cursor, limit }) => {
        assert.equal(method, 'thread/turns/list');
        reads.push([threadId, cursor, limit]);
        if (threadId === 'slow') await pause.promise;
        return { data: [{ id: threadId }], nextCursor: cursor ?? null };
      }, undefined, new Promise(() => {}));
    } finally { session.closed.resolve(); }
  }, { idleMs: 30 });
  t.after(() => reader.close());
  const slow = reader.read('slow');
  assert.deepEqual(await reader.read('next', { limit: 8, cursor: 'back' }), { turns: [{ id: 'next' }], cursor: 'back' });
  await delay(70);
  assert.equal((await reader.read('third')).turns[0].id, 'third');
  assert.equal(sessions.length, 1);
  pause.resolve();
  assert.equal((await slow).turns[0].id, 'slow');
  assert.deepEqual(reads, [['slow', undefined, 16], ['next', 'back', 8], ['third', undefined, 16]]);
  await delay(80);
  assert.equal((await reader.read('later')).turns[0].id, 'later');
  assert.equal(sessions.length, 2);
  await sessions[0].closed.promise;
  await reader.close();
  await sessions[1].closed.promise;
  await assert.rejects(reader.read('closed'), /连接已关闭/);
});

test('启动失败、断线和超时后重建，单条会话缺失不影响其他历史读取', async t => {
  let starts = 0, loss;
  const reader = createCdpHistoryReader(async work => {
    if (++starts === 1) throw Error('启动失败');
    loss = Promise.withResolvers();
    return work(async (_, { threadId }) => {
      if (threadId === 'timeout') throw Object.assign(Error('超时'), { code: 'CODEX_TIMEOUT' });
      if (threadId === 'missing') throw Error('已归档');
      return { data: [] };
    }, undefined, loss.promise);
  });
  t.after(() => reader.close());
  await assert.rejects(reader.read('first'), /启动失败/);
  await assert.rejects(reader.read('missing'), /已归档/);
  await reader.read('second');
  assert.equal(starts, 2);
  loss.resolve(Error('断开'));
  await setImmediate();
  await assert.rejects(reader.read('timeout'), { code: 'CODEX_TIMEOUT' });
  await reader.read('third');
  assert.equal(starts, 4);
});
