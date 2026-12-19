import {scoreSpeech} from '../speech-benchmark.mjs';
import {normalizeSpokenNumbers} from '../../public/speech-text.js';

// Compare against a separately supplied intended final text. Never put the
// reference in the decoder, a correction rule, a diagnostic or a sample.
function fold(text) {
  return text.replace(/([零〇一二两三四五六七八九十百千]+)\s*次(?!数)/g,
    (_,n)=>normalizeSpokenNumbers('编号'+n).slice(2)+'次').replace(/[\s\p{P}]/gu,'');
}
export function compareReplay(reference,sample,lanes) {
  const expected=fold(reference);
  const detail=sample.stats?.capture?.speakerLog || [];
  const removed=new Set(detail.filter(row=>row.reason==='candidate').map(row=>row.frame));
  const original=sample.segments.filter(p=>p.filter!=='cut'||!removed.has(p.frame)).map(p=>p.accepted??p.phone??'').join('');
  return [['原记录分段稿',original],...lanes.map(([label,result])=>[label,result.text])].map(([label,text])=>{
    const {characters,edits}=scoreSpeech(expected,fold(text));
    return {label,characters,edits,match:Number((100*(1-edits/characters)).toFixed(2))};
  });
}
