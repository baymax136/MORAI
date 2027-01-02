import { collectUtterances, createRefiner, senseVoice, qwen3, silero, verifyFile } from './speech-refine.mjs';
import { createVendorPass } from './speech-vendors.mjs';
import { createGpuRefiner } from './speech-gpu.mjs';
import { createPauseTracker, createSpeechGate } from './speech-activity.mjs';
import { selectHotwords, zipformerBias } from './speech-hotwords.mjs';
import { normalizeSpokenNumbers, protectLiterals, safeSpeechRevision } from '../public/speech-text.js';
import { recoveryPlan } from './speech-recovery.mjs';
import { numberProbePlan } from '../public/speech-numbers.js';
import { phraseProbePlan } from '../public/speech-consensus.js';
import { contextSource } from './speech-context.mjs';
import {
  repairPauseText, parseReplacementRules, fixAsrTypos, cleanAsrSpaces, cleanSpokenText, formatAsrText,
  applyFallbackPunctuation, PARAGRAPH_PAUSE_MS, shouldStartNewParagraph, joinAsrSegments, polishTranscript, checkTranscriptRevision
} from '../public/speech-format.js';
export * from '../public/speech-format.js';
import { liteCorrect } from '../public/speech-lite.js';
import { liteModel, importLite, verifyLite } from './speech-lite.mjs';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { localizeError } from '../public/error-text.js';
import { downloadModelFile } from './model-download.mjs';

export const localStreamingModels = Object.freeze([
  {
    id: 'paraformer-zh-en',
    name: 'Paraformer 中英双语流式（推荐）',
    description: '阿里达摩院开源流式模型（int8 量化），中文口语与中英混说准确度高，低延迟逐字出字。',
    sizeLabel: '约 226 MB',
    type: 'paraformer',
    repo: 'csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en',
    files: [
      { name: 'encoder.int8.onnx', role: 'encoder', minBytes: 50_000_000 },
      { name: 'decoder.int8.onnx', role: 'decoder', minBytes: 20_000_000 },
      { name: 'tokens.txt', role: 'tokens', minBytes: 1_000 }
    ]
  },
  {
    id: 'zipformer-zh-en',
    name: 'Zipformer 中英双语流式（轻量）',
    description: 'Next-gen Kaldi Zipformer 流式模型（int8 量化），体积更小、CPU 占用更低。',
    sizeLabel: '约 190 MB',
    type: 'transducer',
    repo: 'csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20',
    files: [
      { name: 'encoder-epoch-99-avg-1.int8.onnx', role: 'encoder', minBytes: 50_000_000 },
      { name: 'decoder-epoch-99-avg-1.onnx', role: 'decoder', minBytes: 5_000_000 },
      { name: 'joiner-epoch-99-avg-1.int8.onnx', role: 'joiner', minBytes: 1_000_000 },
      { name: 'tokens.txt', role: 'tokens', minBytes: 1_000 }
    ]
  },
  liteModel
]);

export const localPunctuationModel = Object.freeze({
  id: 'punct-ct-transformer-zh-en',
  name: 'CT-Transformer 中英双语标点模型（推荐）',
  description: '达摩院开源神经网络标点恢复模型（int8 量化），自动补全中文/英文逗号、句号、问号与感叹号。',
  sizeLabel: '约 72 MB',
  repo: 'ranger810/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8',
  files: [
    { name: 'model.int8.onnx', role: 'ctTransformer', minBytes: 40_000_000 }
  ]
});

const mirrorBases = Object.freeze([
  { name: '国内镜像 (hf-mirror)', base: 'https://hf-mirror.com' },
  { name: 'HuggingFace 官方', base: 'https://huggingface.co' }
]);

const PARTIAL_PUNCT_MIN_CHARS = 10;
const PARTIAL_PUNCT_THROTTLE_MS = 450;

export function findLocalModel(id) {
  return localStreamingModels.find(item => item.id === id) ?? localStreamingModels[0];
}
export function pcm16ToFloat32(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const count = Math.floor(bytes.byteLength / 2);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = bytes.readInt16LE(i * 2) / 32768;
  }
  return out;
}

export function createLocalStreamingAsr({
  dataDir,
  fetchImpl,
  loadAddon,
  refinerFactory = createRefiner
} = {}) {
  const modelsRoot = join(dataDir, 'asr-models');
  const extras = new Map([['sensevoice', senseVoice], ['qwen3', qwen3], ['silero', silero]]
    .map(([id, model]) => [id, refinerFactory(modelsRoot, loadSherpa, model)]));
  const gpu = createGpuRefiner(modelsRoot, extras.get('qwen3'));
  function extraModel(id) {
    if (!extras.has(id)) throw Object.assign(new Error('不支持的本地语音模型。'), { status: 400 });
    return extras.get(id);
  }
  let sherpaModulePromise;
  let recognizer = null;
  let recognizerLoading = null;
  let loadedModelId = '';
  let loadedBias = '';
  let punctuator = null;
  let punctuatorLoading = null;
  let installState = null;
  let installAbort = null;
  let lastError = '';

  function modelDir(modelId) {
    return join(modelsRoot, findLocalModel(modelId).id);
  }

  function punctuationDir() {
    return join(modelsRoot, localPunctuationModel.id);
  }

  function punctuationModelPath() {
    return join(punctuationDir(), localPunctuationModel.files[0].name);
  }

  function isModelInstalled(modelId) {
    const model = findLocalModel(modelId);
    const dir = modelDir(model.id);
    if (model === liteModel) return verifyLite(dir);
    return model.files.every(file => {
      const full = join(dir, file.name);
      if (!existsSync(full)) return false;
      try { return statSync(full).size >= file.minBytes; }
      catch { return false; }
    });
  }

  function isPunctuationInstalled() {
    const file = localPunctuationModel.files[0];
    const full = punctuationModelPath();
    if (!existsSync(full)) return false;
    try { return statSync(full).size >= file.minBytes; }
    catch { return false; }
  }

  async function loadSherpa() {
    if (!sherpaModulePromise) {
      sherpaModulePromise = (async () => {
        const mod = loadAddon ? await loadAddon() : await import('sherpa-onnx-node');
        return mod.default || mod;
      })().catch(error => {
        sherpaModulePromise = undefined;
        throw new Error(`本地流式语音引擎加载失败：${localizeError(error, '请检查本地模型或运行环境。')}`);
      });
    }
    return sherpaModulePromise;
  }

  function buildRecognizerConfig(model, bias) {
    const dir = modelDir(model.id);
    const byRole = Object.fromEntries(model.files.map(file => [file.role, join(dir, file.name)]));
    const threads = Math.max(2, Math.min(4, Math.floor((cpus()?.length || 4) / 2)));
    const modelConfig = model.type === 'paraformer'
      ? {
          paraformer: { encoder: byRole.encoder, decoder: byRole.decoder },
          tokens: byRole.tokens,
          numThreads: threads,
          provider: 'cpu',
          modelType: 'paraformer',
          debug: 0
        }
      : {
          transducer: { encoder: byRole.encoder, decoder: byRole.decoder, joiner: byRole.joiner },
          ...(bias ? { modelingUnit: 'cjkchar' } : {}),
          tokens: byRole.tokens,
          numThreads: threads,
          provider: 'cpu',
          debug: 0
        };
    return {
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig,
      decodingMethod: bias ? 'modified_beam_search' : 'greedy_search',
      ...(bias ? { hotwordsBuf: bias, hotwordsBufSize: Buffer.byteLength(bias), hotwordsScore: 1.25 } : {}),
      maxActivePaths: 4,
      enableEndpoint: 1,
      rule1MinTrailingSilence: 3.0,
      rule2MinTrailingSilence: 1.8,
      rule3MinUtteranceLength: 35
    };
  }

  async function ensureRecognizer(modelId, bias = '') {
    const model = findLocalModel(modelId);
    if (!isModelInstalled(model.id)) {
      throw Object.assign(new Error(`本地流式模型「${model.name}」尚未下载，请在配置中心一键部署。`), { status: 409 });
    }
    if (recognizer && loadedModelId === model.id && loadedBias === bias) return recognizer;
    if (recognizerLoading?.modelId === model.id && recognizerLoading.bias === bias) return recognizerLoading.promise;
    const promise = (async () => {
      const sherpa = await loadSherpa();
      const instance = new sherpa.OnlineRecognizer(buildRecognizerConfig(model, bias));
      recognizer = instance;
      loadedModelId = model.id;
      loadedBias = bias;
      lastError = '';
      return instance;
    })().finally(() => {
      if (recognizerLoading?.promise === promise) recognizerLoading = null;
    });
    recognizerLoading = { modelId: model.id, bias, promise };
    return promise;
  }

  async function ensurePunctuator() {
    if (!isPunctuationInstalled()) return null;
    if (punctuator) return punctuator;
    if (punctuatorLoading) return punctuatorLoading;
    const promise = (async () => {
      const sherpa = await loadSherpa();
      if (typeof sherpa.OfflinePunctuation !== 'function') return null;
      const threads = Math.max(1, Math.min(2, Math.floor((cpus()?.length || 4) / 2)));
      punctuator = new sherpa.OfflinePunctuation({
        model: {
          ctTransformer: punctuationModelPath(),
          numThreads: threads,
          provider: 'cpu',
          debug: 0
        }
      });
      return punctuator;
    })().finally(() => {
      if (punctuatorLoading === promise) punctuatorLoading = null;
    });
    punctuatorLoading = promise;
    return promise;
  }

  async function warmup(modelId, { autoPunctuation = true, refineMode = 'off', neuralVad = false } = {}) {
    const model = findLocalModel(modelId);
    if (!isModelInstalled(model.id)) return false;
    try {
      await ensureRecognizer(model.id);
      if (model === liteModel) return true;
      if (autoPunctuation && isPunctuationInstalled()) {
        await ensurePunctuator().catch(() => {});
      }
      if (refineMode === 'qwen-gpu') void gpu.ensure().catch(() => {});
      for (const id of [refineMode, neuralVad && 'silero']) {
        const extra = extras.get(id);
        if (extra?.installed()) await extra.ensure().catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  function downloadFileWithMirrors(repo, file, destPath, signal, onProgress, revision = 'main') {
    const sources = file.url ? [{ label: 'sherpa-onnx', url: file.url }] : mirrorBases.map(mirror => ({
      label: mirror.name,
      url: `${mirror.base}/${repo}/resolve/${revision}/${file.name}`
    }));
    return downloadModelFile(sources, file.minBytes, destPath, signal, onProgress, fetchImpl);
  }

  function startInstall(modelId, { includePunctuation = true, onComplete, onError, refine = false } = {}) {
    const extra = refine && extraModel(refine === true ? 'sensevoice' : refine);
    const model = extra ? extra.model : findLocalModel(modelId);
    const kind = refine ? 'refine' : 'asr';
    if (refine || model === liteModel) includePunctuation = false;
    if (installState) {
      if (installState.kind === kind && installState.modelId === model.id) return getStatus(modelId);
      throw Object.assign(new Error('已有模型正在下载中，请稍候或先取消。'), { status: 409 });
    }
    const dir = extra ? extra.dir : modelDir(model.id);
    mkdirSync(dir, { recursive: true });
    const wantPunct = Boolean(includePunctuation) && !isPunctuationInstalled();
    if (wantPunct) mkdirSync(punctuationDir(), { recursive: true });

    const queue = [
      ...model.files.map(file => ({ kind: 'asr', repo: model.repo, file, dest: join(dir, file.name) })),
      ...(wantPunct ? localPunctuationModel.files.map(file => ({
        kind: 'punctuation',
        repo: localPunctuationModel.repo,
        file,
        dest: join(punctuationDir(), file.name)
      })) : [])
    ];

    const abort = new AbortController();
    installAbort = abort;
    lastError = '';
    installState = {
      kind,
      modelId: model.id,
      modelName: model.name,
      file: queue[0].file.name,
      fileIndex: 0,
      fileCount: queue.length,
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      mirror: ''
    };

    void (async () => {
      let punctuationError = '';
      try {
        await loadSherpa();
        abort.signal.throwIfAborted();
        if (model === liteModel) {
          await importLite(process.env.MORAI_LITE_IMPORT || join(dataDir, 'speech-import', model.id), dir, abort.signal);
          queue.length = 0;
          installState.percent = 100;
        }
        for (let i = 0; i < queue.length; i++) {
          const step = queue[i];
          mkdirSync(dirname(step.dest), { recursive: true });
          installState.file = step.kind === 'punctuation' ? `标点模型/${step.file.name}` : step.file.name;
          installState.fileIndex = i + 1;
          if (existsSync(step.dest) && statSync(step.dest).size >= step.file.minBytes) {
            let valid = true;
            if (step.file.sha256) {
              try { await verifyFile(step.dest, step.file); } catch { valid = false; }
            }
            if (valid) {
              installState.percent = Math.round(((i + 1) / queue.length) * 100);
              continue;
            }
          }
          try {
            await downloadFileWithMirrors(step.repo, step.file, step.dest, abort.signal, ({ mirror, received, total }) => {
              if (!installState) return;
              installState.mirror = mirror;
              installState.receivedBytes = received;
              installState.totalBytes = total;
              const fileFrac = total > 0 ? Math.min(1, received / total) : 0;
              installState.percent = Math.min(99, Math.round(((i + fileFrac) / queue.length) * 100));
            }, model.revision);
            if (step.file.sha256) {
              try { await verifyFile(step.dest, step.file); }
              catch (error) {
                rmSync(step.dest, { force: true });
                throw error;
              }
            }
          } catch (error) {
            // If ASR files succeeded and only optional punctuation failed (not aborted), still activate ASR.
            if (step.kind === 'punctuation' && !abort.signal.aborted && isModelInstalled(model.id)) {
              punctuationError = `流式识别已启用。标点模型下载失败，可单独重试：${error.message}`;
              break;
            }
            throw error;
          }
        }
        abort.signal.throwIfAborted();
        installState.stage = 'loading';
        if (extra) await extra.ensure();
        else await ensureRecognizer(model.id);
        if (includePunctuation && isPunctuationInstalled()) {
          await ensurePunctuator().catch(error => {
            punctuationError = `流式识别已启用。标点模型加载失败：${error.message}`;
          });
        }
        abort.signal.throwIfAborted();
        onComplete?.(model.id);
        lastError = punctuationError;
      } catch (error) {
        lastError = abort.signal.aborted ? '已取消模型部署。' : error.message || '模型部署失败。';
        onError?.(Error(lastError));
      } finally {
        installState = null;
        installAbort = null;
      }
    })();

    return getStatus(modelId);
  }

  function deleteRefiner(id = 'sensevoice') {
    if (installState?.kind === 'refine') throw Object.assign(new Error('请先取消模型下载。'), { status: 409 });
    const refiner = extraModel(id);
    refiner.release();
    rmSync(refiner.dir, { recursive: true, force: true });
  }

  function startPunctuationInstall(activeModelId, { onComplete } = {}) {
    if (installState) {
      if (installState.kind === 'punctuation') return getStatus(activeModelId);
      throw Object.assign(new Error('已有模型正在下载中，请稍候或先取消。'), { status: 409 });
    }
    mkdirSync(punctuationDir(), { recursive: true });
    const abort = new AbortController();
    installAbort = abort;
    lastError = '';
    const fileSpec = localPunctuationModel.files[0];
    installState = {
      kind: 'punctuation',
      modelId: localPunctuationModel.id,
      modelName: localPunctuationModel.name,
      file: fileSpec.name,
      fileIndex: 1,
      fileCount: 1,
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      mirror: ''
    };

    void (async () => {
      try {
        const dest = punctuationModelPath();
        if (!(existsSync(dest) && statSync(dest).size >= fileSpec.minBytes)) {
          await downloadFileWithMirrors(localPunctuationModel.repo, fileSpec, dest, abort.signal, ({ mirror, received, total }) => {
            if (!installState) return;
            installState.mirror = mirror;
            installState.receivedBytes = received;
            installState.totalBytes = total;
            installState.percent = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0;
          });
        }
        installState.percent = 100;
        await ensurePunctuator();
        onComplete?.();
      } catch (error) {
        lastError = error.message || '标点模型下载失败。';
      } finally {
        installState = null;
        installAbort = null;
      }
    })();

    return getStatus(activeModelId);
  }

  function cancelInstall() {
    if (installAbort) {
      installAbort.abort();
      return true;
    }
    return false;
  }

  function deleteModel(modelId) {
    const model = findLocalModel(modelId);
    if (installState?.kind === 'asr' && installState?.modelId === model.id) {
      throw Object.assign(new Error('模型正在下载中，请先取消下载。'), { status: 409 });
    }
    if (loadedModelId === model.id) {
      recognizer = null;
      loadedModelId = '';
    }
    rmSync(modelDir(model.id), { recursive: true, force: true });
    lastError = '';
  }

  function deletePunctuationModel() {
    if (installState) {
      throw Object.assign(new Error('有模型正在部署，请等待完成或取消后再删除。'), { status: 409 });
    }
    punctuator = null;
    rmSync(punctuationDir(), { recursive: true, force: true });
    lastError = '';
  }

  function getStatus(activeModelId = localStreamingModels[0].id) {
    const active = findLocalModel(activeModelId);
    const models = localStreamingModels.map(model => ({
      id: model.id,
      name: model.name,
      description: model.description,
      sizeLabel: model.sizeLabel,
      installed: isModelInstalled(model.id),
      active: model.id === active.id
    }));
    const installedModels = models.filter(m => m.installed).map(m => m.id);
    const punctInstalled = isPunctuationInstalled();
    return {
      supported: ['win32', 'darwin', 'linux'].includes(process.platform),
      activeModelId: active.id,
      ready: isModelInstalled(active.id),
      loaded: Boolean(recognizer && loadedModelId === active.id),
      installedModels,
      gpu: gpu.status(),
      refineInstalled: extras.get('sensevoice').installed(),
      installedExtras: [...extras].filter(([, extra]) => extra.installed()).map(([id]) => id),
      installing: installState ? { ...installState } : null,
      error: lastError,
      models,
      punctuation: {
        id: localPunctuationModel.id,
        name: localPunctuationModel.name,
        description: localPunctuationModel.description,
        sizeLabel: localPunctuationModel.sizeLabel,
        installed: punctInstalled,
        loaded: Boolean(punctuator && punctInstalled)
      }
    };
  }

  async function createSession(modelId, {
    autoPunctuation = true,
    autoFormat = true,
    autoClean = true,
    normalizeNumbers = true,
    autoFixTypos = true,
    customReplacements = '',
    delivery = 'stream',
    refineMode = 'off',
    neuralVad = false,
    hotwords = [],
    onRevision,
    phoneAligned = false,
    openVendor,
    now = () => Date.now()
  } = {}) {
    const deliveryMode = delivery === 'whole' || delivery === 'hybrid' ? delivery : 'stream';
    const model = findLocalModel(modelId);
    if (model === liteModel) {
      refineMode = 'off';
      neuralVad = false;
      openVendor = null;
    }
    const parsedCustomRules = parseReplacementRules(customReplacements);
    hotwords = selectHotwords([...parsedCustomRules.map(([, to]) => to), ...selectHotwords(hotwords)]);
    let bias = '';
    if (model !== liteModel && hotwords.length && model.type === 'transducer' && isModelInstalled(model.id)) {
      bias = zipformerBias(join(modelDir(model.id), 'tokens.txt'), hotwords);
    }
    const rec = await ensureRecognizer(model.id, bias);
    let activePunctuator = null;
    if (model !== liteModel && autoPunctuation && isPunctuationInstalled()) {
      try { activePunctuator = await ensurePunctuator(); }
      catch { activePunctuator = null; }
    }
    const life = new AbortController();
    const refiner = refineMode === 'qwen-gpu' ? gpu : ['qwen3', 'sensevoice'].includes(refineMode) && extras.get(refineMode);
    const review = phoneAligned && !openVendor && (refineMode === 'qwen3' || refineMode === 'sensevoice')
      ? { deadline: Infinity } : null;
    let secondPass = null, unavailable = false;
    if (deliveryMode === 'hybrid') {
      if (openVendor) secondPass = createVendorPass(openVendor, publishRevision);
      else if (refiner?.installed?.()) {
        secondPass = collectUtterances(samples => {
          if (review?.light) { review.skipped = true; return ''; }
          return refiner.decode(samples, hotwords, life.signal, review);
        }, publishRevision, {
          phone: phoneAligned, idle: () => !!review && refiner.decode.busy?.() === false, review
        });
        void refiner.ensure().catch(() => { unavailable = true; secondPass.cancel(); });
      } else if (refiner) unavailable = true;
    }
    const contextual=review && autoFixTypos && secondPass && refiner ? contextSource(refiner,life.signal,hotwords) : null;
    let gate;
    if (neuralVad && extras.get('silero').installed()) {
      try { gate = createSpeechGate((await extras.get('silero').ensure())()); }
      catch { /* Keep standard microphone filtering if Silero cannot load. */ }
    }
    const stream = rec.createStream();
    const pauses = createPauseTracker();
    const segments = [];
    const paragraphs = [];
    let drafts, previewText;
    let lastPartial = '';
    let closed = false;
    let lastFinalAt = 0;
    let pauseGapMs = null;
    let utteranceParagraphBreak = false;
    let lastPartialPunctAt = 0;
    let lastPunctRaw = '';
    let lastPunctOut = '';
    let firstFrame = true;

    function acceptAudio(samples) {
      pauses.push(samples);
      secondPass?.push(samples, pauses.trailingMs, pauses.gapMs != null);
      // Paraformer decodes fixed-size chunks. Give the first syllable left
      // context without changing the VAD clock or recorded audio.
      if (firstFrame && model.type === 'paraformer') {
        const padded = new Float32Array(1280 + samples.length);
        padded.set(samples, 1280);
        samples = padded;
      }
      firstFrame = false;
      stream.acceptWaveform({ sampleRate: 16000, samples });
    }

    function decodeRaw() {
      while (rec.isReady(stream)) {
        rec.decode(stream);
      }
      return cleanAsrSpaces(rec.getResult(stream)?.text || '');
    }

    function punctuatePartial(cleaned) {
      if (!autoPunctuation || !activePunctuator || cleaned.length < PARTIAL_PUNCT_MIN_CHARS) {
        return cleaned;
      }
      const ts = now();
      const shouldRun = !lastPunctRaw ||
        !cleaned.startsWith(lastPunctRaw) ||
        ts - lastPartialPunctAt >= PARTIAL_PUNCT_THROTTLE_MS ||
        cleaned.length - lastPunctRaw.length >= 8;
      if (shouldRun) {
        try {
          const out = cleanAsrSpaces(activePunctuator.addPunct(cleaned)).replace(/[。.]$/, '');
          lastPunctRaw = cleaned;
          lastPunctOut = out;
          lastPartialPunctAt = ts;
          return out;
        } catch {
          return cleaned;
        }
      }
      return lastPunctOut + cleaned.slice(lastPunctRaw.length);
    }

    function punctuateFinal(cleaned) {
      if (!autoPunctuation || !cleaned) return cleaned;
      if (activePunctuator) {
        try {
          return cleanAsrSpaces(activePunctuator.addPunct(cleaned));
        } catch { /* fall through to lightweight rule punctuation */ }
      }
      return applyFallbackPunctuation(cleaned);
    }

    function processUtterance(raw, isFinal) {
      if (model === liteModel && isFinal) raw = liteCorrect(raw, { autoClean, autoFixTypos });
      const literals = protectLiterals(raw);
      const normalized = normalizeNumbers ? literals.restore(normalizeSpokenNumbers(literals.masked)) : raw;
      const pre = autoClean ? cleanSpokenText(normalized, { isFinal, autoFormat: false, autoPunctuation }) : normalized;
      if (!pre) return '';
      const candidate = isFinal ? punctuateFinal(pre) : punctuatePartial(pre);
      const punctuated = safeSpeechRevision(pre, candidate) ? candidate : isFinal && autoPunctuation ? applyFallbackPunctuation(pre) : pre;
      const post = autoClean ? cleanSpokenText(punctuated, { isFinal, autoFormat: false, autoPunctuation }) : punctuated;
      const fixed = (autoFixTypos || parsedCustomRules.length)
        ? fixAsrTypos(post, { autoFixTypos, customReplacements: parsedCustomRules })
        : post;
      return formatAsrText(fixed, { autoFormat, autoPunctuation, isFinal });
    }

    function noteUtteranceStart(cleaned) {
      if (!cleaned || !segments.length || utteranceParagraphBreak) return;
      pauseGapMs ??= pauses.gapMs ?? Math.max(0, now() - lastFinalAt);
      utteranceParagraphBreak = shouldStartNewParagraph(cleaned, {
        hasPrevious: true, previousText: segments.at(-1).raw, pauseGapMs, autoFormat
      });
    }

    function commitUtterance(raw, frame) {
      const text = processUtterance(raw, true);
      noteUtteranceStart(text);
      const paragraphBreak = utteranceParagraphBreak;
      secondPass?.commit(Boolean(raw));
      if (raw) {
        if (!paragraphs.length || paragraphBreak) paragraphs.push([]);
        const part = { raw, text, frame };
        segments.push(part);
        paragraphs.at(-1).push(part);
        lastFinalAt = now();
      }
      rec.reset(stream);
      firstFrame = true;
      pauses.reset();
      lastPartial = '';
      pauseGapMs = null;
      utteranceParagraphBreak = false;
      lastPartialPunctAt = 0;
      lastPunctRaw = '';
      lastPunctOut = '';
      if (!text || deliveryMode === 'whole') return [];
      return [paragraphBreak ? { type: 'final', text, paragraphBreak } : { type: 'final', text }];
    }

    function originalLine(parts) {
      return joinAsrSegments(parts.map(part => part.raw));
    }

    // Give punctuation the full context within a paragraph, without losing
    // the pauses that separated it from the next one.
    function draftLine(parts) {
      return parts.length === 1 ? parts[0].text : processUtterance(originalLine(parts), true);
    }

    // Only replay when the second recognizer heard a plausible missing
    // syllable. Keep the last quiet consonants and flush the lookahead.
    async function replayEnding(audio, seconds) {
      let end = audio.length;
      while (end && Math.abs(audio[end - 1]) < 0.003) end--;
      if (end < 4800) return '';
      end = Math.min(audio.length, end + 1600);
      const start = Math.max(0, end - seconds * 16000);
      return replaySlice(audio,start,end);
    }
    async function replaySlice(audio,start,end,deadline=Infinity) {
      const lead = 5120;
      const tail = new Float32Array(lead + end - start + 19200);
      tail.set(audio.subarray(start, end), lead);
      const probe = rec.createStream();
      probe.acceptWaveform({ sampleRate: 16000, samples: tail });
      probe.inputFinished();
      while (rec.isReady(probe)) {
        if (life.signal.aborted || performance.now()>=deadline) return '';
        rec.decode(probe);
        await new Promise(resolve => setImmediate(resolve));
      }
      return cleanAsrSpaces(rec.getResult(probe)?.text || '');
    }

    async function publishRevision(index, pieces, audio) {
      const part = segments[index];
      if (!part?.text) return;
      part.heard = joinAsrSegments(pieces);
      let candidate = polishTranscript(part.heard, {
        autoClean, autoFormat, autoPunctuation, normalizeNumbers, autoFixTypos, customReplacements: parsedCustomRules
      });
      if (autoPunctuation && candidate && !/[，。！？,.!?]/.test(candidate)) {
        candidate = formatAsrText(punctuateFinal(candidate), { autoFormat });
      }
      let baseline = part.text;
      // Independently replay a short window from this utterance on the
      // streaming model. No network, no words from a neighbouring frame.
      const available=review && !review.light && audio?.length && !life.signal.aborted && performance.now()+500 < review.deadline;
      const planNumber=available && normalizeNumbers &&
          (numberProbePlan(baseline,part.heard) ||
            (Number.isFinite(review.numberAt) && {center:review.numberAt}));
      const planPhrase=available && !planNumber && autoFixTypos && phraseProbePlan(baseline,part.heard);
      if (planNumber || planPhrase) {
        const { center }=planNumber || planPhrase;
        const length=Math.min(audio.length,5*16000);
        const start=Math.min(audio.length-length,Math.max(0,Math.floor(audio.length*center-length*.65)));
        try {
          const probe=await replaySlice(audio,start,start+length,Math.min(review.deadline-120,performance.now()+380));
          if (probe && probe.length<=160) part[planNumber?'numericProbe':'phraseProbe']=probe;
        } catch { /* An optional replay must not discard the normal second pass. */ }
      }
      const plan = recoveryPlan(baseline, candidate, {normalizeNumbers});
      if (plan) {
        const heard = await replayEnding(audio, plan.seconds);
        const confirmed = plan.apply(heard);
        if (confirmed === baseline) return;
        // The restored syllable may complete a compound with a stutter
        // (连连接状 → 连连接状态). Re-run cleanup without custom rewrites.
        const cleaned = autoClean ? cleanSpokenText(confirmed, { autoFormat: false }) : confirmed;
        baseline = formatAsrText(cleaned, { autoFormat, autoPunctuation });
        part.verified = baseline;
      }
      const text = checkTranscriptRevision(baseline, candidate, { autoFixTypos }) || baseline;
      if (!text || text === part.text) return;
      part.revised = text;
      if (!closed && part.frame) onRevision?.({ type: 'revision', frame: part.frame, text });
    }

    function refineLine(parts, draft) {
      if (!draft) return '';
      if (!parts.some(part => part.revised)) return draft;
      const revised = parts.map(part => part.revised || part.text);
      if (parts.length === 1) return revised[0];
      // Recheck conditions and action order across utterance boundaries.
      const formatted = values => formatAsrText(joinAsrSegments(values), { autoFormat, autoPunctuation });
      const baseline = parts.some(part => part.verified)
        ? formatted(parts.map(part => part.verified || part.text)) : draft;
      return checkTranscriptRevision(baseline, formatted(revised), { autoFixTypos }) || baseline;
    }

    function compose() {
      return repairPauseText(paragraphs.map((parts, i) => refineLine(parts, drafts[i])).filter(Boolean).join('\n'), { autoClean, autoFixTypos, autoPunctuation, normalizeNumbers });
    }

    return {
      modelId: model.id,
      modelName: model.name,
      refineMode,
      review,
      reviewBusy: review ? () => refiner.decode.busy() : undefined,
      contextSource:contextual,
      degraded: () => unavailable || secondPass?.degraded?.() ||
        (deliveryMode === 'hybrid' && refineMode === 'qwen-gpu' && gpu.status().state !== 'ready'),
      neuralVad: Boolean(gate),
      hotwordCount: bias ? bias.split('\n').length : 0,
      punctuationMode: !autoPunctuation ? 'off' : activePunctuator ? 'neural' : 'rule',
      pushPcm16(buffer, frame) {
        if (closed || !buffer?.byteLength) return [];
        const input = pcm16ToFloat32(buffer);
        contextual?.push(input);
        const samples = gate ? gate.push(input) : input;
        if (!samples.length) return [];
        acceptAudio(samples);
        if (phoneAligned) {
          // Decode live. An idle local second pass can use the last few
          // hundred milliseconds of silence but must await the phone's end.
          while (rec.isReady(stream)) rec.decode(stream);
          if (review) secondPass?.prepare(pauses.trailingMs);
          return [];
        }
        const raw = decodeRaw();
        const cleanedHint = autoClean ? cleanSpokenText(raw, { isFinal: false, autoFormat }) : raw;
        noteUtteranceStart(cleanedHint);
        const events = [];
        if ((rec.isEndpoint(stream) && pauses.canReset) ||
            ((autoFormat || secondPass) && raw && pauses.trailingMs >= PARAGRAPH_PAUSE_MS)) {
          // Flush Paraformer's lookahead chunk before resetting so the trailing syllable is not clipped.
          stream.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(4800) });
          return commitUtterance(decodeRaw() || raw, frame);
        } else if (deliveryMode !== 'whole') {
          if (raw) secondPass?.prepare(pauses.trailingMs);
          const partialText = processUtterance(raw, false);
          if (partialText !== lastPartial) {
            lastPartial = partialText;
            events.push(utteranceParagraphBreak
              ? { type: 'partial', text: partialText, paragraphBreak: true }
              : { type: 'partial', text: partialText });
          }
        }
        return events;
      },
      finish() {
        if (closed) return [];
        closed = true;
        const pending = gate?.finish();
        if (pending?.length) acceptAudio(pending);
        // Feed 0.85s trailing silence so Paraformer's chunk lookahead flushes the final syllables cleanly.
        const pad = phoneAligned ? Math.max(4800, 13600 - Math.floor(pauses.trailingMs * 16)) : 13600;
        stream.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(pad) });
        stream.inputFinished();
        const events = commitUtterance(decodeRaw());
        if (deliveryMode !== 'stream') {
          drafts = paragraphs.map(draftLine);
          // Never roll a completed pause correction back while the tail is decoding.
          previewText = compose();
          if (previewText) events.push({ type: deliveryMode === 'whole' ? 'final' : 'replace', text: previewText, whole: true });
        }
        return events;
      },
      original: () => paragraphs.map(originalLine).join('\n').slice(0, 6000),
      // Only return independent audio evidence for a single, aligned phone
      // segment. Never use a polished draft itself as evidence of a digit.
      acousticCheck() {
        const part = segments.length === 1 && segments[0];
        if (!part?.heard || part.heard.length > 6000) return;
        return part.heard;
      },
      numericCheck: () => segments.length===1 ? segments[0].numericProbe : undefined,
      phraseCheck: () => segments.length===1 ? segments[0].phraseProbe : undefined,
      lastOriginal: () => segments.at(-1)?.raw.slice(0, 6000),
      refine: secondPass && (async preview => {
        if (!preview || preview !== previewText) return '';
        const groups = await secondPass.finish({ grouped: true });
        if (phoneAligned && (!groups || groups.some(group => !group))) unavailable = true;
        if (groups?.length !== segments.length) return '';
        const result = compose();
        return result !== preview && result.length <= 6000 ? result : '';
      }),
      close() {
        contextual?.clear();
        life.abort();
        secondPass?.cancel();
        closed = true;
      }
    };
  }

  return {
    modelsRoot,
    // A second, offline listen to the pre-gate microphone. No vendor,
    // project vocabulary, punctuation rules or text polishing are involved.
    testDecoder: {
      available: () => extras.get('qwen3').installed() || extras.get('sensevoice').installed(),
      busy: () => ['qwen3','sensevoice'].some(id => extras.get(id).decode.busy?.()),
      pauseMs: 250,
      decode(pcm,signal) {
        const model = extras.get('qwen3').installed() ? extras.get('qwen3') : extras.get('sensevoice');
        return model.decode(pcm16ToFloat32(pcm),[],signal);
      }
    },
    gpuStatus: gpu.status,
    releaseGpu: gpu.release,
    prepareGpu: gpu.ensure,
    isReady: modelId => isModelInstalled(modelId),
    isPunctuationReady: () => isPunctuationInstalled(),
    getStatus,
    startInstall,
    startPunctuationInstall,
    deleteRefiner,
    isRefinerReady: (id = 'sensevoice') => extraModel(id).installed(),
    cancelInstall,
    deleteModel,
    deletePunctuationModel,
    ensureRecognizer,
    ensurePunctuator,
    warmup,
    createSession
  };
}
