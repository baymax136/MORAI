import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { localizeError, localizeErrorMessage } from '../public/error-text.js';
import { downloadModelFile } from './model-download.mjs';
import { azureTtsEndpointUrl, findLocalTtsModel, localTtsModels, resolveTtsApiKey, ttsEndpointUrl } from './tts-config.mjs';

const execFileAsync = promisify(execFile);

export function cleanTextForSpeech(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/\r\n?/g, '\n');
  // Replace fenced code blocks with a brief spoken cue instead of reading code syntax aloud.
  text = text.replace(/```[\s\S]*?```/g, '，此处略过代码块，');
  // Strip markdown images and turn markdown links [label](url) into readable label.
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  // Strip raw URLs and file paths.
  text = text.replace(/\b(?:https?|file):\/\/[^\s)>]+/gi, '');
  // Strip inline code backticks, headings, blockquotes, list bullets, bold/italic, tables.
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/^>\s?/gm, '');
  text = text.replace(/^\s*[-*+]\s+/gm, '');
  text = text.replace(/^\s*\|?[-:| ]+\|?\s*$/gm, '');
  text = text.replace(/\|/g, '，');
  text = text.replace(/[*_~]+/g, '');
  text = text.replace(/<[^>]+>/g, '');
  // Tidy whitespace, bracket/quote wrappers, and punctuation unsupported by local lexicons (e.g. MeloTTS/Kokoro OOV).
  text = text
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\n{2,}/g, '。')
    .replace(/\n/g, '，')
    .replace(/[「」『』【】《》“”"‘’\[\]]/g, '')
    .replace(/[（(]\s*/g, '，')
    .replace(/\s*[）)]/g, '，')
    .replace(/\s*[：；、—–·•]\s*/g, '，')
    .replace(/(?<!\d)\s*[:;]\s*(?!\d)/g, '，')
    .replace(/(?<!\d)\s*\/\s*(?!\d)/g, '，')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/[，,]{2,}/g, '，')
    .replace(/[。]{2,}/g, '。')
    .replace(/[，,]\s*([。！？!?])/g, '$1')
    .replace(/([。！？!?])\s*[，,]/g, '$1')
    .replace(/^[，。、；：\s]+/, '')
    .replace(/[，,\s]+$/, '')
    .trim();
  return text;
}

export function splitSpeechSentences(raw, { maxChunkLength = 120 } = {}) {
  const cleaned = cleanTextForSpeech(raw);
  if (!cleaned) return [];
  const rawParts = cleaned
    .split(/(?<=[。！？；!?])/)
    .map(part => part.trim())
    .filter(Boolean);

  const chunks = [];
  let buffer = '';
  for (const part of rawParts) {
    if (part.length > maxChunkLength) {
      if (buffer) {
        chunks.push(buffer);
        buffer = '';
      }
      const subParts = part.split(/(?<=[，,：:])/).map(s => s.trim()).filter(Boolean);
      let subBuf = '';
      for (const sub of subParts) {
        if (subBuf && subBuf.length + sub.length > maxChunkLength) {
          chunks.push(subBuf);
          subBuf = sub;
        } else {
          subBuf += sub;
        }
      }
      if (subBuf) chunks.push(subBuf);
      continue;
    }
    if (buffer && buffer.length + part.length > maxChunkLength) {
      chunks.push(buffer);
      buffer = part;
    } else {
      buffer += part;
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks.filter(item => item.replace(/[，。！？、；：,.!?;:\s]/g, '').length > 0);
}

export function encodeWavPcm16(samples, sampleRate) {
  const length = samples?.length ?? 0;
  const dataSize = length * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20);  // PCM format
  buffer.writeUInt16LE(1, 22);  // Mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // Byte rate
  buffer.writeUInt16LE(2, 32);  // Block align
  buffer.writeUInt16LE(16, 34); // Bits per sample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buffer.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), 44 + i * 2);
  }
  return buffer;
}

async function defaultExtractTarBz2(archivePath, targetDir) {
  mkdirSync(targetDir, { recursive: true });
  await execFileAsync('tar', ['-xjf', archivePath, '-C', targetDir], { timeout: 300_000 });
}

export function createLocalTts({
  dataDir,
  fetchImpl,
  loadAddon,
  extractTarBz2 = defaultExtractTarBz2
} = {}) {
  const modelsRoot = join(dataDir, 'tts-models');
  let sherpaModulePromise;
  let ttsInstance = null;
  let ttsLoading = null;
  let loadedModelId = '';
  let installState = null;
  let installAbort = null;
  let lastError = '';
  let synthChain = Promise.resolve();

  function modelRootDir(modelId) {
    return join(modelsRoot, findLocalTtsModel(modelId).id);
  }

  function modelContentDir(modelId) {
    const spec = findLocalTtsModel(modelId);
    const nested = join(modelRootDir(spec.id), spec.extractedDir);
    if (existsSync(nested)) return nested;
    return modelRootDir(spec.id);
  }

  function isModelInstalled(modelId) {
    const spec = findLocalTtsModel(modelId);
    const dir = modelContentDir(spec.id);
    return spec.requiredFiles.every(file => {
      const full = join(dir, file.path);
      if (!existsSync(full)) return false;
      try { return statSync(full).size >= file.minBytes; }
      catch { return false; }
    });
  }

  async function loadSherpa() {
    if (!sherpaModulePromise) {
      sherpaModulePromise = (async () => {
        const mod = loadAddon ? await loadAddon() : await import('sherpa-onnx-node');
        return mod.default || mod;
      })().catch(error => {
        sherpaModulePromise = undefined;
        throw new Error(`本地语音合成引擎加载失败：${localizeError(error, '请检查本地模型或运行环境。')}`);
      });
    }
    return sherpaModulePromise;
  }

  function existingList(dir, names) {
    return names.map(name => join(dir, name)).filter(full => existsSync(full)).join(',');
  }

  function resolveModelFile(dir, candidates) {
    for (const name of candidates) {
      const full = join(dir, name);
      if (!existsSync(full)) continue;
      try {
        if (statSync(full).size >= 1_000_000) return full;
      } catch { /* ignore */ }
    }
    return join(dir, candidates[0]);
  }

  function buildTtsConfig(spec) {
    const dir = modelContentDir(spec.id);
    const threads = Math.max(2, Math.min(4, Math.floor((cpus()?.length || 4) / 2)));
    const dictDirPath = join(dir, 'dict');

    if (spec.type === 'kokoro') {
      const modelFile = resolveModelFile(dir, ['model.onnx', 'model.int8.onnx']);
      const lexicon = existingList(dir, ['lexicon-zh.txt', 'lexicon-us-en.txt', 'lexicon-gb-en.txt']);
      const ruleFsts = existingList(dir, ['phone-zh.fst', 'date-zh.fst', 'number-zh.fst']);
      return {
        model: {
          kokoro: {
            model: modelFile,
            voices: join(dir, 'voices.bin'),
            tokens: join(dir, 'tokens.txt'),
            ...(existsSync(dictDirPath) ? { dictDir: dictDirPath } : {}),
            lexicon
          },
          numThreads: threads,
          provider: 'cpu',
          debug: 0
        },
        ...(ruleFsts ? { ruleFsts } : {}),
        maxNumSentences: 1,
        silenceScale: 0.15
      };
    }

    if (spec.type === 'matcha') {
      const ruleFsts = existingList(dir, ['phone-zh.fst', 'date-zh.fst', 'number-zh.fst']);
      return {
        model: {
          matcha: {
            acousticModel: join(dir, 'model-steps-3.onnx'),
            vocoder: join(dir, 'vocos-16khz-univ.onnx'),
            lexicon: join(dir, 'lexicon.txt'),
            tokens: join(dir, 'tokens.txt'),
            ...(existsSync(dictDirPath) ? { dictDir: dictDirPath } : {})
          },
          numThreads: threads,
          provider: 'cpu',
          debug: 0
        },
        ...(ruleFsts ? { ruleFsts } : {}),
        maxNumSentences: 1,
        silenceScale: 0.15
      };
    }

    // VITS / MeloTTS (archive ships a 133-byte Git LFS stub for model.int8.onnx alongside real model.onnx)
    const modelFile = resolveModelFile(dir, ['model.onnx', 'model.int8.onnx']);
    const ruleFsts = existingList(dir, ['phone.fst', 'date.fst', 'number.fst', 'new_heteronym.fst']);
    return {
      model: {
        vits: {
          model: modelFile,
          lexicon: join(dir, 'lexicon.txt'),
          tokens: join(dir, 'tokens.txt'),
          ...(existsSync(dictDirPath) ? { dictDir: dictDirPath } : {})
        },
        numThreads: threads,
        provider: 'cpu',
        debug: 0
      },
      ...(ruleFsts ? { ruleFsts } : {}),
      maxNumSentences: 1,
      silenceScale: 0.15
    };
  }

  async function ensureTts(modelId) {
    const spec = findLocalTtsModel(modelId);
    if (!isModelInstalled(spec.id)) {
      throw Object.assign(new Error(`本地语音合成模型「${spec.name}」尚未下载，请在配置中心一键部署。`), { status: 409 });
    }
    if (ttsInstance && loadedModelId === spec.id) return ttsInstance;
    if (ttsLoading && ttsLoading.modelId === spec.id) return ttsLoading.promise;
    const promise = (async () => {
      const sherpa = await loadSherpa();
      const cfg = buildTtsConfig(spec);
      const instance = typeof sherpa.OfflineTts.createAsync === 'function'
        ? await sherpa.OfflineTts.createAsync(cfg)
        : new sherpa.OfflineTts(cfg);
      ttsInstance = instance;
      loadedModelId = spec.id;
      lastError = '';
      return instance;
    })().finally(() => {
      if (ttsLoading?.promise === promise) ttsLoading = null;
    });
    ttsLoading = { modelId: spec.id, promise };
    return promise;
  }

  function downloadWithUrls(urls, minBytes, destPath, signal, onProgress) {
    const sources = urls.map(url => ({ url, label: new URL(url).hostname }));
    return downloadModelFile(sources, minBytes, destPath, signal, onProgress, fetchImpl);
  }

  function startInstall(modelId, { onComplete } = {}) {
    const spec = findLocalTtsModel(modelId);
    if (installState) {
      if (installState.modelId === spec.id) return getStatus(spec.id);
      throw Object.assign(new Error('已有语音合成模型正在下载中，请稍候或先取消。'), { status: 409 });
    }
    const rootDir = modelRootDir(spec.id);
    mkdirSync(rootDir, { recursive: true });
    const extraList = spec.extraFiles ?? [];
    const totalSteps = 1 + extraList.length;
    const abort = new AbortController();
    installAbort = abort;
    lastError = '';
    installState = {
      modelId: spec.id,
      modelName: spec.name,
      file: spec.archiveName,
      fileIndex: 1,
      fileCount: totalSteps,
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      stage: 'downloading',
      mirror: ''
    };

    void (async () => {
      const archivePath = join(rootDir, spec.archiveName);
      try {
        // Step 1: Download & extract main model archive.
        const extractedTarget = join(rootDir, spec.extractedDir);
        const mainAlreadyExtracted = existsSync(join(extractedTarget, spec.requiredFiles[0].path)) &&
          statSync(join(extractedTarget, spec.requiredFiles[0].path)).size >= spec.requiredFiles[0].minBytes;
        if (!mainAlreadyExtracted) {
          await downloadWithUrls(spec.urls, spec.minArchiveBytes, archivePath, abort.signal, ({ mirror, received, total }) => {
            if (!installState) return;
            installState.mirror = mirror;
            installState.receivedBytes = received;
            installState.totalBytes = total;
            const frac = total > 0 ? Math.min(1, received / total) : 0;
            installState.percent = Math.min(90, Math.round((frac / totalSteps) * 90));
          });
          if (installState) {
            installState.stage = 'extracting';
            installState.file = `正在解压 ${spec.archiveName}…`;
            installState.percent = Math.max(installState.percent, Math.round((1 / totalSteps) * 90));
          }
          await extractTarBz2(archivePath, rootDir);
          await rm(archivePath, { force: true }).catch(() => {});
          if (spec.id === 'kokoro-zh-en') {
            await rm(join(rootDir, 'kokoro-int8-multi-lang-v1_1'), { recursive: true, force: true }).catch(() => {});
          }
        }

        // Step 2: Optional extra files (e.g. Vocos vocoder for Matcha-TTS).
        const destDir = modelContentDir(spec.id);
        for (let i = 0; i < extraList.length; i++) {
          const extra = extraList[i];
          const dest = join(destDir, extra.name);
          if (installState) {
            installState.stage = 'downloading';
            installState.file = extra.name;
            installState.fileIndex = i + 2;
          }
          if (!(existsSync(dest) && statSync(dest).size >= extra.minBytes)) {
            await downloadWithUrls(extra.urls, extra.minBytes, dest, abort.signal, ({ mirror, received, total }) => {
              if (!installState) return;
              installState.mirror = mirror;
              installState.receivedBytes = received;
              installState.totalBytes = total;
              const frac = total > 0 ? Math.min(1, received / total) : 0;
              installState.percent = Math.min(98, Math.round(((1 + i + frac) / totalSteps) * 95));
            });
          }
        }

        if (installState) {
          installState.stage = 'loading';
          installState.file = '正在预热语音引擎…';
          installState.percent = 99;
        }
        await ensureTts(spec.id);
        onComplete?.(spec.id);
      } catch (error) {
        await rm(archivePath, { force: true }).catch(() => {});
        lastError = error.message || '语音合成模型下载失败。';
      } finally {
        installState = null;
        installAbort = null;
      }
    })();

    return getStatus(spec.id);
  }

  function cancelInstall() {
    if (installAbort) {
      installAbort.abort();
      return true;
    }
    return false;
  }

  function deleteModel(modelId) {
    const spec = findLocalTtsModel(modelId);
    if (installState?.modelId === spec.id) {
      throw Object.assign(new Error('语音合成模型正在下载中，请先取消下载。'), { status: 409 });
    }
    if (loadedModelId === spec.id) {
      ttsInstance = null;
      loadedModelId = '';
    }
    rmSync(modelRootDir(spec.id), { recursive: true, force: true });
    lastError = '';
  }

  async function warmup(modelId) {
    const spec = findLocalTtsModel(modelId);
    if (!isModelInstalled(spec.id)) return false;
    try {
      await ensureTts(spec.id);
      return true;
    } catch {
      return false;
    }
  }

  async function synthesize(text, { modelId, speakerId, speed = 1.0 } = {}) {
    const cleaned = cleanTextForSpeech(text);
    if (!cleaned) throw Object.assign(new Error('没有可供朗读的正文内容。'), { status: 400 });
    const spec = findLocalTtsModel(modelId);
    const tts = await ensureTts(spec.id);
    const maxSid = Math.max(0, (tts.numSpeakers || 1) - 1);
    const rawSid = Number.isInteger(speakerId) ? speakerId : spec.defaultSpeakerId;
    const sid = Math.max(0, Math.min(maxSid, rawSid));
    const safeSpeed = Number.isFinite(speed) ? Math.max(0.6, Math.min(1.8, speed)) : 1.0;

    const run = async () => {
      // Electron >= 21 runs V8 with Memory Cage / Sandbox where external ArrayBuffers are disallowed.
      const request = { text: cleaned, sid, speed: safeSpeed, enableExternalBuffer: false };
      const audio = typeof tts.generateAsync === 'function'
        ? await tts.generateAsync(request)
        : tts.generate(request);
      if (!audio?.samples?.length) {
        throw Object.assign(new Error('本地语音合成未生成有效音频。'), { status: 500 });
      }
      const wav = encodeWavPcm16(audio.samples, audio.sampleRate || tts.sampleRate || 24000);
      return { buffer: wav, contentType: 'audio/wav', sampleRate: audio.sampleRate || tts.sampleRate || 24000 };
    };

    const task = synthChain.then(run, run);
    synthChain = task.then(() => undefined, () => undefined);
    return task;
  }

  function getStatus(activeModelId = localTtsModels[0].id) {
    const active = findLocalTtsModel(activeModelId);
    const models = localTtsModels.map(spec => ({
      id: spec.id,
      name: spec.name,
      description: spec.description,
      license: spec.license,
      sizeLabel: spec.sizeLabel,
      defaultSpeakerId: spec.defaultSpeakerId,
      speakers: spec.speakers,
      installed: isModelInstalled(spec.id),
      active: spec.id === active.id
    }));
    const installedModels = models.filter(m => m.installed).map(m => m.id);
    return {
      supported: ['win32', 'darwin', 'linux'].includes(process.platform),
      activeModelId: active.id,
      ready: isModelInstalled(active.id),
      loaded: Boolean(ttsInstance && loadedModelId === active.id),
      installedModels,
      installing: installState ? { ...installState } : null,
      error: lastError,
      models
    };
  }

  return {
    modelsRoot,
    isReady: modelId => isModelInstalled(modelId),
    getStatus,
    startInstall,
    cancelInstall,
    deleteModel,
    ensureTts,
    warmup,
    synthesize
  };
}

export async function synthesizeCloudTts(text, ttsConfig, speechConfig, signal, { fetchImpl = fetch, timeoutMs = 25_000 } = {}) {
  const cleaned = cleanTextForSpeech(text);
  if (!cleaned) throw Object.assign(new Error('没有可供朗读的正文内容。'), { status: 400 });
  const url = ttsEndpointUrl(ttsConfig?.baseUrl);
  const model = typeof ttsConfig?.model === 'string' ? ttsConfig.model.trim() : '';
  const voice = typeof ttsConfig?.voice === 'string' ? ttsConfig.voice.trim() : '';
  if (!model) throw Object.assign(new Error('请填写云端 / 自建 TTS 的模型名称。'), { status: 400 });

  const apiKey = resolveTtsApiKey(ttsConfig, speechConfig);
  const parsed = new URL(url);
  const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname.toLowerCase());
  if (!apiKey && !loopback) {
    throw Object.assign(new Error('云端 TTS 未配置 API Key，请在配置中心填写。'), { status: 409 });
  }

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('云端语音合成超时。')), timeoutMs);
  const onAbort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        input: cleaned,
        ...(voice ? { voice } : {}),
        response_format: 'mp3',
        speed: Number.isFinite(ttsConfig?.speed) ? ttsConfig.speed : 1.0
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      let rawDetail = errText.slice(0, 180);
      try {
        const jsonErr = JSON.parse(errText);
        rawDetail = jsonErr?.error?.message || jsonErr?.message || rawDetail;
      } catch { /* plain text */ }
      const detail = localizeErrorMessage(rawDetail, '');
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error(`云端 TTS API Key 无效或无权限（HTTP ${response.status}）${detail ? `：${detail}` : '，请检查密钥配置。'}`), { status: 502 });
      }
      if (response.status === 402) {
        throw Object.assign(new Error('云端 TTS 账户余额不足（HTTP 402），请充值或切换其他语音合成引擎。'), { status: 502 });
      }
      throw Object.assign(new Error(`云端 TTS 合成失败（HTTP ${response.status}）${detail ? `：${detail}` : '，请稍后重试。'}`), { status: 502 });
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (!buffer.byteLength) {
      throw Object.assign(new Error('云端 TTS 返回了空音频。'), { status: 502 });
    }
    const rawType = (response.headers.get('content-type') || 'audio/mpeg').split(';', 1)[0].trim().toLowerCase();
    const contentType = rawType.startsWith('audio/') ? rawType : 'audio/mpeg';
    return { buffer, contentType };
  } catch (error) {
    if (error.status) throw error;
    if (signal?.aborted) throw Object.assign(new Error('已取消语音合成。'), { status: 499 });
    if (controller.signal.aborted) throw Object.assign(new Error('云端语音合成超时，请检查网络或接口地址。'), { status: 504 });
    throw Object.assign(new Error(`无法连接 TTS 服务：${localizeError(error, '网络异常，请检查接口地址或网络连接。')}`), { status: 502 });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildAzureSsml(text, { voice = 'zh-CN-XiaoxiaoNeural', speed = 1.0 } = {}) {
  const safeVoice = String(voice || 'zh-CN-XiaoxiaoNeural').trim() || 'zh-CN-XiaoxiaoNeural';
  const langMatch = safeVoice.match(/^([a-z]{2,3}-[A-Z]{2})-/);
  const lang = langMatch ? langMatch[1] : 'zh-CN';
  const safeSpeed = Number.isFinite(Number(speed)) ? Math.max(0.6, Math.min(1.8, Number(speed))) : 1.0;
  const pct = Math.round((safeSpeed - 1) * 100);
  const rate = `${pct >= 0 ? '+' : ''}${pct}%`;
  return `<speak version="1.0" xml:lang="${escapeXml(lang)}"><voice name="${escapeXml(safeVoice)}"><prosody rate="${rate}">${escapeXml(text)}</prosody></voice></speak>`;
}

export async function synthesizeAzureTts(text, ttsConfig, signal, { fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  const cleaned = cleanTextForSpeech(text);
  if (!cleaned) throw Object.assign(new Error('没有可供朗读的正文内容。'), { status: 400 });
  const url = azureTtsEndpointUrl(ttsConfig?.azureRegion);
  const key = typeof ttsConfig?.azureKey === 'string' ? ttsConfig.azureKey.trim() : '';
  if (!key) {
    throw Object.assign(new Error('Azure Speech 未配置 Key，请在配置中心填写 Azure Speech Key。'), { status: 409 });
  }
  const voice = typeof ttsConfig?.azureVoice === 'string' && ttsConfig.azureVoice.trim()
    ? ttsConfig.azureVoice.trim()
    : 'zh-CN-XiaoxiaoNeural';
  const ssml = buildAzureSsml(cleaned, { voice, speed: ttsConfig?.speed ?? 1.05 });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Azure Speech 合成超时。')), timeoutMs);
  const onAbort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': key,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'MORAI'
      },
      body: ssml,
      signal: controller.signal
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      const rawDetail = errText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
      const detail = localizeErrorMessage(rawDetail, '');
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error(`Azure Speech Key 或区域（${ttsConfig?.azureRegion}）无效，请确认密钥与所属区域匹配。`), { status: 502 });
      }
      if (response.status === 429) {
        throw Object.assign(new Error('Azure Speech 请求频率超限或本月 F0 免费额度（50 万字符）已用完。'), { status: 502 });
      }
      throw Object.assign(new Error(`Azure Speech 合成失败（HTTP ${response.status}）${detail ? `：${detail}` : '，请稍后重试。'}`), { status: 502 });
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (!buffer.byteLength) {
      throw Object.assign(new Error('Azure Speech 返回了空音频。'), { status: 502 });
    }
    return { buffer, contentType: 'audio/mpeg' };
  } catch (error) {
    if (error.status) throw error;
    if (signal?.aborted) throw Object.assign(new Error('已取消语音合成。'), { status: 499 });
    if (controller.signal.aborted) throw Object.assign(new Error('Azure Speech 合成超时，请检查网络连接或更换区域。'), { status: 504 });
    throw Object.assign(new Error(`无法连接 Azure Speech 服务：${localizeError(error, '网络异常，请检查网络连接或更换区域。')}`), { status: 502 });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
