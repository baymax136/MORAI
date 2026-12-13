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
  await page.getByRole('link',{name:'clip.webm'}).click();
  await page.waitForFunction(()=>document.querySelector('dialog video[controls]')?.videoWidth>0);
  await dialog.getByText('关闭').click();
  assert.deepEqual(errors,[]);
});
