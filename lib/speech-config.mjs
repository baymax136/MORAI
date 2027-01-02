import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { providers, vendorCredentials } from './speech-vendors.mjs';
import { localStreamingModels } from './local-streaming-asr.mjs';
import { hostEngines, voicePauses, voiceStyles } from '../public/speech-strategy.js';

export const polishPresets = Object.freeze([
  {
    id: 'zhipu',
    name: '智谱 BigModel（免费 GLM-4-Flash）',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    docsUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    guide: '智谱 BigModel 提供免费 glm-4-flash 模型，注册后在开放平台创建 API Key 粘贴到上方即可使用。'
  },
  {
    id: 'siliconflow',
    name: '硅基流动（Qwen2.5-7B）',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    docsUrl: 'https://cloud.siliconflow.cn/account/ak',
    guide: '硅基流动需保证账号有可用余额；若上方云端语音已保存硅基流动 Key 可直接留空复用。'
  },
  {
    id: 'ollama',
    name: '本机 Ollama（离线免费）',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    docsUrl: 'https://ollama.com/download',
    guide: '下载安装 Ollama 后运行 ollama pull qwen2.5:7b，无需填写 API Key。'
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    docsUrl: 'https://platform.deepseek.com/api_keys',
    guide: '前往 DeepSeek 开放平台创建 API Key 后粘贴到上方。'
  },
  {
    id: 'openai',
    name: 'OpenAI 官方',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    docsUrl: 'https://platform.openai.com/api-keys',
    guide: '前往 OpenAI 控制台创建 API Key 后粘贴到上方。'
  }
]);

export const speechPresets = Object.freeze([
  {
    id: 'siliconflow',
    name: '硅基流动（免费 SenseVoice）',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/SenseVoiceSmall',
    language: 'zh',
    docsUrl: 'https://cloud.siliconflow.cn/account/ak',
    guide: '硅基流动 SenseVoiceSmall 语音转写长期免费，注册后新建 API Key 即可使用。'
  },
  {
    id: 'groq',
    name: 'Groq（Whisper Turbo）',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3-turbo',
    language: 'zh',
    docsUrl: 'https://console.groq.com/keys',
    guide: 'Groq 提供高速 Whisper 接口，注册后在控制台创建 API Key。'
  },
  {
    id: 'openai',
    name: 'OpenAI 官方',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini-transcribe',
    language: 'zh',
    docsUrl: 'https://platform.openai.com/api-keys',
    guide: '前往 OpenAI 控制台创建 API Key，支持 gpt-4o-mini-transcribe / whisper-1。'
  }
]);

const defaultSpeech = Object.freeze({
  mode: process.platform === 'win32' ? 'windows-offline' : 'disabled',
  localModel: localStreamingModels[0].id,
  localEngine: 'auto',
  voice3Mode: 'inherit',
  voice3OnlineTerms: false,
  voice3SilenceMs: -1,
  autoPunctuation: true,
  autoFormat: true,
  autoCleanSpeech: true,
  normalizeNumbers: true,
  refineMode: 'off',
  neuralVad: false,
  autoFixTypos: true,
  customReplacements: '',
  polishEnabled: false,
  polishBaseUrl: polishPresets[0].baseUrl,
  polishApiKey: '',
  polishModel: polishPresets[0].model,
  enabled: false,
  baseUrl: speechPresets[0].baseUrl,
  apiKey: '',
  model: speechPresets[0].model,
  language: 'zh',
  prompt: ''
});

const validModes = new Set(['local-stream', 'cloud', 'windows-offline', 'disabled']);

function speechModeForPlatform(mode, platform) {
  return mode === 'windows-offline' && platform !== 'win32' ? 'disabled' : mode;
}

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

export function normalizeSpeechBaseUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  if (raw.length > 500 || /\p{Cc}/u.test(raw)) throw new Error('接口地址格式无效。');
  let url;
  try { url = new URL(raw); }
  catch { throw new Error('接口地址必须包含 http:// 或 https://。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('接口地址只支持干净的 http:// 或 https:// 地址。');
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  return url.origin + pathname;
}

export function speechEndpointUrl(baseUrl) {
  const normalized = normalizeSpeechBaseUrl(baseUrl);
  if (!normalized) throw new Error('请填写云端语音转写的接口地址。');
  const url = new URL(normalized);
  const path = url.pathname.replace(/\/+$/, '');
  if (/\/audio\/transcriptions$/i.test(path)) return url.origin + path;
  if (!path) return url.origin + '/v1/audio/transcriptions';
  return url.origin + path + '/audio/transcriptions';
}

export function maskApiKey(apiKey) {
  const raw = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!raw) return '';
  if (raw.length <= 8) return raw.slice(0, 2) + '****';
  return raw.slice(0, 4) + '****' + raw.slice(-4);
}

export function isLocalPolish(config) {
  try { return isLoopbackHost(new URL(config.polishBaseUrl).hostname); }
  catch { return false; }
}

export function allowsCloudRefine(config) {
  return ['local-stream', 'windows-offline'].includes(config.mode) && config.refineMode === 'cloud' &&
    !config.localOnly && Boolean(config.baseUrl && config.model);
}

export function canPolishSpeech(config) {
  return config.polishEnabled && (!config.localOnly || isLocalPolish(config));
}

// A paired dictation opt-in does not grant cloud audio, text, or permission
// for other computers using this host as their primary speech service.
export function allowsVoice3Terms(config, { shared = false } = {}) {
  return config.voice3OnlineTerms === true && config.voice3Mode !== 'exact' &&
    (!shared || config.localOnly === false);
}

export function normalizeSpeechConfig(input, existing = defaultSpeech, platform = process.platform) {
  const existingMode = validModes.has(existing?.mode)
    ? existing.mode
    : (existing?.enabled ? 'cloud' : 'windows-offline');
  let mode = existingMode;
  if (typeof input?.mode === 'string' && validModes.has(input.mode)) {
    mode = input.mode;
  } else if (typeof input?.enabled === 'boolean') {
    mode = input.enabled ? 'cloud' : (existingMode === 'local-stream' ? 'local-stream' : 'windows-offline');
  }
  mode = speechModeForPlatform(mode, platform);
  const enabled = mode === 'cloud';
  const localEngine = input?.localEngine ?? existing?.localEngine ?? 'auto';
  const voice3Mode = input?.voice3Mode ?? existing?.voice3Mode ?? 'inherit';
  const voice3SilenceMs = input?.voice3SilenceMs ?? existing?.voice3SilenceMs ?? -1;
  if (!hostEngines.includes(localEngine) || !voiceStyles.includes(voice3Mode) || !voicePauses.includes(voice3SilenceMs))
    throw new Error('语音设备、成稿方式或停顿时长无效。');
  const rawLocalModel = typeof input?.localModel === 'string' ? input.localModel.trim() : (existing?.localModel || defaultSpeech.localModel);
  const localModel = localStreamingModels.some(m => m.id === rawLocalModel) ? rawLocalModel : defaultSpeech.localModel;
  const autoPunctuation = typeof input?.autoPunctuation === 'boolean'
    ? input.autoPunctuation
    : (typeof existing?.autoPunctuation === 'boolean' ? existing.autoPunctuation : defaultSpeech.autoPunctuation);
  const autoFormat = typeof input?.autoFormat === 'boolean'
    ? input.autoFormat
    : (typeof existing?.autoFormat === 'boolean' ? existing.autoFormat : defaultSpeech.autoFormat);
  const autoCleanSpeech = typeof input?.autoCleanSpeech === 'boolean'
    ? input.autoCleanSpeech
    : (typeof existing?.autoCleanSpeech === 'boolean' ? existing.autoCleanSpeech : defaultSpeech.autoCleanSpeech);
  const autoFixTypos = typeof input?.autoFixTypos === 'boolean'
    ? input.autoFixTypos
    : (typeof existing?.autoFixTypos === 'boolean' ? existing.autoFixTypos : defaultSpeech.autoFixTypos);
  const customReplacements = typeof input?.customReplacements === 'string'
    ? input.customReplacements.replace(/\r\n?/g, '\n').trim()
    : String(existing?.customReplacements ?? '').trim();
  const normalizeNumbers = (input?.normalizeNumbers ?? existing?.normalizeNumbers) !== false;
  const wantsPolish = typeof input?.polishEnabled === 'boolean'
    ? input.polishEnabled
    : Boolean(existing?.polishEnabled);
  const polishBaseUrl = normalizeSpeechBaseUrl(input?.polishBaseUrl ?? existing?.polishBaseUrl ?? defaultSpeech.polishBaseUrl);
  const polishModel = typeof input?.polishModel === 'string'
    ? input.polishModel.trim()
    : String(existing?.polishModel ?? defaultSpeech.polishModel).trim();
  let polishApiKey = typeof existing?.polishApiKey === 'string' ? existing.polishApiKey.trim() : '';
  if (input?.clearPolishApiKey === true) {
    polishApiKey = '';
  } else if (typeof input?.polishApiKey === 'string' && input.polishApiKey.trim()) {
    polishApiKey = input.polishApiKey.trim();
  }

  const baseUrl = normalizeSpeechBaseUrl(input?.baseUrl ?? existing?.baseUrl ?? defaultSpeech.baseUrl);
  const model = typeof input?.model === 'string' ? input.model.trim() : String(existing?.model ?? defaultSpeech.model).trim();
  const language = typeof input?.language === 'string' ? input.language.trim() : String(existing?.language ?? '').trim();
  const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : String(existing?.prompt ?? '').trim();

  let apiKey = typeof existing?.apiKey === 'string' ? existing.apiKey.trim() : '';
  if (input?.clearApiKey === true) {
    apiKey = '';
  } else if (typeof input?.apiKey === 'string' && input.apiKey.trim()) {
    apiKey = input.apiKey.trim();
  }

  if (model.length > 160 || /\p{Cc}/u.test(model)) throw new Error('模型名称无效。');
  if (language.length > 24 || (language && !/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{2,8})*$/.test(language))) {
    throw new Error('识别语言代码格式无效（例如 zh、en、ja，或留空自动检测）。');
  }
  if (prompt.length > 500) throw new Error('提示词最多 500 字符。');
  if (customReplacements.length > 4000) throw new Error('自定义纠错词表最多 4000 字符。');
  if (polishModel.length > 160 || /\p{Cc}/u.test(polishModel)) throw new Error('AI 纠错模型名称无效。');
  if (polishApiKey.length > 512 || /\p{Cc}/u.test(polishApiKey)) throw new Error('AI 纠错 API Key 格式无效。');
  if (apiKey.length > 512 || /\p{Cc}/u.test(apiKey)) throw new Error('API Key 格式无效。');

  const localMode = mode === 'local-stream' || mode === 'windows-offline';
  // A stored provider/key is not permission to upload. A switch from cloud
  // into a local engine starts private unless the form explicitly opts out.
  const voice = mode === 'local-stream' && localEngine === 'voice3';
  const gpu = mode === 'local-stream' && localEngine === 'gpu';
  const lite = mode === 'local-stream' && !voice && localModel === 'morai-lite';
  if (lite && gpu) throw new Error('MORAI Lite 仅支持本地轻量识别。');
  const localOnly = voice || gpu || lite || localMode && (typeof input?.localOnly === 'boolean' ? input.localOnly
    : (mode !== existingMode || (existing?.localOnly ?? !(input?.polishEnabled ?? existing?.polishEnabled))));
  // Before the separate switch, automatic Voice 3.0 followed localOnly.
  // Preserve that choice for old profiles, and keep partial edits lossless.
  const wantsTerms = input?.voice3OnlineTerms !== undefined ? input.voice3OnlineTerms === true
    : typeof input?.localOnly === 'boolean' ? localOnly === false
    : localEngine === existing?.localEngine && existing?.voice3OnlineTerms === true;
  const voice3OnlineTerms = mode === 'local-stream' && (voice || localEngine === 'auto' && !lite) &&
    voice3Mode !== 'exact' && wantsTerms;
  const preferred = input?.refineMode ?? (mode === existingMode ? existing?.refineMode : 'off');
  const requestedRefine = gpu ? 'qwen-gpu' : voice || lite || (localEngine === 'cpu' || platform === 'darwin') && preferred === 'qwen-gpu'
    ? 'off' : preferred;
  const neuralVad = !voice && !lite && (input?.neuralVad ?? existing?.neuralVad) === true;
  const vendorKeys = vendorCredentials(input?.vendorKeys, existing?.vendorKeys);
  const vendor = mode === 'local-stream' && !localOnly && providers.includes(requestedRefine);
  if (vendor && !vendorKeys[requestedRefine]) throw Error('请填写所选云端复核服务的凭据。');
  const localRefine = mode === 'local-stream' && ['sensevoice', 'qwen3', 'qwen-gpu'].includes(requestedRefine);
  const refineMode = vendor || localRefine ? requestedRefine
    : localMode && !localOnly && requestedRefine === 'cloud' ? 'cloud' : 'off';
  const polishEnabled = !voice && !lite && wantsPolish && (!localOnly || isLocalPolish({ polishBaseUrl }));
  if (polishEnabled) {
    if (!polishBaseUrl) throw new Error('启用 AI 上下文纠错时请填写接口地址（Base URL）。');
    if (!polishModel) throw new Error('启用 AI 上下文纠错时请填写模型名称。');
    const parsedPolish = new URL(polishBaseUrl);
    let canReuseKey = false;
    try {
      canReuseKey = Boolean(apiKey && baseUrl && new URL(baseUrl).origin === parsedPolish.origin);
    } catch { canReuseKey = false; }
    if (!polishApiKey && !canReuseKey && !isLoopbackHost(parsedPolish.hostname)) {
      throw new Error('启用 AI 上下文纠错时请填写 API Key（或使用本机 Ollama / 与云端语音同源地址以复用 Key）。');
    }
  }

  if (enabled || refineMode === 'cloud') {
    if (!baseUrl) throw new Error('启用云端语音转写时请填写接口地址（Base URL）。');
    if (!model) throw new Error('启用云端语音转写时请填写模型名称。');
    const parsed = new URL(baseUrl);
    if (!apiKey && !isLoopbackHost(parsed.hostname)) {
      throw new Error('启用云端语音转写时请填写 API Key。');
    }
  }

  return {
    mode,
    localEngine,
    voice3Mode,
    voice3OnlineTerms,
    voice3SilenceMs,
    localModel,
    localOnly,
    vendorKeys,
    refineMode,
    neuralVad,
    normalizeNumbers,
    autoPunctuation,
    autoFormat,
    autoCleanSpeech,
    autoFixTypos,
    customReplacements,
    polishEnabled,
    polishBaseUrl: polishBaseUrl || defaultSpeech.polishBaseUrl,
    polishApiKey,
    polishModel: polishModel || defaultSpeech.polishModel,
    enabled,
    baseUrl: baseUrl || defaultSpeech.baseUrl,
    apiKey,
    model: model || defaultSpeech.model,
    language,
    prompt,
    revision: typeof input?.revision === 'string' && input.revision ? input.revision : randomUUID()
  };
}

export function publicSpeechConfig(config, localStatus, platform = process.platform) {
  const current = config ?? defaultSpeech;
  const mode = speechModeForPlatform(validModes.has(current.mode)
    ? current.mode
    : (current.enabled ? 'cloud' : 'windows-offline'), platform);
  let polishUsesSharedKey = false;
  if (!current.polishApiKey && current.apiKey) {
    try {
      polishUsesSharedKey = new URL(current.polishBaseUrl || defaultSpeech.polishBaseUrl).origin ===
        new URL(current.baseUrl || defaultSpeech.baseUrl).origin;
    } catch { polishUsesSharedKey = false; }
  }
  return {
    mode,
    localEngine: current.localEngine ?? 'auto',
    voice3Mode: current.voice3Mode ?? 'inherit',
    voice3OnlineTerms: current.voice3OnlineTerms === true,
    voice3SilenceMs: current.voice3SilenceMs ?? -1,
    localOnly: current.localOnly ?? (mode !== 'cloud' && !current.polishEnabled),
    refineMode: current.refineMode || 'off',
    configuredVendors: providers.filter(id => current.vendorKeys?.[id]?.key),
    neuralVad: current.neuralVad === true,
    normalizeNumbers: current.normalizeNumbers !== false,
    windowsOfflineAvailable: platform === 'win32',
    localModel: current.localModel || defaultSpeech.localModel,
    autoPunctuation: current.autoPunctuation !== false,
    autoFormat: current.autoFormat !== false,
    autoCleanSpeech: current.autoCleanSpeech !== false,
    autoFixTypos: current.autoFixTypos !== false,
    customReplacements: current.customReplacements ?? '',
    polishEnabled: Boolean(current.polishEnabled),
    polishBaseUrl: current.polishBaseUrl || defaultSpeech.polishBaseUrl,
    polishModel: current.polishModel || defaultSpeech.polishModel,
    hasPolishApiKey: Boolean(current.polishApiKey),
    polishUsesSharedKey,
    polishApiKeyPreview: maskApiKey(current.polishApiKey),
    polishPresets,
    enabled: mode === 'cloud',
    baseUrl: current.baseUrl || defaultSpeech.baseUrl,
    model: current.model || defaultSpeech.model,
    language: current.language ?? '',
    prompt: current.prompt ?? '',
    hasApiKey: Boolean(current.apiKey),
    apiKeyPreview: maskApiKey(current.apiKey),
    revision: current.revision || '',
    presets: speechPresets,
    ...(localStatus ? { local: localStatus } : {})
  };
}

export function loadSpeechConfig(path) {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    return normalizeSpeechConfig(raw, defaultSpeech);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('读取语音转写配置失败，已回退默认配置。', error.message);
    }
    return { ...defaultSpeech, revision: randomUUID() };
  }
}

export function writeSpeechConfig(path, config) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
