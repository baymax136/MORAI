import { DatabaseSync } from 'node:sqlite';
import { exhaustedQuotaMessage, localizeError } from '../public/error-text.js';

export const sendRequestId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export function openSendLedger(path, now = Date.now) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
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
    WHERE thread_id = ? AND request_id = ? AND status IN ('sending', 'confirmed', 'uncertain')`);

  function lookupResult(threadId, id, fingerprint) {
    const row = lookup.get(id);
    if (!row) return;
    if (fingerprint && (row.thread_id !== threadId || row.fingerprint !== fingerprint)) {
      throw Object.assign(new Error('这次发送已绑定原会话和内容，请查看原会话的发送记录。'), { status: 409 });
    }
    if (row.thread_id !== threadId) return;
    if (row.status === 'sending' && now() - row.updated_at > 120_000) {
      return { requestId: id, status: 'uncertain', message: '上次发送的结果尚未确认，请查看会话记录。' };
    }
    return { requestId: id, status: row.status, ...(row.message ? { message: row.message } : {}) };
  }

  function finish(threadId, id, status, message = null) {
    update.run(status, message, now(), threadId, id, status);
  }

  return {
    lookup: lookupResult,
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
      const status = quota || error?.beforeSend || error?.status === 400 ? 'failed' : 'uncertain';
      finish(threadId, id, status, (quota || localizeError(error, '发送结果尚未确认。')).slice(0, 350));
    },
    close: () => db.close()
  };
}
