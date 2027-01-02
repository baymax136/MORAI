import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { createRelayClient } from '../lib/relay-client.mjs';
import { loadRelayConfig } from '../lib/relay-config.mjs';
import { importIdentityKeyPair, parseUserRelayKeyId } from '../lib/tunnel-crypto.mjs';
import { bundleLimit } from './update-bundle.mjs';
import { bundleFile, readRecord, writeRecord } from './update-storage.mjs';

export const syncRoute = '/api/configuration/desktop-updates/sync';
export const chunkSize = 384 * 1024;
export const forceWindow = 120000;
export const digestOf = bytes => createHash('sha256').update(bytes).digest('hex');
const clean = (value, max = 100) => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, max) : '';
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const uid = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const prefix = 'MORAI-UPDATE-1.';

export function groupCode({ hostId, publicKeyB64 }, trusted, token = randomBytes(32).toString('hex')) {
  return prefix + Buffer.from(JSON.stringify([hostId, publicKeyB64, trusted, token])).toString('base64url');
}

export function parseGroup(input) {
  const code = String(input ?? '').trim();
  try {
    if (code.startsWith(prefix) && code.length < 800) {
      const [hostId, hostPublicKey, trusted, token] = JSON.parse(Buffer.from(code.slice(prefix.length), 'base64url'));
      if (/^[a-zA-Z0-9_-]{8,64}$/.test(hostId) && /^[A-Za-z0-9_-]{87}$/.test(hostPublicKey) &&
          digest(trusted) && digest(token)) return { hostId, hostPublicKey, trusted, token };
    }
  } catch {}
  throw Error('更新组邀请无效，请在发起电脑重新复制。');
}

export function makeOffer({ title, bytes, now = Date.now() } = {}) {
  return { batch: randomUUID(), time: now, kind: bytes ? 'local' : 'official',
    title: clean(title) || '官网正式版', ...(bytes ? { id: digestOf(bytes), size: bytes.length } : {}) };
}

export function validOffer(offer) {
  return uid(offer?.batch) && Number.isSafeInteger(offer.time) && offer.time > 0 &&
    clean(offer.title) && (offer.kind === 'official' || (offer.kind === 'local' && digest(offer.id) &&
      Number.isSafeInteger(offer.size) && offer.size > 0 && offer.size <= bundleLimit));
}

// Individual offers are never embedded in the group offer. Even older
// clients receive only the offer selected for their authenticated identity.
export function readTargets(dir) {
  return readRecord(join(dir, 'targets.json'), {});
}

export function resolveUpdateDevice(members, selector) {
  if (typeof selector !== 'string' || !selector) throw Error('请选择要更新的设备。');
  const byId = uid(selector) || /^android-[a-f0-9]{64}$/.test(selector);
  const matches = members.filter(row => (byId ? row.deviceId : row.name) === selector);
  if (!matches.length) throw Error('未找到指定的更新组成员，请用 status 核对设备名或设备 ID。');
  if (matches.length !== 1) throw Error('更新组中有同名设备，请用 status 中的 deviceId 指定一台。');
  return matches[0];
}

export function publicReport(status) {
  return {
    name: clean(status?.name, 60) || 'MORAI',
    platform: clean(status?.platform, 48), version: clean(status?.version, 30),
    current: clean(status?.current), phase: clean(status?.phase, 20), detail: clean(status?.detail, 200),
    batch: uid(status?.batch) ? status.batch : '',
    supportsForce: status?.supportsForce === true,
    progress: Number.isFinite(status?.progress) ? Math.max(0, Math.min(100, Math.round(status.progress))) : 0
  };
}

// Never put a force flag on the durable offer. Only the selected waiting
// devices can pick it up, and an offline device will resume normally later.
export function readForce(dir, batch, now) {
  const request = readRecord(join(dir, 'force.json'));
  if (!batch || request?.batch !== batch || !Array.isArray(request.devices) ||
      !Number.isSafeInteger(request.until) || request.until <= now || request.until - now > forceWindow) return null;
  return request;
}

export function forceRemaining(dir, batch, deviceId, now) {
  const request = readForce(dir, batch, now);
  return request?.devices.includes(deviceId) ? request.until - now : 0;
}

// This endpoint can only read the current offer, fetch bounded blocks of
// that exact object or update the authenticated peer's own status. It cannot
// install code, set trust, offer arbitrary URLs or read caller-selected files.
export function serveUpdatePeer(dir, deviceId, body, now = Date.now(), forwardMobile) {
  const policy = readRecord(join(dir, 'group.json'));
  if (!uid(deviceId) || policy?.role !== 'publisher' || !digest(body?.token) || !digest(policy.token) ||
      !timingSafeEqual(Buffer.from(policy.token), Buffer.from(body.token))) {
    throw Error('更新组未启用或邀请已失效。');
  }
  if (body.mobile !== undefined) {
    // A phone connected to a member may use that member's existing group
    // connection. Never accept an arbitrary host, path or authentication header.
    const known = readRecord(join(dir, 'members.json'), []).some(item => item.deviceId === deviceId);
    if (!known || !forwardMobile) throw Error('请等待组内电脑首次连接后再试。');
    return forwardMobile(body.mobile);
  }
  const offer = readTargets(dir)[deviceId] ?? readRecord(join(dir, 'offer.json'));
  if (body.batch) {
    if (!validOffer(offer) || offer.kind !== 'local' || body.batch !== offer.batch ||
        !Number.isSafeInteger(body.offset) || body.offset < 0 || body.offset >= offer.size ||
        body.offset % chunkSize !== 0) throw Error('更新批次已改变，请重新同步。');
    const bytes = Buffer.alloc(Math.min(chunkSize, offer.size - body.offset));
    const fd = openSync(bundleFile(dir, offer.id), 'r');
    try {
      if (readSync(fd, bytes, 0, bytes.length, body.offset) !== bytes.length) throw Error('更新包不完整。');
      return { chunk: bytes.toString('base64') };
    } finally { closeSync(fd); }
  }
  const path = join(dir, 'members.json');
  const all = readRecord(path, []);
  const members = all.filter(item => item.android === true)
    .concat(all.filter(item => !item.android && item.deviceId !== deviceId).slice(-39));
  const row = publicReport(body.report);
  // A desktop can be addressed through the same account's relay. This is
  // only a routing hint. Its public key must come from the authenticated
  // device record, never from this report, and service grants are separate.
  if (typeof body.hostId === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(body.hostId)) row.hostId = body.hostId;
  members.push({ ...row, deviceId, seen: now });
  writeRecord(path, members);
  const forceFor = row.supportsForce && row.phase === 'waiting' && row.batch === offer?.batch
    ? forceRemaining(dir, row.batch, deviceId, now) : 0;
  return { offer: validOffer(offer) ? offer : null, ...(forceFor ? { forceFor } : {}) };
}

export function relayProfile(dataDir) {
  const cfg = loadRelayConfig(join(dataDir, 'relay-config.json'));
  const identity = readRecord(join(dataDir, 'relay-identity.json'));
  if (!cfg.enabled || !parseUserRelayKeyId(cfg.accessToken) || !identity?.hostId) {
    throw Error('请先在「公网中继」启用同一账号的个人密钥，并启动 MORAI 服务。');
  }
  if (!cfg.policy.allowConfiguration) throw Error('请在公网安全策略中允许访问配置中心。');
  return { cfg, identity };
}

export function createPeerTransport(dataDir, open = createRelayClient) {
  let client, signature;
  function close() {
    client?.close();
    client = undefined;
    signature = undefined;
  }
  async function send(group, body) {
    const { cfg, identity } = relayProfile(dataDir);
    if (group.hostId === identity.hostId) throw Error('这台电脑已经是发起端，请在其他电脑加入。');
    const key = [identity.publicKeyB64, cfg.accessToken, cfg.relays.join('|'), group.hostId, group.hostPublicKey].join('/');
    if (!client || signature !== key) {
      close();
      const clientKeyPair = await importIdentityKeyPair(identity);
      client = open({
        hostId: group.hostId, hostPublicKey: group.hostPublicKey, relays: cfg.relays,
        accessToken: cfg.accessToken, clientKeyPair, deviceName: '同步更新 · ' + hostname(),
        platform: process.platform, enableP2p: false, connectTimeoutMs: 6000
      });
      signature = key;
    }
    try {
      const response = await client.fetch(syncRoute, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: group.token, ...body, ...(body.report ? { hostId: identity.hostId } : {}) }),
        signal: AbortSignal.timeout(20000)
      });
      const reply = await response.json();
      if (!response.ok) throw Error(reply.error || '更新组连接失败。');
      return reply;
    } catch (error) { close(); throw error; }
  }
  return { send, close };
}
