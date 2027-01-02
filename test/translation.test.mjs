import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { searchThreadTranscripts } from '../lib/thread-search.mjs';
import {
  loadTranslationConfig,
  publicTranslationConfig,
  validateTranslationConfig,
  writeTranslationConfig
} from '../lib/translation-config.mjs';
import {
  createTranslatorService,
  detectNeedsTranslation,
  protectMarkdownForTranslation,
  restoreProtectedSegments
} from '../lib/translator.mjs';
import { setLocale, t } from '../public/i18n.js';
import {
  bindInlineTranslation,
  chineseReplyForSpeech,
  clearClientTranslationCache,
  getSearchableText,
  initTranslator,
  reloadTranslatorPrefs,
  requestTranslation,
  subscribeTranslation,
  updateTranslationSettings
} from '../public/translator.js';

test('translation-config validates, masks secrets, persists atomically, and detects polish key reuse', () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-tr-cfg-'));
  try {
    const file = join(dir, 'translation.json');
    const initial = loadTranslationConfig(file);
    assert.equal(initial.engine, 'auto');

    const saved = writeTranslationConfig(file, validateTranslationConfig({
      engine: 'llm',
      llmBaseUrl: 'https://api.deepseek.com/v1',
      llmApiKey: 'sk-secret-1234567890',
      llmModel: 'deepseek-chat'
    }, initial));
    const reloaded = loadTranslationConfig(file);
    assert.equal(reloaded.engine, 'llm');
    assert.equal(reloaded.llmApiKey, 'sk-secret-1234567890');

    const pub = publicTranslationConfig(reloaded, { cacheSize: 12 });
    assert.equal(pub.hasLlmApiKey, true);
    assert.equal(pub.llmApiKeyMask, 'sk-s••••7890');
    assert.equal(pub.cacheSize, 12);

    const cleared = validateTranslationConfig({ clearLlmApiKey: true }, reloaded);
    assert.equal(cleared.llmApiKey, '');
    const pubReuse = publicTranslationConfig(cleared, {
      speechConfig: { polishBaseUrl: 'https://api.deepseek.com/v1', polishApiKey: 'sk-reused' }
    });
    assert.equal(pubReuse.canReusePolishKey, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('detectNeedsTranslation skips matching target languages and code-only strings', () => {
  assert.equal(detectNeedsTranslation('Refactor sidebar layout', 'zh-CN'), true);
  assert.equal(detectNeedsTranslation('优化左侧边栏的排版布局', 'zh-CN'), false);
  assert.equal(detectNeedsTranslation('优化左侧边栏的排版布局', 'en'), true);
  assert.equal(detectNeedsTranslation('Refactor sidebar layout', 'en'), false);
  assert.equal(detectNeedsTranslation('```js\nconst a = 1;\n```', 'zh-CN'), false);
  assert.equal(detectNeedsTranslation('https://morai.huivos.com/api/v1', 'zh-CN'), false);
});

test('protectMarkdownForTranslation preserves fenced code, inline code, links, proxied asset URLs, and math verbatim', () => {
  const source = [
    'Here is `npm run test` and [docs](https://example.com/a) and ![chart](/api/chatgpt/assets/0123456789abcdef0123) with $x^2$:',
    '```ts',
    'const msg = "Hello World";',
    '```',
    'Done!'
  ].join('\n');
  const { protectedText, tokens } = protectMarkdownForTranslation(source, 'reply');
  assert.equal(protectedText.includes('const msg = "Hello World";'), false);
  assert.equal(protectedText.includes('npm run test'), false);
  assert.equal(protectedText.includes('https://example.com/a'), false);
  assert.equal(protectedText.includes('/api/chatgpt/assets/0123456789abcdef0123'), false);
  assert.ok(tokens.length >= 4);

  const simulatedTranslation = protectedText
    .replace('Here is', '这里是')
    .replace('and [docs]', '以及 [文档]')
    .replace('![chart]', '![图表]')
    .replace('Done!', '完成！');
  const restored = restoreProtectedSegments(simulatedTranslation, tokens);
  assert.ok(restored.includes('`npm run test`'));
  assert.ok(restored.includes('[文档](https://example.com/a)'));
  assert.ok(restored.includes('![图表](/api/chatgpt/assets/0123456789abcdef0123)'));
  assert.ok(restored.includes('const msg = "Hello World";'));
  assert.ok(restored.includes('完成！'));
});

test('createTranslatorService batches via Microsoft, falls back to Google, supports LLM, and caches to disk', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-tr-svc-'));
  try {
    const cachePath = join(dir, 'translation-cache.json');
    let calls = 0;
    const mockFetch = async (url, init) => {
      calls++;
      if (String(url).includes('edge.microsoft.com/translate/auth')) {
        return new Response('mock-jwt-token', { status: 200 });
      }
      if (String(url).includes('api-edge.cognitive.microsofttranslator.com')) {
        const body = JSON.parse(init.body);
        return new Response(JSON.stringify(
          body.map(item => ({ translations: [{ text: `ZH:${item.Text}` }] }))
        ), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (String(url).includes('translate.googleapis.com')) {
        const parsed = new URL(url);
        const q = parsed.searchParams.get('q') || '';
        return new Response(JSON.stringify([[[`GG:${q}`, q]]]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      throw new Error('unexpected url: ' + url);
    };

    const service = createTranslatorService({
      cachePath,
      getConfig: () => ({ engine: 'microsoft', llmBaseUrl: '', llmApiKey: '', llmModel: '' }),
      fetchImpl: mockFetch
    });

    const first = await service.translateBatch([
      { id: 'w1', text: 'Frontend Project', kind: 'workspace' },
      { id: 't1', text: 'Fix login bug', kind: 'title' },
      { id: 't2', text: '已经是中文标题', kind: 'title' }
    ], 'zh-CN');

    assert.equal(first.engine, 'microsoft');
    assert.equal(first.results[0].translated, 'ZH:Frontend Project');
    assert.equal(first.results[1].translated, 'ZH:Fix login bug');
    assert.equal(first.results[2].skipped, true);
    assert.equal(service.getCacheSize(), 2);

    const callsAfterFirst = calls;
    const second = await service.translateBatch([
      { id: 'w1', text: 'Frontend Project', kind: 'workspace' }
    ], 'zh-CN');
    assert.equal(second.results[0].cached, true);
    assert.equal(second.results[0].translated, 'ZH:Frontend Project');
    assert.equal(calls, callsAfterFirst);

    // Flush to disk and verify reload from disk cache
    service.flushCacheNow();
    const service2 = createTranslatorService({
      cachePath,
      getConfig: () => ({ engine: 'microsoft', llmBaseUrl: '', llmApiKey: '', llmModel: '' }),
      fetchImpl: () => { throw new Error('should not fetch on disk cache hit'); }
    });
    const fromDisk = await service2.translateBatch([
      { id: 'w1', text: 'Frontend Project', kind: 'workspace' }
    ], 'zh-CN');
    assert.equal(fromDisk.results[0].cached, true);
    assert.equal(fromDisk.results[0].translated, 'ZH:Frontend Project');

    // Verify fallback from MyMemory & Microsoft to Google on error
    const fallbackService = createTranslatorService({
      getConfig: () => ({ engine: 'auto', llmBaseUrl: '', llmApiKey: '', llmModel: '' }),
      fetchImpl: async (url, init) => {
        if (String(url).includes('microsoft') || String(url).includes('mymemory')) return new Response('down', { status: 503 });
        return mockFetch(url, init);
      }
    });
    const fb = await fallbackService.translateBatch([
      { id: 'r1', text: 'Thinking about architecture', kind: 'reasoning' }
    ], 'zh-CN');
    assert.equal(fb.engine, 'google');
    assert.equal(fb.results[0].translated, 'GG:Thinking about architecture');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('i18n translates static keys and dynamic patterns between zh-CN and en', () => {
  setLocale('en', { persist: false, notify: false });
  assert.equal(t('新建会话'), 'New Chat');
  assert.equal(t('执行过程 · 3 项工具调用'), 'Execution · 3 tool calls');
  assert.equal(t('变更文件 · 5 个'), 'Changed files · 5');
  setLocale('zh-CN', { persist: false, notify: false });
  assert.equal(t('新建会话'), '新建会话');
  assert.equal(t('执行过程 · 3 项工具调用'), '执行过程 · 3 项工具调用');
});

test('auto engine reuses same-origin speech polish LLM key automatically', async () => {
  let llmCalls = 0;
  const svc = createTranslatorService({
    getConfig: () => ({
      engine: 'auto',
      llmBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      llmApiKey: '',
      llmModel: 'glm-4-flash'
    }),
    getSpeechConfig: () => ({
      polishBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      polishApiKey: 'sk-reused-polish-key'
    }),
    fetchImpl: async (url, init) => {
      if (String(url).includes('open.bigmodel.cn')) {
        llmCalls++;
        assert.equal(init.headers.Authorization, 'Bearer sk-reused-polish-key');
        const body = JSON.parse(init.body);
        const items = JSON.parse(body.messages[1].content);
        return new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify(items.map(s => `LLM:${s}`)) } }]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error('should not fall back when reused LLM succeeds: ' + url);
    }
  });
  const res = await svc.translateBatch([
    { id: '1', text: 'Fix sidebar refresh', kind: 'title' },
    { id: '2', text: 'Improve translation speed', kind: 'title' }
  ], 'zh-CN');
  assert.equal(res.engine, 'llm');
  assert.equal(llmCalls, 1);
  assert.deepEqual(res.results.map(r => r.translated), ['LLM:Fix sidebar refresh', 'LLM:Improve translation speed']);
});

test('MyMemory packs short titles into fewer requests, rejects warning strings, and preserves cached results on partial failure', async () => {
  let myMemoryCalls = 0;
  let failLong = false;
  const svc = createTranslatorService({
    getConfig: () => ({ engine: 'mymemory', llmBaseUrl: '', llmApiKey: '', llmModel: '' }),
    fetchImpl: async url => {
      const parsed = new URL(url);
      const q = parsed.searchParams.get('q') || '';
      myMemoryCalls++;
      if (q.includes('FAIL_ME') && failLong) {
        return new Response(JSON.stringify({
          responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY.' }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      const lines = q.split('\n').map(l => `MM:${l}`).join('\n');
      return new Response(JSON.stringify({ responseData: { translatedText: lines } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  });

  // 4 short titles should be packed into 1 MyMemory HTTP request
  const packed = await svc.translateBatch([
    { id: 'a', text: 'Alpha title', kind: 'title' },
    { id: 'b', text: 'Beta title', kind: 'title' },
    { id: 'c', text: 'Gamma title', kind: 'title' },
    { id: 'd', text: 'Delta title', kind: 'title' }
  ], 'zh-CN');
  assert.equal(myMemoryCalls, 1);
  assert.deepEqual(packed.results.map(r => r.translated), [
    'MM:Alpha title',
    'MM:Beta title',
    'MM:Gamma title',
    'MM:Delta title'
  ]);

  // Partial failure: cached 'Alpha title' must still be returned while failing reply is marked failed and NOT cached
  failLong = true;
  const partial = await svc.translateBatch([
    { id: 'cached', text: 'Alpha title', kind: 'title' },
    { id: 'bad', text: 'This long reply should FAIL_ME cleanly', kind: 'reply' }
  ], 'zh-CN');
  assert.equal(partial.results[0].cached, true);
  assert.equal(partial.results[0].translated, 'MM:Alpha title');
  assert.equal(partial.results[1].failed, true);
  assert.equal(partial.results[1].translated, 'This long reply should FAIL_ME cleanly');
  assert.equal(svc.getCacheSize(), 4);
});

test('client bindInlineTranslation applies cached translations immediately even before DOM append and reloadTranslatorPrefs avoids spurious notifies', async () => {
  const store = new Map([
    ['translate-enabled', 'true'],
    ['translate-target', 'zh-CN'],
    ['translate-display', 'replace'],
    ['translate-scope-titles', 'true']
  ]);
  initTranslator({
    api: async (_path, payload) => ({
      ok: true,
      engine: 'mock',
      results: payload.items.map(it => ({
        id: it.id,
        translated: `ZH:${it.text}`,
        skipped: false,
        cached: false
      }))
    }),
    readPreference: (k, fallback) => (store.has(k) ? store.get(k) : fallback),
    savePreference: (k, v) => store.set(k, String(v))
  });
  clearClientTranslationCache();
  updateTranslationSettings({ enabled: true, target: 'zh-CN', display: 'replace' });

  // Prime client cache via requestTranslation
  const first = await requestTranslation('Refactor sidebar refresh', 'title', { targetLang: 'zh-CN' });
  assert.equal(first.translated, 'ZH:Refactor sidebar refresh');

  // Simulate freshly created DOM node not yet appended (isConnected=false, parentNode=null)
  const detachedEl = {
    isConnected: false,
    parentNode: null,
    dataset: {},
    textContent: 'Refactor sidebar refresh',
    title: 'Refactor sidebar refresh'
  };
  bindInlineTranslation(detachedEl, 'Refactor sidebar refresh', 'titles', 'title');
  assert.equal(detachedEl.textContent, 'ZH:Refactor sidebar refresh');

  // reloadTranslatorPrefs should NOT fire listeners when preferences have not changed
  let notified = 0;
  const unsub = subscribeTranslation(() => { notified++; });
  try {
    reloadTranslatorPrefs();
    assert.equal(notified, 0);
    store.set('translate-display', 'bilingual');
    reloadTranslatorPrefs();
    assert.equal(notified, 1);

    // getSearchableText combines original and cached translated text for local search
    const searchable = getSearchableText('Refactor sidebar refresh', 'title');
    assert.ok(searchable.includes('Refactor sidebar refresh'));
    assert.ok(searchable.includes('ZH:Refactor sidebar refresh'));
  } finally {
    unsub();
    clearClientTranslationCache();
  }
});

test('朗读只复用同一条回复的中文译文，手动翻译可等待，翻译关闭或失败时不额外请求', async t => {
  const source = 'Read the latest reply.';
  const calls = [];
  initTranslator({
    readPreference: (key, fallback) => key === 'translate-target' ? 'zh-CN' : fallback,
    savePreference() {},
    async api(path, { items }) {
      calls.push(items[0].text);
      if (items[0].text !== source) throw new Error('offline');
      return { results: [{ id: '0', translated: '请朗读最新回复。' }] };
    }
  });
  t.after(clearClientTranslationCache);
  assert.equal(await chineseReplyForSpeech(source), null);
  assert.deepEqual(calls, []);
  const manual = requestTranslation(source, 'reply', { force: true });
  assert.equal(await chineseReplyForSpeech(source), '请朗读最新回复。');
  await manual;
  assert.equal(await chineseReplyForSpeech(source), '请朗读最新回复。');
  assert.equal(await chineseReplyForSpeech(source + ' More.'), null);
  updateTranslationSettings({ enabled: true, target: 'en' });
  assert.equal(await chineseReplyForSpeech(source), null);
  updateTranslationSettings({ target: 'zh-CN', scopes: { replies: false } });
  assert.equal(await chineseReplyForSpeech('No automatic translation.'), null);
  updateTranslationSettings({ scopes: { replies: true } });
  assert.equal(await chineseReplyForSpeech('Already failed.'), null);
  assert.equal(await chineseReplyForSpeech('Already failed.'), null);
  assert.deepEqual(calls, [source, 'Already failed.']);
});

test('searchThreadTranscripts and translatorService support cached translated titles and cross-language transcript search', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-tr-search-'));
  try {
    const jsonlPath = join(dir, 'session.jsonl');
    writeFileSync(jsonlPath, JSON.stringify({
      type: 'message',
      text: 'We fixed the translation cache invalidation bug in sidebar.'
    }) + '\n', 'utf8');

    const svc = createTranslatorService({
      getConfig: () => ({ engine: 'mymemory', llmBaseUrl: '', llmApiKey: '', llmModel: '' }),
      fetchImpl: async url => {
        const parsed = new URL(url);
        const q = parsed.searchParams.get('q') || '';
        const pair = parsed.searchParams.get('langpair') || '';
        let translated = q;
        if (pair === 'en|zh-CN' && q === 'Refactor auth flow') translated = '重构登录认证流程';
        else if (pair === 'zh-CN|en' && q === '翻译缓存') translated = 'the translation cache';
        return new Response(JSON.stringify({ responseData: { translatedText: translated } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });

    // Populate server cache for an English title
    await svc.translateBatch([{ id: '1', text: 'Refactor auth flow', kind: 'title' }], 'zh-CN');
    assert.equal(svc.lookupCachedTranslation('Refactor auth flow', 'title', 'zh-CN'), '重构登录认证流程');

    // Expand Chinese search query to English (including article-stripped form)
    const extras = await svc.expandSearchQueries('翻译缓存');
    assert.ok(extras.includes('the translation cache'));
    assert.ok(extras.includes('translation cache'));

    const threads = [
      { id: 't1', title: 'Refactor auth flow', preview: '', workspace: 'App' },
      { id: 't2', title: 'Performance audit', preview: '', workspace: 'Core' }
    ];

    // 1. Search by Chinese translated title hits t1 via cached translation
    const byTrTitle = searchThreadTranscripts(threads, {
      query: '登录认证',
      lookupTranslation: (text, kind) => svc.lookupCachedTranslation(text, kind, 'zh-CN')
    });
    assert.equal(byTrTitle.length, 1);
    assert.equal(byTrTitle[0].id, 't1');
    assert.equal(byTrTitle[0].matchedIn, 'title');
    assert.equal(byTrTitle[0].matchedByTranslation, true);

    // 2. Search by Chinese query hits English JSONL transcript via extraQueries
    const byContent = searchThreadTranscripts(threads, {
      query: '翻译缓存',
      extraQueries: extras,
      getFilePath: row => (row.id === 't2' ? jsonlPath : '')
    });
    assert.equal(byContent.length, 1);
    assert.equal(byContent[0].id, 't2');
    assert.equal(byContent[0].matchedIn, 'content');
    assert.equal(byContent[0].matchedByTranslation, true);
    assert.ok(byContent[0].snippet.includes('translation cache'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
