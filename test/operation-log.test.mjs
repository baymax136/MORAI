import test from 'node:test';
import assert from 'node:assert/strict';
import { openSendLedger } from '../lib/send-ledger.mjs';
import { cleanEvent, exportEvents, logTag, threadTag, journalLifetime, problemCode } from '../public/operation-log.js';
import { createJournal } from '../public/local-journal.js';
import { createUsageDays } from '../public/task-review.js';
import { createRelayAuthStore } from '../relay-server/auth-store.mjs';

test('全局与对话日志共用关联号，不包含正文、路径、原始编号或未识别字段', t => {
  let now = 2000000000000;
  const ledger = openSendLedger(':memory:', () => now);
  t.after(() => ledger.close());
  const thread = 'secret-thread', id = 'private-request';
  ledger.begin(thread, id, 'fingerprint');
  ledger.begin(thread, id, 'fingerprint');
  ledger.defer(thread, id);
  ledger.finish(thread, id, 'confirmed');
  ledger.dispatch(thread, id);
  ledger.finishError(thread, id, { status: 503, message: 'personal document' });
  ledger.finish(thread, id, 'confirmed');
  ledger.begin('kimi-pool:other', 'other-id', 'private');
  ledger.record('secret', thread, id);
  const rows = ledger.events(threadTag('codex', thread));
  assert.deepEqual(rows.map(r => r.code).reverse(), ['uncertain','recovered']);
  assert.ok(rows.every(row => row.ref === logTag(id)));
  assert.equal(ledger.events().length, 2);
  assert.equal(ledger.events(threadTag('kimi-pool','other')).length, 0);
  assert.equal(cleanEvent({ at: now, code: '__proto__' }), undefined);
  const text = exportEvents([...rows, { at: now, code: 'rejected', status: 403, action: 'constructor', thread, url: 'private', message: 'secret' }]);
  assert.doesNotMatch(text + JSON.stringify(rows), /secret|private|personal|fingerprint|constructor/);
  assert.ok(!text.includes(logTag(id)));
  assert.match(text, /已确认送达/);
  assert.equal(problemCode({code:'WINDOW_BINDING_CHANGED', message:'其他客户端已绑定这条会话。'}), 'busy');
  now += journalLifetime + 1;
  assert.deepEqual(ledger.events(), []);
  assert.equal(ledger.lookup(thread, id).status, 'confirmed');
});

test('日志存储不可用时发送链路仍可记录，暂停不采集，异常不泄露内容', async () => {
  const journal = createJournal(() => ({machineId:'private', threadId:'secret'}), { open: async () => { throw Error('denied'); } });
  for (let i = 0; i < 5; i++) journal.note('timedOut', {id: 'original', once: true, text: 'sensitive'});
  for (const code of ['open', 'request', 'success', 'received', 'review', 'accepted', 'complete', 'draft', 'machines', 'running', 'error details']) journal.note(code);
  journal.pause(true);
  journal.note('closed');
  const { rows, temporary } = await journal.read();
  assert.equal(temporary, true);
  assert.deepEqual(rows.map(r => r.code), ['timedOut']);
  assert.doesNotMatch(JSON.stringify(rows), /private|secret|original|sensitive/);
});

test('普通操作、有效发送和历史验收不进入诊断，异常和恢复可关联', async t => {
  let now = Date.now();
  const ledger = openSendLedger(':memory:', () => now);
  t.after(() => ledger.close());
  const id = 'normal-send';
  ledger.begin('one', id, 'body');
  ledger.defer('one', id);
  ledger.dispatch('one', id);
  ledger.finish('one', id, 'confirmed');
  assert.equal(ledger.lookup('one', id).status, 'confirmed');
  const journal = createJournal(() => ({ machineId: 'phone', threadId: 'one' }),
    { clock: () => now, open: async () => { throw Error('disabled'); } });
  for (const code of ['open','accept','accepted','switchHost','request','upload','success','complete','send','running','confirmed','layout','bound']) {
    journal.note(code);
    ledger.record(code, 'one', id);
    assert.equal(cleanEvent({ code, at: now }), undefined);
  }
  assert.deepEqual(ledger.events(), []);
  assert.deepEqual((await journal.read()).rows, []);
  journal.note('slow', { action: 'machines', ms: 160 });
  journal.note('slow', { action: 'machines', ms: 180 });
  journal.note('offline');
  now += 2000;
  journal.note('online');
  assert.deepEqual((await journal.read()).rows.map(e => e.code), ['slow', 'offline', 'online']);
});

test('连续多次接入只在当前连接首次看到内容时统计一次，跨日不补记', () => {
  let value, now = new Date(2026,4,1,12).getTime();
  const usage = createUsageDays(() => ({getItem: () => value, setItem: (_, v) => {value=v;}, removeItem: () => {value=undefined;}}), () => now);
  usage.enable(true);
  usage.begin(false);
  usage.begin(false);
  usage.note('read'); usage.note('read');
  usage.begin(true);
  usage.note('read');
  usage.begin(true); now += 86400000; usage.note('read');
  assert.match(usage.lines().join(' '), /直连连接后当天读到会话 1\/2.*公网连接后当天读到会话 1\/2/);
});

test('中继按注册账号去重付费和回访，排除零元订单、赠送、未满观察期', async t => {
  const day = 86400000;
  let now = Date.now();
  const store = await createRelayAuthStore({ trialDays: 3, metricsClock: () => now });
  t.after(() => store.close());
  const signup = async n => (await store.registerUser({email: 'metrics-' + n + '@example.org', password: 'sample-Pass-3759'})).user;
  const a = await signup(1), b = await signup(2);
  await store.applyPaymentOrder({orderId:'free', userId: b.id, amountCents:0});
  await store.applyPaymentOrder({orderId:'one', userId: a.id, amountCents:500});
  await store.applyPaymentOrder({orderId:'two', userId: a.id, amountCents:750});
  await store.ownerConnected(a.id);
  now += day;
  await store.ownerConnected(a.id);
  await store.ownerConnected(a.id);
  assert.equal((await store.signupMetrics()).n1, 0);
  now += 6 * day; await store.ownerConnected(b.id);
  now += 23 * day; await store.ownerConnected(a.id);
  now += day;
  await signup(3);
  const report = await store.signupMetrics();
  assert.deepEqual(report, {days:90, signups:3, connected:2, paid:1, trials:3, converted:1, n1:2, r1:1, n7:2, r7:1, n30:2, r30:1});
  assert.equal((await store.signupMetrics(30)).signups, 1);
  assert.doesNotMatch(JSON.stringify(report), /example|user_id/);
});
