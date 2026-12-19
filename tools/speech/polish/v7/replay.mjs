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
import {score,coverage} from '../replay.mjs';

const dir=dirname(fileURLToPath(import.meta.url));
const hash=x=>createHash('sha256').update(x).digest('hex').slice(0,12);
const {values:v}=parseArgs({options:Object.fromEntries(
 ['model','python','packages','bin','sayit','report','expect','reference'].map(k=>[k,{type:'string'}]))});
for(const k of ['model','python','bin','sayit','expect','report','reference']) if(!v[k]) throw Error('Missing --'+k);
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
  try {
    for(const [start,end] of ranges.fixed) {
      const x=pcm16ToFloat32(pcm.subarray(2*start,2*end));
      try {drafts.paired.push((await refiner.decode(x)).trim())}
      finally {x.fill(0)}
    }
  } finally {refiner.release()}
  const child=spawnSync(v.python,['-B','-X','utf8','-c',
    'import sys,runpy;sys.path[:0]=[p for p in sys.argv[1:4] if p];sys.argv=sys.argv[4:];runpy.run_path(sys.argv[0],run_name="__main__")',
    dir,dirname(dir),v.packages??'',join(dir,'replay.py'),v.model,v.bin,v.sayit],{
      input:JSON.stringify({audio:pcm.toString('base64'),ranges,drafts}),encoding:'utf8',windowsHide:true,
      timeout:900000,maxBuffer:32*1024*1024});
  if(child.error||child.status!==0) throw Error('Private evaluation failed '+child.status+' '+child.stderr?.slice(-660));
  const {info,results}=JSON.parse(child.stdout);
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
