import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { attachmentStore, composeDocumentInput } from '../lib/attachments.mjs';
import { reconcileOptimisticRows } from '../public/send-queue.js';
import { createProviderRegistry } from '../lib/providers/registry.mjs';
import {
  buildAntigravityIndex,
  createAntigravityIndexStore,
  parseWorkspaceUris,
  runningAntigravityTasks
} from '../lib/providers/antigravity/index-store.mjs';
import {
  createAntigravityTranscriptStore,
  extractUserRequestMedia,
  extractUserRequestText,
  parseAntigravityTranscript,
  unwrapToolArgs
} from '../lib/providers/antigravity/transcript-store.mjs';
import { createAntigravityReferenceCatalog } from '../lib/providers/antigravity/references.mjs';
import { createAntigravityProvider } from '../lib/providers/antigravity/index.mjs';

function makeTempAntigravityHome() {
  const root = mkdtempSync(join(tmpdir(), 'morai-agy-'));
  mkdirSync(join(root, 'annotations'), { recursive: true });
  mkdirSync(join(root, 'brain'), { recursive: true });
  mkdirSync(join(root, 'builtin', 'skills', 'demo-skill'), { recursive: true });
  mkdirSync(join(root, 'mcp', 'demo-mcp'), { recursive: true });

  writeFileSync(
    join(root, 'builtin', 'skills', 'demo-skill', 'SKILL.md'),
    '---\nname: demo-skill\ndescription: A sample Antigravity skill.\n---\n# Demo\n'
  );

  const db = new DatabaseSync(join(root, 'conversation_summaries.db'));
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id text PRIMARY KEY,
      title text NOT NULL DEFAULT "",
      preview text NOT NULL DEFAULT "",
      step_count integer NOT NULL DEFAULT 0,
      last_modified_time datetime NOT NULL,
      workspace_uris text NOT NULL,
      status text NOT NULL DEFAULT "",
      source text NOT NULL DEFAULT "",
      project_id text NOT NULL DEFAULT "",
      agent_name text NOT NULL DEFAULT "",
      parent_conversation_id text NOT NULL DEFAULT "",
      nesting_depth integer NOT NULL DEFAULT 0,
      battle_id text NOT NULL DEFAULT "",
      winning_conversation_id text NOT NULL DEFAULT "",
      not_fully_idle numeric NOT NULL DEFAULT false,
      killed numeric NOT NULL DEFAULT false,
      last_user_input_time datetime NOT NULL,
      last_user_input_step_index integer NOT NULL DEFAULT -1,
      app_data_dir text NOT NULL DEFAULT "",
      raw_summary blob,
      group_id text NOT NULL DEFAULT ""
    );
  `);
  const insert = db.prepare(`
    INSERT INTO conversation_summaries (
      conversation_id, title, preview, step_count, last_modified_time, workspace_uris,
      status, project_id, parent_conversation_id, not_fully_idle, killed, last_user_input_time
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insert.run(
    '11111111-1111-4111-8111-111111111111',
    'Refactor Provider Layer',
    'Refactor Provider Layer',
    12,
    '2026-12-01 14:20:00.000+00:00',
    '["file:///d%3A/file/MORAI"]',
    'CASCADE_RUN_STATUS_RUNNING',
    'proj-1',
    '',
    1,
    0,
    '2026-12-01 14:19:00+00:00'
  );
  insert.run(
    '22222222-2222-4222-8222-222222222222',
    'Archived Thread',
    'Should be hidden',
    4,
    '2026-12-01 13:00:00+00:00',
    '["file:///d%3A/file/MORAI"]',
    'CASCADE_RUN_STATUS_IDLE',
    'proj-1',
    '',
    0,
    0,
    '2026-12-01 12:55:00+00:00'
  );
  insert.run(
    '33333333-3333-4333-8333-333333333333',
    '',
    'Child subagent run',
    5,
    '2026-12-01 14:10:00+00:00',
    '["file:///d%3A/file/MORAI"]',
    'CASCADE_RUN_STATUS_IDLE',
    'proj-1',
    '11111111-1111-4111-8111-111111111111',
    0,
    0,
    '2026-12-01 14:09:00+00:00'
  );
  db.close();

  writeFileSync(
    join(root, 'annotations', '11111111-1111-4111-8111-111111111111.pbtxt'),
    'title:"Custom Annotated Title"  pinned:true\n'
  );
  writeFileSync(
    join(root, 'annotations', '22222222-2222-4222-8222-222222222222.pbtxt'),
    'title:"Archived Thread"  archived:true\n'
  );

  const logsDir = join(root, 'brain', '11111111-1111-4111-8111-111111111111', '.system_generated', 'logs');
  mkdirSync(logsDir, { recursive: true });
  const compactSteps = [
    {
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-01T14:00:00Z',
      content: '<USER_REQUEST>\n请帮我检查测试并修改配置\n</USER_REQUEST>\n<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>'
    },
    {
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-01T14:00:02Z',
      model: 'gemini-4-neon-high',
      input_tokens: 12000,
      cache_read_tokens: 3000,
      output_tokens: 500,
      thinking: 'Checking test suite and updating steps.',
      tool_calls: [
        {
          name: 'update_steps',
          args: {
            steps: JSON.stringify([
              { title: 'Run tests', status: 'done' },
              { title: 'Edit file', status: 'in_progress' }
            ])
          }
        },
        {
          name: 'run_command',
          args: {
            CommandLine: JSON.stringify('npm test'),
            toolSummary: JSON.stringify('Run unit tests')
          }
        },
        {
          name: 'edit_file',
          args: {
            Path: JSON.stringify('d:\\file\\MORAI\\server.mjs'),
            Target: JSON.stringify('const a = 1;'),
            Replacement: JSON.stringify('const a = 2;')
          }
        }
      ]
    },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-01T14:00:03Z', content: 'OK' },
    {
      step_index: 3,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-12-01T14:00:08Z',
      content: 'Command exited with code 0.\nshort preview...',
      truncated_fields: ['content']
    },
    { step_index: 4, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-01T14:00:09Z', content: 'Made 1 replacement' },
    {
      step_index: 5,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-01T14:00:10Z',
      model: 'gemini-4-neon-high',
      input_tokens: 16000,
      cache_read_tokens: 4000,
      output_tokens: 600,
      content: '已完成检查并更新配置。'
    }
  ];
  const fullSteps = compactSteps.map(step =>
    step.step_index === 3 ? { ...step, content: 'Command exited with code 0.\nFULL DETAILED TEST OUTPUT LINE 1\nFULL DETAILED TEST OUTPUT LINE 2' } : step
  );
  writeFileSync(join(logsDir, 'transcript.jsonl'), compactSteps.map(s => JSON.stringify(s)).join('\n') + '\n');
  writeFileSync(join(logsDir, 'transcript_full.jsonl'), fullSteps.map(s => JSON.stringify(s)).join('\n') + '\n');

  return root;
}

test('Antigravity index store parses workspaces, annotations, pins, and running tasks', () => {
  const home = makeTempAntigravityHome();
  try {
    assert.deepEqual(parseWorkspaceUris('["file:///d%3A/file/MORAI"]'), [process.platform === 'win32' ? 'd:\\file\\MORAI' : '/d:/file/MORAI']);
    assert.equal(runningAntigravityTasks(home), 1);

    const store = createAntigravityIndexStore(home, join(home, 'pins.json'));
    const { threads, workspaces } = store.list();
    assert.equal(threads.length, 1);
    assert.equal(threads[0].title, 'Custom Annotated Title');
    assert.equal(threads[0].pinned, true);
    store.renameThread(threads[0].id, '新名称 "$1"');
    assert.equal(store.find(threads[0].id).title, '新名称 "$1"');
    assert.equal(store.list().threads[0].pinned, true);
    assert.equal(threads[0].running, true);
    assert.equal(workspaces.length, 1);
    assert.equal(workspaces[0].name, 'MORAI');
    store.close();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Antigravity explicit unpin overrides annotations and live-only desktop pins', async t => {
  const home = makeTempAntigravityHome();
  const liveId = '44444444-4444-4444-8444-444444444444';
  const provider = createAntigravityProvider({
    home, moraiData: home, autoDiscoverCdp: false,
    cdpDesktop: { index: async () => ({ threads: [{ id: liveId, title: 'Live', pinned: true }] }), close() {} }
  });
  t.after(async () => { await provider.close(); rmSync(home, { recursive: true, force: true }); });
  const { threads } = await provider.listThreads();
  assert.equal(threads.filter(row => row.pinned).length, 2);
  for (const row of threads) await provider.setPin(row.id, false);
  assert.equal((await provider.listThreads()).threads.some(row => row.pinned), false);
  assert.equal((await provider.setPin(liveId, true)).threads[0].id, liveId);
});

test('Antigravity transcript store maps turns, tools, diffs, progress, tokens, and full output', async () => {
  const home = makeTempAntigravityHome();
  try {
    assert.equal(extractUserRequestText('<USER_REQUEST>\nHello\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>'), 'Hello');
    assert.deepEqual(unwrapToolArgs({ a: '"hello"', b: '42', c: '[1,2]' }), { a: 'hello', b: 42, c: [1, 2] });

    const ts = createAntigravityTranscriptStore(home);
    const id = '11111111-1111-4111-8111-111111111111';
    const page = await ts.readPage(id, { limit: 8, running: false });
    assert.equal(page.turns.length, 1);
    assert.equal(page.commands.length, 1);
    assert.equal(page.commands[0].title, 'Run unit tests');
    assert.equal(page.commands[0].exitCode, 0);
    assert.deepEqual(page.progress, [
      { title: 'Run tests', status: 'completed' },
      { title: 'Edit file', status: 'inProgress' }
    ]);
    assert.deepEqual(page.tokenUsage, { used: 20600, limit: 1_000_000 });
    assert.equal(page.items.find(i => i.kind === 'userMessage')?.text, '请帮我检查测试并修改配置');
    assert.equal(page.items.find(i => i.kind === 'reasoning')?.text, 'Checking test suite and updating steps.');
    assert.equal(page.items.find(i => i.kind === 'agentMessage')?.text, '已完成检查并更新配置。');

    const fileItem = page.items.find(i => i.kind === 'fileChange');
    assert.ok(fileItem);
    const diffPage = await ts.readItemPage(id, fileItem.id, 0, 0);
    assert.match(diffPage.text, /-const a = 1;/);
    assert.match(diffPage.text, /\+const a = 2;/);

    const cmdDetail = await ts.readCommandDetail(id, page.commands[0].id);
    assert.match(cmdDetail.output, /FULL DETAILED TEST OUTPUT LINE 2/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Antigravity reference catalog discovers skills and MCP servers', async () => {
  const home = makeTempAntigravityHome();
  try {
    const readCatalog = createAntigravityReferenceCatalog(home);
    const entries = await readCatalog('');
    assert.ok(entries.some(e => e.kind === 'skill' && e.name === 'demo-skill' && e.source === '内置技能'));
    assert.ok(entries.some(e => e.kind === 'plugin' && e.name === 'demo-mcp' && e.source === 'MCP'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Provider registry exposes Codex and Antigravity summaries cleanly', async () => {
  const home = makeTempAntigravityHome();
  const agy = createAntigravityProvider({ home, moraiData: home, autoDiscoverCdp: false });
  try {
    const registry = createProviderRegistry([
      { id: 'codex', label: 'Codex', modeLabel: () => '桌面 CDP', getCapabilities: () => ({ cdp: true, remoteControl: true }) },
      agy
    ], 'codex');
    assert.equal(registry.defaultId(), 'codex');
    assert.equal(registry.has('antigravity'), true);
    assert.equal(registry.summaries().length, 2);
    assert.equal(registry.get('antigravity').modeLabel(), '本地只读');
    const listed = await agy.listThreads();
    assert.equal(listed.threads.length, 1);
  } finally {
    await agy.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('Antigravity distinguishes a provider failure from a retry, user text, or tool error', () => {
  const user = { type: 'USER_INPUT', source: 'USER_EXPLICIT', step_index: 1, content: 'quota exceeded' };
  const error = { type: 'ERROR_MESSAGE', status: 'DONE', error: { message: 'You have exhausted your quota on this model.' } };
  const failed = parseAntigravityTranscript([user, error], { running: true }).turns[0];
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /模型额度已用完/);
  assert.equal(failed.items[0].text, user.content);
  const retry = parseAntigravityTranscript([user, { ...error, willRetry: true },
    { type: 'GENERIC', status: 'ERROR', error: 'quota exceeded' }], { running: true });
  assert.equal(retry.turns[0].status, 'inProgress');
  assert.equal(retry.turns[0].error, '');
  const limited = parseAntigravityTranscript([user, { ...error, error: '429 Too Many Requests' }]);
  assert.match(limited.turns[0].error, /限流/);
});

async function waitFor(predicate) {
  for (let i = 0; i < 100 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(predicate());
}

test('Antigravity quota errors release a stuck desktop turn and permit a new send', async t => {
  const home = makeTempAntigravityHome();
  const id = '11111111-1111-4111-8111-111111111111';
  const path = join(home, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
  const append = row => appendFileSync(path, JSON.stringify(row) + '\n');
  append({ type: 'ERROR_MESSAGE', status: 'DONE', step_index: 10, error: 'RESOURCE_EXHAUSTED: quota exceeded for model.' });
  const sent = [];
  const provider = createAntigravityProvider({ home, autoDiscoverCdp: false, cdpDesktop: {
    index: async () => ({ threads: [{ id, running: true }] }),
    snapshot: async () => ({ active: true, canSend: true }),
    send: async (_id, body) => {
      sent.push(body.text);
      append({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: body.text, step_index: 11 });
    },
    close: async () => {}
  } });
  const response = new EventEmitter();
  t.after(async () => {
    response.emit('close');
    await provider.close();
    rmSync(home, { recursive: true, force: true });
  });
  let view;
  response.writeHead = () => {};
  response.write = chunk => {
    if (chunk.startsWith('event: state')) view = JSON.parse(chunk.split('data: ')[1]);
  };
  assert.equal((await provider.listThreads()).threads.find(row => row.id === id).running, false);
  provider.stream(id, response);
  await waitFor(() => view.turns.at(-1)?.status === 'failed');
  assert.equal(view.active, false);
  assert.equal(view.canSend, true);
  assert.match(view.turns.at(-1).error, /额度已用完/);
  await provider.send(id, { text: '重试', delivery: 'queue' });
  assert.deepEqual(sent, ['重试']);
  await waitFor(() => view.active && view.turns.at(-1)?.status === 'inProgress');
  assert.equal(view.turns.at(-1).error, '');
  assert.equal(view.turns.filter(row => row.status === 'failed').length, 1);
});

test('Antigravity provider displays queued follow-up messages while a turn is running and deduplicates once persisted', async () => {
  const home = makeTempAntigravityHome();
  const threadId = '11111111-1111-4111-8111-111111111111';
  const sent = [];
  const fakeCdp = {
    async snapshot() {
      return { title: 'Custom Annotated Title', active: true, canSend: true, approvals: [], questions: [], otherRequests: 0 };
    },
    async send(id, payload) {
      sent.push({ id, payload });
      return { id: 'agy-1' };
    },
    async close() {}
  };
  const agy = createAntigravityProvider({ home, moraiData: home, cdpDesktop: fakeCdp, autoDiscoverCdp: false });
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
    agy.stream(threadId, fakeRes);
    await new Promise(resolve => setTimeout(resolve, 150));
    await agy.send(threadId, { text: '运行中追加的第二条消息' });
    await new Promise(resolve => setTimeout(resolve, 150));

    assert.equal(sent.length, 1);
    const queuedView = events.at(-1);
    assert.ok(queuedView);
    const queuedItem = queuedView.items.find(item => item.queueState === 'queued');
    assert.ok(queuedItem, 'expected queued user message bubble to be present in SSE state');
    assert.equal(queuedItem.text, '运行中追加的第二条消息');
    assert.match(queuedItem.queueStatus, /已排队/);
    assert.ok(!queuedItem.canCancel);
    await agy.send(threadId, { text: '等待编辑', delivery: 'queue', requestId: 'edit' });
    await waitFor(() => events.at(-1).items.some(item => item.requestId === 'edit'));
    const edit = events.at(-1).items.find(item => item.requestId === 'edit');
    assert.ok(edit.canPromote && edit.canCancel);
    assert.deepEqual(await agy.cancelQueued(threadId, { itemId: edit.id }),
      { requestId: 'edit', text: '等待编辑', attachments: [], references: [] });
    await waitFor(() => !events.at(-1).items.some(item => item.requestId === 'edit'));
    assert.equal(sent.length, 1);

    // Once Antigravity dequeues and writes the message to transcript.jsonl, queued synthetic item disappears with no duplicate.
    const transcriptPath = join(home, 'brain', threadId, '.system_generated', 'logs', 'transcript.jsonl');
    const extraStep = {
      step_index: 6,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-01T14:01:00Z',
      content: '<USER_REQUEST>\n运行中追加的第二条消息\n</USER_REQUEST>'
    };
    const { appendFileSync } = await import('node:fs');
    appendFileSync(transcriptPath, JSON.stringify(extraStep) + '\n');
    await new Promise(resolve => setTimeout(resolve, 1100));

    const persistedView = events.at(-1);
    const matchingUsers = persistedView.items.filter(item => item.kind === 'userMessage' && item.text.includes('运行中追加的第二条消息'));
    assert.equal(matchingUsers.length, 1);
    assert.equal(matchingUsers[0].queueState, undefined);
  } finally {
    for (const fn of closeListeners) fn();
    await agy.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('Antigravity transcript store extracts and serves user uploaded images without leaking raw paths', async () => {
  const home = makeTempAntigravityHome();
  const uploadsRoot = mkdtempSync(join(tmpdir(), 'morai-agy-uploads-'));
  const threadId = '11111111-1111-4111-8111-111111111111';
  const uploadedDir = join(home, 'brain', threadId, '.user_uploaded');
  mkdirSync(uploadedDir, { recursive: true });
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pT8AAAAASUVORK5CYII=',
    'base64'
  );
  const img1Path = join(uploadedDir, 'media_1001.png');
  const img2Path = join(uploadedDir, 'media_1002.png');
  writeFileSync(img1Path, pngBytes);
  writeFileSync(img2Path, pngBytes);

  const img1Slash = img1Path.replaceAll('\\', '/');
  const img2Slash = img2Path.replaceAll('\\', '/');

  // Verify extraction & deduplication across row.media and <ADDITIONAL_METADATA>.
  const extracted = extractUserRequestMedia({
    content: `<USER_REQUEST>\n看这张图\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe user has uploaded 2 image(s):\n- ${img1Slash}\n- ${img2Slash}\nYou can embed this image.\n</ADDITIONAL_METADATA>`,
    media: [
      { mime_type: 'image/png', uri: img1Slash },
      { mime_type: 'application/pdf', uri: join(uploadedDir, 'ignored.pdf') }
    ]
  });
  assert.equal(extracted.length, 2);
  assert.deepEqual(extracted.map(entry => entry.type), ['localImage', 'localImage']);

  const uploads = attachmentStore(uploadsRoot);
  const docId = await uploads.upload(threadId, '说明.txt', async () => Buffer.from('hello'));
  const [docFile] = await uploads.resolve(threadId, [docId]);

  const logsDir = join(home, 'brain', threadId, '.system_generated', 'logs');
  const steps = [
    {
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-04T17:52:24+08:00',
      content: `<USER_REQUEST>\n请帮我看下这个设置界面\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe user has uploaded 1 image(s):\n- ${img1Slash}\nYou can embed this image.\n</ADDITIONAL_METADATA>`,
      media: [{ mime_type: 'image/png', uri: img1Slash }]
    },
    {
      step_index: 1,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-04T17:53:00+08:00',
      content: `<USER_REQUEST>\n\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe user has uploaded 1 image(s):\n- ${img2Slash}\n</ADDITIONAL_METADATA>`,
      media: [{ mime_type: 'image/png', uri: img2Slash }]
    },
    {
      step_index: 2,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-04T17:54:00+08:00',
      content: `<USER_REQUEST>\n${composeDocumentInput('看看这个文档', [docFile])}\n</USER_REQUEST>`
    }
  ];
  writeFileSync(join(logsDir, 'transcript.jsonl'), steps.map(s => JSON.stringify(s)).join('\n') + '\n');

  try {
    const store = createAntigravityTranscriptStore(home, { uploads, agentId: 'antigravity:work-1' });
    const page = await store.readPage(threadId, { limit: 8, running: false });
    assert.equal(page.items.length, 3);

    // 1) Text + image message
    const first = page.items[0];
    assert.equal(first.kind, 'userMessage');
    assert.equal(first.text, '请帮我看下这个设置界面');
    assert.equal(first.attachments?.length, 1);
    assert.equal(first.attachments[0].kind, 'image');
    assert.equal(first.attachments[0].name, 'media_1001.png');
    assert.match(first.attachments[0].url, /^\/api\/agents\/antigravity%3Awork-1\/threads\/11111111-1111-4111-8111-111111111111\/upload\/[a-f\d-]{36}$/i);
    assert.ok(!JSON.stringify(first).includes('.user_uploaded'), 'raw local filesystem path must not leak to client');

    const fileId = first.attachments[0].url.split('/').at(-1);
    const saved = await uploads.find(threadId, fileId);
    assert.ok(saved);
    assert.equal(saved.mime, 'image/png');
    assert.deepEqual(readFileSync(saved.path), pngBytes);

    // 2) Image-only message (empty text)
    const second = page.items[1];
    assert.equal(second.kind, 'userMessage');
    assert.equal(second.text, '');
    assert.equal(second.attachments?.length, 1);
    assert.equal(second.attachments[0].name, 'media_1002.png');

    // 3) Document envelope message
    const third = page.items[2];
    assert.equal(third.kind, 'userMessage');
    assert.equal(third.text, '看看这个文档');
    assert.equal(third.attachments?.length, 1);
    assert.equal(third.attachments[0].kind, 'document');
    assert.equal(third.attachments[0].url, `/api/agents/antigravity%3Awork-1/threads/${threadId}/upload/${docId}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(uploadsRoot, { recursive: true, force: true });
  }
});

test('Antigravity provider preserves CDP state on NO_WINDOW tray errors and forwards activate wake flag', async () => {
  const home = makeTempAntigravityHome();
  const threadId = '11111111-1111-4111-8111-111111111111';
  const openCalls = [];
  let failMode = 'no-window';
  let closedCount = 0;

  const fakeCdp = {
    async index() {
      if (failMode === 'no-window') {
        throw Object.assign(new Error('Antigravity 窗口未打开（可能已最小化到托盘）'), {
          status: 503, code: 'NO_WINDOW', cdpDisconnected: false
        });
      }
      if (failMode === 'disconnected') {
        throw Object.assign(new Error('Antigravity CDP 连接不可用'), {
          status: 503, code: 'CDP_DISCONNECTED', cdpDisconnected: true
        });
      }
      return { threads: [], activeId: null };
    },
    async snapshot() {
      return this.index();
    },
    async open(id, title, opts) {
      openCalls.push({ id, title, opts });
    },
    async close() { closedCount++; }
  };

  const agy = createAntigravityProvider({
    home,
    moraiData: home,
    cdpDesktop: fakeCdp,
    autoDiscoverCdp: true
  });

  try {
    // NO_WINDOW must NOT drop the CDP desktop reference or flip mode back to read-only.
    await agy.listThreads();
    assert.equal(agy.modeLabel(), '桌面 CDP');
    assert.equal(agy.getCapabilities().cdp, true);
    assert.equal(agy.getCapabilities().remoteControl, true);
    assert.equal(closedCount, 0);

    // recoverModeOnly skips tray wake; explicit/manual activate wakes the tray window.
    await agy.activate(threadId, { recoverModeOnly: true });
    await agy.activate(threadId, {});
    assert.deepEqual(openCalls.map(c => c.opts), [{ wake: false }, { wake: true }]);

    // Genuine CDP disconnection resets the CDP instance.
    failMode = 'disconnected';
    await agy.listThreads();
    assert.equal(agy.modeLabel(), '本地只读');
    assert.equal(closedCount, 1);
  } finally {
    await agy.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('Antigravity provider deduplicates queued messages on threads with 8+ turns and back-to-back identical sends', async () => {
  const home = makeTempAntigravityHome();
  const threadId = '11111111-1111-4111-8111-111111111111';
  const transcriptPath = join(home, 'brain', threadId, '.system_generated', 'logs', 'transcript.jsonl');
  // Seed 10 historical turns so readPage({ limit: 8 }) is already at full sliding-window capacity.
  const initialSteps = [];
  for (let n = 0; n < 10; n++) {
    initialSteps.push({
      step_index: n * 2,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: new Date(Date.UTC(2026, 11, 1, 14, n, 0)).toISOString(),
      content: `<USER_REQUEST>\n历史消息 ${n}\n</USER_REQUEST>`
    });
    initialSteps.push({
      step_index: n * 2 + 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: new Date(Date.UTC(2026, 11, 1, 14, n, 2)).toISOString(),
      content: `历史回复 ${n}`
    });
  }
  writeFileSync(transcriptPath, initialSteps.map(s => JSON.stringify(s)).join('\n') + '\n');

  const fakeCdp = {
    async snapshot() {
      return { title: 'Custom Annotated Title', active: true, canSend: true, approvals: [], questions: [], otherRequests: 0 };
    },
    async send() { return { id: 'agy-1' }; },
    async close() {}
  };
  const agy = createAntigravityProvider({ home, moraiData: home, cdpDesktop: fakeCdp, autoDiscoverCdp: false });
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
    agy.stream(threadId, fakeRes);
    await new Promise(resolve => setTimeout(resolve, 150));

    // Send two identical short messages back-to-back while active.
    await agy.send(threadId, { text: '继续' });
    await agy.send(threadId, { text: '继续' });
    await new Promise(resolve => setTimeout(resolve, 150));

    let view = events.at(-1);
    assert.equal(view.items.filter(i => i.kind === 'userMessage' && i.text === '继续').length, 2);
    assert.equal(view.items.filter(i => i.queueState === 'queued').length, 2);

    // Persist ONLY the first "继续" — window slides from 8 turns to 8 turns.
    const { appendFileSync } = await import('node:fs');
    appendFileSync(transcriptPath, JSON.stringify({
      step_index: 20,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-01T14:20:00Z',
      content: '<USER_REQUEST>\n继续\n</USER_REQUEST>'
    }) + '\n');
    await new Promise(resolve => setTimeout(resolve, 1100));

    view = events.at(-1);
    const afterFirst = view.items.filter(i => i.kind === 'userMessage' && i.text === '继续');
    assert.equal(afterFirst.length, 2, 'one persisted + one remaining queued');
    assert.equal(afterFirst.filter(i => i.queueState === 'queued').length, 1);

    // Persist the second "继续" — both queued entries should now be gone, with ZERO duplicates.
    appendFileSync(transcriptPath, JSON.stringify({
      step_index: 21,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-01T14:21:00Z',
      content: '<USER_REQUEST>\n继续\n</USER_REQUEST>'
    }) + '\n');
    await new Promise(resolve => setTimeout(resolve, 1100));

    view = events.at(-1);
    const afterSecond = view.items.filter(i => i.kind === 'userMessage' && i.text === '继续');
    assert.equal(afterSecond.length, 2, 'exactly two persisted messages and zero lingering queued copies');
    assert.equal(afterSecond.filter(i => i.queueState === 'queued').length, 0);
  } finally {
    for (const fn of closeListeners) fn();
    await agy.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('reconcileOptimisticRows prevents duplicates across sliding 8-turn windows, references, and reloads', () => {
  const now = 1_700_000_000_000;
  // 1) Sliding 8-turn window: serverUsers length stayed at 8, but IDs shifted from u1..u8 to u2..u9.
  const baseUserIds = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8'];
  const slidServerUsers = [
    ...['u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8'].map(id => ({ id, text: '旧消息 ' + id, timestamp: now - 60_000 })),
    { id: 'u9', text: '测试不重复', timestamp: now - 500 }
  ];
  const rows1 = reconcileOptimisticRows({
    queuedSendRows: [{
      id: 'req-1', agent: 'antigravity', threadId: 't1', text: '测试不重复', status: 'confirmed',
      createdAt: now - 1000, confirmedAt: now - 800, baseUserCount: 8, baseUserIds
    }],
    serverUsers: slidServerUsers,
    activeAgent: 'antigravity',
    threadId: 't1',
    active: true,
    now
  });
  assert.equal(rows1.length, 0);

  // 2) Short message with @reference prefix prepended by desktop/ACP.
  const rows2 = reconcileOptimisticRows({
    queuedSendRows: [{
      id: 'req-2', agent: 'antigravity', threadId: 't1', text: '看一下', references: ['skill:demo'],
      status: 'confirmed', createdAt: now - 1000, confirmedAt: now - 800, baseUserIds: ['u1']
    }],
    serverUsers: [
      { id: 'u1', text: '旧消息', timestamp: now - 60_000 },
      { id: 'u2', text: '@demo\n看一下', timestamp: now - 500 }
    ],
    activeAgent: 'antigravity',
    threadId: 't1',
    active: true,
    now
  });
  assert.equal(rows2.length, 0);

  // 3) Legacy IndexedDB row (no baseUserIds, baseUserCount: 8 on slid 8-turn window).
  const rows3 = reconcileOptimisticRows({
    queuedSendRows: [{
      id: 'req-3', agent: 'codex', threadId: 't1', text: '测试不重复', status: 'confirmed',
      createdAt: now - 1000, confirmedAt: now - 800, baseUserCount: 8
    }],
    serverUsers: slidServerUsers,
    activeAgent: 'codex',
    threadId: 't1',
    active: true,
    now
  });
  assert.equal(rows3.length, 0);
});
