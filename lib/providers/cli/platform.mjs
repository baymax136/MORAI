import { accessSync, constants, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { cliEngines } from '../../engine-selection.mjs';

const overrides = {
  'codex-cli': 'MORAI_CODEX_CLI', 'antigravity-cli': 'MORAI_ANTIGRAVITY_CLI',
  'claude-code': 'MORAI_CLAUDE_CLI', 'deepseek-harness': 'MORAI_DEEPSEEK_CLI', opencode: 'MORAI_OPENCODE_CLI'
};
const packages = {
  codex: ['@openai/codex'], claude: ['@anthropic-ai/claude-code'],
  dsh: ['@deepseek-ai/dsh'], opencode: ['@opencode/cli', 'opencode-ai']
};

export function commandDirs(env = process.env, home = homedir()) {
  const dirs = (env.PATH || '').split(delimiter).map(dir => dir.replace(/^"|"$/g, ''));
  dirs.push(join(home, '.local', 'bin'), join(home, '.opencode', 'bin'), join(home, '.bun', 'bin'));
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    dirs.push(join(local, 'agy', 'bin'), join(local, 'Microsoft', 'WinGet', 'Links'),
      join(local, 'Microsoft', 'WindowsApps'), join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'npm'));
  } else dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  return [...new Set(dirs.filter(dir => isAbsolute(dir)))];
}

function file(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch { return false; }
}

function spec(path, version, npm) {
  if (!file(path)) return;
  // Do not pass a command line or a prompt through a Windows shell.
  if (/\.(cmd|bat|ps1)$/i.test(path)) return;
  const script = /\.[cm]?js$/i.test(path);
  const node = script && process.versions.electron && commandDirs().map(dir =>
    join(dir, process.platform === 'win32' ? 'node.exe' : 'node')).find(file);
  return { command: script ? node || process.execPath : path, argsPrefix: script ? [path] : [],
    envExtra: script && !node ? { ELECTRON_RUN_AS_NODE: '1' } : {}, version, npm };
}

function npmSpec(dir, bin) {
  for (const name of packages[bin] || []) {
    const root = join(dir, 'node_modules', name);
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
      const target = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[bin];
      if (pkg.name !== name || !target || target.includes('..') || isAbsolute(target)) continue;
      const result = spec(join(root, target), pkg.version, name);
      if (result) return result;
    } catch { /* Not installed in this npm prefix. */ }
  }
}

// Discovery is file-only. In particular, never invoke a CLI in a project directory to identify it.
export function detectCli(id, { env = process.env, home = homedir(), dirs = commandDirs(env, home) } = {}) {
  const bin = cliEngines.find(item => item.id === id)?.cli;
  if (!bin) return;
  const explicit = env[overrides[id]] || (id === 'codex-cli' && env.MORAI_CODEX_BIN);
  if (explicit) {
    const path = resolve(explicit);
    return /\.cmd$/i.test(path) ? npmSpec(dirname(path), bin) : spec(path);
  }
  const windows = process.platform === 'win32';
  if (windows && env.LOCALAPPDATA && bin === 'codex') {
    // A WinGet CLI may coexist with a desktop-bundled shim earlier on PATH.
    const linked = spec(join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'codex.exe'));
    if (linked) return linked;
  }
  for (const dir of dirs) {
    const path = join(dir, bin + (windows ? '.exe' : ''));
    if (file(path)) {
      let target;
      try { target = realpathSync.native(path); } catch { continue; }
      // "dsh" is also the unrelated distributed shell on Unix.
      if (bin === 'dsh' && !windows && !/[\\/]@deepseek-ai[\\/]dsh[\\/]/.test(target)) continue;
      if (!windows && target.includes('/node_modules/')) {
        const npm = npmSpec(target.slice(0, target.lastIndexOf('/node_modules/')), bin);
        if (npm) return npm;
      }
      return spec(/\.[cm]?js$/i.test(target) ? target : path);
    }
    if (windows && file(join(dir, bin + '.cmd'))) {
      const found = npmSpec(dir, bin);
      if (found) return found;
    }
  }
  if (windows && bin === 'codex') {
    const root = join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'OpenAI', 'Codex', 'bin');
    try {
      const paths = readdirSync(root).map(dir => join(root, dir, 'codex.exe')).filter(file);
      return spec(paths.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]);
    } catch { /* No desktop-bundled command. */ }
  }
}

export function cliEnvironment(spec, env = process.env) {
  const next = { ...env, ...spec.envExtra, NO_COLOR: '1' };
  // Do not hand a CLI the host's private IPC endpoints or management credentials.
  for (const name of Object.keys(next)) if (/^MORAI_/i.test(name)) delete next[name];
  if (!spec.envExtra?.ELECTRON_RUN_AS_NODE) delete next.ELECTRON_RUN_AS_NODE;
  return next;
}
