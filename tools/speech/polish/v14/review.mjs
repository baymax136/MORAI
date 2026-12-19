import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const dir=process.argv[2];
const get=n=>JSON.parse(readFileSync(join(dir,n+'.json'),'utf8'));
const txt=get('text'), speech=['natural','upstream','read','large'].map(get), c=get('comparison'), model=get('training');
if([txt,...speech].some(s=>s.model!==model.sha256||s.engine!==model.release['fourteenth.py'])||
    c.info.model!==model.sha256||c.rows.length!==25||txt.rows.length!==96)throw Error('Mismatched run');
const spoken=get('spoken'),warm=get('warm');
if(spoken.model!==model.sha256||warm.model!==model.sha256||spoken.rows.length!==80)throw Error('Wrong panel');
const payload={text:txt,spoken,warm:warm.panels,speech,lat:get('runtime-bench').text,personal:c.rows.map(r=>[r.source,r.model,r.match,r.attempted,r.selected,r.extraMs])};
const html=readFileSync(new URL('./review.html',import.meta.url),'utf8');
writeFileSync(join(dir,'review.html'),html.replace('/*DATA*/',()=>JSON.stringify(payload).replaceAll('<','\\u003c')));
