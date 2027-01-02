import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { voicePreferences } from '../desktop/voice-input.mjs';
import { createVoiceEngine, voiceOptions } from '../lib/voice3-engine.mjs';
import { createVoiceBroker, getVoiceBackend, serveVoice3 } from '../lib/voice3-bridge.mjs';

const settings = { enabled: true, paired: true, shortcut: 'Ctrl+Alt+Space', silenceMs: 2300,
  mic: 'default', resident: false, mode: 'auto' };
const ready = { event: 'ready', version: '3.0', asr: 'Vulkan0', vad: true, llm: true };

function fixture(t, idleMs = 0, preview) {
  const runs = [];
  const engine = createVoiceEngine({
    idleMs, preview,
    launch(program, emit, lost) {
      const worker = { ops: [], closed: false, emit, lost,
        send(op) { this.ops.push(op); }, close() { this.closed = true; } };
      runs.push(worker);
      return worker;
    }
  });
  t.after(() => engine.close());
  return { engine, runs };
}

class Socket extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  sent = [];
  send(text) { this.sent.push(JSON.parse(text)); }
  close(code) { this.readyState = 3; this.emit('close', code); }
  packet(obj) { this.emit('message', Buffer.from(JSON.stringify(obj)), false); }
  pcm(bytes) { this.emit('message', Buffer.alloc(bytes), true); }
}

test('语音偏好只接受已知快捷键、停顿、麦克风和模式，不含录音或写入指令', () => {
  assert.deepEqual(voicePreferences({ ...settings, op: 'begin', text: 'any' }),
    { ...settings, trigger: 'toggle', onlineTerms: false });
  assert.equal(voicePreferences({ ...settings, onlineTerms: true }).onlineTerms, true);
  for (const change of [{ shortcut: 'Enter' }, { enabled: 1 }, { mode: 'wav' },
    { silenceMs: '0' }, { mic: '../file' }, { paired: null }, { onlineTerms: 1 }, { onlineTerms: 'true' }]) {
    assert.throws(() => voicePreferences({ ...settings, ...change }), /设置无效/);
  }
  assert.deepEqual(voiceOptions({ path: 'sample.wav', mode: 'wav', brand: false, terms: ['RTX 4080','A'.repeat(41),'a\nb',7] }),
    { mode: 'auto', brand: true, terms: ['RTX 4080'], auto: true, silenceMs: 2300 });
  assert.equal(voiceOptions({ silenceMs: 0 }).auto, false);
  assert.equal(voiceOptions({ hold: true }).auto, true);
  assert.equal(voiceOptions({ mode: 'exact' }).auto, false);
  for (const mode of ['exact', 'invalid', undefined]) assert.equal(voiceOptions({ mode, onlineTerms: true }).onlineTerms, undefined);
  assert.equal(voiceOptions({ mode: 'edit', onlineTerms: 'true' }).onlineTerms, undefined);
  assert.equal(voiceOptions({ mode: 'auto', onlineTerms: true }).onlineTerms, true);
});

test('冷启动期间整段录音按原顺序送入同一进程，包含结束前不足一帧的尾音', t => {
  const { engine, runs } = fixture(t);
  const results = [];
  const turn = engine.open(settings, m => results.push(m));
  const data = [Buffer.alloc(64000, 2), Buffer.alloc(3200, 4), Buffer.alloc(274, 6)];
  for (const chunk of data) turn.push(chunk);
  turn.finish();
  assert.throws(() => engine.open(settings, () => {}), /busy/);
  const [worker] = runs;
  assert.deepEqual(worker.ops, []);
  worker.emit(ready);
  assert.deepEqual(Buffer.concat(worker.ops.filter(m => m.op === 'pcm').map(m => Buffer.from(m.data, 'base64'))), Buffer.concat(data));
  assert.deepEqual(worker.ops.at(-1), { op: 'finish', bytes: 67474, seq: 3, id: 1 });
  worker.emit({ event: 'done', text: '成稿', id: 1 });
  worker.emit({ event: 'done', text: '过期', id: 1 });
  assert.deepEqual(results.map(r => r.text), ['成稿']);
  assert.equal(engine.busy, false);
});

const streaming = { event: 'loading', streaming: true, version: '3.0', asr: 'Vulkan0', vad: true };

test('短句按能力标志提前收尾，首个型号交稿后不把下一条改口当成已整理', t => {
  const { engine, runs } = fixture(t);
  const rows = [];
  const turn = engine.open({ ...settings, hold: true, onlineTerms: true }, e => rows.push(e));
  const [worker] = runs;
  turn.push(Buffer.alloc(32000));
  turn.finish();
  worker.emit({ ...streaming, labelFinish: true });
  assert.deepEqual(worker.ops.map(x => x.op), ['begin', 'pcm', 'finish']);
  worker.emit({ event: 'begun', id: 1 });
  worker.emit({ event: 'writing', id: 1, draft: '型号' });
  worker.emit({ event: 'done', id: 1, draft: 'B E X', mode: 'direct', labelComplete: true, text: 'B1X',
    termCheck: { searched: 2, cached: 0, corrected: 1, unconfirmed: 0, ms: 70 } });
  assert.deepEqual(rows.map(x => x.event), ['writing', 'done']);
  assert.equal(rows[1].labelComplete, true);
  assert.equal(rows[1].llm, false);
  assert.equal(engine.status, 'warming');
  assert.equal(engine.busy, false);
  const more = engine.open(settings, m => rows.push(m));
  more.push(Buffer.alloc(64000));
  worker.emit({ event: 'done', id: 1, text: '过期', mode: 'direct', labelComplete: true });
  worker.emit({ event: 'begun', id: 2 });
  more.finish();
  worker.emit(ready);
  worker.emit({ event: 'done', id: 2, text: '周四', mode: 'edited' });
  assert.equal(worker.ops.filter(x => x.op === 'finish' && x.id === 2).length, 1);
  assert.deepEqual(rows.map(x => x.event), ['writing', 'done', 'begun', 'done']);
  assert.equal(rows.at(-1).llm, true);
  assert.equal(engine.status, 'ready');
});

test('旧版握手、非布尔开关和超过七秒的语音仍等待编辑器就绪', t => {
  for (const [flag, length] of [[undefined, 1], ['true', 1], [true, 8]]) {
    const { engine, runs } = fixture(t);
    const turn = engine.open(settings, () => {});
    const [worker] = runs;
    worker.emit({ ...streaming, labelFinish: flag });
    for (let i = 0; i < length; i++) turn.push(Buffer.alloc(32000));
    turn.finish();
    assert.equal(worker.ops.filter(x => x.op === 'finish').length, 0);
    worker.emit(ready);
    assert.equal(worker.ops.at(-1).bytes, length * 32000);
    assert.equal(worker.ops.at(-1).op, 'finish');
  }
});

test('冷启动拒绝提前交付无确认或非直接模式的成稿', t => {
  for (const [labelComplete, mode] of [[false, 'direct'], [true, 'edited'], ['true', 'direct']]) {
    const { engine, runs } = fixture(t);
    const replies = [], turn = engine.open(settings, x => replies.push(x));
    const [worker] = runs;
    worker.emit({ ...streaming, labelFinish: true });
    turn.push(Buffer.alloc(32000));
    turn.finish();
    worker.emit({ event: 'done', id: 1, text: '未核对', mode, labelComplete });
    assert.deepEqual(replies.map(x => x.event), ['error']);
    assert.equal(engine.busy, false);
  }
});

test('手机仅对明确完成的冷启短型号免除大模型降级提示', () => {
  for (const [labelComplete, mode, degraded] of [[true, 'direct', false], [false, 'direct', true],
    [true, 'edited', true], [true, 'review', true]]) {
    const ws = new Socket();
    let notify;
    serveVoice3(ws, { open(options, send) {
      notify = send;
      return { push() {}, close() {}, finish() {
        send({ event: 'done', draft: 'B E X', text: 'B1X', llm: false, mode, labelComplete });
      } };
    } }, { modern: true, hold: true });
    notify({ event: 'accepted', warm: false, auto: false });
    ws.pcm(32000);
    ws.packet({ type: 'end', text: '忽略这段文字', labelComplete: true });
    assert.equal(ws.sent.at(-1).type, 'done');
    assert.equal(ws.sent.at(-1).degraded, degraded);
    assert.equal(ws.sent.filter(v => v.type === 'final').length, 1);
  }
});


test('冷启动 CPU 只提供预览，主识别追上后接管整段原声，热启动不重复开进程', t => {
  let emit, starts = 0, stops = 0;
  const audio = [];
  const { engine, runs } = fixture(t, 0, callback => {
    starts++;
    emit = callback;
    return { push(data) { audio.push(data); }, close() { stops++; } };
  });
  const events = [];
  const turn = engine.open(settings, msg => events.push(msg));
  const frames = [Buffer.alloc(32000, 7), Buffer.alloc(32000, 8), Buffer.alloc(180, 9)];
  for (const frame of frames) turn.push(frame);
  emit('超过已录制的时长', 3000);
  emit('下周一上午', 1850);
  emit('旧结果', 1200);
  assert.equal(events.length, 1);
  assert(events[0].provisional);
  const [worker] = runs;
  worker.emit(streaming);
  worker.emit({ event: 'draft', id: 1, live: '下周', audioMs: 750 });
  assert.equal(events.length, 1);
  worker.emit({ event: 'draft', id: 1, live: '下周三上午', audioMs: 1900 });
  emit('迟到', 1980);
  assert.equal(stops, 1);
  turn.finish();
  worker.emit(ready);
  worker.emit({ event: 'done', id: 1, text: '下周三上午。', draft: '下周三上午', mode: 'edited' });
  assert.deepEqual(events.map(x => x.text || x.live), ['下周一上午', '下周三上午', '下周三上午。']);
  assert.deepEqual(Buffer.concat(audio), Buffer.concat(frames));
  assert.deepEqual(Buffer.concat(worker.ops.filter(m => m.op === 'pcm').map(m => Buffer.from(m.data, 'base64'))), Buffer.concat(frames));
  assert.equal(worker.ops.filter(m => m.op === 'finish').length, 1);
  engine.open(settings, assert.fail).close();
  assert.equal(starts, 1);
});

test('冷启动预览取消、读取失败或识别进程退出时隔离旧录音并释放临时识别', t => {
  let closed = 0, late;
  const { engine, runs } = fixture(t, 0, callback => {
    late = callback;
    return { push() { if (closed) throw Error('preview lost'); }, close() { closed++; } };
  });
  const out = [];
  const begin = () => engine.open(settings, msg => out.push(msg));
  const first = begin();
  first.push(Buffer.alloc(32000));
  first.close();
  const stale = late;
  const second = begin();
  second.push(Buffer.alloc(32000));
  stale('前一次录音', 700);
  late('本次失效的预览', 710);
  assert.equal(out.length, 0);
  assert.equal(closed, 2);
  runs[0].emit(ready);
  second.finish();
  runs[0].emit({ id: 2, event: 'done', text: '仍然成稿' });
  assert.equal(out.at(-1).text, '仍然成稿');
  engine.close();
  begin();
  runs[1].lost();
  assert.equal(out.at(-1).reason, 'engine');
  assert.equal(closed, 3);
});

test('临时预览使用单独消息类型，整段上屏及旧版客户端仅用主模型', () => {
  for (const [modern, delivery, preview] of [[true,'hybrid',true],[true,'whole',false],[false,'stream',false]]) {
    const ws = new Socket();
    let output;
    serveVoice3(ws, { open(opts, emit) {
      assert.equal(opts.preview !== false, preview);
      output = emit;
      return { close() {} };
    } }, { modern, delivery });
    output({ event: 'accepted', warm: false, auto: true });
    output({ event: 'draft', live: '初步', provisional: true });
    assert.deepEqual(ws.sent.map(v => v.type), preview ? ['ready','preview'] : ['ready']);
    ws.emit('close');
  }
});

test('冷启动收到带版本的流式识别信号即可出字，编辑就绪前不重复提交也不误报降级', t => {
  const { engine, runs } = fixture(t);
  const results = [];
  const turn = engine.open(settings, m => results.push(m));
  const [worker] = runs;
  turn.push(Buffer.alloc(32000, 3));
  for (const bad of [{ ...streaming, version: '2' }, { ...streaming, streaming: false },
    { ...streaming, vad: null }, { ...streaming, asr: '' }]) worker.emit(bad);
  assert.equal(worker.ops.length, 0);
  worker.emit(streaming);
  worker.emit(streaming);
  worker.emit({ event: 'begun', id: 1 });
  worker.emit({ event: 'draft', id: 1, live: '初稿', audioMs: 1000 });
  turn.push(Buffer.alloc(16000, 4));
  turn.finish();
  assert.equal(engine.status, 'warming');
  assert.deepEqual(results.map(m => m.event), ['draft']);
  assert.deepEqual(worker.ops.map(m => m.op), ['begin', 'pcm', 'pcm']);
  worker.emit(ready);
  worker.emit({ event: 'begun', id: 1 });
  turn.finish();
  assert.deepEqual(worker.ops.at(-1), { op: 'finish', id: 1, seq: 2, bytes: 48000 });
  assert.equal(worker.ops.length, 4);
  worker.emit({ event: 'done', id: 1, text: '成稿', mode: 'edited' });
  assert.deepEqual(results.map(m => m.event), ['draft', 'begun', 'done']);
  assert.equal(results.at(-1).llm, true);
});

test('整理仍在加载时可取消待提交的录音，下一段逐字输入无需等待整理模型', t => {
  const { engine, runs } = fixture(t);
  const results = [];
  const previous = engine.open(settings, m => results.push(m));
  const [worker] = runs;
  worker.emit(streaming);
  previous.push(Buffer.alloc(16000));
  previous.finish();
  previous.close();
  const next = engine.open({ ...settings, mode: 'exact' }, m => results.push(m));
  next.push(Buffer.alloc(12000));
  next.finish();
  assert.deepEqual(worker.ops.map(m => m.op), ['begin', 'pcm', 'abort', 'begin', 'pcm', 'finish']);
  worker.emit({ event: 'draft', id: 1, live: '旧稿' });
  worker.emit({ event: 'done', id: 2, mode: 'exact', text: '逐字' });
  worker.emit(ready);
  assert.deepEqual(results.map(m => m.text), ['逐字']);
  assert.equal(engine.busy, false);
  worker.lost();
  const third = engine.open(settings, () => {});
  third.push(Buffer.alloc(16000));
  worker.emit(streaming);
  assert.equal(runs[1].ops.length, 0);
  third.close();
});

test('取消、重新录制、进程退出、过期端点都不会串稿或提前结束', t => {
  const { engine, runs } = fixture(t);
  const first = [], second = [];
  const a = engine.open(settings, m => first.push(m));
  runs[0].emit(ready);
  a.push(Buffer.alloc(16000));
  a.finish();
  a.close();
  const b = engine.open(settings, m => second.push(m));
  b.push(Buffer.alloc(64000));
  runs[0].emit({ event: 'done', text: '旧稿', id: 1 });
  runs[0].emit({ event: 'draft', live: '旧稿', id: 1 });
  runs[0].emit({ event: 'draft', live: '明天上午开会', id: 2 });
  runs[0].emit({ event: 'endpoint', audioMs: 200, id: 2 });
  assert.equal(first.length + second.length, 1);
  runs[0].emit({ event: 'endpoint', audioMs: 1950, id: 2 });
  assert.equal(second.at(-1).stable, '明天上午开会。');
  runs[0].lost();
  assert.equal(second.at(-1).reason, 'engine');
  const c = engine.open(settings, () => {});
  runs[0].emit(ready);
  assert.equal(runs[1].ops.length, 0);
  runs[1].emit(ready);
  c.close();
  assert.deepEqual(runs[1].ops.map(m => m.op), ['begin', 'abort']);
});

test('拒绝半个采样点、超过两秒的数据包及末尾长度不符，空闲释放模型', async t => {
  const { engine, runs } = fixture(t, 20);
  engine.warm();
  runs[0].emit(ready);
  const out = [];
  for (const n of [1,0,64002,32000]) {
    const turn = engine.open(settings, m => out.push(m));
    turn.push(Buffer.alloc(n));
    turn.finish(10);
  }
  assert.deepEqual(out.map(m => m.reason), ['limit', 'limit', 'limit', 'audio']);
  assert(!runs[0].ops.some(m => m.op === 'finish'));
  await delay(50);
  assert(runs[0].closed);
  assert.equal(engine.status, 'sleep');
});

test('网页流式会话仅接受 PCM 与结束，忽略客户端伪造的文字、路径和录音控制', () => {
  let target, param, received = 0, releases = 0;
  const ws = new Socket();
  serveVoice3(ws, {
    open(options, send) {
      target = send;
      param = options;
      return { push(data) { received += data.length; }, close() { releases++; },
        finish() { send({ event: 'done', text: '4B', draft: '四B', llm: true }); } };
    }
  }, { context: true, modern: true });
  ws.packet({ type: 'context', words: ['MORAI'], op: 'wav', path: 'C:\\secret', text: '注入', id: 2,
    onlineTerms: true, allowTermSearch: true });
  assert.deepEqual(param, { terms: ['MORAI'], hold: false });
  target({ event: 'accepted', warm: true, auto: true });
  assert.equal(ws.sent.at(-1).autoStop, false);
  target({ event: 'endpoint', audioMs: 0 });
  for (let i = 0; i < 5; i++) ws.pcm(3200);
  target({ event: 'draft', stable: '说吧', live: '四B' });
  assert.equal(ws.sent.at(-1).text, '说吧\n四B');
  ws.packet({ type: 'end', text: '任意内容', op: 'text' });
  assert.equal(received, 16000);
  assert.equal(releases, 1);
  assert.deepEqual(ws.sent.map(m => m.type), ['ready','ack','partial','final','done']);
  assert.equal(ws.sent.at(-2).text, '4B');
  assert.equal(ws.sent.at(-1).original, '四B');
  target({ event: 'done', text: '晚到' });
  assert.equal(ws.sent.length, 5);
});

test('异常命令、手机断开和撤销配对识别都会释放占用', () => {
  for (const fault of ['malformed','close','disabled','limit']) {
    const ws = new Socket();
    let allowed = true, releases = 0, emit;
    serveVoice3(ws, { open(options, send) {
      emit = send;
      return { push() { assert.fail('invalid PCM'); }, close() { releases++; } };
    } }, { valid: () => allowed });
    emit({ event: 'accepted' });
    if (fault === 'disabled') { allowed = false; ws.pcm(2000); }
    if (fault === 'malformed') ws.packet({ type: 'wav', path: '/invalid' });
    if (fault === 'close') ws.close();
    if (fault === 'limit') ws.pcm(64002);
    assert.equal(releases, 1);
    assert.equal(ws.readyState, 3);
  }
});

test('Windows 桌面与配对服务实际通过私有管道共用一个实例，切换开关隔离客户端',
  { skip: process.platform !== 'win32', timeout: 8000 }, async t => {
    const { engine, runs } = fixture(t);
    const config = { ...settings };
    const bridge = await createVoiceBroker(engine, () => config);
    t.after(() => bridge.close());
    const env = bridge.environment();
    const client = getVoiceBackend(env);
    assert.equal(env.MORAI_VOICE3_CHANNEL, undefined);
    const messages = new EventEmitter();
    const session = client.open({ terms: ['MORAI'] }, data => messages.emit(data.event, data));
    await once(messages, 'accepted');
    assert.throws(() => engine.open({}, () => {}), /busy/);
    runs[0].emit(ready);
    session.push(Buffer.alloc(16000));
    session.finish();
    for (let i = 0; i < 50 && runs[0].ops.at(-1)?.op !== 'finish'; i++) await delay(10);
    assert.equal(runs[0].ops.at(-1).bytes, 16000);
    runs[0].emit({ event: 'done', id: 1, text: '测试', draft: '测试' });
    const [done] = await once(messages, 'done');
    assert.equal(done.text, '测试');
    session.close();
    config.paired = false;
    const refused = await new Promise(resolve => client.open({}, resolve));
    assert.equal(refused.reason, 'disabled');
    assert.equal(runs.length, 1);
  });

test('联网核对须由电脑启用，并受配对服务的本地限制和逐字模式约束',
  { skip: process.platform !== 'win32', timeout: 8000 }, async t => {
    const config = { ...settings };
    const opened = [];
    const bridge = await createVoiceBroker({
      open(options) { opened.push(options); return { close() {} }; }
    }, () => config);
    t.after(() => bridge.close());
    const client = getVoiceBackend(bridge.environment());
    for (const [enabled, allow, mode, expected] of [
      [false, true, 'auto', false], [true, false, 'auto', false], [true, undefined, 'auto', false],
      [true, true, 'exact', false], [true, true, 'edit', true], [true, true, 'auto', true]
    ]) {
      config.onlineTerms = enabled;
      const messages = new EventEmitter();
      const session = client.open({ mode, onlineTerms: true, allowTermSearch: allow },
        msg => messages.emit(msg.event, msg));
      await once(messages, 'accepted');
      assert.equal(opened.at(-1).onlineTerms === true, expected);
      session.close();
    }
  });

test('手机重连补传 150 秒，冷启动和热启动均保持每个采样点且仅收尾一次', t => {
  const { engine, runs } = fixture(t);
  const frames = Array.from({ length: 2500 }, (_, i) => {
    const pcm = Buffer.alloc(1920);
    pcm.writeUInt32LE(i);
    pcm.writeUInt32LE(2500 - i, 1916);
    return pcm;
  });
  const source = Buffer.concat(frames);
  for (const id of [1, 2]) {
    const replies = [];
    const session = engine.open(settings, reply => replies.push(reply));
    const [worker] = runs;
    for (const frame of frames) session.push(frame);
    // A late automatic end from the first seconds must not truncate replay.
    worker.emit({ event: 'endpoint', id, audioMs: 16240 });
    session.finish();
    session.finish();
    if (id === 1) worker.emit(ready);
    const ops = worker.ops.filter(op => op.id === id);
    const chunks = ops.slice(1, -1);
    assert.equal(ops[0].op, 'begin');
    assert.equal(chunks.length, id === 1 ? Math.ceil(2500 / 16) : 2500);
    assert(chunks.every((op, i) => op.op === 'pcm' && op.seq === i));
    assert(Buffer.concat(chunks.map(op => Buffer.from(op.data, 'base64'))).equals(source));
    assert.deepEqual(ops.at(-1), { op: 'finish', bytes: source.length, seq: chunks.length, id });
    worker.emit({ event: 'done', text: '完整成稿', id });
    assert.deepEqual(replies.map(r => r.event), ['done']);
  }
  assert.equal(runs.length, 1);
});

test('停顿只精修初稿一次，继续接收语音，逐字和仅结束时整理模式保留原稿', t => {
  const { engine, runs } = fixture(t);
  engine.warm();
  const [worker] = runs;
  worker.emit(ready);
  const modes = [{ hold: true }, { silenceMs: 0 }, { silenceMs: 3500 }, { mode: 'exact' }];
  for (const [n, mode] of modes.entries()) {
    const received = [];
    const session = engine.open(mode, reply => received.push(reply));
    session.push(Buffer.alloc(32000));
    worker.emit({ event: 'draft', id: n + 1, live: '嗯明天上午开会' });
    for (let i = 0; i < 4; i++) {
      worker.emit({ event: 'endpoint', id: n + 1, audioMs: 960 + i * 1000 });
      session.push(Buffer.alloc(32000));
    }
    assert.equal(received.length, n === 0 || n === 2 ? 2 : 1);
    if (received.length === 2) assert.equal(received.at(-1).stable, '明天上午开会。');
    if (received.length === 2) {
      worker.emit({ event: 'draft', id: n + 1, live: '嗯明天上午开会下午休息' });
      assert.equal(received.at(-1).stable, '明天上午开会。');
      assert.equal(received.at(-1).live, '下午休息');
    }
    worker.emit({ event: 'draft', id: n + 1, live: '明天上午开会下午休息' });
    assert.equal(received.at(-1).live, '明天上午开会下午休息');
    assert(received.every(event => event.event === 'draft'));
    assert.equal(worker.ops.at(-1).op, 'pcm');
    session.close();
    assert.equal(worker.ops.at(-1).op, 'abort');
  }
});

test('新版只返回一次整稿，旧版可替换预览，关掉配对后丢弃迟来的成稿', () => {
  for (const modern of [false, true]) {
    for (const revoked of [false, true]) {
      let publish, enabled = true;
      const ws = new Socket();
      serveVoice3(ws, { open(options, send) {
        publish = send;
        return { push() {}, close() {}, finish() {} };
      } }, { modern, valid: () => enabled });
      publish({ event: 'accepted', warm: true });
      ws.pcm(32000);
      publish({ event: 'draft', live: '初稿' });
      ws.packet({ type: 'end' });
      if (revoked) enabled = false;
      publish({ event: 'done', draft: '初稿', text: '成稿', llm: true });
      const expected = revoked ? ['error'] : modern ? ['final','done'] : ['final','replace','done'];
      assert.deepEqual(ws.sent.slice(2).map(r => r.type), expected);
      assert.equal(ws.sent.filter(m => m.type === 'final').length, revoked ? 0 : 1);
      assert.equal(ws.readyState, 3);
    }
  }
});
