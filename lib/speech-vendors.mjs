import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import WebSocket from 'ws';

export const providers = ['aliyun', 'doubao', 'tencent'];

export function vendorCredentials(input, previous = {}) {
  const entries = {};
  for (const id of providers) {
    const next = input?.[id], old = previous?.[id];
    if (next?.clear) continue;
    const value = field => typeof next?.[field] === 'string' && next[field].trim() || old?.[field] || '';
    const key = value('key');
    if (!key) continue;
    if (!/^[!-~]{1,512}$/.test(key)) throw Error('云端复核密钥格式无效。');
    if (id === 'aliyun') {
      const workspace = value('workspace');
      if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(workspace)) throw Error('请填写百炼北京地域的业务空间 ID。');
      entries[id] = { workspace, key };
    } else if (id === 'tencent') {
      const appId = value('appId'), secretId = value('secretId');
      if (!/^\d{1,20}$/.test(appId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(secretId))
        throw Error('请填写腾讯云 AppID 和 SecretId。');
      entries[id] = { appId, secretId, key };
    } else entries[id] = { key };
  }
  return entries;
}

export function activeVendor(config) {
  const id = config.refineMode;
  return config.mode === 'local-stream' && config.localOnly === false && providers.includes(id) &&
    config.vendorKeys?.[id]?.key ? id : '';
}

// Doubao v3 binary protocol, no compression on the uplink. The server may
// include sequence numbers, event IDs and a gzipped JSON response.
function packet(kind, data) {
  const header = Buffer.from([0x11, kind, kind === 0x10 ? 0x10 : 0, 0, 0, 0, 0, 0]);
  header.writeUInt32BE(data.length, 4);
  return Buffer.concat([header, data]);
}
function doubaoReply(data) {
  const flags = data[1] & 15;
  if (data[1] >> 4 !== 9 || data[0] >> 4 !== 1) throw Error('识别失败。');
  const offset = (data[0] & 15) * 4 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0);
  const size = data.readUInt32BE(offset);
  if (data.length !== offset + 4 + size) throw Error('响应不完整。');
  const body = data.subarray(offset + 4);
  const msg = JSON.parse((data[2] & 15) === 1 ? gunzipSync(body, { maxOutputLength: 1024 * 1024 }) : body);
  if (msg.code) throw Error('云端识别失败。');
  const result = msg.result ?? msg.payload_msg?.result;
  const done = !!(flags & 2) || !!msg.is_last_package;
  const sentences = result?.utterances;
  // An empty end packet must never promote a transient hypothesis.
  const stable = sentences?.length && sentences.every(part => part.definite === true);
  const text = stable || (done && !sentences?.length) ? result?.text : undefined;
  return { text, done };
}

export function vendorProtocol(id, credentials, near = false) {
  const token = randomUUID(), { key } = credentials;
  const parts = new Map();
  const joined = () => [...parts.values()].join('');
  if (id === 'aliyun') {
    const task = (action, payload = {}) => JSON.stringify({
      header: { action, streaming: 'duplex', task_id: token }, payload: { input: {}, ...payload }
    });
    return {
      url: 'wss://' + credentials.workspace + '.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference',
      headers: { Authorization: 'Bearer ' + key },
      start: task('run-task', { task_group: 'audio', task: 'asr', function: 'recognition',
        model: 'qwen-audio-3.1-asr-flash-message', parameters: { format: 'pcm', sample_rate: 16000,
          disfluency_removal_enabled: true, max_sentence_silence: 800,
          ...(near ? { vad_model: 'near_meeting_16k' } : {}) } }),
      audio: bytes => bytes, end: task('finish-task'),
      receive(data) {
        const { header, payload } = JSON.parse(data);
        if (header.task_id && header.task_id !== token) throw Error('任务不匹配。');
        if (header.event === 'task-failed') throw Error('云端识别失败。');
        const sentence = payload?.output?.sentence;
        if (sentence?.sentence_end && !sentence.heartbeat)
          parts.set(sentence.sentence_id ?? sentence.begin_time, sentence.text);
        return { ready: header.event === 'task-started', done: header.event === 'task-finished', text: joined() };
      }
    };
  }
  if (id === 'doubao') return {
    url: 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async',
    headers: { 'X-Api-Key': key, 'X-Api-Resource-Id': 'volc.seedasr.sauc.duration', 'X-Api-Request-Id': token },
    start: packet(0x10, Buffer.from(JSON.stringify({ user: { uid: token },
      audio: { format: 'pcm', rate: 16000, bits: 16, channel: 1 },
      request: { model_name: 'bigmodel', enable_nonstream: true, enable_punc: true, enable_itn: true,
        show_utterances: true, result_type: 'full' } }))),
    immediate: true, audio: bytes => packet(0x20, bytes), end: packet(0x22, Buffer.alloc(0)), receive: doubaoReply
  };
  if (id !== 'tencent') throw Error('无效的复核服务。');
  const timestamp = Math.floor(Date.now() / 1000);
  const params = new URLSearchParams({ engine_model_type: 'Hy-ASR', expired: String(timestamp + 600),
    needvad: '1', nonce: String(randomInt(1, 2147483647)), secretid: credentials.secretId,
    timestamp: String(timestamp), voice_format: '1', voice_id: token });
  params.sort();
  const base = 'asr.cloud.tencent.com/asr/v2/' + credentials.appId + '?' + params;
  const signature = createHmac('sha1', key).update(base).digest('base64');
  return {
    url: 'wss://' + base + '&signature=' + encodeURIComponent(signature),
    audio: bytes => bytes, end: JSON.stringify({ type: 'end' }),
    receive(data) {
      const msg = JSON.parse(data);
      if (msg.code !== 0) throw Error('云端识别失败。');
      if (msg.result?.slice_type === 2) parts.set(msg.result.index, msg.result.voice_text_str);
      return { ready: true, done: msg.final === 1, text: joined() };
    }
  };
}

// Local endpoint detection stays authoritative. Keep the acoustic evidence
// until the final packet so the same digit/negation guards apply to all ASRs.
export function createVendorPass(open, publish) {
  const live = new Set(), pending = new Set(), groups = [];
  let current, blocks = [], count = 0, cancelled = false, skipped = false, degraded = false;
  function skip() {
    if (current) { current.cancel(); live.delete(current); }
    current = null;
    skipped = degraded = true;
    blocks = [];
  }
  function push(samples, quietMs, voiced) {
    if (cancelled || skipped) return;
    blocks.push(samples);
    count += samples.length;
    if (!current && !voiced) {
      while (blocks.length > 1 && count - blocks[0].length >= 5120) count -= blocks.shift().length;
      return;
    }
    if (count > 40 * 16000 || (!current && live.size >= 4)) return skip();
    try {
      const fresh = !current;
      if (fresh) {
        current = open();
        live.add(current);
      }
      for (const block of fresh ? blocks : [samples]) {
        const pcm = Buffer.allocUnsafe(block.length * 2);
        for (let i = 0; i < block.length; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(block[i] * 32768))), 2 * i);
        current.push(pcm);
      }
    } catch { skip(); }
  }
  function commit(hasText) {
    const stream = current, audio = blocks, length = count, index = groups.length;
    current = null;
    blocks = [];
    count = 0;
    skipped = false;
    if (hasText) groups.push(null);
    if (!stream || !hasText) {
      if (stream) { stream.cancel(); live.delete(stream); }
      if (hasText) degraded = true;
      return;
    }
    const task = stream.finish().then(async text => {
      if (!text || cancelled) { degraded = true; return; }
      const samples = new Float32Array(length);
      let offset = 0;
      for (const block of audio) { samples.set(block, offset); offset += block.length; }
      groups[index] = [text];
      await publish(index, groups[index], samples);
    }).catch(() => { degraded = true; }).finally(() => { pending.delete(task); live.delete(stream); });
    pending.add(task);
  }
  return {
    push, prepare() {}, commit, degraded: () => degraded,
    async finish() { await Promise.all(pending); return cancelled ? null : groups; },
    cancel() { cancelled = true; for (const item of live) item.cancel(); live.clear(); blocks = []; }
  };
}

// Input is 16 kHz mono PCM. Maintain the provider's real-time pace even when
// the phone relay delivers several chunks at once. Never retry paid audio.
export function openVendorUtterance(id, credentials, { near, valid = () => true, Socket = WebSocket } = {}) {
  if (!valid()) throw Error('复核授权已变更。');
  const api = vendorProtocol(id, credentials, near);
  let resolve, ready = false, ended = false, sentEnd = false, closed = false, text = '', timer, due = 0;
  let queue = Buffer.alloc(0);
  const result = new Promise(ok => { resolve = ok; });
  const socket = new Socket(api.url, { headers: api.headers, handshakeTimeout: 5000, maxPayload: 1024 * 1024 });
  let timeout = setTimeout(() => close(), 48000);
  function close(success = false) {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    clearTimeout(timer);
    queue = Buffer.alloc(0);
    if (success && socket.readyState === 1) socket.close();
    else socket.terminate();
    resolve(success && valid() && text.length <= 6000 ? text.trim() : '');
  }
  function pump() {
    if (closed || !ready || sentEnd || timer) return;
    if (!valid() || socket.bufferedAmount > 128 * 1024) return close();
    try {
      if (queue.length >= 6400 || (ended && queue.length)) {
        const delay = due - performance.now();
        if (delay > 1) {
          timer = setTimeout(() => { timer = null; pump(); }, delay);
          return;
        }
        const bytes = queue.subarray(0, 6400);
        queue = queue.subarray(bytes.length);
        socket.send(api.audio(bytes));
        due = performance.now() + bytes.length / 32;
        return pump();
      }
      if (ended) {
        sentEnd = true;
        socket.send(api.end);
      }
    } catch { close(); }
  }
  socket.on('error', () => close());
  socket.on('close', () => close());
  socket.on('open', () => {
    if (closed || !valid()) return close();
    try { if (api.start) socket.send(api.start); } catch { return close(); }
    ready = !!api.immediate;
    pump();
  });
  socket.on('message', data => {
    if (closed || !valid()) return close();
    try {
      const event = api.receive(data);
      if (event.text) text = event.text;
      if (event.done) return close(sentEnd);
      ready ||= event.ready;
      pump();
    } catch { close(); }
  });
  return {
    push(pcm) {
      if (ended || closed) return;
      if (!valid() || queue.length + pcm.length > 32000 * 6) return close();
      queue = Buffer.concat([queue, pcm]);
      pump();
    },
    finish() {
      if (!closed && !ended) {
        ended = true;
        clearTimeout(timeout);
        timeout = setTimeout(() => close(), 10000);
        pump();
      }
      return result;
    },
    cancel: () => close()
  };
}
