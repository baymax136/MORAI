import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { makeBundle, readBundle } from '../desktop/update-bundle.mjs';
import { createUpdateSlots } from '../desktop/update-slots.mjs';
import { createDesktopUpdates } from '../desktop/update-controller.mjs';
import { createMobileLauncher, createMobileUpdates } from '../desktop/update-mobile.mjs';
import { androidReport, synchronizeAndroid } from '../public/configuration-updates.js';
import { apkName } from '../desktop/update-android.mjs';
import { loadPublisher } from '../desktop/update-publisher.mjs';
import { chunkSize, digestOf, parseGroup, resolveUpdateDevice, serveUpdatePeer } from '../desktop/update-channel.mjs';
import { bundleFile, readRecord, writeRecord } from '../desktop/update-storage.mjs';
import { loadOrCreateHostIdentity } from '../lib/relay-devices.mjs';
import { blockingWork, createLiveAssets } from '../lib/desktop-update-service.mjs';

const paths = ['server.mjs', 'assets/酱酱.mp3', 'build/icon.png', 'build/tray.ico', 'desktop/main.mjs',
  'desktop/preload.cjs', 'desktop/index.html', 'public/app.js', 'public/index.html', 'public/app.css', 'lib/cdp-core.mjs',
  'scripts/start-cdp.mjs', 'scripts/start-cdp-guard.mjs', 'scripts/start-shared.mjs'];
const pkg = { name: 'test', type: 'module', version: '0.1.31', desktopRuntime: 1, dependencies: { ws: '8' } };
const disk = (root, path, data) => {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
};
function example(t) {
  const root = mkdtempSync(join(tmpdir(), 'morai-test-update-'));
  const base = join(root, 'base'), source = join(root, 'source');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of [base, source]) {
    for (const path of paths) disk(dir, path, path.endsWith('.html') ? '<head></head>' : 'original');
    writeRecord(join(dir, 'package.json'), pkg);
    mkdirSync(join(dir, 'node_modules'));
  }
  const key = loadPublisher(join(root, 'publisher'));
  const pack = (build = 1, title = '本地修复') => makeBundle(source, paths, key.privateKey, { title, build });
  function slots(name) {
    const value = createUpdateSlots({ dir: join(root, name), base, temp: root });
    t.after(() => value.cleanup());
    return value;
  }
  return { root, source, base, key, pack, slots };
}

test('签名绑定发布者、数据、依赖和批次，拒绝篡改、重放、错版本及混入本地配置', t => {
  const { root, source, pack, key } = example(t);
  const trusted = key.trusted;
  const other = loadPublisher(join(root, 'another'));
  assert.equal(loadPublisher(join(root, 'publisher')).trusted, trusted);
  disk(source, 'public/secret', 'do not include');
  const bytes = pack(20);
  const bundle = readBundle(bytes, { trusted, pkg, unpack: true });
  assert.deepEqual(bundle.files.map(pair => pair[0]).sort(), [...paths].sort());
  assert.throws(() => readBundle(bytes, { trusted: other.trusted, pkg }), /未信任/);
  assert.throws(() => readBundle(bytes, { trusted, pkg, after: 20 }), /更高批次/);
  assert.throws(() => readBundle(bytes, { trusted, pkg: { ...pkg, version: '0.1.32' } }), /运行依赖/);
  assert.throws(() => readBundle(bytes, { trusted, pkg: { ...pkg, dependencies: {} } }), /运行依赖/);
  assert.throws(() => readBundle(bytes.subarray(0, 100), { trusted, pkg }));
  bytes[bytes.length - 1] ^= 1;
  assert.throws(() => readBundle(bytes, { trusted, pkg }), /校验失败/);
  assert.throws(() => bundleFile(root, '../test'), /标识无效/);
  assert.throws(() => parseGroup('MORAI-UPDATE-1.'), /邀请无效/);
});

test('CSS 与页面可热切换，校验失败不改旧路由，后台改动单独重启', t => {
  const { root, base, source, slots, key, pack } = example(t);
  const runtime = slots('live');
  assert.equal(runtime.inspect(pack(), key.trusted).kind, 'same');
  disk(source, 'public/app.css', 'body{background:blue}');
  const local = join(root, 'live');
  const routes = new Map([['/', 'public/index.html'], ['/settings', 'public/index.html'],
    ['/app.css', 'public/app.css'], ['/app.js', 'public/app.js']]);
  const files = new Map([...routes].map(([url, path]) => [url, { type: 'text', body: readFileSync(join(base, path)) }]));
  const assets = createLiveAssets(files, routes);
  const before = assets.revision();
  const a = runtime.stage(pack(), key.trusted, 'first');
  assert.equal(a.kind, 'style');
  const next = runtime.activate();
  assert.throws(() => assets.apply(local, 'bad', pkg));
  assert.deepEqual(assets.revision(), before);
  const after = assets.apply(local, 'first', pkg);
  runtime.confirm(next);
  assert.notEqual(after.style, before.style);
  assert.equal(after.page, before.page);
  assert.equal(files.get('/app.css').body.toString(), 'body{background:blue}');
  assert.equal(readFileSync(join(base, 'public/app.css'), 'utf8'), 'original');
  disk(source, 'public/app.js', 'export const foo = 2');
  assert.equal(runtime.inspect(pack(2), key.trusted).kind, 'page');
  disk(source, 'server.mjs', 'console.log(3)');
  assert.equal(runtime.inspect(pack(3), key.trusted).kind, 'service');
  disk(source, 'desktop/main.mjs', 'console.log(4)');
  assert.equal(runtime.inspect(pack(4), key.trusted).kind, 'desktop');
});

test('重启前保留上一版，新版中断自动回退，下一次启动重新验证包，正式版升级不加载旧修复', t => {
  const { key, slots, base, source, root, pack } = example(t);
  disk(source, 'desktop/main.mjs', 'export const build=1');
  const first = slots('pc');
  first.stage(pack(), key.trusted, 'A');
  const second = slots('pc');
  assert.equal(second.boot().trial.batch, 'A');
  second.confirm();
  disk(source, 'desktop/main.mjs', 'export const build=2');
  second.stage(pack(2), key.trusted, 'B');
  assert.equal(slots('pc').boot().trial.batch, 'B');
  const rolled = slots('pc').boot();
  assert.equal(rolled.active.batch, 'A');
  assert.equal(rolled.failure.batch, 'B');
  assert.equal(readFileSync(join(rolled.root, 'desktop/main.mjs'), 'utf8'), 'export const build=1');
  writeRecord(join(base, 'package.json'), { ...pkg, version: '0.1.32' });
  assert.equal(slots('pc').boot().root, base);
  writeRecord(join(base, 'package.json'), pkg);
  assert.equal(slots('pc').boot().root, base);
  writeRecord(join(root, 'pc', 'slots.json'), { version: pkg.version, active: rolled.active, floor: 1 });
  writeFileSync(bundleFile(join(root, 'pc'), rolled.active.id), 'changed');
  const invalid = slots('pc').boot();
  assert.equal(invalid.root, base);
  assert.match(invalid.failure.reason, /已变化/);
});

async function groupFixture(t) {
  const fixture = example(t);
  const { root, slots } = fixture;
  const hubDir = join(root, 'publisher');
  let now = 1000;
  const states = new Map();
  async function machine(name, options = {}) {
    const dataDir = join(root, name);
    await loadOrCreateHostIdentity(dataDir);
    writeRecord(join(dataDir, 'relay-config.json'), { enabled: true, relays: ['http://127.0.0.1:8080'],
      accessToken: 'mrk_testmachine_' + 'k'.repeat(32) });
    const state = states.get(name) || { id: randomUUID(), offsets: [], changed: 0, restarted: 0, quits: 0, installs: 0 };
    states.set(name, state);
    const runtime = slots(name);
    runtime.boot();
    const transport = {
      async send(group, body) {
        if (state.offline || body.offset === state.interruptAt && body.batch) throw Error('连接断开');
        if (body.batch) state.offsets.push(body.offset);
        return serveUpdatePeer(hubDir, state.id, { ...body, token: group.token }, now);
      }, close() {}
    };
    const client = createDesktopUpdates({
      dataDir, dir: dataDir, slots: runtime, version: pkg.version, name, platform: name, now: () => now, transport,
      busy: async (reserve, forced) => {
        if (!forced) return state.busy || '';
        state.forced = (state.forced || 0) + 1;
        state.reserved = reserve;
        return state.protected || '';
      }, healthy: () => true,
      installer: { async prepare(progress) { progress(80); return { version: '0.1.32' }; },
        async install() { state.installs++; }, async finish() { state.finished = true; } },
      async changePage() { state.changed++; },
      async switchService() { state.restarted++; if (state.fail) throw Error('新版未能启动'); },
      relaunch() { state.quits++; },
      ...options
    });
    t.after(() => client.close());
    return Object.assign(client, { state, runtime });
  }
  const hub = await machine('publisher');
  hub.enable();
  const invite = hub.invitation();
  assert.ok(!invite.includes('mrk_'));
  const peer = async name => { const pc = await machine(name); pc.enable(invite); return pc; };
  return { ...fixture, machine, hub, peer, advance: (ms = 25000) => { now += ms; } };
}

test('本机维护不分发更新，校验已信任源码和签名，保护忙碌任务，重启后确认同一批次', async t => {
  const { hub, root, pack, source, machine } = await groupFixture(t);
  await hub.tick();
  const reserve = async () => {};
  await assert.rejects(hub.maintain({ pack, reserve }), /信任源码/);
  hub.setSource(source);
  const create = async path => { assert.equal(path, source); return pack(); };
  assert.deepEqual(await hub.maintain({ pack: create, reserve }), { unchanged: true });
  disk(source, 'desktop/main.mjs', 'changed');
  await assert.rejects(hub.maintain({ pack: create, reserve() { throw Error('正在写入'); } }), /正在写入/);
  await assert.rejects(hub.maintain({ pack: async () => Buffer.from('broken'), reserve }));
  assert.equal(hub.runtime.snapshot().pending, undefined);
  assert.equal(hub.state.quits, 0);
  const { pending } = await hub.maintain({ pack: create, reserve });
  assert.ok(pending);
  assert.equal(hub.state.quits, 1);
  assert.equal(hub.runtime.snapshot().pending.batch, pending);
  hub.close();
  const next = await machine('publisher');
  await next.tick();
  assert.equal(next.runtime.snapshot().active.batch, pending);
  assert.equal(next.status().self.phase, 'idle');
  assert.equal(existsSync(join(root, 'publisher', 'offer.json')), false);
});

test('按设备名或 ID 单独更新 Mac，发起端和其他成员不收包，离线跨重启仍可接收', async t => {
  const { hub, root, source, pack, peer, machine, advance } = await groupFixture(t);
  const mac = await peer('BaymaxdeMini'), win = await peer('Windows');
  await Promise.all([hub.tick(), mac.tick(), win.tick()]);
  const { members } = hub.status();
  const target = resolveUpdateDevice(members, 'BaymaxdeMini');
  assert.equal(target.deviceId, mac.state.id);
  const same = members.map(row => ({ ...row, name: 'Mac' }));
  assert.throws(() => resolveUpdateDevice(same, 'Mac'), /同名/);
  assert.throws(() => resolveUpdateDevice(members, 'Baymax'), /未找到/);
  assert.equal(resolveUpdateDevice(same, mac.state.id).deviceId, mac.state.id);
  assert.throws(() => hub.publishTo(randomUUID()), /不在更新组/);
  assert.throws(() => hub.publishTo(mac.state.id, Buffer.from('broken')));
  mac.state.offline = true;
  disk(source, 'server.mjs', 'mac fix');
  const batch = hub.publishTo(target.deviceId, pack());
  const dir = join(root, 'publisher');
  const { token } = parseGroup(hub.invitation());
  assert.equal(existsSync(join(dir, 'offer.json')), false);
  assert.equal(existsSync(join(dir, 'job.json')), false);
  assert.equal(serveUpdatePeer(dir, win.state.id, { token, deviceId: mac.state.id, report: { name: 'BaymaxdeMini' } }).offer, null);
  assert.throws(() => serveUpdatePeer(dir, win.state.id, { token, batch, offset: 0 }), /批次/);
  hub.close();
  const next = await machine('publisher');
  advance(71000);
  await Promise.all([next.tick(), mac.tick(), win.tick()]);
  const queued = next.status().members.find(row => row.deviceId === mac.state.id);
  assert.equal(queued.online, false);
  assert.equal(queued.targetBatch, batch);
  mac.state.offline = false;
  mac.state.busy = '工作区正在转移';
  advance();
  await mac.tick();
  assert.equal(mac.status().self.phase, 'waiting');
  assert.equal(mac.state.restarted, 0);
  mac.state.busy = '';
  for (let i = 0; i < 3; i++) {
    advance();
    await Promise.all([next.tick(), mac.tick(), win.tick()]);
  }
  assert.equal(next.status().members.find(row => row.deviceId === mac.state.id).batch, batch);
  assert.deepEqual([mac.state.restarted, next.state.restarted, win.state.restarted], [1, 0, 0]);
  assert.equal(next.status().self.phase, 'idle');
  assert.equal(win.status().self.phase, 'idle');
  assert.deepEqual(win.state.offsets, []);
});

test('不同设备的单台批次互不覆盖，整组重试保留单台任务，新整组发布回收旧包', async t => {
  const { hub, root, source, pack, peer, advance } = await groupFixture(t);
  const mac = await peer('Mac'), win = await peer('Windows');
  await Promise.all([mac.tick(), win.tick()]);
  disk(source, 'public/app.css', 'shared');
  hub.publish(pack(1));
  await hub.tick();
  const shared = hub.status().self.batch;
  disk(source, 'public/app.css', 'mac');
  const one = hub.publishTo(mac.state.id, pack(2));
  const two = hub.publishTo(win.state.id);
  const dir = join(root, 'publisher');
  const file = bundleFile(dir, readRecord(join(dir, 'targets.json'))[mac.state.id].id);
  assert.equal(hub.status().self.batch, shared);
  hub.retry();
  assert.ok(existsSync(file));
  advance();
  await Promise.all([mac.tick(), win.tick(), hub.tick()]);
  assert.equal(mac.status().self.batch, one);
  assert.equal(mac.status().self.phase, 'done');
  assert.equal(win.status().self.batch, two);
  assert.equal(win.status().self.phase, 'waiting');
  assert.equal(hub.status().canForce, false);
  disk(source, 'public/app.css', 'back together');
  hub.publish(pack(3));
  assert.equal(existsSync(file), false);
  assert.ok(hub.status().members.every(row => !row.targetBatch));
  advance();
  await Promise.all([mac.tick(), win.tick(), hub.tick()]);
  assert.equal(mac.status().self.batch, hub.status().self.batch);
  assert.equal(win.status().self.batch, hub.status().self.batch);
  assert.equal(win.state.installs, 0);
  hub.publishTo(mac.state.id);
  hub.forget();
  assert.equal(existsSync(join(dir, 'targets.json')), false);
});

test('手机仅指定一台电脑，命令绑定设备与原批次，过期和缺少目标均拒绝', async t => {
  const { hub, root, source, pack, peer } = await groupFixture(t);
  const mac = await peer('Mac'), win = await peer('Windows');
  await Promise.all([mac.tick(), win.tick()]);
  hub.setMobile(true);
  hub.setSource(source);
  const service = createMobileUpdates({ dir: join(root, 'publisher') });
  const calls = [];
  const launcher = createMobileLauncher({ updates: hub, exchange: state => service.desktop(state),
    run(action, guard, id) { guard(); calls.push([action, id]); hub.publishTo(id, pack()); } });
  await launcher.tick();
  const status = () => service.publisher({ action: 'status' });
  const { group, batch, devices } = status();
  const { target } = devices.find(row => row.name === 'Mac');
  assert.ok(target);
  assert.ok(!JSON.stringify(devices).includes(mac.state.id));
  const command = { action: 'source-device', group, batch, target };
  for (const change of [{ target: undefined }, { target: mac.state.id }, { action: 'source' }, { action: 'retry' }]) {
    assert.throws(() => service.publisher({ ...command, ...change }));
  }
  service.publisher(command);
  await launcher.tick();
  await launcher.tick();
  assert.deepEqual(calls, [['source-device', mac.state.id]]);
  assert.equal(status().batch, batch);
  assert.ok(status().devices.find(row => row.name === 'Mac').targetBatch);
  assert.throws(() => service.publisher(command), /单台/);
  service.publisher({ ...command, target: status().devices.find(row => row.name === 'Mac').target });
  hub.publishTo(mac.state.id);
  await launcher.tick();
  await launcher.tick();
  assert.equal(calls.length, 1);
  assert.match(status().error, /未能发布/);
  assert.equal(hub.status().self.phase, 'idle');
});

test('单台 Android 只接收自己的 APK，其他手机不能按批次取包，旧版手机不会误收', async t => {
  const { hub, root, source } = await groupFixture(t);
  hub.setMobile(true);
  hub.setSource(source);
  const service = createMobileUpdates({ dir: join(root, 'publisher') });
  const group = hub.mobileGroup();
  service.desktop({ group, self: hub.status().self, targeting: true });
  const state = { phone: randomUUID(), version: '0.1.50', name: 'Phone', joined: true };
  const other = { ...state, phone: randomUUID(), name: 'Other' };
  service.publisher(androidReport(group, state, true, true));
  service.publisher(androidReport(group, other, true));
  const [phone, old] = hub.status().members;
  const bytes = randomBytes(48);
  const apk = { id: digestOf(bytes), size: bytes.length, version: '0.1.55', code: 55 };
  disk(source, 'release/android-update/' + apkName(apk.version), bytes);
  assert.throws(() => hub.publishTo(old.deviceId, undefined, apk), /Android/);
  const batch = hub.publishTo(phone.deviceId, undefined, apk);
  const status = phone => service.publisher({ action: 'status', group, phone });
  assert.equal(status(other.phone).phoneOffer, undefined);
  const data = status(state.phone);
  assert.equal(data.batch, '');
  assert.equal(data.android, null);
  assert.equal(data.phoneOffer.batch, batch);
  const block = { action: 'apk', group, batch, offset: 0, id: apk.id };
  assert.throws(() => service.publisher(block), /批次/);
  assert.throws(() => service.publisher({ ...block, phone: other.phone }), /批次/);
  const commands = [];
  await synchronizeAndroid({ data, active: () => true, idle: () => true, display() {},
    request: body => service.request(body), native: async (action, input) => {
      commands.push(action);
      assert.equal(input.batch, batch);
      if (action === 'write') assert.deepEqual(Buffer.from(input.chunk, 'base64'), bytes);
      return { ...state, batch, phase: action === 'sync' ? 'receiving' : 'done', offset: action === 'sync' ? 0 : bytes.length };
    } });
  assert.deepEqual(commands, ['sync', 'write']);
  assert.equal(hub.status().members.find(row => row.deviceId === phone.deviceId).phase, 'done');
  assert.equal(hub.status().self.phase, 'idle');
});

test('后台重启串行保留启动窗口，不与更新任务重叠', async t => {
  const { hub } = await groupFixture(t);
  await hub.tick();
  const { promise, resolve } = Promise.withResolvers();
  const calls = [];
  const restart = hub.maintain({ reserve: () => calls.push('reserve'), restart() { calls.push('restart'); return promise; } });
  await assert.rejects(hub.maintain({}), /处理更新/);
  assert.throws(() => hub.publish(), /处理更新/);
  resolve();
  await restart;
  assert.deepEqual(calls, ['reserve', 'restart']);
  hub.publish();
  await assert.rejects(hub.maintain({}), /处理更新/);
});

test('本机修复无法安排重启时撤回待启用批次，不影响下次正常启动', async t => {
  const { hub, machine, source, pack } = await groupFixture(t);
  hub.setSource(source);
  hub.close();
  disk(source, 'desktop/main.mjs', 'changed');
  const current = await machine('publisher', { relaunch() { throw Error('重启失败'); } });
  await current.tick();
  await assert.rejects(current.maintain({ pack: () => pack(), reserve() {} }), /重启失败/);
  assert.equal(current.runtime.snapshot().pending, undefined);
  assert.equal(current.runtime.snapshot().failure.reason, '重启失败');
  current.close();
  const next = await machine('publisher');
  assert.equal(next.runtime.snapshot().trial, undefined);
});

test('一台发起，两台接收，断点跨进程恢复，离线端补齐，重复点击不会重装', async t => {
  const { source, machine, hub, peer, advance, pack } = await groupFixture(t);
  const windows = await peer('Windows'), mac = await peer('Mac');
  await windows.tick();
  await mac.tick();
  assert.equal(hub.status().members.length, 2);
  assert.throws(() => hub.enable());
  disk(source, 'public/app.css', randomBytes(900000));
  hub.publish(pack());
  windows.state.interruptAt = chunkSize;
  mac.state.offline = true;
  advance();
  await Promise.all([hub.tick(), windows.tick(), mac.tick()]);
  assert.equal(hub.state.changed, 1);
  assert.deepEqual(windows.state.offsets, [0]);
  assert.match(mac.status().connection, /断开/);
  windows.close();
  const resumed = await machine('Windows');
  resumed.state.interruptAt = undefined;
  mac.state.offline = false;
  advance();
  await resumed.tick();
  await mac.tick();
  assert.equal(resumed.state.offsets[1], chunkSize);
  assert.equal(resumed.status().self.phase, 'done');
  assert.equal(mac.status().self.phase, 'done');
  await resumed.tick();
  await mac.tick();
  assert.deepEqual(hub.status().members.map(item => item.phase), ['done', 'done']);
  hub.retry();
  advance();
  await Promise.all([hub.tick(), resumed.tick(), mac.tick()]);
  assert.deepEqual([hub.state.changed, resumed.state.changed, mac.state.changed], [1, 1, 1]);
  advance(71000);
  assert.ok(hub.status().members.every(item => !item.online));
  mac.forget();
  assert.equal(mac.status().role, 'off');
});

test('正在工作不打断，确认空闲再次复核，服务启动失败可从发起端统一重试', async t => {
  const { hub, peer, source, pack, advance } = await groupFixture(t);
  const client = await peer('windows');
  disk(source, 'server.mjs', 'new service');
  hub.publish(pack());
  client.state.busy = '工作区正在传输';
  await client.tick();
  assert.match(client.status().self.detail, /工作区/);
  advance();
  client.state.busy = '';
  await client.tick();
  assert.equal(client.state.restarted, 0);
  advance();
  client.state.busy = '会话运行中';
  await client.tick();
  assert.equal(client.state.restarted, 0);
  client.state.busy = '';
  client.state.fail = true;
  advance();
  await client.tick();
  advance();
  await client.tick();
  assert.equal(client.status().self.phase, 'error');
  assert.equal(client.runtime.snapshot().active, undefined);
  hub.retry();
  client.state.fail = false;
  advance();
  await client.tick();
  advance();
  await client.tick();
  assert.equal(client.status().self.phase, 'done');
  assert.equal(client.state.restarted, 2);
});

test('强制更新只通知同批在线等待的设备，跳过空闲复查，离线成员可以单独强制本机', async t => {
  const { hub, peer, source, pack, advance } = await groupFixture(t);
  const pc = await peer('Windows'), mac = await peer('Mac');
  disk(source, 'server.mjs', 'new service');
  hub.publish(pack());
  const machines = [hub, pc, mac];
  for (const device of machines) device.state.busy = '电脑仍在使用';
  await Promise.all(machines.map(device => device.tick()));
  await Promise.all(machines.map(device => device.tick()));
  assert.ok(hub.status().members.every(row => row.phase === 'waiting'));
  const batch = hub.status().self.batch;
  const offsets = [...pc.state.offsets];
  advance(71000);
  await pc.tick();
  assert.throws(() => hub.force(randomUUID()), /批次/);
  hub.force(batch);
  assert.equal(hub.status().forcing, true);
  assert.throws(() => hub.force(batch), /等待/);
  await hub.tick();
  advance();
  await Promise.all([pc.tick(), mac.tick()]);
  assert.deepEqual(machines.map(device => device.state.restarted), [1, 1, 0]);
  assert.equal(hub.state.reserved, true);
  assert.equal(pc.state.reserved, true);
  assert.deepEqual(pc.state.offsets, offsets);
  assert.equal(mac.status().self.phase, 'waiting');
  assert.equal(mac.status().canForce, true);
  mac.force(batch);
  await mac.tick();
  assert.equal(mac.state.restarted, 1);
  await Promise.all([pc.tick(), mac.tick()]);
  assert.equal(hub.status().canForce, false);
  assert.equal(hub.status().forcing, false);
  assert.ok(hub.status().members.every(row => row.batch === batch && row.phase === 'done'));
});

test('发起端已完成仍可强制等待的成员，保护传输和备份，超时或换批次恢复空闲检查', async t => {
  const { hub, peer, source, pack, advance } = await groupFixture(t);
  const pc = await peer('Windows');
  disk(source, 'server.mjs', 'new service');
  hub.publish(pack());
  pc.state.busy = '会话运行中';
  await hub.tick();
  await pc.tick();
  advance();
  await hub.tick();
  await pc.tick();
  assert.equal(hub.status().self.phase, 'done');
  const batch = hub.status().self.batch;
  hub.force(batch);
  pc.state.protected = '工作区正在转移';
  advance();
  await pc.tick();
  assert.match(pc.status().self.detail, /工作区正在转移，暂不能强制更新/);
  assert.equal(pc.state.restarted, 0);
  pc.state.protected = '';
  advance(120001);
  await pc.tick();
  assert.match(pc.status().self.detail, /会话运行中/);
  assert.equal(pc.state.restarted, 0);
  hub.force(batch);
  hub.retry();
  advance();
  await pc.tick();
  assert.notEqual(pc.status().self.batch, batch);
  assert.equal(pc.state.restarted, 0);
  pc.state.protected = '配置正在备份';
  pc.force(pc.status().self.batch);
  await pc.tick();
  assert.match(pc.status().self.detail, /配置正在备份/);
  pc.state.protected = '';
  advance(5000);
  await pc.tick();
  assert.equal(pc.state.restarted, 1);
});

test('强制更新仍校验修复包，正式版仍需新版启动后才算完成', async t => {
  const { hub, source, pack, root } = await groupFixture(t);
  hub.state.busy = '正在使用';
  disk(source, 'server.mjs', 'new service');
  hub.publish(pack());
  await hub.tick();
  const dir = join(root, 'publisher');
  const { id, batch } = readRecord(join(dir, 'offer.json'));
  writeFileSync(bundleFile(dir, id), 'changed');
  hub.force(batch);
  await hub.tick();
  assert.equal(hub.status().self.phase, 'error');
  assert.match(hub.status().self.detail, /更新包已改变/);
  assert.equal(hub.state.restarted, 0);
  hub.publish();
  await hub.tick();
  assert.equal(hub.state.installs, 0);
  hub.force(hub.status().self.batch);
  await hub.tick();
  assert.equal(hub.state.installs, 1);
  assert.equal(hub.status().self.phase, 'installing');
  assert.equal(hub.status().canForce, false);
});

test('组内正式版必须等新版本启动才能报告成功，用户取消安装不会误报', async t => {
  const { hub, peer, machine, advance } = await groupFixture(t);
  const win = await peer('Windows'), mac = await peer('Mac');
  hub.publish();
  await win.tick();
  await mac.tick();
  advance();
  await win.tick();
  await mac.tick();
  assert.equal(win.state.installs, 1);
  assert.equal(win.status().self.phase, 'installing');
  win.close();
  mac.close();
  const newer = await machine('Windows', { version: '0.1.32' });
  const old = await machine('Mac');
  await newer.tick();
  await old.tick();
  assert.equal(newer.status().self.phase, 'done');
  assert.equal(newer.state.finished, true);
  assert.equal(old.status().self.phase, 'error');
  assert.match(old.status().self.detail, /新版/);
});

test('更新组邀请不带私钥或账号密钥，错误令牌和非法分块不能读取文件或改状态', async t => {
  const { hub, root, pack } = await groupFixture(t);
  const dir = join(root, 'publisher');
  const code = hub.invitation();
  const { token } = parseGroup(code);
  assert.equal(JSON.stringify(hub.status()).includes(token), false);
  assert.doesNotMatch(Buffer.from(code.split('.')[1], 'base64url').toString(), /privateKey|mrk_|PRIVATE KEY/);
  hub.publish(pack());
  const id = randomUUID();
  const { batch } = readRecord(join(dir, 'offer.json'));
  assert.throws(() => serveUpdatePeer(dir, id, { token: 'a'.repeat(64) }), /失效/);
  assert.throws(() => serveUpdatePeer(dir, id, { token, batch, offset: -1 }), /批次/);
  assert.throws(() => serveUpdatePeer(dir, id, { token, batch: '../../etc/passwd', offset: 0 }), /批次/);
  assert.ok(!existsSync(join(dir, 'members.json')));
  hub.forget();
  assert.throws(() => serveUpdatePeer(dir, id, { token }), /失效/);
});

test('待确认、传输、语音、终端及备份都会推迟自动重启，未读消息不会阻塞', () => {
  for (const key of ['copying', 'sending', 'terminal', 'recording', 'backup']) assert.ok(blockingWork({ [key]: true }));
  const status = name => blockingWork({ activities: [{ threads: [{ status: name }] }] });
  assert.ok(status('approval'));
  assert.ok(status('running'));
  assert.ok(status('question'));
  assert.equal(status('unread'), '');
  const kap = status => blockingWork({ activities: [{ threads: [{ status, restartSafe: true }] }] });
  assert.equal(kap('running'), '');
  assert.ok(kap('approval'));
  assert.ok(kap('question'));
});
