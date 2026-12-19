import assert from 'node:assert/strict';
import test from 'node:test';
import {listenOnPhone,finishPhoneText} from '../public/phone-speech.js';
import {arbitrateSpeech,contextReason,needsHostContext} from '../public/speech-arbitration.js';
import {adjacentRepair,resumedClause} from '../public/speech-consensus.js';
import {conflictingPort,numberProbePlan} from '../public/speech-numbers.js';
import {diagnosticRecord,diagnosticText} from '../public/speech-diagnostics.js';
import {recoverPhoneEnding} from '../public/speech-recovery.js';
import {createContextReview,contextSource} from '../lib/speech-context.mjs';
import {replaySpeechSample} from '../lib/speech-regression.mjs';

test('名称或数字发生分歧时只取两路一致的局部用词，保持原格式',()=>{
  const src='我看了他发言的截图，上面有 SQLite。';
  const good='我看了他发来的截图，上面有 SQLite。';
  const pc=good.replace('SQLite','sqlite');
  const check=(source,options={},fmt)=>arbitrateSpeech(source,{candidate:pc,heard:pc,...options},fmt);
  assert.equal(check(src)?.text,good);
  assert.equal(check(src.replace('SQLite','3 个图标'),{candidate:pc.replace('sqlite','4 个图标'),
    heard:pc.replace('sqlite','4 个图标')})?.text,good.replace('SQLite','3 个图标'));
  for (const more of [{heard:src},{candidate:src},{heard:''},{heard:'如果'+pc},{previous:'原文：'}])
    assert.notEqual(check(src,more)?.decision,'anchored');
  for(const prefix of ['不要','如果','逐字','“']) assert.notEqual(check(prefix+src)?.decision,'anchored');
  assert.equal(check(src,{}, {autoFixTypos:false}),undefined);
});

test('重新开始叙述版本字段时保留后续的原值，不能合并两次完整的参数',()=>{
  const a='嗯，当前反正当前系统版本是 5.6.12，占用减少 17%。';
  const heard='嗯，当前版本，当前系统版本是五点六点一二，占用减少百分之十七。';
  const opts={candidate:'嗯，当前系统版本是 5.6.12，占用减少 71%。',heard};
  const result=arbitrateSpeech(a,opts);
  assert.equal(result?.text,'嗯，当前系统版本是 5.6.12，占用减少 17%。');
  for(const line of [a.replace('反正','7'),a.replace('反正','不是'),a.replace('反正','版本是 1.1，'), '逐字'+a])
    assert.notEqual(arbitrateSpeech(line,opts)?.decision,'fieldRestart');
  for(const h of ['',heard.replace('五点','四点'),heard.replace('当前版本','当前设置')])
    assert.notEqual(arbitrateSpeech(a,{...opts,heard:h})?.decision,'fieldRestart');
  assert.equal(arbitrateSpeech(a,opts,{autoClean:false}),undefined);
});

test('只在前一项时长及当前次数一致时补回限制词，保留问句与单位',()=>{
  const prev='重试间隔为 360 毫秒。', source='大重试次数为五次，这样对吗？';
  const correct='最'+source;
  const opts={candidate:source,heard:source,context:prev+correct,previous:prev};
  assert.equal(contextReason(prev,source,source),'countLead');
  assert.ok(needsHostContext(source));
  assert.equal(arbitrateSpeech(source,opts)?.text,correct);
  for(const context of [correct,prev.replace('毫秒','秒')+correct,prev.replace('360','60')+correct,
    prev+correct.replace('五次','六次'),prev+'不要'+correct,prev+correct.replace('重试','尝试')])
    assert.notEqual(arbitrateSpeech(source,{...opts,context})?.decision,'boundary');
  assert.notEqual(arbitrateSpeech(source,{...opts,heard:source.replace('五次','三次')})?.decision,'boundary');
  assert.notEqual(arbitrateSpeech('最大尝试次数为五次。',opts)?.decision,'boundary');
});

test('跨段补字只调整原句中有复听支持的片段，不带入前段指令',()=>{
  const src='标题保持原的大小。', good='标题保持原来的大小。', prev='把图标调大。';
  assert.equal(contextReason(prev,src,src),'boundary');
  const opts={previous:prev,candidate:src,heard:src,context:prev+good};
  assert.equal(arbitrateSpeech(src,opts)?.text,good);
  assert.notEqual(arbitrateSpeech(src,{...opts,context:prev+'副标题使用新的大小。'})?.decision,'boundary');
  assert.equal(recoverPhoneEnding('我没有停止本轮的语音输。','这轮的语音输入。'),'我没有停止本轮的语音输入。');
  for (const check of ['语音输入','本轮的语音输出','语音输入法','']) assert.equal(recoverPhoneEnding('继续本轮的语音输。',check),'继续本轮的语音输。');
});

test('短窗口反对端口补位时不采纳长数字，分词缺失时也能请求核对',async()=>{
  const src='端口为 916。', pc='端口为 9165。';
  assert.equal(conflictingPort(src,pc,src),true);
  assert.equal(conflictingPort(src,pc,pc),false);
  assert.equal(numberProbePlan('端口设置为 27431 连接超时时间为 12 秒。','端口设置为 27430，连接超时时间为 12 秒。')?.kind,'port');
  const r=await replaySpeechSample({segments:[{frame:1,phone:src,computer:pc,heard:pc,probe:src,outcome:'success'}]});
  assert.equal(r.text,src);
  assert.equal(r.log[0].numeric,'disputed');
});

const part=(text,start,extra={})=>({raw:text,text,heard:text,outcome:'success',audioStartMs:start,
  audioEndMs:start+3000,log:{gap:640,boundary:'pause'},...extra});
test('多段同一修饰语只保留一次，拒绝合并不同动词、强调和逐字引用',()=>{
  const a=part('请把这段说明清晰的清晰。',0,{heard:'请把这段说明清晰地、清晰的。'});
  const b=part('清晰的显示出来。',3050);
  assert.equal(adjacentRepair(a,b)?.replacement,'请把这段说明清晰地显示出来。');
  for (const p of [part('强调'+a.text,0),part('请把这段说明清晰的记录。',0),{...a,heard:'请把这段说明完整地。'},
    {...a,raw:'逐字'+a.text},{...a,outcome:'timeout'}]) assert.notEqual(adjacentRepair(p,b)?.kind,'modifier');
  for (const props of [{heard:'清晰的写入文件。'},{raw:'清晰的保留下来。'},{audioStartMs:6000}])
    assert.notEqual(adjacentRepair(a,{...b,...props})?.kind,'modifier');
  for(const key of ['autoClean','autoPunctuation','autoFixTypos']) assert.equal(adjacentRepair(a,b,{[key]:false}),undefined);
});

const start='会议安排好了吗？我们还没有开始本轮的。', end='我们还没有开始本轮的录音。';
const owner={reason:'same',min:600,max:720,windows:4,anchors:3};
const contrast={reason:'interlude',detail:'shortContrast',confirmed:true,shortCheck:true,min:-100,max:35,windows:3,anchors:3,gap:640};
async function run({middle='她的背包',left=start,right=end,proof={},after={},manual=false,restore=true,
    focus='strong',filter=true,format={},live=false}={}) {
  const texts=[left,middle,right];
  const session={controller:new AbortController(),manualEdited:manual,deliveryMode:live?'live':'whole',canRestore:()=>restore};
  const settings={mode:'paired',focus,share:true,livePcm:true,canShare:()=>true,speakerCheck:true,speakerFilter:filter};
  const android={async listenLocal(_,send){
    for(const [i,text] of texts.entries())send({frame:i+1,type:'final',text,gap:640,boundary:'pause',
      audioStartMs:[0,3000,5500][i],audioEndMs:[3000,4500,8600][i]});
    return {speakerLog:[{...owner,frame:1},{...contrast,...proof,frame:2},{...owner,...after,frame:3}]};
  }};
  const channel=(_s,_c,_a,deliver)=>({push(e){
    if (e.frame!==2) deliver({frame:e.frame,text:e.text,replay:e.text});
  },finish(){},close(){}});
  let done,final;
  await listenOnPhone(android,settings,session,format,e=>{
    if(e.type==='done')done=e;
    if(e.type==='final' && e.whole)final=e.text;
  },channel);
  return {...done,final};
}

test('电脑没有可用候选时，三次低分且前后主讲人相符才过滤插话，保留先前问句和否定',async()=>{
  const r=await run();
  assert.deepEqual(r.omit,[2]);
  assert.equal(r.final,'会议安排好了吗？'+end);
  assert.match(r.original,/她的背包/);
  assert.equal(r.capture.speakerFiltered,1);
  assert.equal(r.capture.review.segments.fallback,1);
  assert.equal(r.capture.segmentLog[2].join,'resume');
  const report=diagnosticText(diagnosticRecord({capture:r.capture}));
  assert.match(report,/其中已过滤 1 段/);
  assert.match(report,/整理口误 1 段/);
  assert.doesNotMatch(report,/背包|会议/);
  const live=await run({live:true});
  assert.deepEqual(live.omit,[2]);
  assert.equal(finishPhoneText(start+'\n'+end,live.joins),'会议安排好了吗？'+end);
  assert.equal(finishPhoneText(start+'手改'+end,live.joins),start+'手改'+end);
});

test('缺失任一侧声纹、用户修改、不能恢复、真实短答、数字和命令均不删除',async()=>{
  for(const middle of ['没有','不对','可以的','好的谢谢','我想想','请等一下','确认一下','三十秒','保持原样','先别说','发送消息','打开文档'])
    assert.deepEqual((await run({middle})).omit,[],middle);
  for(const proof of [{confirmed:false},{min:50},{max:200},{windows:2},{anchors:1},{gap:12},{shortCheck:false}])
    assert.deepEqual((await run({proof})).omit,[]);
  for(const options of [{manual:true},{restore:false},{filter:false},{focus:'near'},{after:{reason:'mixed'}},
    {after:{min:400}},{left:'请大家回答问题？'},{right:'我们已经开始本轮的录音。'}]) assert.deepEqual((await run(options)).omit,[]);
  assert.equal(resumedClause(part(start,0),part(end,5000),{autoClean:false}),undefined);
});

test('局部复听限制上文时长，忙碌时让位，释放输入并避免读越界',async()=>{
  for (const [text,seconds,kind] of [['大重试次数为五次。',3,'countLead'],['边框保持原的颜色。',2.2,'boundary']]) {
    const ctx=createContextReview();
    const prev='重试间隔为 360 毫秒。';
    let data;
    const decode=Object.assign(async v=>{ data=v;return prev+text; },{busy:()=>false});
    function unit(value,len) {
      const src=contextSource({decode},new AbortController().signal,[]);
      src.push(new Float32Array(16000*len).fill(.2));
      return {contextSource:src,review:{deadline:performance.now()+4900},acousticCheck:()=>value};
    }
    try {
      await ctx.check(1,unit(prev,10),prev,prev);
      assert.equal((await ctx.check(2,unit(text,3),text,text)).contextState,kind);
      assert.equal(data.length,Math.round((seconds+3)*16000));
      assert.ok(data.every(v=>v===0));
      await ctx.check(3,unit(prev,10),prev,prev);
      assert.equal((await ctx.check(4,unit(text,3),text,text,true)).contextState,'busy');
    } finally {ctx.stop();}
  }
});
