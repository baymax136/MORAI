import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { normalizeAccountRecord, SUPPORTED_ACCOUNT_CLIENTS } from './accounts.mjs';
import { resolveAntigravityMcpPath } from './mcp-manager.mjs';

export const backupFormat = 'morai-encrypted-configuration';
export const backupGroups = ['settings', 'accounts', 'keys', 'pairing'];
export const maxBackupBytes = 4 * 1024 * 1024;
const maxPlainBytes = 2_900_000;
const maxFileBytes = 512_000;
const maxAccounts = 128;
const deriveKey = promisify(scrypt);
const aad = Buffer.from(backupFormat + ':2');
const idPattern = /^[a-z][a-z\d_-]{1,31}$/;
const credentialName = /^[a-z\d][a-z\d_-]{0,79}\.json$/i;
export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Only offer packages in this computer's built-in catalog. Never download a URL from a backup.
export function missingBackupModels({ speech, tts }, asr, voices, engine) {
  const missing = [];
  function model(kind, catalog, id) {
    const spec = catalog.models.find(item => item.id === id);
    if (spec && !spec.installed) missing.push({ kind, id, name: spec.name, size: spec.sizeLabel });
  }
  if (speech?.mode === 'local-stream' && !['voice3', 'unavailable'].includes(engine)) {
    model('speech', asr, speech.localModel);
    if (speech.localModel !== 'morai-lite' && speech.autoPunctuation !== false && asr.punctuation && !asr.punctuation.installed) {
      const { id, name, sizeLabel } = asr.punctuation;
      missing.push({ kind: 'punct', id, name, size: sizeLabel });
    }
    for (const [id, name] of [['sensevoice', 'SenseVoice'], ['qwen3', 'Qwen3 ASR'], ['silero', 'Silero VAD']]) {
      if ((id === 'silero' ? speech.neuralVad : speech.refineMode === id) && !asr.installedExtras.includes(id)) {
        missing.push({ kind: 'refine', id, name });
      }
    }
  }
  if (tts?.mode === 'local') model('tts', voices, tts.localModel);
  return missing;
}

function passwordBytes(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128 || !password.trim()) {
    throw new Error('请输入 12 至 128 个字符的备份密码。');
  }
  return Buffer.from(password);
}

function unpack(value, length, limit = length) {
  if (typeof value !== 'string' || !/^[\w-]+$/.test(value)) throw new Error('备份文件的加密格式无效。');
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length < length || bytes.length > limit || bytes.toString('base64url') !== value) {
    throw new Error('备份文件的加密格式无效。');
  }
  return bytes;
}

async function withKey(password, salt, operation) {
  const secret = passwordBytes(password);
  let key;
  try {
    key = await deriveKey(secret, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return operation(key);
  } finally {
    secret.fill(0);
    key?.fill(0);
  }
}

export async function encryptBackup(groups, password) {
  const contents = Buffer.from(JSON.stringify(groups));
  if (contents.length > maxPlainBytes) throw new Error('配置备份超过大小限制。');
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  return withKey(password, salt, key => {
    try {
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad);
      const data = Buffer.concat([cipher.update(contents), cipher.final()]);
      return { format: backupFormat, version: 2, salt: salt.toString('base64url'), iv: iv.toString('base64url'),
        tag: cipher.getAuthTag().toString('base64url'), data: data.toString('base64url') };
    } finally { contents.fill(0); }
  });
}

export async function decryptBackup(envelope, password) {
  if (envelope?.format !== backupFormat || envelope?.version !== 2) throw new Error('请选择受支持的 MORAI 加密备份。');
  const iv = unpack(envelope.iv, 12);
  const tag = unpack(envelope.tag, 16);
  const salt = unpack(envelope.salt, 16);
  const data = unpack(envelope.data, 1, maxPlainBytes);
  return withKey(password, salt, key => {
    let prefix;
    let contents;
    try {
      const cipher = createDecipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad);
      cipher.setAuthTag(tag);
      prefix = cipher.update(data);
      contents = Buffer.concat([prefix, cipher.final()]);
      const groups = JSON.parse(contents.toString('utf8'));
      if (!isRecord(groups) || !backupGroups.some(group => isRecord(groups[group]))) throw new Error();
      return groups;
    } catch {
      throw new Error('备份密码不正确，或文件已损坏。');
    } finally {
      prefix?.fill(0);
      contents?.fill(0);
    }
  });
}

export function selectedBackupGroups(selection, available = backupGroups) {
  if (!Array.isArray(selection) || !selection.length || selection.some(key => !available.includes(key))) {
    throw new Error('请至少选择一组备份中可用的配置。');
  }
  return [...new Set(selection)];
}

// Only known logical configuration slots are accepted from a backup, never paths.
function filePath(client, home, slot, auth) {
  if (!home) return '';
  if (auth) {
    if (client === 'codex' && slot === 'auth') return join(home, 'auth.json');
    if (client === 'kimi' && credentialName.test(slot)) return join(home, 'credentials', slot);
    return '';
  }
  if (client === 'codex' && slot === 'config') return join(home, 'config.toml');
  if (client === 'kimi' && slot === 'config') return join(home, 'config.toml');
  if (client === 'kimi' && slot === 'mcp') return join(home, 'mcp.json');
  if (client === 'antigravity' && slot === 'mcp') return resolveAntigravityMcpPath(home);
  return '';
}

export function readTransferFile(path, budget) {
  if (!path) return undefined;
  let stat;
  try { stat = lstatSync(path); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  if (!stat.isFile()) return undefined;
  if (stat.size > maxFileBytes || stat.size > budget.remaining) throw new Error('部分配置文件超过备份大小限制。');
  const text = readFileSync(path, 'utf8');
  budget.remaining -= Buffer.byteLength(text);
  return text;
}

function readClientFiles(client, home, auth, budget) {
  if (!home) return {};
  let slots = ['config', 'mcp'];
  if (auth) {
    slots = client === 'codex' ? ['auth'] : [];
    if (client === 'kimi') {
      try {
        slots = readdirSync(join(home, 'credentials'), { withFileTypes: true })
          .filter(entry => entry.isFile() && credentialName.test(entry.name)).map(entry => entry.name);
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  const files = {};
  for (const slot of slots) {
    const path = filePath(client, home, slot, auth);
    const text = readTransferFile(path, budget);
    if (text !== undefined) files[slot] = budget.localText?.(path, text) ?? text;
  }
  return files;
}

function accountMetadata({ id, client, label, createdAt, workspaceMode, region }) {
  return { id, client, label, createdAt, workspaceMode, ...(region ? { region } : {}) };
}

export function snapshotClientBackup(accounts, homes, auth, budget = { remaining: maxPlainBytes }) {
  if (accounts.length > maxAccounts) throw new Error('账号数量超过备份限制。');
  return {
    ...(auth ? { records: accounts.map(accountMetadata) } : {}),
    primary: Object.fromEntries(SUPPORTED_ACCOUNT_CLIENTS.map(client =>
      [client, readClientFiles(client, homes[client], auth, budget)])),
    secondary: Object.fromEntries(accounts.map(account =>
      [account.id, readClientFiles(account.client, account.homeDir, auth, budget)]))
  };
}

function validateAccount(raw, existing, accountsRoot) {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !idPattern.test(raw.id) || !SUPPORTED_ACCOUNT_CLIENTS.includes(raw.client)) {
    throw new Error('备份中的账号无效。');
  }
  if (existing && existing.client !== raw.client) throw new Error('备份中的账号 ID 与目标电脑的其他客户端冲突。');
  const base = join(accountsRoot, raw.client, raw.id);
  const homeDir = existing?.homeDir ?? (raw.client === 'antigravity' ? join(base, 'home') : base);
  const account = normalizeAccountRecord({ ...existing, ...accountMetadata(raw),
    homeDir, userDataDir: existing?.userDataDir, cdpPort: existing?.cdpPort });
  if (!account) throw new Error('备份中的账号无效。');
  return account;
}

function validateFile(path, text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxFileBytes) throw new Error('备份中的客户端配置文件无效。');
  if (path.endsWith('.json')) {
    try {
      if (!isRecord(JSON.parse(text))) throw new Error();
    } catch { throw new Error('备份中的客户端 JSON 配置格式无效。'); }
  }
}

export function planClientBackup(auth, keys, current, accountsRoot, homes) {
  const accounts = new Map(current.map(account => [account.id, account]));
  const installed = new Set();
  if (auth) {
    if (!Array.isArray(auth.records) || auth.records.length > maxAccounts) throw new Error('备份中的账号清单无效。');
    for (const item of auth.records) {
      const account = validateAccount(item, accounts.get(item?.id), accountsRoot);
      if (installed.has(account.id)) throw new Error('备份中存在重复的账号。');
      accounts.set(account.id, account);
      installed.add(account.id);
    }
  }
  const files = new Map();
  const skipped = [];
  function add(block, client, home, authFiles) {
    if (block === undefined) return;
    if (!isRecord(block)) throw new Error('备份中的客户端配置无效。');
    for (const [slot, text] of Object.entries(block)) {
      const path = filePath(client, home, slot, authFiles);
      if (!path || files.has(path)) throw new Error('备份中的客户端配置项无效或重复。');
      validateFile(path, text);
      files.set(path, text);
    }
  }
  for (const [block, authFiles] of [[auth, true], [keys, false]]) {
    if (!block) continue;
    if (!isRecord(block.primary) || !isRecord(block.secondary)) throw new Error('备份中的客户端配置无效。');
    for (const [client, values] of Object.entries(block.primary)) add(values, client, homes[client], authFiles);
    for (const [id, values] of Object.entries(block.secondary)) {
      const account = accounts.get(id);
      if (account) add(values, account.client, account.homeDir, authFiles);
      else if (isRecord(values) && Object.keys(values).length) skipped.push('目标电脑没有对应的辅助账号，已跳过其客户端配置。');
    }
  }
  if (auth) skipped.push('使用系统钥匙串或绑定设备的桌面登录需要在目标电脑重新认证。');
  return { accounts: [...accounts.values()], installed, files, skipped };
}

export function writePrivateTransferFile(path, contents) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, contents, { mode: 0o600, flag: 'wx' });
}
