import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, createWriteStream, lstatSync, realpathSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { engineCatalog } from '../engine-selection.mjs';
import { commandDirs, cliEnvironment, detectCli } from '../providers/cli/platform.mjs';
import { detectKimiCli } from '../providers/kimi/platform.mjs';
import { installedKimiVersion } from '../providers/kimi/compatibility.mjs';

const execute = promisify(execFile);
const sources = {
  codex: ['9PLM9XGG6VKS', 'chatgpt'],
  antigravity: ['Google.Antigravity', 'antigravity'],
  kimi: ['MoonshotAI.KimiCodeDesktop', ''],
  doubao: ['ByteDance.Doubao', 'doubao'],
  workbuddy: ['Tencent.WorkBuddy', 'workbuddy-cn'],
  'codex-cli': ['OpenAI.Codex', 'codex'],
  'antigravity-cli': ['Google.AntigravityCLI', 'antigravity-cli'],
  'claude-code': ['Anthropic.ClaudeCode', 'claude-code'],
  opencode: ['Anomaly.OpenCode', 'opencode'],
  'deepseek-harness': ['@deepseek-ai/dsh', '@deepseek-ai/dsh'],
  'kimi-cli': ['MoonshotAI.KimiCodeCLI', '@moonshot-ai/kimi-code']
};

export const softwareCatalog = [...engineCatalog, { id: 'kimi-cli', label: 'Kimi Code CLI', cli: 'kimi' }];
export const engineOf = id => id === 'kimi-cli' ? 'kimi' : id;
export const cleanVersion = v => typeof v === 'string' && /^v?\d+(\.\d+){1,4}([-+][\w.+-]+)?$/i.test(v) &&
  v.length <= 70 ? v.replace(/^v/i, '') : '';

export function newerVersion(candidate, current) {
  if (!cleanVersion(candidate) || !cleanVersion(current)) return false;
  const split = value => value.split('+')[0].split(/-(.*)/);
  const [a, ap] = split(candidate), [b, bp] = split(current);
  const left = a.split('.'), right = b.split('.');
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const d = Number(left[i] || 0) - Number(right[i] || 0);
    if (d) return d > 0;
  }
  return bp != null && (ap == null || ap.localeCompare(bp, 'en', { numeric: true }) > 0);
}

export function packageSource(id, platform = process.platform) {
  if (!Object.hasOwn(sources, id) || !['win32', 'darwin'].includes(platform)) throw Error('不支持的客户端或平台。');
  const name = sources[id][platform === 'win32' ? 0 : 1];
  if (name.startsWith('@')) return { kind: 'npm', name };
  if (platform === 'win32') return { kind: id === 'codex' ? 'msstore' : 'winget', name };
  if (id === 'kimi') return { kind: 'kimi', name: 'Kimi Code' };
  return { kind: id === 'opencode' ? 'formula' : 'cask', name };
}

const findProgram = (dirs, file) => dirs.map(dir => join(dir, file)).find(path => existsSync(path));
function packageTool(kind) {
  if (kind === 'kimi') return { command: '/usr/bin/ditto' };
  if (kind === 'cask' || kind === 'formula') {
    return { command: findProgram(['/opt/homebrew/bin', '/usr/local/bin'], 'brew') };
  }
  if (kind === 'npm') {
    const windows = process.platform === 'win32';
    const dirs = commandDirs();
    const command = findProgram(dirs, windows ? 'node.exe' : 'node');
    const npm = findProgram(dirs, windows ? 'node_modules/npm/bin/npm-cli.js' : 'npm');
    return { command: command && npm ? command : undefined, prefix: npm ? [realpathSync(npm)] : [] };
  }
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  // App execution aliases are reparse points, not ordinary executable files.
  const alias = join(local, 'Microsoft', 'WindowsApps', 'winget.exe');
  return { command: lstatSync(alias, { throwIfNoEntry: false }) ? alias : findProgram(commandDirs(), 'winget.exe') };
}

function localSource(id) {
  // Match existing npm installs to their original package instead of leaving
  // an older shim on PATH after installing a second copy with WinGet.
  const npm = id === 'kimi-cli' ? installedKimiVersion(detectKimiCli()) && '@moonshot-ai/kimi-code' : detectCli(id)?.npm;
  return npm ? { kind: 'npm', name: npm } : packageSource(id);
}
export function packageInfo(id) {
  const { kind, name } = localSource(id);
  const label = { msstore: 'Microsoft Store', winget: 'WinGet', cask: 'Homebrew', formula: 'Homebrew',
    npm: 'npm', kimi: 'Kimi 官方签名包' }[kind];
  const ready = Boolean(packageTool(kind).command);
  return { source: label, package: name, ready, requirement: ready ? '' :
    '请先安装 ' + (kind === 'npm' ? 'Node.js 和 npm' : ['winget', 'msstore'].includes(kind) ? '应用安装程序 (WinGet)' : 'Homebrew') };
}

function wingetTarget(source) {
  return ['--id', source.name, '--exact', '--source', source.kind, '--disable-interactivity'];
}

// The browser supplies only an enum id and intent. No URL, command, path, package
// name, shell fragment or arbitrary version is ever accepted by an installer.
export function installationArgs(id, installed, platform) {
  const source = platform ? packageSource(id, platform) : localSource(id);
  const { kind, name } = source;
  if (kind === 'npm') return ['install', '--global', '--registry=https://registry.npmjs.org/', '--no-audit',
    '--no-fund', name + '@latest'];
  if (kind === 'cask' || kind === 'formula') return [installed ? 'upgrade' : 'install', '--' + kind,
    ...(installed && kind === 'cask' ? ['--greedy'] : []), name];
  if (kind === 'kimi') return [];
  return [installed ? 'upgrade' : 'install', ...wingetTarget(source), '--accept-source-agreements',
    '--accept-package-agreements', '--silent', ...(installed && kind === 'msstore' ? ['--include-unknown'] : [])];
}

async function invoke(kind, args, timeout = 30000) {
  const { command, prefix = [] } = packageTool(kind);
  if (!command) throw Error('未安装所需的包管理器。');
  const env = cliEnvironment({});
  // npm must not read a project .npmrc. No shell or working project on the search path.
  return execute(command, [...prefix, ...args], { windowsHide: true, cwd: homedir(), env, timeout, maxBuffer: 4 * 1024 * 1024 });
}

const kimiOrigin = 'https://code.kimi.com/kimi-code/desktop/';
export function kimiArchive(yaml, arch = process.arch) {
  const version = cleanVersion(/^version:\s*(\S+)/m.exec(yaml)?.[1]);
  const file = 'binaries/' + version + '/KimiCode-' + version + '-mac-' + arch + '.zip';
  const row = yaml.split(/^\s*-\s*url:\s*/m).find(part => part.trimStart().split(/\s/)[0] === file);
  const hash = /^\s*sha512:\s*([a-zA-Z0-9+/]{86}==)\s*$/m.exec(row || '')?.[1];
  if (!version || !hash || !['arm64', 'x64'].includes(arch)) throw Error('无法确认 Kimi Code 官方安装包。');
  return { version, hash, url: kimiOrigin + file };
}

async function download(url, timeout = 15000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!response.ok || new URL(response.url).protocol !== 'https:') throw Error('更新源不可用。');
  return response;
}

async function macKimiRelease() {
  return kimiArchive(await (await download(kimiOrigin + 'latest-mac.yml')).text());
}

export async function latestPackage(id) {
  const source = localSource(id);
  const { kind, name } = source;
  if (kind === 'msstore') {
    // The Store advertises "Unknown" as its package version. Do not compare that
    // with a Chromium version. WinGet can still report an eligible upgrade.
    const result = await invoke(kind, ['list', '--upgrade-available', ...wingetTarget(source)]).catch(error => {
      if ((error.code >>> 0) === 0x8a150014) return { stdout: '' };
      throw error;
    });
    return { store: true, update: result.stdout.includes(name) };
  }
  let latest;
  if (kind === 'winget') {
    const { stdout } = await invoke(kind, ['show', '--versions', ...wingetTarget(source)]);
    latest = stdout.split(/\r?\n/).map(line => cleanVersion(line.trim())).find(Boolean);
  } else if (kind === 'npm') {
    latest = (await (await download('https://registry.npmjs.org/' + name + '/latest')).json()).version;
  } else if (kind === 'kimi') {
    latest = (await macKimiRelease()).version;
  } else {
    const data = await (await download('https://formulae.brew.sh/api/' + kind + '/' + name + '.json')).json();
    latest = (data.version || data.versions?.stable)?.split(',')[0];
  }
  if (!cleanVersion(latest)) throw Error('更新源未提供版本。');
  return { latest: cleanVersion(latest) };
}

async function installMacKimi() {
  const release = await macKimiRelease();
  const folder = existsSync('/Applications/Kimi Code.app') ? '/Applications' : join(homedir(), 'Applications');
  await mkdir(folder, { recursive: true });
  const target = join(folder, 'Kimi Code.app');
  const dir = await mkdtemp(join(tmpdir(), 'morai-kimi-'));
  const zip = join(dir, 'client.zip');
  const next = join(dir, 'Kimi Code.app');
  const verify = async path => {
    if (!(await lstat(path)).isDirectory()) throw Error('应用目录无效。');
    await execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', path]);
    await execute('/usr/sbin/spctl', ['--assess', '--type', 'execute', path]);
    const { stdout } = await execute('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(path, 'Contents/Info.plist')]);
    return stdout.trim();
  };
  try {
    const response = await download(release.url, 300000);
    const digest = createHash('sha512');
    let bytes = 0;
    await pipeline(response.body, async function* (stream) {
      for await (const chunk of stream) {
        if ((bytes += chunk.length) > 512 * 1024 * 1024) throw Error('安装包超出大小限制。');
        digest.update(chunk);
        yield chunk;
      }
    }, createWriteStream(zip, { flags: 'wx' }));
    if (digest.digest('base64') !== release.hash) throw Error('安装包校验失败。');
    await execute('/usr/bin/ditto', ['-x', '-k', zip, dir], { timeout: 120000 });
    if (await verify(next) !== release.version) throw Error('安装包版本不一致。');
    const previous = join(dir, 'previous.app');
    const replace = existsSync(target);
    if (replace) {
      if (!newerVersion(release.version, await verify(target))) throw Error('当前版本无需升级。');
      await rename(target, previous);
    }
    try { await rename(next, target); }
    catch (error) {
      if (replace) await rename(previous, target);
      throw error;
    }
    if (replace) await rm(previous, { recursive: true });
  } finally {
    // Never discard the previous application if restoring it failed.
    if (!existsSync(join(dir, 'previous.app'))) await rm(dir, { recursive: true, force: true });
  }
}

export async function installPackage(id, installed) {
  const { kind } = localSource(id);
  if (kind === 'kimi') return installMacKimi();
  const externalCodex = id === 'codex-cli' && kind === 'winget' &&
    /[\\/]OpenAI[\\/]Codex[\\/]bin[\\/]/i.test(detectCli(id)?.command);
  try { await invoke(kind, installationArgs(id, installed && !externalCodex), 15 * 60000); }
  catch (error) {
    if (kind === 'npm' && /EBADENGINE/.test(error.stderr)) throw Error('Node.js 或 npm 版本不满足客户端要求，请先升级。');
    if ((error.code >>> 0) === 0x8a15002b) throw Error('安装源未提供适用的更新，请检查当前安装来源。');
    throw Error(error.killed ? '安装超时，请在电脑端核对状态。' :
      '包管理器未完成操作，请检查安装来源、网络和系统授权。' + (Number.isInteger(error.code) ? '（退出码 ' + error.code + '）' : ''));
  }
}
