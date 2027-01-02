import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

function loadPins(path) {
  const pins = new Map();
  if (!path) return pins;
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    // Older files contain just an array of locally pinned IDs.
    const pinned = Array.isArray(value) ? value : value?.pinned;
    if (Array.isArray(pinned)) for (const id of pinned) if (typeof id === 'string') pins.set(id, true);
    if (Array.isArray(value?.unpinned)) for (const id of value.unpinned) if (typeof id === 'string') pins.set(id, false);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return pins;
}

export function loadPinnedThreads(path) {
  return [...loadPins(path)].filter(([, pinned]) => pinned).map(([id]) => id);
}

// Apply explicit MORAI choices last, including to rows discovered only via CDP.
export function applyThreadPins(index, path) {
  const pins = loadPins(path);
  if (!pins.size) return index;
  const threads = index.threads.map(row => pins.has(row.id) ? { ...row, pinned: pins.get(row.id) } : row);
  threads.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return { ...index, threads };
}

export function setPinnedThread(path, id, pinned) {
  return setThreadPinOverride(path, id, pinned ? true : undefined);
}

export function setThreadPinOverride(path, id, value) {
  const pins = loadPins(path);
  if (value === undefined) pins.delete(id);
  else pins.set(id, value);
  const pinned = [];
  const unpinned = [];
  for (const [key, enabled] of pins) (enabled ? pinned : unpinned).push(key);
  const data = unpinned.length ? { pinned, unpinned } : pinned;
  mkdirSync(dirname(path), { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
  return pinned;
}
