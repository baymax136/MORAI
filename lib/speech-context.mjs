import {contextReason,needsHostContext} from '../public/speech-arbitration.js';

const rate=16000, maxSamples=6*rate, parameterLimit=8*rate;

// Per utterance. References are borrowed from the input stream, before
// gating. The only owned copy is a bounded, short clip for the next turn.
export function contextSource(refiner, signal, words) {
  let chunks=[], size=0, retained=0;
  return {
    push(input) {
      if (!chunks) return;
      size+=input.length;
      retained+=input.length;
      chunks.push(input);
      // Long speech is ineligible for a full second pass. Retain only
      // borrowed views of its ending, for the *next* field's anchor.
      if (size>parameterLimit) {
        while (retained>4*rate) {
          const excess=retained-4*rate;
          const n=Math.min(excess,chunks[0].length);
          if (n===chunks[0].length) chunks.shift();
          else chunks[0]=chunks[0].subarray(n);
          retained-=n;
        }
      }
    },
    take(technical=false) {
      if (!chunks || size<rate/2 || size>parameterLimit || !technical && size>maxSamples) return;
      const audio=new Float32Array(size);
      let at=0;
      for (const input of chunks) { audio.set(input,at); at+=input.length; }
      chunks=null;
      return audio;
    },
    ending() {
      if (!chunks || size<=maxSamples) return;
      const audio=new Float32Array(4*rate);
      let at=audio.length;
      for(let i=chunks.length-1;i>=0 && at>0;i--) {
        const tail=chunks[i].subarray(Math.max(0,chunks[i].length-at));
        at-=tail.length;
        audio.set(tail,at);
      }
      chunks=null;
      return audio;
    },
    busy:()=>signal.aborted || refiner.decode.busy?.()!==false,
    decode:(pcm,deadline)=>refiner.decode(pcm,words,signal,{deadline}),
    clear(){ chunks=null; }
  };
}

// One owner per live paired connection. No saved microphone samples or
// replay requests to a third-party provider. A missing frame breaks history.
export function createContextReview() {
  let previous, expiry, stopped=false, cancel, cost=230;
  function reset() {
    clearTimeout(expiry);
    previous?.audio.fill(0);
    previous=undefined;
  }
  function stop() {
    stopped=true;
    reset();
    cancel?.();
  }
  async function check(frame,unit,preview,text,congested=false) {
    const src=unit.contextSource, info=unit.review;
    if (!src || !info || stopped || previous?.frame>=frame) return {};
    if (info.light || info.skipped || unit.degraded?.() || !text) { reset(); return {}; }
    const heard=unit.acousticCheck();
    const technical=/^(?:(?:最|这|越)?大的?.{1,3}次数|.{1,3}间隔)(?:设置为|调整为|设为|为|是)?/.test(heard);
    const whole=src.take(technical);
    // An unresolved parameter is not a reliable anchor for the next
    // one. In particular, never promote a long, ambiguous port phrase.
    // The duration at the right edge is still a useful acoustic anchor
    // when the field name before it was in dispute. Only the last seconds
    // are used, never the earlier port or an uncertain setting as a value.
    const intervalTail=/间隔.{0,14}(?:秒|分钟)[。！,.，\s]*$/.test(text);
    const audio=whole || ((intervalTail || /部署|服务|网络|协议|连接|超时|客户端|网关|重试|端口/.test(text.slice(-60)) &&
      !needsHostContext(text)) && src.ending?.());
    if (!audio) { reset(); return {}; }
    const prior=previous;
    clearTimeout(expiry);
    previous={frame,audio,text};
    expiry=setTimeout(reset,14000);
    expiry.unref?.();
    if (!prior) return {};
    let pair, reason;
    try {
      if (!whole || prior.frame+1!==frame || !(reason=contextReason(prior.text,preview,heard,info.hostHint))) return {};
      // A completed number probe cannot adjudicate a retry label or host.
      // Only a negotiated host hint can request both within one deadline.
      const count=reason==='retry' || reason==='countLead';
      if (congested || cancel || src.busy() || info.queueMs>180 ||
          !count && (info.missedPreview || unit.numericCheck?.() && !(reason==='host' && info.hostHint)))
        return {contextState:'busy'};
      // Cap normal latency. Reserve time for the primary result, even if
      // native inference cannot be preempted once started.
      const start=performance.now();
      const remaining=Math.min(info.deadline-start-370,2300);
      const maxLength=rate*9;
      // For adjacent settings use the preceding field and the start of
      // this one, leaving unrelated trailing version/command text out.
      const current=count?audio.subarray(0,4*rate):audio;
      // For a clipped phrase use just the last neighbouring field, so a
      // competing number or an earlier self-correction does not enter it.
      const limit=reason==='boundary'?Math.round(2.2*rate):reason==='countLead'?3*rate:maxLength;
      const before=prior.audio.subarray(Math.max(0,prior.audio.length-Math.min(limit,maxLength-current.length)));
      const seconds=(current.length+before.length)/rate;
      const estimate=cost*seconds;
      if (remaining<Math.max(800,estimate*(info.missedPreview?1:.83)) || !Number.isFinite(remaining)) return {contextState:'budget'};
      pair=new Float32Array(before.length+current.length);
      pair.set(before);
      pair.set(current,before.length);
      let timer;
      try {
        const limit=new Promise(resolve=>{
          cancel=()=>resolve('');
          timer=setTimeout(cancel,remaining);
        });
        const input=pair;
        const decode=Promise.resolve(src.decode(input,start+remaining)).finally(()=>input.fill(0));
        pair=null; // Owned by the running inference, even after timeout.
        const replay=await Promise.race([decode,limit]);
        const contextMs=Math.round(performance.now()-start);
        if (stopped || !replay || replay.length>240) return {contextState:'expired',contextMs};
        cost=cost*.7+Math.min(600,contextMs/seconds)*.3;
        return {contextState:reason,contextReplay:replay,contextMs};
      } finally {clearTimeout(timer); cancel=undefined;}
    } catch {
      return {contextState:'unavailable'};
    } finally {
      prior.audio.fill(0);
      pair?.fill(0);
    }
  }
  return {check,reset,stop};
}
