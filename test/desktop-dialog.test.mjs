import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createDesktopDialogs } from '../lib/desktop-dialog.mjs';

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

async function fixture(t) {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  const exchange = createDesktopDialogs();
  const sync = (input = {}, args = {}) => exchange({ input, owner: 'phone', authorized: () => true,
    resolve: async () => ({ page, threadId: 'one' }), ...args });
  return { page, sync };
}

const tap = { kind: 'tap', x: .5, y: .5 };
test('弹窗同步只裁出阻塞面板，忽略普通菜单、侧栏和消息正文', { skip: !chrome }, async t => {
  const { page, sync } = await fixture(t);
  await page.setContent(`<textarea>私有草稿</textarea><aside role="dialog">普通侧栏</aside>
    <div data-turn-key="t"><div role="alertdialog" aria-modal="true">内容</div></div>
    <div role="menu">普通菜单</div>`);
  assert.deepEqual(await sync(), { open: false });
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend',
    '<div role="dialog" aria-modal="true" style="position:fixed;inset:0;display:grid;place-items:center">' +
      '<section style="background:white;width:260px;height:140px">说明</section></div>'));
  const data = await sync();
  assert.equal(data.width, 260);
  assert.equal(data.height, 140);
  assert.ok(data.image.startsWith('/9j/'));
  assert.equal(JSON.stringify(data).includes('私有草稿'), false);
  const again = await sync({ frame: data.frame });
  assert.equal(again.image, undefined);
  assert.equal(again.frame, data.frame);
});

test('弹窗操作拒绝过期画面、换窗口、换会话、越界、越权及重复点按', { skip: !chrome }, async t => {
  const { page, sync } = await fixture(t);
  await page.setContent(`<dialog><button onclick="window.hits++">允许一次</button></dialog>
    <script>window.hits=0;document.querySelector('dialog').showModal()</script>`);
  const { frame } = await sync();
  const post = { frame, action: tap };
  await assert.rejects(sync(post, { owner: 'other' }), { status: 409 });
  await assert.rejects(sync(post, { authorized: () => false }), { status: 403 });
  await assert.rejects(sync({ frame, action: { ...tap, x: 1 } }), { status: 400 });
  await assert.rejects(sync(post, { resolve: () => ({ page, threadId: 'two' }) }), { status: 409 });
  const other = await page.context().browser().newPage();
  await assert.rejects(sync({ frame: (await sync()).frame, action: tap }, {
    resolve: () => ({ page: other, threadId: 'one' }) }), { status: 409 });
  const old = await sync();
  await page.locator('button').evaluate(n => n.replaceWith(n.cloneNode(true)));
  await assert.rejects(sync({ frame: old.frame, action: tap }), { status: 409 });
  const changed = await sync();
  await page.locator('button').evaluate(n => { n.innerText = '拒绝操作'; });
  await assert.rejects(sync({ frame: changed.frame, action: tap }), { status: 409 });
  assert.equal(await page.evaluate(() => window.hits), 0);
  const latest = await sync(), concurrent = await sync();
  await sync({ frame: latest.frame, action: tap });
  await assert.rejects(sync({ frame: latest.frame, action: tap }), { status: 409 });
  await assert.rejects(sync({ frame: concurrent.frame, action: tap }), { status: 409 });
  assert.equal(await page.evaluate(() => window.hits), 1);
  let valid = true;
  const screenshot = page.screenshot.bind(page);
  page.screenshot = async opts => { const image = await screenshot(opts); valid = false; return image; };
  await assert.rejects(sync({}, { authorized: () => valid }), { status: 403 });
});

test('弹窗内滚动和填字不会改写下方草稿，敏感输入和失焦拒绝处理', { skip: !chrome }, async t => {
  const { page, sync } = await fixture(t);
  await page.setContent(`<textarea>保留</textarea><dialog style="height:140px;width:300px;overflow:auto">
    <input autofocus><div style="height:600px">说明</div><input type="password"></dialog>
    <script>document.querySelector('dialog').showModal()</script>`);
  const text = { kind: 'text', text: '确认内容' };
  const field = await sync();
  assert.equal(field.typing, true);
  await sync({ frame: field.frame, action: text });
  assert.equal(await page.locator('input').first().inputValue(), text.text);
  const before = await sync();
  await page.locator('input').last().focus();
  await assert.rejects(sync({ frame: before.frame, action: text }), { status: 409 });
  const password = await sync();
  assert.equal(password.typing, false);
  await assert.rejects(sync({ frame: password.frame, action: text }), { status: 409 });
  assert.equal(await page.locator('input').last().inputValue(), '');
  const top = await page.locator('dialog').evaluate(n => n.scrollTop);
  await sync({ frame: (await sync()).frame, action: { ...tap, kind: 'scroll', dy: -120 } });
  assert.ok(await page.locator('dialog').evaluate(n => n.scrollTop) < top);
  assert.equal(await page.locator('textarea').inputValue(), '保留');
});
