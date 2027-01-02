// Only these event codes and numeric measurements may enter a journal.
// Labels, prompts, errors, URLs, paths, command lines and account names stay out.
// Actions describe an issue. They are not events and cannot be saved on their own.
export const actionNames = {
  machines: '切换电脑', inbox: '消息中心', tools: '会话工具', diagnostics: '对话日志',
  chooseWindow: '连接桌面窗口', retryWindow: '重连窗口', send: '发送消息', verify: '核对回执',
  upload: '上传附件', approval: '处理审批', answer: '提交回答', account: '切换账号',
  interrupt: '停止回复', cancel: '取消发送', draft: '处理桌面草稿'
};
export const categories = { error: '异常', performance: '响应慢', recovery: '恢复' };
const eventNames = {
  performance: { slow: '弹窗响应较慢', delay: '请求耗时较长' },
  recovery: { restored: '会话连接已恢复', online: '网络已恢复', recovered: '迟到的回执已确认送达', continued: '额度耗尽后已接续' },
  error: {
    failed: '发送失败', timedOut: '发送超时', uncertain: '尚未确认送达', rejected: '操作未成功',
    conflict: '窗口绑定已变化', busy: '窗口被占用', closed: '窗口已关闭', switchedThread: '窗口已切换会话',
    modal: '电脑弹窗待处理', desktopDraft: '桌面有未发送草稿', offline: '网络已断开',
    interrupted: '会话连接中断', unavailable: '电脑暂不可用', disconnected: '桌面未连接',
    quota: '账号额度用尽', paused: '自动接续已暂停', exhausted: '没有可用账号',
    denied: '需要重新授权', limited: '请求过于频繁', network: '请求未能完成',
    pageError: '页面运行异常', resource: '页面资源加载失败', storage: '本机存储不可用',
    taskFailed: '本轮执行失败',
    receiptMissing: '未找到发送回执', unready: '等待输入框超时', mismatch: '会话与发送目标不符',
    version: '当前电脑版本不支持此操作', timeout: '请求超时', serverError: '电脑端处理异常'
  }
};
export const eventTypes = new Map(Object.entries(eventNames).flatMap(([kind, texts]) =>
  Object.entries(texts).map(([code, label]) => [code, { kind, label }])));
export const journalLifetime = 7 * 86400000;
export const journalLimit = 2000;

// Opaque correlation labels for display only. Never used to authorize or route a request.
export function logTag(value) {
  if (!value) return '';
  let a = 2166136261, b = 5381;
  for (const c of String(value)) {
    a = Math.imul(a ^ c.codePointAt(0), 16777619);
    b = Math.imul(b, 33) ^ c.codePointAt(0);
  }
  return [a, b].map(n => (n >>> 0).toString(16).padStart(8, '0')).join('');
}
export const threadTag = (agent, thread) => !thread ? '' : logTag(agent && agent !== 'codex' ? agent + ':' + thread : thread);
const tag = s => typeof s === 'string' && /^[a-f0-9]{16}$/.test(s) ? s : '';
export function cleanEvent(row) {
  if (!eventTypes.has(row?.code) || !Number.isSafeInteger(row.at) || row.at <= 0 || row.at > 8640000000000000) return;
  const item = { at: row.at, code: row.code, host: tag(row.host), thread: tag(row.thread), ref: tag(row.ref) };
  if (Number.isFinite(row.ms) && row.ms >= 0) item.ms = Math.min(86400000, Math.round(row.ms));
  if (Number.isInteger(row.status) && row.status >= 100 && row.status <= 599) item.status = row.status;
  if (typeof row.action === 'string' && Object.hasOwn(actionNames, row.action)) item.action = row.action;
  return item;
}
export function problemCode(error) {
  if (error?.code === 'WINDOW_BINDING_CHANGED' || error?.repairWindow || error?.retryWindow) {
    const message = String(error.message || error.error || error.reason || '');
    if (/草稿/.test(message)) return 'desktopDraft';
    if (/其他|另一|占用|忙碌/.test(message)) return 'busy';
    if (/关闭|找不到/.test(message)) return 'closed';
    if (/弹窗/.test(message)) return 'modal';
    return 'conflict';
  }
  if (error?.code === 'DESKTOP_DRAFT') return 'desktopDraft';
  if (error?.code === 'SEND_WAIT') return 'wait';
  if ([401, 403].includes(error?.status)) return 'denied';
  if (error?.status === 429) return 'limited';
  if (error?.status >= 500) return 'serverError';
  if (error?.name === 'TimeoutError') return 'timeout';
  return error?.status ? 'rejected' : 'network';
}

export function exportEvents(events) {
  // Remap even the opaque labels on export so separate exports cannot be linked.
  const labels = new Map();
  const alias = (type, key) => {
    if (!key) return '';
    if (!labels.has(type + key)) labels.set(type + key, type + (labels.size + 1));
    return labels.get(type + key);
  };
  const lines = ['时间\t来源\t电脑\t会话\t关联\t类别\t操作\t事件\t状态\t耗时(ms)'];
  for (const entry of events) {
    const row = cleanEvent(entry);
    if (!row) continue;
    const meta = eventTypes.get(row.code);
    lines.push([new Date(row.at).toISOString(), entry.server ? '电脑' : '本机', alias('M', row.host),
      alias('T', row.thread), alias('R', row.ref), categories[meta.kind], actionNames[row.action] || '', meta.label,
      row.status || '', row.ms ?? ''].join('\t'));
  }
  return lines.join('\n');
}
