import { element } from './message.js';

export function canPreview(name) {
  return /^(?:dockerfile|makefile|readme|license|gemfile|procfile)$/i.test(name) ||
    /\.(?:pdf|docx|pptx|odt|odp|zip|txt|md|markdown|log|jsonl?|jsonc|ndjson|xml|x?html?|[cm]?[jt]sx?|css|scss|less|vue|svelte|py|java|kts?|go|rs|c|h|cpp|cc|hpp|cs|rb|php|sql|dart|swift|gradle|properties|toml|ya?ml|ini|env|conf|cfg|sh|bash|zsh|bat|cmd|ps1|gitignore|dockerignore|editorconfig|pbtxt|diff|patch|r|lua|m|scala|pl|jsx|tex|srt|vtt|csv|tsv|xlsx?|xlsm|xlsb|ods|png|jpe?g|gif|webp|svg|bmp|ico|avif|mp4|webm|m4v|mov|mkv|ogv|mp3|wav|m4a|ogg|flac|aac)$/i.test(name);
}

export function setupPreviewDrawer(panel, expand, signal) {
  const bar = panel.querySelector('.workspace-preview-bar');
  const controls = bar.querySelector('.workspace-preview-controls');
  const collapse = element('button', '收起', 'action-button');
  const hide = element('button', '隐藏', 'action-button');
  const reveal = element('button', '操作', 'workspace-preview-reveal');
  collapse.type = hide.type = reveal.type = 'button';
  collapse.setAttribute('aria-label', '收起操作栏');
  hide.setAttribute('aria-label', '隐藏操作栏');
  controls.prepend(collapse, hide);
  panel.append(reveal);
  function menu(mode, focus = false) {
    panel.dataset.previewMenu = mode;
    const folded = mode === 'compact' || mode === 'hidden';
    bar.hidden = folded;
    reveal.hidden = !folded;
    reveal.title = mode === 'hidden' ? '显示操作栏' : '展开操作栏';
    reveal.setAttribute('aria-label', reveal.title);
    collapse.hidden = hide.hidden = !mode;
    if (focus) (folded ? reveal : collapse).focus({ preventScroll: true });
  }
  collapse.onclick = () => menu('compact', true);
  hide.onclick = () => menu('hidden', true);
  reveal.onclick = () => menu('open', true);
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape' && bar.hidden) {
      event.preventDefault();
      menu('open', true);
    }
  }, { signal });
  signal.addEventListener('abort', () => { delete panel.dataset.previewMenu; }, { once: true });
  const grip = element('div', '', 'workspace-preview-grip');
  grip.tabIndex = 0;
  grip.setAttribute('role', 'separator');
  panel.prepend(grip);
  let bottom, min, max, size, preferred, drag;

  function apply(value) {
    size = Math.round(Math.max(min, Math.min(max, value)));
    panel.style.setProperty('--preview-size', size + 'px');
    if (size !== max) menu('');
    else if (!panel.dataset.previewMenu) menu('open');
    grip.setAttribute('aria-valuenow', size);
    grip.setAttribute('aria-valuetext', size + ' 像素');
    const label = size === max ? '还原大小' : '全屏预览';
    if (expand.title !== label) {
      expand.title = label;
      expand.setAttribute('aria-label', label);
      expand.setAttribute('aria-pressed', String(size === max));
    }
  }
  function normalSize() {
    if (preferred > 0 && preferred < max) return preferred;
    return bottom ? max * .8 : Math.min(960, Math.max(560, max * .58));
  }
  function remember() {
    if (size === max) return; // Keep the last non-fullscreen size for Restore.
    preferred = size;
    try { localStorage.setItem(bottom ? 'morai:preview-height' : 'morai:preview-width', String(size)); } catch {}
  }
  function layout() {
    const full = size !== undefined && size === max;
    const next = window.innerWidth <= 720;
    if (bottom !== next) {
      bottom = next;
      preferred = 0;
      try { preferred = Number(localStorage.getItem(bottom ? 'morai:preview-height' : 'morai:preview-width')); } catch {}
      panel.dataset.edge = bottom ? 'bottom' : 'right';
      grip.title = bottom ? '拖动调整预览高度' : '拖动调整预览宽度';
      grip.setAttribute('aria-label', grip.title);
      grip.setAttribute('aria-orientation', bottom ? 'horizontal' : 'vertical');
    }
    max = bottom ? window.innerHeight : window.innerWidth;
    min = Math.min(max, bottom ? 260 : 380);
    grip.setAttribute('aria-valuemin', min);
    grip.setAttribute('aria-valuemax', max);
    apply(full ? max : normalSize());
  }
  function toggle() {
    apply(size === max ? normalSize() : max);
  }
  const position = event => bottom ? event.clientY : event.clientX;
  grip.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    event.preventDefault();
    grip.focus({ preventScroll: true });
    grip.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, start: position(event), size };
  };
  grip.onpointermove = event => {
    if (event.pointerId === drag?.id) apply(drag.size + drag.start - position(event));
  };
  grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = event => {
    if (event.pointerId !== drag?.id) return;
    if (event.type === 'pointerup') {
      apply(drag.size + drag.start - position(event));
      if (size !== drag.size) remember();
    } else apply(drag.size);
    drag = null;
  };
  grip.onkeydown = event => {
    const keys = bottom ? { ArrowUp: 32, ArrowDown: -32 } : { ArrowLeft: 32, ArrowRight: -32 };
    if (event.key === 'Enter') toggle();
    else if (event.key === 'Home' || event.key === 'End' || keys[event.key]) {
      apply(event.key === 'Home' ? min : event.key === 'End' ? max : size + keys[event.key]);
      remember();
    } else return;
    event.preventDefault();
  };
  expand.onclick = grip.ondblclick = toggle;
  window.addEventListener('resize', layout, { signal });
  layout();
}

export function previewScope(box) {
  const controller = new AbortController();
  const dialog = box.closest('dialog');
  const dispose = () => controller.abort();
  const observer = new MutationObserver(() => {
    if (!box.isConnected || box.hidden) dispose();
  });
  for (let parent = box.parentElement; parent; parent = parent.parentElement) {
    observer.observe(parent, { childList: true });
  }
  observer.observe(box, { attributes: true, attributeFilter: ['hidden'] });
  dialog?.addEventListener('close', dispose, { once: true });
  controller.signal.addEventListener('abort', () => {
    observer.disconnect();
    dialog?.removeEventListener('close', dispose);
    box.querySelectorAll('video,audio').forEach(player => {
      player.pause();
      player.removeAttribute('src');
      player.load();
    });
  }, { once: true });
  return controller;
}
