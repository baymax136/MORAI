// Isomorphic binary multiplexing frame codec for MORAI E2EE tunnels (Node.js & Browser).
// Every multiplexed frame travels inside an AEAD-encrypted E2EE packet.
// Wire format:
//   [0]    type     (uint8)
//   [1]    flags    (uint8)
//   [2..5] streamId (uint32 big-endian; 0 = session control)
//   [6..]  payload  (raw bytes or UTF-8 JSON)

export const MUX_HEADER_BYTES = 6;
export const MUX_MAX_CHUNK_BYTES = 48 * 1024;

export const MUX_FLAG_END = 1;
export const MUX_FLAG_BINARY = 1;
// Workspace WebSockets only. Requests advertise a verified direct route;
// sequenced replies can arrive via either transport, including late duplicates.
export const MUX_FLAG_WEB_STREAM = 2;
// A delayed copy of an outstanding response packet, never a second request.
export const MUX_FLAG_WEB_PROBE = 4;
export const WEB_STREAM_WINDOW = 48;

export const MUX_TYPE = Object.freeze({
  HTTP_REQ_HEAD: 1,
  HTTP_REQ_BODY: 2,
  HTTP_REQ_ABORT: 3,
  HTTP_RES_HEAD: 4,
  HTTP_RES_BODY: 5,
  WS_OPEN: 6,
  WS_OPENED: 7,
  WS_MSG: 8,
  WS_CLOSE: 9,
  PING: 10,
  PONG: 11,
  CHANNEL_PROBE: 12,
  CHANNEL_PROBE_ACK: 13
});

import { uniqueRelayOrigins } from './relay-origins.mjs';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodeMuxFrame(type, streamId, payload = null, flags = 0) {
  let body;
  if (payload == null) {
    body = new Uint8Array(0);
  } else if (payload instanceof Uint8Array) {
    body = payload;
  } else if (ArrayBuffer.isView(payload)) {
    body = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  } else if (payload instanceof ArrayBuffer) {
    body = new Uint8Array(payload);
  } else if (typeof payload === 'string') {
    body = textEncoder.encode(payload);
  } else {
    body = textEncoder.encode(JSON.stringify(payload));
  }
  const out = new Uint8Array(MUX_HEADER_BYTES + body.byteLength);
  const view = new DataView(out.buffer);
  out[0] = type & 0xff;
  out[1] = flags & 0xff;
  view.setUint32(2, streamId >>> 0, false);
  if (body.byteLength) out.set(body, MUX_HEADER_BYTES);
  return out;
}

export function decodeMuxFrame(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (arr.byteLength < MUX_HEADER_BYTES) {
    throw Object.assign(new Error('多路复用帧长度不足。'), { code: 'INVALID_MUX_FRAME' });
  }
  const view = new DataView(arr.buffer, arr.byteOffset, MUX_HEADER_BYTES);
  const type = arr[0];
  const flags = arr[1];
  const streamId = view.getUint32(2, false);
  const payload = arr.subarray(MUX_HEADER_BYTES);
  return { type, flags, streamId, payload };
}

export function decodeMuxJson(payload) {
  if (!payload || !payload.byteLength) return {};
  return JSON.parse(textDecoder.decode(payload));
}

export function decodeMuxText(payload) {
  if (!payload || !payload.byteLength) return '';
  return textDecoder.decode(payload);
}

// Split a large binary payload into MUX_MAX_CHUNK_BYTES slices, marking the final slice with FLAG_END.
export function* chunkBinaryPayload(bytes, chunkSize = MUX_MAX_CHUNK_BYTES) {
  const arr = bytes instanceof Uint8Array
    ? bytes
    : bytes instanceof ArrayBuffer
      ? new Uint8Array(bytes)
      : ArrayBuffer.isView(bytes)
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : new Uint8Array(0);
  if (!arr.byteLength) {
    yield { chunk: arr, end: true };
    return;
  }
  for (let offset = 0; offset < arr.byteLength; offset += chunkSize) {
    const next = Math.min(offset + chunkSize, arr.byteLength);
    yield { chunk: arr.subarray(offset, next), end: next >= arr.byteLength };
  }
}

// Encode / decode public relay pairing payload placed inside URL `#mrelay=<token>` fragment.
// Fragment is never sent to any HTTP server.
export function encodeRelayPairingPayload(payload) {
  const json = JSON.stringify(payload);
  const bytes = textEncoder.encode(json);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64url');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeRelayPairingPayload(encoded) {
  if (typeof encoded !== 'string' || !encoded || encoded.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new Error('公网配对链接格式无效。');
  }
  let bytes;
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(encoded, 'base64url');
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (encoded.length % 4)) % 4);
    const binary = atob(padded);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  }
  const parsed = JSON.parse(textDecoder.decode(bytes));
  if (!parsed || parsed.v !== 1 || typeof parsed.h !== 'string' || typeof parsed.k !== 'string' ||
      !Array.isArray(parsed.r) || !parsed.r.length) {
    throw new Error('公网配对数据不完整。');
  }
  const relays = parsed.r
    .filter(item => typeof item === 'string')
    .map(item => {
      const url = new URL(item);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('中继地址协议无效。');
      return url.origin;
    });
  if (!relays.length) throw new Error('公网配对数据缺少有效的中继地址。');
  return {
    v: 1,
    hostId: parsed.h,
    machineName: typeof parsed.n === 'string' ? parsed.n : '',
    hostPublicKey: parsed.k,
    relays: uniqueRelayOrigins(relays),
    pairingCode: typeof parsed.t === 'string' ? parsed.t : '',
    accessToken: typeof parsed.a === 'string' ? parsed.a : ''
  };
}
