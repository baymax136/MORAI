import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createCodexDrafts } from '../lib/codex-drafts.mjs';
import { createCodexWindowClients } from '../lib/cdp-desktop.mjs';

function stream() {
  const res = new EventEmitter();
  res.events = [];
  res.write = event => {
    assert.ok(event.startsWith('event: draft\ndata: '));
    res.events.push(JSON.parse(event.split('data: ')[1]));
  };
  return res;
}

test('草稿仅推送给同一会话中仍获授权的订阅，背压过后只发送最新版本', () => {
  const drafts = createCodexDrafts();
  const phone = stream(), web = stream(), other = stream();
  let authorized = true;
  const read = response => drafts.subscribe('same', response, () => authorized);
  const blank = read(phone);
  drafts.subscribe('other', other, () => true);
  const first = drafts.update('same', phone, { text: '草稿\n第一行', base: blank.revision });
  assert.deepEqual(read(web), first);
  web.writableNeedDrain = true;
  const second = drafts.update('same', phone, { text: '第二行', base: first.revision });
  const third = drafts.update('same', phone, { text: '第三行', base: second.revision });
  assert.deepEqual(web.events, []);
  web.writableNeedDrain = false;
  web.emit('drain');
  assert.deepEqual(web.events, [third]);
  const stale = drafts.update('same', web, { text: '', base: second.revision });
  assert.deepEqual(stale, { ...third, conflict: true });
  assert.deepEqual(phone.events, []);
  const clear = drafts.update('same', web, { text: '', base: third.revision });
  assert.deepEqual(phone.events, [clear]);
  authorized = false;
  const next = drafts.update('same', web, { text: '手机已断开', base: clear.revision });
  authorized = true;
  phone.emit('close');
  drafts.update('same', web, { text: '重新接入前', base: next.revision });
  assert.deepEqual(phone.events, [clear]);
  assert.deepEqual(other.events, []);
});

test('新订阅替代旧连接，迟到的窗口标识不能读写另一条会话的草稿', () => {
  const clients = createCodexWindowClients();
  const first = stream(), next = stream();
  const a = 'a'.repeat(32), b = 'b'.repeat(32);
  let authorized = true;
  const draftAccess = () => authorized;
  clients.watch('phone', 'one', first, { stream: a, draftAccess });
  assert.equal(clients.subscription('phone', 'one', a), first);
  assert.equal(clients.subscription('phone', 'one'), undefined);
  clients.watch('phone', 'two', next, { stream: b, draftAccess });
  first.emit('close');
  assert.equal(clients.subscription('phone', 'one', a), undefined);
  assert.equal(clients.subscription('phone', 'two', a), undefined);
  assert.equal(clients.subscription('web', 'two', b), undefined);
  assert.equal(clients.subscription('phone', 'two', b), next);
  authorized = false;
  assert.equal(clients.subscription('phone', 'two', b), undefined);
  next.emit('close');
  assert.equal(clients.subscription('phone', 'two', b), undefined);
});

test('共享草稿限制长度、数量和保留时间，过期的修改不能覆盖新草稿', () => {
  let time = 0;
  const drafts = createCodexDrafts({ now: () => time, limit: 2 });
  const phone = stream();
  const read = id => drafts.subscribe(id, phone, () => true);
  assert.throws(() => drafts.update('a', phone, { text: '字'.repeat(6001), base: 0 }), { status: 400 });
  assert.throws(() => drafts.update('a', phone, { text: '旧输入' }), { status: 400 });
  for (const id of ['a', 'b', 'c']) drafts.update(id, phone, { text: id, base: 0 });
  assert.equal(read('a').text, '');
  const old = read('b');
  time += 24 * 60 * 60_000;
  assert.equal(read('b').text, '');
  const fresh = drafts.update('b', phone, { text: '新内容', base: 0 });
  assert.equal(drafts.update('b', phone, { text: '', base: old.revision }).conflict, true);
  assert.deepEqual(read('b'), fresh);
});
