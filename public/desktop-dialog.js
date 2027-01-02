// Only the current, visible conversation owns the overlay. Never replay a
// click after reconnecting or on a newer screenshot.
export function installDesktopDialogs({ context, request, beforeShow, resume, element, icon }) {
  const dialog = element('dialog', '', 'desktop-dialog');
  dialog.setAttribute('aria-labelledby', 'desktop-dialog-title');
  const title = element('strong');
  title.id = 'desktop-dialog-title';
  const header = element('header');
  const zoom = element('button', '放大');
  const minimize = element('button', '收起');
  header.append(icon('computer'), title, zoom, minimize);
  const viewport = element('div', '', 'desktop-dialog-view');
  const image = element('img');
  image.alt = '电脑上的弹窗，点按原画面操作';
  image.draggable = false;
  viewport.append(image);
  const note = element('p', '点按画面操作电脑上的弹窗');
  note.setAttribute('role', 'status');
  const form = element('form');
  const input = element('input');
  input.placeholder = '输入文字后填入电脑';
  input.setAttribute('aria-label', '弹窗输入');
  input.autocomplete = 'off';
  input.maxLength = 4000;
  const submit = element('button', '填入');
  form.append(input, submit);
  form.hidden = true;
  const chip = element('button', '处理桌面弹窗', 'desktop-dialog-chip');
  chip.hidden = true;
  dialog.append(header, viewport, form, note);
  document.body.append(dialog, chip);

  let current, frame, timer, pending, gesture, minimized = false, notice = '';
  const active = target => target && target === current && target.key === context()?.key && !document.hidden;
  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => void check(), ms);
  }
  function clear() {
    frame = gesture = undefined;
    notice = '';
    minimized = false;
    dialog.close();
    chip.hidden = true;
    image.removeAttribute('src');
    form.hidden = true;
    input.value = '';
    viewport.classList.remove('enlarged');
    zoom.textContent = '放大';
  }
  function show() {
    minimized = false;
    chip.hidden = true;
    if (!dialog.open) {
      beforeShow?.();
      dialog.showModal();
    }
  }
  function collapse() {
    if (!frame) return;
    minimized = true;
    chip.hidden = false;
    dialog.close();
  }
  minimize.onclick = collapse;
  dialog.oncancel = event => { event.preventDefault(); collapse(); };
  dialog.onclose = () => { if (frame && !dialog.open) collapse(); };
  chip.onclick = () => { if (active(current)) { show(); schedule(0); } };
  zoom.onclick = () => {
    const large = viewport.classList.toggle('enlarged');
    zoom.textContent = large ? '适应' : '放大';
  };
  async function check(action) {
    const next = !document.hidden && context();
    if (next?.key !== current?.key) {
      pending?.abort();
      pending = undefined;
      clear();
      current = next;
      if (action) { schedule(0); return; }
    }
    if (!current) return document.hidden ? undefined : schedule(1000);
    if (pending || gesture) return schedule(200);
    if (action && (!frame || !dialog.open || !active(current))) return;
    const target = current;
    const controller = pending = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6500);
    let wait = 1600;
    if (action) {
      notice = '';
      note.textContent = '等待电脑响应…';
      viewport.inert = submit.disabled = true;
    }
    try {
      const data = await request('/api/control/dialog', {
        method: 'POST', signal: controller.signal, cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client: target.client, threadId: target.threadId, frame: frame?.frame, action })
      });
      if (pending !== controller || !active(target)) return;
      if (action) {
        if (action.kind === 'text' && data.applied) input.value = '';
        wait = 100;
        return;
      }
      if (!data.open) {
        if (frame) {
          clear();
          resume(target);
        }
        return;
      }
      wait = minimized ? 1800 : 850;
      if (gesture) return;
      if (data.image) {
        const decoded = new Image();
        decoded.src = 'data:image/jpeg;base64,' + data.image;
        await decoded.decode();
        if (pending !== controller || !active(target) || gesture) return;
        image.src = decoded.src;
        viewport.style.setProperty('--dialog-width', data.width + 'px');
        viewport.style.setProperty('--dialog-aspect', decoded.naturalWidth / decoded.naturalHeight);
      } else if (data.frame !== frame?.frame) return;
      if (frame && data.dialog !== frame.dialog) {
        minimized = false;
        input.value = notice = '';
        viewport.classList.remove('enlarged');
        zoom.textContent = '放大';
      }
      frame = data;
      title.textContent = target.label;
      viewport.inert = submit.disabled = false;
      form.hidden = !data.typing;
      if (form.hidden) input.value = '';
      note.textContent = notice || '点按画面操作电脑上的弹窗';
      if (!minimized) show();
    } catch (error) {
      if (pending !== controller || !active(target)) return;
      if ([401, 403, 404, 410].includes(error.status) || error.code === 'WINDOW_BINDING_CHANGED') {
        clear();
        wait = 8000;
      } else if (frame) {
        viewport.inert = submit.disabled = true;
        if (error.status === 422) notice = '请在电脑上操作此控件。';
        note.textContent = notice || (action ? '正在核对操作结果，请勿重复点击。' : '正在重新获取桌面弹窗…');
        wait = error.status === 409 ? 300 : 1300;
      }
    } finally {
      clearTimeout(timeout);
      if (pending === controller) {
        pending = undefined;
        schedule(active(target) ? wait : 0);
      }
    }
  }
  const point = e => {
    const r = image.getBoundingClientRect();
    return { x: (e.clientX - r.x) / r.width, y: (e.clientY - r.y) / r.height };
  };
  function operate(action) {
    if (viewport.inert || !frame || !active(current)) return;
    if (action.kind === 'tap') input.value = '';
    // A passive frame request can be discarded. An input is never cancelled
    // to make room for a second input.
    pending?.abort();
    pending = undefined;
    clearTimeout(timer);
    void check(action);
  }
  image.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0 || viewport.inert) return;
    image.setPointerCapture(e.pointerId);
    gesture = { ...point(e), id: e.pointerId, startX: e.clientX, startY: e.clientY };
  };
  image.onpointerup = e => {
    if (e.pointerId !== gesture?.id) return;
    const { x, y, startX, startY } = gesture;
    gesture = undefined;
    const dy = startY - e.clientY;
    if (Math.hypot(dy, e.clientX - startX) < 9) operate({ kind: 'tap', x, y });
    else if (Math.abs(dy) >= 9) operate({ kind: 'scroll', x, y, dy: Math.max(-2400, Math.min(2400,
      dy * frame.height / image.getBoundingClientRect().height)) });
  };
  image.onlostpointercapture = () => { gesture = undefined; };
  image.onwheel = e => {
    if (viewport.classList.contains('enlarged')) return;
    e.preventDefault();
    operate({ kind: 'scroll', ...point(e), dy: Math.max(-2400, Math.min(2400, e.deltaY)) });
  };
  form.onsubmit = e => {
    e.preventDefault();
    if (input.value) operate({ kind: 'text', text: input.value });
  };
  function refresh() {
    if (!active(current)) {
      pending?.abort();
      current = pending = undefined;
      clear();
    }
    schedule(0);
  }
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('pageshow', refresh);
  schedule(250);
  return { refresh, reveal() {
    if (frame && active(current)) { show(); return true; }
    refresh();
    return false;
  } };
}
