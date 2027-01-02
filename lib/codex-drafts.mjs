// Plain text shared by authorized MORAI terminals. Keep it out of transcript
// snapshots, history readers, pet streams, logs and persistent storage.
export function createCodexDrafts({ now = Date.now, limit = 512 } = {}) {
  const drafts = new Map();
  const readers = new Map();
  const empty = { revision: 0, text: '' };
  const lifetime = 24 * 60 * 60_000;
  let revision = now() * 1000;

  function forget(id) {
    clearTimeout(drafts.get(id)?.timer);
    drafts.delete(id);
  }

  function read(id) {
    const entry = drafts.get(id);
    if (entry && now() - entry.at < lifetime) return entry.value;
    if (entry) forget(id);
    return empty;
  }

  function subscribe(id, response, authorized) {
    if (!readers.has(response)) response.once('close', () => readers.delete(response));
    readers.set(response, { id, authorized });
    return read(id);
  }

  function publish(response, entry) {
    if (readers.get(response) !== entry || response.writableEnded || response.destroyed) return;
    if (!entry.authorized()) return;
    if (response.writableNeedDrain) {
      if (!entry.waiting) response.once('drain', () => {
        entry.waiting = false;
        publish(response, entry);
      });
      entry.waiting = true;
      return;
    }
    response.write('event: draft\ndata: ' + JSON.stringify(read(entry.id)) + '\n\n');
  }

  function update(id, origin, { base, text }) {
    if (!Number.isSafeInteger(base) || base < 0 || typeof text !== 'string' || text.length > 6000) {
      throw Object.assign(Error('草稿内容或版本无效。'), { status: 400 });
    }
    const current = read(id);
    if (current.text === text) return current;
    if (current.revision !== base) return { ...current, conflict: true };
    const value = { revision: ++revision, text };
    forget(id);
    const timer = setTimeout(() => forget(id), lifetime).unref();
    drafts.set(id, { value, at: now(), timer });
    if (drafts.size > limit) forget(drafts.keys().next().value);
    for (const [response, entry] of readers) {
      if (entry.id === id && response !== origin) publish(response, entry);
    }
    return value;
  }

  return { subscribe, update };
}
