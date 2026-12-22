const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const packVoice = require('./pack-voice.cjs').default;

exports.default = async function packDesktop(context) {
  await packVoice(context);
  if (context.electronPlatformName !== 'win32') return;
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const output = join(context.appOutDir, 'resources', 'MORAI-Update.exe');
  execFileSync(compiler, ['/nologo', '/target:winexe', '/optimize+', '/out:' + output,
    join(__dirname, 'DesktopUpdate.cs')], { windowsHide: true });
};
