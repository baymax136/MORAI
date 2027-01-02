export function defaultConversationId(conversations, ...preferredIds) {
  const preferred = preferredIds.find(id => id && conversations.some(row => row.id === id));
  if (preferred) return preferred;
  let unread;
  for (const row of conversations) {
    if (row.running || row.status === 'running') return row.id;
    if (!row.unread && row.status !== 'unread') continue;
    if (!unread || (row.resultAt || row.updatedAt || 0) > (unread.resultAt || unread.updatedAt || 0)) unread = row;
  }
  return unread?.id ?? conversations[0]?.id;
}

// The client picker and ChatGPT list do not carry their own thread status.
// Only use activity belonging to a selectable account or conversation.
export async function defaultFromActivity(entries, lastId, getActivity, agent) {
  if (entries.length < 2) return entries[0]?.id;
  const ids = new Set(entries.map(entry => entry.id));
  if (ids.has(lastId)) return lastId;
  const rows = await getActivity();
  const candidates = agent ? rows.filter(row => row.agent === agent)
    : rows.map(row => ({ ...row, id: row.agent }));
  return defaultConversationId([...entries, ...candidates.filter(row => ids.has(row.id))]);
}
