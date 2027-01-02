import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';

const invalid = message => Object.assign(new Error(message), { status: 409 });
const lifetime = 30 * 24 * 3600_000;

// Only successful, already registered imports become receipts. The transport
// keys, file list, conversation data and retry credentials stay out of this file.
export function createCopyReceipts(dataDir, machineId) {
  const file = dataDir && join(dataDir, 'workspace-copy-receipts.json');
  const recent = new Map();
  function valid(receipt) {
    return receipt?.machineId === machineId && receipt.result?.ok && receipt.result.dest &&
      receipt.peerId && receipt.at > Date.now() - lifetime;
  }
  if (file && existsSync(file)) {
    try {
      const rows = JSON.parse(readFileSync(file, 'utf8'));
      for (const row of rows.slice(-160)) if (valid(row)) recent.set(row.id, row);
    } catch { /* A damaged cache must not block new transfers. */ }
  }

  function record(job, result) {
    if (!job.peerId || !result?.ok || !result.dest) return;
    const { dest, label, ids, agent, client, targetClient, syncMode, files, bytes, wireBytes, transport, warning } = result;
    const receipt = {
      at: Date.now(), machineId, id: job.id, peerId: job.peerId,
      result: { ok: true, dest, label, ids: ids || [], agent, client, targetClient, syncMode, files, bytes, wireBytes, transport, warning }
    };
    recent.set(job.id, receipt);
    for (const [id, row] of recent) if (!valid(row)) recent.delete(id);
    while (recent.size > 160) recent.delete(recent.keys().next().value);
    if (!file) return;
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(temp, JSON.stringify([...recent.values()]), { mode: 0o600 });
      renameSync(temp, file);
    } catch {
      // Import already succeeded. Retain the in-memory receipt if the disk is full.
      try { rmSync(temp, { force: true }); } catch { /* best effort */ }
    }
  }
  function find(id, peerId) {
    const row = recent.get(id);
    return valid(row) && row.peerId === peerId ? row.result : null;
  }
  return { record, find };
}

// Pre-recovery versions have no paired job IDs. Only adopt a copy after
// checking both the selected files and the receiver's actual imported history.
// UUIDs change during import, so compare positions and visible data instead.
export function conversationDigest(title, folder, history) {
  const indexes = new Map(history.turns.map((turn, i) => [turn.id, i]));
  const normalized = [
    String(title || '接收的会话').slice(0, 80), folder || '',
    history.turns.map(t => t.interruptionConfirmed ? [t.status, t.error || '', true] : [t.status, t.error || '']),
    history.items.map(({ id, turnId, kind, text, timestamp, ...card }) => {
      // Preserve the old digest for plain messages, regardless of field order.
      const row = [indexes.get(turnId), kind, text, timestamp];
      if (Object.keys(card).length) row.push(card);
      return row;
    })
  ];
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export async function fileDigest(root, entries, safePath) {
  const ordered = [...entries].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const hashes = new Array(ordered.length);
  let next = 0;
  async function worker() {
    while (next < ordered.length) {
      const index = next++;
      const item = ordered[index];
      if (item.kind === 'dir') continue;
      const path = safePath(root, item.name);
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size !== item.size || stat.mtimeMs !== item.mtime || await realpath(path) !== path) {
        throw invalid('核对期间文件发生变化，请重新检查。');
      }
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path, { highWaterMark: 512 * 1024 })) hash.update(chunk);
      if ((await lstat(path)).mtimeMs !== item.mtime) throw invalid('核对期间文件发生变化，请重新检查。');
      hashes[index] = hash.digest('hex');
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  const digest = createHash('sha256');
  for (const [i, item] of ordered.entries()) digest.update(JSON.stringify([item.name, item.kind, item.size, hashes[i]]));
  return digest.digest('hex');
}
