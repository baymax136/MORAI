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
  return { origin, code, dir, machineId, session, extra, cwd, home };
}

async function pairedPage(t) {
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
  return { source, target, page, errors };
}

test('两台 MORAI 直连，手机配置 Kimi 聚合并复制项目到指定目录', {
  skip: !chrome || !['win32', 'darwin'].includes(process.platform), timeout: 50000
}, async t => {
  const { source, target, page, errors } = await pairedPage(t);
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
  await cards.first().getByRole('button', { name: '同步' }).click();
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
  await pushed.getByRole('button', { name: '同步' }).click();
  await page.locator('#sync-direction').selectOption('pull');
  await approve('比对差异');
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
