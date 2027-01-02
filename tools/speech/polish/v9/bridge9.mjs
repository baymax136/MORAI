/** In-memory PCM16 (mono, 16 kHz) adapter. Pass the existing ASR decode function.
 * There is no engine, file access or reference transcript in this module.
 */
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {plan as previousPlan} from './bridge.mjs';

const compact=s=>s.replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
function rank(left,right) {
  const a=compact(left.text),b=compact(right.text);
  const gap=right.start-left.end;
  if(gap<0 || gap>2400 || !a || b.length<3 || left.end-left.start<300) return 0;
  let start=0,overlap=0;
  while(start<Math.min(a.length,b.length) && a[start]===b[start]) start++;
  for(let k=1;k<=Math.min(15,a.length,b.length);k++) if(a.endsWith(b.slice(0,k)))overlap=k;
  if(a.length<21 && b.length>a.length && left.end-left.start<=5300) {
    if(start>=2 || start===1 && a.length<=4) return 50+start;
    if(start>=1 && a.length>=3 && b.slice(0,a.length+2).includes(a.slice(1,3))) return 26;
    // Short clipped starts often lose the first syllable or gain a spurious final.
    if(gap>=90 && a.length>=2 && b.length>=a.length+2){
      const head=b.slice(0,a.length+2);
      let hits=0;
      for(let i=0;i<a.length;i++) if(head.includes(a[i])) hits++;
      if(hits>=Math.max(2,a.length*.5) || (a.length<=4 && hits>=1))return 18;
    }
  }
  if(overlap>=2) return 30+overlap;
  // Non-identical partial restart after a complete preceding clause.
  if(gap>=110 && a.length>5 && b.length>=5 && a.slice(-10).includes(b.slice(0,3)))return 24;
  // A short pause without lexical overlap can't justify deletion. Do not
  // occupy an ASR slot with a boundary that no confirmation could accept.
  return 0;
}

export function plan(parts,pcm,limit=5) {
  if(!Buffer.isBuffer(pcm) || pcm.length%2 || !Array.isArray(parts)) return [];
  let last=-1;
  const todo=[];
  for(const [i,p] of parts.entries()){
    if(!p || typeof p.text!=='string'|| ![p.start,p.end].every(Number.isFinite) ||
       p.start<0 || p.end<=p.start || p.end<=last || p.start<last-320 || p.end*32>pcm.length) return [];
    last=p.end;
    if(!i)continue;
    const left=parts[i-1], priority=rank(left,p);
    if(!priority)continue;
    const ranges=[Math.round(16*Math.max(left.start,left.end-5300)),Math.round(16*left.end),
                  Math.round(16*p.start),Math.round(16*Math.min(p.start+6200,p.end))];
    const [a,b,c,d]=ranges;
    const id=createHash('sha256').update([left.text,p.text,...ranges].join('\0'))
      .update(pcm.subarray(a*2,b*2)).update(pcm.subarray(c*2,d*2)).digest('hex');
    todo.push({i:i-1,ranges,id,priority});
  }
  return todo.sort((a,b)=>b.priority-a.priority||a.i-b.i).slice(0,Math.max(0,Math.min(12,limit)));
}

export async function recheck(parts,pcm,decode,{limit=5,budgetMs=6500,signal}={}){
  const begin=performance.now(), rows=[];
  const prior=new Set(previousPlan(parts,pcm,limit).map(v=>v.id));
  for(const {i,ranges,id} of plan(parts,pcm,limit)){
    const remaining=Math.ceil(budgetMs-(performance.now()-begin));
    if(signal?.aborted || remaining<=0)break;
    const [a,b,c,d]=ranges;
    const gap=Math.min(2400,c-b);
    const x=new Float32Array(b-a+gap+d-c);
    const t=performance.now();
    let timer;
    try{
      for(let j=a;j<b;j++) x[j-a]=pcm.readInt16LE(2*j)/32768;
      for(let j=c;j<d;j++) x[j-c+b-a+gap]=pcm.readInt16LE(2*j)/32768;
      const late=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),remaining)});
      // Don't race a native decoder on the same buffer or start another decode on timeout.
      const pending=Promise.resolve().then(()=>decode(x)).finally(()=>x.fill(0));
      const text=await Promise.race([pending,late]);
      if(typeof text!=='string' || signal?.aborted || performance.now()-begin>budgetMs){
        rows.push({i,id,timeout:true});
        break;
      }
      if(text.trim() && text.length<=512)
        rows.push({i,id,prior:prior.has(id),heard:text.trim(),ms:Math.round(performance.now()-t)});
    }catch{
      rows.push({i,id,failed:true});
      break;
    }finally{clearTimeout(timer)}
  }
  return {rows,ms:Math.round(performance.now()-begin)};
}
