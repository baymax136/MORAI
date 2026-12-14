import { element, renderCodeBlock, renderMarkdown } from './message.js';
import { fetchWorkspaceDownload } from './workspace-download.js';

export function canPreview(name) {
  return /^(?:dockerfile|makefile|readme|license|gemfile|procfile)$/i.test(name) ||
    /\.(?:pdf|docx|pptx|odt|odp|zip|txt|md|markdown|log|jsonl?|jsonc|ndjson|xml|html?|[cm]?[jt]sx?|css|scss|less|vue|svelte|py|java|kts?|go|rs|c|h|cpp|cc|hpp|cs|rb|php|sql|dart|swift|gradle|properties|toml|ya?ml|ini|env|conf|cfg|sh|bash|zsh|bat|cmd|ps1|gitignore|dockerignore|editorconfig|pbtxt|diff|patch|r|lua|m|scala|pl|jsx|tex|srt|vtt|csv|tsv|xlsx?|xlsm|xlsb|ods|png|jpe?g|gif|webp|svg|bmp|ico|avif|mp4|webm|m4v|mov|mkv|ogv|mp3|wav|m4a|ogg|flac|aac)$/i.test(name);
}

export function setupPreviewDrawer(panel, expand, signal) {
  const grip = element('div', '', 'workspace-preview-grip');
  grip.tabIndex = 0;
  grip.setAttribute('role', 'separator');
  panel.prepend(grip);
  let bottom, min, max, size, preferred, drag;

  function apply(value) {
    size = Math.round(Math.max(min, Math.min(max, value)));
    panel.style.setProperty('--preview-size', size + 'px');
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

const syntaxAliases = new Map(Object.entries({
  h: 'c', cc: 'cpp', hpp: 'cpp', cs: 'csharp', gemfile: 'ruby', zsh: 'bash',
  m: 'objectivec', patch: 'diff', ps1: 'powershell', cmd: 'dos', bat: 'dos', tex: 'latex', pbtxt: 'protobuf'
}));

function sourceLanguage(name, ext) {
  // Prefer an explicit language over guessing from arbitrary text or log output.
  if (/^(readme|license|procfile)$/i.test(name) || /^(txt|log|srt|vtt|gitignore|dockerignore)$/.test(ext)) return '';
  if (/^[cm]?[jt]sx?$/.test(ext)) return ext.includes('t') ? 'typescript' : 'javascript';
  if (/^(xml|html?|vue|svelte)$/.test(ext)) return 'xml';
  if (/^(json[lc]?|ndjson)$/.test(ext)) return 'json';
  if (/^(ini|env|conf|cfg|editorconfig)$/.test(ext)) return 'ini';
  return syntaxAliases.get(ext) || (canPreview(name) ? ext : '');
}

function tablePreview(box, input, signal) {
  const worker = new Worker('/sheet-worker.js');
  const tabs = element('select', '', 'workspace-sheet-picker');
  tabs.setAttribute('aria-label', '选择工作表');
  const content = element('div', '正在读取表格…', 'workspace-sheet-scroll');
  const note = element('p', '', 'subtext');
  box.append(tabs, content, note);
  let timer;
  function stop() { clearTimeout(timer); worker.terminate(); }
  function fail(message) { stop(); tabs.disabled = true; content.textContent = message; }
  signal.addEventListener('abort', stop, { once: true });
  function read(data) {
    clearTimeout(timer);
    timer = setTimeout(() => fail('表格解析超时，请下载后查看。'), 15000);
    tabs.disabled = true;
    worker.postMessage(data, data.buffer ? [data.buffer] : []);
  }
  worker.onerror = () => fail('表格解析失败，请下载后查看。');
  worker.onmessage = ({ data }) => {
    clearTimeout(timer);
    if (data.error) return fail(data.error);
    if (!tabs.length) for (const name of data.names) tabs.add(new Option(name));
    tabs.hidden = tabs.length <= 1;
    tabs.disabled = false;
    content.replaceChildren();
    if (!data.rows.length) content.textContent = '空白工作表';
    else {
      const table = element('table');
      for (const row of data.rows) {
        const tr = table.insertRow();
        for (const text of row) tr.insertCell().textContent = text;
      }
      content.append(table);
    }
    note.textContent = data.clipped ? '仅显示部分内容，最多预览 300 行、50 列。下载可查看完整表格。' : '';
  };
  tabs.onchange = () => read({ index: tabs.selectedIndex });
  read(input);
}

// A preview owns its requests, object URLs and worker until the sheet is closed or replaced.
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

export async function renderPreview(box, data, url, signal, cache, onProgress) {
  const ext = data.name.split('.').pop().toLowerCase();
  const documentFile = /^(pdf|docx|pptx|odt|odp|zip)$/.test(ext);
  const spreadsheet = /^(xlsx?|xlsm|xlsb|ods)$/.test(ext);
  const video = /^(mp4|webm|m4v|mov|ogv|mkv)$/.test(ext);
  const audio = /^(mp3|wav|m4a|ogg|flac|aac)$/.test(ext);
  if (documentFile || spreadsheet || video || audio || data.kind === 'image') {
    const media = audio || video;
    const direct = media && !window.__moraiRelay?.active;
    let src = url;
    if (!direct) {
      const limit = spreadsheet ? 12 : media ? 96 : 32;
      if (data.size > limit * 1024 ** 2) {
        box.append(element('p', '此文件超出预览上限（' + limit + ' MB），请下载原文件。', 'subtext'));
        return;
      }
      const progress = element('p', '正在加载预览…', 'subtext');
      box.append(progress);
      onProgress?.(0, data.size);
      const response = await fetchWorkspaceDownload(url, signal, undefined, onProgress);
      if (Number(response.headers.get('content-length')) > limit * 1024 ** 2) {
        await response.body.cancel();
        throw Error('文件过大，请下载后查看。');
      }
      const blob = await response.blob();
      if (signal.aborted) return;
      progress.remove();
      cache(blob);
      if (documentFile) {
        const { previewDocument } = await import('./workspace-document.js');
        if (!signal.aborted) await previewDocument(box, ext, blob, signal);
        return;
      }
      if (spreadsheet) {
        const buffer = await blob.arrayBuffer();
        if (!signal.aborted) tablePreview(box, { buffer }, signal);
        return;
      }
      const type = /^(image|audio|video)\//.test(data.mime) ? data.mime :
        video ? 'video/' + (ext === 'm4v' ? 'mp4' : ext) : audio ? 'audio/' + ext : 'image/' + ext;
      src = URL.createObjectURL(blob.slice(0, blob.size, type));
      signal.addEventListener('abort', () => URL.revokeObjectURL(src), { once: true });
    }
    const view = element(media ? (video ? 'video' : 'audio') : 'img', '', 'workspace-preview-image');
    if (media) { view.controls = true; view.preload = 'metadata'; view.playsInline = true; }
    else view.alt = data.name;
    view.onerror = () => {
      if (!signal.aborted) view.replaceWith(element('p', '当前设备无法预览此格式，请下载原文件。', 'subtext'));
    };
    view.src = src;
    box.append(view);
  } else if (data.kind === 'markdown') {
    const md = element('div', '', 'workspace-preview-md markdown');
    renderMarkdown(md, data.text || '');
    box.append(md);
  } else if (data.kind === 'text' && /^(csv|tsv)$/.test(ext)) {
    tablePreview(box, { text: data.text || '', tsv: ext === 'tsv' }, signal);
  } else if (data.kind === 'text') {
    if (!data.text) return box.append(element('p', '（空文件）', 'subtext'));
    const pre = element('pre', '', 'workspace-preview-code');
    box.append(pre);
    const language = sourceLanguage(data.name, ext);
    await renderCodeBlock(pre, { source: data.text, language, file: true, wrap: !language || box.clientWidth < 540 });
  } else {
    box.append(element('p', '此格式暂不支持预览，请下载原文件。', 'subtext'));
  }
}
