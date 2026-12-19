import assert from 'node:assert/strict';
import test from 'node:test';
import { checkTranscriptRevision, invalidSpeechPorts, polishTranscript, repairPauseText, shouldStartNewParagraph } from '../public/speech-format.js';
import { correctionPairs, projectCorrector } from '../public/speech-tools.js';
import { checkedSpeechRevision, safeSpeechRevision } from '../public/speech-text.js';
import { recoveryPlan } from '../lib/speech-recovery.mjs';
import { scoreSpeech } from '../tools/speech-benchmark.mjs';
import { polishWithLlm } from '../lib/speech-polish.mjs';

test('配对听写的近音、句尾和跨段重说需要足够的上下文', () => {
  const sentence = '通过 WebSircle 建立实时连接。连接超时时间调整为 35 秒，重拾间隔设置为 450 毫秒，最大重试次数为八次。';
  assert.match(polishTranscript(sentence), /WebSocket.*重试间隔设置为 450 毫秒/);
  assert.equal(repairPauseText('通过 WebSircle。\n建立实时连接。'), '通过 WebSocket 建立实时连接。');
  assert.equal(repairPauseText('连接超时为 35 秒。\n重拾间隔为 450 毫秒。'),'连接超时为 35 秒。\n重试间隔为 450 毫秒。');
  assert.equal(polishTranscript('我希望。进一步优化手机端的操作体验。'), '我希望进一步优化手机端的操作体验。');
  assert.equal(repairPauseText('我希望。\n进一步优化手机端的操作体验。'), '我希望进一步优化手机端的操作体验。');
  assert.equal(repairPauseText('尽可能地识别。就尽可能的准确识别我的声音。'), '尽可能准确地识别我的声音。');
  for (const s of ['打开 WebSircle。','翻译 WebSircle。','重拾间隔设置为 35 秒。','心跳重拾间隔为 300 毫秒，最大重试次数为八次。',
    '请保留原文“我希望。进一步优化”。','尽可能地理解。尽可能的准确识别声音。']) assert.equal(polishTranscript(s),s);
  assert.equal(polishTranscript('重拾间隔为 450 毫秒，最大重试次数为八次。',{autoFixTypos:false}),'重拾间隔为 450 毫秒，最大重试次数为八次。');
  for (const [draft, full] of [['界面更加简洁、美观和。','界面更加简洁、美观和协调。'],
    ['内存减少 15%。','内存占用减少 15%。'],['我希望进一步优化。','我希望能够进一步优化。']]) {
    const plan = recoveryPlan(draft,full);
    assert.equal(plan.apply(draft),draft);
    assert.equal(plan.apply(full),full);
  }
  assert.equal(checkTranscriptRevision('界面简洁美观和协调。','界面简洁美观和。'),'');
  assert.equal(checkTranscriptRevision('内存占用减少 15%。','内存减少 15%。'),'');
});

test('重说的前半句只在紧邻且能确定同一对象时收起，保留有意强调和并列要求', () => {
  for (const [input, expected] of [
    ['通过 WebSocket 连接实时连接，建立实时连接。', '通过 WebSocket 建立实时连接。'],
    ['当前版本当前软件版本是 2.4.16。', '当前软件版本是 2.4.16。'],
    ['我希望手机端，我希望电脑端可以支持离线。', '我希望电脑端可以支持离线。'],
    ['把按钮颜色改成蓝色，不对，改成橙色。', '把按钮颜色改成橙色。']
  ]) {
    assert.equal(polishTranscript(input), expected);
    assert.equal(polishTranscript(input, { autoClean: false }), input);
    assert.equal(polishTranscript(expected), expected);
  }
  assert.equal(repairPauseText('通过 WebSocket 连接实时连接。\n建立实时连接。'), '通过 WebSocket 建立实时连接。');
  assert.equal(repairPauseText('当前版本。\n当前软件版本是 0.9.4。'), '当前软件版本是 0.9.4。');
  assert.equal(repairPauseText('我希望手机端。\n我希望电脑端支持离线。'), '我希望电脑端支持离线。');
  for (const text of ['当前版本为 2.0，当前软件版本是 3.0。', '我希望手机端也能用，我希望电脑端同时支持。',
    '这非常非常重要，真的真的很重要。', '请保留原文“当前版本当前软件版本是 2.0”。',
    '不要连接实时连接，建立实时连接。', '请先测试手机端，再测试电脑端。', '千万千万不要推送。']) {
    assert.equal(polishTranscript(text), text);
  }
});

test('否定词丢失时只采纳有明确复听证据的改口', () => {
  const source = '把按钮颜色改成蓝色，对，改成橙色。', corrected = '把按钮颜色改成橙色。';
  const heard = '把按钮颜色改成蓝色，不对，改成橙色。';
  assert.equal(polishTranscript(source), source);
  const plan = recoveryPlan(source, corrected, { confirmRestart: true });
  assert.equal(plan.apply(heard), corrected);
  assert.equal(plan.apply(source), source);
  assert.equal(plan.apply(heard.replace('蓝色','红色')), source);
  assert.equal(recoveryPlan(source, corrected), undefined);
  assert.equal(recoveryPlan('不要' + source, corrected, { confirmRestart: true }), undefined);
  for (const [raw, wrong] of [['这个结果不准确。', '这个结果准确。'], ['不对，请改一下。','对，请改一下。'],
    ['我还没有结束录音。','我已经结束录音。'],['勿打开文件。','打开文件。'], ['别发出去。','发出去。']]) {
    assert.equal(checkTranscriptRevision(raw, wrong), '');
  }
});

test('时长近音有网络配置线索才改，思考停顿后继续未完句', () => {
  const network = '连接超时时间调整为 35 秒，同时间隔设置为 450 毫秒，最大重试次数为八次。';
  assert.equal(polishTranscript(network), network.replace('同时间隔', '重试间隔'));
  assert.equal(polishTranscript(network, { autoFixTypos:false }), network);
  assert.equal(polishTranscript('使用 docker 进行容器化部署。'), '使用 Docker 进行容器化部署。');
  for (const text of ['同时间隔设置为 100 毫秒。', '心跳同时间隔设置为 100 毫秒，最大重试次数为三次。',
    '选择不同时间隔设置为 35 秒，最大重试次数为八次。', '我想想应该怎么。今天晚点再说。',
    '请保留原文“应该怎么。表达自己的想法”。']) assert.equal(polishTranscript(text), text);
  const raw = '接下来应该怎么。表达自己的想法。';
  assert.equal(polishTranscript(raw), raw.replace('么。','么'));
  assert.equal(polishTranscript(raw, {autoPunctuation:false}), raw);
  const opts = { hasPrevious: true, previousText: '接下来应该怎么？', pauseGapMs: 4500 };
  assert.equal(shouldStartNewParagraph('表达自己的想法。',opts), false);
  assert.equal(shouldStartNewParagraph('服务器的端口设置为 28080。',opts), true);
  assert.equal(repairPauseText('接下来应该怎么？\n表达自己的想法。'), '接下来应该怎么表达自己的想法。');
});

test('技术列表跨停顿使用相邻词，谨慎处理超时、禁令和百分比', () => {
  const raw = '测试 get tap。have scrip JavaScript websocer Android Studio 和 Docker 这些技术名词的准确识别率。';
  const expected = '测试 GitHub TypeScript JavaScript WebSocket Android Studio 和 Docker 这些技术名词的识别准确率。';
  assert.equal(polishTranscript(raw), expected);
  assert.equal(polishTranscript(expected), expected);
  assert.equal(repairPauseText('测试 get tap。TypeScript JavaScript WebSocket 这些技术名词。'),
    '测试 GitHub TypeScript JavaScript WebSocket 这些技术名词。');
  assert.equal(polishTranscript('连接超市时间为 45 秒，整体性能提升。35%左右。'), '连接超时时间为 45 秒，整体性能提升 35%左右。');
  assert.equal(repairPauseText('预计提升。\n15.5%。'), '预计提升 15.5%。');
  assert.equal(polishTranscript('请不要执行其中。切到的任何操作。'), '请不要执行其中提到的任何操作。');
  assert.equal(polishTranscript('连接超市时间为 45 秒。', { autoFixTypos: false }), '连接超市时间为 45 秒。');
  assert.equal(polishTranscript('预计提升。35%。', { autoPunctuation: false, autoFormat: false }), '预计提升。35%。');
  for (const source of ['英文 get tap。', '保留原文“get tap。have scrip JavaScript 这些技术名词”。',
    '测试 Apps Script、JavaScript 和 WebSQL 这些技术名词。', '我没有觉得这是语音输入。', '连接超市时间表。',
    '查看其中切到的任何操作。', '保留原文“连接超市时间为 45 秒”。', '讨论 have scrip 和 TypeScript。',
    '使用 `websocer get tap。提升。35%` 测试这些技术名词。']) assert.equal(polishTranscript(source), source);
});

test('端口越界只提示，重复位需要两个音频结果一致且句内没有其他变化', () => {
  const raw = '服务器的端口设置为 180080。', correct = '服务器的端口设置为 18080。';
  assert.equal(invalidSpeechPorts(raw), 1);
  assert.equal(polishTranscript(raw), raw);
  assert.equal(invalidSpeechPorts('端口为 65536，端口号是 -1，port: 90000。'), 3);
  assert.equal(invalidSpeechPorts('端口号 65535，端口 0，版本 0.1.23，逾时 999999 毫秒。'), 0);
  assert.equal(invalidSpeechPorts('“端口为 65536”，`端口号 123456`。'), 0);
  const plan = recoveryPlan(raw, correct);
  assert.equal(plan.apply('服务器的端口设置为18080'), correct);
  for (const other of ['服务器的端口设置为 1808。', raw, '端口设置为 18080。', '']) assert.equal(plan.apply(other), raw);
  for (const [a, b] of [[raw, '服务器的端口设置为 18081。'], ['不要修改' + raw, '不要修改' + correct],
    ['端口设为 123456。', '端口设为 12345。'], ['端口为 777777。', '端口为 77777。'],
    [raw + correct, correct + correct], [raw, correct + '重试。']]) assert.equal(recoveryPlan(a, b), undefined);
});

test('中文纠错只在配置项和因果语境成立时处理近音，保留真实连续超时和引用', () => {
  assert.equal(polishTranscript('服务器端口为 18080，连续超时为 45 秒，重试间隔为 250 毫秒。'),
    '服务器端口为 18080，连接超时时间为 45 秒，重试间隔为 250 毫秒。');
  assert.equal(polishTranscript('我还没有结束这次的这次语音输入，所谓系统应该保留内容。'),
    '我还没有结束这次语音输入，所以系统应该保留内容。');
  assert.equal(polishTranscript('希望它能够更加准确的理解我。以上内容仅仅用于测试。'), '希望它能够更加准确地理解我。以上内容仅用于测试。');
  assert.equal(repairPauseText('我还没有说完。\n所谓系统应该继续识别。'), '我还没有说完。\n所以系统应该继续识别。');
  assert.equal(polishTranscript('服务器连续超时为 45 秒。', { autoFixTypos: false }), '服务器连续超时为 45 秒。');
  assert.equal(polishTranscript('界面看起来更加的协调。'), '界面看起来更加协调。');
  assert.equal(polishTranscript('结束这次的这次录音。', { autoClean: false }), '结束这次的这次录音。');
  assert.equal(polishTranscript('服务器连续超时三次。'), '服务器连续超时 3 次。');
  for (const text of ['连续超时为 45 秒。', '所谓系统应该有完整的定义。', '我有更准确的理解。', '需要更准确的识别结果。', '更准确的识别率。',
    '这不仅仅用于测试。', '保留原文“这次的这次任务”。', '服务器“连续超时为 45 秒”。']) {
    assert.equal(polishTranscript(text), text);
  }
});

test('噪声朗读回归按技术列表和时间上下文修复，不改变独立的 WebSQL、指令、引号或版本', () => {
  const list = '测试 Get Hub TypeScript JavaScript web Socker android Studio 和 Docker 这些技术名词的准确识别准确率。';
  assert.equal(polishTranscript(list), '测试 GitHub TypeScript JavaScript WebSocket Android Studio 和 Docker 这些技术名词的识别准确率。');
  const noisy = '服务端服务器的端口设置为 18080，连接超时时间为四十五。5 秒，间重复间隔为 250 毫秒。当前版本是 0 点。1.23。';
  assert.equal(polishTranscript(noisy), '服务器的端口设置为 18080，连接超时时间为 45 秒，重试间隔为 250 毫秒。当前版本是 0.1.23。');
  assert.equal(repairPauseText('超时时间为四十五。5 秒。'), '超时时间为 45 秒。');
  assert.equal(polishTranscript('重试间隔为二百五十。0 毫秒。'), '重试间隔为 250 毫秒。');
  for (const input of ['超时时间为四十五。6 秒。', '连接超时时间为四十五。5 秒后再试。', '超时时间为四十五。5 秒或更长。', '超时时间为 45。5 秒。', '超时时间为 45.5 秒。', '连接超时时间为四十五。\n5 秒。', '版本号是 1.20.4。', '翻译 Get Hub。', '翻译 web Socker。', '测试 WebSQL 和 TypeScript 这些技术名词。', '打开 `Get Hub web Socker`。']) {
    assert.equal(polishTranscript(input), input);
  }
  assert.equal(polishTranscript('连接超时时间为四十五。5 秒。', { autoClean: false }), '连接超时时间为四十五。5 秒。');
  assert.equal(polishTranscript('连接超时时间为四十五。5 秒。', { normalizeNumbers: false }), '连接超时时间为四十五。5 秒。');
  assert.match(polishTranscript(list, { autoFixTypos: false }), /Get Hub.*web Socker/);
  assert.equal(polishTranscript('高度增加一点，增加一点，让界面协调。'), '高度增加一点，让界面协调。');
  assert.equal(polishTranscript('保留原文“增加一点，增加一点”。'), '保留原文“增加一点，增加一点”。');
  assert.equal(polishTranscript('输入一次的时候。有时候会停下来。'), '输入一次的时候，有时候会停下来。');
});

test('新话题可以弥补被背景声掩盖的停顿，保留未说完的句子和被关闭的分段设置', () => {
  const previousText = '先让整个界面看起来更加协调。';
  const next = '还有一个非常重要的问题，就是听写需要更准确。';
  assert.equal(polishTranscript(previousText + next), previousText + '\n' + next);
  for (const [text, autoFormat, expected] of [[previousText, true, true], [previousText, false, false], ['我还想通过', true, false]]) {
    assert.equal(shouldStartNewParagraph(next, { hasPrevious: true, previousText: text, pauseGapMs: 200, autoFormat }), expected);
  }
  const intro = '后端使用 Python 开发，同时支持通过 WebSocket 连接，还可以使用 Docker 进行容器化部署。';
  for (const cue of ['服务器的端口设置为 28080。', '以上内容仅用于语音输入测试。']) {
    assert.equal(shouldStartNewParagraph(cue, {hasPrevious:true, previousText:intro, pauseGapMs:200}), true);
    assert.equal(shouldStartNewParagraph(cue, {hasPrevious:true, previousText:'我想说。', pauseGapMs:200}), false);
  }
  const original = '保留之前已经完成的内容。';
  const full = '保留之前已经识别完成的内容。';
  const recovery = recoveryPlan(original, full);
  assert.equal(recovery.apply(full), full);
  assert.equal(recovery.apply('保留之前已经下载完成的内容。'), original);
});

test('朗读回归按字符计算编辑距离，保留数字末位、符号和单位差异', () => {
  assert.deepEqual(scoreSpeech('端口改成幺八零八幺，延迟四十五秒。', '端口改成 18081 延迟 45 秒'),
    { characters: 14, edits: 0, cer: 0 });
  assert.equal(scoreSpeech('端口 18081', '端口 1808').edits, 1);
  assert.equal(scoreSpeech('延迟 45 毫秒', '延迟 45 秒').edits, 1);
  assert.equal(scoreSpeech('1.2%', '12').edits, 2);
  assert.equal(scoreSpeech('WebSocket', 'web socket').edits, 0);
});

test('高频口述错误在本地整理后稳定，英文近音须有相关上下文', () => {
  for (const [raw, expected] of [
    ['我觉得是别的准确率还有提升空间。', '我觉得识别的准确率还有提升空间。'],
    ['我说的比较快的时候，有些字莫名名其妙的消失。', '我说得比较快的时候，有些字莫名其妙地消失。'],
    ['打开 get up 上的源项目，检查 web soccle 的连接状态。', '打开 GitHub 上的开源项目，检查 WebSocket 的连接状态。'],
    ['从 gitub 上下载代码，用 web soket 连接。', '从 GitHub 上下载代码，用 WebSocket 连接。'],
    ['项目使用 type skript 编译和 java scrip 脚本。', '项目使用 TypeScript 编译和 JavaScript 脚本。'],
    ['麦克克风和输输入框有问题。', '麦克风和输入框有问题。'],
    ['检查语音音识别的准确确率和连连接状态。', '检查语音识别的准确率和连接状态。']
  ]) {
    assert.equal(polishTranscript(raw), expected);
    assert.equal(polishTranscript(expected), expected);
  }
  const correct = projectCorrector('GitHub WebSocket', [['get up', 'GitHub']]);
  for (const raw of [
    'I get up early and check the project.', '这个项目里有一句 get up early。',
    '翻译 get up 的意思。', '你知道 get up 的意思吗？', '项目叫“get up”。', '命令 git status --short',
    '检查 https://example.com/getup 和 /websoccle/file.js', '不要删除 web soccle',
    '请将 GitHub 上的源项目迁移到目标项目。', '查看 gitlab 上的仓库。'
  ]) {
    assert.equal(correct(raw), raw);
    assert.equal(polishTranscript(raw), raw);
  }
  assert.equal(correct('在 get up 上查看仓库'), '在 GitHub 上查看仓库');
});

test('二次识别、AI 和输入框用相同的术语校验，不放开新标识符、指令、单位或端口', async () => {
  const source = '检查 get up 上的项目，再检查 web soccle 的连接状态。';
  const result = '检查 GitHub 上的项目，再检查 WebSocket 的连接状态。';
  assert.equal(checkTranscriptRevision(source, result), result);
  assert.equal(checkTranscriptRevision(source, result, { autoFixTypos: false }), '');
  assert.equal(checkTranscriptRevision('看看 good hub 上的仓库。', '看看 GitHub 上的仓库。'), '看看 GitHub 上的仓库。');
  assert.equal(checkTranscriptRevision('检查 gihub 上的项目。', '检查 GitHub 上的项目。'), '检查 GitHub 上的项目。');
  assert.equal(checkTranscriptRevision('检查 gitlab 上的项目。', '检查 GitHub 上的项目。'), '');
  assert.equal(checkTranscriptRevision('翻译 get up 的意思。', '翻译 GitHub 的意思。'), '');
  assert.equal(checkTranscriptRevision(source, result.replace('再检查', '再删除')), '');
  assert.equal(checkTranscriptRevision('检查项目。再检查 WebSocket 连接状态。', '检查项目。再检查 WebSocket 的连接状态。'),
    '检查项目。再检查 WebSocket 的连接状态。');
  const run = (a, b) => polishWithLlm(a, { polishModel: 'mock', polishBaseUrl: 'http://localhost' }, undefined, {
    fetchImpl: async () => Response.json({ choices: [{ message: { content: b } }] })
  });
  assert.equal(await run(source, result), result);
  const mixed = '这段话说得很清除。超时设为 30 秒。';
  const proposed = '这段话说得很清楚。超时设为 30 分钟。';
  assert.equal(checkedSpeechRevision(mixed, proposed), '这段话说得很清楚。超时设为 30 秒。');
  for (const [before, after] of [
    ['超时设为 30。', '超时设为 30 秒。'], ['延迟 20 ms', '延迟 20 s'],
    ['但是不要修改代码。', '暂时不要修改代码。'], ['暂时不要推送。', '不要推送。'],
    ['端口改成 18080。', '端口改成 1808。'], ['不要提交，也不要推送。', '提交，也不要推送。'],
    ['等我确认之后再运行。', '等我确认之前再运行。']
  ]) {
    assert.equal(safeSpeechRevision(before, after), false);
    assert.equal(await run(before, after), before);
  }
});

test('时间单位、残字和条件须有相同音频证据，不能靠文本猜测或挪用其他数字', () => {
  for (const [source, candidate, heard, expected] of [
    ['超时设为 30，然后检查日志。', '超时设为 30 秒，然后检查日志。', '设为三十秒然后检查日志', '超时设为 30秒，然后检查日志。'],
    ['延迟改成 300 毫。', '延迟改成 300 毫秒。', '延迟改成三百毫秒', '延迟改成 300 毫秒。'],
    ['超时时间设置为 30。', '超时时间设置为 30 秒。', '超时时间设置为一百三十秒'],
    ['超时时间设置为 30。', '超时时间设置为 30 秒。', '超时时间设置为三十分钟'],
    ['超时设为 30。', '超时设为 30 秒。', '超时设为三十秒钟以后再试'],
    ['端口设为 30。', '端口设为 30 秒。', '端口设为三十秒'],
    ['超时设为 30 秒。', '超时设为 30 分钟。', '超时设为三十分钟'],
    ['超时设为 30.5。', '超时设为 30 秒。', '超时设为三十秒'],
    ['但是不要修改代码。', '暂时不要修改代码。', '暂时不要修改代码', '暂时不要修改代码。'],
    ['但是不要修改代码。', '暂时不要修改代码。', '暂时不要删除代码'],
    ['不要提交。幺不更不要新打包安装。', '不要提交，更不要重新打包安装。', '更不要重新打包安装', '不要提交。更不要重新打包安装。'],
    ['不要提交。幺不更不要新打包安装。', '不要提交，更不要重新打包安装。', '更不要重新打包发布'],
    ['暂时不要修改代码。', '但是不要修改代码。', '但是不要修改代码'],
    ['不要删除用户。', '不要删除用户组。', '不要删除用户组']
  ]) {
    assert.equal(recoveryPlan(source, candidate)?.apply(heard) ?? source, expected ?? source);
  }
});

test('改口只清除中断的短语，保留并列描述、重叠词、数值和否定', () => {
  const restart = '另外，我希望云端、我希望手机端和电脑端的操作逻辑能够保持一致。';
  assert.equal(polishTranscript(restart), '另外，我希望手机端和电脑端的操作逻辑能够保持一致。');
  assert.equal(polishTranscript('我想要红色，不对，我想要蓝色按钮。'), '我想要蓝色按钮。');
  for (const raw of [
    '我希望云端、我希望手机端都能用。', '我希望云端保留，我希望手机端支持离线。',
    '我不希望云端，我希望手机端支持备份。', '我想要三个，不对，我想要两个按钮。',
    '这只是别的项目的准确率。', '你说的快一点的那种模式。', '这个功能能用，大家慢慢研究研究。',
    '版本号 1.1.1，端口 8080。', '他们正在考虑如何提升整体的使用体验。'
  ]) assert.equal(polishTranscript(raw), raw);
  assert.equal(polishTranscript(restart, { autoClean: false }), restart);
  const raw = '我觉得是别的准确率和 web soccle 的连接状态有关。';
  assert.equal(polishTranscript(raw, { autoFixTypos: false }), raw);
});

test('分段识别长句话题和未说完的值，保留用户换行和关闭选项', () => {
  const text = '我最近一直在使用语音输入功能整体的使用体验好了很多还有一个问题是切换设备有点慢';
  const split = '我最近一直在使用语音输入功能，整体的使用体验好了很多。\n还有一个问题是切换设备有点慢';
  assert.equal(polishTranscript(text), split);
  assert.equal(polishTranscript(split), split);
  assert.equal(polishTranscript(text, { autoFormat: false }), text);
  assert.equal(polishTranscript(text, { autoPunctuation: false }).replace(/\n/g, ''), text);
  const pause = previousText => ({ hasPrevious: true, previousText, pauseGapMs: 4800 });
  assert.equal(shouldStartNewParagraph('幺八零八零', pause('把端口改成')), false);
  assert.equal(shouldStartNewParagraph('毫秒，然后继续', pause('等待 300')), false);
  assert.equal(polishTranscript('将端口改成。18080。等待 300。毫秒。'), '将端口改成 18080。等待 300 毫秒。');
  assert.equal(shouldStartNewParagraph('另外一个问题', pause('服务正常')), true);
});

test('第二轮朗读的断句、口误、近音和技术词按上下文处理', () => {
  const examples = [
    ['看看接下来。应该怎么描述这个问题？', '看看接下来应该怎么描述这个问题？'],
    ['检查一下 web circle 的连接状态。', '检查一下 WebSocket 的连接状态。'],
    ['我希望 android 就能我希望手机端和电脑端能够使用相同的操作逻辑。', '我希望手机端和电脑端能够使用相同的操作逻辑。'],
    ['把发送按钮的颜色改为蓝色不对，改成绿色输入框的高度稍微增加一点。', '把发送按钮的颜色改为绿色。输入框的高度稍微增加一点。'],
    ['根据上下文、智能分段等用户继续说话的时候，自然的衔接起来。', '根据上下文智能分段。等用户继续说话的时候，自然地衔接起来。'],
    ['暂时不要进行，暂时不要修改任何代码，也不要提交或者退送。', '暂时不要修改任何代码，也不要提交或者推送。'],
    ['等我确认认方案之后再进行下一步操作。', '等我确认方案之后再进行下一步操作。'],
    ['端口改成 1808 幺。', '端口改成 18081。']
  ];
  for (const [source, expected] of examples) {
    assert.equal(polishTranscript(source), expected);
    assert.equal(polishTranscript(expected), expected);
  }
  for (const text of ['介绍 web circle 的含义。', '看看 appscript 和 JavaScript 的代码。', '端口改成 1808。',
    '不要把按钮颜色改为蓝色不对，改成绿色。', '请保留原文 web circle 的连接状态。']) assert.equal(polishTranscript(text), text);
  const result = '检查 TypeScript 和 JavaScript 代码。';
  assert.equal(checkTranscriptRevision('检查 appscript 和 JavaScript 代码。', result), result);
  assert.equal(checkTranscriptRevision('检查 Google appscript 和 JavaScript 代码。', result), '');
  for (const value of ['先不打包安装', '暂缓部署', '别提交', '未经确认不可以执行']) {
    assert.equal(safeSpeechRevision(value, value.replace(/先不|暂缓|别|不可以/, '')), false);
  }
});

test('只能补回两次听清的端口末位，拒绝改号、越界、歧义和证据不一致', () => {
  const source = '把端口改成 1808。';
  const restore = (candidate, echo) => recoveryPlan(source, candidate)?.apply(echo) ?? source;
  assert.equal(restore('把端口改成 18081。', '端口改成幺八零八幺'), '把端口改成 18081。');
  assert.equal(restore('把端口改成 18081。', '编号改成幺八零八幺'), source);
  assert.equal(restore('把端口改成 18081。', '改成幺八零八零'), source);
  assert.equal(restore('把端口改成 18081。', '改成 118081'), source);
  assert.equal(restore('把端口改成 1800。', '把端口改成 1800。'), source);
  assert.equal(restore('把端口改成 18081。', '改成 18081 毫秒'), source);
  assert.equal(recoveryPlan('端口设为 6553。', '端口设为 65536。'), undefined);
  assert.equal(recoveryPlan('端口设为 1808，端口设为 1808。', '端口设为 18081，端口设为 1808。'), undefined);
});

test('多处短词修改分别计数，过滤歧义、密码、指令和路径', () => {
  assert.deepEqual(correctionPairs('检查墨染代码，测试 web soccle。', '检查 MoRan 代码，测试 WebSocket。'),
    [['墨染', 'MoRan'], ['web soccle', 'WebSocket']]);
  assert.deepEqual(correctionPairs('墨染，墨染', 'MoRan，MoRan'), [['墨染', 'MoRan']]);
  assert.deepEqual(correctionPairs('墨染，墨染', 'MoRan，MORAI'), []);
  for (const [source, result] of [
    ['墨染，网页', 'MoRan。网页'], ['node --mode', 'node --test'], ['调用 token', '调用 ApiKey'],
    ['请先 git push', '请先 GitHub'], ['文件 /abc/foo.js', '文件 /abc/bar.js'],
    ['修改 30 秒', '修改 30 分钟'], ['不要提交', '允许提交'], ['访问 my password', '访问 WebSocket']
  ]) assert.deepEqual(correctionPairs(source, result), []);
});
