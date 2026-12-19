import { listenOnPhone } from '../public/phone-speech.js';

// Re-decoding can omit an aside that the original streaming model heard.
// Only project a measured gap between two unique, unchanged flanks (or
// a verified utterance edge). Never reuse offsets on a changed draft.
export function projectSpeakerCut(cut,fresh,saved) {
  if (!fresh || !saved || cut.end>fresh.length || cut.start<0 || cut.end<cut.start) return;
  if (fresh===saved) return cut.end>cut.start ? cut : undefined;
  if (!cut.quiet) return;
  const compact=s=>s.replace(/[\s，。？！、；：,.?!;:]/g,'');
  const source=compact(fresh), target=compact(saved);
  const left=compact(fresh.slice(0,cut.start)).slice(-5);
  const right=compact(fresh.slice(cut.end)).slice(0,5);
  const single=key=>!key || key.length>=4 && [source,target].every(s=>
    s.includes(key) && s.indexOf(key)===s.lastIndexOf(key));
  if (!single(left) || !single(right) || !left && !right) return;
  const first=left?target.indexOf(left)+left.length:0, last=right?target.indexOf(right):target.length;
  const size=compact(fresh.slice(cut.start,cut.end)).length;
  if (last-first<2 || last-first>18 || (size?Math.abs(last-first-size)>3:!left || !right)) return;
  const offsets=[];
  for (let i=0;i<saved.length;i++) if (compact(saved[i])) offsets.push(i);
  return {...cut,start:offsets[first],end:offsets[last-1]+1};
}

// Pure offline playback of immutable native events and the recorded paired
// responses. No WebSocket, microphone, uploader or modification of the sample.
export async function replaySpeechSample(sample, {native,format={}}={}) {
  const capture=sample.stats?.capture || {};
  const rows=new Map((capture.segmentLog||[]).map(r=>[r.frame,r]));
  const replays=new Map((sample.results||[]).filter(r=>!r.failed).map(r=>[r.frame,r.text]));
  const segments=sample.segments;
  const saved=new Map(segments.map(p=>[p.frame,p]));
  const speakerLog=native?.speakerLog ?? capture.speakerLog ?? [];
  const original=segments.filter(p=>p.filter==='cut').map(p=>p.frame);
  const filteredFrames=native?.filteredFrames ?? speakerLog.filter(r=>
    r.reason==='candidate' && (r.confirmed || original.includes(r.frame))).map(r=>r.frame);
  const session={controller:new AbortController(),deliveryMode:'whole',canRestore:()=>true};
  let text='', result, current;
  const settings={mode:'paired',focus:capture.focus,share:true,livePcm:true,canShare:()=>true,
    speakerCheck:!!native || capture.speakerCheck===true,
    speakerFilter:!!native || capture.speakerFiltered!=null,
    takeSample:()=>({finish(_,parts){current=parts;},cancel(){}})};
  const android={async listenLocal(_,emit) {
    for(const p of segments) {
      const row=rows.get(p.frame);
      // Older versions saved a recovery flag without the short tail pass.
      // Require an independent decode to supply any missing final syllable.
      const tailCheck=p.tailCheck ?? (row?.ending==='restored' ? replays.get(p.frame)?.slice(-80) : undefined);
      emit({type:'final',frame:p.frame,text:p.phone || '',audioStartMs:p.start,audioEndMs:p.end,
        gap:row?.gap??p.gap,boundary:row?.boundary??p.boundary,tailCheck,bridge:p.bridge});
    }
    return {speakerLog,filteredFrames,speakerCuts:native?.speakerCuts};
  }};
  const channel=(_settings,_context,_signal,deliver)=>({
    push(e){
      if(e.type!=='final') return;
      const p=saved.get(e.frame);
      if(!p.computer || p.outcome==='timeout') return;
      deliver({frame:p.frame,text:p.computer,replay:p.heard,numericProbe:p.probe,phraseProbe:p.phrase,
        contextReplay:p.context,contextState:p.contextState ?? rows.get(p.frame)?.contextState ?? (p.context?'conflict':undefined),
        contextMs:p.contextMs,skipped:p.outcome==='skipped',degraded:p.outcome==='fallback'});
    },
    async finish(){}, close(){}
  });
  await listenOnPhone(android,settings,session,format,msg=>{
    if(msg.type==='final') text=msg.text;
    if(msg.type==='done') result=msg;
  },channel);
  const changes=[];
  for (const [frame,part] of current) {
    const p=saved.get(frame);
    const was=original.includes(frame)?'':p.accepted;
    const now=result.omit.includes(frame)?'':part.text;
    if(was!==now || part.log.join) changes.push({frame,was,now,join:part.log.join,
      decision:part.log.decision,guard:part.log.guard});
  }
  return {text,changes,original,omitted:result.omit,log:result.capture.segmentLog,review:result.capture.review};
}
