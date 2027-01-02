import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, posix, resolve, sep, win32 } from 'node:path';
import { summarizePromptText } from '../../prompt-envelope.mjs';
import { pathKey } from '../../thread-index.mjs';
import { loadPinnedThreads } from '../../thread-pins.mjs';

const basename = path => (path?.startsWith('/') ? posix : win32).basename(path ?? '');
const ACTIVE_TAIL_WINDOW_MS = 120_000;

function parseProjectTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value);
    if (Number.isFinite(asNum)) return asNum;
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return null;
  try { return JSON.parse(readFileSync(filePath, 'utf8')); }
  catch { return null; }
}

function readJsonlSafe(filePath) {
  if (!existsSync(filePath)) return [];
  try {
    const raw = readFileSync(filePath, 'utf8');
    const rows = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try { rows.push(JSON.parse(trimmed)); }
      catch {}
    }
    return rows;
  } catch {
    return [];
  }
}

export function resolveSessionWirePath(sessionDir) {
  if (!sessionDir) return '';
  const mainWire = join(sessionDir, 'agents', 'main', 'wire.jsonl');
  if (existsSync(mainWire)) return mainWire;
  const rootWire = join(sessionDir, 'wire.jsonl');
  if (existsSync(rootWire)) return rootWire;
  return mainWire;
}

function readTailLines(filePath, maxBytes = 65_536) {
  let fd;
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size === 0) return { mtimeMs: st.mtimeMs, lines: [] };
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const buf = Buffer.allocUnsafe(len);
    fd = openSync(filePath, 'r');
    const bytesRead = readSync(fd, buf, 0, len, start);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const rawLines = text.split(/\r?\n/);
    if (start > 0) rawLines.shift();
    return { mtimeMs: st.mtimeMs, lines: rawLines.filter(Boolean) };
  } catch {
    return { mtimeMs: 0, lines: [] };
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

export function detectWireActivity(wirePath) {
  if (!wirePath || !existsSync(wirePath)) return { running: false, resultAt: 0 };
  const { mtimeMs, lines } = readTailLines(wirePath);
  if (!lines.length) return { running: false, resultAt: 0 };
  let running = false;
  let resultAt = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    let row;
    try { row = JSON.parse(lines[i]); }
    catch { continue; }
    const type = row?.type;
    if (!type) continue;
    const ts = Number(row.timestamp) || Number(row.ts) || Number(row.time) || Date.parse(row.time) || 0;
    const normalizedTs = ts > 0 && ts < 1e12 ? ts * 1000 : ts;
    if (type === 'turn.ended' || type === 'prompt.completed') {
      running = false;
      resultAt = Math.trunc(normalizedTs > 0 ? normalizedTs : mtimeMs);
      break;
    }
    if (type === 'turn.prompt' || type === 'context.append_loop_event' || type === 'prompt.steered') {
      running = (Date.now() - mtimeMs) <= ACTIVE_TAIL_WINDOW_MS;
      break;
    }
  }
  return { running, resultAt };
}

function workspaceName(cwd, projectEntry) {
  if (projectEntry?.name && typeof projectEntry.name === 'string') return projectEntry.name.trim();
  const base = basename(cwd);
  return base || cwd || '无工作区';
}

export function readKimiProjects(projectHomes) {
  const mapByPathKey = new Map();
  for (const dir of projectHomes) {
    const doc = readJsonSafe(join(dir, 'projects.json'));
    const projects = doc?.projects && typeof doc.projects === 'object' ? doc.projects : {};
    const deleted = new Set(Array.isArray(doc?.deleted_project_ids) ? doc.deleted_project_ids : []);
    for (const [key, entry] of Object.entries(projects)) {
      if (deleted.has(key) || typeof entry?.root !== 'string') continue;
      const root = entry.root.trim();
      const pk = pathKey(root);
      if (pk) mapByPathKey.set(pk, {
        root,
        name: workspaceName(root, entry),
        updatedAt: parseProjectTimestamp(entry.last_opened_at || entry.created_at)
      });
    }
  }
  return mapByPathKey;
}

export function createKimiIndexStore(home, pinsPath, { sharedHome } = {}) {
  const projectHomes = [sharedHome, home].filter((dir, idx, arr) => Boolean(dir) && arr.indexOf(dir) === idx);

  function collectSessionEntries(onlyId) {
    const byId = new Map();
    for (const dir of projectHomes) {
      const indexRows = readJsonlSafe(join(dir, 'session_index.jsonl'));
      for (const row of indexRows) {
        if (onlyId && row?.sessionId !== onlyId) continue;
        if (typeof row?.sessionId !== 'string' || !row.sessionId) continue;
        if (typeof row?.sessionDir !== 'string' || !row.sessionDir) continue;
        byId.set(row.sessionId, {
          sessionId: row.sessionId,
          sessionDir: row.sessionDir,
          workDir: typeof row.workDir === 'string' ? row.workDir : ''
        });
      }
    }
    const sessionsRoot = join(home, 'sessions');
    if (existsSync(sessionsRoot)) {
      let projectDirs = [];
      try { projectDirs = readdirSync(sessionsRoot, { withFileTypes: true }); }
      catch {}
      for (const projDir of projectDirs) {
        if (!projDir.isDirectory()) continue;
        const projPath = join(sessionsRoot, projDir.name);
        let sessionDirs = [];
        try { sessionDirs = readdirSync(projPath, { withFileTypes: true }); }
        catch {}
        for (const sesDir of sessionDirs) {
          if (!sesDir.isDirectory()) continue;
          const sessionId = sesDir.name;
          if (onlyId && onlyId !== sessionId) continue;
          if (byId.has(sessionId)) continue;
          const fullDir = join(projPath, sessionId);
          if (existsSync(join(fullDir, 'state.json')) || existsSync(resolveSessionWirePath(fullDir))) {
            byId.set(sessionId, {
              sessionId,
              sessionDir: fullDir,
              workDir: ''
            });
          }
        }
      }
    }
    return [...byId.values()];
  }

  function scan(onlyId) {
    const pinnedIds = new Set(pinsPath ? loadPinnedThreads(pinsPath) : []);
    const mapByPathKey = readKimiProjects(projectHomes);
    const workspaces = new Map();
    const threads = [];

    for (const proj of mapByPathKey.values()) {
      const pk = pathKey(proj.root);
      if (!pk) continue;
      const wsId = 'directory:' + pk;
      workspaces.set(wsId, {
        id: wsId,
        name: proj.name,
        path: proj.root,
        count: 0,
        updatedAt: proj.updatedAt || 0
      });
    }

    const entries = collectSessionEntries(onlyId);
    for (const entry of entries) {
      if (!existsSync(entry.sessionDir)) continue;
      const state = readJsonSafe(join(entry.sessionDir, 'state.json'));
      if (state?.archived) continue;

      const wirePath = resolveSessionWirePath(entry.sessionDir);
      const hasWire = existsSync(wirePath);
      if (!state && !hasWire) continue;

      const cwd = (typeof state?.cwd === 'string' && state.cwd.trim()) || entry.workDir || '';
      const pk = pathKey(cwd);
      let workspace;
      if (pk) {
        const wsId = 'directory:' + pk;
        const proj = mapByPathKey.get(pk);
        workspace = workspaces.get(wsId) ?? {
          id: wsId,
          name: workspaceName(cwd, proj),
          path: cwd,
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

      const activity = hasWire ? detectWireActivity(wirePath) : { running: false, resultAt: 0 };
      let updatedAt = Number(state?.updatedAt || state?.createdAt || 0);
      if (!updatedAt && hasWire) {
        try { updatedAt = statSync(wirePath).mtimeMs; } catch {}
      }
      if (activity.resultAt > updatedAt) updatedAt = activity.resultAt;

      const rawTitle = summarizePromptText(state?.title);
      const rawLastPrompt = summarizePromptText(state?.lastPrompt);
      const title = rawTitle || rawLastPrompt.slice(0, 80) || 'Kimi Code 会话';
      const preview = rawLastPrompt && rawLastPrompt !== title ? rawLastPrompt.slice(0, 240) : '';

      workspace.count++;
      workspace.updatedAt = Math.max(workspace.updatedAt, updatedAt);

      threads.push({
        id: entry.sessionId,
        title,
        preview,
        workspace: workspace.name,
        workspaceId: workspace.id,
        cwd,
        sessionDir: entry.sessionDir,
        wirePath,
        updatedAt,
        pinned: pinnedIds.has(entry.sessionId),
        running: activity.running,
        unread: false,
        resultAt: activity.resultAt
      });
    }

    threads.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const sortedWorkspaces = [...workspaces.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(({ updatedAt, ...ws }) => ws);

    return { threads, workspaces: sortedWorkspaces };
  }

  function find(id) {
    if (!id) return null;
    // Keep the index override and archive checks, but never read every other
    // conversation's state and transcript just to retrieve one row.
    const { threads } = scan(id);
    return threads.find(row => row.id === id) || null;
  }

  function list() { return scan(); }

  function findWorkspace(workspaceId) {
    if (!workspaceId) return null;
    const { workspaces } = list();
    return workspaces.find(ws => ws.id === workspaceId) || null;
  }

  function isInsideSessionsDir(targetDir) {
    const resolvedTarget = resolve(targetDir);
    const normalizedTarget = process.platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget;
    for (const dir of projectHomes) {
      const root = resolve(join(dir, 'sessions'));
      const normalizedRoot = process.platform === 'win32' ? root.toLowerCase() : root;
      const prefix = normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep;
      if (normalizedTarget.startsWith(prefix) && normalizedTarget.length > prefix.length) return true;
    }
    return false;
  }

  function pruneSessionIndex(id) {
    for (const dir of projectHomes) {
      const indexPath = join(dir, 'session_index.jsonl');
      if (!existsSync(indexPath)) continue;
      try {
        const lines = readFileSync(indexPath, 'utf8').split(/\r?\n/);
        let changed = false;
        const kept = [];
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed?.sessionId === id) {
              changed = true;
              continue;
            }
          } catch {}
          kept.push(line);
        }
        if (changed) {
          const tmp = `${indexPath}.${process.pid}.${Date.now()}.tmp`;
          writeFileSync(tmp, kept.length ? kept.join('\n') + '\n' : '', 'utf8');
          renameSync(tmp, indexPath);
        }
      } catch {}
    }
  }

  function deleteThread(id) {
    const info = find(id);
    if (!info?.sessionDir) return false;
    if (!isInsideSessionsDir(info.sessionDir)) {
      throw Object.assign(new Error('会话目录路径无效，已阻止删除。'), { status: 400 });
    }
    try {
      rmSync(info.sessionDir, { recursive: true, force: true });
    } catch {}
    if (existsSync(info.sessionDir)) {
      // Fallback if Windows holds a file lock on wire.jsonl: mark archived in state.json.
      const statePath = join(info.sessionDir, 'state.json');
      const existing = readJsonSafe(statePath) || {};
      const next = { ...existing, archived: true, updatedAt: Date.now() };
      const tmp = `${statePath}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
      renameSync(tmp, statePath);
    }
    pruneSessionIndex(id);
    return true;
  }

  function addWorkspace({ name, path, preserveExisting = false }) {
    const pk = pathKey(path);
    if (!pk) throw Object.assign(new Error('请选择有效的本地文件夹路径。'), { status: 400 });
    const targetHome = sharedHome || home;
    mkdirSync(targetHome, { recursive: true });
    const projectsPath = join(targetHome, 'projects.json');
    const existing = readJsonSafe(projectsPath);
    if (preserveExisting && existsSync(projectsPath) && (!existing?.projects ||
        typeof existing.projects !== 'object' || Array.isArray(existing.projects))) {
      throw Object.assign(new Error('Kimi 项目索引格式异常，未改写原文件。'), { status: 409 });
    }
    const doc = {
      ...existing,
      schema_version: Number(existing?.schema_version) || 2,
      projects: existing?.projects && typeof existing.projects === 'object' ? { ...existing.projects } : {},
      deleted_project_ids: Array.isArray(existing?.deleted_project_ids) ? [...existing.deleted_project_ids] : [],
      idempotency_keys: existing?.idempotency_keys && typeof existing.idempotency_keys === 'object' ? { ...existing.idempotency_keys } : {}
    };
    const nowIso = new Date().toISOString();
    let matchedKey = '';
    for (const [key, entry] of Object.entries(doc.projects)) {
      if (entry && typeof entry.root === 'string' && pathKey(entry.root) === pk) {
        matchedKey = key;
        break;
      }
    }
    if (matchedKey) {
      if (preserveExisting) return { workspaceId: 'directory:' + pk };
      doc.projects[matchedKey] = {
        ...doc.projects[matchedKey],
        root: path,
        name: name || doc.projects[matchedKey].name || workspaceName(path),
        last_opened_at: nowIso
      };
      doc.deleted_project_ids = doc.deleted_project_ids.filter(id => id !== matchedKey);
    } else {
      const slug = (basename(path) || 'workspace')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 20) || 'workspace';
      const hash = createHash('sha256').update(pk).digest('hex').slice(0, 12);
      const key = `wd_${slug}_${hash}`;
      doc.projects[key] = {
        root: path,
        name: name || workspaceName(path),
        kind: 'explicit',
        created_at: nowIso,
        last_opened_at: nowIso
      };
      doc.deleted_project_ids = doc.deleted_project_ids.filter(id => id !== key);
    }
    const tmp = `${projectsPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    renameSync(tmp, projectsPath);
    return { workspaceId: 'directory:' + pk };
  }

  return {
    list,
    find,
    sessionTitle: dir => summarizePromptText(readJsonSafe(join(dir, 'state.json'))?.title),
    findWorkspace,
    addWorkspace,
    deleteThread
  };
}
