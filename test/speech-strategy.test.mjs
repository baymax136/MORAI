import assert from 'node:assert/strict';
import test from 'node:test';
import { hostLabel, hostPreset, hostRoute, phonePreset, voiceOverrides } from '../public/speech-strategy.js';
import { allowsCloudRefine, allowsVoice3Terms, canPolishSpeech, normalizeSpeechConfig, publicSpeechConfig } from '../lib/speech-config.mjs';
import { createConfigurationClient } from '../desktop/configuration.mjs';

const windows = { platform: 'win32', installed: true, available: true, gpu: { installed: true } };
const local = { mode: 'local-stream', localModel: 'paraformer-zh-en' };
const packages = { models: ['paraformer-zh-en', 'zipformer-zh-en'].map(id => ({ id, installed: true })),
  installedExtras: ['sensevoice', 'qwen3', 'silero'] };

test('保留旧版自动选择，但 CPU、轻量、禁用与云端配置不会被 Voice 3.0 抢占', () => {
  const engine = args => hostRoute({ ...local, ...args }, windows).engine;
  assert.equal(engine({}), 'voice3');
  assert.equal(engine({ localEngine: 'cpu' }), 'cpu');
  assert.equal(engine({ localEngine: 'gpu' }), 'gpu');
  assert.equal(engine({ localModel: 'morai-lite' }), 'cpu');
  for (const mode of ['disabled', 'cloud', 'windows-offline']) assert.equal(engine({ mode }), mode);
  for (const localEngine of ['voice3', 'gpu']) {
    for (const platform of ['darwin', 'linux', 'win32']) {
      assert.equal(hostRoute({ ...local, localEngine }, { platform }).engine, 'unavailable');
    }
  }
});

test('按平台选档，CPU 与 Mac 走本地精修，GPU 实际可用时才走 Voice 3.0 或独立精修', () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    for (const available of [false, true]) for (const installed of [false, true]) {
      const environment = { platform, available, gpu: { installed } };
      const route = hostRoute(local, environment);
      const view = { ...local, route, local: packages };
      const plans = ['low', 'medium', 'high'].map(id => hostPreset(id, view));
      const desired = platform !== 'win32' ? 'cpu' : available ? 'voice3' : installed ? 'gpu' : 'cpu';
      assert.deepEqual(plans.map(p => p.config.localEngine), ['cpu', 'cpu', desired]);
      assert.equal(plans[0].config.localModel, 'zipformer-zh-en');
      assert.deepEqual(plans.map(p => p.config.refineMode), ['off', 'sensevoice',
        desired === 'voice3' ? 'off' : desired === 'gpu' ? 'qwen-gpu' : 'qwen3']);
      for (const plan of plans) {
        assert.deepEqual(plan.missing, []);
        const config = normalizeSpeechConfig(plan.config, undefined, platform);
        assert.equal(config.localOnly, true);
        assert.equal(config.enabled || config.polishEnabled, false);
        assert.equal(hostRoute(config, environment).engine, plan.config.localEngine);
        assert.equal(publicSpeechConfig(config, packages, platform).localEngine, plan.config.localEngine);
      }
      assert.equal(hostPreset('high', view, 'cpu').config.refineMode, 'qwen3');
    }
  }
  assert.deepEqual(hostPreset('high', {}).missing, ['下载 Paraformer', '下载 Qwen3-ASR 0.6B']);
});

test('管理员可以独立设置配对端的停顿时间和逐字模式，不接受未支持的设备或任意时长', () => {
  const voice = { ...local, localEngine: 'voice3', voice3Mode: 'exact', voice3SilenceMs: 0,
    localOnly: false, refineMode: 'cloud', polishEnabled: true };
  const config = normalizeSpeechConfig(voice, undefined, 'win32');
  assert.deepEqual(voiceOverrides(config), { mode: 'exact', silenceMs: 0 });
  assert.equal(config.localOnly, true);
  assert.equal(config.refineMode, 'off');
  assert.equal(config.polishEnabled, false);
  assert.deepEqual(voiceOverrides({ voice3Mode: 'inherit', voice3SilenceMs: -1 }), {});
  assert.equal(normalizeSpeechConfig({ ...local, localEngine: 'cpu', refineMode: 'qwen-gpu' }).refineMode, 'off');
  for (const change of [{ localEngine: 'server' }, { voice3Mode: 'ignore' }, { voice3SilenceMs: '2300' },
    { voice3SilenceMs: 20 }, { localEngine: 'gpu', localModel: 'morai-lite' }])
    assert.throws(() => normalizeSpeechConfig({ ...voice, ...change }));
  assert.throws(() => hostPreset('invalid'));
});

test('配对端可单独允许 Voice 3.0 查词，不开放录音、草稿或副机的网络权限', () => {
  const voice = { ...local, localEngine: 'voice3', voice3Mode: 'edit', localOnly: true };
  const normalize = (data, previous) => normalizeSpeechConfig(data, previous, 'win32');
  for (const voice3OnlineTerms of [undefined, false, 'true', 1, null]) {
    assert.equal(allowsVoice3Terms(normalize({ ...voice, voice3OnlineTerms })), false);
  }
  const config = normalize({ ...voice, voice3OnlineTerms: true, localOnly: false, polishEnabled: true, refineMode: 'cloud' });
  assert.equal(config.localOnly, true);
  assert.equal(allowsCloudRefine(config) || canPolishSpeech(config), false);
  assert.equal(allowsVoice3Terms(config), true);
  assert.equal(allowsVoice3Terms(config, { shared: true }), false);
  assert.equal(publicSpeechConfig(normalize(config)).voice3OnlineTerms, true);
  assert.equal(normalize({ voice3SilenceMs: 1200 }, config).voice3OnlineTerms, true);
  assert.equal(normalize({ voice3OnlineTerms: false }, config).voice3OnlineTerms, false);
  assert.equal(normalize(voice, config).voice3OnlineTerms, false);
  const view = { ...config, route: hostRoute(config, windows) };
  assert.equal(hostPreset('high', view).config.voice3OnlineTerms, true);
  assert.equal(hostPreset('low', view, 'voice3').config.voice3OnlineTerms, false);
  for (const change of [{ voice3Mode: 'exact' }, { localEngine: 'cpu' }, { localEngine: 'gpu' },
    { mode: 'windows-offline' }, { localEngine: 'auto', localModel: 'morai-lite' }, { mode: 'disabled' }]) {
    assert.equal(allowsVoice3Terms(normalize({ ...voice, ...change, voice3OnlineTerms: true })), false);
  }
  const legacy = normalize({ ...local, localOnly: false });
  assert.equal(allowsVoice3Terms(legacy, { shared: true }), true);
  assert.equal(allowsVoice3Terms(normalize({ voice3OnlineTerms: false }, legacy)), false);
  assert.equal(allowsVoice3Terms(normalize({ localEngine: 'voice3' }, legacy)), false);
  const auto = normalize({ ...local, localOnly: true, voice3OnlineTerms: true });
  assert.equal(allowsVoice3Terms(auto), true);
  assert.equal(allowsVoice3Terms(auto, { shared: true }), false);
});

test('手机三档独立运行，预设不打开配对、云端或声纹授权', () => {
  const status = { models: ['morai-lite', 'xasr480', 'xasr160', 'sensevoice'].map(id => ({ id, installed: true })) };
  const presets = ['low', 'medium', 'high'].map(id => phonePreset(id, status));
  assert.deepEqual(presets.map(p => p.model), ['morai-lite', 'xasr480', 'xasr480']);
  assert.deepEqual(presets.map(p => p.mode), ['fast', 'fast', 'balanced']);
  assert.ok(presets.every(p => !p.missing && !p.share && !p.speakerCheck));
  assert.equal(phonePreset('low', { models: status.models.slice(1) }).model, 'xasr160');
  assert.equal(phonePreset('high', { models: status.models.slice(0, -1) }).missing, true);
  assert.throws(() => phonePreset('cloud'));
});

test('启动器用本机管理会话切换识别方案，绝不把凭据传给渲染进程', async t => {
  const origin = 'http://127.0.0.1:8787';
  const view = { ...local, local: packages, revision: 'first', apiKey: 'private', route: hostRoute(local, windows) };
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    if (path === '/api/configuration/unlock') return Response.json({}, { headers: { 'set-cookie': 'token=mock' } });
    assert.equal(options.headers.cookie, 'token=mock');
    if (path === '/api/configuration/speech/local') return Response.json({ speech: view });
    assert.equal(path, '/api/configuration/speech');
    writes.push(JSON.parse(options.body));
    return Response.json({ speech: { ...view, ...writes.at(-1), route: hostRoute(writes.at(-1), windows) } });
  });
  const client = createConfigurationClient(() => origin + '/settings#manage=mock');
  const plans = await client.speechPlans();
  assert.equal(plans.plans.length, 3);
  assert.ok(!JSON.stringify(plans).includes('private'));
  await assert.rejects(client.applySpeechPlan('low', 'obsolete'), /刷新/);
  assert.deepEqual(writes, []);
  const next = await client.applySpeechPlan('low', plans.revision);
  assert.ok(next.plans[0].active);
  assert.equal(writes[0].localEngine, 'cpu');
  assert.equal(writes[0].localOnly, true);
  assert.equal(writes[0].apiKey, undefined);
});

test('显式 GPU 三档有差异，加载失败显示 CPU 后备，迁移到 Mac 不自动调用 GPU', () => {
  const gpu = { ...local, localEngine: 'gpu', refineMode: 'qwen-gpu' };
  const route = hostRoute(gpu, { ...windows, gpu: { installed: true, state: 'fallback' } });
  assert.match(hostLabel(route), /CPU 后备/);
  const view = { ...local, route, local: { ...packages, installedExtras: [] } };
  const choices = ['low', 'medium', 'high'].map(id => hostPreset(id, view, 'gpu'));
  assert.equal(new Set(choices.map(c => c.label)).size, 3);
  assert.deepEqual(choices[2].missing, ['下载 Silero']);
  assert.equal(normalizeSpeechConfig({ ...gpu, localEngine: 'auto' }, undefined, 'darwin').refineMode, 'off');
  assert.equal(hostPreset('high', { ...view, localModel: 'morai-lite' }, 'voice3').config.localModel, 'paraformer-zh-en');
});
