import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNearFieldGate, focusMicrophone } from '../public/voice-focus.js';

// Level and timing fixtures, independent of transcript or ASR engine. Exercise
// the same state across AudioWorklet render quanta and ScriptProcessor buffers.
function sequence(rate, stages) {
  const n = ms => Math.round(ms * rate / 1000);
  const samples = new Float32Array(n(stages.reduce((t, [ms]) => t + ms, 0)));
  let time = 0;
  for (const [ms, amplitude] of stages) {
    const end = n(time + ms);
    for (let i = n(time); i < end; i++) {
      samples[i] = amplitude * Math.sin(2 * Math.PI * 500 * i / rate);
    }
    time += ms;
  }
  return samples;
}

function processAudio(rate, mode, samples, block = 128) {
  const gate = createNearFieldGate(rate, mode);
  const out = new Float32Array(samples.length);
  for (let i = 0; i < out.length; i += block) {
    gate(samples.subarray(i, i + block), out.subarray(i, i + block));
  }
  return out;
}

function rms(rate, data, start, end) {
  const block = data.subarray(Math.round(rate * start / 1000), Math.round(rate * end / 1000));
  return Math.sqrt(block.reduce((sum, value) => sum + value * value, 0) / block.length);
}

for (const rate of [16000, 44100, 48000]) {
  test(`强近讲在 ${rate} Hz 保住轻声字头和连续说话的尾音`, () => {
    const x = sequence(rate, [[80, 0], [50, .016], [110, .48], [75, .002], [340, .049], [300, 0]]);
    const y = processAudio(rate, 'strong', x);
    // A fricative alone cannot open the gate. A close vowel immediately
    // after it should recover the part that still fits in the pre-roll.
    assert.ok(rms(rate, y, 144, 178) > .009);
    assert.ok(rms(rate, y, 540, 688) > .03);
    assert.ok(rms(rate, y, 800, 910) < 1e-5);
    assert.deepEqual(y, processAudio(rate, 'strong', x, 512));
    assert.deepEqual(y, processAudio(rate, 'strong', x, 173));
  });

  test(`强近讲在 ${rate} Hz 不让轻背景声自行开门或无限续录`, () => {
    // A distant voice before speech, uninterrupted background after a
    // close speaker and a weak noise after silence must remain separate.
    const x = sequence(rate, [[500, .028], [100, .12], [1480, .028], [220, 0], [500, .028], [100, 0]]);
    const y = processAudio(rate, 'strong', x);
    assert.equal(rms(rate, y, 10, 460), 0);
    assert.ok(rms(rate, y, 576, 640) > .07);
    assert.ok(rms(rate, y, 1710, 2100) < .00005);
    assert.ok(rms(rate, y, 2340, 2790) < .00005);
    // Pauses revoke the continuation allowance even when it has not expired.
    const z = processAudio(rate, 'strong', sequence(rate, [[120, .12], [225, 0], [330, .028]]));
    assert.ok(rms(rate, z, 430, 670) < .0001);
  });
}

test('大音量之后的停顿允许下一句正常起音，瞬间敲击不能带出持续背景声', () => {
  const rate = 48000;
  const next = sequence(rate, [[110, .65], [360, 0], [240, .062], [100, 0]]);
  const y = processAudio(rate, 'strong', next);
  assert.ok(rms(rate, y, 555, 747) > .042);
  const click = sequence(rate, [[8, .1], [740, .032]]);
  const out = processAudio(rate, 'strong', click);
  assert.ok(rms(rate, out, 420, 690) < .0001);
});

test('普通近讲和强近讲具有独立的起音门槛和状态，输出不放大', () => {
  const rate = 16000;
  const sample = sequence(rate, [[700, .023]]);
  const near = processAudio(rate, 'near', sample);
  const strong = processAudio(rate, 'strong', sample);
  assert.ok(rms(rate, near, 160, 610) > .015);
  assert.ok(Math.max(...near) <= Math.max(...sample));
  assert.equal(rms(rate, strong, 0, 700), 0);
});

test('同一音频上下文直接向 PCM 处理器提供降噪结果，录音器仍使用单独的过滤音轨', async () => {
  const raw = { getTracks: () => [{ stop: () => assert.fail('原始麦克风由录音会话释放') }] };
  for (const direct of [true, false]) {
    const links = [], released = [];
    const node = name => ({ name, connect(other) { links.push([name, other.name]); },
      disconnect() { released.push(name); } });
    const track = { stopped: false, stop() { this.stopped = true; } };
    const filtered = { getTracks: () => [track] };
    const ctx = {
      state: 'running', sampleRate: 48000,
      createMediaStreamSource(mic) { assert.equal(mic, raw); return node('mic'); },
      createBiquadFilter() { return { ...node('filter'), frequency: {} }; },
      createScriptProcessor() { return node('gate'); },
      createMediaStreamDestination() { return { ...node('recorder'), stream: filtered }; }
    };
    const capture = await focusMicrophone(raw, 'strong', ctx, { direct });
    assert.equal(capture.fallback, undefined);
    assert.equal(capture.stream, direct ? raw : filtered);
    if (direct) {
      assert.equal(typeof capture.node.onaudioprocess, 'function');
      capture.node.connect(node('pcm'));
    } else assert.equal(capture.node, undefined);
    assert.deepEqual(links, [['mic', 'filter'], ['filter', 'gate'], ['gate', direct ? 'pcm' : 'recorder']]);
    capture.dispose();
    assert.equal(track.stopped, !direct);
    if (direct) assert.equal(capture.node.onaudioprocess, null);
    assert.deepEqual(released, direct ? ['mic', 'filter', 'gate'] : ['mic', 'filter', 'gate', 'recorder']);
  }
});
