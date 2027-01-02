import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export function defaultKimiHome() {
  return process.env.KIMI_CODE_HOME || join(homedir(), '.kimi-code');
}

export function kimiDataExists(home = defaultKimiHome()) {
  if (!home) return false;
  return existsSync(join(home, 'session_index.jsonl')) ||
    existsSync(join(home, 'sessions')) ||
    existsSync(join(home, 'projects.json')) ||
    existsSync(join(home, 'config.toml'));
}

export function detectKimiDesktopInstall() {
  const candidates = [];
  if (process.env.MORAI_KIMI_BIN) {
    candidates.push(resolve(process.env.MORAI_KIMI_BIN));
  }
  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    candidates.push(
      join(programFiles, 'Kimi Code', 'Kimi Code.exe'),
      join(localAppData, 'Programs', 'Kimi Code', 'Kimi Code.exe'),
      join(localAppData, 'kimi-code', 'Kimi Code.exe')
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Kimi Code.app/Contents/MacOS/Kimi Code',
      join(homedir(), 'Applications', 'Kimi Code.app', 'Contents', 'MacOS', 'Kimi Code')
    );
  }
  for (const desktopPath of candidates) {
    if (desktopPath && existsSync(desktopPath)) {
      return { desktopPath, desktopDir: dirname(desktopPath) };
    }
  }
  return null;
}

function resolveWindowsNpmShim(cmdPath) {
  const dir = dirname(cmdPath);
  const mjs = join(dir, 'node_modules', '@moonshot-ai', 'kimi-code', 'dist', 'main.mjs');
  if (!existsSync(mjs)) return null;
  const siblingNode = join(dir, 'node.exe');
  if (existsSync(siblingNode)) {
    return {
      command: siblingNode,
      argsPrefix: [mjs],
      displayPath: cmdPath,
      source: 'path-npm-node'
    };
  }
  return {
    command: process.execPath,
    argsPrefix: [mjs],
    displayPath: cmdPath,
    source: 'path-npm-electron-node',
    envExtra: { ELECTRON_RUN_AS_NODE: '1' }
  };
}

function makeCliSpec(filePath, source) {
  if (!filePath || !existsSync(filePath)) return null;
  if (/\.(mjs|cjs|js)$/i.test(filePath)) {
    return {
      command: process.execPath,
      argsPrefix: [filePath],
      displayPath: filePath,
      source,
      envExtra: { ELECTRON_RUN_AS_NODE: '1' }
    };
  }
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(filePath)) {
    const shim = resolveWindowsNpmShim(filePath);
    if (shim) return shim;
    return {
      command: process.env.ComSpec || 'cmd.exe',
      argsPrefix: ['/d', '/s', '/c', filePath],
      displayPath: filePath,
      source
    };
  }
  return {
    command: filePath,
    argsPrefix: [],
    displayPath: filePath,
    source
  };
}

function findOnPath() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('where.exe', ['kimi'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore']
      });
      const lines = out.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const preferred = lines.find(line => /\.(cmd|exe|bat)$/i.test(line)) || lines[0];
      return preferred || '';
    }
    const out = execFileSync('which', ['kimi'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return out.split(/\r?\n/).map(line => line.trim()).find(Boolean) || '';
  } catch {
    return '';
  }
}

export function detectKimiCli({ cliPath, home = defaultKimiHome() } = {}) {
  const override = cliPath || process.env.MORAI_KIMI_CLI;
  if (override) {
    const spec = makeCliSpec(resolve(override), 'override');
    if (spec) return spec;
  }
  const onPath = findOnPath();
  if (onPath) {
    const spec = makeCliSpec(onPath, 'path');
    if (spec) return spec;
  }
  // A newly installed CLI may not be on the running desktop process's PATH yet.
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    const linked = makeCliSpec(join(local, 'Microsoft', 'WinGet', 'Links', 'kimi.exe'), 'winget');
    if (linked) return linked;
  } else if (process.platform === 'darwin') {
    for (const prefix of ['/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local', 'bin')]) {
      const linked = makeCliSpec(join(prefix, 'kimi'), 'path');
      if (linked) return linked;
    }
  }
  const bundled = join(home, 'bin', process.platform === 'win32' ? 'kimi.exe' : 'kimi');
  return makeCliSpec(bundled, 'kimi-home');
}

function unquoteTomlString(raw) {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).replace(/\\(["\\ntr])/g, (_, ch) => ({
      '"': '"', '\\': '\\', n: '\n', t: '\t', r: '\r'
    }[ch] ?? ch));
  }
  return trimmed;
}

function parseTomlStringArray(raw) {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return [];
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  const pattern = /"((?:\\.|[^"\\])*)"|'([^']*)'/g;
  let match;
  while ((match = pattern.exec(inner))) {
    items.push(match[1] !== undefined ? unquoteTomlString(`"${match[1]}"`) : match[2]);
  }
  return items;
}

export function parseKimiConfigToml(content) {
  const result = {
    defaultModel: '',
    defaultPermissionMode: 'default',
    defaultEffort: '',
    models: {}
  };
  if (typeof content !== 'string' || !content) return result;
  let section = '';
  let modelAlias = '';
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const sectionMatch = /^\[(.+)\]$/.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1].trim();
      const modelMatch = /^models\.(?:"([^"]+)"|'([^']+)'|([^\s.\]]+))$/.exec(section);
      modelAlias = modelMatch ? (modelMatch[1] || modelMatch[2] || modelMatch[3] || '') : '';
      if (modelAlias && !result.models[modelAlias]) {
        result.models[modelAlias] = {
          id: modelAlias,
          name: modelAlias,
          maxContextSize: 262_144,
          efforts: [],
          defaultEffort: ''
        };
      }
      continue;
    }
    const kv = /^([a-zA-Z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    // Never read credential or secret fields from config.toml.
    if (/key|token|secret|password|auth/i.test(key)) continue;
    const val = kv[2].replace(/\s+#.*$/, '').trim();
    if (!section) {
      if (key === 'default_model') result.defaultModel = unquoteTomlString(val);
      else if (key === 'default_permission_mode') result.defaultPermissionMode = unquoteTomlString(val);
    } else if (section === 'thinking') {
      if (key === 'effort') result.defaultEffort = unquoteTomlString(val);
    } else if (modelAlias && result.models[modelAlias]) {
      const target = result.models[modelAlias];
      if (key === 'display_name') target.name = unquoteTomlString(val) || target.name;
      else if (key === 'model' && target.name === target.id) target.name = unquoteTomlString(val) || target.name;
      else if (key === 'max_context_size') {
        const parsed = Number(val);
        if (Number.isFinite(parsed) && parsed > 0) target.maxContextSize = parsed;
      } else if (key === 'support_efforts') {
        target.efforts = parseTomlStringArray(val);
      } else if (key === 'default_effort') {
        target.defaultEffort = unquoteTomlString(val);
      }
    }
  }
  return result;
}

export function readKimiConfig(home = defaultKimiHome()) {
  const configPath = join(home, 'config.toml');
  if (!existsSync(configPath)) return parseKimiConfigToml('');
  try {
    return parseKimiConfigToml(readFileSync(configPath, 'utf8'));
  } catch {
    return parseKimiConfigToml('');
  }
}
