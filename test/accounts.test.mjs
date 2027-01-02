import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  checkAccountAuthStatus,
  createAccountAuthManager,
  createAccountStore,
  extractDeviceAuthPrompt,
  generateAccountId,
  syncKimiSharedSessionsLink
} from '../lib/accounts.mjs';
import { createAntigravityProvider } from '../lib/providers/antigravity/index.mjs';
import { createCodexAccountProvider } from '../lib/providers/codex/index.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';
import { createProviderRegistry } from '../lib/providers/registry.mjs';
import { exhaustedQuotaInfo, formatQuotaCountdown } from '../public/usage-circles.js';

test('createAccountStore creates, renames, updates, and deletes isolated accounts for all 3 clients', () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-accounts-test-'));
  try {
    const store = createAccountStore(root);
    const codexAcc = store.create({ client: 'codex', label: '工作号' });
    const kimiAcc = store.create({ client: 'kimi', label: 'Global', region: 'global' });
    const agyAcc = store.create({ client: 'antigravity', label: 'Second' });

    assert.equal(codexAcc.client, 'codex');
    assert.ok(existsSync(codexAcc.homeDir));
    assert.equal(kimiAcc.region, 'global');
    assert.ok(existsSync(kimiAcc.homeDir));
    assert.ok(existsSync(agyAcc.homeDir));
    assert.ok(existsSync(agyAcc.userDataDir));
    assert.equal(store.load().length, 3);

    const renamed = store.rename(codexAcc.id, '企业版');
    assert.equal(renamed.label, '企业版');
    assert.equal(store.find(codexAcc.id).label, '企业版');

    store.update(agyAcc.id, { cdpPort: 19333 });
    assert.equal(store.find(agyAcc.id).cdpPort, 19333);

    // Delete without removing data preserves folder.
    store.remove(codexAcc.id, { removeData: false });
    assert.equal(store.load().length, 2);
    assert.ok(existsSync(codexAcc.homeDir));

    // Delete with removeData removes isolated directory.
    store.remove(kimiAcc.id, { removeData: true });
    assert.equal(store.load().length, 1);
    assert.equal(existsSync(kimiAcc.homeDir), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('generateAccountId never collides with built-in client ids or existing ids', () => {
  const existing = new Set(['codex', 'kimi', 'antigravity']);
  for (let i = 0; i < 10; i++) {
    const id = generateAccountId('codex', 'Work Account', existing);
    assert.match(id, /^[a-z][a-z0-9_-]{1,31}$/);
    assert.equal(existing.has(id), false);
    existing.add(id);
  }
});

test('extractDeviceAuthPrompt parses URL and one-time code even with ANSI escape codes', () => {
  const sample = '\x1b[32mOpen https://auth.kimi.com/device and enter code: \x1b[1mABCD-EFGH\x1b[0m to continue.';
  const parsed = extractDeviceAuthPrompt(sample);
  assert.equal(parsed.verificationUrl, 'https://auth.kimi.com/device');
  assert.equal(parsed.userCode, 'ABCD-EFGH');
});

test('checkAccountAuthStatus detects login state across Codex, Kimi, and Antigravity', () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-auth-status-'));
  try {
    const codexDir = join(root, 'codex');
    const kimiDir = join(root, 'kimi');
    const agyUser = join(root, 'agy-user');
    mkdirSync(codexDir, { recursive: true });
    mkdirSync(join(kimiDir, 'credentials'), { recursive: true });
    mkdirSync(agyUser, { recursive: true });

    assert.equal(checkAccountAuthStatus({ client: 'codex', homeDir: codexDir }).loggedIn, false);
    writeFileSync(join(codexDir, 'auth.json'), '{}', 'utf8');
    assert.equal(checkAccountAuthStatus({ client: 'codex', homeDir: codexDir }).loggedIn, true);

    assert.equal(checkAccountAuthStatus({ client: 'kimi', homeDir: kimiDir }).loggedIn, false);
    writeFileSync(join(kimiDir, 'credentials', 'kimi-code.json'), '{"access_token":"ok"}', 'utf8');
    assert.equal(checkAccountAuthStatus({ client: 'kimi', homeDir: kimiDir }).loggedIn, true);
    assert.equal(checkAccountAuthStatus({ client: 'kimi', homeDir: kimiDir, quotaRequiresLogin: true }).loggedIn, false);
    writeFileSync(join(kimiDir, 'credentials', 'kimi-code.json'), '{"access_token":"","refresh_token":""}', 'utf8');
    assert.equal(checkAccountAuthStatus({ client: 'kimi', homeDir: kimiDir }).loggedIn, false);

    assert.equal(checkAccountAuthStatus({ client: 'antigravity', userDataDir: agyUser, cdpConnected: false }).loggedIn, false);
    assert.equal(checkAccountAuthStatus({ client: 'antigravity', userDataDir: agyUser, cdpPort: 19222, cdpConnected: true }).loggedIn, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('createAccountAuthManager drives device-code login and API-key login cleanly', async () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-auth-flow-'));
  try {
    const spawned = [];
    const spawnProcess = (cmd, args, opts) => {
      const proc = new EventEmitter();
      proc.stdin = new PassThrough();
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.exitCode = null;
      proc.signalCode = null;
      proc.kill = () => { proc.exitCode = 1; proc.emit('exit', 1, null); };
      spawned.push({ cmd, args, opts, proc });
      if (args.includes('--device-auth')) {
        setTimeout(() => {
          proc.stdout.write('Visit https://auth.openai.com/codex/device\nEnter code: WXYZ-9876\n');
        }, 10);
        setTimeout(() => {
          proc.exitCode = 0;
          proc.emit('exit', 0, null);
        }, 50);
      } else if (args.includes('--with-api-key')) {
        let keyBuf = '';
        proc.stdin.on('data', chunk => { keyBuf += chunk.toString('utf8'); });
        proc.stdin.on('end', () => {
          assert.equal(keyBuf.trim(), 'sk-test-key');
          proc.exitCode = 0;
          proc.emit('exit', 0, null);
        });
      }
      return proc;
    };

    const auth = createAccountAuthManager({ codexBinary: 'fake-codex', spawnProcess });
    const account = { id: 'codex-work-1234', client: 'codex', label: '工作号', homeDir: join(root, 'codex-work') };

    let succeededFlag = false;
    const initial = auth.startCodexDeviceLogin(account, { onSucceeded: () => { succeededFlag = true; } });
    assert.equal(initial.status, 'pending');
    assert.equal(spawned[0].opts.env.CODEX_HOME, account.homeDir);

    await new Promise(resolve => setTimeout(resolve, 100));
    const finalStatus = auth.getStatus(account.id);
    assert.equal(finalStatus.status, 'succeeded');
    assert.equal(finalStatus.verificationUrl, 'https://auth.openai.com/codex/device');
    assert.equal(finalStatus.userCode, 'WXYZ-9876');
    assert.equal(succeededFlag, true);

    const apiKeyRes = await auth.loginCodexApiKey(account, 'sk-test-key');
    assert.equal(apiKeyRes.status, 'succeeded');
    auth.closeAll();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('dynamic providerRegistry registers and unregisters multi-account Codex, Kimi, and Antigravity providers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-multi-prov-'));
  try {
    const codex2 = createCodexAccountProvider({
      id: 'codex-work-aa11',
      label: 'Codex · 工作号',
      accountLabel: '工作号',
      isDefaultAccount: false,
      home: join(root, 'codex2'),
      codexBinary: () => '',
      moraiData: root
    });
    const kimi2 = createKimiProvider({
      id: 'kimi-global-bb22',
      label: 'Kimi Code · 国际版',
      accountLabel: '国际版',
      isDefaultAccount: false,
      home: join(root, 'kimi2'),
      moraiData: root,
      acpClient: { isAvailable: () => false, close: async () => {} }
    });
    const agy2 = createAntigravityProvider({
      id: 'antigravity-work-cc33',
      label: 'Antigravity · 工作号',
      accountLabel: '工作号',
      isDefaultAccount: false,
      home: join(root, 'agy2'),
      userDataDir: join(root, 'agy2-user'),
      moraiData: root
    });

    const registry = createProviderRegistry([codex2], codex2.id);
    registry.register(kimi2);
    registry.register(agy2);

    const summaries = registry.summaries();
    assert.equal(summaries.length, 3);
    assert.deepEqual(summaries.map(s => [s.id, s.client, s.accountLabel, s.isDefaultAccount]), [
      ['codex-work-aa11', 'codex', '工作号', false],
      ['kimi-global-bb22', 'kimi', '国际版', false],
      ['antigravity-work-cc33', 'antigravity', '工作号', false]
    ]);

    // Brand-new Codex secondary account lists empty threads gracefully without crashing.
    const emptyCodexThreads = await codex2.listThreads();
    assert.deepEqual(emptyCodexThreads.threads, []);

    // Secondary Antigravity without assigned cdpPort does NOT hijack the primary desktop window.
    assert.equal(await agy2.ensureCdp(), null);

    // Unregister dynamically removes the provider cleanly.
    const removed = registry.unregister('kimi-global-bb22');
    assert.equal(removed, kimi2);
    assert.equal(registry.summaries().length, 2);

    await removed.close();
    await registry.closeAll();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('syncKimiSharedSessionsLink links sessions safely without harming primary data on isolate or delete', async () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-kimi-ws-mode-'));
  try {
    const primaryHome = join(root, 'primary-kimi');
    const primarySessionDir = join(primaryHome, 'sessions', 'proj1', 'session_aaaa1111-2222-4333-8444-555566667777');
    mkdirSync(join(primarySessionDir, 'agents', 'main'), { recursive: true });
    writeFileSync(join(primaryHome, 'projects.json'), JSON.stringify({
      version: 2,
      projects: { proj1: { root: join(root, 'repo-erp'), name: 'ERP' } }
    }), 'utf8');
    writeFileSync(join(primarySessionDir, 'state.json'), JSON.stringify({
      id: 'session_aaaa1111-2222-4333-8444-555566667777',
      cwd: join(root, 'repo-erp'),
      title: '共享会话测试',
      updatedAt: Date.now()
    }), 'utf8');

    const store = createAccountStore(join(root, 'morai'));
    const acc = store.create({ client: 'kimi', label: '小号', workspaceMode: 'shared' });
    assert.equal(acc.workspaceMode, 'shared');

    const linkRes = syncKimiSharedSessionsLink(acc.homeDir, primaryHome, 'shared');
    assert.equal(linkRes.linked, true);

    const provider = createKimiProvider({
      id: acc.id,
      label: 'Kimi Code · 小号',
      accountLabel: '小号',
      isDefaultAccount: false,
      workspaceMode: 'shared',
      sharedHome: primaryHome,
      home: acc.homeDir,
      acpClient: { isAvailable: () => false, close: async () => {} }
    });
    const list = await provider.listThreads();
    assert.equal(list.threads.length, 1);
    assert.equal(list.threads[0].title, '共享会话测试');
    assert.equal(list.workspaces.some(ws => ws.name === 'ERP'), true);
    await provider.close();

    // Switching back to isolated unlinks the junction and preserves primary data intact!
    syncKimiSharedSessionsLink(acc.homeDir, primaryHome, 'isolated');
    assert.ok(existsSync(join(primarySessionDir, 'state.json')));

    // Re-linking and deleting with removeData=true ALSO preserves primary sessions intact!
    syncKimiSharedSessionsLink(acc.homeDir, primaryHome, 'shared');
    store.remove(acc.id, { removeData: true });
    assert.ok(existsSync(join(primarySessionDir, 'state.json')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('exhaustedQuotaInfo hides rings and computes live refresh countdown when quota is depleted', () => {
  const now = Date.parse('2026-12-04T01:00:00Z');
  // Non-exhausted quota returns null (normal rings stay visible).
  assert.equal(exhaustedQuotaInfo({
    percent: 28,
    windows: [
      { id: '5h', shortLabel: '5h', percent: 76, resetsAt: Math.floor(now / 1000) + 1800 },
      { id: 'weekly', shortLabel: '周', percent: 28, resetsAt: Math.floor(now / 1000) + 86400 }
    ]
  }, now), null);

  // Only 5h exhausted -> shows 5h live countdown.
  const only5h = exhaustedQuotaInfo({
    percent: 0,
    windows: [
      { id: '5h', shortLabel: '5h', label: '5小时额度', percent: 0, resetsAt: Math.floor(now / 1000) + 125 },
      { id: 'weekly', shortLabel: '周', label: '周额度', percent: 45, resetsAt: Math.floor(now / 1000) + 3 * 86400 }
    ]
  }, now);
  assert.equal(only5h.exhausted, true);
  assert.equal(only5h.prefix, '5h');
  assert.equal(only5h.text, '5h · 2分05秒后刷新');

  // Both 5h and weekly exhausted -> picks latest reset (weekly).
  const both = exhaustedQuotaInfo({
    percent: 0,
    windows: [
      { id: '5h', shortLabel: '5h', label: '5小时额度', percent: 0, resetsAt: Math.floor(now / 1000) + 1200 },
      { id: 'weekly', shortLabel: '周', label: '周额度', percent: 0, resetsAt: Math.floor(now / 1000) + 2 * 86400 + 3 * 3600 }
    ]
  }, now);
  assert.equal(both.prefix, '周');
  assert.equal(both.text, '周 · 2天3小时后刷新');

  // Single-window Codex exhausted with resetText fallback.
  const single = exhaustedQuotaInfo({
    percent: 0,
    resetText: 'Resets in 1h 20m',
    updatedAt: now
  }, now);
  assert.equal(single.exhausted, true);
  assert.equal(single.text, '1小时20分后刷新');
  assert.equal(formatQuotaCountdown(single.resetsAt, { nowMs: now + 3600_000 }), '20分00秒后刷新');
  assert.equal(formatQuotaCountdown(Math.floor(now / 1000) - 5, { nowMs: now }), '即将刷新');
});
