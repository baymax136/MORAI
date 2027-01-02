// A shared account uses the client's primary workspace. Isolated accounts
// keep their own thread IDs, even when the workspace and title are identical.
export function sharedThreadAccounts(profiles = []) {
  const groups = new Map();
  for (const { id, client = id, workspaceMode, isDefaultAccount } of profiles) {
    const primary = id === client || isDefaultAccount === true;
    if (!primary && workspaceMode !== 'shared') continue;
    if (!groups.has(client)) groups.set(client, []);
    const ids = groups.get(client);
    if (primary) ids.unshift(id);
    else ids.push(id);
  }
  const peers = new Map();
  for (const ids of groups.values()) {
    if (ids.length > 1) for (const id of ids) peers.set(id, ids);
  }
  return peers;
}

const priority = { approval: 4, question: 4, attention: 3, running: 2, unread: 1, complete: 1 };
function prefer(row, other) {
  // Prefer the account that can act on a request, then the live session
  // over a copy of the running state discovered in the shared log.
  return priority[row.status] - priority[other.status] ||
    Number(!!row.activeHere) - Number(!!other.activeHere) ||
    (row.resultAt || 0) - (other.resultAt || 0) ||
    Number(row.status === 'complete') - Number(other.status === 'complete') ||
    (row.updatedAt || 0) - (other.updatedAt || 0);
}

// Run once per computer, before both notifications and badge counts. Keep
// the winning row under its real account so existing deep links still work.
export function mergeSharedActivity(agents, peers) {
  if (!peers.size) return agents;
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const keep = new Set();
  for (const ids of new Set(peers.values())) {
    const winners = new Map();
    // Native Codex pools share their thread ID. Break otherwise equal ties
    // in favor of the pool so a tap returns to the routed conversation.
    for (const id of [...ids].sort((a, b) => Number(b.endsWith('-pool')) - Number(a.endsWith('-pool')))) {
      const agent = byId.get(id);
      if (!agent) continue;
      for (const row of [...agent.threads, ...(agent.recent || [])]) {
        const previous = winners.get(row.id);
        if (!previous || prefer(row, previous) > 0) winners.set(row.id, row);
      }
    }
    for (const row of winners.values()) keep.add(row);
  }
  return agents.map(agent => peers.has(agent.id) ? {
    ...agent, threads: agent.threads.filter(row => keep.has(row)),
    recent: (agent.recent || []).filter(row => keep.has(row))
  } : agent);
}
