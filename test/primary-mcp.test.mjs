import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectMcp } from '../lib/mcp-transport.mjs';
import { createMcpSharing } from '../lib/primary-mcp.mjs';
import { createMcpManager, parseCodexMcpToml } from '../lib/mcp-manager.mjs';

test('MCP 同步按各客户端的全局配置写入，覆盖同名服务并在停止跟随后还原原配置', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'morai-mcp-sharing-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const manager = createMcpManager({ codexHome: directory, antigravityHome: join(directory, 'agy'),
    listSecondaryHomes: () => ({ codex: [join(directory, 'secondary')] }) });
  const toml = join(directory, 'config.toml');
  writeFileSync(toml, 'model = "original"\n[mcp_servers.example]\ncommand = "local"\nenabled = false\n');
  mkdirSync(join(directory, 'agy'));
  const agy = join(directory, 'agy', 'mcp_config.json');
  writeFileSync(agy, JSON.stringify({ mcpServers: { old: { command: 'unchanged' } } }));
  let follow = true;
  const sharing = createMcpSharing({ directory, paths: manager.sharingPaths, primary: {
    follows: scope => follow && scope === 'mcpSync', sourceId: () => 'test', denied: () => false,
    data: () => ({ revision: 'v1' }), request: async () => ({ revision: 'v1', servers: [
      { client: 'codex', name: 'example', entry: { command: 'remote', env: { UNIT: 'mock' } } },
      { client: 'antigravity', name: 'example', entry: { serverUrl: 'https://example.org/mcp', disabled: false } }
    ] })
  } });
  const read = path => parseCodexMcpToml(readFileSync(path, 'utf8')).get('example');
  await sharing.refresh();
  assert.equal(sharing.status(), '');
  assert.equal(read(toml).command, 'remote');
  assert.equal(read(join(directory, 'secondary', 'config.toml')).env.UNIT, 'mock');
  assert.equal(JSON.parse(readFileSync(agy)).mcpServers.example.serverUrl, 'https://example.org/mcp');
  writeFileSync(toml, readFileSync(toml, 'utf8').replace('remote', 'change').replace('original', 'updated'));
  await sharing.refresh();
  assert.equal(read(toml).command, 'remote');
  follow = false;
  await sharing.refresh();
  assert.equal(sharing.status(), '');
  assert.equal(read(toml).command, 'local');
  assert.equal(read(toml).enabled, false);
  assert.match(readFileSync(toml, 'utf8'), /model = "updated"/);
  assert.deepEqual(JSON.parse(readFileSync(agy)).mcpServers, { old: { command: 'unchanged' } });
  sharing.close();
});

test('副机按客户端选择直连 MCP，恢复各账号的本地配置并记住选择', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'morai-mcp-routes-'));
  const secondary = join(directory, 'secondary');
  const manager = createMcpManager({ codexHome: directory, kimiHome: directory,
    listSecondaryHomes: () => ({ codex: [secondary] }) });
  const toml = join(directory, 'config.toml'), second = join(secondary, 'config.toml');
  const kimi = join(directory, 'mcp.json');
  mkdirSync(secondary);
  writeFileSync(toml, '[mcp_servers.same]\ncommand = "first"\n[mcp_servers.same.env]\nKEY = "local-secret"\n');
  writeFileSync(second, '[mcp_servers.same]\ncommand = "second"\nenabled = false\n');
  const read = (path, name = 'same') => parseCodexMcpToml(readFileSync(path, 'utf8')).get(name);
  const readKimi = () => JSON.parse(readFileSync(kimi, 'utf8')).mcpServers;
  let source = 'a', follow = true, revision = 'v1';
  const servers = [
    { client: 'codex', name: 'same', enabled: true },
    { client: 'codex', name: 'only-host', enabled: false },
    { client: 'kimi', name: 'same', enabled: true },
    { client: 'antigravity', name: 'no-client', enabled: true }
  ];
  const start = () => createMcpSharing({ directory, paths: manager.sharingPaths, primary: {
    follows: scope => follow && scope === 'mcp', sourceId: () => source, denied: () => false,
    status: () => ({ fingerprint: source }), data: () => ({ revision }),
    request: async action => {
      assert.equal(action, 'mcp-list');
      return { revision, servers };
    }
  } });
  let sharing = start();
  t.after(() => {
    sharing.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const refresh = async () => {
    await sharing.refresh();
    assert.equal(sharing.status(), '');
  };
  const select = async selected => {
    sharing.setRoutes({ revision: sharing.routes().revision, selected });
    await refresh();
  };
  await refresh();
  const initial = sharing.routes();
  assert.equal(initial.automatic, true);
  assert.equal(initial.servers.length, 3);
  assert.equal(initial.servers[0].local, 'mixed');
  assert.doesNotMatch(JSON.stringify(initial), /secret|Bearer|127\.0\.0\.1|first|second|no-client/);
  assert.equal(read(toml, 'only-host').enabled, false);
  assert.match(read(toml).url, /mcp\/codex\/same$/);
  assert.match(read(second).url, /mcp\/codex\/same$/);
  await select(['kimi/same']);
  assert.equal(read(toml).command, 'first');
  assert.equal(read(toml).env.KEY, 'local-secret');
  assert.equal(read(second).command, 'second');
  assert.equal(read(second).enabled, false);
  assert.equal(read(toml, 'only-host'), undefined);
  assert.match(readKimi().same.url, /mcp\/kimi\/same$/);
  assert.throws(() => sharing.setRoutes({ revision: initial.revision, selected: [] }), /列表已变化/);
  assert.throws(() => sharing.setRoutes({ revision: sharing.routes().revision, selected: ['kimi/same', 'kimi/same'] }), { status: 409 });
  writeFileSync(toml, readFileSync(toml, 'utf8').replace('first', 'updated'));
  sharing.close();
  sharing = start();
  await refresh();
  assert.equal(read(toml).command, 'updated');
  assert.match(readKimi().same.url, /mcp\/kimi\/same$/);
  servers.push({ client: 'codex', name: 'new', enabled: true });
  revision = 'v2';
  await refresh();
  assert.equal(read(toml, 'new'), undefined);
  assert.equal(sharing.routes().servers.find(row => row.name === 'new').remote, false);
  await select([]);
  assert.deepEqual(readKimi(), {});
  await select(['codex/same', 'codex/only-host', 'codex/new', 'kimi/same']);
  assert.equal(sharing.routes().automatic, true);
  assert.match(read(toml, 'new').url, /mcp\/codex\/new$/);
  await select([]);
  assert.equal(read(toml).command, 'updated');
  source = 'another-primary';
  await refresh();
  assert.equal(sharing.routes().automatic, true);
  assert.match(readKimi().same.url, /mcp\/kimi\/same$/);
  follow = false;
  await refresh();
  assert.equal(sharing.routes(), undefined);
  assert.equal(read(toml).command, 'updated');
  assert.equal(read(second).command, 'second');
  assert.deepEqual(readKimi(), {});
});

test('自由组合支持同名双选、暂停、本机编辑、跨端和多账号同步，代理不会成为同步源', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'morai-mcp-mixed-'));
  const second = join(directory, 'second');
  mkdirSync(second);
  let sharing;
  const manager = createMcpManager({ codexHome: directory, kimiHome: directory, antigravityHome: directory,
    listSecondaryHomes: () => ({ codex: [second], kimi: [second] }), localSettings: () => sharing.localSettings() });
  const codex = join(directory, 'config.toml'), kimi = join(directory, 'mcp.json');
  const read = (path, name) => parseCodexMcpToml(readFileSync(path, 'utf8')).get(name);
  const json = path => JSON.parse(readFileSync(path, 'utf8')).mcpServers;
  writeFileSync(codex, 'model = "m"\n[mcp_servers.db]\ncommand = "local"\n[mcp_servers.db.env]\nAPI_KEY = "demo-private"\n' +
    '[mcp_servers.primary_db]\ncommand = "local-other"\n[mcp_servers.solo]\ncommand = "solo"\n');
  writeFileSync(join(second, 'config.toml'), '[mcp_servers.db]\ncommand = "second"\nenabled = false\n');
  writeFileSync(kimi, JSON.stringify({ mcpServers: { db: { command: 'k-local' } } }));
  let follow = true, revision = 'r1';
  const servers = ['codex', 'kimi'].map(client => ({ client, name: 'db', enabled: true }));
  const start = () => createMcpSharing({ directory, paths: manager.sharingPaths, primary: {
    follows: key => follow && key === 'mcp', sourceId: () => 'p', denied: () => false,
    status: () => ({ fingerprint: 'primary' }), data: () => ({ revision }),
    request: async action => { assert.equal(action, 'mcp-list'); return { revision, servers }; }
  } });
  sharing = start();
  t.after(() => { sharing.close(); rmSync(directory, { recursive: true, force: true }); });
  const refresh = async () => { await sharing.refresh(); assert.equal(sharing.status(), ''); };
  await refresh();
  const view = sharing.routes();
  assert.equal(view.mode, 'prefer');
  assert.equal(view.locals.find(row => row.name === 'solo').selected, true);
  assert.doesNotMatch(JSON.stringify(view), /demo-private|Bearer|127\.0\.0\.1|local-other/);
  const list = () => manager.list().servers;
  assert.equal(list().find(row => row.name === 'db').command, 'local');
  assert.doesNotMatch(JSON.stringify(list()), /127\.0\.0\.1|demo-private|Authorization/);
  const choose = { revision: view.revision, mode: 'mixed', selected: ['codex/db', 'kimi/db'],
    localSelected: ['codex/db', 'codex/primary_db'] };
  for (const localSelected of [['codex/not-found'], ['codex/db', 'codex/db'], null]) {
    assert.throws(() => sharing.setRoutes({ ...choose, localSelected }), { status: 409 });
  }
  sharing.setRoutes(choose);
  await refresh();
  const alias = sharing.routes().aliases['codex/db'];
  assert.equal(alias, 'primary_db_2');
  assert.equal(read(codex, 'db').command, 'local');
  assert.equal(read(join(second, 'config.toml'), 'db').enabled, false);
  assert.equal(read(codex, 'primary_db').command, 'local-other');
  assert.match(read(codex, alias).url, /mcp\/codex\/db$/);
  assert.equal(read(codex, 'solo'), undefined);
  assert.match(json(kimi).db.url, /mcp\/kimi\/db$/);
  assert.throws(() => sharing.setRoutes({ revision: sharing.routes().revision, selected: [] }), { status: 409 });
  assert.equal(list().some(row => row.name === alias), false);
  manager.saveServer({ name: 'solo', originalName: 'solo', source: 'codex', clients: { codex: {} }, command: 'edited' });
  manager.syncServers({ name: 'db', source: 'codex', targets: ['kimi'] });
  manager.syncSecondaryAccounts();
  await refresh();
  assert.equal(read(codex, 'solo'), undefined);
  assert.equal(list().find(row => row.name === 'solo').command, 'edited');
  for (const path of [kimi, join(second, 'mcp.json')]) {
    assert.match(json(path).db.url, /mcp\/kimi\/db$/);
    const text = sharing.backupText(path, readFileSync(path, 'utf8'));
    assert.doesNotMatch(text, /Bearer|127\.0\.0\.1/);
    assert.equal(JSON.parse(text).mcpServers.db.env.API_KEY, 'demo-private');
  }
  manager.syncServers({ name: 'db', source: 'kimi', targets: ['antigravity'] });
  const agy = json(manager.sharingPaths().antigravity.primary);
  assert.equal(agy.db.command, 'local');
  assert.doesNotMatch(JSON.stringify(agy), /127\.0\.0\.1|Authorization/);
  sharing.close();
  sharing = start();
  await refresh();
  assert.equal(sharing.routes().mode, 'mixed');
  assert.equal(read(codex, 'solo'), undefined);
  assert.equal(read(codex, 'db').command, 'local');
  assert.match(read(codex, alias).url, /mcp\/codex\/db$/);
  servers.push({ client: 'codex', name: 'new', enabled: true });
  revision = 'r2';
  await refresh();
  assert.equal(read(codex, 'new'), undefined);
  manager.saveServer({ name: alias, clients: { codex: {} }, command: 'my-own' });
  await refresh();
  assert.equal(read(codex, alias).command, 'my-own');
  const renamed = sharing.routes().aliases['codex/db'];
  assert.match(read(codex, renamed).url, /mcp\/codex\/db$/);
  manager.deleteServer({ name: 'db', clients: ['kimi'] });
  await refresh();
  assert.match(json(kimi).db.url, /mcp\/kimi\/db$/);
  follow = false;
  await refresh();
  assert.equal(read(codex, 'solo').command, 'edited');
  assert.equal(read(codex, 'db').env.API_KEY, 'demo-private');
  assert.equal(read(codex, alias).command, 'my-own');
  assert.equal(read(codex, renamed), undefined);
  assert.equal(json(kimi).db, undefined);
  assert.doesNotMatch(readFileSync(codex, 'utf8'), /127\.0\.0\.1|Bearer/);
});

async function fixture(t, serve) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    serve(req, res, body ? JSON.parse(body) : null);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return 'http://127.0.0.1:' + server.address().port;
}

test('主力机 MCP 转发 HTTP 会话和协议版本，支持 JSON 与事件流响应', { timeout: 8000 }, async t => {
  const seen = [];
  const url = await fixture(t, (req, res, message) => {
    seen.push([req.headers.authorization, req.headers['mcp-session-id'], req.headers['mcp-protocol-version']]);
    if (message?.method === 'initialize') return res.writeHead(200, { 'mcp-session-id': 'test-session',
      'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25' } }));
    if (!message?.id) return res.writeHead(202).end();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n');
    res.write('data: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"test"}]}}\r\n\r\n');
  });
  const connection = connectMcp({ transport: 'http', url, headers: { Authorization: 'Bearer fixture' } }, {});
  t.after(() => connection.close());
  await connection.request({ method: 'initialize', id: 1 });
  await connection.request({ method: 'notifications/initialized' });
  const response = await connection.request({ method: 'tools/list', id: 2 });
  assert.deepEqual(response.result.tools, [{ name: 'test' }]);
  assert.deepEqual(seen[2], ['Bearer fixture', 'test-session', '2025-11-25']);
});

test('传统 SSE MCP 经同源地址发送请求并按 ID 返回响应', { timeout: 8000 }, async t => {
  let stream;
  const url = await fixture(t, (req, res, message) => {
    if (req.method === 'GET') {
      stream = res.writeHead(200, { 'content-type': 'text/event-stream' });
      stream.write('event: endpoint\ndata: /submit\n\n');
      return;
    }
    assert.equal(req.url, '/submit');
    res.writeHead(202).end();
    stream.write('event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { ok: true } }) + '\n\n');
  });
  const connection = connectMcp({ transport: 'sse', url: url + '/sse' }, {});
  t.after(() => connection.close());
  const reply = await connection.request({ method: 'initialize', id: 'test' });
  assert.equal(reply.result.ok, true);
});
