/** No reference text is sent to ASR. Only local testing fixtures go through this tool. */
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createRefiner,qwen3} from '../../../../lib/speech-refine.mjs';
import {createLocalTts} from '../../../../lib/tts-engine.mjs';
import {moraiData} from '../../../../lib/long-pairing.mjs';
import {pcm16ToFloat32} from '../../../../lib/local-streaming-asr.mjs';

import {recheck} from '../v10/bridge10.mjs';
import {alternatives} from './acoustics13.mjs';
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
function save(i,pcm,segments,metadata){
  writeFileSync(join(folder,i+'.pcm'),pcm);
  results.push({i,sha256:hash(pcm),segments,bytes:pcm.length,...metadata});
  if((i+1)%10===0)console.log('Qwen3-ASR',i+1);
}
async function recognize(pcm){
  const a=pcm16ToFloat32(pcm);
  try{return (await asr.decode(a)).trim()}
  finally{a.fill(0)}
}
try {
  if(['session13'].includes(kind)){
    const rows=JSON.parse(readFileSync(join(folder,'manifest.json'),'utf8'));
    for (const [i,{code,sha256}] of rows.entries()){
      const pcm=readFileSync(join(folder,code+'.pcm'));
      if(hash(pcm)!==sha256) throw Error('Incorrect recording');
      results.push({i,code,sha256,segments:[{text:await recognize(pcm),start:0,end:pcm.length/32}]});
      if((i+1)%8===0)console.log('Qwen3-ASR',i+1);
    }
  }else if(kind==='voice'){
    const tts=createLocalTts({dataDir:moraiData});
    const data=JSON.parse(readFileSync(new URL('./fresh13.json',import.meta.url),'utf8'));
    const items=Object.values(data).flat().map((x,i)=>i<32?x[1]:x[0]);
    if(items.length!==64) throw Error('Incomplete test');
    for(const [i,text] of items.entries()){
      const [speakerId,speed]=[[7,1.06],[60,1.11],[5,1.14],[61,1.13]][i%4];
      const pcm=await synth(tts,text,speakerId,speed);
      save(i,pcm,[{text:await recognize(pcm),start:0,end:pcm.length/32}],{speakerId,speed,key:hash(text)});
    }
  }else if(kind==='pairs'){
    // Two separate utterances for each example. No part of the second waveform is reused.
    const tts=createLocalTts({dataDir:moraiData});
    const items=JSON.parse(readFileSync(new URL('./'+kind+'13.json',import.meta.url),'utf8'));
    for(const [i,{left,right}] of items.entries()){
      const speakerId=[5,60,61,7][i%4];
      const a=await synth(tts,left,speakerId,1.12);
      const b=await synth(tts,right,speakerId,[1.06,1.15,1.09][i%3]);
      await pair(i,a,b,[250,640,960,1450,1740][i%5],{speakerId,key:hash(left+'\0'+right)});
    }
  }else throw Error('Unknown test suite');
  writeFileSync(join(folder,'asr.json'),JSON.stringify(results));
  if(process.argv.includes('--extra')){
    for(const [i,row] of results.entries()){
      const pcm=readFileSync(join(folder,(row.code??i)+'.pcm'));
      const {acoustic,extraMs}=await alternatives(row.segments,pcm,x=>asr.decode(x),{budgetMs:60000});
      if(acoustic.length!==row.segments.length)throw Error('Missing alternatives '+i);
      row.reviews={...row.reviews,acoustic,extraMs};
      if((i+1)%8===0)console.log('Alternative decodes',i+1);
    }
    writeFileSync(join(folder,'augmented.json'),JSON.stringify(results));
  }
} finally {asr.release()}

async function pair(i,a,b,gap,info){
  const pcm=Buffer.concat([a,Buffer.alloc(gap*32),b]);
  const parts=[{text:await recognize(a),start:0,end:a.length/32},
    {text:await recognize(b),start:a.length/32+gap,end:pcm.length/32}];
  const reviews=await recheck(parts,pcm,x=>asr.decode(x),{budgetMs:60000});
  save(i,pcm,parts,{...info,reviews});
}

async function synth(tts,text,speakerId,speed){
  const {buffer,sampleRate}=await tts.synthesize(text,{modelId:'kokoro-zh-en',speakerId,speed});
  if(buffer.toString('ascii',36,40)!=='data') throw Error('Unexpected TTS output');
  const original=pcm16ToFloat32(buffer.subarray(44));
  const float=new sherpa.LinearResampler(sampleRate,16000).flush(original);
  return Buffer.from(Int16Array.from(float,x=>Math.min(32767,Math.max(-32768,Math.round(x*32768)))).buffer);
}
