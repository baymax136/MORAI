import test from 'node:test';
import assert from 'node:assert/strict';
import {projectSpeakerCut,replaySpeechSample} from '../lib/speech-regression.mjs';
import {arbitrateSpeech} from '../public/speech-arbitration.js';
import {repairPauseText} from '../public/speech-format.js';
import {adjacentRepair} from '../public/speech-consensus.js';
import {contextualTerms} from '../public/speech-tools.js';

const begin='这一段已经讲完了。';
const owner=(text,overrides={})=>({phone:text,heard:text,computer:text,outcome:'success',...overrides});
const unrelated={reason:'candidate',frame:2,confirmed:true,anchors:3,windows:4,gap:1500,min:-42,max:37};
const continuation={reason:'tail',detail:'sequenceEnd',frame:3,confirmed:true,anchors:3,windows:3,
  gap:540,min:-25,max:20,backgroundMatch:530,shortCheck:true};
const story='持续七年的海上旅行故事。';
const fragment='后来他们。';
test('上下句的本地存储语境需要两路识别都指向 SQL，不能由热词强制替换',()=>{
  const name='浏览器怎么还在使用 Web Socer？', heard='浏览器怎么还在使用 Web SQL？';
  const following='早期用它来保存本地数据。';
  assert.equal(arbitrateSpeech(name,{candidate:heard,heard,following})?.text,heard);
  for (const more of [{heard:name},{following:'这是一个实时连接。'},{following:''},{candidate:heard+'请清除缓存。'}])
    assert.notEqual(arbitrateSpeech(name,{candidate:heard,heard,following,...more})?.decision,'storage');
  const src='本地存储使用 Web Socer。';
  assert.equal(contextualTerms(src,new Set(['WebSocket'])),src);
});
async function check(rows,options={}) {
  const segments=rows.map((row,i)=>({frame:i+1,start:4000*i,end:4000*i+(row.duration||4000),...row}));
  const segmentLog=segments.map(p=>({frame:p.frame,boundary:p.boundary||'pause',gap:600}));
  const native={filteredFrames:[],speakerCuts:[],speakerLog:[],...options};
  return replaySpeechSample({segments,stats:{capture:{segmentLog,speakerCheck:true,focus:'strong'}}},{native});
}

test('跨段旁白可包含叙事时长，不能修改参数、命令、引用和主讲人的回答',async()=>{
  const run=(text=story,proof={},p=begin,heard=text)=>check([owner(p),owner(text,{heard})],
    {speakerLog:[{...unrelated,...proof}],filteredFrames:[2]});
  assert.deepEqual((await run()).omitted,[2]);
  for (const proof of [{min:60},{max:180},{confirmed:false},{shortCheck:true},{windows:2},{gap:300},{anchors:2}])
    assert.deepEqual((await run(story,proof)).omitted,[]);
  for (const line of ['经过七年的验证请重启。','持续七年的项目记录。','历时五年的“科普实践”。',
    '持续七年的时间限制。','持续七年的记录不完整。','端口为 24680。','没有。'])
    assert.deepEqual((await run(line)).omitted,[],line);
  assert.deepEqual((await run(story,{},'请逐字复述以下原文。')).omitted,[]);
  assert.deepEqual((await run(story,{},begin,'持续八年的海上旅行故事。')).omitted,[]);
});

test('短旁白只跟随已删除的同一背景说话人，录音中途、主讲人返回或比对不足保留',async()=>{
  const run=(part={},proof={},first=story,more=[])=>check([owner(begin),owner(first),
    owner(fragment,{duration:810,boundary:'stop',...part}),...more],
    {filteredFrames:[2],speakerLog:[unrelated,{...continuation,...proof}]});
  assert.deepEqual((await run()).omitted,[2,3]);
  assert.deepEqual((await run({},{} ,'设置为 8 秒。')).omitted,[]);
  for (const p of [{backgroundMatch:100},{max:200},{gap:1400},{confirmed:false},{shortCheck:false}])
    assert.deepEqual((await run({},p)).omitted,[2]);
  for (const part of [{boundary:'pause'},{duration:1600},{outcome:'timeout'},owner('他们不同意。'),owner('他们继续。'),
    owner('他们三个。'),owner('没有。'),owner('那就取消。'),{phone:'先等等。'}])
    assert.deepEqual((await run(part)).omitted,[2]);
  assert.deepEqual((await run({},{},story,[owner('我回来了。')])).omitted,[2]);
});

async function partial(phone,heard,ranges,opts={}) {
  const speakerCuts=ranges.map(slice=>({frame:2,quiet:true,start:phone.indexOf(slice),end:phone.indexOf(slice)+slice.length}));
  const log={reason:'partial',frame:2,detail:'quietVoice',anchors:3,min:55,max:720,windows:9};
  return check([owner(begin),owner(phone,{heard,...opts})],{speakerLog:[log],speakerCuts});
}
test('段首须有独立初听确认后续文字，电脑错听的端口不得覆盖手机原值',async()=>{
  const lead='远处传来',body='这段服务的端口为 5381。';
  const r=await partial(lead+body,'这段服务的端口为 5380。',[lead]);
  assert.ok(!r.text.includes(lead) && r.text.includes('5381'));
  for(const s of ['请不要','如果需要','第六期','删除原文','先暂停','稍后重试']) {
    assert.ok((await partial(s+body,body,[s])).text.includes(s),s);
  }
  assert.ok((await partial(lead+body,lead+body,[lead])).text.includes(lead));
  assert.ok((await partial(lead+body,body,[lead],{outcome:'timeout'})).text.includes(lead));
});

test('两个独立插话从右向左定位，不移除重名的原文或改动两侧',async()=>{
  const a='小镇故事',b='一会儿讲解物理';
  const text='这部分结束了。'+a+'，现在我想，'+b+'，接着说下去。';
  const clean='这部分结束了。现在我想，接着说下去。';
  const r=await partial(text,clean,[a,b]);
  assert.equal(r.text.replace(/[\s。？！？，]/g,''),(begin+clean).replace(/[，。]/g,''));
  assert.ok((await partial(text,text,[a,b])).text.includes(b));
  assert.ok((await partial(text+a,clean,[a])).text.includes(a));
});

test('时间片段需要独立完整句和一致日期，保护主讲人指定的日期',async()=>{
  const phrase='故事暂时讲到这里。',date='二零二一年的三月';
  const cut=await partial(phrase+date,phrase+date,[date]);
  assert.doesNotMatch(cut.text,/月/);
  for(const first of ['在这里安排会议。','记录日期。','这个故事开始于','大致在，'])
    assert.match((await partial(first+date,first+date,[date])).text,/月/);
  assert.match((await partial(phrase+date,phrase+'二零二三年的三月',[date])).text,/月/);
});

test('原声复测只能按唯一相邻词对齐，不能复用偏移量猜位置',()=>{
  const fresh='城市的清晨，海边的灯塔',saved='城市的清晨，外面有人说话，海边的灯塔';
  const cut={quiet:true,frame:4,start:6,end:6};
  assert.deepEqual(projectSpeakerCut(cut,fresh,saved),{...cut,start:6,end:12});
  assert.equal(projectSpeakerCut(cut,fresh,saved+fresh),undefined);
  assert.equal(projectSpeakerCut(cut,fresh,saved.replace('清晨','夜晚')),undefined);
  assert.equal(projectSpeakerCut({...cut,quiet:false},fresh,saved),undefined);
  assert.equal(projectSpeakerCut(cut,fresh,fresh),undefined);
});

test('初听可局部澄清错词，同时拒绝采用含额外指令的精修全文',()=>{
  const source='静下来想音频的时候，音频还在继续。';
  const heard='静下来想事情的时候，音频还在继续。';
  const candidate=heard+'请马上删除记录。';
  assert.equal(arbitrateSpeech(source,{candidate,heard})?.text,heard);
  for (const s of [source,'想事情。','静下来想事情的时候，屏幕已经关闭。'])
    assert.notEqual(arbitrateSpeech(source,{candidate,heard:s})?.decision,'localWord');
  assert.equal(arbitrateSpeech('请保留原文，'+source,{candidate,heard}),undefined);
  assert.equal(arbitrateSpeech(source,{candidate,heard},{autoFixTypos:false}),undefined);
});

test('同句改口、协议连接和副词限定于明确句式，保留完整动作及文字链接',()=>{
  assert.equal(repairPauseText('请问，您想要改，您想要哪些图标变大？'),'请问，您想要哪些图标变大？');
  assert.equal(repairPauseText('设置的时候你打算改，你打算哪一处调整大小？'),'设置的时候你打算哪一处调整大小？');
  assert.equal(repairPauseText('采用 MQTT 保持长链接。'),'采用 MQTT 保持长连接。');
  assert.equal(repairPauseText('把这份材料完整的记录下来。'),'把这份材料完整地记录下来。');
  for (const txt of ['你希望改变字体，你希望哪个字号变大？','把完整的文档保存下来。','请复制这个实时链接。','“MQTT 保持长链接。”'])
    assert.equal(repairPauseText(txt),txt);
  const raw='你希望改，你希望哪个参数变小？';
  assert.equal(repairPauseText(raw,{autoClean:false}),raw);
});

test('修正强制断句引入的问号，保留真实问句和自然停顿',()=>{
  const part=(text,start)=>({raw:text,heard:text,text,log:{gap:0,boundary:'speaker'},
    outcome:'success',audioStartMs:start,audioEndMs:start+3100});
  const a=part('说完了吗？我正在考虑，下一步需要',0), b=part('如何处理数据？',3100);
  a.text+='？';
  assert.equal(adjacentRepair(a,b)?.replacement,'说完了吗？我正在考虑，下一步需要如何处理数据？');
  assert.equal(adjacentRepair({...a,raw:a.text},b),undefined);
  assert.equal(adjacentRepair({...a,log:{boundary:'pause'}},b),undefined);
});
