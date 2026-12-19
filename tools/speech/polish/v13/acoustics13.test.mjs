import {test} from 'node:test';
import assert from 'node:assert/strict';
import {alternatives,signature} from './acoustics13.mjs';
const signal=Buffer.alloc(32000,0x23);
const parts=[{text:'甲乙',start:20,end:900}];
test('Two views from the same interval, no draft given to ASR',async()=>{
  const samples=[];
  const response=await alternatives(parts,signal,x=>{
    assert(x instanceof Float32Array);
    assert(x.some(y=>y>0));
    samples.push(x);
    return '  甲已 ';
  });
  assert.equal(response.acoustic.length,1);
  assert.equal(response.acoustic[0].id,signature(signal,320,14400));
  assert.deepEqual(response.acoustic[0].heard,['甲已','甲已']);
  assert.notEqual(samples[0].length,samples[1].length);
  assert(samples.every(x=>x.every(y=>!y)));
  assert(signal.every(x=>x===0x23));
});
test('Invalid timeline, malformed PCM or cancellation never dispatches',async()=>{
  const ctrl=new AbortController();
  ctrl.abort();
  let calls=0;
  for(const [a,b,opt] of [[parts,signal,{signal:ctrl.signal}],[parts,signal.subarray(1),{}],
       [[{start:0,end:2000}],signal,{}],[parts,signal,{budgetMs:-1}],[parts,signal,{limit:0}]]){
    const r=await alternatives(a,b,()=>{calls++},opt);
    assert.deepEqual(r.acoustic,[]);
  }
  assert.equal(calls,0);
});
test('Late result is not retained and input is cleared after decoder releases it', async()=>{
  let finish,received,calls=0;
  const p=await alternatives(parts,signal,x=>{received=x;calls++;return new Promise(res=>{finish=res})},{budgetMs:80});
  assert.equal(calls,1);
  assert.equal(p.acoustic.length,0);
  assert(received.some(y=>y));
  finish('未确认的信息');
  await new Promise(r=>setImmediate(r));
  assert(received.every(y=>!y));
  assert.equal(p.acoustic.length,0);
});
test('A single result or decoder error is insufficient',async()=>{
  let i=0;
  const r=await alternatives(parts,signal,()=>{if(i++)throw Error('cancel');return '甲乙'});
  assert.deepEqual(r.acoustic,[]);
});
