import { connect, createServer } from 'node:net';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createVoiceEngine, voice3Program, voice3Limit, voice3Modes, voice3Stops } from './voice3-engine.mjs';

// Private, per-launch IPC between the Electron parent and its server. Web
// connections can submit bounded PCM only. There is deliberately no route
// from this channel to the hotkey, microphone, overlay or keyboard.
const prefix = '\\\\.\\pipe\\morai-voice3-';
const MAX_PENDING = 8 * 1024 * 1024;
function frames(socket, onMessage, onClose) {
  let line = '';
  socket.setEncoding('utf8');
  socket.on('error', () => socket.destroy());
  socket.on('close', onClose);
  socket.on('data', chunk => {
    try {
      const parts = (line + chunk).split('\n');
      line = parts.pop();
      if (line.length > 131072) throw Error();
      for (const part of parts) {
        if (part.length > 131072 || socket.destroyed) throw Error();
        onMessage(JSON.parse(part));
      }
    } catch { socket.destroy(); }
  });
  return msg => {
    if (socket.destroyed || socket.writableEnded) return;
    if (socket.writableLength > MAX_PENDING) return socket.destroy();
    socket.write(JSON.stringify(msg) + '\n');
  };
}

export async function createVoiceBroker(engine, settings) {
  const name = randomBytes(18).toString('hex'), key = randomBytes(32).toString('hex');
  const sockets = new Set();
  const server = createServer(socket => {
    if (sockets.size >= 8) return socket.destroy();
    sockets.add(socket);
    let session, ended = false;
    socket.setTimeout(6000, () => socket.destroy());
    function output(data) {
      send(data);
      if (data.event === 'done' || data.event === 'error') socket.end();
    }
    const send = frames(socket, msg => {
      if (ended || socket.writableEnded) return socket.destroy();
      if (!session) {
        if (msg.key !== key || msg.op !== 'begin') return socket.destroy();
        const config = settings();
        if (!config.paired) return output({ event: 'error', reason: 'disabled' });
        socket.setTimeout(110000);
        try {
          const mode = voice3Modes.includes(msg.mode) ? msg.mode : config.mode;
          const silenceMs = voice3Stops.includes(msg.silenceMs) ? msg.silenceMs : config.silenceMs;
          session = engine.open({ mode, silenceMs, terms: msg.terms, hold: msg.hold === true,
            ...(config.onlineTerms === true && msg.allowTermSearch === true && mode !== 'exact'
              ? { onlineTerms: true } : {}),
            preview: msg.preview !== false }, output);
          send({ event: 'accepted', warm: engine.status === 'ready', auto: mode !== 'exact' && silenceMs !== 0 });
        } catch { output({ event: 'error', reason: 'busy' }); }
      } else if (msg.op === 'pcm' && typeof msg.data === 'string' && msg.data.length <= 86000) {
        session.push(Buffer.from(msg.data, 'base64'));
      } else if (msg.op === 'finish' && Number.isSafeInteger(msg.bytes)) {
        ended = true;
        session.finish(msg.bytes);
      } else socket.destroy();
    }, () => {
      sockets.delete(socket);
      session?.close();
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(prefix + name, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return {
    environment: () => ({ MORAI_VOICE3_CHANNEL: name + '.' + key }),
    disconnect() { for (const socket of sockets) socket.destroy(); },
    close() { this.disconnect(); server.close(); }
  };
}

export function getVoiceBackend(env = process.env) {
  const channel = env.MORAI_VOICE3_CHANNEL;
  const preferenceFile = env.MORAI_VOICE3_PREFERENCES;
  delete env.MORAI_VOICE3_PREFERENCES;
  // Do not propagate the IPC capability to CLI tools launched from a session.
  delete env.MORAI_VOICE3_CHANNEL;
  if (!channel) {
    if (!env.MORAI_VOICE_ROOT || env.MORAI_VOICE3_DISABLED === '1') return;
    const program = voice3Program(env.MORAI_VOICE_ROOT);
    if (!program) return;
    const engine = createVoiceEngine({ program });
    return {
      open(options, emit) {
        const session = engine.open(options, emit);
        queueMicrotask(() => emit({ event: 'accepted', warm: engine.status === 'ready', auto: options.mode !== 'exact' && options.silenceMs !== 0 }));
        return session;
      },
      close() { engine.close(); }
    };
  }
  if (!/^[0-9a-f]{36}\.[0-9a-f]{64}$/.test(channel)) return;
  const [name, key] = channel.split('.');
  let cached, until = 0;
  function preferences() {
    if (preferenceFile && Date.now() >= until) {
      until = Date.now() + 500;
      try {
        const { paired, onlineTerms, mode } = JSON.parse(readFileSync(preferenceFile, 'utf8'));
        cached = { paired: paired === true, onlineTerms: onlineTerms === true, exact: mode === 'exact' };
      } catch { cached = undefined; }
    }
    return cached;
  }
  return {
    get enabled() { return !preferenceFile || preferences()?.paired === true; },
    // For display only. The broker checks the live desktop preference at begin.
    get termPolicy() {
      const prefs = preferences();
      return { enabled: prefs?.onlineTerms === true, defaultExact: prefs?.exact === true };
    },
    open({ terms, hold, mode, silenceMs, preview, allowTermSearch }, emit) {
      const socket = connect(prefix + name);
      let size = 0, closed = false;
      const send = frames(socket, data => {
        if (closed) return;
        if (data.event === 'done' || data.event === 'error') closed = true;
        emit(data);
      }, () => { if (!closed) emit({ event: 'error', reason: 'engine' }); });
      send({ op: 'begin', key, terms, hold, mode, silenceMs, preview, allowTermSearch: allowTermSearch === true });
      return {
        push(bytes) {
          size += bytes.length;
          send({ op: 'pcm', data: bytes.toString('base64') });
        },
        finish() { send({ op: 'finish', bytes: size }); },
        close() { closed = true; socket.destroy(); }
      };
    }
  };
}

const faults = {
  busy: '另一个输入框正在使用 MORAI Voice，请稍后再试。',
  occupied: '请先关闭独立版 MORAI Voice，再重试。',
  disabled: '电脑已关闭配对语音，请刷新后重试。',
  timeout: '等待录音超时，已保留初稿。',
  limit: '单次录音最长 5 分钟，请分段录制。',
  audio: '未能识别完整语音，请重试。',
  engine: 'MORAI Voice 暂不可用，请检查配对电脑的语音输入设置。'
};

// Adapt Voice 3.0 to the authenticated MORAI streaming endpoint. Older clients
// still understand partial + final + done. Never send whole drafts as append
// events. In particular a reconnect can replay only uncommitted PCM.
export function serveVoice3(ws, backend, { context, hold, modern, valid = () => true, delivery = 'hybrid', preferences = {} }) {
  let turn, ended = false, closed = false, received = 0, packets = 0, accepted = false, watchdog;
  const send = msg => { if (!closed && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); };
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(watchdog);
    turn?.close();
  }
  function fail(reason = 'engine') {
    if (closed) return;
    send({ type: 'error', error: faults[reason] || faults.engine });
    close();
    ws.close(1011, 'Voice unavailable');
  }
  function watch(ms) {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => fail('timeout'), ms).unref();
  }
  function output(msg) {
    if (closed) return;
    if (!valid()) return fail('disabled');
    switch (msg.event) {
      case 'accepted':
        accepted = true;
        watch(20000);
        send({ type: 'ready', model: 'MORAI Voice 3.0', voice3: true, delivery,
          warming: !msg.warm, autoStop: false, heartbeat: true, pauseRefine: !!msg.auto });
        break;
      case 'begun': send({ type: 'voiceReady', llm: msg.llm, vad: msg.vad }); break;
      case 'draft': {
        const text = [msg.stable, msg.live].filter(Boolean).join('\n');
        if (msg.provisional && (!modern || delivery === 'whole')) break;
        if (text) send({ type: msg.provisional ? 'preview' : 'partial', text, audioMs: msg.audioMs, refined: msg.refined });
        break;
      }
      case 'writing':
        if (msg.draft) send({ type: 'partial', text: msg.draft });
        send({ type: 'refining', model: modern ? 'voice3' : 'qwen3' });
        break;
      case 'done':
        if (!ended) return fail();
        if (msg.text) send({ type: 'final', text: msg.text, whole: true, original: msg.draft });
        if (!modern && msg.text && delivery !== 'whole') send({ type: 'replace', text: msg.text, whole: true });
        send({ type: 'done', original: msg.draft || '', voice3: true, mode: msg.mode,
          elapsedMs: msg.elapsedMs, refined: true,
          degraded: !msg.llm && msg.mode !== 'exact' && !(msg.labelComplete === true && msg.mode === 'direct') });
        close();
        ws.close(1000, 'done');
        break;
      case 'error': fail(msg.reason); break;
    }
  }
  function start(info) {
    if (!valid()) return fail('disabled');
    try {
      const terms = Array.isArray(info?.words) ? info.words.slice(0, 80) : [];
      turn = backend.open({ ...preferences, terms, hold: !!hold,
        ...(!modern || delivery === 'whole' ? { preview: false } : {}) }, output);
    } catch { fail('busy'); }
  }
  ws.on('error', close);
  ws.on('close', close);
  watch(6500);
  ws.on('message', (data, binary) => {
    if (closed || ended) return;
    if (!valid()) return fail('disabled');
    try {
      if (!turn && context) {
        if (binary || data.length > 4096) return fail('audio');
        const packet = JSON.parse(data.toString('utf8'));
        if (packet.type !== 'context') return fail('audio');
        return start(packet);
      }
      if (!accepted) return fail('audio');
      if (binary) {
        if (!data.length || data.length > 64000 || data.length % 2) return fail('audio');
        received += data.length;
        if (received > voice3Limit || ++packets > 24000) return fail('limit');
        watch(20000);
        turn.push(data);
        if (packets % 5 === 0) send({ type: 'ack', packets });
      } else {
        if (data.length > 256 || JSON.parse(data.toString('utf8')).type !== 'end') return fail('audio');
        ended = true;
        watch(95000);
        turn.finish();
      }
    } catch { fail('audio'); }
  });
  if (!context) start();
}
