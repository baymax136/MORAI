import { readFileSync, writeFileSync } from 'node:fs';
import { newer, ossBase } from '../../desktop/updates.mjs';

export const cert = '50dfe6ad98b437fbcb67ebb3f28c5aec2923bedd1473d488911dc793d5f411ca';
export const hosts = ['morai.huivos.com', 'morai2.huivos.com'];
export const gradle = 'mobile/android/app/build.gradle';
export function validate(version) {
  if (!/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(version) ||
      version.split('.').some(n => +n > 65535)) throw Error('版本号必须是三段整数，例如 0.1.15');
  return version;
}
export function files(version) {
  return {
    windows: ['MORAI-Windows-x64-Setup.exe', 'MORAI-Windows-x64-Portable.exe'],
    macos: ['arm64','x64'].flatMap(a => ['dmg','zip'].map(e => 'MORAI-Mac-' + a + '.' + e)),
    android: ['MORAI-Android-' + validate(version) + '-Debug.apk']
  };
}
export function androidVersion(text, version) {
  const old = text.match(/versionName "([^"]+)"/)?.[1];
  const code = Number(text.match(/versionCode (\d+)/)?.[1]);
  if (!code || code >= 2100000000 || newer(validate(old), validate(version))) throw Error('安卓版本异常或回退');
  return text.replace('versionName "' + old + '"', 'versionName "' + version + '"')
    .replace('versionCode ' + code, 'versionCode ' + (code + Number(old !== version)));
}
function full(version,date) {
  const id=validate(version)+'-'+date.replaceAll('-','');
  return { targets:['windows','macos','android','web'], next:{batch:id,windows:id,macos:id,android:id,web:id} };
}

export function downloadPage(html, version, date, plan=full(version,date)) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('发布日期格式错误');
  const {next} = plan;
  const links = [];
  let result = html.replace(/  <template id="legacy-updates">[\s\S]*?<\/template>\r?\n/, '')
    .replace(/  <meta name="morai-(?:batch|web)" [^>]+>\r?\n/g,'')
    .replace(/<head>\r?\n/, '<head>\n  <meta name="morai-batch" content="'+next.batch+'">\n  <meta name="morai-web" content="'+next.web+'">\n')
    .replace(/<p>桌面版 [^<]+<\/p>/, '<p>各平台独立更新。旧版请先下载安装，支持在线更新的客户端可直接检查更新。</p>');
  for (const [platform,names] of Object.entries(files(next.android.split('-')[0]))) {
    const dir = next[platform];
    const [v,day] = dir.split('-');
    const y=day.slice(0,4),m=day.slice(4,6),d=day.slice(6);
    const section=new RegExp('<section aria-labelledby="download-'+platform+'">[\\s\\S]*?</section>');
    if (!section.test(result)) throw Error('下载页缺少平台 '+platform);
    result=result.replace(section, block=>block
      .replace(/ · v\d+\.\d+\.\d+/,' · v'+v)
      .replace(/<time datetime="[^"]+">[^<]+<\/time>/,'<time datetime="'+[y,m,d].join('-')+'">'+y+' 年 '+ +m+' 月 '+ +d+' 日</time>')
      .replace(/href="(?:https:\/\/oss\.xwksj\.com\/morai)?(\/downloads\/(?:windows|android|macos)\/)\d+\.\d+\.\d+-\d{8}\//g,
        (_, prefix) => 'href="' + ossBase + prefix + dir + '/')
      .replace(/MORAI-Android-\d+\.\d+\.\d+-Debug.apk/g,names[0]));
    for (const name of [...names, 'SHA256SUMS.txt']) {
      const path = '/downloads/' + platform + '/' + dir + '/' + name;
      if (!result.includes('href="' + ossBase + path + '"')) throw Error('下载页缺少 ' + name);
      links.push('    <a href="'+path+'"></a>');
    }
  }
  return result.replace('</body>', '  <template id="legacy-updates">\n'+links.join('\n')+'\n  </template>\n</body>');
}
export function synchronize(version, date, preview, plan=full(version,date)) {
  const changes = new Map();
  const {targets,next} = plan;
  const read = path=>readFileSync(path,'utf8');
  function packages(prefix,platform) {
    if (!targets.includes(platform)) return;
    for (const file of ['package.json','package-lock.json']) {
      const path=prefix+file;
      const value=JSON.parse(read(path));
      value.version=next[platform].split('-')[0];
      if (value.packages) value.packages[''].version=value.version;
      changes.set(path,JSON.stringify(value,null,2)+'\n');
    }
  }
  packages('','windows');
  packages('mobile/','android');
  if (targets.includes('android')) changes.set(gradle,androidVersion(read(gradle),next.android.split('-')[0]));
  changes.set('public/download.html',downloadPage(read('public/download.html'),version,date,plan));
  if (targets.includes('web')) {
    const community = read('public/community.html');
    const poster = community.match(/src="\/(morai-wechat-community-\d{8}\.png)"/)?.[1];
    if (poster) changes.set('public/community.html',community.replace(/href="[^"]*" download=/,
      'href="'+ossBase+'/downloads/community/'+next.web+'/'+poster+'" download='));
    changes.set('public/sw.js',read('public/sw.js').replace(/'morai-shell-v[\d.]+'/, "'morai-shell-v"+next.web.split('-')[0]+"'"));
  }
  if (plan.previous) changes.set('tools/release/versions.json',JSON.stringify(next,null,2)+'\n');
  if (!preview) for (const [path, text] of changes) writeFileSync(path, text);
  return changes;
}
