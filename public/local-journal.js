import { cleanEvent, eventTypes, logTag, threadTag, journalLifetime, journalLimit } from './operation-log.js';

// A small per-origin ring. A storage failure must never block sending or
// displaying a reply. IndexedDB serializes writes across tabs and avoids a
// synchronous rewrite of the whole journal on the Android UI thread.
function openStore() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('morai-operation-log', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('events', { autoIncrement: true }).createIndex('at', 'at');
    req.onerror = req.onblocked = () => reject(Error('存储不可用'));
    req.onsuccess = () => resolve(req.result);
  });
}
export function createJournal(context, { clock = Date.now, open = openStore } = {}) {
  let epoch = 0;
  let db, timer, listener, persisting = Promise.resolve(), paused = false;
  const memory = [], recent = new Map();
  const setting = 'morai:operation-log:paused';
  try { paused = typeof window !== 'undefined' && localStorage.getItem(setting) === '1'; } catch {}
  function connect() {
    return db ??= open().then(database => {
      database.onclose = database.onversionchange = () => { db = undefined; database.close(); };
      return database;
    }).catch(error => { db = undefined; throw error; });
  }
  function serialize(work) {
    persisting = persisting.then(async () => {
      const database = await connect();
      return new Promise((resolve, reject) => {
        const tx = database.transaction('events', 'readwrite');
        tx.oncomplete = () => resolve(true);
        tx.onabort = tx.onerror = () => reject(tx.error);
        work(tx.objectStore('events'));
      });
    }).catch(() => { db = undefined; return false; });
    return persisting;
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!memory.length) return persisting;
    const rows = memory.splice(0), version = epoch;
    return serialize(store => {
      for (const row of rows) store.add(row);
      const range = store.index('at').openKeyCursor(IDBKeyRange.upperBound(clock() - journalLifetime));
      range.onsuccess = () => {
        const cursor = range.result;
        if (cursor) { store.delete(cursor.primaryKey); cursor.continue(); }
      };
      const count = store.count();
      count.onsuccess = () => {
        if (count.result <= journalLimit) return;
        // Keep the most recently inserted events even if the clock changed.
        const keys = store.getAllKeys(null, count.result - journalLimit);
        keys.onsuccess = () => keys.result.forEach(key => store.delete(key));
      };
    }).then(ok => {
      if (!ok && version === epoch) { memory.unshift(...rows); memory.splice(0, Math.max(0, memory.length - 300)); }
      return ok;
    });
  }
  function note(code, options = {}) {
    if (paused || !eventTypes.has(code)) return;
    const { machineId, agent, threadId } = options.context || context();
    if (!machineId) return;
    const row = cleanEvent({ code, at: clock(), host: logTag(machineId), thread: threadTag(agent, threadId),
      ref: logTag(options.id), ms: options.ms, action: options.action, status: options.status });
    if (!row) return;
    // A rejected send reaches both the API and the queue. Prefer the specific
    // cause to a second generic failure for that same attempt.
    if (row.ref && row.action === 'send') {
      const cause = [row.host, row.thread, row.ref, 'cause'].join('/');
      const age = row.at - recent.get(cause);
      if (code === 'failed' && age >= 0 && age < 3000) return;
      if (options.status >= 400 && code !== 'failed') recent.set(cause, row.at);
    }
    const key = [row.host, row.thread, row.ref, code, row.action, row.status].join('/');
    const previous = recent.get(key);
    if (previous && (options.once || (row.at >= previous && row.at - previous < 3000))) return;
    recent.set(key, row.at);
    while (recent.size > 600) recent.delete(recent.keys().next().value);
    memory.push(row);
    if (memory.length >= 50) void flush();
    else timer ??= setTimeout(flush, 450);
    listener?.();
  }
  async function read() {
    const saved = await flush();
    try {
      const database = await connect();
      const rows = await new Promise((resolve, reject) => {
        const request = database.transaction('events').objectStore('events').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return { rows: [...rows, ...memory].map(cleanEvent).filter(row => row && row.at > clock() - journalLifetime),
        temporary: saved === false };
    } catch { return { rows: memory.slice(), temporary: true }; }
  }
  return {
    note, read, flush,
    get paused() { return paused; },
    pause(value) {
      paused = value;
      try { if (value) localStorage.setItem(setting, '1'); else localStorage.removeItem(setting); } catch {}
    },
    async clear() {
      epoch++;
      memory.length = 0;
      recent.clear();
      clearTimeout(timer);
      timer = undefined;
      return serialize(store => store.clear());
    },
    subscribe(callback) { listener = callback; return () => { if (listener === callback) listener = undefined; }; }
  };
}

const operations = new Map([['send', 'send'], ['approval', 'approval'], ['answer','answer'], ['activate','chooseWindow'],
  ['send-draft','draft'], ['upload','upload'], ['interrupt','interrupt'], ['cancel-queued','cancel']]);

export function watchOperations(journal, context, problemCode) {
  const { note } = journal;
  let disconnect;
  window.addEventListener('error', e => {
    if (e.target === window && !/^ResizeObserver loop/.test(e.message)) note('pageError');
    else if (['SCRIPT', 'LINK'].includes(e.target?.tagName)) note('resource');
  }, true);
  window.addEventListener('unhandledrejection', () => note('pageError'));
  window.addEventListener('offline', () => { disconnect = context(); note('offline', { context: disconnect }); });
  window.addEventListener('online', () => {
    if (disconnect) note('online', { context: disconnect });
    disconnect = undefined;
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void journal.flush();
  });
  window.addEventListener('pagehide', () => { void journal.flush(); });
  return {
    async request(run, path, body, method) {
      const start = performance.now(), target = context();
      const route = path.match(/^\/api\/(?:agents\/([^/]+)\/)?threads\/([^/?]+)\/([^/?]+)/);
      if (route) {
        target.agent = route[1] || 'codex';
        target.threadId = route[2];
      }
      let action = method === 'POST' && route ? operations.get(route[3]) : undefined;
      if (path === '/api/control/desktop-windows') {
        if (body?.thread) { target.threadId = body.thread; target.agent = 'codex'; }
        if (body?.action === 'bind') action = body.followOnly ? 'retryWindow' : 'chooseWindow';
      }
      if (method === 'POST' && /^\/api\/configuration\/[^/]+\/thread$/.test(path)) action = 'account';
      const options = { context: target, action, id: body?.requestId };
      try {
        const data = await run();
        options.ms = performance.now() - start;
        if (options.ms > 5000 && action && !['upload', 'answer'].includes(action)) note('delay', options);
        return data;
      } catch (error) {
        if (path.startsWith('/api/activity/log') || error.name === 'AbortError' || error.cause?.name === 'AbortError') throw error;
        if (route?.[3] === 'send' && method !== 'POST' && error.status === 404) throw error; // normal check
        if (method === 'POST' || route || !error.status || error.status >= 500) {
          note(problemCode(error), { ...options, status: error.status, ms: performance.now() - start });
        }
        throw error;
      }
    },
    stream(feed, next) {
      if (!feed) return;
      const problem = next.reconnecting ? 'interrupted' : next.cdpUnavailable ? 'disconnected' :
        next.desktopPrompt ? 'modal' : next.windowClosed ? 'closed' : next.desktopSwitch ? 'switchedThread' : '';
      if (problem) {
        if (feed.lastConnection !== problem) note(problem);
        feed.lastConnection = problem;
      } else if (feed.lastConnection && next.connection === 'live' && next.canSend !== false) {
        note('restored');
        feed.lastConnection = undefined;
      }
      const last = next.turns?.at(-1);
      if (last && !next.reconnecting) {
        const stamp = last.id + ':' + last.status;
        if (feed.lastProgress && feed.lastProgress !== stamp && last.status === 'failed') {
          note('taskFailed', { id: last.promptId });
        }
        feed.lastProgress = stamp;
      }
      // An initial snapshot is history. Do not replay old quota or connection events.
      const events = next.pool?.choice?.events || [];
      if (feed.poolSeen) {
        for (const event of events.filter(e => e.at > feed.poolSeen).sort((a,b) => a.at - b.at)) {
          if (['quota', 'paused', 'attachments', 'unavailable'].includes(event.kind)) {
            note(({ quota: 'quota', unavailable: 'exhausted' })[event.kind] || 'paused');
            feed.quotaIssue = true;
          } else if (event.kind === 'continued' && feed.quotaIssue) {
            note('continued');
            feed.quotaIssue = false;
          }
        }
      }
      feed.poolSeen = Math.max(feed.poolSeen || 0, ...events.map(e => e.at || 0)) || Date.now();
    }
  };
}
