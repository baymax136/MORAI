import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { bundledVoiceProgram, createVoiceEngine, voice3Modes, voice3Program, voice3Stops } from '../lib/voice3-engine.mjs';
import { createVoiceBroker } from '../lib/voice3-bridge.mjs';
import { isVoiceShortcut, voiceShortcuts } from './voice-shortcuts.js';

export { voiceShortcuts };
const defaults = { enabled: false, paired: false, shortcut: voiceShortcuts[0], trigger: 'toggle', mode: 'auto',
  silenceMs: 2300, mic: 'default', resident: false, onlineTerms: false };
const issues = {
  invalid: '语音设置无效，请重新选择。',
  active: '请先完成或取消当前听写。',
  conflict: '此快捷键已被占用，请换一个组合。',
  unsupported: '听写组件版本过旧，请更新 Windows 客户端或本地语音组件。',
  device: '所选麦克风已断开，请重新选择。',
  failed: '语音输入组件未响应，请重试。',
  storage: '无法保存语音设置，请检查用户目录。'
};

export function voicePreferences(value) {
  const { enabled, paired, shortcut, trigger = 'toggle', mode, silenceMs, mic, resident, onlineTerms = false } = value || {};
  if (typeof enabled !== 'boolean' || typeof paired !== 'boolean' || typeof resident !== 'boolean' ||
      typeof onlineTerms !== 'boolean' ||
      !isVoiceShortcut(shortcut) || !['hold', 'toggle'].includes(trigger) ||
      !voice3Modes.includes(mode) || !voice3Stops.includes(silenceMs) ||
      typeof mic !== 'string' || !(mic === 'default' || /^\d{1,6}\|[^\p{C}]{1,64}$/u.test(mic))) throw Error(issues.invalid);
  return { enabled, paired, shortcut, trigger, mode, silenceMs, mic, resident, onlineTerms };
}

// Only status and device choices reach the renderer. The native side owns
// WM_HOTKEY, the focus identity, the overlay and the one-shot commit. The web
// worker never receives a desktop turn ID or any input automation capability.
export function createVoiceInput({ directory, publish, program = voice3Program(), launch, engineProgram = program,
  helperProgram = bundledVoiceProgram() || program, spawnHelper = spawn }) {
  const file = join(directory, 'voice-input.json');
  const pending = new Map();
  let config = defaults, devices = [], activity = 'idle', worker = { status: 'sleep' };
  let registered = false, issue = '', helper, broker, session, request = 0, saving = false, quitting = false, retries = 0, timer;
  const engine = createVoiceEngine({ program: engineProgram, launch, changed(value) { worker = value; update(); } });

  function snapshot() {
    return { ...config, devices, activity, registered, issue, worker };
  }
  function update() {
    if (!quitting) publish(snapshot());
  }
  function control(data) {
    if (!helper?.stdin.writable || helper.stdin.writableLength > 524288) return false;
    helper.stdin.write(JSON.stringify(data) + '\n');
    return true;
  }
  function release() {
    const previous = session;
    session = null;
    previous?.stream?.close();
  }
  function startTurn(id) {
    if (!registered || !config.enabled || session || !Number.isSafeInteger(id) || id < 1) {
      control({ op: 'engine', event: 'error', id, reason: 'busy' });
      return;
    }
    const current = session = { id };
    if (engine.status !== 'ready') control({ op: 'engine', event: 'warming', id });
    try {
      // Hold is local to the Windows gesture. The paired phone and web choose
      // their own end-of-speech behavior, including their own pause duration.
      current.stream = engine.open({ ...config, hold: config.trigger === 'hold' }, message => {
        if (session !== current) return;
        const ok = control({ op: 'engine', ...message, id });
        if (!ok || message.event === 'error' || message.event === 'done') release();
      });
    } catch {
      release();
      control({ op: 'engine', event: 'error', id, reason: 'busy' });
    }
  }
  function handle(msg) {
    if (quitting) return;
    switch (msg.event) {
      case 'configured': pending.get(msg.request)?.(msg); break;
      case 'devices':
        devices = msg.devices.filter(d => typeof d.name === 'string' && typeof d.id === 'string').slice(0, 256)
          .map(({ name, id }) => ({ name, id }));
        update();
        break;
      case 'status':
        if (['idle', 'checking', 'listening', 'finishing', 'delivering', 'pending'].includes(msg.status)) {
          activity = msg.status;
          update();
        }
        break;
      case 'start': startTurn(msg.id); break;
      case 'cancel': if (session && msg.id === session.id) release(); break;
      case 'pcm':
        if (session && msg.id === session.id) session.stream.push(Buffer.from(msg.data, 'base64'));
        break;
      case 'finish':
        if (session && msg.id === session.id) session.stream.finish(msg.bytes);
        break;
    }
  }
  function runHelper() {
    if (helper) return;
    clearTimeout(timer);
    const proc = helper = spawnHelper(helperProgram, ['--desktop'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      if (helper !== proc) return;
      try { handle(JSON.parse(line)); } catch { proc.kill(); }
    });
    function lost() {
      if (helper !== proc) return;
      helper = null;
      lines.close();
      release();
      for (const notify of pending.values()) notify({ error: 'failed' });
      registered = false;
      activity = 'idle';
      if (quitting) return;
      issue = issues.failed;
      update();
      if (retries++ < 2) timer = setTimeout(() => void activate(), 2000 * retries).unref();
    }
    proc.once('error', lost);
    proc.once('exit', lost);
    proc.stdin.on('error', () => proc.kill());
    proc.stdout.on('error', () => proc.kill());
  }
  function configure(next) {
    runHelper();
    const id = ++request;
    return new Promise(resolve => {
      const timeout = setTimeout(() => { helper?.kill(); finish('failed'); }, 9000);
      function finish(error) {
        clearTimeout(timeout);
        pending.delete(id);
        resolve(error && (issues[error] || issues.failed));
      }
      pending.set(id, reply => {
        if (!reply.error && next.enabled && next.trigger === 'hold' && reply.hold !== true) {
          finish('unsupported');
          return;
        }
        finish(reply.error);
      });
      if (!control({ op: 'configure', request: id, enabled: next.enabled, shortcut: next.shortcut,
        trigger: next.trigger, mic: next.mic, silenceMs: next.silenceMs })) finish('failed');
    });
  }
  function syncWorker() {
    if (!config.paired) broker?.disconnect();
    engine.setIdle(config.resident ? 0 : 600000);
    if (registered || config.paired) engine.warm();
    else engine.close();
  }
  async function activate() {
    if (quitting) return;
    try {
      issue = await configure(config);
      registered = config.enabled && !issue;
    } catch { issue = issues.failed; }
    if (quitting) return;
    update();
    syncWorker();
  }
  async function save(value) {
    if (!program || quitting) throw Error(issues.failed);
    if (saving || activity !== 'idle') throw Error(issues.active);
    const next = voicePreferences(value);
    const tmp = file + '.' + process.pid + '.new';
    saving = true;
    try {
      await writeFile(tmp, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 }).catch(() => { throw Error(issues.storage); });
      const error = await configure(next);
      if (error) {
        if (error === issues.unsupported) await activate();
        throw Error(error);
      }
      try { await rename(tmp, file); }
      catch {
        await activate();
        throw Error(issues.storage);
      }
      config = next;
      registered = next.enabled;
      issue = '';
      retries = 0;
      syncWorker();
      update();
      return snapshot();
    } finally {
      saving = false;
      await rm(tmp, { force: true }).catch(() => {});
    }
  }
  return {
    async start() {
      if (!program) return;
      try { config = voicePreferences(JSON.parse(await readFile(file, 'utf8'))); } catch {}
      update();
      broker = await createVoiceBroker(engine, () => config);
      void activate();
    },
    env: () => broker ? { ...broker.environment(), MORAI_VOICE3_PREFERENCES: file } : {},
    refresh: () => { if (helper) control({ op: 'devices' }); },
    snapshot, save,
    close() {
      quitting = true;
      clearTimeout(timer);
      release();
      broker?.close();
      engine.close();
      const proc = helper;
      if (proc) {
        control({ op: 'quit' });
        proc.stdin.end();
        return new Promise(resolve => {
          const stop = setTimeout(() => { proc.kill(); resolve(); }, 2000);
          proc.once('exit', () => { clearTimeout(stop); resolve(); });
        });
      }
    }
  };
}
