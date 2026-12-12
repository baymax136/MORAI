import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadPinnedThreads, setPinnedThread } from '../lib/thread-pins.mjs';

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
