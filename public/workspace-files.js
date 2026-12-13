import { copyText, element, renderMarkdown } from './message.js';
import { icon } from './icons.js';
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

export async function downloadWorkspaceFile(url, name, report = () => {}) {
  const saver = window.moraiFileSaver;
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
      return fetchFile();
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

export async function downloadWorkspaceLink(event, { base, cwd, api, current, report }) {
  if (event.defaultPrevented || event.button !== 0) return;
  const anchor = event.target.closest?.('a[href]');
  if (!anchor) return;
  const reference = anchor.dataset.moraiWorkspaceLink;
  const link = parseWorkspaceLink(reference || anchor.getAttribute('href'), { fileReference: Boolean(reference) });
  if (!link) return;
  let relative = workspaceLinkRelative(link, cwd);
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

  async function openPreview(relPath) {
    previewWrap.hidden = false;
    listWrap.hidden = true;
    crumbs.hidden = true;
    controls.hidden = true;
    status.textContent = '正在读取文件…';
    previewWrap.replaceChildren();
    try {
      const data = await api(`${agentBase()}/threads/${threadId}/file?` + new URLSearchParams({ path: relPath, preview: '1' }));
      status.textContent = '';
      const bar = element('div', '', 'workspace-preview-bar');
      const backBtn = element('button', '← 返回列表', 'action-button');
      backBtn.type = 'button';
      backBtn.addEventListener('click', () => {
        previewWrap.hidden = true;
        listWrap.hidden = false;
        syncTabs();
      });
      const copyPathBtn = element('button', '复制路径', 'action-button');
      copyPathBtn.type = 'button';
      copyPathBtn.addEventListener('click', async () => {
        try { await copyText(data.relPath); copyPathBtn.textContent = '已复制'; setTimeout(() => { copyPathBtn.textContent = '复制路径'; }, 1200); } catch {}
      });
      bar.append(backBtn, copyPathBtn, downloadAction(data, '下载文件', 'action-button primary'));

      const meta = element('p', `${data.relPath} · ${formatBytes(data.size)}${data.truncated ? '（仅预览前 256 KB）' : ''}`, 'subtext');
      previewWrap.append(bar, meta);

      if (data.kind === 'image') {
        const img = element('img', '', 'workspace-preview-image');
        img.src = fileDownloadUrl(data.relPath, false);
        img.alt = data.name;
        previewWrap.append(img);
      } else if (data.kind === 'pdf') {
        const openPdf = element('a', '在新标签页打开 PDF', 'action-button');
        openPdf.href = fileDownloadUrl(data.relPath, false);
        openPdf.target = '_blank';
        openPdf.rel = 'noopener';
        previewWrap.append(openPdf);
      } else if (data.kind === 'markdown') {
        const box = element('div', '', 'workspace-preview-md markdown');
        renderMarkdown(box, data.text || '');
        previewWrap.append(box);
      } else if (data.kind === 'text') {
        const pre = element('pre', data.text || '', 'workspace-preview-code');
        previewWrap.append(pre);
      } else {
        previewWrap.append(element('p', '该文件为二进制格式，请点击上方「下载文件」查看。', 'subtext'));
      }
    } catch (err) {
      status.textContent = localizeError(err, '读取文件失败。');
      const backBtn = element('button', '← 返回列表', 'action-button');
      backBtn.type = 'button';
      backBtn.addEventListener('click', () => {
        previewWrap.hidden = true;
        listWrap.hidden = false;
        syncTabs();
      });
      previewWrap.append(backBtn);
    }
  }

  async function loadArtifacts() {
    previewWrap.hidden = true;
    listWrap.hidden = false;
    syncTabs();
    status.textContent = '正在汇总本会话产出与改动文件…';
    listWrap.replaceChildren();
    try {
      const data = await api(`${agentBase()}/threads/${threadId}/artifacts`);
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
      status.textContent = localizeError(err, '读取产出文件失败。');
    }
  }

  async function loadDirectory() {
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
      status.textContent = localizeError(err, '读取工作区目录失败。');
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
