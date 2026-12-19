import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileOptimisticRows } from '../public/send-queue.js';
import { SHARED_UI_PREF_KEYS } from '../lib/ui-preferences.mjs';
import { takeQueuedMessage } from '../lib/queued-message.mjs';

test('reconcileOptimisticRows exposes canPromote and localQueueId on active queued messages', () => {
  const rowsActive = reconcileOptimisticRows({
    queuedSendRows: [
      { id: 'req-1', agent: 'codex', threadId: 't-1', text: 'Next step', status: 'queued', createdAt: 1000 },
      { id: 'req-2', agent: 'codex', threadId: 't-1', text: 'Failed item', status: 'failed', createdAt: 1001, message: 'err' }
    ],
    serverUsers: [],
    activeAgent: 'codex',
    threadId: 't-1',
    active: true,
    now: 2000
  });
  assert.equal(rowsActive.length, 2);
  assert.equal(rowsActive[0].items[0].queueState, 'queued');
  assert.equal(rowsActive[0].items[0].canPromote, true);
  assert.equal(rowsActive[0].items[0].canCancel, true);
  assert.equal(rowsActive[0].items[0].localQueueId, 'req-1');
  assert.equal(rowsActive[1].items[0].queueState, 'failed');
  assert.equal(rowsActive[1].items[0].canPromote, false);
  assert.equal(rowsActive[1].items[0].canCancel, false);

  const rowsIdle = reconcileOptimisticRows({
    queuedSendRows: [
      { id: 'req-1', agent: 'codex', threadId: 't-1', text: 'Next step', status: 'queued', createdAt: 1000 }
    ],
    serverUsers: [],
    activeAgent: 'codex',
    threadId: 't-1',
    active: false,
    now: 2000
  });
  assert.equal(rowsIdle[0].items[0].canPromote, false);
  assert.equal(rowsIdle[0].items[0].canCancel, true);
});

test('send-behavior is synced as a shared UI preference key', () => {
  assert.ok(SHARED_UI_PREF_KEYS.includes('send-behavior'));
});

test('only untouched local queue rows can change to immediate delivery', () => {
  const queuedSendRows = [
    { status: 'queued', attempted: true },
    { status: 'sending' },
    { status: 'uncertain' },
    { status: 'confirmed' },
    { status: 'queued', delivery: 'immediate' },
    { status: 'queued', attempted: false }
  ].map((row, index) => ({ ...row, id: String(index), threadId: 't-1', createdAt: 1000 }));

  const result = reconcileOptimisticRows({ queuedSendRows, threadId: 't-1', active: true, now: 2000 });

  assert.deepEqual(result.map(row => row.items[0].canPromote), [false, false, false, false, false, true]);
  assert.deepEqual(result.map(row => row.items[0].canCancel), [false, false, false, false, true, true]);
});

test('取消只移除指定会话的指定消息，引导中的消息或失效按钮不能移除其他消息', () => {
  const first = { id: 'one', clientId: 'req-1' };
  const second = { id: 'two', body: { requestId: 'req-2', text: '下一条', attachments: ['file'], references: ['ref'] } };
  const queues = new Map([['thread', [first, second]]]);
  for (const id of ['missing', '', undefined]) assert.throws(() => takeQueuedMessage(queues, 'thread', id), { status: 404 });
  assert.throws(() => takeQueuedMessage(queues, 'other', 'one'), { status: 404 });
  assert.throws(() => takeQueuedMessage(queues, 'thread', 'two', true), { status: 409 });
  assert.equal(takeQueuedMessage(queues, 'thread', 'req-2'), second);
  assert.throws(() => takeQueuedMessage(queues, 'thread', 'two'), { status: 404 });
  assert.deepEqual(queues.get('thread'), [first]);
  assert.equal(takeQueuedMessage(queues, 'thread', 'one'), first);
  assert.equal(queues.has('thread'), false);
});

test('相同内容的排队消息按请求编号分别匹配', () => {
  const rows = reconcileOptimisticRows({
    queuedSendRows: ['one', 'two'].map(id => ({ id, threadId: 'thread', text: '继续', status: 'queued' })),
    serverUsers: [{ id: 'deferred:two', requestId: 'two', text: '继续' }], threadId: 'thread', active: true
  });
  assert.deepEqual(rows.map(row => row.items[0].localQueueId), ['one']);
});
