import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnosticHistory, diagnosticText } from '../public/speech-diagnostics.js';

test('分段复核区分公网等待和推理，只保留固定阶段、耗时和状态',()=>{
  const history=diagnosticHistory({getItem(){},setItem(){}});
  history.add({capture:{review:{backoffs:1,light:1},segmentLog:[
    {frame:1,sendWaitMs:35,backlogMs:160,ackMs:270,afterAckMs:880,inputQueueMs:16,queueMs:460,
      inferenceMs:400,processingMs:900,transferMs:285,roundTripMs:1185,review:'skipped',result:'guarded',
      route:'light',ending:'restored',tailCheck:'私人音频',trace:'原始回复'},
    {frame:2,route:'unacked',review:'timeout',inferenceMs:'私人音频',roundTripMs:8000},
    {frame:3,route:'原始回复',ending:'原始回复',ackMs:-1}
  ]}});
  const row=history.records[0], summary=diagnosticText(row);
  for(const label of ['上传确认往返 270 毫秒','确认后等待 880 毫秒','精修推理 400 毫秒','未收到上传确认',
    '电脑仅实时识别','跳过精修','校验后保留原稿','复听补回尾字']) assert.ok(summary.includes(label),label);
  assert.doesNotMatch(JSON.stringify(row)+summary,/私人音频|原始回复|tailCheck|NaN/);
});

test('分段纠错和声纹保留原因仅限计数与固定标签，不能泄露正文或字词位置',()=>{
  const history = diagnosticHistory({ getItem(){}, setItem(){} });
  history.add({capture:{speakerCheck:true,speakerAnchors:3,removedRepeats:1,retainedRepeats:1,
    segmentLog:Array.from({length:40},(_,i)=>({frame:i+1,duration:1650,rawSize:21,finalSize:20,
      repeat:'retained',filter:'text',result:'revised',revisionMs:930,review:'私人正文',raw:'私人正文',audioStartMs:98109})),
    speakerLog:[{frame:14,reason:'mixed',detail:'anchor',anchors:2,dense:2,text:'私人正文'}]}});
  const [row]=history.records;
  assert.equal(row.capture.segmentLog.length,32);
  const report=diagnosticText(row);
  assert.match(report,/附近主讲人证据不足/);
  assert.match(report,/文字相同，保留重读/);
  assert.match(report,/21→20 字符/);
  assert.match(report,/停顿至复核 930 毫秒/);
  assert.doesNotMatch(report+JSON.stringify(row),/私人正文|98109|audioStartMs|undefined|NaN/);
});

test('统计保留最近 20 条，刷新后仍可复制分段和声纹计数，清除后不再恢复', () => {
  let saved;
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value; }, removeItem: () => { saved = null; } };
  const history = diagnosticHistory(storage);
  for (let i = 0; i < 24; i++) history.add({ duration: i, outcome: 'empty' });
  history.add({
    engine: 'X-ASR 160 ms + 配对电脑', outcome: 'done', first: 1284, revision: 2112, stop: 345, invalidPorts: 1,
    original: '不保存正文', location: '不能记录地址', capture: {
      focus: 'strong', setupMs: 0, reusedModel: true, peakMs: 64, speakerCheck: true, speakerWindows: 3, speakerReference: 'ready',
      speakerCompared: 2, speakerChanges: 1, speakerCandidates: 1, speakerFiltered: 1, speakerShort: 1, speakerSkipped: 0,
      filteredFrames: [12345], audio: '不保存声音', review: {
        hostMs: 101, queueMs: 20, transferMs: 18, reconnects: 1, timeout: 'tail',
        segments: { total: 4, success: 3, skipped: 0, fallback: 0, timeout: 1, text: '不保存文字' }
      }
    }
  });
  const reload = diagnosticHistory(storage);
  assert.equal(reload.records.length, 20);
  assert.equal(reload.records.at(-1).duration, 5);
  const report = diagnosticText(reload.records[0]);
  for (const phrase of ['X-ASR 160 ms + 配对电脑', '强近讲', '复用模型 0 毫秒', '滑窗检查 3 次',
    '比对片段 2 段', '主讲人参考声音 已建立', '主讲人过滤 1 段', '超时 1 段', '3/4（75%）', '其中精修排队 20 毫秒',
    '停止后等待复核超时', '端口号超出范围']) assert.ok(report.includes(phrase), report);
  assert.doesNotMatch(saved + report, /不保存|不能记录|filteredFrames/);
  reload.clear();
  assert.equal(diagnosticHistory(storage).records.length, 0);
});

test('记录首次出字分段耗时，只保留有界的声纹分数和已知原因', () => {
  let saved;
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  diagnosticHistory(storage).add({
    engine: 'X-ASR 160 ms + 配对电脑', first: 1800, readyMs: 530, consentMs: 200, modelsMs: 9, prepareMs: 315,
    capture: { speakerCheck: true, micMs: 75, onsetMs: 110, firstDecodeMs: 1050, speakerPartial: 1, speakerMs: 95,
      speakerCuts: [{frame:1,start:15,end:40}], speakerLog: [
        {frame:1, reason:'机密语音', audio:'机密声音'},
        ...Array.from({length:36}, (_, i) => ({frame:i+2, reason:'partial', min:413, max:880, ms:15, windows:5, text:'机密正文'})),
        {frame:38, reason:'机密语音', raw:'机密声音'}
      ]
    }
  });
  const item = diagnosticHistory(storage).records[0];
  const report = diagnosticText(item);
  assert.ok(item.capture.speakerLog.length <= 32);
  for (const term of ['等待确认授权 200 毫秒','检测到语音至手机出字 940 毫秒','检测到语音至上屏约 1160 毫秒',
    '其中局部过滤 1 段','0.413–0.880','建议局部过滤']) assert.ok(report.includes(term), report);
  assert.doesNotMatch(saved + report, /机密|speakerCuts|undefined|NaN/);
});

test('统计存储损坏、拒绝写入或恶意字段不阻断录音，不带出自由文本', () => {
  const history = diagnosticHistory({ getItem: () => '{', setItem() { throw new Error(); } });
  assert.equal(history.records.length, 0);
  for (const outcome of ['failed', 'interrupted', 'cancelled', 'empty', 'timeout']) {
    history.add({ outcome, engine: '私密', error: '私密', capture: {
      focus: '私密', setupMs: '私密', review: { timeout: '私密', segments: { success: '私密' } }
    } });
  }
  assert.ok(history.temporary);
  assert.equal(history.records.length, 5);
  assert.doesNotMatch(JSON.stringify(history.records) + history.records.map(diagnosticText).join(), /私密|undefined|NaN/);
  history.clear();
  assert.equal(history.records.length, 0);
});
