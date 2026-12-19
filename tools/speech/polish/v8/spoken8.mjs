/** No reference text is sent to ASR. Only local testing fixtures go through this tool. */
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createRefiner,qwen3} from '../../../../lib/speech-refine.mjs';
import {createLocalTts} from '../../../../lib/tts-engine.mjs';
import {moraiData} from '../../../../lib/long-pairing.mjs';
import {pcm16ToFloat32} from '../../../../lib/local-streaming-asr.mjs';

import {recheck} from './bridge.mjs';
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
  if(kind==='natural'){
    const rows=JSON.parse(readFileSync(join(folder,'manifest.json'),'utf8'));
    for (const [i,{code,sha256}] of rows.entries()){
      const pcm=readFileSync(join(folder,code+'.pcm'));
      if(hash(pcm)!==sha256) throw Error('Incorrect recording');
      results.push({i,code,sha256,segments:[{text:await recognize(pcm),start:0,end:pcm.length/32}]});
      if((i+1)%8===0)console.log('Qwen3-ASR',i+1);
    }
  }else if(kind==='cross' || kind==='hold'){
    const hold=kind==='hold';
    const source=hold?join(work,'field','remaining'):join(work,'pcm-test');
    const rows=JSON.parse(readFileSync(join(source,'manifest.json'),'utf8'));
    // Only the start of a recorded utterance is repeated. A slight break
    // separates the partial take from the full reading. No cut uses its text.
    for(let i=0;i<(hold?32:56);i++){
      const idx=hold?(17+53*i)%221:((i+96)*37+23)%128;
      const row=rows[idx];
      const take=readFileSync(join(source,idx+'.pcm'));
      if(hash(take)!==row.sha256) throw Error('Wrong recording');
      if(i>=(hold?20:32)){
        // Contiguous cut, no restart. Disjoint source clips within this panel.
        const split=2*Math.floor(take.length*(hold ? .36+.029*(i%8) : .31+.035*(i%7))/2);
        const parts=[{text:await recognize(take.subarray(0,split)),start:0,end:split/32},
          {text:await recognize(take.subarray(split)),start:split/32,end:take.length/32}];
        const reviews=await recheck(parts,take,x=>asr.decode(x),{budgetMs:60000});
        save(i,take,parts,{index:idx,source:row.sha256,control:true,reviews});
        continue;
      }
      const a=pcm16ToFloat32(take);
      let start=0;
      while(start<a.length-320 && a.subarray(start,start+320).every(v=>Math.abs(v)<.01)) start+=320;
      const n=Math.min(2*(start+(hold?24800+3400*(i%10):16000+3200*(i%9))),Math.floor(take.length*.26)*2);
      let lead=take.subarray(0,n);
      if(i<32){
        // Use different source clips. Change tempo and level for the first
        // attempt to avoid testing identical sample buffers.
        const factor=(hold?[1.056,.945,.969,1.08]:[.93,1.075,1.04,.96])[i%4];
        const size=Math.floor(n/2/factor);
        const samples=Int16Array.from({length:size},(_,k)=>{
          const ix=Math.floor(k*factor), f=k*factor-ix;
          return Math.round(.81*32768*(a[ix]*(1-f)+a[ix+1]*f));
        });
        lead=Buffer.from(samples.buffer);
      }
      const gap=(hold?[195,475,630,845,1025,1510]:[280,510,785,980,1280,1620])[i%6];
      const pcm=Buffer.concat([lead,Buffer.alloc(gap*32),take]);
      const parts=[{text:await recognize(lead),start:0,end:lead.length/32},
        {text:await recognize(take),start:lead.length/32+gap,end:pcm.length/32}];
      const reviews=await recheck(parts,pcm,x=>asr.decode(x),{budgetMs:60000});
      save(i,pcm,parts,{index:idx,source:row.sha256,reviews});
    }
  }else if(kind==='voice'){
    const tts=createLocalTts({dataDir:moraiData});
    const data=JSON.parse(readFileSync(new URL('./fresh8.json',import.meta.url),'utf8'));
    const items=Object.values(data).flat().map(x=>x[0]);
    if(items.length!==64) throw Error('Incomplete test');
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
