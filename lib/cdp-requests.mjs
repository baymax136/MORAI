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
  if (!turnStates.listening) {
    turnStates.listening = true;
    window.addEventListener('message', ({ data }) => {
      if (data?.hostId !== 'local' || data.type !== 'mcp-notification') return;
      const { method, params } = data.message ?? data;
      const turnId = params?.turn?.id ?? params?.turnId;
      if (method === 'turn/started' && params?.threadId) {
        turnStates.set(params.threadId, { active: true, turnId });
      } else if (['turn/completed', 'turn/error', 'turn/cancelled'].includes(method) && params?.threadId) {
        const current = turnStates.get(params.threadId);
        if (!current || current.turnId === turnId) turnStates.set(params.threadId, { active: false, turnId });
      }
      if (method === 'thread/closed') turnStates.delete(params?.threadId);
    });
  }
  if (!requests.listening) {
    requests.listening = true;
    window.addEventListener('message', event => {
      const message = event.data;
      if (message?.hostId !== 'local') return;
      if (message.type === 'mcp-request') {
        const request = message.request;
        if (request?.method !== 'item/tool/requestUserInput' ||
          typeof request.params?.threadId !== 'string' ||
          !(typeof request.id === 'string' || Number.isSafeInteger(request.id))) return;
        requests.set(request.id, { request, replied: false });
        if (requests.size > 64) requests.delete(requests.keys().next().value);
      } else if (message.type === 'mcp-notification') {
        const { method, params } = message.message ?? message;
        if (method === 'account/updated') requests.clear();
        if (method === 'serverRequest/resolved') requests.delete(params?.requestId);
        if (method === 'turn/completed' || method === 'thread/closed') {
          for (const [id, { request }] of requests) {
            if (request.params.threadId === params?.threadId &&
                (method === 'thread/closed' || request.params.turnId === params.turn?.id)) requests.delete(id);
          }
        }
      }
    });
  }
  if (operation === 'read') return {
    requests: [...requests.values()].flatMap(({ request, replied }) => scoped(request.params) && !replied ? [request] : []),
    goalRevision: requests.goalUpdates.get(threadId),
    turnStates: Object.fromEntries(turnStates)
  };
  const entry = requests.get(requestId);
  if (!entry || entry.replied || !scoped(entry.request.params)) return { issue: '问题已处理或不再有效。' };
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
