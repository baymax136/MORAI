import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makePlan, parseOptions, platforms, packageGroups, archiveName, stagingBranch } from '../tools/release/plan.mjs';
import { synchronize, files, gradle } from '../tools/release/version.mjs';
import { latest, targetFor } from '../desktop/updates.mjs';
import { objects } from '../tools/release/oss.mjs';
import { manifest } from '../tools/release/local.mjs';

const previous = {
  batch:'9.1.8-20261213', web:'1.2.3-20260101', android:'98.2.8-20261130',
  windows:'1.0.5-20260203', macos:'7.2.3-20260306', pending:[]
};
const date='2026-12-14';

test('自动判断发布端，文档、测试、发布工具不触发客户端打包',()=>{
  for (const [path,expected] of [
    ['public/guide.html',['web']],['public/app.js',['web','android']],
    ['mobile/android/app/src/main/MainActivity.java',['android']],
    ['tools/speech/voice3/voice.py',['windows']],['tools/speech/voice3/qa/test_dictation.py',[]],
    ['tools/speech/voice3/qa/PushToTalk.cs',[]],['tools/speech/voice3/global/Shortcut.cs',['windows']],
    ['public/speech-strategy.js',platforms],
    ['server.mjs',['windows','macos']],['desktop/main.mjs',['windows','macos']],
    ['build/installer.nsh',['windows']],['.github/workflows/desktop-mac.yml',['macos']],
    ['lib/tunnel-mux.mjs',platforms],['test/smoke.mjs',[]],['docs/一键发布.md',[]],
    ['mobile/android/app/src/test/java/Test.java',[]],['tools/release/publish.mjs',[]]
  ]) {
    const plan = makePlan(previous,[path],date);
    assert.deepEqual(plan.targets,expected,path);
    assert.deepEqual(plan.unknown,[],path);
  }
  const server=makePlan(previous,['relay-server/server.mjs'],date);
  assert.deepEqual(server.unknown,['relay-server/server.mjs']);
  assert.deepEqual(server.targets,[]);
});

test('组内 Android 包领先官网时，正式版继续递增，其他端发布保留官网版本',()=>{
  const opts={ localAndroid:'98.2.10' };
  const plan=makePlan(previous,['mobile/android.css'],date,opts);
  assert.equal(plan.next.android,'98.2.11-20261214');
  assert.equal(makePlan(previous,['server.mjs'],date,opts).next.android,previous.android);
  assert.throws(()=>makePlan(previous,[],date,{...opts,versions:{android:'98.2.10'}}),/必须高于/);
});

test('同步桌面发布统一提升 Windows 与两种 Mac 架构版本，网页随变更更新，安卓独立保留',()=>{
  const opts=parseOptions(['--sync-desktop','--plan']);
  const plan=makePlan(previous,['public/app.js'],date,opts);
  assert.deepEqual(plan.targets,['web','windows','macos']);
  assert.equal(plan.next.macos,'7.2.4-20261214');
  assert.equal(plan.next.windows,plan.next.macos);
  assert.deepEqual(plan.next.pending,['android']);
  assert.equal(packageGroups(plan).macos.length,4);
  assert.deepEqual(makePlan(previous,['build/installer.nsh'],date,opts).targets,['windows','macos']);
  assert.throws(()=>parseOptions(['--sync-desktop','--set=macos:8.0.0']));
  assert.throws(()=>parseOptions(['--sync-desktop','--targets=web']));
});

test('手动指定独立版本，遗漏端留待下次自动发布，拒绝降级和冲突选项',()=>{
  const plan=makePlan(previous,['server.mjs','public/app.js'],date,
    parseOptions(['--targets=web,android','--set=web:2.0.0,android:98.3.0']));
  assert.equal(plan.next.web,'2.0.0-20261214');
  assert.equal(plan.next.android,'98.3.0-20261214');
  assert.equal(plan.next.windows,previous.windows);
  assert.deepEqual(plan.next.pending,['windows','macos']);
  const follow=makePlan(plan.next,[],date);
  assert.deepEqual(follow.targets,['windows','macos']);
  assert.deepEqual(follow.next.pending,[]);
  assert.equal(follow.next.web,plan.next.web);
  assert.equal(follow.next.windows,'1.0.6-20261214');
  assert.equal(follow.next.macos,'7.2.4-20261214');
  assert.equal(follow.next.batch,'9.1.10-20261214');
  assert.deepEqual(makePlan(previous,[],date,parseOptions(['--all'])).targets,platforms);
  for (const args of [['--targets='],['--targets=mobile'],['--all','--targets=web'],
    ['--set=web:1.2.3'],['--set=macos:1.0.0'],['--targets=web','--set=windows:2.0.0']])
    assert.throws(()=>makePlan(previous,[],date,parseOptions(args)));
});

test('全部 15 种发布组合只生成所选产物，保留各端更新路径、日期和署名校验清单',t=>{
  const root=mkdtempSync(join(tmpdir(),'morai-platforms-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(let mask=1;mask<16;mask++) {
    const targets=platforms.filter((_,i)=>mask & (1<<i));
    const plan=makePlan(previous,[],date,{targets});
    const {next}=plan;
    const groups=packageGroups(plan);
    const changes=synchronize(plan.version,date,true,plan);
    const page=changes.get('public/download.html');
    assert.ok(page.includes('name="morai-batch" content="'+next.batch+'"'));
    assert.ok(page.includes('name="morai-web" content="'+next.web+'"'));
    assert.equal(stagingBranch(plan).startsWith('codex/github-'),targets.includes('macos'));
    assert.equal(changes.has('public/sw.js'),targets.includes('web'));
    assert.equal(changes.has('package.json'),targets.includes('windows'));
    assert.equal(changes.has(gradle),targets.includes('android'));
    if (groups.android) assert.ok(changes.get(gradle).includes('versionName "98.2.9"'));
    if (groups.windows) assert.equal(JSON.parse(changes.get('package.json')).version,'1.0.6');
    for (const target of [targetFor('win32','x64'),targetFor('darwin','arm64'),targetFor('darwin','x64')]) {
      assert.equal(latest(page,target).path,'/downloads/'+target.folder+'/'+next[target.folder]+'/');
    }
    const out=join(root,String(mask));
    mkdirSync(out);
    for(const [folder,names] of Object.entries(files(next.android.split('-')[0]))) {
      assert.equal(Boolean(groups[folder]),targets.includes(folder));
      if(!groups[folder]) assert.equal(next[folder],previous[folder]);
      else mkdirSync(join(out,folder));
      for(const name of [...names,'SHA256SUMS.txt']) {
        const path='/downloads/'+folder+'/'+next[folder]+'/'+name;
        assert.ok(page.includes('href="'+path+'"'));
        assert.ok(page.includes('href="https://oss.xwksj.com/morai'+path+'"'));
        if(groups[folder] && name!=='SHA256SUMS.txt') writeFileSync(join(out,folder,name),name);
      }
    }
    assert.equal(archiveName(plan).includes('Relay-Static'),targets.includes('web'));
    writeFileSync(join(out,archiveName(plan)),'test');
    const entries=manifest(plan,out);
    const objectsToPublish=objects(next.batch,entries,plan);
    for (const obj of objectsToPublish) {
      if (obj.folder==='community') assert.ok(targets.includes('web'));
      else if (obj.folder) assert.ok(targets.includes(obj.folder));
      const expected=obj.folder==='community'?next.web:next[obj.folder||'batch'];
      assert.ok(obj.url.endsWith('/'+expected+'/'+obj.name));
    }
    assert.equal(entries.length,Object.values(groups).flat().length+2);
  }
});
