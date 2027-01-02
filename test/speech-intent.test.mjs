import test from 'node:test';
import assert from 'node:assert/strict';
import {arbitrateSpeech,contextReason} from '../public/speech-arbitration.js';
import {adjacentRepair,phraseProbePlan} from '../public/speech-consensus.js';
import {consistentIntent,contextualDraft,soundDistance} from '../public/speech-intent.js';
import {finishPhoneText,isolatedTail,listenOnPhone} from '../public/phone-speech.js';
import {polishWithLlm} from '../lib/speech-polish.mjs';

test('连续音节和两侧搭配决定是否复听，保留未获证实的动词和技术名称',()=>{
  assert.ok(soundDistance('简历','建立')<soundDistance('便利','建立'));
  assert.ok(soundDistance('便利','建立')<soundDistance('删除','建立'));
  assert.equal(soundDistance('',''),1);
  for (const [from,to] of [
    ['通过 TCP 遍历安全连接。','通过 TCP 建立安全连接。'],
    ['正在联结数据库。','正在连接数据库。'],
    ['下载路经不存在。','下载路径不存在。'],
    ['读取本地换村数据。','读取本地缓存数据。']
  ]) {
    const plan=phraseProbePlan(from,from);
    assert.ok(plan?.center>0 && plan.center<1,from);
    assert.equal(arbitrateSpeech(from,{candidate:from,heard:from,phrase:to})?.text,to);
    assert.equal(arbitrateSpeech(from,{candidate:to,heard:from}),undefined);
    assert.equal(arbitrateSpeech(from,{candidate:from,heard:from,phrase:to},{autoFixTypos:false}),undefined);
    assert.equal(phraseProbePlan('引用“'+from+'”',to),undefined);
    assert.equal(phraseProbePlan(to,to),undefined);
  }
  assert.equal(contextReason('客户端正在工作。','用 TLS 遍历双向通信','用 TLS 遍历双向通信'),'phrase');
  assert.equal(phraseProbePlan('遍历实时连接列表','遍历实时连接列表'),undefined);
  const original='通过 TCP 遍历长连接。';
  assert.equal(arbitrateSpeech(original,{candidate:original,heard:'通过 UDP 建立长连接。'}),undefined);
});

test('主机名称需要两次复听且同一端口，不凭场景替换主机',()=>{
  const first='我去的端口设为 9010。',heard='服务器的端口设为 9010。';
  const decide=(phrase,text=first)=>arbitrateSpeech(text,{candidate:first,heard,phrase})?.text;
  assert.equal(decide(heard),heard);
  for (const phrase of ['',first,heard.replace('9010','90101'),heard.replace('服务器','客户端'),'不要'+heard])
    assert.equal(decide(phrase),undefined);
  assert.equal(decide(heard,'网关的端口设为 9010。'),undefined);
});

test('结合前后语境整理输入、短句和跨段字段，未完成的指令、示例和否定保持不变',()=>{
  const line='录音期间请继续说话。我并没有结束这质疑输入，所以还要保留已识别的内容。';
  assert.equal(contextualDraft(line),line.replace('质疑','次语音'));
  assert.equal(contextualDraft(line,{autoFixTypos:false}),line);
  for(const line of ['没有结束这质疑输入。','请保留原文“间隔重试间隔为 15 秒”。','采样间隔重试间隔为 30 毫秒。','请不要，次数重试次数为 3 次。'])
    assert.equal(contextualDraft(line),line);
  const sentence='我希望，我希望系统能够。进一步减少响应时间。';
  assert.equal(contextualDraft(sentence),'我希望系统能够进一步减少响应时间。');
  assert.equal(contextualDraft(sentence,{autoClean:false}),sentence);
  const a={text:'请先测试，间隔。',audioEndMs:3800},b={text:'采样间隔为 12 秒。',heard:'采样间隔为12秒',audioStartMs:3800,log:{gap:430}};
  const repair=adjacentRepair(a,b);
  assert.equal(repair?.kind,'field');
  assert.equal(finishPhoneText(a.text+b.text,[{left:a.text,right:b.text,repair,row:{}}]),'请先测试，采样间隔为 12 秒。');
  assert.equal(adjacentRepair(a,{...b,heard:'重试次数'}),undefined);
  assert.equal(adjacentRepair(a,{...b,log:{gap:2000}}),undefined);
});

test('精修模型调换环境、传输方向、否定对象或极性时保留原稿',async()=>{
  for (const [s,b] of [
    ['请检查测试库，然后检查生产库。','请检查生产库，然后检查测试库。'],
    ['数据从客户端到服务端。','数据从服务端到客户端。'],
    ['请从红色调整为绿色。','请从绿色调整为红色。'],
    ['客户端正常，服务器不要更新。','客户端不要更新，服务器正常。'],
    ['希望延迟能够降低。','希望延迟能够增加。']
  ]) {
    assert.equal(consistentIntent(s,b),false);
    const result=await polishWithLlm(s,{polishModel:'test',polishBaseUrl:'http://127.0.0.1'},undefined,{
      fetchImpl:async()=>Response.json({choices:[{message:{content:b}}]})
    });
    assert.equal(result,s);
  }
});

test('尾部短句三次声纹全异仍需核对回复、数字、引用和上下文',()=>{
  const proof={reason:'tail',detail:'tailVoice',confirmed:true,anchors:3,gap:3000,windows:3,min:-11,max:128};
  const allowed=(s,p=proof,left='这段话已经读完。')=>isolatedTail({raw:s,text:s},p,left);
  assert.equal(allowed('接着来看画面。'),true);
  for(const s of ['确认继续。','谢谢大家。','还有一个问题。','先不要修改。','再等 4 秒。','请帮忙保存。','AI 视频。']) assert.equal(allowed(s),false,s);
  for (const props of [{max:202},{windows:2},{anchors:1},{gap:1500},{confirmed:false},{min:NaN}])
    assert.equal(allowed('接着来看画面。',{...proof,...props}),false);
  assert.equal(allowed('接着来看画面。',proof,'刚刚说了什么？'),false);
});

test('疑似视频短句只在最后一帧过滤，恢复原文和继续说话都保留原始内容',async()=>{
  for(const more of [false,true]){
    const texts=['我们说到这里。','接着来看画面。',...(more?['接着再讲一个问题。']:[])];
    const log=[{frame:2,reason:'tail',detail:'tailVoice',confirmed:true,anchors:2,gap:3000,windows:3,min:12,max:141}];
    const android={listenLocal:async(opts,emit)=>{
      texts.forEach((text,i)=>emit({type:'final',frame:i+1,gap:3000,text}));
      return {speakerLog:log,filteredFrames:[]};
    }};
    const messages=[];
    await listenOnPhone(android,{mode:'fast',speakerCheck:true,speakerFilter:true},{controller:new AbortController(),
      timing:{},canRestore:()=>true},{},event=>messages.push(event));
    const result=messages.at(-1);
    assert.match(result.original,/接着来看画面/);
    assert.deepEqual(result.omit,more?[]:[2]);
  }
});
