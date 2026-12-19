import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryPlan } from '../public/speech-recovery.js';
import { arbitrateSpeech, contextReason } from '../public/speech-arbitration.js';
import { adjacentRepair } from '../public/speech-consensus.js';
import { contextualDraft } from '../public/speech-intent.js';
import { finishPhoneText, isolatedTail, listenOnPhone } from '../public/phone-speech.js';
import { createContextReview, contextSource } from '../lib/speech-context.mjs';
import { supplementContexts } from '../lib/speech-test.mjs';

test('中文时长缺失单位时须双重复听一致，保留格式选项、条件与数值',()=>{
  const src='请求超时时间调整为二十七。', pc='请求超时时间调整为27 秒。';
  const check=(text,other,format)=>recoveryPlan(text,pc,format)?.apply(other) ?? text;
  assert.equal(check(src,'请求超时时间调整为二十七秒'),pc);
  assert.equal(check(src,pc,{normalizeNumbers:false}),'请求超时时间调整为二十七秒。');
  for (const s of ['如果'+src,'“'+src+'”',src.replace('七','六'),src+'稍后看看。']) assert.equal(check(s,pc),s);
  for (const other of ['请求超时时间调整为 27 分钟。','请求超时时间调整为 127 秒。','27秒','']) assert.equal(check(src,other),src);
});

test('仅修改有前文、复听和同值同单位支持的字段名',()=>{
  const previous='请求超时为 12 秒。';
  const src='同室间隔设为 720 毫秒。', correct='重试间隔设为 720 毫秒。';
  const evidence={previous,candidate:src,heard:src,context:previous+correct};
  assert.equal(contextReason(previous,src,src),'retry');
  assert.equal(arbitrateSpeech(src,evidence)?.text,correct);
  const attempt=(props,format)=>arbitrateSpeech(src,{...evidence,...props},format)?.decision;
  for(const props of [{context:correct},{context:previous+correct.replace('720','72')},
    {context:previous+correct.replace('毫秒','秒')},{candidate:'请勿重试'},{heard:'重试间隔设为 72 毫秒。'},
    {previous:'原文：'},{previous:'本次计时为 12 秒。'}]) assert.notEqual(attempt(props),'retry');
  assert.notEqual(attempt({},{autoFixTypos:false}),'retry');
});

test('次数复听只读取前半句，不卡在尾部版本号，也不把明确的尝试次数改为重试次数',()=>{
  const previous='重试间隔为 80 毫秒。', src='最大的从事次数为七次，版本是 1.4.5。';
  const candidate=src.replace('从事','尝试'), context=previous+'最大的重试次数为 7 次，版本';
  const votes={candidate,heard:candidate,context,previous};
  assert.equal(arbitrateSpeech(src,votes)?.text,src.replace('从事','重试'));
  assert.notEqual(arbitrateSpeech(candidate,votes)?.decision,'retry');
  assert.notEqual(arbitrateSpeech(src,{...votes,context:context+' 4.5.1。'})?.decision,'retry');
});

test('长参数段和数字探针可共用一次短复听，缓存有上界且使用后清零',async()=>{
  const previous='重试间隔为 80 毫秒。', next='最大重视次数为七次，版本是 1.4.5。';
  const expected=previous+'最大重试次数为七次。';
  const ctl=new AbortController(), context=createContextReview();
  let buffer;
  const decode=Object.assign(async pcm=>{buffer=pcm;return expected;},{busy:()=>false});
  function unit(text,seconds) {
    const src=contextSource({decode},ctl.signal);
    src.push(new Float32Array(seconds*16000).fill(1));
    return {contextSource:src,review:{deadline:performance.now()+5200,missedPreview:true},numericCheck:()=>'1.4.5',
      acousticCheck:()=>text};
  }
  try {
    await context.check(1,unit(previous,6),previous,previous);
    assert.equal((await context.check(2,unit(next,7),next,next)).contextReplay,expected);
    assert.equal(buffer.length,9*16000);
    assert.ok(buffer.every(n=>!n));
    assert.deepEqual(await context.check(3,unit(next,9),next,next),{});
  } finally {context.stop();}
  const sample={pcm:Buffer.alloc(13000*32,8),segments:[
    {frame:1,start:0,end:6000,phone:previous},{frame:2,start:6000,end:13000,phone:next}]};
  const rows=[{frame:2,text:next}];
  await supplementContexts(sample,rows,{busy:()=>false,decode},ctl.signal);
  assert.equal(rows[0].context,expected);
  assert.equal(buffer.length,9000*32);
  assert.ok(buffer.every(n=>!n));
  assert.ok(sample.pcm.every(n=>n===8));
});

const part=(text,start,props={})=>({text,raw:text,heard:text,outcome:'success',audioStartMs:start,
  audioEndMs:start+4000,log:{boundary:'pause',gap:720},...props});
const initial='另外，我们希望能够进一步提升电脑端操作的体验。';
const later='另外，我们希望进一步提升电脑端的操作体验。';
test('两个独立片段的口误重说只保留完整表达，支持轻微结巴、换行和恢复',()=>{
  for (const line of [later,later.replace('希望','希望进能够')]) {
    const repair=adjacentRepair(part(initial,0),part(line,5000,{raw:line.replace('进能','尽能')}));
    const expected=line.replace('进能','能');
    assert.equal(repair?.kind,'restart');
    assert.equal(repair.replacement,expected);
    const row={};
    assert.equal(finishPhoneText(initial+'\n'+line,[{left:initial,right:line,repair,row}]),expected);
    assert.equal(row.join,'restart');
  }
  for(const props of [{heard:''},{outcome:'timeout'},{audioStartMs:3500},{log:{gap:9000}},
    {raw:'不要'+later},{raw:later.replace('电脑','平板')}])
    assert.notEqual(adjacentRepair(part(initial,0),part(later,5000,props))?.kind,'restart');
  for (const changed of [initial,later.replace('电脑','桌面'),later+'另外再做。',later.replace('。','？')])
    assert.notEqual(adjacentRepair(part(initial,0),part(changed,5000))?.kind,'restart');
  assert.equal(adjacentRepair(part(initial,0),part(later,5000,{raw:later.replace('希望','希望尽能够')}))?.replacement,
    later.replace('希望','希望能够'));
  for(const opts of [{autoClean:false},{autoFixTypos:false},{autoPunctuation:false}])
    assert.notEqual(adjacentRepair(part(initial,0),part(later,5000),opts)?.kind,'restart');
});

test('只在工具或语言之后清理技术动词的开头叠字',()=>{
  assert.equal(contextualDraft('采用 Rust 编编写，使用 Maven 构构建。'),'采用 Rust 编写，使用 Maven 构建。');
  for (const keep of ['让主编编写说明。','原文是使用 Rust 编编写。','“采用 Rust 编编写”'])
    assert.equal(contextualDraft(keep),keep);
  const text='使用 Java 开开发。';
  assert.equal(contextualDraft(text,{autoClean:false}),text);
});

test('补全口误片段不会改变指令、否定含义、数字及作用范围',()=>{
  const src='请不要删除其中任何。', full='请不要删除其中列出的任何文件。';
  const restart=(a,b)=>adjacentRepair(part(a,0),part(b,5000))?.replacement;
  assert.equal(restart(src,full),full);
  for (const other of [full.replace('不要',''),full.replace('删除','运行'),full.replace('其中','这里'),
    full.replace('任何','所有'),full.replace('文件','三个文件')]) assert.equal(restart(src,other),undefined);
  assert.equal(restart('请不要删除其中任何文件。',full),undefined);
  assert.equal(restart('这段样本用于评估网络响应。','评估网络平均响应时间。'),'这段样本用于评估网络平均响应时间。');
  assert.equal(restart('这段样本用于评估网络响应。','评估内存占用。'),undefined);
  assert.equal(restart('这段样本用于评估网络响应。','评估网络上传时间。'),undefined);
  const text='继续自前面已经保存的内容。即使连接很慢。程序也应该响应。';
  assert.equal(contextualDraft(text),'继续前面已经保存的内容。即使连接很慢，程序也应该响应。');
  assert.equal(contextualDraft(text,{autoClean:false}),text);
});

const proof={frame:2,reason:'tail',detail:'pauseVoice',confirmed:true,anchors:3,
  gap:6000,windows:4,min:5,max:68,backgroundMatch:560};
test('强近讲过滤末尾背景需要两段停顿佐证，主讲人短答和禁止指令受保护',()=>{
  const omit=(raw,heard=raw,delta={},prev='到这里就讲完了。')=>isolatedTail(
    {raw,text:raw,heard,outcome:'success'},{...proof,...delta},prev);
  const side='接着来看画面。';
  assert.ok(omit(side));
  for (const delta of [{confirmed:false},{anchors:1},{windows:3},{gap:2000},{backgroundMatch:480},{max:270}])
    assert.equal(omit(side,side,delta),false);
  for (const s of ['请关闭提示。','不要删掉内容。','输入 753。','确认继续。','还有个问题。','不能修改了画面显示的是。'])
    assert.equal(omit(s),false);
  assert.equal(omit(side,'取消上传。'),false);
  assert.equal(omit(side,side,{},'还有吗？'),false);
  const clipped='不能讲了画面显示的是。', check='那么画面显示的。';
  assert.ok(omit(clipped,check));
  assert.equal(omit(clipped,clipped),false);
  assert.equal(omit(clipped,check,{anchors:2}),false);
  assert.equal(omit(clipped,'接着说话。'),false);
});

test('只有录音最后一段才能用停顿声纹过滤，须可恢复原文且未手动编辑',async()=>{
  for(const mode of ['tail','return','disable','edit','noRestore']) {
    const texts=['先到这里。','接着来看画面。',...(mode==='return'?['我再补充一些。']:[])];
    const android={async listenLocal(opts,emit) {
      texts.forEach((text,i)=>emit({type:'final',frame:i+1,gap:6000,text}));
      return {speakerLog:[{...proof}],filteredFrames:[]};
    }};
    const messages=[];
    await listenOnPhone(android,{mode:'fast',speakerCheck:true,speakerFilter:mode!=='disable'},
      {controller:new AbortController(),timing:{},manualEdited:mode==='edit',deliveryMode:'whole',
        canRestore:()=>mode!=='noRestore'},{},event=>messages.push(event));
    assert.match(messages.at(-1).original,/接着来看画面/);
    assert.deepEqual(messages.at(-1).omit,mode==='tail'?[2]:[],mode);
  }
});
