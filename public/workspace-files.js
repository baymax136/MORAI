import { canPreview, previewScope, setupPreviewDrawer } from './preview-drawer.js';
import { copyText, element } from './message.js';
import { icon, iconButton } from './icons.js';
import { localizeError } from './error-text.js';
import { codexVisualizationPath, parseWorkspaceLink, temporaryFilePath, workspaceLinkRelative } from './workspace-link.js';
import { fetchWorkspaceDownload, prepareVideoFile, workspaceZip } from './workspace-download.js';
async function openWorkspaceWeb(options) {
  try {
    const module = await import('./workspace-web.js?v=share-1');
    if (!options.signal?.aborted && options.current()) module.openWorkspaceWeb(options);
  } catch {
    if (!options.signal?.aborted && options.current()) window.alert('网页预览加载失败，请重试。');
  }
}
import { openShareLinks } from './share-links.js';
import { taskHistory } from './task-history.js';

// iPadOS can request the desktop site and report itself as a touch-capable Mac.
const appleMobile = /iPad|iPhone|iPod|CriOS/i.test(navigator.userAgent) ||
  navigator.maxTouchPoints > 1 && (navigator.platform === 'MacIntel' || /Macintosh/.test(navigator.userAgent));
function appleVideoType(name) {
  if (!appleMobile || window.moraiFileSaver) return;
  const ext = /\.(mp4|m4v|mov|webm|mkv|ogv)$/i.exec(name)?.[1].toLowerCase();
  if (ext) return 'video/' + ({ m4v: 'mp4', mov: 'quicktime', mkv: 'x-matroska', ogv: 'ogg' }[ext] || ext);
}
const videoSaveHint = '在系统分享菜单中选「存储到“文件”」或选择播放器。';
const videoHistoryHint = '点文件名查看电脑上的当前版本。本机副本请到「文件」App 搜索文件名。';
const mobileFiles = () => appleMobile || window.moraiFileSaver || window.__moraiAndroid ||
  /Android/i.test(navigator.userAgent) || matchMedia('(pointer: coarse)').matches;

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
let indicator, downloadMachineName;
export function setDownloadMachine(getId, button, getName) {
  downloadMachine = getId;
  downloadMachineName = getName;
  indicator = button;
  return refreshDownloads;
}
function refreshDownloads(eventDetail = null) {
  downloadChanges.dispatchEvent(new CustomEvent('change', { detail: eventDetail }));
  if (!indicator) return;
  const active = downloadRows().filter(item => item.status === '下载中');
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
const history = taskHistory('morai:downloads:', loadDownloads);
const downloadChanges = new EventTarget();

function downloadRows() {
  return history.all().flatMap(group => group.rows);
}

export function getDownloadsSnapshot() {
  const rows = downloadRows();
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
  return history.get(downloadMachine());
}

function loadDownloads(key) {
  let rows = [];
  try { rows = JSON.parse(localStorage.getItem(key) || '[]').filter(row => typeof row?.name === 'string'); } catch {}
  for (const row of rows) {
    if (row.status !== '下载中') continue;
    if (row.taskId && window.moraiBackgroundDownloads) {
      queueMicrotask(() => void runTracked(key, rows, row, update =>
        observeTask(row, update, 'status')).catch(() => {}));
    } else {
      row.status = '已中断';
    }
  }
  return rows;
}

function persistDownloads(key, rows) {
  try {
    if (rows.length) localStorage.setItem(key, JSON.stringify(rows.slice(0, 80)));
    else localStorage.removeItem(key);
    return true;
  } catch { return false; }
}

function forgetDownloads(removed) {
  for (const row of removed) if (row.taskId) void nativeTask('forget', row.taskId).catch(() => {});
  const ids = removed.map(row => row.savedId).filter(id => typeof id === 'string' && id);
  // Never send a history operation to the file writer, which may be busy.
  if (ids.length) {
    try { window.moraiDownloadHistory?.postMessage(JSON.stringify(ids)); } catch {}
  }
}

// Multiple versions of this module can coexist in an older direct connection.
// Route replies by token so polling one task never steals another task's reply.
function nativeTask(action, id, options) {
  const bridge = window.moraiBackgroundDownloads;
  if (!bridge) return Promise.reject(Error('请在安卓版中继续下载。'));
  const key = Symbol.for('morai.download.requests');
  if (!window[key]) {
    const requests = window[key] = new Map();
    bridge.onmessage = event => {
      const result = JSON.parse(event.data);
      requests.get(result.token)?.(result);
    };
  }
  return new Promise((resolve, reject) => {
    const token = taskId();
    const finish = (result, error) => {
      clearTimeout(timeout);
      window[key].delete(token);
      if (error) reject(error);
      else resolve(result);
    };
    const timeout = setTimeout(() => finish(null, Object.assign(Error('未收到下载任务状态。'), { timeout: true })), 15000);
    window[key].set(token, result => finish(result, result.state ? null : Error(result.error || '下载任务不可用。')));
    try { bridge.postMessage(JSON.stringify({ action, id, token, ...options })); }
    catch (error) { finish(null, error); }
  });
}

function taskId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // randomUUID needs a secure context, while direct LAN connections can be HTTP.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (byte, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('');
}

async function observeTask(row, update, action, files, profile = action !== 'status' ? window.__moraiRelay?.getActiveProfile?.() : undefined) {
  if (profile) {
    row.source = profile.machineName;
    row.sourceHostId = profile.hostId;
  }
  const titles = { choosing: '请选择保存位置', queued: '等待下载', running: row.name, saving: '正在保存' };
  let attempts = 0;
  for (;;) {
    let result;
    try {
      result = await nativeTask(action, row.taskId, action === 'status' ? undefined :
        { name: row.name, archive: !row.url, files, profile });
      attempts = 0;
    } catch (error) {
      // The UI can sleep between sending a request and receiving a reply.
      // Reconcile by id after waking; never submit the same file twice.
      if (error.timeout && (document.hidden || ++attempts < 3)) {
        action = 'status';
        continue;
      }
      if (action === 'start' && !error.timeout) delete row.taskId;
      throw error;
    }
    row.stage = result.state;
    row.restart = Boolean(result.restart);
    const title = titles[result.state] || row.name;
    update(result.loaded || 0, result.total || 0, row.source ? row.source + ' · ' + title : title);
    switch (result.state) {
      case 'done': return result.savedId;
      case 'cancelled': return false;
      case 'paused': return { paused: true, message: result.error };
      case 'missing':
        delete row.taskId;
        throw Error('未找到原下载任务，请重新下载。');
      case 'failed': throw Error(result.error || '下载失败，请重试。');
    }
    action = 'status';
    await new Promise(resolve => setTimeout(resolve, document.hidden ? 2000 : 450));
  }
}

async function trackDownload(name, url, run, progress, fields) {
  const { id, key, rows } = downloads();
  const profile = window.__moraiRelay?.getActiveProfile?.();
  const row = { name, url: url?.startsWith('/api/') ? url : null, time: Date.now(), status: '下载中',
    source: downloadMachineName?.(id) || profile?.machineName, sourceHostId: profile?.hostId, ...fields };
  rows.unshift(row);
  const finished = rows.length > 80 ? rows.findLastIndex(item => item.status !== '下载中') : -1;
  const expired = finished >= 0 ? rows.splice(finished, 1) : [];
  if (expired.length && persistDownloads(key, rows)) forgetDownloads(expired);
  return runTracked(key, rows, row, run, progress);
}

async function runTracked(key, rows, row, run, progress) {
  row.status = '下载中';
  row.updatedAt = Date.now();
  delete row.error;
  persistDownloads(key, rows);
  refreshDownloads();
  try {
    const saved = await run((loaded, total, title) => {
      Object.assign(row, { loaded, total, title });
      refreshDownloads();
      progress?.(loaded, total, title);
    }, row);
    row.status = saved === false ? '已取消' : saved?.paused ? '已暂停' : '已完成';
    if (saved?.message) row.error = saved.message;
    if (typeof saved === 'string') row.savedId = saved;
    if (saved?.handoff) row.handoff = saved.handoff;
    if (row.status === '已完成' && row.url && downloads().key === key) {
      downloadChanges.dispatchEvent(new CustomEvent('saved', { detail: row }));
    }
    if (row.status === '已完成') {
      downloadChanges.dispatchEvent(new CustomEvent('change', { detail: { type: 'done', row, otherMachine: downloads().key !== key } }));
    }
    return saved;
  } catch (error) {
    row.status = '下载失败';
    row.error = error.message;
    downloadChanges.dispatchEvent(new CustomEvent('change', { detail: { type: 'error', row, error, otherMachine: downloads().key !== key } }));
    throw error;
  } finally {
    row.updatedAt = Date.now();
    if (persistDownloads(key, rows) && row.taskId && ['已取消', '已完成'].includes(row.status)) {
      void nativeTask('ack', row.taskId).catch(() => {});
    }
    refreshDownloads();
  }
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
  const list = element('div', '', 'task-history-list');
  const status = element('p', '', 'subtext');
  status.role = 'status';
  const header = element('div', '', 'setting-row download-history-header');
  const count = element('span', '', 'subtext');
  const clear = element('button', '清空记录', 'action-button');
  clear.type = 'button';
  clear.onclick = () => remove();
  header.append(count, clear);
  content.replaceChildren(header, status, list);
  if (appleMobile) header.after(element('p', videoHistoryHint, 'subtext'));
  function remove(target) {
    if (!list.isConnected) return;
    const groups = history.all();
    const removed = groups.flatMap(g => g.rows.filter(row => row.status !== '下载中' && (!target || row === target)));
    if (!removed.length) return;
    const question = target ? '删除「' + target.name + '」的下载记录？' :
      '清空所有电脑的 ' + removed.length + ' 条下载记录？';
    const partial = removed.some(item => item.taskId && !item.savedId && item.status !== '已取消');
    if (!window.confirm(question + (partial ? '未完成的下载进度将被删除。' : '') + '已保存的文件和正在进行的下载都会保留。')) return;
    if (!list.isConnected) return;
    // Keep the same array and active row objects held by pending transfers.
    status.replaceChildren();
    const discarded = new Set(removed);
    for (const { key, rows } of groups) {
      const keep = rows.filter(row => !discarded.has(row));
      if (keep.length === rows.length) continue;
      if (!persistDownloads(key, keep)) {
        status.textContent = '无法保存更改，请检查本地存储后重试。';
        continue;
      }
      forgetDownloads(rows.filter(row => discarded.has(row)));
      rows.splice(0, rows.length, ...keep);
    }
    refresh();
    refreshDownloads();
  }
  function switchHint(group) {
    status.textContent = '请先切换到「' + group.name + '」再访问原文件。';
  }
  async function open(group, row, external = false) {
    const { key } = group;
    if (!list.isConnected) return;
    if (downloads().key !== key) {
      if (row.savedId && window.moraiFileSaver) return openWithApp(row, { status, current: () => list.isConnected });
      return switchHint(group);
    }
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
    if (!list.isConnected || !list.closest('dialog[open]')) return;
    const groups = history.groups(downloadMachine(), downloadMachineName);
    const visible = groups.flatMap(g => g.rows);
    const next = JSON.stringify(groups);
    if (signature !== next) {
      signature = next;
      list.replaceChildren();
      count.textContent = '共 ' + visible.length + ' 条记录';
      clear.disabled = !visible.some(row => row.status !== '下载中');
      if (!visible.length) list.append(element('p', '尚无下载记录。', 'subtext'));
      for (const group of groups) {
        const section = history.section(group);
        list.append(section);
        for (const row of group.rows) renderRow(section, group, row);
      }
    }
    if (visible.some(row => row.status === '下载中')) timer = setTimeout(refresh, 350);
  }
  function renderRow(section, group, row) {
    const { key, rows } = group;
    const button = element('button', row.name, 'sheet-action');
    button.type = 'button';
    button.disabled = row.status !== '已完成';
    button.onclick = () => void open(group, row).catch(error => { status.textContent = error.message; });
    const entry = element('div', '', 'setting-row download-history-entry');
    const info = element('div');
    const state = row.status === '已完成' && appleMobile && !row.savedId
      ? row.handoff === 'share' ? '已交给系统分享' : '已交给浏览器，保存位置未确认'
      : row.status;
    info.append(button, element('p', new Date(row.time).toLocaleString() + ' · ' + state, 'subtext'));
    entry.append(info);
    section.append(entry);
    if (row.taskId && row.loaded > 0 && !row.restart && ['已暂停', '下载失败'].includes(row.status)) {
      const size = formatBytes(row.loaded) + (row.total ? ' / ' + formatBytes(row.total) : '');
      info.append(element('p', '已下载 ' + size, 'subtext'));
    }
    if (row.error) info.append(element('p', row.error, 'subtext'));
    if (row.taskId && row.status === '下载中' && ['queued', 'running'].includes(row.stage)) {
      const pause = element('button', '暂停', 'action-button');
      pause.type = 'button';
      pause.onclick = () => void nativeTask('pause', row.taskId).catch(error => { status.textContent = error.message; });
      info.append(pause);
    }
    if (['已中断', '下载失败', '已暂停'].includes(row.status) &&
        ((row.taskId && window.moraiBackgroundDownloads) || row.url?.startsWith('/api/'))) {
      const resume = row.taskId && window.moraiBackgroundDownloads;
      const resumeLabel = resume && (row.loaded || row.status === '已暂停') ? '继续下载' : '重试';
      const retry = element('button', row.restart ? '重新下载' : resumeLabel, 'action-button');
      retry.type = 'button';
      retry.onclick = async () => {
        if (!rows.includes(row) || row.status === '下载中' || !list.isConnected) return;
        let profile;
        if (downloads().key !== key) {
          if (!resume) return switchHint(group);
          const hostId = row.sourceHostId || (await nativeTask('status', row.taskId).catch(() => null))?.host;
          profile = hostId && window.__moraiRelay?.getDownloadProfile?.(hostId);
          if (!profile || profile.hostId !== hostId) return switchHint(group);
          if (!rows.includes(row) || row.status === '下载中' || !list.isConnected) return;
        }
        retry.disabled = true;
        const result = resume
          ? runTracked(key, rows, row, update => observeTask(row, update, 'retry', undefined, profile))
          : downloadWorkspaceFile(row.url, row.name, text => { status.textContent = text; });
        refresh();
        void result.catch(error => { status.textContent = error.message; }).finally(refresh);
      };
      info.append(retry);
    }
    if (row.status !== '下载中') {
      const erase = iconButton('trash', '删除记录 · ' + row.name);
      erase.classList.add('download-history-delete');
      erase.onclick = () => remove(row);
      entry.append(erase);
    }
    if (row.status === '已完成' && row.savedId && row.url && window.moraiFileSaver) {
      const external = element('button', '用其他应用打开已保存的文件', 'action-button');
      external.type = 'button';
      external.onclick = () => void open(group, row, true).catch(error => { status.textContent = error.message; });
      info.append(external);
    }
    if (row.status === '下载中') {
      const meter = transferMeter(row.name);
      meter.update(row.loaded, row.total, row.title);
      info.append(meter.root);
    }
  }
  refresh();
  return { refresh, stop: () => clearTimeout(timer) };
}

export function showDownloads({ showSheet, api }) {
  return renderDownloadsPanel(showSheet('下载记录与进度'), { api });
}

function startBackground(name, url, files, report, progress) {
  return trackDownload(name, url, async (update, row) => {
    report('请选择文件的保存位置。');
    const saved = await observeTask(row, update, 'start', files);
    report(saved?.paused ? '下载已暂停，可在消息中心继续。' : saved ? '已保存 ' + name : '');
    return saved;
  }, progress, { taskId: taskId() });
}

async function withDownloadConnection(run) {
  const connection = window.__moraiRelay?.openDownload?.();
  try { return await run(connection?.fetch); }
  finally { connection?.close(); }
}

export function downloadWorkspaceFile(url, name, report = () => {}, cached, progress) {
  if (window.moraiBackgroundDownloads && url?.startsWith('/api/')) {
    return startBackground(name, url, [{ url }], report, progress);
  }
  return trackDownload(name, url, update => cached ? saveFile(url, name, report, cached, update)
    : withDownloadConnection(request => saveFile(url, name, report, cached, update, request)), progress);
}

async function saveFile(url, name, report, cached, progress, request) {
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
    }, saver ? undefined : progress, undefined, request);
  return saveTransfer(name, fetchFile, report, progress);
}

// iOS may silently consume a hidden-frame download. Keep the prepared File in
// the drawer so a real tap can share it or use a visible browser download.
function setupAppleSave({ name, type, url, cached, box, download, external, report, saving, valid, signal, prepare, playback }) {
  let file;
  const video = type?.startsWith('video/');
  const hint = video ? videoSaveHint : '点「存储或分享」，选择「存储到“文件”」或可打开这个文件的应用。';
  const browser = element('a', '浏览器下载', 'action-button');
  browser.style.cssText = 'display:inline-flex;align-items:center;text-decoration:none';
  browser.download = name;
  browser.target = '_blank';
  browser.rel = 'noopener';
  browser.onclick = event => {
    if (!valid()) return event.preventDefault();
    void trackDownload(name, url, () => ({ handoff: 'browser' }));
    report('请在浏览器中确认保存，或点分享按钮，选择「存储到“文件”」。');
  };
  external.textContent = '存储或分享';
  external.title = hint;
  external.onclick = async () => {
    if (!valid() || !file) return;
    external.disabled = true;
    try {
      await trackDownload(name, url, async () => {
        try {
          await navigator.share({ files: [file] });
          report('如已选择「存储到“文件”」，请到所选文件夹查看。');
          return { handoff: 'share' };
        } catch (error) {
          if (error.name === 'AbortError') return false;
          throw Error('系统分享未能打开，请尝试「浏览器下载」。');
        }
      });
    } catch (error) { report(error.message); }
    finally { external.disabled = false; }
  };
  function ready(value) {
    file = value;
    const src = URL.createObjectURL(file);
    signal.addEventListener('abort', () => URL.revokeObjectURL(src), { once: true });
    browser.href = src;
    download.replaceWith(browser);
    let share = false;
    try { share = navigator.share && navigator.canShare?.({ files: [file] }); } catch {}
    external.hidden = !share;
    external.classList.add('primary');
    browser.classList.toggle('primary', !share);
    report(share ? hint : '点「浏览器下载」，然后在浏览器中确认保存位置。');
    if (video && !cached) {
      const player = element('video', '', 'workspace-preview-image');
      player.controls = player.playsInline = true;
      player.preload = 'metadata';
      player.onerror = () => { if (valid()) box.replaceChildren(element('p', '当前设备无法预览此格式。', 'subtext')); };
      player.src = src;
      box.replaceChildren(player);
    }
  }
  if (cached) return ready(new File([cached], name, { type }));
  download.disabled = false;
  download.onclick = async () => {
    if (!valid()) return;
    download.disabled = true;
    saving.update();
    report('正在准备文件，请保持此页打开。完成后可选择保存位置。');
    playback?.abort();
    const player = box.querySelector('video');
    if (player) {
      player.pause();
      player.removeAttribute('src');
      player.load();
    }
    box.replaceChildren();
    try {
      const response = await fetchWorkspaceDownload(url, signal, undefined, saving.update);
      const value = await prepareVideoFile(response, name, type, signal);
      if (valid()) ready(value);
    } catch (error) {
      if (valid()) report(error.name === 'QuotaExceededError' ? '空间不足，请清理设备存储后重试。' :
        localizeError(error, '准备文件失败，请重试。'));
    } finally { download.disabled = false; saving.hide(); }
  };
  if (prepare) void download.onclick();
}

// Workspace entries are relative. An absolute target only grants a preview
// of one file, never folder navigation, project hosting or a ZIP root.
const standalonePath = path => /^(?:[a-z]:)?\//i.test(path);

function chooseFileAccess(box, { path, folder }, signal) {
  const card = element('div', '', 'workspace-size-choice workspace-access');
  const title = element('strong', '允许读取工作区外的文件？');
  const machine = downloadMachineName?.(downloadMachine());
  const target = element('code', path);
  target.setAttribute('data-no-ui-i18n', '');
  card.append(title);
  if (machine) card.append(element('span', machine, 'subtext'));
  card.append(target, element('p', '默认只授权此文件。授权保存在电脑上，其他会话也可使用，可在「浏览文件 → 文件授权」撤销。', 'subtext'));
  const includeFolder = element('input');
  includeFolder.type = 'checkbox';
  if (folder) {
    const label = element('label');
    const location = element('code', folder);
    location.setAttribute('data-no-ui-i18n', '');
    label.append(includeFolder, element('span', '允许读取所在文件夹和子文件夹中的文件'), location);
    card.append(label);
  }
  const cancel = element('button', '取消', 'action-button');
  const allow = element('button', '授权并打开', 'action-button primary');
  cancel.type = allow.type = 'button';
  card.append(cancel, allow);
  box.replaceChildren(card);
  cancel.focus({ preventScroll: true });
  return new Promise(resolve => {
    const finish = scope => {
      signal.removeEventListener('abort', abort);
      card.remove();
      resolve(scope);
    };
    const abort = () => finish(null);
    signal.addEventListener('abort', abort, { once: true });
    cancel.onclick = abort;
    allow.onclick = () => finish(includeFolder.checked ? 'folder' : 'file');
  });
}

function openFilePreview({ base, path, api, current, panel, back, locate, batch, onLoaded, saved, prepare }) {
  const name = path.split('/').at(-1);
  const videoType = appleVideoType(name);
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
  let fileSize, mime, unavailable, appleSave = Boolean(videoType);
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
  const playback = videoType ? new AbortController() : scope;
  if (videoType) signal.addEventListener('abort', () => playback.abort(), { once: true });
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
  const runWeb = media => openWorkspaceWeb({ base, api, current: valid, signal, file: path, media });
  const standalone = standalonePath(path);
  const html = /\.x?html?$/i.test(name) && !standalone;
  if (!standalone && (html || /\.(mp4|webm|m4v|mov|ogv|mkv|mp3|wav|m4a|ogg|flac|aac)$/i.test(name))) {
    const share = element('button', '分享链接', 'action-button');
    share.type = 'button';
    share.onclick = () => openShareLinks({ api, base, current: valid, signal, project: { file: path } });
    actions.prepend(share);
  }
  if (html) {
    const run = element('button', '运行网页', 'action-button primary');
    run.type = 'button';
    run.onclick = () => runWeb(false);
    actions.prepend(run);
  }
  function syncActions() {
    if (videoType) {
      download.textContent = '准备保存视频';
      download.classList.add('primary');
      download.disabled = true;
      external.hidden = true;
      return;
    }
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
    if (appleSave || detail.url !== downloadUrl || !valid()) return;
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
  async function save(open) {
    if (current && !current()) return report('会话已切换，请重新打开文件。');
    if (download.disabled) return;
    download.disabled = true;
    saving.update();
    try {
      const result = await downloadWorkspaceFile(downloadUrl, name, report, saved ? undefined : cached, saving.update);
      if (!open || !valid() || result === false || result?.paused) return;
      if (typeof result === 'string' && window.moraiFileSaver) {
        if (document.visibilityState === 'visible') await external.onclick();
        else report('已保存，点「用其他应用打开」查看。');
      } else report('已交给浏览器保存。完成后可在系统「文件」中打开。');
    }
    catch (error) { report(localizeError(error, '下载文件失败。')); }
    finally { download.disabled = false; saving.hide(); }
  }
  download.onclick = () => save(false);
  function choose(data) {
    if (!mobileFiles() || !canPreview(name) || data.size <= 5 * 1024 ** 2 || !Number.isFinite(data.size)) return;
    // Text excerpts and an existing streaming player are available immediately.
    if (data.text != null && !(html && data.truncated)) return;
    if (saved?.status === '已完成' && videoType && navigator.serviceWorker?.controller) return;
    reading.hide();
    const card = element('div', '', 'workspace-size-choice');
    const preview = element('button', '预览', 'action-button primary');
    const saveOpen = element('button', '下载后打开', 'action-button');
    preview.type = saveOpen.type = 'button';
    const prompt = element('strong', formatBytes(data.size) + ' · 选择打开方式');
    const note = element('p', html ? '要加载游戏、视频等资源，可直接点「运行网页」。' :
      '预览会从电脑读取文件。也可以先保存到本机。', 'subtext');
    card.append(prompt, note, preview, saveOpen);
    box.append(card);
    download.hidden = true;
    return new Promise(resolve => {
      function finish(choice) {
        signal.removeEventListener('abort', cancel);
        download.hidden = false;
        card.remove();
        resolve(choice);
      }
      const cancel = () => finish('cancel');
      signal.addEventListener('abort', cancel, { once: true });
      preview.onclick = () => finish('preview');
      saveOpen.onclick = () => finish('save');
    });
  }
  void (async () => {
    try {
      reading.update();
      const fetchPreview = () => api(url + '&preview=1', undefined, { signal, onProgress: reading.update });
      let data;
      try { data = await fetchPreview(); }
      catch (error) {
        const { permission } = error;
        if (!standalone || error.code !== 'FILE_ACCESS_REQUIRED' || !permission?.id || permission.path !== path) throw error;
        if (!valid()) return;
        reading.hide();
        actions.hidden = true;
        const choice = await chooseFileAccess(box, permission, signal);
        if (!valid()) return;
        if (!choice) return close.click();
        reading.update();
        await api('/api/file-access', { action: 'grant', id: permission.id, scope: choice }, { signal });
        if (!valid()) return;
        data = await fetchPreview();
        actions.hidden = false;
      }
      if (signal.aborted) return;
      if (current && !current()) { dialog?.close(); return; }
      fileSize = data.size;
      mime = data.mime;
      onLoaded?.(data.size);
      size.textContent = formatBytes(data.size) + (data.truncated
        ? (/\.x?html?$/i.test(name) ? '（源码仅前 256 KB）' : '（仅前 256 KB）') : '');
      box.replaceChildren();
      if (videoType && prepare) return;
      const choice = await choose(data);
      if (!valid() || choice === 'cancel') return;
      if (choice === 'save' && appleMobile && !window.moraiFileSaver) {
        prepare = appleSave = true;
        external.hidden = true;
        return;
      }
      if (choice === 'save') {
        await save(true);
        if (!valid()) return;
        const again = element('button', '预览', 'action-button');
        again.type = 'button';
        box.append(again);
        await new Promise(resolve => {
          again.onclick = resolve;
          signal.addEventListener('abort', resolve, { once: true });
        });
        if (!valid()) return;
        again.remove();
      }
      const media = /^(video|audio)\//.test(data.mime);
      if (choice && !standalone && (media && window.moraiWorkspaceWeb && window.__moraiRelay?.active || html)) {
        const run = element('button', media ? '重新播放' : '重新运行网页', 'action-button');
        run.type = 'button';
        run.onclick = () => runWeb(media);
        box.append(run);
        run.click();
        return;
      }
      const { renderPreview } = await import('./workspace-preview.js?v=file-access-1');
      if (!valid() || playback.signal.aborted) return;
      await renderPreview(box, { ...data, name }, url, playback.signal, value => { cached = value; }, reading.update, message => {
        if (!valid()) return;
        if (videoType) {
          box.replaceChildren(element('p', message, 'subtext'), element('p', '可点「准备保存视频」加载完整视频。', 'subtext'));
          return;
        }
        unavailable = message;
        syncActions();
      }, Boolean(choice));
    } catch (err) {
      if (!signal.aborted) box.textContent = standalone && err.message === '此文件不在当前会话的工作区内。'
        ? '这台电脑尚不支持文件授权，请先更新电脑端 MORAI。' : localizeError(err, '预览失败，请下载后查看。');
    } finally {
      reading.hide();
      if (appleSave && valid()) setupAppleSave({
        name, type: videoType || mime, url: downloadUrl, cached, box, download, external, report, saving, valid, signal, prepare,
        playback: videoType ? playback : null
      });
    }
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
  const visual = codexVisualizationPath(link.path);
  const standalone = temporaryFilePath(link.path) || visual;
  const rootPath = cwd?.replace(/\\/g, '/').replace(/^\/\/\?\/([a-z]:\/)/i, '$1').replace(/\/+$/, '');
  if (!relative && openDirectory && rootPath && (link.path === rootPath ||
      /^[a-z]:\//i.test(rootPath) && rootPath.toLowerCase() === link.path.toLowerCase())) {
    event.preventDefault();
    if (current()) openDirectory('');
    return;
  }
  // Plain Markdown links on macOS can be local paths or site routes.
  // Leave web routes such as /api/... alone.
  if (!relative && !link.explicit && !standalone && !/^\/(?:Users|Volumes|home|mnt|media)\//.test(link.path)) return;

  event.preventDefault();
  if (anchor.hasAttribute('aria-busy')) return;
  anchor.setAttribute('aria-busy', 'true');
  const reportIfCurrent = (message, error) => {
    if (current()) report(message, error);
  };
  try {
    if (!relative && !standalone && !cwd) {
      const { root } = await api(`${base}/files`);
      relative = workspaceLinkRelative(link, root);
    }
    if (!current()) return;
    if (!relative || visual && link.path.includes('/.codex/visualizations/')) {
      // Only the host has the original conversation and can grant access.
      if (openFile) return openFile(link.path);
      openFilePreview({ base, path: link.path, api, current });
      return;
    }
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
  for (const [id, label] of [['browse', '项目目录'], ['recent', '对话文件'], ['artifacts', '产出与改动文件'], ['access', '文件授权']]) {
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
  const sheetScope = previewScope(root);
  const web = button('网页调试', () => openWorkspaceWeb({ base, api, current: valid, signal: sheetScope.signal }));
  toolbar.append(status, web, toggle, selectAll, save);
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
    toggle.hidden = mode === 'access';
    web.hidden = selecting || toggle.hidden;
    toggle.textContent = selecting ? '取消多选' : '批量下载';
    toggle.disabled = busy;
    selectAll.hidden = save.hidden = !selecting || toggle.hidden;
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
    const files = [...selection.values()].map((file, index) => {
      const visual = codexVisualizationPath(file.relPath);
      if (!visual && standalonePath(file.relPath)) {
        const prefix = temporaryFilePath(file.relPath) ? 'temp/' : 'references/';
        return { ...file, sourcePath: file.relPath, relPath: prefix + (index + 1) + '/' + file.name };
      }
      return visual ? { ...file, sourcePath: file.relPath, relPath: 'visualizations/' + visual.date + '/' + visual.name } : file;
    });
    syncSelection();
    const ok = await transfer((report, update) => {
      const name = '工作区文件.zip';
      if (window.moraiBackgroundDownloads) {
        const entries = files.map(file => ({
          url: fileUrl(file.sourcePath || file.relPath), relPath: file.relPath, size: file.size
        }));
        return startBackground(name, null, entries, report, update);
      }
      return trackDownload(name, null, progress => withDownloadConnection(request => saveTransfer(name, signal =>
        workspaceZip(files, (file, abort, entryProgress) => {
          return fetchWorkspaceDownload(fileUrl(file.sourcePath || file.relPath), abort, (offset, attempt) => {
            report(attempt ? '正在续传 ' + file.name : '已恢复下载 ' + file.name);
          }, entryProgress, undefined, request);
        }, signal, (loaded, total, i, file) => {
          progress(loaded, total, (i + 1) + '/' + files.length + ' · ' + file.name);
        }), report)), update);
    });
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

  function openPreview(path, fromMessage = false, prepare = false) {
    clearTimeout(searchTimer);
    const previous = document.activeElement;
    activePreview?.abort();
    preview.hidden = false;
    const parent = path.split('/').slice(0, -1).join('/');
    const standalone = standalonePath(path);
    function back() {
      preview.hidden = true;
      preview.replaceChildren();
      if (fromMessage) void load();
      else previous?.focus({ preventScroll: true });
    }
    activePreview = openFilePreview({
      base, path, api, current: valid, panel: preview, back, prepare,
      onLoaded(size) {
        if (!fromMessage) return;
        recent.delete(path);
        recent.set(path, { relPath: path, name: path.split('/').at(-1), size });
        try { sessionStorage.setItem(historyKey, JSON.stringify([...recent.values()])); } catch {}
      },
      locate: standalone ? undefined : () => showDirectory(parent, path),
      batch(size) {
        selecting = true;
        selection.set(path, { relPath: path, name: path.split('/').at(-1), size });
        if (fromMessage && !standalone) showDirectory(parent, path);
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
      const video = appleVideoType(name);
      const single = button(video ? '保存视频' : saved ? '再次下载' : '下载', async () => {
        if (video) return openPreview(relPath, false, true);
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

  function showAccess(entries, sequence) {
    status.textContent = entries.length ? '已授权的文件和文件夹可跨会话使用。' : '打开工作区外的文件链接时，可以在预览页授权。';
    for (const entry of entries) {
      const row = element('div', '', 'workspace-file-row workspace-access-entry');
      const folder = entry.scope === 'folder';
      const info = element('div', '', 'workspace-file-info');
      const path = element('code', entry.path);
      path.setAttribute('data-no-ui-i18n', '');
      info.append(element('span', folder ? '文件夹及子文件夹' : '单个文件', 'subtext'), path);
      const revoke = button('撤销授权', async () => {
        if (!valid() || sequence !== listing) return;
        revoke.disabled = true;
        try {
          await api('/api/file-access', { action: 'revoke', id: entry.id }, { signal: sheetScope.signal });
          if (valid() && sequence === listing) void load();
        } catch (error) {
          if (valid() && sequence === listing) status.textContent = localizeError(error, '撤销授权失败。');
          revoke.disabled = false;
        }
      });
      row.append(icon(folder ? 'folder' : 'file'), info, revoke);
      list.append(row);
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
      if (mode === 'access') {
        const { entries } = await api('/api/file-access', undefined, { signal: sheetScope.signal });
        if (sequence === listing && valid()) showAccess(entries, sequence);
        return;
      }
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
      if (sequence === listing) status.textContent = mode === 'access' && error.status === 404
        ? '这台电脑尚不支持文件授权，请先更新电脑端 MORAI。' : localizeError(error, '读取文件列表失败。');
    }
  }
  hiddenBox.onchange = () => void load();
  downloadChanges.addEventListener('saved', ({ detail }) => {
    if (!valid()) return;
    const path = new URL(detail.url, location.href).searchParams.get('path');
    const entry = checkboxes.get(path);
    if (entry && !appleVideoType(entry.file.name) && fileUrl(path) === detail.url) entry.single.textContent = '再次下载';
  }, { signal: sheetScope.signal });
  search.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void load(), 250);
  };
  if (initialDirectory !== undefined) showDirectory(initialDirectory);
  else if (initialPath) openPreview(initialPath, true);
  else void load();
}
