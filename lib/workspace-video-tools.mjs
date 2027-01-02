import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { windowsCaptureBinary } from './windows-capture.mjs';
import { unzipSync } from 'fflate';
import { dataDirectory } from './platform.mjs';

// Pinned PyPI imageio-ffmpeg 0.8.2 wheels. Extract only the native executable.
// No package scripts, Python interpreter, shell, system installation or PATH changes.
const builds = {
  'win32-x64': {
    path: 'd9/07/73b19acba7237928a8199c5526d9370b842bf51db457c4cbe835d7d2b9cd/imageio_ffmpeg-0.8.2-py3-none-win_amd64.whl',
    archive: 'c5d528e1daa9c17c71d7a600c31e1a0983ca739a20dd014159b2b7431b0b1ea7',
    bytes: 38893844, name: 'ffmpeg-win-x86_64-v9.0.2.exe', size: 105423872,
    hash: '3256173f3f8bffd7df12227c68adf68025edb1832273a9530688a7bb1ed8edec'
  },
  'win32-arm64': {
    path: '7f/d3/577da0f5ad1f7baec1e7c2052bf6a837de4799b634754a36374348da0184/imageio_ffmpeg-0.8.2-py3-none-win_arm64.whl',
    archive: 'bfff5584740caa1e84375f53d3e7dc2dd12051d5c56e3bc3611c76c6e2300c76',
    bytes: 37500044, name: 'ffmpeg-win-aarch64-v9.0.1.exe', size: 78507008,
    hash: 'a169b9d26b2380be66211022525c9ac16affc923ba05b561024e57c5ed4281f9'
  },
  'darwin-arm64': {
    path: 'dc/4d/6dd3d55215c69761ffcdd5042ac761cc8b70f2777f363e0e7850336523d0/imageio_ffmpeg-0.8.2-py3-none-macosx_12_0_arm64.whl',
    archive: '113f7c0b6ea4bbc67005ddb0d8b63ed27a35b01c13c79ea9c459442f627aa4f3',
    bytes: 22625837, name: 'ffmpeg-macos-aarch64-v9.0', size: 52070376,
    hash: '591260c945d0eef150e3bf82b0ef988bd36a9cecc18ff05d6679617159f0a95e'
  },
  'darwin-x64': {
    path: '9a/ba/3fec33193ac1ac28eb1a096d753955fa1db6cb09affc9eb935f3f6abbb2f/imageio_ffmpeg-0.8.2-py3-none-macosx_10_13_x86_64.whl',
    archive: 'f9cbd6416cf0238f0e94167d91b3326b22d4588eeae1fd788c2e7cac9fc0c7c5',
    bytes: 26974745, name: 'ffmpeg-macos-x86_64-v9.0.2', size: 80827688,
    hash: 'a45b462cf91ed89148ae218c4577e30896485d7a6792c3673bcf5f823fa01b63'
  }
};
const sha = data => createHash('sha256').update(data).digest('hex');
async function valid(file, build) {
  const st = await lstat(file).catch(() => null);
  if (!st?.isFile() || st.size !== build.size) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') === build.hash;
}

async function download(build, request) {
  for (const host of ['https://pypi.tuna.tsinghua.edu.cn', 'https://files.pythonhosted.org']) {
    try {
      const r = await request(host + '/packages/' + build.path, {
        redirect: 'error', signal: AbortSignal.timeout(90000)
      });
      if (r.status !== 200 || Number(r.headers.get('content-length')) > build.bytes) {
        await r.body?.cancel();
        continue;
      }
      const data = Buffer.alloc(build.bytes);
      let offset = 0;
      for await (const chunk of r.body) {
        if (offset + chunk.length > data.length) throw Error('转码组件超出预期大小');
        data.set(chunk, offset);
        offset += chunk.length;
      }
      if (offset === data.length && sha(data) === build.archive) return data;
    } catch { /* Try the other pinned distribution endpoint. */ }
  }
  throw Error('视频组件下载或完整性校验失败');
}

export async function managedVideoBinary({ platform = process.platform, arch = process.arch,
  dir = join(dataDirectory(), 'tools', 'video'),
  request = fetch, allowDownload = true } = {}) {
  const build = builds[platform + '-' + arch];
  if (!build?.hash) throw Error('不支持此处理器');
  const suffix = platform === 'win32' ? '.exe' : '';
  const file = join(dir, build.name.replace(/\.exe$/, '') + '-' + build.hash.slice(0, 12) + suffix);
  if (await valid(file, build)) {
    if (platform === 'darwin') await chmod(file, 0o700);
    return file;
  }
  if (!allowDownload) throw Error('缺少 FFmpeg，自动下载未启用');
  const data = await download(build, request);
  const name = 'imageio_ffmpeg/binaries/' + build.name;
  const entries = unzipSync(data, { filter: f => f.name === name && f.originalSize === build.size });
  const bytes = entries[name];
  if (bytes?.length !== build.size || sha(bytes) !== build.hash) throw Error('视频组件内容不符');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, '.' + randomUUID());
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    await chmod(temp, 0o700);
    await rename(temp, file);
  } finally { await rm(temp, { force: true }); }
  return file;
}

export function systemVideoTools() {
  const choices = [process.env.MORAI_FFMPEG_PATH];
  if (process.platform === 'win32') {
    try { choices.push(windowsCaptureBinary()); } catch { /* Continue with PATH. */ }
  } else if (process.platform === 'darwin') {
    // Finder may not inherit the user's shell environment.
    choices.push('/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/local/bin/ffmpeg');
  }
  const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (isAbsolute(dir)) choices.push(join(dir, name));
  }
  // Never resolve a bare program name from the desktop's working directory.
  return new Set(choices.filter(file => file && isAbsolute(file)));
}
