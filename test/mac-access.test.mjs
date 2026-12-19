import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMacAccessCheck, lanTarget, macSettingsUrl, probeNetwork } from '../desktop/mac-access.mjs';
import { readFolderStatus } from '../desktop/mac-folder-probe.mjs';

const local = { family: 'IPv4', address: '192.168.2.129', netmask: '255.255.255.128' };

test('macOS 逐项请求权限，合并并发检查，拒绝后可重新验证且不泄露目录内容', async () => {
  const calls = [];
  let allow = false;
  const check = createMacAccessCheck(key => key, {
    folder: id => readFolderStatus(id, async () => ({
      async read() {
        calls.push(id);
        if (id === 'desktop' && !allow) throw Object.assign(new Error('private'), { code: 'EPERM' });
        if (id === 'documents' && !allow) throw Object.assign(new Error('private'), { code: 'EACCES' });
        return { name: 'private' };
      },
      async close() { calls.push('close'); }
    })),
    interfaces: () => ({en0: [local]}),
    probe: async () => { calls.push('network'); return 'available'; }
  });
  const first = check();
  assert.equal(check(), first);
  assert.deepEqual(await first, { desktop: 'denied', documents: 'denied', downloads: 'available', network: 'available' });
  assert.deepEqual(calls, ['network', 'desktop', 'close', 'documents', 'close', 'downloads', 'close']);
  allow = true;
  assert.deepEqual(await check(), { desktop: 'available', documents: 'available', downloads: 'available', network: 'available' });
});

test('系统确认期间首次连接暂不可用时，在文件夹授权后再次探测', async () => {
  const progress = [];
  let count = 0;
  const check = createMacAccessCheck(id => id, {
    folder: async () => 'available',
    interfaces: () => ({ en1: [local] }),
    probe: async () => ++count === 1 ? 'unavailable' : 'available'
  });
  const result = await check(id => progress.push(id));
  assert.deepEqual(progress, ['network', 'desktop', 'documents', 'downloads', 'network']);
  assert.equal(result.network, 'available');
});

test('退出期间取消待确认的 macOS 授权，不会再请求下一个目录', async () => {
  const controller = new AbortController();
  const prompts = [];
  const check = createMacAccessCheck(id => id, {
    signal: controller.signal, interfaces: () => ({}),
    folder: (id, signal) => new Promise((_, reject) => {
      prompts.push(id);
      signal.addEventListener('abort', () => reject(signal.reason), {once:true});
      queueMicrotask(() => controller.abort());
    })
  });
  assert.equal(await check(), undefined);
  assert.deepEqual(prompts, ['desktop']);
});

test('macOS 实际目录读取区分可用、缺失、路径错误和离线', async t => {
  const root = await mkdtemp(join(tmpdir(), 'morai-access-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const check = createMacAccessCheck(id => {
    if (id === 'downloads') throw new Error('invalid path');
    return id === 'desktop' ? root : join(root, 'absent');
  }, { interfaces: () => ({}) });
  assert.deepEqual(await check(), { desktop: 'available', documents: 'missing', downloads: 'unavailable', network: 'offline' });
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

test('macOS 只允许打开两项预设的隐私设置', () => {
  assert.match(macSettingsUrl('files'), /Privacy_FilesAndFolders$/);
  assert.match(macSettingsUrl('network'), /Privacy_LocalNetwork$/);
  assert.throws(() => macSettingsUrl('file:///tmp'), /未知/);
});
