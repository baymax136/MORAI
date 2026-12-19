import { isSubagent } from './codex-catalog.mjs';
import { posix, win32 } from 'node:path';
import { readFileSync } from 'node:fs';
import { codexThreadTitle } from './thread-titles.mjs';

const basename = path => (path?.startsWith('/') ? posix : win32).basename(path ?? '');

function displayPath(path) {
  return typeof path === 'string' ? path.replace(/^\\\\\?\\(?=[a-z]:[\\/])/i, '') : '';
}

export function pathKey(path) {
  const local = displayPath(path);
  if (!local) return '';
  if (local.startsWith('/')) return posix.normalize(local).replace(/\/$/, '') || '/';
  return win32.normalize(local).replace(/[/\\]+$/, '').toLowerCase();
}

function workspaceName(workspace) {
  return workspace.name?.trim() || basename(workspace.paths[0] ?? '') || '未命名工作区';
}

export function resolveWorkspace(workspaces, id) {
  return workspaces.find(workspace => workspace.id === id || workspace.aliases?.includes(id));
}

function groupWorkspaces(workspaces, registeredProjects) {
  const groups = new Map();
  for (const workspace of workspaces) {
    const paths = [...new Set(workspace.paths.map(pathKey).filter(Boolean))];
    const key = paths.length ? JSON.stringify([workspaceName(workspace), paths[0], paths.slice(1).sort()]) : workspace.id;
    const group = groups.get(key) ?? [];
    group.push(workspace);
    groups.set(key, group);
  }
  return [...groups.values()].map(group => {
    group.sort((a, b) => Number(Boolean(b.count)) - Number(Boolean(a.count))
      || Number(registeredProjects.has(b.id)) - Number(registeredProjects.has(a.id))
      || (b.count ?? 0) - (a.count ?? 0)
      || (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
      || a.id.localeCompare(b.id));
    const [primary, ...duplicates] = group;
    return {
      id: primary.id, name: workspaceName(primary), path: displayPath(primary.paths[0]),
      count: group.reduce((sum, workspace) => sum + (workspace.count ?? 0), 0),
      updatedAt: Math.max(...group.map(workspace => workspace.updatedAt ?? 0)),
      ...(duplicates.length ? { aliases: duplicates.map(workspace => workspace.id) } : {})
    };
  }).sort((a, b) => b.updatedAt - a.updatedAt);
}

const hiddenThreads = Symbol('subagent ids');

export function buildThreadIndex(rows, projects, roots, desktop) {
  const workspaces = new Map();
  const pinnedIds = new Set(Array.isArray(desktop['pinned-thread-ids']) ? desktop['pinned-thread-ids'] : []);
  const projectless = new Set(Array.isArray(desktop['projectless-thread-ids']) ? desktop['projectless-thread-ids'] : []);
  const assignments = desktop['thread-project-assignments'] ?? {};
  for (const project of Object.values(desktop['local-projects'] ?? {})) {
    if (!project?.id) continue;
    workspaces.set('project:' + project.id, {
      id: 'project:' + project.id, name: project.name, paths: (project.rootPaths ?? []).filter(path => typeof path === 'string')
    });
  }
  for (const project of projects) {
    const id = 'project:' + project.id;
    workspaces.set(id, { id, name: project.name, updatedAt: project.updated_at_ms,
      paths: roots.filter(row => row.project_id === project.id).map(row => row.path) });
  }
  const byRoot = [...workspaces.values()].flatMap(workspace => workspace.paths.map(path => {
    return { prefix: pathKey(path), workspace };
  })).filter(entry => entry.prefix).sort((a, b) => b.prefix.length - a.prefix.length);

  const hidden = new Set(rows.filter(isSubagent).map(row => row.id));
  const list = rows.filter(row => !hidden.has(row.id)).map(row => {
    const path = pathKey(row.cwd);
    const assigned = Object.hasOwn(assignments, row.id) ? assignments[row.id]?.projectId : undefined;
    let workspace;
    for (const id of [row.project_id, assigned]) {
      if (!id) continue;
      workspace = workspaces.get('project:' + id);
      if (workspace) break;
    }
    if (!workspace && path && !projectless.has(row.id)) {
      workspace = byRoot.find(entry => path === entry.prefix || path.startsWith(entry.prefix === '/' ? '/' : entry.prefix + (path.startsWith('/') ? '/' : '\\')))?.workspace;
      if (!workspace) {
        const id = 'directory:' + path;
        workspace = workspaces.get(id) ?? { id, name: basename(row.cwd) || row.cwd, paths: [row.cwd] };
        workspaces.set(id, workspace);
      }
    }
    if (!workspace) {
      workspace = workspaces.get('unassigned') ?? { id: 'unassigned', name: '无工作区', paths: [] };
      workspaces.set(workspace.id, workspace);
    }
    workspace.count = (workspace.count ?? 0) + 1;
    workspace.updatedAt = Math.max(workspace.updatedAt ?? 0, row.updated_at_ms ?? 0);
    const title = codexThreadTitle(row, row.liveTitle);
    const preview = (row.first_user_message ?? '').trim().replace(/\s+/g, ' ').slice(0, 240);
    return {
      id: row.id, title, preview: preview === title ? '' : preview, workspace: workspaceName(workspace),
      workspaceId: workspace.id, updatedAt: row.updated_at_ms, pinned: Boolean(row.is_pinned) || pinnedIds.has(row.id),
      running: Boolean(row.running), ...(row.pending ? { pending: row.pending } : {}),
      ...(row.requestKey ? { requestKey: row.requestKey } : {}),
      unread: false, ...(row.nativeRead ? { nativeRead: true } : {}),
      ...(row.nativeUnread ? { nativeUnread: true } : {}), resultAt: row.resultAt ?? 0
    };
  });
  const registeredProjects = new Set(projects.map(project => 'project:' + project.id));
  const grouped = groupWorkspaces(workspaces.values(), registeredProjects);
  const primaryIds = new Map(grouped.flatMap(workspace => (workspace.aliases ?? []).map(alias => [alias, workspace.id])));
  for (const thread of list) {
    thread.workspaceId = primaryIds.get(thread.workspaceId) ?? thread.workspaceId;
  }
  list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return {
    [hiddenThreads]: hidden,
    threads: list,
    workspaces: grouped.map(({ updatedAt, ...row }) => row)
  };
}

export function desktopSidebar(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) ?? {};
  } catch {
    return {};
  }
}

export function mergeThreadIndex(stored, live) {
  const workspaces = new Map(stored.workspaces.map(group => [group.id, { ...group, count: 0 }]));
  const aliases = new Map(stored.workspaces.flatMap(group => (group.aliases ?? []).map(id => [id, group.id])));
  for (const group of live.workspaces) {
    if (!workspaces.has(group.id) && !aliases.has(group.id)) workspaces.set(group.id, { ...group, count: 0 });
  }
  const threads = new Map(stored.threads.map(row => [row.id, { ...row }]));
  for (const row of live.threads) {
    if (stored[hiddenThreads]?.has(row.id) || isSubagent(row)) continue;
    const saved = threads.get(row.id);
    if (saved) {
      if (typeof row.running === 'boolean') saved.running = row.running;
      saved.pinned ||= row.pinned === true;
    } else {
      const group = workspaces.get(aliases.get(row.workspaceId) ?? row.workspaceId);
      threads.set(row.id, group ? { ...row, workspaceId: group.id, workspace: group.name } : row);
    }
  }
  for (const [id, state] of Object.entries(live.activity ?? {})) {
    const saved = threads.get(id);
    if (saved && typeof state?.active === 'boolean') saved.running = state.active;
    if (saved && state?.pending) Object.assign(saved, { pending: state.pending, requestKey: state.requestKey });
  }
  for (const row of threads.values()) {
    const group = workspaces.get(row.workspaceId);
    if (group) group.count++;
  }
  return {
    threads: [...threads.values()].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
    workspaces: [...workspaces.values()].filter(group => group.id !== 'unassigned' || group.count > 0),
    ...(threads.has(live.desktopThreadId) ? { desktopThreadId: live.desktopThreadId } : {})
  };
}
