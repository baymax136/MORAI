/** Standalone, local, no private transcripts or external dependencies. */
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const root=process.argv[2];
const get=name=>JSON.parse(readFileSync(join(root,name+'.json'),'utf8'));
const samples=['text','voice','pairs'].map(get);
const publicRows=['manual','natural','pairs'].map(get);
const personal=get('comparison');
const cfg=get('model/generator');
for(const r of [...samples,...publicRows]) {
  if(r.model!==cfg.checkpoint || r.engine!==get('training').release['twelfth.py']) throw Error('Unexpected model');
}
if(samples.some(d=>d.rows.length!==(d.suite==='pairs'?48:64))||personal.rows.length!==25)throw Error('Missing data');
const payload={duration:personal.ms,trace:get('pairs').trace,rows:samples.flatMap(d=>d.rows),ambience:publicRows.map(r=>[r.suite,r.summary.all]),personal:personal.rows.map(r=>[r.source,r.model,r.match])};
if (existsSync(join(root,'control.json'))) {
  const control=get('control');
  payload.controls=Object.entries(control).map(([k,v])=>{
    if (v.sha!==get(k).inputs) throw Error('Missing common input');
    return [k,v.summary['英文'].exact,v.summary['中文'].exact,v.summary['英文'].n];
  });
}
if (existsSync(join(root,'comparison-zh.json'))) {
  const chinese=get('comparison-zh');
  if (chinese.sample!==personal.sample||chinese.reference!==personal.reference||chinese.info.targetLang!=='中文')
    throw Error('Personal recording mismatch');
  payload.personalAlt=chinese.rows.filter(r=>r.model==='4B').map(r=>[r.source,r.match]);
}
for(const name of ['upstream','transfer']){
  const result=get(name);
  if(result.model!==cfg.checkpoint)throw Error('Different model in '+name);
  payload[name]=result.summary;
  if(name==='transfer'){
    payload.rows.push(...result.rows.map((r,i)=>({
      ...r,id:i+1,suite:'transfer',stats:{},
      group:(r.known?'表内':'表外')+(r.repair?' · 需纠错':' · 应保留'),
      output:{...r.output,asr:r.input},exact:{...r.exact,asr:!r.repair}
    })));
  }
}
const template=readFileSync(new URL('./review.html',import.meta.url),'utf8');
writeFileSync(join(root,'review.html'),template.replace('/* local results */',()=>JSON.stringify(payload).replaceAll('<','\\u003c')));
