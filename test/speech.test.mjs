import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  loadSpeechConfig,
  maskApiKey,
  normalizeSpeechConfig,
  publicSpeechConfig,
  speechEndpointUrl,
  writeSpeechConfig
} from '../lib/speech-config.mjs';
import { testCloudSpeech, transcribe } from '../lib/speech.mjs';
import { createModelFetch } from '../lib/model-download.mjs';
import { polishEndpointUrl, polishWithLlm, resolvePolishApiKey, testPolishLlm } from '../lib/speech-polish.mjs';
import {
  applyFallbackPunctuation,
  cleanSpokenText,
  createLocalStreamingAsr,
  fixAsrTypos,
  formatAsrText,
  joinAsrSegments,
  localPunctuationModel,
  parseReplacementRules,
  pcm16ToFloat32,
  polishTranscript,
  stripPunctuationForRepunctuate
} from '../lib/local-streaming-asr.mjs';
import { createLiveRangeInserter, createVadDetector, insertTranscript, installVoice } from '../public/voice.js';

test('model downloads use the macOS HTTPS proxy even without shell proxy variables', async t => {
  let destination;
  const proxy = createServer();
  proxy.on('connect', (request, socket) => {
    destination = request.url;
    socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => proxy.close());
  const fetchModel = createModelFetch({ platform: 'darwin', env: {}, readMacProxy: () => `
    HTTPSEnable : 1
    HTTPSProxy : 127.0.0.1
    HTTPSPort : ${proxy.address().port}
  ` });
  await assert.rejects(fetchModel('https://models.example.test/recognizer', { signal: AbortSignal.timeout(3000) }));
  assert.equal(destination, 'models.example.test:443');
});

test('legacy Windows offline speech is disabled on Mac while local streaming is available on both platforms', () => {
  const legacy = { mode: 'windows-offline' };
  assert.equal(normalizeSpeechConfig(legacy, undefined, 'darwin').mode, 'disabled');
  assert.equal(normalizeSpeechConfig(legacy, undefined, 'win32').mode, 'windows-offline');
  assert.equal(normalizeSpeechConfig({ mode: 'local-stream' }, legacy, 'darwin').mode, 'local-stream');
  assert.equal(publicSpeechConfig(legacy, null, 'darwin').windowsOfflineAvailable, false);
  assert.equal(publicSpeechConfig(legacy, null, 'win32').windowsOfflineAvailable, true);
});

test('speech endpoint resolution handles OpenAI, Groq, SiliconFlow, root origins, and full endpoints', () => {
  assert.equal(speechEndpointUrl('https://api.siliconflow.cn/v1'), 'https://api.siliconflow.cn/v1/audio/transcriptions');
  assert.equal(speechEndpointUrl('https://api.groq.com/openai/v1/'), 'https://api.groq.com/openai/v1/audio/transcriptions');
  assert.equal(speechEndpointUrl('https://api.openai.com'), 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(speechEndpointUrl('https://relay.example.com/v1/audio/transcriptions'), 'https://relay.example.com/v1/audio/transcriptions');
  assert.throws(() => speechEndpointUrl('ftp://example.com'), /http/);
});

test('speech config validates, persists, preserves API key on partial updates, and masks key in public view', () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-speech-'));
  try {
    const file = join(root, 'speech-config.json');
    const initial = loadSpeechConfig(file);
    assert.equal(initial.enabled, false);

    assert.throws(() => normalizeSpeechConfig({
      enabled: true, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini-transcribe', apiKey: ''
    }, initial), /API Key/);

    // Loopback endpoints may omit API key (for local self-hosted OpenAI-compatible whisper servers).
    const localSelfHosted = normalizeSpeechConfig({
      enabled: true, baseUrl: 'http://127.0.0.1:8000/v1', model: 'whisper-1', apiKey: ''
    }, initial);
    assert.equal(localSelfHosted.enabled, true);

    const saved = normalizeSpeechConfig({
      enabled: true,
      baseUrl: 'https://api.siliconflow.cn/v1/',
      apiKey: 'sk-secret-1234567890abcd',
      model: 'FunAudioLLM/SenseVoiceSmall',
      language: 'zh',
      prompt: 'Codex, Antigravity'
    }, initial);
    writeSpeechConfig(file, saved);

    const loaded = loadSpeechConfig(file);
    assert.equal(loaded.enabled, true);
    assert.equal(loaded.baseUrl, 'https://api.siliconflow.cn/v1');
    assert.equal(loaded.apiKey, 'sk-secret-1234567890abcd');
    assert.equal(loaded.autoPunctuation, true);
    assert.equal(loaded.autoFormat, true);
    assert.equal(loaded.autoCleanSpeech, true);
    assert.equal(loaded.autoFixTypos, true);
    assert.equal(loaded.customReplacements, '');

    const toggledOff = normalizeSpeechConfig({
      autoPunctuation: false,
      autoFormat: false,
      autoCleanSpeech: false,
      autoFixTypos: false,
      customReplacements: '反重力=Antigravity\n白板 -> 排版'
    }, loaded);
    assert.equal(toggledOff.autoPunctuation, false);
    assert.equal(toggledOff.autoFormat, false);
    assert.equal(toggledOff.autoCleanSpeech, false);
    assert.equal(toggledOff.autoFixTypos, false);
    assert.equal(toggledOff.customReplacements, '反重力=Antigravity\n白板 -> 排版');
    assert.equal(publicSpeechConfig(toggledOff).autoFixTypos, false);
    assert.equal(publicSpeechConfig(toggledOff).customReplacements, '反重力=Antigravity\n白板 -> 排版');

    // Empty apiKey preserves existing key; public view masks it cleanly.
    const updated = normalizeSpeechConfig({ enabled: true, model: 'whisper-large-v3-turbo', apiKey: '' }, loaded);
    assert.equal(updated.apiKey, 'sk-secret-1234567890abcd');
    const view = publicSpeechConfig(updated);
    assert.equal(view.hasApiKey, true);
    assert.equal(view.apiKeyPreview, maskApiKey('sk-secret-1234567890abcd'));
    assert.equal('apiKey' in view, false);
    assert.doesNotMatch(JSON.stringify(view), /1234567890/);

    // Explicit clear removes the stored key.
    const cleared = normalizeSpeechConfig({ enabled: false, clearApiKey: true }, updated);
    assert.equal(cleared.apiKey, '');
    writeSpeechConfig(file, cleared);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /1234567890/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('cloud transcription sends OpenAI-compatible multipart FormData, supports iOS mp4, tests connectivity, and maps errors', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Bearer sk-test-key');
    const form = init.body;
    assert.ok(form instanceof FormData);
    const file = form.get('file');
    assert.ok(file instanceof Blob);
    assert.equal(form.get('model'), 'FunAudioLLM/SenseVoiceSmall');
    assert.equal(form.get('language'), 'zh');
    assert.equal(form.get('prompt'), 'MORAI, Antigravity');
    return new Response(JSON.stringify({ text: '帮我重构 Antigravity 配置' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };

  const cloudConfig = {
    enabled: true,
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKey: 'sk-test-key',
    model: 'FunAudioLLM/SenseVoiceSmall',
    language: 'zh',
    prompt: 'MORAI, Antigravity'
  };

  const text = await transcribe(Buffer.from('fake-m4a-audio'), 'audio/mp4;codecs=mp4a.40.2', undefined, {
    cloudConfig,
    fetchImpl: mockFetch
  });
  assert.equal(text, '帮我重构 Antigravity 配置');
  assert.equal(calls[0].url, 'https://api.siliconflow.cn/v1/audio/transcriptions');
  assert.equal(calls[0].init.body.get('file').name, 'recording.m4a');

  // Test probe accepts empty silence response with HTTP 200.
  const probe = await testCloudSpeech(cloudConfig, undefined, {
    fetchImpl: async () => new Response(JSON.stringify({ text: '' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  });
  assert.equal(probe.ok, true);

  // Live mode ignores empty or punctuation-only silence segments without throwing.
  const quiet = await transcribe(Buffer.from('quiet'), 'audio/webm', undefined, {
    cloudConfig,
    allowEmpty: true,
    fetchImpl: async () => new Response(JSON.stringify({ text: '。' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  });
  assert.equal(quiet, '');

  // HTTP 401 maps to clear Chinese error.
  await assert.rejects(() => transcribe(Buffer.from('fake'), 'audio/webm', undefined, {
    cloudConfig,
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 })
  }), /API Key 无效/);
});

test('VAD detector flushes on sentence pause even with elevated background hum, splits long monologues, and never discards zero-signal audio', () => {
  const vad = createVadDetector();
  // Pure zero-signal (broken AnalyserNode) never triggers discard.
  assert.equal(vad.step(0, 0), 'continue');
  assert.equal(vad.step(0, 15_000), 'continue');
  assert.equal(vad.seenSignal(), false);

  // Real quiet ambient hum for 12s triggers discard.
  vad.resetSegment(0);
  assert.equal(vad.step(0.005, 0), 'continue');
  assert.equal(vad.step(0.005, 6_000), 'continue');
  assert.equal(vad.step(0.005, 12_000), 'discard');

  // Speech followed by >= 500ms pause triggers flush even when ambient hum rises to 0.025 (peak-relative hysteresis).
  vad.resetSegment(12_100);
  assert.equal(vad.step(0.14, 12_200), 'continue');
  assert.equal(vad.step(0.16, 12_260), 'continue');
  assert.equal(vad.hasSpeech(), true);
  assert.equal(vad.step(0.15, 12_600), 'continue');
  // Background hum at 0.025 is below 25% of 0.16 peak (0.04), so silence counts immediately!
  assert.equal(vad.step(0.025, 12_900), 'continue');
  assert.equal(vad.step(0.025, 13_150), 'flush');

  // Long continuous speech triggers flush at hard cap (8s).
  vad.resetSegment(20_000);
  assert.equal(vad.step(0.12, 20_060), 'continue');
  assert.equal(vad.step(0.12, 20_120), 'continue');
  assert.equal(vad.step(0.12, 26_000), 'continue');
  assert.equal(vad.step(0.12, 28_200), 'flush');
});

test('insertTranscript appends cleanly and preserves live typing spacing', () => {
  const events = [];
  const fakeInput = {
    value: '你好',
    selectionStart: 0,
    selectionEnd: 0,
    setRangeText(text, start, end) {
      this.value = this.value.slice(0, start) + text + this.value.slice(end);
      this.selectionStart = this.selectionEnd = start + text.length;
    },
    dispatchEvent(ev) { events.push(ev.type); }
  };
  // Unfocused defaults to appending at end even if selectionStart was 0.
  assert.equal(insertTranscript(fakeInput, '世界'), true);
  assert.equal(fakeInput.value, '你好世界');
  // Explicit cursor insertion joins ASCII words with a space.
  fakeInput.value = 'hello';
  fakeInput.selectionStart = fakeInput.selectionEnd = 5;
  assert.equal(insertTranscript(fakeInput, 'world', { preferEndWhenUnfocused: false }), true);
  assert.equal(fakeInput.value, 'hello world');
  assert.equal(events.length, 2);
});

test('createLiveRangeInserter updates streaming partial text in-place, commits cleanly, and respects manual edits', () => {
  let programmaticCount = 0;
  const fakeInput = {
    value: '前缀',
    selectionStart: 2,
    selectionEnd: 2,
    setRangeText(text, start, end) {
      this.value = this.value.slice(0, start) + text + this.value.slice(end);
      this.selectionStart = this.selectionEnd = start + text.length;
    },
    dispatchEvent() {}
  };
  const live = createLiveRangeInserter(fakeInput, flag => { if (flag) programmaticCount++; });
  assert.equal(live.partial('帮'), true);
  assert.equal(fakeInput.value, '前缀帮');
  assert.equal(live.partial('帮我打开'), true);
  assert.equal(fakeInput.value, '前缀帮我打开');
  assert.equal(live.commit('帮我打开设置'), true);
  assert.equal(fakeInput.value, '前缀帮我打开设置');
  // Next utterance starts right after the committed sentence.
  assert.equal(live.partial('然后'), true);
  assert.equal(fakeInput.value, '前缀帮我打开设置然后');
  // User manually types in the middle -> reanchor preserves manual text.
  fakeInput.value = '前缀帮我打开设置然后【手动】';
  fakeInput.selectionStart = fakeInput.selectionEnd = fakeInput.value.length;
  live.reanchor();
  assert.equal(live.commit('保存。'), true);
  assert.equal(fakeInput.value, '前缀帮我打开设置然后【手动】保存。');
  // Long pause paragraphBreak inserts exactly one newline across partial updates and commit.
  assert.equal(live.partial('第二点', { paragraphBreak: true }), true);
  assert.equal(fakeInput.value, '前缀帮我打开设置然后【手动】保存。\n第二点');
  assert.equal(live.partial('第二点优化排版', { paragraphBreak: true }), true);
  assert.equal(fakeInput.value, '前缀帮我打开设置然后【手动】保存。\n第二点优化排版');
  assert.equal(live.commit('第二点，优化排版。', { paragraphBreak: true }), true);
  assert.equal(fakeInput.value, '前缀帮我打开设置然后【手动】保存。\n第二点，优化排版。');
  assert.ok(programmaticCount >= 8);
});

test('local streaming ASR formats typography, adds neural/rule punctuation, and auto-paragraphs on long pauses', async () => {
  assert.equal(formatAsrText('你 好  Antigravity  世 界 ， 测 试'), '你好 Antigravity 世界，测试');
  assert.equal(formatAsrText('在Antigravity里修改server.mjs第10行,版本v2.0和1.5倍!'), '在 Antigravity 里修改 server.mjs 第 10 行，版本 v2.0 和 1.5 倍！');
  assert.equal(formatAsrText('在Antigravity里测试', { autoFormat: false }), '在Antigravity里测试');
  assert.equal(applyFallbackPunctuation('本地流式已经好了'), '本地流式已经好了。');
  assert.equal(applyFallbackPunctuation('现在能不能自动打标点吗'), '现在能不能自动打标点吗？');
  assert.equal(applyFallbackPunctuation('为什么不行'), '为什么不行？');
  assert.equal(applyFallbackPunctuation('已经有句号。'), '已经有句号。');

  const pcmBuf = Buffer.alloc(4);
  pcmBuf.writeInt16LE(16384, 0);
  pcmBuf.writeInt16LE(-32768, 2);
  const f32 = pcm16ToFloat32(pcmBuf);
  assert.equal(f32.length, 2);
  assert.equal(f32[0], 0.5);
  assert.equal(f32[1], -1);

  const root = mkdtempSync(join(tmpdir(), 'morai-local-asr-'));
  try {
    let decodeStep = 0;
    let fakeNow = 10_000;
    const fakeAddon = {
      OnlineRecognizer: class {
        constructor(cfg) { this.cfg = cfg; }
        createStream() {
          return {
            samples: 0,
            finished: false,
            acceptWaveform({ samples }) { this.samples += samples.length; },
            inputFinished() { this.finished = true; }
          };
        }
        isReady(s) { return s.samples > 0; }
        decode(s) {
          const isFlush = s.samples === 4800;
          s.samples = 0;
          if (!isFlush) decodeStep++;
        }
        isEndpoint() { return decodeStep === 2 || decodeStep === 4; }
        reset() {}
        getResult() {
          if (decodeStep === 1) return { text: '你 好' };
          if (decodeStep === 2) return { text: '你 好 世 界' };
          if (decodeStep === 3) return { text: '今 天 天 气 很 好 我 们 去 测 试 Antigravity' };
          if (decodeStep === 4) return { text: '今 天 天 气 很 好 我 们 去 测 试 Antigravity' };
          return { text: '结 束 了 吗' };
        }
      },
      OfflinePunctuation: class {
        constructor(cfg) { this.cfg = cfg; }
        addPunct(text) {
          if (text.includes('今天天气很好')) return '今天天气很好，我们去测试Antigravity。';
          if (text === '你好世界') return '你好，世界。';
          if (text === '结束了吗') return '结束了吗？';
          return text + '。';
        }
      }
    };

    const asr = createLocalStreamingAsr({ dataDir: root, loadAddon: async () => fakeAddon });
    assert.equal(asr.isReady('paraformer-zh-en'), false);
    const dir = join(root, 'asr-models', 'paraformer-zh-en');
    const { mkdirSync, truncateSync, writeFileSync } = await import('node:fs');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'encoder.int8.onnx'), '');
    truncateSync(join(dir, 'encoder.int8.onnx'), 50_000_000);
    writeFileSync(join(dir, 'decoder.int8.onnx'), '');
    truncateSync(join(dir, 'decoder.int8.onnx'), 20_000_000);
    writeFileSync(join(dir, 'tokens.txt'), 'a\n'.repeat(1000));

    // Without neural punctuation model installed -> uses lightweight fallback punctuation.
    assert.equal(asr.isReady('paraformer-zh-en'), true);
    assert.equal(asr.isPunctuationReady(), false);
    const ruleSession = await asr.createSession('paraformer-zh-en', { now: () => fakeNow });
    assert.equal(ruleSession.punctuationMode, 'rule');
    assert.deepEqual(ruleSession.pushPcm16(Buffer.alloc(3200)), [{ type: 'partial', text: '你好' }]);
    assert.deepEqual(ruleSession.pushPcm16(Buffer.alloc(3200)), [{ type: 'final', text: '你好世界。' }]);
    ruleSession.close();

    // Install dummy CT-Transformer model -> neural punctuation + live partial comma + long-pause paragraph break.
    const punctDir = join(root, 'asr-models', localPunctuationModel.id);
    mkdirSync(punctDir, { recursive: true });
    writeFileSync(join(punctDir, 'model.int8.onnx'), '');
    truncateSync(join(punctDir, 'model.int8.onnx'), 40_000_000);
    assert.equal(asr.isPunctuationReady(), true);
    assert.equal(await asr.warmup('paraformer-zh-en', { autoPunctuation: true }), true);
    assert.equal(asr.getStatus('paraformer-zh-en').loaded, true);
    assert.equal(asr.getStatus('paraformer-zh-en').punctuation.loaded, true);

    decodeStep = 0;
    fakeNow = 20_000;
    const neuralSession = await asr.createSession('paraformer-zh-en', { now: () => fakeNow });
    assert.equal(neuralSession.punctuationMode, 'neural');
    assert.deepEqual(neuralSession.pushPcm16(Buffer.alloc(3200)), [{ type: 'partial', text: '你好' }]);
    assert.deepEqual(neuralSession.pushPcm16(Buffer.alloc(3200)), [{ type: 'final', text: '你好，世界。' }]);

    // Pause 3.5 seconds before next sentence -> triggers paragraphBreak: true!
    fakeNow += 3500;
    // Live partial keeps mid-sentence comma and Pangu spacing, strips trailing period.
    assert.deepEqual(neuralSession.pushPcm16(Buffer.alloc(3200)), [{
      type: 'partial',
      text: '今天天气很好，我们去测试 Antigravity',
      paragraphBreak: true
    }]);
    assert.deepEqual(neuralSession.pushPcm16(Buffer.alloc(3200)), [{
      type: 'final',
      text: '今天天气很好，我们去测试 Antigravity。',
      paragraphBreak: true
    }]);

    // Short 1.0s pause -> stays in same paragraph (no paragraphBreak).
    fakeNow += 1000;
    assert.deepEqual(neuralSession.finish(), [{ type: 'final', text: '结束了吗？' }]);

    // autoPunctuation: false disables punctuation cleanly.
    decodeStep = 1;
    const rawSession = await asr.createSession('paraformer-zh-en', { autoPunctuation: false, autoFormat: false });
    assert.equal(rawSession.punctuationMode, 'off');
    assert.deepEqual(rawSession.pushPcm16(Buffer.alloc(3200)), [{ type: 'final', text: '你好世界' }]);

    asr.deletePunctuationModel();
    assert.equal(asr.isPunctuationReady(), false);
    asr.deleteModel('paraformer-zh-en');
    assert.equal(asr.isReady('paraformer-zh-en'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('cleanSpokenText and polishTranscript strip fillers/stutters, preserve natural words, and structure lists', () => {
  // Real-world spoken Chinese sample with pause particles and false-stop period.
  assert.equal(
    polishTranscript('嗯，然后我想要他打字的时候呢，都是帮我去掉一些语气词啊，去掉一些。重复的内容。然后最终实现自动排版。'),
    '然后我想要他打字的时候，都是帮我去掉一些语气词，去掉一些重复的内容。然后最终实现自动排版。'
  );
  // Stutters and cross-punctuation phrase repeats collapse cleanly.
  assert.equal(
    polishTranscript('呃我我我想帮我帮我打开设置，打开设置看看。'),
    '我想帮我打开设置看看。'
  );
  assert.equal(
    polishTranscript('那个，我想，我想把Antigravity改成120FPS。'),
    '我想把 Antigravity 改成 120FPS。'
  );
  // Natural Chinese compounds (额度/余额/额外) and reduplications (慢慢/研究研究/看看) are preserved.
  assert.equal(
    polishTranscript('查看剩余额度和余额，慢慢研究研究看看额外效果。'),
    '查看剩余额度和余额，慢慢研究研究看看额外效果。'
  );
  // Question endings (吗？ / 呢？) stay intact.
  assert.equal(
    polishTranscript('这个功能现在可以用了吗？为什么呢？'),
    '这个功能现在可以用了吗？为什么呢？'
  );
  // Inline list items break onto clean lines.
  assert.equal(
    cleanSpokenText('主要做两件事。第一，去掉语气词。第二，支持长按说话。', { isFinal: true, autoFormat: true }),
    '主要做两件事。\n第一，去掉语气词。\n第二，支持长按说话。'
  );
  // Pure filler-only utterance cleans down to empty string.
  assert.equal(polishTranscript('嗯，呃'), '');
  // Homophone typos, spaced acronyms, and custom replacement dictionary.
  assert.equal(
    polishTranscript('电击说话有延持，按牛有错别子，莫莱通过 A P I 生成 E X E 并自动排班。'),
    '点击说话有延迟，按钮有错别字，MORAI 通过 API 生成 EXE 并自动排版。'
  );
  assert.deepEqual(
    parseReplacementRules('# comment\n反重力=Antigravity\n自动白板 -> 自动排版\n白板：排版'),
    [['自动白板', '自动排版'], ['反重力', 'Antigravity'], ['白板', '排版']]
  );
  assert.equal(
    fixAsrTypos('在反重力里用自动白板测试 c d p 接口', {
      autoFixTypos: true,
      customReplacements: '反重力=Antigravity\n自动白板 -> 自动排版'
    }),
    '在Antigravity里用自动排版测试 CDP 接口'
  );
  // Real-world stutter & punctuation typo sample.
  assert.equal(
    polishTranscript('就特特别是长句子，然后不点符号断据也可以修该。'),
    '就特别是长句子，然后标点符号断句也可以修改。'
  );
});

test('LLM speech polish resolves endpoints, reuses same-origin API key, strips wrappers, and applies custom dictionary', async () => {
  assert.equal(polishEndpointUrl('https://api.siliconflow.cn/v1'), 'https://api.siliconflow.cn/v1/chat/completions');
  assert.equal(polishEndpointUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(polishEndpointUrl('https://api.openai.com/v1/chat/completions'), 'https://api.openai.com/v1/chat/completions');

  // Same-origin SiliconFlow config automatically reuses stored speech API key.
  const reused = resolvePolishApiKey({
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKey: 'sk-shared-sf-key',
    polishBaseUrl: 'https://api.siliconflow.cn/v1',
    polishApiKey: ''
  });
  assert.equal(reused, 'sk-shared-sf-key');

  // Different origin does NOT leak speech API key.
  assert.equal(resolvePolishApiKey({
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKey: 'sk-shared-sf-key',
    polishBaseUrl: 'https://api.deepseek.com/v1',
    polishApiKey: ''
  }), '');

  // Config normalization allows loopback Ollama without an API key, and same-origin key reuse.
  const ollamaCfg = normalizeSpeechConfig({
    polishEnabled: true,
    polishBaseUrl: 'http://127.0.0.1:11434/v1',
    polishModel: 'qwen2.5:7b',
    polishApiKey: ''
  });
  assert.equal(ollamaCfg.polishEnabled, true);

  const sfSharedCfg = normalizeSpeechConfig({
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKey: 'sk-shared-sf-key',
    polishEnabled: true,
    polishBaseUrl: 'https://api.siliconflow.cn/v1',
    polishModel: 'Qwen/Qwen2.5-7B-Instruct',
    customReplacements: '反重力=Antigravity'
  });
  assert.equal(publicSpeechConfig(sfSharedCfg).polishUsesSharedKey, true);
  const zhipuPreset = publicSpeechConfig(sfSharedCfg).polishPresets.find(preset => preset.id === 'zhipu');
  assert.ok(zhipuPreset);
  assert.equal(zhipuPreset.baseUrl, 'https://open.bigmodel.cn/api/paas/v4');
  assert.equal(zhipuPreset.model, 'glm-4-flash');

  const seenCalls = [];
  const mockFetch = async (url, init) => {
    seenCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: '<draft>\n现在能不能根据上下文推理错别字，并优化反重力里的标点断句？\n</draft>'
        }
      }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const polished = await polishWithLlm('现在能不能根据上下文推理错别字，然后不点符号也修一。', sfSharedCfg, undefined, { fetchImpl: mockFetch });
  assert.equal(polished, '现在能不能根据上下文推理错别字，并优化 Antigravity 里的标点断句？');
  assert.equal(seenCalls[0].url, 'https://api.siliconflow.cn/v1/chat/completions');
  assert.equal(seenCalls[0].headers.Authorization, 'Bearer sk-shared-sf-key');
  assert.equal(seenCalls[0].body.model, 'Qwen/Qwen2.5-7B-Instruct');

  const probe = await testPolishLlm(sfSharedCfg, undefined, { fetchImpl: mockFetch });
  assert.equal(probe.ok, true);
  assert.match(probe.message, /AI 上下文纠错测试成功/);

  await assert.rejects(
    () => polishWithLlm('测试余额不足提示', sfSharedCfg, undefined, {
      fetchImpl: async () => new Response(JSON.stringify({ message: 'Sorry, your account balance is insufficient' }), { status: 402 })
    }),
    /余额不足.*HTTP 402/
  );
});

test('installVoice supports switching between tap-to-toggle and hold-to-talk trigger modes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const makeEmitter = () => {
    const map = new Map();
    return {
      listeners: map,
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
      },
      removeEventListener(type, fn) { map.get(type)?.delete(fn); },
      emit(type, event = {}) {
        for (const fn of [...(map.get(type) ?? [])]) fn(event);
      }
    };
  };

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const win = Object.assign(makeEmitter(), { isSecureContext: true, MediaRecorder: class { static isTypeSupported() { return true; } } });
  const doc = Object.assign(makeEmitter(), { hidden: false });
  let micOpened = 0;
  let playbackPauses = 0;
  let mode = 'toggle';
  let layout = 'bar';
  const feedbacks = [];

  globalThis.window = win;
  globalThis.document = doc;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: () => {
          micOpened++;
          return new Promise(() => {});
        }
      }
    }
  });

  try {
    const attrs = {};
    const labelNode = { textContent: '点击说话' };
    const sendAnchor = { parentNode: null };
    const toolbar = {
      children: [],
      insertBefore(node, anchor) {
        if (node.parentNode?.children) {
          node.parentNode.children = node.parentNode.children.filter(item => item !== node);
        }
        const idx = anchor ? this.children.indexOf(anchor) : -1;
        if (idx >= 0) this.children.splice(idx, 0, node);
        else this.children.push(node);
        node.parentNode = this;
      }
    };
    const holdSlot = {
      hidden: false,
      children: [],
      append(node) {
        if (node.parentNode?.children) {
          node.parentNode.children = node.parentNode.children.filter(item => item !== node);
        }
        this.children.push(node);
        node.parentNode = this;
      }
    };
    const comboSlot = {
      dataset: {},
      parentNode: holdSlot,
      children: [],
      append(...nodes) {
        for (const node of nodes) {
          if (node.parentNode?.children) {
            node.parentNode.children = node.parentNode.children.filter(item => item !== node);
          }
          this.children.push(node);
          node.parentNode = this;
        }
      }
    };
    holdSlot.children.push(comboSlot);
    const polishButton = { parentNode: toolbar, nextSibling: null };
    const button = Object.assign(makeEmitter(), {
      dataset: {},
      title: '',
      parentNode: toolbar,
      nextSibling: null,
      setAttribute(k, v) { attrs[k] = v; },
      setPointerCapture() {},
      querySelector(sel) { return sel === '.voice-label' ? labelNode : null; }
    });
    sendAnchor.parentNode = toolbar;
    toolbar.children.push(polishButton, button, sendAnchor);
    const input = Object.assign(makeEmitter(), { value: '', disabled: false });
    const voice = installVoice(button, input, (text, error) => feedbacks.push({ text, error }), async () => ({ text: '' }), {
      getTriggerMode: () => mode,
      onStart: () => playbackPauses++,
      getLayoutMode: () => layout,
      holdSlot,
      comboSlot,
      polishButton,
      toolbarSlot: toolbar,
      toolbarAnchor: sendAnchor
    });

    // In toggle + bar mode: [点击说话 | 整理文字] in centered holdSlot bar.
    assert.equal(button.dataset.triggerMode, 'toggle');
    assert.equal(holdSlot.hidden, false);
    assert.equal(comboSlot.parentNode, holdSlot);
    assert.equal(comboSlot.dataset.mode, 'toggle');
    assert.equal(comboSlot.dataset.layout, 'bar');
    assert.deepEqual(comboSlot.children, [button, polishButton]);
    assert.equal(labelNode.textContent, '点击说话');
    assert.match(attrs['aria-label'], /点击/);

    // In hold + bar mode: ALSO keeps [按住说话 | 整理文字] left-right combo!
    mode = 'hold';
    voice.syncTriggerMode();
    assert.equal(button.dataset.triggerMode, 'hold');
    assert.equal(holdSlot.hidden, false);
    assert.equal(comboSlot.dataset.mode, 'hold');
    assert.deepEqual(comboSlot.children, [button, polishButton]);
    assert.equal(labelNode.textContent, '按住说话');
    assert.match(attrs['aria-label'], /按住/);

    // Switching layout to toolbar moves comboSlot into toolbar right before sendAnchor and hides holdSlot!
    layout = 'toolbar';
    voice.syncTriggerMode();
    assert.equal(holdSlot.hidden, true);
    assert.equal(comboSlot.parentNode, toolbar);
    assert.equal(comboSlot.dataset.layout, 'toolbar');
    assert.deepEqual(toolbar.children, [comboSlot, sendAnchor]);
    assert.deepEqual(comboSlot.children, [button, polishButton]);

    // Short taps and interrupted gestures leave the microphone, playback and UI alone.
    let prevented = false;
    const press = () => button.emit('pointerdown', { pointerId: 7, pointerType: 'touch', button: 0, preventDefault() { prevented = true; } });
    press();
    assert.equal(prevented, true);
    t.mock.timers.tick(219);
    button.emit('pointerup', { pointerId: 7 });
    button.emit('click', { detail: 1 });
    button.emit('click', { detail: 0, pointerType: 'touch' });
    for (const interrupt of [
      () => win.emit('pointercancel', { pointerId: 7 }),
      () => button.emit('lostpointercapture', { pointerId: 7 }),
      () => win.emit('pagehide'),
      () => voice.cancel()
    ]) {
      press();
      interrupt();
      t.mock.timers.tick(300);
    }
    assert.equal(micOpened, 0);
    assert.equal(playbackPauses, 0);
    assert.equal(button.dataset.voiceState, '');
    assert.equal(attrs['aria-pressed'], 'false');
    assert.equal(labelNode.textContent, '按住说话');
    assert.deepEqual(feedbacks, []);

    press();
    button.emit('pointerup', { pointerId: 8 });
    t.mock.timers.tick(220);
    assert.equal(micOpened, 1);
    assert.equal(playbackPauses, 1);
    assert.equal(button.dataset.voiceState, 'opening');
    assert.equal(labelNode.textContent, '正在连接…');

    button.emit('pointerup', { pointerId: 7 });
    assert.equal(button.dataset.voiceState, '');
    assert.equal(labelNode.textContent, '按住说话');
    assert.match(feedbacks.at(-1).text, /麦克风尚未就绪/);

    // Pointer click (detail > 0) in hold mode does not accidentally start toggle recording.
    button.emit('click', { detail: 1 });
    assert.equal(micOpened, 1);

    // Switching back to toggle + bar restores comboSlot inside holdSlot with 点击说话.
    mode = 'toggle';
    layout = 'bar';
    voice.syncTriggerMode();
    assert.equal(holdSlot.hidden, false);
    assert.equal(comboSlot.parentNode, holdSlot);
    assert.equal(comboSlot.dataset.mode, 'toggle');
    assert.equal(comboSlot.dataset.layout, 'bar');
    assert.deepEqual(comboSlot.children, [button, polishButton]);
    assert.equal(labelNode.textContent, '点击说话');

    // Switching to single layout places only the voice button directly before sendAnchor and hides combo/polish/hold.
    layout = 'single';
    voice.syncTriggerMode();
    assert.equal(button.dataset.layout, 'single');
    assert.equal(button.hidden, false);
    assert.equal(holdSlot.hidden, true);
    assert.equal(comboSlot.hidden, true);
    assert.equal(polishButton.hidden, true);
    assert.equal(button.parentNode, toolbar);
    assert.deepEqual(toolbar.children, [button, sendAnchor]);
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Permission denied', 'NotAllowedError'); };
    win.__moraiAndroid = {};
    button.emit('click', { detail: 1 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(button.dataset.voiceState, '');
    assert.match(feedbacks.at(-1).text, /MORAI.*权限.*麦克风/);
    assert.doesNotMatch(feedbacks.at(-1).text, /浏览器/);
    delete win.__moraiAndroid;
    button.emit('click', { detail: 1 });
    await new Promise(resolve => setImmediate(resolve));
    assert.match(feedbacks.at(-1).text, /浏览器/);
    win.moraiNativeTts = {};
    win.isSecureContext = false;
    button.emit('click', { detail: 1 });
    assert.match(feedbacks.at(-1).text, /HTTPS.*加密中继/);
    voice.cancel();
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNavigator });
  }
});

test('installVoice defaults to single-mic mode, respects visibility toggle, and auto-polishes on speech pause', async () => {
  const makeEmitter = () => {
    const map = new Map();
    return {
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
      },
      removeEventListener(type, fn) { map.get(type)?.delete(fn); },
      dispatchEvent(ev) {
        for (const fn of [...(map.get(ev.type) ?? [])]) fn(ev);
      },
      emit(type, ev = {}) {
        for (const fn of [...(map.get(type) ?? [])]) fn(ev);
      }
    };
  };
  const makeContainer = () => {
    const node = {
      hidden: false,
      dataset: {},
      parentNode: null,
      children: [],
      append(...items) {
        for (const item of items) {
          if (item.parentNode) item.parentNode.children = item.parentNode.children.filter(c => c !== item);
          item.parentNode = node;
          node.children.push(item);
        }
      },
      insertBefore(item, ref) {
        if (item.parentNode) item.parentNode.children = item.parentNode.children.filter(c => c !== item);
        item.parentNode = node;
        const idx = ref ? node.children.indexOf(ref) : -1;
        if (idx >= 0) node.children.splice(idx, 0, item);
        else node.children.push(item);
      }
    };
    return node;
  };

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevLocation = globalThis.location;
  const prevWebSocket = globalThis.WebSocket;
  const wsInstances = [];
  class FakeWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url) {
      super();
      this.url = url;
      this.readyState = FakeWebSocket.OPEN;
      this.bufferedAmount = 0;
      wsInstances.push(this);
    }
    send() {}
    close() { this.readyState = FakeWebSocket.CLOSED; }
  }

  try {
    const fakeWin = makeEmitter();
    fakeWin.isSecureContext = true;
    fakeWin.AudioContext = class FakeAudioContext {
      constructor() { this.state = 'running'; this.sampleRate = 16000; }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} }; }
      createScriptProcessor() { return { connect() {}, disconnect() {} }; }
      async resume() {}
      async close() {}
    };
    globalThis.window = fakeWin;
    globalThis.document = Object.assign(makeEmitter(), { activeElement: null, hidden: false });
    globalThis.location = { protocol: 'http:', host: '127.0.0.1:8787' };
    globalThis.WebSocket = FakeWebSocket;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          async getUserMedia() {
            return { getTracks: () => [{ stop() {} }], getAudioTracks: () => [{ readyState: 'live', enabled: true }] };
          }
        }
      }
    });

    let visible = true;
    const polishCalls = [];
    const toolbar = makeContainer();
    const holdSlot = makeContainer();
    const comboSlot = makeContainer();
    const polishButton = { hidden: false, parentNode: null, dataset: {} };
    const sendAnchor = { hidden: false, parentNode: toolbar };
    const labelNode = { textContent: '' };
    const button = Object.assign(makeEmitter(), {
      disabled: false,
      hidden: false,
      dataset: {},
      title: '',
      parentNode: null,
      setAttribute() {},
      querySelector: sel => sel === '.voice-label' ? labelNode : null
    });
    toolbar.children.push(sendAnchor);

    const input = Object.assign(makeEmitter(), {
      value: '',
      disabled: false,
      selectionStart: 0,
      selectionEnd: 0,
      setRangeText(text, start, end) {
        this.value = this.value.slice(0, start) + text + this.value.slice(end);
        this.selectionStart = this.selectionEnd = start + text.length;
      }
    });

    const voice = installVoice(button, input, () => {}, async () => ({ text: '' }), {
      canStream: () => true,
      isVisible: () => visible,
      pausePolishDelayMs: 120,
      polishText: async text => {
        polishCalls.push(text);
        return { text: text.replace('不点符号', '标点符号') + '。', engine: 'llm' };
      },
      holdSlot,
      comboSlot,
      polishButton,
      toolbarSlot: toolbar,
      toolbarAnchor: sendAnchor
    });

    // Defaults to single-mic button mode inside toolbar.
    assert.equal(button.dataset.layout, 'single');
    assert.equal(button.hidden, false);
    assert.equal(holdSlot.hidden, true);
    assert.equal(comboSlot.hidden, true);
    assert.equal(polishButton.hidden, true);
    assert.deepEqual(toolbar.children, [button, sendAnchor]);

    // Toggling visibility hides voice entry completely.
    visible = false;
    voice.syncTriggerMode();
    assert.equal(button.hidden, true);
    assert.equal(holdSlot.hidden, true);
    assert.equal(comboSlot.hidden, true);

    visible = true;
    voice.syncTriggerMode();
    assert.equal(button.hidden, false);

    // Click starts streaming session -> partial -> final commit -> pause triggers automatic polish!
    button.emit('click', { detail: 1 });
    await new Promise(resolve => setTimeout(resolve, 40));
    const ws = wsInstances.at(-1);
    assert.ok(ws);
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'ready', punctuationMode: 'neural' }) }));
    await new Promise(resolve => setTimeout(resolve, 20));
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'partial', text: '把不点符号' }) }));
    assert.equal(input.value, '把不点符号');
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'final', text: '把不点符号修一下' }) }));
    assert.equal(input.value, '把不点符号修一下');

    // Wait past pausePolishDelayMs (120ms) for pause auto-polish to run while still recording.
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.deepEqual(polishCalls, ['把不点符号修一下']);
    assert.equal(input.value, '把标点符号修一下。');

    // Finishing the session right after pause polish does not call polishText a second time.
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'done' }) }));
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(polishCalls.length, 1);
    voice.cancel({ releaseMic: true });
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.location = prevLocation;
    globalThis.WebSocket = prevWebSocket;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNavigator });
  }
});

test('joinAsrSegments, stripPunctuationForRepunctuate, and local ASR whole/hybrid modes preserve full-sentence context', async () => {
  assert.equal(joinAsrSegments(['现在语音输入的话', '有的时候特别是长句子', '会识别不准']), '现在语音输入的话有的时候特别是长句子会识别不准');
  assert.equal(joinAsrSegments(['fix', 'app.js', 'bug']), 'fix app.js bug');
  assert.equal(
    stripPunctuationForRepunctuate('现在语音输入的话。有的时候特别是长句子。\n会。识别不准。检查 app.js 的 3.14 版本'),
    '现在语音输入的话有的时候特别是长句子会识别不准检查 app.js 的 3.14 版本'
  );

  const root = mkdtempSync(join(tmpdir(), 'morai-asr-delivery-'));
  try {
    const dir = join(root, 'asr-models', 'paraformer-zh-en');
    const { mkdirSync, truncateSync, writeFileSync } = await import('node:fs');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'encoder.int8.onnx'), Buffer.alloc(1));
    truncateSync(join(dir, 'encoder.int8.onnx'), 50_000_000);
    writeFileSync(join(dir, 'decoder.int8.onnx'), Buffer.alloc(1));
    truncateSync(join(dir, 'decoder.int8.onnx'), 20_000_000);
    writeFileSync(join(dir, 'tokens.txt'), 'a'.repeat(1200));

    let segIndex = 0;
    const scripted = ['现在语音输入的话', '长句子容易识别不准'];
    const fakeAddon = {
      OnlineRecognizer: class {
        createStream() { return { text: '', endpoint: false }; }
        isReady() { return false; }
        decode() {}
        getResult(s) { return { text: s.text }; }
        isEndpoint(s) { return s.endpoint; }
        reset(s) { s.text = ''; s.endpoint = false; }
      }
    };
    const asr = createLocalStreamingAsr({ dataDir: root, loadAddon: async () => fakeAddon });
    const rec = await asr.ensureRecognizer('paraformer-zh-en');
    const origCreate = rec.createStream.bind(rec);
    rec.createStream = () => {
      const s = origCreate();
      s.acceptWaveform = ({ samples }) => {
        if (samples.length === 4800 || samples.length === 13600) return;
        s.text = scripted[segIndex] || '';
        s.endpoint = segIndex === 0;
        if (segIndex === 0) segIndex = 1;
      };
      s.inputFinished = () => {};
      return s;
    };

    // 1. whole mode suppresses mid-sentence emissions and emits one combined final
    segIndex = 0;
    const wholeSession = await asr.createSession('paraformer-zh-en', { delivery: 'whole' });
    const midWhole = wholeSession.pushPcm16(Buffer.alloc(640));
    assert.deepEqual(midWhole, []);
    wholeSession.pushPcm16(Buffer.alloc(640));
    const endWhole = wholeSession.finish();
    assert.equal(endWhole.length, 1);
    assert.equal(endWhole[0].type, 'final');
    assert.equal(endWhole[0].whole, true);
    assert.match(endWhole[0].text, /现在语音输入的话长句子容易识别不准/);

    // 2. hybrid mode streams mid-sentence events AND emits full-sentence replace at finish
    segIndex = 0;
    const hybridSession = await asr.createSession('paraformer-zh-en', { delivery: 'hybrid' });
    const midHybrid = hybridSession.pushPcm16(Buffer.alloc(640));
    assert.equal(midHybrid.length, 1);
    assert.equal(midHybrid[0].type, 'final');
    hybridSession.pushPcm16(Buffer.alloc(640));
    const endHybrid = hybridSession.finish();
    const replaceEv = endHybrid.find(e => e.type === 'replace');
    assert.ok(replaceEv);
    assert.match(replaceEv.text, /现在语音输入的话长句子容易识别不准/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('installVoice supports whole-utterance buffering and hybrid preview-then-replace delivery modes', async () => {
  const makeEmitter = () => {
    const map = new Map();
    return {
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        map.get(type)?.delete(fn);
      },
      dispatchEvent(ev) {
        for (const fn of [...(map.get(ev.type) || [])]) fn(ev);
      },
      emit(type, ev = {}) {
        for (const fn of [...(map.get(type) || [])]) fn({ type, preventDefault() {}, ...ev });
      }
    };
  };

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocation = globalThis.location;
  const prevNavigator = globalThis.navigator;
  const prevWebSocket = globalThis.WebSocket;
  const wsInstances = [];
  class FakeWebSocket extends EventTarget {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 1;
      this.bufferedAmount = 0;
      this.sent = [];
      wsInstances.push(this);
    }
    send(payload) { this.sent.push(payload); }
    close() { this.readyState = 3; }
  }
  class FakeAudioContext {
    constructor() { this.state = 'running'; this.sampleRate = 16000; this.destination = {}; }
    resume() { return Promise.resolve(); }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} }; }
    createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null }; }
  }

  try {
    globalThis.window = {
      isSecureContext: true,
      AudioContext: FakeAudioContext,
      addEventListener() {},
      removeEventListener() {}
    };
    globalThis.document = { activeElement: null, hidden: false, addEventListener() {} };
    globalThis.location = { protocol: 'https:', host: 'morai.huivos.com' };
    globalThis.WebSocket = FakeWebSocket;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => ({ getTracks: () => [{ readyState: 'live', enabled: true, stop() {} }], getAudioTracks: () => [{ readyState: 'live', enabled: true, stop() {} }] })
        }
      }
    });

    const input = Object.assign(makeEmitter(), {
      value: '',
      disabled: false,
      selectionStart: 0,
      selectionEnd: 0,
      setRangeText(text, start, end) {
        this.value = this.value.slice(0, start) + text + this.value.slice(end);
        this.selectionStart = this.selectionEnd = start + text.length;
      }
    });
    const button = Object.assign(makeEmitter(), {
      dataset: {},
      hidden: false,
      setAttribute() {},
      querySelector: () => null
    });
    let delivery = 'whole';
    const voice = installVoice(button, input, () => {}, async () => ({ text: '' }), {
      canStream: () => true,
      getDeliveryMode: () => delivery,
      polishText: async () => ({ text: '现在语音输入的话，长句子更准了。' })
    });

    // 1. whole mode: stays empty during speech, inserts once on done
    button.emit('click', { detail: 1 });
    await new Promise(resolve => setTimeout(resolve, 40));
    const wsWhole = wsInstances.at(-1);
    assert.match(wsWhole.url, /\?delivery=whole$/);
    wsWhole.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'ready', punctuationMode: 'neural' }) }));
    await new Promise(resolve => setTimeout(resolve, 20));
    wsWhole.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'partial', text: '现在语音输入的话' }) }));
    assert.equal(input.value, '');
    wsWhole.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'final', text: '现在语音输入的话，长句子更准了。', whole: true }) }));
    assert.equal(input.value, '');
    wsWhole.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'done' }) }));
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(input.value, '现在语音输入的话，长句子更准了。');

    // 2. hybrid mode: shows live preview during speech, replaces atomically on server `replace`
    input.value = '';
    input.selectionStart = input.selectionEnd = 0;
    delivery = 'hybrid';
    button.emit('click', { detail: 1 });
    await new Promise(resolve => setTimeout(resolve, 40));
    const wsHybrid = wsInstances.at(-1);
    assert.match(wsHybrid.url, /\?delivery=hybrid$/);
    wsHybrid.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'ready', punctuationMode: 'neural' }) }));
    await new Promise(resolve => setTimeout(resolve, 20));
    wsHybrid.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'final', text: '现在语音输入的话。' }) }));
    wsHybrid.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'final', text: '长句子更准了。' }) }));
    assert.equal(input.value, '现在语音输入的话。长句子更准了。');
    wsHybrid.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'replace', text: '现在语音输入的话，长句子更准了。' }) }));
    assert.equal(input.value, '现在语音输入的话，长句子更准了。');
    wsHybrid.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'done' }) }));
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(input.value, '现在语音输入的话，长句子更准了。');
    voice.cancel({ releaseMic: true });
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.location = prevLocation;
    globalThis.WebSocket = prevWebSocket;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNavigator });
  }
});
