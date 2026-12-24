import { canPreview, previewScope, renderPreview, setupPreviewDrawer } from './workspace-preview.js';
import { copyText, element } from './message.js';
import { icon, iconButton } from './icons.js';
import { localizeError } from './error-text.js';
import { parseWorkspaceLink, workspaceLinkRelative } from './workspace-link.js?v=2';
import { fetchWorkspaceDownload, workspaceZip } from './workspace-download.js';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function transferMeter(label) {
  const root = element('div', '', 'workspace-transfer');
  const text = element('span');
  const bar = element('progress');
  bar.setAttribute('aria-label', label);
  root.append(text, bar);
  root.hidden = true;
  function update(loaded = 0, total = 0, title = label) {
    root.hidden = false;
    if (total > 0) {
      bar.max = total;
      bar.value = Math.min(loaded, total);
      text.textContent = title + ' · ' + Math.min(100, Math.floor(loaded * 100 / total)) +
        '% · ' + formatBytes(loaded) + ' / ' + formatBytes(total);
    } else {
      bar.removeAttribute('value');
      text.textContent = title + (loaded ? ' · ' + formatBytes(loaded) : '…');
    }
  }
  return { root, update, hide: () => { root.hidden = true; } };
}

async function saveAndroidFile(saver, name, fetchFile, onWrite) {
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
        onWrite?.(written, Number(length));
      }
    }
    if (length !== null && written !== Number(length)) throw new Error('文件传输不完整，请重试。');
    const result = await send('finish');
    return result.savedId || true;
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
            finish(true, new DOMException('已取消下载。', 'AbortError'));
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

async function saveTransfer(name, fetchFile, report, progress) {
  const saver = window.moraiFileSaver;
  if (saver) {
    report('请选择文件的保存位置。');
    const saved = await saveAndroidFile(saver, name, signal => {
      report('正在保存 ' + name);
      return fetchFile(signal);
    }, progress);
    report(saved ? '已保存 ' + name : '');
    return saved;
  }
  report('正在准备 ' + name);
  if (navigator.serviceWorker?.controller || window.__moraiRelay?.active) {
    const streamed = await saveBrowserDownload(name, fetchFile, () => report('正在下载 ' + name));
    if (streamed) {
      report('已传输至浏览器 ' + name);
      return;
    }
  }
  const blob = await (await fetchFile()).blob();
  saveBlob(blob, name, report);
}

function saveBlob(blob, name, report) {
  const objectUrl = URL.createObjectURL(blob);
  clickDownload(objectUrl, name);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
  report('已交给浏览器保存 ' + name);
}

let downloadMachine = () => '';
let indicator;
export function setDownloadMachine(getId, button) {
  downloadMachine = getId;
  indicator = button;
  return refreshDownloads;
}
function refreshDownloads(eventDetail = null) {
  downloadChanges.dispatchEvent(new CustomEvent('change', { detail: eventDetail }));
  if (!indicator) return;
  const active = downloads().rows.filter(item => item.status === '下载中');
  indicator.hidden = !active.length;
  if (!active.length) return;
  const indeterminate = active.some(item => item.loaded > 0 && !(item.total > 0));
  const loaded = active.reduce((sum, item) => sum + Math.min(item.loaded || 0, item.total || 0), 0);
  const total = active.reduce((sum, item) => sum + (item.total || 0), 0);
  const percent = total > 0 && !indeterminate ? Math.floor(loaded * 100 / total) : null;
  const arc = indicator.querySelector('.usage-value');
  arc.toggleAttribute('hidden', !loaded && !indeterminate);
  indicator.toggleAttribute('data-indeterminate', indeterminate);
  arc.setAttribute('stroke-dasharray', indeterminate ? '25 75' : (percent ?? 0) + ' 100');
  indicator.title = '下载记录与进度 · 正在下载 ' + active.length + ' 项' + (percent === null ? '' : ' · ' + percent + '%');
  indicator.setAttribute('aria-label', indicator.title);
}
const transfersByMachine = new Map();
const downloadChanges = new EventTarget();

export function getDownloadsSnapshot() {
  const { rows } = downloads();
  return { rows, activeCount: rows.filter(item => item.status === '下载中').length };
}

export function onDownloadChange(listener) {
  downloadChanges.addEventListener('change', listener);
  return () => downloadChanges.removeEventListener('change', listener);
}

function fileDownloadUrl(base, path) {
  return base + '/file?' + new URLSearchParams({ path, download: '1' });
}

function completedDownload(url) {
  // The machine scopes the history. The URL includes the agent, thread and full path.
  return downloads().rows.find(row => row.status === '已完成' && row.url === url);
}

function downloads() {
  const key = 'morai:downloads:' + downloadMachine();
  if (!transfersByMachine.has(key)) {
    let rows = [];
    try { rows = JSON.parse(localStorage.getItem(key) || '[]').map(row =>
      row.status === '下载中' ? { ...row, status: '已中断' } : row); } catch {}
    transfersByMachine.set(key, rows);
  }
  return { key, rows: transfersByMachine.get(key) };
}

function persistDownloads(key, rows) {
  try {
    if (rows.length) localStorage.setItem(key, JSON.stringify(rows.slice(0, 80)));
    else localStorage.removeItem(key);
    return true;
  } catch { return false; }
}

function forgetDownloads(removed) {
  const ids = removed.map(row => row.savedId).filter(id => typeof id === 'string' && id);
  // Never send a history operation to the file writer, which may be busy.
  if (ids.length) {
    try { window.moraiDownloadHistory?.postMessage(JSON.stringify(ids)); } catch {}
  }
}

async function trackDownload(name, url, run, progress) {
  const { key, rows } = downloads();
  const row = { name, url: url?.startsWith('/api/') ? url : null, time: Date.now(), status: '下载中' };
  rows.unshift(row);
  const finished = rows.length > 80 ? rows.findLastIndex(item => item.status !== '下载中') : -1;
  const expired = finished >= 0 ? rows.splice(finished, 1) : [];
  if (persistDownloads(key, rows) && expired.length) forgetDownloads(expired);
  refreshDownloads();
  try {
    const saved = await run((loaded, total, title) => {
      Object.assign(row, { loaded, total, title });
      refreshDownloads();
      progress?.(loaded, total, title);
    });
    row.status = saved === false ? '已取消' : '已完成';
    if (typeof saved === 'string') row.savedId = saved;
    if (row.status === '已完成' && row.url && downloads().key === key) {
      downloadChanges.dispatchEvent(new CustomEvent('saved', { detail: row }));
    }
    if (row.status === '已完成') {
      downloadChanges.dispatchEvent(new CustomEvent('change', { detail: { type: 'done', row } }));
    }
    return saved;
  } catch (error) {
    row.status = '下载失败';
    downloadChanges.dispatchEvent(new CustomEvent('change', { detail: { type: 'error', row, error } }));
    throw error;
  } finally { persistDownloads(key, rows); refreshDownloads(); }
}

const browserOpenHint = '请从浏览器下载列表选择应用打开此文件。';
const shareLimit = 32 * 1024 * 1024;

function canOpenWithApp(row) {
  return Boolean(row.savedId && window.moraiFileSaver ||
    row.url && navigator.share && navigator.canShare && (row.loaded ?? 0) <= shareLimit);
}

async function openWithApp(row, { status, current, cached, mime, signal }) {
  if (!current()) return;
  status.hidden = false;
  status.replaceChildren();
  const saver = window.moraiFileSaver;
  if (row.savedId && saver) {
    if (saver.onmessage) throw new Error('请先完成当前下载。');
    try {
      const result = await new Promise(resolve => {
        saver.onmessage = event => resolve(event.data);
        saver.postMessage(JSON.stringify({ action: 'view', savedId: row.savedId }));
      });
      const { error } = JSON.parse(result);
      if (error) throw new Error(error);
    } finally { saver.onmessage = null; }
    return;
  }
  if (!canOpenWithApp(row)) throw new Error(browserOpenHint);
  // Browsers cannot reopen their download directory. Share the workspace
  // version, reusing bytes already loaded by the preview when possible.
  let blob = cached;
  if (!blob) {
    status.textContent = '正在准备文件…';
    const response = await fetchWorkspaceDownload(row.url, signal);
    if (Number(response.headers.get('content-length')) > shareLimit) {
      await response.body.cancel();
      throw new Error(browserOpenHint);
    }
    blob = await response.blob();
  }
  if (!current()) return;
  if (blob.size > shareLimit) throw new Error(browserOpenHint);
  const file = new File([blob], row.name, { type: mime?.split(';')[0] || blob.type });
  if (!navigator.canShare({ files: [file] })) throw new Error(browserOpenHint);
  const share = async () => {
    if (!current()) return;
    try { await navigator.share({ files: [file] }); }
    catch (error) { if (error.name !== 'AbortError') status.textContent = browserOpenHint; }
  };
  status.replaceChildren();
  if (navigator.userActivation?.isActive) return share();
  // A slow read can outlive the user gesture required by Web Share.
  const choose = element('button', '选择应用打开', 'action-button');
  choose.type = 'button';
  choose.onclick = share;
  status.append(choose);
}

export function renderDownloadsPanel(content, { api }) {
  const { key, rows } = downloads();
  const list = element('div');
  const status = element('p', '', 'subtext');
  status.role = 'status';
  const header = element('div', '', 'setting-row download-history-header');
  const count = element('span', '', 'subtext');
  const clear = element('button', '清空记录', 'action-button');
  clear.type = 'button';
  clear.onclick = () => remove();
  header.append(count, clear);
  content.replaceChildren(header, status, list);
  function remove(target) {
    if (!list.isConnected || downloads().key !== key) return;
    const removed = rows.filter(row => row.status !== '下载中' && (!target || row === target));
    if (!removed.length) return;
    const question = target ? '删除「' + target.name + '」的下载记录？' :
      '清空当前电脑的 ' + removed.length + ' 条下载记录？';
    if (!window.confirm(question + '已保存的文件和正在进行的下载都会保留。')) return;
    if (downloads().key !== key || !list.isConnected) return;
    // Keep the same array and active row objects held by pending transfers.
    const keep = rows.filter(row => !removed.includes(row));
    if (!persistDownloads(key, keep)) {
      status.textContent = '无法保存更改，请检查本地存储后重试。';
      return;
    }
    rows.splice(0, rows.length, ...keep);
    status.replaceChildren();
    forgetDownloads(removed);
    refresh();
    refreshDownloads();
  }
  async function open(row, external = false) {
    const current = () => downloads().key === key && list.isConnected;
    if (!current()) return;
    const url = row.url && new URL(row.url, location.href);
    if (url && (url.origin !== location.origin || !/^\/api\/(?:agents\/[\w-]+\/)?threads\/[\w-]+\/file$/.test(url.pathname) ||
        !url.searchParams.get('path'))) return;
    if (!external && url) {
      const preview = openFilePreview({ base: url.pathname.slice(0, -5), path: url.searchParams.get('path'), api, current, saved: row });
      preview.signal.addEventListener('abort', refresh, { once: true });
    } else await openWithApp(row, { status, current });
  }
  let signature, timer;
  function refresh() {
    clearTimeout(timer);
    if (!list.isConnected || !list.closest('dialog[open]') || downloads().key !== key) return;
    const next = JSON.stringify(rows.slice(0, 80));
    if (signature !== next) {
      signature = next;
      list.replaceChildren();
      count.textContent = '共 ' + rows.length + ' 条记录';
      clear.disabled = !rows.some(row => row.status !== '下载中');
      if (!rows.length) list.append(element('p', '尚无下载记录。', 'subtext'));
      for (const row of rows.slice(0, 80)) {
        const button = element('button', row.name, 'sheet-action');
        button.type = 'button';
        button.disabled = row.status !== '已完成';
        button.onclick = () => void open(row).catch(error => { status.textContent = error.message; });
        const entry = element('div', '', 'setting-row download-history-entry');
        const info = element('div');
        info.append(button, element('p', new Date(row.time).toLocaleString() + ' · ' + row.status, 'subtext'));
        entry.append(info);
        list.append(entry);
        if (row.status !== '下载中') {
          const erase = iconButton('trash', '删除记录 · ' + row.name);
          erase.classList.add('download-history-delete');
          erase.onclick = () => remove(row);
          entry.append(erase);
        }
        if (row.status === '已完成' && row.savedId && row.url && window.moraiFileSaver) {
          const external = element('button', '用其他应用打开已保存的文件', 'action-button');
          external.type = 'button';
          external.onclick = () => void open(row, true).catch(error => { status.textContent = error.message; });
          info.append(external);
        }
        if (row.status === '下载中') {
          const meter = transferMeter(row.name);
          meter.update(row.loaded, row.total, row.title);
          info.append(meter.root);
        }
      }
    }
    if (rows.some(row => row.status === '下载中')) timer = setTimeout(refresh, 350);
  }
  refresh();
  return { refresh, stop: () => clearTimeout(timer) };
}

export function showDownloads({ showSheet, api }) {
  return renderDownloadsPanel(showSheet('下载记录与进度'), { api });
}

export function downloadWorkspaceFile(url, name, report = () => {}, cached, progress) {
  return trackDownload(name, url, update => saveFile(url, name, report, cached, update), progress);
}

async function saveFile(url, name, report, cached, progress) {
  const saver = window.moraiFileSaver;
  if (cached && !saver) {
    progress?.(cached.size, cached.size);
    return saveBlob(cached, name, report);
  }
  const fetchFile = signal => cached
    ? new Response(cached, { headers: { 'Content-Length': String(cached.size) } })
    : fetchWorkspaceDownload(url, signal, (offset, attempt) => {
      report(attempt ? `已下载 ${formatBytes(offset)}，正在尝试续传（第 ${attempt} 次）…` :
        `已恢复下载 ${name}，已接收 ${formatBytes(offset)}。`);
    }, saver ? undefined : progress);
  return saveTransfer(name, fetchFile, report, progress);
}

function openFilePreview({ base, path, api, current, panel, back, locate, batch, onLoaded, saved }) {
  const name = path.split('/').at(-1);
  const url = base + '/file?' + new URLSearchParams({ path });
  const downloadUrl = fileDownloadUrl(base, path);
  saved ??= completedDownload(downloadUrl);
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
  const external = element('button', '用其他应用打开', 'action-button');
  const download = element('button', '', 'action-button');
  for (const button of [close, copy, external, download]) button.type = 'button';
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
  const reading = transferMeter('加载预览');
  const saving = transferMeter('下载进度');
  function action(label, run) {
    const button = element('button', label, 'action-button');
    button.type = 'button';
    button.onclick = () => { if (!current || current()) { scope.abort(); run(); } };
    return button;
  }
  if (locate) actions.append(action('所在文件夹', locate));
  actions.append(copy);
  if (batch) actions.append(action('批量下载', () => batch(fileSize)));
  actions.append(external, download);
  let fileSize, mime, unavailable;
  controls.append(expand, close);
  bar.append(title, meta, actions, controls);
  root.replaceChildren(bar, status, reading.root, saving.root, box);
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
  const valid = () => !signal.aborted && (!current || current());
  function syncActions() {
    download.textContent = saved ? '再次下载' : '下载文件';
    const canOpen = saved && canOpenWithApp(saved);
    external.hidden = !canOpen;
    external.classList.toggle('primary', Boolean(canOpen));
    external.title = saved?.savedId && window.moraiFileSaver ? '打开已保存的文件' : '分享工作区当前版本';
    download.classList.toggle('primary', !canOpen);
    if (unavailable) {
      const hint = !saved ? '请下载原文件。' : canOpen ? '可用其他应用打开。' : browserOpenHint;
      const note = element('p', unavailable, 'subtext');
      note.append(element('span', hint));
      box.replaceChildren(note);
    }
  }
  syncActions();
  downloadChanges.addEventListener('saved', ({ detail }) => {
    if (detail.url !== downloadUrl || !valid()) return;
    if (saved) cached = undefined;
    saved = detail;
    syncActions();
  }, { signal });
  close.onclick = () => {
    scope.abort();
    if (dialog) dialog.close();
    else back();
  };
  copy.onclick = async () => {
    try { await copyText(path); copy.textContent = '已复制'; } catch { copy.textContent = '复制失败'; }
  };
  const report = message => { status.textContent = message; status.hidden = !message; };
  external.onclick = async () => {
    if (!saved || !valid()) return;
    external.disabled = true;
    try { await openWithApp(saved, { status, current: valid, cached, mime, signal }); }
    catch (error) { if (valid()) report(error.message); }
    finally { external.disabled = false; status.hidden = !status.hasChildNodes(); }
  };
  download.onclick = async () => {
    if (current && !current()) return report('会话已切换，请重新打开文件。');
    download.disabled = true;
    saving.update();
    try { await downloadWorkspaceFile(downloadUrl, name, report, saved ? undefined : cached, saving.update); }
    catch (error) { report(localizeError(error, '下载文件失败。')); }
    finally { download.disabled = false; saving.hide(); }
  };
  void (async () => {
    try {
      reading.update();
      const data = await api(url + '&preview=1', undefined, { signal, onProgress: reading.update });
      if (signal.aborted) return;
      if (current && !current()) { dialog?.close(); return; }
      fileSize = data.size;
      mime = data.mime;
      onLoaded?.(data.size);
      size.textContent = formatBytes(data.size) + (data.truncated
        ? (/\.x?html?$/i.test(name) ? '（源码仅前 256 KB）' : '（仅前 256 KB）') : '');
      box.replaceChildren();
      await renderPreview(box, { ...data, name }, url, signal, value => { cached = value; }, reading.update, message => {
        if (!valid()) return;
        unavailable = message;
        syncActions();
      });
    } catch (err) {
      if (!signal.aborted) box.textContent = localizeError(err, '预览失败，请下载后查看。');
    } finally { reading.hide(); }
  })();
  return scope;
}

export async function downloadWorkspaceLink(event, { base, cwd, api, current, report, openFile, openDirectory }) {
  if (event.defaultPrevented || event.button !== 0) return;
  const anchor = event.target.closest?.('a[href]');
  if (!anchor) return;
  const reference = anchor.dataset.moraiWorkspaceLink;
  const href = reference || anchor.getAttribute('href');
  const relativeFile = /^(?![a-z][a-z\d+.-]*:|\/|#|\?)/i.test(href) && canPreview(href.split(/[?#]/)[0].split('/').at(-1));
  const link = parseWorkspaceLink(href, { fileReference: Boolean(reference || relativeFile) });
  if (!link) return;
  let relative = link.relative ? link.path : workspaceLinkRelative(link, cwd);
  const rootPath = cwd?.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!relative && openDirectory && rootPath && (link.path === rootPath ||
      /^[a-z]:\//i.test(rootPath) && rootPath.toLowerCase() === link.path.toLowerCase())) {
    event.preventDefault();
    if (current()) openDirectory('');
    return;
  }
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
    const url = fileDownloadUrl(base, relative);
    const saved = completedDownload(url);
    if (openDirectory && !saved) {
      const info = await api(base + '/file?' + new URLSearchParams({ path: relative, kind: '1' }));
      if (!current()) return;
      if (info.directory) return openDirectory(relative);
    }
    if (openFile) return openFile(relative);
    const name = relative.split('/').at(-1);
    if (saved || canPreview(name)) {
      openFilePreview({ base, path: relative, api, current, saved });
      return;
    }
    await downloadWorkspaceFile(url, name, reportIfCurrent);
  } catch (error) {
    reportIfCurrent(localizeError(error, '下载文件失败。'), true);
  } finally {
    anchor.removeAttribute('aria-busy');
  }
}

export function openWorkspaceFilesSheet({ showSheet, api, agentBase, threadId, defaultTab = 'artifacts',
    initialPath, initialDirectory, machineId = '', current }) {
  const base = agentBase() + '/threads/' + encodeURIComponent(threadId);
  const content = showSheet('浏览文件');
  const root = element('div', '', 'workspace-files-panel');
  const tabs = element('div', '', 'workspace-files-tabs');
  const buttons = new Map();
  const controls = element('div', '', 'workspace-files-controls');
  const search = element('input', '', 'workspace-files-search');
  search.type = 'search';
  search.placeholder = '按文件名搜索工作区…';
  const hiddenToggle = element('label', '', 'workspace-hidden-toggle');
  const hiddenBox = element('input');
  hiddenBox.type = 'checkbox';
  hiddenToggle.append(hiddenBox, element('span', '隐藏文件'));
  controls.append(search, hiddenToggle);
  const crumbs = element('div', '', 'workspace-breadcrumbs');
  const status = element('div', '', 'subtext');
  const transfers = element('div', '', 'workspace-transfers');
  const toolbar = element('div', '', 'workspace-batch');
  const list = element('div', '', 'workspace-files-list');
  const preview = element('div', '', 'workspace-file-preview');
  preview.hidden = true;
  root.append(tabs, controls, crumbs, toolbar, transfers, list, preview);
  content.append(root);

  const historyKey = 'morai:opened-files:' + JSON.stringify([machineId, base]);
  const recent = new Map();
  try {
    for (const file of JSON.parse(sessionStorage.getItem(historyKey) || '[]')) {
      if (typeof file?.relPath === 'string') recent.set(file.relPath, file);
    }
  } catch { /* Session storage may be unavailable. */ }

  let mode = initialPath ? 'recent' : defaultTab;
  let directory = '';
  let searchTimer, activePreview;
  let listing = 0;
  let selecting = false;
  let busy = false;
  const selection = new Map();
  const checkboxes = new Map();
  const valid = () => root.isConnected && (!current || current()) && base === agentBase() + '/threads/' + encodeURIComponent(threadId);
  const fileUrl = path => fileDownloadUrl(base, path);

  function button(label, run, style = 'action-button') {
    const el = element('button', label, style);
    el.type = 'button';
    el.onclick = run;
    return el;
  }
  for (const [id, label] of [['browse', '项目目录'], ['recent', '对话文件'], ['artifacts', '产出与改动文件']]) {
    const tab = button(label, () => { mode = id; void load(); });
    tabs.append(tab);
    buttons.set(id, tab);
  }

  const toggle = button('批量下载', () => {
    selecting = !selecting;
    if (!selecting) selection.clear();
    syncSelection();
  });
  const selectAll = button('全选本页', () => {
    const all = [...checkboxes.keys()].every(path => selection.has(path));
    for (const [path, { file }] of checkboxes) {
      if (all) selection.delete(path);
      else selection.set(path, file);
    }
    syncSelection();
  });
  const save = button('下载 ZIP', () => void downloadBatch(), 'action-button primary');
  toolbar.append(status, toggle, selectAll, save);
  root.dataset.backHandler = '';
  root.addEventListener('morai-back', event => {
    if (!preview.hidden) return; // Its cancel handler closes only the preview.
    if (selecting && !busy) toggle.click();
    else if (mode === 'browse' && search.value) {
      search.value = '';
      void load();
    } else if (mode === 'browse' && directory) {
      showDirectory(directory.split('/').slice(0, -1).join('/'), directory);
    } else return;
    event.preventDefault();
  });

  function syncSelection() {
    toggle.textContent = selecting ? '取消多选' : '批量下载';
    toggle.disabled = busy;
    selectAll.hidden = save.hidden = !selecting;
    selectAll.disabled = busy || !checkboxes.size;
    selectAll.textContent = checkboxes.size && [...checkboxes.keys()].every(path => selection.has(path)) ? '取消全选' : '全选本页';
    save.textContent = '下载 ZIP（' + selection.size + '）';
    save.disabled = busy || !selection.size;
    for (const [path, { check, single }] of checkboxes) {
      check.hidden = !selecting;
      check.checked = selection.has(path);
      check.disabled = busy;
      single.hidden = selecting;
    }
  }

  async function transfer(action) {
    const line = element('div');
    const message = element('div', '', 'subtext');
    message.setAttribute('role', 'status');
    const meter = transferMeter('下载进度');
    line.append(message, meter.root);
    for (const old of transfers.querySelectorAll('[data-finished]')) old.remove();
    transfers.append(line);
    const report = text => { message.textContent = text; message.hidden = !text; };
    meter.update();
    try {
      if (!valid()) throw Error('会话已切换，请重新打开文件。');
      await action(report, meter.update);
      return Boolean(message.textContent);
    } catch (error) {
      report(localizeError(error, '下载失败，请重试。'));
      return false;
    } finally {
      meter.hide();
      line.dataset.finished = '';
    }
  }

  async function downloadBatch() {
    if (busy || !selection.size) return;
    busy = true;
    const files = [...selection.values()];
    syncSelection();
    const ok = await transfer((report, update) => trackDownload('工作区文件.zip', null, progress => saveTransfer('工作区文件.zip', signal =>
      workspaceZip(files, (file, abort, progress) => {
        if (current && !current()) throw Error('会话已切换，批量下载已停止。');
        return fetchWorkspaceDownload(fileUrl(file.relPath), abort, (offset, attempt) => {
          report(attempt ? '正在续传 ' + file.name : '已恢复下载 ' + file.name);
        }, progress);
      }, signal, (loaded, total, i, file) => {
        progress(loaded, total, (i + 1) + '/' + files.length + ' · ' + file.name);
      }), report), update));
    busy = false;
    if (ok) { selection.clear(); selecting = false; }
    syncSelection();
  }

  function showDirectory(path, focus) {
    directory = path;
    mode = 'browse';
    search.value = '';
    if (focus?.split('/').at(-1).startsWith('.')) hiddenBox.checked = true;
    void load(focus);
  }
  function breadcrumbs(path) {
    crumbs.replaceChildren(button('根目录', () => showDirectory(''), 'crumb-btn'));
    const parts = path.split('/').filter(Boolean);
    parts.forEach((part, index) => {
      const target = parts.slice(0, index + 1).join('/');
      crumbs.append(element('span', '/', 'crumb-sep'), button(part, () => showDirectory(target), 'crumb-btn'));
    });
    crumbs.append(button('在电脑上打开', async () => {
      if (!valid()) return;
      try {
        await api(base + '/open-folder', { path });
        if (valid()) status.textContent = '已请求电脑打开此文件夹。';
      } catch (error) { if (valid()) status.textContent = error.message; }
    }, 'crumb-btn'));
  }

  function openPreview(path, fromMessage = false) {
    clearTimeout(searchTimer);
    const previous = document.activeElement;
    activePreview?.abort();
    preview.hidden = false;
    const parent = path.split('/').slice(0, -1).join('/');
    function back() {
      preview.hidden = true;
      preview.replaceChildren();
      if (fromMessage) void load();
      else previous?.focus({ preventScroll: true });
    }
    activePreview = openFilePreview({
      base, path, api, current: valid, panel: preview, back,
      onLoaded(size) {
        if (!fromMessage) return;
        recent.delete(path);
        recent.set(path, { relPath: path, name: path.split('/').at(-1), size });
        try { sessionStorage.setItem(historyKey, JSON.stringify([...recent.values()])); } catch {}
      },
      locate: () => showDirectory(parent, path),
      batch(size) {
        selecting = true;
        selection.set(path, { relPath: path, name: path.split('/').at(-1), size });
        if (fromMessage) showDirectory(parent, path);
        else { back(); syncSelection(); }
      }
    });
  }

  function appendRow(file, focus) {
    const { name, relPath, isDir } = file;
    const saved = !isDir && completedDownload(fileUrl(relPath));
    const missing = file.exists === false;
    const row = element('div', '', 'workspace-file-row');
    const main = button('', () => isDir ? showDirectory(relPath) : openPreview(relPath), 'workspace-file-main');
    main.disabled = missing && !(saved?.savedId && window.moraiFileSaver);
    const info = element('span', '', 'workspace-file-info');
    info.append(element('strong', name));
    if (mode !== 'browse' || search.value.trim()) info.append(element('small', relPath));
    else if (!isDir) info.append(element('small', formatBytes(file.size)));
    main.append(icon(isDir ? 'folder' : 'file'), info);
    if (mode === 'artifacts') {
      const counts = element('span', '', 'file-counts');
      if (file.added) counts.append(element('span', '+' + file.added, 'added'));
      if (file.removed) counts.append(element('span', '−' + file.removed, 'removed'));
      if (missing) counts.append(element('small', '已移走', 'subtext'));
      main.append(counts);
    }
    row.append(main);
    if (!isDir && !missing) {
      const check = element('input');
      check.type = 'checkbox';
      check.setAttribute('aria-label', '选择 ' + relPath);
      check.onchange = () => {
        if (check.checked) selection.set(relPath, file);
        else selection.delete(relPath);
        syncSelection();
      };
      const single = button(saved ? '再次下载' : '下载', async () => {
        single.disabled = true;
        await transfer((report, update) => downloadWorkspaceFile(fileUrl(relPath), name, report, null, update));
        single.disabled = false;
      });
      row.prepend(check);
      row.append(single);
      checkboxes.set(relPath, { check, single, file });
    }
    list.append(row);
    if (relPath === focus) {
      row.classList.add('is-located');
      requestAnimationFrame(() => {
        if (!row.isConnected) return;
        main.focus({ preventScroll: true });
        row.scrollIntoView({ block: 'nearest' });
      });
    }
  }

  async function load(focus) {
    const sequence = ++listing;
    clearTimeout(searchTimer);
    activePreview?.abort();
    preview.hidden = true;
    preview.replaceChildren();
    list.replaceChildren();
    checkboxes.clear();
    syncSelection();
    controls.hidden = crumbs.hidden = mode !== 'browse';
    for (const [id, tab] of buttons) tab.classList.toggle('primary', mode === id);
    status.textContent = '正在读取…';
    try {
      let files, truncated;
      if (mode === 'browse') {
        const params = new URLSearchParams();
        if (directory) params.set('path', directory);
        if (search.value.trim()) params.set('q', search.value.trim());
        if (hiddenBox.checked) params.set('hidden', '1');
        if (focus) params.set('focus', focus);
        breadcrumbs(directory);
        const data = await api(base + '/files?' + params);
        files = data.entries || [];
        truncated = data.truncated;
      } else if (mode === 'recent') {
        files = [...recent.values()].reverse();
      } else {
        files = (await api(base + '/artifacts')).files || [];
      }
      if (sequence !== listing || !valid()) return;
      status.textContent = files.length ? files.length + ' 项' + (truncated ? '（已截断）' : '') :
        mode === 'recent' ? '从对话中打开过的工作区文件会显示在这里。' :
        mode === 'artifacts' ? '本会话还没有检测到新建或修改的文件。' :
        search.value.trim() ? '没有找到匹配的文件。' : '当前目录为空。';
      for (const file of files) appendRow(file, focus);
      if (focus && !checkboxes.has(focus)) status.textContent = '已打开所在目录，未找到该文件。';
      syncSelection();
    } catch (error) {
      if (sequence === listing) status.textContent = localizeError(error, '读取文件列表失败。');
    }
  }
  hiddenBox.onchange = () => void load();
  downloadChanges.addEventListener('saved', ({ detail }) => {
    if (!valid()) return;
    const path = new URL(detail.url, location.href).searchParams.get('path');
    const entry = checkboxes.get(path);
    if (entry && fileUrl(path) === detail.url) entry.single.textContent = '再次下载';
  }, { signal: previewScope(root).signal });
  search.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void load(), 250);
  };
  if (initialDirectory !== undefined) showDirectory(initialDirectory);
  else if (initialPath) openPreview(initialPath, true);
  else void load();
}
