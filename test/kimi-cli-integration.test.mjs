import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createAccountPool } from '../lib/providers/account-pool.mjs';
import { createContinuityProvider } from '../lib/providers/continuity.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';
import { createKimiKapClient } from '../lib/providers/kimi/kap-client.mjs';
import { parseKimiWire } from '../lib/providers/kimi/transcript-store.mjs';
import { testedKimiVersion } from '../lib/providers/kimi/compatibility.mjs';

// Opt in with the absolute path of the official executable. Both homes and the
// model endpoint are disposable. No personal CLI config or API keys are used.
const binary = process.env.MORAI_TEST_KIMI_EXE;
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
        error: { type: 'insufficient_quota', code: 'quota_exhausted', message: 'Your usage limit has been reached. Quota exhausted.' }
      }));
    }
    while (!res.destroyed && [...hold].some(id => body.includes(id))) await wait(25);
    if (res.destroyed) return;
    const actions = [
      ['AskUserQuestion', { questions: [{ question: 'Test?', header: 'Fixture', options: [{ label: 'A' }, { label: 'B' }] }] }],
      ['Write', { path: join(cwd, 'probe.txt'), content: 'fixture' }]
    ];
    const index = messages.filter(m => m.role === 'tool').length;
    const action = body.includes('InteractionFixture') && actions[index];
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
  const servers = [];
  for (const label of ['A', 'B']) {
    const id = 'kimi-' + label;
    const home = join(root, id);
    await mkdir(home);
    await writeFile(join(home, 'config.toml'), [
      'default_model = "fixture/mock"', 'auto_session_title = false', '[providers.fixture]', 'type = "openai"',
      'base_url = "http://127.0.0.1:' + http.address().port + '/v1"', 'api_key = "fixture-' + label + '"',
      '[models."fixture/mock"]', 'provider = "fixture"', 'model = "mock"', 'max_context_size = 128000'
    ].join('\n'));
    const kap = createKimiKapClient({ home, cliSpec: { command: binary, argsPrefix: [] }, spawnProcess(command, args) {
      const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
        TEMP: home, TMP: home, TMPDIR: home, USERPROFILE: home, HOME: home, APPDATA: home, LOCALAPPDATA: home,
        KIMI_CODE_HOME: home, KIMI_DISABLE_TELEMETRY: '1',
        HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: 'localhost,127.0.0.1' };
      const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: 'ignore' });
      children.push(child);
      return child;
    } });
    const [server] = await kap.servers({ start: true });
    assert.equal(server?.version, testedKimiVersion);
    servers.push(server);
    accounts.push({ id, label, client: 'kimi', homeDir: home, auth: { loggedIn: true } });
    native.set(id, createKimiProvider({ id, accountLabel: label, home, kapClient: kap, acpClient: { close() {} },
      uploads: { resolve: async () => [{ kind: 'document', name: 'doc.txt', id: 'doc', path: join(cwd, 'doc.txt') }] } }));
  }
  const provider = native.get('kimi-A');
  const [server] = servers;
  const create = async () => (await provider.createThread({ cwd }, { poolSettings: { model: 'fixture/mock' } })).threadId;
  const prompts = thread => server.request('/api/v1/sessions/' + thread + '/prompts');
  const idle = thread => until(async () => !(await prompts(thread)).active, '等待 Kimi 完成');
  const send = (thread, text, delivery = 'immediate', extra) =>
    provider.send(thread, { text, requestId: text, delivery, ...extra });
  await t.test('设置、附件、引导、排队及撤销', async () => {
    const thread = await create();
    assert.equal((await provider.getSettings(thread, false)).current.model, 'fixture/mock');
    await provider.setSettings(thread, { permissionMode: 'auto' });
    assert.equal(await server.readPermission(thread), 'auto');
    await provider.renameThread(thread, 'fixture');
    assert.equal((await server.request('/api/v1/sessions/' + thread)).title, 'fixture');
    assert.ok((await provider.slashCommands(thread, { query: 'compact' })).commands.some(c => c.name === 'compact'));
    await writeFile(join(cwd, 'doc.txt'), 'fixture');
    hold.add('OriginalFixture');
    await send(thread, 'OriginalFixture', 'queue', { attachments: ['doc'] });
    await until(() => requests.some(r => r.body.includes('doc.txt')), '未收到附件');
    await send(thread, 'QueuedFixture', 'queue');
    assert.equal((await prompts(thread)).queued[0].prompt_id, 'QueuedFixture');
    assert.equal((await provider.cancelQueued(thread, { itemId: 'QueuedFixture' })).text, 'QueuedFixture');
    assert.equal((await send(thread, 'SteerFixture')).delivery, 'steered');
    await until(() => requests.some(r => r.body.includes('SteerFixture')), '没有在原回复返回前引导');
    hold.clear();
    await idle(thread);
    assert.ok(!requests.some(r => r.body.includes('QueuedFixture')));
    const wire = await readFile(provider.findThread(thread).wirePath, 'utf8');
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
  await t.test('额度耗尽后转到第二个账号', async () => {
    const pool = createAccountPool({ client: 'kimi', moraiData: root, accounts: () => accounts });
    pool.save({ enabled: true, memberIds: accounts.map(a => a.id), revision: '' });
    poolProvider = createContinuityProvider({ client: 'kimi', moraiData: root, pool, lookup: key => native.get(key) });
    const { threadId } = await poolProvider.createThread({ cwd, name: 'Quota' });
    let latest;
    const stream = Object.assign(new EventEmitter(), {
      writeHead() {},
      write(data) {
        if (data.startsWith('event: state')) latest = JSON.parse(data.split('data: ')[1]);
      },
      end() { this.emit('close'); }
    });
    poolProvider.stream(threadId, stream);
    await poolProvider.send(threadId, { text: 'QuotaFixture', requestId: 'quota' });
    await until(() => latest?.pool?.id === 'kimi-B' && !latest.active && latest.turns.at(-1)?.status === 'completed', '未完成额度交接');
    assert.deepEqual(requests.filter(r => r.body.includes('QuotaFixture')).map(r => r.account), ['A', 'B']);
    assert.equal(latest.kimiCompatibility, undefined);
    stream.end();
  });
});
