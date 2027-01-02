/** Record independent evidence in a temporary lab directory. No model sees the reference. */
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createRefiner,qwen3} from '../../../../lib/speech-refine.mjs';
import {moraiData} from '../../../../lib/long-pairing.mjs';
import {pcm16ToFloat32} from '../../../../lib/local-streaming-asr.mjs';
import {alternatives} from '../v13/acoustics13.mjs';
const work=process.argv[2];
const more=process.argv.includes('--more');
const sherpa=(await import('sherpa-onnx-node')).default;
const ref=createRefiner(join(moraiData,'asr-models'),async()=>({
  OfflineRecognizer:{createAsync:options=>sherpa.OfflineRecognizer.createAsync({
    ...options,modelConfig:{...options.modelConfig,numThreads:3}
  })}
}),qwen3);
const hash=b=>createHash('sha256').update(b).digest('hex');
const decode=a=>ref.decode(a);
function stress(pcm,i){
  // Find active frames using only the energy envelope. Simulate premature stop
  // or missing packets in a first decode. The original PCM stays intact.
  const samples=pcm16ToFloat32(pcm),step=320;
  const energy=[];
  for(let j=0;j+step<=samples.length;j+=step){
    let val=0;
    for(let k=0;k<step;k++)val+=samples[j+k]**2;
    energy.push(val/step);
  }
  const active=energy.map((x,j)=>x>Math.max(.000003,Math.max(...energy)*.012)?j:-1).filter(n=>n>=0);
  if(active.length<10)throw Error('Insufficient voice');
  const frames=[14,19,25,30][(i>>1)%4];
  if(i%2){
    const tail=Math.max(step*12,step*(active.at(-1)+1-frames));
    return {audio:samples.slice(0,tail),condition:'末尾提前停止',gap:frames*20};
  }
  const pivot=active[Math.floor(active.length*(.36+(i%7)*.04))]*step;
  const start=Math.max(step*5,pivot-step*Math.floor(frames/2));
  samples.fill(0,start,start+step*frames);
  return {audio:samples,condition:'中途音频缺失',gap:frames*20};
}
try{
 await ref.ensure();
 for(const name of process.argv.slice(3).filter(x=>x!=='--more')){
   const folder=join(work,name);
   const records=JSON.parse(readFileSync(join(folder,'manifest.json'),'utf8'));
   const result=[];
   const prior=more?JSON.parse(readFileSync(join(folder,'evidence.json'),'utf8')):null;
   for (const [i,r] of records.entries()){
     if(more&&i<32)continue;
     const pcm=readFileSync(join(folder,r.code+'.pcm'));
     if(hash(pcm)!==r.sha256)throw Error('Digest mismatch');
     const end=pcm.length/32;
     if(more&&prior[i].sha!==r.sha256)throw Error("Mismatched PCM");
     const views=more?prior[i].views:await alternatives([{start:0,end}],pcm,decode,{budgetMs:30000});
     if(views.acoustic.length!==1)throw Error('Evidence incomplete');
     const row={i,sha:r.sha256,views,end};
     if(name!=='reserve16'&&(more||i<32)){
       const {audio,condition,gap}=stress(pcm,i);
       try{row.truncated={condition,gap,text:(await decode(audio)).trim()}}finally{audio.fill(0)}
     }
     result.push(row);
     pcm.fill(0);
     if((i+1)%4===0)console.log(name,i+1);
   }
   writeFileSync(join(folder,more?'confirmation.json':'evidence.json'),JSON.stringify(result));
 }
}finally{ref.release()}
