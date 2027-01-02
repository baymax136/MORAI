import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesDesktopPrompt, reconcileOptimisticRows, resolveSentPrompts } from '../public/send-queue.js';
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
  assert.deepEqual(result.map(row => row.items[0].canDismiss), [false, false, true, false, false, false]);
});

test('只清理已尝试发送的过期占位，按实际开始发送时间计时，保留未发出的消息', () => {
  const now = 16 * 60_000;
  const queuedSendRows = [
    { status: 'uncertain', recheckUntil: 21_000 },
    { status: 'sending', attempted: true },
    { status: 'timedOut', attempted: true },
    { status: 'queued', attempted: true },
    { status: 'queued' },
    { status: 'held' },
    { status: 'timedOut', attempted: false },
    { status: 'uncertain', attempted: true, sendStartedAt: now - 1000 },
    { status: 'timedOut', attempted: true, sendStartedAt: now - 60_001 }
  ].map((row, id) => ({ ...row, id: String(id), threadId: 't', createdAt: 1000, text: '继续' }));
  const items = reconcileOptimisticRows({ queuedSendRows, threadId: 't', active: true, now }).flatMap(row => row.items);
  assert.deepEqual(items.map(item => item.localQueueId), ['4', '5', '6', '7', '8']);
  assert.deepEqual(items.filter(item => item.canCancel).map(item => item.localQueueId), ['4', '6']);
  assert.deepEqual(items.filter(item => item.canDismiss).map(item => item.localQueueId), ['7', '8']);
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

test('长文只有达到截断边界才按前缀匹配，不能合并不同请求或仅开头相同的长文', () => {
  const start = '相同开头'.repeat(1000);
  const full = { text: start + '不同结尾' };
  assert.equal(matchesDesktopPrompt(full, { text: start }), false);
  assert.equal(matchesDesktopPrompt(full, { text: start + '另一结尾' }), false);
  assert.equal(matchesDesktopPrompt({ ...full, requestId: 'a' }, { ...full, requestId: 'b' }), false);
  const cap = start.repeat(8);
  assert.equal(matchesDesktopPrompt({ text: cap }, { text: cap.slice(0, -2) + '\n\n' }), true);
  assert.equal(matchesDesktopPrompt({ text: cap }, { text: cap.slice(0, -2) + '不同' }), false);
});

test('轮中补发的消息已落在回复之前时，去掉尾部桌面回显和手机占位，保留另一次同文发送', () => {
  const prompt = { kind: 'userMessage', id: 'client', historyId: 'native', text: '继续核对', turnId: 'active' };
  const answer = { kind: 'agentMessage', id: 'agent', text: '收到补充', turnId: 'active' };
  const saved = { turn: { id: 'active', status: 'inProgress', saved: true }, items: [prompt, answer] };
  const echo = (id, provisional = false) => ({
    turn: { id: 'desktop:' + id, desktopTurnId: 'active' },
    items: [{ id, kind: 'userMessage', turnId: 'desktop:' + id, provisional, text: prompt.text }]
  });
  for (const away of [echo('native'), echo('client'), echo('dom', true)]) {
    const rows = resolveSentPrompts([saved, away]);
    assert.deepEqual(rows, [saved]);
    assert.deepEqual(reconcileOptimisticRows({ threadId: 't', serverUsers: [prompt],
      queuedSendRows: [{ id: 'client', threadId: 't', text: '原始消息', status: 'confirmed' }] }), []);
  }
  const again = echo('next');
  assert.deepEqual(resolveSentPrompts([saved, again]), [saved, again]);
  const followUp = { ...prompt, id: 'second', historyId: 'second-native', text: '再补充一句' };
  const continued = { ...saved, items: [prompt, answer, followUp] };
  assert.deepEqual(resolveSentPrompts([continued, echo('dom', true)]), [continued]);
  const independent = echo('second-request', true);
  independent.items[0].requestId = 'new-request';
  assert.deepEqual(resolveSentPrompts([continued, independent]), [continued, independent]);
  const later = echo('temporary', true);
  later.turn.desktopTurnId = 'later';
  assert.deepEqual(resolveSentPrompts([saved, later]), [saved, later]);
});

test('同一请求的本地记录、排队卡、直播及保存的输入只显示一次，保留其他同文消息', () => {
  const local = ['one', 'two'].map(id => ({ id, threadId: 't', text: '继续', status: 'confirmed', baseUserIds: ['saved'] }));
  const echo = { kind: 'userMessage', requestId: 'one', text: '继续' };
  const saved = { ...echo, id: 'saved', text: '合并了草稿的正式输入' };
  const next = { ...echo, requestId: 'another' };
  const rows = resolveSentPrompts([
    { turn: { id: 'live' }, items: [echo] },
    { turn: { id: 'history', saved: true }, items: [saved, next] },
    { turn: { id: 'queue', queued: true }, items: [{ ...echo, queueState: 'queued' }] }
  ], local);
  const serverUsers = rows.flatMap(row => row.items);
  assert.deepEqual(serverUsers, [saved, next]);
  assert.equal(rows.some(row => row.turn.queued), false);
  const pending = reconcileOptimisticRows({ threadId: 't', queuedSendRows: local, serverUsers });
  assert.deepEqual(pending.map(row => row.items[0].localQueueId), ['two']);
});

test('回复先到时用同一请求的文字占位，正式输入到达后在回复上方替换，保留轮中引导位置', () => {
  const local = [{ id: 'a', threadId: 't', text: '我的问题', status: 'sending' }];
  const turn = { id: 't0', promptId: 'a' };
  const reply = { kind: 'agentMessage', turnId: 't0', text: '回复' };
  const queued = { turn: { id: 'q', queued: true }, items: [
    { kind: 'userMessage', id: 'queued-a', requestId: 'a', queueState: 'queued', text: '我的问题' }
  ] };
  for (const pending of [local, []]) {
    const rows = resolveSentPrompts([{ turn, items: [reply] }, queued], pending);
    assert.equal(rows.length, 1);
    const { items } = rows[0];
    assert.deepEqual(items.map(i => i.text), ['我的问题', '回复']);
    assert.equal(items[0].turnId, 't0');
    assert.equal(items[0].queueState, undefined);
    assert.deepEqual(reconcileOptimisticRows({ threadId: 't', queuedSendRows: local, serverUsers: [items[0]] }), []);
  }
  const saved = { kind: 'userMessage', requestId: 'a', text: '保存后的问题' };
  const steer = { kind: 'userMessage', requestId: 'b', text: '再补一句' };
  const items = [reply, saved, steer];
  assert.deepEqual(resolveSentPrompts([{ turn, items }])[0].items, [saved, reply, steer]);
  assert.deepEqual(items, [reply, saved, steer]);
});

test('缺少请求号时只把空闲时发送且已确认的消息放到紧接的新回复上方', () => {
  const local = { id: 'a', status: 'confirmed', createdAt: 100, afterTurn: 'old', text: '问题' };
  const rows = [
    { turn: { id: 'old' }, items: [{ kind: 'agentMessage', text: '上一轮' }] },
    { turn: { id: 'new' }, items: [{ kind: 'agentMessage', text: '答复' }] }
  ];
  assert.deepEqual(resolveSentPrompts(rows, [local], 200).flatMap(row => row.items.map(i => i.text)), ['上一轮', '问题', '答复']);
  assert.equal(resolveSentPrompts(rows, [{ ...local, afterTurn: undefined }], 200), rows);
  assert.equal(resolveSentPrompts(rows, [{ ...local, status: 'queued' }], 200), rows);
  assert.equal(resolveSentPrompts(rows, [local], 1000000), rows);
});

test('迟到的回执保留主动重复、已知起点之前的旧消息和相似长文，重放顺序不影响结果', () => {
  for (const text of ['继续', '一段代码\n' + '长'.repeat(3000), '甲'.repeat(31999) + '乙']) {
    const first = { id: 'a', threadId: 't', text, status: 'confirmed', createdAt: 10, baseUserCount: 1 };
    const second = { ...first, id: 'b', createdAt: 11 };
    for (const queuedSendRows of [[first, second], [second, first]]) {
      const run = users => reconcileOptimisticRows({ queuedSendRows, threadId: 't', serverUsers: [{ id: 'old', text }, ...users], now: 100 });
      assert.equal(run([]).length, 2);
      for (const id of ['requestId', 'historyId', 'nativeHistoryId', 'id']) {
        const echo = { [id]: 'b', text };
        assert.deepEqual(run([echo]).map(row => row.items[0].localQueueId), ['a']);
        assert.equal(run([echo, { text: text.slice(0, -1) + '丙' }]).length, 1);
        assert.equal(run([echo, { text, requestId: 'a' }]).length, 0);
      }
    }
  }
});

test('同一条桌面追问附带重复的整段答复，历史入库时一起归位，独立回复不消失', () => {
  const user = { id: 'first', kind: 'userMessage', text: '长消息'.repeat(300), historyId: 'echo' };
  const answer = { id: 'final', kind: 'agentMessage', text: '逐段回复'.repeat(80) };
  const saved = { turn: { id: 'one', saved: true }, items: [user, answer] };
  const duplicate = { turn: { id: 'desktop:echo', desktopTurnId: 'one' },
    items: [{ ...user, id: 'echo' }, { ...answer, id: 'ghost', text: answer.text.slice(0,100) }] };
  assert.deepEqual(resolveSentPrompts([saved, duplicate]), [saved]);
  const independent = { ...answer, id:'other', text:'这是不同的回复' };
  const extra = { ...duplicate, items:[...duplicate.items, independent] };
  assert.deepEqual(resolveSentPrompts([saved, extra])[1].items, [independent]);
  const repeat = { ...duplicate, items: [{ ...user, id: 'second', requestId: 'intended' }, answer] };
  assert.deepEqual(resolveSentPrompts([saved, repeat]), [saved, repeat]);
});
