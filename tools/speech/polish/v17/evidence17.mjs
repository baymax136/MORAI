/** Record independent evidence in a temporary lab directory. No model sees the reference. */
import {existsSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createRefiner,qwen3} from '../../../../lib/speech-refine.mjs';
import {moraiData} from '../../../../lib/long-pairing.mjs';
import {pcm16ToFloat32} from '../../../../lib/local-streaming-asr.mjs';
import {alternatives,signature} from '../v13/acoustics13.mjs';
const work=process.argv[2];
const training=process.argv.includes('--training');
const drafts=process.argv.includes('--drafts');
if (training && drafts) throw Error('Select one ASR split');
const sherpa=(await import('sherpa-onnx-node')).default;
const ref=createRefiner(join(moraiData,'asr-models'),async()=>({
  OfflineRecognizer:{createAsync:options=>sherpa.OfflineRecognizer.createAsync({
    ...options,modelConfig:{...options.modelConfig,numThreads:3}
  })}
}),qwen3);
const hash=b=>createHash('sha256').update(b).digest('hex');
const decode=a=>ref.decode(a);
function stress(pcm,i,legacy){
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
  const frames=legacy?[14,19,25,30][(i>>1)%4]:Math.min(Math.floor(active.length*.48),[23,36,48,64,80][(i>>1)%5]);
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
 for (const name of process.argv.slice(3).filter(x=>!['--training','--drafts'].includes(x))){
   if(training !== (name==='actual16')) throw Error('Keep training and evaluation separate');
   if(!training && !/^(session1[567]|read1[567]|reserve16|final16|mixed17)$/.test(name)) throw Error('Unexpected test set');
   const folder=join(work,name);
   const legacy=name.endsWith('16');
   const damaged=name.endsWith('17')||['session16','read16'].includes(name);
   const records=JSON.parse(readFileSync(join(folder,'manifest.json'),'utf8'));
   const artifact=join(folder,training||drafts?'asr.json':'evidence.json');
   if(!training&&!drafts&&existsSync(artifact)){
     const saved=JSON.parse(readFileSync(artifact,'utf8'));
     if(saved.length!==records.length)throw Error('Stale review count: '+name);
     for(const [i,{code,sha256}] of records.entries()){
       const row=saved[i], pcm=readFileSync(join(folder,code+'.pcm'));
       const view=row.views?.acoustic?.[0];
       try {
         if(hash(pcm)!==sha256||row.i!==i||row.sha!==sha256||row.end!==pcm.length/32||
           row.views?.acoustic?.length!==1||view?.i!==0||view.id!==signature(pcm,0,pcm.length/2)||
           view.heard?.length!==2||!view.heard.every(x=>typeof x==='string')||
           Boolean(row.truncated)!==damaged||
           (damaged&&(!['internal','tail'].includes(row.truncated.condition)||typeof row.truncated.text!=='string'))){
           throw Error('Stale review: '+name+'/'+code);
         }
       }finally{pcm.fill(0)}
     }
     console.log(name,'verified',saved.length,'cached reviews');
     continue;
   }
   await ref.ensure();
   const result=[];
   for (const [i,{code,sha256}] of records.entries()){
     const pcm=readFileSync(join(folder,code+'.pcm'));
     try {
       if(hash(pcm)!==sha256)throw Error('Digest mismatch');
       const end=pcm.length/32;
       if(training || drafts){
         const signal=pcm16ToFloat32(pcm);
         try { result.push({i,code,sha256,segments:[{text:(await decode(signal)).trim(),start:0,end}]}); }
         finally { signal.fill(0); }
       }else{
         const views=await alternatives([{start:0,end}],pcm,decode,{budgetMs:60000});
         if(views.acoustic.length!==1) throw Error('Evidence incomplete at '+code);
         const row={i,sha:sha256,views,end};
         if(damaged){
           const {audio,condition,gap}=stress(pcm,i,legacy);
           try{row.truncated={condition:condition==='末尾提前停止'?'tail':'internal',gap,text:(await decode(audio)).trim()}}
           finally{audio.fill(0)}
         }
         result.push(row);
       }
     } finally {pcm.fill(0)}
     if((i+1)%8===0)console.log(new Date().toISOString(),name,i+1);
   }
   writeFileSync(artifact+'.pending',JSON.stringify(result));
   renameSync(artifact+'.pending',artifact);
 }
}finally{ref.release()}
