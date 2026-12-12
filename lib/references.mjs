import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { usingCodexServer } from './create-native.mjs';
import { iconFiles, pluginIconFiles } from './reference-icons.mjs';

const scopeNames = { repo: '当前工作区', user: '个人技能', system: '内置技能', admin: '管理员技能' };
export const referenceId = /^[a-f\d]{64}$/;
const collator = new Intl.Collator('zh-CN', { numeric: true });

function idForReference(kind, path) {
  return createHash('sha256').update(kind + '\0' + path).digest('hex');
}

export function referenceEntries(installed, availableSkills, home) {
  const entries = new Map();
  const plugins = new Map();
  function add(kind, name, path, label, description, source, pluginId, ...icons) {
    const id = idForReference(kind, path);
    entries.set(id, { id, kind, name, path, label, description: description?.slice(0, 300) ?? '', source, pluginId, icons: icons.filter(Boolean) });
  }
  for (const marketplace of installed.marketplaces ?? []) {
    for (const plugin of marketplace.plugins ?? []) {
      if (!plugin.installed || !plugin.enabled || plugin.availability === 'DISABLED_BY_ADMIN' || !plugin.id || !plugin.name) continue;
      const label = plugin.interface?.displayName || plugin.name;
      const source = marketplace.interface?.displayName || marketplace.name;
      const image = pluginIconFiles(plugin, marketplace.name, home);
      plugins.set(plugin.id, { label, image });
      add('plugin', plugin.name, 'plugin://' + plugin.id, label, plugin.interface?.shortDescription, source, plugin.id, image);
    }
  }
  for (const group of availableSkills.data ?? []) {
    for (const skill of group.skills ?? []) {
      if (!skill.enabled || !skill.name || !skill.path) continue;
      const plugin = plugins.get(skill.pluginId);
      const image = iconFiles(dirname(skill.path), skill.interface?.iconSmall, skill.interface?.iconLarge);
      add('skill', skill.name, skill.path, skill.interface?.displayName || skill.name,
        skill.interface?.shortDescription || skill.shortDescription || skill.description,
        plugin?.label ?? scopeNames[skill.scope], skill.pluginId, image, plugin?.image);
    }
  }
  return [...entries.values()].sort((a, b) => collator.compare(a.label, b.label));
}

export function createReferenceCatalog(binary, home) {
  const cache = new Map();
  return async cwd => {
    const directory = cwd && existsSync(cwd) ? cwd : process.cwd();
    const now = Date.now();
    for (const [key, item] of cache) if (item.until <= now) cache.delete(key);
    if (cache.has(directory)) return cache.get(directory).promise;
    const promise = usingCodexServer(binary, home, async request => {
      const opts = { cwds: [directory] };
      const [installed, skills] = await Promise.all([request('plugin/installed', opts), request('skills/list', opts)]);
      return referenceEntries(installed, skills, home);
    }).catch(error => {
      if (cache.get(directory)?.promise === promise) cache.delete(directory);
      throw error;
    });
    cache.set(directory, { promise, until: now + 15_000 });
    return promise;
  };
}

export function enabledReferences(entries, state) {
  const disabled = new Set(state.pendingDisabledPluginIds ?? state.latestThreadSettings?.disabledPluginIds ?? []);
  return entries.filter(entry => !disabled.has(entry.pluginId));
}

export function publicReference({ id, kind, name, label, description, source, icons }) {
  return { id, kind, name, label, description, source, ...(icons.length ? { iconId: id } : {}) };
}

export function referenceIds(value = []) {
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !referenceId.test(id)) || new Set(value).size !== value.length) {
    throw new Error('插件或技能引用无效。');
  }
  return value;
}

export function selectedReferences(ids, entries) {
  const available = new Map(entries.map(entry => [entry.id, entry]));
  return ids.map(id => {
    const entry = available.get(id);
    if (!entry) throw new Error('有引用已不可用，请移除后重新选择插件或技能。');
    return entry;
  });
}

export function resolveReferences(ids, entries) {
  return selectedReferences(ids, entries).map(entry => {
    if (entry.kind === 'skill') return { type: 'skill', name: entry.name, path: entry.path };
    return { type: 'mention', name: entry.label, path: entry.path };
  });
}

export function messageReferences(content) {
  return content.flatMap(item => {
    if (typeof item?.name !== 'string' || !item.name) return [];
    const path = typeof item.path === 'string' ? item.path : '';
    const kind = item.type === 'skill' ? 'skill' : item.type === 'mention' && path.startsWith('plugin://') ? 'plugin' : null;
    if (!kind) return [];
    return [{ kind, label: item.name, ...(path ? { iconId: idForReference(kind, kind === 'plugin' ? path.split('?', 1)[0] : path) } : {}) }];
  });
}
