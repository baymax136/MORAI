import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const invalid = message => Object.assign(new Error(message), { status: 400 });
export const noQuota = '聚合账号暂无可用额度，请在多账号管理中查看登录状态和重置时间。';

export function createAccountPool({ moraiData, accounts, client, readQuota, now = Date.now }) {
  const id = client + '-pool';
  const home = join(moraiData, id);
  const file = home + '.json';
  const ready = account => client === 'codex'
    ? existsSync(join(account.homeDir, 'auth.json')) : account.auth?.loggedIn;
  const blocked = new Map();
  const preferred = new Map();
  const snapshots = new Map();
  const quotaRequests = new Map();
  let enabled = false;
  let memberIds = [];
  let revision = '';
  function validate(ids, active) {
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length || (active && ids.length < 2)) {
      throw invalid('聚合模式需要至少两个不同的同类账号。');
    }
    const available = accounts();
    const homes = new Set();
    for (const id of ids) {
      const account = available.find(item => item.id === id && id !== client + '-pool' && item.client === client);
      if (!account) throw invalid('请选择当前电脑上的同类账号。');
      if (!active) continue;
      if (!ready(account)) throw invalid('请先登录或连接所选账号。');
      const dir = client === 'antigravity' ? account.userDataDir || account.homeDir : account.homeDir;
      const path = dir && existsSync(dir) ? realpathSync.native(dir) : dir;
      if (!path || homes.has(path) || (existsSync(home) && realpathSync.native(home) === path)) {
        throw invalid('请选择不同的登录目录。');
      }
      homes.add(path);
    }
  }
  if (existsSync(file)) {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      validate(data.memberIds, false);
      memberIds = data.memberIds;
      enabled = data.enabled === true && memberIds.length >= 2;
      revision = data.revision || '';
      for (const [id, until] of Object.entries(data.blocked ?? {})) {
        if (memberIds.includes(id) && Number.isFinite(until) && until > now()) blocked.set(id, until);
      }
    } catch { console.warn('账号聚合设置无效，已停用聚合入口。'); }
  }

  function persist(next) {
    mkdirSync(moraiData, { recursive: true });
    const tmp = file + '.' + randomUUID() + '.tmp';
    const limits = Object.fromEntries([...blocked].filter(([id, until]) => next.memberIds.includes(id) && until > now()));
    writeFileSync(tmp, JSON.stringify({ ...next, blocked: limits }) + '\n', { mode: 0o600 });
    renameSync(tmp, file);
  }

  function save(input) {
    if (typeof input?.enabled !== 'boolean') throw invalid('请选择是否开启聚合模式。');
    if (input.revision !== revision) throw Object.assign(new Error('账号池已变更，请刷新状态后重试。'), { status: 409 });
    validate(input.memberIds, input.enabled);
    const next = { enabled: input.enabled, memberIds: input.enabled ? [...input.memberIds] : [], revision: randomUUID() };
    persist(next);
    ({ enabled, memberIds, revision } = next);
    preferred.clear();
    snapshots.clear();
    quotaRequests.clear();
    for (const id of blocked.keys()) if (!memberIds.includes(id)) blocked.delete(id);
  }

  function members() {
    const all = accounts();
    return memberIds.map(id => all.find(a => a.id === id && a.client === client)).filter(Boolean);
  }

  function available(member) {
    return member && !(blocked.get(member.id) > now()) && ready(member);
  }

  function view() {
    return { enabled, revision, memberIds: [...memberIds], members: members().map(member => {
      const until = blocked.get(member.id);
      const quota = snapshots.get(member.id);
      return {
        id: member.id, label: member.label, available: !!available(member),
        blockedUntil: until > now() ? until : undefined,
        percent: quota?.percent, resetsAt: quota?.resetsAt,
        windows: quota?.windows, stale: quota?.stale
      };
    }) };
  }

  async function quota({ force = false } = {}) {
    const current = revision;
    if (enabled && readQuota) await Promise.all(members().map(async member => {
      const before = blocked.get(member.id);
      let pending = quotaRequests.get(member.id);
      if (!pending) {
        pending = Promise.resolve().then(() => readQuota(member.id, force));
        quotaRequests.set(member.id, pending);
      }
      let result;
      try { result = await pending; } catch { /* Keep the last known quota as stale. */ }
      finally { if (quotaRequests.get(member.id) === pending) quotaRequests.delete(member.id); }
      if (revision !== current) return;
      if (!Number.isFinite(result?.percent)) {
        const previous = snapshots.get(member.id);
        if (previous) snapshots.set(member.id, { ...previous, stale: true });
        return;
      }
      snapshots.set(member.id, result);
      if (client === 'kimi' && result.stale) return;
      if ((result.usedPercent >= 100 || (client !== 'codex' && result.percent === 0 && result.usedPercent == null)) && result.resetsAt * 1000 > now()) {
        blocked.set(member.id, result.resetsAt * 1000);
      } else if (client === 'kimi' && result.usedPercent >= 100 && !result.resetsAt) {
        blocked.set(member.id, Math.max(blocked.get(member.id) || 0, now() + 120_000));
      } else if (force && result.percent > 0 && before === blocked.get(member.id)) blocked.delete(member.id);
    }));
    const rows = view().members;
    return { pool: rows, available: rows.filter(m => m.available).length, updatedAt: now() };
  }

  function exhaust(member, error) {
    const snapshot = snapshots.get(member.id);
    const reset = Number(error?.resets_at ?? error?.resetsAt ?? (snapshot?.usedPercent >= 100 ? snapshot.resetsAt : 0));
    const seconds = Number(error?.resets_in_seconds);
    const until = reset * 1000 > now() ? reset * 1000 : now() + (seconds > 0 ? seconds * 1000 : 120_000);
    blocked.set(member.id, Math.max(until, blocked.get(member.id) ?? 0));
    try { persist({ enabled, memberIds, revision }); } catch { console.warn('无法写入账号额度恢复时间。'); }
  }

  function choose(threadId, tried = new Set()) {
    const candidates = members().filter(member => available(member) && !tried.has(member.id));
    return candidates.find(a => a.id === preferred.get(threadId)) ?? candidates[0];
  }

  function prefer(threadId, memberId) {
    preferred.set(threadId, memberId);
    if (preferred.size > 2048) preferred.delete(preferred.keys().next().value);
  }

  return {
    id, home, view, save, quota, choose, prefer, exhaust, available,
    enabled: () => enabled, includes: member => memberIds.includes(member)
  };
}
