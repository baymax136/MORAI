// The same gate runs in an AudioWorklet or in the legacy Web Audio callback.
// Keep gain <= 1 so a quiet room or distant speech is never amplified.
export function createNearFieldGate(rate, mode) {
  const strong = mode === 'strong';
  const minLevel = strong ? 0.025 : 0.011;
  const window = Math.max(1, Math.round(rate * 0.008));
  const attack = 1 - Math.exp(-1 / (rate * 0.002));
  const release = 1 - Math.exp(-1 / (rate * 0.038));
  let sum = 0, count = 0, peak = 0, gain = 0, target = 0, hold = 0;
  // A short delay preserves the beginning of words while measuring their level.
  const lead = new Float32Array(window * 2);
  let index = 0;
  return (input, output) => {
    for (let i = 0; i < input.length; i++) {
      const sample = input[i];
      sum += sample * sample;
      if (++count >= window) {
        const rms = Math.sqrt(sum / count);
        peak = Math.max(rms, peak * 0.998);
        const threshold = Math.max(minLevel, Math.min(0.10, peak * (strong ? 0.34 : 0.19)));
        if (rms >= threshold) hold = strong ? 16 : 24;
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
    }
    process(inputs, outputs) {
      if (inputs[0]?.[0] && outputs[0]?.[0]) this.applyGate(inputs[0][0], outputs[0][0]);
      return true;
    }
  });
}

const worklets = new WeakMap();
export async function prepareVoiceFocus(ctx, mode) {
  if (!['near', 'strong'].includes(mode) || !ctx?.audioWorklet || typeof AudioWorkletNode !== 'function') return false;
  try {
    if (!worklets.has(ctx)) worklets.set(ctx, ctx.audioWorklet.addModule(import.meta.url));
    await worklets.get(ctx);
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

export async function focusMicrophone(raw, mode, sharedContext) {
  const unchanged = { stream: raw, dispose() {} };
  if (!['near', 'strong'].includes(mode)) return unchanged;
  const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
  let ctx, source, filter, gate, destination;
  function dispose() {
    if (gate) gate.onaudioprocess = null;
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
    if (await prepareVoiceFocus(ctx, mode)) {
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
    destination = ctx.createMediaStreamDestination();
    destination.channelCount = 1;
    source.connect(filter);
    filter.connect(gate);
    gate.connect(destination);
    return { stream: destination.stream, dispose };
  } catch {
    dispose();
    return { ...unchanged, fallback: true };
  }
}
