import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import XLSX from '@e965/xlsx';
import { createRelayServer } from '../relay-server/server.mjs';
import { readWorkspaceFilePreview } from '../lib/workspace-files.mjs';

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

test('消息文件先预览，支持 Markdown、源代码、图像、视频、中文表格和手动下载', {skip: !chrome}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-preview-'));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['产品','数量'],['茶叶',42]]), '清单');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['第二页']]), '备注');
  const xlsx = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  const contents = {
    'note.md':'# 示例标题', 'code.ts':'let value = "<script>bad()</script>";',
    'Dockerfile': 'FROM node:22\nRUN echo "hello"', 'run.ps1': 'Write-Output "hello"',
    'config.json': '{"enabled":true}', 'big.txt': 'text\n'.repeat(5100),
    'table.csv':'姓名,内容\n张三,"甲,乙"', 'list.xlsx':xlsx,
    'pic.png':readFileSync('public/morai-icon-192.png'),
    // Two 16x16 red frames, VP8/WebM.
    'clip.webm':Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHLTbuMU6uEElTDZ1OsggEY7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmpSrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDIWVK5ryK4BAAAAAAAAP9eBAXPFiNIXbfvvDZ/BnIEAIrWcg3VuZIiBAIaFVl9WUDiDgQEj44OEHc1lAOCQsIEQuoEQmoECVbCEVbmBARJUw2fWc3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2My4xLjEwMnNzsWPAi2PFiNIXbfvvDZ/BZ8igRaOHRU5DT0RFUkSHk0xhdmM2My4xLjEwMiBsaWJ2cHgfQ7Z12eeBAKO9gQAAgPACAJ0BKhAAEAAARwiFhYiFhIgCAgJ1qgP4A/oCDU0YAP79bvP/45k3MMT/jm3/8WE8DijI//FRAKOVgQH0ALEBAAUQrAAYABhYL/QACAAA','base64')
  };
  for(const [name,value] of Object.entries(contents)) writeFileSync(join(dir,name),value);
  const relay=createRelayServer({ accessToken:'preview-fixture', staticDir:'', stunUrls:[], logger:{log(){}} });
  const {port}=await relay.listen({host:'127.0.0.1',port:0});
  t.after(()=>relay.close());
  const browser=await chromium.launch({ executablePath:chrome,headless:true });
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:800}, serviceWorkers:'block'});
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/api/threads/test/file?*',async route=>{
    const params=new URL(route.request().url()).searchParams;
    const name=params.get('path');
    if(params.has('preview')) return route.fulfill({json:readWorkspaceFilePreview(dir,name)});
    return route.fulfill({body:Buffer.from(contents[name]),contentType:'application/octet-stream'});
  });
  await page.goto('http://127.0.0.1:'+port+'/download.html');
  await page.evaluate(async names=>{
    const {downloadWorkspaceLink}=await import('/workspace-files.js');
    window.__moraiRelay={active:true};
    window.saves=[];
    window.moraiFileSaver={postMessage(raw) {
      const data=JSON.parse(raw);
      window.saves.push(data);
      queueMicrotask(()=>this.onmessage({data:'{}'}));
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
  for(const [name,text] of [['note.md','示例标题'],['code.ts',contents['code.ts']],['table.csv','甲,乙'],['list.xlsx','茶叶'],['pic.png','']]) {
    await page.getByRole('link',{name}).click();
    if(text) await dialog.getByText(text,{exact:true}).first().waitFor();
    else await page.waitForFunction(()=>document.querySelector('dialog img')?.naturalWidth===192);
    assert.equal(await page.evaluate(()=>window.saves.length),0);
    if(name==='list.xlsx'){
      await dialog.locator('select').selectOption({label:'备注'});
      await dialog.getByText('第二页').waitFor();
      await dialog.getByText('下载文件').click();
      await page.waitForFunction(()=>window.saves.at(-1)?.action==='finish');
      const saves=await page.evaluate(()=>window.saves.splice(0));
      assert.equal(saves[0].name,name);
      assert.deepEqual(Buffer.concat(saves.filter(s=>s.action==='write').map(s=>Buffer.from(s.bytes,'base64'))),xlsx);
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
  await dialog.getByRole('button', { name: '还原大小' }).click();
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
