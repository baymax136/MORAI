import { createRendererScroll, createScrollReceiver, finishRendererScroll } from './renderer-scroll.mjs';

// This function runs in the renderer's isolated world.
function videoSender(createScroll, shellSelector) {
  let current;
  function appVisible() {
    if (!shellSelector) return !document.hidden && Boolean(document.body?.getClientRects().length);
    return [...document.querySelectorAll(shellSelector)].some(node =>
      node.getClientRects().length && getComputedStyle(node).visibility === 'visible' &&
      !node.closest('[hidden], [inert], [aria-hidden="true"], [data-app-shell-active-page="false"]'));
  }

  globalThis.moraiVideo = async (id, action, input) => {
    if (action === 'dispose') { current?.close(); return; }
    if (action === 'open') {
      current?.close();
      const peer = new RTCPeerConnection();
      let generated;
      if (typeof MediaStreamTrackGenerator === 'function' && typeof VideoFrame === 'function') {
        try { generated = new MediaStreamTrackGenerator({ kind: 'video' }); } catch { /* Use the canvas capture track. */ }
      }
      const canvas = generated ? null : document.createElement('canvas');
      if (canvas) { canvas.width = innerWidth; canvas.height = innerHeight; }
      const context = canvas?.getContext('2d', { alpha: false });
      const stream = generated ? new MediaStream([generated]) : canvas.captureStream(0);
      const writer = generated?.writable.getWriter();
      const track = stream.getVideoTracks()[0];
      track.contentHint = 'text';
      let timer;
      let startupTimer;
      let latest;
      let scrollChannel;
      const scroll = createScroll(appVisible, true);

      const state = current = {
        id,
        renew() {
          clearTimeout(timer);
          timer = setTimeout(() => state.close(), 18000);
        },
        close() {
          clearTimeout(timer);
          clearTimeout(startupTimer);
          scroll.stop();
          latest?.close();
          latest = undefined;
          if (writer) void writer.abort().catch(() => {});
          track.stop();
          peer.close();
          if (current === state) current = undefined;
        },
        async stats() {
          const reports = await peer.getStats();
          const video = [...reports.values()].find(report => report.type === 'outbound-rtp' && report.kind === 'video');
          return { encoded: video?.framesEncoded, limitation: video?.qualityLimitationReason };
        },
        scroll: scroll.wheel,
        acknowledgeScroll(receipt) {
          if (scrollChannel?.readyState === 'open') scrollChannel.send(JSON.stringify(receipt));
          return true;
        },
        async draw(data) {
          const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : Uint8Array.from(atob(data), char => char.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
          if (current !== state || !appVisible()) { bitmap.close(); return false; }
          latest?.close();
          latest = bitmap;
          if (canvas && (canvas.width !== bitmap.width || canvas.height !== bitmap.height)) {
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
          }
          await publish();
          return true;
        }
      };
      async function publish() {
        if (!latest) return;
        if (writer) {
          const frame = new VideoFrame(latest, { timestamp: Math.round(performance.now() * 1000) });
          try { await writer.write(frame); }
          finally { frame.close(); }
          return;
        }
        track.requestFrame();
        context.drawImage(latest, 0, 0);
      }
      function publishStartupFrame(remaining) {
        if (current !== state || peer.connectionState !== 'connected') return;
        void publish().then(() => {
          if (current === state && remaining > 1) startupTimer = setTimeout(publishStartupFrame, 100, remaining - 1);
        }, () => state.close());
      }
      state.renew();
      peer.addEventListener('connectionstatechange', () => {
        clearTimeout(startupTimer);
        if (peer.connectionState === 'failed') state.close();
        if (peer.connectionState === 'connected') {
          // A static desktop may provide only one compositor frame before the encoder is ready.
          publishStartupFrame(12);
        }
      });
      peer.addEventListener('datachannel', ({ channel }) => {
        if (channel.label !== 'morai-scroll' || scrollChannel || typeof globalThis.moraiScrollCommand !== 'function') {
          channel.close();
          return;
        }
        scrollChannel = channel;
        channel.addEventListener('message', ({ data }) => {
          if (current === state && typeof data === 'string' && data.length <= 512) globalThis.moraiScrollCommand(data);
        });
      });
      try {
        await peer.setRemoteDescription({ type: 'offer', sdp: input });
        const sender = peer.addTrack(track, stream);
        await peer.setLocalDescription(await peer.createAnswer());
        const parameters = sender.getParameters();
        parameters.degradationPreference = 'maintain-framerate';
        if (parameters.encodings?.[0]) {
          parameters.encodings[0].maxBitrate = 4_000_000;
          parameters.encodings[0].maxFramerate = 60;
        }
        await sender.setParameters(parameters).catch(() => {});
        await new Promise(resolve => {
          const finish = () => {
            clearTimeout(limit);
            peer.removeEventListener('icegatheringstatechange', check);
            resolve();
          };
          const check = () => { if (peer.iceGatheringState === 'complete') finish(); };
          const limit = setTimeout(finish, 1600);
          peer.addEventListener('icegatheringstatechange', check);
          check();
        });
        return peer.localDescription?.sdp;
      } catch (error) {
        state.close();
        throw error;
      }
    }
    if (current?.id !== id) return action === 'scroll' ? null : false;
    if (action === 'draw') return current.draw(input);
    if (action === 'scroll') return current.scroll(input);
    if (action === 'scroll-ack') return current.acknowledgeScroll(input);
    if (action === 'stats') return current.stats();
    if (action === 'renew') current.renew();
    if (action === 'close') current.close();
    return true;
  };
}

export function createRemoteVideo(page, id, authorized, onClose, handleScroll, initialBackground = false, shellSelector = '[data-codex-composer-root], [data-sidebar-navigation-root]') {
  let session;
  let contextId;
  let started = false;
  let closed = false;
  let release;
  let drawing = false;
  let pending;
  let latestFrame;
  let captured = 0;
  let drawn = 0;
  let statsSample;
  let statsRequestedAt = -Infinity;
  let lease;
  let seedTimer;
  let background = initialBackground;
  let seeding = false;
  let hasFrame = false;
  let lastScreencastAt = -Infinity;
  let lastRenewal = 0;
  let scrollBinding = false;
  const receive = createScrollReceiver(handleScroll, authorized, () => !closed);

  async function invoke(action, input) {
    const { result, exceptionDetails } = await session.send('Runtime.callFunctionOn', {
      executionContextId: contextId,
      functionDeclaration: 'function (id, action, input) { return globalThis.moraiVideo(id, action, input); }',
      arguments: [{ value: id }, { value: action }, { value: input }],
      awaitPromise: true, returnByValue: true
    });
    if (exceptionDetails) throw new Error('远程画面渲染器执行失败。');
    return result.value;
  }

  function close() {
    if (closed) return release;
    closed = true;
    pending = undefined;
    latestFrame = undefined;
    clearTimeout(lease);
    clearTimeout(seedTimer);
    page.off('close', close);
    if (!session) { onClose(); return; }
    session.off('Page.screencastFrame', frame);
    session.off('Runtime.bindingCalled', receiveScroll);
    release = Promise.allSettled([
      started ? session.send('Page.stopScreencast') : undefined,
      scrollBinding ? session.send('Runtime.removeBinding', { name: 'moraiScrollCommand' }) : undefined,
      contextId ? invoke('close') : undefined
    ]).then(() => session.detach().catch(() => {})).finally(onClose);
    return release;
  }

  function receiveScroll({ name, payload, executionContextId }) {
    if (name !== 'moraiScrollCommand' || executionContextId !== contextId) return;
    void receive(payload, receipt => { void invoke('scroll-ack', receipt).catch(() => {}); });
  }

  function keepAlive() {
    if (closed || !authorized()) { close(); return false; }
    clearTimeout(lease);
    lease = setTimeout(close, 12000);
    if (contextId && Date.now() - lastRenewal > 3000) {
      lastRenewal = Date.now();
      void invoke('renew').then(alive => { if (!alive) close(); }, close);
    }
    return true;
  }

  async function draw() {
    if (drawing || closed || !pending) return;
    drawing = true;
    try {
      while (pending && !closed && authorized()) {
        const data = pending;
        pending = undefined;
        if (!await invoke('draw', data)) return close();
        hasFrame = true;
        drawn++;
      }
      if (!authorized()) close();
    } catch { close(); }
    finally { drawing = false; }
  }

  function accept(data) {
    if (latestFrame === data) return;
    latestFrame = data;
    pending = data;
    captured++;
    void draw();
  }

  function frame({ data, sessionId }) {
    if (closed || !authorized()) return close();
    lastScreencastAt = performance.now();
    void session.send('Page.screencastFrameAck', { sessionId }).catch(close);
    accept(data);
  }

  async function seed() {
    if (closed || !authorized()) return close();
    if (seeding) return;
    seeding = true;
    try {
      // A minimized window can stop emitting screencast events even after a resize or input.
      const needsFrame = background ? performance.now() - lastScreencastAt > 180 : !hasFrame;
      if (!needsFrame || pending || drawing) return;
      const revision = captured;
      const { data } = await session.send('Page.captureScreenshot', { format: 'jpeg', quality: 86, optimizeForSpeed: true });
      if (closed || !authorized() || captured !== revision || !background && hasFrame) return;
      accept(data);
    } catch { /* The compositor can still provide the first live frame. */ }
    finally {
      seeding = false;
      if (background && !closed) seedTimer = setTimeout(seed, 80);
    }
  }

  function setBackground(hidden) {
    if (closed || background === hidden) return;
    background = hidden;
    clearTimeout(seedTimer);
    if (background && !seeding) seedTimer = setTimeout(seed, 0);
  }

  async function start(offer) {
    page.once('close', close);
    keepAlive();
    try {
      session = await page.context().newCDPSession(page);
      if (closed) { await session.detach(); throw new Error('远程画面连接请求已过期。'); }
      const { frameTree } = await session.send('Page.getFrameTree');
      const world = await session.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'morai-remote-video' });
      contextId = world.executionContextId;
      if (handleScroll) {
        try {
          await session.send('Runtime.enable');
          await session.send('Runtime.addBinding', { name: 'moraiScrollCommand', executionContextName: 'morai-remote-video' });
          scrollBinding = true;
          session.on('Runtime.bindingCalled', receiveScroll);
        } catch { /* Keep video and let the viewer use HTTP scrolling. */ }
      }
      await session.send('Runtime.evaluate', {
        contextId: world.executionContextId, expression: `globalThis.moraiVideo?.(null, 'dispose'); (${videoSender})(${createRendererScroll}, ${JSON.stringify(shellSelector)})`
      });
      const answer = await invoke('open', offer);
      if (!answer || closed || !authorized()) throw new Error('远程画面连接请求已过期。');
      session.on('Page.screencastFrame', frame);
      started = true;
      await session.send('Page.startScreencast', { format: 'jpeg', quality: 86, maxWidth: 1920, maxHeight: 1920, everyNthFrame: 1 });
      if (closed) throw new Error('远程画面渲染器不可用。');
      seedTimer = setTimeout(seed, background ? 0 : 350);
      return answer;
    } catch (error) {
      await close();
      throw error;
    }
  }

  async function wheel(input, canDispatch) {
    const result = await invoke('scroll', input);
    return finishRendererScroll(session, input, result, () => !closed && canDispatch());
  }

  function diagnostics() {
    const time = performance.now();
    if (!closed && time - statsRequestedAt >= 1000) {
      statsRequestedAt = time;
      const sample = { time, captured, drawn };
      void invoke('stats').then(result => { statsSample = { ...sample, ...result }; }, () => { statsSample = sample; });
    }
    return statsSample;
  }

  return { page, start, keepAlive, wheel, diagnostics, setBackground, close };
}
