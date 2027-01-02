import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

// A private release is a complete application snapshot. Electron, native modules,
// publisher trust and the bootstrap always come from the installed desktop.
export const bundleLimit = 12 * 1024 * 1024;
const inflatedLimit = 64 * 1024 * 1024;
const signatureContext = 'MORAI-desktop-snapshot-v1\n';
const fixed = ['server.mjs', 'assets/酱酱.mp3', 'build/icon.png', 'build/tray.ico'];
const folders = ['desktop', 'lib', 'public', 'scripts'];
const required = [...fixed, 'desktop/main.mjs', 'desktop/preload.cjs', 'desktop/index.html', 'public/app.js',
  'public/index.html', 'scripts/start-cdp.mjs', 'scripts/start-cdp-guard.mjs', 'scripts/start-shared.mjs'];
const hash = data => createHash('sha256').update(data).digest('hex');
const runtime = pkg => hash(JSON.stringify([pkg.version, pkg.desktopRuntime,
  Object.entries(pkg.dependencies).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)]));

export function publisherId(key) {
  const der = createPublicKey(key).export({ type: 'spki', format: 'der' });
  return hash(der);
}

function validName(name) {
  if (typeof name !== 'string' || name.length > 300) return false;
  if (fixed.includes(name)) return true;
  if (!/\.(?:[cm]?js|css|html|json|png|svg|webp|woff2?|ico|ps1|py)$/i.test(name)) return false;
  const parts = name.split('/');
  return parts.length > 1 && folders.includes(parts[0]) && parts.every(part =>
    part && !part.startsWith('.') && !/[. ]$/.test(part) && !/[\x00-\x1f\\:*?"<>|]/.test(part) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part) && part.toLowerCase() !== 'node_modules');
}

function checkMetadata(meta) {
  if (meta?.format !== 1 || !Number.isSafeInteger(meta.build) || meta.build < 1 ||
      typeof meta.title !== 'string' || !meta.title.trim() || meta.title.length > 100 ||
      !/^[a-f0-9]{64}$/.test(meta.runtime) || !/^[a-f0-9]{64}$/.test(meta.digest) ||
      typeof meta.publicKey !== 'string' || meta.publicKey.length > 100) throw Error('内部更新包信息不完整。');
}

export function makeBundle(root, paths, privateKey, { title, build = Date.now() }) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const files = [];
  const include = new Set(paths.map(path => path.replaceAll('\\', '/')));
  function collect(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir + '/' + entry.name;
      if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') collect(path);
      else if (include.has(path)) add(path);
    }
  }
  function add(path) {
    const entry = lstatSync(join(root, path));
    if (!validName(path) || !entry.isFile() || entry.size > bundleLimit) throw Error('更新包包含不支持的路径或大文件 ' + path);
    files.push([path, readFileSync(join(root, path)).toString('base64')]);
  }
  for (const file of fixed) add(file);
  for (const folder of folders) collect(folder);
  for (const name of required) if (!files.some(([path]) => path === name)) throw Error('缺少更新文件 ' + name);
  files.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const body = Buffer.from(JSON.stringify(files));
  if (body.length > inflatedLimit) throw Error('内部更新包超过大小限制，请改发完整安装包。');
  const data = gzipSync(body, { level: 9 });
  const publicKey = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64');
  const meta = { format: 1, build, title, publicKey, runtime: runtime(pkg), digest: hash(data) };
  checkMetadata(meta);
  const header = JSON.stringify(meta);
  const proof = sign(null, Buffer.from(signatureContext + header), privateKey).toString('base64');
  const output = Buffer.concat([Buffer.from(header + '\n' + proof + '\n'), data]);
  if (output.length > bundleLimit) throw Error('内部更新包过大。');
  return output;
}

export function readBundle(bytes, { trusted, pkg, after = 0, unpack = false } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length > bundleLimit) throw Error('内部更新包无效或过大。');
  const end = bytes.indexOf(10), offset = bytes.indexOf(10, end + 1);
  if (end < 1 || end > 2048 || offset !== end + 89) throw Error('请选择 MORAI 内部更新包。');
  const header = bytes.subarray(0, end).toString('utf8');
  const meta = JSON.parse(header);
  checkMetadata(meta);
  const key = createPublicKey({ key: Buffer.from(meta.publicKey, 'base64'), type: 'spki', format: 'der' });
  const fingerprint = hash(key.export({ type: 'spki', format: 'der' }));
  if (key.asymmetricKeyType !== 'ed25519' || !trusted || fingerprint !== trusted) {
    throw Error('未信任此发布者，请在目标电脑的 MORAI 设置中核对发布者指纹。');
  }
  const proof = Buffer.from(bytes.subarray(end + 1, offset).toString('ascii'), 'base64');
  const data = bytes.subarray(offset + 1);
  if (!verify(null, Buffer.from(signatureContext + header), key, proof) || hash(data) !== meta.digest) {
    throw Error('签名或内容校验失败，已停止更新。');
  }
  if (meta.runtime !== runtime(pkg)) throw Error('运行依赖不一致，请先更新完整桌面版。');
  if (meta.build <= after) throw Error('当前电脑已应用此批次或更高批次。');
  if (!unpack) return meta;
  const files = JSON.parse(gunzipSync(data, { maxOutputLength: inflatedLimit }));
  if (!Array.isArray(files) || files.length > 5000) throw Error('内部更新文件数量无效。');
  const names = new Set();
  for (const entry of files) {
    const [name, value] = Array.isArray(entry) ? entry : [];
    if (!validName(name) || names.has(name.toLowerCase()) || typeof value !== 'string') {
      throw Error('内部更新包存在重复或非法路径。');
    }
    names.add(name.toLowerCase());
  }
  for (const name of required) if (!names.has(name)) throw Error('内部更新包缺少 ' + name);
  return { ...meta, files };
}
