import { DatabaseSync } from 'node:sqlite';

// One clock and one durable, monotonic watermark for every paired client.
export function createThreadReads(path, now = Date.now) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS reads (
      agent TEXT, thread TEXT, seen INTEGER NOT NULL, PRIMARY KEY(agent, thread)
    );
    CREATE TABLE IF NOT EXISTS reviews (
      agent TEXT, thread TEXT, rev INTEGER NOT NULL, visited INTEGER NOT NULL,
      cursor TEXT NOT NULL, accepted INTEGER NOT NULL, PRIMARY KEY(agent, thread)
    );
  `);
  const list = db.prepare('SELECT thread, seen FROM reads WHERE agent = ?');
  const get = db.prepare('SELECT rev, visited, cursor FROM reviews WHERE agent = ? AND thread = ?');
  const add = db.prepare('INSERT OR IGNORE INTO reviews VALUES (?, ?, 1, ?, ?, 0)');
  const save = db.prepare(`UPDATE reviews SET rev = rev + 1, visited = ?, cursor = ?
    WHERE agent = ? AND thread = ? AND rev = ?`);
  function checkpoint(agent, id) {
    const row = get.get(agent, id);
    return row ? { ...row, cursor: JSON.parse(row.cursor) } : { rev: 0, visited: 0, cursor: [] };
  }
  function record(agent, id, { rev, cursor } = {}) {
    if (!id || !Number.isSafeInteger(rev) || rev < 0 ||
        !Array.isArray(cursor) || !cursor.length || cursor.length > 320 ||
        !cursor.every(value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value))) return;
    // An old phone waking up must never erase a newer phone's reading position.
    const data = JSON.stringify(cursor);
    const result = rev ? save.run(now(), data, agent, id, rev) : add.run(agent, id, now(), data);
    return { saved: !!result.changes, ...checkpoint(agent, id) };
  }
  const insert = db.prepare('INSERT OR IGNORE INTO reads VALUES (?, ?, ?)');
  const advance = db.prepare(`INSERT INTO reads VALUES (?, ?, ?)
    ON CONFLICT(agent, thread) DO UPDATE SET seen = excluded.seen WHERE seen < excluded.seen`);

  function mark(agent, id, at) {
    if (!id || !Number.isSafeInteger(at) || at <= 0 || at > now()) return false;
    advance.run(agent, id, at);
    return true;
  }

  function decorate(agent, index, { overview = false, shared = [] } = {}) {
    const reads = new Map(list.all(agent).map(row => [row.thread, row.seen]));
    // The empty key is the first list load, including for threads discovered later.
    if (!reads.has('')) {
      insert.run(agent, '', now());
      return decorate(agent, index, { overview, shared });
    }
    // Older installations may have read the result under any of the aliases.
    // Adding a new account must not mark existing messages read by its later baseline.
    let baseline = reads.get('');
    for (const peer of shared) {
      if (peer === agent) continue;
      for (const { thread, seen } of list.all(peer)) {
        if (!thread) baseline = Math.min(baseline, seen);
        else if (seen > (reads.get(thread) ?? 0)) reads.set(thread, seen);
      }
    }
    const since = overview && now() - 86_400_000;
    for (const row of index.threads) {
      const receipt = reads.get(row.id) ?? 0;
      const seen = Math.max(row.nativeUnread ? 0 : baseline, receipt);
      row.unread = row.resultAt > seen && !(row.nativeRead && mark(agent, row.id, row.resultAt));
      if (overview) row.recent = !row.unread && row.resultAt > 0 && row.resultAt > since &&
        (row.resultAt > baseline || row.resultAt <= receipt);
    }
    return index;
  }
  return { decorate, mark, checkpoint, record, close: () => db.close() };
}
