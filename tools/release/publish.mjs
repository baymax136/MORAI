import { mkdirSync,existsSync,writeFileSync,unlinkSync,rmSync,mkdtempSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve,join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { parseOptions, makePlan, stagingBranch, platforms, labels, versionFile, versionOf, summary, archiveName, packageGroups } from './plan.mjs';
import { validate,synchronize } from './version.mjs';
import { configure,git,gitIdentity,githubCommit,json,save,build,manifest } from './local.mjs';
import { github } from './github.mjs';
import { sites,switchSites } from './sites.mjs';
import { credentials,checkOss,publishOss } from './oss.mjs';

process.chdir(fileURLToPath(new URL('../../',import.meta.url)));
const args=process.argv.slice(2);
const lock=resolve('release/.publish.lock');

function preflight(check) {
  if(git('branch','--show-current')!=='main') throw Error('请在 main 分支执行');
  const urls={origin:json(join(homedir(),'.ssh','morai-release','hosts.json')).origin,
    github:'https://github.com/baymax136/MORAI.git'};
  for(const [remote,url] of Object.entries(urls)) {
    if(git('remote','get-url','--push','--all',remote)!==url || git('remote','get-url',remote)!==url) throw Error('远端地址不匹配 '+remote);
    git('fetch','--no-tags',remote,'main');
    if(git('rev-parse','FETCH_HEAD')!==git('rev-parse',remote+'/main')) throw Error('未同步远端引用');
  }
  git('merge-base','--is-ancestor','origin/main','HEAD');
  const paths=git('-c','core.quotepath=false','diff','--name-only','origin/main','--').split('\n');
  for(const path of paths) if(/(^|\/)(\.env($|\.(?!example))|\.ssh\/|id_rsa|SERVER_A_DEPLOYMENT\.md)|\.(pem|pfx|key|keystore|jks|db|sqlite|apk|exe|dmg|zip)$/i.test(path))
    throw Error('请先移除敏感文件或构建产物 '+path);
  const extra=git('-c','core.quotepath=false','ls-files','--others','--exclude-standard');
  if (extra && check) console.warn('正式发布前请先 git add 新文件',extra);
  if(extra && !check) throw Error('存在未跟踪文件。请先确认要纳入的文件并 git add，其他文件移出仓库或忽略。\n'+extra);
  if(git('diff','--name-only','origin/main','--','LICENSE')) throw Error('两个仓库许可证不同，请单独处理许可证变更');
}

function push(remote,sha,branch) {
  if(!/^[a-f0-9]{40}$/.test(sha)) throw Error('缺少有效提交，取消推送');
  const ref='refs/heads/'+branch;
  git('push',remote,sha+':'+ref);
  if(git('ls-remote',remote,ref).split(/\s/)[0]!==sha) throw Error('远端提交校验失败 '+remote);
}


function changedPaths(previous) {
  const message='发布 MORAI '+versionOf(previous.batch)+'，';
  const base=git('log','-1','--format=%H','--fixed-strings','--grep='+message,'HEAD');
  if (!base) throw Error('找不到上次发布提交，请拉取完整历史 '+message);
  const paths=new Set([...git('-c','core.quotepath=false','diff','--no-renames','--name-only',base,'--').split('\n'),
    ...git('-c','core.quotepath=false','ls-files','--others','--exclude-standard').split('\n')].filter(Boolean));
  if (paths.has('package.json')) {
    const relevant = pkg => {
      for (const key of Object.keys(pkg.scripts || {})) if (key.startsWith('release')) delete pkg.scripts[key];
      return JSON.stringify(pkg);
    };
    if (relevant(json('package.json'))===relevant(JSON.parse(git('show',base+':package.json')))) paths.delete('package.json');
  }
  return [...paths];
}

function loadState(options) {
  const previous=json(versionFile);
  const active=resolve('release','pending-release.json');
  if (existsSync(active)) {
    const version=validate(json(active).version);
    const state=json(resolve('release','publish-'+version+'.json'));
    if (!state.complete) {
      if (options.targets || Object.keys(options.versions).length) throw Error('已有未完成的批次 '+version+'，请不带发布范围和版本参数续跑');
      if (state.version!==version || state.branch!==stagingBranch(state.plan) ||
          JSON.stringify(previous)!==JSON.stringify(state.plan.next) ||
          state.plan.next.batch!==version+'-'+state.date.replaceAll('-','')) throw Error('续跑记录和仓库版本不一致');
      console.log('继续未完成的发布批次',version);
      return state;
    }
  }
  const date=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const plan=makePlan(previous,changedPaths(previous),date,{...options,localAndroid:json('mobile/package.json').version});
  return {version:plan.version,date,plan,branch:stagingBranch(plan),notes:process.env.MORAI_RELEASE_NOTES?.trim() || ''};
}

async function publish(temp,options) {
  const state=loadState(options);
  const {version,plan}=state;
  const id=plan.next.batch;
  for (const p of platforms) console.log(labels[p],plan.targets.includes(p) ? plan.previous[p]+' → '+plan.next[p] : '保留 '+plan.previous[p]);
  if (plan.unknown.length) console.warn('需单独审核，未自动部署的路径',plan.unknown.join('、'));
  if (plan.next.pending.length) console.warn('保留到下次发布',plan.next.pending.map(p=>labels[p]).join('、'));
  if (!plan.targets.length) { console.log('没有待发布的客户端或网页变更。'); return; }
  console.log('批次',id,'本次更新',summary(plan));
  const preview=synchronize(version,state.date,true,plan);
  console.log('同步文件', [...preview.keys()].join('、'));
  console.log('构建产物',[...Object.values(packageGroups(plan)).flat(),archiveName(plan)].join('、'));
  if (options.plan) return;
  configure(plan.targets);
  preflight(options.check);
  const mac=plan.targets.includes('macos');
  const gh=github();
  if (!(await gh.call('')).permissions?.push) throw Error('需要 GitHub 发布权限');
  if (mac && (await gh.call('/actions/workflows/desktop-mac.yml')).state!=='active') throw Error('Mac 工作流未启用');
  const nodes=sites(plan);
  const live=nodes.map(node=>node.current());
  const parent=git('rev-parse','github/main');
  const stateFile=resolve('release','publish-'+version+'.json');
  const active=resolve('release','pending-release.json');
  if (!state.source) {
    state.parent=parent;
    if (git('branch','--list',state.branch)) throw Error('本地已有同名暂存分支，请检查续跑记录');
    if (existsSync(stateFile)) throw Error('该批次记录已存在，请检查续跑记录');
    if (git('diff','--name-only','origin/main',parent,'--','.',':(exclude)LICENSE')) throw Error('双仓库基线不一致，停止覆盖');
    if (git('ls-remote','github','refs/tags/v'+version,'refs/heads/'+state.branch)) throw Error('该标签或构建分支已存在');
  }
  if (![state.parent,state.github].includes(parent)) throw Error('GitHub main 已发生改变，停止发布');
  if (live.some(v=>v!==plan.previous.batch && !(state.source && v===id))) throw Error('主备站批次与基线不一致 '+live.join('、'));
  const oss=credentials();
  await checkOss(oss,id);
  console.log('GitHub、OSS 和主备站预检通过',...live);
  if (options.check) return;
  gitIdentity();
  const out=resolve('release',id);
  const persist=()=>save(stateFile,state);
  if (!state.source) {
    synchronize(version,state.date,false,plan);
    git('add','-u','--','.');
    git('diff','--cached','--check');
    const message='发布 MORAI '+version+'，'+(process.env.MORAI_RELEASE_TITLE || '更新 '+summary(plan));
    git('commit','-m',message);
    state.source=git('rev-parse','HEAD');
    state.github=githubCommit(parent,state.source,join(temp,'index'),message);
    persist();
    save(active,{version});
    git('branch',state.branch,state.github);
  }
  function clean() {
    if(git('rev-parse','HEAD')!==state.source || git('status','--porcelain') ||
        git('show','-s','--format=%P',state.github)!==state.parent ||
        git('diff','--name-only',state.source,state.github,'--','.',':(exclude)LICENSE')) throw Error('源码发生变化，停止发布。请恢复发布提交后重试。');
  }
  clean();
  if (!state.built) {
    build(plan,out,join(temp,'windows'),()=>{ clean(); push('github',state.github,state.branch); });
    clean();
    state.built=true;
    persist();
  }
  // GitHub must know the commit before a draft targets it. Only the Mac branch starts Actions.
  if (!mac) push('github',state.github,state.branch);
  if (mac && !state.mac) {
    await gh.mac(state,out,temp);
    state.mac=true;
    persist();
  }
  const entries=manifest(plan,out);
  const hashes=entries.map(e=>e.hash).join(' ');
  if(state.hashes && state.hashes!==hashes) throw Error('重试时检测到产物已改变');
  state.hashes=hashes;
  persist();
  clean();
  const jobs = nodes.map((_, index) => new Promise((ok,fail) => {
    const worker = new Worker(new URL('./stage-site.mjs',import.meta.url),{workerData:{index,id,entries,plan}});
    worker.once('error',fail);
    worker.once('exit',code=>code ? fail(Error('站点暂存失败 '+index)) : ok());
  }));
  const results = await Promise.allSettled([gh.draft(state,entries,persist),publishOss(oss,id,entries,plan),...jobs]);
  for(const result of results) if(result.status==='rejected') throw result.reason;
  const publishDraft=results[0].value;
  clean();
  push('origin',state.source,'main');
  push('github',state.github,'main');
  await publishDraft();
  await switchSites(nodes,id,entries);
  state.complete=true;
  persist();
  unlinkSync(active);
  console.log('发布完成',id,out);
}

let held=false;
let temp;
try {
  const options=parseOptions(args);
  mkdirSync('release',{recursive:true});
  writeFileSync(lock,String(process.pid),{flag:'wx'});
  held=true;
  temp=mkdtempSync('D:/Temp/morai-publish-');
  await publish(temp,options);
} catch(error) {
  console.error('发布停止',error.message);
  process.exitCode=1;
} finally {
  if(held) unlinkSync(lock);
  if(temp) rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
