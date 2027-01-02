import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { generateIdentityKeyPair, importIdentityKeyPair } from './tunnel-crypto.mjs';

function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, filePath);
}

function readJsonSafe(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export async function loadOrCreateHostIdentity(dataDir, fallbackHostId = '') {
  const identityPath = join(dataDir, 'relay-identity.json');
  const existing = readJsonSafe(identityPath);
  if (existing?.version === 1 && existing.hostId && existing.publicKeyB64 && existing.privateKeyJwk) {
    try {
      const keyPair = await importIdentityKeyPair({
        privateKeyJwk: existing.privateKeyJwk,
        publicKeyB64: existing.publicKeyB64
      });
      return {
        hostId: existing.hostId,
        keyPair,
        fingerprint: keyPair.fingerprint,
        publicKeyB64: keyPair.publicKeyB64,
        createdAt: existing.createdAt || new Date().toISOString(),
        identityPath
      };
    } catch { /* fall through to regenerate */ }
  }
  const keyPair = await generateIdentityKeyPair();
  const hostId = (typeof fallbackHostId === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(fallbackHostId))
    ? fallbackHostId
    : randomUUID();
  const record = {
    version: 1,
    hostId,
    publicKeyB64: keyPair.publicKeyB64,
    privateKeyJwk: keyPair.privateKeyJwk,
    fingerprint: keyPair.fingerprint,
    createdAt: new Date().toISOString()
  };
  atomicWriteJson(identityPath, record);
  return {
    hostId,
    keyPair,
    fingerprint: keyPair.fingerprint,
    publicKeyB64: keyPair.publicKeyB64,
    createdAt: record.createdAt,
    identityPath
  };
}

export async function rotateHostIdentity(dataDir, hostId) {
  const identityPath = join(dataDir, 'relay-identity.json');
  const keyPair = await generateIdentityKeyPair();
  const nextHostId = (typeof hostId === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(hostId))
    ? hostId
    : randomUUID();
  const record = {
    version: 1,
    hostId: nextHostId,
    publicKeyB64: keyPair.publicKeyB64,
    privateKeyJwk: keyPair.privateKeyJwk,
    fingerprint: keyPair.fingerprint,
    createdAt: new Date().toISOString()
  };
  atomicWriteJson(identityPath, record);
  return {
    hostId: nextHostId,
    keyPair,
    fingerprint: keyPair.fingerprint,
    publicKeyB64: keyPair.publicKeyB64,
    createdAt: record.createdAt,
    identityPath
  };
}

export function createRelayDeviceStore(dataDir) {
  const devicesPath = join(dataDir, 'relay-devices.json');

  function loadAll() {
    const raw = readJsonSafe(devicesPath);
    if (!Array.isArray(raw?.devices)) return [];
    return raw.devices.filter(d => d && typeof d.id === 'string' && typeof d.publicKeyB64 === 'string');
  }

  function saveAll(devices) {
    atomicWriteJson(devicesPath, { version: 1, devices });
  }

  function sanitizeName(raw) {
    const cleaned = String(raw || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 64);
    return cleaned || '移动设备';
  }

  function list(onlineMap = null) {
    return loadAll()
      .sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')))
      .map(d => {
        const live = onlineMap?.get(d.id);
        return {
          id: d.id,
          name: d.name,
          platform: d.platform || '',
          fingerprint: d.fingerprint,
          createdAt: d.createdAt,
          lastSeenAt: d.lastSeenAt,
          lastTransport: live?.transport || d.lastTransport || '',
          revoked: Boolean(d.revoked),
          revokedAt: d.revokedAt || null,
          online: Boolean(live),
          activeRelay: live?.relayOrigin || ''
        };
      });
  }

  function findById(id) {
    return loadAll().find(d => d.id === id) || null;
  }

  function authorize({ clientStaticPubB64, clientFingerprint, clientMeta, verifyPairingCode, ownerVerified = false }) {
    const devices = loadAll();
    const now = new Date().toISOString();
    const idx = devices.findIndex(d => d.publicKeyB64 === clientStaticPubB64);
    const providedCode = typeof clientMeta?.pairingCode === 'string' ? clientMeta.pairingCode.trim() : '';
    const hasValidCode = Boolean(providedCode && typeof verifyPairingCode === 'function' && verifyPairingCode(providedCode));

    if (idx >= 0) {
      const existing = devices[idx];
      if (existing.revoked) {
        if (!hasValidCode) {
          return {
            ok: false,
            code: 'DEVICE_REVOKED',
            message: '该设备已被电脑端吊销，请在电脑端删除吊销记录后重新连接。'
          };
        }
        existing.revoked = false;
        existing.revokedAt = null;
      }
      existing.lastSeenAt = now;
      if (clientMeta?.deviceName && (!existing.customName)) {
        existing.name = sanitizeName(clientMeta.deviceName);
      }
      if (clientMeta?.platform) existing.platform = String(clientMeta.platform).slice(0, 48);
      saveAll(devices);
      return { ok: true, device: { ...existing }, isNew: false };
    }

    if (!hasValidCode && !ownerVerified) {
      return {
        ok: false,
        code: 'AUTH_REQUIRED',
        message: '首次公网接入需要配对码，请扫描电脑端公网二维码或输入长效配对码。'
      };
    }

    const device = {
      id: randomUUID(),
      name: sanitizeName(clientMeta?.deviceName),
      customName: false,
      platform: String(clientMeta?.platform || '').slice(0, 48),
      publicKeyB64: clientStaticPubB64,
      fingerprint: clientFingerprint,
      createdAt: now,
      lastSeenAt: now,
      lastTransport: 'relay',
      revoked: false,
      revokedAt: null
    };
    devices.push(device);
    saveAll(devices);
    return { ok: true, device: { ...device }, isNew: true };
  }

  function markTransport(deviceId, transport) {
    const devices = loadAll();
    const target = devices.find(d => d.id === deviceId);
    if (!target) return;
    target.lastSeenAt = new Date().toISOString();
    if (transport) target.lastTransport = transport;
    saveAll(devices);
  }

  function revoke(id) {
    const devices = loadAll();
    const target = devices.find(d => d.id === id);
    if (!target) throw Object.assign(new Error('找不到该公网设备。'), { status: 404 });
    target.revoked = true;
    target.revokedAt = new Date().toISOString();
    saveAll(devices);
    return { ...target };
  }

  function remove(id) {
    const devices = loadAll();
    const next = devices.filter(d => d.id !== id);
    if (next.length === devices.length) throw Object.assign(new Error('找不到该公网设备。'), { status: 404 });
    saveAll(next);
    return { ok: true, id };
  }

  function rename(id, name) {
    const devices = loadAll();
    const target = devices.find(d => d.id === id);
    if (!target) throw Object.assign(new Error('找不到该公网设备。'), { status: 404 });
    target.name = sanitizeName(name);
    target.customName = true;
    saveAll(devices);
    return { ...target };
  }

  function clearAll() {
    saveAll([]);
  }

  return {
    devicesPath,
    backupRecords: loadAll,
    list,
    findById,
    authorize,
    markTransport,
    revoke,
    remove,
    rename,
    clearAll
  };
}
