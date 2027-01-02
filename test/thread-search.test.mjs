import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { searchTranscriptFiles } from '../lib/thread-search.mjs';

const line = (type, payload) => JSON.stringify({ type, payload, timestamp: '2026-12-26T10:00:00.001Z' });
const response = (role, text, phase, id) => line('response_item', { type: 'message', role, phase, id, content: [{ text }] });

test('搜索完整会话，按展示消息去重、过滤和计数，使用手机可定位的消息编号', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-thread-search-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.jsonl');
  await writeFile(file, [
    line('turn_context', { turn_id: 'one' }),
    response('developer', '开发信息里有橘子'),
    line('event_msg', { type: 'user_message', message: '橘子是什么颜色' }),
    response('user', '橘子是什么颜色', null, 'wire'),
    line('event_msg', { type: 'item_completed', turn_id: 'one', item: { type: 'UserMessage', id: 'native', client_id: 'mobile' } }),
    line('response_item', { type: 'reasoning', summary: [{ text: '思考橘子' }] }),
    response('assistant', '先观察橘子', 'commentary', 'progress'),
    line('response_item', { type: 'function_call', name: '命令', arguments: JSON.stringify({ cmd: '橘子' }) }),
    line('response_item', { type: 'function_call_output', output: '橘子'.repeat(200000) }),
    response('assistant', '前面一段。橘子果皮，橘子果肉。后面一段。', 'final_answer', 'answer'),
    '{"type":'
  ].join('\n'));
  const threads = Array.from({ length: 111 }, (_, i) => ({ id: String(i), title: '橘子标题' }));
  const search = types => searchTranscriptFiles(threads, { getFilePath: row => +row.id >= 80 ? file : '',
    query: '橘子', types, includeMetadata: false });
  const { matches, unreadable } = await search(['user', 'answer']);
  assert.equal(unreadable, 0);
  assert.equal(matches.length, 31);
  assert.equal(matches[0].count, 3);
  assert.deepEqual(matches[0].hits.map(hit => [hit.category, hit.itemId, hit.occurrence]), [
    ['answer', 'answer', 0], ['answer', 'answer', 1], ['user', 'mobile', 0]
  ]);
  assert.match(matches[0].hits[0].snippet, /前面一段.*橘子.*后面一段/);
  for (const kind of ['user', 'reasoning', 'progress', 'tool']) {
    const first = (await search([kind])).matches[0];
    assert.equal(first.count, 1);
    assert.equal(first.hits[0].category, kind);
  }
  await appendFile(file, '\n' + response('user', '橘子是什么颜色', null, 'second'));
  assert.equal((await search(['user'])).matches[0].count, 2);
  const controller = new AbortController();
  controller.abort();
  assert.equal((await searchTranscriptFiles(threads, { query: '橘子', signal: controller.signal })).matches.length, 0);
});

test('Kimi 碎片文本在同一步内拼接，调用工具前的过程回复和最终回复分开统计', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-kimi-search-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'kimi.jsonl');
  const event = event => ({ type: 'context.append_loop_event', event });
  const text = text => event({ type: 'content.part', part: { type: 'text', text } });
  await writeFile(file, [
    { type: 'turn.prompt', turnId: 1, input: [{ type: 'text', text: '看看进度' }] },
    event({ type: 'step.begin' }), text('准备核对进度'),
    event({ type: 'tool.call', name: 'Bash', toolCallId: 'tool', args: { command: 'echo progress' } }),
    event({ type: 'step.end' }), event({ type: 'step.begin' }), text('完成进'), text('度检查')
  ].map(row => JSON.stringify(row)).join('\n'));
  const search = types => searchTranscriptFiles([{ id: 'test' }], {
    query: '进度', format: 'kimi', getFilePath: () => file, types, includeMetadata: false
  });
  assert.equal((await search(['user'])).matches[0].count, 1);
  assert.equal((await search(['answer'])).matches[0].hits[0].snippet, '完成进度检查');
  assert.equal((await search(['progress'])).matches[0].hits[0].snippet, '准备核对进度');
});
