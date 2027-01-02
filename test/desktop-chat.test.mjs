import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { createDesktopDialogs } from '../lib/desktop-dialog.mjs';
import { createDesktopChatProvider } from '../lib/providers/desktop-chat/index.mjs';
import { desktopChatPage, desktopChatInstall } from '../lib/providers/desktop-chat/platform.mjs';

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

test('桌面客户端限定安装目录和对话窗口，排除启动器、后台页和外部站点', t => {
  assert.ok(desktopChatPage('doubao', 'chrome://doubao-chat/chat'));
  assert.ok(desktopChatPage('doubao', 'https://www.doubao.com/chat/111'));
  assert.ok(!desktopChatPage('doubao', 'https://doubao.com.example.org/chat'));
  assert.ok(!desktopChatPage('doubao', 'chrome://doubao-launcher/chat'));
  assert.ok(!desktopChatPage('doubao', 'chrome://doubao-background/'));
  assert.ok(!desktopChatPage('workbuddy', 'file:///C:/WorkBuddy/download/index.html'));
  assert.ok(desktopChatPage('workbuddy', 'file:///C:/WorkBuddy/resources/app.asar/renderer/index.html'));
  const home = mkdtempSync(join(tmpdir(), 'morai-desktop-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'WorkBuddy');
  const dir = join(root, 'versions', '5.13.1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'activation.record'), '5.13.1\r\n');
  writeFileSync(join(dir, 'WorkBuddy-app.exe'), '');
  const app = desktopChatInstall('workbuddy', { platform: 'win32', env: { ProgramFiles: home, LOCALAPPDATA: home } });
  assert.equal(app.desktopDir, dir);
});

test('离线客户端保留可选入口，缺少连接时不接收消息', async () => {
  const client = createDesktopChatProvider('doubao', { install: () => undefined });
  const { desktopThreadId } = await client.listThreads();
  assert.equal((await client.readHistoryPage(desktopThreadId)).cdpUnavailable, true);
  await assert.rejects(client.send(desktopThreadId, { text: '测试' }), /尚未连接/);
  await client.close();
});

for (const id of ['doubao', 'workbuddy']) {
  test(id + ' 切换会话，读取回复，保护草稿并只向已确认的会话发送一次（本地页面）', { skip: !chrome }, async t => {
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const wb = id === 'workbuddy';
    const fixture = '<aside class="conversation-sidebar" data-testid="chat_list_wrapper">' +
      ['a', 'b'].map((key, i) => '<div data-conversation-id="' + key + '" class="conversation-item ' + (i ? '' : 'selected') +
        '"><div class="conversation-agent-card">会话' + key + '</div></div>').join('') +
      '</aside><main class="cr-message-list">' +
      '<div class="cr-user-content" data-message-id="1" data-message-role="user">请求内容</div>' +
      '<div class="cr-agent__content" data-message-id="2"><div class="cr-markdown">回复内容</div></div></main>' +
      '<div class="cr-input-container" data-testid="chat_input_input"><div role="textbox" contenteditable="true"></div></div>' +
      '<button class="cr-send-button" data-testid="chat_input_send_button">发送</button>' +
      '<script>window.sent=[]; const input=document.querySelector("[role=textbox]");' +
      'for(const row of document.querySelectorAll(".conversation-item"))row.onclick=()=>{' +
      'document.querySelector(".selected").classList.remove("selected");row.classList.add("selected")};' +
      'document.querySelector("button").onclick=()=>{sent.push(input.innerText); input.textContent=""}</script>';
    if (wb) {
      const root = mkdtempSync(join(tmpdir(), 'morai-wb-'));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const renderer = join(root, 'resources', 'app.asar', 'renderer');
      mkdirSync(renderer, { recursive: true });
      writeFileSync(join(renderer, 'index.html'), '<meta charset="utf-8">' + fixture);
      await page.goto(pathToFileURL(join(renderer, 'index.html')).href);
    } else {
      await page.route('**/*', route => route.fulfill({ body: fixture, contentType: 'text/html; charset=utf-8' }));
      await page.goto('https://www.doubao.com/chat/');
    }
    const core = { pages: async () => [page], close: async () => {},
      remoteFrame: async (_, thread, opts, resolve) => (await resolve(thread)).threadId };
    const client = createDesktopChatProvider(id, { core });
    const { threads, desktopThreadId } = await client.listThreads();
    assert.equal(threads.length, 2);
    assert.equal(threads[0].id, desktopThreadId);
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend',
      '<button data-testid="stop_button" class="cr-send-button--stop">停止</button>'));
    assert.equal((await client.listThreads({ overview: true })).threads[0].running, true);
    await page.evaluate(() => {
      document.querySelector('[data-testid=stop_button]').remove();
      document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true">等待确认</div>');
    });
    const pending = await client.listThreads({ overview: true });
    assert.equal(pending.threads[0].pending, 'attention');
    assert.equal(pending.threads[1].pending, undefined);
    await page.evaluate(() => document.querySelector('[role=dialog]').remove());
    const finished = await client.listThreads({ overview: true });
    assert.equal(finished.threads[0].pending, undefined);
    assert.ok(finished.threads[0].resultAt > 0);
    const thread = threads[1].id;
    const before = await client.readHistoryPage(thread);
    assert.equal(before.activation, 'available');
    assert.deepEqual(before.items, []);
    await assert.rejects(client.send(thread, { text: '错误' }), /会话已切换/);
    await client.activate(thread);
    const after = await client.readHistoryPage(thread);
    assert.equal(after.connection, 'live');
    assert.deepEqual(after.items.map(item => item.kind), ['userMessage', 'agentMessage']);
    assert.equal(after.items[1].text, '回复内容');
    assert.equal(await client.remoteDesktop.remoteFrame('local', thread, {}), thread);
    assert.equal((await client.remoteDesktop.dialogTarget(thread)).page, page);
    assert.equal(await client.remoteDesktop.dialogTarget(threads[0].id), undefined);
    await page.evaluate(() => {
      const modal = document.createElement('dialog');
      modal.innerHTML = '<button onclick="this.parentElement.close()">确认</button>';
      document.body.append(modal);
      modal.showModal();
    });
    const exchange = createDesktopDialogs();
    const sync = input => exchange({ input, owner: id, authorized: () => true,
      resolve: () => client.remoteDesktop.dialogTarget(thread) });
    const { frame } = await sync({});
    await assert.rejects(client.send(thread, { text: '不能穿透遮罩' }), /弹窗/);
    await sync({ frame, action: { kind: 'tap', x: .5, y: .5 } });
    assert.deepEqual(await sync({}), { open: false });
    assert.deepEqual(await page.evaluate(() => window.sent), []);
    await page.locator('[role=textbox]').fill('已有草稿');
    await assert.rejects(client.send(thread, { text: '新内容' }), /草稿/);
    assert.equal(await page.locator('[role=textbox]').innerText(), '已有草稿');
    await page.locator('[role=textbox]').fill('');
    await client.send(thread, { text: '新内容' });
    await assert.rejects(client.send(thread, { text: '图片', attachments: ['x'] }), /纯文本/);
    assert.deepEqual(await page.evaluate(() => window.sent), ['新内容']);
    await client.close();
  });
}
