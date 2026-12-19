import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceCopy } from '../lib/workspace-copy.mjs';
import { transferParts } from '../public/workspace-copy.js';
import { createContinuityProvider } from '../lib/providers/continuity.mjs';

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
  const receiver = createWorkspaceCopy({ machineId: '2', targets: () => [{ id: 'kimi' }],
    privateDirs: [moraiData], register: (client, account, entries) => ({ ids: inbox.importConversations(entries, account) }) });
  t.after(async () => {
    await src.close();
    await receiver.close();
    await inbox.close();
    await rm(base, { recursive: true, force: true, maxRetries: 4 });
  });
  const options = { agent: 'kimi', directory: dest, name: 'Project' };
  const transfer = (meta, body = options) => transferParts(src.request, { call: receiver.request }, meta, body, () => {}, new AbortController().signal);
  return { root, dest, provider, src: src.request, recv: receiver.request, makeInbox, options, transfer };
}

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
