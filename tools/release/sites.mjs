import { homedir } from 'node:os';
import { join } from 'node:path';
import { openSync,closeSync,readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { hosts,files } from './version.mjs';
import { run,json } from './local.mjs';
import { checksum,latest,targetFor,ossBase } from '../../desktop/updates.mjs';

export function sites(plan) {
  const dir=join(homedir(),'.ssh','morai-release');
  const addresses=json(join(dir,'hosts.json'));
  return ['primary','secondary'].map((name,i)=>{
    const origin='https://'+hosts[i];
    function ssh(command,file) {
      const input=file ? openSync(file,'r') : null;
      try {
        return run('ssh.exe',['-T','-F','none','-o','BatchMode=yes','-o','IdentitiesOnly=yes',
          '-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile='+join(dir,'known_hosts'),
          '-o','ConnectTimeout=15','-o','ServerAliveInterval=25','-o','ServerAliveCountMax=4',
          '-i',join(dir,name),'root@'+addresses[name],command],
          {stdio:[input??'ignore','pipe','pipe'],timeout:1800000});
      } finally {
        if(input!==null) closeSync(input);
      }
    }
    function current() {
      const result=ssh('status');
      if (result.startsWith('MORAI/1 ')) throw Error(origin+' 仍使用旧接收脚本，请升级到 MORAI/2 后再发布');
      const value=result.match(/^MORAI\/2 (\d+\.\d+\.\d+-\d{8})$/)?.[1];
      if (!value) throw Error('无法读取站点版本 '+origin);
      return value;
    }
    function prepare(id,entries) {
      if(current()===id) return;
      const assets=entries.filter(e=>e.name!=='SHA256SUMS.txt');
      for(const entry of assets) {
        const args=[id,entry.name,entry.hash].join(' ');
        if(ssh('has '+args)==='OK') continue;
        console.log('上传',origin,entry.name);
        if(ssh('put '+args,entry.path)!=='OK') throw Error('上传失败 '+entry.name);
      }
      const { web, windows, macos, android } = plan.next;
      if(ssh(['prepare2',id,plan.previous.batch,web,windows,macos,android,...assets.map(e=>e.hash)].join(' '))!=='OK') throw Error('站点校验失败');
    }
    async function verify(id,entries,live) {
      async function get(path,method='GET') {
        const r=await fetch(origin+path,{method,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
        if(r.status!==200) throw Error(origin+path+' HTTP '+r.status);
        return r;
      }
      const html=live ? await (await get('/download.html')).text() : '';
      const sums=new Map();
      for(const e of entries.filter(e=>e.folder)) {
        const base='/downloads/'+e.folder+'/'+e.dir+'/';
        if(!sums.has(base)) {
          if(live && !html.includes('href="'+ossBase+base+'SHA256SUMS.txt"')) throw Error('缺少 OSS 校验链接 '+base);
          sums.set(base,await (await get(base+'SHA256SUMS.txt')).text());
        }
        if(checksum(sums.get(base),e.name)!==e.hash || Number((await get(base+e.name,'HEAD')).headers.get('content-length'))!==e.bytes ||
          (live && !html.includes('href="'+ossBase+base+e.name+'"'))) throw Error('公网校验失败 '+origin+' '+e.name);
      }
      if(live) {
        for(const target of [targetFor('win32','x64'),targetFor('win32','x64',true),targetFor('darwin','arm64'),targetFor('darwin','x64')]) {
          const update=latest(html,target);
          if(!update.oss || update.version!==plan.next[target.folder].split('-')[0]) throw Error('更新检测结果不符 '+origin);
        }
        if (html !== readFileSync('public/download.html','utf8')) throw Error('下载页与发布批次不符 '+origin);
        for (const [platform,names] of Object.entries(files(plan.next.android.split('-')[0]))) {
          if (plan.targets.includes(platform)) continue;
          const base='/downloads/'+platform+'/'+plan.next[platform]+'/';
          const previous=await (await get(base+'SHA256SUMS.txt')).text();
          for (const name of names) {
            if (!checksum(previous,name) || !html.includes('href="'+ossBase+base+name+'"')) throw Error('保留版本校验失败 '+name);
            await get(base+name,'HEAD');
          }
        }
        if (plan.targets.includes('web')) for (const path of ['/', '/index.html', '/app.js', '/app.css', '/pet.js', '/sw.js']) {
          const expected = readFileSync(join('public', path === '/' ? 'index.html' : path.slice(1)));
          const actual = Buffer.from(await (await get(path)).arrayBuffer());
          if (!expected.equals(actual)) throw Error('线上对话页资源与发布内容不符 '+origin+path);
        }
      }
      console.log(origin,live?'线上版本已验证':'下载文件已验证',id);
    }
    return {origin,current,prepare,verify,activate:id=>ssh('activate '+id),rollback:id=>ssh('rollback '+id)};
  });
}

export async function switchSites(nodes,id,entries) {
  const changed=[];
  try {
    for(const node of nodes) {
      if(node.current()!==id) {
        changed.push(node);
        node.activate(id);
      }
      for(let attempt=0;;attempt++) {
        try { await node.verify(id,entries,true); break; }
        catch(err) { if(attempt===2) throw err; await sleep(2000); }
      }
    }
  } catch(error) {
    for(const node of changed.reverse()) {
      try {
        if(node.current()===id) node.rollback(id);
        console.error(node.origin,'已恢复',node.current());
      } catch(err) { console.error(node.origin,'请立即检查回滚结果',err.message); }
    }
    throw error;
  }
}
