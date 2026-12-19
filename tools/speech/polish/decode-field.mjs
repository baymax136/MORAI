/** Offline ASR only. This process never receives the test references. */
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createRefiner,qwen3} from '../../../lib/speech-refine.mjs';
import {pcm16ToFloat32} from '../../../lib/local-streaming-asr.mjs';
import {moraiData} from '../../../lib/long-pairing.mjs';

const folder=process.argv[2];
const items=JSON.parse(readFileSync(join(folder,'manifest.json'),'utf8'));
const controlled=new Map([['--break-train',160],['--break-dev',24],['--break-test',64]]);
const n=new Map([[undefined,128],['--remaining',221],['--train',384],['--dev',72],['--test',128],['--splice',64],...controlled]).get(process.argv[3]);
if(items.length!==n) throw Error('Incomplete field set');
// Bound the extra offline jobs. Leave the historical panel and the app unchanged.
const asr=createRefiner(join(moraiData,'asr-models'),async()=>{
  const lib=(await import('sherpa-onnx-node')).default;
  if (!['--train','--dev','--test','--splice'].includes(process.argv[3]) && !controlled.has(process.argv[3])) return lib;
  return {OfflineRecognizer:{createAsync:options=>lib.OfflineRecognizer.createAsync({
    ...options,modelConfig:{...options.modelConfig,numThreads:3}
  })}};
},qwen3);
try {
  for(const [i,row] of items.entries()) {
    const buffer=readFileSync(join(folder,i+'.pcm'));
    if(i!==row.i || buffer.length!==row.samples*2 ||
       createHash('sha256').update(buffer).digest('hex')!==row.sha256) throw Error('Sample mismatch');
    const signal=pcm16ToFloat32(buffer);
    try {row.text=(await asr.decode(signal)).trim();}
    finally {signal.fill(0);buffer.fill(0);}
    if((i+1)%8===0) {
      console.log('ASR',qwen3.id,i+1,items.length);
      writeFileSync(join(folder,'asr.partial.json'),JSON.stringify(items.slice(0,i+1)),'utf8');
    }
  }
  writeFileSync(join(folder,'asr.json'),JSON.stringify(items),'utf8');
} finally {asr.release();}
