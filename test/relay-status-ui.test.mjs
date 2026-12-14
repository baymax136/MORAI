import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium, devices } from 'playwright-core';

const chrome = [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'
].find(existsSync);

const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app.css"></head><body>
<main class="shell"><header class="topbar">MORAI</header><div class="viewport"></div>
<footer class="dock"><div class="dock-inner"><textarea aria-label="消息输入框"></textarea></div></footer></main>
<script type="module">
  import { installRelayStatusUi } from '/relay-transport.js';
  const status = { state: 'connected', transport: 'p2p', rttMs: 12, hostFingerprint: 'fixture',
    activeRelayOrigin: 'https://primary.example', relays: ['https://primary.example', 'https://standby.example'] };
  let visible = true;
  const ui = installRelayStatusUi({
    getStatus: () => status,
    isBadgeVisible: () => visible,
    setBadgeVisible: value => { visible = value; ui.syncVisibility(); },
    switchRelay: origin => { document.body.dataset.selectedRelay = origin; },
  });
  window.renderPing = () => { status.rttMs++; ui.render(status); };
  window.relayState = state => ui.render({ ...status, state, lastError: '中继节点连接中断' });
  ui.render(status);
</script></body></html>`;

async function localFixture(t) {
  const files = new Map([
    ['/app.css', ['public/app.css', 'text/css']],
    ['/relay-transport.js', ['public/relay-transport.js', 'text/javascript']],
    ...['tunnel-crypto', 'tunnel-mux', 'relay-client', 'relay-origins'].map(name => [
      `/${name}.mjs`, [`lib/${name}.mjs`, 'text/javascript']
    ])
  ]);
  const server = createServer(async (request, response) => {
    if (request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(html);
      return;
    }
    const file = files.get(request.url);
    if (!file) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': `${file[1]}; charset=utf-8` });
    response.end(await readFile(new URL(`../${file[0]}`, import.meta.url)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  return { browser, url: `http://127.0.0.1:${server.address().port}` };
}

test('relay status docks below the composer and stays clickable while its status changes', { skip: !chrome }, async t => {
  const { browser, url } = await localFixture(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(url);
  const badge = page.locator('.morai-relay-slot .morai-relay-pill');
  await badge.waitFor({ state: 'visible' });
  const rect = await badge.boundingBox();
  const composer = await page.getByRole('textbox').boundingBox();
  assert.ok(Math.abs(rect.x + rect.width / 2 - 640) < 2);
  assert.ok(rect.y >= composer.y + composer.height);

  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.evaluate(() => window.renderPing());
  await page.mouse.up();
  const panel = page.locator('#morai-relay-panel');
  await panel.waitFor({ state: 'visible' });
  assert.equal(await badge.getAttribute('aria-expanded'), 'true');
  assert.ok((await panel.boundingBox()).y < rect.y);
  await page.evaluate(() => window.relayState('reconnecting'));
  const issue = panel.locator('.morai-relay-err');
  assert.equal(await issue.isVisible(), true);
  await issue.getByRole('button').click();
  assert.equal(await issue.isVisible(), false);
  await page.evaluate(() => {
    window.relayState('connected');
    window.relayState('reconnecting');
    window.relayState('connected');
  });
  assert.equal(await issue.isVisible(), false);

  const standby = page.getByRole('button', { name: 'standby.example 切换' });
  const node = await standby.boundingBox();
  await page.mouse.move(node.x + 15, node.y + node.height / 2);
  await page.mouse.down();
  await page.evaluate(() => window.renderPing());
  await page.mouse.up();
  assert.equal(await page.locator('body').getAttribute('data-selected-relay'), 'https://standby.example');
  await page.keyboard.press('Escape');
  assert.equal(await badge.getAttribute('aria-expanded'), 'false');
});

test('touch drag folds the relay badge at the edge and it can be reopened and reset', { skip: !chrome }, async t => {
  const { browser, url } = await localFixture(t);
  const { defaultBrowserType, ...mobile } = devices['iPhone 13'];
  const page = await browser.newPage(mobile);
  await page.goto(url);
  const badge = page.locator('.morai-relay-pill');
  await badge.waitFor({ state: 'visible' });
  const initial = await badge.boundingBox();
  assert.ok(initial.height >= 43);
  await badge.tap();
  await page.locator('#morai-relay-panel').waitFor({ state: 'visible' });
  await badge.tap();

  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }]
  });
  await touch('touchStart', initial.x + initial.width / 2, initial.y + initial.height / 2);
  await touch('touchMove', 50, 450);
  await touch('touchMove', 9, 435);
  await touch('touchEnd');
  const handle = page.getByRole('button', { name: '展开公网连接' });
  await handle.waitFor({ state: 'visible' });
  assert.equal(await page.locator('.morai-relay-badge-wrap').getAttribute('data-edge'), 'left');
  assert.equal(await page.locator('#morai-relay-panel').isVisible(), false);
  await page.reload();
  await handle.tap();
  await page.getByText(/贴边隐藏/).waitFor();
  const panel = await page.locator('#morai-relay-panel').boundingBox();
  assert.ok(panel.x >= 0 && panel.x + panel.width <= mobile.viewport.width);
  await page.getByRole('button', { name: '移回会话底部' }).tap();
  assert.equal(await page.locator('.morai-relay-slot .morai-relay-pill').isVisible(), true);
  assert.equal(await page.locator('#morai-relay-panel').isVisible(), false);
});
