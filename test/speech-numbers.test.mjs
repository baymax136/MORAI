import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewNumbers, numberProbePlan, finalNumberChoices } from '../public/speech-numbers.js';
import { checkTranscriptRevision, polishTranscript, repairPauseText, formatPhoneParagraphs } from '../public/speech-format.js';
import { collectUtterances } from '../lib/speech-refine.mjs';
import { compareSpeechTest } from '../lib/speech-test.mjs';

test('超范围端口保留原文，有重复音节时优先建议压缩，另列实际听到的合法值',()=>{
  const text='主机的端口设置为 310090。';
  const result=reviewNumbers(text,{computer:'主机的端口设置为 31009。',heard:'主机的端口设置为三一零零九零'});
  assert.equal(result.text,text);
  assert.deepEqual(result.choices[0].candidates,['31090','31009']);
  assert.equal(numberProbePlan(text,'').kind,'port');
  for(const value of ['0','65535','20000','8080','10001']) {
    const line='使用端口号 '+value+'。';
    assert.deepEqual(reviewNumbers(line).choices,[]);
    assert.equal(numberProbePlan(line,line),undefined);
  }
  assert.deepEqual(reviewNumbers('端口为 65536。').choices[0].candidates,[]);
  assert.deepEqual(reviewNumbers('端口设置为 990099。').choices[0].candidates,[]);
  assert.equal(reviewNumbers('端口设置为 8080。',{heard:'端口号 8088。'}).text,'端口设置为 8080。');
});

test('只根据独立识别佐证修复损坏的版本号尾音，合法重号不截断',()=>{
  const malformed='软件版本是 3.1.2 漏二六。';
  const evidence={heard:'版本是三点一点二六二六。',probe:'版本是 3.1.26。'};
  assert.equal(reviewNumbers(malformed,evidence).text,'软件版本是 3.1.26。');
  assert.equal(reviewNumbers('版本为 1.0.1 陆。',{heard:'版本为 1.0.16。',probe:'版本为一点零点一六。'}).text,'版本为 1.0.16。');
  assert.equal(reviewNumbers(malformed,{computer:'版本是 3.1.2626。'}).text,malformed);
  assert.equal(reviewNumbers(malformed,{...evidence,probe:'版本是 3.1.23。'}).text,malformed);
  for(const key of ['autoFixTypos','normalizeNumbers','autoClean']) assert.equal(reviewNumbers(malformed,evidence,{[key]:false}).text,malformed);
  for(const text of ['版本为 3.1.2626。','版本是 1.0.0101。','版本是 1.0.0000。','不要使用'+malformed,'“'+malformed+'”','如果'+malformed,'保留原文'+malformed]) {
    assert.equal(reviewNumbers(text,evidence).text,text);
  }
  assert.equal(numberProbePlan('版本 1.0.0000。','版本 1.0.0000。'),undefined);
  assert.equal(numberProbePlan(malformed,evidence.heard).kind,'version');
});

test('候选数字不得错投其他段、代码或不同单位，报告只提取差异',()=>{
  const text='端口为 8080。连接超时为 15 秒。';
  const {choices}=reviewNumbers(text,{heard:'端口为 8088。连接超时为 15 毫秒。'});
  assert.equal(choices.length,1);
  assert.equal(finalNumberChoices(text+text,choices).length,0);
  assert.equal(finalNumberChoices('端口为 8100。',choices).length,0);
  assert.equal(finalNumberChoices('例如“端口为 8080”。',choices).length,0);
  assert.equal(finalNumberChoices('\x60端口为 8080。\x60',choices).length,0);
  assert.equal(reviewNumbers('金额是 120 元。',{heard:'金额是 1200 元。'}).text,'金额是 120 元。');
  assert.deepEqual(finalNumberChoices('第一句。\n'+text,choices)[0].candidates,['8088']);
  const r=compareSpeechTest({segments:[{frame:1,start:1,end:1000,phone:text,accepted:text}]},
    [{frame:1,text:'端口为 8088。连接超时为 15 秒。'},{frame:0,start:1000,end:2000,text:'背景声音'}]);
  assert.deepEqual(r.summary,{total:1,different:1,numbers:[1],missing:0,gaps:1});
});

test('技术名称须同位置、相同语境、独立识别相符，不影响真实库名和指令',()=>{
  for(const [bad,good] of [['同时支持 web soircle 建立实时连接。','同时支持 WebSocket 建立实时连接。'],
    ['使用 type scripe 和 JavaScript 编写。','使用 TypeScript 和 JavaScript 编写。']]) {
    assert.equal(checkTranscriptRevision(bad,good),good);
    assert.notEqual(checkTranscriptRevision(bad,good,{autoFixTypos:false}),good);
    assert.notEqual(checkTranscriptRevision(bad,'不要'+good),'不要'+good);
  }
  assert.notEqual(checkTranscriptRevision('支持 WebSQL 建立连接。','支持 WebSocket 建立连接。'),'支持 WebSocket 建立连接。');
});

test('不完整的重启语句可整理，保留逐字、自然重复和完整的新话题',()=>{
  assert.equal(polishTranscript('一个非常有非常复杂的需求。'),'一个非常复杂的需求。');
  assert.equal(repairPauseText('重新重试间隔为 350 毫秒。'),'重试间隔为 350 毫秒。');
  assert.equal(repairPauseText('连接超时 10 秒，间隔重复间隔设置为 100 毫秒，最大重试次数为五次。'),
    '连接超时 10 秒，重试间隔设置为 100 毫秒，最大重试次数为五次。');
  assert.equal(repairPauseText('原文是非常有非常复杂。'),'原文是非常有非常复杂。');
  const line='本次需求的说明已经完整记录下来，后续应该继续保持原有的表达习惯，并且自然地衔接后面的文字。我希望即使周围有人聊天也可以使用手机。';
  assert.match(formatPhoneParagraphs(line),/文字。\n我希望/);
  assert.equal(formatPhoneParagraphs(line,{autoFormat:false}),line);
});

test('长句只复用静音确认过的前半段，独立提交仍包含完整录音，尾部失败不接受前缀',async()=>{
  for (const tail of [true,false]) {
    let calls=0,submitted;
    const review={};
    const pass=collectUtterances(async samples=>{
      if(++calls===1) return '之前这一部分内容已经说完。';
      assert.ok(samples.length<3*16000);
      return tail?'继续后面的内容。':'';
    },(_,words,audio)=>{submitted=[words.join(''),audio.length];},{phone:true,idle:()=>true,review});
    pass.push(new Float32Array(7*16000).fill(.1));
    pass.push(new Float32Array(5120),320);
    pass.prepare(320);
    pass.push(new Float32Array(2*16000).fill(.1),0);
    pass.commit(true);
    const result=await pass.finish();
    assert.equal(calls,2);
    if(tail) {
      assert.deepEqual(submitted,['之前这一部分内容已经说完。继续后面的内容。',9*16000+5120]);
      assert.equal(review.prefixes,1);
    } else {
      assert.equal(submitted,undefined);
      assert.equal(result,null);
    }
  }
});
