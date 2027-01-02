import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  azureTtsEndpointUrl,
  azureTtsVoices,
  loadTtsConfig,
  localTtsModels,
  normalizeTtsConfig,
  publicTtsConfig,
  resolveTtsApiKey,
  ttsEndpointUrl,
  writeTtsConfig
} from '../lib/tts-config.mjs';
import {
  buildAzureSsml,
  cleanTextForSpeech,
  createLocalTts,
  encodeWavPcm16,
  splitSpeechSentences,
  synthesizeAzureTts,
  synthesizeCloudTts
} from '../lib/tts-engine.mjs';
import { createAutoSpeakTracker, createTtsPlayer, selectAutoSpeakReplies, speakAndroidText } from '../public/tts-player.js';

test('TTS catalog only includes commercially permissible models and resolves endpoints + API key reuse', () => {
  for (const model of localTtsModels) {
    assert.match(model.license, /Apache 2\.0|MIT/i, `model ${model.id} must be commercially permissible`);
  }
  assert.equal(ttsEndpointUrl('https://api.siliconflow.cn/v1'), 'https://api.siliconflow.cn/v1/audio/speech');
  assert.equal(ttsEndpointUrl('http://127.0.0.1:8880'), 'http://127.0.0.1:8880/v1/audio/speech');
  assert.equal(ttsEndpointUrl('https://api.openai.com/v1/audio/speech'), 'https://api.openai.com/v1/audio/speech');

  const speechCfg = { baseUrl: 'https://api.siliconflow.cn/v1', apiKey: 'sk-shared-sf-9999' };
  assert.equal(resolveTtsApiKey({ baseUrl: 'https://api.siliconflow.cn/v1', apiKey: '' }, speechCfg), 'sk-shared-sf-9999');
  assert.equal(resolveTtsApiKey({ baseUrl: 'https://api.openai.com/v1', apiKey: '' }, speechCfg), '');

  const root = mkdtempSync(join(tmpdir(), 'morai-tts-cfg-'));
  try {
    const file = join(root, 'tts-config.json');
    const initial = loadTtsConfig(file, speechCfg);
    assert.equal(initial.mode, 'browser');

    // Cloud mode with same-origin SiliconFlow reuses speech API key cleanly.
    const cloudShared = normalizeTtsConfig({
      mode: 'cloud',
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'FunAudioLLM/CosyVoice2-0.5B',
      voice: 'FunAudioLLM/CosyVoice2-0.5B:anna',
      speed: 1.15,
      autoSpeak: true
    }, initial, speechCfg);
    writeTtsConfig(file, cloudShared);
    const reloaded = loadTtsConfig(file, speechCfg);
    assert.equal(reloaded.mode, 'cloud');
    assert.equal(reloaded.speed, 1.15);
    assert.equal(reloaded.autoSpeak, true);

    const view = publicTtsConfig(reloaded, null, speechCfg);
    assert.equal(view.usesSharedKey, true);
    assert.equal('apiKey' in view, false);
    assert.doesNotMatch(JSON.stringify(view), /9999.*9999/);

    // Loopback self-hosted CosyVoice / Kokoro-FastAPI requires no API key.
    const selfHosted = normalizeTtsConfig({
      mode: 'cloud',
      baseUrl: 'http://127.0.0.1:8880/v1',
      model: 'kokoro',
      voice: 'zf_xiaoxiao',
      apiKey: ''
    }, initial, null);
    assert.equal(selfHosted.mode, 'cloud');
    assert.doesNotMatch(readFileSync(file, 'utf8'), /sk-shared-sf-9999/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('cleanTextForSpeech, splitSpeechSentences, and encodeWavPcm16 prepare clean audio payloads', () => {
  const md = [
    '### 总结：',
    '已经更新 [server.mjs](file:///d:/file/MORAI/server.mjs)　　并修复了 **排队问题**（云端 / 自建）；包含「测试」内容。',
    '```js',
    'const secret = 123;',
    '```',
    '访问 https://example.com/test 查看详情！接下来可以直接测试。'
  ].join('\n');
  const cleaned = cleanTextForSpeech(md);
  assert.doesNotMatch(cleaned, /const secret/);
  assert.doesNotMatch(cleaned, /https:\/\//);
  assert.doesNotMatch(cleaned, /[：；/（）「」\u3000]/);
  assert.match(cleaned, /此处略过代码块/);
  assert.match(cleaned, /server\.mjs/);

  const chunks = splitSpeechSentences('第一句话测试语音播报。第二句话验证中英混读 Hello World！第三句话完成收尾。', { maxChunkLength: 28 });
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every(c => c.length <= 40));

  const wav = encodeWavPcm16(new Float32Array([0, 0.5, -1]), 24000);
  assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt32LE(40), 6);
  assert.equal(wav.readInt16LE(44), 0);
  assert.equal(wav.readInt16LE(48), -32768);
});

test('local Sherpa-ONNX TTS and cloud /v1/audio/speech synthesize audio cleanly', async () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-local-tts-'));
  try {
    const dir = join(root, 'tts-models', 'kokoro-zh-en', 'kokoro-multi-lang-v1_1');
    mkdirSync(dir, { recursive: true });
    for (const [name, size] of [
      ['model.onnx', 250_000_000],
      ['voices.bin', 10_000_000],
      ['tokens.txt', 500],
      ['lexicon-zh.txt', 100_000]
    ]) {
      const full = join(dir, name);
      writeFileSync(full, '');
      truncateSync(full, size);
    }

    const receivedConfigs = [];
    const fakeAddon = {
      OfflineTts: class {
        static async createAsync(cfg) {
          receivedConfigs.push(cfg);
          return new this(cfg);
        }
        constructor(cfg) {
          this.cfg = cfg;
          this.numSpeakers = 103;
          this.sampleRate = 24000;
        }
        async generateAsync({ text, sid, speed, enableExternalBuffer }) {
          assert.ok(text.includes('你好'));
          assert.equal(sid, 3);
          assert.equal(speed, 1.1);
          assert.equal(enableExternalBuffer, false);
          return { samples: new Float32Array([0.1, -0.1, 0.25, -0.25]), sampleRate: 24000 };
        }
      }
    };

    const tts = createLocalTts({ dataDir: root, loadAddon: async () => fakeAddon });
    assert.equal(tts.isReady('kokoro-zh-en'), true);
    assert.equal(await tts.warmup('kokoro-zh-en'), true);
    assert.equal(receivedConfigs.length, 1);
    assert.match(receivedConfigs[0].model.kokoro.model, /model\.onnx$/);
    assert.equal(receivedConfigs[0].silenceScale, 0.15);

    const out = await tts.synthesize('**你好** `MORAI`！', { modelId: 'kokoro-zh-en', speakerId: 3, speed: 1.1 });
    assert.equal(out.contentType, 'audio/wav');
    assert.equal(out.buffer.subarray(0, 4).toString('ascii'), 'RIFF');

    // MeloTTS ships a 133-byte Git LFS stub for model.int8.onnx alongside real model.onnx.
    const meloDir = join(root, 'tts-models', 'vits-melo-zh-en', 'vits-melo-tts-zh_en');
    mkdirSync(meloDir, { recursive: true });
    writeFileSync(join(meloDir, 'model.int8.onnx'), 'version https://git-lfs.github.com/spec/v1\n');
    for (const [name, size] of [
      ['model.onnx', 80_000_000],
      ['tokens.txt', 500],
      ['lexicon.txt', 100_000]
    ]) {
      const full = join(meloDir, name);
      writeFileSync(full, '');
      truncateSync(full, size);
    }
    assert.equal(tts.isReady('vits-melo-zh-en'), true);
    assert.equal(await tts.warmup('vits-melo-zh-en'), true);
    assert.match(receivedConfigs[1].model.vits.model, /model\.onnx$/);

    tts.deleteModel('kokoro-zh-en');
    assert.equal(tts.isReady('kokoro-zh-en'), false);

    // Cloud TTS sends standard OpenAI /v1/audio/speech JSON and reuses same-origin API key.
    const calls = [];
    const cloudOut = await synthesizeCloudTts(
      '测试云端语音合成',
      { baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/CosyVoice2-0.5B', voice: 'FunAudioLLM/CosyVoice2-0.5B:anna', speed: 1.0, apiKey: '' },
      { baseUrl: 'https://api.siliconflow.cn/v1', apiKey: 'sk-reused-tts-key' },
      undefined,
      {
        fetchImpl: async (url, init) => {
          calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
          return new Response(Uint8Array.from([0x49, 0x44, 0x33, 0x03]), {
            status: 200,
            headers: { 'Content-Type': 'audio/mpeg' }
          });
        }
      }
    );
    assert.equal(calls[0].url, 'https://api.siliconflow.cn/v1/audio/speech');
    assert.equal(calls[0].headers.Authorization, 'Bearer sk-reused-tts-key');
    assert.equal(calls[0].body.model, 'FunAudioLLM/CosyVoice2-0.5B');
    assert.equal(cloudOut.contentType, 'audio/mpeg');
    assert.equal(cloudOut.buffer.byteLength, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('createTtsPlayer queues subsequent messages without interrupting earlier playback and supports skip/cancel', async () => {
  const prevAudio = globalThis.Audio;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;
  const completedChunks = [];
  const activeTimers = new Set();

  URL.createObjectURL = blob => 'blob:mock-' + blob._label;
  URL.revokeObjectURL = () => {};
  globalThis.Audio = class {
    constructor(src) {
      this.src = src;
      this.listeners = new Map();
      this.paused = false;
    }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    pause() { this.paused = true; }
    play() {
      const timer = setTimeout(() => {
        activeTimers.delete(timer);
        if (!this.paused) {
          completedChunks.push(this.src.replace('blob:mock-', ''));
          this.listeners.get('ended')?.();
        }
      }, 15);
      activeTimers.add(timer);
      return Promise.resolve();
    }
  };

  try {
    const player = createTtsPlayer({
      getMode: () => 'local',
      getSpeed: () => 1.0,
      fetchAudio: async text => {
        const blob = new Blob([text], { type: 'audio/wav' });
        blob._label = text;
        return blob;
      }
    });

    // 1. Enqueue 3 messages back-to-back: msg-1 must complete fully before msg-2, then msg-3.
    const p1 = player.enqueue('msg-1', '第一条完整播报。');
    const p2 = player.enqueue('msg-2', '第二条排队播报。');
    const p3 = player.enqueue('msg-3', '第三条排队播报。');
    assert.equal(player.activeId(), 'msg-1');
    assert.equal(player.queuePosition('msg-2'), 1);
    assert.equal(player.queuePosition('msg-3'), 2);

    // 2. Removing a queued message cancels only it without interrupting msg-1.
    assert.equal(player.toggle('msg-2', '第二条排队播报。'), false);
    assert.equal(player.activeId(), 'msg-1');
    assert.equal(player.queuePosition('msg-2'), 0);
    assert.equal(player.queuePosition('msg-3'), 1);

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r1, true);
    assert.equal(r2, false);
    assert.equal(r3, true);
    assert.deepEqual(completedChunks, ['第一条完整播报。', '第三条排队播报。']);
    assert.equal(player.activeId(), null);

    // 3. Skipping the active message advances cleanly to the next queued item.
    completedChunks.length = 0;
    const p4 = player.enqueue('msg-4', '第四条将被跳过。');
    const p5 = player.enqueue('msg-5', '第五条应立即接上。');
    await new Promise(r => setTimeout(r, 3));
    assert.equal(player.toggle('msg-4', '第四条将被跳过。'), false);
    const [r4, r5] = await Promise.all([p4, p5]);
    assert.equal(r4, false);
    assert.equal(r5, true);
    assert.deepEqual(completedChunks, ['第五条应立即接上。']);
    assert.equal(player.queueLength(), 0);
    assert.equal(player.activeId(), null);

    // 4. Auto-enqueued items are silently skipped when another client owns playback (no cross-client echo).
    let isActiveClient = false;
    completedChunks.length = 0;
    const isolatedPlayer = createTtsPlayer({
      getMode: () => 'local',
      getSpeed: () => 1.0,
      canPlayAuto: async () => isActiveClient,
      fetchAudio: async text => {
        const blob = new Blob([text], { type: 'audio/wav' });
        blob._label = text;
        return blob;
      }
    });
    assert.equal(await isolatedPlayer.enqueue('auto-1', '其他客户端不应播报。', { auto: true }), false);
    assert.equal(completedChunks.length, 0);
    assert.equal(isolatedPlayer.queueLength(), 0);
    assert.equal(await isolatedPlayer.enqueue('manual-1', '手动点击仍应正常播报。', { auto: false }), true);
    assert.deepEqual(completedChunks, ['手动点击仍应正常播报。']);
    completedChunks.length = 0;
    const tolerant = createTtsPlayer({
      getMode: () => 'local',
      fetchAudio: async text => {
        if (text.includes('坏文件')) throw new Error('不支持此段');
        return Object.assign(new Blob([text]), { _label: text });
      }
    });
    const table = '| 名称 | 数字 |\n| --- | --- |\n| 表内文本 | 123 |';
    assert.equal(await tolerant.enqueue('mixed', '开头。\n' + table + '\n' + '坏文件。'.repeat(25) + '最后一句。'.repeat(25)), true);
    assert.ok(completedChunks.join('').includes('最后一句'));
    assert.ok(!completedChunks.join('').includes('表内文本'));
    assert.equal(isolatedPlayer.queueLength(), 0);
  } finally {
    for (const timer of activeTimers) clearTimeout(timer);
    globalThis.Audio = prevAudio;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  }
});

test('Android system TTS reports missing voices, preserves queue order, and cancels only its current utterance', async t => {
  const previous = globalThis.moraiNativeTts;
  const messages = [];
  const bridge = new EventTarget();
  bridge.postMessage = data => messages.push(JSON.parse(data));
  bridge.reply = (id, result, error) => bridge.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ id, result, error })
  }));
  globalThis.moraiNativeTts = bridge;
  t.after(() => {
    if (previous === undefined) delete globalThis.moraiNativeTts;
    else globalThis.moraiNativeTts = previous;
  });

  const errors = [];
  const player = createTtsPlayer({ getSpeed: () => 1.25, onError: message => errors.push(message) });
  const first = player.enqueue('first', '第一条。');
  const second = player.enqueue('second', '第二条。', { auto: true });
  const firstCall = messages[0];
  assert.equal(firstCall.action, 'speak');
  assert.equal(firstCall.text, '第一条。');
  assert.equal(firstCall.speed, 1.25);
  assert.equal(firstCall.prompt, true);
  assert.equal(messages.length, 1);

  const missing = '请在 Android 文字转语音设置中安装离线中文音色，再试一次。';
  bridge.reply(firstCall.id, 'missing', missing);
  assert.equal(await first, false);
  assert.deepEqual(errors, [missing]);
  const secondCall = messages[1];
  assert.equal(secondCall.text, '第二条。');
  assert.equal(secondCall.prompt, false);

  const third = player.enqueue('third', '第三条。');
  assert.equal(player.skipActive(), true);
  assert.deepEqual(messages[2], { action: 'cancel', id: secondCall.id });
  assert.equal(await second, false);
  const thirdCall = messages[3];
  assert.equal(thirdCall.text, '第三条。');
  bridge.reply(secondCall.id, 'done');
  assert.equal(player.activeId(), 'third');
  bridge.reply(thirdCall.id, 'done');
  assert.equal(await third, true);
  assert.deepEqual(errors, [missing]);

  const longText = '中'.repeat(219) + '𠀀。';
  const longSpeech = speakAndroidText(longText, 1);
  assert.equal(messages[4].text, '中'.repeat(219));
  bridge.reply(messages[4].id, 'done');
  await Promise.resolve();
  assert.equal(messages[5].text, '𠀀。');
  bridge.reply(messages[5].id, 'done');
  await longSpeech;
});

test('Azure Speech official TTS validates config, escapes SSML, resolves global/China endpoints, and synthesizes MP3', async () => {
  assert.equal(azureTtsEndpointUrl('eastasia'), 'https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1');
  assert.equal(azureTtsEndpointUrl('chinaeast2'), 'https://chinaeast2.tts.speech.azure.cn/cognitiveservices/v1');
  assert.throws(() => azureTtsEndpointUrl('bad region!'), /有效/);
  assert.ok(azureTtsVoices.some(v => v.id === 'zh-CN-XiaoxiaoNeural'));
  assert.ok(azureTtsVoices.some(v => v.id === 'zh-CN-YunxiNeural'));
  assert.ok(azureTtsVoices.some(v => v.id === 'zh-CN-Xiaoxiao:DragonHDFlashLatestNeural'));
  assert.ok(azureTtsVoices.some(v => v.id === 'zh-CN-Yunfan:DragonHDLatestNeural'));

  assert.throws(() => normalizeTtsConfig({ mode: 'azure', azureRegion: 'eastasia', azureKey: '' }), /Azure Speech Key/);
  const cfg = normalizeTtsConfig({
    mode: 'azure',
    azureRegion: 'EastAsia',
    azureKey: 'az-secret-key-123456',
    azureVoice: 'zh-CN-YunxiNeural',
    speed: 1.15
  });
  assert.equal(cfg.mode, 'azure');
  assert.equal(cfg.azureRegion, 'eastasia');
  assert.equal(cfg.azureVoice, 'zh-CN-YunxiNeural');

  // Empty azureKey preserves existing stored key; clearAzureKey wipes it.
  const kept = normalizeTtsConfig({ mode: 'azure', azureRegion: 'southeastasia', azureKey: '' }, cfg);
  assert.equal(kept.azureKey, 'az-secret-key-123456');
  const pub = publicTtsConfig(kept, null, null);
  assert.equal(pub.hasAzureKey, true);
  assert.doesNotMatch(pub.azureKeyPreview, /123456/);
  const cleared = normalizeTtsConfig({ mode: 'browser', clearAzureKey: true }, kept);
  assert.equal(cleared.azureKey, '');

  const ssml = buildAzureSsml('A < B & "C"', { voice: 'zh-CN-XiaoxiaoNeural', speed: 1.15 });
  assert.match(ssml, /xml:lang="zh-CN"/);
  assert.match(ssml, /name="zh-CN-XiaoxiaoNeural"/);
  assert.match(ssml, /rate="\+15%"/);
  assert.match(ssml, /A &lt; B &amp; &quot;C&quot;/);

  const calls = [];
  const audio = await synthesizeAzureTts('你好，晓晓语音测试！', cfg, undefined, {
    fetchImpl: async (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body });
      return new Response(new Uint8Array([0x49, 0x44, 0x33, 0x04]), {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' }
      });
    }
  });
  assert.equal(calls[0].url, 'https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1');
  assert.equal(calls[0].headers['Ocp-Apim-Subscription-Key'], 'az-secret-key-123456');
  assert.equal(calls[0].headers['Content-Type'], 'application/ssml+xml');
  assert.equal(calls[0].headers['X-Microsoft-OutputFormat'], 'audio-24khz-48kbitrate-mono-mp3');
  assert.match(calls[0].body, /zh-CN-YunxiNeural/);
  assert.equal(audio.contentType, 'audio/mpeg');
  assert.equal(audio.buffer.byteLength, 4);

  await assert.rejects(
    () => synthesizeAzureTts('测试', cfg, undefined, {
      fetchImpl: async () => new Response('Unauthorized', { status: 401 })
    }),
    /密钥与所属区域匹配/
  );
  await assert.rejects(
    () => synthesizeAzureTts('测试', cfg, undefined, {
      fetchImpl: async () => new Response('Too Many Requests', { status: 429 })
    }),
    /50 万字符/
  );
});

test('selectAutoSpeakReplies never replays history when entering idle or in-progress conversations', () => {
  const row = (turnId, status, text, { saved = true, phase } = {}) => ({
    turn: { id: turnId, status, saved },
    items: [{ id: `${turnId}:msg`, turnId, kind: 'agentMessage', text, ...(phase ? { phase } : {}) }]
  });

  // Scenario 1: Enter an IN-PROGRESS conversation where snapshot 1 is empty (waiting for CDP),
  // snapshot 2 hydrates 3 historical replies + 1 streaming turn, and snapshot 3 completes the streaming turn.
  const t0 = 10_000;
  const activeTracker = createAutoSpeakTracker(t0);
  assert.deepEqual(
    selectAutoSpeakReplies(activeTracker, { connection: 'live', active: true, allRows: [], now: t0 + 100 }),
    []
  );
  const hist = [
    row('t1', 'completed', '历史回复一'),
    row('t2', 'completed', '历史回复二'),
    row('t3', 'completed', '历史回复三')
  ];
  const streaming = row('t4', 'inProgress', '正在生成中…', { saved: false });
  assert.deepEqual(
    selectAutoSpeakReplies(activeTracker, { connection: 'live', active: true, allRows: [...hist, streaming], now: t0 + 400 }),
    []
  );
  const finished = row('t4', 'completed', '新生成的第四条完整回复', { saved: true });
  const spoken = selectAutoSpeakReplies(activeTracker, {
    connection: 'live',
    active: false,
    allRows: [...hist, finished],
    now: t0 + 5000
  });
  assert.deepEqual(spoken.map(x => x.text), ['新生成的第四条完整回复']);

  // Scenario 2: Enter an IN-PROGRESS conversation where ONLY the streaming turn arrives first,
  // then 3 historical replies hydrate 400ms later (must NOT speak any of the 3 historical replies!),
  // then the streaming turn finishes (must speak ONLY the streaming turn!).
  const lateTracker = createAutoSpeakTracker(t0);
  assert.deepEqual(
    selectAutoSpeakReplies(lateTracker, { connection: 'live', active: true, allRows: [streaming], now: t0 + 100 }),
    []
  );
  assert.deepEqual(
    selectAutoSpeakReplies(lateTracker, { connection: 'live', active: true, allRows: [...hist, streaming], now: t0 + 500 }),
    []
  );
  const lateSpoken = selectAutoSpeakReplies(lateTracker, {
    connection: 'live',
    active: false,
    allRows: [...hist, finished],
    now: t0 + 6000
  });
  assert.deepEqual(lateSpoken.map(x => x.text), ['新生成的第四条完整回复']);

  // Scenario 3: Enter an IDLE conversation where snapshot 1 is empty and snapshot 2 hydrates 3 historical replies.
  const idleTracker = createAutoSpeakTracker(t0);
  assert.deepEqual(
    selectAutoSpeakReplies(idleTracker, { connection: 'live', active: false, allRows: [], now: t0 + 50 }),
    []
  );
  assert.deepEqual(
    selectAutoSpeakReplies(idleTracker, { connection: 'live', active: false, allRows: hist, now: t0 + 300 }),
    []
  );
  // Then user sends a new prompt and gets a new reply -> must speak ONLY that new reply!
  idleTracker.pendingPrompt = { text: '用户新发', baseUserIds: [] };
  const newTurn = row('t5', 'completed', '用户新发后的回复');
  newTurn.items.unshift({ id: 'u5', kind: 'userMessage', text: '用户新发' });
  const userNewReply = selectAutoSpeakReplies(idleTracker, {
    connection: 'live',
    active: false,
    allRows: [...hist, newTurn],
    now: t0 + 5000
  });
  assert.deepEqual(userNewReply.map(x => x.text), ['用户新发后的回复']);

  // Scenario 4: Codex multi-reply conversation (commentary -> tool -> commentary -> streaming final_answer -> completed)
  // Subsequent replies must ALL enter the queue in chronological order without premature partial reads.
  const codexTracker = createAutoSpeakTracker(t0);
  assert.deepEqual(
    selectAutoSpeakReplies(codexTracker, { connection: 'live', active: false, allRows: hist, now: t0 + 100 }),
    []
  );
  // Turn 6 starts streaming commentary 1 (still last item -> do not read yet)
  const turn6StreamingC1 = {
    turn: { id: 't6', status: 'inProgress', saved: false },
    items: [
      { id: 't6:u', turnId: 't6', kind: 'userMessage', text: '帮我查一下' },
      { id: 't6:c1', turnId: 't6', kind: 'agentMessage', phase: 'commentary', text: '我先检查' }
    ]
  };
  assert.deepEqual(
    selectAutoSpeakReplies(codexTracker, { connection: 'live', active: true, allRows: [...hist, turn6StreamingC1], now: t0 + 500 }),
    []
  );
  // Tool call starts after commentary 1 -> commentary 1 is now finalized and must enqueue!
  const turn6AfterTool = {
    turn: { id: 't6', status: 'inProgress', saved: false },
    items: [
      { id: 't6:u', turnId: 't6', kind: 'userMessage', text: '帮我查一下' },
      { id: 't6:c1', turnId: 't6', kind: 'agentMessage', phase: 'commentary', text: '我先检查一下配置文件。' },
      { id: 't6:cmd', turnId: 't6', kind: 'commandExecution', text: 'dir' }
    ]
  };
  assert.deepEqual(
    selectAutoSpeakReplies(codexTracker, { connection: 'live', active: true, allRows: [...hist, turn6AfterTool], now: t0 + 800 }).map(x => x.text),
    ['我先检查一下配置文件。']
  );
  // Final answer starts streaming (even with phase: final_answer, it's still last item in inProgress turn -> wait until complete!)
  const turn6StreamingFinal = {
    turn: { id: 't6', status: 'inProgress', saved: false },
    items: [
      ...turn6AfterTool.items,
      { id: 't6:c2', turnId: 't6', kind: 'agentMessage', phase: 'commentary', text: '已找到问题并开始修复。' },
      { id: 't6:f', turnId: 't6', kind: 'agentMessage', phase: 'final_answer', text: '修复' }
    ]
  };
  // commentary 2 is now followed by final_answer, so commentary 2 enqueues while final_answer waits until complete!
  assert.deepEqual(
    selectAutoSpeakReplies(codexTracker, { connection: 'live', active: true, allRows: [...hist, turn6StreamingFinal], now: t0 + 1200 }).map(x => x.text),
    ['已找到问题并开始修复。']
  );
  // Turn 6 completes -> full final_answer enqueues behind commentary 1 and commentary 2!
  const turn6Completed = {
    turn: { id: 't6', status: 'completed', saved: true },
    items: [
      ...turn6AfterTool.items,
      { id: 't6:c2', turnId: 't6', kind: 'agentMessage', phase: 'commentary', text: '已找到问题并开始修复。' },
      { id: 't6:f', turnId: 't6', kind: 'agentMessage', phase: 'final_answer', text: '修复已完成，全部测试通过。' }
    ]
  };
  assert.deepEqual(
    selectAutoSpeakReplies(codexTracker, { connection: 'live', active: false, allRows: [...hist, turn6Completed], now: t0 + 1800 }).map(x => x.text),
    ['修复已完成，全部测试通过。']
  );

  // Scenario 5 (Regression): Switching back to Codex CDP where initial live DOM snapshot has only the last reply
  // under a synthetic desktop turn ID, and 4 seconds later (> graceMs) refreshSavedHistory backfills 48 historical
  // replies across 8 saved turns with real rollout UUIDs. Must NOT replay any of the 48 historical replies!
  const switchBackTracker = createAutoSpeakTracker(t0);
  const domTail = {
    turn: { id: 'desktop-turn-last', status: 'completed', saved: false },
    items: [
      { id: 'dom-u', turnId: 'desktop-turn-last', kind: 'userMessage', text: '最后一个问题' },
      { id: 'dom-a', turnId: 'desktop-turn-last', kind: 'agentMessage', phase: 'final_answer', text: '第48条历史回复内容' }
    ]
  };
  assert.deepEqual(
    selectAutoSpeakReplies(switchBackTracker, { connection: 'live', active: false, allRows: [domTail], now: t0 + 100 }),
    []
  );
  // Build 8 saved turns x 6 replies = 48 historical replies, ending with the matching tail text under a saved UUID.
  const saved48Rows = [];
  let msgNum = 1;
  for (let t = 1; t <= 8; t++) {
    const items = [{ id: `u-${t}`, turnId: `rollout-uuid-${t}`, kind: 'userMessage', text: `问题${t}` }];
    for (let m = 0; m < 6; m++) {
      items.push({
        id: `a-${msgNum}`,
        turnId: `rollout-uuid-${t}`,
        kind: 'agentMessage',
        phase: m === 5 ? 'final_answer' : 'commentary',
        text: `第${msgNum}条历史回复内容`
      });
      msgNum++;
    }
    saved48Rows.push({ turn: { id: `rollout-uuid-${t}`, status: 'completed', saved: true }, items });
  }
  assert.deepEqual(
    selectAutoSpeakReplies(switchBackTracker, { connection: 'live', active: false, allRows: saved48Rows, now: t0 + 4000 }),
    []
  );
  // A subsequent genuinely new reply in Turn 9 must still speak normally!
  const turn9 = row('rollout-uuid-9', 'completed', '切回后新生成的第49条回复', { saved: false });
  assert.deepEqual(
    selectAutoSpeakReplies(switchBackTracker, { connection: 'live', active: false, allRows: [...saved48Rows, turn9], now: t0 + 5000 }).map(x => x.text),
    ['切回后新生成的第49条回复']
  );

  // Scenario 6: Even if saved history arrives when anchor does not match at all, never dump earlier turns into queue.
  const lostAnchorTracker = createAutoSpeakTracker(t0);
  assert.deepEqual(
    selectAutoSpeakReplies(lostAnchorTracker, {
      connection: 'live',
      active: false,
      allRows: [row('ephemeral-0', 'completed', '临时预览片段', { saved: false })],
      now: t0 + 50
    }),
    []
  );
  assert.deepEqual(
    selectAutoSpeakReplies(lostAnchorTracker, {
      connection: 'live',
      active: false,
      allRows: saved48Rows,
      now: t0 + 5000
    }),
    []
  );
});

test('自动朗读等待本次提问，忽略发送期间补齐、换 ID 和滞后返回的旧回复', () => {
  const tracker = createAutoSpeakTracker();
  const read = (allRows, active = false) =>
    selectAutoSpeakReplies(tracker, { connection: 'live', allRows, active }).map(entry => entry.text);
  const turn = (id, prompt, reply, saved = true) => ({
    turn: { id, saved, status: reply ? 'completed' : 'inProgress' },
    items: [
      { kind: 'userMessage', id: id + '-user', text: prompt },
      ...(reply ? [{ kind: 'agentMessage', id: id + '-reply', text: reply }] : [])
    ]
  });
  const old = turn('desktop', '上一问', '上次的预览', false);
  const backfill = turn('saved', '上一问', '上次的完整回答');
  const prompt = turn('live', '新问题', '', false);
  const final = turn('new', '新问题', '这才是新回复');
  assert.deepEqual(read([old]), []);
  tracker.pendingPrompt = { text: '新问题', baseUserIds: ['desktop-user'] };
  assert.deepEqual(read([old, turn('desktop-rebuilt', '上一问', '上次的完整回答。', false)], true), []);
  assert.deepEqual(read([backfill, prompt], true), []);
  assert.deepEqual(read([turn('other-id', '上一问', '上次的完整回答（已保存）')]), []);
  assert.deepEqual(read([backfill, final]), ['这才是新回复']);
  assert.deepEqual(read([backfill, final]), []);
  assert.ok(!tracker.pendingPrompt);
  assert.deepEqual(read([turn('restored', '历史提问', '丢失锚点后的历史回复')]), []);
});

test('自动朗读只处理最后一条已发送提问之后的回复，排队不提前结束朗读段落', () => {
  const tracker = createAutoSpeakTracker();
  const read = (...allRows) =>
    selectAutoSpeakReplies(tracker, { connection: 'live', active: true, allRows }).map(entry => entry.text);
  const user = (id, text) => ({ kind: 'userMessage', id, text });
  const reply = (id, text) => ({ kind: 'agentMessage', id, text });
  const current = {
    turn: { id: 'current', status: 'inProgress' },
    items: [user('q1', '第一问'), reply('a1', '原来的半句话')]
  };
  const queued = { turn: { id: 'queued', status: 'pending', queued: true }, items: [user('q2', '第二问')] };
  assert.deepEqual(read(current), []);
  assert.deepEqual(read(current, queued), []);
  const steer = {
    turn: current.turn,
    items: [current.items[0], reply('a1', '之前的完整回答'), user('q2', '第二问')]
  };
  assert.deepEqual(read(steer), []);
  const afterTool = { turn: current.turn, items: [...steer.items, reply('a2', '正在检查'), { kind: 'tool' }] };
  assert.deepEqual(read(afterTool), ['正在检查']);
  const next = {
    turn: { id: 'next', status: 'completed' },
    items: [user('q3', '第三问'), reply('a3', '第三问的回答')]
  };
  assert.deepEqual(read({ ...afterTool, items: [...afterTool.items, reply('late', '迟到的第二问回答')] }, next), ['第三问的回答']);
});

test('首条提问的回复随历史记录一次到达时仅朗读新回复，同一句回答可在新一轮再次朗读', () => {
  const tracker = createAutoSpeakTracker();
  const read = allRows => selectAutoSpeakReplies(tracker, { connection: 'live', allRows }).map(entry => entry.id);
  const row = id => ({
    turn: { id, status: 'completed', saved: true },
    items: [
      { kind: 'userMessage', id: 'u' + id, text: '准备好了吗' },
      { kind: 'agentMessage', id: 'a' + id, text: '准备好了。' }
    ]
  });
  assert.deepEqual(read([]), []);
  tracker.pendingPrompt = { text: '准备好了吗', baseUserIds: [] };
  assert.deepEqual(read([row(1), row(2)]), ['a2']);
  tracker.pendingPrompt = { text: '准备好了吗', baseUserIds: ['u1', 'u2'] };
  assert.deepEqual(read([row(1), row(2)]), []);
  assert.deepEqual(read([row(1), row(2), row(3)]), ['a3']);
  assert.deepEqual(read([row(1), row(2), row(3)]), []);
});

test('语音等待在发送中断或失败后结束，不读半截内容也不挡住后续回复', () => {
  for (const status of ['failed', 'interrupted']) {
    const tracker = createAutoSpeakTracker();
    const read = (rows, active = false) => selectAutoSpeakReplies(tracker, {
      connection: 'live', allRows: rows, active
    }).map(entry => entry.text);
    const aborted = {
      turn: { id: 'aborted', saved: true, status },
      items: [
        { id: 'q', kind: 'userMessage', text: '失败的问题' },
        { id: 'partial', kind: 'agentMessage', text: '未完成的回答' }
      ]
    };
    assert.deepEqual(read([]), []);
    tracker.pendingPrompt = { text: '失败的问题', baseUserIds: [] };
    assert.deepEqual(read([aborted]), []);
    assert.ok(!tracker.pendingPrompt);
    const next = {
      turn: { id: 'next', status: 'completed' },
      items: [{ id: 'q2', kind: 'userMessage', text: '新问题' }, { id: 'a2', kind: 'agentMessage', text: '新的回复' }]
    };
    assert.deepEqual(read([aborted, next]), ['新的回复']);
  }
});

test('desktop speech keeps a single media session across chunks and releases it on stop', async t => {
  const actions = new Map();
  const media = { setActionHandler: (key, fn) => actions.set(key, fn) };
  const original = Object.getOwnPropertyDescriptor(navigator, 'mediaSession');
  const oldAudio = globalThis.Audio;
  const elements = [];
  Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: media });
  t.after(() => {
    if (original) Object.defineProperty(navigator, 'mediaSession', original);
    else delete navigator.mediaSession;
    globalThis.Audio = oldAudio;
  });
  globalThis.Audio = class extends EventTarget {
    constructor() { super(); elements.push(this); }
    play() { this.paused = false; this.plays = (this.plays || 0) + 1; return Promise.resolve(); }
    pause() { this.paused = true; }
  };
  const player = createTtsPlayer({
    backgroundPlayback: true, getMode: () => 'local', canPlayAuto: async () => true,
    fetchAudio: async text => new Blob([text])
  });
  const playing = player.enqueue('reply', 'A'.repeat(90) + '!' + 'B'.repeat(90), { auto: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(media.playbackState, 'playing');
  const audio = elements[0];
  actions.get('pause')();
  assert.equal(audio.paused, true);
  assert.equal(media.playbackState, 'paused');
  actions.get('play')();
  assert.equal(audio.paused, false);
  audio.dispatchEvent(new Event('ended'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements.length, 1);
  assert.equal(audio.plays, 3);
  actions.get('stop')();
  assert.equal(await playing, false);
  assert.equal(media.playbackState, 'none');
  assert.equal(actions.get('play'), null);
});

test('desktop speech that finishes synthesizing in the background uses Web Audio and cancels cleanly', async t => {
  const original = globalThis.AudioContext;
  const contexts = [];
  const sources = [];
  t.after(() => { globalThis.AudioContext = original; });
  globalThis.AudioContext = class {
    constructor() { this.state = 'running'; contexts.push(this); }
    async decodeAudioData(bytes) { return bytes; }
    createBufferSource() {
      return {
        connect() {}, disconnect() {}, start() { sources.push(this); },
        stop() { this.stopped = true; }
      };
    }
    async close() { this.state = 'closed'; }
  };
  const player = createTtsPlayer({
    backgroundPlayback: true, getMode: () => 'cloud',
    fetchAudio: async text => new Blob([text])
  });
  const playing = player.enqueue('reply', 'A'.repeat(90) + '!' + 'B'.repeat(90));
  await new Promise(resolve => setImmediate(resolve));
  sources[0].onended();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(contexts.length, 1);
  assert.equal(sources.length, 2);
  player.stop();
  assert.equal(await playing, false);
  assert.equal(sources[1].stopped, true);
  assert.equal(contexts[0].state, 'closed');
});

test('等待译文时移除或清空不会误播，后续回复仍按顺序合成', async t => {
  const spoken = [];
  const player = createTtsPlayer({
    getMode: () => 'cloud',
    fetchAudio(text) { spoken.push(text); return new Promise(() => {}); }
  });
  t.after(() => player.stop());
  const delayed = Promise.withResolvers();
  const first = player.enqueue('a', 'First.', { getTranslation: () => delayed.promise });
  const next = player.enqueue('b', 'Second.', { getTranslation: async () => '**第二条。**' });
  assert.deepEqual(spoken, []);
  player.skipActive();
  assert.equal(await first, false);
  assert.deepEqual(spoken, ['第二条。']);
  assert.equal(player.playlist()[0].preview, '第二条。');
  const last = player.enqueue('c', 'Third.', { getTranslation: () => delayed.promise });
  player.skipActive();
  assert.equal(await next, false);
  player.stop();
  delayed.resolve('不要播放。');
  assert.equal(await last, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(spoken, ['第二条。']);
  assert.deepEqual(player.playlist(), []);
});

test('reading list holds a pending audio request while paused, discards stale responses, and keeps replay order', async t => {
  const original = globalThis.Audio;
  const audio = [];
  globalThis.Audio = class extends EventTarget {
    constructor() { super(); audio.push(this); }
    play() { this.paused = false; return Promise.resolve(); }
    pause() { this.paused = true; }
  };
  const pending = [];
  const player = createTtsPlayer({
    getMode: () => 'cloud',
    fetchAudio: (text, speed, signal) => new Promise(resolve => {
      pending.push({ text, signal, finish: () => resolve(new Blob([text])) });
    })
  });
  t.after(() => {
    player.stop();
    if (original === undefined) delete globalThis.Audio;
    else globalThis.Audio = original;
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const origin = { threadId: 'alpha', messageId: 'a' };
  const first = player.enqueue('a', '第一条。', { origin });
  const second = player.enqueue('b', '第二条。');
  const third = player.enqueue('c', '第三条。');
  assert.equal(player.pause(), true);
  pending[0].finish();
  await tick();
  assert.equal(audio.length, 0);
  assert.equal(player.playlist()[0].origin, origin);
  assert.deepEqual(player.playlist().map(item => item.status), ['paused', 'queued', 'queued']);
  assert.equal(player.remove('a'), true);
  assert.equal(await first, false);
  assert.equal(player.isPaused(), true);
  assert.equal(player.activeId(), 'b');
  assert.equal(pending.length, 1);
  assert.equal(player.playFrom('b'), true);
  assert.equal(pending[1].text, '第二条。');
  assert.equal(player.playFrom('c'), true);
  assert.equal(await second, false);
  assert.equal(pending[1].signal.aborted, true);
  pending[1].finish();
  pending[2].finish();
  await tick();
  assert.equal(audio.length, 1);
  assert.deepEqual(player.playlist().map(item => item.status), ['skipped', 'playing']);
  audio[0].dispatchEvent(new Event('ended'));
  assert.equal(await third, true);
  assert.equal(player.activeId(), null);
  assert.equal(player.playFrom('b'), true);
  assert.deepEqual(player.queuedIds(), ['c']);
  pending[3].finish();
  await tick();
  audio[1].dispatchEvent(new Event('ended'));
  await tick();
  assert.equal(pending[4].text, '第三条。');
  assert.equal(player.remove('b'), true);
  assert.equal(player.activeId(), 'c');
  player.stop();
  pending[4].finish();
  await tick();
  assert.equal(audio.length, 2);
  assert.deepEqual(player.playlist(), []);
});

test('Android reading resumes at the last range, ignores late callbacks and replays full replies after a jump', async t => {
  const before = globalThis.moraiNativeTts;
  const bridge = new EventTarget();
  const calls = [];
  bridge.postMessage = message => calls.push(JSON.parse(message));
  const reply = (call, result, start) => bridge.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ id: call.id, result, start })
  }));
  globalThis.moraiNativeTts = bridge;
  const player = createTtsPlayer();
  t.after(() => {
    player.stop();
    if (before === undefined) delete globalThis.moraiNativeTts;
    else globalThis.moraiNativeTts = before;
  });
  const first = player.enqueue('first', '第一条。');
  const second = player.enqueue('second', '下一条从这里继续读。');
  reply(calls[0], 'done');
  assert.equal(await first, true);
  assert.equal(calls[1].reportRange, true);
  reply(calls[1], 'range', 4);
  player.pause();
  assert.deepEqual(calls[2], { action: 'cancel', id: calls[1].id });
  reply(calls[1], 'done');
  player.resume();
  assert.equal(calls[3].text, '这里继续读。');
  reply(calls[3], 'range', 2);
  player.pause();
  player.resume();
  assert.equal(calls[5].text, '继续读。');
  player.pause();
  player.playFrom('first');
  assert.equal(calls[7].text, '第一条。');
  reply(calls[7], 'done');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[8].text, '下一条从这里继续读。');
  // Older voices report no range. A background cancellation keeps the current segment paused.
  reply(calls[8], 'cancelled');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(player.isPaused(), true);
  player.resume();
  assert.equal(calls[9].text, calls[8].text);
  reply(calls[9], 'done');
  assert.equal(await second, true);
  assert.deepEqual(player.playlist().map(entry => entry.status), ['played', 'played']);
});

test('the reading list bounds completed history without dropping upcoming replies', async t => {
  const player = createTtsPlayer({ getMode: () => 'local', fetchAudio: () => new Promise(() => {}) });
  t.after(() => player.stop());
  const pending = Array.from({ length: 65 }, (_, i) => player.enqueue(String(i), '回复 ' + i));
  player.playFrom('60');
  assert.equal(player.playlist().length, 55);
  assert.equal(player.playlist()[0].id, '10');
  assert.deepEqual(player.queuedIds(), ['61', '62', '63', '64']);
  assert.equal(player.playFrom('0'), false);
  player.stop();
  assert.equal((await Promise.all(pending)).every(value => !value), true);
});
