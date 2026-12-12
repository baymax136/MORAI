import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCustomWorkspaces, saveCustomWorkspace, validateWorkspaceName } from '../lib/custom-workspaces.mjs';
import { createAntigravityProvider } from '../lib/providers/antigravity/index.mjs';
import { createCodexAccountProvider } from '../lib/providers/codex/index.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';

test('custom-workspaces validates names, deduplicates by path, and persists atomically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-ws-store-'));
  try {
    assert.throws(() => validateWorkspaceName(''), /不超过 80 字/);
    assert.throws(() => validateWorkspaceName('a'.repeat(81)), /不超过 80 字/);
    assert.throws(() => validateWorkspaceName('bad\x00name'), /不超过 80 字/);
    assert.equal(validateWorkspaceName('  ERP 项目  '), 'ERP 项目');

    const file = join(dir, 'workspaces.json');
    const first = saveCustomWorkspace(file, { name: '项目 A', path: join(dir, 'proj-a') });
    assert.match(first.workspaceId, /^directory:/);
    const second = saveCustomWorkspace(file, { name: '项目 B', path: join(dir, 'proj-b') });
    assert.equal(loadCustomWorkspaces(file).length, 2);
    assert.equal(loadCustomWorkspaces(file)[0].id, second.workspaceId);

    // Updating the same path deduplicates and renames cleanly
    saveCustomWorkspace(file, { name: '项目 A（重命名）', path: join(dir, 'proj-a') });
    const loaded = loadCustomWorkspaces(file);
    assert.equal(loaded.length, 2);
    assert.equal(loaded[0].name, '项目 A（重命名）');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Kimi Code default and shared secondary accounts support createWorkspace and start threads in it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-kimi-ws-'));
  try {
    const kimiHome = join(dir, 'kimi-default');
    const secondaryHome = join(dir, 'kimi-acc2');
    const moraiData = join(dir, 'morai-data');
    const newFolder = join(dir, 'new-kimi-project');
    const createdCwds = [];

    const mockAcp = {
      isAvailable: () => true,
      onSessionEvent: () => () => {},
      getSessionState: () => null,
      createSession: async cwd => {
        createdCwds.push(cwd);
        return { sessionId: 'kimi-sess-001' };
      },
      setMode: async () => {},
      setConfigOption: async () => {},
      close: async () => {}
    };

    const kimi = createKimiProvider({
      home: kimiHome,
      moraiData,
      acpClient: mockAcp,
      quotaReader: { read: async () => ({}) }
    });
    assert.equal(kimi.getCapabilities().createWorkspace, true);

    const createdWs = await kimi.createWorkspace({
      name: 'Kimi 新项目',
      path: newFolder,
      createFolder: true
    });
    assert.ok(existsSync(newFolder));
    assert.match(createdWs.workspaceId, /^directory:/);

    // Native projects.json was written with schema_version 2
    const projDoc = JSON.parse(readFileSync(join(kimiHome, 'projects.json'), 'utf8'));
    assert.equal(projDoc.schema_version, 2);
    assert.equal(Object.keys(projDoc.projects).length, 1);

    const listed = await kimi.listThreads();
    assert.equal(listed.workspaces.length, 1);
    assert.equal(listed.workspaces[0].id, createdWs.workspaceId);
    assert.equal(listed.workspaces[0].name, 'Kimi 新项目');

    // Creating a thread inside that workspace uses its resolved path
    const threadRes = await kimi.createThread({ workspaceId: createdWs.workspaceId });
    assert.equal(threadRes.threadId, 'kimi-sess-001');
    assert.equal(threadRes.workspaceId, createdWs.workspaceId);
    assert.equal(createdCwds.length, 1);
    assert.equal(createdCwds[0].toLowerCase(), listed.workspaces[0].path.toLowerCase());

    // Shared secondary Kimi account immediately sees the shared workspace and can add another
    const secondary = createKimiProvider({
      id: 'kimi-2',
      isDefaultAccount: false,
      workspaceMode: 'shared',
      sharedHome: kimiHome,
      home: secondaryHome,
      moraiData,
      acpClient: mockAcp,
      quotaReader: { read: async () => ({}) }
    });
    assert.equal(secondary.getCapabilities().createWorkspace, true);
    const secondFolder = join(dir, 'shared-kimi-project');
    await secondary.createWorkspace({ name: '共享项目', path: secondFolder, createFolder: true });
    const afterShared = await kimi.listThreads();
    assert.equal(afterShared.workspaces.length, 2);

    await kimi.close();
    await secondary.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Antigravity supports createWorkspace and associates newly created threads with the chosen workspace', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-agy-ws-'));
  try {
    const agyHome = join(dir, 'agy-home');
    const moraiData = join(dir, 'morai-data');
    const newFolder = join(dir, 'agy-project');
    const newThreadId = '11111111-2222-4333-8444-555555555555';

    const mockCdp = {
      index: async () => ({
        threads: [{ id: newThreadId, title: '新对话', workspaceId: 'unassigned', workspace: '无工作区', running: false }],
        workspaces: []
      }),
      createConversation: async () => ({ threadId: newThreadId }),
      close: async () => {}
    };

    const agy = createAntigravityProvider({
      home: agyHome,
      moraiData,
      cdpDesktop: mockCdp,
      autoDiscoverCdp: false
    });
    assert.equal(agy.getCapabilities().createWorkspace, true);

    const createdWs = await agy.createWorkspace({
      name: 'Antigravity 工程',
      path: newFolder,
      createFolder: true
    });
    assert.ok(existsSync(newFolder));
    assert.match(createdWs.workspaceId, /^directory:/);

    const beforeThread = await agy.listThreads();
    assert.ok(beforeThread.workspaces.some(ws => ws.id === createdWs.workspaceId && ws.name === 'Antigravity 工程'));

    const createdThread = await agy.createThread({ workspaceId: createdWs.workspaceId });
    assert.equal(createdThread.threadId, newThreadId);
    assert.equal(createdThread.workspaceId, createdWs.workspaceId);

    const found = agy.findThread(newThreadId);
    assert.ok(found?.cwd);
    assert.equal(found.cwd.toLowerCase(), beforeThread.workspaces.find(ws => ws.id === createdWs.workspaceId).path.toLowerCase());

    const afterThread = await agy.listThreads();
    const row = afterThread.threads.find(t => t.id === newThreadId);
    assert.equal(row?.workspaceId, createdWs.workspaceId);
    assert.equal(row?.workspace, 'Antigravity 工程');

    await agy.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex secondary account supports createWorkspace and lists created workspace immediately', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-codex-acc-ws-'));
  try {
    const accHome = join(dir, 'codex-acc-1');
    const moraiData = join(dir, 'morai-data');
    const newFolder = join(dir, 'codex-sub-project');

    const codexAcc = createCodexAccountProvider({
      id: 'codex-sub-1',
      label: 'Codex · 小号',
      accountLabel: '小号',
      isDefaultAccount: false,
      workspaceMode: 'isolated',
      home: accHome,
      moraiData
    });
    assert.equal(codexAcc.getCapabilities().createWorkspace, true);

    const createdWs = await codexAcc.createWorkspace({
      name: 'Codex 小号工作区',
      path: newFolder,
      createFolder: true
    });
    assert.ok(existsSync(newFolder));
    assert.match(createdWs.workspaceId, /^directory:/);

    const listed = await codexAcc.listThreads();
    const foundWs = listed.workspaces.find(ws => ws.id === createdWs.workspaceId);
    assert.ok(foundWs);
    assert.equal(foundWs.name, 'Codex 小号工作区');

    await codexAcc.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
