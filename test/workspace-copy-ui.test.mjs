import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createAccountStore } from '../lib/accounts.mjs';
import { createContinuityProvider } from '../lib/providers/continuity.mjs';
import { loadOrCreateHostIdentity } from '../lib/relay-devices.mjs';
import { createRelayAuthStore } from '../relay-server/auth-store.mjs';
import { createRelayServer } from '../relay-server/server.mjs';

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

import { randomUUID } from 'node:crypto';

async function host(t, name, { relayConfig, legacyCount = 0, events = [] } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'morai-copy-ui-'));
  const data = join(dir, 'data');
  const home = join(dir, 'kimi');
  const cwd = join(dir, 'Project');
  const machineId = randomUUID();
  const session = 'session_' + randomUUID();
  const sessionDir = join(home, 'sessions', 'proj1', session);
  await mkdir(cwd);
  await mkdir(data);
  if (legacyCount) {
    const legacy = createContinuityProvider({ client: 'kimi', moraiData: data, lookup: () => null });
    const workspace = join(dir, 'ERP');
    await mkdir(workspace);
    await writeFile(join(workspace, 'keep.txt'), 'original');
    legacy.importConversations(Array.from({ length: legacyCount }, (_, i) => ({
      title: '旧会话 ' + (i + 1), cwd: workspace,
      history: { turns: [{ id: 't', status: 'completed' }], items: [
        { id: 'q', turnId: 't', kind: 'userMessage', text: '历史问答 ' + (i + 1) }
      ] }
    })), 'kimi');
    await legacy.close();
  }
  await mkdir(join(sessionDir, 'agents', 'main'), { recursive: true });
  await writeFile(join(data, 'machine.json'), JSON.stringify({ id: machineId }));
  const identity = relayConfig && await loadOrCreateHostIdentity(data, machineId);
  if (relayConfig) await writeFile(join(data, 'relay-config.json'), JSON.stringify(relayConfig));
  await writeFile(join(cwd, 'hello.txt'), name);
  await writeFile(join(home, 'projects.json'), JSON.stringify({ version: 2,
    projects: { proj1: { root: cwd, name: '示例项目', created_at: 1700000000000, last_opened_at: 1700000005000 } } }));
  await writeFile(join(sessionDir, 'state.json'), JSON.stringify({
    id: session, version: 2, cwd, title: '项目会话', lastPrompt: '跨电脑示例', lastTurnReason: 'completed',
    createdAt: 1700000001000, updatedAt: 1700000099000
  }));
  await writeFile(join(sessionDir, 'agents', 'main', 'wire.jsonl'), [
    { type: 'turn.prompt', turnId: 't1', input: [{ type: 'text', text: '跨电脑示例' }], timestamp: 1700000002000 },
    ...events.map(event => ({ type: 'context.append_loop_event', event })),
    { type: 'turn.ended', turnId: 't1', reason: 'completed', timestamp: 1700000006400 }
  ].map(i => JSON.stringify(i)).join('\n') + '\n');
  const store = createAccountStore(data);
  const extra = store.create({ client: 'kimi', label: '测试备号' });
  for (const path of [home, extra.homeDir]) await writeFile(join(path, 'config.toml'), 'api_key = "dummy-local"\n');
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const origin = 'http://127.0.0.1:' + socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['server.mjs', '--host', '127.0.0.1', '--port', new URL(origin).port,
    '--kimi-home', home, '--kimi-cli', join(dir, 'no-cli')], {
    cwd: new URL('../', import.meta.url), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, MORAI_DATA_DIR: data, MORAI_ENABLED_ENGINES: 'kimi', MORAI_CODEX_RECOVERY: '1',
      MORAI_CDP_ENDPOINT: '', MORAI_SHARED_APP_SERVER_URL: '', MORAI_SHARED_APP_SERVER_TOKEN: '' }
  });
  const finished = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await finished;
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  const path = origin + '/api/configuration/copy/targets';
  let response;
  for (let i = 0; i < 120 && child.exitCode == null; i++) {
    response = await fetch(path, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
    if (response) break;
    await delay(100);
  }
  assert.equal(response?.status, 401, errors);
  const { code } = JSON.parse(await readFile(join(data, 'pairing.json')));
  return { origin, code, dir, machineId, session, extra, cwd, home, hostId: identity?.hostId, fingerprint: identity?.fingerprint };
}

async function pairedPage(t, options) {
  const source = await host(t, 'source', options);
  const target = await host(t, 'target');
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 830 } });
  const page = await context.newPage();
  await context.route('**/api/quotas*', route => route.fulfill({ json: { quotas: {} } }));
  await context.route('**/api/agents/*/rate-limits*', route => route.fulfill({ json: {} }));
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(7000);
  for (const { origin, code } of [source, target]) {
    const res = await page.request.post(origin + '/api/pair', { data: { code }, headers: { origin } });
    assert.equal(res.status(), 200);
  }
  await page.addInitScript(({ source, target }) => {
    localStorage.setItem('morai:client-list:v1:browser:' + source.machineId, '["kimi"]');
    localStorage.setItem('morai:client-list:v1:browser:' + target.machineId, '["kimi"]');
    localStorage.setItem('morai:machines', JSON.stringify([{ id: target.machineId, origin: target.origin, name: '接收机' }]));
  }, { source, target });
  return { source, target, page, errors };
}

async function enablePool(page, source) {
  await page.goto(source.origin + '/settings#config-accounts');
  await page.locator('#kimi-pool-enabled').check();
  await page.locator('#kimi-pool-members input[value=kimi]').check();
  await page.locator('#kimi-pool-members input[value="' + source.extra.id + '"]').check();
  const saved = page.waitForResponse(r => r.url().endsWith('/api/configuration/kimi-pool'));
  await page.locator('#kimi-pool-save').click();
  const poolResponse = await saved;
  assert.ok(poolResponse.ok(), poolResponse.ok() ? '' : await poolResponse.text());
}

const browserCase = { skip: !chrome || !['win32', 'darwin'].includes(process.platform), timeout: 50000 };

test('手机在 Kimi 聚合首条消息前保存模型和权限，下一条新会话自动应用且不改普通账号', browserCase, async t => {
  const { source, page, errors } = await pairedPage(t);
  const { home, origin, machineId, cwd } = source;
  await writeFile(join(home, 'config.toml'), 'api_key = "dummy-local"\ndefault_model = "one"\n[models.one]\n[models.two]\nsupport_efforts = ["low","high"]\n');
  await enablePool(page, source);
  await page.addInitScript(id => localStorage.setItem('morai:client-list:v1:browser:' + id, '["kimi-pool"]'), machineId);
  const url = origin + '/api/agents/kimi-pool/threads';
  const create = async () => {
    const response = await page.request.post(url, { headers: { origin }, data: { cwd, requestId: randomUUID() } });
    assert.equal(response.status(), 201, await response.text());
    return (await response.json()).threadId;
  };
  const id = await create();
  await page.goto(origin + '/?agent=kimi-pool&thread=' + id);
  await page.locator('#input:enabled').waitFor();
  await page.click('#model-trigger');
  await page.getByLabel('模型', { exact: true }).selectOption('two');
  await page.getByLabel('推理强度', { exact: true }).selectOption('high');
  await page.getByLabel(/同时设为 Kimi Code · 聚合/).check();
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  await page.locator('#sheet').waitFor({ state: 'hidden' });
  await page.locator('#approval-trigger').click();
  await page.locator('#permission-popover [data-mode-id="plan"]').click();
  await page.locator('#permission-popover').waitFor({ state: 'hidden' });
  await page.locator('#approval-trigger').click();
  await page.getByRole('button', { name: '设为新建会话默认', exact: true }).click();
  await page.locator('#permission-popover').waitFor({ state: 'hidden' });
  const { clients } = await (await page.request.get(origin + '/api/client-defaults')).json();
  assert.equal(clients.kimi.permissionMode, '');
  assert.equal(clients.kimi.model, '');
  assert.equal(clients['kimi-pool'].permissionMode, 'plan');
  const next = await create();
  await page.goto(origin + '/?agent=kimi-pool&thread=' + next);
  await page.locator('#model-label').getByText('two', { exact: true }).waitFor();
  assert.match(await page.locator('#effort').innerText(), /高/);
  assert.match(await page.locator('#policy-label').innerText(), /规划/);
  const rows = JSON.parse(await readFile(join(source.dir, 'data', 'kimi-pool', 'threads.json')));
  assert.ok(rows.every(row => !row.nativeId && !row.accountId));
  assert.deepEqual(errors, []);
});

async function relayPage(t, { targetAllowsConfiguration = true } = {}) {
  const authStore = await createRelayAuthStore({ sqlitePath: ':memory:', trialDays: 3, allowRegistration: true });
  t.after(() => authStore.close());
  const credentials = { email: 'copy-switch@example.com', password: 'switch-test-password' };
  const { user, relayKey } = await authStore.registerUser(credentials);
  await authStore.adminUpdateUser(user.id, { plan: 'basic' });
  const relay = createRelayServer({ authStore, staticDir: '', stunUrls: [], logger: { log() {} } });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => relay.close());
  const origin = 'http://127.0.0.1:' + port;
  const config = { enabled: true, relays: [origin], accessToken: relayKey, enableP2p: false, policy: { allowConfiguration: true } };
  const source = await host(t, 'source', { relayConfig: config });
  const target = await host(t, 'target', { relayConfig: { ...config, policy: { allowConfiguration: targetAllowsConfiguration } } });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 420, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(9500);
  await page.addInitScript(ids => {
    for (const id of ids) localStorage.setItem('morai:client-list:v1:browser:' + id, '["kimi"]');
  }, [source.machineId, target.machineId]);
  await page.goto(origin + '/?view=home');
  await page.locator('#relay-email').fill(credentials.email);
  await page.locator('#relay-password').fill(credentials.password);
  await page.locator('#relay-account-submit').click();
  await page.locator('#relay-host-list .relay-host-card').filter({ hasText: source.fingerprint }).getByRole('button', { name: '连接' }).click();
  const waitHost = host => page.waitForFunction(id => window.__moraiRelay?.getStatus?.().hostId === id, host.hostId);
  await waitHost(source);
  return { origin, page, source, target, errors, waitHost };
}

test('手机通过已配对的加密中继可浏览和核对电脑文件夹，仍须确认远端路径并遵守各电脑的访问策略', browserCase, async t => {
  const { page, source, target, errors, waitHost } = await relayPage(t, { targetAllowsConfiguration: false });
  const folder = join(source.cwd, '测试 目录');
  await mkdir(folder);
  const url = '/api/workspaces/folders';
  const unauthenticated = await fetch(source.origin + url, {
    method: 'POST', headers: { origin: source.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: source.cwd })
  });
  assert.equal(unauthenticated.status, 401);
  const post = (url, body) => page.evaluate(async ({ url, body }) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  }, { url, body });
  const { status, data: listing } = await post(url, { path: source.cwd });
  assert.equal(status, 200);
  assert.ok(listing.folders.some(item => item.name === '测试 目录' && item.path === join(listing.path, '测试 目录')));
  const { data: match } = await post('/api/workspaces/folder-match', { name: '测试 目录', roots: [source.cwd] });
  assert.equal(match.local, false);
  assert.ok(match.matches.some(item => item.path === folder));

  await page.locator('#machine-trigger').click();
  await page.locator('.machine-choice[aria-current="false"]').filter({ hasText: target.fingerprint }).click();
  await waitHost(target);
  for (const route of [url, '/api/workspaces/folder-match', '/api/agents/codex/workspaces/folders']) {
    const result = await post(route, { path: target.cwd });
    assert.equal(result.status, 403);
    assert.equal(result.data.code, 'RELAY_POLICY_BLOCKED');
  }
  assert.deepEqual(errors, []);
});

test('公网界面后台直传时切换到另一台电脑或刷新，仍能认回同一任务和接收结果', {
  ...browserCase, timeout: 75000
}, async t => {
  const { origin, page, source, target, errors, waitHost } = await relayPage(t);
  const key = 'morai:copy-tasks:' + source.machineId;
  const first = () => page.evaluate(key => JSON.parse(localStorage.getItem(key))[0], key);
  async function start(name, mode) {
    await page.goto(origin + '/?agent=kimi&thread=' + source.session + '&relayHost=' + source.hostId);
    await page.locator('#thread-trigger').click();
    // Pause only the browser's next control message, leaving both real
    // servers and the actual encrypted LAN / relay streams running.
    await page.evaluate(({ mode, id }) => {
      const relay = window.__moraiRelay;
      const open = relay.openCopy.bind(relay);
      relay.openCopy = (...args) => {
        const conn = open(...args);
        const call = conn.call.bind(conn);
        conn.call = async (action, body) => {
          if (!window.transferGate && (mode === 'lan' ? (args[0] === id && action === 'status') : action === 'write')) {
            await new Promise(resolve => { window.transferGate = resolve; });
          }
          return call(action, body);
        };
        return conn;
      };
    }, { mode, id: source.hostId });
    await page.getByRole('button', { name: '项目会话 的选项' }).first().click();
    await page.getByRole('button', { name: '复制会话到另一台电脑' }).click();
    await page.locator('#copy-machine').selectOption(target.hostId);
    await page.getByRole('button', { name: '连接目标电脑' }).click();
    await page.locator('#copy-mode').selectOption('project');
    await page.locator('#copy-transport').selectOption(mode);
    await page.locator('#copy-directory').fill(target.dir);
    await page.locator('#copy-folder-name').fill(name);
    await page.getByRole('button', { name: '检查复制内容' }).click();
    await page.getByRole('button', { name: '确认复制' }).click();
    await page.waitForFunction(() => !!window.transferGate);
    const task = await first();
    assert.deepEqual(Object.keys(task.resume).sort(), ['mode', 'receiverId', 'sourceId']);
    assert.doesNotMatch(JSON.stringify(task), /sessionToken|relaySessionToken|accessToken|"token"|"key"/);
    assert.equal(task.status, 'running');
    return task.id;
  }
  async function check(id, name) {
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))[0].status !== 'running', key);
    const row = await first();
    assert.equal(row.id, id);
    assert.equal(row.status, 'done', row.error);
    assert.equal(row.dest, join(target.dir, name));
    assert.equal(await readFile(join(row.dest, 'hello.txt'), 'utf8'), 'source');
    assert.equal(row.sessionCount, 1);
  }
  const switching = await start('Switched', 'lan');
  await page.getByRole('button', { name: /后台运行/ }).click();
  await page.locator('#machine-trigger').click();
  await page.locator('.machine-choice[aria-current="false"]').filter({ hasText: target.fingerprint }).click();
  await waitHost(target);
  await page.evaluate(() => window.transferGate());
  await check(switching, 'Switched');
  await page.reload();
  await waitHost(target);
  await page.locator('#activity-trigger').click();
  await page.locator('.activity-tabs button[data-tab="transfers"]').click();
  const sourceGroup = page.locator('.task-history-group[data-machine="' + source.machineId + '"]');
  await sourceGroup.locator('.copy-task-card[data-status="done"]').filter({ hasText: 'Switched' }).waitFor();
  assert.equal(await sourceGroup.getByText('当前电脑').count(), 0);
  await sourceGroup.getByRole('button', { name: '同步文件' }).click();
  assert.equal(await page.locator('#sync-local-dir').inputValue(), source.cwd);
  assert.equal(await page.locator('#sync-remote-dir').inputValue(), join(target.dir, 'Switched'));
  assert.equal(await page.evaluate(id => localStorage.getItem('morai:copy-tasks:' + id), target.machineId), null);
  const reloading = await start('Reloaded', 'lan');
  await page.reload();
  await check(reloading, 'Reloaded');
  const relayed = await start('Relayed', 'relay');
  await page.reload();
  await check(relayed, 'Relayed');
  assert.equal(await page.evaluate(k => JSON.parse(localStorage.getItem(k)).length, key), 3);
  assert.equal(JSON.parse(await readFile(join(target.dir, 'data', 'kimi-inbox', 'threads.json'))).length, 3);
  assert.deepEqual(errors, []);
});

test('两台 MORAI 直连，手机配置 Kimi 聚合并复制项目到指定目录', browserCase, async t => {
  const { source, target, page, errors } = await pairedPage(t, { events: [
    { type: 'content.part', part: { type: 'think', think: '先查看文件' } },
    { type: 'tool.call', toolCallId: 'cmd', name: 'Bash', args: { command: 'npm test' } },
    { type: 'tool.result', toolCallId: 'cmd', result: { output: '测试命令输出' } },
    { type: 'tool.call', toolCallId: 'read', name: 'Read', args: { path: 'hello.txt' } },
    { type: 'tool.result', toolCallId: 'read', result: { output: '工具读取结果' } },
    { type: 'tool.call', toolCallId: 'edit', name: 'Edit', args: { file_path: 'hello.txt', old_string: '旧行', new_string: '新行' } },
    { type: 'tool.result', toolCallId: 'edit', result: { output: 'ok' } },
    { type: 'content.part', part: { type: 'text', text: '## 检查结果\n\n**通过**' } }
  ] });
  await enablePool(page, source);
  await page.goto(source.origin + '/?agent=kimi&thread=' + source.session);
  await page.locator('#thread-trigger').click();
  await page.getByRole('button', { name: '项目会话 的选项' }).first().click();
  await page.getByRole('button', { name: '复制会话到另一台电脑' }).click();
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: '连接目标电脑' }).click();
  const receiver = await popup;
  await receiver.locator('#allow').click();
  await page.locator('#copy-mode').selectOption('project');
  await page.locator('#copy-directory').fill(target.dir);
  await page.getByRole('button', { name: '选择电脑上的文件夹' }).click();
  await page.getByRole('button', { name: '使用此文件夹' }).click();
  await page.locator('#copy-folder-name').fill('Copied');
  await page.getByRole('button', { name: '检查复制内容' }).click();
  await page.getByRole('button', { name: '确认复制' }).click();
  await page.getByText(/复制完成 · 1 条会话/).waitFor();
  assert.equal(await readFile(join(target.dir, 'Copied', 'hello.txt'), 'utf8'), 'source');
  // 转移完成后顶部进度圆环自动隐藏，页面弹出完成提示，且可在消息中心「转移」和「下载」标签页查看
  assert.equal(await page.locator('#copy-activity').isHidden(), true);
  await page.locator('.app-toast').filter({ hasText: /转移完成/ }).waitFor();
  await page.locator('.app-toast .app-toast-btn').click();
  await page.locator('.activity-tabs button[data-tab="transfers"][aria-pressed="true"]').waitFor();
  const doneCard = page.locator('.copy-task-card[data-status="done"]').filter({ hasText: /项目会话/ });
  await doneCard.waitFor();
  await doneCard.getByRole('button', { name: '同步会话' }).waitFor();
  await doneCard.getByRole('button', { name: '同步文件' }).click();
  await page.locator('#sync-direction').waitFor();
  assert.deepEqual(await page.locator('#sync-direction option').evaluateAll(opts => opts.map(o => o.value)), ['push', 'pull']);
  await page.getByRole('button', { name: '返回消息中心', exact: true }).click();
  await page.locator('.activity-tabs button[data-tab="downloads"]').click();
  await page.locator('.activity-tabs button[data-tab="downloads"][aria-pressed="true"]').waitFor();
  // 在消息中心注入一条失败转移记录，点击「重试」应立即出现新进行中卡片并顺利完成
  await page.locator('.activity-tabs button[data-tab="transfers"]').click();
  await page.evaluate(({ machineId, targetDir, targetOrigin, targetMachineId }) => {
    const key = 'morai:copy-tasks:' + machineId;
    const rows = JSON.parse(localStorage.getItem(key) || '[]');
    const sample = rows.find(r => r.retrySpec);
    if (!sample) throw new Error('missing sample retrySpec');
    rows.unshift({
      ...sample,
      id: 'failed-retry-test',
      status: 'error',
      phase: 'error',
      error: '模拟网络中断',
      retrySpec: {
        ...sample.retrySpec,
        destOrigin: targetOrigin,
        destMachineId: targetMachineId,
        directory: targetDir,
        name: 'CopiedRetry'
      },
      time: Date.now()
    });
    localStorage.setItem(key, JSON.stringify(rows));
  }, { machineId: source.machineId, targetDir: target.dir, targetOrigin: target.origin, targetMachineId: target.machineId });
  await page.reload();
  await page.locator('#activity-trigger').click();
  await page.locator('.activity-tabs button[data-tab="transfers"]').click();
  const failedCard = page.locator('.copy-task-card[data-status="error"]').filter({ hasText: /模拟网络中断/ });
  await failedCard.waitFor();
  const retryPopup = page.waitForEvent('popup');
  await failedCard.getByRole('button', { name: '重试' }).click();
  // 应立即出现「转移中」卡片（不等接收窗口确认完成）
  await page.locator('.copy-task-card[data-status="running"]').waitFor();
  const retryReceiver = await retryPopup;
  await retryReceiver.locator('#allow').click();
  await page.locator('.copy-task-card[data-status="done"]').filter({ hasText: /CopiedRetry/ }).waitFor();
  assert.equal(await readFile(join(target.dir, 'CopiedRetry', 'hello.txt'), 'utf8'), 'source');
  const result = await page.request.get(target.origin + '/api/agents/kimi-inbox/threads');
  const list = await result.json();
  assert.equal(list.threads.length, 2);
  const history = await page.request.get(target.origin + '/api/agents/kimi-inbox/threads/' + list.threads[0].id + '/history');
  assert.match(await history.text(), /跨电脑示例/);
  const account = await (await page.request.get(target.origin + '/api/agents/kimi/threads')).json();
  const imports = account.threads.filter(row => row.imported);
  assert.deepEqual(imports.map(row => row.id).sort(), list.threads.map(row => row.id).sort());
  const byAccount = await page.request.get(target.origin + '/api/agents/kimi/threads/' + imports[0].id + '/history');
  const saved = await byAccount.json();
  assert.equal(saved.items[0].text, '跨电脑示例');
  assert.equal(saved.items.at(-1).phase, 'final_answer');
  assert.equal(saved.items.at(-1).text, '## 检查结果\n\n**通过**');
  const other = target.origin + '/api/agents/' + target.extra.id + '/threads';
  assert.equal((await (await page.request.get(other)).json()).threads.some(row => row.imported), false);
  assert.equal((await page.request.get(other + '/' + imports[0].id + '/history')).status(), 404);
  assert.ok(account.workspaces.some(row => row.path === join(target.dir, 'CopiedRetry')));
  const projects = JSON.parse(await readFile(join(target.home, 'projects.json'))).projects;
  assert.equal(projects.proj1.name, '示例项目');
  assert.ok(Object.values(projects).some(p => p.root === join(target.dir, 'Copied')));
  await page.goto(target.origin + '/?agent=kimi&thread=' + imports[0].id);
  const reply = page.locator('.reply-turn .agentMessage[data-phase=final_answer]');
  await reply.locator('h2').filter({ hasText: '检查结果' }).waitFor();
  await page.reload();
  await reply.locator('strong').filter({ hasText: '通过' }).waitFor();
  await page.locator('.reply-turn .tool-stack > summary').click();
  await page.locator('.reasoning-entry').filter({ hasText: '先查看文件' }).waitFor();
  const tools = page.locator('.reply-turn .execution-card');
  assert.equal(await tools.count(), 2);
  for (const [i, text] of ['测试命令输出', '工具读取结果'].entries()) {
    await tools.nth(i).locator('summary').click();
    await tools.nth(i).locator('.full-output').filter({ hasText: text }).waitFor();
  }
  await page.locator('.file-summary > summary').click();
  await page.locator('.diff-file > summary').click();
  await page.locator('.diff-line.added').filter({ hasText: '+新行' }).waitFor();
  await page.locator('.diff-line.removed').filter({ hasText: '-旧行' }).waitFor();
  assert.deepEqual(errors, []);
});

test('旧版已接收的 79 条对话原地显示在 Kimi 目标账号，可整组转入聚合并保留原文件', browserCase, async t => {
  const { source, page, errors } = await pairedPage(t, { legacyCount: 79 });
  await enablePool(page, source);
  const index = async agent => (await page.request.get(source.origin + '/api/agents/' + agent + '/threads')).json();
  const ordinary = await index('kimi');
  assert.equal(ordinary.machine.agents.some(a => a.id === 'kimi-inbox'), false);
  const root = join(source.dir, 'ERP');
  assert.equal(ordinary.workspaces.find(w => w.path === root).count, 79);
  assert.equal(ordinary.threads.filter(t => t.imported).length, 79);
  assert.equal((await index(source.extra.id)).threads.filter(t => t.imported).length, 0);
  await page.goto(source.origin + '/?agent=kimi&thread=' + ordinary.threads.find(t => t.imported).id);
  await page.getByText(/^历史问答 \d+$/).first().waitFor();
  await page.locator('#thread-trigger').click();
  await page.getByRole('tab', { name: '按工作区' }).click();
  await page.getByRole('button', { name: 'ERP 的选项' }).first().click();
  await page.getByRole('button', { name: '转入本机聚合' }).click();
  await page.locator('#copy-account').waitFor();
  assert.equal(await page.locator('#copy-directory').inputValue(), root);
  await page.getByRole('button', { name: '检查复制内容' }).click();
  await page.getByRole('button', { name: '确认复制' }).click();
  await page.getByText(/复制完成 · 79 条会话/).waitFor();
  const group = await index('kimi-pool');
  assert.equal(group.threads.length, 79);
  assert.equal(group.workspaces.find(w => w.path === root).count, 79);
  assert.deepEqual(group.threads.map(t => t.title).sort(), ordinary.threads.filter(t => t.imported).map(t => t.title).sort());
  assert.equal((await index('kimi-inbox')).threads.length, 79);
  assert.equal((await index('kimi')).threads.filter(t => t.imported).length, 79);
  assert.deepEqual(await readdir(root), ['keep.txt']);
  assert.equal(await readFile(join(root, 'keep.txt'), 'utf8'), 'original');
  assert.deepEqual(errors, []);
});

test('远端聚合作为直接目标，本机工作区和单条会话可转入聚合，打开后能看到原始对话', browserCase, async t => {
  const { source, target, page, errors } = await pairedPage(t);
  await enablePool(page, target);
  await enablePool(page, source);
  async function chooseWorkspace() {
    await page.goto(source.origin + '/?agent=kimi&thread=' + source.session);
    await page.locator('#thread-trigger').click();
    await page.getByRole('tab', { name: '按工作区' }).click();
    await page.getByRole('button', { name: '示例项目 的选项' }).first().click();
  }
  await chooseWorkspace();
  await page.getByRole('button', { name: '复制工作区到另一台电脑' }).click();
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: '连接目标电脑' }).click();
  await (await popup).locator('#allow').click();
  await page.locator('#copy-account').selectOption('kimi-pool');
  await page.locator('#copy-mode').selectOption('project');
  await page.locator('#copy-directory').fill(target.dir);
  await page.locator('#copy-folder-name').fill('PoolProject');
  const confirm = async () => {
    await page.getByRole('button', { name: '检查复制内容' }).click();
    await page.getByRole('button', { name: '确认复制' }).click();
    await page.getByText(/复制完成 · 1 条会话/).waitFor();
  };
  await confirm();
  const poolIndex = async host => (await page.request.get(host.origin + '/api/agents/kimi-pool/threads')).json();
  const remote = await poolIndex(target);
  assert.equal(remote.threads.length, 1);
  assert.equal(remote.workspaces.find(w => w.id === remote.threads[0].workspaceId).path, join(target.dir, 'PoolProject'));
  assert.equal(await readFile(join(target.dir, 'PoolProject', 'hello.txt'), 'utf8'), 'source');
  assert.equal(remote.machine.agents.some(a => a.id === 'kimi-inbox'), false);
  assert.equal((await (await page.request.get(target.origin + '/api/agents/kimi/threads')).json()).threads.length, 1);
  const before = await readdir(source.cwd);
  await chooseWorkspace();
  await page.getByRole('button', { name: '转入本机聚合' }).click();
  await page.locator('#copy-account').waitFor();
  await page.getByRole('button', { name: '从已有工作区选择' }).click();
  await page.locator('#copy-existing-workspace').selectOption(source.cwd);
  assert.equal(await page.locator('#copy-account').inputValue(), 'kimi-pool');
  assert.equal(await page.locator('#copy-directory').inputValue(), source.cwd);
  await confirm();
  const local = await poolIndex(source);
  assert.equal(local.threads.length, 1);
  assert.equal(local.workspaces.find(w => w.id === local.threads[0].workspaceId).path, source.cwd);
  assert.deepEqual(await readdir(source.cwd), before);
  await page.getByRole('button', { name: '打开「Kimi Code · 聚合」会话' }).click();
  await page.waitForFunction(id => location.search.includes(id), local.threads[0].id);
  await page.getByText('跨电脑示例', { exact: true }).first().waitFor();
  await page.goto(source.origin + '/?agent=kimi&thread=' + source.session);
  await page.locator('#thread-trigger').click();
  await page.getByRole('button', { name: '项目会话 的选项' }).first().click();
  await page.getByRole('button', { name: '转入本机聚合' }).click();
  await page.locator('#copy-account').waitFor();
  await confirm();
  assert.deepEqual((await poolIndex(source)).threads.map(t => t.id), [local.threads[0].id]);
  await page.locator('.app-toast .app-toast-btn').last().click();
  const sessionCard = page.locator('.copy-task-card[data-status="done"]').first();
  assert.equal(await sessionCard.getByRole('button', { name: '同步文件' }).count(), 0);
  page.once('dialog', dialog => dialog.accept());
  await sessionCard.getByRole('button', { name: '同步会话' }).click();
  await page.locator('.copy-task-card[data-status="done"]').filter({ hasText: '[会话同步]' }).waitFor();
  assert.deepEqual((await poolIndex(source)).threads.map(t => t.id), [local.threads[0].id]);
  assert.deepEqual(await readdir(source.cwd), before);
  assert.deepEqual(errors, []);
});

test('手机选择工作区部分会话、Git 和大文件，再按目录增量推送和按文件回传', {
  skip: !chrome || !['win32', 'darwin'].includes(process.platform), timeout: 60000
}, async t => {
  const { source, target, page, errors } = await pairedPage(t);
  const second = join(source.home, 'sessions', 'proj1', 'session_' + randomUUID());
  await mkdir(second);
  await writeFile(join(second, 'state.json'), JSON.stringify({ cwd: source.cwd, title: '不复制这条会话' }));
  await writeFile(join(second, 'wire.jsonl'), [
    { type: 'turn.prompt', turnId: 't2', input: '不复制这条会话' }, { type: 'turn.ended', reason: 'completed' }
  ].map(row => JSON.stringify(row)).join('\n'));
  await mkdir(join(source.cwd, '.git'));
  await writeFile(join(source.cwd, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await mkdir(join(source.cwd, 'backend', '.git'), { recursive: true });
  await writeFile(join(source.cwd, 'backend', '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await writeFile(join(source.cwd, 'backend', 'source.txt'), 'keep');
  await mkdir(join(source.cwd, 'node_modules'));
  await writeFile(join(source.cwd, 'node_modules', 'dep.txt'), 'exclude');
  await writeFile(join(source.cwd, 'exclude.bin'), Buffer.alloc(2 * 1048576));
  await writeFile(join(source.cwd, 'keep.bin'), Buffer.alloc(600000));
  const copied = join(target.dir, 'Subset');
  const approve = async button => {
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: button, exact: true }).click()]);
    await popup.locator('#allow').click();
  };
  const noOverflow = async () => assert.equal(await page.locator('.copy-review').evaluate(node =>
    node.scrollWidth <= node.clientWidth + 1 && node.closest('dialog').scrollWidth <= node.closest('dialog').clientWidth + 1), true);
  await page.goto(source.origin + '/?agent=kimi&thread=' + source.session);
  await page.locator('#thread-trigger').click();
  await page.getByRole('tab', { name: '按工作区' }).click();
  await page.getByRole('button', { name: '示例项目 的选项' }).first().click();
  await page.getByRole('button', { name: '复制工作区到另一台电脑' }).click();
  await approve('连接目标电脑');
  await page.locator('#copy-mode').selectOption('project');
  await page.locator('#copy-directory').fill(target.dir);
  await page.locator('#copy-folder-name').fill('Subset');
  assert.equal(await page.locator('#copy-include-git').isChecked(), false);
  await page.locator('#copy-include-git').check();
  assert.equal(await page.locator('#copy-include-build').isChecked(), false);
  await page.getByRole('button', { name: '检查复制内容' }).click();
  await page.locator('#copy-thread-selection summary').click();
  await page.getByRole('checkbox', { name: '不复制这条会话' }).uncheck();
  const git = page.locator('#copy-git-selection');
  await git.getByRole('checkbox', { name: 'backend/.git' }).uncheck();
  assert.equal(await git.getByRole('checkbox', { name: '.git', exact: true }).isChecked(), true);
  await git.locator('summary').click();
  const large = page.locator('#copy-large-files');
  await large.getByLabel('最小文件大小').selectOption('1');
  await large.getByRole('button', { name: '取消全选' }).click();
  await large.getByLabel('最小文件大小').selectOption('0.5');
  assert.equal(await large.getByRole('checkbox', { name: 'exclude.bin' }).isChecked(), false);
  assert.equal(await large.getByRole('checkbox', { name: 'keep.bin' }).isChecked(), true);
  await noOverflow();
  await page.getByRole('button', { name: '确认复制' }).click();
  await page.getByText(/复制完成 · 1 条会话/).waitFor();
  assert.ok(existsSync(join(copied, '.git', 'HEAD')) && existsSync(join(copied, 'keep.bin')));
  assert.ok(!existsSync(join(copied, 'backend', '.git')) && existsSync(join(copied, 'backend', 'source.txt')));
  assert.ok(!existsSync(join(copied, 'node_modules')) && !existsSync(join(copied, 'exclude.bin')));
  const inbox = await (await page.request.get(target.origin + '/api/agents/kimi-inbox/threads')).json();
  assert.deepEqual(inbox.threads.map(row => row.title), ['项目会话']);
  await page.locator('.app-toast .app-toast-btn').click();
  const cards = page.locator('.copy-task-card[data-status="done"]');
  await cards.first().waitFor();
  const retry = await page.evaluate(id => JSON.parse(localStorage.getItem('morai:copy-tasks:' + id))[0].retrySpec, source.machineId);
  assert.deepEqual(retry.selection, { threadIds: [source.session], gitRepositories: ['.git'], excludedFiles: ['exclude.bin'] });
  assert.equal(retry.includeGit, true);
  await mkdir(join(source.cwd, 'features', 'nested'), { recursive: true });
  await writeFile(join(source.cwd, 'features', 'one'), 'one');
  await writeFile(join(source.cwd, 'features', 'nested', 'two'), 'two');
  await writeFile(join(source.cwd, 'hello.txt'), 'do not overwrite');
  await writeFile(join(source.cwd, 'single.txt'), 'single');
  await cards.first().getByRole('button', { name: '同步文件' }).click();
  await approve('比对差异');
  const sync = page.locator('#sync-selection');
  assert.equal(await sync.getByRole('checkbox', { name: 'exclude.bin' }).isChecked(), false);
  await sync.getByRole('button', { name: '取消全选' }).click();
  assert.equal(await page.getByRole('button', { name: '确认增量推送' }).isDisabled(), true);
  await sync.getByRole('checkbox', { name: 'features', exact: true }).check();
  await sync.getByRole('checkbox', { name: 'single.txt' }).check();
  await sync.getByRole('button', { name: '进入 features' }).click();
  await sync.getByRole('checkbox', { name: 'features/one' }).uncheck();
  await sync.getByRole('button', { name: '上一级' }).click();
  const folder = sync.getByRole('checkbox', { name: 'features', exact: true });
  assert.equal(await folder.evaluate(box => box.indeterminate), true);
  await folder.check();
  await noOverflow();
  await page.getByRole('button', { name: '确认增量推送' }).click();
  const pushed = cards.filter({ hasText: '[同步]' });
  await pushed.waitFor();
  const scope = await page.evaluate(id => JSON.parse(localStorage.getItem('morai:copy-tasks:' + id))[0].retrySpec.selection, source.machineId);
  assert.deepEqual(scope.selectedPaths.sort(), ['features/nested/two', 'features/one', 'single.txt']);
  assert.equal(await readFile(join(copied, 'features', 'nested', 'two'), 'utf8'), 'two');
  assert.equal(await readFile(join(copied, 'features', 'one'), 'utf8'), 'one');
  assert.equal(await readFile(join(copied, 'single.txt'), 'utf8'), 'single');
  assert.equal(await readFile(join(copied, 'hello.txt'), 'utf8'), 'source');
  assert.ok(!existsSync(join(copied, 'exclude.bin')));
  await writeFile(join(copied, 'from-target.txt'), 'pull');
  await writeFile(join(copied, 'ignore.txt'), 'ignore');
  await page.getByRole('button', { name: '清空已完成' }).click();
  await cards.first().waitFor({ state: 'detached' });
  await page.reload();
  await page.click('#thread-trigger');
  await page.getByRole('tab', { name: '按工作区' }).click();
  await page.getByRole('button', { name: '示例项目 的选项' }).first().click();
  await page.getByRole('button', { name: '同步工作区' }).click();
  assert.equal(await page.inputValue('#sync-target'), target.origin);
  assert.equal(await page.inputValue('#sync-local-dir'), source.cwd);
  assert.equal(await page.inputValue('#sync-remote-dir'), copied);
  await approve('选择电脑上的文件夹');
  await page.getByRole('button', { name: '使用此文件夹' }).click();
  await page.locator('#sync-direction').selectOption('pull');
  await page.getByRole('button', { name: '比对差异' }).click();
  await sync.getByRole('button', { name: '取消全选' }).click();
  await sync.getByLabel('搜索变更路径').fill('from-target');
  await sync.getByRole('checkbox', { name: 'from-target.txt' }).check();
  await page.getByRole('button', { name: '确认增量回传' }).click();
  await cards.filter({ hasText: '[回传]' }).waitFor();
  assert.equal(await readFile(join(source.cwd, 'from-target.txt'), 'utf8'), 'pull');
  assert.ok(!existsSync(join(source.cwd, 'ignore.txt')));
  assert.equal(await readFile(join(source.cwd, 'hello.txt'), 'utf8'), 'do not overwrite');
  assert.deepEqual(errors, []);
});
