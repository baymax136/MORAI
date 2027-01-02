// The recognizer can report an endpoint well after the last spoken syllable.
// Measure quiet time on the 16 kHz input, including silence on both sides of
// a reset. Neither a network stall nor the decoder's flush padding is a pause.
export function createPauseTracker() {
  let samples = 0, power = 0, quietMs = 0, gapMs = null, peak = 0;
  let durationMs = 0;
  return {
    push(audio) {
      for (let i = 0; i < audio.length; i++) {
        power += audio[i] * audio[i];
        if (++samples < 320) continue;
        const rms = Math.sqrt(power / samples);
        peak = Math.max(rms, peak * 0.99);
        durationMs += 20;
        if (rms >= Math.max(0.003, Math.min(0.012, peak * 0.06))) {
          gapMs ??= quietMs;
          quietMs = 0;
        } else quietMs += 20;
        samples = power = 0;
      }
    },
    get gapMs() { return gapMs; },
    get trailingMs() { return gapMs == null ? 0 : quietMs; },
    // Paraformer may be reporting the previous pause after the next word
    // has already started. Avoid cutting that word in half, with a hard cap
    // for continuous speech or a consistently noisy microphone.
    get canReset() { return gapMs == null || quietMs >= 240 || durationMs >= 38000; },
    reset() {
      gapMs = null;
      durationMs = 0;
    }
  };
}

// Hold a short lead-in only during non-speech. Once Silero sees a voice,
// release it in order. Feed silence to the endpoint detector at the original
// cadence so noise filtering cannot join two unrelated sentences.
export function createSpeechGate(detector) {
  const lead = 16000 * 0.32;
  let pending = [], buffered = 0, tail = 0;
  function release(speech) {
    const out = new Float32Array(buffered);
    if (speech) {
      let i = 0;
      for (const part of pending) { out.set(part, i); i += part.length; }
    }
    pending = [];
    buffered = 0;
    return out;
  }
  function detected() {
    let voice = detector.isDetected();
    while (!detector.isEmpty()) {
      voice = true;
      detector.pop();
    }
    return voice;
  }
  return {
    push(samples) {
      if (!detector) return samples;
      pending.push(samples);
      buffered += samples.length;
      try {
        detector.acceptWaveform(samples);
        if (detected()) tail = 3200;
        else tail -= samples.length;
        if (tail > 0) return release(true);
        let muted = 0;
        while (buffered > lead) {
          const n = pending.shift().length;
          muted += n;
          buffered -= n;
        }
        return new Float32Array(muted);
      } catch {
        detector = null;
        return release(true);
      }
    },
    finish() {
      if (!detector) return release(true);
      try {
        detector.flush();
        return release(detected() || tail > 0);
      } catch { return release(true); }
    }
  };
}
