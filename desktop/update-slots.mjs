import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { bundleLimit, readBundle } from './update-bundle.mjs';
import { atomicWrite, bundleFile, readRecord, writeRecord } from './update-storage.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const snapshotFolders = ['public', 'lib', 'desktop', 'scripts'];
const same = (name, a, b) => a.equals(b) || (/\.(?:m?js|cjs|css|html|json|svg|txt|md|ps1|py)$/i.test(name) &&
  a.toString().replaceAll('\r\n', '\n') === b.toString().replaceAll('\r\n', '\n'));

// Only independent browser assets can be swapped inside a live server. Modules
// imported by Node, including shared code under public/, need a fresh process.
export function changeKind(root, files) {
  const changed = new Set();
  const incoming = new Set();
  for (const [name, data] of files) {
    incoming.add(name);
    const path = join(root, name);
    if (!existsSync(path) || !same(name, readFileSync(path), Buffer.from(data, 'base64'))) changed.add(name);
  }
  for (const folder of snapshotFolders) {
    for (const entry of readdirSync(join(root, folder), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const name = relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/');
      if (!incoming.has(name)) changed.add(name);
    }
  }
  const names = [...changed];
  if (!names.length) return 'same';
  if (names.every(path => /^public\/.*\.css$/.test(path))) return 'style';
  const browserAsset = path => /^public\/(?:(?:app|workspace-copy|copy-[\w-]+|relay-transport|configuration(?:-[\w-]+)?|desktop-refresh|send-queue|conversation-[\w-]+|quick-settings|message|icons)\.js|.*\.(?:css|html|png|svg|webp|ico|woff2?))$/.test(path);
  if (names.every(browserAsset)) return 'page';
  if (names.every(path => /^(?:server\.mjs|scripts\/(?!cdp-port)|lib\/(?:cdp-|thread-(?!activity)|workspace-|relay-host|conversation-|managed-|web-))/.test(path) ||
    browserAsset(path))) return 'service';
  return 'desktop';
}

// A signed snapshot is reverified on every launch. Nothing is written inside
// Program Files, a .app, or the source checkout. A trial never replaces active
// until both the desktop and its service report a successful startup.
export function createUpdateSlots({ dir, base, temp = tmpdir() }) {
  const pkg = readRecord(join(base, 'package.json'));
  const file = join(dir, 'slots.json');
  const stored = readRecord(file, {});
  const state = stored.version === pkg.version ? stored : { version: pkg.version, floor: stored.floor || 0 };
  if (stored.version && stored.version !== pkg.version) writeRecord(file, state);
  const roots = new Set();
  let root = base;
  const save = () => writeRecord(file, state);
  const snapshot = () => ({ ...state, root });
  function compatible(files) {
    for (const [name, data] of files) {
      if (!/^desktop\/(?:bootstrap|update-(?:bundle|storage|slots))\.mjs$/.test(name)) continue;
      if (!same(name, readFileSync(join(base, name)), Buffer.from(data, 'base64'))) {
        throw Error('启动校验模块已变化，请先安装新版完整桌面包。');
      }
    }
  }
  function load(item) {
    const path = bundleFile(dir, item.id);
    if (lstatSync(path).size > bundleLimit) throw Error('更新包过大。');
    const bytes = readFileSync(path);
    if (sha(bytes) !== item.id) throw Error('暂存包内容已变化。');
    const data = readBundle(bytes, { trusted: item.trusted, pkg, unpack: true });
    compatible(data.files);
    if (data.build !== item.build) throw Error('暂存批次不一致。');
    return data;
  }
  function dispose(path) {
    if (!roots.has(path)) return;
    const modules = join(path, 'node_modules');
    if (lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(modules);
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    roots.delete(path);
  }
  function expand(item) {
    const { files } = load(item);
    const path = mkdtempSync(join(temp, 'morai-runtime-'));
    roots.add(path);
    try {
      for (const [name, content] of files) {
        const dest = join(path, name);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, Buffer.from(content, 'base64'), { flag: 'wx' });
      }
      writeFileSync(join(path, 'package.json'), JSON.stringify(pkg), { flag: 'wx' });
      symlinkSync(join(base, 'node_modules'), join(path, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      return path;
    } catch (err) { dispose(path); throw err; }
  }
  function fail(reason) {
    state.failure = { batch: state.trial?.batch || state.pending?.batch, reason };
    delete state.trial;
    delete state.pending;
    save();
  }
  function begin() {
    if (!state.pending || state.trial) throw Error('没有待启用的更新。');
    state.trial = state.pending;
    delete state.pending;
    save();
    return state.trial;
  }
  function boot() {
    if (state.trial) fail('上次更新未能完成启动，已退回原版本。');
    if (state.pending) {
      try { root = expand(begin()); return snapshot(); }
      catch (error) { fail(error.message); }
    }
    if (state.active) {
      try { root = expand(state.active); }
      catch (error) {
        state.failure = { batch: state.active.batch, reason: '已退回安装版。' + error.message };
        delete state.active;
        save();
      }
    }
    return snapshot();
  }
  function confirm(path = root) {
    if (!state.trial) return;
    const item = state.trial;
    writeRecord(file, { version: pkg.version, active: item, floor: item.build });
    state.floor = item.build;
    state.active = item;
    delete state.trial;
    delete state.failure;
    root = path;
  }
  function inspect(bytes, trusted) {
    const data = readBundle(bytes, { trusted, pkg, after: state.floor || 0, unpack: true });
    compatible(data.files);
    return { id: sha(bytes), trusted, build: data.build, title: data.title, kind: changeKind(root, data.files) };
  }
  function stage(bytes, trusted, batch) {
    if (state.pending || state.trial) throw Error('另一项更新正在启用。');
    const item = { ...inspect(bytes, trusted), batch };
    atomicWrite(bundleFile(dir, item.id), bytes);
    state.pending = item;
    delete state.failure;
    save();
    return item;
  }
  function activate() {
    const next = begin();
    try { return next.kind === 'same' ? root : expand(next); }
    catch (error) { fail(error.message); throw error; }
  }
  function cleanup() {
    for (const path of roots) { try { dispose(path); } catch {} }
  }
  return { boot, stage, inspect, activate, confirm, fail, snapshot, cleanup, dispose };
}
