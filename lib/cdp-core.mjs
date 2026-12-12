import { chromium } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createRemoteVideo } from './remote-video.mjs';
import { locateWindowsCapture, windowsCaptureBinary } from './windows-capture.mjs';
import { remoteCaptureMaxSize, remoteVideoRates } from '../public/remote-video.js';

const issue = (message, status = 409, extra) => Object.assign(new Error(message), { status, ...extra });

export function cdpEndpoint(value) {
  if (!value) return;
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.pathname !== '/' || url.username || url.password || url.hash || url.search) {
    throw new Error('桌面 CDP 必须使用带端口的本机回环 HTTP 地址。');
  }
  return url.origin;
}

export function remoteLayout(input) {
  if (!input || typeof input !== 'object') return null;
  const mode = input.layout ?? input.mode;
  if (mode === 'desktop') return { mode: 'desktop' };
  if (!['portrait', 'landscape', 'offscreen'].includes(mode)) return null;
  const portrait = mode !== 'landscape';
  const { width, height } = input.width === undefined && input.height === undefined
    ? portrait ? { width: 480, height: 960 } : { width: 1280, height: 720 }
    : input;
  if (![width, height].every(value => Number.isInteger(value) && value >= 400 && value <= 2560) ||
      width * height > 3_000_000 || (portrait ? width > height : width < height)) return null;
  const captureSize = input.captureSize;
  if (captureSize !== undefined && (!Number.isInteger(captureSize) || captureSize < 400 || captureSize > remoteCaptureMaxSize)) return null;
  return { mode, width, height, ...(captureSize !== undefined ? { captureSize } : {}) };
}

function inspectGenericViewport({ point } = {}) {
  const hiddenSurface = '[hidden], [inert], [aria-hidden="true"]';
  const visible = node => Boolean(node?.getClientRects?.().length && getComputedStyle(node).visibility === 'visible' && !node.closest(hiddenSurface));
  const isTextInput = node => Boolean(node && visible(node) && (
    node.matches('textarea, [contenteditable="true"], [role="textbox"], [role="combobox"][contenteditable="true"]') ||
    (node.matches('input') && !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'range', 'color', 'hidden'].includes((node.type || '').toLowerCase()))
  ));
  const active = document.activeElement;
  const focused = isTextInput(active) ? active : active?.closest?.('[contenteditable="true"], [role="textbox"]');
  const textFocus = focused && isTextInput(focused) ? 'text' : '';
  const textTargets = [...document.querySelectorAll('textarea, input, [contenteditable="true"], [role="textbox"]')]
    .filter(isTextInput)
    .slice(0, 12)
    .map(node => {
      const rect = node.getBoundingClientRect();
      return {
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height))
      };
    })
    .filter(box => box.width >= 24 && box.height >= 16);
  let textTarget = false;
  if (point) {
    const hit = document.elementFromPoint(point.x, point.y);
    textTarget = Boolean(hit && (isTextInput(hit) || isTextInput(hit.closest?.('textarea, input, [contenteditable="true"], [role="textbox"]'))));
  }
  const pathThread = location.pathname.match(/\/c\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})/i)?.[1]?.toLowerCase() || '';
  return {
    width: Math.round(innerWidth),
    height: Math.round(innerHeight),
    pixelRatio: devicePixelRatio || 1,
    hidden: document.hidden,
    threadId: pathThread,
    focus: Boolean(textFocus),
    textFocus,
    textTargets,
    textTarget,
    allowedTarget: true,
    historyPending: false
  };
}

export function createElectronCdpCore({ endpoint, label = '桌面应用', isTargetPage, shellSelector = '', browserProcessId, wakeWindow }) {
  const origin = cdpEndpoint(endpoint);
  if (!origin) throw new Error('无效的 CDP 地址。');

  let browserPromise;
  let browserPidPromise;
  let writing = false;
  let capturing = false;
  let scrollRevision = 0;
  const frames = new Map();
  const videoSessions = new Map();
  const remoteViewports = new WeakMap();
  const captureSessions = new WeakMap();

  async function connect() {
    if (browserPromise) {
      const existing = await browserPromise.catch(() => undefined);
      if (existing?.isConnected?.()) return existing;
      browserPromise = undefined;
      browserPidPromise = undefined;
    }
    if (!browserPromise) {
      browserPromise = chromium.connectOverCDP(origin, { timeout: 5000 }).then(browser => {
        browser.once('disconnected', () => {
          browserPromise = undefined;
          browserPidPromise = undefined;
        });
        return browser;
      }).catch(error => {
        browserPromise = undefined;
        throw issue(`${label} CDP 连接不可用（${error.message}）。`, 503, {
          code: 'CDP_DISCONNECTED',
          cdpDisconnected: true
        });
      });
    }
    return browserPromise;
  }

  async function pages() {
    const browser = await connect();
    const list = browser.contexts().flatMap(context => context.pages());
    return list.filter(page => !page.isClosed() && (!isTargetPage || isTargetPage(page.url())));
  }

  async function resolveBrowserPid() {
    if (typeof browserProcessId === 'function') {
      const pid = await browserProcessId().catch(() => undefined);
      if (Number.isInteger(pid) && pid > 0) return pid;
    }
    if (!browserPidPromise) {
      browserPidPromise = (async () => {
        const browser = await connect();
        const session = await browser.newBrowserCDPSession();
        try {
          const info = await session.send('SystemInfo.getProcessInfo').catch(() => undefined);
          const proc = info?.processInfo?.find(entry => entry.type === 'browser');
          return Number.isInteger(proc?.id) ? proc.id : undefined;
        } finally {
          await session.detach().catch(() => {});
        }
      })().catch(() => undefined);
    }
    return browserPidPromise;
  }

  function rememberFrame(endpointKey, frame) {
    const id = randomUUID();
    const bucket = frames.get(endpointKey) ?? new Map();
    const now = Date.now();
    for (const [key, value] of bucket) {
      if (value.expires <= now || bucket.size >= 12) bucket.delete(key);
    }
    bucket.set(id, { ...frame, id, expires: now + 15_000 });
    frames.set(endpointKey, bucket);
    return id;
  }

  function videoKey(endpointKey, id) {
    return `${endpointKey?.origin || String(endpointKey)}:${id}`;
  }

  async function setRemoteLayout(page, layout) {
    const previous = remoteViewports.get(page);
    if (!layout || layout.mode === 'desktop') {
      if (!previous) return { layout: 'desktop' };
      await previous.session.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
      remoteViewports.delete(page);
      await previous.session.detach().catch(() => {});
      return { layout: 'desktop' };
    }
    if (previous?.mode === layout.mode && previous.width === layout.width && previous.height === layout.height) {
      return { layout: layout.mode };
    }
    const session = previous?.session ?? await page.context().newCDPSession(page);
    try {
      await session.send('Emulation.setDeviceMetricsOverride', {
        width: layout.width,
        height: layout.height,
        deviceScaleFactor: 1,
        mobile: false
      });
      remoteViewports.set(page, { session, mode: layout.mode, width: layout.width, height: layout.height });
      return { layout: layout.mode };
    } catch (error) {
      if (!previous) await session.detach().catch(() => {});
      throw error;
    }
  }

  async function sendCaptureScreenshot(page, quality, timeoutMs) {
    let session = captureSessions.get(page);
    let timer;
    const timedOut = () => issue(`${label} 画面抓取超时，请确认窗口未最小化到托盘后重试。`, 503, {
      code: 'CAPTURE_TIMEOUT',
      cdpDisconnected: false
    });
    const deadline = Date.now() + timeoutMs;
    try {
      const capture = async () => {
        session ??= await page.context().newCDPSession(page);
        if (Date.now() >= deadline) {
          void session.detach().catch(() => {});
          throw timedOut();
        }
        return session.send('Page.captureScreenshot', { format: 'jpeg', quality, optimizeForSpeed: true });
      };
      const { data } = await Promise.race([
        capture(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(timedOut()), timeoutMs); })
      ]);
      captureSessions.set(page, session);
      return Buffer.from(data, 'base64');
    } catch (failure) {
      captureSessions.delete(page);
      if (session) void session.detach().catch(() => {});
      throw failure;
    } finally {
      clearTimeout(timer);
    }
  }

  async function probeCaptureReady(page, timeoutMs = 900) {
    try {
      await sendCaptureScreenshot(page, 20, timeoutMs);
      return true;
    } catch {
      return false;
    }
  }

  async function captureRemoteImage(page, size, quality) {
    const fallback = timeout => page.screenshot({ type: 'jpeg', quality, scale: 'css', timeout });
    if (size.width * size.height * (size.pixelRatio ?? 1) ** 2 > 16_000_000) return fallback(4500);

    const canWake = typeof wakeWindow === 'function';
    const firstTimeout = canWake ? 1800 : 4500;
    const deadline = Date.now() + (canWake ? 6000 : 4500);
    try {
      return await sendCaptureScreenshot(page, quality, firstTimeout);
    } catch (failure) {
      if (canWake && failure.code === 'CAPTURE_TIMEOUT') {
        const woke = await wakeWindow({ reason: 'capture' }).catch(() => false);
        if (woke && !page.isClosed()) {
          await delay(350);
          const retryBudget = Math.max(1500, deadline - Date.now());
          return await sendCaptureScreenshot(page, quality, retryBudget);
        }
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0 || failure.code === 'CAPTURE_TIMEOUT') throw failure;
      return fallback(remaining);
    }
  }

  async function remoteFrame(endpointKey, threadId, options = {}, resolveTargetPage) {
    const screenshot = options.videoId === undefined;
    if (writing || (screenshot && capturing)) throw issue('远程画面正在更新。', 429);
    if (screenshot) capturing = true;
    const revision = scrollRevision;
    try {
      const video = options.videoId !== undefined ? videoSessions.get(videoKey(endpointKey, options.videoId)) : undefined;
      if (options.videoId !== undefined && (!video || !video.keepAlive?.())) {
        throw issue('WebRTC 画面已关闭。', 410);
      }
      const target = video
        ? { page: video.page, threadId: '' }
        : await resolveTargetPage(threadId, { wake: true });
      if (!target?.page || target.page.isClosed()) {
        throw issue(`未找到可用的 ${label} 窗口。`, 503, { code: 'NO_WINDOW', cdpDisconnected: false });
      }
      const { page } = target;
      let viewport = await page.evaluate(inspectGenericViewport);
      if ((!viewport.width || !viewport.height) && typeof wakeWindow === 'function') {
        const woke = await wakeWindow({ reason: 'viewport' }).catch(() => false);
        if (woke && !page.isClosed()) {
          await delay(400);
          viewport = await page.evaluate(inspectGenericViewport);
        }
      }
      const currentThreadId = viewport.threadId || target.threadId || threadId || '';
      if (!viewport.width || !viewport.height || viewport.width * viewport.height > 16_000_000) {
        throw issue(`${label} 窗口尺寸暂不支持远程显示。`);
      }
      video?.setBackground?.(viewport.hidden);
      const image = video ? undefined : await captureRemoteImage(page, viewport, options.conserveBandwidth ? 65 : 86);
      if (writing) throw issue('远程画面正在更新。', 429);

      const id = rememberFrame(endpointKey, {
        page, url: page.url(), threadId: currentThreadId ?? threadId ?? '',
        width: viewport.width, height: viewport.height,
        videoId: options.videoId, revision
      });
      const layout = video?.nativeLayout ?? remoteViewports.get(page);
      return {
        id,
        image,
        threadId: currentThreadId ?? threadId ?? '',
        layout: layout?.mode ?? 'desktop',
        ...(video ? { targetFps: video.targetFps ?? 60, capture: video.capture } : {}),
        ...(video?.nativeLayout ? {
          capture: 'native',
          layoutWidth: layout.width,
          layoutHeight: layout.height,
          layoutCaptureSize: layout.captureSize,
          fixedNativeLayout: video.fixedNativeLayout
        } : layout ? {
          layoutWidth: layout.width,
          layoutHeight: layout.height
        } : {}),
        width: viewport.width,
        height: viewport.height,
        textFocus: viewport.textFocus,
        textTargets: viewport.textTargets,
        historyPending: viewport.historyPending,
        streamStats: video?.diagnostics?.()
      };
    } finally {
      if (screenshot) capturing = false;
    }
  }

  async function openRemoteVideo(endpointKey, body = {}, authorized, resolveTargetPage) {
    const requestedFps = body.fps === undefined ? 60 : Number(body.fps);
    if (!remoteVideoRates.includes(requestedFps)) throw issue('目标帧率无效。请选择 60、90 或 120 FPS。', 400);
    const offer = typeof body.offer === 'string' ? body.offer : '';
    const media = offer.startsWith('v=0') ? offer.split(/\r?\n(?=m=)/).slice(1) : [];
    const streams = media.filter(section => section.startsWith('m=video '));
    const channels = media.filter(section => /^m=application \d+ (?:UDP|TCP)\/DTLS\/SCTP webrtc-datachannel\r?$/m.test(section));
    if (!offer || offer.length > 65_536 || streams.length !== 1 || !/^a=recvonly\r?$/m.test(streams[0]) ||
        channels.length > 1 || media.length !== 1 + channels.length) {
      throw issue('无效的 WebRTC 连接请求。', 400);
    }

    const layout = remoteLayout(body.viewport ?? body.layout);
    const offscreen = layout?.mode === 'offscreen';
    if (offscreen) {
      throw issue(`${label} 暂不支持离屏竖屏，请使用「跟随浏览器」或「竖屏布局」。`, 422);
    }

    let target = await resolveTargetPage(body.threadId, { wake: true });
    if (!target?.page || target.page.isClosed()) {
      throw issue(`未找到可用的 ${label} 窗口。`, 503, { code: 'NO_WINDOW', cdpDisconnected: false });
    }
    let { page } = target;
    if (typeof wakeWindow === 'function' && !await probeCaptureReady(page, 900)) {
      const woke = await wakeWindow({ reason: 'video' }).catch(() => false);
      if (woke) {
        const wakeDeadline = Date.now() + 2600;
        while (Date.now() < wakeDeadline) {
          await delay(250);
          if (page.isClosed()) {
            target = await resolveTargetPage(body.threadId, { wake: false }).catch(() => null);
            if (!target?.page || target.page.isClosed()) break;
            page = target.page;
          }
          if (await probeCaptureReady(page, 600)) break;
        }
      }
    }
    if (!page || page.isClosed()) {
      throw issue(`未找到可用的 ${label} 窗口。`, 503, { code: 'NO_WINDOW', cdpDisconnected: false });
    }
    const background = await page.evaluate(() => document.hidden).catch(() => false);
    if (!authorized()) throw issue('远程操控授权已失效。', 403);
    if (videoSessions.size >= 2 || [...videoSessions.values()].some(video => video.page === page)) {
      throw issue('这个桌面窗口已在推流。', 409);
    }

    const id = randomUUID();
    const key = videoKey(endpointKey, id);
    const canView = () => authorized() && !page.isClosed() && (!isTargetPage || isTargetPage(page.url()));
    const scroll = channels.length ? ({ frame, x, y, direction, distance }) => {
      const saved = frames.get(endpointKey)?.get(frame);
      if (typeof frame !== 'string' || saved?.videoId !== id) throw issue('画面已过期，请在新画面上操作。', 410);
      return remoteAction(endpointKey, { kind: 'scroll', continuous: true, frame, x, y, direction, distance }, authorized);
    } : undefined;

    const entry = { page, ...(background ? { capture: 'background' } : {}) };
    videoSessions.set(key, entry);

    const hasH264 = /^a=rtpmap:\d+ H264\/90000\r?$/im.test(streams[0]);
    const canCapture = body.compatible !== true && body.preferNative !== false && layout && !background && hasH264;
    if (canCapture && writing && body.requireFps === true && requestedFps > 60) {
      videoSessions.delete(key);
      throw issue('远程画面正在更新，请稍候重试高帧率推流。', 429);
    }

    if (canCapture && !writing && windowsCaptureBinary()) {
      writing = true;
      const previous = remoteViewports.get(page);
      let captureTarget;
      let native;
      try {
        await setRemoteLayout(page, { mode: 'desktop' });
        captureTarget = await locateWindowsCapture(await connect(), page, { offscreen: false });
        if (captureTarget && canView()) {
          const dimensions = await captureTarget.setLayout(layout);
          const { createNativeRemoteVideo } = await import('./native-remote-video.mjs');
          native = createNativeRemoteVideo(page, captureTarget, canView, () => {
            if (entry.nativeLayout) videoSessions.delete(key);
          }, scroll, requestedFps, shellSelector);
          const answer = await native.start(offer, dimensions);
          Object.assign(entry, native, {
            nativeLayout: layout,
            capture: 'native',
            fixedNativeLayout: dimensions.fixedLayout,
            inputScale: dimensions.viewport.inputScale ?? 1,
            targetFps: requestedFps
          });
          return { id, answer, capture: 'native', scrollPipeline: Boolean(scroll) };
        }
      } catch (failure) {
        if (native) await native.close().catch(() => {});
        else if (captureTarget) await captureTarget.restore().catch(() => {});
        console.warn(`${label} 原生画面不可用，切换到兼容采集。`, failure.message);
      } finally {
        if (previous && !entry.nativeLayout) await setRemoteLayout(page, previous).catch(() => {});
        writing = false;
      }
    }

    if (!canView()) {
      videoSessions.delete(key);
      throw issue('远程操控授权已失效。', 403);
    }
    if (body.requireFps === true && requestedFps > 60 && !background) {
      videoSessions.delete(key);
      const status = windowsCaptureBinary() && hasH264 ? 409 : 422;
      throw issue(`当前无法启动 ${requestedFps} FPS 原生推流。请确认 ${label} 窗口未最小化后重试，或在菜单中选择 60 FPS。`, status);
    }

    if (layout) await setRemoteLayout(page, layout).catch(() => {});
    const video = createRemoteVideo(page, id, canView, () => videoSessions.delete(key), scroll, background, shellSelector);
    Object.assign(entry, video, { targetFps: 60, capture: background ? 'background' : 'cdp' });
    try {
      const answer = await video.start(offer);
      return { id, answer, capture: entry.capture, scrollPipeline: Boolean(scroll) };
    } catch (failure) {
      videoSessions.delete(key);
      await video.close?.().catch(() => {});
      await restoreEmulatedViewport(page);
      throw failure;
    }
  }

  async function restoreEmulatedViewport(page) {
    if (!page || page.isClosed() || !remoteViewports.has(page)) return;
    if ([...videoSessions.values()].some(video => video.page === page)) return;
    await setRemoteLayout(page, { mode: 'desktop' }).catch(() => {});
  }

  async function closeRemoteVideo(endpointKey, id) {
    if (!id) return;
    const key = videoKey(endpointKey, id);
    const video = videoSessions.get(key);
    videoSessions.delete(key);
    await video?.close?.();
    await restoreEmulatedViewport(video?.page);
  }

  async function closeRemoteVideos() {
    const active = [...videoSessions.values()];
    videoSessions.clear();
    await Promise.allSettled(active.map(async video => {
      await video.close?.();
      await restoreEmulatedViewport(video.page);
    }));
  }

  async function remoteAction(endpointKey, input = {}, authorized = () => true) {
    const kind = input?.kind;
    const continuous = kind === 'scroll' && input.continuous === true;
    if (writing || (capturing && !continuous)) throw issue(`${label} 正在处理上一条远程操作。`, 429);
    const frameId = input?.frame ?? input?.frameId;
    const frame = frames.get(endpointKey)?.get(frameId);
    if (!frame || frame.page.isClosed() || frame.expires <= Date.now()) {
      throw issue('远程画面已过期，请刷新画面。', 410);
    }
    const video = frame.videoId ? videoSessions.get(videoKey(endpointKey, frame.videoId)) : undefined;
    if (continuous ? !video : frame.revision !== scrollRevision) {
      throw issue('远程画面已过期，请刷新画面。', 410);
    }

    const point = (value, dimension) => Number.isFinite(value) && value >= 0 && value < 1 ? Math.floor(value * dimension) : -1;
    const x = point(input.x, frame.width);
    const y = point(input.y, frame.height);
    const steps = ['tap', 'scroll'].includes(kind) && x >= 0 && y >= 0;
    const text = kind === 'text' && typeof input.text === 'string' && input.text.length > 0 && input.text.length <= 6000;
    const key = kind === 'key' && ['Enter', 'Escape', 'Backspace', 'Tab'].includes(input.key);
    const viewport = kind === 'viewport' && remoteLayout(input);
    if (!steps && !text && !key && !viewport) throw issue('远程操作参数无效。', 400);
    if (kind === 'scroll' && ![-1, 1].includes(input.direction)) throw issue('滚动方向无效。', 400);
    if (kind === 'scroll' && input.distance !== undefined &&
        (!Number.isInteger(input.distance) || input.distance < 1 || input.distance > frame.height)) {
      throw issue('滚动距离无效。', 400);
    }

    writing = true;
    if (!continuous) frames.get(endpointKey)?.clear();
    try {
      const { page, url } = frame;
      if (page.url() !== url) throw issue(`${label} 窗口已切换，请刷新画面。`, 410);
      if (continuous) {
        if (!authorized()) throw issue('远程操控授权已失效。', 403);
        if (!video.keepAlive()) throw issue('WebRTC 画面已关闭。', 410);
        const distance = input.distance ?? Math.min(560, frame.height * 0.75);
        const applied = await video.wheel(
          { x, y, delta: input.direction * distance, width: frame.width, height: frame.height, url },
          () => authorized() && page.url() === url
        );
        if (!applied) throw issue('画面或滑动位置已变化，请刷新画面。', 409);
        scrollRevision++;
        return {};
      }
      const state = await page.evaluate(inspectGenericViewport, { point: steps ? { x, y } : undefined });
      if (state.width !== frame.width || state.height !== frame.height || (text && !state.focus)) {
        throw issue('画面或输入焦点已变化。请刷新画面或先点选文字输入框。', 409);
      }
      if (!authorized()) throw issue('远程操控授权已失效。', 403);
      if (frame.videoId !== undefined && !video?.keepAlive()) throw issue('WebRTC 画面已关闭。', 410);
      if (viewport) {
        if (video?.nativeLayout) return { restartVideo: true };
        if (viewport.mode === 'offscreen') throw issue(`${label} 暂不支持离屏竖屏，请使用「跟随浏览器」或「竖屏布局」。`, 422);
        return await setRemoteLayout(page, viewport);
      }
      const inputScale = video?.inputScale ?? 1;
      if (kind === 'tap') {
        await page.mouse.click(x * inputScale, y * inputScale);
        const after = await page.evaluate(inspectGenericViewport).catch(() => ({ textFocus: '' }));
        return { textFocus: after.textFocus, tappedText: state.textTarget };
      }
      if (kind === 'scroll') {
        const distance = input.distance ?? Math.min(560, frame.height * 0.75);
        await page.mouse.move(x * inputScale, y * inputScale);
        await page.mouse.wheel(0, input.direction * distance * inputScale ** 2);
        return {};
      }
      if (text) {
        await page.keyboard.insertText(input.text);
        return {};
      }
      await page.keyboard.press(input.key);
      return {};
    } finally {
      writing = false;
    }
  }

  return {
    origin,
    connect,
    pages,
    resolveBrowserPid,
    remoteFrame,
    openRemoteVideo,
    closeRemoteVideo,
    closeRemoteVideos,
    remoteAction,
    async close() {
      await closeRemoteVideos();
      const browser = await browserPromise?.catch(() => undefined);
      browserPromise = undefined;
      await browser?.close().catch(() => {});
    }
  };
}
