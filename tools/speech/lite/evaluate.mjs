// Offline replay. The reference is read only after all decoders have finished.
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createNearFieldGate } from '../../../public/voice-focus.js';
import { createLocalStreamingAsr } from '../../../lib/local-streaming-asr.mjs';
import { importLite } from '../../../lib/speech-lite.mjs';
import { parseArgs } from 'node:util';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import sherpa from 'sherpa-onnx-node';
import { moraiData } from '../../../lib/long-pairing.mjs';
import { speechTestStore } from '../../../lib/speech-test.mjs';
import { pcm16ToFloat32 } from '../../../lib/local-streaming-asr.mjs';
import { foregroundRanges } from '../../../lib/speech-open.mjs';
import { scoreSpeech } from '../../speech-benchmark.mjs';
import { polishTranscript, applyFallbackPunctuation } from '../../../public/speech-format.js';
import { normalizeSpokenNumbers } from '../../../public/speech-text.js';
import { liteCorrect } from '../../../public/speech-lite.js';

const { values } = parseArgs({ options: {
  wav:{type:'string'}, pack:{type:'string'}, work:{type:'string'}, reference:{type:'string'}, report:{type:'string'}, text:{type:'boolean'},
  android:{type:'string'}, desktop:{type:'string'}, model:{type:'string', multiple:true}, beam:{type:'boolean'}, full:{type:'boolean'}, expect:{type:'string'}
}});
if ((!values.reference && !values.text) || (!values.work && !values.pack))
  throw Error('需要 --pack 或 --work，以及 --reference 或 --text');
function readWav(path) {
  if (statSync(path).size > 32 * 1024 * 1024) throw Error('录音文件过大');
  const wav = readFileSync(path);
  if (wav.toString('ascii',0,4) !== 'RIFF' || wav.toString('ascii',8,12) !== 'WAVE') throw Error('需要 WAV 文件');
  let valid = false;
  for (let i=12; i+8<=wav.length;) {
    const tag = wav.toString('ascii',i,i+4), size = wav.readUInt32LE(i+4);
    i += 8;
    if (i+size>wav.length) throw Error('录音不完整');
    if (tag === 'fmt ') valid = size>=16 && wav.readUInt16LE(i) === 1 && wav.readUInt16LE(i+2) === 1 &&
      wav.readUInt32LE(i+4) === 16000 && wav.readUInt16LE(i+14) === 16;
    if (tag === 'data' && valid && size && !(size % 2)) return {pcm:wav.subarray(i,i+size)};
    i += size + (size % 2);
  }
  throw Error('仅支持 16 kHz 单声道 PCM16 WAV');
}
const sample = values.wav ? readWav(values.wav) : speechTestStore({dataDir:moraiData}).read();
if (!sample || sample.truncated || !sample.pcm?.length) throw Error('未找到完整的授权测试录音');
const pcm = sample.pcm;
const digest = createHash('sha256').update(pcm).digest('hex');
if (values.expect && !digest.startsWith(values.expect)) throw Error('测试录音已变化');
const round = n => Math.round(n * 100) / 100;
const compact = value => normalizeSpokenNumbers(value.normalize('NFKC')).toLowerCase()
  .replace(/([零〇一二两三四五六七八九十百千]+)\s*次(?!数)/g, (_,n)=>normalizeSpokenNumbers('编号'+n).slice(2)+'次')
  .replace(/\s/g, '');
const terms = s => compact(s).match(/websql|github|javascript|typescript|python|websocket|docker|redis|nginx|windows|android|linux|kotlin|mysql|postgresql|sqlite|react|rust|vue|java|http[s]?|api|json|html|css|cpu|gpu|dns|tcp|usb/g) || [];
const amounts = s => compact(s).match(/\d+(?:\.\d+)*(?:%|毫秒|秒|次|分钟|小时|gb|mb)?/g) || [];
function count(ref, hyp, extract) {
  const expected = extract(ref), found = extract(hyp);
  let hit = 0;
  for (const word of expected) {
    const i = found.indexOf(word);
    if (i !== -1) { hit++; found.splice(i,1); }
  }
  return { hit, expected:expected.length, extra:found.length };
}
function androidRanges(classes) {
  const {status, stdout, stderr} = spawnSync('java', ['-cp',classes,'com.huivos.morai.ReplayLite'],
    {input:pcm, windowsHide:true, maxBuffer:32*1024*1024});
  if (status !== 0) throw Error(stderr?.toString() || '缺少 Java');
  const ranges = [];
  for (let i=0; i<stdout.length;) {
    const start = stdout.readInt32BE(i), n = stdout.readInt32BE(i+4), pad = stdout.readInt32BE(i+8);
    i += 12;
    if (n < 1 || n > 400000 || start < 0 || i+4*n > stdout.length) throw Error('无效音频片段');
    const wave = new Float32Array(n);
    Buffer.from(wave.buffer).set(stdout.subarray(i,i+4*n));
    ranges.push([start/16,(start+n)/16,wave,pad]);
    i += 4*n;
  }
  stdout.fill(0);
  return ranges;
}

async function desktop(source) {
  const dir = await mkdtemp(join(tmpdir(),'morai-lite-desktop-'));
  try {
    const asr = createLocalStreamingAsr({dataDir:dir});
    await importLite(source, join(asr.modelsRoot,'morai-lite'));
    let start = performance.now();
    const engine = await asr.createSession('morai-lite', {delivery:'stream',refineMode:'qwen3',neuralVad:true});
    const loadMs = round(performance.now()-start);
    if (engine.refineMode !== 'off' || engine.neuralVad || engine.punctuationMode !== 'rule')
      throw Error('意外加载其他模型');
    const gate = createNearFieldGate(16000,'strong');
    const parts = [];
    let firstAudioMs;
    start = performance.now();
    for (let i=0; i<pcm.length; i+=1024) {
      const a = pcm16ToFloat32(pcm.subarray(i,i+1024)), b = new Float32Array(a.length);
      gate(a,b);
      const block = Buffer.alloc(2*b.length);
      for (let j=0;j<b.length;j++) block.writeInt16LE(Math.round(b[j]*32768),j*2);
      for (const event of engine.pushPcm16(block)) {
        if (event.text) firstAudioMs ??= (i+block.length)/32;
        if (event.type === 'final') parts.push(event.text);
      }
    }
    const flush = performance.now();
    for (const event of engine.finish()) if (event.type === 'final') parts.push(event.text);
    const lastFlushMs = round(performance.now()-flush);
    const decodeMs = round(performance.now()-start);
    engine.close();
    return {model:'desktop',loadMs,decodeMs,firstAudioMs,lastFlushMs,parts};
  } finally { await rm(dir,{recursive:true,force:true}); }
}

function decode(model, ranges) {
  const dir = model === 'release' ? values.pack : join(values.work, model);
  let start = performance.now();
  const rec = new sherpa.OnlineRecognizer({
    featConfig:{sampleRate:16000,featureDim:80},
    modelConfig:{transducer:{encoder:join(dir,'encoder.onnx'), decoder:join(dir,'decoder.onnx'), joiner:join(dir,'joiner.onnx')},
      tokens:join(dir,'tokens.txt'), numThreads:2, provider:'cpu', debug:0},
    decodingMethod:values.beam ? 'modified_beam_search' : 'greedy_search',
    maxActivePaths:4, enableEndpoint:0
  });
  const loadMs = round(performance.now()-start);
  start = performance.now();
  let firstMs, flushMs = 0;
  const parts = [];
  for (const [from,to,voice,pad] of ranges) {
    const s = rec.createStream();
    const audio = voice || pcm16ToFloat32(pcm.subarray(from*32,to*32));
    for (let i=0; i<audio.length; i+=512) {
      s.acceptWaveform({sampleRate:16000, samples:audio.subarray(i,i+512)});
      while (rec.isReady(s)) rec.decode(s);
      if (!firstMs && rec.getResult(s)?.text?.trim()) firstMs = from + Math.min(audio.length,i+512)/16;
    }
    const flush = performance.now();
    s.acceptWaveform({sampleRate:16000, samples:new Float32Array(pad || 14400)});
    s.inputFinished();
    while (rec.isReady(s)) rec.decode(s);
    parts.push(rec.getResult(s)?.text?.trim() || '');
    if (!voice) audio.fill(0);
    flushMs = round(performance.now()-flush);
  }
  return {model, loadMs, decodeMs:round(performance.now()-start), firstAudioMs:firstMs, lastFlushMs:flushMs, parts};
}

try {
  const ranges = values.android ? androidRanges(values.android) : values.full ? [[0,pcm.length/32]] : foregroundRanges(pcm);
  const runs = (values.model || (values.pack ? ['release'] : ['base','tuned','lite','mixed-fp','mixed']))
    .map(name => decode(name,ranges));
  if (values.desktop) runs.push(await desktop(values.desktop));
  for (const [,,voice] of ranges) voice?.fill(0);
  const lanes = runs.flatMap(({model, parts}) => {
    if (model === "desktop") return [[model,"stream",parts]];
    const normalized = parts.map(p => applyFallbackPunctuation(polishTranscript(p)));
    const corrected = parts.map(p => applyFallbackPunctuation(polishTranscript(liteCorrect(p))));
    return [[model, 'raw', parts], [model, 'format', normalized], [model, 'rank', corrected]];
  });
  const expected = values.reference ? readFileSync(values.reference === '-' ? 0 : values.reference, 'utf8').trim() : '';
  const scores = lanes.map(([model, stage, parts]) => {
    const text = parts.join('。');
    if (values.text && ['stream','rank'].includes(stage)) console.error(model, parts.join('\n'));
    if (!expected) return {model,stage};
    const {characters,edits} = scoreSpeech(compact(expected), compact(text));
    return {model,stage,characters,edits,match:round(100*(1-edits/characters)),terms:count(expected,text,terms),
      numbers:count(expected,text,amounts)};
  });
  let onsetMs = null;
  for (let at=0; at+640<=pcm.length; at+=640) {
    let energy=0;
    for (let i=at;i<at+640;i+=2) energy += (pcm.readInt16LE(i)/32768)**2;
    if (Math.sqrt(energy/320) >= .025) { onsetMs = at/32; break; }
  }
  const report = {onsetMs, sha256:digest, durationMs:pcm.length/32, layout:values.android ? 'android-strong' : values.full ? 'continuous' : 'foreground',
    method:values.beam ? 'beam4' : 'greedy', spans:ranges.length, retainedMs:ranges.reduce((a,[s,e])=>a+e-s,0),
    runs:runs.map(({parts,...metrics})=>({...metrics,segments:parts.length,
      audioAfterOnsetMs:onsetMs===null ? null : metrics.firstAudioMs-onsetMs})), scores};
  if (values.report) writeFileSync(values.report, JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
} finally { pcm.fill(0); }
