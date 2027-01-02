import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { normalizeSpeechBaseUrl } from './speech-config.mjs';
import { translationLlmEndpointUrl } from './translation-config.mjs';

const MAX_CACHE_ENTRIES = 4000;
const MAX_BATCH_ITEMS = 40;
const MAX_BATCH_CHARS = 40_000;
const MAX_CHUNK_CHARS = 2600;
const EDGE_TOKEN_TTL_MS = 7 * 60 * 1000;
const ENGINE_COOLDOWN_MS = 3 * 60 * 1000;
const CACHE_FLUSH_DEBOUNCE_MS = 600;
const MYMEMORY_MAX_PACK_CHARS = 400;
const MYMEMORY_MAX_PACK_ITEMS = 6;
const MYMEMORY_CONCURRENCY = 4;
const GOOGLE_CONCURRENCY = 4;
const LONG_JOB_CONCURRENCY = 4;

async function mapWithConcurrency(items, limit, worker) {
  if (!items.length) return [];
  const results = new Array(items.length);
  const concurrency = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  async function runWorker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  return results;
}

function isSuspiciousTranslationOutput(translated) {
  const s = String(translated || '');
  return /MYMEMORY WARNING:/i.test(s)
    || /PLEASE SELECT TWO DISTINCT LANGUAGES/i.test(s)
    || /QUERY LENGTH LIMIT EXCEEDED/i.test(s);
}

export function normalizeTargetLang(raw) {
  const value = String(raw || '').trim().toLowerCase();
  if (value === 'en' || value.startsWith('en-')) return 'en';
  return 'zh-CN';
}

export function detectNeedsTranslation(text, targetLang) {
  const raw = String(text ?? '');
  if (!raw.trim()) return false;
  // Strip fenced code blocks, inline code, URLs, paths, and math before checking language
  const stripped = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[A-Za-z]:\\[^\s]+/g, ' ')
    .replace(/\/[\w./-]+/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\$[^$\n]+\$/g, ' ')
    .replace(/[\d\s\p{P}\p{S}]+/gu, '');
  if (!stripped) return false;

  const cjkCount = (stripped.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g) || []).length;
  const latinCount = (stripped.match(/[A-Za-z]/g) || []).length;
  const total = cjkCount + latinCount;
  if (total === 0) return false;

  const target = normalizeTargetLang(targetLang);
  if (target === 'zh-CN') {
    // If already has significant Chinese and very little non-Chinese prose, skip.
    // Note: mixed technical text with 3+ English words in a short sentence or predominantly English still gets translated.
    if (cjkCount > 0 && latinCount === 0) return false;
    if (cjkCount >= 4 && cjkCount / total >= 0.35 && latinCount < 45) return false;
    if (cjkCount >= 12 && cjkCount / total >= 0.48) return false;
    return latinCount >= 2;
  }
  // target === 'en'
  if (cjkCount === 0) return false;
  return cjkCount >= 1;
}

export function protectMarkdownForTranslation(text, kind = 'plain') {
  const source = String(text ?? '');
  if (kind !== 'reply' && kind !== 'reasoning') {
    return { protectedText: source, tokens: [] };
  }
  const tokens = [];
  const stash = match => {
    const idx = tokens.length;
    tokens.push(match);
    return `[[MORAIKEEP${idx}]]`;
  };
  let result = source;
  // 1. Fenced code blocks
  result = result.replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2(?=\n|$)/g, (m, lead) => lead + stash(m.slice(lead.length)));
  // 2. Display math $$...$$ and \[...\]
  result = result.replace(/\$\$[\s\S]*?\$\$/g, stash);
  result = result.replace(/\\\[[\s\S]*?\\\]/g, stash);
  // 3. Inline code spans
  result = result.replace(/`[^`\n]+`/g, stash);
  // 4. Inline math \(...\)
  result = result.replace(/\\\([^)\n]+\\\)/g, stash);
  // 5. Markdown link & image URLs: keep link/alt text translatable, protect destination URL (including proxied /api/ assets)
  result = result.replace(/\]\(((?:(?:https?|file):\/\/|\/api\/)[^)\s]+(?:\s+"[^"]*")?)\)/gi, (_, dest) => `](${stash(dest)})`);
  // 6. Bare URLs
  result = result.replace(/(?<![(\["'])(?:https?|file):\/\/[^\s<>()]+/gi, stash);
  return { protectedText: result, tokens };
}

export function restoreProtectedSegments(text, tokens) {
  if (!tokens?.length) return String(text ?? '');
  return String(text ?? '').replace(/\[\[\s*MORAI\s*_?\s*KEEP\s*_?\s*(\d+)\s*\]\]/gi, (full, num) => {
    const idx = Number(num);
    return Number.isInteger(idx) && idx >= 0 && idx < tokens.length ? tokens[idx] : full;
  });
}

function splitLongText(text, maxChars = MAX_CHUNK_CHARS) {
  if (text.length <= maxChars) return [text];
  const paragraphs = text.split(/(\n{2,})/);
  const chunks = [];
  let current = '';
  for (const part of paragraphs) {
    if (current && current.length + part.length > maxChars) {
      chunks.push(current);
      current = '';
    }
    if (part.length > maxChars) {
      // Split overly long paragraph by single lines or slices
      const lines = part.split(/(\n)/);
      for (const line of lines) {
        if (current && current.length + line.length > maxChars) {
          chunks.push(current);
          current = '';
        }
        if (line.length > maxChars) {
          for (let i = 0; i < line.length; i += maxChars) {
            if (current) {
              chunks.push(current);
              current = '';
            }
            chunks.push(line.slice(i, i + maxChars));
          }
        } else {
          current += line;
        }
      }
    } else {
      current += part;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function safeOrigin(raw) {
  try { return new URL(normalizeSpeechBaseUrl(raw)).origin; }
  catch { return ''; }
}

function resolveLlmKey(config, speechConfig) {
  const explicit = typeof config?.llmApiKey === 'string' ? config.llmApiKey.trim() : '';
  if (explicit) return explicit;
  const polishKey = typeof speechConfig?.polishApiKey === 'string' ? speechConfig.polishApiKey.trim() : '';
  if (polishKey && safeOrigin(speechConfig?.polishBaseUrl) === safeOrigin(config?.llmBaseUrl)) {
    return polishKey;
  }
  const speechKey = typeof speechConfig?.apiKey === 'string' ? speechConfig.apiKey.trim() : '';
  if (speechKey && safeOrigin(speechConfig?.baseUrl) === safeOrigin(config?.llmBaseUrl)) {
    return speechKey;
  }
  return '';
}

function isLlmConfigured(config, speechConfig) {
  if (!config?.llmBaseUrl || !config?.llmModel) return false;
  try {
    const parsed = new URL(translationLlmEndpointUrl(config.llmBaseUrl));
    return Boolean(resolveLlmKey(config, speechConfig) || isLoopbackHost(parsed.hostname));
  } catch {
    return false;
  }
}

export function createTranslatorService({
  cachePath,
  getConfig,
  getSpeechConfig = () => null,
  getRemote = () => null,
  fetchImpl = fetch
} = {}) {
  const cache = new Map();
  const inFlight = new Map();
  const engineCooldownUntil = new Map();
  let edgeToken = '';
  let edgeTokenExpiresAt = 0;
  let flushTimer = null;

  function loadCache() {
    if (!cachePath) return;
    try {
      const raw = JSON.parse(readFileSync(cachePath, 'utf8'));
      const entries = Array.isArray(raw?.entries) ? raw.entries : [];
      for (const pair of entries.slice(-MAX_CACHE_ENTRIES)) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string' && !isSuspiciousTranslationOutput(pair[1])) {
          cache.set(pair[0], pair[1]);
        }
      }
    } catch { /* fresh cache */ }
  }

  function flushCacheNow() {
    if (!cachePath) return;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    try {
      mkdirSync(dirname(cachePath), { recursive: true });
      const entries = [...cache.entries()].slice(-MAX_CACHE_ENTRIES);
      const tempPath = `${cachePath}.${randomUUID()}.tmp`;
      writeFileSync(tempPath, JSON.stringify({ version: 1, entries }) + '\n', { encoding: 'utf8', mode: 0o600 });
      renameSync(tempPath, cachePath);
    } catch { /* ignore cache write failure */ }
  }

  function scheduleFlush() {
    if (!cachePath || flushTimer) return;
    flushTimer = setTimeout(flushCacheNow, CACHE_FLUSH_DEBOUNCE_MS);
    flushTimer.unref?.();
  }

  function cacheGet(key) {
    if (!cache.has(key)) return null;
    const val = cache.get(key);
    cache.delete(key);
    cache.set(key, val);
    return val;
  }

  function cacheSet(key, val) {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, val);
    while (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
    scheduleFlush();
  }

  function clearCache() {
    cache.clear();
    if (cachePath) {
      try { rmSync(cachePath, { force: true }); } catch {}
    }
  }

  loadCache();

  async function fetchWithTimeout(url, options, timeoutMs = 15_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('翻译请求超时')), timeoutMs);
    try {
      return await fetchImpl(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function getEdgeAuthToken() {
    if (edgeToken && Date.now() < edgeTokenExpiresAt) return edgeToken;
    const resp = await fetchWithTimeout('https://edge.microsoft.com/translate/auth', {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/126.0.0.0'
      }
    }, 10_000);
    if (!resp.ok) throw new Error(`Microsoft Edge 翻译授权失败 (HTTP ${resp.status})`);
    const token = (await resp.text()).trim();
    if (!token) throw new Error('Microsoft Edge 翻译返回空令牌');
    edgeToken = token;
    edgeTokenExpiresAt = Date.now() + EDGE_TOKEN_TTL_MS;
    return token;
  }

  async function translateWithMicrosoft(texts, targetLang) {
    const to = targetLang === 'en' ? 'en' : 'zh-Hans';
    const token = await getEdgeAuthToken();
    const url = `https://api-edge.cognitive.microsofttranslator.com/translate?api-version=3.0&to=${encodeURIComponent(to)}`;
    const body = JSON.stringify(texts.map(Text => ({ Text })));
    let resp = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body
    }, 15_000);
    if (resp.status === 401) {
      edgeToken = '';
      edgeTokenExpiresAt = 0;
      const freshToken = await getEdgeAuthToken();
      resp = await fetchWithTimeout(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${freshToken}`
        },
        body
      }, 15_000);
    }
    if (!resp.ok) {
      const detail = (await resp.text().catch(() => '')).slice(0, 160);
      throw new Error(`微软翻译请求失败 (HTTP ${resp.status})${detail ? `: ${detail}` : ''}`);
    }
    const data = await resp.json();
    if (!Array.isArray(data) || data.length !== texts.length) {
      throw new Error('微软翻译返回格式异常');
    }
    return data.map((entry, idx) => entry?.translations?.[0]?.text ?? texts[idx]);
  }

  async function translateOneWithGoogle(text, targetLang) {
    const tl = targetLang === 'en' ? 'en' : 'zh-CN';
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
    const resp = await fetchWithTimeout(url, { method: 'GET' }, 12_000);
    if (!resp.ok) throw new Error(`Google 翻译请求失败 (HTTP ${resp.status})`);
    const data = await resp.json();
    if (!Array.isArray(data) || !Array.isArray(data[0])) {
      throw new Error('Google 翻译返回格式异常');
    }
    return data[0].map(part => (Array.isArray(part) && typeof part[0] === 'string' ? part[0] : '')).join('');
  }

  async function translateWithGoogle(texts, targetLang) {
    return mapWithConcurrency(texts, GOOGLE_CONCURRENCY, text => translateOneWithGoogle(text, targetLang));
  }

  async function requestMyMemoryPiece(core, pair) {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(core)}&langpair=${encodeURIComponent(pair)}`;
    const resp = await fetchWithTimeout(url, { method: 'GET' }, 12_000);
    if (!resp.ok) throw new Error(`MyMemory 翻译请求失败 (HTTP ${resp.status})`);
    const data = await resp.json();
    if (data?.quotaFinished) throw new Error('MyMemory 免费翻译今日额度已用完，建议切换 AI 大模型引擎。');
    const translated = data?.responseData?.translatedText;
    if (typeof translated !== 'string' || !translated.trim()) {
      throw new Error('MyMemory 翻译返回格式异常');
    }
    if (isSuspiciousTranslationOutput(translated)) {
      throw new Error('MyMemory 免费翻译暂时受限，建议切换 AI 大模型引擎。');
    }
    return translated;
  }

  async function translateOneWithMyMemory(text, targetLang) {
    const pair = targetLang === 'en' ? 'zh-CN|en' : 'en|zh-CN';
    const pieces = splitLongText(text, 420);
    const out = await mapWithConcurrency(pieces, MYMEMORY_CONCURRENCY, async piece => {
      if (!piece.trim()) return piece;
      const lead = piece.match(/^\s*/)?.[0] || '';
      const trail = piece.match(/\s*$/)?.[0] || '';
      const translated = await requestMyMemoryPiece(piece.trim(), pair);
      return lead + translated + trail;
    });
    return out.join('');
  }

  async function translateWithMyMemory(texts, targetLang) {
    if (texts.length === 1) {
      return [await translateOneWithMyMemory(texts[0], targetLang)];
    }
    const pair = targetLang === 'en' ? 'zh-CN|en' : 'en|zh-CN';
    // Pack short single-line strings together (newline-joined) to cut RTTs & save quota;
    // any multiline or long strings run concurrently as standalone items.
    const groups = [];
    let currentPack = null;
    for (let i = 0; i < texts.length; i++) {
      const text = texts[i];
      const trimmed = text.trim();
      const packable = Boolean(trimmed) && !/[\r\n]/.test(trimmed) && trimmed.length <= 160;
      if (!packable) {
        if (currentPack) {
          groups.push(currentPack);
          currentPack = null;
        }
        groups.push({ packed: false, items: [{ index: i, text }] });
        continue;
      }
      const nextLen = currentPack ? currentPack.charLen + 1 + trimmed.length : trimmed.length;
      if (currentPack && (currentPack.items.length >= MYMEMORY_MAX_PACK_ITEMS || nextLen > MYMEMORY_MAX_PACK_CHARS)) {
        groups.push(currentPack);
        currentPack = null;
      }
      if (!currentPack) {
        currentPack = { packed: true, items: [], charLen: 0 };
      }
      currentPack.items.push({ index: i, text, lead: text.match(/^\s*/)?.[0] || '', trail: text.match(/\s*$/)?.[0] || '', core: trimmed });
      currentPack.charLen = currentPack.items.length === 1 ? trimmed.length : currentPack.charLen + 1 + trimmed.length;
    }
    if (currentPack) groups.push(currentPack);

    const out = new Array(texts.length);
    await mapWithConcurrency(groups, MYMEMORY_CONCURRENCY, async group => {
      if (!group.packed || group.items.length === 1) {
        const only = group.items[0];
        out[only.index] = await translateOneWithMyMemory(only.text, targetLang);
        return;
      }
      const joined = group.items.map(it => it.core).join('\n');
      const translatedJoined = await requestMyMemoryPiece(joined, pair);
      const lines = translatedJoined.split(/\r?\n/);
      if (lines.length === group.items.length && lines.every(line => line.trim())) {
        for (let k = 0; k < group.items.length; k++) {
          const it = group.items[k];
          out[it.index] = it.lead + lines[k].trim() + it.trail;
        }
        return;
      }
      // Line count mismatch: safely fall back to concurrent individual requests for this small group
      const singles = await mapWithConcurrency(group.items, MYMEMORY_CONCURRENCY, it => translateOneWithMyMemory(it.text, targetLang));
      for (let k = 0; k < group.items.length; k++) {
        out[group.items[k].index] = singles[k];
      }
    });
    return out;
  }

  async function translateOneWithLlm(text, targetLang, config, url, headers, langLabel) {
    const resp = await fetchWithTimeout(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.llmModel,
        temperature: 0.1,
        max_tokens: Math.min(4096, Math.max(512, text.length * 2)),
        messages: [
          {
            role: 'system',
            content: [
              `You are a precise technical translator. Translate the user's text into ${langLabel}.`,
              'Rules:',
              '1. Preserve all Markdown formatting, headings, lists, tables, and line breaks.',
              '2. Keep placeholders like [[MORAIKEEP0]] completely verbatim without altering brackets or numbers.',
              '3. Keep code identifiers, filenames, API names, and CLI commands intact.',
              '4. Output ONLY the translated text with no explanations or wrappers.'
            ].join('\n')
          },
          { role: 'user', content: text }
        ]
      })
    }, 25_000);
    if (!resp.ok) {
      const detail = (await resp.text().catch(() => '')).slice(0, 160);
      throw new Error(`AI 翻译接口失败 (HTTP ${resp.status})${detail ? `: ${detail}` : ''}`);
    }
    const data = await resp.json();
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === 'string' && content.trim() ? content.trim() : text;
  }

  async function translateWithLlm(texts, targetLang, config, speechConfig) {
    const url = translationLlmEndpointUrl(config.llmBaseUrl);
    const parsed = new URL(url);
    const apiKey = resolveLlmKey(config, speechConfig);
    if (!apiKey && !isLoopbackHost(parsed.hostname)) {
      throw Object.assign(new Error('AI 大模型翻译需要填写 API Key（或配置本机 Ollama）。'), { status: 409 });
    }
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const langLabel = targetLang === 'en' ? 'English' : 'Simplified Chinese (简体中文)';

    if (texts.length === 1) {
      return [await translateOneWithLlm(texts[0], targetLang, config, url, headers, langLabel)];
    }

    // Batch translate short items via indexed JSON array
    const resp = await fetchWithTimeout(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.llmModel,
        temperature: 0.1,
        max_tokens: Math.min(4096, Math.max(512, texts.reduce((n, s) => n + s.length, 0) * 2)),
        messages: [
          {
            role: 'system',
            content: [
              `You are a precise technical translator. Translate each string in the JSON array into ${langLabel}.`,
              'Return ONLY a valid JSON array of translated strings with the exact same length and order.',
              'Preserve placeholders like [[MORAIKEEP0]], technical names, and identifiers verbatim.'
            ].join('\n')
          },
          { role: 'user', content: JSON.stringify(texts) }
        ]
      })
    }, 25_000);
    if (!resp.ok) {
      const detail = (await resp.text().catch(() => '')).slice(0, 160);
      throw new Error(`AI 批量翻译失败 (HTTP ${resp.status})${detail ? `: ${detail}` : ''}`);
    }
    const data = await resp.json();
    let content = String(data?.choices?.[0]?.message?.content ?? '').trim();
    content = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    try {
      const parsedArr = JSON.parse(content);
      if (Array.isArray(parsedArr) && parsedArr.length === texts.length) {
        return parsedArr.map((v, idx) => (typeof v === 'string' && v.trim() ? v : texts[idx]));
      }
    } catch { /* fall through to concurrent single-item fallback */ }
    return mapWithConcurrency(texts, 4, item => translateOneWithLlm(item, targetLang, config, url, headers, langLabel));
  }

  function resolveEngineChain(config, speechConfig, { ignoreCooldown = false } = {}) {
    const mode = config?.engine || 'auto';
    if (mode === 'mymemory') return ['mymemory'];
    if (mode === 'microsoft') return ['microsoft'];
    if (mode === 'google') return ['google'];
    if (mode === 'llm') return ['llm'];
    // auto: prefer configured LLM (including reused same-origin speech polish key); otherwise mymemory -> microsoft -> google
    const base = [];
    if (isLlmConfigured(config, speechConfig)) base.push('llm');
    base.push('mymemory', 'microsoft', 'google');
    if (ignoreCooldown) return base;
    const now = Date.now();
    const healthy = [];
    const cooling = [];
    for (const engine of base) {
      const until = engineCooldownUntil.get(engine) || 0;
      if (until > now) cooling.push(engine);
      else healthy.push(engine);
    }
    return [...healthy, ...cooling];
  }

  async function runChunkBatch(chunks, targetLang, config, speechConfig, { ignoreCooldown = false } = {}) {
    const chain = resolveEngineChain(config, speechConfig, { ignoreCooldown });
    const trackHealth = (config?.engine || 'auto') === 'auto' && !ignoreCooldown;
    let lastError = null;
    for (const engine of chain) {
      try {
        let translated;
        if (engine === 'mymemory') {
          translated = await translateWithMyMemory(chunks, targetLang);
        } else if (engine === 'microsoft') {
          translated = await translateWithMicrosoft(chunks, targetLang);
        } else if (engine === 'google') {
          translated = await translateWithGoogle(chunks, targetLang);
        } else if (engine === 'llm') {
          translated = await translateWithLlm(chunks, targetLang, config, speechConfig);
        } else {
          continue;
        }
        if (trackHealth) engineCooldownUntil.delete(engine);
        return { engine, translated };
      } catch (error) {
        lastError = error;
        if (trackHealth) {
          engineCooldownUntil.set(engine, Date.now() + ENGINE_COOLDOWN_MS);
        }
      }
    }
    throw lastError || new Error('所有翻译引擎均不可用');
  }

  async function translateBatch(items, targetLangInput, { overrideConfig = null } = {}) {
    if (!Array.isArray(items) || items.length === 0) {
      return { engine: 'none', targetLang: normalizeTargetLang(targetLangInput), results: [] };
    }
    if (items.length > MAX_BATCH_ITEMS) {
      throw Object.assign(new Error(`单次最多翻译 ${MAX_BATCH_ITEMS} 条内容。`), { status: 400 });
    }
    const targetLang = normalizeTargetLang(targetLangInput);
    const config = overrideConfig || getConfig();
    const speechConfig = getSpeechConfig();
    const remote = !overrideConfig && getRemote();
    const engineTag = remote ? remote.tag : config?.engine === 'llm' ? `llm:${config.llmModel}` : (config?.engine || 'auto');
    const ignoreCooldown = Boolean(overrideConfig);

    let totalChars = 0;
    const prepared = items.map((item, idx) => {
      const id = String(item?.id ?? idx);
      const text = typeof item?.text === 'string' ? item.text : '';
      const kind = typeof item?.kind === 'string' ? item.kind : 'plain';
      totalChars += text.length;
      const key = `${engineTag}:${targetLang}:${kind}:${createHash('sha256').update(text).digest('hex').slice(0, 24)}`;
      return { id, text, kind, key };
    });
    if (totalChars > MAX_BATCH_CHARS) {
      throw Object.assign(new Error(`单次翻译总字数不能超过 ${MAX_BATCH_CHARS} 字符。`), { status: 400 });
    }
    if (remote) {
      // Keep the project search index on the working computer. Do not fall
      // through to that computer's cloud providers on a transport failure.
      const output = await remote.translate({ items: prepared.map(({ id, text, kind }) => ({ id, text, kind })), targetLang });
      for (const [i, item] of output.results.entries()) {
        if (prepared[i] && !item.failed && !item.skipped && typeof item.translated === 'string') {
          cacheSet(prepared[i].key, item.translated);
        }
      }
      return output;
    }

    const results = new Array(prepared.length);
    const pendingShort = [];
    const pendingLong = [];
    const waitList = [];
    const batchKeyToJob = new Map();
    const duplicateWaiters = [];
    let usedEngine = 'cache';
    let successCount = 0;
    let firstError = null;

    for (let i = 0; i < prepared.length; i++) {
      const entry = prepared[i];
      if (!detectNeedsTranslation(entry.text, targetLang)) {
        results[i] = { id: entry.id, translated: entry.text, skipped: true, cached: false };
        successCount++;
        continue;
      }
      const cached = cacheGet(entry.key);
      if (cached !== null) {
        results[i] = { id: entry.id, translated: cached, skipped: false, cached: true };
        successCount++;
        continue;
      }
      if (inFlight.has(entry.key)) {
        waitList.push({ index: i, entry, promise: inFlight.get(entry.key) });
        continue;
      }
      if (batchKeyToJob.has(entry.key)) {
        duplicateWaiters.push({ index: i, entry, sourceJob: batchKeyToJob.get(entry.key) });
        continue;
      }
      const { protectedText, tokens } = protectMarkdownForTranslation(entry.text, entry.kind);
      const chunks = splitLongText(protectedText);
      const job = { index: i, entry, protectedText, tokens, chunks };
      batchKeyToJob.set(entry.key, job);
      if (chunks.length === 1 && protectedText.length <= 800 && (entry.kind === 'workspace' || entry.kind === 'title' || entry.kind === 'plain')) {
        pendingShort.push(job);
      } else {
        pendingLong.push(job);
      }
    }

    // Run short batch and long jobs concurrently so long replies never block titles or each other
    const tasks = [];

    if (pendingShort.length > 0) {
      let resolveBatch;
      let rejectBatch;
      const batchPromise = new Promise((res, rej) => { resolveBatch = res; rejectBatch = rej; });
      batchPromise.catch(() => {});
      for (const job of pendingShort) {
        const derived = batchPromise.then(map => map.get(job.entry.key));
        derived.catch(() => {});
        inFlight.set(job.entry.key, derived);
      }
      tasks.push((async () => {
        try {
          const { engine, translated } = await runChunkBatch(
            pendingShort.map(j => j.protectedText),
            targetLang,
            config,
            speechConfig,
            { ignoreCooldown }
          );
          usedEngine = engine;
          const map = new Map();
          for (let j = 0; j < pendingShort.length; j++) {
            const job = pendingShort[j];
            const finalText = restoreProtectedSegments(translated[j] ?? job.protectedText, job.tokens);
            if (!isSuspiciousTranslationOutput(finalText)) {
              cacheSet(job.entry.key, finalText);
            }
            map.set(job.entry.key, finalText);
            results[job.index] = { id: job.entry.id, translated: finalText, skipped: false, cached: false };
            successCount++;
          }
          resolveBatch(map);
        } catch (error) {
          firstError ||= error;
          rejectBatch(error);
          for (const job of pendingShort) {
            results[job.index] = {
              id: job.entry.id,
              translated: job.entry.text,
              skipped: false,
              cached: false,
              failed: true,
              error: error?.message || '翻译失败'
            };
          }
        } finally {
          for (const job of pendingShort) inFlight.delete(job.entry.key);
        }
      })());
    }

    if (pendingLong.length > 0) {
      tasks.push(mapWithConcurrency(pendingLong, LONG_JOB_CONCURRENCY, async job => {
        const work = (async () => {
          const chunkGroups = [];
          for (let c = 0; c < job.chunks.length; c += 4) {
            chunkGroups.push(job.chunks.slice(c, c + 4));
          }
          const translatedGroups = await mapWithConcurrency(chunkGroups, 3, async slice => {
            const { engine, translated } = await runChunkBatch(slice, targetLang, config, speechConfig, { ignoreCooldown });
            usedEngine = engine;
            return translated;
          });
          const joined = translatedGroups.flat().join('');
          const finalText = restoreProtectedSegments(joined, job.tokens);
          if (!isSuspiciousTranslationOutput(finalText)) {
            cacheSet(job.entry.key, finalText);
          }
          return finalText;
        })();
        work.catch(() => {});
        inFlight.set(job.entry.key, work);
        try {
          const finalText = await work;
          results[job.index] = { id: job.entry.id, translated: finalText, skipped: false, cached: false };
          successCount++;
        } catch (error) {
          firstError ||= error;
          results[job.index] = {
            id: job.entry.id,
            translated: job.entry.text,
            skipped: false,
            cached: false,
            failed: true,
            error: error?.message || '翻译失败'
          };
        } finally {
          inFlight.delete(job.entry.key);
        }
      }));
    }

    if (tasks.length > 0) {
      await Promise.all(tasks);
    }

    // Resolve any deduplicated in-flight items from concurrent requests
    for (const waiter of waitList) {
      try {
        const finalText = await waiter.promise;
        results[waiter.index] = { id: waiter.entry.id, translated: finalText, skipped: false, cached: true };
        successCount++;
      } catch (error) {
        firstError ||= error;
        results[waiter.index] = {
          id: waiter.entry.id,
          translated: waiter.entry.text,
          skipped: false,
          cached: false,
          failed: true,
          error: error?.message || '翻译失败'
        };
      }
    }

    // Mirror intra-batch duplicates
    for (const dup of duplicateWaiters) {
      const src = results[dup.sourceJob.index];
      if (src && !src.failed) {
        results[dup.index] = { id: dup.entry.id, translated: src.translated, skipped: Boolean(src.skipped), cached: true };
        successCount++;
      } else {
        results[dup.index] = {
          id: dup.entry.id,
          translated: dup.entry.text,
          skipped: false,
          cached: false,
          failed: true,
          error: src?.error || firstError?.message || '翻译失败'
        };
      }
    }

    // If every single item in this batch failed and nothing succeeded/cached, surface the error
    if (successCount === 0 && firstError) {
      throw firstError;
    }

    return { engine: usedEngine, targetLang, results };
  }

  function lookupCachedTranslation(text, kind = 'plain', targetLangInput = 'zh-CN') {
    const raw = typeof text === 'string' ? text : '';
    if (!raw.trim()) return null;
    const targetLang = normalizeTargetLang(targetLangInput);
    const config = getConfig();
    const remote = getRemote();
    const engineTag = remote ? remote.tag : config?.engine === 'llm' ? `llm:${config.llmModel}` : (config?.engine || 'auto');
    const hash = createHash('sha256').update(raw).digest('hex').slice(0, 24);
    const primary = cache.get(`${engineTag}:${targetLang}:${kind}:${hash}`);
    if (typeof primary === 'string' && primary) return primary;
    if (!remote && engineTag !== 'auto') {
      const fallback = cache.get(`auto:${targetLang}:${kind}:${hash}`);
      if (typeof fallback === 'string' && fallback) return fallback;
    }
    return null;
  }

  async function expandSearchQueries(rawQuery, { timeoutMs = 2500 } = {}) {
    const q = String(rawQuery || '').trim();
    if (!q || q.length < 2 || q.length > 120) return [];
    const hasCjk = /[\u3400-\u9FFF\uF900-\uFAFF]/.test(q);
    const hasLatin = /[A-Za-z]{2,}/.test(q);
    if (!hasCjk && !hasLatin) return [];
    const targetLang = hasCjk ? 'en' : 'zh-CN';
    let timer;
    try {
      const result = await Promise.race([
        translateBatch([{ id: 'q', text: q, kind: 'plain' }], targetLang),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('search query translation timeout')), timeoutMs);
          timer.unref?.();
        })
      ]);
      const first = result?.results?.[0];
      if (!first || first.failed || first.skipped || !first.translated) return [];
      const cleaned = String(first.translated)
        .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '')
        .replace(/[.。!！?？]+$/g, '')
        .trim();
      if (!cleaned || cleaned.toLowerCase() === q.toLowerCase()) return [];
      const extras = [cleaned];
      // For English phrases with leading articles (e.g., "the translation cache"), also match without leading article
      const withoutArticle = cleaned.replace(/^(?:the|a|an)\s+/i, '').trim();
      if (withoutArticle.length >= 2 && withoutArticle.toLowerCase() !== cleaned.toLowerCase()) {
        extras.push(withoutArticle);
      }
      return extras;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    translateBatch,
    lookupCachedTranslation,
    expandSearchQueries,
    clearCache,
    flushCacheNow,
    getCacheSize: () => cache.size
  };
}
