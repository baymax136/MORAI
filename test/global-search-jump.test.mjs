import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';
import { createThreadReads } from '../lib/thread-reads.mjs';
import { searchThreadTranscripts } from '../lib/thread-search.mjs';

const chrome = [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'
].find(existsSync);

const contentTypes = { html: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', svg: 'image/svg+xml' };
const modules = new Map([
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

test('Codex request sheet stays open for choices, errors and follow-ups, then closes after submission', { skip: !chrome }, async t => {
  const machine = { id: 'test', capabilities: { remoteControl: true } };
  let question = 1, selected = false, sends = 0;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const data = (value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/api/machine') return data(machine);
    if (pathname === '/api/threads') return data({ threads: [{ id: 't', title: '测试' }], workspaces: [], machine });
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.write('event: state\ndata: {"connection":"live","cdp":true,"items":[],"turns":[],"approvals":[],"otherRequests":1}\n\n');
    }
    if (pathname.endsWith('/native-panels')) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const { control } = JSON.parse(raw);
      if (control === 'choice') selected = true;
      if (control === 'send') {
        sends++;
        if (sends === 1) return data({ error: '发送失败，请重试。' }, 409);
        if (sends === 2) { question++; selected = false; }
      }
      // A desktop transition can leave the old panel visible for one more snapshot.
      if (sends === 3 && !control) return data({ panels: [] });
      return data({ panels: [{
        key: 'panel-' + question, heading: '第 ' + question + ' 题', question: true, fields: [],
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
  await send.click();
  await sheet.getByText('发送失败，请重试。').waitFor();
  assert.equal(await sheet.locator('.native-request-option').getAttribute('aria-pressed'), 'true');
  await send.click();
  await sheet.getByText('第 2 题').waitFor();
  await choice.click();
  await send.click();
  await sheet.waitFor({ state: 'hidden' });
  assert.equal(sends, 3);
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

test('Kimi quota exhaustion stops the activity indicator and shows one error before the next turn', { skip: !chrome }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-kimi-quota-'));
  const id = 'quota-session';
  const dir = join(home, 'sessions', 'test', id);
  const wire = join(dir, 'wire.jsonl');
  const append = (...rows) => appendFile(wire, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(dir, { recursive: true });
  await append({ type: 'turn.prompt', turnId: 1, promptId: 'first', input: [{ type: 'text', text: '检查进度' }] });
  const prompts = { active: { prompt_id: 'first', status: 'running' }, queued: [] };
  const provider = createKimiProvider({ home, acpClient: { close: async () => {} }, kapClient: {
    available: () => true, close: async () => {},
    findSession: async () => ({ session: { id, activity: 'turn' }, prompts })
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
  await page.goto(`http://127.0.0.1:${server.address().port}/?agent=kimi&thread=${id}`);
  await page.locator('#activity').waitFor();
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
    await page.goto(`http://127.0.0.1:${server.address().port}/?${query}`);
    const button = page.locator(chat ? '#chatgpt-follow-ups' : '#generate-follow-ups');
    await button.waitFor();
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
  assert.equal(await bar.evaluate(node => node.scrollWidth <= node.clientWidth), true);
  assert.equal(await list.first().evaluate(node => node.scrollWidth <= node.clientWidth), true);
  await list.first().locator('.tts-track').click();
  assert.equal(await page.evaluate(() => speechSynthesis.paused), false);
  await page.locator('#sheet-close').click();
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
  await page.getByRole('button', { name: '清空列表' }).click();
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
