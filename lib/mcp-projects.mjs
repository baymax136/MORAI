import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parse } from 'smol-toml';
import { loadCustomWorkspaces } from './custom-workspaces.mjs';
import { desktopSidebar, pathKey } from './thread-index.mjs';
import { parseWorkspaceUris } from './providers/antigravity/index-store.mjs';
import { readKimiProjects } from './providers/kimi/index-store.mjs';

const files = {
  codex: ['.codex', 'config.toml'],
  antigravity: ['.agents', 'mcp_config.json'],
  kimi: ['.kimi-code', 'mcp.json']
};

export function projectFile(root, client) {
  return join(root, ...files[client]);
}

export function localRoot(path) {
  if (typeof path !== 'string') return '';
  const local = path.replace(/^\\\\\?\\(?=[a-z]:[\\/])/i, '');
  if (!isAbsolute(local) || /^[\\/]{2}/.test(local)) return '';
  try {
    if (!statSync(local).isDirectory()) return '';
    const root = realpathSync.native(local);
    return /^[\\/]{2}/.test(root) ? '' : root;
  } catch { return ''; }
}

export function repositoryRoot(cwd) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dir === dirname(dir)) return cwd;
  }
}

// Only the two fixed path components inside a registered, canonical workspace are writable.
export function checkProjectFile(root, path) {
  const parent = lstatSync(dirname(path), { throwIfNoEntry: false });
  const file = parent?.isDirectory() && lstatSync(path, { throwIfNoEntry: false });
  if (localRoot(root) !== root || (parent && !parent.isDirectory()) ||
      (file && (!file.isFile() || file.nlink > 1))) {
    throw Object.assign(new Error('项目目录已变更，或配置路径包含链接或非普通文件。'), { status: 409 });
  }
  if (file?.size > 1024 * 1024) throw Object.assign(new Error('项目 MCP 配置文件超过 1 MB。'), { status: 413 });
}

function query(path, sql) {
  if (!existsSync(path)) return [];
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    return db.prepare(sql).all();
  } catch {
    // A client may not have initialized its project tables yet.
    return [];
  } finally { db?.close(); }
}

function codexProjects(home, add) {
  const sidebar = desktopSidebar(join(home, '.codex-global-state.json'));
  for (const project of Object.values(sidebar['local-projects'] || {})) {
    if (Array.isArray(project?.rootPaths)) for (const path of project.rootPaths) add(path, project.name);
  }
  for (const [key, roots] of Object.entries(sidebar)) {
    if (/^(?:electron-owner-value:)?electron-saved-workspace-roots(?::|$)/.test(key) && Array.isArray(roots)) {
      for (const path of roots) add(path);
    }
  }
  const db = join(home, 'state_5.sqlite');
  for (const row of query(db, 'SELECT r.path, p.name FROM project_roots r LEFT JOIN projects p ON p.id = r.project_id')) {
    add(row.path, row.name);
  }
  try {
    const doc = parse(readFileSync(join(home, 'config.toml'), 'utf8'));
    for (const path of Object.keys(doc.projects || {})) add(path);
  } catch { /* Older or empty profiles can lack a config file. */ }
}

function antigravityProjects(home, add) {
  const db = join(home, 'conversation_summaries.db');
  for (const row of query(db, 'SELECT DISTINCT workspace_uris FROM conversation_summaries WHERE killed = 0')) {
    try {
      for (const path of parseWorkspaceUris(row.workspace_uris)) add(path);
    } catch { /* Skip malformed native URIs. */ }
  }
}

export function discoverMcpProjects(homes, workspaces, globalPaths) {
  const roots = new Map();
  const seen = new Map();
  const reserved = new Set(globalPaths.filter(Boolean).map(path => pathKey(join(localRoot(dirname(path)) || resolve(dirname(path)), basename(path)))));
  function add(path, name, kimi = false) {
    if (typeof path !== 'string' || !path) return;
    if (!seen.has(path)) seen.set(path, localRoot(path));
    let root = seen.get(path);
    if (!root) return;
    if (kimi) root = repositoryRoot(root);
    if (Object.keys(files).some(client => reserved.has(pathKey(projectFile(root, client))))) return;
    const key = pathKey(root);
    const id = createHash('sha256').update(key).digest('hex');
    const label = typeof name === 'string' && name.trim() && name !== path ? name.trim() : '';
    if (!roots.has(id) || label) roots.set(id, { id, path: root, name: label || basename(root) || root });
  }
  for (const dir of homes.codex) codexProjects(dir, add);
  for (const dir of homes.antigravity) antigravityProjects(dir, add);
  for (const { root, name } of readKimiProjects(homes.kimi).values()) add(root, name, true);
  for (const home of Object.values(homes).flat()) {
    for (const ws of loadCustomWorkspaces(join(home, 'morai-workspaces.json'))) add(ws.path, ws.name);
  }
  for (const ws of workspaces) add(ws.path, ws.name);
  return roots;
}
