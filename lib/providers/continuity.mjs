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
import { exhaustedQuotaMessage } from '../../public/error-text.js';
import { noQuota } from './account-pool.mjs';
import { defaultCapabilities } from './base.mjs';

const conflict = message => Object.assign(new Error(message), { status: 409, beforeSend: true });
const continuation = '继续完成最后一个尚未完成的用户任务。先核对当前工作区，保留已有成果，不重复已完成的命令。';
const keyFor = path => 'directory:' + pathKey(path);
const busy = track => !!(track?.sending || track?.waiting || track?.switching || track?.state?.active ||
  track?.state?.approvals?.length || track?.state?.questions?.length || track?.state?.otherRequests);
const labels = { kimi: 'Kimi Code', antigravity: 'Antigravity', codex: 'Codex' };

export function terminalQuota(turn) {
  const error = turn?.error;
  return turn?.status === 'failed' && !error?.willRetry &&
    !/请求过于频繁|rate.limit|temporar|频率|限流|retrying/i.test(error?.message ?? error) && !!exhaustedQuotaMessage(error);
}

// A MORAI thread has one live native session and immutable prior segments.
// Imported conversations don't create or prompt a native client until the user sends.
export function createContinuityProvider({ client, moraiData, pool, lookup, uploads, onActivity, storageName }) {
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
  function createRow(title, cwd, accountId, history) {
    return { id: randomUUID(), title: title || '新会话', cwd, workspaceId: keyFor(cwd),
      workspace: basename(cwd) || cwd, accountId, updatedAt: Date.now(), ...(history ? { history: store(history) } : {}) };
  }
  function rowFor(key) {
    const row = rows.get(key);
    if (!row) throw conflict('会话不存在。');
    return row;
  }
  function member(row) {
    if (!pool) return { id: row.accountId, label: lookup(row.accountId)?.accountLabel };
    if (row.accountId && pool.includes(row.accountId)) pool.prefer(row.id, row.accountId);
    return pool.choose(row.id);
  }
  function provider(row, historyOnly = false) {
    const value = (historyOnly || !pool || pool.includes(row.accountId)) && lookup(row.accountId);
    if (!value || value.client !== client || value.id === id) throw conflict('原账号不可用，请先恢复原账号或将其加入聚合。');
    return value;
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
    const view = { ...state, ...mergeHistory(historyView(base), clean(row, state)), agent: id, threadId: row.id,
      title: row.title, connection: 'live', cdp: false, managed: false, active: !!(track.waiting || track.switching || state?.active),
      turnId: state?.turnId || row.id, canSend: !track.switching && !track.sending, historyCursor: null,
      approvals: state?.approvals ?? [], questions: state?.questions ?? [], otherRequests: state?.otherRequests ?? 0,
      commands: state?.commands ?? [], progress: state?.progress ?? [], error: track.error || state?.error };
    if (pool) view.pool = { id: row.accountId, label: track.label, notice: track.notice, switching: !!track.switching };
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
        const fresh = last && last.id !== track.before && !last.queued && !state.active;
        if (track.waiting && fresh && ['completed', 'failed', 'interrupted'].includes(last.status)) {
          track.waiting = false;
          if (pool && terminalQuota(last) && !track.cancelled && !track.switching &&
              !state.approvals?.length && !state.questions?.length && !state.otherRequests) {
            track.switching = true;
            void switchAccount(track, last.error).catch(error => { track.error = error.message; })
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
  async function snapshot(row, track) {
    const base = track?.base ?? archive(row);
    if (!row.nativeId) return base;
    const page = await readConversation(provider(row, true), row.nativeId, track?.state);
    const history = clean(row, page);
    return mergeHistory(base, history);
  }
  async function bind(track, next, automatic, body) {
    const { row, epoch } = track;
    const target = lookup(next.id);
    if (!target || target.client !== client) throw conflict('目标客户端未连接。');
    let history = track.base;
    if (row.nativeId) {
      history = portableHistory(await snapshot(row, track));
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
    const created = await target.createThread({ name: row.title, cwd: row.cwd, workspaceId });
    if (!created?.threadId) throw conflict('目标客户端没有返回新会话编号。');
    if (track.epoch !== epoch) return;
    if (client === 'antigravity') await target.activate(created.threadId, {});
    if (row.settings?.permissionMode) await target.setSettings(created.threadId, { permissionMode: row.settings.permissionMode });
    if (row.settings?.model || row.settings?.effort) {
      await target.setSettings(created.threadId, { model: row.settings.model, effort: row.settings.effort });
    }
    if (track.epoch !== epoch) return;
    const seeded = prompt !== text;
    update(row, { accountId: next.id, nativeId: created.threadId, history: store(history),
      seeded, automatic, firstText: text, updatedAt: Date.now() });
    track.link?.end();
    track.link = undefined;
    track.base = history;
    track.state = undefined;
    track.label = next.label;
    if (pool) pool.prefer(row.id, next.id);
    attach(track);
    return { ...body, text: prompt };
  }
  async function deliver(track, body, epoch) {
    if (!body || track.epoch !== epoch) return;
    const { row } = track;
    const files = body.attachments?.length ? await uploads.resolve(row.id, body.attachments) : [];
    const attachments = [];
    for (const file of files) attachments.push(await uploads.upload(row.nativeId, file.name, () => readFile(file.path)));
    if (track.epoch !== epoch) return;
    track.before = track.state?.turns?.at(-1)?.id;
    track.waiting = true;
    track.switching = false;
    emit(track);
    try { await provider(row).send(row.nativeId, { ...body, attachments }); }
    catch (error) { track.waiting = false; throw error; }
  }
  async function switchAccount(track, error, unsent) {
    const { row, epoch } = track;
    const old = pool.view().members.find(m => m.id === row.accountId);
    if (!old) throw conflict(noQuota);
    pool.exhaust(old, error);
    track.tried.add(old.id);
    const next = pool.choose(row.id, track.tried);
    if (!next) throw conflict(noQuota);
    if (track.withFiles || track.state?.items?.some(item => item.queueState || item.status === 'inProgress')) {
      throw conflict('存在附件、排队消息或未完成的操作，请在原会话核对后继续。');
    }
    track.notice = old.label + ' 额度用完，正在切换至 ' + next.label;
    emit(track);
    const prompt = await bind(track, next, !unsent, unsent || {});
    if (track.epoch !== epoch) return;
    track.notice = '已切换至 ' + next.label + '，已交接会话记录';
    await deliver(track, prompt, epoch);
  }
  async function send(key, body) {
    const track = trackFor(key);
    const { row, epoch } = track;
    if (busy(track)) throw conflict('请等待当前任务结束后再发送。');
    track.sending = true;
    track.error = track.notice = '';
    track.cancelled = false;
    track.withFiles = !!(body.attachments?.length || body.references?.length);
    track.tried.clear();
    try {
      const next = member(row);
      if (!next) throw conflict(noQuota);
      const outgoing = !row.nativeId || row.accountId !== next.id ? await bind(track, next, false, body) : body;
      if (track.epoch !== epoch) return;
      attach(track);
      update(row, { updatedAt: Date.now(), preview: body.text?.slice(0, 130) || '' });
      await deliver(track, outgoing, epoch);
    } catch (error) {
      if (pool && error.beforeSend && terminalQuota({ status: 'failed', error })) {
        track.switching = true;
        try { await switchAccount(track, error, body); } finally { track.switching = false; }
      } else throw error;
    } finally { track.sending = false; emit(track); }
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
    getCapabilities: () => defaultCapabilities({ quota: !!pool, createWorkspace: !!pool, createThread: !!pool }),
    listThreads: pool ? poolList : listThreads, findThread: key => rows.get(key), busy: () => [...tracks.values()].some(busy),
    uses: accountId => [...rows.values()].some(row => row.accountId === accountId),
    restartBlocker: () => [...tracks.values()].some(track => track.sending || track.switching)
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
    async interrupt(key) {
      const track = trackFor(key);
      track.cancelled = true;
      track.epoch++;
      track.waiting = false;
      if (!track.switching && track.row.nativeId) await delegate('interrupt')(key, { turnId: track.state?.turnId });
      emit(track);
    },
    approve: delegate('approve'), answer: delegate('answer'), getSettings: delegate('getSettings'),
    async setSettings(key, body) {
      await delegate('setSettings')(key, body);
      const row = rowFor(key);
      const settings = { ...row.settings };
      for (const key of ['model', 'effort', 'permissionMode']) if (typeof body[key] === 'string') settings[key] = body[key];
      update(row, { settings });
    },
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
