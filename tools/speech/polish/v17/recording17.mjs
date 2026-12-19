/** Local WAV worker. PCM arrives on stdin and is never saved to a cache. */
import {join} from 'node:path';
import {createRefiner,qwen3} from '../../../../lib/speech-refine.mjs';
import {moraiData} from '../../../../lib/long-pairing.mjs';
import {pcm16ToFloat32} from '../../../../lib/local-streaming-asr.mjs';
import {alternatives} from '../v13/acoustics13.mjs';

function ranges(pcm) {
  // Split near a quiet boundary. Do not trim any speech from either side.
  const frames=pcm.length/2, step=320;
  let start=0;
  const result=[];
  while(frames-start>16*16000) {
    let best=Infinity,cut;
    for(let i=start+8*16000;i<start+14*16000;i+=step) {
      let power=0;
      for(let j=i-4*step;j<i+4*step;j++) power+=pcm.readInt16LE(2*j)**2;
      const score=(1+power)*(1+.12*Math.abs(i-start-11*16000)/16000);
      if(score<best) {best=score;cut=i;}
    }
    result.push([start,cut]);
    start=cut;
  }
  result.push([start,frames]);
  return result;
}

const sherpa=(await import('sherpa-onnx-node')).default;
const ref=createRefiner(join(moraiData,'asr-models'),async()=>({
  OfflineRecognizer:{createAsync:options=>sherpa.OfflineRecognizer.createAsync({
    ...options,modelConfig:{...options.modelConfig,numThreads:3}
  })}
}),qwen3);
const decode=x=>ref.decode(x);
const buffers=[];
let bytes=0;
for await(const data of process.stdin) {
  bytes+=data.length;
  if(bytes>32000*300)throw Error('File too long');
  buffers.push(data);
}
const pcm=Buffer.concat(buffers);
for(const b of buffers)b.fill(0);
try{
  if(pcm.length<9600||pcm.length%2)throw Error('Invalid PCM');
  const parts=ranges(pcm);
  for(const [i,[a,b]] of parts.entries()){
    const chunk=pcm.subarray(a*2,b*2);
    const samples=pcm16ToFloat32(chunk);
    let text;
    try {text=(await decode(samples)).trim()} finally {samples.fill(0)}
    const views=text ? await alternatives([{start:0,end:chunk.length/32}],chunk,decode,{budgetMs:90000}) : null;
    if(text && views?.acoustic?.length!==1)throw Error('Incomplete review');
    console.log(JSON.stringify({i,count:parts.length,a,b,text,views}));
  }
}finally{pcm.fill(0);ref.release()}

