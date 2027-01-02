import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { crc32, deflateSync } from 'node:zlib';
import { syncKimiSharedSessionsLink } from '../lib/accounts.mjs';
import { attachmentStore } from '../lib/attachments.mjs';
import { createAccountPool } from '../lib/providers/account-pool.mjs';
import { createContinuityProvider } from '../lib/providers/continuity.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';
import { createKimiKapClient } from '../lib/providers/kimi/kap-client.mjs';
import { parseKimiWire } from '../lib/providers/kimi/transcript-store.mjs';
import { testedKimiVersions } from '../lib/providers/kimi/compatibility.mjs';

// Opt in with the absolute path of the official executable or npm entry. Both homes and the
// model endpoint are disposable. No personal CLI config or API keys are used.
const binary = process.env.MORAI_TEST_KIMI_EXE;
// A real PNG near 840 KiB crosses the legacy 1 MiB JSON limit after base64 encoding.
function fixturePng(width = 600, height = 477) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  function chunk(type, bytes) {
    const out = Buffer.alloc(12 + bytes.length);
    out.writeUInt32BE(bytes.length);
    out.write(type, 4);
    bytes.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
    return out;
  }
  const rows = Buffer.alloc((width * 3 + 1) * height);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}

async function until(read, label) {
  for (let i = 0; i < 150; i++) {
    const result = await read();
    if (result) return result;
    await wait(100);
  }
  assert.fail(label);
}

test('Kimi 正式版与本地模拟模型联调', { skip: !binary, timeout: 90000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'morai-live-kimi-'));
  const cwd = join(root, 'workspace');
  await mkdir(cwd);
  const native = new Map();
  const children = [];
  const requests = [];
  const hold = new Set();
  let poolProvider;
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
    const account = req.headers.authorization?.split('-').at(-1);
    const messages = JSON.parse(body).messages;
    requests.push({ account, body });
    if (account === 'A' && body.includes('QuotaFixture')) {
      return res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        error: { type: 'insufficient_quota', code: 'quota_exhausted', message: "You've reached your 5-hour usage limit." }
      }));
    }
    while (!res.destroyed && [...hold].some(id => body.includes(id))) await wait(25);
    if (res.destroyed) return;
    const actions = [
      ['AskUserQuestion', { questions: [{ question: 'Test?', header: 'Fixture', options: [{ label: 'A' }, { label: 'B' }] }] }],
      ['Write', { path: join(cwd, 'probe.txt'), content: 'fixture' }]
    ];
    const index = messages.filter(m => m.role === 'tool').length;
    // The Kimi command guard inspects both branches. The executable on the
    // right does not exist and is never reached when the fixture writes succeed.
    const action = body.includes('PoolApprovalFixture') && !index
      ? ['Bash', { command: 'echo MORAI_OK > approved.txt || mkfs.morai_fixture_nonexistent' }]
      : body.includes('InteractionFixture') && actions[index];
    const reply = action ? { role: 'assistant', tool_calls: [{ id: 'fixture-' + index, index: 0, type: 'function',
      function: { name: action[0], arguments: JSON.stringify(action[1]) } }] } : { role: 'assistant', content: 'Local fixture complete' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [delta, finish_reason] of [[reply, null], [{}, action ? 'tool_calls' : 'stop']]) {
      res.write('data: ' + JSON.stringify({ id: 'local', object: 'chat.completion.chunk', created: Math.trunc(Date.now() / 1000),
        model: 'mock', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  t.after(async () => {
    hold.clear();
    await poolProvider?.close();
    for (const account of native.values()) await account.close();
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
    http.closeAllConnections();
    http.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const accounts = [];
  const uploads = attachmentStore(join(root, 'uploads'));
  const servers = [];
  for (const label of ['A', 'B']) {
    const id = 'kimi-' + label;
    const home = join(root, id);
    await mkdir(home);
    syncKimiSharedSessionsLink(home, root, 'shared');
    await writeFile(join(home, 'config.toml'), [
      'default_model = "fixture/mock"', 'auto_session_title = false', '[providers.fixture]', 'type = "openai"',
      'base_url = "http://127.0.0.1:' + http.address().port + '/v1"', 'api_key = "fixture-' + label + '"',
      '[models."fixture/mock"]', 'provider = "fixture"', 'model = "mock"', 'max_context_size = 128000',
      'capabilities = ["image_in", "tool_use"]'
    ].join('\n'));
    const cliSpec = binary.endsWith('.mjs') ? { command: process.execPath, argsPrefix: [binary] } : { command: binary, argsPrefix: [] };
    const kap = createKimiKapClient({ home, cliSpec, spawnProcess(command, args) {
      const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
        TEMP: home, TMP: home, TMPDIR: home, USERPROFILE: home, HOME: home, APPDATA: home, LOCALAPPDATA: home,
        KIMI_CODE_HOME: home, KIMI_DISABLE_TELEMETRY: '1',
        HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: 'localhost,127.0.0.1' };
      const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: 'ignore' });
      children.push(child);
      return child;
    } });
    const [server] = await kap.servers({ start: true });
    assert.ok(testedKimiVersions.includes(server?.version), '本次测试的 Kimi 服务版本为 ' + server?.version);
    servers.push(server);
    accounts.push({ id, label, client: 'kimi', homeDir: home, auth: { loggedIn: true } });
    native.set(id, createKimiProvider({ id, accountLabel: label, home, kapClient: kap, acpClient: { close() {} }, uploads,
      isDefaultAccount: false, workspaceMode: 'shared', sharedHome: root }));
  }
  const provider = native.get('kimi-A');
  const [server] = servers;
  const create = async () => (await provider.createThread({ cwd }, { poolSettings: { model: 'fixture/mock' } })).threadId;
  const prompts = thread => server.request('/api/v1/sessions/' + thread + '/prompts');
  const idle = thread => until(async () => !(await prompts(thread)).active, '等待 Kimi 完成');
  const send = (thread, text, delivery = 'immediate', extra) =>
    provider.send(thread, { text, requestId: text, delivery, ...extra });
  const pool = createAccountPool({ client: 'kimi', moraiData: root, accounts: () => accounts });
  pool.save({ enabled: true, memberIds: accounts.map(a => a.id), revision: '' });
  const openPool = () => createContinuityProvider({ client: 'kimi', moraiData: root, pool, uploads, lookup: key => native.get(key) });
  poolProvider = openPool();
  await t.test('共享会话从独立账号回到聚合，恢复原账号设置并只续发一次', async () => {
    const { threadId } = await poolProvider.createThread({ cwd, name: 'Shared' });
    await poolProvider.setSettings(threadId, { model: 'fixture/mock', permissionMode: 'auto' });
    await poolProvider.send(threadId, { text: 'PoolFirst', requestId: 'PoolFirst' });
    const thread = poolProvider.findThread(threadId).nativeId;
    await idle(thread);
    await poolProvider.close();
    // KAP flushes the journal and releases its lock shortly after becoming idle.
    const released = account => until(() => !existsSync(join(account.home, 'locks', 'sessions', thread + '.lock')), '等待 Kimi 释放会话');
    await released(provider);
    const other = native.get('kimi-B');
    await other.setSettings(thread, { permissionMode: 'default' });
    await other.send(thread, { text: 'SharedSecond', requestId: 'SharedSecond' });
    await until(async () => !(await servers[1].request('/api/v1/sessions/' + thread + '/prompts')).active, '等待独立账号完成');
    await released(other);
    poolProvider = openPool();
    await poolProvider.send(threadId, { text: 'PoolThird', requestId: 'PoolThird' });
    await idle(thread);
    assert.equal(poolProvider.findThread(threadId).nativeId, thread);
    assert.equal(await server.readPermission(thread), 'auto');
    assert.deepEqual(requests.filter(r => r.body.includes('PoolFirst')).map(r => r.account), ['A', 'B', 'A']);
    const { items } = await provider.readHistoryPage(thread);
    assert.deepEqual(items.filter(i => i.kind === 'userMessage').map(i => i.requestId), ['PoolFirst', 'SharedSecond', 'PoolThird']);
  });
  await t.test('账号池发送大图和文字，模型只收到一次，历史可回看图片', async () => {
    const { threadId } = await poolProvider.createThread({ cwd, name: 'Picture' });
    const png = await uploads.upload(threadId, '截图.png', () => fixturePng());
    await poolProvider.send(threadId, { text: 'ImageFixture', requestId: 'ImageFixture', attachments: [png] });
    await until(() => requests.some(r => r.body.includes('ImageFixture')), '未收到图文消息');
    const thread = poolProvider.findThread(threadId).nativeId;
    await idle(thread);
    const matches = requests.filter(r => r.body.includes('ImageFixture'));
    assert.equal(matches.length, 1);
    const user = JSON.parse(matches[0].body).messages.find(m => m.role === 'user' &&
      Array.isArray(m.content) && m.content.some(part => part.text === 'ImageFixture'));
    assert.ok(user.content.some(part => part.type === 'image_url' && part.image_url?.url?.startsWith('data:image/')));
    const history = await provider.readHistoryPage(thread);
    const image = history.items.find(item => item.requestId === 'ImageFixture').attachments[0];
    assert.equal(image.name, '截图.png');
    assert.equal((await uploads.find(thread, image.url.split('/').at(-1))).size, fixturePng().length);
  });
  await t.test('设置、附件、引导、排队及撤销', async () => {
    const thread = await create();
    assert.equal((await provider.getSettings(thread, false)).current.model, 'fixture/mock');
    await provider.setSettings(thread, { permissionMode: 'auto' });
    assert.equal(await server.readPermission(thread), 'auto');
    await provider.renameThread(thread, 'fixture');
    assert.equal((await server.request('/api/v1/sessions/' + thread)).title, 'fixture');
    assert.ok((await provider.slashCommands(thread, { query: 'compact' })).commands.some(c => c.name === 'compact'));
    const doc = await uploads.upload(thread, 'doc.txt', () => Buffer.from('fixture'));
    hold.add('OriginalFixture');
    await send(thread, 'OriginalFixture', 'queue', { attachments: [doc] });
    await until(() => requests.some(r => r.body.includes('doc.txt')), '未收到附件');
    await send(thread, 'QueuedFixture', 'queue');
    assert.equal((await prompts(thread)).queued[0].prompt_id, 'QueuedFixture');
    assert.equal((await provider.cancelQueued(thread, { itemId: 'QueuedFixture' })).text, 'QueuedFixture');
    assert.equal((await send(thread, 'SteerFixture')).delivery, 'steered');
    await until(() => requests.some(r => r.body.includes('SteerFixture')), '没有在原回复返回前引导');
    hold.clear();
    await idle(thread);
    assert.ok(!requests.some(r => r.body.includes('QueuedFixture')));
    // The live prompt can disappear just before the final wire write.
    const wire = await until(async () => {
      const data = await readFile(provider.findThread(thread).wirePath, 'utf8');
      return data.includes('Local fixture complete') && data;
    }, '引导后的回复未写入历史');
    assert.match(wire, /"type":"prompt.steered"/);
    const { turns } = parseKimiWire(wire.trim().split(/\r?\n/).map(line => JSON.parse(line)));
    const items = turns.flatMap(turn => turn.items);
    assert.deepEqual(items.filter(item => item.kind === 'userMessage').map(item => item.requestId),
      ['OriginalFixture', 'SteerFixture']);
    const reply = items.findLast(item => item.kind === 'agentMessage');
    const steer = items.find(item => item.requestId === 'SteerFixture');
    assert.equal(steer.turnId, reply.turnId);
    assert.ok(items.indexOf(steer) < items.indexOf(reply));
  });
  await t.test('两条同文排队消息分别对应自己的回复', async () => {
    const thread = await create();
    hold.add('QueueFixture');
    await send(thread, 'QueueFixture');
    await until(() => requests.some(r => r.body.includes('QueueFixture')), '原任务未启动');
    for (const requestId of ['first-copy', 'second-copy']) {
      await send(thread, '继续', 'queue', { requestId });
    }
    assert.deepEqual((await prompts(thread)).queued.map(p => p.prompt_id), ['first-copy', 'second-copy']);
    hold.clear();
    await until(async () => {
      const { active, queued } = await prompts(thread);
      return !active && !queued.length;
    }, '等待排队消息完成');
    const { turns, items } = await provider.readHistoryPage(thread);
    assert.deepEqual(turns.map(turn => items.filter(i => i.turnId === turn.id).map(i => i.requestId || i.kind)), [
      ['QueueFixture', 'agentMessage'], ['first-copy', 'agentMessage'], ['second-copy', 'agentMessage']
    ]);
  });
  await t.test('排队后引导和手动中止', async () => {
    const thread = await create();
    hold.add('PromoteFixture');
    await send(thread, 'PromoteFixture');
    await until(() => requests.some(r => r.body.includes('PromoteFixture')), '原任务未启动');
    await send(thread, 'PendingFixture', 'queue');
    assert.equal((await provider.promote(thread, { itemId: 'PendingFixture' })).delivery, 'steered');
    await until(() => requests.some(r => r.body.includes('PendingFixture')), '排队消息未进入引导');
    await provider.interrupt(thread);
    await idle(thread);
    hold.clear();
    assert.equal((await prompts(thread)).queued.length, 0);
  });
  await t.test('提问和审批', async () => {
    const thread = await create();
    await send(thread, 'InteractionFixture');
    const next = kind => until(async () => (await server.request('/api/v1/sessions/' + thread + '/interactions')).items
      .find(i => i.kind === kind), kind);
    const question = await next('question');
    const q = question.request.questions[0];
    await provider.answer(thread, { key: question.interaction_id, answers: { [q.id]: q.options[0].label } });
    const approval = await next('approval');
    await provider.approve(thread, { id: approval.interaction_id, decision: 'decline' });
    await idle(thread);
    await assert.rejects(readFile(join(cwd, 'probe.txt')), { code: 'ENOENT' });
  });
  await t.test('Kimi 聚合在运行快照缺少来源标记时仍按本次发送和实时 YOLO 逐次审批命令', async t => {
    const { threadId } = await poolProvider.createThread({ cwd, name: 'PoolApproval' });
    await poolProvider.setSettings(threadId, { permissionMode: 'yolo', confirmFullAccess: true });
    const request = server.request;
    const decisions = [];
    t.after(() => { server.request = request; });
    server.request = async (path, body, options) => {
      if (path.includes('/interactions/') && body?.kind === 'approval') decisions.push(body);
      const result = await request.call(server, path, body, options);
      if (path.endsWith('/prompts') && result?.active?.prompt_id === 'PoolApprovalFixture') {
        delete result.active.metadata;
      }
      return result;
    };
    await poolProvider.send(threadId, { text: 'PoolApprovalFixture', requestId: 'PoolApprovalFixture' });
    const thread = poolProvider.findThread(threadId).nativeId;
    await idle(thread);
    assert.deepEqual(decisions, [{ kind: 'approval', decision: 'approved' }]);
    assert.equal((await readFile(join(cwd, 'approved.txt'), 'utf8')).trim(), 'MORAI_OK');
  });
  await t.test('5 小时额度耗尽后，第二个账号收到原图并在同一聚合会话续跑一次', async () => {
    // The current user message can lie beyond Kimi's 32k history preview
    // when the conversation already includes a previous account's history.
    const [threadId] = poolProvider.importConversations([{ cwd, title: 'Quota', history: {
      turns: [{ id: 'earlier', status: 'completed' }],
      items: [
        { id: 'u', turnId: 'earlier', kind: 'userMessage', text: 'EarlierTask' },
        { id: 'a', turnId: 'earlier', kind: 'agentMessage', text: '已完成。'.repeat(10_000) }
      ]
    } }]);
    let latest;
    const stream = Object.assign(new EventEmitter(), {
      writeHead() {},
      write(data) {
        if (data.startsWith('event: state')) latest = JSON.parse(data.split('data: ')[1]);
      },
      end() { this.emit('close'); }
    });
    poolProvider.stream(threadId, stream);
    const png = await uploads.upload(threadId, '原图.png', () => fixturePng());
    await poolProvider.send(threadId, { text: 'QuotaFixture', requestId: 'quota', attachments: [png] });
    await until(() => latest?.error || latest?.pool?.id === 'kimi-B' && !latest.active && latest.turns.at(-1)?.status === 'completed', '未完成额度交接');
    assert.equal(latest.error, undefined);
    const sent = requests.filter(r => r.body.includes('QuotaFixture'));
    assert.deepEqual(sent.map(r => r.account), ['A', 'B']);
    const images = sent.map(r => JSON.parse(r.body).messages.filter(m => m.role === 'user')
      .flatMap(m => m.content).filter(part => part.type === 'image_url').map(part => part.image_url.url));
    assert.deepEqual(images.map(list => list.length), [1, 1]);
    assert.ok(images[1][0] === images[0][0], '交接前后的图片应一致');
    assert.ok(sent[1].body.includes('继续完成最后一个尚未完成的用户任务'));
    assert.equal(latest.threadId, threadId);
    assert.deepEqual(latest.items.filter(item => item.kind === 'userMessage').map(item => item.text), ['EarlierTask', 'QuotaFixture']);
    assert.deepEqual(latest.turns.map(t => t.status), ['completed', 'continued', 'completed']);
    assert.equal(latest.kimiCompatibility, undefined);
    stream.end();
  });
});
