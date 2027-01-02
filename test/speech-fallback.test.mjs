import test from 'node:test';
import assert from 'node:assert/strict';
import {replaySpeechSample} from '../lib/speech-regression.mjs';
import {phoneVerification} from '../lib/speech-phone.mjs';
import {serialDecode} from '../lib/speech-refine.mjs';
import {parseSpeechTest} from '../lib/speech-test.mjs';
import {testPacket} from './fixtures/speech-packet.mjs';
import {recoverPhoneEnding} from '../public/speech-recovery.js';
import {adjacentRepair,spellingRestart,consensusPhrases} from '../public/speech-consensus.js';
import {finishPhoneText,backgroundTailPair,needsPriorityReview} from '../public/phone-speech.js';

const turn=(text,at=0,extra={})=>({text,raw:text,computer:text,log:{frame:1+at,gap:480,boundary:'pause',duration:1500},
  audioStartMs:at*1500,audioEndMs:at*1500+1500,outcome:'skipped',...extra});
const compact=s=>s.replace(/[\s。，,.]/g,'');
const paired=async (phone,computer,outcome='skipped')=>replaySpeechSample({segments:[
  {frame:1,phone,computer,heard:computer,start:0,end:2800,outcome}
]});

test('降级时保护手机完整名词、尾字、否定和技术名称，完整复核仍可修正',async()=>{
  for(const [a,b] of [['找到聊天项目','找到聊天项'],['后端使用 Python 开发','末端使用 Python 开发'],
    ['只下载，不要安装','只下载，然后安装'],['通过 WebSocket 建立连接','通过 Web SQL 建立连接']]){
    for(const reason of ['skipped','fallback','timeout']) {
      const r=await paired(a,b,reason);
      assert.equal(compact(r.text),compact(a));
      if(reason!=='timeout')assert.equal(r.log[0].decision,'draft');
    }
  }
  assert.match((await paired('连接超市时间调整为 35 秒','连接超时时间调整为 35 秒','success')).text,/超时时间/);
});

test('关键字段单字节提示可以打断降级冷却，但不给普通片段插队',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let time=0;t.mock.method(performance,'now',()=>time);
  const out=[];
  const create=()=>({review:{},pushPcm16(){},finish:()=>[{type:'replace',text:'预览'}],acousticCheck(){},
    refine(){return out.length<2?new Promise(()=>{}):'精修';},close(){}});
  const pipe=phoneVerification(create(),create,m=>out.push(m),()=>true);
  for(let i=1;i<=5;i++) {
    await pipe.push(Buffer.from([i,0,0,0,1,2]));
    await pipe.push(Buffer.from(i===3||i===4?[i,0,0,0,126]:[i,0,0,0]));
    if(i<=2){time+=5200;t.mock.timers.tick(5200);}
    await new Promise(resolve=>setImmediate(resolve));
  }
  await pipe.finish();
  assert.deepEqual(out.map(r=>r.text),['预览','预览','精修','精修','精修']);
  assert.equal(out.filter(r=>r.skipped).length,2);
  assert.ok(needsPriorityReview('当前版本是 4.2.16'));
  assert.ok(needsPriorityReview('前端使用 TypeScript'));
  assert.ok(!needsPriorityReview('稍等一下，我再想想'));
  pipe.close();
});

test('重要字段优先于期限接近的普通片段，逾期任务不会挤掉其他任务',async()=>{
  let release;
  const order=[];
  const run=serialDecode(async ([id])=>{order.push(id);if(id===1)await new Promise(r=>{release=r;});return 'ok';},()=>0);
  const work=[run([1]),run([2],[],null,{deadline:4500}),run([3],[],null,{deadline:5100,priority:true})];
  release();await Promise.all(work);
  assert.deepEqual(order,[1,3,2]);
});

test('相邻端口改口必须有重读、独立确认和同一字段，不折叠端口列表',()=>{
  const a=turn('服务端口设为 41080。');
  const b=turn('41081。',1,{raw:'啊四一零八幺'});
  assert.equal(adjacentRepair(a,b)?.replacement,'服务端口设为 41081。');
  for(const x of [{raw:'41081'},{raw:'啊四一零八二'},{computer:'41080'},{audioStartMs:2000}])
    assert.equal(adjacentRepair(a,{...b,...x}),undefined);
  for (const text of ['两个端口设为 41080。','备用端口设为 41080。','不要把端口设为 41080。'])
    assert.equal(adjacentRepair(turn(text),b),undefined);
  assert.equal(adjacentRepair(a,b,{normalizeNumbers:false}),undefined);
});

test('最大重置次数只在间隔、单位和数值交叉核实后纠正',()=>{
  const source='同事间隔设置为 350 毫秒，最大重置次数为五次。';
  const heard='重试间隔设置为 350 毫秒，最大重试次数为 5 次。';
  assert.match(consensusPhrases(source,{heard,computer:heard}).text,/最大重试次数/);
  assert.match(consensusPhrases(source,{heard,computer:heard.replace('最大','最大大')}).text,/最大重试次数/);
  assert.match(consensusPhrases(source,{heard,computer:heard.replace('5 次','6 次')}).text,/最大重置次数/);
  for (const sample of [heard.replace('5 次','4 次'),heard.replace('毫秒','秒'),'重试间隔为 200 毫秒，最大重试次数为 5 次。'])
    assert.match(consensusPhrases(source,{heard:sample,computer:sample}).text,/最大重置次数/);
  assert.match(consensusPhrases('最大重置次数为五次。',{heard,computer:heard}).text,/重置/);
});

test('英文多次重读依赖最后的清楚拼写和后文语境，保护真实名称与手改',()=>{
  const rows=['这里为什么还使用 Web Socer？','Web so.','Web web SQL。','旧版本需要保存本地数据。'];
  const parts=new Map(rows.map((s,i)=>[i+1,turn(s,i)]));
  const repair=spellingRestart(parts,3);
  assert.equal(repair?.replacement,'这里为什么还使用 Web SQL？');
  const draft=rows.join('\n');
  const apply=text=>finishPhoneText(text,[{repair,row:{}}]);
  assert.equal(apply(draft).includes('Web so.'),false);
  assert.match(apply(draft.replace('Web so.','Web GL。')),/Web GL/);
  assert.equal(spellingRestart(parts,3,{autoClean:false}),undefined);
  for(const [id,value] of [[1,'为什么使用 WebSocket？'],[2,'不要搜 Web SQL'],[2,'Web API'],[3,'web sq'],[4,'客户端建立实时连接。']]){
    const copy=new Map(parts);copy.set(id,turn(value,id-1));
    assert.equal(spellingRestart(copy,3),undefined);
  }
});

test('明确的连续拼写可合并，Java 和 JavaScript 仍是两个不同的名称',()=>{
  const rows=new Map([[1,turn('前端使用 TypeS。')],[2,turn('TypeScr。',1)],[3,turn('TypeScript。',2,{heard:'Type Script'})]]);
  assert.equal(spellingRestart(rows,3)?.replacement,'前端使用 TypeScript。');
  rows.set(1,turn('前端使用 Java。'));
  rows.set(2,turn('JavaScr。',1));
  rows.set(3,turn('JavaScript。',2,{heard:'Java Script'}));
  assert.equal(spellingRestart(rows,3),undefined);
});

test('跨段重启只丢弃未完成的同一陈述，保留条件、范围、不同对象与重复强调',()=>{
  const a=turn('我并没有结束本次的。');
  const b=turn('我并没有结束本次的录音。',1);
  assert.equal(adjacentRepair(a,b)?.replacement,b.text);
  for(const other of ['我们并没有结束本次的录音。','我已经结束本次的录音。','我并没有结束本次的操作。'])
    assert.equal(adjacentRepair(a,turn(other,1)),undefined);
  const l=turn('接下来我们可以，接下来可以怎么去？'), r=turn('接下来可以怎么安排明天的行程？',1);
  assert.equal(adjacentRepair(l,r)?.replacement,r.text);
  assert.equal(adjacentRepair(r,turn(r.text,2)),undefined);
  const t=turn('我找到了一个工具办公。'), u=turn('找到了一个办公工具。',1);
  assert.equal(adjacentRepair(t,u)?.replacement,'我找到了一个办公工具。');
  assert.equal(adjacentRepair(t,turn('找到了一个开发工具。',1)),undefined);
});

test('句尾恢复要求原声和唯一锚点同时支持',()=>{
  const x='图标保持原来的颜。';
  assert.equal(recoverPhoneEnding(x,'保持原来的颜色'),x.replace('颜','颜色'));
  assert.equal(recoverPhoneEnding(x,'改用其他颜色'),x);
  assert.equal(recoverPhoneEnding(x,'保持原来的颜色不变'),x);
  assert.equal(recoverPhoneEnding('打开聊天项','打开聊天项目'),'打开聊天项目');
});

test('末尾两个旁白都要有独立停顿证据，保护主讲人回答、参数和操作',()=>{
  const a=turn('然后他们走到。'), b=turn('因为大家都。',1);
  b.log.boundary='stop';
  const proofs=[1,2].map(frame=>({frame,detail:'pausePair',reason:'tail',confirmed:true,shortCheck:true,
    windows:5,anchors:2,min:-40,max:124,backgroundMatch:390,gap:2200}));
  const run=(first=a,last=b,p=proofs,previous='介绍完毕。')=>backgroundTailPair(previous,first,last,p);
  assert.equal(run(),true);
  for (const text of ['没有。','好的。','请停止。','不需要。','然后删除文件。','端口是 123。','我不想。','所以不要。','然后呢？']) {
    assert.equal(run(a,{...b,text,raw:text}),false);
    assert.equal(run({...a,heard:text}),false);
  }
  for(const veto of [{confirmed:false},{anchors:1},{max:371},{backgroundMatch:126},{windows:4}])
    assert.equal(run(a,b,[proofs[0],{...proofs[1],...veto}]),false);
  assert.equal(run(a,b,proofs,'现在可以吗？'),false);
  assert.equal(run(a,{...b,log:{...b.log,boundary:'pause'}}),false);
});

test('超过 32 段的测试录音保留前段停顿和切分类型',async()=>{
  const parts=Array.from({length:40},(_,i)=>[i+1,{audioStartMs:i*128,audioEndMs:(i+1)*128,
    raw:'嗯',text:'嗯',log:{gap:i*32,boundary:'pause'}}]);
  const pcm=Buffer.alloc(40*128*32);
  const body=Buffer.from(await testPacket([pcm],pcm.length,false,parts).arrayBuffer());
  const s=parseSpeechTest(body);
  assert.equal(s.segments[1].gap,32);
  assert.equal(s.segments[1].boundary,'pause');
  assert.equal(s.segments.length,40);
});
