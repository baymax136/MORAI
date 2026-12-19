// Engine ids are a host allow-list. An installed binary alone never grants access.
export const engineCatalog = [
  { id: 'codex', label: 'Codex', detail: '桌面会话、审批、模型和远程画面' },
  { id: 'antigravity', label: 'Antigravity', detail: '桌面会话、本地历史和远程画面' },
  { id: 'kimi', label: 'Kimi Code', detail: '桌面历史和 CLI 对话' },
  { id: 'doubao', label: '豆包', detail: '已加载的会话、文字消息和远程画面', preview: true },
  { id: 'workbuddy', label: 'WorkBuddy', detail: '已加载的任务、文字消息和远程画面', preview: true }
];

const supported = new Set(engineCatalog.map(item => item.id));

export function validateEngines(ids) {
  if (!Array.isArray(ids) || ids.some(id => !supported.has(id)) || new Set(ids).size !== ids.length) {
    throw new Error('引擎选择无效，请重新选择。');
  }
  return [...ids];
}

export function enabledEngines(env = process.env) {
  const configured = env.MORAI_ENABLED_ENGINES;
  if (!configured) return [];
  return validateEngines(configured.split(',').map(id => id.trim()));
}

export function providersForEngines(engines, providers) {
  return engines.flatMap(client => providers.filter(provider => provider && (provider.client || provider.id) === client));
}

export function launcherModeFor(engines, mode) {
  return mode === 'shared' && !engines.includes('codex') ? 'cdp-guard' : mode;
}
