import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { pathKey } from './thread-index.mjs';

// A transfer job and its portable turn/item UUIDs are new on every attempt.
// Keep a stable reference without copying native thread IDs into the archive.
export function copySource(meta, threadId) {
  if (!meta?.machineId || typeof threadId !== 'string' || !threadId) return;
  return createHash('sha256').update(JSON.stringify([meta.machineId, meta.client, meta.agent || '', threadId])).digest('hex');
}

export function copyMetadata(job, value) {
  const key = value.copySource;
  return { sourceClient: job.meta.client, sessionSync: job.sessionSync,
    copySource: typeof key === 'string' && /^[a-f0-9]{64}$/.test(key) ? key : undefined };
}

const message = item => item.kind === 'userMessage' || item.kind === 'agentMessage';
const plainFields = new Set(['id', 'turnId', 'kind', 'text', 'timestamp']);
const oldKinds = new Set(['userMessage', 'agentMessage', 'event', 'commandExecution', 'fileChange', 'tool']);

// Reproduce the pre-card export. Older tools sometimes exposed just the
// summary. Never compare a substring or drop a saved output from the old side.
function flatText(item, includeToolOutput) {
  const parts = [item.text];
  if (!message(item)) {
    if (item.label && item.label !== item.text) parts.unshift(item.label);
    parts.push(item.summary);
    if (includeToolOutput || item.kind !== 'tool') parts.push(item.output);
    for (const change of item.changes || []) parts.push(change.path);
  }
  for (const attachment of item.attachments || []) parts.push('［附件］' + attachment.name);
  return parts.filter(Boolean).join('\n');
}

function covers(previous, current, allowAppend) {
  const count = previous.turns.length;
  if (count > current.turns.length || (!allowAppend && count !== current.turns.length)) return false;
  const turns = new Map();
  for (let i = 0; i < count; i++) {
    const a = previous.turns[i], b = current.turns[i];
    if (a.status !== b.status || (a.error || '') !== (b.error || '') ||
        (a.interruptionConfirmed && !b.interruptionConfirmed)) return false;
    turns.set(b.id, a.id);
  }
  const items = count === current.turns.length ? current.items : current.items.filter(item => turns.has(item.turnId));
  if (items.length === previous.items.length && items.every(({ id, turnId, ...item }, index) => {
    const { id: oldId, turnId: oldTurn, ...old } = previous.items[index];
    return turns.get(turnId) === oldTurn && isDeepStrictEqual(item, old);
  })) return true;
  if (!previous.items.every(item => (message(item) || item.kind === 'event') &&
      Object.keys(item).every(k => plainFields.has(k)))) return false;
  let index = 0;
  for (const item of items) {
    if (!oldKinds.has(item.kind)) continue;
    const value = flatText(item, true);
    if (!value) continue;
    const old = previous.items[index++];
    if (!old || turns.get(item.turnId) !== old.turnId || old.timestamp !== item.timestamp ||
        old.kind !== (message(item) ? item.kind : 'event') ||
        (old.text !== value && old.text !== flatText(item, false))) return false;
  }
  return index === previous.items.length;
}

export function compareCopies(existing, incoming, allowAppend = true) {
  if (!existing.turns.length && !incoming.turns.length && !existing.items.length && !incoming.items.length) return 'same';
  if (!existing.items.some(message) || !incoming.items.some(message)) return 'conflict';
  const newer = covers(existing, incoming, allowAppend);
  const older = covers(incoming, existing, allowAppend);
  if (newer && older) return 'same';
  if (newer) return 'update';
  if (older) return 'keep';
  return 'conflict';
}

// Match both committed rows and earlier entries in this very transfer. An
// account index can contain the original and a previously flattened export.
export function planImports({ list, existing, create, archive, locked }) {
  const folders = new Map();
  function folder(cwd) {
    const key = pathKey(cwd);
    if (!folders.has(key)) folders.set(key, []);
    return folders.get(key);
  }
  for (const row of existing) if (row.history) folder(row.cwd).push(row);
  const changes = new Map(), histories = new Map(), ids = new Set();
  const stats = { created: 0, updated: 0, unchanged: 0, skipped: 0 };
  for (const item of list) {
    const { title, cwd, copySource, history, sessionSync } = item;
    const scope = folder(cwd);
    const linked = copySource ? scope.filter(row => row.copySource === copySource) : [];
    const candidates = linked.length ? linked : scope.filter(row => row.title === title);
    const matches = [];
    for (const row of candidates) {
      if (locked(row)) continue;
      const sameOrigin = !row.copySource || row.copySource === copySource;
      const saved = histories.get(row.id) || archive(row);
      // Never replace a different source with a longer branch. The reverse
      // is safe: a shorter re-export of this history can be ignored.
      const action = linked.length && !saved.turns.length && history.turns.length ? 'update' :
        compareCopies(saved, history, sameOrigin || history.turns.length < saved.turns.length);
      if (action !== 'conflict') matches.push({ row, action });
    }
    // Prefer an exact rich copy over any number of older text-only rows.
    const exact = matches.filter(match => match.action === 'same');
    const match = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : null;
    if (!match) {
      if (sessionSync || linked.length || matches.length ||
          candidates.some(row => locked(row) || !row.copySource || !copySource)) {
        stats.skipped++;
        continue;
      }
      const row = create(title, cwd);
      row.copySource = copySource;
      scope.push(row);
      changes.set(row.id, row);
      histories.set(row.id, history);
      ids.add(row.id);
      stats.created++;
      continue;
    }
    const { row, action } = match;
    ids.add(row.id);
    if (action === 'update') {
      row.updatedAt = Date.now();
      row.copySource = copySource || row.copySource;
      histories.set(row.id, history);
      changes.set(row.id, row);
      stats.updated++;
    } else {
      if (action === 'same' && copySource && !row.copySource) {
        row.copySource = copySource;
        changes.set(row.id, row);
      }
      stats.unchanged++;
    }
  }
  return { ids: [...ids], changes: [...changes.values()], histories, stats };
}
