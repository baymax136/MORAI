import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { dataDirectory } from './platform.mjs';
import { remoteCaptureMaxSize } from '../public/remote-video.js';

const execute = promisify(execFile);
const windowScript = fileURLToPath(new URL('../scripts/windows-capture-target.ps1', import.meta.url));
const extent = rect => [rect.Right - rect.Left, rect.Bottom - rect.Top];

export function windowsCaptureBinary() {
  if (process.platform !== 'win32' || process.env.MORAI_NATIVE_CAPTURE === '0') return;
  const explicit = process.env.MORAI_FFMPEG_PATH;
  if (explicit) return isAbsolute(explicit) && existsSync(explicit) ? explicit : undefined;
  const root = join(dataDirectory(), 'tools');
  const versions = existsSync(root) ? readdirSync(root, { withFileTypes: true }) : [];
  const local = versions.filter(entry => entry.isDirectory() && /^ffmpeg(?:-|$)/i.test(entry.name))
    .map(entry => join(root, entry.name, 'bin', 'ffmpeg.exe')).find(existsSync);
  return local ?? process.env.Path?.split(';').map(dir => join(dir, 'ffmpeg.exe')).find(path => isAbsolute(path) && existsSync(path));
}

async function windows(processId, resize = []) {
  const { stdout } = await execute('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', windowScript,
      '-BrowserProcess', String(processId), ...resize],
    { windowsHide: true, timeout: 3500 });
  return JSON.parse(stdout);
}

export function windowsCaptureForeground() {
  return windows(0, ['-ReadForeground']);
}

async function geometry(page) {
  return page.evaluate(() => ({
    x: screenX, y: screenY, outerWidth, outerHeight, width: innerWidth, height: innerHeight,
    scale: devicePixelRatio, hidden: document.hidden,
    workArea: { x: screen.availLeft, y: screen.availTop, width: screen.availWidth, height: screen.availHeight }
  }));
}

function clientMatches(window, surface) {
  const [width, height] = extent(window.Client);
  const rounding = Math.max(3, Math.ceil(surface.scale));
  return Math.abs(width - surface.width * surface.scale) <= rounding &&
    Math.abs(height - surface.height * surface.scale) <= rounding;
}

function windowMatches(window, surface) {
  if (surface.hidden) return false;
  const scale = window.Dpi / 96;
  const rounding = Math.max(3, Math.ceil(2 * scale));
  const origins = [[surface.x * scale, surface.y * scale]];
  const workArea = surface.workArea;
  if (window.WorkArea && workArea) {
    const [width, height] = extent(window.WorkArea);
    if (Math.abs(width - workArea.width * scale) <= rounding && Math.abs(height - workArea.height * scale) <= rounding) {
      // Chromium scales screen coordinates relative to the display origin on mixed-DPI desktops.
      origins.push([
        window.WorkArea.Left + (surface.x - workArea.x) * scale,
        window.WorkArea.Top + (surface.y - workArea.y) * scale
      ]);
    }
  }
  const nativeRects = [window.Bounds, window.Frame, window.Client];
  const innerMatches = clientMatches(window, surface);
  const outerWidth = surface.outerWidth * scale;
  const outerHeight = surface.outerHeight * scale;
  const outerSizeMatches = innerMatches && nativeRects.some(rect => {
    const [width, height] = extent(rect);
    return Math.abs(width - outerWidth) <= rounding && Math.abs(height - outerHeight) <= rounding;
  });
  return origins.some(([left, top]) => {
    const right = left + outerWidth;
    const bottom = top + outerHeight;
    return nativeRects.some(rect => {
      // Chromium can report an outer origin with visible-frame dimensions.
      if (outerSizeMatches && Math.abs(rect.Left - left) <= rounding && Math.abs(rect.Top - top) <= rounding) return true;
      const horizontal = Math.max(Math.abs(rect.Left - left), Math.abs(rect.Right - right));
      const vertical = Math.max(Math.abs(rect.Top - top), Math.abs(rect.Bottom - bottom));
      if (horizontal <= rounding && vertical <= rounding) return true;
      // Electron can subtract the resize frame even when Win32 exposes a borderless client.
      return innerMatches && horizontal <= window.ResizeBorderX + rounding && vertical <= window.ResizeBorderY + rounding;
    });
  });
}

export function matchWindowsCapture(available, surface) {
  // The renderer size alone cannot identify one of several same-sized windows.
  const matches = available.filter(window => windowMatches(window, surface));
  if (matches.length === 1) return matches[0];
  const matchingClients = matches.filter(window => clientMatches(window, surface));
  if (matchingClients.length === 1) return matchingClients[0];
}

export function nativeWindowScale({ width, height, captureSize }, scale) {
  const requestedScale = (captureSize ?? 0) / Math.max(width, height);
  return requestedScale > scale * 1.05 ? requestedScale : scale;
}

async function settledViewport(page, window) {
  const deadline = performance.now() + 900;
  let previous;
  do {
    const surface = await geometry(page);
    const matches = windowMatches(window, surface) && clientMatches(window, surface);
    if (matches && previous?.width === surface.width && previous.height === surface.height && previous.scale === surface.scale) {
      const { width, height, scale, x, y, outerWidth, outerHeight } = surface;
      return { width, height, scale, x, y, outerWidth, outerHeight };
    }
    previous = matches ? surface : undefined;
    // SetWindowPos can finish before Electron has applied the new client dimensions in its renderer.
    await delay(50);
  } while (performance.now() < deadline);
  throw new Error('Codex 窗口与采集区域不一致。');
}

export async function browserPid(browser) {
  const session = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    return processInfo.find(process => process.type === 'browser')?.id;
  } finally { await session.detach().catch(() => {}); }
}

export async function locateWindowsCapture(browser, page, { offscreen = false, previousForeground = 0 } = {}) {
  const binary = windowsCaptureBinary();
  if (!binary) return;
  const pid = await browserPid(browser);
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  const [surface, available] = await Promise.all([geometry(page), windows(pid)]);
  let original = matchWindowsCapture(available, surface);
  if (!original) return;
  let changed, emulation;
  async function changeWindow(...args) {
    const available = await windows(pid, ['-WindowHandle', String(original.Handle), ...args]);
    return available.find(window => window.Handle === original.Handle);
  }
  if (offscreen) {
    original = await changeWindow('-Offscreen', '-PreviousForeground', String(previousForeground));
    if (!original) throw new Error('无法确认离屏 Codex 窗口的位置。');
    await settledViewport(page, original);
  }
  function sizeWindow(width, height, exactSize = false) {
    return changeWindow('-Width', String(width), '-Height', String(height), ...(exactSize ? ['-ExactSize'] : []));
  }

  async function resizeForLayout(window, layout, scale, exactSize = false) {
    const [boundsWidth, boundsHeight] = extent(window.Bounds);
    const [clientWidth, clientHeight] = extent(window.Client);
    const width = Math.round(layout.width * scale) + boundsWidth - clientWidth;
    const height = Math.round(layout.height * scale) + boundsHeight - clientHeight;
    if (Math.abs(width - boundsWidth) <= 2 && Math.abs(height - boundsHeight) <= 2) return window;
    const resized = await sizeWindow(width, height, exactSize);
    if (!resized) throw new Error('无法确认 Codex 原生窗口。');
    changed = resized;
    return resized;
  }

  async function clearEmulation() {
    if (!emulation) return;
    const session = emulation;
    emulation = undefined;
    try { await session.send('Emulation.clearDeviceMetricsOverride'); }
    finally { await session.detach().catch(() => {}); }
  }

  async function renderAtCaptureScale(window, layout) {
    const viewport = await settledViewport(page, window);
    const inputScale = Math.min(viewport.width / layout.width, viewport.height / layout.height);
    if (inputScale <= 1.05) return viewport;
    const dpiScale = window.Dpi / 96;
    const [width, height] = extent(window.Client);
    emulation = await page.context().newCDPSession(page);
    // Fill the physical window with a sharper rendering of the same logical layout.
    await emulation.send('Emulation.setDeviceMetricsOverride', {
      width: Math.ceil(width / dpiScale / inputScale),
      height: Math.ceil(height / dpiScale / inputScale),
      deviceScaleFactor: dpiScale * inputScale, scale: inputScale, mobile: false, dontSetVisibleSize: true
    });
    return { ...await settledViewport(page, window), inputScale };
  }

  return {
    binary,
    handle: original.Handle,
    async setLayout(layout) {
      let current = original;
      let viewport;
      const initial = await geometry(page);
      if (!windowMatches(original, initial)) throw new Error('Codex 窗口位置已变化。');
      if (layout?.mode !== 'desktop' && layout?.width) {
        let { scale } = initial;
        if (original.Maximized && original.NormalBounds) {
          const normal = await changeWindow('-WindowState', 'Normal');
          if (!normal || normal.Maximized) throw new Error('无法将 Codex 恢复为普通窗口。');
          changed = current = normal;
          ({ scale } = await settledViewport(page, current));
        }
        if (!current.Maximized) {
          const captureScale = nativeWindowScale(layout, scale);
          if (captureScale > scale) {
            try {
              current = await resizeForLayout(current, layout, captureScale, true);
              viewport = await renderAtCaptureScale(current, layout);
            } catch (failure) {
              await clearEmulation();
              console.warn('高分辨率渲染不可用，使用窗口原始缩放。', failure.message);
            }
          }
          if (!viewport) current = await resizeForLayout(current, layout, scale);
        }
      }
      const [width, height] = extent(current.Client);
      const fixedLayout = current.Maximized || Boolean(layout?.width && Math.abs(width / height - layout.width / layout.height) > 0.02);
      viewport ??= await settledViewport(page, current);
      const downscale = Math.min(1, (layout?.captureSize ?? remoteCaptureMaxSize) / Math.max(width, height));
      return {
        width: Math.floor(width * downscale / 2) * 2, height: Math.floor(height * downscale / 2) * 2,
        viewport: { ...viewport, offscreen }, fixedLayout
      };
    },
    async restore() {
      if (offscreen) return page.close();
      await clearEmulation().catch(() => {});
      if (!changed) return;
      const current = (await windows(pid)).find(window => window.Handle === original.Handle);
      // Preserve the window placement if the user moved, resized, or maximized it during capture.
      if (!current || current.Maximized || Object.keys(changed.Bounds).some(side => current.Bounds[side] !== changed.Bounds[side])) return;
      if (original.Maximized) {
        const { Left, Top, Right, Bottom } = original.NormalBounds;
        await changeWindow('-WindowState', 'Maximized', '-NormalBounds', JSON.stringify([Left, Top, Right, Bottom]));
      } else {
        await sizeWindow(...extent(original.Bounds));
      }
    }
  };
}
