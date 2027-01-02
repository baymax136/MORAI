/** Local demonstration. Production callers can pass their own decode function to recheck. */
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {recheck} from '../v10/bridge10.mjs';
import {alternatives} from './acoustics13.mjs';
import {moraiData} from '../../../../lib/long-pairing.mjs';
import {createRefiner,qwen3} from '../../../../lib/speech-refine.mjs';

const {values:v}=parseArgs({options:Object.fromEntries(
  ['model','python','packages','pcm','segments'].map(k=>[k,{type:'string'}]))});
for(const k of ['model','python','pcm','segments']) if(!v[k])throw Error('Missing --'+k);
const parts=JSON.parse(readFileSync(v.segments,'utf8').replace(/^\uFEFF/,''));
const pcm=readFileSync(v.pcm);
try {
  if(!Array.isArray(parts)||!parts.length||!pcm.length||pcm.length%2)throw Error('Expected segments and mono s16le PCM');
  const asr=createRefiner(join(moraiData,'asr-models'),async()=>(await import('sherpa-onnx-node')).default,qwen3);
  let reviews;
  try {
    reviews=await recheck(parts,pcm,x=>asr.decode(x),{budgetMs:30000});
    Object.assign(reviews,await alternatives(parts,pcm,x=>asr.decode(x)));
  } finally {asr.release()}
  const model=resolve(v.model);
  const child=spawnSync(v.python,['-B','-X','utf8','-c',
    'import sys,runpy;sys.path[:0]=[p for p in sys.argv[1:3] if p];sys.argv=sys.argv[3:];runpy.run_path(sys.argv[0],run_name="__main__")',
    model,v.packages??'',join(model,'thirteenth.py'),'--jsonl'],{
      input:JSON.stringify({text:parts.map(p=>p.text).join(' '),segments:parts,
        pcm16:pcm.toString('base64'),reviews})+'\n',encoding:'utf8',windowsHide:true,
      timeout:120000,maxBuffer:32*1024*1024});
  if(child.error || child.status!==0)throw Error('Editor failed to run');
  const row=JSON.parse(child.stdout);
  if(row.error)throw Error(row.error);
  console.log(JSON.stringify({...row,reviewMs:reviews.ms+reviews.extraMs,attempts:reviews.rows.length}));
}finally{pcm.fill(0)}
