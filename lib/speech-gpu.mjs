import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { serialDecode } from './speech-refine.mjs';

// No HTTP listener, shell, user-provided command or on-demand model download.
// The interpreter and model are provisioned by the desktop owner.
export function createGpuRefiner(root, cpu, launch = spawn) {
  const dir = process.env.MORAI_ASR_GPU_DIR || join(root, 'qwen-gpu');
  const python = join(dir, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const model = join(dir, 'model');
  const script = fileURLToPath(new URL('./speech-gpu.py', import.meta.url));
  const installed = () => existsSync(python) && existsSync(join(model, 'config.json'));
  let worker, starting, request, retryAt = 0, idle, device = '';
  const status = () => ({ installed: installed(), state: device ? 'ready' : starting ? 'warming' :
    retryAt > Date.now() ? 'fallback' : 'idle', device, cpu: cpu.installed() });
  function release() {
    clearTimeout(idle);
    const child = worker;
    worker = null;
    device = '';
    starting = null;
    request?.(null);
    child?.kill();
  }
  function keepAlive() {
    clearTimeout(idle);
    idle = setTimeout(release, 15 * 60_000);
    idle.unref?.();
  }
  function receive(timeout, send) {
    return new Promise(resolve => {
      const timer = setTimeout(() => request?.(null), timeout);
      request = value => {
        clearTimeout(timer);
        request = null;
        resolve(value);
      };
      if (send) worker.stdin.write(send);
    });
  }
  function ensure() {
    if (device) { keepAlive(); return Promise.resolve(true); }
    if (starting) return starting;
    if (!installed() || Date.now() < retryAt) return Promise.resolve(false);
    const child = worker = launch(python, ['-I', '-u', script, model], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HOME: join(dir, 'cache') }
    });
    const lost = () => {
      if (worker !== child) return;
      retryAt = Date.now() + 60000;
      release();
    };
    child.once('error', lost);
    child.once('exit', lost);
    child.stdin.on('error', lost);
    createInterface({ input: child.stdout }).on('line', line => {
      if (worker !== child || !line.startsWith('MORAI ')) return;
      try { request?.(JSON.parse(line.slice(6))); } catch { lost(); }
    });
    starting = receive(90000).then(reply => {
      if (child !== worker) return false;
      if (!reply?.device) { lost(); return false; }
      device = String(reply.device).slice(0, 96);
      starting = null;
      keepAlive();
      return true;
    });
    return starting;
  }
  const decode = serialDecode(async (samples, hotwords, signal) => {
    if (!device) void ensure().catch(() => {});
    if (device) {
      keepAlive();
      const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
      const body = JSON.stringify({ pcm: data.toString('base64'), hotwords }) + '\n';
      const child = worker, reply = await receive(8000, body);
      if (typeof reply?.text === 'string' && reply.text.trim()) return reply.text.trim();
      if (child === worker && !reply) { retryAt = Date.now() + 60000; release(); }
    }
    return cpu.installed() ? cpu.decode(samples, hotwords, signal) : '';
  });
  return { status, ensure, release, decode, installed: () => installed() || cpu.installed() };
}
