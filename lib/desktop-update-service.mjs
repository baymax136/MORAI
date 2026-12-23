import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { readBundle } from '../desktop/update-bundle.mjs';
import { bundleFile, readRecord } from '../desktop/update-storage.mjs';

export function blockingWork({ copying, sending, recording, terminal, backup, activities = [] }) {
  if (copying) return '工作区正在转移或等待确认';
  if (backup) return '配置正在备份或恢复';
  if (terminal) return '网页终端仍在连接';
  if (recording) return '正在录音或转写';
  if (sending || activities.some(agent => agent.threads?.some(thread =>
    !['unread', 'complete'].includes(thread.status) && !(thread.status === 'running' && thread.restartSafe)))) {
    return '会话运行中或有待处理的请求';
  }
  return '';
}

function entry(type, body) {
  return { type, body, gzip: gzipSync(body) };
}

// Rebuild only routes already allowed by this server. Never resolve filenames
// supplied by a network request. A failed verification leaves the whole old
// in-memory map intact.
export function createLiveAssets(staticFiles, paths) {
  let current;
  function replace(incoming) {
    const page = createHash('sha256'), style = createHash('sha256');
    const updates = new Map();
    for (const [route, path] of paths) {
      const old = staticFiles.get(route);
      const body = incoming ? incoming.get(path) : old.body;
      if (!body) throw Error('页面资源不完整，已保留原页面。');
      (path.endsWith('.css') ? style : page).update(path).update(body);
      if (!body.equals(old.body)) updates.set(route, entry(old.type, body));
    }
    const revision = { page: page.digest('hex').slice(0, 16), style: style.digest('hex').slice(0, 16) };
    for (const route of ['/', '/settings']) {
      const original = updates.get(route) || staticFiles.get(route);
      const mark = '<meta name="morai-desktop-assets" content="' + revision.page + '/' + revision.style + '">';
      updates.set(route, entry(original.type, Buffer.from(original.body.toString('utf8').replace('<head>', '<head>' + mark))));
    }
    for (const [route, value] of updates) staticFiles.set(route, value);
    current = revision;
    return revision;
  }
  replace();
  function apply(dir, batch, pkg) {
    const { trial } = readRecord(join(dir, 'slots.json'), {});
    if (!trial || trial.batch !== batch || !['page', 'style'].includes(trial.kind)) throw Error('没有匹配的页面更新。');
    const bytes = readFileSync(bundleFile(dir, trial.id));
    if (createHash('sha256').update(bytes).digest('hex') !== trial.id) throw Error('页面更新内容已变化。');
    const { files } = readBundle(bytes, { pkg, trusted: trial.trusted, unpack: true });
    return replace(new Map(files.filter(([name]) => name.startsWith('public/')).map(([path, data]) => [path, Buffer.from(data, 'base64')])));
  }
  return { apply, revision: () => current };
}
