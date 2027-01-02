// Browser E2EE Public Relay Bootstrapper & Transparent Transport Shim.
// Loaded first on the page; stays completely inert in LAN/localhost direct mode.
// When opened from a public relay server (or via a `#mrelay=...` QR link):
// 1. Saves/pins Host static public key & dual active-standby relay URLs in localStorage
// 2. Registers Service Worker for offline static-shell failover when Primary Server A is down
// 3. Connects via E2EE WSS + background WebRTC P2P/TURN upgrade
// 4. Transparently wraps window.fetch, window.EventSource, window.WebSocket, and /api/ <img> loads
// 5. Renders a live E2EE connection & failover status badge

import { computeKeyFingerprint, generateIdentityKeyPair, importIdentityKeyPair } from './tunnel-crypto.mjs';
import { decodeRelayPairingPayload } from './tunnel-mux.mjs';
import { createRelayClient } from './relay-client.mjs';
import { BUILTIN_RELAY_ORIGINS, canonicalRelayOrigin, uniqueRelayOrigins } from './relay-origins.mjs';

const IDENTITY_STORAGE_KEY = 'morai:relay:client-identity:v1';
const PROFILES_STORAGE_KEY = 'morai:relay:profiles:v1';
const ACTIVE_HOST_STORAGE_KEY = 'morai:relay:active-host:v1';
const BADGE_VISIBLE_STORAGE_KEY = 'morai:show-relay-badge';
const BADGE_POSITION_STORAGE_KEY = 'morai:relay-badge-position';

function readBadgeVisible() {
  try {
    return localStorage.getItem(BADGE_VISIBLE_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

function writeBadgeVisible(visible) {
  try {
    localStorage.setItem(BADGE_VISIBLE_STORAGE_KEY, visible ? 'true' : 'false');
  } catch { /* ignore */ }
}

const origFetch = window.fetch.bind(window);
const OrigEventSource = window.EventSource;
const OrigWebSocket = window.WebSocket;

function readJsonStorage(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* ignore quota errors */ }
}

function detectBrowserDeviceName() {
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone 浏览器';
  if (/iPad/i.test(ua)) return 'iPad 浏览器';
  if (/Android/i.test(ua)) return 'Android 浏览器';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'Mac 浏览器';
  if (/Windows/i.test(ua)) return 'Windows 浏览器';
  return '移动浏览器';
}

async function loadOrCreateClientIdentity() {
  const android = window.__moraiAndroid;
  const saved = android ? await android.loadIdentity() : readJsonStorage(IDENTITY_STORAGE_KEY);
  if (saved?.publicKeyB64 && saved?.privateKeyJwk) {
    try {
      const keyPair = await importIdentityKeyPair(saved);
      return {
        keyPair,
        deviceName: saved.deviceName || detectBrowserDeviceName()
      };
    } catch { /* regenerate */ }
  }
  const keyPair = await generateIdentityKeyPair();
  const deviceName = android ? 'MORAI 安卓' : detectBrowserDeviceName();
  const identity = {
    publicKeyB64: keyPair.publicKeyB64,
    privateKeyJwk: keyPair.privateKeyJwk,
    fingerprint: keyPair.fingerprint,
    deviceName,
    createdAt: new Date().toISOString()
  };
  if (android) await android.saveIdentity(identity);
  else writeJsonStorage(IDENTITY_STORAGE_KEY, identity);
  return { keyPair, deviceName };
}

function loadProfiles() {
  const map = readJsonStorage(PROFILES_STORAGE_KEY, {});
  return map && typeof map === 'object' ? map : {};
}

function saveProfile(profile, { activate = true } = {}) {
  const profiles = loadProfiles();
  profiles[profile.hostId] = {
    hostId: profile.hostId,
    machineName: profile.machineName || 'MORAI',
    hostPublicKey: profile.hostPublicKey,
    relays: uniqueRelayOrigins(profile.relays || []),
    accessToken: profile.accessToken || '',
    sessionToken: profile.sessionToken || '',
    updatedAt: new Date().toISOString()
  };
  try {
    localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(profiles));
    if (activate) localStorage.setItem(ACTIVE_HOST_STORAGE_KEY, profile.hostId);
  } catch (error) {
    if (!activate) throw new Error('无法保存目标电脑的连接信息，请检查浏览器存储后重试。', { cause: error });
  }
  return profiles[profile.hostId];
}

function clearActiveProfile(hostId) {
  const profiles = loadProfiles();
  if (hostId && profiles[hostId]) {
    try { void window.caches?.delete(webModelCache(profiles[hostId])).catch(() => {}); } catch {}
    delete profiles[hostId];
    writeJsonStorage(PROFILES_STORAGE_KEY, profiles);
  }
  const remaining = Object.keys(profiles);
  try {
    if (remaining.length) localStorage.setItem(ACTIVE_HOST_STORAGE_KEY, remaining[0]);
    else localStorage.removeItem(ACTIVE_HOST_STORAGE_KEY);
  } catch {}
}

function extractHashRelayPayload() {
  const hash = location.hash || '';
  if (!hash.includes('mrelay=')) return null;
  const params = new URLSearchParams(hash.slice(1));
  const raw = params.get('mrelay');
  if (!raw) return null;
  const decoded = decodeRelayPairingPayload(raw);
  // Strip sensitive pairing fragment from URL bar immediately
  params.delete('mrelay');
  const nextHash = params.toString();
  try {
    history.replaceState(null, '', location.pathname + location.search + (nextHash ? '#' + nextHash : ''));
  } catch {}
  return decoded;
}

async function probeRelayServer() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await origFetch('/api/relay/info', { cache: 'no-store', signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return data?.mode === 'relay' ? data : null;
  } catch {
    return null;
  }
}

function registerShellServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(location.hostname)) return;
  void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
}

// Emulated EventSource over E2EE HTTP streaming
function createTunnelEventSourceClass(getClient) {
  return class TunnelEventSource extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;

    constructor(url) {
      const resolved = new URL(url, location.origin);
      if (resolved.origin !== location.origin || !resolved.pathname.startsWith('/api/')) {
        return new OrigEventSource(url);
      }
      super();
      this.CONNECTING = 0;
      this.OPEN = 1;
      this.CLOSED = 2;
      this.url = resolved.href;
      this.readyState = 0;
      this.withCredentials = false;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this._aborted = false;
      this._abortController = new AbortController();
      this._start(resolved.pathname + resolved.search);
    }

    async _start(relPath) {
      const client = getClient();
      if (!client) {
        this._fail();
        return;
      }
      const decoder = new TextDecoder();
      let buffer = '';
      let eventType = 'message';
      let dataLines = [];

      const flushEvent = () => {
        if (!dataLines.length) {
          eventType = 'message';
          return;
        }
        const data = dataLines.join('\n');
        const type = eventType || 'message';
        eventType = 'message';
        dataLines = [];
        const ev = new MessageEvent(type, { data, origin: location.origin });
        this.dispatchEvent(ev);
        if (type === 'message' && typeof this.onmessage === 'function') this.onmessage(ev);
      };

      const feedText = text => {
        buffer += text;
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).replace(/\r$/, '');
          buffer = buffer.slice(idx + 1);
          if (!line) {
            flushEvent();
            continue;
          }
          if (line.startsWith(':')) continue;
          const colon = line.indexOf(':');
          const field = colon >= 0 ? line.slice(0, colon) : line;
          let value = colon >= 0 ? line.slice(colon + 1) : '';
          if (value.startsWith(' ')) value = value.slice(1);
          if (field === 'event') eventType = value;
          else if (field === 'data') dataLines.push(value);
        }
      };

      try {
        const res = await client.requestStream({
          method: 'GET',
          path: relPath,
          headers: { accept: 'text/event-stream' },
          signal: this._abortController.signal,
          onChunk: chunk => {
            if (this._aborted) return;
            feedText(decoder.decode(chunk, { stream: true }));
          },
          onEnd: () => {
            if (this._aborted) return;
            feedText(decoder.decode());
            flushEvent();
            this._fail();
          },
          onError: () => {
            if (!this._aborted) this._fail();
          }
        });
        if (this._aborted) return;
        if (res.status >= 400) {
          this._fail();
          return;
        }
        this.readyState = 1;
        const openEv = new Event('open');
        this.dispatchEvent(openEv);
        if (typeof this.onopen === 'function') this.onopen(openEv);
      } catch {
        if (!this._aborted) this._fail();
      }
    }

    _fail() {
      if (this.readyState === 2) return;
      this.readyState = 2;
      const errEv = new Event('error');
      this.dispatchEvent(errEv);
      if (typeof this.onerror === 'function') this.onerror(errEv);
    }

    close() {
      if (this._aborted) return;
      this._aborted = true;
      this.readyState = 2;
      this._abortController.abort();
    }
  };
}

// Emulated WebSocket over E2EE multiplexed WS frames
function createTunnelWebSocketClass(getClient) {
  return class TunnelWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url, protocols) {
      const resolved = new URL(url, location.href);
      const isLocalApiWs = resolved.host === location.host &&
        (resolved.pathname === '/api/terminal/ws' || resolved.pathname === '/api/transcribe/stream' ||
          resolved.pathname === '/api/workspace-web/ws');
      if (!isLocalApiWs) {
        return protocols !== undefined ? new OrigWebSocket(url, protocols) : new OrigWebSocket(url);
      }
      super();
      this.CONNECTING = 0;
      this.OPEN = 1;
      this.CLOSING = 2;
      this.CLOSED = 3;
      this.url = resolved.href;
      this.readyState = 0;
      this.bufferedAmount = 0;
      this.extensions = '';
      this.protocol = '';
      this.binaryType = 'blob';
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      this._handle = null;
      this._pendingSends = [];
      this._connect(resolved.pathname + resolved.search);
    }

    async _connect(relPath) {
      const client = getClient();
      if (!client) {
        this._emitClose(1006, 'TUNNEL_UNAVAILABLE');
        return;
      }
      try {
        const open = () => {
          if (this.readyState !== 0) return;
          this.readyState = 1;
          const ev = new Event('open');
          this.dispatchEvent(ev);
          if (typeof this.onopen === 'function') this.onopen(ev);
          for (const item of this._pendingSends) this._handle?.send(item);
          this._pendingSends = [];
        };
        this._handle = await client.openWebSocket(relPath, {
          onOpen: open,
          onMessage: (data, isBinary, route) => {
            if (this.readyState !== 1) return;
            if (isBinary && route) this.webRoute = route;
            let payload = data;
            if (isBinary) {
              const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
              const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
              payload = this.binaryType === 'arraybuffer' ? ab : new Blob([ab]);
            }
            const ev = new MessageEvent('message', { data: payload, origin: location.origin });
            this.dispatchEvent(ev);
            if (typeof this.onmessage === 'function') this.onmessage(ev);
          },
          onClose: (code, reason) => {
            this._emitClose(code, reason);
          }
        });
        // Only newer project tunnels accept ordered data before WS_OPENED.
        // Save one public round trip for each new WebView connection/seek.
        if (this.readyState >= 2) this._handle.close();
        else if (this._handle.webEarly) open();
      } catch (err) {
        const errEv = new Event('error');
        this.dispatchEvent(errEv);
        if (typeof this.onerror === 'function') this.onerror(errEv);
        this._emitClose(1006, err?.message || 'WS_OPEN_FAILED');
      }
    }

    send(data) {
      if (this.readyState === 0) {
        this._pendingSends.push(data);
        return;
      }
      if (this.readyState !== 1) throw new Error('WebSocket is not open.');
      this._handle?.send(data);
    }

    close(code = 1000, reason = '') {
      if (this.readyState >= 2) return;
      this.readyState = 2;
      this._handle?.close(code, reason);
      this._emitClose(code, reason);
    }

    _emitClose(code = 1000, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this._handle = null;
      const ev = typeof CloseEvent === 'function'
        ? new CloseEvent('close', { code, reason, wasClean: code === 1000 })
        : Object.assign(new Event('close'), { code, reason, wasClean: code === 1000 });
      this.dispatchEvent(ev);
      if (typeof this.onclose === 'function') this.onclose(ev);
    }
  };
}

// Intercept detached `new Image()` (used by Live2D textures & sprite sheets) AND DOM `<img src="/api/...">`
function installEncryptedImageInterception(tunnelFetch, scope = () => '') {
  const blobUrls = new Map();
  const pendingLoads = new Map();

  function resolveApiPath(rawValue) {
    if (typeof rawValue !== 'string' || !rawValue) return '';
    if (rawValue.startsWith('blob:') || rawValue.startsWith('data:')) return '';
    try {
      const resolved = new URL(rawValue, location.origin);
      if (resolved.origin === location.origin &&
          resolved.pathname.startsWith('/api/') &&
          !resolved.pathname.startsWith('/api/relay/')) {
        return resolved.pathname + resolved.search;
      }
    } catch { /* ignore invalid URL */ }
    return '';
  }

  function fetchBlobUrl(apiPath) {
    const key = scope() + ':' + apiPath;
    const cached = blobUrls.get(key);
    if (cached) return Promise.resolve(cached);
    let inflight = pendingLoads.get(key);
    if (!inflight) {
      inflight = (async () => {
        const res = await tunnelFetch(apiPath);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const objUrl = URL.createObjectURL(blob);
        if (blobUrls.size > 240) {
          const oldestKey = blobUrls.keys().next().value;
          URL.revokeObjectURL(blobUrls.get(oldestKey));
          blobUrls.delete(oldestKey);
        }
        blobUrls.set(key, objUrl);
        return objUrl;
      })().finally(() => {
        pendingLoads.delete(key);
      });
      pendingLoads.set(key, inflight);
    }
    return inflight;
  }

  const srcDescriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  const nativeSetAttribute = Element.prototype.setAttribute;

  const lazy = typeof IntersectionObserver === 'function' && new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      lazy.unobserve(target);
      if (target.__moraiApiSrc && target.__moraiScope === scope()) loadImage(target, target.__moraiApiSrc);
    }
  }, { rootMargin: '400px' });

  function assignEncryptedSrc(img, apiPath) {
    img.__moraiApiSrc = apiPath;
    img.__moraiScope = scope();
    if (lazy && img.loading === 'lazy') return lazy.observe(img);
    loadImage(img, apiPath);
  }

  function loadImage(img, apiPath) {
    void fetchBlobUrl(apiPath).then(objUrl => {
      if (img.__moraiApiSrc !== apiPath) return;
      if (srcDescriptor?.set) srcDescriptor.set.call(img, objUrl);
      else nativeSetAttribute.call(img, 'src', objUrl);
    }, () => {
      if (img.__moraiApiSrc !== apiPath) return;
      const errEv = new Event('error');
      img.dispatchEvent(errEv);
      if (typeof img.onerror === 'function') img.onerror(errEv);
    });
  }

  if (srcDescriptor?.set && srcDescriptor?.get) {
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      configurable: true,
      enumerable: true,
      get() {
        return srcDescriptor.get.call(this);
      },
      set(value) {
        const apiPath = resolveApiPath(String(value ?? ''));
        if (!apiPath) {
          delete this.__moraiApiSrc;
          srcDescriptor.set.call(this, value);
          return;
        }
        assignEncryptedSrc(this, apiPath);
      }
    });
  }

  Element.prototype.setAttribute = function patchedSetAttribute(name, value) {
    if (this instanceof HTMLImageElement && String(name).toLowerCase() === 'src') {
      const apiPath = resolveApiPath(String(value ?? ''));
      if (apiPath) {
        assignEncryptedSrc(this, apiPath);
        return;
      }
      delete this.__moraiApiSrc;
    }
    return nativeSetAttribute.call(this, name, value);
  };

  const scan = root => {
    if (!root) return;
    if (root.tagName === 'IMG') {
      const apiPath = resolveApiPath(root.getAttribute('src') || '');
      if (apiPath) assignEncryptedSrc(root, apiPath);
    } else if (root.querySelectorAll) {
      for (const img of root.querySelectorAll('img[src]')) {
        const apiPath = resolveApiPath(img.getAttribute('src') || '');
        if (apiPath) assignEncryptedSrc(img, apiPath);
      }
    }
  };

  const observer = new MutationObserver(records => {
    for (const rec of records) {
      for (const node of rec.addedNodes) scan(node);
    }
  });

  const attach = () => {
    if (!document.body) return;
    scan(document.body);
    observer.observe(document.body, { subtree: true, childList: true });
  };
  if (document.body) attach();
  else document.addEventListener('DOMContentLoaded', attach, { once: true });
  return url => {
    const path = resolveApiPath(url);
    return path && blobUrls.get(scope() + ':' + path);
  };
}

// Intercept XMLHttpRequest for same-origin /api/... calls (e.g. Live2D Cubism 2 model/motion loaders)
function installEncryptedXhrInterception(tunnelFetch) {
  const OrigXHR = window.XMLHttpRequest;
  if (typeof OrigXHR !== 'function') return;

  window.XMLHttpRequest = class TunnelXMLHttpRequest extends EventTarget {
    static UNSENT = 0;
    static OPENED = 1;
    static HEADERS_RECEIVED = 2;
    static LOADING = 3;
    static DONE = 4;

    constructor() {
      super();
      this.UNSENT = 0;
      this.OPENED = 1;
      this.HEADERS_RECEIVED = 2;
      this.LOADING = 3;
      this.DONE = 4;
      this.readyState = 0;
      this.status = 0;
      this.statusText = '';
      this.response = null;
      this.responseText = '';
      this.responseType = '';
      this.responseURL = '';
      this.timeout = 0;
      this.withCredentials = false;
      this.onreadystatechange = null;
      this.onload = null;
      this.onloadend = null;
      this.onerror = null;
      this.onabort = null;
      this.onprogress = null;
      this._native = null;
      this._method = 'GET';
      this._apiPath = '';
      this._headers = {};
      this._resHeaders = new Headers();
      this._abort = null;
    }

    open(method, url, async = true, user, password) {
      let resolved;
      try { resolved = new URL(String(url), location.origin); } catch {}
      const isTunnelApi = Boolean(
        resolved &&
        resolved.origin === location.origin &&
        resolved.pathname.startsWith('/api/') &&
        !resolved.pathname.startsWith('/api/relay/')
      );
      if (!isTunnelApi) {
        const native = new OrigXHR();
        this._native = native;
        native.responseType = this.responseType;
        native.withCredentials = this.withCredentials;
        native.timeout = this.timeout;
        const mirror = () => {
          this.readyState = native.readyState;
          this.status = native.status;
          this.statusText = native.statusText;
          this.response = native.response;
          try { if (!native.responseType || native.responseType === 'text') this.responseText = native.responseText; } catch {}
          this.responseURL = native.responseURL;
        };
        for (const evName of ['readystatechange', 'load', 'loadend', 'error', 'abort', 'progress']) {
          native.addEventListener(evName, ev => {
            mirror();
            const fn = this['on' + evName];
            if (typeof fn === 'function') fn.call(this, ev);
            this.dispatchEvent(new Event(evName));
          });
        }
        return native.open(method, url, async, user, password);
      }
      this._native = null;
      this._method = String(method || 'GET').toUpperCase();
      this._apiPath = resolved.pathname + resolved.search;
      this.responseURL = resolved.href;
      this._headers = {};
      this.readyState = 1;
      this._fire('readystatechange');
    }

    setRequestHeader(name, value) {
      if (this._native) return this._native.setRequestHeader(name, value);
      this._headers[String(name)] = String(value);
    }

    getResponseHeader(name) {
      if (this._native) return this._native.getResponseHeader(name);
      return this._resHeaders.get(name);
    }

    getAllResponseHeaders() {
      if (this._native) return this._native.getAllResponseHeaders();
      const lines = [];
      this._resHeaders.forEach((v, k) => lines.push(`${k}: ${v}`));
      return lines.join('\r\n');
    }

    abort() {
      if (this._native) return this._native.abort();
      this._abort?.abort();
    }

    send(body = null) {
      if (this._native) {
        this._native.responseType = this.responseType;
        this._native.withCredentials = this.withCredentials;
        this._native.timeout = this.timeout;
        return this._native.send(body);
      }
      const controller = new AbortController();
      this._abort = controller;
      void (async () => {
        try {
          const res = await tunnelFetch(this._apiPath, {
            method: this._method,
            headers: this._headers,
            body: body ?? undefined,
            signal: controller.signal
          });
          this.status = res.status;
          this.statusText = res.statusText || '';
          this._resHeaders = res.headers;
          this.readyState = 2;
          this._fire('readystatechange');
          this.readyState = 3;
          this._fire('readystatechange');

          const rt = (this.responseType || '').toLowerCase();
          if (rt === 'arraybuffer') {
            this.response = await res.arrayBuffer();
          } else if (rt === 'blob') {
            this.response = await res.blob();
          } else if (rt === 'json') {
            this.response = await res.json().catch(() => null);
          } else {
            const text = await res.text();
            this.responseText = text;
            this.response = text;
          }
          this.readyState = 4;
          this._fire('readystatechange');
          this._fire('load');
          this._fire('loadend');
        } catch (err) {
          this.readyState = 4;
          this._fire('readystatechange');
          this._fire(err?.name === 'AbortError' ? 'abort' : 'error');
          this._fire('loadend');
        }
      })();
    }

    _fire(type) {
      const ev = new Event(type);
      this.dispatchEvent(ev);
      const handler = this['on' + type];
      if (typeof handler === 'function') handler.call(this, ev);
    }
  };
}

export function installRelayStatusUi(controller) {
  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  }

  const style = document.createElement('style');
  style.textContent = `
      .shell:has(> .morai-relay-slot:not([hidden])) { grid-template-rows: auto minmax(0, 1fr) auto auto; }
      .shell:has(> .morai-relay-slot:not([hidden])) .dock { padding-bottom: 3px; }
      .morai-relay-slot { grid-area: 4 / 1; display: grid; justify-items: center; padding: 2px 8px max(5px, var(--shell-safe-bottom, env(safe-area-inset-bottom))); }
      .with-sidebar > .morai-relay-slot { grid-column: 2; }
      .morai-relay-badge-wrap.is-floating { position: fixed; z-index: 950; }
      .morai-relay-pill { --relay-dot: #10b981; display: inline-flex; position: relative; align-items: center; justify-content: center; gap: 7px; min-height: 44px; padding: 4px 12px; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); color: var(--ink); font-size: 13px; font-variant-numeric: tabular-nums; touch-action: none; user-select: none; white-space: nowrap; }
      .morai-relay-slot .morai-relay-pill { min-height: calc(44px / var(--page-scale, 1)); }
      .morai-relay-pill:hover, .morai-relay-pill[aria-expanded="true"] { background: var(--hover); }
      .morai-relay-pill::after { content: ''; width: 6px; height: 6px; margin: 3px 1px 0 2px; border: solid currentColor; border-width: 1px 0 0 1px; transform: rotate(45deg); }
      .morai-relay-pill[aria-expanded="true"]::after { transform: rotate(225deg); margin-top: -3px; }
      .morai-relay-pill[data-state="reconnecting"], .morai-relay-pill[data-state="connecting"] { --relay-dot: #f59e0b; }
      .morai-relay-pill[data-state="auth_error"] { --relay-dot: #ef4444; }
      .morai-relay-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--relay-dot); flex: none; }
      .morai-relay-badge-wrap[data-edge] .morai-relay-pill { width: 44px; padding: 0; border: 0; background: transparent; }
      .morai-relay-badge-wrap[data-edge] .morai-relay-pill > span, .morai-relay-badge-wrap[data-edge] .morai-relay-pill::after { display: none; }
      .morai-relay-badge-wrap[data-edge] .morai-relay-pill::before { content: ''; position: absolute; width: 7px; height: 29px; border-radius: 8px; background: var(--relay-dot); box-shadow: 0 0 0 2px var(--page); }
      .morai-relay-badge-wrap[data-edge="left"] .morai-relay-pill::before { left: 2px; }
      .morai-relay-badge-wrap[data-edge="right"] .morai-relay-pill::before { right: 2px; }
      .morai-relay-badge-wrap:is([data-edge="top"], [data-edge="bottom"]) .morai-relay-pill::before { width: 29px; height: 7px; }
      .morai-relay-badge-wrap[data-edge="top"] .morai-relay-pill::before { top: 2px; }
      .morai-relay-badge-wrap[data-edge="bottom"] .morai-relay-pill::before { bottom: 2px; }
      .morai-relay-badge-wrap[data-dragging] .morai-relay-pill { cursor: grabbing; }
      .morai-relay-panel { position: fixed; z-index: 960; overflow-y: auto; overscroll-behavior: contain; background: var(--page); color: var(--ink); border: 1px solid var(--line); border-radius: 14px; padding: 12px; box-shadow: 0 12px 32px #0003; font-size: 13px; }
      .morai-relay-panel h4 { margin: 0 0 8px; font-size: 14px; overflow-wrap: anywhere; }
      .morai-relay-kv { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 5px 8px; margin-bottom: 10px; color: var(--muted); }
      .morai-relay-kv code { font-family: var(--mono); font-size: 11px; color: var(--ink); overflow-wrap: anywhere; }
      .morai-relay-nodes { display: grid; gap: 6px; margin-bottom: 10px; }
      .morai-relay-actions { display: grid; gap: 6px; grid-template-columns: repeat(auto-fit, minmax(106px, 1fr)); }
      .morai-relay-panel button { min-height: 44px; padding: 5px 9px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); font-size: 13px; }
      .morai-relay-panel button:hover { background: var(--hover); }
      .morai-relay-node-btn { display: flex; justify-content: space-between; align-items: center; gap: 8px; text-align: left; }
      .morai-relay-node-btn span:first-child { overflow-wrap: anywhere; }
      .morai-relay-node-btn span:last-child { flex: none; }
      .morai-relay-node-btn[data-active="true"] { border-color: var(--good); color: var(--good); }
      .morai-relay-actions button.danger, .morai-relay-err { color: var(--danger); }
      .morai-relay-err { margin: 0 0 8px; line-height: 1.4; overflow-wrap: anywhere; }
      .morai-relay-badge-wrap, .morai-relay-panel { --relay-safe-top: env(safe-area-inset-top, 0px); --relay-safe-right: env(safe-area-inset-right, 0px); --relay-safe-bottom: env(safe-area-inset-bottom, 0px); --relay-safe-left: env(safe-area-inset-left, 0px); }
  `;
  document.head.append(style);

  const shell = document.querySelector('main.shell');
  const slot = make('div', 'morai-relay-slot');
  slot.hidden = true;
  shell?.append(slot);
  const root = make('div', 'morai-relay-badge-wrap');
  const pill = make('button', 'morai-relay-pill');
  const label = make('span');
  pill.append(make('span', 'morai-relay-dot'), label);
  pill.setAttribute('aria-controls', 'morai-relay-panel');
  pill.setAttribute('aria-expanded', 'false');
  pill.title = '公网连接详情（可拖动）';
  root.append(pill);

  const panel = make('section', 'morai-relay-panel');
  panel.id = 'morai-relay-panel';
  panel.hidden = true;
  const heading = make('h4');
  heading.id = 'morai-relay-panel-title';
  panel.setAttribute('aria-labelledby', heading.id);
  const errorMessage = make('p', 'morai-relay-err');
  let displayedError, errorTimer;
  const kv = make('div', 'morai-relay-kv');
  const values = ['安全指纹', '传输路径', '当前节点'].map(key => {
    const value = make('code');
    kv.append(make('span', '', key), value);
    return value;
  });
  const nodes = make('div', 'morai-relay-nodes');
  const nodeButtons = new Map();
  const actions = make('div', 'morai-relay-actions');
  const reconnect = make('button', '', '重新连接');
  const reset = make('button', '', '移回会话底部');
  const hide = make('button', '', '隐藏角标');
  hide.id = 'morai-relay-hide';
  const unbind = make('button', 'danger', '解绑此电脑');
  actions.append(reconnect, reset, hide, unbind);
  const test = make('button', '', '测试延迟');
  const auto = make('button');
  if (window.__moraiAndroid?.measureRelay) {
    actions.prepend(test, auto);
    test.addEventListener('click', () => void controller.testLatency());
    auto.addEventListener('click', () => controller.setAutomatic(!controller.automatic));
  }
  const hint = make('p', 'subtext', '拖动公网角标到屏幕边缘即可贴边隐藏，轻点边缘的色条可展开。');
  panel.append(heading, errorMessage, kv, nodes, hint, actions);
  document.body.append(panel);

  const edges = ['left', 'right', 'top', 'bottom'];
  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
  let placement = readJsonStorage(BADGE_POSITION_STORAGE_KEY);
  if (![placement?.x, placement?.y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) placement = null;
  let drag;
  let suppressClick = false;

  function bounds(node) {
    const viewport = window.visualViewport;
    const style = getComputedStyle(node);
    const inset = edge => parseFloat(style.getPropertyValue(`--relay-safe-${edge}`)) || 0;
    const x = viewport?.offsetLeft ?? 0;
    const y = viewport?.offsetTop ?? 0;
    return {
      left: x + inset('left'), top: y + inset('top'),
      right: x + (viewport?.width ?? window.innerWidth) - inset('right'),
      bottom: y + (viewport?.height ?? window.innerHeight) - inset('bottom')
    };
  }

  function floatAt(x, y, edge) {
    const area = bounds(root);
    const { width, height } = pill.getBoundingClientRect();
    const left = edge === 'left' ? area.left : edge === 'right' ? area.right - width
      : clamp(x - width / 2, area.left + 8, area.right - width - 8);
    const top = edge === 'top' ? area.top : edge === 'bottom' ? area.bottom - height
      : clamp(y - height / 2, area.top + 8, area.bottom - height - 8);
    root.style.left = `${left}px`;
    root.style.top = `${top}px`;
  }

  function layoutBadge() {
    if (drag?.moved) return;
    const floating = Boolean(placement || !shell);
    slot.hidden = floating || !controller.isBadgeVisible();
    const parent = floating ? document.body : slot;
    if (root.parentNode !== parent) parent.append(root);
    root.classList.toggle('is-floating', floating);
    const folded = panel.hidden && edges.includes(placement?.edge);
    if (folded) root.dataset.edge = placement.edge;
    else delete root.dataset.edge;
    if (folded) pill.setAttribute('aria-label', '展开公网连接');
    else pill.removeAttribute('aria-label');
    if (floating && !root.hidden) {
      const area = bounds(root);
      const x = area.left + (area.right - area.left) * (placement?.x ?? .5);
      const y = area.top + (area.bottom - area.top) * (placement?.y ?? 1);
      floatAt(x, y, folded ? placement.edge : undefined);
    }
  }

  function positionPanel() {
    if (panel.hidden) return;
    const anchor = pill.getBoundingClientRect();
    const area = bounds(panel);
    const width = Math.min(320, area.right - area.left - 16);
    panel.style.width = `${width}px`;
    const above = anchor.top - area.top;
    const below = area.bottom - anchor.bottom;
    const opensAbove = above >= panel.scrollHeight + 16 || above > below;
    panel.style.maxHeight = `${Math.max(0, (opensAbove ? above : below) - 16)}px`;
    const top = opensAbove ? anchor.top - panel.offsetHeight - 8 : anchor.bottom + 8;
    const left = clamp((anchor.left + anchor.right - width) / 2, area.left + 8, area.right - width - 8);
    panel.style.top = `${top}px`;
    panel.style.left = `${left}px`;
  }

  function setOpen(open) {
    panel.hidden = !open;
    pill.setAttribute('aria-expanded', String(open));
    if (open) render(controller.getStatus());
    else layoutBadge();
  }

  function syncVisibility() {
    root.hidden = !controller.isBadgeVisible();
    if (root.hidden && !panel.hidden) setOpen(false);
    layoutBadge();
    positionPanel();
  }

  function savePlacement(next) {
    placement = next;
    writeJsonStorage(BADGE_POSITION_STORAGE_KEY, placement);
    layoutBadge();
  }

  pill.addEventListener('click', event => {
    if (suppressClick && event.detail) return;
    setOpen(panel.hidden);
    if (!event.detail && !panel.hidden) panel.querySelector('button:not([hidden])')?.focus({ preventScroll: true });
  });
  pill.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    const rect = pill.getBoundingClientRect();
    drag = {
      id: event.pointerId, startX: event.clientX, startY: event.clientY,
      offsetX: rect.left + rect.width / 2 - event.clientX,
      offsetY: rect.top + rect.height / 2 - event.clientY
    };
  });
  document.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 7) return;
      drag.moved = suppressClick = true;
      setOpen(false);
      delete root.dataset.edge;
      root.dataset.dragging = '';
      root.classList.add('is-floating');
      document.body.append(root);
      slot.hidden = true;
      pill.setPointerCapture(event.pointerId);
    }
    floatAt(event.clientX + drag.offsetX, event.clientY + drag.offsetY);
  });

  function finishDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const last = drag;
    drag = null;
    if (!last.moved) return;
    delete root.dataset.dragging;
    if (event.type === 'pointercancel') {
      layoutBadge();
      return;
    }
    const area = bounds(root);
    const distances = [event.clientX - area.left, area.right - event.clientX, event.clientY - area.top, area.bottom - event.clientY];
    const distance = Math.min(...distances);
    savePlacement({
      x: clamp((event.clientX + last.offsetX - area.left) / (area.right - area.left), 0, 1),
      y: clamp((event.clientY + last.offsetY - area.top) / (area.bottom - area.top), 0, 1),
      edge: distance < 26 ? edges[distances.indexOf(distance)] : undefined
    });
  }
  document.addEventListener('pointerup', finishDrag);
  document.addEventListener('pointercancel', finishDrag);
  document.addEventListener('pointerdown', event => {
    if (!panel.hidden && !root.contains(event.target) && !panel.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || panel.hidden || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    setOpen(false);
    pill.focus({ preventScroll: true });
  });
  // A docked badge follows the shell automatically, including during IME animation.
  function repositionBadge() {
    if (!root.hidden && (placement || !shell)) layoutBadge();
    positionPanel();
  }
  window.addEventListener('resize', repositionBadge);
  window.visualViewport?.addEventListener('resize', repositionBadge);
  window.visualViewport?.addEventListener('scroll', repositionBadge);
  if (shell) new ResizeObserver(() => {
    if (root.parentNode === slot && shell.hidden && !panel.hidden) setOpen(false);
    else positionPanel();
  }).observe(shell);

  reconnect.addEventListener('click', () => void controller.reconnect());
  reset.addEventListener('click', () => {
    setOpen(false);
    savePlacement(null);
    pill.focus({ preventScroll: true });
  });
  hide.addEventListener('click', () => controller.setBadgeVisible(false));
  unbind.addEventListener('click', () => controller.unbind());

  function render(status) {
    if (!status) return;
    pill.dataset.state = status.state;
    const connection = status.transport === 'p2p' ? 'P2P 直连' : status.transport === 'turn' ? 'TURN' : '中继';
    const pathText = status.state === 'connected' ? connection : status.state === 'auth_error' ? '需要配对' : '重连中';
    const rttText = status.state === 'connected' && status.rttMs ? ` ${status.rttMs}ms` : '';
    label.textContent = `E2EE · ${pathText}${rttText}`;
    syncVisibility();
    if (panel.hidden) return;

    heading.textContent = `公网端到端加密 · ${status.machineName || 'MORAI'}`;
    const issue = status.state === 'connected' ? '' : status.lastError || '';
    if (displayedError !== issue) {
      clearTimeout(errorTimer);
      displayedError = issue;
      errorMessage.textContent = issue;
      errorMessage.hidden = !issue;
      if (issue) {
        const close = make('button', 'composer-reconnect');
        close.type = 'button';
        close.textContent = '×';
        close.setAttribute('aria-label', '关闭错误提示');
        close.onclick = () => { errorMessage.hidden = true; };
        errorMessage.append(close);
        errorTimer = setTimeout(close.onclick, 8000);
      }
    }
    values[0].textContent = status.hostFingerprint || '—';
    values[1].textContent = status.transport === 'p2p' ? 'WebRTC P2P 直连 (AES-256-GCM)' : status.transport === 'turn'
      ? 'WebRTC TURN 中继 (AES-256-GCM)' : 'WSS 加密中继 (AES-256-GCM)';
    values[2].textContent = status.activeRelayOrigin || '连接中…';
    const relays = new Set(status.relays || []);
    test.disabled = controller.testing;
    test.textContent = controller.testing ? '测速中…' : '测试延迟';
    auto.textContent = controller.automatic ? '自动选站 · 开' : '自动选站 · 关';
    auto.setAttribute('aria-pressed', String(controller.automatic));
    for (const [origin, button] of nodeButtons) {
      if (relays.has(origin)) continue;
      button.remove();
      nodeButtons.delete(origin);
    }
    for (const origin of relays) {
      let button = nodeButtons.get(origin);
      if (!button) {
        button = make('button', 'morai-relay-node-btn');
        button.append(make('span', '', origin.replace(/^https?:\/\//, '')), make('span'));
        button.addEventListener('click', () => void controller.switchRelay(origin));
        nodeButtons.set(origin, button);
        nodes.append(button);
      }
      const active = origin === status.activeRelayOrigin;
      button.dataset.active = String(active);
      const index = BUILTIN_RELAY_ORIGINS.indexOf(origin);
      if (index >= 0 && window.__moraiAndroid?.measureRelay) {
        button.firstElementChild.textContent = (index ? '副站 · ' : '主站 · ') + new URL(origin).host;
      }
      const ms = controller.latencies?.get(origin);
      const latency = ms === undefined ? '' : ms === null ? '不可达 · ' : ms + ' ms · ';
      button.lastElementChild.textContent = latency + (active ? '当前' : '切换');
    }
    nodes.hidden = !relays.size;
    reset.hidden = !placement || !shell;
    positionPanel();
  }

  return { render, syncVisibility };
}

// Live2D imports get immutable, randomly generated model IDs. Never cache session APIs.
function webModelCache(profile) {
  return 'morai-live2d-web-v1:' + profile.hostId + ':' + profile.hostPublicKey;
}

// A tunnel response resolves at the headers. Cubism does not reject load()
// when a texture fails, so finish and validate each file before exposing it.
async function readModelFile(fetchRemote, input, init, signal, retry) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timer;
  const progress = () => {
    clearTimeout(timer);
    timer = setTimeout(abort, 8000);
  };
  signal?.addEventListener('abort', abort, { once: true });
  progress();
  try {
    const response = await fetchRemote(input, { ...init, signal: controller.signal, relayOnly: retry || init?.relayOnly });
    if (response.status !== 200) return response;
    const reader = response.body.getReader();
    const chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      progress();
    }
    const blob = new Blob(chunks, { type: response.headers.get('content-type') || '' });
    const length = response.headers.get('content-length');
    if (!blob.size || (length && !response.headers.has('content-encoding') && blob.size !== Number(length))) {
      throw new Error('Live2D 文件传输不完整');
    }
    return new Response(blob, response);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function withModelCache(fetchRemote, currentCache = () => 'morai-live2d-v1') {
  return async (input, init) => {
    const url = new URL(input?.url || input, location.origin);
    if (url.origin !== location.origin || !/^\/api\/pets\/assets\/l2d-[0-9a-f]+\/model\//.test(url.pathname) ||
        (init?.method || input?.method || 'GET').toUpperCase() !== 'GET') {
      return fetchRemote(input, init);
    }
    const name = currentCache();
    if (!name) return fetchRemote(input, init);
    const signal = init?.signal || input?.signal;
    function checkOwner() {
      if (signal?.aborted || name !== currentCache()) throw new DOMException('桌宠加载已取消', 'AbortError');
    }
    let cache, hit;
    try {
      cache = await window.caches?.open(name);
      hit = await cache?.match(url.href);
    } catch { /* Browsers may disable storage. Loading must still work. */ }
    checkOwner();
    if (hit) return hit;
    let response;
    try {
      response = await readModelFile(fetchRemote, input, init, signal, false);
    } catch (error) {
      if (signal?.aborted || error?.terminal) throw error;
    }
    if (!response || response.status === 408 || response.status >= 500) {
      void response?.body?.cancel().catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 500));
      checkOwner();
      response = await readModelFile(fetchRemote, input, init, signal, true);
    }
    checkOwner();
    if (cache && response.status === 200) void cache.put(url.href, response.clone()).catch(() => {});
    return response;
  };
}

export function installOverlayAssets() {
  // Install once. The overlay changes transport without replacing its document.
  const fetchAsset = (...args) => window.fetch(...args);
  installEncryptedImageInterception(fetchAsset);
  installEncryptedXhrInterception(fetchAsset);
  return withModelCache(origFetch);
}

export async function connectPetRelay(profile, storedIdentity) {
  const clientKeyPair = await importIdentityKeyPair(storedIdentity);
  const client = createRelayClient({
    hostId: profile.hostId,
    hostPublicKey: profile.hostPublicKey,
    relays: uniqueRelayOrigins(profile.relays),
    accessToken: profile.accessToken || '',
    sessionToken: profile.sessionToken || '',
    clientKeyPair,
    deviceName: storedIdentity.deviceName || 'MORAI 安卓',
    platform: 'android',
    enableP2p: false
  });
  const tunnelFetch = (input, init) => {
    const url = new URL(input?.url || input, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return origFetch(input, init);
    if ((init?.method || input?.method || 'GET').toUpperCase() !== 'GET') return Promise.resolve(new Response(null, { status: 405 }));
    return client.fetch(url.pathname + url.search, init);
  };
  return {
    fetch: withModelCache(tunnelFetch),
    EventSource: createTunnelEventSourceClass(() => client),
    close: () => client.close()
  };
}

export async function initRelayTransport({ autoConnect = true, onHostChange, onTransportReady, hasActiveTransfers } = {}) {
  const android = window.__moraiAndroid;
  const currentRelayOrigin = canonicalRelayOrigin(android?.relayOrigin || location.origin);
  const probe = android ? async () => {
    try { return await android.relayRequest('/api/relay/info'); } catch { return null; }
  } : probeRelayServer;
  let hashProfile = null;
  if (autoConnect) {
    try {
      hashProfile = extractHashRelayPayload();
    } catch (err) {
      console.warn('[MORAI Relay] 无法解析公网配对链接：', err?.message || err);
    }
  }

  const savedProfiles = loadProfiles();
  const activeHostId = (() => {
    try { return localStorage.getItem(ACTIVE_HOST_STORAGE_KEY) || ''; } catch { return ''; }
  })();
  const linkedHostId = new URLSearchParams(location.search).get('relayHost');
  const savedHost = linkedHostId || activeHostId;
  const savedProfile = Object.hasOwn(savedProfiles, savedHost) ? savedProfiles[savedHost] : null;
  let profile = hashProfile ? saveProfile(hashProfile) : (autoConnect ? savedProfile : null);
  if (Array.isArray(profile?.relays)) {
    const relays = uniqueRelayOrigins(profile.relays);
    if (relays.length !== profile.relays.length || relays.some((origin, i) => origin !== profile.relays[i])) {
      profile = { ...profile, relays };
    }
  }
  const initialPairingCode = hashProfile?.pairingCode || '';

  // Check if current origin is a public relay server (if not already forced by #mrelay= hash)
  let serverInfo = null;
  if (!hashProfile) {
    const matchesSavedOrigin = Array.isArray(savedProfile?.relays) &&
      savedProfile.relays.some(origin => canonicalRelayOrigin(origin) === currentRelayOrigin);
    if (android && savedProfile && autoConnect) {
      void probe().then(info => {
        if (!info) return;
        serverInfo = info;
        if (profile?.hostId !== savedHost || !info.peers?.length) return;
        const relays = uniqueRelayOrigins([...profile.relays, ...info.peers]);
        if (relays.length !== profile.relays.length) profile = saveProfile({ ...profile, relays });
      });
    } else serverInfo = await probe();
    if (!android && !serverInfo && !matchesSavedOrigin) {
      // Running directly against local MORAI server (LAN/localhost) -> do not intercept anything
      window.__moraiRelay = { active: false };
      return { active: false };
    }
    if (serverInfo?.peers?.length && profile) {
      const mergedRelays = uniqueRelayOrigins([currentRelayOrigin, ...profile.relays, ...serverInfo.peers]);
      if (mergedRelays.length !== profile.relays.length) {
        profile = { ...profile, relays: mergedRelays };
      }
    }
  } else {
    // Also fetch server info asynchronously to discover peer relay origins if any
    void probe().then(info => {
      if (info?.peers?.length && profile) {
        const merged = uniqueRelayOrigins([...profile.relays, ...info.peers]);
        if (merged.length !== profile.relays.length) saveProfile({ ...profile, relays: merged });
      }
    });
  }

  // Register PWA Service Worker for Server-A-offline failover
  if (!android) registerShellServiceWorker();

  const identity = await loadOrCreateClientIdentity();
  let client = null;
  let lastAuthError = null;
  let ui = null;
  const autoKey = 'morai:relay:auto-select';
  let automatic = Boolean(android?.measureRelay) && readJsonStorage(autoKey, true) !== false;
  let lastWake = 0;
  let lastProbe = 0;
  let lastSwitch = 0;
  let testing = false;
  const latencies = new Map();

  async function testLatency() {
    const target = client;
    if (!android?.measureRelay || !target || testing) return;
    const origins = BUILTIN_RELAY_ORIGINS.filter(origin => target.status().relays.includes(origin));
    if (!origins.length) return;
    testing = true;
    lastProbe = Date.now();
    ui?.render(target.status());
    try {
      await Promise.all(origins.map(async origin => {
        const samples = [];
        for (let i = 0; i < 3 && client === target; i++) {
          try { samples.push(await android.measureRelay(origin)); } catch { break; }
        }
        samples.sort((a, b) => a - b);
        latencies.set(origin, samples.length >= 2 ? samples[1] : null);
      }));
      const status = target.status();
      if (!automatic || target !== client || document.hidden || status.state !== 'connected' ||
          status.transport !== 'relay' || Date.now() - lastSwitch < 120000) return;
      const current = latencies.get(status.activeRelayOrigin);
      const best = origins.find(origin => origin !== status.activeRelayOrigin &&
        Number.isFinite(latencies.get(origin)) && (current === null || current - latencies.get(origin) >= 15));
      if (best) {
        if (target.busy()) {
          lastProbe = Date.now() - 90000;
          return;
        }
        lastSwitch = Date.now();
        await target.switchRelay(best).catch(() => {});
        if (target === client && target.status().state === 'connected' && target.status().activeRelayOrigin === best) {
          writeJsonStorage('morai:relay:preferred', best);
        }
      }
    } finally {
      testing = false;
      ui?.render(controller.getStatus());
    }
  }

  function maybeTestLatency() {
    if (automatic && !document.hidden && Date.now() - lastProbe >= 120000 &&
        client?.status().state === 'connected') void testLatency();
  }

  async function relayJsonFetch(path, options = {}) {
    if (android) return android.relayRequest(path, options);
    const res = await origFetch(path, {
      cache: 'no-store',
      credentials: 'same-origin',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {})
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(data.error || `请求失败（HTTP ${res.status}）`), {
        status: res.status,
        code: data.code || ''
      });
    }
    return data;
  }

  let badgeVisible = readBadgeVisible();

  function accountHostProfile({ hostId, machineName, hostPublicKey, relays, sessionToken }) {
    return {
      hostId,
      machineName,
      hostPublicKey,
      relays: [currentRelayOrigin, ...(relays || []), ...(serverInfo?.peers || [])],
      sessionToken
    };
  }

  const controller = {
    active: true,
    latencies,
    testLatency,
    get testing() { return testing; },
    get automatic() { return automatic; },
    setAutomatic(enabled) {
      automatic = enabled;
      writeJsonStorage(autoKey, enabled);
      ui?.render(controller.getStatus());
      if (enabled) void testLatency();
    },
    hasSavedProfile: Boolean(savedProfile),
    get hasProfile() { return Boolean(profile); },
    get serverInfo() { return serverInfo; },
    getActiveProfile: () => (profile ? { ...profile } : null),
    getDownloadProfile(hostId) {
      if (!hostId) return null;
      if (profile?.hostId === hostId) return { ...profile };
      const profiles = loadProfiles();
      return Object.hasOwn(profiles, hostId) && profiles[hostId]?.hostId === hostId ? profiles[hostId] : null;
    },
    savedMachines: () => Object.values(loadProfiles()).map(({ hostId, machineName }) => ({ hostId, machineName })),
    rememberActivityHost(host) {
      const profiles = loadProfiles();
      if (!Object.hasOwn(profiles, host.hostId)) saveProfile(accountHostProfile(host), { activate: false });
    },
    openActivity(hostId, account) {
      const profiles = loadProfiles();
      const saved = Object.hasOwn(profiles, hostId) && profiles[hostId];
      const target = account ? accountHostProfile(account) : saved;
      if (!target || target.hostId !== hostId || saved && saved.hostPublicKey !== target.hostPublicKey) {
        throw Object.assign(new Error('请重新确认电脑身份。'), { status: 403 });
      }
      const connection = pairedClient(target, { enableP2p: false, connectTimeoutMs: 4000 });
      const EventSource = createTunnelEventSourceClass(() => connection);
      return {
        async read(signal) {
          const response = await connection.fetch('/api/activity', { signal });
          if (!response.ok) throw Object.assign(new Error(), { status: response.status });
          return response.json();
        },
        events: () => new EventSource('/api/activity/events'),
        close: () => connection.close()
      };
    },
    openDownload() {
      if (!profile) throw new Error('请先连接文件所在的电脑。');
      // The main client is replaced on a machine switch. A transfer owns its
      // connection until the final read, including retries and ZIP entries.
      const connection = pairedClient(profile, { enableP2p: true });
      return {
        fetch(path, options) {
          if (!/^\/api\/(?:agents\/[\w-]+\/)?threads\/[\w-]+\/file\?/.test(path)) throw Error('下载路径无效。');
          return connection.fetch(path, { ...options, method: 'GET' });
        },
        close: () => connection.close()
      };
    },
    openCopy(hostId, { allowCurrent = false, account = null } = {}) {
      const profiles = loadProfiles();
      const saved = Object.hasOwn(profiles, hostId) && profiles[hostId];
      let target = saved;
      if (account) {
        const fromAccount = accountHostProfile(account);
        if (!fromAccount.hostId || fromAccount.hostId !== hostId) throw new Error('目标电脑身份信息无效。');
        if (saved && saved.hostPublicKey && fromAccount.hostPublicKey && saved.hostPublicKey !== fromAccount.hostPublicKey) {
          throw new Error('目标电脑身份已变化，请重新确认。');
        }
        target = { ...(saved || {}), ...fromAccount };
        try { saveProfile(target, { activate: false }); } catch { /* ignore storage quota */ }
      }
      if (!target || (!allowCurrent && hostId === profile?.hostId)) throw new Error('请选择另一台在线或已配对的电脑。');
      const connection = pairedClient(target, { enableP2p: true });
      return {
        transportKind: () => connection.status()?.transport || 'relay',
        async call(action, payload) {
          if (!['targets', 'folders', 'workspaces', 'begin', 'write', 'cancel', 'status', 'reconnect', 'verify', 'scan-dir', 'prepare', 'select', 'read', 'push'].includes(action)) throw new Error('无效的复制或同步操作。');
          const res = await connection.fetch('/api/configuration/copy/' + action, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload), signal: AbortSignal.timeout?.(120000)
          });
          const result = await res.json().catch(() => null);
          if (!res.ok || !result) {
            throw Object.assign(new Error(result?.error || '请检查目标电脑连接和 MORAI 版本。'), { status: res.status });
          }
          return result;
        },
        close: () => connection.close()
      };
    },
    async savedPrimary(fingerprint) {
      const matches = await Promise.all(Object.values(loadProfiles()).map(async target => {
        const key = await computeKeyFingerprint(target.hostPublicKey).catch(() => '');
        return key && key === fingerprint ? target.hostId : '';
      }));
      return matches.find(Boolean);
    },
    openPrimarySettings(hostId) {
      const profiles = loadProfiles();
      const target = Object.hasOwn(profiles, hostId) && profiles[hostId];
      if (!target || target.hostId !== hostId || hostId === profile?.hostId) throw Error('请选择另一台已配对的电脑。');
      const connection = pairedClient(target, { enableP2p: false });
      return {
        async request(input) {
          const response = await connection.fetch('/api/configuration/primary', {
            method: input ? 'POST' : 'GET', signal: AbortSignal.timeout(15000),
            ...(input && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) })
          });
          const result = await response.json().catch(() => null);
          if (!response.ok || !result) throw Error(result?.error || '无法读取共享设置，请检查电脑连接、版本和远程配置权限。');
          return result;
        },
        close: () => connection.close()
      };
    },
    async primaryInvitation(hostId, scopes) {
      const connection = controller.openPrimarySettings(hostId);
      try {
        const result = await connection.request({ action: 'invite', scopes });
        if (!result.code) throw Error('请先在目标电脑启用主力机共享。');
        return result.code;
      } finally { connection.close(); }
    },
    switchSavedMachine(hostId, url = new URL('/', location.origin)) {
      url.searchParams.set('relayHost', hostId);
      // Keep per-machine drafts in memory when switching from the thread list.
      // A full navigation would also destroy controllers for running transfers.
      const inPlace = window.__moraiAndroid || hasActiveTransfers?.() || url.searchParams.get('view') === 'threads';
      if (!onHostChange || !inPlace) return location.assign(url.href);
      const profiles = loadProfiles();
      if (!Object.hasOwn(profiles, hostId)) throw new Error('请先配对目标电脑。');
      const previousId = profile?.hostId;
      profile = saveProfile(profiles[hostId]);
      lastAuthError = null;
      history.replaceState(null, '', url.href);
      startClient();
      void onHostChange(hostId, previousId);
    },
    getLastAuthError: () => lastAuthError,
    isBadgeVisible: () => badgeVisible,
    setBadgeVisible(visible) {
      badgeVisible = Boolean(visible);
      writeBadgeVisible(badgeVisible);
      ui?.syncVisibility?.();
      window.dispatchEvent(new CustomEvent('morai:relay-badge-visibility', { detail: { visible: badgeVisible } }));
      return badgeVisible;
    },
    getStatus: () => client?.status() || {
      state: profile ? 'connecting' : 'auth_error',
      transport: 'relay',
      hostId: profile?.hostId || '',
      hostFingerprint: '',
      machineName: profile?.machineName || '',
      activeRelayOrigin: '',
      relays: profile?.relays || [currentRelayOrigin],
      lastError: profile ? '' : '请登录中继账号选择在线电脑，或扫描电脑端公网二维码。',
      iceServers: []
    },
    getIceServers: () => client?.status()?.iceServers || [],
    async switchRelay(origin) {
      if (!client) return;
      if (automatic) controller.setAutomatic(false);
      await client.switchRelay(origin).catch(() => {});
    },
    async reconnect() {
      if (!client) return;
      await client.resume().catch(() => {});
    },
    async fetchOnlineHosts(signal) {
      return relayJsonFetch('/api/account/online-hosts', { method: 'GET', signal });
    },
    async accountLogin({ email, password }) {
      return relayJsonFetch('/api/account/login', {
        method: 'POST',
        body: JSON.stringify({ email, password })
      });
    },
    async accountRegister({ email, password }) {
      return relayJsonFetch('/api/account/register', {
        method: 'POST',
        body: JSON.stringify({ email, password })
      });
    },
    async accountLogout() {
      return relayJsonFetch('/api/account/logout', { method: 'POST', body: '{}' });
    },
    switchAccountHost(host, url) {
      saveProfile(accountHostProfile(host), { activate: false });
      controller.switchSavedMachine(host.hostId, url);
    },
    async connectAccountHost({ pairingCode = '', ...host }) {
      profile = saveProfile(accountHostProfile(host));
      lastAuthError = null;
      startClient(pairingCode || '');
      ui?.render(controller.getStatus());
      await client.connect();
      return controller.getStatus();
    },
    async pairWithLinkOrCode(input) {
      const text = String(input || '').trim();
      if (text.includes('#mrelay=')) {
        const u = new URL(text);
        const raw = new URLSearchParams(u.hash.slice(1)).get('mrelay');
        const decoded = decodeRelayPairingPayload(raw);
        profile = saveProfile(decoded);
        lastAuthError = null;
        startClient(decoded.pairingCode || '');
        await client.connect();
        return;
      }
      if (!client) {
        throw new Error('请先登录账号选择在线电脑，或扫描电脑端「公网 E2EE 配对二维码」。');
      }
      lastAuthError = null;
      await client.repairWithCode(text);
    },
    clearBinding() {
      client?.close();
      client = null;
      lastAuthError = null;
      if (profile?.hostId) clearActiveProfile(profile.hostId);
      profile = null;
      ui?.render(controller.getStatus());
    },
    unbind() {
      this.clearBinding();
      const url = new URL(location.href);
      url.searchParams.delete('relayHost');
      location.replace(url.href);
    }
  };

  function pairedClient(target, options) {
    const relays = target.relays?.length ? [...target.relays] : [currentRelayOrigin];
    if (automatic && relays.length > 1) {
      const preferred = readJsonStorage('morai:relay:preferred');
      const index = relays.indexOf(preferred);
      if (index > 0) relays.unshift(...relays.splice(index, 1));
    }
    return createRelayClient({
      hostId: target.hostId,
      hostPublicKey: target.hostPublicKey,
      relays,
      clientKeyPair: identity.keyPair,
      deviceName: identity.deviceName,
      platform: android ? 'android' : /iPhone|iPad/i.test(navigator.userAgent) ? 'ios-web' : /Android/i.test(navigator.userAgent) ? 'android-web' : 'desktop-web',
      accessToken: target.accessToken || '',
      sessionToken: target.sessionToken || '',
      ...options
    });
  }

  function startClient(pairingCode = '') {
    lastWake = 0;
    const previous = client;
    client = null;
    previous?.close();
    if (!profile) return;
    const next = pairedClient(profile, {
      pairingCode,
      enableP2p: true,
      onStatusChange: status => {
        if (client !== next) return;
        ui?.render(status);
        window.dispatchEvent(new CustomEvent('morai:relay-status', { detail: status }));
      },
      onAuthError: err => {
        if (client !== next) return;
        lastAuthError = err;
        ui?.render(controller.getStatus());
      }
    });
    client = next;
    void computeKeyFingerprint(profile.hostPublicKey).then(() => ui?.render(controller.getStatus())).catch(() => {});
  }

  // Run before the app's visibility/online listeners queue requests on a stale tunnel.
  function wakeRelay(event) {
    if (document.hidden && event.type !== 'morai:foreground') {
      lastWake = 0;
      return;
    }
    if (!client || lastAuthError || (event.type === 'pageshow' && !event.persisted)) return;
    const now = Date.now();
    if (now - lastWake < 500) return;
    lastWake = now;
    void client.resume().catch(() => {});
  }
  document.addEventListener('visibilitychange', wakeRelay, true);
  window.addEventListener('morai:foreground', wakeRelay, true);
  window.addEventListener('online', wakeRelay, true);
  window.addEventListener('pageshow', wakeRelay, true);

  ui = installRelayStatusUi(controller);
  if (android?.measureRelay) {
    window.addEventListener('morai:relay-status', maybeTestLatency);
    document.addEventListener('visibilitychange', maybeTestLatency);
    setInterval(maybeTestLatency, 30000);
  }

  const tunnelFetch = async (input, init) => {
    const owner = client;
    const rawUrl = typeof input === 'string'
      ? input
      : (input instanceof URL ? input.href : input?.url || '');
    let resolved;
    try {
      resolved = new URL(rawUrl, location.origin);
    } catch {
      return origFetch(input, init);
    }
    if (
      resolved.origin !== location.origin ||
      !resolved.pathname.startsWith('/api/') ||
      resolved.pathname.startsWith('/api/relay/') ||
      resolved.pathname.startsWith('/api/account/')
    ) {
      return origFetch(input, init);
    }

    let reqInit = init;
    if (typeof Request !== 'undefined' && input instanceof Request) {
      const mergedHeaders = new Headers(input.headers);
      if (init?.headers) {
        new Headers(init.headers).forEach((v, k) => mergedHeaders.set(k, v));
      }
      const method = (init?.method || input.method || 'GET').toUpperCase();
      let body = init?.body;
      if (body === undefined && !['GET', 'HEAD'].includes(method)) {
        try { body = await input.clone().arrayBuffer(); } catch {}
      }
      reqInit = {
        ...init,
        method,
        headers: mergedHeaders,
        body,
        signal: init?.signal || input.signal
      };
    }

    // Intercept /api/pair in relay mode so user can re-pair via long code or #mrelay= link
    if (resolved.pathname === '/api/pair' && (reqInit?.method || 'GET').toUpperCase() === 'POST') {
      try {
        const body = typeof reqInit?.body === 'string' ? JSON.parse(reqInit.body) : {};
        await controller.pairWithLinkOrCode(body?.code || body?.key || '');
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err?.message || '公网配对失败。' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        });
      }
    }

    if (!client) {
      return new Response(JSON.stringify({
        error: '请扫描电脑端 MORAI 的「公网 E2EE 配对二维码」以绑定主机并建立加密连接。',
        code: 'RELAY_UNBOUND'
      }), {
        status: 401,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    if (lastAuthError) {
      return new Response(JSON.stringify({
        error: lastAuthError.message || '设备未授权或已被吊销，请重新扫码配对。',
        code: lastAuthError.code || 'AUTH_REQUIRED'
      }), {
        status: 401,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    try {
      if (owner !== client) throw new DOMException('电脑已切换', 'AbortError');
      const response = await owner.fetch(resolved.pathname + resolved.search, reqInit);
      if (owner !== client) throw new DOMException('电脑已切换', 'AbortError');
      return response;
    } catch (err) {
      if (owner !== client) throw err;
      if (err?.terminal || err?.code === 'AUTH_REQUIRED' || err?.code === 'DEVICE_REVOKED' || err?.code === 'PEER_IDENTITY_MISMATCH') {
        lastAuthError = err;
        return new Response(JSON.stringify({ error: err.message, code: err.code }), {
          status: 401,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        });
      }
      throw err;
    }
  };

  // The Android overlay shares its offline model cache with its WebView. Web
  // profiles can switch computers on the same origin, even with identical IDs.
  window.fetch = android ? withModelCache(tunnelFetch) : withModelCache(tunnelFetch, () =>
    profile && client && !lastAuthError && client.status().state === 'connected' ? webModelCache(profile) : null);
  window.EventSource = createTunnelEventSourceClass(() => client);
  window.WebSocket = createTunnelWebSocketClass(() => client);
  controller.cachedImage = installEncryptedImageInterception(window.fetch, () => profile?.hostId || '');
  installEncryptedXhrInterception(window.fetch);
  window.__moraiRelay = controller;

  if (profile) {
    startClient(initialPairingCode);
    onTransportReady?.();
    ui.render(controller.getStatus());
    // Initiate E2EE handshake immediately before app.js loads /api/threads
    try {
      await client.connect();
      if (profile !== savedProfile || linkedHostId) profile = saveProfile(profile);
    } catch {
      // Auth errors or transient offline states are surfaced cleanly by app.js & status pill
    }
  } else {
    ui.render(controller.getStatus());
  }

  return controller;
}
