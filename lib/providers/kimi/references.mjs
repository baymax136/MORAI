import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const collator = new Intl.Collator('zh-CN', { numeric: true });

function idForReference(kind, path) {
  return createHash('sha256').update(kind + '\0' + path).digest('hex');
}

function parseFrontmatter(content) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match) return {};
  const result = {};
  const lines = match[1].split(/\r?\n/);
  let currentKey = '';
  for (const line of lines) {
    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (kv) {
      currentKey = kv[1];
      const raw = kv[2].trim();
      result[currentKey] = raw === '>-' || raw === '|' ? '' : raw.replace(/^["']|["']$/g, '');
    } else if (currentKey && /^\s+/.test(line)) {
      result[currentKey] = [result[currentKey], line.trim()].filter(Boolean).join(' ');
    }
  }
  return result;
}

function scanSkillsDirectory(dir, source, entries) {
  if (!dir || !existsSync(dir)) return;
  let dirs;
  try { dirs = readdirSync(dir, { withFileTypes: true }); }
  catch { return; }
  for (const entry of dirs) {
    if (!entry.isDirectory()) continue;
    const skillPath = join(dir, entry.name, 'SKILL.md');
    if (!existsSync(skillPath)) continue;
    let meta = {};
    try { meta = parseFrontmatter(readFileSync(skillPath, 'utf8')); }
    catch {}
    const name = (meta.name || entry.name).trim();
    const description = (meta.description || '').trim().slice(0, 300);
    const id = idForReference('skill', skillPath);
    entries.set(id, {
      id,
      kind: 'skill',
      name,
      path: skillPath,
      label: name,
      description,
      source,
      icons: []
    });
  }
}

function scanMcpJson(home, entries) {
  const mcpPath = join(home, 'mcp.json');
  if (!existsSync(mcpPath)) return;
  let doc;
  try { doc = JSON.parse(readFileSync(mcpPath, 'utf8')); }
  catch { return; }
  const servers = doc?.mcpServers && typeof doc.mcpServers === 'object' ? doc.mcpServers : {};
  for (const serverName of Object.keys(servers)) {
    if (!serverName) continue;
    const path = 'mcp://' + serverName;
    const id = idForReference('plugin', path);
    entries.set(id, {
      id,
      kind: 'plugin',
      name: serverName,
      path,
      label: serverName,
      description: 'Kimi Code MCP 服务器',
      source: 'MCP',
      icons: []
    });
  }
}

function scanPluginsDirectory(home, entries) {
  const pluginsDir = join(home, 'plugins');
  if (!existsSync(pluginsDir)) return;
  let dirs;
  try { dirs = readdirSync(pluginsDir, { withFileTypes: true }); }
  catch { return; }
  for (const entry of dirs) {
    if (!entry.isDirectory()) continue;
    scanSkillsDirectory(join(pluginsDir, entry.name, 'skills'), `插件 · ${entry.name}`, entries);
  }
}

export function createKimiReferenceCatalog(home, { sharedHome } = {}) {
  const cache = new Map();
  const homes = [sharedHome, home].filter((dir, idx, arr) => Boolean(dir) && arr.indexOf(dir) === idx);
  return async cwd => {
    const key = cwd || '';
    const cached = cache.get(key);
    if (cached && cached.until > Date.now()) return cached.entries;
    const entries = new Map();
    for (const dir of homes) {
      scanSkillsDirectory(join(dir, 'skills'), '个人技能', entries);
      scanPluginsDirectory(dir, entries);
      scanMcpJson(dir, entries);
    }
    if (cwd) {
      scanSkillsDirectory(join(cwd, '.agents', 'skills'), '当前工作区', entries);
      scanSkillsDirectory(join(cwd, '.kimi', 'skills'), '当前工作区', entries);
      scanSkillsDirectory(join(cwd, 'skills'), '当前工作区', entries);
    }
    const sorted = [...entries.values()].sort((a, b) => collator.compare(a.label, b.label));
    cache.set(key, { entries: sorted, until: Date.now() + 15_000 });
    return sorted;
  };
}
