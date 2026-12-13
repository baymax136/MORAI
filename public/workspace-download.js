// Only expose complete ranges to the browser. Once the service worker has written
// bytes to a download it cannot seek back to replace a short or interrupted part.
const PART_BYTES = 2 * 1024 * 1024;
const IDLE_MS = 20_000;
const RETRIES = 4;
const changed = '电脑上的文件已更改，请重新下载。';

class DownloadError extends Error {}

async function readPart(response, length, resetTimer) {
  const reader = response.body.getReader();
  const bytes = new Uint8Array(length);
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > length) throw new DownloadError('下载数据超出请求范围。');
    bytes.set(value, received);
    received += value.length;
    resetTimer();
  }
  if (received !== length) throw new Error('文件传输不完整。');
  return bytes;
}

export async function fetchWorkspaceDownload(url, signal, onRecovery) {
  let total, etag, active;
  let offset = 0;
  let cancelled = false;
  let relayOnly = false;
  function cancel() {
    cancelled = true;
    active?.abort();
  }
  async function nextPart() {
    // Start the browser's download promptly even on a slow connection.
    const last = offset ? Math.min(total - 1, offset + PART_BYTES - 1) : 256 * 1024 - 1;
    const headers = { Range: `bytes=${offset}-${last}` };
    if (etag) headers['If-Match'] = etag;
    for (let attempt = 0; ; attempt++) {
      if (cancelled || signal?.aborted) throw new DOMException('已取消下载。', 'AbortError');
      const request = new AbortController();
      active = request;
      signal?.addEventListener('abort', cancel, { once: true });
      let timer;
      function resetTimer() {
        clearTimeout(timer);
        timer = setTimeout(() => request.abort(), IDLE_MS);
      }
      try {
        resetTimer();
        const response = await fetch(url, { cache: 'no-store', headers, signal: request.signal, relayOnly });
        resetTimer();
        // Older desktops ignore Range. A full response is safe only at the beginning.
        if (response.status === 200 && !offset) return response;
        if (response.status === 200 || response.status === 412 || response.status === 416) {
          throw new DownloadError(changed);
        }
        if (response.status !== 206) {
          if (response.status >= 500 || [408, 429].includes(response.status)) throw new Error('下载暂时中断。');
          const data = await response.json().catch(() => ({}));
          throw new DownloadError(data.error || `下载失败（HTTP ${response.status}）。`);
        }
        const tag = response.headers.get('etag');
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range'));
        if (!range || !tag || tag.startsWith('W/')) throw new DownloadError('无法核对文件版本或下载范围。');
        const [start, end, size] = range.slice(1).map(Number);
        if (etag && (tag !== etag || total !== size)) throw new DownloadError(changed);
        if (!Number.isSafeInteger(size) || size <= offset || start !== offset ||
            end !== Math.min(last, size - 1) || Number(response.headers.get('content-length')) !== end - start + 1) {
          throw new DownloadError('下载范围有误，请重新下载。');
        }
        total = size;
        etag = tag;
        const bytes = await readPart(response, end - start + 1, resetTimer);
        if (attempt) onRecovery?.(offset + bytes.length, 0);
        offset += bytes.length;
        return bytes;
      } catch (error) {
        request.abort();
        if (cancelled || signal?.aborted || error instanceof DownloadError || error?.terminal) throw error;
        if (attempt >= RETRIES) throw new Error('多次尝试续传失败，请检查网络和电脑连接后重新下载。');
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        active = null;
      }
      // A stalled WebRTC data channel may still look open to the browser.
      relayOnly = true;
      onRecovery?.(offset, attempt + 1);
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }

  const first = await nextPart();
  if (first instanceof Response) return first;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(first);
      if (offset === total) controller.close();
    },
    async pull(controller) {
      const bytes = await nextPart();
      if (cancelled) return;
      controller.enqueue(bytes);
      if (offset === total) controller.close();
    },
    cancel
  }, { highWaterMark: 0 });
  return new Response(body, { headers: { 'Content-Length': String(total) } });
}
