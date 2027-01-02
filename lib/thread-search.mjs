import { openSync, readSync, closeSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { parsePromptEnvelopes } from './prompt-envelope.mjs';
import { parseKimiWire } from './providers/kimi/transcript-store.mjs';
import { parseAntigravityTranscript } from './providers/antigravity/transcript-store.mjs';
import { searchTypes, searchKind, searchMessage, itemSearchText } from '../public/search-model.js';

function* records(path) {
  const fd = openSync(path, 'r');
  const buffer = Buffer.allocUnsafe(256 * 1024);
  const decoder = new StringDecoder('utf8');
  let rest = '';
  try {
    for (;;) {
      const size = readSync(fd, buffer);
      const lines = (rest + (size ? decoder.write(buffer.subarray(0, size)) : decoder.end())).split('\n');
      rest = size ? lines.pop() : '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try { yield JSON.parse(line); } catch { /* A live writer can leave an incomplete final line. */ }
      }
      if (!size) break;
    }
  } finally { closeSync(fd); }
}

function codexMessages(rows) {
  const items = [];
  // Rollouts can contain both an event_msg and a response_item for one
  // visible message. Ignore system/developer input, payloads and tool results.
  let previous, turnId;
  for (const row of rows) {
    if (!row) continue;
    const data = row.payload ?? row;
    const type = data.type;
    if (type === 'item_completed' && data.item?.type === 'UserMessage' && items.at(-1)?.kind === 'userMessage') {
      // Codex assigns a separate response-item ID. The phone uses the
      // submitted client ID, falling back to the completed history item.
      const user = items.at(-1);
      user.id = data.item.client_id || data.item.id || user.id;
      user.turnId = data.turn_id || user.turnId;
      user.timestamp = Date.parse(row.timestamp) || user.timestamp;
      continue;
    }
    if (type === 'turn_context' || type === 'task_started') {
      turnId = data.turn_id;
      previous = null;
      continue;
    }
    const rawTime = row.timestamp ?? row.time ?? row.ts ?? row.created_at;
    const timestamp = typeof rawTime === 'number' ? (rawTime < 1e12 ? rawTime * 1000 : rawTime) : Date.parse(rawTime);
    const item = { timestamp: Number.isFinite(timestamp) ? timestamp : undefined,
      id: data.id || data.call_id, turnId: data.turn_id || turnId };
    if (type === 'user_message' || type === 'agent_message' || type === 'message') {
      const user = type === 'user_message' || data.role === 'user';
      if (type === 'message' && data.role && !user && data.role !== 'assistant') continue;
      item.kind = user ? 'userMessage' : 'agentMessage';
      item.phase = data.phase;
      const raw = data.message ?? data.text ?? data.content;
      item.text = Array.isArray(raw) ? raw.map(p => p?.text).filter(Boolean).join('\n') : raw;
      if (typeof item.text !== 'string') continue;
      if (user) {
        if (item.text.trimStart().startsWith('<environment_context>') || item.text.startsWith('# AGENTS.md instructions for ')) continue;
        const visible = parsePromptEnvelopes(item.text);
        item.text = visible.text.slice(0, 32000);
        item.questionReplies = visible.questionReplies;
      }
      if (previous && previous.format !== row.type && previous.kind === item.kind &&
          previous.text === item.text && previous.turnId === item.turnId) {
        previous.phase ??= item.phase;
        previous.id ??= item.id;
        previous = null;
        continue;
      }
      item.format = row.type;
      previous = item;
    } else if (type === 'reasoning') {
      item.kind = 'reasoning';
      item.text = (Array.isArray(data.summary) ? data.summary.map(s => s.text).join('\n') : String(data.summary || '')).slice(0, 12000);
    } else if (type === 'function_call' || type === 'custom_tool_call') {
      item.kind = 'tool';
      item.label = data.name;
      try {
        const args = typeof data.arguments === 'string' ? JSON.parse(data.arguments) : data.arguments;
        item.text = (args?.cmd || args?.command || '').slice(0, 4000);
      } catch { /* Only the tool name is available. */ }
    } else continue;
    items.push(item);
  }
  return items;
}

function readMessages(path, format) {
  const stream = records(path);
  const first = stream.next().value;
  if (!first) return [];
  function* all() { yield first; yield* stream; }
  let parsed;
  if (format === 'kimi' || first.type === 'turn.prompt') parsed = parseKimiWire([...all()]);
  else if (format === 'antigravity' || first.type === 'USER_INPUT') parsed = parseAntigravityTranscript([...all()]);
  else return codexMessages(all());
  return parsed.turns.flatMap(turn => turn.items.map(item => item.textLength > item.text?.length
    ? { ...item, text: parsed.details.get(item.id)?.text || item.text } : item));
}

// Cache only searchable fields in the worker. The file revision invalidates
// a changed conversation without rereading all other chats on every keystroke.
const cache = new Map();
let cacheSize = 0;
function messagesFor(path, format) {
  if (!path) return [];
  const stat = statSync(path);
  if (!stat.isFile() || !stat.size) return [];
  const revision = [format, stat.ino, stat.size, stat.mtimeMs].join(':');
  const old = cache.get(path);
  if (old?.revision === revision) return old.items;
  if (old) { cacheSize -= old.size; cache.delete(path); }
  const items = readMessages(path, format).map(item => ({
    id: item.id, turnId: item.turnId, timestamp: item.timestamp, kind: item.kind, phase: item.phase, text: itemSearchText(item)
  })).filter(item => item.text);
  const size = items.reduce((sum, item) => sum + item.text.length * 2 + 320, 0);
  if (size && size <= 16 * 1024 * 1024) {
    while (cacheSize + size > 64 * 1024 * 1024) {
      const key = cache.keys().next().value;
      cacheSize -= cache.get(key).size;
      cache.delete(key);
    }
    cacheSize += size;
    cache.set(path, { size, revision, items });
  }
  return items;
}

function searchFile(path, format, words, types) {
  let count = 0;
  const hits = [];
  for (const item of messagesFor(path, format).slice().reverse()) {
    if (!types.includes(searchKind(item))) continue;
    const found = searchMessage(item, item.text, words, 3 - hits.length);
    if (found) {
      count += found.count;
      hits.push(...found.hits);
    }
  }
  return { count, hits };
}

export function searchThreadTranscripts(threads, {
  query,
  extraQueries = [],
  lookupTranslation = null,
  getFilePath,
  types = Object.keys(searchTypes),
  format = 'codex',
  includeMetadata = true,
  maxThreads = Infinity,
  maxResults = Infinity,
  cancelled,
  onUnreadable
} = {}) {
  const needle = String(query || '').trim();
  if (!needle || needle.length < 1) return [];
  const lower = needle.replace(/\s+/g, ' ').toLowerCase();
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
    if (matches.length >= maxResults || cancelled?.()) break;
    let snippet = '';
    let matchedIn = '';
    let matchedByTranslation = false;
    let contentMatch;

    const titleText = String(thread.title || '');
    const previewText = String(thread.preview || '');
    const workspaceText = String(thread.workspace || '');
    const titleTr = thread.titleTr || readTr(titleText, 'title');
    const previewTr = thread.previewTr || readTr(previewText, 'title');
    const workspaceTr = thread.workspaceTr || readTr(workspaceText, 'workspace');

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

    if (!includeMetadata) snippet = '';
    let result;
    if (typeof getFilePath === 'function') {
      try {
        result = searchFile(getFilePath(thread), format, [lower, ...altNeedles], types);
        contentMatch = result.hits[0];
      } catch { onUnreadable?.(thread.id); }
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
        count: result?.count || 0,
        hits: result?.hits || [],
        ...(matchedIn === 'content' ? contentMatch : contentMatch && { contentMatch })
      });
    }
  }
  return matches;
}

const role = 'morai-transcript-search';
if (parentPort && workerData === role) {
  parentPort.on('message', ({ id, threads, options, cancel }) => {
    try {
      let unreadable = 0;
      const matches = searchThreadTranscripts(threads, {
        ...options, getFilePath: row => row.file, cancelled: () => Atomics.load(cancel, 0),
        onUnreadable: () => unreadable++
      });
      parentPort.postMessage({ id, matches, unreadable });
    } catch { parentPort.postMessage({ id, error: true }); }
  });
}

let worker, serial = 0, idleTimer;
const pending = new Map();
function searchWorker() {
  clearTimeout(idleTimer);
  if (worker) return worker;
  const instance = worker = new Worker(new URL(import.meta.url), { workerData: role, execArgv: [] });
  function stop() {
    if (worker !== instance) return;
    worker = undefined;
    for (const job of pending.values()) job.reject(new Error('搜索进程已退出，请重试。'));
    pending.clear();
    void instance.terminate();
  }
  instance.once('error', stop);
  instance.once('exit', stop);
  instance.on('message', ({ id, error, matches, unreadable }) => {
    const job = pending.get(id);
    if (!job || instance !== worker) return;
    pending.delete(id);
    if (error) job.reject(new Error('搜索会话失败，请重试。'));
    else job.resolve({ matches, unreadable });
    if (!pending.size) {
      instance.unref();
      idleTimer = setTimeout(stop, 120000).unref();
    }
  });
  return instance;
}

export async function searchTranscriptFiles(threads, { getFilePath, signal, lookupTranslation, ...options }) {
  if (!options.query.trim() || signal?.aborted) return { matches: [], unreadable: 0 };
  const translated = (text, kind) => text && options.includeMetadata !== false && lookupTranslation?.(text, kind) || '';
  const entries = threads.map(row => ({
    id: row.id, title: row.title, workspace: row.workspace, updatedAt: row.updatedAt, file: getFilePath(row),
    preview: row.preview, titleTr: translated(row.title, 'title'), previewTr: translated(row.preview, 'title'),
    workspaceTr: translated(row.workspace, 'workspace')
  }));
  const cancel = new Int32Array(new SharedArrayBuffer(4));
  const abort = () => Atomics.store(cancel, 0, 1);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const instance = searchWorker();
    const id = ++serial;
    instance.ref();
    return await new Promise((resolve, reject) => {
      instance.postMessage({ id, threads: entries, options, cancel });
      pending.set(id, { resolve, reject });
    });
  } finally { signal?.removeEventListener('abort', abort); }
}

export function searchOptions(params, response) {
  const controller = new AbortController();
  response.once('close', () => { if (!response.writableEnded) controller.abort(); });
  const types = params.has('types') ? params.get('types').split(',').filter(k => Object.hasOwn(searchTypes, k)) : undefined;
  return { types, includeMetadata: !types, signal: controller.signal };
}
