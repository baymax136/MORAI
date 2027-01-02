import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { managedVideoBinary } from '../lib/workspace-video-tools.mjs';

test('Windows 和 Mac 只接受对应架构的已校验组件，禁用下载时不发出请求', async t => {
  const root = await mkdtemp(join(tmpdir(), 'morai-video-tool-test-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const dir = join(root, 'tools');
  const urls = [];
  const request = async (url, init) => {
    urls.push([url, init.redirect]);
    return new Response('not an archive');
  };
  await assert.rejects(managedVideoBinary({ dir, platform: 'darwin', arch: 'other', request }), /处理器/);
  for (const [platform, arch, suffix] of [
    ['darwin', 'arm64', 'macosx_12_0_arm64'], ['darwin', 'x64', 'macosx_10_13_x86_64'],
    ['win32', 'arm64', 'win_arm64'], ['win32', 'x64', 'win_amd64']
  ]) {
    const resolve = allowDownload => managedVideoBinary({ dir, platform, arch, request, allowDownload });
    await assert.rejects(resolve(false), /未启用/);
    assert.equal(urls.length, 0);
    await assert.rejects(resolve(true), /完整性/);
    assert.equal(urls.length, 2);
    assert.ok(urls.every(([url, redirect]) => new URL(url).protocol === 'https:' &&
      url.endsWith(suffix + '.whl') && redirect === 'error'));
    urls.length = 0;
  }
  assert.deepEqual(await readdir(root), []);
  await mkdir(dir);
  for (const [platform, name] of [['darwin', 'ffmpeg-macos-x86_64-v9.0.2-a45b462cf91e'],
    ['win32', 'ffmpeg-win-x86_64-v9.0.2-3256173f3f8b.exe']]) {
    await writeFile(join(dir, name), 'broken');
    await assert.rejects(managedVideoBinary({ dir, platform, arch: 'x64', request, allowDownload: false }), /未启用/);
  }
});

test('FFprobe 未安装时，单独使用 FFmpeg 可以获取竖屏档位并输出有效切片', {
  skip: process.env.MORAI_VIDEO_QA !== '1', timeout: 45000
}, async () => {
  const moduleUrl = new URL('../lib/workspace-video.mjs', import.meta.url);
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
    "import {checkVideoTranscoding} from " + JSON.stringify(moduleUrl.href) +
    ";console.log(await checkVideoTranscoding())"], {
    env: { ...process.env, MORAI_VIDEO_HW: '0', MORAI_FFPROBE_PATH: join(tmpdir(), 'absent-morai-ffprobe-test') },
    windowsHide: true, timeout: 40000
  });
  assert.match(stdout, /单程序探测 · CPU 切片通过/);
});
