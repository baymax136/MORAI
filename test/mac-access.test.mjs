import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { homedir } from 'node:os';
import { checkMacNetwork, createMacFolderPicker, lanTarget, macSettingsUrl, probeNetwork } from '../desktop/mac-access.mjs';

const local = { family: 'IPv4', address: '192.168.2.129', netmask: '255.255.255.128' };

test('macOS 文件夹选择只打开一个多选窗口，合并重复点击且仅返回数量', async () => {
  const calls = [];
  const pick = createMacFolderPicker(async options => {
    calls.push(options);
    return { canceled: false, filePaths: ['/private/Desktop', '/private/Documents', '/private/Downloads'] };
  });
  assert.equal(calls.length, 0);
  const first = pick();
  assert.equal(pick(), first);
  assert.equal(await first, 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].defaultPath, homedir());
  assert.deepEqual(calls[0].properties, ['openDirectory', 'multiSelections']);
});

test('取消和异常均不自动重试，用户可以再次发起选择', async () => {
  let count = 0;
  const pick = createMacFolderPicker(async () => {
    count++;
    if (count === 1) return { canceled: true };
    if (count === 2) throw Error('closed');
    return { canceled: false, filePaths: ['/work'] };
  });
  assert.equal(await pick(), 0);
  assert.equal(count, 1);
  await assert.rejects(pick(), /closed/);
  assert.equal(count, 2);
  assert.equal(await pick(), 1);
  assert.equal(count, 3);
});

test('本地网络离线、拒绝或检查失败时直接返回，不循环重试', async () => {
  assert.equal(await checkMacNetwork(() => ({})), 'offline');
  assert.equal(await checkMacNetwork(() => { throw Error(); }), 'unavailable');
  for (const status of ['denied', 'unavailable', 'available']) {
    let attempts = 0;
    assert.equal(await checkMacNetwork(() => ({ en0: [local] }), async () => {
      attempts++;
      return status;
    }), status);
    assert.equal(attempts, 1);
  }
});

test('本地网络探测选择同一子网、支持 IPv6，跳过 VPN 和回环接口', () => {
  assert.equal(lanTarget({lo0: [local], utun0: [local], en0: [{ ...local, internal: true }]}), undefined);
  assert.deepEqual(lanTarget({ en0: [local] }), {type: 'udp4', address: '192.168.2.130'});
  assert.deepEqual(lanTarget({ en2: [{family: 'IPv6', address: 'fe80::a'}] }), {type: 'udp6', address: 'fe80::1%en2'});
});

test('本地网络只连接 UDP，不发送数据；拒绝和无路由分别提示并释放套接字', async () => {
  for (const [code, status] of [['', 'available'], ['EACCES', 'denied'], ['EHOSTUNREACH', 'unavailable']]) {
    const socket = new EventEmitter();
    let closed = 0;
    socket.close = () => closed++;
    socket.connect = (port, address, done) => {
      assert.equal(port, 9);
      assert.equal(address, '192.168.2.130');
      if (code) socket.emit('error', {code});
      else done();
    };
    assert.equal(await probeNetwork(lanTarget({en0: [local]}), () => socket), status);
    assert.equal(closed, 1);
  }
});

test('macOS 只允许打开预设的网络、文件夹和完全磁盘访问设置', () => {
  assert.match(macSettingsUrl('files'), /Privacy_FilesAndFolders$/);
  assert.match(macSettingsUrl('network'), /Privacy_LocalNetwork$/);
  assert.equal(macSettingsUrl('disk', '26.6'), 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles');
  assert.equal(macSettingsUrl('disk', '12.7'), 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
  assert.throws(() => macSettingsUrl('file:///tmp'), /未知/);
  assert.throws(() => macSettingsUrl('constructor'), /未知/);
});
