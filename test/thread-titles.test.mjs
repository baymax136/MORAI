import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { codexThreadTitle, createCodexThreadNaming, createThreadAutoNamer, titleFromFirstMessage } from '../lib/thread-titles.mjs';

test('the first request becomes a short title without context, markup or follow-up sentences', () => {
  const prompt = '# AGENTS.md instructions for D:/work\n<INSTRUCTIONS>rules</INSTRUCTIONS>\n'
    + '<environment_context>context</environment_context>\n你好！请帮我修复 **会话取消置顶**。另外看看列表。';
  assert.equal(titleFromFirstMessage(prompt), '修复 会话取消置顶');
  assert.equal(titleFromFirstMessage('<USER_REQUEST>Can you fix `app.js`? Check mobile too.</USER_REQUEST>'), 'fix app.js');
  assert.equal(titleFromFirstMessage('  <environment_context>context</environment_context>  '), '');
  assert.equal(titleFromFirstMessage('🚀'.repeat(50)), '🚀'.repeat(35) + '…');
});

test('Codex picks a real name or native title before falling back to the opening prompt', () => {
  const message = '请帮我添加工作区搜索。不要改变布局。';
  const row = { name: '新会话', first_user_message: message, title: message };
  assert.equal(codexThreadTitle(row), '添加工作区搜索');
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
      return work((method, params) => requests.push([method, params]));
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
