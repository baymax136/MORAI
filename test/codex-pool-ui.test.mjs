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

test('在手机端配置聚合顺序，保留独立入口，停用后可再次访问会话目录', {
  skip: !chrome || !['win32', 'darwin'].includes(process.platform), timeout: 40000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-codex-pool-ui-'));
  const main = join(dir, 'main');
  await mkdir(main);
  const store = createAccountStore(dir);
  const other = store.create({ client: 'codex', label: '项目账号' });
  const missing = store.create({ client: 'codex', label: '尚未登录' });
  for (const home of [main, other.homeDir]) await writeFile(join(home, 'auth.json'), '{"OPENAI_API_KEY":"fake-test"}');
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const origin = 'http://127.0.0.1:' + socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['server.mjs', '--host', '127.0.0.1', '--port', new URL(origin).port,
    '--codex-home', main, '--codex-bin', join(dir, 'missing-bin')], {
    cwd: new URL('../', import.meta.url), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, MORAI_DATA_DIR: dir, MORAI_ENABLED_ENGINES: 'codex', MORAI_CODEX_RECOVERY: '1',
      MORAI_CDP_ENDPOINT: '', MORAI_SHARED_APP_SERVER_URL: '', MORAI_SHARED_APP_SERVER_TOKEN: '' }
  });
  const finished = once(child, 'exit');
  let browser;
  t.after(async () => {
    await browser?.close();
    child.kill();
    await finished;
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  const path = origin + '/api/configuration/codex-pool';
  let ready;
  for (let i = 0; i < 120 && child.exitCode == null; i++) {
    ready = await fetch(path, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
    if (ready) break;
    await delay(100);
  }
  assert.equal(ready?.status, 401, errors);
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 820 } });
  page.setDefaultTimeout(6000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const { code } = JSON.parse(await readFile(join(dir, 'pairing.json')));
  const post = (url, data) => page.request.post(url, { data, headers: { origin } });
  assert.equal((await post(origin + '/api/pair', { code })).status(), 200);
  await page.goto(origin + '/settings#config-accounts');
  const enabled = page.locator('#pool-enabled');
  const save = page.locator('#pool-save');
  const member = id => page.locator('#pool-members input[value="' + id + '"]');
  const update = async () => {
    const pending = page.waitForResponse(response => response.url() === path);
    await save.click();
    const res = await pending;
    assert.equal(res.status(), 200, res.ok() ? '' : await res.text());
    return res.json();
  };
  await enabled.waitFor();
  assert.equal(await enabled.isChecked(), false);
  await enabled.check();
  await member('codex').check();
  assert.equal(await save.isDisabled(), true);
  assert.equal(await member(missing.id).isDisabled(), true);
  await member(other.id).check();
  await page.getByRole('button', { name: '上移项目账号' }).click();
  const saved = await update();
  assert.deepEqual(saved.codexPool.memberIds, [other.id, 'codex']);
  assert.deepEqual(saved.agents.map(a => a.id), ['codex', other.id, missing.id, 'codex-pool']);
  assert.doesNotMatch(JSON.stringify(saved), /fake-test/);
  const sentinel = join(dir, 'codex-pool', 'sentinel');
  await writeFile(sentinel, 'keep');
  assert.equal((await post(origin + '/api/configuration/accounts/delete', { id: other.id })).status(), 409);
  await page.reload();
  await page.locator('#pool-options').waitFor();
  assert.equal(await page.locator('#pool-members input').first().inputValue(), other.id);
  assert.ok(await page.locator('#config-codex-pool').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await enabled.uncheck();
  const off = await update();
  assert.deepEqual(off.agents.map(a => a.id), ['codex', other.id, missing.id]);
  assert.equal(await readFile(sentinel, 'utf8'), 'keep');
  await page.goto(origin + '/settings#config-client-defaults');
  const target = page.locator('#config-client-defaults-target');
  await target.selectOption('codex-pool');
  const poolCard = page.locator('.client-default-card[data-client="codex-pool"]');
  await poolCard.locator('select[name="codex-pool-model-select"]').selectOption('__custom__');
  await poolCard.locator('input[name="codex-pool-model-custom"]').fill('pool-test');
  await poolCard.locator('select[name="codex-pool-effort"]').selectOption('high');
  await poolCard.locator('select[name="codex-pool-serviceTier"]').selectOption('priority');
  await poolCard.locator('select[name="codex-pool-approvalPolicy"]').selectOption('on-request');
  await poolCard.locator('select[name="codex-pool-permissions"]').selectOption(':workspace');
  assert.ok(await poolCard.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const pendingDefaults = page.waitForResponse(r => r.url().endsWith('/api/configuration/client-defaults'));
  await page.locator('#config-client-defaults-save').click();
  const defaults = (await (await pendingDefaults).json()).clientDefaults.clients;
  assert.equal(defaults.codex.model, '');
  assert.equal(defaults['codex-pool'].model, 'pool-test');
  assert.equal(defaults['codex-pool'].effort, 'high');
  assert.equal(defaults['codex-pool'].serviceTier, 'priority');
  assert.equal(defaults['codex-pool'].permissions, ':workspace');
  assert.equal(defaults['codex-pool'].approvalPolicy, 'on-request');
  await page.reload();
  await target.selectOption('codex-pool');
  assert.equal(await poolCard.locator('select[name="codex-pool-serviceTier"]').inputValue(), 'priority');
  assert.deepEqual(pageErrors, []);
});
