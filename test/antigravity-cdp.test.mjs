import assert from 'node:assert/strict';
import { createDesktopDialogs } from '../lib/desktop-dialog.mjs';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import {
  createAntigravityCdpDesktop,
  isAntigravityPageUrl,
  parseModelAndEffort,
  parsePermissionLabel,
  parseQuotaPanelData,
  parseQuotaResetCountdown
} from '../lib/providers/antigravity/cdp-desktop.mjs';
import { wakeAntigravityWindow } from '../lib/providers/antigravity/platform.mjs';
import { remoteLayout } from '../lib/cdp-core.mjs';

const executablePath = [chromium.executablePath(),
  ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).flatMap(root => [
    join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ]),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome'
].find(path => existsSync(path));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(error => error ? reject(error) : resolve(port));
    });
    server.once('error', reject);
  });
}

const mockHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Demo Task - Antigravity</title></head>
<body>
  <div data-testid="conversation-list-sidebar">
    <div data-testid="conversation-row-sidebar" data-cascade-id="11111111-1111-4111-8111-111111111111" data-selected="true" data-pinned="false">
      <a href="/c/11111111-1111-4111-8111-111111111111" aria-label="Demo Task">Demo Task</a>
    </div>
    <div data-testid="conversation-row-sidebar" data-cascade-id="22222222-2222-4222-8222-222222222222" data-selected="false" data-pinned="false">
      <a href="/c/22222222-2222-4222-8222-222222222222" aria-label="Second Task">Second Task</a>
    </div>
    <a data-testid="new-conversation-button" href="/">新建会话</a>
  </div>
  <main data-testid="conversation-view" data-cascade-id="11111111-1111-4111-8111-111111111111">
    <!-- Decoy empty listboxes matching real Antigravity Electron DOM -->
    <div role="listbox" style="width:1px;height:1px;"></div>
    <div role="listbox" style="width:1px;height:1px;"></div>
    <div id="approval-card" role="alertdialog">
      <pre>npm run build</pre>
      <button type="button" id="allow-once">Allow Once</button>
      <button type="button" id="deny-btn">Deny</button>
    </div>
    <div id="slash-menu" role="listbox" hidden>
      <div role="option">/plan Create an implementation plan</div>
      <div role="option">/compact Summarize current context</div>
    </div>
    <div id="model-selector-panel" data-testid="model-selector-panel" role="menu" hidden>
      <div role="menuitem" aria-haspopup="menu" data-ces-effort-group-item="1" data-ces-model-selected="true">
        <span data-testid="model-selector-effort-group" data-model-base="Gemini 4 Neon">Gemini 4 Neon</span> High
      </div>
      <div role="menuitem" aria-haspopup="menu" data-ces-effort-group-item="1" data-ces-model-selected="false">
        <span data-testid="model-selector-effort-group" data-model-base="Claude Sonnet 5.5">Claude Sonnet 5.5</span> Medium
      </div>
      <div data-ces-effort-row="true">
        <div id="effort-slider" role="slider" tabindex="0" aria-label="推理等级" aria-valuemin="0" aria-valuemax="3" aria-valuenow="2" aria-valuetext="High" aria-disabled="false"></div>
      </div>
      <div id="view-usage" role="menuitem" data-testid="model-selector-view-usage">View Usage</div>
    </div>
    <div id="quota-panel" data-testid="model-quota-panel" role="menu" hidden>
      <div role="group">
        <div role="presentation">Gemini Models</div>
        <div>Weekly limit 79% left Resets in 5d 22h</div>
        <div>5h limit 50% left Resets in 1h 3m</div>
      </div>
      <div role="group">
        <div role="presentation">Claude and GPT models</div>
        <div>Weekly limit 100% left</div>
        <div>5h limit 100% left</div>
      </div>
    </div>
    <div id="perm-menu" data-testid="permissions-menu" role="menu" hidden>
      <div role="menuitem" data-testid="permissions-preset-option-request_review">Request Review</div>
      <div role="menuitem" data-testid="permissions-preset-option-default">Default</div>
      <div role="menuitem" data-testid="permissions-preset-option-auto">Auto</div>
      <div role="menuitem" data-testid="permissions-preset-option-turbo" aria-checked="true">Turbo</div>
    </div>
    <div id="portal-backdrop" data-base-ui-portal="" hidden>
      <div role="presentation" data-base-ui-inert="" style="position:fixed;inset:0;z-index:999;"></div>
    </div>
    <form>
      <div id="composer" contenteditable="true" role="combobox" aria-label="Message input" style="min-height:24px;"></div>
      <button type="button" id="model-btn" data-testid="model-selector-trigger" aria-label="Select model, current: Gemini 4 Neon High.">Gemini 4 Neon High</button>
      <button type="button" id="perm-btn" data-testid="permissions-selector-trigger" aria-label="Agent permissions preset selector, current: Turbo">Turbo</button>
      <button type="button" id="send-btn" data-testid="input-send-button" aria-label="Send">Send</button>
      <button type="button" id="stop-btn" data-testid="input-cancel-button" aria-label="Cancel (Ctrl+D)" hidden>Cancel</button>
    </form>
  </main>
  <script>
    const tiers = ['Low', 'Medium', 'High', 'Max'];
    const state = { sent: [], approved: null, stopped: false, opened: null, model: 'Gemini 4 Neon', effort: 'High', perm: 'Turbo' };
    window.__agyTestState = state;
    const composer = document.getElementById('composer');
    const modelPanel = document.getElementById('model-selector-panel');
    const slider = document.getElementById('effort-slider');
    const permMenu = document.getElementById('perm-menu');

    document.querySelectorAll('[data-testid="conversation-row-sidebar"] a').forEach(link => {
      link.addEventListener('click', event => {
        event.preventDefault();
        const href = link.getAttribute('href');
        const id = href.split('/').pop();
        document.querySelector('main').setAttribute('data-cascade-id', id);
        history.replaceState(null, '', href);
        state.opened = href;
      });
    });
    document.getElementById('allow-once').addEventListener('click', () => {
      state.approved = 'accept';
      document.getElementById('approval-card').hidden = true;
    });
    document.getElementById('send-btn').addEventListener('click', () => {
      state.sent.push(composer.innerText.trim());
      composer.innerText = '';
      document.getElementById('stop-btn').hidden = false;
    });
    document.getElementById('stop-btn').addEventListener('click', () => {
      state.stopped = true;
      document.getElementById('stop-btn').hidden = true;
    });
    composer.addEventListener('input', () => {
      document.getElementById('slash-menu').hidden = !composer.innerText.startsWith('/');
    });
    document.getElementById('model-btn').addEventListener('click', () => { modelPanel.hidden = !modelPanel.hidden; });
    const quotaPanel = document.getElementById('quota-panel');
    document.getElementById('view-usage').addEventListener('mouseenter', () => { quotaPanel.hidden = false; });
    document.getElementById('view-usage').addEventListener('click', () => { quotaPanel.hidden = false; });
    modelPanel.querySelectorAll('[role="menuitem"]').forEach(row => {
      row.addEventListener('click', () => {
        state.model = row.querySelector('[data-model-base]').getAttribute('data-model-base');
        document.getElementById('model-btn').setAttribute('aria-label', 'Select model, current: ' + state.model + ' ' + state.effort + '.');
        modelPanel.hidden = true;
      });
    });
    slider.addEventListener('keydown', e => {
      let v = Number(slider.getAttribute('aria-valuenow'));
      if (e.key === 'ArrowLeft') v = Math.max(0, v - 1);
      if (e.key === 'ArrowRight') v = Math.min(3, v + 1);
      slider.setAttribute('aria-valuenow', String(v));
      slider.setAttribute('aria-valuetext', tiers[v]);
      state.effort = tiers[v];
      document.getElementById('model-btn').setAttribute('aria-label', 'Select model, current: ' + state.model + ' ' + state.effort + '.');
    });
    document.getElementById('perm-btn').addEventListener('click', () => { permMenu.hidden = !permMenu.hidden; });
    permMenu.querySelectorAll('[data-testid^="permissions-preset-option-"]').forEach(item => {
      item.addEventListener('click', () => {
        state.perm = item.getAttribute('data-testid').slice('permissions-preset-option-'.length);
        document.getElementById('perm-btn').innerText = item.innerText.trim();
        document.getElementById('perm-btn').setAttribute('aria-label', 'Agent permissions preset: ' + item.innerText.trim());
        permMenu.hidden = true;
      });
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        modelPanel.hidden = true;
        quotaPanel.hidden = true;
        permMenu.hidden = true;
        document.getElementById('portal-backdrop').hidden = true;
      }
    });
  </script>
</body>
</html>`;

test('Antigravity URL filter ignores data splash pages and parses model + effort + permission labels', () => {
  assert.equal(isAntigravityPageUrl('data:text/html,<!doctype html>'), false);
  assert.equal(isAntigravityPageUrl('about:blank'), false);
  assert.equal(isAntigravityPageUrl('https://127.0.0.1:56417/c/f10937b2-2876-4a19-b3d0-a0c6b053c726'), true);
  assert.deepEqual(parseModelAndEffort('Select model, current: Gemini 4 Neon High. Applies to /btw'), { model: 'Gemini 4 Neon', effort: 'high' });
  assert.equal(parsePermissionLabel('', 'Agent permissions preset selector, current: Turbo'), 'turbo');
  assert.equal(parsePermissionLabel('', 'Agent permissions preset: Request Review, locked'), 'request_review');

  const now = 1_700_000_000_000;
  assert.equal(parseQuotaResetCountdown('Resets in 1h 3m', now), Math.round((now + 63 * 60_000) / 1000));
  assert.equal(parseQuotaResetCountdown('Resets in 5d 22h', now), Math.round((now + (5 * 24 + 22) * 3_600_000) / 1000));
  const parsed = parseQuotaPanelData([
    { name: 'Gemini Models', rows: ['Weekly limit\n79% left\nResets in 5d 22h', '5h limit\n50% left\nResets in 1h 3m'] },
    { name: 'Claude and GPT models', rows: ['Weekly limit\n100% left', '5h limit\n100% left'] }
  ], 'Gemini 4 Neon', now);
  assert.equal(parsed.group, 'Gemini Models');
  assert.equal(parsed.percent, 50);
  assert.deepEqual(parsed.windows.map(w => [w.id, w.percent]), [['5h', 50], ['weekly', 79]]);
  const claudeParsed = parseQuotaPanelData([
    { name: 'Gemini Models', rows: ['Weekly limit\n79% left', '5h limit\n50% left'] },
    { name: 'Claude and GPT models', rows: ['Weekly limit\n88% left', '5h limit\n92% left'] }
  ], 'Claude Sonnet 5.5', now);
  assert.equal(claudeParsed.group, 'Claude and GPT models');
  assert.deepEqual(claudeParsed.windows.map(w => [w.id, w.percent]), [['5h', 92], ['weekly', 88]]);

  assert.deepEqual(remoteLayout({ kind: 'viewport', layout: 'portrait', width: 480, height: 960, captureSize: 1280 }), {
    mode: 'portrait', width: 480, height: 960, captureSize: 1280
  });
  assert.deepEqual(remoteLayout({ layout: 'landscape', width: 1280, height: 720 }), {
    mode: 'landscape', width: 1280, height: 720
  });
  assert.deepEqual(remoteLayout({ layout: 'desktop' }), { mode: 'desktop' });
  assert.equal(remoteLayout({ layout: 'portrait', width: 960, height: 480 }), null);
});

test('Antigravity CDP adapter ignores splash tabs, types into combobox editor, adjusts model/effort/permissions, and captures frames', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const cdpPort = await freePort();
  const pageServer = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(mockHtml);
  });
  await new Promise(resolve => pageServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => pageServer.close(resolve)));
  const pageOrigin = `http://127.0.0.1:${pageServer.address().port}`;

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [`--remote-debugging-port=${cdpPort}`]
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
  // Create a splash data: page BEFORE the real page (simulating real Antigravity Electron startup).
  const splash = await context.newPage();
  await splash.goto('data:text/html,<!doctype html><html><body>Splash</body></html>');
  const page = await context.newPage();
  await page.goto(`${pageOrigin}/c/11111111-1111-4111-8111-111111111111`);

  const desktop = createAntigravityCdpDesktop(`http://127.0.0.1:${cdpPort}`);
  t.after(() => desktop.close());

  const idx = await desktop.index();
  assert.equal(idx.threads.length, 2);
  assert.equal(idx.activeId, '11111111-1111-4111-8111-111111111111');
  assert.equal((await desktop.dialogTarget(idx.activeId)).threadId, idx.activeId);
  assert.equal(await desktop.dialogTarget('22222222-2222-4222-8222-222222222222'), undefined);
  const exchange = createDesktopDialogs();
  const sync = input => exchange({ input, owner: 'phone', authorized: () => true,
    resolve: () => desktop.dialogTarget(idx.activeId) });
  assert.deepEqual(await sync({}), { open: false }); // Inline approval card
  await page.evaluate(() => {
    const modal = document.createElement('dialog');
    modal.innerHTML = '<button onclick="this.parentElement.close()">下一步</button>';
    document.body.append(modal);
    modal.showModal();
  });
  const { frame: dialogFrame } = await sync({});
  await assert.rejects(desktop.send(idx.activeId, { text: '遮挡中' }), /弹窗/);
  await sync({ frame: dialogFrame, action: { kind: 'tap', x: .5, y: .5 } });
  assert.deepEqual(await sync({}), { open: false });

  const snap = await desktop.snapshot('11111111-1111-4111-8111-111111111111');
  assert.equal(snap.canSend, true);
  assert.equal(snap.approvals.length, 1);
  assert.equal(snap.model, 'Gemini 4 Neon');
  assert.equal(snap.effort, 'high');
  assert.equal(snap.currentPermission, 'turbo');

  const models = await desktop.modelSettings();
  assert.equal(models.models.length, 2);
  assert.deepEqual(models.models[0].efforts, ['low', 'medium', 'high', 'max']);

  const quota = await desktop.readQuota({ force: true });
  assert.equal(quota.group, 'Gemini Models');
  assert.deepEqual(quota.windows.map(w => [w.id, w.percent]), [['5h', 50], ['weekly', 79]]);

  await assert.rejects(desktop.setModelSettings('11111111-1111-4111-8111-111111111111', { model: 'Unavailable' }), /未提供模型/);
  await desktop.setModelSettings('11111111-1111-4111-8111-111111111111', { model: 'Claude Sonnet 5.5', effort: 'low' });
  const afterModel = await page.evaluate(() => window.__agyTestState);
  assert.equal(afterModel.model, 'Claude Sonnet 5.5');
  assert.equal(afterModel.effort, 'Low');

  const claudeQuota = await desktop.readQuota();
  assert.equal(claudeQuota.group, 'Claude and GPT models');
  assert.deepEqual(claudeQuota.windows.map(w => [w.id, w.percent]), [['5h', 100], ['weekly', 100]]);

  // Simulate a lingering Base UI portal backdrop blocking pointer events before opening permissions.
  await page.evaluate(() => { document.getElementById('portal-backdrop').hidden = false; });
  const perms = await desktop.permissionSettings();
  assert.equal(perms.current, 'turbo');
  assert.deepEqual(perms.modes, ['request_review', 'default', 'auto', 'turbo']);

  await desktop.setPermissionMode('11111111-1111-4111-8111-111111111111', { permissionMode: 'request_review' });
  assert.equal(await page.evaluate(() => window.__agyTestState.perm), 'request_review');

  await desktop.approve('11111111-1111-4111-8111-111111111111', { id: snap.approvals[0].id, decision: 'accept' });
  assert.equal(await page.evaluate(() => window.__agyTestState.approved), 'accept');

  const slash = await desktop.slashCommands('11111111-1111-4111-8111-111111111111', { query: 'pl' });
  assert.ok(slash.commands.some(cmd => cmd.name === '/plan'));

  await desktop.send('11111111-1111-4111-8111-111111111111', { text: '你好 Antigravity' });
  assert.deepEqual(await page.evaluate(() => window.__agyTestState.sent), ['你好 Antigravity']);

  await desktop.interrupt('11111111-1111-4111-8111-111111111111');
  assert.equal(await page.evaluate(() => window.__agyTestState.stopped), true);

  await desktop.open('22222222-2222-4222-8222-222222222222');
  assert.equal(await page.evaluate(() => window.__agyTestState.opened), '/c/22222222-2222-4222-8222-222222222222');

  const endpoint = { origin: 'http://127.0.0.1:8787' };
  const frame = await desktop.remoteFrame(endpoint, '22222222-2222-4222-8222-222222222222');
  assert.ok(Buffer.isBuffer(frame.image) && frame.image.length > 100);
  assert.equal(frame.layout, 'desktop');

  // Resize remote viewport to mobile portrait resolution and verify it takes effect.
  await desktop.remoteAction(endpoint, { kind: 'viewport', layout: 'portrait', width: 480, height: 960, frame: frame.id }, () => true);
  const portraitFrame = await desktop.remoteFrame(endpoint, '22222222-2222-4222-8222-222222222222');
  assert.equal(portraitFrame.layout, 'portrait');
  assert.equal(portraitFrame.width, 480);
  assert.equal(portraitFrame.height, 960);

  // Normalized 0..1 tap coordinates should succeed on the portrait frame.
  await desktop.remoteAction(endpoint, { kind: 'tap', x: 0.5, y: 0.5, frame: portraitFrame.id }, () => true);

  // Open WebRTC video with mobile viewport and verify video frame metadata returns JSON (no image) even when conserveBandwidth is false.
  const viewer = await context.newPage();
  await viewer.goto(pageOrigin);
  const offer = await viewer.evaluate(async () => {
    const peer = new RTCPeerConnection();
    peer.createDataChannel('morai-scroll');
    peer.addTransceiver('video', { direction: 'recvonly' });
    await peer.setLocalDescription(await peer.createOffer());
    return peer.localDescription.sdp;
  });
  const video = await desktop.openRemoteVideo(endpoint, {
    threadId: '22222222-2222-4222-8222-222222222222',
    offer,
    viewport: { kind: 'viewport', layout: 'portrait', width: 480, height: 960, captureSize: 1280 },
    compatible: true,
    fps: 60
  }, () => true);
  assert.ok(video.id && video.answer);
  assert.equal(video.capture, 'cdp');
  assert.equal(video.scrollPipeline, true);

  const videoFrame = await desktop.remoteFrame(endpoint, '22222222-2222-4222-8222-222222222222', {
    conserveBandwidth: false,
    videoId: video.id
  });
  assert.equal(videoFrame.image, undefined);
  assert.equal(videoFrame.layout, 'portrait');
  assert.equal(videoFrame.width, 480);
  assert.equal(videoFrame.height, 960);
  assert.equal(videoFrame.targetFps, 60);
  assert.equal(videoFrame.capture, 'cdp');

  await desktop.closeRemoteVideo(endpoint, video.id);
  const restoredFrame = await desktop.remoteFrame(endpoint, '22222222-2222-4222-8222-222222222222');
  assert.equal(restoredFrame.layout, 'desktop');
  assert.ok(restoredFrame.width > 700 && restoredFrame.width !== 480);
});

test('wakeAntigravityWindow formats Windows, isolated userDataDir, and macOS bundle launches', async () => {
  const calls = [];
  const fakeSpawn = (command, args, opts) => {
    calls.push({ command, args, opts });
    return {
      once(event, cb) { if (event === 'spawn') queueMicrotask(cb); },
      unref() {}
    };
  };

  assert.equal(await wakeAntigravityWindow({
    desktopPath: 'C:\\Programs\\Antigravity\\Antigravity.exe',
    desktopDir: 'C:\\Programs\\Antigravity',
    platform: 'win32',
    spawnProcess: fakeSpawn
  }), true);
  assert.equal(calls[0].command, 'C:\\Programs\\Antigravity\\Antigravity.exe');
  assert.deepEqual(calls[0].args, []);
  assert.equal(calls[0].opts.windowsHide, true);

  assert.equal(await wakeAntigravityWindow({
    desktopPath: 'C:\\Programs\\Antigravity\\Antigravity.exe',
    desktopDir: 'C:\\Programs\\Antigravity',
    userDataDir: 'C:\\MORAI\\userdata',
    home: 'C:\\MORAI\\home',
    platform: 'win32',
    spawnProcess: fakeSpawn
  }), true);
  assert.deepEqual(calls[1].args, ['--user-data-dir=C:\\MORAI\\userdata']);
  assert.equal(calls[1].opts.env.ANTIGRAVITY_HOME, 'C:\\MORAI\\home');

  assert.equal(await wakeAntigravityWindow({
    desktopPath: '/Applications/Antigravity.app/Contents/MacOS/Antigravity',
    desktopDir: '/Applications/Antigravity.app/Contents/MacOS',
    platform: 'darwin',
    spawnProcess: fakeSpawn
  }), true);
  assert.equal(calls[2].command, 'open');
  assert.deepEqual(calls[2].args, ['-a', '/Applications/Antigravity.app']);
});

test('Antigravity CDP adapter stays silent on background polls when tray-closed and wakes on active actions', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const cdpPort = await freePort();
  const pageServer = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(mockHtml);
  });
  await new Promise(resolve => pageServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => pageServer.close(resolve)));
  const pageOrigin = `http://127.0.0.1:${pageServer.address().port}`;

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [`--remote-debugging-port=${cdpPort}`]
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
  // Only a splash data: page is open (simulating Antigravity closed to system tray).
  const splash = await context.newPage();
  await splash.goto('data:text/html,<!doctype html><html><body>TrayOnly</body></html>');

  let wakeReasons = [];
  let reopenedPage;
  const desktop = createAntigravityCdpDesktop(`http://127.0.0.1:${cdpPort}`, {
    async wakeWindow({ reason }) {
      wakeReasons.push(reason);
      if (!reopenedPage || reopenedPage.isClosed()) {
        reopenedPage = await context.newPage();
        await reopenedPage.goto(`${pageOrigin}/c/11111111-1111-4111-8111-111111111111`);
      }
      return true;
    }
  });
  t.after(() => desktop.close());

  // Background polls (snapshot/index) and recoverModeOnly open must NOT wake the tray window, and must tag NO_WINDOW.
  await assert.rejects(() => desktop.snapshot('11111111-1111-4111-8111-111111111111'), err => {
    assert.equal(err.status, 503);
    assert.equal(err.code, 'NO_WINDOW');
    assert.equal(err.cdpDisconnected, false);
    return true;
  });
  await assert.rejects(() => desktop.open('11111111-1111-4111-8111-111111111111', '', { wake: false }), err => {
    assert.equal(err.code, 'NO_WINDOW');
    return true;
  });
  assert.deepEqual(wakeReasons, []);

  // Active remoteFrame wakes the window from tray and succeeds.
  const endpoint = { origin: 'http://127.0.0.1:8787' };
  const frame = await desktop.remoteFrame(endpoint, '11111111-1111-4111-8111-111111111111');
  assert.deepEqual(wakeReasons, ['no-window']);
  assert.ok(Buffer.isBuffer(frame.image) && frame.image.length > 100);

  // Close window back to tray again, then verify send() wakes and delivers the message.
  await reopenedPage.close();
  reopenedPage = null;
  await desktop.send('11111111-1111-4111-8111-111111111111', { text: '从托盘唤醒后发送' });
  assert.deepEqual(wakeReasons, ['no-window', 'no-window']);
  assert.deepEqual(await reopenedPage.evaluate(() => window.__agyTestState.sent), ['从托盘唤醒后发送']);
});
