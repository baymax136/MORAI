import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkRelease, checksum, downloadRelease, latest, newer, targetFor } from '../desktop/updates.mjs';

const setup = targetFor('win32', 'x64');
const link = (t, v) => `<a href="/downloads/${t.folder}/${v}-20261213/${t.file}">`;
const html = link(setup, '0.1.9') + link(setup, '0.1.13');
const digest = createHash('sha256').update('installer').digest('hex');
const sums = `${digest}  ${setup.file}\r\n`;

test('按系统、芯片和便携模式匹配，使用数字比较版本', () => {
  const portable = targetFor('win32', 'x64', 'portable.exe');
  const arm = targetFor('darwin', 'arm64');
  const intel = targetFor('darwin', 'x64');
  const page = html + link(portable, '0.1.14') + link(arm, '0.2.0') + link(intel, '0.1.12');
  assert.equal(latest(page, setup).version, '0.1.13');
  assert.equal(latest(page, portable).version, '0.1.14');
  assert.equal(latest(page, arm).version, '0.2.0');
  assert.equal(latest(page, intel).version, '0.1.12');
  assert.equal(newer('0.1.13', '0.1.13'), false);
  assert.equal(newer('0.1.13', '0.2.0'), false);
  assert.equal(newer('0.1.13', '0.1.9'), true);
  assert.throws(() => targetFor('darwin', 'ia32'));
});

test('拒绝外站、路径穿越及校验文件名不匹配', () => {
  for (const path of ['https://example.org/downloads/', '/downloads/../']) {
    assert.throws(() => latest(html.replaceAll('/downloads/', path), setup));
  }
  assert.throws(() => checksum(sums, setup.file + '.fake'));
});

test('主站不可用时检查副站，两站不同步时选高版本', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async url =>
    url.includes('morai2.') ? new Response(html) : new Response('', { status: 503 }));
  assert.equal((await checkRelease(setup)).version, '0.1.13');
  fetch.mock.mockImplementation(async url => new Response(url.includes('morai2.') ? html : link(setup, '0.2.1')));
  assert.equal((await checkRelease(setup)).version, '0.2.1');
});

test('优先走 OSS，校验值从官网独立读取，OSS 文件损坏时回退官网', async t=>{
  const base = 'https://oss.xwksj.com/morai';
  const oss = html.replaceAll('/downloads/',base+'/downloads/');
  assert.throws(()=>latest(oss.replaceAll(base,base+'.bad'),setup));
  const dir = await mkdtemp(join(tmpdir(),'morai-oss-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file = join(dir,setup.file);
  const trace = [];
  t.mock.method(globalThis,'fetch',async url=>{
    trace.push(url);
    return new Response(url.endsWith('.txt') ? sums : url.startsWith(base) ? 'bad' : 'installer');
  });
  const update = latest(html+oss,setup);
  assert.equal(latest(oss+html,setup).oss,true);
  await downloadRelease(update,file,()=>{});
  assert.deepEqual(trace,['https://morai.huivos.com'+update.path+'SHA256SUMS.txt',
    base+update.path+setup.file,'https://morai.huivos.com'+update.path+setup.file]);
  assert.equal(await readFile(file,'utf8'),'installer');
});

for (const valid of [false, true]) {
  test(valid ? '主站损坏时从副站取得相同摘要的安装包' : '两站校验失败时不保留可执行文件及临时文件', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'morai-update-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, setup.file);
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      assert.equal(opts.redirect, 'error');
      if (url.endsWith('.txt')) return new Response(sums);
      return new Response(valid && url.includes('morai2.') ? 'installer' : 'bad');
    });
    const download = downloadRelease(latest(html, setup), file, () => {});
    if (valid) {
      await download;
      assert.equal(await readFile(file, 'utf8'), 'installer');
    } else {
      await assert.rejects(download, /校验失败/);
      assert.deepEqual(await readdir(dir), []);
    }
  });
}
