import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSoftwareManager } from '../lib/software/manager.mjs';
import { cleanVersion, installationArgs, kimiArchive, newerVersion, packageSource, softwareCatalog } from '../lib/software/packages.mjs';
import { detectCli } from '../lib/providers/cli/platform.mjs';
import { probeCommand } from '../lib/software/probes.mjs';

test('安装源覆盖所有引擎，桌面、CLI 和同名软件之间不会混用', () => {
  assert.equal(new Set(softwareCatalog.map(item => item.id)).size, 11);
  for (const { id } of softwareCatalog) for (const platform of ['win32', 'darwin']) {
    const source = packageSource(id, platform);
    assert.ok(source.name);
    for (const update of [true, false]) {
      const args = installationArgs(id, update, platform);
      assert.ok(!args.includes('--force'));
      if (source.kind !== 'kimi') assert.ok(args.some(arg => arg.startsWith(source.name)));
      if (source.kind === 'winget') assert.equal(args[0], update ? 'upgrade' : 'install');
    }
  }
  assert.equal(packageSource('codex', 'win32').kind, 'msstore');
  assert.equal(packageSource('deepseek-harness', 'win32').name, '@deepseek-ai/dsh');
  assert.equal(packageSource('kimi', 'win32').name, 'MoonshotAI.KimiCodeDesktop');
  assert.equal(packageSource('kimi-cli', 'win32').name, 'MoonshotAI.KimiCodeCLI');
  assert.equal(packageSource('opencode', 'darwin').kind, 'formula');
  assert.equal(packageSource('codex', 'darwin').name, 'chatgpt');
  for (const id of ['__proto__', '--force', 'bad;cmd', '../codex', 'toString']) assert.throws(() => installationArgs(id, true));
  const mac = 'version: 1.8.1\nfiles:\n  - url: binaries/1.8.1/KimiCode-1.8.1-mac-arm64.zip\n    sha512: ' + 'A'.repeat(86) + '==\n';
  assert.match(kimiArchive(mac, 'arm64').url, /^https:\/\/code\.kimi\.com\/kimi-code\/desktop\/binaries\//);
  assert.throws(() => kimiArchive(mac, 'x64'));
  assert.throws(() => kimiArchive(mac.replace('binaries/', 'https://example.org/'), 'arm64'));
});

test('版本比较支持桌面四段版本、预览版、稳定版及无法确认的情况', () => {
  assert.equal(cleanVersion('v2.0.0'), '2.0.0');
  assert.equal(newerVersion('26.1218.1.1', '26.1218.1.0'), true);
  assert.equal(newerVersion('2.10.0', '2.9.8'), true);
  assert.equal(newerVersion('2.9.0', '2.11.1'), false);
  assert.equal(newerVersion('2.0.0', '2.0.0-alpha.5'), true);
  assert.equal(newerVersion('2.0.0-beta.1', '2.0.0'), false);
  assert.equal(newerVersion('2.0.0', ''), false);
  assert.equal(newerVersion('2.0.0', '2.0.0+build'), false);
});

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'morai-client-manager-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const versions = new Map([['opencode', '2.0.0']]);
  const calls = [];
  const create = () => createSoftwareManager({
    dir, engines: ['opencode'],
    inspect: async (entries, { test }) => entries.map(({ id }) => ({
      id, installed: versions.has(id), version: versions.get(id) || '', running: id === 'doubao',
      ...(test && { test: { status: 'pass', detail: 'ok' } })
    })),
    latest: async () => ({ latest: '2.1.0' }),
    install: async (id, installed) => { calls.push({ id, installed }); versions.set(id, '2.1.0'); },
    info: () => ({ source: 'fixture', ready: true }), ...options
  });
  return { create, versions, calls, dir };
}

test('安装互斥、重新检查权限，拒绝外部参数，安装后回读且不自动启用', async t => {
  const { create, calls, versions } = await fixture(t);
  const manager = create();
  for (const body of [{}, { action: 'install' }, { action: 'install', id: 'abc' },
    { action: 'install', id: 'claude-code', url: 'http://bad' }, { action: 'uninstall', id: 'codex' }]) {
    assert.throws(() => manager.start(body));
  }
  const install = { action: 'install', id: 'claude-code' };
  let grant = true;
  manager.start(install, () => grant);
  grant = false;
  await manager.wait();
  assert.match(manager.view().job.error, /权限/);
  assert.equal(calls.length, 0);
  manager.start(install);
  assert.ok(manager.installing('claude-code'));
  assert.throws(() => manager.start(install), /正在/);
  await manager.wait();
  const row = manager.view().items.find(x => x.id === install.id);
  assert.ok(row.installed && !row.enabled);
  manager.start(install);
  await manager.wait();
  assert.match(manager.view().job.error, /状态已变化/);
  versions.set('doubao', '1.0.0');
  manager.start({ action: 'upgrade', id: 'doubao' });
  await manager.wait();
  assert.match(manager.view().job.error, /退出/);
  manager.start({ action: 'upgrade', id: 'opencode' });
  await manager.wait();
  assert.equal(manager.view().items.find(x => x.id === 'opencode').test.status, 'pass');
  assert.deepEqual(calls, [{ id: install.id, installed: false }, { id: 'opencode', installed: true }]);
});

test('后台只检查已允许引擎，更新提示可持久化和已读，变更后清除旧测试结果', async t => {
  let time = Date.now();
  const checked = [];
  const { create, versions, calls } = await fixture(t, {
    now: () => time, latest: async id => { checked.push(id); return { latest: '2.1.0' }; }
  });
  let manager = create();
  manager.tick();
  await manager.wait();
  assert.deepEqual(checked, ['opencode']);
  assert.equal(manager.view().alerts.length, 1);
  manager.start({ action: 'test', id: 'opencode' });
  await manager.wait();
  manager = create();
  assert.equal(manager.view().alerts.length, 1);
  manager.start({ action: 'ack' });
  manager.tick();
  await manager.wait();
  assert.equal(manager.view().alerts.length, 0);
  assert.equal(checked.length, 1);
  versions.set('opencode', '2.2.0');
  manager.tick();
  await manager.wait();
  assert.match(manager.view().alerts[0].detail, /2\.0\.0 → 2\.2\.0/);
  assert.equal(manager.view().items.find(row => row.id === 'opencode').test, undefined);
  manager.start({ action: 'pause' });
  manager = create();
  time += 13 * 3600000;
  manager.tick();
  await manager.wait();
  assert.equal(checked.length, 1);
  assert.deepEqual(calls, []);
});

test('开发者模式能在零接入时跟踪全部安装源，基准建立后只提示新增版本', async t => {
  let time = Date.now(), version = '1.0.0';
  const checked = [];
  const { create, calls } = await fixture(t, {
    engines: [], now: () => time,
    inspect: async entries => { assert.deepEqual(entries, []); return []; },
    latest: async id => { checked.push(id); return { latest: id === 'opencode' ? version : '1.0.0' }; }
  });
  let manager = create();
  manager.start({ action: 'watch-all' });
  await manager.wait();
  assert.deepEqual(checked.sort(), softwareCatalog.map(entry => entry.id).sort());
  assert.equal(manager.view().alerts.length, 0);
  manager = create();
  assert.equal(manager.view().watchAll, true);
  time += 13 * 3600000;
  version = '1.1.0';
  manager.tick();
  await manager.wait();
  assert.equal(manager.view().alerts.length, 1);
  assert.match(manager.view().alerts[0].detail, /1\.1\.0/);
  assert.equal(manager.view().alerts[0].label, 'OpenCode');
  time += 13 * 3600000;
  manager.tick();
  await manager.wait();
  assert.equal(manager.view().alerts.length, 1);
  assert.deepEqual(calls, []);
});

test('卸载后清除旧版本和可升级状态', async t => {
  let present = true;
  const { create } = await fixture(t, {
    inspect: async () => [{ id: 'opencode', installed: present, ...(present && { version: '1.0.0' }) }]
  });
  const manager = create();
  manager.tick();
  await manager.wait();
  const row = () => manager.view().items.find(item => item.id === 'opencode');
  assert.ok(row().update);
  present = false;
  manager.tick();
  await manager.wait();
  assert.equal(row().version, '');
  assert.equal(row().update, false);
});

test('独立检测可以定位缺失参数，报告不含进程日志、路径或凭据', async t => {
  const { dir } = await fixture(t);
  const path = join(dir, 'fixture.mjs');
  await writeFile(path, 'console.log(process.argv.includes("--version")?"v2.8.0":"--format json");console.error("secret-key")');
  const spec = detectCli('opencode', { env: { MORAI_OPENCODE_CLI: path } });
  const result = await probeCommand('opencode', spec, true);
  assert.equal(result.version, '2.8.0');
  assert.match(result.test.detail, /--session/);
  assert.equal(result.test.status, 'fail');
  assert.doesNotMatch(JSON.stringify(result), /secret-key|fixture\.mjs/);
});
