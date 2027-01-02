export const agentIdPattern = /^[a-z][a-z0-9_-]{1,31}$/;

export function normalizeAgentId(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().toLowerCase();
  return agentIdPattern.test(trimmed) ? trimmed : '';
}

export function defaultCapabilities(overrides = {}) {
  return {
    cdp: false,
    remoteControl: false,
    quota: false,
    goal: false,
    followUps: false,
    slashCommands: false,
    references: false,
    createWorkspace: false,
    createThread: false,
    ...overrides
  };
}

export function publicAgentSummary(provider) {
  return {
    id: provider.id,
    client: provider.client || provider.id,
    label: provider.label,
    accountLabel: provider.accountLabel || '默认',
    isDefaultAccount: provider.isDefaultAccount !== false,
    workspaceMode: provider.workspaceMode || 'isolated',
    mode: typeof provider.modeLabel === 'function' ? provider.modeLabel() : (provider.mode || ''),
    capabilities: defaultCapabilities(typeof provider.getCapabilities === 'function' ? provider.getCapabilities() : provider.capabilities)
  };
}
