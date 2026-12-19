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
    for (const selector of ['#config-speech', '#speech-tools', '#speech-restore']) {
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

test('高精度自动保存记住配对公钥，按序上传、失败自动重试，撤销后不再留样', {skip:!executablePath},async t=>{
  const page=await fixture(t);
  await page.clock.install();
  async function loadPanel() {
    return page.evaluate(async()=>{
      const {installSpeechSample}=await import('/speech-sample.js');
      const html=await (await fetch('/index.html')).text();
      document.body.append(new DOMParser().parseFromString(html,'text/html').querySelector('#phone-speech'));
      window.ctrl=id=>document.getElementById('phone-speech-sample'+id);
      window.host='A';
      window.ok=true;
      const panel=window.sample=installSpeechSample({byId:id=>document.getElementById('phone-speech-'+id),
        identity:()=>host,available:()=>ok});
      panel.update();
      window.uploads=[];
      window.fetch=async (path,{body,signal})=>{
        const text=await body.text();
        uploads.push(text.slice(-4));
        if (window.fail) return new Response(null,{status:503});
        if (window.waiting) await new Promise(ok=>window.release=ok);
        if (signal.aborted) throw Error();
        return Response.json({id:'id-'+uploads.length,expires:Date.now()+86400000});
      };
      window.say=(value,cancel=false)=>{
        const ctl=new AbortController(),s=sample.take(()=>ok,ctl.signal);
        if (!s) return false;
        s.append({audio:btoa(value),offset:0});
        if (cancel) ctl.abort();
        s.finish({sampleBytes:value.length},new Map());
        return true;
      };
      return ctrl('-auto').checked;
    });
  }
  assert.equal(await loadPanel(),false);
  assert.equal(await page.evaluate(()=>say('skip')),false);
  await page.evaluate(()=>ctrl('-auto').click());
  await page.reload();
  assert.equal(await loadPanel(),true);
  await page.evaluate(()=>{waiting=true; say('once');});
  await page.waitForFunction(()=>!!window.release);
  await page.evaluate(()=>say('next'));
  assert.deepEqual(await page.evaluate(()=>uploads),['once']);
  await page.evaluate(()=>{waiting=false;release();});
  await page.waitForFunction(()=>uploads.length===2 && ctrl('-status').textContent.includes('已保存'));
  await page.evaluate(()=>{fail=true;say('test');});
  await page.waitForFunction(()=>ctrl('-status').textContent.includes('自动重试'));
  await page.evaluate(()=>{fail=false;});
  await page.clock.fastForward(3200);
  await page.waitForFunction(()=>uploads.length===4);
  await page.evaluate(()=>say('stop',true));
  assert.deepEqual(await page.evaluate(()=>{
    host='other';sample.update();
    const other=[ctrl('-auto').checked,say('nope')];
    host='A';sample.update();
    return [...other,ctrl('-auto').checked,JSON.stringify(localStorage).includes('once')];
  }),[false,false,true,false]);
  await page.evaluate(()=>{fail=true;say('last');});
  await page.waitForFunction(()=>ctrl('-status').textContent.includes('自动重试'));
  await page.evaluate(()=>{ctrl('-auto').click();window.dispatchEvent(new Event('online'));});
  await page.clock.fastForward(310000);
  assert.deepEqual(await page.evaluate(()=>[uploads,say('none')]),[['once','next','test','test','last'],false]);
  await page.reload();
  assert.equal(await loadPanel(),false);
});

test('单次测试只保存明确选择的下一次录音，撤销、取消和切换配对电脑不会上传', { skip:!executablePath },async t=>{
  const page=await fixture(t);
  const result=await page.evaluate(async()=>{
    const { installPhoneSpeech,listenOnPhone }=await import('/phone-speech.js');
    const html=await (await fetch('/index.html')).text();
    document.body.append(new DOMParser().parseFromString(html,'text/html').querySelector('#phone-speech'));
    const byId=id=>document.getElementById('phone-speech-sample'+id);
    let key='A', supported=false, mic, denied=false;
    const uploads=[],enabled=[],removals=[];
    window.__moraiRelay={getActiveProfile:()=>({hostId:'host',hostPublicKey:key})};
    window.confirm=()=>!denied;
    window.fetch=async (path,init)=>{
      if(path.endsWith('/report'))return new Response(JSON.stringify({total:11,different:2,missing:0,numbers:[2,4],gaps:3}));
      if(path.endsWith('/remove'))removals.push(JSON.parse(init.body).id);
      else {
        const bytes=await init.body.arrayBuffer(),size=new DataView(bytes).getUint32(0,true);
        uploads.push([path,new TextDecoder().decode(bytes.slice(4+size))]);
      }
      return new Response(JSON.stringify({id:'sample-test',expires:Date.now()+86400000}),{status:201});
    };
    const android={speechModels:async()=>({microphoneGranted:true,livePcm:true,speechSample:true,
      models:[{id:'xasr160',installed:true,bytes:1,title:'X-ASR'}]}),dictationAvailable:async()=>false,
      listenLocal:async(opts,emit)=>{
        enabled.push(!!opts.speechSample);
        if(opts.speechSample)emit({type:'sample',audio:btoa('pcm-test'),offset:0});
        if(mic==='cancel')session.controller.abort();
        if(mic==='change')key='other';
        return {sampleBytes:8};
      }};
    const phone=installPhoneSpeech({android,getMachine:()=>'host',canStream:()=>true,phoneStream:()=>true,
      sampleSupported:()=>supported,preference:(k,v)=>k==='phone-speech-mode'?'paired':v,
      cancel(){},changed(){},savePreference(){}});
    await new Promise(ok=>setTimeout(ok,10));
    const hidden=byId('').hidden;
    supported=true;
    phone.refreshSample();
    const visible=!byId('').hidden;
    let session;
    window.WebSocket=class extends EventTarget{ close(){} };
    async function say(action){
      mic=action;
      session={controller:new AbortController()};
      const options=await phone.prepare({},session.controller.signal);
      await listenOnPhone(android,options,session,{},()=>{});
      await new Promise(ok=>setTimeout(ok,5));
    }
    await say('daily');
    byId('-arm').click();
    await say('test');
    await say('daily');
    byId('-report').click();
    await new Promise(ok=>setTimeout(ok,10));
    if (!byId('-status').textContent.includes('建议核对第 2、4 段数字')) throw Error('复听报告未显示');
    byId('-remove').click();
    await new Promise(ok=>setTimeout(ok,5));
    byId('-arm').click();
    byId('-arm').click();
    await say('disarmed');
    byId('-arm').click();
    await say('cancel');
    byId('-arm').click();
    await say('change');
    denied=true;
    byId('-arm').click();
    await say('denied');
    return {hidden,visible,uploads,removals,enabled,leak:JSON.stringify(localStorage).includes('pcm-test')};
  });
  assert.deepEqual(result,{hidden:true,visible:true,uploads:[['/api/transcribe/sample','pcm-test']],
    removals:['sample-test'],enabled:[false,true,false,false,true,true,false],leak:false});
});

test('安卓说话人提示默认关闭，模型就绪且主动勾选时才启用，删除模型后清除选择', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  await page.evaluate(async () => {
    const { installPhoneSpeech } = await import('/phone-speech.js');
    const source = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
    document.body.append(source.querySelector('#phone-speech'));
    const pack = { id: 'speaker', title: 'CAM++', bytes: 28281165, installed: true };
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
  await checkbox.waitFor();
  const filter = page.locator('#phone-speech-filter');
  assert.equal(await filter.isDisabled(), true);
  assert.equal(await checkbox.isChecked(), false);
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
  assert.deepEqual(result, [['https://speech.test/v1/audio/speech', '/api/tts/speak'], '本地识别']);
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
