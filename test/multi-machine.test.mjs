import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { machineIdentity } from '../lib/machine.mjs';
import { codexInstall, createCodexInstallResolver, dataDirectory, nativeWorkspacePath } from '../lib/platform.mjs';
import { buildThreadIndex, mergeThreadIndex, pathKey } from '../lib/thread-index.mjs';
import { webAccess } from '../lib/web-access.mjs';
import { cleanMachines, machineUrl, mergeMachines, transferMachineUrl } from '../public/machine-directory.js';

test('macOS resolves the CLI from the selected desktop bundle in both layouts', { skip: process.platform !== 'darwin' }, () => {
  const resources = mkdtempSync(join(tmpdir(), 'morai-resources-'));
  try {
    const archive = join(resources, 'app.asar');
    writeFileSync(archive, '');
    assert.throws(() => codexInstall(archive));
    const legacy = join(resources, 'codex');
    writeFileSync(legacy, '', { mode: 0o755 });
    assert.equal(codexInstall(archive).binary, legacy);
    const bin = join(resources, 'codex-cli', 'bin');
    mkdirSync(bin, { recursive: true });
    const current = join(bin, 'codex');
    writeFileSync(current, '', { mode: 0o755 });
    assert.deepEqual(codexInstall(archive), { archive, binary: current });
  } finally { rmSync(resources, { recursive: true, force: true }); }
});

test('Codex follows package upgrades during service and guard restarts without overriding a pin', t => {
  const root = mkdtempSync(join(tmpdir(), 'morai-packages-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function install(version) {
    const resources = join(root, version);
    mkdirSync(resources);
    const archive = join(resources, 'app.asar');
    const binary = join(resources, process.platform === 'win32' ? 'codex.exe' : 'codex');
    writeFileSync(archive, '');
    writeFileSync(binary, '', { mode: 0o755 });
    return { archive, binary };
  }
  const old = install('old'), next = install('next');
  let calls = 0;
  const discover = () => { calls++; return codexInstall(next.archive); };
  const resolve = createCodexInstallResolver({ hint: old.archive, discover });
  assert.deepEqual(resolve(), old);
  assert.equal(calls, 0);
  rmSync(old.binary); // The running desktop can still have its app.asar open.
  assert.deepEqual(resolve(), next);
  assert.deepEqual(resolve(), next);
  assert.equal(calls, 1);
  assert.deepEqual(createCodexInstallResolver({ hint: old.archive, discover })(), next);
  assert.throws(createCodexInstallResolver({ archive: old.archive, hint: next.archive, discover }), /Codex/);
  assert.equal(calls, 2);
  rmSync(next.archive);
  assert.throws(resolve, /Codex/);
  const retry = createCodexInstallResolver({ hint: old.archive, discover });
  assert.throws(retry, /Codex/);
  writeFileSync(old.binary, '', { mode: 0o755 });
  writeFileSync(next.archive, '');
  assert.deepEqual(resolve(), next);
  assert.deepEqual(retry(), next);
});

test('different computers keep their identities and same-host ports use separate cookie names', () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-machines-'));
  try {
    const windows = machineIdentity(join(root, 'one'), '工作电脑', 'win32');
    assert.equal(machineIdentity(join(root, 'one'), '新名称', 'win32').id, windows.id);
    assert.notEqual(machineIdentity(join(root, 'two'), 'Mac', 'darwin').id, windows.id);
    const [first] = webAccess('127.0.0.1', 8830).endpoints;
    const [second] = webAccess('127.0.0.1', 8831).endpoints;
    assert.notEqual(first.sessionName, second.sessionName);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('cross-origin machine switching transfers only address metadata and the destination pairing key', () => {
  const machines = [
    { origin: 'https://windows.example.com', name: 'Windows', code: 'private', cookie: 'private', thread: 'private', platform: 'win32' },
    { origin: 'javascript:alert(1)', name: 'bad' }
  ];
  const cleaned = cleanMachines(machines);
  assert.deepEqual(cleaned, [{ origin: 'https://windows.example.com', name: 'Windows', platform: 'win32' }]);
  const url = new URL(transferMachineUrl('http://[2001:db8::1]:8787/#pair=destination-key-1234', machines));
  const hash = new URLSearchParams(url.hash.slice(1));
  assert.equal(hash.get('pair'), 'destination-key-1234');
  assert.deepEqual(JSON.parse(hash.get('machines')), cleaned);
  const review = new URL(transferMachineUrl('http://192.168.1.2:8787/?activity=host&agent=codex&thread=abc&review=1', machines));
  assert.equal(review.searchParams.get('review'), '1');
  assert.equal(review.searchParams.get('thread'), 'abc');
  assert.throws(() => machineUrl('https://example.org/?review=1'));
  assert.throws(() => machineUrl('https://example.org/?activity=host&thread=abc&review=other'));
  assert.equal(mergeMachines([{ ...cleaned[0], name: '新名称' }], cleaned)[0].name, '新名称');
  for (const input of ['ftp://test/', 'https://test.example.com/private', 'https://user:pass@example.com/']) {
    assert.throws(() => machineUrl(input));
  }
});

test('macOS workspace paths preserve case and directory grouping follows POSIX boundaries', () => {
  assert.equal(dataDirectory('darwin', {}, '/Users/test'), '/Users/test/Library/Application Support/MORAI');
  assert.equal(nativeWorkspacePath('~/Projects/demo', 'darwin', '/Users/test'), '/Users/test/Projects/demo');
  assert.throws(() => nativeWorkspacePath('relative/path', 'darwin'), /绝对/);
  assert.notEqual(pathKey('/Users/test/Project'), pathKey('/Users/test/project'));
  const result = buildThreadIndex([
    { id: 'one', cwd: '/Users/test/Project/sub' },
    { id: 'two', cwd: '/Users/test/Project-other' }
  ], [{ id: 'project', name: '项目' }], [{ project_id: 'project', path: '/Users/test/Project' }], {});
  assert.equal(result.threads.find(row => row.id === 'one').workspaceId, 'project:project');
  assert.equal(result.threads.find(row => row.id === 'two').workspace, 'Project-other');
});

test('a collapsed desktop project cannot hide a stored thread or replace its workspace', () => {
  const stored = buildThreadIndex([
    { id: 'hidden', project_id: 'score', name: 'Scoring thread', first_user_message: 'Hidden prompt', updated_at_ms: 20 },
    { id: 'recent', project_id: 'score', name: 'Recent thread', updated_at_ms: 10 }
  ], [{ id: 'score', name: '评分项目' }], [], {});
  const result = mergeThreadIndex(stored, {
    threads: [{ id: 'recent', workspaceId: 'unassigned', workspace: '无工作区', running: true }],
    workspaces: [{ id: 'unassigned', name: '无工作区', count: 1 }]
  });
  assert.equal(result.threads[0].preview, 'Hidden prompt');
  assert.deepEqual(result.threads.map(row => [row.id, row.workspaceId, row.running]), [
    ['hidden', 'project:score', false], ['recent', 'project:score', true]
  ]);
  assert.deepEqual(result.workspaces.map(row => [row.id, row.count]), [['project:score', 2]]);
});

test('a confirmed idle desktop state clears an old running badge and an unknown state preserves it', () => {
  const thread = { id: 'chat', workspaceId: 'unassigned', running: true };
  const stored = { threads: [thread], workspaces: [{ id: 'unassigned' }] };
  assert.equal(mergeThreadIndex(stored, { threads: [{ ...thread, running: false }], workspaces: [] }).threads[0].running, false);
  assert.equal(mergeThreadIndex(stored, { threads: [{ ...thread, running: undefined }], workspaces: [] }).threads[0].running, true);
});
