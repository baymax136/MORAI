// MORAI Static Shell Service Worker
// Caches static UI shell assets so that even if Primary Server A goes offline,
// opening the PWA from the home screen still boots the UI and fails over to Standby Server B.

const CACHE_NAME = 'morai-shell-v0.1.33';
const workspaceDownloads = new Map();
const workspaceDownloadPath = /^\/__morai-download\/([a-f0-9-]{36})$/;

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('morai-shell-') && k !== CACHE_NAME).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', ({ data, ports, source }) => {
  if (data?.type !== 'morai:workspace-download' || source?.type !== 'window' || !ports[0]) return;
  const { token, name } = data;
  if (!workspaceDownloadPath.test(`/__morai-download/${token}`) || typeof name !== 'string' || !name || workspaceDownloads.has(token)) return;
  const port = ports[0];
  const timer = setTimeout(() => {
    workspaceDownloads.delete(token);
    port.close();
  }, 10_000);
  workspaceDownloads.set(token, { port, name, timer });
  port.postMessage({ type: 'ready' });
});

async function workspaceDownloadResponse({ port, name }) {
  function ask(type) {
    return new Promise((resolve, reject) => {
      port.onmessage = ({ data }) => {
        if (data.type === 'error') reject(new Error('Workspace download interrupted'));
        else resolve(data);
      };
      port.postMessage({ type });
    });
  }

  let metadata;
  try {
    metadata = await ask('open');
  } catch {
    port.close();
    return new Response(null, { status: 502 });
  }

  const length = /^\d+$/.test(metadata.length) ? Number(metadata.length) : null;
  let received = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const chunk = await ask('read');
        if (chunk.type === 'end') {
          if (length !== null && received !== length) throw new Error('Incomplete workspace download');
          controller.close();
          port.postMessage({ type: 'closed' });
          port.close();
        } else {
          received += chunk.value.byteLength;
          if (length !== null && received > length) throw new Error('Invalid workspace download length');
          controller.enqueue(chunk.value);
        }
      } catch (error) {
        port.postMessage({ type: 'failed' });
        port.close();
        controller.error(error);
      }
    },
    cancel() {
      port.postMessage({ type: 'cancel' });
      port.close();
    }
  });
  const filename = encodeURIComponent(name).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16));
  const headers = new Headers({
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  if (length !== null) headers.set('Content-Length', metadata.length);
  return new Response(stream, { headers });
}

function isCacheableStaticRequest(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/') ||
      url.pathname.startsWith('/downloads/') || url.pathname === '/health') return false;
  return true;
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const match = url.origin === self.location.origin && workspaceDownloadPath.exec(url.pathname);
  if (event.request.method === 'GET' && match) {
    const token = match[1];
    const download = workspaceDownloads.get(token);
    if (!download || event.request.mode !== 'navigate') {
      event.respondWith(new Response(null, { status: 404 }));
      return;
    }
    workspaceDownloads.delete(token);
    clearTimeout(download.timer);
    event.respondWith(workspaceDownloadResponse(download));
    return;
  }
  if (!isCacheableStaticRequest(event.request)) return;
  // Static-only relay upgrades may still serve the shell's frame-ancestors 'none'
  // for this page. Apply the isolated runner policy only to this exact asset.
  if (url.pathname === '/workspace-runner.html' && event.request.destination === 'iframe') {
    event.respondWith((async () => {
      const response = await fetch(url.href, { redirect: 'error', cache: 'no-store' });
      if (!response.ok || !response.headers.get('Content-Type')?.startsWith('text/html')) return Response.error();
      return new Response(response.body, { headers: {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Security-Policy': "sandbox allow-scripts allow-forms allow-downloads allow-modals; frame-ancestors 'self'; object-src 'none'", 'Referrer-Policy': 'no-referrer'
      } });
    })());
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const response = await fetch(event.request);
      if (response && response.ok && response.type === 'basic') {
        void cache.put(event.request, response.clone());
      }
      return response;
    } catch {
      const cached = await cache.match(event.request) ||
        (event.request.mode === 'navigate' ? await cache.match('/') : null);
      if (cached) return cached;
      return new Response('当前节点不可达且尚无离线缓存，请打开备用公网地址。', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }
  })());
});
