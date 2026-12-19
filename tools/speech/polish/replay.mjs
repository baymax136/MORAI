/** Local MORAI-Polish benchmark. The reference enters scoring after inference. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { moraiData } from '../../../lib/long-pairing.mjs';
import { speechTestStore } from '../../../lib/speech-test.mjs';
import { createRefiner, qwen3 } from '../../../lib/speech-refine.mjs';
import { pcm16ToFloat32 } from '../../../lib/local-streaming-asr.mjs';
import { scoreSpeech } from '../../speech-benchmark.mjs';
import { normalizeSpokenNumbers } from '../../../public/speech-text.js';

const folder = dirname(fileURLToPath(import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 12);
const normalize = s => normalizeSpokenNumbers(s.normalize('NFKC')).toLowerCase()
  .replace(/([零〇一二两三四五六七八九十百千]+)\s*次(?!数)/g, (_, n) => normalizeSpokenNumbers('编号'+n).slice(2)+'次')
  .replace(/\s/g,'');
const values = s => s.match(/\d+(?:\.\d+)*(?:%|毫秒|秒|次|分钟|小时|gb|mb)?/g) ?? [];
const technical = s => s.match(/websql|github|javascript|typescript|python|websocket|docker|redis|nginx|windows|android|linux|kotlin|mysql|postgresql|sqlite|react|rust|vue|java|https?|api|json|html|css|cpu|gpu|dns|tcp|usb/g) ?? [];

function hits(a, b) {
  const rest = b.slice();
  for (const entry of a) {
    const index = rest.indexOf(entry);
    if (index >= 0) rest.splice(index,1);
  }
  return { hit:b.length-rest.length, expected:a.length, extra:rest.length, inOrder:JSON.stringify(a) === JSON.stringify(b) };
}

export function score(reference, output) {
  const ref = normalize(reference), hyp = normalize(output);
  const {characters,edits} = scoreSpeech(ref,hyp);
  return { characters, edits, match:+(100*(1-edits/characters)).toFixed(2),
    values:hits(values(ref),values(hyp)), terms:hits(technical(ref),technical(hyp)),
    paragraphs:output.trim().split(/\n+/).length };
}

// Preserve the whole waveform including gaps; choose quiet gaps near even boundaries.
export function coverage(length, segments) {
  const count = Math.ceil(length/(23*16000));
  const gaps = segments.slice(1).flatMap((s,i) => {
    const prev = segments[i].end;
    return s.start-prev >= 256 ? [(prev+s.start)*8] : [];
  });
  const ends = [0];
  for (let i=1;i<count;i++) {
    const mid = Math.round(i*length/count);
    const options = gaps.filter(g => Math.abs(g-mid) < 3*16000 && g > ends.at(-1));
    ends.push(options.sort((a,b) => Math.abs(a-mid)-Math.abs(b-mid))[0] ?? mid);
  }
  ends.push(length);
  return ends.slice(1).map((end,i) => [ends[i],end]);
}

async function paired(pcm, segments) {
  const asr = createRefiner(join(moraiData,'asr-models'), async () => (await import('sherpa-onnx-node')).default, qwen3);
  const parts = [];
  try {
    for (const {start, end} of segments) {
      const audio = pcm16ToFloat32(pcm.subarray(32*start,32*end));
      try { parts.push(await asr.decode(audio)); }
      finally { audio.fill(0); }
    }
  } finally { asr.release(); }
  return parts.join(' ');
}

async function main() {
  const {values: v} = parseArgs({ options:{
    model:{type:'string'}, baseline:{type:'string'}, python:{type:'string'}, packages:{type:'string'}, bin:{type:'string'},
    sayit:{type:'string'}, expect:{type:'string'}, reference:{type:'string'}, report:{type:'string'},
    repeat:{type:'string',default:'3'}, versions:{type:'string',default:'1.7B,4B,9B'},
    text:{type:'boolean'}, 'skip-paired':{type:'boolean'}
  }});
  for (const key of ['model','python','bin','sayit','reference','report']) {
    if (!v[key]) throw Error('Missing --'+key);
  }
  const sample = speechTestStore({dataDir:moraiData}).read();
  if (!sample || sample.truncated || !sample.segments.length) throw Error('需要完整的本机授权测试留样');
  const {pcm,segments} = sample;
  const id = hash(pcm);
  try {
    if (v.expect && id !== v.expect) throw Error('留样已经变更');
    const ranges = {fixed:segments.map(s => [s.start*16,s.end*16]),full:coverage(pcm.length/2,segments)};
    const drafts = {phone:segments.map(s=>s.phone ?? '').join(' ')};
    if (segments.every(s => typeof s.accepted === 'string' && s.filter !== 'cut')) {
      drafts.accepted = segments.map(s=>s.accepted).join(' ');
    }
    if (!v['skip-paired']) drafts.paired = await paired(pcm,segments);
    const child = spawnSync(v.python, ['-B','-X','utf8','-c',
      'import sys,runpy;sys.path[:0]=[p for p in sys.argv[1:3] if p];sys.argv=sys.argv[3:];runpy.run_path(sys.argv[0],run_name="__main__")',
      folder,v.packages ? resolve(v.packages) : '',join(folder,'compare.py'),'--model',v.model,'--bin',v.bin,
      '--sayit',v.sayit,'--repeat',v.repeat,...(v.baseline ? ['--baseline',v.baseline] : []),
      '--versions',...v.versions.split(',').filter(Boolean)], {
      input:JSON.stringify({audio:pcm.toString('base64'),ranges,drafts}), encoding:'utf8', windowsHide:true,
      timeout:900000, maxBuffer:32*1024*1024
    });
    if (child.error) throw child.error;
    if (child.status !== 0) throw Error('Comparison stopped '+child.status+' '+child.stderr.slice(-1500));
    const {info,results} = JSON.parse(child.stdout);
    const reference = readFileSync(v.reference === '-' ? 0 : v.reference,'utf8').trim();
    const report = {sample:id,reference:hash(reference),ms:sample.duration,counts:{fixed:segments.length,full:ranges.full.length},
      info, rows:[]};
    for (const [model, group] of Object.entries(results)) {
      for (const [source,{text,...timing}] of Object.entries(group)) {
        const stats = score(reference,text);
        console.log(source,model,stats.match,stats.edits,stats.values.hit,stats.terms.hit,timing.ms ?? '');
        if (v.text) console.log(text);
        report.rows.push({source,model,...timing,...stats});
      }
    }
    writeFileSync(v.report, JSON.stringify(report,null,2)+'\n');
  } finally { pcm.fill(0); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
