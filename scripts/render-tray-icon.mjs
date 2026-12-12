import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const executablePath = [process.env.MORAI_CHROMIUM_PATH, chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find(existsSync);
if (!executablePath) throw new Error('未找到 Chrome 或 Edge，可通过 MORAI_CHROMIUM_PATH 指定。');

const sizes = [16, 20, 24, 32, 40, 48, 64];
const svg = readFileSync(new URL('../assets/brand/morai-tray.svg', import.meta.url), 'utf8');
const icons = [];
const browser = await chromium.launch({ executablePath });
try {
  const page = await browser.newPage();
  for (const size of sizes) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<!doctype html><style>body{margin:0}svg{display:block;width:100%;height:100%}</style>${svg}`);
    icons.push(await page.screenshot({ omitBackground: true }));
  }
} finally {
  await browser.close();
}

// ICO provides Windows with native-size rasters for the common tray DPI scales.
const directory = Buffer.alloc(6 + 16 * sizes.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(sizes.length, 4);
let offset = directory.length;
for (const [index, size] of sizes.entries()) {
  const entry = 6 + 16 * index;
  directory[entry] = directory[entry + 1] = size;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(icons[index].length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += icons[index].length;
}
writeFileSync(new URL('../build/tray.ico', import.meta.url), Buffer.concat([directory, ...icons]));
