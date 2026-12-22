import { mergeThreadIndex, pathKey } from './thread-index.mjs';

// The portable history belongs to the selected MORAI account. A legacy inbox
// remains an alternate view of the same records, never a second import.
export function accountImports(provider, store) {
  if (!store || !provider || provider === store || provider.client !== store.client) return null;
  const { id } = provider;
  function find(key) {
    const row = store.findThread(key);
    return row?.accountId === id ? row : undefined;
  }
  function merge(index) {
    const imported = store.listThreads();
    const nativeIds = new Map();
    const groups = new Map();
    const byPath = new Map();
    for (const workspace of index.workspaces) {
      for (const path of [workspace.path, ...(workspace.paths || [])]) {
        if (path) byPath.set(pathKey(path), workspace);
      }
    }
    const threads = [];
    for (const item of imported.threads) {
      const row = find(item.id);
      if (!row) continue;
      if (row.nativeId) nativeIds.set(row.nativeId, row.id);
      const group = byPath.get(pathKey(row.cwd)) ||
        { id: row.workspaceId, name: row.workspace, path: row.cwd };
      groups.set(group.id, group);
      threads.push({ ...item, workspace: group.name, workspaceId: group.id, imported: true });
    }
    if (!threads.length) return index;
    // Once the user continues a conversation, hide the raw continuation
    // session in this view. It is already part of the portable thread.
    const merged = mergeThreadIndex({
      ...index, threads: index.threads.filter(r => !nativeIds.has(r.id))
    }, { threads, workspaces: [...groups.values()] });
    return { ...index, ...merged, ...(nativeIds.has(index.desktopThreadId) ?
      { desktopThreadId: nativeIds.get(index.desktopThreadId) } : {}) };
  }
  function source() {
    const view = {
      ...provider,
      listThreads: async options => merge(await provider.listThreads(options)),
      isImported: key => !!find(key),
      findThread: key => find(key) || provider.findThread(key)
    };
    for (const action of ['readHistoryPage', 'readItemPage', 'readCommandDetail', 'readFullHistory']) {
      if (!provider[action]) continue;
      view[action] = (key, ...args) => {
        if (!find(key)) return provider[action](key, ...args);
        if (action === 'readFullHistory' || action === 'readHistoryPage') return store.readFullHistory(key);
        return store[action](key, ...args);
      };
    }
    return view;
  }
  function route(key) {
    if (!find(key)) return null;
    // The caller has already authenticated and resolved the account. Only
    // this account's imported ID can reach these thread-specific methods.
    return {
      ...store, id, label: provider.label,
      stream: (key, response) => store.stream(key, response, id),
      async setPin(key, value) {
        await store.setPin(key, value);
        return provider.listThreads();
      },
      async deleteThread(key) {
        await store.deleteThread(key);
        return provider.listThreads();
      }
    };
  }
  return { merge, source, route, find };
}
