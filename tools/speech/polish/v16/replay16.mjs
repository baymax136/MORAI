/** Run only against a matching explicitly authorized local sample. */
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {moraiData} from '../../../../lib/long-pairing.mjs';
import {speechTestStore} from '../../../../lib/speech-test.mjs';
import {createRefiner,qwen3} from '../../../../lib/speech-refine.mjs';
import {pcm16ToFloat32} from '../../../../lib/local-streaming-asr.mjs';
import {recheck} from '../v10/bridge10.mjs';
import {selective,guardDecoder} from '../v14/acoustics14.mjs';
import {score,coverage} from '../replay.mjs';

const dir=dirname(fileURLToPath(import.meta.url));
const hash=x=>createHash('sha256').update(x).digest('hex').slice(0,12);
const {values:v}=parseArgs({options:Object.fromEntries(
 ['model','previous','python','packages','bin','sayit','report','expect','reference','target-lang'].map(k=>[k,{type:'string'}]))});
for(const k of ['model','previous','python','bin','sayit','expect','report','reference']) if(!v[k]) throw Error('Missing --'+k);
const s=speechTestStore({dataDir:moraiData}).read();
if(!s) throw Error('No available local test sample');
const {pcm,segments}=s;
const id=hash(pcm);
try {
  if(s.truncated||id!==v.expect||!segments.length) throw Error('Recording changed or incomplete');
  const ranges={fixed:segments.map(a=>[a.start*16,a.end*16]),full:coverage(pcm.length/2,segments)};
  const drafts={phone:segments.map(a=>a.phone??'')};
  if(segments.every(x=>typeof x.accepted==='string' && x.filter!=='cut')) drafts.accepted=segments.map(a=>a.accepted);
  const refiner=createRefiner(join(moraiData,'asr-models'),async()=>(await import('sherpa-onnx-node')).default,qwen3);
  drafts.paired=[];
  const reviews={};
  try {
    for(const [start,end] of ranges.fixed) {
      const x=pcm16ToFloat32(pcm.subarray(2*start,2*end));
      try {drafts.paired.push((await refiner.decode(x)).trim())}
      finally {x.fill(0)}
    }
    for(const [source,texts] of Object.entries(drafts)){
      const parts=segments.map((p,i)=>({start:p.start,end:p.end,text:texts[i]}));
      reviews[source]=await recheck(parts,pcm,x=>refiner.decode(x),{budgetMs:90000});
    }
  } finally {refiner.release()}
  function invoke(data,...args){
  const child=spawnSync(v.python,['-B','-X','utf8','-c',
    'import sys,runpy;sys.path[:0]=[p for p in sys.argv[1:13] if p];sys.argv=sys.argv[13:];runpy.run_path(sys.argv[0],run_name="__main__")',
    dir,join(dirname(dir),'v15'),join(dirname(dir),'v14'),join(dirname(dir),'v13'),join(dirname(dir),'v12'),join(dirname(dir),'v11'),join(dirname(dir),'v10'),join(dirname(dir),'v9'),join(dirname(dir),'v8'),join(dirname(dir),'v7'),dirname(dir),v.packages??'',join(dir,'personal16.py'),v.model,v.previous,v.bin,v.sayit,'--target-lang',v['target-lang']??'中文',...args],{
      input:JSON.stringify({audio:pcm.toString('base64'),ranges,drafts,reviews,...data}),encoding:'utf8',windowsHide:true,
      timeout:900000,maxBuffer:32*1024*1024});
  if(child.error||child.status!==0) throw Error('Private evaluation failed '+child.status+' ');

    return JSON.parse(child.stdout);
  }
  const prepared=invoke({},'--prepare');
  const second=createRefiner(join(moraiData,'asr-models'),async()=>(await import('sherpa-onnx-node')).default,qwen3);
  const guard=guardDecoder(x=>second.decode(x));
  try{
    // Keep one resident decoder across all five draft variants.
    for(const [name,parts] of Object.entries(prepared.times)){
      const check=await selective(parts,pcm,prepared.plans[name],guard.run);
      await guard.drain();
      reviews[name]={rows:[],ms:0,...reviews[name],...check};
    }
  }finally{await guard.drain(); second.release()}
  const {info,results}=invoke({drafts:prepared.drafts,backend:prepared.backend});
  const reference=readFileSync(v.reference==='-'?0:v.reference,'utf8').trim();
  if(!reference) throw Error('A separate reference is required');
  const result={sample:id,reference:hash(reference),ms:s.duration,segments:segments.length,info,rows:[]};
  for(const [model,entries] of Object.entries(results)){
    for(const [source,{text,...metrics}] of Object.entries(entries)){
      const row={source,model,...score(reference,text),...metrics};
      result.rows.push(row);
      console.log(source,model,row.edits,row.match,row.ms??'');
    }
  }
  writeFileSync(v.report,JSON.stringify(result,null,2)+'\n');
} finally {pcm.fill(0)}
