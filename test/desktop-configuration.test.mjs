import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createConfigurationClient } from '../desktop/configuration.mjs';

test('desktop configuration client manages network and pairing without a web page', async () => {
  const calls = [];
  const view = {
    revision: 'revision-1', config: { origins: ['https://example.com'], ipv6Mode: 'auto', ipv6Address: '' },
    endpoints: [{ label: '公网 example', origin: 'https://example.com', pairingCode: 'ABCD' }],
    longPairing: { enabled: true, revision: 'pair-1' }, listenHosts: [], port: 8787
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    calls.push({ method: request.method, path: url.pathname, cookie: request.headers.cookie });
    if (url.pathname === '/api/configuration/unlock') {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'manage_test=abc; HttpOnly' });
      return response.end('{}');
    }
    if (request.headers.cookie !== 'manage_test=abc') {
      response.writeHead(401, { 'Content-Type': 'application/json' });
      return response.end('{"error":"locked"}');
    }
    if (url.pathname === '/api/configuration/qr') {
      response.writeHead(200, { 'Content-Type': 'image/png' });
      return response.end(Buffer.from('png-data'));
    }
    if (url.pathname === '/api/configuration/long-code') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      return response.end('{"code":"LONG-CODE"}');
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(view));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const client = createConfigurationClient(() => origin + '/settings#manage=secret');
    const result = await client.view();
    assert.equal(result.endpoints[0].qrCode, 'data:image/png;base64,' + Buffer.from('png-data').toString('base64'));
    await client.save('revision-1', view.config);
    await client.pair('set', 'pair-1', 'ABCD-EFGH-JKLM-NPQR-STUV');
    assert.deepEqual(await client.longCode(), { code: 'LONG-CODE' });
    await client.primaryStatus();
    await client.primaryStatus(true);
    assert.deepEqual(calls.filter(v => v.path === '/api/configuration/primary').map(v => v.method), ['GET','POST']);
    assert.equal(calls.filter(call => call.path === '/api/configuration/unlock').length, 1);
    assert.ok(calls.filter(call => call.path === '/api/configuration').every(call => call.cookie === 'manage_test=abc'));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
