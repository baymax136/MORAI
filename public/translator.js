import { getLocale, onLocaleChange } from './i18n.js';

const MAX_CLIENT_CACHE = 2500;
const PERSIST_CACHE_KEY = 'morai:tr-cache-v1';
const MAX_PERSIST_ENTRIES = 600;
const MAX_PERSIST_TOTAL_CHARS = 360_000;
const MAX_PERSIST_ITEM_CHARS = 6000;
const PERSIST_DEBOUNCE_MS = 400;

const BATCH_DEBOUNCE_MS = 25;
const MAX_SHORT_BATCH_SIZE = 12;
const MAX_SHORT_BATCH_CHARS = 6000;
const MAX_INFLIGHT_BATCHES = 4;
const FAIL_COOLDOWN_MS = 5_000;

const PREF_KEYS = Object.freeze({
  enabled: 'translate-enabled',
  target: 'translate-target',
  display: 'translate-display',
  workspaces: 'translate-scope-workspaces',
  titles: 'translate-scope-titles',
  reasoning: 'translate-scope-reasoning',
  replies: 'translate-scope-replies'
});

const DEFAULTS = Object.freeze({
  enabled: false,
  target: 'auto',
  display: 'replace',
  scopes: {
    workspaces: true,
    titles: true,
    reasoning: true,
    replies: true
  }
});

function getBrowserStorage() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

let apiCaller = null;
let prefReader = (key, fallback) => {
  try { return getBrowserStorage()?.getItem('morai:' + key) ?? fallback; } catch { return fallback; }
};
let prefWriter = (key, value) => {
  try { getBrowserStorage()?.setItem('morai:' + key, value); } catch { /* ignore */ }
};

let state = loadState();
const listeners = new Set();
const cache = new Map();
const failedAt = new Map();
const pendingByKey = new Map();
const shortQueue = [];
const longQueue = [];
let flushTimer = null;
let inFlightBatches = 0;
let persistTimer = null;
let persistDirty = false;

function hydratePersistentCache() {
  try {
    const storage = getBrowserStorage();
    if (!storage) return;
    const raw = storage.getItem(PERSIST_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
    for (const pair of entries) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string' && pair[1]) {
        cache.set(pair[0], pair[1]);
      }
    }
  } catch { /* ignore corrupted storage */ }
}

function flushPersistentCacheNow() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (!persistDirty) return;
  persistDirty = false;
  try {
    const storage = getBrowserStorage();
    if (!storage) return;
    const all = [...cache.entries()];
    const selected = [];
    let totalChars = 0;
    for (let i = all.length - 1; i >= 0 && selected.length < MAX_PERSIST_ENTRIES; i--) {
      const [k, v] = all[i];
      if (k.length + v.length > MAX_PERSIST_ITEM_CHARS * 2) continue;
      if (totalChars + k.length + v.length > MAX_PERSIST_TOTAL_CHARS) continue;
      selected.push([k, v]);
      totalChars += k.length + v.length;
    }
    selected.reverse();
    let payload = JSON.stringify({ v: 1, entries: selected });
    try {
      storage.setItem(PERSIST_CACHE_KEY, payload);
    } catch {
      // Quota exceeded: trim to newest half and retry once
      const half = selected.slice(Math.floor(selected.length / 2));
      try {
        storage.setItem(PERSIST_CACHE_KEY, JSON.stringify({ v: 1, entries: half }));
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

function schedulePersistentCacheFlush() {
  persistDirty = true;
  if (persistTimer || !getBrowserStorage()) return;
  persistTimer = setTimeout(flushPersistentCacheNow, PERSIST_DEBOUNCE_MS);
}

hydratePersistentCache();

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', flushPersistentCacheNow);
  window.addEventListener('beforeunload', flushPersistentCacheNow);
}

function readBool(key, fallback) {
  const val = prefReader(key, fallback ? 'true' : 'false');
  return val === 'true' ? true : val === 'false' ? false : fallback;
}

function loadState() {
  const targetRaw = prefReader(PREF_KEYS.target, DEFAULTS.target);
  const target = ['auto', 'zh-CN', 'en'].includes(targetRaw) ? targetRaw : DEFAULTS.target;
  const displayRaw = prefReader(PREF_KEYS.display, DEFAULTS.display);
  const display = ['replace', 'bilingual'].includes(displayRaw) ? displayRaw : DEFAULTS.display;
  return {
    enabled: readBool(PREF_KEYS.enabled, DEFAULTS.enabled),
    target,
    display,
    scopes: {
      workspaces: readBool(PREF_KEYS.workspaces, DEFAULTS.scopes.workspaces),
      titles: readBool(PREF_KEYS.titles, DEFAULTS.scopes.titles),
      reasoning: readBool(PREF_KEYS.reasoning, DEFAULTS.scopes.reasoning),
      replies: readBool(PREF_KEYS.replies, DEFAULTS.scopes.replies)
    }
  };
}

function statesEqual(a, b) {
  return a.enabled === b.enabled
    && a.target === b.target
    && a.display === b.display
    && a.scopes.workspaces === b.scopes.workspaces
    && a.scopes.titles === b.scopes.titles
    && a.scopes.reasoning === b.scopes.reasoning
    && a.scopes.replies === b.scopes.replies;
}

function notify() {
  for (const fn of listeners) {
    try { fn(getTranslationState()); } catch { /* ignore */ }
  }
}

export function initTranslator({ api, readPreference, savePreference } = {}) {
  if (typeof api === 'function') apiCaller = api;
  if (typeof readPreference === 'function') prefReader = readPreference;
  if (typeof savePreference === 'function') prefWriter = savePreference;
  state = loadState();
  notify();
}

export function reloadTranslatorPrefs() {
  const next = loadState();
  if (statesEqual(state, next)) return;
  state = next;
  notify();
}

export function getTranslationState() {
  return {
    enabled: state.enabled,
    target: state.target,
    effectiveTarget: getTargetLang(),
    display: state.display,
    scopes: { ...state.scopes }
  };
}

export function getTargetLang() {
  if (state.target === 'zh-CN' || state.target === 'en') return state.target;
  return getLocale() === 'en' ? 'en' : 'zh-CN';
}

export function isScopeEnabled(scope) {
  if (!state.enabled) return false;
  return Boolean(state.scopes[scope]);
}

export function updateTranslationSettings(patch = {}) {
  let changed = false;
  if (typeof patch.enabled === 'boolean' && patch.enabled !== state.enabled) {
    state.enabled = patch.enabled;
    prefWriter(PREF_KEYS.enabled, String(patch.enabled));
    changed = true;
  }
  if (typeof patch.target === 'string' && ['auto', 'zh-CN', 'en'].includes(patch.target) && patch.target !== state.target) {
    state.target = patch.target;
    prefWriter(PREF_KEYS.target, patch.target);
    changed = true;
  }
  if (typeof patch.display === 'string' && ['replace', 'bilingual'].includes(patch.display) && patch.display !== state.display) {
    state.display = patch.display;
    prefWriter(PREF_KEYS.display, patch.display);
    changed = true;
  }
  if (patch.scopes && typeof patch.scopes === 'object') {
    for (const key of ['workspaces', 'titles', 'reasoning', 'replies']) {
      if (typeof patch.scopes[key] === 'boolean' && patch.scopes[key] !== state.scopes[key]) {
        state.scopes[key] = patch.scopes[key];
        prefWriter(PREF_KEYS[key], String(patch.scopes[key]));
        changed = true;
      }
    }
  }
  if (changed) notify();
  return getTranslationState();
}

export function subscribeTranslation(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

onLocaleChange(() => {
  if (state.target === 'auto') notify();
});

export function needsTranslationClient(text, targetLang = getTargetLang()) {
  const raw = String(text ?? '');
  if (!raw.trim()) return false;
  const stripped = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[A-Za-z]:\\[^\s]+/g, ' ')
    .replace(/\/[\w./-]+/g, ' ')
    .replace(/[\d\s\p{P}\p{S}]+/gu, '');
  if (!stripped) return false;
  const cjk = (stripped.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g) || []).length;
  const latin = (stripped.match(/[A-Za-z]/g) || []).length;
  const total = cjk + latin;
  if (!total) return false;
  if (targetLang === 'zh-CN') {
    if (cjk > 0 && latin === 0) return false;
    if (cjk >= 4 && cjk / total >= 0.35 && latin < 45) return false;
    if (cjk >= 12 && cjk / total >= 0.48) return false;
    return latin >= 2;
  }
  return cjk >= 1;
}

function makeCacheKey(text, kind, targetLang) {
  return `${targetLang}|${kind}|${text}`;
}

function isBadTranslation(text) {
  const s = String(text || '');
  return /MYMEMORY WARNING:/i.test(s)
    || /PLEASE SELECT TWO DISTINCT LANGUAGES/i.test(s)
    || /QUERY LENGTH LIMIT EXCEEDED/i.test(s);
}

export function getCachedTranslation(text, kind = 'plain', targetLang = getTargetLang()) {
  const key = makeCacheKey(text, kind, targetLang);
  if (!cache.has(key)) return null;
  const val = cache.get(key);
  cache.delete(key);
  cache.set(key, val);
  return val;
}

// Check again at playback time. The reply may have been translated while queued.
export async function chineseReplyForSpeech(text) {
  if (getTargetLang() !== 'zh-CN') return null;
  const cached = getCachedTranslation(text, 'reply');
  if (cached !== null) return cached;
  const pending = pendingByKey.get(makeCacheKey(text, 'reply', 'zh-CN'));
  // A single manually requested translation also works with auto-translation off.
  if (!pending && !isScopeEnabled('replies')) return null;
  try {
    const result = await (pending ?? requestTranslation(text, 'reply'));
    if (!result.failed && !result.skipped && getTargetLang() === 'zh-CN') return result.translated;
  } catch { /* Keep the original reply available when translation fails. */ }
  return null;
}

export function getSearchableText(text, kind = 'plain') {
  const raw = String(text ?? '');
  if (!raw) return '';
  const targetLang = getTargetLang();
  const altLang = targetLang === 'en' ? 'zh-CN' : 'en';
  const parts = [raw];
  const tr1 = cache.get(makeCacheKey(raw, kind, targetLang));
  if (tr1 && tr1 !== raw) parts.push(tr1);
  const tr2 = cache.get(makeCacheKey(raw, kind, altLang));
  if (tr2 && tr2 !== raw && tr2 !== tr1) parts.push(tr2);
  return parts.join(' ');
}

function setCachedTranslation(key, value) {
  if (!value || isBadTranslation(value)) return;
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_CLIENT_CACHE) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
  schedulePersistentCacheFlush();
}

export function clearClientTranslationCache() {
  cache.clear();
  failedAt.clear();
  persistDirty = false;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    getBrowserStorage()?.removeItem(PERSIST_CACHE_KEY);
  } catch { /* ignore */ }
  notify();
}

function isShortItem(kind, text) {
  return (kind === 'workspace' || kind === 'title' || kind === 'plain') && text.length <= 600;
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    drainQueues();
  }, BATCH_DEBOUNCE_MS);
}

function takeNextBatch() {
  // Prioritize short UI labels (workspace names, thread titles, previews) so they never wait behind long replies
  if (shortQueue.length > 0) {
    const targetLang = shortQueue[0].targetLang;
    const batch = [];
    let chars = 0;
    for (let i = 0; i < shortQueue.length && batch.length < MAX_SHORT_BATCH_SIZE; ) {
      const candidate = shortQueue[i];
      if (candidate.targetLang !== targetLang) {
        i++;
        continue;
      }
      if (batch.length > 0 && chars + candidate.text.length > MAX_SHORT_BATCH_CHARS) break;
      shortQueue.splice(i, 1);
      batch.push(candidate);
      chars += candidate.text.length;
    }
    if (batch.length > 0) return { targetLang, batch };
  }
  // Long items (replies / reasoning) go 1 per request so they translate concurrently and never block each other
  if (longQueue.length > 0) {
    const entry = longQueue.shift();
    return { targetLang: entry.targetLang, batch: [entry] };
  }
  return null;
}

function drainQueues() {
  if (!apiCaller) return;
  while (inFlightBatches < MAX_INFLIGHT_BATCHES) {
    const next = takeNextBatch();
    if (!next) break;
    inFlightBatches++;
    void sendBatch(next.targetLang, next.batch).finally(() => {
      inFlightBatches = Math.max(0, inFlightBatches - 1);
      if (shortQueue.length > 0 || longQueue.length > 0) {
        drainQueues();
      }
    });
  }
}

async function sendBatch(targetLang, batch) {
  try {
    const payload = {
      targetLang,
      items: batch.map((entry, i) => ({
        id: String(i),
        text: entry.text,
        kind: entry.kind
      }))
    };
    const data = await apiCaller('/api/translate', payload);
    const results = Array.isArray(data?.results) ? data.results : [];
    const byId = new Map(results.map(r => [String(r.id), r]));
    const now = Date.now();
    for (let i = 0; i < batch.length; i++) {
      const entry = batch[i];
      const res = byId.get(String(i));
      pendingByKey.delete(entry.cacheKey);
      if (res?.failed) {
        failedAt.set(entry.cacheKey, now);
        entry.resolve({ translated: entry.text, skipped: false, cached: false, failed: true });
        continue;
      }
      const translated = typeof res?.translated === 'string' && res.translated && !isBadTranslation(res.translated)
        ? res.translated
        : entry.text;
      if (!res?.skipped) {
        setCachedTranslation(entry.cacheKey, translated);
      }
      failedAt.delete(entry.cacheKey);
      entry.resolve({ translated, skipped: Boolean(res?.skipped), cached: Boolean(res?.cached), failed: false });
    }
  } catch (error) {
    const now = Date.now();
    for (const entry of batch) {
      failedAt.set(entry.cacheKey, now);
      pendingByKey.delete(entry.cacheKey);
      entry.reject(error);
    }
  }
}

export function requestTranslation(text, kind = 'plain', { targetLang = getTargetLang(), force = false } = {}) {
  const raw = String(text ?? '');
  if (!raw.trim() || !apiCaller) {
    return Promise.resolve({ translated: raw, skipped: true, cached: false, failed: false });
  }
  if (!needsTranslationClient(raw, targetLang)) {
    return Promise.resolve({ translated: raw, skipped: true, cached: false, failed: false });
  }
  const cacheKey = makeCacheKey(raw, kind, targetLang);
  if (!force) {
    const cached = getCachedTranslation(raw, kind, targetLang);
    if (cached !== null) {
      return Promise.resolve({ translated: cached, skipped: false, cached: true, failed: false });
    }
    const lastFail = failedAt.get(cacheKey);
    if (lastFail && Date.now() - lastFail < FAIL_COOLDOWN_MS) {
      return Promise.resolve({ translated: raw, skipped: false, cached: false, failed: true });
    }
  }
  if (pendingByKey.has(cacheKey)) {
    return pendingByKey.get(cacheKey);
  }
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  pendingByKey.set(cacheKey, promise);
  const entry = { text: raw, kind, targetLang, cacheKey, resolve, reject };
  if (isShortItem(kind, raw)) shortQueue.push(entry);
  else longQueue.push(entry);
  scheduleFlush();
  return promise;
}

/**
 * Bind an inline text element (workspace name, thread title, preview, breadcrumb)
 * to automatic translation when the corresponding scope is enabled.
 */
export function bindInlineTranslation(el, originalText, scope, kind = 'title') {
  if (!el) return;
  const raw = String(originalText ?? '');
  const targetLang = getTargetLang();
  el.dataset.trOrig = raw;
  el.dataset.trScope = scope;
  el.dataset.trKind = kind;
  el.dataset.trLang = targetLang;

  const applyValue = (translated, sync = false) => {
    // Only guard detached nodes on async callbacks; sync calls often happen before element is appended to DOM
    if (!sync && !el.isConnected && !el.parentNode) return;
    if (el.dataset.trOrig !== raw || el.dataset.trLang !== targetLang) return;
    if (!translated || translated === raw) {
      el.textContent = raw;
      delete el.dataset.trApplied;
      return;
    }
    const rendered = state.display === 'bilingual' ? `${translated} (${raw})` : translated;
    if (el.textContent !== rendered) el.textContent = rendered;
    el.dataset.trApplied = 'true';
    if (!el.title || el.title === raw || el.title.endsWith('\n' + raw)) {
      el.title = `${translated}\n${raw}`;
    }
  };

  if (!isScopeEnabled(scope) || !needsTranslationClient(raw, targetLang)) {
    el.textContent = raw;
    delete el.dataset.trApplied;
    if (el.title && el.title.includes('\n' + raw)) el.title = raw;
    return;
  }

  const cached = getCachedTranslation(raw, kind, targetLang);
  if (cached !== null) {
    applyValue(cached, true);
    return;
  }

  el.textContent = raw;
  delete el.dataset.trApplied;

  const runRequest = (retryAttempt = 0) => {
    requestTranslation(raw, kind, { targetLang })
      .then(res => {
        if (!res) return;
        if (res.failed) {
          if (retryAttempt < 1 && el.isConnected && el.dataset.trOrig === raw && el.dataset.trLang === targetLang) {
            setTimeout(() => {
              if (el.isConnected && el.dataset.trOrig === raw && el.dataset.trLang === targetLang && isScopeEnabled(scope)) {
                runRequest(retryAttempt + 1);
              }
            }, FAIL_COOLDOWN_MS + 300);
          }
          return;
        }
        if (!res.skipped) applyValue(res.translated, false);
      })
      .catch(() => {
        if (retryAttempt < 1 && el.isConnected && el.dataset.trOrig === raw && el.dataset.trLang === targetLang) {
          setTimeout(() => {
            if (el.isConnected && el.dataset.trOrig === raw && el.dataset.trLang === targetLang && isScopeEnabled(scope)) {
              runRequest(retryAttempt + 1);
            }
          }, FAIL_COOLDOWN_MS + 300);
        }
      });
  };
  runRequest(0);
}
