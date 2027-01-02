/** Same ASR, two modest sample-rate perturbations. Reuse the results for every draft
 * on the same PCM interval. This is not an independent second microphone or model. */
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';

const finite=Number.isFinite;
export function signature(data,a,b){
  return createHash('sha256').update('v13:'+a+':'+b+':').update(data.subarray(2*a,2*b)).digest('hex');
}
function perturb(data,a,b,speed,pad){
  const n=Math.floor((b-a-1)/speed), out=new Float32Array(n+pad+1600);
  for(let i=0;i<n;i++){
    const p=i*speed, j=Math.floor(p), f=p-j;
    const x=data.readInt16LE(2*(a+j)),y=data.readInt16LE(2*(a+j+1));
    out[pad+i]=(x+f*(y-x))/32768;
  }
  return out;
}
export async function alternatives(parts,pcm,decode,{limit=3,budgetMs=3800,signal}={}){
  const started=performance.now(), acoustic=[];
  const result=()=>({acoustic,extraMs:Math.round(performance.now()-started)});
  if(!Array.isArray(parts)||!Buffer.isBuffer(pcm)||pcm.length%2||!Number.isInteger(limit)||
     limit<1||!finite(budgetMs)||budgetMs<=0)return result();
  let end=-1;
  for(const p of parts){
    if(!p||![p.start,p.end].every(finite)||p.start<0||p.end<=p.start||
       p.end<=end||p.start<end-320||p.end*32>pcm.length)return result();
    end=p.end;
  }
  for(const [i,p] of parts.entries()){
    if(acoustic.length>=Math.min(limit,64)||signal?.aborted)break;
    const a=Math.round(16*p.start),b=Math.round(16*p.end);
    if(b-a<4800||b-a>384000)continue;
    const row={i,id:signature(pcm,a,b),heard:[]};
    const start=performance.now();
    for(const [speed,pad] of [[.963,1600],[1.034,2720]]){
      const left=budgetMs-(performance.now()-started);
      if(signal?.aborted||left<1)return result();
      const x=perturb(pcm,a,b,speed,pad);
      let timer;
      try{
        const late=new Promise(r=>{timer=setTimeout(()=>r(null),left)});
        const response=Promise.resolve().then(()=>decode(x)).finally(()=>x.fill(0));
        const text=await Promise.race([response,late]);
        if(typeof text!=='string'||signal?.aborted||performance.now()-started>budgetMs)return result();
        row.heard.push(text.length<=512?text.trim():'');
      }catch{return result()}
      finally{clearTimeout(timer)}
    }
    row.ms=Math.round(performance.now()-start);
    acoustic.push(row);
  }
  return result();
}
