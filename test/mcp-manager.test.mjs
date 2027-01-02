import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMcpManager, listConfiguredMcpForClient, parseCodexMcpToml, upsertCodexMcpToml } from '../lib/mcp-manager.mjs';
import { parseKimiWire } from '../lib/providers/kimi/transcript-store.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';

test('parseCodexMcpToml and upsertCodexMcpToml preserve unrelated config sections and handle multiline arrays and inline tables', () => {
  const sample = [
    'model = "gpt-5.4"',
    '',
    '[mcp_servers.baota]',
    'url = "https://example.com/mcp"',
    'tool_timeout_sec = 120',
    'http_headers = { Authorization = "Bearer secret-token-123456" }',
    '',
    '[mcp_servers.win]',
    "command = 'C:\\Tools\\win-mcp.exe'",
    'args = [',
    '  "serve",',
    '  "--verbose"',
    ']',
    '',
    '[profiles.fast]',
    'model = "gpt-5.4-mini"',
    ''
  ].join('\n');

  const parsed = parseCodexMcpToml(sample);
  assert.equal(parsed.size, 2);
  assert.equal(parsed.get('baota').transport, 'http');
  assert.equal(parsed.get('baota').headers.Authorization, 'Bearer secret-token-123456');
  assert.equal(parsed.get('baota').toolTimeoutSec, 120);
  assert.equal(parsed.get('win').transport, 'stdio');
  assert.equal(parsed.get('win').command, 'C:\\Tools\\win-mcp.exe');
  assert.deepEqual(parsed.get('win').args, ['serve', '--verbose']);

  const updated = upsertCodexMcpToml(sample, 'baota', {
    ...parsed.get('baota'),
    enabled: false
  });
  assert.match(updated, /model = "gpt-5\.4"/);
  assert.match(updated, /\[profiles\.fast\]/);
  assert.match(updated, /enabled = false/);
  const reparsed = parseCodexMcpToml(updated);
  assert.equal(reparsed.get('baota').enabled, false);
  assert.equal(reparsed.get('baota').headers.Authorization, 'Bearer secret-token-123456');
  assert.equal(reparsed.get('win').command, 'C:\\Tools\\win-mcp.exe');
});

test('createMcpManager unifies Codex, Antigravity, Kimi, preserves secrets, and syncs secondary Kimi accounts', () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-mcp-mgr-'));
  try {
    const codexHome = join(root, 'codex');
    const agHome = join(root, 'gemini', 'antigravity');
    const agConfigDir = join(root, 'gemini', 'config');
    const kimiHome = join(root, 'kimi');
    const kimiSecondary = join(root, 'accounts', 'kimi-2');
    mkdirSync(codexHome, { recursive: true });
    mkdirSync(agHome, { recursive: true });
    mkdirSync(agConfigDir, { recursive: true });
    mkdirSync(kimiHome, { recursive: true });
    mkdirSync(kimiSecondary, { recursive: true });

    writeFileSync(join(codexHome, 'config.toml'), [
      'model = "gpt-5.4"',
      '',
      '[mcp_servers.baota]',
      'url = "https://panel.local/mcp"',
      '',
      '[mcp_servers.baota.http_headers]',
      'Authorization = "Bearer top-secret-xyz999"',
      ''
    ].join('\n'));
    writeFileSync(join(agConfigDir, 'mcp_config.json'), JSON.stringify({
      mcpServers: {
        win: { command: 'C:\\win.exe', args: ['serve'] }
      }
    }, null, 2));
    writeFileSync(join(kimiHome, 'mcp.json'), JSON.stringify({ mcpServers: {} }, null, 2));

    const mgr = createMcpManager({
      codexHome,
      antigravityHome: agHome,
      kimiHome,
      listSecondaryHomes: () => ({ codex: [], kimi: [kimiSecondary], antigravity: [] })
    });

    // Initial unified view masks secrets cleanly.
    const initial = mgr.list();
    const baota = initial.servers.find(s => s.name === 'baota');
    assert.ok(baota);
    assert.equal(baota.clients.codex.enabled, true);
    assert.equal(baota.clients.kimi.installed, false);
    assert.equal(baota.headers[0].key, 'Authorization');
    assert.equal(baota.headers[0].masked.includes('top-secret'), false);

    // 1-click toggle on Kimi syncs baota with real secret AND mirrors to secondary Kimi account.
    const afterToggle = mgr.toggleServer({ name: 'baota', client: 'kimi', enabled: true });
    assert.equal(afterToggle.servers.find(s => s.name === 'baota').clients.kimi.enabled, true);
    const kimiDoc = JSON.parse(readFileSync(join(kimiHome, 'mcp.json'), 'utf8'));
    assert.equal(kimiDoc.mcpServers.baota.headers.Authorization, 'Bearer top-secret-xyz999');
    const secDoc = JSON.parse(readFileSync(join(kimiSecondary, 'mcp.json'), 'utf8'));
    assert.equal(secDoc.mcpServers.baota.headers.Authorization, 'Bearer top-secret-xyz999');

    // Editing baota with __MORAI_KEEP__ keeps Authorization intact while updating URL across all 3 clients.
    mgr.saveServer({
      name: 'baota',
      originalName: 'baota',
      transport: 'http',
      url: 'https://panel2.local/mcp',
      headers: { Authorization: '__MORAI_KEEP__' },
      toolTimeoutSec: 180,
      clients: {
        codex: { installed: true, enabled: true },
        antigravity: { installed: true, enabled: true },
        kimi: { installed: true, enabled: true }
      }
    });
    const agDoc = JSON.parse(readFileSync(join(agConfigDir, 'mcp_config.json'), 'utf8'));
    assert.equal(agDoc.mcpServers.baota.serverUrl, 'https://panel2.local/mcp');
    assert.equal(agDoc.mcpServers.baota.headers.Authorization, 'Bearer top-secret-xyz999');
    const kimiDoc2 = JSON.parse(readFileSync(join(kimiHome, 'mcp.json'), 'utf8'));
    assert.equal(kimiDoc2.mcpServers.baota.toolTimeoutMs, 180_000);

    // Deleting removes from all clients without losing Codex's top-level model setting.
    const afterDelete = mgr.deleteServer({ name: 'baota' });
    assert.equal(afterDelete.servers.some(s => s.name === 'baota'), false);
    assert.match(readFileSync(join(codexHome, 'config.toml'), 'utf8'), /model = "gpt-5\.4"/);
    assert.equal(existsSync(join(kimiSecondary, 'mcp.json')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Kimi project MCPs refresh independently of global edits, deletion and account sync', t => {
  const root = mkdtempSync(join(tmpdir(), 'morai-mcp-project-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.kimi-code');
  const secondary = join(root, 'account');
  const erp = join(root, 'ERP');
  const other = join(root, 'Other');
  const broken = join(root, 'Broken');
  for (const dir of [home, secondary, ...[erp, other, broken].map(dir => join(dir, '.kimi-code'))]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(home, 'projects.json'), JSON.stringify({
    projects: { erp: { root: erp }, personal: { root }, invalid: { root: broken }, old: { root: other } },
    deleted_project_ids: ['old']
  }));
  writeFileSync(join(secondary, 'projects.json'), JSON.stringify({
    projects: { duplicate: { root: erp + '/', name: '副账号 ERP' } }
  }));
  writeFileSync(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { idea: { command: 'idea' } } }));
  writeFileSync(join(broken, '.kimi-code', 'mcp.json'), '{');
  writeFileSync(join(other, '.kimi-code', 'mcp.json'), JSON.stringify({ mcpServers: { idea: { enabled: false } } }));
  const mgr = createMcpManager({
    kimiHome: home, codexHome: join(root, 'codex'),
    listSecondaryHomes: () => ({ kimi: [secondary] })
  });
  assert.deepEqual(mgr.list().projects.map(p => [p.name, p.hasError]), [['Broken', true], ['ERP', false]]);
  const path = join(erp, '.kimi-code', 'mcp.json');
  const content = JSON.stringify({ mcpServers: {
    idea: { enabled: false },
    'baota-mcp': { url: 'https://example.org/private-endpoint', headers: { Authorization: 'private-token' } },
    aoci: { command: 'private-command', args: ['private-arg'], env: { SECRET: 'private-env' } }
  } });
  writeFileSync(path, content);
  const view = mgr.list();
  assert.equal(view.clients.kimi.count, 1);
  assert.equal(view.servers[0].clients.kimi.enabled, true);
  assert.equal(view.projects[0].name, 'ERP');
  const project = mgr.list({ projectId: view.projects[0].id });
  assert.equal(project.clients.kimi.path, path);
  assert.deepEqual(project.servers.map(s => [s.name, s.transport, s.clients.kimi.enabled]), [
    ['aoci', 'stdio', true], ['baota-mcp', 'http', true], ['idea', '', false]
  ]);
  assert.doesNotMatch(JSON.stringify(project), /private-token|private-env/);
  assert.doesNotMatch(JSON.stringify(view), /private-/);
  assert.throws(() => mgr.toggleServer({ name: 'baota-mcp', client: 'codex' }), { status: 404 });
  mgr.syncServers();
  mgr.syncSecondaryAccounts();
  for (const file of [join(home, 'mcp.json'), join(secondary, 'mcp.json'), join(root, 'codex', 'config.toml')]) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /baota-mcp|aoci|private-/);
  }
  const deleted = mgr.deleteServer({ name: 'idea' });
  assert.equal(deleted.servers.length, 0);
  assert.deepEqual(deleted.projects, view.projects);
  assert.equal(readFileSync(path, 'utf8'), content);
  writeFileSync(path, '{"mcpServers":{}}');
  assert.ok(mgr.list().projects.every(p => !p.servers.length));
  writeFileSync(join(secondary, 'projects.json'), JSON.stringify({ projects: { other: { root: other } } }));
  assert.deepEqual(mgr.list().projects.filter(p => p.servers.length).map(p => p.name), ['Other']);
  assert.deepEqual(createMcpManager({}).list().projects, []);
});

test('Kimi parses mcp.tools_discovered and mcp.server_failed and streams configured vs session MCP state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-kimi-mcp-'));
  try {
    const workDir = join(root, 'work');
    const sessionId = 'session_mcp00001-0000-4000-8000-000000000001';
    const sessionDir = join(root, 'sessions', 'wd_demo', sessionId);
    const wirePath = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    mkdirSync(join(sessionDir, 'agents', 'main'), { recursive: true });
    mkdirSync(join(workDir, '.kimi-code'), { recursive: true });
    mkdirSync(join(workDir, '.git'));
    mkdirSync(join(workDir, 'nested'));
    writeFileSync(join(workDir, '.kimi-code', 'mcp.json'), JSON.stringify({ mcpServers: {
      uniterm: { enabled: false },
      'baota-mcp': { url: 'https://example.org/private-address' }
    } }));
    writeFileSync(join(root, 'mcp.json'), JSON.stringify({
      mcpServers: {
        idea: { command: 'idea.exe', args: [] },
        uniterm: { transport: 'http', url: 'http://127.0.0.1:61207/mcp' }
      }
    }, null, 2));
    writeFileSync(join(sessionDir, 'state.json'), JSON.stringify({ title: 'MCP 展示测试', cwd: join(workDir, 'nested'), updatedAt: Date.now() }));
    writeFileSync(join(root, 'session_index.jsonl'), JSON.stringify({ sessionId, sessionDir, workDir }) + '\n');

    // First verify parseKimiWire directly on discovery + failure rows.
    const parsed = parseKimiWire([
      { type: 'mcp.tools_discovered', serverName: 'idea', tools: [{ name: 'build_project' }, { name: 'run_config' }] },
      { type: 'mcp.server_failed', serverName: 'uniterm', transport: 'http', error: 'fetch failed' }
    ]);
    assert.equal(parsed.mcpServers.length, 2);
    assert.equal(parsed.mcpServers[0].name, 'idea');
    assert.equal(parsed.mcpServers[0].status, 'loaded');
    assert.equal(parsed.mcpServers[0].toolCount, 2);
    assert.equal(parsed.mcpServers[1].name, 'uniterm');
    assert.equal(parsed.mcpServers[1].status, 'failed');
    assert.ok(parsed.mcpServers[1].error.length > 0);

    // Now verify provider SSE reports configured MCPs before wire events, then session MCPs once discovered.
    const provider = createKimiProvider({
      home: root,
      moraiData: root,
      acpClient: {
        isAvailable: () => true,
        subscribe: () => () => {},
        getSessionState: () => null,
        async close() {}
      },
      cliPath: 'kimi'
    });
    const events = [];
    const closeListeners = [];
    const fakeRes = {
      writableEnded: false,
      writableNeedDrain: false,
      writeHead() {},
      write(chunk) {
        const m = String(chunk).match(/^event: state\ndata: (.+)\n\n$/);
        if (m) events.push(JSON.parse(m[1]));
      },
      on(ev, fn) { if (ev === 'close') closeListeners.push(fn); }
    };
    try {
      provider.stream(sessionId, fakeRes);
      await new Promise(resolve => setTimeout(resolve, 160));
      const initialView = events.at(-1);
      assert.equal(initialView.mcpSource, 'configured');
      assert.deepEqual(initialView.mcpServers.map(s => s.name), ['idea', 'uniterm', 'baota-mcp']);
      assert.equal(initialView.mcpServers[1].status, 'disabled');
      assert.equal(initialView.mcpServers[1].transport, 'http');
      const refs = await provider.readReferences(sessionId);
      assert.ok(refs.some(ref => ref.name === 'baota-mcp'));
      assert.doesNotMatch(JSON.stringify([initialView, refs]), /private-address/);

      const secondId = 'session_mcp00002-0000-4000-8000-000000000002';
      const secondDir = join(root, 'sessions', 'wd_other', secondId);
      mkdirSync(secondDir, { recursive: true });
      writeFileSync(join(secondDir, 'state.json'), JSON.stringify({ cwd: root, updatedAt: Date.now() }));
      provider.stream(secondId, fakeRes);
      assert.deepEqual(events.at(-1).mcpServers.map(s => s.name), ['idea', 'uniterm']);
      assert.equal(events.at(-1).mcpServers[1].status, 'configured');
      assert.ok(!(await provider.readReferences(secondId)).some(ref => ref.name === 'baota-mcp'));
      closeListeners.pop()();

      writeFileSync(wirePath, [
        JSON.stringify({ type: 'mcp.tools_discovered', serverName: 'idea', tools: [{ name: 'build_project' }] }),
        JSON.stringify({ type: 'mcp.server_failed', serverName: 'uniterm', transport: 'http', error: 'fetch failed' })
      ].join('\n') + '\n');

      await new Promise(resolve => setTimeout(resolve, 2100));
      const loadedView = events.at(-1);
      assert.equal(loadedView.mcpSource, 'session');
      assert.equal(loadedView.mcpServers.length, 2);
      assert.equal(loadedView.mcpServers.find(s => s.name === 'idea')?.status, 'loaded');
      assert.equal(loadedView.mcpServers.find(s => s.name === 'uniterm')?.status, 'failed');
    } finally {
      for (const fn of closeListeners) fn();
      await provider.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function projectFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'morai-mcp-scopes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const codexHome = join(root, 'codex');
  const antigravityHome = join(root, 'gemini', 'antigravity');
  const kimiHome = join(root, 'kimi');
  const erp = join(root, 'ERP');
  const other = join(root, 'Other');
  for (const dir of [codexHome, antigravityHome, kimiHome, erp, other]) mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(antigravityHome, 'conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries (workspace_uris TEXT, killed INTEGER)');
  db.prepare('INSERT INTO conversation_summaries VALUES (?, 0)').run(JSON.stringify([pathToFileURL(erp).href]));
  db.close();
  const codexDb = new DatabaseSync(join(codexHome, 'state_5.sqlite'));
  codexDb.exec("CREATE TABLE projects (id TEXT, name TEXT); INSERT INTO projects VALUES ('1', 'Other'); CREATE TABLE project_roots (project_id TEXT, path TEXT)");
  codexDb.prepare("INSERT INTO project_roots VALUES ('1', ?)").run(other);
  codexDb.close();
  const global = join(codexHome, 'config.toml');
  const original = '[mcp_servers.panel]\nurl = "https://global.test"\n[mcp_servers.panel.http_headers]\nAuthorization = "global-secret"\n';
  writeFileSync(global, original);
  const secondary = join(root, 'secondary');
  const mgr = createMcpManager({ codexHome, antigravityHome, kimiHome, listSecondaryHomes: () => ({ kimi: [secondary] }) });
  const projects = mgr.list().projects;
  assert.deepEqual(projects.map(p => p.name), ['ERP', 'Other']);
  const projectId = projects[0].id;
  const files = {
    codex: join(erp, '.codex', 'config.toml'),
    kimi: join(erp, '.kimi-code', 'mcp.json'),
    antigravity: join(erp, '.agents', 'mcp_config.json')
  };
  const body = { projectId, name: 'panel', transport: 'http', url: 'https://project.test',
    headers: { Authorization: 'project-secret' }, clients: { kimi: { installed: true } } };
  return { root, erp, mgr, files, projectId, otherId: projects[1].id, body, global, original, secondary, codexHome, antigravityHome };
}

test('项目首次新增、编辑、改名、启停、指定来源跨端同步及按端删除严格隔离', t => {
  const { mgr, erp, files, projectId, otherId, body, global, original, secondary, codexHome, antigravityHome } = projectFixture(t);
  const added = mgr.saveServer(body);
  assert.equal(added.projectId, projectId);
  assert.equal(added.servers.length, 1);
  assert.equal(added.servers[0].source, 'kimi');
  assert.doesNotMatch(JSON.stringify(added), /project-secret|global-secret/);
  assert.equal(existsSync(files.codex), false);
  mgr.saveServer({ ...body, projectId: otherId, url: 'https://unrelated.test' });
  const edited = mgr.saveServer({ ...body, originalName: 'panel', url: 'https://edited.test', headers: { Authorization: '__MORAI_KEEP__' } });
  assert.equal(edited.servers[0].url, 'https://edited.test');
  const synced = mgr.syncServers({ projectId, name: 'panel', source: 'kimi', targets: ['codex', 'antigravity'] });
  assert.deepEqual(Object.values(synced.clients).map(c => c.count), [1,1,1]);
  const codexConfig = () => parseCodexMcpToml(readFileSync(files.codex, 'utf8'));
  const json = c => JSON.parse(readFileSync(files[c], 'utf8')).mcpServers;
  assert.equal(codexConfig().get('panel').headers.Authorization, 'project-secret');
  assert.equal(json('antigravity').panel.serverUrl, 'https://edited.test');
  assert.equal(json('antigravity').panel.headers.Authorization, 'project-secret');
  mgr.saveServer({ ...body, originalName: 'panel', source: 'antigravity', url: 'https://ag.test',
    headers: { Authorization: 'ag-secret' }, clients: { antigravity: { installed: true } } });
  mgr.toggleServer({ projectId, name: 'panel', client: 'codex', enabled: false });
  mgr.syncServers({ projectId, name: 'panel', source: 'antigravity', targets: ['codex'] });
  assert.equal(codexConfig().get('panel').enabled, false);
  assert.equal(codexConfig().get('panel').headers.Authorization, 'ag-secret');
  assert.equal(codexConfig().get('panel').url, 'https://ag.test');
  assert.equal(json('kimi').panel.headers.Authorization, 'project-secret');
  assert.equal(listConfiguredMcpForClient('codex', codexHome, erp)[0].status, 'disabled');
  assert.equal(listConfiguredMcpForClient('codex', codexHome)[0].status, 'configured');
  assert.equal(listConfiguredMcpForClient('antigravity', antigravityHome, erp)[0].project, true);
  const renamed = mgr.saveServer({ ...body, name: 'panel.v2', originalName: 'panel', source: 'codex',
    clients: { codex: { installed: true } }, headers: { Authorization: '__MORAI_KEEP__' } });
  assert.equal(codexConfig().get('panel.v2').headers.Authorization, 'ag-secret');
  assert.equal(codexConfig().has('panel'), false);
  assert.equal(renamed.servers.length, 2);
  mgr.deleteServer({ projectId, name: 'panel', clients: ['antigravity'] });
  assert.equal(json('antigravity').panel, undefined);
  assert.ok(json('kimi').panel);
  mgr.deleteServer({ projectId, name: 'panel.v2' });
  assert.equal(mgr.deleteServer({ projectId, name: 'panel' }).servers.length, 0);
  assert.equal(mgr.list({ projectId: otherId }).servers[0].url, 'https://unrelated.test');
  assert.equal(readFileSync(global, 'utf8'), original);
  assert.equal(existsSync(secondary), false);
});

test('项目写入拒绝失效目录、路径链接、过期版本、无效配置和误同步到副账号', t => {
  const { mgr, body, root, erp, projectId, files, global, original } = projectFixture(t);
  for (const badId of [erp, '../other', false, null, 'unknown']) {
    assert.throws(() => mgr.saveServer({ ...body, projectId: badId }), { status: 404 });
  }
  assert.throws(() => mgr.syncSecondaryAccounts({ projectId }), { status: 400 });
  const { revision } = mgr.saveServer(body);
  const before = readFileSync(files.kimi, 'utf8');
  mkdirSync(join(erp, '.agents'));
  writeFileSync(files.antigravity, '{');
  assert.throws(() => mgr.deleteServer({ projectId, name: 'panel', clients: ['kimi'], revision }), { status: 409 });
  assert.throws(() => mgr.syncServers({ projectId, name: 'panel', source: 'kimi', targets: ['codex', 'antigravity'] }), { status: 409 });
  assert.equal(existsSync(files.codex), false);
  assert.equal(readFileSync(files.antigravity, 'utf8'), '{');
  symlinkSync(root, join(erp, '.codex'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => mgr.toggleServer({ projectId, name: 'panel', client: 'codex' }), { status: 409 });
  assert.equal(existsSync(join(root, 'config.toml')), false);
  assert.equal(readFileSync(files.kimi, 'utf8'), before);
  assert.equal(readFileSync(global, 'utf8'), original);
});

test('项目配置保留原文件其他段、工具限制及 Kimi 局部覆盖，不借用全局密钥', t => {
  const { mgr, body, files, projectId, erp } = projectFixture(t);
  mkdirSync(join(erp, '.codex'));
  const prefix = '# unrelated\nmodel = "test"\n\n[features]\nx = true\n\n';
  writeFileSync(files.codex, prefix + '[mcp_servers.panel]\ncommand = "serve"\nenabled_tools = ["lookup"]\ncwd = "src"\n\n[[notifications]]\ntitle = "keep"\n');
  mgr.toggleServer({ projectId, name: 'panel', client: 'codex', enabled: false });
  const updated = readFileSync(files.codex, 'utf8');
  assert.ok(updated.startsWith(prefix));
  assert.match(updated, /enabled_tools = .*lookup/);
  assert.match(updated, /cwd = "src"/);
  assert.match(updated, /\[\[notifications\]\]\ntitle = "keep"/);
  assert.throws(() => mgr.saveServer({ ...body, transport: 'inherit' }), { status: 400 });
  mgr.saveServer({ ...body, projectId: '', headers: { Authorization: 'global-secret' } });
  mgr.saveServer({ ...body, transport: 'inherit' });
  mgr.toggleServer({ projectId, name: 'panel', client: 'kimi', enabled: false });
  assert.deepEqual(JSON.parse(readFileSync(files.kimi)).mcpServers.panel, { enabled: false });
  assert.throws(() => mgr.syncServers({ projectId, name: 'panel', source: 'kimi', targets: ['antigravity'] }), { status: 400 });
  const raw = { version: 1, mcpServers: { panel: { command: 'mcp', disabledTools: ['write'], deferred: true } } };
  writeFileSync(files.kimi, JSON.stringify(raw));
  mgr.saveServer({ ...body, originalName: 'panel', source: 'kimi', transport: 'stdio', command: 'mcp2', env: { SECRET: 'test' } });
  const saved = JSON.parse(readFileSync(files.kimi));
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.mcpServers.panel.disabledTools, ['write']);
  assert.equal(saved.mcpServers.panel.deferred, true);
  assert.equal(saved.mcpServers.panel.command, 'mcp2');
  assert.doesNotMatch(readFileSync(files.kimi, 'utf8'), /global-secret/);
});

test('项目编辑和同步保留环境变量引用，清空超时后移除原设置', t => {
  const { mgr, projectId, erp, files, body } = projectFixture(t);
  mkdirSync(join(erp, '.codex'));
  writeFileSync(files.codex, [
    '[mcp_servers.panel]', 'url = "https://example.test/mcp"', 'bearer_token_env_var = "PANEL_TOKEN"',
    'tool_timeout_sec = 60', '[mcp_servers.panel.env_http_headers]', '"X-Trace" = "TRACE_ID"'
  ].join('\n'));
  mgr.saveServer({ ...body, originalName: 'panel', source: 'codex', toolTimeoutSec: null,
    headers: {}, clients: { codex: { installed: true } } });
  const server = parseCodexMcpToml(readFileSync(files.codex, 'utf8')).get('panel');
  assert.equal(server.toolTimeoutSec, undefined);
  assert.equal(server.envHttpHeaders['X-Trace'], 'TRACE_ID');
  mgr.syncServers({ projectId, name: 'panel', source: 'codex', targets: ['kimi'] });
  assert.equal(JSON.parse(readFileSync(files.kimi)).mcpServers.panel.bearerTokenEnvVar, 'PANEL_TOKEN');
});
