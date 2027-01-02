import {test} from 'node:test';
import assert from 'node:assert/strict';
import {selective,guardDecoder} from './acoustics14.mjs';
import {signature} from '../v13/acoustics13.mjs';
const pcm=Buffer.alloc(16000*2*5,68);
const parts=Array.from({length:5},(_,i)=>({start:i*1000,end:i*1000+1000,text:'词义的判断'}));
const all=[3,1,1,2,4].map(i=>({i}));
test('Empty and invalid schedules never open a decoder',async()=>{
  let count=0;
  for(const [p,plan] of [[parts,[]],[parts,[{i:7},{i:-1},{}]],[[parts[1],parts[0]],all],[parts,null],[[{start:NaN,end:700}],[{i:0}]]]){
    const result=await selective(p,pcm,plan,async()=>{count++});
    assert.deepEqual(result.acoustic,[]);
  }
  assert.equal(count,0);
});
test('Preserve original segment ID and consume only the requested duration',async()=>{
  const out=await selective(parts,pcm,all,async()=> '听写结果',{audioMs:2000});
  assert.equal(out.consumedMs,2000);
  assert.deepEqual(out.acoustic.map(p=>p.i),[3,1]);
  assert.equal(out.acoustic[0].id,signature(pcm,48000,64000));
  assert.deepEqual(out.acoustic[1].heard,['听写结果','听写结果']);
});
test('Honour three-interval ceiling and discard partial hypotheses',async()=>{
  const out=await selective(parts,pcm,[3,2,1,0].map(i=>({i})),async()=> '输入结果');
  assert.equal(out.attempted,3);
  let n=0;
  const failed=await selective(parts,pcm,all,async()=>{if(++n===2)throw Error();return '假设'});
  assert.deepEqual(failed.acoustic,[]);
  assert.equal(n,2);
});
test('Return early, reject overlapping work, then release safely once native inference resolves',async()=>{
  let resolve;
  const guard=guardDecoder(()=>new Promise(r=>{resolve=r}));
  const out=await selective(parts,pcm,all,guard.run,{budgetMs:50});
  assert.deepEqual(out.acoustic,[]);
  assert.ok(out.timedOut);
  assert.equal(guard.busy(),true);
  await assert.rejects(guard.run(new Float32Array(1)),/busy/);
  resolve('过期的转写');
  await guard.drain();
  assert.equal(guard.busy(),false);
});
test('Cancelled follow-up never schedules a second request',async()=>{
  const ctrl=new AbortController();
  let n=0;
  const out=await selective(parts,pcm,all,async()=>{n++;ctrl.abort();return '旧的输入'},{signal:ctrl.signal});
  assert.equal(n,1);
  assert.deepEqual(out.acoustic,[]);
});
test('A rejection clears the busy state',async()=>{
  const guard=guardDecoder(async()=>{throw Error('invalid decode')});
  await assert.rejects(guard.run([]),/invalid/);
  await guard.drain();
  assert.equal(guard.busy(),false);
});
