import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceCopy } from '../lib/workspace-copy.mjs';
import { transferParts } from '../public/workspace-copy.js';
import { createContinuityProvider } from '../lib/providers/continuity.mjs';
import { historyPrompt } from '../lib/portable-history.mjs';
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
  await kimiInbox.send(res.ids[0], { text: '继续修改中间件' });
  assert.equal(sentToKimi.length, 1);
  assert.match(sentToKimi[0].text, /帮我重构认证模块/);
  assert.match(sentToKimi[0].text, /继续修改中间件/);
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
