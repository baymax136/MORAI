import { fetchWorkspaceDownload } from './workspace-download.js';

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

async function assemble(data, url, signal) {
  const entry = new URL(data.relPath.split('/').map(encodeURIComponent).join('/'), project);
  const api = new URL(url, location.href);
  if (api.origin !== location.origin || !/^\/api\/(?:agents\/[\w-]+\/)?threads\/[\w-]+\/file$/.test(api.pathname) ||
      api.searchParams.get('path') !== data.relPath) throw Error('项目文件路径不匹配。');
  const resources = new Map(), imports = {}, assets = {};
  let bytes = data.size || 0, skipped = 0;
  async function file(path) {
    const query = new URLSearchParams({ path });
    const response = await fetchWorkspaceDownload(api.pathname + '?' + query, signal);
    if (!response.ok) throw Error('无法读取项目资源。');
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
  async function asset(value, base, chain = []) {
    const target = local(value, base);
    if (!target) return value;
    const fragment = target.hash;
    target.hash = '';
    const key = target.href;
    const path = decodeURIComponent(target.pathname.slice(1));
    const ext = path.split('.').at(-1).toLowerCase();
    if (!Object.hasOwn(mime, ext) || path.includes('\\') || path.includes(':') ||
        path.split('/').some(part => !part || part.startsWith('.') || /^(?:secrets?|credentials?|passwords?|tokens?|auth)(?:[.-]|$)/i.test(part))) {
      skipped++;
      return 'data:,';
    }
    if (chain.includes(key) || chain.length >= 20) return 'data:,';
    if (!resources.has(key)) {
      if (resources.size >= 200) { skipped++; return 'data:,'; }
      const pending = (async () => {
        let blob = await file(path);
        const trace = [...chain, key];
        if (ext === 'css') blob = new Blob([await styles(await blob.text(), key, trace)]);
        if (ext === 'mjs' || ext === 'js') blob = new Blob([await script(await blob.text(), key, trace)]);
        const source = await dataUrl(blob.slice(0, blob.size, mime[ext]));
        if (ext === 'mjs' || ext === 'js') imports[key] = source;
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
    const calls = modules.matchAll(/\b(?:fetch|new URL)\s*\(\s*["']([^"']+)["']/g);
    for (const [, path] of calls) {
      const target = local(path, documentBase);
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
  loader.textContent = '(' + installAssets.toString() + ')(' + embed(assets) + ');';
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
  return { html: '<!doctype html>' + root.outerHTML, skipped };
}

export async function projectPreview(box, data, url, signal, status) {
  status.textContent = '正在加载项目资源…';
  const result = await assemble(data, url, signal);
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
  frame.contentWindow.postMessage({ type: 'morai:preview', html: result.html }, '*');
  status.textContent = result.skipped ? '部分项目资源不可用（' + result.skipped + '）' : '项目预览 · 已启用脚本和资源';
}
