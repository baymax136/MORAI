import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { dataDirectory } from './platform.mjs';

// Isolate the native CPU decoder from Electron, including on cancellation.
// This process sees only the beginning of a cold recording and never writes
// a transcript or updates the settings of either recognizer.
const models = ['paraformer-zh-en', 'zipformer-zh-en'];
const maxBytes = 10 * 32000;
export function startVoicePreview(notify) {
  if (process.platform !== 'win32') return;
  const root = join(dataDirectory(), 'asr-models');
  if (!models.some(name => existsSync(join(root, name, 'tokens.txt')))) return;
  const child = fork(new URL(import.meta.url), ['--cpu-preview'], {
    stdio: ['pipe', 'ignore', 'ignore', 'ipc'], windowsHide: true, execArgv: [],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  });
  let closed = false, bytes = 0;
  const timer = setTimeout(close, 12000).unref();
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    child.stdin?.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  child.once('error', close);
  child.once('exit', close);
  child.stdin?.on('error', close);
  child.on('message', message => {
    if (!closed && typeof message?.text === 'string' && message.text.length <= 512 &&
        Number.isSafeInteger(message.bytes) && message.bytes > 0 && message.bytes <= bytes) {
      notify(message.text, message.bytes / 32);
    }
  });
  return {
    push(chunk) {
      if (closed || !child.stdin?.writable) return;
      bytes += chunk.length;
      if (bytes > maxBytes || child.stdin.writableLength > 128000) return close();
      child.stdin.write(chunk);
    },
    close
  };
}

async function preview() {
  const { createLocalStreamingAsr } = await import('./local-streaming-asr.mjs');
  const asr = createLocalStreamingAsr({ dataDir: dataDirectory() });
  const model = models.find(id => asr.isReady(id));
  if (!model) return;
  const stream = await asr.createSession(model, {
    delivery: 'stream', autoPunctuation: false, autoFormat: false, autoClean: false,
    normalizeNumbers: false, autoFixTypos: false, refineMode: 'off', neuralVad: false
  });
  let bytes = 0, prefix = '', carry;
  try {
    for await (let block of process.stdin) {
      if (carry) block = Buffer.concat([carry, block]);
      carry = block.length % 2 ? block.subarray(-1) : undefined;
      if (carry) block = block.subarray(0, -1);
      bytes += block.length;
      if (bytes > maxBytes) break;
      for (const part of stream.pushPcm16(block)) {
        if (!part.text || !['partial', 'final'].includes(part.type)) continue;
        const text = prefix + part.text;
        if (part.type === 'final') prefix = text;
        if (!process.connected || text.length > 512) return;
        process.send({ text, bytes });
      }
    }
  } finally { stream.close(); }
}

if (process.argv[2] === '--cpu-preview' && process.send) {
  preview().catch(() => {}).finally(() => process.exit(0));
}
