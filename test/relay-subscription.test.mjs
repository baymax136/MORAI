import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { normalizeRelayConfig } from '../lib/relay-config.mjs';
import { createRelayDeviceStore, loadOrCreateHostIdentity } from '../lib/relay-devices.mjs';
import { createRelayHostManager } from '../lib/relay-host.mjs';
import { createRelayClient } from '../lib/relay-client.mjs';
import { generateIdentityKeyPair } from '../lib/tunnel-crypto.mjs';
import { createRelayAuthStore, signSessionToken } from '../relay-server/auth-store.mjs';
import { createRelayServer } from '../relay-server/server.mjs';

async function waitFor(predicate, timeoutMs = 6000, intervalMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await delay(intervalMs);
  }
  throw new Error('Timed out waiting for condition');
}

test('either relay lists the signed-in account’s online computers across peers without sharing an account session', async t => {
  const secret = randomBytes(32).toString('hex');
  const store = await createRelayAuthStore({ sqlitePath: ':memory:', trialDays: 3, allowRegistration: true });
  const { user, relayKey } = await store.registerUser({ email: 'peer-list@example.com', password: 'peer-list-pass' });
  await store.adminUpdateUser(user.id, { plan: 'basic' });
  const { user: other, relayKey: otherKey } = await store.registerUser({ email: 'peer-other@example.com', password: 'peer-other-pass' });
  const ports = await Promise.all([0, 1].map(async () => {
    const holder = createServer();
    await new Promise(resolve => holder.listen(0, '127.0.0.1', resolve));
    return { holder, port: holder.address().port };
  }));
  const origins = ports.map(({ port }) => `http://127.0.0.1:${port}`);
  await Promise.all(ports.map(({ holder }) => new Promise(resolve => holder.close(resolve))));
  const relays = origins.map((publicOrigin, i) => createRelayServer({ authStore: store, publicOrigin,
    peerOrigins: [origins[1 - i]], sessionSecret: secret, serveStatic: false, stunUrls: [], logger: { log() {} } }));
  const sandbox = mkdtempSync(join(tmpdir(), 'morai-peer-directory-'));
  const hosts = [];
  t.after(async () => {
    for (const host of hosts) host.close();
    for (const relay of relays) await relay.close();
    await store.close();
    rmSync(sandbox, { recursive: true, force: true });
  });
  await Promise.all(relays.map((relay, i) => relay.listen({ host: '127.0.0.1', port: ports[i].port })));

  async function startHost(id, accessToken, urls) {
    const dir = join(sandbox, id);
    const identity = await loadOrCreateHostIdentity(dir, id);
    const host = createRelayHostManager({ getIdentity: () => identity, deviceStore: createRelayDeviceStore(dir),
      getConfig: () => ({ enabled: true, relays: urls, accessToken, enableP2p: false }),
      getMachineName: () => id, localOrigin: 'http://127.0.0.1:1', localHost: '127.0.0.1:1', localPort: 1,
      internalAuthToken: 'directory-fixture', logger: { log() {} } });
    hosts.push(host);
    host.sync();
    await waitFor(() => host.status().nodes.filter(node => node.status === 'connected').length === urls.length);
    return identity.hostId;
  }
  const sharedHost = await startHost('directory-shared-host', relayKey, origins);
  const standbyHost = await startHost('directory-standby-host', relayKey, [origins[1]]);
  const otherHost = await startHost('directory-other-host', otherKey, [origins[1]]);
  const auth = claims => ({ headers: { Authorization: `Bearer ${signSessionToken(claims, secret)}` } });
  for (const origin of origins) {
    const url = `${origin}/api/account/online-hosts`;
    assert.equal((await fetch(url)).status, 401);
    const response = await fetch(url, auth({ role: 'user', uid: user.id }));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.hosts.map(host => host.hostId).sort(), [sharedHost, standbyHost].sort());
  }

  const standbyUrl = `${origins[1]}/api/account/online-hosts`;
  const peer = auth({ role: 'relay-directory', uid: user.id, aud: origins[1] });
  const peerResult = await (await fetch(standbyUrl, peer)).json();
  assert.deepEqual(Object.keys(peerResult), ['hosts']);
  assert.equal((await fetch(`${origins[1]}/api/account/me`, peer)).status, 401);
  assert.equal((await fetch(`${origins[0]}/api/account/online-hosts`, peer)).status, 401);
  const isolated = await (await fetch(`${origins[0]}/api/account/online-hosts`, auth({ role: 'user', uid: other.id }))).json();
  assert.deepEqual(isolated.hosts.map(host => host.hostId), [otherHost]);
});

function createMockLocalApp(internalToken) {
  const server = createServer((req, res) => {
    if (req.headers['x-morai-internal-auth'] !== internalToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end('{"error":"unauth"}');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, who: 'subscriber-pc' }));
  });
  return {
    async start() {
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      return server.address().port;
    },
    async close() {
      await new Promise(r => server.close(r));
    }
  };
}

test('subscription multi-tenant relay: signup trial, quota, tenant isolation, redeem code, payment webhook, key rotation, and expiry kick', async () => {
  const tempDirA = mkdtempSync(join(tmpdir(), 'morai-sub-a-'));
  const tempDirA2 = mkdtempSync(join(tmpdir(), 'morai-sub-a2-'));
  const internalToken = randomBytes(24).toString('base64url');
  const adminToken = 'admin-super-secret-2026';
  const webhookSecret = 'billing-hmac-secret-2026';

  const mockLocal = createMockLocalApp(internalToken);
  const localPort = await mockLocal.start();

  const authStore = await createRelayAuthStore({
    sqlitePath: ':memory:',
    trialDays: 3,
    trialAllowTurn: true
  });

  const relay = createRelayServer({
    nodeId: 'morai-sub-test',
    authStore,
    adminToken,
    billingWebhookSecret: webhookSecret,
    turnSecret: 'turn-sec',
    turnUrls: ['turn:morai.huivos.com:3478'],
    serveStatic: false,
    logger: { log() {} }
  });
  const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${port}`;

  let hostA1 = null;
  let hostA2 = null;
  let clientA = null;
  let clientB = null;
  try {
    // 0. Portal and Admin pages serve cleanly
    assert.equal((await fetch(`${base}/portal`)).status, 200);
    assert.equal((await fetch(`${base}/admin`)).status, 200);

    // 1. User A registers -> receives personal mrk_ key + 3-day trial (maxHosts=1)
    const regARes = await fetch(`${base}/api/account/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', password: 'password1234', displayName: 'Alice' })
    });
    assert.equal(regARes.status, 201);
    const cookieA = regARes.headers.get('set-cookie').split(';')[0];
    const regA = await regARes.json();
    assert.match(regA.relayKey, /^mrk_[a-z0-9]+_[A-Za-z0-9_-]+$/);
    assert.equal(regA.user.plan, 'trial');
    assert.equal(regA.user.maxHosts, 1);
    assert.equal(regA.user.subscriptionActive, true);

    // 2. User B registers independently
    const regBRes = await fetch(`${base}/api/account/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', password: 'password5678', displayName: 'Bob' })
    });
    assert.equal(regBRes.status, 201);
    const regB = await regBRes.json();

    const keyUrl = `${base}/api/account/relay-key`;
    assert.equal((await fetch(keyUrl)).status, 401);
    const loginA = await fetch(`${base}/api/account/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', password: 'password1234' })
    });
    assert.equal(loginA.status, 200);
    const loginCookieA = loginA.headers.get('set-cookie').split(';')[0];
    assert.equal('relayKey' in await loginA.json(), false);
    const keyA = await fetch(`${keyUrl}?userId=${regB.user.id}`, { headers: { Cookie: loginCookieA } });
    assert.equal(keyA.headers.get('cache-control'), 'no-store');
    assert.equal((await keyA.json()).relayKey, regA.relayKey);

    // 3. Alice connects Host A1 with her personal mrk_ key
    const idA1 = await loadOrCreateHostIdentity(tempDirA, 'host-alice-001');
    const devicesA1 = createRelayDeviceStore(tempDirA);
    let cfgA1 = normalizeRelayConfig({ enabled: true, relays: [base], accessToken: regA.relayKey, enableP2p: false });
    hostA1 = createRelayHostManager({
      getIdentity: () => idA1,
      deviceStore: devicesA1,
      getConfig: () => cfgA1,
      getMachineName: () => 'Alice PC 1',
      verifyPairingCode: code => code === 'ALICE-PAIR',
      localOrigin: `http://127.0.0.1:${localPort}`,
      localHost: `127.0.0.1:${localPort}`,
      localConnectHost: '127.0.0.1',
      localPort,
      internalAuthToken: internalToken,
      logger: { log() {} }
    });
    hostA1.sync();
    await waitFor(() => hostA1.status().nodes[0]?.status === 'connected');
    assert.equal(hostA1.status().nodes[0].subscription?.email, 'alice@example.com');

    // 4. Alice tries to connect a 2nd PC while on trial (maxHosts=1) -> HOST_QUOTA_EXCEEDED
    const idA2 = await loadOrCreateHostIdentity(tempDirA2, 'host-alice-002');
    const devicesA2 = createRelayDeviceStore(tempDirA2);
    let cfgA2 = normalizeRelayConfig({ enabled: true, relays: [base], accessToken: regA.relayKey, enableP2p: false });
    hostA2 = createRelayHostManager({
      getIdentity: () => idA2,
      deviceStore: devicesA2,
      getConfig: () => cfgA2,
      getMachineName: () => 'Alice PC 2',
      verifyPairingCode: code => code === 'ALICE-PAIR-2',
      localOrigin: `http://127.0.0.1:${localPort}`,
      localHost: `127.0.0.1:${localPort}`,
      localConnectHost: '127.0.0.1',
      localPort,
      internalAuthToken: internalToken,
      logger: { log() {} }
    });
    hostA2.sync();
    await waitFor(() => hostA2.status().nodes[0]?.lastErrorCode === 'HOST_QUOTA_EXCEEDED');

    // 5. Multi-tenant isolation: Bob cannot connect to Alice's Host A1 even if he knows hostId & pubKey!
    const bobPhone = await generateIdentityKeyPair();
    clientB = createRelayClient({
      hostId: idA1.hostId,
      hostPublicKey: idA1.publicKeyB64,
      relays: [base],
      clientKeyPair: bobPhone,
      pairingCode: 'ALICE-PAIR',
      accessToken: regB.relayKey,
      enableP2p: false,
      WebSocketImpl: WebSocket
    });
    await assert.rejects(() => clientB.connect(), { code: 'HOST_OFFLINE' });
    clientB.close();

    // 6. Alice's phone connects to Alice's Host A1 with Alice's mrk_ key -> E2EE succeeds!
    const alicePhone = await generateIdentityKeyPair();
    clientA = createRelayClient({
      hostId: idA1.hostId,
      hostPublicKey: idA1.publicKeyB64,
      relays: [base],
      clientKeyPair: alicePhone,
      pairingCode: 'ALICE-PAIR',
      accessToken: regA.relayKey,
      enableP2p: false,
      WebSocketImpl: WebSocket
    });
    await clientA.connect();
    const res = await clientA.fetch('/api/machine');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).who, 'subscriber-pc');

    // 6b. Account-login flow: GET /api/account/online-hosts lists Alice's online PC & returns relaySessionToken
    const hostsResA = await fetch(`${base}/api/account/online-hosts`, { headers: { Cookie: cookieA } });
    assert.equal(hostsResA.status, 200);
    const hostsDataA = await hostsResA.json();
    assert.equal(hostsDataA.hosts.length, 1);
    assert.equal(hostsDataA.hosts[0].hostId, idA1.hostId);
    assert.equal(hostsDataA.hosts[0].machineName, 'Alice PC 1');
    assert.ok(hostsDataA.hosts[0].fingerprint.includes('-'));
    assert.ok(hostsDataA.relaySessionToken);
    assert.equal('relayKey' in hostsDataA, false);
    const relayTokenHeaders = { Cookie: `morai_portal_session=${hostsDataA.relaySessionToken}` };
    assert.equal((await fetch(keyUrl, { headers: relayTokenHeaders })).status, 401);
    assert.equal((await fetch(`${base}/api/account/rotate-key`, { method: 'POST', headers: relayTokenHeaders })).status, 401);

    // Connect using ONLY account sessionToken from a BRAND-NEW unseen phone (ZERO pairing code, ZERO mrk_ key!)
    const aliceNewPhone = await generateIdentityKeyPair();
    const clientASession = createRelayClient({
      hostId: hostsDataA.hosts[0].hostId,
      hostPublicKey: hostsDataA.hosts[0].hostPublicKey,
      relays: [base],
      clientKeyPair: aliceNewPhone,
      deviceName: 'Alice Brand New iPhone',
      sessionToken: hostsDataA.relaySessionToken,
      enableP2p: false,
      WebSocketImpl: WebSocket
    });
    try {
      await clientASession.connect();
      const sRes = await clientASession.fetch('/api/machine');
      assert.equal(sRes.status, 200);
      assert.equal((await sRes.json()).who, 'subscriber-pc');
    } finally {
      clientASession.close();
    }

    // Multi-tenant isolation via account sessionToken: Bob logs in -> sees 0 hosts & cannot connect to Alice's PC
    const loginBRes = await fetch(`${base}/api/account/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', password: 'password5678' })
    });
    const cookieB = (loginBRes.headers.get('set-cookie') || '').split(';')[0];
    const hostsResB = await fetch(`${base}/api/account/online-hosts`, { headers: { Cookie: cookieB } });
    const hostsDataB = await hostsResB.json();
    assert.equal(hostsDataB.hosts.length, 0);
    const bobSessionClient = createRelayClient({
      hostId: idA1.hostId,
      hostPublicKey: idA1.publicKeyB64,
      relays: [base],
      clientKeyPair: bobPhone,
      pairingCode: 'ALICE-PAIR',
      sessionToken: hostsDataB.relaySessionToken,
      enableP2p: false,
      WebSocketImpl: WebSocket
    });
    try {
      await assert.rejects(() => bobSessionClient.connect(), { code: 'HOST_OFFLINE' });
    } finally {
      bobSessionClient.close();
    }

    // 7. Admin generates Pro redeem code -> Alice redeems -> upgrades to maxHosts=5, double-spend rejected
    const genRes = await fetch(`${base}/api/admin/codes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Token': adminToken },
      body: JSON.stringify({ plan: 'pro', durationDays: 30, count: 1, batchNote: 'test-batch' })
    });
    assert.equal(genRes.status, 201);
    const { codes } = await genRes.json();
    assert.equal(codes.length, 1);

    const redeem1 = await fetch(`${base}/api/account/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ code: codes[0].code })
    });
    assert.equal(redeem1.status, 200);
    const redeemedData = await redeem1.json();
    assert.equal(redeemedData.user.plan, 'pro');
    assert.equal(redeemedData.user.maxHosts, 5);
    assert.ok(redeemedData.user.remainingDays >= 32);

    // Double-redeem must fail with 409
    const redeem2 = await fetch(`${base}/api/account/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ code: codes[0].code })
    });
    assert.equal(redeem2.status, 409);

    // Now Alice's 2nd PC (Host A2) succeeds because Pro allows 5 hosts!
    hostA2.reconnectAll();
    await waitFor(() => hostA2.status().nodes[0]?.status === 'connected');

    // 8. Signed payment webhook adds +90 days idempotently; bad signature is rejected
    const webhookBody = JSON.stringify({
      orderId: 'ORD-2026-0001',
      provider: 'alipay',
      email: 'alice@example.com',
      plan: 'pro',
      durationDays: 90,
      amountCents: 9900
    });
    const badWh = await fetch(`${base}/api/billing/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Billing-Signature': 'sha256=deadbeef' },
      body: webhookBody
    });
    assert.equal(badWh.status, 403);

    const goodSig = 'sha256=' + createHmac('sha256', webhookSecret).update(webhookBody).digest('hex');
    const wh1 = await fetch(`${base}/api/billing/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Billing-Signature': goodSig },
      body: webhookBody
    });
    assert.equal(wh1.status, 200);
    const wh1Data = await wh1.json();
    assert.equal(wh1Data.duplicate, false);
    assert.ok(wh1Data.user.remainingDays >= 120);

    // Replay same orderId -> idempotent duplicate=true, expiresAt unchanged
    const wh2 = await fetch(`${base}/api/billing/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Billing-Signature': goodSig },
      body: webhookBody
    });
    const wh2Data = await wh2.json();
    assert.equal(wh2Data.duplicate, true);
    assert.equal(wh2Data.user.expiresAt, wh1Data.user.expiresAt);

    // 9. Key rotation immediately disconnects live hosts/clients using old key
    const rotRes = await fetch(`${base}/api/account/rotate-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: '{}'
    });
    assert.equal(rotRes.status, 200);
    const rotData = await rotRes.json();
    assert.notEqual(rotData.relayKey, regA.relayKey);
    const rotatedKey = await fetch(keyUrl, { headers: { Cookie: loginCookieA } });
    assert.equal((await rotatedKey.json()).relayKey, rotData.relayKey);
    await waitFor(() => clientA.status().state === 'auth_error', 5000);

    // Reconnect Host A1 with new rotated key -> succeeds
    hostA2.close();
    cfgA1 = normalizeRelayConfig({ enabled: true, relays: [base], accessToken: rotData.relayKey, enableP2p: false });
    hostA1.reconnectAll();
    await waitFor(() => hostA1.status().nodes[0]?.status === 'connected');

    // 10. Subscription expiry sweep kicks active host immediately and rejects reconnect
    await authStore.adminUpdateUser(regA.user.id, { expiresAt: Date.now() - 1000 });
    await relay.sweepExpiredSubscriptions();
    await waitFor(() => hostA1.status().nodes[0]?.lastErrorCode === 'SUBSCRIPTION_EXPIRED');
    await authStore.adminUpdateUser(regA.user.id, { status: 'suspended' });
    assert.equal((await fetch(keyUrl, { headers: { Cookie: loginCookieA } })).status, 403);
  } finally {
    clientA?.close();
    clientB?.close();
    hostA1?.close();
    hostA2?.close();
    await relay.close();
    await authStore.close();
    await mockLocal.close();
    rmSync(tempDirA, { recursive: true, force: true });
    rmSync(tempDirA2, { recursive: true, force: true });
  }
});

test('public beta codes activate on both nodes and closing the batch preserves paid subscriptions', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'morai-beta-'));
  const adminToken = 'beta-admin-token';
  const sessionSecret = 'beta-test-session-secret';
  const options = { sqlitePath: join(tempDir, 'relay.sqlite'), keyEncryptionSecret: sessionSecret, trialDays: 0, trialAllowTurn: false };
  const stores = [];
  const relays = [];
  try {
    const bases = [];
    for (const nodeId of ['beta-test-primary', 'beta-test-secondary']) {
      const authStore = await createRelayAuthStore(options);
      stores.push(authStore);
      const relay = createRelayServer({ nodeId, authStore, adminToken, sessionSecret, serveStatic: false });
      relays.push(relay);
      const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
      bases.push(`http://127.0.0.1:${port}`);
    }
    const [primary, secondary] = bases;
    const admin = { 'X-Admin-Token': adminToken };
    function post(base, path, data, headers = {}) {
      return fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(data)
      });
    }
    const batchId = 'beta-test';
    const generation = { batchId, count: 100 };
    const [generated, retried] = await Promise.all([
      post(primary, '/api/admin/beta-codes/generate', generation, admin),
      post(secondary, '/api/admin/beta-codes/generate', generation, admin)
    ]);
    assert.equal(generated.status, 201);
    assert.equal(retried.status, 201);
    const { codes } = await generated.json();
    assert.deepEqual((await retried.json()).codes, codes);
    assert.equal(new Set(codes.map(({ code }) => code)).size, 100);
    assert.ok(codes.every(({ status }) => status === 'unused'));
    assert.equal((await post(primary, '/api/admin/beta-codes/close', { batchId })).status, 401);

    const accounts = [];
    for (const name of ['beta-only', 'beta-paid']) {
      const registration = await post(primary, '/api/account/register', {
        email: `${name}@example.com`, password: 'password1234'
      });
      assert.equal(registration.status, 201);
      const { user, relayKey } = await registration.json();
      const Cookie = registration.headers.get('set-cookie').split(';')[0];
      accounts.push({ id: user.id, Cookie });
      assert.equal(user.subscriptionActive, false);
      const key = await fetch(secondary + '/api/account/relay-key', { headers: { Cookie } });
      assert.equal((await key.json()).relayKey, relayKey);
    }
    const paid = await stores[0].adminUpdateUser(accounts[1].id, { plan: 'pro', addDays: 30 });
    for (const [index, { Cookie }] of accounts.entries()) {
      const response = await post(secondary, '/api/account/redeem', { code: codes[index].code }, { Cookie });
      assert.equal(response.status, 200);
      const { user, redeemed } = await response.json();
      assert.equal(redeemed.plan, 'beta');
      assert.equal(user.subscriptionActive, true);
      assert.equal(user.allowTurn, true);
      assert.equal(user.maxHosts, null);
      assert.equal(user.maxClientsPerHost, null);
    }
    const { Cookie } = accounts[0];
    assert.equal((await post(primary, '/api/account/redeem', { code: codes[0].code }, { Cookie })).status, 409);
    assert.equal((await post(primary, '/api/account/redeem', { code: codes[2].code }, { Cookie })).status, 409);
    assert.equal((await post(primary, '/api/admin/beta-codes/close', { batchId }, admin)).status, 200);
    assert.equal((await post(secondary, '/api/account/redeem', { code: codes[2].code }, { Cookie })).status, 409);
    const overview = await fetch(`${secondary}/api/admin/beta-codes?batchId=${batchId}`, { headers: admin });
    assert.ok((await overview.json()).codes.every(({ status }) => status === 'closed'));
    for (const [index, account] of accounts.entries()) {
      const me = await fetch(secondary + '/api/account/me', { headers: { Cookie: account.Cookie } });
      const { user } = await me.json();
      assert.equal(user.betaActive, false);
      assert.equal(user.subscriptionActive, index === 1);
      if (index === 1) {
        assert.equal(user.plan, 'pro');
        assert.equal(user.expiresAt, paid.expiresAt);
      }
    }
  } finally {
    await Promise.all(relays.map(relay => relay.close()));
    await Promise.all(stores.map(store => store.close()));
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('migrates hash-only relay keys and retains encrypted replacements after restart', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'morai-relay-key-'));
  const sqlitePath = join(tempDir, 'relay.sqlite');
  const options = { sqlitePath, keyEncryptionSecret: randomBytes(32).toString('hex') };
  let store;
  try {
    store = await createRelayAuthStore(options);
    const { user } = await store.registerUser({ email: 'existing@example.com', password: 'password1234' });
    await store.close();
    store = null;

    const oldDb = new DatabaseSync(sqlitePath);
    try {
      oldDb.exec('ALTER TABLE morai_users DROP COLUMN key_ciphertext');
    } finally {
      oldDb.close();
    }

    store = await createRelayAuthStore(options);
    assert.equal(await store.readUserRelayKey(user.id), null);
    assert.equal((await store.findByKeyId(user.keyId)).keyHash, user.keyHash);
    const { relayKey } = await store.rotateUserKey(user.id);
    assert.equal(await store.findByKeyId(user.keyId), null);
    await store.close();
    store = null;

    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const { key_ciphertext: ciphertext } = db.prepare('SELECT key_ciphertext FROM morai_users WHERE id = ?').get(user.id);
      assert.ok(ciphertext);
      assert.equal(ciphertext.includes(relayKey), false);
    } finally {
      db.close();
    }

    store = await createRelayAuthStore(options);
    assert.equal(await store.readUserRelayKey(user.id), relayKey);
  } finally {
    await store?.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});
