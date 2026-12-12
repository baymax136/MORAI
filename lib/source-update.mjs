const watchedDirectories = ['lib/', 'public/', 'scripts/'];
const watchedFiles = new Set([
  'server.mjs', '启动 MORAI.cmd', '启动 MORAI CDP 模式.cmd', '启动 MORAI CDP 守护模式.cmd'
]);

export function sourceUpdateKind(path) {
  const file = String(path).replaceAll('\\', '/').replace(/^\.\//, '');
  if (file === 'package.json' || file === 'package-lock.json') return 'dependencies';
  if (watchedFiles.has(file) || watchedDirectories.some(directory => file.startsWith(directory))) return 'source';
}
