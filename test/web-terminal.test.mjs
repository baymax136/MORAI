import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { chromium } from 'playwright-core';
import { createTerminalSessionManager } from '../lib/web-terminal.mjs';

async function until(condition) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await delay(50);
  }
  assert.fail('等待终端响应超时');
}

test('真实终端接收中文、调整尺寸和 Ctrl+C 后继续使用同一个 shell', async t => {
  const manager = createTerminalSessionManager();
  t.after(() => manager.closeAll());
  const messages = [];
  const ws = Object.assign(new EventEmitter(), {
    readyState: 1, OPEN: 1, send: data => messages.push(JSON.parse(data))
  });
  const send = message => ws.emit('message', JSON.stringify(message));
  const input = data => send({ type: 'input', data: data + '\r' });
  const output = () => stripVTControlCharacters(messages.filter(m => m.type === 'output').map(m => m.data).join(''));
  const windows = process.platform === 'win32';
  manager.attach(ws, { cwd: tmpdir(), cols: 101, rows: 29 });
  await until(() => messages.length);
  assert.equal(messages[0].pty, true);
  input(windows ? '$m="中文"; "$m-$([Console]::WindowWidth)x$([Console]::WindowHeight)"' :
    'm="中文"; printf "%s-" "$m"; stty size');
  await until(() => output().includes(windows ? '中文-101x29' : '中文-29 101'));
  send({ type: 'resize', cols: 87, rows: 25 });
  input(windows ? 'Write-Output ("RE"+"ADY"); Start-Sleep 30' : 'echo RE"ADY"; sleep 30');
  await until(() => output().includes('READY'));
  send({ type: 'interrupt' });
  await delay(300);
  input(windows ? '"$m-$([Console]::WindowWidth)x$([Console]::WindowHeight)"' : 'printf "%s-" "$m"; stty size');
  await until(() => output().includes(windows ? '中文-87x25' : '中文-25 87'));
  input('exit 7');
  await until(() => messages.some(m => m.type === 'exit'));
  assert.equal(messages.at(-1).code, 7);
  assert.equal(messages.filter(m => m.type === 'ready').length, 1);
  assert.deepEqual(messages.filter(m => m.type === 'error'), []);
});

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'].find(existsSync);

test('终端解析跨帧的全屏重绘，手机切换抽屉、快捷键编辑和返回不重连', { skip: !chrome }, async t => {
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const vendor = {
    '/vendor/marked.js': import.meta.resolve('marked'), '/vendor/dompurify.js': import.meta.resolve('dompurify')
  };
  const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const html = index.match(/<meta name="viewport".*?>/)[0] + '<meta charset="utf-8">' +
    index.match(/<link rel="stylesheet" href="\/(?:xterm|app)\.css.*?>/g).join('') +
    index.match(/<dialog id="sheet"[\s\S]*?<\/dialog>/)[0];
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: html });
    const file = new URL(vendor[path] || '../public' + path, import.meta.url);
    if (!existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript', body: readFileSync(file) });
  });
  const connections = [], sent = [];
  await page.routeWebSocket('**/api/terminal/ws*', ws => {
    connections.push(ws);
    ws.onMessage(data => sent.push(JSON.parse(data)));
    ws.send(JSON.stringify({ type: 'ready', pty: true, shell: 'Shell', cwd: '/test' }));
  });
  await page.goto('http://127.0.0.1/');
  await page.evaluate(async () => {
    const { openWebTerminalSheet } = await import('/web-terminal.js');
    const sheet = document.getElementById('sheet');
    window.openTerminal = () => openWebTerminalSheet({
      showSheet() {
        sheet.showModal();
        const content = document.getElementById('sheet-content');
        content.replaceChildren();
        return content;
      },
      onDismiss: fn => sheet.addEventListener('close', fn, { once: true })
    });
    window.openTerminal();
  });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const screen = page.locator('.xterm-rows');
  const dialog = page.locator('#sheet');
  await until(() => sent.some(m => m.type === 'resize'));
  const initial = new URL(connections[0].url()).searchParams;
  assert.equal(initial.get('pty'), '1');
  const output = data => connections[0].send(JSON.stringify({ type: 'output', data }));
  output('\x1b[?1049h\x1b[?25l\x1b[2J\x1b[HLoading\x1b[?20');
  output('26h\x1b[1;1H\x1b[2K\x1b]8;;\x07欢迎 Kimi\x1b[?2026l');
  await screen.getByText('欢迎 Kimi').first().waitFor();
  assert.equal((await screen.textContent()).trim(), '欢迎 Kimi');
  await click('全屏');
  await until(() => sent.some(m => m.type === 'resize' && m.rows > Number(initial.get('rows'))));
  assert.deepEqual(await dialog.boundingBox(), { x: 0, y: 0, width: 390, height: 844 });
  await page.setViewportSize({ width: 390, height: 416 });
  await until(() => sent.at(-1).rows < Number(initial.get('rows')));
  const input = page.locator('.web-terminal-input-row input');
  const box = await input.boundingBox();
  assert.ok(box.y + box.height <= 416);
  assert.ok((await screen.boundingBox()).height > 100);
  await page.setViewportSize({ width: 844, height: 390 });
  await until(() => sent.some(m => m.type === 'resize' && m.cols > Number(initial.get('cols'))));
  assert.deepEqual(await dialog.boundingBox(), { x: 0, y: 0, width: 844, height: 390 });
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('Escape');
  await until(() => sent.some(m => m.data === '\x1b'));
  await click('Ctrl+C');
  await until(() => sent.some(m => m.type === 'interrupt'));
  await click('↓');
  await until(() => sent.some(m => m.data === '\x1b[B'));
  await click('快捷键');
  await click('+ 添加');
  const inputs = page.locator('.terminal-shortcut-row').last().locator('input');
  await inputs.first().fill('echo 你好');
  await inputs.last().press('Alt+Q');
  await click('保存');
  await page.keyboard.press('Alt+Q');
  await until(() => sent.some(m => m.data === 'echo 你好\r'));
  await click('echo 你好');
  await until(() => sent.filter(m => m.data === 'echo 你好\r').length === 2);
  await dialog.dispatchEvent('cancel', { cancelable: true });
  assert.ok((await dialog.boundingBox()).height < 390);
  assert.equal(connections.length, 1);
  await input.fill('草稿');
  await click('新终端');
  assert.equal(await input.inputValue(), '');
  await click('终端 1');
  assert.equal(await input.inputValue(), '草稿');
  assert.match(await screen.first().textContent(), /欢迎 Kimi/);
  await click('全屏');
  await page.evaluate(() => document.getElementById('sheet').close());
  await page.locator('.web-terminal-toolbar').waitFor({ state: 'detached' });
  await page.evaluate(() => window.openTerminal());
  await page.getByRole('button', { name: '抽屉' }).waitFor();
  await page.getByRole('button', { name: 'echo 你好' }).waitFor();
  assert.deepEqual(errors, []);
});
