// The same gate runs in an AudioWorklet or in the legacy Web Audio callback.
// Keep gain <= 1 so a quiet room or distant speech is never amplified.
export function createNearFieldGate(rate, mode) {
  const strong = mode === 'strong';
  const minLevel = strong ? 0.025 : 0.011;
  const window = Math.max(1, Math.round(rate * 0.008));
  const attack = 1 - Math.exp(-1 / (rate * 0.002));
  const release = 1 - Math.exp(-1 / (rate * 0.038));
  let sum = 0, count = 0, peak = 0, gain = 0, target = 0, hold = 0;
  // A loud vowel should not set the threshold for the rest of a sentence.
  // Require a full-strength onset for each new phrase. Quieter syllables
  // only extend an existing phrase briefly and cannot renew this allowance.
  const relative = strong ? 0.34 : 0.19;
  let quiet = 0, nearby = 0, soft = 0, onset = 0;
  // Preserve unvoiced consonants just before a vowel. Keep below the
  // shortest stop drain (80 ms), including a partial analysis window.
  const lead = new Float32Array(window * 7);
  let index = 0;
  return (input, output) => {
    for (let i = 0; i < input.length; i++) {
      const sample = input[i];
      sum += sample * sample;
      if (++count >= window) {
        const rms = Math.sqrt(sum / count);
        quiet = rms < 0.004 ? quiet + 1 : 0;
        peak = Math.max(Math.min(rms, 0.22), peak * 0.996);
        // Keep some distance discrimination through a short pause. Reset
        // after 800 ms of quiet so the next phrase can start more softly.
        if (quiet >= 25) peak = Math.min(peak, 0.10);
        if (quiet >= 100) peak = 0;
        const threshold = Math.max(minLevel, peak * relative);
        onset = rms >= threshold ? onset + 1 : 0;
        // 16 ms of nearby voice permits at most 576 ms of softer speech.
        // Genuine silence closes this allowance after 128 ms.
        if (onset >= 2) nearby = 72;
        else if (nearby) nearby--;
        if (quiet >= 16) nearby = 0;
        const floor = Math.max(strong ? 0.015 : 0.009, threshold * 0.40);
        soft = nearby > 0 && rms >= floor ? soft + 1 : 0;
        if (onset || soft >= 2) hold = strong ? 18 : 24;
        else if (hold > 0) hold--;
        target = hold > 0 ? 1 : 0;
        sum = count = 0;
      }
      gain += (target - gain) * (target > gain ? attack : release);
      output[i] = lead[index] * gain;
      lead[index] = sample;
      if (++index === lead.length) index = 0;
    }
  };
}

if (typeof AudioWorkletProcessor !== 'undefined') {
  registerProcessor('morai-near-field', class extends AudioWorkletProcessor {
    constructor(options) {
      super();
      this.applyGate = createNearFieldGate(sampleRate, options.processorOptions.mode);
      this.port.onmessage = ({ data }) => {
        if (data === 'dispose') this.applyGate = null;
      };
    }
    process(inputs, outputs) {
      if (!this.applyGate) return false;
      if (inputs[0]?.[0] && outputs[0]?.[0]) this.applyGate(inputs[0][0], outputs[0][0]);
      return true;
    }
  });
}

const worklets = new WeakMap();
const loaded = new WeakSet();
export async function prepareVoiceFocus(ctx, mode) {
  if (!['near', 'strong'].includes(mode) || !ctx?.audioWorklet || typeof AudioWorkletNode !== 'function') return false;
  try {
    if (!worklets.has(ctx)) worklets.set(ctx, ctx.audioWorklet.addModule(import.meta.url));
    await worklets.get(ctx);
    loaded.add(ctx);
    return true;
  } catch {
    worklets.delete(ctx);
    return false;
  }
}

export function voiceConstraints(mode, autoGainControl = true) {
  return { audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1,
    autoGainControl: mode === 'near' || mode === 'strong' ? false : autoGainControl } };
}

export async function focusMicrophone(raw, mode, sharedContext, { direct = false, immediate = false } = {}) {
  const unchanged = { stream: raw, dispose() {} };
  if (!['near', 'strong'].includes(mode)) return unchanged;
  const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
  let ctx, source, filter, gate, destination;
  function dispose() {
    if (gate?.port) {
      try { gate.port.postMessage('dispose'); } catch { /* already closed */ }
    } else if (gate) gate.onaudioprocess = null;
    for (const node of [source, filter, gate, destination]) node?.disconnect();
    destination?.stream.getTracks().forEach(track => track.stop());
    if (ctx && !sharedContext) void ctx.close().catch(() => {});
  }
  try {
    ctx = sharedContext || new Context();
    if (ctx.state === 'suspended') await ctx.resume();
    source = ctx.createMediaStreamSource(raw);
    filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 100;
    if (immediate ? loaded.has(ctx) : await prepareVoiceFocus(ctx, mode)) {
      try {
        gate = new AudioWorkletNode(ctx, 'morai-near-field', {
          channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1], processorOptions: { mode }
        });
      } catch { worklets.delete(ctx); }
    }
    if (!gate) {
      const applyGate = createNearFieldGate(ctx.sampleRate, mode);
      gate = ctx.createScriptProcessor(512, 1, 1);
      gate.onaudioprocess = event => applyGate(event.inputBuffer.getChannelData(0), event.outputBuffer.getChannelData(0));
    }
    source.connect(filter);
    filter.connect(gate);
    // A PCM consumer in the same AudioContext can use the gate directly.
    // A second MediaStream clock can insert gaps or lose short syllables.
    // MediaRecorder clients still receive a filtered track, never the raw mic.
    if (direct && sharedContext) return { stream: raw, node: gate, dispose };
    destination = ctx.createMediaStreamDestination();
    destination.channelCount = 1;
    gate.connect(destination);
    return { stream: destination.stream, dispose };
  } catch {
    dispose();
    return { ...unchanged, fallback: true };
  }
}
