import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { homedir } from 'node:os';
import { emptyHistory, historyPrompt, historyView, mergeHistory, portableHistory, readConversation } from '../portable-history.mjs';
import { textPage } from '../reply-content.mjs';
import { pathKey } from '../thread-index.mjs';
import { planImports } from '../conversation-import.mjs';
import { saveCustomWorkspace, loadCustomWorkspaces, validateWorkspaceName } from '../custom-workspaces.mjs';
import { workspaceDirectory } from '../create-native.mjs';
import { CLIENT_DEFAULT_PERMISSION_MODES, codexPermissionModeToAppServer, normalizeClientEntry, poolDefaults } from '../client-defaults.mjs';
import { exhaustedQuotaMessage, localizeError } from '../../public/error-text.js';
import { noQuota } from './account-pool.mjs';
import { defaultCapabilities } from './base.mjs';

const conflict = message => Object.assign(new Error(message), { status: 409, beforeSend: true });
const continuation = '继续完成最后一个尚未完成的用户任务。先核对当前工作区，保留已有成果，不重复已完成的命令。';
const keyFor = path => 'directory:' + pathKey(path);
const busy = track => !!(track?.sending || track?.saving || track?.waiting || track?.switching || track?.state?.active ||
  track?.state?.approvals?.length || track?.state?.questions?.length || track?.state?.otherRequests ||
  track?.state?.turns?.some(turn => turn.queued));
const labels = { kimi: 'Kimi Code', antigravity: 'Antigravity', codex: 'Codex' };

export function terminalQuota(turn) {
  const error = turn?.error;
  if (turn?.status !== 'failed' || turn.willRetry || error?.willRetry || error?.data?.willRetry || error?.data?.details?.willRetry ||
      /请求过于频繁|rate.limit|temporar|频率|限流|retrying/i.test(error?.message ?? error)) return false;
  // The same Kimi limit can arrive as a raw KAP rejection, structured ACP
  // details, or the localized terminal error from the transcript.
  return [error, error?.data, error?.data?.details].some(value =>
    value && (exhaustedQuotaMessage(value) || exhaustedQuotaMessage(localizeError(value, ''))));
}

// A MORAI thread has one live native session and immutable prior segments.
// Imported conversations don't create or prompt a native client until the user sends.
export function createContinuityProvider({ client, moraiData, pool, lookup, uploads, onActivity, storageName, getClientDefaults }) {
  const id = client + (pool ? '-pool' : '-inbox');
  const accountLabel = pool ? '聚合' : '已接收';
  const home = join(moraiData, storageName || id);
  const indexFile = join(home, 'threads.json');
  const workspaceFile = join(home, 'folders.json');
  const rows = new Map();
  const tracks = new Map();
  const streamAgents = new WeakMap();
  const memberWorkspaces = new Map();
  let closed = false;
  if (existsSync(indexFile)) {
    for (const row of JSON.parse(readFileSync(indexFile, 'utf8'))) rows.set(row.id, row);
  }
  function write(file, data) {
    mkdirSync(home, { recursive: true });
    const temp = file + '.' + randomUUID() + '.tmp';
    writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
    renameSync(temp, file);
  }
  function commit(list) {
    const next = new Map(rows);
    for (const row of list) next.set(row.id, row);
    write(indexFile, [...next.values()]);
    for (const row of list) rows.set(row.id, row);
  }
  function update(row, change) {
    if (closed || !rows.has(row.id)) throw conflict('会话已关闭。');
    const next = { ...row, ...change };
    commit([next]);
    Object.assign(row, next);
    rows.set(row.id, row);
  }
  function store(history) {
    const key = randomUUID() + '.json';
    write(join(home, key), history);
    return key;
  }
  function archive(row) {
    return row.history ? JSON.parse(readFileSync(join(home, row.history), 'utf8')) : emptyHistory();
  }
  function discardArchives(files) {
    for (const row of rows.values()) files.delete(row.history);
    for (const file of files) {
      if (!/^[a-f0-9-]{36}\.json$/.test(file)) continue;
      try { rmSync(join(home, file), { force: true }); } catch { /* already unlinked from the index */ }
    }
  }
  function importConversations(list, accountId, summary) {
    const plan = planImports({
      list, archive,
      existing: [...rows.values()].filter(row => pool || row.accountId === accountId).map(row => ({ ...row })),
      create: (title, cwd) => createRow(title, cwd, accountId),
      locked: row => row.nativeId || row.seeded || busy(tracks.get(row.id))
    });
    const added = new Set(), obsolete = new Set();
    try {
      for (const row of plan.changes) {
        if (!plan.histories.has(row.id)) continue;
        if (row.history) obsolete.add(row.history);
        row.history = store(plan.histories.get(row.id));
        added.add(row.history);
      }
      if (plan.changes.length) commit(plan.changes);
    } catch (error) {
      discardArchives(added);
      throw error;
    }
    for (const row of plan.changes) {
      const track = tracks.get(row.id);
      if (!track) continue;
      Object.assign(track.row, row);
      rows.set(row.id, track.row);
      if (plan.histories.has(row.id)) {
        track.base = plan.histories.get(row.id);
        emit(track);
      }
    }
    discardArchives(obsolete);
    if (summary) Object.assign(summary, plan.stats);
    return plan.ids;
  }
  const isPooled = accountId => !!pool || accountId === client + '-pool';
  function createRow(title, cwd, accountId, history) {
    return { id: randomUUID(), title: title || '新会话', cwd, workspaceId: keyFor(cwd),
      ...(isPooled(accountId) ? { settings: poolDefaults(client, getClientDefaults) } : {}),
      workspace: basename(cwd) || cwd, accountId, updatedAt: Date.now(), ...(history ? { history: store(history) } : {}) };
  }
  function rowFor(key) {
    const row = rows.get(key);
    if (!row) throw conflict('会话不存在。');
    return row;
  }
  const reordered = row => pool && row.nativeId && (row.orderRevision !== pool.orderRevision() ||
    pool.hasChoice(row.id) && pool.choose(row.id)?.id !== row.accountId);
  function member(row) {
    if (!pool) return { id: row.accountId, label: lookup(row.accountId)?.accountLabel };
    // Preserve a quota fallback only until the next explicit pool save.
    if (row.accountId && !reordered(row) && pool.includes(row.accountId)) {
      pool.prefer(row.id, row.accountId);
    }
    return pool.choose(row.id);
  }
  function availableProvider(row, historyOnly = false) {
    const value = (historyOnly || !pool || pool.includes(row.accountId)) && lookup(row.accountId);
    if (value?.client === client && value.id !== id) return value;
  }
  function provider(row, historyOnly = false) {
    const value = availableProvider(row, historyOnly);
    if (!value) throw conflict('原账号不可用，请先恢复原账号或将其加入聚合。');
    return value;
  }
  function settingsFor(row) {
    // Older, unsent pool rows did not have a settings snapshot.
    return row.settings ?? (!row.nativeId && isPooled(row.accountId) ? poolDefaults(client, getClientDefaults) : {});
  }
  function displaySettings(settings) {
    const { permissionMode, permissions, ...fields } = settings;
    if (client === 'codex') {
      const preset = codexPermissionModeToAppServer(permissionMode);
      const profile = permissions || preset?.permissions;
      if (preset) fields.approvalPolicy = preset.approvalPolicy;
      if (profile) fields.permissionProfile = profile;
      if (profile === ':danger-full-access') fields.sandboxMode = 'dangerFullAccess';
    } else if (permissionMode) fields.currentPermission = permissionMode;
    return fields;
  }
  async function getSettings(key, approvalOnly = false) {
    const row = rowFor(key);
    if (!isPooled(row.accountId)) return delegate('getSettings')(key, approvalOnly);
    const bound = row.nativeId && availableProvider(row);
    if (bound) {
      if (client === 'antigravity') await bound.activate(row.nativeId, {});
      return bound.getSettings(row.nativeId, approvalOnly);
    }
    // Reading a picker must not create a native session or assign the next account.
    const settings = settingsFor(row);
    if (approvalOnly && client !== 'codex') {
      return { desktopPermissions: {
        current: settings.permissionMode || '',
        modes: CLIENT_DEFAULT_PERMISSION_MODES[client].map(mode => mode.id)
      } };
    }
    const next = member(row);
    const target = next && lookup(next.id);
    let catalog;
    try { catalog = await target?.getNewThreadSettings?.(row.cwd); }
    catch (error) {
      if (client === 'codex') throw error;
    }
    if (client === 'codex' && !catalog) throw conflict('请先启用 Codex 聚合。');
    return { models: [], ...catalog, draft: true,
      current: { ...catalog?.current, ...displaySettings(settings) } };
  }
  async function setSettings(key, body) {
    const row = rowFor(key);
    if (!isPooled(row.accountId)) {
      await delegate('setSettings')(key, body);
      return;
    }
    const fields = client === 'codex' ? ['model', 'effort', 'serviceTier', 'approvalPolicy', 'permissions']
      : ['model', 'effort', 'permissionMode'];
    const patch = Object.fromEntries(fields.filter(field => Object.hasOwn(body ?? {}, field)).map(field => [field, body[field]]));
    if (!Object.keys(patch).length || Object.values(patch).some(value => typeof value !== 'string')) {
      throw Object.assign(new Error('无效的聚合会话设置。'), { status: 400 });
    }
    const previous = settingsFor(row);
    const normalized = normalizeClientEntry(client + '-pool', patch, { permissionMode: '', model: '', effort: '', ...previous });
    const settings = Object.fromEntries(Object.entries(normalized).filter(([, value]) => value));
    const track = trackFor(key);
    if (track.sending || track.switching || track.saving) throw conflict('正在发送消息、切换账号或保存设置，请稍后重试。');
    const target = row.nativeId && availableProvider(row);
    track.saving = true;
    try {
      if (target) {
        if (client === 'antigravity') await target.activate(row.nativeId, {});
        await target.setSettings(row.nativeId, body);
      }
      update(row, { settings });
    } finally {
      track.saving = false;
      emit(track);
    }
  }
  function clean(row, page) {
    if (!page || !row.seeded) return page;
    const items = page.items.flatMap(item => {
      if (item.kind !== 'userMessage' || !item.text?.startsWith('以下是 MORAI 保存的历史')) return [item];
      const text = item.text.split('\n\n本次任务\n').at(-1);
      if (row.automatic) return [];
      return [{ ...item, text: text === item.text ? row.firstText : text, textLength: undefined }];
    });
    return { ...page, items };
  }
  function trackFor(key) {
    if (tracks.has(key)) return tracks.get(key);
    const row = rowFor(key);
    const track = { id: key, row, base: archive(row), clients: new Set(), tried: new Set(), epoch: 0 };
    tracks.set(key, track);
    return track;
  }
  function listThreads() {
    const workspaces = new Map([...memberWorkspaces.values(), ...loadCustomWorkspaces(workspaceFile)]
      .map(w => [keyFor(w.path), { id: keyFor(w.path), path: w.path, name: w.name, count: 0 }]));
    const threads = [...rows.values()].map(row => {
      const { id, title, workspaceId, workspace, cwd, updatedAt, pinned } = row;
      const ws = workspaces.get(workspaceId) ?? { id: workspaceId, name: workspace, path: cwd, count: 0 };
      ws.count++;
      workspaces.set(workspaceId, ws);
      return { id, title, workspaceId, workspace: ws.name, updatedAt, pinned, running: busy(tracks.get(id)), preview: row.preview || '' };
    }).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt);
    return { threads, workspaces: [...workspaces.values()] };
  }
  async function poolList({ activityOnly = false } = {}) {
    if (activityOnly) {
      // The activity scan already reads each native index. Supply the durable
      // binding even before anyone has reopened the stream after a restart.
      const index = listThreads();
      for (const thread of index.threads) {
        const { accountId, nativeId } = rows.get(thread.id);
        if (nativeId && pool.includes(accountId)) thread.binding = { accountId, nativeId };
        if (!thread.running && pool.needsReview(thread.id)) {
          thread.pending = 'attention';
          thread.review = 'handoff';
        }
      }
      return index;
    }
    const first = pool.choose('');
    const target = first && lookup(first.id);
    if (target?.listThreads) {
      const index = await target.listThreads({ overview: true }).catch(() => null);
      if (index) {
        memberWorkspaces.clear();
        for (const ws of index.workspaces) if (ws.path) memberWorkspaces.set(keyFor(ws.path), ws);
      }
    }
    return listThreads();
  }
  function emit(track) {
    if (closed || !tracks.has(track.id)) return;
    const { row, state, base } = track;
    const view = { ...displaySettings(settingsFor(row)), ...state, ...mergeHistory(historyView(base), clean(row, state)), agent: id, threadId: row.id,
      title: row.title, connection: 'live', cdp: false, managed: false, active: !!(track.waiting || track.switching || state?.active),
      turnId: state?.turnId || row.id, canSend: !track.switching && !track.sending, historyCursor: null,
      approvals: state?.approvals ?? [], questions: state?.questions ?? [], otherRequests: state?.otherRequests ?? 0,
      commands: state?.commands ?? [], progress: state?.progress ?? [], error: track.error || state?.error };
    if (pool) {
      const bound = row.nativeId && pool.includes(row.accountId);
      view.pool = { ...(bound && { id: row.accountId, label: track.label }), notice: track.notice, switching: !!track.switching,
        choice: pool.threadView(row.id), review: pool.needsReview(row.id) && !busy(track) };
      if (reordered(row) && !busy(track)) {
        const next = pool.choose(row.id);
        if (next && next.id !== row.accountId) view.pool.nextId = next.id;
      }
    }
    if (track.error) {
      const turnId = 'pause-' + row.id;
      view.turns.push({ id: turnId, status: 'failed', error: track.error });
    }
    onActivity?.(track, view);
    const payloads = new Map();
    for (const client of track.clients) {
      if (client.writableEnded || client.writableNeedDrain) continue;
      const agent = streamAgents.get(client) || id;
      if (!payloads.has(agent)) payloads.set(agent, 'event: state\ndata: ' + JSON.stringify({ ...view, agent }) + '\n\n');
      client.write(payloads.get(agent));
    }
    clearTimeout(track.idle);
    if (!busy(track) && !track.clients.size) track.idle = setTimeout(() => dispose(track), 15000).unref();
  }
  function dispose(track) {
    clearTimeout(track.idle);
    track.epoch++;
    tracks.delete(track.id);
    track.link?.end();
  }
  function attach(track) {
    const { row } = track;
    if (!row.nativeId || track.link) return;
    const target = provider(row);
    track.label = target.accountLabel || target.label;
    const link = Object.assign(new EventEmitter(), {
      writeHead() {},
      write(data) {
        if (track.link !== link || !data.startsWith('event: state')) return true;
        const state = JSON.parse(data.split('\ndata: ')[1]);
        track.state = state;
        const last = state.turns?.at(-1);
        const start = track.start;
        if (start && !start.seen) {
          // The first history page can arrive after send(). An old completed
          // KAP prompt is not evidence that this request reached Kimi.
          if (state.active || state.approvals?.length || state.questions?.length || state.otherRequests ||
              state.items?.some(item => item.requestId === start.id) ||
              last && last.id !== track.before && (!last.promptId || last.promptId === start.id)) {
            start.seen = true;
            start.resolve();
          } else if (last && !last.queued) track.before = last.id;
        }
        const fresh = last && last.id !== track.before && !last.queued && !state.active;
        if (track.waiting && fresh && ['completed', 'failed', 'interrupted'].includes(last.status)) {
          track.waiting = false;
          if (pool && terminalQuota(last) && !track.cancelled && !track.switching && track.sending !== 'followup' &&
              !state.approvals?.length && !state.questions?.length && !state.otherRequests) {
            track.switching = true;
            void switchAccount(track, last.error).catch(error => { track.notice = ''; track.error = error.message; })
              .finally(() => { track.switching = false; emit(track); });
          }
        }
        emit(track);
        return true;
      },
      end() { if (!link.writableEnded) { link.writableEnded = true; link.emit('close'); } }
    });
    track.link = link;
    try { target.stream(row.nativeId, link); }
    catch (error) { track.link = undefined; link.end(); throw error; }
  }
  async function snapshot(row, track, handoff = false) {
    const base = track?.base ?? archive(row);
    if (!row.nativeId) return base;
    const target = provider(row, true);
    const live = track?.state;
    let page;
    if (handoff && client === 'kimi' && target.withHistorySession) {
      // Use Kimi's checked export: older tools missing a result are marked
      // interrupted only after a later turn ended. Merging the entire live
      // window back in would restore those stale inProgress flags.
      page = await target.withHistorySession(session =>
        readConversation(target, row.nativeId, undefined, { session }), row.nativeId);
      const last = live?.turns?.at(-1);
      if (last?.provisional && last.status === 'failed' && !page.turns.some(turn => turn.id === last.id || turn.promptId === last.id)) {
        // A rejected prompt can exist only in the ACP/KAP view.
        page = mergeHistory(page, { turns: [last], items: live.items.filter(item => item.turnId === last.id) });
      } else if (terminalQuota(last) && (page.turns.at(-1)?.id !== last.id || !terminalQuota(page.turns.at(-1)))) {
        throw conflict('尚未核对到本轮的额度错误，请检查原会话后继续。');
      }
    } else page = await readConversation(target, row.nativeId, live);
    if (handoff && reordered(row) && row.preview && !page.items.some(item => item.kind === 'userMessage')) {
      throw conflict('尚未读取到原账号的对话记录，消息未发送。请稍后重试。');
    }
    const history = clean(row, page);
    return mergeHistory(base, history);
  }
  async function applyMemberSettings(target, nativeId, settings) {
    if (client === 'codex') return;
    const { permissionMode, ...model } = settings;
    if (permissionMode) await target.setSettings(nativeId, { permissionMode });
    if (Object.keys(model).length) await target.setSettings(nativeId, model);
  }
  async function bind(track, next, automatic, body) {
    const { row, epoch } = track;
    const target = lookup(next.id);
    if (!target || target.client !== client) throw conflict('目标客户端未连接。');
    let history = track.base;
    if (row.nativeId) {
      history = portableHistory(await snapshot(row, track, true));
      if (automatic && (!history.items.some(item => item.kind === 'userMessage') ||
          (!row.automatic && !history.items.some(item => item.kind === 'userMessage' && item.turnId === history.turns.at(-1)?.id)))) {
        throw conflict('尚未确认原始指令，已暂停续跑。');
      }
      if (automatic && history.turns.at(-1)?.status === 'failed') {
        Object.assign(history.turns.at(-1), { status: 'continued', error: '' });
      }
    }
    const text = automatic ? continuation : body.text || '';
    const prompt = historyPrompt(history, text);
    if (track.epoch !== epoch) return;
    let workspaceId = row.workspaceId;
    if (client === 'antigravity' && target.createWorkspace) {
      const workspace = await target.createWorkspace({ name: row.workspace, path: row.cwd });
      workspaceId = workspace.workspaceId;
    }
    if (track.epoch !== epoch) return;
    const pooled = isPooled(row.accountId);
    const settings = settingsFor(row);
    const created = await target.createThread({ name: row.title, cwd: row.cwd, workspaceId },
      pooled ? { poolSettings: settings } : undefined);
    if (!created?.threadId) throw conflict('目标客户端没有返回新会话编号。');
    if (track.epoch !== epoch) return;
    if (pooled && created.defaultsWarning) throw conflict(created.defaultsWarning);
    if (client === 'antigravity') await target.activate(created.threadId, {});
    if (!created.settingsApplied) await applyMemberSettings(target, created.threadId, settings);
    if (track.epoch !== epoch) return;
    // A failed copy must leave the original account and failed turn intact.
    const outgoing = await prepareMessage(row.id, created.threadId, { ...body, text: prompt });
    if (track.epoch !== epoch) return;
    const seeded = prompt !== text;
    const previous = row.history;
    update(row, { accountId: next.id, nativeId: created.threadId, history: store(history), settings,
      ...(pool && { orderRevision: pool.orderRevision() }),
      seeded, automatic, firstText: text, updatedAt: Date.now() });
    if (previous) discardArchives(new Set([previous]));
    track.link?.end();
    track.link = undefined;
    track.base = history;
    track.state = undefined;
    track.applied = true;
    track.label = next.label;
    if (pool) pool.prefer(row.id, next.id);
    attach(track);
    return outgoing;
  }
  async function copyAttachments(from, to, ids) {
    const files = ids?.length ? await uploads.resolve(from, ids) : [];
    const attachments = [];
    for (const file of files) attachments.push(await uploads.upload(to, file.name, () => readFile(file.path)));
    return attachments;
  }
  async function prepareMessage(from, to, body) {
    try { return { ...body, attachments: await copyAttachments(from, to, body.attachments) }; }
    catch (cause) {
      throw Object.assign(new Error('附件未能转交给当前账号，消息尚未发送。请重新添加附件。', { cause }),
        { beforeSend: true, status: 400 });
    }
  }
  async function deliver(track, body, epoch, attempt) {
    if (!body || track.epoch !== epoch) return;
    const { row } = track;
    // Kimi owns steering and its queue. A follow-up must leave the original
    // turn's completion marker, quota history and account binding intact.
    const target = provider(row);
    if (attempt) attempt.dispatched = true;
    const submit = () => target.send(row.nativeId, body, attempt?.controller.signal);
    if (track.sending === 'followup') return submit();
    track.before = track.state?.turns?.at(-1)?.id;
    track.waiting = true;
    track.switching = false;
    const start = attempt && body.requestId && { id: body.requestId, ...Promise.withResolvers() };
    track.start = start;
    emit(track);
    try {
      await submit();
      // KAP can acknowledge a POST without ever starting a turn. Don't issue
      // a confirmed receipt until a native event (including queuing) arrives.
      if (start) await start.promise;
    } catch (error) {
      if (track.epoch === epoch) track.waiting = false;
      throw error;
    }
  }
  async function switchAccount(track, error, unsent, attempt, exhaustedId = track.row.accountId) {
    const epoch = track.epoch;
    try { return await handoff(track, error, unsent, attempt, exhaustedId); }
    catch (failure) {
      if (track.epoch === epoch && !track.cancelled) {
        pool.record(track.id, failure.message === noQuota ? 'unavailable' :
          track.handoffFiles === null ? 'attachments' : 'paused', track.row.accountId);
      }
      throw failure;
    }
  }
  async function handoff(track, error, unsent, attempt, exhaustedId) {
    const { row, epoch } = track;
    while (track.epoch === epoch) {
      const old = pool.view().members.find(m => m.id === exhaustedId);
      if (!old) throw conflict(noQuota);
      pool.exhaust(old, error);
      track.tried.add(old.id);
      const next = pool.choose(row.id, track.tried);
      const handoffAt = pool.record(row.id, 'quota', old.id, next?.id);
      if (!next) throw conflict(noQuota);
      const current = track.state?.turns?.at(-1)?.id;
      if (track.handoffFiles === null) throw conflict('当前消息含无法自动转交的附件或引用，请在原会话核对后继续。');
      if (track.state?.items?.some(item => item.queueState ||
          item.status === 'inProgress' && (client !== 'kimi' || !item.turnId || item.turnId === current))) {
        throw conflict('存在排队消息或未完成的操作，请在原会话核对后继续。');
      }
      track.switching = true;
      track.notice = old.label + ' 额度用完，正在切换至 ' + next.label;
      emit(track);
      try {
        const prompt = await bind(track, next, !unsent, unsent ?? { attachments: track.handoffFiles });
        if (track.epoch !== epoch) return;
        track.notice = '已切换至 ' + next.label + '，已交接会话记录';
        await deliver(track, prompt, epoch, attempt);
        // The replacement can fail immediately, before the original send
        // resolves. A late acknowledgement cannot resolve a newer pause.
        if (track.epoch === epoch && !track.cancelled && row.accountId === next.id &&
            pool.threadView(row.id).events.at(-1)?.at === handoffAt) pool.record(row.id, 'continued', old.id, next.id);
        return;
      } catch (rejection) {
        // A backup can reject the prompt before even creating a native turn.
        // Only a definite quota rejection permits trying another member.
        if (client !== 'kimi' || !rejection.beforeSend || !terminalQuota({ status: 'failed', error: rejection })) throw rejection;
        error = rejection;
        exhaustedId = next.id;
      }
    }
  }
  async function send(key, body) {
    const track = trackFor(key);
    const { row, epoch } = track;
    const followUp = client === 'kimi' && row.nativeId && (track.waiting || track.state?.active) &&
      (body.delivery === 'immediate' || body.delivery === 'queue') && !track.cancelled &&
      !track.sending && !track.switching && !track.saving && track.state?.canSend !== false &&
      !track.state?.approvals?.length && !track.state?.questions?.length && !track.state?.otherRequests;
    if (busy(track) && !followUp) throw conflict('请等待当前任务结束后再发送。');
    track.sending = followUp ? 'followup' : 'start';
    let timer;
    try {
      if (client !== 'kimi') return await dispatch(track, body, epoch);
      const attempt = { controller: new AbortController() };
      const deadline = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          if (track.start?.seen) return resolve();
          // Invalidate late binding, settings and attachment completions before
          // releasing the send lock. Never interrupt a running model turn.
          attempt.controller.abort();
          if (track.epoch === epoch) track.epoch++;
          if (!followUp) {
            track.waiting = false;
            track.switching = false;
          }
          reject(Object.assign(new Error(attempt.dispatched
            ? '发送超时，未确认 Kimi 是否收到消息，请核对会话。' : '发送超时，消息尚未提交给 Kimi。'),
            { beforeSend: !attempt.dispatched }));
        }, 45_000).unref();
      });
      return await Promise.race([dispatch(track, body, epoch, attempt), deadline]);
    } finally {
      clearTimeout(timer);
      track.start?.resolve();
      track.start = undefined;
      track.sending = false;
      emit(track);
    }
  }
  async function dispatch(track, body, epoch, attempt) {
    const { row } = track;
    if (track.sending === 'followup') {
      // Steering and queued messages may end up in different native turns.
      if (track.handoffFiles?.length || body.attachments?.length || body.references?.length) track.handoffFiles = null;
      emit(track);
      update(row, { updatedAt: Date.now(), preview: body.text?.slice(0, 130) || '' });
      return deliver(track, await prepareMessage(row.id, row.nativeId, body), epoch, attempt);
    }
    track.error = track.notice = '';
    track.cancelled = false;
    // Only reuse this request's pool-scoped upload IDs. Never recover files
    // from native session paths, transcript URLs or earlier requests.
    track.handoffFiles = body.references?.length || client !== 'kimi' && body.attachments?.length
      ? null : body.attachments?.slice() ?? [];
    track.tried.clear();
    const next = member(row);
    if (!next) {
      pool?.record(row.id, 'unavailable', row.accountId);
      throw conflict(noQuota);
    }
    const previousAccount = row.accountId;
    try {
      let outgoing;
      if (!row.nativeId || row.accountId !== next.id) {
        const changing = reordered(row);
        if (changing) {
          track.switching = true;
          track.notice = '正在按新顺序切换至 ' + next.label;
          emit(track);
        }
        try {
          outgoing = await bind(track, next, false, body);
        } finally {
          if (changing && (track.epoch === epoch || track.cancelled)) {
            track.switching = false;
            track.notice = row.accountId === next.id ? '已切换至 ' + next.label + '，已交接会话记录' : '';
          }
        }
      } else if (pool && row.settings && Object.keys(row.settings).length && (!track.applied || client === 'antigravity')) {
        // ACP sessions can be recreated after an idle disconnect. Antigravity's
        // controls belong to the foreground conversation and can move between sends.
        const target = provider(row);
        if (client === 'antigravity') await target.activate(row.nativeId, {});
        await applyMemberSettings(target, row.nativeId, row.settings);
        if (track.epoch !== epoch) return;
        track.applied = true;
      }
      if (track.epoch !== epoch) return;
      attach(track);
      outgoing ??= await prepareMessage(row.id, row.nativeId, body);
      if (track.epoch !== epoch) return;
      update(row, { updatedAt: Date.now(), preview: body.text?.slice(0, 130) || '',
        ...(pool && { orderRevision: pool.orderRevision() }) });
      await deliver(track, outgoing, epoch, attempt);
      if (pool && track.epoch === epoch && !track.cancelled && row.accountId === next.id && !track.switching &&
          !terminalQuota(track.state?.turns?.at(-1) ?? {})) {
        pool.record(row.id, previousAccount && previousAccount !== next.id ? 'switched' : 'resolved', previousAccount, next.id);
      }
    } catch (error) {
      if (track.epoch === epoch && pool && !track.start?.seen && error.beforeSend && terminalQuota({ status: 'failed', error })) {
        track.switching = true;
        try { await switchAccount(track, error, body, attempt, next.id); }
        finally { if (track.epoch === epoch || track.cancelled) track.switching = false; }
      } else throw error;
    }
  }
  function delegate(method) {
    return (key, ...args) => {
      const row = rowFor(key);
      const target = provider(row);
      if (!row.nativeId || typeof target[method] !== 'function') throw conflict('请先发送消息以连接会话。');
      return target[method](row.nativeId, ...args);
    };
  }
  function archivedItem(row, itemId) {
    const base = tracks.get(row.id)?.base ?? archive(row);
    return base.items.find(item => item.id === itemId);
  }
  async function readItemPage(key, itemId, file = 0, offset = 0) {
    const row = rowFor(key);
    const item = archivedItem(row, itemId);
    if (!item) return row.nativeId ? provider(row).readItemPage(row.nativeId, itemId, file, offset) : null;
    const value = item.kind === 'fileChange' ? item.changes[file]?.diff
      : ['commandExecution', 'tool'].includes(item.kind) ? item.output : item.text;
    return textPage(value, offset);
  }
  async function readCommandDetail(key, itemId) {
    const row = rowFor(key);
    const item = archivedItem(row, itemId);
    if (!item) return row.nativeId ? provider(row).readCommandDetail(row.nativeId, itemId) : null;
    if (item.kind !== 'commandExecution') return null;
    return { id: item.id, command: item.text, title: item.label, status: item.status, duration: item.duration,
      exitCode: item.exitCode, output: item.output ?? '', truncated: !!item.truncated };
  }
  const readFullHistory = key => snapshot(rowFor(key), tracks.get(key));
  return {
    id, client, home, accountLabel, isDefaultAccount: false, label: labels[client] + ' · ' + accountLabel,
    modeLabel: () => pool ? '聚合模式' : '跨电脑副本',
    phoneCapabilities(endpoint, key) {
      const row = rows.get(key);
      const target = row?.nativeId && availableProvider(row);
      const mode = pool ? '聚合模式' : '跨电脑副本';
      const info = target?.phoneCapabilities?.(endpoint, row.nativeId);
      if (!info) return { mode, remoteControl: false, operations: [['当前账号', '连接会话后显示实际使用的账号和连接能力。']] };
      return { ...info, mode: [mode, target.accountLabel, info.mode].filter(Boolean).join(' · '), remoteControl: false };
    },
    getCapabilities: () => defaultCapabilities({ quota: !!pool, createWorkspace: !!pool, createThread: !!pool }),
    listThreads: pool ? poolList : listThreads, findThread: key => rows.get(key), busy: () => [...tracks.values()].some(busy),
    threadBusy: key => busy(tracks.get(key)),
    poolChanged(key) { const track = tracks.get(key); if (track) emit(track); },
    uses: accountId => [...rows.values()].some(row => row.accountId === accountId),
    restartBlocker: () => [...tracks.values()].some(track => track.sending || track.switching || track.saving)
      ? '正在发送消息或交接会话' : '',
    async createWorkspace(body) {
      const path = await workspaceDirectory(body.path, body.createFolder === true);
      saveCustomWorkspace(workspaceFile, { name: validateWorkspaceName(body.name), path });
      return { workspaceId: keyFor(path) };
    },
    async createThread(body) {
      if (!pool) throw conflict('请从另一台电脑复制会话。');
      const selected = listThreads().workspaces.find(w => w.id === body.workspaceId);
      const cwd = await workspaceDirectory(body.cwd || selected?.path || homedir(), false);
      const row = createRow(body.name, cwd);
      commit([row]);
      return { threadId: row.id, workspaceId: row.workspaceId };
    },
    importConversations,
    // Keep the legacy route available for old links and orphaned accounts.
    visibleInPicker: get => !!pool || [...rows.values()].some(row => !row.accountId || get(row.accountId)?.client !== client),
    importedHistory: key => archive(rowFor(key)),
    stream(key, response, agent = id) {
      const track = trackFor(key);
      streamAgents.set(response, agent);
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
      track.clients.add(response);
      const timer = setInterval(() => response.write('event: heartbeat\ndata: {}\n\n'), 15000).unref();
      response.once('close', () => { clearInterval(timer); track.clients.delete(response); emit(track); });
      if (pool && track.row.nativeId && !pool.includes(track.row.accountId)) {
        void snapshot(track.row, track).then(page => { track.base = page; })
          .catch(error => { track.error = error.message; }).finally(() => emit(track));
      } else {
        try { attach(track); } catch (error) { track.error = error.message; }
      }
      emit(track);
    },
    readFullHistory,
    readHistoryPage: async key => ({ ...historyView(await readFullHistory(key)), cursor: null }),
    activate: async key => attach(trackFor(key)),
    readQuota: options => pool?.quota(options) ?? {},
    send,
    ...(client === 'kimi' && {
      promote: delegate('promote'),
      async cancelQueued(key, body) {
        const { nativeId } = rowFor(key);
        const draft = await delegate('cancelQueued')(key, body);
        return { ...draft, attachments: await copyAttachments(nativeId, key, draft.attachments) };
      }
    }),
    async interrupt(key) {
      const track = trackFor(key);
      track.cancelled = true;
      track.epoch++;
      track.start?.resolve();
      track.waiting = false;
      if (track.switching && pool?.needsReview(key)) pool.record(key, 'cancelled');
      if (!track.switching && track.row.nativeId) await delegate('interrupt')(key, { turnId: track.state?.turnId });
      emit(track);
    },
    approve: delegate('approve'), answer: delegate('answer'), getSettings, setSettings,
    readCommandDetail, readItemPage,
    readReferences: async () => [],
    async renameThread(key, title) { update(rowFor(key), { title }); },
    async setPin(key, pinned) { update(rowFor(key), { pinned }); return listThreads(); },
    async deleteThread(key) {
      if (busy(tracks.get(key))) throw conflict('请先停止当前任务。');
      const history = rows.get(key)?.history;
      if (tracks.has(key)) dispose(tracks.get(key));
      write(indexFile, [...rows.values()].filter(row => row.id !== key));
      rows.delete(key);
      if (history) discardArchives(new Set([history]));
      return listThreads();
    },
    async close() {
      closed = true;
      for (const track of tracks.values()) {
        for (const response of track.clients) response.end();
        dispose(track);
      }
    }
  };
}
