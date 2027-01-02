/** Standalone, local, no private transcripts or external dependencies. */
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const root=process.argv[2];
const get=name=>JSON.parse(readFileSync(join(root,name+'.json'),'utf8'));
const samples=['text','voice'].map(get);
const publicRows=['verbatim','natural','field','break','cross','hold'].map(get);
const personal=get('comparison');
const cfg=get('model/generator');
for(const r of [...samples,...publicRows]) {
  if(r.model!==cfg.checkpoint || r.engine!==get('training').release['eighth.py']) throw Error('Unexpected model');
}
if(samples.some(d=>d.rows.length!==64)||personal.rows.length!==25)throw Error('Missing data');
const payload={trace:get('hold').trace,rows:samples.flatMap(d=>d.rows),ambience:publicRows.map(r=>[r.suite,r.summary.all]),personal:personal.rows.map(r=>[r.source,r.model,r.match])};
const template=readFileSync(new URL('./review.html',import.meta.url),'utf8');
writeFileSync(join(root,'review.html'),template.replace('/* local results */',()=>JSON.stringify(payload).replaceAll('<','\\u003c')));
