import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright-core';

const executablePath = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);

async function fixture(t, mockClient = '') {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route('https://mobile.test/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<button id="voice"></button><textarea></textarea>' });
    if (path === '/relay-client.mjs' && mockClient) return route.fulfill({ contentType: 'text/javascript', body: mockClient });
    if (path === '/vendor/marked.js' || path === '/vendor/dompurify.js') {
      const name = path === '/vendor/marked.js' ? 'marked' : 'dompurify';
      return route.fulfill({ contentType: 'text/javascript', path: fileURLToPath(import.meta.resolve(name)) });
    }
    const dir = path.endsWith('.mjs') ? 'lib' : 'public';
    return route.fulfill({ path: fileURLToPath(new URL('../' + dir + path, import.meta.url)) });
  });
  await page.goto('https://mobile.test/');
  return page;
}

test('安卓首页按直连电脑订阅动态，断线仅补查对应电脑，隐藏后释放连接', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  await page.addScriptTag({ path: fileURLToPath(new URL('../mobile/android-start.js', import.meta.url)) });
  await page.evaluate(async () => {
    const { installConversationActivity } = await import('/conversation-activity.js');
    const origins = ['http://192.168.1.12', 'http://192.168.1.13'];
    const listeners = new Map(), streams = new Map();
    const counts = window.counts = [0, 0];
    const summary = (id, status) => ({ events: true, machine: { id }, agents: [
      { id: 'codex', label: 'Codex', threads: status ? [{ id: 'same', status }] : [] }
    ] });
    window.Capacitor = {
      addListener(_, key, fn) {
        listeners.set(key, fn);
        return { remove: () => listeners.delete(key) };
      },
      async nativePromise(_, method, { origin, id }) {
        if (method === 'stopDirectActivity') {
          streams.get(origin)?.end();
          streams.delete(origin);
        } else if (id) {
          return new Promise(end => streams.set(origin, { end, push: listeners.get('activity:' + id) }));
        } else {
          counts[origins.indexOf(origin)]++;
          return { status: 200, data: summary(origin, 'running') };
        }
      }
    };
    window.streamCount = () => [streams.size, listeners.size];
    window.update = () => {
      streams.get(origins[1]).push({ data: JSON.stringify(summary(origins[1])) });
      streams.get(origins[0]).end();
    };
    const center = installConversationActivity({ trigger: document.querySelector('button'), relay: { active: false },
      currentMachine: () => null, acknowledged: new Map(), machines: { savedMachines: () => origins.map(origin => ({ origin })) } });
    center.start();
  });
  await page.waitForFunction(() => streamCount()[0] === 2);
  assert.equal(await page.locator('.activity-count').innerText(), '2');
  await page.evaluate(() => update());
  await page.waitForFunction(() => counts[0] === 2);
  assert.equal(await page.locator('.activity-count').innerText(), '1');
  assert.deepEqual(await page.evaluate(() => counts), [2, 1]);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.deepEqual(await page.evaluate(() => streamCount()), [0, 0]);
});

test('项目词库开关在配置表单重置、重新打开、刷新和主动关闭时保持本机选择', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  const check = async values => page.evaluate(async values => {
    const { installSpeechTools } = await import('/speech-tools.js');
    const source = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    for (const selector of ['#config-voice', '#config-speech', '#speech-tools', '#speech-restore']) {
      document.body.append(source.querySelector(selector));
    }
    const tools = installSpeechTools(document.querySelector('textarea'),
      () => ({ project: 'local', terms: 'GitHub', thread: 'thread' }), () => {});
    const boxes = ['context', 'bias', 'learning'].map(id => document.querySelector('#speech-use-' + id));
    if (values) boxes.forEach((box, i) => { if (box.checked !== values[i]) box.click(); });
    const form = document.getElementById('config-speech-form');
    document.querySelector('#config-speech-key').value = 'test-only';
    form.reset();
    form.reset();
    return [boxes.map(box => box.checked), tools.begin().context?.thread || null, document.querySelector('#config-speech-key').value];
  }, values);
  for (const values of [[false, true, true], [true, false, false]]) {
    const expected = [values, values[1] ? 'thread' : null, ''];
    assert.deepEqual(await check(values), expected);
    await page.reload();
    assert.deepEqual(await check(null), expected);
    await page.reload();
  }
});

test('语音实时上屏只跟随输入框末行，保留手动滚动、选区、焦点和页面位置', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addStyleTag({ url: '/app.css' });
  const result = await page.evaluate(async () => {
    const { createLiveRangeInserter } = await import('/voice.js');
    const { writeSpeechRange } = await import('/speech-tools.js');
    document.body.innerHTML = '<div class="composer" style="width:340px"><textarea rows="2"></textarea><button id="mic">录音</button></div>';
    const input = document.querySelector('textarea');
    input.addEventListener('input', () => { input.style.height = '0px'; input.style.height = input.scrollHeight + 'px'; });
    document.querySelector('button').focus();
    const pageTop = window.scrollY;
    const writer = createLiveRangeInserter(input);
    const gap = () => input.scrollHeight - input.scrollTop - input.clientHeight;
    writer.partial('连续朗读一句很长的话。'.repeat(54));
    const overflow = input.scrollHeight > input.clientHeight;
    const first = gap();
    input.scrollTop = 46;
    writer.commit('连续朗读一句很长的话。'.repeat(56));
    const manual = input.scrollTop;
    input.scrollTop = input.scrollHeight;
    writer.commit('停顿以后继续说话。'.repeat(8));
    writeSpeechRange(input, '纠正前面的错字。'.repeat(4), 0, 4, true);
    await new Promise(resolve => requestAnimationFrame(resolve));
    const last = gap(), caret = input.selectionEnd === input.value.length;
    input.scrollTop = 60;
    input.setSelectionRange(2, 4);
    writer.reanchor();
    writer.commit('中间插入');
    return { overflow, first, manual, last, caret, middle: input.scrollTop, focus: document.activeElement.id, page: window.scrollY - pageTop };
  });
  assert.deepEqual(result, { overflow: true, first: 0, manual: 46, last: 0, caret: true, middle: 60, focus: 'mic', page: 0 });
});

test('安卓默认跟随配对电脑的 Voice 3.0 能力，切换电脑不改写本机听写偏好', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    const { installPhoneSpeech } = await import('/phone-speech.js');
    const html = await (await fetch('/index.html')).text();
    const changes = [];
    let enabled = false;
    const open = prefs => {
      document.getElementById('phone-speech')?.remove();
      document.body.append(new DOMParser().parseFromString(html, 'text/html').querySelector('#phone-speech'));
      return installPhoneSpeech({
        android: {
          async speechModels() { return { models: [] }; },
          async dictationAvailable() { return true; },
          listenLocal() { changes.push('listen'); },
          allowDictation() { changes.push('permission'); }
        },
        getMachine: () => enabled ? 'new' : 'old', canStream: () => true, useVoice3: () => enabled,
        preference: (key, fallback) => prefs[key] ?? fallback,
        savePreference: key => changes.push(key), cancel() {}, changed() {}
      });
    };
    const label = () => document.querySelector('#phone-speech-mode option:checked').textContent;
    const hint = () => document.getElementById('phone-speech-hint').textContent;
    const phone = open({});
    const original = label();
    enabled = true;
    phone.refreshHost();
    const host = { mode: phone.mode, label: label(), hint: hint() };
    enabled = false;
    phone.refreshHost();
    const restored = label();
    enabled = true;
    const system = open({ 'device-dictation': 'true' });
    system.refreshHost();
    const offline = open({ 'phone-speech-mode': 'fast' });
    offline.refreshHost();
    return { original, host, restored, system: system.mode, offline: offline.mode, note: hint(), changes };
  });
  assert.equal(result.host.mode, 'host');
  assert.match(result.host.label, /配对电脑.*MORAI Voice 3\.0/);
  assert.match(result.host.hint, /Qwen3-ASR 1\.7B.*Qwen3\.5 9B/);
  assert.match(result.host.hint, /联网查词/);
  assert.equal(result.original, result.restored);
  assert.doesNotMatch(result.restored, /Voice 3/);
  assert.equal(result.system, 'system');
  assert.equal(result.offline, 'fast');
  assert.doesNotMatch(result.note, /Qwen3|联网查词/);
  assert.deepEqual(result.changes, []);
});

test('安卓语音偏好允许选择模型，低功耗优先轻量，协同授权只对当前电脑有效', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    const { installPhoneSpeech, choosePhoneModel } = await import('/phone-speech.js');
    const source = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    document.body.append(source.querySelector('#phone-speech'));
    let host = 'one', agree = false;
    const status = { models: ['zipformer', 'paraformer', 'sensevoice'].map(id => ({ id, title: id, installed: true, bytes: 42 })) };
    const android = { listenLocal() {}, allowDictation: async () => true,
      speechModels: async () => status, dictationAvailable: async () => false };
    const saved = new Map();
    const control = installPhoneSpeech({ android, getMachine: () => host, canStream: () => true, cancel() {}, changed() {},
      preference: (key, value) => saved.get(key) ?? value, savePreference: (key, value) => saved.set(key, value) });
    window.confirm = () => agree;
    const field = document.querySelector('#phone-speech-mode');
    field.value = 'paired';
    await field.onchange();
    const denied = (await control.prepare()).share;
    agree = true;
    const request = await control.prepare();
    status.microphoneGranted = true;
    android.allowDictation = () => { throw new Error('不应重复请求已经授予的权限'); };
    const timing = {};
    const again = await control.prepare(timing);
    if (!again.share || !(timing.modelsMs >= 0) || timing.consentMs != null) throw Error('已授权的复核应直接开始');
    android.speechModels = () => { throw Error('长按时不应再次扫描已就绪的模型'); };
    if (!(await control.prepare({}, null, true)).share) throw Error('长按仍需使用已确认的复核授权');
    host = 'two';
    return [saved.get('phone-speech-mode'), denied, request.share, request.canShare(), request.model,
      choosePhoneModel({ ...status, limited: true }, 'auto', 'balanced'), choosePhoneModel(status, 'zipformer', 'paired')];
  });
  assert.deepEqual(result, ['paired', false, true, false, 'paraformer', 'zipformer', 'zipformer']);
});

test('安卓记住复核授权仅匹配当前主机、公钥和传输方式，撤销后即时失效', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  const data = await page.evaluate(async () => {
    const { installPhoneSpeech } = await import('/phone-speech.js');
    const markup = await (await fetch('/index.html')).text();
    let hostId = 'pc1', hostPublicKey = 'key1', accepted = true, count = 0;
    window.__moraiRelay = { getActiveProfile: () => ({hostId,hostPublicKey}) };
    window.confirm = () => { count++; return accepted; };
    const status = { microphoneGranted:true, livePcm:true, models:[{id:'xasr160',installed:true,bytes:1,title:'X-ASR'}]};
    const android = { listenLocal() {}, speechModels:async()=>status, dictationAvailable:async()=>false };
    const start = async () => {
      document.getElementById('phone-speech')?.remove();
      document.body.append(new DOMParser().parseFromString(markup,'text/html').querySelector('#phone-speech'));
      const p=installPhoneSpeech({android, getMachine:()=>hostId, canStream:()=>true, phoneStream:()=>true,
        cancel(){}, changed(){}, savePreference(){throw Error('授权不应同步到其他设备')},
        preference:(k,v)=>k==='phone-speech-mode'?'paired':v});
      await new Promise(resolve=>setTimeout(resolve,10));
      return p;
    };
    let phone=await start();
    const field=()=>document.getElementById('phone-speech-remember');
    const off=!field().checked;
    field().click();
    const before=count;
    const first=await phone.prepare();
    accepted=false;
    phone=await start();
    const loaded=field().checked;
    const second=await phone.prepare();
    const prompts=count;
    hostPublicKey='other';
    const wrongKey=await phone.prepare();
    const invalidated=!first.canShare() && !second.canShare();
    hostPublicKey='key1';
    phone=await start();
    const third=await phone.prepare();
    field().click();
    const revoked=!third.canShare() && !(await phone.prepare()).share;
    return [off,before,first.share,loaded,second.share,prompts,wrongKey.share,invalidated,third.share,revoked];
  });
  assert.deepEqual(data,[true,0,true,true,true,1,false,true,true,true]);
});

test('升级前开启过录音自动保存，升级后只进行授权的实时复核，不再采集或上传测试录音', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    const { installPhoneSpeech, listenOnPhone } = await import('/phone-speech.js');
    const html = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    document.body.append(html.querySelector('#phone-speech'));
    const pair = JSON.stringify(['host', 'key']);
    const optIn = 'morai:phone-speech-test:auto:v1';
    localStorage.setItem(optIn, pair);
    localStorage.setItem('morai:phone-review-grant:v1', JSON.stringify([pair, true]));
    window.__moraiRelay = { getActiveProfile: () => ({hostId: 'host', hostPublicKey: 'key'}) };
    const uploads = [], streamed = [];
    window.fetch = async path => { uploads.push(path); return new Response('{}'); };
    window.confirm = () => false;
    let options, final;
    const android = {
      speechModels: async () => ({microphoneGranted: true, livePcm: true, speechSample: true,
        models: [{id: 'xasr160', installed: true, bytes: 1, title: 'X-ASR'}]}),
      dictationAvailable: async () => false,
      async listenLocal(opts, emit) {
        options = opts;
        emit({type: 'sample', audio: btoa('pcm-test'), offset: 0});
        emit({type: 'pcm', frame: 1, audio: btoa('normal')});
        emit({type: 'final', frame: 1, text: '正常听写。'});
        return {sampleBytes: 8};
      }
    };
    const phone = installPhoneSpeech({android, getMachine: () => 'host', canStream: () => true, phoneStream: () => true,
      preference: (k, v) => k === 'phone-speech-mode' ? 'paired' : v,
      cancel() {}, changed() {}, savePreference() {}});
    const session = {controller: new AbortController(), deliveryMode: 'whole'};
    const settings = await phone.prepare({}, session.controller.signal);
    await listenOnPhone(android, settings, session, {}, msg => {
      if (msg.type === 'final') final = msg.text;
    }, () => ({push(e) { streamed.push(e.type); }, async finish() {}, close() {}}));
    return {panel: !!document.getElementById('phone-speech-sample'), enabled: 'speechSample' in options,
      auto: localStorage.getItem(optIn), sharing: options.share && options.livePcm,
      uploads, streamed, final, saved: JSON.stringify(localStorage).includes('pcm-test')};
  });
  assert.deepEqual(result, {panel: false, enabled: false, auto: null, sharing: true,
    uploads: [], streamed: ['pcm', 'final'], final: '正常听写。', saved: false});
});

test('安卓说话人提示默认关闭，模型就绪且主动勾选时才启用，删除模型后清除选择', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  await page.evaluate(async () => {
    const { installPhoneSpeech } = await import('/phone-speech.js');
    const source = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    document.body.append(source.querySelector('#phone-speech'));
    const pack = { id: 'speaker', title: 'CAM++', bytes: 28281165, installed: true };
    document.body.append(source.querySelector('#input'), source.querySelector('#chatgpt-input'));
    document.querySelector('#input').disabled = false;
    const saved = new Map([['phone-speech-mode', 'fast']]);
    window.warmed = [];
    const android = {
      listenLocal() {}, allowDictation: async () => true, dictationAvailable: async () => true,
      warmSpeechModel: async id => window.warmed.push(id),
      speechModels: async () => ({ speakerFilter: true, models: [{ id: 'xasr160', title: 'X-ASR', installed: true, bytes: 1 }, pack] }),
      manageSpeechModel: async (action, id) => { if (action === 'delete' && id === 'speaker') pack.installed = false; }
    };
    window.confirm = () => true;
    window.settings = saved;
    window.control = installPhoneSpeech({ android, getMachine: () => 'local', canStream: () => false,
      preference: (key, value) => saved.get(key) ?? value, savePreference: (key, value) => saved.set(key, value),
      cancel() {}, changed() {} });
  });
  const checkbox = page.locator('#phone-speech-speaker');
  await page.locator('#phone-speech-advanced summary').click();
  await checkbox.waitFor();
  const filter = page.locator('#phone-speech-filter');
  assert.equal(await filter.isDisabled(), true);
  assert.equal(await checkbox.isChecked(), false);
  assert.deepEqual(await page.evaluate(() => window.warmed), ['xasr160']);
  await page.focus('#input');
  await page.focus('#chatgpt-input');
  assert.deepEqual(await page.evaluate(() => window.warmed), ['xasr160']);
  await page.evaluate(() => window.dispatchEvent(new Event('morai:foreground')));
  await page.waitForFunction(() => window.warmed.length === 2);
  assert.deepEqual(await page.evaluate(() => window.warmed), ['xasr160', 'xasr160']);
  await page.evaluate(() => {
    const ts=performance.now()+241000;
    Object.defineProperty(performance,'now',{value:()=>ts,configurable:true});
    try {
      document.dispatchEvent(new PointerEvent('pointerdown'));
      document.dispatchEvent(new PointerEvent('pointerdown'));
    } finally {delete performance.now;}
  });
  assert.deepEqual(await page.evaluate(() => window.warmed), ['xasr160', 'xasr160', 'xasr160']);
  // After a long idle, pointerdown and focus on one field renew only once, after the IME transition.
  await page.evaluate(() => {
    const ts = performance.now() + 482000;
    Object.defineProperty(performance, 'now', { value: () => ts, configurable: true });
    try {
      const field = document.querySelector('#input');
      field.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      field.focus();
    } finally { delete performance.now; }
  });
  assert.equal(await page.evaluate(() => window.warmed.length), 3);
  await page.waitForFunction(() => window.warmed.length === 4);
  assert.equal(await page.evaluate(() => window.warmed.at(-1)), 'xasr160');
  assert.equal(await page.evaluate(async () => (await window.control.prepare()).speakerCheck), false);
  await checkbox.check();
  assert.deepEqual(await page.evaluate(async () => {
    const opts = await window.control.prepare();
    return [opts.speakerCheck, opts.share, window.settings.get('phone-speaker-check')];
  }), [true, false, 'true']);
  assert.equal(await filter.isChecked(), false);
  await filter.check();
  assert.equal(await page.evaluate(async () => (await window.control.prepare()).speakerFilter), true);
  await checkbox.uncheck();
  assert.equal(await filter.isChecked(), false);
  assert.equal(await filter.isDisabled(), true);
  await checkbox.check();
  await filter.check();
  await page.locator('#phone-speech-packs summary').click();
  await page.getByRole('button', { name: '删除CAM++' }).click();
  await page.locator('#phone-speech-speaker:disabled').waitFor();
  assert.equal(await filter.isChecked(), false);
  assert.equal(await page.evaluate(() => window.settings.get('phone-speaker-filter')), 'false');
  assert.equal(await checkbox.isChecked(), false);
  assert.equal(await page.evaluate(async () => (await window.control.prepare()).speakerCheck), false);
  await page.locator('#phone-speech-mode').selectOption('system');
  await page.locator('#phone-speech-speaker-option').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.warmed.at(-1)), '');
  const count = await page.evaluate(() => window.warmed.length);
  await page.focus('#chatgpt-input');
  assert.equal(await page.evaluate(() => window.warmed.length), count);
});

test('安卓离线引擎按需下载，可取消、单独删除并继续使用原模型', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  await page.evaluate(async () => {
    const { installPhoneSpeech } = await import('/phone-speech.js');
    const source = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    document.body.append(source.querySelector('#phone-speech'));
    const state = {
      engine: { id: 'engine', title: '离线语音引擎', abi: 'arm64-v8a', bytes: 8985687, installed: false },
      models: [{ id: 'zipformer', title: 'Zipformer', bytes: 198000000, installed: false }]
    };
    window.downloads = [];
    let abort;
    const android = {
      listenLocal() {}, allowDictation: async () => true, dictationAvailable: async () => true,
      speechModels: async () => structuredClone(state),
      async manageSpeechModel(action, id) {
        window.downloads.push(action + ' ' + id);
        if (action === 'cancel') { abort(Error('下载已取消。')); return; }
        if (window.downloads.length === 1) {
          state.busy = id;
          state.received = 1024;
          try { await new Promise((_, reject) => { abort = reject; }); }
          finally { state.busy = ''; }
        }
        (id === 'engine' ? state.engine : state.models[0]).installed = action === 'install';
      }
    };
    window.control = installPhoneSpeech({ android, getMachine: () => 'one', cancel() {}, changed() {},
      preference: (_, fallback) => fallback, savePreference() {} });
    window.confirm = message => { window.confirmation = message; return window.agree; };
  });
  const mode = page.locator('#phone-speech-mode');
  assert.equal(await mode.inputValue(), 'host');
  await page.locator('#phone-speech-advanced summary').click();
  await mode.selectOption('system');
  await mode.selectOption('fast');
  const download = page.getByRole('button', { name: '下载Zipformer' });
  await download.click();
  assert.match(await page.evaluate(() => confirmation), /9 MB.+207 MB/);
  assert.deepEqual(await page.evaluate(() => downloads), []);
  assert.match(await page.evaluate(() => control.prepare().catch(error => error.message)), /下载离线语音引擎/);
  await page.evaluate(() => { window.agree = true; });
  await download.click();
  const stop = page.getByRole('button', { name: '取消离线语音引擎' });
  await stop.waitFor();
  assert.equal(await page.locator('#phone-speech-progress').evaluate(node => node.value), 1024);
  assert.equal(await download.isDisabled(), true);
  await stop.click();
  await download.waitFor({ state: 'visible' });
  await page.locator('#phone-speech-status').filter({ hasText: '下载已取消' }).waitFor();
  assert.deepEqual(await page.evaluate(() => downloads), ['install engine', 'cancel engine']);
  await download.click();
  await page.getByRole('button', { name: '删除离线语音引擎' }).click();
  await page.getByRole('button', { name: '下载离线语音引擎' }).waitFor();
  assert.match(await page.locator('#phone-speech-hint').innerText(), /已安装的模型可以继续使用/);
  await page.getByRole('button', { name: '下载离线语音引擎' }).click();
  assert.equal(await page.evaluate(async () => (await control.prepare()).model), 'zipformer');
  assert.deepEqual(await page.evaluate(() => downloads.slice(2)),
    ['install engine', 'install zipformer', 'delete engine', 'install engine']);
});

test('网页 Live2D 自动补取临时失败的贴图，缓存按电脑隔离且不缓存桌宠列表', { skip: !executablePath }, async t => {
  const page = await fixture(t, `
    export function createRelayClient({ hostId }) {
      return { connect: async () => {}, close() {}, busy: () => false,
        status: () => ({ state: 'connected', transport: 'relay' }),
        fetch: async (path, options) => {
          window.requests.push([hostId, path]);
          if (requests.length === 1) return new Response('busy', { status: 503 });
          if (hostId === 'two' && path.endsWith('.png') && !options?.relayOnly) {
            return new Response('t', { headers: { 'Content-Length': '3' } });
          }
          return new Response(hostId);
        }
      };
    }`);
  await page.route('**/api/relay/info', route => route.fulfill({ json: { mode: 'relay' } }));
  const asset = '/api/pets/assets/l2d-aabbccdd/model/texture.png';
  await page.evaluate(async asset => {
    const { initRelayTransport } = await import('/relay-transport.js');
    const { generateIdentityKeyPair } = await import('/tunnel-crypto.mjs');
    const profiles = {};
    for (const hostId of ['one', 'two']) {
      profiles[hostId] = { hostId, hostPublicKey: (await generateIdentityKeyPair()).publicKeyB64, relays: [location.origin] };
    }
    localStorage.setItem('morai:relay:profiles:v1', JSON.stringify(profiles));
    localStorage.setItem('morai:relay:active-host:v1', 'one');
    window.requests = [];
    window.transport = await initRelayTransport({ onHostChange() {} });
    window.texture = () => fetch(asset).then(r => r.text());
  }, asset);
  assert.equal(await page.evaluate(() => texture()), 'one');
  await page.waitForFunction(async asset => !!(await caches.match(asset)), asset);
  assert.equal(await page.evaluate(() => texture()), 'one');
  assert.equal(await page.evaluate(async () => {
    transport.switchSavedMachine('two', new URL('/?view=threads', location.origin));
    await fetch('/api/pets');
    await fetch('/api/pets');
    return texture();
  }), 'two');
  await page.waitForFunction(async asset => {
    const keys = await caches.keys();
    const hits = await Promise.all(keys.map(async key => (await caches.open(key)).match(asset)));
    return hits.filter(Boolean).length === 2;
  }, asset);
  assert.equal(await page.evaluate(() => texture()), 'two');
  assert.deepEqual(await page.evaluate(() => requests),
    [['one', asset], ['one', asset], ['two', '/api/pets'], ['two', '/api/pets'], ['two', asset], ['two', asset]]);
});

test('Android measures both nodes, prefers the faster relay, caches only model assets and defers offscreen images', { skip: !executablePath }, async t => {
  const page = await fixture(t, `
    export function createRelayClient({relays}) {
      const status = {state:'connected', transport:'relay', relays, activeRelayOrigin:relays[0]};
      return { connect: async () => {}, busy: () => false, status: () => status,
        switchRelay: async origin => { status.activeRelayOrigin = origin; },
        fetch: async path => { window.requests.push(path); return new Response('fixture'); } };
    }`);
  await page.evaluate(async () => {
    window.requests = [];
    const { BUILTIN_RELAY_ORIGINS: relays } = await import('/relay-origins.mjs');
    const { initRelayTransport } = await import('/relay-transport.js');
    const { generateIdentityKeyPair } = await import('/tunnel-crypto.mjs');
    const hostPublicKey = (await generateIdentityKeyPair()).publicKeyB64;
    localStorage.setItem('morai:relay:profiles:v1', JSON.stringify({ host: { hostId: 'host', relays, hostPublicKey } }));
    localStorage.setItem('morai:relay:active-host:v1', 'host');
    const delays = [[130, 90, 100], [10, 20, 500]];
    window.__moraiAndroid = { relayOrigin: relays[0], relayRequest: async () => ({}),
      loadIdentity: async () => null, saveIdentity: async () => {},
      measureRelay: async origin => delays[relays.indexOf(origin)].shift() };
    window.transport = await initRelayTransport();
    await transport.testLatency();
    window.asset = '/api/pets/assets/l2d-12345678/model/test.moc3';
    await (await fetch(asset)).text();
    window.pic = new Image();
    pic.loading = 'lazy';
    pic.style.cssText = 'position:absolute;top:5000px;width:80px;height:80px';
    pic.src = '/api/images/123';
    document.body.append(pic);
  });
  assert.deepEqual(await page.evaluate(() => [...transport.latencies.values()]), [100, 20]);
  assert.equal(await page.evaluate(() => transport.getStatus().activeRelayOrigin), 'https://morai2.huivos.com');
  await page.waitForFunction(async () => Boolean(await caches.match(asset)));
  assert.deepEqual(await page.evaluate(async () => {
    await fetch(asset);
    await fetch('/api/threads');
    await fetch('/api/threads');
    return requests;
  }), ['/api/pets/assets/l2d-12345678/model/test.moc3', '/api/threads', '/api/threads']);
  await page.evaluate(() => pic.scrollIntoView());
  await page.waitForFunction(() => requests.includes('/api/images/123'));
});

test('device speech stays off the desktop path, falls back on failure, and dictation inserts only text', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    const { createTtsPlayer, voiceProfile } = await import('/tts-player.js');
    const { installVoice } = await import('/voice.js');
    const requests = [];
    const audio = new Blob(['audio']);
    window.Audio = class extends EventTarget {
      pause() {}
      async play() { this.dispatchEvent(new Event('ended')); }
    };
    const profile = voiceProfile({ mode: 'cloud', baseUrl: 'https://speech.test', model: 'demo' }, 'local-key');
    window.__moraiAndroid = {
      deviceVoice: async () => profile, dictate: async () => '本地识别',
      requestSpeech: async request => { requests.push(request.url); return audio; }
    };
    window.fetch = async path => { requests.push(path); return new Response(audio); };
    const player = createTtsPlayer({ getMachineId: () => 'example', getMode: () => 'cloud' });
    await player.enqueue('first', '你好');
    window.__moraiAndroid.requestSpeech = async () => { throw new Error(); };
    await player.enqueue('second', '第二次');
    const input = document.querySelector('textarea');
    installVoice(voice, input, () => {}, () => requests.push('upload'), { useDictation: () => true });
    voice.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    return [requests, input.value];
  });
  assert.deepEqual(result, [['https://speech.test/v1/audio/speech', '/api/tts/speak'], '本地识别。']);
});

test('安卓冷启动保留首尾，积压提示不会丢掉整段听写或改变授权', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  await page.addScriptTag({ path: fileURLToPath(new URL('../mobile/android-start.js', import.meta.url)) });
  for (const delivery of ['hybrid', 'whole']) {
    const result = await page.evaluate(async delivery => {
      const { installVoice } = await import('/voice.js');
      const input = document.querySelector('textarea');
      const button = document.createElement('button');
      document.body.append(button);
      input.value = '';
      let callback, capture, shared, removed = false;
      const messages = [];
      const full = delivery === 'whole';
      window.Capacitor = {
        addListener(plugin, type, handler) {
          callback = handler;
          return { remove() { removed = true; } };
        },
        async nativePromise(plugin, method, options) {
          if (method !== 'listenLocal') throw Error('unexpected ' + method);
          shared = options.share;
          const emit = (type, data) => callback({ type, id: options.id, ...data });
          emit('ready', { limited: false });
          emit('backlog', { loading: true });
          emit('final', { text: '开头语音。', frame: 1 });
          emit(full ? 'captureLimit' : 'caughtUp');
          emit('final', { text: '最后一句。', frame: 2, gap: 2100 });
          return { setupMs: 8200, peakMs: full ? 30000 : 8150, reusedModel: false, bufferFull: full, focus: options.focus };
        }
      };
      installVoice(button, input, note => messages.push(note), () => { throw Error('upload'); }, {
        useDictation: () => true, getDeliveryMode: () => delivery,
        getVoiceFocus: () => full ? 'near' : 'strong',
        phoneSpeech: { mode: 'paired', prepare: async () => ({ model: 'xasr480', mode: 'paired', share: false }) },
        onTiming: value => { capture = value.capture; }
      });
      button.click();
      await new Promise(resolve => setTimeout(resolve, 0));
      return { value: input.value, capture, shared, messages, removed };
    }, delivery);
    assert.equal(result.shared, false);
    assert.equal(result.removed, true);
    assert.equal(result.capture.setupMs, 8200);
    assert.equal(result.capture.focus, delivery === 'whole' ? 'near' : 'strong');
    assert.equal(result.value, '开头语音。\n最后一句。');
    assert.ok(result.messages.some(note => note.includes('开头的语音会保留')));
    assert.match(result.messages.at(-1), delivery === 'whole' ? /录音已提前停止/ : /已保留手机识别结果/);
  }
});

test('安卓公网中继重连时保持整段听写，新连接只发送后续完整语音', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    const { installVoice } = await import('/voice.js');
    const input = document.querySelector('textarea'), button = document.querySelector('button');
    const sockets = [], stops = [], notes = [];
    let emit, end, timing;
    window.WebSocket = class extends EventTarget {
      static OPEN = 1;
      readyState = 1;
      packets = [];
      constructor() { super(); sockets.push(this); }
      send(data) { if (data instanceof ArrayBuffer) this.packets.push([...new Uint8Array(data)]); }
      reply(msg) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(msg) })); }
      close() { this.readyState = 3; }
    };
    window.__moraiAndroid = {
      listenLocal(opts, receive) {
        emit = receive;
        emit({ type: 'ready' });
        return new Promise(ok => { end = ok; });
      },
      stopDictation(cancel) { stops.push(cancel); end({}); }
    };
    const voice = installVoice(button, input, msg => notes.push(msg), () => { throw Error('unexpected'); }, {
      useDictation: () => true, getDeliveryMode: () => 'whole', localScope: () => 'fixture-one',
      phoneSpeech: { mode: 'paired', prepare: async () => ({
        model: 'xasr160', mode: 'paired', share: true, livePcm: true, canShare: () => true
      }) }, onTiming: value => { timing = value; }
    });
    const relay = state => window.dispatchEvent(new CustomEvent('morai:relay-status', { detail: { state } }));
    function say(frame, text) {
      emit({ type: 'pcm', frame, audio: btoa(String.fromCharCode(frame, 0)) });
      emit({ type: 'final', frame, text });
    }
    button.click();
    await new Promise(ok => setTimeout(ok, 0));
    sockets[0].reply({ type: 'ready', phone: true });
    say(1, '开头。');
    relay('reconnecting');
    say(2, '手机离线保留。');
    const saved = JSON.parse(sessionStorage.getItem('morai:phone-draft:v1'));
    const active = voice.localActive;
    relay('connected');
    say(3, '目前的校果。');
    sockets[1].reply({ type: 'ready', phone: true });
    sockets[1].reply({ type: 'verified', frame: 1, text: '目前的效果。' });
    button.click();
    for (let i = 0; i < 100 && !timing; i++) await new Promise(ok => setTimeout(ok, 15));
    relay('reconnecting');
    relay('connected');
    return { saved, active, stops, notes, timing, value: input.value, packets: sockets.map(s => s.packets),
      cleared: !sessionStorage.getItem('morai:phone-draft:v1') };
  });
  assert.deepEqual(result.stops, [false]);
  assert.equal(result.active, true);
  assert.equal(result.cleared, true);
  assert.equal(result.saved.text, '开头。手机离线保留。');
  assert.deepEqual(Object.keys(result.saved).sort(), ['at', 'scope', 'text']);
  assert.match(result.notes.join(' '), /手机继续听写/);
  assert.equal(result.timing.capture.review.reconnects, 1);
  assert.deepEqual(result.packets[1], [[1, 0, 0, 0, 3, 0], [1, 0, 0, 0]]);
  assert.equal(result.value, '开头。手机离线保留。目前的效果。');
});

test('web worker sends Azure SSML directly and escapes user text', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  let body;
  await page.route('https://eastasia.tts.speech.microsoft.com/**', route => {
    body = route.request().postData();
    return route.fulfill({ contentType: 'audio/mpeg', body: 'mp3', headers: { 'access-control-allow-origin': '*' } });
  });
  assert.equal(await page.evaluate(async () => {
    const { directSpeech, voiceProfile } = await import('/tts-player.js');
    const profile = voiceProfile({ mode: 'azure', azureRegion: 'eastasia', azureVoice: 'zh-CN-XiaoxiaoNeural' }, 'test');
    return (await directSpeech(profile, 'A & <B>', 1.1)).size;
  }), 3);
  assert.match(body, /rate="\+10%">A &amp; &lt;B&gt;/);
});

test('预览精修按纯本地限制云选项，切换服务不会串用密钥', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    const { installConfiguration } = await import('/configuration.js');
    const source = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    document.body.replaceChildren(source.getElementById('configuration'));
    const byId = id => document.getElementById(id);
    byId('configuration').hidden = false;
    const speech = { mode: 'local-stream', localOnly: true, refineMode: 'qwen-gpu', presets: [], polishPresets: [],
      local: { ready: true, models: [], gpu: { installed: true, state: 'ready', device: 'Mock GPU' } } };
    let payload;
    const ui = installConfiguration(async (path, body) => {
      if (path === '/api/configuration/speech') {
        payload = body;
        return { speech: { ...speech, localOnly: false, refineMode: 'doubao', configuredVendors: ['doubao'] } };
      }
      return { machine: 'PC', config: { origins: [], ipv6Mode: 'off' }, listenHosts: [], endpoints: [], accounts: [], speech };
    }, { getMachineId: () => 'mock-PC' });
    ui.open();
    await new Promise(resolve => setTimeout(resolve, 25));
    const method = byId('config-speech-refine');
    const blocked = method.querySelector('[value=aliyun]').disabled;
    const gpu = !byId('config-speech-gpu').hidden && byId('config-speech-gpu').textContent.includes('Mock GPU');
    byId('config-speech-private').click();
    const choose = value => { method.value = value; method.dispatchEvent(new Event('change')); };
    choose('aliyun');
    const key = vendor => document.querySelector('[data-vendor="' + vendor + '"] [data-field=key]');
    key('aliyun').value = 'unused';
    choose('doubao');
    key('doubao').value = 'demo';
    byId('config-speech-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 25));
    const preserved = method.value;
    byId('config-speech-private').click();
    return [blocked, gpu, payload?.vendorKeys, preserved, method.value, key('doubao').value, key('aliyun').value];
  });
  assert.deepEqual(result, [true, true, { doubao: { key: 'demo' } }, 'doubao', 'off', '', '']);
});

test('手机未配对可直接离线听写，预览、追加、还原和取消不会请求电脑或云端', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(async () => {
    const { installPhoneSpeech } = await import('/phone-speech.js?v=voice-bundle-1');
    const { installOfflineDictation } = await import('/offline-dictation.js');
    const html = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    for (const id of ['phone-speech', 'offline-open', 'offline-dictation']) document.body.append(html.getElementById(id));
    const options = window.options = [];
    let onStop;
    const android = {
      async speechModels() { return { models: ['xasr480', 'xasr160', 'sensevoice'].map(id => ({ id, installed: true })) }; },
      async dictationAvailable() { return false; }, async allowDictation() { return true; },
      listenLocal(settings, emit) {
        options.push(settings);
        emit({ type: 'ready', refine: true });
        emit({ type: 'partial', text: '周四' });
        window.pauseSpeech = () => emit({ type: 'final', frame: 1, text: '周四下午三点开会', quiet: 800 });
        return new Promise(resolve => {
          onStop = cancel => {
            emit({ type: 'final', frame: 2, text: cancel ? '取消后不应出现' : '记得带资料', quiet: 800 });
            resolve({});
          };
        });
      },
      async stopDictation(cancel) { onStop?.(cancel); }
    };
    const phone = installPhoneSpeech({ android, getMachine: () => '', canStream: () => false, cancel() {}, changed() {},
      savePreference() {}, preference: (_, fallback) => fallback });
    installOfflineDictation({ android, phone, copyText: text => { window.copied = text; } });
  });
  const requests = [];
  page.on('request', r => requests.push(r.url()));
  page.on('websocket', s => requests.push(s.url()));
  await page.click('#offline-open');
  await page.locator('#offline-model').selectOption('xasr480:balanced');
  await page.click('#offline-record');
  await page.waitForFunction(() => document.getElementById('offline-text').value === '周四');
  await page.evaluate(() => window.pauseSpeech());
  await page.waitForTimeout(2500);
  assert.equal(await page.getAttribute('#offline-record', 'aria-pressed'), 'true');
  await page.click('#offline-record');
  await page.locator('#offline-copy:enabled').waitFor();
  const output = await page.inputValue('#offline-text');
  assert.match(output, /周四下午.*开会[\s\S]*记得带资料/);
  await page.click('#offline-copy');
  assert.equal(await page.evaluate(() => window.copied), output);
  await page.click('#offline-clear');
  await page.click('#offline-undo');
  assert.equal(await page.inputValue('#offline-text'), output);
  await page.click('#offline-record');
  await page.click('#offline-close');
  await page.waitForFunction(() => document.querySelector('#phone-speech #phone-speech-packs'));
  await page.click('#offline-open');
  assert.equal(await page.inputValue('#offline-text'), output);
  await page.click('#offline-close');
  const options = await page.evaluate(() => window.options);
  assert.equal(options.length, 2);
  for (const o of options) {
    assert.equal(o.model, 'xasr480');
    assert.equal(o.mode, 'balanced');
    assert.equal(o.livePcm || o.share || o.speakerCheck, false);
    assert.deepEqual(o.hotwords, []);
  }
  assert.deepEqual(requests, []);
});

test('网页和安卓的详细设置独占一整行，兼容中继旧菜单', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  await page.addStyleTag({ url: '/app.css' });
  await page.evaluate(async () => {
    const html = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    const menu = html.querySelector('#settings-menu');
    document.body.replaceChildren(menu);
    menu.hidden = false;
  });
  for (const legacy of [false, true]) {
    if (legacy) await page.evaluate(() => {
      const links = document.createElement('div');
      links.className = 'settings-menu-links';
      const button = document.querySelector('#settings-open-full');
      button.replaceWith(links);
      links.append(button);
      document.head.appendChild(document.createElement('style')).textContent =
        '.settings-menu-links { display:grid; grid-template-columns:1fr 1fr }';
    });
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 780 });
      const button = await page.locator('#settings-open-full').boundingBox();
      const home = await page.locator('.settings-menu-home').boundingBox();
      assert.ok(button.width > 240 && Math.abs(button.width - home.width) < 1);
      assert.equal(button.x, home.x);
      assert.ok(button.y + button.height <= home.y);
    }
  }
});

test('安卓通过已配对电脑管理共享，保留会话并隔离慢响应和权限拒绝', { skip: !executablePath }, async t => {
  const page = await fixture(t, `
    export function createRelayClient({ hostId, relays }) {
      return {
        connect: async () => {}, busy: () => false, close: () => window.closedPeers.push(hostId),
        status: () => ({ hostId, state: 'connected', transport: 'relay', relays, activeRelayOrigin: relays[0] }),
        async fetch(path, init) {
          const body = init.body ? JSON.parse(init.body) : {};
          window.calls.push([hostId, path, body.action || init.method]);
          if (hostId === 'slow') await new Promise(resolve => { window.releaseSlow = resolve; });
          if (hostId === 'locked') return Response.json({error:'电脑已禁止远程配置'}, {status:403});
          if (body.action === 'preview') return Response.json({name:'主机',fingerprint:'test',scopes:['tts']});
          if (body.action === 'join') window.side.scopes = body.scopes;
          if (body.action === 'mcp-routes') {
            window.selection = {hostId, ...body};
            window.side.mcpRoutes.revision = 'updated';
            for (const row of window.side.mcpRoutes.servers) row.remote = body.selected.includes(row.client + '/' + row.name);
          }
          return Response.json(hostId === 'slow' ? window.main : window.side);
        }
      };
    }`);
  await page.setViewportSize({ width: 360, height: 760 });
  for (const url of ['/app.css', '/configuration.css', '/primary-overview.css']) await page.addStyleTag({ url });
  await page.addStyleTag({ path: fileURLToPath(new URL('../mobile/android.css', import.meta.url)) });
  await page.evaluate(async () => {
    const html = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    const panel = html.querySelector('#config-primary');
    document.body.replaceChildren(panel);
    panel.hidden = false;
    const { initRelayTransport } = await import('/relay-transport.js');
    const { installPrimaryPanel } = await import('/configuration-primary.js');
    const { BUILTIN_RELAY_ORIGINS: relays } = await import('/relay-origins.mjs');
    const { generateIdentityKeyPair } = await import('/tunnel-crypto.mjs');
    const profiles = {};
    for (const hostId of ['slow', 'main', 'side', 'locked']) {
      const { publicKeyB64, fingerprint } = await generateIdentityKeyPair();
      profiles[hostId] = { hostId, hostPublicKey: publicKeyB64, relays, machineName: hostId };
      if (hostId === 'main') window.fingerprint = fingerprint;
    }
    localStorage.setItem('morai:relay:profiles:v1', JSON.stringify(profiles));
    localStorage.setItem('morai:relay:active-host:v1', 'main');
    window.__moraiAndroid = { relayOrigin: relays[0], relayRequest: async () => ({}),
      loadIdentity: async () => null, saveIdentity: async () => {}, measureRelay: async () => 100 };
    window.calls = [];
    window.closedPeers = [];
    await initRelayTransport();
    window.side = { role:'follower', machine:'副机', available:true, source:'主机', fingerprint:window.fingerprint,
      online:true, confirmed:['speech','tts'], scopes:['speech','tts'], settings:{summary:{tts:'cloud'}} };
    window.main = { role:'primary', machine:'主机', available:true, fingerprint:window.fingerprint,
      members:[{ ...window.side, name:'副机', id:'a' }, { ...window.side, name:'另一台', id:'b', online:false }] };
    window.panel = installPrimaryPanel(async (path, body) => {
      window.calls.push(['main', path, body?.action || 'GET']);
      return body?.action === 'invite' ? { code:'once' } : window.main;
    }, { changed: () => window.changed = true, report: (id, e) => document.getElementById(id).textContent = e.message });
    window.panel.display(window.main);
    window.panel.show(true);
  });
  const manager = page.locator('#primary-managed');
  assert.match(await page.locator('.sharing-count').textContent(), /1 \/ 2/);
  await page.locator('.sharing-device').nth(1).click();
  assert.match(await page.locator('.sharing-subhead').textContent(), /另一台/);
  await manager.selectOption('slow');
  await page.waitForFunction(() => !!window.releaseSlow);
  await manager.selectOption('side');
  await page.waitForFunction(() => document.querySelector('#primary-target').value === 'main');
  await page.evaluate(() => window.releaseSlow());
  assert.equal(await page.locator('.sharing-machine').textContent(), '副机');
  assert.equal(await page.locator('#primary-target option[value=side]').count(), 0);
  assert.equal(await page.locator('#config-primary').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  await page.locator('#primary-scopes [value=speech]').uncheck();
  page.once('dialog', async dialog => {
    assert.match(dialog.message(), /副机.*主机/);
    await dialog.accept();
  });
  await page.click('#primary-join');
  await page.waitForFunction(() => window.side.scopes.length === 1);
  assert.deepEqual(await page.evaluate(() => window.side.scopes), ['tts']);
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c => c[2] !== 'GET')),
    ['invite', 'preview', 'join'].map((action, i) => [i ? 'side' : 'main', '/api/configuration/primary', action]));
  await page.evaluate(() => {
    window.side.scopes = ['tts', 'mcp'];
    window.side.mcpRoutes = { revision: 'initial', automatic: true, servers: ['codex', 'kimi'].map(client =>
      ({ client, name: 'a'.repeat(64), enabled: true, remote: true, local: 'enabled' })) };
    return window.panel.refresh();
  });
  await page.locator('#primary-mcp-list input').first().uncheck();
  assert.equal(await page.locator('#primary-mcp-list').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  await page.click('#primary-mcp-save');
  await page.getByText(/MCP 选择已保存/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.selection),
    { hostId: 'side', action: 'mcp-routes', revision: 'initial', selected: ['kimi/' + 'a'.repeat(64)] });
  assert.equal(await page.evaluate(() => window.panel.current().role), 'primary');
  assert.equal(await page.evaluate(() => window.__moraiRelay.getStatus().hostId), 'main');
  assert.equal(await page.evaluate(() => !!window.changed), false);
  await manager.selectOption('locked');
  await page.getByText('电脑已禁止远程配置').waitFor();
  assert.equal(await page.locator('#primary-setup').isVisible(), false);
  assert.equal(await page.locator('#primary-mcp').isVisible(), false);
  assert.equal(await page.locator('.sharing-machine').count(), 0);
  await page.evaluate(() => window.panel.show(false));
  assert.equal(await page.locator('.sharing-machine').textContent(), '主机');
  assert.deepEqual(await page.evaluate(() => window.closedPeers), ['slow', 'side', 'locked']);
});

for (const android of [true, false]) test((android ? '安卓' : '网页') + '任务通知显示实际推送电脑，共享测试不提交本机表单',
  { skip: !executablePath }, async t => {
  const page = await fixture(t);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: android ? 360 : 1280, height: 740 });
  for (const url of ['/app.css', '/configuration.css']) await page.addStyleTag({ url });
  if (android) {
    await page.addStyleTag({ path: fileURLToPath(new URL('../mobile/android.css', import.meta.url)) });
    await page.addScriptTag({ path: fileURLToPath(new URL('../mobile/android-start.js', import.meta.url)) });
  }
  await page.evaluate(async () => {
    const { installConfiguration } = await import('/configuration.js');
    const html = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    const config = html.getElementById('configuration');
    document.body.replaceChildren(config);
    document.dispatchEvent(new Event('DOMContentLoaded'));
    config.hidden = false;
    location.hash = '#config-notifications';
    window.tests = [];
    window.sharing = { role: 'follower', machine: '办公电脑', source: '家用电脑', fingerprint: 'host-key',
      online: true, available: true, scopes: ['notifications'], confirmed: ['notifications'],
      settings: { notifications: { enabled: true }, canTestNotifications: true } };
    installConfiguration(async (path, body) => {
      if (path === '/api/configuration/primary') return structuredClone(window.sharing);
      if (path === '/api/configuration/notifications/test') {
        window.tests.push(body);
        return { ok: true, source: body.usePrimary ? '家用电脑' : '办公电脑' };
      }
      return { machine: '办公电脑', config: { origins: [], ipv6Mode: 'off' }, listenHosts: [], endpoints: [],
        accounts: [], notifications: {}, primary: structuredClone(window.sharing) };
    }, { getMachineId: () => 'fixture' }).open();
  });
  const source = page.locator('#config-notify-computer');
  const button = page.locator('#config-notify-test');
  await button.waitFor();
  assert.equal(await source.textContent(), '家用电脑');
  assert.equal(await page.locator('#config-notify-connected').textContent(), '办公电脑');
  assert.equal(await page.locator('#config-notifications-form').isVisible(), false);
  assert.equal(await page.locator('#config-notify-save').isVisible(), false);
  assert.equal(await page.locator('#config-notifications').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  await button.click();
  assert.deepEqual(await page.evaluate(() => window.tests), [{ usePrimary: true, primaryFingerprint: 'host-key' }]);
  assert.match(await page.locator('#config-notifications-status').textContent(), /家用电脑.*已发送/);
  const refresh = async patch => page.evaluate(patch => {
    Object.assign(window.sharing, patch);
    window.dispatchEvent(new Event('hashchange'));
  }, patch);
  await refresh({ online: false });
  await page.locator('#config-notify-hint').filter({ hasText: '离线' }).waitFor();
  assert.equal(await source.textContent(), '家用电脑');
  assert.ok(await button.isDisabled());
  await refresh({ online: true, settings: { notifications: { enabled: true } } });
  await page.locator('#config-notify-hint').filter({ hasText: '更新' }).waitFor();
  assert.ok(await button.isDisabled());
  await refresh({ settings: { canTestNotifications: true, notifications: { enabled: false } } });
  await page.locator('#config-notify-hint').filter({ hasText: '启用' }).waitFor();
  assert.ok(await button.isDisabled());
  await refresh({ scopes: ['tts'], confirmed: ['tts'] });
  await page.locator('#config-notify-url').fill('https://local.invalid/draft');
  assert.equal(await source.textContent(), '办公电脑');
  await button.click();
  assert.equal(await page.evaluate(() => window.tests[1].webhookUrl), 'https://local.invalid/draft');
  await refresh({ role: 'primary', members: [] });
  await page.locator('#config-notify-mode').filter({ hasText: '本机（主力机）' }).waitFor();
  assert.equal(await source.textContent(), '办公电脑');
  assert.deepEqual(errors, []);
});

test('配置中心顶部操作样式一致，详细设置占整行，常用屏幕可直接看到完整导航', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 360, height: 640 });
  for (const url of ['/app.css', '/configuration.css', '/quick-settings.css']) await page.addStyleTag({ url });
  await page.addStyleTag({ path: fileURLToPath(new URL('../mobile/android.css', import.meta.url)) });
  await page.addScriptTag({ path: fileURLToPath(new URL('../mobile/android-start.js', import.meta.url)) });
  await page.evaluate(async () => {
    const { installConfiguration } = await import('/configuration.js');
    const html = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    const config = html.getElementById('configuration');
    document.body.replaceChildren(html.querySelector('.settings-menu-footer'), config);
    document.documentElement.style.setProperty('--page-scale', '.8');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    config.hidden = false;
    document.getElementById('config-nav-more-quick').hidden = false;
    installConfiguration(async () => ({
      machine: '测试电脑', config: { origins: [], ipv6Mode: 'off' }, listenHosts: [], endpoints: [], accounts: []
    }), { getMachineId: () => 'fixture' }).open();
  });
  const box = selector => page.locator(selector).boundingBox();
  assert.equal((await box('#settings-open-full')).width, (await box('.settings-menu-home')).width);
  await page.locator('.settings-menu-footer').evaluate(el => el.remove());
  const actions = await page.locator('.config-head-actions > *').evaluateAll(nodes => nodes.map(node => {
    const style = getComputedStyle(node);
    return [node.offsetTop, node.offsetHeight, style.fontSize, style.borderWidth, style.backgroundColor];
  }));
  assert.equal(actions.length, 4);
  for (const action of actions) assert.deepEqual(action, actions[0]);
  const nav = page.locator('#config-nav');
  await page.click('#config-nav-toggle');
  assert.ok(await nav.locator('[href="#config-updates"]').isHidden());
  await page.click('#config-advanced summary');
  await nav.locator('[href="#config-updates"]').waitFor();
  const fits = () => nav.evaluate(el => el.scrollHeight === el.clientHeight && el.getBoundingClientRect().bottom <= innerHeight);
  assert.ok(await fits());
  await page.evaluate(() => document.documentElement.style.setProperty('--page-scale', '1'));
  await page.setViewportSize({ width: 320, height: 568 });
  assert.ok(await fits());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await nav.locator('[href="#config-translation"]').click();
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  assert.equal((await box('#config-ui-lang')).height, (await box('#config-translation-save')).height);
  assert.ok(await page.locator('#config-translation-save').evaluate(el => el.offsetHeight <= 3 * parseFloat(getComputedStyle(el).fontSize)));
  await page.setViewportSize({ width: 1280, height: 720 });
  assert.ok(await fits());
});

test('电脑识别可组合 CPU、GPU 与成稿设置，切换个人账号时登录卡片跟随对应账号', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 390, height: 780 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.evaluate(async () => {
    const { installConfiguration } = await import('/configuration.js');
    const html = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    document.body.replaceChildren(html.getElementById('configuration'));
    document.getElementById('configuration').hidden = false;
    const accounts = Array.from({ length: 6 }, (_, i) => ({ client: 'kimi', id: 'kimi-' + i,
      label: '工作账号 ' + (i+1), displayLabel: '账号 ' + (i+1), auth: { loggedIn: false } }));
    const speech = { mode: 'local-stream', localEngine: 'auto', localModel: 'paraformer-zh-en', localOnly: false,
      route: { system: 'Windows', platform: 'win32', voice3: true, installed: true, gpu: true, engine: 'voice3' },
      refineMode: 'off', presets: [], polishPresets: [], windowsOfflineAvailable: true,
      local: { ready: true, installedExtras: ['qwen3', 'silero', 'sensevoice'], gpu: { installed: true },
        models: [{ id: 'paraformer-zh-en', name: 'Paraformer 中英双语', installed: true, sizeLabel: '226 MB' },
          { id: 'zipformer-zh-en', name: 'Zipformer 双语', installed: true, sizeLabel: '190 MB' }] } };
    const api = async (path, body) => {
      if (path === '/api/configuration/speech') {
        window.savedSpeech = body;
        return { speech: { ...speech, ...body, bundles: !!window.newHost, revision: 'saved',
          route: { ...speech.route, engine: body.localEngine },
          voice3TermPolicy: window.termPolicy || { enabled: true, defaultExact: false } } };
      }
      if (path.includes('/accounts/login')) {
        const id = body?.id || new URL(path, location.href).searchParams.get('id');
        if (path.includes('/status')) window.polled = id;
        return { accounts, login: { accountId: id, client: 'kimi', userCode: 'TEST-' + id, status: 'pending',
          verificationUrl: 'https://mobile.test/example', message: '请在授权页确认。' } };
      }
      return { machine: '电脑', config: { origins: [], ipv6Mode: 'off' }, listenHosts: [], endpoints: [], accounts, speech };
    };
    window.ui = installConfiguration(api, { getMachineId: () => 'fixture' });
    window.ui.open();
  });
  await page.addStyleTag({ url: '/app.css' });
  await page.addStyleTag({ url: '/configuration.css' });
  const section = async key => {
    if (await page.isVisible('#config-nav-toggle')) await page.click('#config-nav-toggle');
    if (key === 'accounts') await page.click('#config-advanced summary');
    await page.click('#config-nav a[href="#config-' + key + '"]');
  };
  await section('voice');
  assert.match(await page.textContent('#config-voice-path'), /若电脑允许联网查词.*百度和必应/);
  await page.click('#config-voice-tabs a[href="#config-speech"]');
  const notice = page.locator('#config-speech-requirements');
  const terms = page.locator('#config-speech-online-terms');
  const hint = page.locator('#config-speech-terms-hint');
  assert.ok(await terms.isDisabled());
  assert.match(await hint.innerText(), /更新配对电脑/);
  assert.match(await notice.innerText(), /若电脑允许联网查词.*拼音/);
  await page.selectOption('#config-speech-style', 'exact');
  assert.match(await notice.innerText(), /不联网查词/);
  assert.match(await page.textContent('#config-voice-path'), /若电脑允许联网查词/);
  await page.selectOption('#config-speech-style', 'edit');
  assert.match(await notice.innerText(), /若电脑允许联网查词/);
  assert.equal(await page.evaluate(() => window.savedSpeech), undefined);
  await page.click('#config-speech-tiers [data-tier="low"]');
  await page.click('#config-speech-save');
  await page.waitForFunction(() => window.savedSpeech?.localEngine === 'cpu');
  assert.equal(await page.evaluate(() => window.savedSpeech.localModel), 'zipformer-zh-en');
  assert.ok(await terms.isDisabled());
  assert.match(await hint.innerText(), /选择 Voice 3.0/);
  await page.selectOption('#config-speech-engine', 'gpu');
  await page.click('#config-speech-save');
  await page.waitForFunction(() => window.savedSpeech?.localEngine === 'gpu');
  assert.equal(await page.evaluate(() => window.savedSpeech.refineMode), 'qwen-gpu');
  await page.selectOption('#config-speech-engine', 'voice3');
  await page.click('#config-speech-tiers [data-tier="high"]');
  await page.selectOption('#config-speech-pause', '1200');
  await page.click('#config-speech-save');
  await page.waitForFunction(() => window.savedSpeech?.localEngine === 'voice3');
  assert.match(await notice.innerText(), /不联网查词/);
  assert.match(await page.textContent('#config-voice-path'), /不联网查词/);
  assert.deepEqual(await page.evaluate(() => [window.savedSpeech.voice3Mode, window.savedSpeech.voice3SilenceMs,
    window.savedSpeech.localOnly]), ['edit', 1200, true]);
  assert.equal(await terms.isChecked(), false);
  await terms.check();
  assert.match(await notice.innerText(), /电脑本地识别 \+ 联网查词.*百度和必应/);
  assert.match(await page.textContent('#config-voice-path'), /不联网查词/);
  await page.click('#config-speech-save');
  await page.waitForFunction(() => window.savedSpeech?.voice3OnlineTerms);
  assert.ok(await terms.isChecked());
  assert.match(await page.textContent('#config-voice-path'), /电脑本地识别 \+ 联网查词/);
  assert.deepEqual(await page.evaluate(() => [window.savedSpeech.localOnly, window.savedSpeech.refineMode,
    window.savedSpeech.polishEnabled]), [true, 'off', false]);
  await page.click('#config-speech-tiers [data-tier="medium"]');
  assert.ok(await terms.isChecked());
  await page.selectOption('#config-speech-style', 'exact');
  assert.ok(await terms.isDisabled());
  assert.equal(await terms.isChecked(), false);
  assert.match(await hint.innerText(), /逐字.*智能整理/);
  await page.selectOption('#config-speech-style', 'edit');
  await page.evaluate(() => { window.termPolicy = { enabled: false }; });
  await page.click('#config-speech-save');
  await page.waitForFunction(() => window.savedSpeech?.voice3OnlineTerms === false);
  assert.ok(await terms.isDisabled());
  assert.match(await hint.innerText(), /Windows 全局听写.*疑难词联网核对/);
  await page.evaluate(() => { window.termPolicy = { enabled: true, defaultExact: true }; });
  await page.click('#config-speech-save');
  await page.selectOption('#config-speech-style', 'inherit');
  assert.ok(await terms.isDisabled());
  assert.match(await hint.innerText(), /逐字/);
  await page.selectOption('#config-speech-style', 'auto');
  assert.ok(await terms.isEnabled());
  await page.selectOption('#config-speech-mode', 'cloud');
  assert.ok(await terms.isHidden());
  await page.evaluate(() => { window.newHost = true; });
  await page.selectOption('#config-speech-mode', 'local-stream');
  await page.click('#config-speech-save');
  await page.locator('#config-speech-bundle-hint').waitFor();
  assert.ok(await page.locator('#config-speech-engine').isHidden());
  await page.click('#config-speech-tiers [data-tier="medium"]');
  await page.waitForFunction(() => window.savedSpeech?.bundle === 'medium');
  assert.deepEqual(await page.evaluate(() => window.savedSpeech), { bundle: 'medium', engine: 'auto', revision: 'saved' });
  await section('accounts');
  const cards = page.locator('#config-accounts-list article');
  const box = '#config-account-login-box';
  await cards.last().getByRole('button', { name: '设备码登录' }).click();
  await cards.last().locator(box).filter({ hasText: 'TEST-kimi-5' }).waitFor();
  await page.waitForFunction(() => window.polled === 'kimi-5');
  assert.equal(await cards.last().locator(box).count(), 1);
  assert.equal(await page.locator(box).count(), 1);
  await cards.nth(2).getByRole('button', { name: '设备码登录' }).click();
  await cards.nth(2).locator(box).filter({ hasText: 'TEST-kimi-2' }).waitFor();
  assert.equal(await cards.last().locator(box).count(), 0);
  await page.click('#config-account-login-cancel');
  await page.locator(box).waitFor({ state: 'hidden' });
  assert.equal(await page.textContent('#config-account-login-code'), '');
  await page.evaluate(() => window.ui.close());
  assert.deepEqual(errors, []);
});

test('安卓组合包按顺序准备引擎和模型，失败保留电脑识别，重试只补缺少的精修模型', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  await page.evaluate(async () => {
    const { installPhoneSpeech } = await import('/phone-speech.js');
    const html = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    document.body.append(html.querySelector('#phone-speech'));
    const prefs = new Map(), parts = ['engine', 'xasr480', 'sensevoice'].map(id =>
      ({ id, title: id, bytes: 8000000, installed: false }));
    window.records = [];
    let fail = true;
    const android = {
      async speechModels() { return { engine: parts[0], models: parts.slice(1), microphoneGranted: true }; },
      async dictationAvailable() { return true; }, listenLocal() {},
      async manageSpeechModel(action, id) {
        window.records.push([action, id]);
        if (fail && id === 'sensevoice') { fail = false; throw Error('网络中断。'); }
        parts.find(p => p.id === id).installed = true;
      }
    };
    window.control = installPhoneSpeech({ android, cancel() {}, changed() {}, getMachine: () => 'one',
      canStream: () => true, preference: (key, value) => prefs.get(key) ?? value,
      savePreference: (key, value) => prefs.set(key, value) });
    await window.control.refreshModels();
  });
  await page.click('[data-route=local]');
  const high = page.locator('#phone-presets [data-tier=high]');
  assert.match(await high.innerText(), /24 MB/);
  await high.click();
  await page.locator('#phone-speech-retry').waitFor();
  assert.equal(await page.evaluate(() => control.mode), 'host');
  assert.match(await high.innerText(), /8 MB/);
  await page.click('#phone-speech-retry');
  await page.waitForFunction(() => control.mode === 'balanced');
  assert.deepEqual(await page.evaluate(() => records), ['engine','xasr480','sensevoice','sensevoice'].map(id => ['install',id]));
  await page.click('[data-route=host]');
  assert.equal(await page.evaluate(() => control.mode), 'host');
});

test('安卓选档从 Lite 切到电脑复核不会隐式授权，再选高档立即回到仅手机', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    const { installPhoneSpeech } = await import('/phone-speech.js');
    const html = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    document.body.append(html.querySelector('#phone-speech'));
    const prefs = new Map();
    const prompts = [];
    window.confirm = text => { prompts.push(text); return false; };
    const android = {
      async speechModels() {
        return { models: ['morai-lite', 'xasr160', 'xasr480', 'sensevoice'].map(id =>
          ({ id, title: id, bytes: 40, installed: true })), microphoneGranted: true, livePcm: true };
      },
      async dictationAvailable() { return true; }, listenLocal() {},
      async allowDictation() { throw Error('不应重复要求已授予的权限'); }
    };
    const control = installPhoneSpeech({ android, cancel() {}, changed() {}, getMachine: () => 'one',
      canStream: () => true, phoneStream: () => true, preference: (key, value) => prefs.get(key) ?? value,
      savePreference: (key, value) => prefs.set(key, value) });
    await control.refreshModels();
    const choose = async id => {
      document.querySelector('#phone-presets [data-tier=' + id + ']').click();
      await new Promise(resolve => setTimeout(resolve));
      const { mode, model, share } = await control.prepare();
      return [mode, model, share, prompts.length];
    };
    const mode = document.getElementById('phone-speech-mode');
    const low = await choose('low');
    mode.value = 'paired';
    await mode.onchange();
    const route = await control.prepare();
    const medium = await choose('medium');
    const high = await choose('high');
    return [low, [route.mode, route.model, route.share], medium, high,
      prefs.get('phone-speech-mode'), mode.querySelector('[value=server]').disabled];
  });
  assert.deepEqual(result, [['fast', 'morai-lite', false, 0], ['paired', 'xasr480', false],
    ['fast', 'xasr480', false, 1], ['balanced', 'xasr480', false, 1], 'balanced', true]);
});
