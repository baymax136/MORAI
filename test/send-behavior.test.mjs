import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileOptimisticRows } from '../public/send-queue.js';
import { SHARED_UI_PREF_KEYS } from '../lib/ui-preferences.mjs';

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
  assert.equal(rowsActive[0].items[0].localQueueId, 'req-1');
  assert.equal(rowsActive[1].items[0].queueState, 'failed');
  assert.equal(rowsActive[1].items[0].canPromote, false);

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
});
