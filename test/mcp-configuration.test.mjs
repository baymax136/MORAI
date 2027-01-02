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
import { parseCodexMcpToml } from '../lib/mcp-manager.mjs';

const chrome = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

test('MCP 管理页面可从空项目新增并编辑、同步、切换来源、分端删除和返回全局', {
  skip: !chrome || !['win32', 'darwin'].includes(process.platform), timeout: 40000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-mcp-ui-'));
  const erp = join(dir, 'ERP');
  const home = join(dir, 'kimi');
  const global = join(home, 'mcp.json');
  const initial = JSON.stringify({ mcpServers: { panel: { command: 'global-only' } } });
  await mkdir(erp);
  await mkdir(home);
  await writeFile(global, initial);
  await writeFile(join(home, 'projects.json'), JSON.stringify({ projects: { erp: { root: erp } } }));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const origin = 'http://127.0.0.1:' + socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['server.mjs', '--host', '127.0.0.1', '--port', new URL(origin).port,
    '--kimi-home', home, '--kimi-cli', join(dir, 'missing'), '--codex-home', join(dir, 'codex'),
    '--antigravity-home', join(dir, 'antigravity')], {
    cwd: new URL('../', import.meta.url), windowsHide: true, stdio: ['ignore','ignore','pipe'],
    env: { ...process.env, MORAI_DATA_DIR: dir, MORAI_ENABLED_ENGINES: 'codex,kimi,antigravity',
      MORAI_CODEX_RECOVERY: '1', MORAI_CDP_ENDPOINT: '', MORAI_SHARED_APP_SERVER_URL: '' }
  });
  const finished = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await finished;
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  let ready;
  for (let i = 0; i < 120 && child.exitCode == null; i++) {
    ready = await fetch(origin + '/api/configuration/mcp').catch(() => null);
    if (ready) break;
    await delay(100);
  }
  assert.equal(ready?.status, 401, errors);
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 820 } });
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const { code } = JSON.parse(await readFile(join(dir, 'pairing.json')));
  const login = await page.request.post(origin + '/api/pair', { data: { code }, headers: { origin } });
  assert.equal(login.status(), 200);
  await page.goto(origin + '/settings#config-mcp');
  const control = name => page.locator('#config-mcp-' + name);
  const panel = page.locator('#config-mcp');
  const card = panel.locator('.mcp-card');
  const action = (parent, name) => parent.getByRole('button', { name, exact: true }).click();
  async function updated(fn) {
    const response = page.waitForResponse(r => r.url().startsWith(origin + '/api/configuration/mcp'));
    await fn();
    const res = await response;
    assert.equal(res.status(), 200, res.ok() ? '' : await res.text());
    await page.waitForFunction(() => !document.getElementById('config-mcp').inert);
  }
  await card.waitFor();
  assert.match(await card.innerText(), /global-only/);
  await updated(() => control('scope').selectOption({ index: 1 }));
  assert.equal(await card.count(), 0);
  assert.equal(await control('sync-accounts').isVisible(), false);
  await control('add-open').click();
  await control('name').fill('panel');
  await control('transport').selectOption('http');
  await control('url').fill('https://example.org/new');
  await control('headers').fill('Authorization: Bearer project-private-123');
  await control('client-codex').uncheck();
  await control('client-antigravity').uncheck();
  await updated(() => control('save').click());
  await action(card, '编辑');
  assert.doesNotMatch(await control('headers').inputValue(), /project-private/);
  await control('url').fill('https://example.org/edited');
  await updated(() => control('save').click());
  await action(card, '同步');
  await updated(() => action(control('action'), '确认同步'));
  const codex = join(erp, '.codex', 'config.toml');
  const ag = join(erp, '.agents', 'mcp_config.json');
  const kimi = join(erp, '.kimi-code', 'mcp.json');
  assert.equal(parseCodexMcpToml(await readFile(codex, 'utf8')).get('panel').headers.Authorization, 'Bearer project-private-123');
  assert.equal(JSON.parse(await readFile(ag)).mcpServers.panel.serverUrl, 'https://example.org/edited');
  assert.equal(await card.locator('[data-state=enabled]').count(), 3);
  await updated(() => card.locator('.mcp-toggle-chip').filter({ hasText: 'Codex' }).click());
  assert.equal(parseCodexMcpToml(await readFile(codex, 'utf8')).get('panel').enabled, false);
  await card.locator('select').selectOption('antigravity');
  await action(card, '编辑');
  await control('url').fill('https://example.org/agy');
  await updated(() => control('save').click());
  assert.equal(await card.locator('select').inputValue(), 'antigravity');
  assert.equal(JSON.parse(await readFile(ag)).mcpServers.panel.serverUrl, 'https://example.org/agy');
  assert.equal(JSON.parse(await readFile(kimi)).mcpServers.panel.url, 'https://example.org/edited');
  await action(card, '删除');
  await control('action').locator('input[value=kimi]').uncheck();
  await updated(() => action(control('action'), '确认删除'));
  assert.equal(await card.locator('[data-state=enabled]').count(), 1);
  assert.equal(parseCodexMcpToml(await readFile(codex, 'utf8')).size, 0);
  assert.deepEqual(JSON.parse(await readFile(ag)).mcpServers, {});
  await updated(() => control('scope').selectOption(''));
  assert.match(await card.innerText(), /global-only/);
  await page.setViewportSize({ width: 1200, height: 880 });
  await updated(() => panel.locator('.mcp-project-link').click());
  await action(card, '删除');
  await updated(() => action(control('action'), '确认删除'));
  assert.deepEqual(JSON.parse(await readFile(kimi)).mcpServers, {});
  assert.equal(await readFile(global, 'utf8'), initial);
  assert.deepEqual(pageErrors, []);
});
