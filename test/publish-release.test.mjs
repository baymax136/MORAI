import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { androidVersion,downloadPage,files,synchronize,validate } from '../tools/release/version.mjs';
import { latest,targetFor } from '../desktop/updates.mjs';
import { switchSites } from '../tools/release/sites.mjs';
import { github } from '../tools/release/github.mjs';
import { sha } from '../tools/release/local.mjs';
import { objects,publishOss } from '../tools/release/oss.mjs';

test('同步版本号、官网链接、发布日期及安卓升级序号，重复执行不再递增',()=>{
  const previous='versionCode 14\nversionName "0.1.13"';
  const next=androidVersion(previous,'0.1.15');
  assert.equal(next,'versionCode 15\nversionName "0.1.15"');
  assert.equal(androidVersion(next,'0.1.15'),next);
  assert.throws(()=>androidVersion(next,'0.1.14'));
  for(const v of ['1.1','1.01.0','65536.2.3','0.1.15-beta','../1.2.3']) assert.throws(()=>validate(v));
  const changes=synchronize('99.1.15','2027-01-02',true);
  for(const [name,text] of changes) if(name.endsWith('.json')) {
    const pkg=JSON.parse(text);
    assert.equal(pkg.version,'99.1.15');
    if(pkg.packages) assert.equal(pkg.packages[''].version,pkg.version);
  }
  const page=changes.get('public/download.html');
  assert.equal((page.match(/href="https:\/\/oss\.xwksj\.com\/morai\/downloads\//g)||[]).length,10);
  assert.equal((page.match(/href="\/downloads\//g)||[]).length,10);
  assert.ok(changes.get('public/community.html').includes('https://oss.xwksj.com/morai/downloads/community/99.1.15-20270102/'));
  for(const target of [targetFor('win32','x64'),targetFor('win32','x64',true),targetFor('darwin','arm64'),targetFor('darwin','x64')]) {
    assert.equal(latest(page,target).version,'99.1.15');
    assert.ok(latest(page,target).oss);
  }
  assert.ok(page.includes('/downloads/android/99.1.15-20270102/'+files('99.1.15').android[0]));
  assert.equal(downloadPage(page,'99.1.15','2027-01-02'),page);
  assert.throws(()=>downloadPage(page.replace('MORAI-Mac-arm64.dmg','missing'),'99.1.15','2027-01-02'));
});

test('OSS 按版本分目录，重试跳过已验证对象，拒绝同名覆盖，签名不发给下载域名',async t=>{
  const id='0.1.16-20261213';
  const data=Buffer.from('abc');
  const entry={folder:'windows',name:'test.exe',bytes:data.length,data,hash:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'};
  const auth={id:'demo',secret:'offline'};
  const list=objects(id,[entry]);
  assert.equal(list[1].data.toString(),entry.hash+'  test.exe\n');
  assert.throws(()=>objects(id,[{...entry,name:'../outside'}]));
  const stored=new Map();
  let writes=0;
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    const {hostname,pathname}=new URL(url);
    assert.equal(opts.redirect,'error');
    if(hostname==='oss.xwksj.com') {
      assert.equal(opts.headers,undefined);
      return new Response(stored.get(pathname).data);
    }
    assert.equal(hostname,'swksj.oss-cn-heyuan.aliyuncs.com');
    assert.match(opts.headers.authorization,/^OSS4-HMAC-SHA256 Credential=demo\//);
    if(opts.method==='PUT') {
      assert.equal(opts.headers['x-oss-forbid-overwrite'],'true');
      stored.set(pathname,{data:opts.body,headers:opts.headers});
      writes++;
      return new Response();
    }
    assert.equal(opts.method,'HEAD');
    return stored.has(pathname) ? new Response(null,{headers:stored.get(pathname).headers}) : new Response(null,{status:404});
  });
  await publishOss(auth,id,[entry]);
  await publishOss(auth,id,[entry]);
  assert.equal(writes,list.length);
  stored.get(list[0].key).headers['x-oss-meta-sha256']='bad';
  await assert.rejects(publishOss(auth,id,[entry]),/拒绝覆盖/);
});

test('副站切换失败会恢复主站，已上线的相同版本无需再次切换',async()=>{
  const log=[];
  function mock(name,version,fail) {
    return {origin:name,current:()=>version,activate(v){if(fail)throw Error('不可用');log.push(name);version=v;},
      rollback(){log.push('恢复'+name);version='old';},async verify(){}};
  }
  await assert.rejects(switchSites([mock('主站','old'),mock('副站','old',true)],'new',[]),/不可用/);
  assert.deepEqual(log,['主站','恢复主站']);
  await switchSites([mock('主站','new'),mock('副站','new')],'new',[]);
  assert.equal(log.length,2);
});

test('GitHub 草稿校验附件后才允许发布，重试复用附件且核对标签',async t=>{
  const token=process.env.GH_TOKEN;
  process.env.GH_TOKEN='offline-test';
  t.after(()=>{ if(token===undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN=token; });
  const path='public/download.html';
  const entry={path,name:'test.html',hash:sha(path)};
  const state={version:'0.1.15',date:'2026-12-13',github:'a'.repeat(40)};
  const assets=[];
  let release;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const {pathname,hostname}=new URL(url);
    const method=options.method;
    if(hostname==='uploads.github.com'){
      for await (const chunk of options.body) assert.ok(chunk.length);
      const asset={name:entry.name,state:'uploaded',digest:'sha256:'+entry.hash};
      assets.push(asset);
      return Response.json(asset);
    }
    if(method==='POST'||method==='PATCH'){
      release={id:33,...JSON.parse(options.body),html_url:'本地模拟'};
      return Response.json(release);
    }
    if(pathname.endsWith('/assets')) return Response.json(assets);
    if(pathname.endsWith('/releases/33')) return Response.json(release);
    if(pathname.endsWith('/tags/v0.1.15')) return Response.json({object:{sha:state.github}});
    if(pathname.endsWith('/releases')) return Response.json([]);
    throw Error('意外请求路径');
  });
  const gh=github();
  await gh.draft(state,[entry],()=>{});
  assert.equal(state.release,33);
  assert.ok(release.body.includes('https://oss.xwksj.com/morai/downloads/releases/0.1.15-20261213/test.html'));
  assert.equal(release.draft,true);
  await assert.rejects(gh.draft(state,[{...entry,hash:'bad'}],()=>{}),/摘要不符/);
  const publish=await gh.draft(state,[entry],()=>{});
  assert.equal(assets.length,1);
  assert.equal(release.draft,true);
  await publish();
  assert.equal(release.draft,false);
  assert.equal(release.tag_name,'v0.1.15');
});

test('GitHub 只继承公开分支，保留公开许可证，父提交无效时中止',t=>{
  const dir=mkdtempSync(join(tmpdir(),'morai-commit-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const module=pathToFileURL(join(process.cwd(),'tools/release/local.mjs')).href;
  const program=[
    "import {git,githubCommit} from "+JSON.stringify(module),
    "import {writeFileSync} from 'node:fs'",
    "import assert from 'node:assert/strict'",
    "git('init','-q')",
    "writeFileSync('LICENSE','github');git('add','LICENSE');git('commit','-m','公开基线')",
    "const parent=git('rev-parse','HEAD')",
    "writeFileSync('LICENSE','origin');writeFileSync('app.js','app');git('add','.');git('commit','-m','本地版本')",
    "const next=githubCommit(parent,'HEAD','test-index','发布测试')",
    "assert.equal(git('show',next+':LICENSE'),'github');assert.equal(git('show',next+':app.js'),'app')",
    "assert.equal(git('show','-s','--format=%P',next),parent)",
    "assert.throws(()=>githubCommit('missing','HEAD','test-index','不能推送'))"
  ].join(';\n');
  const env={...process.env,GIT_AUTHOR_NAME:'QA',GIT_AUTHOR_EMAIL:'qa@example.invalid',GIT_COMMITTER_NAME:'QA',GIT_COMMITTER_EMAIL:'qa@example.invalid'};
  for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE']) delete env[key];
  const r=spawnSync(process.execPath,['--input-type=module','-e',program],{cwd:dir,encoding:'utf8',env});
  assert.equal(r.status,0,r.stderr);
});
