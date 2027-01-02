import { request as httpRequest } from 'node:http';
import { WebSocket } from 'ws';
import { RTCPeerConnection } from 'werift';
import {
  acceptClientHandshake,
  computeRelayHostAuthProof,
  computeUserHostAuthProof,
  parseUserRelayKeyId
} from './tunnel-crypto.mjs';
import {
  MUX_FLAG_BINARY,
  MUX_FLAG_END,
  MUX_FLAG_WEB_PROBE,
  MUX_FLAG_WEB_STREAM,
  MUX_TYPE,
  WEB_STREAM_WINDOW,
  chunkBinaryPayload,
  decodeMuxFrame,
  decodeMuxJson,
  decodeMuxText,
  encodeMuxFrame,
  encodeRelayPairingPayload
} from './tunnel-mux.mjs';
import { enforceRelayPolicy, isSettingsWrite } from './relay-config.mjs';

const CONN_ID_BYTES = 16;
const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15_000];
const MAX_JSON_POLICY_INSPECT_BYTES = 128 * 1024;

function uuidToBytes(uuid) {
  const hex = String(uuid || '').replace(/-/g, '');
  return Buffer.from(hex, 'hex');
}

function bytesToUuid(buf) {
  const hex = buf.subarray(0, CONN_ID_BYTES).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function relayWsUrl(origin) {
  const u = new URL(origin);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/ws/relay';
  u.search = '';
  u.hash = '';
  return u.toString();
}

function normalizeWeriftIceServers(iceServers = []) {
  const out = [];
  for (const server of iceServers) {
    if (!server) continue;
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    for (const url of urls) {
      if (typeof url !== 'string' || !url) continue;
      const entry = { urls: url };
      if (server.username) entry.username = server.username;
      if (server.credential) entry.credential = server.credential;
      out.push(entry);
    }
  }
  return out;
}

function isSafeRelativeApiPath(path) {
  return typeof path === 'string' && path.startsWith('/api/') && !path.startsWith('//') && !path.includes('\r') && !path.includes('\n');
}

// Guest frames can only reach their grant's loopback listener. Build this
// request independently so paired credentials and the management port can
// never be inherited by a project.
function guestRequest(guest, connectionId, { path, method = 'GET', headers }) {
  const host = '127.0.0.1:' + guest.port;
  const out = { host, origin: 'http://' + host, 'x-share-key': guest.key, 'x-share-visitor': connectionId };
  for (const key of ['accept', 'accept-language', 'content-type', 'range', 'if-match', 'if-range',
    'if-none-match', 'if-modified-since', 'authorization', 'x-requested-with', 'x-csrf-token', 'x-xsrf-token']) {
    if (typeof headers?.[key] === 'string') out[key] = headers[key];
  }
  return { hostname: '127.0.0.1', port: guest.port, method, path: path.slice('/share'.length), agent: false, headers: out };
}

// The Android socket reports one "written" per response packet. Retain only
// the direct packets in that bounded window, never an HTTP request or POST.
function webDownlink(send, abort, race) {
  const pending = new Map();
  let next = 0, written = 0, direct = false, retryAt = 0, timer, probe;
  let sending = Promise.resolve();
  function clearTimers() {
    clearTimeout(timer);
    clearTimeout(probe);
    timer = probe = null;
  }
  function fallback() {
    if (!pending.size) return;
    retryAt = Date.now() + 30000;
    clearTimers();
    for (const packet of pending.values()) void send(packet, 'relay');
    pending.clear();
  }
  return {
    receive(flags, receipt) {
      direct = Boolean(flags & MUX_FLAG_WEB_STREAM);
      if (receipt && written < next) {
        pending.delete(written++);
        if (pending.size) timer.refresh();
        else clearTimers();
      }
      if (!direct) fallback();
    },
    write(bytes) {
      if (next - written >= WEB_STREAM_WINDOW || next > 0xffffffff) return abort();
      const seq = next++;
      const packet = Buffer.allocUnsafe(4 + bytes.length);
      packet.writeUInt32BE(seq);
      packet.set(bytes, 4);
      if (!direct || Date.now() < retryAt) return void send(packet, 'relay');
      pending.set(seq, packet);
      if (!timer) {
        timer = setTimeout(fallback, 1200);
        timer.unref();
      }
      // A path can pass the initial RTT test but deliver video very slowly.
      // Give RTC a head start, then race a bounded sample of the same bytes.
      // Share the probe budget across all sockets, including parallel seeks.
      if (race && !probe && pending.size >= 4 && Date.now() >= race.next) {
        const sample = [...pending.keys()].slice(0, 4);
        race.next = Date.now() + 5000;
        probe = setTimeout(() => {
          probe = null;
          for (const id of sample) {
            if (pending.has(id)) void send(pending.get(id), 'relay', MUX_FLAG_WEB_PROBE);
          }
        }, 120);
        probe.unref();
      }
      // Serialize the async DataChannel high-water wait as well as the send.
      sending = sending.then(() => pending.has(seq) && send(packet, 'rtc')).catch(fallback);
    },
    fallback,
    close() { clearTimers(); pending.clear(); }
  };
}

export function createRelayHostManager({
  getIdentity,
  deviceStore,
  getConfig,
  getMachineName,
  verifyPairingCode,
  localOrigin,
  localHost,
  localConnectHost = '127.0.0.1',
  localPort,
  internalAuthToken,
  shareLinks,
  onEvent,
  logger = console
}) {
  // Active outbound connections per relay origin
  // nodeLinks: origin -> { origin, ws, status, nodeId, lastError, connectedAt, attempts, retryTimer, pingTimer, closed }
  const nodeLinks = new Map();
  // Active E2EE client sessions across all relays
  // sessions: connectionId -> HostTunnelSession
  const sessions = new Map();

  let running = false;

  function log(text) {
    onEvent?.(text);
    logger.log?.(`[MORAI Relay] ${text}`);
  }

  function onlineDevicesMap() {
    const map = new Map();
    for (const session of sessions.values()) {
      if (session.device?.id && !session.closed) {
        map.set(session.device.id, {
          transport: session.activeTransport,
          relayOrigin: session.relayOrigin
        });
      }
    }
    return map;
  }

  function createSession(node, connectionId, iceServers, { ownerVerified = false, shareId } = {}) {
    const connBytes = uuidToBytes(connectionId);
    const httpStreams = new Map(); // streamId -> { req, aborted, bufferingPolicy, chunks, reqHead }
    const wsStreams = new Map();   // streamId -> WebSocket
    const webStreams = new Map();
    const webRace = { next: 0 };
    let relayCipher = null;
    let rtcCipher = null;
    let rtcPeer = null;
    let rtcChannel = null;
    let rtcVerified = false;
    let activeTransport = 'relay'; // 'relay' | 'p2p'
    let device = null;
    let guest, handshaking = false;
    let closed = false;
    const owner = () => Boolean(ownerVerified && parseUserRelayKeyId(getConfig()?.accessToken));

    function sendControl(payload) {
      if (closed || node.ws?.readyState !== WebSocket.OPEN) return;
      node.ws.send(JSON.stringify({ ...payload, connectionId }));
    }

    async function sendMux(type, streamId, payload = null, flags = 0, forceChannel = null) {
      if (closed || !relayCipher) return;
      const plain = encodeMuxFrame(type, streamId, payload, flags);
      const useRtc = forceChannel === 'rtc' ||
        (forceChannel !== 'relay' && rtcVerified && rtcChannel?.readyState === 'open' && rtcCipher && !rtcCipher.isClosed);
      try {
        if (useRtc) {
          let waitTries = 0;
          while (!closed && rtcChannel?.readyState === 'open' && typeof rtcChannel.bufferedAmount === 'number' && rtcChannel.bufferedAmount > 256 * 1024 && waitTries < 40) {
            await new Promise(r => setTimeout(r, 15));
            waitTries++;
          }
          const encrypted = await rtcCipher.encrypt(plain);
          if (!closed && rtcChannel?.readyState === 'open') {
            rtcChannel.send(Buffer.from(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength));
            return;
          }
        }
        if (forceChannel === 'rtc') return;
        const encrypted = await relayCipher.encrypt(plain);
        if (!closed && node.ws?.readyState === WebSocket.OPEN) {
          const framed = Buffer.concat([connBytes, Buffer.from(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength)]);
          node.ws.send(framed, { binary: true });
        }
      } catch (err) {
        if (useRtc) {
          teardownRtc('RTC_SEND_ERROR');
          if (forceChannel !== 'rtc') {
            return sendMux(type, streamId, payload, flags, 'relay');
          }
        } else {
          destroy('CIPHER_SEND_ERROR');
        }
      }
    }

    function sendHttpJsonError(streamId, status, body) {
      const bytes = Buffer.from(JSON.stringify(body), 'utf8');
      void sendMux(MUX_TYPE.HTTP_RES_HEAD, streamId, {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8' }
      });
      void sendMux(MUX_TYPE.HTTP_RES_BODY, streamId, bytes, MUX_FLAG_END);
    }

    function dispatchLocalHttp(streamId, reqHead, bufferedBody = null, sourceChannel = null) {
      const { method = 'GET', path = '', headers = {} } = reqHead;
      const policy = getConfig()?.policy;

      // Re-check policy with parsed JSON body when allowFullAuto is disabled
      if (!guest && bufferedBody !== null && !policy?.allowFullAuto && method === 'POST') {
        let parsed = null;
        try { parsed = JSON.parse(bufferedBody.toString('utf8')); } catch {}
        const check = enforceRelayPolicy(policy, method, path, parsed);
        if (!check.allowed) {
          sendHttpJsonError(streamId, check.status, { error: check.message, code: check.code });
          httpStreams.delete(streamId);
          return null;
        }
      }

      function pairedRequest() {
        const forwardHeaders = {};
        for (const [k, v] of Object.entries(headers || {})) {
          const lower = k.toLowerCase();
          const isSafeMoraiHeader = lower.startsWith('x-morai-') &&
            lower !== 'x-morai-internal-auth' &&
            lower !== 'x-morai-remote-device' &&
            lower !== 'x-morai-update-owner';
          if (isSafeMoraiHeader || ['content-type', 'accept', 'range', 'if-match', 'if-range', 'cache-control', 'last-event-id'].includes(lower)) {
            forwardHeaders[lower] = String(v);
          }
        }
        forwardHeaders.host = localHost;
        forwardHeaders.origin = localOrigin;
        forwardHeaders['x-morai-internal-auth'] = internalAuthToken;
        forwardHeaders['x-morai-remote-device'] = device?.id || 'relay';
        if (owner()) forwardHeaders['x-morai-update-owner'] = '1';

        return {
          hostname: localConnectHost,
          port: localPort,
          method,
          path,
          agent: false,
          headers: forwardHeaders
        };
      }
      const req = httpRequest(
        guest ? guestRequest(guest, connectionId, reqHead) : pairedRequest(),
        res => {
          // Keep media and model bytes ordered through WebRTC upgrades. A
          // relay-only retry must also receive its response on the relay.
          const channel = res.statusCode === 206 || reqHead.path.includes('__morai_hls=') ||
            reqHead.path.startsWith('/api/pets/assets/l2d-') ? sourceChannel : null;
          const outHeaders = {};
          for (const [k, v] of Object.entries(res.headers)) {
            const lower = k.toLowerCase();
            if (lower === 'set-cookie' || lower === 'connection' || lower === 'transfer-encoding' || lower === 'keep-alive') continue;
            if (v !== undefined) outHeaders[lower] = Array.isArray(v) ? v.join(', ') : String(v);
          }
          void (async () => {
            try {
              await sendMux(MUX_TYPE.HTTP_RES_HEAD, streamId, {
                status: res.statusCode || 200,
                headers: outHeaders
              }, 0, channel);
              for await (const chunk of res) {
                if (closed || !httpStreams.has(streamId) || (channel === 'rtc' && !rtcVerified)) break;
                for (const part of chunkBinaryPayload(chunk)) {
                  // A recipient can request a long media range in one go.
                  // Backpressure it before queuing more encrypted frames.
                  while (guest && !closed && httpStreams.has(streamId) && node.ws?.bufferedAmount > 1024 * 1024) {
                    await new Promise(resolve => setTimeout(resolve, 15));
                  }
                  if (closed || !httpStreams.has(streamId) || (channel === 'rtc' && !rtcVerified)) break;
                  await sendMux(MUX_TYPE.HTTP_RES_BODY, streamId, part.chunk, 0, channel);
                }
              }
            } catch {
              /* stream aborted or closed */
            } finally {
              httpStreams.delete(streamId);
              if (!closed) {
                await sendMux(MUX_TYPE.HTTP_RES_BODY, streamId, new Uint8Array(0), MUX_FLAG_END, channel).catch(() => {});
              }
            }
          })();
        }
      );

      req.on('error', err => {
        httpStreams.delete(streamId);
        if (!closed) {
          sendHttpJsonError(streamId, 502, { error: guest ? '分享已停止。' :
            '本机 MORAI 服务暂不可达：' + (err?.message || '连接失败') });
        }
      });

      if (bufferedBody !== null) {
        if (bufferedBody.length) req.write(bufferedBody);
        req.end();
      }
      return req;
    }

    async function handleMuxFrame(plainBytes, sourceChannel) {
      let frame;
      try {
        frame = decodeMuxFrame(plainBytes);
      } catch {
        destroy('INVALID_MUX_FRAME');
        return;
      }

      const { type, flags, streamId, payload } = frame;
      if (shareId !== undefined) {
        if (!guest?.active()) return destroy('SHARE_CLOSED');
        if (type === MUX_TYPE.WS_OPEN) {
          return sendMux(MUX_TYPE.WS_CLOSE, streamId, { code: 4403, reason: '分享链接无权打开此连接。' });
        }
        if (![MUX_TYPE.PING, MUX_TYPE.HTTP_REQ_HEAD, MUX_TYPE.HTTP_REQ_BODY, MUX_TYPE.HTTP_REQ_ABORT].includes(type)) return;
      }

      if (type === MUX_TYPE.PING) {
        const msg = decodeMuxJson(payload);
        void sendMux(MUX_TYPE.PONG, 0, { ts: msg.ts || Date.now() }, 0, sourceChannel);
        return;
      }

      if (type === MUX_TYPE.CHANNEL_PROBE) {
        const msg = decodeMuxJson(payload);
        if (sourceChannel === 'rtc' && rtcChannel?.readyState === 'open') {
          rtcVerified = true;
          activeTransport = 'p2p';
          if (device?.id) deviceStore.markTransport(device.id, 'p2p');
          sendControl({ type: 'transport.mode', transport: 'p2p' });
          void sendMux(MUX_TYPE.CHANNEL_PROBE_ACK, 0, { nonce: msg.nonce, transport: 'p2p' }, 0, 'rtc');
        }
        return;
      }

      if (type === MUX_TYPE.HTTP_REQ_HEAD) {
        const reqHead = decodeMuxJson(payload);
        const method = String(reqHead.method || 'GET').toUpperCase();
        const path = String(reqHead.path || '');
        if (guest) {
          if (httpStreams.has(streamId) || httpStreams.size >= 32 || payload.length > 32 * 1024 ||
              typeof reqHead.path !== 'string' || !/^\/share\/(?!\/)[\x21-\x7e]*$/.test(path) ||
              path.length > 8198 || /[\\#]/.test(path) || !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method) ||
              (guest.info.kind !== 'site' && !['GET', 'HEAD'].includes(method))) {
            return sendHttpJsonError(streamId, 403, { error: '超出分享范围。' });
          }
          const ended = Boolean(flags & MUX_FLAG_END);
          const req = dispatchLocalHttp(streamId, { ...reqHead, method }, ended ? Buffer.alloc(0) : null, 'relay');
          httpStreams.set(streamId, { req, ended, totalBytes: 0 });
          return;
        }
        if (!isSafeRelativeApiPath(path) || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) {
          sendHttpJsonError(streamId, 400, { error: '非法请求路径或方法。' });
          return;
        }
        if (device?.servicePeer && (!owner() || method !== 'POST' ||
          !/^\/api\/primary\/(join|status|leave|transcribe|polish|speak|translate|notify|tones|pet-list|pet-asset|pet-export|mcp-list|mcp-call|mcp-config)$/.test(path))) {
          return sendHttpJsonError(streamId, 403, { error: '此连接仅用于主力机服务。' });
        }
        const policy = getConfig()?.policy;
        const check = enforceRelayPolicy(policy, method, path, null);
        if (!check.allowed) {
          sendHttpJsonError(streamId, check.status, { error: check.message, code: check.code });
          return;
        }
        const needsBodyInspect = !policy?.allowFullAuto && method === 'POST' && isSettingsWrite(path.split('?', 1)[0]);

        if (flags & MUX_FLAG_END) {
          const req = dispatchLocalHttp(streamId, reqHead, Buffer.alloc(0), sourceChannel);
          if (req) httpStreams.set(streamId, { req, ended: true });
          return;
        }
        if (needsBodyInspect) {
          httpStreams.set(streamId, { reqHead, bufferingPolicy: true, chunks: [], totalBytes: 0 });
        } else {
          const req = dispatchLocalHttp(streamId, reqHead, null);
          if (req) httpStreams.set(streamId, { req, ended: false });
        }
        return;
      }

      if (type === MUX_TYPE.HTTP_REQ_BODY) {
        const entry = httpStreams.get(streamId);
        if (!entry) return;
        if (guest && (entry.ended || (entry.totalBytes += payload.byteLength) > 16 * 1024 ** 2)) {
          return destroy('SHARE_REQUEST_LIMIT');
        }
        const end = Boolean(flags & MUX_FLAG_END);
        if (entry.bufferingPolicy) {
          if (payload.byteLength) {
            entry.totalBytes += payload.byteLength;
            if (entry.totalBytes > MAX_JSON_POLICY_INSPECT_BYTES) {
              httpStreams.delete(streamId);
              sendHttpJsonError(streamId, 413, { error: '请求体过大。' });
              return;
            }
            entry.chunks.push(Buffer.from(payload));
          }
          if (end) {
            const full = Buffer.concat(entry.chunks);
            const req = dispatchLocalHttp(streamId, entry.reqHead, full);
            if (req) httpStreams.set(streamId, { req, ended: true });
          }
          return;
        }
        if (payload.byteLength) entry.req.write(Buffer.from(payload));
        if (end) {
          entry.ended = true;
          entry.req.end();
        }
        return;
      }

      if (type === MUX_TYPE.HTTP_REQ_ABORT) {
        const entry = httpStreams.get(streamId);
        if (entry) {
          httpStreams.delete(streamId);
          try { entry.req?.destroy(); } catch {}
        }
        return;
      }

      if (type === MUX_TYPE.WS_OPEN) {
        const { path = '', webStream, webProbe } = decodeMuxJson(payload);
        if (!isSafeRelativeApiPath(path) || device?.servicePeer &&
            (!owner() || path.split('?', 1)[0] !== '/api/primary/stream')) {
          void sendMux(MUX_TYPE.WS_CLOSE, streamId, { code: 4400, reason: '非法 WebSocket 路径。' });
          return;
        }
        const check = enforceRelayPolicy(getConfig()?.policy, 'GET', path, null);
        if (!check.allowed) {
          void sendMux(MUX_TYPE.WS_CLOSE, streamId, { code: 4403, reason: check.message });
          return;
        }
        const localWsHost = localConnectHost.includes(':') ? `[${localConnectHost}]` : localConnectHost;
        const localWs = new WebSocket(`ws://${localWsHost}:${localPort}${path}`, {
          headers: {
            Host: localHost,
            Origin: localOrigin,
            'X-MORAI-Internal-Auth': internalAuthToken,
            ...(device?.servicePeer && owner() ? { 'X-MORAI-Update-Owner': '1' } : {}),
            'X-MORAI-Remote-Device': device?.id || 'relay'
          }
        });
        wsStreams.set(streamId, localWs);
        const channel = path.split('?', 1)[0] === '/api/workspace-web/ws' ? 'relay' : null;
        const downlink = channel && webStream === 1 && webDownlink(
          (packet, route, flag = 0) => sendMux(MUX_TYPE.WS_MSG, streamId, packet,
            MUX_FLAG_BINARY | MUX_FLAG_WEB_STREAM | flag, route),
          () => localWs.terminate(), webProbe === 1 && webRace);
        if (downlink) webStreams.set(streamId, downlink);
        // The phone can send its first request immediately after WS_OPEN on
        // the same ordered relay. Hold at most its eight upload credits while
        // the local server authenticates the upgrade. Never retry a request.
        if (downlink) localWs.webOpening = [];
        localWs.on('open', () => {
          if (closed || wsStreams.get(streamId) !== localWs) return;
          void sendMux(MUX_TYPE.WS_OPENED, streamId, { ok: true }, 0, channel);
          if (localWs.webOpening) {
            for (const bytes of localWs.webOpening) localWs.send(bytes, { binary: true });
            delete localWs.webOpening;
          }
        });
        localWs.on('message', (data, isBinary) => {
          if (closed) return;
          const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
          if (isBinary && downlink) return downlink.write(bytes);
          for (const part of chunkBinaryPayload(bytes)) {
            void sendMux(MUX_TYPE.WS_MSG, streamId, part.chunk, isBinary ? MUX_FLAG_BINARY : 0, channel);
          }
        });
        localWs.on('close', (code, reasonBuf) => {
          if (downlink) { downlink.close(); webStreams.delete(streamId); }
          wsStreams.delete(streamId);
          if (!closed) {
            void sendMux(MUX_TYPE.WS_CLOSE, streamId, {
              code: code || 1000,
              reason: reasonBuf?.toString('utf8') || ''
            }, 0, channel);
          }
        });
        localWs.on('error', err => {
          wsStreams.delete(streamId);
          if (!closed) {
            void sendMux(MUX_TYPE.WS_CLOSE, streamId, {
              code: 1011,
              reason: err?.message || '本机 WebSocket 异常'
            }, 0, channel);
          }
        });
        return;
      }

      if (type === MUX_TYPE.WS_MSG) {
        const localWs = wsStreams.get(streamId);
        if (!localWs) return;
        const isBinary = Boolean(flags & MUX_FLAG_BINARY);
        if (localWs.webOpening && localWs.readyState === WebSocket.CONNECTING) {
          if (sourceChannel !== 'relay' || !isBinary || payload.length > 32768 ||
              localWs.webOpening.length >= 8) return localWs.terminate();
          webStreams.get(streamId).receive(rtcVerified ? flags : 0, false);
          localWs.webOpening.push(Buffer.from(payload));
          return;
        }
        if (localWs.readyState !== WebSocket.OPEN) return;
        webStreams.get(streamId)?.receive(rtcVerified ? flags : 0,
          !isBinary && decodeMuxText(payload) === 'written');
        if (isBinary) localWs.send(Buffer.from(payload), { binary: true });
        else localWs.send(Buffer.from(payload).toString('utf8'));
        return;
      }

      if (type === MUX_TYPE.WS_CLOSE) {
        const localWs = wsStreams.get(streamId);
        if (localWs) {
          wsStreams.delete(streamId);
          try { localWs.close(1000); } catch {}
        }
      }
    }

    function teardownRtc(reason = 'RTC_CLOSED') {
      rtcVerified = false;
      if (!closed) for (const web of webStreams.values()) web.fallback();
      activeTransport = 'relay';
      if (rtcChannel) {
        try { rtcChannel.close(); } catch {}
        rtcChannel = null;
      }
      if (rtcPeer) {
        try { rtcPeer.close(); } catch {}
        rtcPeer = null;
      }
      if (!closed && device?.id) {
        deviceStore.markTransport(device.id, 'relay');
        sendControl({ type: 'transport.mode', transport: 'relay', reason });
      }
    }

    async function handleSignalOffer(sdp) {
      if (closed || shareId !== undefined || !rtcCipher || getConfig()?.enableP2p === false) return;
      teardownRtc('REPLACED');
      try {
        const peer = new RTCPeerConnection({
          iceServers: normalizeWeriftIceServers(iceServers)
        });
        rtcPeer = peer;
        peer.onIceCandidate.subscribe(candidate => {
          if (closed || rtcPeer !== peer || !candidate) return;
          sendControl({
            type: 'signal.ice',
            candidate: {
              candidate: candidate.candidate,
              sdpMid: candidate.sdpMid,
              sdpMLineIndex: candidate.sdpMLineIndex
            }
          });
        });
        peer.connectionStateChange.subscribe(state => {
          if (rtcPeer !== peer) return;
          if (state === 'failed' || state === 'closed' || state === 'disconnected') {
            teardownRtc(`RTC_${state.toUpperCase()}`);
          }
        });
        peer.onDataChannel.subscribe(channel => {
          if (closed || rtcPeer !== peer) {
            try { channel.close(); } catch {}
            return;
          }
          if (channel.label !== 'morai-e2ee') {
            try { channel.close(); } catch {}
            return;
          }
          rtcChannel = channel;
          channel.stateChanged.subscribe(state => {
            if (state === 'closed') teardownRtc('DC_CLOSED');
          });
          channel.onMessage.subscribe(payload => {
            if (closed || !rtcCipher) return;
            const bytes = Buffer.isBuffer(payload)
              ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
              : payload instanceof ArrayBuffer
                ? new Uint8Array(payload)
                : new Uint8Array(Buffer.from(payload));
            void rtcCipher.decrypt(bytes)
              .then(plain => handleMuxFrame(plain, 'rtc'))
              .catch(() => teardownRtc('RTC_DECRYPT_FAILED'));
          });
        });
        await peer.setRemoteDescription({ type: 'offer', sdp });
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        if (!closed && rtcPeer === peer) {
          sendControl({ type: 'signal.answer', sdp: peer.localDescription?.sdp || answer.sdp });
        }
      } catch {
        teardownRtc('RTC_OFFER_FAILED');
      }
    }

    async function handleSignalIce(candidate) {
      if (closed || !rtcPeer || !candidate?.candidate) return;
      try {
        await rtcPeer.addIceCandidate(candidate);
      } catch { /* ignore late/invalid ICE candidates */ }
    }

    async function handleHandshakeInit(message1) {
      if (closed || relayCipher || handshaking) return;
      handshaking = true;
      const identity = getIdentity();
      try {
        const result = await acceptClientHandshake({
          hostId: identity.hostId,
          connectionId,
          hostKeyPair: identity.keyPair,
          message1,
          authorizeClient: params => {
            if (shareId !== undefined || params.clientMeta?.shareToken !== undefined) {
              guest = shareLinks?.authorize(node.origin, shareId, params.clientMeta?.shareToken);
              return guest ? { ok: true } : { ok: false, code: 'SHARE_CLOSED', message: '分享链接无效、已到期或已撤销。' };
            }
            if (params.clientMeta?.servicePeer !== true) {
              return deviceStore.authorize({ ...params, verifyPairingCode, ownerVerified: owner() });
            }
            // Authenticate the computer without enrolling it as a regular
            // browser with access to chats, configuration or the terminal.
            if (!owner() || deviceStore.backupRecords().some(d => d.revoked && d.publicKeyB64 === params.clientStaticPubB64)) {
              return { ok: false, code: 'AUTH_REQUIRED', message: '请使用同一账号下已授权的电脑。' };
            }
            return { ok: true, device: { servicePeer: true, id: 'service-' + params.clientStaticPubB64,
              name: '主力机服务', fingerprint: params.clientFingerprint } };
          },
          buildHostInfo: auth => guest ? { share: guest.info, enableP2p: false } : ({
            protocolVersion: 1,
            hostId: identity.hostId,
            machineName: getMachineName?.() || 'MORAI',
            hostFingerprint: identity.fingerprint,
            deviceId: auth.device.id,
            deviceName: auth.device.name,
            relays: getConfig()?.relays || [],
            enableP2p: getConfig()?.enableP2p !== false,
            webEarly: 1,
            policy: getConfig()?.policy
          })
        });
        if (closed || guest && !guest.active()) {
          result.relayCipher.close();
          result.rtcCipher.close();
          if (!closed) destroy('SHARE_CLOSED');
          return;
        }
        relayCipher = result.relayCipher;
        rtcCipher = result.rtcCipher;
        device = result.auth.device;
        sendControl({ type: 'handshake.resp', payload: result.message2 });
        if (guest) return;
        log(`公网设备已通过 E2EE 认证：${device.name}（${device.fingerprint}）· 节点 ${node.nodeId || node.origin}`);
      } catch (error) {
        sendControl({
          type: 'handshake.reject',
          code: error.code || 'HANDSHAKE_FAILED',
          message: error.message || '安全握手失败。'
        });
        destroy(error.code || 'HANDSHAKE_FAILED', false);
      }
    }

    function handleRelayBinary(cipherBytes) {
      if (closed || !relayCipher) return;
      void relayCipher.decrypt(cipherBytes)
        .then(plain => handleMuxFrame(plain, 'relay'))
        .catch(err => destroy(err?.code || 'RELAY_DECRYPT_FAILED', true));
    }

    function destroy(reason = 'CLOSED', notifyRelay = true) {
      if (closed) return;
      closed = true;
      sessions.delete(connectionId);
      teardownRtc(reason);
      relayCipher?.close();
      rtcCipher?.close();
      for (const entry of httpStreams.values()) {
        try { entry.req?.destroy(); } catch {}
      }
      httpStreams.clear();
      for (const ws of wsStreams.values()) {
        try { ws.close(1001, 'TUNNEL_CLOSED'); } catch {}
      }
      wsStreams.clear();
      if (notifyRelay && node.ws?.readyState === WebSocket.OPEN) {
        node.ws.send(JSON.stringify({ type: 'peer.close', connectionId, reason }));
      }
    }

    const session = {
      connectionId,
      shareId,
      relayOrigin: node.origin,
      get shareClosed() { return guest && !guest.active(); },
      get device() { return device; },
      get activeTransport() { return activeTransport; },
      get closed() { return closed; },
      handleHandshakeInit,
      handleRelayBinary,
      handleSignalOffer,
      handleSignalIce,
      destroy
    };
    sessions.set(connectionId, session);
    return session;
  }

  function connectNode(origin) {
    if (!running) return;
    let node = nodeLinks.get(origin);
    if (!node) {
      node = {
        origin,
        ws: null,
        status: 'connecting',
        nodeId: '',
        hasTurn: false,
        lastError: '',
        connectedAt: null,
        attempts: 0,
        retryTimer: null,
        pingTimer: null,
        closed: false
      };
      nodeLinks.set(origin, node);
    }
    if (node.closed) return;
    clearTimeout(node.retryTimer);
    clearInterval(node.pingTimer);
    node.status = 'connecting';

    const ws = new WebSocket(relayWsUrl(origin), { handshakeTimeout: 10_000 });
    node.ws = ws;

    ws.on('message', async (data, isBinary) => {
      if (node.ws !== ws || node.closed) return;
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (buf.length <= CONN_ID_BYTES) return;
        const cid = bytesToUuid(buf);
        const session = sessions.get(cid);
        if (session) {
          session.handleRelayBinary(new Uint8Array(buf.buffer, buf.byteOffset + CONN_ID_BYTES, buf.byteLength - CONN_ID_BYTES));
        }
        return;
      }

      let msg;
      try { msg = JSON.parse(data.toString('utf8')); } catch { return; }
      if (!msg?.type) return;

      if (msg.type === 'relay.hello') {
        const identity = getIdentity();
        const cfg = getConfig();
        const rawToken = cfg?.accessToken || '';
        const keyId = parseUserRelayKeyId(rawToken);
        const proof = keyId
          ? await computeUserHostAuthProof({
              rawKey: rawToken,
              hostId: identity.hostId,
              hostStaticPubB64: identity.publicKeyB64,
              challenge: msg.challenge || ''
            })
          : await computeRelayHostAuthProof({
              hostId: identity.hostId,
              hostStaticPubB64: identity.publicKeyB64,
              hostAuthSecret: rawToken,
              challenge: msg.challenge || ''
            });
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({
            type: 'host.register',
            shareLinks: shareLinks ? 2 : 0,
            hostId: identity.hostId,
            hostPubKey: identity.publicKeyB64,
            machineName: getMachineName?.() || 'MORAI',
            ...(keyId ? { keyId } : {}),
            proof
          }));
        }
        return;
      }

      if (msg.type === 'host.registered') {
        node.status = 'connected';
        node.shareLinks = msg.shareLinks === 2;
        if (node.shareLinks) {
          try { shareLinks?.setPolicy(origin, msg.shareWords); }
          catch { ws.close(4002, 'INVALID_SHARE_POLICY'); return; }
        }
        advertise(node);
        node.nodeId = msg.nodeId || '';
        node.hasTurn = Boolean(msg.hasTurn);
        node.subscription = msg.subscription || null;
        node.lastError = '';
        node.lastErrorCode = '';
        node.attempts = 0;
        node.connectedAt = new Date().toISOString();
        log(`已接入公网中继节点 ${origin}（${node.nodeId || 'relay'}）`);
        clearInterval(node.pingTimer);
        node.pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
          }
        }, 25_000);
        node.pingTimer.unref?.();
        return;
      }

      if (msg.type === 'host.shareStates' && node.shareLinks) {
        shareLinks?.control(origin, msg.states);
        return;
      }
      if (msg.type === 'host.sharePolicy' && node.shareLinks) {
        try { shareLinks?.setPolicy(origin, msg.words); }
        catch { ws.close(4002, 'INVALID_SHARE_POLICY'); }
        return;
      }
      if (msg.type === 'error') {
        node.status = 'error';
        node.lastErrorCode = msg.code || '';
        node.lastError = msg.message || msg.code || '中继节点拒绝连接';
        return;
      }

      if (msg.type === 'connect.incoming' && msg.connectionId) {
        createSession(node, msg.connectionId, msg.iceServers || [], {
          shareId: msg.shareId,
          ownerVerified: Boolean(msg.ownerVerified)
        });
        return;
      }

      const session = msg.connectionId ? sessions.get(msg.connectionId) : null;
      if (!session) return;

      if (msg.type === 'handshake.init') {
        void session.handleHandshakeInit(msg.payload);
      } else if (msg.type === 'signal.offer' && typeof msg.sdp === 'string') {
        void session.handleSignalOffer(msg.sdp);
      } else if (msg.type === 'signal.ice' && msg.candidate) {
        void session.handleSignalIce(msg.candidate);
      } else if (msg.type === 'peer.closed') {
        session.destroy(msg.reason || 'PEER_CLOSED', false);
      }
    });

    const scheduleReconnect = errMessage => {
      if (node.ws !== ws) return;
      clearInterval(node.pingTimer);
      for (const session of [...sessions.values()]) {
        if (session.relayOrigin === origin) session.destroy('RELAY_DISCONNECTED', false);
      }
      if (node.closed || !running) {
        node.status = 'offline';
        return;
      }
      node.status = errMessage ? 'error' : 'offline';
      if (errMessage) node.lastError = errMessage;
      const isSubBlock = ['SUBSCRIPTION_EXPIRED', 'ACCOUNT_SUSPENDED', 'KEY_REVOKED', 'RELAY_AUTH_FAILED', 'HOST_QUOTA_EXCEEDED'].includes(node.lastErrorCode);
      const delayMs = isSubBlock ? 30_000 : RECONNECT_DELAYS_MS[Math.min(node.attempts++, RECONNECT_DELAYS_MS.length - 1)];
      clearTimeout(node.retryTimer);
      node.retryTimer = setTimeout(() => connectNode(origin), delayMs);
      node.retryTimer.unref?.();
    };

    ws.on('close', (_code, reasonBuf) => {
      const reason = reasonBuf?.toString('utf8') || '';
      scheduleReconnect(reason && reason !== 'NORMAL' ? reason : '');
    });
    ws.on('error', err => {
      scheduleReconnect(err?.message || '无法连接公网中继节点');
    });
  }

  function disconnectNode(origin) {
    const node = nodeLinks.get(origin);
    if (!node) return;
    node.closed = true;
    clearTimeout(node.retryTimer);
    clearInterval(node.pingTimer);
    for (const session of [...sessions.values()]) {
      if (session.relayOrigin === origin) session.destroy('RELAY_REMOVED', false);
    }
    try { node.ws?.close(1000, 'CONFIG_CHANGED'); } catch {}
    nodeLinks.delete(origin);
  }

  function sync() {
    const cfg = getConfig();
    if (!cfg?.enabled || !cfg.relays?.length) {
      running = false;
      for (const origin of [...nodeLinks.keys()]) disconnectNode(origin);
      return;
    }
    running = true;
    const desired = new Set(cfg.relays);
    for (const origin of [...nodeLinks.keys()]) {
      if (!desired.has(origin)) disconnectNode(origin);
    }
    for (const origin of cfg.relays) {
      if (!nodeLinks.has(origin)) connectNode(origin);
    }
  }

  function reconnectAll() {
    for (const origin of [...nodeLinks.keys()]) disconnectNode(origin);
    sync();
  }

  function shareOrigin() {
    return (getConfig()?.relays || []).find(origin => {
      const node = nodeLinks.get(origin);
      return node?.shareLinks && node.status === 'connected' && node.ws?.readyState === WebSocket.OPEN &&
        (origin.startsWith('https://') || /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin));
    });
  }

  function advertise(node) {
    if (!shareLinks || !node.shareLinks || node.ws?.readyState !== WebSocket.OPEN || node.status !== 'connected') return;
    const links = shareLinks.advertised(node.origin);
    node.ws.send(JSON.stringify({ type: 'host.shares', links }));
    for (const session of sessions.values()) {
      if (session.relayOrigin === node.origin && session.shareId &&
          (session.shareClosed || !links.some(link => link.id === session.shareId))) {
        session.destroy('SHARE_CLOSED', true);
      }
    }
  }

  function disconnectDevice(deviceId, reason = 'DEVICE_REVOKED') {
    let closedCount = 0;
    for (const session of [...sessions.values()]) {
      if (session.device?.id === deviceId) {
        session.destroy(reason, true);
        closedCount += 1;
      }
    }
    return closedCount;
  }

  function buildPairingUrl(entryOrigin, pairingCode = '') {
    const cfg = getConfig();
    const identity = getIdentity();
    if (!cfg?.relays?.length || !identity) return '';
    const primary = entryOrigin && cfg.relays.includes(entryOrigin) ? entryOrigin : cfg.relays[0];
    const orderedRelays = [primary, ...cfg.relays.filter(r => r !== primary)];
    const token = encodeRelayPairingPayload({
      v: 1,
      h: identity.hostId,
      n: getMachineName?.() || 'MORAI',
      k: identity.publicKeyB64,
      r: orderedRelays,
      t: pairingCode || '',
      ...(cfg.accessToken ? { a: cfg.accessToken } : {})
    });
    return `${primary}/#mrelay=${token}`;
  }

  function status() {
    const cfg = getConfig();
    const identity = getIdentity();
    const nodes = (cfg?.relays || []).map(origin => {
      const link = nodeLinks.get(origin);
      const activeClients = [...sessions.values()].filter(s => s.relayOrigin === origin && !s.closed).length;
      return {
        origin,
        status: link?.status || (cfg?.enabled ? 'offline' : 'disabled'),
        nodeId: link?.nodeId || '',
        hasTurn: Boolean(link?.hasTurn),
        subscription: link?.subscription || null,
        lastErrorCode: link?.lastErrorCode || '',
        lastError: link?.lastError || '',
        connectedAt: link?.connectedAt || null,
        activeClients
      };
    });
    return {
      enabled: Boolean(cfg?.enabled),
      hostId: identity?.hostId || '',
      fingerprint: identity?.fingerprint || '',
      nodes,
      activeSessions: sessions.size,
      devices: deviceStore.list(onlineDevicesMap())
    };
  }

  function close() {
    running = false;
    for (const origin of [...nodeLinks.keys()]) disconnectNode(origin);
    for (const session of [...sessions.values()]) session.destroy('HOST_SHUTDOWN', false);
    sessions.clear();
  }

  return {
    sync,
    shareOrigin,
    syncShares() { for (const node of nodeLinks.values()) advertise(node); },
    reconnectAll,
    disconnectDevice,
    buildPairingUrl,
    status,
    close
  };
}
