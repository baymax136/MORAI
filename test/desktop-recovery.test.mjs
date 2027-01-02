import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createDesktopRecovery } from '../lib/desktop-recovery.mjs';
import { createNearFieldGate, focusMicrophone, voiceConstraints } from '../public/voice-focus.js';

function fixture() {
  const events = [];
  const state = { time: 0, authorized: true, process: { pid: 21 }, busy: false };
  const client = {
    label: 'Codex', install: () => ({ desktopPath: '/fixture/Codex' }), tasks: () => state.busy,
    close: async pid => { events.push(['close', pid]); state.process = {}; },
    attach: info => events.push(['attach', info.pid])
  };
  const auth = () => state.authorized;
  const api = createDesktopRecovery({ codex: client, antigravity: { ...client, label: 'Antigravity' },
    doubao: { ...client, label: '豆包', close: undefined } }, {
    now: () => state.time, probe: () => state.process,
    verify: port => events.push(['verify', port]),
    launch: app => { events.push(['launch', app.desktopPath]); return { pid: 42 }; }
  });
  const prepare = (key = 'codex') => api.prepare(key, auth);
  const start = (plan, key = 'codex') => api.start(key, { token: plan.token, confirm: true }, auth);
  async function finish(job, key = 'codex') {
    for (let i = 0; i < 30 && job.state === 'working'; i++) await delay(10);
    return api.progress(key, job.job, auth);
  }
  return { events, state, api, auth, prepare, start, finish };
}

test('Codex 关闭全部窗口重启只启动一次，旧进程未退出不重复启动，普通重启不整理窗口', async () => {
  const events = [];
  const original = { pid: 1, port: 12345, ready: true, started: '10' };
  let proc = { ...original }, windows = ['a', 'b'], refuse = false, mixed, nextPid = 2;
  const counts = { codex: 1, work: 1, instant: 0 };
  const client = {
    label: 'Codex', install: () => ({ desktopPath: 'codex' }), tasks: () => false,
    restartWindows({ keys, startup, port, onPlan, modes }) {
      if (mixed && onPlan) onPlan(counts);
      if (mixed && (keys || startup)) assert.deepEqual(modes, counts);
      if (startup) { events.push(['startup', port]); return; }
      if (!keys) return [...windows];
      assert.deepEqual(keys, windows);
      events.push(['reduce', port]);
      windows = ['a'];
    },
    close(pid, _, hung) { events.push(['close', pid, hung]); if (!refuse) proc = {}; },
    attach(info) { events.push(['attach', info.pid]); }
  };
  const api = createDesktopRecovery({ codex: client, other: client }, {
    probe: () => proc, verify: port => assert.equal(port, original.port),
    launch(_, env, cdp) {
      events.push(['launch', cdp]);
      return { pid: nextPid, port: 12346 };
    }
  });
  const auth = () => true;
  const plan = (name = 'codex', intent = 'restart-all') => api.prepare(name, auth, intent);
  async function run(ticket, extra) {
    const job = api.start('codex', { token: ticket.token, confirm: true, ...extra }, auth);
    for (let n = 0; n < 20 && job.state === 'working'; n++) await delay(10);
    return job;
  }
  await assert.rejects(plan('other'), /CDP/);
  proc.ready = false;
  await assert.rejects(plan(), /CDP/);
  proc.ready = true;
  const ticket = await plan();
  assert.equal(ticket.windowCount, 2);
  assert.equal(ticket.keys, undefined);
  assert.deepEqual(events, []);
  assert.equal((await run(ticket)).state, 'connected');
  assert.deepEqual(events.splice(0), [['reduce',12345], ['close',1,false], ['launch',true], ['attach',2], ['startup',12346]]);
  proc = { ...original };
  refuse = true;
  assert.equal((await run(await plan())).state, 'failed');
  assert.deepEqual(events.splice(0), [['reduce',12345], ['close',1,false]]);
  refuse = false;
  assert.equal((await run(await plan('codex', 'restart'))).state, 'connected');
  assert.deepEqual(events.splice(0), [['close',1,false], ['launch',true], ['attach',2]]);
  proc = { ...original };
  windows = ['a', 'b'];
  mixed = true;
  const combined = await plan();
  assert.deepEqual(combined.modes, counts);
  assert.throws(() => api.start('codex', { token: combined.token, confirm: true }, auth), /Work 和 Instant/);
  assert.throws(() => api.start('codex', { token: combined.token, confirm: true, includeChatgpt: 1 }, auth), /Work 和 Instant/);
  assert.deepEqual(events, []);
  const done = await run(combined, { includeChatgpt: true });
  assert.equal(done.state, 'connected');
  assert.equal(done.phase, 'checking');
  assert.deepEqual(events.splice(0), [['reduce',12345], ['close',1,false], ['launch',true], ['attach',2], ['startup',12346]]);
  proc = { ...original };
  mixed = false;
  nextPid = original.pid;
  assert.match((await run(await plan())).error, /未能核实 Codex 新进程/);
  assert.deepEqual(events, [['reduce',12345], ['close',1,false], ['launch',true]]);
});

test('全部强制重启独立确认，忽略任务、草稿、弹窗和 CDP 离线，拒绝换进程及重复执行', async () => {
  let proc = { pid: 21, started: '10', ready: false }, allowed = true;
  const events = [];
  const client = {
    label: 'Codex', install: () => ({ desktopPath: '/fixture/Codex' }),
    tasks() { return true; },
    restartWindows() { throw Error('有草稿和待审批的弹窗'); },
    close(pid, current, hung, force) {
      events.push(['close', pid, hung, force]);
      proc = {};
    },
    attach(next) { events.push(['attach', next.pid]); }
  };
  const auth = () => allowed;
  const api = createDesktopRecovery({ codex: client, other: client }, {
    probe: () => proc,
    launch(_, env, cdp) { events.push(['launch', cdp]); return { pid: 42, port: 12345 }; }
  });
  const prepare = () => api.prepare('codex', auth, 'force-restart-all');
  const start = ticket => api.start('codex', { token: ticket.token, confirm: true }, auth, { forceRestartAll: true });
  const finish = async job => {
    for (let i = 0; i < 20 && job.state === 'working'; i++) await delay(10);
    return job;
  };
  await assert.rejects(api.prepare('other', auth, 'force-restart-all'), /Codex/);
  await assert.rejects(api.prepare('codex', auth, 'restart'), /任务/);
  const changed = await prepare();
  assert.equal(changed.forceRestartAll, true);
  assert.throws(() => api.start('codex', { token: changed.token, confirm: true }, auth), /单独确认/);
  allowed = false;
  assert.throws(() => start(changed), { status: 403 });
  allowed = true;
  proc = { ...proc, started: '11' };
  assert.equal((await finish(start(changed))).state, 'failed');
  assert.deepEqual(events, []);
  const force = await prepare();
  const job = start(force);
  assert.throws(() => start(force), /过期/);
  assert.equal((await finish(job)).state, 'connected');
  assert.deepEqual(events, [['close', 21, false, true], ['launch', true], ['attach', 42]]);
});

test('远程接入只对已授权的固定应用生效，确认一次且限时', async () => {
  const { events, state, api, auth, prepare, start, finish } = fixture();
  state.authorized = false;
  await assert.rejects(prepare(), { status: 403 });
  state.authorized = true;
  await assert.rejects(prepare('__proto__'), { status: 404 });
  const plan = await prepare();
  assert.equal(plan.action, 'restart');
  assert.throws(() => start(plan, 'antigravity'), /过期/);
  assert.throws(() => api.start('codex', { ...plan, confirm: true, pid: 1 }, auth), /过期/);
  assert.throws(() => api.start('codex', { token: plan.token }, auth), /过期/);
  state.time = 100000;
  assert.throws(() => start(plan), /过期/);
  const fresh = await prepare();
  const job = start(fresh);
  assert.throws(() => start(fresh), /过期/);
  assert.equal((await finish(job)).state, 'connected');
  assert.deepEqual(events, [['close', 21], ['launch', '/fixture/Codex'], ['attach', 42]]);
});

test('已开启端口先验归属并重连，未启动应用仅启动，托盘常驻应用不强退', async () => {
  const { state, events, prepare, start, finish } = fixture();
  await assert.rejects(prepare('doubao'), /托盘/);
  state.process = { pid: 23, port: 13451, ready: true };
  state.busy = true;
  const connect = await prepare('antigravity');
  assert.equal(connect.action, 'connect');
  await finish(start(connect, 'antigravity'), 'antigravity');
  state.process = {};
  const launch = await prepare('doubao');
  assert.equal(launch.action, 'start');
  await finish(start(launch, 'doubao'), 'doubao');
  assert.deepEqual(events, [['verify', 13451], ['attach', 23], ['launch', '/fixture/Codex'], ['attach', 42]]);
});

test('重新连接只复用确认时的 CDP 端口，变化后不重启也不接入', async () => {
  const { events, state, prepare, start, finish } = fixture();
  state.process = { pid: 21, port: 9222, ready: true };
  const plan = await prepare();
  state.process.port = 9444;
  const result = await finish(start(plan));
  assert.equal(result.state, 'failed');
  assert.match(result.error, /桌面状态已变化/);
  assert.deepEqual(events, []);
});

test('确认前后任务或主进程变化、管理权限失效都不能退出应用', async () => {
  const { events, state, prepare, start, finish } = fixture();
  state.busy = true;
  await assert.rejects(prepare(), /仍有任务/);
  state.busy = false;
  const plan = await prepare();
  state.busy = true;
  assert.equal((await finish(start(plan))).state, 'failed');
  state.busy = false;
  const changed = await prepare();
  state.process = { pid: 33 };
  assert.equal((await finish(start(changed))).state, 'failed');
  const next = await prepare();
  state.authorized = false;
  assert.throws(() => start(next), { status: 403 });
  assert.deepEqual(events, []);
});

test('近讲保留近距离音量并压低远距离声音，不可用时回退原麦克风', async () => {
  const rate = 16000;
  const signal = amp => Float32Array.from({ length: rate }, (_, i) => amp * Math.sin(2 * Math.PI * i * 440 / rate));
  function measure(mode, level) {
    const gate = createNearFieldGate(rate, mode);
    const output = new Float32Array(rate);
    gate(signal(level), output);
    return Math.max(...output);
  }
  assert.ok(measure('near', 0.02) > 0.018);
  assert.ok(measure('strong', 0.02) < 0.001);
  assert.ok(measure('strong', 0.15) > 0.14);
  assert.ok(measure('near', 0.003) < 0.001);
  assert.equal(voiceConstraints('standard').audio.autoGainControl, true);
  assert.equal(voiceConstraints('near').audio.autoGainControl, false);
  const mic = {};
  const fallback = await focusMicrophone(mic, 'strong');
  assert.equal(fallback.stream, mic);
  assert.equal(fallback.fallback, true);
  fallback.dispose();
});
