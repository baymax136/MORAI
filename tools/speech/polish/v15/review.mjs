import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const root=process.argv[2];
const get=k=>JSON.parse(readFileSync(join(root,k+'.json'),'utf8'));
const text=get('text'), spoken=get('spoken'), prior=get('prior'), meta=get('training'),initial=get('initial');
const live=['natural','upstream','read','large'].map(get);
for(const item of [text,spoken,prior,...live]) if(item.model!==meta.sha256||item.semantic!==text.semantic) throw Error('Mismatched evaluations');
const result={sets:{text,spoken,prior},initial:initial.text.summary.all,live,legacy:get('legacy'),history:get('history').rows,
    reserve:get('reserve'),time:get('runtime-bench').text};
const page=readFileSync(new URL('./review.html',import.meta.url),'utf8');
writeFileSync(join(root,'review.html'),page.replace('/*DATA*/',()=>JSON.stringify(result).replaceAll('<','\\u003c')));
