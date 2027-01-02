import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRelayAuthStore, signSessionToken } from '../relay-server/auth-store.mjs';
import { createRelayServer } from '../relay-server/server.mjs';

const random = () => randomBytes(24).toString('hex');
async function fixture(t, limit = 30) {
  const dir = mkdtempSync(join(tmpdir(), 'morai-auth-test-'));
  const secret = random();
  const stores = [], relays = [];
  t.after(async () => {
    for (const r of relays) await r.close();
    for (const db of stores) await db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  async function node() {
    const store = await createRelayAuthStore({ sqlitePath: join(dir, 'test.sqlite'), keyEncryptionSecret: secret });
    stores.push(store);
    const relay = createRelayServer({ authStore: store, adminToken: '', sessionSecret: secret,
      serveStatic: false, adminRateLimitPerMinute: limit });
    relays.push(relay);
    const { port } = await relay.listen({ host: '127.0.0.1', port: 0 });
    const url = 'http://127.0.0.1:' + port;
    const call = (path, body, cookie = '', headers = {}) => fetch(url + '/api/admin/' + path, {
      method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie, ...headers },
      body: body ? JSON.stringify(body) : undefined
    });
    return { store, call, overview: cookie => call('overview', null, cookie) };
  }
  return { a: await node(), b: await node(), secret };
}
function cookie(response) {
  assert.equal(response.status, 200);
  const value = response.headers.get('set-cookie');
  assert.match(value, /HttpOnly; SameSite=Strict; Path=\/; Max-Age=86400/);
  return value.split(';')[0];
}

test('管理员独立登录，设置只可用一次，双站改密与退出会撤销旧会话', async t => {
  const { a, b, secret } = await fixture(t);
  const credentials = { username: 'morai-admin', password: random() };
  const oldCookie = 'morai_admin_session=' + signSessionToken({ role: 'admin' }, secret);
  assert.equal((await a.overview(oldCookie)).status, 401);
  assert.equal((await a.call('login', { token: random() })).status, 401);
  assert.equal((await b.call('setup', credentials)).status, 403);
  const { ticket } = await a.store.admin.issueSetup();
  assert.equal((await b.call('setup', { ...credentials, ticket, password: 'short' })).status, 400);
  const first = cookie(await b.call('setup', { ...credentials, ticket }));
  assert.equal((await a.call('setup', { ...credentials, ticket })).status, 403);
  assert.equal((await b.overview(first)).status, 200);
  assert.equal((await b.call('signup-metrics')).status, 401);
  const report = await (await b.call('signup-metrics?days=7', null, first)).json();
  assert.equal(report.days, 7);
  assert.equal(report.signups, 0);
  await assert.rejects(a.store.admin.issueSetup(), { status: 409 });
  const apiKey = random();
  assert.equal((await a.call('overview', null, '', { 'x-admin-token': apiKey })).status, 401);
  assert.equal((await a.call('credentials', credentials)).status, 401);
  assert.equal((await a.call('login', credentials, '', { origin: 'https://example.invalid' })).status, 403);
  assert.equal((await a.call('login', { ...credentials, username: 'unknown' })).status, 401);
  const second = cookie(await a.call('login', credentials));
  assert.notEqual(first, second);
  const next = { username: '管理者', password: random() };
  assert.equal((await a.call('credentials', { ...next, currentPassword: 'wrong' }, second)).status, 403);
  const third = cookie(await a.call('credentials', { ...next, currentPassword: credentials.password }, second));
  assert.equal((await b.overview(first)).status, 401);
  assert.equal((await a.overview(second)).status, 401);
  assert.equal((await b.call('login', credentials)).status, 401);
  const fourth = cookie(await b.call('login', next));
  assert.equal((await b.call('logout', {}, fourth)).status, 200);
  assert.equal((await a.overview(fourth)).status, 401);
  const recovery = await b.store.admin.issueSetup(true);
  assert.equal((await a.overview(third)).status, 200);
  const reset = await a.call('setup', { ...credentials, ticket: recovery.ticket }, '', { 'x-forwarded-proto': 'https' });
  assert.match(reset.headers.get('set-cookie'), /Secure/);
  assert.equal((await a.overview(third)).status, 401);
  assert.equal((await b.overview(cookie(reset))).status, 200);
});

test('首次设置超时、替换、跨站同时提交及登录尝试限流', async t => {
  const { a, b } = await fixture(t, 4);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const input = { username: 'admin', password: random(), ...await a.store.admin.issueSetup() };
  t.mock.timers.tick(86400001);
  assert.equal((await b.call('setup', input)).status, 403);
  const old = await b.store.admin.issueSetup();
  const newest = await a.store.admin.issueSetup();
  assert.equal((await a.call('setup', { ...input, ...old })).status, 403);
  const attempts = await Promise.all([a,b].map(node => node.call('setup', { ...input, ...newest })));
  assert.deepEqual(attempts.map(r => r.status).sort(), [200,403]);
  const auth = cookie(attempts.find(r => r.ok));
  for (let i = 0; i < 2; i++) assert.equal((await a.call('login', {})).status, 401);
  assert.equal((await a.call('login', {})).status, 429);
  t.mock.timers.tick(86400001);
  assert.equal((await a.overview(auth)).status, 401);
});
