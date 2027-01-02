import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, renameSync, rmSync } from 'node:fs';
import { CLIENT_DEFAULT_KEYS, normalizeClientDefaults } from './client-defaults.mjs';
import { normalizeSpeechConfig } from './speech-config.mjs';
import { normalizeTtsConfig } from './tts-config.mjs';
import { validateTranslationConfig } from './translation-config.mjs';
import { mergeUiPreferences, normalizeUiPreferences, TONE_KEYS } from './ui-preferences.mjs';

const format = 'morai-configuration';
export const maxConfigurationTransferBytes = 256_000;
const speechFields = {
  mode: 'string', localModel: 'string', language: 'string', prompt: 'string', autoPunctuation: 'boolean',
  normalizeNumbers: 'boolean', autoFormat: 'boolean', autoCleanSpeech: 'boolean', autoFixTypos: 'boolean', customReplacements: 'string'
};
const ttsFields = { mode: 'string', localModel: 'string', localSpeakerId: 'number', speed: 'number', autoSpeak: 'boolean' };
const translationFields = { engine: 'string' };
const clientFields = { model: 'string', effort: 'string', serviceTier: 'string' };
const sections = ['ui', 'clientDefaults', 'speech', 'tts', 'translation'];
const buckets = ['desktop', 'mobile'];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const pick = (value, fields) => Object.fromEntries(Object.entries(fields)
  .filter(([key, type]) => typeof value?.[key] === type)
  .map(([key]) => [key, value[key]]));
const pickClients = value => Object.fromEntries(CLIENT_DEFAULT_KEYS.map(client => [client, pick(value?.[client], clientFields)]));

function portableUi(value) {
  const { shared, buckets: profiles } = normalizeUiPreferences(value);
  for (const key of TONE_KEYS) delete shared[key];
  for (const bucket of buckets) {
    delete profiles[bucket]['pet-pos-v2'];
    delete profiles[bucket]['remote-offscreen'];
  }
  return { shared, buckets: profiles };
}

export function exportConfiguration(current) {
  return {
    format, version: 1,
    settings: {
      ui: portableUi(current.ui),
      clientDefaults: pickClients(current.clientDefaults),
      speech: pick(current.speech, speechFields),
      tts: pick(current.tts, ttsFields),
      translation: pick(current.translation, translationFields)
    }
  };
}

export function planConfigurationImport(profile, current, { platform, asrReady, ttsReady }) {
  if (profile?.format !== format || profile?.version !== 1 || !record(profile.settings)) {
    throw new Error('请选择 MORAI 导出的第 1 版配置文件。');
  }
  const incoming = profile.settings;
  const selected = sections.filter(key => Object.hasOwn(incoming, key));
  if (!selected.length || selected.some(key => !record(incoming[key]))) {
    throw new Error('配置文件没有可导入的设置，或设置格式有误。');
  }
  const next = {};
  const skipped = [];

  if (incoming.ui) {
    const ui = portableUi(incoming.ui);
    let prefs = current.ui;
    for (const bucket of buckets) {
      prefs = mergeUiPreferences(prefs, { bucket, shared: ui.shared, bucketValues: ui.buckets[bucket] }).prefs;
    }
    next.ui = prefs;
  }
  if (incoming.clientDefaults) {
    next.clientDefaults = normalizeClientDefaults(pickClients(incoming.clientDefaults), current.clientDefaults);
  }
  if (incoming.speech) {
    const speech = pick(incoming.speech, speechFields);
    const normalized = normalizeSpeechConfig({ ...speech, mode: current.speech.mode }, current.speech, platform);
    const hasModel = (!speech.localModel || speech.localModel === normalized.localModel) && asrReady(normalized.localModel);
    if (speech.mode === 'windows-offline' && platform !== 'win32') {
      skipped.push('目标电脑不支持 Windows 离线转写，已保留原转写模式。');
      delete speech.mode;
    } else if (speech.mode === 'local-stream' && !hasModel) {
      skipped.push('目标电脑尚未部署所选的流式模型，已保留原转写模式和模型。');
      delete speech.mode;
      delete speech.localModel;
    } else if (speech.mode === 'cloud' && current.speech.mode !== 'cloud') {
      skipped.push('请在目标电脑设置云端转写服务，已保留原转写模式。');
      delete speech.mode;
    }
    if ((speech.mode ?? current.speech.mode) === 'local-stream' && !hasModel) {
      delete speech.localModel;
    }
    next.speech = normalizeSpeechConfig(speech, current.speech, platform);
  }
  if (incoming.tts) {
    const tts = pick(incoming.tts, ttsFields);
    const targetSpeech = next.speech ?? current.speech;
    const normalized = normalizeTtsConfig({ ...tts, mode: current.tts.mode }, current.tts, targetSpeech);
    const hasModel = (!tts.localModel || tts.localModel === normalized.localModel) && ttsReady(normalized.localModel);
    if (tts.mode === 'local' && !hasModel) {
      skipped.push('目标电脑尚未部署所选的朗读模型，已保留原朗读模式和音色。');
      delete tts.mode;
      delete tts.localModel;
      delete tts.localSpeakerId;
    } else if (['cloud', 'azure'].includes(tts.mode) && tts.mode !== current.tts.mode) {
      skipped.push('请在目标电脑设置云端朗读服务，已保留原朗读模式。');
      delete tts.mode;
    }
    if ((tts.mode ?? current.tts.mode) === 'local' && !hasModel) {
      delete tts.localModel;
      delete tts.localSpeakerId;
    }
    next.tts = normalizeTtsConfig(tts, current.tts, targetSpeech);
  }
  if (incoming.translation) {
    const translation = pick(incoming.translation, translationFields);
    if (translation.engine === 'llm' && current.translation.engine !== 'llm') {
      skipped.push('请在目标电脑设置 AI 大模型翻译服务，已保留原翻译引擎。');
      delete translation.engine;
    }
    next.translation = validateTranslationConfig(translation, current.translation);
  }
  return { next, skipped };
}

// Stage every write first. If replacing a file fails, restore any files already replaced.
export function writeImportedConfiguration(next, stores) {
  const suffix = '.' + randomUUID();
  const entries = Object.entries(next).map(([key, value]) => {
    const [path, write] = stores[key];
    return { path, write, value, staged: path + suffix + '.new', backup: path + suffix + '.bak' };
  });
  try {
    for (const entry of entries) {
      entry.write(entry.staged, entry.value);
      if (existsSync(entry.path)) {
        copyFileSync(entry.path, entry.backup);
        entry.hadFile = true;
      }
    }
    for (const entry of entries) {
      renameSync(entry.staged, entry.path);
      entry.replaced = true;
    }
  } catch (error) {
    const failures = [error];
    for (const entry of entries.filter(entry => entry.replaced).reverse()) {
      try {
        if (entry.hadFile) renameSync(entry.backup, entry.path);
        else rmSync(entry.path, { force: true });
      } catch (rollbackError) {
        entry.keepBackup = entry.hadFile;
        failures.push(rollbackError);
      }
    }
    if (failures.length > 1) throw new AggregateError(failures, '配置导入未完成，无法恢复部分原始配置文件。');
    throw error;
  } finally {
    for (const entry of entries) {
      try { rmSync(entry.staged, { force: true }); } catch {}
      if (!entry.keepBackup) {
        try { rmSync(entry.backup, { force: true }); } catch {}
      }
    }
  }
}
