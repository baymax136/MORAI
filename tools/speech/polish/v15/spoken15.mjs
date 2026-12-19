/** No reference text is sent to ASR. Only local testing fixtures go through this tool. */
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createRefiner,qwen3} from '../../../../lib/speech-refine.mjs';
import {createLocalTts} from '../../../../lib/tts-engine.mjs';
import {moraiData} from '../../../../lib/long-pairing.mjs';
import {pcm16ToFloat32} from '../../../../lib/local-streaming-asr.mjs';



const work=process.argv[2],kind='spoken15';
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
try{
  const tts=createLocalTts({dataDir:moraiData});
  const items=JSON.parse(readFileSync(new URL('./challenge15.json',import.meta.url),'utf8')).slice(0,80);
  for (const [i,item] of items.entries()){
    const [speakerId,speed]=[[7,1.05],[60,1.14],[5,1.11],[61,1.13]][i%4];
    const raw=await synth(tts,item.expected,speakerId,speed);
    save(i,raw,[{text:await recognize(raw),start:0,end:raw.length/32}],{speakerId,key:hash(item.expected)});
  }
  writeFileSync(join(folder,'asr.json'),JSON.stringify(results));
}finally{asr.release()}

async function synth(tts,text,speakerId,speed){
  const {buffer,sampleRate}=await tts.synthesize(text,{modelId:'kokoro-zh-en',speakerId,speed});
  if(buffer.toString('ascii',36,40)!=='data') throw Error('Unexpected TTS output');
  const original=pcm16ToFloat32(buffer.subarray(44));
  const float=new sherpa.LinearResampler(sampleRate,16000).flush(original);
  return Buffer.from(Int16Array.from(float,x=>Math.min(32767,Math.max(-32768,Math.round(x*32768)))).buffer);
}

