import { createHash } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { join } from 'node:path';
import { availableParallelism } from 'node:os';

export const senseVoice = {
  id: 'sensevoice-int8',
  name: 'SenseVoice 本地二次识别',
  repo: 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17',
  revision: '2365baeacb507f821a0c8120fcee3d484dba7a07',
  files: [
    { name: 'model.int8.onnx', minBytes: 239233841, sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51' },
    { name: 'tokens.txt', minBytes: 315894, sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc' }
  ]
};

export const qwen3 = {
  id: 'qwen3-asr-int8',
  name: 'Qwen3-ASR 0.6B 高精度精修',
  repo: 'csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25',
  revision: '68818b2313fe77bd06f6a7c5068ff3ef59d02b8a',
  files: [
    { name: 'conv_frontend.onnx', minBytes: 44148281, sha256: 'd22dc4423e0940e49884e903d2ea2f7e5567c14fc1aed97e4e26d6b8f208ef9e' },
    { name: 'encoder.int8.onnx', minBytes: 182491662, sha256: '60748d3e6744a57c9c91e1b17424a6c2990567e8adceb0783940c03ed98fa9d9' },
    { name: 'decoder.int8.onnx', minBytes: 755914231, sha256: '4f6885be5959ae26af3089d38ee7972c5fafbeeb1cf8d5e76eab6d8b61ca5771' },
    { name: 'tokenizer/merges.txt', minBytes: 1671853, sha256: '8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5' },
    { name: 'tokenizer/vocab.json', minBytes: 2776833, sha256: 'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910' },
    { name: 'tokenizer/tokenizer_config.json', minBytes: 12487, sha256: '4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c' }
  ]
};

export const silero = {
  id: 'silero-vad',
  name: 'Silero 语音活动检测',
  files: [{
    name: 'silero_vad.onnx', minBytes: 643854,
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
    sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6'
  }]
};

export async function verifyFile(path, spec) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  if (hash.digest('hex') !== spec.sha256) throw new Error(spec.name + ' 文件校验失败，请重新下载。');
}

// The native decoder is single-owner. Give time-limited phone reviews
// priority, allowing an older desktop job through after two overtakes.
export function serialDecode(run, now = () => performance.now()) {
  const queue = [];
  const rank = item => (item.review?.deadline ?? Infinity) - (item.review?.priority ? 900 : 0);
  let running = false, samplesHeld = 0, overtakes = 0, msPerSecond = 0;
  function remove(job) {
    queue.splice(queue.indexOf(job), 1);
    clearTimeout(job.expiry);
    job.signal?.removeEventListener('abort', job.cancel);
  }
  async function drain() {
    if (running) return;
    running = true;
    while (queue.length) {
      let job = queue[0];
      if (overtakes < 2) {
        for (const next of queue) {
          if (rank(next) < rank(job)) job = next;
        }
      }
      overtakes = job === queue[0] ? 0 : overtakes + 1;
      remove(job);
      const { samples, words, signal, review } = job;
      const start = now(), waited = start - job.at, seconds = samples.length / 16000;
      try {
        if (signal?.aborted) { job.resolve(''); continue; }
        if (review) {
          delete review.queuedAt;
          review.queueMs = Math.round(waited);
          // Only shed delayed work. A slow first cold load should not
          // permanently penalize long utterances or a fast machine.
          const budget = review.deadline - start;
          if (budget <= 0 || (waited > 450 && budget < Math.max(650, msPerSecond * seconds * (review.priority ? .8 : .95)))) {
            review.skipped = true;
            throw Error('本段精修时间不足，保留实时识别结果。');
          }
        }
        if (review) review.startedAt = start;
        const result = await run(samples, words, signal);
        if (result && seconds >= 2 && !signal?.aborted) {
          const cost = Math.min(600, (now() - start) / seconds);
          msPerSecond = msPerSecond ? .75 * msPerSecond + .25 * cost : cost;
        }
        job.resolve(result);
      } catch (error) { job.reject(error); }
      finally {
        if (review && !review.skipped) {
          review.inferenceMs = Math.round(now() - start);
          delete review.startedAt;
        }
        samplesHeld -= samples.length;
      }
    }
    running = false;
  }
  function decode(samples, words = [], signal, review) {
    if (!samples.length || signal?.aborted) return Promise.resolve('');
    if (queue.length + Number(running) >= 24 || samplesHeld + samples.length > 16000 * 144)
      return Promise.reject(new Error('精修队列已满，已保留原文。'));
    samplesHeld += samples.length;
    return new Promise((resolve, reject) => {
      const job = { samples, words, signal, review, resolve, reject, at: now() };
      if (review) review.queuedAt = job.at;
      job.cancel = () => {
        remove(job);
        samplesHeld -= samples.length;
        resolve('');
      };
      signal?.addEventListener('abort', job.cancel, { once: true });
      queue.push(job);
      // An already running native call cannot be preempted. Free waiting
      // audio even if that call never returns. A closing session aborts too.
      if (running && Number.isFinite(review?.deadline)) {
        job.expiry = setTimeout(() => {
          review.skipped = true;
          review.queueMs = Math.round(now() - job.at);
          job.cancel();
        }, Math.max(0, review.deadline - job.at - 650));
      }
      void drain();
    });
  }
  decode.busy = () => running || queue.length > 0;
  return decode;
}

export function createRefiner(root, loadSherpa, model = senseVoice) {
  const dir = join(root, model.id);
  let loading, recognizer, idle;
  function touch() {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (!decode.busy() && !loading) recognizer = null;
      else touch();
    }, 5 * 60_000);
    idle.unref?.();
  }
  function installed() {
    return model.files.every(f => {
      try { return statSync(join(dir, f.name)).size === f.minBytes; } catch { return false; }
    });
  }
  async function ensure() {
    touch();
    if (recognizer) return recognizer;
    if (!installed()) throw new Error('请先下载' + model.name + '。');
    if (!loading) loading = (async () => {
      for (const file of model.files) await verifyFile(join(dir, file.name), file);
      const sherpa = await loadSherpa();
      if (model === silero) {
        // The network has recurrent state. Each microphone needs its own instance.
        const create = () => new sherpa.Vad({
          sileroVad: { model: join(dir, model.files[0].name), threshold: 0.43, windowSize: 512,
            minSilenceDuration: 0.26, minSpeechDuration: 0.10, maxSpeechDuration: 20 },
          sampleRate: 16000, numThreads: 1, provider: 'cpu', debug: 0
        }, 32);
        let first = create();
        recognizer = () => {
          const vad = first || create();
          first = null;
          return vad;
        };
        return recognizer;
      }
      const config = model === qwen3 ? {
        qwen3Asr: {
          convFrontend: join(dir, 'conv_frontend.onnx'), encoder: join(dir, 'encoder.int8.onnx'),
          decoder: join(dir, 'decoder.int8.onnx'), tokenizer: join(dir, 'tokenizer'), hotwords: ''
        },
        tokens: ''
      } : {
        senseVoice: { model: join(dir, 'model.int8.onnx'), language: 'auto', useInverseTextNormalization: 1 },
        tokens: join(dir, 'tokens.txt')
      };
      recognizer = await sherpa.OfflineRecognizer.createAsync({
        featConfig: { sampleRate: 16000, featureDim: 80 },
        modelConfig: { ...config, provider: 'cpu', debug: 0,
          numThreads: model === qwen3 ? Math.min(8, Math.max(2, Math.floor(availableParallelism() / 2))) : 3 },
        decodingMethod: 'greedy_search'
      });
      return recognizer;
    })().finally(() => { loading = null; });
    return loading;
  }

  // Decode in libuv, one utterance at a time. Do not block the server's
  // event loop or retain an unbounded queue of recordings on a slow CPU.
  const decode = serialDecode(async (samples, hotwords, signal) => {
    const rec = await ensure();
    if (signal?.aborted) return '';
    const stream = rec.createStream();
    if (model === qwen3 && hotwords.length) stream.setOption('hotwords', hotwords.join(','));
    // Silence used to detect endpoints is not useful recognition context.
    // Retain 320 ms on either side, including quiet consonants and breath.
    let start = 0, end = samples.length;
    while (start < end && Math.abs(samples[start]) < 0.001) start++;
    while (end > start && Math.abs(samples[end - 1]) < 0.001) end--;
    if (start === end) return '';
    samples = samples.subarray(Math.max(0, start - 5120), end + 5120);
    stream.acceptWaveform({ samples, sampleRate: 16000 });
    const result = await rec.decodeAsync(stream);
    return result.text?.trim() || '';
  });

  function release() {
    if (decode.busy() || loading) throw Object.assign(new Error('本地精修模型正在使用中。'), { status: 409 });
    clearTimeout(idle);
    recognizer = null;
  }
  return { dir, model, installed, ensure, decode, release };
}

// Cut near a low-energy interval between 20 and 24 seconds. Bound only
// queued audio, not dictation length. Never substitute an incomplete prefix.
export function collectUtterances(decode, onUtterance, { phone = false, idle, review } = {}) {
  const rate = 16000, limit = 24 * rate;
  let chunks = [], count = 0, queued = 0, cancelled = false, sealed = false;
  let running = null, preview = null, prefix = null, degraded = false;
  const groups = [], queue = [];
  let group = [];
  const complete = parts => parts.length && parts.every(Boolean) ? parts : null;
  function cancel() {
    cancelled = true;
    prefix = preview = null;
    chunks = [];
    queue.length = groups.length = count = 0;
  }
  async function drain() {
    while (!cancelled && queue.length) {
      const { audio, target, finalIndex, prepared, early } = queue.shift();
      try {
        // Even a cached result must yield until the caller has installed
        // the segment and published its final frame to the composer.
        if (prepared?.text && review) review.prefetched = true;
        // Speech resumed after a verified internal silence in a long
        // utterance. Preserve the entire stream as the comparator and
        // reuse the prefix only with a substantial, non-empty suffix.
        const reuse = !prepared?.text && early?.text && audio.length-early.end>=rate*1.5 &&
          early.text.length>=8 && /[\u3400-\u9fff][，。！？,.!?]?$/.test(early.text) &&
          !/[零一二三四五六七八九十百千点第幺][，。！？,.!?]?$/.test(early.text);
        const text = await (prepared?.text || decode(reuse ? audio.subarray(early.end-1600) : audio));
        if (!cancelled && text && reuse) {
          target.push(early.text);
          if (review) review.prefixes=(review.prefixes||0)+1;
        }
        if (!cancelled) target.push(text || '');
      } catch { degraded = true; target.push(''); }
      finally { queued -= audio.length; }
      // The queue is sequential. Only the last slice may publish an utterance.
      if (!cancelled && finalIndex != null && complete(target) && onUtterance) {
        // Check the tail while we still have the audio. finish() waits for
        // this work too, but the session stops sending live edits on close.
        try { await onUtterance(finalIndex, target, audio); } catch { /* Keep the draft and continue decoding. */ }
      }
    }
  }
  function submit(audio, finalIndex) {
    queued += audio.length;
    if (queued > 96 * rate) { degraded = true; return cancel(); }
    queue.push({ audio, target: group, finalIndex, prepared: finalIndex == null ? null : preview,
      early:finalIndex==null ? null : prefix });
    prefix = preview = null;
    if (!running) running = drain().finally(resume);
  }
  function resume() {
    // A commit can arrive after drain finishes but before this microtask.
    running = !cancelled && queue.length ? drain().finally(resume) : null;
  }
  function flatten() {
    const audio = new Float32Array(count);
    let offset = 0;
    for (const chunk of chunks) { audio.set(chunk, offset); offset += chunk.length; }
    chunks = [];
    count = 0;
    return audio;
  }
  // Start decoding during a likely pause, without cutting the stream or
  // publishing anything until the actual endpoint confirms the boundary.
  function prepare(quietMs) {
    if (preview || running || sealed || cancelled || !count || quietMs < (phone ? 200 : 720) || count >= limit - rate) return;
    if (phone && (review?.light || review?.missedPreview)) return;
    // The native phone will confirm its own endpoint at 512–768 ms.
    // Speculate only on an idle local decoder, never on a cloud provider.
    if (phone && (count < rate || count > 18 * rate || !idle?.())) return;
    // Only start earlier for a truly quiet tail. A quiet syllable or video
    // still occupying the last 160 ms must not create another decode job.
    if (phone && quietMs < 300) {
      let left = 2560;
      for (let i = chunks.length - 1; i >= 0 && left > 0; i--) {
        const chunk = chunks[i];
        for (let j = chunk.length - 1; j >= 0 && left > 0; j--,left--)
          if (Math.abs(chunk[j]) >= .003) return;
      }
    }
    const audio = flatten();
    chunks = [audio];
    count = audio.length;
    const record = preview = { start: count - quietMs * 16, end:count,
      stable: phone && count>=rate*6 && quietMs>=200 &&
        !audio.subarray(count-2880).some(n=>Math.abs(n)>=.003) };
    running = (async () => {
      try { record.text = await decode(audio); } catch { /* retry normally at commit */ }
    })().finally(resume);
  }
  function push(samples, quietMs = 0) {
    if (cancelled || sealed) return;
    if (preview && (count + samples.length - quietMs * 16 > preview.start + 320 ||
        phone && samples.some(sample => Math.abs(sample) >= .003))) {
      if (preview.stable && quietMs<80 && samples.some(n=>Math.abs(n)>.015)) prefix=preview;
      if (phone && review) review.missedPreview = true;
      preview = null;
    }
    while (samples.length && !cancelled) {
      const n = Math.min(limit - count, samples.length);
      chunks.push(samples.subarray(0, n));
      samples = samples.subarray(n);
      count += n;
      // The phone sends a commit immediately after a full 24 s frame.
      // Avoid splitting it a second time at a different syllable on the PC.
      if (count < limit || phone && !samples.length) break;
      const audio = flatten();
      let cut = 22 * rate, lowest = Infinity;
      for (let i = 20 * rate; i + 640 <= limit; i += 320) {
        let power = 0;
        for (let j = i; j < i + 640; j++) power += audio[j] ** 2;
        if (power < lowest) { lowest = power; cut = i + 320; }
      }
      chunks.push(audio.slice(cut));
      count = limit - cut;
      submit(audio.slice(0, cut));
    }
  }
  function commit(hasText) {
    if (cancelled || sealed) return;
    if (hasText && count) submit(flatten(), groups.length);
    else { chunks = []; count = 0; }
    if (hasText && !cancelled) groups.push(group);
    prefix = preview = null;
    group = [];
  }
  async function finish({ grouped = false } = {}) {
    if (sealed) return null;
    sealed = true;
    while (running) await running;
    if (cancelled || count || !groups.length) return null;
    // Keep utterance indices stable even if one of its 24 s slices failed.
    // Only callers with a corresponding draft can recover a missing group.
    const results = groups.map(complete);
    if (grouped) return results;
    return results.every(Boolean) ? results.flat() : null;
  }
  return { push, prepare, commit, finish, cancel, degraded: () => degraded };
}
