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
