import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseControl, sendControl, serveControl } from '../desktop/control.mjs';
import { readRecord, writeRecord } from '../desktop/update-storage.mjs';
import { runCommand } from '../scripts/morai.mjs';

test('命令默认仅限本机，整组更新和指定批次强制更新必须显式选择', () => {
  const batch = randomUUID();
  assert.deepEqual(parseControl(['restart']), { action: 'restart', forced: false });
  assert.deepEqual(parseControl(['restart', '--force']), { action: 'restart', forced: true });
  assert.deepEqual(parseControl(['update']), { action: 'update', forced: false });
  assert.deepEqual(parseControl(['update', '--force']), { action: 'update', forced: true });
  assert.deepEqual(parseControl(['update', '--all']), { action: 'source' });
  assert.deepEqual(parseControl(['update', '--all', '--official']), { action: 'official' });
  assert.deepEqual(parseControl(['update', '--device', 'BaymaxdeMini']), { action: 'source-device', device: 'BaymaxdeMini' });
  assert.deepEqual(parseControl(['update', '--device', batch, '--official']), { action: 'official-device', device: batch });
  assert.deepEqual(parseControl(['force', batch]), { action: 'force', batch });
  for (const args of [null, [], ['force'], ['force', 'wrong'], ['update', '--all', '--force'],
    ['update', '--device'], ['update', '--device', '   '], ['update', '--device', '--all'],
    ['update', '--device', 'Mac', '--force'], ['update', '--device', 'Mac', '--all'],
    ['source'], ['join'], ['update', '/tmp'], ['restart', '--all'], ['status', '--force'], ['restart-cdp']]) {
    assert.throws(() => parseControl(args), /用法/);
  }
});

test('本机控制管道校验每次启动的凭据，关闭时保留已接替的实例', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-control-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'desktop-control.json');
  const calls = [];
  const close = await serveControl(dir, command => {
    calls.push(command);
    if (command.action === 'restart') throw Error('工作区正在转移');
    return { ready: true };
  });
  try {
    assert.deepEqual(await sendControl(['status'], dir), { ready: true });
    await assert.rejects(sendControl(['restart'], dir), /正在转移/);
    await sendControl(['update', '--device', 'BaymaxdeMini'], dir);
    assert.deepEqual(calls.at(-1), { action: 'source-device', device: 'BaymaxdeMini' });
    const info = readRecord(file);
    writeRecord(file, { ...info, token: '0'.repeat(64) });
    await assert.rejects(sendControl(['restart', '--force'], dir));
    assert.equal(calls.length, 3);
    const next = await serveControl(dir, () => ({ ready: false }));
    try {
      close();
      assert.deepEqual(await sendControl(['status'], dir), { ready: false });
    } finally { next(); }
    await assert.rejects(sendControl(['status'], dir), /未连接/);
  } finally { close(); }
});

test('本机更新等到新进程确认同一批次，断开期间只轮询状态，回退时报告错误', async () => {
  const commands = [];
  const pending = randomUUID();
  const states = [{ pid: 1, pending }, null, { pid: 1, ready: true }, { pid: 2, ready: true, trialBatch: pending },
    { pid: 2, ready: true, activeBatch: pending }];
  const result = await runCommand(['update'], async args => {
    commands.push(args.join(' '));
    const state = states.shift();
    if (!state) throw Error('重启中');
    return state;
  }, async () => {});
  assert.equal(result.activeBatch, pending);
  assert.deepEqual(commands, ['update', 'status', 'status', 'status', 'status']);
  await assert.rejects(runCommand(['update'], async ([action]) => action === 'update'
    ? { pid: 1, pending } : { pid: 2, failedBatch: pending }, async () => {}), /回退/);
});
