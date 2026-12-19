import test from 'node:test';
import assert from 'node:assert/strict';
import { polishTranscript, repairPauseText, checkTranscriptRevision } from '../public/speech-format.js';
import { finishPhoneText, listenOnPhone, removeSpeakerInserts } from '../public/phone-speech.js';
import { diagnosticRecord, diagnosticText } from '../public/speech-diagnostics.js';
import { collectUtterances } from '../lib/speech-refine.mjs';
import { phoneVerification } from '../lib/speech-phone.mjs';

test('口述网络配置只在有明确上下文时统一术语，保留不同数字、命令和示例的保护', () => {
  for (const [input, good] of [
    ['同时支持通过 WebSircuit 建立实时连接。','同时支持通过 WebSocket 建立实时连接。'],
    ['使用 WebSircuit 建立双向通信。','使用 WebSocket 建立双向通信。'],
    ['服务器的端口设置为 28080，连接超时时间调整为 35 秒，同事间隔设置为 450 毫秒，最大重试次数为八次。',
     '服务器的端口设置为 28080，连接超时时间调整为 35 秒，重试间隔设置为 450 毫秒，最大重试次数为八次。']
  ]) {
    assert.equal(polishTranscript(input),good);
    assert.equal(checkTranscriptRevision(input,good),good);
    assert.equal(checkTranscriptRevision(input,good,{autoFixTypos:false}),'');
    assert.equal(checkTranscriptRevision(input,good+'不要重试。'),'');
    assert.equal(checkTranscriptRevision(input,good+'版本 2.4。'),'');
  }
  for(const input of ['检查 WebSircuit 文件。','变量名 WebSircuit。','同事间隔设置为 450 毫秒。','心跳同事间隔设置为 450 毫秒，最大重试次数为八次。']) {
    assert.equal(polishTranscript(input),input);
  }
  const text='连接超时为 30 秒，同事间隔设为 500 毫秒，重试次数为三次。';
  assert.equal(checkTranscriptRevision(text,text.replace('同事','重试').replace('500','300')),'');
  assert.equal(repairPauseText('通过 WebSircuit。\n建立实时连接。'),'通过 WebSocket 建立实时连接。');
});

test('口误和改口保留条件、原文和禁令，连续长句在话题切换处分段', () => {
  assert.equal(polishTranscript('主要使用 TypeScript 和 JavaScript 填写编写。'),'主要使用 TypeScript 和 JavaScript 编写。');
  assert.equal(polishTranscript('让界面看起来更加整简洁。'),'让界面看起来更加简洁。');
  assert.equal(polishTranscript('请填写编写日期。'),'请填写编写日期。');
  const line='我希望改善操作体验，比如把按钮的颜色改为蓝色。不对，改成橙色。';
  assert.equal(repairPauseText(line),'我希望改善操作体验，比如把按钮的颜色改为橙色。');
  for (const protectedLine of ['如果'+line,'原文'+line,'比如把按钮的颜色改为蓝色。不对，改成橙色。',line.replace('比如把','比如不要把')])
    assert.equal(repairPauseText(protectedLine),protectedLine);
  const draft='另外我希望能够进一步优化手机端操作体验，然后把输入框的高度稍微增加一点。让整个界面看起来更美观。然后还有一个比较重要的问题需要进一步讨论。';
  assert.match(finishPhoneText(draft,[]),/增加一点，让.*美观。\n然后还有一个/);
  assert.equal(finishPhoneText(draft,[],{ autoFormat:false }),draft);
});

test('只用跨段复听证实的两侧词去除重复音节，数字、否定和故意重读不动', () => {
  const left='所以系统应该保留？', right='流前面已经识别完成的内容。';
  const clip={ left,right,heard:'应该保留前面已经',row:{} };
  assert.equal(finishPhoneText(left+right,[clip]),'所以系统应该保留前面已经识别完成的内容。');
  assert.equal(clip.row.join,'echo');
  for (const heard of ['','应该保留流前面已经','只有前面已经','应该保留其他信息'])
    assert.equal(finishPhoneText(left+right,[{...clip,heard}]),left+right);
  assert.equal(finishPhoneText(left+right,[clip],{autoClean:false}),left+right);
  assert.equal(finishPhoneText(left+right+left+right,[clip]),left+right+left+right);
  for (const [a,b] of [['我暂时不。','不需要继续了'],['千万不要。','要继续执行'],['大概要三。','三十分钟左右']]) {
    assert.equal(finishPhoneText(a+b,[{left:a,right:b,heard:a.slice(0,-1)+b.slice(1),row:{}}]),a+b);
  }
});

for (const deliveryMode of ['hybrid','whole']) {
  test('连续异声片段按唯一位置移除，原稿、主讲人和后续内容可用 '+deliveryMode,async()=>{
    const text='下午天气晴朗，接下来讨论我们的计划。';
    const events=[];
    const options={mode:'fast',speakerCheck:true,speakerFilter:true,focus:'strong'};
    const android={async listenLocal(settings,send) {
      assert.equal(settings.speakerFilter,true);
      send({type:'final',frame:1,text:'完整参考声音。',audioStartMs:0,audioEndMs:4000});
      send({type:'final',frame:2,text,bridge:'私人音频复听内容',audioStartMs:4650,audioEndMs:7950});
      send({type:'final',frame:3,text:'禁止删除版本 2.4。'});
      return {speakerCuts:[{frame:2,start:0,end:6,transition:true}], filteredFrames:[3]};
    }};
    await listenOnPhone(android,options,{controller:new AbortController(),deliveryMode,canRestore:()=>true},{},e=>events.push(e));
    const done=events.at(-1);
    assert.match(done.original,/下午天气晴朗/);
    assert.equal(done.patches[0].text,'接下来讨论我们的计划。');
    assert.equal(done.capture.segmentLog[2].filter,'protected');
    assert.doesNotMatch(JSON.stringify(done.capture),/私人音频|下午天气/);
    assert.deepEqual(done.omit,[]);
    if (deliveryMode==='whole') assert.equal(events.at(-2).text,'完整参考声音。接下来讨论我们的计划。禁止删除版本 2.4。');
    for (const term of ['撤销刚才提交','先备份一下','改成其他颜色','不要继续执行','请保留这部分']) {
      const input=term+'，我接着说下去。';
      assert.equal(removeSpeakerInserts(input,input,[{start:0,end:term.length,transition:true}]).removed,0);
    }
  });
}

test('背景音、长句切分及纠错拦截诊断仅保留白名单标签',()=>{
  const timing=diagnosticRecord({capture:{speakerCheck:true,speakerMaskMs:2580,
    speakerLog:[{frame:4,reason:'partial',changes:1,detail:'soundtrack',audio:'原始音频'}],
    segmentLog:[{frame:4,boundary:'limit',join:'echo',guard:'number',result:'guarded',heard:'未经处理的正文'},
      {frame:5,boundary:'机密',guard:'机密',join:'机密'}]}});
  const report=diagnosticText(timing);
  assert.match(report,/背景抑制处理音频 2580/);
  assert.match(report,/达到时长上限.*跨段复听去重.*数字或单位变化/);
  assert.doesNotMatch(JSON.stringify(timing)+report,/机密|未经处理的正文|原始音频/);
});

test('电脑保留完整 24 秒片段，提前精修只复用无轻声尾字的音频',async()=>{
  const calls=[];
  let pass=collectUtterances(async pcm=>{calls.push(pcm.length);return '完整片段';},undefined,{phone:true,idle:()=>true});
  pass.push(new Float32Array(24*16000).fill(.12));
  pass.commit(true);
  assert.deepEqual(await pass.finish(),['完整片段']);
  assert.deepEqual(calls,[384000]);
  for (const level of [0,.008]) {
    calls.length=0;
    pass=collectUtterances(async pcm=>{calls.push(pcm.length);return '正常';},undefined,{phone:true,idle:()=>true});
    pass.push(new Float32Array(16000).fill(.1));
    pass.push(new Float32Array(3584).fill(level),224);
    pass.prepare(224);
    assert.equal(calls.length,level?0:1);
    pass.commit(true);
    await pass.finish();
    assert.equal(calls.length,1);
  }
});

test('电脑收尾的本地精修卡住时及时回退，迟到结果不重复发布',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const sent=[];
  let complete;
  const unit={review:{},pushPcm16(){},finish:()=>[{type:'replace',text:'完整草稿'}],
    refine:()=>new Promise(resolve=>{complete=resolve;}),acousticCheck(){},close(){}};
  const pipe=phoneVerification(unit,null,result=>sent.push(result),()=>true);
  await pipe.push(Buffer.from([1,0,0,0,0,1]));
  await pipe.push(Buffer.from([1,0,0,0]));
  const end=pipe.finish();
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(2050);
  await end;
  complete('迟到');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent.length,1);
  assert.equal(sent[0].tailDraft,true);
  assert.equal(sent[0].skipped,true);
  pipe.close();
});
