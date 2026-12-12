import { open, readdir, realpath } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { attachmentType } from '../public/attachment-types.js';
import { matchesImage } from './attachments.mjs';

const packageSegment = /^[\w-][\w.-]*$/;
const maxIconBytes = 1024 * 1024;

export function iconFiles(root, ...paths) {
  const files = paths.filter(path => typeof path === 'string' && path);
  return typeof root === 'string' && isAbsolute(root) && files.length ? { root, files } : undefined;
}

export function pluginIconFiles(plugin, marketplace, home) {
  if (plugin.source?.type === 'local') {
    return iconFiles(plugin.source.path, plugin.interface?.composerIcon, plugin.interface?.logo, plugin.interface?.logoDark);
  }
  const parts = [marketplace, plugin.name];
  if (!home || !parts.every(part => typeof part === 'string' && packageSegment.test(part))) return undefined;
  return { root: join(home, 'plugins', 'cache', ...parts), version: plugin.localVersion ?? plugin.version, manifest: true };
}

async function readContainedFile(root, path, limit) {
  try {
    const actualRoot = await realpath(root);
    const filename = await realpath(resolve(root, path));
    const child = relative(actualRoot, filename);
    if (!child || child === '..' || child.startsWith('..' + sep) || isAbsolute(child)) return null;
    const file = await open(filename, 'r');
    try {
      const info = await file.stat();
      const { size } = info;
      if (!info.isFile() || size < 1 || size > limit) return null;
      const bytes = Buffer.alloc(size);
      const { bytesRead } = await file.read(bytes, 0, size, 0);
      return bytesRead === size ? bytes : null;
    } finally { await file.close(); }
  } catch { return null; }
}

async function manifestIcons(root) {
  const bytes = await readContainedFile(root, '.codex-plugin/plugin.json', 256 * 1024);
  if (!bytes) return [];
  try {
    const manifest = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    const style = manifest.interface ?? {};
    return [style.composerIcon, style.logo, style.logoDark].filter(path => typeof path === 'string' && path);
  } catch { return []; }
}

async function readIconFiles(root, files) {
  for (const path of new Set(files)) {
    const svg = extname(path).toLowerCase() === '.svg';
    const type = svg ? 'image/svg+xml' : attachmentType(path)?.mime;
    if (!type?.startsWith('image/')) continue;
    const bytes = await readContainedFile(root, path, maxIconBytes);
    if (!bytes) continue;
    if (svg ? /<svg(?:\s|>)/i.test(bytes.toString('utf8', 0, 4096)) : matchesImage(type, bytes)) return { type, bytes };
  }
  return null;
}

async function readCachedIcon({ root, version }) {
  const cached = await readdir(root, { withFileTypes: true }).catch(() => []);
  const versions = cached.filter(entry => entry.isDirectory() && packageSegment.test(entry.name)).map(entry => entry.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  if (versions.includes(version)) versions.unshift(version);
  for (const name of new Set(versions)) {
    const folder = join(root, name);
    const icon = await readIconFiles(folder, await manifestIcons(folder));
    if (icon) return icon;
  }
  return null;
}

export async function readReferenceIcon(sources) {
  for (const source of sources ?? []) {
    const icon = source.manifest ? await readCachedIcon(source) : await readIconFiles(source.root, source.files);
    if (icon) return icon;
  }
  return null;
}
