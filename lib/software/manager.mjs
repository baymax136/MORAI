import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { moraiVersion } from '../version.mjs';
import { engineOf, installPackage, latestPackage, newerVersion, packageInfo, softwareCatalog } from './packages.mjs';
import { inspectSoftware } from './probes.mjs';

const invalid = (message, status = 400) => Object.assign(Error(message), { status });
const interval = 12 * 3600000;
const formatError = '检查失败，请确认网络连接和安装源。';

export function createSoftwareManager({ dir, engines, archive, kimi, busy = () => '', inspect = inspectSoftware,
  latest = latestPackage, install = installPackage, info = packageInfo, now = Date.now }) {
  const file = join(dir, 'client-software.json');
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { /* New installation. */ }
  if (!data?.rows || !Array.isArray(data.alerts)) data = { rows: {}, alerts: [], watch: true };
  let job, pending, timer;
  const sources = new Map();
  function source(id) {
    if (!sources.has(id)) sources.set(id, info(id));
    return sources.get(id);
  }

  function save() {
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
      renameSync(temp, file);
    } finally { rmSync(temp, { force: true }); }
  }
  function alert(entry, detail) {
    data.alerts.unshift({ at: now(), id: randomUUID(), label: entry.label, detail });
    data.alerts.length = Math.min(data.alerts.length, 30);
  }
  const enabled = entry => engines.includes(engineOf(entry.id));
  function view() {
    return { moraiVersion, platform: process.platform, watch: data.watch, watchAll: !!data.watchAll,
      checkedAt: data.checkedAt, alerts: data.alerts,
      job: job && { ...job }, items: softwareCatalog.map(entry => ({
        id: entry.id, label: entry.id === 'codex' ? 'Codex / ChatGPT' : entry.label, cli: entry.cli,
        enabled: enabled(entry), ...source(entry.id), ...data.rows[entry.id]
      })) };
  }
  function updateLocal(entry, row) {
    sources.delete(entry.id);
    const old = data.rows[entry.id] || {};
    const version = row.installed && row.version || '';
    const changed = row.installed !== old.installed || version !== old.version;
    const next = { ...old, ...row, version, scannedAt: now() };
    if (changed) {
      if (old.version && version && version !== old.version) {
        alert(entry, '本机版本 ' + old.version + ' → ' + version + '，请运行适配测试。');
      }
      if (!row.test) { delete next.test; delete next.testedAt; }
    }
    if (row.test) {
      next.testedAt = now();
      if (row.test.status === 'fail' && (changed || old.test?.status !== 'fail')) alert(entry, row.test.detail);
    }
    if (!next.store) next.update = newerVersion(next.latest, next.version);
    data.rows[entry.id] = next;
    return next;
  }

  async function scan(entries, action, background) {
    const rows = await inspect(entries, { engines, archive, kimi, test: action === 'test' });
    for (const entry of entries) updateLocal(entry, rows.find(row => row.id === entry.id));
    if (action !== 'check') return;
    const queue = background && data.watchAll ? [...softwareCatalog] : [...entries];
    job.total = queue.length;
    async function worker() {
      while (queue.length) {
        const entry = queue.shift();
        const row = data.rows[entry.id] ??= {};
        try {
          const fresh = await latest(entry.id);
          const update = fresh.store ? fresh.update : newerVersion(fresh.latest, row.version);
          if (update && (!row.update || row.latest !== fresh.latest) ||
              (fresh.latest && row.latest && newerVersion(fresh.latest, row.latest))) {
            alert(entry, '安装源有新版本' + (fresh.latest ? ' ' + fresh.latest : '') + '，可升级后复测。');
          }
          Object.assign(row, fresh, { update, checkedAt: now(), checkError: '' });
        } catch { row.checkError = formatError; }
        job.done++;
      }
    }
    await Promise.all([worker(), worker()]);
    data.checkedAt = now();
  }

  async function apply(entry, action, authorized) {
    const { id } = entry;
    const tool = info(id);
    if (!tool.ready) throw Error(tool.requirement);
    const before = (await inspect([entry], { engines, archive, kimi }))[0];
    updateLocal(entry, before);
    if (before.installed !== (action === 'upgrade')) throw Error('安装状态已变化，请重新检测。');
    if (!entry.cli && before.installed && before.running !== false) throw Error('请先保存任务并完全退出该桌面客户端。');
    if (busy(engineOf(id))) throw Error('该客户端有任务正在运行，请结束后再操作。');
    if (!authorized()) throw Error('管理权限已失效。');
    await install(id, before.installed);
    const [after] = await inspect([entry], { archive, kimi, engines, test: enabled(entry) });
    const row = updateLocal(entry, after);
    if (!after.installed) throw Error('安装器已退出，暂未检测到客户端。请重启 MORAI 后重新检测。');
    if (before.version && (!after.version || !newerVersion(after.version, before.version))) {
      throw Error('未确认版本升级，请检查当前使用的程序路径与安装来源是否一致。');
    }
    if (row.store) row.update = false;
    job.message = entry.label + (after.version ? ' ' + after.version : ' 已检测到') +
      (enabled(entry) ? '。重启 MORAI 后可使用新版本。' : '。请在电脑端「选择引擎」中允许接入。');
  }

  function start(body, authorized = () => true, background = false) {
    const { action, id } = body ?? {};
    if (!body || Object.keys(body).some(key => !['action', 'id'].includes(key)) ||
        !['scan', 'check', 'test', 'install', 'upgrade', 'watch', 'watch-all', 'pause', 'ack'].includes(action)) throw invalid('无效的软件管理请求。');
    const entry = softwareCatalog.find(item => item.id === id);
    const installing = action === 'install' || action === 'upgrade';
    if ((id !== undefined && !entry) || (installing && !entry)) throw invalid('客户端无效。');
    if (pending) throw invalid('正在检测或安装软件，请稍后再试。', 409);
    if (!authorized()) throw invalid('管理权限已失效。', 403);
    if (['ack', 'watch', 'watch-all', 'pause'].includes(action)) {
      if (action === 'ack') data.alerts = [];
      else { data.watch = action !== 'pause'; data.watchAll = action === 'watch-all'; data.nextCheck = 0; }
      save();
      if (data.watch && action !== 'ack') tick();
      return view();
    }
    const entries = entry ? [entry] : background ? softwareCatalog.filter(enabled) : softwareCatalog;
    job = { action, id, running: true, done: 0, total: entries.length, startedAt: now() };
    pending = Promise.resolve().then(async () => {
      if (installing) await apply(entry, action, authorized);
      else await scan(entries, action, background);
      if (action === 'check' && !entry) data.nextCheck = now() + interval;
      save();
    }).catch(error => {
      job.error = installing && !error.code && !error.path ? error.message : '操作未完成，请检查客户端与本机权限。';
    }).finally(() => {
      job.running = false;
      pending = undefined;
    });
    if (!background) return view();
  }

  function tick() {
    if (pending || !data.watch || (!engines.length && !data.watchAll)) return;
    const online = !(data.nextCheck > now());
    if (online) data.nextCheck = now() + interval;
    start({ action: online ? 'check' : 'scan' }, undefined, true);
  }

  return {
    view, start, tick, alerts: () => data.alerts,
    installing: id => !!job?.running && ['install', 'upgrade'].includes(job.action) && (!id || job.id === id),
    wait: () => pending,
    monitor() {
      if (timer) return;
      const first = setTimeout(tick, 60000);
      timer = setInterval(tick, 30 * 60000);
      first.unref();
      timer.unref();
    }
  };
}
