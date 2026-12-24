import { validate, files } from './version.mjs';
import { newer } from '../../desktop/updates.mjs';

export const platforms = ['web','windows','macos','android'];
export const labels = { web:'网页', windows:'Windows', macos:'macOS', android:'Android' };
export const versionFile = 'tools/release/versions.json';
export const versionOf = id => validate(id.split('-')[0]);
export function validateId(id) {
  if (!/^\d+\.\d+\.\d+-\d{8}$/.test(id)) throw Error('版本目录错误 '+id);
  versionOf(id);
  return id;
}
function increment(v) {
  let [a,b,c] = validate(v).split('.').map(Number);
  if (++c > 65535) { c=0; if (++b > 65535) { b=0; a++; } }
  return validate([a,b,c].join('.'));
}
function platform(name) {
  if (!platforms.includes(name)) throw Error('未知发布端 '+name+'，可选 '+platforms.join(','));
  return name;
}
export function parseOptions(args) {
  const opts = { versions:{} };
  for (const arg of args) {
    if (arg==='--plan') opts.plan=true;
    else if (arg==='--check') opts.check=true;
    else if (arg==='--sync-desktop') opts.syncDesktop=true;
    else if (arg==='--all' || arg.startsWith('--targets=')) {
      if (opts.targets) throw Error('只能指定一次发布范围');
      opts.targets = arg==='--all' ? platforms : arg.slice(10).split(',').map(platform);
    } else if (arg.startsWith('--set=')) {
      for (const item of arg.slice(6).split(',')) {
        const [name,v,...rest] = item.split(':');
        if (rest.length || opts.versions[platform(name)]) throw Error('请按 --set=android:0.2.0 指定版本');
        opts.versions[name]=validate(v);
      }
    } else throw Error('不支持的发布选项 '+arg);
  }
  if (opts.syncDesktop && (opts.targets || Object.keys(opts.versions).length)) {
    throw Error('同步桌面版自动对齐 Windows 和 macOS 版本，不能同时指定范围或版本。');
  }
  return opts;
}

function testOnly(path) {
  return /^(test\/|mobile\/android\/app\/src\/test\/|tools\/speech\/voice3\/qa\/)/.test(path);
}

export function affected(path) {
  if (testOnly(path) || /^(docs\/|tools\/release\/|\.gitignore|.*\.md$|.*\.cmd$|.*\.command$|LICENSE$)/.test(path)) return [];
  if (path.startsWith('tools/speech/voice3/')) return ['windows'];
  if (path === 'public/speech-strategy.js') return platforms;
  if (path.startsWith('mobile/')) return ['android'];
  if (/^public\/(community|download|guide|landing)(\.|-)|^public\/(morai-wechat-|sw\.js$)/.test(path)) return ['web'];
  if (/^(public\/|relay-server\/build-static\.mjs$|assets\/酱酱\.mp3$)/.test(path)) return ['web','android'];
  if (path==='scripts/windows-capture-target.ps1' || path.endsWith('.nsh') || path.endsWith('.ico')) return ['windows'];
  if (path==='.github/workflows/desktop-mac.yml') return ['macos'];
  if (/^(package(-lock)?\.json|lib\/(tunnel-crypto|tunnel-mux|relay-origins|relay-client|chatgpt-page|highlight-assets|preview-assets|pet-store)\.mjs)$/.test(path)) return platforms;
  if (/^(desktop\/|lib\/|scripts\/|build\/|server\.mjs$|electron-builder\.yml$)/.test(path)) return ['windows','macos'];
  return [];
}

export function makePlan(previous, paths, date, opts={}) {
  const detected = new Set((previous.pending || []).map(platform));
  const unknown = [];
  for (const path of paths) {
    const hits = affected(path);
    hits.forEach(p=>detected.add(p));
    if (!hits.length && !testOnly(path) && !/^(docs\/|tools\/release\/|\.gitignore|.*\.md$|LICENSE$|一键发布 MORAI.cmd$)/.test(path)) unknown.push(path);
  }
  const selected = opts.syncDesktop ? new Set(['windows','macos']) :
    new Set(opts.targets || [...detected,...Object.keys(opts.versions || {})]);
  if (opts.syncDesktop && detected.has('web')) selected.add('web');
  const desktop = opts.syncDesktop && increment([previous.windows,previous.macos].map(versionOf)
    .reduce((a,b)=>newer(a,b) ? a : b));
  for (const p of selected) platform(p);
  const targets = platforms.filter(p=>selected.has(p));
  for (const key of Object.keys(opts.versions || {})) {
    if (!selected.has(key)) throw Error('指定版本的端未选中 '+key);
  }
  const version = increment(versionOf(validateId(previous.batch)));
  const batch = validateId(version+'-'+date.replaceAll('-',''));
  const next = { batch };
  for (const p of platforms) {
    const published = versionOf(validateId(previous[p]));
    if (!selected.has(p)) { next[p] = previous[p]; continue; }
    // A same-signature APK distributed to the update group may be ahead of the website.
    const old = p === 'android' && opts.localAndroid && newer(validate(opts.localAndroid),published)
      ? opts.localAndroid : published;
    const v = desktop && ['windows','macos'].includes(p) ? desktop : validate(opts.versions?.[p] || increment(old));
    if (!newer(v,old)) throw Error(labels[p]+' 版本必须高于 '+old);
    next[p]=v+'-'+batch.split('-')[1];
  }
  next.pending = platforms.filter(p=>detected.has(p) && !selected.has(p));
  return { version, date, previous, next, targets, unknown };
}

export function stagingBranch(plan) {
  return (plan.targets.includes('macos') ? 'codex/github-' : 'codex/release-') + plan.version;
}

export function packageGroups(plan) {
  const groups = files(versionOf(plan.next.android));
  return Object.fromEntries(Object.entries(groups).filter(([key])=>plan.targets.includes(key)));
}
export function archiveName(plan) {
  return 'MORAI-' + (plan.targets.includes('web') ? 'Relay-Static-' : 'Download-') + plan.version + '.zip';
}
export function summary(plan) {
  return plan.targets.map(p=>labels[p]+' '+versionOf(plan.next[p])).join('、');
}
