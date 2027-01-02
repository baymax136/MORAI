import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, copyFile, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { liteCorrect } from '../public/speech-lite.js';
import { normalizeSpeechConfig } from '../lib/speech-config.mjs';
import { choosePhoneModel } from '../public/phone-speech.js';
import { createLocalStreamingAsr } from '../lib/local-streaming-asr.mjs';
import { importLite, liteModel, verifyLite } from '../lib/speech-lite.mjs';

test('Lite stays opt-in and blocks stored extra ASR, VAD and cloud polish', () => {
  const config = normalizeSpeechConfig({mode:'local-stream', localModel:'morai-lite',
    polishEnabled:true, refineMode:'cloud', localOnly:false, neuralVad:true});
  assert.equal(config.localOnly, true);
  assert.equal(config.polishEnabled, false);
  assert.equal(config.refineMode, 'off');
  assert.equal(config.neuralVad, false);
  const state = {models:[{id:'morai-lite',installed:true}]};
  assert.equal(choosePhoneModel(state,'auto','fast'), undefined);
  assert.equal(choosePhoneModel(state,'morai-lite','fast'), 'morai-lite');
  assert.notEqual(normalizeSpeechConfig({}).localModel, 'morai-lite');
});

test('Quantized scorer fixes contextual substitutions and removes bounded restarts', () => {
  assert.equal(liteCorrect('请求最大重视次数为8次'), '请求最大重试次数为8次');
  assert.equal(liteCorrect('网络超时后充实间隔设置为75毫秒'), '网络超时后重试间隔设置为75毫秒');
  assert.equal(liteCorrect('TLS便利实时连接'), 'TLS建立实时连接');
  assert.equal(liteCorrect('这些是外地照片这些是外地拍摄的照片'), '这些是外地拍摄的照片');
  assert.equal(liteCorrect('我正在考虑我正在考虑怎么改进'), '我正在考虑怎么改进');
  assert.equal(liteCorrect('我正在考虑我正在考虑怎么改进', {autoClean:false}), '我正在考虑我正在考虑怎么改进');
  assert.equal(liteCorrect('最大重视次数为3次',{autoFixTypos:false}), '最大重视次数为3次');
});

test('Protect values, roles, literal code, emphasis, quotes and ordinary speech', () => {
  for (const raw of ['请同事间隔五秒再试', '请让同事间隔为150毫秒', '最近网络连续超时',
    '我想将 Web SQL 和 WebSocket 一起记录', '请不要调整请求重视次数为5次',
    '端口 280080 改为 8080', '我想删除我想删除这份记录', '强调我希望明天我希望明天怎么写',
    '原文是“最大重事次数为5次”', '输入 git push --force 然后确认', '这是生产环境这是生产测试的环境',
    '我正在想我正在想不要自动执行', '最大重置次数为三次', '我希望我希望的话保持原样']) {
    assert.equal(liteCorrect(raw),raw);
  }
});

test('Both runtimes pin one release, and neither accepts an arbitrary remote URL', async () => {
  const java = await readFile(new URL('../mobile/android/app/src/main/java/com/huivos/morai/LiteSignature.java', import.meta.url),'utf8');
  assert.equal(liteModel.repo, undefined);
  assert.equal(liteModel.files.at(-1).name,'tokens.txt');
  for (const f of liteModel.files) assert.ok(java.includes('("' + f.name + '", ' + f.minBytes + 'L, "' + f.sha256 + '")'));
});

test('Local import fails closed and retains existing files', async t => {
  const root = await mkdtemp(join(tmpdir(),'morai-lite-bad-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const target = join(root,'installed');
  await mkdir(target);
  await writeFile(join(target,'keep'),'unchanged');
  assert.equal(verifyLite(root), false);
  await assert.rejects(importLite(root,target), /校验/);
  assert.equal(await readFile(join(target,'keep'),'utf8'), 'unchanged');
});

test('Real Lite pack imports, prewarms, isolates models, rejects tampering and uninstalls',
  {skip:!process.env.MORAI_LITE_TEST_FILES}, async t => {
    const source = process.env.MORAI_LITE_TEST_FILES;
    const root = await mkdtemp(join(tmpdir(),'morai-lite-real-'));
    t.after(() => rm(root,{recursive:true,force:true}));
    const incoming = join(root,'speech-import',liteModel.id);
    await mkdir(incoming,{recursive:true});
    for (const f of liteModel.files) await copyFile(join(source,f.name),join(incoming,f.name));
    const local = createLocalStreamingAsr({dataDir:root, fetchImpl:()=>assert.fail('network')});
    let done;
    local.startInstall(liteModel.id,{onComplete:id=>{done=id;}});
    for (let n=0;n<200 && local.getStatus().installing;n++) await wait(50);
    assert.equal(done, liteModel.id);
    assert.ok(await local.warmup(done,{neuralVad:true,refineMode:'qwen-gpu'}));
    const unit = await local.createSession(done,{refineMode:'sensevoice',neuralVad:true,
      openVendor:()=>assert.fail('unexpected second pass')});
    assert.equal(unit.refineMode,'off');
    assert.equal(unit.neuralVad,false);
    assert.equal(unit.punctuationMode,'rule');
    unit.pushPcm16(Buffer.alloc(32000));
    unit.finish();
    unit.close();
    const path = join(local.modelsRoot,done,'tokens.txt');
    const buf = await readFile(path);
    buf[0] ^= 1;
    await writeFile(path,buf);
    assert.equal(local.isReady(done),false);
    local.deleteModel(done);
    assert.equal(local.isReady(done),false);
    assert.ok(verifyLite(source));
  });
