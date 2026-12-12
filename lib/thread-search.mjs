import { existsSync, openSync, readSync, closeSync, statSync } from 'node:fs';

function readTextSample(filePath, maxBytes = 1024 * 1024) {
  if (!filePath || !existsSync(filePath)) return '';
  let fd;
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size === 0) return '';
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const buf = Buffer.allocUnsafe(len);
    fd = openSync(filePath, 'r');
    const bytesRead = readSync(fd, buf, 0, len, start);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function extractReadableTextFromJsonl(raw, needleLower) {
  const lines = raw.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || !line.toLowerCase().includes(needleLower)) continue;
    try {
      const obj = JSON.parse(line);
      const candidates = [];
      const visit = node => {
        if (!node) return;
        if (typeof node === 'string') {
          if (node.length > 0 && node.length < 20_000) candidates.push(node);
          return;
        }
        if (Array.isArray(node)) {
          for (const item of node) visit(item);
          return;
        }
        if (typeof node === 'object') {
          for (const key of ['text', 'content', 'input', 'message', 'summary', 'title', 'output', 'event', 'part', 'payload', 'args']) {
            if (key in node) visit(node[key]);
          }
        }
      };
      visit(obj);
      for (const text of candidates) {
        const idx = text.toLowerCase().indexOf(needleLower);
        if (idx >= 0) {
          const clean = text.replace(/\s+/g, ' ').trim();
          const cIdx = clean.toLowerCase().indexOf(needleLower);
          const pos = cIdx >= 0 ? cIdx : 0;
          const from = Math.max(0, pos - 42);
          const to = Math.min(clean.length, pos + needleLower.length + 78);
          const value = obj.timestamp ?? obj.time ?? obj.ts ?? obj.created_at;
          const time = typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : Date.parse(value);
          return {
            snippet: (from > 0 ? '…' : '') + clean.slice(from, to) + (to < clean.length ? '…' : ''),
            matchText: needleLower,
            matchTime: Number.isFinite(time) && time > 0 ? time : undefined
          };
        }
      }
    } catch {
      const clean = line.replace(/\s+/g, ' ').trim();
      const pos = clean.toLowerCase().indexOf(needleLower);
      if (pos >= 0) {
        const from = Math.max(0, pos - 40);
        const to = Math.min(clean.length, pos + needleLower.length + 70);
        return { snippet: (from > 0 ? '…' : '') + clean.slice(from, to) + (to < clean.length ? '…' : ''), matchText: needleLower };
      }
    }
  }
}

export function searchThreadTranscripts(threads, {
  query,
  extraQueries = [],
  lookupTranslation = null,
  getFilePath,
  maxThreads = 80,
  maxResults = 25
} = {}) {
  const needle = String(query || '').trim();
  if (!needle || needle.length < 1) return [];
  const lower = needle.toLowerCase();
  const seenNeedles = new Set([lower]);
  const altNeedles = [];
  for (const raw of (Array.isArray(extraQueries) ? extraQueries : [])) {
    const cleaned = String(raw || '').trim().toLowerCase();
    if (cleaned.length >= 2 && !seenNeedles.has(cleaned)) {
      seenNeedles.add(cleaned);
      altNeedles.push(cleaned);
    }
  }
  const readTr = (text, kind) => {
    if (!text || typeof lookupTranslation !== 'function') return '';
    try {
      const val = lookupTranslation(text, kind);
      return typeof val === 'string' && val && val !== text ? val : '';
    } catch {
      return '';
    }
  };
  const matches = [];

  for (const thread of (threads || []).slice(0, maxThreads)) {
    if (matches.length >= maxResults) break;
    let snippet = '';
    let matchedIn = '';
    let matchedByTranslation = false;
    let contentMatch;

    const titleText = String(thread.title || '');
    const previewText = String(thread.preview || '');
    const workspaceText = String(thread.workspace || '');
    const titleTr = readTr(titleText, 'title');
    const previewTr = readTr(previewText, 'title');
    const workspaceTr = readTr(workspaceText, 'workspace');

    const titleLower = titleText.toLowerCase();
    const previewLower = previewText.toLowerCase();
    const workspaceLower = workspaceText.toLowerCase();
    const titleTrLower = titleTr.toLowerCase();
    const previewTrLower = previewTr.toLowerCase();
    const workspaceTrLower = workspaceTr.toLowerCase();

    if (titleLower.includes(lower)) {
      snippet = titleText;
      matchedIn = 'title';
    } else if (titleTrLower && titleTrLower.includes(lower)) {
      snippet = titleTr;
      matchedIn = 'title';
      matchedByTranslation = true;
    } else if (previewLower.includes(lower)) {
      snippet = previewText.slice(0, 140);
      matchedIn = 'preview';
    } else if (previewTrLower && previewTrLower.includes(lower)) {
      snippet = previewTr.slice(0, 140);
      matchedIn = 'preview';
      matchedByTranslation = true;
    } else if (workspaceTrLower && workspaceTrLower.includes(lower) && !workspaceLower.includes(lower)) {
      snippet = `${workspaceTr} · ${titleTr || titleText}`;
      matchedIn = 'workspace';
      matchedByTranslation = true;
    } else {
      // Check translated alternative queries against title/preview first
      for (const alt of altNeedles) {
        if (titleLower.includes(alt)) {
          snippet = titleText;
          matchedIn = 'title';
          matchedByTranslation = true;
          break;
        }
        if (titleTrLower && titleTrLower.includes(alt)) {
          snippet = titleTr;
          matchedIn = 'title';
          matchedByTranslation = true;
          break;
        }
        if (previewLower.includes(alt)) {
          snippet = previewText.slice(0, 140);
          matchedIn = 'preview';
          matchedByTranslation = true;
          break;
        }
        if (previewTrLower && previewTrLower.includes(alt)) {
          snippet = previewTr.slice(0, 140);
          matchedIn = 'preview';
          matchedByTranslation = true;
          break;
        }
      }
    }

    const raw = typeof getFilePath === 'function' ? readTextSample(getFilePath(thread)) : '';
    if (raw) {
      const rawLower = raw.toLowerCase();
      for (const word of [lower, ...altNeedles]) {
        if (!rawLower.includes(word)) continue;
        contentMatch = extractReadableTextFromJsonl(raw, word);
        if (contentMatch) break;
      }
    }
    if (!snippet && contentMatch) {
      snippet = contentMatch.snippet;
      matchedIn = 'content';
      matchedByTranslation = contentMatch.matchText !== lower;
    }

    if (snippet) {
      matches.push({
        id: thread.id,
        title: thread.title || '未命名会话',
        workspace: thread.workspace || '',
        updatedAt: thread.updatedAt || 0,
        matchedIn,
        matchedByTranslation,
        snippet,
        ...(matchedIn === 'content' ? contentMatch : contentMatch && { contentMatch })
      });
    }
  }
  return matches;
}
