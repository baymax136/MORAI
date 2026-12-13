import { element, renderMarkdown } from './message.js';
import { fetchWorkspaceDownload } from './workspace-download.js';

export function canPreview(name) {
  return /^(?:dockerfile|makefile|readme|license|gemfile|procfile)$/i.test(name) ||
    /\.(?:txt|md|markdown|log|jsonl?|jsonc|ndjson|xml|html?|[cm]?[jt]sx?|css|scss|less|vue|svelte|py|java|kts?|go|rs|c|h|cpp|cc|hpp|cs|rb|php|sql|dart|swift|gradle|properties|toml|ya?ml|ini|env|conf|cfg|sh|bash|zsh|bat|cmd|ps1|gitignore|dockerignore|editorconfig|pbtxt|diff|patch|r|lua|m|scala|pl|jsx|tex|srt|vtt|csv|tsv|xlsx?|xlsm|xlsb|ods|png|jpe?g|gif|webp|svg|bmp|ico|avif|mp4|webm|m4v|mov|mkv|ogv|mp3|wav|m4a|ogg|flac|aac)$/i.test(name);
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

export async function renderPreview(box, data, url, signal, cache) {
  const ext = data.name.split('.').pop().toLowerCase();
  const spreadsheet = /^(xlsx?|xlsm|xlsb|ods)$/.test(ext);
  const video = /^(mp4|webm|m4v|mov|ogv|mkv)$/.test(ext);
  const audio = /^(mp3|wav|m4a|ogg|flac|aac)$/.test(ext);
  if (spreadsheet || video || audio || data.kind === 'image') {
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
      const response = await fetchWorkspaceDownload(url, signal);
      if (Number(response.headers.get('content-length')) > limit * 1024 ** 2) {
        await response.body.cancel();
        throw Error('文件过大，请下载后查看。');
      }
      const blob = await response.blob();
      if (signal.aborted) return;
      progress.remove();
      cache(blob);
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
    box.append(element('pre', data.text || '（空文件）', 'workspace-preview-code'));
  } else if (data.kind === 'pdf' && !window.__moraiRelay?.active) {
    const link = element('a', '在新标签页打开 PDF', 'action-button');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener';
    box.append(link);
  } else {
    box.append(element('p', '此格式暂不支持预览，请下载原文件。', 'subtext'));
  }
}
