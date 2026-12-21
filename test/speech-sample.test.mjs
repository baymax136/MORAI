import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { testPacket } from './fixtures/speech-packet.mjs';
import { compareSpeechTest, parseSpeechTest, replayRanges, speechTestStore, supplementContexts } from '../lib/speech-test.mjs';

function fixture(t,opts={}) {
  const directory=mkdtempSync(join(tmpdir(),'morai-test-voice-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const dataDir=join(directory,'profile');
  return { directory,dataDir,store:speechTestStore({directory,dataDir,...opts}) };
}
async function packet(start=1000,end=2000) {
  const chunks=[Buffer.alloc(32000,14),Buffer.alloc(32000,2),Buffer.alloc(192000,38)];
  const parts=new Map([[1,{audioStartMs:start,audioEndMs:end,raw:'手机原始稿',computer:'电脑复核稿',
    text:'校验后的稿件',outcome:'success',log:{guard:'number'},manual:'手动输入的隐私文字'}]]);
  return Buffer.from(await testPacket(chunks,256000,false,parts).arrayBuffer());
}

test('超出留样时长的后一段不带到电脑，统计仅保留允许的字段',async()=>{
  const audio=Buffer.alloc(300*32000);
  const parts=new Map([
    [1,{audioStartMs:0,audioEndMs:9000,raw:'版本号',text:'版本号',log:{}}],
    [2,{audioStartMs:299500,audioEndMs:300100,raw:'超时后说的话',log:{}}]
  ]);
  const timing={duration:300100,typed:'手动输入',capture:{focus:'strong',
    review:{segments:{total:2,success:1},raw:'未授权字段'}}};
  const bytes=Buffer.from(await testPacket([audio],audio.length,true,parts,timing).arrayBuffer());
  const sample=parseSpeechTest(bytes);
  assert.equal(sample.truncated,true);
  assert.equal(sample.duration,300000);
  assert.deepEqual(sample.segments.map(row=>row.frame),[1]);
  assert.equal(sample.stats.capture.review.segments.success,1);
  assert.equal(sample.stats.capture.focus,'strong');
  for(const text of ['超时后说的话','手动输入','未授权字段']) assert.ok(!bytes.includes(Buffer.from(text)));
});

test('空闲时只补听未解决的相邻片段，限制次数，报告不发正文，取消后无迟到结果',async()=>{
  const segments=Array.from({length:7},(_,i)=>({
    frame:i+1,start:i*4000,end:i*4000+3200,phone:'我现在端口设置为 9091。',heard:'陌生的端口设置为 9091。'
  }));
  segments[1].context='已在实时复核中完成';
  const sample={segments,pcm:Buffer.alloc(7*4000*32,7)};
  const results=segments.map(({frame})=>({frame,text:'已识别'}));
  const seen=[],ctl=new AbortController();
  await supplementContexts(sample,results,{busy:()=>false,decode(pcm){
    seen.push(pcm);
    return '上下文中的服务器名称';
  }},ctl.signal);
  assert.equal(seen.length,3);
  assert.ok(seen.every(pcm=>pcm.length===5400*32 && pcm.every(x=>x===0)));
  assert.ok(sample.pcm.every(x=>x===7));
  const {summary}=compareSpeechTest(sample,results);
  assert.deepEqual(summary.supplemented,[3,4,5]);
  assert.ok(!JSON.stringify(summary).includes('服务器名称'));
  await supplementContexts(sample,results,{busy:()=>false,decode(){ctl.abort(); return '迟到';}},ctl.signal);
  assert.equal(results[5].context,undefined);
  assert.equal(segments[2].context,undefined);
});

test('单次录音带上降噪前时钟、原稿与复核，自动复听开头及结尾的背景人声',async t=>{
  const seen=[];
  const {directory,dataDir,store}=fixture(t,{decoder:{busy:()=>false,decode:pcm=>{
    seen.push([pcm.length,pcm[0]]);
    return '本地复听稿';
  }}});
  const body=await packet();
  assert.ok(!body.includes(Buffer.from('手动输入')));
  const job=store.save(body);
  await job.completed;
  assert.deepEqual(seen,[[32000,14],[32000,2],[192000,38]]);
  const saved=store.read();
  assert.equal(saved.duration,8000);
  assert.equal(saved.segments[0].phone,'手机原始稿');
  assert.equal(saved.segments[0].computer,'电脑复核稿');
  assert.equal(saved.segments[0].accepted,'校验后的稿件');
  assert.deepEqual(saved.results.map(x=>x.frame),[0,1,0]);
  assert.equal(saved.results[2].text,'本地复听稿');
  assert.equal(saved.report.rows[0].state,'different');
  assert.deepEqual(store.summary(job.id),{total:1,different:1,missing:0,numbers:[],gaps:2});
  assert.equal(store.summary('unknown'),undefined);
  assert.ok(!JSON.stringify(store.summary(job.id)).includes('本地复听稿'));
  assert.equal(saved.pcm[64001],38);
  for (const file of [...readdirSync(directory).filter(f=>f!=='profile').map(f=>join(directory,f)),join(dataDir,'speech-test.local.json')]) {
    const disk=readFileSync(file);
    for(const value of ['手机原始稿','电脑复核稿','本地复听稿',Buffer.alloc(100,38)])
      assert.equal(disk.includes(value),false);
  }
  store.discard('another');
  assert.equal(store.read().id,job.id);
  store.discard(job.id);
  assert.equal(store.read(),undefined);
  assert.equal(store.summary(job.id),undefined);
  assert.deepEqual(readdirSync(directory),['profile']);
  assert.deepEqual(readdirSync(dataDir),[]);
});

test('第二份样本替换旧录音并取消旧复听，已过期样本在重启时清理',async t=>{
  let time=10000, finish, aborted=false;
  const {directory,dataDir,store}=fixture(t,{now:()=>time,decoder:{
    busy:()=>false,decode:(_,signal)=>new Promise(resolve=>{
      finish=resolve;
      signal.addEventListener('abort',()=>{aborted=true; resolve('旧结果');},{once:true});
    })
  }});
  const first=store.save(await packet(0,8000));
  const second=store.save(await packet(0,8000));
  assert.ok(aborted);
  finish('新结果');
  await Promise.all([first.completed,second.completed]);
  assert.equal(store.read().results[0].text,'新结果');
  assert.equal(readdirSync(directory).length,3);
  time+=86400000;
  speechTestStore({directory,dataDir,now:()=>time}).start();
  assert.equal(store.read(),undefined);
  assert.deepEqual(readdirSync(directory),['profile']);
});

test('截断或无效的录音不能破坏上一份样本，复听时长受限',async t=>{
  const {store}=fixture(t);
  const good=await packet();
  const {id}=store.save(good);
  assert.throws(()=>store.save(good.subarray(0,-2)),/不完整/);
  assert.throws(()=>parseSpeechTest(Buffer.alloc(8)),/不完整/);
  assert.throws(()=>parseSpeechTest(null),/不完整/);
  const invalid=await packet(1,9000);
  assert.throws(()=>store.save(invalid),/不完整/);
  assert.equal(store.read().id,id);
  assert.equal(testPacket([Buffer.alloc(1)],2,false,[]),undefined);
  assert.equal(testPacket([],0,false,[]),undefined);
  assert.ok(replayRanges({duration:300000,segments:[]}).every(r=>r.end-r.start<=16000));
  store.discard(id);
});
