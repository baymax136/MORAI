import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { readFile, realpath } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile, truncate } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as tcpServer } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, devices } from 'playwright-core';
import { WebSocket, WebSocketServer } from 'ws';
import { createRelayDeviceStore, loadOrCreateHostIdentity } from '../lib/relay-devices.mjs';
import { createRelayHostManager } from '../lib/relay-host.mjs';
import { createRelayClient } from '../lib/relay-client.mjs';
import { generateIdentityKeyPair } from '../lib/tunnel-crypto.mjs';
import { createShareLinks } from '../lib/share-links.mjs';
import { createRelayAuthStore } from '../relay-server/auth-store.mjs';
import { encodeRelayPairingPayload } from '../lib/tunnel-mux.mjs';
import { streamWorkspaceFile } from '../lib/workspace-files.mjs';
import { createWorkspaceWeb } from '../lib/workspace-web.mjs';
import { createRelayServer } from '../relay-server/server.mjs';
import { temporaryFilePath } from '../public/workspace-link.js';
import { videoEngine } from '../public/video-player.js';

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return server.address().port;
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'morai-project-web-'));
  const web = createWorkspaceWeb({ addresses: () => ['127.0.0.1'] });
  t.after(async () => {
    web.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await mkdir(join(root, '游戏'));
  await writeFile(join(root, '游戏', '首页.html'), '<!doctype html><meta charset=utf-8>' +
    '<script src="/app.js" type=module></script><button>测试</button><video playsinline controls src="clip.webm"></video>');
  await writeFile(join(root, '游戏', 'app.js'), 'import { label } from "./level.mjs";' +
    'document.querySelector("button").onclick=async e=>{e.target.textContent=label+await fetch("./level.json").then(r=>r.json())};');
  await writeFile(join(root, '游戏', 'level.mjs'), 'export const label="level"');
  await writeFile(join(root, '游戏', 'level.json'), '42');
  await writeFile(join(root, '游戏', 'credentials.json'), 'private');
  await writeFile(join(root, 'private.json'), 'outside');
  const clip = Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAHrEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggEiTbuMU6uEHFO7a1OsggHV7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECPQAAAAAAAFlSua9euAQAAAAAAAE7XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhB3NZQDgkLCBELqBEJqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMS4wMDAwMDAwMDAAH0O2ddnngQCjvYEAAIDwAgCdASoQABAAAEcIhYWIhYSIAgICdaoD+AP6Ag1NGAD+/W7z/+OZNzDE/45t//FhPA4oyP/xUQCjlYEB9ACxAQAFEKwAGAAYWC/0AAgAABxTu2uRu4+zgQC3iveBAfGCAXfwgQM=', 'base64');
  await writeFile(join(root, '游戏', 'clip.webm'), clip);
  return { root, web, clip };
}

async function start(web, root, options) {
  const result = await web.start('device', root, { mode: 'lan', ...options });
  const opened = await fetch(result.url, { redirect: 'manual' });
  assert.equal(opened.status, 303);
  const cookie = opened.headers.get('set-cookie').split(';')[0];
  const { origin } = new URL(result.url);
  const request = (path, init) => fetch(origin + path, { redirect: 'manual', ...init,
    headers: { cookie: cookie + '; morai_private=dont-forward', ...init?.headers } });
  return { ...result, origin, cookie, request, entry: opened.headers.get('location') };
}

const lanShare = { scope: 'lan', minutes: 10 };
const relayShare = { scope: 'relay', minutes: 60 };

const videoQA = process.env.MORAI_VIDEO_QA === '1';

async function makeVideo(root, name = '长视频.mp4', duration = 76) {
  await promisify(execFile)(process.env.MORAI_FFMPEG_PATH || 'ffmpeg', [
    '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
    '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000', '-t', String(duration),
    '-c:v', 'libx264', '-threads', '5', '-b:v', '8M', '-g', '60', '-preset', 'ultrafast',
    '-c:a', 'aac', '-movflags', 'faststart', join(root, name)
  ], { windowsHide: true, timeout: 60000 });
}

test('视频切片校验范围和文件版本，支持乱序定位、缓存复用、下载原画及分享撤销', {
  skip: !videoQA, timeout: 45000
}, async t => {
  const { web, root } = await fixture(t);
  await makeVideo(root, 'movie.mp4', 12);
  await makeVideo(root, 'other.mp4', 4);
  const { request, origin, id } = await start(web, root, { file: 'movie.mp4' });
  const get = part => request('/movie.mp4?__morai_hls=' + part);
  const { version, levels } = await (await get('info')).json();
  assert.deepEqual(levels.map(l => l.quality), [360, 480, 720]);
  const master = await (await get(version + '-master.m3u8')).text();
  assert.match(master, /BANDWIDTH=1000000/);
  const list = await (await get(version + '-360.m3u8')).text();
  assert.equal(list.match(/#EXTINF:2.00000/g).length, 6);
  const read = async () => Buffer.from(await (await get(version + '-360-4.ts')).arrayBuffer());
  const [a, b] = await Promise.all([read(), read()]);
  assert.equal(a[0], 0x47);
  assert.ok(a.length > 40000 && a.length < 250000);
  assert.deepEqual(a, b);
  assert.deepEqual(a, await read());
  assert.equal((await request('/other.mp4?__morai_hls=info')).status, 403);
  assert.equal((await fetch(origin + '/movie.mp4?__morai_hls=info')).status, 403);
  assert.equal((await get(version + '-360-6.ts')).status, 416);
  assert.equal((await get(version + '-4096-0.ts')).status, 404);
  assert.equal((await get('bad')).status, 400);
  const raw = await request('/movie.mp4', { headers: { Range: 'bytes=0-1023' } });
  assert.equal(raw.status, 206);
  assert.equal(Buffer.from(await raw.arrayBuffer()).toString('ascii', 4, 8), 'ftyp');
  await truncate(join(root, 'movie.mp4'), 1000);
  assert.equal((await get(version + '-360-4.ts')).status, 412);
  web.stop('device', id);
  await assert.rejects(get('info'));
});


test('项目服务只为当前访客生成视频流，授权过期不再提供缓存片段', { skip: !videoQA, timeout: 25000 }, async t => {
  const { root, web } = await fixture(t);
  await makeVideo(root, 'private.mp4', 10);
  let allowed = true;
  const port = await listen(t, createServer(async (req, res) => {
    if (req.url === '/') return res.writeHead(200, {
      'Set-Cookie': 'visitor=yes; HttpOnly', 'Content-Type': 'text/html'
    }).end('<video src="/watch?k=1"></video>');
    if (req.url !== '/watch?k=1' || !allowed || req.headers.cookie !== 'visitor=yes') return res.writeHead(403).end();
    await streamWorkspaceFile(root, 'private.mp4', req, res, false);
  }));
  const { request } = await start(web, root, { port });
  const read = part => request('/watch?k=1&__morai_hls=' + part);
  assert.equal((await read('info')).status, 403);
  const page = await request('/', { headers: { accept: 'text/html' } });
  assert.match(await page.text(), /morai-video\/player/);
  const meta = await (await read('info')).json();
  const part = meta.version + '-480-2.ts';
  const response = await read(part);
  assert.equal(response.status, 200);
  assert.ok((await response.arrayBuffer()).byteLength > 30000);
  allowed = false;
  assert.equal((await read(part)).status, 403);
});

test('手机文件预览与隔离 HTML 共用视频流，页面只能读取声明的视频', {
  skip: !videoQA || !chrome, timeout: 42000
}, async t => {
  const { root, web } = await fixture(t);
  await makeVideo(root, 'movie.mp4', 18);
  const { request } = await start(web, root, { file: 'movie.mp4' });
  const relay = createRelayServer({ accessToken: 'test-video', staticDir: '', stunUrls: [], logger: { log() {} } });
  const origin = 'http://127.0.0.1:' + (await relay.listen({ host: '127.0.0.1', port: 0 })).port;
  t.after(() => relay.close());
  const { page } = await browserPage(t, origin);
  const requests = [];
  await page.route('**/api/threads/movie/file?*', async route => {
    const url = new URL(route.request().url());
    requests.push(url.searchParams.get('path'));
    const part = url.searchParams.get('__morai_hls');
    if (!part) return route.abort();
    const response = await request('/movie.mp4?__morai_hls=' + part);
    await route.fulfill({ body: Buffer.from(await response.arrayBuffer()), status: response.status,
      contentType: response.headers.get('content-type') });
  });
  await page.evaluate(async () => {
    document.body.replaceChildren();
    window.__moraiRelay = { active: true };
    const { renderPreview } = await import('/workspace-preview.js');
    const scope = window.videoScope = new AbortController();
    await renderPreview(document.body, { kind: 'video', name: 'movie.mp4', mime: 'video/mp4', adaptiveVideo: true, size: 18000000 },
      '/api/threads/movie/file?path=movie.mp4', scope.signal, null, null, () => {});
    const v = document.querySelector('video');
    v.muted = true;
    await v.play();
  });
  await page.waitForFunction(() => document.querySelector('video').currentTime > 2);
  assert.ok(requests.length >= 4);
  await page.evaluate(async () => {
    window.videoScope.abort();
    document.body.replaceChildren();
    const { projectPreview } = await import('/workspace-html.js');
    const scope = window.frameScope = new AbortController();
    await projectPreview(document.body, { relPath: 'test.html', text: '<video controls muted src="movie.mp4"></video>' },
      '/api/threads/movie/file?path=test.html', scope.signal, document.createElement('p'));
  });
  const frame = page.frames()[1];
  await frame.locator('video').evaluate(v => v.play());
  await frame.waitForFunction(() => document.querySelector('video').currentTime > 2, null, { timeout: 12000 });
  const denied = await frame.evaluate(() => new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => resolve(data.error);
    parent.postMessage({ type: 'morai:project-video', path: '/other.mp4?__morai_hls=info' }, '*', [port2]);
  }));
  assert.equal(denied, true);
  assert.deepEqual([...new Set(requests)], ['movie.mp4']);
  await page.evaluate(() => window.frameScope.abort());
  // Drain the last prefetched segment before the fixture closes its sockets.
  await page.unrouteAll({ behavior: 'wait' });
});

test('电脑和手机的画质与信息控件默认隐藏，点按才显示，切换视频和超时后收起', {
  skip: !chrome, timeout: 30000
}, async t => {
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  for (const mobile of [false, true]) {
    const page = await browser.newPage(mobile ? devices['Pixel 7'] : {});
    page.setDefaultTimeout(4000);
    await page.clock.install();
    await page.setContent('<!doctype html><meta name="viewport" content="width=device-width">' +
      '<style>video { display:block; width:300px; height:220px }</style>' +
      '<video controls playsinline muted></video><video controls playsinline muted></video>');
    await page.addScriptTag({ content: 'window.engine = (' + videoEngine.toString() + ')()' });
    await page.evaluate(async () => {
      window.scope = new AbortController();
      for (const video of document.querySelectorAll('video')) {
        // A real media element with no external files or codec dependencies.
        const canvas = document.createElement('canvas');
        video.srcObject = canvas.captureStream(1);
        canvas.getContext('2d').fillRect(0, 0, 120, 120);
        await window.engine.mount(video, {
          url: '/movie.mp4', local: true, signal: window.scope.signal, original: () => '/movie.mp4',
          read: async () => Response.json({ version: 'a'.repeat(24), levels: [{ quality: 360 }, { quality: 720 }] })
        });
      }
    });
    const videos = page.locator('video');
    const select = page.getByLabel('视频清晰度');
    const button = page.getByLabel('播放信息');
    async function tap(index) {
      // The desktop player's native double-click timer uses real time, not the page clock.
      if (!mobile) await delay(550);
      await videos.nth(index)[mobile ? 'tap' : 'click']({ position: { x: 35, y: 40 } });
    }
    async function hidden() {
      assert.equal(await select.count(), 2);
      assert.equal(await page.locator('select:visible, button:visible, output:visible').count(), 0);
    }
    await hidden();
    if (!mobile) {
      await page.mouse.move(32, 42);
      await hidden();
      await page.mouse.down();
      await page.mouse.move(160, 42, { steps: 3 });
      await page.mouse.up();
      await hidden();
    }
    await tap(0);
    assert.equal(await select.first().isVisible(), true);
    assert.equal(await button.first().isVisible(), true);
    await page.clock.fastForward(3100);
    await hidden();
    await tap(0);
    await button.first().click();
    assert.equal(await page.locator('output:visible').count(), 1);
    await page.clock.fastForward(8100);
    await hidden();
    await tap(0);
    await tap(1);
    assert.equal(await select.first().isVisible(), false);
    assert.equal(await select.last().isVisible(), true);
    await tap(1);
    await hidden();
    await tap(0);
    await select.first().selectOption('original');
    await hidden();
    await tap(0);
    await page.keyboard.press('Escape');
    await hidden();
    await tap(1);
    await page.evaluate(() => window.scope.abort());
    assert.equal(await select.count(), 0);
    await page.close();
  }
});

async function showVideoControls(frame) {
  const select = frame.getByLabel('视频清晰度').first();
  assert.equal(await select.isVisible(), false);
  await frame.locator('video').first().tap({ position: { x: 32, y: 30 } });
  await select.waitFor({ state: 'visible', timeout: 2000 });
  return select;
}

test('网页隧道在电脑转码组件就绪后补齐画质并从原画当前位置继续播放', {
  skip: !chrome || !videoQA, timeout: 35000
}, async t => {
  const { web, root } = await fixture(t);
  await makeVideo(root, 'movie.mp4', 18);
  const { request } = await start(web, root, { file: 'movie.mp4' });
  const relay = createRelayServer({ accessToken: 'test-video', staticDir: '', stunUrls: [], turnUrls: [], logger: { log() {} } });
  const origin = 'http://127.0.0.1:' + (await relay.listen({ host: '127.0.0.1', port: 0 })).port;
  t.after(() => relay.close());
  const { page } = await browserPage(t, origin);
  let probes = 0;
  const ready = Promise.withResolvers();
  t.after(() => ready.resolve());
  await page.route('**/movie.mp4*', async route => {
    const url = new URL(route.request().url());
    const part = url.searchParams.get('__morai_hls');
    if (part === 'info') {
      if (!probes++) return route.fulfill({ json: { preparing: true } });
      await ready.promise;
    }
    const response = await request(url.pathname + url.search);
    await route.fulfill({ body: Buffer.from(await response.arrayBuffer()),
      headers: Object.fromEntries(response.headers), status: response.status });
  });
  await page.evaluate(async () => {
    const { videoEngine } = await import('/video-player.js');
    const video = document.createElement('video');
    video.controls = video.muted = true;
    video.style.width = '100%';
    document.body.replaceChildren(video);
    window.videoScope = new AbortController();
    await videoEngine().mount(video, {
      url: '/movie.mp4', play: true, original: () => '/movie.mp4',
      signal: window.videoScope.signal, load: () => import('/hls-light.js')
    });
  });
  const select = await showVideoControls(page);
  assert.equal(await select.isDisabled(), true);
  await page.getByLabel('播放信息').click();
  assert.match(await page.locator('output:visible').last().innerText(), /正在准备转码组件/);
  await page.touchscreen.tap(14, 720);
  assert.equal(await select.isVisible(), false);
  await page.locator('video').evaluate(video => { video.currentTime = 5; });
  ready.resolve();
  await page.waitForFunction(() => {
    const v = document.querySelector('video');
    return v.currentSrc.startsWith('blob:') && v.currentTime > 6 && !v.paused;
  }, null, { timeout: 17000 });
  assert.equal(await select.isEnabled(), true);
  assert.deepEqual(await select.locator('option').evaluateAll(options => options.map(o => o.value)),
    ['auto', '360', '480', '720', 'original']);
  assert.equal(probes, 2);
  await page.setViewportSize({ width: 850, height: 410 });
  await showVideoControls(page);
  await select.selectOption('360');
  assert.equal(await select.isVisible(), false);
  await page.waitForFunction(() => document.querySelector('video').videoWidth === 640);
  await page.evaluate(() => window.videoScope.abort());
  await page.unrouteAll({ behavior: 'wait' });
});

// Shape entire encrypted WS frames after the relay, not just the manifest or
// the browser's unrelated HTTP requests. All video streams share one budget.
async function throttle(page, initial) {
  let mbps = initial, next = 0, bytes = 0;
  await page.routeWebSocket('**/*', socket => {
    const remote = socket.connectToServer();
    let closed = false, deliveries = Promise.resolve();
    socket.onClose(() => { closed = true; remote.close(); });
    // Closing early would drop the in-flight revocation message.
    remote.onClose((code, reason) => {
      setTimeout(() => { if (!closed && !page.isClosed()) void socket.close({ code, reason }); },
        Math.max(0, Math.ceil(next - performance.now())) + 25);
    });
    remote.onMessage(data => {
      const now = performance.now();
      const size = typeof data === 'string' ? Buffer.byteLength(data) : data.length;
      bytes += size;
      next = Math.max(next, now + 90) + size * 8 / (1000 * mbps);
      const due = next;
      deliveries = deliveries.then(async () => {
        const remaining = due - performance.now();
        if (remaining > 0) await delay(Math.ceil(remaining));
        if (!closed && !page.isClosed()) socket.send(data);
      });
    });
  });
  return { set: speed => { mbps = speed; }, total: () => bytes };
}

function trackPlayback() {
  const stats = window.playStats = { first: 0, stalls: 0, waiting: 0, widths: [], errors: [] };
  let waiting;
  for (const event of ['playing', 'waiting', 'resize', 'error', 'seeking']) document.addEventListener(event, e => {
    const v = e.target;
    if (!(v instanceof HTMLVideoElement)) return;
    if (event === 'error') stats.errors.push(v.error?.message);
    if (event === 'resize' && v.videoWidth) stats.widths.push(v.videoWidth);
    if (event === 'seeking') waiting = 0;
    if (event === 'waiting' && stats.first && !v.seeking && !v.paused) waiting ||= performance.now();
    if (event === 'playing') {
      stats.first ||= Math.round(performance.now());
      if (waiting && performance.now() - waiting > 100) {
        stats.stalls++;
        stats.waiting += Math.round(performance.now() - waiting);
      }
      waiting = 0;
    }
  }, true);
}

test('加密中继视频连续十分钟变速播放', {
  skip: !chrome || process.env.MORAI_VIDEO_SOAK !== '1', timeout: 720000
}, async t => {
  const { links, root } = await sharing(t);
  await makeVideo(root, 'long.mp4', 612);
  const link = await links.create('owner', { ...relayShare, file: 'long.mp4' }, { cwd: root });
  const browser = await chromium.launch({ executablePath: chrome, args: ['--autoplay-policy=no-user-gesture-required'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ ...devices['Pixel 7'] });
  const network = await throttle(page, 2);
  await page.addInitScript(trackPlayback);
  await page.goto(link.url);
  const speeds = [2, 1, 4, 1, 2, 6, 1, 2, 1, 2];
  for (const [index, speed] of speeds.entries()) {
    network.set(speed);
    await page.waitForFunction(seconds => document.querySelector('video')?.currentTime >= seconds,
      60 * (index + 1), { timeout: 85000 });
    console.log(JSON.stringify({ minutes: index + 1, speed, bytes: network.total(),
      ...await page.evaluate(() => ({ ...playStats, elapsed: Math.round(performance.now()) })) }));
  }
  const stats = await page.evaluate(() => playStats);
  assert.ok(stats.waiting < 6000);
  assert.deepEqual(stats.errors, []);
  assert.ok(stats.widths.includes(640) && stats.widths.includes(1280));
});

test('公网视频和含视频的网页在 1、2 Mbps 加密中继下播放，带宽变化时调整画质', {
  skip: !chrome || !videoQA, timeout: 160000
}, async t => {
  const { links, root } = await sharing(t);
  await makeVideo(root);
  await writeFile(join(root, 'video.html'), '<video controls muted playsinline><source src="长视频.mp4"></video>' +
    '<video controls muted playsinline src="长视频.mp4"></video><button onclick="const v=document.createElement(\'video\');v.controls=v.muted=v.autoplay=true;v.src=\'长视频.mp4\';document.body.append(v)">动态</button>');
  const browser = await chromium.launch({ executablePath: chrome, args: ['--autoplay-policy=no-user-gesture-required'] });
  t.after(() => browser.close());
  for (const [file, speed] of [['video.html', 1], ['长视频.mp4', 2]]) {
    const link = await links.create('owner', { ...relayShare, file }, { cwd: root });
    const page = await browser.newPage({ ...devices['Pixel 7'] });
    const errors = [];
    page.on('pageerror', e => { errors.push(e.message); t.diagnostic(e.stack); });
    const network = await throttle(page, speed);
    await page.addInitScript(trackPlayback);
    await page.goto(link.url);
    const embedded = file.endsWith('html');
    await page.locator(embedded ? 'iframe' : 'video').waitFor({ timeout: 12000 });
    const frame = embedded ? page.frames()[1] : page.mainFrame();
    if (embedded) {
      await frame.locator('video').first().waitFor();
      assert.equal(await frame.evaluate(() => origin), 'null');
      assert.equal(await frame.evaluate(() => document.querySelector('video').currentSrc), '');
      assert.ok(network.total() < 80000, '网页首屏不能下载视频或播放器');
      // The opaque runner replaces its initial document with document.open().
      await frame.evaluate(trackPlayback);
      await frame.locator('video').first().evaluate(v => v.play());
    }
    await frame.waitForFunction(() => document.querySelector('video').currentTime > 2, null, { timeout: 18000 });
    if (!embedded) {
      network.set(6);
      await showVideoControls(frame);
      await page.getByRole('button', { name: '播放信息' }).click();
      await frame.waitForFunction(() => document.querySelector('video').videoWidth >= 1200, null, { timeout: 24000 })
        .catch(async error => {
          t.diagnostic(JSON.stringify({ stats: await frame.evaluate(() => playStats),
            info: await page.locator('output').last().textContent() }));
          throw error;
        });
      network.set(1);
    }
    await frame.waitForFunction(() => document.querySelector('video').currentTime > 21, null, { timeout: 35000 });
    const stats = await frame.evaluate(() => ({ ...playStats, position: document.querySelector('video').currentTime,
      src: document.querySelector('video').src.slice(0, 12) }));
    t.diagnostic(JSON.stringify({ file, speed, bytes: network.total(), ...stats }));
    assert.equal(stats.stalls, 0);
    assert.deepEqual(stats.errors, []);
    assert.match(stats.src, /^blob:/);
    assert.ok(stats.first > 0);
    if (embedded) {
      assert.ok(stats.widths.includes(640));
      const select = await showVideoControls(frame);
      await select.waitFor({ state: 'hidden', timeout: 5000 });
      assert.equal(await frame.locator('video').nth(1).evaluate(v => v.currentSrc), '');
      await frame.locator('video').first().evaluate(v => v.pause());
      network.set(5);
      await frame.getByText('动态').click();
      await frame.waitForFunction(() => document.querySelectorAll('video')[2]?.currentTime > 1, null, { timeout: 12000 });
    } else {
      network.set(4);
      await frame.locator('video').evaluate(v => { v.currentTime = 60; });
      await frame.waitForFunction(() => document.querySelector('video').currentTime > 61, null, { timeout: 10000 });
      const select = await showVideoControls(frame);
      await select.selectOption('360');
      assert.equal(await select.isVisible(), false);
      await frame.waitForFunction(() => document.querySelector('video').videoWidth === 640, null, { timeout: 10000 });
    }
    assert.deepEqual(errors, []);
    links.revoke('owner', link.id);
    await page.locator('main:empty').waitFor({ state: 'attached', timeout: 10000 }).catch(async error => {
      t.diagnostic(await page.locator('aside').innerText());
      throw error;
    });
    await page.close();
  }
});


test('局域网分享可由多人重复打开，各有登录状态，撤销、过期和仅本机限制独立生效', async t => {
  const { root, clip } = await fixture(t);
  const links = createShareLinks({ addresses: () => ['127.0.0.1'] });
  t.after(() => links.close());
  const project = { cwd: root };
  async function open(url) {
    const boot = await fetch(url, { redirect: 'manual' });
    assert.equal(boot.status, 303);
    const cookie = boot.headers.get('set-cookie').split(';')[0];
    return (path, headers) => fetch(new URL(path, url), { headers: { ...headers, cookie } });
  }
  const server = createServer((req, res) => {
    if (req.url === '/login') res.setHeader('set-cookie', 'account=1');
    res.end(req.headers.cookie || 'guest');
  });
  const port = await listen(t, server);
  const link = await links.create('one', { ...lanShare, port }, project);
  const a = await open(link.url), b = await open(link.url);
  assert.equal((await fetch(new URL('/', link.url))).status, 403);
  assert.equal(await (await a('/login')).text(), 'guest');
  assert.equal(await (await a('/')).text(), 'account=1');
  assert.equal(await (await b('/')).text(), 'guest');
  assert.equal((await b('/', { origin: 'https://example.com' })).status, 403);
  assert.deepEqual(links.list('two').links, []);
  links.revoke('two', link.id);
  assert.equal(links.list('one').links.length, 1);
  links.revoke('one', link.id);
  await assert.rejects(b('/'));
  await assert.rejects(links.create('one', { ...lanShare, port }, { cwd: root, blocked: [port] }));
  await assert.rejects(links.create('one', { ...relayShare, port }, project), { status: 409 });
  await assert.rejects(createShareLinks({ allowLan: false }).create('one', { ...lanShare, port }, project), { status: 409 });
  const media = await links.create('one', { ...lanShare, file: '游戏/clip.webm' }, project);
  const get = await open(media.url);
  const range = await get('/clip.webm', { range: 'bytes=0-13' });
  assert.equal(range.status, 206);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), clip.subarray(0, 14));
  assert.equal((await get('/app.js')).status, 403);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const chat = await links.create('one', { ...lanShare, messages: [{ kind: 'userMessage', text: '私人提问' }] });
  t.mock.timers.tick(600001);
  assert.equal(links.list('one').links.length, 0);
  t.mock.timers.reset();
  await assert.rejects(fetch(chat.url));
});

async function sharing(t, subscription = false) {
  const { root, clip } = await fixture(t);
  const store = subscription && await createRelayAuthStore({ sqlitePath: ':memory:', trialDays: 3 });
  const registration = store && await store.registerUser({ email: 'share-test@example.com', password: 'share-test-pass' });
  const accessToken = registration?.relayKey || 'fixture-key';
  const relay = createRelayServer({ ...(store ? { authStore: store, adminToken: 'test-admin-only' } : { accessToken }),
    staticDir: '', stunUrls: [], turnSecret: 'fixture', turnUrls: ['turn:example.invalid:3478'], logger: { log() {} } });
  const origin = 'http://127.0.0.1:' + (await relay.listen({ host: '127.0.0.1', port: 0 })).port;
  const identity = await loadOrCreateHostIdentity(root, 'share-test');
  let host;
  const links = createShareLinks({ identity: () => identity, relayOrigin: () => host.shareOrigin(),
    changed: () => host.syncShares(), addresses: () => ['127.0.0.1'] });
  const devices = createRelayDeviceStore(root);
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.close();
    links.close();
    host.close();
    await relay.close();
    if (store) await store.close();
  });
  host = createRelayHostManager({
    getIdentity: () => identity, deviceStore: devices, shareLinks: links,
    getConfig: () => ({ enabled: true, relays: [origin], accessToken, enableP2p: false }),
    verifyPairingCode: () => false, localPort: 1, localHost: '127.0.0.1:1', localOrigin: 'http://127.0.0.1:1',
    internalAuthToken: 'never-forward', logger: { log() {} }
  });
  host.sync();
  for (let i = 0; i < 100 && !host.shareOrigin(); i++) await delay(40);
  assert.equal(host.shareOrigin(), origin);
  async function guest(link, wrong) {
    const [hostId, hostPublicKey, id, token] = new URL(link.url).hash.slice(1).split('.');
    const client = createRelayClient({ hostId, hostPublicKey, relays: [origin], clientKeyPair: await generateIdentityKeyPair(),
      share: { id, token: wrong || token }, WebSocketImpl: WebSocket });
    clients.push(client);
    await client.connect();
    return client;
  }
  return { root, clip, links, devices, guest, origin, accessToken, host, store, user: registration?.user };
}

test('长链接按原址恢复，持久化只读文字，禁用可恢复，撤销、终止和一个月到期后清除记录', async t => {
  const { root } = await fixture(t);
  const dir = join(root, 'shared');
  const origin = 'https://example.invalid';
  const options = { dir, relayOrigin: () => origin, identity: () => ({ hostId: 'host', publicKeyB64: 'pk' }),
    addresses: () => ['127.0.0.1'] };
  let links = createShareLinks(options);
  t.after(() => links.close());
  const data = { scope: 'relay', title: '仅分享这条', expiresAt: Date.now() + 31 * 86400000,
    messages: [{ kind: 'userMessage', text: '只读文字', attachments: [{ url: 'private' }] }], threadId: 'private' };
  const file = link => join(dir, link.id + '.json');
  const remote = await links.create('owner', data);
  const lan = await links.create('owner', { ...data, scope: 'lan' });
  const token = remote.url.split('.').at(-1);
  assert.doesNotMatch(await readFile(file(remote), 'utf8'), /private|attachments|threadId/);
  assert.doesNotMatch(JSON.stringify(links.advertised(origin)), /只读文字|private|attachments/);
  const control = state => links.control(origin, [{ id: remote.id, state }]);
  control('disabled');
  links.shutdown();
  links = createShareLinks(options);
  await links.restore();
  assert.deepEqual(links.list('owner').links.map(item => item.url).sort(), [remote.url, lan.url].sort());
  assert.equal((await fetch(lan.url, { redirect: 'manual' })).status, 303);
  assert.equal(links.authorize(origin, remote.id, token), undefined);
  control('active');
  assert.equal(links.authorize(origin, remote.id, token).active(), true);
  control('terminated');
  assert.equal(existsSync(file(remote)), false);
  links.revoke('owner', lan.id);
  assert.equal(existsSync(file(lan)), false);
  await assert.rejects(links.create('owner', { ...data, expiresAt: Date.now() - 1 }), { status: 400 });
  await assert.rejects(links.create('owner', { ...data, title: '长'.repeat(81) }), { status: 400 });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const long = await links.create('owner', { ...data, expiresAt: Date.now() + 31 * 86400000 });
  t.mock.timers.tick(2147483647);
  assert.equal(links.list('owner').links.length, 1);
  t.mock.timers.tick(31 * 86400000 - 2147483647);
  assert.equal(links.list('owner').links.length, 0);
  assert.equal(existsSync(file(long)), false);
  t.mock.timers.reset();
});

test('我的分享按创建连接隔离，暂停跨重启保持，换链接后原链接失效，历史不含正文和访问凭据', async t => {
  const { root } = await fixture(t);
  const dir = join(root, 'owned');
  const options = { dir, addresses: () => ['127.0.0.1'] };
  let links = createShareLinks(options);
  t.after(() => links.close());
  const source = { kind: 'agentMessage', text: 'original-private-snapshot' };
  const first = await links.create('device', { ...lanShare, messages: [source], title: '读书会' });
  source.text = 'later-private-message';
  const boot = () => fetch(first.url, { redirect: 'manual', headers: { connection: 'close' } });
  const previous = (await boot()).headers.get('set-cookie').split(';')[0];
  for (const action of ['pause', 'resume', 'reshare']) {
    await assert.rejects(links.manage('other', action, first), { status: 404 });
  }
  await links.manage('device', 'pause', first);
  assert.equal((await boot()).status, 403);
  await assert.rejects(links.manage('device', 'resume', first, () => false), { status: 403 });
  await links.manage('device', 'resume', first);
  assert.equal((await fetch(new URL('/', first.url), { headers: { cookie: previous, connection: 'close' } })).status, 403);
  assert.equal((await boot()).status, 303);
  await links.manage('device', 'pause', first);
  links.shutdown();
  links = createShareLinks(options);
  await links.restore();
  assert.equal(links.list('device').links[0].state, 'paused');
  assert.equal((await boot()).status, 403);
  const input = { id: first.id, title: '新链接', expiresAt: Date.now() + 3600000 };
  await assert.rejects(links.manage('device', 'reshare', { ...input, expiresAt: 1 }), { status: 400 });
  assert.equal(links.list('device').links[0].url, first.url);
  const second = await links.manage('device', 'reshare', { ...input, scope: 'relay', file: 'private.json', messages: [source] });
  assert.notEqual(second.url, first.url);
  assert.equal(second.title, input.title);
  assert.equal(second.expiresAt, input.expiresAt);
  assert.equal(second.scope, 'lan');
  await assert.rejects(boot());
  const cookie = (await fetch(second.url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const text = await (await fetch(new URL('/', second.url), { headers: { cookie } })).text();
  assert.match(text, /original-private-snapshot/);
  assert.doesNotMatch(text, /later-private-message/);
  links.revoke('device', second.id);
  links.shutdown();
  links = createShareLinks(options);
  await links.restore();
  assert.deepEqual(links.list('other').history, []);
  assert.deepEqual(links.list('device').links, []);
  assert.deepEqual(links.list('device').history.map(row => row.state), ['revoked', 'replaced']);
  const history = await readFile(join(dir, 'history.json'), 'utf8');
  for (const secret of [first.url.split('/').at(-1), second.url.split('/').at(-1), 'private-snapshot', 'private-message']) {
    assert.ok(!history.includes(secret));
  }
  links.forget('other', second.id);
  assert.equal(links.list('device').history.length, 2);
  links.forget('device', second.id);
  assert.equal(links.list('device').history.length, 1);
  await assert.rejects(links.manage('device', 'resume', second), { status: 404 });
});

test('公网暂停断开访客且不会被中继自动恢复，管理员禁用和终止优先于创建者操作', { timeout: 16000 }, async t => {
  const { links, origin, guest, store } = await sharing(t, true);
  const link = await links.create('mine', { ...relayShare, messages: [{ kind: 'userMessage', text: '公开内容' }] });
  const client = await guest(link);
  assert.equal((await client.fetch('/share/')).status, 200);
  const grant = links.authorize(origin, link.id, link.url.split('.').at(-1));
  assert.ok(grant.active());
  await links.manage('mine', 'pause', link);
  assert.equal(grant.active(), false);
  assert.equal(links.advertised(origin)[0].id, link.id);
  await assert.rejects(guest(link), { code: 'SHARE_CLOSED' });
  await assert.rejects(client.fetch('/share/'));
  assert.equal((await store.shares.states([link.id]))[0].state, 'active');
  const control = state => links.control(origin, [{ id: link.id, state }]);
  control('disabled');
  for (const action of ['resume', 'reshare']) {
    await assert.rejects(links.manage('mine', action, link), { status: 403 });
  }
  control('active');
  assert.equal(links.list('mine').links[0].state, 'paused');
  await links.manage('mine', 'resume', link);
  assert.equal(grant.active(), false);
  assert.equal((await (await guest(link)).fetch('/share/')).status, 200);
  control('terminated');
  await assert.rejects(links.manage('mine', 'resume', link), { status: 404 });
});

test('重新分享项目时重新检查源文件，创建失败不撤销原链接', async t => {
  const { root } = await fixture(t);
  const links = createShareLinks({ addresses: () => ['127.0.0.1'] });
  t.after(() => links.close());
  const file = '游戏/首页.html';
  const first = await links.create('a', { ...lanShare, file }, { cwd: root });
  const input = { id: first.id, minutes: 60 };
  links.setPolicy('local', ['已拦截']);
  await writeFile(join(root, file), '<h1>已拦截</h1>');
  await assert.rejects(links.manage('a', 'reshare', input), { status: 403 });
  assert.equal(links.list('a').links[0].url, first.url);
  assert.deepEqual(links.list('a').history, []);
  await writeFile(join(root, file), 'ready');
  const next = await links.manage('a', 'reshare', input);
  assert.equal(next.kind, 'html');
  assert.notEqual(next.url, first.url);
  assert.equal(links.list('a').links.length, 1);
});

test('文字检查覆盖标题、选中消息、HTML、压缩网站和后续文本，返回前阻断命中内容，保留视频和私有调试', async t => {
  const { root, web } = await fixture(t);
  const links = createShareLinks({ addresses: () => ['127.0.0.1'] });
  t.after(() => links.close());
  links.setPolicy('local', ['X禁词']);
  const project = { cwd: root };
  const file = '游戏/首页.html';
  const html = { ...lanShare, file };
  const denied = promise => assert.rejects(promise, /敏感词/);
  await denied(links.create('owner', { ...html, title: 'Ｘ…禁\u200b词' }, project));
  await denied(links.create('owner', { ...lanShare, messages: [
    { kind: 'userMessage', text: 'x 禁' }, { kind: 'agentMessage', text: '词' }] }));
  await writeFile(join(root, file), '<div>x<b>禁</b>&#x8bcd;</div>');
  await denied(links.create('owner', html, project));
  const privateSite = await start(web, root, { file });
  assert.equal((await privateSite.request(privateSite.entry)).status, 200);
  await writeFile(join(root, file), 'ok');
  const link = await links.create('owner', html, project);
  await writeFile(join(root, file), '<h1>prefix</h1>x禁词');
  async function visit(url, extra = {}) {
    const boot = await fetch(url, { redirect: 'manual' });
    return fetch(new URL(boot.headers.get('location'), url), { headers: { cookie: boot.headers.get('set-cookie').split(';')[0], ...extra } });
  }
  const response = await visit(link.url, { range: 'bytes=1-25' });
  assert.equal(response.status, 403);
  assert.doesNotMatch(await response.text(), /prefix|禁词/);
  let content = 'X禁词';
  const port = await listen(t, createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
    res.end(gzipSync(JSON.stringify({ content })));
  }));
  await denied(links.create('owner', { ...lanShare, port }, project));
  content = 'ok';
  const dynamic = await links.create('owner', { ...lanShare, port }, project);
  assert.equal((await visit(dynamic.url)).status, 200);
  content = 'x\\u7981词';
  assert.equal((await visit(dynamic.url)).status, 403);
  const movie = await links.create('owner', { ...lanShare, file: '游戏/clip.webm' }, project);
  assert.equal(movie.kind, 'video');
});

test('双节点后台按分享统计访客，禁用断开浏览器，恢复和终止跨节点生效，词表同步拦截选中文字', {
  skip: !chrome, timeout: 40000
}, async t => {
  const { origin, links, store, guest, host } = await sharing(t, true);
  const adminToken = 'test-admin-only';
  const other = createRelayServer({ authStore: store, adminToken, staticDir: '', logger: { log() {} } });
  const backup = 'http://127.0.0.1:' + (await other.listen({ host: '127.0.0.1', port: 0 })).port;
  t.after(() => other.close());
  const admin = (base, route = '', body) => fetch(base + '/api/admin/shares' + route,
    { headers: { 'x-admin-token': adminToken, 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
  assert.equal((await fetch(backup + '/api/admin/shares')).status, 401);
  assert.equal((await fetch(backup + '/api/admin/shares/update', { method: 'POST' })).status, 401);
  assert.equal((await fetch(backup + '/api/admin/shares/policy', { method: 'POST',
    headers: { 'x-admin-token': adminToken, origin: 'https://example.invalid', 'content-type': 'application/json' },
    body: JSON.stringify({ words: [] }) })).status, 403);
  const title = '<b>一周演示</b>';
  const text = '只让访客看见的内容';
  const input = { ...relayShare, title, messages: [{ kind: 'agentMessage', text }] };
  const link = await links.create('one', input);
  await assert.rejects(guest(link, 'z'.repeat(32)), { code: 'SHARE_CLOSED' });
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ ...devices['Pixel 7'] });
  page.setDefaultTimeout(8000);
  const visit = async () => {
    await page.goto(link.url);
    await page.frameLocator('iframe').getByText(text).waitFor();
  };
  await visit();
  await page.reload();
  await page.frameLocator('iframe').getByText(text).waitFor();
  assert.equal(await page.title(), title + ' · MORAI');
  const response = await (await admin(origin)).json();
  assert.doesNotMatch(JSON.stringify(response), new RegExp(text + '|' + link.url.split('.').at(-1)));
  const [info] = response.shares;
  assert.equal(info.visitors, 1);
  assert.equal(info.opens, 2);
  assert.equal(info.online, 1);
  assert.ok(info.upBytes > 0 && info.downBytes > 0 && info.bps > 0);
  const panel = await browser.newPage();
  panel.setDefaultTimeout(8000);
  const setup = await store.admin.issueSetup();
  const password = randomBytes(24).toString('hex');
  await panel.goto(backup + '/admin#setup=' + setup.ticket);
  await panel.locator('#account-name').fill('group-admin');
  assert.equal(new URL(panel.url()).hash, '');
  await panel.locator('#new-password').fill(password);
  await panel.locator('#confirm-password').fill(password);
  await panel.getByRole('button', { name: '设置并登录' }).click();
  await panel.locator('#logout-btn').click();
  await panel.locator('#admin-username').fill('group-admin');
  await panel.locator('#admin-password').fill(password);
  await panel.getByRole('button', { name: '进入管理后台' }).click();
  const row = panel.locator('#shares-body tr').filter({ hasText: title });
  await row.waitFor();
  assert.equal(await row.locator('b').count(), 0);
  panel.on('dialog', dialog => void dialog.accept(dialog.type() === 'prompt' ? '核实举报' : undefined));
  await row.getByText('禁用', { exact: true }).click();
  await row.getByText('恢复', { exact: true }).waitFor();
  await assert.rejects(guest(link), { code: 'SHARE_CLOSED' });
  await page.getByText(/已被禁用/).waitFor();
  assert.equal(links.list('one').links[0].state, 'disabled');
  host.reconnectAll();
  for (let i = 0; i < 100 && !host.shareOrigin(); i++) await delay(40);
  await assert.rejects(guest(link), { code: 'SHARE_CLOSED' });
  await row.getByText('恢复', { exact: true }).click();
  for (let i = 0; i < 100 && links.list('one').links[0]?.state !== 'active'; i++) await delay(50);
  await page.reload();
  await page.frameLocator('iframe').getByText(text).waitFor();
  await row.getByText('终止', { exact: true }).click();
  await row.getByText('已结束').waitFor();
  assert.equal((await admin(origin, '/update', { id: link.id, action: 'enable' })).status, 409);
  for (let i = 0; i < 100 && links.list('one').links.length; i++) await delay(50);
  assert.deepEqual(links.list('one').links, []);
  await assert.rejects(guest(link), { code: 'SHARE_CLOSED' });
  const next = await links.create('one', input);
  await guest(next);
  await panel.getByText('分享文字审核与敏感词').click();
  await panel.locator('#policy-words').fill('只让访客\n只让访客');
  await panel.getByText('保存并同步词表').click();
  await panel.getByText(/已保存 1 个敏感词/).waitFor();
  for (let i = 0; i < 100 && links.list('one').links.length; i++) await delay(50);
  assert.deepEqual(links.list('one').links, []);
  await assert.rejects(links.create('one', input), /敏感词/);
  assert.equal((await admin(origin, '/policy', { words: ['...'] })).status, 400);
});

test('访客遵守普通套餐的并发上限，公测生效期间可继续打开链接且不发放 TURN 凭据', { timeout: 20000 }, async t => {
  const { links, guest, store, user } = await sharing(t, true);
  const link = await links.create('one', { ...relayShare, messages: [{ kind: 'userMessage', text: '并发测试' }] });
  for (let i = 0; i < user.maxClientsPerHost; i++) await guest(link);
  await assert.rejects(guest(link), { code: 'TOO_MANY_CLIENTS' });
  const batchId = 'share-beta-test';
  const [beta] = await store.createBetaCodes({ batchId, count: 1 });
  await store.redeemCodeForUser(user.id, beta.code);
  const extra = await guest(link);
  assert.equal((await extra.fetch('/share/')).status, 200);
  assert.deepEqual(extra.status().iceServers, []);
  await store.closeBetaBatch(batchId);
  await assert.rejects(guest(link), { code: 'TOO_MANY_CLIENTS' });
});

test('订阅中继的未配对访客仅能读取单个授权目标，不获得设备、终端和配对权限', { timeout: 20000 }, async t => {
  const { links, guest, devices, accessToken, host, root, clip } = await sharing(t, true);
  const message = { kind: 'agentMessage', text: '公开内容 <script>secret()</script>', attachments: [{ url: 'private' }] };
  const chat = await links.create('one', { ...relayShare, messages: [message], title: '公开标题' });
  assert.ok(!chat.url.includes(accessToken));
  message.text = '后续聊天';
  await assert.rejects(guest(chat, 'x'.repeat(32)), { code: 'SHARE_CLOSED' });
  const client = await guest(chat);
  assert.equal(client.status().share.kind, 'chat');
  assert.equal(client.status().deviceId, '');
  assert.deepEqual(devices.list(), []);
  for (const path of ['/api/threads', '/api/configuration', '/api/share-links', '/share//api/threads']) {
    assert.equal((await client.fetch(path)).status, 403);
  }
  const wsClose = new Promise(resolve => {
    void client.openWebSocket('/api/terminal/ws', { onClose: resolve });
  });
  assert.equal(await wsClose, 4403);
  const text = await (await client.fetch('/share/')).text();
  assert.match(text, /公开内容 &lt;script&gt;/);
  assert.match(text, /公开标题/);
  assert.doesNotMatch(text, /private|后续聊天|<script>/);
  assert.equal((await client.fetch('/share/', { method: 'POST' })).status, 403);
  links.revoke('one', chat.id);
  await assert.rejects(guest(chat), { code: 'SHARE_CLOSED' });
  client.close();
  const video = await links.create('one', { ...relayShare, file: '游戏/clip.webm' }, { cwd: root });
  host.reconnectAll();
  for (let i = 0; i < 100 && !host.shareOrigin(); i++) await delay(40);
  const player = await guest(video);
  const part = await player.fetch('/share/clip.webm', { headers: { range: 'bytes=-10' } });
  assert.equal(part.status, 206);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), clip.subarray(-10));
  assert.equal((await player.fetch('/share/app.js')).status, 403);
  links.close();
});

test('访客浏览器直接打开公网分享，执行隔离的模块和接口、播放视频并只读查看勾选消息', {
  skip: !chrome, timeout: 35000
}, async t => {
  const { links, root, origin } = await sharing(t);
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ ...devices['Pixel 7'] });
  page.setDefaultTimeout(7000);
  const project = { cwd: root };
  const frame = page.frameLocator('iframe');
  const html = await links.create('owner', { ...relayShare, file: '游戏/首页.html' }, project);
  await page.goto(html.url);
  await frame.getByRole('button', { name: '测试' }).click();
  await frame.getByText('level42').waitFor();
  assert.equal(await page.frames()[1].evaluate(() => origin), 'null');
  links.revoke('owner', html.id);
  await page.getByText(/分享已到期|分享链接已失效/).waitFor();
  const backend = await listen(t, createServer(async (req, res) => {
    assert.ok(!req.headers['x-morai-internal-auth'] && !req.headers['x-share-key']);
    const body = [];
    for await (const chunk of req) body.push(chunk);
    res.end(req.url + ':' + Buffer.concat(body).toString());
  }));
  const port = await listen(t, createServer(async (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    if (req.url === '/save' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      if (Buffer.concat(chunks).toString() !== 'code=test') return res.writeHead(400).end();
      return res.writeHead(303, { 'Set-Cookie': 'session=first; Path=/; HttpOnly', Location: '/result/ok' }).end();
    }
    if (req.url === '/result/ok') return res.end('<a href="details">查看结果</a>');
    if (req.url === '/result/details') return res.end('<p>' + req.headers.cookie + '</p>');
    if (req.headers.cookie) return res.writeHead(403).end();
    res.end('<button>' + req.url + '</button><form method="post" action="/save"><input name="code" value="test">' +
      '<button>提交</button></form><script>document.querySelector("button").onclick=async e=>{' +
      'const r=await fetch("/api/test?q=1",{method:"POST",body:"done"});e.target.textContent=await r.text()}</script>');
  }));
  const site = await links.create('owner', { ...relayShare, port, apiPort: backend, path: '/screen?a=2' }, project);
  await page.goto(site.url);
  await frame.getByText('/screen?a=2').click();
  await frame.getByText('/api/test?q=1:done').waitFor();
  assert.equal(await page.frames()[1].evaluate(() => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/xhr');
    xhr.onload = () => resolve(xhr.responseText);
    xhr.onerror = reject;
    xhr.send('message');
  })), '/api/xhr:message');
  await frame.getByText('提交').click();
  await frame.getByText('查看结果').click();
  await frame.getByText('session=first').waitFor();
  const second = await browser.newPage();
  await second.goto(site.url);
  await second.frameLocator('iframe').getByText('/screen?a=2').waitFor({ timeout: 7000 });
  await second.close();
  const video = await links.create('owner', { ...relayShare, file: '游戏/clip.webm' }, project);
  await page.goto(video.url);
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 1);
  assert.match(await page.locator('video').getAttribute('src'), /^\/__morai-video\//);

  const { page: owner } = await browserPage(t, origin);
  await owner.exposeFunction('shareApi', (path, data) => {
    if (path.endsWith('chat')) return links.create('owner', data);
    if (path.endsWith('revoke')) return links.revoke('owner', data.id);
    return links.list('owner');
  });
  await owner.evaluate(async () => {
    document.body.replaceChildren();
    const { openShareCardSheet } = await import('/share-export.js');
    openShareCardSheet({ showSheet: () => document.body, link: true, current: () => true, api: window.shareApi,
      rows: [{ items: [{ kind: 'userMessage', text: '私密问题' }, { kind: 'agentMessage', text: '私密回复' },
        { kind: 'agentMessage', text: '可以分享' }] }] });
  });
  await owner.locator('select').first().selectOption({ index: 1 });
  await owner.getByText('核对分享内容').click();
  assert.equal(await owner.locator('input[type=checkbox]').count(), 2);
  await owner.locator('input[type=checkbox]').first().uncheck();
  assert.equal(await owner.getByLabel('访问范围').inputValue(), 'relay');
  await owner.getByLabel('分享标题').fill('一月演示');
  const expiry = await owner.evaluate(async () => {
    const { shareExpiry } = await import('/share-links.js');
    const date = new Date(2028, 0, 31, 10, 30);
    return ['day', 'week', 'month'].map(unit => new Date(shareExpiry(unit, null, date)).getDate());
  });
  assert.deepEqual(expiry, [1, 7, 29]);
  const custom = owner.locator('input[type=datetime-local]');
  assert.equal(await custom.isVisible(), false);
  await owner.getByLabel('有效期').selectOption('custom');
  await custom.fill('2000-01-01T12:30');
  await owner.getByText('创建分享链接').click();
  assert.equal(await owner.locator('[aria-label="分享地址"]').count(), 0);
  await custom.fill('2099-06-30T12:30');
  await owner.getByText('创建分享链接').click();
  const link = await owner.getByLabel('分享地址').inputValue();
  const active = links.list('owner').links.find(row => row.url === link);
  assert.equal(active.title, '一月演示');
  assert.equal(active.expiresAt, await owner.evaluate(() => new Date('2099-06-30T12:30').getTime()));
  await page.goto(link);
  await frame.getByText('可以分享').waitFor();
  assert.doesNotMatch(await frame.locator('body').innerText(), /私密/);
  await owner.getByText('撤销链接').click();
  await owner.getByText(/已撤销，链接/).waitFor();
  await page.reload();
  await page.getByText(/分享链接已失效/).waitFor();
  const lan = await links.create('owner', { ...lanShare, file: '游戏/首页.html' }, project);
  await page.goto(lan.url);
  await page.getByRole('button', { name: '测试' }).click();
  await page.getByText('level42').waitFor();
  const other = await browser.newPage();
  await other.goto(lan.url);
  await other.getByRole('button', { name: '测试' }).click();
  await other.getByText('level42').waitFor();
});

test('静态入口按目录限定资源，支持大视频尾部范围和主动关闭', async t => {
  const { web, root } = await fixture(t);
  const size = 240 * 1024 ** 2;
  await truncate(join(root, '游戏', 'clip.webm'), size);
  const { id, entry, request, url, origin } = await start(web, root, { file: '游戏/首页.html' });
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await fetch(origin + '/app.js')).status, 403);
  assert.match(await (await request(entry)).text(), /video/);
  for (const path of ['/credentials.json', '/%2e%2e%2fprivate.json', '/private.json', '/.env', '/..%5cprivate.json']) {
    assert.ok([403, 404].includes((await request(path)).status), path);
  }
  assert.equal((await request('/clip.webm', { method: 'HEAD' })).headers.get('content-length'), String(size));
  const last = await request('/clip.webm', { headers: { Range: 'bytes=-1024' } });
  assert.equal(last.status, 206);
  assert.equal(last.headers.get('content-range'), 'bytes ' + (size - 1024) + '-' + (size - 1) + '/' + size);
  assert.equal((await last.arrayBuffer()).byteLength, 1024);
  assert.equal((await request('/app.js', { method: 'POST' })).status, 405);
  web.stop('other', id);
  assert.equal((await request('/app.js')).status, 200);
  web.stop('device', id);
  await assert.rejects(request('/app.js'));
});

test('安卓同网段才开加密通道，校验凭据、区间拖动和撤销，保留原隧道', { timeout: 10000 }, async t => {
  const { root, web } = await fixture(t);
  const options = { mode: 'android', phonePort: 13579, file: '游戏/首页.html' };
  for (const webLan of [undefined, 'bad', '192.168.0.2/24', '127.0.0.1/0']) {
    const session = await web.start('phone', root, { ...options, webLan });
    assert.equal(session.lan, undefined);
    web.stop('phone', session.id);
  }
  const bytes = randomBytes(3 * 1024 ** 2);
  await writeFile(join(root, '游戏', 'clip.webm'), bytes);
  // Use the loopback interface for both sides in CI.
  const revoked = web.start('phone', root, { ...options, webLan: '127.0.0.1/8' });
  web.close(owner => owner === 'phone');
  await assert.rejects(revoked, { status: 410 });
  const { url, lan } = await web.start('phone', root, { ...options, webLan: '127.0.0.1/8' });
  assert.equal(lan.address, '127.0.0.1');
  assert.equal(new URL(url).host, '127.0.0.1:13579');
  const dial = async () => {
    const socket = tlsConnect({ host: lan.address, port: lan.port, rejectUnauthorized: false });
    await once(socket, 'secureConnect');
    assert.equal(socket.getPeerCertificate().fingerprint256.replaceAll(':', ''), lan.pin);
    return socket;
  };
  const bad = await dial();
  const rejected = once(bad, 'close');
  bad.write('x'.repeat(lan.token.length));
  await rejected;
  const client = await dial();
  const ready = once(client, 'data');
  client.write(lan.token.slice(0, 6));
  await delay(5);
  client.write(lan.token.slice(6));
  assert.deepEqual((await ready)[0], Buffer.from([1]));
  const get = (path, headers = '') => new Promise(resolve => {
    const parts = [];
    let size = 0, total;
    function data(part) {
      parts.push(part);
      size += part.length;
      if (total == null) {
        const head = Buffer.concat(parts).toString('latin1').split('\r\n\r\n');
        if (head.length < 2) return;
        total = head[0].length + 4 + Number(/content-length: (\d+)/i.exec(head[0])?.[1] || 0);
      }
      if (size >= total) {
        client.off('data', data);
        resolve(Buffer.concat(parts));
      }
    }
    client.on('data', data);
    client.write('GET ' + path + ' HTTP/1.1\r\nHost: 127.0.0.1:13579\r\n' + headers + '\r\n');
  });
  const cookie = /set-cookie: ([^;]+)/i.exec((await get(new URL(url).pathname)).toString())[1];
  for (const offset of [bytes.length - 500, 1000, 0]) {
    const res = await get('/clip.webm', 'Cookie: ' + cookie + '\r\nRange: bytes=' + offset + '-\r\n');
    assert.match(res.subarray(0, 32).toString(), /206 Partial Content/);
    assert.deepEqual(res.subarray(res.indexOf('\r\n\r\n') + 4), bytes.subarray(offset));
  }
  const done = once(client, 'close');
  web.close(owner => owner === 'phone');
  await done;
  await assert.rejects(dial());
  const restricted = createWorkspaceWeb({ allowLan: false, addresses: () => ['127.0.0.1'] });
  t.after(() => restricted.close());
  const local = await restricted.start('phone', root, { ...options, webLan: '127.0.0.1/8' });
  assert.equal(local.lan, undefined);
});

test('视频暂停读取时按安卓接收队列限流，收到回执才继续，兼容旧版', { timeout: 12000 }, async t => {
  const { root, web } = await fixture(t);
  await truncate(join(root, '游戏', 'clip.webm'), 4 * 1024 * 1024);
  const server = createServer();
  server.on('upgrade', (req, socket, head) => web.upgrade('phone', req.url.slice(1), req, socket, head));
  const port = await listen(t, server);
  for (const [webWindow, expected] of [[undefined, 12], [48, 48], [5000, 12]]) {
    const { id, url } = await web.start('phone', root, {
      mode: 'android', phonePort: 13579, file: '游戏/首页.html', webWindow
    });
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/' + id);
    try {
      await once(ws, 'open');
      const get = (path, headers = '') => ws.send(Buffer.from(
        'GET ' + path + ' HTTP/1.1\r\nHost: 127.0.0.1:13579\r\n' + headers + '\r\n'));
      const boot = new Promise(resolve => ws.on('message', (data, binary) => {
        if (binary) resolve(data.toString());
      }));
      get(new URL(url).pathname);
      const cookie = /set-cookie: ([^;]+)/i.exec(await boot)[1];
      ws.send('written');
      let packets = 0;
      ws.on('message', (data, binary) => {
        if (binary) {
          assert.ok(data.length <= 32768);
          packets++;
        }
      });
      get('/clip.webm', 'Cookie: ' + cookie + '\r\nRange: bytes=0-\r\n');
      const check = async count => {
        for (let n = 0; n < 100 && packets < count; n++) await delay(15);
        await delay(50);
        assert.equal(packets, count);
      };
      await check(expected);
      ws.send('written');
      await check(expected + 1);
    } finally {
      ws.terminate();
      web.stop('phone', id);
    }
  }
});

test('开发端口转发表单与后端会话，拒绝跨站写入、异常端口、外部跳转和 MORAI 凭据', async t => {
  const { web, root } = await fixture(t);
  const home = createServer((req, res) => res.end('home:' + req.url));
  const port = await listen(t, home);
  const sockets = new WebSocketServer({ server: home });
  sockets.on('connection', ws => ws.on('message', data => ws.send(data.toString())));
  t.after(() => sockets.close());
  const apiPort = await listen(t, createServer(async (req, res) => {
    if (req.url === '/api/out') return res.writeHead(302, { location: 'https://example.org' }).end();
    const chunks = [];
    for await (const part of req) chunks.push(part);
    res.writeHead(200, { 'Set-Cookie': 'token=abc; HttpOnly; Path=/' });
    res.end(JSON.stringify({ headers: req.headers, body: Buffer.concat(chunks).toString(), path: req.url }));
  }));
  for (const options of [{ port: 0 }, { port: 9222 }, { port: 65536 }, { port: '8080' },
    { port, path: '//external' }, { port, apiPort: 2375 }, { file: '../example.html' }]) {
    await assert.rejects(web.start('device', root, { mode: 'lan', ...options }));
  }
  await assert.rejects(web.start('device', root, { mode: 'lan', port }, [port]));
  const { request, origin, cookie } = await start(web, root, { port, apiPort, path: '/ui' });
  assert.equal(await (await request('/ui?q=1')).text(), 'home:/ui?q=1');
  assert.equal((await request('/api/form', { method: 'POST', headers: { origin: 'https://example.org' } })).status, 403);
  const reply = await request('/api/form?id=1', { method: 'POST', body: 'name=ok', headers: {
    origin, 'x-morai-internal-auth': 'secret', 'content-type': 'application/x-www-form-urlencoded'
  } });
  assert.equal(reply.headers.get('set-cookie'), null);
  const result = await reply.json();
  assert.equal(result.body, 'name=ok');
  assert.equal(result.path, '/api/form?id=1');
  assert.equal(result.headers.origin, 'http://127.0.0.1:' + apiPort);
  assert.ok(!result.headers.cookie && !result.headers['x-morai-internal-auth']);
  assert.equal((await (await request('/api/check')).json()).headers.cookie, 'token=abc');
  assert.equal((await request('/api/out')).status, 502);
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/hmr', 'vite-hmr', { origin, headers: { cookie } });
  await once(ws, 'open');
  ws.send('reload');
  assert.equal((await once(ws, 'message'))[0].toString(), 'reload');
  ws.close();
  await once(ws, 'close');
});

async function browserPage(t, origin, hash = '') {
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ ...devices['Pixel 7'], serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  await page.route('**/app.js?*', route => route.abort());
  await page.goto(origin + '/?workspace-web' + hash);
  return { page, browser };
}

test('安卓我的分享可查找、暂停、继续、重新设定到期时间、终止与删除摘要，兼容旧电脑', {
  skip: !chrome, timeout: 22000
}, async t => {
  const { links, origin } = await sharing(t);
  const { page } = await browserPage(t, origin);
  const first = await links.create('a', { ...lanShare, title: '独立报告', messages: [{ kind: 'agentMessage', text: '正文' }] });
  await links.create('b', { ...lanShare, title: '其他连接', messages: [{ kind: 'agentMessage', text: '不显示' }] });
  let legacy = false;
  await page.exposeFunction('ownedLinks', (path, data) => {
    const action = path.split('/').at(-1);
    if (action === 'share-links') return { ...links.list('a'), management: !legacy };
    if (action === 'revoke') return links.revoke('a', data.id);
    if (action === 'forget') return links.forget('a', data.id);
    return links.manage('a', action, data);
  });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.evaluate(async () => {
    document.body.replaceChildren();
    const { openShareLinks } = await import('/share-links.js');
    window.moraiShareLink = { postMessage: url => { window.sentUrl = url; } };
    window.showLinks = () => openShareLinks({ api: window.ownedLinks, machineName: 'Baymax' });
    window.showLinks();
  });
  const dialog = page.getByRole('dialog', { name: '我的分享' });
  const click = name => dialog.getByRole('button', { name, exact: true }).click();
  await dialog.getByText('独立报告').waitFor();
  assert.equal(await dialog.getByText('其他连接').count(), 0);
  await dialog.getByRole('searchbox').fill('其他');
  await dialog.getByText('没有匹配的分享。').waitFor();
  await dialog.getByRole('searchbox').clear();
  await click('系统分享');
  assert.equal(await page.evaluate(() => window.sentUrl), first.url);
  await click('暂停分享');
  await dialog.locator('.share-row[data-state=paused]').waitFor();
  assert.equal((await fetch(first.url, { redirect: 'manual' })).status, 403);
  await click('继续分享');
  await dialog.locator('.share-row[data-state=active]').waitFor();
  assert.equal(links.list('a').links[0].url, first.url);
  await click('重新分享');
  await dialog.getByLabel('分享标题', { exact: true }).fill('第二份报告');
  await dialog.getByLabel('有效期').selectOption('custom');
  await dialog.locator('input[type=datetime-local]').fill('2098-08-08T08:08');
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await click('生成新链接');
  await dialog.getByText('第二份报告').waitFor();
  const [next] = links.list('a').links;
  assert.notEqual(next.url, first.url);
  assert.equal(next.expiresAt, await page.evaluate(() => new Date('2098-08-08T08:08').getTime()));
  await click('终止分享');
  await click('取消');
  assert.equal(links.list('a').links.length, 1);
  await click('终止分享');
  await click('确认终止');
  await dialog.getByText('分享已终止，原链接已失效。').waitFor();
  await dialog.locator('[data-filter=ended]').click();
  await dialog.getByText('已终止', { exact: true }).waitFor();
  await dialog.locator('.share-row[data-state=revoked]').getByText('删除记录').click();
  await dialog.getByText('已删除这条记录。').waitFor();
  assert.deepEqual(links.list('a').links, []);
  assert.equal(links.list('a').history.length, 1);
  await click('关闭');
  await dialog.waitFor({ state: 'hidden' });
  legacy = true;
  await links.create('a', { ...lanShare, title: '旧服务', messages: [{ kind: 'agentMessage', text: '正文' }] });
  await page.evaluate(() => { window.showLinks(); });
  await dialog.getByText('旧服务').waitFor();
  assert.equal(await dialog.getByText('暂停分享', { exact: true }).count(), 0);
  await dialog.getByText('终止分享', { exact: true }).waitFor();
});

test('安卓网页通过已配对加密连接运行脚本、视频和按需资源，关闭后释放连接', { skip: !chrome, timeout: videoQA ? 95000 : 35000 }, async t => {
  const { web, root } = await fixture(t);
  if (videoQA) await makeVideo(root, '游戏/movie.mp4', 32);
  const payload = randomBytes(800000);
  await writeFile(join(root, '游戏', 'asset.bin'), payload);
  const token = 'web-test-secret', code = 'WEB-TEST-4321';
  const relay = createRelayServer({ accessToken: token, staticDir: '', stunUrls: [], logger: { log() {} } });
  const origin = 'http://127.0.0.1:' + (await relay.listen({ host: '127.0.0.1', port: 0 })).port;
  t.after(() => relay.close());
  let stopped = false;
  let host;
  const identity = await loadOrCreateHostIdentity(root, 'web-test');
  const shares = createShareLinks({ identity: () => identity, relayOrigin: () => host.shareOrigin(),
    changed: () => host.syncShares() });
  t.after(() => shares.close());
  const desktop = createServer(async (req, res) => {
    if (req.headers['x-morai-internal-auth'] !== token) return res.writeHead(403).end();
    const owner = req.headers['x-morai-remote-device'];
    if (req.url === '/api/share-links') return res.end(JSON.stringify(shares.list(owner)));
    if (req.method !== 'POST') return res.end('{}');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    if (body.mode === 'share') return res.end(JSON.stringify(await shares.create(owner, body, { cwd: root })));
    if (req.url.endsWith('/stop')) {
      web.stop(owner, body.id);
      stopped = true;
      return res.end('{}');
    }
    res.end(JSON.stringify(await web.start(owner, root, body)));
  });
  desktop.on('upgrade', (req, socket, head) => {
    if (req.headers['x-morai-internal-auth'] !== token) return socket.destroy();
    const url = new URL(req.url, origin);
    web.upgrade(req.headers['x-morai-remote-device'], url.searchParams.get('id'), req, socket, head);
  });
  const localPort = await listen(t, desktop);
  host = createRelayHostManager({
    shareLinks: shares,
    getIdentity: () => identity, deviceStore: createRelayDeviceStore(root),
    getConfig: () => ({ enabled: true, relays: [origin], accessToken: token, enableP2p: false }),
    getMachineName: () => '电脑', verifyPairingCode: value => value === code,
    localOrigin: 'http://127.0.0.1:' + localPort, localHost: '127.0.0.1:' + localPort,
    localConnectHost: '127.0.0.1', localPort, internalAuthToken: token, logger: { log() {} }
  });
  t.after(() => host.close());
  host.sync();
  for (let i = 0; i < 100 && host.status().nodes[0]?.status !== 'connected'; i++) await delay(40);
  const pairing = encodeRelayPairingPayload({ v: 1, h: identity.hostId, k: identity.publicKeyB64, r: [origin], t: code, a: token });
  const { page, browser } = await browserPage(t, origin, '#mrelay=' + pairing);
  const network = videoQA && await throttle(page, 2);
  // Stand in for Android's socket bridge. Both WebViews use real Chromium,
  // the actual relay client/host and the project's HTTP origin.
  const sockets = new Map();
  let next = 0;
  const send = (action, id, data) => page.evaluate(({ action, id, data }) => {
    if (window.moraiWorkspaceWeb.onmessage) window.moraiWorkspaceWeb.onmessage({
      data: data ? Uint8Array.from(atob(data), ch => ch.charCodeAt(0)).buffer : JSON.stringify({ action, id })
    });
  }, { action, id, data }).catch(() => {});
  const phone = await listen(t, tcpServer(socket => {
    const id = ++next;
    sockets.set(id, socket);
    let pending = send('connect', id);
    socket.on('error', () => {});
    socket.on('data', bytes => {
      for (let i = 0; i < bytes.length; i += 32768) {
        const block = Buffer.concat([Buffer.alloc(4), bytes.subarray(i, i + 32768)]);
        block.writeUInt32BE(id);
        pending = pending.then(() => send(null, id, block.toString('base64')));
      }
    });
    socket.on('close', () => { sockets.delete(id); void send('end', id); });
  }));
  t.after(() => { for (const socket of sockets.values()) socket.destroy(); });
  await page.exposeFunction('packet', data => {
    const block = Buffer.from(data, 'base64');
    const id = block.readUInt32BE();
    sockets.get(id)?.write(block.subarray(4), () => void send('written', id));
  });
  await page.exposeFunction('endSocket', id => sockets.get(id)?.destroy() && true);
  await page.evaluate(async phonePort => {
    const { initRelayTransport } = await import('/relay-transport.js');
    await initRelayTransport();
    const { openWorkspaceWeb } = await import('/workspace-web.js');
    window.moraiShareLink = { postMessage(value) { window.sharedURL = value; } };
    window.moraiWorkspaceWeb = {
      postMessage(value) {
        if (typeof value !== 'string') return window.packet(btoa(String.fromCharCode(...new Uint8Array(value))));
        const { action, url, id, lan, route, canShare } = JSON.parse(value);
        if (action === 'listen') this.onmessage({ data: JSON.stringify({
          action: 'listening', id: phonePort, webWindow: 48, webLan: '127.0.0.1/8'
        }) });
        // The native probe failed; keep using the original paired connection.
        if (action === 'show') { window.project = url; window.hasRoute = !!lan?.pin && !!lan?.token; window.shareEnabled = canShare; }
        if (action === 'resume') window.resumed = true;
        if (action === 'route') window.lastRoute = route;
        if (action === 'end') void window.endSocket(id);
      }
    };
    openWorkspaceWeb({ base: '/api/threads/demo', file: '游戏/首页.html', current: () => true,
      signal: new AbortController().signal, api: async (path, body) => (await fetch(path, {
        method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      })).json() });
  }, phone);
  await page.waitForFunction(() => window.project);
  assert.ok(await page.evaluate(() => window.hasRoute));
  const project = await browser.newPage({ ...devices['Pixel 7'] });
  project.setDefaultTimeout(8000);
  if (videoQA) await project.addInitScript(trackPlayback);
  await project.goto(await page.evaluate(() => window.project));
  await project.waitForFunction(() => !!document.querySelector('button').onclick);
  await project.getByRole('button').click();
  await project.getByText('level42').waitFor();
  await project.waitForFunction(() => document.querySelector('video').videoWidth === 16);
  assert.equal(await page.evaluate(() => window.lastRoute), 'relay');
  if (videoQA) {
    await project.evaluate(() => {
      const v = document.querySelector('video');
      v.muted = v.autoplay = true;
      v.src = '/movie.mp4';
      playStats.first = 0;
      playStats.widths = [];
    });
    await project.waitForFunction(() => document.querySelector('video').currentTime > 13, null, { timeout: 28000 }).catch(async e => {
      t.diagnostic(JSON.stringify(await project.evaluate(() => {
        const v = document.querySelector('video');
        return [playStats, v.currentTime, v.paused, v.readyState, v.buffered.length && v.buffered.end(0), v.error?.message, v.src];
      })));
      throw e;
    });
    const stats = await project.evaluate(() => ({ ...playStats, src: document.querySelector('video').src.slice(0, 5) }));
    t.diagnostic(JSON.stringify({ android: stats, bytes: network.total() }));
    assert.equal(stats.src, 'blob:');
    assert.equal(stats.stalls, 0);
    assert.deepEqual(stats.errors, []);
    network.set(40);
    await project.evaluate(() => document.querySelector('video').pause());
  }
  assert.ok(await page.evaluate(() => window.shareEnabled));
  await send('share', 0);
  await page.getByText('创建分享链接').click();
  await page.getByText('系统分享').click();
  const shareURL = await page.evaluate(() => window.sharedURL);
  assert.equal(shareURL, await page.getByLabel('分享地址').inputValue());
  assert.ok(shareURL.startsWith(origin + '/share.html#'));
  assert.ok(!shareURL.includes(code) && !shareURL.includes(token));
  await page.locator('.share-links-dialog').getByText('关闭', { exact: true }).click();
  await page.waitForFunction(() => window.resumed);
  assert.ok(!stopped);
  const guest = await browser.newPage();
  await guest.goto(shareURL);
  const visitor = guest.frameLocator('iframe');
  await visitor.getByRole('button', { name: '测试' }).click({ timeout: 7000 });
  await visitor.getByText('level42').waitFor({ timeout: 7000 });
  await guest.close();
  const bytes = await project.evaluate(async () => {
    const data = new Uint8Array(await (await fetch('/asset.bin')).arrayBuffer());
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
  });
  assert.deepEqual(bytes, Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', payload))));
  await send('closed', 0);
  for (let i = 0; i < 50 && !stopped; i++) await delay(40);
  assert.ok(stopped);
});

test('大 PDF 使用分段传输渲染第一页，无需先读取整份文件', { skip: !chrome }, async t => {
  const relay = createRelayServer({ accessToken: 'pdf-test', staticDir: '', stunUrls: [], logger: { log() {} } });
  const origin = 'http://127.0.0.1:' + (await relay.listen({ host: '127.0.0.1', port: 0 })).port;
  t.after(() => relay.close());
  const { page } = await browserPage(t, origin);
  let content = '%PDF-1.4\n';
  const entries = ['0000000000 65535 f \n'];
  for (const obj of ['/Type /Catalog /Pages 2 0 R', '/Type /Pages /Kids [3 0 R] /Count 1',
    '/Type /Page /Parent 2 0 R /MediaBox [0 0 100 150] /Resources << >>']) {
    entries.push(String(content.length).padStart(10, '0') + ' 00000 n \n');
    content += (entries.length - 1) + ' 0 obj\n<< ' + obj + ' >>\nendobj\n';
  }
  // A large unused stream represents content on subsequent pages. Whitespace
  // padding would force the PDF tokenizer to scan up to the next object.
  entries.push(String(content.length).padStart(10, '0') + ' 00000 n \n');
  const length = 6 * 1024 ** 2;
  content += '4 0 obj\n<< /Length ' + length + ' >>\nstream\n';
  const offset = content.length + length;
  const endStream = '\nendstream\nendobj\n';
  const tail = endStream + 'xref\n0 5\n' + entries.join('') + 'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' +
    (offset + endStream.length) + '\n%%EOF';
  const size = offset + tail.length;
  let transferred = 0;
  await page.route('**/mock-pdf', async route => {
    const [, a, b] = /bytes=(\d+)-(\d+)/.exec(route.request().headers().range);
    const start = Number(a), end = Number(b);
    const body = Buffer.alloc(end - start + 1, 32);
    if (!start) body.write(content);
    if (end >= offset) body.write(tail, offset - start);
    transferred += body.length;
    await route.fulfill({ status: 206, body, headers: { 'content-length': String(body.length),
      'content-range': 'bytes ' + start + '-' + end + '/' + size, etag: '"test-pdf"' } });
  });
  await page.evaluate(async size => {
    const { renderPreview } = await import('/workspace-preview.js');
    const box = document.createElement('div');
    document.body.replaceChildren(box);
    await renderPreview(box, { name: 'big.pdf', size }, '/mock-pdf', new AbortController().signal,
      () => {}, null, () => {}, true);
  }, size);
  await page.locator('canvas[aria-label="PDF 第 1 页"]').waitFor();
  assert.ok(transferred > 0 && transferred < size / 2);
});

test('实际桌面服务验证配对、会话工作区、受保护端口和安卓调试会话的撤销', {
  skip: !['win32', 'darwin'].includes(process.platform), timeout: 30000
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'morai-project-desktop-'));
  const thread = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const db = new DatabaseSync(join(root, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, first_user_message TEXT,' +
    'cwd TEXT, project_id TEXT, is_pinned INTEGER, rollout_path TEXT, source TEXT, recency_at_ms INTEGER,' +
    'updated_at_ms INTEGER, archived INTEGER DEFAULT 0);' +
    'CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, updated_at_ms INTEGER);' +
    'CREATE TABLE project_roots (project_id TEXT, path TEXT, position INTEGER);');
  const rollout = join(root, 'test.jsonl');
  const output = await mkdtemp(join(tmpdir(), 'morai-linked-report-'));
  t.after(() => rm(output, { recursive: true, force: true, maxRetries: 3 }));
  const report = join(output, '临时 报告.txt').replaceAll('\\', '/');
  await writeFile(report, 'temp report');
  const other = join(output, 'other.txt').replaceAll('\\', '/');
  await writeFile(other, 'unrelated');
  const linked = (await realpath(new URL('../public/index.html', import.meta.url))).replaceAll('\\', '/');
  await writeFile(rollout, JSON.stringify({ type: 'response_item', payload: { type: 'message',
    role: 'assistant', phase: 'final_answer', id: 'answer', content: [{ text: '前文命中，中间命中，后文。 [报告](' + encodeURI(report) + ') [网页](' + pathToFileURL(linked).href + ')' }] } }) +
    '\n' + JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: '[用户输入](' + other + ')' } }) + '\n');
  db.prepare("INSERT INTO threads (id,cwd,name,source,rollout_path) VALUES (?,?,'网页测试','cli',?)").run(thread, root, rollout);
  db.close();
  await writeFile(join(root, 'app.html'), '<h1>ready</h1>');
  const registry = await createRelayAuthStore({ sqlitePath: ':memory:' });
  const relayServer = createRelayServer({ authStore: registry, accessToken: 'test-share', staticDir: '', stunUrls: [], logger: { log() {} } });
  const relayUrl = 'http://127.0.0.1:' + (await relayServer.listen({ host: '127.0.0.1', port: 0 })).port;
  t.after(() => relayServer.close());
  t.after(() => registry.close());
  await writeFile(join(root, 'relay-config.json'), JSON.stringify({ enabled: true, relays: [relayUrl],
    accessToken: 'test-share', enableP2p: false }));
  const temp = createServer().listen(0, '127.0.0.1');
  await once(temp, 'listening');
  const port = temp.address().port, origin = 'http://127.0.0.1:' + port;
  await new Promise(resolve => temp.close(resolve));
  const launch = () => spawn(process.execPath, ['server.mjs', '--port', String(port), '--codex-home', root, '--codex-bin', process.execPath,
    '--kimi-home', join(root, 'kimi'), '--antigravity-home', join(root, 'agy')], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], cwd: new URL('../', import.meta.url),
    env: { ...process.env, MORAI_DATA_DIR: root, MORAI_ENABLED_ENGINES: 'codex', MORAI_CDP_ENDPOINT: '',
      MORAI_SHARED_APP_SERVER_URL: '', MORAI_SHARED_APP_SERVER_TOKEN: '', MORAI_LAUNCHER_SETTINGS_FILE: join(root, 'settings.json') }
  });
  let child = launch(), done = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await done;
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  for (let i = 0; i < 120 && child.exitCode === null; i++) {
    if (await fetch(origin + '/api/machine').catch(() => null)) break;
    await delay(100);
  }
  assert.equal(child.exitCode, null, errors);
  assert.equal((await fetch(origin + '/workspace-web.js')).status, 200);
  const endpoint = '/api/threads/' + thread + '/web';
  const portEndpoint = '/api/workspace-web/port';
  let cookie = '';
  const post = (url, data) => fetch(origin + url, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify(data) });
  const params = { mode: 'android', phonePort: 12345 };
  assert.equal((await post(portEndpoint, { ...params, port: 8080 })).status, 401);
  assert.equal((await post(endpoint, params)).status, 401);
  assert.equal((await fetch(origin + '/api/share-links')).status, 401);
  assert.equal((await post('/api/share-links/chat', {})).status, 401);
  assert.equal((await post('/api/share-links/revoke', {})).status, 401);
  for (const action of ['pause', 'resume', 'reshare', 'forget']) assert.equal((await post('/api/share-links/' + action, {})).status, 401);
  const tempFile = (path, suffix = '', headers = {}) => fetch(origin + '/api/threads/' + thread +
    '/file?' + new URLSearchParams({ path }) + suffix, { headers: { cookie, ...headers } });
  assert.equal((await tempFile(report)).status, 401);
  assert.equal((await fetch(origin + '/api/file-access')).status, 401);
  const { code } = JSON.parse(await readFile(join(root, 'pairing.json')));
  const paired = await post('/api/pair', { code });
  assert.equal(paired.status, 200);
  cookie = paired.headers.get('set-cookie').split(';')[0];
  assert.equal((await tempFile(other)).status, 403);
  assert.deepEqual(await (await tempFile(report, '&kind=1')).json(), { directory: false });
  const preview = await (await tempFile(report, '&preview=1')).json();
  assert.equal(preview.temporary, true);
  assert.equal(preview.text, 'temp report');
  const range = await tempFile(report, '&download=1', { range: 'bytes=5-10' });
  assert.equal(range.status, 206);
  assert.match(range.headers.get('content-disposition'), /attachment/);
  assert.equal(await range.text(), 'report');
  assert.equal((await tempFile(root.replaceAll('\\', '/') + '/test.jsonl')).status, 403);
  // A checkout under the OS temp directory follows the separate temp-file policy.
  if (!temporaryFilePath(linked)) {
    assert.equal((await tempFile(linked, '&download=1')).status, 403);
    const first = await tempFile(linked, '&preview=1');
    assert.equal(first.status, 403);
    const denied = await first.json();
    assert.equal(denied.code, 'FILE_ACCESS_REQUIRED');
    assert.equal(denied.permission.path, linked);
    assert.equal(denied.text, undefined);
    assert.equal((await tempFile(linked, '&kind=1')).status, 403);
    assert.equal((await post('/api/file-access', { action: 'grant', path: linked, scope: 'file' })).status, 403);
    const grant = await post('/api/file-access', { action: 'grant', id: denied.permission.id, scope: 'file' });
    assert.equal(grant.status, 200);
    const { entries } = await grant.json();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].path, linked);
    const info = await (await tempFile(linked, '&preview=1')).json();
    assert.equal(info.external, true);
    assert.equal(info.relPath, 'index.html');
    assert.match(info.text, /MORAI/);
    const chunk = await tempFile(linked, '&download=1', { range: 'bytes=0-3' });
    assert.equal(chunk.status, 206);
    assert.equal(await chunk.text(), '<!do');
    assert.equal((await tempFile(linked.replace('index.html', 'app.js'), '&download=1')).status, 403);
    assert.deepEqual(await (await post('/api/file-access', { action: 'revoke', id: entries[0].id })).json(), { entries: [] });
    assert.equal((await tempFile(linked, '&download=1')).status, 403);
  }
  for (const file of ['search-model.js', 'search-page.js', 'task-history.js', 'share-links.js', 'process-manager.js']) {
    assert.equal((await fetch(origin + '/' + file)).status, 200);
  }
  const shares = () => fetch(origin + '/api/share-links', { headers: { cookie } }).then(r => r.json());
  for (let n = 0; n < 100 && !(await shares()).relay; n++) await delay(30);
  const projectShare = { mode: 'share', ...relayShare };
  assert.equal((await shares()).portSharing, true);
  const localPort = await listen(t, createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('demo ' + req.url);
  }));
  for (const invalid of [{ port }, { port: localPort, apiPort: port }, { port: 9222 },
    { port: localPort, file: 'app.html', cwd: root }, { file: 'app.html' }, { port: localPort, path: '//remote' }]) {
    for (const action of [params, projectShare]) assert.equal((await post(portEndpoint, { ...action, ...invalid })).status, 400);
  }
  const target = { port: localPort, path: '/demo?n=1' };
  const debug = await (await post(portEndpoint, { mode: 'lan', ...target })).json();
  assert.equal(new URL(debug.url).hostname, '127.0.0.1');
  assert.equal((await fetch(debug.url, { redirect: 'manual' })).headers.get('location'), target.path);
  await post('/api/workspace-web/stop', { id: debug.id });
  const portLink = await (await post(portEndpoint, { ...projectShare, ...target })).json();
  assert.equal(portLink.kind, 'site');
  assert.equal((await post(endpoint, { ...projectShare, port })).status, 400);
  const resultShare = await post(endpoint, { ...projectShare, file: 'app.html' });
  assert.equal(resultShare.status, 200, errors);
  let link = await resultShare.json();
  assert.ok(link.url.startsWith(relayUrl + '/share.html#'));
  assert.equal((await shares()).management, true);
  assert.equal((await (await post('/api/share-links/pause', { id: link.id })).json()).state, 'paused');
  assert.equal((await (await post('/api/share-links/resume', { id: link.id })).json()).state, 'active');
  const replacement = await (await post('/api/share-links/reshare', { id: link.id, minutes: 60 })).json();
  assert.notEqual(replacement.url, link.url);
  assert.equal((await shares()).history[0].id, link.id);
  assert.equal((await post('/api/share-links/forget', { id: link.id })).status, 200);
  assert.deepEqual((await shares()).history, []);
  link = replacement;
  assert.equal((await post('/api/share-links/chat', { ...relayShare, messages: [{ kind: 'commandExecution', text: 'private' }] })).status, 400);
  const chat = await (await post('/api/share-links/chat', { ...relayShare, messages: [{ kind: 'userMessage', text: '分享' }] })).json();
  assert.deepEqual((await shares()).links.map(row => row.id), [portLink.id, link.id, chat.id]);
  for (let i = 0; i < 100 && !(await registry.shares.states([chat.id])).length; i++) await delay(30);
  child.kill();
  await done;
  await registry.shares.update({ id: chat.id, action: 'terminate' });
  child = launch();
  done = once(child, 'exit');
  child.stderr.on('data', chunk => { errors += chunk; });
  for (let i = 0; i < 120 && child.exitCode === null; i++) {
    if (await fetch(origin + '/api/machine').catch(() => null)) break;
    await delay(100);
  }
  assert.equal(child.exitCode, null, errors);
  cookie = (await post('/api/pair', { code })).headers.get('set-cookie').split(';')[0];
  const removed = join(root, '.active-shares', chat.id + '.json');
  for (let n = 0; n < 100 && existsSync(removed); n++) await delay(30);
  assert.equal(existsSync(removed), false);
  assert.ok((await shares()).links.some(row => row.url === portLink.url));
  const [host, key, grant, secret] = new URL(portLink.url).hash.slice(1).split('.');
  const guest = createRelayClient({ hostId: host, hostPublicKey: key, relays: [relayUrl], clientKeyPair: await generateIdentityKeyPair(),
    share: { id: grant, token: secret }, WebSocketImpl: WebSocket });
  t.after(() => guest.close());
  assert.equal((await guest.connect()).share.entry, target.path);
  assert.equal(await (await guest.fetch('/share' + target.path)).text(), 'demo ' + target.path);
  guest.close();
  assert.equal((await post('/api/share-links/revoke', { id: portLink.id })).status, 200);
  assert.deepEqual((await shares()).links.map(row => row.url), [link.url]);
  const [hostId, hostPublicKey, shareId, token] = new URL(link.url).hash.slice(1).split('.');
  const visitor = createRelayClient({ hostId, hostPublicKey, relays: [relayUrl], clientKeyPair: await generateIdentityKeyPair(),
    share: { id: shareId, token }, WebSocketImpl: WebSocket });
  t.after(() => visitor.close());
  await visitor.connect();
  assert.match(await (await visitor.fetch('/share/app.html')).text(), /ready/);
  visitor.close();
  assert.equal((await post('/api/share-links/revoke', { id: link.id })).status, 200);
  assert.deepEqual((await shares()).links, []);
  const search = types => fetch(origin + '/api/search?' + new URLSearchParams({ q: '命中', types }),
    { headers: { cookie } }).then(response => response.json());
  const results = await search('answer');
  assert.equal(results.matches[0]?.count, 2);
  assert.equal(results.matches[0].hits[1].itemId, 'answer');
  assert.equal((await search('user')).matches.length, 0);
  assert.equal((await post(endpoint, { ...params, port })).status, 400);
  const result = await post(endpoint, { ...params, file: 'app.html' });
  assert.equal(result.status, 200, errors);
  const { id, url } = await result.json();
  const socket = () => new WebSocket(origin.replace('http:', 'ws:') + '/api/workspace-web/ws?id=' + id, { origin, headers: { cookie } });
  const client = socket();
  await once(client, 'open');
  const data = new Promise(resolve => client.on('message', (value, binary) => { if (binary) resolve(value.toString()); }));
  client.send(Buffer.from('GET ' + new URL(url).pathname + ' HTTP/1.1\r\nHost: 127.0.0.1:12345\r\n\r\n'));
  assert.match(await data, /303 See Other/);
  client.send('written');
  const closed = once(client, 'close');
  await post('/api/workspace-web/stop', { id });
  await closed;
  await assert.rejects(once(socket(), 'open'));
});

test('手机在传输前选择大文件的打开方式，下载成功后交给系统，预览可超出旧上限', { skip: !chrome }, async t => {
  const relay = createRelayServer({ accessToken: 'choose', staticDir: '', stunUrls: [], logger: { log() {} } });
  const origin = 'http://127.0.0.1:' + (await relay.listen({ host: '127.0.0.1', port: 0 })).port;
  t.after(() => relay.close());
  const { page } = await browserPage(t, origin);
  const reads = [];
  await page.route('**/api/threads/demo/file?*', async route => {
    reads.push(new URL(route.request().url()).searchParams.get('path'));
    await route.fulfill({ path: join(process.cwd(), 'public/morai-icon-192.png'), contentType: 'image/png' });
  });
  await page.evaluate(async () => {
    const { openWorkspaceFilesSheet } = await import('/workspace-files.js');
    window.calls = [];
    window.moraiFileSaver = {
      postMessage(json) {
        const message = JSON.parse(json);
        window.calls.push(message);
        const result = message.action === 'finish' ? { savedId: 'local-file' } : {};
        queueMicrotask(() => this.onmessage({ data: JSON.stringify(result) }));
      }
    };
    const sheet = document.createElement('main');
    document.body.replaceChildren(sheet);
    const files = ['大图.png', '小图.png', '游戏.html'].map((name, i) => ({ name, relPath: name,
      kind: i === 2 ? 'text' : 'image', mime: i === 2 ? 'text/plain' : 'image/png',
      size: [40, 5, 1][i] * 1024 ** 2, ...(i === 2 && { text: '<h1>游戏</h1>' }) }));
    openWorkspaceFilesSheet({ showSheet: () => sheet, agentBase: () => '/api', threadId: 'demo',
      api: async (path, body) => {
        if (path === '/api/share-links') return { relay: false, lan: true, links: [] };
        if (path.endsWith('/web')) {
          window.created = body;
          if (body.mode === 'share') return { label: body.file || '网站', scope: 'lan', expiresAt: Date.now() + 600000,
            id: 'share', url: 'http://192.168.0.2:3002/.morai-open/share' };
          return { id: 'demo', url: 'http://192.168.0.2:3001/.morai-open/demo' };
        }
        if (path.endsWith('/stop')) { window.stopped = body; return {}; }
        if (path.includes('preview')) return files.find(f => f.name === new URL(path, location.href).searchParams.get('path'));
        return { files };
      } });
  });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const open = name => page.locator('.workspace-file-main', { hasText: name }).click();
  await open('大图.png');
  await page.getByText('下载后打开').waitFor();
  assert.deepEqual(reads, []);
  await click('预览');
  await page.waitForFunction(() => document.querySelector('.preview-image-view img')?.naturalWidth > 0);
  assert.deepEqual(reads, ['大图.png']);
  await click('返回列表');
  await open('大图.png');
  await click('下载后打开');
  await page.waitForFunction(() => window.calls.some(row => row.action === 'view'));
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), { action: 'view', savedId: 'local-file' });
  assert.deepEqual(reads, ['大图.png', '大图.png']);
  await click('返回列表');
  await open('小图.png');
  await page.locator('.preview-image-view img').waitFor();
  assert.equal(await page.getByText('下载后打开').count(), 0);
  await click('返回列表');
  await open('游戏.html');
  await click('分享链接');
  assert.equal(await page.getByLabel('访问范围').inputValue(), 'lan');
  await page.getByLabel('有效期').selectOption('10');
  await click('创建分享链接');
  await page.getByLabel('分享地址').waitFor();
  assert.deepEqual(await page.evaluate(() => window.created), { mode: 'share', file: '游戏.html', ...lanShare });
  await click('关闭');
  await click('运行网页');
  await click('创建局域网链接');
  await page.getByRole('link', { name: '打开调试网页' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.created), { mode: 'lan', file: '游戏.html' });
  await click('停止调试');
  assert.deepEqual(await page.evaluate(() => window.stopped), { id: 'demo' });
  await click('返回列表');
  await click('网页调试');
  await page.getByLabel('网页端口').fill('5173');
  await page.getByLabel('打开路径').fill('/home?q=1');
  await page.getByLabel(/转发.*后端/).fill('8080');
  await click('分享链接');
  await click('创建分享链接');
  await page.getByLabel('分享地址').waitFor();
  assert.deepEqual(await page.evaluate(() => window.created), {
    mode: 'share', scope: 'lan', minutes: 60, port: 5173, path: '/home?q=1', apiPort: 8080
  });
  await click('关闭');
  await click('创建局域网链接');
  await page.getByRole('link', { name: '打开调试网页' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.created), { mode: 'lan', port: 5173, path: '/home?q=1', apiPort: 8080 });
  await click('停止调试');
});

test('工作区预览打开中文网页及同目录资源，关闭时区分设备', async t => {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'morai-site-'));
  const web = createWorkspaceWeb({ addresses: () => ['127.0.0.1'] });
  t.after(async () => {
    web.close();
    await rm(cwd, { recursive: true, force: true });
  });
  await mkdir(join(cwd, 'site'));
  const html = '<link rel="stylesheet" href="light.css"><h1>栖光</h1>';
  await writeFile(join(cwd, 'site', '首页.html'), html);
  await writeFile(join(cwd, 'site', 'light.css'), 'body { color: orange }');
  const { id, url } = await web.start('tablet', cwd, { file: 'site/首页.html', mode: 'lan' });
  const start = await fetch(url, { redirect: 'manual' });
  assert.equal(start.status, 303);
  const entry = new URL(start.headers.get('location'), url);
  assert.equal(decodeURIComponent(entry.pathname), '/首页.html');
  const headers = { cookie: start.headers.get('set-cookie').split(';')[0] };
  assert.equal((await fetch(entry)).status, 403);
  assert.equal(await (await fetch(entry, { headers })).text(), html);
  web.stop('phone', id);
  const stylesheet = await fetch(new URL('light.css', entry), { headers });
  assert.match(stylesheet.headers.get('content-type'), /^text\/css/);
  assert.equal(await stylesheet.text(), 'body { color: orange }');
  web.stop('tablet', id);
  await assert.rejects(fetch(entry, { headers }), /fetch failed/);
});
