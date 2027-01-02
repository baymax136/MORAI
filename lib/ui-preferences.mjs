import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const TONE_KEYS = ['tone:complete', 'tone:approval', 'tone:error'];
export const SHARED_UI_PREF_KEYS = Object.freeze([
  ...TONE_KEYS,
  'theme',
  'font',
  'voice-focus',
  'speech-use-context',
  'speech-use-bias',
  'speech-use-learning',
  'notify-browser',
  'search-types',
  'pet-drag',
  'ui-lang',
  'send-behavior',
  'translate-enabled',
  'translate-target',
  'translate-display',
  'translate-scope-workspaces',
  'translate-scope-titles',
  'translate-scope-reasoning',
  'translate-scope-replies',
  'enter',
  'show-voice',
  'voice-trigger',
  'voice-delivery',
  'voice-layout',
  'voice-polish',
  'auto-speak',
  'notify-sound',
  'show-context',
  'show-token-summary',
  'show-quota',
  'show-relay-badge',
  'show-pet',
  'pet-skin',
  'pet-opacity',
  'pet-behavior'
]);

export const BUCKET_UI_PREF_KEYS = Object.freeze([
  'quick-settings:v1:browser',
  'quick-settings:v1:android',
  'page-scale',
  'text-scale',
  'pet-size',
  'pet-pos-v2',
  'sidebar-width',
  'sidebar-open',
  'remote-fps',
  'remote-mode',
  'remote-button-transparency',
  'remote-fps-indicator',
  'remote-offscreen',
  'remote-swipe-amplitude',
  'remote-swipe-inertia'
]);

const SHARED_KEY_SET = new Set(SHARED_UI_PREF_KEYS);
const BUCKET_KEY_SET = new Set(BUCKET_UI_PREF_KEYS);
const VALID_BUCKETS = new Set(['desktop', 'mobile']);
const MAX_VALUE_LEN = 4096;
const valueLimit = key => TONE_KEYS.includes(key) ? 704 * 1024 : MAX_VALUE_LEN;

export function normalizeUiPrefBucket(raw) {
  return raw === 'mobile' ? 'mobile' : 'desktop';
}

function sanitizeKeyMap(raw, allowedSet) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (!allowedSet.has(k)) continue;
    if (typeof v !== 'string') continue;
    if (v.length > valueLimit(k)) continue;
    out[k] = v;
  }
  return out;
}

export function createEmptyUiPreferences() {
  return {
    version: 1,
    updatedAt: null,
    shared: {},
    buckets: {
      desktop: {},
      mobile: {}
    }
  };
}

export function normalizeUiPreferences(raw) {
  const base = createEmptyUiPreferences();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  return {
    version: 1,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : null,
    shared: sanitizeKeyMap(raw.shared, SHARED_KEY_SET),
    buckets: {
      desktop: sanitizeKeyMap(raw.buckets?.desktop, BUCKET_KEY_SET),
      mobile: sanitizeKeyMap(raw.buckets?.mobile, BUCKET_KEY_SET)
    }
  };
}

export function loadUiPreferences(filePath) {
  try {
    const text = readFileSync(filePath, 'utf8');
    return normalizeUiPreferences(JSON.parse(text));
  } catch {
    return createEmptyUiPreferences();
  }
}

export function writeUiPreferences(filePath, prefs) {
  const clean = normalizeUiPreferences(prefs);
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

export function mergeUiPreferences(current, patch = {}) {
  const next = normalizeUiPreferences(current);
  const bucket = VALID_BUCKETS.has(patch?.bucket) ? patch.bucket : normalizeUiPrefBucket(patch?.bucket);
  let changed = false;

  const applyMap = (target, incoming, allowedSet) => {
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return;
    for (const [key, val] of Object.entries(incoming)) {
      if (!allowedSet.has(key)) continue;
      if (val === null || val === undefined) {
        if (Object.prototype.hasOwnProperty.call(target, key)) {
          delete target[key];
          changed = true;
        }
        continue;
      }
      if (typeof val !== 'string' || val.length > valueLimit(key)) continue;
      if (target[key] !== val) {
        target[key] = val;
        changed = true;
      }
    }
  };

  applyMap(next.shared, patch?.shared, SHARED_KEY_SET);
  applyMap(next.buckets[bucket], patch?.bucketValues, BUCKET_KEY_SET);

  if (changed || !next.updatedAt) {
    next.updatedAt = new Date().toISOString();
  }
  return { prefs: next, changed };
}

export function viewUiPreferencesForBucket(prefs, rawBucket) {
  const clean = normalizeUiPreferences(prefs);
  const bucket = normalizeUiPrefBucket(rawBucket);
  return {
    version: clean.version,
    updatedAt: clean.updatedAt,
    bucket,
    shared: { ...clean.shared },
    bucketValues: { ...clean.buckets[bucket] }
  };
}
