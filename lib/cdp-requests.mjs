export function inspectRequests({ operation, threadId, target, requestId, result }) {
  if (location.protocol + '//' + location.host !== target ||
      typeof window.electronBridge?.sendMessageFromView !== 'function') return { requests: [] };
  const key = Symbol.for('morai.cdp.pending-input');
  const requests = window[key] ??= new Map();
  const turnStates = globalThis[Symbol.for('morai.cdp.turn-state')] ??= new Map();
  const scoped = params => params?.threadId === threadId;
  if (!requests.goalUpdates) {
    const goalUpdates = requests.goalUpdates = new Map();
    let goalRevision = 0;
    window.addEventListener('message', ({ data }) => {
      if (data?.hostId !== 'local' || data.type !== 'mcp-notification') return;
      const { method, params } = data.message ?? data;
      if (method === 'account/updated') goalUpdates.clear();
      if ((method === 'thread/goal/updated' || method === 'thread/goal/cleared') && typeof params?.threadId === 'string') {
        goalUpdates.delete(params.threadId);
        goalUpdates.set(params.threadId, ++goalRevision);
        if (goalUpdates.size > 64) goalUpdates.delete(goalUpdates.keys().next().value);
      }
    });
  }
  if (!turnStates.failures) {
    turnStates.listening = true;
    const failures = turnStates.failures = new Map();
    window.addEventListener('message', ({ data }) => {
      if (data?.hostId !== 'local' || data.type !== 'mcp-notification') return;
      const { method, params } = data.message ?? data;
      if (method === 'account/updated') {
        turnStates.clear();
        failures.clear();
      }
      const id = params?.threadId;
      if (!id) return;
      const current = turnStates.get(id);
      const turnId = params.turn?.id ?? params.turnId ??
        (method === 'error' && params.willRetry === false ? current?.turnId : undefined);
      if (method === 'turn/started') {
        failures.delete(id);
        turnStates.set(id, { active: true, turnId });
      } else if (['turn/completed', 'turn/error', 'error', 'turn/cancelled'].includes(method)) {
        const error = params.error ?? params.turn?.error;
        if (!turnId || (current && current.turnId !== turnId) || params.willRetry || error?.willRetry) return;
        const failed = method === 'error' || method === 'turn/error' || params.turn?.status === 'failed' || error;
        if (failed && (!failures.has(id) || method === 'error' || method === 'turn/error')) {
          failures.set(id, {
            message: String((typeof error === 'string' ? error : error?.message) ?? params.message ?? '').slice(0, 2000),
            codexErrorInfo: error?.codexErrorInfo ?? params.codexErrorInfo ?? error?.code
          });
          if (failures.size > 64) failures.delete(failures.keys().next().value);
        }
        turnStates.set(id, { active: false, turnId });
        for (const [key, { request }] of requests) {
          if (request.params.threadId === id && request.params.turnId === turnId) requests.delete(key);
        }
      }
      if (method === 'thread/closed') {
        turnStates.delete(id);
        failures.delete(id);
      }
    });
  }
  if (!requests.listening) {
    requests.listening = true;
    window.addEventListener('message', event => {
      const message = event.data;
      if (message?.hostId !== 'local') return;
      if (message.type === 'mcp-request') {
        const request = message.request;
        if (!['item/tool/requestUserInput', 'item/commandExecution/requestApproval', 'item/fileChange/requestApproval',
          'item/permissions/requestApproval'].includes(request?.method) ||
          typeof request.params?.threadId !== 'string' ||
          !(typeof request.id === 'string' || Number.isSafeInteger(request.id))) return;
        requests.set(request.id, { request, replied: false });
        if (requests.size > 64) requests.delete(requests.keys().next().value);
      } else if (message.type === 'mcp-notification') {
        const { method, params } = message.message ?? message;
        if (method === 'account/updated') requests.clear();
        if (method === 'serverRequest/resolved') requests.delete(params?.requestId);
        if (method === 'thread/closed') {
          for (const [id, { request }] of requests) {
            if (request.params.threadId === params?.threadId) requests.delete(id);
          }
        }
      }
    });
  }
  // Reuse the existing renderer listener after a MORAI service update. A
  // completed event from before this editor started replying is insufficient.
  const slot = globalThis[Symbol.for('morai.cdp.window')];
  for (const [id, previous] of slot?.background ?? []) {
    const latest = turnStates.get(id);
    if (latest?.active !== false || latest === previous) continue;
    slot.background.delete(id);
    const chat = slot.chatActivity?.get(id);
    if (chat) chat.running = false;
  }
  if (operation === 'read') return {
    pendingActions: [...requests.values()].flatMap(({ request, replied }) => replied ? [] :
      [[request.params.threadId, request.method === 'item/tool/requestUserInput' ? 'question' : 'approval', request.id]]),
    requests: [...requests.values()].flatMap(({ request, replied }) =>
      request.method === 'item/tool/requestUserInput' && scoped(request.params) && !replied ? [request] : []),
    goalRevision: requests.goalUpdates.get(threadId),
    turnFailure: turnStates.failures.get(threadId),
    turnStates: Object.fromEntries(turnStates)
  };
  const entry = requests.get(requestId);
  if (!entry || entry.request.method !== 'item/tool/requestUserInput' || entry.replied || !scoped(entry.request.params)) return { issue: '问题已处理或不再有效。' };
  entry.replied = true;
  return new Promise(resolve => {
    const timer = setInterval(() => {
      if (requests.has(requestId) && performance.now() < deadline) return;
      clearInterval(timer);
      resolve(requests.has(requestId) ? { issue: '回答已提交，正在等待 Codex 确认。' } : { confirmed: true });
    }, 100);
    const deadline = performance.now() + 3000;
    Promise.resolve().then(() => window.electronBridge.sendMessageFromView({
      type: 'mcp-response', hostId: 'local', threadId, requestMethod: entry.request.method,
      response: { id: requestId, result }
    })).catch(() => {
      clearInterval(timer);
      entry.replied = false;
      resolve({ issue: '桌面连接已断开，请刷新问题状态。' });
    });
  });
}
