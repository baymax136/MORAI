import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import { coverage, score } from '../tools/speech/polish/replay.mjs';
import { fixtures } from '../tools/speech/polish/synthesize.mjs';

test('评测题在训练前固定，三组文本不重复，合成音频有独立提示词', () => {
  const {cases} = fixtures();
  const body = readFileSync(new URL('../tools/speech/polish/holdout.json',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  assert.equal(createHash('sha256').update(body).digest('hex'),
    'b307ff778ded824dec428017da4d99f8e2d95873f6553cccf7c6388baccc72fd');
  const held = JSON.parse(body);
  assert.deepEqual(Object.values(cases).map(group=>group.length),[16,14,16,14,16]);
  assert.deepEqual(Object.values(held).map(group=>group.length),[10,10,10,10]);
  const inputs = [...Object.values(cases),...Object.values(held)].flat().map(([text,gold])=>{
    assert.ok(text.trim() && (gold === null || gold.trim()));
    return text.replace(/[\s\p{P}]/gu,'');
  });
  assert.equal(new Set(inputs).size,116);
});

test('整轨复测不能丢掉任何一个开头、停顿或尾部采样', () => {
  const gaps = [{start:320, end:19600}, {start:22000, end:34000}, {start:35000, end:46000}];
  for (const ms of [32, 23000, 23001, 47000, 145280]) {
    const ranges = coverage(ms*16, gaps.filter(g=>g.end<=ms));
    let head = 0;
    for (const [a,b] of ranges) {
      assert.equal(a, head);
      assert.ok(Number.isInteger(b) && b > a && b-a < 30*16000);
      head = b;
    }
    assert.equal(head, ms*16);
  }
});

test('成稿评分保留版本号、百分号、数字顺序及额外技术词', () => {
  const ref = 'Rust 版 5.0.3，增幅 14%，等待 6 秒。';
  const good = score(ref, 'rust 版5.0.3。增幅14%，等待6秒！');
  assert.equal(good.match,100);
  assert.equal(good.values.inOrder,true);
  const bad = score(ref, 'Rust 版5.03，增幅14，等待6秒，Rust。');
  assert.equal(bad.values.hit,1);
  assert.equal(bad.values.extra,2);
  assert.equal(bad.terms.extra,1);
  assert.equal(bad.values.inOrder,false);
  assert.ok(bad.match<100);
  const reverse = score(ref,'Rust 版5.0.3，等待6秒，增幅14%。');
  assert.equal(reverse.values.hit,3);
  assert.equal(reverse.values.inOrder,false);
  assert.equal(score('重放六次','重放6次。').match,100);
});

test('术语命中同时记录重复与漏项，字面相似不能代替匹配', () => {
  const result = score('SQLite，GitHub，GitHub。','SQL，GitHub，Redis。');
  assert.deepEqual(result.terms, {hit:1,expected:3,extra:1,inOrder:false});
});
