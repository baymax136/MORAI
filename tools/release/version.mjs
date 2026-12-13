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
export function downloadPage(html, version, date) {
  const dir = validate(version) + '-' + date.replaceAll('-', '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('发布日期格式错误');
  const [y,m,d] = date.split('-');
  // 旧客户端直接扫描原始 HTML，且只接受官网路径。保留不参与渲染的兼容链接。
  const links = [];
  const result = html.replace(/  <template id="legacy-updates">[\s\S]*?<\/template>\r?\n/, '')
    .replace(/<p>桌面版 [^<]+<\/p>/, '<p>桌面版 ' + version + ' 与安卓客户端已发布。旧版请先下载安装，支持在线更新的客户端可直接检查更新。</p>')
    .replace(/ · v\d+\.\d+\.\d+/g, ' · v' + version)
    .replace(/<time datetime="[^"]+">[^<]+<\/time>/g, '<time datetime="' + date + '">' + y + ' 年 ' + +m + ' 月 ' + +d + ' 日</time>')
    .replace(/href="(?:https:\/\/oss\.xwksj\.com\/morai)?(\/downloads\/(?:windows|android|macos)\/)\d+\.\d+\.\d+-\d{8}\//g,
      (_, prefix) => 'href="' + ossBase + prefix + dir + '/')
    .replace(/MORAI-Android-\d+\.\d+\.\d+-Debug.apk/g, files(version).android[0]);
  for (const [platform, names] of Object.entries(files(version))) {
    for (const name of [...names, 'SHA256SUMS.txt']) {
      const path = '/downloads/' + platform + '/' + dir + '/' + name;
      if (!result.includes('href="' + ossBase + path + '"')) throw Error('下载页缺少 ' + name);
      links.push('    <a href="'+path+'"></a>');
    }
  }
  return result.replace('</body>', '  <template id="legacy-updates">\n'+links.join('\n')+'\n  </template>\n</body>');
}
export function synchronize(version, date, preview) {
  const changes = new Map();
  for (const path of ['package-lock.json','mobile/package.json','mobile/package-lock.json']) {
    const text = readFileSync(path, 'utf8');
    const value = JSON.parse(text);
    value.version = version;
    if (value.packages) value.packages[''].version = version;
    changes.set(path, JSON.stringify(value, null, 2) + '\n');
  }
  changes.set(gradle, androidVersion(readFileSync(gradle, 'utf8'), version));
  changes.set('public/download.html', downloadPage(readFileSync('public/download.html', 'utf8'), version, date));
  const community = readFileSync('public/community.html','utf8');
  const poster = community.match(/src="\/(morai-wechat-community-\d{8}\.png)"/)?.[1];
  if (poster) changes.set('public/community.html',community.replace(/href="[^"]*" download=/,
    'href="'+ossBase+'/downloads/community/'+version+'-'+date.replaceAll('-','')+'/'+poster+'" download='));
  changes.set('public/sw.js', readFileSync('public/sw.js', 'utf8').replace(/'morai-shell-v[\d.]+'/, "'morai-shell-v" + version + "'"));
  if (!preview) for (const [path, text] of changes) writeFileSync(path, text);
  return changes;
}
