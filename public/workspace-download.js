// Only expose complete ranges to the browser. Once the service worker has written
// bytes to a download it cannot seek back to replace a short or interrupted part.
const PART_BYTES = 2 * 1024 * 1024;
const IDLE_MS = 20_000;
const RETRIES = 4;
const changed = '电脑上的文件已更改，请重新下载。';

class DownloadError extends Error {}

async function readPart(response, length, resetTimer, onProgress) {
  const reader = response.body.getReader();
  const bytes = new Uint8Array(length);
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > length) throw new DownloadError('下载数据超出请求范围。');
    bytes.set(value, received);
    received += value.length;
    onProgress?.(received);
    resetTimer();
  }
  if (received !== length) throw new Error('文件传输不完整。');
  return bytes;
}

export function trackResponse(response, onProgress) {
  if (!onProgress || !response.ok || !response.body) return response;
  const total = Number(response.headers.get('content-length')) || 0;
  let loaded = 0;
  return new Response(response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      onProgress(loaded, total);
      controller.enqueue(chunk);
    }
  })), { headers: response.headers, status: response.status });
}

export async function fetchWorkspaceDownload(url, signal, onRecovery, onProgress) {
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
        if (response.status === 200 && !offset) return trackResponse(response, onProgress);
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
        const bytes = await readPart(response, end - start + 1, resetTimer, loaded => onProgress?.(offset + loaded, total));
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

// Store entries without recompression. Data descriptors allow each file to be
// transferred once, without buffering the archive or creating it on the host.
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function zipRecord(length, signature) {
  const view = new DataView(new ArrayBuffer(length));
  view.setUint32(0, signature, true);
  return view;
}

const zipLimit = 0xffffffff;

export function workspaceZip(files, fetchEntry, signal, progress) {
  const encoder = new TextEncoder();
  const entries = files.map(file => {
    const path = file.relPath;
    if (/[:\\\x00-\x1f]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) {
      throw Error('无法打包此路径：' + path);
    }
    const name = encoder.encode(file.directory ? path + '/' : path);
    if (name.length > 65535) throw Error('文件路径过长：' + path);
    return { file, name };
  });
  const overhead = entries.reduce((n, entry) => n + 92 + entry.name.length * 2, 22);
  const known = files.every(file => Number.isSafeInteger(file.size) && file.size >= 0);
  const total = known ? files.reduce((sum, file) => sum + file.size, 0) : 0;
  const tooLarge = '单个 ZIP 需小于 4 GB 且少于 65535 项，请分批下载。';
  if (files.length >= 65535 || overhead + total >= zipLimit) throw Error(tooLarge);

  const abort = new AbortController();
  async function* chunks() {
    let offset = 0;
    let received = 0;
    const central = [];
    const date = new Date();
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    for (const [index, { file, name }] of entries.entries()) {
      const start = offset;
      const update = bytes => progress?.(received + bytes, total, index, file);
      update(0);
      const response = await fetchEntry(file, abort.signal, update);
      const reader = response.body.getReader();
      let crc = -1;
      let size = 0;
      try {
        const header = zipRecord(30 + name.length, 0x04034b50);
        header.setUint16(4, 20, true);
        header.setUint16(6, 0x808, true); // UTF-8, trailing descriptor
        header.setUint16(10, time, true);
        header.setUint16(12, day, true);
        header.setUint16(26, name.length, true);
        new Uint8Array(header.buffer).set(name, 30);
        offset += header.byteLength;
        yield new Uint8Array(header.buffer);
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (received + size + overhead >= zipLimit) throw Error(tooLarge);
          for (let i = 0; i < value.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ value[i]) & 255];
          yield value;
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      const length = response.headers.get('content-length');
      if (length !== null && size !== Number(length)) throw Error('文件传输不完整：' + file.relPath);
      received += size;
      crc = ~crc;
      const descriptor = zipRecord(16, 0x08074b50);
      descriptor.setUint32(4, crc, true);
      descriptor.setUint32(8, size, true);
      descriptor.setUint32(12, size, true);
      offset += size + descriptor.byteLength;
      yield new Uint8Array(descriptor.buffer);
      const record = zipRecord(46 + name.length, 0x02014b50);
      record.setUint16(4, 20, true);
      record.setUint16(6, 20, true);
      record.setUint16(8, 0x808, true);
      record.setUint16(12, time, true);
      record.setUint16(14, day, true);
      record.setUint32(16, crc, true);
      record.setUint32(20, size, true);
      record.setUint32(24, size, true);
      record.setUint16(28, name.length, true);
      if (file.directory) record.setUint32(38, 0x10, true);
      record.setUint32(42, start, true);
      new Uint8Array(record.buffer).set(name, 46);
      central.push(new Uint8Array(record.buffer));
    }
    const end = zipRecord(22, 0x06054b50);
    end.setUint16(8, central.length, true);
    end.setUint16(10, central.length, true);
    end.setUint32(12, central.reduce((sum, bytes) => sum + bytes.length, 0), true);
    end.setUint32(16, offset, true);
    yield* central;
    yield new Uint8Array(end.buffer);
  }
  const iterator = chunks();
  signal?.addEventListener('abort', () => abort.abort(), { once: true });
  return new Response(new ReadableStream({
    async pull(controller) {
      const { done, value } = await iterator.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel() {
      abort.abort();
      return iterator.return();
    }
  }, { highWaterMark: 0 }), { headers: { 'Content-Type': 'application/zip' } });
}
