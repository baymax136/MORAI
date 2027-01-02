import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createConfigurationClient } from '../desktop/configuration.mjs';
import { parseLauncherLine } from '../desktop/launcher-utils.mjs';

test('启动器刷新二维码、保存网络和更新配对码均不探测项目目录，MCP 管理仍可按需读取', {
  skip: !['win32', 'darwin'].includes(process.platform), timeout: 30000
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-launcher-access-'));
  let child, finished;
  t.after(async () => {
    child?.kill();
    await finished;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const home = join(dir, 'kimi');
  const root = join(dir, 'Desktop', 'sample');
  mkdirSync(home);
  mkdirSync(join(root, '.kimi-code'), { recursive: true });
  writeFileSync(join(home, 'morai-workspaces.json'), JSON.stringify([{ path: root }]));
  writeFileSync(join(root, '.kimi-code', 'mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'demo' } } }));
  // Observe actual filesystem calls, even if the response omits the project list.
  const probe = join(dir, 'probe.mjs');
  const marker = join(dir, 'accessed');
  writeFileSync(probe, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const root = ${JSON.stringify(root)};
    for (const name of ['statSync', 'lstatSync', 'existsSync', 'readFileSync']) {
      const original = fs[name];
      fs[name] = (path, ...args) => {
        if (String(path).startsWith(root)) fs.writeFileSync(${JSON.stringify(marker)}, name);
        return original(path, ...args);
      };
    }
    syncBuiltinESMExports();
  `);
  child = spawn(process.execPath, ['--import', pathToFileURL(probe).href, 'server.mjs', '--local-only',
    '--kimi-home', home, '--kimi-cli', join(dir, 'missing'), '--codex-home', join(dir, 'codex'),
    '--antigravity-home', join(dir, 'agy')], {
    cwd: new URL('../', import.meta.url), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, MORAI_DATA_DIR: dir, MORAI_ENABLED_ENGINES: 'kimi' }
  });
  finished = once(child, 'exit');
  let management, errors = '';
  child.stderr.on('data', line => { errors += line; });
  for await (const line of createInterface({ input: child.stdout })) {
    management = parseLauncherLine(line)?.managementUrl;
    if (management) break;
  }
  assert.ok(management, errors);
  const client = createConfigurationClient(() => management);
  const view = await client.view();
  const saved = await client.save(view.revision, view.config);
  const paired = await client.pair('regenerate', saved.longPairing.revision);
  assert.notEqual(paired.longPairing.revision, saved.longPairing.revision);
  assert.equal(existsSync(marker), false);

  const { origin, hash } = new URL(management);
  const headers = { origin, 'Content-Type': 'application/json' };
  const key = new URLSearchParams(hash.slice(1)).get('manage');
  const unlock = await fetch(origin + '/api/configuration/unlock', { method: 'POST', headers, body: JSON.stringify({ key }) });
  headers.cookie = unlock.headers.get('set-cookie').split(';')[0];
  const { mcp } = await (await fetch(origin + '/api/configuration/mcp', { headers })).json();
  assert.deepEqual(mcp.projects.map(project => project.servers), [['demo']]);
  assert.equal(existsSync(marker), true);
});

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
    await client.codexDialog();
    await client.codexDialog({ threadId: 'thread', operation: 'dialog:1', version: '1', buttonId: 'dismiss', automatic: true });
    assert.deepEqual(calls.filter(v => v.path.startsWith('/api/control/prompt')), [
      { method: 'GET', path: '/api/control/prompt/current', cookie: 'manage_test=abc' },
      { method: 'POST', path: '/api/control/prompt/resolve', cookie: 'manage_test=abc' }
    ]);
    assert.deepEqual(calls.filter(v => v.path === '/api/configuration/primary').map(v => v.method), ['GET','POST']);
    assert.equal(calls.filter(call => call.path === '/api/configuration/unlock').length, 1);
    assert.ok(calls.filter(call => call.path === '/api/configuration').every(call => call.cookie === 'manage_test=abc'));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
