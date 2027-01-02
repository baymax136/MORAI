import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket, WebSocketServer } from 'ws';
import { RTCPeerConnection } from 'werift';
import { enforceRelayPolicy, normalizeRelayConfig, publicRelayConfig } from '../lib/relay-config.mjs';
import { createRelayDeviceStore, loadOrCreateHostIdentity } from '../lib/relay-devices.mjs';
import { createRelayHostManager } from '../lib/relay-host.mjs';
import { createRelayClient } from '../lib/relay-client.mjs';
import { streamWorkspaceFile } from '../lib/workspace-files.mjs';
import { generateIdentityKeyPair } from '../lib/tunnel-crypto.mjs';
import { decodeRelayPairingPayload, encodeRelayPairingPayload } from '../lib/tunnel-mux.mjs';
import { buildTurnCredentials, createRelayServer } from '../relay-server/server.mjs';

async function waitFor(predicate, timeoutMs = 6000, intervalMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await delay(intervalMs);
  }
  throw new Error('Timed out waiting for condition');
}

function createMockLocalMorai(internalAuthToken, workspace) {
  const sseControllers = new Set();
  const webRequests = [];
  const server = createServer((req, res) => {
    if (req.headers['x-morai-internal-auth'] !== internalAuthToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (workspace && req.method === 'GET' && url.pathname === '/api/threads/t1/file') {
      return void streamWorkspaceFile(workspace, 'fixture.bin', req, res, true);
    }
    if (workspace && req.method === 'GET' && url.pathname === '/api/pets/assets/l2d-aabbccdd/model/test.moc3') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return res.end(Buffer.alloc(192 * 1024, 17));
    }
    if (req.method === 'GET' && url.pathname === '/api/machine') {
      if (url.searchParams.get('pending') === '1') {
        const timer = setTimeout(() => res.end('{}'), 5000);
        res.on('close', () => clearTimeout(timer));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ id: 'mock-pc', name: 'Test Workstation', device: req.headers['x-morai-remote-device'] }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/echo-binary') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const full = Buffer.concat(chunks);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'X-Echo-Length': String(full.length)
        });
        res.end(full);
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/threads/t1/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write('event: state\ndata: {"step":1}\n\n');
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.write('event: state\ndata: {"step":2}\n\n');
        }
      }, 60);
      sseControllers.add({ res, timer });
      req.on('close', () => {
        clearTimeout(timer);
        sseControllers.delete({ res, timer });
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/control/frame') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, frame: 'stub' }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/transcribe') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          format: req.headers['x-morai-audio-format'] || '',
          live: req.headers['x-morai-audio-live'] || '',
          device: req.headers['x-morai-remote-device'] || '',
          bytes: Buffer.concat(chunks).length
        }));
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/client-defaults') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, received: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (req.headers['x-morai-internal-auth'] !== internalAuthToken) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname !== '/api/terminal/ws' && url.pathname !== '/api/transcribe/stream' &&
        url.pathname !== '/api/workspace-web/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      if (url.pathname === '/api/workspace-web/ws') {
        ws.on('message', (data, binary) => {
          if (!binary) return;
          webRequests.push(data.toString());
          for (let i = 0; i < 24; i++) ws.send(Buffer.alloc(32768, i));
        });
        return;
      }
      if (url.pathname === '/api/transcribe/stream') {
        let pcmBytes = 0;
        ws.send(JSON.stringify({ type: 'ready', punctuationMode: 'local' }));
        ws.on('message', (data, isBinary) => {
          if (isBinary) {
            pcmBytes += Buffer.from(data).length;
            ws.send(JSON.stringify({ type: 'partial', text: `pcm:${pcmBytes}` }));
          } else {
            const parsed = JSON.parse(data.toString('utf8'));
            if (parsed.type === 'end') ws.send(JSON.stringify({ type: 'done', bytes: pcmBytes }));
          }
        });
        return;
      }
      ws.send(JSON.stringify({ type: 'ready', shell: 'PowerShell', cwd: 'D:\\repo' }));
      ws.on('message', (data, isBinary) => {
        if (isBinary) ws.send(data, { binary: true });
        else {
          const parsed = JSON.parse(data.toString('utf8'));
          ws.send(JSON.stringify({ type: 'output', data: `echo:${parsed.data}` }));
        }
      });
    });
  });

  return {
    webRequests,
    async start() {
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      return server.address().port;
    },
    async close() {
      for (const item of sseControllers) {
        clearTimeout(item.timer);
        try { item.res.end(); } catch {}
      }
      await new Promise(done => wss.close(() => done()));
      await new Promise(done => server.close(() => done()));
    }
  };
}

test('relay config enforces HTTPS for public origins and policy guardrails block restricted routes', () => {
  assert.throws(
    () => normalizeRelayConfig({ enabled: true, relays: ['http://public.example.com'] }),
    /https:\/\//
  );
  const cfg = normalizeRelayConfig({
    enabled: true,
    relays: ['https://a.example.com', 'https://b.example.com', 'http://127.0.0.1:8790'],
    accessToken: 'super-secret-token-1234',
    policy: { allowTerminal: false, allowRemoteControl: false, allowConfiguration: false, allowFullAuto: false }
  });
  assert.equal(cfg.relays.length, 3);
  const pub = publicRelayConfig(cfg);
  assert.equal(pub.hasAccessToken, true);
  assert.ok(!pub.accessTokenPreview.includes('super-secret'));

  assert.equal(enforceRelayPolicy(cfg.policy, 'GET', '/api/terminal/ws').allowed, false);
  assert.equal(enforceRelayPolicy(cfg.policy, 'POST', '/api/control/frame').allowed, false);
  assert.equal(enforceRelayPolicy(cfg.policy, 'GET', '/api/configuration').allowed, false);
  for (const url of ['/api/workspaces/folders', '/api/workspaces/folder-match']) {
    assert.equal(enforceRelayPolicy(cfg.policy, 'POST', url).allowed, false);
    assert.equal(enforceRelayPolicy({ allowConfiguration: true }, 'POST', url).allowed, true);
  }
  assert.equal(enforceRelayPolicy(cfg.policy, 'POST', '/api/client-defaults', { codex: { permissionMode: 'full-access' } }).allowed, false);
  assert.equal(enforceRelayPolicy(cfg.policy, 'POST', '/api/client-defaults', { codex: { permissionMode: 'auto-review' } }).allowed, true);
  for (const path of ['/api/client-defaults', '/api/configuration/client-defaults']) {
    const policy = { allowConfiguration: true, allowFullAuto: false };
    assert.equal(enforceRelayPolicy(policy, 'POST', path, { 'kimi-pool': { permissionMode: 'yolo' } }).allowed, false);
    assert.equal(enforceRelayPolicy(policy, 'POST', path, { 'codex-pool': { permissions: ':danger-full-access' } }).allowed, false);
    assert.equal(enforceRelayPolicy(policy, 'POST', path, { 'antigravity-pool': { permissionMode: 'auto' } }).allowed, true);
  }
  assert.equal(enforceRelayPolicy(cfg.policy, 'GET', '/api/threads').allowed, true);
});

test('official relay aliases migrate in saved settings and old pairing links', () => {
  const expected = ['https://morai.huivos.com', 'https://morai2.huivos.com'];
  const relays = ['https://morai-a.huivos.com', 'https://morai-b.huivos.com', ...expected];

  assert.deepEqual(normalizeRelayConfig({ useBuiltinRelays: true }).relays, expected);
  assert.deepEqual(normalizeRelayConfig({ relays }).relays, expected);
  assert.deepEqual(normalizeRelayConfig({}, { relays }).relays, expected);
  assert.deepEqual(decodeRelayPairingPayload(encodeRelayPairingPayload({
    v: 1,
    h: 'test-host',
    k: 'test-public-key',
    r: relays
  })).relays, expected);
});

test('回到前台时缩短旧握手等待，跳过重试倒计时，关闭后不再重连', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sockets = [];
  class HangingSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      sockets.push(this);
    }
    close() { this.dispatchEvent(new Event('close')); }
  }
  const options = {
    hostId: 'foreground',
    hostPublicKey: (await generateIdentityKeyPair()).publicKeyB64,
    relays: ['https://one.example.com'],
    WebSocketImpl: HangingSocket
  };
  const client = createRelayClient(options);
  t.after(() => client.close());
  const connecting = client.connect();
  const waking = client.resume();
  assert.equal(sockets.length, 1);
  t.mock.timers.tick(1600);
  await Promise.resolve();
  assert.equal(sockets.length, 2);
  sockets[1].close();
  await Promise.all([connecting, waking].map(task => assert.rejects(task, { code: 'RELAY_UNREACHABLE' })));
  assert.equal(client.status().state, 'reconnecting');

  const retry = client.resume();
  assert.equal(sockets.length, 3);
  client.close();
  await assert.rejects(retry);
  t.mock.timers.tick(30_000);
  assert.equal(sockets.length, 3);
  assert.equal(client.status().state, 'closed');

  const multi = createRelayClient({ ...options, relays: [...options.relays, 'https://two.example.com'] });
  const failover = multi.resume();
  t.mock.timers.tick(3000);
  await Promise.resolve();
  assert.equal(new URL(sockets.at(-1).url).hostname, 'two.example.com');
  multi.close();
  await assert.rejects(failover);
});

test('dual-server Active-Standby HA failover, E2EE HTTP/binary/SSE/WS, revocation, and guardrails work end-to-end', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'morai-relay-e2e-'));
  const internalToken = randomBytes(24).toString('base64url');
  const clusterToken = 'shared-cluster-secret-2026';
  const mockLocal = createMockLocalMorai(internalToken);
  const localPort = await mockLocal.start();

  const relayA = createRelayServer({
    nodeId: 'relay-a',
    accessToken: clusterToken,
    turnSecret: 'turn-secret-a',
    turnUrls: ['turn:a.example.com:3478?transport=udp'],
    serveStatic: false,
    logger: { log() {} }
  });
  const relayB = createRelayServer({
    nodeId: 'relay-b',
    accessToken: clusterToken,
    turnSecret: 'turn-secret-b',
    turnUrls: ['turn:b.example.com:3478?transport=udp'],
    serveStatic: false,
    logger: { log() {} }
  });

  const addrA = await relayA.listen({ host: '127.0.0.1', port: 0 });
  const addrB = await relayB.listen({ host: '127.0.0.1', port: 0 });
  const originA = `http://127.0.0.1:${addrA.port}`;
  const originB = `http://127.0.0.1:${addrB.port}`;

  const identity = await loadOrCreateHostIdentity(tempDir, 'host-ha-0001');
  const deviceStore = createRelayDeviceStore(tempDir);
  let relayCfg = normalizeRelayConfig({
    enabled: true,
    relays: [originA, originB],
    accessToken: clusterToken,
    enableP2p: false,
    policy: { allowTerminal: true, allowRemoteControl: true, allowConfiguration: true, allowFullAuto: true }
  });

  const hostManager = createRelayHostManager({
    getIdentity: () => identity,
    deviceStore,
    getConfig: () => relayCfg,
    getMachineName: () => 'My Work PC',
    verifyPairingCode: code => code === 'PAIR-CODE-9999',
    localOrigin: `http://127.0.0.1:${localPort}`,
    localHost: `127.0.0.1:${localPort}`,
    localConnectHost: '127.0.0.1',
    localPort,
    internalAuthToken: internalToken,
    logger: { log() {} }
  });

  let client = null;
  let unauthClient = null;
  try {
    hostManager.sync();
    // Wait until host is registered on BOTH Server A and Server B simultaneously
    await waitFor(() => {
      const st = hostManager.status();
      return st.nodes.length === 2 && st.nodes.every(n => n.status === 'connected');
    });

    // 1. Unauthorized new client without pairing code must be rejected
    const strangerKey = await generateIdentityKeyPair();
    unauthClient = createRelayClient({
      hostId: identity.hostId,
      hostPublicKey: identity.publicKeyB64,
      relays: [originA, originB],
      clientKeyPair: strangerKey,
      accessToken: clusterToken,
      enableP2p: false,
      WebSocketImpl: WebSocket
    });
    await assert.rejects(() => unauthClient.connect(), { code: 'AUTH_REQUIRED' });
    assert.equal((await unauthClient.resume()).state, 'auth_error');
    unauthClient.close();
    assert.equal((await unauthClient.resume()).state, 'closed');

    // 2. Authorized client pairs with pairing code via Server A
    const phoneKey = await generateIdentityKeyPair();
    const sockets = [];
    class MobileSocket extends WebSocket {
      frames = 0;
      stalled = false;
      constructor(url) {
        super(url);
        sockets.push(this);
      }
      send(data) {
        if (typeof data !== 'string') this.frames++;
        if (!this.stalled) super.send(data);
      }
    }
    client = createRelayClient({
      hostId: identity.hostId,
      hostPublicKey: identity.publicKeyB64,
      relays: [originA, originB],
      clientKeyPair: phoneKey,
      deviceName: 'iPhone 16 Pro',
      pairingCode: 'PAIR-CODE-9999',
      accessToken: clusterToken,
      enableP2p: false,
      WebSocketImpl: MobileSocket
    });
    const st1 = await client.connect();
    assert.equal(st1.activeRelayOrigin, originA);
    assert.equal(st1.activeNodeId, 'relay-a');
    assert.equal(st1.machineName, 'My Work PC');
    assert.ok(st1.iceServers.some(s => String(s.urls).includes('turn:a.example.com')));

    // Foreground, visibility and online notifications share one encrypted probe.
    await Promise.all([client.resume(), client.resume(), client.resume()]);
    assert.equal(sockets.length, 1);
    assert.equal(sockets[0].frames, 1);
    assert.ok(client.status().rttMs > 0);

    // An OPEN socket can silently stop forwarding after Android switches networks.
    // Only the probe may use it. A concurrent POST must wait for the new session.
    sockets[0].stalled = true;
    const [resumed, queued] = await Promise.all([
      client.resume(),
      client.fetch('/api/echo-binary', { method: 'POST', body: 'once', signal: AbortSignal.timeout(5000) })
    ]);
    assert.equal(resumed.state, 'connected');
    assert.equal(await queued.text(), 'once');
    assert.equal(sockets[0].frames, 2);
    assert.equal(sockets.length, 2);

    // 3. HTTP JSON over E2EE tunnel
    const machineRes = await client.fetch('/api/machine');
    assert.equal(machineRes.status, 200);
    const machineData = await machineRes.json();
    assert.equal(machineData.id, 'mock-pc');
    assert.ok(machineData.device);

    // 4. Large binary upload & download (180 KiB split across multiple 48 KiB E2EE chunks)
    const bigPayload = randomBytes(180 * 1024);
    const binRes = await client.fetch('/api/echo-binary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: bigPayload
    });
    assert.equal(binRes.status, 200);
    assert.equal(binRes.headers.get('x-echo-length'), String(bigPayload.length));
    const echoed = Buffer.from(await binRes.arrayBuffer());
    assert.equal(Buffer.compare(echoed, bigPayload), 0);

    // A File must be read incrementally, including its final partial frame.
    const file = new File([bigPayload], 'archive.zip');
    file.arrayBuffer = () => assert.fail('不应一次读取整个附件');
    const fileRes = await client.fetch('/api/echo-binary', { method: 'POST', body: file });
    assert.deepEqual(Buffer.from(await fileRes.arrayBuffer()), bigPayload);

    // 4b. Voice HTTP transcribe header forwarding & anti-spoofing
    const voiceRes = await client.fetch('/api/transcribe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-MORAI-Audio-Format': 'audio/webm;codecs=opus',
        'X-MORAI-Audio-Live': '1',
        'X-MORAI-Internal-Auth': 'forged-token',
        'X-MORAI-Remote-Device': 'forged-device'
      },
      body: new Uint8Array([1, 2, 3, 4, 5, 6])
    });
    assert.equal(voiceRes.status, 200);
    const voiceData = await voiceRes.json();
    assert.equal(voiceData.format, 'audio/webm;codecs=opus');
    assert.equal(voiceData.live, '1');
    assert.equal(voiceData.bytes, 6);
    assert.notEqual(voiceData.device, 'forged-device');

    // 4c. Streaming voice WebSocket binary PCM16 over E2EE tunnel
    const voiceMsgs = [];
    let voiceWsOpen = false;
    const voiceWs = await client.openWebSocket('/api/transcribe/stream', {
      onOpen: () => { voiceWsOpen = true; },
      onMessage: data => voiceMsgs.push(JSON.parse(data)),
      onClose: () => {}
    });
    await waitFor(() => voiceWsOpen && voiceMsgs.some(m => m.type === 'ready'));
    voiceWs.send(new Int16Array(1600).buffer);
    await waitFor(() => voiceMsgs.some(m => m.type === 'partial' && m.text === 'pcm:3200'));
    voiceWs.send(JSON.stringify({ type: 'end' }));
    await waitFor(() => voiceMsgs.some(m => m.type === 'done' && m.bytes === 3200));
    voiceWs.close();

    // 5. Live SSE streaming over E2EE tunnel + clean abort
    const sseChunks = [];
    const sseAbort = new AbortController();
    const sseRes = await client.requestStream({
      method: 'GET',
      path: '/api/threads/t1/stream',
      headers: { accept: 'text/event-stream' },
      signal: sseAbort.signal,
      onChunk: chunk => sseChunks.push(new TextDecoder().decode(chunk)),
      onEnd: () => {},
      onError: () => {}
    });
    assert.equal(sseRes.status, 200);
    await waitFor(() => sseChunks.join('').includes('"step":2'));
    sseAbort.abort();

    // 6. Bidirectional WebSocket terminal over E2EE tunnel
    const wsMessages = [];
    let wsOpened = false;
    const wsHandle = await client.openWebSocket('/api/terminal/ws?agent=codex', {
      onOpen: () => { wsOpened = true; },
      onMessage: data => wsMessages.push(JSON.parse(data)),
      onClose: () => {}
    });
    await waitFor(() => wsOpened && wsMessages.some(m => m.type === 'ready'));
    wsHandle.send(JSON.stringify({ type: 'input', data: 'whoami' }));
    await waitFor(() => wsMessages.some(m => m.type === 'output' && m.data === 'echo:whoami'));
    wsHandle.close();

    // A 15-second heartbeat can remain green while the first microphone
    // request after an idle period would be stuck behind a chat update.
    // Also exercise a cancelled opening during a warm burst, before READY.
    for (const cold of [true, false]) {
      const offset = sockets.length;
      const voice = createRelayClient({
        hostId: identity.hostId, hostPublicKey: identity.publicKeyB64,
        relays: [originA], clientKeyPair: phoneKey, accessToken: clusterToken,
        enableP2p: true, RTCPeerConnectionImpl: null, WebSocketImpl: MobileSocket
      });
      try {
        const path = '/api/transcribe/stream?voice3=1&hold=1';
        const heard = [];
        const events = { onMessage: data => heard.push(JSON.parse(data)) };
        await voice.connect();
        await waitFor(() => voice.status().rttMs > 0);
        assert.equal(voice.status().transport, 'relay');
        assert.ok(voice.status().rttMs < 160);
        if (cold) {
          await delay(2600);
          sockets[offset].stalled = true;
        } else {
          const first = await voice.openWebSocket(path, events);
          await waitFor(() => heard.length === 1);
          first.close();
          heard.length = 0;
          sockets[offset].stalled = true;
          const stalled = await voice.openWebSocket(path, events);
          await delay(1250);
          assert.equal(sockets.length, offset + 1);
          stalled.close();
        }
        const mic = await voice.openWebSocket(path, events);
        await waitFor(() => heard.length === 1);
        assert.equal(voice.status().voiceRelay?.inUse, true);
        assert.equal(sockets.length, offset + 2);
        mic.send(new Uint8Array(1920));
        mic.send(JSON.stringify({ type: 'end' }));
        await waitFor(() => heard.at(-1).type === 'done');
        assert.deepEqual(heard.map(m => m.type), ['ready', 'partial', 'done']);
        assert.equal(heard.at(-1).bytes, 1920);
        mic.close();
        assert.equal(deviceStore.list().length, 1);
      } finally {
        voice.close();
      }
    }

    // 7. DUAL-SERVER ACTIVE-STANDBY FAILOVER: Kill Server A -> Client automatically switches to Server B!
    await relayA.close();
    await waitFor(() => client.status().state === 'connected' && client.status().activeRelayOrigin === originB, 8000);
    assert.equal(client.status().activeNodeId, 'relay-b');

    // Verify E2EE requests work seamlessly over Standby Server B without re-entering pairing code!
    const failoverRes = await client.fetch('/api/machine');
    assert.equal(failoverRes.status, 200);
    assert.equal((await failoverRes.json()).id, 'mock-pc');

    // 8. Live Public Security Guardrails enforcement
    relayCfg = normalizeRelayConfig({
      ...relayCfg,
      policy: { allowTerminal: false, allowRemoteControl: false, allowConfiguration: false, allowFullAuto: false }
    }, relayCfg);
    const blockedRemote = await client.fetch('/api/control/frame', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(blockedRemote.status, 403);
    assert.equal((await blockedRemote.json()).code, 'RELAY_POLICY_BLOCKED');

    const blockedFullAuto = await client.fetch('/api/client-defaults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codex: { permissionMode: 'full-access' } })
    });
    assert.equal(blockedFullAuto.status, 403);
    assert.equal((await blockedFullAuto.json()).code, 'RELAY_POLICY_BLOCKED');

    // 9. Single-device revocation immediately disconnects live client and blocks reconnect
    const pairedDevice = deviceStore.list()[0];
    assert.ok(pairedDevice);
    deviceStore.revoke(pairedDevice.id);
    const kicked = hostManager.disconnectDevice(pairedDevice.id, 'DEVICE_REVOKED');
    assert.equal(kicked, 1);
    await waitFor(() => client.status().state === 'auth_error', 6000);
    assert.match(client.status().lastError, /吊销/);

    // Verify TURN credential generator rejects forged requests
    const badTurn = await fetch(`${originB}/api/relay/turn-credentials?connectionId=fake&token=bad`);
    assert.equal(badTurn.status, 403);
    const builtTurn = buildTurnCredentials({
      turnSecret: 'secret-xyz',
      turnUrls: ['turn:b.example.com:3478'],
      stunUrls: ['stun:b.example.com:3478'],
      connectionId: 'conn-1'
    });
    assert.equal(builtTurn.iceServers.length, 2);
    assert.ok(builtTurn.iceServers[1].username.endsWith(':conn-1'));
    assert.ok(builtTurn.iceServers[1].credential.length > 10);
  } finally {
    client?.close();
    unauthClient?.close();
    hostManager.close();
    await relayA.close().catch(() => {});
    await relayB.close().catch(() => {});
    await mockLocal.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('E2EE tunnel upgrades automatically to direct WebRTC P2P DataChannel and serves encrypted traffic', async t => {
  const tempDir = mkdtempSync(join(tmpdir(), 'morai-relay-p2p-'));
  const internalToken = randomBytes(24).toString('base64url');
  const mockLocal = createMockLocalMorai(internalToken, tempDir);
  const localPort = await mockLocal.start();

  const relay = createRelayServer({
    nodeId: 'relay-p2p',
    stunUrls: [],
    turnUrls: [],
    serveStatic: false,
    logger: { log() {} }
  });
  const addr = await relay.listen({ host: '127.0.0.1', port: 0 });
  const origin = `http://127.0.0.1:${addr.port}`;

  const identity = await loadOrCreateHostIdentity(tempDir, 'host-p2p-0001');
  const deviceStore = createRelayDeviceStore(tempDir);
  const relayCfg = normalizeRelayConfig({
    enabled: true,
    relays: [origin],
    enableP2p: true
  });

  const hostManager = createRelayHostManager({
    getIdentity: () => identity,
    deviceStore,
    getConfig: () => relayCfg,
    getMachineName: () => 'P2P Host',
    verifyPairingCode: code => code === 'P2P-CODE',
    localOrigin: `http://127.0.0.1:${localPort}`,
    localHost: `127.0.0.1:${localPort}`,
    localConnectHost: '127.0.0.1',
    localPort,
    internalAuthToken: internalToken,
    logger: { log() {} }
  });

  let client = null;
  try {
    hostManager.sync();
    await waitFor(() => hostManager.status().nodes[0]?.status === 'connected');

    const phoneKey = await generateIdentityKeyPair();
    let direct, receivedDirect = 0;
    class TestPeer extends RTCPeerConnection {
      createDataChannel(...args) {
        direct = super.createDataChannel(...args);
        direct.onMessage.subscribe(data => { if (data.byteLength > 32768) receivedDirect++; });
        return direct;
      }
    }
    client = createRelayClient({
      hostId: identity.hostId,
      hostPublicKey: identity.publicKeyB64,
      relays: [origin],
      clientKeyPair: phoneKey,
      pairingCode: 'P2P-CODE',
      enableP2p: true,
      WebSocketImpl: WebSocket,
      RTCPeerConnectionImpl: TestPeer
    });
    await client.connect();

    // Wait for background WebRTC DataChannel negotiation & E2EE CHANNEL_PROBE verification
    await waitFor(() => client.status().transport === 'p2p', 8000);
    assert.equal(client.status().transport, 'p2p');
    assert.equal((await client.resume()).transport, 'p2p');
    assert.ok(client.status().rttMs > 0);

    // Now send an E2EE HTTP request — it flows directly over the WebRTC P2P DataChannel!
    const res = await client.fetch('/api/machine');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.id, 'mock-pc');

    // A retry must work through the relay even while the P2P channel is still open.
    const bytes = randomBytes(512 * 1024);
    writeFileSync(join(tempDir, 'fixture.bin'), bytes);
    const first = await client.fetch('/api/threads/t1/file', {
      headers: { Range: 'bytes=0-262143' }, signal: AbortSignal.timeout(6000)
    });
    assert.equal(first.status, 206);
    assert.deepEqual(Buffer.from(await first.arrayBuffer()), bytes.subarray(0, 262144));
    const rest = await client.fetch('/api/threads/t1/file', {
      headers: { Range: 'bytes=262144-', 'If-Match': first.headers.get('etag') },
      relayOnly: true, signal: AbortSignal.timeout(6000)
    });
    assert.equal(rest.status, 206);
    assert.deepEqual(Buffer.from(await rest.arrayBuffer()), bytes.subarray(262144));
    assert.equal(client.status().transport, 'p2p');

    await t.test('Live2D 重试走中继时，已建立的直连不能接管模型响应', async () => {
      const path = '/api/pets/assets/l2d-aabbccdd/model/test.moc3';
      for (const relayOnly of [false, true]) {
        receivedDirect = 0;
        const response = await client.fetch(path, { relayOnly, signal: AbortSignal.timeout(6000) });
        assert.equal(response.status, 200);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.alloc(192 * 1024, 17));
        assert.equal(receivedDirect > 0, !relayOnly);
      }
    });

    // Wait for an unanswered primary request. A separate authenticated
    // stream must deliver every audio byte once, without changing pairing.
    const controller = new AbortController();
    const pending = client.fetch('/api/machine?pending=1', { signal: controller.signal }).catch(e => e.name);
    await waitFor(() => client.busy());
    await delay(1500);
    const messages = [];
    const mic = await client.openWebSocket('/api/transcribe/stream?voice3=1&hold=1', {
      onMessage: text => messages.push(JSON.parse(text))
    });
    await waitFor(() => messages.some(m => m.type === 'ready'));
    assert.equal(client.status().voiceRelay?.inUse, true);
    controller.abort();
    assert.equal(await pending, 'AbortError');
    assert.equal(client.busy(), true);
    mic.send(new Uint8Array(1920));
    mic.send(new Uint8Array(960));
    mic.send(JSON.stringify({ type: 'end' }));
    await waitFor(() => messages.some(m => m.type === 'done'));
    assert.deepEqual(messages.map(m => m.type), ['ready', 'partial', 'partial', 'done']);
    assert.equal(messages.at(-1).bytes, 2880);
    mic.close();
    await waitFor(() => !client.busy());
    assert.equal(deviceStore.list().length, 1);
    assert.equal(client.status().transport, 'p2p');
    assert.equal((await (await client.fetch('/api/machine')).json()).id, 'mock-pc');
    await t.test('调试网页通过 P2P 接收内容，直连中断时中继补齐响应，不重复提交表单', async () => {
      const parts = [];
      receivedDirect = 0;
      let opened = false;
      const web = await client.openWebSocket('/api/workspace-web/ws?id=fixture', {
        onOpen() { opened = true; },
        onMessage(data, binary) {
          if (!binary) return;
          parts.push(Buffer.from(data));
          if (parts.length === 1) direct.close();
          web.send('written');
        }
      });
      await waitFor(() => opened);
      web.send(Buffer.from('POST /form HTTP/1.1'));
      await waitFor(() => parts.length >= 24);
      await waitFor(() => client.status().transport === 'relay');
      assert.ok(receivedDirect > 0, '视频响应必须实际经过直连');
      assert.deepEqual(parts, Array.from({ length: 24 }, (_, i) => Buffer.alloc(32768, i)));
      assert.deepEqual(mockLocal.webRequests, ['POST /form HTTP/1.1']);
      web.close();
    });
    await t.test('公网网页首包不等开通回执，直连未断但积压时加密中继抢先送达，迟到包去重', async () => {
      const held = [];
      let congested = false;
      class SlowPeer extends RTCPeerConnection {
        createDataChannel(...args) {
          const channel = super.createDataChannel(...args);
          const add = channel.addEventListener.bind(channel);
          channel.addEventListener = (name, listener) => add(name, name === 'message' ? event => {
            if (congested) held.push(() => listener(event));
            else listener(event);
          } : listener);
          return channel;
        }
      }
      const slow = createRelayClient({
        hostId: identity.hostId, hostPublicKey: identity.publicKeyB64, relays: [origin],
        clientKeyPair: phoneKey, enableP2p: true, WebSocketImpl: WebSocket, RTCPeerConnectionImpl: SlowPeer
      });
      try {
        await slow.connect();
        await waitFor(() => slow.status().transport === 'p2p', 8000);
        const parts = [];
        let opened = false;
        const web = await slow.openWebSocket('/api/workspace-web/ws?id=slow', {
          onOpen() { opened = true; },
          onMessage(bytes, binary, route) {
            if (!binary) return;
            parts.push({ route, bytes: Buffer.from(bytes) });
            web.send('written');
          }
        });
        assert.ok(web.webEarly && !opened);
        congested = true;
        web.send(Buffer.from('GET /clip HTTP/1.1'));
        await waitFor(() => held.length > 0);
        await waitFor(() => parts.length === 24, 1000);
        congested = false;
        for (const deliver of held) deliver();
        await slow.resume();
        assert.equal(slow.status().transport, 'p2p');
        assert.deepEqual(parts, Array.from({ length: 24 }, (_, i) => ({ route: 'relay', bytes: Buffer.alloc(32768, i) })));
        assert.deepEqual(mockLocal.webRequests, ['POST /form HTTP/1.1', 'GET /clip HTTP/1.1']);
        web.close();
      } finally { slow.close(); }
    });
  } finally {
    client?.close();
    hostManager.close();
    await relay.close();
    await mockLocal.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});
