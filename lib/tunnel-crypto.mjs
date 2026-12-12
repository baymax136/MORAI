// Isomorphic End-to-End Encryption (Node.js 22+ & Browser WebCrypto).
// Protocol: MORAI-E2EE-P256-V1 (4-DH Noise-IK-equivalent over ECDH P-256 + HKDF-SHA256 + AES-256-GCM).
// Guarantees:
// - Mutual static device authentication (Host pinned public key + Client static identity)
// - Perfect Forward Secrecy (ephemeral-ephemeral DH)
// - Client identity & pairing-credential hiding from relay server (encrypted under Host static key)
// - Strict monotonic 64-bit counter per direction & channel (replay/reorder/tamper fail-closed)
// - Independent derived cipher spaces for Relay (channel 0) and WebRTC DataChannel (channel 1)

export const PROTOCOL_VERSION = 1;
export const PROTOCOL_NAME = 'MORAI-E2EE-P256-V1';
export const MAX_PLAINTEXT_FRAME_BYTES = 64 * 1024;
export const MAX_ENCRYPTED_FRAME_BYTES = 8 + MAX_PLAINTEXT_FRAME_BYTES + 16 + 1024;
const MAX_COUNTER = 2n ** 48n - 1n;
const CHANNEL_RELAY = 0;
const CHANNEL_RTC = 1;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function subtle() {
  const api = globalThis.crypto?.subtle;
  if (!api) {
    throw new Error('当前环境不支持 WebCrypto（公网访问必须使用 HTTPS 安全上下文）。');
  }
  return api;
}

export function randomBytes(length) {
  const buf = new Uint8Array(length);
  globalThis.crypto.getRandomValues(buf);
  return buf;
}

export function concatBytes(...chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function toBase64Url(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength).toString('base64url');
  }
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < arr.length; i += step) {
    binary += String.fromCharCode(...arr.subarray(i, i + step));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) {
    throw new Error('无效的 Base64URL 编码。');
  }
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(text, 'base64url');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function timingSafeEqualBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function encodeLengthPrefixed(str) {
  const bytes = textEncoder.encode(String(str));
  const out = new Uint8Array(4 + bytes.byteLength);
  new DataView(out.buffer).setUint32(0, bytes.byteLength, false);
  out.set(bytes, 4);
  return out;
}

async function sha256(...parts) {
  const data = parts.length === 1 ? parts[0] : concatBytes(...parts);
  return new Uint8Array(await subtle().digest('SHA-256', data));
}

async function hkdfBytes(ikm, salt, info, byteLength) {
  const baseKey = await subtle().importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await subtle().deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info: typeof info === 'string' ? textEncoder.encode(info) : info
    },
    baseKey,
    byteLength * 8
  );
  return new Uint8Array(bits);
}

async function hmacSha256(keyBytes, data) {
  const key = await subtle().importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle().sign('HMAC', key, data));
}

async function aesGcmEncrypt(keyBytes, iv12, plaintext, aad) {
  const key = await subtle().importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
  const cipher = await subtle().encrypt({ name: 'AES-GCM', iv: iv12, additionalData: aad }, key, plaintext);
  return new Uint8Array(cipher);
}

async function aesGcmDecrypt(keyBytes, iv12, ciphertext, aad) {
  const key = await subtle().importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  const plain = await subtle().decrypt({ name: 'AES-GCM', iv: iv12, additionalData: aad }, key, ciphertext);
  return new Uint8Array(plain);
}

export function assertValidP256RawPublicKey(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 65 || bytes[0] !== 0x04) {
    throw Object.assign(new Error('无效的设备公钥格式。'), { code: 'INVALID_PUBLIC_KEY' });
  }
}

export async function generateIdentityKeyPair() {
  const pair = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicKeyRaw = new Uint8Array(await subtle().exportKey('raw', pair.publicKey));
  const privateKeyJwk = await subtle().exportKey('jwk', pair.privateKey);
  const publicKeyJwk = await subtle().exportKey('jwk', pair.publicKey);
  const fingerprint = await computeKeyFingerprint(publicKeyRaw);
  return {
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    publicKeyRaw,
    publicKeyB64: toBase64Url(publicKeyRaw),
    privateKeyJwk,
    publicKeyJwk,
    fingerprint
  };
}

export async function importIdentityKeyPair({ privateKeyJwk, publicKeyB64 }) {
  if (!privateKeyJwk || typeof privateKeyJwk !== 'object') {
    throw Object.assign(new Error('设备私钥数据缺失。'), { code: 'INVALID_KEY' });
  }
  const privateKey = await subtle().importKey('jwk', privateKeyJwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicKeyRaw = fromBase64Url(publicKeyB64);
  assertValidP256RawPublicKey(publicKeyRaw);
  const publicKey = await subtle().importKey('raw', publicKeyRaw, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
  const fingerprint = await computeKeyFingerprint(publicKeyRaw);
  return {
    publicKey,
    privateKey,
    publicKeyRaw,
    publicKeyB64,
    privateKeyJwk,
    fingerprint
  };
}

export async function importRemotePublicKey(rawOrB64) {
  const raw = typeof rawOrB64 === 'string' ? fromBase64Url(rawOrB64) : rawOrB64;
  assertValidP256RawPublicKey(raw);
  const key = await subtle().importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
  return { key, raw, b64: toBase64Url(raw) };
}

export async function computeKeyFingerprint(rawOrB64) {
  const raw = typeof rawOrB64 === 'string' ? fromBase64Url(rawOrB64) : rawOrB64;
  assertValidP256RawPublicKey(raw);
  const digest = await sha256(raw);
  const hex = Array.from(digest.subarray(0, 8), b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

async function ecdh(privateKey, remotePublicKey) {
  const bits = await subtle().deriveBits({ name: 'ECDH', public: remotePublicKey }, privateKey, 256);
  return new Uint8Array(bits);
}

function buildNonce(salt4, counterBigInt) {
  const iv = new Uint8Array(12);
  iv.set(salt4, 0);
  new DataView(iv.buffer).setBigUint64(4, counterBigInt, false);
  return iv;
}

function buildAad(channelId, directionByte, counterBigInt) {
  const aad = new Uint8Array(10);
  aad[0] = channelId & 0xff;
  aad[1] = directionByte & 0xff;
  new DataView(aad.buffer).setBigUint64(2, counterBigInt, false);
  return aad;
}

export async function createChannelCipher({ role, channelId, keyC2H, saltC2H, keyH2C, saltH2C }) {
  const isClient = role === 'client';
  const sendKey = await subtle().importKey('raw', isClient ? keyC2H : keyH2C, 'AES-GCM', false, ['encrypt']);
  const recvKey = await subtle().importKey('raw', isClient ? keyH2C : keyC2H, 'AES-GCM', false, ['decrypt']);
  const sendSalt = isClient ? saltC2H : saltH2C;
  const recvSalt = isClient ? saltH2C : saltC2H;
  const sendDir = isClient ? 1 : 2;
  const recvDir = isClient ? 2 : 1;

  let sendCounter = 0n;
  let recvCounter = 0n;
  let closed = false;
  let sendChain = Promise.resolve();
  let recvChain = Promise.resolve();

  function close() {
    closed = true;
  }

  function encrypt(plaintext) {
    const task = sendChain.then(async () => {
      if (closed) throw Object.assign(new Error('加密信道已关闭。'), { code: 'CHANNEL_CLOSED' });
      const data = plaintext instanceof Uint8Array ? plaintext : new Uint8Array(plaintext);
      if (data.byteLength > MAX_PLAINTEXT_FRAME_BYTES) {
        throw Object.assign(new Error('明文帧超过最大长度限制。'), { code: 'FRAME_TOO_LARGE' });
      }
      if (sendCounter > MAX_COUNTER) {
        closed = true;
        throw Object.assign(new Error('会话密钥计数已达上限，需要重新握手。'), { code: 'NONCE_EXHAUSTED' });
      }
      const counter = sendCounter;
      sendCounter += 1n;
      const iv = buildNonce(sendSalt, counter);
      const aad = buildAad(channelId, sendDir, counter);
      const ciphertext = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: aad }, sendKey, data));
      const frame = new Uint8Array(8 + ciphertext.byteLength);
      new DataView(frame.buffer).setBigUint64(0, counter, false);
      frame.set(ciphertext, 8);
      return frame;
    });
    sendChain = task.catch(() => {});
    return task;
  }

  function decrypt(frameBytes) {
    const task = recvChain.then(async () => {
      if (closed) throw Object.assign(new Error('加密信道已关闭。'), { code: 'CHANNEL_CLOSED' });
      const frame = frameBytes instanceof Uint8Array ? frameBytes : new Uint8Array(frameBytes);
      if (frame.byteLength < 8 + 16 || frame.byteLength > MAX_ENCRYPTED_FRAME_BYTES) {
        closed = true;
        throw Object.assign(new Error('收到非法长度的加密帧，信道已断开。'), { code: 'INVALID_FRAME' });
      }
      const counter = new DataView(frame.buffer, frame.byteOffset, 8).getBigUint64(0, false);
      if (counter !== recvCounter) {
        closed = true;
        throw Object.assign(new Error('检测到帧重放或乱序，已强制中断加密信道。'), { code: 'REPLAY_OR_REORDER' });
      }
      if (recvCounter > MAX_COUNTER) {
        closed = true;
        throw Object.assign(new Error('会话密钥计数已达上限，需要重新握手。'), { code: 'NONCE_EXHAUSTED' });
      }
      const iv = buildNonce(recvSalt, counter);
      const aad = buildAad(channelId, recvDir, counter);
      let plain;
      try {
        plain = new Uint8Array(await subtle().decrypt(
          { name: 'AES-GCM', iv, additionalData: aad },
          recvKey,
          frame.subarray(8)
        ));
      } catch {
        closed = true;
        throw Object.assign(new Error('密文完整性校验失败，信道已断开。'), { code: 'DECRYPT_FAILED' });
      }
      recvCounter += 1n;
      return plain;
    });
    recvChain = task.catch(() => {});
    return task;
  }

  return {
    channelId,
    encrypt,
    decrypt,
    close,
    get isClosed() { return closed; },
    get sentFrames() { return Number(sendCounter); },
    get receivedFrames() { return Number(recvCounter); }
  };
}

async function deriveSessionCiphers(role, masterSecret, transcriptHash) {
  const relayMaterial = await hkdfBytes(masterSecret, transcriptHash, 'morai-v1-channel-relay', 72);
  const rtcMaterial = await hkdfBytes(masterSecret, transcriptHash, 'morai-v1-channel-rtc', 72);
  const confirmKey = await hkdfBytes(masterSecret, transcriptHash, 'morai-v1-confirm', 32);
  const hostInfoKey = await hkdfBytes(masterSecret, transcriptHash, 'morai-v1-host-info-key', 32);
  const hostInfoIv = await hkdfBytes(masterSecret, transcriptHash, 'morai-v1-host-info-iv', 12);

  const relayCipher = await createChannelCipher({
    role,
    channelId: CHANNEL_RELAY,
    keyC2H: relayMaterial.subarray(0, 32),
    saltC2H: relayMaterial.subarray(32, 36),
    keyH2C: relayMaterial.subarray(36, 68),
    saltH2C: relayMaterial.subarray(68, 72)
  });
  const rtcCipher = await createChannelCipher({
    role,
    channelId: CHANNEL_RTC,
    keyC2H: rtcMaterial.subarray(0, 32),
    saltC2H: rtcMaterial.subarray(32, 36),
    keyH2C: rtcMaterial.subarray(36, 68),
    saltH2C: rtcMaterial.subarray(68, 72)
  });

  return { relayCipher, rtcCipher, confirmKey, hostInfoKey, hostInfoIv };
}

function buildH0(hostId, connectionId, hostStaticPubRaw, clientEphPubRaw) {
  return sha256(
    textEncoder.encode(PROTOCOL_NAME),
    encodeLengthPrefixed(hostId),
    encodeLengthPrefixed(connectionId),
    hostStaticPubRaw,
    clientEphPubRaw
  );
}

// Client side: Step 1 -> produces handshake.init message and a finish(msg2) verifier.
export async function startClientHandshake({ hostId, connectionId, hostStaticPubB64, clientKeyPair, clientMeta = {} }) {
  const hostRemote = await importRemotePublicKey(hostStaticPubB64);
  const ephPair = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const clientEphPubRaw = new Uint8Array(await subtle().exportKey('raw', ephPair.publicKey));

  const h0 = await buildH0(hostId, connectionId, hostRemote.raw, clientEphPubRaw);
  const dhEs = await ecdh(ephPair.privateKey, hostRemote.key);
  const k1a = await hkdfBytes(dhEs, h0, 'morai-v1-hs1-id', 32);
  const iv1a = await hkdfBytes(dhEs, h0, 'morai-v1-hs1-id-iv', 12);
  const encClientPub = await aesGcmEncrypt(k1a, iv1a, clientKeyPair.publicKeyRaw, h0);

  const h1 = await sha256(h0, clientKeyPair.publicKeyRaw);
  const dhSs = await ecdh(clientKeyPair.privateKey, hostRemote.key);
  const k1b = await hkdfBytes(concatBytes(dhEs, dhSs), h1, 'morai-v1-hs1-meta', 32);
  const iv1b = await hkdfBytes(concatBytes(dhEs, dhSs), h1, 'morai-v1-hs1-meta-iv', 12);
  const metaPayload = textEncoder.encode(JSON.stringify({ ...clientMeta, ts: Date.now() }));
  const encMeta = await aesGcmEncrypt(k1b, iv1b, metaPayload, h1);

  const message1 = {
    v: PROTOCOL_VERSION,
    epk: toBase64Url(clientEphPubRaw),
    cid: toBase64Url(encClientPub),
    meta: toBase64Url(encMeta)
  };

  let finished = false;
  async function finish(message2) {
    if (finished) throw Object.assign(new Error('握手已完成，不可重复调用。'), { code: 'HANDSHAKE_ORDER' });
    finished = true;
    if (!message2 || message2.v !== PROTOCOL_VERSION || typeof message2.epk !== 'string' ||
        typeof message2.tag !== 'string' || typeof message2.info !== 'string') {
      throw Object.assign(new Error('主机握手响应格式无效。'), { code: 'HANDSHAKE_INVALID' });
    }
    const hostEphRemote = await importRemotePublicKey(message2.epk);
    const dhEe = await ecdh(ephPair.privateKey, hostEphRemote.key);
    const dhSe = await ecdh(clientKeyPair.privateKey, hostEphRemote.key);
    const transcriptHash = await sha256(h1, hostEphRemote.raw);
    const masterSecret = concatBytes(dhEs, dhSs, dhEe, dhSe);
    const derived = await deriveSessionCiphers('client', masterSecret, transcriptHash);

    const expectedTag = await hmacSha256(
      derived.confirmKey,
      concatBytes(textEncoder.encode('morai-v1-host-confirm'), transcriptHash)
    );
    const receivedTag = fromBase64Url(message2.tag);
    if (!timingSafeEqualBytes(expectedTag, receivedTag)) {
      derived.relayCipher.close();
      derived.rtcCipher.close();
      throw Object.assign(new Error('主机身份签名验证失败，可能存在中间人篡改或主机密钥已更换。'), {
        code: 'PEER_IDENTITY_MISMATCH'
      });
    }

    let hostInfo;
    try {
      const infoPlain = await aesGcmDecrypt(
        derived.hostInfoKey,
        derived.hostInfoIv,
        fromBase64Url(message2.info),
        transcriptHash
      );
      hostInfo = JSON.parse(textDecoder.decode(infoPlain));
    } catch {
      derived.relayCipher.close();
      derived.rtcCipher.close();
      throw Object.assign(new Error('无法解密主机信息。'), { code: 'DECRYPT_FAILED' });
    }

    return {
      hostInfo,
      transcriptHash,
      relayCipher: derived.relayCipher,
      rtcCipher: derived.rtcCipher
    };
  }

  return { message1, finish };
}

// Host side: verifies Message 1, authorizes client, and produces Message 2 + session ciphers.
export async function acceptClientHandshake({ hostId, connectionId, hostKeyPair, message1, authorizeClient, buildHostInfo }) {
  if (!message1 || message1.v !== PROTOCOL_VERSION || typeof message1.epk !== 'string' ||
      typeof message1.cid !== 'string' || typeof message1.meta !== 'string') {
    throw Object.assign(new Error('客户端握手消息格式无效。'), { code: 'HANDSHAKE_INVALID' });
  }
  const clientEphRemote = await importRemotePublicKey(message1.epk);
  const h0 = await buildH0(hostId, connectionId, hostKeyPair.publicKeyRaw, clientEphRemote.raw);
  const dhEs = await ecdh(hostKeyPair.privateKey, clientEphRemote.key);
  const k1a = await hkdfBytes(dhEs, h0, 'morai-v1-hs1-id', 32);
  const iv1a = await hkdfBytes(dhEs, h0, 'morai-v1-hs1-id-iv', 12);

  let clientStaticPubRaw;
  try {
    clientStaticPubRaw = await aesGcmDecrypt(k1a, iv1a, fromBase64Url(message1.cid), h0);
  } catch {
    throw Object.assign(new Error('客户端握手解密失败（主机密钥不匹配或消息被篡改）。'), { code: 'HANDSHAKE_DECRYPT_FAILED' });
  }
  const clientStaticRemote = await importRemotePublicKey(clientStaticPubRaw);

  const h1 = await sha256(h0, clientStaticRemote.raw);
  const dhSs = await ecdh(hostKeyPair.privateKey, clientStaticRemote.key);
  const k1b = await hkdfBytes(concatBytes(dhEs, dhSs), h1, 'morai-v1-hs1-meta', 32);
  const iv1b = await hkdfBytes(concatBytes(dhEs, dhSs), h1, 'morai-v1-hs1-meta-iv', 12);

  let clientMeta;
  try {
    const metaBytes = await aesGcmDecrypt(k1b, iv1b, fromBase64Url(message1.meta), h1);
    clientMeta = JSON.parse(textDecoder.decode(metaBytes));
  } catch {
    throw Object.assign(new Error('客户端认证数据解密失败。'), { code: 'HANDSHAKE_DECRYPT_FAILED' });
  }

  const clientFingerprint = await computeKeyFingerprint(clientStaticRemote.raw);
  const auth = await authorizeClient({
    clientStaticPubRaw: clientStaticRemote.raw,
    clientStaticPubB64: clientStaticRemote.b64,
    clientFingerprint,
    clientMeta
  });
  if (!auth?.ok) {
    throw Object.assign(new Error(auth?.message || '设备未授权或已被吊销，请重新扫码配对。'), {
      code: auth?.code || 'AUTH_REQUIRED'
    });
  }

  const hostEphPair = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const hostEphPubRaw = new Uint8Array(await subtle().exportKey('raw', hostEphPair.publicKey));
  const dhEe = await ecdh(hostEphPair.privateKey, clientEphRemote.key);
  const dhSe = await ecdh(hostEphPair.privateKey, clientStaticRemote.key);
  const transcriptHash = await sha256(h1, hostEphPubRaw);
  const masterSecret = concatBytes(dhEs, dhSs, dhEe, dhSe);
  const derived = await deriveSessionCiphers('host', masterSecret, transcriptHash);

  const confirmTag = await hmacSha256(
    derived.confirmKey,
    concatBytes(textEncoder.encode('morai-v1-host-confirm'), transcriptHash)
  );
  const hostInfoObj = typeof buildHostInfo === 'function'
    ? await buildHostInfo(auth)
    : { protocolVersion: PROTOCOL_VERSION };
  const encHostInfo = await aesGcmEncrypt(
    derived.hostInfoKey,
    derived.hostInfoIv,
    textEncoder.encode(JSON.stringify(hostInfoObj)),
    transcriptHash
  );

  const message2 = {
    v: PROTOCOL_VERSION,
    epk: toBase64Url(hostEphPubRaw),
    tag: toBase64Url(confirmTag),
    info: toBase64Url(encHostInfo)
  };

  return {
    message2,
    auth,
    clientStaticPubB64: clientStaticRemote.b64,
    clientFingerprint,
    clientMeta,
    transcriptHash,
    relayCipher: derived.relayCipher,
    rtcCipher: derived.rtcCipher
  };
}

// Compute a Host registration proof for a relay server challenge so unauthorized parties
// cannot hijack an existing hostId even on a shared relay.
export async function computeRelayHostAuthProof({ hostId, hostStaticPubB64, hostAuthSecret, challenge }) {
  const key = await sha256(
    textEncoder.encode('morai-relay-host-auth-v1'),
    encodeLengthPrefixed(hostAuthSecret || '')
  );
  const mac = await hmacSha256(
    key,
    concatBytes(
      encodeLengthPrefixed(hostId),
      encodeLengthPrefixed(hostStaticPubB64),
      encodeLengthPrefixed(challenge)
    )
  );
  return toBase64Url(mac);
}

const USER_KEY_PATTERN = /^mrk_([a-z0-9]{10,20})_([A-Za-z0-9_-]{24,64})$/;

export function parseUserRelayKeyId(rawKey) {
  if (typeof rawKey !== 'string') return '';
  const m = USER_KEY_PATTERN.exec(rawKey.trim());
  return m ? m[1] : '';
}

function hexToBytes(hex) {
  const clean = String(hex || '').trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function deriveUserRelayKeyMaterial(rawKey) {
  return sha256(textEncoder.encode('morai-relay-user-key-v1:' + String(rawKey || '').trim()));
}

export async function computeUserHostAuthProof({ rawKey, hostId, hostStaticPubB64, challenge }) {
  const key = await deriveUserRelayKeyMaterial(rawKey);
  const mac = await hmacSha256(
    key,
    concatBytes(
      textEncoder.encode('morai-user-host-v1'),
      encodeLengthPrefixed(hostId),
      encodeLengthPrefixed(hostStaticPubB64),
      encodeLengthPrefixed(challenge)
    )
  );
  return toBase64Url(mac);
}

export async function computeUserHostAuthProofFromHash({ keyHashHex, hostId, hostStaticPubB64, challenge }) {
  const key = hexToBytes(keyHashHex);
  const mac = await hmacSha256(
    key,
    concatBytes(
      textEncoder.encode('morai-user-host-v1'),
      encodeLengthPrefixed(hostId),
      encodeLengthPrefixed(hostStaticPubB64),
      encodeLengthPrefixed(challenge)
    )
  );
  return toBase64Url(mac);
}

export async function computeUserClientAuthProof({ rawKey, hostId, challenge }) {
  const key = await deriveUserRelayKeyMaterial(rawKey);
  const mac = await hmacSha256(
    key,
    concatBytes(
      textEncoder.encode('morai-user-client-v1'),
      encodeLengthPrefixed(hostId),
      encodeLengthPrefixed(challenge)
    )
  );
  return toBase64Url(mac);
}

export async function computeUserClientAuthProofFromHash({ keyHashHex, hostId, challenge }) {
  const key = hexToBytes(keyHashHex);
  const mac = await hmacSha256(
    key,
    concatBytes(
      textEncoder.encode('morai-user-client-v1'),
      encodeLengthPrefixed(hostId),
      encodeLengthPrefixed(challenge)
    )
  );
  return toBase64Url(mac);
}
