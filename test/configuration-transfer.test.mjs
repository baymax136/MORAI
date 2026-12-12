import test from 'node:test';
import assert from 'node:assert/strict';
import { exportConfiguration, planConfigurationImport } from '../lib/configuration-transfer.mjs';
import { normalizeClientDefaults } from '../lib/client-defaults.mjs';
import { normalizeSpeechConfig } from '../lib/speech-config.mjs';
import { normalizeTtsConfig } from '../lib/tts-config.mjs';
import { validateTranslationConfig } from '../lib/translation-config.mjs';

const target = {
  ui: { shared: { theme: 'light' }, buckets: { desktop: { 'pet-pos-v2': 'destination' } } },
  clientDefaults: normalizeClientDefaults({ codex: { permissionMode: 'manual' } }),
  speech: normalizeSpeechConfig({ mode: 'disabled', apiKey: 'test-target-key' }),
  tts: normalizeTtsConfig({}),
  translation: validateTranslationConfig({})
};
const prerequisites = { platform: 'darwin', asrReady: () => false, ttsReady: () => false };

test('portable configuration preserves destination permissions, secrets and window placement', () => {
  const profile = exportConfiguration({
    ...target,
    ui: { shared: { theme: 'dark', token: 'source-secret' }, buckets: { desktop: { 'pet-pos-v2': 'source-position' } } },
    clientDefaults: { codex: { model: 'test-model', effort: 'high', permissionMode: 'full-access' } },
    speech: { ...target.speech, apiKey: 'source-secret', baseUrl: 'https://source.example' }
  });
  assert.doesNotMatch(JSON.stringify(profile), /source-secret|source-position|source\.example|full-access/);
  profile.settings.speech.clearApiKey = true;
  profile.settings.clientDefaults.codex.permissionMode = 'full-access';

  const { next, skipped } = planConfigurationImport(profile, target, prerequisites);
  assert.deepEqual(skipped, []);
  assert.equal(next.ui.shared.theme, 'dark');
  assert.equal(next.ui.buckets.desktop['pet-pos-v2'], 'destination');
  assert.equal(next.clientDefaults.codex.model, 'test-model');
  assert.equal(next.clientDefaults.codex.permissionMode, 'manual');
  assert.equal(next.speech.apiKey, 'test-target-key');
});

test('migration keeps working modes when native models or platform support are absent', () => {
  const profile = exportConfiguration({
    ...target, speech: { ...target.speech, mode: 'windows-offline', language: 'en' },
    tts: { ...target.tts, mode: 'local', speed: 1.35 },
    translation: { ...target.translation, engine: 'llm' }
  });
  const { next, skipped } = planConfigurationImport(profile, target, prerequisites);
  assert.equal(skipped.length, 3);
  assert.equal(next.speech.mode, target.speech.mode);
  assert.equal(next.speech.language, 'en');
  assert.equal(next.tts.mode, target.tts.mode);
  assert.equal(next.tts.speed, 1.35);
  assert.equal(next.translation.engine, target.translation.engine);

  profile.settings.speech.mode = 'local-stream';
  assert.match(planConfigurationImport(profile, target, prerequisites).skipped[0], /尚未部署/);
  assert.throws(() => planConfigurationImport({ ...profile, version: 2 }, target, prerequisites), /第 1 版/);
});
