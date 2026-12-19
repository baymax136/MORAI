/** Standalone, local, no private transcripts or external dependencies. */
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const root=process.argv[2];
const get=name=>JSON.parse(readFileSync(join(root,name+'.json'),'utf8'));
const samples=['text','voice','pairs'].map(get);
const publicRows=['manual','natural','pairs'].map(get);
const personal=get('comparison');
const cfg=get('model/generator');
for(const r of [...samples,...publicRows]) {
  if(r.model!==cfg.checkpoint || r.engine!==get('training').release['thirteenth.py']) throw Error('Unexpected model');
}
if(samples.some(d=>d.rows.length!==(d.suite==='pairs'?48:64))||personal.rows.length!==25)throw Error('Missing data');
const payload={duration:personal.ms,trace:get('pairs').trace,rows:samples.flatMap(d=>d.rows),ambience:publicRows.map(r=>[r.suite,r.summary.all]),personal:personal.rows.map(r=>[r.source,r.model,r.match])};
const challenge=get('controlled');
const upstream=get('upstream');
if([challenge,upstream].some(d=>d.model!==cfg.checkpoint))throw Error('Unexpected comparison model');
payload.control=challenge.summary;
payload.upstream=upstream.summary;
payload.rows.push(...challenge.rows);
const ambiguity=get("ambiguity");
if(ambiguity.model!==cfg.checkpoint)throw Error("Stale alternate-sense check");
payload.ambiguity=ambiguity.summary;
payload.rows.push(...ambiguity.rows);
if (payload.rows.length!==256 || personal.info.targetLang!=='中文')throw Error('Incomplete results');
const template=readFileSync(new URL('./review.html',import.meta.url),'utf8');
writeFileSync(join(root,'review.html'),template.replace('/* local results */',()=>JSON.stringify(payload).replaceAll('<','\\u003c')));
