import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { localizeError } from '../../../public/error-text.js';
import { DatabaseSync } from 'node:sqlite';
import { readAllCodexTurns, readCodexTurnPage, usingCodexServer, workspaceDirectory } from '../../create-native.mjs';
import { loadCustomWorkspaces, saveCustomWorkspace, validateWorkspaceName } from '../../custom-workspaces.mjs';
import { createManagedThreads } from '../../managed-threads.mjs';
import { takeQueuedMessage } from '../../queued-message.mjs';
import { answerPayload, pendingQuestions } from '../../questions.mjs';
import { codexPendingAction } from '../../conversation-activity.mjs';
import { remainingQuota } from '../../rate-limits.mjs';
import { createReferenceCatalog, publicReference, referenceIds, resolveReferences, selectedReferences } from '../../references.mjs';
import { replyItemPage } from '../../reply-content.mjs';
import { createSettingsCatalog, validateThreadSettings } from '../../settings-catalog.mjs';
import { threadActivity } from '../../thread-activity.mjs';
import { prepareCodexCatalog, isSubagent } from '../../codex-catalog.mjs';
import { buildThreadIndex, desktopSidebar, pathKey } from '../../thread-index.mjs';
import { applyThreadPins, setPinnedThread, setThreadPinOverride } from '../../thread-pins.mjs';
import { codexPlaceholderName, codexThreadTitle, createCodexThreadNaming } from '../../thread-titles.mjs';
import { approvalDecision, commandDetail, loadedReplyItem, mergeSavedTurns, pendingApprovals, projectTurns, recordedTurnStatuses, threadRunning, threadSettings, transcript } from '../../transcript.mjs';
import { codexModelDefaults, codexPermissionModeToAppServer, codexStartSettings, poolDefaults } from '../../client-defaults.mjs';
import { listConfiguredMcpForClient } from '../../mcp-manager.mjs';
import { searchTranscriptFiles } from '../../thread-search.mjs';
import { collectThreadArtifacts } from '../../workspace-files.mjs';
import { defaultCapabilities } from '../base.mjs';
import { showPoolHandoffs } from './pool.mjs';

export function createCodexAccountProvider({
  id,
  label = 'Codex',
  accountLabel = '默认',
  isDefaultAccount = false,
  workspaceMode = 'isolated',
  sharedHome,
  home,
  codexBinary,
  moraiData,
  uploads,
  onActivity,
  pool,
  getClientDefaults
}) {
  if (!id || !home) throw new Error('Codex 账号缺少必需的 id 或 home 目录。');
  mkdirSync(home, { recursive: true });
  const effectiveSharedHome = !isDefaultAccount && workspaceMode === 'shared' ? sharedHome : undefined;
  const pinsPath = moraiData ? join(moraiData, `thread-pins-${id}.json`) : undefined;
  const workspacesPath = moraiData
    ? join(moraiData, effectiveSharedHome ? 'workspaces-codex-shared.json' : `workspaces-${id}.json`)
    : join(home, 'morai-workspaces.json');
  const appServer = pool?.control ?? ((work, onEvent) => usingCodexServer(codexBinary, home, work, onEvent));
  // A pool owns the history, while model availability and workspace requirements
  // come from the member running the thread.
  const catalogs = new Map();
  function settingsCatalog(cwd, threadId = '') {
    const accountHome = pool?.choose(threadId)?.homeDir || home;
    if (!catalogs.has(accountHome)) catalogs.set(accountHome, createSettingsCatalog(codexBinary, accountHome));
    return catalogs.get(accountHome)(cwd);
  }
  const referenceCatalog = createReferenceCatalog(codexBinary, home);
  const tracks = new Map();
  const readHistoryCache = new Map();
  const deferredSends = new Map();
  const drainingDeferred = new Set();
  let catalog = null;
  let quotaCache = null;
  let mcpCache = { at: 0, servers: [] };

  function readMcpServers(cwd) {
    const now = Date.now();
    if (mcpCache.cwd === cwd && now - mcpCache.at < 8000) return mcpCache.servers;
    mcpCache = { at: now, cwd, servers: listConfiguredMcpForClient('codex', home, cwd) };
    return mcpCache.servers;
  }

  const observing = track => Boolean(track?.clients.size);
  const managed = createManagedThreads(appServer, updateManaged, tid => observing(tracks.get(tid)), false,
    tid => threadActivity(findThread(tid)?.rollout_path), pool);

  function openCatalog() {
    if (catalog) return catalog;
    const dbPath = join(home, 'state_5.sqlite');
    if (!existsSync(dbPath)) return null;
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const { listThreads, listSubagents, findThread } = prepareCodexCatalog(db);
      const listProjectsStmt = db.prepare('SELECT id, name, updated_at_ms FROM projects');
      const listProjectRootsStmt = db.prepare('SELECT project_id, path FROM project_roots ORDER BY position');
      catalog = { db, listThreads, listProjects: listProjectsStmt, listProjectRoots: listProjectRootsStmt, findThread, listSubagents };
      return catalog;
    } catch {
      try { db?.close(); } catch {}
      return null;
    }
  }

  function findThread(threadId) {
    const row = openCatalog()?.findThread.get(threadId);
    return row && (!pool || pool.owns(row.rollout_path)) ? row : null;
  }

  function listSubagentsSync(parentId) {
    return openCatalog()?.listSubagents(parentId) ?? [];
  }

  function listThreadsSync() {
    const ownSidebar = desktopSidebar(join(home, '.codex-global-state.json'));
    const sharedSidebar = effectiveSharedHome ? desktopSidebar(join(effectiveSharedHome, '.codex-global-state.json')) : null;
    const sidebar = {
      ...(sharedSidebar ?? {}),
      ...(ownSidebar ?? {}),
      'local-projects': {
        ...(sharedSidebar?.['local-projects'] ?? {}),
        ...(ownSidebar?.['local-projects'] ?? {})
      }
    };
    const index = openCatalog();
    let rows = index ? index.listThreads.all() : [];
    if (pool) rows = rows.filter(row => pool.owns(row.rollout_path));
    for (const row of rows) {
      if (isSubagent(row)) continue;
      const track = tracks.get(row.id);
      const st = managed.state(row.id) ?? (track?.managed ? track.state : undefined);
      Object.assign(row, codexPendingAction(st, track));
      const activity = threadActivity(row.rollout_path);
      row.running = st ? threadRunning(st) : activity.running;
      row.resultAt = activity.resultAt;
      row.nativeRead = Boolean(row.readTurn && row.readTurn === activity.turnId && !activity.running);
    }
    let projects = index ? index.listProjects.all() : [];
    let projectRoots = index ? index.listProjectRoots.all() : [];
    if (effectiveSharedHome) {
      const sharedDbPath = join(effectiveSharedHome, 'state_5.sqlite');
      if (existsSync(sharedDbPath)) {
        let sdb;
        try {
          sdb = new DatabaseSync(sharedDbPath, { readOnly: true });
          const sharedProjects = sdb.prepare('SELECT id, name, updated_at_ms FROM projects').all();
          const sharedProjectRoots = sdb.prepare('SELECT project_id, path FROM project_roots ORDER BY position').all();
          const existingIds = new Set(projects.map(p => p.id));
          for (const proj of sharedProjects) {
            if (!existingIds.has(proj.id)) projects = [...projects, proj];
          }
          const existingPairs = new Set(projectRoots.map(r => `${r.project_id}\0${r.path}`));
          for (const root of sharedProjectRoots) {
            if (!existingPairs.has(`${root.project_id}\0${root.path}`)) projectRoots = [...projectRoots, root];
          }
        } catch {} finally { try { sdb?.close(); } catch {} }
      }
    }
    const result = buildThreadIndex(rows, projects, projectRoots, sidebar);
    if (pool) for (const thread of result.threads) {
      if (!thread.pending && !thread.running && pool.needsReview(thread.id)) {
        thread.pending = 'attention';
        thread.review = 'handoff';
      }
    }
    const existingKeys = new Set(result.workspaces.map(ws => pathKey(ws.path)).filter(Boolean));
    const extraWorkspaces = [];
    for (const ws of loadCustomWorkspaces(workspacesPath)) {
      const pk = pathKey(ws.path);
      if (!pk || existingKeys.has(pk)) continue;
      existingKeys.add(pk);
      extraWorkspaces.push({ id: ws.id, name: ws.name, path: ws.path, count: 0 });
    }
    if (extraWorkspaces.length) result.workspaces = [...extraWorkspaces, ...result.workspaces];
    return applyThreadPins(result, pinsPath);
  }

  async function savedPage(track, cursor) {
    const row = findThread(track.id);
    if (!row) return null;
    const file = !cursor && row.rollout_path ? await stat(row.rollout_path).catch(() => null) : null;
    const revision = file && `${row.rollout_path}:${file.mtimeMs}:${file.size}`;
    const key = cursor ?? '';
    track.historyPages ??= new Map();
    const cached = track.historyPages.get(key);
    if (cached && (cursor || (revision ? cached.revision === revision : Date.now() - cached.at < 4000))) return cached.read;
    const read = appServer(request => readCodexTurnPage(request, track.id, { limit: 8, cursor })).then(page => {
      const view = projectTurns(page.turns, content => uploads ? uploads.publicUserInput(track.id, content) : { text: '', attachments: [] });
      const activity = threadActivity(row.rollout_path);
      view.turns = recordedTurnStatuses(view.turns, activity);
      if (pool) showPoolHandoffs(view, page.turns);
      for (const turn of view.turns) turn.saved = true;
      return { ...page, view, activity, title: row.name || row.title };
    }).catch(error => {
      if (track.historyPages.get(key)?.read === read) track.historyPages.delete(key);
      throw error;
    });
    track.historyPages.delete(key);
    track.historyPages.set(key, { read, revision, at: Date.now() });
    if (track.historyPages.size > 4) track.historyPages.delete(track.historyPages.keys().next().value);
    return read;
  }

  function buildView(track) {
    const saved = track.savedHistory;
    const row = findThread(track.id);
    const activity = threadActivity(row?.rollout_path);
    const history = saved ? { historyCursor: saved.cursor } : {};
    if (!track.state) {
      const activation = managed.pending(track.id) ? 'opening' : 'available';
      return {
        agent: id,
        threadId: track.id,
        cdp: false,
        connection: saved ? 'history' : track.waiting || 'connecting',
        error: track.error,
        activation,
        ...(saved ? { ...saved.view, active: saved.activity.running && saved.view.turns.at(-1)?.status !== 'failed' } : {}),
        title: codexThreadTitle(row, saved?.title),
        mcpServers: readMcpServers(row?.cwd),
        mcpSource: 'client',
        resultAt: activity.resultAt, subagentCount: listSubagentsSync(track.id).length,
        ...history
      };
    }
    const live = Boolean(track.managed && !track.state.readOnly);
    const data = transcript(
      track.state,
      content => uploads ? uploads.publicUserInput(track.id, content) : { text: '', attachments: [] },
      true,
      track.managed
    );
    const feed = mergeSavedTurns(saved?.view, data);
    const deferred = deferredSends.get(track.id) ?? [];
    feed.turns = recordedTurnStatuses(feed.turns, activity);
    if (pool) showPoolHandoffs(feed, track.state.turns);
    const mergedTurns = [
      ...feed.turns,
      ...deferred.map(entry => ({ id: entry.id, status: 'pending', saved: false, queued: true }))
    ];
    const mergedItems = [
      ...(feed.items ?? []),
      ...deferred.map(entry => ({
        id: entry.id,
        turnId: entry.id,
        kind: 'userMessage',
        text: entry.displayText,
        timestamp: entry.timestamp,
        queueState: 'queued',
        queueStatus: entry.blocked || (track.state.pool?.paused ? '已暂停 · 等待可用账号'
          : track.state.managedTurnId ? '已排队 · 等待当前回复完成' : '正在发送…'),
        requestId: entry.body.requestId,
        canCancel: true,
        canPromote: true
      }))
    ];
    return {
      agent: id,
      threadId: track.id,
      cdp: false,
      connection: live ? 'live' : 'history',
      managed: track.managed,
      activation: !live ? (managed.pending(track.id) ? 'opening' : 'available') : undefined,
      ...data,
      ...feed,
      title: codexThreadTitle(row, data.title || saved?.title),
      items: mergedItems,
      tokenUsage: data.tokenUsage ?? activity.tokenUsage,
      turns: mergedTurns,
      ...history,
      ...(pool ? { pool: { ...track.state.pool, choice: pool.threadView(track.id),
        review: pool.needsReview(track.id) && !track.state.managedTurnId,
        nextId: !track.state.managedTurnId && pool.needsReconnect(track.id, track.state.pool?.id)
          ? pool.choose(track.id)?.id : undefined } } : {}),
      ...(track.managed ? { turnId: track.state.managedTurnId, active: Boolean(track.state.managedTurnId) } : {}),
      questions: data.questions.filter(group => !track.answered.has(group.key)),
      approvals: data.approvals.filter(req => !track.decided.has(req.id)),
      mcpServers: readMcpServers(row?.cwd),
      mcpSource: 'client',
      resultAt: activity.resultAt, subagentCount: listSubagentsSync(track.id).length,
      error: track.error
    };
  }

  function push(track) {
    if (track.pendingPush) return;
    track.pendingPush = setTimeout(() => {
      track.pendingPush = null;
      const state = buildView(track);
      onActivity?.(track, state);
      const payload = `event: state\ndata: ${JSON.stringify(state)}\n\n`;
      for (const client of track.clients) {
        if (!client.writableEnded && !client.writableNeedDrain) client.write(payload);
      }
    }, 65);
  }

  function updateManaged(threadId, state, failure) {
    const track = tracks.get(threadId);
    if (!observing(track)) return;
    if (state) {
      track.managed = true;
      track.state = state;
      track.error = undefined;
      for (const reqId of [...track.decided]) {
        if (!pendingApprovals(state, true).some(req => req.id === reqId)) track.decided.delete(reqId);
      }
      for (const key of [...track.answered]) {
        if (!pendingQuestions(state, state.turns, true).some(group => group.key === key)) track.answered.delete(key);
      }
      push(track);
      if (!state.managedTurnId && !state.pool?.switching && !state.pool?.paused && deferredSends.get(threadId)?.length) {
        void drainDeferred(threadId);
      }
      return;
    }
    track.managed = false;
    track.state = undefined;
    track.error = failure?.error?.message || '与 Codex App Server 的连接已断开。';
    push(track);
    if (pool && failure) {
      const next = deferredSends.get(threadId)?.[0];
      if (next) next.blocked = '已暂停 · 请核对原任务后再发送';
      void refreshHistory(track);
    }
  }

  async function refreshHistory(track) {
    const page = await savedPage(track).catch(() => null);
    if (page && tracks.get(track.id) === track) {
      track.savedHistory = page;
      push(track);
    }
  }

  async function sendNow(threadId, body) {
    await ensureLive(threadId);
    const current = managed.state(threadId);
    if (pool && !current?.managedTurnId && pool.needsReconnect(threadId, current?.pool?.id)) {
      await managed.release(threadId);
      await ensureLive(threadId);
    }
    const files = uploads && body?.attachments?.length ? await uploads.resolve(threadId, body.attachments) : [];
    const ids = referenceIds(body?.references);
    const cwd = findThread(threadId)?.cwd || homedir();
    const catalogEntries = ids.length ? await referenceCatalog.read(cwd).catch(() => []) : [];
    const refs = ids.length ? resolveReferences(selectedReferences(ids, catalogEntries)) : [];
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    await managed.send(threadId, text, files, refs, body?.requestId);
  }

  async function drainDeferred(threadId) {
    if (drainingDeferred.has(threadId)) return;
    if (managed.state(threadId)?.managedTurnId) return;
    const queue = deferredSends.get(threadId);
    if (!queue?.length || queue[0].blocked) return;
    drainingDeferred.add(threadId);
    const entry = queue.shift();
    if (!queue.length) deferredSends.delete(threadId);
    const track = tracks.get(threadId);
    if (track) push(track);
    try {
      await sendNow(threadId, entry.body);
    } catch (error) {
      if (pool && error.beforeSend) {
        const held = deferredSends.get(threadId) ?? [];
        entry.blocked = '已暂停 · ' + error.message;
        held.unshift(entry);
        deferredSends.set(threadId, held);
      }
      const current = tracks.get(threadId);
      if (current) {
        current.error = localizeError(error, 'Codex 发送排队消息失败。');
        push(current);
      }
    } finally {
      drainingDeferred.delete(threadId);
    }
  }

  async function ensureLive(threadId) {
    if (pool && !findThread(threadId)) throw Object.assign(new Error('该会话不属于 Codex 聚合模式。'), { status: 404 });
    if (managed.state(threadId)) return;
    await managed.resume(threadId);
  }

  function stream(threadId, response) {
    if (pool && !findThread(threadId)) throw Object.assign(new Error('该会话不属于 Codex 聚合模式。'), { status: 404 });
    let track = tracks.get(threadId);
    if (!track) {
      track = {
        id: threadId,
        clients: new Set(),
        waiting: 'connecting',
        decided: new Set(),
        answered: new Set()
      };
      tracks.set(threadId, track);
    }
    const first = track.clients.size === 0;
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    track.clients.add(response);
    response.write(`event: state\ndata: ${JSON.stringify(buildView(track))}\n\n`);
    if (first) {
      void refreshHistory(track);
      void managed.resume(threadId).catch(error => {
        if (tracks.get(threadId) === track) {
          track.error = localizeError(error, '无法恢复 Codex 会话，请稍后重试。');
          push(track);
        }
      });
    }
    const keepAlive = setInterval(() => {
      if (!response.writableEnded && !response.writableNeedDrain) response.write('event: heartbeat\ndata: {}\n\n');
    }, 15_000);
    response.on('close', () => {
      clearInterval(keepAlive);
      track.clients.delete(response);
      managed.visibility(threadId);
      if (!track.clients.size) {
        clearTimeout(track.pendingPush);
        tracks.delete(threadId);
      }
    });
  }

  async function readQuota({ force = false } = {}) {
    if (pool) return pool.quota({ force });
    if (!force && quotaCache && quotaCache.until > Date.now()) return quotaCache.promise;
    const promise = appServer(request => request('account/rateLimits/read'))
      .then(result => ({ ...remainingQuota(result), group: label, updatedAt: Date.now() }))
      .catch(() => ({}));
    quotaCache = { until: Date.now() + 60_000, promise };
    try { return await promise; }
    catch (error) {
      if (quotaCache?.promise === promise) quotaCache = null;
      throw error;
    }
  }

  return {
    id,
    client: 'codex',
    label,
    accountLabel,
    isDefaultAccount,
    workspaceMode,
    home,
    modeLabel: () => pool ? '聚合模式' : existsSync(join(home, 'auth.json')) ? 'App Server' : '待登录',
    busy: () => managed.busy() || drainingDeferred.size > 0 || deferredSends.size > 0,
    threadBusy: key => managed.busy(key) || drainingDeferred.has(key) || deferredSends.has(key),
    poolChanged(key) { const track = tracks.get(key); if (track) push(track); },
    getCapabilities: () => defaultCapabilities({
      cdp: false,
      remoteControl: false,
      quota: true,
      goal: false,
      followUps: !pool,
      slashCommands: false,
      references: true,
      createWorkspace: true,
      createThread: true
    }),
    phoneCapabilities: () => ({
      mode: pool ? '多账号聚合' : existsSync(join(home, 'auth.json')) ? '独立账号 App Server' : '待登录',
      remoteControl: false,
      operations: [
        ['会话与消息', pool ? '聚合会话单独保存。账号额度用完时，在原会话核对历史后继续任务。' : '使用独立 CODEX_HOME 运行 Codex App Server，支持独立会话历史、流式对话、图文发送与中止。'],
        ['审批与问答', '可在手机端处理命令审批、文件改动审批与交互问答。'],
        ['模型与权限', '支持切换模型、推理强度、审批策略与权限范围。'],
        ['剩余额度', pool ? '可查看账号池中各账号的状态和剩余额度。' : '独立查询当前 Codex 账号的剩余额度，互不干扰。']
      ]
    }),
    remoteDesktop: null,
    listThreads: async () => listThreadsSync(),
    findThread,
    stream,
    followUpItems(threadId) {
      const track = tracks.get(threadId);
      if (!track?.clients.size) throw Object.assign(new Error('请先打开这条会话。'), { status: 409 });
      return buildView(track).items;
    },
    withHistorySession: fn => appServer(request => fn(request)),
    readFullHistory: async (threadId, sessionRequest, onPage) => {
      const row = findThread(threadId);
      if (!row) return { turns: [], items: [] };
      const turns = sessionRequest
        ? await readAllCodexTurns(sessionRequest, threadId, { pageSize: 50, onPage })
        : await appServer(request => readAllCodexTurns(request, threadId, { pageSize: 50, onPage }));
      if (!readHistoryCache.has(threadId) && readHistoryCache.size > 32) readHistoryCache.clear();
      const cache = readHistoryCache.get(threadId) || new Map();
      for (const turn of turns) for (const item of turn.items ?? []) cache.set(item.id, item);
      readHistoryCache.set(threadId, cache);
      const view = projectTurns(turns, content => uploads ? uploads.publicUserInput(threadId, content) : { text: '', attachments: [] });
      for (const turn of view.turns) turn.saved = true;
      return view;
    },
    readHistoryPage: async (threadId, cursor) => {
      const track = tracks.get(threadId) || { id: threadId };
      const page = await savedPage(track, cursor);
      if (page?.turns) {
        if (!readHistoryCache.has(threadId) && readHistoryCache.size > 32) readHistoryCache.clear();
        const cache = readHistoryCache.get(threadId) || new Map();
        for (const turn of page.turns) for (const item of turn.items ?? []) cache.set(item.id, item);
        readHistoryCache.set(threadId, cache);
      }
      return page ? { turns: page.view.turns, items: page.view.items, cursor: page.cursor } : { turns: [], items: [], cursor: null };
    },
    readItemPage: async (threadId, itemId, file, offset) => {
      const track = tracks.get(threadId);
      const state = managed.state(threadId) || track?.state;
      let item = state && loadedReplyItem(state, itemId);
      if (!item && track?.savedHistory) item = loadedReplyItem(track.savedHistory, itemId);
      if (!item) item = readHistoryCache.get(threadId)?.get(itemId);
      return item ? replyItemPage(item, file, offset) : null;
    },
    readCommandDetail: async (threadId, itemId) => {
      const state = managed.state(threadId) || tracks.get(threadId)?.state;
      if (state) {
        const detail = commandDetail(state, itemId);
        if (detail) return detail;
      }
      const cached = readHistoryCache.get(threadId)?.get(itemId);
      return cached ? commandDetail({ turns: [{ items: [cached] }] }, itemId) : null;
    },
    readReferences: async threadId => {
      const cwd = findThread(threadId)?.cwd || homedir();
      const entries = await referenceCatalog.read(cwd).catch(() => []);
      return entries.map(publicReference);
    },
    searchThreads: async (query, opts = {}) => {
      const { threads } = listThreadsSync();
      const byId = new Map((openCatalog()?.listThreads.all() ?? []).map(r => [r.id, r.rollout_path]));
      return searchTranscriptFiles(threads, {
        ...opts,
        format: 'codex',
        query,
        getFilePath: row => byId.get(row.id) || ''
      });
    },
    listSubagents: async threadId => listSubagentsSync(threadId),
    readSubagent: async (_threadId, subId) => {
      const page = await savedPage({ id: subId });
      return page ? { turns: page.view.turns, items: page.view.items } : { turns: [], items: [] };
    },
    readArtifacts: async threadId => {
      const info = findThread(threadId);
      if (!info?.cwd) return [];
      const page = await savedPage({ id: threadId });
      return collectThreadArtifacts(info.cwd, page?.view?.items || []);
    },
    setPin: async (threadId, pinned) => {
      if (!findThread(threadId)) throw Object.assign(new Error('找不到这条 Codex 会话。'), { status: 404 });
      if (pinsPath) setThreadPinOverride(pinsPath, threadId, pinned);
      return listThreadsSync();
    },
    ...createCodexThreadNaming({ findThread, getTrack: id => tracks.get(id), connect: appServer, push }),
    deleteThread: async threadId => {
      if (!findThread(threadId)) throw Object.assign(new Error('找不到这条 Codex 会话。'), { status: 404 });
      await managed.release(threadId).catch(() => {});
      const track = tracks.get(threadId);
      if (track) {
        clearTimeout(track.pushTimer);
        for (const client of track.clients) {
          try { if (!client.writableEnded) client.end(); } catch {}
        }
        tracks.delete(threadId);
      }
      if (pinsPath) setPinnedThread(pinsPath, threadId, false);
      await appServer(request => request('thread/archive', { threadId })).catch(() => {});
      if (findThread(threadId)) {
        const dbPath = join(home, 'state_5.sqlite');
        if (existsSync(dbPath)) {
          let rwDb;
          try {
            rwDb = new DatabaseSync(dbPath);
            rwDb.exec('PRAGMA busy_timeout = 3000');
            rwDb.prepare('UPDATE threads SET archived = 1, archived_at = ? WHERE id = ?')
              .run(Math.floor(Date.now() / 1000), threadId);
          } finally {
            try { rwDb?.close(); } catch {}
          }
        }
      }
      return listThreadsSync();
    },
    activate: async threadId => {
      await ensureLive(threadId);
    },
    send: async (threadId, body) => {
      await ensureLive(threadId);
      const active = Boolean(managed.state(threadId)?.managedTurnId);
      if (body?.delivery === 'queue' && (active || deferredSends.get(threadId)?.length)) {
        const text = typeof body?.text === 'string' ? body.text.trim() : '';
        const list = deferredSends.get(threadId) ?? [];
        list.push({
          id: 'deferred:' + randomUUID(),
          displayText: text || (body?.attachments?.length ? '（已发送附件）' : ''),
          body: { text, attachments: body?.attachments ?? [], references: body?.references ?? [], requestId: body?.requestId },
          timestamp: Date.now()
        });
        deferredSends.set(threadId, list);
        const track = tracks.get(threadId);
        if (track) push(track);
        return;
      }
      await sendNow(threadId, body);
    },
    cancelQueued: (threadId, { itemId }) => {
      const entry = takeQueuedMessage(deferredSends, threadId, itemId, drainingDeferred.has(threadId));
      const track = tracks.get(threadId);
      if (track) push(track);
      return entry.body;
    },
    promote: async (threadId, body) => {
      const queue = deferredSends.get(threadId);
      const itemId = typeof body?.itemId === 'string' ? body.itemId : '';
      const entry = queue?.find(item => item.id === itemId || item.body.requestId === itemId);
      if (!entry) throw Object.assign(new Error('这条消息已离开队列或尚未到达桌面。'), { status: 404 });
      if (drainingDeferred.has(threadId)) throw new Error('正在处理另一条消息，请稍后重试。');
      drainingDeferred.add(threadId);
      try {
        await sendNow(threadId, entry.body);
        if (deferredSends.get(threadId) === queue) {
          queue.splice(queue.indexOf(entry), 1);
          if (!queue.length) deferredSends.delete(threadId);
        }
      } finally {
        drainingDeferred.delete(threadId);
        const track = tracks.get(threadId);
        if (track) push(track);
      }
    },
    interrupt: async (threadId, body) => {
      deferredSends.delete(threadId);
      const turnId = typeof body?.turnId === 'string' ? body.turnId : managed.state(threadId)?.managedTurnId;
      if (!turnId) throw Object.assign(new Error('当前没有运行中的轮次。'), { status: 409 });
      await managed.interrupt(threadId, turnId);
    },
    approve: async (threadId, body) => {
      const state = managed.state(threadId);
      const request = state && pendingApprovals(state, true).find(entry => entry.id === body?.id);
      if (!request) throw Object.assign(new Error('该审批请求已失效或已处理。'), { status: 404 });
      const result = approvalDecision(request, body?.decision);
      await managed.reply(threadId, request.id, result);
      tracks.get(threadId)?.decided.add(request.id);
    },
    answer: async (threadId, body) => {
      const state = managed.state(threadId);
      const group = state && pendingQuestions(state, state.turns, true).find(entry => entry.key === body?.key);
      if (!group) throw Object.assign(new Error('该问答已失效或已提交。'), { status: 404 });
      const payload = answerPayload(group, body?.answers);
      await managed.reply(threadId, group.requestId, payload);
      tracks.get(threadId)?.answered.add(group.key);
    },
    getNewThreadSettings: cwd => settingsCatalog(cwd),
    getSettings: async threadId => {
      await ensureLive(threadId);
      const state = managed.state(threadId);
      const current = state ? threadSettings(state) : {};
      return { ...await settingsCatalog(state?.cwd, threadId), current };
    },
    setSettings: async (threadId, body) => {
      await ensureLive(threadId);
      const state = managed.state(threadId);
      const catalogData = await settingsCatalog(state.cwd, threadId);
      const updates = validateThreadSettings(body, threadSettings(state), catalogData);
      await managed.updateSettings(threadId, updates);
    },
    slashCommands: async () => {
      throw Object.assign(new Error('该 Codex 副账号为 App Server 模式，暂不支持桌面斜杠菜单。'), { status: 409 });
    },
    createWorkspace: async body => {
      const name = validateWorkspaceName(body?.name);
      const path = await workspaceDirectory(body?.path, body?.createFolder === true);
      const saved = saveCustomWorkspace(workspacesPath, { name, path });
      const existing = listThreadsSync().workspaces.find(ws => ws.path && pathKey(ws.path) === pathKey(path));
      if (existing && existing.id.startsWith('project:')) {
        return { workspaceId: existing.id };
      }
      if (codexBinary) {
        try {
          const idempotencyKey = createHash('sha256').update(`morai-workspace/${id}/` + pathKey(path)).digest('hex');
          const { project } = await appServer(request =>
            request('project/create', { name, roots: [{ path }], idempotencyKey }));
          if (project?.id) return { workspaceId: 'project:' + project.id };
        } catch {
          // Fallback to locally saved workspace so workspace creation still works before login / without App Server.
        }
      }
      return { workspaceId: saved.workspaceId };
    },
    createThread: async (body, { poolSettings } = {}) => {
      const list = listThreadsSync();
      let cwd = typeof body?.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : '';
      let workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId : '';
      let projectId;
      if (workspaceId) {
        const ws = list.workspaces.find(entry => entry.id === workspaceId || entry.aliases?.includes(workspaceId));
        if (!cwd && ws?.path) cwd = ws.path;
        const projKey = [workspaceId, ws?.id, ...(ws?.aliases ?? [])].find(k => typeof k === 'string' && k.startsWith('project:'));
        if (projKey) projectId = projKey.slice('project:'.length);
        // The pool can display projects from the main account, but only its own
        // database can resolve a project id. Shared folders still have a cwd.
        if (pool && projectId && !openCatalog()?.listProjects.all().some(p => p.id === projectId)) projectId = undefined;
      }
      if (!cwd) {
        cwd = list.workspaces.find(entry => entry.path)?.path || homedir();
      }
      const defaults = pool ? poolSettings ?? poolDefaults('codex', getClientDefaults) : getClientDefaults?.('codex');
      const startParams = { cwd, ...(projectId ? { projectId } : {}), ...codexStartSettings(defaults) };
      const threadId = await appServer(async request => {
        const started = await request('thread/start', startParams);
        const id = started?.thread?.id;
        if (!id) throw new Error('Codex App Server 未返回新会话编号。');
        await request('thread/name/set', { threadId: id, name: body?.name?.trim() || codexPlaceholderName });
        return id;
      });
      // The pool creates its history in a separate App Server. Commit the
      // overrides on the actual member as one update before the first turn.
      if (!pool) managed.rememberInitialModel(threadId, defaults);
      const modelSettings = pool ? codexModelDefaults(defaults) : {};
      const permission = defaults?.approvalPolicy || defaults?.permissions ? {
        ...(defaults.approvalPolicy ? { approvalPolicy: defaults.approvalPolicy } : {}),
        ...(defaults.permissions ? { permissions: defaults.permissions } : {})
      } : codexPermissionModeToAppServer(defaults?.permissionMode);
      let defaultsWarning;
      if (permission || Object.keys(modelSettings).length) {
        try {
          await managed.resume(threadId);
          const current = threadSettings(managed.state(threadId));
          const catalog = await settingsCatalog(cwd, threadId);
          const updates = permission ? validateThreadSettings(permission, current, catalog) : {};
          if (Object.keys(modelSettings).length) {
            try { Object.assign(updates, validateThreadSettings(modelSettings, current, catalog)); }
            catch (error) { defaultsWarning = '未确认聚合默认模型、强度或速度。' + error.message; }
          }
          if (Object.keys(updates).length) await managed.updateSettings(threadId, updates);
        } catch (error) { defaultsWarning = (pool ? '未确认聚合默认设置。' : '未确认默认权限。') + error.message; }
      }
      const pk = pathKey(cwd);
      return { threadId, workspaceId: workspaceId || (pk ? 'directory:' + pk : 'unassigned'), defaultsWarning };
    },
    readQuota,
    isAvailable: () => true,
    close: async () => {
      for (const track of tracks.values()) {
        clearTimeout(track.pendingPush);
        if (pool) for (const client of track.clients) client.end();
      }
      tracks.clear();
      await managed.close();
      try { catalog?.db.close(); } catch {}
      catalog = null;
    }
  };
}
