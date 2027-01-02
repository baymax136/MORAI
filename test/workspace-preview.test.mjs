import { crc32 } from 'node:zlib';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { zipSync, strToU8 } from 'fflate';
import XLSX from '@e965/xlsx';
import { createRelayServer } from '../relay-server/server.mjs';
import { readWorkspaceFilePreview } from '../lib/workspace-files.mjs';

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

test('Codex 文件引用和复制后的链接都打开工作区文件，代码示例保持原样', { skip: !chrome }, async t => {
  const relay = createRelayServer({ accessToken: 'citations', staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  await page.goto('http://127.0.0.1:' + port + '/download.html');
  const result = await page.evaluate(async () => {
    const { renderMarkdown, renderMessageMarkup, transcriptSearchContent } = await import('/message.js');
    const { downloadWorkspaceLink } = await import('/workspace-files.js');
    const cwd = 'D:/file/git/huivos';
    const path = cwd + '/output/pdf/AI销售增长-自带ERP对账-20261224.pdf';
    const raw = ':codex-file-citation{path="' + path + '" purpose="output"}';
    const copied = raw.replace(path, '[' + path + '](https://morai.huivos.com/?relayHost=demo\\&thread=test#)');
    const box = document.createElement('div');
    const opened = [];
    for (const text of [raw, copied]) {
      await renderMarkdown(box, text, { cwd });
      const link = box.querySelector('a');
      if (link?.getAttribute('href') !== '#' || link.target) throw Error('引用不应跳转到中继网页');
      await downloadWorkspaceLink({ target: link, button: 0, preventDefault() {} }, {
        cwd, current: () => true, openFile: relative => opened.push([box.textContent.trim(), relative])
      });
    }
    await renderMessageMarkup(box, '<p>查看 ' + raw.replace(path, '<a href="#">' + path + '</a>') +
      ' 或 :codex-file-citation{purpose="output" path="./页面/报告 1.html"}</p>');
    const markup = [box.textContent, ...Array.from(box.querySelectorAll('a'), a => a.dataset.moraiWorkspaceLink)];
    const search = transcriptSearchContent({ kind: 'agentMessage', text: copied }, copied).textContent.trim();
    const special = './output/2026 _版本_ (一) & 二.html';
    await renderMarkdown(box, '报告 ' + raw.replace(path, special) + ' · ' + copied);
    const targets = Array.from(box.querySelectorAll('a'), a => a.dataset.moraiWorkspaceLink);
    await renderMarkdown(box, '`' + raw + '`\n\n```\n' + raw + '\n```' +
      '\n\n' + raw.replace(path, '../private.txt') + '\n\n' + raw.replace(path, 'https://example.org/file.pdf'), { cwd });
    return { opened, markup, search, targets, links: box.querySelectorAll('a').length,
      code: Array.from(box.querySelectorAll('code'), node => node.textContent === raw) };
  });
  const name = 'AI销售增长-自带ERP对账-20261224.pdf';
  const relative = 'output/pdf/' + name;
  assert.deepEqual(result.opened, [[name, relative], [name, relative]]);
  assert.deepEqual(result.markup, ['查看 ' + name + ' 或 报告 1.html', 'D:/file/git/huivos/' + relative, './页面/报告 1.html']);
  assert.equal(result.search, name);
  assert.deepEqual(result.targets, ['./output/2026 _版本_ (一) & 二.html', 'D:/file/git/huivos/' + relative]);
  assert.equal(result.links, 0);
  assert.deepEqual(result.code, [true, true]);
});

test('官网消息里的备份文件提示授权，取消不读取，确认后直接预览，撤销后再询问', { skip: !chrome }, async t => {
  const relay = createRelayServer({ accessToken: 'confirm', staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 360, height: 740 } });
  page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:' + port + '/download.html');
  await page.addStyleTag({ url: '/app.css' });
  await page.evaluate(async () => {
    const { renderMarkdown } = await import('/message.js');
    const { downloadWorkspaceLink, openWorkspaceFilesSheet, setDownloadMachine } = await import('/workspace-files.js');
    setDownloadMachine(() => 'one', null, () => '测试电脑');
    const box = document.createElement('article');
    const cwd = 'D:\\file\\project';
    document.body.replaceChildren(box);
    await renderMarkdown(box, '[文件](D:/backup/20261231/登录%20测试.txt) [其他](/Users/me/report.html) [网站](/api/example)', { cwd });
    window.changes = [];
    window.reads = 0;
    window.active = true;
    let entries = [];
    const api = async (url, body) => {
      if (url === '/api/file-access') {
        if (body) {
          window.changes.push(body);
          entries = body.action === 'revoke' ? [] : [{ id: 'saved', scope: body.scope, path: 'D:/backup/20261231/登录 测试.txt' }];
        }
        return { entries };
      }
      const request = new URL(url, location.href);
      const path = request.searchParams.get('path');
      if (request.pathname !== '/api/threads/test/file' || !request.searchParams.has('preview')) throw Error('不应请求目录');
      if (!entries.length) throw Object.assign(Error('未授权'), { code: 'FILE_ACCESS_REQUIRED',
        permission: { id: 'request', path, folder: path.slice(0, path.lastIndexOf('/')) } });
      window.reads++;
      return { name: '登录 测试.txt', kind: 'text', external: true, text: '已打开报告', size: 100 };
    };
    const current = () => window.active;
    box.onclick = event => downloadWorkspaceLink(event, {
      base: '/api/threads/test', cwd, api, current,
      openFile: initialPath => openWorkspaceFilesSheet({ api, current, agentBase: () => '/api', threadId: 'test', initialPath,
        showSheet() {
          const dialog = document.createElement('dialog');
          document.body.append(dialog);
          dialog.showModal();
          return dialog;
        } })
    });
    const web = box.querySelector('a[href="/api/example"]');
    window.intercepted = false;
    await box.onclick({ target: web, button: 0, preventDefault() { window.intercepted = true; } });
  });
  const link = page.getByRole('link', { name: '文件', exact: true });
  const allow = page.getByRole('button', { name: '授权并打开' });
  const close = () => page.evaluate(() => document.querySelector('dialog[open]').remove());
  await link.click();
  await page.locator('.workspace-access').getByText('D:/backup/20261231/登录 测试.txt', { exact: true }).waitFor();
  assert.equal(await page.locator('.workspace-access input').isChecked(), false);
  assert.equal(await page.getByRole('button', { name: /下载文件|批量下载|所在文件夹/ }).count(), 0);
  assert.equal(await page.locator('.workspace-access').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await close();
  assert.deepEqual(await page.evaluate(() => [window.intercepted, window.changes, window.reads]), [false, [], 0]);
  await link.click();
  await allow.click();
  await page.getByText('已打开报告').waitFor();
  await close();
  await link.click();
  await page.getByText('已打开报告').waitFor();
  assert.deepEqual(await page.evaluate(() => [window.changes, window.reads]), [[{ action: 'grant', id: 'request', scope: 'file' }], 2]);
  await page.getByRole('button', { name: '返回列表' }).click();
  await page.getByRole('button', { name: '文件授权' }).click();
  await page.getByRole('button', { name: '撤销授权' }).click();
  await page.getByText('打开工作区外的文件链接时，可以在预览页授权。').waitFor();
  await close();
  await link.click();
  await page.locator('dialog[open] .workspace-access input').check();
  await allow.click();
  await page.getByText('已打开报告').waitFor();
  await page.getByRole('button', { name: '返回列表' }).click();
  await page.getByRole('button', { name: '文件授权' }).click();
  await page.getByRole('button', { name: '撤销授权' }).click();
  await close();
  await page.getByRole('link', { name: '其他' }).click();
  await page.locator('dialog[open] .workspace-access').getByText('/Users/me/report.html').waitFor();
  await page.evaluate(() => { window.active = false; });
  await allow.click();
  assert.deepEqual(await page.evaluate(() => [window.changes.map(b => b.scope || b.action), window.reads]),
    [['file', 'revoke', 'folder', 'revoke'], 3]);
});

test('手机点击 AI 临时文件链接直接预览，临时 HTML 不索取同目录资源或提供目录操作', { skip: !chrome }, async t => {
  const relay = createRelayServer({ accessToken: 'temp', staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 360, height: 740 } });
  page.setDefaultTimeout(4800);
  const requests = [];
  const path = 'D:/Temp/报告 1.html';
  await page.route('**/api/threads/**', route => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({ json: { kind: 'text', relPath: '报告 1.html', temporary: true, projectHtml: true, size: 123,
      text: '<img src="other.png"><button onclick="this.textContent=123">点击</button>' } });
  });
  await page.goto('http://127.0.0.1:' + port + '/download.html');
  await page.addStyleTag({ url: '/app.css' });
  await page.evaluate(async () => {
    const { renderMarkdown } = await import('/message.js');
    const { downloadWorkspaceLink, openWorkspaceFilesSheet } = await import('/workspace-files.js');
    const box = document.createElement('article');
    const cwd = 'D:\\file\\example';
    document.body.replaceChildren(box);
    await renderMarkdown(box, '[下载报告](file:///D:/Temp/报告%201.html) [图片](/tmp/screen.png)', { cwd });
    const api = url => fetch(url).then(response => response.json());
    box.onclick = event => downloadWorkspaceLink(event, {
      base: '/api/threads/test', cwd, api, current: () => true,
      openFile: initialPath => openWorkspaceFilesSheet({ api, agentBase: () => '/api', threadId: 'test', initialPath,
        showSheet() {
          const dialog = document.createElement('dialog');
          document.body.append(dialog);
          dialog.showModal();
          return dialog;
        } })
    });
  });
  await page.getByRole('link', { name: '下载报告' }).click();
  await page.getByText(/临时文件预览/).waitFor();
  const frame = page.frameLocator('iframe');
  await frame.getByText('点击').click();
  await frame.getByText('123').waitFor();
  assert.equal(await page.getByRole('button', { name: /所在文件夹|分享链接|运行网页/ }).count(), 0);
  assert.deepEqual(requests.map(url => [url.pathname, url.searchParams.get('path')]), [['/api/threads/test/file', path]]);
});

test('Codex visualize 标记显示文件名，跨工作区的 HTML 点击后在隔离页面中交互', { skip: !chrome }, async t => {
  const relay = createRelayServer({ accessToken: 'visual', staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 390, height: 800 } });
  page.setDefaultTimeout(5000);
  const id = '01a271eb-9e8d-7210-aa76-b3923fe13e57';
  const path = '/Users/baymax/.codex/visualizations/2026/12/14/' + id + '/feature-picks.html';
  const fragment = '<button class="btn" disabled>重点展示</button><img src="./private.png"><script>' +
    'const button = document.querySelector("button"); button.disabled = false;' +
    'button.onclick = async function () { await window.openai.setWidgetState({selected:true});' +
    'if (window.openai.widgetState.selected) this.textContent = "已选择"; }</script>';
  const requests = [];
  await page.route('**/api/threads/**', route => {
    requests.push(route.request().url());
    return route.fulfill({ json: { kind: 'text', relPath: 'feature-picks.html', projectHtml: true,
      visualization: true, text: fragment, size: Buffer.byteLength(fragment) } });
  });
  await page.goto('http://127.0.0.1:' + port + '/download.html');
  await page.addStyleTag({ url: '/app.css' });
  const result = await page.evaluate(async ({ id, path }) => {
    const { renderMarkdown, renderMessageMarkup, transcriptSearchContent } = await import('/message.js');
    const { downloadWorkspaceLink, openWorkspaceFilesSheet } = await import('/workspace-files.js');
    const box = document.createElement('article');
    document.body.replaceChildren(box);
    const marker = data => '\ue200visualize\ue202' + JSON.stringify(data) + '\ue201';
    const raw = marker({ path });
    const local = 'D:\\项目\\选择 _版本_ (二).html';
    const cwd = '/Users/baymax/project';
    await renderMessageMarkup(box, '<p>打开 ' + raw.replace(path, '<a href="#">' + path + '</a>') + '</p>');
    const markup = box.textContent;
    await renderMarkdown(box, marker({ mode: 'wide', path: local, title: '标题' }) + ' ' + marker({ path: './work/test.html' }));
    const paths = Array.from(box.querySelectorAll('a'), a => a.dataset.moraiWorkspaceLink);
    await renderMarkdown(box, '`' + raw + '`\n\n```\n' + raw + '\n```\n\n' +
      [marker({ path: '../hidden.html' }), marker({ path: 'https://example.com/file.html' }), marker({ path: 'auth.json' }),
        marker({ path: 42 }), '\ue200visualize\ue202{bad}\ue201', raw.slice(0, -1)].join('\n'), { cwd });
    const links = box.querySelectorAll('a').length;
    const code = Array.from(box.querySelectorAll('code'), el => el.textContent === raw);
    const search = transcriptSearchContent({ kind: 'agentMessage', text: raw }, raw).textContent.trim();
    await renderMarkdown(box, '查看 ' + raw + '。', { cwd });
    const api = async url => (await fetch(url)).json();
    box.onclick = event => downloadWorkspaceLink(event, {
      base: '/api/threads/' + id, cwd, current: () => true, api,
      openDirectory() { throw Error('不应打开工作区目录'); },
      openFile: initialPath => openWorkspaceFilesSheet({
        api, agentBase: () => '/api', threadId: id, initialPath,
        showSheet() {
          const dialog = document.createElement('dialog');
          document.body.append(dialog);
          dialog.showModal();
          return dialog;
        }
      })
    });
    return { markup, paths, links, code, search, text: box.textContent.trim() };
  }, { id, path });
  assert.deepEqual(result, { markup: '打开 feature-picks.html', paths: ['D:\\项目\\选择 _版本_ (二).html', './work/test.html'],
    links: 0, code: [true, true], search: 'feature-picks.html', text: '查看 feature-picks.html。' });
  await page.getByRole('link', { name: 'feature-picks.html' }).click();
  await page.getByText(/交互预览 · 选择/).waitFor();
  const frame = page.frameLocator('iframe');
  await frame.getByRole('button', { name: '重点展示' }).click();
  await frame.getByText('已选择').waitFor();
  assert.equal(await frame.locator('body').evaluate(() => window.origin), 'null');
  assert.equal(await page.getByText('所在文件夹').count(), 0);
  assert.equal(requests.length, 1);
  const url = new URL(requests[0]);
  assert.equal(url.pathname, '/api/threads/' + id + '/file');
  assert.equal(url.searchParams.get('path'), path);
  assert.equal(url.searchParams.get('preview'), '1');
});

test('中继禁止嵌入交互预览时，HTML 自动显示包含 256 KB 后内容的隔离静态页面', { skip: !chrome }, async t => {
  const relay = createRelayServer({ accessToken: 'html-preview', staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const origin = 'http://127.0.0.1:' + port;
  assert.equal((await fetch(origin + '/workspace-runner.html')).headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal((await fetch(origin + '/')).headers.get('x-frame-options'), 'DENY');
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 390, height: 800 } });
  page.setDefaultTimeout(4500);
  await page.route('**/app.js?*', route => route.abort());
  await page.route('**/workspace-runner.html', route => route.fulfill({
    contentType: 'text/html', headers: { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' },
    body: '<!doctype html>'
  }));
  const html = '<!doctype html><style>h1 { color: rgb(4, 5, 6) }</style><!--' + 'x'.repeat(270000) +
    '--><h1 onclick="bad()">完整报告</h1><script>document.body.replaceChildren()</script>';
  const name = '测试 报告.html';
  await page.route('**/api/threads/demo/file?*', route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('path') !== name) return route.abort();
    if (query.has('preview')) return route.fulfill({ json: {
      kind: 'text', relPath: name, projectHtml: true, size: Buffer.byteLength(html), truncated: true, text: html.slice(0, 256 * 1024)
    } });
    return route.fulfill({ body: html, contentType: 'text/plain; charset=utf-8' });
  });
  await page.goto(origin + '/?html-test');
  await page.evaluate(async name => {
    const { renderMarkdown } = await import('/message.js');
    const { downloadWorkspaceLink } = await import('/workspace-files.js');
    const box = document.createElement('article');
    document.body.replaceChildren(box);
    await renderMarkdown(box, ':codex-file-citation{path="' + name + '" purpose="output"}');
    box.onclick = event => void downloadWorkspaceLink(event, {
      base: '/api/threads/demo', current: () => true, api: async path => (await fetch(path)).json()
    });
  }, name);
  await page.getByRole('link', { name }).click();
  const dialog = page.getByRole('dialog');
  const frame = dialog.frameLocator('iframe');
  await frame.getByText('完整报告').waitFor();
  assert.equal(await frame.locator('h1').evaluate(h => getComputedStyle(h).color), 'rgb(4, 5, 6)');
  assert.equal(await frame.locator('script, [onclick]').count(), 0);
  assert.equal(await dialog.locator('iframe').getAttribute('sandbox'), '');
  await dialog.getByText('源码', { exact: true }).click();
  assert.equal(await dialog.locator('code').textContent(), html.slice(0, 256 * 1024));
  await dialog.getByText('预览', { exact: true }).click();
  await frame.getByText('完整报告').waitFor();
});

test('消息文件先预览，支持 Markdown、源代码、图像、视频、中文表格和手动下载', {skip: !chrome}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-preview-'));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['产品','数量'],['茶叶',42]]), '清单');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['第二页']]), '备注');
  const xlsx = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  const archive = (path, xml) => Buffer.from(zipSync({ [path]: strToU8(xml) }));
  const pdf = '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' +
    '2 0 obj << /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] /MediaBox [0 0 200 300] >> endobj\n' +
    '3 0 obj << /Type /Page /Parent 2 0 R /Contents 5 0 R >> endobj\n' +
    '4 0 obj << /Type /Page /Parent 2 0 R >> endobj\n' +
    '5 0 obj << /Length 21 >> stream\n0 0 200 300 re f\nendstream\nendobj\ntrailer << /Root 1 0 R /Size 6 >>\n%%EOF';
  const contents = {
    'demo.html':'<!DOCTYPE html><html><head><style>h1{color:rgb(11,22,33)}</style><meta http-equiv="refresh" content="0;url=/preview-leak"></head><body><h1 onclick="bad()">静态页面测试</h1><img src="/preview-leak"><script>bad()</script><a href="/preview-leak">链接</a></body></html>',
    'vector.svg':'<svg xmlns="http://www.w3.org/2000/svg" width="80" height="50"></svg>',
    'data.xml':'<root><item>正文</item></root>',
    'pages.pdf':pdf, 'bad.pdf':'not a pdf',
    'word.docx':archive('word/document.xml','<w:p xmlns:w="word"><w:r><w:t>文档正文</w:t></w:r></w:p>'),
    'slides.pptx':archive('ppt/slides/slide1.xml','<p><t>幻灯片</t></p>'),
    'note.odt':archive('content.xml','<doc><p>开放文档</p></doc>'),
    'deck.odp':archive('content.xml','<page><p>演示文档</p></page>'),
    'list.zip':archive('清单/示例.txt','hello'),
    'note.md':'# 示例标题', 'code.ts':'let value = "<script>bad()</script>";',
    'Dockerfile': 'FROM node:22\nRUN echo "hello"', 'run.ps1': 'Write-Output "hello"',
    'config.json': '{"enabled":true}', 'big.txt': 'text\n'.repeat(5100),
    'table.csv':'姓名,内容\n张三,"甲,乙"', 'list.xlsx':xlsx,
    'pic.png':readFileSync('public/morai-icon-192.png'),
    // Two 16x16 red frames, VP8/WebM.
    'clip.webm':Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHLTbuMU6uEElTDZ1OsggEY7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmpSrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDIWVK5ryK4BAAAAAAAAP9eBAXPFiNIXbfvvDZ/BnIEAIrWcg3VuZIiBAIaFVl9WUDiDgQEj44OEHc1lAOCQsIEQuoEQmoECVbCEVbmBARJUw2fWc3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2My4xLjEwMnNzsWPAi2PFiNIXbfvvDZ/BZ8igRaOHRU5DT0RFUkSHk0xhdmM2My4xLjEwMiBsaWJ2cHgfQ7Z12eeBAKO9gQAAgPACAJ0BKhAAEAAARwiFhYiFhIgCAgJ1qgP4A/oCDU0YAP79bvP/45k3MMT/jm3/8WE8DijI//FRAKOVgQH0ALEBAAUQrAAYABhYL/QACAAA','base64')
  };
  Object.assign(contents, {
    'project.html': '<!doctype html><link rel="stylesheet" href="style.css"><button onclick="this.textContent=window.value">运行</button><img src="pic.png"><script type="module" src="./app.mjs"></script><script src="https://example.org/preview-cdn.js"></script>',
    'windows.htm': Buffer.from('\ufeff<!doctype html><!--' + '甲'.repeat(135000) +
      '--><body><script>document.body.textContent="完整的交互预览"</script></body>', 'utf16le'),
    'style.css': 'button { color: rgb(12, 34, 56) }',
    'app.mjs': 'import {msg} from "./part.mjs"; const data = await fetch("values.json").then(r=>r.json()); window.value = msg + data.n;',
    'part.mjs': 'export const msg="已完成";',
    'values.json': '{"n":42}'
  });
  for(const [name,value] of Object.entries(contents)) writeFileSync(join(dir,name),value);
  const relay=createRelayServer({ accessToken:'preview-fixture', staticDir:'', stunUrls:[], logger:{log(){}} });
  const {port}=await relay.listen({host:'127.0.0.1',port:0});
  t.after(()=>relay.close());
  const browser=await chromium.launch({ executablePath:chrome,headless:true });
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:800}, hasTouch:true, serviceWorkers:'block'});
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/api/threads/test/file?*',async route=>{
    const params=new URL(route.request().url()).searchParams;
    const name=params.get('path');
    if(params.has('preview')) {
      const info = readWorkspaceFilePreview(dir,name);
      if (name === 'demo.html') delete info.projectHtml; // Legacy host without project metadata.
      return route.fulfill({json:info});
    }
    return route.fulfill({body:Buffer.from(contents[name]),contentType:'application/octet-stream'});
  });
  await page.goto('http://127.0.0.1:'+port+'/download.html');
  await page.addStyleTag({ url: '/app.css' });
  await page.evaluate(async names=>{
    const {downloadWorkspaceLink}=await import('/workspace-files.js');
    window.__moraiRelay={active:true};
    window.saves=[];
    window.moraiFileSaver={postMessage(raw) {
      const data=JSON.parse(raw);
      window.saves.push(data);
      const result = data.action === 'finish' ? { savedId: 'local-sheet' } : {};
      queueMicrotask(()=>this.onmessage({data:JSON.stringify(result)}));
    }};
    document.body.replaceChildren();
    for(const name of names) {
      const anchor=document.createElement('a');
      anchor.href='./'+name;
      anchor.textContent=name;
      anchor.addEventListener('click',e=>void downloadWorkspaceLink(e,{
        base:'/api/threads/test',cwd:'D:/demo',current:()=>true,report:()=>{},
        api:async u=>(await fetch(u)).json()
      }));
      document.body.append(anchor);
    }
  },Object.keys(contents));
  const dialog=page.getByRole('dialog');
  const outbound = [];
  await page.route('**/preview-leak*', route => { outbound.push(route.request().url()); return route.abort(); });
  for (const name of ['demo.html', 'vector.svg', 'data.xml', 'note.md', 'table.csv', 'config.json']) {
    await page.getByRole('link', { name, exact: true }).click();
    const modes = dialog.locator('.workspace-modes');
    const preview = modes.getByRole('button', { name: '预览' });
    await preview.waitFor({ timeout: 5000 });
    assert.equal(await preview.getAttribute('aria-pressed'), 'true');
    if (name === 'demo.html') {
      const frame = dialog.frameLocator('iframe');
      await frame.getByText('静态页面测试').waitFor({timeout:3000});
      assert.equal(await frame.locator('h1').evaluate(el=>getComputedStyle(el).color), 'rgb(11, 22, 33)');
      assert.equal(await frame.locator('script, [onclick], [href], meta[http-equiv="refresh"]').count(), 0);
      assert.equal(await dialog.locator('iframe').getAttribute('sandbox'), '');
    }
    if (name === 'vector.svg') await page.waitForFunction(()=>document.querySelector('dialog img')?.naturalWidth===80);
    if (name === 'data.xml') await dialog.locator('summary').first().waitFor();
    await modes.getByRole('button', { name: '源码' }).click();
    const code = dialog.locator('.workspace-preview-content:not([hidden]) > .code-block code');
    await code.waitFor({timeout:3000});
    assert.equal((await code.locator('.code-line').allTextContents()).join('\n'), contents[name]);
    await preview.click();
    assert.equal(await preview.getAttribute('aria-pressed'), 'true');
    assert.equal(await dialog.locator('.workspace-modes ~ .workspace-preview-content').last().isVisible(), false);
    await dialog.getByText('关闭').click();
  }
  assert.deepEqual(outbound, []);
  await page.route('https://example.org/preview-cdn.js', route => route.fulfill({
    body: 'document.body.dataset.cdn="yes"', contentType: 'text/javascript'
  }));
  await page.getByRole('link',{name:'project.html'}).click();
  const app = dialog.frameLocator('iframe');
  await app.locator('body[data-cdn=yes]').waitFor();
  const button = app.getByRole('button');
  assert.equal(await button.evaluate(el=>getComputedStyle(el).color), 'rgb(12, 34, 56)');
  assert.equal(await button.evaluate(()=>{try { return !!parent.document; } catch { return false; }}), false);
  assert.equal(await app.locator('img').evaluate(el=>el.naturalWidth), 192);
  await button.evaluate(()=> window.value || new Promise(resolve=>{
    const timer=setInterval(()=>{if(window.value){clearInterval(timer);resolve();}},50);
    setTimeout(()=>{clearInterval(timer);resolve();},2000);
  }));
  await button.click();
  assert.equal(await button.innerText(), '已完成42');
  await dialog.getByText('源码', {exact:true}).click();
  await dialog.locator('.workspace-preview-code code').waitFor();
  await dialog.getByText('关闭').click();
  await page.getByRole('link', { name: 'windows.htm' }).click();
  await dialog.frameLocator('iframe').getByText('完整的交互预览').waitFor();
  await dialog.getByText('关闭').click();
  await page.getByRole('link',{name:'pages.pdf'}).click();
  await dialog.getByText('1 / 2').waitFor({timeout:8000});
  const canvas = dialog.locator('canvas');
  assert.equal(await canvas.evaluate(c=>c.getContext('2d').getImageData(5,5,1,1).data[0]),0);
  await dialog.getByText('下一页').click();
  await dialog.getByText('2 / 2').waitFor();
  assert.equal(await canvas.evaluate(c=>c.getContext('2d').getImageData(5,5,1,1).data[0]),255);
  await dialog.getByText('放大').click();
  await page.waitForFunction(()=>document.querySelector('dialog canvas')?.style.width==='150%');
  await dialog.getByRole('button',{name:/适应宽度/}).click();
  await dialog.getByText('缩小').click();
  assert.equal(await canvas.evaluate(c=>c.style.width),'75%');
  await dialog.getByRole('button',{name:/适应宽度/}).click();
  assert.equal(await canvas.evaluate(c=>c.style.width),'100%');
  await dialog.getByText('上一页').click();
  await dialog.getByText('1 / 2').waitFor();
  assert.equal(await canvas.evaluate(c=>c.getContext('2d').getImageData(5,5,1,1).data[0]),0);
  await dialog.getByText('关闭').click();
  for(const [name,text] of [['bad.pdf','无法读取此文件的内容，请下载后查看。'],
    ['word.docx','文档正文'],['slides.pptx','幻灯片'],['note.odt','开放文档'],
    ['deck.odp','演示文档'],['list.zip','清单/示例.txt'],['note.md','示例标题'],['code.ts',contents['code.ts']],['table.csv','甲,乙'],['list.xlsx','茶叶'],['pic.png','']]) {
    await page.getByRole('link',{name}).click();
    if(text) await dialog.getByText(text,{exact:true}).first().waitFor();
    else await page.waitForFunction(()=>document.querySelector('dialog img')?.naturalWidth===192);
    if(name==='pic.png'){
      const img = dialog.locator('.preview-image-view img');
      const initial = (await img.boundingBox()).width;
      await dialog.getByText('放大').click();
      assert.ok((await img.boundingBox()).width > initial);
      await dialog.getByRole('button',{name:/适应窗口/}).click();
      assert.equal((await img.boundingBox()).width,initial);
      const view = dialog.locator('.preview-image-view');
      const rect = await view.boundingBox();
      const x=rect.x + rect.width/2, y=rect.y + rect.height/2;
      const touch = await page.context().newCDPSession(page);
      const gesture = (type,dx) => touch.send('Input.dispatchTouchEvent', {type, touchPoints:
        dx ? [{id:1,x:x-dx,y},{id:2,x:x+dx,y}] : []});
      await gesture('touchStart',30);
      await gesture('touchMove',55);
      await gesture('touchMove',95);
      await gesture('touchEnd');
      await page.waitForFunction(()=>document.querySelector('.preview-image-view img').width > 390);
      await page.mouse.move(x,y);
      await page.mouse.down();
      const before = await view.evaluate(el=>el.scrollLeft);
      await page.mouse.move(x-45,y,{steps:4});
      await page.mouse.up();
      assert.ok(await view.evaluate(el=>el.scrollLeft)>before);
      await dialog.getByRole('button',{name:/适应窗口/}).click();
      assert.equal(await view.evaluate(el=>el.scrollLeft),0);
    }
    assert.equal(await page.evaluate(()=>window.saves.length),0);
    if(name==='list.xlsx'){
      await dialog.locator('select').selectOption({label:'备注'});
      await dialog.getByText('第二页').waitFor();
      await dialog.getByText('下载文件').click();
      await dialog.getByRole('button', { name: '再次下载' }).waitFor();
      const saves=await page.evaluate(()=>window.saves.splice(0));
      assert.equal(saves[0].name,name);
      assert.equal(saves.at(-1).action, 'finish');
      assert.deepEqual(Buffer.concat(saves.filter(s=>s.action==='write').map(s=>Buffer.from(s.bytes,'base64'))),xlsx);
      await dialog.getByText('关闭').click();
      await page.getByRole('link',{name}).click();
      await dialog.getByText('茶叶', { exact: true }).waitFor();
      await dialog.getByRole('button', { name: '再次下载' }).waitFor();
      await dialog.getByRole('button', { name: '用其他应用打开' }).click();
      assert.deepEqual(await page.evaluate(()=>window.saves.splice(0)), [{ action: 'view', savedId: 'local-sheet' }]);
    }
    await dialog.getByText('关闭').click();
  }
  for (const [name, token] of [['Dockerfile', '.hljs-keyword'], ['run.ps1', '.hljs-string'], ['config.json', '.hljs-attr']]) {
    await page.getByRole('link', { name }).click();
    await dialog.locator('.workspace-preview-code ' + token).first().waitFor();
    await dialog.getByText('关闭').click();
  }
  await page.getByRole('link', { name: 'big.txt' }).click();
  assert.equal(await dialog.locator('.workspace-preview-code code').textContent(), contents['big.txt']);
  assert.equal(await dialog.locator('.code-line').count(), 0);
  await dialog.getByText('关闭').click();
  await page.getByRole('link',{name:'clip.webm'}).click();
  await page.waitForFunction(()=>document.querySelector('dialog video[controls]')?.videoWidth>0);
  await dialog.getByText('关闭').click();
  assert.deepEqual(errors,[]);
});

test('文件抽屉在电脑调宽、在手机调高，并保留高亮、原文和列表位置', { skip: !chrome }, async t => {
  const relay = createRelayServer({ accessToken: 'preview-drawer', staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch: true, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/app.js?*', route => route.abort());
  await page.goto('http://127.0.0.1:' + port + '/?preview-test');
  const source = '// 中文注释\nconst value: number = 42;\nconst html = "<script>bad()</script>";\n' +
    'const text = "' + 'x'.repeat(200) + '";\n';
  await page.evaluate(async source => {
    const { openWorkspaceFilesSheet, downloadWorkspaceLink } = await import('/workspace-files.js');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: text => { window.copied = text; } } });
    const entries = Array.from({ length: 32 }, (_, i) => ({ name: i + '.ts', relPath: 'src/' + i + '.ts', size: source.length }));
    const api = async path => path.includes('/files?') ? { entries } : { text: source, size: source.length, kind: 'text' };
    openWorkspaceFilesSheet({
      showSheet() {
        document.querySelector('#sheet').showModal();
        return document.querySelector('#sheet-content');
      },
      api, agentBase: () => '/api', threadId: 'test', defaultTab: 'browse'
    });
    const link = document.createElement('a');
    link.href = './src/31.ts';
    link.textContent = '消息附件';
    link.onclick = e => downloadWorkspaceLink(e, { base: '/api/threads/test', api, current: () => true });
    document.body.prepend(link);
  }, source);
  const row = page.locator('.workspace-file-main').last();
  await row.scrollIntoViewIfNeeded();
  const list = page.locator('.workspace-files-list');
  const scroll = await list.evaluate(el => el.scrollTop);
  assert.ok(scroll > 0);
  await row.click();
  const dialog = page.locator('dialog[open]');
  const grip = dialog.getByRole('separator');
  const code = dialog.locator('.workspace-preview-code');
  await code.locator('.hljs-keyword').first().waitFor();
  const colors = await code.evaluate(el => ['keyword', 'number', 'comment', 'string'].map(type =>
    getComputedStyle(el.querySelector('.hljs-' + type)).color));
  assert.equal(new Set(colors).size, 4);
  assert.equal(await code.locator('script').count(), 0);
  assert.equal(await code.getAttribute('data-numbered'), 'true');
  await dialog.getByRole('button', { name: '复制', exact: true }).click();
  assert.equal(await page.evaluate(() => window.copied), source);
  await dialog.getByRole('button', { name: '复制路径' }).click();
  assert.equal(await page.evaluate(() => window.copied), 'src/31.ts');
  assert.ok(await code.evaluate(el => el.scrollWidth > el.clientWidth));
  await dialog.getByRole('button', { name: '开启自动换行' }).click();
  assert.ok(await code.evaluate(el => el.scrollWidth === el.clientWidth));
  const initial = await dialog.boundingBox();
  assert.equal(initial.x + initial.width, 1280);
  assert.equal(initial.height, 800);
  const edge = await grip.boundingBox();
  await page.mouse.move(edge.x + 5, 240);
  await page.mouse.down();
  await page.mouse.move(edge.x - 95, 240, { steps: 4 });
  await page.mouse.up();
  const width = initial.width + 100;
  assert.equal((await dialog.boundingBox()).width, width);
  await dialog.getByRole('button', { name: '全屏预览' }).click();
  assert.equal((await dialog.boundingBox()).width, 1280);
  const toolbar = dialog.locator('.workspace-preview-bar');
  assert.equal(await toolbar.evaluate(el => getComputedStyle(el).position), 'absolute');
  await dialog.getByRole('button', { name: '收起操作栏' }).click();
  assert.equal(await toolbar.isVisible(), false);
  await dialog.getByRole('button', { name: '展开操作栏' }).click();
  await dialog.getByRole('button', { name: '隐藏操作栏' }).click();
  assert.equal(await toolbar.isVisible(), false);
  await page.keyboard.press('Escape');
  assert.equal(await toolbar.isVisible(), true);
  await dialog.getByRole('button', { name: '还原大小' }).click();
  assert.equal(await dialog.getByRole('button', { name: '隐藏操作栏' }).count(), 0);
  assert.equal((await dialog.boundingBox()).width, width);
  await page.keyboard.press('Escape');
  await row.waitFor();
  assert.equal(await list.evaluate(el => el.scrollTop), scroll);
  await row.click();
  assert.equal((await dialog.boundingBox()).width, width);
  await dialog.getByRole('button', { name: '返回列表' }).click();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByText('消息附件').click();
  await grip.waitFor();
  const phone = await dialog.boundingBox();
  assert.equal(phone.width, 390);
  assert.equal(phone.y + phone.height, 800);
  assert.equal(await grip.getAttribute('aria-orientation'), 'horizontal');
  const cdp = await page.context().newCDPSession(page);
  for (const [type, y] of [['touchStart', phone.y + 10], ['touchMove', phone.y + 100], ['touchEnd']]) {
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y ? [{ x: 195, y }] : [] });
  }
  assert.equal((await dialog.boundingBox()).height, phone.height - 90);
  await grip.press('ArrowUp');
  const height = phone.height - 90 + 32;
  assert.equal((await dialog.boundingBox()).height, height);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForFunction(w => document.querySelector('dialog[open]').offsetWidth === w, width);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForFunction(h => document.querySelector('dialog[open]').offsetHeight === h, height);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('手机菜单可设置分事件音效，消息中的本地路径可以打开目录', { skip: !chrome }, async t => {
  const relay = createRelayServer({ accessToken: 'menu', staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + port + '/?view=home');
  await page.evaluate(() => document.getElementById('task-sounds').click());
  assert.deepEqual(errors, []);
  assert.equal(await page.getByLabel('任务完成', { exact: true }).inputValue(), 'browser');
  const sliders = page.locator('#sheet').getByRole('slider');
  assert.deepEqual(await sliders.evaluateAll(rows => rows.map(n => n.value)), ['100', '100', '100']);
  for (const [title, percent] of [['任务完成', 0], ['需要审批或回答', 38], ['执行出错', 79]]) {
    const slider = page.getByRole('slider', { name: title + '音量' });
    await slider.fill(String(percent));
    assert.equal(await slider.getAttribute('aria-valuetext'), percent + '%');
  }
  assert.equal(await page.getByRole('button', { name: '试听', exact: true }).first().isDisabled(), true);
  await page.getByLabel('执行出错', { exact: true }).selectOption('off');
  await page.locator('#sheet input[type=file]').nth(1).setInputFiles(join(process.cwd(), 'assets', '酱酱.mp3'));
  await page.getByLabel('需要审批或回答', { exact: true }).locator('option[value=file]').waitFor({ state: 'attached' });
  const result = await page.evaluate(async () => {
    const { notificationSound } = await import('/notifications.js');
    const { renderMessageMarkup } = await import('/message.js');
    const { downloadWorkspaceLink } = await import('/workspace-files.js');
    const box = document.createElement('div');
    renderMessageMarkup(box, '<p>打开 D:\\项目\\结果，或 <code>D:/项目/其他 文件/</code></p>', { cwd: 'D:/项目' });
    const paths = [];
    for (const target of box.querySelectorAll('a')) {
      await downloadWorkspaceLink({ target, button: 0, preventDefault() {} }, { base: '/api/threads/test',
        cwd: 'D:/项目', current: () => true, api: async () => ({ directory: true }), openDirectory: path => paths.push(path) });
    }
    return { paths, sounds: ['complete', 'approval', 'error'].map(kind => notificationSound(kind).mode) };
  });
  assert.deepEqual(result, { paths: ['结果', '其他 文件'], sounds: ['browser', 'file', 'off'] });
  const approval = page.getByLabel('需要审批或回答', { exact: true });
  await approval.selectOption('bell');
  await approval.selectOption('file');
  assert.ok(await approval.locator('option').count() >= 9);
  await page.reload();
  await page.evaluate(() => document.getElementById('task-sounds').click());
  assert.deepEqual(await sliders.evaluateAll(rows => rows.map(n => n.value)), ['0', '38', '79']);
  assert.equal(await approval.inputValue(), 'file');
  assert.equal(await page.getByLabel('执行出错', { exact: true }).inputValue(), 'off');
  await page.setViewportSize({ width: 320, height: 700 });
  assert.ok(await page.locator('#sheet .task-sound').evaluateAll(rows => rows.length === 3 &&
    rows.every(n => n.scrollWidth <= n.clientWidth + 1)));
  if (process.env.MORAI_BIND_SCREEN) {
    await page.setViewportSize({ width: 390, height: 810 });
    await page.screenshot({ path: join(process.env.MORAI_BIND_SCREEN, 'volume.png') });
  }
  await page.addInitScript(() => {
    window.messages = [];
    window.moraiPetSounds = { postMessage: raw => window.messages.push(JSON.parse(raw)) };
  });
  await page.reload();
  await page.evaluate(() => document.getElementById('task-sounds').click());
  assert.deepEqual(await page.evaluate(() => window.messages.map(m => m.action)), ['init', 'settings']);
  assert.equal(await page.locator('#quick-notify-sound').count(), 0);
  assert.deepEqual(errors, []);
});

test('已下载文件按电脑、会话和路径匹配，历史记录保留各自的本地副本', { skip: !chrome }, async t => {
  const relay = createRelayServer({ accessToken: 'saved', staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(4500);
  await page.route('**/app.js?*', route => route.abort());
  await page.goto('http://127.0.0.1:' + port + '/?saved-test');
  await page.evaluate(async () => {
    const { openWorkspaceFilesSheet, setDownloadMachine, showDownloads } = await import('/workspace-files.js');
    const url = '/api/agents/codex-work/threads/demo/file?' + new URLSearchParams({ path: '一/结果 + 1.txt', download: '1' });
    const row = { name: '结果 + 1.txt', url, time: 1, status: '已完成', savedId: 'old' };
    localStorage.setItem('morai:downloads:one', JSON.stringify([
      { ...row, status: '下载失败', savedId: null }, { ...row, savedId: 'latest' }, row
    ]));
    window.views = [];
    window.moraiFileSaver = { postMessage(raw) {
      window.views.push(JSON.parse(raw));
      queueMicrotask(() => this.onmessage({ data: '{}' }));
    } };
    const showSheet = () => {
      const dialog = document.querySelector('#sheet');
      if (!dialog.open) dialog.showModal();
      const content = document.querySelector('#sheet-content');
      content.replaceChildren();
      return content;
    };
    const api = async () => {
      if (window.missing) throw new Error('找不到该文件。');
      return { kind: 'text', text: '文件内容', size: 12, mime: 'text/plain; charset=utf-8' };
    };
    setDownloadMachine(() => window.host);
    window.preview = (host = 'one', threadId = 'demo', folder = '一') => {
      window.host = host;
      openWorkspaceFilesSheet({ showSheet, api, agentBase: () => '/api/agents/codex-work', threadId,
        initialPath: folder + '/' + row.name });
    };
    window.historySheet = () => showDownloads({ showSheet, api });
    window.preview();
  });
  const button = name => page.getByRole('button', { name, exact: true });
  await page.getByText('文件内容', { exact: true }).waitFor();
  await button('再次下载').waitFor();
  await button('用其他应用打开').click();
  assert.deepEqual(await page.evaluate(() => window.views), [{ action: 'view', savedId: 'latest' }]);
  for (const args of [['two'], ['one', 'other'], ['one', 'demo', '二']]) {
    await page.evaluate(args => window.preview(...args), args);
    await button('下载文件').waitFor();
    assert.equal(await button('用其他应用打开').count(), 0);
  }
  await page.evaluate(() => { window.missing = true; window.historySheet(); });
  await button('结果 + 1.txt').last().click();
  await page.getByText('找不到该文件。').waitFor();
  await button('用其他应用打开').click();
  assert.deepEqual(await page.evaluate(() => window.views.at(-1)), { action: 'view', savedId: 'old' });
  await page.locator('.workspace-preview-dialog').getByRole('button', { name: '关闭', exact: true }).click();
  await page.evaluate(() => {
    window.missing = false;
    delete window.moraiFileSaver;
    window.fetch = async () => new Response('文件内容', { headers: { 'content-length': '12' } });
    Object.defineProperties(navigator, {
      canShare: { value: data => data.files[0].type === 'text/plain' },
      share: { value: async ({ files: [file] }) => { window.shared = [file.name, await file.text()]; } }
    });
    window.preview();
  });
  await page.getByText('文件内容', { exact: true }).waitFor();
  await button('用其他应用打开').click();
  await page.waitForFunction(() => window.shared);
  assert.deepEqual(await page.evaluate(() => window.shared), ['结果 + 1.txt', '文件内容']);
});

test('安卓下载等待首个数据块时顶部圆环静止，未知大小的传输沿底环转动', { skip: !chrome }, async t => {
  const relay = createRelayServer({ accessToken: 'files', staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 375, height: 780 }, serviceWorkers: 'block', reducedMotion: 'no-preference'
  });
  page.setDefaultTimeout(4500);
  await page.route('**/app.js?*', route => route.abort());
  await page.goto('http://127.0.0.1:' + port + '/?download-ring');
  await page.evaluate(async () => {
    const { downloadWorkspaceFile, setDownloadMachine } = await import('/workspace-files.js');
    setDownloadMachine(() => 'demo', document.getElementById('download-activity'));
    window.moraiFileSaver = { postMessage(raw) {
      if (JSON.parse(raw).action === 'open') window.choose = () => this.onmessage({ data: '{}' });
      else queueMicrotask(() => this.onmessage({ data: '{}' }));
    } };
    window.fetch = async () => new Response(new ReadableStream({ start(controller) { window.stream = controller; } }));
    window.download = downloadWorkspaceFile('/api/threads/demo/file?path=a.txt&download=1', 'a.txt');
  });
  const ring = page.locator('#download-activity');
  const arc = ring.locator('.usage-value');
  assert.equal(await ring.isVisible(), true);
  assert.equal(await arc.isHidden(), true);
  assert.equal(await ring.evaluate(button => button.getAnimations({ subtree: true }).length), 0);
  await page.evaluate(() => window.choose());
  await page.waitForFunction(() => Boolean(window.stream));
  assert.equal(await arc.isHidden(), true);
  await page.evaluate(() => window.stream.enqueue(new Uint8Array([1, 2, 3])));
  await arc.waitFor({ state: 'visible' });
  assert.equal(await arc.evaluate(circle => {
    const [animation] = circle.getAnimations();
    animation.pause();
    const center = new DOMPoint(18, 18);
    const track = center.matrixTransform(circle.parentNode.querySelector('.usage-track').getCTM());
    return [0, 0.25, 0.5, 0.75].every(fraction => {
      animation.currentTime = animation.effect.getTiming().duration * fraction;
      const point = center.matrixTransform(circle.getCTM());
      return Math.hypot(point.x - track.x, point.y - track.y) < 0.01;
    });
  }), true);
  await page.evaluate(() => { window.stream.close(); return window.download; });
  assert.equal(await ring.isHidden(), true);
});

test('对话文件归集、所在目录定位、跨目录多选和下载进度', { skip: !chrome }, async t => {
  const relay = createRelayServer({ accessToken: 'files', staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 780 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/app.js?*', route => route.abort());
  await page.goto('http://127.0.0.1:' + port + '/?batch-test');
  await page.evaluate(async () => {
    const { openWorkspaceFilesSheet, downloadWorkspaceLink, setDownloadMachine } = await import('/workspace-files.js');
    const history = [
      { name: '以前的文档.pdf', time: 2, status: '已完成', savedId: 'first' },
      { name: '以前的文档.pdf', time: 1, status: '下载失败' },
      { name: '保留.txt', time: 0, status: '已完成', savedId: 'second' }
    ];
    localStorage.setItem('morai:downloads:demo', JSON.stringify(history));
    localStorage.setItem('morai:downloads:other', '[]');
    window.forgotten = [];
    window.moraiDownloadHistory = { postMessage(data) { window.forgotten.push(JSON.parse(data)); } };
    setDownloadMachine(() => 'demo', document.getElementById('download-activity'));
    const entry = path => ({ relPath: path, name: path.split('/').at(-1), size: 6, exists: true });
    const api = async path => {
      if (path.includes('preview=1')) {
        await new Promise(resolve => { window.readyPreview = resolve; });
        return { kind: 'text', size: 6, text: 'abc123' };
      }
      if (path.includes('/artifacts')) return { files: [entry('二/文件.txt')] };
      window.folder = new URL(path, location.href).searchParams.get('path');
      return { entries: [entry('一/文件.txt')] };
    };
    window.fetch = async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('abc'));
        const end = () => { controller.enqueue(new TextEncoder().encode('123')); controller.close(); };
        if (window.pending) end();
        else window.pending = end;
      }
    }), { headers: { 'Content-Length': '6' } });
    const openFile = initialPath => openWorkspaceFilesSheet({
      showSheet() {
        const sheet = document.querySelector('#sheet');
        const content = document.querySelector('#sheet-content');
        content.replaceChildren();
        if (!sheet.open) sheet.showModal();
        return content;
      },
      api, agentBase: () => '/api', threadId: 'test', initialPath
    });
    const link = document.createElement('a');
    link.href = './一/文件.txt';
    link.textContent = '打开附件';
    link.onclick = e => downloadWorkspaceLink(e, { base: '/api/threads/test', api, current: () => true, openFile });
    document.body.prepend(link);
  });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.getByText('打开附件').click();
  await page.getByRole('progressbar', { name: '加载预览' }).waitFor();
  await page.evaluate(() => window.readyPreview());
  await page.locator('.workspace-preview-code').waitFor();
  await click('全屏预览');
  assert.equal((await page.locator('#sheet').boundingBox()).height, 780);
  await click('隐藏操作栏');
  await click('显示操作栏');
  await click('还原大小');
  await click('所在文件夹');
  await page.locator('.is-located').waitFor();
  assert.equal(await page.evaluate(() => window.folder), '一');
  await click('对话文件');
  await page.getByText('一/文件.txt', { exact: true }).waitFor();
  await click('批量下载');
  await click('全选本页');
  await click('产出与改动文件');
  await page.getByRole('checkbox', { name: '选择 二/文件.txt' }).check();
  await click('下载 ZIP（2）');
  await page.getByText(/1\/2.*25%/).waitFor();
  assert.equal(await page.locator('#download-activity .usage-value').getAttribute('stroke-dasharray'), '25 100');
  await page.evaluate(async () => {
    const { showDownloads } = await import('/workspace-files.js');
    showDownloads({ showSheet: () => {
      const root = document.querySelector('#sheet-content');
      root.replaceChildren();
      return root;
    } });
  });
  await page.getByText(/下载中/).waitFor({ timeout: 3000 });
  const records = () => page.evaluate(() => JSON.parse(localStorage.getItem('morai:downloads:demo')));
  const clear = page.getByRole('button', { name: '清空记录' });
  assert.equal(await page.locator('.download-history-delete').count(), 3);
  page.once('dialog', dialog => dialog.dismiss());
  await clear.click();
  assert.equal((await records()).length, 4);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name:'删除记录 · 以前的文档.pdf' }).first().click();
  assert.deepEqual((await records()).map(row => row.status), ['下载中', '下载失败', '已完成']);
  page.once('dialog', dialog => dialog.accept());
  await clear.click();
  assert.deepEqual((await records()).map(row => row.status), ['下载中']);
  assert.deepEqual(await page.evaluate(() => window.forgotten), [['first'], ['second']]);
  assert.equal(await clear.isDisabled(), true);
  assert.equal(await page.locator('#download-activity .usage-value').getAttribute('stroke-dasharray'), '25 100');
  const [download] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => window.pending())]);
  assert.equal(download.suggestedFilename(), '工作区文件.zip');
  await page.getByText(/已完成/).waitFor({ timeout: 3000 });
  assert.equal(await page.locator('#download-activity').isHidden(), true);
  assert.deepEqual((await records()).map(row => row.name), ['工作区文件.zip']);
  page.once('dialog', dialog => dialog.accept());
  await clear.click();
  await page.getByText('尚无下载记录。').waitFor();
  assert.equal(await records(), null);
  assert.equal(await page.evaluate(() => localStorage.getItem('morai:downloads:other')), '[]');
  const zip = readFileSync(await download.path());
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.equal(zip.readUInt16LE(zip.length - 12), 2);
  let entry = zip.readUInt32LE(zip.length - 6);
  for (const path of ['一/文件.txt', '二/文件.txt']) {
    assert.equal(zip.readUInt32LE(entry), 0x02014b50);
    const length = zip.readUInt16LE(entry + 28);
    assert.equal(zip.toString('utf8', entry + 46, entry + 46 + length), path);
    const local = zip.readUInt32LE(entry + 42);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + length;
    const data = zip.subarray(start, start + zip.readUInt32LE(entry + 24));
    assert.equal(data.toString(), 'abc123');
    assert.equal(zip.readUInt32LE(entry + 16), crc32(data));
    entry += 46 + length;
  }
  assert.deepEqual(errors, []);
});
