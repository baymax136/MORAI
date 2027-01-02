import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { WebSocketServer } from 'ws';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createKimiKapClient, kapSessionPath } from '../lib/providers/kimi/kap-client.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';
import { installedKimiVersion, kimiCompatibility, testedKimiVersion } from '../lib/providers/kimi/compatibility.mjs';

test('后台进程树退出后按原账号接回同一个运行中的 KAP，不重发消息', { timeout: 20000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-kap-restart-'));
  const service = join(home, 'service.mjs');
  const cli = join(home, 'cli.mjs');
  const module = new URL('../lib/providers/kimi/kap-client.mjs', import.meta.url).href;
  await writeFile(cli, `
    import { createServer } from 'node:http';
    import { mkdirSync, writeFileSync } from 'node:fs';
    let received = 0;
    const server = createServer((req, res) => {
      const path = req.url;
      if (req.method === 'POST' && path.endsWith('/prompts')) received++;
      const data = path.endsWith('/meta') ? { kimi_agent_protocol_version: '1', home_dir: process.cwd() } :
        path.endsWith('/prompts') ? { active: received ? { prompt_id: 'first', status: 'running' } : null, queued: [], received } :
        { id: 'one', activity: 'turn' };
      res.end(JSON.stringify({code: 0, data}));
      if (path === '/stop') setImmediate(() => process.exit(0));
    });
    server.listen(0, '127.0.0.1', () => {
      mkdirSync('server/instances', { recursive: true });
      writeFileSync('server.token', 'fixture');
      writeFileSync('server/instances/test.json', JSON.stringify({pid: process.pid, port: server.address().port, host: '127.0.0.1'}));
    });
    setTimeout(() => process.exit(1), 16000).unref();
  `);
  await writeFile(service, `
    import { createKimiKapClient } from ${JSON.stringify(module)};
    const kap = createKimiKapClient({home: process.cwd(), cliSpec: { command: process.execPath, argsPrefix: ['cli.mjs'] }});
    const [server] = await kap.servers({ start: true });
    await server.request('/api/v1/sessions/one/prompts', { prompt_id: 'first' });
    process.send(server.pid);
    setInterval(() => {}, 1000);
  `);
  const child = fork(service, { cwd: home, detached: process.platform !== 'win32', windowsHide: true, execArgv: [] });
  const exit = once(child, 'exit');
  const next = createKimiKapClient({ home, cliSpec: null });
  const provider = createKimiProvider({ home, kapClient: next, acpClient: { close() {} } });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    for (const server of await next.servers()) await server.request('/stop', {}).catch(() => {});
    for (let i = 0; i < 50 && (await next.servers()).length; i++) await new Promise(resolve => setTimeout(resolve, 50));
    await provider.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  });
  const pid = await Promise.race([once(child, 'message').then(([pid]) => pid), exit.then(() => null)]);
  assert.ok(pid);
  if (process.platform === 'win32') {
    execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  } else process.kill(-child.pid, 'SIGTERM');
  await exit;
  const live = await next.findSession('one', { start: false });
  assert.equal(live?.server.pid, pid);
  assert.equal(live.prompts.active.prompt_id, 'first');
  assert.equal(live.prompts.received, 1);
  const dir = join(home, 'sessions', 'test', 'one');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'wire.jsonl'), '{"type":"turn.prompt","turnId":1,"promptId":"first","input":"接回原任务"}\n');
  const response = new EventEmitter();
  const connected = Promise.withResolvers();
  response.writeHead = () => {};
  response.write = packet => {
    const state = JSON.parse(packet.split('data: ')[1]);
    if (state.connection === 'live') connected.resolve(state);
  };
  try {
    provider.stream('one', response);
    const state = await connected.promise;
    assert.equal(state.active, true);
    assert.equal(state.queueAction, 'steer');
    assert.equal((await next.findSession('one')).prompts.received, 1);
  } finally {
    response.emit('close');
  }
});

async function register(home, port, product) {
  const instances = join(home, 'server', 'instances');
  await mkdir(instances, { recursive: true });
  await writeFile(join(instances, `${port}.json`), JSON.stringify({
    host: '127.0.0.1', port, pid: process.pid, product
  }));
}

test('Kimi 版本提示只使用有效的版本号，版本不同不会关闭可用接口', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-kimi-version-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, 'dist', 'main.mjs');
  await mkdir(join(home, 'dist'));
  await writeFile(file, '');
  await writeFile(join(home, 'package.json'), JSON.stringify({ name: '@moonshot-ai/kimi-code', version: '2.1.1' }));
  assert.equal(installedKimiVersion({ command: process.execPath, argsPrefix: [file] }), '2.1.1');
  assert.equal(kimiCompatibility(testedKimiVersion), undefined);
  assert.equal(kimiCompatibility('invalid/token'), undefined);
  assert.match(kimiCompatibility('2.1.1').detail, /升级至/);
  assert.match(kimiCompatibility('2.9.10').detail, /升级至/);
  assert.equal(kimiCompatibility('3.0.0'), undefined);
  assert.equal(kimiCompatibility('2.10.2'), undefined);
  assert.equal(kimiCompatibility('2.10.1', undefined, { source: 'desktop', installed: '2.11.1' }), undefined);
  const stale = kimiCompatibility('2.8.1', undefined, { source: 'cli', installed: '2.11.1' });
  assert.match(stale.summary, /当前服务 2\.8\.1，已安装 CLI 2\.11\.1/);
  assert.doesNotMatch(stale.detail, /升级至/);
  assert.match(kimiCompatibility('3.0.0', 'steer').summary, /不支持引导/);
  assert.match(kimiCompatibility(testedKimiVersion, 'steer').summary, /不支持引导/);
});

test('小米旧版 KAP 缺少账号和协议字段时给出升级提示，不误连其他账号，升级后清除提示', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-kimi-old-'));
  await register(home, 27201, 'kimi-code-cli');
  await writeFile(join(home, 'server.token'), 'fixture');
  let meta = { server_version: '2.1.1', backend: 'v2' };
  const client = createKimiKapClient({ home, cliSpec: null, fetchImpl: async url => {
    assert.ok(url.endsWith('/meta'));
    return Response.json({ code: 0, data: meta });
  } });
  const provider = createKimiProvider({ home, kapClient: client, acpClient: { close() {} } });
  t.after(async () => { await provider.close(); await rm(home, { recursive: true, force: true }); });
  assert.deepEqual(await client.servers(), []);
  assert.deepEqual(client.compatibility(), { version: '2.1.1', issue: 'protocol' });
  assert.match(provider.phoneCapabilities().operations[0][1], /2\.1\.1.*升级至/);
  meta = { server_version: testedKimiVersion, kimi_agent_protocol_version: '1.0.0', home_dir: join(home, 'other') };
  assert.deepEqual(await client.servers(), []);
  assert.equal(client.compatibility().issue, undefined);
  meta.home_dir = home;
  assert.equal((await client.servers()).length, 1);
  assert.equal(client.compatibility().issue, undefined);
  assert.match(provider.phoneCapabilities().operations[0][1], /已验证/);
});

test('Kimi 能区分暂时离线和缺少版本、提问接口', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-kimi-meta-'));
  await register(home, 27203, 'kimi-code-cli');
  await writeFile(join(home, 'server.token'), 'fixture');
  let status = 503;
  const client = createKimiKapClient({ home, cliSpec: null, fetchImpl: async url => {
    if (!url.endsWith('/meta')) return new Response(null, { status: 405 });
    if (status !== 200) return new Response(null, { status });
    return Response.json({ code: 0, data: {
      server_version: testedKimiVersion, kimi_agent_protocol_version: '1.0.0', home_dir: home
    } });
  } });
  t.after(async () => { await client.close(); await rm(home, { recursive: true, force: true }); });
  assert.deepEqual(await client.servers(), []);
  assert.equal(client.compatibility().issue, undefined);
  status = 404;
  assert.deepEqual(await client.servers(), []);
  assert.equal(client.compatibility().issue, 'protocol');
  status = 200;
  const [server] = await client.servers();
  assert.equal(client.compatibility().issue, undefined);
  await assert.rejects(server.request(kapSessionPath('one') + '/interactions'), /缺少审批与提问接口/);
  assert.equal(client.compatibility().issue, 'interactions');
});

test('KAP 仅在空闲会话设置过期时刷新一次，不抢锁或重发消息', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-kap-stale-'));
  await register(home, 27204, 'kimi-code-cli');
  await writeFile(join(home, 'server.token'), 'fixture');
  const path = kapSessionPath('one');
  const session = { id: 'one', activity: 'idle', pending_interaction: 'none' };
  const prompts = { active: null, queued: [] };
  const writes = [];
  const replies = [];
  const client = createKimiKapClient({ home, cliSpec: null, fetchImpl: async (url, opts) => {
    const route = new URL(url).pathname;
    const ok = data => Response.json({ code: 0, data });
    if (route.endsWith('/meta')) return ok({ server_version: testedKimiVersion, kimi_agent_protocol_version: '1', home_dir: home });
    if (opts.method === 'GET') return ok(route === path ? session : prompts);
    writes.push([route.slice(path.length), JSON.parse(opts.body)]);
    const code = replies.shift()?.();
    return code ? Response.json({ code }, { status: 409 }) : ok(route.endsWith(':reload') ? session : { agent: {} });
  } });
  const provider = createKimiProvider({ home, kapClient: client, acpClient: { close() {} } });
  t.after(async () => { await provider.close(); await rm(home, { recursive: true, force: true }); });
  const change = () => provider.setSettings('one', { model: 'chosen', effort: 'high' });
  const profile = ['/profile', { agent_config: { model: 'chosen', thinking: 'high' } }];
  const reload = [':reload', {}];
  const stale = () => 40932;
  replies.push(stale);
  await change();
  assert.deepEqual(writes.splice(0), [profile, reload, profile]);

  replies.push(() => 40931);
  await assert.rejects(change(), { lockedByOtherInstance: true, message: /另一个实例占用/ });
  assert.deepEqual(writes.splice(0), [profile]);
  replies.push(stale, () => 0, stale);
  await assert.rejects(change(), { lockedByOtherInstance: false, staleSession: true, message: /记录已更新/ });
  assert.deepEqual(writes.splice(0), [profile, reload, profile]);

  replies.push(() => { prompts.queued.push({ status: 'blocked' }); return 40932; });
  await assert.rejects(change(), { code: 40932 });
  assert.deepEqual(writes.splice(0), [profile]);
  prompts.queued.length = 0;
  replies.push(stale, () => { session.pending_interaction = 'approval'; });
  await assert.rejects(change(), { code: 40932 });
  assert.deepEqual(writes.splice(0), [profile, reload]);
  session.pending_interaction = 'none';
  session.activity = 'turn';
  replies.push(stale);
  await assert.rejects(change(), { code: 40932 });
  assert.deepEqual(writes.splice(0), [profile]);
  session.activity = 'idle';

  replies.push(() => { throw Error('response lost'); });
  await assert.rejects(change(), { uncertain: true });
  assert.deepEqual(writes.splice(0), [profile]);
  replies.push(stale);
  await assert.rejects(provider.send('one', { text: '继续', requestId: 'once' }), { code: 40932 });
  assert.deepEqual(writes.map(([route]) => route), ['/prompts/once']);
  assert.equal(provider.restartBlocker(), '');
});

test('Kimi 新版按实际回执区分引导和排队，明确不支持 PUT 才回退，丢失响应不重发', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-kimi-put-'));
  await register(home, 27202, 'kimi-code-cli');
  await writeFile(join(home, 'server.token'), 'fixture');
  const sent = [];
  let result = 'steer';
  const client = createKimiKapClient({ home, cliSpec: null, fetchImpl: async (url, opts) => {
    const path = new URL(url).pathname;
    const ok = data => Response.json({ code: 0, data });
    if (path.endsWith('/meta')) return ok({ server_version: '2.10.2', kimi_agent_protocol_version: '1.0.0', home_dir: home });
    if (opts.method === 'GET') return ok(path.endsWith('/prompts')
      ? { active: { status: 'running', prompt_id: 'first' }, queued: [] } : { id: 'one', activity: 'turn' });
    sent.push([path, opts.method, JSON.parse(opts.body)]);
    if (result === 'lost') throw Error('response lost');
    if (result === 'gone') return Response.json({ code: 40401 }, { status: 404 });
    if (result === 'missing' && opts.method === 'PUT') return new Response(null, { status: 405 });
    if (result === 'unsupported') return new Response(null, { status: 404 });
    return ok(opts.method === 'PUT' ? { accepted_as: result } : { status: 'running' });
  } });
  const provider = createKimiProvider({ home, kapClient: client, acpClient: { close() {} } });
  t.after(async () => { await provider.close(); await rm(home, { recursive: true, force: true }); });
  const send = requestId => provider.send('one', { text: '继续', requestId, delivery: 'immediate' });
  assert.deepEqual(await send('second'), { delivery: 'steered' });
  assert.equal(sent[0][0], '/api/v1/sessions/one/prompts/second');
  assert.equal(sent[0][2].delivery, 'steer');
  assert.equal(sent[0][2].prompt_id, undefined);
  for (const kind of ['queue', 'turn']) {
    result = kind;
    assert.deepEqual(await send(kind), { delivery: 'next' });
  }
  result = 'lost';
  await assert.rejects(send('lost'), { uncertain: true });
  result = 'gone';
  await assert.rejects(send('gone'), { status: 404 });
  assert.equal(client.compatibility().issue, undefined);
  result = 'missing';
  assert.deepEqual(await send('retry'), { delivery: 'steered' });
  assert.deepEqual(sent.map(r => r[1]), ['PUT', 'PUT', 'PUT', 'PUT', 'PUT', 'PUT', 'POST']);
  assert.equal(sent.at(-1)[2].prompt_id, 'retry');
  result = 'unsupported';
  await assert.rejects(send('unsupported'), /缺少引导接口/);
  assert.equal(client.compatibility().issue, 'steer');
});

test('旧 KAP 单独上传多张大图，保留顺序、草稿及请求编号，上传失败或取消均不提交提示', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-kap-images-'));
  await register(home, 27203, 'kimi-code-cli');
  await writeFile(join(home, 'server.token'), 'fixture');
  const bytes = Buffer.alloc(859562, 17);
  await writeFile(join(home, 'sample.png'), bytes);
  const submitted = [], uploaded = [];
  let failure;
  const client = createKimiKapClient({ home, cliSpec: null, fetchImpl: async (url, opts) => {
    const path = new URL(url).pathname;
    const ok = data => Response.json({ code: 0, data });
    if (path.endsWith('/meta')) return ok({ server_version: '2.8.1', kimi_agent_protocol_version: '1',
      home_dir: home, capabilities: { file_upload: true } });
    if (opts.method === 'GET') return ok(path.endsWith('/prompts') ? { queued: [] } : { id: 'one', activity: 'idle' });
    if (path === '/api/v1/files') {
      const file = opts.body.get('file');
      uploaded.push([file.name, file.size, file.type, opts.headers['Content-Type']]);
      if (failure === 'lost') throw new Error('upload interrupted');
      if (failure === 'invalid') return ok({});
      if (failure instanceof AbortController) failure.abort();
      return ok({ id: 'file' + uploaded.length });
    }
    submitted.push({ path, method: opts.method, body: JSON.parse(opts.body) });
    if (failure === 'oversize') return Response.json({ code: 50001, msg: 'Request body is too large' });
    if (failure === 'unknown') return Response.json({ code: 50001, msg: 'internal error' });
    return ok({ status: 'running' });
  } });
  const provider = createKimiProvider({ home, kapClient: client, acpClient: { close() {} },
    uploads: { resolve: (_, ids) => ids.map(id => ({
      path: join(home, 'sample.png'), id, name: id + '.png', mime: 'image/png', kind: 'image'
    })) } });
  t.after(async () => { await provider.close(); await rm(home, { recursive: true, force: true }); });
  const send = (requestId, attachments, signal) => provider.send('one', { requestId, text: '', attachments }, signal);
  await send('both', ['甲', '乙']);
  assert.deepEqual(uploaded, [['甲.png', bytes.length, 'image/png', undefined], ['乙.png', bytes.length, 'image/png', undefined]]);
  const [{ body, path, method }] = submitted;
  assert.equal(path, '/api/v1/sessions/one/prompts');
  assert.equal(method, 'POST');
  assert.equal(body.prompt_id, 'both');
  assert.deepEqual(body.content, ['file1', 'file2'].map(file_id => ({ type: 'image', source: { kind: 'file', file_id } })));
  assert.deepEqual(body.metadata.morai.draft.attachments, ['甲', '乙']);
  for (failure of ['lost', 'invalid']) {
    await assert.rejects(send(failure, ['甲']), { beforeSend: true, message: /尚未发送/ });
  }
  failure = new AbortController();
  await assert.rejects(send('cancelled', ['乙'], failure.signal), { name: 'AbortError' });
  assert.equal(submitted.length, 1);
  failure = 'oversize';
  await assert.rejects(send('large', ['甲']), { beforeSend: true, status: 413 });
  failure = 'unknown';
  await assert.rejects(send('server-error', ['乙']), { uncertain: true, beforeSend: false });
  assert.equal(submitted.length, 3);
});

test('KAP 没有文件接口时仍可内嵌小图，超大消息在发出前明确失败', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-kap-legacy-images-'));
  const path = join(home, 'fixture.png');
  const sent = [];
  const server = { version: '2.8.1', request: async (_, data) => { sent.push(data); } };
  const provider = createKimiProvider({ home, acpClient: { close() {} },
    kapClient: { available: () => true, findSession: async () => ({ server, prompts: { queued: [] } }), close() {} },
    uploads: { resolve: () => [{ path, id: 'one', name: 'fixture.png', mime: 'image/png', kind: 'image' }] } });
  t.after(async () => { await provider.close(); await rm(home, { recursive: true, force: true }); });
  await writeFile(path, Buffer.alloc(859562));
  await assert.rejects(provider.send('one', { attachments: ['one'] }), { beforeSend: true, status: 413 });
  assert.equal(sent.length, 0);
  await writeFile(path, 'small');
  await provider.send('one', { text: '图', attachments: ['one'] });
  assert.deepEqual(sent[0].content[1].source, { kind: 'base64', media_type: 'image/png', data: 'c21hbGw=' });
});

test('KAP subscription filters foreign retries and retains only safe attempt metadata', { timeout: 5000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-kap-retry-'));
  const ws = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(async () => {
    for (const socket of ws.clients) socket.terminate();
    ws.close();
    await rm(home, { recursive: true, force: true });
  });
  await once(ws, 'listening');
  await register(home, ws.address().port, 'kimi-code-cli');
  await writeFile(join(home, 'server.token'), 'fixture-token');
  const kap = createKimiKapClient({ home, cliSpec: null, fetchImpl: async () =>
    Response.json({ code: 0, data: { kimi_agent_protocol_version: '1', home_dir: home } }) });
  t.after(() => kap.close());
  const [server] = await kap.servers();
  const connected = once(ws, 'connection');
  const seen = Promise.withResolvers();
  const stop = server.watchRetries('target', seen.resolve);
  t.after(stop);
  const [socket, req] = await connected;
  assert.equal(req.url, '/api/v1/ws');
  assert.equal(req.headers.authorization, 'Bearer fixture-token');
  const [request] = await once(socket, 'message');
  assert.equal(JSON.parse(request).session_id, 'target');
  const send = fields => socket.send(JSON.stringify({ session_id: 'target', agent_id: 'main', ...fields }));
  send({ type: 'turns', turns: [{ turn_id: 'abc', turn_number: 0, steps: [] }] });
  send({ type: 'turn.updated', turn_id: 'abc', step: { index: 2, finish_reason: 'error' } });
  const update = { type: 'turn.updated', turn_id: 'abc', retry: {
    attempt: 2, next_attempt: 3, max_attempts: 10, error: { name: 'timeout', message: 'Request timed out. private' }
  } };
  const other = { ...update, retry: { ...update.retry, attempt: 1 } };
  send({ ...other, session_id: 'unrelated' });
  send({ ...other, agent_id: 'another' });
  send({ ...other, turn_id: 'old' });
  send(update);
  assert.deepEqual(await seen.promise, { turnId: 'turn-0', step: 2, failedAttempt: 2, maxAttempts: 10, timeout: true });

  async function readMode(frame) {
    const connection = once(ws, 'connection');
    const read = server.readPermission('target');
    const [socket, req] = await connection;
    assert.equal(req.headers.authorization, 'Bearer fixture-token');
    const [subscribe] = await once(socket, 'message');
    assert.equal(JSON.parse(subscribe).session_id, 'target');
    const agent = { type: 'agent', agent_id: 'main', session_id: 'target', plan_mode: false, permission_mode: 'yolo' };
    socket.send(JSON.stringify({ ...agent, session_id: 'other' }));
    socket.send(JSON.stringify({ ...agent, agent_id: 'subagent' }));
    socket.send(JSON.stringify({ ...agent, ...frame }));
    return read;
  }
  assert.equal(await readMode({ plan_mode: true }), 'plan');
  assert.equal(await readMode({ permission_mode: 'manual' }), 'manual');
  assert.equal(await readMode({ plan_mode: undefined }), undefined);
  assert.equal(await readMode({}), 'yolo');
});

test('uses each Kimi home token and selects the KAP instance running the shared session', async t => {
  const root = await mkdtemp(join(tmpdir(), 'morai-kap-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = join(root, 'first');
  const second = join(root, 'second');
  const desktop = '27100', web = '27101', otherAccount = '27102';
  await register(first, Number(desktop), 'kimi-code-desktop');
  await register(first, Number(web), 'kimi-code-cli');
  await register(second, Number(otherAccount), 'kimi-code-cli');
  await writeFile(join(first, 'server.token'), 'fixture-first');
  await writeFile(join(second, 'server.token'), 'fixture-second');

  const threadPath = kapSessionPath('shared');
  const fetchImpl = async (url, options) => {
    const { port, pathname } = new URL(url);
    const foreign = port === otherAccount;
    assert.equal(options.headers.Authorization, `Bearer fixture-${foreign ? 'second' : 'first'}`);
    if (pathname === '/api/v1/meta') return Response.json({ code: 0, data: {
      kimi_agent_protocol_version: '1.0.0', home_dir: foreign ? second : first
    } });
    if (pathname === threadPath) return Response.json({ code: 0, data: { id: 'shared', activity: 'turn' } });
    if (pathname === `${threadPath}/prompts`) return Response.json({ code: 0, data: {
      active: port === web ? { prompt_id: 'active-first', status: 'running' } : null,
      queued: []
    } });
    if (pathname === `${threadPath}/steer`) {
      assert.equal(port, web);
      return Response.json({ code: 0, data: { prompt_id: JSON.parse(options.body).prompt_id } });
    }
    assert.fail(`Unexpected KAP request: ${pathname}`);
  };
  const firstClient = createKimiKapClient({ home: first, cliSpec: null, fetchImpl });
  const secondClient = createKimiKapClient({ home: second, cliSpec: null, fetchImpl });
  t.after(() => Promise.all([firstClient.close(), secondClient.close()]));
  const owner = await firstClient.findSession('shared');
  assert.equal(owner.prompts.active.prompt_id, 'active-first');
  assert.deepEqual(await owner.server.request(`${threadPath}/steer`, { prompt_id: 'steered' }), { prompt_id: 'steered' });
  assert.equal((await secondClient.findSession('shared')).prompts.active, null);
});
