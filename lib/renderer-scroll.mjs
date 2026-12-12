// Serialized into the Codex renderer's isolated world by both video senders.
export function createRendererScroll(visible, allowBackground = false) {
  const timeline = '[data-app-action-timeline-scroll]';
  const blocked = 'iframe, webview, [inert], input[type="password" i], input[type="file" i], [autocomplete="one-time-code" i]';
  const historyEdge = 240;
  let motion;
  let lastInput;
  let lastStep;

  function stop() {
    if (motion) cancelAnimationFrame(motion.animation);
    motion = undefined;
    lastInput = undefined;
    lastStep = undefined;
  }

  function scrollTarget(node, delta) {
    const root = document.scrollingElement;
    for (; node; node = node.parentElement) {
      if (delta < 0 && node.matches(timeline)) return node;
      const style = getComputedStyle(node);
      const range = node.scrollHeight - node.clientHeight;
      if (range <= 1 || node !== root && !['auto', 'scroll', 'overlay'].includes(style.overflowY)) continue;
      const canScroll = delta > 0 ? node.scrollTop < range - 0.5 : node.scrollTop > 0.5;
      if (canScroll || style.overscrollBehaviorY !== 'auto') return node;
    }
  }

  function advance(now) {
    const state = motion;
    if (!state || !state.target.isConnected || location.href !== state.url || document.hidden) return stop();
    const elapsed = Math.max(1, now - state.time);
    const amount = Math.min(Math.abs(state.delta), Math.max(1, Math.round(Math.abs(state.delta) * Math.min(1, elapsed / state.duration))));
    const step = Math.sign(state.delta) * amount;
    const before = state.target.scrollTop;
    const remainder = lastStep?.target === state.target && lastStep.url === state.url && lastStep.top === before ? lastStep.remainder : 0;
    const requested = before + step + remainder;
    state.target.scrollTo({ top: requested, behavior: 'instant' });
    const top = state.target.scrollTop;
    const rounding = requested - top;
    // Preserve subpixel movement on scaled displays. Bounds and outside scrolls reset the remainder.
    lastStep = { target: state.target, url: state.url, top, remainder: Math.abs(rounding) < 1 ? rounding : 0 };
    state.delta -= step;
    state.duration -= elapsed;
    state.time = now;
    if (!state.delta || top === before) motion = undefined;
    else state.animation = requestAnimationFrame(advance);
  }

  function wheel(input) {
    if (document.hidden && !allowBackground || location.href !== input.url ||
        innerWidth !== input.width || innerHeight !== input.height || !visible()) {
      stop();
      return null;
    }
    const node = document.elementFromPoint(input.x, input.y);
    if (!node || node.closest(blocked)) {
      stop();
      return null;
    }
    const target = scrollTarget(node, input.delta);
    if (!target) return false;
    const direction = Math.sign(input.delta);
    const sameTarget = motion?.target === target && motion.url === location.href;
    const queued = sameTarget && Math.sign(motion.delta) === direction ? motion.delta : 0;
    const delta = input.delta + queued;
    if (direction < 0 && target.matches(timeline) && target.scrollTop + delta <= historyEdge) {
      // Codex's history loader also needs a browser wheel event, including at scrollTop === 0.
      stop();
      return delta;
    }
    if (document.hidden) {
      stop();
      target.scrollTo({ top: target.scrollTop + delta, behavior: 'instant' });
      return true;
    }
    const now = performance.now();
    const interval = now - (lastInput?.time ?? 0);
    const continuous = lastInput?.target === target && lastInput.direction === direction && interval < 120;
    const duration = continuous ? Math.max(16, Math.min(45, interval + 4)) : 16;
    lastInput = { target, time: now, direction };
    if (sameTarget) {
      motion.delta = delta;
      motion.duration = duration;
    } else {
      if (motion) cancelAnimationFrame(motion.animation);
      motion = { target, url: location.href, delta: input.delta, time: now, duration,
        animation: requestAnimationFrame(advance) };
    }
    return true;
  }

  return { wheel, stop };
}

export async function finishRendererScroll(session, { x, y, delta }, result, active, inputScale = 1) {
  if (result === true) return true;
  if ((result !== false && !Number.isFinite(result)) || !active()) return false;
  await session.send('Input.dispatchMouseEvent', {
    // CDP transforms the wheel delta in both its input and renderer coordinate spaces.
    type: 'mouseWheel', x: x * inputScale, y: y * inputScale, deltaX: 0,
    deltaY: (Number.isFinite(result) ? result : delta) * inputScale ** 2
  });
  return true;
}

export function createScrollReceiver(handleScroll, authorized, active) {
  let lastSequence = 0;
  let processing = false;
  const queue = [];
  return async (payload, acknowledge) => {
    if (!active() || payload.length > 512) return;
    let input;
    try { input = JSON.parse(payload.toString()); } catch { return; }
    const sequence = input?.sequence;
    if (!Number.isSafeInteger(sequence) || sequence <= lastSequence) return;
    lastSequence = sequence;
    if (queue.length >= 8) return acknowledge({ sequence, status: 429 });
    queue.push({ input, acknowledge, expires: performance.now() + 100 });
    if (processing) return;
    processing = true;
    try {
      while (queue.length && active()) {
        const next = queue.shift();
        let status = 429;
        if (!authorized()) status = 403;
        else if (performance.now() < next.expires) {
          try { await handleScroll(next.input); status = 200; }
          catch (failure) { status = failure.status ?? 503; }
        }
        if (active()) next.acknowledge({ sequence: next.input.sequence, status });
      }
    } finally {
      processing = false;
      if (!active()) queue.length = 0;
    }
  };
}
