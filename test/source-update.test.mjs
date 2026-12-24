import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSourceUpdateDetector, sourceUpdateKind } from '../lib/source-update.mjs';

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

test('守护模式忽略 Kimi 首次启动产生的脚本和目录访问事件，仍响应真正的源码和依赖变更', async t => {
  const root = await mkdtemp(join(tmpdir(), 'morai-source-watch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'lib', 'providers', 'kimi');
  const name = 'lib/providers/kimi/kap-launch.mjs';
  const script = join(root, name);
  const manifest = join(root, 'package.json');
  await mkdir(dir, { recursive: true });
  await writeFile(script, 'original');
  await writeFile(manifest, '{}');
  const fixed = new Date(1700000000000);
  await utimes(script, fixed, fixed);
  await utimes(manifest, fixed, fixed);
  const detect = createSourceUpdateDetector(root);
  await readFile(script);
  await utimes(script, new Date(), fixed);
  await utimes(manifest, new Date(), fixed);
  assert.equal((await stat(script)).mtimeMs, fixed.valueOf());
  assert.equal(detect('lib\\providers\\kimi'), undefined);
  assert.equal(detect('lib\\providers\\kimi\\kap-launch.mjs'), undefined);
  assert.equal(detect('package.json'), undefined);
  await writeFile(script, 'modified');
  assert.equal(detect(name), 'source');
  assert.equal(detect(name), undefined);
  await rename(script, join(dir, 'new.mjs'));
  assert.equal(detect(name), 'source');
  assert.equal(detect('lib/providers/kimi/new.mjs'), 'source');
  await writeFile(manifest, '{"name":"fixture"}');
  assert.equal(detect('package.json'), 'dependencies');
  assert.equal(detect('package.json'), undefined);
});
