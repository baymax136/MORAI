import test from 'node:test';
import assert from 'node:assert/strict';
import { createReceiptTrace, createReviewHistory, reviewSnapshot, reviewChanges, createUsageSummary, createUsageDays, testSummary } from '../public/task-review.js';
import { createThreadReads } from '../lib/thread-reads.mjs';

test('跨设备检查点只保存阅读进度，过期设备不能覆盖进度', t => {
  const reads = createThreadReads(':memory:', () => 500);
  t.after(() => reads.close());
  const cursor = reviewSnapshot([{ id: 'private-path', turnId: 'secret', kind: 'agentMessage', text: 'hello' }]);
  assert.doesNotMatch(JSON.stringify(cursor), /secret|private|hello/);
  assert.equal(reads.record('a', 't', { rev: 0, cursor: ['file path'] }), undefined);
  assert.equal(reads.record('a', 't', { rev: 0, cursor }).saved, true);
  assert.equal(reads.record('a', 't', { rev: 0, cursor }).saved, false);
  reads.mark('a', 't', 400);
  assert.equal(reads.checkpoint('a', 't').accepted, undefined);
  assert.equal(reads.record('a', 't', { rev: 1, cursor }).saved, true);
  assert.equal(reads.checkpoint('b', 't').rev, 0);
  const row = at => reads.decorate('a', { threads: [{ id: 't', resultAt: at, nativeUnread: true }] }).threads[0];
  assert.equal(row(400).accepted, undefined);
  assert.equal(row(400).unread, false);
  assert.equal(row(450).unread, true);
});

test('只对测试命令的结构化汇总计数，重复修改累计行数但文件只计一次', () => {
  assert.equal(testSummary('echo result', 'Tests: 5 passed'), undefined);
  assert.equal(testSummary('npm test', '应该有 34 项测试通过'), undefined);
  const tests = testSummary('node --test x', 'ℹ pass 31\nℹ fail 2\nℹ cancelled 0\nℹ skipped 1');
  assert.deepEqual(tests, { pass: 31, fail: 2, skip: 1 });
  assert.deepEqual(testSummary('pytest', '=== 3 failed, 15 passed, 2 skipped in 3.52s ==='), { pass: 15, fail: 3, skip: 2 });
  assert.deepEqual(testSummary('npm test', 'Test Suites: 9 failed\nTests: 1 failed, 11 passed, 12 total'), { pass: 11, fail: 1, skip: 0 });
  const file = { kind: 'fileChange', status: 'completed', changes: [{ path: '/one', added: 7, removed: 3 }] };
  const result = reviewChanges([], [file, file, { kind: 'commandExecution', tests, status: 'failed' }]);
  assert.equal(result.files.size, 1);
  assert.deepEqual(result.totals, { added: 14, removed: 6, diffs: 2, runs: 1, ...tests });
});

test('使用统计默认关闭，按日去重，仅按已核实的套餐计数，关闭后清空', () => {
  let value, now = Date.now();
  const days = createUsageDays(() => ({ getItem: () => value, setItem: (_, v) => { value = v; }, removeItem: () => { value = undefined; } }), () => now);
  days.note('read');
  assert.equal(value, undefined);
  days.enable(true);
  days.note('direct'); days.note('direct'); days.note('private');
  days.entitlement({ user: { plan: 'pro' } });
  days.entitlement({ user: { plan: 'trial', email: 'private' }, subscription: { ok: true } });
  assert.doesNotMatch(value, /private|plan/);
  now += 86400000;
  days.entitlement({ user: { plan: 'pro' }, subscription: { ok: true } });
  assert.match(days.lines().join(' '), /打开 2 天.*直连 1 天.*体验后/);
  days.enable(false);
  assert.equal(value, undefined);
});

test('仅统计本页实际处理的请求，切换机器、断线与重复回调不计为回答', () => {
  let now = 100;
  const summary = createUsageSummary(() => now);
  summary.begin(false);
  now += 300;
  summary.see('private', { items: [{ text: 'secret' }], questions: [{ key: 'q' }], approvals: [{ id: 'a' }] });
  summary.see('private', { items: [] });
  summary.handled('other', 'answer', 'q');
  now += 4000;
  summary.handled('private', 'approval', 'a');
  summary.handled('private', 'approval', 'a');
  assert.deepEqual(summary.lines(), ['直连进入会话 1/1 · 中位用时 0.3 秒', '本页已处理 1 次审批或回答 · 中位用时 4.0 秒 · 90% 在 4.0 秒内']);
});

test('离开后的进展只统计可定位的真实结果，文件去重，运行中的命令完成时也能定位', () => {
  const command = { id: 'cmd', turnId: 'a', kind: 'commandExecution', status: 'inProgress', text: 'npm test' };
  const old = { id: 'old', turnId: 'a', kind: 'fileChange', status: 'completed', changes: [{ path: '/old' }] };
  const before = reviewSnapshot([old, command]);
  const file = { ...old, id: 'new', changes: [{ path: '/one' }, { path: '/one' }] };
  const after = [old, { ...command, status: 'completed', exitCode: 1 }, file,
    { ...file, id: 'failed', status: 'failed', changes: [{ path: '/failed' }] },
    { turnId: 'a', id: 'answer', kind: 'agentMessage', phase: 'final_answer', text: '100 个测试通过' }];
  const changes = reviewChanges(before, after, 1);
  assert.deepEqual([...changes.files.keys()], ['/one']);
  assert.equal(changes.files.get('/one'), file);
  assert.deepEqual(changes.tests, [after[1]]);
  assert.deepEqual(changes.labels, ['1 个文件改动', '1 条命令', '1 条失败', '1 项待确认']);
  assert.deepEqual(reviewChanges(undefined, after).labels, []);
  assert.deepEqual(reviewChanges(reviewSnapshot(after), after).labels, []);
  assert.ok(reviewChanges(before, [file]).partial);
  let value;
  const read = () => ({ setItem: (_, v) => { value = v; }, getItem: () => value });
  createReviewHistory(read).save('host-a', after);
  assert.doesNotMatch(value, /npm test|100 个测试|\/one|\/old/);
  assert.equal(createReviewHistory(read).get('host-b'), undefined);
  assert.equal(createReviewHistory(read).get('host-a').length, after.length);
});

test('本地诊断默认关闭，只保留匿名顺序、时间和允许的状态，关闭就清空', () => {
  const trace = createReceiptTrace();
  trace.note('private', 'confirmed');
  assert.equal(trace.entries().length, 0);
  trace.enable(true);
  for (const state of ['sending', 'sending', 'secret/path', 'confirmed']) trace.note('private', state);
  assert.deepEqual(trace.entries().map(({ ref, step }) => [ref, step]), [[1, 'sending'], [1, 'confirmed']]);
  assert.doesNotMatch(JSON.stringify(trace.entries()), /private|secret/);
  for (let i = 0; i < 170; i++) trace.note(String(i), 'queued');
  assert.equal(trace.entries().length, 150);
  trace.enable(false);
  assert.deepEqual(trace.entries(), []);
});
