import test from 'node:test';
import assert from 'node:assert/strict';
import {plan,recheck} from './bridge10.mjs';

const pair=[{text:'我刚才说',start:0,end:1150},{text:'我刚才说今天下雨',start:1630,end:4900}];
const pcm=Buffer.alloc(4900*32,3);
test('prioritizes similar partial takes, limits scope and binds the waveform and texts',()=>{
  const [entry]=plan(pair,pcm);
  assert.equal(entry.i,0);
  assert.deepEqual(entry.ranges,[0,18400,26080,78400]);
  assert.notEqual(plan(pair,Buffer.alloc(pcm.length,7))[0].id,entry.id);
  assert.notEqual(plan([{...pair[0],text:'我刚才说啊'},pair[1]],pcm)[0].id,entry.id);
  assert.equal(plan(pair,pcm,0).length,0);
});
test('invalid timeline, too long a gap or a complete question does not ask for ASR',()=>{
  for(const bad of [{start:-1},{start:1200},{end:NaN},{start:1200,end:5500}])
    assert.equal(plan([{...pair[0],...bad},pair[1]],pcm).length,0);
  assert.equal(plan([pair[0],{...pair[1],start:3800}],pcm).length,0);
  assert.equal(plan([{text:'为什么？',start:0,end:1400},pair[1]],pcm).length,0);
});
test('unrelated short pause does not invoke expensive re-decoding',()=>{
  assert.equal(plan([{text:'现在准备吃饭',start:0,end:1400},pair[1]],pcm).length,0);
});
test('re-decodes the two sides with compact silence, never alters caller audio',async()=>{
  let x;
  const {rows}=await recheck(pair,pcm,async signal=>{
    x=signal;
    assert.equal(signal.length,18400+2400+52320);
    assert.ok(signal[0]>0 && signal.at(-1)>0 && signal[18500]===0);
    return '我刚才说今天下雨';
  });
  assert.equal(rows[0].heard,'我刚才说今天下雨');
  assert.ok(x.every(v=>v===0));
  assert.equal(pcm[0],3);
});
test('budget, errors, cancellation and late results',async()=>{
  const bad=()=>{throw Error('ASR unavailable')};
  assert.ok((await recheck(pair,pcm,bad)).rows[0].failed);
  assert.equal((await recheck(pair,pcm,bad,{budgetMs:0})).rows.length,0);
  assert.equal((await recheck(pair,pcm,bad,{signal:AbortSignal.abort()})).rows.length,0);
  const slow=()=>new Promise(resolve=>setTimeout(()=>resolve('late'),30));
  const {rows}=await recheck(pair,pcm,slow,{budgetMs:5});
  assert.equal(rows[0].timeout,true);
  assert.equal(rows[0].heard,undefined);
});
