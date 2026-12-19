import { localizeError, localizeErrorMessage } from './error-text.js';

const waiting = new Set(['queued', 'sending']);
const receipts = new Set(['sending', 'confirmed', 'failed', 'uncertain']);
const canCancelLocal = row => row.status === 'queued' && !row.attempted;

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
  const optimisticRows = [];
  for (const queued of queuedSendRows) {
    if ((queued.agent || 'codex') !== activeAgent || queued.threadId !== threadId) continue;
    const age = now - (queued.confirmedAt ?? queued.createdAt ?? now);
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
      if (candidate.requestId) {
        if (candidate.requestId !== queued.id) continue;
        matchedServerUsers.add(i);
        matched = true;
        break;
      }
      if (!hasBaseIds && i < startIdx && candidate.timestamp && queued.createdAt && candidate.timestamp < queued.createdAt - 30_000) {
        continue;
      }
      const candidateText = comparablePrompt(candidate.text);
      const refSuffixMatch = Boolean(queued.references?.length && targetComparable && candidateText.endsWith(targetComparable));
      if (!targetComparable || candidateText === targetComparable || refSuffixMatch ||
          (targetComparable.length >= 12 && (candidateText.includes(targetComparable) || targetComparable.includes(candidateText)))) {
        matchedServerUsers.add(i);
        matched = true;
        break;
      }
    }
    if (matched) continue;
    const queueState = ['held', 'failed', 'sending'].includes(queued.status) ? queued.status : 'queued';
    const queueStatus = queued.status === 'held' ? '手机消息已保留，未发送'
      : queued.status === 'failed'
      ? (queued.message ? `发送失败 · ${queued.message}` : '发送失败')
      : queued.status === 'sending' ? '正在发送…'
      : queued.status === 'queued' ? '排队发送中…'
      : queued.status === 'uncertain' ? '等待桌面确认…'
      : (active ? '已排队 · 等待当前回复完成' : '已发送 · 等待桌面响应');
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
        canPromote: Boolean(active && canCancelLocal(queued) && queued.delivery !== 'immediate'),
        canCancel: canCancelLocal(queued),
        queueAction,
        localQueueId: queued.id
      }]
    });
  }
  return optimisticRows;
}

export function createSendQueue({ api, upload, machine, agent = () => 'codex', canSend, progress, publish, onChange, resolveDraft, sendDesktopDraft }) {
  let database;
  let timer;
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

  const save = row => store('readwrite', messages => {
    const read = messages.get(row.id);
    read.onsuccess = () => {
      // A cancellation may have committed while an upload or receipt was in flight.
      if (!read.result) return;
      if (read.result.delivery === 'immediate') row.delivery = 'immediate';
      messages.put(row);
    };
    return read;
  });
  const load = machineId => store('readonly', messages => messages.index('machine').getAll(machineId));
  const rowAgent = row => row.agent || 'codex';
  const threadRoute = (agentId, threadId) => (agentId === 'codex' ? '/api' : '/api/agents/' + agentId) + '/threads/' + threadId;
  const route = row => threadRoute(rowAgent(row), row.threadId) + '/send';
  const waitForSession = row => progress(row, row.files.length ? '附件已上传，等待目标会话接通后发送。' :
    '等待会话接通，消息已保存在手机上。');

  async function emitSnapshot(machineId = machine()) {
    if (!onChange || !machineId) return;
    try {
      const rows = (await load(machineId)).sort((a, b) => a.createdAt - b.createdAt);
      if (machine() === machineId) onChange(rows);
    } catch { /* ignore */ }
  }

  async function applyReceipt(row, result) {
    if (result?.status === 'cancelled') {
      row.status = 'cancelled';
      await store('readwrite', messages => messages.delete(row.id));
      return;
    }
    row.status = receipts.has(result?.status) ? result.status : 'uncertain';
    if (row.status === 'failed') resetDraftChoice(row);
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

  async function recover(row) {
    if (row.attempted) {
      let result;
      try { result = await api(route(row) + '/' + row.id); }
      catch (error) { if (error.status !== 404) throw error; }
      if (result) {
        if (result.status === 'sending') progress(row, '已提交，正在等待确认…');
        return applyReceipt(row, result);
      }
      if (row.status === 'sending') {
        return applyReceipt(row, { status: 'uncertain', message: '发送回执暂时无法查看，请核对会话内容。' });
      }
    }
    if (row.status === 'uncertain') return;
    for (const [index, entry] of row.files.entries()) {
      if (machine() !== row.machineId) return;
      if (entry.id) continue;
      progress(row, `正在上传附件 ${index + 1}/${row.files.length}…`);
      const { id } = await upload(row.threadId, entry.file, rowAgent(row));
      entry.id = id;
      delete entry.file;
      if (!await save(row)) return;
    }
    if (machine() !== row.machineId) return;
    if (!canSend(row.threadId, rowAgent(row))) return waitForSession(row);
    if (!row.attempted) {
      row.attempted = true;
      // Claiming and cancelling the same message are serialized by IndexedDB.
      if (!await save(row)) return;
      progress(row, '正在发送，等待桌面确认…');
    }
    if (machine() !== row.machineId) return;
    const result = await api(route(row), { requestId: row.id, text: row.text,
      ...(row.draftToken ? { draftToken: row.draftToken } : {}),
      attachments: row.files.map(file => file.id), references: row.references,
      ...(row.delivery ? { delivery: row.delivery } : {}) });
    await applyReceipt(row, result);
  }

  function wake(delay = 0) {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(delay > 0), delay);
  }

  async function refresh(background) {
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
      if (navigator.onLine === false) {
        for (const row of rows.filter(row => waiting.has(row.status))) progress(row, '手机已离线，恢复连接后会继续发送。');
        return;
      }
      const blocked = new Set();
      const changed = new Set();
      for (const row of rows) {
        const target = route(row);
        if (machine() !== machineId || blocked.has(target) || (!waiting.has(row.status) && row.status !== 'uncertain')) continue;
        if (background && row.status === 'uncertain' && !(row.recheckUntil > Date.now())) continue;
        const previous = row.status;
        try { await recover(row); }
        catch (error) {
          if (error.status === 401) break;
          if (error.status === 409 && error.code === 'DESKTOP_DRAFT' && error.draft && resolveDraft) {
            row.attempted = false;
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
          } else if (waiting.has(row.status)) {
            progress(row, error.status === 429 ? '服务器正在处理其他请求，稍后自动重试。' : '连接暂时不可用，稍后自动重试。');
          }
        }
        if (row.status !== previous) changed.add(row.id);
        if (waiting.has(row.status)) blocked.add(target);
      }
      pending = rows.some(row => waiting.has(row.status) || row.status === 'uncertain' && row.recheckUntil > Date.now());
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
        remote = await api(threadRoute(agentId, threadId) + '/cancel-queued', { itemId: item.id });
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
    async retryLocal(localId, discard = false) {
      const machineId = machine();
      await store('readwrite', messages => {
        const read = messages.get(localId);
        read.onsuccess = () => {
          const row = read.result;
          if (row?.machineId !== machineId || !['failed', 'held'].includes(row.status)) return;
          if (row.status === 'failed' && !canSend(row.threadId, rowAgent(row))) return;
          messages.delete(localId);
          if (discard) return;
          messages.add({ ...row, id: requestId(), createdAt: Date.now(), attempted: false, status: 'queued',
            draftToken: undefined, message: '' });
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
