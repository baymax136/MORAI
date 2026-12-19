// Keep the point under the fingers (or the viewport centre) fixed while scaling.
// PDF pages resize immediately in CSS and rasterize once the gesture settles.
export function previewZoom(view, media, tools, signal, redraw) {
  const image = media.tagName === 'IMG';
  view.classList.add('preview-zoom-view');
  const controls = document.createElement('div');
  controls.className = 'preview-zoom-controls';
  tools.append(controls);
  function button(label, click) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'action-button';
    node.textContent = label;
    node.onclick = click;
    controls.append(node);
    return node;
  }
  const smaller = button('缩小', () => change(scale - 0.25));
  const reset = button('', () => {
    change(1);
    view.scrollTo(0, 0);
  });
  reset.title = image ? '适应窗口' : '适应宽度';
  const larger = button('放大', () => change(scale + 0.5));
  let scale = 1, timer;
  const factor = () => view.getBoundingClientRect().width / (view.offsetWidth || 1) || 1;
  function resize() {
    if (image) {
      if (!media.naturalWidth || !view.clientWidth || !view.clientHeight) return;
      const fit = Math.min(view.clientWidth / media.naturalWidth, view.clientHeight / media.naturalHeight, 1);
      media.style.width = (media.naturalWidth * fit * scale) + 'px';
    } else {
      media.style.width = (scale * 100) + '%';
      clearTimeout(timer);
      if (redraw && view.clientWidth) timer = setTimeout(() => redraw(scale), 160);
    }
  }
  function change(value, anchor, previous = anchor) {
    const bounds = view.getBoundingClientRect();
    const before = media.getBoundingClientRect();
    const point = anchor || { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
    const from = previous || point;
    scale = Math.max(0.25, Math.min(6, Math.round(value * 100) / 100));
    smaller.disabled = scale <= 0.25;
    larger.disabled = scale >= 6;
    reset.textContent = Math.round(scale * 100) + '%';
    reset.setAttribute('aria-label', reset.title + '，当前 ' + reset.textContent);
    resize();
    if (!before.width || !before.height) return;
    const after = media.getBoundingClientRect();
    const unit = factor();
    view.scrollBy((after.left + (from.x - before.left) * after.width / before.width - point.x) / unit,
      (after.top + (from.y - before.top) * after.height / before.height - point.y) / unit);
  }
  const points = new Map();
  function pinch() {
    const [a, b] = points.values();
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  }
  const coords = event => ({ x: event.clientX, y: event.clientY });
  view.addEventListener('pointerdown', event => {
    if (event.button !== 0 || points.size >= 2) return;
    view.setPointerCapture(event.pointerId);
    points.set(event.pointerId, coords(event));
  }, { signal });
  view.addEventListener('pointermove', event => {
    const old = points.get(event.pointerId);
    if (!old) return;
    const before = points.size === 2 && pinch();
    points.set(event.pointerId, coords(event));
    if (before) {
      const next = pinch();
      change(scale * next.distance / before.distance, next, before);
    } else {
      const unit = factor();
      view.scrollBy((old.x - event.clientX) / unit, (old.y - event.clientY) / unit);
    }
  }, { signal });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    view.addEventListener(type, event => points.delete(event.pointerId), { signal });
  }
  view.addEventListener('dblclick', event => change(scale > 1 ? 1 : 2, coords(event)), { signal });
  view.addEventListener('wheel', event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    change(scale * Math.exp(-event.deltaY * 0.004), coords(event));
  }, { signal, passive: false });
  if (image) {
    media.draggable = false;
    media.addEventListener('load', resize, { signal });
  }
  const observer = new ResizeObserver(resize);
  observer.observe(view);
  signal.addEventListener('abort', () => {
    observer.disconnect();
    clearTimeout(timer);
  }, { once: true });
  change(1);
  return () => scale;
}

export function zoomableImage(box, image, signal) {
  const tools = document.createElement('div');
  tools.className = 'image-tools';
  const view = document.createElement('div');
  view.className = 'preview-image-view';
  view.append(image);
  box.append(view, tools);
  previewZoom(view, image, tools, signal);
  image.addEventListener('error', () => { tools.hidden = true; }, { signal });
}
