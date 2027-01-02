const conflict = message => Object.assign(new Error(message), { status: 409 });
const gitPath = name => /(^|\/)\.git(\/|$)/i.test(name);
const largeFileBytes = 512 * 1024;

const gitRoot = name => name.match(/^(?:[^/]+\/)*?\.git(?=\/|$)/i)?.[0];

// A submodule can use a .git file pointing into another repository's metadata.
// Keep linked repositories together. Independent nested repositories can be
// chosen separately without omitting any objects within the selected .git.
function repositories(entries) {
  const roots = new Map();
  for (const item of entries) {
    if (!gitPath(item.name)) continue;
    const name = gitRoot(item.name);
    if (name === item.name && item.kind === 'file') return null;
    if (!roots.has(name)) roots.set(name, { name, files: 0, bytes: 0 });
    if (item.kind !== 'file') continue;
    const root = roots.get(name);
    root.files++;
    root.bytes += item.size;
  }
  return [...roots.values()];
}

function parentOf(name) {
  const slash = name.lastIndexOf('/');
  return slash < 0 ? '' : name.slice(0, slash);
}

// The picker operates on changed files and new empty directories. Non-empty
// directories are derived from the selected leaves, including existing parents
// that must be recreated inside the empty staging directory.
export function diffEntries(source, target) {
  const dirs = new Set();
  const files = new Map();
  for (const row of target) {
    const item = Array.isArray(row)
      ? { kind: row.length === 1 ? 'dir' : 'file', name: row[0], size: row[1], mtime: row[2] } : row;
    if (typeof item?.name !== 'string') throw conflict('目标目录清单无效，请重新比对。');
    if (item.kind === 'dir') dirs.add(item.name);
    else if (item.kind === 'file') files.set(item.name, item);
    else throw conflict('目标目录清单无效，请重新比对。');
  }
  const parents = new Set(source.map(item => parentOf(item.name)));
  const entries = [];
  let unchangedFiles = 0;
  let unchangedBytes = 0;
  for (const item of source) {
    if (item.kind === 'dir') {
      if (!dirs.has(item.name) && !parents.has(item.name)) entries.push({ ...item, change: 'added' });
      continue;
    }
    const existing = files.get(item.name);
    // utimes writes Date values with millisecond precision.
    if (existing && existing.size === item.size && Math.abs(existing.mtime - item.mtime) <= 1) {
      unchangedFiles++;
      unchangedBytes += item.size;
      continue;
    }
    entries.push({ ...item, change: existing ? 'updated' : 'added' });
  }
  return { entries, unchangedFiles, unchangedBytes };
}

function withParents(entries) {
  const result = [];
  const dirs = new Set();
  function ensureDir(name) {
    if (!name || dirs.has(name)) return;
    ensureDir(parentOf(name));
    dirs.add(name);
    result.push({ kind: 'dir', name });
  }
  for (const item of entries) {
    ensureDir(parentOf(item.name));
    result.push(item);
  }
  return result;
}

export function summarizePlan(threads, entries, sync) {
  let files = 0, bytes = 0, updatedFiles = 0, emptyDirs = 0, gitFiles = 0, gitBytes = 0;
  const largestFiles = [];
  for (const item of entries) {
    if (item.kind === 'dir') {
      if (sync) emptyDirs++;
      continue;
    }
    files++;
    bytes += item.size;
    if (item.change === 'updated') updatedFiles++;
    if (gitPath(item.name)) {
      gitFiles++;
      gitBytes += item.size;
    } else if (item.size >= largeFileBytes) {
      largestFiles.push({ name: item.name, size: item.size });
    }
  }
  largestFiles.sort((a, b) => b.size - a.size);
  return {
    threads: threads.length, files, bytes, gitFiles, gitBytes, emptyDirs,
    addedFiles: sync ? files - updatedFiles : 0, updatedFiles,
    largestFiles: largestFiles.slice(0, 5)
  };
}

export function reviewChoices(threads, entries, sync) {
  if (sync) return {
    changes: entries.map(({ kind, name, size, change }) => ({ kind, name, size: size || 0, change }))
  };
  return {
    threads: threads.map(({ id, title, blocked }) => ({ id, title: String(title || '未命名会话').slice(0, 180), blocked })),
    gitRepositories: repositories(entries),
    largeFiles: entries.filter(item => item.kind === 'file' && item.size >= largeFileBytes && !gitPath(item.name))
      .map(({ name, size }) => ({ name, size })).sort((a, b) => b.size - a.size)
  };
}

function stringSet(values) {
  if (!Array.isArray(values) || values.some(value => typeof value !== 'string' || !value)) {
    throw conflict('所选范围无效，请重新检查。');
  }
  return new Set(values);
}

// Only narrow the server's immutable scan. Client paths and IDs never become
// filesystem reads or provider requests on their own.
export function selectPlan(job, selection = {}) {
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) throw conflict('所选范围无效。');
  const allowed = job.sync ? ['selectedPaths'] : ['threadIds', 'excludedFiles', 'gitRepositories'];
  if (Object.keys(selection).some(key => !allowed.includes(key))) throw conflict('所选范围与当前传输类型不符。');
  let threads = job.threads;
  let entries = job.files;
  if (selection.threadIds !== undefined) {
    const ids = stringSet(selection.threadIds);
    threads = threads.filter(row => ids.has(row.id));
    if (threads.length !== ids.size) throw conflict('所选会话不在此工作区内或已不可用，请重新检查。');
  }
  if (!threads.length && !job.root) throw conflict('请至少选择一条会话。');
  if (selection.excludedFiles !== undefined) {
    const excluded = stringSet(selection.excludedFiles);
    if ([...excluded].some(gitPath)) throw conflict('Git 仓库必须完整复制，不能单独过滤其中的文件。');
    entries = entries.filter(item => item.kind !== 'file' || !excluded.has(item.name));
    if (job.files.length - entries.length !== excluded.size) throw conflict('排除的文件不在清单中，请重新检查。');
  }
  if (selection.gitRepositories !== undefined) {
    const selected = stringSet(selection.gitRepositories);
    const available = repositories(entries);
    if (!available || available.filter(repo => selected.has(repo.name)).length !== selected.size) {
      throw conflict('所选 Git 仓库不可用或包含关联工作树，请重新检查复制内容。');
    }
    entries = entries.filter(item => !gitPath(item.name) || selected.has(gitRoot(item.name)));
  }
  if (selection.selectedPaths !== undefined) {
    const paths = stringSet(selection.selectedPaths);
    const matched = new Set();
    entries = entries.filter(item => {
      let keep = false;
      for (let name = item.name; name; name = parentOf(name)) {
        if (paths.has(name)) { matched.add(name); keep = true; }
      }
      return keep;
    });
    if (!entries.length || matched.size !== paths.size) throw conflict('请选择本次比对中的文件或文件夹。');
  }
  const summary = summarizePlan(threads, entries, job.sync);
  return { threads, files: job.sync ? withParents(entries) : entries, summary };
}
