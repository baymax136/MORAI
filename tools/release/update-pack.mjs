import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packSource } from '../../desktop/update-source.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { bytes, trusted, build } = packSource(root, { title: process.argv.slice(2).join(' ').trim() });
const output = join(root, 'release', 'updates');
mkdirSync(output, { recursive: true });
const path = join(output, 'MORAI-' + build + '.morai');
writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
console.log('已生成本地修复包', path, '（' + Math.ceil(bytes.length / 1024) + ' KB）');
console.log('发布者指纹', trusted);
console.log('在发起端打开 MORAI → 设置 → 多电脑更新，选择此文件并点击「全部更新」。');
