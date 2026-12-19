/** Local demonstration. Use the resident decoder directly with selective in a long-running process. */
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {selective,guardDecoder} from '../v14/acoustics14.mjs';
import {moraiData} from '../../../../lib/long-pairing.mjs';
import {createRefiner,qwen3} from '../../../../lib/speech-refine.mjs';

const {values:v}=parseArgs({options:Object.fromEntries(
  ['model','python','packages','pcm','segments','preload'].map(k=>[k,{type:'string'}]))});
for(const k of ['model','python','pcm','segments']) if(!v[k])throw Error('Missing --'+k);
const parts=JSON.parse(readFileSync(v.segments,'utf8').replace(/^\uFEFF/,''));
const pcm=readFileSync(v.pcm);
try {
  if(!Array.isArray(parts)||!parts.length||!pcm.length||pcm.length%2)throw Error('Expected segments and mono s16le PCM');
  function run(request){
  const model=resolve(v.model);
  const child=spawnSync(v.python,['-B','-X','utf8','-c',
    'import sys,runpy;sys.path[:0]=[p for p in sys.argv[1:3] if p];sys.argv=sys.argv[3:];runpy.run_path(sys.argv[0],run_name="__main__")',
    model,v.packages??'',join(model,'fifteenth.py'),'--jsonl'],{
      input:JSON.stringify(request)+'\n',encoding:'utf8',windowsHide:true,
      timeout:120000,maxBuffer:32*1024*1024});
  if(child.error || child.status!==0)throw Error('Editor failed to run');
  const row=JSON.parse(child.stdout);
  if(row.error)throw Error(row.error);

    return row;
  }
  const {plan}=run({planOnly:true,segments:parts});
  let loadMs=0;
  let reviews={attempted:0,consumedMs:0,extraMs:0,acoustic:[]};
  if(plan.length){
    const asr=createRefiner(join(moraiData,'asr-models'),async()=>(await import('sherpa-onnx-node')).default,qwen3);
    const guard=guardDecoder(x=>asr.decode(x));
    try {
      if(v.preload==='yes'){
        const started=performance.now();
        await asr.ensure();
        loadMs=Math.round(performance.now()-started);
      }
      reviews=await selective(parts,pcm,plan,guard.run); }
    finally { await guard.drain();asr.release(); }
  }
  const row=run({text:parts.map(p=>p.text).join(' '),segments:parts,pcm16:pcm.toString('base64'),reviews});
  console.log(JSON.stringify({...row,plan,loadMs,reviewMs:reviews.extraMs,attempts:reviews.attempted,
    timedOut:!!reviews.timedOut,completed:reviews.acoustic.length}));
}finally{pcm.fill(0)}

