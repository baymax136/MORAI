import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { loadCustomWorkspaces, saveCustomWorkspace } from '../../custom-workspaces.mjs';
import { pathKey } from '../../thread-index.mjs';
import { applyThreadPins } from '../../thread-pins.mjs';
import { antigravityTranscriptPaths } from './platform.mjs';

const basename = path => (path?.startsWith('/') ? posix : win32).basename(path ?? '');

export function parseWorkspaceUris(raw) {
  if (!raw || typeof raw !== 'string') return [];
  let values;
  try {
    values = JSON.parse(raw);
  } catch {
    values = raw.split(',').map(part => part.trim()).filter(Boolean);
  }
  if (!Array.isArray(values)) return [];
  return values.flatMap(entry => {
    if (typeof entry !== 'string' || !entry.trim()) return [];
    const trimmed = entry.trim();
    if (trimmed.startsWith('file://')) {
      try {
        let local = fileURLToPath(trimmed);
        if (/^\\[a-z]:\\/i.test(local)) local = local.slice(1);
        return [local];
      } catch {
        const decoded = decodeURIComponent(trimmed.replace(/^file:\/\/\/?/i, ''));
        return [decoded];
      }
    }
    return [trimmed];
  });
}

function unescapePbtxt(value) {
  return value.replace(/\\(["\\ntr])/g, (_, ch) => ({ '"': '"', '\\': '\\', n: '\n', t: '\t', r: '\r' }[ch] ?? ch));
}

export function readAnnotation(home, id) {
  const path = join(home, 'annotations', `${id}.pbtxt`);
  if (!existsSync(path)) return {};
  try {
    const content = readFileSync(path, 'utf8');
    const titleMatch = /\btitle\s*:\s*"((?:\\.|[^"\\])*)"/.exec(content);
    const archivedMatch = /\barchived\s*:\s*(true|false)\b/.exec(content);
    const pinnedMatch = /\bpinned\s*:\s*(true|false)\b/.exec(content);
    const starredMatch = /\bstarred\s*:\s*(true|false)\b/.exec(content);
    return {
      title: titleMatch ? unescapePbtxt(titleMatch[1]).trim() : '',
      archived: archivedMatch?.[1] === 'true',
      pinned: pinnedMatch?.[1] === 'true',
      starred: starredMatch?.[1] === 'true'
    };
  } catch {
    return {};
  }
}

export function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return 0;
  const normalized = value.trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isRunningRow(row) {
  return Boolean(row.not_fully_idle) || /RUNNING/i.test(String(row.status || ''));
}

export function buildAntigravityIndex(rows, { home, pinnedIds = new Set(), customWorkspaces = [], includeSubagents = false } = {}) {
  const workspaces = new Map();
  const threads = [];

  for (const ws of customWorkspaces) {
    const key = pathKey(ws?.path);
    if (!key) continue;
    const wsId = 'directory:' + key;
    workspaces.set(wsId, {
      id: wsId,
      name: ws.name || basename(ws.path) || ws.path,
      path: ws.path,
      count: 0,
      updatedAt: Number(ws.updatedAt) || 0
    });
  }

  for (const row of rows) {
    if (!row?.conversation_id) continue;
    if (row.killed) continue;
    const isSubagent = Boolean(row.parent_conversation_id);
    if (isSubagent && !includeSubagents) continue;

    const annotation = home ? readAnnotation(home, row.conversation_id) : {};
    if (annotation.archived) continue;

    const paths = parseWorkspaceUris(row.workspace_uris);
    const primaryPath = paths[0] || '';
    const key = pathKey(primaryPath);
    let workspace;
    if (key) {
      const wsId = 'directory:' + key;
      workspace = workspaces.get(wsId) ?? {
        id: wsId,
        name: basename(primaryPath) || primaryPath,
        path: primaryPath,
        count: 0,
        updatedAt: 0
      };
      workspaces.set(wsId, workspace);
    } else if (row.project_id) {
      const wsId = 'project:' + row.project_id;
      workspace = workspaces.get(wsId) ?? {
        id: wsId,
        name: '项目 ' + String(row.project_id).slice(0, 8),
        path: '',
        count: 0,
        updatedAt: 0
      };
      workspaces.set(wsId, workspace);
    } else {
      workspace = workspaces.get('unassigned') ?? {
        id: 'unassigned',
        name: '无工作区',
        path: '',
        count: 0,
        updatedAt: 0
      };
      workspaces.set('unassigned', workspace);
    }

    const updatedAt = parseTimestamp(row.last_modified_time);
    workspace.count++;
    workspace.updatedAt = Math.max(workspace.updatedAt, updatedAt);

    const title = annotation.title || row.title?.trim() || row.preview?.trim().slice(0, 80) || '未命名会话';
    const rawPreview = (row.preview || '').trim().replace(/\s+/g, ' ').slice(0, 240);
    const preview = isSubagent
      ? `子 Agent${row.agent_name ? ' · ' + row.agent_name : ''}${rawPreview ? ' · ' + rawPreview : ''}`
      : (rawPreview && rawPreview !== title ? rawPreview : '');

    threads.push({
      id: row.conversation_id,
      title,
      preview,
      workspace: workspace.name,
      workspaceId: workspace.id,
      cwd: primaryPath,
      updatedAt,
      pinned: Boolean(annotation.pinned) || pinnedIds.has(row.conversation_id),
      running: isRunningRow(row),
      unread: false,
      resultAt: updatedAt,
      stepCount: Number(row.step_count) || 0
    });
  }

  threads.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const sortedWorkspaces = [...workspaces.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ updatedAt, ...ws }) => ws);

  return { threads, workspaces: sortedWorkspaces };
}

export function createAntigravityIndexStore(home, pinsPath, { workspacesPath } = {}) {
  const dbPath = join(home, 'conversation_summaries.db');
  const wsStorePath = workspacesPath || join(home, 'morai-workspaces.json');
  let catalog;

  function openDb() {
    if (catalog) return catalog;
    if (!existsSync(dbPath)) return null;
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const listAll = db.prepare(`
        SELECT conversation_id, title, preview, step_count, last_modified_time,
               workspace_uris, status, source, project_id, agent_name,
               parent_conversation_id, not_fully_idle, killed, group_id
        FROM conversation_summaries
        WHERE killed = 0
        ORDER BY last_modified_time DESC
      `);
      const findById = db.prepare(`
        SELECT conversation_id, title, preview, step_count, last_modified_time,
               workspace_uris, status, source, project_id, agent_name,
               parent_conversation_id, not_fully_idle, killed, group_id
        FROM conversation_summaries
        WHERE conversation_id = ? AND killed = 0
      `);
      const listChildren = db.prepare(`
        SELECT conversation_id, title, preview, step_count, last_modified_time,
               status, agent_name, not_fully_idle
        FROM conversation_summaries
        WHERE parent_conversation_id = ? AND killed = 0
        ORDER BY last_modified_time DESC
      `);
      catalog = { db, listAll, findById, listChildren };
      return catalog;
    } catch {
      db?.close();
      return null;
    }
  }

  function listNative() {
    const db = openDb();
    const rows = db ? db.listAll.all() : [];
    const customWorkspaces = loadCustomWorkspaces(wsStorePath);
    return buildAntigravityIndex(rows, { home, customWorkspaces });
  }

  function list() {
    return applyThreadPins(listNative(), pinsPath);
  }

  function addWorkspace({ name, path }) {
    return saveCustomWorkspace(wsStorePath, { name, path });
  }

  function findWorkspace(workspaceId) {
    if (!workspaceId) return null;
    const { workspaces } = list();
    return workspaces.find(ws => ws.id === workspaceId) || null;
  }

  function isSubagent(id) {
    return Boolean(openDb()?.findById.get(id)?.parent_conversation_id);
  }

  function isArchived(id) {
    return Boolean(readAnnotation(home, id).archived);
  }

  function find(id) {
    const db = openDb();
    const row = db?.findById.get(id);
    const paths = antigravityTranscriptPaths(home, id);
    if (!row && !existsSync(paths.compact)) return null;
    const annotation = readAnnotation(home, id);
    if (annotation.archived) return null;
    const workspaces = parseWorkspaceUris(row?.workspace_uris);
    const nativeTitle = annotation.title || row?.title?.trim();
    return {
      id,
      nativeTitle,
      title: nativeTitle || row?.preview?.trim().slice(0, 80) || 'Antigravity 会话',
      cwd: workspaces[0] || '',
      updatedAt: parseTimestamp(row?.last_modified_time),
      running: row ? isRunningRow(row) : false,
      transcriptPath: paths.compact,
      fullTranscriptPath: paths.full
    };
  }

  function editAnnotation(id, pattern, line) {
    const annDir = join(home, 'annotations');
    mkdirSync(annDir, { recursive: true });
    const annPath = join(annDir, `${id}.pbtxt`);
    const source = existsSync(annPath) ? readFileSync(annPath, 'utf8') : '';
    const trimmed = source.trimEnd();
    const content = pattern.test(source) ? source.replace(pattern, () => line) : `${trimmed ? trimmed + '\n' : ''}${line}\n`;
    const tmp = `${annPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, annPath);
    return true;
  }

  function renameThread(id, title) {
    return editAnnotation(id, /^title[\t ]*:[\t ]*"(?:\\.|[^"\\])*"/m, `title: ${JSON.stringify(title)}`);
  }

  function deleteThread(id) {
    return editAnnotation(id, /\barchived\s*:\s*(?:true|false)\b/, 'archived: true');
  }

  function listSubagents(parentId) {
    if (!parentId) return [];
    const db = openDb();
    if (!db?.listChildren) return [];
    try {
      return db.listChildren.all(parentId).map(row => ({
        id: row.conversation_id,
        name: row.agent_name || '子 Agent',
        title: row.title?.trim() || row.agent_name || row.preview?.trim().slice(0, 80) || '子代理任务',
        preview: (row.preview || '').trim().replace(/\s+/g, ' ').slice(0, 180),
        status: isRunningRow(row) ? 'inProgress' : 'completed',
        running: isRunningRow(row),
        stepCount: Number(row.step_count) || 0,
        updatedAt: parseTimestamp(row.last_modified_time)
      }));
    } catch {
      return [];
    }
  }

  function close() {
    try { catalog?.db?.close(); } catch {}
    catalog = undefined;
  }

  return { list, listNative, find, findWorkspace, addWorkspace, isArchived, isSubagent, listSubagents, renameThread, deleteThread, close };
}

export function runningAntigravityTasks(home, { strict = false } = {}) {
  const dbPath = join(home, 'conversation_summaries.db');
  if (!existsSync(dbPath) && !strict) return 0;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare(`
      SELECT COUNT(*) AS count
      FROM conversation_summaries
      WHERE killed = 0 AND parent_conversation_id = ''
        AND (not_fully_idle != 0 OR status LIKE '%RUNNING%')
    `).get();
    return Number(row?.count) || 0;
  } catch (error) {
    if (strict) throw error;
    return 0;
  } finally {
    db?.close();
  }
}
