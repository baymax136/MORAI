import { mkdirSync,existsSync,writeFileSync,unlinkSync,rmSync,mkdtempSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve,join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { newer } from '../../desktop/updates.mjs';
import { validate,synchronize,files } from './version.mjs';
import { configure,git,gitIdentity,githubCommit,json,save,build,manifest } from './local.mjs';
import { github } from './github.mjs';
import { sites,switchSites } from './sites.mjs';
import { credentials,checkOss,publishOss } from './oss.mjs';

process.chdir(fileURLToPath(new URL('../../',import.meta.url)));
const args=process.argv.slice(2);
const check=args.length===1 && args[0]==='--check';
const lock=resolve('release/.publish.lock');

function preflight() {
  configure();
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
  if(extra) throw Error('存在未跟踪文件。请先确认要纳入的文件并 git add，其他文件移出仓库或忽略。\n'+extra);
  if(git('diff','--name-only','origin/main','--','LICENSE')) throw Error('两个仓库许可证不同，请单独处理许可证变更');
}

function push(remote,sha,branch) {
  if(!/^[a-f0-9]{40}$/.test(sha)) throw Error('缺少有效提交，取消推送');
  const ref='refs/heads/'+branch;
  git('push',remote,sha+':'+ref);
  if(git('ls-remote',remote,ref).split(/\s/)[0]!==sha) throw Error('远端提交校验失败 '+remote);
}

async function publish(temp) {
  preflight();
  const version=validate(json('package.json').version);
  const gh=github();
  if(!(await gh.call('')).permissions?.push || (await gh.call('/actions/workflows/desktop-mac.yml')).state!=='active') throw Error('需要 GitHub 发布权限和 Mac 工作流');
  const nodes=sites();
  const live=nodes.map(node=>node.current());
  const parent=git('rev-parse','github/main');
  const previous=JSON.parse(git('show',parent+':package.json')).version;
  const stateFile=resolve('release','publish-'+version+'.json');
  const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const state=existsSync(stateFile)?json(stateFile):{version,date:today,branch:'codex/github-'+version,parent};
  if(state.version!==version || state.branch!=='codex/github-'+version || !/^\d{4}-\d{2}-\d{2}$/.test(state.date)) throw Error('发布记录异常');
  const id=version+'-'+state.date.replaceAll('-','');
  const oss=credentials();
  await checkOss(oss,id);
  console.log('OSS 鉴权通过，下载目录 https://oss.xwksj.com/morai/downloads/');
  const out=resolve('release',id);
  const persist=()=>save(stateFile,state);
  console.log('目标版本',version,'GitHub',previous,'主站、副站',...live);
  const preview=synchronize(version,state.date,true);
  console.log('同步文件', [...preview.keys()].join('、'));
  console.log('客户端产物',Object.values(files(version)).flat().join('、'));
  const allowed=([previous,...live.map(v=>v.split('-')[0])]).every(v=>newer(version,v));
  if(check) {
    console.log('环境及签名检查通过。预演不会提交、推送或切换网站。');
    if(!allowed) console.log('正式发布前请将 package.json 的 version 改为更高版本。');
    return;
  }
  if(state.complete) throw Error('该版本已发布，请提高版本号');
  if(!state.source && !allowed) throw Error('版本必须高于 GitHub 和两站的现有版本');
  if(![state.parent,state.github].includes(parent)) throw Error('GitHub main 已发生改变，停止发布');
  if(live.some(v=>v!==id&&!newer(version,v.split('-')[0]))) throw Error('线上已有相同或更高版本');
  gitIdentity();
  if(!state.source) {
    if(git('ls-remote','github','refs/tags/v'+version,'refs/heads/'+state.branch)) throw Error('该标签或构建分支已存在');
    if(git('diff','--name-only','origin/main',parent,'--','.',':(exclude)LICENSE')) throw Error('双仓库基线不一致，停止覆盖');
    synchronize(version,state.date,false);
    git('add','-u','--','.');
    git('diff','--cached','--check');
    const message='发布 MORAI '+version+'，'+(process.env.MORAI_RELEASE_TITLE || '同步 Windows、macOS、Android 和双站资源');
    if(git('diff','--cached','--name-only')) git('commit','-m',message);
    state.source=git('rev-parse','HEAD');
    state.github=githubCommit(parent,state.source,join(temp,'index'),message);
    git('branch',state.branch,state.github);
    persist();
  }
  function clean() {
    if(git('rev-parse','HEAD')!==state.source || git('status','--porcelain') ||
        git('show','-s','--format=%P',state.github)!==state.parent ||
        git('diff','--name-only',state.source,state.github,'--','.',':(exclude)LICENSE')) throw Error('源码发生变化，停止发布。请恢复发布提交后重试。');
  }
  clean();
  if(!state.built) {
    build(version,out,join(temp,'windows'),()=>{ clean(); push('github',state.github,state.branch); });
    clean();
    state.built=true;
    persist();
  }
  push('github',state.github,state.branch);
  if(!state.mac) {
    await gh.mac(state,out,temp);
    state.mac=true;
    persist();
  }
  const entries=manifest(version,out);
  const hashes=entries.map(e=>e.hash).join(' ');
  if(state.hashes && state.hashes!==hashes) throw Error('重试时检测到产物已改变');
  state.hashes=hashes;
  persist();
  clean();
  const jobs = nodes.map((_, index) => new Promise((ok,fail) => {
    const worker = new Worker(new URL('./stage-site.mjs',import.meta.url),{workerData:{index,id,entries}});
    worker.once('error',fail);
    worker.once('exit',code=>code ? fail(Error('站点暂存失败 '+index)) : ok());
  }));
  const results = await Promise.allSettled([gh.draft(state,entries,persist),publishOss(oss,id,entries),...jobs]);
  for(const result of results) if(result.status==='rejected') throw result.reason;
  const publishDraft=results[0].value;
  clean();
  push('origin',state.source,'main');
  push('github',state.github,'main');
  await publishDraft();
  await switchSites(nodes,id,entries);
  state.complete=true;
  persist();
  console.log('发布完成',id,out);
}

let held=false;
let temp;
try {
  if(args.length && !check) throw Error('仅支持 --check 预演或无参数正式发布');
  mkdirSync('release',{recursive:true});
  writeFileSync(lock,String(process.pid),{flag:'wx'});
  held=true;
  temp=mkdtempSync('D:/Temp/morai-publish-');
  await publish(temp);
} catch(error) {
  console.error('发布停止',error.message);
  process.exitCode=1;
} finally {
  if(held) unlinkSync(lock);
  if(temp) rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
