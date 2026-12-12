// 将 docs/promo/index.html 逐帧渲染并导出为 MP4 与 GIF（需要 Chrome / Edge 与 FFmpeg）。
// 用法：node scripts/record-promo.mjs [--fps 30] [--scale 1.5]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? Number(process.argv[i + 1]) : def;
};
const fps = arg('--fps', 30);
const scale = arg('--scale', 1.5);
if (!Number.isInteger(fps) || fps < 1 || !Number.isFinite(scale) || scale <= 0) {
  throw new Error('--fps 必须为正整数，--scale 必须为正数。');
}
const outDir = join(root, 'docs', 'promo');

const executablePath = [
  process.env.MORAI_CHROMIUM_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
].filter(Boolean).find(p => existsSync(p));
if (!executablePath) throw new Error('未找到 Chrome 或 Edge，可通过 MORAI_CHROMIUM_PATH 指定。');
const ffmpeg = process.env.MORAI_FFMPEG_PATH || 'ffmpeg';
const ffmpegCheck = spawnSync(ffmpeg, ['-version'], { stdio: 'ignore' });
if (ffmpegCheck.error) throw ffmpegCheck.error;
if (ffmpegCheck.status !== 0) throw new Error('无法运行 FFmpeg。');

const run = args => {
  const result = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`FFmpeg 导出失败：${args.at(-1)}`);
};

const frames = mkdtempSync(join(realpathSync(tmpdir()), 'morai-promo-frames-'));
const framePath = index => join(frames, `f${String(index).padStart(5, '0')}.png`);
try {
  let lastFrame;
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: scale });
    await page.goto(pathToFileURL(join(outDir, 'index.html')).href + '?capture');
    const total = await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map(image => image.decode()));
      return window.__TOTAL;
    });
    const count = Math.ceil(total * fps);
    for (let i = 0; i < count; i++) {
      await page.evaluate(t => window.__render(t), i / fps);
      await page.screenshot({ path: framePath(i) });
      if ((i + 1) % (fps * 5) === 0 || i + 1 === count) console.log(`已渲染 ${i + 1}/${count} 帧`);
    }
    lastFrame = framePath(count - 1);
  } finally {
    await browser.close();
  }

  const input = ['-framerate', String(fps), '-i', join(frames, 'f%05d.png')];
  run([...input, '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(outDir, 'morai-promo.mp4')]);
  run([...input, '-filter_threads', '2', '-vf', 'fps=10,scale=720:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', join(outDir, 'morai-promo.gif')]);
  run(['-i', lastFrame, '-frames:v', '1', join(outDir, 'morai-promo-cover.png')]);
} finally {
  rmSync(frames, { recursive: true, force: true });
}
console.log('已导出 docs/promo/morai-promo.mp4、morai-promo.gif、morai-promo-cover.png');
