// Loaded only in the Android app, including its direct (LAN) WebView.
const bar = document.querySelector('.topbar');
const trigger = document.getElementById('thread-trigger');
const viewport = document.getElementById('viewport');
if (bar && trigger && viewport) install();

function install() {
  const styles = document.createElement('link');
  styles.rel = 'stylesheet';
  styles.href = '/android-pull-refresh.css';
  document.head.append(styles);
  const badge = document.createElement('div');
  badge.className = 'android-pull-refresh';
  badge.role = 'status';
  badge.setAttribute('aria-atomic', 'true');
  badge.hidden = true;
  badge.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle class="refresh-progress" cx="12" cy="12" r="8" pathLength="100" stroke-dasharray="100"/>
    <path class="refresh-tip" d="m9 1 3 3-3 3"/>
    <path class="refresh-check" d="m4 12 5 5L20 6" pathLength="1"/>
    <path class="refresh-error" d="M12 5v9m0 4v.25"/>
  </svg>`;
  const text = document.createElement('span');
  badge.append(text);
  bar.append(badge);

  const threshold = 72;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const available = () => !document.hidden && !trigger.disabled &&
    document.getElementById('configuration')?.hidden && document.getElementById('settings-menu')?.hidden &&
    !document.querySelector('dialog[open]');
  let drag, active, hideTimer, resetTimer;

  // Move only the scrollport, keeping its scrollTop and clientHeight intact.
  // Clip by the same distance so the last message never moves over the composer.
  function position(distance, motion) {
    const space = 'calc(' + distance + 'px / var(--page-scale, 1))';
    if (viewport.dataset.pullMotion !== motion) {
      viewport.dataset.pullMotion = motion;
      badge.dataset.pullMotion = motion;
    }
    viewport.style.transform = 'translateY(' + space + ')';
    viewport.style.clipPath = 'inset(0 0 ' + space + ')';
    badge.style.height = space;
  }

  function reset() {
    badge.hidden = true;
    delete viewport.dataset.pullMotion;
    delete badge.dataset.pullMotion;
    viewport.style.removeProperty('transform');
    viewport.style.removeProperty('clip-path');
  }

  function close() {
    if (reducedMotion.matches) return reset();
    position(0, 'return');
    resetTimer = setTimeout(reset, 280);
  }

  function show(state, label) {
    clearTimeout(hideTimer);
    clearTimeout(resetTimer);
    if (badge.dataset.state !== state) badge.dataset.state = state;
    if (badge.hidden) badge.hidden = false;
    if (text.textContent !== label) text.textContent = label;
    if (state === 'busy') position(44, 'settle');
    if (state === 'done' || state === 'failed') {
      hideTimer = setTimeout(close, state === 'done' ? 650 : 1900);
    }
  }

  async function refresh(url) {
    const controller = new AbortController();
    active = controller;
    show('busy', '正在刷新…');
    // Keep fast responses legible without delaying the request itself.
    const settle = new Promise(resolve => setTimeout(resolve, 380));
    const timeout = setTimeout(() => controller.abort(), 12_000);
    let result, failed = false;
    try {
      result = window.__moraiRefreshConversation
        ? await window.__moraiRefreshConversation(controller.signal)
        : refreshOlderHost();
    } catch {
      failed = true;
    } finally {
      clearTimeout(timeout);
    }
    await settle;
    active = undefined;
    if (!available() || location.href !== url || controller.signal.reason === 'hidden') reset();
    else if (controller.signal.aborted) show('failed', '刷新超时，请重试');
    else if (failed) show('failed', '刷新失败，请重试');
    else show('done', result || '已刷新');
  }

  function cancel() {
    if (drag?.started) close();
    drag = undefined;
  }

  document.addEventListener('touchstart', event => {
    cancel();
    if (active || event.touches.length !== 1 || !bar.contains(event.target) || !available()) return;
    const point = event.touches[0];
    drag = { id: point.identifier, x: point.clientX, y: point.clientY, url: location.href };
  }, { capture: true, passive: true });

  bar.addEventListener('touchmove', event => {
    if (!drag) return;
    const point = event.touches[0];
    if (event.touches.length !== 1 || point.identifier !== drag.id) return cancel();
    const dx = Math.abs(point.clientX - drag.x), dy = point.clientY - drag.y;
    if (!drag.started && Math.max(dx, Math.abs(dy)) < 9) return;
    if (dy <= dx || !available() || location.href !== drag.url) return cancel();
    drag.started = true;
    if (event.cancelable) event.preventDefault();
    const progress = Math.min(1, dy / threshold);
    // Follow the finger up to the threshold, then gradually increase resistance.
    const extra = Math.max(0, dy - threshold);
    const distance = reducedMotion.matches ? 44 * progress : 64 * progress + 48 * extra / (extra + 54);
    show(progress === 1 ? 'ready' : 'pull', progress === 1 ? '松开刷新' : '下拉刷新');
    badge.style.setProperty('--progress', progress);
    position(Math.round(distance), 'drag');
  }, { capture: true, passive: false });

  bar.addEventListener('touchend', event => {
    const last = drag;
    drag = undefined;
    if (!last?.started) return;
    if (event.cancelable) event.preventDefault();
    const point = event.changedTouches[0];
    if (!active && !event.touches.length && point?.identifier === last.id &&
        point.clientY - last.y >= threshold && available() && location.href === last.url) {
      void refresh(last.url);
    } else close();
  }, { capture: true, passive: false });
  bar.addEventListener('touchcancel', cancel, true);
  document.addEventListener('visibilitychange', () => {
    cancel();
    if (document.hidden) {
      clearTimeout(hideTimer);
      clearTimeout(resetTimer);
      reset();
      active?.abort('hidden');
    }
  });
}

// Older LAN hosts serve their own app.js. Reuse their connection handlers
// without reloading the document or accepting any desktop prompt.
function refreshOlderHost() {
  if (!document.getElementById('chatgpt-trigger')?.hidden) {
    document.getElementById('chatgpt-retry')?.click();
  } else if (document.getElementById('composer-connection')?.hidden &&
      !document.getElementById('input')?.disabled && new URL(location.href).searchParams.has('thread')) {
    document.getElementById('composer-reconnect')?.click();
  } else {
    window.dispatchEvent(new Event('online'));
  }
  return '已请求刷新';
}
