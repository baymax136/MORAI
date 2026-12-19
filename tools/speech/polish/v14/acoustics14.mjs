/** The budget covers all selected items together. Never run two decodes on one native session. */
import {existsSync} from 'node:fs';
const {alternatives}=await import(existsSync(new URL('./acoustics13.mjs',import.meta.url))?
    './acoustics13.mjs':'../v13/acoustics13.mjs');
import {performance} from 'node:perf_hooks';

export async function selective(parts, pcm, plan, decode, {signal,budgetMs=3800,audioMs=14500}={}){
  const start=performance.now(),acoustic=[];
  let attempted=0, consumedMs=0, timedOut=false;
  const finish=()=>({acoustic,attempted,consumedMs:Math.round(consumedMs),timedOut,extraMs:Math.round(performance.now()-start)});
  if(!Array.isArray(parts)||!parts.length||parts.length>160||!Array.isArray(plan)||
      !Buffer.isBuffer(pcm)||pcm.length%2||![budgetMs,audioMs].every(x=>Number.isFinite(x)&&x>0)||
      typeof decode!=='function')return finish();
  let end=0;
  for(const p of parts){
    if(!p||![p.start,p.end].every(Number.isFinite)||p.start<0||p.start<end-320||
        p.end<=Math.max(p.start,end)||p.end*32>pcm.length)return finish();
    end=p.end;
  }
  const seen=new Set();
  for(const pick of plan.slice(0,3)){
    const i=pick?.i;
    if(!Number.isInteger(i)||i<0||i>=parts.length||seen.has(i))continue;
    seen.add(i);
    const p=parts[i],duration=p.end-p.start;
    if(duration<450||duration>14500||duration+consumedMs>Math.min(24000,audioMs))continue;
    const left=budgetMs-(performance.now()-start);
    if(signal?.aborted||left<1)break;
    // Avoid starting an extra piece when a similar previous one would exceed the deadline.
    if(attempted && (performance.now()-start)*duration/consumedMs>left*1.15)break;
    attempted++;
    consumedMs+=duration;
    const result=await alternatives([p],pcm,decode,{limit:1,budgetMs:left,signal});
    if(!result.acoustic.length){
      timedOut=!signal?.aborted&&performance.now()-start>=budgetMs-2;
      break;
    }
    acoustic.push({...result.acoustic[0],i});
  }
  return finish();
}

/** Keep an in-flight native job alive past a deadline without submitting another job.
 * Reuse one guard per decoder. Await drain only when shutting down the engine. */
export function guardDecoder(decode){
  let working=null;
  const run=x=>{
    if(working)return Promise.reject(new Error('Decoder is still busy'));
    const task=Promise.resolve().then(()=>decode(x));
    working=task;
    const done=()=>{if(working===task)working=null};
    task.then(done,done);
    return task;
  };
  return {run,busy:()=>working!==null,drain:async()=>{if(working)await working.catch(()=>{})}};
}
