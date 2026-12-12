import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMcpManager, parseCodexMcpToml, upsertCodexMcpToml } from '../lib/mcp-manager.mjs';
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

test('Kimi parses mcp.tools_discovered and mcp.server_failed and streams configured vs session MCP state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-kimi-mcp-'));
  try {
    const workDir = join(root, 'work');
    const sessionId = 'session_mcp00001-0000-4000-8000-000000000001';
    const sessionDir = join(root, 'sessions', 'wd_demo', sessionId);
    const wirePath = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    mkdirSync(join(sessionDir, 'agents', 'main'), { recursive: true });
    mkdirSync(workDir, { recursive: true });
    writeFileSync(join(root, 'mcp.json'), JSON.stringify({
      mcpServers: {
        idea: { command: 'idea.exe', args: [] },
        uniterm: { transport: 'http', url: 'http://127.0.0.1:61207/mcp' }
      }
    }, null, 2));
    writeFileSync(join(sessionDir, 'state.json'), JSON.stringify({ title: 'MCP 展示测试', cwd: workDir, updatedAt: Date.now() }));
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
      assert.deepEqual(initialView.mcpServers.map(s => s.name), ['idea', 'uniterm']);

      writeFileSync(wirePath, [
        JSON.stringify({ type: 'mcp.tools_discovered', serverName: 'idea', tools: [{ name: 'build_project' }] }),
        JSON.stringify({ type: 'mcp.server_failed', serverName: 'uniterm', transport: 'http', error: 'fetch failed' })
      ].join('\n') + '\n');

      await new Promise(resolve => setTimeout(resolve, 2100));
      const loadedView = events.at(-1);
      assert.equal(loadedView.mcpSource, 'session');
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
