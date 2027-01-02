/** No reference text is sent to ASR. Only local testing fixtures go through this tool. */
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createRefiner,qwen3} from '../../../../lib/speech-refine.mjs';
import {createLocalTts} from '../../../../lib/tts-engine.mjs';
import {moraiData} from '../../../../lib/long-pairing.mjs';
import {pcm16ToFloat32} from '../../../../lib/local-streaming-asr.mjs';

const work=process.argv[2], paired=process.argv[3]==='paired', second=process.argv[3]==='follow';
const folder=join(work,second?'follow':paired?'paired':'voice');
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
  if(paired || second){
    const source=join(work,'pcm-test');
    const rows=JSON.parse(readFileSync(join(source,'manifest.json'),'utf8'));
    // Only the start of a recorded utterance is repeated. A slight break
    // separates the partial take from the full reading. No cut uses its text.
    for(let i=0;i<48;i++){
      const idx=((i+(second?48:0))*37+23)%128;
      const row=rows[idx];
      const take=readFileSync(join(source,idx+'.pcm'));
      if(hash(take)!==row.sha256) throw Error('Wrong recording');
      const a=pcm16ToFloat32(take);
      let start=0;
      while(start<a.length-320 && a.subarray(start,start+320).every(v=>Math.abs(v)<.01)) start+=320;
      const n=Math.min(2*(start+16000+3200*(i%9)),Math.floor(take.length*.26)*2);
      let lead=take.subarray(0,n);
      if(second){
        // Use different source clips. Change tempo and level for the first
        // attempt to avoid testing identical sample buffers.
        const factor=[.93,1.075,1.04,.96][i%4];
        const size=Math.floor(n/2/factor);
        const samples=Int16Array.from({length:size},(_,k)=>{
          const ix=Math.floor(k*factor), f=k*factor-ix;
          return Math.round(.81*32768*(a[ix]*(1-f)+a[ix+1]*f));
        });
        lead=Buffer.from(samples.buffer);
      }
      const gap=(second?[245,535,790,1050,1290,1760]:[180,320,680,940,1350,2080])[i%6];
      const pcm=Buffer.concat([lead,Buffer.alloc(gap*32),take]);
      const parts=[{text:await recognize(lead),start:0,end:lead.length/32},
        {text:await recognize(take),start:lead.length/32+gap,end:pcm.length/32}];
      save(i,pcm,parts,{index:idx,source:row.sha256});
    }
  }else{
    const tts=createLocalTts({dataDir:moraiData});
    const data=JSON.parse(readFileSync(new URL('./fresh.json',import.meta.url),'utf8'));
    const items=Object.values(data).flat().map(x=>x[0]);
    if(items.length!==80) throw Error('Incomplete test');
    for(const [i,text] of items.entries()){
      const [speakerId,speed]=[[5,1.1],[61,1.15],[60,1.04],[7,1.18]][i%4];
      const {buffer,sampleRate}=await tts.synthesize(text,{modelId:'kokoro-zh-en',speakerId,speed});
      if(buffer.toString('ascii',36,40)!=='data') throw Error('Unexpected TTS output');
      const original=pcm16ToFloat32(buffer.subarray(44));
      const float=new sherpa.LinearResampler(sampleRate,16000).flush(original);
      const pcm=Buffer.from(Int16Array.from(float,x=>Math.min(32767,Math.max(-32768,Math.round(x*32768)))).buffer);
      save(i,pcm,[{text:await recognize(pcm),start:0,end:pcm.length/32}],{speakerId,speed,key:hash(text)});
    }
  }
  writeFileSync(join(folder,'asr.json'),JSON.stringify(results));
} finally {asr.release()}
