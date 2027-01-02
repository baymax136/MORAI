/** No reference text is sent to ASR. Only local testing fixtures go through this tool. */
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createRefiner,qwen3} from '../../../../lib/speech-refine.mjs';

import {moraiData} from '../../../../lib/long-pairing.mjs';
import {pcm16ToFloat32} from '../../../../lib/local-streaming-asr.mjs';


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
const results=[];
async function recognize(pcm){
  const a=pcm16ToFloat32(pcm);
  try{return (await asr.decode(a)).trim()}
  finally{a.fill(0)}
}
try {
  if (/^(actual16|session16|read16|clipped16|final16|reserve16|actual15|session15|read15|session14|read-train|read-test)$/.test(kind)){
    const tag=process.argv[4];
    const rows=JSON.parse(readFileSync(join(folder,tag?'list'+tag+'.json':'manifest.json'),'utf8'));
    for (const [i,{code,sha256}] of rows.entries()){
      const pcm=readFileSync(join(folder,code+'.pcm'));
      if(hash(pcm)!==sha256) throw Error('Incorrect recording');
      results.push({i,code,sha256,segments:[{text:await recognize(pcm),start:0,end:pcm.length/32}]});
      if((i+1)%8===0)console.log('Qwen3-ASR',i+1);
    }
  }else throw Error('Unexpected dataset');
  writeFileSync(join(folder,'asr'+(process.argv[4]||'')+'.json'),JSON.stringify(results));
}finally{asr.release()}


