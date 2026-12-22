import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm, rename } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

const sites = ['https://morai.huivos.com', 'https://morai2.huivos.com'];
export const ossBase = 'https://oss.xwksj.com/morai';
const maxBytes = 1024 ** 3;

export function targetFor(platform, arch, portable) {
  if (platform === 'darwin' && ['arm64', 'x64'].includes(arch)) {
    return { folder: 'macos', file: `MORAI-Mac-${arch}.dmg`, kind: 'mac' };
  }
  if (platform === 'win32' && arch === 'x64') {
    const kind = portable ? 'Portable' : 'Setup';
    return { folder: 'windows', file: `MORAI-Windows-x64-${kind}.exe`, kind };
  }
  throw new Error('当前系统暂不支持在线更新');
}

export function newer(a, b) {
  const parts = b.split('.').map(Number);
  for (const [i, n] of a.split('.').map(Number).entries()) {
    if (n !== parts[i]) return n > parts[i];
  }
  return false;
}

export function latest(html, target) {
  let best;
  for (const [, origin, folder, dir, version, file] of html.matchAll(/\shref\s*=\s*["'](https:\/\/[^"']+?)?\/downloads\/(windows|macos)\/((\d{1,6}\.\d{1,6}\.\d{1,6})-\d{8})\/([^"'\/]+)["']/gi)) {
    if (origin && origin!==ossBase && !sites.includes(origin)) continue;
    if (folder !== target.folder || file !== target.file) continue;
    if (!best || newer(version, best.version) || (version===best.version && origin===ossBase)) {
      best = { ...target, version, oss: origin===ossBase, path: `/downloads/${folder}/${dir}/` };
    }
  }
  if (!best) throw new Error('官网未提供匹配当前系统的安装包');
  return best;
}

async function request(url, timeout) {
  let response;
  try { response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeout), cache: 'no-store' }); }
  catch (cause) { throw Object.assign(Error('无法连接下载站点。', { cause }), { retryable: true }); }
  if (response.status !== 200 || !response.body) {
    throw Object.assign(Error('下载失败 HTTP ' + response.status), {
      retryable: [408, 429].includes(response.status) || response.status >= 500
    });
  }
  return response;
}

async function readText(url) {
  const response = await request(url, 10000);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 512 * 1024) throw new Error('版本信息过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

export async function checkRelease(target) {
  const results = await Promise.allSettled(sites.map(async site =>
    latest(await readText(site + '/download.html'), target)));
  const releases = results.filter(r => r.status === 'fulfilled').map(r => r.value);
  if (!releases.length) throw Object.assign(Error('无法获取版本信息，请检查网络后重试'), {
    retryable: results.some(r => r.reason?.retryable || r.reason?.name === 'TimeoutError')
  });
  return releases.reduce((a, b) => newer(b.version, a.version) ? b : a);
}

export function checksum(text, file) {
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (match?.[2] === file) return match[1].toLowerCase();
  }
  throw new Error('缺少安装包的 SHA-256 校验值');
}

export async function verifyStream(response, temp, progress) {
  const total = Number(response.headers.get('content-length'));
  const hash = createHash('sha256');
  let received = 0;
  let last = -1;
  await pipeline(response.body, async function* (source) {
    for await (const chunk of source) {
      received += chunk.length;
      if (received > maxBytes) throw new Error('安装包超出大小限制');
      hash.update(chunk);
      const percent = total ? Math.min(99, Math.floor(received / total * 100)) : 0;
      if (percent !== last) progress(last = percent);
      yield chunk;
    }
  }, createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
  if (!received || (total && total !== received)) throw Object.assign(Error('安装包下载不完整'), { retryable: true });
  return hash.digest('hex');
}

export async function downloadRelease(release, destination, progress) {
  const temp = destination + '.part';
  let expected;
  let failure;
  // 校验值始终取自官网，OSS 无法单独替换安装包和摘要。
  for (const site of sites) {
    try {
      expected = checksum(await readText(site + release.path + 'SHA256SUMS.txt'), release.file);
      break;
    } catch (error) { failure = error; }
  }
  if (!expected) throw failure;
  for (const site of release.oss ? [ossBase,...sites] : sites) {
    try {
      const base = site + release.path;
      const actual = await verifyStream(await request(base + release.file, 600000), temp, progress);
      if (actual !== expected) throw new Error('安装包校验失败，已取消更新');
      await rename(temp, destination);
      return expected;
    } catch (error) {
      failure = error;
      await rm(temp, { force: true });
    }
  }
  throw failure;
}
