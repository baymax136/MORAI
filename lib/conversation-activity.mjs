import { createHash } from 'node:crypto';
import { mergeSharedActivity, sharedThreadAccounts } from '../public/activity-threads.js';
import { pendingQuestions } from './questions.mjs';
import { pendingApprovals, questionGroups } from './transcript.mjs';

// An approval can immediately be followed by another on the same thread.
// Expose a change marker only. Request IDs can include client-specific data.
export function pendingRequest(pending, id) {
  if (id == null) return { pending };
  return { pending, requestKey: createHash('sha256').update(String(id)).digest('hex').slice(0, 20) };
}

export function pendingAction(view) {
  if (view?.approvals?.length) return pendingRequest('approval', view.approvals[0].id);
  if (view?.questions?.length) return pendingRequest('question', view.questions[0].key);
  if (view?.desktopPrompt || view?.otherRequests > 0) return { pending: 'attention' };
}

export function codexPendingAction(state, track) {
  const desktop = pendingAction(track?.cdpView);
  if (desktop) return desktop;
  if (state) {
    const approvals = pendingApprovals(state, true);
    const approval = approvals.find(req => !track?.decided?.has(req.id));
    if (approval) return pendingRequest('approval', approval.id);
    const groups = questionGroups(state, true);
    const question = groups.find(group => !track?.answered?.has(group.key));
    if (question) return pendingRequest('question', question.requestId ?? question.key);
    if (state.requests?.length > approvals.length + groups.filter(group => group.requestId !== undefined).length) return { pending: 'attention' };
  }
  if (track?.desktopRequests) return { pending: 'attention' };
  if (track?.savedHistory) {
    const group = pendingQuestions({ id: track.id }, track.savedHistory.turns ?? [], false).find(group => !track.answered?.has(group.key));
    if (group) return pendingRequest('question', group.key);
  }
}

// Window-only clients have no stored completion time. Only a confirmed transition
// on the same conversation counts. Losing sight of a window is not a completion.
export function createReplyTracker(onChange, workResultAt) {
  const entries = new Map();
  return {
    observe(id, running, title, work) {
      const last = entries.get(id);
      const localWork = work ?? last?.work;
      // A local Work view can disappear and reopen long after completion.
      // Its read receipt must name the saved turn, not the time of this poll.
      const nativeAt = localWork && !running ? workResultAt?.(id) : undefined;
      if (!last && !running && !nativeAt) return 0;
      const resultAt = nativeAt ?? (last?.running && !running ? Date.now() : last?.resultAt || 0);
      entries.delete(id);
      entries.set(id, { id, title: title || last?.title, running, resultAt, ...(localWork && { work: true }) });
      if (entries.size > 500) entries.delete(entries.keys().next().value);
      if (last?.running !== running || resultAt !== last?.resultAt || !!localWork !== !!last?.work) onChange?.();
      return resultAt;
    },
    resultAt: id => entries.get(id)?.resultAt || 0,
    isWorkResult(id, at) {
      const entry = entries.get(id);
      // A window-only timestamp is not evidence that a local turn was read.
      return entry?.work === true && entry.resultAt === at && workResultAt?.(id) === at;
    },
    forget(id) {
      if (entries.delete(id)) onChange?.();
    },
    visible(ids) {
      return [...entries.values()].filter(row => !row.running || ids.has(row.id)).map(row => ({ ...row }));
    }
  };
}

// One scan per permission scope, regardless of how many phones are connected.
// Desktop windows and on-disk sessions can change without a live thread stream.
export function createActivityFeed(read, { scanMs = 3000, heartbeatMs = 12000 } = {}) {
  const groups = new Map();
  function schedule(group, delay) {
    if (!group.clients.size) return;
    if (group.reading) {
      group.dirty = true;
      return;
    }
    const at = Date.now() + delay;
    if (group.timer && group.next <= at) return;
    clearTimeout(group.timer);
    group.next = at;
    group.timer = setTimeout(() => void scan(group), delay);
  }

  async function scan(group) {
    group.timer = null;
    group.reading = true;
    try {
      const data = await read(group.includeChatgpt);
      const signature = JSON.stringify([data.machine, data.agents]);
      let payload;
      for (const client of group.clients) {
        if (client.last === signature) continue;
        payload ??= JSON.stringify(data);
        client.send(payload);
        client.last = signature;
      }
    } catch {
      for (const client of group.clients) client.close();
    } finally {
      group.reading = false;
      schedule(group, group.dirty ? 150 : scanMs);
      group.dirty = false;
    }
  }

  function subscribe(includeChatgpt, { allowed, send, close }) {
    let group = groups.get(includeChatgpt);
    if (!group) {
      group = { includeChatgpt, clients: new Set() };
      groups.set(includeChatgpt, group);
      // A null frame is a heartbeat, never an empty summary.
      group.heartbeat = setInterval(() => {
        for (const client of group.clients) client.send('null');
      }, heartbeatMs);
    }
    const client = {
      send(payload) {
        if (!allowed()) return client.close();
        try { send(payload); } catch { client.close(); }
      },
      close() {
        unsubscribe();
        close();
      }
    };
    function unsubscribe() {
      if (!group.clients.delete(client) || group.clients.size) return;
      clearTimeout(group.timer);
      clearInterval(group.heartbeat);
      groups.delete(includeChatgpt);
    }
    group.clients.add(client);
    if (!group.reading) schedule(group, 0);
    return unsubscribe;
  }

  return {
    subscribe,
    changed() {
      for (const group of groups.values()) schedule(group, 150);
    },
    close() {
      for (const group of groups.values()) for (const client of group.clients) client.close();
    }
  };
}

// Work exposes local Codex threads through the ChatGPT sidebar. Collapse only
// proven Work rows on this host, before computing receipts or emitting events.
// Never merge Instant/browser chats or use similar names and timestamps.
function foldDesktopWork(indexes, peers) {
  const chat = indexes.find(index => index.id === 'chatgpt');
  if (!chat?.threads.some(row => row.work === true)) return;
  const local = new Map();
  for (const account of peers.get('codex') ?? ['codex']) {
    const source = indexes.find(index => index.id === account);
    for (const row of source?.threads ?? []) if (!local.has(row.id)) local.set(row.id, row);
  }
  chat.threads = chat.threads.filter(row => {
    const native = row.work === true && local.get(row.id);
    if (!native) return true;
    native.running ||= row.running;
    native.resultAt ||= row.resultAt;
    return false;
  });
}

// A pool thread and its current native session have different IDs. Move the
// native status to the pool before computing read receipts and badge counts.
// A shared workspace may also expose that session through another account.
function foldPoolSessions(indexes, peers) {
  const bindings = new Map();
  for (const { threads } of indexes) {
    for (const row of threads) {
      if (!row.binding) continue;
      const { accountId, nativeId } = row.binding;
      for (const id of peers.get(accountId) || [accountId]) {
        if (!bindings.has(id)) bindings.set(id, new Map());
        bindings.get(id).set(nativeId, row);
      }
    }
  }
  for (const index of indexes) {
    const aliases = bindings.get(index.id);
    if (!aliases) continue;
    index.threads = index.threads.filter(row => {
      const pool = aliases.get(row.id);
      if (!pool) return true;
      pool.running ||= row.running;
      pool.activeHere ||= row.activeHere;
      pool.restartSafe ||= row.restartSafe;
      pool.resultAt = Math.max(pool.resultAt || 0, row.resultAt || 0);
      pool.updatedAt = Math.max(pool.updatedAt || 0, row.updatedAt || 0);
      if (row.pending && (!pool.pending || pool.pending === 'attention')) {
        pool.pending = row.pending;
        pool.requestKey = row.requestKey;
      }
      return false;
    });
  }
}

// Reuse the same indexes and read receipts as the sidebar. Never open or
// activate threads to discover their status, or serialize their transcripts.
export function createConversationActivity({ machine, sources, reads, timeout = 4500 }) {
  const loading = new WeakMap();
  async function inspect(source) {
    const { id, label } = source;
    let timer;
    try {
      if (!loading.has(source)) {
        const task = Promise.resolve().then(() => source.listThreads({ overview: true, activityOnly: true }))
          .finally(() => loading.delete(source));
        loading.set(source, task);
      }
      const index = await Promise.race([loading.get(source), new Promise((_, reject) => {
        timer = setTimeout(reject, timeout);
      })]);
      return { id, label, threads: index.threads.map(row => ({ ...row })), unavailable: index.unavailable };
    } catch {
      return { id, label, threads: [], unavailable: true };
    } finally {
      clearTimeout(timer);
    }
  }
  function summarize(index, peers) {
    const { id, label } = index;
    try {
      const threads = [];
      const recent = [];
      for (const row of reads.decorate(id, index, { overview: true, shared: peers.get(id) }).threads) {
        const status = row.pending || (row.running ? 'running' : row.unread ? 'unread' : row.recent ? 'complete' : '');
        if (!status) continue;
        (status === 'complete' ? recent : threads).push({ id: row.id, title: row.title?.slice(0, 300),
          workspace: row.workspace?.slice(0, 120), status,
          ...(status === 'attention' && row.review === 'handoff' && { review: 'handoff' }),
          ...(row.activeHere && status === 'running' ? { activeHere: true } : {}),
          ...(row.restartSafe && status === 'running' ? { restartSafe: true } : {}),
          ...(row.requestKey ? { requestKey: row.requestKey } : {}),
          updatedAt: row.updatedAt || row.resultAt || 0, resultAt: row.resultAt || 0 });
      }
      recent.sort((a, b) => b.resultAt - a.resultAt);
      return { id, label, threads, recent: recent.slice(0, 20), ...(index.unavailable ? { unavailable: true } : {}) };
    } catch {
      return { id, label, threads: [], unavailable: true };
    }
  }
  return async includeChatgpt => {
    const at = Date.now();
    const providers = sources(includeChatgpt);
    const peers = sharedThreadAccounts(providers);
    const indexes = await Promise.all(providers.map(inspect));
    foldDesktopWork(indexes, peers);
    foldPoolSessions(indexes, peers);
    const agents = indexes.map(index => summarize(index, peers));
    return {
      at, events: true, machine: { id: machine.id, name: machine.name, platform: machine.platform },
      agents: mergeSharedActivity(agents, peers)
    };
  };
}
