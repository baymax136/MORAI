class MoraiPcm16Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.ratio = sampleRate / this.targetRate;
    this.phase = 0;
    this.lastSample = 0;
    this.buffer = new Int16Array(960); // 60ms @ 16kHz for lower first-word latency
    this.offset = 0;
    this.port.onmessage = ({ data }) => {
      if (data !== 'flush' || this.finished) return;
      this.finished = true;
      if (this.offset) {
        const tail = this.buffer.slice(0, this.offset);
        this.offset = 0;
        this.port.postMessage(tail.buffer, [tail.buffer]);
      }
      // Same port, so all PCM (including the partial frame) precedes this ack.
      this.port.postMessage('flushed');
    };
  }

  pushSample(value) {
    const clamped = Math.max(-1, Math.min(1, value));
    this.buffer[this.offset++] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    if (this.offset >= this.buffer.length) {
      const out = this.buffer;
      this.buffer = new Int16Array(960);
      this.offset = 0;
      this.port.postMessage(out.buffer, [out.buffer]);
    }
  }

  process(inputs) {
    if (this.finished) return false;
    const channel = inputs[0]?.[0];
    if (!channel || !channel.length) return true;
    if (Math.abs(this.ratio - 1) < 0.001) {
      for (let i = 0; i < channel.length; i++) this.pushSample(channel[i]);
      return true;
    }
    let pos = this.phase;
    const len = channel.length;
    while (pos < len) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = idx === 0 && pos < 1 ? this.lastSample : channel[Math.max(0, idx - 1)];
      const s1 = channel[idx];
      this.pushSample(s0 + (s1 - s0) * frac);
      pos += this.ratio;
    }
    this.phase = pos - len;
    this.lastSample = channel[len - 1];
    return true;
  }
}

registerProcessor('morai-pcm16-processor', MoraiPcm16Processor);
