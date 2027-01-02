import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { localizeError } from '../../../public/error-text.js';
import { composeDocumentInput } from '../../attachments.mjs';
import { takeQueuedMessage } from '../../queued-message.mjs';
import { workspaceDirectory } from '../../create-native.mjs';
import { validateWorkspaceName } from '../../custom-workspaces.mjs';
import { runningAppProcess } from '../../desktop-process.mjs';
import { publicReference, referenceIds, selectedReferences } from '../../references.mjs';
import { applyThreadPins, setPinnedThread, setThreadPinOverride } from '../../thread-pins.mjs';
import { customThreadTitle } from '../../thread-titles.mjs';
import { pendingAction } from '../../conversation-activity.mjs';
import { listConfiguredMcpForClient } from '../../mcp-manager.mjs';
import { searchTranscriptFiles } from '../../thread-search.mjs';
import { collectThreadArtifacts } from '../../workspace-files.mjs';
import { defaultCapabilities } from '../base.mjs';
import { createAntigravityCdpDesktop } from './cdp-desktop.mjs';
import { createAntigravityIndexStore, readAnnotation } from './index-store.mjs';
import { antigravityDataExists, defaultAntigravityHome, detectAntigravityInstall, wakeAntigravityWindow } from './platform.mjs';
import { createAntigravityReferenceCatalog } from './references.mjs';
import { createAntigravityTranscriptStore } from './transcript-store.mjs';

export function createAntigravityProvider({
  id = 'antigravity',
  label = 'Antigravity',
  accountLabel = '默认',
  isDefaultAccount = true,
  workspaceMode = 'isolated',
  home = defaultAntigravityHome(),
  userDataDir,
  cdpPort,
  cdpEndpoint,
  cdpDesktop,
  moraiData,
  uploads,
  browserProcessId,
  wakeWindow: customWakeWindow,
  autoDiscoverCdp = true,
  onActivity,
  getClientDefaults
} = {}) {
  const pinsPath = moraiData ? join(moraiData, `thread-pins-${id}.json`) : undefined;
  const workspacesPath = moraiData
    ? join(moraiData, (isDefaultAccount || workspaceMode === 'shared') ? 'workspaces-antigravity.json' : `workspaces-${id}.json`)
    : join(home, 'morai-workspaces.json');
  const indexStore = createAntigravityIndexStore(home, pinsPath, { workspacesPath });
  const threadWorkspaces = new Map();
  const transcriptStore = createAntigravityTranscriptStore(home, { uploads, agentId: id });
  const referenceCatalog = createAntigravityReferenceCatalog(home);
  let targetPort = Number.isInteger(cdpPort) && cdpPort > 0 && cdpPort <= 65535 ? cdpPort : 0;
  let cdpOrigin = cdpEndpoint || '';
  let nextDiscoverAt = 0;
  let discovering;
  let wakeInFlight = null;
  let lastWakeAt = 0;

  async function wakeWindow(context = {}) {
    if (typeof customWakeWindow === 'function') return customWakeWindow(context);
    if (!cdpOrigin) return false;
    if (wakeInFlight) return wakeInFlight;
    if (Date.now() - lastWakeAt < 3500) return true;
    wakeInFlight = (async () => {
      // Only trigger single-instance wake when the CDP-enabled process is still alive in the tray.
      const alive = await fetch(`${cdpOrigin}/json/version`, {
        redirect: 'error', signal: AbortSignal.timeout(1200)
      }).then(res => res.ok).catch(() => false);
      if (!alive) return false;
      lastWakeAt = Date.now();
      return wakeAntigravityWindow({
        userDataDir: isDefaultAccount ? undefined : userDataDir,
        home: isDefaultAccount ? undefined : home
      });
    })().finally(() => { wakeInFlight = null; });
    return wakeInFlight;
  }

  let cdp = cdpDesktop || (cdpEndpoint ? createAntigravityCdpDesktop(cdpEndpoint, { browserProcessId, wakeWindow }) : null);
  const tracks = new Map();
  const deferredSends = new Map();
  const drainingDeferred = new Set();
  const queuedMessages = new Map();
  let mcpCache = { at: 0, servers: [] };

  function readMcpServers(cwd) {
    const now = Date.now();
    if (mcpCache.cwd === cwd && now - mcpCache.at < 8000) return mcpCache.servers;
    mcpCache = { at: now, cwd, servers: listConfiguredMcpForClient('antigravity', home, cwd) };
    return mcpCache.servers;
  }

  const comparablePrompt = text => String(text ?? '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\\(?=<\/?\w)|&#x20;/g, '')
    .replace(/[\s*_~`#>]/g, '');

  function userMessageIds(page) {
    return new Set((page?.items ?? []).filter(item => item.kind === 'userMessage').map(item => item.id));
  }

  function reconcileQueued(threadId, savedPage, isActive) {
    const list = queuedMessages.get(threadId);
    if (!list?.length) return [];
    const savedUsers = (savedPage?.items ?? []).filter(item => item.kind === 'userMessage');
    const matchedIndices = new Set();
    const consumedIds = [];
    const now = Date.now();
    const remaining = [];
    for (const entry of list) {
      let matched = false;
      for (let i = 0; i < savedUsers.length; i++) {
        if (matchedIndices.has(i)) continue;
        if (entry.baseUserIds?.has(savedUsers[i].id)) continue;
        const candidateText = comparablePrompt(savedUsers[i].text);
        const imageOnlyMatch = !entry.hasText && entry.hasImages &&
          Boolean(savedUsers[i].attachments?.some(file => file.kind === 'image'));
        const refMatch = Boolean(entry.hasRefs && entry.comparable && (
          candidateText === entry.comparableWithRefs || candidateText.endsWith(entry.comparable)
        ));
        if (imageOnlyMatch || !entry.comparable || candidateText === entry.comparable || refMatch ||
            (entry.comparable.length >= 12 && (candidateText.includes(entry.comparable) || entry.comparable.includes(candidateText)))) {
          matchedIndices.add(i);
          consumedIds.push(savedUsers[i].id);
          matched = true;
          break;
        }
      }
      if (matched) continue;
      if (!isActive) {
        entry.idleSince ??= now;
        if (now - entry.idleSince > 15_000) continue;
      } else {
        entry.idleSince = null;
      }
      remaining.push(entry);
    }
    if (consumedIds.length && remaining.length) {
      for (const entry of remaining) {
        entry.baseUserIds ??= new Set();
        for (const usedId of consumedIds) entry.baseUserIds.add(usedId);
      }
    }
    if (remaining.length) queuedMessages.set(threadId, remaining);
    else queuedMessages.delete(threadId);
    return remaining;
  }

  async function setCdpEndpoint(endpoint, { port, pid } = {}) {
    if (Number.isInteger(port) && port > 0 && port <= 65535) targetPort = port;
    if (!endpoint) return;
    if (endpoint === cdpOrigin && cdp) return cdp;
    await cdp?.close().catch(() => {});
    cdpOrigin = endpoint;
    cdp = createAntigravityCdpDesktop(endpoint, {
      ...(pid ? { browserProcessId: () => pid } : {}),
      wakeWindow
    });
    return cdp;
  }

  async function ensureCdp() {
    if (cdp) {
      // Verify current CDP still responds if needed; return immediately if healthy.
      return cdp;
    }
    if (!autoDiscoverCdp || Date.now() < nextDiscoverAt) return null;
    if (discovering) return discovering;
    nextDiscoverAt = Date.now() + 4000;
    discovering = (async () => {
      // Secondary isolated accounts only probe their own assigned CDP port, never hijacking the primary desktop window.
      if (!isDefaultAccount) {
        if (!targetPort) return null;
        const candidate = `http://127.0.0.1:${targetPort}`;
        const ok = await fetch(`${candidate}/json/version`, {
          redirect: 'error', signal: AbortSignal.timeout(1000)
        }).then(res => res.ok).catch(() => false);
        if (!ok) return null;
        return setCdpEndpoint(candidate, { port: targetPort });
      }
      const install = detectAntigravityInstall();
      if (!install) return null;
      const proc = await runningAppProcess(install.desktopPath, ['Antigravity.exe']).catch(() => undefined);
      if (!proc?.port || proc.port < 1 || proc.port > 65535) return null;
      const candidate = `http://127.0.0.1:${proc.port}`;
      const ok = await fetch(`${candidate}/json/version`, {
        redirect: 'error', signal: AbortSignal.timeout(1200)
      }).then(res => res.ok).catch(() => false);
      if (!ok) return null;
      if (candidate !== cdpOrigin) {
        await cdp?.close().catch(() => {});
        cdpOrigin = candidate;
        cdp = createAntigravityCdpDesktop(candidate, { browserProcessId: () => proc.pid, wakeWindow });
      }
      return cdp;
    })().finally(() => { discovering = undefined; });
    return discovering;
  }

  async function resetBrokenCdp(error) {
    if (!error || !autoDiscoverCdp) return;
    if (error.cdpDisconnected) {
      await cdp?.close().catch(() => {});
      cdp = null;
      cdpOrigin = '';
      nextDiscoverAt = 0;
      return;
    }
    if (error.status !== 503 || error.code === 'NO_WINDOW' || error.code === 'CAPTURE_TIMEOUT') return;
    const alive = cdpOrigin && await fetch(`${cdpOrigin}/json/version`, {
      redirect: 'error', signal: AbortSignal.timeout(1000)
    }).then(res => res.ok).catch(() => false);
    if (alive) return;
    await cdp?.close().catch(() => {});
    cdp = null;
    cdpOrigin = '';
    nextDiscoverAt = 0;
  }

  function modeLabel() {
    return cdp ? '桌面 CDP' : '本地只读';
  }

  function getCapabilities() {
    return defaultCapabilities({
      cdp: Boolean(cdp),
      remoteControl: Boolean(cdp),
      quota: Boolean(cdp),
      goal: false,
      followUps: true,
      slashCommands: Boolean(cdp),
      references: true,
      createWorkspace: true,
      sendMessages: Boolean(cdp),
      createThread: Boolean(cdp)
    });
  }

  function phoneCapabilities() {
    return {
      mode: modeLabel(),
      remoteControl: Boolean(cdp),
      operations: [
        ['会话与消息', cdp
          ? '手机可翻阅 Antigravity 本地会话历史、查看实时运行状态、切换会话、发送消息和停止当前轮次。'
          : '当前为只读历史模式，可浏览会话列表、思考过程、工具输出、待办进度与命令日志。开启 Antigravity CDP 后可完整发送与控制。'],
        ['模型与权限', cdp
          ? '支持切换 Antigravity 模型、推理强度及空闲状态下的权限预设。'
          : '切换模型与权限预设需要开启 Antigravity 桌面 CDP 模式。'],
        ['审批与问答', cdp
          ? '可在手机端处理 Antigravity 审批卡片，复杂交互也可通过远程画面直接操作。'
          : '处理审批与交互操作需要开启 Antigravity 桌面 CDP 模式。'],
        ['后台命令与进度', '直接从 Antigravity 本地转录解析命令执行记录与步骤进度，支持按需展开完整日志与 Diff。'],
        ['附件与引用', '支持上传图片与文档，并可引用 Antigravity 内置技能、个人技能、工作区技能及 MCP 服务器。'],
        ['远程画面', cdp
          ? '拥有管理权限的配对设备可通过 WebRTC 或截图实时操作 Antigravity 桌面窗口。'
          : '当前未连接 Antigravity CDP 端口；从桌面启动器开启 Antigravity CDP 后即可使用远程画面。']
      ]
    };
  }

  async function latestTurnFailed(threadId) {
    const saved = tracks.get(threadId)?.savedPage ??
      await transcriptStore.loadParsed(threadId, { running: true }).catch(() => null);
    return saved?.turns.at(-1)?.status === 'failed';
  }

  async function listThreads({ overview = false } = {}) {
    const result = await listNativeThreads();
    for (const row of result.threads) {
      if (overview) {
        const view = tracks.get(row.id)?.cdpSnapshot ?? (cdp && result.desktopThreadId === row.id
          ? await cdp.snapshot(row.id, row.title).catch(() => null) : null);
        if (view?.active) row.running = row.activeHere = true;
        Object.assign(row, pendingAction(view));
      }
      if (row.running && await latestTurnFailed(row.id)) row.running = false;
    }
    return applyThreadPins(result, pinsPath);
  }

  async function listNativeThreads() {
    const activeCdp = await ensureCdp();
    const stored = indexStore.listNative();
    if (!activeCdp) return stored;
    const live = await activeCdp.index().catch(async err => {
      await resetBrokenCdp(err);
      return null;
    });
    if (!live) return stored;
    const byId = new Map(stored.threads.map(row => [row.id, row]));
    for (const row of live.threads) {
      if (indexStore.isArchived?.(row.id) || indexStore.isSubagent?.(row.id)) continue;
      const existing = byId.get(row.id);
      const assignedWs = threadWorkspaces.get(row.id);
      if (existing) {
        if (typeof row.running === 'boolean') existing.running ||= row.running;
      } else {
        const wsId = assignedWs?.workspaceId || row.workspaceId || 'unassigned';
        const wsName = assignedWs?.workspaceName || row.workspace || '无工作区';
        const cwd = assignedWs?.cwd || row.cwd || '';
        const wsObj = stored.workspaces.find(w => w.id === wsId);
        if (wsObj) wsObj.count = (wsObj.count || 0) + 1;
        stored.threads.push({
          ...row,
          title: readAnnotation(home, row.id).title || row.title,
          workspaceId: wsId,
          workspace: wsName,
          cwd,
          updatedAt: Date.now(),
          pinned: Boolean(row.pinned),
          running: Boolean(row.running),
          unread: false,
          resultAt: 0
        });
      }
    }
    if (stored.threads.some(row => row.id === live.activeId)) stored.desktopThreadId = live.activeId;
    return stored;
  }

  function findThread(id) {
    const found = indexStore.find(id);
    const assigned = threadWorkspaces.get(id);
    if (found) {
      if (!found.cwd && assigned?.cwd) return { ...found, cwd: assigned.cwd };
      return found;
    }
    if (assigned) {
      const annotation = readAnnotation(home, id);
      if (!annotation.archived) return { id, nativeTitle: annotation.title, title: annotation.title || 'Antigravity 会话', cwd: assigned.cwd || '', updatedAt: Date.now(), running: false };
    }
    return null;
  }

  function buildView(track) {
    const info = findThread(track.id);
    const saved = track.savedPage;
    const live = track.cdpSnapshot;
    const hasCdp = Boolean(cdp);
    const isLive = Boolean(hasCdp && live);
    const isActive = isThreadCurrentlyActive(track.id, info);
    const pending = reconcileQueued(track.id, saved, isActive);
    const deferred = deferredSends.get(track.id) ?? [];
    const turns = [
      ...(saved?.turns ?? []),
      ...pending.map(entry => ({ id: entry.id, status: 'pending', saved: false, queued: true })),
      ...deferred.map(entry => ({ id: entry.id, status: 'pending', saved: false, queued: true }))
    ];
    const items = [
      ...(saved?.items ?? []),
      ...pending.map(entry => ({
        id: entry.id,
        turnId: entry.id,
        kind: 'userMessage',
        text: entry.text,
        references: entry.references,
        attachments: entry.attachments,
        timestamp: entry.timestamp,
        queueState: 'queued',
        queueStatus: isActive ? '已排队 · 等待当前回复完成' : '已发送 · 等待桌面响应',
        canPromote: Boolean(isActive)
      })),
      ...deferred.map(entry => ({
        id: entry.id,
        turnId: entry.id,
        kind: 'userMessage',
        text: entry.displayText,
        references: entry.references,
        attachments: entry.attachments,
        timestamp: entry.timestamp,
        queueState: 'queued',
        queueStatus: isActive ? '已排队 · 等待当前回复完成' : '正在发送到桌面…',
        requestId: entry.body.requestId,
        canCancel: true,
        canPromote: true
      }))
    ];
    return {
      agent: id,
      threadId: track.id,
      resultAt: info?.updatedAt,
      cdp: hasCdp,
      connection: isLive ? 'live' : saved ? 'history' : track.waiting || 'connecting',
      title: info?.title || live?.title || 'Antigravity 会话',
      turnId: saved?.turns?.at(-1)?.id || (live?.active ? 'active' : null),
      active: isActive,
      canSend: isLive ? Boolean(live.canSend) : false,
      turns,
      items,
      commands: saved?.commands ?? [],
      progress: saved?.progress ?? [],
      tokenUsage: saved?.tokenUsage ?? null,
      model: live?.model || saved?.model || 'Antigravity',
      effort: live?.effort || undefined,
      currentPermission: live?.currentPermission,
      approvals: isLive ? (live.approvals ?? []) : [],
      questions: isLive ? (live.questions ?? []) : [],
      otherRequests: isLive ? (live.otherRequests ?? 0) : 0,
      mcpServers: readMcpServers(info?.cwd),
      mcpSource: 'client',
      subagentCount: indexStore.listSubagents?.(track.id)?.length || 0,
      ...(saved ? { historyCursor: saved.cursor } : {}),
      cdpUnavailable: !cdp,
      activation: hasCdp && !isLive ? 'available' : undefined,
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
        if (!client.writableEnded && !client.writableNeedDrain) {
          client.write(payload);
        }
      }
    }, 65);
  }

  async function pollTrack(track) {
    if (!track.clients.size || tracks.get(track.id) !== track) return;
    const activeCdp = await ensureCdp();
    const info = findThread(track.id);
    try {
      const saved = await transcriptStore.readPage(track.id, { limit: 8, running: Boolean(info?.running) });
      const snap = activeCdp ? await activeCdp.snapshot(track.id, info?.title).catch(async err => {
        track.error = localizeError(err, '无法读取 Antigravity 桌面状态，请稍后重试。');
        await resetBrokenCdp(err);
        return null;
      }) : null;
      if (snap) track.error = undefined;
      else if (activeCdp && !track.error) track.error = '当前 Antigravity 桌面未显示这条会话，正在尝试切换…';
      else if (!activeCdp) track.error = 'Antigravity 桌面暂未开启 CDP，正在持续检测连接…';

      const prevSig = track.signature;
      track.savedPage = saved;
      track.cdpSnapshot = snap;
      const nextSig = JSON.stringify(buildView(track));
      if (nextSig !== prevSig) {
        track.signature = nextSig;
        push(track);
      }
      if (!isThreadCurrentlyActive(track.id) && deferredSends.get(track.id)?.length) {
        void drainDeferred(track.id);
      }
    } catch (error) {
      track.error = localizeError(error, '读取 Antigravity 会话状态失败，请稍后重试。');
      push(track);
    }
    if (track.clients.size && tracks.get(track.id) === track) {
      track.timer = setTimeout(() => void pollTrack(track), activeCdp ? 900 : 1800);
    }
  }

  function stream(threadId, response) {
    let track = tracks.get(threadId);
    if (!track) {
      track = { id: threadId, clients: new Set(), waiting: 'connecting' };
      tracks.set(threadId, track);
    }
    const first = track.clients.size === 0;
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    track.clients.add(response);
    response.write(`event: state\ndata: ${JSON.stringify(buildView(track))}\n\n`);
    if (first) void pollTrack(track);
    const keepAlive = setInterval(() => {
      if (!response.writableEnded && !response.writableNeedDrain) {
        response.write('event: heartbeat\ndata: {}\n\n');
      }
    }, 15_000);
    response.on('close', () => {
      clearInterval(keepAlive);
      track.clients.delete(response);
      if (!track.clients.size) {
        clearTimeout(track.timer);
        clearTimeout(track.pendingPush);
        tracks.delete(threadId);
      }
    });
  }

  async function readReferences(threadId) {
    const info = findThread(threadId);
    return referenceCatalog(info?.cwd || '');
  }

  function isThreadCurrentlyActive(threadId, info = findThread(threadId)) {
    const track = tracks.get(threadId);
    // The desktop stop button and the database can lag behind ERROR_MESSAGE.
    if (track?.savedPage?.turns.at(-1)?.status === 'failed') return false;
    return Boolean(track?.cdpSnapshot?.active ?? info?.running);
  }

  async function dispatchNow(threadId, body, { interruptFirst = false } = {}) {
    const activeCdp = await ensureCdp();
    if (!activeCdp) throw Object.assign(new Error('Antigravity 当前未开启 CDP，请在电脑端开启 CDP 后发送消息。'), { status: 409, beforeSend: true });
    const info = findThread(threadId);
    const files = uploads && body?.attachments?.length ? await uploads.resolve(threadId, body.attachments) : [];
    const ids = referenceIds(body?.references);
    const references = ids.length ? selectedReferences(ids, await readReferences(threadId)) : [];
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    const documents = files.filter(file => file.kind === 'document');
    const images = files.filter(file => file.kind === 'image');
    const message = composeDocumentInput(text, documents);
    const track = tracks.get(threadId);
    const baseUserIds = userMessageIds(track?.savedPage);
    if (interruptFirst && isThreadCurrentlyActive(threadId)) {
      await activeCdp.interrupt(threadId).catch(() => {});
      await delay(350);
    }
    await activeCdp.send(threadId, { text: message, references }, images, undefined, info?.title);
    const displayText = text || (documents.length ? documents.map(doc => doc.name).join('、') : images.length ? '（已发送图片）' : '');
    const refPrefix = references.map(ref => `@${ref.name}`).join(' ');
    const queuedList = queuedMessages.get(threadId) ?? [];
    queuedList.push({
      id: 'queued:' + randomUUID(),
      text: displayText,
      hasText: Boolean(text || documents.length),
      hasImages: images.length > 0,
      hasRefs: references.length > 0,
      comparable: comparablePrompt(text || message || (images.length ? '请查看所附图片。' : displayText)),
      comparableWithRefs: refPrefix ? comparablePrompt([refPrefix, text || message].filter(Boolean).join('\n')) : '',
      references: references.map(ref => ({ id: ref.id, label: ref.name || ref.label || ref.id })),
      attachments: files.map(file => ({
        name: file.name,
        kind: file.kind,
        url: `/api/agents/${encodeURIComponent(id)}/threads/${encodeURIComponent(threadId)}/upload/${encodeURIComponent(file.id)}`
      })),
      timestamp: Date.now(),
      baseUserIds,
      idleSince: null
    });
    queuedMessages.set(threadId, queuedList);
    if (track) {
      track.signature = '';
      push(track);
      await delay(250);
      clearTimeout(track.timer);
      void pollTrack(track);
    }
  }

  async function drainDeferred(threadId) {
    if (drainingDeferred.has(threadId) || isThreadCurrentlyActive(threadId)) return;
    const queue = deferredSends.get(threadId);
    if (!queue?.length) return;
    drainingDeferred.add(threadId);
    const entry = queue.shift();
    if (!queue.length) deferredSends.delete(threadId);
    const track = tracks.get(threadId);
    if (track) {
      track.signature = '';
      push(track);
    }
    try {
      await dispatchNow(threadId, entry.body);
    } catch (error) {
      const current = tracks.get(threadId);
      if (current) {
        current.error = localizeError(error, 'Antigravity 发送排队消息失败。');
        current.signature = '';
        push(current);
      }
    } finally {
      drainingDeferred.delete(threadId);
    }
  }

  async function send(threadId, body) {
    const activeCdp = await ensureCdp();
    if (!activeCdp) throw Object.assign(new Error('Antigravity 当前未开启 CDP，请在电脑端开启 CDP 后发送消息。'), { status: 409, beforeSend: true });
    const delivery = body?.delivery === 'queue' ? 'queue' : body?.delivery === 'immediate' ? 'immediate' : 'native';
    const isActive = isThreadCurrentlyActive(threadId) && !await latestTurnFailed(threadId);
    if (delivery === 'queue' && (isActive || deferredSends.get(threadId)?.length)) {
      const files = uploads && body?.attachments?.length ? await uploads.resolve(threadId, body.attachments) : [];
      const ids = referenceIds(body?.references);
      const references = ids.length ? selectedReferences(ids, await readReferences(threadId)) : [];
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      const documents = files.filter(file => file.kind === 'document');
      const images = files.filter(file => file.kind === 'image');
      const displayText = text || (documents.length ? documents.map(doc => doc.name).join('、') : images.length ? '（已发送图片）' : '');
      const list = deferredSends.get(threadId) ?? [];
      list.push({
        id: 'deferred:' + randomUUID(),
        displayText,
        body: { text, attachments: body?.attachments ?? [], references: body?.references ?? [], requestId: body?.requestId },
        references: references.map(ref => ({ id: ref.id, label: ref.name || ref.label || ref.id })),
        attachments: files.map(file => ({
          name: file.name,
          kind: file.kind,
          url: `/api/agents/${encodeURIComponent(id)}/threads/${encodeURIComponent(threadId)}/upload/${encodeURIComponent(file.id)}`
        })),
        timestamp: Date.now()
      });
      deferredSends.set(threadId, list);
      const track = tracks.get(threadId);
      if (track) {
        track.signature = '';
        push(track);
      }
      return;
    }
    await dispatchNow(threadId, body, { interruptFirst: delivery === 'immediate' && isActive });
  }

  function takeDeferred(threadId, { itemId }) {
    const entry = takeQueuedMessage(deferredSends, threadId, itemId);
    const track = tracks.get(threadId);
    if (track) {
      track.signature = '';
      push(track);
    }
    return entry.body;
  }

  async function promote(threadId, body) {
    const itemId = typeof body?.itemId === 'string' ? body.itemId : '';
    if (!queuedMessages.get(threadId)?.some(entry => entry.id === itemId)) {
      await dispatchNow(threadId, takeDeferred(threadId, { itemId }), { interruptFirst: true });
      return;
    }
    if (isThreadCurrentlyActive(threadId)) {
      const activeCdp = await ensureCdp();
      if (activeCdp) await activeCdp.interrupt(threadId).catch(() => {});
    }
  }

  return {
    id,
    client: 'antigravity',
    label,
    accountLabel,
    isDefaultAccount,
    workspaceMode,
    home,
    userDataDir,
    modeLabel,
    getCapabilities,
    phoneCapabilities,
    get remoteDesktop() { return cdp; },
    ensureCdp,
    setCdpEndpoint,
    listThreads,
    findThread,
    stream,
    followUpItems(threadId) {
      const track = tracks.get(threadId);
      if (!track?.clients.size) throw Object.assign(new Error('请先打开这条会话。'), { status: 409 });
      return buildView(track).items;
    },
    readHistoryPage: async (threadId, cursor) => {
      const info = findThread(threadId);
      return transcriptStore.readPage(threadId, { limit: 8, cursor, running: Boolean(info?.running) });
    },
    readItemPage: (threadId, itemId, file, offset) => transcriptStore.readItemPage(threadId, itemId, file, offset),
    readCommandDetail: (threadId, itemId) => transcriptStore.readCommandDetail(threadId, itemId),
    readReferences: async threadId => (await readReferences(threadId)).map(publicReference),
    searchThreads: async (query, opts = {}) => {
      const { threads } = await listThreads();
      return searchTranscriptFiles(threads, {
        ...opts,
        format: 'antigravity',
        query,
        getFilePath: row => indexStore.find(row.id)?.transcriptPath || ''
      });
    },
    listSubagents: async threadId => indexStore.listSubagents(threadId),
    readSubagent: async (_threadId, subId) => transcriptStore.readPage(subId, { limit: 30 }),
    readArtifacts: async threadId => {
      const info = findThread(threadId);
      if (!info?.cwd) return [];
      const page = await transcriptStore.readPage(threadId, { limit: 50 });
      return collectThreadArtifacts(info.cwd, page.items);
    },
    setPin: async (threadId, pinned) => {
      if (!findThread(threadId) && !(await listThreads()).threads.some(row => row.id === threadId)) {
        throw Object.assign(new Error('找不到这条 Antigravity 会话。'), { status: 404 });
      }
      if (pinsPath) setThreadPinOverride(pinsPath, threadId, pinned);
      return listThreads();
    },
    threadTitleState: async threadId => {
      const info = findThread(threadId);
      const live = tracks.get(threadId)?.cdpSnapshot;
      const row = live || (await cdp?.index())?.threads.find(row => row.id === threadId);
      if (!info && !row) return;
      return {
        title: customThreadTitle(info?.nativeTitle) || row?.title,
        running: Boolean(info?.running || row?.active || row?.running) && !await latestTurnFailed(threadId)
      };
    },
    renameThread: async (threadId, title, current) => {
      if (!findThread(threadId) && !(await listThreads()).threads.some(row => row.id === threadId)) {
        throw Object.assign(new Error('找不到这条 Antigravity 会话。'), { status: 404 });
      }
      if (current && (!current() || customThreadTitle(findThread(threadId)?.nativeTitle))) return;
      indexStore.renameThread(threadId, title);
      const track = tracks.get(threadId);
      if (track) push(track);
    },
    deleteThread: async threadId => {
      if (!findThread(threadId)) throw Object.assign(new Error('找不到这条 Antigravity 会话。'), { status: 404 });
      queuedMessages.delete(threadId);
      deferredSends.delete(threadId);
      const track = tracks.get(threadId);
      if (track) {
        clearTimeout(track.timer);
        clearTimeout(track.pendingPush);
        for (const client of track.clients) {
          try { if (!client.writableEnded) client.end(); } catch {}
        }
        tracks.delete(threadId);
      }
      if (pinsPath) setPinnedThread(pinsPath, threadId, false);
      indexStore.deleteThread(threadId);
      return listThreads();
    },
    activate: async (threadId, body) => {
      const activeCdp = await ensureCdp();
      if (!activeCdp) throw Object.assign(new Error('请先在电脑端以 CDP 模式运行 Antigravity。'), { status: 409 });
      const info = findThread(threadId);
      await activeCdp.open(threadId, info?.title, { wake: !body?.recoverModeOnly });
      const track = tracks.get(threadId);
      if (track) void pollTrack(track);
    },
    send,
    promote,
    cancelQueued: takeDeferred,
    interrupt: async threadId => {
      deferredSends.delete(threadId);
      const activeCdp = await ensureCdp();
      if (!activeCdp) throw Object.assign(new Error('停止任务需要开启 Antigravity CDP 模式。'), { status: 409 });
      await activeCdp.interrupt(threadId);
    },
    approve: async (threadId, body) => {
      const activeCdp = await ensureCdp();
      if (!activeCdp) throw Object.assign(new Error('处理审批需要开启 Antigravity CDP 模式。'), { status: 409 });
      await activeCdp.approve(threadId, body);
    },
    answer: async (threadId, body) => {
      const activeCdp = await ensureCdp();
      if (!activeCdp) throw Object.assign(new Error('提交问答需要开启 Antigravity CDP 模式。'), { status: 409 });
      const info = findThread(threadId);
      await activeCdp.answer(threadId, body, info?.title);
    },
    async getNewThreadSettings() {
      const activeCdp = await ensureCdp();
      if (activeCdp) return activeCdp.modelSettings();
    },
    getSettings: async (threadId, approvalOnly) => {
      const activeCdp = await ensureCdp();
      if (!activeCdp) throw Object.assign(new Error('查看或切换设置需要开启 Antigravity CDP 模式。'), { status: 409 });
      if (approvalOnly) return { desktopPermissions: await activeCdp.permissionSettings(threadId) };
      return activeCdp.modelSettings(threadId);
    },
    setSettings: async (threadId, body) => {
      const activeCdp = await ensureCdp();
      if (!activeCdp) throw Object.assign(new Error('修改设置需要开启 Antigravity CDP 模式。'), { status: 409 });
      if (Object.hasOwn(body ?? {}, 'permissionMode')) return activeCdp.setPermissionMode(threadId, body);
      return activeCdp.setModelSettings(threadId, body);
    },
    slashCommands: async (threadId, body) => {
      const activeCdp = await ensureCdp();
      if (!activeCdp) throw Object.assign(new Error('斜杠命令需要开启 Antigravity CDP 模式。'), { status: 409 });
      return activeCdp.slashCommands(threadId, body);
    },
    createWorkspace: async body => {
      const name = validateWorkspaceName(body?.name);
      const path = await workspaceDirectory(body?.path, body?.createFolder === true);
      const { workspaceId } = indexStore.addWorkspace({ name, path });
      return { workspaceId };
    },
    createThread: async (body, { poolSettings } = {}) => {
      const activeCdp = await ensureCdp();
      if (!activeCdp) throw Object.assign(new Error('新建 Antigravity 会话需要开启 CDP 模式。'), { status: 409 });
      const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId : '';
      let ws = workspaceId ? indexStore.findWorkspace(workspaceId) : null;
      if (!ws && body?.cwd) {
        const path = await workspaceDirectory(body.cwd, false);
        ws = { id: workspaceId || 'directory:' + path, name: path.split(/[\\/]/).at(-1) || path, path };
      }
      const created = await activeCdp.createConversation();
      if (created?.threadId && body?.name?.trim()) indexStore.renameThread(created.threadId, body.name.trim());
      if (created?.threadId && ws) {
        threadWorkspaces.set(created.threadId, {
          workspaceId: ws.id,
          workspaceName: ws.name,
          cwd: ws.path || ''
        });
      }
      // Continuity applies pool settings after opening this specific conversation.
      const defaults = poolSettings ? null : getClientDefaults?.('antigravity');
      if (defaults) {
        if (defaults.permissionMode) {
          await activeCdp.setPermissionMode(created?.threadId, { permissionMode: defaults.permissionMode }).catch(() => {});
        }
        if (defaults.model || defaults.effort) {
          await activeCdp.setModelSettings(created?.threadId, {
            ...(defaults.model ? { model: defaults.model } : {}),
            ...(defaults.effort ? { effort: defaults.effort } : {})
          }).catch(() => {});
        }
      }
      return { ...created, ...(ws ? { workspaceId: ws.id } : {}) };
    },
    readQuota: async ({ force = false } = {}) => {
      const activeCdp = await ensureCdp();
      if (!activeCdp) return {};
      return activeCdp.readQuota({ force }).catch(async err => {
        await resetBrokenCdp(err);
        return {};
      });
    },
    isAvailable: () => !isDefaultAccount || Boolean(cdp || antigravityDataExists(home) || detectAntigravityInstall()),
    async close() {
      for (const track of tracks.values()) {
        clearTimeout(track.timer);
        clearTimeout(track.pendingPush);
      }
      tracks.clear();
      indexStore.close();
      await cdp?.close();
    }
  };
}
