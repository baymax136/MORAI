import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createRendererScroll } from '../lib/renderer-scroll.mjs';
import { startRemoteVideo } from '../public/remote-video.js';

test('WebRTC scrolling pipelines deltas after a missed acknowledgment without replaying old movement', async t => {
  let clock = 0;
  t.mock.method(performance, 'now', () => clock);
  const sent = [];
  const channel = Object.assign(new EventTarget(), {
    readyState: 'open',
    send(data) { sent.push(JSON.parse(data)); },
    close() { this.readyState = 'closed'; }
  });
  class Peer extends EventTarget {
    iceGatheringState = 'complete';
    createDataChannel() { return channel; }
    addTransceiver() {}
    createOffer() { return { sdp: 'offer' }; }
    async setLocalDescription(description) { this.localDescription = description; }
    async setRemoteDescription() {}
    close() {}
  }
  const original = globalThis.RTCPeerConnection;
  globalThis.RTCPeerConnection = Peer;
  t.after(() => { globalThis.RTCPeerConnection = original; });
  let offeredFps;
  const link = startRemoteVideo(new EventTarget(), {
    fps: 90,
    request: async (action, body) => {
      if (action === 'video') offeredFps = body.fps;
      return { json: async () => ({ id: 'fixture', answer: 'answer', scrollPipeline: true }) };
    },
    ready() {},
    failed() { assert.fail('Video should stay connected'); }
  });
  t.after(() => link.close());
  const wheel = { frame: 'frame', x: .5, y: .5, direction: 1, distance: 20 };
  await assert.rejects(link.scroll(wheel), { status: 503 });
  assert.equal(offeredFps, 90);
  assert.equal(channel.readyState, 'open');
  assert.equal(link.scroll(wheel), undefined);
  clock = 401;
  const next = Array.from({ length: 8 }, () => link.scroll({ ...wheel, distance: 8 }));
  function acknowledge(sequence) {
    channel.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ sequence, status: 200 }) }));
  }
  acknowledge(1);
  assert.equal(link.scroll(wheel), null);
  for (let sequence = 9; sequence >= 2; sequence--) acknowledge(sequence);
  await Promise.all(next);
  assert.equal(sent.length, 9);
  assert.deepEqual(sent.map(({ distance }) => distance), [20, ...Array(8).fill(8)]);
});

test('compatible WebRTC scrolls a minimized renderer without waiting for animation frames', () => {
  const timeline = {
    scrollTop: 200, scrollHeight: 1200, clientHeight: 200,
    matches: selector => selector === '[data-app-action-timeline-scroll]',
    closest: () => null,
    scrollTo({ top }) { this.scrollTop = top; }
  };
  const document = { hidden: true, elementFromPoint: () => timeline };
  const url = 'https://morai-desktop.fixture/';
  const createScroll = runInNewContext(`(${createRendererScroll})`, {
    document, location: { href: url }, innerWidth: 640, innerHeight: 480,
    getComputedStyle: () => ({ overflowY: 'auto' })
  });
  const input = { x: 20, y: 20, delta: 80, url, width: 640, height: 480 };
  assert.equal(createScroll(() => true).wheel(input), null);
  const compatible = createScroll(() => true, true);
  assert.equal(compatible.wheel(input), true);
  assert.equal(timeline.scrollTop, 280);
  assert.equal(compatible.wheel({ ...input, delta: -80 }), -80);
  assert.equal(timeline.scrollTop, 280);
  assert.equal(compatible.wheel({ ...input, width: 639 }), null);
});
