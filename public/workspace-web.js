import { element } from './message.js';
import * as sharing from './share-links.js';

let active;

// The native loopback tries the pinned LAN route before asking this trusted
// shell for a tunnel. The project gets only an ordinary loopback HTTP URL.
function mobileBrowser(pipe, signal, current, onExit, onError, onShare) {
  let resolve, reject, endpoint;
  const ready = new Promise((yes, no) => { resolve = yes; reject = no; });
  const sockets = new Map();
  const command = (action, id, extra) => pipe.postMessage(JSON.stringify({ action, id, ...extra }));
  const timer = setTimeout(() => reject(Error('无法启动网页窗口，请更新安卓系统 WebView。')), 8000);
  function end(id) {
    const ws = sockets.get(id);
    if (!ws) return;
    sockets.delete(id);
    ws.close();
    command('end', id);
  }
  pipe.onmessage = ({ data }) => {
    if (signal.aborted) return;
    if (!current()) return onExit();
    if (data instanceof ArrayBuffer) {
      const id = new DataView(data).getUint32(0);
      const ws = sockets.get(id);
      if (ws?.readyState === 1) ws.send(data.slice(4));
      else if (ws?.readyState === 0) ws.pending.push(data.slice(4));
      return;
    }
    const { action, id, webWindow, webLan } = JSON.parse(data);
    if (action === 'listening') { clearTimeout(timer); return resolve({ phonePort: id, webWindow, webLan }); }
    if (action === 'closed') return onExit();
    if (action === 'share') {
      const resume = () => { if (!signal.aborted) command('resume'); };
      const sheet = onShare();
      if (sheet) sheet.addEventListener('close', resume, { once: true });
      else resume();
      return;
    }
    if (action === 'failed') return onError(Error('手机网页窗口已断开，请重试。'));
    if (action === 'end') return end(id);
    if (action === 'written') {
      const ws = sockets.get(id);
      if (ws?.readyState === 1) ws.send('written');
    }
    if (action !== 'connect') return;
    if (!endpoint) return command('end', id);
    const ws = new WebSocket(endpoint);
    sockets.set(id, ws);
    ws.binaryType = 'arraybuffer';
    ws.pending = [];
    ws.onopen = () => {
      for (const item of ws.pending.splice(0)) ws.send(item);
    };
    ws.onmessage = event => {
      if (!sockets.has(id)) return;
      if (event.data === 'read') return command('read', id);
      const route = ws.webRoute || 'paired';
      if (ws.reportedRoute !== route) {
        ws.reportedRoute = route;
        command('route', id, { route });
      }
      const packet = new Uint8Array(4 + event.data.byteLength);
      new DataView(packet.buffer).setUint32(0, id);
      packet.set(new Uint8Array(event.data), 4);
      pipe.postMessage(packet.buffer);
    };
    ws.onerror = ws.onclose = () => end(id);
  };
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    reject(new DOMException('已关闭', 'AbortError'));
    for (const id of sockets.keys()) end(id);
    command('close');
    pipe.onmessage = null;
  }, { once: true });
  command('listen');
  return {
    ready,
    show({ id, url, lan }) {
      endpoint = new URL('/api/workspace-web/ws', location.href);
      endpoint.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      endpoint.searchParams.set('id', id);
      command('show', undefined, { url, lan, canShare: true });
    }
  };
}

export function openWorkspaceWeb({ base, api, current, signal, file, media, project, machineName }) {
  if (signal?.aborted || !current()) return;
  active?.();
  const pipe = window.moraiWorkspaceWeb;
  const dialog = element('dialog', '', 'workspace-web-dialog');
  dialog.setAttribute('aria-label', file ? '运行网页' : '网页调试');
  const form = element('form');
  const title = element('h3', media ? '播放媒体' : file ? '运行网页' : '网页调试');
  const hint = element('p', file ? (media ? '按播放进度读取电脑上的文件。' :
    '按需加载入口所在目录及子目录中的网页资源。仅运行你信任的项目。') :
    '先在电脑上运行项目。只填写本机 HTTP 端口，网页请求会发送到这台电脑。', 'subtext');
  const fields = element('div', '', 'workspace-web-fields');
  const projectOptions = file ? () => ({ file }) : sharing.webProjectFields(fields, project);
  if (file) fields.append(element('strong', file));
  const status = element('div', '', 'subtext');
  status.setAttribute('role', 'status');
  const link = element('a', '打开调试网页', 'action-button primary');
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.hidden = true;
  const actions = element('div', '', 'workspace-preview-actions');
  const start = element('button', pipe ? '打开网页' : '创建局域网链接', 'action-button primary');
  const cancel = element('button', '取消', 'action-button');
  cancel.type = 'button';
  const share = element('button', '分享链接', 'action-button');
  share.type = 'button';
  actions.append(start, link, share, cancel);
  form.append(title, hint, fields);
  if (!pipe) form.append(element('p', '调试链接只供本次浏览器在可信局域网使用。要发给其他人，请选「分享链接」。', 'subtext'));
  form.append(status, actions);
  dialog.append(form);
  document.body.append(dialog);
  let session, opening, done = false;
  function stop() {
    opening?.abort();
    if (session) void api('/api/workspace-web/stop', { id: session.id }).catch(() => {});
    session = null;
  }
  function close() {
    if (done) return;
    done = true;
    clearInterval(watch);
    signal?.removeEventListener('abort', close);
    window.removeEventListener('pagehide', close);
    stop();
    dialog.close();
    dialog.remove();
    active = undefined;
  }
  function failure(error) {
    if (done) return;
    stop();
    start.hidden = false;
    start.disabled = false;
    fields.hidden = false;
    cancel.textContent = '取消';
    status.textContent = error.status === 404 || error.status === 405 ?
      '请先将这台电脑的 MORAI 更新到支持网页调试的版本。' : error.message;
  }
  active = close;
  const watch = setInterval(() => { if (!current()) close(); }, 1000);
  signal?.addEventListener('abort', close, { once: true });
  window.addEventListener('pagehide', close, { once: true });
  dialog.onclose = cancel.onclick = close;
  function showShare() {
    if (done || !current() || !form.reportValidity()) return;
    try {
      const target = projectOptions();
      if (base) delete target.hash;
      return sharing.openShareLinks({ api, base, machineName, current: () => !done && current(), signal, project: target });
    } catch (error) { status.textContent = error.message; }
  }
  share.onclick = showShare;
  form.onsubmit = async event => {
    event.preventDefault();
    if (session || start.disabled || done || !current()) return;
    const scope = opening = new AbortController();
    start.disabled = true;
    status.textContent = '正在连接电脑…';
    try {
      const { hash, ...options } = projectOptions();
      const mobile = pipe && mobileBrowser(pipe, scope.signal, current, close, failure, showShare);
      options.mode = mobile ? 'android' : 'lan';
      if (mobile) Object.assign(options, await mobile.ready);
      if (scope.signal.aborted) return;
      const result = await api(base ? base + '/web' : '/api/workspace-web/port', options);
      if (scope.signal.aborted || !current()) {
        void api('/api/workspace-web/stop', { id: result.id }).catch(() => {});
        return;
      }
      if (!result.id || !/^http:\/\/(?:127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+):\d+\/\.morai-open\/[\w-]+$/.test(result.url)) {
        throw Error('请更新电脑端 MORAI 后重试。');
      }
      session = result;
      if (hash) session.url += hash;
      fields.hidden = start.hidden = true;
      cancel.textContent = '停止调试';
      status.textContent = '调试中，15 分钟无请求后自动停止。';
      if (mobile) mobile.show(session);
      else {
        link.href = session.url;
        link.hidden = false;
        // Leave a real link available if the browser blocks the new tab.
        if (project) link.click();
      }
    } catch (error) { if (!scope.signal.aborted) failure(error); }
  };
  dialog.showModal();
  if (project || file && pipe) form.requestSubmit();
}
