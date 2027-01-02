import { sharePolicy, shareTitle } from '../lib/share-policy.mjs';

// One node owns each link. Other nodes read and update its state through
// the shared store. A disconnected host retains its grants until expiry.
export function createShareManager({ store, node, hosts, connections, sendJson, closeConnection, logger }) {
  let policy = sharePolicy();
  const traffic = new Map();
  const queues = new Map();
  const alive = host => hosts.get(host.hostId) === host;
  function permitted(host, id) {
    const item = host.shares.get(id);
    return alive(host) && item?.state === 'active' && item.expiresAt > Date.now();
  }
  function apply(host, states, force = false) {
    if (!alive(host)) return;
    const updates = [];
    for (const { id, state } of states) {
      const item = host.shares.get(id);
      if (!item || !force && state === item.state) continue;
      item.state = state;
      updates.push({ id, state });
    }
    for (const cid of host.clients) {
      const conn = connections.get(cid);
      if (conn?.shareId && !permitted(host, conn.shareId)) closeConnection(cid, 'SHARE_CLOSED');
    }
    if (updates.length) sendJson(host.ws, { type: 'host.shareStates', states: updates });
  }

  function advertise(host, message) {
    if (!host.managedShares || !Array.isArray(message)) return;
    const links = [];
    for (const item of message.slice(0, 16)) {
      if (typeof item?.id !== 'string' || !/^[\w-]{32}$/.test(item.id) ||
          !Number.isSafeInteger(item.expiresAt) || !Number.isSafeInteger(item.createdAt) ||
          item.expiresAt <= item.createdAt || item.expiresAt > 8640000000000000 ||
          !['chat','html','site','audio','video'].includes(item.kind)) continue;
      try {
        if (!item.title || item.title !== shareTitle(item.title, item.kind)) continue;
        links.push(item);
      } catch {}
    }
    const work = (queues.get(host.hostId) || Promise.resolve()).then(async () => {
      if (!alive(host)) return;
      const states = store ? await store.register(host, node, links, policy) :
        links.map(({ id, title }) => ({ id, state: policy.matches(title) ? 'disabled' : 'active' }));
      if (!alive(host)) return;
      host.shares = new Map(links.map(({ id, expiresAt }) => [id, { expiresAt }]));
      apply(host, states, true);
    }).catch(() => {
      host.shares.clear();
      apply(host, []);
      host.ws.close(1011, 'SHARE_SYNC_FAILED');
    }).finally(() => {
      if (queues.get(host.hostId) === work) queues.delete(host.hostId);
    });
    queues.set(host.hostId, work);
  }

  async function allowed(host, id) {
    try {
      await queues.get(host.hostId);
      if (!permitted(host, id)) return false;
      return !store || (await store.states([id]))[0]?.state === 'active' && permitted(host, id);
    } catch { return false; }
  }

  async function opened(conn) {
    if (!permitted(conn.host, conn.shareId)) return false;
    if (!store) return true;
    try {
      if (!await store.opened(conn.shareId, conn.visitorId)) return false;
      if (!permitted(conn.host, conn.shareId) || !connections.has(conn.connectionId)) return false;
      if (!traffic.has(conn.shareId)) traffic.set(conn.shareId, { up: 0, down: 0, at: Date.now() });
      return true;
    } catch { return false; }
  }

  function forward(conn, direction, length) {
    if (!conn.shareId) return true;
    if (!permitted(conn.host, conn.shareId)) {
      closeConnection(conn.connectionId, 'SHARE_CLOSED');
      return false;
    }
    const entry = traffic.get(conn.shareId);
    if (entry) entry[direction] += length;
    return true;
  }

  let flushing;
  function flush() {
    if (!store || !traffic.size) return;
    if (flushing) return flushing;
    const online = new Map();
    for (const conn of connections.values()) {
      if (conn.shareId && conn.state === 'active') online.set(conn.shareId, (online.get(conn.shareId) || 0) + 1);
    }
    const now = Date.now();
    flushing = Promise.all([...traffic].map(async ([id, entry]) => {
      const { up, down, at } = entry;
      const count = online.get(id) || 0;
      const bps = Math.round((up + down) * 8000 / Math.max(now - at, 1000));
      await store.sample(id, up, down, count, bps, now);
      entry.up -= up;
      entry.down -= down;
      entry.at = now;
      if (!count && !entry.up && !entry.down && ![...connections.values()].some(conn => conn.shareId === id)) traffic.delete(id);
    })).finally(() => { flushing = undefined; });
    return flushing;
  }

  function syncPolicy(words) {
    if (JSON.stringify(words) === JSON.stringify(policy.words)) return;
    policy = sharePolicy(words);
    for (const host of hosts.values()) {
      if (host.managedShares) sendJson(host.ws, { type: 'host.sharePolicy', words: policy.words });
    }
  }

  async function refresh() {
    if (!store || !hosts.size) return;
    syncPolicy(await store.words());
    const entries = new Map();
    for (const host of hosts.values()) {
      for (const id of host.shares.keys()) entries.set(id, host);
    }
    const ids = [...entries.keys()];
    for (let offset = 0; offset < ids.length; offset += 500) {
      const grouped = new Map();
      for (const state of await store.states(ids.slice(offset, offset + 500))) {
        const host = entries.get(state.id);
        if (!grouped.has(host)) grouped.set(host, []);
        grouped.get(host).push(state);
      }
      for (const [host, states] of grouped) apply(host, states);
    }
  }

  let polling;
  const timer = setInterval(() => {
    if (polling) return;
    polling = Promise.all([refresh(), flush()]).catch(() => {
      logger.warn?.('分享状态同步暂时不可用，暂停访客隧道。');
      for (const conn of connections.values()) if (conn.shareId) closeConnection(conn.connectionId, 'SHARE_CLOSED');
    }).finally(() => { polling = undefined; });
  }, 2000).unref();
  return {
    advertise, allowed, opened, forward, flush, syncPolicy,
    async words() {
      if (store) syncPolicy(await store.words());
      return policy.words;
    },
    update(state) {
      for (const host of hosts.values()) if (host.shares.has(state.id)) apply(host, [state]);
    },
    async close() {
      clearInterval(timer);
      await polling;
      await Promise.all(queues.values());
      await flush();
    }
  };
}
