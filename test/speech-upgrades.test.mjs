import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { serialDecode } from '../lib/speech-refine.mjs';
import { createGpuRefiner } from '../lib/speech-gpu.mjs';
import { normalizeSpeechConfig, publicSpeechConfig } from '../lib/speech-config.mjs';
import { activeVendor, createVendorPass, openVendorUtterance, vendorProtocol } from '../lib/speech-vendors.mjs';
import { phoneVerification } from '../lib/speech-phone.mjs';
import { choosePhoneModel, listenOnPhone } from '../public/phone-speech.js';
import { stableSpeechPreview } from '../public/voice.js';
import { repairPauseText, shouldStartNewParagraph } from '../public/speech-format.js';
import { compareTargets, scoreDetails, voiceOnsetMs } from '../tools/speech-benchmark.mjs';

test('自动选取 X-ASR 且保留手动模型和旧手机兼容', () => {
  const status = { models: ['zipformer', 'paraformer', 'xasr160', 'xasr480'].map(id => ({ id, installed: true })) };
  assert.equal(choosePhoneModel(status, 'auto', 'balanced'), 'xasr480');
  assert.equal(choosePhoneModel(status, 'auto', 'fast'), 'xasr160');
  assert.equal(choosePhoneModel(status, 'auto', 'enhanced'), 'xasr480');
  assert.equal(choosePhoneModel(status, 'zipformer', 'paired'), 'zipformer');
  status.models.splice(2);
  assert.equal(choosePhoneModel(status, 'auto', 'paired'), 'paraformer');
});

test('同一个精修引擎按顺序处理并发请求，取消和失败均不阻断后续句子', async () => {
  const calls = [], stale = new AbortController();
  const run = serialDecode(async ([id]) => {
    calls.push(id);
    await new Promise(resolve => setImmediate(resolve));
    if (id === 2) throw Error('decode');
    return String(id);
  });
  const first = run([1]), second = run([2]).catch(e => e.message), third = run([3], [], stale.signal), fourth = run([4]);
  stale.abort();
  assert.equal(run.busy(), true);
  assert.deepEqual(await Promise.all([first, second, third, fourth]), ['1', 'decode', '', '4']);
  assert.deepEqual(calls, [1, 2, 4]);
  assert.equal(run.busy(), false);
  await assert.rejects(run({ length: 16000 * 145 }), /队列/);
});

test('精修调度优先处理即将到期的手机段落，同时避免桌面任务饥饿', async () => {
  let release;
  const calls = [];
  const run = serialDecode(async ([id]) => {
    calls.push(id);
    if (id === 1) await new Promise(ok => { release = ok; });
    return String(id);
  }, () => 100);
  const deadline = value => ({ deadline: value });
  const jobs = [run([1]), run([2]), run([3], [], null, deadline(1200)),
    run([4], [], null, deadline(800)), run([5], [], null, deadline(1600))];
  release();
  assert.deepEqual(await Promise.all(jobs), ['1', '2', '3', '4', '5']);
  assert.deepEqual(calls, [1, 4, 3, 2, 5]);
});

test('原生推理尚未返回时释放过期的排队语音，恢复后不再重算',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let clock=0,release;
  const calls=[];
  const run=serialDecode(async ([id])=>{
    calls.push(id);
    if(id===1)await new Promise(ok=>{release=ok;});
    return '完成';
  },()=>clock);
  const first=run([1]),info={deadline:5200};
  const second=run([2],[],null,info);
  clock=4550;
  t.mock.timers.tick(clock);
  assert.equal(await second,'');
  assert.equal(info.skipped,true);
  assert.equal(info.queueMs,4550);
  release();
  await first;
  await run([3]);
  assert.deepEqual(calls,[1,3]);
});

test('取消迅速释放队列，跳过预计无法按时完成的积压精修', async () => {
  let release, time = 0;
  const data = new Float32Array(10 * 16000);
  const run = serialDecode(async () => {
    if (!time) await new Promise(ok => { release = ok; });
    return '完成';
  }, () => time);
  const first = run(data), control = new AbortController();
  const cancelled = run(data, [], control.signal);
  control.abort();
  assert.equal(await cancelled, '');
  const info = { deadline: 3000 };
  const late = assert.rejects(run(data, [], null, info), /时间不足/);
  time = 2500;
  release();
  await Promise.all([first, late]);
  assert.equal(info.queueMs, 2500);
  assert.equal(info.skipped, true);
  assert.equal(await run(data), '完成');
});

test('CUDA 进程复用、热词传递、失效后本地回退', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-gpu-test-'));
  const old = process.env.MORAI_ASR_GPU_DIR;
  process.env.MORAI_ASR_GPU_DIR = dir;
  t.after(() => {
    if (old === undefined) delete process.env.MORAI_ASR_GPU_DIR;
    else process.env.MORAI_ASR_GPU_DIR = old;
    rmSync(dir, { recursive: true, force: true });
  });
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new PassThrough(), kill() {} });
  const audio = new Float32Array([0.25, 0, -0.25]);
  let launches = 0;
  const gpu = createGpuRefiner(dir, { installed: () => true, decode: () => 'CPU' }, (_, args, opts) => {
    launches++;
    assert.equal(opts.env.HF_HUB_OFFLINE, '1');
    assert.ok(args.includes('-I'));
    return child;
  });
  assert.equal(await gpu.decode(audio), 'CPU');
  for (const file of ['model/config.json', process.platform === 'win32' ? 'venv/Scripts/python.exe' : 'venv/bin/python']) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), '');
  }
  const warm = gpu.ensure();
  assert.equal(gpu.status().state, 'warming');
  child.stdout.write('MORAI {"device":"Mock CUDA"}\n');
  assert.equal(await warm, true);
  child.stdin.on('data', packet => {
    const payload = JSON.parse(packet);
    assert.equal(Buffer.from(payload.pcm, 'base64').length, 12);
    assert.deepEqual(payload.hotwords, ['WebSocket']);
    child.stdout.write('MORAI {"text":"GPU"}\n');
  });
  assert.equal(await gpu.decode(audio, ['WebSocket']), 'GPU');
  assert.equal(launches, 1);
  child.emit('exit', 1);
  assert.equal(await gpu.decode(audio), 'CPU');
  assert.equal(gpu.status().state, 'fallback');
  gpu.release();
});

function frame(id, ...data) {
  const bytes = Buffer.alloc(4 + data.length);
  bytes.writeUInt32LE(id);
  bytes.set(data, 4);
  return bytes;
}

test('手机连续上行在停顿前开始解码，迟到的复核仍对应原片段，丢弃空段', async () => {
  const received = [], output = [];
  let n = 0, unblock;
  const first = new Promise(resolve => { unblock = resolve; });
  const create = () => {
    const id = ++n;
    return {
      pushPcm16: b => received.push([id, ...b]),
      finish: () => [{ type: 'replace', text: '草稿' }],
      refine: () => id === 1 ? first : '第二句',
      acousticCheck: () => '核对' + id, close() {}
    };
  };
  const pipe = phoneVerification(create(), create, event => output.push(event), () => true);
  await pipe.push(frame(1, 25, 6));
  assert.deepEqual(received, [[1, 25, 6]]);
  for (const packet of [frame(1), frame(2, 1, 2), frame(2), frame(3, 1, 2), frame(3, 0)]) await pipe.push(packet);
  unblock('第一句');
  await pipe.finish();
  assert.deepEqual(output.map(e => [e.frame, e.text]), [[2, '第二句'], [1, '第一句']]);
  pipe.close();
  const invalid = phoneVerification(create(), create, () => {}, () => true);
  await assert.rejects(invalid.push(frame(2, 2, 1)), /失效/);
  invalid.close();
});

test('确认口误只改动相邻句，保留代码、否定、关键数字和用户选择', () => {
  assert.equal(repairPauseText('把发送按钮颜色改为蓝色。\n不对，改为绿色。'), '把发送按钮颜色改为绿色。');
  assert.equal(repairPauseText('我希望安卓端。我希望手机端和电脑端保持一致。'), '我希望手机端和电脑端保持一致。');
  assert.equal(repairPauseText('看看接下来。\n应该怎么说。'), '看看接下来应该怎么说。');
  assert.equal(repairPauseText('等待时间设为 45。\n秒。'), '等待时间设为 45 秒。');
  assert.equal(shouldStartNewParagraph('应该怎么说', { hasPrevious: true, previousText: '看看接下来。', pauseGapMs: 4000 }), false);
  for (const input of ['不要把按钮颜色改为蓝色。不对，改成绿色。', '把端口改为 1808。不对，改为 18081。',
    '“颜色设置为蓝色。不对，改为绿色。”', '禁止推送。先不要执行。']) assert.equal(repairPauseText(input), input);
  const unchanged = '把按钮颜色改为蓝色。\n不对，改成绿色。';
  assert.equal(repairPauseText(unchanged, { autoClean: false }), unchanged);
  const stable = stableSpeechPreview();
  assert.equal(stable('先检查连接状态'), '先检查连接状态');
  assert.equal(stable('先'), null);
  assert.equal(stable('先检查连接状态吧'), '先检查连接状态吧');
});

const vendorKeys = {
  aliyun: { workspace: 'ws-demo', key: 'test-key-one' },
  tencent: { secretId: 'testIdentifier', appId: '12345678', key: 'test-key-two' },
  doubao: { key: 'test-key-three' }
};
test('纯本地禁用云复核，密钥按服务隔离且不回显，对比工具须单独授权', () => {
  const cfg = normalizeSpeechConfig({ mode: 'local-stream', vendorKeys, localOnly: false, refineMode: 'aliyun' });
  assert.equal(activeVendor(cfg), 'aliyun');
  assert.deepEqual(normalizeSpeechConfig({ vendorKeys: { tencent: { key: '' } } }, cfg).vendorKeys, vendorKeys);
  assert.doesNotMatch(JSON.stringify(publicSpeechConfig(cfg)), /test-key|testIdentifier|ws-demo|12345678/);
  assert.equal(activeVendor(normalizeSpeechConfig({ localOnly: true }, cfg)), '');
  assert.equal(activeVendor(normalizeSpeechConfig({ mode: 'disabled' }, cfg)), '');
  assert.throws(() => normalizeSpeechConfig({ vendorKeys: { aliyun: { workspace: 'other.com/path' } } }, cfg));
  assert.throws(() => normalizeSpeechConfig({ vendorKeys: { aliyun: { clear: true } } }, cfg));
  const local = { installedExtras: ['qwen3'] };
  assert.deepEqual(compareTargets([], cfg, local), ['off']);
  assert.throws(() => compareTargets(['--vendors=aliyun'], cfg, local));
  const args = ['--compare', '--vendors=aliyun,tencent,doubao', '--allow-upload'];
  assert.throws(() => compareTargets(args, { ...cfg, localOnly: true }, local));
  assert.deepEqual(compareTargets(args, cfg, local), ['off', 'qwen3', 'aliyun', 'tencent', 'doubao']);
  const audio = Buffer.alloc(640 * 5);
  audio.fill(30, 640 * 3);
  assert.equal(voiceOnsetMs(audio), 60);
  assert.equal(scoreDetails('不要修改端口 18081', '修改端口 1808').numbersMatch, false);
  assert.equal(scoreDetails('不要修改端口 18081', '修改端口 1808').negativesMatch, false);
});

test('腾讯签名和稳态分句、豆包二进制尾包、阿里云输入法确认事件', () => {
  const tx = vendorProtocol('tencent', vendorKeys.tencent);
  const [content, signature] = tx.url.slice(6).split('&signature=');
  assert.equal(createHmac('sha1', vendorKeys.tencent.key).update(content).digest('base64'), decodeURIComponent(signature));
  assert.match(content, /engine_model_type=Hy-ASR/);
  const txMsg = slice_type => JSON.stringify({ code: 0, result: { index: 0, slice_type, voice_text_str: '测试' } });
  assert.equal(tx.receive(txMsg(1)).text, '');
  assert.equal(tx.receive(txMsg(2)).text, '测试');
  assert.equal(tx.receive('{"code":0,"final":1}').done, true);
  const doubao = vendorProtocol('doubao', vendorKeys.doubao);
  assert.equal(JSON.parse(doubao.start.subarray(8)).request.enable_nonstream, true);
  assert.equal(doubao.end[1], 0x22);
  const data = gzipSync(JSON.stringify({ result: { text: '云端返回' } }));
  const header = Buffer.from([17, 0x93, 17, 0, 255, 255, 255, 255, 0, 0, 0, 0]);
  header.writeUInt32BE(data.length, 8);
  assert.deepEqual(doubao.receive(Buffer.concat([header, data])), { text: '云端返回', done: true });
  assert.throws(() => doubao.receive(Buffer.alloc(4)));
  const ali = vendorProtocol('aliyun', vendorKeys.aliyun, true);
  const task = JSON.parse(ali.start);
  assert.equal(task.payload.parameters.vad_model, 'near_meeting_16k');
  assert.equal(task.header.task_id, JSON.parse(ali.end).header.task_id);
  assert.throws(() => ali.receive('{"header":{"event":"task-failed"}}'));
});

test('云复核等待握手和全部尾包，不外传文本，撤销后停止发送', async () => {
  let ws, valid = true;
  class Fake extends EventEmitter {
    sent = [];
    readyState = 1;
    constructor() { super(); ws = this; }
    send(data) { this.sent.push(data); }
    close() { this.emit('close'); }
    terminate() { this.close(); }
    respond(event, sentence) {
      this.emit('message', Buffer.from(JSON.stringify({ header: { event }, payload: { output: { sentence } } })));
    }
  }
  const open = () => openVendorUtterance('aliyun', vendorKeys.aliyun, { valid: () => valid, Socket: Fake });
  const session = open();
  ws.emit('open');
  session.push(Buffer.alloc(3200));
  const result = session.finish();
  assert.equal(ws.sent.length, 1);
  ws.respond('task-started');
  assert.equal(ws.sent[1].length, 3200);
  assert.equal(JSON.parse(ws.sent[2]).header.action, 'finish-task');
  ws.respond('result-generated', { sentence_id: 1, text: '不要', sentence_end: false });
  ws.respond('result-generated', { sentence_id: 1, text: '不要推送。', sentence_end: true });
  ws.respond('task-finished');
  assert.equal(await result, '不要推送。');
  const stale = open();
  ws.emit('open');
  valid = false;
  stale.push(Buffer.alloc(6400));
  assert.equal(await stale.finish(), '');
  assert.equal(ws.sent.length, 1);
});

test('没有语音不创建云任务，按句处理失败，原始音频保留到复核结束', async () => {
  let bytes = 0, sessions = 0, published;
  const pass = createVendorPass(() => {
    sessions++;
    return { push(pcm) { bytes += pcm.length; }, cancel() {}, finish: async () => sessions === 1 ? '原文' : '' };
  }, (index, words, samples) => { published = [index, words[0], samples.length]; });
  pass.push(new Float32Array(512), 0, false);
  assert.equal(sessions, 0);
  pass.push(new Float32Array(640), 0, true);
  assert.equal(bytes, 2304);
  pass.commit(true);
  pass.push(new Float32Array(320), 0, true);
  pass.commit(true);
  assert.deepEqual(await pass.finish(), [['原文'], null]);
  assert.deepEqual(published, [0, '原文', 1152]);
  assert.equal(pass.degraded(), true);
  pass.cancel();
});

test('安卓一次录音只开一个连接，刚说话就上传，断开时保留手机文字', async t => {
  const previous = { WebSocket: globalThis.WebSocket, location: globalThis.location };
  t.after(() => { Object.assign(globalThis, previous); });
  let sockets = 0, ws;
  globalThis.location = { protocol: 'https:', host: 'paired.example' };
  globalThis.WebSocket = class extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor(url) {
      super();
      assert.match(url, /phone=1/);
      sockets++;
      ws = this;
    }
    send(msg) { this.sent.push(msg); }
    close() {}
    reply(data) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })); }
  };
  const android = { async listenLocal(options, emit) {
    assert.equal(options.livePcm, true);
    assert.equal(options.focus, 'strong');
    ws.reply({ type: 'ready', phone: true, heartbeat: true });
    for (let frame = 1; frame <= 2; frame++) {
      emit({ type: 'pcm', frame, audio: 'AAE=' });
      assert.equal(new DataView(ws.sent.at(-1)).getUint32(0, true), frame);
      emit({ type: 'final', frame, text: '测试第' + frame + '句。', quiet: 768 });
      assert.equal(ws.sent.at(-1).byteLength, 4);
    }
    ws.dispatchEvent(new Event('close'));
  } };
  const messages = [];
  await listenOnPhone(android, { mode: 'paired', focus: 'strong', share: true, livePcm: true, canShare: () => true },
    { controller: new AbortController() }, {}, e => messages.push(e));
  assert.equal(sockets, 1);
  assert.equal(messages.at(-1).degraded, true);
  assert.equal(messages.at(-1).original, '测试第1句。测试第2句。');
});
