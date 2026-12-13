import { randomUUID } from 'node:crypto';
import { composeDocumentInput } from './attachments.mjs';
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

export function createManagedThreads(connect, changed, viewed, shared = false, readActivity) {
  const sessions = new Map();
  const pendingPolicies = new Map();
  const summarizedHistory = new Set();

  function finishTurn(session, id, failure, turn) {
    if (!id) return;
    const current = !session.turnId || session.turnId === id;
    if (current) {
      session.turnId = undefined;
      session.awaitingTurnId = false;
      session.completedTurn = id;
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
    let turns;
    try {
      turns = await readCodexTurns(session.request, session.id, shared ? {
        limit: 8, itemsView: summarizedHistory.has(session.id) ? 'summary' : 'full'
      } : undefined);
    } catch (error) {
      if (shared && error.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') summarizedHistory.add(session.id);
      throw error;
    }
    if (sessions.get(session.id) !== session) return;
    const current = session.turnId ? turns.find(turn => turn.id === session.turnId) : turns.at(-1);
    const activity = current?.status === 'inProgress' ? readActivity?.(session.id) : undefined;
    const failure = codexTurnFailure(current) || (activity?.turnId === current?.id && activity?.error);
    if (failure && (session.turnId || !session.completedTurn || session.completedTurn === current.id)) {
      finishTurn(session, current.id, failure, current);
    }
    session.state.turns = applyFailures(session, turns);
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
    if (session.closing) return;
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
    if (session.closing) return;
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
      if (session.failures.has(params.turn.id)) return;
      session.turnId = params.turn.id;
      session.awaitingTurnId = false;
      session.approvalResult = undefined;
      publish(session);
    } else if (method === 'turn/completed' || method === 'turn/error' || method === 'error') {
      const error = params.error ?? params.turn?.error ?? params;
      const turnId = params.turn?.id ?? params.turnId ?? (exhaustedQuotaMessage(error) ? session.turnId : undefined);
      if (!turnId || params.willRetry || error?.willRetry) return;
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
    session.run = connect(async (request, respond, disconnected) => {
      Object.assign(session, { request, respond });
      phase = '恢复会话';
      const result = await request('thread/resume', { threadId: id, excludeTurns: true });
      if (result.thread?.id !== id || (!shared && result.thread.canAcceptDirectInput === false)) {
        throw new Error('这条会话无法直接发送消息。');
      }
      session.state = {
        id, title: result.thread.name, cwd: result.cwd ?? result.thread.cwd, turns: [],
        readOnly: result.thread.canAcceptDirectInput === false,
        latestCollaborationMode: result.collaborationMode,
        latestThreadSettings: session.latestThreadSettings ?? {
          model: result.model, effort: result.reasoningEffort,
          serviceTier: result.serviceTier, approvalPolicy: pendingPolicies.get(id) ?? result.approvalPolicy,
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
      phase = '接收会话更新';
      const disconnectError = await Promise.race([finished.promise, disconnected]);
      if (session.closing) await request('thread/unsubscribe', { threadId: id }).catch(() => {});
      else if (disconnectError) throw disconnectError;
    }, message => receive(session, message)).catch(error => {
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
    if (session.writing) throw new Error('MORAI 正在处理上一步。');
    session.writing = true;
    try { return await operation(session); }
    finally {
      session.writing = false;
      schedule(session);
      releaseIdle(session);
    }
  }

  return {
    resume,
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
        if (session.awaitingTurnId) throw new Error('正在同步这一轮任务，请稍后发送。');
        if (session.turnId) {
          await session.request('turn/steer', { ...params, expectedTurnId: session.turnId });
        } else {
          const approvalPolicy = pendingPolicies.get(id);
          const { turn } = await session.request('turn/start', {
            ...params, ...(approvalPolicy ? { approvalPolicy } : {})
          });
          if (approvalPolicy) pendingPolicies.delete(id);
          const failure = codexTurnFailure(turn);
          if (failure) {
            finishTurn(session, turn.id, failure, turn);
            session.state.turns = applyFailures(session, session.state.turns);
          } else if (turn && session.completedTurn !== turn.id && !session.failures.has(turn.id) && turn.status === 'inProgress') {
            session.turnId = turn.id;
          }
          publish(session);
        }
      });
    },
    updateSettings(id, updates) {
      return mutate(id, async session => {
        try {
          await session.request('thread/settings/update', { threadId: id, ...updates });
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
