export const remoteVideoRates = Object.freeze([60, 90, 120]);
export const remoteCaptureMaxSize = 1920;

function collectIce(peer, signal) {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange', check);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const check = () => { if (peer.iceGatheringState === 'complete') finish(); };
    const timer = setTimeout(finish, 1600);
    peer.addEventListener('icegatheringstatechange', check);
    signal.addEventListener('abort', finish, { once: true });
    check();
  });
}

async function receiverStats(peer) {
  const reports = await peer.getStats();
  const inbound = [...reports.values()].find(report => report.type === 'inbound-rtp' && report.kind === 'video');
  const transport = reports.get(inbound?.transportId);
  const pair = reports.get(transport?.selectedCandidatePairId) ?? [...reports.values()].find(report =>
    report.type === 'candidate-pair' && report.nominated && report.state === 'succeeded');
  return {
    decoded: inbound?.framesDecoded, receivedFrames: inbound?.framesReceived, rtcDropped: inbound?.framesDropped,
    received: inbound?.packetsReceived, lost: inbound?.packetsLost,
    rtt: pair?.currentRoundTripTime, jitter: inbound?.jitter
  };
}

function framesPerSecond(value, previous, milliseconds) {
  if (Number.isFinite(value) && Number.isFinite(previous) && value >= previous && milliseconds > 0 && milliseconds < 2500) {
    return (value - previous) * 1000 / milliseconds;
  }
}

export function monitorRemoteFrames(video, render, signal, details) {
  let readReceiver;
  let presented;
  let frameCallback;
  let screenshots = 0;
  let screenshotTiming = {};
  let previous = { time: performance.now(), displayed: 0 };
  let previousSender;
  let sender = {};
  let scrollMs;
  let scrollTransport;
  let measuring = false;
  let refreshTick;
  let refreshFrames = 0;
  let presentationDelay = 0;
  let presentationSamples = 0;

  function onVideoFrame(_, metadata) {
    presented = metadata.presentedFrames;
    const delay = metadata.presentationTime - metadata.receiveTime;
    if (Number.isFinite(delay) && delay >= 0) {
      presentationDelay += delay;
      presentationSamples++;
    }
    frameCallback = video.requestVideoFrameCallback(onVideoFrame);
  }
  if (video.requestVideoFrameCallback) frameCallback = video.requestVideoFrameCallback(onVideoFrame);

  function countRefresh() {
    refreshFrames++;
    refreshTick = requestAnimationFrame(countRefresh);
  }

  function syncRefreshSampling() {
    const sampling = Boolean(readReceiver && details?.open && !document.hidden && !signal.aborted);
    if (sampling === (refreshTick !== undefined)) return;
    if (sampling) {
      refreshFrames = 0;
      if (previous) previous.refreshFrames = undefined;
      refreshTick = requestAnimationFrame(countRefresh);
    } else {
      cancelAnimationFrame(refreshTick);
      refreshTick = undefined;
    }
  }
  details?.addEventListener('toggle', syncRefreshSampling, { signal });
  document.addEventListener('visibilitychange', syncRefreshSampling, { signal });

  function setSource(reader) {
    if (readReceiver === reader) return;
    readReceiver = reader;
    previous = undefined;
    previousSender = undefined;
    sender = {};
    scrollMs = undefined;
    scrollTransport = undefined;
    if (!reader) {
      presented = undefined;
      presentationDelay = 0;
      presentationSamples = 0;
    }
    syncRefreshSampling();
    render({ live: Boolean(reader) });
  }

  async function measure() {
    if (measuring || document.hidden) return;
    measuring = true;
    const reader = readReceiver;
    try {
      const rtc = reader ? await reader().catch(() => ({})) : {};
      if (signal.aborted || readReceiver !== reader) return;
      const playback = reader ? video.getVideoPlaybackQuality?.() : undefined;
      const displayed = reader ? presented ?? (playback ? playback.totalVideoFrames - playback.droppedVideoFrames : undefined) : screenshots;
      const dropped = playback?.droppedVideoFrames;
      const time = performance.now();
      const elapsed = time - previous?.time;
      const refreshCount = refreshTick === undefined ? undefined : refreshFrames;
      const delaySamples = presentationSamples - previous?.presentationSamples;
      const received = rtc.received - previous?.received;
      const lost = Math.max(0, rtc.lost - previous?.lost);
      render({
        live: Boolean(reader),
        videoSize: reader && video.videoWidth ? video.videoWidth + ' × ' + video.videoHeight : undefined,
        displayedFps: framesPerSecond(displayed, previous?.displayed, elapsed),
        receivedFps: framesPerSecond(rtc.receivedFrames, previous?.receivedFrames, elapsed),
        decodedFps: framesPerSecond(rtc.decoded, previous?.decoded, elapsed),
        refreshHz: framesPerSecond(refreshCount, previous?.refreshFrames, elapsed),
        playbackDropped: dropped,
        playbackDropFps: framesPerSecond(dropped, previous?.dropped, elapsed),
        rtcDropFps: framesPerSecond(rtc.rtcDropped, previous?.rtcDropped, elapsed),
        receiveToPresentMs: delaySamples > 0 && elapsed < 2500 ?
          (presentationDelay - previous.presentationDelay) / delaySamples : undefined,
        loss: received >= 0 && received + lost > 0 ? lost * 100 / (received + lost) : undefined,
        rtt: rtc.rtt, jitter: rtc.jitter,
        ...(reader ? { ...sender, scrollMs, scrollTransport } : screenshotTiming)
      });
      previous = { time, displayed, refreshFrames: refreshCount, dropped, presentationDelay, presentationSamples, ...rtc };
    } finally { measuring = false; }
  }

  const interval = setInterval(() => void measure(), 1000);
  signal.addEventListener('abort', () => {
    clearInterval(interval);
    if (frameCallback !== undefined) video.cancelVideoFrameCallback?.(frameCallback);
    syncRefreshSampling();
  }, { once: true });

  return {
    useScreenshots() { setSource(undefined); },
    scroll(elapsed, transport) { scrollMs = elapsed; scrollTransport = transport; },
    screenshot(serverMs, totalMs) {
      setSource(undefined);
      screenshots++;
      screenshotTiming = { serverMs, totalMs };
    },
    video(reader, sample) {
      if (!reader) return;
      setSource(reader);
      if (!sample || sample.time === previousSender?.time) return;
      const elapsed = sample.time - previousSender?.time;
      sender = {
        captureFps: framesPerSecond(sample.captured, previousSender?.captured, elapsed),
        drawFps: framesPerSecond(sample.drawn, previousSender?.drawn, elapsed),
        encodeFps: framesPerSecond(sample.encoded, previousSender?.encoded, elapsed),
        limitation: sample.limitation, capture: sample.capture, targetFps: sample.targetFps
      };
      previousSender = sample;
    }
  };
}

function openScrollChannel(peer, signal, pipelined) {
  let channel;
  try { channel = peer.createDataChannel('morai-scroll', { ordered: true, maxPacketLifeTime: 120 }); }
  catch { return; }
  let sequence = 0;
  const pending = new Map();
  let retryAt = 0;
  let acknowledgedAt = -Infinity;

  function finish(id, status) {
    const receipt = pending.get(id);
    if (!receipt) return;
    pending.delete(id);
    const { timer, resolve, reject } = receipt;
    clearTimeout(timer);
    if (status === 200) resolve();
    else reject(Object.assign(new Error('远程滑动指令未获确认。'), { status }));
  }

  function unavailable() {
    for (const id of pending.keys()) finish(id, 503);
    channel.close();
  }

  channel.addEventListener('message', ({ data }) => {
    if (!pending.size || typeof data !== 'string' || data.length > 128) return;
    let receipt;
    try { receipt = JSON.parse(data); } catch { return; }
    if (!pending.has(receipt?.sequence) || !Number.isInteger(receipt.status)) return;
    acknowledgedAt = performance.now();
    retryAt = 0;
    finish(receipt.sequence, receipt.status);
  }, { signal });
  channel.addEventListener('close', unavailable, { signal });
  channel.addEventListener('error', unavailable, { signal });
  signal.addEventListener('abort', unavailable, { once: true });

  return ({ frame, x, y, direction, distance }) => {
    const sentAt = performance.now();
    if (channel.readyState !== 'open' || sentAt < retryAt) return;
    // null means backpressure on a live channel. undefined lets the viewer switch to HTTP.
    if (pending.size >= (pipelined() ? 8 : 1)) return null;
    const id = ++sequence;
    try { channel.send(JSON.stringify({ sequence: id, frame, x, y, direction, distance })); }
    catch { unavailable(); return; }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // The movement may already have been applied. Use HTTP only for new deltas.
        if (acknowledgedAt <= sentAt) retryAt = performance.now() + 400;
        finish(id, 503);
      }, 180);
      pending.set(id, { resolve, reject, timer });
    });
  };
}

export function startRemoteVideo(video, { request, threadId, viewport, compatible, fps, requireFps, ready, failed }) {
  if (typeof RTCPeerConnection !== 'function') return;
  let peer;
  const iceServers = globalThis.__moraiRelay?.getIceServers?.() || [];
  try { peer = new RTCPeerConnection(iceServers.length ? { iceServers } : undefined); }
  catch { return; }
  const controller = new AbortController();
  const { signal } = controller;
  let scrollPipeline = false;
  const scroll = openScrollChannel(peer, signal, () => scrollPipeline);
  let id;
  let capture;
  let release;
  let shown = false;
  let disconnectTimer;
  const connectionTimeout = viewport?.layout === 'offscreen' ? 22000 : 10000;
  const deadline = setTimeout(() => fail(peer.connectionState === 'connected'
    ? 'WebRTC 已连接，等待桌面视频超时。' : '手机与桌面的 WebRTC 直连超时。'), connectionTimeout);

  function close() {
    if (signal.aborted) return release;
    controller.abort();
    clearTimeout(deadline);
    clearTimeout(disconnectTimer);
    peer.close();
    video.srcObject = null;
    video.hidden = true;
    if (id) release = request('video/close', { id }, AbortSignal.timeout?.(9000), true).catch(() => {});
    return release;
  }

  function fail(reason, status) {
    if (signal.aborted) return;
    close();
    failed(reason, capture, status);
  }

  function playing() {
    if (signal.aborted || shown || !id || !video.videoWidth) return;
    shown = true;
    clearTimeout(deadline);
    ready(id, capture);
  }

  video.addEventListener('playing', playing, { signal });
  video.addEventListener('loadeddata', playing, { signal });
  video.addEventListener('resize', playing, { signal });
  const playbackFailed = () => fail('浏览器未能播放实时画面。');
  video.addEventListener('error', playbackFailed, { signal });
  peer.addEventListener('track', event => {
    event.track.addEventListener('ended', () => fail('桌面已停止推流。'), { signal });
    video.srcObject = event.streams[0] ?? new MediaStream([event.track]);
    video.hidden = false;
    void video.play().then(playing, playbackFailed);
  }, { signal });
  peer.addEventListener('connectionstatechange', () => {
    clearTimeout(disconnectTimer);
    if (['failed', 'closed'].includes(peer.connectionState)) fail('手机与桌面的 WebRTC 连接失败。');
    if (peer.connectionState === 'disconnected') {
      disconnectTimer = setTimeout(() => fail('手机与桌面的 WebRTC 连接已断开。'), 1500);
    }
  }, { signal });

  void (async () => {
    peer.addTransceiver('video', { direction: 'recvonly' });
    await peer.setLocalDescription(await peer.createOffer());
    await collectIce(peer, signal);
    if (signal.aborted) return;
    const response = await request('video', { threadId, offer: peer.localDescription.sdp, viewport, compatible, fps, requireFps }, signal);
    const result = await response.json();
    id = result.id;
    capture = result.capture;
    scrollPipeline = result.scrollPipeline === true;
    if (signal.aborted) {
      if (id) void request('video/close', { id }, undefined, true).catch(() => {});
      return;
    }
    await peer.setRemoteDescription({ type: 'answer', sdp: result.answer });
  })().catch(error => fail(error.status ? error.message : 'WebRTC 协商失败。', error.status));

  return { close, stats: () => receiverStats(peer), scroll };
}
