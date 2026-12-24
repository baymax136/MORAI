import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const watchedDirectories = ['lib/', 'public/', 'scripts/'];
const watchedFiles = new Set([
  'server.mjs', '启动 MORAI.cmd', '启动 MORAI CDP 模式.cmd', '启动 MORAI CDP 守护模式.cmd'
]);
const manifests = new Set(['package.json', 'package-lock.json']);
const normalized = path => String(path).replaceAll('\\', '/').replace(/^\.\//, '');

export function sourceUpdateKind(path) {
  const file = normalized(path);
  if (manifests.has(file)) return 'dependencies';
  if (watchedFiles.has(file) || watchedDirectories.some(directory => file.startsWith(directory))) return 'source';
}

// On Windows a first read of a script (e.g. Kimi's launcher) can emit a
// change for both the file and its parent. Ignore access time and attributes.
export function createSourceUpdateDetector(root) {
  const revisions = new Map();
  function record(file) {
    const info = lstatSync(join(root, file), { bigint: true, throwIfNoEntry: false });
    const previous = revisions.get(file);
    const current = info && (info.isDirectory() ? 'directory' : [info.ino, info.size, info.mtimeNs].join(':'));
    if (info) revisions.set(file, current);
    else revisions.delete(file);
    return previous !== current;
  }
  function scan(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const file = dir + entry.name;
      record(file);
      if (entry.isDirectory()) scan(file + '/');
    }
  }
  for (const file of [...watchedFiles, ...manifests]) record(file);
  for (const dir of watchedDirectories) {
    if (lstatSync(join(root, dir), { throwIfNoEntry: false })?.isDirectory()) scan(dir);
  }
  return path => {
    const file = normalized(path);
    const kind = sourceUpdateKind(file);
    if (!kind || file.split('/').includes('..')) return;
    try {
      if (record(file)) return kind;
    } catch (error) {
      // Renames and editor locks can make a path briefly inaccessible.
      // Leave the baseline intact for the next event, and keep the server up.
      console.warn('暂时无法核对运行文件变更', file, error.code);
    }
  };
}
