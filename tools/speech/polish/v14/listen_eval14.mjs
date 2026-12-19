/** No reference text is sent to ASR. Only local testing fixtures go through this tool. */
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createRefiner,qwen3} from '../../../../lib/speech-refine.mjs';

import {moraiData} from '../../../../lib/long-pairing.mjs';
import {pcm16ToFloat32} from '../../../../lib/local-streaming-asr.mjs';


import {selective,guardDecoder} from './acoustics14.mjs';
const work=process.argv[2], kind=process.argv[3];
const folder=join(work,kind);
mkdirSync(folder,{recursive:true});
const hash=b=>createHash('sha256').update(b).digest('hex');
const sherpa=(await import('sherpa-onnx-node')).default;
const asr=createRefiner(join(moraiData,'asr-models'),async()=>({
  OfflineRecognizer:{createAsync:options=>sherpa.OfflineRecognizer.createAsync({
    ...options,modelConfig:{...options.modelConfig,numThreads:3}
  })}
}),qwen3);
const json=name=>JSON.parse(readFileSync(join(folder,name+'.json'),'utf8'));
const plan=json('plan');
const rows=json('asr');
const warm=process.argv.includes('--warm');
let loadMs=0;
const cache=process.argv.includes('--reuse')?json('reviews'):null;
const results=[];
const guard=guardDecoder(x=>asr.decode(x));
try{
  if(warm && plan.items.some(p=>p.small.length||p.large.length)){
    const started=Date.now();
    await asr.ensure();
    loadMs=Date.now()-started;
  }
  for(const [i,r] of rows.entries()){
    const pcm=readFileSync(join(folder,r.code+'.pcm'));
    if(hash(pcm)!==r.sha256)throw Error('Changed audio');
    const entry=plan.items[i];
    const requests=entry.small.length?entry.small:entry.large;
    const prev=cache?.results[i];
    // One interval per clip. Re-use only the same requested interval with identical waveform.
    const alternatives=requests.length && prev?.sha===r.sha256 && prev.alternatives.attempted && cache.hash===plan.hash?
        prev.alternatives : await selective(r.segments,pcm,requests,guard.run);
    await guard.drain();
    results.push({sha:r.sha256,alternatives});
  }
}finally{await guard.drain();asr.release()}
writeFileSync(join(folder,warm?'warm.json':'reviews.json'),JSON.stringify({hash:plan.hash,results,loadMs}));
console.log(kind,results.length,results.reduce((a,v)=>a+v.alternatives.attempted,0));
