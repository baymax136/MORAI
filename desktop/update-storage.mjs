import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const updateDirectory = settings => join(dirname(settings), 'desktop-updates');

export function readRecord(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function atomicWrite(file, bytes) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  } finally { rmSync(temp, { force: true }); }
}

export function writeRecord(file, value) {
  atomicWrite(file, JSON.stringify(value));
}

export function bundleFile(dir, digest) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('更新包标识无效。');
  return join(dir, digest + '.morai');
}
