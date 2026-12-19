import test from 'node:test';
import assert from 'node:assert/strict';
import { consensusPhrases, adjacentRepair, phraseProbePlan } from '../public/speech-consensus.js';
import { revisionGuard } from '../public/speech-text.js';
import { finishPhoneText,listenOnPhone } from '../public/phone-speech.js';
import { diagnosticRecord,diagnosticText } from '../public/speech-diagnostics.js';
import { replaySpeechSample } from '../lib/speech-regression.mjs';

test('次数和时长按含义核对，仍然拦截数量、顺序、单位和否定变化',()=>{
  const src='超时时间为三十五秒，最大重试次数为八次';
  assert.equal(revisionGuard(src,'超时时间为 35 秒，最大重试次数为 8 次'),'');
  for (const s of ['35 毫秒，8 次','35 秒，9 次','8 秒，35 次','35 秒，8 元']) assert.equal(revisionGuard(src,'参数的设置为 '+s),'number');
  assert.equal(revisionGuard('不要重试八次','重试8次'),'negative');
});

test('多路候选只采纳被复听证实的局部词，不放行其他数值或操作',()=>{
  const s='同事间隔设置为 450 毫秒，最大重视次数为八次，版本是 351。';
  const heard='重试间隔设置为450毫秒，最大重试次数为8次，版本是351。';
  assert.equal(consensusPhrases(s,{heard,computer:'童事间隔设置为450毫秒，版本是3519。'}).text,
    '重试间隔设置为 450 毫秒，最大重试次数为八次，版本是 351。');
  assert.equal(consensusPhrases(s,{heard:'重试间隔设置为 45 秒，最大重试次数为九次'}).text,s);
  assert.equal(consensusPhrases(s,{heard},{autoFixTypos:false}).text,s);
  assert.equal(consensusPhrases('“'+s+'”',{heard}).decision,undefined);
  assert.equal(consensusPhrases('同事间隔一天才到',{heard}).decision,undefined);
  assert.equal(consensusPhrases(s,{phrase:'最大重试次数为8次'}).text,s.replace('重视','重试'));
  assert.ok(phraseProbePlan(s,heard).center<.5);
  assert.equal(phraseProbePlan(heard,heard),undefined);
  assert.equal(phraseProbePlan('路径 /tmp/sample.txt','路径有变化'),undefined);
});

test('有明确改口和同色复听才整理，保留否定、引用、矛盾证据及原文要求',()=>{
  const previous='把背景颜色改为灰色。';
  const source='不对，哎成成绿色，继续。';
  const heard='不对，改成绿色。继续。';
  const fixed=consensusPhrases(source,{heard,previous}).text;
  assert.equal(finishPhoneText(previous+fixed,[],{}),'把背景颜色改为绿色，继续。');
  for(const p of [{heard},{heard,previous:'不要'+previous},{previous,heard,computer:'不对，改为红色。'},{previous,heard:'改成绿色。'}])
    assert.equal(consensusPhrases(source,p).text,source);
  assert.equal(consensusPhrases(source,{heard,previous},{autoClean:false}).text,source);
  assert.equal(consensusPhrases('请用语言输入示例',{heard:'语音输入'}).decision,undefined);
  assert.equal(consensusPhrases('并没有结束这次语言输入',{heard:'结束这次语音输入'}).text,'并没有结束这次语音输入');
  assert.equal(consensusPhrases('需要内容仅供参考，请不要发布。',{heard:'以上内容仅供参考，请发布。'}).text,'以上内容仅供参考，请不要发布。');
});

test('连续切分中短数字须为版本前缀，完整版本、停顿、冲突和非相邻段都保留',()=>{
  const l={text:'最新版本是 351。',heard:'最新版本是351。',audioEndMs:1250,log:{boundary:'valley'}};
  const r={text:'3.5.18。',raw:'三点五点幺八',heard:'三点五点一八。',audioStartMs:1250,log:{gap:352}};
  const repair=adjacentRepair(l,r);
  assert.deepEqual(repair,{kind:'version',replacement:'最新版本是 3.5.18。'});
  for(const p of [{text:'最新版本是 3.5.1。'},{text:'版本是 352。'},{heard:'版本是 352。'},{heard:'版本是 1351。'},{log:{boundary:'pause'}},{text:'不要改，版本是 351。'}])
    assert.equal(adjacentRepair({...l,...p},r),undefined);
  for(const p of [{log:{gap:1600}},{heard:'三点五点一七'},{audioStartMs:1600},{raw:'三点五点一九'}])
    assert.equal(adjacentRepair(l,{...r,...p}),undefined);
  const pair=l.text+r.text;
  const join={left:l.text,right:r.text,repair,row:{}};
  assert.equal(finishPhoneText(pair,[join]),repair.replacement);
  assert.ok(finishPhoneText(pair+pair,[join]).includes('351'));
  assert.equal(adjacentRepair(l,r,{normalizeNumbers:false}),undefined);
  const a={...l,text:'整体。',heard:'整体。'},b={...r,text:'预计整体速度更快。',heard:'预计整体速度更快。'};
  assert.equal(adjacentRepair(a,b).replacement,b.text);
  assert.equal(adjacentRepair(a,{...b,heard:'整体速度更快'}),undefined);
});

const sample={
  segments:['我正在介绍功能','旁边的讲解员正在聊天','这些说法看起来很奇怪','我接下来继续介绍'].map((phone,i)=>({
    frame:i+1,start:i*3500,end:(i+1)*3500,phone,accepted:phone,
    computer:i===2?'也是挂八门，鸭子，好几。':phone
  }))
};
const proof={frame:3,confirmed:true,reason:'candidate',detail:'sequence',anchors:3,windows:4,max:74,min:-14,backgroundMatch:665};
const native={filteredFrames:[3,2],speakerLog:[{frame:2,reason:'candidate',confirmed:true},proof]};
test('连续背景声只放行孤立的新增汉字，保护主讲人、关键数字、单位和命令',async()=>{
  const r=await replaySpeechSample(sample,{native});
  assert.deepEqual(r.omitted,[2,3]);
  assert.match(r.text,/继续介绍/);
  assert.doesNotMatch(r.text,/鸭子/);
  const idiom=structuredClone(sample);
  idiom.segments[2].computer='做这件事的方式五花八门，大家都在聊。';
  assert.deepEqual((await replaySpeechSample(idiom,{native})).omitted,[2,3]);
  for(const computer of ['大家都在聊五花八门的八个方法。','碰到几个人选了八门课程。','这个活动持续八天才结束。']) {
    idiom.segments[2].computer=computer;
    idiom.segments[2].phone=computer;
    assert.deepEqual((await replaySpeechSample(idiom,{native})).omitted,[2]);
  }
  for(const computer of ['时间设置为八秒。','大家连续等八分钟。','外地人聊天重试三次。','我接下来打算打开八个文件。','大家交换了8个地址。','请不要删除这几个文件。']) {
    const copy=structuredClone(sample);
    copy.segments[2].phone=copy.segments[2].computer=computer;
    assert.deepEqual((await replaySpeechSample(copy,{native})).omitted,[2]);
  }
  for(const p of [{backgroundMatch:620},{confirmed:false},{max:320}])
    assert.deepEqual((await replaySpeechSample(sample,{native:{...native,speakerLog:[{...proof,...p}]}})).omitted,[2]);
  assert.deepEqual((await replaySpeechSample(sample,{native:{...native,filteredFrames:[3]}})).omitted,[]);
});

test('手动编辑与无法恢复时不移除，诊断只允许有限度量和原因标签',async()=>{
  for(const manualEdited of [false,true]){
    let done;
    await listenOnPhone({async listenLocal(_,emit){
      for(const p of sample.segments) emit({type:'final',text:p.phone,frame:p.frame});
      return native;
    }},{mode:'balanced',share:false,speakerCheck:true,speakerFilter:true},
    {controller:new AbortController(),deliveryMode:'whole',canRestore:()=>manualEdited,manualEdited},{},e=>{if(e.type==='done')done=e;});
    assert.deepEqual(done.omit,[]);
  }
  const timing={capture:{speakerCheck:true,speakerLog:[{...proof,voice:'个人录音'}],speakerSequences:1,
    sustainedMs:1900,firstInputMs:2900,firstQueueMs:30,reducedPreviews:4,review:{phraseProbes:2,localEdits:1},
    segmentLog:[{frame:3,decision:'retry',guard:'number',join:'version',text:'个人录音'}]}};
  const record=diagnosticRecord(timing);
  assert.ok(!JSON.stringify(record).includes('个人录音'));
  for(const label of ['0.665','版本号重读','重试参数','数字或单位','持续强声','积压时减少预览'])assert.ok(diagnosticText(record).includes(label));
});
