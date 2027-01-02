import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createPairingCode } from './web-access.mjs';
import { dataDirectory } from './platform.mjs';

export const moraiData = dataDirectory();
export const longPairingPath = join(moraiData, 'pairing.json');
const codePattern = /^[2-9A-HJKMNP-Z]{4}(?:-[2-9A-HJKMNP-Z]{4}){4}$/;
const revisionPattern = /^[a-f\d-]{36}$/;

export function readLongPairing(path = longPairingPath) {
  const state = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof state?.enabled !== 'boolean' || typeof state.code !== 'string' || !codePattern.test(state.code) ||
      typeof state.revision !== 'string' || !revisionPattern.test(state.revision)) {
    throw new Error('长效配对设置文件格式无效。');
  }
  return state;
}

function save(path, state, initialize = false) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `pairing-${randomUUID()}.tmp`);
  writeFileSync(temporary, JSON.stringify(state) + '\n', { flag: 'wx', mode: 0o600 });
  try {
    if (initialize) linkSync(temporary, path);
    else renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}

export function loadLongPairing(path = longPairingPath) {
  try {
    return readLongPairing(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const state = { enabled: true, code: createPairingCode(5), revision: randomUUID() };
  try {
    save(path, state, true);
    return state;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return readLongPairing(path);
  }
}

export function changeLongPairing(action, path = longPairingPath, newCode) {
  const state = loadLongPairing(path);
  if (action === 'regenerate') state.code = createPairingCode(5);
  else if (action === 'set') {
    const raw = typeof newCode === 'string' && newCode.length <= 64 ? newCode.replace(/[\s-]/g, '') : '';
    if (!/^[2-9A-HJKMNP-Z]{20}$/i.test(raw)) throw new Error('请输入 20 位配对码，使用数字 2–9 和字母 A–Z，跳过 I、L、O。');
    const code = raw.toUpperCase().match(/.{4}/g).join('-');
    if (code === state.code) return state;
    state.code = code;
  } else if (action === 'enable' || action === 'disable') {
    if (state.enabled === (action === 'enable')) return state;
    state.enabled = action === 'enable';
  } else if (action === 'toggle') state.enabled = !state.enabled;
  else throw new Error('未知的长效配对操作。');
  state.revision = randomUUID();
  save(path, state);
  return state;
}

export function longPairingSummary(state) {
  if (!state) return '长效配对码暂不可用，请检查配对文件。';
  return '长效配对码 ' + state.code + (state.enabled ? '' : '（已停用，可在管理页启用）');
}
