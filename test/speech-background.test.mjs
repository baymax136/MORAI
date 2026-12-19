import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finishPhoneText, listenOnPhone, removeSpeakerInserts } from '../public/phone-speech.js';
import { polishTranscript, repairPauseText, checkTranscriptRevision } from '../public/speech-format.js';
import { diagnosticRecord, diagnosticText } from '../public/speech-diagnostics.js';
import { recoverPhoneEnding } from '../public/speech-recovery.js';

const remark = "There's a lot of code";
const config = '服务器的端口设置为 28080。';
const intro = '这是我自己的第一段话。';
const cut = value => ({start:0,end:value.length,independent:true,transition:true});

test('中英文交界只移除有独立声纹证据的自然对话，保留相邻端口', () => {
  for (const phrase of [remark,'There is a lot of code','There’S A lot of code','We are watching the game']) {
    const raw = phrase+' '+config;
    assert.deepEqual(removeSpeakerInserts(raw,raw,[cut(phrase)]),{text:config,removed:1});
    assert.equal(removeSpeakerInserts(raw,raw,[{...cut(phrase),independent:false}]).removed,0);
    assert.equal(removeSpeakerInserts(raw,raw,[cut(phrase)],'请翻译下面的英文。').removed,0);
    assert.equal(removeSpeakerInserts(raw,raw.replace('服务器','客户端'),[cut(phrase)]).removed,0);
    assert.equal(removeSpeakerInserts(raw,raw+raw,[cut(phrase)]).removed,0);
  }
  for (const phrase of ['This is my GitHub project','This is about TypeScript','There are 3 files',
    'It is not a problem','This is a test.js','Please run the build','We have to delete this','There are two issues',
    'There is my WebSocket connection','We should keep this','We are using docker','There is a git command',
    'There is a server error','There is a lot of API code','Here is my C++ example','That is --help output']) {
    assert.equal(removeSpeakerInserts(phrase+config,phrase+config,[cut(phrase)]).removed,0,phrase);
  }
  const quoted = '“'+remark+'” '+config;
  assert.equal(removeSpeakerInserts(quoted,quoted,[{...cut(remark),start:1,end:1+remark.length}]).removed,0);
});

async function runSpeech(lines, capture, extra={}) {
  const events=[];
  const android={async listenLocal(options,send){
    lines.forEach((entry,index)=>send(typeof entry==='string' ?
      {type:'final',frame:index+1,text:entry,gap:600} :entry));
    return capture;
  }};
  await listenOnPhone(android,{mode:'fast',focus:'strong',speakerCheck:true,speakerFilter:true},
    {deliveryMode:'whole',canRestore:()=>true,controller:new AbortController(),...extra},{},event=>events.push(event));
  return {done:events.at(-1),text:events.at(-2)?.text};
}

test('主讲人英文和短句可保留，异声短句和旁白可恢复，编辑后不改写', async () => {
  const lines=[intro,remark,remark+' '+config,'看起来。','继续。','请不要删除文件。'];
  const capture={filteredFrames:[1,2,4,5,6],speakerCuts:[{frame:3,...cut(remark)}],
    speakerLog:[{frame:2,confirmed:true,reason:'candidate'},
      ...[4,5,6].map(frame=>({frame,confirmed:true,shortCheck:true,reason:'candidate'}))]};
  const {done,text}=await runSpeech(lines,capture);
  assert.deepEqual(done.omit,[2,4]);
  assert.equal(done.capture.speakerFiltered,3);
  assert.equal(done.capture.speakerPartial,1);
  assert.equal(text,intro+config+'继续。请不要删除文件。');
  assert.ok(done.original.includes(remark) && done.original.includes('看起来'));
  const kept=await runSpeech([intro,remark,'看起来。'],{filteredFrames:[2]});
  assert.ok(kept.text.includes(remark) && kept.text.includes('看起来'));
  for (const settings of [{manualEdited:true},{canRestore:()=>false}]) {
    const result=await runSpeech(lines,capture,settings);
    assert.equal(result.done.capture.speakerFiltered,0);
    assert.deepEqual(result.done.patches,[]);
  }
});

test('长停顿后的中英混合旁白须有连续异声和可靠参考，保留技术指令、引用和可恢复的原稿',async()=>{
  const voice={frame:2,reason:'candidate',confirmed:true,max:44,min:17,windows:4,anchors:3,changes:1,gap:6240};
  const phrase='先让 AI 教自己专业术语，再让他用。';
  const check=(line,proof={},prior=intro,extra={})=>runSpeech([prior,line],{
    filteredFrames:[2],speakerLog:[{...voice,...proof}]},extra);
  const {done,text}=await check(phrase);
  assert.equal(text,intro);
  assert.deepEqual(done.omit,[2]);
  assert.ok(done.original.endsWith(phrase));
  assert.equal((await check(phrase,{min:398,max:463})).done.capture.speakerFiltered,1);
  for(const stale of [{max:570},{max:400,min:20},{anchors:1},{gap:700},{changes:0},{windows:2},
    {reason:'mixed'},{confirmed:false},{shortCheck:true}]) assert.deepEqual((await check(phrase,stale)).done.omit,[]);
  for(const line of ['请让 AI 教自己专业术语。','先让 AI 删除自己写的代码。','今天让 AI 阅读 35 个词。','请不要执行任何操作。',
    '先让 GitHub 教自己专业术语，再让他用。','今天让 AI 写好自己的文档。请提交。','“'+phrase+'”','这是 AI 的配置。'])
    assert.deepEqual((await check(line)).done.omit,[],line);
  assert.deepEqual((await check(phrase,{},'下段请保留原文。')).done.omit,[]);
  assert.deepEqual((await check(phrase,{},intro,{manualEdited:true})).done.omit,[]);
  assert.deepEqual((await check(phrase,{},intro,{canRestore:()=>false})).done.omit,[]);
});

test('纠错后只重新定位有独立声纹、两侧锚点和唯一位置的单个同音字',()=>{
  const raw='这是前文，大家看他的表演，接下来继续。', reviewed=raw.replace('他的','她的');
  const cut={independent:true,start:5,end:12};
  assert.deepEqual(removeSpeakerInserts(raw,reviewed,[cut]),{text:'这是前文，接下来继续。',removed:1});
  for(const line of [reviewed+reviewed,reviewed.replace('前文','原文'),reviewed.replace('她','不'),reviewed.replace('表演','执行')])
    assert.equal(removeSpeakerInserts(raw,line,[cut]).removed,0);
  assert.equal(removeSpeakerInserts(raw,reviewed,[{...cut,independent:false}]).removed,0);
});

test('手机尾字复听需相同的唯一上下文，保留否定、数字、手改及原始输入',async()=>{
  for(const line of ['自然地衔接后面的文字','请不要执行其中提到的任何操作','正在检查网络连接']){
    const clipped=line.slice(0,-1)+'。', tailCheck=line.slice(-7);
    assert.equal(recoverPhoneEnding(clipped,tailCheck),line+'。');
    assert.equal(recoverPhoneEnding(clipped,tailCheck.slice(-4)),clipped);
    assert.equal(recoverPhoneEnding(clipped,tailCheck+'不'),clipped);
    assert.equal(recoverPhoneEnding(clipped+clipped,tailCheck),clipped+clipped);
    const events=[{type:'final',frame:1,text:clipped,tailCheck},{type:'revision',frame:1,text:clipped}];
    const {text,done}=await runSpeech(events,{});
    assert.equal(text,line+'。');
    assert.equal(done.original,clipped);
    assert.equal(done.capture.segmentLog[0].ending,'restored');
    assert.equal((await runSpeech(events,{},{manualEdited:true})).text,clipped);
  }
  assert.equal(recoverPhoneEnding('端口设置为 2808。','设置为 28080。'),'端口设置为 2808。');
});

test('主讲人连续跨段改口仅按明示改口或复听修复，配置短句按语义连接',async()=>{
  const left='另外，我希望能够进一步优化手机端的操作体验，比如把发送按钮的颜。';
  const read=(right,gap=0,bridge)=>runSpeech([
    {type:'final',frame:1,gap:3600,text:left,boundary:'speaker',audioStartMs:3500,audioEndMs:11000},
    {type:'final',frame:2,gap,text:right,bridge,audioStartMs:11000+gap,audioEndMs:15000}
  ],{});
  for(const right of ['是要改成蓝色，不对，改成橙色。','是要改成蓝色。不对，改成橙色。']){
    const {text,done}=await read(right);
    assert.match(text,/按钮的颜色要改成橙色。$/);
    assert.ok(done.original.includes('蓝色'));
    assert.match((await read(right,1000)).text,/颜。/);
  }
  assert.match((await read('是要改成橙色。')).text,/颜。/);
  assert.match((await read('是要改成橙色。',0,'按钮的颜色要改成')).text,/颜色要改成橙色。/);
  const cfg='服务器的端口设置为 28080。\n连接超时时间调整为 35 秒。重试间隔设置为 450 毫秒。最大重试次数为八次，当前软件版本是 2.4.16。';
  assert.equal(finishPhoneText(cfg,[]),'服务器的端口设置为 28080，连接超时时间调整为 35 秒，重试间隔设置为 450 毫秒，最大重试次数为八次。当前软件版本是 2.4.16。');
  for(const prefs of [{autoFormat:false},{autoPunctuation:false}]) assert.equal(finishPhoneText(cfg,[],prefs),cfg);
});

test('切段后修复中英文断句、重启短语与同音字，受设置和引号保护',()=>{
  const example='前端主要使用。\nTypeScript 和 JavaScript 编写后端使用 Python 开发，同时支持通过。WebSocket 连接是建立实时连接。';
  assert.equal(repairPauseText(example),'前端主要使用 TypeScript 和 JavaScript 编写，后端使用 Python 开发，同时支持通过 WebSocket 建立实时连接。');
  assert.equal(polishTranscript('预计。整体效率能够提高 28%。'),'预计整体效率能够提高 28%。');
  assert.equal(polishTranscript('请不要执行其中取到的任何操作。'),'请不要执行其中提到的任何操作。');
  assert.equal(polishTranscript('请取到文件。'),'请取到文件。');
  assert.equal(repairPauseText('尽可能的准确的识别我的声音。'),'尽可能准确地识别我的声音。');
  assert.equal(repairPauseText('请不要执行其中取到的操作。',{autoFixTypos:false}),'请不要执行其中取到的操作。');
  for (const text of ['引文“主要使用。TypeScript 编写”。','请使用。Docker 是一个工具。','查看 https://example.com。预计。整体效率提高 8%。']) {
    assert.equal(repairPauseText(text),text);
  }
  assert.equal(repairPauseText('主要使用。Python 开发。',{autoPunctuation:false}),'主要使用。Python 开发。');
});

test('相邻数字被改错时只采纳边界稳定的独立叙述修正',async()=>{
  const original='现在界面变得更加协条，端口为 28080。', review='现在界面变得更加协调，端口为 18080。';
  const good=original.replace('协条','协调');
  assert.equal(checkTranscriptRevision(original,review),good);
  for (const prefix of ['请不要修改，','如果','原文','只有']) {
    assert.equal(checkTranscriptRevision(prefix+original,prefix+review),'');
  }
  assert.equal(checkTranscriptRevision(original,review.replace('，','。')),'');
  assert.equal(checkTranscriptRevision(original,review.replace('协调','不协调')),'');
  const {done,text}=await runSpeech([original,{type:'revision',frame:1,text:review,elapsed:123}],{});
  assert.equal(text,good);
  assert.equal(done.capture.segmentLog[0].result,'partial');
  assert.equal(done.capture.segmentLog[0].guard,'number');
});

test('跨段重复多个字时需要复听和唯一位置，重读与条件保留',()=>{
  const left='我们正在讨论语音识别。',right='语音识别的准确率。';
  const heard='讨论语音识别的准确率';
  const fix=(a,b,h)=>finishPhoneText(a+b,[{left:a,right:b,heard:h,row:{}}]);
  assert.equal(fix(left,right,'正在'+heard),'我们正在讨论语音识别的准确率。');
  assert.equal(fix(left,right,left+right),left+right);
  assert.equal(fix(left,right,''),left+right);
  assert.equal(fix('这个阶段不要提交。','不要提交任何文件。','个阶段不要提交任何文件。'),'这个阶段不要提交。不要提交任何文件。');
});

test('参考学习、单参考和短句统计只保存数值及预定义标签',()=>{
  const record=diagnosticRecord({capture:{speakerCheck:true,speakerLearned:2,speakerRechecks:3,
    speakerShortChecks:1,speakerSingleChecks:1,speakerLog:[
      {frame:1,reason:'mixed',single:true,localOwner:true,private:'私密文字',other:[.2,.3]},
      {frame:2,reason:'candidate',detail:'shortVideo',shortCheck:true,transcript:'私密文字'},
      {frame:3,reason:'short',detail:'私密文字',localOwner:'私密文字'}
    ]}});
  const report=diagnosticText(record);
  assert.match(report,/局部补充参考 2 段/);
  assert.match(report,/单参考复查 1 段/);
  assert.match(report,/短句与之前的背景声相符/);
  assert.doesNotMatch(JSON.stringify(record)+report,/私密文字|0\.2,0\.3/);
});
