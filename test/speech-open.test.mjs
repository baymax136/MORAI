import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptDictation, foregroundRanges, prepareDictation, restoreAddress, supportedVersions } from '../lib/speech-open.mjs';
import { editorBatches, jointBatches, openGroups, openReplay } from '../tools/speech/open-replay.mjs';

function tone(ms, amplitude) {
  const data = Buffer.alloc(ms * 32);
  for (let i = 0; i < data.length; i += 2) data.writeInt16LE(amplitude, i);
  return data;
}

test('近讲分段保留首尾缓冲和短停顿，忽略较远的连续尾音', () => {
  const pcm = Buffer.concat([tone(1300, 90), tone(2000, 3200), tone(280, 90),
    tone(830, 3200), tone(940, 100), tone(1800, 3100), tone(5900, 100)]);
  const original = Buffer.from(pcm);
  const ranges = foregroundRanges(pcm);
  assert.equal(ranges.length, 2);
  assert.ok(ranges[0][0] < 1300 && ranges[0][1] > 4410);
  assert.ok(ranges[1][0] < 5350 && ranges[1][1] > 7150 && ranges[1][1] < 8000);
  assert.deepEqual(pcm, original);
});

test('低音量和连续说话不丢样本，长句切分不重叠', () => {
  for (const level of [0, 45, 12000]) {
    const ranges = foregroundRanges(tone(43007, level));
    let end = 0;
    for (const [start, stop] of ranges) {
      assert.equal(start, end);
      assert.ok(stop > start && stop - start <= 18000);
      end = stop;
    }
    assert.equal(end, 43007);
  }
  assert.deepEqual(foregroundRanges(Buffer.alloc(0)), []);
  assert.throws(() => foregroundRanges(Buffer.alloc(3)));
});

test('对照通道只用录音和时间戳，不读手机稿', () => {
  const sample = {pcm:tone(23000, 100),segments:[{start:200,end:1800,
    get phone(){throw Error('手机识别不属于测试输入');}}]};
  const groups = openGroups(sample, ['near','phone','full']);
  assert.deepEqual(groups.phone, [[200,1800]]);
  assert.deepEqual(groups.full, [[0,22000],[22000,23000]]);
  assert.ok(groups.near.length > 1);
  assert.throws(() => openGroups(sample,['unknown']));
});

test('只接受对得上原片段的修改，保留数字、方向和否定', () => {
  const parts = ['这次会议将在下午开始','端口设置为 8142','请不要删除本地文件','请把蓝色改成绿色'];
  const result = acceptDictation(parts, '这次会议将在下午开始。\n端口设置为 8143\n请删除本地文件\n请把绿色改成蓝色');
  assert.deepEqual(result.parts, ['这次会议将在下午开始。',...parts.slice(1)]);
  assert.equal(result.rejected, 3);
  assert.deepEqual(acceptDictation(parts, '').parts, parts);
  assert.deepEqual(acceptDictation(parts, '<think>建议</think>').parts, parts);
  assert.deepEqual(acceptDictation(['项目将在下午开始'], '现在我要修改工作计划').parts, ['项目将在下午开始']);
});

test('整理模型把多行合为一段时可以按唯一边界恢复，无法对齐的部分保留原稿', () => {
  const input = ['今天准备进行新一轮录音','希望系统完整保留输入','不要自动发送消息'];
  const reply = acceptDictation(input, '今天准备进行新一轮录音，希望系统完整保留输入。不要自动发送消息。');
  assert.deepEqual(reply.parts, ['今天准备进行新一轮录音，','希望系统完整保留输入。','不要自动发送消息。']);
  const repeated = ['明天我们继续讨论','明天我们继续讨论','明天我们继续讨论'];
  assert.deepEqual(acceptDictation(repeated,'明天我们继续讨论。').parts, repeated);
});

test('本地整理请求有长度上限，跳过空白和过长片段且索引不漂移', () => {
  const batches = editorBatches(['甲','乙','','丙','丁'.repeat(801),'戊'.repeat(799),'己']);
  assert.deepEqual(batches.map(b => b.start), [0,3,5,6]);
  assert.ok(batches.every(b => b.parts.join('\n').length <= 800));
  assert.equal(prepareDictation(['延迟调整为三十毫秒'])[0].replace(/\s/g,''),'延迟调整为30毫秒');
});

test('在启动进程前拒绝清单外的识别和整理模型', async () => {
  await assert.rejects(openReplay({},['--root=.','--asr=../model']), /清单/);
  await assert.rejects(openReplay({},['--root=.','--editors=external']), /清单/);
});

test('只有两路复听一致且数字序列相同才能恢复版本号小数点', () => {
  const base = ['工具版本是 1721，端口 7878'];
  const peer = ['工具版本是 1.7.21'];
  assert.deepEqual(supportedVersions(base, peer, peer), ['工具版本是 1.7.21，端口 7878']);
  for (const conflict of [['工具版本是 17.2.1'], ['工具版本是 1.7.22'], [''], []])
    assert.deepEqual(supportedVersions(base, peer, conflict), base);
  for (const text of ['地址是 1721','工具版本是 1722','工具版本是 17.21','不要改版本是 1721 的标签',
    '版本是 1721 或版本是 1722','版本是 1721a']) {
    assert.deepEqual(supportedVersions([text], peer, peer), [text]);
  }
});

test('称谓只有三路一致才恢复，含引述或混用时保留原句', () => {
  const sources = [['你说你想好了'],['你说你想好了。'],['你说你想好啦']];
  assert.equal(restoreAddress('您说您想好了。',sources),'你说你想好了。');
  assert.equal(restoreAddress('“您说您想好了。”',sources),'“您说您想好了。”');
  assert.equal(restoreAddress('你说您想好了。',sources),'你说您想好了。');
  assert.equal(restoreAddress('您说您想好了。',[...sources.slice(0,2),['您说您想好了']]),'您说您想好了。');
});

test('三路批次按相同片段分割，过长单段跳过，禁止拿一个模型重复投票', async () => {
  const texts = ['这是一句。','甲'.repeat(900),'第二句。'];
  const batches = jointBatches([texts,texts,texts]);
  assert.equal(batches.length, 3);
  assert.equal(batches[1].draft, undefined);
  assert.equal(batches[2].draft, 'A:\n第二句。\n\nB:\n第二句。\n\nC:\n第二句。');
  assert.throws(() => jointBatches([texts,[],texts]), /相同/);
  await assert.rejects(openReplay({},['--root=.','--joint','--asr=large-modified,ow-zho,ow-cmn']), /三路/);
});

