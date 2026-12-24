import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  createEmptyUiPreferences,
  loadUiPreferences,
  mergeUiPreferences,
  viewUiPreferencesForBucket,
  writeUiPreferences
} from '../lib/ui-preferences.mjs';

test('ui-preferences isolates desktop and mobile buckets, syncs shared keys, strips sensitive keys, and persists atomically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-ui-prefs-'));
  const filePath = join(dir, 'ui-preferences.json');
  try {
    const initial = loadUiPreferences(filePath);
    assert.deepEqual(initial, createEmptyUiPreferences());

    // Desktop saves shared theme/voice/pet + desktop-specific zoom & pet-size + disallowed sensitive keys
    const r1 = mergeUiPreferences(initial, {
      bucket: 'desktop',
      shared: {
        theme: 'dark',
        'voice-delivery': 'hybrid',
        'voice-polish': 'auto',
        'pet-opacity': '0.75',
        'pairing-code': 'SECRET-MUST-DROP',
        'notify-browser': 'true'
      },
      bucketValues: {
        'page-scale': '96',
        'pet-size': '1.25',
        'relay:client-identity:v1': 'SECRET-KEY-MUST-DROP'
      }
    });
    assert.equal(r1.changed, true);
    assert.ok(r1.prefs.updatedAt);
    assert.equal(r1.prefs.shared.theme, 'dark');
    assert.equal(r1.prefs.shared['voice-delivery'], 'hybrid');
    assert.equal(r1.prefs.shared['voice-polish'], 'auto');
    assert.equal(r1.prefs.shared['pet-opacity'], '0.75');
    assert.equal(r1.prefs.shared['pairing-code'], undefined);
    assert.equal(r1.prefs.shared['notify-browser'], undefined);
    assert.equal(r1.prefs.buckets.desktop['page-scale'], '96');
    assert.equal(r1.prefs.buckets.desktop['pet-size'], '1.25');
    assert.equal(r1.prefs.buckets.desktop['relay:client-identity:v1'], undefined);

    // Mobile saves mobile-specific zoom & pet-size without overwriting desktop bucket
    const r2 = mergeUiPreferences(r1.prefs, {
      bucket: 'mobile',
      shared: { 'show-relay-badge': 'false' },
      bucketValues: { 'page-scale': '80', 'pet-size': '0.8' }
    });
    writeUiPreferences(filePath, r2.prefs);

    const reloaded = loadUiPreferences(filePath);
    const desktopView = viewUiPreferencesForBucket(reloaded, 'desktop');
    const mobileView = viewUiPreferencesForBucket(reloaded, 'mobile');

    // Both share shared keys
    assert.equal(desktopView.shared.theme, 'dark');
    assert.equal(mobileView.shared.theme, 'dark');
    assert.equal(desktopView.shared['show-relay-badge'], 'false');
    assert.equal(mobileView.shared['show-relay-badge'], 'false');

    // Each keeps its own bucketed values
    assert.equal(desktopView.bucketValues['page-scale'], '96');
    assert.equal(desktopView.bucketValues['pet-size'], '1.25');
    assert.equal(mobileView.bucketValues['page-scale'], '80');
    assert.equal(mobileView.bucketValues['pet-size'], '0.8');

    // Null deletes a key cleanly (e.g. reset scale)
    const r3 = mergeUiPreferences(reloaded, {
      bucket: 'desktop',
      bucketValues: { 'page-scale': null }
    });
    assert.equal(r3.changed, true);
    assert.equal(r3.prefs.buckets.desktop['page-scale'], undefined);
    assert.equal(r3.prefs.buckets.mobile['page-scale'], '80');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
