import { generateIdentityKeyPair } from './tunnel-crypto.mjs';
import { createRelayClient } from './relay-client.mjs?v=share-2';
import { relayVideoUrl, fetchWorkspaceDownload } from './workspace-download.js';
import { playFileVideo } from './video-player.js';
import { projectPreview } from './workspace-html.js?v=video-1';

const main = document.querySelector('main');
const overlay = document.querySelector('aside');
const status = document.querySelector('#status');
const notice = document.querySelector('#notice');
const retry = document.querySelector('button');
const lifetime = new AbortController();
let client, page, timer;

function stop(message) {
  if (lifetime.signal.aborted) return;
  lifetime.abort();
  page?.abort();
  client?.close();
  clearTimeout(timer);
  main.replaceChildren();
  notice.textContent = '';
  status.textContent = message;
  overlay.hidden = retry.hidden = false;
}
retry.onclick = () => location.reload();
// Opening another share in this tab can be a fragment-only navigation.
addEventListener('hashchange', () => location.reload());
addEventListener('pagehide', () => stop('分享已暂停。'));
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

// This path never goes to window.fetch or to an authenticated MORAI API.
async function read(path, init = {}) {
  if (typeof path !== 'string' || !/^\/(?!\/)[^\s\\#]*$/.test(path)) throw Error('分享路径无效。');
  for (let n = 0; n < 8; n++) {
    const result = await client.fetch('/share' + path, init);
    const next = result.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(result.status) || !next) {
      // The sandbox must resolve relative links against the final page.
      result.projectPath = path;
      return result;
    }
    await result.body?.cancel();
    if (!/^\/(?!\/)/.test(next)) throw Error('页面跳转超出分享范围。');
    path = next.split('#')[0];
    if (result.status === 303 || [301, 302].includes(result.status) && init.method === 'POST') {
      init = { signal: init.signal };
    }
  }
  throw Error('网页跳转次数过多。');
}

async function media(info) {
  const signal = lifetime.signal;
  const player = document.createElement(info.kind);
  player.playsInline = player.controls = player.autoplay = true;
  const error = () => stop('无法播放这个文件，请检查浏览器是否支持该格式，或确认电脑仍在线。');
  const worker = navigator.serviceWorker;
  if (worker && !worker.controller) {
    try {
      await worker.register('/sw.js');
      if (!worker.controller) await Promise.race([
        new Promise(resolve => worker.addEventListener('controllerchange', resolve, { once: true, signal })),
        new Promise(resolve => setTimeout(resolve, 4000))
      ]);
    } catch {}
  }
  if (info.kind === 'video' && info.size > 512 * 1024) {
    main.replaceChildren(player);
    return playFileVideo(player, info.entry, info, signal, { read, relayVideoUrl, error });
  }
  player.onerror = error;
  let src = relayVideoUrl(info.entry, info, signal, read);
  if (!src) {
    if (info.size > 96 * 1024 ** 2) throw Error('此浏览器不支持分段播放，请在系统浏览器中打开链接。');
    status.textContent = '正在加载媒体…';
    const response = await fetchWorkspaceDownload(info.entry, signal, null, null, null, read);
    const blob = await response.blob();
    signal.throwIfAborted();
    src = URL.createObjectURL(blob.slice(0, blob.size, info.mime));
    signal.addEventListener('abort', () => URL.revokeObjectURL(src), { once: true });
  }
  signal.throwIfAborted();
  player.src = src;
  main.replaceChildren(player);
  // Browsers that require a user gesture still show native playback controls.
  void player.play().catch(() => {});
}

// Serialized into the opaque frame. Only project-relative HTTP requests can
// cross this boundary. The project never receives the link or client object.
function install(projectOrigin) {
  const request = window.fetch.bind(window);
  function projectURL(value) {
    const url = new URL(value, document.baseURI);
    return url.origin === projectOrigin ? url : null;
  }
  async function send(input, init, navigate = false) {
    const target = projectURL(input instanceof Request ? input.url : input);
    if (!target) return request(input, init);
    const req = new Request(input instanceof Request ? input : target, init);
    const body = req.body ? await req.arrayBuffer() : null;
    req.signal.throwIfAborted();
    const { port1, port2 } = new MessageChannel();
    return new Promise((resolve, reject) => {
      port1.onmessage = ({ data }) => {
        port1.close();
        if (data.error) reject(Error(data.error));
        else resolve(navigate ? undefined : new Response(data.body, data));
      };
      req.signal.addEventListener('abort', () => {
        port1.postMessage('abort');
        port1.close();
        reject(req.signal.reason);
      }, { once: true });
      parent.postMessage({ type: 'morai:shared-http', path: target.pathname + target.search, navigate,
        method: req.method, headers: Object.fromEntries(req.headers), body }, '*', [port2, ...(body ? [body] : [])]);
    });
  }
  window.fetch = (input, init) => send(input, init);
  // Common SPA clients use XMLHttpRequest instead of fetch. Keep native XHR
  // for external URLs, and adapt asynchronous project requests to the bridge.
  const NativeXHR = window.XMLHttpRequest;
  window.XMLHttpRequest = class extends NativeXHR {
    open(method, url, async = true, ...rest) {
      this.local = projectURL(url);
      if (!this.local) return super.open(method, url, async, ...rest);
      if (!async) throw new DOMException('不支持同步项目请求', 'NotSupportedError');
      this.method = method;
      this.headers = new Headers();
      this.result = null;
      this.controller = new AbortController();
      this.state = 1;
      this.dispatchEvent(new Event('readystatechange'));
    }
    get readyState() { return this.local ? this.state : super.readyState; }
    get status() { return this.local ? this.result?.status || 0 : super.status; }
    get statusText() { return this.local ? this.result?.statusText || '' : super.statusText; }
    get responseURL() { return this.local ? this.local.href : super.responseURL; }
    get response() { return this.local ? this.value : super.response; }
    get responseText() { return this.local ? this.value ?? '' : super.responseText; }
    getResponseHeader(key) {
      return this.local ? this.result?.headers.get(key) ?? null : super.getResponseHeader(key);
    }
    getAllResponseHeaders() {
      return this.local ? [...(this.result?.headers || [])].map(([k, v]) => k + ': ' + v + '\r\n').join('') : super.getAllResponseHeaders();
    }
    setRequestHeader(key, value) {
      if (this.local) this.headers.append(key, value);
      else super.setRequestHeader(key, value);
    }
    abort() {
      if (this.local) this.controller.abort();
      else super.abort();
    }
    send(body) {
      if (!this.local) return super.send(body);
      const controller = this.controller;
      const timeout = this.timeout && setTimeout(() => controller.abort('timeout'), this.timeout);
      const finish = type => {
        clearTimeout(timeout);
        if (this.controller !== controller) return;
        this.state = 4;
        this.dispatchEvent(new Event('readystatechange'));
        this.dispatchEvent(new ProgressEvent(type));
        this.dispatchEvent(new ProgressEvent('loadend'));
      };
      void send(this.local, { method: this.method, headers: this.headers, body, signal: controller.signal }).then(async response => {
        const type = this.responseType;
        const value = type === 'arraybuffer' ? await response.arrayBuffer() :
          type === 'blob' ? await response.blob() : type === 'json' ? await response.json().catch(() => null) : await response.text();
        if (this.controller !== controller) return;
        this.value = value;
        this.result = response;
        finish('load');
      }).catch(() => finish(controller.signal.reason === 'timeout' ? 'timeout' : controller.signal.aborted ? 'abort' : 'error'));
    }
  };
  document.addEventListener('click', event => {
    const a = event.target.closest?.('a[href]');
    if (!a || event.defaultPrevented || !projectURL(a.href) || a.getAttribute('href').startsWith('#')) return;
    event.preventDefault();
    void send(a.href, {}, true);
  });
  document.addEventListener('submit', event => {
    const form = event.target;
    const url = projectURL(form.getAttribute('action') || document.baseURI);
    if (!url || event.defaultPrevented) return;
    event.preventDefault();
    const values = new FormData(form, event.submitter);
    const body = form.enctype === 'multipart/form-data' ? values : new URLSearchParams(values);
    if (form.method === 'get') url.search = new URLSearchParams(values);
    void send(url, { method: form.method, body: form.method === 'get' ? null : body }, true);
  });
}

function attach(frame, signal) {
  window.addEventListener('message', async ({ source, origin, ports, data }) => {
    if (source !== frame.contentWindow || origin !== 'null' || data?.type !== 'morai:shared-http' || !ports[0]) return;
    const port = ports[0];
    const controller = new AbortController();
    port.onmessage = () => controller.abort();
    try {
      const { path, method, headers, body, navigate } = data;
      if (body !== null && (!(body instanceof ArrayBuffer) || body.byteLength > 16 * 1024 ** 2)) throw Error('请求内容过大。');
      const response = await read(path, { method, headers, body, signal: AbortSignal.any([controller.signal, signal]) });
      if (navigate) {
        await website(response);
        return;
      }
      const bytes = response.body ? await response.arrayBuffer() : null;
      port.postMessage({ body: bytes, status: response.status, headers: Object.fromEntries(response.headers) }, bytes ? [bytes] : []);
    } catch (error) {
      port.postMessage({ error: error.message });
      if (data.navigate && !signal.aborted) stop(error.message);
    } finally { port.close(); }
  }, { signal });
}

async function website(response) {
  if (!response.ok) throw Error('无法加载网页（HTTP ' + response.status + '），请确认分享者的项目仍在运行。');
  const text = await response.text();
  lifetime.signal.throwIfAborted();
  page?.abort();
  page = new AbortController();
  const { signal } = page;
  main.replaceChildren();
  await projectPreview(main, { text }, response.projectPath, signal, notice, {
    read, install, attach: frame => attach(frame, signal)
  });
}

function visitorId(id) {
  // Scope the anonymous counter to this one link. No account or fingerprint is needed.
  const fresh = crypto.randomUUID();
  try {
    const key = 'morai-visitor-' + id;
    const prior = localStorage.getItem(key);
    if (prior && /^[a-f0-9-]{36}$/.test(prior)) return prior;
    localStorage.setItem(key, fresh);
  } catch {}
  return fresh;
}

async function open() {
  const match = /^#([\w-]{8,64})\.([\w-]{40,128})\.([\w-]{32})\.([\w-]{32})$/.exec(location.hash);
  if (!match) throw Error('分享链接不完整，请重新复制完整链接。');
  const [, hostId, hostPublicKey, id, token] = match;
  client = createRelayClient({
    hostId, hostPublicKey, relays: [location.origin], share: { id, token, visitorId: visitorId(id) },
    clientKeyPair: await generateIdentityKeyPair(),
    onAuthError: error => stop(error.message),
    onStatusChange: state => {
      if (state.state === 'reconnecting' && state.lastError === 'SHARE_CLOSED') stop('分享链接已失效或已被禁用。请联系分享者。');
    }
  });
  const { share } = await client.connect();
  if (!share || !Number.isSafeInteger(share.expiresAt)) throw Error('分享链接无效。');
  function scheduleExpiry() {
    const remaining = share.expiresAt - Date.now();
    if (remaining <= 0) return stop('分享已到期。');
    timer = setTimeout(scheduleExpiry, Math.min(remaining, 2147483647));
  }
  scheduleExpiry();
  if (lifetime.signal.aborted) return;
  if (share.title) document.title = share.title + ' · MORAI';
  if (share.kind === 'chat') {
    const response = await read('/');
    if (!response.ok) throw Error('会话分享已结束。');
    const frame = document.createElement('iframe');
    frame.title = '只读会话';
    frame.sandbox = '';
    frame.srcdoc = await response.text();
    main.replaceChildren(frame);
    if (!share.title) document.title = '会话分享 · MORAI';
  } else if (['video', 'audio'].includes(share.kind)) {
    await media(share);
  } else {
    await website(await read(share.entry));
  }
  if (!lifetime.signal.aborted) overlay.hidden = true;
}

open().catch(error => stop(error.message || '无法打开分享，请确认电脑仍在线。'));
