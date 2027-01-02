import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { verifyFile } from '../lib/speech-refine.mjs';
import { createLocalStreamingAsr, pcm16ToFloat32 } from '../lib/local-streaming-asr.mjs';
import { openVendorUtterance, providers, vendorCredentials } from '../lib/speech-vendors.mjs';
import { normalizeSpokenNumbers } from '../public/speech-text.js';

// Character error rate, independent of case, spaces and punctuation. Keep
// decimal points, signs and percentages so changes to values remain visible.
function characters(text) {
  return Array.from(normalizeSpokenNumbers(text).toLowerCase()
    .replace(/(?<!\d)\.|\.(?!\d)|[^\p{L}\p{N}.%‰+-]/gu, ''));
}

export function scoreSpeech(reference, transcript) {
  const a = characters(reference), b = characters(transcript);
  if (!a.length || a.length > 6000 || b.length > 6000) throw Error('请提供 1 到 6000 字的对照文本。');
  let prev = Uint16Array.from({ length: b.length + 1 }, (_, i) => i);
  let next = new Uint16Array(prev.length);
  for (let i = 1; i <= a.length; i++) {
    next[0] = i;
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(prev[j] + 1, next[j - 1] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1]));
    }
    [prev, next] = [next, prev];
  }
  const edits = prev[b.length];
  return { characters: a.length, edits, cer: Number((edits / a.length).toFixed(4)) };
}

function monoPcm(wav) {
  let pcm;
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw Error('需要 WAV 音频。');
  let valid = false;
  for (let i = 12; i + 8 <= wav.length;) {
    const tag = wav.toString('ascii', i, i + 4), length = wav.readUInt32LE(i + 4);
    i += 8;
    if (i + length > wav.length) throw Error('WAV 数据不完整。');
    if (tag === 'fmt ' && length >= 16) valid = wav.readUInt16LE(i) === 1 && wav.readUInt16LE(i + 2) === 1 &&
      wav.readUInt32LE(i + 4) === 16000 && wav.readUInt16LE(i + 14) === 16;
    if (tag === 'data') pcm = wav.subarray(i, i + length);
    i += length + (length & 1);
  }
  if (!valid || !pcm?.length || pcm.length % 2) throw Error('请选择 16 kHz 单声道 16 位 PCM WAV 音频。');
  return pcm;
}

export function compareTargets(args, config, local) {
  const vendorFlag = args.find(arg => arg.startsWith('--vendors='));
  const requested = vendorFlag?.slice(10).split(',') || [];
  if (requested.length && (!args.includes('--allow-upload') || config.localOnly !== false ||
      requested.some(id => !providers.includes(id) || !config.vendorKeys?.[id]?.key))) {
    throw Error('云端对比需关闭纯本地处理、保存各服务密钥，明确指定 --vendors=aliyun,doubao,tencent 和 --allow-upload。');
  }
  const selected = args.includes('--compare') ? ['off', ...['sensevoice', 'qwen3'].filter(id => local.installedExtras.includes(id)),
    ...(local.gpu?.installed ? ['qwen-gpu'] : [])] :
    [providers.includes(config.refineMode) ? 'off' : config.refineMode || 'off'];
  return [...new Set([...selected, ...requested])];
}

export function scoreDetails(expected, text) {
  const same = pattern => [expected, text].map(s => (normalizeSpokenNumbers(s).match(pattern) || [])
    .map(hit => hit.replace(/\s/g, '')).join('|')).every((value, _, matches) => value === matches[0]);
  return { ...scoreSpeech(expected, text),
    numbersMatch: same(/\d+(?:\.\d+)*(?:\s*(?:毫秒|秒|小时|分钟|%|ms))?/gi),
    termsMatch: same(/\b[A-Za-z][A-Za-z0-9._-]*\b/g),
    negativesMatch: same(/不要|不能|不许|禁止|不允许|不得|别再|暂不|严禁|无需/g) };
}

// Measured against a simple near-field energy threshold, not a transcript
// timestamp. Keep the start-of-file latency for comparison with older reports.
export function voiceOnsetMs(wav) {
  for (let i = 0; i + 640 <= wav.length; i += 640) {
    let power = 0;
    for (let j = i; j < i + 640; j += 2) power += (wav.readInt16LE(j) / 32768) ** 2;
    if (Math.sqrt(power / 320) >= 0.009) return i / 32;
  }
}

// Replay the exact phone model files on this host. This compares recognition
// and chunk sizes, not the performance of the handset's microphone or CPU.
async function benchmarkXasr(root, ms, wav, expected) {
  const dir = join(root, 'sherpa-onnx-x-asr-' + ms + 'ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05');
  const sha = {
    'encoder.int8.onnx': ms === 160 ? '68633dced8b8891be5b9309496cd939bbeba9188f1c1774957196f11a491aa25'
      : '908596dcc137a73b95be908ca55e88caa1b3dbbe8027c171615f4b0609c5eb1e',
    'decoder.onnx': 'a1cbc9eac2d5e3fb6617a218c67ad6daaa7f4e0fd225f08b2c22ab0413c8c257',
    'joiner.int8.onnx': 'aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3',
    'tokens.txt': 'b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c'
  };
  for (const [name, sha256] of Object.entries(sha)) await verifyFile(join(dir, name), { name, sha256 });
  const { default: sherpa } = await import('sherpa-onnx-node');
  const warm = performance.now();
  const rec = new sherpa.OnlineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: { transducer: { encoder: join(dir, 'encoder.int8.onnx'), decoder: join(dir, 'decoder.onnx'),
      joiner: join(dir, 'joiner.int8.onnx') }, tokens: join(dir, 'tokens.txt'), provider: 'cpu', numThreads: 2 },
    decodingMethod: 'greedy_search'
  });
  const stream = rec.createStream();
  let firstMs;
  const start = performance.now();
  for (let offset = 0; offset < wav.length; offset += 1024) {
    const block = wav.subarray(offset, offset + 1024);
    const due = start + (offset + block.length) / 32 - performance.now();
    if (due > 1) await sleep(due);
    stream.acceptWaveform({ samples: pcm16ToFloat32(block), sampleRate: 16000 });
    while (rec.isReady(stream)) rec.decode(stream);
    if (firstMs == null && rec.getResult(stream).text?.trim()) firstMs = Math.round(performance.now() - start);
  }
  const end = performance.now();
  stream.acceptWaveform({ samples: new Float32Array(13600), sampleRate: 16000 });
  stream.inputFinished();
  while (rec.isReady(stream)) rec.decode(stream);
  return { model: 'xasr' + ms, runtime: 'desktop-cpu', warmupMs: Math.round(start - warm),
    firstMs, finishMs: Math.round(performance.now() - end), raw: scoreDetails(expected, rec.getResult(stream).text) };
}

async function benchmark(dir, audio, reference, ...args) {
  if (!reference) throw Error('用法 node tools/speech-benchmark.mjs 数据目录 录音.wav 朗读原文.txt');
  if ((await stat(audio)).size > 10 * 1024 * 1024) throw Error('请使用小于 10 MB 的 WAV 文件。');
  const wav = monoPcm(await readFile(audio)), expected = await readFile(reference, 'utf8');
  const config = JSON.parse(await readFile(join(dir, 'speech-config.json'), 'utf8'));
  const engine = createLocalStreamingAsr({ dataDir: dir });
  const targets = compareTargets(args, config, engine.getStatus(config.localModel));
  const reports = [];
  const xasr = args.find(arg => arg.startsWith('--xasr-dir='))?.slice(11);
  if (xasr) for (const ms of [160, 480]) reports.push(await benchmarkXasr(xasr, ms, wav, expected));
  for (const refineMode of targets) {
    const vendor = providers.includes(refineMode);
    const opts = { delivery: 'hybrid', neuralVad: config.neuralVad, refineMode,
      openVendor: vendor ? () => openVendorUtterance(refineMode, vendorCredentials(config.vendorKeys)[refineMode]) : undefined,
      autoClean: config.autoCleanSpeech, normalizeNumbers: config.normalizeNumbers,
      autoFormat: config.autoFormat, autoFixTypos: config.autoFixTypos, autoPunctuation: config.autoPunctuation };
    const warm = performance.now();
    if (refineMode === 'qwen-gpu' && !await engine.prepareGpu()) {
      reports.push({ refine: refineMode, unavailable: true });
      continue;
    }
    await engine.warmup(config.localModel, opts);
    const session = await engine.createSession(config.localModel, opts);
    try {
      let firstMs, start = performance.now(), frame = 0;
      for (let offset = 0; offset < wav.length; offset += 1920) {
        const block = wav.subarray(offset, offset + 1920);
        const due = start + (offset + block.length) / 32 - performance.now();
        if (due > 1) await sleep(due);
        const events = session.pushPcm16(block, ++frame);
        if (events.some(event => event.text)) firstMs ??= Math.round(performance.now() - start);
      }
      const end = performance.now();
      const preview = session.finish().at(-1)?.text || '';
      const result = (await session.refine?.(preview)) || preview;
      reports.push({ model: config.localModel, refine: session.refine ? refineMode : 'off',
        degraded: session.degraded(),
        warmupMs: Math.round(start - warm), firstMs, finishMs: Math.round(performance.now() - end),
        raw: scoreDetails(expected, session.original()), final: scoreDetails(expected, result) });
    } finally {
      session.close();
      if (refineMode === 'qwen-gpu') engine.releaseGpu();
    }
  }
  const onset = voiceOnsetMs(wav);
  for (const entry of reports) {
    if (onset != null && entry.firstMs != null) entry.voiceToFirstMs = Math.max(0, entry.firstMs - onset);
  }
  console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await benchmark(...process.argv.slice(2));
}
