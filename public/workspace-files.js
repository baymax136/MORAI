import { canPreview, previewScope, renderPreview, setupPreviewDrawer } from './workspace-preview.js';
import { copyText, element } from './message.js';
import { icon, iconButton } from './icons.js';
import { localizeError } from './error-text.js';
import { parseWorkspaceLink, workspaceLinkRelative } from './workspace-link.js?v=2';
import { fetchWorkspaceDownload } from './workspace-download.js';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function saveAndroidFile(saver, name, fetchFile) {
  if (saver.onmessage) throw new Error('请先完成当前文件的保存。');

  function send(action, data = {}) {
    return new Promise((resolve, reject) => {
      saver.onmessage = event => {
        const result = JSON.parse(event.data);
        if (result.error) reject(new Error(result.error));
        else resolve(result);
      };
      saver.postMessage(JSON.stringify({ action, ...data }));
    });
  }

  let opened = false;
  let reader;
  try {
    if ((await send('open', { name })).cancelled) return false;
    opened = true;
    const response = await fetchFile();
    reader = response.body.getReader();
    const length = response.headers.get('content-length');
    let written = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      for (let offset = 0; offset < value.length; offset += 48 * 1024) {
        const part = value.subarray(offset, offset + 48 * 1024);
        await send('write', { bytes: btoa(String.fromCharCode(...part)) });
        written += part.length;
      }
    }
    if (length !== null && written !== Number(length)) throw new Error('文件传输不完整，请重试。');
    await send('finish');
    return true;
  } catch (error) {
    if (reader) void reader.cancel().catch(() => {});
    if (opened) await send('cancel').catch(() => {});
    throw error;
  } finally {
    saver.onmessage = null;
  }
}

async function saveBrowserDownload(name, fetchFile, onStart) {
  const service = navigator.serviceWorker;
  if (!service) return false;
  // On the first visit the worker may still be claiming this page. Give it a
  // chance to stream the file before falling back to an in-memory Blob.
  if (!service.controller) {
    await new Promise(resolve => {
      function ready() {
        clearTimeout(timer);
        service.removeEventListener('controllerchange', ready);
        resolve();
      }
      const timer = setTimeout(ready, 2500);
      service.addEventListener('controllerchange', ready);
    });
  }
  const worker = service.controller;
  if (!worker) return false;

  const token = crypto.randomUUID();
  const channel = new MessageChannel();
  const { port1: port, port2 } = channel;
  const abort = new AbortController();
  const frame = element('iframe');
  frame.hidden = true;
  let reader;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(false), 5000);
    function finish(handled, error) {
      clearTimeout(timer);
      if (abort.signal.aborted) void reader?.cancel().catch(() => {});
      frame.remove();
      port.close();
      if (error) reject(error);
      else resolve(handled);
    }

    port.onmessage = async ({ data }) => {
      try {
        switch (data.type) {
          case 'ready':
            frame.src = `/__morai-download/${token}`;
            document.body.append(frame);
            break;
          case 'open': {
            clearTimeout(timer);
            const response = await fetchFile(abort.signal);
            reader = response.body.getReader();
            port.postMessage({ type: 'headers', length: response.headers.get('content-length') });
            onStart();
            break;
          }
          case 'read': {
            const { value, done } = await reader.read();
            if (done) {
              port.postMessage({ type: 'end' });
              // Leave the frame in place until the worker closes the browser's response.
            } else {
              port.postMessage({ type: 'chunk', value }, [value.buffer]);
            }
            break;
          }
          case 'closed':
            finish(true);
            break;
          case 'failed':
            abort.abort();
            finish(true, new Error('文件传输中断，请重试。'));
            break;
          case 'cancel':
            abort.abort();
            finish(true);
            break;
        }
      } catch (error) {
        abort.abort();
        port.postMessage({ type: 'error' });
        finish(true, error);
      }
    };
    try {
      worker.postMessage({ type: 'morai:workspace-download', token, name }, [port2]);
    } catch {
      port2.close();
      finish(false);
    }
  });
}

function clickDownload(url, name) {
  const link = element('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

export async function downloadWorkspaceFile(url, name, report = () => {}, cached) {
  const saver = window.moraiFileSaver;
  if (cached && !saver) {
    const objectUrl = URL.createObjectURL(cached);
    clickDownload(objectUrl, name);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
    report('已交给浏览器保存 ' + name);
    return;
  }
  if (!window.__moraiRelay?.active && !saver) {
    clickDownload(url, name);
    report(`已交给浏览器下载 ${name}`);
    return;
  }
  report(saver ? '请选择文件的保存位置。' : `正在连接电脑，准备下载 ${name}…`);
  const fetchFile = signal => fetchWorkspaceDownload(url, signal, (offset, attempt) => {
    report(attempt ? `已下载 ${formatBytes(offset)}，正在尝试续传（第 ${attempt} 次）…` :
      `已恢复下载 ${name}，已接收 ${formatBytes(offset)}。`);
  });
  if (saver) {
    const saved = await saveAndroidFile(saver, name, async () => {
      report(`正在保存 ${name}…`);
      return cached ? new Response(cached, { headers: { 'Content-Length': String(cached.size) } }) : fetchFile();
    });
    report(saved ? `已保存 ${name}` : '');
    return;
  }
  const streaming = await saveBrowserDownload(name, fetchFile, () => {
    report(`已开始下载 ${name}，可在浏览器中查看进度。`);
  });
  if (streaming) return;
  report(`正在准备 ${name}…`);
  const blob = await (await fetchFile()).blob();
  const objectUrl = URL.createObjectURL(blob);
  clickDownload(objectUrl, name);
  // Give mobile browsers time to consume the object URL.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
  report(`已交给浏览器保存 ${name}`);
}

function openFilePreview({ base, path, api, current, panel, back }) {
  const name = path.split('/').at(-1);
  const url = base + '/file?' + new URLSearchParams({ path });
  const dialog = panel ? null : element('dialog', '', 'workspace-preview-dialog');
  const root = panel || element('div', '', 'workspace-file-preview');
  const bar = element('div', '', 'workspace-preview-bar');
  const title = element('h3', '', 'workspace-preview-title');
  title.setAttribute('data-no-ui-i18n', '');
  title.append(icon('file'), element('span', name));
  title.title = path;
  const expand = iconButton('expand', '');
  expand.append(icon('shrink'));
  const close = element('button', panel ? '返回列表' : '关闭', 'action-button');
  close.autofocus = true;
  const copy = element('button', '复制路径', 'action-button');
  const download = element('button', '下载文件', 'action-button primary');
  for (const button of [close, copy, download]) button.type = 'button';
  const meta = element('div', '', 'workspace-preview-path');
  meta.setAttribute('data-no-ui-i18n', '');
  const folder = element('span', path.slice(0, -name.length));
  folder.title = path;
  const size = element('span');
  meta.append(folder, size);
  const status = element('div', '', 'subtext workspace-preview-status');
  status.setAttribute('role', 'status');
  status.hidden = true;
  const box = element('div', '正在读取文件…', 'workspace-preview-content');
  const actions = element('div', '', 'workspace-preview-actions');
  const controls = element('div', '', 'workspace-preview-controls');
  actions.append(copy, download);
  controls.append(expand, close);
  bar.append(title, meta, actions, controls);
  root.replaceChildren(bar, status, box);
  if (dialog) {
    dialog.append(root);
    dialog.setAttribute('aria-label', '文件预览 ' + name);
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
  }
  const scope = previewScope(root);
  const signal = scope.signal;
  setupPreviewDrawer(root, expand, signal);
  if (dialog) dialog.showModal();
  else {
    close.focus({ preventScroll: true });
    root.closest('dialog')?.addEventListener('cancel', event => {
      event.preventDefault();
      close.click();
    }, { signal });
  }
  let cached;
  signal.addEventListener('abort', () => { cached = undefined; }, { once: true });
  close.onclick = () => {
    scope.abort();
    if (dialog) dialog.close();
    else back();
  };
  copy.onclick = async () => {
    try { await copyText(path); copy.textContent = '已复制'; } catch { copy.textContent = '复制失败'; }
  };
  const report = message => { status.textContent = message; status.hidden = !message; };
  download.onclick = async () => {
    if (current && !current()) return report('会话已切换，请重新打开文件。');
    download.disabled = true;
    try { await downloadWorkspaceFile(url + '&download=1', name, report, cached); }
    catch (error) { report(localizeError(error, '下载文件失败。')); }
    finally { download.disabled = false; }
  };
  void (async () => {
    try {
      const data = await api(url + '&preview=1');
      if (signal.aborted) return;
      if (current && !current()) { dialog?.close(); return; }
      size.textContent = formatBytes(data.size) + (data.truncated ? '（仅前 256 KB）' : '');
      box.replaceChildren();
      await renderPreview(box, { ...data, name }, url, signal, value => { cached = value; });
    } catch (err) {
      if (!signal.aborted) box.textContent = localizeError(err, '预览失败，请下载后查看。');
    }
  })();
  return scope;
}

export async function downloadWorkspaceLink(event, { base, cwd, api, current, report }) {
  if (event.defaultPrevented || event.button !== 0) return;
  const anchor = event.target.closest?.('a[href]');
  if (!anchor) return;
  const reference = anchor.dataset.moraiWorkspaceLink;
  const href = reference || anchor.getAttribute('href');
  const relativeFile = /^(?![a-z][a-z\d+.-]*:|\/|#|\?)/i.test(href) && canPreview(href.split(/[?#]/)[0].split('/').at(-1));
  const link = parseWorkspaceLink(href, { fileReference: Boolean(reference || relativeFile) });
  if (!link) return;
  let relative = link.relative ? link.path : workspaceLinkRelative(link, cwd);
  if (!relative && !link.explicit) return;

  event.preventDefault();
  if (anchor.hasAttribute('aria-busy')) return;
  anchor.setAttribute('aria-busy', 'true');
  const reportIfCurrent = (message, error) => {
    if (current()) report(message, error);
  };
  try {
    if (!relative) {
      const { root } = await api(`${base}/files`);
      relative = workspaceLinkRelative(link, root);
    }
    if (!current()) return;
    if (!relative) throw new Error('此文件不在当前会话的工作区内。');
    const name = relative.split('/').at(-1);
    if (canPreview(name)) {
      openFilePreview({ base, path: relative, api, current });
      return;
    }
    const query = new URLSearchParams({ path: relative, download: '1' });
    await downloadWorkspaceFile(`${base}/file?${query}`, name, reportIfCurrent);
  } catch (error) {
    reportIfCurrent(localizeError(error, '下载文件失败。'), true);
  } finally {
    anchor.removeAttribute('aria-busy');
  }
}

export function openWorkspaceFilesSheet({ showSheet, api, agentBase, threadId, defaultTab = 'artifacts' }) {
  const content = showSheet('工作区与产出文件');
  const root = element('div', '', 'workspace-files-panel');

  const tabs = element('div', '', 'workspace-files-tabs');
  const tabArtifacts = element('button', '产出与改动文件', 'action-button');
  const tabBrowse = element('button', '项目目录', 'action-button');
  tabArtifacts.type = 'button';
  tabBrowse.type = 'button';
  tabs.append(tabArtifacts, tabBrowse);

  const controls = element('div', '', 'workspace-files-controls');
  const searchInput = element('input');
  searchInput.type = 'search';
  searchInput.placeholder = '按文件名搜索工作区…';
  searchInput.className = 'workspace-files-search';
  const hiddenToggle = element('label', '', 'workspace-hidden-toggle');
  const hiddenBox = element('input');
  hiddenBox.type = 'checkbox';
  hiddenToggle.append(hiddenBox, element('span', '隐藏文件'));
  controls.append(searchInput, hiddenToggle);

  const crumbs = element('div', '', 'workspace-breadcrumbs');
  const status = element('p', '', 'subtext');
  const downloadStatus = element('p', '', 'subtext');
  downloadStatus.setAttribute('role', 'status');
  downloadStatus.hidden = true;
  const listWrap = element('div', '', 'workspace-files-list');
  const previewWrap = element('div', '', 'workspace-file-preview');
  previewWrap.hidden = true;

  root.append(tabs, controls, crumbs, status, downloadStatus, listWrap, previewWrap);
  content.append(root);

  let mode = defaultTab;
  let currentRel = '';
  let searchTimer;
  let listing = 0;

  function syncTabs() {
    tabArtifacts.classList.toggle('primary', mode === 'artifacts');
    tabBrowse.classList.toggle('primary', mode === 'browse');
    controls.hidden = mode !== 'browse';
    crumbs.hidden = mode !== 'browse';
  }

  function fileDownloadUrl(relPath, download = true) {
    const params = new URLSearchParams({ path: relPath });
    if (download) params.set('download', '1');
    return `${agentBase()}/threads/${threadId}/file?${params}`;
  }

  function downloadAction(file, label, className = 'action-button') {
    const url = fileDownloadUrl(file.relPath);
    if (!window.__moraiRelay?.active && !window.moraiFileSaver) {
      const link = element('a', label, className);
      link.href = url;
      link.download = file.name;
      return link;
    }

    const button = element('button', label, className);
    button.type = 'button';
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await downloadWorkspaceFile(url, file.name, message => {
          downloadStatus.textContent = message;
          downloadStatus.hidden = !message;
        });
      } catch (error) {
        downloadStatus.textContent = localizeError(error, '下载文件失败。');
        downloadStatus.hidden = false;
      } finally {
        button.disabled = false;
      }
    });
    return button;
  }

  function renderBreadcrumbs(relPath) {
    crumbs.replaceChildren();
    const rootBtn = element('button', '根目录', 'crumb-btn');
    rootBtn.type = 'button';
    rootBtn.addEventListener('click', () => {
      currentRel = '';
      searchInput.value = '';
      void loadDirectory();
    });
    crumbs.append(rootBtn);
    const parts = (relPath || '').split('/').filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      const target = acc;
      crumbs.append(element('span', '/', 'crumb-sep'));
      const btn = element('button', part, 'crumb-btn');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        currentRel = target;
        searchInput.value = '';
        void loadDirectory();
      });
      crumbs.append(btn);
    }
  }

  let activePreview;
  function openPreview(relPath) {
    clearTimeout(searchTimer);
    const previousFocus = document.activeElement;
    activePreview?.abort();
    previewWrap.hidden = false;
    listWrap.hidden = crumbs.hidden = controls.hidden = true;
    downloadStatus.hidden = true;
    const previous = status.textContent;
    status.textContent = '';
    activePreview = openFilePreview({
      base: agentBase() + '/threads/' + threadId,
      path: relPath, api, panel: previewWrap,
      back() {
        previewWrap.hidden = true;
        previewWrap.replaceChildren();
        listWrap.hidden = false;
        status.textContent = previous;
        syncTabs();
        previousFocus?.focus({ preventScroll: true });
      }
    });
  }

  async function loadArtifacts() {
    const sequence = ++listing;
    clearTimeout(searchTimer);
    previewWrap.hidden = true;
    listWrap.hidden = false;
    syncTabs();
    status.textContent = '正在汇总本会话产出与改动文件…';
    listWrap.replaceChildren();
    try {
      const data = await api(`${agentBase()}/threads/${threadId}/artifacts`);
      if (sequence !== listing) return;
      const files = data.files || [];
      if (!files.length) {
        status.textContent = '本会话还没有检测到新建或修改的文件，可切换到「项目目录」直接浏览工作区。';
        return;
      }
      status.textContent = `共 ${files.length} 个产出 / 改动文件`;
      for (const file of files) {
        const row = element('div', '', 'workspace-file-row');
        const main = element('button', '', 'workspace-file-main');
        main.type = 'button';
        main.disabled = !file.exists;
        main.append(icon('file'));
        const info = element('span', '', 'workspace-file-info');
        info.append(element('strong', file.name), element('small', file.relPath));
        const counts = element('span', '', 'file-counts');
        if (file.added) counts.append(element('span', '+' + file.added, 'added'));
        if (file.removed) counts.append(element('span', '−' + file.removed, 'removed'));
        if (!file.exists) counts.append(element('small', '已移走', 'subtext'));
        main.append(info, counts);
        main.addEventListener('click', () => void openPreview(file.relPath));
        row.append(main);
        if (file.exists) row.append(downloadAction(file, '下载'));
        listWrap.append(row);
      }
    } catch (err) {
      if (sequence === listing) status.textContent = localizeError(err, '读取产出文件失败。');
    }
  }

  async function loadDirectory() {
    const sequence = ++listing;
    previewWrap.hidden = true;
    listWrap.hidden = false;
    syncTabs();
    const q = searchInput.value.trim();
    status.textContent = q ? `正在搜索「${q}」…` : '正在读取目录…';
    listWrap.replaceChildren();
    try {
      const params = new URLSearchParams();
      if (currentRel) params.set('path', currentRel);
      if (q) params.set('q', q);
      if (hiddenBox.checked) params.set('hidden', '1');
      const data = await api(`${agentBase()}/threads/${threadId}/files?` + params);
      if (sequence !== listing) return;
      renderBreadcrumbs(data.relPath);
      const entries = data.entries || [];
      if (!entries.length) {
        status.textContent = q ? '没有找到匹配的文件。' : '当前目录为空。';
        return;
      }
      status.textContent = `${entries.length} 项${data.truncated ? '（已截断）' : ''}`;
      for (const entry of entries) {
        const row = element('div', '', 'workspace-file-row');
        const main = element('button', '', 'workspace-file-main');
        main.type = 'button';
        main.append(icon(entry.isDir ? 'folder' : 'file'));
        const info = element('span', '', 'workspace-file-info');
        info.append(element('strong', entry.name));
        if (data.searching || !entry.isDir) {
          info.append(element('small', data.searching ? entry.relPath : formatBytes(entry.size)));
        }
        main.append(info);
        main.addEventListener('click', () => {
          if (entry.isDir) {
            currentRel = entry.relPath;
            searchInput.value = '';
            void loadDirectory();
          } else {
            void openPreview(entry.relPath);
          }
        });
        row.append(main);
        if (!entry.isDir) row.append(downloadAction(entry, '下载'));
        listWrap.append(row);
      }
    } catch (err) {
      if (sequence === listing) status.textContent = localizeError(err, '读取工作区目录失败。');
    }
  }

  tabArtifacts.addEventListener('click', () => { mode = 'artifacts'; void loadArtifacts(); });
  tabBrowse.addEventListener('click', () => { mode = 'browse'; void loadDirectory(); });
  hiddenBox.addEventListener('change', () => { if (mode === 'browse') void loadDirectory(); });
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { if (mode === 'browse') void loadDirectory(); }, 250);
  });

  if (mode === 'artifacts') void loadArtifacts();
  else void loadDirectory();
}
