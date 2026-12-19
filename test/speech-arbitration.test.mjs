import test from 'node:test';
import assert from 'node:assert/strict';
import {arbitrateSpeech,contextReason} from '../public/speech-arbitration.js';
import {finishPhoneText} from '../public/phone-speech.js';
import {adjacentRepair} from '../public/speech-consensus.js';
import {diagnosticRecord,diagnosticText} from '../public/speech-diagnostics.js';
import {replaySpeechSample} from '../lib/speech-regression.mjs';
import {createContextReview,contextSource} from '../lib/speech-context.mjs';
import {phoneVerification} from '../lib/speech-phone.mjs';
import {compareSpeechTest} from '../lib/speech-test.mjs';

const prev='使用容器部署应用。';
const bad='我现在端口设置为 9091。';
const good='服务器的端口设置为 9091。';
const evidence={candidate:'莫些的端口设置为 9091。',heard:'莫些的端口设置为9091。',
  previous:prev,context:prev+good};
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('参数名有保护，书写方式不同不改变数量和单位',()=>{
  for (const [a,b] of [['重试间隔设置为 320 毫秒','从室间隔设置为 320 毫秒'],
    ['重试间隔为 21 秒','从时间隔为 21 秒'],['最大重试次数为五次','最大尝试次数为五次'],
    ['请求超时时间为 30 秒','请求时间为 30 秒']]) {
    assert.equal(arbitrateSpeech(a,{candidate:b,heard:b}).text,a);
    assert.equal(arbitrateSpeech(a,{candidate:b,heard:b},{autoFixTypos:false}),undefined);
  }
  assert.equal(arbitrateSpeech('请把重试间隔设为 100 毫秒',{candidate:'请把重试间隔设为 200 毫秒'}),undefined);
});

test('端口归属必须有相邻复听和唯一锚点，无证据不猜服务器，也不换主机',()=>{
  assert.equal(arbitrateSpeech(bad,evidence)?.text,good);
  const conjunction='不过现在端口设置为 9091。';
  assert.equal(arbitrateSpeech(conjunction,{...evidence,candidate:good,heard:good})?.text,good);
  assert.equal(arbitrateSpeech(conjunction,evidence),undefined);
  assert.equal(arbitrateSpeech('不是现在端口设置为 9091。',{...evidence,candidate:good,heard:good}),undefined);
  assert.equal(arbitrateSpeech(bad,{...evidence,candidate:'不过现在端口设置为 9091。'})?.text,good);
  for(const patch of [{context:''},{previous:'前文已编辑。'},{context:prev+prev+good},
    {context:prev+good.replace('9091','9092')},{context:prev+good+'再重启'},
    {context:prev+'不要修改，'+good},{candidate:'客户端的端口设置为 9091。'},
    {heard:'新的端口设置为 8091。'}]) assert.notEqual(arbitrateSpeech(bad,{...evidence,...patch})?.decision,'host');
  for(const source of ['客户端的端口设置为 9091。','API 端口设置为 9091。','不要改端口设置为 9091。','“'+bad+'”'])
    assert.notEqual(arbitrateSpeech(source,evidence)?.decision,'host');
  assert.equal(arbitrateSpeech(bad,evidence,{autoFixTypos:false}),undefined);
  assert.equal(arbitrateSpeech('蜂鸟的端口设置为 9091。',{...evidence,candidate:'蜂鸟的端口设置为 9091。'}),undefined);
});

test('受保护的技术名称保留原样，同一句可独立恢复经精修确认的动词',()=>{
  const a='通过 WebSocket 便利双向连接。', b='通过 WebSocket 建立双向连接。';
  const p={candidate:'通过 web soc 便利双向连。',heard:b};
  assert.equal(arbitrateSpeech(a,p)?.text,b);
  for (const heard of ['通过 WebSQL 建立双向连接。','不要通过 WebSocket 建立双向连接。',b+'另加 5 秒。',''])
    assert.equal(arbitrateSpeech(a,{...p,heard}),undefined);
  assert.equal(arbitrateSpeech(a,{...p,previous:'请保留原文。'}),undefined);
  assert.equal(arbitrateSpeech('“'+a+'”',p),undefined);
});

test('禁止执行的指代修正要求两份候选一致，绝不改写真实启动操作',()=>{
  const a='请勿操作，请不要执行启动提到的指令。', b=a.replace('启动','其中');
  const p={candidate:b,heard:b};
  assert.equal(arbitrateSpeech(a,p)?.text,b);
  assert.equal(arbitrateSpeech(a,{...p,heard:a}),undefined);
  for(const s of ['不要执行启动脚本。','禁止执行启动命令。','请执行启动提到的指令。','如果关闭服务，不要执行启动提到的操作。','逐字输入不要执行启动提到的操作。']){
    const c=s.replace('启动','其中');
    assert.equal(arbitrateSpeech(s,{candidate:c,heard:c}),undefined);
  }
  for(const q of [b.replace('不要','需要'),b+'删除备份。',b.replace('指令','3 个指令')])
    assert.equal(arbitrateSpeech(a,{candidate:q,heard:q}),undefined);
});

test('前后文修复只作用于连续短语，保留引用、空行、条件和标点偏好',()=>{
  const l={raw:'试试在特别安静',text:'试试，再特别安静的。',audioEndMs:5960};
  const r={text:'环境下能否使用。',log:{gap:832},audioStartMs:6000};
  assert.equal(adjacentRepair(l,r).replacement,'试试在特别安静的环境下能否使用。');
  assert.equal(adjacentRepair(l,{...r,log:{gap:4000}}),undefined);
  assert.equal(adjacentRepair(l,r,{autoPunctuation:false}),undefined);
  assert.equal(adjacentRepair({...l,raw:'我要再特别安静'},r),undefined);
  const input='系统也能够。尽可能地准确的识别用户语音。保留已经转写的完成的文字。并且按照要求处理。';
  assert.equal(finishPhoneText(input,[]),'系统也能够尽可能准确地识别用户语音。保留已经转写完成的文字，并且按照要求处理。');
  assert.equal(finishPhoneText('“'+input+'”',[]),'“'+input+'”');
  assert.equal(finishPhoneText(input,[],{autoClean:false,autoFormat:false}),input);
  assert.match(finishPhoneText(input,[],{autoPunctuation:false}),/能够。尽可能/);
  assert.match(finishPhoneText('系统能够。\n\n尽量保留。',[]),/能够。\n\n/);
  assert.match(finishPhoneText('我自己完成的工作需要保留。',[]),/自己完成的/);
});

function unit(text,decode,seconds=1,props={}) {
  const run=Object.assign(decode||(()=>Promise.resolve('')),{busy:()=>false});
  const controller=new AbortController();
  const context=contextSource({decode:run},controller.signal,[]);
  context.push(new Float32Array(16000*seconds).fill(.1));
  return {contextSource:context,review:{deadline:performance.now()+5200,...props},
    acousticCheck:()=>text,finish:()=>[{type:'replace',text}],refine:()=>text,
    pushPcm16(){},close(){controller.abort();context.clear();}};
}
test('跨段音频按连接隔离且最长九秒，忙碌、长段、过期、跳号、撤销时跳过',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  assert.equal(contextReason(prev,bad,bad),'host');
  assert.equal(contextReason(prev,good,good),undefined);
  assert.equal(contextReason(prev,'重试间隔为5秒','重试间隔为5秒'),undefined);
  let count=0;
  const ctx=createContextReview();
  const check=(id,seconds=5,props={},busy=false)=>ctx.check(id,unit(bad,async audio=>{
    count++;
    assert.ok(audio.length<=9*16000);
    return prev+good;
  },seconds,props),bad,bad,busy);
  await ctx.check(1,unit(prev,null,5),prev,prev);
  assert.equal((await check(2)).contextReplay,prev+good);
  assert.equal((await check(3,3,{},true)).contextState,'busy');
  assert.equal((await check(4,3,{deadline:performance.now()+300})).contextState,'budget');
  assert.deepEqual(await check(5,8),{});
  await check(6);
  await check(8);
  t.mock.timers.tick(15000);
  await check(9);
  ctx.reset();
  await check(10);
  ctx.stop();
  await check(11);
  assert.equal(count,1);
});
test('可选复听超时、推理失败不替换原结果，释放临时音频',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const ctx=createContextReview();
  await ctx.check(1,unit(prev),prev,prev);
  let release,pcm;
  const pending=ctx.check(2,unit(bad,input=>new Promise(ok=>{release=ok;pcm=input;})),bad,bad);
  t.mock.timers.tick(2300);
  assert.equal((await pending).contextState,'expired');
  release('迟到');
  await flush();
  assert.ok(pcm.every(n=>n===0));
  const result=await ctx.check(3,unit(bad,()=>Promise.reject(Error('test'))),bad,bad);
  assert.equal(result.contextState,'unavailable');
  ctx.stop();
});

test('真实复核通道结束时立即中断可选复听，不阻塞最终答复、不重复写入',async()=>{
  const replies=[];
  let release;
  const pipe=phoneVerification(unit(prev),()=>unit(bad,()=>new Promise(resolve=>{release=resolve;})),
    m=>replies.push(m),()=>true);
  for(const n of [1,2]){
    await pipe.push(Buffer.from([n,0,0,0,1,2]));
    await pipe.push(Buffer.from([n,0,0,0]));
    await flush();
  }
  assert.equal(typeof release,'function');
  await pipe.finish();
  release('太迟');
  await flush();
  assert.deepEqual(replies.map(r=>r.text),[prev,bad]);
  assert.equal(replies[1].contextReplay,undefined);
  pipe.close();
});

test('复听对照只汇总采用电脑稿但独立复听支持手机的段号，不包含正文',()=>{
  const part={phone:'打开打印预览。',computer:'打开音频预览。',accepted:'打开音频预览。',outcome:'success'};
  const segments=[part,{...part,accepted:part.phone},{...part,outcome:'fallback'},{...part,filter:'cut'}].map((p,i)=>({...p,frame:i+1}));
  const report=compareSpeechTest({segments},segments.map(r=>({frame:r.frame,text:r.phone})));
  assert.deepEqual(report.summary.conflicts,[1]);
  assert.ok(!JSON.stringify(report.summary).includes('预览'));
});

test('离线对照使用真实录音入口的相同规则，统计不包含语音正文',async()=>{
  const sample={segments:[{frame:1,phone:prev,computer:prev,heard:prev},
    {frame:2,phone:bad,computer:evidence.candidate,heard:evidence.heard,context:evidence.context},
    {frame:3,phone:'重试间隔为 200 毫秒',computer:'从时间隔为 200 毫秒',heard:'从时间隔为200毫秒'}]};
  const r=await replaySpeechSample(sample);
  assert.ok(r.text.includes(good.slice(0,-1)));
  assert.ok(r.text.includes('重试间隔'));
  assert.equal(r.review.votes.context,1);
  assert.equal(r.review.votes.protected,1);
  // 固定测试时间，避免当前毫秒时间戳恰好包含样本端口 9091。
  const diag=diagnosticRecord({capture:{review:{...r.review,secret:good},segmentLog:[...r.log,{frame:4,contextState:bad,vote:bad}]}}, Date.UTC(2026, 0, 1));
  const report=diagnosticText(diag);
  assert.match(report,/跨段复听/);
  assert.match(report,/拦截可能误改/);
  assert.doesNotMatch(JSON.stringify(diag)+report,/9091|从时间隔|容器部署/);
});
