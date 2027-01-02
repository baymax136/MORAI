import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startVoicePreview } from './voice3-preview.mjs';
import { applyFallbackPunctuation, polishTranscript, repairPauseText } from '../public/speech-format.js';

export const voice3Limit = 300 * 32000;
export const voice3Modes = ['auto', 'exact', 'edit'];
export const voice3Stops = [0, 1200, 2300, 3500];

export function voice3Program(root = process.env.MORAI_VOICE_ROOT || 'D:\\MORAI-Models') {
  if (process.platform !== 'win32' || process.arch !== 'x64') return '';
  const dir = join(root, 'morai-voice-30');
  const exe = join(dir, 'MORAI-Input.exe');
  if (![exe, join(dir, 'voice.py'), join(dir, 'version.json'),
    join(root, 'open-speech', 'runtime', 'python', 'python.exe')].every(path => existsSync(path))) return '';
  try {
    const meta = JSON.parse(readFileSync(join(dir, 'input-version.json'), 'utf8'));
    if (meta.name !== 'MORAI-Input' || meta.version !== '3.0' || statSync(exe).size > 1024 * 1024) return '';
    return createHash('sha256').update(readFileSync(exe)).digest('hex') === meta.sha256 ? exe : '';
  } catch { return ''; }
}

export function voiceOptions({ mode, silenceMs, terms, onlineTerms } = {}) {
  return {
    mode: voice3Modes.includes(mode) ? mode : 'auto',
    // The worker's "auto" enables VAD snapshots. Only finish() ends capture.
    auto: silenceMs !== 0 && mode !== 'exact',
    silenceMs: silenceMs && voice3Stops.includes(silenceMs) ? silenceMs : 2300,
    brand: true,
    ...(onlineTerms === true && (mode === 'auto' || mode === 'edit') ? { onlineTerms: true } : {}),
    terms: (Array.isArray(terms) ? terms : []).filter(term => typeof term === 'string' &&
      /^[\p{L}\p{N}_ +#./()（）·-]{1,40}$/u.test(term)).slice(0, 80)
  };
}

// An installed launcher owns both halves of the native protocol. The separate
// model directory can still contain a pre-push-to-talk executable.
export function bundledVoiceProgram() {
  const resources = process.resourcesPath;
  const bundled = resources && process.platform === 'win32' &&
    join(resources, 'app', 'lib') === dirname(fileURLToPath(import.meta.url)) &&
    join(resources, 'voice3', 'MORAI-Input.exe');
  return bundled && existsSync(bundled) ? bundled : '';
}

function startWorker(program, onMessage, onLost) {
  const bundled = bundledVoiceProgram();
  const usePackage = Boolean(bundled);
  const command = usePackage ? bundled : program;
  const args = usePackage ? ['--engine', dirname(dirname(program))] : ['--engine'];
  const child = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  child.once('error', onLost);
  child.once('exit', onLost);
  child.stdin.on('error', onLost);
  child.stdout.on('error', onLost);
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', line => {
    try { onMessage(JSON.parse(line)); } catch { onLost(); }
  });
  return {
    send(msg) {
      if (child.stdin.destroyed || child.stdin.writableLength > 8 * 1024 * 1024) throw new Error('worker unavailable');
      child.stdin.write(JSON.stringify(msg) + '\n');
    },
    close() {
      lines.close();
      child.stdin.end();
      const timer = setTimeout(() => { if (child.exitCode == null) child.kill(); }, 1800);
      timer.unref();
      child.once('exit', () => clearTimeout(timer));
    }
  };
}

// One strictly owned utterance. A cancelled/late inference can never reach the next
// client. Only these four operations can enter the worker from audio clients.
export function createVoiceEngine({ program, launch = startWorker, changed = () => {}, idleMs = 600000,
  preview = launch === startWorker ? startVoicePreview : undefined }) {
  let worker, owner, audioReady, ready, serial = 0, generation = 0, idle, boot, guard;
  let status = 'sleep';
  function stopPreview(turn) {
    if (!turn?.preview) return;
    const task = turn.preview;
    turn.preview = undefined;
    try { task.close(); } catch { /* Optional preview cannot affect ASR. */ }
  }
  function publish(value, termCheck) {
    status = value;
    changed({ status, llm: !!ready?.llm, vad: !!ready?.vad, backend: ready?.asr || '',
      ...(termCheck ? { termCheck } : {}) });
  }
  function unload(status = 'sleep') {
    clearTimeout(boot);
    clearTimeout(idle);
    clearTimeout(guard);
    const previous = worker;
    generation++;
    const turn = owner;
    owner = worker = ready = audioReady = null;
    stopPreview(turn);
    previous?.close();
    publish(status);
    turn?.notify({ event: 'error', reason: status === 'occupied' ? 'occupied' : 'engine' });
  }
  function armIdle() {
    clearTimeout(idle);
    if (!owner && worker && idleMs > 0) idle = setTimeout(() => unload(), idleMs).unref();
  }
  function send(op) {
    try { worker.send(op); } catch { unload('failed'); }
  }
  function release(turn, result) {
    if (turn !== owner) return;
    clearTimeout(guard);
    owner = null;
    stopPreview(turn);
    armIdle();
    if (result) turn.notify(result);
  }
  function pump(turn) {
    if ((!audioReady && !ready) || owner !== turn) return;
    if (!turn.begun) {
      turn.begun = true;
      send({ op: 'begin', id: turn.id, ...turn.options });
      if (owner !== turn) return;
    }
    // Coalesce a cold start or a reconnect into moderately sized chunks. In
    // the live case each packet is forwarded immediately, with no extra timer.
    for (let index = 0; index < turn.queue.length && owner === turn;) {
      let bytes = 0;
      const batch = [];
      while (index < turn.queue.length && bytes + turn.queue[index].length <= 32000) {
        const part = turn.queue[index++];
        batch.push(part);
        bytes += part.length;
      }
      send({ op: 'pcm', id: turn.id, seq: turn.seq++, data: Buffer.concat(batch, bytes).toString('base64') });
    }
    turn.queue = [];
    // An opted-in worker can finalize short audio while its editor warms.
    // It must still return a checked label or wait for normal readiness.
    const early = audioReady?.labelFinish === true && turn.size <= 7 * 32000;
    if (turn.ending && !turn.sentEnd && (ready || turn.options.mode === 'exact' || early) && owner === turn) {
      turn.sentEnd = true;
      send({ op: 'finish', id: turn.id, seq: turn.seq, bytes: turn.size });
    }
  }
  function acknowledge(turn) {
    if (!ready || !turn.acknowledged || turn.notified || owner !== turn) return;
    turn.notified = true;
    turn.notify({ event: 'begun', llm: !!ready.llm, vad: !!ready.vad });
  }
  function receive(msg) {
    if (msg.event === 'fatal') return unload(msg.reason === 'occupied' ? 'occupied' : 'failed');
    // Only a versioned ASR handshake can release buffered audio. The old
    // 'loading' event was progress only. Do not claim the editor is ready.
    if (msg.event === 'loading' && msg.streaming === true && !audioReady && !ready &&
        msg.version === '3.0' && msg.asr && typeof msg.vad === 'boolean') {
      audioReady = msg;
      if (owner) pump(owner);
      return;
    }
    if (msg.event === 'ready') {
      if (ready || !msg.asr || msg.version !== '3.0') return unload('failed');
      clearTimeout(boot);
      ready = msg;
      publish('ready');
      if (owner) {
        const turn = owner;
        acknowledge(turn);
        pump(turn);
      }
      else armIdle();
      return;
    }
    const turn = owner;
    if (!turn || msg.id !== turn.id) return;
    switch (msg.event) {
      case 'begun': turn.acknowledged = true; acknowledge(turn); break;
      case 'draft': {
        // The primary decoder may still be working through the cold backlog.
        // Do not replace a longer preview with the first few buffered frames.
        if (turn.previewMs && msg.audioMs + 250 < turn.previewMs) break;
        stopPreview(turn);
        const draft = [msg.stable, msg.live].filter(Boolean).join('\n');
        if (draft === turn.draft && draft === turn.polished?.raw) break;
        turn.draft = draft;
        // Keep a polished prefix while the decoder appends a new clause.
        // If it revises the earlier words, trust the new full hypothesis.
        if (turn.polished && draft.startsWith(turn.polished.raw)) {
          const tail = draft.slice(turn.polished.raw.length).trimStart();
          turn.notify({ event: 'draft', stable: turn.polished.text, live: tail, audioMs: msg.audioMs });
          break;
        }
        turn.polished = undefined;
        turn.notify({ event: 'draft', stable: msg.stable, live: msg.live, audioMs: msg.audioMs });
        break;
      }
      case 'endpoint': {
        // Workers repeat the endpoint throughout silence. Revise only the
        // current hypothesis, retaining all PCM for the final model pass.
        const draft = turn.draft;
        if (turn.ending || !turn.options.auto || !draft || turn.polished?.raw === draft ||
            !Number.isFinite(msg.audioMs) || turn.size / 32 - msg.audioMs > 450) break;
        const prefix = turn.polished;
        const tail = prefix ? draft.slice(prefix.raw.length).trimStart() : draft;
        const cleaned = applyFallbackPunctuation(polishTranscript(repairPauseText(tail))) || tail;
        const text = [prefix?.text, cleaned].filter(Boolean).join('\n');
        turn.polished = { raw: draft, text };
        if (text !== draft) turn.notify({ event: 'draft', stable: text, live: '', audioMs: msg.audioMs, refined: true });
        break;
      }
      case 'writing': turn.notify({ event: 'writing', draft: msg.draft }); break;
      case 'done': {
        if (!turn.sentEnd) return unload('failed');
        const labelComplete = audioReady?.labelFinish === true && turn.size <= 7 * 32000 &&
          msg.labelComplete === true && msg.mode === 'direct' && turn.options.mode !== 'exact';
        if (!ready && turn.options.mode !== 'exact' && !labelComplete) return unload('failed');
        if ((ready || labelComplete) && turn.options.onlineTerms && msg.termCheck) {
          const { searched, cached, corrected, unconfirmed, ms } = msg.termCheck;
          if ([searched, cached, corrected, unconfirmed, ms].every(n => Number.isSafeInteger(n) && n >= 0))
            publish(ready ? 'ready' : 'warming', { searched, cached, corrected, unconfirmed, ms });
        }
        release(turn, { event: 'done', text: msg.text, draft: msg.draft, mode: msg.mode,
          ...(labelComplete ? { labelComplete: true } : {}),
          llm: !!ready?.llm, audioMs: msg.audioMs, elapsedMs: msg.totalMs });
        break;
      }
      case 'error': release(turn, { event: 'error', reason: 'audio' }); break;
    }
  }
  function warm() {
    if (worker) return;
    const version = ++generation;
    publish('warming');
    boot = setTimeout(() => unload('failed'), 60000).unref();
    try {
      worker = launch(program,
        msg => { if (version === generation) receive(msg); },
        () => { if (version === generation) unload('failed'); });
    } catch { unload('failed'); }
  }
  function open(options, notify) {
    if (owner) throw new Error('busy');
    clearTimeout(idle);
    serial = serial % 2147483646 + 1;
    const turn = owner = { id: serial, options: voiceOptions(options), notify, seq: 0, size: 0, queue: [] };
    function watch(ms) {
      clearTimeout(guard);
      guard = setTimeout(() => {
        if (turn !== owner) return;
        if (turn.ending) unload('failed');
        else cancel('timeout');
      }, ms).unref();
    }
    function cancel(reason) {
      if (turn !== owner) return;
      if (turn.begun && !turn.sentEnd) send({ op: 'abort', id: turn.id });
      turn.queue = [];
      release(turn, reason && { event: 'error', reason });
    }
    watch(20000);
    warm();
    if (owner === turn && !audioReady && !ready && preview && options?.preview !== false) {
      try {
        turn.preview = preview((text, audioMs) => {
          if (owner !== turn || !turn.preview || turn.ending || !text ||
              !Number.isFinite(audioMs) || audioMs <= (turn.previewMs || 0) || audioMs > turn.size / 32) return;
          turn.previewMs = audioMs;
          turn.notify({ event: 'draft', stable: '', live: text, audioMs, provisional: true });
        });
      } catch { /* No CPU model, or child launch failed. Keep the full PCM. */ }
    }
    if (owner === turn) pump(turn);
    return {
      push(bytes) {
        if (owner !== turn || turn.ending) return;
        if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length % 2 || bytes.length > 64000 ||
            turn.size + bytes.length > voice3Limit) return cancel('limit');
        turn.size += bytes.length;
        for (let i = 0; i < bytes.length; i += 32000) turn.queue.push(bytes.subarray(i, i + 32000));
        try { turn.preview?.push(bytes); } catch { stopPreview(turn); }
        watch(20000);
        pump(turn);
      },
      finish(total = turn.size) {
        if (owner !== turn || turn.ending) return;
        if (total !== turn.size || turn.size < 9600) return cancel('audio');
        turn.ending = true;
        stopPreview(turn);
        watch(90000);
        pump(turn);
      },
      close: () => cancel()
    };
  }
  return {
    open, warm, close: () => unload(),
    setIdle(ms) { idleMs = ms; if (ready) armIdle(); },
    get status() { return status; }, get busy() { return !!owner; }
  };
}
