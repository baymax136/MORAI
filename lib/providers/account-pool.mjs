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
  // Explicit choices outlive a stream reconnect. The temporary fallback used
  // by quota recovery must never rewrite another conversation's preference.
  const choices = new Map();
  const transitions = new Map();
  const snapshots = new Map();
  const quotaRequests = new Map();
  let enabled = false;
  let memberIds = [];
  let revision = '';
  // A legacy pool and its existing bindings both start without an order
  // revision. Upgrading alone must not hand a conversation to another account.
  let orderRevision;
  // One outcome per quota incident. Never count successive exhausted
  // candidates as separate attempts or a protected pause as an execution.
  const outcomes = new Map();
  const outcomeKinds = ['continued', 'unavailable', 'paused', 'attachments'];
  const today = () => Math.floor(now() / 86400000);
  function recentOutcomes() {
    for (const day of outcomes.keys()) if (day <= today() - 30 || day > today()) outcomes.delete(day);
    return [...outcomes];
  }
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
      orderRevision = data.orderRevision;
      if (Array.isArray(data.outcomes)) for (const entry of data.outcomes.slice(-30)) {
        if (!Array.isArray(entry) || !Number.isInteger(entry[0])) continue;
        const counts = entry[1];
        outcomes.set(entry[0], Object.fromEntries(outcomeKinds.map(k => [k,
          Number.isSafeInteger(counts?.[k]) && counts[k] > 0 ? counts[k] : 0])));
      }
      for (const [key, choice] of data.threadChoices ?? []) {
        if (typeof key === 'string' && choice?.revision && (!choice.memberId || memberIds.includes(choice.memberId))) choices.set(key, choice);
      }
      for (const [key, events] of data.transitions ?? []) {
        if (typeof key === 'string' && Array.isArray(events)) transitions.set(key, events.slice(-10));
      }
      for (const [id, until] of Object.entries(data.blocked ?? {})) {
        if (memberIds.includes(id) && Number.isFinite(until) && until > now()) blocked.set(id, until);
      }
    } catch { console.warn('账号聚合设置无效，已停用聚合入口。'); }
  }

  function persist(next) {
    mkdirSync(moraiData, { recursive: true });
    const tmp = file + '.' + randomUUID() + '.tmp';
    const limits = Object.fromEntries([...blocked].filter(([id, until]) => next.memberIds.includes(id) && until > now()));
    const threadChoices = [...choices].filter(([, v]) => next.enabled && (!v.memberId || next.memberIds.includes(v.memberId)));
    writeFileSync(tmp, JSON.stringify({ ...next, blocked: limits, threadChoices,
      outcomes: next.enabled ? recentOutcomes() : [], transitions: next.enabled ? [...transitions] : [] }) + '\n', { mode: 0o600 });
    renameSync(tmp, file);
  }

  function save(input) {
    if (typeof input?.enabled !== 'boolean') throw invalid('请选择是否开启聚合模式。');
    if (input.revision !== revision) throw Object.assign(new Error('账号池已变更，请刷新状态后重试。'), { status: 409 });
    validate(input.memberIds, input.enabled);
    const next = { enabled: input.enabled, memberIds: input.enabled ? [...input.memberIds] : [], revision: randomUUID() };
    next.orderRevision = next.revision;
    persist(next);
    ({ enabled, memberIds, revision, orderRevision } = next);
    preferred.clear();
    for (const [key, value] of choices) if (!enabled || value.memberId && !memberIds.includes(value.memberId)) choices.delete(key);
    if (!enabled) { transitions.clear(); outcomes.clear(); }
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
    return { enabled, revision, reorderExisting: true, memberIds: [...memberIds], members: members().map(member => {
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
    try { persist({ enabled, memberIds, revision, orderRevision }); } catch { console.warn('无法写入账号额度恢复时间。'); }
  }

  function choose(threadId, tried = new Set()) {
    const candidates = members().filter(member => available(member) && !tried.has(member.id));
    const choice = choices.get(threadId);
    if (choice) return candidates.find(a => a.id === choice.memberId) ?? candidates[0];
    return candidates.find(a => a.id === preferred.get(threadId)) ?? candidates[0];
  }

  function threadView(threadId) {
    const choice = choices.get(threadId);
    const names = new Map(members().map(m => [m.id, m.label]));
    const events = (transitions.get(threadId) ?? []).map(({ at, kind, from, to }) =>
      ({ at, kind, from: names.get(from), to: names.get(to) }));
    const daily = recentOutcomes();
    const summary = Object.fromEntries(outcomeKinds.map(k => [k, daily.reduce((sum, [, v]) => sum + (v[k] || 0), 0)]));
    return { memberId: choice?.memberId || '', revision: choice?.revision || '', events, summary };
  }
  function selectThread(threadId, input) {
    if (!enabled || !threadId || typeof threadId !== 'string' || threadId.length > 512 ||
        typeof input.memberId !== 'string') throw invalid('请选择有效的聚合会话和成员。');
    const before = choices.get(threadId);
    if (revision !== input.revision || (before?.revision || '') !== input.threadRevision) {
      throw Object.assign(new Error('会话首选或账号池已改变，请重新载入。'), { status: 409 });
    }
    if (input.memberId && !available(members().find(m => m.id === input.memberId))) throw invalid('该账号已不可用，请刷新额度。');
    choices.set(threadId, { memberId: input.memberId, revision: randomUUID() });
    try { persist({ enabled, memberIds, revision, orderRevision }); }
    catch (error) {
      if (before) choices.set(threadId, before);
      else choices.delete(threadId);
      throw error;
    }
    preferred.delete(threadId);
    return threadView(threadId);
  }
  function record(threadId, kind, from, to) {
    if (!enabled || !threadId) return;
    const events = transitions.get(threadId) ?? [];
    if (kind === 'resolved' && !needsReview(threadId)) return;
    if (outcomeKinds.includes(kind) && events.at(-1)?.kind === 'quota') {
      const day = today(), counts = outcomes.get(day) || {};
      counts[kind] = (counts[kind] || 0) + 1;
      outcomes.set(day, counts);
    }
    transitions.delete(threadId);
    const event = { at: Math.max(now(), (events.at(-1)?.at || 0) + 1), kind, from, to };
    transitions.set(threadId, [...events.slice(-9), event]);
    if (transitions.size > 256) transitions.delete(transitions.keys().next().value);
    // A failed diagnostic write must not turn an accepted send into a retry.
    try { persist({ enabled, memberIds, revision, orderRevision }); }
    catch { console.warn('账号交接状态暂时无法保存。'); }
    return event.at;
  }
  function needsReview(threadId) {
    return ['quota', 'paused', 'attachments', 'unavailable', 'checking'].includes(transitions.get(threadId)?.at(-1)?.kind);
  }

  function prefer(threadId, memberId) {
    preferred.set(threadId, memberId);
    if (preferred.size > 2048) preferred.delete(preferred.keys().next().value);
  }

  return {
    id, home, view, save, quota, choose, prefer, exhaust, available,
    threadView, selectThread, record, needsReview, hasChoice: key => choices.has(key),
    enabled: () => enabled, includes: member => memberIds.includes(member), orderRevision: () => orderRevision
  };
}
