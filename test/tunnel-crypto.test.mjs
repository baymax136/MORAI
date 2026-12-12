import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acceptClientHandshake,
  computeKeyFingerprint,
  computeRelayHostAuthProof,
  generateIdentityKeyPair,
  importIdentityKeyPair,
  startClientHandshake
} from '../lib/tunnel-crypto.mjs';
import {
  MUX_FLAG_END,
  MUX_TYPE,
  chunkBinaryPayload,
  decodeMuxFrame,
  decodeMuxJson,
  decodeRelayPairingPayload,
  encodeMuxFrame,
  encodeRelayPairingPayload
} from '../lib/tunnel-mux.mjs';

test('4-DH ECDH P-256 E2EE handshake establishes independent Relay and RTC cipher channels', async () => {
  const host = await generateIdentityKeyPair();
  const client = await generateIdentityKeyPair();
  const reimportedHost = await importIdentityKeyPair({
    privateKeyJwk: host.privateKeyJwk,
    publicKeyB64: host.publicKeyB64
  });
  assert.equal(reimportedHost.fingerprint, host.fingerprint);
  assert.match(host.fingerprint, /^[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/);

  const hsClient = await startClientHandshake({
    hostId: 'host-abc-1234',
    connectionId: 'conn-001',
    hostStaticPubB64: host.publicKeyB64,
    clientKeyPair: client,
    clientMeta: { deviceName: 'Test Phone', pairingCode: 'ABCD-1234' }
  });

  const hsHost = await acceptClientHandshake({
    hostId: 'host-abc-1234',
    connectionId: 'conn-001',
    hostKeyPair: reimportedHost,
    message1: hsClient.message1,
    authorizeClient: ({ clientStaticPubB64, clientMeta }) => {
      assert.equal(clientStaticPubB64, client.publicKeyB64);
      assert.equal(clientMeta.pairingCode, 'ABCD-1234');
      return { ok: true, deviceId: 'dev-1' };
    },
    buildHostInfo: () => ({ machineName: 'Workstation', protocolVersion: 1 })
  });

  const clientReady = await hsClient.finish(hsHost.message2);
  assert.equal(clientReady.hostInfo.machineName, 'Workstation');

  // Bidirectional Relay channel (channel 0)
  const enc1 = await clientReady.relayCipher.encrypt(new TextEncoder().encode('hello host via relay'));
  const dec1 = await hsHost.relayCipher.decrypt(enc1);
  assert.equal(new TextDecoder().decode(dec1), 'hello host via relay');

  const enc2 = await hsHost.relayCipher.encrypt(new TextEncoder().encode('hello client via relay'));
  const dec2 = await clientReady.relayCipher.decrypt(enc2);
  assert.equal(new TextDecoder().decode(dec2), 'hello client via relay');

  // Independent RTC channel (channel 1) has separate key & nonce space
  const rtcEnc = await clientReady.rtcCipher.encrypt(new TextEncoder().encode('hello host via p2p'));
  const rtcDec = await hsHost.rtcCipher.decrypt(rtcEnc);
  assert.equal(new TextDecoder().decode(rtcDec), 'hello host via p2p');

  // Cross-channel injection must fail closed
  const crossFrame = await clientReady.relayCipher.encrypt(new TextEncoder().encode('cross'));
  await assert.rejects(() => hsHost.rtcCipher.decrypt(crossFrame), { code: 'DECRYPT_FAILED' });
  assert.equal(hsHost.rtcCipher.isClosed, true);
});

test('E2EE handshake rejects MITM wrong pinned key and tampered confirm tag', async () => {
  const realHost = await generateIdentityKeyPair();
  const attackerHost = await generateIdentityKeyPair();
  const client = await generateIdentityKeyPair();

  // Client pinned realHost, attacker intercepts message1
  const hsClient = await startClientHandshake({
    hostId: 'host-mitm-test',
    connectionId: 'conn-mitm',
    hostStaticPubB64: realHost.publicKeyB64,
    clientKeyPair: client,
    clientMeta: { deviceName: 'Phone' }
  });

  await assert.rejects(
    () => acceptClientHandshake({
      hostId: 'host-mitm-test',
      connectionId: 'conn-mitm',
      hostKeyPair: attackerHost,
      message1: hsClient.message1,
      authorizeClient: () => ({ ok: true })
    }),
    { code: 'HANDSHAKE_DECRYPT_FAILED' }
  );

  // Valid host accepts, then relay tampers with message2 confirm tag
  const hsHost = await acceptClientHandshake({
    hostId: 'host-mitm-test',
    connectionId: 'conn-mitm',
    hostKeyPair: realHost,
    message1: hsClient.message1,
    authorizeClient: () => ({ ok: true })
  });
  const tamperedMsg2 = { ...hsHost.message2, tag: hsHost.message2.tag.slice(0, -2) + 'AA' };
  await assert.rejects(() => hsClient.finish(tamperedMsg2), { code: 'PEER_IDENTITY_MISMATCH' });
});

test('E2EE channel cipher fails closed on replay, reorder, and ciphertext bit-flip', async () => {
  const host = await generateIdentityKeyPair();
  const client = await generateIdentityKeyPair();
  const hsC = await startClientHandshake({
    hostId: 'host-replay',
    connectionId: 'conn-r1',
    hostStaticPubB64: host.publicKeyB64,
    clientKeyPair: client
  });
  const hsH = await acceptClientHandshake({
    hostId: 'host-replay',
    connectionId: 'conn-r1',
    hostKeyPair: host,
    message1: hsC.message1,
    authorizeClient: () => ({ ok: true })
  });
  const ready = await hsC.finish(hsH.message2);

  const f0 = await ready.relayCipher.encrypt(new TextEncoder().encode('frame-0'));
  const f1 = await ready.relayCipher.encrypt(new TextEncoder().encode('frame-1'));
  const f2 = await ready.relayCipher.encrypt(new TextEncoder().encode('frame-2'));

  // Decrypt f0 ok, then replay f0 -> REPLAY_OR_REORDER and channel closes
  assert.equal(new TextDecoder().decode(await hsH.relayCipher.decrypt(f0)), 'frame-0');
  await assert.rejects(() => hsH.relayCipher.decrypt(f0), { code: 'REPLAY_OR_REORDER' });
  assert.equal(hsH.relayCipher.isClosed, true);

  // Reorder test on rtcCipher (send f1 before f0)
  const r0 = await ready.rtcCipher.encrypt(new TextEncoder().encode('r-0'));
  const r1 = await ready.rtcCipher.encrypt(new TextEncoder().encode('r-1'));
  assert.ok(r0.byteLength > 24);
  await assert.rejects(() => hsH.rtcCipher.decrypt(r1), { code: 'REPLAY_OR_REORDER' });

  // Bit-flip tamper test on fresh session
  const hsC2 = await startClientHandshake({
    hostId: 'host-flip',
    connectionId: 'conn-f1',
    hostStaticPubB64: host.publicKeyB64,
    clientKeyPair: client
  });
  const hsH2 = await acceptClientHandshake({
    hostId: 'host-flip',
    connectionId: 'conn-f1',
    hostKeyPair: host,
    message1: hsC2.message1,
    authorizeClient: () => ({ ok: true })
  });
  const ready2 = await hsC2.finish(hsH2.message2);
  const tampered = new Uint8Array(await ready2.relayCipher.encrypt(new TextEncoder().encode('secret')));
  tampered[tampered.length - 1] ^= 0x01;
  await assert.rejects(() => hsH2.relayCipher.decrypt(tampered), { code: 'DECRYPT_FAILED' });

  assert.ok(f1.byteLength > 0 && f2.byteLength > 0);
});

test('mux framing, binary chunking, relay host auth proof, and pairing payload codec work cleanly', async () => {
  const frame = encodeMuxFrame(MUX_TYPE.HTTP_REQ_HEAD, 42, { method: 'POST', path: '/api/threads' }, MUX_FLAG_END);
  const decoded = decodeMuxFrame(frame);
  assert.equal(decoded.type, MUX_TYPE.HTTP_REQ_HEAD);
  assert.equal(decoded.streamId, 42);
  assert.equal(decoded.flags, MUX_FLAG_END);
  assert.deepEqual(decodeMuxJson(decoded.payload), { method: 'POST', path: '/api/threads' });

  const big = new Uint8Array(110_000);
  big.fill(7);
  const parts = [...chunkBinaryPayload(big, 48 * 1024)];
  assert.equal(parts.length, 3);
  assert.equal(parts[0].end, false);
  assert.equal(parts[1].end, false);
  assert.equal(parts[2].end, true);
  assert.equal(parts.reduce((acc, p) => acc + p.chunk.byteLength, 0), 110_000);

  const host = await generateIdentityKeyPair();
  const fp = await computeKeyFingerprint(host.publicKeyB64);
  assert.equal(fp, host.fingerprint);
  const proof1 = await computeRelayHostAuthProof({
    hostId: 'host-1',
    hostStaticPubB64: host.publicKeyB64,
    hostAuthSecret: 'cluster-secret',
    challenge: 'nonce-1'
  });
  const proof2 = await computeRelayHostAuthProof({
    hostId: 'host-1',
    hostStaticPubB64: host.publicKeyB64,
    hostAuthSecret: 'wrong-secret',
    challenge: 'nonce-1'
  });
  assert.notEqual(proof1, proof2);

  const encodedPair = encodeRelayPairingPayload({
    v: 1,
    h: 'host-12345678',
    n: 'Office PC',
    k: host.publicKeyB64,
    r: ['https://a.example.com/', 'https://b.example.com'],
    t: 'ABCD-EFGH-JKLM',
    a: 'cluster-secret'
  });
  const parsedPair = decodeRelayPairingPayload(encodedPair);
  assert.equal(parsedPair.hostId, 'host-12345678');
  assert.deepEqual(parsedPair.relays, ['https://a.example.com', 'https://b.example.com']);
  assert.equal(parsedPair.pairingCode, 'ABCD-EFGH-JKLM');
  assert.equal(parsedPair.accessToken, 'cluster-secret');
});
