import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { exhaustedQuotaMessage } from '../public/error-text.js';

const starts = new Set(['task_started', 'turn_started']);
const finishes = new Set(['task_complete', 'task_completed', 'turn_completed']);
const stops = new Set(['turn_aborted', 'task_aborted', 'turn_cancelled']);
const cache = new Map();

function readTail(fd, size, count) {
  const buffer = Buffer.alloc(count);
  readSync(fd, buffer, 0, count, size - count);
  const lines = buffer.toString('utf8').split('\n');
  if (size > count) lines.shift();
  let latest;
  let failure;
  let resultAt = 0;
  let tokenUsage;
  for (const line of lines.reverse()) {
    if (!line.includes('"event_msg"')) continue;
    if (!tokenUsage && line.includes('"token_count"')) {
      try {
        const record = JSON.parse(line);
        const info = record.type === 'event_msg' && record.payload?.type === 'token_count' ? record.payload.info : undefined;
        if (Number.isFinite(info?.last_token_usage?.total_tokens) && Number.isFinite(info?.model_context_window)) {
          tokenUsage = { used: info.last_token_usage.total_tokens, limit: info.model_context_window };
        }
      } catch {}
    }
    if (!/"(?:task_start(?:ed)?|turn_started|task_complete(?:d)?|turn_completed|(?:task|turn)_aborted|turn_cancelled|error)"/.test(line)) continue;
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (record.type !== 'event_msg') continue;
    const payload = record.payload;
    const type = payload?.type;
    const turnId = payload?.turn_id ?? payload?.turnId;
    // A rollout can end after an error without task_complete. Match against
    // its start, never against a later user turn or a retryable stream error.
    if (!latest && type === 'error' && !payload.will_retry && !payload.willRetry) {
      const error = exhaustedQuotaMessage(payload);
      if (error && !failure) failure = { turnId, error, at: Date.parse(record.timestamp) || 0 };
    }
    if (!latest && (starts.has(type) || finishes.has(type) || stops.has(type))) {
      latest = { turnId, active: starts.has(type), interrupted: stops.has(type) };
      if (failure && starts.has(type) && (!failure.turnId || failure.turnId === turnId)) {
        latest.active = false;
        latest.error = failure.error;
        resultAt = failure.at;
      }
    }
    if (finishes.has(type)) {
      resultAt ||= Date.parse(record.timestamp) || 0;
      if (latest && tokenUsage) break;
    }
  }
  return { latest, resultAt, tokenUsage };
}

function inspect(path, previous) {
  const fd = openSync(path, 'r');
  try {
    const { size, mtimeMs } = fstatSync(fd);
    const count = Math.min(size, 384 * 1024);
    let { latest, resultAt, tokenUsage } = readTail(fd, size, count);
    if ((!latest || !tokenUsage) && size > count) {
      const expanded = readTail(fd, size, Math.min(size, 16 * 1024 * 1024));
      latest = expanded.latest ?? latest ?? previous?.latest;
      resultAt = expanded.resultAt || resultAt;
      tokenUsage ??= expanded.tokenUsage;
    }
    return { size, mtimeMs, latest, resultAt, tokenUsage };
  } finally {
    closeSync(fd);
  }
}

export function threadActivity(path) {
  if (!path) return { running: false, resultAt: 0 };
  try {
    const stat = statSync(path);
    let record = cache.get(path);
    if (!record || record.mtimeMs !== stat.mtimeMs || record.size !== stat.size) {
      const prior = record;
      record = inspect(path, prior);
      record.resultAt ||= prior?.resultAt ?? 0;
      cache.set(path, record);
    }
    return { running: record.latest?.active === true && Date.now() - record.mtimeMs < 3_600_000, resultAt: record.resultAt,
      ...(record.latest?.error ? { error: record.latest.error } : {}),
      turnId: record.latest?.turnId, interrupted: record.latest?.interrupted === true, tokenUsage: record.tokenUsage };
  } catch {
    return { running: false, resultAt: 0 };
  }
}
