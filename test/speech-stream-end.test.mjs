import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import WebSocket from 'ws';

// Only replace the recognizer. Exercise pairing and the actual WebSocket upgrade,
// preparation, end-of-stream callback and close handshake without model downloads.
const preload = `
  import { mock } from 'node:test';
  const url = ${JSON.stringify(new URL('../lib/local-streaming-asr.mjs', import.meta.url).href)};
  const real = await import(url);
  const exports = { ...real, createLocalStreamingAsr: options => ({
    ...real.createLocalStreamingAsr(options), isReady: () => true, warmup: async () => {},
    createSession: async () => ({
      pushPcm16: () => [], finish: () => [{ type: 'final', text: '改成东门' }],
      original: () => '改成东门', degraded: () => false, acousticCheck: () => '东门', close() {}
    })
  }) };
  mock.module(url, Number(process.versions.node.split('.')[0]) >= 26 ? { exports } : { namedExports: exports });
`;

test('本地语音停止后保留原文、只返回一次完成回执并正常关闭', {
  skip: !['darwin', 'win32'].includes(process.platform), timeout: 30000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-stream-end-'));
  await writeFile(join(dir, 'speech-config.json'), JSON.stringify({
    mode: 'local-stream', localModel: 'paraformer-zh-en', localOnly: false,
    refineMode: 'doubao', vendorKeys: { doubao: { key: 'fixture-only' } }
  }));
  const hook = join(dir, 'recognizer.mjs');
  await writeFile(hook, preload);
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = String(socket.address().port);
  await new Promise(resolve => socket.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', pathToFileURL(hook).href,
    'server.mjs', '--host', '127.0.0.1', '--port', port, '--codex-home', join(dir, 'codex'),
    '--kimi-home', join(dir, 'kimi'), '--antigravity-home', join(dir, 'agy')], {
    cwd: new URL('../', import.meta.url), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, MORAI_DATA_DIR: dir, MORAI_ENABLED_ENGINES: '', MORAI_CODEX_RECOVERY: '0',
      MORAI_CODEX_BIN: join(dir, 'none'), MORAI_LAUNCHER_SETTINGS_FILE: join(dir, 'launcher.json') }
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exited;
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  for (let n = 0; n < 120 && child.exitCode == null; n++) {
    if (await fetch(origin + '/api/machine').catch(() => null)) break;
    await pause(75);
  }
  assert.equal(child.exitCode, null, errors);
  const { code } = JSON.parse(await readFile(join(dir, 'pairing.json')));
  const pair = await fetch(origin + '/api/pair', { method: 'POST', headers: { origin,
    'content-type': 'application/json' }, body: JSON.stringify({ code }) });
  assert.equal(pair.status, 200);
  const cookie = pair.headers.get('set-cookie').split(';')[0];
  for (const query of ['delivery=stream', 'delivery=whole&context=1', 'delivery=hybrid&verify=1',
    'delivery=hybrid&enhance=doubao', 'delivery=hybrid&enhance=doubao&verify=1']) {
    await t.test(query, async () => {
      const ws = new WebSocket('ws://127.0.0.1:' + port + '/api/transcribe/stream?' + query, { origin, headers: { cookie } });
      const messages = [];
      const closed = once(ws, 'close', { signal: AbortSignal.timeout(4500) });
      if (query.includes('context=1')) ws.once('open', () => ws.send('{"type":"context","words":[]}'));
      ws.on('message', data => {
        const msg = JSON.parse(data);
        messages.push(msg);
        if (msg.type === 'ready') {
          ws.send(Buffer.alloc(3200));
          ws.send('{"type":"end"}');
        } else if (msg.type === 'error') ws.close();
      });
      try {
        const [status] = await closed;
        const kinds = messages.map(m => m.type);
        if (query.includes('enhance=') && query.includes('verify=')) {
          assert.deepEqual(kinds, ['error']);
          assert.equal(status, 1011);
          return;
        }
        assert.deepEqual(kinds, ['ready', 'final', 'done']);
        assert.equal(status, 1000);
        const done = messages.at(-1);
        assert.equal(done.original, '改成东门');
        assert.equal(done.vendor, query.includes('enhance=') ? 'doubao' : undefined);
        assert.equal(done.acousticCheck, query.includes('verify=') ? '东门' : undefined);
      } finally { ws.terminate(); }
    });
  }
});
