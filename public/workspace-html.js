import { fetchWorkspaceDownload } from './workspace-download.js';
import { videoEngine } from './video-player.js';

// Build an inert document before handing it to the opaque frame. Only declared
// web resources are transferred. The project never gets a message-based file reader.
const project = 'https://morai-project.invalid/';
const mime = {
  js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', wasm: 'application/wasm',
  png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', ico: 'image/x-icon',
  avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
  otf: 'font/otf', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
  csv: 'text/csv', glb: 'model/gltf-binary', gltf: 'model/gltf+json', bin: 'application/octet-stream'
};
function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function replaceAll(text, pattern, replace) {
  const hits = [...text.matchAll(pattern)];
  const values = await Promise.all(hits.map(match => replace(...match)));
  let index = 0;
  return text.replace(pattern, () => values[index++]);
}

// This function is serialized into the frame. Never include a MORAI URL, session
// token or live reference to the parent in it.
function installAssets(resources) {
  const resolve = input => {
    if (typeof input !== 'string' && !(input instanceof URL)) return input;
    const url = new URL(input, document.baseURI);
    return resources[url.href] || input;
  };
  const request = window.fetch.bind(window);
  window.fetch = (input, init) => request(resolve(input), init);
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url, ...args) { return open.call(this, method, resolve(url), ...args); };
}

// Serialized into the isolated project. Only the parent resolves project URLs
// to authorized files. No shell origin, signed URL or session enters the frame.
function installVideos(engine, origin, allowed) {
  const resolve = path => !allowed || allowed.includes(path);
  function read(path, { signal, relayOnly } = {}) {
    return new Promise((yes, no) => {
      signal?.throwIfAborted();
      const { port1, port2 } = new MessageChannel();
      const abort = () => {
        port1.postMessage('abort');
        port1.close();
        no(signal.reason);
      };
      signal?.addEventListener('abort', abort, { once: true });
      port1.onmessage = ({ data }) => {
        signal?.removeEventListener('abort', abort);
        port1.close();
        if (data.error) no(Error('视频资源不可用'));
        else yes(new Response(data.body, { status: data.status, headers: data.headers }));
      };
      parent.postMessage({ type: 'morai:project-video', path, relayOnly }, '*', [port2]);
    });
  }
  let library;
  async function load() {
    const blob = await (await read(null)).blob();
    const url = URL.createObjectURL(blob);
    try { return await import(url); }
    finally { URL.revokeObjectURL(url); }
  }
  async function original(path, signal) {
    const response = await read(path, { signal });
    if (!response.ok) throw Error();
    const blob = await response.blob();
    signal.throwIfAborted();
    const url = URL.createObjectURL(blob);
    signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
    return url;
  }
  engine().observe({ origin, resolve, read, original, sandbox: true, route: () => allowed ? 'tunnel' : 'relay', load: () => library ??= load() });
}

const videoPath = /\.(?:mp4|m4v|mov|ogv|mkv|webm)$/i;
function attachVideos(frame, signal, files, shared) {
  let pending = 0;
  window.addEventListener('message', async ({ source, origin, data, ports }) => {
    if (source !== frame.contentWindow || origin !== 'null' || data?.type !== 'morai:project-video' || !ports[0]) return;
    const port = ports[0];
    const controller = new AbortController();
    const abort = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(25000)]);
    port.onmessage = () => controller.abort();
    pending++;
    try {
      if (pending > 12) throw Error();
      let response;
      const { path } = data;
      const part = typeof path === 'string' && /[?&]__morai_hls=(info|[a-f0-9]{24}-(?:master\.m3u8|\d{3,4}(?:\.m3u8|-\d+\.ts)))$/.exec(path);
      if (path === null) {
        response = await fetch('/hls-light.js', { signal: abort });
      } else {
        if (typeof path !== 'string' || !/^\/(?!\/)[^\s\\#]+$/.test(path) || path.length > 8192) throw Error();
        const key = part ? path.slice(0, part.index) : path;
        if (!shared && !videoPath.test(key.split('?')[0]) || new URL(key, project).searchParams.has('__morai_hls')) throw Error();
        const init = { signal: abort, cache: 'no-store', relayOnly: data.relayOnly === true };
        if (shared) response = await shared.read(path, init);
        else {
          const file = files.get(key);
          if (!file) throw Error();
          response = await fetch(file + (part ? '&__morai_hls=' + part[1] : ''), init);
        }
      }
      const type = response.headers.get('content-type') || '';
      const length = Number(response.headers.get('content-length'));
      const max = path === null || part ? 6 * 1024 ** 2 : 64 * 1024 ** 2;
      if (!response.ok || !length || length > max ||
          (path === null ? !/javascript/.test(type) : part?.[1] === 'info' ? !/^application\/json/.test(type) :
            !/^(?:video\/|application\/vnd\.apple\.mpegurl)/i.test(type))) {
        await response.body?.cancel();
        throw Error();
      }
      let body = await response.arrayBuffer();
      if (!shared && part && part[1].endsWith('.m3u8')) {
        // Do not expose the API's path query in the sandbox playlist.
        body = new TextEncoder().encode(new TextDecoder().decode(body).replace(/^\?[^\n]*__morai_hls=/gm, '?__morai_hls=')).buffer;
      }
      const headers = { 'content-type': type, 'content-length': String(body.byteLength),
        'x-morai-encoder': response.headers.get('x-morai-encoder') || '' };
      port.postMessage({ body, status: 200, headers }, [body]);
    } catch { port.postMessage({ error: true }); }
    finally { pending--; port.close(); }
  }, { signal });
}

async function assemble(data, url, signal, shared) {
  const entry = new URL(shared ? url : data.relPath.split('/').map(encodeURIComponent).join('/'), project);
  const api = shared ? null : new URL(url, location.href);
  if (entry.origin !== new URL(project).origin || api && (api.origin !== location.origin ||
      !/^\/api\/(?:agents\/[\w-]+\/)?threads\/[\w-]+\/file$/.test(api.pathname) ||
      api.searchParams.get('path') !== data.relPath)) throw Error('项目文件路径不匹配。');
  const resources = new Map(), imports = {}, assets = {};
  const videos = new Map();
  let bytes = data.size || 0, skipped = 0;
  async function file(path, target) {
    const query = new URLSearchParams({ path });
    const response = shared ? await shared.read(target.pathname + target.search, { signal }) :
      await fetchWorkspaceDownload(api.pathname + '?' + query, signal);
    if (!response.ok) throw Error('无法读取项目资源。');
    if (bytes + Number(response.headers.get('content-length')) > 64 * 1024 ** 2) {
      await response.body.cancel();
      throw Error('资源较大，请选择「运行网页」。');
    }
    const blob = await response.blob();
    bytes += blob.size;
    if (bytes > 64 * 1024 ** 2) throw Error('页面及资源超出 64 MB 预览上限。');
    return blob;
  }
  function local(value, base) {
    if (!value || value.startsWith('#') || !URL.canParse(value, base)) return;
    const target = new URL(value, base);
    if (target.origin !== entry.origin) return;
    return target;
  }
  function declareVideo(target, tag) {
    if (!target) return false;
    if (!videoPath.test(target.pathname) && !(shared && tag &&
        (!/\.[^/]+$/.test(target.pathname) || /^video\/(?:mp4|webm|ogg)/i.test(tag.type || '')))) return false;
    if (shared) return true;
    const path = decodeURIComponent(target.pathname.slice(1));
    if (videos.size >= 200 || /[\\:\0]/.test(path) ||
        path.split('/').some(part => !part || part.startsWith('.') || /^(?:secrets?|credentials?|passwords?|tokens?|auth)(?:[.-]|$)/i.test(part))) return false;
    videos.set(target.pathname + target.search, api.pathname + '?' + new URLSearchParams({ path }));
    return true;
  }
  async function asset(value, base, chain = []) {
    const target = local(value, base);
    if (!target) return value;
    const fragment = target.hash;
    target.hash = '';
    const key = target.href;
    const path = decodeURIComponent(target.pathname.slice(1));
    const ext = path.split('.').at(-1).toLowerCase();
    if (!shared && (!Object.hasOwn(mime, ext) || path.includes('\\') || path.includes(':') ||
        path.split('/').some(part => !part || part.startsWith('.') || /^(?:secrets?|credentials?|passwords?|tokens?|auth)(?:[.-]|$)/i.test(part)))) {
      skipped++;
      return 'data:,';
    }
    if (chain.includes(key) || chain.length >= 20) return 'data:,';
    if (!resources.has(key)) {
      if (resources.size >= 200) { skipped++; return 'data:,'; }
      const pending = (async () => {
        let blob = await file(path, target);
        const type = shared && blob.type ? blob.type.split(';')[0] : mime[ext];
        const module = /(?:java|ecma)script/.test(type);
        const trace = [...chain, key];
        if (type === 'text/css') blob = new Blob([await styles(await blob.text(), key, trace)]);
        if (module) blob = new Blob([await script(await blob.text(), key, trace)]);
        const source = await dataUrl(blob.slice(0, blob.size, type));
        if (module) imports[key] = source;
        return source;
      })().catch(error => {
        if (signal.aborted) throw error;
        skipped++;
        return 'data:,';
      });
      resources.set(key, pending);
    }
    return (await resources.get(key)) + fragment;
  }
  function styles(css, base, trace) {
    return replaceAll(css, /(url\(\s*|@import\s+)(["']?)([^"')\s]+)\2/gi,
      async (_, before, quote, path) => before + quote + await asset(path, base, trace) + quote);
  }
  async function script(code, base, trace) {
    // Leave bare package specifiers to the project's own import map.
    const modules = await replaceAll(code, /(\b(?:import\s*\(?|from)\s*)(["'])(\.{0,2}\/[^"']+)\2/g,
      async (match, prefix, quote, path) => {
        const target = local(path, base);
        if (!target) return match;
        if (!resources.has(target.href)) await asset(path, base, trace);
        return prefix + quote + target.href + quote;
      });
    if (shared) return modules;
    for (const [, path] of modules.matchAll(/(?:\.src\s*=|setAttribute\(\s*['"]src['"]\s*,)\s*["']([^"']+)["']/g)) {
      declareVideo(local(path, documentBase));
    }
    const calls = modules.matchAll(/\b(?:fetch|new URL)\s*\(\s*["']([^"']+)["']/g);
    for (const [, path] of calls) {
      const target = local(path, documentBase);
      if (declareVideo(target)) continue;
      if (!target || resources.has(target.href) && !assets[target.href]) continue;
      assets[target.href] = await asset(path, documentBase, trace);
    }
    return modules;
  }

  const doc = document.implementation.createHTMLDocument('');
  doc.documentElement.innerHTML = data.text;
  const base = doc.querySelector('base[href]') || doc.createElement('base');
  const documentBase = new URL(base.getAttribute('href') || '', entry).href;
  for (const el of doc.querySelectorAll('script[src],link[href],img[src],source[src],video[src],video[poster],audio[src],track[src],image[href],use[href]')) {
    if (el.localName === 'link' && !/(stylesheet|icon|preload)/i.test(el.rel)) continue;
    for (const attr of ['href', 'src', 'poster']) {
      const value = el.getAttribute(attr);
      if (attr === 'src' && (el.localName === 'video' || el.localName === 'source' && el.parentElement?.localName === 'video') &&
          declareVideo(local(value, documentBase), el)) {
        const video = el.localName === 'video' ? el : el.parentElement;
        video.dataset.moraiVideo ||= value;
        el.removeAttribute('src');
        continue;
      }
      if (attr === 'href' && el.localName === 'link' && el.rel === 'preload' && declareVideo(local(value, documentBase))) {
        el.removeAttribute('href');
        continue;
      }
      if (value && local(value, documentBase)) el.setAttribute(attr, await asset(value, documentBase));
    }
  }
  for (const el of doc.querySelectorAll('[srcset]')) {
    const value = el.getAttribute('srcset');
    if (!value.includes('data:')) el.setAttribute('srcset', await replaceAll(value, /(^|,\s*)([^,\s]+)/g,
      async (_, sep, path) => sep + await asset(path, documentBase)));
  }
  for (const el of doc.querySelectorAll('style')) el.textContent = await styles(el.textContent, documentBase, []);
  for (const el of doc.querySelectorAll('[style]')) el.setAttribute('style', await styles(el.getAttribute('style'), documentBase, []));
  for (const el of doc.querySelectorAll('script:not([src])')) {
    if (!el.type || el.type === 'module' || /javascript/.test(el.type)) el.textContent = await script(el.textContent, documentBase, []);
  }
  const embed = value => JSON.stringify(value).replaceAll('<', '\\u003c');
  const loader = doc.createElement('script');
  loader.textContent = shared ? '(' + shared.install.toString() + ')(' + embed(entry.origin) + ');' :
    '(' + installAssets.toString() + ')(' + embed(assets) + ');';
  if (shared || videos.size) loader.textContent += '\n(' + installVideos.toString() + ')(' + videoEngine.toString() +
    ',' + embed(entry.origin) + ',' + embed(shared ? null : [...videos.keys()]) + ');';
  const map = doc.createElement('script');
  map.type = 'importmap';
  map.textContent = embed({ imports });
  const referrer = doc.createElement('meta');
  referrer.name = 'referrer';
  referrer.content = 'no-referrer';
  // The synthetic base belongs to the sandbox, not the shell with base-uri 'none'.
  const root = doc.documentElement;
  const head = doc.head;
  root.remove();
  base.href = documentBase;
  head.prepend(base, referrer, map, loader);
  return { html: '<!doctype html>' + root.outerHTML, skipped, videos };
}

// Codex fragments are self-contained. Never resolve their relative URLs
// against the user's workspace or expose a bridge back to the conversation.
function visualizationDocument(text) {
  return `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none';
      script-src 'unsafe-inline' https://persistent.oaistatic.com/plugins/visualize/ https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://esm.sh https://unpkg.com;
      style-src 'unsafe-inline' https://fonts.googleapis.com https://fonts.bunny.net; img-src data: blob:;
      font-src data: https://fonts.gstatic.com https://fonts.bunny.net">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <style>
      :root { --background: white; --foreground: #202124; --card: #f6f7f9; --card-foreground: var(--foreground);
        --muted: #eef0f3; --muted-foreground: #606570; --border: #dcdfe4; --primary: var(--foreground);
        --primary-foreground: white; --blue: #2563eb; --green: #16805e; --red: #c23333; --orange: #be600e;
        --purple: #7856be; --yellow: #ba8b07; --viz-series-1: var(--blue); --viz-series-2: var(--green);
        --viz-series-3: var(--orange); --viz-series-4: var(--purple); --viz-series-5: var(--red); --viz-series-6: var(--yellow);
        --font-size-base: 14px; font: var(--font-size-base)/1.5 system-ui, sans-serif; color: var(--foreground) }
      * { box-sizing: border-box } button, input, select, textarea { font: inherit } button { cursor: pointer }
      .card, .btn { padding: .65em; border-radius: .7em; border: 1px solid var(--border); background: var(--card) }
      .btn-primary, .btn[aria-pressed=true] { color: var(--primary-foreground); background: var(--primary) }
      .viz-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap: 12px }
      .viz-row, .viz-controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center }
      .text-muted { color: var(--muted-foreground) } .text-small { font-size: .86em }
    </style>
    <script>window.openai = { widgetState: null, async setWidgetState(state) { this.widgetState = state; } };</script>
    <body>` + text;
}

export async function projectPreview(box, data, url, signal, status, shared) {
  status.textContent = '正在加载项目资源…';
  const result = data.temporary || data.external ? { html: '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'; ' +
    'script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; media-src data: blob:; font-src data:">' + data.text } :
    data.visualization ? { html: visualizationDocument(data.text) } : await assemble(data, url, signal, shared);
  if (signal.aborted) return;
  const frame = document.createElement('iframe');
  frame.className = 'workspace-html';
  frame.title = 'HTML 项目预览';
  const policy = 'allow-scripts allow-forms allow-downloads allow-modals';
  // Chromium bypasses the service worker for an already opaque navigation.
  // The worker applies the same sandbox via CSP. Require an opaque-origin
  // handshake in both cases before sending any project content.
  if (!navigator.serviceWorker?.controller) frame.sandbox = policy;
  frame.referrerPolicy = 'no-referrer';
  await new Promise((resolve, reject) => {
    function cleanup() {
      clearTimeout(timer);
      frame.onload = frame.onerror = null;
      window.removeEventListener('message', ready);
      signal.removeEventListener('abort', fail);
    }
    function fail() {
      cleanup();
      frame.remove();
      reject(Error('无法启动 HTML 项目预览。'));
    }
    function ready(event) {
      if (event.source !== frame.contentWindow || event.origin !== 'null' || event.data !== 'morai:preview-ready') return;
      cleanup();
      resolve();
    }
    let timer = setTimeout(fail, 12000);
    // Browsers also fire load for a blocked frame. Allow its queued ready
    // message to arrive, then let the caller show the isolated static preview.
    frame.onload = () => {
      clearTimeout(timer);
      timer = setTimeout(fail, 500);
    };
    frame.onerror = fail;
    window.addEventListener('message', ready);
    signal.addEventListener('abort', fail, { once: true });
    frame.src = '/workspace-runner.html';
    box.append(frame);
  });
  if (signal.aborted) return frame.remove();
  signal.addEventListener('abort', () => frame.remove(), { once: true });
  frame.sandbox = policy;
  shared?.attach(frame);
  if (shared || result.videos?.size) attachVideos(frame, signal, result.videos, shared);
  frame.contentWindow.postMessage({ type: 'morai:preview', html: result.html }, '*');
  if (shared) {
    status.textContent = result.skipped ? result.skipped + ' 项资源无法载入或超过预览限制。' : '';
    return;
  }
  status.textContent = data.external ? '外部文件预览 · 仅加载本文件内嵌的资源' :
    data.temporary ? '临时文件预览 · 仅加载本文件内嵌的资源' :
    data.visualization ? '交互预览 · 选择仅在本次预览中保留' :
    result.skipped ? '有 ' + result.skipped + ' 项资源未载入，可点「运行网页」按需加载。' : '项目预览 · 已启用脚本和资源';
}
