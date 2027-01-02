import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { decryptBackup, encryptBackup } from '../lib/configuration-backup.mjs';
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

const chrome = [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'
].find(existsSync);

test('encrypted backup explains validation failures and can be saved after browser activation expires', { skip: !chrome }, async t => {
  const password = 'configuration-backup-fixture';
  const contents = { settings: { theme: 'dark' } };
  const encrypted = await encryptBackup(contents, password);
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ acceptDownloads: true });
  const publicFile = name => fileURLToPath(new URL('../public/' + name, import.meta.url));
  const origin = 'https://morai-backup.test';
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname === '/settings') {
      return route.fulfill({ path: publicFile('index.html') });
    }
    if (url.origin === origin && url.pathname === '/configuration-transfer.js') {
      return route.fulfill({ path: publicFile('configuration-transfer.js') });
    }
    return route.abort();
  });
  await page.goto(origin + '/settings');
  await page.evaluate(async () => {
    const { installConfigurationTransfer } = await import('/configuration-transfer.js');
    document.querySelector('#configuration').hidden = false;
    document.querySelector('#config-transfer').hidden = false;
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: false } });
    installConfigurationTransfer((path, body) => new Promise(resolve => {
      window.backupRequest = { path, body, resolve };
    }), {
      destinations: () => [],
      report: (error, target = 'config-transfer-status') => {
        document.getElementById(target).textContent = error.message;
      }
    });
  });

  const button = page.getByRole('button', { name: '导出加密备份' });
  const status = page.locator('#config-transfer-export-status');
  await button.click();
  assert.match(await status.textContent({ timeout: 3000 }), /备份密码/);
  assert.equal(await page.evaluate(() => !!window.backupRequest), false);

  await page.locator('#config-backup-password').fill(password);
  await button.click();
  assert.match(await status.textContent(), /正在生成/);
  assert.equal(await button.isDisabled(), true);
  assert.deepEqual(await page.evaluate(() => {
    const { path, body } = window.backupRequest;
    return { path, body };
  }), {
    path: '/api/configuration/transfer/backup',
    body: { action: 'export', groups: ['settings', 'accounts', 'keys', 'pairing'], password }
  });

  let automaticDownloads = 0;
  page.on('download', () => { automaticDownloads++; });
  await page.evaluate(profile => window.backupRequest.resolve(profile), encrypted);
  const link = page.getByRole('link', { name: '保存加密备份' });
  await link.waitFor();
  assert.match(await status.textContent(), /请点.*保存加密备份/);
  assert.equal(automaticDownloads, 0);
  assert.equal(await page.locator('#config-backup-password').inputValue(), '');

  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  assert.equal(download.suggestedFilename(), 'MORAI-config-backup.json');
  const saved = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.deepEqual(await decryptBackup(saved, password), contents);
  assert.equal(await link.isVisible(), true);

  await page.locator('#config-transfer-file').setInputFiles(await download.path());
  await page.locator('#config-restore-password').fill(password);
  await page.locator('#config-transfer-preview').click();
  await page.evaluate(() => window.backupRequest.resolve({
    groups: ['settings', 'accounts', 'keys', 'pairing'], missing: [{ kind: 'tts', id: 'kokoro-zh-en', name: 'Kokoro' }]
  }));
  assert.equal(await page.locator('#config-restore-groups input:checked').count(), 4);
  await page.locator('#config-transfer-apply').click();
  const dialog = page.locator('#config-backup-models');
  await dialog.waitFor();
  assert.match(await dialog.textContent(), /Kokoro/);
  await dialog.getByText('取消').click();
  assert.equal(await page.evaluate(() => window.backupRequest.body.action), 'preview');
  await page.locator('#config-transfer-apply').click();
  await dialog.getByText('一键安装并恢复').click();
  // The dialog close event runs in a later task, after the button click.
  await page.waitForFunction(() => window.backupRequest.body?.action !== 'preview', undefined, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.backupRequest.path), '/api/configuration/tts/local');
  await page.evaluate(() => window.backupRequest.resolve({ tts: { local: { models: [] } } }));
  assert.deepEqual(await page.evaluate(() => window.backupRequest.body),
    { modelId: 'kokoro-zh-en', autoEnable: false, includePunctuation: false });
  await page.evaluate(() => window.backupRequest.resolve({ tts: { local: { installing: { progress: 30 } } } }));
  await page.waitForFunction(() => window.backupRequest.path.endsWith('tts/local'));
  await page.evaluate(() => window.backupRequest.resolve({ tts: { local: { models: [{ id: 'kokoro-zh-en', installed: true }] } } }));
  const restored = await page.evaluate(() => window.backupRequest.body);
  assert.equal(restored.action, 'restore');
  assert.deepEqual(restored.groups, ['settings', 'accounts', 'keys', 'pairing']);
  await page.evaluate(() => window.backupRequest.resolve({ applied: window.backupRequest.body.groups, skipped: [] }));
  assert.equal(await page.locator('#config-restore-options').isHidden(), true);
});
