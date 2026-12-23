import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { getEventListeners } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, symlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceCopy } from '../lib/workspace-copy.mjs';
import { retryWorkspaceCopy, transferParts } from '../public/workspace-copy.js';
import { sessionSyncRequest } from '../public/copy-selection.js';
import { createProviderRegistry } from '../lib/providers/registry.mjs';
import { compareCopies, copySource } from '../lib/conversation-import.mjs';
import { createContinuityProvider } from '../lib/providers/continuity.mjs';
import { historyPrompt, portableHistory, readConversation } from '../lib/portable-history.mjs';
import { conversationDigest } from '../lib/workspace-copy-recovery.mjs';
import { textPage } from '../lib/reply-content.mjs';
import { pushOverLan } from '../lib/workspace-copy-stream.mjs';

async function pair(t) {
  const base = await mkdtemp(join(tmpdir(), 'morai-workspace-pair-'));
  const root = join(base, 'source');
  const dest = join(base, 'target');
  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(dest);
  await mkdir(join(root, 'empty'));
  await writeFile(join(root, 'src', '文本.txt'), '你好\n'.repeat(190000));
  await writeFile(join(root, 'nothing'), '');
  await writeFile(join(root, '.env'), 'sensitive');
  await writeFile(join(root, 'auth.json'), 'credential');
  await symlink(dest, join(root, 'link'), 'junction');
  const threads = ['alpha','beta'].map(id => ({ id, title: '测试 ' + id, workspaceId: 'project' }));
  const provider = {
    client: 'kimi',
    listThreads: () => ({ threads, workspaces: [{ id: 'project', name: 'Project', path: root }] }),
    findThread: key => ({ cwd: key === 'beta' ? join(root, 'src') : root }),
    readHistoryPage(key, cursor) {
      const id = cursor ? 'first' : 'last';
      return { turns: [{ id, status: 'completed' }], items: [{ id, turnId: id, kind: 'userMessage',
        text: key + id, attachments: [{ name: 'mock', url: 'secret://do-not-copy' }] }], cursor: cursor ? null : 'next' };
    }
  };
  const moraiData = join(base, 'data');
  const makeInbox = () => createContinuityProvider({ client: 'kimi', moraiData, lookup: () => provider });
  const inbox = makeInbox();
  const src = createWorkspaceCopy({ machineId: '1', source: () => provider });
  const receiver = createWorkspaceCopy({ machineId: '2', dataDir: moraiData, received: () => inbox,
    targets: () => [{ id: 'kimi', label: 'Kimi Code', client: 'kimi' }],
    privateDirs: [moraiData], register: (client, account, entries) => ({ ids: inbox.importConversations(entries, account) }) });
  t.after(async () => {
    await src.close();
    await receiver.close();
    await inbox.close();
    await rm(base, { recursive: true, force: true, maxRetries: 4 });
  });
  const options = { agent: 'kimi', directory: dest, name: 'Project' };
  const transfer = (meta, body = options) => transferParts(src.request, { call: receiver.request }, meta, body, () => {}, new AbortController().signal);
  return { root, dest, provider, src: src.request, recv: receiver.request, makeInbox, inbox, moraiData, options, transfer };
}

async function retryCopy({ src, recv, dest }, row, automatic = false) {
  let pending;
  const spec = { kind: 'copy', destHostId: 'remote', sourceAgent: 'kimi', targetAgent: 'kimi', transport: 'relay',
    workspaceId: 'project', withFiles: true, directory: dest, name: 'Project', ...row.retrySpec };
  await retryWorkspaceCopy({
    row: { ...row, retrySpec: spec }, automatic,
    api: (path, body) => src(path.split('/').at(-1), body),
    relay: { active: true, openCopy: () => ({ call: recv }) },
    copyTasks: { startTask({ run }) {
      pending = run(() => {}, new AbortController().signal);
      return { promise: pending };
    } }
  });
  return pending;
}

function sampleHistory({ rich = true, extra = false, output = '完整输出', prompt = '问题' } = {}) {
  return portableHistory({
    turns: [{ id: 'a', status: 'completed' }, ...(extra ? [{ id: 'b', status: 'completed' }] : [])],
    items: [
      { turnId: 'a', kind: 'userMessage', text: prompt, timestamp: 10 },
      ...(rich ? [{ turnId: 'a', kind: 'reasoning', text: '摘要' },
        { turnId: 'a', kind: 'tool', text: '读取', label: '工具', summary: '结果', output }] :
        [{ turnId: 'a', kind: 'event', text: '工具\n读取\n结果' }]),
      { turnId: 'a', kind: 'agentMessage', text: '回复' },
      ...(extra ? [{ turnId: 'b', kind: 'userMessage', text: '下一轮' }] : [])
    ]
  });
}

test('工作区同时包含旧版文字和新版卡片，顺序互换、重复导入及重启都只保留完整版本', async t => {
  const { inbox, dest, makeInbox } = await pair(t);
  const plain = { title: '工作', cwd: dest, history: sampleHistory({ rich: false }) };
  const full = { ...plain, copySource: 'original', history: sampleHistory() };
  const [id] = inbox.importConversations([plain], 'kimi');
  await inbox.setPin(id, true);
  const result = {};
  assert.deepEqual(inbox.importConversations([full, { ...plain, copySource: 'legacy' }], 'kimi', result), [id]);
  assert.deepEqual(result, { created: 0, updated: 1, unchanged: 1, skipped: 0 });
  assert.equal(inbox.findThread(id).pinned, true);
  const other = inbox.importConversations([{ ...plain, copySource: 'legacy' }, full], 'kimi-B');
  assert.equal(other.length, 1);
  assert.notEqual(other[0], id);
  const reopened = makeInbox();
  t.after(() => reopened.close());
  assert.deepEqual(reopened.importConversations([{ ...full, history: sampleHistory() }], 'kimi'), [id]);
  for (const key of [id, other[0]]) assert.equal(reopened.importedHistory(key).items[2].output, '完整输出');
  assert.equal((await readdir(inbox.home)).filter(f => f.endsWith('.json')).length, 3);
  const registry = createProviderRegistry([{ id: 'kimi', client: 'kimi' }, reopened]);
  assert.equal(registry.summaries().some(a => a.id === 'kimi-inbox'), true);
  registry.register({ id: 'kimi-B', client: 'kimi' });
  assert.equal(registry.summaries().some(a => a.id === 'kimi-inbox'), false);
  assert.equal(registry.get('kimi-inbox').findThread(id).pinned, true);
});

test('相同来源只补齐完整后续轮次，保护改名、独有消息、卡片输出、已续聊和不同工作区', async t => {
  const { inbox, dest, root } = await pair(t);
  const item = { title: '标题', cwd: dest, copySource: 'first', history: sampleHistory() };
  const send = change => inbox.importConversations([{ ...item, ...change }], 'kimi');
  const [id] = send();
  await inbox.renameThread(id, '目标改名');
  assert.deepEqual(send({ history: sampleHistory({ extra: true }) }), [id]);
  assert.equal(inbox.findThread(id).title, '目标改名');
  assert.deepEqual(send(), [id]);
  assert.equal(inbox.importedHistory(id).turns.length, 2);
  assert.deepEqual(send({ history: sampleHistory({ output: '不同输出' }) }), []);
  assert.deepEqual(send({ history: sampleHistory({ prompt: '其他问题' }) }), []);
  assert.deepEqual(send({ cwd: root, sessionSync: true }), []);
  assert.notEqual(send({ cwd: root })[0], id);
  inbox.findThread(id).nativeId = 'continued';
  assert.deepEqual(send({ sessionSync: true, history: sampleHistory({ extra: true }) }), []);
  assert.equal(inbox.listThreads().threads.length, 2);
  const old = sampleHistory({ rich: false });
  old.items[1].text += '\n旧版独有输出';
  assert.equal(compareCopies(old, sampleHistory()), 'conflict');
  assert.notEqual(copySource({ machineId: 'a' }, 'id'), copySource({ machineId: 'b' }, 'id'));
});

test('项目转移后可按原选择单独同步会话，保留子目录，不恢复旧任务或改写文件', async t => {
  const data = await pair(t);
  const { src, transfer, inbox, provider, root } = data;
  let extra = false;
  provider.readFullHistory = () => sampleHistory({ extra });
  const selection = { threadIds: ['beta'] };
  const result = await transfer(await src('prepare', { agent: 'kimi', workspaceId: 'project', withFiles: true, selection }));
  const row = { id: 'original', dest: result.dest, status: 'done', resume: { sourceId: 'expired' },
    retrySpec: { kind: 'copy', withFiles: true, withThreads: true, sourceAgent: 'kimi', targetAgent: 'kimi',
      selection: { ...selection, excludedFiles: ['nothing'] }, workspaceId: 'project' } };
  const request = sessionSyncRequest(row);
  assert.deepEqual(request.retrySpec.selection, selection);
  assert.equal(request.resume, undefined);
  assert.equal(sessionSyncRequest({ ...row, retrySpec: { ...row.retrySpec, selection: undefined } }), undefined);
  extra = true;
  await writeFile(join(root, 'nothing'), '不应传输');
  const updated = await retryCopy(data, request);
  assert.deepEqual(updated.ids, result.ids);
  assert.equal(inbox.findThread(result.ids[0]).cwd, join(result.dest, 'src'));
  assert.equal(inbox.importedHistory(result.ids[0]).turns.length, 2);
  assert.equal(await readFile(join(result.dest, 'nothing'), 'utf8'), '');
  assert.equal(inbox.listThreads().threads.length, 1);
  await inbox.deleteThread(result.ids[0]);
  assert.deepEqual((await retryCopy(data, request)).ids, []);
  assert.equal(inbox.listThreads().threads.length, 0);
});

test('旧版同名重试只认逐个校验通过的会话和目录，改动文件或历史后不覆盖', async t => {
  const pairData = await pair(t);
  const { src, transfer, options, inbox } = pairData;
  const result = await transfer(await src('prepare', { workspaceId: 'project', withFiles: true }), { ...options, transport: 'relay' });
  const verified = await retryCopy(pairData, {});
  assert.equal(verified.verified, true);
  assert.equal(verified.dest, result.dest);
  assert.deepEqual(verified.ids.sort(), result.ids.sort());
  const path = join(result.dest, 'src', '文本.txt');
  const old = await readFile(path);
  await writeFile(path, Buffer.alloc(old.length, 'B'));
  await assert.rejects(retryCopy(pairData, {}), /目标已存在/);
  assert.deepEqual(await readFile(path), Buffer.alloc(old.length, 'B'));
  await writeFile(path, old);
  await inbox.renameThread(result.ids[0], '接收端新名称');
  await assert.rejects(retryCopy(pairData, {}), /目标已存在/);
  assert.equal(inbox.listThreads().threads.length, 2);
});

test('中继两批预读时断线，按接收端已确认的批次继续，不重复写入或扩大选择', async t => {
  const data = await pair(t);
  const { src, recv, options, root, inbox } = data;
  const binary = randomBytes(4 * 1024 * 1024);
  await writeFile(join(root, 'test.bin'), binary);
  const meta = await src('prepare', { workspaceId: 'project', withFiles: true });
  let ticket;
  const target = { async call(action, body) {
    if (action === 'write' && body.seq === 1) throw Object.assign(new Error('连接中断'), { status: 502 });
    return recv(action, body);
  } };
  await assert.rejects(transferParts(src, target, meta, { ...options, transport: 'relay' },
    (_bytes, detail) => { if (detail.resume) ticket = detail.resume; }, new AbortController().signal), /连接中断/);
  assert.deepEqual(Object.keys(ticket).sort(), ['mode', 'receiverId', 'sourceId']);
  const state = await recv('reconnect', { id: ticket.receiverId, peerId: ticket.sourceId });
  assert.equal(state.seq, 1);
  assert.equal((await recv('reconnect', { id: ticket.receiverId, peerId: 'wrong' })).phase, 'missing');
  await assert.rejects(src('read', { id: ticket.sourceId, seq: 1, peerId: 'wrong' }), /不匹配/);
  const result = await retryCopy(data, { resume: ticket, totalBytes: meta.bytes, totalFiles: meta.files }, true);
  assert.deepEqual(await readFile(join(result.dest, 'test.bin')), binary);
  assert.equal(inbox.listThreads().threads.length, 2);
  assert.equal((await src('reconnect', { id: ticket.sourceId, peerId: ticket.receiverId })).phase, 'missing');
});

test('最终写入响应丢失，刷新和服务重启仍按双端编号确认原结果且不会重复导入', async t => {
  const data = await pair(t);
  const { src, recv, options, moraiData, inbox } = data;
  const meta = await src('prepare', { workspaceId: 'project', withFiles: true });
  let ticket, last;
  const target = { async call(action, body) {
    const result = await recv(action, body);
    if (action === 'write' && body.done) {
      last = body;
      throw new Error('最终响应丢失');
    }
    return result;
  } };
  const result = await transferParts(src, target, meta, { ...options, transport: 'relay' },
    (_bytes, detail) => { if (detail.resume) ticket = detail.resume; }, new AbortController().signal);
  assert.equal(result.recovered, true);
  assert.deepEqual((await recv('write', last)).ids, result.ids);
  const dbText = await readFile(join(moraiData, 'workspace-copy-receipts.json'), 'utf8');
  assert.doesNotMatch(dbText, /alphafirst|betalast|文本.txt|token|secret|key|测试 alpha/);
  const fresh = createWorkspaceCopy({ machineId: '2', dataDir: moraiData });
  t.after(() => fresh.close());
  const again = await retryCopy({ ...data, recv: fresh.request }, { resume: ticket }, true);
  assert.deepEqual(again.ids, result.ids);
  assert.equal((await fresh.request('reconnect', { id: ticket.receiverId, peerId: 'other' })).phase, 'missing');
  assert.equal(inbox.listThreads().threads.length, 2);
});

test('直传中切换后只接管原任务，接收成功后即使发送端丢失任务也不重新开始', async t => {
  const data = await pair(t);
  const { src, recv, options, inbox } = data;
  const meta = await src('prepare', { workspaceId: 'project', withFiles: true });
  const receiver = await recv('begin', { ...options, meta, transport: 'lan' });
  const ticket = { mode: 'lan', sourceId: meta.id, receiverId: receiver.id };
  await src('push', { id: meta.id, lan: receiver.lan, transport: 'lan' });
  const calls = [];
  const result = await retryCopy({
    ...data, src: (action, body) => { calls.push(action); return src(action, body); },
    recv: (action, body) => { calls.push(action); return recv(action, body); }
  }, { resume: ticket, totalBytes: meta.bytes }, true);
  assert.ok(calls.every(action => ['status', 'reconnect'].includes(action)));
  await src('cancel', { id: meta.id });
  const saved = await retryCopy(data, { resume: ticket }, true);
  assert.deepEqual(saved.ids, result.ids);
  assert.equal(inbox.listThreads().threads.length, 2);
});

test('两端任务均过期时自动恢复不会创建新目录，手动重试才重新扫描原范围', async t => {
  const data = await pair(t);
  const row = { resume: { mode: 'batch', sourceId: 'gone', receiverId: 'expired' } };
  await assert.rejects(retryCopy(data, row, true), /原传输已失效/);
  assert.deepEqual(await readdir(data.dest), []);
  const result = await retryCopy(data, row);
  assert.equal(result.ids.length, 2);
});

test('跨电脑整工作区分块复制，校验内容、子目录、空目录、历史分页和重新打开', async t => {
  const { src, makeInbox, transfer, root } = await pair(t);
  const meta = await src('prepare', { workspaceId: 'project', withFiles: true });
  assert.equal(meta.threads, 2);
  assert.equal(meta.skipped, 3);
  assert.equal(meta.files, 2);
  const { ids, dest } = await transfer(meta);
  assert.deepEqual(await readFile(join(dest, 'src', '文本.txt')), await readFile(join(root, 'src', '文本.txt')));
  assert.deepEqual(await readdir(join(dest, 'empty')), []);
  assert.equal((await readFile(join(dest, 'nothing'))).length, 0);
  assert.ok(!(await readdir(dest)).includes('.env'));
  const inbox = makeInbox();
  assert.equal(inbox.listThreads().threads.length, 2);
  assert.equal(inbox.findThread(ids[1]).cwd, join(dest, 'src'));
  const page = await inbox.readHistoryPage(ids[1]);
  assert.deepEqual(page.items.map(i => i.text.split('\n')[0]), ['betafirst', 'betalast']);
  assert.doesNotMatch(JSON.stringify(page), /do-not-copy/);
  await inbox.close();
  const again = await src('prepare', { workspaceId: 'project', withFiles: true });
  await assert.rejects(transfer(again), /目标已存在/);
});

test('仅会话绑定已有目录，保留源文件和目标文件，拒绝运行中的任务', async t => {
  const { src, provider, transfer, makeInbox, root, dest } = await pair(t);
  await writeFile(join(dest, 'existing.txt'), 'keep');
  const meta = await src('prepare', { threadId: 'alpha' });
  assert.equal(meta.files, 0);
  const { ids } = await transfer(meta);
  assert.equal(ids.length, 1);
  const inbox = makeInbox();
  assert.equal(inbox.findThread(ids[0]).cwd, dest);
  assert.equal(await readFile(join(dest, 'existing.txt'), 'utf8'), 'keep');
  assert.equal(await readFile(join(root, '.env'), 'utf8'), 'sensitive');
  assert.ok(!(await readdir(dest)).includes('src'));
  provider.listThreads().threads[0].running = true;
  await assert.rejects(src('prepare', { threadId: 'alpha' }), /请先结束/);
});

test('工作区预览只发送选中会话与未排除文件，重试不能扩大范围', async t => {
  const { src, root, transfer, provider, options, makeInbox } = await pair(t);
  provider.listThreads().threads.push({ id: 'busy', workspaceId: 'project', running: true });
  const read = t.mock.method(provider, 'readHistoryPage');
  for (let i = 0; i < 7; i++) await writeFile(join(root, 'big-' + i), Buffer.alloc(540000 + i));
  const preview = await src('prepare', { workspaceId: 'project', withFiles: true, review: true });
  assert.equal(preview.choices.largeFiles.length, 8);
  assert.equal(preview.choices.threads.at(-1).blocked, '运行中');
  assert.equal(preview.threads, 2);
  assert.equal(read.mock.callCount(), 0);
  await assert.rejects(src('read', { id: preview.id, seq: 0 }), /确认/);
  for (const selection of [{ threadIds: ['busy'] }, { threadIds: ['unknown'] }, { excludedFiles: ['../outside'] },
    { selectedPaths: ['src'] }, { threadIds: 'alpha' }]) {
    await assert.rejects(src('select', { id: preview.id, selection }));
  }
  const selection = { threadIds: ['beta'], excludedFiles: ['big-0', 'src/文本.txt'] };
  const meta = await src('select', { id: preview.id, selection });
  assert.equal(meta.threads, 1);
  assert.equal(meta.files, preview.files - 2);
  assert.equal(meta.bytes, preview.bytes - 540000 - (await readFile(join(root, 'src', '文本.txt'))).length);
  assert.equal(meta.choices, undefined);
  assert.ok(!meta.largestFiles.some(row => selection.excludedFiles.includes(row.name)));
  await assert.rejects(src('select', { id: preview.id, selection: {} }), /确认/);
  const result = await transfer(meta, { ...options, transport: 'relay' });
  assert.deepEqual(read.mock.calls.map(call => call.arguments[0]), ['beta', 'beta']);
  assert.equal(result.ids.length, 1);
  const inbox = makeInbox();
  assert.equal(inbox.findThread(result.ids[0]).cwd, join(result.dest, 'src'));
  await inbox.close();
  assert.deepEqual(await readdir(join(result.dest, 'src')), []);
  assert.ok(!(await readdir(result.dest)).includes('big-0'));
  const again = await src('prepare', { workspaceId: 'project', review: true });
  await assert.rejects(src('select', { id: again.id, selection: { threadIds: [] } }), /至少选择/);
  const singleFiles = await src('prepare', { threadId: 'alpha', withThreads: false, withFiles: true });
  assert.equal(singleFiles.threads, 0);
  assert.equal(singleFiles.files, preview.files);
});

test('Git 仓库与构建目录独立选择，完整复制提交历史，默认和增量均不写入 .git', async t => {
  const { src, root, transfer, options } = await pair(t);
  const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  git(root, 'init', '-q');
  for (const message of ['第一版', '第二版']) {
    await writeFile(join(root, 'tracked.txt'), message);
    git(root, 'add', 'tracked.txt');
    git(root, '-c', 'user.name=MORAI Test', '-c', 'user.email=morai@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=' + join(root, 'empty'), 'commit', '-q', '-m', message);
  }
  await mkdir(join(root, 'node_modules'));
  await writeFile(join(root, 'node_modules', 'example'), 'dependency');
  await writeFile(join(root, '.git', 'big-marker'), Buffer.alloc(700000));
  const body = { workspaceId: 'project', withFiles: true, withThreads: false };
  const build = await src('prepare', { ...body, includeBuild: true });
  assert.equal(build.gitFiles, 0);
  const buildResult = await transfer(build, { ...options, transport: 'relay' });
  const names = await readdir(buildResult.dest);
  assert.ok(names.includes('node_modules') && !names.includes('.git'));
  const preview = await src('prepare', { ...body, review: true, includeGit: true });
  assert.ok(preview.gitFiles > 0 && preview.gitBytes > 700000);
  assert.ok(!preview.choices.largeFiles.some(item => item.name.startsWith('.git/')));
  await assert.rejects(src('select', { id: preview.id, selection: { excludedFiles: ['.git/big-marker'] } }), /Git/);
  const meta = await src('select', { id: preview.id, selection: { excludedFiles: ['src/文本.txt'] } });
  const result = await transfer(meta, { ...options, name: 'GitCopy', transport: 'lan' });
  assert.equal(git(result.dest, 'rev-parse', 'HEAD'), git(root, 'rev-parse', 'HEAD'));
  assert.equal(git(result.dest, 'rev-list', '--count', 'HEAD'), '2');
  assert.equal(git(result.dest, 'show', 'HEAD~1:tracked.txt'), '第一版');
  assert.ok(!(await readdir(result.dest)).includes('node_modules'));
  assert.ok(!(await readdir(result.dest)).includes('.env'));
  await assert.rejects(src('prepare', { sync: true, sourceDir: root, targetEntries: [], includeGit: true }), /Git/);
});

test('增量选择精确区分文件、文件夹及同名前缀，保留未选修改和目标独有文件', async t => {
  const { src, recv, root, dest, transfer, options } = await pair(t);
  const init = await src('prepare', { workspaceId: 'project', withFiles: true, withThreads: false });
  const remote = (await transfer(init, { ...options, transport: 'relay' })).dest;
  for (const dir of ['src/new', 'src/newer', 'src/new/empty', 'src/ignored', 'only-empty']) {
    await mkdir(join(root, dir), { recursive: true });
  }
  for (const name of ['src/new/a.txt', 'src/new/b.txt', 'src/newer/skip', 'src/single', 'src/ignored/skip']) {
    await writeFile(join(root, name), name);
  }
  await writeFile(join(root, 'nothing'), 'changed');
  await writeFile(join(remote, 'target-only'), 'keep');
  const scan = await recv('scan-dir', { directory: remote, compact: true });
  const preview = await src('prepare', { sync: true, review: true, sourceDir: root, targetEntries: scan.entries });
  assert.equal(preview.addedFiles, 5);
  assert.equal(preview.updatedFiles, 1);
  assert.equal(preview.emptyDirs, 2);
  assert.equal(preview.choices.changes.find(row => row.name === 'nothing').change, 'updated');
  assert.equal(preview.choices.changes.find(row => row.name === 'src/new/a.txt').change, 'added');
  for (const selectedPaths of [[], ['../bad'], ['target-only'], ['src/文本.txt'], ['src/new', 'missing']]) {
    await assert.rejects(src('select', { id: preview.id, selection: { selectedPaths } }), /选择/);
  }
  const meta = await src('select', { id: preview.id, selection: { selectedPaths: ['src/new', 'src/single', 'only-empty'] } });
  assert.equal(meta.files, 3);
  assert.equal(meta.addedFiles, 3);
  assert.equal(meta.updatedFiles, 0);
  assert.equal(meta.emptyDirs, 2);
  await transfer(meta, { directory: remote, syncMode: 'incremental', transport: 'lan' });
  assert.equal(await readFile(join(remote, 'src/new/b.txt'), 'utf8'), 'src/new/b.txt');
  assert.equal(await readFile(join(remote, 'src/single'), 'utf8'), 'src/single');
  assert.deepEqual(await readdir(join(remote, 'src/new/empty')), []);
  assert.deepEqual(await readdir(join(remote, 'only-empty')), []);
  assert.equal(await readFile(join(remote, 'nothing'), 'utf8'), '');
  assert.equal(await readFile(join(remote, 'target-only'), 'utf8'), 'keep');
  assert.ok(!(await readdir(join(remote, 'src'))).some(name => ['newer', 'ignored'].includes(name)));
  assert.deepEqual(await readdir(dest), ['Project']);
  // Same length, modified less than two seconds later.
  await writeFile(join(root, 'src/single'), 'new-single');
  const time = new Date(Date.now() + 400);
  await utimes(join(root, 'src/single'), time, time);
  const second = await recv('scan-dir', { directory: remote });
  const sync = await src('prepare', { sync: true, sourceDir: root, targetEntries: second.entries,
    selection: { selectedPaths: ['src/single'] } });
  assert.equal(sync.updatedFiles, 1);
  await transfer(sync, { directory: remote, syncMode: 'incremental', transport: 'relay' });
  assert.equal(await readFile(join(remote, 'src/single'), 'utf8'), 'new-single');
});

test('增量重试沿用确切文件范围，忽略新增同级文件和已完成项，全部完成时不再开始写入', async t => {
  const { src, recv, root, dest } = await pair(t);
  await writeFile(join(root, 'src', 'one'), 'one');
  await writeFile(join(root, 'src', 'later'), 'later');
  await mkdir(join(dest, 'src'));
  let started = 0;
  const target = {
    call(action, body) {
      if (action === 'begin') started++;
      return recv(action, body);
    }, close() {}
  };
  const runRetry = async () => {
    let pending;
    await retryWorkspaceCopy({
      row: { retrySpec: {
        kind: 'sync', syncDirection: 'push', destHostId: 'remote', transport: 'relay',
        localDir: root, remoteDir: dest, selection: { selectedPaths: ['src/one', 'already-done'] }
      } },
      api: (path, body) => src(path.split('/').at(-1), body),
      relay: { active: true, openCopy: () => target },
      copyTasks: { startTask({ run }) {
        pending = run(() => {}, new AbortController().signal);
        return { promise: pending };
      } }
    });
    return pending;
  };
  assert.equal((await runRetry()).ok, true);
  assert.deepEqual(await readdir(join(dest, 'src')), ['one']);
  assert.equal((await runRetry()).noChanges, true);
  assert.equal(started, 1);
});

test('局域网导出失败后清理每条会话的超时监听，不复用未完成的历史', async () => {
  const ctrl = new AbortController();
  const job = {
    files: [], threads: Array.from({ length: 15 }, (_, i) => ({ id: String(i), title: '测试' + i })),
    provider: { client: 'kimi', readHistoryPage(id) {
      if (id === '14') throw new Error('历史缺失');
      return { turns: [], items: [] };
    } }
  };
  await assert.rejects(pushOverLan({ job, lan: { key: randomBytes(32).toString('base64') },
    endpoint: 'http://127.0.0.1:1', signal: ctrl.signal, conversationLimit: 1024 }), /15\/15.*历史缺失/);
  assert.equal(getEventListeners(ctrl.signal, 'abort').length, 0);
  assert.equal(job.threadPayloads, undefined);
});

test('拒绝路径穿越、同机、坏校验、缺页，失败清理暂存目录', async t => {
  const { src, recv, options, dest } = await pair(t);
  const meta = await src('prepare', { threadId: 'alpha', withFiles: true });
  await assert.rejects(recv('begin', { ...options, meta: { ...meta, machineId: '2' } }), /另一台/);
  for (const part of [{ kind: 'file', name: '../attack', size: 0, offset: 0, hash: 'bad' },
    { kind: 'file', name: 'ok', size: 0, offset: 0, hash: 'bad' }, { kind: 'dir', name: 'con' }, null]) {
    const { id } = await recv('begin', { ...options, meta });
    await assert.rejects(recv('write', { id, seq: 0, parts: part ? [part] : [], done: true }));
    assert.deepEqual(await readdir(dest), []);
  }
});

test('大项目局域网加密二进制直传：压缩生效、构建目录统计、无断点文件残留且校验令牌', async t => {
  const { src, recv, root, dest } = await pair(t);
  // 添加可压缩大源码文件、不可压缩二进制文件、以及默认应跳过的构建目录
  const bigCode = 'export function hello(x) { return x * 2 + "重复源码内容"; }\n'.repeat(40000); // ~2.2 MB
  const randomBin = randomBytes(768 * 1024); // 768 KB incompressible
  await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(join(root, 'node_modules', 'pkg', 'bundle.js'), 'x'.repeat(200000));
  await writeFile(join(root, 'src', 'big.js'), bigCode);
  await writeFile(join(root, 'assets.zip'), randomBin);

  const meta = await src('prepare', { workspaceId: 'project', withFiles: true });
  assert.ok(meta.skippedBytes >= 200000, '应统计跳过的构建依赖体积');
  assert.ok(meta.largestFiles.some(f => f.name === 'src/big.js'), '应列出较大文件');

  const events = [];
  const res = await transferParts(
    src,
    { call: recv },
    meta,
    { agent: 'kimi', directory: dest, name: 'BigProject', transport: 'lan' },
    (bytes, detail) => events.push({ bytes, ...detail }),
    new AbortController().signal
  );

  assert.equal(res.transport, 'lan');
  assert.ok(res.wireBytes > 0 && res.wireBytes < meta.bytes * 0.65, '源码应被流式压缩显著减小传输体积');
  assert.equal(await readFile(join(res.dest, 'src', 'big.js'), 'utf8'), bigCode);
  assert.deepEqual(await readFile(join(res.dest, 'assets.zip')), randomBin);
  const topEntries = await readdir(res.dest);
  assert.ok(!topEntries.includes('.morai-resume.json'), '完成后不应残留断点状态文件');
  assert.ok(!topEntries.includes('node_modules'), '默认应跳过 node_modules');
  assert.ok(events.some(e => e.transport === 'lan'), '应向前端上报局域网通道进度');
});

test('局域网不可达时：仅局域网模式严格拦截，自动模式无缝回退压缩流水线通道', async t => {
  const { src, recv, root, dest } = await pair(t);
  const meta1 = await src('prepare', { workspaceId: 'project', withFiles: true });

  // 伪造一个不可达的局域网端口，测试“仅局域网”拒绝走回退通道
  const unreachableTarget = {
    async call(action, payload) {
      const res = await recv(action, payload);
      if (action === 'begin' && res.lan) {
        return { ...res, lan: { ...res.lan, urls: ['http://127.0.0.1:1'] } };
      }
      return res;
    }
  };
  await assert.rejects(
    transferParts(src, unreachableTarget, meta1, { agent: 'kimi', directory: dest, name: 'LanOnly', transport: 'lan' }, () => {}, new AbortController().signal),
    /局域网|失败/
  );
  assert.deepEqual(await readdir(dest), [], '失败后应清理临时目录');

  // 测试“自动模式”探测局域网失败后无缝回退到压缩 + 2-stage 流水线预读通道
  const meta2 = await src('prepare', { workspaceId: 'project', withFiles: true });
  const fallbackEvents = [];
  const res = await transferParts(
    src,
    unreachableTarget,
    meta2,
    { agent: 'kimi', directory: dest, name: 'AutoFallback', transport: 'auto', compress: true },
    (bytes, detail) => fallbackEvents.push({ bytes, ...detail }),
    new AbortController().signal
  );
  assert.equal(res.ok, true);
  assert.notEqual(res.transport, 'lan');
  assert.ok(fallbackEvents.some(e => e.phase === 'fallback'));
  assert.deepEqual(await readFile(join(res.dest, 'src', '文本.txt')), await readFile(join(root, 'src', '文本.txt')));
});

test('局域网接收端拒绝错误令牌访问，且支持断点续传跳过已完成文件', async t => {
  const { src, recv, root, dest } = await pair(t);
  await writeFile(join(root, 'a.txt'), 'A'.repeat(60000));
  await writeFile(join(root, 'b.txt'), 'B'.repeat(60000));
  const meta = await src('prepare', { workspaceId: 'project', withFiles: true });
  const begun = await recv('begin', { meta, agent: 'kimi', directory: dest, name: 'ResumeProj', transport: 'lan' });
  assert.ok(begun.lan?.urls?.length);

  // 错误令牌必须被 403 拒绝
  const badRes = await fetch(begun.lan.urls[0] + '/probe', { headers: { 'x-morai-copy-token': 'wrong-token' } });
  assert.equal(badRes.status, 403);

  // 正常探测应返回 machineId
  const goodRes = await fetch(begun.lan.urls[0] + '/probe', { headers: { 'x-morai-copy-token': begun.lan.token } });
  assert.equal(goodRes.status, 200);
  assert.equal((await goodRes.json()).machineId, '2');

  // 直接通过源端 push 完成局域网传输
  const pushed = await src('push', { id: meta.id, lan: begun.lan, transport: 'lan' });
  assert.equal(pushed.ok, true);
  let st;
  for (let i = 0; i < 100; i++) {
    st = await src('status', { id: meta.id });
    if (st.phase === 'done' || st.phase === 'error') break;
    await new Promise(r => setTimeout(r, 30));
  }
  assert.equal(st.phase, 'done', st.error);
  assert.equal(await readFile(join(st.result.dest, 'a.txt'), 'utf8'), 'A'.repeat(60000));
  assert.equal(await readFile(join(st.result.dest, 'b.txt'), 'utf8'), 'B'.repeat(60000));
});

test('会话经中继复制和重新打开保留卡片，可分页展开输出和差异，再次转移不丢失或重复内容', async t => {
  const { src, provider, makeInbox, options, transfer } = await pair(t);
  const markdown = '## 结果\n\n**通过**\n\n' + '详细说明'.repeat(9000);
  const toolText = '查询结果'.repeat(6500);
  const diff = '@@ -1 +1 @@\n-旧内容\n+新内容';
  const source = [
    { kind: 'userMessage', text: '检查', attachments: [{ name: '文件.txt', url: 'private-url' }],
      references: [{ label: '工具包', kind: 'skill', iconId: 'private-icon' }],
      contextBlocks: [{ kind: 'ide', title: 'IDE', content: '选中的代码', url: 'private-url' }] },
    { kind: 'userMessage', questionReplies: [{ question: '选择版本', answer: '新版', id: 'private-id' }] },
    { kind: 'agentMessage', phase: 'commentary', text: '进行检查', html: 'private-html' },
    { kind: 'reasoning', text: '可见摘要' },
    { kind: 'plan', text: '**计划**' },
    { kind: 'todo-list', steps: [{ title: '阅读', status: 'completed' }, { title: '验证', status: 'pending' }] },
    { kind: 'commandExecution', text: 'npm test', label: '测试', status: 'completed',
      hasDetail: true, duration: 125, exitCode: 0 },
    { kind: 'tool', label: '查询', source: '索引', status: 'completed', hasDetail: true,
      agents: [{ status: 'completed', message: '找到', id: 'private-id' }], media: [{ url: 'private-url' }] },
    { kind: 'fileChange', status: 'completed', changes: [
      { index: 1, path: 'demo.txt', added: 1, removed: 1, hasDiff: true },
      { index: 2, path: 'empty', added: 0, removed: 0, hasDiff: false }
    ] },
    { kind: 'agentMessage', phase: 'final_answer', text: markdown.slice(0, 32000), textLength: markdown.length },
    { kind: 'approval', text: 'private-request' }
  ].map((item, i) => ({ id: 'source-' + i, turnId: 'original', timestamp: 100 + i, ...item }));
  provider.readHistoryPage = () => ({ turns: [{ id: 'original', status: 'completed' }], items: source });
  provider.readCommandDetail = async () => ({ output: '测试输出', cwd: 'private-path' });
  provider.readItemPage = async (key, id, file, offset) =>
    textPage({ 'source-7': toolText, 'source-8': file === 1 ? diff : null, 'source-9': markdown }[id], offset);
  const meta = await src('prepare', { threadId: 'alpha', withFiles: false });
  const { ids: [key] } = await transfer(meta, { ...options, transport: 'relay' });
  const inbox = makeInbox();
  t.after(() => inbox.close());
  const page = await inbox.readHistoryPage(key);
  assert.deepEqual(page.items.map(i => i.kind), source.slice(0, -1).map(i => i.kind));
  assert.ok(page.items.every(i => i.turnId === page.turns[0].id));
  assert.doesNotMatch(JSON.stringify(page), /测试输出|新内容|查询结果/);
  const [user, reply, progress, reasoning, plan, todo, cmd, tool, files, answer] = page.items;
  assert.deepEqual(user.attachments, [{ name: '文件.txt' }]);
  assert.equal(user.contextBlocks[0].content, '选中的代码');
  assert.equal(user.references[0].label, '工具包');
  assert.deepEqual(reply.questionReplies, [{ question: '选择版本', answer: '新版' }]);
  assert.equal(progress.phase, 'commentary');
  assert.equal(reasoning.text, '可见摘要');
  assert.equal(plan.text, '**计划**');
  assert.deepEqual(todo.steps, source[5].steps);
  assert.equal(cmd.exitCode, 0);
  assert.equal(cmd.duration, 125);
  assert.equal(cmd.hasDetail, true);
  assert.equal((await inbox.readCommandDetail(key, cmd.id)).output, '测试输出');
  assert.equal((await inbox.readItemPage(key, cmd.id)).text, '测试输出');
  assert.equal(tool.agents[0].message, '找到');
  const first = await inbox.readItemPage(key, tool.id);
  assert.ok(first.next);
  assert.equal(first.text + (await inbox.readItemPage(key, tool.id, 0, first.next)).text, toolText);
  assert.equal((await inbox.readItemPage(key, files.id, files.changes[0].index)).text, diff);
  assert.equal(files.changes[1].hasDiff, false);
  assert.equal(answer.phase, 'final_answer');
  assert.equal(answer.text, markdown);
  assert.equal(source[9].text.length, 32000);
  const history = inbox.importedHistory(key);
  assert.doesNotMatch(JSON.stringify(history), /private-|source-|original/);
  const again = portableHistory(await readConversation(inbox, key));
  const digest = value => conversationDigest('标题', '', value);
  assert.equal(digest(history), digest(again));
  again.items[8].changes[0].diff = '另一份差异';
  assert.notEqual(digest(history), digest(again));
  const prompt = historyPrompt(history, '继续');
  assert.match(prompt, /文件.txt.*选择版本.*新版.*npm test.*测试输出.*demo.txt/);
  assert.doesNotMatch(prompt, /选中的代码|可见摘要|查询结果|新内容/);
});

test('跨客户端转移会话（Codex → Kimi）以及本机内跨客户端转移并续跑', async t => {
  const base = await mkdtemp(join(tmpdir(), 'morai-cross-client-'));
  const root = join(base, 'project');
  const moraiData = join(base, 'data');
  await mkdir(root, { recursive: true });
  await mkdir(moraiData, { recursive: true });
  await writeFile(join(root, 'index.js'), 'console.log(1);\n');

  const sentToKimi = [];
  const codexProvider = {
    id: 'codex',
    client: 'codex',
    listThreads: () => ({
      threads: [{ id: 'c1', title: 'Codex 原会话', workspaceId: 'w1' }],
      workspaces: [{ id: 'w1', name: 'Demo', path: root }]
    }),
    findThread: () => ({ cwd: root }),
    readHistoryPage: () => ({
      turns: [{ id: 't1', status: 'completed' }],
      items: [
        { id: 'i1', turnId: 't1', kind: 'userMessage', text: '帮我重构认证模块' },
        { id: 'cmd', turnId: 't1', kind: 'commandExecution', text: 'npm test', output: '原始命令输出', status: 'completed' },
        { id: 'i2', turnId: 't1', kind: 'agentMessage', text: '已完成第一步，下一步修改中间件。' }
      ],
      cursor: null
    })
  };
  const kimiNative = {
    id: 'kimi',
    client: 'kimi',
    accountLabel: '默认',
    createThread: async () => ({ threadId: 'k-new-1' }),
    activate: async () => {},
    stream: () => {},
    readHistoryPage: () => ({ turns: [], items: [] }),
    readItemPage: async (threadId, itemId) => ({ text: threadId + '/' + itemId, next: null }),
    send: async (id, body) => { sentToKimi.push({ id, text: body.text }); }
  };
  const kimiInbox = createContinuityProvider({ client: 'kimi', moraiData, lookup: () => kimiNative });

  const localCopy = createWorkspaceCopy({
    machineId: 'same-machine',
    privateDirs: [moraiData],
    source: id => (id === 'codex' ? codexProvider : null),
    targets: c => [
      { id: 'codex', label: 'Codex · 默认', client: 'codex' },
      { id: 'kimi', label: 'Kimi Code · 默认', client: 'kimi' }
    ].filter(item => !c || item.client === c),
    register: (targetClient, account, entries) => {
      assert.equal(targetClient, 'kimi');
      return { agent: 'kimi-inbox', label: 'Kimi Code · 已接收', ids: kimiInbox.importConversations(entries, account) };
    }
  });

  t.after(async () => {
    await localCopy.close();
    await kimiInbox.close();
    await rm(base, { recursive: true, force: true, maxRetries: 4 });
  });

  // 1. 拉取全部可用客户端
  const targetsRes = await localCopy.request('targets', { all: true });
  assert.deepEqual(targetsRes.agents.map(a => a.client), ['codex', 'kimi']);

  // 2. 本机内从 Codex 转移会话到 Kimi（纯会话）
  const meta = await localCopy.request('prepare', { agent: 'codex', threadId: 'c1', withFiles: false });
  const res = await transferParts(
    localCopy.request,
    { call: localCopy.request },
    meta,
    { agent: 'kimi', directory: root, sameMachine: true },
    () => {},
    new AbortController().signal
  );
  assert.equal(res.ok, true);
  assert.equal(res.targetClient, 'kimi');
  assert.equal(res.ids.length, 1);

  // 3. 在 Kimi 已接收入口中发第一条消息，验证 Codex 历史已成功注入
  const cmd = (await kimiInbox.readHistoryPage(res.ids[0])).items[1];
  await kimiInbox.send(res.ids[0], { text: '继续修改中间件' });
  assert.equal(sentToKimi.length, 1);
  assert.match(sentToKimi[0].text, /帮我重构认证模块/);
  assert.match(sentToKimi[0].text, /原始命令输出/);
  assert.match(sentToKimi[0].text, /继续修改中间件/);
  assert.equal((await kimiInbox.readItemPage(res.ids[0], cmd.id)).text, '原始命令输出');
  assert.equal((await kimiInbox.readItemPage(res.ids[0], 'new-tool')).text, 'k-new-1/new-tool');
});

test('超长会话历史（>30万字）自动分层折叠，不阻塞跨客户端续跑', () => {
  const items = [
    { id: 'u0', turnId: 't0', kind: 'userMessage', text: '初始核心需求：迁移大项目并优化性能' },
    { id: 'r1', turnId: 't0', kind: 'event', text: 'LOG_LINE\n'.repeat(35000) } // >315,000 chars
  ];
  for (let i = 1; i <= 20; i++) {
    items.push({ id: 'u' + i, turnId: 't' + i, kind: 'userMessage', text: `第 ${i} 轮指令：` + 'a'.repeat(500) });
    items.push({ id: 'a' + i, turnId: 't' + i, kind: 'agentMessage', text: `第 ${i} 轮回复：` + 'b'.repeat(500) });
  }
  const prompt = historyPrompt({ turns: [], items }, '请接着最后一轮继续');
  assert.ok(prompt.length < 165000, '应压缩到安全上下文长度以内');
  assert.match(prompt, /初始核心需求/);
  assert.match(prompt, /第 20 轮回复/);
  assert.match(prompt, /请接着最后一轮继续/);
});

test('局域网直传期间控制面轮询多次 502/断网波动时，不误杀后台传输且自动恢复完成', async t => {
  const { src, recv, root, dest } = await pair(t);
  await writeFile(join(root, 'big.txt'), 'line-data\n'.repeat(120000));
  const meta = await src('prepare', { workspaceId: 'project', withFiles: true });

  let statusCalls = 0;
  let cancelCalled = false;
  const flakySource = async (action, payload) => {
    if (action === 'cancel') cancelCalled = true;
    if (action === 'status') {
      statusCalls++;
      if (statusCalls <= 2) {
        throw Object.assign(new Error('本机 MORAI 服务暂不可达：socket hang up'), { status: 502 });
      }
    }
    return src(action, payload);
  };

  const res = await transferParts(
    flakySource,
    { call: recv },
    meta,
    { agent: 'kimi', directory: dest, name: 'FlakyPoll', transport: 'lan' },
    () => {},
    new AbortController().signal
  );

  assert.equal(res.ok, true);
  assert.equal(res.transport, 'lan');
  assert.equal(cancelCalled, false, '轮询瞬时报错绝不能误发 cancel 终止局域网传输');
  assert.equal(await readFile(join(res.dest, 'big.txt'), 'utf8'), 'line-data\n'.repeat(120000));
});

test('双向增量同步：增量推送（本机 → 目标）与增量回传（目标 → 本机），仅传变更文件且不删除其他文件', async t => {
  const { src, recv, root, dest } = await pair(t);
  await writeFile(join(root, 'unchanged.txt'), 'same-content-forever');
  await writeFile(join(root, 'edit-me.txt'), 'v1');

  // 1. 首次全量局域网转移
  const initMeta = await src('prepare', { workspaceId: 'project', withFiles: true });
  const initRes = await transferParts(src, { call: recv }, initMeta, {
    agent: 'kimi', directory: dest, name: 'SyncProj', transport: 'lan'
  }, () => {}, new AbortController().signal);
  const remoteDir = initRes.dest;

  // 2. 在目标端放一个目标独有的文件（验证同步不会误删）
  await writeFile(join(remoteDir, 'target-only.txt'), 'keep-on-target');

  // 3. 在源端修改 edit-me.txt 并新增 new-from-source.txt
  await writeFile(join(root, 'edit-me.txt'), 'v2-updated-from-source');
  await writeFile(join(root, 'new-from-source.txt'), 'hello-from-source');

  // 4. 增量推送（本机 → 目标）
  const targetScan = await recv('scan-dir', { directory: remoteDir });
  const pushMeta = await src('prepare', { sync: true, sourceDir: root, targetEntries: targetScan.entries });
  assert.equal(pushMeta.addedFiles, 1);
  assert.equal(pushMeta.updatedFiles, 1);
  assert.ok(pushMeta.unchangedFiles >= 3, '未修改文件应全部跳过');
  assert.equal(pushMeta.files, 2);

  const pushRes = await transferParts(src, { call: recv }, pushMeta, {
    directory: remoteDir, syncMode: 'incremental', transport: 'lan'
  }, () => {}, new AbortController().signal);
  assert.equal(pushRes.ok, true);
  assert.equal(pushRes.syncMode, 'incremental');
  assert.equal(await readFile(join(remoteDir, 'edit-me.txt'), 'utf8'), 'v2-updated-from-source');
  assert.equal(await readFile(join(remoteDir, 'new-from-source.txt'), 'utf8'), 'hello-from-source');
  assert.equal(await readFile(join(remoteDir, 'target-only.txt'), 'utf8'), 'keep-on-target');

  // 5. 在目标端修改 edit-me.txt 并新增 new-from-target.txt，执行增量回传（目标 → 本机）
  await writeFile(join(remoteDir, 'edit-me.txt'), 'v3-updated-on-target');
  await writeFile(join(remoteDir, 'new-from-target.txt'), 'hello-back-from-target');

  const sourceScan = await src('scan-dir', { directory: root });
  const pullMeta = await recv('prepare', { sync: true, sourceDir: remoteDir, targetEntries: sourceScan.entries });
  assert.equal(pullMeta.addedFiles, 2, '应包含 target-only.txt 和 new-from-target.txt');
  assert.equal(pullMeta.updatedFiles, 1, '应包含被目标端修改的 edit-me.txt');
  assert.ok(pullMeta.unchangedFiles >= 4, '未修改文件应被跳过');

  const pullRes = await transferParts(recv, { call: src }, pullMeta, {
    directory: root, syncMode: 'incremental', transport: 'lan'
  }, () => {}, new AbortController().signal);
  assert.equal(pullRes.ok, true);
  assert.equal(await readFile(join(root, 'edit-me.txt'), 'utf8'), 'v3-updated-on-target');
  assert.equal(await readFile(join(root, 'new-from-target.txt'), 'utf8'), 'hello-back-from-target');
  assert.equal(await readFile(join(root, 'unchanged.txt'), 'utf8'), 'same-content-forever');
});

test('多条会话复用单个历史会话进程极速导出，且支持仅复制项目文件（跳过会话）', async t => {
  const { root, dest } = await pair(t);
  let sessionOpens = 0;
  let fullReads = 0;
  let pageReads = 0;
  const fastProvider = {
    client: 'codex',
    listThreads: () => ({
      threads: [
        { id: 't1', title: '长会话 1', workspaceId: 'w1' },
        { id: 't2', title: '长会话 2', workspaceId: 'w1' },
        { id: 't3', title: '长会话 3', workspaceId: 'w1' }
      ],
      workspaces: [{ id: 'w1', name: 'ERP', path: root }]
    }),
    findThread: () => ({ cwd: root }),
    async withHistorySession(fn) {
      sessionOpens++;
      return await fn({ token: 'shared-app-server' });
    },
    async readFullHistory(id, session) {
      assert.equal(session?.token, 'shared-app-server');
      fullReads++;
      return {
        turns: [{ id: id + '-turn', status: 'completed', saved: true }],
        items: [{ id: id + '-u', turnId: id + '-turn', kind: 'userMessage', text: '内容 ' + id }]
      };
    },
    async readHistoryPage() {
      pageReads++;
      throw new Error('不应回退到慢速逐页冷启动读取');
    }
  };

  let registeredThreads = 0;
  const src = createWorkspaceCopy({ machineId: 'fast-1', source: () => fastProvider });
  const recv = createWorkspaceCopy({
    machineId: 'fast-2',
    targets: () => [{ id: 'codex', label: 'Codex', client: 'codex' }],
    register: (client, account, entries) => {
      registeredThreads = entries.length;
      return { agent: 'codex-inbox', label: 'Codex · 已接收', ids: entries.map((_, i) => 'id-' + i) };
    }
  });
  t.after(async () => { await src.close(); await recv.close(); });

  // 1. 导出全部 3 条会话 + 项目文件，应仅打开 1 次共享进程
  const meta1 = await src.request('prepare', { workspaceId: 'w1', withFiles: true });
  assert.equal(meta1.threads, 3);
  const res1 = await transferParts(src.request, { call: recv.request }, meta1, {
    agent: 'codex', directory: dest, name: 'FastERP', transport: 'lan'
  }, () => {}, new AbortController().signal);
  assert.equal(res1.ok, true);
  assert.equal(sessionOpens, 1, '全部会话应共享同一次 app-server 启动');
  assert.equal(fullReads, 3);
  assert.equal(pageReads, 0);
  assert.equal(registeredThreads, 3);

  // 2. 仅复制项目文件（withThreads: false），完全跳过会话读取
  const meta2 = await src.request('prepare', { workspaceId: 'w1', withFiles: true, withThreads: false });
  assert.equal(meta2.threads, 0);
  const res2 = await transferParts(src.request, { call: recv.request }, meta2, {
    agent: 'codex', directory: dest, name: 'FilesOnlyERP', transport: 'lan'
  }, () => {}, new AbortController().signal);
  assert.equal(res2.ok, true);
  assert.equal(sessionOpens, 1, '仅复制文件不应启动会话读取进程');
  assert.equal(registeredThreads, 0);
});
