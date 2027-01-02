import test from 'node:test';
import assert from 'node:assert/strict';
import {arbitrateSpeech,needsHostContext,retrySeries} from '../public/speech-arbitration.js';
import {adjacentRepair} from '../public/speech-consensus.js';
import {isolatedTail,finishPhoneText} from '../public/phone-speech.js';
import {createContextReview,contextSource} from '../lib/speech-context.mjs';
import {replaySpeechSample} from '../lib/speech-regression.mjs';

const part=(text,start,changes={})=>({text,raw:text,heard:text,proposal:text,outcome:'success',
  audioStartMs:start,audioEndMs:start+3000,log:{gap:660,boundary:'pause'},...changes});

test('协议名要有完整句子的两路证据，存储、引用、条件和操作受保护',()=>{
  const src='客户端采用 websql 建立双向连接，还可以部署服务。';
  const listen=(s,raw='Web Socket',draft='web socol',opts={})=>arbitrateSpeech(s,{
    heard:s.replace('websql',raw),candidate:s.replace('websql',draft)},opts);
  assert.equal(listen(src)?.text,src.replace('websql','WebSocket'));
  for (const other of ['采用 websql 打开数据库。','本地存储。'+src,'请保留原文，'+src,'如果'+src,
    '“'+src+'”','用了 websql。'+src]) assert.notEqual(listen(other)?.decision,'protocol');
  assert.notEqual(listen(src,'WebSocket','websql')?.decision,'protocol');
  assert.notEqual(listen(src,'WebSockets','web socol',{autoFixTypos:false})?.decision,'protocol');
  const heard=src.replace('websql','WebSocket');
  for (const change of ['改成 '+heard,heard.replace('客户端','服务端'),heard.replace('部署','停止'),heard+'等3秒'])
    assert.notEqual(arbitrateSpeech(src,{heard,candidate:change})?.decision,'protocol');
});

test('端口归属使用语音复听与上下文两次证据，拒绝更换端口和已命名的设备',()=>{
  const source='我去了端口设为 9123。', prev='应用完成了部署。';
  const correct='服务器的端口设为 9123。';
  const votes={candidate:correct,heard:'服务器的端口设为九一二三。',previous:prev,context:prev+correct};
  assert.equal(needsHostContext('我去了端口设为九一二三'),true);
  assert.equal(arbitrateSpeech(source,votes)?.text,correct);
  for(const context of ['',prev+'网关的端口设为 9123。',prev+correct.replace('9123','9124'),prev+'不要'+correct])
    assert.notEqual(arbitrateSpeech(source,{...votes,context})?.text,correct);
  assert.notEqual(arbitrateSpeech('路由器的端口设为 9123。',votes)?.text,correct);
});

test('长技术句只借出最后四秒，和下一句在同一预算内复听，超时与断帧不拼接',async()=>{
  const review=createContextReview();
  const long='前面的内容已经说完。应用完成了部署。', next='服务器的端口设置为 1080。';
  let input;
  function unit(heard,seconds){
    const decode=Object.assign(async pcm=>{input=pcm;assert.equal(pcm[0],7);assert.equal(pcm[4*16000-1],10);
      assert.equal(pcm[4*16000],1);return long+next;},{busy:()=>false});
    const src=contextSource({decode},new AbortController().signal,[]);
    for(let i=1;i<=seconds;i++) src.push(new Float32Array(16000).fill(i));
    return {contextSource:src,acousticCheck:()=>heard,numericCheck:()=>'1080',
      review:{deadline:performance.now()+5000,hostHint:true}};
  }
  try {
    await review.check(1,unit(long,10),long,long);
    const checked=await review.check(2,unit(next,3),next,next);
    assert.equal(checked.contextState,'host');
    assert.equal(input.length,7*16000);
    assert.ok(input.every(n=>n===0));
    await review.check(3,unit(long,10),long,long);
    assert.deepEqual(await review.check(5,unit(next,3),next,next),{});
  } finally {review.stop();}
});

test('次数和间隔可互相印证，数字或方向不一致时不改写',()=>{
  const prev='重试间隔为 310 毫秒。',src='最大重事次数为六次。';
  const ev={priorField:prev,heard:'最大尝试次数为六次。',candidate:'最大虫事次数为六。'};
  assert.equal(arbitrateSpeech(src,ev)?.text,'最大重试次数为六次。');
  for (const opts of [{priorField:'录屏间隔为 310 毫秒。'},{heard:'最大尝试次数为七次。'},
    {candidate:'最大虫事次数为 16。'},{candidate:'不要重试六次。'}])
    assert.notEqual(arbitrateSpeech(src,{...ev,...opts})?.decision,'retry');
  assert.notEqual(arbitrateSpeech('最大尝试次数为六次。',ev)?.decision,'retry');
  const a=part('请求超时为 15 秒。',0),b=part('同时间隔为四百毫秒。',3420);
  const c=part('最大重试次数为五次。',7500);
  assert.equal(retrySeries(a,b,c)?.replacement,'重试间隔为四百毫秒。'+c.text);
  for(const row of [part('最大尝试次数为五次。',7500),{...c,heard:'最大重试次数为四次。'},
    {...c,audioStartMs:9980},{...c,outcome:'timeout'}]) assert.equal(retrySeries(a,b,row),undefined);
  assert.equal(retrySeries(a,{...b,raw:'同时间隔为四百秒。'},c),undefined);
  assert.equal(retrySeries(part('请检查。',0),b,c),undefined);
  const broken=part(src,7500,{heard:ev.heard,proposal:ev.candidate});
  assert.equal(retrySeries(a,b,broken)?.replacement,'重试间隔为四百毫秒。最大重试次数为六次。');
  for(const props of [{proposal:'最大虫事次数为十六。'},{proposal:ev.heard},{raw:'最大尝试次数为六次。'}])
    assert.equal(retrySeries(a,b,{...broken,...props}),undefined);
});
test('未完成的否定陈述只合并同一主语、动作和范围的重读，保留完整指令',()=>{
  const a=part('但我们还没有接受本轮的。',0,{proposal:'但我们还没有结束本轮的。'});
  const b=part('但我们还没有结束本轮测试。',3200);
  assert.equal(adjacentRepair(a,b)?.replacement,b.text);
  for (const p of [{...a,proposal:a.text},{...a,heard:'但我们已经结束本轮的。'},
    part('但我们还没有结束本轮的听写。',0),part('但我们没有删除本轮的。',0)])
    assert.equal(adjacentRepair(p,b),undefined);
  for(const v of ['但我们已经结束本轮测试。','但我们还没有开始本轮测试。','但我还没有结束本轮测试。',
    '但我们还没有结束这次测试。','但我们还没有结束本轮测试？'])
    assert.equal(adjacentRepair(a,part(v,3200)),undefined);
  assert.equal(adjacentRepair(a,b,{autoClean:false}),undefined);
  assert.equal(adjacentRepair(a,{...b,audioStartMs:6200}),undefined);
  const input=a.text+b.text;
  assert.equal(finishPhoneText(input+input,[{left:a.text,right:b.text,repair:adjacentRepair(a,b),row:{}}]),
    input+input);
});

test('跨段续说的修饰语只保留一次，不移除不同修饰语或已说完的动作',()=>{
  const a=part('我们希望系统自动的。',0,{heard:'我们希望系统自动地输。'});
  const b=part('自动地输入文本。',3300,{raw:'自动的输入文本'});
  assert.equal(adjacentRepair(a,b)?.replacement,'我们希望系统自动地输入文本。');
  for(const v of [part('手动地输入文本。',3300),part('自动地删除文件。',3300),
    {...b,raw:'请自动地输入文本。'},{...b,heard:'自动地输入文字。'}])
    assert.equal(adjacentRepair(a,v),undefined);
  assert.equal(adjacentRepair(part('我希望系统自动地保存文件。',0),b),undefined);
  assert.equal(adjacentRepair(part('我们希望系统自动地输出。',0),b),undefined);
});

test('低音量强制切段只衔接未完的情态动词，原有问题与自然停顿不动',()=>{
  const left=part('请告诉我下一步需要。',0,{log:{boundary:'valley'}});
  const right=part('怎样操作？',3000,{log:{gap:0}});
  assert.equal(adjacentRepair(left,right)?.replacement,'请告诉我下一步需要怎样操作？');
  assert.equal(adjacentRepair({...left,text:'下一步需要？'},right),undefined);
  assert.equal(adjacentRepair({...left,log:{boundary:'pause'}},right),undefined);
  assert.equal(adjacentRepair(left,{...right,log:{gap:1200}}),undefined);
  assert.equal(adjacentRepair(left,{...right,outcome:'timeout'}),undefined);
});

const proof={frame:3,reason:'tail',detail:'endVoice',confirmed:true,windows:4,gap:1140,
  anchors:1,min:-214,max:-65,backgroundMatch:680};
const short=part('刚才没。',4500,{raw:'现在没',log:{boundary:'stop',duration:704}});
test('停止时不足一秒的背景残句须四次比对，短答、疑问、指令、同意和数字保留',()=>{
  const omit=(p={},e={},before='今天的试验已经完成。')=>isolatedTail({...short,...p},{...proof,...e},before);
  assert.equal(omit(),true);
  for(const e of [{max:1},{backgroundMatch:560},{windows:3},{anchors:0},{gap:512},{confirmed:false},{min:NaN}])
    assert.equal(omit({},e),false);
  for(const reply of ['还没有。','没问题。','不要。','取消。','继续吧。','第二次。','我没说。','刚才没？','然后没了。'])
    assert.equal(omit({text:reply,heard:reply}),false);
  assert.equal(omit({outcome:'timeout'}),false);
  assert.equal(omit({log:{boundary:'pause',duration:700}}),false);
  assert.equal(omit({raw:'刚才没。'}),false);
  assert.equal(omit({},{} ,'刚才听到了吗？'),false);
  assert.equal(omit({},{} ,'请完整保留原文。'),false);
});

test('有空分段时只在录音末尾应用背景判断，继续讲话不删除中间片段',async()=>{
  const run=async(more)=>{
    const data=[['这是开场。',1,0],['刚才没。',3,4500],...(more?[['我继续说话。',4,5800]]:[])];
    const segments=data.map(([text,frame,start])=>({frame,start,end:start+(frame===3?704:3000),
      phone:frame===3?'现在没':text,heard:text,computer:text,outcome:'success'}));
    const sample={segments,stats:{capture:{speakerCheck:true,speakerFiltered:0,speakerLog:[proof],
      segmentLog:segments.map(p=>({frame:p.frame,gap:1140,boundary:p.frame===3?'stop':'pause'}))}}};
    return replaySpeechSample(sample);
  };
  assert.deepEqual((await run(false)).omitted,[3]);
  assert.deepEqual((await run(true)).omitted,[]);
});
