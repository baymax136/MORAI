import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { codexInstall, dataDirectory } from '../lib/platform.mjs';
import { usingCodexServer } from '../lib/create-native.mjs';

const home = process.env.CODEX_HOME || join(homedir(), '.codex');
console.log(`Node ${process.version} · ${process.platform} · ${process.arch}`);
console.log(`Codex 数据目录 ${home}`);
console.log(`MORAI 数据目录 ${dataDirectory()}`);
try {
  let install;
  try { install = codexInstall(process.env.MORAI_CODEX_ARCHIVE); }
  catch (error) { if (!process.env.MORAI_CODEX_BIN) throw error; }
  const binary = process.env.MORAI_CODEX_BIN || install.binary;
  if (install) console.log(`Codex app.asar ${install.archive}`);
  console.log(`Codex App Server 程序 ${binary}`);
  if (install && process.platform === 'darwin') {
    const plist = join(dirname(install.archive), '..', 'Info.plist');
    if (existsSync(plist)) {
      const bundleValue = key => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist], { encoding: 'utf8' }).trim();
      console.log(`桌面版本 ${bundleValue('CFBundleShortVersionString')}（构建 ${bundleValue('CFBundleVersion')}）`);
    }
  }
  await usingCodexServer(binary, home, request => request('thread/list', { limit: 1 }));
  console.log('Codex App Server 已通过连接和会话列表检查。');
  console.log('请使用 CDP 守护模式或共享模式启动 MORAI，打开管理链接后在手机扫描二维码。');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
