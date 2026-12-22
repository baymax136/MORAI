import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { makeBundle, readBundle } from './update-bundle.mjs';
import { loadPublisher } from './update-publisher.mjs';

export function checkSource(dir) {
  const root = realpathSync(dir);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (pkg.name !== 'morai-desktop-probe' || pkg.main !== 'desktop/bootstrap.mjs' || !pkg.desktopRuntime) {
    throw Error('请选择包含多电脑更新功能的 MORAI 源码根目录。');
  }
  for (const folder of ['desktop', 'lib', 'scripts', 'public', 'build', 'assets']) {
    if (!lstatSync(join(root, folder)).isDirectory()) throw Error('源码目录缺失或包含文件夹链接。');
  }
  return { root, pkg };
}

// Read the index and working tree only. Never execute the chosen checkout's
// package scripts or hooks. A new file must be tracked or already be part of
// the installed application, so a stray credential cannot enter the package.
export function packSource(dir, { title, build = Date.now(), dataDir, installed } = {}) {
  const { root, pkg } = checkSource(dir);
  const list = (...args) => {
    try {
      return execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=', '-C', root,
        'ls-files', '-z', ...args, '--', 'desktop', 'lib', 'public', 'scripts'], {
        windowsHide: true, encoding: 'utf8', timeout: 12000, stdio: ['ignore', 'pipe', 'ignore']
      }).split('\0').filter(Boolean);
    } catch { throw Error('无法读取 Git 文件清单，请确认本机已安装 Git 且所选目录是 MORAI 仓库。'); }
  };
  const extra = list('--others', '--exclude-standard');
  const unexpected = extra.filter(path => !installed || !lstatSync(join(installed, path), { throwIfNoEntry: false })?.isFile());
  if (unexpected.length) throw Error('请先用 git add 纳入新文件，或移走无关文件。\n' + unexpected.slice(0, 6).join('\n'));
  const paths = [...list(), ...extra];
  const { privateKey, trusted } = loadPublisher(dataDir);
  const bytes = makeBundle(root, paths, privateKey, {
    title: title || '本地修复 ' + new Date(build).toLocaleString('zh-CN', { hour12: false }), build
  });
  readBundle(bytes, { pkg, trusted, unpack: true });
  return { bytes, trusted, build };
}

export function packInBackground(source, options) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { source, options }, execArgv: []
    });
    worker.once('message', data => data.error ? reject(Error(data.error)) : resolve(Buffer.from(data.bytes)));
    worker.once('error', reject);
    worker.once('exit', code => { if (code) reject(Error('打包进程意外退出。')); });
  });
}

if (!isMainThread && workerData?.source) {
  try { parentPort.postMessage({ bytes: packSource(workerData.source, workerData.options).bytes }); }
  catch (error) { parentPort.postMessage({ error: error.message }); }
}
