import { localizeError, localizeErrorMessage } from './error-text.js';

const waiting = new Set(['queued', 'sending']);
const receipts = new Set(['sending', 'confirmed', 'failed', 'uncertain']);
const canCancelLocal = row => (row.status === 'queued' || row.status === 'timedOut') && !row.attempted;
const canDismissLocal = row => row.status === 'uncertain' || (row.status === 'timedOut' && Boolean(row.attempted));
const sendTimeout = 60_000;
const unconfirmedLifetime = 15 * 60_000;

function expiresAt(row) {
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
export function resolveSentPrompts(rows, local = [], now = Date.now()) {
  const pending = new Map(local.map(row => [row.id, row]));
  const known = new Set(pending.keys());
  for (const row of rows) {
    for (const item of row.items) {
      if (item.kind === 'userMessage' && item.requestId) known.add(item.requestId);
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
  let reorder = false;
  for (const row of rows) {
    let first = true;
    const prompt = row.turn.promptId || row.turn.id;
    for (const item of row.items) {
      if (item.kind !== 'userMessage') continue;
      const id = item.requestId || (known.has(item.id) ? item.id :
        first && known.has(prompt) ? prompt : undefined);
      first = false;
      if (!id) continue;
      if (id === prompt && item !== row.items[0]) reorder = true;
      if (!item.requestId) replaced.set(item, { ...item, requestId: id });
      const priority = item.queueState || row.turn.queued ? 0 : row.turn.saved ? 2 : 1;
      const prior = chosen.get(id);
      if (prior && prior.priority > priority) {
        hidden.add(item);
        continue;
      }
      if (prior) hidden.add(prior.item);
      chosen.set(id, { item, priority });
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
    return !items.length && row.turn.queued ? [] : [{ ...row, items }];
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
  comparablePrompt = text => String(text ?? '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\\(?=<\/?\w)|&#x20;|[\s*_~`#>]/g, '')
} = {}) {
  const matchedServerUsers = new Set();
  const ids = new Set(serverUsers.map(item => item.requestId).filter(Boolean));
  const optimisticRows = [];
  for (const queued of queuedSendRows) {
    if ((queued.agent || 'codex') !== activeAgent || queued.threadId !== threadId) continue;
    if (ids.has(queued.id) || expiresAt(queued) <= now) continue;
    const age = now - (queued.failedAt ?? queued.confirmedAt ?? queued.createdAt ?? now);
    if (queued.status === 'failed' && age > 60_000) continue;
    if (queued.status === 'confirmed') {
      if (age > 15 * 60_000) continue;
      if (!active && age > 15_000) continue;
    }
    const targetComparable = comparablePrompt(queued.text);
    const hasBaseIds = Array.isArray(queued.baseUserIds);
    const baseUserIdSet = hasBaseIds ? new Set(queued.baseUserIds) : null;
    const startIdx = hasBaseIds ? 0 : Math.max(0, Math.min(queued.baseUserCount ?? 0, serverUsers.length));
    const fallbackStart = !hasBaseIds && startIdx >= serverUsers.length && queued.status === 'confirmed'
      ? Math.max(0, serverUsers.length - 2)
      : startIdx;
    let matched = false;
    for (let i = fallbackStart; queued.status !== 'held' && i < serverUsers.length; i++) {
      if (matchedServerUsers.has(i)) continue;
      const candidate = serverUsers[i];
      if (baseUserIdSet?.has(candidate.id)) continue;
      if (candidate.requestId) continue;
      if ((hasBaseIds || i < startIdx) && candidate.timestamp && queued.createdAt && candidate.timestamp < queued.createdAt - 30_000) {
        continue;
      }
      const candidateText = comparablePrompt(candidate.text);
      const refSuffixMatch = Boolean(queued.references?.length && targetComparable && candidateText.endsWith(targetComparable));
      if (candidateText === targetComparable || refSuffixMatch ||
          (candidateText.length >= 12 && targetComparable.length >= 12 && (candidateText.includes(targetComparable) || targetComparable.includes(candidateText)))) {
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
        canPromote: Boolean(active && !timedOut && canCancelLocal(queued) && queued.delivery !== 'immediate'),
        canCancel: canCancelLocal(queued),
        canDismiss: canDismissLocal(queued),
        queueAction,
        localQueueId: queued.id
      }]
    });
  }
  return optimisticRows;
}

export function createSendQueue({ api, upload, machine, agent = () => 'codex', canSend, isCurrent, hasEcho, progress, publish, onChange, resolveDraft, sendDesktopDraft }) {
  let database;
  let timer;
  let expiryTimer;
  let running = false;
  let wakeRequested = false;

  async function store(mode, operation) {
    database ??= openQueue().catch(error => { database = undefined; throw error; });
    const db = await database;
    const transaction = db.transaction('messages', mode);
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
        if (['confirmed', 'timedOut'].includes(current.status) && row.status !== 'confirmed') return;
        if (current.delivery === 'immediate') row.delivery = 'immediate';
        messages.put(row);
        saved = true;
      };
      return read;
    });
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
  const waitForSession = row => progress(row, row.files.length ? '附件已上传，等待目标会话接通后发送。' :
    '等待会话接通，消息已保存在手机上。');

  async function emitSnapshot(machineId = machine()) {
    if (!machineId || machine() !== machineId) return;
    try {
      const rows = (await load(machineId)).sort((a, b) => a.createdAt - b.createdAt);
      if (machine() !== machineId) return;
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
    if (result?.status === 'cancelled') {
      row.status = 'cancelled';
      await store('readwrite', messages => messages.delete(row.id));
      return;
    }
    row.status = receipts.has(result?.status) ? result.status : 'uncertain';
    if (row.status === 'failed') {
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
    row.message = row.attempted ? '发送超时 · 未确认是否送达' : '发送超时 · 尚未发送';
    if (!await save(row)) row.status = 'cancelled';
  }

  async function receipt(row, ms) {
    try { return await request(route(row) + '/' + row.id, undefined, ms); }
    catch (error) { if (error.status !== 404) throw error; }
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
      const { id } = await withTimeout(120_000, signal => upload(row.threadId, entry.file, rowAgent(row), signal));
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
    if (!ready) return waitForSession(row);
    if (!row.attempted) {
      row.attempted = true;
      // Claiming and cancelling the same message are serialized by IndexedDB.
      if (!await save(row)) return;
      progress(row, '正在发送，等待桌面确认…');
    }
    if (machine() !== row.machineId) return;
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
    let pending = false;
    let retryNow = false;
    try {
      const rows = (await load(machineId)).sort((a, b) => a.createdAt - b.createdAt);
      if (machine() !== machineId) return;
      const offline = navigator.onLine === false;
      const blocked = new Set();
      const changed = new Set();
      for (const row of rows) {
        const target = route(row);
        if (machine() !== machineId || blocked.has(target) || (!waiting.has(row.status) && row.status !== 'uncertain')) continue;
        const previous = row.status;
        try {
          if (row.attempted && hasEcho?.(row)) {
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
            await save(row);
            waitForSession(row);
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
    }
  }

  return {
    wake,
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
    async retryLocal(localId) {
      const machineId = machine();
      const original = await store('readonly', messages => messages.get(localId));
      if (!machineId || machine() !== machineId || original?.machineId !== machineId || rowAgent(original) !== agent() ||
          !['failed', 'held', 'timedOut'].includes(original.status)) return;
      let reuseId = false;
      if (original.status === 'timedOut' && original.attempted) {
        let result = await receipt(original);
        if (machine() !== machineId) return;
        if (result?.status !== 'cancelled' && hasEcho?.(original)) result = { status: 'confirmed' };
        if (result?.status === 'confirmed' || result?.status === 'cancelled') {
          await applyReceipt(original, result);
          await emitSnapshot(machineId);
          return result.status;
        }
        if (result?.status === 'sending') throw new Error('桌面仍在发送，请稍后再核对。');
        if (result && !['failed', 'uncertain'].includes(result.status)) throw new Error('暂时无法核对发送结果，请稍后重试。');
        // A lost POST can arrive after this lookup. Let the ledger deduplicate
        // both requests, including their original merged draft and attachments.
        reuseId = !result;
      }
      if (machine() !== machineId || agent() !== rowAgent(original)) return;
      if (original.status !== 'held' && !canSend(original.threadId, rowAgent(original))) {
        throw new Error('请等待会话接通后重试。');
      }
      await store('readwrite', messages => {
        const read = messages.get(localId);
        read.onsuccess = () => {
          const row = read.result;
          if (row?.machineId !== machineId || row.status !== original.status || row.createdAt !== original.createdAt) return;
          messages.delete(localId);
          if (!reuseId) resetDraftChoice(row);
          messages.add({ ...row, id: reuseId ? localId : requestId(), createdAt: Date.now(), attempted: reuseId,
            sendStartedAt: undefined, recheckUntil: undefined, failedAt: undefined, status: 'queued', message: '' });
        };
        return read;
      });
      await emitSnapshot(machineId);
      wake();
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
        ...(Array.isArray(meta.baseUserIds) ? { baseUserIds: meta.baseUserIds.slice(-32) } : {}),
        referenceDetails: meta.referenceDetails,
        files: files.map(entry => ({ name: entry.file.name, size: entry.file.size, kind: entry.kind,
          ...(entry.id ? { id: entry.id } : { file: entry.file }) }))
      };
      try { await store('readwrite', messages => messages.add(row)); }
      catch { throw new Error('手机未能保存发送队列，请保留当前草稿并检查浏览器存储。'); }
      await emitSnapshot(machineId);
      wake();
      return row.id;
    }
  };
}
