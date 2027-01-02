// Isomorphic MORAI Public Relay E2EE Client (Browser & Node.js 22+).
// Features:
// - Dual/multi-server Active-Standby automatic failover across identical relay nodes
// - 4-DH ECDH P-256 + AES-256-GCM end-to-end encryption with pinned Host static public key
// - Instant connection over E2EE WSS Relay (~1 RTT) + seamless background upgrade to WebRTC P2P/TURN DataChannel
// - Automatic fallback to WSS Relay if WebRTC DataChannel drops
// - Multiplexed HTTP request/response (streaming uploads & SSE) and WebSocket tunneling

import {
  computeKeyFingerprint,
  computeUserClientAuthProof,
  parseUserRelayKeyId,
  startClientHandshake
} from './tunnel-crypto.mjs';
import {
  MUX_FLAG_BINARY,
  MUX_FLAG_END,
  MUX_FLAG_WEB_PROBE,
  MUX_FLAG_WEB_STREAM,
  MUX_MAX_CHUNK_BYTES,
  MUX_TYPE,
  WEB_STREAM_WINDOW,
  chunkBinaryPayload,
  decodeMuxFrame,
  decodeMuxJson,
  decodeMuxText,
  encodeMuxFrame
} from './tunnel-mux.mjs';
import { uniqueRelayOrigins } from './relay-origins.mjs';

const textEncoder = new TextEncoder();

function relayWsUrl(origin) {
  const u = new URL(origin);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/ws/relay';
  u.search = '';
  u.hash = '';
  return u.toString();
}

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') return textEncoder.encode(data);
  return new Uint8Array(0);
}

function normalizeWsBinary(data) {
  if (data instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(data));
  if (data instanceof Uint8Array) return Promise.resolve(data);
  if (ArrayBuffer.isView(data)) return Promise.resolve(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return data.arrayBuffer().then(buf => new Uint8Array(buf));
  }
  return Promise.resolve(new Uint8Array(0));
}

function preferRelay(rtcMs, relayMs) {
  return rtcMs >= 160 && relayMs > 0 && relayMs + 80 <= rtcMs && relayMs <= rtcMs * .7;
}

// A CHANNEL_PROBE changes the host's default return path. Compare both paths
// with ordinary, channel-bound PINGs first, while the relay is still serving
// all requests. A lost trial must not trigger a reconnect or satisfy resume().
export function measureRtcUpgrade(token, finish, {
  now = Date.now, schedule = setTimeout, cancel = clearTimeout
} = {}) {
  const start = now();
  let rtcMs, relayMs, done = false;
  const timeout = schedule(() => decide(), 1500);
  timeout?.unref?.();
  function decide() {
    if (done) return;
    done = true;
    cancel(timeout);
    finish({ useRtc: Boolean(rtcMs && !preferRelay(rtcMs, relayMs)), rtcMs, relayMs });
  }
  return {
    pong(ts, channel) {
      if (ts !== token || done) return false;
      const elapsed = Math.max(1, now() - start);
      if (channel === 'rtc') rtcMs ??= elapsed;
      else if (channel === 'relay') relayMs ??= elapsed;
      if (rtcMs && (rtcMs < 160 || relayMs)) decide();
      return true;
    },
    stop() { done = true; cancel(timeout); }
  };
}

// Voice sessions are short and ordered. A congested chat subscription can
// stall a DataChannel or a shared WSS socket. Compare a separate connection
// to the same paired host before opening a stream, without sending any audio.
// A stream that has opened stays with its original client.
export function createVoiceRelayRoute(create, { now = Date.now, schedule = setTimeout, cancel = clearTimeout } = {}) {
  const idleMs = 45000;
  let probe, timer, measuring, retryAt = 0;

  function reset(delay = 0) {
    const old = probe;
    probe = undefined;
    measuring = undefined;
    cancel(timer);
    timer = undefined;
    retryAt = delay ? now() + delay : 0;
    old?.client?.close();
  }

  function expire(entry) {
    cancel(timer);
    entry.expires = now() + idleMs;
    timer = schedule(() => {
      if (probe !== entry) return;
      if (entry.client.busy()) expire(entry);
      else reset();
    }, idleMs);
    timer?.unref?.();
  }

  async function measure(origin) {
    const entry = { origin, client: null, ready: false };
    probe = entry;
    const failed = () => { if (probe === entry) reset(idleMs); };
    try {
      timer = schedule(failed, 6500);
      timer?.unref?.();
      const side = create(origin, () => queueMicrotask(failed));
      entry.client = side;
      await side.ensureConnected();
      if (probe !== entry) return;
      // A complete authenticated host round trip, not the TLS handshake or
      // a ping to the nearby relay.
      await side.resume();
      if (probe !== entry) return;
      const state = side.status();
      if (state.state !== 'connected' || state.transport !== 'relay' ||
          state.activeRelayOrigin !== origin || !(state.rttMs > 0)) return failed();
      entry.ready = true;
      expire(entry);
    } catch { failed(); }
  }

  // Only a previously selected, authenticated socket is reusable across a
  // heartbeat timeout. The host and key are fixed by the parent instance.
  // Do not extend the idle timer until a new utterance actually uses it.
  function reusable(origin) {
    if (!probe?.ready || !probe.selected || probe.expires <= now() ||
        probe.origin !== origin || probe.client.busy()) return false;
    const child = probe.client.status();
    return child.state === 'connected' && child.transport === 'relay' &&
      child.activeRelayOrigin === origin && child.rttMs > 0 && child.rttMs < 160;
  }

  function eligible(path, main) {
    const [pathname, query] = path.split('?', 2);
    return pathname === '/api/transcribe/stream' && new URLSearchParams(query).get('voice3') === '1' &&
      main.state === 'connected' && main.activeRelayOrigin &&
      ((main.transport === 'relay' && main.rttMs == null && reusable(main.activeRelayOrigin)) ||
       (['p2p', 'turn'].includes(main.transport) ? main.rttMs >= 160 :
        main.transport === 'relay' && main.rttMs >= (main.blocked ? 160 : 500)));
  }

  function select(path, main) {
    if (!eligible(path, main)) return;
    if (probe?.ready && !probe.client.busy() && (probe.expires <= now() || probe.origin !== main.activeRelayOrigin)) reset();
    if (!probe) {
      if (now() >= retryAt) measuring = measure(main.activeRelayOrigin);
      return;
    }
    if (!probe.ready || probe.origin !== main.activeRelayOrigin || probe.client.busy()) return;
    const other = probe.client.status();
    if (other.state !== 'connected' || other.transport !== 'relay' ||
        other.activeRelayOrigin !== probe.origin ||
        (main.rttMs != null && !preferRelay(main.rttMs, other.rttMs))) return;
    probe.selected = true;
    expire(probe);
    return probe.client;
  }

  async function beforeOpen(path, main) {
    const choice = select(path, main);
    // A normal first turn never waits for a comparison. With a multi-second
    // backlog the microphone is already buffering locally. Bound the wait
    // even if the first packet sent on the main connection is still pending.
    if (choice || !eligible(path, main) || (!main.blocked && main.rttMs < 1200) || !probe || probe.ready ||
        probe.origin !== main.activeRelayOrigin) return choice;
    const entry = probe;
    let deadline;
    try {
      await Promise.race([measuring, new Promise(resolve => {
        deadline = schedule(resolve, main.blocked ? 1100 : Math.min(1100, main.rttMs * .45));
      })]);
    } finally { cancel(deadline); }
    if (probe === entry && entry.ready) return select(path, main);
  }

  return {
    select, beforeOpen, reset, reusable,
    busy: () => Boolean(probe?.client?.busy()),
    status: () => probe?.ready ? { rttMs: probe.client.status().rttMs, inUse: probe.client.busy() } : undefined
  };
}

export function createRelayClient({
  hostId,
  hostPublicKey,
  relays,
  clientKeyPair,
  deviceName = 'MORAI 浏览器',
  servicePeer = false,
  share,
  platform = 'web',
  pairingCode = '',
  accessToken = '',
  sessionToken = '',
  enableP2p = true,
  connectTimeoutMs = 8000,
  WebSocketImpl = globalThis.WebSocket,
  RTCPeerConnectionImpl = globalThis.RTCPeerConnection,
  onStatusChange,
  onAuthError
}) {
  if (!hostId || !hostPublicKey || !Array.isArray(relays) || !relays.length) {
    throw new Error('缺少必要的公网主备中继配置或主机公钥。');
  }

  if (share) enableP2p = false;
  const relayList = uniqueRelayOrigins(relays);
  let relayIndex = 0;
  let currentPairingCode = pairingCode || '';
  let nextStreamId = 1;
  let closed = false;
  let state = 'idle'; // 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'auth_error' | 'closed'
  let transport = 'relay'; // 'relay' | 'p2p' | 'turn'
  let activeRelayOrigin = '';
  let activeNodeId = '';
  let hostInfo = null;
  let hostFingerprint = '';
  let lastError = '';
  let rttMs = null;
  let iceServers = [];

  let ws = null;
  let relayCipher = null;
  let rtcCipher = null;
  let rtcPeer = null;
  let rtcChannel = null;
  let rtcVerified = false;
  let rtcProbeNonce = '';
  let rtcTrial = null;
  let initialRtcMs = null;
  let webRelayUntil = 0;
  let pingTimer = null;
  let pingSequence = 0;
  let wakeProbe = null;
  let resumePromise = null;
  let expediteHandshake = null;
  let reconnectTimer = null;
  let connectPromise = null;
  let reconnectAttempt = 0;
  let lastStall = 0;
  let lastHeartbeatSent = 0;
  let lastVoiceOpen = 0;
  let voicePing;

  const httpPending = new Map(); // streamId -> { resolveHead, rejectHead, controller, closed, aborted }
  const wsPending = new Map();   // streamId -> { onOpen, onMessage, onClose, opened }
  const pendingPings = new Map();
  const voiceRoute = enableP2p ? createVoiceRelayRoute((origin, failed) => createRelayClient({
    // Reuse the active pairing and node. Never reuse a one-time pairing code
    // or give the probe its own WebRTC upgrade or an unbounded retry loop.
    hostId, hostPublicKey, relays: [origin], clientKeyPair, deviceName, platform,
    accessToken, sessionToken, WebSocketImpl, enableP2p: false,
    connectTimeoutMs: Math.min(connectTimeoutMs, 3000),
    onStatusChange: update => {
      if (['closed', 'reconnecting', 'auth_error'].includes(update.state)) failed();
    }
  })) : null;

  void computeKeyFingerprint(hostPublicKey).then(fp => { hostFingerprint = fp; }).catch(() => {});

  function snapshot() {
    return {
      state,
      transport,
      hostId,
      hostFingerprint,
      machineName: hostInfo?.machineName || '',
      deviceId: hostInfo?.deviceId || '',
      ...(share && { share: hostInfo?.share }),
      activeRelayOrigin,
      activeNodeId,
      relays: [...relayList],
      rttMs,
      voiceRelay: voiceRoute?.status(),
      lastError,
      iceServers: [...iceServers],
      policy: hostInfo?.policy || null
    };
  }

  function emitStatus() {
    if (state === 'auth_error') voiceRoute?.reset();
    onStatusChange?.(snapshot());
  }

  function failAllStreams(reason) {
    const err = Object.assign(new Error(reason || '公网加密连接已断开。'), { code: 'TUNNEL_DISCONNECTED' });
    for (const [id, entry] of [...httpPending]) {
      httpPending.delete(id);
      if (!entry.headResolved) entry.rejectHead?.(err);
      else {
        try { entry.onError?.(err); } catch {}
      }
    }
    for (const [id, entry] of [...wsPending]) {
      wsPending.delete(id);
      try { entry.onClose?.(1006, reason || 'TUNNEL_DISCONNECTED'); } catch {}
    }
    pendingPings.clear();
  }

  function teardownRtc() {
    webRelayUntil = 0;
    rtcTrial?.stop();
    rtcTrial = null;
    initialRtcMs = null;
    rtcVerified = false;
    rtcProbeNonce = '';
    if (transport === 'p2p' || transport === 'turn') {
      transport = 'relay';
      emitStatus();
    }
    if (rtcChannel) {
      try { rtcChannel.close(); } catch {}
      rtcChannel = null;
    }
    if (rtcPeer) {
      try { rtcPeer.close(); } catch {}
      rtcPeer = null;
    }
  }

  function teardownActiveConnection(reason = 'DISCONNECTED', preserveVoice = false) {
    if (!(preserveVoice && voiceRoute?.reusable(activeRelayOrigin))) {
      voiceRoute?.reset();
      lastVoiceOpen = 0;
    }
    voicePing?.finish(false);
    lastHeartbeatSent = 0;
    if (reason === 'SWITCH_RELAY' || reason === 'REPAIR') lastStall = 0;
    rttMs = null;
    clearInterval(pingTimer);
    pingTimer = null;
    wakeProbe?.finish(false);
    teardownRtc();
    relayCipher?.close();
    rtcCipher?.close();
    relayCipher = null;
    rtcCipher = null;
    if (ws) {
      const target = ws;
      ws = null;
      try { target.close(1000, 'CLOSE'); } catch {}
    }
    failAllStreams(reason);
  }

  async function sendMux(type, streamId, payload = null, flags = 0, forceChannel = null) {
    if (closed || !relayCipher) {
      throw Object.assign(new Error('公网加密通道尚未就绪。'), { code: 'TUNNEL_NOT_READY' });
    }
    const session = relayCipher;
    const plain = encodeMuxFrame(type, streamId, payload, flags);
    const useRtc = forceChannel === 'rtc' ||
      (forceChannel !== 'relay' && rtcVerified && rtcChannel?.readyState === 'open' && rtcCipher && !rtcCipher.isClosed);

    if (useRtc) {
      try {
        const encrypted = await rtcCipher.encrypt(plain);
        if (relayCipher === session && rtcChannel?.readyState === 'open') {
          rtcChannel.send(encrypted);
          return;
        }
      } catch {
        if (relayCipher === session) teardownRtc();
        if (forceChannel === 'rtc') return;
      }
    }
    if (forceChannel === 'rtc') return;
    const encrypted = await session.encrypt(plain);
    if (relayCipher !== session || !ws || ws.readyState !== 1) {
      throw Object.assign(new Error('公网中继连接已断开。'), { code: 'TUNNEL_DISCONNECTED' });
    }
    ws.send(encrypted);
  }

  async function detectRtcPathKind(peer) {
    if (!peer || typeof peer.getStats !== 'function') return 'p2p';
    try {
      const stats = await peer.getStats();
      const map = new Map();
      stats.forEach((value, key) => map.set(key, value));
      let selectedPair = null;
      for (const report of map.values()) {
        if (report.type === 'transport' && report.selectedCandidatePairId) {
          selectedPair = map.get(report.selectedCandidatePairId);
          break;
        }
        if (report.type === 'candidate-pair' && (report.selected || report.nominated) && report.state === 'succeeded') {
          selectedPair = report;
        }
      }
      if (selectedPair) {
        const local = map.get(selectedPair.localCandidateId);
        const remote = map.get(selectedPair.remoteCandidateId);
        if (local?.candidateType === 'relay' || remote?.candidateType === 'relay') return 'turn';
      }
    } catch { /* default p2p */ }
    return 'p2p';
  }

  function handleMuxPlain(plainBytes, sourceChannel) {
    let frame;
    try {
      frame = decodeMuxFrame(plainBytes);
    } catch {
      handleConnectionLost('INVALID_MUX_FRAME', true);
      return;
    }

    const { type, flags, streamId, payload } = frame;

    if (type === MUX_TYPE.PONG) {
      const msg = decodeMuxJson(payload);
      if (rtcTrial?.pong(msg.ts, sourceChannel)) return;
      if (voicePing?.ts === msg.ts) {
        voicePing.finish(true);
        return;
      }
      const sentAt = pendingPings.get(msg.ts);
      if (sentAt !== undefined) {
        for (const id of pendingPings.keys()) {
          if (id <= msg.ts) pendingPings.delete(id);
        }
        if (wakeProbe?.ts === msg.ts) wakeProbe.finish(true);
        lastHeartbeatSent = sentAt;
        rttMs = Math.max(1, Math.round(Date.now() - sentAt));
        if (rttMs >= 1200) lastStall = Date.now();
        emitStatus();
      }
      return;
    }

    if (type === MUX_TYPE.CHANNEL_PROBE_ACK && sourceChannel === 'rtc') {
      const msg = decodeMuxJson(payload);
      if (rtcProbeNonce && msg.nonce === rtcProbeNonce && rtcChannel?.readyState === 'open') {
        rtcVerified = true;
        void detectRtcPathKind(rtcPeer).then(kind => {
          if (rtcVerified) {
            transport = kind;
            rttMs = initialRtcMs;
            emitStatus();
          }
        });
      }
      return;
    }

    if (type === MUX_TYPE.HTTP_RES_HEAD) {
      const entry = httpPending.get(streamId);
      if (!entry || entry.headResolved) return;
      entry.headResolved = true;
      const head = decodeMuxJson(payload);
      entry.resolveHead?.(head);
      return;
    }

    if (type === MUX_TYPE.HTTP_RES_BODY) {
      const entry = httpPending.get(streamId);
      if (!entry) return;
      if (payload.byteLength) entry.onChunk?.(payload);
      if (flags & MUX_FLAG_END) {
        httpPending.delete(streamId);
        entry.onEnd?.();
      }
      return;
    }

    if (type === MUX_TYPE.WS_OPENED) {
      const entry = wsPending.get(streamId);
      if (!entry) return;
      if (entry.voice) {
        lastVoiceOpen = Date.now();
        if (lastVoiceOpen - entry.startedAt >= 1200) lastStall = lastVoiceOpen;
      }
      entry.opened = true;
      entry.onOpen?.();
      return;
    }

    if (type === MUX_TYPE.WS_MSG) {
      const entry = wsPending.get(streamId);
      if (!entry) return;
      entry.received = true;
      const isBinary = Boolean(flags & MUX_FLAG_BINARY);
      if (entry.web && isBinary && (flags & MUX_FLAG_WEB_STREAM)) {
        // An RTC packet can still arrive after its relay replacement. Hand
        // each byte to the loopback socket exactly once, in HTTP wire order.
        const web = entry.web;
        const seq = payload.length >= 5 ? new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0) : Infinity;
        if (seq < web.next || web.pending.has(seq)) return;
        if (seq - web.next >= WEB_STREAM_WINDOW) {
          wsPending.delete(streamId);
          void sendMux(MUX_TYPE.WS_CLOSE, streamId, {}, 0, 'relay').catch(() => {});
          entry.onClose?.(1002, 'WEB_STREAM_SEQUENCE');
          return;
        }
        // A delayed relay sample won against a still-open DataChannel.
        // The next write receipt moves just the web downlinks to WSS. Keep
        // chat/voice on their own routes and avoid bouncing on every seek.
        if (sourceChannel === 'relay' && (flags & MUX_FLAG_WEB_PROBE)) webRelayUntil = Date.now() + 30000;
        const route = sourceChannel === 'rtc' ? transport : 'relay';
        web.pending.set(seq, { bytes: payload.subarray(4), route });
        while (web.pending.has(web.next)) {
          const packet = web.pending.get(web.next);
          web.pending.delete(web.next++);
          entry.onMessage?.(packet.bytes, true, packet.route);
        }
        return;
      }
      entry.onMessage?.(isBinary ? payload : decodeMuxText(payload), isBinary, sourceChannel === 'rtc' ? transport : 'relay');
      return;
    }

    if (type === MUX_TYPE.WS_CLOSE) {
      const entry = wsPending.get(streamId);
      if (!entry) return;
      wsPending.delete(streamId);
      const info = decodeMuxJson(payload);
      entry.onClose?.(info.code || 1000, info.reason || '');
    }
  }

  async function startP2pUpgrade(socket, assignedIceServers) {
    if (closed || !enableP2p || hostInfo?.enableP2p === false || typeof RTCPeerConnectionImpl !== 'function') return;
    if (ws !== socket || !rtcCipher) return;
    teardownRtc();
    try {
      const peer = new RTCPeerConnectionImpl({ iceServers: assignedIceServers || [] });
      rtcPeer = peer;

      const sendIce = candidate => {
        if (closed || rtcPeer !== peer || ws !== socket || socket.readyState !== 1 || !candidate?.candidate) return;
        socket.send(JSON.stringify({
          type: 'signal.ice',
          candidate: {
            candidate: candidate.candidate,
            sdpMid: candidate.sdpMid,
            sdpMLineIndex: candidate.sdpMLineIndex
          }
        }));
      };

      if (typeof peer.addEventListener === 'function') {
        peer.addEventListener('icecandidate', ev => sendIce(ev.candidate));
        peer.addEventListener('connectionstatechange', () => {
          if (rtcPeer !== peer) return;
          if (['failed', 'closed', 'disconnected'].includes(peer.connectionState)) teardownRtc();
        });
      } else if (peer.onIceCandidate?.subscribe) {
        peer.onIceCandidate.subscribe(sendIce);
        peer.connectionStateChange?.subscribe(s => {
          if (rtcPeer === peer && ['failed', 'closed', 'disconnected'].includes(s)) teardownRtc();
        });
      }

      const channel = peer.createDataChannel('morai-e2ee', { ordered: true });
      rtcChannel = channel;
      if ('binaryType' in channel) channel.binaryType = 'arraybuffer';

      let rechecked = false;
      const onOpen = () => {
        if (closed || rtcChannel !== channel || !rtcCipher || rtcTrial || rtcProbeNonce) return;
        const ts = ++pingSequence;
        rtcTrial = measureRtcUpgrade(ts, ({ useRtc, rtcMs, relayMs }) => {
          if (closed || rtcChannel !== channel || ws !== socket) return;
          rtcTrial = null;
          const speaking = [...wsPending.values()].some(entry => entry.voice);
          // The first SCTP packet can include a full startup retransmission.
          // Check a slow but working path once more without blocking the relay.
          if (!useRtc && rtcMs && !rechecked && !speaking && channel.readyState === 'open') {
            rechecked = true;
            onOpen();
            return;
          }
          if (!useRtc || speaking) {
            if (relayMs) rttMs = relayMs;
            teardownRtc();
            emitStatus();
            return;
          }
          initialRtcMs = rtcMs;
          rtcProbeNonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
          void sendMux(MUX_TYPE.CHANNEL_PROBE, 0, { nonce: rtcProbeNonce }, 0, 'rtc')
            .catch(() => { if (rtcChannel === channel) teardownRtc(); });
        });
        for (const path of ['relay', 'rtc']) {
          void sendMux(MUX_TYPE.PING, 0, { ts }, 0, path).catch(() => {});
        }
      };

      const onMessage = rawData => {
        if (closed || rtcChannel !== channel || !rtcCipher) return;
        const cipher = rtcCipher;
        void normalizeWsBinary(rawData)
          .then(bytes => cipher.decrypt(bytes))
          .then(plain => { if (rtcChannel === channel) handleMuxPlain(plain, 'rtc'); })
          .catch(() => { if (rtcChannel === channel) teardownRtc(); });
      };

      const onClose = () => {
        if (rtcChannel === channel) teardownRtc();
      };

      if (typeof channel.addEventListener === 'function') {
        channel.addEventListener('open', onOpen);
        channel.addEventListener('message', ev => onMessage(ev.data));
        channel.addEventListener('close', onClose);
        channel.addEventListener('error', onClose);
      } else if (channel.stateChanged?.subscribe) {
        channel.stateChanged.subscribe(s => {
          if (s === 'open') onOpen();
          else if (s === 'closed') onClose();
        });
        channel.onMessage?.subscribe(onMessage);
      }

      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      if (closed || rtcPeer !== peer || ws !== socket || socket.readyState !== 1) return;
      socket.send(JSON.stringify({
        type: 'signal.offer',
        sdp: peer.localDescription?.sdp || offer.sdp
      }));
    } catch {
      if (ws === socket) teardownRtc();
    }
  }

  function handleConnectionLost(reason, rotateNode = false) {
    if (closed || state === 'auth_error') return;
    // Keep live WebRTC P2P DataChannel alive if it's still open while signaling reconnects?
    // For strict cipher/session consistency on failover, cleanly rebuild session on next available node.
    teardownActiveConnection(reason);
    lastError = reason || '连接中断';
    if (rotateNode && relayList.length > 1) {
      relayIndex = (relayIndex + 1) % relayList.length;
    }
    state = 'reconnecting';
    emitStatus();
    scheduleReconnect();
  }

  function scheduleReconnect() {
    if (closed || state === 'auth_error') return;
    clearTimeout(reconnectTimer);
    const delayMs = Math.min(10_000, 500 * (2 ** Math.min(reconnectAttempt++, 4)));
    reconnectTimer = setTimeout(() => {
      if (!closed && state !== 'connected' && state !== 'auth_error') {
        void connect().catch(() => {});
      }
    }, delayMs);
    reconnectTimer.unref?.();
  }

  function attemptSingleRelay(origin, timeoutMs) {
    return new Promise((resolveAttempt, rejectAttempt) => {
      let settled = false;
      let handshake = null;
      let assignedIce = [];
      let wakeTimer;

      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(wakeTimer);
        expediteHandshake = null;
        if (ws === socket) {
          ws = null;
        }
        try { socket.close(); } catch {}
        rejectAttempt(err);
      };

      const finishResolve = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(wakeTimer);
        expediteHandshake = null;
        resolveAttempt();
      };

      let socket;
      try {
        socket = new WebSocketImpl(relayWsUrl(origin));
        if ('binaryType' in socket) socket.binaryType = 'arraybuffer';
      } catch (err) {
        return rejectAttempt(err);
      }
      ws = socket;

      const timer = setTimeout(() => {
        finishReject(Object.assign(new Error(`连接中继节点 ${origin} 超时`), { code: 'CONNECT_TIMEOUT' }));
      }, timeoutMs);
      timer.unref?.();
      // Give a handshake started on the previous network a short chance to finish.
      expediteHandshake = () => {
        wakeTimer ??= setTimeout(() => {
          finishReject(Object.assign(new Error('恢复连接超时'), { code: 'RESUME_TIMEOUT' }));
        }, probeTimeout());
      };

      const onMsg = async (rawData, isBinaryHint) => {
        if (ws !== socket || closed) return;
        const isBinary = typeof isBinaryHint === 'boolean'
          ? isBinaryHint
          : typeof rawData !== 'string';

        if (isBinary) {
          const cipher = relayCipher;
          if (!cipher) return;
          try {
            const bytes = await normalizeWsBinary(rawData);
            const plain = await cipher.decrypt(bytes);
            if (ws === socket) handleMuxPlain(plain, 'relay');
          } catch (err) {
            if (ws === socket) handleConnectionLost(err?.message || '密文校验失败', true);
          }
          return;
        }

        let msg;
        try {
          msg = JSON.parse(typeof rawData === 'string' ? rawData : rawData.toString('utf8'));
        } catch {
          return;
        }
        if (!msg?.type) return;

        if (msg.type === 'relay.hello') {
          activeNodeId = msg.nodeId || '';
          if (share) {
            socket.send(JSON.stringify({ type: 'client.connect', hostId, shareId: share.id, visitorId: share.visitorId }));
            return;
          }
          const keyId = parseUserRelayKeyId(accessToken);
          if (keyId) {
            const clientProof = await computeUserClientAuthProof({
              rawKey: accessToken,
              hostId,
              challenge: msg.challenge || ''
            });
            if (ws !== socket || closed) return;
            socket.send(JSON.stringify({
              type: 'client.connect',
              hostId,
              keyId,
              clientProof
            }));
          } else {
            socket.send(JSON.stringify({
              type: 'client.connect',
              hostId,
              ...(accessToken ? { accessToken } : {}),
              ...(sessionToken ? { sessionToken } : {})
            }));
          }
          return;
        }

        if (msg.type === 'connect.assigned') {
          assignedIce = Array.isArray(msg.iceServers) ? msg.iceServers : [];
          iceServers = assignedIce;
          activeNodeId = msg.nodeId || activeNodeId;
          try {
            handshake = await startClientHandshake({
              hostId,
              connectionId: msg.connectionId,
              hostStaticPubB64: hostPublicKey,
              clientKeyPair,
              clientMeta: share ? { shareToken: share.token } : {
                deviceName,
                platform,
                ...(servicePeer ? { servicePeer: true } : {}),
                ...(currentPairingCode ? { pairingCode: currentPairingCode } : {})
              }
            });
            if (ws !== socket || closed) return;
            socket.send(JSON.stringify({
              type: 'handshake.init',
              payload: handshake.message1
            }));
          } catch (err) {
            finishReject(err);
          }
          return;
        }

        if (msg.type === 'handshake.resp' && handshake) {
          try {
            const result = await handshake.finish(msg.payload);
            if (ws !== socket || closed) {
              result.relayCipher.close();
              result.rtcCipher.close();
              return;
            }
            relayCipher = result.relayCipher;
            rtcCipher = result.rtcCipher;
            hostInfo = result.hostInfo;
            if (Array.isArray(hostInfo?.relays) && hostInfo.relays.length) {
              for (const r of uniqueRelayOrigins(hostInfo.relays)) {
                if (!relayList.includes(r)) relayList.push(r);
              }
            }
            if (activeRelayOrigin !== origin) voiceRoute?.reset();
            activeRelayOrigin = origin;
            transport = 'relay';
            state = 'connected';
            lastError = '';
            reconnectAttempt = 0;
            // Clear one-time/initial pairing code from memory after device is registered
            currentPairingCode = '';
            emitStatus();

            clearInterval(pingTimer);
            pingTimer = setInterval(() => {
              if (closed || !relayCipher || resumePromise) return;
              // Two missing heartbeats warrant a bounded check even without a wake event.
              if (pendingPings.size >= 2) {
                if (!voiceRoute?.busy()) void resume().catch(() => {});
              }
              else ping();
            }, 15_000);
            pingTimer.unref?.();
            // Measure during the normal UI handshake, before a first tap on
            // the microphone. The dedicated connection measures via resume().
            if (voiceRoute) ping();

            finishResolve();
            void startP2pUpgrade(socket, assignedIce);
          } catch (err) {
            if (ws !== socket || closed) return;
            if (err?.code === 'PEER_IDENTITY_MISMATCH') {
              state = 'auth_error';
              lastError = err.message;
              emitStatus();
              onAuthError?.(err);
            }
            finishReject(err);
          }
          return;
        }

        if (msg.type === 'handshake.reject') {
          const err = Object.assign(new Error(msg.message || '设备未授权'), {
            code: msg.code || 'AUTH_REQUIRED',
            terminal: ['AUTH_REQUIRED', 'DEVICE_REVOKED', 'PEER_IDENTITY_MISMATCH', 'SHARE_CLOSED'].includes(msg.code)
          });
          if (err.terminal) {
            state = 'auth_error';
            lastError = err.message;
            emitStatus();
            onAuthError?.(err);
          }
          finishReject(err);
          return;
        }

        if (msg.type === 'error') {
          const terminalCodes = ['RELAY_AUTH_FAILED', 'SUBSCRIPTION_EXPIRED', 'ACCOUNT_SUSPENDED', 'KEY_REVOKED', 'SHARE_CLOSED'];
          const err = Object.assign(new Error(msg.message || msg.code || '中继连接失败'), {
            code: msg.code || 'RELAY_ERROR',
            terminal: terminalCodes.includes(msg.code)
          });
          if (err.terminal) {
            state = 'auth_error';
            lastError = err.message;
            emitStatus();
            onAuthError?.(err);
          }
          finishReject(err);
          return;
        }

        if (msg.type === 'signal.answer' && rtcPeer && typeof msg.sdp === 'string') {
          void rtcPeer.setRemoteDescription({ type: 'answer', sdp: msg.sdp }).catch(() => {
            if (ws === socket) teardownRtc();
          });
          return;
        }

        if (msg.type === 'signal.ice' && rtcPeer && msg.candidate?.candidate) {
          void rtcPeer.addIceCandidate(msg.candidate).catch(() => {});
          return;
        }

        if (msg.type === 'peer.closed') {
          if (!settled) {
            finishReject(Object.assign(new Error(msg.reason || '对端已关闭连接'), { code: msg.reason || 'PEER_CLOSED' }));
          } else {
            handleConnectionLost(msg.reason || '连接已断开', true);
          }
        }
      };

      const onClose = () => {
        if (!settled) {
          finishReject(Object.assign(new Error(`无法连接中继节点 ${origin}`), { code: 'RELAY_UNREACHABLE' }));
        } else if (ws === socket) {
          handleConnectionLost(`中继节点 ${origin} 连接中断`, true);
        }
      };

      const onError = () => {
        if (!settled) {
          finishReject(Object.assign(new Error(`中继节点 ${origin} 网络错误`), { code: 'RELAY_UNREACHABLE' }));
        }
      };

      if (typeof socket.on === 'function') {
        socket.on('message', (data, isBinary) => { void onMsg(data, isBinary); });
        socket.on('close', onClose);
        socket.on('error', onError);
      } else {
        socket.addEventListener('message', ev => { void onMsg(ev.data); });
        socket.addEventListener('close', onClose);
        socket.addEventListener('error', onError);
      }
    });
  }

  async function connect({ foreground = false } = {}) {
    if (closed) throw Object.assign(new Error('客户端已关闭。'), { code: 'CLIENT_CLOSED' });
    if (state === 'connected' && relayCipher) return snapshot();
    if (connectPromise) return connectPromise;
    clearTimeout(reconnectTimer);

    connectPromise = (async () => {
      state = state === 'reconnecting' ? 'reconnecting' : 'connecting';
      emitStatus();
      let lastErr = null;
      let retried = false;
      const total = relayList.length;
      for (let i = 0; i < total; i++) {
        if (closed) break;
        const idx = (relayIndex + i) % total;
        const origin = relayList[idx];
        try {
          // On wake, try an alternate node promptly if the old route is unreachable.
          const timeout = foreground && i + 1 < total ? Math.min(connectTimeoutMs, 3000) : connectTimeoutMs;
          await attemptSingleRelay(origin, timeout);
          relayIndex = idx;
          return snapshot();
        } catch (err) {
          lastErr = err;
          if (err?.terminal || state === 'auth_error') {
            throw err;
          }
          if (err?.code === 'RESUME_TIMEOUT' && !retried && i === total - 1) {
            // A single-node profile still needs one fresh attempt after sleep.
            retried = true;
            i--;
          }
        }
      }
      if (!closed && state !== 'auth_error') {
        lastError = lastErr?.message || '所有公网中继节点均暂不可达。';
        state = 'reconnecting';
        emitStatus();
        scheduleReconnect();
      }
      throw lastErr || new Error('所有公网中继节点均暂不可达。');
    })().finally(() => {
      connectPromise = null;
    });

    return connectPromise;
  }

  function ping() {
    // The host echoes this token. A pre-sleep PONG must never satisfy a new probe.
    const ts = ++pingSequence;
    pendingPings.set(ts, Date.now());
    void sendMux(MUX_TYPE.PING, 0, { ts }).catch(() => {
      if (wakeProbe?.ts === ts) wakeProbe.finish(false);
    });
    return ts;
  }

  function probeTimeout() {
    return Math.min(3000, Math.max(1500, 4 * (rttMs || 0)));
  }

  function probeConnection() {
    if (ws?.readyState !== 1) return Promise.resolve(false);
    return new Promise(resolve => {
      const ts = ping();
      const timer = setTimeout(() => finish(false), probeTimeout());
      function finish(alive) {
        clearTimeout(timer);
        wakeProbe = null;
        resolve(alive);
      }
      wakeProbe = { ts, finish };
    });
  }

  // A suspended WebView can retain an OPEN socket long after the network changed.
  // Share one end-to-end check and keep healthy SSE, voice and terminal streams.
  function resume() {
    if (closed || state === 'auth_error') return Promise.resolve(snapshot());
    reconnectAttempt = 0;
    if (state !== 'connected' || !relayCipher) {
      expediteHandshake?.();
      return connect({ foreground: true });
    }
    if (resumePromise) return resumePromise;
    const socket = ws;
    resumePromise = probeConnection().then(alive => {
      if (closed || state === 'auth_error') return snapshot();
      if (!alive && ws === socket) {
        if (voiceRoute?.busy()) return snapshot();
        lastStall = Date.now();
        state = 'reconnecting';
        teardownActiveConnection('连接无响应，正在重新连接。', true);
      }
      return connect({ foreground: true });
    }).finally(() => { resumePromise = null; });
    return resumePromise;
  }

  async function ensureConnected() {
    // Gate new requests only. Never replay a write already sent to the old session.
    if (resumePromise) await resumePromise;
    if (state === 'connected' && relayCipher) return;
    if (state === 'auth_error') throw Object.assign(new Error(lastError), { code: 'AUTH_REQUIRED' });
    await connect();
  }

  async function switchRelay(targetOrigin) {
    const idx = relayList.indexOf(targetOrigin);
    if (idx < 0) return snapshot();
    relayIndex = idx;
    teardownActiveConnection('SWITCH_RELAY');
    state = 'connecting';
    emitStatus();
    return connect();
  }

  async function repairWithCode(code) {
    currentPairingCode = String(code || '').trim();
    if (state === 'auth_error') state = 'idle';
    teardownActiveConnection('REPAIR');
    return connect();
  }

  async function requestStream({ method = 'GET', path, headers = {}, body = null, signal = null, relayOnly = false, onChunk, onEnd, onError }) {
    await ensureConnected();
    const streamId = nextStreamId++;
    if (nextStreamId > 0x7fffffff) nextStreamId = 1;

    let headResolved = false;
    let resolveHead;
    let rejectHead;
    const headPromise = new Promise((res, rej) => {
      resolveHead = res;
      rejectHead = rej;
    });

    const entry = {
      startedAt: Date.now(),
      subscription: method === 'GET' && (path === '/api/activity/events' || /\/threads\/[^/]+\/stream(?:\?|$)/.test(path)),
      get headResolved() { return headResolved; },
      set headResolved(v) { headResolved = v; },
      resolveHead,
      rejectHead,
      onChunk,
      onEnd,
      onError
    };
    httpPending.set(streamId, entry);

    const abort = () => {
      if (!httpPending.has(streamId)) return;
      httpPending.delete(streamId);
      const err = Object.assign(new Error('请求已取消。'), { name: 'AbortError' });
      if (!headResolved) rejectHead(err);
      else onError?.(err);
      void sendMux(MUX_TYPE.HTTP_REQ_ABORT, streamId).catch(() => {});
    };

    if (signal) {
      if (signal.aborted) {
        abort();
        return headPromise;
      }
      signal.addEventListener('abort', abort, { once: true });
    }

    async function sendRequest() {
      const isFile = typeof Blob !== 'undefined' && body instanceof Blob;
      let data = body;
      if (!isFile) {
        data = ArrayBuffer.isView(body) || body instanceof ArrayBuffer ? toUint8Array(body) : textEncoder.encode(String(body ?? ''));
      }
      const size = isFile ? data.size : data.byteLength;
      // A pending P2P upgrade must not let later file chunks overtake the first ones.
      const channel = relayOnly || (isFile && !rtcVerified) ? 'relay' : null;
      const buffered = () => (channel === 'relay' || !rtcVerified ? ws : rtcChannel)?.bufferedAmount;
      await sendMux(MUX_TYPE.HTTP_REQ_HEAD, streamId, { method, path, headers }, size ? 0 : MUX_FLAG_END, channel);

      for (let offset = 0; offset < size; offset += MUX_MAX_CHUNK_BYTES) {
        // Pace the upload before reading more data from the phone's file system.
        while (isFile && httpPending.has(streamId) && buffered() > 1024 * 1024) {
          await new Promise(resolve => setTimeout(resolve, 15));
        }
        if (!httpPending.has(streamId)) return;
        const end = Math.min(offset + MUX_MAX_CHUNK_BYTES, size);
        const chunk = isFile ? new Uint8Array(await data.slice(offset, end).arrayBuffer()) : data.subarray(offset, end);
        if (!httpPending.has(streamId)) return;
        await sendMux(MUX_TYPE.HTTP_REQ_BODY, streamId, chunk, end === size ? MUX_FLAG_END : 0, channel);
      }
    }

    try {
      const [head] = await Promise.all([headPromise, sendRequest()]);
      return { streamId, status: head.status || 200, headers: head.headers || {}, abort };
    } catch (error) {
      abort();
      throw error;
    }
  }

  async function fetchOverTunnel(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = {};
    if (options.headers) {
      if (typeof Headers !== 'undefined' && options.headers instanceof Headers) {
        options.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
      } else if (Array.isArray(options.headers)) {
        for (const [k, v] of options.headers) headers[String(k).toLowerCase()] = String(v);
      } else {
        for (const [k, v] of Object.entries(options.headers)) {
          if (v !== undefined && v !== null) headers[k.toLowerCase()] = String(v);
        }
      }
    }

    let streamController = null;
    const earlyChunks = [];
    let earlyEnded = false;
    let earlyError = null;

    const { status, headers: resHeaders, abort } = await requestStream({
      method,
      path,
      headers,
      body: options.body ?? null,
      signal: options.signal ?? null,
      relayOnly: options.relayOnly,
      onChunk(chunk) {
        const copy = new Uint8Array(chunk);
        if (streamController) {
          try { streamController.enqueue(copy); } catch {}
        } else {
          earlyChunks.push(copy);
        }
      },
      onEnd() {
        if (streamController) {
          try { streamController.close(); } catch {}
        } else {
          earlyEnded = true;
        }
      },
      onError(err) {
        if (streamController) {
          try { streamController.error(err); } catch {}
        } else {
          earlyError = err;
        }
      }
    });

    const readable = new ReadableStream({
      start(controller) {
        streamController = controller;
        for (const chunk of earlyChunks) controller.enqueue(chunk);
        earlyChunks.length = 0;
        if (earlyError) controller.error(earlyError);
        else if (earlyEnded) controller.close();
      },
      cancel() {
        abort();
      }
    });

    const responseHeaders = new Headers();
    for (const [k, v] of Object.entries(resHeaders)) {
      try { responseHeaders.set(k, v); } catch {}
    }

    return new Response(status === 204 || status === 304 ? null : readable, {
      status,
      headers: responseHeaders
    });
  }

  // Heartbeats are 15 s apart. A sample from before a large chat update
  // can be misleading even if no previous speech stream has stalled.
  // This probe cannot trigger a reconnect or resolve wakeProbe.
  function responsiveForVoice() {
    if (voicePing) return voicePing.promise;
    const ts = ++pingSequence;
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    function finish(ok) {
      if (voicePing?.ts !== ts) return;
      clearTimeout(timeout);
      voicePing = undefined;
      resolve(ok);
    }
    const timeout = setTimeout(() => finish(false), 230);
    voicePing = { ts, finish, promise };
    void sendMux(MUX_TYPE.PING, 0, { ts }).catch(() => finish(false));
    return promise;
  }

  async function openWebSocket(path, { onOpen, onMessage, onClose }) {
    await ensureConnected();
    const speech = path.split('?', 1)[0] === '/api/transcribe/stream';
    // Keep requests (including POSTs) and write receipts on one reliable
    // channel. Only version-aware peers may move response bytes to WebRTC.
    const web = path.split('?', 1)[0] === '/api/workspace-web/ws';
    const channel = web ? 'relay' : null;
    const routedSpeech = speech && voiceRoute && new URLSearchParams(path.split('?', 2)[1]).get('voice3') === '1';
    if (routedSpeech) {
      const main = snapshot();
      const now = Date.now();
      // Include unanswered heartbeats and requests waiting for their first
      // byte. A healthy long-lived subscription is not a stalled request.
      let backlog = 0;
      for (const time of pendingPings.values()) backlog = Math.max(backlog, now - time);
      for (const entry of httpPending.values()) {
        if (!entry.headResolved) backlog = Math.max(backlog, now - entry.startedAt);
      }
      const canReuse = main.rttMs == null && voiceRoute.reusable(main.activeRelayOrigin);
      // Check cold starts only. Do not delay consecutive short utterances.
      const stale = now - lastHeartbeatSent >= 2500 || now - lastStall < 120000;
      if (!canReuse && (main.rttMs == null || stale) &&
          !(main.rttMs >= 1200) && backlog < 1200) {
        if ((main.rttMs == null || now - lastVoiceOpen >= 8000) && !await responsiveForVoice()) {
          lastStall = Date.now();
          main.rttMs = Math.max(main.rttMs || 0, Date.now() - now);
          main.blocked = true;
        }
      }
      if (closed || state !== 'connected' || activeRelayOrigin !== main.activeRelayOrigin) {
        throw Object.assign(new Error('听写连接已变更。'), { code: 'TUNNEL_DISCONNECTED' });
      }
      if (backlog >= 1200) main.rttMs = Math.max(main.rttMs || 0, backlog);
      const voice = await voiceRoute.beforeOpen(path, main);
      if (voice && !closed && state === 'connected' && activeRelayOrigin === main.activeRelayOrigin) {
        return voice.openWebSocket(path, {
          onOpen: () => { lastVoiceOpen = Date.now(); onOpen?.(); },
          onMessage, onClose
        });
      }
      await ensureConnected();
    }
    const streamId = nextStreamId++;
    if (nextStreamId > 0x7fffffff) nextStreamId = 1;
    wsPending.set(streamId, {
      onOpen, onMessage, onClose, opened: false,
      web: web ? { next: 0, pending: new Map() } : null,
      voice: speech, startedAt: Date.now()
    });
    await sendMux(MUX_TYPE.WS_OPEN, streamId, web ? { path, webStream: 1, webProbe: 1 } : { path }, 0, channel);
    return {
      webEarly: web && hostInfo?.webEarly === 1,
      send(data) {
        if (!wsPending.has(streamId)) return;
        const isBinary = typeof data !== 'string';
        const bytes = isBinary ? toUint8Array(data) : textEncoder.encode(data);
        const direct = web && rtcVerified && (transport === 'p2p' || transport === 'turn') &&
          rtcChannel?.readyState === 'open' && Date.now() >= webRelayUntil;
        const flags = (isBinary ? MUX_FLAG_BINARY : 0) | (direct ? MUX_FLAG_WEB_STREAM : 0);
        for (const part of chunkBinaryPayload(bytes)) {
          void sendMux(MUX_TYPE.WS_MSG, streamId, part.chunk, flags, channel).catch(() => {});
        }
      },
      close(code = 1000, reason = '') {
        const entry = wsPending.get(streamId);
        if (!entry) return;
        // A locally timed out opening may never produce WS_OPENED. Probe
        // before the caller's retry even if an older heartbeat was fast.
        if (routedSpeech && !entry.received && Date.now() - entry.startedAt >= 1200) {
          lastStall = Date.now();
          lastVoiceOpen = 0;
        }
        wsPending.delete(streamId);
        void sendMux(MUX_TYPE.WS_CLOSE, streamId, { code, reason }, 0, channel).catch(() => {});
      }
    };
  }

  function close() {
    if (closed) return;
    closed = true;
    state = 'closed';
    clearTimeout(reconnectTimer);
    teardownActiveConnection('CLIENT_CLOSED');
    emitStatus();
  }

  return {
    connect,
    resume,
    ensureConnected,
    switchRelay,
    repairWithCode,
    requestStream,
    fetch: fetchOverTunnel,
    openWebSocket,
    status: snapshot,
    busy: () => Boolean(resumePromise || voiceRoute?.busy()) || wsPending.size > 0 ||
      [...httpPending.values()].some(entry => !entry.subscription || !entry.headResolved),
    close
  };
}
