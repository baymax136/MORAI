import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { enabledEngines, engineCatalog, launcherModeFor, providersForEngines, validateEngines } from '../lib/engine-selection.mjs';
import { launcherModes } from '../desktop/launcher-utils.mjs';

test('桌面仅注册明确勾选的引擎，保留账号及顺序', () => {
  assert.deepEqual(enabledEngines({}), []);
  assert.deepEqual(enabledEngines({ MORAI_ENABLED_ENGINES: '' }), []);
  for (const ids of [null, 'codex', ['unknown'], ['codex', 'codex']]) assert.throws(() => validateEngines(ids));
  const engines = enabledEngines({ MORAI_ENABLED_ENGINES: 'workbuddy,kimi' });
  const providers = [{id:'codex'}, {id:'kimi'}, {id:'workbuddy'}, {id:'second', client:'kimi'}];
  assert.deepEqual(providersForEngines([], providers), []);
  assert.deepEqual(providersForEngines(engines, providers).map(item => item.id), ['workbuddy','kimi','second']);
  assert.equal(launcherModeFor(engines, 'shared'), 'cdp-guard');
  assert.equal(launcherModeFor(['codex'], 'shared'), 'shared');
});

test('独立空选服务仍能配对，不能读取未允许引擎的会话或额度', {
  skip: !['win32','darwin'].includes(process.platform), timeout: 30000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-empty-host-'));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const origin = 'http://127.0.0.1:' + socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['server.mjs', '--host', '127.0.0.1', '--port', new URL(origin).port,
    '--codex-home', join(dir, 'empty'), '--kimi-home', join(dir, 'kimi'), '--antigravity-home', join(dir, 'agy')], {
    cwd: new URL('../', import.meta.url), windowsHide: true, stdio: ['ignore','ignore','pipe'],
    env: { ...process.env, MORAI_DATA_DIR: dir, MORAI_ENABLED_ENGINES: '', MORAI_CDP_RECOVERY: '1',
      MORAI_CODEX_BIN: join(dir, 'nonexistent'), MORAI_LAUNCHER_SETTINGS_FILE: join(dir, 'launcher.json') }
  });
  const finished = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await finished;
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  let ready;
  for (let n = 0; n < 150 && child.exitCode == null; n++) {
    ready = await fetch(origin + '/api/machine').catch(() => null);
    if (ready) break;
    await pause(100);
  }
  assert.equal(ready?.status, 401, errors);
  const {code} = JSON.parse(await readFile(join(dir, 'pairing.json')));
  const paired = await fetch(origin + '/api/pair', { method:'POST', headers: { origin, 'content-type':'application/json' },
    body: JSON.stringify({code}) });
  assert.equal(paired.status, 200);
  const cookie = paired.headers.get('set-cookie').split(';')[0];
  const request = path => fetch(origin + path, { headers:{ origin, cookie } });
  const machine = await (await request('/api/machine')).json();
  assert.deepEqual(machine.agents, []);
  assert.deepEqual(machine.allowedEngines, []);
  assert.deepEqual(machine.capabilities.desktopRecovery || [], []);
  assert.deepEqual((await (await request('/api/threads')).json()).threads, []);
  assert.deepEqual((await (await request('/api/quotas')).json()).quotas, {});
  assert.equal((await request('/api/rate-limits')).status, 403);
  assert.equal((await request('/api/agents/workbuddy/threads')).status, 404);
  assert.equal((await request('/preview-zoom.js')).status, 200);
});

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

async function launcherFixture(t) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
    if (!['desktop/index.html','desktop/renderer.js','desktop/voice-shortcuts.js','desktop/styles.css',
      'lib/engine-selection.mjs','public/error-text.js','public/primary-overview.js','public/primary-overview.css'].includes(path)) {
      return res.writeHead(404).end();
    }
    const type = path.endsWith('.html') ? 'html' : path.endsWith('.css') ? 'css' : 'javascript';
    res.writeHead(200, { 'Content-Type':'text/' + type + '; charset=utf-8' });
    res.end(await readFile(new URL('../' + path, import.meta.url)));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const browser = await chromium.launch({executablePath:chrome});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.addInitScript(({modes, catalog}) => {
    const state = {mode:'cdp-guard', modes, logs:[], engines:[], cdp:{supported:true}, server:'running'};
    let render;
    window.simulateState = update => render({...Object.assign(state, update)});
    window.morai = {
      getState: async () => state, onState: fn => {render = fn;},
      discoverEngines: async () => catalog.map(item => ({...item, installed:item.id !== 'kimi'})),
      selectEngines: async engines => {state.engines = engines; render({...state}); return state;}
    };
  }, {modes:launcherModes('win32'),catalog:engineCatalog});
  await page.goto('http://127.0.0.1:' + server.address().port + '/desktop/index.html');
  assert.deepEqual(errors, []);
  return { page, errors };
}

test('桌面设置能切换副机查看确认状态、暂停和未共享项，保留选中设备并跳转管理', {skip: !chrome}, async t => {
  const { page, errors } = await launcherFixture(t);
  await page.setViewportSize({ width: 740, height: 620 });
  await page.evaluate(() => {
    const first = { id: 'test-a', name: '工作电脑', online: true, scopes: ['speech','tts','preferences'],
      confirmed: ['speech','preferences'], applied: ['codex.model'], lastSeen: Date.now(), blocked: ['tts'] };
    const other = { ...first, id: 'test-b', name: '办公笔记本', online: false };
    window.morai.configurationGet = async () => { throw Error('模拟桌面管理页面'); };
    window.morai.primaryStatus = async force => {
      window.didRefresh = force;
      return { role: 'primary', available: true, machine: '主电脑', fingerprint: 'ABCD', members: [first, other],
        settings: { summary: { speech: 'voice3', tts: 'azure' }, preferences: { ui: { theme: 'dark' },
          clients: { codex: { model: 'A', effort: 'high' } } } } };
    };
    window.morai.openLink = async kind => { window.openedSettings = kind; };
  });
  await page.click('#settings-open');
  await page.click('[data-settings-tab="primary"]');
  const list = page.locator('#sharing-overview');
  await list.getByText('需重新授权', { exact:true }).waitFor();
  assert.match(await list.textContent(), /1 \/ 2 台副机在线/);
  assert.match(await list.textContent(), /部分采用/);
  assert.match(await list.textContent(), /本机设置/);
  await list.getByRole('button', { name:/办公笔记本/ }).click();
  await page.click('#sharing-refresh');
  await page.waitForFunction(() => window.didRefresh);
  assert.match(await list.locator('[aria-pressed="true"]').textContent(), /办公笔记本/);
  assert.match(await list.textContent(), /已暂停/);
  assert.doesNotMatch(await list.locator('#primary-services').textContent(), /主机代调|部分采用/);
  await page.click('#sharing-manage');
  assert.equal(await page.evaluate(() => window.openedSettings), 'primary');
  assert.ok(await page.evaluate(() => ['.settings-body','.settings-tabs','#sharing-overview'].every(s => {
    const el = document.querySelector(s);
    return el.scrollWidth <= el.clientWidth + 1;
  })));
  await page.click('#settings-close');
  assert.deepEqual(errors, []);
});

test('桌面更新组分别展示本机、忙碌和离线电脑，重试完成后隐藏按钮，无布局溢出', {skip: !chrome}, async t => {
  const { page, errors } = await launcherFixture(t);
  await page.setViewportSize({ width: 740, height: 620 });
  await page.evaluate(() => {
    const self = { name: '工作电脑', platform: 'Windows', batch: 'one', phase: 'done', version: '1.0.1' };
    const members = [
      { ...self, name: '笔记本', online: true, phase: 'waiting', supportsForce: true, detail: '工作区正在转移' },
      { ...self, name: '<Mac>', platform: 'Mac', online: false, batch: 'old', seen: Date.now() }
    ];
    window.calls = [];
    window.morai.groupUpdates = async (action, value) => {
      window.calls.push(action);
      if (action === 'force') window.forcedBatch = value;
      if (action === 'retry') for (const row of members) Object.assign(row, { phase: 'done', online: true, batch: 'one' });
      return { role: 'publisher', trusted: '1'.repeat(64), source: 'a'.repeat(200), self, members, offer: '样式修复',
        canForce: members.some(row => row.phase === 'waiting') };
    };
  });
  await page.click('#group-open');
  await page.waitForSelector('#group-machines article');
  assert.match(await page.textContent('#group-batch'), /1\/3/);
  const text = await page.textContent('#group-machines');
  assert.match(text, /工作区正在转移/);
  assert.match(text, /离线待补/);
  assert.match(text, /<Mac>/);
  assert.ok(await page.evaluate(() => ['.settings-body', '.settings-tabs', '.logs-header'].every(s => {
    const el = document.querySelector(s);
    return el.scrollWidth <= el.clientWidth;
  })));
  await page.click('#group-force');
  assert.equal(await page.evaluate(() => window.forcedBatch), 'one');
  await page.click('#group-retry');
  assert.match(await page.textContent('#group-batch'), /3\/3/);
  assert.equal(await page.isHidden('#group-retry'), true);
  assert.equal(await page.isHidden('#group-force'), true);
  for (const value of ['source', 'official', 'local']) {
    await page.selectOption('#group-channel', value);
    await page.click('#group-update');
    assert.ok(await page.evaluate(v => window.calls.includes(v), value));
  }
  assert.deepEqual(errors, []);
});

test('macOS 启动权限提示支持拒绝、打开对应设置和重新检查，不阻塞引擎选择', {skip: !chrome}, async t => {
  const { page, errors } = await launcherFixture(t);
  assert.ok(await page.locator('#mac-access').isHidden());
  await page.evaluate(() => {
    window.opened = [];
    window.morai.openMacSettings = async section => { window.opened.push(section); };
    window.morai.checkMacAccess = async () => window.simulateState({
      macAccess: {desktop:'available', documents:'available', downloads:'available', network:'available'}
    });
    window.simulateState({checkingMacAccess: 'desktop'});
  });
  assert.match(await page.innerText('#mac-access-summary'), /桌面/);
  assert.ok(await page.isDisabled('#mac-access-check'));
  await page.evaluate(() => window.simulateState({checkingMacAccess:false,
    macAccess: {desktop:'denied', documents:'available', downloads:'available', network:'offline'}}));
  assert.ok(await page.isVisible('#mac-access-list'));
  assert.match(await page.innerText('#mac-access-list'), /桌面 · 访问受限/);
  assert.match(await page.innerText('#mac-access-list'), /未连接局域网/);
  await page.click('#mac-access-files');
  await page.click('#mac-access-network');
  assert.deepEqual(await page.evaluate(() => window.opened), ['files', 'network']);
  await page.click('#mac-access-check');
  assert.match(await page.innerText('#mac-access-summary'), /均可访问/);
  assert.ok(await page.isHidden('#mac-access-list'));
  assert.ok(await page.isEnabled('#engine-picker'));
  assert.deepEqual(errors, []);
});

test('启动器自动发现不自动添加，保存后只展示所选引擎', {skip: !chrome}, async t => {
  const { page, errors } = await launcherFixture(t);
  assert.equal(await page.locator('#engine-list article:visible').count(), 0);
  await page.click('#engine-picker');
  assert.equal(await page.locator('#engine-dialog input:checked').count(), 0);
  assert.equal(await page.getByRole('checkbox',{name:'Kimi Code'}).isDisabled(), true);
  await page.getByRole('checkbox',{name:'WorkBuddy'}).check();
  await page.getByRole('checkbox',{name:'豆包'}).check();
  await page.click('#engine-scan');
  assert.equal(await page.locator('#engine-dialog input:checked').count(), 2);
  assert.match(await page.textContent('#engine-save'), /重启/);
  await page.click('#engine-save');
  await page.locator('#workbuddy-panel').waitFor();
  assert.equal(await page.locator('#engine-list article:visible').count(), 2);
  await page.click('#engine-picker');
  await page.getByRole('checkbox',{name:'WorkBuddy'}).uncheck();
  await page.getByRole('checkbox',{name:'豆包'}).uncheck();
  await page.click('#engine-save');
  await page.locator('#engine-empty').waitFor();
  assert.equal(await page.locator('#engine-list article:visible').count(), 0);
  assert.deepEqual(errors, []);
});

test('全局听写支持侧键、键盘录入与按住说话，切换时保留配对和原停顿设置', {skip: !chrome}, async t => {
  const { page, errors } = await launcherFixture(t);
  await page.setViewportSize({ width: 740, height: 620 });
  await page.evaluate(() => {
    const voiceInput = { enabled: true, paired: true, registered: true, activity: 'idle', resident: false, mode: 'auto',
      shortcut: 'Ctrl+Alt+Space', silenceMs: 2300, devices: [], mic: 'default', worker: { status: 'sleep' } };
    window.morai.speechPlans = async () => ({ plans: [] });
    window.morai.saveVoiceInput = async settings => {
      window.saved = settings;
      window.simulateState({ voiceInput: { ...voiceInput, ...settings } });
      return { ...voiceInput, ...settings };
    };
    window.simulateState({ voiceInput });
  });
  await page.click('#voice-open');
  assert.equal(await page.inputValue('#voice-trigger'), 'toggle');
  assert.equal(await page.isChecked('#voice-online-terms'), false);
  assert.match(await page.textContent('.voice-terms'), /百度和必应/);
  await page.check('#voice-online-terms');
  await page.selectOption('#voice-trigger', 'hold');
  assert.equal(await page.isVisible('#voice-silence-field'), true);
  await page.selectOption('#voice-shortcut', 'Mouse5');
  assert.match(await page.textContent('#voice-key-hint'), /前进/);
  await page.click('#voice-bind');
  await page.keyboard.press('a');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#voice-shortcut'), 'Mouse5');
  await page.click('#voice-bind');
  await page.keyboard.press('Control+Shift+K');
  assert.equal(await page.inputValue('#voice-shortcut'), 'Ctrl+Shift+K');
  await page.click('#voice-bind');
  const box = await page.locator('#voice-bind').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp.send('Input.dispatchMouseEvent', { type, button: 'back', x: box.x + 8, y: box.y + 8,
      buttons: type === 'mousePressed' ? 8 : 0, clickCount: 1 });
  }
  assert.equal(await page.inputValue('#voice-shortcut'), 'Mouse4');
  assert.match(await page.textContent('#voice-key-hint'), /后退/);
  await page.click('#voice-apply');
  assert.deepEqual(await page.evaluate(() => window.saved), {
    paired: true, enabled: true, resident: false, mode: 'auto', shortcut: 'Mouse4', trigger: 'hold',
    mic: 'default', silenceMs: 2300, onlineTerms: true
  });
  assert.equal(await page.isChecked('#voice-online-terms'), true);
  assert.match(await page.textContent('#voice-label'), /鼠标侧键 1/);
  await page.selectOption('#voice-trigger', 'toggle');
  assert.equal(await page.isVisible('#voice-silence-field'), true);
  assert.deepEqual(errors, []);
});

test('Mac 启动器可直接选择本机 CPU 方案，不显示 Windows 全局快捷键', {skip: !chrome}, async t => {
  const { page, errors } = await launcherFixture(t);
  await page.evaluate(() => {
    const plans = { label: 'Mac · CPU 流式识别', revision: 'first', plans: [
      { id: 'low', title: '低 · 轻量', label: 'Zipformer', missing: ['下载 Zipformer'] },
      { id: 'medium', title: '中 · 均衡', label: 'Paraformer + SenseVoice', missing: [] },
      { id: 'high', title: '高 · 精细', label: 'Paraformer + Qwen3-ASR 0.6B', missing: [] }
    ] };
    window.morai.speechPlans = async () => plans;
    window.morai.applySpeechPlan = async (id, revision) => {
      window.applied = [id, revision];
      return { ...plans, plans: plans.plans.map(p => ({ ...p, active: p.id === id })) };
    };
    window.morai.openLink = async link => { window.lastLink = link; };
    window.simulateState({ managementUrl: 'http://127.0.0.1/settings', voiceInput: null });
  });
  await page.click('#voice-open');
  const options = page.locator('#host-profile-tiers button');
  await options.first().waitFor();
  assert.equal(await options.count(), 3);
  assert.equal(await page.locator('#voice-global').isVisible(), false);
  assert.match(await page.textContent('#host-profile-current'), /Mac.*CPU/);
  await options.first().click();
  assert.equal(await page.locator('#host-profile-save').isEnabled(), false);
  assert.match(await page.textContent('#host-profile-hint'), /下载 Zipformer/);
  await options.last().click();
  await page.click('#host-profile-save');
  await page.locator('#host-profile-tiers button[aria-pressed=true]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.applied), ['high', 'first']);
  await page.click('#host-profile-open');
  assert.equal(await page.evaluate(() => window.lastLink), 'speech');
  assert.deepEqual(errors, []);
});
