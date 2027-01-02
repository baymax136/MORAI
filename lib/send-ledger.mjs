import { cleanEvent, eventTypes, journalLifetime, journalLimit, logTag } from '../public/operation-log.js';
import { DatabaseSync } from 'node:sqlite';
import { exhaustedQuotaMessage, localizeError } from '../public/error-text.js';

export const sendRequestId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export function openSendLedger(path, now = Date.now) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS operation_log (
      seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, code TEXT NOT NULL,
      thread TEXT NOT NULL, ref TEXT NOT NULL, action TEXT, status INTEGER, ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS operation_log_at ON operation_log(at);
    CREATE TABLE IF NOT EXISTS send_requests (
      thread_id TEXT NOT NULL,
      request_id TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      status TEXT NOT NULL,
      message TEXT,
      cdp_confirmation TEXT,
      updated_at INTEGER NOT NULL
    );
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('PRAGMA table_info(send_requests)').all().some(column => column.name === 'cdp_confirmation')) {
      db.exec('ALTER TABLE send_requests ADD COLUMN cdp_confirmation TEXT');
    }
    db.exec('COMMIT');
  } catch (error) { db.close(); throw error; }
  const lookup = db.prepare('SELECT * FROM send_requests WHERE request_id = ?');
  const firstConfirmed = db.prepare("SELECT MIN(updated_at) AS at FROM send_requests WHERE thread_id = ? AND status = 'confirmed'");
  const insert = db.prepare(`INSERT OR IGNORE INTO send_requests
    (thread_id, request_id, fingerprint, status, updated_at) VALUES (?, ?, ?, 'sending', ?)`);
  const update = db.prepare(`UPDATE send_requests SET status = ?, message = ?, updated_at = ?
    WHERE thread_id = ? AND request_id = ? AND (status = 'sending' OR (status = 'uncertain' AND ? = 'confirmed'))`);
  const remember = db.prepare("UPDATE send_requests SET cdp_confirmation = ? WHERE thread_id = ? AND request_id = ? AND status = 'sending'");
  const cancel = db.prepare(`UPDATE send_requests SET status = 'cancelled', updated_at = ?
    WHERE thread_id = ? AND request_id = ? AND status IN ('sending', 'confirmed', 'uncertain', 'deferred')`);
  const move = db.prepare(`UPDATE send_requests SET status = ?, updated_at = ?
    WHERE thread_id = ? AND request_id = ? AND status = ?`);

  const append = db.prepare('INSERT INTO operation_log(at, code, thread, ref, action, status, ms) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const trim = db.prepare('DELETE FROM operation_log WHERE seq <= ?');
  const expire = db.prepare('DELETE FROM operation_log WHERE at <= ?');
  // Filter before LIMIT so routine events from older builds cannot hide an issue.
  const codes = [...eventTypes.keys()];
  const base = 'SELECT at, code, thread, ref, action, status, ms FROM operation_log WHERE at > ? AND code IN (' +
    codes.map(() => '?').join(',') + ')';
  const list = db.prepare(base + ' ORDER BY seq DESC LIMIT 400');
  const byThread = db.prepare(base + ' AND thread = ? ORDER BY seq DESC LIMIT 400');
  const unresolved = db.prepare("SELECT 1 FROM send_requests WHERE request_id = ? AND status = 'uncertain'");
  let expires = 0;
  function record(code, threadId, id, details = {}) {
    if (!eventTypes.has(code)) return;
    // Diagnostics must never change whether an operation succeeds.
    try {
      const at = now();
      const row = cleanEvent({ at, code, thread: logTag(threadId), ref: logTag(id),
        action: details.action, status: details.status, ms: details.ms });
      if (!row) return;
      const seq = append.run(at, code, row.thread, row.ref, row.action ?? null, row.status ?? null, row.ms ?? null).lastInsertRowid;
      if (seq > journalLimit) trim.run(seq - journalLimit);
      if (at >= expires) { expire.run(at - journalLifetime); expires = at + 3600000; }
    } catch {}
  }
  function events(thread = '') {
    const since = now() - journalLifetime;
    expire.run(since);
    const rows = thread ? byThread.all(since, ...codes, thread) : list.all(since, ...codes);
    return rows.map(cleanEvent).filter(Boolean);
  }

  function lookupResult(threadId, id, fingerprint) {
    const row = lookup.get(id);
    if (!row) return;
    if (fingerprint && (row.thread_id !== threadId || row.fingerprint !== fingerprint)) {
      throw Object.assign(new Error('这次发送已绑定原会话和内容，请查看原会话的发送记录。'), { status: 409 });
    }
    if (row.thread_id !== threadId) return;
    if (row.status === 'windowRejected') return { requestId: id, status: 'failed', repairWindow: true, message: row.message };
    // Older clients expect confirmed as soon as the desktop accepts a queue
    // entry. New clients continue following it until actual submission.
    if (row.status === 'deferred') return { requestId: id, status: 'confirmed', stage: 'deferred', message: '电脑已接收，等待当前回复完成' };
    if (row.status === 'sending' && now() - row.updated_at >= 60_000) {
      return { requestId: id, status: 'uncertain', message: '上次发送的结果尚未确认，请查看会话记录。' };
    }
    return { requestId: id, status: row.status, ...(row.message ? { message: row.message } : {}) };
  }

  function finish(threadId, id, status, message = null, details = {}) {
    const recovered = status === 'confirmed' && unresolved.get(id);
    if (update.run(status, message, now(), threadId, id, status).changes) {
      if (status !== 'confirmed' || recovered) {
        const code = recovered ? 'recovered' : status === 'windowRejected' ? 'conflict' : status;
        record(code, threadId, id, { action: 'send', ...details });
      }
    }
  }

  return {
    lookup: lookupResult, record, events,
    defer(threadId, id) { if (id) move.run('deferred', now(), threadId, id, 'sending'); },
    dispatch(threadId, id) { if (id) move.run('sending', now(), threadId, id, 'deferred'); },
    cancelQueued(threadId, id) {
      // Keep the request ID reserved so that a retry after a dropped connection cannot resend it.
      cancel.run(now(), threadId, id);
    },
    firstConfirmedAt: threadId => firstConfirmed.get(threadId).at,
    rememberCdp(threadId, id, submitted) {
      remember.run(JSON.stringify(submitted), threadId, id);
    },
    cdpConfirmation(threadId, id) {
      const row = lookup.get(id);
      if (row?.thread_id === threadId) return {
        updatedAt: row.updated_at, fingerprint: row.fingerprint,
        submitted: row.cdp_confirmation ? JSON.parse(row.cdp_confirmation) : undefined
      };
    },
    begin(threadId, id, fingerprint) {
      const accepted = insert.run(threadId, id, fingerprint, now()).changes === 1;
      return { accepted, result: lookupResult(threadId, id, fingerprint) };
    },
    finish,
    finishError(threadId, id, error) {
      const quota = !error?.willRetry && !error?.data?.willRetry &&
        (exhaustedQuotaMessage(error) || exhaustedQuotaMessage(error?.data));
      const status = error?.beforeSend && error.code === 'WINDOW_BINDING_CHANGED' ? 'windowRejected' :
        quota || error?.beforeSend || error?.status === 400 ? 'failed' : 'uncertain';
      finish(threadId, id, status, (quota || localizeError(error, '发送结果尚未确认。')).slice(0, 350), { status: error?.status });
    },
    close: () => db.close()
  };
}
