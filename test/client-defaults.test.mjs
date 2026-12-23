import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  applyCodexDesktopDefaults,
  codexStartSettings,
  codexPermissionModeToAppServer,
  loadClientDefaults,
  normalizeClientDefaults,
  publicClientDefaults,
  writeClientDefaults
} from '../lib/client-defaults.mjs';
import { createAntigravityProvider } from '../lib/providers/antigravity/index.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';

test('client-defaults validates, persists atomically, preserves untouched clients, and maps Codex modes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-defaults-'));
  const filePath = join(dir, 'client-defaults.json');
  try {
    const initial = loadClientDefaults(filePath);
    assert.equal(initial.kimi.permissionMode, '');
    assert.equal(initial.codex.model, '');

    const updated = normalizeClientDefaults({
      kimi: { permissionMode: 'yolo', model: 'kimi-k2.5', effort: 'max' },
      codex: { permissionMode: 'auto-review', model: 'gpt-5.4', effort: 'high' }
    }, initial);
    writeClientDefaults(filePath, updated);

    const reloaded = loadClientDefaults(filePath);
    assert.equal(reloaded.kimi.permissionMode, 'yolo');
    assert.equal(reloaded.kimi.model, 'kimi-k2.5');
    assert.equal(reloaded.kimi.effort, 'max');
    assert.equal(reloaded.codex.permissionMode, 'auto-review');
    assert.equal(reloaded.codex.model, 'gpt-5.4');
    assert.equal(reloaded.antigravity.permissionMode, '');

    // Partial update of a single client preserves all other clients.
    const partial = normalizeClientDefaults({
      antigravity: { permissionMode: 'turbo', model: 'Gemini 3.1 Pro', effort: 'high' }
    }, reloaded);
    assert.equal(partial.kimi.permissionMode, 'yolo');
    assert.equal(partial.codex.model, 'gpt-5.4');
    assert.equal(partial.antigravity.permissionMode, 'turbo');

    assert.throws(() => normalizeClientDefaults({ kimi: { permissionMode: 'invalid-mode' } }, partial), /不支持的权限模式/);
    assert.throws(() => normalizeClientDefaults({ codex: { effort: 'extreme' } }, partial), /不支持的推理强度/);

    const view = publicClientDefaults(partial, { kimi: [{ id: 'kimi-k2.5', name: 'Kimi K2.5' }] });
    assert.equal(view.clients.kimi.permissionModes.length, 4);
    assert.equal(view.clients.kimi.permissionModes.find(m => m.id === 'yolo')?.tone, 'danger');
    assert.match(view.clients.kimi.permissionModes.find(m => m.id === 'yolo')?.description, /自动同意.*高风险命令.*敏感文件.*问题仍由你回答/);
    assert.equal(view.clients.kimi.permissionModes.find(m => m.id === 'auto')?.tone, 'warn');
    assert.equal(view.clients.kimi.permissionModes.find(m => m.id === 'default')?.tone, 'safe');
    assert.equal(view.clients.kimi.permissionModes.find(m => m.id === 'plan')?.tone, 'plan');
    assert.equal(view.clients.kimi.models[0].id, 'kimi-k2.5');

    assert.deepEqual(codexPermissionModeToAppServer('manual'), { approvalPolicy: 'untrusted' });
    assert.deepEqual(codexPermissionModeToAppServer('auto-review'), { approvalPolicy: 'on-request' });
    assert.deepEqual(codexPermissionModeToAppServer('full-access'), { approvalPolicy: 'never', permissions: ':danger-full-access' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex 新建会话传递模型与推理强度，等待目标窗口就绪后再应用桌面设置', async () => {
  const defaults = { model: 'gpt-test', effort: 'high', permissionMode: 'manual' };
  assert.deepEqual(codexStartSettings(defaults), { model: 'gpt-test', config: { model_reasoning_effort: 'high' } });
  assert.deepEqual(codexStartSettings({ model: 'auto', effort: 'high' }), {});
  assert.deepEqual(codexStartSettings({ effort: 'low' }), { config: { model_reasoning_effort: 'low' } });
  assert.deepEqual(codexStartSettings(null), {});
  const views = [undefined, { canSend: true }, { canSend: true, model: 'old' }];
  const calls = [];
  const desktop = {
    async snapshot(id) {
      assert.equal(id, 'new');
      return views.shift() ?? (views.length ? undefined : { canSend: true, model: 'gpt-test' });
    },
    async setPermissionMode(...args) { calls.push(args); },
    async setModelSettings(...args) { calls.push(args); }
  };
  const apply = () => applyCodexDesktopDefaults(desktop, 'new', defaults, () => ({ models: [] }));
  assert.equal(await apply(), undefined);
  assert.equal(views.length, 0);
  assert.deepEqual(calls, [
    ['new', { permissionMode: 'manual', confirmFullAccess: false }],
    ['new', { model: 'gpt-test', effort: 'high', confirmUltra: false }, { models: [] }]
  ]);
  desktop.setModelSettings = async () => { throw new Error('模型不可用'); };
  assert.match(await apply(), /模型不可用/);
  desktop.setModelSettings = async () => ({ operation: 'confirmation' });
  assert.match(await apply(), /弹窗/);
});

test('Kimi and Antigravity createThread automatically apply configured default permission, model, and effort', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-defaults-apply-'));
  try {
    // 1) Kimi Code
    const kimiCalls = [];
    const fakeAcp = {
      isAvailable: () => true,
      onSessionEvent: () => () => {},
      async createSession(cwd) {
        kimiCalls.push({ op: 'createSession', cwd });
        return { sessionId: 'kimi-sess-1' };
      },
      async setMode(sid, cwd, mode) {
        kimiCalls.push({ op: 'setMode', sid, cwd, mode });
      },
      async setConfigOption(sid, cwd, key, value) {
        kimiCalls.push({ op: 'setConfigOption', sid, cwd, key, value });
      },
      async close() {}
    };
    const kimi = createKimiProvider({
      home: dir,
      moraiData: dir,
      acpClient: fakeAcp,
      getClientDefaults: client => client === 'kimi'
        ? { permissionMode: 'auto', model: 'kimi-k2.5', effort: 'high' }
        : null
    });
    const createdKimi = await kimi.createThread({ cwd: dir });
    assert.equal(createdKimi.threadId, 'kimi-sess-1');
    assert.deepEqual(kimiCalls.map(c => [c.op, c.mode || c.key, c.value]), [
      ['createSession', undefined, undefined],
      ['setMode', 'auto', undefined],
      ['setConfigOption', 'model', 'kimi-k2.5'],
      ['setConfigOption', 'thinking', 'high']
    ]);
    await kimi.close();

    // 2) Antigravity
    const agyCalls = [];
    const fakeCdp = {
      async createConversation() {
        agyCalls.push({ op: 'createConversation' });
        return { threadId: '11111111-1111-4111-8111-111111111111' };
      },
      async setPermissionMode(tid, body) {
        agyCalls.push({ op: 'setPermissionMode', tid, body });
      },
      async setModelSettings(tid, body) {
        agyCalls.push({ op: 'setModelSettings', tid, body });
      },
      async close() {}
    };
    const agy = createAntigravityProvider({
      home: dir,
      moraiData: dir,
      cdpDesktop: fakeCdp,
      autoDiscoverCdp: false,
      getClientDefaults: client => client === 'antigravity'
        ? { permissionMode: 'turbo', model: 'Gemini 3.1 Pro', effort: 'high' }
        : null
    });
    const createdAgy = await agy.createThread();
    assert.equal(createdAgy.threadId, '11111111-1111-4111-8111-111111111111');
    assert.deepEqual(agyCalls, [
      { op: 'createConversation' },
      { op: 'setPermissionMode', tid: '11111111-1111-4111-8111-111111111111', body: { permissionMode: 'turbo' } },
      { op: 'setModelSettings', tid: '11111111-1111-4111-8111-111111111111', body: { model: 'Gemini 3.1 Pro', effort: 'high' } }
    ]);
    await agy.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
