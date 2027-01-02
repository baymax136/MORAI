import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyThreadPins, loadPinnedThreads, setPinnedThread, setThreadPinOverride } from '../lib/thread-pins.mjs';
import { buildThreadIndex, mergeThreadIndex } from '../lib/thread-index.mjs';

test('thread pins persist and can be removed without losing other pins', () => {
  const root = mkdtempSync(join(tmpdir(), 'morai-pins-'));
  try {
    const path = join(root, 'thread-pins.json');
    assert.deepEqual(loadPinnedThreads(path), []);
    setPinnedThread(path, 'first', true);
    setPinnedThread(path, 'second', true);
    assert.deepEqual(loadPinnedThreads(path).sort(), ['first', 'second']);
    setPinnedThread(path, 'first', false);
    assert.deepEqual(loadPinnedThreads(path), ['second']);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), ['second']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unpin survives desktop, SQLite and CDP refreshes, including CDP-only rows', t => {
  const root = mkdtempSync(join(tmpdir(), 'morai-pins-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'thread-pins.json');
  writeFileSync(path, JSON.stringify(['local', 'db']));
  const list = () => {
    const stored = buildThreadIndex([
      { id: 'recent', updated_at_ms: 5 }, { id: 'desktop', updated_at_ms: 4 },
      { id: 'db', is_pinned: 1, updated_at_ms: 3 }, { id: 'local', updated_at_ms: 1 }
    ], [], [], { 'pinned-thread-ids': ['desktop'] });
    const live = { threads: [{ id: 'db', pinned: true }, { id: 'live', pinned: true, updatedAt: 2 }], workspaces: [] };
    return applyThreadPins(mergeThreadIndex(stored, live), path).threads;
  };
  assert.equal(list().filter(row => row.pinned).length, 4);
  for (const id of ['desktop', 'db', 'live']) setThreadPinOverride(path, id, false);
  assert.deepEqual(list().map(row => [row.id, row.pinned]), [
    ['local', true], ['recent', false], ['desktop', false], ['db', false], ['live', false]
  ]);
  setThreadPinOverride(path, 'live', true);
  assert.deepEqual(list().filter(row => row.pinned).map(row => row.id), ['live', 'local']);
  setPinnedThread(path, 'desktop', false); // Archiving removes the override entirely.
  assert.equal(list().find(row => row.id === 'desktop').pinned, true);
});
