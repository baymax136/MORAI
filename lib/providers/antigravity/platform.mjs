import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export function defaultAntigravityHome(env = process.env, home = homedir()) {
  const explicit = env.MORAI_ANTIGRAVITY_HOME || env.ANTIGRAVITY_HOME;
  return explicit ? resolve(explicit) : join(home, '.gemini', 'antigravity');
}

export function antigravityExecutableCandidates(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    return [
      join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'),
      join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'),
      join(programFiles, 'Antigravity', 'Antigravity.exe')
    ];
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Antigravity.app/Contents/MacOS/Antigravity',
      join(home, 'Applications', 'Antigravity.app', 'Contents', 'MacOS', 'Antigravity')
    ];
  }
  return [];
}

export function detectAntigravityInstall(explicitBin = process.env.MORAI_ANTIGRAVITY_BIN, platform = process.platform, env = process.env, home = homedir()) {
  const candidates = explicitBin
    ? [resolve(explicitBin)]
    : antigravityExecutableCandidates(platform, env, home);
  const desktopPath = candidates.find(candidate => existsSync(candidate));
  if (!desktopPath) return null;
  const desktopDir = dirname(desktopPath);
  const desktopName = desktopPath.split(/[\\/]/).at(-1);
  return { desktopDir, desktopName, desktopPath };
}

export function antigravityDataExists(home = defaultAntigravityHome()) {
  return existsSync(join(home, 'conversation_summaries.db')) || existsSync(join(home, 'brain'));
}

export function antigravityTranscriptPaths(home, conversationId) {
  const logsDir = join(home, 'brain', conversationId, '.system_generated', 'logs');
  return {
    compact: join(logsDir, 'transcript.jsonl'),
    full: join(logsDir, 'transcript_full.jsonl')
  };
}

export async function wakeAntigravityWindow({
  desktopPath,
  desktopDir,
  userDataDir,
  home,
  spawnProcess = spawn,
  platform = process.platform,
  env = process.env
} = {}) {
  let executable = desktopPath;
  let cwd = desktopDir;
  if (!executable) {
    const install = detectAntigravityInstall(undefined, platform, env);
    if (!install) return false;
    executable = install.desktopPath;
    cwd = install.desktopDir;
  }
  const childEnv = {
    ...env,
    ...(home ? { ANTIGRAVITY_HOME: home, MORAI_ANTIGRAVITY_HOME: home } : {})
  };
  let command = executable;
  let args = userDataDir ? [`--user-data-dir=${userDataDir}`] : [];
  if (platform === 'darwin' && !userDataDir) {
    const appIdx = executable.indexOf('.app/Contents/MacOS/');
    if (appIdx > 0) {
      command = 'open';
      args = ['-a', executable.slice(0, appIdx + 4)];
    }
  }
  const child = spawnProcess(command, args, {
    cwd: command === executable ? cwd : undefined,
    env: childEnv,
    detached: true,
    windowsHide: platform === 'win32',
    stdio: 'ignore'
  });
  try {
    await new Promise((resolveSpawn, rejectSpawn) => {
      child.once('spawn', resolveSpawn);
      child.once('error', rejectSpawn);
    });
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}
