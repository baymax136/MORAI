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

test('页面缩放与文字大小各自锁定，重置和远程同步只影响未锁定项', { skip: !chrome }, async t => {
  const { page, errors } = await openSidebarFixture(t);
  const open = async () => {
    await page.click('#settings-trigger');
    await page.click('#settings-open-full');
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

test('手机电脑名替代 MORAI，紧贴会话标题前方，桌面保留工作区名', { skip: !chrome }, async t => {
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
  assert.equal(await name.innerText(), '测试电脑');
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 780 });
    const label = await name.boundingBox();
    const thread = await title.boundingBox();
    const settings = await page.locator('#settings-trigger').boundingBox();
    const computer = await page.locator('#machine-trigger').boundingBox();
    const gap = thread.x - label.x - label.width;
    assert.ok(label.x <= 16 && gap > 0 && gap < 28 && Math.abs(label.y - thread.y) < 4, '电脑名与会话标题在顶栏左侧同行');
    assert.ok(thread.width > 0 && thread.x + thread.width < computer.x && computer.x < settings.x);
    assert.equal(await page.locator('#workspace-name').isVisible(), false);
    assert.equal(await page.locator('#thread-trigger').evaluate(el => getComputedStyle(el, '::before').content), '"/"');
    await page.click('#settings-trigger');
    const menu = await page.locator('#settings-menu').boundingBox();
    assert.ok(menu.x >= 0 && menu.x + menu.width <= width + 1, JSON.stringify({ width, menu }));
    await page.click('#settings-trigger');
  }
  await title.click();
  await page.locator('#sheet').waitFor();
  await page.click('#sheet-close');
  await page.setViewportSize({ width: 1240, height: 800 });
  assert.equal(await name.isVisible(), false);
  assert.equal(await page.locator('#workspace-name').isVisible(), true);
  assert.equal(await page.locator('#workspace-name').innerText(), 'MORAI');
  assert.deepEqual(errors, []);
});

test('手机顶栏名称不响应点击，工具栏隐藏整理键后直接显示模型和审批', { skip: !chrome }, async t => {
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
  await name.click();
  assert.equal(await name.innerText(), '测试电脑');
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
  assert.equal(await page.locator('#config-theme').isDisabled(), true);
  assert.equal(await page.locator('#config-show-voice').isDisabled(), true);
  await lock(page.locator('#config-browser'), 'theme').click();
  assert.equal(await page.locator('#config-theme').isEnabled(), true);
  assert.equal(await lock(more, 'pet-size').getAttribute('aria-pressed'), 'true');
  await more.locator('#quick-pet-studio').click();
  const studio = page.locator('#sheet .pet-studio');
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
  await check.click();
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

test('Codex 快速连接遵守设备选择、核对电脑身份，切换后取消旧激活', { skip: !chrome }, async t => {
  const original = 'c2cfd9b8-7a20-48fd-8ac1-44237be00241';
  const machine = { id: original, name: '电脑', agents: [{ id: 'codex', label: 'Codex' }], capabilities: { cdp: true } };
  const threads = ['first', 'slow', 'last'].map(id => ({ id, title: id, workspace: '项目', workspaceId: 'project' }));
  const lists = [], streams = [], attempts = [];
  let cancelled = false;
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
    const data = (value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/threads') {
      const expected = searchParams.get('forMachine');
      lists.push(expected);
      if (expected && expected !== machine.id) return data({ machine });
      return data({ machine, threads, workspaces: [{ id: 'project', name: '项目', count: 3 }] });
    }
    const id = pathname.split('/')[3];
    if (pathname.endsWith('/stream')) {
      streams.push(id);
      const connected = id === 'first';
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const state = { cdp: true, threadId: id, connection: connected ? 'live' : 'waiting',
        activation: connected ? undefined : 'available', turns: [], items: [] };
      return res.write('event: state\ndata: ' + JSON.stringify(state) + '\n\n');
    }
    if (pathname.endsWith('/activate')) {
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
  const started = page.waitForRequest(request => request.url().endsWith('/slow/activate'));
  await select('slow');
  await started;
  await select('last');
  await page.locator('#composer-connection-text').filter({ hasText: '目标仍在加载' }).waitFor();
  assert.deepEqual(lists, [original]);
  assert.deepEqual(attempts, ['slow', 'last']);
  await page.locator('#composer-reconnect').click();
  await page.locator('#composer-connection-text').filter({ hasText: '目标仍在加载' }).waitFor();
  assert.equal(cancelled, true);
  assert.deepEqual(attempts, ['slow', 'last', 'last']);
  machine.id = 'ceee9f28-21ed-4112-9ed9-9029402cd842';
  await page.goto(url);
  await page.locator('#choose-clients').waitFor();
  assert.deepEqual(lists, [original, original]);
  assert.deepEqual(streams, ['first', 'slow', 'last']);
  assert.deepEqual(errors, []);
});

test('opening the app chooses a conversation without opening the picker', { skip: !chrome }, async t => {
  const threads = [{ id: 'first', title: '第一条会话' }, { id: 'desktop', title: '桌面会话' }, { id: 'last', title: '上次的会话' }];
  const chats = threads.map(({ title }, i) => ({ id: `11111111-2222-3333-4444-55555555555${i}`, title }));
  const machine = { id: 'fixture', name: 'Fixture', capabilities: {} };
  let codexDesktop = 'desktop';
  let chatgptDesktop = chats[1].id;
  let empty = false;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/threads') return data({ threads: empty ? [] : threads, workspaces: [], desktopThreadId: codexDesktop, machine });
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
  await expectConversation('thread', 'desktop');
  codexDesktop = 'first';
  await page.reload();
  await expectConversation('thread', 'first');
  await page.goto(origin + '/?thread=last');
  await expectConversation('thread', 'last');
  await page.reload();
  await expectConversation('thread', 'last');
  codexDesktop = 'deleted';
  await page.goto(origin);
  await expectConversation('thread', 'last');
  await page.evaluate(() => localStorage.setItem('morai:last-thread:fixture', 'deleted'));
  await page.goto(origin + '/?thread=deleted');
  await expectConversation('thread', 'first');
  empty = true;
  await page.goto(origin);
  await page.getByText('暂无 Codex 会话。', { exact: true }).waitFor({ timeout: 8000 });
  assert.equal(await page.locator('#sheet').evaluate(sheet => sheet.open), false);

  await page.goto(origin + '/?mode=chatgpt');
  await expectConversation('chat', chats[1].id);
  chatgptDesktop = undefined;
  await page.reload();
  await expectConversation('chat', chats[1].id);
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

test('聚合额度环跟随会话切换，详情保留所有成员的额度与可用数', { skip: !chrome }, async t => {
  const machine = { id: 'fixture', agents: [
    { id: 'kimi-pool', client: 'kimi', label: 'Kimi Code · 聚合', capabilities: { quota: true } }
  ] };
  const quota = { available: 2, pool: [
    { id: 'kimi', label: '默认', available: true, percent: 80 },
    { id: 'kimi-2', label: '工作', available: true, percent: 24, windows: [
      { id: '5h', label: '5小时额度', percent: 24 }, { id: 'weekly', label: '周额度', percent: 71 }
    ] }
  ] };
  let publish;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname.endsWith('/threads')) return data({ threads: [{ id: 'test', title: '测试' }], workspaces: [], machine });
    if (pathname.endsWith('/rate-limits')) return data(quota);
    if (pathname === '/api/quotas') return data({ quotas: { 'kimi-pool': quota } });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      publish = id => res.write('event: state\ndata: ' + JSON.stringify({
        threadId: 'test', connection: 'live', items: [], turns: [], approvals: [], questions: [], pool: { id }
      }) + '\n\n');
      return publish('kimi-2');
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 710 } });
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
  publish('kimi');
  await page.locator('#quota .usage-circle').filter({ hasText: '80%' }).waitFor();
  assert.match(await page.getAttribute('#quota', 'title'), /默认/);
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
  await page.locator('#mode-chatgpt').click();
  await page.locator('#chatgpt-messages .speak-button').click();
  await bar.getByRole('button', { name: '移除当前朗读' }).click();
  await page.locator('#mode-codex').click();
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
  await page.locator('#mode-codex').click();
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

  await page.goto(origin + '/?thread=current');
  await page.locator('#input:enabled').fill(question.text);
  await page.click('#send');
  await page.locator('#messages').getByText('上次的完整存档。', { exact: true }).waitFor();
  publish([...previous, question, answer]);
  await page.waitForFunction(() => spoken.length > 0);
  assert.deepEqual(await page.evaluate(() => spoken), [answer.text]);
  assert.deepEqual(errors, []);
});


async function openSidebarFixture(t, { holdThreads, threads = [], onStream, setup } = {}) {
  const machine = { id: 'fixture', name: '测试电脑', agents: [{ id: 'codex', label: 'Codex' }], capabilities: {} };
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
        return onStream(pathname.split('/').at(-2), state => res.write('event: state\ndata: ' + JSON.stringify(state) + '\n\n'), () => res.end());
      }
    }
    if (pathname.startsWith('/api/')) return data({});
    return serveFrontend(pathname, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { holdThreads?.resolve(); server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1380, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('morai:client-list:v1:browser:fixture', '["codex"]'));
  await setup?.(page);
  await page.goto('http://127.0.0.1:' + server.address().port + '/');
  return { page, requests, errors };
}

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
