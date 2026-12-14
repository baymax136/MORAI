import { summary } from './plan.mjs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { run, sha } from './local.mjs';
import { files } from './version.mjs';
import { checksum,ossBase } from '../../desktop/updates.mjs';

const repo='baymax136/MORAI';
const api='https://api.github.com/repos/'+repo;
export function github() {
  const token=process.env.GH_TOKEN || run('git',['credential','fill'],{
    input:'protocol=https\nhost=github.com\npath='+repo+'.git\n\n'
  }).match(/^password=(.+)$/m)?.[1];
  if (!token) throw Error('未找到 GitHub 凭据');
  async function request(path, options={}) {
    const url=path==='' || path.startsWith('/') ? api+path : path;
    if (url!==api && !url.startsWith(api+'/') && !url.startsWith('https://uploads.github.com/repos/'+repo+'/')) throw Error('GitHub 地址不匹配');
    const result=await fetch(url,{...options,signal:AbortSignal.timeout(options.method==='POST'?1200000:900000),
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json',...options.headers}});
    if (!result.ok) throw Error('GitHub '+result.status+' '+path.split('?')[0]+'，请检查网络、工作流或权限');
    return result;
  }
  async function call(path,method='GET',body) {
    const r=await request(path,{method,body:body?JSON.stringify(body):undefined,headers:{'Content-Type':'application/json'}});
    return r.status===204?null:r.json();
  }
  async function mac(state,out,temp) {
    const path='/actions/workflows/desktop-mac.yml/runs?head_sha='+state.github+'&per_page=20';
    for(let i=0;i<130;i++) {
      const {workflow_runs:runs}=await call(path);
      const job=runs.find(r=>r.head_branch===state.branch && r.head_sha===state.github);
      if (job && !i) console.log('Mac 构建',job.html_url);
      if (job?.status==='completed') {
        if (job.conclusion!=='success') throw Error('请在 GitHub 重跑失败任务后再继续 '+job.html_url);
        const {artifacts}=await call('/actions/runs/'+job.id+'/artifacts');
        for(const arch of ['arm64','x64']) {
          const artifact=artifacts.find(a=>a.name==='mac-'+arch && !a.expired);
          if(!artifact) throw Error('缺少 Mac 构建产物，请重新运行工作流');
          const zip=join(temp,arch+'.zip');
          const r=await request('/actions/artifacts/'+artifact.id+'/zip');
          await pipeline(Readable.fromWeb(r.body),createWriteStream(zip));
          if ('sha256:'+sha(zip)!==artifact.digest) throw Error('Mac 归档摘要不匹配');
          const dest=join(out,'macos');
          const names=files(state.version).macos.filter(n=>n.includes('-'+arch+'.'));
          const sums='SHA256SUMS-'+arch+'.txt';
          run('tar.exe',['-xf',zip,'-C',dest,sums,...names]);
          for(const name of names) if(sha(join(dest,name))!==checksum(readFileSync(join(dest,sums),'utf8'),name)) throw Error(name+' 校验失败');
        }
        return;
      }
      await sleep(15000);
    }
    throw Error('等待 Mac 构建超时，请检查 GitHub Actions 后重试');
  }
  async function draft(state,entries,save) {
    const version=state.version;
    const tag='v'+version;
    const name='MORAI '+version+' 公测版';
    const notes=state.notes ?? process.env.MORAI_RELEASE_NOTES?.trim();
    const scope=state.plan ? summary(state.plan) : 'Windows、macOS 和 Android';
    const body='## '+name+'\n\n'+(notes ? notes+'\n\n' : '')+'本批次更新 '+scope+'。支持在线更新的用户可直接检查更新。\n\n[主站下载](https://morai.huivos.com/download.html) · [副站下载](https://morai2.huivos.com/download.html)\n\nWindows 未签名，macOS 未经 Apple 公证，Android 沿用公测签名。请核对 SHA256SUMS.txt。';
    const links=entries.map(e=>' - ['+e.name+']('+ossBase+'/downloads/'+(e.folder||'releases')+'/'+(e.dir || version+'-'+state.date.replaceAll('-',''))+'/'+e.name+')');
    const metadata={tag_name:tag,target_commitish:state.github,name,body:body+'\n\n### OSS 直链下载\n\n'+links.join('\n'),prerelease:true};
    if (!state.release) {
      const existing=(await call('/releases?per_page=100')).find(r=>r.tag_name===tag||r.name===name);
      if(existing && (!existing.draft||existing.target_commitish!==state.github)) throw Error('GitHub 版本已存在，停止覆盖');
      state.release=existing?.id || (await call('/releases','POST',{...metadata,draft:true})).id;
      save();
    }
    const path='/releases/'+state.release;
    const release=await call(path);
    if(release.target_commitish!==state.github || release.name!==name) throw Error('发布草稿不匹配');
    const assets=await call(path+'/assets');
    if(assets.some(a=>!entries.some(e=>e.name===a.name))) throw Error('草稿有额外附件');
    for(const entry of entries) {
      const asset=assets.find(a=>a.name===entry.name);
      const digest='sha256:'+entry.hash;
      if(asset?.digest===digest && asset.state==='uploaded') continue;
      if(!release.draft || (asset && asset.state!=='starter')) throw Error('已有同名附件且摘要不符 '+entry.name);
      if(asset) await call('/releases/assets/'+asset.id,'DELETE');
      console.log('上传 GitHub',entry.name);
      const response=await request('https://uploads.github.com/repos/'+repo+path+'/assets?name='+encodeURIComponent(entry.name),{
        method:'POST',body:createReadStream(entry.path),duplex:'half',
        headers:{'Content-Type':'application/octet-stream','Content-Length':String(entry.bytes)}
      });
      if((await response.json()).digest!==digest) throw Error('GitHub 附件校验失败');
    }
    return async()=>{
      const published=release.draft ? await call(path,'PATCH',{...metadata,draft:false}) : release;
      if(published.tag_name!==tag || published.draft) throw Error('发布状态异常');
      const ref=await call('/git/ref/tags/'+tag);
      if(ref.object.sha!==state.github) throw Error('发布标签指向异常');
      console.log('GitHub 已发布',published.html_url);
    };
  }
  return {call,mac,draft};
}
