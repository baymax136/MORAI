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
  MUX_TYPE,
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

export function createRelayClient({
  hostId,
  hostPublicKey,
  relays,
  clientKeyPair,
  deviceName = 'MORAI 浏览器',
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
  let pingTimer = null;
  let pingSequence = 0;
  let wakeProbe = null;
  let resumePromise = null;
  let expediteHandshake = null;
  let reconnectTimer = null;
  let connectPromise = null;
  let reconnectAttempt = 0;

  const httpPending = new Map(); // streamId -> { resolveHead, rejectHead, controller, closed, aborted }
  const wsPending = new Map();   // streamId -> { onOpen, onMessage, onClose, opened }
  const pendingPings = new Map();

  void computeKeyFingerprint(hostPublicKey).then(fp => { hostFingerprint = fp; }).catch(() => {});

  function snapshot() {
    return {
      state,
      transport,
      hostId,
      hostFingerprint,
      machineName: hostInfo?.machineName || '',
      deviceId: hostInfo?.deviceId || '',
      activeRelayOrigin,
      activeNodeId,
      relays: [...relayList],
      rttMs,
      lastError,
      iceServers: [...iceServers],
      policy: hostInfo?.policy || null
    };
  }

  function emitStatus() {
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

  function teardownActiveConnection(reason = 'DISCONNECTED') {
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
      const sentAt = pendingPings.get(msg.ts);
      if (sentAt !== undefined) {
        for (const id of pendingPings.keys()) {
          if (id <= msg.ts) pendingPings.delete(id);
        }
        if (wakeProbe?.ts === msg.ts) wakeProbe.finish(true);
        rttMs = Math.max(1, Math.round(Date.now() - sentAt));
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
      entry.opened = true;
      entry.onOpen?.();
      return;
    }

    if (type === MUX_TYPE.WS_MSG) {
      const entry = wsPending.get(streamId);
      if (!entry) return;
      const isBinary = Boolean(flags & MUX_FLAG_BINARY);
      entry.onMessage?.(isBinary ? payload : decodeMuxText(payload), isBinary);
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

      const onOpen = () => {
        if (closed || rtcChannel !== channel || !rtcCipher) return;
        rtcProbeNonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        void sendMux(MUX_TYPE.CHANNEL_PROBE, 0, { nonce: rtcProbeNonce }, 0, 'rtc').catch(() => teardownRtc());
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
              clientMeta: {
                deviceName,
                platform,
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
              if (pendingPings.size >= 2) void resume().catch(() => {});
              else ping();
            }, 15_000);
            pingTimer.unref?.();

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
            terminal: ['AUTH_REQUIRED', 'DEVICE_REVOKED', 'PEER_IDENTITY_MISMATCH'].includes(msg.code)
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
          const terminalCodes = ['RELAY_AUTH_FAILED', 'SUBSCRIPTION_EXPIRED', 'ACCOUNT_SUSPENDED', 'KEY_REVOKED'];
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
        state = 'reconnecting';
        teardownActiveConnection('连接无响应，正在重新连接。');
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

    let bodyBytes = null;
    if (body !== null && body !== undefined) {
      if (typeof body === 'string') {
        bodyBytes = textEncoder.encode(body);
      } else if (body instanceof Uint8Array || ArrayBuffer.isView(body) || body instanceof ArrayBuffer) {
        bodyBytes = toUint8Array(body);
      } else if (typeof Blob !== 'undefined' && body instanceof Blob) {
        bodyBytes = new Uint8Array(await body.arrayBuffer());
      } else {
        bodyBytes = textEncoder.encode(String(body));
      }
    }

    const hasBody = Boolean(bodyBytes && bodyBytes.byteLength > 0);
    await sendMux(
      MUX_TYPE.HTTP_REQ_HEAD,
      streamId,
      { method, path, headers },
      hasBody ? 0 : MUX_FLAG_END,
      relayOnly && !hasBody ? 'relay' : null
    );

    if (hasBody) {
      for (const part of chunkBinaryPayload(bodyBytes)) {
        if (!httpPending.has(streamId)) break;
        await sendMux(MUX_TYPE.HTTP_REQ_BODY, streamId, part.chunk, part.end ? MUX_FLAG_END : 0);
      }
    }

    const head = await headPromise;
    return { streamId, status: head.status || 200, headers: head.headers || {}, abort };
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

  async function openWebSocket(path, { onOpen, onMessage, onClose }) {
    await ensureConnected();
    const streamId = nextStreamId++;
    if (nextStreamId > 0x7fffffff) nextStreamId = 1;
    wsPending.set(streamId, { onOpen, onMessage, onClose, opened: false });
    await sendMux(MUX_TYPE.WS_OPEN, streamId, { path });
    return {
      send(data) {
        if (!wsPending.has(streamId)) return;
        const isBinary = typeof data !== 'string';
        const bytes = isBinary ? toUint8Array(data) : textEncoder.encode(data);
        for (const part of chunkBinaryPayload(bytes)) {
          void sendMux(MUX_TYPE.WS_MSG, streamId, part.chunk, isBinary ? MUX_FLAG_BINARY : 0).catch(() => {});
        }
      },
      close(code = 1000, reason = '') {
        if (!wsPending.has(streamId)) return;
        wsPending.delete(streamId);
        void sendMux(MUX_TYPE.WS_CLOSE, streamId, { code, reason }).catch(() => {});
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
    busy: () => Boolean(resumePromise) || wsPending.size > 0 || [...httpPending.values()].some(entry => !entry.subscription || !entry.headResolved),
    close
  };
}
