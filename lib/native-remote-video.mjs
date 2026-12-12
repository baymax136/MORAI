import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { MediaStream, MediaStreamTrack, RTCPeerConnection, RTCRtpHeaderExtensionParameters, RtpPacket, useH264 } from 'werift';
import { createRendererScroll, createScrollReceiver, finishRendererScroll } from './renderer-scroll.mjs';

const playoutDelayUri = 'http://www.webrtc.org/experiments/rtp-hdrext/playout-delay';
// Two 12-bit values in units of 10 ms.
const bufferedPlayout = Buffer.from([0, 0, 10]);
const immediatePlayout = Buffer.alloc(3);

function guardWindow(viewport, createScroll, shellSelector) {
  function check() {
    const shell = !shellSelector ? Boolean(document.body?.getClientRects().length) :
      [...document.querySelectorAll(shellSelector)].some(node =>
        node.getClientRects().length && getComputedStyle(node).visibility === 'visible' &&
        !node.closest('[hidden], [inert], [aria-hidden="true"], [data-app-shell-active-page="false"]'));
    if (document.hidden || !shell || innerWidth !== viewport.width || innerHeight !== viewport.height ||
        devicePixelRatio !== viewport.scale || (viewport.inputScale || viewport.offscreen) && (outerWidth !== viewport.outerWidth ||
          outerHeight !== viewport.outerHeight || screenX !== viewport.x || screenY !== viewport.y)) {
      globalThis.moraiStopNativeCapture('');
      return false;
    }
    return true;
  }
  globalThis.moraiNativeCaptureWatch?.();
  if (!check()) return false;
  const scroll = createScroll(check);
  globalThis.moraiNativeScroll = scroll.wheel;
  const period = setInterval(check, 180);
  addEventListener('resize', check);
  document.addEventListener('visibilitychange', check);
  globalThis.moraiNativeCaptureWatch = () => {
    clearInterval(period);
    removeEventListener('resize', check);
    document.removeEventListener('visibilitychange', check);
    scroll.stop();
    delete globalThis.moraiNativeScroll;
    delete globalThis.moraiNativeCaptureWatch;
  };
  return true;
}

function h264Offer(offer) {
  return offer.split(/\r?\n(?=m=)/).map(section => {
    if (!section.startsWith('m=video ')) return section;
    const lines = section.trimEnd().split(/\r?\n/);
    const h264 = lines.find(line => /^a=fmtp:\d+ /.test(line) && /(?:[ ;])profile-level-id=42[ce]0[0-9a-f]{2}(?:;|$)/i.test(line) &&
      /(?:[ ;])packetization-mode=1(?:;|$)/.test(line));
    const payload = h264?.match(/^a=fmtp:(\d+)/)?.[1];
    if (!payload || !lines.includes('a=rtpmap:' + payload + ' H264/90000')) throw new Error('浏览器未提供兼容的 H.264 解码能力。');
    lines[0] = lines[0].split(' ').slice(0, 3).join(' ') + ' ' + payload;
    return lines.filter(line => {
      const type = /^a=(?:rtpmap|fmtp|rtcp-fb):(\d+)/.exec(line)?.[1];
      return !type || type === payload;
    }).join('\r\n') + (section.endsWith('\n') ? '\r\n' : '');
  }).join('\r\n');
}

export function createNativeRemoteVideo(page, target, authorized, onClose, handleScroll, fps = 60, shellSelector = '[data-codex-composer-root], [data-sidebar-navigation-root]') {
  // Chromium's zero-minimum, nonzero-maximum path calculates frame duration at 60 FPS.
  // Submit high-rate frames directly to the compositor.
  const playoutDelay = fps > 60 ? immediatePlayout : bufferedPlayout;
  const peer = new RTCPeerConnection({
    iceServers: [], bundlePolicy: 'max-bundle', codecs: { video: [useH264()], audio: [] },
    headerExtensions: { video: [new RTCRtpHeaderExtensionParameters({ uri: playoutDelayUri })] }
  });
  const track = new MediaStreamTrack({ kind: 'video' });
  const stream = new MediaStream([track]);
  const sender = peer.addTrack(track, stream);
  let closed = false;
  let release;
  let lease;
  let session;
  let contextId;
  let inputScale = 1;
  let child;
  let socket;
  let encoded = 0;
  let playoutExtensionId;
  let scrollChannel;
  const firstFrame = Promise.withResolvers();

  function close() {
    if (closed) return release;
    closed = true;
    clearTimeout(lease);
    page.off('close', close);
    firstFrame.resolve(false);
    if (child?.exitCode === null) child.kill();
    if (socket) {
      try { socket.close(); } catch { /* Socket did not bind. */ }
    }
    track.stop();
    const dispose = async () => {
      if (!session) return;
      session.off('Runtime.bindingCalled', stopWhenHidden);
      if (contextId) await session.send('Runtime.evaluate', {
        contextId, expression: 'globalThis.moraiNativeCaptureWatch?.()'
      }).catch(() => {});
      await session.send('Runtime.removeBinding', { name: 'moraiStopNativeCapture' }).catch(() => {});
      await session.detach().catch(() => {});
    };
    release = Promise.allSettled([peer.close(), dispose(), target.restore()]).finally(onClose);
    return release;
  }

  function stopWhenHidden(event) {
    if (event.name === 'moraiStopNativeCapture' && event.executionContextId === contextId) close();
  }

  function keepAlive() {
    if (closed || !authorized()) { close(); return false; }
    clearTimeout(lease);
    lease = setTimeout(close, 12000);
    return true;
  }

  peer.connectionStateChange.subscribe(state => { if (state === 'failed') close(); });
  peer.onDataChannel.subscribe(channel => {
    if (!handleScroll || scrollChannel || channel.label !== 'morai-scroll') { channel.close(); return; }
    scrollChannel = channel;
    const receive = createScrollReceiver(handleScroll, authorized, () => !closed && channel.readyState === 'open');
    const acknowledge = receipt => { channel.send(JSON.stringify(receipt)); };
    channel.onMessage.subscribe(payload => { void receive(payload, acknowledge).catch(() => {}); });
  });

  async function bindGuard(viewport) {
    inputScale = viewport.inputScale ?? 1;
    session = await page.context().newCDPSession(page);
    const { frameTree } = await session.send('Page.getFrameTree');
    const world = await session.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'morai-native-capture' });
    contextId = world.executionContextId;
    await session.send('Runtime.enable');
    await session.send('Runtime.addBinding', { name: 'moraiStopNativeCapture', executionContextName: 'morai-native-capture' });
    session.on('Runtime.bindingCalled', stopWhenHidden);
    const { result } = await session.send('Runtime.evaluate', {
      contextId, expression: `(${guardWindow})(${JSON.stringify(viewport)}, ${createRendererScroll}, ${JSON.stringify(shellSelector)})`, returnByValue: true
    });
    if (!result.value || closed) throw new Error('桌面窗口不可采集。');
  }

  async function publish({ width, height }) {
    socket = createSocket('udp4');
    socket.on('message', packet => {
      if (closed || packet.length < 12 || packet[1] !== 96 && packet[1] !== 224) return;
      if (!authorized()) { close(); return; }
      let rtp;
      try { rtp = RtpPacket.deSerialize(packet); } catch { return; }
      if (rtp.header.marker) { encoded++; firstFrame.resolve(true); }
      if (peer.connectionState !== 'connected') return;
      if (playoutExtensionId !== undefined) rtp.header.extensions.push({ id: playoutExtensionId, payload: playoutDelay });
      track.writeRtp(rtp);
    });
    await new Promise((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(0, '127.0.0.1', resolve);
    });
    if (closed) throw new Error('原生采集已停止。');
    socket.setRecvBufferSize(4 * 1024 * 1024);
    socket.on('error', close);
    // WGC rounds its minimum update interval against compositor refresh boundaries. A little
    // headroom avoids dropping the next real frame on a 120 Hz display.
    const captureRate = fps === 60 ? 72 : 144;
    // Select before transferring pixels. Give Media Foundation NV12 explicitly to avoid driver-dependent BGRA conversion.
    const capture = 'gfxcapture=hwnd=' + target.handle + ':max_framerate=' + captureRate +
      ':capture_cursor=0:width=' + width + ':height=' + height + ':resize_mode=scale' +
      `,select='isnan(prev_selected_t)+gt(floor(t*${fps}+0.5),floor(prev_selected_t*${fps}+0.5))',hwdownload,format=bgra,format=nv12`;
    // Media Foundation budgets against the capture filter's nominal rate before frame selection.
    const bitrate = fps === 60 ? '4M' : '9600k';
    child = spawn(target.binary, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-filter_complex', capture, '-an',
      '-c:v', 'h264_mf', '-hw_encoding', '1', '-scenario', 'display_remoting', '-rate_control', 'cbr',
      '-profile:v', '66', '-bf', '0', '-g', String(fps / 2), '-b:v', bitrate, '-enc_time_base', '1:90000', '-fps_mode', 'passthrough',
      '-f', 'rtp', '-rtpflags', 'skip_rtcp', '-payload_type', '96',
      'rtp://127.0.0.1:' + socket.address().port + '?pkt_size=1200'
    ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let diagnostics = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-1200); });
    child.once('error', close);
    child.once('close', code => {
      if (!closed && code && diagnostics.trim()) console.warn('原生编码器退出。', diagnostics.trim());
      close();
    });
    const wakeFrame = setTimeout(() => {
      if (closed || encoded || !authorized()) return;
      // Prompt a compositor pass when the static window hasn't produced its startup frame.
      void session.send('Page.captureScreenshot', { format: 'jpeg', quality: 35, optimizeForSpeed: true }).catch(() => {});
    }, 850);
    const timeout = setTimeout(() => firstFrame.resolve(false), 4200);
    try {
      if (!await firstFrame.promise || closed) throw new Error('原生采集或 H.264 硬件编码未就绪。');
    } finally {
      clearTimeout(wakeFrame);
      clearTimeout(timeout);
    }
  }

  async function start(offer, dimensions) {
    page.once('close', close);
    keepAlive();
    try {
      await bindGuard(dimensions.viewport);
      let publishing = false;
      // Start after DTLS connects so the receiver gets the initial keyframe even on a static desktop.
      peer.connectionStateChange.subscribe(state => {
        if (state !== 'connected' || closed || publishing) return;
        publishing = true;
        void publish(dimensions).catch(failure => {
          if (!closed) console.warn('原生推流启动失败。', failure.message);
          close();
        });
      });
      await peer.setRemoteDescription({ type: 'offer', sdp: h264Offer(offer) });
      await peer.setLocalDescription(await peer.createAnswer());
      const transceiver = peer.getTransceivers().find(row => row.sender === sender);
      playoutExtensionId = transceiver?.headerExtensions.find(extension => extension.uri === playoutDelayUri &&
        extension.id > 0 && extension.id < 15)?.id;
      if (closed || !authorized()) throw new Error('原生采集已停止。');
      return peer.localDescription.sdp;
    } catch (error) {
      await close();
      throw error;
    }
  }

  async function wheel(input, canDispatch) {
    const { result } = await session.send('Runtime.callFunctionOn', {
      executionContextId: contextId, functionDeclaration: 'function (input) { return globalThis.moraiNativeScroll?.(input); }',
      arguments: [{ value: input }], returnByValue: true
    });
    return finishRendererScroll(session, input, result.value, () => !closed && canDispatch(), inputScale);
  }

  return { page, start, close, keepAlive, wheel, diagnostics: () => ({ time: performance.now(), encoded }) };
}
