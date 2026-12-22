import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { readRecord } from './update-storage.mjs';

// The phone cannot choose a file or a URL. Only an APK prepared on the
// publisher by the local build tool can accompany a source update.
export const apkBlock = 384 * 1024;
let verified;
export function androidInfo(value) {
  if (!value || typeof value.id !== 'string' || !/^[0-9a-f]{64}$/.test(value.id) ||
      typeof value.version !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value.version) ||
      !Number.isSafeInteger(value.code) || value.code < 1 || value.code > 2100000000 ||
      !Number.isSafeInteger(value.size) || value.size < 1 || value.size > 256 * 1024 * 1024) return null;
  const { id, version, code, size } = value;
  return { id, version, code, size };
}

export function apkName(version) {
  if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) throw Error('Android 版本格式无效。');
  return 'MORAI-Android-' + version + '-Debug.apk';
}

function directory(source) {
  if (!source) return;
  let path = source;
  for (const folder of ['', 'release', 'android-update']) {
    path = join(path, folder);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info) return;
    if (!info.isDirectory()) throw Error('请检查 Android 安装包目录，不能使用链接。');
  }
  return path;
}

function checkedFile(source, item) {
  const dir = directory(source);
  if (!dir) throw Error('Android 安装包目录已改变。');
  const file = join(dir, apkName(item.version));
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size !== item.size || info.nlink !== 1) throw Error('Android 安装包已改变，请重新构建。');
  return file;
}

function openVerified(source, item) {
  const path = checkedFile(source, item);
  const fd = openSync(path, 'r');
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size !== item.size || info.nlink !== 1) throw Error('Android 安装包已改变。');
    const key = [path, item.id, info.dev, info.ino, info.mtimeMs, info.ctimeMs].join('|');
    if (verified !== key) {
      const hash = createHash('sha256');
      const buf = Buffer.alloc(Math.min(item.size, 1024 * 1024));
      for (let offset = 0; offset < item.size; offset += buf.length) {
        const length = Math.min(buf.length, item.size - offset);
        if (readSync(fd, buf, 0, length, offset) !== length) throw Error('Android 安装包不完整。');
        hash.update(buf.subarray(0, length));
      }
      if (hash.digest('hex') !== item.id) throw Error('Android 安装包校验失败，请重新构建。');
      verified = key;
    }
    return fd;
  } catch (error) { closeSync(fd); throw error; }
}

export function stagedAndroid(source) {
  const dir = directory(source);
  if (!dir) return null;
  const file = join(dir, 'current.json');
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return null;
  const item = info.isFile() && info.size <= 1024 && androidInfo(readRecord(file));
  if (!item) throw Error('Android 安装包清单无效，请重新构建。');
  closeSync(openVerified(source, item));
  return item;
}

export function androidChunk(source, offer, request) {
  const item = androidInfo(offer?.android);
  const { offset } = request;
  if (!item || offer.kind !== 'local' || request.batch !== offer.batch || request.id !== item.id ||
      !Number.isSafeInteger(offset) || offset < 0 || offset >= item.size || offset % apkBlock !== 0) {
    throw Error('Android 更新批次已改变，请刷新。');
  }
  const fd = openVerified(source, item);
  try {
    const info = fstatSync(fd);
    const bytes = Buffer.alloc(Math.min(apkBlock, item.size - offset));
    if (!info.isFile() || info.size !== item.size || readSync(fd, bytes, 0, bytes.length, offset) !== bytes.length) {
      throw Error('Android 安装包不完整。');
    }
    return { offset, chunk: bytes.toString('base64') };
  } finally { closeSync(fd); }
}
