import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { unzipSync } from 'fflate';
import { matchWorkspaceFolder } from '../lib/create-native.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';
import { kimiCompatibility, testedKimiVersion } from '../lib/providers/kimi/compatibility.mjs';
import { createThreadReads } from '../lib/thread-reads.mjs';
import { searchThreadTranscripts } from '../lib/thread-search.mjs';
import { createDesktopDialogs } from '../lib/desktop-dialog.mjs';
import { createCodexDrafts } from '../lib/codex-drafts.mjs';

const chrome = [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'
].find(existsSync);

const contentTypes = { html: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', svg: 'image/svg+xml' };
const modules = new Map([
  ['/android-pull-refresh.js', 'mobile/android-pull-refresh.js'],
  ['/android-pull-refresh.css', 'mobile/android-pull-refresh.css'],
  ['/chatgpt-page.js', 'lib/chatgpt-page.mjs'],
  ...['tunnel-crypto', 'tunnel-mux', 'relay-client', 'relay-origins'].map(name => [`/${name}.mjs`, `lib/${name}.mjs`]),
  ['/vendor/marked.js', 'node_modules/marked/lib/marked.esm.js'],
  ['/vendor/dompurify.js', 'node_modules/dompurify/dist/purify.es.mjs'],
  ['/vendor/html2canvas-pro.js', 'node_modules/html2canvas-pro/dist/html2canvas-pro.esm.js'],
  ['/vendor/katex/katex.mjs', 'node_modules/katex/dist/katex.mjs'],
  ['/vendor/katex/katex.css', 'node_modules/katex/dist/katex.min.css']
]);

async function serveFrontend(path, res) {
  const name = modules.get(path) ?? (path === '/' ? 'public/index.html' : `public${path}`);
  const file = await readFile(new URL(`../${name}`, import.meta.url)).catch(() => null);
  if (!file) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': (contentTypes[name.split('.').at(-1)] || 'application/octet-stream') + '; charset=utf-8' });
  res.end(file);
}

test('官网新访客只加载入口，手机旋转保持顶部，点连接后再启动会话功能', { skip: !chrome }, async t => {
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    serviceWorkers: 'block', userAgent: 'Mozilla/5.0 (Linux; Android 15; Mobile) AppleWebKit/537.36 Chrome/135 Mobile Safari/537.36' });
  page.setDefaultTimeout(6500);
  const site = 'https://morai.huivos.com';
  const scripts = [], errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', async route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== site) return route.abort();
    if (pathname === '/api/relay/info') return route.fulfill({ json: { mode: 'relay', authMode: 'subscription', publicOrigin: site } });
    if (pathname.startsWith('/api/')) return route.fulfill({ status: 401, json: {} });
    const name = modules.get(pathname) || (pathname === '/' ? 'public/index.html' : 'public' + pathname);
    const file = await readFile(new URL('../' + name, import.meta.url)).catch(() => null);
    if (!file) return route.fulfill({ status: 404, body: '' });
    if (route.request().resourceType() === 'script') scripts.push(pathname);
    const body = pathname === '/' ? file.toString().replace('src="/app.js?', 'src="/entry.js?') : file;
    await route.fulfill({ body, contentType: contentTypes[name.split('.').at(-1)] || 'application/octet-stream' });
  });
  await page.goto(site);
  await page.locator('#first-visit').waitFor();
  assert.match(await page.locator('#platform-install').innerText(), /安卓/);
  for (const [width, height] of [[390, 800], [844, 390], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await page.evaluate(() => Math.max(scrollY, document.getElementById('viewport').scrollTop)), 0);
  }
  assert.deepEqual(scripts, ['/entry.js']);
  await page.locator('#first-visit a[href="#pairing"]').click();
  await page.locator('#first-visit').waitFor({ state: 'hidden' });
  await page.locator('#pairing').waitFor();
  assert.equal(scripts.filter(id => id === '/app.js').length, 1);
  assert.equal(new Set(scripts).size, scripts.length);
  assert.deepEqual(errors, []);
});

test('客户端列表在各端和各台电脑默认留空，未加入的深链不会加载会话，安卓返回逐级退出', { skip: !chrome }, async t => {
  const clients = ['codex', 'workbuddy', 'kimi', 'kimi-2'].map(id => ({
    id, client: id.split('-')[0], label: id, accountLabel: id === 'kimi-2' ? '工作' : '默认'
  }));
  const machine = { id: 'host-one', agents: clients, allowedEngines: ['codex', 'kimi', 'workbuddy'], capabilities: {} };
  const loads = [];
  const server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type':'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname.endsWith('/threads')) {
      loads.push(pathname);
      return data({ threads: [], workspaces: [], machine });
    }
    if (pathname === '/api/quotas') {
      loads.push(searchParams.getAll('agent'));
      return data({quotas:{}});
    }
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath:chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: {width:390, height:780}, hasTouch: true });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.setDefaultTimeout(5000);
  const origin = 'http://127.0.0.1:' + server.address().port;
  const back = () => page.evaluate(() => window.__moraiHandleBack());
  await page.goto(origin + '/?agent=workbuddy&thread=outside');
  await page.locator('#choose-clients').click();
  assert.deepEqual(loads, []);
  assert.equal(await page.locator('.client-options input:checked').count(), 0);
  await page.fill('.client-filter', '工作');
  await page.locator('.client-options input').check();
  await page.fill('.client-filter', '');
  await page.click('.client-actions .primary');
  await page.getByText('暂无 kimi-2 会话。').waitFor();
  assert.deepEqual(loads, ['/api/agents/kimi-2/threads']);
  await page.reload();
  await page.getByText('暂无 kimi-2 会话。').waitFor();
  await page.click('#settings-trigger');
  assert.equal(await page.locator('#settings-client-list .settings-client-item').count(), 1);
  await page.click('#manage-clients');
  assert.equal(await page.locator('.client-options input:checked').count(), 1);
  assert.equal(await back(), true);
  await page.locator('#settings-menu').waitFor();
  assert.equal(await back(), true);
  assert.equal(await back(), false);
  assert.deepEqual(loads.filter(Array.isArray).at(-1), ['kimi-2']);
  await page.click('#settings-trigger');
  await page.click('#settings-open-full');
  await page.locator('#configuration').waitFor();
  await page.click('#config-nav-toggle');
  assert.equal(await back(), true);
  assert.equal(await page.locator('#config-nav-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(await back(), true);
  await page.waitForURL(url => url.pathname === '/');
  await page.evaluate(async () => {
    const { openWorkspaceFilesSheet } = await import('/workspace-files.js');
    openWorkspaceFilesSheet({
      showSheet() {
        const sheet = document.getElementById('sheet');
        sheet.showModal();
        const content = document.getElementById('sheet-content');
        content.replaceChildren();
        return content;
      },
      api: async path => path.includes('/files?') ? { entries: path.includes('path=src') ?
        [{ name:'sample.txt', relPath:'src/sample.txt' }] : [{ name:'src', relPath:'src', isDir:true }] } :
        { text: '预览内容', size:12, kind:'text' },
      agentBase: () => '/api', threadId: 'test', defaultTab: 'browse'
    });
  });
  await page.click('.workspace-file-main');
  await page.getByText('sample.txt', {exact:true}).click();
  await page.locator('.workspace-preview-code').waitFor();
  await page.getByRole('button', {name:'全屏预览'}).click();
  await page.getByRole('button', {name:'隐藏操作栏'}).click();
  assert.equal(await back(), true);
  assert.equal(await page.locator('.workspace-file-preview').isVisible(), false);
  assert.equal(await page.locator('.workspace-file-main').innerText(), 'sample.txt');
  assert.equal(await back(), true);
  await page.locator('.workspace-file-main').getByText('src', {exact:true}).waitFor();
  assert.equal(await back(), true);
  assert.equal(await page.locator('#sheet').isVisible(), false);
  machine.id = 'host-two';
  await page.goto(origin);
  await page.locator('#choose-clients').waitFor();
  machine.id = 'host-one';
  await page.addInitScript(() => { window.Capacitor = { getPlatform: () => 'android' }; });
  await page.goto(origin);
  await page.locator('#choose-clients').waitFor();
  await page.click('#choose-clients');
  await page.locator('.client-options input[value=workbuddy]').check();
  await page.click('.client-actions .primary');
  await page.getByText('暂无 workbuddy 会话。').waitFor();
  machine.agents = [];
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.locator('#choose-clients').waitFor();
  await page.click('#settings-trigger');
  await page.click('#manage-clients');
  await page.getByText(/电脑端尚无可用客户端/).waitFor();
  await page.click('.client-actions .primary');
  await page.locator('#choose-clients').waitFor();
  assert.deepEqual(errors, []);
});

test('手机设置可选择近讲并确认桌面重启，切换豆包后加载会话和远程入口', { skip: !chrome }, async t => {
  const machine = { id: 'fixture', name: '测试电脑', capabilities: { desktopRecovery: ['codex', 'antigravity', 'doubao', 'workbuddy'] },
    agents: ['Codex', 'Antigravity', 'doubao', 'WorkBuddy'].map(label => ({
      id: label.toLowerCase(), label: label === 'doubao' ? '豆包' : label,
      capabilities: { remoteControl: true, settings: label !== 'doubao', attachments: label !== 'doubao' }
    })) };
  const posts = [];
  const server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/control/processes') {
      if (req.method === 'GET') return data({ supervised: true, supported: true, desktopPid: 8, webPid: 9, guardPid: 10,
        apps: [{ id: 'codex', pid: 100, label: 'Codex', cdp: true, restartAll: true, forceRestartAll: true, clients: 1, windows: [
          { title: '当前对话', viewers: 1, connected: true, running: true },
          { title: '未发出', draft: true }, { title: '已离开', key: 'idle', canClose: true }] }] });
      let body = '';
      for await (const chunk of req) body += chunk;
      posts.push(JSON.parse(body));
      if (posts.at(-1).intent === 'restart-all') return data({ action: 'restart', token: 'all', cdp: true, windowCount: 3 });
      if (posts.at(-1).intent === 'force-restart-all') return data({ action: 'restart', token: 'force', cdp: true, forceRestartAll: true });
      return data({ closing: true });
    }
    if (pathname === '/api/control/cdp') {
      if (req.method === 'GET') return data({ action: 'restart', token: 'only-once' });
      let body = '';
      for await (const chunk of req) body += chunk;
      posts.push([searchParams.get('client'), JSON.parse(body)]);
      return data({ state: 'connected' });
    }
    if (pathname === '/api/machine') return data(machine);
    if (pathname.endsWith('/threads')) return data({ threads: [{ id: 'desktop-current', title: '桌面会话' }], workspaces: [], machine });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: state\ndata: {"connection":"live","threadId":"desktop-current","items":[],"turns":[],"approvals":[],"questions":[],"cdp":true}\n\n');
      return;
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 760 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.stack));
  await page.addInitScript(ids => localStorage.setItem('morai:client-list:v1:browser:fixture', JSON.stringify(ids)), machine.agents.map(entry => entry.id));
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.waitForURL(/thread=desktop-current/);
  await page.locator('#settings-trigger').click();
  await page.locator('[data-voice-focus=near]').click();
  assert.equal(await page.locator('[data-voice-focus=near]').getAttribute('aria-pressed'), 'true');
  const recording = await page.evaluate(async () => {
    const { focusMicrophone } = await import('/voice-focus.js');
    const ctx = new AudioContext();
    const input = ctx.createMediaStreamDestination();
    const osc = ctx.createOscillator();
    osc.connect(input);
    osc.start();
    const capture = await focusMicrophone(input.stream, 'near', ctx);
    const output = capture.stream.getAudioTracks()[0];
    const processed = !capture.fallback && output !== input.stream.getAudioTracks()[0];
    capture.dispose();
    const ended = output.readyState === 'ended';
    osc.stop();
    input.stream.getTracks().forEach(t => t.stop());
    await ctx.close();
    return { processed, ended };
  });
  assert.deepEqual(recording, { processed: true, ended: true });
  await page.locator('#desktop-connections').click();
  await page.locator('#sheet').getByText('Antigravity', { exact: true }).click();
  const confirm = page.getByRole('button', { name: '重启到 CDP 模式' });
  await confirm.waitFor();
  assert.equal(posts.length, 0);
  await confirm.click();
  await page.locator('#sheet').waitFor({ state: 'hidden' });
  assert.deepEqual(posts, [['antigravity', { confirm: true, token: 'only-once' }]]);
  await page.locator('#settings-trigger').click();
  await page.locator('#settings-client-list').getByText('豆包', { exact: true }).click();
  await page.waitForURL(/agent=doubao/);
  await page.locator('#settings-trigger').click();
  await page.locator('#quick-remote').waitFor();
  assert.equal(await page.locator('#add-trigger').isHidden(), true);
  machine.capabilities.processManagement = true;
  await page.reload();
  await page.locator('#settings-trigger').click();
  await page.locator('#desktop-connections').click();
  await page.locator('.process-window').last().waitFor();
  assert.match(await page.locator('.process-list').innerText(), /3 个窗口 · 1 个客户端/);
  assert.match(await page.locator('.process-window').nth(1).innerText(), /有草稿/);
  assert.equal(await page.locator('.process-window button').count(), 1);
  page.once('dialog', d => d.accept());
  await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/control/processes') && r.request().method() === 'GET'),
    page.locator('.process-window button').click()]);
  assert.deepEqual(posts.at(-1), { action: 'close-window', key: 'idle', confirm: true });
  let prompt;
  page.once('dialog', d => { prompt = d.message(); return d.accept(); });
  await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/control/processes') && r.request().method() === 'GET'),
    page.getByRole('button', { name: '关闭全部窗口并重启' }).click()]);
  assert.match(prompt, /全部 3 个窗口并重启.*只保留一个窗口/);
  assert.deepEqual(posts.slice(-2), [{ action: 'prepare', id: 'codex', intent: 'restart-all' },
    { action: 'run', id: 'codex', token: 'all', confirm: true }]);
  const force = page.getByRole('button', { name: '全部强制重启', exact: true });
  const count = posts.length;
  for (const accept of [false, true]) {
    page.once('dialog', d => { prompt = d.message(); return accept ? d.accept() : d.dismiss(); });
    await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/control/processes') && r.request().method() === 'GET'),
      force.click()]);
    assert.match(prompt, /Codex、Work 和 Instant.*[\s\S]*中断.*草稿/);
    assert.equal(posts.length, count + (accept ? 3 : 1));
  }
  assert.deepEqual(posts.slice(-2), [{ action: 'prepare', id: 'codex', intent: 'force-restart-all' },
    { action: 'run', id: 'codex', token: 'force', confirm: true, forceRestartAll: true }]);
  assert.deepEqual(errors, []);
});

test('常用设置支持选择、排序和恢复默认，临时展开不改变选择，安卓与浏览器各自保存', { skip: !chrome }, async t => {
  const machine = { id: 'prefs', name: '电脑', agents: [], capabilities: {} };
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    if (pathname.startsWith('/api/')) {
      res.writeHead(200, {'Content-Type': 'application/json'});
      return res.end(JSON.stringify(pathname === '/api/machine' ? machine : {}));
    }
    return serveFrontend(pathname === '/settings' ? '/' : pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 670 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack));
  const open = async () => {
    await page.locator('#choose-clients').waitFor();
    await page.locator('#settings-trigger').tap();
  };
  const items = () => page.locator('[data-quick-setting]:visible').evaluateAll(rows => rows.map(row => row.dataset.quickSetting));
  const editor = page.locator('.quick-editor');
  const edit = () => page.locator('#quick-customize').tap();
  const action = name => editor.getByRole('button', { name, exact: true }).tap();
  const saved = () => page.evaluate(() => localStorage.getItem('morai:quick-settings:v1:browser'));
  await page.goto('http://127.0.0.1:' + server.address().port);
  await open();
  const initial = await items();
  assert.ok(initial.length <= 6 && initial.includes('quick-downloads'));
  assert.equal(await page.locator('#quick-auto-speak').isHidden(), true);
  await page.locator('#quick-show-all').tap();
  assert.equal(await page.locator('#quick-auto-speak').isVisible(), true);
  assert.equal(await page.locator('#quick-remote').isHidden(), true);
  await page.locator('#settings-trigger').tap();
  await open();
  assert.deepEqual(await items(), initial);
  await edit();
  await action('清空选择');
  assert.equal(await page.evaluate(() => window.__moraiHandleBack()), true);
  await editor.waitFor({ state: 'detached' });
  assert.deepEqual(await items(), initial);
  assert.equal(await saved(), null);
  await edit();
  await action('清空选择');
  for (const name of ['桌宠大小','下载记录与进度','全局翻译']) {
    await editor.getByRole('checkbox', {name, exact:true}).tap();
  }
  await action('上移 下载记录与进度');
  await action('保存');
  const chosen = ['quick-downloads', 'quick-pet-size', 'quick-translate-enabled'];
  assert.deepEqual(await items(), chosen);
  assert.deepEqual(JSON.parse(await saved()), chosen);
  assert.equal(await page.locator('#quick-pet-size-presets').isVisible(), true);
  assert.equal(await page.locator('#quick-pet-opacity-presets').isHidden(), true);
  await page.locator('#quick-translate-enabled').tap();
  await page.locator('#quick-translate-display-row').waitFor();
  await page.reload();
  await open();
  assert.deepEqual(await items(), chosen);
  await page.locator('#quick-show-all').tap();
  await page.locator('#settings-open-full').tap();
  await page.locator('[data-start-target="preferences"]').tap();
  const more = page.locator('.config-sections > #config-more-quick.config-panel');
  await more.waitFor();
  assert.equal(await more.locator('#quick-auto-speak').count(), 0);
  assert.equal(await page.locator('#config-voice #config-auto-speak').count(), 1);
  await page.locator('#config-nav-toggle').tap();
  await page.locator('#config-nav-more-quick').tap();
  assert.equal(new URL(page.url()).hash, '#config-more-quick');
  assert.equal(await more.locator('h2').textContent(), '更多常用设置');
  assert.equal((await more.boundingBox()).x, (await page.locator('#config-preferences').boundingBox()).x);
  assert.equal((await more.boundingBox()).width, (await page.locator('#config-preferences').boundingBox()).width);
  assert.equal(await more.locator('#quick-pet-size, #quick-downloads, #quick-translate-enabled').count(), 0);
  assert.equal(await more.locator('#quick-show-voice, #quick-theme-group').count(), 0);
  assert.equal(await more.locator('#quick-remote').isHidden(), true);
  await more.locator('[data-pet-opacity="75"]').tap();
  assert.equal(await more.locator('#quick-pet-opacity').inputValue(), '75');
  await more.locator('[data-lock-for="pet-opacity"]').tap();
  assert.equal(await more.locator('#quick-pet-opacity').isDisabled(), true);
  assert.equal(await more.locator('#quick-pet-opacity-reset').isDisabled(), true);
  assert.equal(await more.locator('[data-pet-opacity="100"]').isDisabled(), true);
  assert.ok(await more.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.goBack();
  await open();
  assert.deepEqual(await items(), chosen);
  await page.locator('#quick-show-all').tap();
  assert.equal(await page.locator('#settings-menu #quick-pet-opacity').inputValue(), '75');
  assert.equal(await page.locator('#quick-pet-opacity').isDisabled(), true);
  await edit();
  await action('清空选择');
  await action('保存');
  await page.reload();
  await open();
  assert.deepEqual(await items(), []);
  assert.equal(await page.locator('.quick-settings-empty').isVisible(), true);
  await edit();
  await action('恢复默认');
  await action('保存');
  assert.deepEqual(await items(), initial);
  assert.equal(await page.locator('#quick-translate-enabled').isChecked(), true);
  await page.addInitScript(() => {
    window.moraiFileSaver = {};
    localStorage.setItem('morai:quick-settings:v1:android', '["quick-auto-speak","no-such-option","quick-auto-speak"]');
  });
  await page.reload();
  await open();
  assert.deepEqual(await items(), ['quick-auto-speak']);
  await page.locator('#settings-open-full').tap();
  await page.locator('#config-nav-toggle').tap();
  await page.locator('#config-nav-more-quick').tap();
  await page.reload();
  await more.waitFor();
  assert.equal(await more.locator('#quick-voice-focus').count(), 0);
  assert.equal(await page.locator('#config-voice #config-voice-focus').count(), 1);
  await page.waitForFunction(() => {
    const top = document.getElementById('config-more-quick').getBoundingClientRect().top;
    return top >= 0 && top < 100 && document.getElementById('config-nav-current').textContent === '更多常用设置';
  });
  assert.equal(await more.locator('#quick-pet-opacity').isEnabled(), true);
  assert.equal(await more.locator('#quick-auto-speak').count(), 0);
  await more.locator('#quick-translate-enabled').uncheck();
  assert.equal(await page.locator('#config-translate-enabled').isChecked(), false);
  const settingsSection = async hash => {
    await page.locator('#config-nav-toggle').tap();
    await page.locator('#config-nav a[href="#' + hash + '"]').tap();
  };
  await settingsSection('config-translation');
  await page.locator('#config-translate-enabled').check();
  await settingsSection('config-more-quick');
  await more.locator('#quick-translate-display-row').waitFor();
  assert.equal(await more.locator('#quick-translate-enabled').isChecked(), true);
  await more.locator('[data-lock-for="translate-enabled"]').tap();
  assert.equal(await page.locator('#config-translate-enabled').isDisabled(), true);
  assert.equal(await page.locator('#config-translate-display').isDisabled(), true);
  await settingsSection('config-translation');
  await page.locator('#config-translation [data-lock-for="translate-enabled"]').tap();
  assert.equal(await more.locator('#quick-translate-enabled').isEnabled(), true);
  assert.deepEqual(errors, []);
});

test('手机默认紧凑，宽松只增加间距，页面缩放独立改变按钮大小', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t, {
    hasTouch: true, threads: [{ id: 'aaaa', title: '布局检查' }],
    onStream(threadId, send) { send({ threadId, connection: 'live', canSend: true, items: [], turns: [] }); },
    async setup(page) { await page.setViewportSize({ width: 390, height: 800 }); }
  });
  const density = page.locator('#control-density');
  const scale = page.locator('#config-page-scale');
  const measure = async () => {
    await page.locator('#send').waitFor();
    return page.evaluate(() => {
      const size = el => {
        const rect = el.getBoundingClientRect();
        return [rect.width, rect.height, getComputedStyle(el).fontSize];
      };
      return {
        buttons: ['#settings-trigger', '#activity-trigger', '#send', '#send svg', '#add-trigger', '#thread-log-trigger'].map(sel =>
          size(document.querySelector(sel))),
        gaps: ['.topbar-inner', '#quick-tools', '#composer .composer-tools'].map(sel =>
          parseFloat(getComputedStyle(document.querySelector(sel)).columnGap))
      };
    });
  };
  assert.equal(await density.inputValue(), 'compact');
  assert.equal(await scale.inputValue(), '100');
  const compact = await measure();
  await page.click('#settings-trigger');
  await page.click('#settings-open-full');
  await page.click('[data-start-target="preferences"]');
  await density.selectOption({ label: '宽松' });
  await page.goBack();
  const spacious = await measure();
  assert.ok(compact.buttons.every(([w,h]) => w > 0 && h > 0));
  assert.deepEqual(spacious.buttons, compact.buttons);
  assert.ok(spacious.gaps.every((gap,i) => gap > compact.gaps[i]));
  await page.reload();
  assert.equal(await density.inputValue(), 'comfortable');
  assert.equal(await scale.inputValue(), '100');
  await page.click('#settings-trigger');
  await page.click('#settings-open-full');
  await page.click('[data-start-target="preferences"]');
  await scale.fill('125');
  await page.goBack();
  const larger = await measure();
  assert.ok(larger.buttons.every(([w,h],i) => w > compact.buttons[i][0] && h > compact.buttons[i][1]));
  await page.evaluate(() => localStorage.removeItem('morai:browser-density'));
  await page.reload();
  assert.equal(await density.inputValue(), 'compact');
  assert.equal(await scale.inputValue(), '125');
  assert.deepEqual((await measure()).buttons, larger.buttons);
  assert.deepEqual(errors, []);
});

test('页面缩放与文字大小各自锁定，重置和远程同步只影响未锁定项', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t);
  const open = async () => {
    await page.click('#settings-trigger');
    await page.click('#settings-open-full');
    await page.click('[data-start-target="preferences"]');
  };
  await open();
  const scale = page.locator('#config-page-scale');
  const text = page.locator('#config-text-scale');
  const reset = page.locator('#config-reset-scale');
  const lock = key => page.locator('#config-browser [data-lock-for="' + key + '"]');
  const change = (control, value) => control.evaluate((el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('input'));
    el.dispatchEvent(new Event('change'));
  }, value);
  await change(scale, '108');
  await change(text, '116');
  await lock('page-scale').click();
  assert.equal(await scale.isDisabled(), true);
  assert.equal(await text.isEnabled(), true);
  await reset.click();
  assert.equal(await scale.inputValue(), '108');
  assert.equal(await text.inputValue(), '100');
  assert.equal(await reset.isDisabled(), true);
  await change(text, '113');
  await lock('text-scale').click();
  assert.equal(await reset.isDisabled(), true);
  await page.goBack();
  await page.route('**/api/ui-preferences*', route => route.fulfill({ json: {
    updatedAt: 'new', bucketValues: { 'page-scale': '40', 'text-scale': '180' }, shared: { theme: 'dark' }
  } }));
  await page.reload();
  await page.locator('html[data-theme=dark]').waitFor();
  await open();
  assert.equal(await scale.isDisabled(), true);
  assert.equal(await text.isDisabled(), true);
  assert.deepEqual(await page.locator('.setting-scale output').allTextContents(), ['108%', '113%']);
  await lock('page-scale').click();
  await reset.click();
  assert.equal(await text.inputValue(), '113');
  assert.equal(await reset.isDisabled(), true);
  assert.deepEqual(errors, []);
});

test('手机会话面板置顶电脑选项卡，横滑不撑宽面板，新建会话和工作区同排', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t, {
    hasTouch: true, capabilities: { chatgptModes: true, cdp: true },
    threads: Array.from({ length: 16 }, (_, i) => ({ id: 't' + i, title: '项目进度 ' + (i + 1) })),
    onStream(threadId, send) { send({ threadId, connection: 'live', canSend: true, items: [], turns: [], questions: [], approvals: [] }); },
    async setup(page) {
      await page.setViewportSize({ width: 390, height: 800 });
      await page.addInitScript(() => {
        localStorage.setItem('morai:thread-tab', 'recent');
        localStorage.setItem('morai:machines', JSON.stringify([
          { name: 'Baymax-xiaomi', origin: 'http://127.0.0.1:38701' },
          { name: 'BaymaxdeMini', origin: 'http://127.0.0.1:38702' }
        ]));
      });
    }
  });
  const sheet = page.locator('#sheet');
  const tabs = sheet.getByRole('tablist', { name: '切换电脑' });
  await page.tap('#thread-trigger');
  await tabs.waitFor();
  assert.equal(await tabs.locator('button').count(), 3);
  assert.equal(await tabs.locator('[aria-selected=true]').innerText(), '测试电脑');
  assert.equal(await tabs.evaluate(el => el === el.parentElement.firstElementChild), true);
  await tabs.getByText('测试电脑').tap();
  assert.equal(await sheet.isVisible(), true);
  if (process.env.MORAI_BIND_SCREEN) await page.screenshot({ path: join(process.env.MORAI_BIND_SCREEN, 'machines.png') });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const bounds = await sheet.boundingBox();
    assert.ok(bounds.height >= 710 && bounds.y >= 10, JSON.stringify(bounds));
    assert.equal(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    const create = await sheet.getByRole('button', { name: '新建会话', exact: true }).boundingBox();
    const workspace = await sheet.getByRole('button', { name: '新建工作区', exact: true }).boundingBox();
    assert.ok(create.x < workspace.x && create.y === workspace.y && create.y > (await tabs.boundingBox()).y);
  }
  await tabs.getByText('测试电脑').focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  assert.equal(await tabs.locator('button:focus').innerText(), await tabs.locator('button').nth(1).innerText());
  await page.evaluate(() => { window.__moraiAndroid = { openDirect: url => { window.destination = url; } }; });
  await tabs.getByText('BaymaxdeMini').tap();
  assert.equal(await page.evaluate(() => window.destination), 'http://127.0.0.1:38702/?view=threads');
  await page.click('#sheet-close');
  await page.setViewportSize({ width: 1140, height: 800 });
  await page.locator('#conversation-sidebar .machine-tabs').getByText('Baymax-xiaomi').waitFor();
  assert.deepEqual(errors, []);
});

test('会话列表顶部上下拖动调高和调低，列表正常滚动，重开和横屏保留比例', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t, {
    hasTouch: true, capabilities: { cdp: true },
    threads: Array.from({ length: 35 }, (_, i) => ({ id: 't' + i, title: '会话 ' + i })),
    onStream(threadId, send) { send({ threadId, connection: 'live', canSend: true, items: [], turns: [] }); },
    async setup(page) {
      await page.setViewportSize({ width: 390, height: 800 });
      await page.addInitScript(() => localStorage.setItem('morai:thread-tab', 'recent'));
    }
  });
  await page.tap('#thread-trigger');
  const sheet = page.locator('#sheet');
  const grip = sheet.getByRole('separator', { name: '调整会话列表高度' });
  await sheet.locator('.thread-results').waitFor();
  assert.equal(await grip.isVisible(), true);
  const height = async () => (await sheet.boundingBox()).height;
  const before = await height();
  const client = await page.context().newCDPSession(page);
  async function drag(dy, element = grip) {
    const box = await element.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const touch = (type, delta = 0) => client.send('Input.dispatchTouchEvent', {
      type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + delta }]
    });
    await touch('touchStart');
    for (let step = 1; step <= 5; step++) await touch('touchMove', dy * step / 5);
    await touch('touchEnd');
  }
  await drag(240);
  assert.ok(Math.abs(await height() - before + 240) < 4);
  await drag(-100);
  const adjusted = await height();
  assert.ok(Math.abs(adjusted - before + 140) < 4);
  if (process.env.MORAI_BIND_SCREEN) await page.screenshot({ path: join(process.env.MORAI_BIND_SCREEN, 'picker.png') });
  await drag(-125, sheet.locator('.thread-row').nth(1));
  await page.waitForFunction(() => document.querySelector('#sheet').scrollTop > 0);
  assert.equal(await height(), adjusted);
  await page.tap('#sheet-close');
  await page.reload();
  await page.tap('#thread-trigger');
  await grip.waitFor();
  assert.ok(Math.abs(await height() - adjusted) < 3);
  await page.setViewportSize({ width: 800, height: 390 });
  assert.ok(Math.abs(await height() - adjusted * 390 / 800) < 3);
  const box = await grip.boundingBox();
  const center = box.x + box.width / 2;
  const start = box.y + box.height / 2;
  await page.mouse.move(center, start);
  await page.mouse.down();
  await page.mouse.move(center, start + 42, { steps: 5 });
  await page.mouse.up();
  assert.ok(Math.abs((await grip.boundingBox()).y - box.y - 42) < 3);
  await grip.press('ArrowUp');
  assert.ok((await grip.boundingBox()).y < box.y + 42);
  await grip.press('Home');
  assert.ok(await height() >= 130 && await height() < 200);
  await grip.press('End');
  assert.ok(await height() >= 350 && await height() < 390);
  await page.click('#sheet-close');
  await page.click('#overview-trigger');
  assert.equal(await grip.isVisible(), false);
  assert.deepEqual(errors, []);
});

test('直连电脑选项卡只打开目标电脑的列表，原页面有草稿时保留原标签页', { skip: !chrome }, async t => {
  const machine = { id: 'target', name: '工作电脑', agents: [{ id: 'codex', label: 'Codex' }] };
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/threads') return data({ machine, threads: [{ id: 'one', title: '目标会话' }], workspaces: [] });
    if (pathname === '/api/activity') return data({ machine, agents: [] });
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'one', title: '原会话' }],
    onStream(threadId, send) { send({ threadId, connection: 'live', canSend: true, items: [], turns: [], questions: [], approvals: [] }); },
    async setup(page) {
      await page.setViewportSize({ width: 360, height: 760 });
      await page.context().addInitScript(target => {
        if (location.origin === target) {
          localStorage.setItem('morai:sidebar', 'collapsed');
          localStorage.setItem('morai:client-list:v1:browser:target', '["codex"]');
        } else localStorage.setItem('morai:machines', JSON.stringify([{ name: '工作电脑', origin: target }]));
      }, origin);
    }
  });
  await page.fill('#input', '不传给其他电脑');
  await page.click('#thread-trigger');
  const opened = page.context().waitForEvent('page', { timeout: 6000 });
  await page.locator('#sheet .machine-tabs').getByText('工作电脑').click();
  const other = await opened;
  await other.setViewportSize({ width: 360, height: 760 });
  await other.locator('#sheet .thread-row').filter({ hasText: '目标会话' }).waitFor({ timeout: 6000 });
  assert.equal(await other.locator('#sheet .machine-tabs [aria-selected=true]').innerText(), '工作电脑');
  assert.equal(await other.inputValue('#input'), '');
  assert.equal(await page.inputValue('#input'), '不传给其他电脑');
  assert.deepEqual(errors, []);
});

test('手机电脑头像只向当前电脑保存，刷新后恢复图片、首字和颜色', { skip: !chrome }, async t => {
  let profile = { id: 'fixture', name: '测试电脑', color: '', image: '', canEdit: true };
  const { page, errors } = await openSidebarFixture(t, {
    hasTouch: true, threads: [{ id: 'aaaa', title: '电脑头像检查' }],
    capabilities: { machineAvatar: true },
    onStream(threadId, send) { send({ threadId, connection: 'live', canSend: true, turns: [], items: [] }); },
    async setup(page) {
      await page.setViewportSize({ width: 320, height: 760 });
      await page.route('**/api/machine/avatar', route => {
        if (route.request().method() === 'POST') {
          const payload = route.request().postDataJSON();
          assert.deepEqual(Object.keys(payload).sort(), ['color','id','image']);
          assert.equal(payload.id, 'fixture');
          profile = { ...profile, ...payload };
        }
        return route.fulfill({ json: profile });
      });
    }
  });
  const avatar = page.locator('.topbar .machine-avatar');
  await avatar.tap();
  const area = page.locator('.avatar-editor');
  await area.locator('input[type=color]').fill('#ffdf12');
  await area.locator('input[type=file]').setInputFiles('public/client-icons/kimi.png');
  await area.locator('img').evaluate(img => img.decode());
  assert.equal(profile.image, '');
  assert.ok(await area.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await area.getByText('保存头像').tap();
  await avatar.locator('img').evaluate(img => img.decode());
  assert.equal(profile.color, '#ffdf12');
  await page.reload();
  assert.equal(await avatar.locator('img').evaluate(async img => { await img.decode(); return img.naturalWidth; }),128);
  await avatar.tap();
  await area.getByText('使用首字').tap();
  await area.getByText('保存头像').tap();
  await avatar.locator('img').waitFor({ state:'detached' });
  assert.equal(await avatar.innerText(), '测');
  assert.equal(await avatar.evaluate(el=>el.style.backgroundColor), 'rgb(255, 223, 18)');
  assert.equal(profile.image,'');
  assert.deepEqual(errors, []);
});

test('手机电脑头像与客户端图标依次排在会话标题前，桌面保留工作区名', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'one', title: '检查新消息', workspace: 'MORAI' }],
    onStream(id, publish) {
      publish({ threadId: id, connection: 'live', items: [], turns: [], approvals: [], questions: [] });
    },
    setup: page => page.setViewportSize({ width: 390, height: 780 })
  });
  const name = page.locator('.topbar .current-machine-name');
  const title = page.locator('#thread-name');
  await title.filter({ hasText: '检查新消息' }).waitFor();
  assert.equal(await name.innerText(), '测');
  assert.equal(await name.getAttribute('title'), '测试电脑');
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 780 });
    const label = await name.boundingBox();
    const thread = await title.boundingBox();
    const settings = await page.locator('#settings-trigger').boundingBox();
    const computer = await page.locator('#machine-trigger').boundingBox();
    const mark = page.locator('#thread-trigger .client-mark[data-brand=codex] img');
    await mark.evaluate(img => img.decode());
    const bounds = await mark.boundingBox();
    assert.ok(label.x <= 16 && label.x + label.width < bounds.x && bounds.x + bounds.width < thread.x);
    assert.ok(Math.abs(label.y + label.height / 2 - thread.y - thread.height / 2) < 3);
    assert.ok(thread.width > 0 && thread.x + thread.width < computer.x && computer.x < settings.x);
    assert.equal(await page.locator('#workspace-name').isVisible(), false);
    assert.ok(await page.locator('.topbar-inner').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await page.click('#settings-trigger');
    const menu = await page.locator('#settings-menu').boundingBox();
    assert.ok(menu.x >= 0 && menu.x + menu.width <= width + 1, JSON.stringify({ width, menu }));
    await page.click('#settings-trigger');
  }
  await title.click();
  await page.locator('#sheet').waitFor();
  await page.click('#sheet-close');
  await page.setViewportSize({ width: 1240, height: 800 });
  assert.equal(await name.isVisible(), true);
  assert.equal(await page.locator('#workspace-name').isVisible(), true);
  assert.equal(await page.locator('#workspace-name').innerText(), 'MORAI');
  assert.deepEqual(errors, []);
});

test('旧电脑的头像支持首字回退，工具栏隐藏整理键后直接显示模型和审批', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'one', title: '测试会话' }],
    onStream(id, publish) {
      publish({ threadId: id, connection: 'live', items: [], turns: [], approvals: [], questions: [],
        model: 'gpt-5.5-high', effort: 'high', serviceTier: 'fast', tokenUsage: { used: 15003, limit: 200000 } });
    },
    setup: async page => {
      await page.setViewportSize({ width: 390, height: 780 });
      await page.addInitScript(() => {
        localStorage.setItem('morai:voice-trigger', 'hold');
        localStorage.setItem('morai:voice-layout', 'toolbar');
      });
    }
  });
  const name = page.locator('.topbar .current-machine-name');
  assert.equal(await name.getAttribute('aria-disabled'), 'true');
  assert.equal(await name.innerText(), '测');
  assert.equal(await name.getAttribute('title'), '测试电脑');
  assert.equal(await page.locator('#sheet').isVisible(), false);
  await page.click('#machine-trigger');
  await page.locator('#sheet').waitFor();
  await page.click('#sheet-close');
  await page.locator('#polish-draft').waitFor();
  assert.equal(await page.locator('#session-options-trigger').isVisible(), true);
  await page.click('#settings-trigger');
  await page.click('#quick-show-all');
  await page.click('[data-voice-polish=auto]');
  await page.click('#settings-trigger');
  await page.fill('#input', '保留手动编辑的草稿');
  assert.equal(await page.locator('#polish-draft').isVisible(), false);
  assert.equal(await page.locator('#session-options-trigger').isVisible(), false);
  assert.equal(await page.locator('#voice-label').innerText(), '按住说话');
  for (const width of [320, 360, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 780 });
    const metrics = await page.locator('#composer .composer-tools').evaluate(tools => {
      const buttons = ['approval-trigger', 'model-label', 'voice-label', 'send'].map(id => document.getElementById(id));
      return {
        widths: buttons.map(el => el.getBoundingClientRect().width),
        clipped: buttons[2].scrollWidth > buttons[2].clientWidth + 1,
        overflow: tools.scrollWidth - tools.clientWidth
      };
    });
    assert.ok(metrics.widths.every(w => w > 18) && !metrics.clipped && metrics.overflow <= 1, JSON.stringify({ width, ...metrics }));
  }
  await page.click('#settings-trigger');
  await page.click('#settings-open-full');
  await page.click('#config-nav a[href="#config-voice"]');
  assert.equal(await page.inputValue('#config-voice-polish'), 'auto');
  await page.selectOption('#config-voice-layout', 'bar');
  await page.click('#config-back');
  await page.locator('#voice-hold-bar #voice').waitFor();
  assert.equal(await page.locator('#polish-draft').isVisible(), false);
  await page.click('#settings-trigger');
  await page.click('#quick-show-all');
  await page.click('[data-voice-polish=button]');
  assert.equal(await page.locator('#polish-draft').isVisible(), true);
  assert.deepEqual(errors, []);
});

test('桌宠大小只能点按调节，锁定后快捷菜单、滚轮、工坊和同步都不能覆盖，其他设置独立锁定', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'one', title: '一' }],
    onStream(id, publish) {
      publish({ threadId: id, connection: 'live', items: [], turns: [], approvals: [], questions: [] });
    }
  });
  const avatar = page.locator('.morai-pet-avatar');
  const menu = page.locator('#settings-menu');
  const more = page.locator('#config-more-quick');
  const size = page.locator('#quick-pet-size');
  const lock = (scope, key) => scope.locator('[data-lock-for="' + key + '"]');
  const savedSize = () => page.evaluate(() => localStorage.getItem('morai:pet-size'));
  const wheel = () => avatar.dispatchEvent('wheel', { ctrlKey: true, deltaY: -120 });
  const open = async () => {
    await avatar.waitFor();
    await page.click('#settings-trigger');
    await page.click('#quick-show-all');
  };
  await open();
  assert.equal(await menu.locator('[data-quick-setting="quick-pet-size"] input[type=range]').count(), 0);
  await menu.locator('[data-pet-size="150"]').click();
  await size.getByRole('button', { name: '放大桌宠' }).click();
  await size.locator('output').click();
  assert.equal(await savedSize(), '1.55');
  await lock(menu, 'pet-size').click();
  assert.equal(await menu.isVisible(), true);
  assert.equal(await size.locator('button:disabled').count(), 2);
  assert.equal(await menu.locator('[data-pet-size="100"]').isDisabled(), true);
  assert.equal(await menu.locator('#quick-pet-opacity').isEnabled(), true);
  await lock(menu, 'theme').click();
  await lock(menu, 'show-voice').click();
  assert.equal(await menu.locator('[data-theme-choice=dark]').isDisabled(), true);
  await page.click('#settings-open-full');
  await page.click('[data-start-target="preferences"]');
  assert.equal(await page.locator('#config-theme').isDisabled(), true);
  assert.equal(await page.locator('#config-show-voice').isDisabled(), true);
  await lock(page.locator('#config-browser'), 'theme').click();
  assert.equal(await page.locator('#config-theme').isEnabled(), true);
  assert.equal(await lock(more, 'pet-size').getAttribute('aria-pressed'), 'true');
  await more.locator('#quick-pet-studio').click();
  const studio = page.locator('#sheet .pet-studio');
  await studio.waitFor();
  assert.equal(await studio.locator('.pet-size-stepper button:disabled').count(), 2);
  assert.equal(await studio.locator('[data-pet-size="100"]').isDisabled(), true);
  await studio.getByRole('button', { name: '追踪与点击设置' }).click();
  assert.equal(await studio.locator('[data-pet-size="100"]').isDisabled(), true);
  await page.click('#sheet-close');
  await page.goBack();
  await avatar.waitFor();
  await wheel();
  assert.equal(await savedSize(), '1.55');

  await page.route('**/api/ui-preferences*', route => route.fulfill({ json: {
    updatedAt: 'changed', bucketValues: { 'pet-size': '2' }, shared: { 'show-voice': 'false', theme: 'dark' }
  } }));
  await page.reload();
  await open();
  await page.locator('html[data-theme=dark]').waitFor();
  assert.equal(await size.locator('output').textContent(), '155%');
  assert.equal(await menu.locator('#quick-show-voice').isChecked(), true);
  assert.equal(await menu.locator('#quick-show-voice').isDisabled(), true);
  await page.click('#settings-trigger');
  await avatar.click({ button: 'right' });
  const petMenu = page.locator('.morai-pet-menu');
  assert.equal(await petMenu.locator('[data-pet-size="100"]').isDisabled(), true);
  await lock(petMenu, 'pet-size').click();
  await petMenu.locator('[data-pet-size="100"]').click();
  await wheel();
  assert.equal(await petMenu.locator('.pet-size-stepper output').textContent(), '110%');
  await petMenu.locator('.morai-pet-menu-close').click();
  assert.equal(await savedSize(), '1.1');
  await open();
  assert.equal(await lock(menu, 'pet-size').getAttribute('aria-pressed'), 'false');
  await menu.locator('[data-pet-size="350"]').click();
  await lock(menu, 'pet-size').click();
  await lock(menu, 'pet-size').click();
  assert.equal(await size.getByRole('button', { name: '放大桌宠' }).isDisabled(), true);
  await size.getByRole('button', { name: '缩小桌宠' }).click();
  assert.equal(await savedSize(), '3.45');
  assert.deepEqual(errors, []);
});

test('客户端版本面板按账号列出安装和运行版本，刷新后清除旧提示，手机宽度不溢出', { skip: !chrome }, async t => {
  let switched = false;
  const machine = { id: 'fixture', name: 'Fixture', agents: [], allowedEngines: ['codex', 'kimi'] };
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/configuration') return data({
      machine: machine.name, config: { origins: [], ipv6Mode: 'off' }, listenHosts: [], endpoints: [], accounts: []
    });
    if (pathname === '/api/configuration/software') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const tested = raw && JSON.parse(raw).action === 'test';
      return data({ writable: true, watch: true, items: [
        { id: 'opencode', label: 'OpenCode', cli: 'opencode', enabled: true, ready: true, installed: true,
          version: '2.5.1', latest: '2.6.7', update: true, scannedAt: Date.now(), source: 'WinGet',
          test: tested ? { status: 'pass', detail: '命令格式检查成功' } : undefined },
        { id: 'claude-code', label: 'Claude Code', cli: 'claude', ready: true, installed: false, scannedAt: Date.now() }
      ] });
    }
    if (pathname === '/api/configuration/client-versions') return data({ moraiVersion: '0.1.38', clients: [
      { id: 'codex', label: 'Codex', desktop: { installed: '26.1218.6710.0', active: '26.1218.5643.0', running: true } },
      { id: 'kimi', label: 'Kimi Code', desktop: { installed: '1.8.1', running: true, active: '1.8.1' },
        tested: ['2.10.2', '2.11.1'], accounts: [
          { label: '默认', installed: '2.11.1', runtimes: [{ source: 'desktop', version: '2.11.1' }] },
          { label: '工作账号', installed: '2.11.1', runtimes: [
            { source: 'cli', version: switched ? '2.11.1' : '2.8.1', notice: switched ? '' : '当前服务 2.8.1，已安装 CLI 2.11.1' }
          ] }
        ] }
    ] });
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname === '/settings' ? '/' : pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(7000);
  await page.goto('http://127.0.0.1:' + server.address().port + '/settings#config-versions');
  const list = page.locator('#config-versions-list');
  const software = page.locator('#web-software');
  await software.getByRole('button', { name: '立即升级' }).waitFor();
  await software.getByRole('button', { name: '适配测试' }).click();
  await software.getByText(/命令格式检查成功/).waitFor();
  assert.equal(await software.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  await list.getByText('当前服务 2.8.1，已安装 CLI 2.11.1').waitFor();
  assert.match(await list.innerText(), /26\.1218\.6710\.0[\s\S]*26\.1218\.5643\.0/);
  assert.equal(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  switched = true;
  await page.click('#config-versions-refresh');
  await list.getByText('2.8.1', { exact: true }).waitFor({ state: 'detached' });
  assert.doesNotMatch(await list.innerText(), /2\.8\.1/);
});

test('Kimi 聚合显示旧版和缺失接口提醒，换到兼容账号后清除，已引导的回执不显示排队或重复消息', { skip: !chrome }, async t => {
  const machine = { id: 'fixture', agents: [{ id: 'kimi-pool', client: 'kimi', label: 'Kimi Code · 聚合' }] };
  let stream, requestId, delivery;
  const publish = (id, version, issue, history) => stream.write('event: state\ndata: ' + JSON.stringify({
    threadId: 'test', connection: 'live', active: true, canSend: true, items: [], turns: [], approvals: [], questions: [],
    pool: { id }, kimiCompatibility: kimiCompatibility(version, issue), queueAction: issue ? 'next' : 'steer', ...history
  }) + '\n\n');
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname.endsWith('/threads')) return data({ machine, workspaces: [], threads: [{ id: 'test', title: '测试' }] });
    if (pathname.endsWith('/stream')) {
      stream = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return publish('A', '2.1.1', 'protocol');
    }
    if (pathname.endsWith('/send')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      ({ requestId, delivery } = JSON.parse(Buffer.concat(chunks)));
      publish('B', testedKimiVersion, undefined, {
        turns: [{ id: 'one', promptId: requestId, status: 'inProgress', saved: true }],
        items: [{ id: 'reply', turnId: 'one', kind: 'agentMessage', text: '已经接收', phase: 'final_answer' }]
      });
      return data({ status: 'sending' });
    }
    if (requestId && pathname.endsWith('/send/' + requestId)) return data({ status: 'confirmed', message: '已发送引导' });
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => {
    localStorage.setItem('morai:client-list:v1:browser:fixture', '["kimi-pool"]');
    localStorage.setItem('morai:send-behavior', 'immediate');
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/?agent=kimi-pool&thread=test`);
  const alert = page.locator('#kimi-compatibility');
  await alert.getByText(/升级至/).waitFor();
  assert.ok((await alert.innerText()).includes(testedKimiVersion));
  assert.ok((await alert.innerText()).includes('2.1.1'));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.fill('#input', '继续处理');
  await alert.locator('summary').click();
  publish('A', '2.1.1', 'protocol');
  assert.equal(await alert.locator('span').isVisible(), false);
  publish('B', testedKimiVersion, 'steer');
  await alert.getByText(/不支持引导/).waitFor();
  publish('B', testedKimiVersion);
  await alert.waitFor({ state: 'hidden' });
  assert.equal(await page.inputValue('#input'), '继续处理');
  await page.click('#send');
  await page.getByText('已发送引导', { exact: true }).waitFor();
  assert.equal(delivery, 'immediate');
  assert.ok(requestId);
  const turn = { id: 'one', promptId: requestId, status: 'inProgress', saved: true };
  const reply = { id: 'reply', turnId: 'one', kind: 'agentMessage', text: '第一段回复', phase: 'final_answer' };
  const echo = { id: 'sent', turnId: 'one', kind: 'userMessage', requestId, text: '继续处理' };
  const queue = { id: 'pending', queued: true, status: 'pending' };
  const stale = { ...echo, id: 'queued', turnId: 'pending', queueState: 'queued', queueStatus: '正在排队' };
  const transcript = page.locator('.reply-turn .message-text');
  const check = async (turns, items, response) => {
    publish('B', testedKimiVersion, undefined, { turns, items });
    await page.locator('.agentMessage .message-text', { hasText: response }).waitFor();
    assert.deepEqual((await transcript.allTextContents()).map(s => s.trim()), ['继续处理', response]);
    assert.equal(await page.locator('.message-status:visible').count(), 0);
  };
  await check([turn, queue], [reply, stale], '第一段回复');
  await check([turn, queue], [{ ...reply, text: '第二段回复' }, echo, stale], '第二段回复');
  await check([{ ...turn, status: 'completed' }], [echo, { ...reply, text: '最终回复' }], '最终回复');
});

test('Kimi 聚合发送超时保留原文和附件，手动重试先查回执，已送达的消息不重发', { skip: !chrome }, async t => {
  const machine = { id: 'fixture', agents: [{ id: 'kimi-pool', client: 'kimi', label: 'Kimi Code · 聚合' }] };
  const posts = [];
  let status = 'sending', nextPost = 'sending', uploads = 0;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = (value, code = 200) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname.endsWith('/threads')) return data({ machine, workspaces: [], threads: [{ id: 'test', title: '测试' }] });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.write('event: state\ndata: ' + JSON.stringify({
        threadId: 'test', connection: 'live', canSend: true, items: [], turns: [], approvals: [], questions: []
      }) + '\n\n');
    }
    if (pathname.endsWith('/upload')) {
      req.resume();
      return data({ id: 'upload-' + ++uploads });
    }
    if (pathname.endsWith('/send')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      posts.push(JSON.parse(Buffer.concat(chunks).toString()));
      if (nextPost === 'wait') return data({ code: 'SEND_WAIT', error: '会话忙' }, 409);
      return data({ status: nextPost });
    }
    if (pathname.includes('/send/')) return status === 'missing' ? data({}, 404) : data({ status });
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture', '["kimi-pool"]'));
  await page.goto(`http://127.0.0.1:${server.address().port}/?agent=kimi-pool&thread=test`);
  const input = page.locator('#input:enabled');
  const retry = page.getByRole('button', { name: '重试发送', exact: true });
  const check = page.getByRole('button', { name: '核对回执并重试', exact: true });
  const send = async text => {
    await input.fill(text);
    await page.click('#send');
    await page.locator('.message-status', { hasText: '正在发送…' }).waitFor();
    await page.clock.fastForward(61_000);
    await retry.waitFor();
  };
  const prompt = '按工种设计界面，印刷工只看到今天的印刷排产和领料。';
  await page.setInputFiles('#document-files', { name: 'test.txt', mimeType: 'text/plain', buffer: Buffer.from('demo') });
  await send(prompt);
  await page.reload();
  await retry.waitFor();
  await page.clock.fastForward(120_000);
  assert.equal(posts.length, 1);
  assert.equal(await page.getByText(prompt, { exact: true }).count(), 1);
  await input.fill('另一个草稿');
  await retry.click();
  status = 'uncertain';
  nextPost = 'confirmed';
  await check.click();
  await page.locator('.message-status', { hasText: '已发送' }).waitFor();
  assert.equal(posts.length, 2);
  assert.notEqual(posts[1].requestId, posts[0].requestId);
  assert.deepEqual(posts[1], { ...posts[0], requestId: posts[1].requestId });
  assert.deepEqual(posts[1].attachments, ['upload-1']);
  assert.equal(uploads, 1);
  assert.equal(await input.inputValue(), '另一个草稿');
  nextPost = 'sending';
  await send('迟到的确认');
  await retry.click();
  status = 'confirmed';
  await page.getByRole('button', { name: '只核对结果，不重发' }).click();
  await page.getByText('原消息已送达，无需重发。').waitFor();
  await retry.waitFor({ state: 'hidden' });
  assert.equal(posts.length, 3);

  status = 'missing';
  nextPost = 'uncertain';
  await input.fill('回执丢失');
  await page.click('#send');
  await page.locator('.message-status', { hasText: '等待桌面确认' }).waitFor();
  await page.clock.fastForward(21_000);
  await retry.click();
  nextPost = 'confirmed';
  await check.click();
  await page.locator('.userMessage', { hasText: '回执丢失' }).locator('.message-status', { hasText: '已发送' }).waitFor();
  assert.equal(posts.length, 5);
  assert.deepEqual(posts[4], posts[3]);

  nextPost = 'wait';
  await input.fill('尚未提交');
  await page.click('#send');
  await page.locator('#feedback', { hasText: '等待会话接通' }).waitFor();
  await page.clock.fastForward(61_000);
  await page.locator('.message-status', { hasText: '发送超时 · 尚未发送' }).waitFor();
  await page.getByRole('button', { name: '取消发送', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#input').value === '尚未提交');
  assert.equal(posts.length, 6);

  // A transport stuck establishing the relay might never honor its abort.
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = (path, options) => {
      if (!String(path).endsWith('/send')) return fetch(path, options);
      window.stalled = options.signal;
      return new Promise(() => {});
    };
  });
  await page.click('#send');
  await page.waitForFunction(() => !!window.stalled);
  await page.clock.fastForward(61_000);
  await retry.waitFor();
  assert.equal(await page.evaluate(() => window.stalled.aborted), true);
  await retry.click();
  await page.getByRole('button', { name: '仅移除本地记录' }).click();
  await retry.waitFor({ state: 'hidden' });
  assert.equal(posts.length, 6);
});

test('手机自动清除旧版未确认占位，也可手动移除，不中断任务、不重发、不删除迟到的确认', { skip: !chrome }, async t => {
  const machine = { id: 'fixture', agents: [{ id: 'kimi-pool', client: 'kimi', label: 'Kimi Code · 聚合' }] };
  const actions = [];
  let receipt = 'uncertain';
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname.endsWith('/threads')) return data({ machine, workspaces: [], threads: [{ id: 'test', title: '测试' }] });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.write('event: state\ndata: ' + JSON.stringify({
        threadId: 'test', connection: 'live', canSend: true, active: true, turnId: 'live', approvals: [], questions: [],
        turns: [{ id: 'live', status: 'inProgress' }],
        items: [{ id: 'actual', turnId: 'live', kind: 'userMessage', requestId: 'actual', text: '继续' }]
      }) + '\n\n');
    }
    if (pathname.includes('/send/')) return data({ status: receipt });
    if (pathname.endsWith('/send') || pathname.endsWith('/interrupt') || pathname.endsWith('/cancel-queued')) {
      req.resume();
      actions.push(pathname.split('/').at(-1));
      return data({ status: 'uncertain' });
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture', '["kimi-pool"]'));
  await page.goto(`http://127.0.0.1:${server.address().port}/?agent=kimi-pool&thread=test`);
  await page.locator('#input:enabled').waitFor();
  const records = (seed = false) => page.evaluate(seed => new Promise((resolve, reject) => {
    const open = indexedDB.open('morai-send-queue', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('messages', 'readwrite');
      const messages = tx.objectStore('messages');
      if (seed) {
        const createdAt = Date.now() - 150 * 60_000;
        const old = { machineId: 'fixture', agent: 'kimi-pool', threadId: 'test', files: [], createdAt,
          text: '继续', status: 'uncertain', attempted: true, recheckUntil: createdAt + 20_000 };
        messages.add({ ...old, id: 'stale' });
        messages.add({ ...old, id: 'other', machineId: 'other' });
        messages.add({ ...old, id: 'held', text: '保留的消息', attempted: false, status: 'held' });
      }
      const read = messages.getAll();
      tx.oncomplete = () => { db.close(); resolve(read.result.map(row => [row.id, row.status])); };
      tx.onabort = () => reject(tx.error);
    };
  }), seed);
  await records(true);
  await page.reload();
  await page.getByText('保留的消息', { exact: true }).waitFor();
  const kept = [['held', 'held'], ['other', 'uncertain']];
  assert.deepEqual(await records(), kept);
  // IndexedDB can finish restoring the held row before the server's first state event.
  await page.getByText('继续', { exact: true }).first().waitFor();
  assert.equal(await page.getByText('继续', { exact: true }).count(), 1);
  const remove = page.getByRole('button', { name: '移除', exact: true });
  const confirm = page.getByRole('button', { name: '仅移除本地记录' });
  const send = async text => {
    await page.fill('#input', text);
    await page.click('#send');
    await page.locator('.message-status', { hasText: '等待桌面确认' }).waitFor();
    await remove.waitFor();
  };
  await send('本地移除');
  await page.fill('#input', '新草稿');
  await remove.click();
  assert.equal(await page.getByText('核对回执并重试').count(), 0);
  await confirm.click();
  await remove.waitFor({ state: 'hidden' });
  assert.equal(await page.inputValue('#input'), '新草稿');
  assert.deepEqual(await records(), kept);

  await send('自动清理');
  await page.clock.fastForward(21_000);
  await page.getByText('发送超时 · 未确认是否送达', { exact: true }).waitFor();
  await remove.waitFor();
  await page.clock.fastForward(14 * 60_000);
  assert.equal(await remove.count(), 1);
  await page.clock.fastForward(40_000);
  await remove.waitFor({ state: 'hidden' });
  assert.deepEqual(await records(), kept);
  await page.reload();
  await page.getByText('保留的消息', { exact: true }).waitFor();
  assert.equal(await page.getByText('自动清理', { exact: true }).count(), 0);

  await send('晚到的确认');
  await remove.click();
  receipt = 'confirmed';
  await page.clock.fastForward(2000);
  await page.locator('.message-status', { hasText: '已排队' }).waitFor();
  await confirm.click();
  assert.ok((await records()).some(([, status]) => status === 'confirmed'));
  assert.deepEqual(actions, ['send', 'send', 'send']);
});

test('排队消息可以单独引导或取消，取消后恢复草稿、附件和引用，刷新不重发', { skip: !chrome }, async t => {
  const machine = { id: 'fixture', capabilities: {}, agents: [{ id: 'codex', label: 'Codex' }] };
  const chat = '11111111-2222-3333-4444-555555555555';
  const ref = { id: 'a'.repeat(64), kind: 'skill', label: '写作技能', name: 'writing', description: '' };
  const actions = [];
  const queue = new Map();
  const firstUpload = Promise.withResolvers();
  let stream, uploads = 0, rejectCancel = false;
  function publish() {
    const items = [...queue].map(([id, body]) => ({ id, turnId: id, kind: 'userMessage', text: body.text,
      requestId: body.requestId, queueState: 'queued', queueStatus: '已排队 · 等待当前回复完成', canCancel: true, canPromote: true }));
    const turns = items.map(({ id }) => ({ id, status: 'pending', queued: true, saved: false }));
    stream.write('event: state\ndata: ' + JSON.stringify({ connection: 'live', threadId: 'current', canSend: true,
      active: true, turnId: 'running', approvals: [], questions: [], items, turns }) + '\n\n');
  }
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = (value, code = 200) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/threads') return data({ machine, workspaces: [], threads: [{ id: 'current', title: '测试' }] });
    if (pathname === '/api/threads/current/stream') {
      stream = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return publish();
    }
    if (pathname.endsWith('/references')) return data({ entries: [ref] });
    if (pathname === '/api/chatgpt/chats') return data({ state: 'ready', chats: [{ id: chat, title: '测试' }] });
    if (pathname === '/api/chatgpt/chats/' + chat) return data({ title: '测试', ready: true, active: true, messages: [] });
    if (pathname.endsWith('/upload')) {
      req.resume();
      if (++uploads === 1) await firstUpload.promise;
      return data({ id: 'file-' + uploads });
    }
    if (req.method === 'POST' && /\/(send|cancel-queued|promote|stop|interrupt)$/.test(pathname)) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const action = pathname.split('/').at(-1);
      actions.push({ action, body });
      if (action === 'send') {
        queue.set('deferred:' + body.requestId, body);
        publish();
        return data({ status: 'confirmed' });
      }
      if (rejectCancel) return data({ error: '正在处理队列消息，请稍后重试。' }, 409);
      const entry = queue.get(body.itemId);
      queue.delete(body.itemId);
      publish();
      return data({ ok: true, requestId: entry?.requestId, text: entry?.text, references: entry?.references });
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { firstUpload.resolve(); server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture', '["codex"]'));
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.goto(origin + '/?thread=current');
  const input = page.locator('#input:enabled');
  const cancel = page.getByRole('button', { name: '取消发送', exact: true });
  const file = { name: 'test.txt', mimeType: 'text/plain', buffer: Buffer.from('demo') };
  await input.fill('稍后再发送');
  await page.setInputFiles('#document-files', file);
  await page.click('#add-trigger');
  await page.getByText('引用插件或技能', { exact: true }).click();
  await page.click('.reference-choice');
  await page.click('.reference-done');
  await page.click('#send');
  await page.getByText(/正在上传附件 1\/1/).waitFor();
  await input.fill('正在编辑的草稿');
  await cancel.click();
  await page.waitForFunction(() => document.querySelector('#input').value.includes('稍后再发送'));
  assert.equal(await input.inputValue(), '正在编辑的草稿\n稍后再发送');
  assert.equal(await page.locator('#attachments .attachment').count(), 2);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'input');
  firstUpload.resolve();
  await page.click('#send');
  await page.getByText('已排队 · 等待当前回复完成', { exact: true }).waitFor();
  assert.equal(actions.length, 1);
  assert.deepEqual(actions[0].body.attachments, ['file-2']);
  assert.deepEqual(actions[0].body.references, [ref.id]);
  await input.fill('第二条');
  await page.click('#send');
  await page.getByText('已排队 · 等待当前回复完成', { exact: true }).nth(1).waitFor();
  await input.fill('保留文字');
  rejectCancel = true;
  await cancel.first().click();
  await page.locator('#feedback[data-error=true]').waitFor();
  assert.equal(await input.inputValue(), '保留文字');
  assert.equal(queue.size, 2);
  rejectCancel = false;
  await cancel.first().click();
  await page.locator('#attachments .draft-reference').waitFor();
  assert.equal(await input.inputValue(), '保留文字\n正在编辑的草稿\n稍后再发送');
  assert.match(await page.locator('#attachments').innerText(), /test\.txt/);
  assert.equal(queue.size, 1);
  assert.equal([...queue.values()][0].text, '第二条');
  await page.getByRole('button', { name: '引导', exact: true }).click();
  await cancel.waitFor({ state: 'hidden' });
  assert.deepEqual(actions.map(({ action }) => action), ['send', 'send', 'cancel-queued', 'cancel-queued', 'promote']);
  assert.equal(actions.at(-1).body.itemId, 'deferred:' + actions[1].body.requestId);
  await page.reload();
  await input.waitFor();
  assert.equal(await page.getByText('正在编辑的草稿', { exact: false }).count(), 0);
  await page.goto(origin + '/?mode=chatgpt&chat=' + chat);
  await page.locator('#chatgpt-input:enabled').fill('ChatGPT 消息');
  await page.setInputFiles('#chatgpt-files', file);
  await page.locator('#chatgpt-attachments').getByText('test.txt').waitFor();
  await page.click('#chatgpt-send');
  await cancel.click();
  assert.equal(await page.locator('#chatgpt-input').inputValue(), 'ChatGPT 消息');
  assert.match(await page.locator('#chatgpt-attachments').innerText(), /test\.txt/);
  assert.equal(actions.length, 5);
  assert.deepEqual(errors, []);
});

test('手机单独发送桌面草稿、重新确认合并及回读新会话默认值', { skip: !chrome }, async t => {
  const machine = { id: 'fixture', capabilities: {}, agents: [{ id: 'codex', label: 'Codex' }] };
  const current = { model: 'test', effort: 'low', serviceTier: 'default' };
  const models = [{ id: 'test', name: 'Test', efforts: ['low', 'high'], speeds: [{ id: 'default', name: '标准' }] }];
  const defaults = { model: '', effort: '', permissionMode: 'manual' };
  const requests = [];
  let draft = { token: 'first', text: '原生草稿', plain: false };
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = (value, code = 200) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/threads') return data({ machine, workspaces: [], threads: [{ id: 'current', title: '测试' }] });
    if (pathname === '/api/threads/current/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: state\ndata: {"connection":"live","threadId":"current","items":[],"turns":[],"approvals":[],"questions":[],"cdp":true,"canSend":true}\n\n');
      return;
    }
    const body = req.method === 'POST' ? JSON.parse(await reqBody(req) || '{}') : null;
    if (pathname === '/api/client-defaults') {
      if (body) Object.assign(defaults, body.codex);
      const clientDefaults = { clients: { codex: defaults } };
      return data(body ? { ok: true, clientDefaults } : clientDefaults);
    }
    if (pathname.endsWith('/settings')) {
      if (body) Object.assign(current, body);
      return data({ current, models });
    }
    if (pathname.endsWith('/send-draft')) {
      requests.push(body);
      draft = null;
      return data({ ok: true });
    }
    if (pathname.endsWith('/send')) {
      requests.push(body);
      if (body.draftToken === 'old') draft = { token: 'changed', text: '新版', plain: true };
      if (draft && body.draftToken !== draft.token) return data({ code: 'DESKTOP_DRAFT', draft }, 409);
      return data({ status: 'confirmed' });
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  async function reqBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks).toString();
  }
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 760 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack));
  await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture','["codex"]'));
  await page.goto('http://127.0.0.1:' + server.address().port + '/?thread=current');
  await page.fill('#input:enabled', '手机原文');
  await page.click('#send');
  await page.getByText('仅发送桌面草稿，保留手机消息').click();
  await page.getByText('桌面草稿已发送，手机消息已保留').waitFor();
  assert.deepEqual(requests[1], { draftToken: 'first' });
  await page.reload();
  await page.getByText('处理手机消息', { exact: true }).click();
  assert.equal(requests.length, 2);
  draft = { token: 'old', text: '旧版', plain: true };
  await page.getByText('发送手机消息', { exact: true }).click();
  await page.getByText('合并草稿与手机消息后发送').click();
  await page.getByText('新版', { exact: true }).waitFor();
  await page.getByText('合并草稿与手机消息后发送').click();
  await page.locator('#sheet').waitFor({ state: 'hidden' });
  await page.locator('.message-status').filter({ hasText: '已发送' }).waitFor();
  assert.equal(requests.at(-1).text, '新版\n手机原文');
  assert.equal(requests.at(-1).draftToken, 'changed');
  draft = { token: 'replace', text: '不要合并', plain: true };
  await page.fill('#input:enabled', '只发这条');
  await page.click('#send');
  await page.getByText('清空桌面草稿和附件，仅发送手机消息').click();
  await page.locator('.userMessage').filter({ hasText: '只发这条' }).getByText('已发送', { exact: false }).waitFor();
  assert.equal(requests.at(-1).text, '只发这条');
  assert.equal(requests.at(-1).draftToken, 'replace');

  const checkbox = page.getByLabel('同时设为 Codex 新建会话的默认模型与推理强度');
  const save = async () => {
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.locator('#sheet').waitFor({ state: 'hidden' });
  };
  await page.click('#model-trigger');
  assert.equal(await checkbox.isChecked(), false);
  await page.getByLabel('推理强度', { exact: true }).selectOption('high');
  await checkbox.check();
  await save();
  assert.deepEqual(defaults, { model: 'test', effort: 'high', permissionMode: 'manual' });
  await page.reload();
  await page.locator('#input:enabled').waitFor();
  await page.click('#model-trigger');
  assert.equal(await checkbox.isChecked(), true);
  await checkbox.uncheck();
  await save();
  assert.deepEqual(defaults, { model: '', effort: '', permissionMode: 'manual' });
  await page.click('#model-trigger');
  await checkbox.check();
  await save();
  assert.equal(defaults.effort, 'high');
  assert.deepEqual(errors, []);
});

test('安卓只从对话导航条下拉刷新，保留草稿和选择，失败后可重试，支持 ChatGPT', { skip: !chrome }, async t => {
  const machine = { id: 'fixture', name: '电脑', capabilities: {}, agents: [{id: 'codex', label: 'Codex', capabilities: {}}] };
  const chat = '11111111-2222-3333-4444-555555555555';
  let streams = 0, threadLists = 0, chatReads = 0, fail = false, resume;
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/threads') {
      threadLists++;
      if (fail) return res.writeHead(503).end();
      return data({ machine, workspaces: [], desktopThreadId: 'other',
        threads: [{ id: 'current', title: '本条会话' }, { id: 'other', title: '其他会话' }] });
    }
    if (pathname === '/api/threads/current/stream') {
      streams++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = () => res.write('event: state\ndata: {"connection":"live","threadId":"current","items":[],"turns":[],"approvals":[],"questions":[]}\n\n');
      if (streams === 2) {
        res.write('event: state\ndata: {"connection":"connecting","threadId":"current"}\n\n');
        resume = send;
      } else send();
      return;
    }
    if (pathname === '/api/chatgpt/chats') return data({ state:'ready', chats:[{id:chat,title:'测试'}] });
    if (pathname === '/api/chatgpt/chats/' + chat) {
      if (searchParams.has('refresh')) chatReads++;
      return data({ title:'测试', ready:true, messages:[] });
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile:true });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack));
  await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture','["codex"]'));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const touch = await page.context().newCDPSession(page);
  async function pull(distance, top = 22, dx = 0, inspect) {
    const send = (type, step) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: step === undefined ? [] :
      [{x: 52 + dx * step, y: top + distance * step}] });
    await send('touchStart', 0);
    for (const step of [0.25, 0.5, 0.75, 1]) {
      await send('touchMove', step);
      await inspect?.(step);
    }
    await send('touchEnd');
  }
  await page.goto(origin + '/?thread=current');
  await page.locator('#input:enabled').fill('不会丢失的草稿');
  await page.evaluate(() => import('/android-pull-refresh.js'));
  await page.waitForFunction(() => document.querySelector('link[href="/android-pull-refresh.css"]')?.sheet);
  const badge = page.locator('.android-pull-refresh');
  const handleVisible = () => page.locator('.topbar').evaluate(bar => getComputedStyle(bar, '::after').content !== 'none');
  assert.equal(await handleVisible(), false);
  assert.equal(await badge.isHidden(), true);
  const layout = () => page.evaluate(() => {
    const viewport = document.querySelector('#viewport');
    const top = selector => document.querySelector(selector).getBoundingClientRect().top;
    return {
      header: top('.topbar'), input: top('#input'), message: top('#transcript'),
      scrollTop: viewport.scrollTop, height: viewport.clientHeight, start: top('#viewport'),
      bottom: document.elementFromPoint(165, top('#dock') + 6)?.closest('#dock')?.id
    };
  });
  const settled = () => page.locator('#viewport:not([data-pull-motion])').waitFor();
  const before = [threadLists, streams];
  await page.locator('#settings-trigger').tap();
  await page.locator('#settings-menu').waitFor();
  assert.equal(await handleVisible(), false);
  await page.locator('#settings-trigger').tap();
  await page.evaluate(() => {
    document.querySelector('#transcript').style.minHeight = '1800px';
    document.querySelector('#viewport').scrollTop = 420;
  });
  const initial = await layout();
  assert.ok(initial.scrollTop > 0);
  await pull(35);
  await settled();
  assert.equal(await badge.isHidden(), true);
  assert.deepEqual(await layout(), initial);
  await pull(86, 22, 125);
  assert.deepEqual([threadLists, streams], before);
  const connecting = page.waitForResponse(response => response.url().endsWith('/threads/current/stream'));
  await pull(105, 22, 0, async step => {
    if (step !== .5 && step !== 1) return;
    const ready = step === 1;
    await page.locator(ready ? '.android-pull-refresh[data-state=ready]' : '.android-pull-refresh[data-state=pull]').waitFor();
    assert.equal(await badge.locator('span').textContent(), ready ? '松开刷新' : '下拉刷新');
    assert.equal(await handleVisible(), false);
    const box = await badge.boundingBox();
    const current = await layout();
    const delta = current.start - initial.start;
    assert.ok(ready ? delta > 70 && delta < 100 : delta > 38 && delta < 53);
    assert.ok(Math.abs(current.message - initial.message - delta) < 1);
    assert.ok(Math.abs(box.y + box.height - current.start) < 2);
    assert.equal(current.header, initial.header);
    assert.equal(current.input, initial.input);
    assert.equal(current.height, initial.height);
    assert.equal(current.scrollTop, initial.scrollTop);
    assert.equal(current.bottom, 'dock');
  });
  await connecting;
  await page.locator('.android-pull-refresh[data-state=busy]').waitFor();
  await page.waitForFunction(() => Math.abs(document.querySelector('.android-pull-refresh').getBoundingClientRect().height - 44) < 1);
  assert.equal(await page.locator('#composer-connection').isHidden(), true);
  assert.equal(await page.locator('#notice').isHidden(), true);
  assert.equal((await layout()).input, initial.input);
  await pull(105);
  assert.equal(streams, before[1] + 1);
  resume();
  await page.locator('.android-pull-refresh[data-state=done]').waitFor();
  assert.equal(await badge.locator('.refresh-check').isVisible(), true);
  await settled();
  assert.deepEqual(await layout(), initial);
  assert.deepEqual([threadLists, streams], before.map(n => n + 1));
  assert.equal(await page.locator('#input').inputValue(), '不会丢失的草稿');
  assert.equal(new URL(page.url()).searchParams.get('thread'), 'current');
  assert.equal(await page.locator('dialog[open]').count(), 0);
  fail = true;
  await pull(105);
  await page.locator('.android-pull-refresh[data-state=failed]').waitFor();
  assert.equal(await badge.locator('.refresh-error').evaluate(path => getComputedStyle(path).display), 'block');
  assert.equal(streams, before[1] + 1);
  fail = false;
  await pull(105);
  await page.locator('.android-pull-refresh[data-state=done]').waitFor();
  assert.equal(streams, before[1] + 2);
  assert.equal(await page.locator('#input').inputValue(), '不会丢失的草稿');
  await page.evaluate(() => { delete window.__moraiRefreshConversation; });
  const nextStream = page.waitForRequest(request => request.url().endsWith('/threads/current/stream'));
  await pull(105);
  await nextStream;
  await page.getByText('已请求刷新', { exact: true }).waitFor();
  assert.equal(await page.locator('#input').inputValue(), '不会丢失的草稿');
  await settled();
  const streamCount = streams;
  await pull(120, 200);
  assert.equal(await badge.isHidden(), true);
  assert.equal(streams, streamCount);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(origin + '/?mode=chatgpt&chat=' + chat);
  await page.locator('#chatgpt-input:enabled').fill('另一条草稿');
  await page.evaluate(() => import('/android-pull-refresh.js'));
  const reads = chatReads;
  await pull(105);
  await page.locator('.android-pull-refresh[data-state=done]').waitFor();
  assert.equal(chatReads, reads + 1);
  assert.equal(await page.locator('#chatgpt-input').inputValue(), '另一条草稿');
  assert.deepEqual(errors, []);
});

test('Codex 跟随电脑切换时保存原会话草稿，正在输入时可手动选择继续原会话', { skip: !chrome }, async t => {
  const machine = { id: 'phone-sync', name: '电脑', agents: [{ id: 'codex', label: 'Codex' }], capabilities: { cdp: true } };
  const threads = ['first', 'second', 'third'].map(id => ({ id, title: id, workspace: '项目', workspaceId: 'project' }));
  let focused = 'first';
  const streams = new Map(), attempts = [];
  const sendState = (id, moved) => {
    const state = { cdp: true, threadId: id, connection: moved ? 'history' : 'live',
      activation: moved ? 'available' : undefined, desktopSwitch: moved, items: [], turns: [], canSend: !moved };
    streams.get(id).write('event: state\ndata: ' + JSON.stringify(state) + '\n\n');
  };
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/capabilities') return data({ mode: '桌面 CDP', operations: [] });
    if (pathname === '/api/threads') return data({ machine, threads, workspaces: [], desktopThreadId: focused });
    const id = pathname.split('/')[3];
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      streams.set(id, res);
      return sendState(id);
    }
    if (pathname.endsWith('/activate')) {
      let body = '';
      for await (const part of req) body += part;
      attempts.push([id, JSON.parse(body)]);
      sendState(id);
      return data({});
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 760 },
    storageState: { cookies: [], origins: [{ origin, localStorage: [
      { name: 'morai:client-list:v1:browser:phone-sync', value: '["codex"]' }
    ] }] } });
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const expectThread = async id => {
    await page.waitForURL(url => url.searchParams.get('thread') === id);
    await page.locator('#composer-connection').waitFor({ state: 'hidden' });
    await page.locator('#input:enabled').waitFor();
  };
  await page.goto(origin + '/?thread=first');
  await expectThread('first');
  await page.locator('#input').fill('第一条的草稿');
  await page.locator('#input').blur();
  focused = 'third';
  sendState('first', 'second');
  await page.locator('#composer-follow').click();
  await expectThread('second');
  assert.equal(await page.locator('#input').inputValue(), '');
  await page.locator('#thread-trigger').click();
  assert.equal(await page.locator('#sheet .desktop-actions[open]').count(), 0);
  await page.locator('#sheet .desktop-actions summary').click();
  await page.getByRole('button', { name: '连接能力', exact: true }).last().click();
  const follow = page.getByLabel('跟随电脑切换会话');
  assert.equal(await follow.isChecked(), false);
  await follow.check();
  await page.keyboard.press('Escape');
  sendState('second', 'first');
  await expectThread('first');
  assert.equal(await page.locator('#input').inputValue(), '第一条的草稿');
  sendState('first', 'second');
  await expectThread('second');
  assert.equal(await page.locator('#input').inputValue(), '');
  sendState('second', 'first');
  await expectThread('first');
  assert.equal(await page.locator('#input').inputValue(), '第一条的草稿');
  await page.locator('#input').focus();
  sendState('first', 'second');
  await page.locator('#composer-follow').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('thread'), 'first');
  assert.deepEqual(attempts, []);
  await page.getByRole('button', { name: '继续原会话' }).click();
  await expectThread('first');
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0][1].separateWindow, true);
  await page.locator('#thread-trigger').click();
  await page.locator('#sheet .desktop-actions summary').click();
  await page.getByRole('button', { name: '同步电脑当前会话' }).last().click();
  await expectThread('third');
  assert.equal(await page.locator('#input').inputValue(), '');
  assert.deepEqual(errors, []);
});

test('Codex 快速连接遵守设备选择、核对电脑身份，切换后取消旧激活', { skip: !chrome }, async t => {
  const original = 'c2cfd9b8-7a20-48fd-8ac1-44237be00241';
  const machine = { id: original, name: '电脑', agents: [{ id: 'codex', label: 'Codex' }], capabilities: { cdp: true, codexWindowFocus: true } };
  const threads = ['first', 'slow', 'last'].map(id => ({ id, title: id, workspace: '项目', workspaceId: 'project' }));
  const lists = [], streams = [], attempts = [], windowClients = [];
  let cancelled = false;
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
    const data = (value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/capabilities') return data({ mode: '桌面 CDP', operations: [] });
    if (pathname === '/api/threads') {
      const expected = searchParams.get('forMachine');
      lists.push(expected);
      if (expected && expected !== machine.id) return data({ machine });
      return data({ machine, threads, workspaces: [{ id: 'project', name: '项目', count: 3 }] });
    }
    const id = pathname.split('/')[3];
    if (pathname.endsWith('/stream')) {
      streams.push(id);
      windowClients.push(searchParams.get('windowClient'));
      const connected = id === 'first';
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const state = { cdp: true, threadId: id, connection: connected ? 'live' : 'waiting',
        activation: connected ? undefined : 'available', turns: [], items: [] };
      return res.write('event: state\ndata: ' + JSON.stringify(state) + '\n\n');
    }
    if (pathname.endsWith('/activate')) {
      if (id === 'first') return data({});
      attempts.push(id);
      if (id === 'slow') return res.on('close', () => { cancelled = true; });
      return data({ code: 'THREAD_OPEN_UNCONFIRMED', error: '目标仍在加载' }, 409);
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  const url = origin + '/?thread=first';
  await page.goto(url);
  await page.locator('#choose-clients').waitFor();
  await page.goto(url);
  await page.locator('#choose-clients').waitFor();
  assert.deepEqual(lists, []);
  await page.evaluate(id => localStorage.setItem('morai:client-list:v1:browser:' + id, '["codex"]'), original);
  await page.goto(url);
  const select = id => page.locator('button[data-nav-key="thread-' + id + '"]:visible').first().click();
  const focuses = [];
  page.on('request', request => { if (request.url().endsWith('/first/activate')) focuses.push(request.postDataJSON()); });
  await page.locator('button[data-nav-key="thread-first"]:visible').first().waitFor();
  assert.deepEqual(focuses, []);
  const raised = page.waitForRequest(request => request.url().endsWith('/first/activate'));
  await select('first');
  assert.equal((await raised).postDataJSON().focusOnly, true);
  await page.locator('#sidebar-content .desktop-actions summary').click();
  await page.getByRole('button', { name: '连接能力', exact: true }).first().click();
  const keep = page.getByLabel('保留电脑当前窗口');
  assert.equal(await keep.isChecked(), false);
  await keep.check();
  await page.keyboard.press('Escape');
  await select('first');
  const started = page.waitForRequest(request => request.url().endsWith('/slow/activate'));
  await select('slow');
  const activation = (await started).postDataJSON();
  assert.equal(activation.separateWindow, true);
  assert.deepEqual(focuses, [{ windowClient: activation.windowClient, focusOnly: true }]);
  assert.match(activation.windowClient, /^[a-f0-9]{32}$/);
  assert.deepEqual(windowClients, [activation.windowClient, activation.windowClient]);
  await select('last');
  await page.locator('#composer-connection-text').filter({ hasText: '目标仍在加载' }).waitFor();
  assert.deepEqual(lists, [original]);
  assert.deepEqual(attempts, ['slow', 'last']);
  await page.locator('#composer-reconnect').click();
  await page.locator('#composer-connection-text').filter({ hasText: '目标仍在加载' }).waitFor();
  assert.equal(cancelled, true);
  assert.deepEqual(attempts, ['slow', 'last', 'last']);
  assert.equal(await page.evaluate(key => localStorage.getItem('morai:separate-codex:' + key), original), null);
  machine.id = 'ceee9f28-21ed-4112-9ed9-9029402cd842';
  await page.goto(url);
  await page.locator('#choose-clients').waitFor();
  assert.deepEqual(lists, [original, original]);
  assert.deepEqual(streams, ['first', 'slow', 'last']);
  assert.deepEqual(errors, []);
});

test('默认客户端只在启用项中按上次选择、运行中、最新未读、列表首项选择，明确链接优先', { skip: !chrome }, async t => {
  const agents = ['hidden', 'codex', 'kimi', 'workbuddy'].map(id => ({ id, label: id }));
  const machine = { id: 'selection', agents, capabilities: {} };
  const activity = {
    hidden: [{ id: 'hidden', status: 'running', updatedAt: 900 }],
    codex: [{ id: 'old', status: 'unread', resultAt: 70, updatedAt: 500 }],
    kimi: [{ id: 'busy', status: 'running', updatedAt: 100 }],
    workbuddy: [{ id: 'new', status: 'unread', resultAt: 90 }]
  };
  const lists = [];
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/activity') return data({ machine, agents: agents.map(row => ({ ...row, threads: activity[row.id] })) });
    if (pathname.endsWith('/threads')) {
      const agent = pathname.split('/')[3] || 'codex';
      lists.push(agent);
      return data({ machine, workspaces: [], desktopThreadId: 'first', threads: [{ id: 'first', title: '首项' },
        ...activity[agent].map(row => ({ ...row, title: row.id, running: row.status === 'running', unread: row.status === 'unread' }))] });
    }
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.write('event: state\ndata: {"connection":"live","items":[],"turns":[],"approvals":[],"questions":[]}\n\n');
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ storageState: { cookies: [], origins: [{ origin, localStorage: [
    { name: 'morai:client-list:v1:browser:selection', value: '["codex","kimi","workbuddy"]' },
    { name: 'morai:last-agent:selection', value: 'hidden' }
  ] }] } });
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const expectOpen = (agent, thread) => page.waitForURL(url =>
    (url.searchParams.get('agent') || 'codex') === agent && url.searchParams.get('thread') === thread);
  await page.goto(origin);
  await expectOpen('kimi', 'busy');
  await page.click('#settings-trigger');
  await page.locator('.settings-client-item').filter({ hasText: 'codex' }).click();
  await expectOpen('codex', 'old');
  await page.goto(origin);
  await expectOpen('codex', 'old');
  await page.goto(origin + '/?agent=kimi&thread=first');
  await page.locator('#input:enabled').waitFor();
  await page.goto(origin);
  await expectOpen('kimi', 'first');
  activity.kimi = [];
  await page.evaluate(() => localStorage.removeItem('morai:last-agent:selection'));
  await page.reload();
  await expectOpen('workbuddy', 'new');
  activity.workbuddy = activity.codex = [];
  await page.evaluate(() => localStorage.removeItem('morai:last-agent:selection'));
  await page.goto(origin);
  await expectOpen('codex', 'first');
  assert.deepEqual(lists, ['kimi', 'codex', 'codex', 'kimi', 'kimi', 'workbuddy', 'codex']);
  assert.deepEqual(errors, []);
});

test('手机与网页从客户端管理独立启用 Instant、Work，分别恢复对话、草稿和附件，切换不发送', { skip: !chrome }, async t => {
  const machine = { id: 'modes', name: '测试机', agents: [{ id: 'codex', label: 'Codex' }],
    capabilities: { chatgptModes: true, remoteControl: true } };
  const requests = [], sent = [];
  const targets = {
    instant: { mode: 'chat', chatMode: 'instant', model: '即时', effort: 'none' },
    work: { mode: 'work', chatMode: 'work', model: '6.3 Astra 中', effort: 'medium', project: '示例' }
  };
  const chat = { id: '11111111-2222-3333-4444-555555555550', title: '上次对话' };
  const work = { id: '11111111-2222-3333-4444-555555555552', title: '上次工作', work: true };
  let current = 'work', fail = false, returned = 0;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = (value, code = 200) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/threads') return data({ threads: [{ id: 'code', title: '编程' }], workspaces: [], machine });
    if (pathname === '/api/chatgpt/upload') return data({ id: 'test-file' });
    if (pathname === '/api/activity') return data({ machine, agents: [] });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: state\ndata: ' + JSON.stringify({ connection: 'live', canSend: true, threadId: 'code', turns: [], items: [] }) + '\n\n');
      return;
    }
    if (pathname === '/api/chatgpt/return-to-codex') { returned++; return data({ ok: true }); }
    if (pathname.startsWith('/api/chatgpt/') && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body);
      if (pathname.endsWith('/model')) {
        requests.push(payload);
        if (fail) return data({ error: '无法确认模型' }, 409);
        current = payload.mode;
        return data({ ...targets[current], id: payload.id });
      }
      if (payload.prepareSend) return data({ ...targets[current], token: 'prepared' });
      sent.push(payload);
      return data({ id: '11111111-2222-3333-4444-555555555550' });
    }
    if (pathname === '/api/chatgpt/chats') return data({ state: 'ready', source: 'desktop', supportsWork: true,
      desktopThreadId: work.id, machineName: machine.name, chats: [chat, work] });
    const row = [chat, work].find(c => pathname === '/api/chatgpt/chats/' + c.id);
    if (row) {
      return data({ ...row, ...targets[row.work ? 'work' : 'instant'], ready: true, messages: [] });
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true });
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const prompts = [];
  page.on('dialog', dialog => { prompts.push(dialog.message()); return dialog.dismiss(); });
  await page.addInitScript(() => {
    for (const os of ['browser','android']) {
      const key = 'morai:client-list:v1:' + os + ':modes';
      if (!localStorage.getItem(key)) localStorage.setItem(key, '["codex"]');
    }
  });
  await page.goto('http://127.0.0.1:' + server.address().port + '/?thread=code');
  const input = page.locator('#chatgpt-input:enabled');
  const hint = page.locator('.chatgpt-mode-hint');
  const menu = page.locator('#settings-client-list');
  const open = async label => {
    await page.click('#settings-trigger');
    await menu.getByText(label, { exact: true }).click();
    if (label === 'Codex') await page.locator('#thread-trigger:visible').waitFor();
    else await page.locator('#chatgpt-client').filter({ hasText: label }).waitFor();
  };
  const manage = async () => {
    await page.click('#settings-trigger');
    await page.click('#manage-clients');
    await page.locator('.client-options input[value="work"]').waitFor();
  };
  const save = () => page.click('.client-actions .primary');
  const ready = label => hint.filter({ hasText: label === 'Instant' ? /Instant.*即时/ : /Work.*Astra/ }).waitFor();
  assert.equal(await page.locator('#quick-modes:visible, #mode-switch:visible').count(), 0);
  await page.locator('#input:enabled').fill('编码草稿');
  await manage();
  await page.check('.client-options input[value="instant"]');
  await save();
  await page.click('#settings-trigger');
  assert.equal(await menu.getByText('Work', { exact: true }).count(), 0);
  await page.click('#manage-clients');
  await page.check('.client-options input[value="work"]');
  await save();
  await open('Instant');
  await ready('Instant');
  assert.equal(requests.at(-1).id, undefined);
  await input.fill('手机草稿');
  await page.setInputFiles('#chatgpt-files', { name: 'instant.txt', mimeType: 'text/plain', buffer: Buffer.from('只留在 Instant') });
  await page.locator('#chatgpt-attachments').getByText('instant.txt').waitFor();
  assert.match(await hint.innerText(), /Instant.*即时/);
  await open('Work');
  await ready('Work');
  assert.equal(requests.at(-1).id, undefined);
  assert.equal(await input.inputValue(), '');
  assert.equal(await page.locator('#chatgpt-attachments').isVisible(), false);
  await input.fill('工作草稿');
  assert.match(await hint.innerText(), /Work.*Astra.*示例/);
  await page.locator('#chatgpt-send').click();
  await page.locator('#chatgpt-feedback').filter({ hasText: '取消发送' }).waitFor();
  assert.equal(prompts.length, 1);
  await page.locator('#chatgpt-trigger').click();
  await page.locator('#sheet').getByText(work.title).waitFor();
  assert.equal(await page.locator('#sheet .machine-tabs [aria-selected=true]').innerText(), '测试机');
  assert.equal(await page.locator('#sheet .sheet-mode-switch:visible').count(), 0);
  assert.equal(await page.locator('#sheet').getByText(chat.title).count(), 0);
  const clients = page.getByRole('tablist', { name: '切换客户端' });
  assert.deepEqual(await clients.getByRole('tab').allTextContents(), ['Codex', 'Instant', 'Work']);
  assert.equal(await clients.getByRole('tab', { selected: true }).innerText(), 'Work');
  assert.equal(await clients.evaluate(el => el.previousElementSibling.classList.contains('machine-tabs')), true);
  await clients.getByRole('tab', { name: 'Instant' }).tap();
  await page.locator('#sheet').getByText(chat.title).waitFor();
  assert.equal(await clients.getByRole('tab', { selected: true }).innerText(), 'Instant');
  assert.equal(await page.locator('#sheet').getByText(work.title).count(), 0);
  assert.equal(await page.locator('#chatgpt-trigger .client-mark').getAttribute('data-brand'), 'chatgpt');
  await page.click('#sheet-close');
  await ready('Instant');
  assert.equal(await input.inputValue(), '手机草稿');
  assert.match(await page.textContent('#chatgpt-attachments'), /instant.txt/);
  current = 'work';
  await page.locator('#chatgpt-send').click();
  await hint.filter({ hasText: '模式已经改变' }).waitFor();
  assert.equal(prompts.length, 1);
  assert.equal(await page.locator('#chatgpt-send').isDisabled(), true);
  fail = true;
  await open('Instant');
  await hint.filter({ hasText: '无法确认模型' }).waitFor();
  assert.equal(await page.locator('#chatgpt-send').isDisabled(), true);
  fail = false;
  await open('Codex');
  assert.equal(await page.locator('#input').inputValue(), '编码草稿');
  await page.setViewportSize({ width: 1140, height: 720 });
  await open('Instant');
  await ready('Instant');
  assert.equal(await input.inputValue(), '手机草稿');
  await page.click('#chatgpt-trigger');
  assert.equal(await page.locator('#sheet .machine-tabs [aria-selected=true]').innerText(), '测试机');
  await page.click('#sheet-close');
  assert.equal(returned, 1);
  assert.equal(await page.locator('#mode-switch').isVisible(), false);
  const sidebar = page.locator('#chatgpt-sidebar-content');
  const sidebarClients = page.locator('#conversation-sidebar > .machine-tabs + .client-tabs');
  assert.deepEqual(await sidebarClients.getByRole('tab').allTextContents(), ['Codex', 'Instant', 'Work']);
  assert.equal(await sidebarClients.getByRole('tab', { selected: true }).innerText(), 'Instant');
  assert.equal(await sidebar.getByText(work.title).count(), 0);
  await sidebar.getByText(chat.title).click();
  await page.waitForFunction(() => location.search.includes('5550') && !document.querySelector('.chatgpt-mode-hint').innerText.includes('正在切换'));
  await input.fill('原会话保留');
  await sidebarClients.getByRole('tab', { name: 'Work' }).click();
  await ready('Work');
  assert.equal(await page.locator('#sheet').isVisible(), false);
  assert.equal(await sidebarClients.getByRole('tab', { selected: true }).innerText(), 'Work');
  assert.equal(await input.inputValue(), '工作草稿');
  await sidebar.getByText(work.title).click();
  await ready('Work');
  assert.equal(requests.at(-1).id, work.id);
  await input.fill('工作会话草稿');
  await sidebarClients.getByRole('tab', { name: 'Instant' }).click();
  await ready('Instant');
  assert.equal(requests.at(-1).id, chat.id);
  assert.equal(await input.inputValue(), '原会话保留');
  await page.locator('#chatgpt-new-chip').click();
  await ready('Instant');
  assert.equal(await input.inputValue(), '手机草稿');
  assert.equal(requests.at(-1).id, undefined);
  await open('Work');
  await ready('Work');
  assert.equal(requests.at(-1).id, work.id);
  assert.equal(await input.inputValue(), '工作会话草稿');
  await manage();
  await page.uncheck('.client-options input[value="codex"]');
  await page.uncheck('.client-options input[value="instant"]');
  await save();
  await page.reload();
  await ready('Work');
  assert.equal(requests.at(-1).id, work.id);
  await manage();
  await page.uncheck('.client-options input[value="work"]');
  await save();
  await page.locator('#choose-clients').waitFor();
  assert.deepEqual(sent, []);
  assert.deepEqual(errors, []);
});

test('手机新建 Instant 时列表刷新不抢读，临时错位自动恢复且不重复发送或切换桌面', { skip: !chrome }, async t => {
  const machine = { id: 'instant-fixture', name: '测试机', capabilities: {} };
  const chat = { id: '11111111-2222-3333-4444-555555555556', title: '即时对话' };
  const home = { mode: 'chat', chatMode: 'instant', model: '即时' };
  const base = '/api/chatgpt/chats';
  const posts = [], reads = [];
  const server = createServer(async (req, res) => {
    const { pathname, search } = new URL(req.url, 'http://127.0.0.1');
    const data = (value, code = 200) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/threads') return data({ threads: [], workspaces: [], machine });
    if (pathname === '/api/activity') return data({ machine, agents: [] });
    if (pathname === base && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body);
      if (payload.prepareSend) return data({ ...home, token: 'confirmed' });
      posts.push(payload);
      return data({ id: chat.id });
    }
    if (pathname === base) {
      if (posts.length) await new Promise(resolve => setTimeout(resolve, 80));
      return data({ source: 'desktop', state: 'ready', machineName: machine.name,
        supportsWork: true, home, chats: posts.length ? [chat] : [] });
    }
    if (pathname === base + '/' + chat.id) {
      reads.push(search);
      const count = reads.length;
      if (count === 1) await new Promise(resolve => setTimeout(resolve, 300));
      if (count === 2 || count === 3) return data({ error: '桌面当前显示了其他会话' }, 404);
      return data({ ...chat, ...home, active: count === 1, ready: true, messages: [
        { role: 'user', id: 'user', text: '新建即时消息' },
        { role: 'assistant', id: 'answer', text: count === 1 ? '已显示的正文' : '回复同步完成' }
      ] });
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 710 }, hasTouch: true });
  page.setDefaultTimeout(7000);
  await page.goto('http://127.0.0.1:' + server.address().port + '/?mode=chatgpt');
  await page.locator('#chatgpt-input:enabled').fill('新建即时消息');
  await page.locator('#chatgpt-send').click();
  await page.getByText('已显示的正文', { exact: true }).first().waitFor();
  await page.locator('#chatgpt-input:enabled').fill('保留的下一条草稿');
  await page.locator('.chatgpt-mode-hint').filter({ hasText: '正在重新连接' }).waitFor();
  assert.equal(await page.locator('#chatgpt-send').isDisabled(), true);
  assert.equal(await page.getByText('已显示的正文', { exact: true }).first().isVisible(), true);
  await page.getByText('回复同步完成', { exact: true }).first().waitFor();
  assert.equal(await page.locator('#chatgpt-send').isEnabled(), true);
  assert.equal(await page.inputValue('#chatgpt-input'), '保留的下一条草稿');
  assert.deepEqual(posts, [{ text: '新建即时消息', targetToken: 'confirmed' }]);
  assert.deepEqual(reads, ['?refresh=1', '', '', '']);
});

test('手机 Work 明示电脑、项目、模型，取消时保留草稿，新建和续聊逐次确认', { skip: !chrome }, async t => {
  const machine = { id: 'work-fixture', name: '测试机', capabilities: {} };
  const chat = { id: '11111111-2222-3333-4444-555555555550', title: '工作对话', work: true };
  const ordinary = { id: '11111111-2222-3333-4444-555555555551', title: '简单提问' };
  const home = { mode: 'work', project: '样例', model: '6.3 Astra Pro' };
  const posted = [];
  let prepared = 0;
  const base = '/api/chatgpt/chats';
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/threads') return data({ threads: [], workspaces: [], machine });
    if (pathname === '/api/activity') return data({ machine, agents: [] });
    if (req.method === 'POST' && (pathname === base || pathname.endsWith('/send'))) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body);
      if (payload.prepareSend) return data({ ...home, machineName: machine.name,
        ...(pathname !== base && { id: chat.id, project: 'D:/样例' }), token: 'target-' + ++prepared });
      posted.push(payload);
      return data({ id: chat.id });
    }
    if (pathname === base) return data({ source: 'desktop', state: 'ready', machineName: machine.name,
      supportsWork: true, home, chats: [chat, ordinary] });
    if (pathname === base + '/' + chat.id) return data({ ...chat, model: home.model, ready: true, project: 'D:/样例', messages: [] });
    if (pathname === base + '/' + ordinary.id) return data({ ...ordinary, ready: true, messages: [] });
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 710 }, hasTouch: true });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const prompts = [];
  page.on('dialog', dialog => {
    prompts.push(dialog.message());
    return prompts.length === 1 ? dialog.dismiss() : dialog.accept();
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/?mode=chatgpt&chat=';
  const hint = page.locator('#chatgpt-composer .chatgpt-mode-hint');
  const input = page.locator('#chatgpt-input:enabled');
  const send = page.locator('#chatgpt-send');
  await page.goto(url.slice(0, -6));
  await input.waitFor();
  assert.equal(await page.locator('#chatgpt-new-chip').isHidden(), true);
  assert.match(await hint.innerText(), /Work.*样例/);
  await page.goto(url + chat.id);
  await input.fill('保留这条草稿');
  assert.match(await hint.innerText(), /Work.*6.3 Astra Pro.*测试机.*样例/);
  await send.click();
  await page.locator('#chatgpt-feedback').filter({ hasText: '取消发送' }).waitFor();
  assert.equal(await input.inputValue(), '保留这条草稿');
  assert.deepEqual(posted, []);
  assert.match(prompts[0], /Work[\s\S]*6.3 Astra Pro[\s\S]*测试机[\s\S]*D:\/样例[\s\S]*工作对话/);
  await send.click();
  await page.waitForFunction(() => !document.querySelector('#chatgpt-input').value);
  await page.locator('#chatgpt-new-chip').click();
  await input.fill('新建工作任务');
  await send.click();
  await page.locator('#chatgpt-new-chip').waitFor();
  assert.match(prompts[2], /Work[\s\S]*新对话/);
  assert.deepEqual(posted, [{ text: '保留这条草稿', targetToken: 'target-2' }, { text: '新建工作任务', targetToken: 'target-3' }]);
  await page.goto(url + ordinary.id);
  await input.fill('普通提问');
  assert.match(await hint.innerText(), /普通 Chat/);
  await send.click();
  await page.waitForFunction(() => !document.querySelector('#chatgpt-input').value);
  assert.deepEqual(posted[2], { text: '普通提问' });
  assert.equal(prompts.length, 3);
  assert.deepEqual(errors, []);
});

test('opening the app chooses a conversation without opening the picker', { skip: !chrome }, async t => {
  const threads = [{ id: 'first', title: '第一条会话' }, { id: 'desktop', title: '桌面会话' }, { id: 'last', title: '上次的会话' }];
  const chats = threads.map(({ title }, i) => ({ id: `11111111-2222-3333-4444-55555555555${i}`, title }));
  const machine = { id: 'fixture', name: 'Fixture', capabilities: {} };
  let codexDesktop = 'desktop';
  let chatgptDesktop = chats[1].id;
  let chatActivity = [];
  let empty = false;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/threads') return data({ threads: empty ? [] : threads, workspaces: [], desktopThreadId: codexDesktop, machine });
    if (pathname === '/api/activity') return data({ machine, agents: [{ id: 'chatgpt', threads: chatActivity }] });
    if (pathname === '/api/chatgpt/chats') return data({ state: 'ready', source: 'desktop', chats, desktopThreadId: chatgptDesktop });
    if (pathname.startsWith('/api/chatgpt/chats/')) return data({ title: chats.find(row => pathname.endsWith(row.id))?.title, ready: true, messages: [] });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`event: state\ndata: ${JSON.stringify({ connection: 'live', items: [], turns: [] })}\n\n`);
      return;
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 710 }, hasTouch: true,
    storageState: { cookies: [], origins: [{ origin, localStorage: [
      { name: 'morai:last-thread', value: 'last' }, { name: 'morai:last-chatgpt:fixture', value: chats[2].id }
    ] }] } });
  async function expectConversation(key, id) {
    await page.waitForURL(url => url.searchParams.get(key) === id, { timeout: 8000 });
    if (key === 'chat') await page.locator('#chatgpt-input:enabled').waitFor({ timeout: 8000 });
    assert.equal(await page.locator('#sheet').evaluate(sheet => sheet.open), false);
  }
  await page.goto(origin);
  await expectConversation('thread', 'last');
  codexDesktop = 'first';
  await page.reload();
  await expectConversation('thread', 'last');
  await page.goto(origin + '/?thread=last');
  await expectConversation('thread', 'last');
  await page.reload();
  await expectConversation('thread', 'last');
  codexDesktop = 'deleted';
  await page.goto(origin);
  await expectConversation('thread', 'last');
  const forgetThread = () => page.evaluate(() => localStorage.setItem('morai:last-thread:fixture', 'deleted'));
  threads[0].unread = true;
  threads[0].resultAt = 100;
  threads[1].unread = true;
  threads[1].resultAt = 200;
  threads[2].running = true;
  await forgetThread();
  await page.goto(origin + '/?thread=deleted');
  await expectConversation('thread', 'last');
  threads[2].running = false;
  await forgetThread();
  await page.goto(origin);
  await expectConversation('thread', 'desktop');
  threads[0].unread = threads[1].unread = false;
  await forgetThread();
  await page.goto(origin);
  await expectConversation('thread', 'first');
  empty = true;
  await page.goto(origin);
  await page.getByText('暂无 Codex 会话。', { exact: true }).waitFor({ timeout: 8000 });
  assert.equal(await page.locator('#sheet').evaluate(sheet => sheet.open), false);

  await page.goto(origin + '/?mode=chatgpt');
  await expectConversation('chat', chats[2].id);
  chatgptDesktop = undefined;
  chatActivity = [{ id: chats[1].id, status: 'running' }];
  await page.reload();
  await expectConversation('chat', chats[2].id);
  await page.evaluate(() => localStorage.removeItem('morai:last-chatgpt:fixture'));
  await page.reload();
  await expectConversation('chat', chats[1].id);
  chatActivity = [];
  await page.evaluate(() => localStorage.removeItem('morai:last-chatgpt:fixture'));
  await page.reload();
  await expectConversation('chat', chats[0].id);
});

test('desktop unpin closes the menu in place and mobile pin returns to its picker', { skip: !chrome }, async t => {
  const threads = [{ id: 'current', title: '当前会话' }, { id: 'older', title: '较早会话', pinned: true }];
  const changes = [];
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/threads') return data({ threads, workspaces: [], machine: { id: 'fixture', capabilities: {} } });
    if (pathname === '/api/threads/older/pin' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { pinned } = JSON.parse(body);
      changes.push(pinned);
      threads[1].pinned = pinned;
      return data({ ok: true, pinned, threads, workspaces: [] });
    }
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: state\ndata: {"connection":"live","items":[],"turns":[]}\n\n');
      return;
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(6000);
  await page.goto(`http://127.0.0.1:${server.address().port}/?thread=current`);
  await page.locator('#sidebar-tab-recent').click();
  const query = page.locator('#sidebar-content input[type=search]');
  await query.fill('较早');
  const menu = page.getByRole('button', { name: '较早会话 的选项' });
  await menu.click();
  await page.getByRole('button', { name: '取消置顶', exact: true }).click();
  await page.locator('#sheet').waitFor({ state: 'hidden' });
  await page.locator('#sidebar-results [data-nav-key="thread-older"]').waitFor();
  assert.equal(await page.locator('#sidebar-results .sidebar-section-label').count(), 0);
  assert.equal(await query.inputValue(), '较早');
  assert.equal(new URL(page.url()).searchParams.get('thread'), 'current');
  await page.setViewportSize({ width: 390, height: 710 });
  await page.locator('#thread-trigger').click();
  await menu.click();
  await page.getByRole('button', { name: '置顶', exact: true }).click();
  await page.locator('#sheet .thread-pin').waitFor();
  assert.deepEqual(changes, [false, true]);
});

test('five native Codex pins can be removed on a legacy host even when its sidebar reports them again', { skip: !chrome }, async t => {
  const threads = Array.from({ length: 5 }, (_, i) => ({ id: 'native-' + i, title: '会话 ' + i, pinned: true }));
  let machine = 'legacy';
  let fail = true;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = (value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/threads') return data({ threads, workspaces: [], machine: { id: machine } });
    if (pathname.endsWith('/pin') && req.method === 'POST') {
      if (fail) return data({ error: '置顶保存失败' }, 500);
      let body = '';
      for await (const chunk of req) body += chunk;
      // Legacy MORAI merges pinned=true from Codex after successfully saving pinned=false.
      return data({ ok: true, pinned: JSON.parse(body).pinned, threads, workspaces: [] });
    }
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.write('event: state\ndata: {"connection":"live","items":[],"turns":[]}\n\n');
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:' + server.address().port + '/?thread=native-0');
  await page.locator('#sidebar-tab-recent').click();
  const pins = page.locator('#sidebar-results [data-nav-key^="pinned-"]');
  const unpin = page.getByRole('button', { name: '取消置顶', exact: true });
  const options = i => page.getByRole('button', { name: '会话 ' + i + ' 的选项', exact: true });
  await options(0).click();
  await unpin.click();
  await page.locator('#sheet').getByText('置顶保存失败').waitFor();
  assert.equal(await pins.count(), 5);
  fail = false;
  for (let i = 0; i < 5; i++) {
    if (i) await options(i).click();
    await unpin.click();
    await page.locator('#sheet').waitFor({ state: 'hidden' });
    assert.equal(await pins.count(), 4 - i);
  }
  await page.reload();
  await options(1).waitFor();
  assert.equal(await pins.count(), 0);
  await options(1).click();
  await page.getByRole('button', { name: '置顶', exact: true }).click();
  await page.locator('#sheet').waitFor({ state: 'hidden' });
  assert.equal(await pins.count(), 1);
  machine = 'another-computer';
  await page.reload();
  await options(1).waitFor();
  assert.equal(await pins.count(), 5);
});

test('Codex 请求单选自动进入下一题，保留多选和错误，完成后自动关闭', { skip: !chrome }, async t => {
  const machine = { id: 'test', capabilities: { remoteControl: true } };
  let question = 1, selected = false, sends = 0;
  let flow, stream;
  const clicks = [];
  const update = (otherRequests, items = []) => stream.write('event: state\ndata: ' + JSON.stringify({
    threadId: 't', connection: 'live', cdp: true, items, turns: [], approvals: [], otherRequests
  }) + '\n\n');
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = (value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/threads') return data({ threads: [{ id: 't', title: '测试' }], workspaces: [], machine });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      stream = res;
      return update(1);
    }
    if (pathname.endsWith('/native-panels')) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const input = JSON.parse(raw);
      const { control } = input;
      if (flow) {
        if (control) clicks.push(control);
        const panels = flow(control, input);
        if (panels instanceof Error) return data({ error: panels.message }, 409);
        return data({ panels });
      }
      if (control === 'choice') selected = true;
      if (control === 'send') {
        sends++;
        if (sends === 1) return data({ error: '发送失败，请重试。' }, 409);
        if (sends === 2) { question++; selected = false; }
      }
      // A desktop transition can leave the old panel visible for one more snapshot.
      if (sends === 3 && !control) return data({ panels: [] });
      return data({ panels: [{
        key: 'panel-' + question, heading: '第 ' + question + ' 题', question: true, multiple: false, fields: [],
        controls: [{ key: 'choice', number: 1, title: '示例选项', checked: selected },
          { key: 'send', title: '发送', disabled: !selected }]
      }] });
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:' + server.address().port + '/?thread=t');
  const sheet = page.locator('#sheet');
  const send = sheet.getByRole('button', { name: '发送', exact: true });
  const choice = sheet.getByText('示例选项');
  await page.getByRole('button', { name: '处理 Codex 请求' }).click();
  await choice.click();
  await sheet.getByText('发送失败，请重试。').waitFor();
  assert.equal(sends, 1);
  assert.equal(await sheet.locator('.native-request-option').getAttribute('aria-pressed'), 'true');
  await send.click();
  await sheet.getByText('第 2 题').waitFor();
  await choice.click();
  await sheet.waitFor({ state: 'hidden' });
  assert.equal(sends, 3);

  const open = () => page.getByRole('button', { name: '处理 Codex 请求' }).click();
  const first = { key: 'one', heading: '第一题', fields: [], question: true, multiple: false, controls: [
    { key: 'radio', number: 1, title: '选蓝色', checked: false },
    { key: 'next', title: '下一题', disabled: true }
  ] };
  const second = { key: 'two', heading: '第二题', fields: [], question: true, multiple: false, controls: [
    { key: 'finish', number: 1, title: '选绿色' }
  ] };
  let step = 0, transitionReads = 0;
  flow = control => {
    // The selection, Next button and next question become visible in separate snapshots.
    if (control === 'radio') { step = 1; return [first]; }
    if (control === 'next') { step = 2; update(0); return []; }
    if (control === 'finish') { step = 3; return [{ ...second, key: 'remounted' }]; }
    if (step === 1) return [{ ...first, key: 'one-selected', controls: [
      { ...first.controls[0], key: 'radio-remounted', checked: true }, { ...first.controls[1], disabled: false }
    ] }];
    if (step === 2 && ++transitionReads === 1) return [];
    return step === 0 ? [first] : step === 2 ? [second] : [];
  };
  await open();
  await sheet.getByText('选蓝色').click();
  await sheet.getByText('第二题').waitFor();
  assert.deepEqual(clicks, ['radio', 'next']);
  update(1);
  await page.getByRole('button', { name: '处理 Codex 请求' }).waitFor();
  await sheet.getByText('选绿色').click();
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(clicks, ['radio', 'next', 'finish']);

  // A checkbox can be one of several choices. Advancing requires an explicit click.
  flow = control => [{ ...first, multiple: true, controls: [
    { ...first.controls[0], checked: Boolean(control) }, { ...first.controls[1], disabled: false }
  ] }];
  await open();
  await sheet.getByText('选蓝色').click();
  await sheet.locator('[aria-pressed="true"]').waitFor();
  assert.equal(clicks.at(-1), 'radio');
  await page.click('#sheet-close');

  // A one-click decision can keep its old card until a later stream event.
  flow = () => [{ key: 'decision', heading: '确认', fields: [], controls: [{ key: 'proceed', title: '继续聊天' }] }];
  await open();
  await sheet.getByText('继续聊天').click();
  await sheet.getByRole('button', { name: '继续聊天', disabled: false }).waitFor();
  update(0);
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(clicks, ['radio', 'next', 'finish', 'radio', 'proceed']);

  update(1);
  const prompt = { ...first, text: '请选择颜色', fields: [
    { key: 'reply', title: '或自行撰写回复', multiline: true, limit: 6000 }
  ], controls: [first.controls[0], { key: 'ignore', title: '忽略' }, { key: 'dictate', title: '听写' },
    { key: 'send', title: '发送', disabled: true }] };
  const ready = { ...prompt, key: 'selected', controls: [
    { ...first.controls[0], checked: true }, { key: 'submit', title: '发送' }
  ] };
  // A submitted answer can appear in the stream before the native card goes away.
  clicks.length = 0;
  flow = control => {
    if (control === 'radio') {
      update(1, [{ id: 'new', kind: 'userMessage', text: '选蓝色',
        questionReplies: [{ question: prompt.text, answer: '选蓝色' }] }]);
    }
    return [clicks.length ? ready : prompt];
  };
  await open();
  await sheet.getByText('选蓝色').click();
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(clicks, ['radio']);

  // The same historical reply must not count again. Handle a stale automatic Send.
  clicks.length = 0;
  flow = control => {
    if (control === 'submit') return Error('请求或菜单已经变化，请刷新后继续。');
    if (clicks.length === 2) return [];
    return [clicks.length ? ready : prompt];
  };
  await open();
  await sheet.getByText('选蓝色').click();
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(clicks, ['radio', 'submit']);

  // Free text enables Send locally. Use the replacement control after fill,
  // preserving the draft if the actual submission fails.
  clicks.length = 0;
  const actions = [];
  const written = { ...ready, key: 'written', controls: [first.controls[0], ready.controls[1]] };
  flow = (control, input) => {
    if (control) actions.push(input);
    if (clicks.length === 4) return [];
    if (control === 'submit') return Error('提交失败，请重试。');
    return [clicks.length ? written : prompt];
  };
  await open();
  const reply = sheet.getByLabel('或自行撰写回复');
  await reply.waitFor();
  assert.equal(await sheet.getByRole('button', { name: /填入|忽略|听写/ }).count(), 0);
  assert.equal(await send.isDisabled(), true);
  await reply.fill('我选橙色');
  await send.click();
  await sheet.getByText('提交失败，请重试。').waitFor();
  assert.equal(await reply.inputValue(), '我选橙色');
  assert.deepEqual(actions, [
    { operation: 'fill', panel: 'one', control: 'reply', value: '我选橙色' },
    { operation: 'click', panel: 'written', control: 'submit', value: '我选橙色' }
  ]);
  await reply.fill('改选紫色');
  await send.click();
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(clicks, ['reply', 'submit', 'reply', 'submit']);
  assert.equal(actions.at(-1).value, '改选紫色');

  // A different question that appeared during fill must not receive the old answer.
  clicks.length = 0;
  flow = () => [clicks.length ? { ...written, text: '请选择尺码' } : prompt];
  await open();
  await reply.fill('绿色');
  await send.click();
  await sheet.getByText('请选择尺码').waitFor();
  assert.equal(await reply.inputValue(), '');
  assert.deepEqual(clicks, ['reply']);
});

test('聚合会话标注上次调用和下次优先，保存排序保留草稿，额度和标记跟随换号', { skip: !chrome }, async t => {
  const machine = { id: 'fixture', agents: [
    { id: 'kimi-pool', client: 'kimi', label: 'Kimi Code · 聚合', capabilities: { quota: true } }
  ] };
  const quota = { available: 2, pool: [
    { id: 'kimi', label: '默认', available: true, percent: 80 },
    { id: 'kimi-2', label: '工作', available: true, percent: 24, windows: [
      { id: '5h', label: '5小时额度', percent: 24 }, { id: 'monthly', label: '月额度', percent: 71 }
    ] }
  ] };
  let publish, submitted, revision = 'r1', canEdit = true;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname.endsWith('/threads')) return data({ threads: [{ id: 'test', title: '测试' }], workspaces: [], machine });
    if (pathname.endsWith('/rate-limits')) return data(quota);
    if (pathname === '/api/quotas') return data({ quotas: { 'kimi-pool': quota } });
    if (pathname === '/api/agents/kimi-pool/pool') return data({ members: quota.pool, revision, canEdit, reorderExisting: canEdit });
    if (pathname === '/api/configuration/kimi-pool') {
      let body = '';
      for await (const chunk of req) body += chunk;
      submitted = JSON.parse(body);
      if (submitted.revision !== revision) {
        return res.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: '账号池已变更，请刷新状态后重试。' }));
      }
      revision = 'r2';
      quota.pool = submitted.memberIds.map(id => quota.pool.find(row => row.id === id));
      return data({ pools: { kimi: { revision, members: quota.pool, memberIds: submitted.memberIds, reorderExisting: true } } });
    }
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      publish = (id, active = false, nextId) => res.write('event: state\ndata: ' + JSON.stringify({
        threadId: 'test', connection: 'live', items: [], turns: [], approvals: [], questions: [], active, pool: { id, nextId }
      }) + '\n\n');
      return revision === 'r2' ? publish('kimi', false, 'kimi-2') : publish('kimi-2');
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 710 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture', '["kimi-pool"]'));
  await page.goto(`http://127.0.0.1:${server.address().port}/?agent=kimi-pool&thread=test`);
  await page.locator('#quota .usage-circle').filter({ hasText: '24%' }).waitFor();
  assert.deepEqual(await page.locator('#quota .usage-circle').allTextContents(), ['24%', '71%']);
  await page.click('#quota');
  await page.locator('#sheet .quota-detail-group[data-active=true]').filter({ hasText: '工作' }).waitFor();
  assert.equal(await page.locator('#sheet .quota-detail-group').count(), 2);
  assert.match(await page.textContent('#sheet'), /2\/2 可用/);
  await page.click('#sheet-close');
  const badge = page.locator('#pool-trigger');
  assert.equal(await badge.innerText(), '切换账号');
  const shape = button => button.evaluate(el => {
    const css = getComputedStyle(el);
    return [el.offsetHeight, css.borderRadius, css.padding, css.backgroundColor, css.fontSize, css.gap];
  });
  assert.deepEqual(await shape(badge), await shape(page.locator('#mcp-trigger')));
  const rows = page.locator('.pool-row');
  const save = page.getByRole('button', { name: '保存顺序' });
  await page.fill('#input', '保留我的草稿');
  await badge.click();
  await page.getByRole('button', { name: '上移工作' }).click();
  assert.equal(await rows.first().getAttribute('data-pool-id'), 'kimi-2');
  assert.equal(await rows.first().locator('.pool-switch').isDisabled(), true);
  assert.equal(await rows.first().getAttribute('data-active'), 'true');
  assert.equal(await page.locator('#sheet').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  await rows.first().locator('.pool-grip').dragTo(rows.last());
  assert.equal(await rows.first().getAttribute('data-pool-id'), 'kimi');
  assert.equal(await save.isDisabled(), true);
  await page.getByRole('button', { name: '下移默认' }).click();
  publish('kimi', true);
  await rows.getByText('调用中').waitFor();
  assert.equal(await save.isDisabled(), true);
  publish('kimi');
  await save.click();
  await page.getByText(/当前会话下一条消息会按新顺序/).waitFor();
  assert.deepEqual(submitted, { enabled: true, revision: 'r1', memberIds: ['kimi-2', 'kimi'] });
  assert.equal(await page.inputValue('#input'), '保留我的草稿');
  await rows.last().getByText('上次调用').waitFor();
  await rows.first().getByText('下次优先').waitFor();
  assert.match(await badge.getAttribute('title'), /默认/);
  publish('kimi-2', true);
  await rows.first().getByText('调用中').waitFor();
  assert.match(await badge.getAttribute('title'), /工作/);
  assert.equal(await rows.getByText('下次优先').count(), 0);
  publish('kimi');
  await page.locator('#quota .usage-circle').filter({ hasText: '80%' }).waitFor();
  assert.match(await page.getAttribute('#quota', 'title'), /默认/);
  revision = 'r3';
  // The first tap right after a fast touch drag must reach the save handler.
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, box) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: box ? [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] : []
  });
  const grips = rows.locator('.pool-grip');
  await touch('touchStart', await grips.last().boundingBox());
  await touch('touchMove', await grips.first().boundingBox());
  await touch('touchEnd');
  assert.equal(await rows.first().getAttribute('data-pool-id'), 'kimi');
  await save.tap();
  await page.locator('#sheet').getByRole('button', { name: '重新载入' }).click();
  await rows.first().getByText('工作', { exact: true }).waitFor();
  assert.equal(await save.isDisabled(), true);
  await page.click('#sheet-close');
  await badge.tap();
  await page.getByRole('button', { name: '切换到默认' }).tap();
  await page.locator('#sheet').waitFor({ state: 'hidden' });
  assert.deepEqual(submitted, { enabled: true, revision: 'r3', memberIds: ['kimi', 'kimi-2'] });
  assert.equal(await page.inputValue('#input'), '保留我的草稿');
  canEdit = false;
  await badge.click();
  await page.getByText(/当前连接只能查看/).waitFor();
  await page.getByText(/已有会话优先沿用绑定账号/).waitFor();
  assert.equal(await save.isVisible(), false);
  assert.equal(await page.locator('.pool-move').count(), 0);
  assert.equal(await page.locator('.pool-switch').count(), 0);
});

test('手机聚合会话无额度圆环也可直接切换账号，保留草稿和其余顺序，阻止忙碌及过期操作', { skip: !chrome }, async t => {
  const agent = 'codex-pool';
  const machine = { id: 'fixture', agents: [{ id: agent, client: 'codex', label: 'Codex · 聚合' }] };
  const members = [
    { id: 'a', label: '默认账号', available: true, percent: 52 },
    { id: 'b', label: '备用账号', available: false },
    { id: 'c', label: '工作账号', available: true, percent: 87 }
  ];
  const writes = [];
  let revision = 'v1', publish;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = (value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname.endsWith('/threads')) return data({ machine, threads: [{ id: 'test', title: '聚合会话' }], workspaces: [] });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      publish = (active, member = members[0]) => res.write('event: state\ndata: ' + JSON.stringify({
        threadId: 'test', connection: 'live', managed: true, canSend: true, active,
        items: [], turns: [], approvals: [], questions: [], pool: { id: member.id, label: member.label }
      }) + '\n\n');
      return publish(false);
    }
    if (pathname === '/api/agents/codex-pool/pool') return data({ members, revision, canEdit: true, reorderExisting: true });
    if (pathname === '/api/tts/claim') return data({});
    if (req.method === 'POST' && pathname.startsWith('/api/')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const input = JSON.parse(body || '{}');
      writes.push({ pathname, input });
      if (pathname === '/api/configuration/codex-pool') {
        if (input.revision !== revision) return data({ error: '账号池已变更，请刷新状态后重试。' }, 409);
        members.splice(0, members.length, ...input.memberIds.map(id => members.find(m => m.id === id)));
        return data({ pools: { codex: { revision: 'v3', members, reorderExisting: true } } });
      }
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture', '["codex-pool"]'));
  await page.goto('http://127.0.0.1:' + server.address().port + '/?agent=codex-pool&thread=test');
  const trigger = page.locator('#pool-trigger');
  const sheet = page.locator('#sheet');
  const target = sheet.getByRole('button', { name: '切换到工作账号' });
  await page.getByRole('button', { name: /默认账号 · 切换账号/ }).waitFor();
  assert.equal(await page.locator('#quota').isVisible(), false);
  publish(false, { id: 'a', label: '很长的账号名称'.repeat(10) });
  await page.locator('#pool-trigger[title*="很长的账号"]').waitFor();
  assert.equal(await trigger.innerText(), '切换账号');
  assert.equal(await trigger.locator('svg path').count(), 1);
  await page.locator('#send').waitFor();
  const button = await trigger.boundingBox();
  const tools = await page.locator('#quick-tools').boundingBox();
  assert.ok(button.width > button.height && button.x >= 0 && button.x + button.width <= tools.x && tools.width >= 100);
  assert.ok(Math.abs(button.y + button.height / 2 - tools.y - tools.height / 2) <= 1);
  if (process.env.MORAI_BIND_SCREEN) await page.screenshot({ path: join(process.env.MORAI_BIND_SCREEN, 'pool-icon.png') });
  await page.locator('#quick-tools').evaluate(bar => { bar.scrollLeft = bar.scrollWidth; });
  assert.deepEqual(await trigger.boundingBox(), button);
  publish(false);
  await page.fill('#input', '留在原会话的草稿');
  await trigger.tap();
  await sheet.getByText(/此聚合的所有会话/).waitFor();
  assert.equal(await sheet.getByText('不可用', { exact: true }).isDisabled(), true);
  publish(true);
  await sheet.getByText('调用中', { exact: true }).waitFor();
  assert.equal(await target.isDisabled(), true);
  publish(false);
  revision = 'v2';
  await target.tap();
  await sheet.getByRole('button', { name: '重新载入' }).tap();
  await target.waitFor();
  assert.equal(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  assert.equal(await sheet.locator('.pool-row').first().getAttribute('data-pool-id'), 'a');
  await page.tap('#sheet-close');
  await page.tap('#settings-trigger');
  await page.getByText('切换聚合账号', { exact: true }).tap();
  await target.tap();
  await sheet.waitFor({ state: 'hidden' });
  await page.locator('#pool-trigger[title*="工作账号"]').waitFor();
  assert.equal(await page.inputValue('#input'), '留在原会话的草稿');
  assert.equal(new URL(page.url()).searchParams.get('thread'), 'test');
  assert.deepEqual(writes, ['v1', 'v2'].map(revision => ({
    pathname: '/api/configuration/codex-pool', input: { enabled: true, revision, memberIds: ['c', 'a', 'b'] }
  })));
});

test('手机按会话选择和恢复账号，不改全局顺序，离开后的命令可单独回看', { skip: !chrome }, async t => {
  const agent = 'kimi-pool', machine = { id: 'fixture', capabilities: { taskReview: { scopedPool: true } },
    agents: [{ id: agent, client: 'kimi', label: 'Kimi 聚合' }] };
  const members = ['甲', '乙'].map(id => ({ id, label: id, available: true }));
  const scope = { revision: '', memberId: '', events: [] };
  const writes = [], paths = [];
  const items = [{ id: 'q', kind: 'userMessage', text: '帮我检查', turnId: 'one' }];
  let publish;
  const server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname.endsWith('/threads')) return data({ machine, threads: [{ id: 'test', title: '示例' }], workspaces: [] });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      publish = () => res.write('event: state\ndata: ' + JSON.stringify({ threadId: 'test', connection: 'live', items,
        turns: [{ id: 'one', status: 'completed', saved: true }], approvals: [], questions: [], canSend: true, pool: members[0] }) + '\n\n');
      return publish();
    }
    if (pathname.endsWith('/pool')) {
      paths.push(searchParams.get('thread'));
      return data({ members, busy: true, canEdit: true, reorderExisting: true, revision: 'v1', scope });
    }
    if (req.method === 'POST' && pathname.startsWith('/api/configuration/kimi-pool')) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const input = JSON.parse(raw);
      writes.push({ pathname, input });
      Object.assign(scope, { memberId: input.memberId, revision: 'v2' });
      return data({ ok: true, scope });
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 760 }, hasTouch: true, isMobile: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture', '["kimi-pool"]'));
  await page.goto('http://127.0.0.1:' + server.address().port + '/?agent=kimi-pool&thread=test');
  await page.getByText('帮我检查', { exact: true }).waitFor();
  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 760 });
    for (const [id, height] of [['pool-trigger', 28], ['settings-trigger', 34], ['activity-trigger', 34], ['send', 37]]) {
      const box = await page.locator('#' + id).boundingBox();
      assert.ok(Math.abs(box.height - height * .8) < 1 && box.width >= box.height - 1 &&
        box.x >= 0 && box.x + box.width <= width, id + JSON.stringify(box));
    }
  }
  const sheet = page.locator('#sheet');
  await page.click('#pool-trigger');
  await sheet.getByRole('button', { name: '仅本会话' }).waitFor();
  await sheet.getByRole('button', { name: '切换到乙' }).click();
  await sheet.waitFor({ state: 'hidden' });
  await page.click('#pool-trigger');
  await sheet.getByRole('button', { name: '恢复自动选择' }).click();
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(paths, ['test', 'test']);
  assert.deepEqual(writes, ['乙', ''].map((memberId, i) => ({ pathname: '/api/configuration/kimi-pool/thread',
    input: { threadId: 'test', action: 'select', memberId, revision: 'v1', threadRevision: i ? 'v2' : '' } })));
  const visibility = hidden => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { value, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  assert.equal(await page.isVisible('#review-trigger'), false);
  await visibility(true);
  items.push({ id: 'run', kind: 'commandExecution', turnId: 'one', text: 'npm test', status: 'completed', exitCode: 0 });
  publish();
  await visibility(false);
  await page.click('#review-trigger');
  await sheet.getByText(/查看测试输出/).waitFor();
  await sheet.getByText('已查看进展').click();
  assert.equal(await page.isVisible('#review-trigger'), false);
  assert.deepEqual(errors, []);
});

test('Codex 聚合的 App Server 会话可保存模型、速度及权限范围为独立默认值', { skip: !chrome }, async t => {
  const agent = 'codex-pool';
  const machine = { id: 'fixture', agents: [{ id: agent, client: 'codex', label: 'Codex · 聚合' }] };
  const current = { model: 'test', effort: 'low', serviceTier: 'default', approvalPolicy: 'on-request', permissionProfile: ':read-only' };
  const clients = { codex: { model: 'ordinary' }, [agent]: {} };
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname.endsWith('/threads')) return data({ machine, threads: [{ id: 'test', title: '聚合测试' }], workspaces: [] });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: state\ndata: ' + JSON.stringify({ threadId: 'test', connection: 'live', managed: true,
        items: [], turns: [], approvals: [], questions: [], canSend: true }) + '\n\n');
      return;
    }
    let body;
    if (req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      body = JSON.parse(raw || '{}');
    }
    if (pathname === '/api/client-defaults') {
      if (body) for (const key of Object.keys(body)) Object.assign(clients[key], body[key]);
      return data(body ? { clientDefaults: { clients } } : { clients });
    }
    if (pathname.endsWith('/settings')) {
      if (body) Object.assign(current, body);
      return data({ current, approvalPolicies: ['on-request', 'untrusted'], permissionProfiles: [':read-only', ':workspace'],
        models: [{ id: 'test', name: 'Test', efforts: ['low', 'high'], speeds: [{ id: 'default', name: '标准' }, { id: 'priority', name: '快速' }] }] });
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 760 } });
  page.setDefaultTimeout(6500);
  await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture', '["codex-pool"]'));
  await page.goto('http://127.0.0.1:' + server.address().port + '/?agent=codex-pool&thread=test');
  const save = async () => {
    await page.getByLabel(/同时设为 Codex · 聚合/).check();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.locator('#sheet').waitFor({ state: 'hidden' });
  };
  await page.locator('#input:enabled').waitFor();
  await page.click('#model-trigger');
  await page.getByLabel('推理强度', { exact: true }).selectOption('high');
  await page.getByLabel('速度', { exact: true }).selectOption('priority');
  await save();
  await page.click('#approval-trigger');
  await page.getByLabel('审批策略', { exact: true }).selectOption('untrusted');
  await page.getByLabel('权限范围', { exact: true }).selectOption(':workspace');
  await save();
  assert.equal(current.serviceTier, 'priority');
  assert.equal(current.permissions, ':workspace');
  assert.deepEqual(clients[agent], { model: 'test', effort: 'high', serviceTier: 'priority',
    approvalPolicy: 'untrusted', permissions: ':workspace' });
  assert.deepEqual(clients.codex, { model: 'ordinary' });
});

test('Kimi 聚合的 YOLO 设置与工具审批卡片说明仍需确认的情况', { skip: !chrome }, async t => {
  const machine = { id: 'fixture', agents: [
    { id: 'kimi-pool', client: 'kimi', label: 'Kimi Code · 聚合', capabilities: {} }
  ] };
  let publish;
  const writes = [];
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname.endsWith('/threads')) return data({ threads: [{ id: 'test', title: '测试' }], workspaces: [], machine });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      publish = currentPermission => res.write('event: state\ndata: ' + JSON.stringify({
        threadId: 'test', connection: 'live', currentPermission, items: [], turns: [], questions: [],
        approvals: [{ id: 'one', kind: 'permissions', reason: 'Bash', choices: ['accept', 'decline'] }]
      }) + '\n\n');
      return publish('yolo');
    }
    if (req.method === 'POST' && /\/(approval|settings)$/.test(pathname)) writes.push(pathname);
    if (pathname.endsWith('/settings')) return data({ desktopPermissions: { current: 'auto', modes: ['auto', 'yolo'] } });
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 710 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture', '["kimi-pool"]'));
  await page.goto(`http://127.0.0.1:${server.address().port}/?agent=kimi-pool&thread=test`);
  const note = page.locator('#approval').getByText(/YOLO.*未能自动处理/);
  await note.waitFor();
  await page.locator('#approval').getByRole('button', { name: '本轮允许' }).waitFor();
  publish('auto');
  await note.waitFor({ state: 'hidden' });
  await page.locator('#approval-trigger').click();
  const yolo = page.locator('.perm-choice-item[data-mode-id="yolo"]');
  assert.match(await yolo.textContent(), /高风险命令.*敏感文件/);
  let confirmation;
  page.once('dialog', dialog => { confirmation = dialog.message(); void dialog.dismiss(); });
  await yolo.click();
  assert.match(confirmation, /自动同意.*删除文件.*问题仍由你回答/);
  assert.deepEqual(writes, []);
});

test('Kimi quota offers login and refresh instead of hiding when authorization expires', { skip: !chrome }, async t => {
  const machine = { id: 'fixture', name: 'Fixture', agents: [
    { id: 'kimi', client: 'kimi', label: 'Kimi Code', capabilities: { quota: true } }
  ] };
  let quota = { percent: null, reason: 'login_required' };
  const account = { ...machine.agents[0], isDefault: true, auth: { loggedIn: false } };
  let forcedReads = 0;
  const server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/agents/kimi/threads') return data({ threads: [], workspaces: [], machine });
    if (pathname === '/api/agents/kimi/rate-limits') {
      if (account.auth.loggedIn && searchParams.get('refresh') === '1') {
        const percent = ++forcedReads === 1 ? 75 : 62;
        quota = { percent, windows: [{ label: '月额度', shortLabel: '月', percent }] };
      }
      return data(quota);
    }
    if (pathname === '/api/configuration') return data({
      machine: machine.name, config: { origins: [], ipv6Mode: 'off' }, listenHosts: [], endpoints: [], accounts: [account]
    });
    if (pathname === '/api/configuration/accounts/login') return data({ login: { accountId: 'kimi', status: 'pending' } });
    if (pathname === '/api/configuration/accounts/login/status') {
      account.auth.loggedIn = true;
      return data({ login: { accountId: 'kimi', status: 'succeeded' }, accounts: [account] });
    }
    if (pathname === '/api/quotas') return data({ quotas: { kimi: quota } });
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 710 } });
  page.setDefaultTimeout(6000);
  await page.addInitScript(ids => localStorage.setItem('morai:client-list:v1:browser:fixture', JSON.stringify(ids)), machine.agents.map(entry => entry.id));
  await page.goto(`http://127.0.0.1:${server.address().port}/?agent=kimi`);
  await page.locator('#quota').filter({ hasText: '需登录' }).waitFor();
  await page.locator('#settings-trigger').click();
  await page.locator('#settings-client-list').getByText('需登录').waitFor();
  await page.locator('#settings-trigger').click();
  await page.locator('#quota').click();
  await page.getByRole('button', { name: '前往账号管理' }).click();
  await page.locator('#config-accounts-list').getByText('需登录').waitFor();
  await page.locator('#config-accounts-list').getByRole('button', { name: '设备码登录' }).click();
  await page.locator('#config-accounts-list [data-ready="true"]').waitFor();
  await page.locator('#config-back').click();
  await page.locator('#quota .usage-circle').filter({ hasText: '75%' }).waitFor();
  await page.locator('#quota').click();
  await page.getByRole('button', { name: '刷新额度' }).click();
  await page.locator('#sheet .quota-detail-pct').filter({ hasText: '62%' }).waitFor();
  await page.locator('#sheet-close').click();
  await page.locator('#quota .usage-circle').filter({ hasText: '62%' }).waitFor();
  await page.locator('#settings-trigger').click();
  await page.locator('#settings-client-list .usage-circle').filter({ hasText: '62%' }).waitFor();
});

test('Kimi shows retry progress until output resumes, then stops on quota exhaustion with one error', { skip: !chrome }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-kimi-quota-'));
  const id = 'quota-session';
  const dir = join(home, 'sessions', 'test', id);
  const wire = join(dir, 'wire.jsonl');
  const append = (...rows) => appendFile(wire, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(dir, { recursive: true });
  await append({ type: 'turn.prompt', turnId: 1, promptId: 'first', input: [{ type: 'text', text: '检查进度' }] });
  const prompts = { active: { prompt_id: 'first', status: 'running' }, queued: [] };
  let reportRetry;
  const kapServer = { watchRetries(_id, report) { reportRetry = report; } };
  const provider = createKimiProvider({ home, acpClient: { close: async () => {} }, kapClient: {
    available: () => true, close: async () => {},
    findSession: async () => ({ session: { id, activity: 'turn' }, prompts, server: kapServer })
  } });
  t.after(() => provider.close());
  const machine = { id: 'fixture', agents: [{ id: 'kimi', client: 'kimi', label: 'Kimi Code', capabilities: { sendMessages: true } }] };
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/agents/kimi/threads') return data({ ...await provider.listThreads(), machine });
    if (pathname.endsWith('/stream')) return provider.stream(id, res);
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.addInitScript(ids => localStorage.setItem('morai:client-list:v1:browser:fixture', JSON.stringify(ids)), machine.agents.map(entry => entry.id));
  await page.goto(`http://127.0.0.1:${server.address().port}/?agent=kimi&thread=${id}`);
  await page.locator('#activity').waitFor();
  const loop = (type, fields) => ({ type: 'context.append_loop_event', event: { type, step: 1, ...fields } });
  reportRetry({ turnId: 'turn-1', step: 1, failedAttempt: 1, maxAttempts: 4, timeout: true });
  await append(loop('step.begin'), loop('step.end', { finishReason: 'error' }), loop('step.begin'));
  const label = page.locator('#activity-label');
  await label.filter({ hasText: '模型请求超时，正在进行第 2/4 次尝试' }).waitFor();
  assert.equal(await page.locator('#messages').getByText(/模型请求超时/).count(), 0);
  await append(loop('content.part', { part: { type: 'text', text: '已恢复' } }));
  await label.filter({ hasText: '正在运行' }).waitFor();
  await append(
    { type: 'turn.ended', turnId: 1, reason: 'failed', error: {
      name: 'APIProviderQuotaExhaustedError', message: 'You have reached your 5-hour usage limit.', details: { statusCode: 429 }
    } },
    { type: 'prompt.completed', promptId: 'first', reason: 'failed' }
  );
  const errors = page.locator('.turn-event[data-status="failed"]');
  await errors.filter({ hasText: '5 小时额度已用完' }).waitFor();
  await page.locator('#activity').waitFor({ state: 'hidden' });
  await page.locator('#input').fill('继续');
  assert.equal(await page.locator('#send').isEnabled(), true);
  prompts.queued.push({ prompt_id: 'first', status: 'failed' });
  prompts.active = { prompt_id: 'second', status: 'running' };
  await append({ type: 'turn.prompt', turnId: 2, promptId: 'second', input: [{ type: 'text', text: '继续' }] });
  await page.locator('#activity').waitFor();
  await page.locator('.reply-turn').nth(1).getByText('继续', { exact: true }).waitFor();
  assert.equal(await errors.count(), 1);
});

test('手机搜索弹窗在缩放、横屏和键盘弹出时避开系统栏和挖孔', { skip: !chrome }, async t => {
  const { page } = await openSidebarFixture(t, {
    hasTouch: true,
    setup: page => page.setViewportSize({ width: 375, height: 640 })
  });
  await page.locator('#thread-trigger').click();
  await page.getByRole('button', { name: '全局搜索', exact: true }).click();
  const matches = Array.from({ length: 10 }, (_, i) => ({
    id: String(i), title: '会话 ' + i, count: 1, hits: [{ category: 'answer', snippet: '搜索结果 ' + i }]
  }));
  await page.route('**/api/search?*', route => route.fulfill({ json: { matches } }));
  await page.getByRole('searchbox', { name: '搜索消息' }).fill('搜索');
  const last = page.locator('.search-preview').last();
  await last.waitFor();
  const cdp = await page.context().newCDPSession(page);
  for (const [width, height, scale, native, browser] of [
    [375, 640, .8, { top: 48, bottom: 24 }, { top: 48, bottom: 24 }],
    [375, 340, .8, { top: 48 }, {}],
    [640, 375, .8, { right: 42 }, { top: 26, bottom: 20, left: 36 }],
    [375, 490, 1.2, {}, { top: 48, bottom: 48 }]
  ]) {
    await page.setViewportSize({ width, height });
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: browser });
    const gaps = await page.locator('#sheet').evaluate((sheet, { scale, native }) => {
      document.documentElement.style.setProperty('--page-scale', scale);
      for (const side of ['top', 'bottom', 'left', 'right']) {
        document.documentElement.style.setProperty('--safe-area-inset-' + side, (native[side] || 0) + 'px');
      }
      const rect = sheet.getBoundingClientRect();
      return { top: rect.top, bottom: innerHeight - rect.bottom, left: rect.left, right: innerWidth - rect.right };
    }, { scale, native });
    for (const [side, gap] of Object.entries(gaps)) {
      const safe = Math.max(native[side] || 0, browser[side] || 0);
      assert.ok(gap >= safe + 6 && gap <= safe + 16, side + ': ' + JSON.stringify(gaps));
    }
    await last.tap({ trial: true });
    await page.locator('#sheet-close').tap({ trial: true });
  }
});

test('手机搜索速览按角色过滤，返回保留结果，跨会话定位相同的关键词和折叠的工具调用', { skip: !chrome }, async t => {
  const threads = [{ id: 'a', title: '项目甲' }, { id: 'b', title: '项目乙' }];
  const item = (kind, id, text, phase) => ({ kind, id, turnId: 'turn', text, phase });
  const rows = {
    a: [item('userMessage', 'prompt', '我想找青梅'), item('reasoning', 'think', '思考青梅'),
      item('agentMessage', 'note', '先看青梅', 'commentary'),
      { ...item('commandExecution', 'tool', 'echo 青梅'), label: '运行命令', status: 'completed' },
      item('agentMessage', 'answer', '摘下青梅，洗净青梅，晾干。', 'final_answer')],
    b: [item('agentMessage', 'b1', '已放入青梅。', 'final_answer'),
      item('agentMessage', 'b2', '另一条含青梅的消息。', 'final_answer')]
  };
  const { page, errors } = await openSidebarFixture(t, { threads, hasTouch: true,
    setup: async page => {
      await page.setViewportSize({ width: 375, height: 730 });
      await page.route('**/api/search?*', route => {
        const params = new URL(route.request().url()).searchParams;
        const word = params.get('q');
        const types = params.get('types').split(',');
        const matches = threads.flatMap(thread => {
          const items = rows[thread.id];
          const hits = [];
          for (const r of items) {
            const category = r.kind === 'reasoning' ? 'reasoning' : r.kind === 'userMessage' ? 'user' :
              r.kind === 'commandExecution' ? 'tool' : r.phase === 'commentary' ? 'progress' : 'answer';
            if (!types.includes(category)) continue;
            for (let occurrence = 0; occurrence < r.text.split(word).length - 1; occurrence++) {
              hits.push({ itemId: r.id, category, turnId: 'turn', matchText: word, occurrence,
                snippet: thread.id === 'b' ? '…不同的旧格式' + word + '…' : r.text });
            }
          }
          return hits.length ? [{ ...thread, hits: hits.slice(0, 3), count: hits.length }] : [];
        });
        return route.fulfill({ json: { matches } });
      });
    },
    onStream(id, publish) {
      publish({ threadId: id, connection: 'live', active: false, canSend: true, approvals: [], questions: [],
        turns: [{ id: 'turn', status: 'completed', saved: true }], items: rows[id], historyCursor: null });
    }
  });
  const button = name => page.getByRole('button', { name, exact: true });
  await page.locator('#thread-trigger').click();
  await button('全局搜索').click();
  await page.getByRole('searchbox', { name: '搜索消息' }).fill('青梅');
  const stats = text => page.locator('.search-stats').filter({ hasText: text }).waitFor();
  await stats('2 个会话 · 5 处命中');
  assert.equal(await page.locator('.search-preview').count(), 5);
  assert.equal(await page.locator('.search-preview').filter({ hasText: '先看' }).count(), 0);
  assert.ok(await page.locator('.search-page').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.locator('.search-preview').first().click();
  await page.locator('.history-search-count').filter({ hasText: '1/3' }).waitFor();
  await button('下一个').click();
  await page.locator('.agentMessage mark.search-keyword-current').waitFor();
  await button('下个会话').click();
  await page.locator('.search-result-target').filter({ hasText: '已放入' }).waitFor();
  assert.equal(await button('下个会话').isDisabled(), true);
  await button('上个会话').click();
  await page.locator('.userMessage mark.search-keyword-current').waitFor();
  await button('返回结果').click();
  await stats('2 个会话 · 5 处命中');
  await button('会话内搜索').click();
  await stats('3 处命中');
  await button('全选').click();
  await stats('6 处命中');
  await page.locator('.search-preview').filter({ hasText: 'echo 青梅' }).click();
  await page.locator('details.tool-stack[open] details.execution-card[open] mark.search-keyword-current').waitFor();
  await button('返回结果').click();
  await button('仅正文').click();
  await button('我发送的').click();
  await stats('2 处命中');
  await page.locator('.search-preview').nth(1).click();
  await page.locator('.history-search-count').filter({ hasText: '2/2' }).waitFor();
  assert.equal(await page.locator('#messages .search-keyword-current').count(), 1);
  await button('返回结果').click();
  await page.getByRole('searchbox', { name: '搜索消息' }).fill('完全不存在的内容');
  await stats('0 处命中');
  assert.deepEqual(errors, []);
});

for (const kind of ['多题回答', '带格式长文', '长文截断']) test('同轮' + kind + '先出现在桌面，正式记录到达后底部不再残留对话', { skip: !chrome }, async t => {
  const ready = Promise.withResolvers();
  const { page, errors } = await openSidebarFixture(t, { threads: [{ id: 'current', title: '同轮追加' }],
    onStream(id, publish) { ready.resolve(publish); publish({ threadId: id, connection: 'live', active: true,
      turns: [], items: [], approvals: [], questions: [] }); }
  });
  const push = await ready.promise;
  const turn = { id: 'real-turn', saved: true, status: 'inProgress' };
  const desktop = { id: 'desktop:local-id', desktopTurnId: 'history-content:tail:1:local:temporary', status: 'inProgress' };
  const first = { id: 'first', turnId: turn.id, kind: 'userMessage', text: '初始任务' };
  const replies = [{ question: '要处理哪些窗口？', answer: '包括固定窗口' }, { question: '部署位置？', answer: '所有电脑' }];
  const long = ('段落' + '长文本'.repeat(90) + '\n').repeat(130);
  const paragraphs = long.slice(0, 1700);
  const markdown = '1. 请检查[记录](https://example.org)\n- ' + paragraphs + '\n~~~js\nconst value = 1;\n~~~';
  const rendered = '请检查记录\n\n' + paragraphs + '\n\nconst value = 1;';
  const formal = { id: 'client-id', historyId: 'history-id', turnId: turn.id, kind: 'userMessage',
    ...(kind === '多题回答' ? { text: replies.map(r => r.question + '：' + r.answer).join('\n'), questionReplies: replies }
      : { text: kind === '带格式长文' ? markdown : long.slice(0, 32_000) }) };
  const echo = { id: 'local-id', turnId: desktop.id, desktopTurnId: desktop.desktopTurnId, kind: 'userMessage',
    text: kind === '多题回答' ? replies.flatMap(r => [r.question, r.answer]).join('\n\n') :
      kind === '带格式长文' ? rendered : long.replaceAll('\n', '\n\n\n').slice(0, 32_000) };
  const publish = (turns, items) => push({ threadId: 'current', connection: 'live', active: true, cdp: true,
    historyCursor: null, turns, items, approvals: [], questions: [] });
  const users = page.locator('#messages .userMessage');
  const partial = '我已收到你刚才补充的要求，正在检查';
  const reply = { id: 'answer', turnId: turn.id, kind: 'agentMessage', phase: 'commentary', text: partial + '第二个窗口' };
  const echoedReply = { ...reply, id: 'desktop-reply', turnId: desktop.id, text: partial };
  publish([turn, desktop], [first, echo, echoedReply]);
  await users.nth(1).waitFor();
  publish([turn], [first, formal, reply]);
  await page.locator('#messages .agentMessage').filter({ hasText: reply.text }).waitFor();
  assert.equal(await users.count(), 2);
  assert.equal(await page.locator('#messages .agentMessage').count(), 1);
  publish([turn, desktop], [first, formal, { ...reply, text: '继续执行中' }, echo]);
  await page.locator('#messages .agentMessage').filter({ hasText: '继续执行中' }).waitFor();
  assert.equal(await users.count(), 2);
  assert.deepEqual(errors, []);
});

test('桌面临时内容短暂消失时保留，原轮次已完成后底部不再残留折叠预览', { skip: !chrome }, async t => {
  const ready = Promise.withResolvers();
  const { page, errors } = await openSidebarFixture(t, { threads: [{ id: 'current', title: '长消息' }],
    onStream(id, publish) { ready.resolve(publish); publish({ threadId: id, connection: 'live', active: true,
      turns: [], items: [], approvals: [], questions: [] }); }
  });
  const push = await ready.promise;
  const turn = { id: 'saved', saved: true, status: 'inProgress' };
  const desktop = { id: 'desktop:preview', status: 'inProgress' };
  const first = { kind: 'userMessage', id: 'first', text: '开始', turnId: turn.id };
  const echo = { kind: 'userMessage', id: 'preview', text: '以下内容已折叠…', turnId: desktop.id };
  const reply = { kind: 'agentMessage', phase: 'commentary', text: '处理中', id: 'reply', turnId: turn.id };
  const common = { threadId: 'current', connection: 'live', active: true, cdp: true, historyCursor: null, approvals: [], questions: [] };
  const users = page.locator('#messages .userMessage');
  push({ ...common, turns: [turn, desktop], items: [first, echo] });
  await users.nth(1).waitFor();
  push({ ...common, turns: [turn], items: [first, reply] });
  await page.locator('#messages .agentMessage').filter({ hasText: reply.text }).waitFor();
  assert.equal(await users.count(), 2);
  const full = { ...first, id: 'full', text: '完整正文'.repeat(450) };
  push({ ...common, active: false, turns: [{ ...turn, status: 'completed' }],
    items: [first, reply, full, { ...reply, id: 'final', phase: 'final_answer', text: '已完成' }] });
  await page.locator('#messages .agentMessage').filter({ hasText: '已完成' }).waitFor();
  assert.equal(await users.count(), 2);
  assert.match(await users.last().innerText(), /完整正文/);
  assert.deepEqual(errors, []);
});

test('手机回到长对话，正式追问、桌面临时消息和原生消息编号只对应一个气泡', { skip: !chrome }, async t => {
  const ready = Promise.withResolvers();
  const { page, errors } = await openSidebarFixture(t, { threads: [{ id: 'current', title: '追加测试' }],
    onStream(id, publish) { ready.resolve(publish); publish({ threadId: id, connection: 'live', active: true,
      turns: [], items: [], approvals: [], questions: [] }); }
  });
  await page.waitForFunction(() => !document.querySelector('#thread-trigger').disabled);
  const push = await ready.promise;
  const saved = { id: 'turn', saved: true, status: 'inProgress' };
  const prompt = { kind: 'userMessage', id: 'client', historyId: 'native', text: '我在运行中补充的问题', turnId: saved.id };
  const reply = { kind: 'agentMessage', phase: 'commentary', id: 'reply', text: '正在处理追加的问题', turnId: saved.id };
  const confirmed = [prompt, reply];
  const send = (extraId, provisional) => push({ threadId: 'current', connection: 'live', active: true, cdp: true, historyCursor: null,
    turns: [saved, { id: 'desktop:' + extraId, desktopTurnId: saved.id, status: 'inProgress' }],
    items: [...confirmed, { ...prompt, historyId: undefined, id: extraId, provisional, turnId: 'desktop:' + extraId }],
    approvals: [], questions: [] });
  send('temporary', true);
  await page.locator('#messages .agentMessage').waitFor();
  assert.equal(await page.locator('#messages .userMessage').count(), 1);
  reply.text += '，仍在进行';
  send('native', false);
  await page.locator('#messages .agentMessage').filter({ hasText: '仍在进行' }).waitFor();
  assert.equal(await page.locator('#messages .userMessage').count(), 1);
  confirmed.push({ ...prompt, id: 'follow-up', historyId: 'second-native', text: '还有下一条补充' });
  send('previous-dom', true);
  await page.locator('#messages .userMessage').filter({ hasText: '还有下一条补充' }).waitFor();
  assert.equal(await page.locator('#messages .userMessage').count(), 2);
  assert.match(await page.locator('#messages .userMessage').last().innerText(), /还有下一条补充/);
  send('another', false);
  await page.locator('#messages .userMessage').nth(2).waitFor();
  assert.equal(await page.locator('#messages .userMessage').filter({ hasText: prompt.text }).count(), 2);
  assert.deepEqual(errors, []);
});

test('search opens the matching line and navigates repeated hits across messages and older pages', { skip: !chrome }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-search-jump-'));
  const rollout = join(dir, 'rollout.jsonl');
  t.after(async () => { await unlink(rollout); await rmdir(dir); });
  const phrase = 'the calibration marker';
  const targetText = `校准前的记录。\n\n${'这是需要滚过的排查过程。\n\n'.repeat(65)}结果行包含 ${phrase} 和最终校准记录。\n\n同一回复的第二处命中是 ${phrase}。\n\n最后更新了报告。`;
  const preview = targetText.slice(0, targetText.indexOf('结果行包含'));
  const targetHtml = targetText.split('\n\n').map(paragraph =>
    `<p>${paragraph.startsWith('结果行') ? paragraph.replace(phrase, 'the <strong>calibration</strong> marker') : paragraph}</p>`).join('');
  const secondOffset = targetText.indexOf('同一回复的第二处');
  await writeFile(rollout, JSON.stringify({
    timestamp: '2026-12-10T10:00:00Z', type: 'event_msg',
    payload: { type: 'agent_message', message: targetText }
  }) + '\n');
  const threads = [{ id: 'other', title: '当前工作' }, { id: 'target', title: '校准标记历史排查' }];
  const machine = { id: 'fixture', name: 'Fixture', capabilities: {}, agents: [
    { id: 'codex', label: 'Codex' }, { id: 'kimi', label: 'Kimi Code' }
  ] };
  const makePage = (id, text, historyCursor = null) => ({
    turns: [{ id: `turn-${id}`, status: 'completed', saved: true }],
    items: [{ id, turnId: `turn-${id}`, kind: 'agentMessage', text,
      timestamp: Date.parse(id === 'matched' ? '2026-12-10T10:00:00Z' : '2026-12-10T10:10:00Z') }],
    historyCursor
  });
  const cursors = [];
  const itemOffsets = [];
  let finishOlderCount;
  const olderCountWait = new Promise(resolve => { finishOlderCount = resolve; });
  let truncateHistory = false;
  let targetStream;
  const latest = () => makePage('similar', `另一条新消息也提到 ${phrase}，但上下文不同。`, 'first');
  const sendState = (response, feed) => response.write(`event: state\ndata: ${JSON.stringify({
    ...feed, connection: 'live', canSend: true, active: false, approvals: [], questions: []
  })}\n\n`);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (url.pathname === '/api/threads') return data({ threads, workspaces: [], machine });
    if (url.pathname === '/api/agents/kimi/threads') return data({ threads: [{ id: 'kimi-target', title: '目标任务' }], workspaces: [], machine });
    if (url.pathname === '/api/threads/target/rename' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const title = JSON.parse(body).title;
      threads[1].title = title;
      return data({ id: 'target', title });
    }
    if (url.pathname === '/api/search') {
      const q = url.searchParams.get('q');
      const extraQueries = [phrase];
      return data({ matches: searchThreadTranscripts(threads, { query: q, extraQueries,
        getFilePath: row => row.id === 'target' ? rollout : '' }), extraQueries });
    }
    if (url.pathname === '/api/threads/target/history') {
      const cursor = url.searchParams.get('cursor');
      cursors.push(cursor);
      if (cursor === null) return data(latest());
      if (cursor === 'first') return data(makePage('middle', '期间还有几轮检查。', 'second'));
      if (cursor === 'older') {
        await olderCountWait;
        return data(makePage('gap', '这一页没有命中。', 'oldest'));
      }
      if (cursor === 'oldest') return data(makePage('earliest', `最早的记录也提到了 ${phrase}。`));
      const page = makePage('matched', truncateHistory ? preview : targetText, 'older');
      if (truncateHistory) page.items[0].textLength = targetText.length;
      else page.items[0].html = targetHtml;
      return data(page);
    }
    if (url.pathname === '/api/threads/target/items/matched') {
      const offset = Number(url.searchParams.get('offset'));
      itemOffsets.push(offset);
      return data(offset < secondOffset ? { text: targetText.slice(offset, secondOffset), next: secondOffset }
        : { text: targetText.slice(offset), next: null });
    }
    if (url.pathname.endsWith('/stream')) {
      const isTarget = url.pathname.includes('/target/');
      const feed = isTarget ? latest() : makePage('current', '这里是打开搜索前的会话。');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (isTarget) targetStream = res;
      sendState(res, feed);
      return;
    }
    if (url.pathname.startsWith('/api/')) return data({});
    return serveFrontend(url.pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 710 }, hasTouch: true });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.stack || error.message));
  await page.addInitScript(ids => localStorage.setItem('morai:client-list:v1:browser:fixture', JSON.stringify(ids)), machine.agents.map(entry => entry.id));
  await page.goto(`http://127.0.0.1:${server.address().port}/?thread=other`);
  await page.locator('.message').filter({ hasText: '这里是打开搜索前的会话。' }).waitFor({ timeout: 8000 });
  await page.locator('#thread-trigger').click();
  await page.getByRole('searchbox', { name: '搜索会话或工作区' }).fill('校准标记');
  const hit = page.locator('.fulltext-hit');
  await hit.waitFor({ timeout: 5000 });
  assert.ok((await hit.textContent()).includes(phrase));
  await hit.click();
  const row = page.locator('.search-result-target');
  await row.waitFor({ timeout: 5000 }).catch(async error => {
    const feedback = await page.locator('#feedback').textContent();
    throw new Error(`URL: ${page.url()}, pages: ${cursors.join(', ')}, browser errors: ${pageErrors.join(', ')}, feedback: ${feedback}`, { cause: error });
  });
  const count = text => page.locator('.history-search-count').filter({ hasText: text });
  const next = page.getByRole('button', { name: '下一个', exact: true });
  const previous = page.getByRole('button', { name: '上一个', exact: true });
  const currentIn = text => page.locator('p').filter({ hasText: text }).locator('mark.search-keyword-current').first();
  await count('统计中…').waitFor({ timeout: 5000 });
  await next.click();
  await currentIn('同一回复的第二处').waitFor();
  await previous.click();
  await currentIn('最终校准记录').waitFor();
  finishOlderCount();
  await count('2/4').waitFor({ timeout: 5000 });
  assert.deepEqual(cursors, ['first', 'second', 'older', 'oldest']);
  assert.equal(await page.locator('.message').filter({ hasText: '最早的记录' }).count(), 0);
  assert.match(await row.textContent(), /最终校准记录/);
  assert.equal((await row.locator('mark.search-keyword-current').allTextContents()).join(''), phrase);
  assert.equal(await row.locator('strong mark.search-keyword-current').textContent(), 'calibration');
  assert.equal(new URL(page.url()).searchParams.get('thread'), 'target');
  assert.equal(await page.evaluate(() => {
    const viewport = document.querySelector('#viewport').getBoundingClientRect();
    const match = document.querySelector('.search-result-target mark.search-keyword-current').getBoundingClientRect();
    return match.top >= viewport.top && match.bottom <= viewport.bottom;
  }), true);
  await row.locator('p').filter({ hasText: '最终校准记录' }).evaluate(paragraph => {
    paragraph.innerHTML = '刷新后的结果行包含 the <strong>calibration</strong> marker。';
  });
  await row.locator('strong mark.search-keyword-current').waitFor({ timeout: 5000 });

  const isInView = locator => locator.evaluate(mark => {
    const box = mark.getBoundingClientRect();
    return box.top >= document.querySelector('.history-search-navigation').getBoundingClientRect().bottom &&
      box.bottom <= document.querySelector('#viewport').getBoundingClientRect().bottom;
  });
  await next.click();
  await currentIn('同一回复的第二处').waitFor();
  await count('3/4').waitFor();
  assert.equal(await isInView(currentIn('同一回复的第二处')), true);
  await next.click();
  await currentIn('另一条新消息').waitFor();
  await count('4/4').waitFor();
  await next.click();
  await page.getByText('没有更新的命中', { exact: true }).waitFor();
  await previous.click();
  await currentIn('同一回复的第二处').waitFor();
  await previous.click();
  await currentIn('刷新后的结果行').waitFor();
  await previous.click();
  await currentIn('最早的记录').waitFor();
  await count('1/4').waitFor();
  assert.equal(await isInView(currentIn('最早的记录')), true);
  await previous.click();
  await page.getByText('没有更早的命中', { exact: true }).waitFor();
  assert.deepEqual(cursors, ['first', 'second', 'older', 'oldest']);
  await next.click();
  await currentIn('刷新后的结果行').waitFor();
  await count('2/4').waitFor();
  await page.getByRole('button', { name: '关闭搜索定位' }).click();
  assert.equal(await page.locator('mark.search-keyword-hit').count(), 0);

  await page.locator('#thread-trigger').click();
  await page.getByRole('searchbox', { name: '搜索会话或工作区' }).fill('校准标记');
  await page.locator('.fulltext-hit').waitFor({ timeout: 5000 });
  await page.locator('#thread-results .thread-row').filter({ hasText: '校准标记历史排查' }).click();
  await page.locator('.search-result-target').waitFor({ timeout: 5000 });
  assert.deepEqual(cursors, ['first', 'second', 'older', 'oldest']);
  assert.equal((await row.locator('mark.search-keyword-current').allTextContents()).join(''), phrase);

  truncateHistory = true;
  await page.addInitScript(ids => localStorage.setItem('morai:client-list:v1:browser:fixture', JSON.stringify(ids)), machine.agents.map(entry => entry.id));
  await page.goto(`http://127.0.0.1:${server.address().port}/?thread=other`);
  await page.locator('.message').filter({ hasText: '这里是打开搜索前的会话。' }).waitFor({ timeout: 8000 });
  await page.locator('#thread-trigger').click();
  await page.getByRole('searchbox', { name: '搜索会话或工作区' }).fill('校准标记');
  await page.locator('.fulltext-hit').click();
  const revealed = page.locator('.search-result-target mark.search-keyword-current');
  await revealed.waitFor({ timeout: 5000 });
  await count('2/4').waitFor({ timeout: 5000 });
  assert.equal(await revealed.textContent(), phrase);
  assert.match(await page.locator('.search-result-target').textContent(), /最终校准记录/);
  assert.deepEqual([...new Set(itemOffsets)], [preview.length, secondOffset]);
  assert.equal(await page.locator('.search-result-target p').filter({ hasText: '同一回复的第二处' }).count(), 0);
  await next.click();
  await currentIn('同一回复的第二处').waitFor();
  await count('3/4').waitFor();
  const recent = latest();
  const appended = makePage('appended', `刚收到的会话也含有 ${phrase}。`);
  sendState(targetStream, { ...recent, turns: [...recent.turns, ...appended.turns], items: [...recent.items, ...appended.items] });
  await count('3/5').waitFor({ timeout: 5000 });

  truncateHistory = false;
  await page.locator('#thread-trigger').click();
  await page.locator('#thread-results .thread-row').filter({ hasText: '当前工作' }).click();
  await page.locator('.message').filter({ hasText: '这里是打开搜索前的会话。' }).waitFor({ timeout: 5000 });
  await page.locator('#thread-trigger').click();
  await page.getByRole('button', { name: '校准标记历史排查 的选项' }).click();
  await page.getByRole('button', { name: '重命名', exact: true }).click();
  await page.getByRole('textbox', { name: '对话名称' }).fill('校准记录的新名称');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '校准记录的新名称 的选项' }).click();
  await page.locator('#sheet-content').getByRole('button', { name: '交给另一个助手', exact: true }).click();
  const handoff = page.locator('.handoff-form');
  await handoff.waitFor({ timeout: 8000 });
  assert.match(await handoff.locator('textarea').inputValue(), /最早的记录/);
  assert.match(await handoff.locator('textarea').inputValue(), /最终校准记录/);
  assert.equal(new URL(await handoff.getByRole('link').getAttribute('href')).searchParams.get('thread'), 'target');
  assert.equal(new URL(page.url()).searchParams.get('thread'), 'other');
  assert.equal(await handoff.getByRole('button', { name: '确认发送' }).isEnabled(), false);
  assert.deepEqual(pageErrors, []);
});

test('desktop subagent sheet preserves unread status until a phone opens the parent', { skip: !chrome }, async t => {
  let now = 100;
  const reads = createThreadReads(':memory:', () => now);
  reads.decorate('codex', { threads: [] });
  now = 200;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/threads') return data(reads.decorate('codex', {
      threads: [{ id: 'current', title: '当前会话' }, { id: 'older', title: '较早会话', resultAt: 150 }],
      workspaces: [], machine: { id: 'fixture', capabilities: {} }
    }));
    if (pathname === '/api/threads/older/subagents') return data({ subagents: [{ id: 'child', title: '派生任务' }] });
    if (pathname === '/api/threads/older/read' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      return data({ ok: reads.mark('codex', 'older', JSON.parse(body).resultAt) });
    }
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: state\ndata: {"connection":"live","items":[],"turns":[]}\n\n');
      return;
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); reads.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const phone = await browser.newPage({ viewport: { width: 390, height: 710 }, hasTouch: true });
  const url = `http://127.0.0.1:${server.address().port}/?thread=current`;
  for (const page of [desktop, phone]) {
    page.setDefaultTimeout(9500);
    await page.goto(url);
  }
  await desktop.locator('#sidebar-tab-recent').click();
  const dot = desktop.locator('#sidebar-results [data-state=unread]');
  await dot.waitFor();
  await desktop.getByRole('button', { name: '较早会话 的选项' }).click();
  await desktop.getByRole('button', { name: '查看子代理', exact: true }).click();
  await desktop.locator('.subagent-card').getByText('派生任务').waitFor();
  await desktop.keyboard.press('Escape');
  await phone.locator('#thread-trigger').click();
  await phone.locator('#sheet [data-nav-key="thread-older"] [data-state=unread]').waitFor();
  await phone.getByRole('button', { name:'较早会话 的选项' }).click();
  await phone.getByRole('button', { name:'重命名', exact:true }).click();
  const back = () => phone.evaluate(() => window.__moraiHandleBack());
  assert.equal(await back(), true);
  await phone.getByRole('button', { name:'查看子代理', exact:true }).click();
  await phone.locator('.subagent-card').click();
  assert.equal(await back(), true);
  await phone.locator('.subagent-card').waitFor();
  assert.equal(await back(), true);
  await phone.getByRole('button', { name:'重命名', exact:true }).waitFor();
  assert.equal(await back(), true);
  await phone.locator('#sheet [data-nav-key="thread-older"]').click();
  await dot.waitFor({ state: 'detached' });
  assert.equal(new URL(desktop.url()).searchParams.get('thread'), 'current');
});

test('follow-ups sit immediately before MCP in the same toolbar across agents and fill only the active composer', { skip: !chrome }, async t => {
  const id = '11111111-2222-3333-4444-555555555551';
  const agents = ['codex', 'codex-extra', 'kimi', 'antigravity'].map(id => ({
    id, client: id.split('-')[0], label: id, capabilities: { followUps: true }
  }));
  const machine = { id: 'fixture', agents, capabilities: {} };
  const messages = [{ id: 'answer', role: 'assistant', text: '已完成测试' }];
  const calls = [];
  let nextSuggestion;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname.endsWith('/threads')) return data({ threads: [{ id, title: '会话' }], workspaces: [], machine });
    if (pathname.endsWith('/follow-ups')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      calls.push([pathname, JSON.parse(body)]);
      return data({ suggestions: ['如何验证？'] });
    }
    if (pathname === '/api/chatgpt/chats') return data({ state: 'ready', source: 'desktop', chats: [{ id, title: '聊天' }] });
    if (pathname === '/api/chatgpt/chats/' + id) return data({ ready: true, messages });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const view = { connection: 'live', threadId: id, approvals: [], otherRequests: 0,
        suggestedReply: pathname.startsWith('/api/threads/') ? '原生建议' : undefined,
        mcpServers: [{ name: 'sample', status: 'loaded' }],
        turns: [{ id: 'turn', status: 'completed' }],
        items: [{ id: 'answer', turnId: 'turn', kind: 'agentMessage', text: '已完成测试' }] };
      nextSuggestion = turnId => res.write('event: state\ndata: ' + JSON.stringify({ ...view, turnId }) + '\n\n');
      res.write('event: state\ndata: ' + JSON.stringify(view) + '\n\n');
      return;
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(8500);
  for (const agent of [...agents.map(row => row.id), 'chatgpt']) {
    const chat = agent === 'chatgpt';
    const query = chat ? 'mode=chatgpt&chat=' + id : 'agent=' + agent + '&thread=' + id;
    await page.addInitScript(ids => localStorage.setItem('morai:client-list:v1:browser:fixture', JSON.stringify(ids)), machine.agents.map(entry => entry.id));
    await page.goto(`http://127.0.0.1:${server.address().port}/?${query}`);
    const button = page.locator(chat ? '#chatgpt-follow-ups' : '#generate-follow-ups');
    await button.waitFor();
    const card = page.locator('#draft-suggestion');
    assert.equal(await card.isVisible(), agent === 'codex');
    if (agent === 'codex') {
      assert.equal(await card.locator('#draft-suggestion-text').textContent(), '原生建议');
      await page.locator('#input').fill('已有草稿');
      assert.equal(await card.isVisible(), false);
      await page.locator('#input').fill('');
      await card.waitFor();
      assert.deepEqual(calls, []);
    }
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 780 });
      const neighbor = page.locator(chat ? '#chatgpt-new-chip' : await page.locator('#mcp-trigger').isVisible() ? '#mcp-trigger' : '#overview-trigger');
      assert.equal(await button.evaluate(el => el.parentElement.classList.contains('quick-tools')), true);
      if (!chat) assert.equal(await button.evaluate(el => el.nextElementSibling.id), 'mcp-trigger');
      const [a, b] = await Promise.all([button, neighbor].map(el => el.boundingBox()));
      assert.ok(a && b, agent + ' at ' + width);
      assert.equal(a.y, b.y);
      assert.ok(a.x + a.width <= b.x);
    }
    await button.click();
    if (agent === 'codex') {
      await page.locator('.follow-up-choice', { hasText: '原生建议' }).waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#input').press('Tab');
      assert.equal(await page.locator('#input').inputValue(), '原生建议');
      await page.locator('#input').fill('');
      assert.equal(await card.isVisible(), false);
      nextSuggestion('next');
      await page.locator('#dismiss-draft-suggestion').click();
      assert.equal(await card.isVisible(), false);
      assert.equal(await page.locator('#input').inputValue(), '');
      nextSuggestion('last');
      await page.locator('#apply-draft-suggestion').click();
      assert.equal(await page.locator('#input').inputValue(), '原生建议');
      await page.locator('#input').fill('');
      assert.equal(await card.isVisible(), false);
      assert.deepEqual(calls, []);
      await button.click();
    }
    await page.locator('.follow-up-choice').waitFor();
    const base = chat ? '/api/chatgpt/chats' : agent === 'codex' ? '/api/threads' : '/api/agents/' + agent + '/threads';
    assert.deepEqual(calls.at(-1), [base + '/' + id + '/follow-ups', {}]);
    if (agent === 'kimi') {
      await page.getByRole('button', { name: '用 Codex 生成', exact: true }).click();
      await page.locator('#sheet .sheet-action').waitFor({ state: 'detached' });
      await page.locator('#sheet [role=status]').filter({ hasText: '正在根据' }).waitFor({ state: 'detached' });
      assert.equal(calls.at(-1)[1].useCodex, true);
    }
    await page.locator('.follow-up-choice').click();
    assert.equal(await page.locator(chat ? '#chatgpt-input' : '#input').inputValue(), '如何验证？');
    assert.equal(await button.isHidden(), true);
  }
  assert.deepEqual(errors, []);
});

test('reading list keeps replies across conversations, jumps into history and replays from any row', { skip: !chrome }, async t => {
  const threads = [{ id: 'one', title: '第一条会话' }, { id: 'two', title: '第二条会话' }];
  const machine = { id: 'reader', name: '朗读测试', capabilities: { ttsMode: 'browser', ttsAutoSpeak: true } };
  const chat = { id: '11111111-2222-3333-4444-555555555550', title: '另一个对话' };
  let paged = false, currentStream;
  const original = '第一段原文，切换会话也能继续听。';
  const other = '第二段来自另一个会话。';
  const reply = (text, turnId = 'turn') => ({
    connection: 'live', historyCursor: null, active: false, canSend: true, approvals: [], questions: [],
    turns: [{ id: turnId, saved: true, status: 'completed' }],
    items: [{ id: 'same', kind: 'agentMessage', turnId, text }]
  });
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/threads') return data({ threads, workspaces: [], machine });
    if (pathname === '/api/chatgpt/chats') return data({ state: 'ready', source: 'desktop', chats: [chat], desktopThreadId: chat.id });
    if (pathname.endsWith('/' + chat.id)) return data({ ...chat, ready: true, messages: [
      { id: 'same', role: 'assistant', text: '第三段来自对话模式。' }
    ] });
    if (pathname.endsWith('/one/history')) return data(reply(original));
    if (pathname.endsWith('/stream')) {
      if (pathname.endsWith('/two/stream')) currentStream = res;
      const state = pathname.endsWith('/two/stream') ? reply(other) : paged ?
        { ...reply('最近的内容。'.repeat(300), 'latest'), historyCursor: 'before' } : reply(original);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: state\ndata: ' + JSON.stringify(state) + '\n\n');
      return;
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 710 }, hasTouch: true });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.setDefaultTimeout(6500);
  await page.addInitScript(() => {
    window.spoken = [];
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [],
      speak(utterance) { window.currentSpeech = utterance; window.spoken.push(utterance.text); },
      pause() { this.paused = true; }, resume() { this.paused = false; },
      cancel() { window.currentSpeech = null; }
    } });
  });
  await page.goto('http://127.0.0.1:' + server.address().port + '/?thread=one');
  const bar = page.locator('.tts-bar');
  const list = page.locator('#sheet .tts-row');
  await page.locator('#messages .speak-button').click();
  await bar.locator('.tts-toggle').click();
  assert.equal(await page.evaluate(() => speechSynthesis.paused), true);
  paged = true;
  await page.locator('#thread-trigger').click();
  await page.locator('#thread-results .thread-row').filter({ hasText: threads[1].title }).click();
  await page.locator('#messages .speak-button').click();
  await bar.locator('.tts-open-list').click();
  assert.equal(await list.count(), 2);
  assert.match(await list.first().innerText(), /已暂停/);
  assert.match(await list.last().innerText(), /待朗读/);
  const clearList = page.locator('#sheet .sheet-header > .tts-clear-list');
  const checkPinnedClear = () => clearList.evaluate(button => {
    const content = document.querySelector('#sheet .sheet-content');
    const close = document.querySelector('#sheet-close');
    const rows = content.querySelector('.tts-list');
    for (let i = 0; i < 20; i++) rows.append(rows.firstElementChild.cloneNode(true));
    const top = button.getBoundingClientRect().top;
    content.scrollTop = content.scrollHeight;
    const rect = button.getBoundingClientRect();
    return content.scrollTop > 0 && rect.top === top && button.nextElementSibling === close &&
      rect.right <= close.getBoundingClientRect().left &&
      document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === button;
  });
  assert.equal(await checkPinnedClear(), true);
  assert.equal(await bar.evaluate(node => node.scrollWidth <= node.clientWidth), true);
  assert.equal(await list.first().evaluate(node => node.scrollWidth <= node.clientWidth), true);
  await list.first().locator('.tts-track').click();
  assert.equal(await page.evaluate(() => speechSynthesis.paused), false);
  await page.locator('#sheet-close').click();
  await clearList.waitFor({ state: 'detached' });
  await bar.getByRole('button', { name: '定位当前回复' }).click();
  const hit = page.locator('#messages .tts-highlight');
  await hit.waitFor();
  assert.match(await hit.innerText(), /第一段原文/);
  assert.equal(await hit.evaluate(node => node.getBoundingClientRect().top >= document.querySelector('#viewport').getBoundingClientRect().top), true);
  assert.deepEqual(await page.evaluate(() => spoken), [original]);
  await page.setViewportSize({ width: 1280, height: 840 });
  await bar.locator('.tts-open-list').click();
  await list.last().locator('.tts-track').click();
  await list.first().locator('.tts-track').click();
  await page.evaluate(() => currentSpeech.onend());
  await page.waitForFunction(() => spoken.length === 4);
  assert.deepEqual(await page.evaluate(() => spoken), [original, other, original, other]);
  await list.first().locator('.tts-discard').click();
  assert.equal(await list.count(), 1);
  await list.first().locator('.tts-jump').click();
  await page.locator('#messages .tts-highlight').filter({ hasText: other }).waitFor();
  await page.evaluate(() => currentSpeech.onend());
  await bar.waitFor({ state: 'hidden' });
  await page.locator('#settings-trigger').click();
  await page.locator('#quick-tts-list').click();
  assert.match(await list.first().innerText(), /已读完/);
  await list.first().locator('.tts-track').click();
  await page.locator('#sheet-close').click();
  const desktopClients = page.locator('#conversation-sidebar > .client-tabs');
  await desktopClients.locator('[data-client=chatgpt]').click();
  await page.locator('#chatgpt-messages .speak-button').click();
  await bar.getByRole('button', { name: '移除当前朗读' }).click();
  await desktopClients.locator('[data-client=codex]').click();
  await bar.locator('.tts-target').click();
  await page.locator('#chatgpt-messages .tts-highlight').waitFor();
  assert.equal(await page.evaluate(() => spoken.at(-1)), '第三段来自对话模式。');
  await bar.locator('.tts-open-list').click();
  assert.equal(await checkPinnedClear(), true);
  await page.getByRole('button', { name: '清空列表' }).click();
  assert.equal(await clearList.isVisible(), false);
  assert.equal(await list.count(), 0);
  assert.equal(await bar.isVisible(), false);
  await page.locator('#sheet-close').click();
  await desktopClients.locator('[data-client=codex]').click();
  await page.locator('#messages .speak-button').waitFor();
  const next = reply(other);
  next.turns.push({ id: 'auto', saved: true, status: 'completed' });
  next.items.push({ id: 'new', kind: 'agentMessage', turnId: 'auto', text: '自动朗读的新消息。' });
  currentStream.write('event: state\ndata: ' + JSON.stringify(next) + '\n\n');
  await bar.locator('.tts-excerpt').filter({ hasText: '自动朗读的新消息' }).waitFor();
  await bar.locator('.tts-locate').click();
  await page.locator('#messages .tts-highlight').filter({ hasText: '自动朗读的新消息' }).waitFor();
  assert.equal(await page.locator('#messages .speak-button[data-speaking=true]').count(), 1);
  assert.deepEqual(errors, []);
});


test('发送后自动朗读只播放当前回答，ChatGPT 短暂空闲和桌面补发历史都不回读', { skip: !chrome }, async t => {
  const machine = { id: 'reader', name: '朗读测试', capabilities: { ttsMode: 'browser', ttsAutoSpeak: true } };
  const chat = { id: '11111111-2222-3333-4444-555555555550', title: '朗读测试' };
  const previous = [{ id: 'u1', role: 'user', text: '上一个问题' }, { id: 'a1', role: 'assistant', text: '上一条完整回复。' }];
  const question = { id: 'u2', role: 'user', text: '现在的问题' };
  const answer = { id: 'a2', role: 'assistant', text: '最新回复。' };
  let chatMessages = previous, active = false, stream;
  const publish = messages => {
    const turns = [], items = [];
    for (const { id, role, text } of messages) {
      if (role === 'user') turns.push({ id, status: 'completed', saved: true });
      items.push({ id, turnId: turns.at(-1).id, kind: role === 'user' ? 'userMessage' : 'agentMessage', text });
    }
    stream.write('event: state\ndata: ' + JSON.stringify({ connection: 'live', active: false, canSend: true,
      threadId: 'current', historyCursor: null, approvals: [], questions: [], turns, items }) + '\n\n');
  };
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/threads') return data({ machine, workspaces: [], threads: [{ id: 'current', title: '测试' }] });
    if (pathname === '/api/threads/current/stream') {
      stream = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return publish(previous);
    }
    if (pathname === '/api/threads/current/send') {
      req.resume();
      publish([...previous, { ...previous[0], id: 'saved-user' }, { ...previous[1], id: 'saved-reply', text: '上次的完整存档。' }]);
      return data({ status: 'confirmed' });
    }
    if (pathname === '/api/chatgpt/chats') return data({ state: 'ready', chats: [chat] });
    if (pathname.endsWith('/' + chat.id)) return data({ ...chat, ready: true, messages: chatMessages, active });
    if (pathname.endsWith('/' + chat.id + '/send') || pathname.endsWith('/' + chat.id + '/stop')) {
      req.resume();
      active = pathname.endsWith('/send');
      return data({});
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 710 }, hasTouch: true });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.setDefaultTimeout(6500);
  await page.addInitScript(() => {
    window.spoken = [];
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [], cancel() {},
      speak(utterance) { window.spoken.push(utterance.text); queueMicrotask(() => utterance.onend()); }
    } });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.goto(origin + '/?mode=chatgpt&chat=' + chat.id);
  await page.locator('#chatgpt-input:enabled').fill(question.text);
  await page.click('#chatgpt-send');
  await page.locator('#chatgpt-activity').waitFor();
  const poll = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  chatMessages = [...previous, question];
  active = false;
  await poll();
  await page.locator('#chatgpt-messages').getByText(question.text, { exact: true }).waitFor();
  await page.locator('#chatgpt-activity').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => spoken), []);
  chatMessages = [...chatMessages, answer];
  await poll();
  await page.waitForFunction(() => spoken.length > 0);
  assert.deepEqual(await page.evaluate(() => spoken), [answer.text]);

  // Stopping a new turn must not replay the preceding answer or the partial text.
  await page.locator('#chatgpt-input').fill('这次中途停止');
  await page.click('#chatgpt-send');
  await page.locator('#chatgpt-activity').waitFor();
  chatMessages = [...chatMessages, { ...question, id: 'u3', text: '这次中途停止' },
    { ...answer, id: 'a3', text: '未完成的内容' }];
  await poll();
  await page.locator('#chatgpt-messages').getByText('未完成的内容', { exact: true }).waitFor();
  await page.click('#chatgpt-send[data-interrupt=true]');
  await page.locator('#chatgpt-activity').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => spoken), [answer.text]);

  // ChatGPT announces a completed reply before rendering its translated message.
  await page.route('**/api/translate', route => route.fulfill({ json: {
    results: route.request().postDataJSON().items.map(({ id }) => ({ id, translated: '这是中文回复。' }))
  } }));
  await page.evaluate(async () => {
    const { updateTranslationSettings } = await import('/translator.js');
    updateTranslationSettings({ enabled: true, target: 'zh-CN' });
  });
  await page.fill('#chatgpt-input', '再问一次');
  await page.click('#chatgpt-send');
  await page.locator('#chatgpt-activity').waitFor();
  chatMessages = [...chatMessages, { ...question, id: 'u4', text: '再问一次' },
    { ...answer, id: 'a4', text: 'This is the English reply.' }];
  active = false;
  await poll();
  await page.waitForFunction(() => spoken.length > 1);
  assert.deepEqual(await page.evaluate(() => spoken), [answer.text, '这是中文回复。']);

  await page.goto(origin + '/?thread=current');
  await page.locator('#input:enabled').fill(question.text);
  await page.click('#send');
  await page.locator('#messages').getByText('上次的完整存档。', { exact: true }).waitFor();
  publish([...previous, question, answer]);
  await page.waitForFunction(() => spoken.length > 0);
  assert.deepEqual(await page.evaluate(() => spoken), [answer.text]);
  assert.deepEqual(errors, []);
});

test('双语回复按顺序朗读中文，等待翻译时可暂停，手动朗读和列表重播也只读中文', { skip: !chrome }, async t => {
  const hold = Promise.withResolvers();
  t.after(() => hold.resolve());
  const calls = [];
  const first = 'The first answer.', second = 'The second answer.';
  const replies = new Map([[first, '第一条译文。'], [second, '第二条译文。']]);
  let publish;
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'one', title: '一' }],
    onStream(id, send) {
      publish = texts => send({ threadId: id, connection: 'live', active: false, historyCursor: null,
        turns: [{ id: 'turn', status: 'completed', saved: true }], approvals: [], questions: [],
        items: texts.map((text, i) => ({ id: 'a' + i, turnId: 'turn', kind: 'agentMessage', text })) });
      publish(['历史消息。']);
    },
    async setup(page) {
      await page.addInitScript(() => {
        for (const [key, value] of Object.entries({ 'auto-speak': 'true', 'translate-enabled': 'true',
          'translate-target': 'zh-CN', 'translate-display': 'bilingual' })) localStorage.setItem('morai:' + key, value);
        window.spoken = [];
        Object.defineProperty(window, 'speechSynthesis', { value: {
          cancel() {}, speak(utterance) { window.spoken.push(utterance.text); window.currentSpeech = utterance; }
        } });
      });
      await page.route('**/api/translate', async route => {
        const { items } = route.request().postDataJSON();
        calls.push(...items.filter(item => item.kind === 'reply').map(item => item.text));
        if (items.some(item => item.text === first)) await hold.promise;
        await route.fulfill({ json: { results: items.map(({ id, text }) => ({ id, translated: replies.get(text) || text })) } });
      });
    }
  });
  const messages = page.locator('#messages .agentMessage');
  const bar = page.locator('.tts-bar');
  await messages.first().waitFor();
  publish(['历史消息。', first, second]);
  await messages.last().getByText('第二条译文。').waitFor();
  assert.deepEqual(await page.evaluate(() => spoken), []);
  await bar.locator('.tts-toggle').click();
  hold.resolve();
  await bar.locator('.tts-excerpt').getByText('第一条译文。').waitFor();
  assert.deepEqual(await page.evaluate(() => spoken), []);
  await bar.locator('.tts-toggle').click();
  await page.waitForFunction(() => spoken.length === 1);
  await page.evaluate(() => currentSpeech.onend());
  await page.waitForFunction(() => spoken.length === 2);
  await bar.locator('.tts-open-list').click();
  await page.locator('.tts-track').first().click();
  await page.locator('.tts-clear-list').click();
  await page.locator('#sheet-close').click();
  await messages.last().locator('.speak-button').click();
  assert.deepEqual(await page.evaluate(() => spoken), ['第一条译文。', '第二条译文。', '第一条译文。', '第二条译文。']);
  assert.deepEqual(calls.sort(), [first, second]);
  assert.deepEqual(errors, []);
});


async function openSidebarFixture(t, { holdThreads, threads = [], onStream, setup, hasTouch = false, fresh = false, capabilities = {} } = {}) {
  const machine = { id: 'fixture', name: '测试电脑', agents: [{ id: 'codex', label: 'Codex' }], capabilities };
  const requests = { activity: 0, threads: 0, streams: 0 };
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/threads') {
      requests.threads++;
      await holdThreads?.promise;
      return data({ machine, threads, workspaces: [] });
    }
    if (pathname === '/api/activity') {
      const count = ++requests.activity;
      return data({ machine, agents: [{ id: 'codex', label: 'Codex', threads:
        Array.from({ length: count }, (_, i) => ({ id: 't' + i, title: '任务' + i, status: 'running' })) }] });
    }
    if (pathname.endsWith('/stream')) {
      requests.streams++;
      if (onStream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        return onStream(pathname.split('/').at(-2), state => res.write('event: state\ndata: ' + JSON.stringify(state) + '\n\n'),
          () => res.end(), { req, res });
      }
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { holdThreads?.resolve(); server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1380, height: 900 }, hasTouch });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  if (!fresh) await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture', '["codex"]'));
  await setup?.(page);
  await page.goto('http://127.0.0.1:' + server.address().port + '/');
  return { page, requests, errors };
}

test('网页单击切换 Codex 时，桌面旧会话回报不能拦截新选择，连接后仍识别电脑手动切换', { skip: !chrome }, async t => {
  const threads = ['aaaa', 'bbbb', 'cccc'].map(id => ({ id, title: id, workspace: '项目', workspaceId: 'demo' }));
  const opened = [], pin = 'd'.repeat(36);
  let desktop = 'aaaa', publish, hold;
  const snapshot = id => ({ threadId: id, cdp: true, items: [], turns: [], active: false,
    ...(desktop === id ? { connection: 'live', canSend: true } :
      { connection: 'history', canSend: false, activation: 'available', desktopSwitch: desktop }) });
  const { page, errors } = await openSidebarFixture(t, {
    threads, capabilities: { cdp: true, desktopBindings: true, desktopSingleWindow: true,
      desktopWindowReuse: true, codexWindowFocus: true },
    onStream(id, send) {
      publish = () => send(snapshot(id));
      if (id === 'cccc') {
        // A shared subscription can replay the previous live snapshot first.
        send({ threadId: id, cdp: true, connection: 'live', canSend: true, items: [], turns: [] });
      }
      publish();
    },
    async setup(page) {
      await page.route('**/api/control/desktop-windows', route => route.fulfill({ json: {
        id: pin, number: '001', mode: 'codex', thread: desktop, temporary: true
      } }));
      await page.route('**/api/threads/*/activate', async route => {
        const req = route.request(), body = req.postDataJSON();
        const id = new URL(req.url()).pathname.split('/').at(-2);
        assert.ok(req.headers()['x-morai-window-binding']?.endsWith('.' + pin));
        assert.ok(!body.separateWindow && !body.recoverModeOnly);
        if (hold && id === 'bbbb') {
          await hold.promise;
          return route.fulfill({ json: { ok: true } });
        }
        if (id !== desktop) {
          opened.push(id);
          publish(); // A second snapshot from the previous conversation during activation.
          desktop = id;
          publish();
        }
        await route.fulfill({ json: { ok: true } });
      });
    }
  });
  const click = id => page.locator('button[data-nav-key="thread-' + id + '"]:visible').first().click();
  const expectLive = async id => {
    await page.waitForURL(url => url.searchParams.get('thread') === id);
    await page.locator('#composer-connection').waitFor({ state: 'hidden' });
    assert.equal(desktop, id);
  };
  await expectLive('aaaa');
  await page.locator('#input').fill('留在第一条的草稿');
  await page.locator('#sidebar-content').getByRole('tab', { name: '最近会话' }).click();
  await page.evaluate(() => {
    window.moves = [];
    const banner = document.querySelector('#composer-connection');
    new MutationObserver(() => {
      if (!banner.hidden && banner.classList.contains('is-switched')) moves.push(banner.innerText);
    }).observe(banner, { attributes: true, childList: true, subtree: true });
  });
  for (const id of ['bbbb', 'cccc', 'aaaa']) {
    await click(id);
    await expectLive(id);
  }
  assert.deepEqual(opened, ['bbbb', 'cccc', 'aaaa']);
  assert.deepEqual(await page.evaluate(() => moves), []);
  assert.equal(await page.locator('#input').inputValue(), '留在第一条的草稿');
  hold = Promise.withResolvers();
  const started = page.waitForRequest('**/api/threads/bbbb/activate');
  await click('bbbb');
  await started;
  try {
    await click('cccc');
    await expectLive('cccc');
  } finally { hold.resolve(); }
  await click('aaaa');
  await expectLive('aaaa');
  assert.deepEqual(await page.evaluate(() => moves), []);
  desktop = 'bbbb';
  publish();
  await page.locator('#composer-follow').waitFor();
  assert.match(await page.locator('#composer-connection-text').innerText(), /电脑已切换到「bbbb」/);
  assert.deepEqual(opened, ['bbbb', 'cccc', 'aaaa', 'cccc', 'aaaa']);
  assert.deepEqual(errors, []);
});

test('原窗口发送遇到失效绑定时只重连原会话，先查回执，保留新草稿且仅提交一次', { skip: !chrome }, async t => {
  const binds = [], posts = [], checks = [], delivered = [];
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'aaaa', title: '当前任务' }], hasTouch: true,
    capabilities: { cdp: true, desktopBindings: true, desktopWindowReuse: true, desktopWindowRetry: true },
    onStream(threadId, send) { send({ threadId, cdp: true, connection: 'live', active: false, canSend: true, turns: [], items: [] }); },
    async setup(page) {
      await page.setViewportSize({ width: 360, height: 720 });
      await page.route('**/api/control/desktop-windows', route => {
        const body = route.request().postDataJSON();
        if (body.action !== 'bind') return route.fulfill({ json: { windows: [] } });
        binds.push(body);
        return route.fulfill({ json: { thread: body.thread, id: String(binds.length).repeat(36), mode: 'codex', number: '001', temporary: true } });
      });
      await page.route('**/api/threads/aaaa/send*', route => {
        const request = route.request(), body = request.postDataJSON();
        posts.push(body);
        if (posts.length === 1) return route.fulfill({ status: 409, json: { code: 'WINDOW_BINDING_CHANGED', error: '绑定窗口已变化' } });
        if (request.headers()['x-morai-window-binding']?.endsWith('2'.repeat(36))) delivered.push(body);
        return route.fulfill({ json: { requestId: body.requestId, status: 'confirmed' } });
      });
      await page.route('**/api/threads/aaaa/send/*', route => {
        checks.push([route.request().url().split('/').at(-1), route.request().headers()['x-morai-window-binding']]);
        return route.fulfill({ status: 404, json: { error: '未提交' } });
      });
    }
  });
  const input = page.locator('#input:enabled');
  await input.fill('原消息'.repeat(500));
  await page.click('#send');
  await input.fill('只保留为下一条草稿');
  await page.locator('#feedback', { hasText: '消息已发送' }).waitFor();
  assert.deepEqual(binds.map(b => [b.thread, !!b.followOnly]), [['aaaa', false], ['aaaa', true]]);
  assert.deepEqual(checks, [[posts[0].requestId, undefined]]);
  assert.deepEqual(posts, [posts[0], posts[0]]);
  assert.deepEqual(delivered, [posts[0]]);
  assert.equal(await input.inputValue(), '只保留为下一条草稿');
  assert.deepEqual(errors, []);
});

test('原窗口掉线时说明原因，原地重连后回执迟到也不会重复投递', { skip: !chrome }, async t => {
  const requests = [], binds = [];
  let busy = true, received = false;
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'aaaa', title: '当前会话' }], hasTouch: true,
    capabilities: { cdp: true, desktopBindings: true, desktopWindowReuse: true, desktopWindowRetry: true },
    onStream(threadId, send) { send({ threadId, cdp: true, connection: 'live', active: false, canSend: true, turns: [], items: [] }); },
    async setup(page) {
      await page.setViewportSize({ width: 360, height: 720 });
      await page.route('**/api/control/desktop-windows', route => {
        const body = route.request().postDataJSON();
        if (body.action !== 'bind') return route.fulfill({ json: { windows: [] } });
        binds.push(body);
        if (busy && binds.length > 1) return route.fulfill({ status: 409, json: {
          error: '原窗口未连接，重新打开会话后可继续发送。', code: 'WINDOW_BINDING_CHANGED' } });
        return route.fulfill({ json: { thread: 'aaaa', id: 'a'.repeat(36), temporary: true } });
      });
      await page.route('**/api/threads/aaaa/send', route => {
        requests.push(route.request().postDataJSON());
        if (requests.length === 2) received = true;
        return route.fulfill({ status: 409, json: { code: 'WINDOW_BINDING_CHANGED', error: '绑定窗口已变化。' } });
      });
      await page.route('**/api/threads/aaaa/send/*', route => received ?
        route.fulfill({ json: { status: 'confirmed' } }) : route.fulfill({ status: 404, json: {} }));
    }
  });
  await page.locator('#input:enabled').fill('请核对');
  await page.click('#send');
  await page.locator('.message-status').filter({ hasText: '原窗口未连接' }).waitFor();
  assert.equal(requests.length, 1);
  busy = false;
  await page.getByRole('button', { name: '重连并发送' }).click();
  await page.locator('#feedback', { hasText: '消息已发送' }).waitFor();
  assert.equal(requests.length, 2);
  assert.equal(requests[0].requestId, requests[1].requestId);
  assert.deepEqual(binds.map(b => !!b.followOnly), [false, true, false, true]);
  assert.ok(binds.every(b => b.thread === 'aaaa'));
  assert.deepEqual(errors, []);
});

test('轻触电脑时合并流式文本，审批状态立即生效，延后的旧画面不会覆盖新会话', { skip: !chrome }, async t => {
  const base = (threadId, text) => ({
    threadId, connection: 'live', active: true, canSend: true, turns: [{ id:'turn', status:'inProgress' }],
    items: [{turnId:'turn', id:'reply', kind:'agentMessage', text}], approvals: [], questions:[]
  });
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{id:'first',title:'当前会话'}, {id:'second',title:'另一条会话'}], hasTouch: true,
    onStream(thread, send) { send(base(thread, thread === 'first' ? '最初的内容' : '新会话消息')); },
    async setup(page) {
      await page.addInitScript(() => {
        window.EventSource = class extends EventSource {
          constructor(url, options) {
            super(url, options);
            if (url.includes('/threads/first/stream')) window.firstStream = this;
          }
        };
      });
    }
  });
  const messages = page.locator('#messages');
  await messages.getByText('最初的内容').waitFor();
  const push = frames => page.evaluate(frames => {
    document.querySelector('#machine-trigger').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    for (const frame of frames) window.firstStream.dispatchEvent(new MessageEvent('state', {data:JSON.stringify(frame)}));
    return [document.querySelector('#activity-label').textContent,document.querySelector('#messages').textContent];
  },frames);
  const [,before] = await push([base('first','第一段更新'), base('first','最后一段更新')]);
  assert.match(before,/最初的内容/);
  await messages.getByText('最后一段更新').waitFor();
  const [status] = await push([base('first','临时回复'), {...base('first','等待审批的回复'),
    approvals: [{ id: 'one', kind: 'permissions', reason: 'Bash', choices: ['accept', 'decline'] }] }]);
  assert.equal(status, '等待审批');
  await messages.getByText('等待审批的回复').waitFor();
  await push([base('first','撤销审批'), base('first','旧会话的更新')]);
  await page.click('#sidebar-tab-recent');
  await page.locator('#sidebar-results [data-nav-key="thread-second"]').click();
  await messages.getByText('新会话消息').waitFor();
  await page.waitForTimeout(300);
  assert.doesNotMatch(await messages.innerText(),/旧会话|临时回复|撤销审批/);
  assert.deepEqual(errors,[]);
});

test('长会话中打开切换电脑，先绘制弹窗再加载目录，旧请求不能覆盖新弹窗', { skip: !chrome }, async t => {
  const items = Array.from({length: 480}, (_, i) => ({ turnId: 't1', id: 'answer' + i, kind: 'agentMessage', text: '示例内容 '.repeat(24) + i }));
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'aaaa', title: '当前任务' }], hasTouch: true,
    onStream(threadId, send) { send({ threadId, connection: 'live', active: true, canSend: true, turns: [{ id: 't1', status: 'inProgress' }], items }); },
    async setup(page) { await page.setViewportSize({ width: 360, height: 740 }); }
  });
  await page.locator('#input:enabled').waitFor();
  await page.evaluate(() => {
    window.__moraiRelay = { active: true, getStatus: () => ({ hostId: 'demo', machineName: '小米示例' }),
      fetchOnlineHosts: () => new Promise(resolve => { window.finishDirectory = resolve; }) };
    window.pickerStart = performance.now();
    document.querySelector('#machine-trigger').click();
    window.openedBeforeRequest = !window.finishDirectory && document.querySelector('#sheet').open;
    requestAnimationFrame(() => { window.firstFrame = performance.now() - window.pickerStart; });
  });
  await page.locator('.machine-choice').filter({ hasText: '小米示例' }).waitFor();
  await page.waitForFunction(() => window.finishDirectory && window.firstFrame);
  assert.ok(await page.evaluate(() => window.openedBeforeRequest));
  t.diagnostic('长会话弹窗下一帧 ' + Math.round(await page.evaluate(() => window.firstFrame)) + ' ms');
  await page.click('#sheet-close');
  await page.locator('#thread-log-trigger').evaluate(button => button.click());
  await page.evaluate(() => window.finishDirectory({ hosts: [{hostId: 'old', machineName: '迟到的目录'}] }));
  assert.equal(await page.locator('#sheet-title').innerText(), '对话日志');
  assert.doesNotMatch(await page.locator('#sheet').innerText(), /迟到的目录/);
  assert.deepEqual(errors, []);
});

test('配置模块还在加载时，可单击展开菜单并直接进入末尾的全局日志', { skip: !chrome }, async t => {
  const release = Promise.withResolvers();
  const {page, errors} = await openSidebarFixture(t, {
    threads:[{ id:'aaaa',title:'模拟慢加载' }], hasTouch:true,
    onStream(threadId, send) { send({threadId,connection:'live',canSend:true,turns:[],items:[]}); },
    async setup(page) {
      await page.setViewportSize({width:320,height:568});
      await page.route('**/configuration.js*', async route => { await release.promise; await route.continue(); });
    }
  });
  try {
    await page.locator('#input:enabled').waitFor();
    await page.tap('#settings-trigger');
    await page.tap('#settings-open-full');
    await page.tap('#config-nav-toggle');
    await page.tap('#config-nav a[href="#config-logs"]');
    assert.equal(await page.locator('#config-nav-toggle').getAttribute('aria-expanded'),'false');
  } finally { release.resolve(); }
  await page.locator('#config-log-content .journal-list').waitFor();
  assert.equal(await page.locator('#config-nav-current').innerText(),'全局日志');
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  assert.deepEqual(errors,[]);
});

test('取消验收后保留离开期间的进展，只同步阅读位置，进展不进入故障日志', { skip: !chrome }, async t => {
  let publish, cursor = [], rev = 0;
  const at = Date.now() - 6000;
  const items = [{ id: 'q', turnId: 'one', kind: 'userMessage', text: '检查' }];
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'aaaa', title: '检查项目', resultAt: at }], hasTouch: true,
    capabilities: { taskReview: { checkpoints: true } },
    onStream(threadId, send) {
      publish = () => send({ threadId, connection: 'live', canSend: true, resultAt: at, items,
        turns: [{ id: 'one', status: 'completed', saved: true }], approvals: [], questions: [] });
      publish();
    },
    async setup(page) {
      await page.setViewportSize({ width: 360, height: 720 });
      await page.route('**/api/activity', route => route.fulfill({ json: { machine: { id: 'fixture', name: '测试电脑' },
        agents: [{ id: 'codex', label: 'Codex', threads: [], recent: [{ id: 'aaaa', title: '检查项目', status: 'complete', resultAt: at, updatedAt: at, accepted: true }] }] } }));
      await page.route('**/api/threads/aaaa/review', route => {
        if (route.request().method() === 'POST') {
          const body = route.request().postDataJSON();
          assert.equal(body.accept, undefined);
          cursor = body.cursor;
          rev++;
        }
        return route.fulfill({ json: { rev, cursor, visited: Date.now(), saved: true } });
      });
    }
  });
  await page.locator('#messages').getByText('检查', { exact: true }).waitFor();
  const visibility = value => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, value);
  await visibility(true);
  items.push({ id: 'final', turnId: 'one', kind: 'agentMessage', phase: 'final_answer', text: '完成核对' });
  publish();
  await page.locator('#messages').getByText('完成核对').waitFor();
  await visibility(false);
  const review = page.locator('#quick-tools').getByRole('button', { name: '新进展', exact: true });
  await review.waitFor();
  assert.equal(await page.locator('.topbar #review-trigger').count(), 0);
  assert.match(await review.getAttribute('title'), /新答复/);
  const bounds = await review.boundingBox();
  const log = await page.locator('#thread-log-trigger').boundingBox();
  assert.equal(bounds.height, log.height);
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 360 && bounds.y === log.y);
  await review.tap();
  assert.match(await page.locator('#sheet').innerText(), /新答复/);
  assert.doesNotMatch(await page.locator('#sheet').innerText(),/验收/);
  const saved = page.waitForResponse(r => r.url().endsWith('/aaaa/review') && r.request().method()==='POST');
  await page.getByRole('button', { name: '已查看进展' }).click();
  await saved;
  assert.ok(cursor.length && cursor.every(token => /^[0-9a-f]{24}$/.test(token)));
  assert.equal(await page.locator('#acceptance-trigger,#log-trigger').count(), 0);
  assert.equal(await page.locator('#quick-tools > button').last().getAttribute('id'),'thread-log-trigger');
  await page.click('#settings-trigger');
  await page.click('#settings-open-full');
  await page.fill('#start-filter','断线');
  await page.locator('#start-results').getByText('全局日志').click();
  const logs = page.locator('#config-log-content');
  await logs.locator('.journal-list').waitFor();
  // Headless startup may itself trigger the slow-frame diagnostic.
  await logs.locator('.journal-tabs button').filter({ hasText: '异常' }).click();
  await logs.getByText('暂无匹配记录').waitFor();
  assert.doesNotMatch(await logs.innerText(), /待处理|验收|检查项目|新答复|用户操作|会话进展/);
  await logs.locator('.journal-tabs button').filter({ hasText: '全部' }).click();
  for (const item of await logs.locator('.journal-row').all()) {
    assert.equal(await item.getAttribute('data-type'), 'performance');
    assert.match(await item.innerText(), /弹窗响应较慢/);
  }
  assert.deepEqual(errors, []);
});

test('安卓退出重进时沿用本机的 Codex 终端，刷新连接编号，不会被旧页面挡住', { skip: !chrome }, async t => {
  const streams = [], pins = [], beats = [];
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'aaaa', title: '安卓重连' }], fresh: true, hasTouch: true,
    capabilities: { cdp: true, codexWindowPresence: true, desktopBindings: true, desktopWindowReuse: true, desktopWindowRetry: true },
    onStream(threadId, send) { send({ threadId, cdp: true, connection: 'live', active: false, canSend: true, turns: [], items: [] }); },
    async setup(page) {
      await page.setViewportSize({ width: 360, height: 720 });
      await page.addInitScript(() => {
        window.Capacitor = { getPlatform: () => 'android' };
        localStorage.setItem('morai:client-list:v1:android:fixture', '["codex"]');
        if (!localStorage.getItem('morai:window:v1:fixture:codex')) {
          localStorage.setItem('morai:window:v1:fixture:codex', JSON.stringify({
            device: 'b'.repeat(32), policy: 'fixed', fixed: { id: 'c'.repeat(36), number: '123' }
          }));
        }
      });
      page.on('request', req => {
        const url = new URL(req.url());
        if (url.pathname.endsWith('/stream')) streams.push(Object.fromEntries(url.searchParams));
      });
      await page.route('**/aaaa/window-presence', route => {
        beats.push(route.request().postDataJSON());
        return route.fulfill({ json: { ok: true } });
      });
      await page.route('**/api/control/desktop-windows', route => {
        const body = route.request().postDataJSON();
        if (body.action !== 'bind') return route.fulfill({ json: { windows: [] } });
        pins.push(body);
        // Keep the prior socket live from the host's point of view.
        if (streams.length && body.windowClient !== streams[0].windowClient) return route.fulfill({
          status: 409, json: { code: 'WINDOW_BINDING_CHANGED', error: '另一个连接正在使用这条会话。', retryWindow: true }
        });
        return route.fulfill({ json: { number: '123', mode: 'codex', id: 'c'.repeat(36), temporary: false, thread: 'aaaa' } });
      });
    }
  });
  for (let i = 0; i < 3; i++) {
    if (i) {
      await page.evaluate(() => sessionStorage.clear());
      await page.reload();
    }
    await page.locator('#input:enabled').waitFor();
    for (let j = 0; j < 100 && !beats.some(b => b.stream === streams[i]?.windowStream); j++) {
      await new Promise(ok => setTimeout(ok, 20));
    }
    assert.equal(pins.length, i + 1);
    assert.equal(pins[i].preferred, 'c'.repeat(36));
    assert.equal(pins[i].device, 'b'.repeat(32));
    assert.equal(pins[i].windowClient, streams[0].windowClient);
    assert.equal(streams[i].windowClient, streams[0].windowClient);
    assert.notEqual(streams[i].windowClient, pins[i].device);
    assert.match(streams[i].windowStream, /^[a-f0-9]{32}$/);
    assert.equal(streams[i].windowPlatform, 'android');
    assert(beats.some(b => b.stream === streams[i].windowStream && b.windowClient === pins[i].windowClient));
    assert.equal(await page.locator('.window-picker:visible, #composer-reconnect:visible').count(), 0);
  }
  assert.equal(new Set(streams.map(s => s.windowStream)).size, 3);
  assert.deepEqual(errors, []);
});

test('手机和网页共享同一会话草稿，迟到的修改不覆盖本机输入，发送后同步清空', { skip: !chrome }, async t => {
  const shared = createCodexDrafts(), streams = new Map(), sent = [], aligned = [];
  const threads = ['aaaa', 'bbbb'].map(id => ({ id, title: id, workspace: '项目', workspaceId: 'demo' }));
  let hold;
  async function setup(page, second = false) {
    const pin = (second ? 'b' : 'a').repeat(36);
    await page.route('**/api/control/desktop-windows', route => {
      const body = route.request().postDataJSON();
      return route.fulfill({ json: { thread: second ? 'bbbb' : body.thread, id: pin, mode: 'codex',
        number: second ? '002' : '001', temporary: true } });
    });
    await page.route('**/api/threads/*/activate', route => {
      aligned.push([second, route.request().postDataJSON().focusBound]);
      return route.fulfill({ json: { ok: true } });
    });
    await page.route('**/api/threads/*/draft', async route => {
      const req = route.request(), data = req.postDataJSON();
      assert.ok(req.headers()['x-morai-window-binding']?.endsWith('.' + pin));
      const id = new URL(req.url()).pathname.split('/').at(-2);
      const stream = streams.get(data.stream);
      assert.ok(stream);
      if (hold && second && data.text) await hold.promise;
      const draft = data.text === undefined ? shared.subscribe(id, stream, () => true) : shared.update(id, stream, data);
      await route.fulfill({ json: draft });
    });
    await page.route('**/api/threads/*/send', route => {
      const body = route.request().postDataJSON();
      sent.push(body.text);
      return route.fulfill({ json: { requestId: body.requestId, status: 'confirmed' } });
    });
  }
  const { page, errors } = await openSidebarFixture(t, {
    threads, setup, capabilities: { cdp: true, desktopBindings: true, desktopWindowReuse: true, desktopSingleWindow: true,
      codexWindowPresence: true, codexWindowFocus: true, codexSharedDrafts: true },
    onStream(threadId, send, close, { req, res }) {
      streams.set(new URL(req.url, 'http://localhost').searchParams.get('windowStream'), res);
      send({ threadId, cdp: true, connection: 'live', active: false, canSend: true, turns: [], items: [] });
    }
  });
  const phone = await page.context().browser().newPage({ viewport: { width: 390, height: 840 }, hasTouch: true });
  phone.setDefaultTimeout(6000);
  phone.on('pageerror', e => errors.push(e.message));
  await phone.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture', '["codex"]'));
  await setup(phone, true);
  const wait = (p, text) => p.waitForFunction(value => document.querySelector('#input').value === value, text);
  const saved = page.waitForResponse(r => r.url().endsWith('/draft') && r.request().postDataJSON().text);
  await page.locator('#input:enabled').fill('网页上的草稿');
  await saved;
  await phone.goto(page.url());
  await wait(phone, '网页上的草稿');
  assert.deepEqual(aligned, [[true, false]]);
  await phone.locator('#input').fill('从手机接着写');
  await wait(page, '从手机接着写');
  await phone.reload();
  await wait(phone, '从手机接着写');
  await phone.locator('#input').fill('重连后继续');
  await wait(page, '重连后继续');
  await page.locator('#sidebar-content').getByRole('tab', { name: '最近会话' }).click();
  const select = id => page.locator('button[data-nav-key="thread-' + id + '"]:visible').first().click();
  await select('bbbb');
  await wait(page, '');
  const updated = phone.waitForResponse('**/api/threads/aaaa/draft');
  await phone.locator('#input').fill('手机修改了原会话');
  await updated;
  assert.equal(await page.locator('#input').inputValue(), '');
  await select('aaaa');
  await wait(page, '手机修改了原会话');
  hold = Promise.withResolvers();
  const started = phone.waitForRequest('**/api/threads/aaaa/draft');
  const stale = phone.waitForResponse('**/api/threads/aaaa/draft');
  try {
    await phone.locator('#input').fill('手机同时编辑');
    await started;
    const posted = page.waitForResponse('**/api/threads/aaaa/draft');
    await page.locator('#input').fill('网页同时编辑');
    await posted;
  } finally { hold.resolve(); }
  assert.equal((await (await stale).json()).conflict, true);
  assert.equal(await phone.locator('#input').inputValue(), '手机同时编辑');
  assert.equal(await page.locator('#input').inputValue(), '网页同时编辑');
  // The phone's unsynced input stays protected until the phone edits again.
  await phone.locator('#input').fill('准备发送');
  await wait(page, '准备发送');
  const sentRequest = phone.waitForRequest('**/api/threads/aaaa/send');
  await phone.locator('#send').click();
  await sentRequest;
  await wait(page, '');
  assert.deepEqual(sent, ['准备发送']);
  assert.deepEqual(errors, []);
});

test('手机切换时迟到的桌面草稿不串到其他会话，本机输入优先，编辑回显后只发一次', { skip: !chrome }, async t => {
  const threads = ['aaaa', 'bbbb', 'cccc'].map(id => ({ id, title: id, workspace: '项目', workspaceId: 'demo' }));
  const reads = new Map(), sent = [];
  const { page, errors } = await openSidebarFixture(t, {
    threads, hasTouch: true,
    capabilities: { cdp: true, desktopBindings: true, desktopWindowReuse: true, desktopSingleWindow: true },
    onStream(threadId, send) { send({ threadId, cdp: true, connection: 'live', active: false, canSend: true, turns: [], items: [] }); },
    async setup(page) {
      await page.setViewportSize({ width: 360, height: 720 });
      await page.route('**/api/control/desktop-windows', route => {
        const body = route.request().postDataJSON();
        if (body.action !== 'bind') return route.fulfill({ json: { windows: [] } });
        return route.fulfill({ json: { thread: body.thread, id: 'a'.repeat(36), mode: 'codex', number: '001', temporary: true } });
      });
      await page.route('**/api/control/desktop-draft', route => {
        const { threadId } = route.request().postDataJSON();
        reads.set(threadId, () => route.fulfill({ json: { draft: { token: threadId, text: threadId + ' 桌面', plain: true } } }));
      });
      await page.route('**/api/threads/*/send', route => {
        const body = route.request().postDataJSON();
        sent.push(body);
        return route.fulfill({ json: { requestId: body.requestId, status: 'confirmed' } });
      });
    }
  });
  const input = page.locator('#input:enabled');
  const jump = async id => {
    if (id !== 'aaaa') {
      await page.locator('#thread-trigger').click();
      await page.locator('#sheet').getByRole('tab', { name: '最近会话' }).click();
      await page.locator('#sheet .thread-row').filter({ hasText: id }).click();
    }
    for (let i = 0; i < 100 && !reads.has(id); i++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.ok(reads.has(id), id);
  };
  await jump('aaaa');
  await jump('bbbb');
  await reads.get('aaaa')();
  await input.fill('本机正在编辑');
  await reads.get('bbbb')();
  await page.waitForTimeout(100);
  assert.equal(await input.inputValue(), '本机正在编辑');
  await jump('cccc');
  await reads.get('cccc')();
  await page.waitForFunction(() => document.querySelector('#input').value === 'cccc 桌面', null, { timeout: 3000 });
  assert.deepEqual(sent, []);
  await input.fill('编辑后发送');
  await page.click('#send');
  await page.locator('#feedback', { hasText: '消息已发送' }).waitFor();
  assert.deepEqual(sent.map(body => [body.text, body.draftToken]), [['编辑后发送', 'cccc']]);
  assert.deepEqual(errors, []);
});

test('手机窗口受阻会在输入框自动重连，保留草稿，手动重试不会抢占其他会话', { skip: !chrome }, async t => {
  const threads = ['aaaa', 'bbbb'].map(id => ({ id, title: id, workspace: '项目', workspaceId: 'demo' }));
  const calls = [], streams = [], actions = [];
  let blocked = true, hold;
  const { page, errors } = await openSidebarFixture(t, {
    threads, hasTouch: true,
    capabilities: { cdp: true, desktopBindings: true, desktopWindowReuse: true, desktopWindowRetry: true, codexWindowPresence: true },
    onStream(threadId, send) { send({ threadId, cdp: true, connection: 'live', active: false, canSend: true, turns: [], items: [] }); },
    async setup(page) {
      await page.setViewportSize({ width: 360, height: 720 });
      await page.clock.install();
      page.on('request', req => {
        const url = new URL(req.url());
        if (url.pathname.endsWith('/stream')) streams.push(url);
        if (/\/(?:activate|send|send-draft)$/.test(url.pathname)) actions.push(url.pathname);
      });
      await page.route('**/api/control/desktop-windows', async route => {
        const body = route.request().postDataJSON();
        if (body.action !== 'bind') return route.fulfill({ json: { windows: [] } });
        calls.push(body);
        const wait = hold;
        if (wait && body.followOnly) { wait.started.resolve(); await wait.resume.promise; }
        if (blocked && body.thread === 'aaaa') return route.fulfill({ status: 409, json: {
          code: 'WINDOW_BINDING_CHANGED', error: '电脑窗口里有未发送的草稿。', retryWindow: true
        } });
        return route.fulfill({ json: { thread: body.thread, id: 'a'.repeat(36), mode: 'codex', number: '001', temporary: true } });
      });
    }
  });
  const retry = page.locator('#composer').getByRole('button', { name: '重试连接' });
  const auto = page.locator('#composer-connection-text').filter({ hasText: '将自动重试' });
  const jump = async id => {
    await page.locator('#thread-trigger').click();
    await page.locator('#sheet').getByRole('tab', { name: '最近会话' }).click();
    await page.locator('#sheet .thread-row').filter({ hasText: id }).click();
  };
  await auto.waitFor();
  await retry.waitFor();
  assert(await page.locator('#input').isDisabled());
  assert.equal(await page.locator('.window-picker:visible').count(), 0);
  assert(await page.locator('#composer-connection').evaluate(el => el.scrollWidth <= el.clientWidth));
  if (process.env.MORAI_BIND_SCREEN) await page.screenshot({ path: join(process.env.MORAI_BIND_SCREEN, 'retry.png') });
  assert.equal(streams.at(-1).searchParams.get('view'), 'history');
  assert(!streams.at(-1).searchParams.has('windowClient'));
  blocked = false;
  await page.clock.fastForward(2100);
  await page.locator('#input:enabled').fill('保留手机草稿');
  assert.deepEqual(calls.map(row => [row.thread, !!row.followOnly]), [['aaaa', false], ['aaaa', true]]);
  assert(streams.at(-1).searchParams.has('windowClient'));
  assert.equal(await retry.count(), 0);
  await jump('bbbb');
  await page.waitForFunction(() => document.querySelector('#thread-trigger').textContent.includes('bbbb'));
  blocked = true;
  await jump('aaaa');
  await auto.waitFor();
  assert.equal(await page.locator('#input').inputValue(), '保留手机草稿');
  blocked = false;
  await retry.click();
  await page.locator('#input:enabled').waitFor();
  assert.equal(await page.locator('#input').inputValue(), '保留手机草稿');
  const before = calls.length;
  await page.clock.fastForward(12000);
  assert.equal(calls.length, before);
  blocked = true;
  await jump('aaaa');
  await auto.waitFor();
  hold = { started: Promise.withResolvers(), resume: Promise.withResolvers() };
  t.after(() => hold.resume.resolve());
  await page.clock.fastForward(2100);
  await hold.started.promise;
  assert(await retry.isDisabled());
  await jump('bbbb');
  blocked = false;
  hold.resume.resolve();
  await page.waitForFunction(() => document.querySelector('#thread-trigger').textContent.includes('bbbb'));
  await page.clock.fastForward(31000);
  assert.equal(calls.at(-1).thread, 'bbbb');
  assert.equal(await retry.count(), 0);
  blocked = true;
  await jump('aaaa');
  await auto.waitFor();
  const count = calls.length;
  for (const delay of [2000, 4000, 8000, 15000, 30000, 30000]) {
    const response = page.waitForResponse(res => res.url().endsWith('/desktop-windows') && res.status() === 409);
    await page.clock.fastForward(delay + 100);
    await response;
    await page.locator('#composer-reconnect:enabled').waitFor();
  }
  await page.locator('#composer-connection-text').filter({ hasText: '可手动重试' }).waitFor();
  await page.clock.fastForward(70000);
  assert.equal(calls.length, count + 6);
  assert(calls.slice(count).every(row => row.followOnly && row.thread === 'aaaa'));
  await page.locator('#thread-trigger').click();
  await page.locator('#sheet').getByRole('tab', { name: '最近会话' }).click();
  await page.locator('#sheet').getByRole('button', { name: 'aaaa 的选项' }).click();
  await page.getByText('指定本次打开窗口', { exact: true }).click();
  await page.getByText('仅查看历史消息', { exact: true }).click();
  await page.locator('#notice').filter({ hasText: '仅查看历史消息' }).waitFor();
  assert(await page.locator('#dock').isHidden());
  await page.clock.fastForward(90000);
  assert.equal(calls.length, count + 6);
  assert.deepEqual(actions, []);
  assert.deepEqual(errors, []);
});

test('手机在同一个桌面窗口来回切换三种模式，保留独立草稿和同一个终端身份', { skip: !chrome }, async t => {
  let pin;
  let blocked = true;
  const dialogs = [];
  const binds = [], requests = [];
  const { page, errors } = await openSidebarFixture(t, {
    fresh: true, hasTouch: true, threads: [{ id: 'aaaa', title: '编程', workspaceId: 'demo' }],
    capabilities: { cdp: true, codexWindowFocus: true, desktopBindings: true, desktopSingleWindow: true, desktopDialogs: true,
      desktopWindowReuse: true, desktopWindowRetry: true, chatgptModes: true, remoteControl: true },
    onStream(threadId, send) { send({ threadId, cdp: true, connection: 'live', active: false, canSend: true, turns: [], items: [] }); },
    async setup(page) {
      await page.setViewportSize({ width: 360, height: 720 });
      await page.addInitScript(() => {
        window.Capacitor = { getPlatform: () => 'android' };
        localStorage.setItem('morai:client-list:v1:android:fixture', '["codex","instant","work"]');
      });
      await page.route('**/api/control/desktop-windows', route => {
        const body = route.request().postDataJSON();
        if (body.action === 'list') return route.fulfill({ json: { windows: pin ? [pin] : [] } });
        if (body.action !== 'bind') return route.fulfill({ json: { ok: true } });
        binds.push(body);
        pin = { id: String(binds.length).padStart(36, '0'), number: '023', mode: body.client,
          bound: body.client, mine: true, temporary: true, thread: body.thread, key: 'target' };
        return route.fulfill({ json: pin });
      });
      await page.route('**/api/control/desktop-draft', route => {
        const request = route.request();
        const { client, threadId } = request.postDataJSON();
        assert(request.headers()['x-morai-window-binding']?.endsWith('.' + pin.id));
        assert.equal(client, pin.mode);
        assert.equal(threadId, client === 'codex' ? 'aaaa' : undefined);
        return route.fulfill({ json: { draft: { plain: true, text: client + ' 桌面草稿', token: 'token-' + client } } });
      });
      await page.route('**/api/control/dialog', route => {
        const request = route.request();
        const body = request.postDataJSON();
        if (!blocked || body.client !== 'work') return route.fulfill({ json: { open: false } });
        dialogs.push([request.headers()['x-morai-window-binding'], pin.id, body.action?.kind]);
        if (body.action) {
          blocked = false;
          return route.fulfill({ json: { applied: true } });
        }
        return route.fulfill({ json: { open: true, frame: 'work-intro', width: 270, height: 150,
          image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=' } });
      });
      await page.route('**/api/chatgpt/**', route => {
        const request = route.request();
        const header = request.headers()['x-morai-window-binding'];
        requests.push([header, pin.id]);
        const client = pin.mode;
        if (blocked && client === 'work' && request.method() === 'POST') {
          return route.fulfill({ status: 409, json: { error: '等待处理桌面说明' } });
        }
        const home = { mode: client === 'work' ? 'work' : 'chat', chatMode: client, model: client + ' model' };
        return route.fulfill({ json: request.method() === 'POST' ? home :
          { state: 'ready', source: 'desktop', supportsWork: true, chats: [], home } });
      });
    }
  });
  const menu = page.locator('#settings-client-list');
  const enter = async label => {
    await page.locator('#settings-trigger').click();
    await menu.getByText(label, { exact: true }).click();
    if (label === 'Codex') await page.locator('#thread-trigger:visible').waitFor();
    else await page.locator('.chatgpt-mode-hint').filter({ hasText: label.toLowerCase() + ' model' }).waitFor();
  };
  const chat = page.locator('#chatgpt-input:enabled');
  await page.waitForFunction(() => document.querySelector('#input').value === 'codex 桌面草稿', null, { timeout: 5000 });
  await page.locator('#input:enabled').fill('编程草稿');
  await page.locator('#settings-trigger').click();
  await menu.getByText('Work', { exact: true }).click();
  await page.locator('.desktop-dialog img').tap({ timeout: 7000 });
  await page.locator('.desktop-dialog').waitFor({ state: 'hidden' });
  assert.equal(blocked, false);
  assert.equal(dialogs.filter(row => row[2] === 'tap').length, 1);
  assert.ok(dialogs.every(([header, id]) => header?.startsWith('work.') && header.endsWith('.' + id)));
  await page.waitForFunction(() => document.querySelector('#chatgpt-input').value === 'work 桌面草稿', null, { timeout: 5000 });
  await chat.fill('工作草稿');
  await enter('Instant');
  await page.waitForFunction(() => document.querySelector('#chatgpt-input').value === 'instant 桌面草稿', null, { timeout: 5000 });
  await chat.fill('即时草稿');
  await enter('Work');
  assert.equal(await chat.inputValue(), '工作草稿');
  await enter('Codex');
  assert.equal(await page.locator('#input:enabled').inputValue(), '编程草稿');
  await page.locator('#settings-trigger').click();
  await menu.getByRole('button', { name: 'Work 窗口绑定' }).click();
  await page.locator('.window-picker .window-choice').first().waitFor();
  assert.equal(await page.locator('.window-picker:visible').getByText('新建专属窗口').isVisible(), false);
  assert.deepEqual(binds.map(body => body.client), ['codex', 'work', 'instant', 'work', 'codex']);
  assert(binds.every(body => body.key === 'auto' && body.singleWindow && body.device === binds[0].device &&
    body.windowClient === binds[0].windowClient && body.windowClient !== body.device));
  assert(requests.length >= 6 && requests.every(([header, id]) => header?.endsWith('.' + id)));
  assert.deepEqual(errors, []);
});

test('窗口绑定在手机默认自动连接，手动选择三个客户端，支持临时指定、定位和刷新恢复', { skip: !chrome }, async t => {
  const threads = ['aaaa', 'bbbb'].map(id => ({ id, title: id, workspace: '项目', workspaceId: 'demo' }));
  const bindings = [], calls = [], targets = [], focus = [];
  const { page, errors } = await openSidebarFixture(t, {
    fresh: true, hasTouch: true, threads, capabilities: { cdp: true, codexWindowFocus: true, desktopBindings: true, chatgptModes: true, remoteControl: true },
    onStream(threadId, send) { send({ threadId, cdp: true, connection: 'live', active: false, canSend: true, turns: [], items: [] }); },
    async setup(page) {
      await page.setViewportSize({ width: 360, height: 720 });
      await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture', '["codex","instant","work"]'));
      await page.route('**/api/control/desktop-windows', route => {
        const body = route.request().postDataJSON();
        calls.push(body);
        const waiting = { key: 'blocked', number: '001', title: '保留草稿', mode: 'codex', reason: '有未发送的草稿', visible: true };
        const available = { key: 'free', number: '002', title: '空闲项目', mode: 'codex', thread: 'aaaa', visible: false, focused: false };
        if (body.action === 'list') return route.fulfill({ json: { windows: [waiting, available,
          ...bindings.map(row => ({ ...row, mine: row.mode === body.client, bound: row.mode }))] } });
        if (body.action === 'bind') {
          const next = { id: String(bindings.length + 1).padStart(36, '0'), key: body.key, mode: body.client, thread: body.thread || (body.client === 'codex' ? 'aaaa' : undefined),
            number: body.key === 'free' ? '002' : '10' + bindings.length, temporary: body.temporary, dedicated: body.key === 'new' };
          bindings.push(next);
          return route.fulfill({ json: next });
        }
        if (body.action === 'resume') return route.fulfill({ json: bindings.find(x => x.id === body.id) });
        return route.fulfill({ json: { ok: true } });
      });
      await page.route('**/api/threads/*/activate', route => {
        focus.push([route.request().headers()['x-morai-window-binding'],route.request().postDataJSON()]);
        return route.fulfill({ json: { ok: true } });
      });
      await page.route('**/api/chatgpt/**', route => {
        const req = route.request();
        const header = req.headers()['x-morai-window-binding'];
        const client = header?.split('.')[0];
        const home = { mode: client === 'work' ? 'work' : 'chat', chatMode: client, effort: client === 'work' ? 'high' : 'none', model: client + ' model' };
        if (req.method() === 'POST') {
          targets.push([header,req.postDataJSON().mode]);
          return route.fulfill({ json: home });
        }
        return route.fulfill({ json: { state: 'ready', source: 'desktop', supportsWork: true, chats: [], home } });
      });
    }
  });
  const menu = page.locator('#settings-client-list');
  const ready = label => page.locator('.chatgpt-mode-hint').filter({
    hasText: label === 'Instant' ? /Instant.*instant model/ : /Work.*work model/
  }).waitFor();
  const enter = async label => {
    await page.locator('#settings-trigger').click();
    await menu.getByText(label, { exact: true }).click();
    // Both clients share an input. The previous one can still be enabled
    // while the desktop confirms the new renderer.
    if (label === 'Codex') await page.locator('#thread-trigger:visible').waitFor();
    else await ready(label);
  };
  const picker = page.locator('.window-picker:visible');
  await page.locator('#input:enabled').waitFor();
  assert.equal(await picker.count(), 0);
  assert.equal(bindings[0].key, 'free');
  const manual = async label => {
    await page.locator('#settings-trigger').click();
    await menu.getByRole('button', { name: label + ' 窗口绑定' }).click();
  };
  await manual('Codex');
  await picker.getByText('空闲项目').first().waitFor();
  assert(await picker.locator('.window-choice-main').filter({ hasText: '保留草稿' }).isDisabled());
  assert(await picker.evaluate(el=>el.scrollWidth <= el.clientWidth));
  if (process.env.MORAI_BIND_SCREEN) await page.screenshot({ path: join(process.env.MORAI_BIND_SCREEN, 'windows.png') });
  await picker.getByRole('button', { name: '定位窗口 #002' }).first().click();
  await picker.getByText('已置顶窗口 #002').waitFor();
  await picker.getByText('新建专属窗口').click();
  // Chromium can still report the underlying input as enabled while the
  // modal is closing. Wait for it to accept real focus before typing.
  await picker.waitFor({ state: 'hidden' });
  await page.locator('#input:enabled').fill('我的草稿');
  assert.equal(await page.locator('#input').inputValue(), '我的草稿');
  await page.waitForFunction(() => document.querySelector('#thread-trigger')?.textContent.includes('aaaa'));
  await manual('Work');
  await picker.getByText('新建专属窗口').click();
  await ready('Work');
  await page.locator('#chatgpt-input:enabled').fill('Work 保留');
  await enter('Instant');
  assert.equal(await picker.count(), 0);
  await page.locator('#chatgpt-input:enabled').fill('Instant 保留');
  await enter('Work');
  await page.locator('#chatgpt-input:enabled').waitFor();
  assert.equal(await page.locator('#chatgpt-input').inputValue(), 'Work 保留');
  await enter('Codex');
  await page.locator('#input:enabled').waitFor();
  assert.equal(await page.locator('#input').inputValue(), '我的草稿');
  assert.deepEqual(targets.map(([h, mode])=>[h?.split('.')[0],mode]), [['work','work'],['instant','instant'],['work','work']]);
  await page.locator('#thread-trigger').click();
  await page.locator('#sheet').getByRole('tab', { name:'最近会话' }).click();
  await page.locator('#sheet').getByRole('button',{name:'bbbb 的选项'}).click();
  await page.getByText('指定本次打开窗口',{exact:true}).click();
  await picker.getByText('在新窗口打开',{exact:true}).click();
  await page.waitForFunction(() => document.querySelector('#thread-trigger').textContent.includes('bbbb'));
  await page.locator('#thread-trigger').click();
  await page.locator('#sheet .thread-row').filter({hasText:'aaaa'}).click();
  await page.waitForFunction(() => document.querySelector('#thread-trigger').textContent.includes('aaaa'));
  assert.deepEqual(bindings.map(row=>[row.mode,row.temporary]),[['codex',true],['codex',false],['work',false],['instant',true],['codex',true]]);
  assert.ok(calls.some(c=>c.action==='release'&&c.id===bindings[4].id));
  assert.ok(focus.some(([h])=>h?.endsWith(bindings[1].id)));
  await page.locator('#input').fill('');
  await page.reload();
  await page.locator('#input:enabled').waitFor();
  assert.equal(calls.at(-1).action,'resume');
  assert.equal(calls.at(-1).id,bindings[1].id);
  assert.equal(await picker.count(),0);
  assert.deepEqual(errors, []);
});

test('删除当前会话关闭选择器并切换到剩余默认项，忽略旧列表，删除其他会话不跳转', { skip: !chrome }, async t => {
  const threads = ['first', 'other', 'running'].map(id => ({ id, title: id, workspace: '项目', workspaceId: 'demo' }));
  const streams = [];
  const { page, errors } = await openSidebarFixture(t, {
    threads,
    onStream(threadId, publish) {
      streams.push(threadId);
      publish({ threadId, connection: 'live', active: false, canSend: true, turns: [], items: [] });
    },
    async setup(page) {
      await page.route('**/api/threads/*/delete', route => {
        const id = route.request().url().split('/').at(-2);
        const remaining = threads.filter(row => row.id !== id);
        // One old native sidebar row remains even though the archive succeeded.
        const rows = id === 'first' ? [threads[0], ...remaining.map(row => ({ ...row, running: row.id === 'running' }))] : remaining;
        threads.splice(0, threads.length, ...remaining);
        return route.fulfill({ json: { ok: true, deleted: id, threads: rows, workspaces: [] } });
      });
    }
  });
  const remove = async id => {
    await page.locator('#sidebar-content').getByRole('tab', { name: '最近会话' }).click();
    await page.getByRole('button', { name: id + ' 的选项', exact: true }).first().click();
    await page.getByRole('button', { name: '删除对话', exact: true }).click();
    await page.getByRole('button', { name: '确认删除', exact: true }).click();
    await page.locator('.confirm-delete-actions').waitFor({ state: 'hidden' });
  };
  await page.waitForFunction(() => location.search.includes('thread=first'));
  await remove('first');
  await page.waitForFunction(() => location.search.includes('thread=running'));
  assert.equal(await page.locator('#sheet').isVisible(), false);
  await page.fill('#input', '保留这份草稿');
  await remove('other');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#input'), '保留这份草稿');
  assert.deepEqual(streams, ['first', 'running']);
  await remove('running');
  await page.waitForFunction(() => !new URL(location.href).searchParams.has('thread'));
  assert.deepEqual(errors, []);
});

test('Instant 删除后不跟随 Work 或旧列表，其他客户端的草稿阻止安卓自动刷新', { skip: !chrome }, async t => {
  const rows = ['工作', '原对话', '可用对话'].map((title, i) =>
    ({ title, id: '11111111-2222-3333-4444-55555555555' + i, work: i === 0 }));
  const deletes = [];
  const { page, errors } = await openSidebarFixture(t, {
    fresh: true, capabilities: { chatgptModes: true, remoteControl: true },
    async setup(page) {
      await page.clock.install();
      await page.addInitScript(() => {
        localStorage.setItem('morai:client-list:v1:browser:fixture', '["instant","work"]');
        window.updates = [];
        window.moraiPages = { postMessage(command) { window.updates.push(command); } };
      });
      page.on('dialog', dialog => dialog.accept());
      await page.route('**/api/chatgpt/**', route => {
        const path = new URL(route.request().url()).pathname;
        const data = json => route.fulfill({ json });
        if (path.endsWith('/delete')) { deletes.push(path.split('/').at(-2)); return data({ ok: true }); }
        if (path.endsWith('/chats')) return data({ state: 'ready', source: 'desktop', supportsWork: true,
          chats: rows, desktopThreadId: rows[0].id, home: { mode: 'work', chatMode: 'work' } });
        if (path.endsWith('/model')) {
          const { id, mode } = route.request().postDataJSON();
          return data({ id, mode: mode === 'work' ? 'work' : 'chat', chatMode: mode, model: mode });
        }
        const row = rows.find(r => path.endsWith(r.id));
        return data({ ...row, ready: true, messages: [], mode: 'chat', chatMode: 'instant', model: 'instant' });
      });
    }
  });
  const sidebar = page.locator('#chatgpt-sidebar-content');
  await page.locator('#chatgpt-input:enabled').fill('Instant 未发送');
  await page.locator('#settings-trigger').click();
  await page.locator('#settings-client-list').getByText('Work', { exact: true }).click();
  await page.locator('.chatgpt-mode-hint').filter({ hasText: /Work.*work/ }).waitFor();
  await page.evaluate(() => {
    document.activeElement.blur();
    window.moraiPages.onmessage({ data: '{"main":true,"pending":"0.1.99-20270101"}' });
  });
  await page.clock.fastForward(6500);
  assert.equal(await page.evaluate(() => window.updates.includes('apply')), false);
  await page.locator('#settings-trigger').click();
  await page.locator('#settings-client-list').getByText('Instant', { exact: true }).click();
  await page.locator('.chatgpt-mode-hint').filter({ hasText: /Instant.*instant/ }).waitFor();
  assert.equal(await page.inputValue('#chatgpt-input'), 'Instant 未发送');
  await sidebar.getByText('原对话').click();
  await page.waitForFunction(() => location.search.includes('5551'));
  await sidebar.getByLabel('原对话 的选项').click();
  await page.getByRole('button', { name: '删除对话', exact: true }).click();
  await page.waitForFunction(() => location.search.includes('5552'));
  assert.equal(await sidebar.getByText('原对话').count(), 0);
  assert.equal(await sidebar.getByText('工作', { exact: true }).count(), 0);
  assert.deepEqual(deletes, [rows[1].id]);
  assert.deepEqual(errors, []);
});

test('安卓前台自动检查，公网和直连等待草稿与任务结束再自动启用，旧直连等待回主页', { skip: !chrome }, async t => {
  let publish;
  const state = { threadId: 'demo', connection: 'live', active: false, canSend: true, turns: [], items: [] };
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'demo', title: '测试' }],
    onStream(id, send) { publish = send; send(state); },
    async setup(page) {
      await page.clock.install();
      await page.addInitScript(() => {
        window.messages = [];
        window.moraiPages = { postMessage(command) {
          window.messages.push(command);
          if (command === 'periodic') queueMicrotask(() => this.onmessage({ data: '{"checking":true,"main":false}' }));
        } };
      });
    }
  });
  const deliver = (main, canApply) => page.evaluate(({ main, canApply }) => window.moraiPages.onmessage({
    data: JSON.stringify({ pending: '0.1.99-20270101', main, canApply })
  }), { main, canApply });
  const applied = () => page.evaluate(() => window.messages.filter(x => x === 'apply').length);
  await page.locator('#input:enabled').fill('保留草稿');
  await page.locator('#input').blur();
  await page.clock.fastForward(1200);
  assert(await page.evaluate(() => ['periodic','ready','status'].every(x => window.messages.includes(x))));
  await deliver(false, true);
  await page.clock.fastForward(6000);
  assert.equal(await applied(), 0);
  await page.fill('#input', '');
  await page.locator('#input').blur();
  publish({ ...state, active: true });
  await page.waitForTimeout(130);
  await deliver(false, true);
  await page.clock.fastForward(6000);
  assert.equal(await applied(), 0);
  publish(state);
  await page.waitForTimeout(130);
  await deliver(false, false);
  await page.clock.fastForward(6000);
  assert.equal(await applied(), 0);
  await deliver(false, true);
  await page.clock.fastForward(6000);
  assert.equal(await applied(), 1);
  await deliver(true, false);
  await page.clock.fastForward(6000);
  assert.equal(await applied(), 2);
  assert.deepEqual(errors, []);
});

test('手机进程管理在重启被拒、列表暂时断开和主进程切换后自动刷新，只确认一次', { skip: !chrome }, async t => {
  const posts = [];
  let reads = 0, prompt;
  const { page, errors } = await openSidebarFixture(t, {
    capabilities: { cdp: true, processManagement: true },
    async setup(page) {
      await page.setViewportSize({ width: 390, height: 810 });
      await page.route('**/api/control/processes', route => {
        if (route.request().method() === 'POST') {
          const data = route.request().postDataJSON();
          posts.push(data);
          if (posts.length === 1) return route.fulfill({ status: 409, json: { error: '已停止重启。Instant #abcd 有未发送的草稿。' } });
          if (data.action === 'prepare') return route.fulfill({ json: { token: 'ticket', action: 'restart',
            windowCount: 5, modes: { codex: 2, work: 2, instant: 1 } } });
          return route.fulfill({ status: 202, json: { job: 'new', state: 'working' } });
        }
        const app = { id: 'codex', label: 'Codex', pid: 111, clients: 0, cdp: true, restartAll: true,
          windows: ['codex', 'codex', 'work', 'work', 'instant'].map((mode, i) =>
            ({ mode, number: i === 4 ? 'abcd' : 'abcd' + i, draft: i === 4 && !posts.length, chatgptMode: i > 1 })) };
        if (posts.length === 1 && !reads++) return route.fulfill({ status: 503, json: { error: '暂时无法查询' } });
        if (posts.length === 3) {
          const n = ++reads;
          Object.assign(app, { job: 'new', state: n === 3 ? 'working' : 'connected', phase: 'quitting',
            pid: n === 3 ? undefined : n === 4 ? 111 : 222, cdp: n !== 3, windows: n === 3 ? [] : [{ number: 'new' + n }] });
        }
        return route.fulfill({ json: { webPid: 2, apps: [app] } });
      });
    }
  });
  await page.click('#settings-trigger');
  await page.click('#desktop-connections');
  const list = page.locator('.process-list'), notice = list.locator('.process-result');
  const restart = list.getByRole('button', { name: '关闭全部窗口并重启' });
  await restart.click();
  await list.getByText('暂时无法查询').waitFor();
  await list.getByText(/有草稿/).waitFor({ state: 'hidden' });
  assert.match(await notice.innerText(), /Instant #abcd 有未发送的草稿/);
  assert.equal(posts.length, 1);
  assert.equal(await list.locator('.process-window').count(), 5);
  page.once('dialog', d => { prompt = d.message(); return d.accept(); });
  await restart.click();
  await notice.getByText(/正在等待 Codex 退出/).waitFor();
  assert.match(prompt, /Codex × 2 · Work × 2 · Instant × 1/);
  assert.deepEqual(posts.at(-1), { action: 'run', id: 'codex', token: 'ticket', confirm: true, includeChatgpt: true });
  await list.getByText(/窗口 #new4/).waitFor();
  assert.match(await notice.innerText(), /正在核对/);
  await notice.getByText(/已核实仅保留 1 个窗口/).waitFor();
  assert.match(await list.innerText(), /主进程 PID 222/);
  assert.equal(await list.locator('.process-window').count(), 1);
  assert.equal(posts.length, 3);
  assert.deepEqual(errors, []);
});

test('网页空闲五分钟后释放窗口，草稿只报告是否存在，恢复操作立即生效', { skip: !chrome }, async t => {
  const reports = [];
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'topic', title: '会话' }],
    capabilities: { cdp: true, codexWindowPresence: true },
    onStream(id, send) { send({ cdp: true, threadId: id, connection: 'live', canSend: true, turns: [], items: [] }); },
    async setup(page) {
      await page.clock.install();
      // Keep the stream alive while advancing the page clock. A 35s
      // silence would start a new subscription and reset its idle timer.
      await page.addInitScript(() => {
        window.EventSource = class extends EventSource {
          constructor(...args) {
            super(...args);
            if (this.url.includes('/topic/stream')) window.heartbeat = () => this.dispatchEvent(new Event('heartbeat'));
          }
        };
      });
      await page.route('**/topic/window-presence', route => {
        reports.push(route.request().postDataJSON());
        return route.fulfill({ json: { ok: true } });
      });
    }
  });
  const report = (matches = () => true) => page.waitForResponse(r =>
    r.url().endsWith('/topic/window-presence') && matches(r.request().postDataJSON()));
  async function idle() {
    for (let i = 0; i < 16; i++) {
      await page.evaluate(() => window.heartbeat());
      await page.clock.fastForward(20_000);
    }
  }
  await page.locator('#input:enabled').waitFor();
  if (!reports.length) await report();
  await Promise.all([report(r => r.draft), page.fill('#input', '不外传的草稿')]);
  assert.equal(reports.at(-1).draft, true);
  await Promise.all([report(r => r.draft && r.idleMs >= 300_000), idle()]);
  assert.equal(reports.at(-1).state, 'online');
  assert.ok(reports.at(-1).idleMs >= 300_000);
  assert.ok(!JSON.stringify(reports).includes('不外传的草稿'));
  await Promise.all([report(r => !r.draft), page.fill('#input', '')]);
  assert.equal(reports.at(-1).draft, false);
  await Promise.all([report(r => r.state === 'inactive'), idle()]);
  assert.equal(reports.at(-1).state, 'inactive');
  await Promise.all([report(r => r.state === 'online'), page.click('#input')]);
  assert.equal(reports.at(-1).state, 'online');
  assert.ok(reports.at(-1).idleMs < 1000);
  assert.deepEqual(errors, []);
});

test('网页进程管理按端口和窗口展示接入端，刷新续期，强关后需手动重试', { skip: !chrome }, async t => {
  const activations = [], streams = [], presence = [], posts = [];
  const live = { cdp: true, threadId: 'topic', connection: 'live', turns: [], items: [] };
  let update;
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'topic', title: '会话' }],
    capabilities: { cdp: true, codexWindowPresence: true, processManagement: true },
    onStream(id, send) { update = send; send(live); },
    async setup(page) {
      page.on('request', req => {
        const { pathname, searchParams } = new URL(req.url());
        if (pathname === '/api/threads/topic/stream') streams.push(Object.fromEntries(searchParams));
      });
      await page.route('**/topic/window-presence', route => {
        presence.push(route.request().postDataJSON());
        return route.fulfill({ json: { ok: true } });
      });
      await page.route('**/topic/activate', route => {
        activations.push(route.request().postDataJSON());
        update(live);
        return route.fulfill({ json: { ok: true } });
      });
      await page.route('**/api/control/processes', route => {
        if (route.request().method() === 'POST') {
          posts.push(route.request().postDataJSON());
          update({ ...live, connection: 'history', activation: 'available', windowClosed: true });
          return route.fulfill({ json: { closing: true } });
        }
        const match = route.request().headers()['x-morai-window-client'] === streams.at(-1)?.windowClient;
        return route.fulfill({ json: { webPid: 2, webPort: 8787, currentClient: match ? 'tab' : undefined, apps: [{
          id: 'codex', label: 'Codex', pid: 111, clients: 2, cdp: true, cdpPort: 9345, windowsOnly: true,
          windows: posts.length ? [] : [{ number: '1234abcd', rendererPid: 222, title: '会话', forceKey: 'one', connected: true,
            viewers: 2, last: true, running: true, draft: true, bindings: [
              { tag: 'tab', platform: 'desktop-web', port: 8787, via: 'direct', state: 'online' },
              { tag: 'phone', platform: 'android', device: '测试手机', port: 8787, via: 'relay', state: 'background' }
            ] }]
        }] } });
      });
    }
  });
  const report = state => page.waitForResponse(r => r.url().endsWith('/topic/window-presence') &&
    r.request().postDataJSON().state === state);
  const waitUntil = async check => {
    for (let i = 0; i < 60 && !check(); i++) await page.waitForTimeout(40);
    assert.ok(check());
  };
  await waitUntil(() => presence.length);
  assert.equal(streams[0].windowPlatform, 'desktop-web');
  assert.match(streams[0].windowStream, /^[a-f0-9]{32}$/);
  assert.equal(presence[0].stream, streams[0].windowStream);
  assert.equal(presence[0].state, 'online');
  for (const hidden of [true, false]) {
    await Promise.all([report(hidden ? 'background' : 'online'), page.evaluate(value => {
      Object.defineProperty(document, 'hidden', { value, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden)]);
    assert.equal(presence.at(-1).state, hidden ? 'background' : 'online');
  }
  await Promise.all([report('offline'), page.evaluate(() => window.dispatchEvent(new Event('offline')))]);
  assert.equal(presence.at(-1).state, 'offline');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitUntil(() => streams.length === 2);
  assert.equal(streams[1].windowClient, streams[0].windowClient);
  assert.notEqual(streams[1].windowStream, streams[0].windowStream);
  await page.reload();
  await waitUntil(() => streams.length === 3);
  assert.notEqual(streams[2].windowClient, streams[0].windowClient);
  assert.equal(await page.locator('#process-trigger').count(), 0);
  await page.click('#settings-trigger');
  const processItem = page.locator('#settings-menu #desktop-connections');
  assert.equal(await processItem.innerText(), '进程管理');
  await processItem.click();
  const list = page.locator('.process-list'), force = list.getByRole('button', { name: '强制关闭' });
  await force.waitFor();
  assert.match(await list.innerText(), /主进程 PID 111 · CDP 已连接 :9345/);
  assert.match(await list.innerText(), /渲染 PID 222/);
  assert.match(await list.innerText(), /窗口 #1234abcd/);
  assert.match(await list.innerText(), /本页 · 电脑网页 #tab · 直连 :8787/);
  assert.match(await list.innerText(), /测试手机 · 安卓应用 #phone · 中继 :8787/);
  assert.equal(await list.getByRole('button', { name: '重启' }).count(), 0);
  page.once('dialog', dialog => dialog.dismiss());
  await force.click();
  assert.deepEqual(posts, []);
  let warning;
  page.once('dialog', dialog => { warning = dialog.message(); return dialog.accept(); });
  await force.click();
  await force.waitFor({ state: 'hidden' });
  assert.match(warning, /#1234abcd.*会话[\s\S]*2 个客户端[\s\S]*最后一个窗口[\s\S]*草稿/);
  assert.deepEqual(posts, [{ action: 'force-close-window', key: 'one', confirm: true }]);
  await page.keyboard.press('Escape');
  await page.locator('#composer-connection-text').filter({ hasText: '窗口已关闭' }).waitFor();
  assert.deepEqual(activations, []);
  await page.click('#composer-reconnect');
  await waitUntil(() => activations.length);
  assert.equal(activations[0].reopenWindow, true);
  assert.deepEqual(errors, []);
});

test('初次连接按步骤选择客户端和推荐项，保留未选项与锁定项，再进入会话列表', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t, { fresh: true, hasTouch: true, async setup(page) {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.route('**/api/configuration', route => route.fulfill({ status: 401, json: { error: '需要管理解锁' } }));
    await page.addInitScript(() => {
      window.moraiFileSaver = {};
      localStorage.setItem('morai:quick-locks:v1:android', '["theme"]');
      localStorage.setItem('morai:theme', 'dark');
    });
  } });
  const read = key => page.evaluate(name => localStorage.getItem('morai:' + name), key);
  await page.tap('#welcome-start');
  assert.equal(await page.isDisabled('#start-next'), true);
  await page.tap('#start-clients');
  await page.locator('.client-options input').check();
  await page.tap('.client-actions .primary');
  await page.tap('#start-next');
  const choices = page.locator('#start-recommendations');
  await choices.waitFor();
  assert.equal(await choices.locator('[value=theme]').isDisabled(), true);
  await choices.locator('[value=voice-layout]').uncheck();
  assert.equal(await read('voice-trigger'), null);
  await page.tap('#start-prev');
  await page.tap('#start-next');
  assert.equal(await choices.locator('[value=voice-layout]').isChecked(), false);
  await page.tap('#start-optional summary');
  await page.tap('[data-start-target="speech"]');
  await page.locator('#config-login').waitFor();
  assert.equal(await page.locator('#config-advanced').evaluate(el => el.open), true);
  await page.tap('#config-nav-toggle');
  await page.tap('#config-nav a[href="#config-start"]');
  assert.equal(await choices.locator('[value=voice-layout]').isChecked(), false);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.tap('#start-next');
  assert.equal(await read('theme'), 'dark');
  assert.equal(await read('voice-layout'), null);
  assert.equal(await read('voice-trigger'), 'hold');
  assert.equal(await read('send-behavior'), 'immediate');
  assert.equal(await read('auto-speak'), null);
  assert.equal(await read('translate-enabled'), null);
  await page.tap('#start-next');
  await page.locator('#sheet.thread-picker').waitFor();
  await page.reload();
  await page.locator('#thread-trigger:enabled').waitFor();
  assert.equal(await page.isVisible('#welcome-guide'), false);
  await page.tap('#settings-trigger');
  await page.tap('#settings-open-full');
  await page.tap('#start-replay button');
  await page.tap('#start-skip');
  await page.fill('#start-filter', '字号');
  await page.click('#start-results button');
  await page.locator('#config-text-scale').waitFor();
  assert.deepEqual(errors, []);
});

test('侧栏电脑操作在最窄、默认及宽屏下保持两列，按钮和图标等大，文字不越界', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'demo', title: '项目' }], capabilities: { cdp: true, remoteControl: true },
    onStream(threadId, publish) {
      publish({ threadId, connection: 'live', active: false, canSend: true, approvals: [], questions: [],
        turns: [], items: [], historyCursor: null });
    }
  });
  const footer = page.locator('.sidebar-footer');
  assert.deepEqual(await page.locator('#sidebar-content .sidebar-tools').evaluate(tools =>
    [...tools.children].slice(0, 4).map(el => el.classList[0])),
  ['search-row', 'thread-tabs', 'search-scopes', 'thread-create-actions']);
  assert.equal(await page.locator('#sidebar-content .sidebar-tools + .desktop-actions').count(), 1);
  await footer.locator('button').nth(3).waitFor({ state: 'attached' });
  assert.equal(await footer.isVisible(), false);
  await page.locator('#sidebar-content .desktop-actions summary').click();
  await footer.locator('button').nth(3).waitFor();
  for (const width of [224, 292, 376, 520]) {
    await page.locator('.shell.with-sidebar').evaluate((el, w) => el.style.setProperty('--sidebar-width', w + 'px'), width);
    const boxes = await footer.locator('button').evaluateAll(buttons => buttons.map(button => {
      const { x, y, right, width, height } = button.getBoundingClientRect();
      const svg = button.querySelector('svg');
      const icon = svg.getBoundingClientRect();
      const label = [...button.querySelectorAll('span')].find(span => span.offsetWidth);
      const text = label.getBoundingClientRect();
      return { x, y, width, height, label: label.innerText, size: [getComputedStyle(svg).width, getComputedStyle(svg).height],
        fits: icon.left > x && text.left > icon.right && text.right < right && button.scrollWidth <= button.clientWidth };
    }));
    assert.equal(new Set(boxes.map(b => b.x)).size, 2);
    assert.equal(new Set(boxes.map(b => b.y)).size, 2);
    assert.equal(boxes[1].label, width < 304 ? '同步会话' : '同步电脑当前会话');
    for (const box of boxes) {
      assert.ok(box.size.every(side => Math.abs(parseFloat(side) - 16) < 0.1));
      assert.ok(box.fits && Math.abs(box.width - boxes[0].width) < 1 && box.height === boxes[0].height, JSON.stringify(box));
    }
  }
  assert.deepEqual(errors, []);
});

test('助手回复中的本机地址可直接打开或核对后公网分享，普通网站、用户消息不显示操作', { skip: !chrome }, async t => {
  const posts = [];
  let relay = true;
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'demo', title: '项目' }],
    onStream(threadId, publish) {
      publish({ threadId, connection: 'live', active: false, canSend: true, approvals: [], questions: [],
        turns: [{ id: 'a', status: 'completed', saved: true }], historyCursor: null, items: [
          { id: 'u', turnId: 'a', kind: 'userMessage', text: '访问 http://localhost:8000' },
          { id: 'r', turnId: 'a', kind: 'agentMessage', text:
            '打开 http://localhost:5173/ui?a=1&b=2。也可以用 `127.0.0.1:8080` 或 [首页](http://localhost:3000/)。\n\n' +
            'localhost:9000，https://example.org/ [localhost:4000](https://example.org/)\n\n```\nLocal: http://localhost:6000\n```' },
          { id: 's', turnId: 'a', kind: 'agentMessage', text: '预览', html: '<p><a href="http://localhost:9999/">预览</a></p>' }
        ] });
    },
    async setup(page) {
      await page.route('**/api/share-links', route => route.fulfill({ json: { relay, lan: true, links: [] } }));
      await page.route('**/api/workspace-web/port', route => {
        const data = route.request().postDataJSON();
        posts.push(data);
        return route.fulfill({ json: data.mode === 'share' ?
          { id: 'test', url: 'https://example.org/share.html#test', title: '网站', scope: 'relay', expiresAt: Date.now() + 60000 } :
          { id: 'preview', url: new URL(route.request().url()).origin + '/.morai-open/preview' } });
      });
      await page.context().route('**/.morai-open/preview', route => route.fulfill({ body: 'ok' }));
    }
  });
  const buttons = page.locator('#messages .local-web-actions');
  // The HTML reply can paint before the preceding Markdown batch.
  await buttons.nth(5).waitFor({ state: 'attached' });
  assert.deepEqual(await buttons.evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label'))),
    ['localhost:5173/ui?a=1&b=2', 'localhost:8080/', 'localhost:3000/', 'localhost:9000/', 'localhost:6000/', 'localhost:9999/']);
  assert.equal(await page.locator('#messages :is(.userMessage, a, code, pre) .local-web-actions').count(), 0);
  assert.deepEqual(posts, []);
  const popup = page.waitForEvent('popup');
  await buttons.nth(1).getByText('打开网页').click();
  await (await popup).close();
  assert.deepEqual(posts.shift(), { mode: 'lan', port: 8080, path: '/' });
  await page.getByText('停止调试', { exact: true }).click();
  await page.evaluate(() => {
    window.moraiWorkspaceWeb = { postMessage(json) {
      const { action, url } = JSON.parse(json);
      if (action === 'listen') this.onmessage({ data: JSON.stringify({ action: 'listening', id: 12345 }) });
      if (action === 'show') window.openedProject = url;
    } };
  });
  await buttons.nth(2).getByText('打开网页').click();
  await page.waitForFunction(() => window.openedProject?.endsWith('/.morai-open/preview'));
  assert.deepEqual(posts.shift(), { mode: 'android', phonePort: 12345, port: 3000, path: '/' });
  await page.getByText('停止调试', { exact: true }).click();
  await buttons.first().getByText('公网分享').click();
  const editor = page.getByRole('dialog', { name: '公网分享' });
  assert.equal(await editor.getByLabel('网页端口').inputValue(), '5173');
  assert.equal(await editor.getByLabel('打开路径').inputValue(), '/ui?a=1&b=2');
  await editor.getByLabel(/转发.*后端/).fill('8080');
  assert.deepEqual(posts, []);
  await editor.getByText('创建分享链接').click();
  await editor.getByLabel('分享地址').waitFor();
  assert.deepEqual(posts.shift(), { mode: 'share', port: 5173, path: '/ui?a=1&b=2', apiPort: 8080, scope: 'relay', minutes: 60 });
  await editor.getByText('关闭', { exact: true }).click();
  relay = false;
  await buttons.last().getByText('公网分享').click();
  await editor.getByText(/请在电脑端.*中继服务/).waitFor();
  assert.ok(await editor.getByText('创建分享链接').isDisabled());
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

test('我的分享在没有会话时可粘贴本机地址、填写端口并立即显示新链接', { skip: !chrome }, async t => {
  const links = [], requests = [];
  const { page, errors } = await openSidebarFixture(t, { async setup(page) {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.route('**/api/share-links', route => route.fulfill({ json: { relay: true, lan: true, management: true, links } }));
    await page.route('**/api/workspace-web/port', route => {
      const data = route.request().postDataJSON();
      requests.push(data);
      links.push({ id: 'demo', title: data.title, scope: data.scope, kind: 'site', state: 'active',
        expiresAt: Date.now() + 60000, url: 'https://example.org/share.html#demo' });
      return route.fulfill({ json: links.at(-1) });
    });
  } });
  await page.click('#settings-trigger');
  await page.click('#quick-share-links');
  await page.getByRole('button', { name: '分享本机端口' }).click();
  const editor = page.getByRole('dialog', { name: '分享本机端口' });
  await editor.getByLabel('网页端口').fill('https://example.com:8888');
  await editor.getByText('创建分享链接').click();
  await editor.getByText(/请输入 1 到 65535/).waitFor();
  assert.equal(requests.length, 0);
  await editor.getByLabel('网页端口').fill('http://localhost:8080/docs?q=1');
  await editor.getByLabel('分享标题').fill('接口文档');
  assert.equal(await editor.getByLabel('打开路径').inputValue(), '/docs?q=1');
  await editor.getByLabel('有效期').selectOption('10');
  await editor.getByText('创建分享链接').click();
  await editor.getByLabel('分享地址').waitFor();
  assert.deepEqual(requests, [{ title: '接口文档', port: 8080, path: '/docs?q=1', minutes: 10, scope: 'relay', mode: 'share' }]);
  await editor.getByText('关闭', { exact: true }).click();
  await page.locator('.share-manager .share-row').getByText('接口文档').waitFor();
  assert.ok(await page.locator('.share-manager-dialog').evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth));
  assert.deepEqual(errors, []);
});

test('旧安卓直连页仅提供原分享窗口时，仍可打开设置中心和分享记录', { skip: !chrome }, async t => {
  const {page, errors} = await openSidebarFixture(t, { async setup(page) {
    await page.route('**/share-links.js', route => route.fulfill({contentType: 'text/javascript',
      body: 'export function openShareLinks() { window.oldDialog = true; }'}));
  } });
  await page.click('#settings-trigger');
  await page.click('#settings-open-full');
  await page.click('#start-shares');
  assert.equal(await page.evaluate(() => window.oldDialog), true);
  assert.deepEqual(errors, []);
});

test('首次配对说明可跳过，重开后不重复提醒，也不自动应用推荐项', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t, { fresh: true, async setup(page) {
    await page.route('**/api/machine', route => route.fulfill({ status: 401, json: { error: '未配对' } }));
  } });
  await page.click('#pairing-guide-next');
  assert.match(await page.textContent('#pairing-guide-text'), /配对码/);
  await page.click('#pairing-guide-next');
  await page.locator('#pair-scan').waitFor();
  await page.click('#pair-scan-close');
  await page.click('#pairing-guide-skip');
  await page.reload();
  await page.locator('#pairing').waitFor();
  assert.equal(await page.isVisible('#pairing-guide'), false);
  assert.equal(await page.evaluate(() => localStorage.getItem('morai:voice-trigger')), null);
  assert.deepEqual(errors, []);
});

test('新建会话已返回编号时立即打开，桌面列表刷新卡住或失败都不重复创建', { skip: !chrome }, async t => {
  const refresh = Promise.withResolvers();
  t.after(() => refresh.resolve());
  let created = 0;
  const windowClients = [];
  const { page, errors } = await openSidebarFixture(t, {
    hasTouch: true,
    capabilities: { cdp: true },
    threads: [{ id: 'old', title: '原会话' }],
    async setup(page) {
      await page.setViewportSize({ width: 390, height: 800 });
      page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname.endsWith('/stream')) windowClients.push(url.searchParams.get('windowClient'));
      });
      await page.route('**/api/threads*', async route => {
        if (route.request().method() === 'POST') {
          windowClients.push(route.request().postDataJSON().windowClient);
          created++;
          return route.fulfill({ status: 201, json: { threadId: 'created' } });
        }
        if (!created) return route.continue();
        await refresh.promise;
        return route.fulfill({ status: 503, json: { error: '列表暂不可用' } });
      });
    },
    onStream(id, publish) {
      publish({ threadId: id, title: id === 'created' ? '新对话' : '原会话', connection: 'live',
        canSend: true, items: [], turns: [], approvals: [], questions: [] });
    }
  });
  await page.locator('#thread-trigger').click();
  await page.locator('#sheet').getByText('新建会话', { exact: true }).click();
  const list = page.waitForRequest(req => req.method() === 'GET' && new URL(req.url()).pathname === '/api/threads');
  await page.locator('.create-form button[type=submit]').click();
  await list;
  await page.waitForURL(url => url.searchParams.get('thread') === 'created');
  await page.locator('#thread-name', { hasText: '新对话' }).waitFor();
  assert.equal(await page.locator('#sheet').isVisible(), false);
  const failed = page.waitForResponse(res => res.status() === 503 && new URL(res.url()).pathname === '/api/threads');
  refresh.resolve();
  await failed;
  assert.equal(created, 1);
  assert.match(windowClients[0], /^[a-f0-9]{32}$/);
  assert.deepEqual(windowClients, Array(3).fill(windowClients[0]));
  assert.deepEqual(errors, []);
});

async function dragIntoChat(page, selector, files) {
  const cdp = await page.context().newCDPSession(page);
  const rect = await page.locator(selector).boundingBox();
  const send = type => cdp.send('Input.dispatchDragEvent', {
    type, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2,
    data: { items: [], files, dragOperationsMask: 1 }
  });
  await send('dragEnter');
  await send('dragOver');
  await page.locator('.attachment-drop-hint:visible').waitFor();
  await send('drop');
  await page.locator('.attachment-drop-hint:visible').waitFor({ state: 'hidden' });
  await cdp.detach();
}

test('手机引用电脑路径不显示 Windows 扩展前缀，点击自己的图片和返回不离开对话', { skip: !chrome }, async t => {
  const cwd = 'D:\\file\\MORAI';
  const folder = cwd + '\\发票 明细';
  const prefix = '\\\\?\\';
  const img = '/api/threads/one/upload/example';
  const navigation = [];
  const { page, errors } = await openSidebarFixture(t, {
    hasTouch: true,
    threads: [{ id: 'one', title: '手机引用', cwd: prefix + cwd }],
    onStream(id, publish) {
      publish({ threadId: id, cwd: prefix + cwd, connection: 'live', canSend: true, turns: [{ id: 't' }],
        items: [{ kind: 'userMessage', id: 'm', turnId: 't', text: '请看图片',
          attachments: [{ kind: 'image', name: '发票.png', url: img }] }], approvals: [], questions: [] });
    },
    async setup(page) {
      await page.setViewportSize({ width: 390, height: 800 });
      await page.route('**' + img, route => route.fulfill({ path: 'public/morai-icon-192.png', contentType: 'image/png' }));
      await page.route('**/api/workspaces/folders', route => {
        const { path } = route.request().postDataJSON();
        navigation.push(path);
        return route.fulfill({ json: path ? { path: prefix + folder, parent: prefix + cwd, folders: [] } :
          { path: null, parent: null, folders: [{ name: '发票 明细', path: prefix + folder }] } });
      });
    }
  });
  const input = page.locator('#input:enabled');
  await input.fill('查看');
  await page.locator('#add-trigger').tap();
  await page.getByText('引用电脑上的文件夹', { exact: true }).tap();
  assert.equal(await page.locator('button.folder-path-name').innerText(), cwd);
  await page.locator('#computer-folder-picker .workspace-choice').tap();
  await page.getByText('使用此文件夹', { exact: true }).waitFor();
  assert.equal(await page.locator('.computer-folder-toolbar span').last().innerText(), folder);
  assert.deepEqual(navigation, [null, folder]);
  await page.getByText('使用此文件夹', { exact: true }).tap();
  await page.locator('#add-trigger:enabled').waitFor();
  assert.equal(await input.inputValue(), '查看\n' + folder);
  const url = page.url();
  const thumb = page.locator('#messages .message-photo');
  await thumb.tap();
  await page.locator('dialog.reply-image-preview[open] .reply-image-save:visible').waitFor();
  await t.test('图片预览旋转后仍避开状态栏、挖孔和手势条，安卓和浏览器的安全区不重复累加', async () => {
    const cdp = await page.context().newCDPSession(page);
    for (const [width, height, native, browser] of [
      [425, 623, { top: 38, bottom: 22 }, { top: 38, bottom: 22 }],
      [623, 425, { right: 44 }, { top: 24, bottom: 20, left: 36 }],
      [375, 625, { top: 49, bottom: 24 }, {}]
    ]) {
      await page.setViewportSize({ width, height });
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: browser });
      const bounds = await page.locator('dialog.reply-image-preview').evaluate((dialog, insets) => {
        for (const side of ['top', 'bottom', 'left', 'right']) {
          document.documentElement.style.setProperty('--safe-area-inset-' + side, (insets[side] || 0) + 'px');
        }
        const box = selector => dialog.querySelector(selector).getBoundingClientRect();
        const rect = dialog.getBoundingClientRect();
        const save = box('.reply-image-save'), close = box('.icon-button'), view = box('.preview-image-view');
        return {
          top: rect.top, bottom: innerHeight - rect.bottom, left: rect.left, right: innerWidth - rect.right,
          aligned: save.top === close.top && save.bottom === close.bottom && close.bottom < view.top,
          toolsBelow: view.height > 0 && view.bottom < box('.preview-zoom-controls').top
        };
      }, native);
      for (const side of ['top', 'bottom', 'left', 'right']) {
        const safe = Math.max(native[side] || 0, browser[side] || 0);
        assert.ok(bounds[side] >= safe + 10, side + ': ' + JSON.stringify(bounds));
      }
      if (width === 425) assert.ok(bounds.top < 60);
      assert.ok(bounds.aligned && bounds.toolsBelow);
    }
    await cdp.detach();
  });
  assert.equal(await page.evaluate(() => window.__moraiHandleBack()), true);
  await page.locator('dialog.reply-image-preview').waitFor({ state: 'detached' });
  assert.equal(page.url(), url);
  assert.equal(page.context().pages().length, 1);
  assert.equal(await input.inputValue(), '查看\n' + folder);
  assert.deepEqual(errors, []);
});

test('本机拖入和浏览电脑文件夹只向 AI 发送路径，重名和跨设备拖入需要确认', { skip: !chrome }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-folder-path-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, '我的 工程');
  const other = join(dir, '第二个');
  await mkdir(path);
  await mkdir(other);
  await writeFile(join(path, '文件.txt'), '不能上传的内容');
  const matches = [], uploads = [];
  let ambiguous = false;
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'one', title: '测试', cwd: dir }],
    onStream(id, publish) {
      publish({ threadId: id, cwd: dir, connection: 'live', canSend: true, items: [], turns: [], approvals: [], questions: [] });
    },
    async setup(page) {
      await page.route('**/api/workspaces/folder-match', async route => {
        const body = route.request().postDataJSON();
        const result = await matchWorkspaceFolder(body, dir);
        matches.push({ body, result });
        if (ambiguous) result.matches.push({ path: join(dir, '另一个', '我的 工程'), sameTime: true });
        return route.fulfill({ json: { ...result, local: true } });
      });
      await page.route('**/api/workspaces/folders', route => route.fulfill({
        json: route.request().postDataJSON().path ? { path: other, parent: dir, folders: [] } :
          { path: null, parent: null, folders: [{ name: '第二个', path: other }] }
      }));
      await page.route('**/api/**/upload', route => { uploads.push(route.request().url()); return route.abort(); });
      await page.route('**/api/threads/one/send', route => route.fulfill({ json: { status: 'confirmed' } }));
    }
  });
  const input = page.locator('#input:enabled');
  await input.fill('请检查这个目录');
  await dragIntoChat(page, '#input', [path]);
  await page.locator('#add-trigger:enabled').waitFor();
  assert.equal(matches[0].body.name, '我的 工程');
  assert.equal(matches[0].body.roots[0], dir);
  assert.equal(matches[0].result.matches[0].sameTime, true);
  assert.equal(await input.inputValue(), '请检查这个目录\n' + path);
  assert.equal(await page.locator('#attachments .attachment').count(), 0);
  await page.click('#add-trigger');
  await page.getByText('引用电脑上的文件夹', { exact: true }).click();
  await page.locator('#computer-folder-picker .workspace-choice').click();
  await page.getByText('使用此文件夹', { exact: true }).click();
  await page.locator('#add-trigger:enabled').waitFor();
  const draft = '请检查这个目录\n' + path + '\n' + other;
  assert.equal(await input.inputValue(), draft);
  ambiguous = true;
  await dragIntoChat(page, '#viewport', [path]);
  await page.getByText('引用文件夹路径', { exact: true }).waitFor();
  assert.equal(await page.locator('.sheet-action.folder-path-name').count(), 2);
  await page.click('#sheet-close');
  await page.locator('#add-trigger:enabled').waitFor();
  assert.equal(await input.inputValue(), draft);
  ambiguous = false;
  await page.evaluate(() => { window.__moraiRelay = { active: true }; });
  await dragIntoChat(page, '#viewport', [path]);
  await page.getByText('引用文件夹路径', { exact: true }).waitFor();
  assert.equal(await input.inputValue(), draft);
  await page.click('#sheet-close');
  await page.evaluate(() => { window.__moraiRelay = { active: false }; });
  const sent = page.waitForRequest('**/api/threads/one/send');
  await page.click('#send');
  const message = (await sent).postDataJSON();
  assert.equal(message.text, draft);
  assert.deepEqual(message.attachments, []);
  assert.deepEqual(uploads, []);
  assert.deepEqual(errors, []);
});

test('对话区拖入文件和多层目录，普通文件保留原名，文件夹按原路径打包后发送', { skip: !chrome }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-chat-drop-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const folder = join(dir, '资料');
  await mkdir(join(folder, '子目录', '空目录'), { recursive: true });
  await writeFile(join(folder, '说明.txt'), '第一份');
  await writeFile(join(folder, '子目录', '说明.txt'), '第二份');
  for (let i = 0; i < 102; i++) await writeFile(join(folder, i + '.ts'), String(i));
  const names = ['正文.txt', '发票.pdf', '总结.docx', '表格.xlsx', 'main.py', 'LICENSE', '数据.bin'];
  for (const name of names) await writeFile(join(dir, name), name);
  const chat = '11111111-2222-3333-4444-555555555555';
  const uploads = [];
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'one', title: '测试' }],
    onStream(id, publish) {
      publish({ threadId: id, connection: 'live', canSend: true, items: [], turns: [], approvals: [], questions: [] });
    },
    async setup(page) {
      await page.route('**/api/**/upload', route => {
        const req = route.request();
        uploads.push({ name: decodeURIComponent(req.headers()['x-morai-filename']), bytes: req.postDataBuffer(), path: new URL(req.url()).pathname });
        return route.fulfill({ json: { id: 'file-' + uploads.length } });
      });
      await page.route('**/api/threads/one/send', route => route.fulfill({ json: { status: 'confirmed' } }));
      await page.route('**/api/chatgpt/chats*', route => route.fulfill({ json: { state: 'ready', chats: [{ id: chat, title: '测试' }] } }));
      await page.route('**/api/chatgpt/chats/' + chat + '*', route => route.fulfill({ json: { title: '测试', ready: true, messages: [] } }));
    }
  });
  await page.locator('#input:enabled').fill('保留草稿');
  await dragIntoChat(page, '#viewport', [folder, ...names.map(name => join(dir, name))]);
  await page.getByText('打包上传 ZIP', { exact: true }).click();
  await page.locator('#attachments').getByText('资料.zip').waitFor();
  assert.deepEqual(await page.locator('#attachments .attachment').allTextContents(), ['资料.zip', ...names]);
  assert.equal(await page.locator('#input').inputValue(), '保留草稿');
  assert.equal(uploads.length, 0);
  await page.locator('#attachments .attachment').last().locator('button').click();
  const posted = page.waitForRequest('**/api/threads/one/send');
  await page.click('#send');
  const body = (await posted).postDataJSON();
  assert.equal(body.text, '保留草稿');
  assert.deepEqual(body.attachments, uploads.map((_, i) => 'file-' + (i + 1)));
  assert.deepEqual(uploads.map(u => u.name), ['资料.zip', ...names.slice(0, -1)]);
  for (const upload of uploads.slice(1)) assert.equal(upload.bytes.toString(), upload.name);
  const zip = unzipSync(uploads[0].bytes);
  assert.equal(Object.keys(zip).length, 105);
  assert.equal(Buffer.from(zip['资料/说明.txt']).toString(), '第一份');
  assert.equal(Buffer.from(zip['资料/子目录/说明.txt']).toString(), '第二份');
  assert.equal(zip['资料/子目录/空目录/'].length, 0);
  await page.goto(new URL('/?mode=chatgpt&chat=' + chat, page.url()).href);
  await page.locator('#chatgpt-input:enabled').fill('另一条草稿');
  await dragIntoChat(page, '#chatgpt-input', [join(folder, '子目录'), join(dir, '表格.xlsx')]);
  await page.getByText('打包上传 ZIP', { exact: true }).click();
  await page.locator('#chatgpt-attachments').getByText('表格.xlsx').waitFor();
  assert.deepEqual(uploads.slice(-2).map(u => [u.path, u.name]), [
    ['/api/chatgpt/upload', '子目录.zip'], ['/api/chatgpt/upload', '表格.xlsx']
  ]);
  assert.equal(await page.locator('#chatgpt-input').inputValue(), '另一条草稿');
  const uploaded = uploads.length;
  await page.click('#chatgpt-attach');
  await page.getByText('引用电脑上的文件夹', { exact: true }).click();
  await page.getByLabel('文件夹完整路径').fill('"' + folder + '"');
  await page.getByText('加入路径', { exact: true }).click();
  await page.locator('#chatgpt-attach:enabled').waitFor();
  assert.equal(await page.locator('#chatgpt-input').inputValue(), '另一条草稿\n' + folder);
  assert.equal(uploads.length, uploaded);
  assert.deepEqual(errors, []);
});

test('文件夹选择器、输入框拖放及只读状态不会覆盖已有文字和附件', { skip: !chrome }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-folder-picker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const folder = join(dir, '样本');
  await mkdir(folder);
  await writeFile(join(folder, '一.txt'), '内容');
  let setReadOnly;
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'one', title: '测试' }],
    onStream(id, publish) {
      setReadOnly = readOnly => publish({ threadId: id, connection: 'live', readOnly, canSend: !readOnly,
        items: [], turns: [], approvals: [], questions: [] });
      setReadOnly(false);
    }
  });
  const input = page.locator('#input');
  await input.fill('原来的内容');
  await page.click('#add-trigger');
  const choosing = page.waitForEvent('filechooser');
  await page.getByText('上传文件夹（ZIP）', { exact: true }).click();
  await (await choosing).setFiles(folder);
  await page.locator('#attachments').getByText('样本.zip').waitFor();
  const drop = (count = 0) => input.evaluate((el, count) => {
    const dataTransfer = new DataTransfer();
    if (!count) dataTransfer.setData('text/plain', '原生文本拖放');
    for (let i = 0; i < count; i++) dataTransfer.items.add(new File(['<svg/>'], i + '.svg', { type: 'image/svg+xml' }));
    const event = type => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
    el.dispatchEvent(event('dragover'));
    const hint = el.form.dataset.dropActive === 'true';
    const prevented = !el.dispatchEvent(event('drop'));
    return { hint, prevented };
  }, count);
  assert.deepEqual(await drop(), { hint: false, prevented: false });
  assert.deepEqual(await drop(1), { hint: true, prevented: true });
  await page.locator('#attachments').getByText('0.svg').waitFor();
  await drop(9);
  await page.locator('#feedback').getByText(/最多 10 个附件/).waitFor();
  setReadOnly(true);
  await page.locator('#input:disabled').waitFor();
  assert.deepEqual(await drop(1), { hint: false, prevented: true });
  assert.deepEqual(await page.locator('#attachments .attachment').allTextContents(), ['样本.zip', '0.svg']);
  assert.equal(await input.inputValue(), '原来的内容');
  assert.deepEqual(errors, []);
});

async function mockPhoneOnSidebar(page, trigger = 'toggle') {
  await page.route('**/relay-transport.js*', route => route.fulfill({
    contentType: 'text/javascript',
    body: 'export async function initRelayTransport(){return window.__moraiRelay={active:false}}'
  }));
  await page.addInitScript(trigger => {
    localStorage.setItem('morai:client-list:v1:android:fixture', '["codex"]');
    localStorage.setItem('morai:phone-speech-mode', 'fast');
    localStorage.setItem('morai:voice-trigger', trigger);
    if (trigger === 'hold') localStorage.setItem('morai:voice-layout', 'bar');
    window.stops = [];
    window.__moraiAndroid = {
      dictationAvailable: async () => true,
      speechModels: async () => ({ models: [{ id: 'xasr160', installed: true }] }),
      allowDictation: async () => true,
      listenLocal(options, emit) {
        emit({ type: 'ready' });
        window.say = (frame, text) => emit({ type: 'final', text, frame });
        return new Promise(resolve => { window.finishVoice = resolve; });
      },
      stopDictation(cancel) {
        window.stops.push(cancel);
        window.finishVoice?.({});
      }
    };
  }, trigger);
}

test('手机按住说话时轻触不变色，录音后才显示声波，松开恢复', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t, {
    setup: page => mockPhoneOnSidebar(page, 'hold'), threads: [{ id: 'one', title: '一' }],
    onStream(id, publish) {
      publish({ threadId: id, connection: 'live', items: [], turns: [], approvals: [], questions: [] });
    }
  });
  await page.setViewportSize({ width: 390, height: 760 });
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const mic = page.locator('#voice:enabled');
  await mic.waitFor();
  const colors = () => mic.evaluate(async el => {
    // A synthetic tap can leave Chromium's hover transition in its last frame under load.
    const transitions = el.getAnimations().filter(animation => animation instanceof CSSTransition);
    await Promise.allSettled(transitions.map(animation => animation.finished));
    const style = getComputedStyle(el);
    return [style.backgroundColor, style.color];
  });
  const idle = await colors();
  const { x, y, width, height } = await mic.boundingBox();
  const down = () => touch.send('Input.dispatchTouchEvent', { type: 'touchStart',
    touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
  const up = () => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await down();
  await up();
  await page.waitForTimeout(300);
  assert.deepEqual(await colors(), idle);
  assert.equal(await page.evaluate(() => !!window.say), false);
  await down();
  await page.locator('#voice[data-voice-state=recording]').waitFor();
  assert.equal(await mic.innerText(), '松开结束');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#voice')).backgroundColor === 'rgb(201, 46, 61)');
  assert.equal(await mic.locator('.voice-icon').evaluate(el => getComputedStyle(el, '::before').animationName), 'voice-hold-wave');
  await up();
  await page.waitForFunction(() => window.stops.length === 1 && document.querySelector('#voice').dataset.voiceState === '');
  await page.waitForTimeout(200);
  assert.deepEqual(await colors(), idle);
  assert.deepEqual(await page.evaluate(() => window.stops), [false]);
  assert.deepEqual(errors, []);
});

test('安卓与网页不再展示语音测试或统计，听写和端口候选仍可用', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t, {
    setup: mockPhoneOnSidebar, threads: [{ id: 'one', title: '一' }],
    onStream(id, publish) {
      publish({ threadId: id, connection: 'live', items: [], turns: [], approvals: [], questions: [] });
    }
  });
  await page.waitForURL(/thread=one/);
  await page.setViewportSize({ width: 360, height: 740 });
  const mic = page.locator('#voice');
  const removed = '#settings-speech-stats, #config-speech-stats, #speech-timing, #phone-speech-sample, .speech-stats';
  assert.equal(await page.locator(removed).count(), 0);
  await mic.click();
  await page.waitForFunction(() => !!window.say);
  await page.evaluate(() => window.say(1, '这句话不能复制，端口设置为 180080。'));
  await mic.click();
  await page.locator('#input-speech-warning').waitFor();
  await page.locator('#input-speech-warning').getByRole('button',{name:'改为 18080',exact:true}).click();
  assert.equal(await page.locator('#input').inputValue(),'这句话不能复制，端口设置为 18080。');
  await page.locator('#input-speech-warning').waitFor({ state: 'hidden' });
  await mic.click();
  await page.locator('#voice[data-voice-state="recording"]').waitFor();
  await mic.click();
  await page.waitForFunction(() => window.stops.length === 2);
  assert.equal(await page.evaluate(() => localStorage.getItem('morai.speech.diagnostics.v1')), null);
  await page.reload();
  await page.locator('#voice:enabled').waitFor();
  assert.equal(await page.locator(removed).count(), 0);
  assert.deepEqual(errors, []);
});

test('手机对话页自动显示桌面原弹窗，收起、放大、点按、连续弹窗及桌面关闭均同步', { skip: !chrome }, async t => {
  const exchange = createDesktopDialogs();
  let desktop;
  const taps = [];
  const { page, errors, requests } = await openSidebarFixture(t, {
    hasTouch: true, threads: [{ id: 'one', title: '同步测试' }],
    capabilities: { desktopDialogs: true, remoteControl: true },
    onStream(threadId, publish) {
      publish({ threadId, connection: 'live', canSend: true, items: [], turns: [], approvals: [], questions: [] });
    },
    async setup(page) {
      await page.setViewportSize({ width: 390, height: 780 });
      desktop = await page.context().browser().newPage();
      await desktop.setViewportSize({ width: 1100, height: 750 });
      await desktop.setContent(`<textarea>保留草稿</textarea><dialog style="width:520px;padding:24px;border-radius:18px">
        <h2>欢迎使用 ChatGPT</h2><p>测试窗口</p><button style="width:100%;height:52px">我知道了</button></dialog>
        <dialog id="second"><h2>下一条弹窗</h2><button>完成</button></dialog>
        <script>const first=document.querySelector('dialog'); first.showModal();
        first.querySelector('button').onclick=()=>{first.close();document.querySelector('#second').showModal()};</script>`);
      await page.bringToFront();
      await page.route('**/api/control/dialog', async route => {
        const input = route.request().postDataJSON();
        if (input.action) taps.push(input);
        if (input.threadId !== 'one') return route.fulfill({ json: { open: false } });
        const data = await exchange({ input, owner: 'test', authorized: () => true,
          resolve: async () => ({ page: desktop, threadId: 'one' }) });
        return route.fulfill({ json: data });
      });
    }
  });
  const modal = page.locator('.desktop-dialog');
  const image = modal.locator('img');
  await image.waitFor();
  assert.equal(await image.evaluate(n => n.naturalWidth), (await desktop.locator('dialog[open]').boundingBox()).width);
  assert.match(await modal.innerText(), /测试电脑.*Codex/);
  await modal.getByText('收起').tap();
  assert.equal(await desktop.locator('dialog[open]').count(), 1);
  await page.locator('.desktop-dialog-chip').tap();
  await modal.getByText('放大').tap();
  await modal.getByText('适应').tap();
  const button = await desktop.locator('dialog[open] button').boundingBox();
  const panel = await desktop.locator('dialog[open]').boundingBox();
  const display = await image.boundingBox();
  await image.tap({ position: { x: display.width / 2,
    y: display.height * (button.y + button.height / 2 - panel.y) / panel.height } });
  await desktop.locator('#second[open]').waitFor();
  await page.waitForFunction(() => document.querySelector('.desktop-dialog img')?.naturalWidth < 400);
  assert.equal(taps.length, 1);
  assert.equal(taps[0].client, 'codex');
  await desktop.locator('#second').evaluate(n => n.close());
  await modal.waitFor({ state: 'hidden' });
  await page.waitForTimeout(100);
  assert(requests.streams >= 2);
  assert.equal(await desktop.inputValue('textarea'), '保留草稿');
  assert.deepEqual(errors, []);
});

test('网页端处理 Codex 普通弹窗，关闭后重新接入，自动选项仅用于明确的常见提示', { skip: !chrome }, async t => {
  const calls = [];
  let notify, blocked = true, auto = false;
  const { page, errors } = await openSidebarFixture(t, {
    threads: [{ id: 'one', title: '弹窗检查' }],
    async setup(page) {
      await page.setViewportSize({ width: 390, height: 840 });
      await page.route('**/api/control/prompt**', async route => {
        const data = value => route.fulfill({ json: value });
        if (route.request().method() === 'POST') {
          calls.push(route.request().postDataJSON());
          blocked = false;
          return data({ ok: true });
        }
        return data({ prompt: blocked
          ? { kind: 'dialog', operation: 'dialog:1', version: 'v', title: '键盘快捷键', buttons: [{ id: 'b', label: '关闭' }], auto }
          : { kind: 'dialog', done: true } });
      });
    },
    onStream(id, publish) {
      notify = () => publish({ cdp: true, threadId: id, connection: blocked ? 'history' : 'live',
        canSend: !blocked, desktopPrompt: blocked, items: [], turns: [], approvals: [], questions: [] });
      notify();
    }
  });
  const action = page.locator('#composer-reconnect');
  await action.filter({ hasText: '处理弹窗' }).click();
  const toggle = page.getByLabel('自动关闭常见提示');
  await toggle.check();
  await page.getByRole('button', { name: '关闭桌面弹窗' }).click();
  await page.getByText('弹窗已关闭，可以继续操作。').waitFor();
  assert.deepEqual(calls, [{ operation: 'dialog:1', version: 'v', buttonId: 'b' }]);
  await page.keyboard.press('Escape');
  await page.locator('#composer-connection').waitFor({ state: 'hidden' });
  blocked = auto = true;
  const posted = page.waitForResponse(response => response.url().includes('/api/control/prompt/resolve'));
  notify();
  await posted;
  assert.deepEqual(calls[1], { operation: 'dialog:1', version: 'v', buttonId: 'b', automatic: true });
  assert.deepEqual(errors, []);
});

test('安卓会话断开后能继续听写、重连和手动结束，切换会话仍会停录', { skip: !chrome }, async t => {
  let sendState, endStream;
  const { page, errors } = await openSidebarFixture(t, {
    setup: mockPhoneOnSidebar, threads: [{ id: 'one', title: '一' }, { id: 'two', title: '二' }],
    onStream(id, publish, disconnect) {
      sendState = connection => publish({ threadId: id, connection, items: [], turns: [], approvals: [], questions: [] });
      endStream = disconnect;
      sendState('live');
    }
  });
  const mic = page.locator('#voice'), input = page.locator('#input');
  await page.waitForURL(/thread=one/);
  await mic.click();
  await page.waitForFunction(() => !!window.say);
  await page.evaluate(() => window.say(1, '这是开头。'));
  sendState('history');
  await page.locator('#composer-connection').waitFor();
  assert.equal(await mic.isEnabled(), true);
  assert.equal(await mic.getAttribute('data-voice-state'), 'recording');
  await page.evaluate(() => window.say(2, '断网时继续说。'));
  sendState('live');
  await page.locator('#composer-connection').waitFor({ state: 'hidden' });
  await page.evaluate(() => window.say(3, '恢复后继续。'));
  assert.equal(await input.inputValue(), '这是开头。断网时继续说。恢复后继续。');
  endStream();
  await page.locator('#composer-connection').waitFor();
  assert.equal(await mic.isEnabled(), true);
  await mic.click();
  await page.waitForFunction(() => window.stops.length);
  assert.deepEqual(await page.evaluate(() => window.stops), [false]);
  assert.equal(await input.inputValue(), '这是开头。断网时继续说。恢复后继续。');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('morai:phone-draft:v1')), null);
  await page.locator('#composer-connection').waitFor({ state: 'hidden', timeout: 9000 });
  await mic.click();
  await page.locator('#voice[data-voice-state="recording"]').waitFor();
  await page.click('#sidebar-tab-recent');
  await page.locator('#sidebar-results [data-nav-key="thread-two"]').click();
  await page.waitForURL(/thread=two/);
  assert.deepEqual(await page.evaluate(() => window.stops), [false, true]);
  assert.equal(await input.inputValue(), '');
  assert.deepEqual(errors, []);
});

test('安卓页面重载按会话恢复听写文字，不自动开启录音或覆盖其他会话', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t, {
    setup: mockPhoneOnSidebar, threads: [{ id: 'one', title: '一' }, { id: 'two', title: '二' }],
    onStream(id, publish) {
      publish({ threadId: id, connection: 'live', items: [], turns: [], approvals: [], questions: [] });
    }
  });
  await page.waitForURL(/thread=one/);
  await page.locator('#voice').click();
  await page.waitForFunction(() => !!window.say);
  await page.evaluate(() => window.say(1, '这是重载前的草稿。'));
  await page.reload();
  await page.waitForFunction(() => document.getElementById('input').value === '这是重载前的草稿。');
  assert.equal(await page.evaluate(() => localStorage.getItem('morai.speech.diagnostics.v1')), null);
  assert.equal(await page.evaluate(() => window.say), undefined);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('morai:phone-draft:v1')), null);
  await page.locator('#voice').click();
  await page.waitForFunction(() => !!window.say);
  await page.evaluate(() => window.say(1, '保存第二句。'));
  await page.goto(page.url().replace('thread=one', 'thread=two'));
  await page.locator('#voice:enabled').waitFor();
  assert.equal(await page.locator('#input').inputValue(), '');
  assert.deepEqual(errors, []);
});

test('消息中心不等待会话列表，未进入会话时前台恢复和联网也自动更新角标', { skip: !chrome }, async t => {
  const holdThreads = Promise.withResolvers();
  const { page, requests, errors } = await openSidebarFixture(t, { holdThreads });
  const badge = page.locator('#activity-trigger .activity-count');
  await badge.filter({ hasText: /^1$/ }).waitFor();
  assert.equal(requests.threads, 1);
  holdThreads.resolve();
  await page.locator('#sidebar-resizer').waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('morai:message-check'));
    window.dispatchEvent(new Event('online'));
  });
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('morai:foreground'));
  });
  await badge.filter({ hasText: /^2$/ }).waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await badge.filter({ hasText: /^3$/ }).waitFor();
  // Some Android WebViews do not report visibilitychange on resume.
  await page.evaluate(() => window.dispatchEvent(new Event('morai:foreground')));
  await badge.filter({ hasText: /^4$/ }).waitFor();
  await page.evaluate(() => {
    for (const state of ['connecting', 'connected', 'connected']) {
      window.dispatchEvent(new CustomEvent('morai:relay-status', { detail: { state } }));
    }
  });
  await badge.filter({ hasText: /^5$/ }).waitFor();
  assert.equal(requests.streams, 0);
  assert.deepEqual(errors, []);
});

test('消息中心每台电脑独立推送和兜底，慢节点、超时和乱序响应不影响在线电脑', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t);
  await page.clock.install();
  await page.evaluate(async () => {
    const { installConversationActivity } = await import('/conversation-activity.js');
    const trigger = document.createElement('button');
    const content = document.createElement('div');
    content.id = 'independent-activity';
    document.body.append(trigger, content);
    const summary = (id, at, events = true) => ({ machine: { id }, at, events,
      agents: [{ id: 'codex', label: id, threads: [{ id, title: id + '-' + at, status: 'running' }] }] });
    const saved = ['slow1', 'slow2', 'slow3', 'slow4', 'live', 'legacy'].map(hostId => ({ hostId }));
    const calls = window.activityCalls = {};
    const sources = window.sources = [];
    const held = Promise.withResolvers();
    window.releaseSnapshot = () => held.resolve(summary('live', 2));
    const relay = {
      active: true, getStatus: () => ({}), savedMachines: () => saved,
      fetchOnlineHosts: () => new Promise(() => {}),
      openActivity: id => ({
        read() {
          const n = calls[id] = (calls[id] || 0) + 1;
          if (id.startsWith('slow')) return new Promise(() => {});
          if (id === 'live' && n === 2) return held.promise;
          return summary(id, n, id !== 'legacy');
        },
        events() {
          const source = { close() { this.closed = true; } };
          sources.push(source);
          return source;
        },
        close() {}
      })
    };
    window.deliver = (i, at) => sources[i].onmessage({ data: JSON.stringify(at ? summary('live', at) : null) });
    window.center = installConversationActivity({ trigger, relay, currentMachine: () => null, acknowledged: new Map(),
      machines: { savedMachines: () => [] }, openPanel: () => content, relativeTime: () => '' });
    center.start();
    await new Promise(resolve => queueMicrotask(resolve));
    window.showCenter = () => trigger.click();
  });
  await page.waitForFunction(() => window.sources.length === 1);
  await page.evaluate(() => {
    showCenter();
    deliver(0, 3);
    releaseSnapshot();
  });
  const rows = page.locator('#independent-activity .activity-row');
  await rows.filter({ hasText: 'live-3' }).waitFor();
  await page.clock.fastForward(7200);
  await rows.filter({ hasText: 'legacy-3' }).waitFor();
  assert.equal(await page.evaluate(() => activityCalls.live), 2);
  assert.equal(await rows.filter({ hasText: 'live-3' }).count(), 1);
  await page.evaluate(() => sources[0].onerror());
  await page.waitForFunction(() => activityCalls.live === 3 && sources[0].closed);
  await page.clock.fastForward(7200);
  await page.waitForFunction(() => sources.length === 2);
  await page.evaluate(() => {
    deliver(1, 8);
    deliver(0, 99);
    deliver(1, null);
  });
  assert.equal(await rows.filter({ hasText: 'live-8' }).count(), 1);
  await page.clock.fastForward(31000);
  await page.waitForFunction(() => sources[1].closed && activityCalls.live >= 5);
  await page.evaluate(() => center.stop());
  assert.deepEqual(errors, []);
});

test('会话侧栏鼠标拖动后不留整条蓝线，键盘仍能看到手柄焦点并调整宽度', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t);
  const grip = page.locator('#sidebar-resizer');
  await grip.waitFor();
  const width = async () => Number(await grip.getAttribute('aria-valuenow'));
  const style = () => grip.evaluate(node => ({
    frame: getComputedStyle(node).outlineStyle,
    line: getComputedStyle(node, '::before').backgroundColor,
    handle: getComputedStyle(node, '::after').outlineStyle
  }));
  const before = await width();
  const { x, y, height } = await grip.boundingBox();
  await page.mouse.move(x + 3, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + 95, y + height / 2, { steps: 4 });
  await page.mouse.up();
  const after = await width();
  assert.ok(after > before);
  assert.equal((await style()).line, 'rgba(0, 0, 0, 0)');
  await page.mouse.move(800, 250);
  assert.equal(await grip.evaluate(node => node === document.activeElement), false);
  assert.equal((await style()).frame, 'none');
  await page.keyboard.press('Tab');
  await grip.focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await width(), after - 16);
  assert.deepEqual(await style(), { frame: 'none', line: 'rgba(0, 0, 0, 0)', handle: 'solid' });
  await page.reload();
  await grip.waitFor();
  assert.equal(await width(), after - 16);
  assert.deepEqual(errors, []);
});


test('安卓长会话弹出键盘保持阅读位置，流式更新不改写旧消息', { skip: !chrome }, async t => {
  const turns = Array.from({ length: 48 }, (_, i) => ({ id: 't' + i, status: 'completed', saved: true }));
  const items = turns.flatMap(({ id: turnId }) => [
    { turnId, kind: 'userMessage', id: turnId + 'u', text: '问题' + turnId },
    { turnId, kind: 'commandExecution', id: turnId + 'c', label: '命令', status: 'completed' },
    { turnId, kind: 'agentMessage', id: turnId + 'r', text: '回复' + turnId + '\n\n' + '说明文字'.repeat(50) }
  ]);
  let publish;
  const { page, errors } = await openSidebarFixture(t, {
    hasTouch: true, threads: [{ id: 'long', title: '长会话' }],
    async setup(page) {
      await page.setViewportSize({ width: 390, height: 800 });
      await page.addInitScript(() => {
        window.Capacitor = { getPlatform: () => 'android' };
        localStorage.setItem('morai:client-list:v1:android:fixture', '["codex"]');
      });
    },
    onStream(threadId, send) {
      publish = () => send({ threadId, connection: 'live', canSend: true, turns, items, approvals: [], questions: [] });
      publish();
    }
  });
  const input = page.locator('#input');
  const viewport = page.locator('#viewport');
  const rows = page.locator('#messages .reply-turn');
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForFunction(() => document.querySelectorAll('#messages:not([aria-busy]) .reply-turn').length === 48);
  await settle();
  if (await page.evaluate(() => CSS.supports('contain-intrinsic-block-size: auto 1px'))) {
    assert.equal(await rows.first().evaluate(el => getComputedStyle(el).contentVisibility), 'auto');
  }
  await rows.first().evaluate(row => {
    window.changes = 0;
    new MutationObserver(records => window.changes += records.length)
      .observe(row, { attributes: true, childList: true, characterData: true, subtree: true });
  });
  await input.focus();
  const short = await input.evaluate(el => el.clientHeight);
  await input.evaluate(el => {
    const read = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight').get;
    window.measures = 0;
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get() { window.measures++; return read.call(this); } });
  });
  for (const height of [650, 450, 800]) {
    await page.setViewportSize({ width: 390, height });
    await settle();
    assert.ok(await viewport.evaluate(el => Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight) < 3));
  }
  items.at(-1).text = '继续生成';
  publish();
  await rows.last().getByText('继续生成').waitFor();
  assert.equal(await page.evaluate(() => window.changes), 0);
  if (await page.evaluate(() => CSS.supports('field-sizing: content'))) {
    assert.equal(await page.evaluate(() => window.measures), 0);
  }
  const top = await viewport.evaluate(el => { el.scrollTop = el.scrollHeight / 2; return el.scrollTop; });
  await page.locator('#latest').waitFor();
  await page.setViewportSize({ width: 390, height: 450 });
  await settle();
  assert.ok(Math.abs(await viewport.evaluate(el => el.scrollTop) - top) < 3);
  await input.fill('换行\n'.repeat(15));
  assert.ok(await input.evaluate(el => el.clientHeight > 0 && el.scrollHeight > el.clientHeight));
  assert.ok(await input.evaluate(el => el.clientHeight) > short);
  await input.fill('草稿');
  assert.equal(await input.evaluate(el => el.clientHeight), short);
  items[1].status = 'failed';
  publish();
  await page.waitForFunction(() => document.querySelector('#messages .tool-status')?.textContent.includes('失败'));
  assert.equal(await input.inputValue(), '草稿');
  assert.deepEqual(errors, []);
});

test('切换长会话先显示最新消息，分批补齐时保持滚动和侧栏节点，快速切换不串会话', { skip: !chrome }, async t => {
  const threads = ['short', 'long', 'other'].map(id => ({ id, title: id }));
  const state = (id, count) => {
    const turns = Array.from({ length: count }, (_, i) => ({ id: id + i, status: 'completed', saved: true }));
    const items = turns.flatMap(({ id: turnId }, i) => [
      { turnId, kind: 'userMessage', id: turnId + 'u', text: '问题 ' + i },
      { turnId, kind: 'commandExecution', id: turnId + 't', label: '命令 ' + i, status: 'completed' },
      { turnId, kind: 'agentMessage', id: turnId + 'r', text: id + ' 回答 ' + i }
    ]);
    return { threadId: id, connection: 'live', active: false, canSend: true, approvals: [], questions: [],
      turns, items, historyCursor: null };
  };
  const firstStream = Promise.withResolvers(), secondStream = Promise.withResolvers();
  const waiting = [firstStream, secondStream];
  const { page, errors } = await openSidebarFixture(t, { threads, onStream(id, publish) {
    if (id === 'long') waiting.shift().resolve(publish);
    else publish(state(id, 1));
  } });
  const messages = page.locator('#messages');
  await messages.getByText('short 回答 0').waitFor();
  await page.click('#sidebar-tab-recent');
  const pick = id => page.locator('#sidebar-results [data-nav-key="thread-' + id + '"]');
  const button = await pick('long').elementHandle();
  await page.evaluate(() => {
    const container = document.getElementById('messages');
    window.framesSeen = [];
    new MutationObserver(() => {
      if (container.textContent.includes('long 回答 59')) {
        window.framesSeen.push(container.querySelectorAll('.reply-turn').length);
      }
    }).observe(container, { childList: true, subtree: true });
  });
  await pick('long').click();
  await page.locator('#thread-name').filter({ hasText: 'long' }).waitFor();
  assert.equal(await messages.textContent(), '');
  assert.equal(await button.evaluate(el => el.isConnected && el.getAttribute('aria-current') === 'true'), true);
  const publish = await firstStream.promise;
  const live = state('long', 60);
  live.cdp = true;
  for (const turn of live.turns) turn.saved = false;
  publish(live);
  await messages.getByText('long 回答 59', { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => framesSeen[0] > 0 && framesSeen[0] <= 2));
  await messages.getByText('long 回答 0', { exact: true }).waitFor();
  assert.equal(await messages.locator('.reply-turn').count(), 60);
  assert.ok(await page.locator('#viewport').evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 3));
  assert.equal(await messages.locator('.tool-stack .tool-card').count(), 0);
  await messages.locator('.tool-stack > summary').last().click();
  await messages.locator('.tool-stack .tool-card').first().waitFor();

  // A later history snapshot can arrive while the user is reading above the bottom.
  const anchor = messages.getByText('long 回答 52', { exact: true });
  const position = await anchor.evaluate(node => {
    node.scrollIntoView({ block: 'center' });
    return node.getBoundingClientRect().top;
  });
  const earlier = state('older', 25), expanded = state('long', 60);
  expanded.turns.unshift(...earlier.turns);
  expanded.items.unshift(...earlier.items);
  publish(expanded);
  await messages.getByText('older 回答 0', { exact: true }).waitFor();
  assert.match(await messages.locator('.reply-turn').first().textContent(), /older 回答 0/);
  assert.match(await messages.locator('.reply-turn').last().textContent(), /long 回答 59/);
  assert.ok(Math.abs(await anchor.evaluate(node => node.getBoundingClientRect().top) - position) < 3);

  await pick('short').click();
  await messages.getByText('short 回答 0').waitFor();
  await pick('long').click();
  await page.locator('#notice').filter({ hasText: 'long 回答 59' }).waitFor();
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (document.getElementById('messages').textContent.includes('long 回答 59')) {
        observer.disconnect();
        document.querySelector('[data-nav-key="thread-other"]').click();
      }
    });
    observer.observe(document.getElementById('messages'), { childList: true });
  });
  const publishAgain = await secondStream.promise;
  publishAgain(state('long', 60));
  await messages.getByText('other 回答 0').waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  assert.equal(await messages.locator('.reply-turn').count(), 1);
  assert.doesNotMatch(await messages.textContent(), /long 回答/);
  assert.deepEqual(errors, []);
});

test('全局日志可按异常和关联号查找，对话日志只展示本会话，刷新后保留且不保存正文', { skip: !chrome }, async t => {
  const threads = [{id:'aaaa', title:'本会话'}, {id:'bbbb', title:'隔壁会话'}];
  const { page, errors } = await openSidebarFixture(t, {
    threads, hasTouch:true, capabilities: { operationLog:true },
    onStream(threadId, send) { send({threadId, connection:'live', canSend:true, turns:[], items:[]}); },
    async setup(page) {
      await page.setViewportSize({width:360,height:760});
      await page.route('**/api/activity/log*', async route => {
        const url = new URL(route.request().url());
        const {threadTag} = await import('../public/operation-log.js');
        if (url.searchParams.has('thread')) assert.equal(url.searchParams.get('thread'),threadTag('codex','aaaa'));
        return route.fulfill({json:{events:[{code:'busy', thread:threadTag('codex','bbbb'), at:Date.now(), message:'other body'}]}});
      });
      await page.route('**/api/threads/aaaa/send', route => route.fulfill({status:403, json:{ error:'拒绝 secret-key' }}));
    }
  });
  assert.equal(await page.locator('#tasks-trigger').count(), 0);
  await page.locator('#input:enabled').fill('不可进入日志的正文');
  await page.click('#send');
  await page.locator('.message-status').filter({hasText:'发送失败'}).waitFor();
  assert.equal(await page.locator('.topbar #log-trigger,.topbar [aria-label=全局日志]').count(),0);
  await page.click('#settings-trigger');
  await page.click('#settings-open-full');
  await page.click('#config-nav-toggle');
  assert.equal(await page.locator('#config-nav a').last().getAttribute('href'),'#config-logs');
  await page.click('#config-nav a[href="#config-logs"]');
  const list = page.locator('.journal-list');
  await list.getByText('窗口被占用').waitFor();
  await page.locator('.journal-tabs button').filter({hasText:'异常'}).click();
  await list.getByText('需要重新授权').waitFor();
  assert.match(await list.innerText(),/隔壁会话/);
  assert.doesNotMatch(await list.innerText(),/secret-key|不可进入日志的正文|other body/);
  await list.locator('.journal-ref').first().click();
  assert.match(await page.locator('.journal-tabs [aria-pressed=true]').innerText(), /^全部/);
  await list.getByText('发送消息 · 需要重新授权',{exact:true}).waitFor();
  assert.equal(await list.locator('.journal-row').count(), 1);
  assert.doesNotMatch(await list.innerText(),/隔壁会话/);
  await page.click('#config-back');
  await page.waitForURL(url => url.pathname === '/');
  await page.reload();
  await page.locator('#input:enabled').waitFor();
  await page.locator('#thread-log-trigger').evaluate(button => button.click());
  await expectTitle();
  async function expectTitle() {
    await page.locator('#sheet-title').filter({hasText:'对话日志'}).waitFor();
    await list.getByText('需要重新授权').waitFor();
    assert.doesNotMatch(await list.innerText(),/隔壁会话|窗口被占用|secret-key|不可进入日志的正文/);
  }
  const dump = await page.evaluate(() => new Promise(resolve => {
    const req = indexedDB.open('morai-operation-log');
    req.onsuccess = () => {
      const read = req.result.transaction('events').objectStore('events').getAll();
      read.onsuccess = () => { req.result.close(); resolve(JSON.stringify(read.result)); };
    };
  }));
  assert.doesNotMatch(dump,/secret-key|不可进入日志的正文|本会话|隔壁会话|"aaaa"|"bbbb"/);
  assert.deepEqual(errors, []);
});

test('断网超时回到前台只查原回执，迟到的确认清除失败状态，保留下一条草稿', {skip: !chrome}, async t => {
  let ready = false, posts = 0, checks = 0;
  const {page,errors} = await openSidebarFixture(t, {
    threads:[{id:'aaaa',title:'核对'}], hasTouch:true,
    onStream(threadId, send) { send({threadId,connection:'live', canSend:true, turns:[], items:[]}); },
    async setup(page) {
      await page.clock.install();
      await page.route('**/api/threads/aaaa/send',route => {
        posts++;
        return route.fulfill({json:{status:'uncertain'}});
      });
      await page.route('**/api/threads/aaaa/send/*',route => {
        checks++;
        return route.fulfill({json:{status:ready?'confirmed':'uncertain'}});
      });
    }
  });
  const input = page.locator('#input:enabled');
  await input.fill('只发送一次');
  await page.click('#send');
  await page.locator('.message-status').filter({hasText:'等待桌面确认'}).waitFor();
  await input.fill('另一条草稿');
  await page.clock.fastForward(21000);
  await page.locator('.message-status').filter({hasText:'未确认是否送达'}).waitFor();
  ready = true;
  await page.evaluate(() => window.dispatchEvent(new Event('morai:foreground')));
  await page.clock.fastForward(9000);
  await page.locator('.message-status').filter({hasText:'已发送'}).waitFor();
  assert.equal(await input.inputValue(),'另一条草稿');
  assert.ok(checks > 0);
  assert.equal(posts,1);
  assert.deepEqual(errors,[]);
});

test('电脑排队回执持续核对直至真正提交，只有一个用户气泡', {skip: !chrome}, async t => {
  let ready = false, posts = 0;
  const {page,errors} = await openSidebarFixture(t, {
    threads:[{id:'aaaa',title:'排队'}],
    onStream(threadId, send) { send({threadId,connection:'live',canSend:true, turns:[],items:[]}); },
    async setup(page) {
      await page.clock.install();
      await page.route('**/api/threads/aaaa/send', route => {
        posts++;
        return route.fulfill({json:{status:'confirmed',stage:'deferred'}});
      });
      await page.route('**/api/threads/aaaa/send/*', route => route.fulfill({json:{status:'confirmed',stage:ready?undefined:'deferred'}}));
    }
  });
  await page.locator('#input:enabled').fill('保持这条排队消息');
  await page.click('#send');
  await page.locator('.message-status').filter({hasText:'电脑已接收'}).waitFor();
  ready = true;
  await page.clock.fastForward(8500);
  await page.locator('.message-status').filter({hasText:'已发送'}).waitFor();
  assert.equal(await page.locator('.userMessage').count(),1);
  assert.equal(posts,1);
  assert.deepEqual(errors,[]);
});
