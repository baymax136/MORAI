const { copyFileSync, mkdirSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');

// Ship the same worker as the standalone build. The user's existing runtime,
// models and licensed ASR components stay outside the installer.
exports.default = async function packVoice({ electronPlatformName, appOutDir }) {
  if (electronPlatformName !== 'win32') return;
  const source = join(__dirname, '..', 'tools', 'speech', 'voice3');
  const output = join(appOutDir, 'resources', 'voice3');
  mkdirSync(output, { recursive: true });
  for (const module of [
    'chipnames', 'clocks', 'codeaudio', 'corrections', 'dictation', 'editor', 'evidence', 'facts', 'model',
    'modelcodes', 'notation', 'review', 'revision', 'speech', 'spelling', 'termsearch', 'voice'
  ]) copyFileSync(join(source, module + '.py'), join(output, module + '.py'));
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const env = { ...process.env };
  // PowerShell 7's module search path can mask the Windows PowerShell utility module.
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  execFileSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', join(source, 'global', 'build.ps1'), '-OutputDirectory', output], { windowsHide: true, env });
};
