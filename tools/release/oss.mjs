import { createHash, createHmac } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { EnvHttpProxyAgent } from 'undici';
import { setTimeout as sleep } from 'node:timers/promises';
import { run } from './local.mjs';
import { ossBase } from '../../desktop/updates.mjs';

const bucket = 'swksj';
const region = 'cn-heyuan';
const endpoint = 'https://' + bucket + '.oss-' + region + '.aliyuncs.com';
const proxy = new EnvHttpProxyAgent();
const hash = content => createHash('sha256').update(content).digest('hex');

export function credentials() {
  try {
    const value = run('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      `$ErrorActionPreference='Stop'
       $env:PSModulePath=Join-Path $PSHOME 'Modules'
       $v=Get-Content -Raw -LiteralPath (Join-Path $HOME '.ssh/morai-release/oss.dpapi')
       [Net.NetworkCredential]::new('',(ConvertTo-SecureString $v.Trim())).Password`]);
    const {id,secret} = JSON.parse(value);
    if (id && secret) return {id,secret};
  } catch { /* 不输出 PowerShell 原始错误，避免泄露凭据 */ }
  throw Error('无法读取发布机 OSS 凭据，请按一键发布文档配置 oss.dpapi');
}

// OSS V4。仅对本项目固定 ASCII 对象路径签名，无查询参数。
function signed(method,path,headers,{id,secret}) {
  const time = new Date().toISOString().replace(/[:-]|\.\d{3}/g,'');
  const scope = [time.slice(0,8),region,'oss','aliyun_v4_request'];
  const algorithm = 'OSS4-HMAC-SHA256';
  const payload = 'UNSIGNED-PAYLOAD';
  headers = {...headers,'x-oss-date':time,'x-oss-content-sha256':payload};
  const canonical = Object.keys(headers).sort().filter(k=>k.startsWith('x-oss-') || ['content-type','content-md5'].includes(k))
    .map(k=>k+':'+headers[k]+'\n').join('');
  const digest = hash([method,'/'+bucket+path,'',canonical,'',payload].join('\n'));
  const hmac = (key,text)=>createHmac('sha256',key).update(text).digest();
  const key = scope.reduce(hmac,'aliyun_v4'+secret);
  const signature = hmac(key,[algorithm,time,scope.join('/'),digest].join('\n')).toString('hex');
  return {...headers,authorization:algorithm+' Credential='+id+'/'+scope.join('/')+',Signature='+signature};
}

async function request(auth,path,method,headers,body) {
  const response = await fetch(endpoint+path,{method,headers:signed(method,path,headers,auth),
    body,duplex:'half',redirect:'error',signal:AbortSignal.timeout(900000)});
  if (response.status!==200 && !(method==='HEAD' && response.status===404)) {
    await response.body?.cancel();
    throw Error('OSS '+method+' '+path+' HTTP '+response.status+' '+(response.headers.get('x-oss-ec')||''));
  }
  return response;
}

export async function checkOss(auth,id) {
  await request(auth,'/morai/downloads/releases/'+id+'/SHA256SUMS.txt','HEAD');
}

export function objects(id,entries,plan) {
  if (!/^\d+\.\d+\.\d+-\d{8}$/.test(id)) throw Error('OSS 版本目录错误');
  const list = [...entries];
  for (const folder of new Set(entries.map(e=>e.folder).filter(Boolean))) {
    const data = Buffer.from(entries.filter(e=>e.folder===folder).map(e=>e.hash+'  '+e.name+'\n').join(''));
    list.push({folder,dir:entries.find(e=>e.folder===folder).dir,name:'SHA256SUMS.txt',data,bytes:data.length,hash:hash(data)});
  }
  const poster = readFileSync('public/community.html','utf8').match(/src="\/(morai-wechat-community-\d{8}\.png)"/)?.[1];
  if (poster && (!plan || plan.targets.includes('web'))) {
    const data = readFileSync('public/'+poster);
    list.push({folder:'community',dir:plan?.next.web,name:poster,data,bytes:data.length,hash:hash(data)});
  }
  return list.map(e=>{
    if (!/^(windows|macos|android|community)?$/.test(e.folder) || !/^[a-zA-Z0-9][\w.-]+$/.test(e.name)) throw Error('OSS 文件路径错误');
    const dir=e.dir||id;
    if (!/^\d+\.\d+\.\d+-\d{8}$/.test(dir)) throw Error('OSS 版本目录错误');
    const url = ossBase+'/downloads/'+(e.folder||'releases')+'/'+dir+'/'+e.name;
    return {...e,url,key:new URL(url).pathname};
  });
}

async function upload(auth,e) {
  const existing = await request(auth,e.key,'HEAD');
  if (existing.status===200) {
    if (existing.headers.get('x-oss-meta-sha256')!==e.hash || +existing.headers.get('content-length')!==e.bytes)
      throw Error('OSS 同名文件不一致，拒绝覆盖 '+e.name);
    return;
  }
  console.log('上传 OSS',e.key);
  const md5 = createHash('md5');
  if (e.data) md5.update(e.data);
  else for await (const chunk of createReadStream(e.path)) md5.update(chunk);
  const headers = {
    'content-type':e.name.endsWith('.txt')?'text/plain':'application/octet-stream',
    'content-length':String(e.bytes),'content-md5':md5.digest('base64'),
    'x-oss-meta-sha256':e.hash,'x-oss-forbid-overwrite':'true'
  };
  if (!e.name.endsWith('.txt')) headers['content-disposition']='attachment; filename="'+basename(e.name)+'"';
  const r = await request(auth,e.key,'PUT',headers,e.data||createReadStream(e.path));
  await r.body?.cancel();
}

async function verify(e) {
  const r = await fetch(e.url,{dispatcher:proxy,redirect:'error',signal:AbortSignal.timeout(600000)});
  if (r.status!==200) {
    await r.body?.cancel();
    throw Error('OSS 下载 HTTP '+r.status+' '+e.url);
  }
  const sha = createHash('sha256');
  let bytes = 0;
  for await (const chunk of r.body) {
    bytes += chunk.length;
    if (bytes>e.bytes) throw Error('OSS 下载过大 '+e.url);
    sha.update(chunk);
  }
  if (bytes!==e.bytes || sha.digest('hex')!==e.hash) throw Error('OSS 下载校验失败 '+e.url);
  console.log('OSS 已校验',e.url);
}

export async function publishOss(auth,id,entries,plan) {
  const queue = objects(id,entries,plan);
  async function worker() {
    while (queue.length) {
      const e = queue.shift();
      for (let attempt=1;;attempt++) {
        try {
          await upload(auth,e);
          await verify(e);
          break;
        } catch (error) {
          if (attempt===3 || /拒绝覆盖|HTTP 40[13]/.test(error.message)) throw error;
          await sleep(2000*attempt);
        }
      }
    }
  }
  const results = await Promise.allSettled([worker(),worker(),worker()]);
  for (const result of results) if (result.status==='rejected') throw result.reason;
}
