import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import {
  parseWindowsNetstatListeners,
  verifyMacCdpOwner,
  verifyMacLsofListeners,
  verifyDesktopCdp,
  verifyWindowsNetstatListeners
} from '../scripts/cdp-port.mjs';

const macFields = 'p4231\nf28\nn127.0.0.1:9222\nf29\nn[::1]:9222\n';

test('macOS CDP 使用结构化字段，检查全部监听记录和完整的数字端口', () => {
  const result = verifyMacLsofListeners(macFields, 9222, 4231);
  assert.deepEqual(result.listeners, [
    { pid: 4231, port: 9222, address: '127.0.0.1' },
    { pid: 4231, port: 9222, address: '[::1]' }
  ]);
  assert.equal(result.ok, true);
  assert.equal(verifyMacLsofListeners(macFields.replaceAll('\n', '\r\n'), 9222, 4231).ok, true);
  assert.equal(verifyMacLsofListeners('p4231\nf1\nn127.0.0.1:9222 (LISTEN)\n', 9222, 4231).ok, true);
  for (const other of ['0.0.0.0','*','[::]','127.0.0.10','192.168.1.1','host127.0.0.1']) {
    assert.equal(verifyMacLsofListeners(macFields + 'f12\nn' + other + ':9222\n', 9222, 4231).reason, 'address');
  }
  for (const incomplete of ['', 'p4231\n', 'f1\nn127.0.0.1:9222', macFields + 'p42\nf30',
    macFields + 'f12\nn127.0.0.1:19222', macFields + 'f12\nn192.0.2.5:80->127.0.0.1:9222',
    'p4231\nf28\nn[::1]:9222', macFields + 'f3\nn127.0.0.1:9222\nTST=ESTABLISHED']) {
    assert.equal(verifyMacLsofListeners(incomplete, 9222, 4231).ok, false);
  }
  assert.equal(verifyMacLsofListeners(macFields, 9222, 57).reason, 'owner');
  assert.equal(verifyMacLsofListeners(macFields + 'p111\nf5\nn127.0.0.1:9222', 9222, 4231).reason, 'owner');
});

test('macOS 仅合并 Codex 直接子进程对同一个监听套接字的继承引用', () => {
  const owner = 'p4231\ng4231\nR1\ncChatGPT\nu501\nf63\nd0x4bde79\nn127.0.0.1:9222\n';
  const helper = 'p4311\ng4231\nR4231\ncSkyComputerUseService\nu501\nf63\nd0x4bde79\nn127.0.0.1:9222\n';
  const check = data => verifyMacLsofListeners(data, 9222, 4231);
  assert.ok(check(owner + helper).ok);
  assert.ok(check(helper + owner.replace('ChatGPT', 'Codex')).ok);
  assert.equal(check(helper).ok, false);
  for (const [field, replacement] of [['R4231','R1'], ['g4231','g5080'], ['u501','u502'], ['f63','f64'],
    ['SkyComputerUseService','Other'], ['d0x4bde79','d0x111'], ['d0x4bde79\n',''], ['127.0.0.1','[::1]']]) {
    assert.equal(check(owner + helper.replace(field, replacement)).reason, 'owner');
  }
  assert.equal(check((owner + helper).replaceAll('0x4bde79', '0x0')).reason, 'owner');
  assert.equal(check(owner + helper + 'p999\nf63\nd0x4bde79\nn127.0.0.1:9222\n').reason, 'owner');
  assert.equal(check(owner + helper.replace('127.0.0.1', '*')).reason, 'address');
});

test('macOS 查询只重试空或不完整的快照，不接受冲突进程或泄露命令输出', async () => {
  let reads = 0;
  await verifyMacCdpOwner(9222, 4231, undefined, async (path, args) => {
    assert.equal(path, '/usr/sbin/lsof');
    assert.deepEqual(args, ['-nP', '-a', '-iTCP:9222', '-sTCP:LISTEN', '-FpRgucfdn']);
    if (++reads === 1) throw Object.assign(Error('private data'),{code:1,stdout:''});
    return {stdout: reads === 2 ? 'p4231\nf8' : macFields};
  });
  assert.equal(reads, 3);
  let conflicts = 0;
  await assert.rejects(verifyMacCdpOwner(9222, 4231, undefined, async () => {
    conflicts++;
    return { stdout: macFields + 'p777\nf8\nn127.0.0.1:9222' };
  }), { code:'CDP_OWNER_MISMATCH', status:409, message:/777/ });
  assert.equal(conflicts, 1);
  await assert.rejects(verifyMacCdpOwner(9222, 4231, undefined, async () => {
    throw Object.assign(Error('private data'),{code:'EACCES'});
  }), error => error.status === 409 && !error.message.includes('private data'));
  const abort = new AbortController();
  const check = verifyMacCdpOwner(9222, 4231, abort.signal, async () => ({stdout:''}));
  abort.abort();
  await assert.rejects(check, {name:'AbortError'});
});

const sampleNetstat = [
  'Active Connections',
  '',
  '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    0.0.0.0:80             0.0.0.0:0              LISTENING       59556',
  '  TCP    127.0.0.1:55289        127.0.0.1:61689        TIME_WAIT       0',
  '  TCP    127.0.0.1:61689        0.0.0.0:0              LISTENING       66772',
  '  TCP    127.0.0.1:616890       0.0.0.0:0              LISTENING       99999',
  '  TCP    127.0.0.1:161689       0.0.0.0:0              LISTENING       88888',
  '  TCP    [::1]:61689            [::]:0                 LISTENING       66772',
  '  UDP    127.0.0.1:61689        *:*                                    66772'
].join('\r\n');

test('parseWindowsNetstatListeners matches exact TCP LISTENING port across IPv4 and IPv6', () => {
  const listeners = parseWindowsNetstatListeners(sampleNetstat, 61689);
  assert.deepEqual(listeners, [
    { address: '127.0.0.1', port: 61689, pid: 66772 },
    { address: '[::1]', port: 61689, pid: 66772 }
  ]);
});

test('verifyWindowsNetstatListeners accepts loopback listeners owned exclusively by expected PID', () => {
  const ok = verifyWindowsNetstatListeners(sampleNetstat, 61689, 66772);
  assert.equal(ok.ok, true);
  assert.equal(ok.listeners.length, 2);
});

test('verifyWindowsNetstatListeners rejects wrong PID, non-loopback bindings, and missing listeners', () => {
  assert.equal(verifyWindowsNetstatListeners(sampleNetstat, 61689, 12345).ok, false);

  const nonLoopback = '  TCP    0.0.0.0:61689        0.0.0.0:0              LISTENING       66772\r\n';
  assert.equal(verifyWindowsNetstatListeners(nonLoopback, 61689, 66772).ok, false);

  const ipv6Any = '  TCP    [::]:61689           [::]:0                 LISTENING       66772\r\n';
  assert.equal(verifyWindowsNetstatListeners(ipv6Any, 61689, 66772).ok, false);

  assert.equal(verifyWindowsNetstatListeners('', 61689, 66772).ok, false);
});

test('verifyDesktopCdp validates live loopback listener owned by current process quickly', async () => {
  let port = 0;
  const server = createServer((req, res) => {
    if (req.url === '/json/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        'Protocol-Version': '1.3',
        webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/test`
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  try {
    const start = Date.now();
    await verifyDesktopCdp(port, { pid: process.pid, exitCode: null });
    assert.ok(Date.now() - start < 4000, 'verification should complete well under PowerShell cold-start time');
    await assert.rejects(
      () => verifyDesktopCdp(port, { pid: process.pid + 999999, exitCode: null }),
      /无法确认 CDP 端口/
    );
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
