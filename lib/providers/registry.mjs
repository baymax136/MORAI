import { normalizeAgentId, publicAgentSummary } from './base.mjs';

export function createProviderRegistry(initialProviders = [], preferredDefault) {
  const providers = new Map();
  for (const provider of initialProviders) {
    if (!provider) continue;
    const id = normalizeAgentId(provider.id);
    if (!id) throw new Error(`无效的 Agent Provider ID: ${provider.id}`);
    providers.set(id, provider);
  }

  function list() {
    return [...providers.values()];
  }

  function defaultId() {
    const preferred = normalizeAgentId(preferredDefault);
    if (preferred && providers.has(preferred)) return preferred;
    return providers.keys().next().value || '';
  }

  function get(id) {
    const key = normalizeAgentId(id);
    return key ? providers.get(key) : undefined;
  }

  function resolve(id) {
    if (!id) return providers.get(defaultId());
    return get(id);
  }

  const visibleList = () => list().filter(provider => provider.visibleInPicker?.(get) !== false);
  const summaries = () => visibleList().map(publicAgentSummary);

  async function closeAll() {
    await Promise.allSettled(list().map(provider => provider.close?.()));
  }

  function register(provider) {
    if (!provider) throw new Error('无效的 Agent Provider。');
    const id = normalizeAgentId(provider.id);
    if (!id) throw new Error(`无效的 Agent Provider ID: ${provider.id}`);
    providers.set(id, provider);
    return provider;
  }

  function unregister(id) {
    const key = normalizeAgentId(id);
    if (!key) return undefined;
    const existing = providers.get(key);
    providers.delete(key);
    return existing;
  }

  return {
    list,
    visibleList,
    defaultId,
    get,
    resolve,
    has: id => Boolean(get(id)),
    register,
    unregister,
    summaries,
    closeAll
  };
}
