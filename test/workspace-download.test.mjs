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

test('安卓下载任务跨电脑显示进度，暂停和重试使用同一任务，重载页面能接回结果', { skip: !chrome }, async t => {
  const server = createRelayServer({ accessToken: 'test', staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await server.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ ...devices['Pixel 7'], serviceWorkers: 'block' });
  page.setDefaultTimeout(6000);
  await page.route('**/app.js?*', route => route.abort());
  const requests = [];
  let state = 'running', loaded = 524288;
  await page.exposeFunction('task', request => {
    requests.push(request);
    if (request.action === 'pause') state = 'paused';
    if (request.action === 'retry') state = 'running';
    return { token: request.token, state, loaded, total: 999999, savedId: state === 'done' ? 'local-copy' : undefined };
  });
  await page.addInitScript(() => {
    window.machine = 'A';
    const profile = id => ({ hostId: 'host-' + id, machineName: '电脑' + id, sessionToken: 'never-persist-in-history' });
    window.__moraiRelay = { getActiveProfile: () => profile(machine),
      getDownloadProfile: host => host === 'host-A' ? profile('A') : null };
    window.moraiBackgroundDownloads = {
      async postMessage(json) { this.onmessage({ data: JSON.stringify(await window.task(JSON.parse(json))) }); }
    };
  });
  async function open() {
    await page.evaluate(async () => {
      window.files = await import('/workspace-files.js');
      const dialog = document.getElementById('sheet');
      dialog.showModal();
      window.refreshMachine = files.setDownloadMachine(() => machine, document.getElementById('download-activity'), id => '电脑' + id);
      window.panel = () => files.showDownloads({ showSheet: () => document.getElementById('sheet-content') });
      panel();
      refreshMachine();
    });
  }
  await page.goto('http://127.0.0.1:' + port + '/');
  await open();
  await page.evaluate(() => {
    void files.downloadWorkspaceFile('/api/threads/t1/file?path=video.mp4&download=1', 'video.mp4').catch(() => {});
    panel();
  });
  const button = name => page.getByRole('button', { name, exact: true });
  await button('暂停').waitFor();
  assert.equal(requests[0].profile.hostId, 'host-A');
  assert.equal(requests[0].files[0].url, '/api/threads/t1/file?path=video.mp4&download=1');
  await page.evaluate(() => { window.machine = 'B'; refreshMachine(); panel(); });
  await page.getByText(/电脑A · video.mp4/).waitFor();
  assert.equal(await page.evaluate(() => files.getDownloadsSnapshot().activeCount), 1);
  await button('暂停').click();
  await page.getByText(/已暂停/).waitFor();
  await page.locator('.task-history-group summary').getByText('电脑A', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('morai:downloads:B')), null);
  await button('继续下载').click();
  await button('暂停').waitFor();
  state = 'failed';
  await button('继续下载').click();
  await button('暂停').waitFor();
  await page.evaluate(() => localStorage.setItem('morai:downloads:B', JSON.stringify([
    { name: 'video.mp4', status: '已完成', time: 1, savedId: 'b-copy', url: '/api/threads/t1/file?path=video.mp4&download=1' }
  ])));
  await page.reload();
  state = 'done';
  loaded = 999999;
  await open();
  await page.evaluate(() => {
    window.machine = 'B';
    window.moraiFileSaver = { postMessage(json) { window.viewed = JSON.parse(json); this.onmessage({ data: '{}' }); } };
    refreshMachine();
    panel();
  });
  const group = id => page.locator('.task-history-group[data-machine="' + id + '"]');
  await group('A').getByText(/已完成/).waitFor();
  await group('B').getByText('当前电脑').waitFor();
  await group('A').getByRole('button', { name: 'video.mp4', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.viewed), { action: 'view', savedId: 'local-copy' });
  const row = await page.evaluate(() => JSON.parse(localStorage.getItem('morai:downloads:A'))[0]);
  assert.equal(row.savedId, 'local-copy');
  assert.equal(row.loaded, loaded);
  assert.ok(!JSON.stringify(row).includes('never-persist-in-history'));
  assert.equal(new Set(requests.map(r => r.id)).size, 1);
  assert.deepEqual(requests.filter(r => r.action === 'retry').map(r => r.profile.hostId), ['host-A', 'host-A']);
  assert.equal(requests.filter(r => r.action === 'start').length, 1);
  page.once('dialog', d => d.accept());
  await group('A').getByRole('button', { name: /删除记录/ }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('morai:downloads:A')), null);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('morai:downloads:B'))[0].savedId), 'b-copy');
});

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
  // Two red VP8 frames, followed by virtual padding to exercise large-file playback.
  const clip = Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAHrEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggEiTbuMU6uEHFO7a1OsggHV7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECPQAAAAAAAFlSua9euAQAAAAAAAE7XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhB3NZQDgkLCBELqBEJqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMS4wMDAwMDAwMDAAH0O2ddnngQCjvYEAAIDwAgCdASoQABAAAEcIhYWIhYSIAgICdaoD+AP6Ag1NGAD+/W7z/+OZNzDE/45t//FhPA4oyP/xUQCjlYEB9ACxAQAFEKwAGAAYWC/0AAgAABxTu2uRu4+zgQC3iveBAfGCAXfwgQM=', 'base64');
  const videoSize = Math.round(238.8 * 1024 ** 2);
  const videoReads = [];
  let interrupt;
  let ranged = false;

  const desktop = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    if (req.headers['x-morai-internal-auth'] !== secret) return json(403, {});
    if (url.pathname === prefix + '/file' && url.searchParams.get('path') === '成片.webm') {
      if (url.searchParams.has('preview')) return json(200, { kind: 'video', mime: 'video/webm', size: videoSize });
      const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
      if (!match) return json(400, {});
      const size = url.searchParams.has('download') ? clip.length : videoSize;
      const start = Number(match[1]), end = Math.min(size - 1, Number(match[2]));
      if (start > end) return json(416, {});
      videoReads.push([start, end]);
      const part = Buffer.alloc(end - start + 1);
      if (start < clip.length) clip.copy(part, 0, start);
      res.writeHead(206, { 'Content-Length': part.length, 'Content-Range': `bytes ${start}-${end}/${size}`, ETag: `"video-${size}"` });
      return res.end(part);
    }
    if (url.pathname === `${prefix}/artifacts`) return json(200, { files: [file] });
    if (url.pathname === prefix + '/upload/sent-photo' ||
        url.pathname === `${prefix}/items/output` && url.searchParams.get('media') === '0') {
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
    if (request.url().startsWith(origin) && (request.resourceType() === 'image' || /\/(file\?|upload\/)/.test(request.url()))) {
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
      { kind: 'userMessage', id: 'sent', turnId: 't', text: '我的图片',
        attachments: [{ kind: 'image', name: '手机截图.png', url: '/api/threads/fixture/upload/sent-photo' }] },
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
  await page.waitForFunction(() => document.querySelectorAll('#image-test img').length === 6 &&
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
  const conversation = page.url();
  const pages = page.context().pages().length;
  const photo = page.locator('#image-test .userMessage .message-photo');
  assert.equal(await photo.getAttribute('href'), null);
  await photo.tap();
  await preview.locator('.reply-image-save:visible').waitFor();
  assert.equal(await preview.locator('img').evaluate(img => img.naturalWidth), 192);
  assert.match(await preview.locator('.reply-image-save').getAttribute('href'), /^blob:/);
  assert.equal(await preview.locator('.reply-image-save').getAttribute('download'), '手机截图.png');
  await preview.getByText('放大', { exact: true }).tap();
  await preview.getByRole('button', { name: '适应窗口，当前 150%' }).tap();
  await preview.getByRole('button', { name: '关闭' }).tap();
  await preview.waitFor({ state: 'detached' });
  assert.equal(page.url(), conversation);
  assert.equal(page.context().pages().length, pages);
  assert.deepEqual(publicImageRequests, []);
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

  // A previous iPad download record only identifies the project file.
  // Reopen it through the encrypted connection, even in desktop-site mode.
  await page.evaluate(async size => {
    delete window.moraiFileSaver;
    Object.defineProperties(navigator, {
      platform: { value: 'MacIntel' }, maxTouchPoints: { value: 5 },
      canShare: { value: ({ files }) => files[0].type === 'video/webm' },
      share: { value: async ({ files: [f] }) => {
        if (window.cancelShare) throw new DOMException('', 'AbortError');
        window.videoShare = [f.name, f.type, f.size, navigator.userActivation.isActive];
      } }
    });
    const { setDownloadMachine, showDownloads } = await import('/workspace-files.js?ipad');
    const url = '/api/threads/fixture/file?' + new URLSearchParams({ path: '成片.webm', download: '1' });
    localStorage.setItem('morai:downloads:ipad', JSON.stringify([{ url, name: '成片.webm', loaded: size, time: 1, status: '已完成' }]));
    setDownloadMachine(() => 'ipad');
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    dialog.showModal();
    showDownloads({ showSheet: () => dialog, api: async path => (await fetch(path)).json() });
  }, videoSize);
  // The other machine's downloads stay visible when opening the iPad history.
  const ipad = page.locator('.task-history-group[data-machine="ipad"]');
  await ipad.getByText('当前电脑', { exact: true }).waitFor({ timeout: 3000 });
  assert.ok(await page.locator('.task-history-group:not([data-machine="ipad"]) .download-history-entry').count() > 0);
  const history = ipad.locator('.download-history-entry');
  await history.getByText(/保存位置未确认/).waitFor({ timeout: 3000 });
  await history.getByRole('button', { name: '成片.webm', exact: true }).click();
  const videoDialog = page.locator('.workspace-preview-dialog');
  const player = videoDialog.locator('video');
  assert.match(await player.getAttribute('src'), /^\/__morai-video\/[a-f0-9-]+$/);
  assert.equal(await player.getAttribute('preload'), 'none');
  assert.equal(videoReads.length, 0);
  const response = page.waitForResponse(res => res.url().includes('/__morai-video/'), { timeout: 5000 });
  await player.evaluate(video => { void video.play().catch(() => {}); });
  assert.equal((await response).status(), 206);
  for (let i = 0; !videoReads.length && i < 100; i++) await delay(20);
  assert.deepEqual(videoReads[0], [0, 262143]);
  assert.ok(videoReads.length < 30);
  assert.ok(!publicImageRequests.some(url => url.includes(encodeURIComponent('成片.webm'))));
  // The user can save the current version, then retry a cancelled share without refetching.
  await videoDialog.getByText('准备保存视频').click();
  await page.waitForFunction(() => document.querySelector('.workspace-preview-dialog video')?.videoWidth === 16, null, { timeout: 6000 });
  await page.evaluate(() => { window.cancelShare = true; });
  const share = videoDialog.getByText('存储或分享', { exact: true });
  await share.click({ timeout: 5000 });
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('morai:downloads:ipad'))[0].status === '已取消');
  const reads = videoReads.length;
  await page.evaluate(() => { window.cancelShare = false; });
  await share.click();
  assert.deepEqual(await page.evaluate(() => window.videoShare), ['成片.webm', 'video/webm', clip.length, true]);
  assert.equal(videoReads.length, reads);
  const [savedVideo] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), videoDialog.getByText('浏览器下载').click()]);
  assert.equal(savedVideo.suggestedFilename(), '成片.webm');
  assert.deepEqual(await readFile(await savedVideo.path()), clip);
  await videoDialog.getByText('关闭').click();
  await history.getByText(/已交给系统分享/).waitFor({ timeout: 3000 });

  // Run the actual APK transport independently of the paired UI. Drop the
  // original page and stop after a partial write, then recreate the reader.
  await t.test('独立下载连接在聊天页关闭后续传，原文件被替换时拒绝拼接', async () => {
    const worker = await browser.newPage({ storageState: await page.context().storageState(), serviceWorkers: 'block' });
    await worker.route('**/app.js?*', route => route.abort());
    await worker.route('**/android-download.js', route => route.fulfill({
      contentType: 'text/javascript', path: join(process.cwd(), 'mobile/android-download.js')
    }));
    await worker.goto(origin + '/?service-download');
    const url = prefix + '/file?' + new URLSearchParams({ path: file.relPath, download: '1' });
    ranged = true;
    bytes = randomBytes(830000);
    await writeFile(join(directory, file.relPath), bytes);
    ranges.length = 0;
    await worker.evaluate(async url => {
      const { transfer } = await import('/android-download.js');
      const profiles = JSON.parse(localStorage.getItem('morai:relay:profiles:v1'));
      const profile = profiles[localStorage.getItem('morai:relay:active-host:v1')];
      const identity = JSON.parse(localStorage.getItem('morai:relay:client-identity:v1'));
      const file = { url };
      window.pieces = [];
      window.readFilePart = async stop => {
        const events = [];
        await transfer({ profile, identity, binary: true, files: [file] }, async message => {
          if (message instanceof ArrayBuffer) {
            const bytes = new Uint8Array(message);
            window.pieces.push(bytes);
            if (stop) { file.offset = bytes.length; throw Error('模拟暂停'); }
          } else {
            events.push(message);
            if (message.action === 'begin') Object.assign(file, { length: message.length, tag: message.tag });
          }
        });
        return events;
      };
    }, url);
    await page.close();
    const first = await worker.evaluate(() => window.readFilePart(true));
    assert.equal(first[0].action, 'begin');
    assert.equal(first.at(-1).message, '模拟暂停');
    const rest = await worker.evaluate(() => window.readFilePart(false));
    assert.equal(rest.at(-1).action, 'finish');
    assert.equal(ranges[1].tag, first[0].tag);
    assert.equal(ranges[1].range, 'bytes=262144-829999');
    const received = await worker.evaluate(async () => {
      const input = await new Blob(window.pieces).arrayBuffer();
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', input)));
    });
    assert.deepEqual(received, Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))));
    await writeFile(join(directory, file.relPath), '已被替换');
    const changed = await worker.evaluate(() => window.readFilePart(false));
    assert.equal(changed.at(-1).action, 'error');
    assert.equal(changed.at(-1).restart, true);
  });
});
