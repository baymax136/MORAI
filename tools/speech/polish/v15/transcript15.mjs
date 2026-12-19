/** Evaluate the pasted historical transcript when the authorized audio sample has expired.
 * The script and the user's pasted ASR draft are stdin only. Save aggregate scores.
 */
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {score} from '../replay.mjs';
const [python,packages,model,previous,bin,sayit,report]=process.argv.slice(2);
const data=JSON.parse(readFileSync(0,'utf8').trim());
if(!data.draft?.trim()||!data.reference?.trim())throw Error('Provide a test transcript and a reference');
const dir=dirname(fileURLToPath(import.meta.url));
const hash=x=>createHash('sha256').update(x).digest('hex').slice(0,12);
const child=spawnSync(python,['-B','-X','utf8','-c',[
    'import json,sys;from pathlib import Path;from argparse import Namespace',
    'model,previous,bin,sayit,packages,dir=sys.argv[1:]',
    'sys.path[:0]=[model,str(Path(dir).parent),packages]',
    'from compare import sayit as control',
    'from fourteenth import Editor as Prior',
    'from fifteenth import Editor',
    'draft=sys.stdin.read()',
    'edits={version:m(Path(folder)).polish(draft) for version,m,folder in [("1.4",Prior,previous),("1.5",Editor,model)]}',
    'rows,worker=control(Namespace(bin=Path(bin),sayit=Path(sayit),repeat=1,score_empty=True),"4B",{"sample":draft},target_lang="中文")',
    'assert worker["gpu"]',
    'print(json.dumps(dict(worker=worker,models={**edits,"4B":rows["sample"]["text"]})))'
].join('\n'),model,previous,bin,sayit,packages,dir],{input:data.draft,encoding:'utf8',windowsHide:true,timeout:120000});
if(child.error||child.status!==0)throw Error('Text-only comparison failed');
const {worker,models}=JSON.parse(child.stdout);
const rows=Object.entries({asr:data.draft,...models}).map(([model,v])=>({model,...score(data.reference,v)}));
const result={kind:'pasted-transcript-only',reference:hash(data.reference),input:hash(data.draft),worker,rows};
writeFileSync(report,JSON.stringify(result,null,2)+'\n');
console.log(result.reference,rows.map(x=>[x.model,x.characters,x.edits,x.match]));
