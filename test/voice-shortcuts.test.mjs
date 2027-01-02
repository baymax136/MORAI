import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { createVoiceInput, voicePreferences } from '../desktop/voice-input.mjs';
import { isVoiceShortcut, shortcutLabel, shortcutFromEvent, voiceShortcuts } from '../desktop/voice-shortcuts.js';

const legacy = { enabled: true, paired: false, shortcut: 'Ctrl+Alt+Space', mic: 'default',
  silenceMs: 2300, mode: 'auto', resident: false };
const hold = { ...legacy, trigger: 'hold', shortcut: 'Mouse5', onlineTerms: true };

const framework = join(process.env.SystemRoot || '', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const compiler = join(framework, 'csc.exe');
test('原生按住听写在检查位置、录音、成稿及待写入阶段都能安全释放', {
  skip: process.platform !== 'win32' || !existsSync(compiler)
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-ptt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = promisify(execFile);
  const options = { cwd: fileURLToPath(new URL('../tools/speech/voice3/', import.meta.url)),
    windowsHide: true, timeout: 20000 };
  const exe = join(dir, 'test-ptt.exe');
  await run(compiler, ['/nologo', '/platform:x64', '/codepage:65001', '/utf8output',
    '/main:MoraiVoice.PushToTalk', '/out:' + exe,
    ...['PresentationFramework', 'PresentationCore', 'WindowsBase'].map(name =>
      '/r:' + join(framework, 'WPF', name + '.dll')), '/r:' + join(framework, 'System.Xaml.dll'),
    join('global', 'InputApp.cs'), join('global', 'Shortcut.cs'), join('qa', 'PushToTalk.cs')], options);
  // Do not register system-wide shortcuts in unattended test runs.
  const { stdout } = await run(exe, [], options);
  assert.match(stdout, /^PASS \d+ checks/);
});

test('桌面快捷键保留旧偏好，区分按住和点按，拒绝无效或危险按键', () => {
  assert.deepEqual(voicePreferences(legacy), { ...legacy, trigger: 'toggle', onlineTerms: false });
  for (const key of [...voiceShortcuts, 'Ctrl+Shift+K', 'Alt+2', 'Ctrl+Alt+Shift+F24', 'Ctrl+F', 'F10']) {
    assert.equal(voicePreferences({ ...hold, shortcut: key }).shortcut, key);
  }
  for (const key of ['Ctrl+Win+A', '', 'Ctrl+Alt', 'Alt+F4', 'Ctrl+F12', 'Space', 'Shift+Space', 'A',
    'Ctrl+Ctrl+K', 'F0', 'F25', 'Mouse1', 'Mouse6', 'Win', 'Meta', 'Ctrl+1\n', null, 4]) {
    assert.equal(isVoiceShortcut(key), false, String(key));
    assert.throws(() => voicePreferences({ ...legacy, shortcut: key }), /设置无效/);
  }
  for (const trigger of ['manual', true, 0, null, {}]) assert.throws(() => voicePreferences({ ...hold, trigger }));
  assert.equal(shortcutLabel('Mouse4'), '鼠标侧键 1');
  assert.equal(shortcutLabel('Mouse5'), '鼠标侧键 2');
  assert.equal(shortcutLabel('Ctrl+Space'), 'Ctrl+空格');
});

test('桌面录入只接收明确的物理按键组合，忽略输入法合成和长按重复', () => {
  for (const [e, key] of [
    [{ ctrlKey: true, shiftKey: true, code: 'KeyK' }, 'Ctrl+Shift+K'],
    [{ ctrlKey: true, altKey: true, code: 'Space' }, 'Ctrl+Alt+Space'],
    [{ ctrlKey: true, metaKey: true, code: 'MetaLeft' }, 'Ctrl+Win'],
    [{ ctrlKey: true, metaKey: true, code: 'ControlRight' }, 'Ctrl+Win'],
    [{ ctrlKey: true, metaKey: true, code: 'KeyD' }, ''],
    [{ altKey: true, code: 'Digit9' }, 'Alt+9'],
    [{ type: 'mousedown', button: 3 }, 'Mouse4'], [{ type: 'mousedown', button: 4 }, 'Mouse5'],
    [{ type: 'mousedown', button: 1 }, ''], [{ type: 'mousedown', button: 0 }, ''],
    [{ code: 'F8' }, 'F8'], [{ code: 'F8', repeat: true }, ''],
    [{ ctrlKey: true, code: 'KeyW', isComposing: true }, ''],
    [{ code: 'Enter' }, ''], [{ code: 'KeyA' }, ''], [{ code: 'Escape' }, '']
  ]) assert.equal(shortcutFromEvent(e), key);
});

async function integration(t) {
  const dir = await mkdtemp(join(tmpdir(), 'morai-voice-prefs-'));
  const prefs = join(dir, 'voice-input.json');
  await writeFile(prefs, JSON.stringify(legacy));
  const helper = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
  const logs = [], ops = [];
  function send(data) { helper.stdout.write(JSON.stringify(data) + '\n'); }
  let engine, supports = true;
  helper.stdin.setEncoding('utf8');
  helper.stdin.on('data', line => {
    const msg = JSON.parse(line);
    logs.push(msg);
    if (msg.op === 'configure') {
      queueMicrotask(() => send({ event: 'configured', request: msg.request, hold: supports && msg.trigger === 'hold',
        error: msg.shortcut === 'Alt+3' ? 'conflict' : '' }));
    }
    if (msg.op === 'quit') queueMicrotask(() => helper.emit('exit', 0));
  });
  const input = createVoiceInput({
    program: 'verified-model-runtime', helperProgram: 'bundled-input', directory: dir, publish() {},
    spawnHelper(name, args) {
      assert.equal(name, 'bundled-input');
      assert.deepEqual(args, ['--desktop']);
      return helper;
    },
    launch(name, emit) {
      assert.equal(name, 'verified-model-runtime');
      engine = emit;
      return { send(msg) { ops.push(msg); }, close() {} };
    }
  });
  t.after(async () => {
    await input.close();
    await rm(dir, { recursive: true, force: true });
  });
  await input.start();
  await setImmediate();
  assert.equal(input.snapshot().registered, true);
  engine({ event: 'ready', version: '3.0', llm: true, vad: true, asr: 'Vulkan0' });
  return { input, send, logs, ops, engine, stored: async () => JSON.parse(await readFile(prefs, 'utf8')),
    oldHelper() { supports = false; } };
}

test('按住和点按时停顿只更新初稿，松手保全尾音，只提交一次', async t => {
  const { input, send, engine, ops, logs, stored } = await integration(t);
  await input.save(hold);
  assert.deepEqual(await stored(), hold);
  send({ event: 'start', id: 51 });
  assert.equal(ops[0].op, 'begin');
  assert.equal(ops[0].auto, true);
  assert.equal(ops[0].onlineTerms, true);
  for (const size of [32000, 32000, 32000, 258]) send({ event: 'pcm', id: 51, data: Buffer.alloc(size, 4).toString('base64') });
  engine({ event: 'draft', id: 1, live: '初稿', stable: '' });
  engine({ event: 'endpoint', id: 1, audioMs: 3000 });
  assert(logs.some(x => x.id === 51 && x.event === 'draft'));
  assert(!logs.some(x => x.event === 'endpoint'));
  assert(!ops.some(x => x.op === 'finish'));
  send({ event: 'finish', id: 51, bytes: 96258 });
  send({ event: 'finish', id: 51, bytes: 96258 });
  assert.equal(ops.filter(x => x.op === 'finish').length, 1);
  assert.equal(ops.at(-1).bytes, 96258);
  const counts = { searched: 1, cached: 0, corrected: 1, unconfirmed: 0, ms: 230 };
  engine({ event: 'done', id: 1, text: '成稿', termCheck: { ...counts, query: '不可外传' } });
  assert.deepEqual(input.snapshot().worker.termCheck, counts);
  assert(!JSON.stringify(logs).includes('不可外传'));
  engine({ event: 'done', id: 1, text: '重复结果' });
  assert.deepEqual(logs.filter(x => x.event === 'done').map(x => x.text), ['成稿']);
  await input.save({ ...legacy, trigger: 'toggle' });
  assert.equal(logs.findLast(msg => msg.op === 'configure').silenceMs, 0);
  send({ event: 'start', id: 52 });
  assert.equal(ops.at(-1).auto, true);
  assert.equal(ops.at(-1).onlineTerms, undefined);
  engine({ event: 'draft', id: 2, live: '明天上午开会' });
  engine({ event: 'endpoint', id: 2, audioMs: 0 });
  assert(!logs.some(x => x.event === 'endpoint'));
  assert(logs.some(x => x.id === 52 && x.event === 'draft' && x.stable === '明天上午开会。'));
  send({ event: 'cancel', id: 52 });
  assert.equal(ops.at(-1).op, 'abort');
  engine({ event: 'done', id: 2, text: '已取消' });
  assert.equal(logs.filter(x => x.event === 'done').length, 1);
});

test('按键冲突、听写中改键、旧组件不支持按住时均保留原设置', async t => {
  const { input, send, stored, oldHelper } = await integration(t);
  const prior = input.snapshot();
  await assert.rejects(input.save({ ...hold, shortcut: 'Alt+3' }), /占用/);
  assert.deepEqual(input.snapshot(), prior);
  send({ event: 'status', status: 'checking' });
  await assert.rejects(input.save(hold), /完成或取消/);
  send({ event: 'status', status: 'idle' });
  oldHelper();
  await assert.rejects(input.save(hold), /版本过旧/);
  assert.deepEqual(input.snapshot(), prior);
  assert.deepEqual(await stored(), legacy);
});
