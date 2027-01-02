import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { streamWorkspaceFile } from '../lib/workspace-files.mjs';
import { fetchWorkspaceDownload } from '../public/workspace-download.js';

async function serve(t, content) {
  const root = await mkdtemp(join(tmpdir(), 'morai-range-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, '示例.bin');
  await writeFile(path, content);
  const server = createServer((req, res) => streamWorkspaceFile(root, '示例.bin', req, res, true));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { path, url: `http://127.0.0.1:${server.address().port}/file` };
}

test('native downloads can resume by byte offset and reject invalid ranges', async t => {
  const { path, url } = await serve(t, '0123456789');
  const full = await fetch(url);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.match(full.headers.get('content-disposition'), /^attachment;/);
  const tag = full.headers.get('etag');
  assert.equal(await full.text(), '0123456789');
  for (const [range, expected, bounds] of [
    ['bytes=0-3', '0123', '0-3'], ['bytes=4-', '456789', '4-9'],
    ['bytes=-3', '789', '7-9'], ['bytes=7-999', '789', '7-9']
  ]) {
    const res = await fetch(url, { headers: { range, 'If-Range': tag } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), `bytes ${bounds}/10`);
    assert.equal(await res.text(), expected);
  }
  for (const range of ['bytes=10-', 'bytes=6-3', 'bytes=-0', 'bytes=0-2,4-8']) {
    const res = await fetch(url, { headers: { range } });
    assert.equal(res.status, 416);
    assert.equal(res.headers.get('content-range'), 'bytes */10');
  }
  const stale = await fetch(url, { headers: { range: 'bytes=4-', 'If-Range': '"older"' } });
  assert.equal(stale.status, 200);
  assert.equal(await stale.text(), '0123456789');
  await writeFile(path, '');
  assert.equal(await (await fetchWorkspaceDownload(url)).text(), '');
});

test('a pending download stops if the source changes even when the size stays the same', async t => {
  const { path, url } = await serve(t, Buffer.alloc(1024 * 1024, 1));
  const res = await fetchWorkspaceDownload(url);
  const reader = res.body.getReader();
  const first = await reader.read();
  assert.equal(first.value[0], 1);
  await writeFile(path, Buffer.alloc(1024 * 1024, 2));
  await assert.rejects(reader.read(), /文件已更改/);
});

test('video seeks serve only the requested bytes and keep the original file version', async t => {
  const { path, url } = await serve(t, '0123456789');
  const version = {};
  const seek = (start, end) => fetchWorkspaceDownload(url, undefined, null, null, { start, end, version, size: 10 });
  assert.equal(await (await seek(0, 1)).text(), '01');
  assert.ok(version.etag);
  const part = await seek(5, 8);
  assert.equal(part.headers.get('content-length'), '4');
  assert.equal(await part.text(), '5678');
  await writeFile(path, 'abcdefghij');
  await assert.rejects(seek(8, 9), /文件已更改/);
});

test('a stalled range times out and retries over the relay, while cancelling stops retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(options);
    if (options.relayOnly) return new Response('ok');
    return new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason));
    });
  });
  const pending = fetchWorkspaceDownload('/file');
  t.mock.timers.tick(20_000);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(500);
  assert.equal(await (await pending).text(), 'ok');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].relayOnly, true);
  const cancel = new AbortController();
  const stopped = fetchWorkspaceDownload('/file', cancel.signal);
  cancel.abort();
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.equal(requests.length, 3);
});

test('a bad range is never appended and access errors do not trigger retries', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('bad', {
    status: 206, headers: { ETag: '"tag"', 'Content-Range': 'bytes 1-3/4', 'Content-Length': '3' }
  }));
  await assert.rejects(fetchWorkspaceDownload('/file'), /下载范围有误/);
  request.mock.mockImplementation(async () => Response.json({ error: '拒绝访问' }, { status: 403 }));
  await assert.rejects(fetchWorkspaceDownload('/file'), /拒绝访问/);
  assert.equal(request.mock.callCount(), 2);
});
