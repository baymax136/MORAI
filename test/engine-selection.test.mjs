import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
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
    cwd: new URL('../', import.meta.url), windowsHide: true, stdio: ['ignore','ignore','pipe','ipc'],
    env: { ...process.env, MORAI_DATA_DIR: dir, MORAI_ENABLED_ENGINES: '', MORAI_CDP_RECOVERY: '1',
      MORAI_GUARD: '1', MORAI_DESKTOP_PID: String(process.pid),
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
  const profile = '/api/machine/avatar';
  assert.equal(machine.capabilities.machineAvatar, true);
  assert.equal((await fetch(origin + profile)).status, 401);
  const saveAvatar = input => fetch(origin + profile, { method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' },
    body: JSON.stringify(input) });
  assert.equal((await (await request(profile)).json()).canEdit, true);
  const data = { id: machine.id, image: '', color: '#123456' };
  assert.equal((await saveAvatar(data)).status, 200);
  assert.equal((await (await request(profile)).json()).color, data.color);
  assert.ok(!(await saveAvatar({ ...data, id: 'wrong' })).ok);
  assert.ok(!(await saveAvatar({ ...data, image: 'https://example.invalid/photo' })).ok);
  assert.equal((await (await request(profile)).json()).color, data.color);
  for (const asset of ['/client-identity.js', '/machine-avatar.js', '/identity.css', '/client-icons/codex.png']) {
    assert.equal((await request(asset)).status, 200);
  }
  const processes = '/api/control/processes';
  assert.equal((await fetch(origin + processes)).status, 401);
  const guard = await (await request(processes)).json();
  assert.equal(guard.supervised, true);
  assert.equal(guard.webPid, child.pid);
  assert.deepEqual(guard.apps, []);
  const post = (path, body) => fetch(origin + path, { method: 'POST',
    headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const modal = '/api/control/dialog';
  assert.equal((await request('/desktop-dialog.js')).status, 200);
  assert.equal((await fetch(origin + modal, { method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: '{}' })).status, 403);
  assert.equal((await post(modal, {})).status, 400);
  assert.deepEqual(await (await post(modal, { client: 'codex' })).json(), { open: false });
  assert.deepEqual(await (await post(modal, { client: 'workbuddy' })).json(), { open: false });
  const draft = '/api/control/desktop-draft';
  assert.equal((await fetch(origin + draft, { method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: '{"client":"instant"}' })).status, 403);
  const unbound = await post(draft, { client: 'instant' });
  assert.equal(unbound.status, 409);
  assert.equal(unbound.headers.get('cache-control'), 'no-store');
  assert.equal((await post(processes, { action: 'prepare', id: 'shell', intent: 'start', pid: 1 })).status, 400);
  assert.equal((await post(processes, { action: 'restart-morai' })).status, 400);
  const { speech } = await (await request('/api/configuration/speech/local')).json();
  assert.equal(speech.bundles, true);
  assert.equal((await post('/api/configuration/speech', { bundle: 'invalid', revision: speech.revision })).status, 400);
  assert.equal((await post('/api/configuration/speech', { bundle: 'high', revision: 'old' })).status, 409);
  assert.equal((await fetch(origin + '/api/configuration/client-versions')).status, 401);
  assert.deepEqual((await (await request('/api/configuration/client-versions')).json()).clients, []);
  assert.equal((await fetch(origin + '/api/configuration/software')).status, 401);
  const software = await (await request('/api/configuration/software')).json();
  assert.equal(software.items.length, 11);
  assert.ok(software.items.every(item => !item.enabled));
  const invalid = await fetch(origin + '/api/configuration/software', { method: 'POST',
    headers: { origin, cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'install', id: 'x', command: 'unexpected' }) });
  assert.equal(invalid.status, 400);
  assert.deepEqual(machine.capabilities.desktopRecovery || [], []);
  assert.deepEqual((await (await request('/api/threads')).json()).threads, []);
  assert.deepEqual((await (await request('/api/quotas')).json()).quotas, {});
  assert.equal((await request('/api/rate-limits')).status, 403);
  assert.equal((await request('/api/agents/workbuddy/threads')).status, 404);
  assert.equal((await request('/preview-zoom.js')).status, 200);
  const replies = [];
  child.on('message', message => replies.push(message));
  assert.equal((await post(processes, { action: 'restart-morai', confirm: true })).status, 202);
  for (let i = 0; i < 30 && !replies.includes('relaunch'); i++) await pause(30);
  assert.ok(replies.includes('relaunch'));
});

test('仅启用五个 CLI 的独立主机可完成配对、建会话、发消息、回读和续聊', {
  skip: !['win32', 'darwin'].includes(process.platform), timeout: 50000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-cli-host-'));
  const env = { ...process.env, MORAI_DATA_DIR: dir, MORAI_CDP_RECOVERY: '0', MORAI_CODEX_RECOVERY: '0' };
  const contracts = {
    'codex-cli': ['MORAI_CODEX_CLI', [{type:'thread.started',thread_id:'native'}, {type:'item.completed',item:{type:'agent_message',text:'ok'}}, {type:'turn.completed'}]],
    'antigravity-cli': ['MORAI_ANTIGRAVITY_CLI', [{event:'result',result:{status:'SUCCESS',response:'ok',conversation_id:'native'}}]],
    'claude-code': ['MORAI_CLAUDE_CLI', [{type:'result',subtype:'success',result:'ok',session_id:'native'}]],
    'deepseek-harness': ['MORAI_DEEPSEEK_CLI', [{type:'final',reason:{kind:'completed'},sessionId:'native',text:'ok'}]],
    opencode: ['MORAI_OPENCODE_CLI', [{type:'text',sessionID:'native',part:{text:'ok'}},{type:'step_finish',sessionID:'native'}]]
  };
  env.MORAI_ENABLED_ENGINES = Object.keys(contracts).join(',');
  for (const [id, [variable, events]] of Object.entries(contracts)) {
    env[variable] = join(dir, id + '.mjs');
    await writeFile(env[variable], [
      'if(process.argv.includes("--help"))process.exit(0);',
      'let text=""; for await(const b of process.stdin) text+=b;',
      'if(text.includes("second")!==process.argv.includes("native"))process.exit(2);',
      'for(const item of ' + JSON.stringify(events) + ') console.log(JSON.stringify(item));'
    ].join('\n'));
  }
  const child = spawn(process.execPath, ['server.mjs','--local-only'], {
    env, cwd: new URL('../', import.meta.url), windowsHide: true, stdio: ['ignore','pipe','pipe']
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exited;
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  for (let n = 0; n < 150 && !output.includes('/settings#manage=') && child.exitCode == null; n++) await pause(100);
  const origin = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(origin);
  const headers = { origin, 'content-type':'application/json' };
  const call = (path, body) => fetch(origin + path, { headers, method: body ? 'POST' : 'GET', body: JSON.stringify(body) });
  const { code } = JSON.parse(await readFile(join(dir, 'pairing.json')));
  const paired = await call('/api/pair', {code});
  headers.cookie = paired.headers.get('set-cookie').split(';')[0];
  const machine = await (await call('/api/machine')).json();
  assert.deepEqual(machine.agents.map(item => item.id), Object.keys(contracts));
  for (const {id} of machine.agents) {
    const base = '/api/agents/' + id + '/threads';
    const response = await call(base, {requestId:randomUUID(), cwd:dir});
    assert.equal(response.status, 201);
    const {threadId} = await response.json();
    for (const text of ['first', 'second']) {
      const sent = await call(base + '/' + threadId + '/send', {text, requestId:randomUUID()});
      assert.equal(sent.status, 202);
      let history;
      for(let n=0;n<100;n++) {
        history = await (await call(base + '/' + threadId + '/history')).json();
        if (history.turns.at(-1)?.status === 'completed' && history.items.at(-2)?.text === text) break;
        await pause(40);
      }
      assert.equal(history.items.at(-1)?.text, 'ok', id + ' ' + JSON.stringify(history));
      assert.equal(history.items.at(-2).text, text);
    }
    assert.equal((await (await call(base)).json()).threads.length, 1);
  }
});

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

async function launcherFixture(t, firstRun = false) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
    if (!['desktop/index.html','desktop/renderer.js','desktop/voice-shortcuts.js','desktop/diagnostics-ui.js','desktop/styles.css',
      'lib/engine-selection.mjs','public/error-text.js','public/primary-overview.js','public/primary-overview.css',
      'public/configuration-software.js','public/configuration-software.css','public/machine-avatar.js','public/identity.css'].includes(path)) {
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
  await page.addInitScript(({modes, catalog, firstRun}) => {
    const state = {mode:'cdp-guard', modes, logs:[], engines:[], cdp:{supported:true}, server:'running', firstRun};
    let render;
    window.simulateState = update => render({...Object.assign(state, update)});
    window.morai = {
      getState: async () => state, onState: fn => {render = fn;},
      setCloseAction: async closeAction => Object.assign(state, {closeAction}),
      setMode: async mode => Object.assign(state, {mode}),
      discoverEngines: async () => catalog.map(item => ({...item, installed:item.id !== 'kimi'})),
      selectEngines: async engines => {state.engines = engines; render({...state}); return state;}
    };
  }, {modes:launcherModes('win32'),catalog:engineCatalog,firstRun});
  await page.goto('http://127.0.0.1:' + server.address().port + '/desktop/index.html');
  assert.deepEqual(errors, []);
  return { page, errors };
}

test('桌面常规设置可更改本机头像和背景颜色，图片预览后才提交', { skip: !chrome }, async t => {
  const { page, errors } = await launcherFixture(t);
  await page.evaluate(() => {
    const profile = { id: 'one', name: 'baymax', color: '#125a78', image: '' };
    window.morai.machineAvatar = async value => {
      if (value) window.savedAvatar = value;
      return { ...profile, ...value };
    };
    window.morai.configurationGet = () => Promise.reject(Error('离线测试'));
  });
  await page.click('#settings-open');
  const area = page.locator('#machine-avatar-editor');
  await area.getByText('baymax', { exact:true }).waitFor();
  assert.equal(await area.locator('.machine-avatar').innerText(), 'B');
  await area.locator('input[type=color]').fill('#ffdc01');
  await area.locator('input[type=file]').setInputFiles('public/client-icons/codex.png');
  await area.locator('img').evaluate(img => img.decode());
  assert.equal(await page.evaluate(() => window.savedAvatar), undefined);
  await area.getByText('保存头像').click();
  const result = await page.evaluate(() => window.savedAvatar);
  assert.equal(result.color, '#ffdc01');
  assert.equal(result.id, 'one');
  assert.match(result.image, /^data:image\/png;base64,/);
  await area.getByText('使用首字').click();
  await area.getByText('保存头像').click();
  assert.equal(await page.evaluate(() => window.savedAvatar.image), '');
  assert.deepEqual(errors, []);
});

test('桌面 Codex 弹窗默认手动处理，启用自动关闭仅处理标记为安全的提示', { skip: !chrome }, async t => {
  const { page, errors } = await launcherFixture(t);
  await page.evaluate(() => {
    window.simulateState({ engines: ['codex'], cdp: { supported: true, running: true, cdp: true } });
    window.popup = { threadId: 'fixture', title: '键盘快捷键', operation: 'dialog:1', version: 'a',
      buttons: [{ id: 'b', label: '关闭' }], auto: true };
    window.choices = [];
    window.morai.codexDialog = async choice => {
      if (!choice) return window.handled ? { done: true } : window.popup;
      window.choices.push(choice);
      window.handled = true;
      return { ok: true };
    };
  });
  assert.ok(!await page.isChecked('#codex-dialog-auto'));
  await page.click('#codex-dialog-check');
  await page.locator('#codex-dialog-result button').click();
  await page.locator('#codex-dialog-result').filter({ hasText: '弹窗已关闭' }).waitFor();
  await page.evaluate(() => { window.handled = false; window.popup.auto = false; });
  await page.check('#codex-dialog-auto');
  await page.waitForFunction(() => !document.querySelector('#codex-dialog-check').disabled);
  assert.equal(await page.evaluate(() => window.choices.length), 1);
  await page.uncheck('#codex-dialog-auto');
  await page.evaluate(() => { window.popup.auto = true; });
  await page.check('#codex-dialog-auto');
  await page.locator('#codex-dialog-result').filter({ hasText: '已自动关闭' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.choices.map(c => c.automatic)), [false, true]);
  assert.deepEqual(errors, []);
});

test('桌面功能自检无需后台和开发者模式，能发起、停止、复测、查看每项结果及导出', { skip: !chrome }, async t => {
  const { page, errors } = await launcherFixture(t);
  await page.setViewportSize({ width: 740, height: 620 });
  await page.evaluate(() => {
    window.simulateState({ server: 'stopped' });
    window.steps = [];
    let running = false, started = false;
    window.morai.diagnostics = async body => {
      const { action } = body;
      if (action !== 'status') window.steps.push(body);
      if (action === 'export') return { saved: true };
      if (action === 'start') { started = true; running = true; }
      if (action === 'stop') running = false;
      const entry = { id: 'codex-cli', label: 'Codex CLI' };
      return { choices: [entry], running, total: 1, done: running ? 0 : 1, rows: !started ? [] : [
        { ...entry, installed: true, status: running ? 'running' : 'fail', version: '1.2.3', checks: [
          { name: '首次发送与接收回复', status: 'pass', kind: 'mock' },
          { name: '在原会话继续对话', status: running ? 'running' : 'fail', kind: 'mock', detail: '请检查客户端版本' }
        ] }
      ] };
    };
  });
  await page.click('#diagnostics-open');
  const panel = page.locator('#client-diagnostics');
  await panel.getByLabel('选择自检客户端').selectOption('codex-cli');
  await panel.getByRole('button', { name: '开始自检' }).click();
  await panel.getByRole('button', { name: '停止自检' }).click();
  await panel.getByText('首次发送与接收回复', { exact: true }).waitFor();
  assert.equal(await panel.locator('.diagnostic-line .diagnostic-badge').allTextContents().then(items => items.join('/')), '通过/未通过');
  await panel.getByText('请检查客户端版本').waitFor();
  await panel.getByRole('button', { name: '单独复测' }).click();
  await panel.getByRole('button', { name: '导出报告' }).click();
  await panel.getByText('自检报告已保存。').waitFor();
  assert.deepEqual(await page.evaluate(() => window.steps), [
    { action: 'start', id: 'codex-cli' }, { action: 'stop' }, { action: 'retry', id: 'codex-cli' }, { action: 'export' }
  ]);
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.deepEqual(errors, []);
});

test('启动器客户端管理可安装未启用的 CLI，显示更新提醒且不自动勾选', { skip: !chrome }, async t => {
  const { page, errors } = await launcherFixture(t);
  await page.setViewportSize({ width: 740, height: 620 });
  await page.evaluate(() => {
    window.steps = [];
    window.morai.software = async body => {
      if (body) window.steps.push(body);
      return { watch: true, writable: true, alerts: [{label:'OpenCode',detail:'有新版本'}], items: [
        {id:'claude-code', cli:'claude', label:'Claude Code', source:'WinGet', ready:true, scannedAt:Date.now(),
          installed:body?.action === 'install', version:body?.action === 'install' ? '2.1.358' : '' }
      ] };
    };
  });
  await page.click('#software-open');
  await page.getByText('OpenCode · 有新版本', { exact: true }).waitFor();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', {name:'一键安装'}).click();
  await page.locator('#desktop-software').getByText(/2\.1\.358/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.steps), [{action:'install', id:'claude-code'}]);
  assert.equal(await page.locator('#engine-list article:visible').count(), 0);
  assert.deepEqual(errors, []);
});

test('桌面首次打开引导按真实状态选择引擎、托盘和配对，完成后仅手动重看', {skip: !chrome}, async t => {
  const { page, errors } = await launcherFixture(t, true);
  await page.setViewportSize({ width: 740, height: 620 });
  await page.locator('#setup-dialog').waitFor();
  assert.ok(await page.isDisabled('#setup-next'));
  await page.evaluate(() => {
    window.morai.software = async () => ({ watch: true, writable: true, items: [] });
  });
  await page.click('#setup-software');
  await page.locator('#desktop-software').getByText('检查更新').waitFor();
  await page.click('#settings-close');
  assert.ok(await page.isDisabled('#setup-next'));
  await page.click('#setup-pick');
  await page.getByRole('checkbox', {name: 'WorkBuddy'}).check();
  await page.click('#engine-save');
  assert.match(await page.textContent('#setup-engines'), /WorkBuddy/);
  await page.click('#setup-next');
  await page.click('#setup-tray');
  assert.equal(await page.isDisabled('#setup-tray'), true);
  assert.equal(await page.inputValue('#mode'), 'cdp-guard');
  await page.click('#setup-mode summary');
  await page.click('#setup-cdp');
  assert.equal(await page.inputValue('#mode'), 'cdp');
  await page.evaluate(() => window.simulateState({ server: 'stopped' }));
  assert.ok(await page.isDisabled('#setup-next'));
  await page.evaluate(() => window.simulateState({ server: 'running', qrOrigin: 'http://localhost',
    qrEndpoints: [{origin: 'http://localhost', label: '本地'}], qrCode: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>' }));
  await page.click('#setup-next');
  assert.equal(await page.isVisible('#setup-qr'), true);
  assert.match(await page.textContent('#setup-connect'), /Wi-Fi/);
  await page.click('#setup-next');
  await page.reload();
  await page.locator('#engine-picker:enabled').waitFor();
  assert.ok(await page.isHidden('#setup-dialog'));
  await page.click('#settings-open');
  await page.click('#setup-open');
  await page.click('#setup-skip');
  assert.ok(await page.isHidden('#setup-dialog'));
  assert.deepEqual(errors, []);
});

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
      { ...self, name: '<Mac>', deviceId: 'mac-id', platform: 'Mac', online: false, batch: 'old', seen: Date.now() }
    ];
    window.calls = [];
    window.morai.groupUpdates = async (action, value) => {
      window.calls.push(action);
      if (action === 'force') window.forcedBatch = value;
      if (action.endsWith('-device')) {
        window.targeted = [action, value];
        Object.assign(members[1], { targetBatch: 'two', targetTitle: 'Mac 修复' });
      }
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
    await page.getByRole('button', { name: '仅更新此设备' }).click();
    assert.deepEqual(await page.evaluate(() => window.targeted), [value + '-device', 'mac-id']);
  }
  assert.match(await page.textContent('#group-machines'), /单独更新 · Mac 修复/);
  assert.match(await page.textContent('#group-batch'), /2\/2 已完成 · 1 台单独更新/);
  assert.equal(await page.isHidden('#group-retry'), true);
  assert.deepEqual(errors, []);
});

test('桌面网络入口在服务启动失败时仍可改端口，显示当前监听与下次启动设置', {skip: !chrome}, async t => {
  const { page, errors } = await launcherFixture(t);
  await page.setViewportSize({ width: 740, height: 620 });
  await page.evaluate(() => {
    window.simulateState({ server: 'failed', listener: { port: '', localOnly: false } });
    window.morai.saveListener = async listener => {
      if (listener.port === '8888') throw Error('端口 8888 已被占用');
      window.saved = listener;
      window.simulateState({ listener });
      return window.morai.getState();
    };
  });
  await page.click('#manage');
  assert.equal(await page.getAttribute('#network-port', 'placeholder'), '默认 8787');
  assert.ok(await page.isDisabled('#network-save'));
  await page.fill('#network-port', '8888');
  await page.click('#listener-save');
  assert.match(await page.innerText('#listener-status'), /被占用/);
  await page.selectOption('#network-scope', 'local');
  assert.match(await page.innerText('#listener-hint'), /127\.0\.0\.1/);
  await page.fill('#network-port', '');
  assert.match(await page.getAttribute('#network-port', 'placeholder'), /自动分配/);
  await page.click('#listener-save');
  assert.deepEqual(await page.evaluate(() => window.saved), { port: '', localOnly: true });
  await page.click('#settings-close');
  await page.evaluate(() => {
    window.simulateState({ server: 'running', activeListener: window.saved });
    window.morai.configurationGet = async () => ({
      config: { origins: [], ipv6Mode: 'auto', ipv6Address: '' }, listenHosts: ['127.0.0.1'], port: 50123, endpoints: []
    });
  });
  await page.click('#manage');
  assert.equal(await page.inputValue('#network-scope'), 'local');
  assert.match(await page.innerText('#network-listeners'), /127\.0\.0\.1:50123/);
  await page.fill('#network-port', '18900');
  await page.evaluate(() => window.simulateState({ logs: ['tick'] }));
  await page.click('#listener-save');
  assert.deepEqual(await page.evaluate(() => window.saved), { port: '18900', localOnly: true });
  assert.match(await page.innerText('#listener-status'), /重启服务/);
  assert.match(await page.innerText('#network-listeners'), /50123/);
  assert.ok(await page.locator('.settings-body').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.deepEqual(errors, []);
});

test('macOS 文件夹仅在点击时请求一次，返回窗口和重查网络均不触发文件请求', {skip: !chrome}, async t => {
  const { page, errors } = await launcherFixture(t);
  assert.ok(await page.locator('#mac-access').isHidden());
  await page.evaluate(() => {
    window.opened = [];
    window.morai.openMacSettings = async section => { window.opened.push(section); };
    window.picks = 0;
    window.morai.pickMacFolders = async () => ++window.picks === 1 ? 0 : 3;
    window.morai.checkMacNetwork = async () => window.simulateState({macNetwork: 'available'});
    window.simulateState({macNetwork: 'checking'});
  });
  assert.match(await page.innerText('#mac-access-summary'), /正在检查本地网络/);
  assert.ok(await page.isDisabled('#mac-access-check'));
  await page.evaluate(() => window.simulateState({macNetwork: 'offline'}));
  assert.match(await page.innerText('#mac-access-summary'), /未连接局域网/);
  assert.equal(await page.evaluate(() => window.picks), 0);
  await page.click('#mac-access-folders');
  assert.match(await page.innerText('#mac-access-selection'), /已取消/);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.simulateState({macNetwork: 'denied'});
    window.simulateState({});
  });
  assert.equal(await page.evaluate(() => window.picks), 1);
  await page.click('#mac-access-folders');
  assert.match(await page.innerText('#mac-access-selection'), /已选择 3 个/);
  await page.click('#mac-access-files');
  await page.click('#mac-access-disk');
  await page.click('#mac-access-network');
  assert.deepEqual(await page.evaluate(() => window.opened), ['files', 'disk', 'network']);
  await page.click('#mac-access-check');
  assert.match(await page.innerText('#mac-access-summary'), /文件夹按需访问.*本地网络连接检查通过/);
  assert.equal(await page.evaluate(() => window.picks), 2);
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
  await page.evaluate(() => {
    window.morai.speechPlans = async () => ({ following: ['speech', 'tts'], plans: [] });
  });
  await page.click('#host-profile-refresh');
  await page.getByText('已经随主机更新', { exact: true }).waitFor();
  assert.equal(await page.locator('#host-profile-save').isVisible(), false);
  assert.equal(await page.locator('#host-tts-open').isVisible(), false);
  assert.deepEqual(errors, []);
});
