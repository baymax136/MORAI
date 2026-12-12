import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';
import { createAntigravityProvider } from '../lib/providers/antigravity/index.mjs';
import { createCodexAccountProvider } from '../lib/providers/codex/index.mjs';
import { loadPinnedThreads, setPinnedThread } from '../lib/thread-pins.mjs';

test('Kimi deleteThread removes session directory, prunes session_index.jsonl, and unpins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-del-kimi-'));
  try {
    const workDir = join(root, 'workspace');
    const sessionId = 'session_del00001-0000-4000-8000-000000000001';
    const sessionDir = join(root, 'sessions', 'wd_demo', sessionId);
    const pinsPath = join(root, 'thread-pins-kimi.json');
    mkdirSync(join(sessionDir, 'agents', 'main'), { recursive: true });
    mkdirSync(workDir, { recursive: true });
    writeFileSync(join(sessionDir, 'state.json'), JSON.stringify({ title: '待删除的 Kimi 对话', cwd: workDir, updatedAt: Date.now() }));
    writeFileSync(join(sessionDir, 'agents', 'main', 'wire.jsonl'), JSON.stringify({ type: 'turn.prompt', turnId: 0, input: [{ type: 'text', text: 'hello' }], time: Date.now() }) + '\n');
    writeFileSync(join(root, 'session_index.jsonl'), JSON.stringify({ sessionId, sessionDir, workDir }) + '\n');
    setPinnedThread(pinsPath, sessionId, true);

    let cancelled = '';
    const provider = createKimiProvider({
      home: root,
      moraiData: root,
      acpClient: {
        isAvailable: () => true,
        subscribe: () => () => {},
        getSessionState: () => null,
        async cancel(id) { cancelled = id; },
        async close() {}
      },
      cliPath: 'kimi'
    });

    try {
      const before = await provider.listThreads();
      assert.equal(before.threads.length, 1);
      assert.equal(before.threads[0].pinned, true);

      const after = await provider.deleteThread(sessionId);
      assert.equal(cancelled, sessionId);
      assert.equal(after.threads.length, 0);
      assert.equal(existsSync(sessionDir), false);
      assert.equal(readFileSync(join(root, 'session_index.jsonl'), 'utf8').trim(), '');
      assert.deepEqual(loadPinnedThreads(pinsPath), []);
    } finally {
      await provider.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Antigravity deleteThread archives pbtxt annotation, hides from CDP merge, and unpins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-del-ag-'));
  try {
    const convId = '11111111-2222-4333-8444-555555555555';
    const pinsPath = join(root, 'thread-pins-antigravity.json');
    const db = new DatabaseSync(join(root, 'conversation_summaries.db'));
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        preview TEXT,
        step_count INTEGER,
        last_modified_time TEXT,
        workspace_uris TEXT,
        status TEXT,
        source TEXT,
        project_id TEXT,
        agent_name TEXT,
        parent_conversation_id TEXT,
        not_fully_idle INTEGER,
        killed INTEGER,
        group_id TEXT
      );
    `);
    db.prepare(`
      INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(convId, '待删除的 Antigravity 对话', 'preview', 2, new Date().toISOString(), '[]', 'IDLE', 'chat', '', '', '', 0, 0, '');
    db.close();
    mkdirSync(join(root, 'annotations'), { recursive: true });
    writeFileSync(join(root, 'annotations', `${convId}.pbtxt`), 'title:"待删除的 Antigravity 对话"\n');
    setPinnedThread(pinsPath, convId, true);

    const provider = createAntigravityProvider({
      home: root,
      moraiData: root,
      autoDiscoverCdp: false,
      cdpDesktop: {
        async index() { return { threads: [{ id: convId, title: '待删除的 Antigravity 对话', running: false }] }; },
        async close() {}
      }
    });

    try {
      const before = await provider.listThreads();
      assert.equal(before.threads.length, 1);

      const after = await provider.deleteThread(convId);
      assert.equal(after.threads.length, 0);
      assert.equal(provider.findThread(convId), null);
      assert.match(readFileSync(join(root, 'annotations', `${convId}.pbtxt`), 'utf8'), /\barchived:\s*true\b/);
      assert.deepEqual(loadPinnedThreads(pinsPath), []);
    } finally {
      await provider.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Codex deleteThread archives thread in SQLite when app-server is unavailable and unpins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-del-codex-'));
  try {
    const threadId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const pinsPath = join(root, 'thread-pins-codex-test.json');
    const db = new DatabaseSync(join(root, 'state_5.sqlite'));
    db.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        name TEXT,
        title TEXT,
        first_user_message TEXT,
        cwd TEXT,
        project_id TEXT,
        is_pinned INTEGER DEFAULT 0,
        rollout_path TEXT,
        source TEXT,
        recency_at_ms INTEGER,
        updated_at_ms INTEGER,
        archived INTEGER DEFAULT 0,
        archived_at INTEGER
      );
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, updated_at_ms INTEGER);
      CREATE TABLE project_roots (project_id TEXT, path TEXT, position INTEGER);
    `);
    db.prepare(`
      INSERT INTO threads (id, name, title, first_user_message, cwd, is_pinned, rollout_path, source, updated_at_ms, archived)
      VALUES (?, ?, ?, ?, ?, 0, '', 'cli', ?, 0)
    `).run(threadId, '待删除的 Codex 对话', '待删除的 Codex 对话', 'hello', root, Date.now());
    db.close();
    setPinnedThread(pinsPath, threadId, true);

    const provider = createCodexAccountProvider({
      id: 'codex-test',
      label: 'Codex 测试',
      home: root,
      codexBinary: 'missing-codex-binary',
      moraiData: root
    });

    try {
      const before = await provider.listThreads();
      assert.equal(before.threads.length, 1);

      const after = await provider.deleteThread(threadId);
      assert.equal(after.threads.length, 0);
      assert.equal(provider.findThread(threadId), null);
      assert.deepEqual(loadPinnedThreads(pinsPath), []);
    } finally {
      await provider.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
