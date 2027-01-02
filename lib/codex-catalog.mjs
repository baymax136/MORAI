import { closeSync, openSync, readSync } from 'node:fs';
import { threadActivity } from './thread-activity.mjs';

function agentSource(source) {
  if (source === 'subagent') return {};
  if (!source?.startsWith('{')) return;
  try { return JSON.parse(source).subagent; } catch {}
}

export function isSubagent(row) {
  return Boolean(row.attached_thread_parent_id || row.spawnParent || agentSource(row.source));
}

// Some system agents only record their parent in the first rollout event.
function rolloutParent(path) {
  if (!path) return;
  let fd;
  try {
    fd = openSync(path, 'r');
    const buffer = Buffer.allocUnsafe(256 * 1024);
    const chunk = buffer.subarray(0, readSync(fd, buffer));
    const end = chunk.indexOf(10);
    const event = JSON.parse(chunk.toString('utf8', 0, end < 0 ? chunk.length : end));
    if (event.type === 'session_meta') return event.payload?.parent_thread_id;
  } catch { /* Removed or incomplete rollouts have no recoverable parent. */ }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function prepareCodexCatalog(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name));
  const optional = name => columns.has(name) ? 't.' + name : 'NULL AS ' + name;
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  const edges = tables.has('thread_spawn_edges');
  const receipts = tables.has('thread_read_receipts');
  const from = `FROM threads t
    ${edges ? 'LEFT JOIN thread_spawn_edges e ON e.child_thread_id = t.id' : ''}
    WHERE t.archived = 0`;
  const relation = `t.source, ${optional('attached_thread_parent_id')},
    ${edges ? 'e.parent_thread_id' : 'NULL'} AS spawnParent`;
  const findThread = db.prepare(`
    SELECT t.id, t.name, t.title, t.first_user_message, t.cwd, t.rollout_path, ${optional('created_at_ms')}
    FROM threads t WHERE t.id = ? AND t.archived = 0`);
  const listThreads = db.prepare(`
    SELECT t.id, t.name, t.title, t.first_user_message, t.cwd, t.project_id, t.is_pinned, t.rollout_path,
      ${relation}, COALESCE(t.recency_at_ms, t.updated_at_ms) AS updated_at_ms,
      ${receipts ? '(SELECT last_published_turn FROM thread_read_receipts WHERE thread_id=t.id AND first_unread_turn IS NULL)' : 'NULL'} AS readTurn,
      ${receipts ? 'EXISTS(SELECT 1 FROM thread_read_receipts WHERE thread_id=t.id AND first_unread_turn IS NOT NULL)' : '0'} AS nativeUnread
    ${from}`);
  const children = db.prepare(`
    SELECT t.id, t.name, t.title, t.first_user_message, t.rollout_path, ${relation},
      ${optional('agent_nickname')}, ${optional('agent_role')},
      COALESCE(t.recency_at_ms, t.updated_at_ms) AS updated_at_ms
    ${from} AND (t.source LIKE '%subagent%' ${edges ? 'OR e.child_thread_id IS NOT NULL' : ''}
      ${columns.has('attached_thread_parent_id') ? 'OR t.attached_thread_parent_id IS NOT NULL' : ''})`);
  const version = db.prepare('PRAGMA data_version');
  let previous;
  const byParent = new Map();
  const parents = new Map();
  function listSubagents(parentId) {
    if (!parentId) return [];
    const current = version.get().data_version;
    if (current !== previous) {
      byParent.clear();
      for (const row of children.all()) {
        const spawn = agentSource(row.source)?.thread_spawn;
        let parent = row.spawnParent || spawn?.parent_thread_id || row.attached_thread_parent_id;
        if (!parent && agentSource(row.source)) {
          if (!parents.has(row.rollout_path)) parents.set(row.rollout_path, rolloutParent(row.rollout_path));
          parent = parents.get(row.rollout_path);
        }
        if (!parent) continue;
        if (!byParent.has(parent)) byParent.set(parent, []);
        byParent.get(parent).push({ ...row, nickname: row.agent_nickname || spawn?.agent_nickname });
      }
      previous = current;
    }
    const result = [];
    const visited = new Set([parentId]);
    for (const id of visited) {
      for (const row of byParent.get(id) ?? []) {
        if (visited.has(row.id)) continue;
        visited.add(row.id);
        const { running } = threadActivity(row.rollout_path);
        result.push({
          id: row.id, name: row.nickname || row.agent_role || '子代理',
          title: row.name || row.title || row.first_user_message?.slice(0, 80) || '子代理任务',
          preview: (row.first_user_message || '').replace(/\s+/g, ' ').slice(0, 160),
          status: running ? 'inProgress' : 'completed', running,
          stepCount: 0, updatedAt: Number(row.updated_at_ms) || 0
        });
      }
    }
    return result.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  return { listThreads, listSubagents, findThread };
}
