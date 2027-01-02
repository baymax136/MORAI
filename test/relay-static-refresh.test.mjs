import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRelayServer } from '../relay-server/server.mjs';
import { loadL2dVendorAssets } from '../lib/pet-store.mjs';

test('中继直接运行源码时也能加载与正式网页相同的 Live2D 运行库', async t => {
  const server = createRelayServer({ accessToken: 'static-fixture', staticDir: '', logger: { log() {} } });
  const { port } = await server.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => server.close());
  const assets = loadL2dVendorAssets(new URL('../node_modules/l2d/dist/index.js', import.meta.url));
  for (const [file, expected] of [['l2d.js', assets.moduleBytes], ['l2d-cubism2.js', assets.cubism2Bytes]]) {
    const response = await fetch('http://127.0.0.1:' + port + '/vendor/' + file);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.ok(expected.equals(Buffer.from(await response.arrayBuffer())));
  }
});

test('relay serves the new toolbar and scripts on directory swap and rollback without restarting', async t => {
  const root = mkdtempSync(join(tmpdir(), 'morai-static-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live');
  const next = join(root, 'next');
  const old = join(root, 'old');
  for (const [dir, version] of [[live, 'one'], [next, 'two']]) {
    mkdirSync(dir);
    for (const file of ['index.html', 'app.js', 'sw.js']) writeFileSync(join(dir, file), version + file);
  }
  const server = createRelayServer({ accessToken: 'static-fixture', staticDir: live, logger: { log() {} } });
  const { port } = await server.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => server.close());
  const get = async path => (await fetch('http://127.0.0.1:' + port + path)).text();
  assert.equal(await get('/'), 'oneindex.html');
  renameSync(live, old);
  renameSync(next, live);
  assert.equal(await get('/app.js'), 'twoapp.js');
  assert.equal(await get('/settings'), 'twoindex.html');
  assert.equal(await get('/sw.js'), 'twosw.js');
  renameSync(live, next);
  renameSync(old, live);
  assert.equal(await get('/'), 'oneindex.html');
  assert.equal(await get('/app.js'), 'oneapp.js');
});
