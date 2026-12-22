import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, copyFileSync, mkdirSync, writeFileSync, statSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { archiveName, packageGroups, versionOf } from './plan.mjs';
import { zipSync } from 'fflate';
import { cert, gradle } from './version.mjs';

export const env = process.env;
const tools = env.MORAI_ANDROID_TOOLS || 'D:/Temp/morai-android-toolchain';
export function configure(targets=['windows','android']) {
  if (process.platform !== 'win32') throw Error('请在 Windows 发布机运行');
  delete env.ELECTRON_RUN_AS_NODE;
  env.TEMP = env.TMP = 'D:\\Temp';
  env.GIT_TERMINAL_PROMPT = '0';
  env.ELECTRON_BUILDER_CACHE ||= 'D:\\Temp\\morai-electron-builder-cache';
  if (targets.includes('windows') && !existsSync('node_modules/electron/dist/electron.exe')) throw Error('缺少 Windows Electron');
  if (!targets.includes('android')) return;
  env.JAVA_HOME = join(tools, 'jdk21');
  env.ANDROID_HOME = join(tools, 'sdk');
  env.ANDROID_USER_HOME = join(tools, 'android-user');
  env.GRADLE_USER_HOME = join(tools, 'gradle');
  for (const path of [join(env.JAVA_HOME, 'bin/java.exe'),join(env.ANDROID_HOME,'platforms/android-36/android.jar'),
    join(env.ANDROID_USER_HOME,'debug.keystore'),'mobile/node_modules/@capacitor/cli']) {
    if (!existsSync(path)) throw Error('缺少构建依赖 ' + path);
  }
  const fingerprint = run(join(env.JAVA_HOME,'bin/keytool.exe'),['-exportcert','-keystore',join(env.ANDROID_USER_HOME,'debug.keystore'),'-alias','androiddebugkey','-storepass','android'],{encoding:null});
  if (createHash('sha256').update(fingerprint).digest('hex') !== cert) throw Error('安卓公测签名不匹配');
}
export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding:'utf8', windowsHide:true, maxBuffer:32*1024*1024, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(command + ' 执行失败 ' + (result.stderr || result.signal || result.status));
  return options.encoding === null ? result.stdout : result.stdout?.trim();
}
export const git = (...args) => run('git',args);
export const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
export const json = path => JSON.parse(readFileSync(path,'utf8'));
export function save(path,value) {
  writeFileSync(path + '.tmp', JSON.stringify(value,null,2) + '\n');
  renameSync(path + '.tmp',path);
}
export function gitIdentity() {
  for (const key of ['AUTHOR','COMMITTER']) {
    env['GIT_' + key + '_NAME'] ||= git('log','-1','--format=%an');
    env['GIT_' + key + '_EMAIL'] ||= git('log','-1','--format=%ae');
  }
}
export function githubCommit(parent, source, index, message) {
  const runGit = (...args) => run('git', args, {env:{...env,GIT_INDEX_FILE:index}});
  runGit('read-tree',source);
  runGit('restore','--source='+parent,'--staged','--','LICENSE');
  const tree = runGit('write-tree');
  const commit = runGit('commit-tree',tree,'-p',parent,'-m',message);
  if (!/^[a-f0-9]{40}$/.test(commit) || git('show','-s','--format=%P',commit) !== parent ||
      git('diff','--name-only',source,commit,'--','.',':(exclude)LICENSE')) throw Error('GitHub 独立历史校验失败');
  return commit;
}
export function checkApk(path,version) {
  const bin = join(env.ANDROID_HOME,'build-tools/36.0.0');
  const info = run(join(bin,'aapt.exe'),['dump','badging',path]).split('\n')[0];
  const code = readFileSync(gradle,'utf8').match(/versionCode (\d+)/)[1];
  if (!info.includes("name='com.huivos.morai'") || !info.includes("versionName='"+version+"'") ||
      !info.includes("versionCode='"+code+"'")) throw Error('APK 包名或版本错误');
  const result = run(join(env.JAVA_HOME,'bin/java.exe'),['-jar',join(bin,'lib/apksigner.jar'),'verify','--print-certs',path]);
  if (!result.includes('certificate SHA-256 digest: '+cert)) throw Error('APK 签名错误');
}
export function build(plan,out,temp,startMac) {
  const live = {stdio:'inherit'};
  const targets = packageGroups(plan);
  mkdirSync(out,{recursive:true});
  for (const dir of Object.keys(targets)) mkdirSync(join(out,dir),{recursive:true});
  const npm = (...args) => run('cmd.exe',['/d','/c','npm.cmd',...args],live);
  run(process.execPath,['--test','--test-concurrency=3'],live);
  if (targets.android) {
    npm('--prefix','mobile','run','sync');
    run('cmd.exe',['/d','/c','gradlew.bat','testDebugUnitTest','assembleDebug'],{...live,cwd:resolve('mobile/android')});
    const apk = 'mobile/android/app/build/outputs/apk/debug/app-debug.apk';
    checkApk(apk,versionOf(plan.next.android));
    copyFileSync(apk,join(out,'android',targets.android[0]));
  }
  if (targets.macos) startMac();
  const archive = join(out,archiveName(plan));
  if (plan.targets.includes('web')) {
    npm('run','build:relay');
    run('tar.exe',['-a','-cf',archive,'-C','relay-server','static']);
  } else {
    writeFileSync(archive,zipSync({'static/download.html':readFileSync('public/download.html')}));
  }
  if (!targets.windows) return;
  npm('run','dist:win','--','--publish','never','--config.directories.output='+temp,'--config.electronDist=node_modules/electron/dist');
  const app = join(temp,'win-unpacked/resources/app');
  if (json(join(app,'package.json')).version!==versionOf(plan.next.windows) || sha(join(app,'public/download.html'))!==sha('public/download.html')) throw Error('Windows 安装包版本或下载页不同步');
  run(join(temp, 'win-unpacked/MORAI.exe'), ['tools/release/check-speech.cjs', app, 'x64'],
    { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30000 });
  const voice = join(app, '..', 'voice3');
  if (!existsSync(join(voice,'MORAI-Input.exe'))) throw Error('未打包 Windows 语音进程');
  for (const name of ['voice.py','dictation.py','editor.py','speech.py','evidence.py','notation.py','chipnames.py','modelcodes.py','codeaudio.py','spelling.py','termsearch.py']) {
    if (sha(join(voice,name)) !== sha(join('tools/speech/voice3',name))) throw Error('语音组件版本不一致 ' + name);
  }
  for (const name of targets.windows) copyFileSync(join(temp,name),join(out,'windows',name));
}
export function manifest(plan,out) {
  const entries=[];
  const add = (folder,name) => {
    const path=join(out,folder,name);
    const bytes=statSync(path).size;
    if (!bytes) throw Error('空文件 '+name);
    entries.push({folder,name,path,bytes,hash:sha(path),dir:plan.next[folder||'batch']});
  };
  for (const [platform,names] of Object.entries(packageGroups(plan))) for(const name of names) add(platform,name);
  add('',archiveName(plan));
  writeFileSync(join(out,'SHA256SUMS.txt'),entries.map(e=>e.hash+'  '+e.name+'\n').join(''));
  add('','SHA256SUMS.txt');
  return entries;
}
