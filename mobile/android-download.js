// Runs only inside the service-owned WebView. No connection to the chat page.
import { fetchWorkspaceDownload } from './workspace-download.js';
import { createRelayClient } from './relay-client.mjs';
import { importIdentityKeyPair } from './tunnel-crypto.mjs';

async function fetchDirect(url, options) {
  // A Range on the WebView request would seek again inside the desktop's
  // already sliced stream. Only the native HTTP request should carry it.
  const requestHeaders = new Headers(options.headers);
  requestHeaders.set('X-Morai-File-Range', requestHeaders.get('Range'));
  requestHeaders.delete('Range');
  const response = await fetch(url, { ...options, headers: requestHeaders });
  if (!response.ok) return response;
  // Only the native LAN interceptor supplies this header. Ignore WebView's
  // synthetic length and keep range, version and byte-count checks intact.
  const headers = new Headers(response.headers);
  const length = headers.get('X-Morai-File-Length');
  headers.delete('Content-Length');
  if (length !== null) headers.set('Content-Length', length);
  return new Response(response.body, { status: response.status, headers });
}

export async function transfer(job, send) {
  let client;
  try {
    if (job.profile) {
      const { hostId, hostPublicKey, relays, accessToken, sessionToken } = job.profile;
      client = createRelayClient({
        hostId, hostPublicKey, relays, accessToken, sessionToken, enableP2p: false,
        platform: 'android', deviceName: job.identity.deviceName || 'MORAI 安卓',
        clientKeyPair: await importIdentityKeyPair(job.identity)
      });
    }
    for (const [index, file] of job.files.entries()) {
      if (file.complete) continue;
      const start = file.offset || 0;
      const slice = start ? { start, end: file.length - 1, size: file.length, version: { etag: file.tag } } : undefined;
      const response = await fetchWorkspaceDownload(file.url, undefined, undefined, undefined, slice,
        client ? client.fetch : fetchDirect);
      const length = response.headers.get('content-length');
      await send({ action: 'begin', index, start, length: length === null ? -1 : start + Number(length),
        tag: response.headers.get('etag') || '' });
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const chunk = job.binary ? 256 * 1024 : 48 * 1024;
          for (let i = 0; i < value.length; i += chunk) {
            const part = value.subarray(i, i + chunk);
            // Exactly one outstanding write, even on a slow document provider.
            await send(job.binary ? part.slice().buffer : { action: 'write', bytes: btoa(String.fromCharCode(...part)) });
          }
        }
      } finally { await reader.cancel().catch(() => {}); }
      await send({ action: 'end', index });
    }
    await send({ action: 'finish' });
  } catch (error) {
    await send({ action: 'error', restart: Boolean(error.restart), message: error.message || '下载中断，请重试。' });
  } finally { client?.close(); }
}

const pipe = window.moraiDownloadPipe;
if (pipe) {
  const send = message => new Promise((resolve, reject) => {
    pipe.onmessage = event => {
      const reply = JSON.parse(event.data);
      if (reply.error) reject(Error(reply.error));
      else resolve(reply);
    };
    pipe.postMessage(message instanceof ArrayBuffer ? message : JSON.stringify(message));
  });
  void send({ action: 'ready' }).then(job => transfer(job, send));
}
