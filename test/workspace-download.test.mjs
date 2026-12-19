import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, devices } from 'playwright-core';
import { createRelayDeviceStore, loadOrCreateHostIdentity } from '../lib/relay-devices.mjs';
import { createRelayHostManager } from '../lib/relay-host.mjs';
import { encodeRelayPairingPayload } from '../lib/tunnel-mux.mjs';
import { streamWorkspaceFile } from '../lib/workspace-files.mjs';
import { createRelayServer } from '../relay-server/server.mjs';

const chrome = [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'
].find(existsSync);

test('workspace files download through the encrypted relay from both lists and the preview', { skip: !chrome }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'morai-workspace-relay-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const secret = 'workspace-download-fixture-secret';
  const relay = createRelayServer({ accessToken: secret, staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const origin = `http://127.0.0.1:${port}`;
  let bytes = randomBytes(40 * 1024 * 1024);
  const file = { name: '测试 + 结果.bin', relPath: '目录/测试 + 结果.bin', size: bytes.length, exists: true, kind: 'binary' };
  const prefix = '/api/threads/fixture';
  const png = await readFile(new URL('../public/morai-icon-192.png', import.meta.url));
  const imageRequests = [];
  let present = true;
  let releaseRemainder;
  const requests = [];
  const ranges = [];
  let interrupt;
  let ranged = false;

  const desktop = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    if (req.headers['x-morai-internal-auth'] !== secret) return json(403, {});
    if (url.pathname === `${prefix}/artifacts`) return json(200, { files: [file] });
    if (url.pathname === `${prefix}/items/output` && url.searchParams.get('media') === '0') {
      return res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length }).end(png);
    }
    if (url.pathname === `${prefix}/files`) return json(200, { root: '/Users/example/MORAI', relPath: '', entries: [file] });
    if (url.pathname === `${prefix}/file` && url.searchParams.get('path') !== file.relPath) {
      const path = url.searchParams.get('path');
      imageRequests.push(path);
      if (path?.startsWith('目录/') && path.endsWith('.png') && !url.searchParams.has('download') && !url.searchParams.has('preview')) {
        return res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length }).end(png);
      }
      return json(404, {});
    }
    if (url.pathname !== `${prefix}/file` || url.searchParams.get('path') !== file.relPath || !present) {
      return json(404, { error: '找不到该文件。' });
    }
    if (url.searchParams.get('preview') === '1') return json(200, file);
    if (url.searchParams.get('download') !== '1') return json(400, {});
    if (ranged) {
      const { range, 'if-match': tag } = req.headers;
      ranges.push({ range, tag });
      const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range || '')?.map(Number) || [];
      if (!interrupt && start >= bytes.length / 2) {
        interrupt = ranges.length - 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
          'Content-Length': end - start + 1, ETag: tag
        });
        // A truncated local stream becomes an early END frame on the encrypted tunnel.
        res.end(bytes.subarray(start, start + 64 * 1024));
        return;
      }
      return void streamWorkspaceFile(directory, file.relPath, req, res, true);
    }
    requests.push(url);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length });
    if (requests.length === 1) {
      res.write(bytes.subarray(0, 64 * 1024));
      releaseRemainder = () => res.end(bytes.subarray(64 * 1024));
      return;
    }
    return res.end(bytes);
  });
  desktop.listen(0, '127.0.0.1');
  await once(desktop, 'listening');
  t.after(() => { desktop.closeAllConnections(); desktop.close(); });
  const localPort = desktop.address().port;
  const identity = await loadOrCreateHostIdentity(directory, 'workspace-download-fixture');
  const pairingCode = 'WORKSPACE-PAIR-1234';
  const host = createRelayHostManager({
    getIdentity: () => identity,
    deviceStore: createRelayDeviceStore(directory),
    getConfig: () => ({ enabled: true, relays: [origin], accessToken: secret, enableP2p: false }),
    getMachineName: () => '测试电脑',
    verifyPairingCode: code => code === pairingCode,
    localOrigin: `http://127.0.0.1:${localPort}`,
    localHost: `127.0.0.1:${localPort}`,
    localConnectHost: '127.0.0.1',
    localPort,
    internalAuthToken: secret,
    logger: { log() {} }
  });
  t.after(() => host.close());
  host.sync();
  for (let attempt = 0; attempt < 100 && host.status().nodes[0]?.status !== 'connected'; attempt++) await delay(40);
  assert.equal(host.status().nodes[0]?.status, 'connected');

  const pairing = encodeRelayPairingPayload({ v: 1, h: identity.hostId, k: identity.publicKeyB64, r: [origin], t: pairingCode, a: secret });
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ ...devices['Pixel 7'], acceptDownloads: true });
  const diagnostics = [];
  page.on('console', message => diagnostics.push(message.text()));
  page.on('websocket', socket => socket.on('socketerror', message => diagnostics.push(message)));
  await page.route('**/app.js?*', route => route.abort());
  await page.goto(`${origin}/?workspace-download-test#mrelay=${pairing}`);
  await page.evaluate(async () => {
    const { initRelayTransport } = await import('/relay-transport.js');
    const { renderMessageMarkup, renderMarkdown } = await import('/message.js');
    const { downloadWorkspaceLink, openWorkspaceFilesSheet } = await import('/workspace-files.js');
    const sheet = document.createElement('main');
    document.body.replaceChildren(sheet);
    await initRelayTransport();
    const message = document.createElement('div');
    sheet.append(message);
    renderMarkdown(message, '[消息中的工作区 APK](D:/file/MORAI/release/MORAI.apk)');
    const native = document.createElement('div');
    renderMessageMarkup(native, '<a data-file-reference href="/Users/example/MORAI/目录/测试%20+%20结果.bin">Mac 消息文件</a>');
    message.append(native);
    native.addEventListener('click', event => void downloadWorkspaceLink(event, {
      base: '/api/threads/fixture', api: async path => (await fetch(path)).json(), current: () => true,
      report: () => {}
    }));
    openWorkspaceFilesSheet({
      showSheet: () => sheet,
      api: async path => (await fetch(path)).json(),
      agentBase: () => '/api',
      threadId: 'fixture'
    });
  });
  assert.equal(await page.getByRole('link', { name: '消息中的工作区 APK' }).getAttribute('data-morai-workspace-link'), 'D:/file/MORAI/release/MORAI.apk');
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const publicFile = await fetch(`${origin}${prefix}/file?` + new URLSearchParams({ path: file.relPath, download: '1' }));
  assert.equal(publicFile.status, 404);

  // The public relay must never receive the native path. Only the paired host serves image bytes.
  const publicImageRequests = [];
  page.on('request', request => {
    if (request.url().startsWith(origin) && (request.resourceType() === 'image' || request.url().includes('/file?'))) {
      publicImageRequests.push(request.url());
    }
  });
  await page.evaluate(async () => {
    const { createTranscript } = await import('/turns.js');
    const { renderMessageMarkup } = await import('/message.js');
    const feed = document.createElement('div');
    feed.id = 'image-test';
    document.querySelector('main').prepend(feed);
    const root = document.createElement('div');
    feed.append(root);
    const request = () => {};
    request.url = (thread, id, params) => '/api/threads/' + thread + '/items/' + id + '?' + new URLSearchParams(params);
    request.workspace = thread => ({ base: '/api/threads/' + thread, cwd: 'D:\\file\\MORAI' });
    createTranscript(root, request).update('fixture', [{ id: 't' }], [
      { kind: 'tool', id: 'output', turnId: 't', generatedImage: true, media: [{ index: 0, type: 'image' }] },
      { kind: 'agentMessage', id: 'a', turnId: 't',
        text: '| 截图 | 相对路径 |\n|---|---|\n| ![启动页](/D:/file/MORAI/目录/截图%20+%201.png) | ![登录页](./目录/登录.png) |' },
      { kind: 'agentMessage', id: 'b', turnId: 't', text: '',
        html: '<img src="file:///d:/FILE/morai/目录/无文字.png" alt="无文字">' },
      { kind: 'agentMessage', id: 'c', turnId: 't',
        text: '![越界](D:/file/other/secret.png) ![上级](../secret.png) ![丢失](missing.png) ![非图片](./secret.txt)' }
    ]);
    const older = document.createElement('div');
    feed.append(older);
    renderMessageMarkup(older, '<img src="/Users/example/MORAI/目录/旧版.png" alt="旧版">', { base: '/api/threads/fixture' });
  });
  await page.waitForFunction(() => document.querySelectorAll('#image-test img').length === 5 &&
    [...document.querySelectorAll('#image-test img')].every(image => image.naturalWidth === 192 && image.src.startsWith('blob:')),
  null, { timeout: 5000 }).catch(async error => {
    throw new Error(`${error.message}\n${await page.locator('#image-test').innerHTML()}\n${diagnostics.join('\n')}`);
  });
  assert.equal(await page.getByAltText('无文字').isVisible(), true);
  assert.equal(await page.getByAltText('生成图片').isVisible(), true);
  assert.equal(await page.locator('#image-test .reply-image-error').count(), 4);
  assert.deepEqual(imageRequests.sort(), ['目录/截图 + 1.png', '目录/登录.png', '目录/无文字.png', '目录/旧版.png', 'missing.png'].sort());
  assert.deepEqual(publicImageRequests, []);
  await page.getByAltText('启动页').click({ timeout: 3000 });
  await page.locator('dialog.reply-image-preview[open] img').waitFor({ timeout: 2000 });
  const preview = page.locator('dialog.reply-image-preview');
  await preview.getByText('放大', { exact:true }).click();
  await preview.getByRole('button', { name:'适应窗口，当前 150%' }).click();
  assert.equal(await preview.isVisible(), true);
  await preview.getByRole('button', { name:'关闭' }).click();
  await page.locator('#image-test').evaluate(node => node.remove());

  const rowDownload = page.locator('.workspace-file-row').getByRole('button', { name: '再次下载', exact: true });
  async function verifyDownload(action, afterStart) {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 5000 }),
      action.click()
    ]).catch(async error => {
      throw new Error(`${error.message}\n${await page.locator('main').innerText()}\n${diagnostics.join('\n')}`);
    });
    afterStart?.(download);
    assert.equal(download.suggestedFilename(), file.name);
    assert.deepEqual(await readFile(await download.path()), bytes);
  }

  async function redownloadFromMessage() {
    await page.getByRole('link', { name: 'Mac 消息文件' }).click();
    const dialog = page.locator('dialog.workspace-preview-dialog[open]');
    await dialog.getByText(/此格式暂不支持预览/).waitFor({ timeout: 5000 });
    await verifyDownload(dialog.getByRole('button', { name: '再次下载' }));
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  }
  await verifyDownload(page.getByText('下载', { exact: true }), download => {
    assert.ok(releaseRemainder);
    assert.match(download.url(), /\/__morai-download\//);
    // Withhold the remaining bytes until the browser has opened the download.
    releaseRemainder();
  });
  await mkdir(join(directory, '目录'));
  await writeFile(join(directory, file.relPath), bytes);
  ranged = true;
  await redownloadFromMessage();
  assert.ok(interrupt > 0);
  assert.ok(ranges[interrupt].tag);
  assert.deepEqual(ranges[interrupt + 1], ranges[interrupt]);
  assert.equal(ranges.filter(r => r.range.startsWith('bytes=0-')).length, 1);
  ranged = false;
  bytes = randomBytes(180 * 1024);
  file.size = bytes.length;
  await page.getByRole('button', { name: '项目目录' }).click();
  await verifyDownload(rowDownload);
  await page.getByRole('button', { name: file.name, exact: false }).click();
  const previewDownload = page.locator('main .workspace-preview-actions').getByText('再次下载', { exact: true });
  await verifyDownload(previewDownload);
  await redownloadFromMessage();
  assert.equal(requests.length, 4);

  present = false;
  await previewDownload.click();
  await page.getByRole('status').filter({ hasText: '找不到该文件。' }).waitFor({ timeout: 5000 });
  assert.equal(new URL(page.url()).search, '?workspace-download-test');

  // Exercise the Android WebView message flow with a simulated system file picker.
  present = true;
  await page.evaluate(async () => {
    window.fileMessages = [];
    window.moraiFileSaver = {
      postMessage(message) {
        const request = JSON.parse(message);
        window.fileMessages.push(request);
        const result = request.action === 'open' && window.cancelSave ? { cancelled: true } :
          request.action === 'finish' ? { savedId: 'downloaded-bin' } : {};
        queueMicrotask(() => this.onmessage({ data: JSON.stringify(result) }));
      }
    };
    const { openWorkspaceFilesSheet } = await import('/workspace-files.js');
    const sheet = document.querySelector('main');
    sheet.replaceChildren();
    openWorkspaceFilesSheet({
      showSheet: () => sheet,
      api: async path => (await fetch(path)).json(),
      agentBase: () => '/api',
      threadId: 'fixture'
    });
  });
  await rowDownload.click();
  await page.getByRole('status').filter({ hasText: `已保存 ${file.name}` }).waitFor({ timeout: 5000 });
  const saved = await page.evaluate(() => window.fileMessages.splice(0));
  assert.deepEqual(saved[0], { action: 'open', name: file.name });
  assert.deepEqual(saved.at(-1), { action: 'finish' });
  assert.deepEqual(Buffer.concat(saved.slice(1, -1).map(({ bytes }) => Buffer.from(bytes, 'base64'))), bytes);

  await page.evaluate(() => { window.cancelSave = true; });
  await rowDownload.click();
  await page.getByRole('status').waitFor({ state: 'hidden', timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => window.fileMessages), [{ action: 'open', name: file.name }]);
  await page.locator('.workspace-file-main').click();
  await page.getByText('此格式暂不支持预览。可用其他应用打开。').waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: '用其他应用打开' }).click();
  assert.deepEqual(await page.evaluate(() => window.fileMessages.at(-1)), { action: 'view', savedId: 'downloaded-bin' });
  assert.equal(requests.length, 5);
});
