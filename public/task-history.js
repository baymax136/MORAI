import { element } from './message.js';
import { icon } from './icons.js';

// Keep the original storage keys and row references. Background callbacks
// must still write to the same array after the visible machine changes.
export function taskHistory(prefix, load) {
  const cache = new Map();
  let scanned = false;
  function get(id) {
    const key = prefix + id;
    if (!cache.has(key)) cache.set(key, { key, id, rows: load(key) });
    return cache.get(key);
  }
  function all() {
    if (!scanned) {
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key?.startsWith(prefix)) get(key.slice(prefix.length));
        }
        scanned = true;
      } catch { /* Storage can be unavailable in private browsing. */ }
    }
    return [...cache.values()].filter(group => group.rows.length);
  }
  globalThis.addEventListener?.('storage', ({ key }) => {
    if (key && !key.startsWith(prefix)) return;
    for (const [k, group] of cache) {
      if ((!key || k === key) && !group.rows.some(r => r.status === 'running' || r.status === '下载中')) cache.delete(k);
    }
    scanned = false;
  });
  const collapsed = new Set();
  function groups(active, machineName) {
    const groups = all().map(group => {
      const { id, rows } = group;
      const source = rows.find(row => row.sourceHostId || row.retrySpec?.sourceHostId);
      const name = machineName?.(id, source?.sourceHostId || source?.retrySpec?.sourceHostId) ||
        rows.find(row => row.source)?.source || (id ? '电脑 · ' + id.slice(-8) : '未标记电脑');
      const time = rows.reduce((last, row) => Math.max(last, Number(row.updatedAt || row.time) || 0), 0);
      return { ...group, current: !!id && id === active, name, time };
    });
    const names = new Set(), duplicates = new Set();
    for (const { name } of groups) {
      if (names.has(name)) duplicates.add(name);
      names.add(name);
    }
    for (const group of groups) if (duplicates.has(group.name)) group.name += ' · ' + group.id.slice(-8);
    return groups.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id));
  }
  function section({ id, name, current, rows }) {
    const group = element('details', '', 'activity-host task-history-group');
    group.dataset.machine = id;
    group.open = !collapsed.has(id);
    group.ontoggle = () => {
      if (!group.isConnected) return;
      if (group.open) collapsed.delete(id);
      else collapsed.add(id);
    };
    const head = element('summary', '', 'activity-head');
    const label = element('strong', name);
    label.dataset.noUiI18n = '';
    head.append(icon('computer'), label);
    if (current) head.append(element('small', '当前电脑'));
    head.append(element('small', rows.length + ' 条', 'task-history-count'), icon('chevron-right'));
    group.append(head);
    return group;
  }
  return { all, get, groups, section };
}
