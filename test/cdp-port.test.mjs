import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import {
  parseWindowsNetstatListeners,
  verifyDesktopCdp,
  verifyWindowsNetstatListeners
} from '../scripts/cdp-port.mjs';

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
