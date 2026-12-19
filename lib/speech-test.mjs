// One explicitly requested microphone sample. No HTTP read or playback API.
// Keep the audio and recognition results encrypted in the OS temporary
// directory. Only the local user profile holds the short-lived file key.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { diagnosticRecord } from '../public/speech-diagnostics.js';
import { reviewNumbers } from '../public/speech-numbers.js';
import { revisionGuard, normalizeSpokenNumbers } from '../public/speech-text.js';
import { needsHostContext, contextReason } from '../public/speech-arbitration.js';

const bytesPerMs = 32, maxDuration = 300000, maxHeader = 192 * 1024;
const lifetime = 24 * 3600 * 1000;
export const testRecordingLimit = 4 + maxHeader + maxDuration * bytesPerMs;
const validId = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
function requireSample(ok) {
  if (!ok) throw Object.assign(Error('测试录音数据不完整。'), { status: 400 });
}

export function parseSpeechTest(body) {
  requireSample(Buffer.isBuffer(body) && body.length >= 6 && body.length <= testRecordingLimit);
  const n = body.readUInt32LE();
  requireSample(n > 0 && n <= maxHeader && n+4 < body.length);
  const pcm = body.subarray(n+4);
  let meta;
  try { meta = JSON.parse(body.toString('utf8',4,n+4)); } catch { requireSample(false); }
  requireSample(meta?.version === 1 && meta.bytes === pcm.length && !(pcm.length % 2) &&
    pcm.length <= maxDuration * bytesPerMs && Array.isArray(meta.segments) && meta.segments.length <= 300);
  const duration = Math.ceil(pcm.length / bytesPerMs);
  let previous = 0, lastEnd = 0;
  const segments = meta.segments.map(row => {
    requireSample(Number.isSafeInteger(row?.frame) && row.frame > previous && row.frame <= 100000 &&
      Number.isSafeInteger(row.start) && Number.isSafeInteger(row.end) && row.start >= 0 &&
      row.end > row.start && row.end <= duration && row.end-row.start <= 25000 &&
      row.start >= lastEnd - 320 && row.end > lastEnd);
    previous = row.frame;
    lastEnd = row.end;
    const part = { frame: row.frame, start: row.start, end: row.end };
    if (Number.isInteger(row.gap) && row.gap>=0 && row.gap<=maxDuration) part.gap=row.gap;
    if (['pause','speaker','valley','limit','stop'].includes(row.boundary)) part.boundary=row.boundary;
    for (const k of ['phone','computer','heard','accepted','probe','phrase','tailCheck','bridge','context','outcome','guard','filter']) {
      if (row[k] == null) continue;
      requireSample(typeof row[k] === 'string' && row[k].length <= (k==='context'?240:6000));
      part[k] = row[k];
    }
    return part;
  });
  const stats = Number.isSafeInteger(meta.stats?.at) && meta.stats.at > 0 && meta.stats.at < 8640000000000000 ?
    diagnosticRecord(meta.stats,meta.stats.at) : undefined;
  return { pcm, duration, segments, stats, truncated: meta.truncated === true };
}

// Include gaps and the silence AFTER the last ASR endpoint. A video may
// be audible there even if neither of the live recognizers produced text.
export function replayRanges({ duration, segments }) {
  const ranges = [];
  function gap(start,end) {
    while (end-start >= 700) {
      const until = Math.min(start+16000,end);
      ranges.push({start,end:until,frame:0});
      start = until;
    }
  }
  let at = 0;
  for (const {frame,start,end} of segments) {
    gap(at,start);
    ranges.push({frame,start,end});
    at = Math.max(at,end);
  }
  gap(at,duration);
  return ranges;
}

// The live deadline has passed. Never revise the editor or original
// evidence. Only the encrypted local report gets these extra readings.
export async function supplementContexts(sample,results,decoder,signal) {
  const byId=new Map(results.filter(r=>r.frame && !r.failed).map(r=>[r.frame,r]));
  let budget=3;
  for (let i=1;i<sample.segments.length && budget>0;i++) {
    const part=sample.segments[i], previous=sample.segments[i-1], row=byId.get(part.frame);
    if (signal.aborted) return;
    if (!row || row.context || part.context || part.frame!==previous.frame+1 ||
        part.start<previous.end || part.start-previous.end>4000 || part.end-part.start>8000 ||
        part.filter==='cut' || previous.filter==='cut') continue;
    const prior=previous.accepted || previous.phone;
    const reason=contextReason(prior,part.phone,part.heard || row.text,needsHostContext(part.phone));
    if (!['host','phrase','retry','boundary','countLead'].includes(reason)) continue;
    const count=reason==='retry' || reason==='countLead';
    if (!count && part.end-part.start>6000) continue;
    if (decoder.pauseMs) await wait(decoder.pauseMs,undefined,{signal});
    while (decoder.busy()) await wait(500,undefined,{signal});
    if (signal.aborted) return;
    const end=count?Math.min(part.end,part.start+4000):part.end;
    const lead=Math.max(previous.start,previous.end-(reason==='retry'?5000:reason==='countLead'?3000:2200));
    const audio=Buffer.concat([sample.pcm.subarray(lead*bytesPerMs,previous.end*bytesPerMs),
      sample.pcm.subarray(part.start*bytesPerMs,end*bytesPerMs)]);
    budget--;
    try {
      const text=await decoder.decode(audio,signal);
      if (!signal.aborted && typeof text==='string' && text.trim() && text.length<=240) row.context=text;
    } catch { /* An optional check must not invalidate the per-frame report. */ }
    finally { audio.fill(0); }
  }
}

// The report describes differences, not ground truth. No gap transcript
// is assumed to belong to the owner (or to another speaker).
export function compareSpeechTest(sample, results) {
  const byId=new Map(results.filter(r=>r.frame).map(r=>[r.frame,r]));
  const compact=value=>normalizeSpokenNumbers(value||'').toLowerCase().replace(/[\s，。！？,!?、；：]/g,'');
  const rows=sample.segments.map(p=>{
    const check=byId.get(p.frame), text=p.accepted || p.phone || '';
    const replay=check?.text || '';
    const numeric=reviewNumbers(text,{...p,probe:p.probe || replay});
    const state=check?.failed?'failed':!replay?'empty':compact(text)===compact(replay)?'same':'different';
    const reason=state==='different' ? revisionGuard(text,replay) : '';
    const prefersPhone=state==='different' && p.outcome==='success' && p.filter!=='cut' &&
      !!p.phone && !!p.computer && compact(replay)===compact(p.phone) && compact(text)===compact(p.computer);
    return {frame:p.frame,start:p.start,end:p.end,state,reason,
      ...(prefersPhone?{prefersPhone:true}:{}),
      guard:p.guard,changed:compact(p.phone)!==compact(text),
      numeric:[...numeric.choices.map(c=>({from:c.from,values:c.candidates})),
        ...numeric.repairs.map(c=>({from:c.from,values:[c.to]}))]};
  });
  const gaps=results.filter(r=>!r.frame && r.text?.trim()).map(({start,end})=>({start,end}));
  const conflicts=rows.filter(r=>r.prefersPhone).map(r=>r.frame);
  const supplemented=results.filter(r=>r.frame && r.context).map(r=>r.frame);
  const summary={total:rows.length,different:rows.filter(r=>r.state==='different').length,
    ...(conflicts.length?{conflicts}:{}),
    ...(supplemented.length?{supplemented}:{}),
    missing:rows.filter(r=>r.state==='failed'||r.state==='empty').length,
    numbers:rows.filter(r=>r.numeric.length||r.reason==='number').map(r=>r.frame),
    gaps:gaps.length};
  return {summary,rows,gaps};
}

function seal(data, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',key,iv);
  const encrypted = Buffer.concat([cipher.update(data),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),encrypted]);
}
function open(file,key) {
  const data = readFileSync(file);
  const cipher = createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
  cipher.setAuthTag(data.subarray(12,28));
  return Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]);
}

export function speechTestStore({ dataDir, directory = tmpdir(), now = Date.now, decoder } = {}) {
  const pointer = join(dataDir,'speech-test.local.json');
  const pathFor = (entry,ext) => join(directory,'morai-speech-test-'+entry.id+'.'+ext);
  let timer, active;
  function clear(entry) {
    if (!entry || !validId(entry.id)) return;
    if (active?.id === entry.id) {
      active.controller.abort();
      active = null;
      clearTimeout(timer);
    }
    for (const ext of ['bin','result']) rmSync(pathFor(entry,ext),{force:true});
    rmSync(pointer,{force:true});
  }
  function latest() {
    if (!existsSync(pointer)) return;
    const entry = JSON.parse(readFileSync(pointer,'utf8'));
    requireSample(validId(entry?.id) && Number.isSafeInteger(entry.expires) && /^[0-9a-f]{64}$/.test(entry.key));
    if (entry.expires <= now()) { clear(entry); return; }
    return entry;
  }
  function schedule(entry) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { latest(); } catch { /* retry on next startup or access */ }
    },Math.max(1,entry.expires - now() + 1));
    timer.unref?.();
  }
  async function replay(entry, sample, signal) {
    const rows = [];
    try {
      for (const range of replayRanges(sample)) {
        if (signal.aborted || entry.expires <= now()) return;
        while (decoder.busy()) await wait(500,undefined,{signal});
        const audio = sample.pcm.subarray(range.start * bytesPerMs,range.end * bytesPerMs);
        try {
          const text = await decoder.decode(audio,signal);
          rows.push({...range,text: String(text || '').slice(0,6000)});
        } catch {
          if (signal.aborted) return;
          rows.push({...range,failed:true});
        }
        // Yield between clips so live speech does not wait behind a batch.
        if (decoder.pauseMs) await wait(decoder.pauseMs,undefined,{signal});
      }
      if (!signal.aborted && latest()?.id === entry.id) {
        await supplementContexts(sample,rows,decoder,signal);
        if (signal.aborted || latest()?.id!==entry.id) return;
        const key = Buffer.from(entry.key,'hex');
        const payload={rows,report:compareSpeechTest(sample,rows)};
        writeFileSync(pathFor(entry,'result'),seal(Buffer.from(JSON.stringify(payload)),key),{flag:'wx',mode:0o600});
      }
    } finally { sample.pcm.fill(0); }
  }
  function start() {
    try {
      const entry = latest();
      if (!entry) return;
      schedule(entry);
      if (decoder && !existsSync(pathFor(entry,'result')) && !active) {
        const sample = parseSpeechTest(open(pathFor(entry,'bin'),Buffer.from(entry.key,'hex')));
        begin(entry,sample);
      }
    } catch { /* A missing temp file must not block normal voice input. */ }
  }
  function begin(entry,sample) {
    const controller = new AbortController();
    active = {id:entry.id,controller};
    return replay(entry,sample,controller.signal).catch(()=>{}).finally(()=>{
      if (active?.id === entry.id) active = null;
    });
  }
  function save(body) {
    const sample = parseSpeechTest(body);
    const entry = { id: randomUUID(), key:randomBytes(32).toString('hex'), expires:now()+lifetime };
    const key = Buffer.from(entry.key,'hex');
    mkdirSync(dataDir,{recursive:true,mode:0o700});
    const file = pathFor(entry,'bin');
    const next = pointer+'.'+entry.id;
    try {
      writeFileSync(file,seal(body,key),{flag:'wx',mode:0o600});
      writeFileSync(next,JSON.stringify(entry),{flag:'wx',mode:0o600});
      const previous = latest();
      if (previous) clear(previous);
      renameSync(next,pointer);
    } catch (error) {
      rmSync(file,{force:true});
      rmSync(next,{force:true});
      throw error;
    }
    schedule(entry);
    const completed = decoder && begin(entry,sample);
    return {id:entry.id,expires:entry.expires,completed};
  }
  function read() {
    const entry = latest();
    if (!entry) return;
    const key = Buffer.from(entry.key,'hex'), results = pathFor(entry,'result');
    const sample = parseSpeechTest(open(pathFor(entry,'bin'),key));
    const stored=existsSync(results) ? JSON.parse(open(results,key).toString()) : null;
    // Beta-13 stored just the decoded clips. Keep them readable in place.
    return { ...sample, id:entry.id, expires:entry.expires,
      results:Array.isArray(stored)?stored:stored?.rows ?? null,
      report:Array.isArray(stored)?compareSpeechTest(sample,stored):stored?.report ?? null };
  }
  function summary(id) {
    const entry=latest();
    if (!entry || entry.id!==id) return;
    const path=pathFor(entry,'result');
    if (!existsSync(path)) return {pending:true};
    const payload=JSON.parse(open(path,Buffer.from(entry.key,'hex')).toString());
    if (!Array.isArray(payload)) return payload.report.summary;
    const sample=read();
    try {return sample.report.summary;} finally {sample.pcm.fill(0);}
  }
  function discard(id) {
    const entry = latest();
    if (entry && entry.id === id) clear(entry);
  }
  return {start,save,read,discard,summary};
}
