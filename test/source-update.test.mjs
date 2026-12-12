import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceUpdateKind } from '../lib/source-update.mjs';

test('runtime source changes trigger a guarded restart on Windows and POSIX paths', () => {
  assert.equal(sourceUpdateKind('server.mjs'), 'source');
  assert.equal(sourceUpdateKind('lib\\server.mjs'), 'source');
  assert.equal(sourceUpdateKind('./public/app.js'), 'source');
  assert.equal(sourceUpdateKind('scripts/start-cdp-guard.mjs'), 'source');
  assert.equal(sourceUpdateKind('启动 MORAI CDP 守护模式.cmd'), 'source');
});

test('dependency manifests are distinguished from source and unrelated files are ignored', () => {
  assert.equal(sourceUpdateKind('package.json'), 'dependencies');
  assert.equal(sourceUpdateKind('package-lock.json'), 'dependencies');
  assert.equal(sourceUpdateKind('node_modules/ws/index.js'), undefined);
  assert.equal(sourceUpdateKind('.git/index'), undefined);
  assert.equal(sourceUpdateKind('test/source-update.test.mjs'), undefined);
  assert.equal(sourceUpdateKind('README.md'), undefined);
});
