import { createHash } from 'node:crypto';

const MAX_RECORDS = 1200;
const MAX_CACHE_BYTES = 80 * 1024 * 1024; // 80 MB LRU binary cache
const MAX_SINGLE_ASSET_BYTES = 20 * 1024 * 1024; // 20 MB per image/file

const MIME_TO_EXT = Object.freeze({
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'image/avif': '.avif',
  'application/pdf': '.pdf',
  'text/csv': '.csv',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'application/zip': '.zip'
});

const EXT_TO_MIME = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.zip': 'application/zip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
});

export const chatgptAssetIdPattern = /^[a-f0-9]{20}$/i;

export function guessMimeFromName(name = '', kind = 'file') {
  const lower = String(name || '').toLowerCase();
  for (const [ext, mime] of Object.entries(EXT_TO_MIME)) {
    if (lower.endsWith(ext)) return mime;
  }
  return kind === 'image' ? 'image/png' : 'application/octet-stream';
}

export function sanitizeAssetFilename(name = '', contentType = '', kind = 'file') {
  const clean = String(name || '')
    .replace(/[\r\n\t\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  const baseMime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const ext = MIME_TO_EXT[baseMime] || '';
  if (clean) {
    if (!/\.[a-z0-9]{1,8}$/i.test(clean) && ext) return clean + ext;
    return clean;
  }
  return (kind === 'image' ? 'chatgpt-image' : 'chatgpt-file') + (ext || (kind === 'image' ? '.png' : '.bin'));
}

export function decodeDataUri(dataUri) {
  const match = /^data:([^;,]+)?(?:;charset=[^;,]+)?(;base64)?,([\s\S]*)$/i.exec(String(dataUri || ''));
  if (!match) return null;
  const contentType = (match[1] || 'application/octet-stream').trim().toLowerCase();
  const isBase64 = Boolean(match[2]);
  const payload = match[3] || '';
  const buffer = isBase64
    ? Buffer.from(payload, 'base64')
    : Buffer.from(decodeURIComponent(payload), 'utf8');
  if (buffer.length > MAX_SINGLE_ASSET_BYTES) {
    throw Object.assign(new Error('附件体积超过 20MB 限制。'), { status: 413 });
  }
  return { buffer, contentType };
}

export function createChatgptAssetStore() {
  const records = new Map(); // assetId -> { id, chatId, src, kind, name }
  const cache = new Map();   // assetId -> { buffer, contentType, name }
  let cacheBytes = 0;

  function touchRecord(id, entry) {
    if (records.has(id)) records.delete(id);
    records.set(id, entry);
    while (records.size > MAX_RECORDS) {
      const oldest = records.keys().next().value;
      records.delete(oldest);
      const cached = cache.get(oldest);
      if (cached) {
        cacheBytes = Math.max(0, cacheBytes - cached.buffer.length);
        cache.delete(oldest);
      }
    }
  }

  function register({ chatId = '', src = '', kind = 'image', name = '' }) {
    const cleanSrc = String(src || '').trim();
    if (!cleanSrc) return '';
    const keyInput = `${chatId}|${kind}|${cleanSrc}`;
    const id = createHash('sha256').update(keyInput).digest('hex').slice(0, 20);
    const existing = records.get(id);
    const entry = {
      id,
      chatId: chatId || existing?.chatId || '',
      src: cleanSrc,
      kind: kind === 'image' ? 'image' : 'file',
      name: name || existing?.name || ''
    };
    touchRecord(id, entry);
    return id;
  }

  function getRecord(id) {
    const key = String(id || '').toLowerCase();
    return records.get(key) || null;
  }

  function getCached(id) {
    const key = String(id || '').toLowerCase();
    const hit = cache.get(key);
    if (!hit) return null;
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  function setCached(id, { buffer, contentType, name }) {
    if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_SINGLE_ASSET_BYTES) return;
    const key = String(id || '').toLowerCase();
    const prev = cache.get(key);
    if (prev) {
      cacheBytes = Math.max(0, cacheBytes - prev.buffer.length);
      cache.delete(key);
    }
    cache.set(key, { buffer, contentType, name });
    cacheBytes += buffer.length;
    while (cacheBytes > MAX_CACHE_BYTES && cache.size > 1) {
      const oldest = cache.keys().next().value;
      const evicted = cache.get(oldest);
      if (evicted) cacheBytes = Math.max(0, cacheBytes - evicted.buffer.length);
      cache.delete(oldest);
    }
  }

  /**
   * Rewrite raw extracted ChatGPT message image/file URLs into proxied `/api/chatgpt/assets/:id` URLs.
   */
  function rewriteMessages(chatId, messages = []) {
    return (Array.isArray(messages) ? messages : []).map(msg => {
      if (!msg || typeof msg !== 'object') return msg;
      let text = typeof msg.text === 'string' ? msg.text : '';
      const inlineAssets = Array.isArray(msg.inlineAssets) ? msg.inlineAssets : [];
      for (const item of inlineAssets) {
        if (!item?.placeholder || !item?.src) continue;
        const assetId = register({ chatId, src: item.src, kind: item.kind || 'image', name: item.name || '' });
        if (!assetId) continue;
        const proxyUrl = `/api/chatgpt/assets/${assetId}`;
        text = text.split(item.placeholder).join(proxyUrl);
      }
      const attachments = Array.isArray(msg.attachments)
        ? msg.attachments.map(att => {
            if (!att || typeof att !== 'object') return null;
            const kind = att.kind === 'image' ? 'image' : 'file';
            const name = String(att.name || (kind === 'image' ? '图片' : '文件')).slice(0, 180);
            let url = '';
            if (att.src) {
              const assetId = register({ chatId, src: att.src, kind, name });
              if (assetId) url = `/api/chatgpt/assets/${assetId}`;
            } else if (att.href && /^https?:\/\//i.test(att.href)) {
              const assetId = register({ chatId, src: att.href, kind, name });
              if (assetId) url = `/api/chatgpt/assets/${assetId}`;
            }
            return {
              kind,
              name,
              ...(url ? { url } : {}),
              ...(att.meta ? { meta: String(att.meta).slice(0, 80) } : {}),
              ...(Number.isFinite(att.width) && att.width > 0 ? { width: att.width } : {}),
              ...(Number.isFinite(att.height) && att.height > 0 ? { height: att.height } : {})
            };
          }).filter(Boolean)
        : [];
      const out = { id: msg.id, role: msg.role, text };
      if (attachments.length) out.attachments = attachments;
      return out;
    });
  }

  return {
    register,
    getRecord,
    getCached,
    setCached,
    rewriteMessages,
    maxSingleBytes: MAX_SINGLE_ASSET_BYTES
  };
}

/**
 * Fetch an asset binary using a Playwright Page (in-page fetch for blob:/app:/same-origin,
 * falling back to page.context().request.get for cross-origin authenticated URLs).
 */
export async function fetchAssetFromPage(page, record, { maxBytes = MAX_SINGLE_ASSET_BYTES } = {}) {
  if (!record?.src) throw Object.assign(new Error('找不到该 ChatGPT 附件地址。'), { status: 404 });
  if (record.src.startsWith('data:')) {
    const decoded = decodeDataUri(record.src);
    if (!decoded) throw Object.assign(new Error('附件数据格式无效。'), { status: 400 });
    return {
      buffer: decoded.buffer,
      contentType: decoded.contentType || guessMimeFromName(record.name, record.kind),
      name: sanitizeAssetFilename(record.name, decoded.contentType, record.kind)
    };
  }

  // 1. Try Playwright context APIRequestContext for http(s) URLs first (shares cookies, bypasses CORS cleanly)
  if (/^https?:\/\//i.test(record.src) && typeof page?.context === 'function') {
    try {
      const ctx = page.context();
      if (ctx?.request && typeof ctx.request.get === 'function') {
        const resp = await ctx.request.get(record.src, { timeout: 15_000 });
        if (resp.ok()) {
          const buffer = await resp.body();
          if (buffer.length > maxBytes) {
            throw Object.assign(new Error('附件体积超过 20MB 限制。'), { status: 413 });
          }
          const headers = resp.headers();
          const contentType = headers['content-type'] || guessMimeFromName(record.name, record.kind);
          return {
            buffer,
            contentType,
            name: sanitizeAssetFilename(record.name, contentType, record.kind)
          };
        }
      }
    } catch (error) {
      if (error?.status === 413) throw error;
      // Fall through to in-page fetch (covers blob:/app:/custom protocols)
    }
  }

  // 2. In-page fetch (supports blob:, app:, same-origin cookies) or canvas snapshot for already-rendered <img>
  if (page && typeof page.evaluate === 'function') {
    const result = await page.evaluate(async ({ src, maxBytes: limit }) => {
      function bufferToBase64(arrayBuffer) {
        const bytes = new Uint8Array(arrayBuffer);
        const chunks = [];
        for (let i = 0; i < bytes.length; i += 0x8000) {
          chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
        }
        return btoa(chunks.join(''));
      }
      try {
        const resp = await fetch(src, { credentials: 'include' });
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          if (buf.byteLength > limit) return { error: 'TOO_LARGE' };
          return {
            base64: bufferToBase64(buf),
            contentType: resp.headers.get('content-type') || ''
          };
        }
      } catch { /* fallback to rendered img canvas below */ }

      // Fallback: if this is an already-rendered <img> in the page, draw it onto canvas
      try {
        const img = [...document.querySelectorAll('img')].find(el =>
          (el.currentSrc === src || el.src === src) && el.complete && el.naturalWidth > 0
        );
        if (img) {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx2d = canvas.getContext('2d');
          ctx2d.drawImage(img, 0, 0);
          const dataUrl = canvas.toDataURL('image/png');
          const comma = dataUrl.indexOf(',');
          if (comma > 0) {
            return { base64: dataUrl.slice(comma + 1), contentType: 'image/png' };
          }
        }
      } catch { /* tainted canvas or non-image */ }
      return { error: 'FETCH_FAILED' };
    }, { src: record.src, maxBytes }).catch(() => ({ error: 'EVAL_FAILED' }));

    if (result?.error === 'TOO_LARGE') {
      throw Object.assign(new Error('附件体积超过 20MB 限制。'), { status: 413 });
    }
    if (result?.base64) {
      const buffer = Buffer.from(result.base64, 'base64');
      const contentType = result.contentType || guessMimeFromName(record.name, record.kind);
      return {
        buffer,
        contentType,
        name: sanitizeAssetFilename(record.name, contentType, record.kind)
      };
    }
  }

  // 3. Final fallback for public unauthenticated https URLs (e.g., public images)
  if (/^https?:\/\//i.test(record.src)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const resp = await fetch(record.src, { signal: controller.signal });
      if (resp.ok) {
        const arr = await resp.arrayBuffer();
        if (arr.byteLength > maxBytes) {
          throw Object.assign(new Error('附件体积超过 20MB 限制。'), { status: 413 });
        }
        const buffer = Buffer.from(arr);
        const contentType = resp.headers.get('content-type') || guessMimeFromName(record.name, record.kind);
        return {
          buffer,
          contentType,
          name: sanitizeAssetFilename(record.name, contentType, record.kind)
        };
      }
    } catch (error) {
      if (error?.status === 413) throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  throw Object.assign(new Error('暂时无法加载该 ChatGPT 图片或文件，请刷新对话后重试。'), { status: 502 });
}
