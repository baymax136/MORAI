import { localizeError, localizeErrorMessage } from './error-text.js';

const waiting = new Set(['queued', 'sending']);
const receipts = new Set(['sending', 'confirmed', 'failed', 'uncertain']);
const canCancelLocal = row => row.status === 'failed' ? Boolean(row.repairWindow) :
  (row.status === 'queued' || row.status === 'timedOut') && !row.attempted;
const canDismissLocal = row => row.status === 'uncertain' || (row.status === 'timedOut' && Boolean(row.attempted));
const sendTimeout = 60_000;
const unconfirmedLifetime = 15 * 60_000;

export const comparablePrompt = text => String(text ?? '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  .replace(/\\(?=<\/?\w)|&#x20;|[\s*_~`#>]/g, '');

// Use only for a desktop echo and its saved counterpart, never as an ID
// for a message. Two intentional sends can have exactly the same text.
export function matchesDesktopPrompt(saved, echo) {
  if (saved.requestId && echo.requestId && saved.requestId !== echo.requestId) return false;
  const a = comparablePrompt(saved.text), b = comparablePrompt(echo.text);
  if (!a || !b) return false;
  if (a === b) return true;
  // Codex renders the questions and answers in separate paragraphs. The
  // history projection inserts a colon between each question and answer.
  if (saved.questionReplies?.length) {
    const parts = saved.questionReplies.flatMap(reply => [reply.question, reply.answer]);
    if (comparablePrompt(parts.join('\n')) === b) return true;
  }
  if (Math.min(a.length, b.length) < 128) return false;
  // Lists and fenced code lose their markers in the rendered bubble.
  // Match the entire message, including the contents of every code block.
  const rendered = comparablePrompt(saved.text
    .replace(/^[ \t]*(?:`{3,}|~{3,})[ \t]*[\w.+-]*[ \t]*$/gm, '')
    .replace(/^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+/gm, ''));
  if (rendered === b) return true;
  // Both views cap raw text at 32k, before paragraph spacing is normalized.
  return [a, rendered].some(text => Math.min(text.length, b.length) >= 128 &&
    (saved.text.length === 32_000 && b.startsWith(text) || echo.text.length === 32_000 && text.startsWith(b)));
}

function expiresAt(row) {
  // A settled placeholder is only useful while waiting for the matching history.
  if (row.status === 'confirmed' && Number.isFinite(row.confirmedAt)) return row.confirmedAt + unconfirmedLifetime;
  // Older clients stopped polling uncertain receipts without changing their
  // status. Never age out offline drafts, uploads or unsubmitted handoffs.
  if (!canDismissLocal(row) && row.status !== 'sending' && !(row.status === 'queued' && row.attempted)) return Infinity;
  const start = row.sendStartedAt ?? row.createdAt;
  return Number.isFinite(start) ? start + unconfirmedLifetime : Infinity;
}

// A relay can still be connecting when the fetch signal fires. Bound the
// wait as well as aborting the transport so one request can't stall the queue.
async function withTimeout(ms, request) {
  if (ms <= 0) throw new Error('请求超时，请稍后重试。');
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([request(controller.signal), new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('请求超时，请稍后重试。'));
      }, ms);
    })]);
  } finally { clearTimeout(timer); }
}

function openQueue() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('morai-send-queue', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('messages', { keyPath: 'id' }).createIndex('machine', 'machineId');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function requestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

// A queued echo, the live turn and its saved replacement can overlap. Prefer
// the actual prompt over a queue card, even when the server rewrites its text.
export function resolveSentPrompts(rows, local = [], now = Date.now(), trace) {
  const pending = new Map(local.map(row => [row.id, row]));
  const known = new Set(pending.keys());
  const saved = new Map();
  const savedPromptsByTurn = new Map();
  const owners = new Map();
  for (const row of rows) {
    for (const item of row.items) {
      if (item.kind !== 'userMessage') continue;
      if (item.requestId) known.add(item.requestId);
      if (!row.turn.saved || !item.id) continue;
      owners.set(item, row);
      saved.set(item.id, item);
      if (item.historyId) saved.set(item.historyId, item);
      if (item.nativeHistoryId) saved.set(item.nativeHistoryId, item);
      // A turn can contain several follow-ups, each with a temporary echo.
      if (!savedPromptsByTurn.has(row.turn.id)) savedPromptsByTurn.set(row.turn.id, []);
      savedPromptsByTurn.get(row.turn.id).push(item);
    }
  }
  const after = new Map();
  for (const input of local) {
    // Only an idle, confirmed submission may claim the next reply when
    // an older agent omits request IDs. Never move a real queued follow-up.
    if (input.status === 'confirmed' && input.afterTurn !== undefined && !after.has(input.afterTurn) &&
        now - (input.confirmedAt ?? input.createdAt) <= 15 * 60_000) {
      after.set(input.afterTurn, input);
    }
  }
  const chosen = new Map();
  const hidden = new Set();
  const replaced = new Map();
  const prefixed = new Map();
  const desktopCopies = new Map();
  let reorder = false;
  for (const row of rows) {
    let first = true;
    const prompt = row.turn.promptId || row.turn.id;
    for (const item of row.items) {
      if (item.kind !== 'userMessage') continue;
      // The desktop DOM may still contain the history ID after Codex has
      // saved the client ID. A temporary bubble has no stable ID yet.
      if (!row.turn.queued && !row.turn.saved && !item.queueState) {
        const actual = saved.get(item.id);
        const text = item.provisional && !item.requestId && item.text?.trim();
        const prompts = text && savedPromptsByTurn.get(item.desktopTurnId || row.turn.desktopTurnId);
        const match = actual && (!item.requestId || [actual.id, actual.requestId].includes(item.requestId))
          ? actual : prompts?.find?.(prompt => matchesDesktopPrompt(prompt, item));
        if (match) {
          desktopCopies.set(row, owners.get(match));
          trace?.(item.requestId || item.id, actual ? 'history' : 'desktop');
          hidden.add(item);
          continue;
        }
      }
      const id = item.requestId || (known.has(item.id) ? item.id :
        first && known.has(prompt) ? prompt : undefined);
      first = false;
      if (!id) continue;
      if (id === prompt && item !== row.items[0]) reorder = true;
      if (!item.requestId) replaced.set(item, { ...item, requestId: id });
      const priority = item.queueState || row.turn.queued ? 0 : row.turn.saved ? 2 : 1;
      if (pending.has(id)) trace?.(id, priority === 2 ? 'saved' : priority === 1 ? 'live' : 'deferred');
      const prior = chosen.get(id);
      if (prior && prior.priority > priority) {
        hidden.add(item);
        continue;
      }
      if (prior) { trace?.(id, 'duplicate'); hidden.add(prior.item); }
      chosen.set(id, { item, priority });
    }
  }
  // The desktop can emit the prompt AND its answer again at the bottom.
  // Drop a matching reply only inside the matched prompt's own turn.
  for (const [copy, owner] of desktopCopies) {
    if (copy.items.some(item => item.kind === 'userMessage' && !hidden.has(item))) continue;
    for (const item of copy.items) {
      if (item.kind !== 'agentMessage' || !item.text || item.generatedImage) continue;
      const text = comparablePrompt(item.text);
      if (!text) continue;
      const match = owner.items.some(saved => {
        if (saved.kind !== 'agentMessage' || !saved.text || item.requestId && saved.requestId && item.requestId !== saved.requestId) return false;
        const full = comparablePrompt(saved.text);
        return full === text || (text.length >= 32 && full.startsWith(text));
      });
      if (match) { hidden.add(item); trace?.(item.id, 'duplicate'); }
    }
  }
  // A reply can arrive one snapshot before its user item. Anchor the local
  // text to that turn instead of rendering a second, pending turn at the end.
  let previous = null;
  for (const row of rows) {
    if (row.turn.queued) continue;
    const prompt = row.turn.promptId || row.turn.id;
    const input = pending.get(prompt) ?? chosen.get(prompt)?.item ?? (!row.turn.promptId && after.get(previous));
    previous = row.turn.id;
    if (!input || !row.items.some(item => item.kind === 'agentMessage') ||
        row.items.some(item => item.kind === 'userMessage')) continue;
    const id = input.requestId || input.id;
    if (chosen.get(id)?.priority || (id !== prompt && chosen.has(id))) continue;
    if (chosen.has(id)) hidden.add(chosen.get(id).item);
    trace?.(id, 'anchored');
    prefixed.set(row, {
      kind: 'userMessage', id: 'sent:' + id, turnId: row.turn.id, requestId: id, timestamp: input.createdAt ?? input.timestamp,
      text: input.text || input.files?.map(file => file.name).join('、') || ''
    });
  }
  if (!hidden.size && !replaced.size && !prefixed.size && !reorder) return rows;
  return rows.flatMap(row => {
    const items = row.items.filter(item => !hidden.has(item)).map(item => replaced.get(item) ?? item);
    if (prefixed.has(row)) items.unshift(prefixed.get(row));
    // A turn's initial user item may arrive late. In-turn steering messages
    // belong at their original positions, after the progress they responded to.
    const initial = items.findIndex(item => item.kind === 'userMessage' && item.requestId &&
      item.requestId === (row.turn.promptId || row.turn.id));
    if (initial > 0) items.unshift(...items.splice(initial, 1));
    return !items.length && row.items.length && !row.turn.error ? [] : [{ ...row, items }];
  });
}

export function reconcileOptimisticRows({
  queuedSendRows = [],
  serverUsers = [],
  activeAgent = 'codex',
  threadId = '',
  active = false,
  queueAction,
  now = Date.now(),
  comparablePrompt: compare = comparablePrompt
} = {}) {
  const matchedServerUsers = new Set();
  const ids = new Set(serverUsers.flatMap(item => [item.requestId, item.id, item.historyId, item.nativeHistoryId]).filter(Boolean));
  const optimisticRows = [];
  // Reserve every identified echo before matching anonymous desktop bubbles.
  // An earlier identical phone message cannot claim a later send's receipt.
  const submitted = new Set(queuedSendRows.filter(row => row.threadId === threadId &&
    (row.agent || 'codex') === activeAgent).map(row => row.id));
  for (const [i, item] of serverUsers.entries()) {
    if ([item.requestId, item.id, item.historyId, item.nativeHistoryId].some(id => submitted.has(id))) matchedServerUsers.add(i);
  }
  for (const queued of queuedSendRows) {
    if ((queued.agent || 'codex') !== activeAgent || queued.threadId !== threadId) continue;
    if (ids.has(queued.id) || expiresAt(queued) <= now) continue;
    const age = now - (queued.failedAt ?? queued.confirmedAt ?? queued.createdAt ?? now);
    if (queued.status === 'failed' && !queued.repairWindow && age > 60_000) continue;
    if (queued.status === 'confirmed') {
      if (age > 15 * 60_000) continue;
      if (!active && age > 15_000) continue;
    }
    const targetComparable = compare(queued.text);
    const hasBaseIds = Array.isArray(queued.baseUserIds);
    const baseUserIdSet = hasBaseIds ? new Set(queued.baseUserIds) : null;
    const startIdx = hasBaseIds ? 0 : Math.max(0, Math.min(queued.baseUserCount ?? 0, serverUsers.length));
    // Old queues had only a count. An eight-turn window can slide without
    // growing, but an undated older bubble is not evidence for a new send.
    const fallbackStart = !hasBaseIds && startIdx === serverUsers.length && queued.status === 'confirmed'
      ? Math.max(0, startIdx - 2) : startIdx;
    let matched = false;
    for (let i = fallbackStart; queued.status !== 'held' && i < serverUsers.length; i++) {
      if (matchedServerUsers.has(i)) continue;
      const candidate = serverUsers[i];
      if ([candidate.id, candidate.historyId, candidate.nativeHistoryId].some(id => baseUserIdSet?.has(id))) continue;
      if (candidate.requestId) continue;
      if (i < startIdx && !(candidate.timestamp >= queued.createdAt)) continue;
      if (hasBaseIds && candidate.timestamp && queued.createdAt && candidate.timestamp < queued.createdAt - 30_000) {
        continue;
      }
      const candidateText = compare(candidate.text);
      const refSuffixMatch = Boolean(queued.references?.length && targetComparable && candidateText.endsWith(targetComparable));
      if (targetComparable && (candidateText === targetComparable || refSuffixMatch ||
          matchesDesktopPrompt(queued, candidate) || matchesDesktopPrompt(candidate, queued))) {
        matchedServerUsers.add(i);
        matched = true;
        break;
      }
    }
    if (matched) continue;
    const timedOut = queued.status === 'timedOut';
    const queueState = timedOut ? 'failed' : ['held', 'failed', 'sending'].includes(queued.status) ? queued.status : 'queued';
    const queueStatus = timedOut ? queued.message
      : queued.status === 'held' ? '手机消息已保留，未发送'
      : queued.status === 'failed'
      ? (queued.message ? `发送失败 · ${queued.message}` : '发送失败')
      : queued.status === 'deferred' ? '电脑已接收 · 等待当前回复完成'
      : queued.status === 'sending' ? '正在发送…'
      : queued.status === 'queued' ? '排队发送中…'
      : queued.status === 'uncertain' ? '等待桌面确认…'
      : (active && queued.delivery !== 'immediate' && queued.afterTurn === undefined
        ? '已排队 · 等待当前回复完成' : '已发送 · 等待桌面响应');
    const id = 'local-queue:' + queued.id;
    optimisticRows.push({
      turn: { id, status: 'pending', saved: false, queued: true },
      items: [{
        id,
        turnId: id,
        kind: 'userMessage',
        text: queued.text || (queued.files?.length ? queued.files.map(file => file.name).join('、') : ''),
        timestamp: queued.createdAt,
        queueState,
        queueStatus,
        unconfirmed: timedOut && queued.attempted,
        repairWindow: queued.repairWindow && (queued.status === 'failed' || timedOut && !queued.attempted),
        canPromote: Boolean(active && queued.status === 'queued' && canCancelLocal(queued) && queued.delivery !== 'immediate'),
        canCancel: canCancelLocal(queued),
        canDismiss: canDismissLocal(queued),
        queueAction,
        localQueueId: queued.id
      }]
    });
  }
  return optimisticRows;
}

export function createSendQueue({ api, upload, machine, agent = () => 'codex', canSend, isCurrent, hasEcho, progress, publish, onChange, resolveDraft, sendDesktopDraft, trace, reconnect }) {
  let database;
  let timer;
  let expiryTimer;
  let running = false;
  let wakeRequested = false;
  let snapshot = 0;
  const retries = new Map();

  async function store(mode, operation) {
    database ??= openQueue().catch(error => { database = undefined; throw error; });
    const db = await database;
    let transaction;
    try { transaction = db.transaction('messages', mode); }
    catch (error) {
      if (error.name !== 'InvalidStateError') throw error;
      // Android can close the underlying connection while the page sleeps.
      database = undefined;
      const reopened = await (database = openQueue().catch(cause => { database = undefined; throw cause; }));
      transaction = reopened.transaction('messages', mode);
    }
    const request = operation(transaction.objectStore('messages'));
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  async function save(row) {
    let saved = false;
    await store('readwrite', messages => {
      const read = messages.get(row.id);
      read.onsuccess = () => {
        // Another tab can cancel, confirm or retry while a request is in flight.
        const current = read.result;
        if (!current || current.createdAt !== row.createdAt) return;
        if ((current.version || 0) !== (row.version || 0)) return;
        if (['confirmed', 'cancelled'].includes(current.status) && row.status !== 'confirmed') return;
        row.version = (current.version || 0) + 1;
        if (current.delivery === 'immediate') row.delivery = 'immediate';
        messages.put(row);
        saved = true;
      };
      return read;
    });
    if (saved) trace?.(row.id, row.status, row);
    return saved;
  }
  async function load(machineId) {
    // Test the current record and remove it in the same transaction. A timer
    // must never delete a confirmation or a retry that reused the request ID.
    let rows;
    await store('readwrite', messages => {
      const read = messages.index('machine').getAll(machineId);
      read.onsuccess = () => {
        const now = Date.now();
        rows = read.result.filter(row => {
          if (expiresAt(row) > now) return true;
          messages.delete(row.id);
          return false;
        });
      };
      return read;
    });
    return rows;
  }
  const rowAgent = row => row.agent || 'codex';
  const threadRoute = (agentId, threadId) => (agentId === 'codex' ? '/api' : '/api/agents/' + agentId) + '/threads/' + threadId;
  const route = row => threadRoute(rowAgent(row), row.threadId) + '/send';
  const request = (path, body, ms = 12_000) => withTimeout(ms, signal => api(path, body, { signal }));
  const waitForSession = row => progress(row, row.waitReason ? row.waitReason + '，等待会话接通后发送。' : row.files.length ? '附件已上传，等待目标会话接通后发送。' :
    '等待会话接通，消息已保存在手机上。');

  async function emitSnapshot(machineId = machine()) {
    if (!machineId || machine() !== machineId) return;
    const token = ++snapshot;
    try {
      const rows = (await load(machineId)).sort((a, b) => a.createdAt - b.createdAt);
      if (machine() !== machineId || token !== snapshot) return;
      // Keep expiry independent of receipt polling, which stops on timeout.
      clearTimeout(expiryTimer);
      const next = rows.reduce((time, row) => Math.min(time, expiresAt(row)), Infinity);
      if (Number.isFinite(next)) {
        expiryTimer = setTimeout(() => void emitSnapshot(machineId), Math.min(unconfirmedLifetime, next - Date.now()));
      }
      onChange?.(rows);
    } catch { /* ignore */ }
  }

  async function applyReceipt(row, result) {
    if (result?.requestId && result.requestId !== row.id) {
      trace?.(row.id, 'mismatch', row);
      result = { status: 'uncertain', message: '回执编号不符，正在核对原消息。' };
    }
    const late = ['timedOut','uncertain'].includes(row.status);
    if (result?.status === 'cancelled') {
      row.status = 'cancelled';
      await store('readwrite', messages => {
        const read = messages.get(row.id);
        read.onsuccess = () => { if (read.result?.createdAt === row.createdAt) messages.delete(row.id); };
        return read;
      });
      trace?.(row.id, 'cancelled', row);
      return;
    }
    const deferred = result?.status === 'confirmed' && result.stage === 'deferred';
    if (row.status === 'deferred' && !deferred) {
      if (['confirmed','sending'].includes(result?.status)) trace?.(row.id, 'dispatch', row);
      row.sendStartedAt = Date.now();
    }
    row.status = deferred ? 'deferred' : receipts.has(result?.status) ? result.status : 'uncertain';
    if (deferred) row.nextCheck = Date.now() + 8000;
    if (late && row.status === 'confirmed') trace?.(row.id, 'recovered', row);
    if (row.status === 'failed') {
      if (result?.repairWindow === true && rowAgent(row) === 'codex') row.repairWindow = true;
      row.failedAt = Date.now();
      resetDraftChoice(row);
    }
    row.message = result?.message
      ? localizeErrorMessage(result.message, '发送结果尚未确认，请查看会话。')
      : (row.status === 'uncertain' ? '发送结果尚未确认，请查看会话。' : '');
    if (row.status === 'confirmed') row.confirmedAt ??= Date.now();
    if (row.status === 'uncertain') row.recheckUntil ??= Date.now() + 20_000;
    else delete row.recheckUntil;
    if (!waiting.has(row.status) && row.status !== 'failed') {
      row.files = row.files.map(({ name, id, size, kind }) => ({ name, id, size, kind }));
    }
    if (!await save(row)) row.status = 'cancelled';
  }

  function resetDraftChoice(row) {
    // A second confirmation must merge against the original phone message only.
    if (row.phoneText !== undefined) row.text = row.phoneText;
    delete row.phoneText;
    delete row.draftToken;
  }

  function remaining(row) {
    const since = row.sendStartedAt ?? (row.attempted ? row.createdAt : undefined);
    const deadline = since == null ? Infinity : since + sendTimeout;
    return Math.min(deadline, row.recheckUntil ?? Infinity) - Date.now();
  }

  async function timeOut(row) {
    if (row.status === 'uncertain' || row.status === 'sending') row.attempted = true;
    row.status = 'timedOut';
    row.nextCheck = Date.now() + 8000;
    row.message = row.attempted ? '发送超时 · 未确认是否送达' : '发送超时 · 尚未发送';
    if (!row.attempted && rowAgent(row) === 'codex') {
      row.repairWindow = true;
      row.message += ' · ' + (row.waitReason || '尚未接通当前窗口');
    }
    if (!await save(row)) row.status = 'cancelled';
  }

  async function receipt(row, ms) {
    try { return await request(route(row) + '/' + row.id, undefined, ms); }
    catch (error) {
      if (error.status !== 404) throw Object.assign(error, { receiptOnly: true });
    }
  }

  async function refreshTarget(row, binding = false) {
    if (!reconnect || rowAgent(row) !== 'codex' || row.machineId !== machine() || !isCurrent?.(row.threadId, 'codex')) return false;
    const key = binding ? 'reboundAt' : 'refreshedAt';
    if (row[key] || !binding && Date.now() - row.sendStartedAt < 3000) return false;
    row[key] = Date.now();
    if (!await save(row)) return false;
    trace?.(row.id, binding ? 'rebind' : 'reconnect', row);
    progress(row, '正在重新核对当前会话，消息已保留…');
    return withTimeout(8000, signal => reconnect(row, binding, false, signal)).catch(error => {
      row.waitReason = localizeError(error, '窗口暂时无法连接');
      return false;
    });
  }

  async function recover(row) {
    if (row.attempted) {
      const result = await receipt(row, Math.min(12_000, remaining(row)));
      if (result) {
        if (result.status === 'sending') progress(row, '已提交，正在等待确认…');
        return applyReceipt(row, result);
      }
      if (row.status === 'sending') {
        return applyReceipt(row, { status: 'uncertain', message: '发送回执暂时无法查看，请核对会话内容。' });
      }
    }
    if (row.status === 'uncertain' || remaining(row) <= 0) return;
    for (const [index, entry] of row.files.entries()) {
      if (machine() !== row.machineId) return;
      if (entry.id) continue;
      progress(row, `正在上传附件 ${index + 1}/${row.files.length}…`);
      // Allow up to the server's five-minute request timeout for large uploads.
      const timeout = Math.max(120_000, Math.ceil(entry.file.size / (1024 * 1024)) * 3000);
      const { id } = await withTimeout(timeout, signal => upload(row.threadId, entry.file, rowAgent(row), signal));
      if (!id) throw new Error('未收到附件编号。');
      entry.id = id;
      delete entry.file;
      if (!await save(row)) return;
    }
    if (machine() !== row.machineId) return;
    // Count only this conversation's own dispatch, never time spent behind
    // another message, uploading files or waiting for a handoff to be opened.
    const ready = canSend(row.threadId, rowAgent(row));
    if (row.sendStartedAt == null && !row.attempted && (ready || isCurrent?.(row.threadId, rowAgent(row)))) {
      row.sendStartedAt = Date.now();
      if (!ready && !await save(row)) return;
    }
    if (!ready) {
      if (row.sendStartedAt && !row.attempted) {
        // A refreshed stream can still belong to an expired window lease.
        const repair = row.refreshedAt && Date.now() - row.refreshedAt >= 3000;
        if (await refreshTarget(row, Boolean(repair))) wakeRequested = true;
      }
      return waitForSession(row);
    }
    if (!row.attempted) {
      row.attempted = true;
      // Claiming and cancelling the same message are serialized by IndexedDB.
      if (!await save(row)) return;
      progress(row, '正在发送，等待桌面确认…');
    }
    if (machine() !== row.machineId) return;
    trace?.(row.id, 'request', row);
    const result = await request(route(row), { requestId: row.id, text: row.text,
      ...(row.draftToken ? { draftToken: row.draftToken } : {}),
      attachments: row.files.map(file => file.id), references: row.references,
      ...(row.delivery ? { delivery: row.delivery } : {}) }, Math.min(12_000, remaining(row)));
    await applyReceipt(row, result);
  }

  function wake(delay = 0) {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), delay);
  }

  async function refresh() {
    const machineId = machine();
    if (!machineId) return;
    if (running) { wakeRequested = true; return; }
    running = true;
    wakeRequested = false;
    let pending = false, follow = false;
    let retryNow = false;
    try {
      const rows = (await load(machineId)).sort((a, b) => a.createdAt - b.createdAt);
      if (machine() !== machineId) return;
      const offline = navigator.onLine === false;
      const blocked = new Set();
      const changed = new Set();
      for (const row of rows) {
        const target = route(row);
        if (machine() !== machineId || blocked.has(target)) continue;
        const current = !offline && isCurrent?.(row.threadId, rowAgent(row));
        const deferred = row.status === 'deferred' && current;
        const late = row.status === 'timedOut' && row.attempted && current && !globalThis.document?.hidden;
        if (deferred || late) follow = true;
        if (!deferred && !late && !waiting.has(row.status) && row.status !== 'uncertain') continue;
        const previous = row.status;
        try {
          if (late || deferred) {
            // Receipt-only monitoring, including after a timeout or background resume.
            // Never POST a timed out or desktop-queued request from this branch.
            if (row.nextCheck > Date.now()) continue;
            const ack = await receipt(row, 4500);
            if (ack && (deferred || ['confirmed','failed','cancelled'].includes(ack.status))) await applyReceipt(row, ack);
            else if (hasEcho?.(row)) await applyReceipt(row, { status: 'confirmed' });
            else if (deferred && !ack) await applyReceipt(row, { status: 'uncertain', message: '电脑队列记录暂不可用，请核对会话。' });
            else { row.nextCheck = Date.now() + 30000; await save(row); }
          } else if (row.attempted && hasEcho?.(row)) {
            // A stream echo proves receipt, but only the ledger knows whether
            // an immediate follow-up was accepted as a steer or a new turn.
            const ack = row.delivery === 'immediate' && !offline && remaining(row) > 0
              ? await receipt(row, Math.min(2000, remaining(row))).catch(() => undefined) : undefined;
            await applyReceipt(row, ['confirmed', 'cancelled'].includes(ack?.status) ? ack : { status: 'confirmed' });
          } else if (offline && waiting.has(row.status)) progress(row, '手机已离线，恢复连接后会继续发送。');
          else if (!offline && remaining(row) > 0) await recover(row);
        } catch (error) {
          if (error.status === 401) {
            if (remaining(row) > 0) break;
          } else if (error.receiptOnly) {
            progress(row, '暂时无法核对回执，正在重新连接。');
          } else if (error.status === 409 && error.code === 'WINDOW_BINDING_CHANGED' && rowAgent(row) === 'codex') {
            // The POST was rejected before dispatch. Still check the ledger
            // with the SAME id first, in case an earlier POST arrived late.
            if (await refreshTarget(row, true)) retryNow = true;
            else {
              row.repairWindow = true;
              const ack = await receipt(row, 3500).catch(() => ({ status: 'uncertain' }));
              await applyReceipt(row, ack || { status: 'failed', message: row.waitReason || error.message });
            }
          } else if (error.status === 409 && error.code === 'DESKTOP_DRAFT' && error.draft && resolveDraft) {
            row.attempted = false;
            delete row.sendStartedAt;
            resetDraftChoice(row);
            const choice = await resolveDraft(row, error.draft);
            if (choice === 'desktop' && machine() === machineId && sendDesktopDraft) {
              // Persist the hold before dispatching. A reload or lost response must not send the phone message.
              row.status = 'held';
              await save(row);
              await emitSnapshot(machineId);
              if (machine() === machineId) await sendDesktopDraft(row, error.draft);
            } else if (['merge', 'replace'].includes(choice) && machine() === machineId) {
              row.draftToken = error.draft.token;
              if (choice === 'merge') {
                row.phoneText = row.text;
                row.text = error.draft.text + '\n' + row.phoneText;
              }
              await save(row);
              retryNow = true;
              progress(row, '已确认草稿处理，准备发送…');
            } else {
              await applyReceipt(row, { status: 'failed', message: '已保留桌面草稿，手机消息未发送。' });
            }
          } else if (error.status === 409 && error.code === 'SEND_WAIT') {
            // The desktop rejected this request before reserving its ID. Its delivery can still change.
            row.attempted = false;
            row.waitReason = error.message;
            await save(row);
            if (await refreshTarget(row, Boolean(row.refreshedAt && Date.now() - row.refreshedAt >= 3000))) retryNow = true;
            waitForSession(row);
          } else if (error.status === 429 && row.attempted && rowAgent(row) === 'codex') {
            row.waitReason = error.message;
            await refreshTarget(row);
            progress(row, row.waitReason || '正在等待当前窗口就绪…');
          } else if (error.status && error.status < 500 && error.status !== 429) {
            await applyReceipt(row, { status: 'failed', message: localizeError(error, '发送失败，请稍后重试。') });
          } else if (!row.attempted && row.files.some(entry => !entry.id)) {
            await applyReceipt(row, { status: 'failed', message: localizeError(error, '附件上传失败，请重试。') });
          } else if (waiting.has(row.status)) {
            progress(row, error.status === 429 ? '服务器正在处理其他请求，稍后自动重试。' : '连接暂时不可用，稍后自动重试。');
          }
        }
        if ((waiting.has(row.status) || row.status === 'uncertain') && remaining(row) <= 0) await timeOut(row);
        if (row.status !== previous) changed.add(row.id);
        if (row.status === 'deferred') follow = true;
        if (waiting.has(row.status)) blocked.add(target);
      }
      pending = rows.some(row => row.status === 'uncertain' || waiting.has(row.status) && (!offline || row.attempted || row.sendStartedAt));
      if (machine() === machineId) {
        await emitSnapshot(machineId);
        if (changed.size && machine() === machineId) publish(rows.filter(row => row.status !== 'cancelled'), changed);
      }
    } catch { pending = true; }
    finally {
      running = false;
      if (wakeRequested || retryNow) wake();
      else if (pending && machine() === machineId) wake(1800);
      else if (follow && machine() === machineId) wake(8000);
    }
  }

  async function retry(localId) {
    const machineId = machine();
    const original = await store('readonly', messages => messages.get(localId));
    if (!machineId || machine() !== machineId || original?.machineId !== machineId || rowAgent(original) !== agent() ||
        !['failed', 'held', 'timedOut'].includes(original.status)) return;
    trace?.(localId, 'retry', original);
    let reuseId = false;
    const repair = reconnect && rowAgent(original) === 'codex' && original.status !== 'held' &&
      (original.repairWindow || !canSend(original.threadId, 'codex'));
    if (original.attempted && (original.status === 'timedOut' || repair || rowAgent(original) === 'codex')) {
      let result = await receipt(original);
      if (machine() !== machineId) return;
      if (result?.requestId && result.requestId !== localId) throw new Error('回执编号不符，未重发。');
      if (!result?.stage && result?.status !== 'cancelled' && hasEcho?.(original)) result = { status: 'confirmed' };
      if (result?.status === 'confirmed' || result?.status === 'cancelled') {
        await applyReceipt(original, result);
        await emitSnapshot(machineId);
        if (result.stage === 'deferred') { wake(); return 'deferred'; }
        return result.status;
      }
      if (result?.status === 'sending') throw new Error('桌面仍在发送，请稍后再核对。');
      if (result?.status === 'uncertain' && original.status === 'failed') {
        await applyReceipt(original, result);
        await emitSnapshot(machineId);
        wake();
        throw new Error('原消息可能已送达，正在核对，未重发。');
      }
      if (result && !['failed', 'uncertain'].includes(result.status)) throw new Error('暂时无法核对发送结果，请稍后重试。');
      // A lost POST can arrive after this lookup. Let the ledger deduplicate
      // both requests, including their original merged draft and attachments.
      reuseId = !result;
    }
    if (machine() !== machineId || agent() !== rowAgent(original)) return;
    if (repair) {
      if (!isCurrent?.(original.threadId, 'codex')) return;
      progress(original, '正在重新连接这条会话，原消息已保留…');
      const connected = await withTimeout(20000, signal => reconnect(original, true, true, signal));
      if (machine() !== machineId || agent() !== 'codex' || !isCurrent(original.threadId, 'codex')) return;
      if (!connected) throw new Error('尚未接通目标窗口，请核对当前会话。消息已保留。');
    }
    if (original.status !== 'held' && !canSend(original.threadId, rowAgent(original)) &&
        !(rowAgent(original) === 'codex' && isCurrent?.(original.threadId, 'codex'))) {
      throw new Error('请等待会话接通后重试。');
    }
    await store('readwrite', messages => {
      const read = messages.get(localId);
      read.onsuccess = () => {
        const row = read.result;
        if (row?.machineId !== machineId || row.status !== original.status || row.createdAt !== original.createdAt || row.version !== original.version) return;
        messages.delete(localId);
        if (!reuseId) resetDraftChoice(row);
        messages.add({ ...row, id: reuseId ? localId : requestId(), version: (row.version || 0) + 1,
          createdAt: Date.now(), attempted: reuseId, nextCheck: undefined, confirmedAt: undefined,
          refreshedAt: undefined, reboundAt: undefined, repairWindow: false, waitReason: undefined, sendStartedAt: undefined, recheckUntil: undefined,
          failedAt: undefined, status: 'queued', message: '' });
      };
      return read;
    });
    await emitSnapshot(machineId);
    wake();
  }

  return {
    wake,
    async checkLocal(localId) {
      const machineId = machine();
      const row = await store('readonly', messages => messages.get(localId));
      if (!machineId || machine() !== machineId || row?.machineId !== machineId) return 'missing';
      if (!row.attempted || !['uncertain', 'timedOut'].includes(row.status)) return row.status;
      trace?.(row.id, 'verify', row);
      const ack = await receipt(row);
      if (machine() !== machineId) return 'missing';
      const proof = ['cancelled','confirmed'].includes(ack?.status) ? ack : hasEcho?.(row) ? { status: 'confirmed' } : ack;
      if (proof?.requestId && proof.requestId !== row.id) return 'uncertain';
      const status = proof?.stage === 'deferred' ? 'deferred' : proof?.status || 'uncertain';
      if (['confirmed','cancelled','failed','deferred'].includes(status)) {
        await applyReceipt(row, proof);
        await emitSnapshot(machineId);
        if (status === 'deferred') wake();
      }
      return status;
    },
    refreshView: () => void emitSnapshot(),
    async cancel(item, threadId) {
      const machineId = machine();
      const agentId = agent();
      if (!machineId || !threadId || !item.canCancel) throw new Error('无法取消这条排队消息。');
      let remote;
      if (!item.localQueueId) {
        remote = await request(threadRoute(agentId, threadId) + '/cancel-queued', { itemId: item.id });
        if (!remote?.ok) throw new Error('取消发送失败，请稍后重试。');
      }
      const id = item.localQueueId || remote?.requestId || item.requestId;
      let local;
      if (id) {
        await store('readwrite', messages => {
          const read = messages.get(id);
          read.onsuccess = () => {
            const row = read.result;
            if (row?.machineId !== machineId || rowAgent(row) !== agentId || row.threadId !== threadId) return;
            if (!remote && !canCancelLocal(row)) return;
            local = row;
            messages.delete(id);
          };
          return read;
        }).catch(error => {
          // A confirmed desktop cancellation still carries the draft if phone storage is unavailable.
          if (!remote) throw error;
        });
        await emitSnapshot(machineId);
        wake();
      }
      if (!local && !remote) throw new Error('这条消息正在提交，请等它进入桌面队列后再取消。');
      if (id) trace?.(id, 'cancel', local || { machineId, threadId, agent: agentId });
      return local || remote;
    },
    async discardLocal(item, threadId) {
      const machineId = machine();
      const agentId = agent();
      if (!machineId || !threadId || !item.localQueueId) return;
      await store('readwrite', messages => {
        const read = messages.get(item.localQueueId);
        read.onsuccess = () => {
          const row = read.result;
          if (row?.machineId !== machineId || rowAgent(row) !== agentId || row.threadId !== threadId ||
              row.createdAt !== item.timestamp) return;
          if (item.queueState === 'held' ? row.status === 'held' : item.canDismiss && canDismissLocal(row)) {
            messages.delete(row.id);
          }
        };
        return read;
      });
      await emitSnapshot(machineId);
    },
    retryLocal(localId) {
      if (!retries.has(localId)) retries.set(localId, retry(localId).finally(() => retries.delete(localId)));
      return retries.get(localId);
    },
    async promoteLocal(localId) {
      const machineId = machine();
      if (!machineId || !localId) return false;
      try {
        let promoted = false;
        await store('readwrite', messages => {
          const read = messages.get(localId);
          read.onsuccess = () => {
            const row = read.result;
            if (row?.machineId !== machineId || row.attempted || row.status !== 'queued' || row.delivery === 'immediate') return;
            row.delivery = 'immediate';
            row.version = (row.version || 0) + 1;
            messages.put(row);
            promoted = true;
          };
          return read;
        });
        if (promoted) {
          await emitSnapshot(machineId);
          wake();
          return true;
        }
      } catch { /* A desktop queue item ID is unavailable for a local row. */ }
      return false;
    },
    async enqueue(threadId, text, files, references, meta = {}) {
      const machineId = machine();
      if (!machineId) throw new Error('请先连接当前电脑。');
      const row = {
        id: requestId(), machineId, agent: meta.agent || agent() || 'codex', threadId, text, status: 'queued', createdAt: Date.now(), references,
        delivery: meta.delivery === 'immediate' ? 'immediate' : 'queue',
        baseUserCount: Number.isFinite(meta.baseUserCount) ? meta.baseUserCount : 0,
        afterTurn: meta.afterTurn,
        ...(meta.draftToken && { draftToken: meta.draftToken }),
        ...(Array.isArray(meta.baseUserIds) ? { baseUserIds: meta.baseUserIds.slice(-32) } : {}),
        referenceDetails: meta.referenceDetails,
        files: files.map(entry => ({ name: entry.file.name, size: entry.file.size, kind: entry.kind,
          ...(entry.id ? { id: entry.id } : { file: entry.file }) }))
      };
      try { await store('readwrite', messages => messages.add(row)); }
      catch { throw new Error('手机未能保存发送队列，请保留当前草稿并检查浏览器存储。'); }
      trace?.(row.id, 'queued', row);
      await emitSnapshot(machineId);
      wake();
      return row.id;
    }
  };
}
