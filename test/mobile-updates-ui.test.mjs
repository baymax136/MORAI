import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('Android 手机入组、更新、等待系统安装、重开确认和退出，切换电脑取消旧确认', { skip: !chrome }, async t => {
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(7000);
  await page.route('https://group.test/**', route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (!path) return route.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width,initial-scale=1">' });
    if (!['app.css', 'configuration.css', 'configuration-updates.js', 'icons.js'].includes(path)) return route.abort();
    return route.fulfill({ path: fileURLToPath(new URL('../public/' + path, import.meta.url)) });
  });
  await page.goto('https://group.test/');
  await page.addStyleTag({ url: '/app.css' });
  await page.addStyleTag({ url: '/configuration.css' });
  await page.evaluate(async source => {
    const parsed = new DOMParser().parseFromString(source, 'text/html');
    const section = parsed.getElementById('config-updates');
    section.hidden = false;
    document.body.className = 'config-page';
    document.body.replaceChildren(section);
    document.documentElement.style.setProperty('--page-scale', '1');
    const { installUpdatePanel } = await import('/configuration-updates.js');
    const state = window.testData = { group: 'a'.repeat(64), batch: '', kind: '', state: 'ready',
      ready: true, source: true, busy: false, devices: [
        { name: 'Baymax', version: '0.1.32', platform: 'Windows', online: true, phase: 'idle', publisher: true },
        { name: 'BaymaxdeMini', version: '0.1.32', platform: 'Mac · Apple 芯片', online: true, phase: 'idle' },
        { name: 'Baymax-xiaomi', version: '0.1.32', platform: 'Windows', online: false, phase: 'idle' }
      ] };
    window.calls = [];
    const phone = window.phone = { joined: false, enrolled: false, version: '0.1.34', name: '我的手机',
      phase: 'idle', batch: '', offset: 0, phone: crypto.randomUUID() };
    window.moraiGroupUpdates = { postMessage(text) {
      const { action, request, batch } = JSON.parse(text);
      if (action === 'join' || action === 'leave') phone.joined = phone.enrolled = action === 'join';
      if (action === 'sync' && batch && !phone.batch) {
        Object.assign(phone, { batch, phase: 'confirm', detail: '校验通过，等待确认安装', progress: 100 });
      }
      if (action === 'prompt') phone.prompted = true;
      queueMicrotask(() => this.onmessage({ data: JSON.stringify({ request, ...phone }) }));
    }};
    async function api(path, body) {
      const { action } = body;
      if (path !== '/api/configuration/desktop-updates/mobile') throw Error('未知地址');
      window.calls.push(action);
      if (action.endsWith('-device')) window.targeted = body;
      if (action === 'report') {
        state.devices[3] = { ...body.report, android: true, online: true, platform: 'Android' };
      } else if (action === 'leave') state.devices.length = 3;
      else if (action === 'source' || action === 'official') {
        Object.assign(state, { batch: crypto.randomUUID(), kind: action === 'source' ? 'local' : 'official', title: '本地修复' });
        for (const row of state.devices.slice(0, 2)) Object.assign(row, { phase: 'done', batch: state.batch });
      }
      return structuredClone(state);
    }
    window.machine = 'member1';
    const panel = window.panel = installUpdatePanel(api, { getMachineId: () => window.machine, connected: () => true, idle: () => true });
    panel.show(true);
  }, html);
  await page.waitForSelector('#updates-devices article');
  await page.tap('#updates-all');
  assert.ok(await page.isChecked('#updates-include-phone'));
  await page.evaluate(() => { window.machine = 'member2'; window.panel.reset(); });
  assert.ok(!await page.isVisible('#updates-confirm'));
  assert.equal(await page.evaluate(() => window.calls.includes('source')), false);
  await page.waitForSelector('#updates-all:enabled');
  await page.tap('#updates-all');
  await page.tap('#updates-submit');
  await page.waitForFunction(() => window.phone.prompted);
  assert.equal(await page.evaluate(() => window.calls.filter(action => action === 'source').length), 1);
  assert.match(await page.textContent('#updates-devices'), /离线待补/);
  assert.match(await page.textContent('#updates-devices'), /等待确认/);
  assert.match(await page.textContent('#updates-count'), /2\/4/);
  assert.ok(await page.isVisible('#updates-install'));
  await page.evaluate(() => {
    window.phone.phase = 'done';
    window.phone.version = '0.1.35';
    window.phone.detail = '已安装 0.1.35';
    window.dispatchEvent(new Event('morai:foreground'));
  });
  await page.waitForFunction(() => document.getElementById('updates-count').textContent.includes('3/4'));
  assert.match(await page.textContent('#updates-devices'), /0\.1\.35/);
  await page.tap('#updates-membership');
  await page.waitForFunction(() => document.querySelectorAll('#updates-devices article').length === 3);
  await page.selectOption('#updates-channel', 'official');
  await page.tap('#updates-all');
  await page.uncheck('#updates-include-phone');
  await page.tap('#updates-submit');
  await page.waitForFunction(() => window.calls.includes('official'));
  assert.equal(await page.evaluate(() => window.phone.enrolled), false);
  await page.evaluate(() => {
    Object.assign(window.testData, { canForce: true, busy: true });
    window.testData.devices[0].phase = 'waiting';
    window.dispatchEvent(new Event('morai:foreground'));
  });
  await page.waitForSelector('#updates-force:enabled');
  assert.ok(await page.isDisabled('#updates-all'));
  assert.ok(await page.isDisabled('#updates-retry'));
  await page.tap('#updates-force');
  assert.ok(await page.isHidden('#updates-include'));
  assert.match(await page.textContent('#updates-confirm-detail'), /可能中断/);
  await page.tap('#updates-cancel');
  assert.ok(!await page.evaluate(() => window.calls.includes('force')));
  await page.tap('#updates-force');
  await page.evaluate(() => {
    window.testData.batch = crypto.randomUUID();
    window.dispatchEvent(new Event('morai:foreground'));
  });
  await page.waitForSelector('#updates-confirm', { state: 'hidden' });
  assert.ok(!await page.evaluate(() => window.calls.includes('force')));
  await page.tap('#updates-force');
  await page.tap('#updates-submit');
  assert.equal(await page.evaluate(() => window.calls.filter(action => action === 'force').length), 1);
  assert.equal(await page.evaluate(() => window.phone.enrolled), false);
  await page.evaluate(() => {
    Object.assign(window.testData, { busy: false, canForce: false });
    window.testData.devices[1].target = 'only-mac';
    window.dispatchEvent(new Event('morai:foreground'));
  });
  const one = page.getByRole('button', { name: '仅更新此设备' });
  await one.tap();
  assert.match(await page.textContent('#updates-confirm-title'), /仅更新「BaymaxdeMini」/);
  assert.ok(await page.isHidden('#updates-include'));
  await page.tap('#updates-submit');
  const target = await page.evaluate(() => window.targeted);
  assert.equal(target.action, 'official-device');
  assert.equal(target.target, 'only-mac');
  await one.tap();
  await page.evaluate(() => {
    window.testData.devices[1].target = 'new-batch';
    window.dispatchEvent(new Event('morai:foreground'));
  });
  await page.waitForSelector('#updates-confirm', { state: 'hidden' });
  assert.equal(await page.evaluate(() => window.calls.filter(action => action.endsWith('-device')).length), 1);
  assert.deepEqual(errors, []);
});
