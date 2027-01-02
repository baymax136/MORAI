import test from 'node:test';
import assert from 'node:assert/strict';
import { createClientDiagnostics } from '../desktop/client-diagnostics.mjs';
import { engineCatalog } from '../lib/engine-selection.mjs';
import { softwareCatalog } from '../lib/software/packages.mjs';
import { checkLocalConversation } from '../lib/software/local-model.mjs';

const enabled = () => engineCatalog.map(item => item.id);
const inspect = async entries => entries.map(({ id }) => ({ id, installed: true, version: '1.0.0',
  running: true, test: { status: 'pass', detail: 'ok' } }));
const mock = async (id, spec, signal, step) => {
  for (const key of ['first', 'resume', 'context']) step(key, 'pass');
};
const fixture = options => createClientDiagnostics({
  engines: enabled, inspect, resolve: () => ({}), local: mock, ...options
});

test('桌面直接发起全部自检，对未接入、未安装的客户端不会启动命令或显示通过', async () => {
  const manager = fixture({
    engines: () => [],
    inspect: async (entries, options) => {
      assert.deepEqual(options.engines, []);
      return (await inspect(entries)).map(p => ({ ...p, installed: p.id === 'opencode' }));
    },
    resolve: () => assert.fail('不应启动任何客户端')
  });
  assert.equal((await manager.request()).choices.length, softwareCatalog.length);
  assert.equal((await manager.request({ action: 'start' })).running, true);
  await manager.wait();
  const report = manager.view();
  assert.equal(report.done, 11);
  assert.equal(report.rows.filter(item => item.status === 'missing').length, 10);
  const row = report.rows.find(item => item.id === 'opencode');
  assert.equal(row.status, 'partial');
  assert.equal(row.checks.at(-1).status, 'skip');
  assert.equal(report.running, false);
  await assert.rejects(manager.request({ action: 'live', id: 'opencode' }));
});

test('仅本次测试需要本机确认，不会写入接入列表，也不能调用真实账号', async () => {
  const selected = [];
  let confirm = false;
  const manager = fixture({
    engines: () => selected,
    confirmOnce: async labels => { assert.deepEqual(labels, ['OpenCode']); return confirm; },
    inspect: async (entries, options) => {
      assert.deepEqual(options.engines, ['opencode']);
      return inspect(entries);
    }
  });
  const body = { action: 'once', id: 'opencode' };
  assert.equal((await manager.request(body)).rows.length, 0);
  confirm = true;
  await manager.request(body);
  await manager.wait();
  const row = manager.view().rows[0];
  assert.equal(row.status, 'pass');
  assert.equal(row.canLive, false);
  assert.deepEqual(selected, []);
  await assert.rejects(manager.request({ action: 'live', id: 'opencode' }));
});

test('五个 CLI 内置样例通过实际适配器执行，可独立复测，手动项不能覆盖自动结果', async () => {
  let liveCalls = 0;
  const manager = fixture({ live: async () => { liveCalls++; }, inspect: async entries =>
    (await inspect(entries)).map(row => row.id === 'kimi-cli' ? { ...row, installed: false } : row) });
  await manager.request({ action: 'start' });
  await manager.wait();
  const { rows } = manager.view();
  for (const row of rows.filter(row => row.canLive)) {
    const replay = row.checks.filter(c => c.kind === 'replay');
    assert.equal(replay.length, 6);
    assert.ok(replay.every(c => c.status === 'pass'));
    assert.equal(row.status, row.id === 'antigravity-cli' ? 'partial' : 'pass');
  }
  assert.equal(rows.filter(row => row.canLive).length, 5);
  const desktop = rows.find(row => row.id === 'codex');
  const parallel = desktop.checks.find(c => c.name === '两个终端并行使用不同项目');
  assert.equal(parallel.kind, 'manual');
  assert.match(parallel.detail, /草稿/);
  const mark = { action: 'mark', id: desktop.id, status: 'fail' };
  await assert.rejects(manager.request({ ...mark, index: 0 }));
  await manager.request({ ...mark, index: desktop.checks.findIndex(c => c.kind === 'manual') });
  await manager.request({ action: 'retry', id: 'opencode' });
  await manager.wait();
  assert.equal(manager.view().rows.length, 11);
  assert.equal(manager.view().rows.find(row => row.id === 'codex').status, 'fail');
  assert.equal(liveCalls, 0);
});

test('只在明确确认后单独调用真实对话，不允许外部传入命令、提示词或目录', async () => {
  let allow = false, calls = 0;
  const id = 'antigravity-cli';
  const manager = fixture({ confirmLive: async () => allow, live: async client => {
    calls++;
    assert.equal(client, id);
    return { status: 'pass', detail: 'ok' };
  } });
  for (const body of [{ action: 'start', id: 'unknown' }, { action: 'start', id, cmd: 'bad' },
    { action: 'live', id, prompt: 'bad' }, { action: 'live', id, cwd: 'bad' }, { action: 'live', id }]) {
    await assert.rejects(manager.request(body));
  }
  await manager.request({ action: 'start', id });
  await manager.wait();
  await manager.request({ action: 'live', id });
  assert.equal(calls, 0);
  allow = true;
  await manager.request({ action: 'live', id });
  await manager.wait();
  assert.equal(calls, 1);
  assert.equal(manager.view().rows[0].status, 'pass');
});

test('检查可以中止、重开，出错时保留已通过的步骤且报告不包含原始异常', async () => {
  let stall = true;
  const manager = fixture({ local: async (id, spec, signal, step) => {
    step('first', 'pass');
    step('resume', 'running');
    if (!stall) throw Error('privateToken');
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } });
  const request = { action: 'start', id: 'codex-cli' };
  await manager.request(request);
  await assert.rejects(manager.request(request));
  await manager.request({ action: 'stop' });
  await manager.wait();
  assert.equal(manager.view().cancelled, true);
  assert.equal(manager.view().rows[0].status, 'cancelled');
  stall = false;
  await manager.request(request);
  await manager.wait();
  const row = manager.view().rows[0];
  assert.equal(row.status, 'fail');
  assert.deepEqual(row.checks.filter(c => c.kind === 'mock').map(c => c.status), ['pass', 'fail', 'skip']);
  assert.doesNotMatch(JSON.stringify(row), /privateToken/);
});

test('模拟模型无法接收本机请求时，单凭命令输出不算通过', async () => {
  const spec = { command: process.execPath, argsPrefix: ['-e',
    "console.log(JSON.stringify({type:'result', session_id:'fake', subtype:'success', result:'FIRST_OK'}))", '--'] };
  await assert.rejects(checkLocalConversation('claude-code', spec, AbortSignal.timeout(5000)), /未通过/);
});
