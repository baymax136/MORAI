import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createNotificationDispatcher,
  loadNotificationConfig,
  normalizeNotificationConfig,
  publicNotificationConfig,
  sendWebhookNotification,
  writeNotificationConfig
} from '../lib/notifications.mjs';
import {
  collectThreadArtifacts,
  listWorkspaceFiles,
  readWorkspaceFilePreview,
  resolveSafeWorkspacePath
} from '../lib/workspace-files.mjs';
import { searchThreadTranscripts, searchTranscriptFiles } from '../lib/thread-search.mjs';
import { createAntigravityProvider } from '../lib/providers/antigravity/index.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';

test('notifications persist config, mask secrets, sign Feishu/DingTalk webhooks, and deduplicate bursts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-notify-'));
  try {
    const cfgPath = join(root, 'notifications.json');
    const saved = normalizeNotificationConfig({
      enabled: true,
      webhookType: 'feishu',
      webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-123456',
      secret: 'sign-secret',
      onComplete: true,
      onApproval: true,
      onError: false
    });
    writeNotificationConfig(cfgPath, saved);
    const loaded = loadNotificationConfig(cfgPath);
    assert.equal(loaded.enabled, true);
    assert.equal(loaded.webhookUrl, 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-123456');

    // Preserves existing URL and secret when __KEEP__ is submitted.
    const updated = normalizeNotificationConfig({ webhookUrl: '__KEEP__', secret: '__KEEP__', onError: true }, loaded);
    assert.equal(updated.webhookUrl, loaded.webhookUrl);
    assert.equal(updated.secret, 'sign-secret');
    assert.equal(updated.onError, true);

    const pub = publicNotificationConfig(updated);
    assert.equal(pub.hasWebhookUrl, true);
    assert.equal(pub.hasSecret, true);
    assert.equal(pub.webhookPreview.includes('secret-123456'), false);

    // Webhook delivery signs Feishu payload properly.
    let captured;
    await sendWebhookNotification(updated, {
      event: 'approval',
      agentLabel: 'Kimi Code',
      threadTitle: '发布审批',
      detail: '等待确认执行部署脚本'
    }, {
      fetchImpl: async (url, init) => {
        captured = { url, body: JSON.parse(init.body) };
        return Response.json({ code: 0, msg: 'success' });
      }
    });
    assert.equal(captured.body.msg_type, 'text');
    assert.ok(captured.body.sign);
    assert.match(captured.body.content.text, /Kimi Code/);

    // Dispatcher deduplicates rapid duplicate events.
    let count = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      count++;
      return Response.json({ code: 0, msg: 'success' });
    };
    try {
      const dispatch = createNotificationDispatcher(() => updated);
      const r1 = await dispatch({ dedupKey: 'k1', event: 'complete', agentLabel: 'Codex', threadTitle: 'T', detail: 'done' });
      const r2 = await dispatch({ dedupKey: 'k1', event: 'complete', agentLabel: 'Codex', threadTitle: 'T', detail: 'done' });
      assert.equal(r1.sent, true);
      assert.equal(r2.deduped, true);
      assert.equal(count, 1);
    } finally {
      globalThis.fetch = origFetch;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('workspace-files lists, searches, previews, collects artifacts, and blocks path traversal', () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-ws-'));
  try {
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, '.hidden'), { recursive: true });
    writeFileSync(join(root, 'README.md'), '# 项目说明\n内容测试\n');
    writeFileSync(join(root, 'src', 'index.js'), 'export const answer = 42;\n');
    writeFileSync(join(root, '.hidden', 'secret.txt'), 'secret');

    const listed = listWorkspaceFiles(root);
    assert.deepEqual(listed.entries.map(e => e.name), ['src', 'README.md']);

    const searched = listWorkspaceFiles(root, { query: 'index' });
    assert.equal(searched.searching, true);
    assert.equal(searched.entries.length, 1);
    assert.equal(searched.entries[0].relPath, 'src/index.js');

    const mdPreview = readWorkspaceFilePreview(root, 'README.md');
    assert.equal(mdPreview.kind, 'markdown');
    assert.match(mdPreview.text, /项目说明/);

    assert.throws(() => resolveSafeWorkspacePath(root, '../outside.txt'), /禁止访问工作区之外的路径/);

    const artifacts = collectThreadArtifacts(root, [
      { kind: 'fileChange', changes: [{ path: 'src/index.js', added: 5, removed: 1 }, { path: '../escape.txt', added: 1, removed: 0 }] }
    ]);
    assert.equal(artifacts.length, 1);
    assert.equal(artifacts[0].relPath, 'src/index.js');
    assert.equal(artifacts[0].exists, true);
    assert.equal(artifacts[0].added, 5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('后台全文检索按消息类型筛选、合并重复事件，并保留完整命中数', async t => {
  const root = mkdtempSync(join(tmpdir(), 'morai-search-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'history.jsonl');
  const answer = '灯光 **亮度**、亮度、亮度、亮度';
  const events = [
    { type: 'event_msg', payload: { type: 'user_message', message: '调整亮度' } },
    { type: 'event_msg', payload: { type: 'agent_message', message: '检查亮度', phase: 'commentary' } },
    { type: 'event_msg', payload: { type: 'agent_message', message: answer } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ text: answer }] } }
  ];
  writeFileSync(file, events.map(row => JSON.stringify(row)).join('\n'));
  const search = types => searchTranscriptFiles([{ id: 'a', title: '亮度设置' }], {
    query: '亮度', types, includeMetadata: false, getFilePath: () => file
  });
  const { matches, unreadable } = await search(['answer']);
  assert.equal(unreadable, 0);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].matchedIn, 'content');
  assert.equal(matches[0].count, 4);
  assert.deepEqual(matches[0].hits.map(hit => hit.occurrence), [0, 1, 2]);
  assert.equal((await search(['progress'])).matches[0].count, 1);
  assert.deepEqual((await search(['tool'])).matches, []);
});

test('searchThreadTranscripts matches both title and deep JSONL transcript content', () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-search-'));
  try {
    const wire1 = join(root, 'w1.jsonl');
    const wire2 = join(root, 'w2.jsonl');
    writeFileSync(wire1, JSON.stringify({ type: 'turn.prompt', input: [{ type: 'text', text: '排查金蝶同步失败的异常堆栈' }] }) + '\n');
    writeFileSync(wire2, JSON.stringify({ type: 'turn.prompt', input: [{ type: 'text', text: '普通聊天内容' }] }) + '\n');

    const threads = [
      { id: 't1', title: '接口排错', preview: '', workspace: 'ERP', updatedAt: 1000, wirePath: wire1 },
      { id: 't2', title: '金蝶标题命中', preview: '', workspace: 'ERP', updatedAt: 2000, wirePath: wire2 }
    ];
    const results = searchThreadTranscripts(threads, { query: '金蝶', getFilePath: t => t.wirePath });
    assert.equal(results.length, 2);
    assert.equal(results.find(r => r.id === 't1')?.matchedIn, 'content');
    assert.match(results.find(r => r.id === 't1')?.snippet, /金蝶/);
    assert.equal(results.find(r => r.id === 't2')?.matchedIn, 'title');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Antigravity and Kimi providers expose subagent list and trajectories', async () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-subagents-'));
  try {
    // Antigravity parent + child subagent
    const agHome = join(root, 'ag');
    mkdirSync(join(agHome, 'conversations'), { recursive: true });
    const db = new DatabaseSync(join(agHome, 'conversation_summaries.db'));
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER,
        last_modified_time TEXT, workspace_uris TEXT, status TEXT, source TEXT,
        project_id TEXT, agent_name TEXT, parent_conversation_id TEXT,
        not_fully_idle INTEGER, killed INTEGER, group_id TEXT
      );
    `);
    const ins = db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    ins.run('parent-1', '主任务', 'p', 5, new Date().toISOString(), '[]', 'IDLE', 'chat', '', '', '', 0, 0, '');
    ins.run('child-1', '调研子代理', '已找到接口定义', 3, new Date().toISOString(), '[]', 'IDLE', 'subagent', '', 'Codebase Researcher', 'parent-1', 0, 0, '');
    db.close();

    const ag = createAntigravityProvider({ home: agHome, moraiData: root, autoDiscoverCdp: false });
    try {
      const subs = await ag.listSubagents('parent-1');
      assert.equal(subs.length, 1);
      assert.equal(subs[0].id, 'child-1');
      assert.equal(subs[0].name, 'Codebase Researcher');
    } finally {
      await ag.close();
    }

    // Kimi parent + subagent wire.jsonl
    const kimiHome = join(root, 'kimi');
    const sessionId = 'session_sub00001-0000-4000-8000-000000000001';
    const sessionDir = join(kimiHome, 'sessions', 'wd_demo', sessionId);
    mkdirSync(join(sessionDir, 'agents', 'main'), { recursive: true });
    mkdirSync(join(sessionDir, 'agents', 'researcher-1'), { recursive: true });
    writeFileSync(join(sessionDir, 'state.json'), JSON.stringify({ title: 'Kimi 主会话', cwd: root, updatedAt: Date.now() }));
    writeFileSync(join(sessionDir, 'agents', 'main', 'wire.jsonl'), JSON.stringify({ type: 'turn.prompt', turnId: 0, input: [{ type: 'text', text: '主问题' }], time: Date.now() }) + '\n');
    writeFileSync(join(sessionDir, 'agents', 'researcher-1', 'wire.jsonl'), [
      JSON.stringify({ type: 'turn.prompt', turnId: 0, input: [{ type: 'text', text: '分析数据库索引' }], time: Date.now() }),
      JSON.stringify({ type: 'context.append_loop_event', time: Date.now(), event: { type: 'content.part', part: { type: 'text', text: '索引分析完成，建议加联合索引。' } } })
    ].join('\n') + '\n');
    writeFileSync(join(kimiHome, 'session_index.jsonl'), JSON.stringify({ sessionId, sessionDir, workDir: root }) + '\n');

    const kimi = createKimiProvider({
      home: kimiHome,
      moraiData: root,
      acpClient: { isAvailable: () => true, subscribe: () => () => {}, getSessionState: () => null, async close() {} },
      cliPath: 'kimi'
    });
    try {
      const subs = await kimi.listSubagents(sessionId);
      assert.equal(subs.length, 1);
      assert.equal(subs[0].id, 'researcher-1');
      const traj = await kimi.readSubagent(sessionId, 'researcher-1');
      assert.equal(traj.turns.length, 1);
      assert.ok(traj.items.some(i => i.kind === 'agentMessage' && i.text.includes('联合索引')));
    } finally {
      await kimi.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
