import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { maskApiKey, normalizeSpeechBaseUrl } from './speech-config.mjs';

export const localTtsModels = Object.freeze([
  {
    id: 'kokoro-zh-en',
    name: 'Kokoro v1.1 全精度中英双语（高清晰 FP32 · Apache 2.0）',
    description: '全精度 FP32 开源中英双语语音模型（无 INT8 压缩失真），内置 103 种男女音色，纯 CPU 离线运行，可商用。',
    license: 'Apache 2.0',
    sizeLabel: '约 348 MB',
    type: 'kokoro',
    archiveName: 'kokoro-multi-lang-v1_1.tar.bz2',
    extractedDir: 'kokoro-multi-lang-v1_1',
    minArchiveBytes: 300_000_000,
    urls: [
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_1.tar.bz2'
    ],
    requiredFiles: [
      { path: 'model.onnx', minBytes: 250_000_000 },
      { path: 'voices.bin', minBytes: 10_000_000 },
      { path: 'tokens.txt', minBytes: 200 },
      { path: 'lexicon-zh.txt', minBytes: 100_000 }
    ],
    defaultSpeakerId: 3,
    speakers: [
      { id: 3, label: '中文女声 · 晴岚（zf_001 · 默认）' },
      { id: 4, label: '中文女声 · 温柔（zf_002）' },
      { id: 5, label: '中文女声 · 知性（zf_003）' },
      { id: 6, label: '中文女声 · 清亮（zf_004）' },
      { id: 7, label: '中文女声 · 轻快（zf_005）' },
      { id: 8, label: '中文女声 · 自然（zf_006）' },
      { id: 58, label: '中文男声 · 沉稳（zm_009）' },
      { id: 59, label: '中文男声 · 磁性（zm_010）' },
      { id: 60, label: '中文男声 · 浑厚（zm_011）' },
      { id: 61, label: '中文男声 · 朗润（zm_012）' },
      { id: 0, label: '英文女声 · Maple（af_maple）' }
    ]
  },
  {
    id: 'matcha-zh-en',
    name: 'Matcha-TTS 中英双语（极速轻量 · MIT / Apache 2.0）',
    description: '扩散声学模型 + Vocos 声码器，纯 CPU 合成速度极快、首句响应最短，适合快速播报，可商用。',
    license: 'MIT / Apache 2.0',
    sizeLabel: '约 126 MB',
    type: 'matcha',
    archiveName: 'matcha-icefall-zh-en.tar.bz2',
    extractedDir: 'matcha-icefall-zh-en',
    minArchiveBytes: 50_000_000,
    urls: [
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/matcha-icefall-zh-en.tar.bz2'
    ],
    extraFiles: [
      {
        name: 'vocos-16khz-univ.onnx',
        minBytes: 20_000_000,
        urls: [
          'https://modelscope.cn/models/dengcunqin/matcha_tts_zh_en_20251010/resolve/master/vocos-16khz-univ.onnx',
          'https://github.com/k2-fsa/sherpa-onnx/releases/download/vocoder-models/vocos-16khz-univ.onnx'
        ]
      }
    ],
    requiredFiles: [
      { path: 'model-steps-3.onnx', minBytes: 40_000_000 },
      { path: 'vocos-16khz-univ.onnx', minBytes: 20_000_000 },
      { path: 'tokens.txt', minBytes: 500 },
      { path: 'lexicon.txt', minBytes: 100_000 }
    ],
    defaultSpeakerId: 0,
    speakers: [
      { id: 0, label: '默认中英女声（sid 0）' }
    ]
  },
  {
    id: 'vits-melo-zh-en',
    name: 'MeloTTS 中英双语（稳定经典 · MIT）',
    description: 'MyShell 开源经典中英混读模型，发音稳定不吞字、长句节奏清晰，纯 CPU 运行，可商用。',
    license: 'MIT',
    sizeLabel: '约 159 MB',
    type: 'vits',
    archiveName: 'vits-melo-tts-zh_en.tar.bz2',
    extractedDir: 'vits-melo-tts-zh_en',
    minArchiveBytes: 100_000_000,
    urls: [
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-melo-tts-zh_en.tar.bz2'
    ],
    requiredFiles: [
      { path: 'model.onnx', minBytes: 80_000_000 },
      { path: 'tokens.txt', minBytes: 200 },
      { path: 'lexicon.txt', minBytes: 100_000 }
    ],
    defaultSpeakerId: 0,
    speakers: [
      { id: 0, label: '默认中英女声（sid 0）' }
    ]
  }
]);

export const ttsCloudPresets = Object.freeze([
  {
    id: 'siliconflow-cosyvoice',
    name: '硅基流动 CosyVoice2（Apache 2.0）',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/CosyVoice2-0.5B',
    voice: 'FunAudioLLM/CosyVoice2-0.5B:anna',
    docsUrl: 'https://cloud.siliconflow.cn/account/ak',
    guide: 'CosyVoice2 属按量付费语音模型（需账户有余额）；若已保存硅基流动语音 Key 可直接留空复用。'
  },
  {
    id: 'local-cosyvoice',
    name: '本机自建 CosyVoice 3 / Kokoro-FastAPI（离线）',
    baseUrl: 'http://127.0.0.1:8880/v1',
    model: 'kokoro',
    voice: 'zf_xiaoxiao',
    docsUrl: 'https://github.com/remsky/Kokoro-FastAPI',
    guide: '在本机启动 OpenAI 兼容的 Kokoro-FastAPI 或 CosyVoice 服务后，无需填写 API Key。'
  },
  {
    id: 'openai-tts',
    name: 'OpenAI 官方 TTS',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini-tts',
    voice: 'coral',
    docsUrl: 'https://platform.openai.com/api-keys',
    guide: '前往 OpenAI 控制台创建 API Key 后粘贴到上方。'
  }
]);

export const azureTtsRegions = Object.freeze([
  { id: 'southeastasia', label: 'southeastasia（新加坡 · 支持 Dragon HD）' },
  { id: 'eastasia', label: 'eastasia（东亚 / 香港）' },
  { id: 'eastus', label: 'eastus（美国东部 · 支持 Dragon HD）' },
  { id: 'westeurope', label: 'westeurope（西欧 · 支持 Dragon HD）' },
  { id: 'japaneast', label: 'japaneast（日本东部）' },
  { id: 'chinanorth3', label: 'chinanorth3（中国北部 3 · Azure 中国 / HD）' }
]);

export const azureTtsVoices = Object.freeze([
  { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 温暖自然女声（zh-CN-XiaoxiaoNeural · 推荐）' },
  { id: 'zh-CN-YunxiNeural', label: '云希 · 阳光清朗男声（zh-CN-YunxiNeural）' },
  { id: 'zh-CN-Xiaoxiao:DragonHDFlashLatestNeural', label: '晓晓 Dragon HD Flash · 超自然高清女声（需 HD 区域）' },
  { id: 'zh-CN-Xiaoxiao2:DragonHDFlashLatestNeural', label: '晓晓 2 Dragon HD Flash · 表现力高清女声（需 HD 区域）' },
  { id: 'zh-CN-Xiaochen:DragonHDLatestNeural', label: '晓辰 Dragon HD · 旗舰高清女声（需 HD 区域）' },
  { id: 'zh-CN-Yunxi:DragonHDFlashLatestNeural', label: '云希 Dragon HD Flash · 超自然高清男声（需 HD 区域）' },
  { id: 'zh-CN-Yunfan:DragonHDLatestNeural', label: '云帆 Dragon HD · 旗舰高清男声（需 HD 区域）' },
  { id: 'zh-CN-Xiaoyue:DragonHDOmniLatestNeural', label: '晓月 Dragon HD Omni · 沉浸高清女声（需 HD 区域）' },
  { id: 'zh-CN-XiaoxiaoMultilingualNeural', label: '晓晓多语种 · 中英混读极佳（XiaoxiaoMultilingual）' },
  { id: 'zh-CN-YunyiMultilingualNeural', label: '云逸多语种 · 中英自然男声（YunyiMultilingual）' },
  { id: 'zh-CN-XiaoyiNeural', label: '晓伊 · 活泼柔和女声（zh-CN-XiaoyiNeural）' },
  { id: 'zh-CN-YunjianNeural', label: '云健 · 沉稳播音男声（zh-CN-YunjianNeural）' },
  { id: 'zh-CN-XiaochenNeural', label: '晓辰 · 知性自然女声（zh-CN-XiaochenNeural）' },
  { id: 'zh-CN-XiaohanNeural', label: '晓涵 · 柔美温婉女声（zh-CN-XiaohanNeural）' },
  { id: 'zh-HK-HiuGaaiNeural', label: '晓佳 · 粤语自然女声（zh-HK-HiuGaaiNeural）' },
  { id: 'en-US-AvaMultilingualNeural', label: 'Ava · 英文/多语女声（en-US-AvaMultilingualNeural）' }
]);

const validTtsModes = new Set(['off', 'local', 'azure', 'cloud', 'browser']);
const azureRegionPattern = /^[a-z0-9-]{2,40}$/;

const defaultTts = Object.freeze({
  mode: 'browser',
  localModel: localTtsModels[0].id,
  localSpeakerId: localTtsModels[0].defaultSpeakerId,
  speed: 1.05,
  autoSpeak: false,
  azureRegion: azureTtsRegions[0].id,
  azureKey: '',
  azureVoice: azureTtsVoices[0].id,
  baseUrl: ttsCloudPresets[0].baseUrl,
  apiKey: '',
  model: ttsCloudPresets[0].model,
  voice: ttsCloudPresets[0].voice
});

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

export function findLocalTtsModel(id) {
  return localTtsModels.find(item => item.id === id) ?? localTtsModels[0];
}

export function azureTtsEndpointUrl(region) {
  const normalized = String(region || '').trim().toLowerCase();
  if (!normalized || !azureRegionPattern.test(normalized)) {
    throw new Error('请填写有效的 Azure Speech 区域代码（如 eastasia、southeastasia、eastus）。');
  }
  const domain = normalized.startsWith('china') ? 'tts.speech.azure.cn' : 'tts.speech.microsoft.com';
  return `https://${normalized}.${domain}/cognitiveservices/v1`;
}

export function ttsEndpointUrl(baseUrl) {
  const normalized = normalizeSpeechBaseUrl(baseUrl);
  if (!normalized) throw new Error('请填写云端语音合成（TTS）的接口地址。');
  const url = new URL(normalized);
  const path = url.pathname.replace(/\/+$/, '');
  if (/\/audio\/speech$/i.test(path)) return url.origin + path;
  if (!path) return url.origin + '/v1/audio/speech';
  return url.origin + path + '/audio/speech';
}

export function resolveTtsApiKey(ttsConfig, speechConfig) {
  const explicit = typeof ttsConfig?.apiKey === 'string' ? ttsConfig.apiKey.trim() : '';
  if (explicit) return explicit;
  const shared = typeof speechConfig?.apiKey === 'string' ? speechConfig.apiKey.trim() : '';
  if (!shared) return '';
  try {
    const ttsOrigin = new URL(normalizeSpeechBaseUrl(ttsConfig?.baseUrl || '')).origin;
    const speechOrigin = new URL(normalizeSpeechBaseUrl(speechConfig?.baseUrl || '')).origin;
    if (ttsOrigin && ttsOrigin === speechOrigin) return shared;
  } catch { /* ignore */ }
  return '';
}

export function normalizeTtsConfig(input, existing = defaultTts, speechConfig = null) {
  const mode = typeof input?.mode === 'string' && validTtsModes.has(input.mode)
    ? input.mode
    : (validTtsModes.has(existing?.mode) ? existing.mode : defaultTts.mode);

  const rawLocalModel = typeof input?.localModel === 'string'
    ? input.localModel.trim()
    : (existing?.localModel || defaultTts.localModel);
  const localSpec = findLocalTtsModel(rawLocalModel);
  const localModel = localSpec.id;

  const rawSid = input?.localSpeakerId !== undefined ? Number(input.localSpeakerId) : Number(existing?.localSpeakerId ?? localSpec.defaultSpeakerId);
  const localSpeakerId = Number.isInteger(rawSid) && rawSid >= 0 && rawSid <= 200 ? rawSid : localSpec.defaultSpeakerId;

  const rawSpeed = input?.speed !== undefined ? Number(input.speed) : Number(existing?.speed ?? defaultTts.speed);
  const speed = Number.isFinite(rawSpeed) ? Math.max(0.6, Math.min(1.8, Math.round(rawSpeed * 100) / 100)) : defaultTts.speed;

  const autoSpeak = typeof input?.autoSpeak === 'boolean'
    ? input.autoSpeak
    : Boolean(existing?.autoSpeak);

  const azureRegion = typeof input?.azureRegion === 'string'
    ? input.azureRegion.trim().toLowerCase()
    : String(existing?.azureRegion ?? defaultTts.azureRegion).trim().toLowerCase();
  const azureVoice = typeof input?.azureVoice === 'string'
    ? input.azureVoice.trim()
    : String(existing?.azureVoice ?? defaultTts.azureVoice).trim();

  let azureKey = typeof existing?.azureKey === 'string' ? existing.azureKey.trim() : '';
  if (input?.clearAzureKey === true) {
    azureKey = '';
  } else if (typeof input?.azureKey === 'string' && input.azureKey.trim()) {
    azureKey = input.azureKey.trim();
  }

  const baseUrl = normalizeSpeechBaseUrl(input?.baseUrl ?? existing?.baseUrl ?? defaultTts.baseUrl);
  const model = typeof input?.model === 'string' ? input.model.trim() : String(existing?.model ?? defaultTts.model).trim();
  const voice = typeof input?.voice === 'string' ? input.voice.trim() : String(existing?.voice ?? defaultTts.voice).trim();

  let apiKey = typeof existing?.apiKey === 'string' ? existing.apiKey.trim() : '';
  if (input?.clearApiKey === true) {
    apiKey = '';
  } else if (typeof input?.apiKey === 'string' && input.apiKey.trim()) {
    apiKey = input.apiKey.trim();
  }

  if (model.length > 160 || /\p{Cc}/u.test(model)) throw new Error('TTS 模型名称无效。');
  if (voice.length > 160 || /\p{Cc}/u.test(voice)) throw new Error('TTS 音色名称无效。');
  if (apiKey.length > 512 || /\p{Cc}/u.test(apiKey)) throw new Error('TTS API Key 格式无效。');
  if (azureRegion && !azureRegionPattern.test(azureRegion)) throw new Error('Azure Speech 区域代码格式无效（如 eastasia）。');
  if (azureVoice.length > 120 || /\p{Cc}/u.test(azureVoice)) throw new Error('Azure Speech 音色名称无效。');
  if (azureKey.length > 512 || /\p{Cc}/u.test(azureKey)) throw new Error('Azure Speech Key 格式无效。');

  if (mode === 'azure') {
    if (!azureRegion || !azureRegionPattern.test(azureRegion)) {
      throw new Error('启用 Azure Speech 官方 TTS 时请填写有效区域代码（如 eastasia）。');
    }
    if (!azureKey) {
      throw new Error('启用 Azure Speech 官方 TTS 时请填写 Azure Speech Key。');
    }
  }

  if (mode === 'cloud') {
    if (!baseUrl) throw new Error('启用云端 / 自建 TTS 时请填写接口地址（Base URL）。');
    if (!model) throw new Error('启用云端 / 自建 TTS 时请填写模型名称。');
    const parsed = new URL(baseUrl);
    const effectiveKey = resolveTtsApiKey({ apiKey, baseUrl }, speechConfig);
    if (!effectiveKey && !isLoopbackHost(parsed.hostname)) {
      throw new Error('启用云端 TTS 时请填写 API Key（或使用与云端语音同源地址以自动复用 Key）。');
    }
  }

  return {
    mode,
    localModel,
    localSpeakerId,
    speed,
    autoSpeak,
    azureRegion: azureRegion || defaultTts.azureRegion,
    azureKey,
    azureVoice: azureVoice || defaultTts.azureVoice,
    baseUrl: baseUrl || defaultTts.baseUrl,
    apiKey,
    model: model || defaultTts.model,
    voice: voice || defaultTts.voice,
    revision: typeof input?.revision === 'string' && input.revision ? input.revision : randomUUID()
  };
}

export function publicTtsConfig(config, localStatus, speechConfig = null) {
  const current = config ?? defaultTts;
  const mode = validTtsModes.has(current.mode) ? current.mode : defaultTts.mode;
  const usesSharedKey = Boolean(!current.apiKey && resolveTtsApiKey(current, speechConfig));
  return {
    mode,
    localModel: current.localModel || defaultTts.localModel,
    localSpeakerId: Number.isInteger(current.localSpeakerId) ? current.localSpeakerId : defaultTts.localSpeakerId,
    speed: Number.isFinite(current.speed) ? current.speed : defaultTts.speed,
    autoSpeak: Boolean(current.autoSpeak),
    azureRegion: current.azureRegion || defaultTts.azureRegion,
    azureVoice: current.azureVoice || defaultTts.azureVoice,
    hasAzureKey: Boolean(current.azureKey),
    azureKeyPreview: maskApiKey(current.azureKey),
    azureRegions: azureTtsRegions,
    azureVoices: azureTtsVoices,
    baseUrl: current.baseUrl || defaultTts.baseUrl,
    model: current.model || defaultTts.model,
    voice: current.voice || defaultTts.voice,
    hasApiKey: Boolean(current.apiKey),
    usesSharedKey,
    apiKeyPreview: maskApiKey(current.apiKey),
    sharedKeyPreview: usesSharedKey ? maskApiKey(speechConfig?.apiKey) : '',
    presets: ttsCloudPresets,
    revision: current.revision || '',
    ...(localStatus ? { local: localStatus } : {})
  };
}

export function loadTtsConfig(path, speechConfig = null) {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    return normalizeTtsConfig(raw, defaultTts, speechConfig);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('读取语音输出配置失败，已回退默认配置。', error.message);
    }
    return { ...defaultTts, revision: randomUUID() };
  }
}

export function writeTtsConfig(path, config) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
