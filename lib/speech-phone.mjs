import {createContextReview} from './speech-context.mjs';

// The phone owns endpoints. Each binary message carries its native utterance
// id (uint32 LE). A header alone commits it, zero discards it. On negotiated
// local sessions 0x80 + position (0..100) commits with a digit replay hint,
// 0x7f flags an uncertain port subject, 0x7e a fragile transcript. Only
// the presence of a problem is signalled, never the words or digits.
// Keep the authenticated connection and the model, isolate recognizer state.
export function phoneVerification(first, create, send, valid) {
  const context=createContextReview();
  let current = first, frame = 1, bytes = 0, waiting = 0, closed = false;
  let dispatch = Promise.resolve();
  const pending = new Set(), live = new Set([first]), deadlines = new Set();
  const tails = new Map();
  let slow = 0, lightFrames = 0, cooldown = 0, nextProbe = 0;
  function release(session) { if (live.delete(session)) session.close(); }
  function close() {
    closed = true;
    context.stop();
    for (const expire of deadlines) expire();
    for (const session of live) release(session);
  }
  async function consume(data, received) {
    if (closed) return;
    if (!valid() || data.length < 4 || data.readUInt32LE(0) !== frame) throw Error('手机听写片段已失效。');
    const pcm = data.subarray(4);
    if (pcm.length > 1) {
      if ((pcm.length & 1) || (bytes += pcm.length) > 25 * 32000) throw Error('手机语音片段过长。');
      if (!current) {
        current = await create();
        if (closed || !valid()) { current.close(); return; }
        live.add(current);
        // Only shed the optional CPU pass, never the streaming recognizer.
        // Probe again after two sentences or after a long thinking pause.
        if (current.review && (pending.size >= 2 || lightFrames && cooldown > performance.now())) {
          current.review.light = true;
          if (lightFrames) lightFrames--;
        }
      }
      current.pushPcm16(pcm);
      return;
    }
    if (!bytes || !current) throw Error('缺少手机录音片段。');
    const unit = current, id = frame++;
    bytes = 0;
    current = null;
    if (pcm.length) {
      if (pcm[0]===126 && unit.review) unit.review.priority=true;
      else if (pcm[0]===127 && unit.contextSource && unit.review) unit.review.hostHint=true;
      else if (pcm[0]>=128 && pcm[0]<=228 && unit.review) unit.review.numberAt=(pcm[0]-128)/100;
      else { context.reset(); release(unit); return; }
    }
    const inputQueueMs = Math.round(performance.now() - received);
    const info = unit.review;
    const report = result => {
      if (closed || !valid()) return;
      const processingMs = Math.round(performance.now() - received);
      if (info && !info.light && !result.tailDraft) {
        if (result.timedOut || result.skipped || processingMs > 4700) {
          if (++slow >= 2) {
            cooldown = performance.now() + 4000;
            lightFrames = 2;
            slow = 0;
          }
        } else if (!result.degraded) slow = lightFrames = 0;
      }
      send({ type: 'verified', frame: id, inputQueueMs, processingMs,
        queueMs: info?.queuedAt == null ? info?.queueMs : Math.round(performance.now() - info.queuedAt),
        inferenceMs: info?.startedAt == null ? info?.inferenceMs : Math.round(performance.now() - info.startedAt),
        light: info?.light, ...result });
    };
    // Reserve time for the return path through a relay. The phone still
    // owns the end-to-end deadline, including time spent before arrival.
    if (info) {
      info.priority ||= info.hostHint || info.numberAt != null;
      // The cooldown was decided at the first packet. A long sentence
      // can outlive it. Recheck at commit, before finish starts decoding.
      const now=performance.now();
      const idle=!pending.size && waiting<=32000 && (!unit.reviewBusy || !unit.reviewBusy());
      if (info.light && idle && (now>=cooldown || info.priority && now>=nextProbe)) {
        if (now<cooldown) nextProbe=now+4000;
        info.light=false;
      }
      // Leave transport headroom inside the existing 8s round trip.
      info.deadline = received + (info.priority && idle ? 6050 : 5200);
    }
    if (pending.size >= 6) {
      release(unit);
      report({ degraded: true });
      return;
    }
    // Retire a stalled refiner without holding other frames or a closing socket.
    let timer, tailTimer, expire, fallback;
    const deadline = new Promise(resolve => {
      expire = () => resolve({ degraded: true, timedOut: true });
      deadlines.add(expire);
      timer = setTimeout(expire, 7000);
    });
    const review = (async () => {
      const preview = unit.finish().find(event => event.type === 'replace')?.text;
      // Only local CPU refiners expose review. Keep the complete streaming
      // pass if the final refinement would outlive the phone's wait window.
      if (unit.review && preview && unit.refine) {
        const schedule = tailDraft => {
          const now = performance.now();
          if (tailDraft) info.deadline = Math.min(info.deadline, now + (info.prefetched ? 2400 : 2050));
          clearTimeout(tailTimer);
          tailTimer = setTimeout(() => fallback({ text: preview, skipped: true, tailDraft }),
            Math.max(0, info.deadline - now));
        };
        schedule(false);
        tails.set(unit, () => schedule(true));
        if (info.light) return { text: preview, skipped: true };
      }
      const text = preview && unit.refine ? await unit.refine(preview) || preview : preview;
      if (!live.has(unit)) return;
      const numericProbe=unit.numericCheck?.();
      const phraseProbe=unit.phraseCheck?.();
      const adjacent=unit.contextSource ? await context.check(id,unit,preview,text,pending.size>1 || waiting>32000) : {};
      return { text, replay: unit.acousticCheck(), degraded: unit.degraded?.(),
        ...adjacent,
        ...(numericProbe ? {numericProbe} : {}),
        ...(phraseProbe ? {phraseProbe} : {}),
        ...(info?.prefixes ? {prefixes:info.prefixes} : {}),
        prefetched: info?.prefetched, skipped: info?.skipped };
    })();
    const early = new Promise(resolve => { fallback = resolve; });
    const task = Promise.race([review, deadline, early]).then(report, () => report({ degraded: true })).finally(() => {
      clearTimeout(timer);
      clearTimeout(tailTimer);
      tails.delete(unit);
      deadlines.delete(expire);
      release(unit);
      pending.delete(task);
    });
    pending.add(task);
  }
  return {
    push(data) {
      if ((waiting += data.length) > 512 * 1024) return Promise.reject(Error('手机听写积压过多。'));
      const received = performance.now();
      dispatch = dispatch.then(() => consume(data, received)).finally(() => { waiting -= data.length; });
      return dispatch;
    },
    async finish() {
      context.stop();
      await dispatch;
      if (bytes || !valid()) throw Error('手机听写片段未完成。');
      // The phone waits up to 3.2 seconds once capture has drained.
      // A queued job can still save its streaming draft if a pass cannot fit.
      const tail = performance.now() + 2900;
      for (const session of live) {
        if (session.review) session.review.deadline = Math.min(tail, session.review.deadline);
        tails.get(session)?.();
      }
      await Promise.all(pending);
    },
    close
  };
}
