import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { createMobileLauncher, createMobileUpdates, mobileGroup } from '../desktop/update-mobile.mjs';
import { digestOf, makeOffer, serveUpdatePeer } from '../desktop/update-channel.mjs';
import { androidChunk, apkBlock, apkName, stagedAndroid } from '../desktop/update-android.mjs';
import { readRecord, writeRecord } from '../desktop/update-storage.mjs';
import { androidReport, deviceStatus, synchronizeAndroid } from '../public/configuration-updates.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'morai-mobile-qa-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let time = Date.now();
  const config = { role: 'publisher', token: randomBytes(32).toString('hex'), hostId: 'publisher',
    trusted: 'a'.repeat(64), hostPublicKey: 'b'.repeat(87), mobile: true, source: dir };
  const group = mobileGroup(config);
  const configFile = join(dir, 'group.json');
  const offerFile = join(dir, 'offer.json');
  const members = join(dir, 'members.json');
  writeRecord(configFile, config);
  const service = createMobileUpdates({ dir, now: () => time });
  const self = { name: 'Baymax', platform: 'Windows', phase: 'idle', batch: '' };
  const now = () => time;
  const view = { role: 'publisher', self, source: dir, mobile: true, active: false };
  const calls = [];
  const launcher = createMobileLauncher({
    now, updates: { status: () => ({ ...view }), mobileGroup: () => group },
    exchange: message => service.desktop(message),
    run: async (action, guard, batch) => {
      guard();
      calls.push(action);
      if (action === 'force') {
        assert.equal(batch, self.batch);
        return;
      }
      const offer = makeOffer({ bytes: action === 'source' ? Buffer.from('test') : null, title: '手机更新' });
      writeRecord(offerFile, offer);
      self.batch = offer.batch;
    }
  });
  return { dir, group, config, configFile, offerFile, members, service, now, advance: n => { time += n; },
    view, calls, launcher, status: () => service.publisher({ action: 'status' }) };
}

test('已入组 Android 自动报告加载与待启用页面，独立于安装包进度，离线时保留上一次的时间', async t => {
  const f = fixture(t);
  await f.launcher.tick();
  const phone = { phone: randomUUID(), version: '0.1.66', name: '手机', joined: true, phase: 'done', batch: '' };
  const page = { version: '0.1.56-20261231', pending: '0.1.57-20261231', status: '已下载并验证' };
  const sync = () => synchronizeAndroid({ data: f.status(), native: async () => phone,
    active: () => true, idle: () => true, request: body => f.service.request(body),
    display() {}, getAndroidPage: () => page });
  const view = () => f.status().devices.find(row => row.android);
  await sync();
  assert.equal(view().version, phone.version);
  assert.equal(view().phase, 'done');
  assert.equal(view().page.version, page.version);
  assert.equal(view().page.pending, page.pending);
  assert.equal(view().page.status, 'pending');
  assert.match(view().page.summary, /待启用/);
  const last = f.now();
  f.advance(71000);
  assert(!view().online);
  assert.equal(view().page.reportedAt, last);
  Object.assign(page, { version: page.pending, pending: '', status: '已核对官网版本' });
  await sync();
  assert(view().online);
  assert.equal(view().page.version, page.version);
  assert.equal(view().page.status, 'verified');
  assert.equal(view().page.reportedAt, f.now());
  assert.deepEqual(readRecord(f.members)[0].page, view().page);
  const old = androidReport(f.group, phone, true, true, page, false);
  assert(!('page' in old.report));
  assert.ok(old.report.detail.includes(page.version));
  assert(!androidReport(f.group, { ...phone, joined: false }, true, true, page, true).report.page);
  const make = extra => androidReport(f.group, phone, true, true, { ...page, ...extra }, true);
  assert.equal(make({ checking: true }).report.page.status, 'checking');
  assert.equal(make({ status: '暂时无法同步，已保留当前页面' }).report.page.status, 'failed');
  assert.equal(make({ status: '新页面未能启动，已恢复上个可用版本' }).report.page.status, 'rollback');
  assert.equal(make({ status: '禁止透传本机路径' }).report.page.status, 'loaded');
  assert(!JSON.stringify(make({ status: '禁止透传本机路径' })).includes('禁止透传'));
  for (const patch of [{ version: 'invalid' }, { pending: '非法' }, { status: '未授权字段' },
    { reportedAt: 1 }, { status: 'pending', pending: page.version }, { extra: true }]) {
    const body = make();
    Object.assign(body.report.page, patch);
    assert.throws(() => f.service.publisher(body), /页面状态/);
  }
  f.service.publisher(androidReport(f.group, phone));
  assert(!view().page);
});

test('手机发起使用桌面授权目录，防重复、过期和越权，公开状态不包含目录、设备标识和密钥', async t => {
  const f = fixture(t);
  const { group, config, configFile, service, launcher, status, view, calls } = f;
  const command = { action: 'source', group, batch: '' };
  writeRecord(configFile, { ...config, mobile: false });
  assert.equal(status().state, 'disabled');
  assert.throws(() => service.publisher(command));
  writeRecord(configFile, config);
  assert.throws(() => service.publisher(command), /桌面版/);
  await launcher.tick();
  assert.equal(status().source, true);
  assert.equal(status().ready, true);
  const encoded = JSON.stringify(status());
  for (const secret of [config.source, config.hostPublicKey, config.token, config.trusted, 'hostPublicKey', 'deviceId', 'token']) {
    assert.ok(!encoded.includes(secret));
  }
  for (const action of ['join', 'directory', 'local', 'publish', 'mobile', 'apply', 'create', 'reserve']) {
    assert.throws(() => service.publisher({ ...command, action }));
  }
  for (const field of ['url', 'source', 'path', 'file', 'bytes', 'token', 'cmd', 'id', 'hostId']) {
    assert.throws(() => service.publisher({ ...command, [field]: 'other' }));
  }
  assert.throws(() => service.publisher({ ...command, group: 'wrong' }), /更新组/);
  assert.throws(() => service.publisher({ ...command, action: 'retry' }), /重试/);
  assert.equal(service.publisher(command).pending, 'source');
  assert.throws(() => service.publisher(command), /仍在处理/);
  await Promise.all([launcher.tick(), launcher.tick()]);
  await launcher.tick();
  assert.deepEqual(calls, ['source']);
  assert.equal(status().busy, false);
  assert.ok(status().batch);
  assert.throws(() => service.publisher(command), /批次/);
  service.publisher({ action: 'official', group, batch: status().batch });
  await launcher.tick();
  await launcher.tick();
  assert.equal(status().kind, 'official');
  service.publisher({ action: 'retry', group, batch: status().batch });
  await launcher.tick();
  await launcher.tick();
  assert.deepEqual(calls, ['source', 'official', 'retry']);
  view.active = true;
  await launcher.tick();
  assert.throws(() => service.publisher({ ...command, batch: status().batch }), /仍在/);
  view.active = false;
  await launcher.tick();
  service.publisher({ ...command, batch: status().batch });
  f.advance(31000);
  await launcher.tick();
  assert.equal(calls.length, 3);
  assert.match(status().error, /未及时/);
});

test('手机可对正在等待的批次请求强制更新，命令不可重复、越批次或在设备状态改变后执行', async t => {
  const { service, group, launcher, status, view, calls } = fixture(t);
  await launcher.tick();
  service.publisher({ action: 'official', group, batch: '' });
  await launcher.tick();
  view.active = true;
  view.self.phase = 'waiting';
  await launcher.tick();
  const command = { action: 'force', group, batch: status().batch };
  assert.throws(() => service.publisher(command), /没有可强制更新/);
  view.canForce = true;
  await launcher.tick();
  assert.equal(status().busy, true);
  assert.equal(status().canForce, true);
  assert.throws(() => service.publisher({ ...command, action: 'retry' }), /仍在/);
  assert.throws(() => service.publisher({ ...command, batch: randomUUID() }), /批次/);
  assert.equal(service.publisher(command).pending, 'force');
  assert.throws(() => service.publisher(command), /仍在/);
  await launcher.tick();
  await launcher.tick();
  assert.equal(status().batch, command.batch);
  assert.equal(status().error, '');
  assert.equal(status().pending, '');
  assert.deepEqual(calls, ['official', 'force']);
  service.publisher(command);
  view.canForce = false;
  await launcher.tick();
  await launcher.tick();
  assert.match(status().error, /未能强制更新/);
  assert.deepEqual(calls, ['official', 'force']);
});

test('手机确认后、启动器取走命令前改了目录，必须重新确认', async t => {
  const { service, group, configFile, config, launcher, calls, status } = fixture(t);
  await launcher.tick();
  service.publisher({ action: 'source', group, batch: '' });
  writeRecord(configFile, { ...config, source: 'another-project' });
  await launcher.tick();
  assert.deepEqual(calls, []);
  assert.match(status().error, /重新确认/);
  assert.equal(status().pending, '');
});

test('打包期间更换源码目录、关闭远程权限或切换批次均不会发布', async t => {
  for (const change of [{ source: 'other' }, { mobile: false }, { self: { batch: randomUUID() } }]) {
    const { service, group, view } = fixture(t);
    let signed = 0;
    const launcher = createMobileLauncher({
      updates: { status: () => ({ ...view }), mobileGroup: () => group },
      exchange: state => service.desktop(state),
      run: async (_, guard) => { Object.assign(view, change); guard(); signed++; }
    });
    await launcher.tick();
    service.publisher({ action: 'source', group, batch: '' });
    await launcher.tick();
    assert.equal(signed, 0);
  }
});

test('手机从成员电脑转交请求需匹配组和已登记的电脑，不能中转到第三台主机', async t => {
  const { service, launcher, calls, config, group, dir, now } = fixture(t);
  const device = randomUUID();
  const member = join(dir, 'member');
  writeRecord(join(member, 'group.json'), { ...config, role: 'member' });
  const mobile = { action: 'official', group, batch: '' };
  const request = { token: config.token, mobile };
  await launcher.tick();
  const forward = body => serveUpdatePeer(dir, device, body, now(), service.publisher);
  assert.throws(() => forward(request), /首次连接/);
  forward({ token: config.token, report: { name: '小米', platform: 'Windows', phase: 'idle' } });
  assert.throws(() => forward({ ...request, token: '1'.repeat(64) }), /邀请/);
  const proxy = createMobileUpdates({ dir: member, transport: { async send(target, body) {
    assert.equal(target.hostId, config.hostId);
    return forward({ token: target.token, ...body });
  } } });
  const result = await proxy.request(mobile);
  assert.equal(result.pending, 'official');
  await launcher.tick();
  assert.deepEqual(calls, ['official']);
  assert.equal(result.devices[1].name, '小米');
  assert.ok(!JSON.stringify(result).includes(device));
});

test('Android 保持单条成员记录，断网不丢失，待确认不能计为完成，离组不影响电脑', async t => {
  const { service, dir, launcher, offerFile, status, members, group, now } = fixture(t);
  const config = readRecord(join(dir, 'group.json'));
  const computer = randomUUID(), phone = randomUUID();
  const offer = makeOffer({});
  writeRecord(offerFile, offer);
  await launcher.tick();
  const report = { action: 'report', phone, group, report: { name: '<img onerror=1>', version: '0.1.33',
    phase: 'confirm', batch: offer.batch, progress: 100 } };
  assert.throws(() => service.publisher({ ...report, report: { ...report.report, batch: randomUUID() } }));
  service.publisher(report);
  service.publisher(report);
  serveUpdatePeer(dir, computer, { token: config.token, report: { name: 'Mac' } }, now());
  assert.equal(readRecord(members).length, 2);
  let row = status().devices.at(-1);
  assert.equal(row.android, true);
  assert.equal(row.platform, 'Android');
  assert.equal(deviceStatus(row, offer.batch).complete, false);
  assert.equal(deviceStatus(row, offer.batch).title, '等待确认');
  assert.ok(!JSON.stringify(status()).includes(phone));
  service.publisher({ ...report, report: { ...report.report, phase: 'done', version: '0.1.34' } });
  row = status().devices.at(-1);
  assert.equal(deviceStatus(row, offer.batch).complete, true);
  assert.equal(deviceStatus({ ...row, online: false }, randomUUID()).title, '离线待补');
  service.publisher({ action: 'leave', phone, group });
  assert.deepEqual(readRecord(members).map(r => r.deviceId), [computer]);
});

test('仅目标 Android 跳过空闲，仍弹出本机安装确认，旧版手机保留普通同步', async t => {
  const { dir, service, offerFile, members, now, status } = fixture(t);
  const offer = makeOffer({});
  writeRecord(offerFile, offer);
  const state = { joined: true, batch: offer.batch, phone: randomUUID(), name: '手机', version: '0.1.34' };
  const calls = [];
  const task = { data: status(), request: body => service.request(body),
    idle: () => false, active: () => true, display() {},
    native: async (action, input) => {
      calls.push([action, input.idle]);
      return { ...state, phase: input.idle ? 'confirm' : 'waiting' };
    }
  };
  await synchronizeAndroid(task);
  assert.deepEqual(calls.splice(0), [['sync', false]]);
  const [phone] = readRecord(members);
  assert.equal(phone.supportsForce, true);
  writeRecord(join(dir, 'force.json'), { batch: offer.batch, devices: [phone.deviceId], until: now() + 120000 });
  await synchronizeAndroid(task);
  assert.deepEqual(calls.splice(0), [['sync', false], ['sync', true], ['prompt', undefined]]);
  state.phone = randomUUID();
  await synchronizeAndroid(task);
  assert.deepEqual(calls.splice(0), [['sync', false]]);
  delete task.data.canForce;
  await synchronizeAndroid(task);
  assert.equal(readRecord(members).at(-1).supportsForce, false);
  assert.match(deviceStatus(status().devices.at(-1), offer.batch).detail, /先升级/);
});

test('APK 仅从发起端指定产物目录按当前批次读取，手机断点继续且切组后不写入', async t => {
  const { dir, service, group, offerFile } = fixture(t);
  const file = Buffer.concat([randomBytes(apkBlock), randomBytes(7)]);
  const apk = { id: digestOf(file), version: '0.1.34', code: 34, size: file.length };
  assert.equal(stagedAndroid(dir), null);
  const root = join(dir, 'release', 'android-update');
  mkdirSync(root, { recursive: true });
  writeRecord(join(root, 'current.json'), { ...apk, url: 'https://example.invalid/' });
  const path = join(root, apkName(apk.version));
  writeFileSync(path, file);
  assert.deepEqual(stagedAndroid(dir), apk);
  const offer = { ...makeOffer({ bytes: Buffer.from('test') }), android: apk };
  const { batch } = offer;
  writeRecord(offerFile, offer);
  const block = { action: 'apk', group, batch, id: apk.id, offset: 0 };
  for (const invalid of [{ offset: -1 }, { offset: 1 }, { offset: file.length }, { batch: randomUUID() },
    { id: '../other' }, { group: 'other' }, { path: 'other' }]) assert.throws(() => service.publisher({ ...block, ...invalid }));
  assert.throws(() => androidChunk(dir, { ...offer, kind: 'official' }, block));
  const state = { joined: true, batch, phone: randomUUID(), name: '手机', version: '0.1.33', offset: apkBlock, phase: 'receiving' };
  const calls = [];
  const task = { data: { kind: 'local', batch, group, android: apk }, idle: () => true, display() {}, active: () => true,
    request: body => service.request(body),
    native: async (action, data) => {
      calls.push(action);
      if (action === 'write') {
        assert.equal(data.offset, apkBlock);
        assert.deepEqual(Buffer.from(data.chunk, 'base64'), file.subarray(apkBlock));
        return { ...state, phase: 'confirm', offset: file.length };
      }
      return state;
    }
  };
  const completed = await synchronizeAndroid(task);
  assert.equal(completed.phase, 'confirm');
  assert.deepEqual(calls, ['sync', 'write', 'prompt']);
  calls.length = 0;
  let active = true;
  await assert.rejects(synchronizeAndroid({ ...task, active: () => active, async request(body) {
    if (body.action === 'apk') active = false;
    return service.request(body);
  } }), /切换/);
  assert.deepEqual(calls, ['sync']);
  writeFileSync(path, 'shorter');
  assert.throws(() => service.publisher(block), /已改变/);
});
