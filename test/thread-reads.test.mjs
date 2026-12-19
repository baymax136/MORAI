import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createThreadReads } from '../lib/thread-reads.mjs';
import { prepareCodexCatalog } from '../lib/codex-catalog.mjs';

test('paired clients share monotonic read state across restarts, scoped by agent', t => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-reads-'));
  const path = join(dir, 'reads.sqlite');
  let now = 100;
  let store = createThreadReads(path, () => now);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const unread = (resultAt, agent = 'codex', nativeRead = false) => store.decorate(agent, {
    threads: [{ id: 'same', resultAt, unread: true, nativeRead }]
  }).threads[0].unread;
  assert.equal(unread(99), false);
  assert.equal(unread(0, 'other'), false);
  now = 300;
  assert.equal(unread(150), true);
  assert.equal(store.mark('codex', 'same', 150), true);
  assert.equal(unread(150), false);
  assert.equal(unread(150, 'other'), true);
  store.close();
  store = createThreadReads(path, () => now);
  store.mark('codex', 'same', 110);
  assert.equal(unread(150), false);
  assert.equal(store.mark('codex', 'same', 301), false);
  assert.equal(unread(200), true);
  assert.equal(unread(200, 'codex', true), false);
  assert.equal(unread(200), false);
  assert.equal(unread(250), true);
});

test('Codex window includes descendants from source, spawn edges and attached parents once', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE threads(id, name, title, first_user_message, cwd, project_id, is_pinned,
    rollout_path, source, archived DEFAULT 0, attached_thread_parent_id, recency_at_ms, updated_at_ms);
    CREATE TABLE thread_spawn_edges(child_thread_id, parent_thread_id);
    CREATE TABLE thread_read_receipts(thread_id, first_unread_turn, last_published_turn);
    INSERT INTO thread_read_receipts VALUES ('parent', 'unread', 'new'), ('edge', NULL, 'seen');
    INSERT INTO thread_spawn_edges VALUES ('edge', 'child'), ('parent', 'edge');
    INSERT INTO threads(id, source, attached_thread_parent_id, updated_at_ms) VALUES
      ('child', '{"subagent":{"thread_spawn":{"parent_thread_id":"parent","agent_nickname":"James"}}}', NULL, 3),
      ('edge', 'cli', NULL, 2), ('attached', 'cli', 'parent', 1), ('parent', 'cli', NULL, 0);`);
  const catalog = prepareCodexCatalog(db);
  assert.equal(catalog.listThreads.all().length, 4);
  assert.equal(catalog.listThreads.all().find(row => row.id === 'parent').nativeUnread, 1);
  assert.equal(catalog.listThreads.all().find(row => row.id === 'edge').readTurn, 'seen');
  const children = catalog.listSubagents('parent');
  assert.deepEqual(children.map(row => row.id), ['child', 'edge', 'attached']);
  assert.equal(children[0].name, 'James');
  assert.deepEqual(catalog.listSubagents('other'), []);
});
