import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createAccountStore } from '../lib/accounts.mjs';

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

import { randomUUID } from 'node:crypto';

async function host(t, name) {
  const dir = await mkdtemp(join(tmpdir(), 'morai-copy-ui-'));
  const data = join(dir, 'data');
  const home = join(dir, 'kimi');
  const cwd = join(dir, 'Project');
  const machineId = randomUUID();
  const session = 'session_' + randomUUID();
  const sessionDir = join(home, 'sessions', 'proj1', session);
  await mkdir(cwd);
  await mkdir(data);
  await mkdir(join(sessionDir, 'agents', 'main'), { recursive: true });
  await writeFile(join(data, 'machine.json'), JSON.stringify({ id: machineId }));
  await writeFile(join(cwd, 'hello.txt'), name);
  await writeFile(join(home, 'projects.json'), JSON.stringify({ version: 2,
    projects: { proj1: { root: cwd, name: '示例项目', created_at: 1700000000000, last_opened_at: 1700000005000 } } }));
  await writeFile(join(sessionDir, 'state.json'), JSON.stringify({
    id: session, version: 2, cwd, title: '项目会话', lastPrompt: '跨电脑示例', lastTurnReason: 'completed',
    createdAt: 1700000001000, updatedAt: 1700000099000
  }));
  await writeFile(join(sessionDir, 'agents', 'main', 'wire.jsonl'), [
    { type: 'turn.prompt', turnId: 't1', input: [{ type: 'text', text: '跨电脑示例' }], timestamp: 1700000002000 },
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
  return { origin, code, dir, machineId, session, extra };
}

test('两台 MORAI 直连，手机配置 Kimi 聚合并复制项目到指定目录', {
  skip: !chrome || !['win32', 'darwin'].includes(process.platform), timeout: 50000
}, async t => {
  const source = await host(t, 'source');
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
    localStorage.setItem('morai:machines', JSON.stringify([{ id: target.machineId, origin: target.origin, name: '接收机' }]));
  }, { source, target });
  await page.goto(source.origin + '/settings#config-accounts');
  await page.locator('#kimi-pool-enabled').check();
  await page.locator('#kimi-pool-members input[value=kimi]').check();
  await page.locator('#kimi-pool-members input[value="' + source.extra.id + '"]').check();
  const saved = page.waitForResponse(r => r.url().endsWith('/api/configuration/kimi-pool'));
  await page.locator('#kimi-pool-save').click();
  const poolResponse = await saved;
  assert.ok(poolResponse.ok(), poolResponse.ok() ? '' : await poolResponse.text());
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
  // 成功卡片上应出现「同步」按钮，点击进入统一增量同步面板（支持增量推送与增量回传）
  await doneCard.getByRole('button', { name: '同步' }).click();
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
  assert.deepEqual(errors, []);
});
