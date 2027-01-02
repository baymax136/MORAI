import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { createVoiceRelayRoute, measureRtcUpgrade } from '../lib/relay-client.mjs';

const stream = '/api/transcribe/stream?hold=1&voice3=1';
const host = { state: 'connected', transport: 'turn', activeRelayOrigin: 'wss://example.test', rttMs: 300 };

function trial() {
  let ms = 0, expire;
  const results = [];
  const probe = measureRtcUpgrade(7, value => results.push(value), {
    now: () => ms,
    schedule(fn) { expire = fn; return fn; },
    cancel() { expire = undefined; }
  });
  return { probe, results, advance(t) { ms = t; if (ms >= 1500) expire?.(); } };
}

test('试探直连时只接受同一探测的回音，快的直连可立即升级', () => {
  const { probe, results, advance } = trial();
  assert.equal(probe.pong(6, 'rtc'), false);
  advance(70);
  assert.equal(probe.pong(7, 'rtc'), true);
  assert.equal(probe.pong(7, 'relay'), false);
  advance(1500);
  assert.deepEqual(results, [{ useRtc: true, rtcMs: 70, relayMs: undefined }]);
});

test('相同主机的中继显著更快或直连超时时继续用中继', () => {
  for (const elapsed of [450, 1900]) {
    const { probe, results, advance } = trial();
    advance(90);
    probe.pong(7, 'relay');
    assert.equal(results.length, 0);
    advance(elapsed);
    probe.pong(7, 'rtc');
    assert.equal(results.length, 1);
    assert.equal(results[0].useRtc, false);
    assert.equal(results[0].relayMs, 90);
  }
});

test('中继更慢或丢失时采用已回复的直连，关闭后的迟到消息不能切换线路', () => {
  for (const delayed of [400, 1600]) {
    const { probe, results, advance } = trial();
    advance(300);
    probe.pong(7, 'rtc');
    assert.equal(results.length, 0);
    advance(delayed);
    probe.pong(7, 'relay');
    assert.equal(results.length, 1);
    assert.equal(results[0].useRtc, true);
  }
  const { probe, results, advance } = trial();
  probe.stop();
  assert.equal(probe.pong(7, 'rtc'), false);
  advance(1500);
  assert.equal(results.length, 0);
});

function fixture(options = {}) {
  let at = 0;
  const clients = [];
  const timers = new Map();
  const route = createVoiceRelayRoute((origin, failed) => {
    const client = {
      origin, failed, taken: false, closed: false, pings: 0,
      current: { state: 'connected', activeRelayOrigin: origin, transport: 'relay', rttMs: 90 },
      status: () => client.current,
      busy: () => client.taken,
      ensureConnected: async () => {},
      resume: async () => { client.pings++; },
      close: () => { client.closed = true; },
      ...options
    };
    clients.push(client);
    return client;
  }, {
    now: () => at,
    schedule(fn, delay) { timers.set(fn, at + delay); return fn; },
    cancel(fn) { timers.delete(fn); }
  });
  function tick(ms) {
    at += ms;
    for (const [fn, time] of [...timers]) {
      if (time <= at && timers.delete(fn)) fn();
    }
  }
  return { route, clients, tick, timers };
}

test('仅对慢速的已配对语音 3.0 直连或 TURN 流探测一次', async () => {
  const { route, clients } = fixture();
  for (const path of ['/api/stream?voice3=1', '/api/transcribe/stream', '/api/transcribe/stream?voice3=0']) {
    assert.equal(route.select(path, host), undefined);
  }
  for (const props of [{ rttMs: 159 }, { rttMs: null }, { transport: 'relay' },
    { state: 'reconnecting' }, { activeRelayOrigin: '' }]) {
    assert.equal(route.select(stream, { ...host, ...props }), undefined);
  }
  assert.equal(clients.length, 0);
  assert.equal(route.select(stream, host), undefined);
  assert.equal(route.select(stream, host), undefined);
  await flush();
  assert.equal(clients.length, 1);
  assert.equal(clients[0].pings, 1);
  assert.equal(clients[0].origin, host.activeRelayOrigin);
  assert.equal(route.select(stream, { ...host, transport: 'p2p' }), clients[0]);
  assert.deepEqual(route.status(), { rttMs: 90, inUse: false });
});

test('只有延迟同时改善 80 毫秒和 30% 且中继可用时才选备用线路', async () => {
  const { route, clients } = fixture();
  route.select(stream, host);
  await flush();
  const [client] = clients;
  assert.equal(route.select(stream, { ...host, rttMs: 160 }), undefined);
  client.current.rttMs = 211;
  assert.equal(route.select(stream, host), undefined);
  client.current.rttMs = 210;
  assert.equal(route.select(stream, host), client);
  for (const bad of [{ rttMs: 0 }, { transport: 'turn' }, { state: 'auth_error' },
    { activeRelayOrigin: 'wss://other.test' }]) {
    const good = client.current;
    client.current = { ...good, ...bad };
    assert.equal(route.select(stream, host), undefined);
    client.current = good;
  }
  assert.equal(route.select(stream, { ...host, activeRelayOrigin: 'wss://other.test' }), undefined);
  assert.equal(client.closed, true);
  await flush();
  assert.equal(clients.length, 2);
  assert.equal(clients[1].origin, 'wss://other.test');
});

test('正在听写时不重用或关闭线路，空闲超时后销毁', async () => {
  const { route, clients, tick, timers } = fixture();
  route.select(stream, host);
  await flush();
  const [client] = clients;
  client.taken = true;
  tick(45000);
  assert.equal(route.busy(), true);
  assert.equal(route.select(stream, host), undefined);
  assert.equal(client.closed, false);
  client.taken = false;
  tick(45000);
  assert.equal(client.closed, true);
  assert.equal(timers.size, 0);
  assert.equal(route.status(), undefined);
});

test('超时的握手进入冷却，迟到的成功或失败不会干扰新连接', async () => {
  const releases = [];
  const { route, clients, tick } = fixture({ ensureConnected: () => new Promise(r => releases.push(r)) });
  route.select(stream, host);
  tick(6500);
  assert.equal(clients[0].closed, true);
  tick(44999);
  route.select(stream, host);
  assert.equal(clients.length, 1);
  tick(1);
  route.select(stream, host);
  releases[1]();
  releases[0]();
  clients[0].failed();
  await flush();
  assert.equal(clients[0].pings, 0);
  assert.equal(route.select(stream, host), clients[1]);
  route.reset();
  assert.equal(clients[1].closed, true);
  assert.equal(route.status(), undefined);
});

test('认证失败和探测异常均使用主线路，主连接关闭后不保留旧探测', async () => {
  for (const options of [
    { ensureConnected: async () => { throw new Error('auth_error'); } },
    { resume: async () => { throw new Error('offline'); } },
    { status: () => ({ ...host, transport: 'relay', rttMs: null }) }
  ]) {
    const { route, clients, timers } = fixture(options);
    assert.equal(route.select(stream, host), undefined);
    await flush();
    assert.equal(clients[0].closed, true);
    assert.equal(route.select(stream, host), undefined);
    assert.equal(clients.length, 1);
    assert.equal(timers.size, 0);
    route.reset();
    route.select(stream, host);
    route.reset();
    await flush();
    assert.equal(clients[1].closed, true);
    assert.equal(timers.size, 0);
  }
});

test('共享中继严重拥堵时首句也能走同一主机的独立通道，普通中继保持原线路', async () => {
  const { route, clients, timers } = fixture();
  const congested = { ...host, transport: 'relay', rttMs: 2100 };
  assert.equal(await route.beforeOpen(stream, { ...congested, rttMs: 499 }), undefined);
  assert.equal(await route.beforeOpen('/api/terminal', congested), undefined);
  assert.equal(clients.length, 0);
  const selected = await route.beforeOpen(stream, congested);
  assert.equal(clients.length, 1);
  assert.equal(selected, clients[0]);
  assert.equal(selected.pings, 1);
  assert.equal(timers.size, 1);
  route.reset();
  assert.equal(timers.size, 0);
});

test('等待独立通道有上限，首句超时仍走原线路，迟到的探测只能用于下一句', async () => {
  let release;
  const { route, clients, tick } = fixture({ ensureConnected: () => new Promise(r => { release = r; }) });
  const slow = { ...host, rttMs: 16000 };
  const first = route.beforeOpen(stream, slow);
  tick(1100);
  assert.equal(await first, undefined);
  release();
  await flush();
  assert.equal(await route.beforeOpen(stream, slow), clients[0]);
  assert.equal(await route.beforeOpen(stream, { ...slow, rttMs: 80 }), undefined);
});

test('待测连接被关闭或替换时不能偷用下一台主机的测量结果', async () => {
  let release;
  const { route } = fixture({ ensureConnected: () => new Promise(r => { release = r; }) });
  const first = route.beforeOpen(stream, { ...host, rttMs: 2200 });
  const old = release;
  route.reset();
  route.select(stream, { ...host, activeRelayOrigin: 'wss://second.test' });
  release();
  await flush();
  old();
  assert.equal(await first, undefined);
});

test('旧心跳较快但本次开流前已堵塞，仍以本次实际等待下限比较', async () => {
  const delayed = { ...host, transport: 'relay', rttMs: 230, blocked: true };
  const { route, clients } = fixture();
  const child = await route.beforeOpen(stream, delayed);
  assert.equal(clients.length, 1);
  assert.equal(child, clients[0]);
  child.current.rttMs = 160;
  assert.equal(await route.beforeOpen(stream, delayed), undefined);
  assert.equal(await route.beforeOpen('/api/terminal', delayed), undefined);
  assert.equal(await route.beforeOpen(stream, { ...delayed, state: 'auth_error' }), undefined);
});

test('主连接刚恢复时，仅复用同一节点已选用且仍快速的语音通道', async () => {
  const { route, clients, tick } = fixture();
  const retry = { ...host, transport: 'relay', rttMs: null };
  route.select(stream, host);
  await flush();
  const [side] = clients;
  assert.equal(route.reusable(host.activeRelayOrigin), false);
  assert.equal(await route.beforeOpen(stream, retry), undefined);
  assert.equal(route.select(stream, host), side);
  assert.equal(route.reusable(host.activeRelayOrigin), true);
  assert.equal(route.reusable('wss://second.test'), false);
  assert.equal(await route.beforeOpen(stream, retry), side);
  for (const props of [{ state: 'auth_error' }, { state: 'reconnecting' },
    { activeRelayOrigin: 'wss://second.test' }, { rttMs: 80 }, { transport: 'p2p' }]) {
    assert.equal(await route.beforeOpen(stream, { ...retry, ...props }), undefined);
  }
  assert.equal(await route.beforeOpen('/api/terminal', retry), undefined);
  side.taken = true;
  assert.equal(await route.beforeOpen(stream, retry), undefined);
  side.taken = false;
  side.current.rttMs = 160;
  assert.equal(route.reusable(host.activeRelayOrigin), false);
  assert.equal(await route.beforeOpen(stream, retry), undefined);
  side.current.rttMs = 90;
  tick(44000);
  assert.equal(route.reusable(host.activeRelayOrigin), true);
  tick(1000);
  assert.equal(side.closed, true);
  assert.equal(route.reusable(host.activeRelayOrigin), false);
  assert.equal(clients.length, 1);
});
