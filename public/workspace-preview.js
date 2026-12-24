import DOMPurify from '/vendor/dompurify.js';
import { element, renderCodeBlock, renderMarkdown } from './message.js';
import { fetchWorkspaceDownload } from './workspace-download.js';
import { zoomableImage } from './preview-zoom.js';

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

const syntaxAliases = new Map(Object.entries({
  h: 'c', cc: 'cpp', hpp: 'cpp', cs: 'csharp', gemfile: 'ruby', zsh: 'bash',
  m: 'objectivec', patch: 'diff', ps1: 'powershell', cmd: 'dos', bat: 'dos', tex: 'latex', pbtxt: 'protobuf'
}));

function sourceLanguage(name, ext) {
  // Prefer an explicit language over guessing from arbitrary text or log output.
  if (/^(readme|license|procfile)$/i.test(name) || /^(txt|log|srt|vtt|gitignore|dockerignore)$/.test(ext)) return '';
  if (/^[cm]?[jt]sx?$/.test(ext)) return ext.includes('t') ? 'typescript' : 'javascript';
  if (/^(xml|svg|x?html?|vue|svelte)$/.test(ext)) return 'xml';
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

function htmlPreview(box, source) {
  const frame = element('iframe', '', 'workspace-html');
  frame.title = 'HTML 静态预览';
  frame.setAttribute('sandbox', '');
  frame.referrerPolicy = 'no-referrer';
  // Parse in an inert template. No links, forms, scripts or network resources in the isolated document.
  const template = document.createElement('template');
  template.innerHTML = source;
  const clean = DOMPurify.sanitize(template.content, {
    FORBID_TAGS: ['base', 'meta', 'link', 'form', 'iframe', 'object', 'embed', 'script', 'foreignObject'],
    FORBID_ATTR: ['href', 'xlink:href', 'action', 'formaction', 'autofocus', 'srcset', 'target', 'ping'],
    ADD_TAGS: ['style']
  });
  frame.srcdoc = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" ' +
    'content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; base-uri \'none\'; form-action \'none\'">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' + clean;
  box.append(frame);
}

async function readHtml(blob) {
  // Match the host's BOM detection for Windows-generated UTF-16 reports.
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const bom = bytes[0] * 256 + bytes[1];
  return new TextDecoder(bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8').decode(bytes);
}

async function sourcePreview(box, name, ext, text) {
  if (!text) return box.append(element('p', '（空文件）', 'subtext'));
  const pre = element('pre', '', 'workspace-preview-code');
  box.append(pre);
  const language = sourceLanguage(name, ext);
  await renderCodeBlock(pre, { source: text, language, file: true, wrap: !language || box.clientWidth < 540 });
}

function structuredPreview(box, ext, source) {
  try {
    if (ext === 'xml') {
      if (/<!DOCTYPE/i.test(source)) throw Error();
      const doc = new DOMParser().parseFromString(source, 'application/xml');
      if (doc.querySelector('parsererror')) throw Error();
      const tree = element('div', '', 'workspace-xml');
      let count = 0;
      function append(parent, node, depth) {
        if (++count > 3000 || depth > 50) throw Error();
        if (node.nodeType === 3 || node.nodeType === 4) {
          if (node.data.trim()) parent.append(element('div', node.data));
        } else if (node.nodeType === 1) {
          const row = element('details');
          row.open = depth < 3;
          const attrs = Array.from(node.attributes, a => a.name + '="' + a.value + '"');
          row.append(element('summary', [node.nodeName, ...attrs].join(' ')));
          for (const child of node.childNodes) append(row, child, depth + 1);
          parent.append(row);
        }
      }
      append(tree, doc.documentElement, 0);
      box.append(tree);
      return;
    }
    // Preserve large integers, duplicate keys and original number precision.
    const format = raw => {
      JSON.parse(raw);
      let depth = 0;
      const indent = () => '\n' + '  '.repeat(Math.min(depth, 16));
      return raw.replace(/"(?:[^"\\]|\\.)*"|\s+|[{}\[\],:]/g, token => {
        if (token.startsWith('"')) return token;
        if (token === ':') return ': ';
        if (token === ',') return token + indent();
        if (token === '{' || token === '[') { depth++; return token + indent(); }
        if (token === '}' || token === ']') { depth--; return indent() + token; }
        return '';
      });
    };
    const formatted = ext === 'json' ? format(source) : source.split(/\r?\n/).filter(s => s.trim()).map(format).join('\n');
    return sourcePreview(box, 'preview.json', 'json', formatted);
  } catch {
    box.append(element('p', '无法生成结构预览，已显示源码。', 'subtext'));
    return sourcePreview(box, '', ext, source);
  }
}

async function switchablePreview(box, data, ext, signal, fileBlob, url) {
  const svgBlob = ext === 'svg' && fileBlob;
  const toolbar = element('div', '', 'workspace-modes');
  const preview = element('button', '预览', 'action-button');
  const source = element('button', '源码', 'action-button');
  preview.type = source.type = 'button';
  toolbar.append(preview, source);
  const rendered = element('div', '', 'workspace-preview-content');
  const raw = element('div', '', 'workspace-preview-content');
  box.append(toolbar, rendered, raw);
  let started = false;
  async function select(showSource) {
    preview.setAttribute('aria-pressed', String(!showSource));
    source.setAttribute('aria-pressed', String(showSource));
    raw.hidden = !showSource;
    rendered.hidden = showSource;
    if (!showSource || started) return;
    started = true;
    const text = svgBlob ? await svgBlob.slice(0, 256 * 1024).text() : data.text;
    if (signal.aborted) return;
    if (svgBlob?.size > 256 * 1024) raw.append(element('p', '仅显示前 256 KB 源码。', 'subtext'));
    await sourcePreview(raw, data.name, ext, text);
  }
  preview.onclick = () => select(false);
  source.onclick = () => select(true);
  await select(false);
  if (signal.aborted) return;
  const text = data.text || '';
  if (svgBlob) {
    const image = element('img', '', 'workspace-preview-image');
    image.alt = data.name;
    image.src = URL.createObjectURL(svgBlob.slice(0, svgBlob.size, 'image/svg+xml'));
    signal.addEventListener('abort', () => URL.revokeObjectURL(image.src), { once: true });
    image.onerror = () => image.replaceWith(element('p', '图片加载失败，可切换到源码查看。', 'subtext'));
    zoomableImage(rendered, image, signal);
  } else if (/^x?html?$/.test(ext)) {
    const status = element('span', '静态页面 · 已禁用脚本和外部资源', 'subtext');
    toolbar.append(status);
    // The source tab keeps the bounded excerpt. Both rendering modes need the
    // whole document, including images and markup after the first 256 KB.
    const html = fileBlob ? await readHtml(fileBlob) : text;
    if (signal.aborted) return;
    if (data.projectHtml && data.relPath) {
      try {
        const { projectPreview } = await import('./workspace-html.js');
        const project = fileBlob ? { ...data, text: html, size: fileBlob.size, truncated: false } : data;
        await projectPreview(rendered, project, url, signal, status);
        return;
      } catch {
        if (signal.aborted) return;
        status.textContent = '无法启动交互预览，已显示静态页面。';
      }
    }
    htmlPreview(rendered, html);
  } else if (data.kind === 'markdown') {
    const md = element('div', '', 'workspace-preview-md markdown');
    renderMarkdown(md, text);
    rendered.append(md);
  } else if (ext === 'csv' || ext === 'tsv') {
    tablePreview(rendered, { text, tsv: ext === 'tsv' }, signal);
  } else await structuredPreview(rendered, ext, text);
}

export async function renderPreview(box, data, url, signal, cache, onProgress, unavailable) {
  const ext = data.name.split('.').pop().toLowerCase();
  const documentFile = /^(pdf|docx|pptx|odt|odp|zip)$/.test(ext);
  const spreadsheet = /^(xlsx?|xlsm|xlsb|ods)$/.test(ext);
  const video = /^(mp4|webm|m4v|mov|ogv|mkv)$/.test(ext);
  const audio = /^(mp3|wav|m4a|ogg|flac|aac)$/.test(ext);
  const fullHtml = data.kind === 'text' && /^x?html?$/.test(ext) && data.truncated;
  if (fullHtml || documentFile || spreadsheet || video || audio || data.kind === 'image') {
    const media = audio || video;
    const direct = media && !window.__moraiRelay?.active;
    let src = url;
    if (!direct) {
      const limit = fullHtml ? 64 : spreadsheet ? 12 : media ? 96 : 32;
      if (data.size > limit * 1024 ** 2) {
        unavailable('此文件超出预览上限（' + limit + ' MB）。');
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
      if (blob.size > limit * 1024 ** 2) throw Error('文件过大，请下载后查看。');
      progress.remove();
      cache(blob);
      if (fullHtml || ext === 'svg') return switchablePreview(box, data, ext, signal, blob, url);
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
      if (!signal.aborted) unavailable('当前设备无法预览此格式。');
    };
    view.src = src;
    if (media) box.append(view);
    else zoomableImage(box, view, signal);
  } else if (data.kind === 'markdown' || data.kind === 'text' && /^(x?html?|csv|tsv|jsonl?|ndjson|xml)$/.test(ext)) {
    await switchablePreview(box, data, ext, signal, null, url);
  } else if (data.kind === 'text') {
    await sourcePreview(box, data.name, ext, data.text);
  } else {
    unavailable('此格式暂不支持预览。');
  }
}
