import test from 'node:test';
import assert from 'node:assert/strict';
import { createDesktopBindings } from '../lib/desktop-bindings.mjs';
import { installDesktopWindows } from '../public/desktop-windows.js';

test('手机连点同一会话只请求一次，改选只激活最后一条，受阻时保留历史且不弹选窗框', async t => {
  t.mock.method(globalThis, 'setInterval', () => 0);
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem() {}, setItem() {} } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
    else delete globalThis.localStorage;
  });
  const calls = [], activations = [];
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const manager = installDesktopWindows({
    android: true, active: () => 'codex', token: () => 'b'.repeat(32),
    host: () => ({ id: 'pc', capabilities: { desktopBindings: true, desktopWindowReuse: true, cdp: true } }),
    warn: assert.fail, busy: () => false, showSheet: () => assert.fail('不应弹出选窗框'),
    activate: (kind, thread, options) => activations.push([kind, thread, !!options.readOnly, options.reason]),
    async api(path, body) {
      calls.push([body.action, body.key, body.thread]);
      if (body.thread === 'A') {
        started.resolve();
        await resume.promise;
      }
      if (body.thread === 'D') throw Error('窗口有草稿');
      return { id: 'test', temporary: true, number: '1' };
    }
  });
  const first = manager.enter('codex', 'A');
  assert.equal(manager.enter('codex', 'A'), first);
  await started.promise;
  const middle = manager.enter('codex', 'B');
  const last = manager.enter('codex', 'C');
  resume.resolve();
  await Promise.all([first, middle, last]);
  await manager.enter('codex', 'D');
  assert.deepEqual(calls, ['A', 'C', 'D'].map(id => ['bind', 'auto', id]));
  assert.deepEqual(activations, [['codex', 'C', false, undefined], ['codex', 'D', true, '窗口有草稿']]);
});

function setup() {
  let clock = 1;
  const windows = [];
  const add = mode => {
    const page = { state: { key: String(windows.length), mode, number: 'win' + windows.length, visible: true },
      async evaluate(fn, update) {
        if (!update) return this.data;
        if (update.previous !== this.data?.id) return false;
        this.data = structuredClone(update.next);
        return true;
      },
      isClosed: () => !windows.includes(page),
      async bringToFront() { this.raised = true; }
    };
    windows.push(page);
    return page;
  };
  let registry;
  const restart = () => {
    registry = createDesktopBindings({
      pages: async () => { await Promise.all(windows.map(registry.restore)); return windows.slice(); },
      describe: async page => page.state, create: async mode => add(mode), now: () => clock,
      switchClient: async (page, client, guard) => {
        guard();
        if (page.fail) throw Error('桌面未确认切换');
        Object.assign(page.state, { mode: client, thread: undefined, reason: '', running: false });
      },
      close: async page => windows.splice(windows.indexOf(page), 1)
    });
    return registry;
  };
  restart();
  const device = 'b'.repeat(32);
  function call(action, body = {}, user = 'phone') {
    return registry.request(user, { client: 'codex', device, action, ...body }, () => true);
  }
  function run(pin, task, user = 'phone') {
    return registry.run([pin.mode, device, pin.id].join('.'), user, pin.mode === 'codex' ? 'codex' : 'chatgpt', task);
  }
  return { add, call, restart, run, windows, get registry() { return registry; }, tick() { clock += 16 * 60_000; } };
}

test('弹窗截图不阻塞切换，模式变化或窗口租约过期后不返回旧画面', async () => {
  const f = setup();
  const bind = client => f.call('bind', { client, key: 'auto', singleWindow: true, temporary: true });
  const observe = (pin, task) => f.registry.run([pin.mode, 'b'.repeat(32), pin.id].join('.'),
    'phone', pin.mode === 'codex' ? 'codex' : 'chatgpt', task, { observe: true });
  const first = await bind('codex');
  let next;
  await assert.rejects(observe(first, async () => {
    next = await bind('instant');
    return 'old';
  }), { code: 'WINDOW_BINDING_CHANGED' });
  assert.equal(next.number, first.number);
  assert.equal(await observe(next, async () => 'current'), 'current');
  await assert.rejects(observe(next, async () => f.tick()), { code: 'WINDOW_BINDING_CHANGED' });
});

test('旧版页面的固定绑定仍按模式隔离，刷新服务后恢复，临时指定不会替换原窗口', async () => {
  const f = setup();
  const fixed = [];
  for (const client of ['codex', 'work', 'instant']) fixed.push(await f.call('bind', { key: 'new', client }));
  const temp = await f.call('bind', { temporary: true, key: 'new' });
  assert.equal(new Set([...fixed, temp].map(w => w.number)).size, 4);
  const state = await f.call('list');
  assert.deepEqual(state.windows.map(w => w.mine), [true,false,false,true]);
  assert(!JSON.stringify(state).includes(fixed[0].id));
  await assert.rejects(f.run(fixed[0], () => assert.fail(), 'another'), {code:'WINDOW_BINDING_CHANGED'});
  await assert.rejects(f.call('resume', {id:fixed[1].id, client:'instant'}), {status:410});
  f.restart();
  await Promise.all([...fixed, temp].map((pin, i) => f.run(pin, async () => {
    await Promise.resolve();
    assert.equal(f.registry.current().page, f.windows[i]);
    f.registry.check(f.windows[i]);
    assert.throws(() => f.registry.check(f.windows[(i+1)%4]));
  })));
  assert.throws(() => f.registry.check(f.windows[0]));
  f.tick();
  await assert.rejects(f.run(temp, () => assert.fail()), {code:'WINDOW_BINDING_CHANGED'});
  assert.equal((await f.call('resume', {id:fixed[0].id})).number, fixed[0].number);
  const change = await f.call('bind', {key:'new'});
  assert.equal(f.registry.claim(f.windows[0]),null);
  await assert.rejects(f.run(fixed[0], () => assert.fail()),{code:'WINDOW_BINDING_CHANGED'});
  f.windows.pop();
  await assert.rejects(f.call('resume', {id:change.id}), {status:410});
});

test('同一终端切换三个模式只用一个窗口，操作中不换模式，过期请求不能跟随', async () => {
  const f = setup();
  const bind = (client, options = {}) => f.call('bind', { singleWindow: true, client, temporary: true, key: 'auto', ...options });
  const codex = await bind('codex', { temporary: false, key: 'new' });
  const page = f.windows[0];
  const state = page.state;
  Object.assign(state, { thread: 'A', running: true, navigable: true, reason: '正在运行' });
  assert.equal((await bind('codex', { thread: 'B' })).id, codex.id);
  await f.run(codex, async () => {
    await assert.rejects(bind('work'), /窗口操作结束/);
    assert.equal(f.registry.current().page, page);
  });
  Object.assign(state, { navigable: false, reason: '有待处理的弹窗或审批' });
  await assert.rejects(bind('instant'), /审批/);
  await assert.rejects(bind('codex', { thread: 'B' }), /审批/);
  assert.equal(f.windows.length, 1);
  Object.assign(state, { navigable: true, reason: '', draft: true });
  const withDraft = await bind('codex', { thread: 'B' });
  assert.equal(withDraft.id, codex.id);
  await assert.rejects(f.call('close', { ...withDraft, client: 'codex', singleWindow: true }), /已保留原窗口/);
  page.fail = true;
  await assert.rejects(bind('work'), /未确认切换/);
  page.fail = false;
  assert.equal(f.registry.claim(page).id, codex.id);
  const work = await bind('work');
  assert.equal(work.number, codex.number);
  assert(!work.temporary);
  await assert.rejects(f.run(codex, assert.fail), { code: 'WINDOW_BINDING_CHANGED' });
  await assert.rejects(bind('codex', { thread: 'A', followOnly: true }), { status: 409 });
  assert.equal(f.registry.claim(page).client, 'work');
  f.restart();
  const instant = await bind('instant');
  assert.equal(instant.number, work.number);
  assert.equal(instant.mode, 'instant');
  await assert.rejects(f.run(work, assert.fail), { status: 409 });
  await assert.rejects(f.run({ ...instant, mode: 'work' }, assert.fail), { status: 409 });
  await f.run(instant, async () => assert.equal(f.registry.current().page, page));
  const back = await bind('codex', { thread: 'A' });
  assert.equal(back.number, codex.number);
  assert.notEqual(back.id, codex.id);
  await assert.rejects(f.run(codex, assert.fail), { code: 'WINDOW_BINDING_CHANGED' });
  await assert.rejects(bind('codex', { key: 'new' }), /解除绑定/);
  assert.equal(f.windows.length, 1);
  const another = await bind('codex', { device: 'c'.repeat(32) });
  assert.notEqual(another.number, back.number);
  assert.equal(f.windows.length, 2);
});

test('升级保留原固定窗口，旧的临时和跨模式绑定只解除本终端的，不关闭桌面窗口', async () => {
  const f = setup();
  const device = 'b'.repeat(32);
  const first = await f.call('bind', { key: 'new' });
  const tmp = await f.call('bind', { key: 'new', temporary: true });
  const work = await f.call('bind', { key: 'new', client: 'work', device: 'a'.repeat(32) });
  const other = await f.call('bind', { key: 'new', client: 'instant' }, 'other');
  const keep = await f.call('bind', { singleWindow: true, key: 'auto', preferred: first.id, temporary: true,
    legacy: [first, tmp, work, other].map(pin => ({ client: pin.mode, id: pin.id, device: pin === work ? 'a'.repeat(32) : device })) });
  assert.equal(keep.number, first.number);
  assert(!keep.temporary);
  assert.equal(f.windows.length, 4);
  assert.deepEqual(f.windows.map(p => f.registry.claim(p)?.id), [keep.id, undefined, undefined, other.id]);
});

test('新版手机和网页跨模式共用身份，刷新恢复同一个窗口，切换电脑隔离绑定', async t => {
  t.mock.method(globalThis, 'setInterval', () => 0);
  let serial = 0;
  for (const android of [true, false]) {
    const storage = new Map();
    const globals = { [android ? 'localStorage' : 'sessionStorage']: {
      getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)
    }, window: {} };
    for (const [key, value] of Object.entries(globals)) {
      const old = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, value });
      t.after(() => {
        if (old) Object.defineProperty(globalThis, key, old);
        else delete globalThis[key];
      });
    }
    const f = setup();
    let host = 'pc', active = 'codex';
    const requests = [];
    const manager = () => installDesktopWindows({ android, token: () => (++serial).toString(16).padStart(32, '0'),
      host: () => ({ id: host, capabilities: { cdp: true, desktopBindings: true, desktopSingleWindow: true } }),
      active: () => active, activate: kind => { active = kind; }, busy: () => false, warn: assert.fail,
      api: (path, body) => { requests.push(body); return f.call(body.action, body); } });
    const first = manager();
    await first.enter('codex', 'A');
    const token = first.terminal();
    await first.enter('instant');
    await first.enter('work');
    assert(first.bound('work'));
    assert(!first.bound('codex'));
    assert.match(first.header('/api/chatgpt/model'), /^work\./);
    const reopened = manager();
    assert.equal(reopened.terminal(), token);
    await reopened.enter('codex', 'B');
    assert.equal(new Set(requests.map(r => r.device)).size, 1);
    assert(requests.every(r => r.device !== token && r.singleWindow && r.windowClient === token));
    assert.equal(f.windows.length, 1);
    host = 'pc2';
    await reopened.enter('codex', 'B');
    assert.notEqual(reopened.terminal(), token);
    assert.equal(f.windows.length, 2);
  }
});

test('窗口列表变化、弹窗、错模式与另一个终端占用都会阻止接管，自动分配只选空闲窗口', async () => {
  const f = setup();
  const draft = f.add('codex');
  draft.state.reason='有待处理的弹窗';
  f.add('work');
  const free = f.add('codex');
  const {windows} = await f.call('list');
  await f.call('locate',{key:windows[2].key});
  assert(free.raised);
  for (const key of [windows[0].key, windows[1].key, '0', free.state.number]) {
    await assert.rejects(f.call('bind',{key}), {status:409});
  }
  free.state.thread = 'changed';
  await assert.rejects(f.call('bind',{key:windows[2].key}), {status:409});
  const picked = await f.call('bind',{key:'auto',temporary:true});
  assert.equal(picked.number,free.state.number);
  const next = (await f.call('list')).windows[2];
  await assert.rejects(f.call('bind',{key:next.key},'other'), {status:409});
  const another = await f.call('bind',{key:'auto'},'other');
  assert.notEqual(another.number,picked.number);
  assert(another.dedicated);
  await assert.rejects(f.call('close',{...picked,client:'codex'}), {status:409});
  assert.equal(f.windows.length,4);
});

test('自动连接先跟随已有目标，再复用隐藏空窗，重复点选不会增开或改掉固定窗口', async () => {
  const f = setup();
  const fixed = await f.call('bind', { key: 'new' });
  const home = f.windows[0];
  Object.assign(home.state, { thread: 'first', running: true, reason: '正在运行', follow: true });
  const hidden = f.add('codex');
  Object.assign(hidden.state, { visible: false });
  const active = f.add('codex');
  Object.assign(active.state, { thread: 'second', running: true, visible: false, reason: '正在运行', follow: true });
  const open = thread => f.call('bind', { key: 'auto', temporary: true, preferred: fixed.id, thread });
  const other = await open('second');
  assert.equal(other.number, active.state.number);
  for (let i = 0; i < 5; i++) assert.equal((await open('second')).id, other.id);
  assert.equal((await open('first')).id, fixed.id);
  const third = await open('third');
  assert.equal(third.number, hidden.state.number);
  assert.equal((await open('third')).id, third.id);
  assert.equal(f.windows.length, 3);
  assert.equal(f.registry.claim(home).id, fixed.id);
  const peer = await f.call('bind', { key: 'auto', temporary: true, thread: 'first' }, 'other');
  assert.notEqual(peer.id, fixed.id);
  assert.equal(peer.dedicated, true);
  assert.equal(f.windows.length, 4);
  assert.equal(f.registry.claim(home).id, fixed.id);
  assert.equal(f.registry.claim(hidden).id, third.id);
});

test('两个终端可以打开同一条 Codex 会话，只绑定各自的窗口，重连和改选互不影响', async () => {
  const f = setup();
  const first = f.add('codex');
  first.state.thread = 'shared';
  const open = (user, thread, extra) => f.call('bind', {
    client: 'codex', key: 'auto', singleWindow: true, temporary: true, thread, ...extra
  }, user);
  const a = await open('phone', 'shared');
  const b = await open('browser', 'shared');
  assert.notEqual(a.id, b.id);
  assert.equal(f.windows.length, 2);
  assert.equal(f.registry.claim(first).id, a.id);
  await assert.rejects(f.run(a, () => {}, 'browser'), { status: 409 });
  f.windows[1].state.thread = 'shared';
  for (const [owner, pin] of [['browser', b], ['phone', a]]) {
    assert.equal((await open(owner, 'shared', { followOnly: true })).id, pin.id);
    assert.equal((await open(owner, 'next')).id, pin.id);
    assert.equal((await open(owner, 'shared')).id, pin.id);
  }
  assert.equal(f.windows.length, 2);
});

test('待处理窗口的同一目标不新开副本，已有空白窗口在数量上限也可复用', async () => {
  const f = setup();
  const request = () => f.call('bind', { key: 'auto', temporary: true, thread: 'target' });
  const target = f.add('codex');
  Object.assign(target.state, { thread: 'target', reason: '窗口待处理' });
  await assert.rejects(request(), { status: 409 });
  assert.equal(f.windows.length, 1);
  target.state.thread = 'other';
  for (let i = 0; i < 18; i++) f.add('work');
  const hidden = f.add('codex');
  hidden.state.visible = false;
  assert.equal((await request()).number, hidden.state.number);
  assert.equal(f.windows.length, 20);
});

test('后台重连只跟随已打开的同一条会话，窗口关闭、切换或有弹窗时绝不新建或挪用', async () => {
  const f = setup();
  const request = thread => f.call('bind', { key: 'auto', temporary: true, followOnly: true, thread });
  await assert.rejects(request(''), { status: 400 });
  await assert.rejects(request('target'), { status: 409 });
  assert.equal(f.windows.length, 0);
  const free = f.add('codex');
  const page = f.add('codex');
  Object.assign(page.state, { thread: 'target', reason: '窗口待处理' });
  await assert.rejects(request('target'), { status: 409, retryWindow: true, message: '电脑窗口正在加载或有待处理的弹窗。' });
  page.state.thread = 'different';
  await assert.rejects(request('target'), { status: 409 });
  assert.equal(f.registry.claim(free), null);
  Object.assign(page.state, { thread: 'target', reason: '' });
  const pin = await request('target');
  assert.equal(pin.number, page.state.number);
  await assert.rejects(f.call('bind', { key: 'auto', temporary: true, followOnly: true, thread: 'target' }, 'other'),
    { status: 409, retryWindow: true, message: '原窗口未连接，重新打开会话后可继续发送。' });
  assert.equal(f.registry.claim(page).id, pin.id);
  assert.equal(f.windows.length, 2);
});

test('应用在固定响应保存前退出后，只允许原持有者恢复同一会话，有草稿也可以重连', async () => {
  const f = setup();
  const pin = await f.call('bind', { key: 'new' });
  const page = f.windows[0];
  page.state.thread = 'target';
  const open = { key: 'auto', temporary: true, thread: 'target', followOnly: true };
  f.restart();
  await assert.rejects(f.call('bind', open, 'another'), { status: 409 });
  await assert.rejects(f.call('bind', { ...open, device: 'c'.repeat(32) }), { status: 409 });
  await assert.rejects(f.call('bind', { ...open, thread: 'different' }), { status: 409 });
  page.state.draft = true;
  const resumed = await f.call('bind', open);
  assert.equal(resumed.id, pin.id);
  assert(!resumed.temporary);
  assert.equal(f.windows.length, 1);
});

test('手动从固定改回自动时仍沿用原空闲窗口', async () => {
  const f = setup();
  const fixed = await f.call('bind', { key: 'new' });
  const automatic = await f.call('bind', { key: 'auto', temporary: true, replaceFixed: fixed.id });
  assert.equal(automatic.number, fixed.number);
  assert(automatic.temporary);
  assert.equal(f.windows.length, 1);
  await assert.rejects(f.call('resume', { id: fixed.id }), { status: 410 });
});

test('自动分配不会在同一个窗口未就绪时反复派发新建命令', async () => {
  const f = setup();
  const request = () => f.call('bind', { key: 'auto', temporary: true, thread: 'same' });
  const first = await request();
  assert(first.dedicated);
  f.windows[0].state.reason = '窗口待处理';
  for (let i = 0; i < 4; i++) await assert.rejects(request(), { status: 409 });
  assert.equal(f.windows.length, 1);
  f.windows[0].state.reason = '';
  assert.equal((await request()).id, first.id);
});

test('在同一个专属窗口切换每次询问与固定模式，旧请求不会跟随', async () => {
  const f = setup();
  const first = await f.call('bind', { key: 'new' });
  const ask = await f.call('bind', { key: first.key, temporary: true });
  assert(ask.temporary && ask.dedicated);
  assert.equal(ask.number, first.number);
  await assert.rejects(f.run(first, () => assert.fail()), { code: 'WINDOW_BINDING_CHANGED' });
  const fixed = await f.call('bind', { key: ask.key });
  assert(!fixed.temporary && fixed.dedicated);
  assert.equal(f.windows.length, 1);
  f.tick();
  await f.run(fixed, () => assert.equal(f.registry.current().page, f.windows[0]));
});

test('发送中不能解除、重绑或关闭，关闭专属窗口前复查，排队回调不能跟到新窗口', async () => {
  const f=setup();
  const pin=await f.call('bind',{key:'new'});
  let resume;
  await f.run(pin, async () => {
    resume=f.registry.current().resume;
    await assert.rejects(f.call('release', {id:pin.id}), {status:409});
    await assert.rejects(f.call('bind', {key:'new'}), {status:409});
    await assert.rejects(f.call('close',pin), {status:409});
  });
  f.windows[0].state.reason='正在运行';
  await assert.rejects(f.call('close',pin),{status:409});
  f.windows[0].state.reason='';
  const latest=await f.call('resume',{id:pin.id});
  await f.call('close',latest);
  assert.equal(f.windows.length,0);
  await f.call('bind',{key:'new'});
  await assert.rejects(resume(()=>assert.fail()),{code:'WINDOW_BINDING_CHANGED'});
});
