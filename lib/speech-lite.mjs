import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { liteFiles } from './speech-lite-pack.mjs';

export const liteModel = Object.freeze({
  id: 'morai-lite',
  name: 'MORAI Lite · 普通话流式（实验）',
  description: '本地模型包，启用后仅使用内置纠错和规则标点。请把模型文件放入数据目录的 speech-import/morai-lite，或设置 MORAI_LITE_IMPORT。英文、数字需核对。',
  sizeLabel: (liteFiles.reduce((n, f) => n + f.minBytes, 0) / 1e6).toFixed(1) + ' MB',
  type: 'transducer',
  files: liteFiles
});

// Cache only after all hashes pass. Re-check on a file change, even a same-size edit.
let lastChecked;
export function verifyLite(dir) {
  try {
    const paths = liteFiles.map(f => join(dir, f.name));
    const key = paths.map((path, i) => {
      const st = lstatSync(path, { bigint: true });
      if (!st.isFile() || st.size !== BigInt(liteFiles[i].minBytes)) throw Error();
      return [path, st.ino, st.ctimeNs, st.mtimeNs].join(':');
    }).join('|');
    if (key === lastChecked) return true;
    if (!paths.every((path, i) => createHash('sha256').update(readFileSync(path)).digest('hex') === liteFiles[i].sha256))
      return false;
    lastChecked = key;
    return true;
  } catch { return false; }
}

export async function importLite(source, target, signal) {
  if (resolve(source) === resolve(target) || !verifyLite(source))
    throw Error('找不到匹配的 MORAI Lite 模型包，或文件校验失败。请核对模型版本和导入目录。');
  if (verifyLite(target)) return;
  await mkdir(dirname(target), { recursive: true });
  const stage = await mkdtemp(join(dirname(target), '.lite-'));
  const incoming = join(stage, 'new'), previous = join(stage, 'old');
  let backup = false;
  try {
    await mkdir(incoming);
    for (const f of liteFiles) {
      signal?.throwIfAborted();
      await copyFile(join(source, f.name), join(incoming, f.name));
    }
    if (!verifyLite(incoming)) throw Error('MORAI Lite 复制校验失败。');
    signal?.throwIfAborted();
    try {
      if (!lstatSync(target).isDirectory() ||
          (await readdir(target)).some(name => !liteFiles.some(f => name === f.name)))
        throw Error('目标目录包含其他内容，已中止导入。');
      await rename(target, previous);
      backup = true;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    try {
      await rename(incoming, target);
    } catch (error) {
      if (backup) { await rename(previous, target); backup = false; }
      throw error;
    }
    backup = false;
  } finally {
    // Keep the old pack available for manual recovery if rollback itself failed.
    if (!backup) await rm(stage, { recursive: true, force: true });
  }
}
