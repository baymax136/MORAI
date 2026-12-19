import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { openSendLedger } from '../lib/send-ledger.mjs';
import { codexThreadTitle, createCodexThreadNaming, createThreadAutoNamer, titleFromFirstMessage } from '../lib/thread-titles.mjs';

test('the first request becomes a short title without context, markup or follow-up sentences', () => {
  const prompt = '# AGENTS.md instructions for D:/work\n<INSTRUCTIONS>rules</INSTRUCTIONS>\n'
    + '<environment_context>context</environment_context>\n你好！请帮我修复 **会话取消置顶**。另外看看列表。';
  assert.equal(titleFromFirstMessage(prompt), '修复 会话取消置顶');
  assert.equal(titleFromFirstMessage('<USER_REQUEST>Can you fix `app.js`? Check mobile too.</USER_REQUEST>'), 'fix app.js');
  assert.equal(titleFromFirstMessage('  <environment_context>context</environment_context>  '), '');
  assert.equal(titleFromFirstMessage('🚀'.repeat(50)), '🚀'.repeat(35) + '…');
});

test('Codex displays a persisted placeholder until renamed and only infers a title for nameless threads', () => {
  const message = '请帮我添加工作区搜索。不要改变布局。';
  const row = { name: '新会话', first_user_message: message, title: message };
  assert.equal(codexThreadTitle(row), '新会话');
  assert.equal(codexThreadTitle({ ...row, name: null }), '添加工作区搜索');
  assert.equal(codexThreadTitle(row, '工作区搜索入口'), '工作区搜索入口');
  assert.equal(codexThreadTitle({ ...row, title: 'AI 生成的标题' }), 'AI 生成的标题');
  assert.equal(codexThreadTitle({ ...row, name: '手工标题' }, '桌面标题'), '手工标题');
  assert.equal(codexThreadTitle({ name: '新会话' }), '新会话');
});

test('auto naming waits for idle, keeps the first message and protects native, manual and other account titles', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const names = createThreadAutoNamer();
  const writes = [];
  let running = true;
  const provider = {
    id: 'codex',
    threadTitleState: id => ({ title: !running && id === 'ai' ? '已自动生成' : '新会话', running }),
    renameThread: (id, title) => writes.push([id, title])
  };
  const tick = async () => { t.mock.timers.tick(5000); await setImmediate(); };
  for (const id of ['empty', 'ai', 'manual']) {
    names.created(provider, id);
    names.sent(provider, id, '');
    names.sent({ ...provider, id: 'codex-other' }, id, '其他账号');
    names.sent(provider, id, '请帮我修复侧栏。再检查手机。');
    names.sent(provider, id, '后续消息');
  }
  names.sent(provider, 'old', '已有会话');
  await tick();
  assert.deepEqual(writes, []);
  names.cancel(provider, 'manual');
  running = false;
  await tick();
  names.sent(provider, 'empty', '不能再次重命名');
  await tick();
  assert.deepEqual(writes, [['empty', '修复侧栏']]);
});

test('Codex rechecks the real name after connecting and only refreshes the cache after a write', async () => {
  const row = { name: '新会话', first_user_message: '请帮我修复侧栏。其他需求稍后补充。' };
  const track = { savedHistory: { title: '新会话' }, historyPages: new Map([['', {}]]) };
  const requests = [];
  let updates = 0;
  const naming = createCodexThreadNaming({
    findThread: () => row, getTrack: () => track, push: () => { updates++; },
    connect: async work => {
      row.name = '刚生成的标题';
      return work((method, params) => {
        requests.push([method, params]);
        row.name = params.name;
      });
    }
  });
  assert.equal(naming.threadTitleState('thread').title, '');
  await naming.renameThread('thread', '修复侧栏', () => true);
  assert.equal(requests.length, 0);
  assert.equal(updates, 0);
  assert.equal(track.historyPages.size, 1);
  await naming.renameThread('thread', '我的标题');
  assert.deepEqual(requests, [['thread/name/set', { threadId: 'thread', name: '我的标题' }]]);
  assert.equal(track.savedHistory.title, '我的标题');
  assert.equal(updates, 1);
  assert.equal(track.historyPages.size, 0);
});

test('Codex synchronizes a running thread via the visible sidebar after the first message is persisted', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const auto = createThreadAutoNamer();
  const row = { name: '新会话' };
  const track = { cdpView: { active: true, title: row.name } };
  const writes = [];
  let pushes = 0;
  const provider = { id: 'codex', client: 'codex', ...createCodexThreadNaming({
    findThread: () => row, getTrack: () => track, push: () => pushes++,
    connect: () => assert.fail('unexpected RPC'),
    desktop: {
      async renameVisibleThread(id, title, canRename) {
        assert.ok(canRename('新会话'));
        assert.equal(canRename('桌面手工名称'), false);
        writes.push([id, title]);
        row.name = title;
        return true;
      }
    }
  }) };
  auto.created(provider, 'thread');
  auto.sent(provider, 'thread', '请帮我检查 Windows 标题。');
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.deepEqual(writes, []);
  row.title = row.first_user_message = '请帮我检查 Windows 标题。';
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.deepEqual(writes, [['thread', '检查 Windows 标题']]);
  assert.equal(codexThreadTitle(row), '检查 Windows 标题');
  assert.equal(track.cdpView.title, row.name);
  assert.equal(pushes, 1);
});

test('Codex retries missing rows and transient errors while respecting cancellation and native names', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const auto = createThreadAutoNamer();
  const writes = [];
  let attempt = 0;
  const provider = {
    id: 'codex-work', client: 'codex',
    threadTitleState: id => attempt === 0 ? undefined :
      { title: id === 'native' && attempt === 2 ? '桌面标题' : '新会话' },
    renameThread(id, title) {
      if (attempt === 1) throw new Error('暂时断开');
      writes.push([id, title]);
    }
  };
  for (const id of ['pending', 'manual', 'native']) {
    auto.created(provider, id);
    auto.sent(provider, id, '帮我修复标题');
  }
  for (const ms of [5000, 5000, 10000, 60000]) {
    t.mock.timers.tick(ms);
    await setImmediate();
    if (++attempt === 2) auto.cancel(provider, 'manual');
  }
  assert.deepEqual(writes, [['pending', '修复标题']]);
});

test('unavailable sidebar and legacy Codex bridge fall back to the account RPC with a fresh name check', async () => {
  const row = { name: '新会话', first_user_message: '修复标题' };
  const calls = [];
  let override = false;
  const naming = createCodexThreadNaming({
    findThread: () => row, getTrack: () => undefined,
    desktop: {
      async renameVisibleThread() { return false; },
      async appRequester() {
        return () => {
          if (override) row.name = '用户指定的新标题';
          throw Object.assign(new Error('不支持'), { code: 'CDP_LEGACY_REQUEST_UNSUPPORTED' });
        };
      }
    },
    connect: work => work((method, params) => {
      calls.push([method, params]);
      row.name = params.name;
    })
  });
  await naming.renameThread('thread', '修复标题', () => true);
  assert.equal(row.name, '修复标题');
  row.name = '新会话';
  override = true;
  await naming.renameThread('thread', '修复标题', () => true);
  assert.equal(row.name, '用户指定的新标题');
  assert.deepEqual(calls, [['thread/name/set', { threadId: 'thread', name: '修复标题' }]]);
});

test('a successful RPC without a confirmed Codex name does not publish a local rename', async () => {
  const row = { id: 'thread', name: '新会话', first_user_message: '请帮我修复标题。' };
  const track = { state: { title: row.name }, historyPages: new Map([['', {}]]) };
  const calls = [];
  const naming = createCodexThreadNaming({
    findThread: () => row, getTrack: () => track, push: () => assert.fail('unconfirmed title'),
    connect: work => work(method => {
      calls.push(method);
      return method === 'thread/read' ? { thread: row } : {};
    })
  });
  await assert.rejects(naming.renameThread(row.id, '修复标题', () => true), { status: 409 });
  assert.deepEqual(calls, ['thread/name/set', 'thread/read']);
  assert.equal(track.state.title, '新会话');
  assert.equal(track.historyPages.size, 1);
});

test('reopening only recovers a single original placeholder with an account-matched confirmed send', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const home = mkdtempSync(join(tmpdir(), 'morai-naming-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sends = openSendLedger(':memory:', () => 40_000);
  t.after(() => sends.close());
  const writes = [];
  const provider = {
    id: 'codex', client: 'codex',
    threadTitleState: () => ({ title: '新会话' }),
    renameThread: (id, title) => writes.push([id, title])
  };
  const auto = createThreadAutoNamer();
  const entry = (id, at = 1000) => JSON.stringify({ id, thread_name: '新会话', updated_at: new Date(at) });
  const ids = ['missed', 'manual', 'late', 'pending', 'missing', 'other', 'after', 'cancelled'];
  writeFileSync(join(home, 'session_index.jsonl'), [
    entry('missed'), entry('manual'), entry('manual', 2000), entry('late', 39_000), entry('pending'),
    entry('other'), entry('after', 45_000), entry('cancelled')
  ].join('\n'));
  for (const id of ids) {
    const key = id === 'other' ? 'codex-work:' + id : id;
    sends.begin(key, id, id);
    if (id !== 'pending') sends.finish(key, id, 'confirmed');
    const row = { id, name: '新会话', first_user_message: '请帮我修复标题。', created_at_ms: 500 };
    const checking = auto.resumeCodex(provider, row, home, sends);
    await auto.resumeCodex(provider, row, home, sends);
    if (id === 'cancelled') auto.cancel(provider, id);
    await checking;
  }
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.deepEqual(writes, [['missed', '修复标题']]);
});
