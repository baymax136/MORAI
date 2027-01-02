import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localizeError, localizeErrorMessage } from '../public/error-text.js';
import { speechEndpointUrl } from './speech-config.mjs';
import { windowsCaptureBinary } from './windows-capture.mjs';

export const maxRecordingBytes = 10 * 1024 * 1024;
const sampleRate = 16_000;
const script = fileURLToPath(new URL('./speech.ps1', import.meta.url));

const audioMeta = new Map([
  ['audio/webm', { ffmpegFormat: 'matroska', ext: 'webm', mime: 'audio/webm' }],
  ['video/webm', { ffmpegFormat: 'matroska', ext: 'webm', mime: 'audio/webm' }],
  ['audio/ogg', { ffmpegFormat: 'ogg', ext: 'ogg', mime: 'audio/ogg' }],
  ['audio/mp4', { ffmpegFormat: 'mov', ext: 'm4a', mime: 'audio/mp4' }],
  ['video/mp4', { ffmpegFormat: 'mov', ext: 'm4a', mime: 'audio/mp4' }],
  ['audio/m4a', { ffmpegFormat: 'mov', ext: 'm4a', mime: 'audio/mp4' }],
  ['audio/x-m4a', { ffmpegFormat: 'mov', ext: 'm4a', mime: 'audio/mp4' }],
  ['audio/aac', { ffmpegFormat: 'aac', ext: 'aac', mime: 'audio/aac' }],
  ['audio/wav', { ffmpegFormat: 'wav', ext: 'wav', mime: 'audio/wav' }],
  ['audio/wave', { ffmpegFormat: 'wav', ext: 'wav', mime: 'audio/wav' }],
  ['audio/x-wav', { ffmpegFormat: 'wav', ext: 'wav', mime: 'audio/wav' }],
  ['audio/mpeg', { ffmpegFormat: 'mp3', ext: 'mp3', mime: 'audio/mpeg' }],
  ['audio/mp3', { ffmpegFormat: 'mp3', ext: 'mp3', mime: 'audio/mpeg' }],
  ['audio/flac', { ffmpegFormat: 'flac', ext: 'flac', mime: 'audio/flac' }]
]);

function normalizeMime(mime) {
  const base = String(mime || '').split(';', 1)[0].trim().toLowerCase();
  return audioMeta.get(base) || null;
}

function run(command, args, input, timeout, failure, signal) {
  return new Promise((resolve, reject) => {
    const signals = [AbortSignal.timeout(timeout), ...(signal ? [signal] : [])];
    const child = spawn(command, args, {
      windowsHide: true,
      signal: AbortSignal.any(signals)
    });
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.on('error', () => reject(new Error(failure)));
    child.on('close', code => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(code === 3 && command === 'powershell.exe' ? '电脑上未安装 Windows 中文语音识别语言包。' : failure));
    });
    if (input) child.stdin.end(input);
    else child.stdin.end();
  });
}

export function waveBuffer(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function parseCloudError(status, bodyText) {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText);
    detail = parsed?.error?.message || parsed?.message || parsed?.detail || '';
  } catch {
    detail = bodyText || '';
  }
  detail = localizeErrorMessage(String(detail).replace(/\s+/g, ' ').trim().slice(0, 160), '');
  if (status === 401 || status === 403) {
    return `云端语音 API Key 无效或无权限（HTTP ${status}），请检查配置中心。`;
  }
  if (status === 402) {
    return '云端语音账户余额不足（HTTP 402），请充值或切换其他语音引擎。';
  }
  if (status === 404) {
    return `云端语音接口地址或模型不存在（HTTP 404）${detail ? '：' + detail : '，请检查接口地址和模型名。'}`;
  }
  if (status === 429) {
    return `云端语音请求限流或额度不足（HTTP 429）${detail ? '：' + detail : '，请稍后重试。'}`;
  }
  return `云端语音转写失败（HTTP ${status}）${detail ? '：' + detail : '。'}`;
}

export async function transcribeCloud(recording, mime, cloudConfig, signal, { fetchImpl = fetch, allowEmpty = false } = {}) {
  const meta = normalizeMime(mime) || audioMeta.get('audio/webm');
  const endpoint = speechEndpointUrl(cloudConfig.baseUrl);
  const form = new FormData();
  form.append('file', new Blob([recording], { type: meta.mime }), `recording.${meta.ext}`);
  form.append('model', cloudConfig.model);
  if (cloudConfig.language) form.append('language', cloudConfig.language);
  if (cloudConfig.prompt) form.append('prompt', cloudConfig.prompt);

  const headers = { Accept: 'application/json, text/plain' };
  if (cloudConfig.apiKey) headers.Authorization = `Bearer ${cloudConfig.apiKey}`;

  const signals = [AbortSignal.timeout(45_000), ...(signal ? [signal] : [])];
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: form,
      signal: AbortSignal.any(signals)
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    const reason = localizeError(error, '网络超时').replace(/[。！]$/, '');
    throw new Error(`无法连接云端语音接口（${reason}），请检查网络或接口地址。`);
  }

  const rawBody = await response.text().catch(() => '');
  if (!response.ok) {
    throw new Error(parseCloudError(response.status, rawBody));
  }

  let text = '';
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json') || rawBody.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawBody);
      text = typeof parsed?.text === 'string' ? parsed.text : '';
    } catch {
      text = rawBody;
    }
  } else {
    text = rawBody;
  }

  const cleaned = text.trim();
  if (!cleaned || (allowEmpty && /^[。.,，、!?！？\s]+$/.test(cleaned))) {
    if (allowEmpty) return '';
    throw new Error('没有识别到语音内容，请靠近麦克风再试一次。');
  }
  return cleaned;
}

export async function testCloudSpeech(cloudConfig, signal, { fetchImpl = fetch } = {}) {
  // Send a short 0.5s silent 16kHz mono WAV so the provider validates URL, API key, and model end-to-end.
  const silence = waveBuffer(Buffer.alloc(sampleRate));
  await transcribeCloud(silence, 'audio/wav', cloudConfig, signal, { fetchImpl, allowEmpty: true });
  return { ok: true, message: '云端语音转写接口连接成功。' };
}

async function transcribeLocalWindows(recording, meta, signal, allowEmpty = false) {
  const ffmpeg = windowsCaptureBinary() || 'ffmpeg.exe';
  const tempPath = join(tmpdir(), `morai-speech-${randomUUID()}.${meta.ext}`);
  let pcm;
  try {
    // Write to a seekable temp file so MP4/M4A (iOS Safari) with trailing moov atom decodes cleanly.
    await writeFile(tempPath, recording);
    pcm = await run(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-threads', '1',
      '-i', tempPath, '-map', '0:a:0', '-t', '121', '-ac', '1', '-ar', String(sampleRate),
      '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1'
    ], null, 15_000, '电脑无法解码录音，请检查 FFmpeg 或在配置中心启用云端语音转写。', signal);
  } finally {
    await rm(tempPath, { force: true }).catch(() => {});
  }
  if (pcm.length < sampleRate / 2) {
    if (allowEmpty) return '';
    throw new Error('录音太短，请再试一次。');
  }
  const text = (await run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script
  ], waveBuffer(pcm), 25_000, '电脑端语音转写失败，请重试。', signal)).toString('utf8').trim();
  if (!text) {
    if (allowEmpty) return '';
    throw new Error('本机离线引擎未识别到中文语音。建议在「配置中心 → 语音转写」中开启云端语音转写。');
  }
  return text;
}

export async function transcribe(recording, mime, signal, { cloudConfig, fetchImpl, allowEmpty = false } = {}) {
  if (!recording?.length) {
    if (allowEmpty) return '';
    throw new Error('没有收到录音，请再试一次。');
  }
  const meta = normalizeMime(mime);
  if (!meta) throw new Error('当前浏览器的录音格式不受支持。');
  if (cloudConfig?.enabled && !cloudConfig.localOnly) {
    return transcribeCloud(recording, meta.mime, cloudConfig, signal, { fetchImpl, allowEmpty });
  }
  if (process.platform !== 'win32') {
    throw new Error('尚未配置云端语音转写，请在「配置中心 → 语音转写」中启用，或使用手机输入法的语音键。');
  }
  return transcribeLocalWindows(recording, meta, signal, allowEmpty);
}
