import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathKey } from './thread-index.mjs';

export function validateWorkspaceName(raw) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > 80 || /\p{Cc}/u.test(name)) {
    throw Object.assign(new Error('请填写不超过 80 字的工作区名称。'), { status: 400 });
  }
  return name;
}

export function loadCustomWorkspaces(filePath) {
  if (!filePath || !existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.workspaces) ? parsed.workspaces : [];
    const seen = new Set();
    const clean = [];
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const path = typeof entry.path === 'string' ? entry.path.trim() : '';
      const pk = pathKey(path);
      if (!pk || seen.has(pk)) continue;
      seen.add(pk);
      const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim().slice(0, 80) : path;
      const updatedAt = Number(entry.updatedAt) || 0;
      clean.push({
        id: 'directory:' + pk,
        name,
        path,
        updatedAt
      });
    }
    return clean;
  } catch {
    return [];
  }
}

export function saveCustomWorkspace(filePath, { name, path }) {
  const cleanName = validateWorkspaceName(name);
  const cleanPath = typeof path === 'string' ? path.trim() : '';
  const pk = pathKey(cleanPath);
  if (!pk) throw Object.assign(new Error('请选择有效的本地文件夹路径。'), { status: 400 });

  const now = Date.now();
  const existing = loadCustomWorkspaces(filePath);
  const id = 'directory:' + pk;
  const next = [{ id, name: cleanName, path: cleanPath, updatedAt: now }];
  for (const row of existing) {
    if (pathKey(row.path) !== pk) next.push(row);
  }
  if (filePath) {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${now}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, workspaces: next }, null, 2), 'utf8');
    renameSync(tmp, filePath);
  }
  return { workspaceId: id, workspace: next[0] };
}
