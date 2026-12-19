import assert from 'node:assert/strict';
import test from 'node:test';
import { createManagedThreads } from '../lib/managed-threads.mjs';
import { threadSettings, transcript } from '../lib/transcript.mjs';

for (const shared of [true, false]) {
  test(`Codex ${shared ? 'shared' : 'isolated'} turns keep terminal quota errors across stale reads and release the next send`, async t => {
    const id = 'quota-test';
    const turn = { id: 'first', status: 'inProgress', items: [] };
    const error = { message: 'Request rejected', codexErrorInfo: 'usageLimitExceeded' };
    let rows = [turn];
    let emit;
    const sends = [];
    const manager = createManagedThreads((work, notify) => {
      emit = (method, params) => notify({ method, params: { threadId: id, ...params } });
      return work(async method => {
        if (method === 'thread/resume') return { thread: { id } };
        if (method === 'thread/turns/list') return { data: rows };
        if (method.startsWith('turn/')) {
          sends.push(method);
          return { turn: { id: 'second', status: 'inProgress' } };
        }
      }, async () => {}, new Promise(() => {}));
    }, () => {}, () => true, shared);
    t.after(() => manager.close());
    await manager.resume(id);
    const view = () => transcript(manager.state(id));
    emit('turn/started', { turn });
    emit('error', { turnId: turn.id, willRetry: true, error: { message: '429 Too Many Requests' } });
    assert.equal(view().active, true);
    emit('error', { turnId: turn.id, willRetry: false, error });
    assert.equal(view().active, false);
    assert.equal(view().turns.at(-1).status, 'failed');
    assert.match(view().turns.at(-1).error, /额度已用完/);
    emit('thread/status/changed', { status: { type: 'idle' } });
    await new Promise(resolve => setTimeout(resolve, 550));
    assert.equal(view().active, false);
    assert.match(view().turns.at(-1).error, /额度已用完/);
    await manager.send(id, 'retry', [], []);
    assert.deepEqual(sends, ['turn/start']);
    emit('turn/error', { turnId: 'first', error });
    assert.equal(manager.state(id).managedTurnId, 'second');
    rows = [{ id: 'second', status: 'failed', error }, turn];
    emit('thread/status/changed', { status: { type: 'idle' } });
    await new Promise(resolve => setTimeout(resolve, 550));
    assert.equal(view().active, false);
    assert.equal(view().turns.length, 2);
    assert.match(view().turns.at(-1).error, /额度已用完/);
    emit('turn/started', { turn: { id: 'third' } });
    emit('turn/completed', { turn: { id: 'third', status: 'failed', error } });
    assert.equal(view().active, false);
    assert.equal(view().turns.at(-1).id, 'third');
    assert.match(view().turns.at(-1).error, /额度已用完/);
  });
}

test('新会话恢复后仅首轮沿用创建时的模型与推理强度，已有历史或用户修改优先', async t => {
  const starts = [];
  const manager = createManagedThreads(work => work(async (method, params) => {
    const id = params.threadId;
    if (method === 'thread/resume') return { thread: { id }, model: 'client-default', reasoningEffort: 'low' };
    if (method === 'thread/turns/list') return { data: id === 'existing' ? [{ id: 'earlier', status: 'completed', items: [] }] : [] };
    if (method === 'turn/start') {
      starts.push([id, params.model, params.effort]);
      return { turn: { id: 'turn', status: 'completed' } };
    }
  }, () => {}, new Promise(() => {})), () => {}, () => true);
  t.after(() => manager.close());
  for (const id of ['new', 'existing', 'edited', 'other']) {
    if (id !== 'other') manager.rememberInitialModel(id, { model: 'gpt-test', effort: 'high' });
    await manager.resume(id);
    if (id === 'new') {
      assert.equal(threadSettings(manager.state(id)).model, 'gpt-test');
      assert.equal(threadSettings(manager.state(id)).effort, 'high');
      await manager.release(id);
      await manager.resume(id);
    }
    if (id === 'edited') await manager.updateSettings(id, { model: 'different' });
    await manager.send(id, 'hello', [], []);
    if (id === 'new') await manager.send(id, 'again', [], []);
  }
  assert.deepEqual(starts, [
    ['new', 'gpt-test', 'high'], ['new', undefined, undefined],
    ['existing', undefined, undefined], ['edited', undefined, undefined], ['other', undefined, undefined]
  ]);
});

test('shared threads replay pending approvals and show the result confirmed by Codex', async () => {
  const id = 'same-thread';
  const turnId = 'desktop-turn';
  const calls = [];
  const replies = [];
  let notify;
  function approval(requestId, itemId) {
    return {
      id: requestId, method: 'item/commandExecution/requestApproval',
      params: { threadId: id, turnId, itemId, command: 'Get-Date' }
    };
  }
  const manager = createManagedThreads(async (work, onEvent) => {
    notify = (method, params) => onEvent({ method, params: { threadId: id, ...params } });
    await work(async (method, params) => {
      calls.push({ method, params });
      if (method === 'thread/resume') {
        onEvent(approval(1, 'command-one'));
        return { thread: { id } };
      }
      if (method === 'thread/turns/list') return { data: [{ id: turnId, status: 'inProgress' }] };
    }, async (id, response) => replies.push({ id, response }), new Promise(() => {}));
  }, () => {}, () => true, true);

  try {
    await manager.resume(id);
    assert.equal(manager.state(id).managedTurnId, turnId);
    await manager.send(id, 'Follow up from the phone', [], []);
    assert.equal(calls.find(call => call.method === 'turn/steer').params.expectedTurnId, turnId);
    const [pending] = manager.state(id).requests;
    await manager.reply(id, pending.id, { decision: 'accept' });
    assert.deepEqual(replies, [{ id: 1, response: { result: { decision: 'accept' } } }]);
    assert.equal(manager.state(id).requests.length, 1);

    notify('serverRequest/resolved', { requestId: 1 });
    assert.equal(manager.state(id).requests.length, 0);
    assert.equal(manager.state(id).approvalResult.status, 'resolved');
    notify('item/completed', { item: { id: 'command-one', status: 'completed' } });
    assert.equal(manager.state(id).approvalResult.status, 'completed');

    notify('turn/started', { turn: { id: 'next-turn' } });
    assert.equal(manager.state(id).approvalResult, undefined);
  } finally {
    await manager.close();
  }
  assert.deepEqual(calls.at(-1), { method: 'thread/unsubscribe', params: { threadId: id } });
});

test('a policy for an older App Server survives reconnect and is sent on the next new turn', async () => {
  const calls = [];
  const disconnected = Promise.withResolvers();
  const closed = Promise.withResolvers();
  let connections = 0;
  let historyRecovered = false;
  const manager = createManagedThreads(async (work) => {
    const connection = ++connections;
    await work(async (method, params) => {
      calls.push({ method, params });
      if (method === 'thread/resume') return { thread: { id: 'chat' }, approvalPolicy: 'never' };
      if (method === 'thread/settings/update') throw Object.assign(new Error('method not found'), { code: -32601 });
      if (method === 'thread/turns/list') {
        if (connection === 1) return { data: [{ id: 'desktop-turn', status: 'inProgress' }] };
        if (!historyRecovered) throw new Error('history read timed out');
        return { data: [] };
      }
      if (method === 'turn/start') return { turn: { id: 'phone-turn', status: 'inProgress' } };
    }, async () => {}, connection === 1 ? disconnected.promise : new Promise(() => {}));
  }, (_id, state) => { if (!state) closed.resolve(); }, () => true, true);

  try {
    await manager.resume('chat');
    await manager.updateSettings('chat', { approvalPolicy: 'on-request' });
    await manager.send('chat', 'follow-up', [], []);
    assert.equal(calls.find(call => call.method === 'turn/steer').params.approvalPolicy, undefined);
    disconnected.resolve();
    await closed.promise;

    await manager.resume('chat');
    assert.equal(manager.state('chat').latestThreadSettings.approvalPolicy, 'on-request');
    assert.equal(manager.state('chat').historyPending, true);
    historyRecovered = true;
    await manager.send('chat', 'new turn', [], []);
    assert.equal(calls.find(call => call.method === 'turn/start').params.approvalPolicy, 'on-request');
    assert.equal(manager.state('chat').managedTurnId, 'phone-turn');
  } finally {
    await manager.close();
  }
});

test('shared permissions are forwarded to Codex and display its settings notification', async () => {
  const id = 'shared-settings';
  let saved;
  let notify;
  const manager = createManagedThreads((work, onEvent) => {
    notify = threadSettings => onEvent({ method: 'thread/settings/updated', params: { threadId: id, threadSettings } });
    return work(async (method, params) => {
      if (method === 'thread/resume') return {
        thread: { id }, approvalPolicy: 'on-request', activePermissionProfile: { id: ':workspace' },
        sandbox: { type: 'workspaceWrite' }
      };
      if (method === 'thread/turns/list') return { data: [] };
      if (method === 'thread/settings/update') saved = params;
    }, () => {}, new Promise(() => {}));
  }, () => {}, () => true, true);

  try {
    await manager.resume(id);
    assert.equal(threadSettings(manager.state(id)).permissionProfile, ':workspace');
    await manager.updateSettings(id, { approvalPolicy: 'never', permissions: ':danger-full-access' });
    assert.deepEqual(saved, { threadId: id, approvalPolicy: 'never', permissions: ':danger-full-access' });
    assert.equal(threadSettings(manager.state(id)).approvalPolicy, 'on-request');
    notify({
      approvalPolicy: 'never', activePermissionProfile: { id: ':danger-full-access' }, sandboxPolicy: { type: 'dangerFullAccess' }
    });
    const changed = threadSettings(manager.state(id));
    assert.equal(changed.approvalPolicy, 'never');
    assert.equal(changed.permissionProfile, ':danger-full-access');
    assert.equal(changed.sandboxMode, 'dangerFullAccess');
  } finally {
    await manager.close();
  }
});

test('shared threads display Codex collaboration mode and current goal without restoring a stale goal', async () => {
  const id = 'goal-thread';
  const initial = Promise.withResolvers();
  let notify;
  const manager = createManagedThreads(async (work, onEvent) => {
    notify = (method, params) => onEvent({ method, params: { threadId: id, ...params } });
    await work(async method => {
      if (method === 'thread/resume') return { thread: { id }, collaborationMode: { mode: 'plan' } };
      if (method === 'thread/turns/list') return { data: [] };
      if (method === 'thread/goal/get') return initial.promise;
    }, async () => {}, new Promise(() => {}));
  }, () => {}, () => true, true);

  try {
    await manager.resume(id);
    assert.equal(threadSettings(manager.state(id)).collaborationMode, 'plan');
    notify('thread/settings/updated', { threadSettings: { collaborationMode: { mode: 'default' } } });
    assert.equal(threadSettings(manager.state(id)).collaborationMode, 'default');
    notify('thread/goal/updated', { goal: { threadId: id, objective: 'Current goal', status: 'paused' } });
    assert.equal(manager.state(id).goal?.status, 'paused');
    notify('thread/goal/cleared', {});
    initial.resolve({ goal: { threadId: id, objective: 'Previous goal', status: 'active' } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(manager.state(id).goal, null);
  } finally {
    await manager.close();
  }
});
