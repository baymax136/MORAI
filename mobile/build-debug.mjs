import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const windows = process.platform === 'win32';
const result = spawnSync(windows ? 'gradlew.bat assembleDebug' : './gradlew', windows ? [] : ['assembleDebug'], {
  cwd: fileURLToPath(new URL('android/', import.meta.url)),
  shell: windows,
  stdio: 'inherit'
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
