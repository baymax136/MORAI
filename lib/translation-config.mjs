import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { normalizeSpeechBaseUrl, polishPresets } from './speech-config.mjs';

export const translationPresets = polishPresets;

export const VALID_TRANSLATION_ENGINES = Object.freeze(['auto', 'mymemory', 'microsoft', 'google', 'llm']);
const ENGINE_SET = new Set(VALID_TRANSLATION_ENGINES);

const defaultTranslationConfig = Object.freeze({
  engine: 'auto',
  llmBaseUrl: translationPresets[0].baseUrl,
  llmApiKey: '',
  llmModel: translationPresets[0].model
});

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

export function maskSecret(key) {
  const value = typeof key === 'string' ? key.trim() : '';
  if (!value) return '';
  if (value.length <= 8) return '••••';
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

export function translationLlmEndpointUrl(baseUrl) {
  const normalized = normalizeSpeechBaseUrl(baseUrl);
  if (!normalized) throw new Error('请填写翻译大模型的接口地址（Base URL）。');
  const url = new URL(normalized);
  const path = url.pathname.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(path)) return url.origin + path;
  if (!path) return url.origin + '/v1/chat/completions';
  return url.origin + path + '/chat/completions';
}

export function normalizeStoredTranslationConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const engine = ENGINE_SET.has(input.engine) ? input.engine : defaultTranslationConfig.engine;
  let llmBaseUrl = defaultTranslationConfig.llmBaseUrl;
  try {
    const cleaned = normalizeSpeechBaseUrl(input.llmBaseUrl);
    if (cleaned) llmBaseUrl = cleaned;
  } catch { /* fallback default */ }
  const llmApiKey = typeof input.llmApiKey === 'string' ? input.llmApiKey.trim() : '';
  const llmModel = typeof input.llmModel === 'string' && input.llmModel.trim()
    ? input.llmModel.trim().slice(0, 120)
    : defaultTranslationConfig.llmModel;
  return { engine, llmBaseUrl, llmApiKey, llmModel };
}

export function loadTranslationConfig(filePath) {
  try {
    return normalizeStoredTranslationConfig(JSON.parse(readFileSync(filePath, 'utf8')));
  } catch {
    return { ...defaultTranslationConfig };
  }
}

export function writeTranslationConfig(filePath, config) {
  const clean = normalizeStoredTranslationConfig(config);
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, JSON.stringify(clean, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    renameSync(tempPath, filePath);
  } catch (error) {
    try { rmSync(tempPath, { force: true }); } catch {}
    throw error;
  }
  return clean;
}

export function validateTranslationConfig(input, current = defaultTranslationConfig) {
  const base = normalizeStoredTranslationConfig(current);
  const engine = typeof input?.engine === 'string' ? input.engine.trim() : base.engine;
  if (!ENGINE_SET.has(engine)) {
    throw Object.assign(new Error('不支持的翻译引擎类型。'), { status: 400 });
  }
  const rawBaseUrl = typeof input?.llmBaseUrl === 'string' ? input.llmBaseUrl.trim() : base.llmBaseUrl;
  const llmBaseUrl = rawBaseUrl ? normalizeSpeechBaseUrl(rawBaseUrl) : '';
  const llmModel = typeof input?.llmModel === 'string' ? input.llmModel.trim() : base.llmModel;
  if (llmModel.length > 120 || /\p{Cc}/u.test(llmModel)) {
    throw Object.assign(new Error('模型名称格式无效。'), { status: 400 });
  }
  let llmApiKey = base.llmApiKey;
  if (input?.clearLlmApiKey === true) {
    llmApiKey = '';
  } else if (typeof input?.llmApiKey === 'string' && input.llmApiKey.trim()) {
    const candidate = input.llmApiKey.trim();
    if (candidate.length > 500 || /\p{Cc}/u.test(candidate)) {
      throw Object.assign(new Error('API Key 格式无效。'), { status: 400 });
    }
    llmApiKey = candidate;
  }
  if (engine === 'llm') {
    if (!llmBaseUrl) throw Object.assign(new Error('使用 AI 大模型翻译时请填写接口地址（Base URL）。'), { status: 400 });
    if (!llmModel) throw Object.assign(new Error('使用 AI 大模型翻译时请填写模型名称。'), { status: 400 });
    const parsed = new URL(translationLlmEndpointUrl(llmBaseUrl));
    if (!llmApiKey && !isLoopbackHost(parsed.hostname)) {
      // Allow reusing speech polish key at runtime, so we don't hard-reject here if caller intends reuse
    }
  }
  return {
    engine,
    llmBaseUrl: llmBaseUrl || defaultTranslationConfig.llmBaseUrl,
    llmApiKey,
    llmModel: llmModel || defaultTranslationConfig.llmModel
  };
}

export function publicTranslationConfig(config, { cacheSize = 0, speechConfig = null } = {}) {
  const clean = normalizeStoredTranslationConfig(config);
  const canReusePolishKey = Boolean(
    !clean.llmApiKey &&
    speechConfig?.polishApiKey &&
    speechConfig?.polishBaseUrl &&
    safeOrigin(speechConfig.polishBaseUrl) === safeOrigin(clean.llmBaseUrl)
  );
  return {
    engine: clean.engine,
    llmBaseUrl: clean.llmBaseUrl,
    llmModel: clean.llmModel,
    hasLlmApiKey: Boolean(clean.llmApiKey),
    llmApiKeyMask: maskSecret(clean.llmApiKey),
    canReusePolishKey,
    cacheSize,
    presets: translationPresets
  };
}

function safeOrigin(raw) {
  try { return new URL(normalizeSpeechBaseUrl(raw)).origin; }
  catch { return ''; }
}
