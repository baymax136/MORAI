import { localizeError, localizeErrorMessage } from './error-text.js';
import { element } from './message.js';
import { monitorRemoteFrames, remoteCaptureMaxSize, remoteVideoRates, startRemoteVideo } from './remote-video.js';

async function sendControlRequest(baseUrl, action, body, signal, keepalive = false) {
  let response;
  try {
    response = await fetch(baseUrl + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal, keepalive
    });
  } catch (error) {
    throw Object.assign(new Error(localizeError(error, '无法连接远程画面，请检查网络后重试。')), { cause: error });
  }
  if (response.ok) return response;
  const result = await response.json().catch(() => ({}));
  throw Object.assign(new Error(localizeErrorMessage(result.error, '无法连接远程画面。')), { status: response.status });
}

function controlButton(text, className, activate, label = text) {
  const button = element('button', text, className);
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.title = label;
  if (activate) button.addEventListener('click', activate);
  return button;
}

function percentSlider(group, label, value, max, onChange) {
  const row = element('label', '', 'remote-percent-setting');
  const readout = element('span');
  readout.setAttribute('aria-hidden', 'true');
  const slider = element('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = String(max);
  slider.step = '1';
  slider.value = String(value);
  function showValue() {
    const percent = slider.value + '%';
    readout.textContent = percent;
    slider.setAttribute('aria-valuetext', percent);
  }
  showValue();
  slider.addEventListener('input', () => {
    showValue();
    onChange(slider.valueAsNumber);
  });
  row.append(element('span', label), slider, readout);
  group.append(row);
  return () => slider.valueAsNumber;
}

function swipeSlider(group, label, baseline, savedStrength, save) {
  const saved = Number.isFinite(savedStrength) ? Math.round(savedStrength * 100 / baseline) : 100;
  const percent = percentSlider(group, label, saved, 300, value => save(value * baseline / 100));
  return () => percent() * baseline / 100;
}

function floatingPosition(box, handle, layer, { visibleWithin, onRelease } = {}) {
  let drag;
  let position;
  function keepVisible() {
    if (!position || box.hidden) return;
    const zoom = Number(getComputedStyle(box).zoom) || 1;
    const { width, height } = box.getBoundingClientRect();
    const bounds = layer.getBoundingClientRect();
    const visible = visibleWithin?.getBoundingClientRect();
    const minY = visible ? Math.max(0, visible.top - bounds.top) : 0;
    const bottom = visible ? Math.min(layer.clientHeight, visible.bottom - bounds.top) : layer.clientHeight;
    const maxX = Math.max(0, layer.clientWidth - width);
    const x = Math.max(0, Math.min(position.x, maxX));
    const y = Math.max(minY, Math.min(position.y, bottom - height));
    box.style.left = x / zoom + 'px';
    box.style.top = y / zoom + 'px';
    box.dataset.positioned = 'true';
  }
  function place(x, y) {
    position = { x, y };
    keepVisible();
  }
  function origin() {
    const bounds = layer.getBoundingClientRect();
    const rect = box.getBoundingClientRect();
    return { x: rect.left - bounds.left, y: rect.top - bounds.top };
  }
  handle.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: origin() };
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    place(drag.origin.x + event.clientX - drag.x, drag.origin.y + event.clientY - drag.y);
  });
  handle.addEventListener('pointerup', event => {
    if (drag?.id === event.pointerId) onRelease?.();
  });
  handle.addEventListener('lostpointercapture', () => { drag = undefined; });
  handle.addEventListener('keydown', event => {
    const offsets = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    const { x, y } = origin();
    place(x + offset[0], y + offset[1]);
    onRelease?.(event.key);
  });
  return { place, keepVisible };
}

function layoutRequest(mode, size) {
  const layout = mode ?? (size.width <= size.height ? 'portrait' : 'landscape');
  if (layout === 'desktop') return { kind: 'viewport', layout };
  const shortSide = Math.min(size.width, size.height);
  const ratio = Math.min(3.2, Math.max(size.width, size.height) / shortSide);
  const portrait = layout !== 'landscape';
  const desired = portrait ? Math.max(480, shortSide * 1.25) : Math.max(600, shortSide);
  const short = Math.floor(Math.min(desired, 2560 / ratio, Math.sqrt(3_000_000 / ratio)));
  const long = Math.floor(short * ratio);
  const width = portrait ? short : long;
  const height = portrait ? long : short;
  const visibleLongSide = mode ? long * Math.min(size.width / width, size.height / height) : Math.max(size.width, size.height);
  const pixels = visibleLongSide * (window.devicePixelRatio || 1);
  // Use stable steps so browser chrome resizing doesn't keep restarting the encoder.
  const captureSize = Math.max(400, Math.min(remoteCaptureMaxSize, Math.ceil(pixels / 64) * 64));
  return { kind: 'viewport', layout, width, height, captureSize };
}

function sameLayout(first, second, tolerance = 0) {
  return first?.layout === second.layout && (second.layout === 'desktop' ||
    Math.abs(first.width - second.width) <= tolerance && Math.abs(first.height - second.height) <= tolerance &&
    first.captureSize === second.captureSize);
}

function frameDiagnostics() {
  const panel = element('details', '', 'remote-frame-info');
  const summary = element('summary', '截图 · — FPS');
  summary.title = '画面帧率和连接诊断';
  const body = element('div', '', 'remote-frame-details');
  const metrics = element('dl');
  const note = element('small');
  body.append(metrics, note);
  panel.append(summary, body);

  let latest = {};
  const fps = value => Number.isFinite(value) ? (value < 10 ? Number(value.toFixed(1)) : Math.round(value)) + ' FPS' : '—';
  const milliseconds = value => Number.isFinite(value) ? Math.round(value) + ' ms' : '—';
  const dropsPerSecond = value => Number.isFinite(value) ? Math.round(value) + ' 帧/秒' : '—';
  function renderDetails(stats) {
    const rows = stats.waitingForVideo ? [['锁定帧率', fps(stats.targetFps)]] : stats.live ? [
      ['画面来源', stats.capture === 'native' ? 'Windows 原生采集 · H.264 硬编' :
        stats.capture === 'background' ? 'CDP 后台兼容采集' : 'CDP 兼容采集'],
      ['视频分辨率', stats.videoSize ?? '—'],
      ['目标帧率', fps(stats.targetFps ?? 60)],
      ['手机刷新率估算', Number.isFinite(stats.refreshHz) ? '≈ ' + Math.round(stats.refreshHz) + ' Hz' : '—'],
      ['桌面抓帧', fps(stats.captureFps)], ['送入编码器', fps(stats.drawFps)], ['桌面编码', fps(stats.encodeFps)],
      ['手机收帧', fps(stats.receivedFps)], ['手机解码', fps(stats.decodedFps)], ['提交合成', fps(stats.displayedFps)],
      ['视频播放丢帧', Number.isFinite(stats.playbackDropped) ?
        stats.playbackDropped + ' 帧' + (stats.playbackDropFps === undefined ? '' : ' · ' + dropsPerSecond(stats.playbackDropFps)) : '—'],
      ['WebRTC 丢帧', dropsPerSecond(stats.rtcDropFps)],
      ['收帧到合成', milliseconds(stats.receiveToPresentMs)], ['网络往返', milliseconds(stats.rtt * 1000)],
      ['网络抖动', milliseconds(stats.jitter * 1000)], ['接收丢包', stats.loss === undefined ? '—' : stats.loss.toFixed(1) + '%'],
      ['滑动通道', stats.scrollTransport ?? '—'], ['滑动确认耗时', milliseconds(stats.scrollMs)]
    ] : [['桌面截图处理', milliseconds(stats.serverMs)], ['截图到达并解码', milliseconds(stats.totalMs)]];
    const limitation = { cpu: '算力', bandwidth: '带宽', other: '其他' }[stats.limitation];
    if (limitation) rows.push(['编码限速', limitation]);
    const values = rows.flat();
    values.forEach((value, index) => {
      const field = metrics.children[index];
      if (!field) metrics.append(element(index % 2 ? 'dd' : 'dt', value));
      else if (field.textContent !== value) field.textContent = value;
    });
    while (metrics.childElementCount > values.length) metrics.lastElementChild.remove();
    const hint = stats.live ? '持续滑动时读数。手机刷新率由浏览器绘制节奏估算。' : '建议持续滑动时读数。静止画面通常帧率较低。';
    if (note.textContent !== hint) note.textContent = hint;
  }
  function render(stats) {
    latest = stats;
    const title = stats.waitingForVideo ? 'WebRTC · — FPS' :
      `${stats.live ? 'WebRTC' : '截图'} · ${stats.displayedFps === undefined ? '— FPS' : fps(stats.displayedFps)}`;
    if (summary.textContent !== title) summary.textContent = title;
    if (panel.open) renderDetails(stats);
  }
  panel.addEventListener('toggle', () => { if (panel.open) renderDetails(latest); });
  return { panel, render };
}

export function showRemoteControl({
  content, sheet, threadId, openSettings, openThread, preferredFps, saveFps, preferredMode, saveMode,
  preferredOffscreen, saveOffscreen, nativeCaptureAvailable = true, swipeSettings = {}, saveSwipeSetting, buttonTransparency = 25,
  saveButtonTransparency, showFrameRate = true, controlBase = '/api/control/', agentLabel = 'Codex'
}) {
  const controlRequest = (action, body, signal, keepalive = false) => sendControlRequest(controlBase, action, body, signal, keepalive);
  const panel = element('section', '', 'remote-control');
  const startOffscreen = nativeCaptureAvailable && preferredOffscreen;
  const videoRates = nativeCaptureAvailable ? remoteVideoRates : remoteVideoRates.filter(rate => rate <= 60);
  panel.toggleAttribute('data-fit-browser', !startOffscreen);
  const display = element('div', '', 'remote-display');
  const viewport = element('div', '', 'remote-viewport');
  const video = element('video');
  video.setAttribute('aria-label', `${agentLabel} 实时画面`);
  video.muted = true;
  video.playsInline = true;
  video.hidden = true;
  const image = element('img');
  image.alt = `${agentLabel} 远程画面`;
  image.hidden = true;
  image.draggable = false;
  const tapFeedback = element('span', '', 'remote-tap-feedback');
  tapFeedback.setAttribute('aria-hidden', 'true');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let tapAnimation;
  viewport.append(video, image, tapFeedback);
  const overlay = element('div', '', 'remote-overlays');
  const status = element('p', `正在读取 ${agentLabel} 画面…`, 'remote-status');
  status.setAttribute('role', 'status');
  const historyHint = controlButton('桌面加载较慢 · 查看已保存历史', 'action-button remote-status remote-history-hint',
    () => void openVisibleThread(historyHint, true));
  historyHint.hidden = true;

  const toolbar = element('div', '', 'remote-floating remote-toolbar');
  const toolbarHead = element('div', '', 'remote-floating-head');
  const toolbarHandle = controlButton('⠿', 'remote-grip', null, '拖动操作菜单');
  const actions = element('div', '', 'remote-actions');
  const transport = element('span', '截图', 'remote-transport');
  const transportDetail = element('small', '', 'remote-transport-detail');
  transportDetail.setAttribute('role', 'status');
  transportDetail.hidden = true;
  actions.append(transport);
  actions.id = 'remote-actions';
  actions.hidden = true;
  const menu = controlButton('关闭菜单', 'action-button remote-menu-toggle', () => toggleMenu(false));
  menu.dataset.backButton = '';
  menu.setAttribute('aria-controls', actions.id);
  menu.setAttribute('aria-expanded', 'true');
  const close = controlButton('×', 'action-button remote-close', () => sheet.close(), '关闭远程画面');
  toolbarHead.append(toolbarHandle, menu, close);
  toolbar.append(toolbarHead, actions);
  const edgeTab = controlButton('‹', 'action-button remote-edge-tab', () => toggleMenu(true), '展开远程菜单');
  edgeTab.setAttribute('aria-controls', actions.id);
  edgeTab.setAttribute('aria-expanded', 'false');
  edgeTab.dataset.side = 'right';
  toolbar.hidden = true;
  let edgeTop = 0;

  const form = element('form', '', 'remote-input');
  form.id = 'remote-text-panel';
  form.hidden = true;
  const input = element('textarea');
  input.setAttribute('aria-label', '远程输入文字');
  input.placeholder = '先在画面中点选桌面输入框';
  input.rows = 1;
  input.maxLength = 6000;
  const inputHandle = controlButton('⠿', 'remote-grip remote-input-grip', null, '拖动远程输入框');
  const insert = element('button', '填入', 'action-button');
  insert.type = 'submit';
  insert.setAttribute('aria-label', '输入到桌面');
  insert.disabled = true;
  const frameActions = [insert];
  form.append(inputHandle, input, insert);
  overlay.append(toolbar, edgeTab, form, status, historyHint);
  display.append(viewport, overlay);
  const diagnostics = showFrameRate ? frameDiagnostics() : undefined;
  panel.append(display);
  if (diagnostics) panel.append(diagnostics.panel);
  content.append(panel);

  const controller = new AbortController();
  const frameMonitor = diagnostics && monitorRemoteFrames(video, stats => {
    diagnostics.render(!stats.live && mode === 'video' ? { waitingForVideo: true, targetFps } : stats);
  }, controller.signal, diagnostics.panel);
  const visualViewport = window.visualViewport;
  const toolbarPosition = floatingPosition(toolbar, toolbarHandle, overlay, { visibleWithin: panel, onRelease: dockAtEdge });
  const inputPosition = floatingPosition(form, inputHandle, overlay, { visibleWithin: panel });
  const resize = new ResizeObserver(() => {
    positionMenu();
    inputPosition.keepVisible();
    if (!form.hidden && composerWidth !== form.clientWidth) sizeComposer();
  });
  for (const target of [overlay, toolbar, actions, form]) resize.observe(target);

  let frame;
  let frameRefresh;
  let controlsReady = false;
  let scrollFrame;
  let videoId;
  let videoLink;
  let videoRelease;
  let mode = preferredMode === 'video' || preferredMode === 'screenshots' && !startOffscreen ? preferredMode : 'auto';
  let targetFps = videoRates.includes(preferredFps) ? preferredFps : 60;
  let reconnectTimer;
  let reconnectDelay = 1000;
  let videoFailures = 0;
  let videoReadyAt;
  let activeFps;
  let showingVideo = false;
  let captureSource;
  let startupPreview;
  let videoMismatchSince;
  let frameWidth;
  let frameHeight;
  let visibleThread;
  let historyPendingSince;
  let layoutMode = startOffscreen ? 'offscreen' : undefined;
  let currentLayout = 'desktop';
  let layoutWidth;
  let layoutHeight;
  let layoutCaptureSize;
  let desiredLayout;
  let pendingLayout;
  let captureLayoutTimer;
  let initialLayoutTimer;
  let layoutAttempt;
  let layoutTimer;
  let restingViewport;
  let keyboardRaised = false;
  let viewportSettleTimer;
  let textFocus = '';
  let composerWidth;
  let imageUrl;
  let conserveUntil = 0;
  let waiting = false;
  let timer;
  let lastPoint = { x: 0.5, y: 0.5 };
  let swipe;
  let suppressClick = false;
  let momentum;
  let pendingScroll;
  let wheelBusy = 0;
  let httpWheelBusy = false;
  const connected = () => sheet.open && panel.isConnected && !controller.signal.aborted;
  const viewKey = () => [visibleThread, currentLayout, frameWidth, frameHeight].join('/');

  function toggleMenu(open) {
    const focusInside = toolbar.contains(document.activeElement);
    actions.hidden = !open;
    toolbar.hidden = !open;
    edgeTab.hidden = open;
    edgeTab.setAttribute('aria-expanded', String(open));
    positionMenu();
    if (open) menu.focus({ preventScroll: true });
    else if (focusInside) edgeTab.focus({ preventScroll: true });
  }

  function positionMenu() {
    const bounds = overlay.getBoundingClientRect();
    const visible = panel.getBoundingClientRect();
    const start = Math.max(0, visible.top - bounds.top);
    const end = Math.min(bounds.height, visible.bottom - bounds.top);
    if (toolbar.hidden) {
      edgeTab.style.top = Math.max(start, Math.min(edgeTop, end - edgeTab.offsetHeight)) + 'px';
    } else {
      const availableHeight = Math.max(0, end - start - 1);
      const height = availableHeight + 'px';
      if (toolbar.style.getPropertyValue('--remote-menu-height') !== height) toolbar.style.setProperty('--remote-menu-height', height);
      const naturalHeight = toolbar.offsetHeight - actions.offsetHeight + actions.scrollHeight;
      // Preserve the page zoom when there is room. Only scroll in unusually short viewports.
      const fit = String(Math.max(0.65, availableHeight / Math.max(1, naturalHeight)));
      if (toolbar.style.getPropertyValue('--remote-menu-fit') !== fit) toolbar.style.setProperty('--remote-menu-fit', fit);
      toolbarPosition.place(edgeTab.dataset.side === 'left' ? 0 : overlay.clientWidth, edgeTop);
    }
  }

  function dockAtEdge(key) {
    const box = toolbar.getBoundingClientRect();
    const bounds = overlay.getBoundingClientRect();
    edgeTop = box.top - bounds.top;
    const left = key === 'ArrowLeft' || key !== 'ArrowRight' && box.left + box.width / 2 < bounds.left + bounds.width / 2;
    edgeTab.dataset.side = left ? 'left' : 'right';
    edgeTab.textContent = left ? '›' : '‹';
    positionMenu();
  }

  function sizeComposer() {
    if (form.hidden) return;
    composerWidth = form.clientWidth;
    input.style.height = 'auto';
    input.style.height = input.scrollHeight + 'px';
  }

  function toggleInput(open) {
    if (open === !form.hidden) return;
    form.hidden = !open;
    textAction.setAttribute('aria-expanded', String(open));
    const label = open ? '收起输入框' : '输入文字';
    textAction.textContent = label;
    textAction.title = label;
    textAction.setAttribute('aria-label', label);
    if (open) {
      toggleMenu(false);
      sizeComposer();
    }
  }

  function updateInputFocus(focus) {
    textFocus = focus;
    input.placeholder = focus ? '输入要发送到桌面的文字' : '先在画面中点选桌面输入框';
    updateFrameActions();
  }

  function action(group, label, activate, needsFrame = false) {
    const button = controlButton(label, 'action-button', activate);
    if (needsFrame) {
      button.disabled = true;
      frameActions.push(button);
    }
    group.append(button);
    return button;
  }

  function updateFrameActions() {
    for (const button of frameActions) {
      const disabled = !controlsReady || button === insert && !textFocus;
      if (button.disabled !== disabled) button.disabled = disabled;
    }
  }

  function queueLayout() {
    clearTimeout(layoutTimer);
    if (!connected() || !frame || !desiredLayout || pendingLayout || keyboardRaised || (visualViewport?.scale ?? 1) > 1.01 ||
        videoRelease || (videoLink && !showingVideo)) return;
    const request = desiredLayout;
    const key = JSON.stringify(request);
    const alreadyApplied = currentLayout === request.layout &&
      (request.layout === 'desktop' || layoutWidth === request.width && layoutHeight === request.height &&
        (!showingVideo || captureSource !== 'native' || layoutCaptureSize === undefined || layoutCaptureSize === request.captureSize));
    if (alreadyApplied || layoutAttempt?.key === key && (layoutAttempt.complete || layoutAttempt.count >= 2)) return;
    layoutTimer = setTimeout(async () => {
      if (!frame || waiting || !connected()) return;
      const attempt = layoutAttempt?.key === key ? layoutAttempt : { key, count: 0 };
      attempt.count++;
      layoutAttempt = attempt;
      attempt.complete = Boolean(await apply(request));
    }, 220);
  }

  function clearPendingLayout() {
    clearTimeout(captureLayoutTimer);
    clearTimeout(initialLayoutTimer);
    initialLayoutTimer = undefined;
    pendingLayout = undefined;
  }

  function commitLayout(request) {
    const initial = !desiredLayout;
    clearPendingLayout();
    desiredLayout = request;
    if (initial) tryVideo();
    queueLayout();
  }

  function settleCaptureLayout(request) {
    if (sameLayout(desiredLayout, request, 16)) {
      clearPendingLayout();
      queueLayout();
      return;
    }
    if (sameLayout(pendingLayout, request)) return;
    pendingLayout = request;
    clearTimeout(layoutTimer);
    clearTimeout(captureLayoutTimer);
    // The canvas follows the visible viewport immediately. Windows capture only follows settled sizes.
    const commit = () => { if (connected() && pendingLayout) commitLayout(pendingLayout); };
    captureLayoutTimer = setTimeout(commit, 360);
    if (!desiredLayout && !initialLayoutTimer) initialLayoutTimer = setTimeout(commit, 800);
  }

  function chooseLayout(next) {
    const offscreenChanged = (layoutMode === 'offscreen') !== (next === 'offscreen');
    layoutMode = next;
    panel.toggleAttribute('data-fit-browser', next === undefined);
    renderLayoutSelection();
    layoutAttempt = undefined;
    toggleMenu(false);
    if (offscreenChanged) {
      saveOffscreen?.(next === 'offscreen');
      if (mode === 'screenshots') mode = 'auto';
      reconnectDelay = 1000;
      videoFailures = 0;
      clearPendingLayout();
      if (restingViewport) desiredLayout = layoutRequest(next, restingViewport);
      restartVideo();
    } else if (restingViewport) commitLayout(layoutRequest(next, restingViewport));
  }

  function renderLayoutSelection() {
    for (const [mode, button] of layoutActions) button.setAttribute('aria-pressed', String(mode === layoutMode));
  }

  function positionKeyboard(raised, height) {
    if (raised !== keyboardRaised) {
      keyboardRaised = raised;
      display.toggleAttribute('data-keyboard', raised);
      if (raised) display.style.setProperty('--remote-display-height', restingViewport.height + 'px');
      else {
        display.style.removeProperty('--remote-display-height');
        display.style.removeProperty('--remote-keyboard-rise');
      }
    }
    if (raised) display.style.setProperty('--remote-keyboard-rise', Math.max(0, restingViewport.height - height) + 'px');
  }

  function syncViewport(settled = false) {
    if (!connected()) return cleanup();
    const { width, height: visualHeight, offsetLeft = 0, offsetTop = 0 } = visualViewport ?? {
      width: window.innerWidth, height: window.innerHeight
    };
    const height = Math.min(visualHeight, window.innerHeight);
    if (!(width > 0 && height > 0)) return;
    const zoomed = (visualViewport?.scale ?? 1) > 1.01;
    const heightDrop = restingViewport ? restingViewport.height - height : 0;
    const sameWidth = restingViewport && Math.abs(width - restingViewport.width) <= 2;
    const inputFocused = document.activeElement === input;
    const raised = zoomed ? keyboardRaised : navigator.maxTouchPoints > 0 && sameWidth && heightDrop > 2 &&
      (heightDrop > 72 && (inputFocused || keyboardRaised) || keyboardRaised && settled !== true);
    // Keep the full canvas and move it with the composer while the keyboard is shown.
    positionKeyboard(Boolean(raised), height);
    sheet.style.setProperty('--remote-view-width', width + 'px');
    sheet.style.setProperty('--remote-view-height', height + 'px');
    sheet.style.setProperty('--remote-view-left', offsetLeft + 'px');
    sheet.style.setProperty('--remote-view-top', offsetTop + 'px');
    inputPosition.keepVisible();
    positionMenu();
    if (!zoomed && !raised) restingViewport = { width, height };
    if (!form.hidden && composerWidth !== form.clientWidth) sizeComposer();
    if (zoomed || raised) {
      clearPendingLayout();
      clearTimeout(layoutTimer);
      if (raised && heightDrop <= 72 && settled !== true) syncAfterKeyboardTransition();
      return;
    }
    settleCaptureLayout(layoutRequest(layoutMode, restingViewport));
  }

  function syncAfterKeyboardTransition() {
    clearTimeout(viewportSettleTimer);
    viewportSettleTimer = setTimeout(() => syncViewport(true), 350);
  }

  function syncFullscreen() {
    if (fullscreen) {
      const label = document.fullscreenElement === panel ? '退出全屏' : '浏览器全屏';
      fullscreen.textContent = label;
      fullscreen.title = label;
      fullscreen.setAttribute('aria-label', label);
    }
    syncViewport();
  }

  async function toggleFullscreen() {
    if (document.fullscreenElement === panel) await document.exitFullscreen();
    else if (!document.fullscreenElement) await panel.requestFullscreen();
  }

  function cleanup() {
    if (controller.signal.aborted) return;
    controller.abort();
    stopMomentum();
    tapAnimation?.cancel();
    videoLink?.close();
    clearTimeout(reconnectTimer);
    clearTimeout(timer);
    clearTimeout(layoutTimer);
    clearPendingLayout();
    clearTimeout(viewportSettleTimer);
    resize.disconnect();
    visualViewport?.removeEventListener('resize', syncViewport);
    visualViewport?.removeEventListener('scroll', syncViewport);
    window.removeEventListener('resize', syncViewport);
    window.removeEventListener('pagehide', cleanup);
    document.removeEventListener('fullscreenchange', syncFullscreen);
    document.removeEventListener('visibilitychange', resume);
    sheet.removeEventListener('close', cleanup);
    if (document.fullscreenElement === panel) void document.exitFullscreen().catch(() => {});
    if (sheet.contains(panel) || !sheet.querySelector('.remote-control')) {
      for (const property of ['width', 'height', 'left', 'top']) sheet.style.removeProperty('--remote-view-' + property);
    }
    if (imageUrl) URL.revokeObjectURL(imageUrl);
  }

  function resume() {
    if (document.hidden) stopMomentum();
    else {
      if (reconnectTimer || !videoFailures) tryVideo();
      void refresh();
    }
  }

  function renderTransport(detail = '') {
    transport.textContent = layoutMode === 'offscreen' ? 'WebRTC · 离屏竖屏' :
      showingVideo && captureSource === 'background' ? 'WebRTC · 后台兼容' :
      mode === 'video' ? `WebRTC · 锁定 ${targetFps} FPS` :
      showingVideo ? (captureSource === 'native' ? 'WebRTC · Windows 原生采集' : 'WebRTC 实时画面') : '截图模式';
    autoAction.setAttribute('aria-pressed', String(mode === 'auto'));
    screenshotAction.setAttribute('aria-pressed', String(mode === 'screenshots'));
    screenshotAction.disabled = layoutMode === 'offscreen';
    updateVideoActions();
    transportDetail.textContent = detail;
    transportDetail.hidden = !detail;
    if (!showingVideo) diagnostics?.render({ waitingForVideo: mode === 'video', targetFps });
  }

  function renderVideoStatus(message) {
    status.textContent = imageUrl && layoutMode !== 'offscreen' ? `截图预览 · ${message}` : message;
  }

  function updateVideoActions() {
    const updating = Boolean(videoRelease || (videoLink && !showingVideo));
    for (const [rate, button] of rateActions) {
      button.disabled = updating;
      button.setAttribute('aria-pressed', String(mode === 'video' && rate === targetFps));
    }
  }

  function chooseFrameRate(rate) {
    if (targetFps === rate && mode === 'video' && activeFps === rate) return;
    targetFps = rate;
    saveFps?.(rate);
    selectMode('video');
  }

  function selectMode(next) {
    if (mode === next && videoLink && !showingVideo) return;
    mode = next;
    saveMode?.(mode);
    reconnectDelay = 1000;
    videoFailures = 0;
    if (mode === 'screenshots') {
      resetVideo();
      renderTransport();
      status.textContent = `正在读取 ${agentLabel} 截图…`;
      void refresh();
    } else if (showingVideo && (mode === 'auto' || activeFps === targetFps)) {
      renderTransport();
    } else restartVideo();
  }

  function resetVideo() {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    stopMomentum();
    const release = videoLink?.close();
    videoLink = undefined;
    if (release) {
      videoRelease = release;
      void release.then(() => {
        if (videoRelease !== release) return;
        videoRelease = undefined;
        updateVideoActions();
      });
    }
    frame = undefined;
    scrollFrame = undefined;
    controlsReady = false;
    updateFrameActions();
    showingVideo = false;
    panel.removeAttribute('data-fast-video');
    panel.removeAttribute('data-fixed-native-layout');
    captureSource = undefined;
    activeFps = undefined;
    videoReadyAt = undefined;
    videoId = undefined;
    videoMismatchSince = undefined;
    image.hidden = layoutMode === 'offscreen' || !imageUrl;
    frameMonitor?.useScreenshots();
  }

  function restartVideo(compatible = false) {
    resetVideo();
    renderTransport('正在建立 WebRTC 连接…');
    if (mode === 'video' || layoutMode === 'offscreen') renderVideoStatus('正在建立 WebRTC 连接…');
    else if (!waiting) void refresh();
    void Promise.resolve(videoRelease).then(() => tryVideo(compatible));
  }

  function videoFailed(reason, capture, errorStatus) {
    const requireFps = mode === 'video' && targetFps > 60;
    const offscreen = layoutMode === 'offscreen';
    const retry = ![400, 401, 403, 422].includes(errorStatus);
    if (videoReadyAt !== undefined && performance.now() - videoReadyAt >= 5000) {
      videoFailures = 0;
      reconnectDelay = 1000;
    }
    videoFailures++;
    if (retry && capture === 'native' && !requireFps && !offscreen) {
      restartVideo(true);
      return;
    }
    resetVideo();
    const reconnect = retry && (mode !== 'video' && !offscreen || videoFailures < 3);
    const message = reconnect ? reason + ' 正在重连…' :
      retry ? reason + ' 可在菜单中点「刷新画面」重试。' : reason;
    renderTransport(message);
    if (mode === 'video' || offscreen) renderVideoStatus(message);
    else if (!waiting) void refresh();
    if (errorStatus === 403) {
      settings.hidden = false;
      toggleMenu(true);
    }
    if (reconnect) {
      reconnectTimer = setTimeout(() => {
        const pending = reconnectTimer;
        void Promise.resolve(videoRelease).then(() => {
          if (reconnectTimer === pending) tryVideo();
        });
      }, reconnectDelay);
      reconnectDelay = Math.min(8000, reconnectDelay * 2);
    }
  }

  function tryVideo(compatible = false) {
    if (mode === 'screenshots' || !desiredLayout || videoLink || videoRelease || !connected() || document.hidden) return;
    if (startupPreview) {
      void startupPreview.then(() => tryVideo(compatible));
      return;
    }
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    videoLink = startRemoteVideo(video, {
      request: controlRequest, threadId, compatible, fps: targetFps,
      requireFps: mode === 'video' && targetFps > 60,
      viewport: desiredLayout,
      ready(id, capture) {
        if (!connected()) return cleanup();
        videoId = id;
        captureSource = capture;
        if (!waiting) void refresh();
      },
      failed: videoFailed
    });
    const message = videoLink ? '正在建立 WebRTC 连接…' : '当前浏览器无法建立 WebRTC 连接。';
    renderTransport(message);
    if (mode === 'video' || layoutMode === 'offscreen') renderVideoStatus(message);
    else if (!videoLink) void refresh();
  }

  function refresh(preview = false) {
    clearTimeout(timer);
    if (!connected()) return cleanup();
    if (frameRefresh) return frameRefresh;
    if (waiting || layoutMode === 'offscreen' && !videoId || !preview && mode === 'video' && !videoId) return;
    waiting = true;
    frameRefresh = readFrame(preview).finally(() => { frameRefresh = undefined; });
    return frameRefresh;
  }

  async function readFrame(preview) {
    let poll = true;
    let receivedFrame = false;
    const requestedVideo = videoId;
    try {
      const conserveBandwidth = preview || performance.now() < conserveUntil;
      const requestedAt = performance.now();
      const signal = preview && AbortSignal.any && AbortSignal.timeout
        ? AbortSignal.any([controller.signal, AbortSignal.timeout(1200)]) : controller.signal;
      const response = await controlRequest('frame', { threadId, conserveBandwidth, videoId: requestedVideo }, signal);
      let metadata;
      if (requestedVideo) {
        metadata = await response.json();
        if (!connected()) return cleanup();
        if (requestedVideo !== videoId) return;
        video.style.setProperty('--remote-frame-ratio', video.videoWidth / video.videoHeight);
      } else {
        const transferStarted = performance.now();
        const blob = await response.blob();
        if (!conserveBandwidth && performance.now() - transferStarted > 100) conserveUntil = performance.now() + 15000;
        if (!connected()) return cleanup();
        if (videoId || !preview && mode === 'video') return;
        const next = URL.createObjectURL(blob);
        const previous = imageUrl;
        image.src = next;
        try { await image.decode(); }
        catch (error) {
          URL.revokeObjectURL(next);
          if (previous) image.src = previous;
          throw error;
        }
        if (!connected()) {
          URL.revokeObjectURL(next);
          return cleanup();
        }
        imageUrl = next;
        if (previous) URL.revokeObjectURL(previous);
        if (videoId || !preview && mode === 'video') return;
        image.style.setProperty('--remote-frame-ratio', image.naturalWidth / image.naturalHeight);
        if (preview && mode !== 'screenshots') {
          image.hidden = false;
          renderVideoStatus('正在建立 WebRTC 连接…');
          return;
        }
        const serverMs = response.headers.get('x-morai-frame-ms');
        frameMonitor?.screenshot(serverMs === null ? undefined : Number(serverMs), performance.now() - requestedAt);
        const [width, height] = (response.headers.get('x-morai-viewport') ?? '').split('x').map(Number);
        metadata = {
          id: response.headers.get('x-morai-frame'), width: width || image.naturalWidth, height: height || image.naturalHeight,
          threadId: response.headers.get('x-morai-thread'), layout: response.headers.get('x-morai-layout'),
          textFocus: response.headers.get('x-morai-text-focus'),
          historyPending: response.headers.get('x-morai-history-pending') === '1'
        };
      }
      if (!metadata.id) throw new Error('未收到完整的远程画面。');
      frameWidth = metadata.width;
      frameHeight = metadata.height;
      const fitted = !requestedVideo || Math.abs(video.videoWidth / video.videoHeight - frameWidth / frameHeight) < 0.02;
      videoMismatchSince = fitted ? undefined : videoMismatchSince ?? performance.now();
      if (!fitted && performance.now() - videoMismatchSince > 3000) throw new Error('实时画面尺寸暂未同步。');
      if (requestedVideo && fitted && !showingVideo) {
        captureSource = metadata.capture;
        activeFps = metadata.targetFps ?? 60;
        if (mode === 'video' && activeFps !== targetFps && captureSource !== 'background') {
          videoFailed(`桌面未提供 ${targetFps} FPS 推流。`, undefined, 422);
          return;
        }
        showingVideo = true;
        videoReadyAt = performance.now();
        panel.toggleAttribute('data-fast-video', activeFps > 60);
        panel.toggleAttribute('data-fixed-native-layout', metadata.fixedNativeLayout === true);
        renderTransport(captureSource === 'background' ? `后台兼容推流最高 ${activeFps} FPS。` :
          activeFps !== targetFps ? '当前使用兼容推流，目标 60 FPS。' : '');
      }
      if (showingVideo) {
        frameMonitor?.video(videoLink?.stats, metadata.streamStats ?
          { ...metadata.streamStats, capture: metadata.capture, targetFps: activeFps } : undefined);
      }
      scrollFrame = fitted && requestedVideo ? metadata.id : undefined;
      frame = fitted && !(requestedVideo && (wheelBusy || swipe?.scrolling || momentum || pendingScroll)) ? metadata.id : undefined;
      if (fitted) controlsReady = true;
      if (visibleThread !== metadata.threadId || !metadata.historyPending) historyPendingSince = undefined;
      visibleThread = metadata.threadId;
      if (metadata.historyPending) historyPendingSince ??= performance.now();
      historyHint.hidden = !visibleThread || historyPendingSince === undefined || performance.now() - historyPendingSince < 1200;
      currentLayout = metadata.layout ?? 'desktop';
      layoutWidth = metadata.layoutWidth ?? frameWidth;
      layoutHeight = metadata.layoutHeight ?? frameHeight;
      layoutCaptureSize = metadata.layoutCaptureSize;
      image.hidden = showingVideo || !imageUrl;
      updateInputFocus(metadata.textFocus ?? '');
      settings.hidden = true;
      returnToThread.hidden = !visibleThread;
      savedHistory.hidden = !visibleThread;
      status.textContent = threadId && visibleThread !== threadId ?
        `画面当前显示的是其他会话，可以从 ${agentLabel} 侧栏切换。` : '';
      receivedFrame = true;
    } catch (error) {
      if (!connected() || requestedVideo !== videoId || !requestedVideo && mode === 'video' || preview && mode !== 'screenshots') return;
      if (requestedVideo && error.status === 429 && (wheelBusy || swipe?.scrolling || momentum)) return;
      if (requestedVideo && ![409, 429].includes(error.status)) {
        videoFailed(localizeError(error, '远程视频连接异常。'), captureSource, error.status);
        return;
      }
      status.textContent = localizeError(error, '读取远程画面失败。');
      settings.hidden = error.status !== 403;
      if (error.status === 403) toggleMenu(true);
      if (!requestedVideo && [403, 503].includes(error.status)) {
        controlsReady = false;
        frame = undefined;
        poll = false;
      }
    } finally {
      waiting = false;
      updateFrameActions();
      const pollFrame = preview ? mode === 'screenshots' : videoId || mode !== 'video';
      if ((poll || requestedVideo !== videoId) && connected() && !document.hidden && pollFrame) {
        const delay = videoId ? (scrollFrame ? 550 : 140) : 1700;
        timer = setTimeout(refresh, requestedVideo !== videoId ? 0 : delay);
        queueLayout();
        if (receivedFrame) flushScroll();
      }
    }
  }

  async function apply(operation) {
    if (!frame || !connected()) return false;
    const target = viewKey();
    const currentVideo = videoId;
    const current = frame;
    if (frameRefresh) await frameRefresh;
    if (!frame || waiting || !connected() || target !== viewKey() || currentVideo !== videoId) return false;
    frame = undefined;
    scrollFrame = undefined;
    waiting = true;
    updateFrameActions();
    clearTimeout(timer);
    try {
      const response = await controlRequest('action', { ...operation, frame: current }, controller.signal);
      const result = await response.json();
      if (result.restartVideo && mode !== 'screenshots') restartVideo();
      return result;
    } catch (error) {
      if (!connected()) return false;
      status.textContent = localizeError(error, '远程操作执行失败。');
      settings.hidden = error.status !== 403;
      if (error.status === 403) toggleMenu(true);
      return false;
    } finally {
      waiting = false;
      updateFrameActions();
      const delay = videoId ? 0 : operation.kind === 'scroll' ? 45 : 90;
      if (connected()) timer = setTimeout(refresh, delay);
    }
  }

  function imagePoint(event, bounds) {
    return { x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height };
  }

  function refreshAfterScroll() {
    if (showingVideo && !swipe?.scrolling && !momentum && !pendingScroll && !wheelBusy && !frame && !waiting && connected()) void refresh();
  }

  function flushScroll() {
    if (!pendingScroll || !connected()) return;
    const live = showingVideo && videoId;
    if (live ? !scrollFrame || httpWheelBusy : !frame || waiting) return;
    const { gesture: { point, view }, drag, dragUntil, inertia, inertiaUntil } = pendingScroll;
    const now = performance.now();
    const delta = Math.max(-frameHeight, Math.min(frameHeight,
      (now <= dragUntil ? drag : 0) + (now <= inertiaUntil ? inertia : 0)));
    if (view !== viewKey() || !delta) {
      pendingScroll = undefined;
      return refreshAfterScroll();
    }
    const operation = { kind: 'scroll', direction: Math.sign(delta), distance: Math.abs(delta), ...point };
    if (!live) {
      pendingScroll = undefined;
      lastPoint = point;
      return void apply(operation);
    }

    const current = scrollFrame;
    const sentAt = performance.now();
    const input = { ...operation, frame: current, continuous: true };
    const direct = videoLink?.scroll?.(input);
    if (direct === null || !direct && wheelBusy) return;
    pendingScroll = undefined;
    lastPoint = point;
    wheelBusy++;
    httpWheelBusy = !direct;
    if (frame) {
      frame = undefined;
      updateFrameActions();
    }
    void (direct ?? controlRequest('action', input, controller.signal)).then(() => {
      frameMonitor?.scroll(performance.now() - sentAt, direct ? 'WebRTC' : 'HTTP');
    }).catch(error => {
      if (error.status !== 429 && !(direct && error.status === 503) && scrollFrame === current) scrollFrame = undefined;
    }).finally(() => {
      wheelBusy--;
      if (!direct) httpWheelBusy = false;
      if (!connected()) return;
      if (pendingScroll && scrollFrame) flushScroll();
      else if (!scrollFrame && !waiting && showingVideo) void refresh();
      else refreshAfterScroll();
    });
  }

  function queueScroll(gesture, delta, inertial = false) {
    if (!delta || gesture.view !== viewKey()) return;
    if (pendingScroll?.gesture !== gesture) pendingScroll = { gesture, drag: 0, inertia: 0 };
    const now = performance.now();
    if (inertial) {
      const limit = Math.max(1, Math.round(frameHeight * 0.3));
      const queued = now <= pendingScroll.inertiaUntil ? pendingScroll.inertia : 0;
      pendingScroll.inertia = Math.max(-limit, Math.min(limit, queued + delta));
      pendingScroll.inertiaUntil = now + 170;
    } else {
      const queued = now <= pendingScroll.dragUntil ? pendingScroll.drag : 0;
      pendingScroll.drag = Math.max(-frameHeight, Math.min(frameHeight, queued + delta));
      pendingScroll.dragUntil = now + 2000;
    }
    flushScroll();
  }

  function stopMomentum() {
    const active = Boolean(momentum || pendingScroll?.inertia && performance.now() <= pendingScroll.inertiaUntil);
    if (momentum) cancelAnimationFrame(momentum.animation);
    momentum = undefined;
    if (pendingScroll?.inertia) {
      pendingScroll.inertia = 0;
      if (!pendingScroll.drag) pendingScroll = undefined;
    }
    return active;
  }

  const velocityWindow = 90;
  const swipeGain = 1.12;
  function recordSwipe(gesture, event) {
    const { samples } = gesture;
    const last = samples.at(-1);
    if (event.clientY === last.y) return;
    const previous = samples.at(-2);
    if (previous && Math.abs(event.clientY - last.y) >= 2 &&
        Math.sign(event.clientY - last.y) !== Math.sign(last.y - previous.y)) {
      samples.splice(0, samples.length - 1);
    }
    samples.push({ y: event.clientY, time: event.timeStamp });
    while (samples.length > 2 && samples[1].time < event.timeStamp - velocityWindow) samples.shift();
  }

  function advanceMomentum(now) {
    const state = momentum;
    if (!state) return;
    if (!connected() || document.hidden || state.gesture.view !== viewKey() || now - state.lastFrame > 170) {
      stopMomentum();
      return refreshAfterScroll();
    }
    const progress = Math.min(1, Math.max(0, now - state.startedAt) / state.duration);
    const position = Math.trunc(state.distance * (1 - (1 - progress) ** 3));
    queueScroll(state.gesture, position - state.position, true);
    state.position = position;
    state.lastFrame = now;
    if (progress === 1) {
      momentum = undefined;
      return refreshAfterScroll();
    }
    state.animation = requestAnimationFrame(advanceMomentum);
  }

  function startMomentum(gesture, event) {
    if (!gesture.inertia) return;
    recordSwipe(gesture, event);
    if (gesture.samples.length < 2 || event.timeStamp - gesture.samples.at(-1).time > 72) return;
    const first = gesture.samples[0];
    const speed = (first.y - event.clientY) / Math.max(16, event.timeStamp - first.time);
    if (Math.abs(speed) < 0.2) return;
    const velocity = Math.max(-4.4, Math.min(4.4, speed));
    const duration = Math.min(2250, 880 + 780 * Math.sqrt(Math.abs(velocity))) * gesture.inertia;
    const startedAt = performance.now();
    // The cubic starts at the release velocity and comes to rest at the end.
    momentum = {
      gesture, duration, startedAt, lastFrame: startedAt, distance: velocity * duration * gesture.scale / 3, position: 0,
      animation: requestAnimationFrame(advanceMomentum)
    };
  }

  const swipeThreshold = 8;
  function startSwipe(event) {
    const stopped = stopMomentum();
    if (stopped) refreshAfterScroll();
    if (!event.isPrimary) {
      if (swipe) suppressClick = true;
      swipe = undefined;
      return;
    }
    suppressClick = stopped;
    if (event.pointerType !== 'touch' || !frameHeight || !connected()) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const scale = swipeGain * frameHeight / bounds.height;
    swipe = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY, lastY: event.clientY,
      point: imagePoint(event, bounds), view: viewKey(), scale,
      dragScale: scale * swipeAmplitude() / 100, inertia: swipeInertia() / 100,
      samples: [{ y: event.clientY, time: event.timeStamp }]
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveSwipe(event) {
    if (swipe?.pointerId !== event.pointerId) return;
    recordSwipe(swipe, event);
    const dx = event.clientX - swipe.x, dy = swipe.y - event.clientY;
    if (Math.hypot(dx, dy) >= swipeThreshold) suppressClick = true;
    swipe.scrolling ||= Math.abs(dy) >= swipeThreshold && Math.abs(dy) > Math.abs(dx);
    if (swipe.scrolling && Math.abs(swipe.lastY - event.clientY) >= 2) dragSwipe(swipe, event.clientY);
  }

  function dragSwipe(gesture, y) {
    const from = Math.round((gesture.y - gesture.lastY) * gesture.dragScale);
    const to = Math.round((gesture.y - y) * gesture.dragScale);
    gesture.lastY = y;
    queueScroll(gesture, to - from);
  }

  function finishSwipe(event) {
    if (swipe?.pointerId !== event.pointerId) return;
    const gesture = swipe;
    swipe = undefined;
    const dx = event.clientX - gesture.x, dy = gesture.y - event.clientY;
    const tapped = !suppressClick && Math.hypot(dx, dy) < swipeThreshold;
    suppressClick = true;
    if (gesture.scrolling || Math.abs(dy) >= swipeThreshold && Math.abs(dy) > Math.abs(dx)) {
      dragSwipe(gesture, event.clientY);
      startMomentum(gesture, event);
      refreshAfterScroll();
    } else if (tapped) void tapSurface(event);
  }

  function cancelSwipe(event) {
    if (swipe?.pointerId === event.pointerId) {
      swipe = undefined;
      refreshAfterScroll();
    }
  }

  async function tapSurface(event) {
    if (!actions.hidden) {
      toggleMenu(false);
      return;
    }
    if (!frame || !connected()) return;
    lastPoint = imagePoint(event, event.currentTarget.getBoundingClientRect());
    const { left, top } = viewport.getBoundingClientRect();
    tapFeedback.style.left = event.clientX - left + 'px';
    tapFeedback.style.top = event.clientY - top + 'px';
    tapAnimation?.cancel();
    const reduced = reduceMotion.matches;
    tapAnimation = tapFeedback.animate?.([
      { opacity: 0.85, scale: reduced ? 1 : 0.6 }, { opacity: 0, scale: 1 }
    ], { duration: reduced ? 120 : 260, easing: 'ease-out' });
    const result = await apply({ kind: 'tap', ...lastPoint });
    if (result && connected()) {
      updateInputFocus(result.textFocus ?? '');
      if (result.tappedText) toggleInput(true);
      else if (!result.textFocus && !input.value) toggleInput(false);
    }
  }

  for (const surface of [image, video]) {
    surface.addEventListener('pointerdown', startSwipe);
    surface.addEventListener('pointermove', moveSwipe);
    surface.addEventListener('pointerup', finishSwipe);
    surface.addEventListener('pointercancel', cancelSwipe);
    surface.addEventListener('lostpointercapture', cancelSwipe);
    surface.addEventListener('click', event => {
      if (!suppressClick) void tapSurface(event);
      suppressClick = false;
    });
  }
  overlay.addEventListener('pointerdown', () => {
    if (stopMomentum()) refreshAfterScroll();
  });
  panel.addEventListener('click', event => {
    if (!actions.hidden && !event.target.closest('.remote-toolbar, .remote-edge-tab, .remote-viewport > img, .remote-viewport > video')) toggleMenu(false);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const draft = input.value;
    if (draft && await apply({ kind: 'text', text: draft }) && input.value === draft) {
      input.value = '';
      sizeComposer();
    }
  });
  input.addEventListener('input', sizeComposer);
  input.addEventListener('focus', syncAfterKeyboardTransition);
  input.addEventListener('blur', syncAfterKeyboardTransition);

  const modeGroup = element('div', '', 'remote-menu-buttons remote-video-modes');
  modeGroup.setAttribute('role', 'group');
  modeGroup.setAttribute('aria-label', '画面模式和帧率');
  const autoAction = action(modeGroup, '自动', () => selectMode('auto'));
  const rateActions = videoRates.map(rate => [rate, action(modeGroup, rate + ' FPS', () => chooseFrameRate(rate))]);
  const screenshotAction = action(modeGroup, '截图', () => selectMode('screenshots'));
  const layoutGroup = element('div', '', 'remote-menu-buttons remote-menu-layouts');
  layoutGroup.setAttribute('role', 'group');
  layoutGroup.setAttribute('aria-label', '画面布局');
  const layoutActions = [
    [undefined, '跟随浏览器'],
    ['offscreen', '离屏竖屏'],
    ['portrait', '竖屏布局'],
    ['landscape', '横屏布局'],
    ['desktop', '恢复桌面布局']
  ].filter(([layout]) => nativeCaptureAvailable || layout !== 'offscreen')
    .map(([layout, label]) => [layout, action(layoutGroup, label, () => chooseLayout(layout),
    ['portrait', 'landscape', 'desktop'].includes(layout))]);
  renderLayoutSelection();
  const commands = element('div', '', 'remote-menu-buttons remote-menu-commands');
  commands.setAttribute('role', 'group');
  commands.setAttribute('aria-label', '远程操作');
  const textAction = action(commands, '输入文字', () => toggleInput(form.hidden));
  textAction.setAttribute('aria-controls', form.id);
  textAction.setAttribute('aria-expanded', 'false');
  action(commands, '刷新画面', () => {
    layoutAttempt = undefined;
    reconnectDelay = 1000;
    videoFailures = 0;
    if (showingVideo && captureSource === 'background') return restartVideo();
    if (mode !== 'screenshots') tryVideo();
    void refresh();
  });
  action(commands, '上滚', () => void apply({ kind: 'scroll', direction: -1, ...lastPoint }), true);
  action(commands, '下滚', () => void apply({ kind: 'scroll', direction: 1, ...lastPoint }), true);
  action(commands, '回车', () => void apply({ kind: 'key', key: 'Enter' }), true);
  action(commands, 'Esc', () => void apply({ kind: 'key', key: 'Escape' }), true);
  action(commands, '退格', () => void apply({ kind: 'key', key: 'Backspace' }), true);
  async function openVisibleThread(button, earlier = false) {
    if (!visibleThread || button.disabled) return;
    button.disabled = true;
    try { await openThread(visibleThread, earlier); }
    catch (error) { status.textContent = localizeError(error, '无法切换到该会话。'); }
    finally { button.disabled = false; }
  }
  const returnToThread = action(commands, '返回会话', () => void openVisibleThread(returnToThread));
  returnToThread.hidden = true;
  const savedHistory = action(commands, '已存历史', () => void openVisibleThread(savedHistory, true));
  savedHistory.hidden = true;
  const settings = action(commands, '配置中心', () => { sheet.close(); openSettings(); });
  settings.hidden = true;
  const fullscreen = document.fullscreenEnabled && panel.requestFullscreen
    ? action(commands, '浏览器全屏', () => void toggleFullscreen().catch(() => { status.textContent = '浏览器暂时无法进入全屏。'; }))
    : undefined;

  const sliders = element('div', '', 'remote-menu-settings');
  const swipeAmplitude = swipeSlider(sliders, '滑动幅度', 110, swipeSettings.amplitude,
    value => saveSwipeSetting?.('amplitude', value));
  const swipeInertia = swipeSlider(sliders, '松手惯性', 200, swipeSettings.inertia,
    value => saveSwipeSetting?.('inertia', value));
  const transparency = percentSlider(sliders, '按钮透明度', Number.isFinite(buttonTransparency) ? buttonTransparency : 25, 100, value => {
    panel.style.setProperty('--remote-button-opacity', 100 - value + '%');
    saveButtonTransparency?.(value);
  });
  panel.style.setProperty('--remote-button-opacity', 100 - transparency() + '%');
  actions.append(transportDetail, modeGroup, layoutGroup, commands, sliders);

  sheet.addEventListener('close', cleanup, { once: true });
  visualViewport?.addEventListener('resize', syncViewport);
  visualViewport?.addEventListener('scroll', syncViewport);
  window.addEventListener('resize', syncViewport);
  window.addEventListener('pagehide', cleanup);
  document.addEventListener('fullscreenchange', syncFullscreen);
  document.addEventListener('visibilitychange', resume);
  syncViewport();
  edgeTab.focus({ preventScroll: true });
  if (fullscreen && !matchMedia('(pointer: coarse)').matches && navigator.userActivation?.isActive) {
    void toggleFullscreen().catch(() => {});
  }
  const connecting = mode === 'screenshots' ? '' : '正在建立 WebRTC 连接…';
  renderTransport(connecting);
  if (mode === 'screenshots') void refresh();
  else if (layoutMode === 'offscreen') renderVideoStatus(connecting);
  else {
    renderVideoStatus(connecting);
    startupPreview = Promise.resolve(refresh(true)).finally(() => { startupPreview = undefined; });
  }
}
