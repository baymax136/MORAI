// Private, same-certificate Android release. Only a local developer can run
// the build. The mobile endpoint never executes scripts in a chosen checkout.
import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { configure, checkApk, json, run, sha } from './local.mjs';
import { gradle } from './version.mjs';
import { apkName, androidInfo } from '../../desktop/update-android.mjs';
import { atomicWrite, writeRecord } from '../../desktop/update-storage.mjs';

configure(['android']);
const build = readFileSync(gradle, 'utf8');
const version = build.match(/versionName "([^"]+)"/)?.[1];
const code = Number(build.match(/versionCode (\d+)/)?.[1]);
if (version !== json('mobile/package.json').version || version !== json('mobile/package-lock.json').version) {
  throw Error('请先统一 Android 版本。');
}
const out = resolve('release/android-update');
for (const folder of [resolve('release'), out]) {
  mkdirSync(folder, { recursive: true });
  if (!lstatSync(folder).isDirectory()) throw Error('输出目录不能使用链接。');
}
run('cmd.exe', ['/d', '/c', 'npm.cmd', '--prefix', 'mobile', 'run', 'sync'], { stdio: 'inherit' });
run('cmd.exe', ['/d', '/c', 'gradlew.bat', 'testDebugUnitTest', 'assembleDebug'], {
  cwd: resolve('mobile/android'), stdio: 'inherit'
});
const src = 'mobile/android/app/build/outputs/apk/debug/app-debug.apk';
checkApk(src, version);
const name = apkName(version);
const bytes = readFileSync(src);
const item = androidInfo({ version, code, id: sha(src), size: bytes.length });
if (!item) throw Error('安装包信息无效。');
const target = join(out, name);
atomicWrite(target, bytes);
checkApk(target, version);
if (sha(target) !== item.id) throw Error('安装包内容已改变。');
atomicWrite(join(out, 'SHA256SUMS.txt'), item.id + '  ' + name + '\n');
writeRecord(join(out, 'current.json'), item);
console.log('已备好 Android ' + version + '，下一次源码更新会带上 ' + target);
