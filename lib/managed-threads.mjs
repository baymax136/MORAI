import { randomUUID } from 'node:crypto';
import { composeDocumentInput } from './attachments.mjs';
import { codexModelDefaults } from './client-defaults.mjs';
import { readCodexTurns } from './create-native.mjs';
import { publicThreadGoal } from './thread-goal.mjs';
import { codexTurnFailure } from './transcript.mjs';
import { exhaustedQuotaMessage, localizeTurnError } from '../public/error-text.js';

const approvals = new Map([
  ['item/commandExecution/requestApproval', 'command'],
  ['item/fileChange/requestApproval', 'file']
]);
const userInput = 'item/tool/requestUserInput';
const permissionRequest = 'item/permissions/requestApproval';
const approvalOutcomes = new Set(['completed', 'failed', 'declined', 'interrupted']);

export function createManagedThreads(connect, changed, viewed, shared = false, readActivity, pool) {
  const sessions = new Map();
  const pendingPolicies = new Map();
  const initialModels = new Map();
  const summarizedHistory = new Set();

  function switchOnQuota(session, id, error) {
    if (!session.route || !id || !session.startedHere || session.closing || session.cancelled ||
        session.switching || session.completedTurn === id || session.turnId !== id ||
        session.requests.size) return false;
    if (!session.route.fail(error)) return false;
    // Reserve this turn until its replacement has actually started. This keeps
    // queued messages, approvals and the phone's stop button on the same thread.
    session.switching = true;
    session.handoff.resolve(id);
    publish(session);
    return true;
  }

  function finishTurn(session, id, failure, turn) {
    if (!id) return;
    const current = !session.turnId || session.turnId === id;
    if (current) {
      session.turnId = undefined;
      session.awaitingTurnId = false;
      session.completedTurn = id;
      session.startedHere = false;
    }
    for (const [key, request] of session.requests) {
      if (request.params.turnId === id) session.requests.delete(key);
    }
    if (!failure) return;
    // The error notification can be the only terminal event. A later history
    // read may still say inProgress or omit this turn entirely.
    if (!session.failures.has(id) || exhaustedQuotaMessage(failure)) session.failures.set(id, failure);
    if (session.failures.size > 16) session.failures.delete(session.failures.keys().next().value);
    if (current && session.state && !session.state.turns.some(row => row.id === id)) {
      session.state.turns.push({ id, items: turn?.items ?? [] });
    }
  }

  function applyFailures(session, turns) {
    if (!session.failures.size) return turns;
    const failed = session.completedTurn;
    if (!session.turnId && session.failures.has(failed) && !turns.some(turn => turn.id === failed)) {
      const previous = session.state.turns.find(turn => turn.id === failed);
      turns = [...turns, previous ?? { id: failed, items: [] }];
    }
    return turns.map(turn => {
      const message = session.failures.get(turn.id);
      return message ? { ...turn, status: 'failed', error: { message } } : turn;
    });
  }

  function publish(session) {
    if (sessions.get(session.id) !== session || !session.ready) return;
    session.state.requests = [...session.requests.values()];
    session.state.goal = session.goal;
    if (shared) session.state.approvalResult = session.approvalResult;
    session.state.managedTurnId = session.turnId ?? null;
    if (session.route) session.state.pool = session.route.info();
    session.state.threadRuntimeStatus = { type: session.turnId ? 'active' : 'idle' };
    changed(session.id, session.state);
  }

  function releaseIdle(session) {
    clearTimeout(session.idleTimer);
    if (!session.state || viewed(session.id) || session.turnId || session.writing || session.requests.size) return;
    session.idleTimer = setTimeout(() => {
      if (!viewed(session.id) && !session.turnId && !session.writing && !session.requests.size) session.stop();
    }, 30_000).unref();
  }

  async function load(session) {
    if (session.switching || session.resuming) return;
    const request = session.request;
    let turns;
    try {
      turns = await readCodexTurns(session.request, session.id, shared ? {
        limit: 8, itemsView: summarizedHistory.has(session.id) ? 'summary' : 'full'
      } : undefined);
    } catch (error) {
      if (shared && error.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') summarizedHistory.add(session.id);
      throw error;
    }
    if (sessions.get(session.id) !== session || session.switching || request !== session.request) return;
    const current = session.turnId ? turns.find(turn => turn.id === session.turnId) : turns.at(-1);
    const activity = current?.status === 'inProgress' ? readActivity?.(session.id) : undefined;
    const failure = codexTurnFailure(current) || (activity?.turnId === current?.id && activity?.error);
    if (failure && (session.turnId || !session.completedTurn || session.completedTurn === current.id)) {
      if (switchOnQuota(session, current.id, current.error ?? current.items?.at(-1)?.error)) return;
      finishTurn(session, current.id, failure, current);
    }
    session.state.turns = applyFailures(session, turns);
    if (turns.length || session.turnId || session.awaitingTurnId) initialModels.delete(session.id);
    else if (initialModels.has(session.id)) {
      session.state.latestThreadSettings = { ...session.state.latestThreadSettings, ...initialModels.get(session.id) };
    }
    session.state.historyPending = false;
    if (shared && session.awaitingTurnId) {
      const current = session.state.turns.at(-1);
      if (current?.status === 'inProgress' && current.id !== session.completedTurn) {
        session.turnId ??= current.id;
        session.awaitingTurnId = false;
      }
    }
    publish(session);
  }

  function schedule(session) {
    if (session.closing || session.switching) return;
    session.dirty = true;
    if (!session.ready || session.refreshing || session.timer) return;
    session.timer = setTimeout(async () => {
      session.timer = undefined;
      session.dirty = false;
      session.refreshing = true;
      try { await load(session); }
      catch {
        session.dirty = true;
        session.state.historyPending = true;
      }
      finally {
        session.refreshing = false;
        if (session.dirty) schedule(session);
      }
    }, session.state.historyPending ? 3000 : 450);
  }

  function receive(session, message) {
    const { id, method, params } = message;
    if (session.closing || session.switching) return;
    if (id !== undefined) {
      if (params?.threadId === session.id && (shared || approvals.has(method) || method === userInput || method === permissionRequest)) {
        if (!session.requests.has(id)) session.requests.set(id, { ...message, id: randomUUID() });
        if (shared && typeof params.turnId === 'string' && params.turnId !== session.completedTurn) {
          session.turnId ??= params.turnId;
          session.awaitingTurnId = false;
        }
        publish(session);
        schedule(session);
      } else if (!shared && session.respond) {
        void session.respond(id, { error: { code: -32601, message: 'MORAI does not support this request.' } }).catch(() => {});
      }
      return;
    }
    if (params?.threadId !== session.id) return;
    if (method === 'thread/goal/updated' || method === 'thread/goal/cleared') {
      const goal = publicThreadGoal(method === 'thread/goal/cleared' ? null : params.goal, session.id);
      if (goal !== undefined) {
        session.goal = goal;
        publish(session);
      }
      return;
    }
    if (method === 'thread/settings/updated' && params.threadSettings) {
      if (Object.hasOwn(params.threadSettings, 'approvalPolicy')) pendingPolicies.delete(session.id);
      if (session.ready && !session.writing && (params.threadSettings.model || params.threadSettings.effort)) {
        initialModels.delete(session.id);
      }
      session.latestThreadSettings = params.threadSettings;
      if (session.state) session.state.latestThreadSettings = session.latestThreadSettings;
      publish(session);
      return;
    }
    if (method === 'serverRequest/resolved') {
      const resolved = session.requests.get(params.requestId);
      const kind = approvals.get(resolved?.method);
      if (shared && kind) {
        session.approvalResult = {
          kind, itemId: resolved.params.itemId, status: resolved.outcome ?? 'resolved'
        };
      }
      session.requests.delete(params.requestId);
      publish(session);
    } else if (shared && method === 'item/completed' && approvalOutcomes.has(params.item?.status)) {
      const { id: itemId, status } = params.item;
      for (const request of session.requests.values()) {
        if (request.params.itemId === itemId) request.outcome = status;
      }
      if (session.approvalResult?.itemId === itemId) {
        session.approvalResult = { ...session.approvalResult, status };
        publish(session);
      }
    } else if (method === 'thread/tokenUsage/updated') {
      if (session.state) {
        session.state.latestTokenUsageInfo = params.tokenUsage;
        publish(session);
      }
    } else if (method === 'thread/status/changed' && params.status?.type === 'idle') {
      session.awaitingTurnId = false;
    } else if (method === 'turn/started') {
      initialModels.delete(session.id);
      if (session.failures.has(params.turn.id)) return;
      session.turnId = params.turn.id;
      session.awaitingTurnId = false;
      session.approvalResult = undefined;
      publish(session);
    } else if (method === 'turn/completed' || method === 'turn/error' || method === 'error') {
      const error = params.error ?? params.turn?.error ?? params;
      const turnId = params.turn?.id ?? params.turnId ?? (exhaustedQuotaMessage(error) ? session.turnId : undefined);
      if (!turnId || params.willRetry || error?.willRetry) return;
      if (params.turn?.status !== 'interrupted' && switchOnQuota(session, turnId, error)) return;
      const failure = method === 'turn/completed' ? codexTurnFailure(params.turn)
        : localizeTurnError(error);
      finishTurn(session, turnId, failure, params.turn);
      if (session.state) session.state.turns = applyFailures(session, session.state.turns);
      publish(session);
    }
    schedule(session);
    releaseIdle(session);
  }

  function resume(id) {
    const existing = sessions.get(id);
    if (existing) return existing.open;
    const opened = Promise.withResolvers();
    const finished = Promise.withResolvers();
    const session = {
      route: pool?.route(id),
      id, requests: new Map(), failures: new Map(), open: opened.promise, stop() {
        this.closing = true;
        clearTimeout(this.timer);
        clearTimeout(this.idleTimer);
        finished.resolve();
      }
    };
    sessions.set(id, session);
    let phase = '连接 App Server';
    let failure;
    async function initialize(request, result) {
      session.state = {
        id, title: result.thread.name, cwd: result.cwd ?? result.thread.cwd, turns: [],
        readOnly: result.thread.canAcceptDirectInput === false,
        latestCollaborationMode: result.collaborationMode,
        latestThreadSettings: session.latestThreadSettings ?? {
          model: result.model, effort: result.reasoningEffort,
          serviceTier: result.serviceTier, approvalPolicy: pendingPolicies.get(id) ?? result.approvalPolicy,
          approvalsReviewer: result.approvalsReviewer,
          activePermissionProfile: result.activePermissionProfile, sandboxPolicy: result.sandbox
        }
      };
      phase = '读取会话历史';
      if (shared) {
        session.awaitingTurnId = !session.turnId && !session.completedTurn && result.thread.status?.type === 'active';
        try { await load(session); }
        catch {
          session.dirty = true;
          session.state.historyPending = true;
        }
        const current = session.state.turns.at(-1);
        if (current?.status === 'inProgress' && session.completedTurn !== current.id) session.turnId ??= current.id;
      } else {
        await load(session);
      }
      session.ready = true;
      publish(session);
      if (session.goal === undefined) {
        void request('thread/goal/get', { threadId: id }).then(result => {
          if (session.closing || sessions.get(id) !== session || session.goal !== undefined) return;
          session.goal = publicThreadGoal(result?.goal, id);
          if (session.goal !== undefined) publish(session);
        }).catch(() => {});
      }
      if (session.dirty) schedule(session);
      releaseIdle(session);
      opened.resolve();
    }

    async function continueTask(request, checkpoint, prior) {
      phase = '核对聚合会话';
      const turns = await readCodexTurns(request, id);
      if (session.closing || session.cancelled) return;
      await session.route.verify(turns, checkpoint);
      if (session.closing || session.cancelled) return;
      session.completedTurn = checkpoint.turnId;
      session.switching = false;
      session.resuming = true;
      phase = '继续聚合任务';
      // Only Codex can restore tool state. An empty continuation never
      // resubmits the original instruction, attachments or tool calls.
      const { turn } = await request('turn/start', {
        threadId: id, input: [], turnTrigger: 'morai_quota_resume', clientUserMessageId: randomUUID(),
        parentTurnId: checkpoint.turnId, rootTurnId: checkpoint.rootTurnId,
        model: prior.model, effort: prior.effort, serviceTier: prior.serviceTier,
        approvalPolicy: prior.approvalPolicy, approvalsReviewer: prior.approvalsReviewer,
        ...(prior.activePermissionProfile?.id ? { permissions: prior.activePermissionProfile.id } : { sandboxPolicy: prior.sandboxPolicy })
      });
      session.resuming = false;
      if (!turn?.id) throw new Error('未能确认聚合任务已经继续，请检查原会话后再操作。');
      if (session.closing || session.cancelled) {
        if (turn.status === 'inProgress') await request('turn/interrupt', { threadId: id, turnId: turn.id }).catch(() => {});
        return;
      }
      if (session.turnId === checkpoint.turnId) session.turnId = turn.id;
      pool?.record?.(id, 'continued', undefined, session.route.info().id);
      session.state.turns = [...turns, turn];
      acceptTurn(session, turn);
      schedule(session);
    }

    async function run(request, respond, disconnected, checkpoint) {
      if (session.closing) return;
      if (session.route) session.handoff = Promise.withResolvers();
      Object.assign(session, { request, respond });
      phase = '恢复会话';
      const prior = checkpoint && session.state.latestThreadSettings;
      const result = await request('thread/resume', { threadId: id, excludeTurns: true,
        ...(prior ? { model: prior.model, approvalPolicy: prior.approvalPolicy,
          approvalsReviewer: prior.approvalsReviewer, permissions: prior.activePermissionProfile?.id } : {}) });
      if (result.thread?.id !== id || (!shared && result.thread.canAcceptDirectInput === false)) {
        throw new Error('这条会话无法直接发送消息。');
      }
      session.route?.check(result);
      if (checkpoint) await continueTask(request, checkpoint, prior);
      else await initialize(request, result);

      phase = '接收会话更新';
      const wait = [finished.promise, disconnected];
      if (session.route) wait.push(session.handoff.promise);
      const outcome = await Promise.race(wait);
      if (session.closing) await request('thread/unsubscribe', { threadId: id }).catch(() => {});
      else if (session.switching && outcome === session.turnId) {
        phase = '保存聚合会话';
        const saved = await session.route.checkpoint(request, session.turnId);
        await request('thread/unsubscribe', { threadId: id });
        return saved;
      } else if (outcome) throw outcome;
    }

    async function runConnections() {
      const open = session.route?.connect ?? connect;
      let checkpoint;
      do {
        if (checkpoint) session.route.advance();
        const resumeFrom = checkpoint;
        checkpoint = await open((request, respond, disconnected) => run(request, respond, disconnected, resumeFrom),
          message => receive(session, message));
        // usingCodexServer waits for the old writer to exit before returning.
      } while (session.route && checkpoint && !session.closing && !session.cancelled);
    }
    session.run = runConnections().catch(error => {
      if (session.route && (session.switching || session.resuming) && !session.cancelled && !session.closing) {
        pool.record?.(id, 'paused', session.route.info().id);
      }
      failure = { phase, error };
      opened.reject(/already has an active writer/i.test(error.message)
        ? new Error('这条会话仍由另一个 Codex 进程占用。释放会话后可重试。') : error);
    }).finally(() => {
      session.stop();
      sessions.delete(id);
      changed(id, undefined, failure);
    });
    return session.open;
  }

  async function mutate(id, operation) {
    const session = sessions.get(id);
    if (!session?.ready || session.closing) throw new Error('请先在 MORAI 中继续此会话。');
    if (session.writing || session.switching || session.resuming) {
      throw Object.assign(new Error('MORAI 正在处理上一步。'), { beforeSend: true, status: 409 });
    }
    session.writing = true;
    try { return await operation(session); }
    finally {
      session.writing = false;
      schedule(session);
      releaseIdle(session);
    }
  }

  function acceptTurn(session, turn) {
    const failure = codexTurnFailure(turn);
    if (failure) {
      if (session.route && !session.turnId && session.completedTurn !== turn.id) session.turnId = turn.id;
      if (session.switching || switchOnQuota(session, turn.id, turn.error)) return;
      finishTurn(session, turn.id, failure, turn);
      session.state.turns = applyFailures(session, session.state.turns);
    } else if (turn && session.completedTurn !== turn.id && !session.failures.has(turn.id) && turn.status === 'inProgress') {
      session.turnId = turn.id;
    } else if (session.route && turn && ['completed', 'interrupted'].includes(turn.status)) {
      finishTurn(session, turn.id);
    }
    publish(session);
  }

  return {
    resume,
    busy: key => [...sessions.values()].some(s => (!key || sessions.get(key) === s) &&
      (!s.ready || s.writing || s.switching || s.resuming || s.turnId || s.requests.size)),
    // Empty threads can lose thread/start overrides when resumed by a different App Server.
    rememberInitialModel(id, defaults) {
      const settings = codexModelDefaults(defaults);
      if (!Object.keys(settings).length) return;
      initialModels.set(id, settings);
      if (initialModels.size > 512) initialModels.delete(initialModels.keys().next().value);
    },
    state(id) { const session = sessions.get(id); return session?.ready ? session.state : undefined; },
    pending(id) { const session = sessions.get(id); return Boolean(session && !session.ready); },
    visibility(id) { const session = sessions.get(id); if (session) releaseIdle(session); },
    send(id, text, files, references, clientUserMessageId = randomUUID()) {
      const prompt = composeDocumentInput(text, files.filter(file => file.kind === 'document'));
      const input = [
        ...(prompt ? [{ type: 'text', text: prompt, text_elements: [] }] : []),
        ...files.filter(file => file.kind === 'image').map(file => ({ type: 'localImage', path: file.path })),
        ...references
      ];
      return mutate(id, async session => {
        const params = { threadId: id, input, clientUserMessageId };
        if (initialModels.has(id) && session.state.historyPending) await load(session);
        if (session.awaitingTurnId) throw new Error('正在同步这一轮任务，请稍后发送。');
        if (session.turnId) {
          await session.request('turn/steer', { ...params, expectedTurnId: session.turnId });
        } else {
          const approvalPolicy = pendingPolicies.get(id);
          session.route?.begin();
          session.startedHere = true;
          session.cancelled = false;
          const { turn } = await session.request('turn/start', {
            ...params, ...initialModels.get(id), ...(approvalPolicy ? { approvalPolicy } : {})
          });
          initialModels.delete(id);
          if (turn?.id && !session.switching && turn.status !== 'failed') pool?.record?.(id, 'resolved');
          if (approvalPolicy) pendingPolicies.delete(id);
          acceptTurn(session, turn);
        }
      });
    },
    updateSettings(id, updates) {
      return mutate(id, async session => {
        try {
          await session.request('thread/settings/update', { threadId: id, ...updates,
            ...(updates.serviceTier === 'default' ? { serviceTier: null } : {}) });
          if (updates.model || updates.effort) initialModels.delete(id);
          if (Object.hasOwn(updates, 'approvalPolicy')) pendingPolicies.delete(id);
        } catch (error) {
          if (error.code !== -32601) throw error;
          if (Object.keys(updates).length !== 1 || typeof updates.approvalPolicy !== 'string') {
            throw new Error('当前 Codex App Server 不支持修改会话权限，请更新 Codex 桌面端。');
          }
          pendingPolicies.set(id, updates.approvalPolicy);
          session.state.latestThreadSettings = { ...session.state.latestThreadSettings, approvalPolicy: updates.approvalPolicy };
          publish(session);
        }
      });
    },
    reply(id, requestId, result) {
      return mutate(id, async session => {
        const entry = [...session.requests].find(([, request]) => request.id === requestId);
        if (!entry) throw new Error('此请求已由 Codex 处理。');
        await session.respond(entry[0], { result });
        if (!shared) {
          session.requests.delete(entry[0]);
          publish(session);
        }
      });
    },
    interrupt(id, turnId) {
      const active = sessions.get(id);
      if (active?.route && active.turnId === turnId) {
        active.cancelled = true;
        if (active.switching || active.resuming) {
          pool?.record?.(id, 'cancelled');
          active.stop();
          return active.run;
        }
      }
      return mutate(id, session => {
        if (!session.turnId || session.turnId !== turnId) throw new Error('这一轮已结束或已切换。');
        return session.request('turn/interrupt', { threadId: id, turnId });
      });
    },
    async release(id) {
      const session = sessions.get(id);
      if (!session) return;
      if (!session.ready || session.writing || session.turnId || session.requests.size) throw new Error('请等待这一轮结束后再交还会话。');
      session.stop();
      await session.run;
    },
    async close() {
      for (const session of sessions.values()) session.stop();
      await Promise.all([...sessions.values()].map(session => session.run));
    }
  };
}
