import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { availableSettings, desktopModelCatalog, validateThreadSettings } from '../lib/settings-catalog.mjs';
import { buildThreadIndex, mergeThreadIndex, resolveWorkspace } from '../lib/thread-index.mjs';

test('桌面模型列表超时后只读取本账号可见模型的缓存，不沿用权限或审批策略', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-model-catalog-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, 'models_cache.json');
  const cached = { slug: 'test', display_name: 'Test', visibility: 'list', default_reasoning_level: 'high',
    supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }],
    service_tiers: [{ id: 'priority', name: 'Fast' }] };
  await writeFile(path, JSON.stringify({ models: [cached, { ...cached, visibility: 'hide', slug: 'hidden' }] }));
  const live = availableSettings([{ model: 'fresh' }]);
  const quick = await desktopModelCatalog(async cwd => { assert.equal(cwd, 'workspace'); return live; }, home, 'workspace');
  assert.deepEqual(quick, { models: live.models });
  const slow = await desktopModelCatalog(() => new Promise(() => {}), home, 'workspace', 10);
  assert.equal(slow.fallback, true);
  assert.deepEqual(slow.models.map(m => m.id), ['test']);
  assert.deepEqual(slow.models[0].efforts, ['medium', 'high']);
  assert.deepEqual(slow.models[0].speeds.map(s => s.id), ['default', 'priority']);
  assert.equal(slow.approvalPolicies, undefined);
  assert.equal(slow.permissionProfiles, undefined);
  const failed = () => Promise.reject(new Error('CLI 不可用'));
  assert.deepEqual(await desktopModelCatalog(failed, home), slow);
  await writeFile(path, '{');
  assert.deepEqual(await desktopModelCatalog(failed, home), { models: [], fallback: true });
});

test('model options obey workspace requirements and validate speeds and effort', () => {
  const models = [{ model: 'one', defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
    serviceTiers: [{ id: 'priority', name: 'Fast' }] }];
  const current = { model: 'one', effort: 'low', serviceTier: 'default' };
  const restricted = availableSettings(models, { requirements: { allowedApprovalPolicies: ['on-request'], featureRequirements: { fast_mode: false } } });
  assert.deepEqual(restricted.approvalPolicies, ['on-request']);
  assert.deepEqual(restricted.models[0].speeds.map(speed => speed.id), ['default']);
  assert.throws(() => validateThreadSettings({ serviceTier: 'priority' }, current, restricted), /不支持该速度/);
  assert.throws(() => validateThreadSettings({ approvalPolicy: 'never' }, current, restricted), /审批策略/);
  assert.throws(() => validateThreadSettings({ sandboxPolicy: 'dangerFullAccess' }, current, restricted), /不支持的会话设置/);
  const open = availableSettings(models);
  assert.deepEqual(validateThreadSettings({ effort: 'low', serviceTier: 'priority', approvalPolicy: 'on-request' }, current, open),
    { effort: 'low', serviceTier: 'priority', approvalPolicy: 'on-request' });
});

test('permission controls obey Codex requirements and combine full access with no approvals', () => {
  const profiles = [
    { id: ':workspace', allowed: true }, { id: ':danger-full-access', allowed: true }, { id: ':read-only', allowed: false }
  ];
  const open = availableSettings([], null, profiles);
  assert.deepEqual(open.permissionProfiles, [':workspace', ':danger-full-access']);
  assert.deepEqual(validateThreadSettings({ approvalPolicy: 'never' }, {}, open), { approvalPolicy: 'never' });
  assert.deepEqual(validateThreadSettings({ permissions: ':danger-full-access' }, {}, open),
    { approvalPolicy: 'never', permissions: ':danger-full-access' });
  assert.throws(() => validateThreadSettings({ permissions: ':danger-full-access', approvalPolicy: 'on-request' }, {}, open), /完全访问/);

  for (const requirements of [{ allowedSandboxModes: ['workspace-write'] }, { allowedApprovalPolicies: ['on-request'] }]) {
    const restricted = availableSettings([], { requirements }, profiles);
    assert.deepEqual(restricted.permissionProfiles, [':workspace']);
    assert.throws(() => validateThreadSettings({ permissions: ':danger-full-access' }, {}, restricted), /权限配置/);
  }
});

test('workspaces honor Desktop membership and recent order keeps pinned sessions first', () => {
  const rows = [
    { id: 'recent', title: 'Recent', cwd: 'C:/Work/Morai/sub', updated_at_ms: 100, is_pinned: 0 },
    { id: 'pinned', title: 'Pinned', cwd: 'C:/Elsewhere', updated_at_ms: 10, is_pinned: 0 },
    { id: 'unassigned', title: 'No workspace', cwd: 'C:/Work/Morai', updated_at_ms: 80, is_pinned: 0 },
    { id: 'db-pinned', title: 'DB pin', cwd: 'C:/Work/Other', updated_at_ms: 15, is_pinned: 1, project_id: 'other' }
  ];
  const { threads, workspaces } = buildThreadIndex(rows, [{ id: 'other', name: 'Other' }], [{ project_id: 'other', path: 'C:/Work/Other' }], {
    'local-projects': { morai: { id: 'morai', name: 'MORAI', rootPaths: ['C:/Work/Morai'] } },
    'thread-project-assignments': { pinned: { projectId: 'morai' } },
    'pinned-thread-ids': ['pinned'], 'projectless-thread-ids': ['unassigned']
  });
  assert.deepEqual(threads.map(thread => thread.id), ['db-pinned', 'pinned', 'recent', 'unassigned']);
  assert.deepEqual(threads.filter(thread => thread.workspaceId === 'project:morai').map(thread => thread.id), ['pinned', 'recent']);
  assert.equal(threads.find(thread => thread.id === 'unassigned').workspace, '无工作区');
  assert.equal(workspaces.find(workspace => workspace.id === 'project:morai').count, 2);
});

test('conversation names and opening message previews stay distinct', () => {
  const { threads } = buildThreadIndex([
    { id: 'named', name: ' 执行过程排版 ', title: '读取工作区', first_user_message: '读取工作区\n并检查设置' },
    { id: 'unnamed', name: '', title: '打开工作区', first_user_message: '打开工作区' },
    { id: 'legacy', title: '旧会话标题' }
  ], [], [], {});
  assert.deepEqual(threads.map(row => [row.title, row.preview]), [
    ['执行过程排版', '读取工作区 并检查设置'],
    ['打开工作区', ''],
    ['旧会话标题', '']
  ]);
});

test('desktop running state updates markers in both directions', () => {
  const running = mergeThreadIndex({ threads: [{ id: 'working', running: false, updatedAt: 1 }], workspaces: [] }, {
    threads: [{ id: 'working', running: true, updatedAt: 2 }], workspaces: []
  });
  assert.equal(running.threads[0].running, true);
  const idle = mergeThreadIndex(running, { threads: [{ id: 'working', running: false, updatedAt: 3 }], workspaces: [] });
  assert.equal(idle.threads[0].running, false);
});

test('background turn events update stored threads that are absent from the sidebar', () => {
  const stored = { threads: [{ id: 'background', title: '后台会话', running: false }], workspaces: [] };
  const running = mergeThreadIndex(stored, {
    threads: [{ id: 'foreground', running: false }], workspaces: [],
    desktopThreadId: 'foreground',
    activity: { background: { active: true, turnId: 'turn-background' }, unseen: { active: true } }
  });
  assert.equal(running.desktopThreadId, 'foreground');
  assert.equal(running.threads.find(row => row.id === 'background').running, true);
  assert.equal(running.threads.some(row => row.id === 'unseen'), false);
  const idle = mergeThreadIndex(running, { threads: [], workspaces: [], activity: { background: { active: false } } });
  assert.equal(idle.desktopThreadId, undefined);
  assert.equal(idle.threads.find(row => row.id === 'background').running, false);
});

test('subagents stay out of the picker, workspace counts and desktop merge', () => {
  const index = buildThreadIndex([
    { id: 'parent', title: 'Parent' },
    { id: 'child', running: true, is_pinned: true, source: JSON.stringify({
      subagent: { thread_spawn: { parent_thread_id: 'parent', agent_nickname: 'James' } }
    }) },
    { id: 'review', source: '{"subagent":{"other":"guardian"}}' },
    { id: 'attached', attached_thread_parent_id: 'parent' }
  ], [], [], {});
  assert.equal(index.workspaces[0].count, 1);
  const merged = mergeThreadIndex(index, {
    threads: [{ id: 'child' }, { id: 'attached' }, { id: 'review' }],
    desktopThreadId: 'child', workspaces: []
  });
  assert.deepEqual(merged.threads.map(row => row.id), ['parent']);
  assert.equal(merged.desktopThreadId, undefined);
});

test('empty projects remain available and historical desktop unread markers are ignored', () => {
  const { threads, workspaces } = buildThreadIndex(
    [{ id: 'working', title: 'Working', running: true, resultAt: 100, project_id: 'empty' }],
    [{ id: 'empty', name: 'Working space' }, { id: 'new', name: 'New space', updated_at_ms: 10 }],
    [{ project_id: 'new', path: 'C:/Work/new' }],
    { 'electron-thread-read-state-v1': { unreadByIdentity: { 'local:test': ['working'] } } }
  );
  assert.deepEqual([threads[0].running, threads[0].unread, threads[0].resultAt], [true, false, 100]);
  assert.equal(workspaces.find(row => row.id === 'project:new').count, 0);
});

test('equivalent workspaces include every conversation and select the populated native project', () => {
  const { threads, workspaces } = buildThreadIndex([
    { id: 'one', title: 'One', project_id: 'keep', updated_at_ms: 1 },
    { id: 'two', title: 'Two', project_id: 'keep', updated_at_ms: 2 },
    { id: 'three', title: 'Three', project_id: 'alias', updated_at_ms: 3, is_pinned: 1 }
  ], [
    { id: 'empty', name: 'MORAI', updated_at_ms: 10 },
    { id: 'keep', name: 'MORAI' },
    { id: 'alias', name: 'MORAI' },
    { id: 'other-path', name: 'MORAI' },
    { id: 'other-name', name: 'Different name' },
    { id: 'other-roots', name: 'MORAI' }
  ], [
    { project_id: 'empty', path: 'C:/Work/MORAI/' },
    { project_id: 'keep', path: 'C:\\Work\\MORAI' },
    { project_id: 'alias', path: '\\\\?\\c:\\work\\morai' },
    { project_id: 'other-path', path: 'D:/Work/MORAI' },
    { project_id: 'other-name', path: 'C:/Work/MORAI' },
    { project_id: 'other-roots', path: 'C:/Work/MORAI' },
    { project_id: 'other-roots', path: 'C:/Work/Docs' }
  ], {});
  assert.deepEqual(threads.map(thread => [thread.id, thread.workspaceId]), [
    ['three', 'project:keep'], ['two', 'project:keep'], ['one', 'project:keep']
  ]);
  assert.deepEqual(resolveWorkspace(workspaces, 'project:empty'), {
    id: 'project:keep', name: 'MORAI', path: 'C:\\Work\\MORAI', count: 3, aliases: ['project:alias', 'project:empty']
  });
  assert.equal(resolveWorkspace(workspaces, 'project:alias').id, 'project:keep');
  assert.equal(workspaces.length, 4);
});
