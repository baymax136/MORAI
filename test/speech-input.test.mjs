import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync, mkdtempSync, rmSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { normalizeSpeechConfig, publicSpeechConfig, allowsCloudRefine, canPolishSpeech } from '../lib/speech-config.mjs';
import { cleanSpokenText, createLocalStreamingAsr, localStreamingModels, polishTranscript, shouldStartNewParagraph } from '../lib/local-streaming-asr.mjs';
import { collectUtterances } from '../lib/speech-refine.mjs';
import { createPauseTracker, createSpeechGate } from '../lib/speech-activity.mjs';
import { selectHotwords, projectSpeechTerms, zipformerBias } from '../lib/speech-hotwords.mjs';
import { polishWithLlm } from '../lib/speech-polish.mjs';
import { checkedSpeechRevision, normalizeSpokenNumbers, safeSpeechRevision } from '../public/speech-text.js';
import { confirmedSpeechTerms, correctionPair, projectCorrector, installSpeechTools, technicalTerms } from '../public/speech-tools.js';
import { canDraftWhileConnecting, installVoice } from '../public/voice.js';

test('配对 Voice 3.0 可在载入会话时先写草稿，只读、异常、其他会话和云转写仍等待', () => {
  const ready = { voice3: true, streamingTranscription: true, serverTranscription: true };
  const history = { connection: 'history', threadId: 'a' };
  assert.equal(canDraftWhileConnecting({ connection: 'connecting' }, 'a', ready), true);
  assert.equal(canDraftWhileConnecting(history, 'a', ready), true);
  for (const state of [undefined, { connection: 'waiting' }, { ...history, readOnly: true },
    { ...history, desktopPrompt: true }, { ...history, canSend: false }, { ...history, error: '失效' }]) {
    assert.equal(canDraftWhileConnecting(state, 'a', ready), false);
  }
  for (const thread of [undefined, '', 'b']) assert.equal(canDraftWhileConnecting(history, thread, ready), false);
  for (const capabilities of [null, {}, { ...ready, speechProvider: 'cloud' },
    ...Object.keys(ready).map(key => ({ ...ready, [key]: false }))]) {
    assert.equal(canDraftWhileConnecting(history, 'a', capabilities), false);
  }
});

test('本地识别不会复用旧录音授权，纯本地禁止远端纠错', async () => {
  const cloud = normalizeSpeechConfig({ mode: 'cloud', apiKey: 'demo-key', polishEnabled: true, polishApiKey: 'example' });
  for (const mode of ['windows-offline', 'local-stream']) {
    const local = normalizeSpeechConfig({ mode }, cloud, 'win32');
    assert.equal(local.localOnly, true);
    assert.equal(local.apiKey, cloud.apiKey);
    assert.equal(allowsCloudRefine(local), false);
    assert.equal(canPolishSpeech(local), false);
    const remote = normalizeSpeechConfig({ localOnly: false, polishEnabled: true }, local, 'win32');
    assert.equal(canPolishSpeech(remote), true);
    assert.equal(allowsCloudRefine(remote), false);
    const optIn = normalizeSpeechConfig({ refineMode: 'cloud' }, remote, 'win32');
    assert.equal(allowsCloudRefine(optIn), true);
    const offline = normalizeSpeechConfig({ localOnly: true, normalizeNumbers: false }, optIn, 'win32');
    assert.equal(allowsCloudRefine(offline), false);
    assert.equal(publicSpeechConfig(offline, null, 'win32').refineMode, 'off');
    assert.equal(offline.normalizeNumbers, false);
    const ollama = normalizeSpeechConfig({ polishEnabled: true, polishBaseUrl: 'http://127.0.0.1:11434' }, offline, 'win32');
    assert.equal(canPolishSpeech(ollama), true);
    await assert.rejects(polishWithLlm('不要上传', { ...remote, localOnly: true }, undefined, { fetchImpl: assert.fail }), /纯本地/);
  }
  assert.equal(normalizeSpeechConfig({ mode: 'local-stream', refineMode: 'sensevoice' }).refineMode, 'sensevoice');
  const local = normalizeSpeechConfig({ mode: 'local-stream', refineMode: 'qwen3', neuralVad: true });
  assert.equal(local.localOnly, true);
  assert.equal(allowsCloudRefine(local), false);
  assert.equal(publicSpeechConfig(local).refineMode, 'qwen3');
  assert.equal(publicSpeechConfig(local).neuralVad, true);
  assert.equal(normalizeSpeechConfig({ mode: 'disabled' }, local).refineMode, 'off');
});

test('重复数字、技术路径和自然中文不受错误去重及跨词替换影响', () => {
  const samples = [
    ['端口改成八零八零，超时设为三十秒', '端口改成 8080，超时设为 30 秒'],
    ['地址一二七点零点零点一，版本二点零点二', '地址 127.0.0.1，版本 2.0.2'],
    ['打开 .vscode/settings.json', '打开 .vscode/settings.json'],
    ['看一下在 Windows 上的表现', '看一下在 Windows 上的表现'],
    ['排查自动排班功能，前提是先备份', '排查自动排班功能，前提是先备份'],
    ['把比例设为百分之九十九点五', '把比例设为 99.5%'],
    ['星期一一起看看，十分重要。', '星期一一起看看，十分重要。'],
    ['运行 git add . 再提交', '运行 git add . 再提交'],
    ['访问 https://demo.test/vscode/a?id=2', '访问 https://demo.test/vscode/a?id=2']
  ];
  for (const [raw, expected] of samples) {
    assert.equal(polishTranscript(raw), expected);
    assert.equal(polishTranscript(expected), expected);
  }
  assert.equal(normalizeSpokenNumbers('下午三点二十开会'), '下午三点二十开会');
  assert.equal(polishTranscript('端口八零八零', { normalizeNumbers: false }), '端口八零八零');
  assert.equal(cleanSpokenText('八零八零'), '八零八零');
  const literal = '打开 `vscode  --help`';
  assert.equal(polishTranscript(literal), literal);
});

test('同音词按语境处理，保留时间表达，转换幺、混合地址和主动更正', () => {
  for (const [source, expected = source] of [
    ['在网页上平滑滚动'], ['现在五点一刻开会'], ['明天三点三刻出发'], ['幺蛾子'],
    ['先辈分再删除临时文件', '先备份再删除临时文件'], ['按辈分排序'], ['先辈分再年龄'],
    ['不要修改自动排班功能，只调整文档格式'], ['不要修改自动排班，文档不用动'],
    ['把端口设为幺八零八零', '把端口设为 18080'],
    ['IP 地址幺九二点幺六八点零点幺', 'IP 地址 192.168.0.1'],
    ['连接 192 点一六八点 0 点幺', '连接 192.168.0.1'],
    ['颜色改成红色，不对，改成蓝色', '颜色改成蓝色'],
    ['颜色改成红色不对改成蓝色', '颜色改成蓝色'],
    ['颜色改成红色我说错了改为蓝色', '颜色改成蓝色'],
    ['端口改成八零八零，说错了，改成八零八一。', '端口改成 8081。'],
    ['不要改成红色，不对，改成蓝色'], ['改成红色不对，改成蓝色'],
    ['改成红色，不对，改成删除'], ['保留 `改成红色，不对，改成蓝色`']
  ]) {
    assert.equal(polishTranscript(source), expected);
    assert.equal(polishTranscript(expected), expected);
  }
});

test('拒绝精修调换指令顺序、否定对象和条件，允许只补标点', () => {
  for (const [a, b] of [
    ['先备份，再删除', '先删除，再备份'], ['不要提交，只检查', '提交，不要检查'],
    ['不要删除测试库，删除临时库', '删除测试库，不要删除临时库'],
    ['不要删除测试库，删除临时库', '不要删除临时库，删除测试库'],
    ['先删除测试库，再删除临时库', '先删除临时库，再删除测试库'],
    ['删除临时库', '删除正式库'],
    ['通过以后再部署', '通过以前再部署'], ['不要执行 git push', '请执行 git push'],
    ['backup then delete', 'delete then backup']
  ]) assert.equal(safeSpeechRevision(a, b), false, a);
  assert.equal(safeSpeechRevision('先备份再删除', '先备份，再删除。'), true);
  assert.equal(safeSpeechRevision('说完话以后自动换航', '说完话以后自动换行。'), true);
  assert.equal(safeSpeechRevision('说完话以前自动换行', '说完话以后自动换行。'), false);
  assert.equal(safeSpeechRevision('说完话以后删除草稿', '说完话以后删除文件'), false);
});

test('自然中文的词尾和下一个词的开头相同，避免误删和误改', () => {
  for (const text of [
    '正常按照流程操作，经常按按钮。', '我现在在家里，这个功能能用了吗？',
    '测试时别动输入框，其实别人也能用。', '我的部属在群中问了一句。', '便携式手提式设备',
    '上周开会会有记录吗？', '这个功能\n功能很好。', '一段话。\n一段话。'
  ]) assert.equal(polishTranscript(text), text);
  assert.equal(polishTranscript('语音时别率和文字实别结果'), '语音识别率和文字识别结果');
  assert.equal(polishTranscript('用 web socket 连接 github'), '用 WebSocket 连接 GitHub');
  assert.equal(confirmedSpeechTerms('项目在 gthub 上', '项目在 GitHub 上'), '项目在 GitHub 上');
  for (const word of ['githhug', 'githhub']) {
    assert.equal(confirmedSpeechTerms('项目在 ' + word + ' 上', '项目在 GitHub 上'), '项目在 GitHub 上');
    assert.equal(confirmedSpeechTerms('不要删除 ' + word, '不要删除 GitHub'), '不要删除 ' + word);
  }
  assert.equal(confirmedSpeechTerms('项目在 gitlab 上', '项目在 GitHub 上'), '项目在 gitlab 上');
  assert.equal(confirmedSpeechTerms('包名是 GithHub', '包名是 GitHub'), '包名是 GithHub');
  assert.equal(confirmedSpeechTerms('打开 GH 和 gthub/app.js', '打开 GitHub'), '打开 GH 和 gthub/app.js');
});

test('自动排版按话题、顺序和完整句子分段，不切开短句、网址、代码和小数', () => {
  const topics = '现在开始测试。第一点是语音输入。第二点是自动换行。接下来我们看看效果。';
  const split = '现在开始测试。\n第一点是语音输入。\n第二点是自动换行。\n接下来我们看看效果。';
  assert.equal(polishTranscript(topics, { autoClean: false }), split);
  assert.equal(polishTranscript(split), split);
  assert.equal(polishTranscript(topics, { autoFormat: false }), topics);
  assert.equal(polishTranscript('第一点检查网络第二点核对模型第三点再次录音'), '第一点检查网络\n第二点核对模型\n第三点再次录音');
  const long = '我已经更新了最新版本，语音识别的准确率还是不够高。现在大部分的配置都已经打开了，但是说话比较快的时候，偶尔还是会出现错别字。';
  const next = '我们可以再看看长句子应该怎么排版。';
  assert.equal(polishTranscript(long + next), long + '\n' + next);
  const literals = '看看 https://demo.test/a?v=1.2 和 ' + '\x60第一点。第二点。\x60' + '。第一天就修好。';
  assert.equal(polishTranscript(literals), literals);
  assert.equal(polishTranscript('我知道了。马上就去。'), '我知道了。马上就去。');
  assert.equal(shouldStartNewParagraph('八零八零', { hasPrevious: true, previousText: '把端口改成', pauseGapMs: 1700 }), false);
  assert.equal(shouldStartNewParagraph('接下来我们看', { hasPrevious: true, pauseGapMs: 900 }), true);
});

test('文字精修能恢复被压平的停顿，只回退不安全的段落', async () => {
  const source = '这一段先说手机上的问题。\n我们再看看电脑上的表现。';
  const response = '这一段，先说手机上的问题。我们再看看电脑上的表现。';
  const expected = '这一段，先说手机上的问题。\n我们再看看电脑上的表现。';
  assert.equal(await polishWithLlm(source, { polishModel: 'test', polishBaseUrl: 'http://localhost' }, undefined, {
    fetchImpl: async () => Response.json({ choices: [{ message: { content: response } }] })
  }), expected);
  assert.equal(checkedSpeechRevision('不要提交代码。\n这样看起来更清除。', '提交代码。\n这样看起来更清楚。'),
    '不要提交代码。\n这样看起来更清楚。');
  assert.equal(checkedSpeechRevision('先说第一段。\n下一段说第二件事。', '完全不相关的另一段文字。'), '');
  assert.equal(checkedSpeechRevision(source, '<think>推理\n还有内容'), '');
  const actions = '检查测试库。\n检查生产库。';
  assert.equal(checkedSpeechRevision(actions, '检查生产库。\n检查测试库。'), actions);
});

test('异常模型输出保留原文，校验端口、路径、否定、思考标签和截断原因', async () => {
  const source = '端口改成 8080，不要重启。';
  assert.equal(safeSpeechRevision('检查 .vscode/a.json', '检查 .vscode/b.json'), false);
  const run = (content, finish_reason = 'stop') => polishWithLlm(source,
    { polishModel: 'test', polishBaseUrl: 'http://127.0.0.1' }, undefined, {
      fetchImpl: async () => Response.json({ choices: [{ message: { content }, finish_reason }] })
    });
  for (const output of ['端口改成 8081，不要重启。', '端口改成 8080，请重启。', '<think>未完成']) {
    assert.equal(await run(output), source);
  }
  assert.equal(await run('端口设为 8080，不要重启。', 'length'), source);
  assert.equal(await run('<think>ignored</think>端口设为 8080，不要重启。'), '端口设为 8080，不要重启。');
});

test('项目词表只使用当前上下文，用户修改只接受短词，保护文件路径', () => {
  const correct = projectCorrector('WebSocket MORAI Antigravity Paraformer', [['墨染', 'MoRan']]);
  assert.equal(correct('外部 socket 反重力 派拉佛吗 墨染'), 'WebSocket Antigravity Paraformer MoRan');
  assert.equal(correct('查看 /antigravity/morai.js'), '查看 /antigravity/morai.js');
  assert.equal(projectCorrector('Other')('反重力 墨染'), '反重力 墨染');
  assert.deepEqual(correctionPair('检查墨染代码', '检查MoRan代码'), ['墨染', 'MoRan']);
  assert.equal(correctionPair('端口 8080', '端口 9090'), null);
  assert.equal(correctionPair('不要上传', '允许上传'), null);
  assert.deepEqual(correctionPair('使用扣文', '使用Qwen3'), ['扣文', 'Qwen3']);
  assert.deepEqual(correctionPair('使用扣文三', '使用Qwen3'), ['扣文三', 'Qwen3']);
  assert.equal(correctionPair('使用扣文三', '使用Qwen2'), null);
  assert.equal(correctionPair('备份', '删除'), null);
  assert.deepEqual(correctionPair('打开节点', '打开Node.js'), ['节点', 'Node.js']);
  assert.deepEqual(correctionPair('使用维优', '使用Vue3'), ['维优', 'Vue3']);
  assert.equal(correctionPair('使用Vue3', '使用Vue2'), null);
  assert.equal(correctionPair('调用程序', '调用sk-example'), null);
  assert.deepEqual(technicalTerms('MORAI 和 Node.js 与 Qwen3 获取 https://example.com/FooBar'), ['MORAI', 'Node.js', 'Qwen3']);
  const technology = projectCorrector('Vue3 Node.js Qwen3');
  assert.equal(technology('vue 3 诺德杰斯 扣文三'), 'Vue3 Node.js Qwen3');
  assert.equal(technology('node js --help'), 'node js --help');
});

test('只采集项目依赖名和源码名，过滤敏感词和热词控制字符', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-words-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    dependencies: { '@scope/WebSocket': '1.0', vite: '2' }, scripts: { build: 'IgnoredCommand' }
  }));
  writeFileSync(join(dir, 'src', 'VoiceInput.ts'), 'PrivateSource');
  writeFileSync(join(dir, 'src', 'SecretToken.js'), '');
  writeFileSync(join(dir, 'tokens.txt'), '▁V 0\nU 1\nE 2\n语 3\n音 4\n');
  const terms = await projectSpeechTerms(dir);
  assert.ok(terms.includes('WebSocket') && terms.includes('vite') && terms.includes('VoiceInput'));
  assert.doesNotMatch(terms.join(' '), /PrivateSource|SecretToken|IgnoredCommand|scope/);
  assert.deepEqual(selectHotwords(['Qwen3','qwen3','../path','apiKey','bad\nline','ab:90','ab/cd','sk-example']), ['Qwen3']);
  assert.equal(zipformerBias(join(dir, 'tokens.txt'), ['Vue', '语音', 'Skip']), '▁V U E\n语 音');
});

test('神经降噪保留发声前的轻音与原始时长，检测失败时原样送出', () => {
  let voice = false;
  const gate = createSpeechGate({ acceptWaveform() {}, isDetected: () => voice, isEmpty: () => true, flush() {} });
  const frame = new Float32Array(960).fill(0.1);
  let muted = 0;
  for (let i = 0; i < 10; i++) {
    const filtered = gate.push(frame);
    assert.ok(!filtered.some(Boolean));
    muted += filtered.length;
  }
  voice = true;
  const lead = gate.push(frame);
  assert.ok(lead.length > frame.length && lead.every(Boolean));
  assert.equal(muted + lead.length + gate.finish().length, frame.length * 11);
  const broken = createSpeechGate({ acceptWaveform() { throw Error('VAD'); } });
  assert.deepEqual(broken.push(frame), frame);
  assert.deepEqual(broken.push(frame), frame);
});

test('按 16 kHz 的实际发声间隔计算跨端点停顿，刚开始下一句时不截断', () => {
  const pause = createPauseTracker();
  const voice = new Float32Array(1600).fill(0.08);
  pause.push(voice);
  pause.push(new Float32Array(19200));
  assert.equal(pause.trailingMs, 1200);
  assert.equal(pause.canReset, true);
  pause.reset();
  pause.push(new Float32Array(123));
  pause.push(new Float32Array(9477));
  pause.push(voice);
  assert.equal(pause.gapMs, 1800);
  assert.equal(pause.canReset, false);
  pause.push(new Float32Array(4800));
  assert.equal(pause.canReset, true);
  assert.equal(pause.gapMs, 1800);
});

function scriptedSpeech(t, words, decode, replay, endpoint = true) {
  const dir = mkdtempSync(join(tmpdir(), 'morai-speech-paragraphs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const model = localStreamingModels[0];
  const folder = join(dir, 'asr-models', model.id);
  mkdirSync(folder, { recursive: true });
  for (const file of model.files) {
    const path = join(folder, file.name);
    writeFileSync(path, '');
    truncateSync(path, file.minBytes);
  }
  return createLocalStreamingAsr({
    dataDir: dir,
    loadAddon: async () => ({
      OnlineRecognizer: class {
        streams = 0;
        createStream() {
          const isReplay = Boolean(replay && this.streams++ > 0);
          return { index: 0, text: '', inputFinished() {},
            acceptWaveform({ samples }) {
              this.silent = !samples.some(Boolean);
              if (!this.silent) this.text = isReplay ? replay : words[this.index];
            } };
        }
        isReady() { return false; }
        getResult(stream) { return { text: stream.text }; }
        isEndpoint(stream) { return endpoint && stream.silent; }
        reset(stream) { if (stream.text) stream.index++; stream.text = ''; }
      }
    }),
    refinerFactory: () => ({ installed: () => Boolean(decode), ensure: async () => {}, decode })
  });
}

test('同一批快速到达的音频在实时、整段、预览精修里保留同样的停顿，排版可关闭', async t => {
  const asr = scriptedSpeech(t, ['我们开始录音', '手机上的效果很好']);
  const voice = Buffer.alloc(3200, 12);
  for (const delivery of ['stream', 'hybrid', 'whole']) {
    for (const autoFormat of [true, false]) {
      const session = await asr.createSession('paraformer-zh-en', { delivery, autoFormat, now: () => 1 });
      session.pushPcm16(voice);
      const first = session.pushPcm16(Buffer.alloc(1600 * 32));
      const next = session.pushPcm16(voice);
      const events = session.finish();
      if (delivery === 'whole') assert.deepEqual([...first, ...next], []);
      if (autoFormat && delivery !== 'whole') {
        assert.equal(next[0].paragraphBreak, true);
        assert.equal(events[0].paragraphBreak, true);
      }
      if (delivery !== 'stream') assert.equal(events.at(-1).text, autoFormat ?
        '我们开始录音。\n手机上的效果很好。' : '我们开始录音手机上的效果很好。');
      assert.equal(session.original(), autoFormat ? '我们开始录音\n手机上的效果很好' : '我们开始录音手机上的效果很好');
      session.close();
    }
  }
});

test('Qwen3 逐句核对后保留安全改进，端口错误或中途解码失败都不丢句', async t => {
  const results = ['请看 GitHub 项目。', '端口改成 8081。', null, '请看最后的效果。'];
  const asr = scriptedSpeech(t, ['请看 gthub 项目', '端口改成八零八零', '不要提交代码', '请看最后的校果'], async (_, hotwords) => {
    assert.deepEqual(hotwords, ['MORAI', 'GitHub']);
    const next = results.shift();
    if (!next) throw Error('decode');
    return next;
  });
  const session = await asr.createSession('paraformer-zh-en', {
    delivery: 'hybrid', refineMode: 'qwen3', customReplacements: '莫莱=MORAI\n无效=../path', hotwords: ['GitHub']
  });
  for (let i = 0; i < 4; i++) {
    session.pushPcm16(Buffer.alloc(3200, 12));
    if (i < 3) session.pushPcm16(Buffer.alloc(32 * 1700));
  }
  const preview = session.finish().at(-1).text;
  assert.equal(await session.refine(preview), '请看 GitHub 项目。\n端口改成 8080。\n不要提交代码。\n请看最后的效果。');
  assert.equal(results.length, 0);
  session.close();
});

test('长停顿后在录音中回填，结束时沿用已完成的结果，每句只识别一次', async t => {
  let calls = 0, release;
  const events = [];
  const asr = scriptedSpeech(t, ['请看 gthub 项目', '端口改成八零八零'], async () => {
    if (++calls === 1) return new Promise(resolve => { release = resolve; });
    return '端口改成 8081。';
  });
  const session = await asr.createSession('paraformer-zh-en', {
    delivery: 'hybrid', refineMode: 'qwen3', onRevision: event => events.push(event)
  });
  session.pushPcm16(Buffer.alloc(3200, 12), 1);
  const first = session.pushPcm16(Buffer.alloc(32 * 1700), 2);
  assert.equal(first[0].type, 'final');
  assert.equal(calls, 1);
  assert.deepEqual(events, []);
  assert.equal(session.pushPcm16(Buffer.alloc(3200, 12), 3)[0].paragraphBreak, true);
  release('请看 GitHub 项目。');
  await delay(0);
  assert.deepEqual(events, [{ type: 'revision', frame: 2, text: '请看 GitHub 项目。' }]);
  const draft = session.finish().at(-1).text;
  assert.equal(draft, '请看 GitHub 项目。\n端口改成 8080。');
  assert.equal((await session.refine(draft)) || draft, draft);
  assert.equal(calls, 2);
  assert.equal(events.length, 1);
  assert.equal(session.original(), '请看 gthub 项目\n端口改成八零八零');
  session.close();
});

test('提前完成的复核也必须在对应的 final 之后送达，结束时不重新解码', async t => {
  const events = [];
  let calls = 0;
  const asr = scriptedSpeech(t, ['请看当前校果'], async () => {
    calls++;
    return '请看当前效果。';
  }, null, false);
  const session = await asr.createSession('paraformer-zh-en', {
    delivery: 'hybrid', refineMode: 'qwen3', onRevision: event => events.push(event.type, event.frame)
  });
  session.pushPcm16(Buffer.alloc(16000, 12), 1);
  session.pushPcm16(Buffer.alloc(32 * 720), 2);
  await delay(0);
  assert.equal(calls, 1);
  assert.deepEqual(events, []);
  events.push(session.pushPcm16(Buffer.alloc(32 * 880), 3)[0].type);
  await delay(0);
  assert.deepEqual(events, ['final', 'revision', 3]);
  const preview = session.finish().at(-1).text;
  assert.equal(preview, '请看当前效果。');
  assert.equal((await session.refine(preview)) || preview, preview);
  assert.equal(calls, 1);
  session.close();
});

test('停顿 720ms 先解码，下一句话到来后只采用包含新录音的结果', async () => {
  for (const resumed of [false, true]) {
    const calls = [], corrected = [];
    const queue = collectUtterances(async audio => {
      calls.push(audio.length);
      return audio.includes(.5) ? '包括后半句' : '停顿前';
    }, (_, parts) => corrected.push(...parts));
    queue.push(new Float32Array(16000).fill(.25));
    queue.push(new Float32Array(720 * 16), 720);
    queue.prepare(700);
    assert.equal(calls.length, 0);
    queue.prepare(720);
    assert.equal(calls.length, 1);
    await delay(0);
    assert.deepEqual(corrected, []);
    if (resumed) queue.push(new Float32Array(960).fill(.5), 0);
    queue.push(new Float32Array(880 * 16), resumed ? 880 : 1600);
    queue.commit(true);
    await queue.finish();
    assert.equal(calls.length, resumed ? 2 : 1);
    assert.deepEqual(corrected, [resumed ? '包括后半句' : '停顿前']);
  }
});

test('取消或有任一音频切片失败时不把残文推到输入框', async () => {
  let calls = 0;
  const events = [];
  const queue = collectUtterances(async () => ++calls === 1 ? '' : '尾巴', (...args) => events.push(args));
  queue.push(new Float32Array(26 * 16000));
  queue.commit(true);
  await delay(0);
  assert.deepEqual(events, []);
  assert.deepEqual(await queue.finish({ grouped: true }), [null]);
  const cancelled = collectUtterances(async () => '迟到的修正', (...args) => events.push(args));
  cancelled.push(Float32Array.of(1));
  cancelled.commit(true);
  cancelled.cancel();
  await delay(0);
  assert.deepEqual(events, []);
});

test('漏掉单位或词尾要两次听辨一致才补回，不改原有单位、数字或指令对象', async t => {
  for (const [raw, candidate, heard, expected] of [
    ['超时设为三十', '超时设为三十秒。', '超时设为三十秒', '超时设为 30 秒。'],
    ['超时设为三十', '超时设为三十秒。', '超时设为三十', '超时设为 30。'],
    ['超时设为三十', '超时设为三十秒。', '超时设为四十秒', '超时设为 30。'],
    ['超时设为三十秒', '超时设为三十分钟。', '超时设为三十分钟', '超时设为 30 秒。'],
    ['超时设为三十', '超时设为三十一秒。', '超时设为三十一秒', '超时设为 30。'],
    ['测试时别动输入', '测试时别动输入框。', '别动输入框', '测试时别动输入框。'],
    ['不要直接修改代', '不要直接修改代码。', '不要直接修改代码', '不要直接修改代码。'],
    ['不要直接修改代', '不要直接修改代码。', '不要直接修改代理', '不要直接修改代。'],
    ['不要删除用户', '不要删除用户组。', '不要删除用户组', '不要删除用户。']
  ]) {
    const asr = scriptedSpeech(t, [raw], async () => candidate, heard);
    const session = await asr.createSession('paraformer-zh-en', { delivery: 'hybrid', refineMode: 'qwen3' });
    session.pushPcm16(Buffer.alloc(32 * 2000, 12), 1);
    const preview = session.finish().at(-1).text;
    assert.equal(await session.refine(preview) || preview, expected, raw + ' / ' + heard);
    session.close();
  }
});

test('短停顿后合段不丢回听确认的单位，二次识别失败仍可保留后面的草稿', async t => {
  const events = [];
  const asr = scriptedSpeech(t, ['超时时间设置为三十', '下一步检查端口幺八零八零'],
    async () => '超时时间设置为三十秒。', '超时时间设置为三十秒');
  const session = await asr.createSession('paraformer-zh-en', {
    delivery: 'hybrid', refineMode: 'qwen3', onRevision: event => events.push(event)
  });
  session.pushPcm16(Buffer.alloc(32 * 1500, 12), 1);
  session.pushPcm16(Buffer.alloc(32 * 520), 2);
  await delay(5);
  assert.deepEqual(events, [{ type: 'revision', frame: 2, text: '超时时间设置为 30 秒。' }]);
  session.pushPcm16(Buffer.alloc(32 * 1000, 12), 3);
  const preview = session.finish().at(-1).text;
  const final = await session.refine(preview) || preview;
  assert.equal(final, '超时时间设置为 30 秒。下一步检查端口 18080。');
  assert.equal(session.original(), '超时时间设置为三十下一步检查端口幺八零八零');
  session.close();
});

test('快读短句和句中漏字通过音频复核，保护已有时间单位和否定条件', async t => {
  for (const [raw, candidate, heard, expected] of [
    ['但是不要修改代码', '暂时不要修改代码。', '暂时不要修改代码', '暂时不要修改代码。'],
    ['但是不要修改代码', '暂时不要修改代码。', '但是不要修改代码', '但是不要修改代码。'],
    ['延迟改成三百毫', '延迟改成三百毫秒。', '改成三百毫秒', '延迟改成 300 毫秒。'],
    ['超时设为三十，然后检查日志', '超时设为三十秒，然后检查日志。', '超时设为三十秒然后检查日志', '超时设为 30 秒，然后检查日志。'],
    ['超时设为三十，然后检查日志', '超时设为三十秒，然后检查日志。', '超时设为三十然后检查日志', '超时设为 30，然后检查日志。'],
    ['不要提交或者推', '不要提交或者推送。', '不要提交或者推送', '不要提交或者推送。'],
    ['不要提交或者推', '不要提交或者推送。', '不要提交或者推迟', '不要提交或者推。'],
    ['检查项目。顺便检查 web socket 的连连接状', '检查项目。顺便检查 WebSocket 的连接状态。', '连接状态', '检查项目。顺便检查 WebSocket 的连接状态。'],
    ['检查 gihub 上的代码仓', '检查 GitHub 上的代码仓库。', '上的代码仓库', '检查 GitHub 上的代码仓库。']
  ]) {
    const asr = scriptedSpeech(t, [raw], async () => candidate, heard);
    const session = await asr.createSession('paraformer-zh-en', { delivery: 'hybrid', refineMode: 'qwen3' });
    session.pushPcm16(Buffer.alloc(32 * 850, 12), 1);
    const draft = session.finish().at(-1).text;
    assert.equal(await session.refine(draft) || draft, expected);
    assert.equal(session.original(), raw);
    session.close();
  }
});

test('二次识别按句提前处理，任何一句失败或已经结算都不返回残文', async () => {
  const calls = [];
  const pass = collectUtterances(async data => { calls.push([...data]); return '测试'; });
  pass.push(Float32Array.of(1, 2));
  pass.push(Float32Array.of(3));
  pass.commit(true);
  assert.deepEqual(calls, [[1, 2, 3]]);
  pass.push(Float32Array.of(0));
  pass.commit(false);
  assert.deepEqual(await pass.finish(), ['测试']);
  pass.push(new Float32Array(30 * 16000 + 1));
  assert.equal(await pass.finish(), null);
  const failed = collectUtterances(async () => { throw new Error('model'); });
  failed.push(Float32Array.of(1));
  failed.commit(true);
  assert.equal(await failed.finish(), null);
});

test('长听写跨越两分钟，单句超过 30 秒仍按序处理且采样不重不漏', async () => {
  let count = 0, active = false;
  const pass = collectUtterances(async data => {
    assert.equal(active, false);
    active = true;
    assert.ok(data.length <= 24 * 16000);
    assert.equal(data[0], count);
    count += data.length;
    await delay(1);
    active = false;
    return String(count);
  });
  for (let i = 0; i < 140; i++) {
    pass.push(Float32Array.from({ length: 16000 }, (_, j) => i * 16000 + j));
    if (i % 35 === 34) pass.commit(true);
    if (i % 20 === 19) await delay(4);
  }
  assert.equal((await pass.finish()).at(-1), String(140 * 16000));
  assert.equal(count, 140 * 16000);
});

function setGlobal(t, key, value) {
  const prev = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.after(() => prev ? Object.defineProperty(globalThis, key, prev) : Reflect.deleteProperty(globalThis, key));
}

function control() {
  return Object.assign(new EventTarget(), {
    value: '', disabled: false, dataset: {}, setAttribute() {}, selectionStart: 0, selectionEnd: 0,
    setRangeText(text, start, end) {
      this.value = this.value.slice(0, start) + text + this.value.slice(end);
      this.selectionStart = this.selectionEnd = start + text.length;
    },
    click() { this.dispatchEvent(new Event('click')); }
  });
}

test('手动修改后不能恢复覆盖，跨两次听写才建议记词并按项目隔离', async t => {
  const nodes = new Map(), data = new Map();
  const get = key => {
    if (!nodes.has(key)) nodes.set(key, control());
    return nodes.get(key);
  };
  setGlobal(t, 'document', { getElementById: get });
  setGlobal(t, 'localStorage', { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) });
  const input = control();
  let project = 'projectA';
  const tools = installSpeechTools(input, () => ({ project, terms: '' }), () => {});
  let nextToDetails;
  get('overview-trigger').after = button => { nextToDetails = button; };
  input.value = '前文整理后';
  tools.review(2, 5, '原文');
  assert.equal(nextToDetails, get('speech-restore'));
  assert.equal(get('speech-tools').hidden, true);
  assert.equal(get('speech-restore').hidden, false);
  get('speech-restore').click();
  assert.equal(input.value, '前文原文');
  assert.equal(get('speech-restore').hidden, true);
  get('speech-use-learning').checked = true;
  for (let i = 0; i < 2; i++) {
    const { id } = tools.begin();
    input.value = '前文检查墨染代码';
    tools.review(2, input.value.length, '原始听写', id);
    input.value = '前文检查MoRan代码';
    input.dispatchEvent(new Event('input'));
    assert.equal(get('speech-restore').hidden, true);
    await delay(580);
    assert.equal(get('speech-learn').hidden, i === 0);
  }
  get('speech-learn').click();
  assert.equal(tools.begin().correct('墨染'), 'MoRan');
  assert.doesNotMatch(JSON.stringify([...data]), /前文|原始听写|projectA/);
  project = 'projectB';
  assert.equal(tools.begin().correct('墨染'), '墨染');
});

test('跨页面学习同一项目的多处纠正，确认前只保留短词摘要，关闭后清空记录', async t => {
  const data = new Map([['speech-use-learning', 'true']]);
  setGlobal(t, 'localStorage', {
    getItem: k => data.get(k), setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k)
  });
  let project = 'local-qa-project';
  let current;
  setGlobal(t, 'document', { getElementById: key => current(key) });
  function page() {
    const nodes = new Map();
    const get = key => {
      if (!nodes.has(key)) nodes.set(key, Object.assign(control(), { id: key }));
      return nodes.get(key);
    };
    current = get;
    const input = control();
    const tools = installSpeechTools(input, () => ({ project, terms: '' }), () => {});
    const edit = async () => {
      const { id } = tools.begin();
      input.value = '检查墨染项目，连接 web soccle。';
      tools.review(0, input.value.length, '原始听写', id);
      input.value = '检查 MoRan 项目，连接 WebSocket。';
      input.dispatchEvent(new Event('input'));
      await delay(610);
    };
    return { get, tools, edit };
  }
  const first = page();
  await first.edit();
  assert.ok(first.get('speech-learn').hidden);
  assert.doesNotMatch(JSON.stringify([...data]), /墨染|MoRan|soccle|websocket|原始听写|local-qa-project/i);
  const next = page();
  await next.edit();
  const learn = next.get('speech-learn');
  assert.match(learn.textContent, /墨染 → MoRan/);
  learn.click();
  assert.match(learn.textContent, /web soccle → WebSocket/);
  learn.click();
  assert.equal(learn.hidden, true);
  assert.deepEqual(next.tools.begin().words, ['MoRan', 'WebSocket']);
  assert.equal(next.tools.begin().correct('墨染 web soccle'), 'MoRan WebSocket');
  project = 'unrelated';
  assert.deepEqual(next.tools.begin().words, []);
  await next.edit();
  assert.equal(learn.hidden, true);
  assert.ok(data.has('morai:speech-edit-digests-v1'));
  const toggle = next.get('speech-use-learning');
  toggle.checked = false;
  toggle.dispatchEvent(new Event('change'));
  assert.equal(data.has('morai:speech-edit-digests-v1'), false);
});

function mockVoice(t, opts = {}, cold = false, prepareInput) {
  let ws, worklet, Processor, fallback;
  let micRequests = 0;
  const feedback = [];
  const node = () => ({ connect() {}, disconnect() {}, gain: {} });
  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    bufferedAmount = 0;
    sent = [];
    constructor(url) { super(); ws = this; this.url = url; }
    send(data) { this.sent.push(data); }
    close() { this.readyState = 3; }
    emit(type, text, extra) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type, text, ...extra }) })); }
  }
  runInNewContext(readFileSync(new URL('../public/voice-worklet.js', import.meta.url), 'utf8'), {
    AudioWorkletProcessor: class { port = {}; }, registerProcessor: (_, cls) => { Processor = cls; },
    sampleRate: 48000, Int16Array
  });
  class Worklet {
    constructor() {
      Object.assign(this, node());
      worklet = new Processor();
      this.port = { postMessage: data => queueMicrotask(() => worklet.port.onmessage({ data })) };
      worklet.port.postMessage = data => queueMicrotask(() => this.port.onmessage({ data }));
    }
  }
  class AudioContext {
    state = 'running';
    sampleRate = 48000;
    audioWorklet = cold === 'unsupported' ? null : {
      addModule: async () => {
        if (typeof cold === 'function') return cold();
        if (cold) await new Promise(() => {});
      }
    };
    createScriptProcessor = cold ? () => (fallback = node()) : undefined;
    createMediaStreamSource = node;
    createGain = node;
  }
  setGlobal(t, 'window', Object.assign(new EventTarget(), { isSecureContext: true, AudioContext }));
  setGlobal(t, 'document', new EventTarget());
  setGlobal(t, 'location', { protocol: 'https:', host: 'local.invalid' });
  setGlobal(t, 'navigator', { mediaDevices: { getUserMedia: async () => {
    micRequests++;
    return { getTracks: () => [] };
  } } });
  setGlobal(t, 'WebSocket', Socket);
  setGlobal(t, 'AudioWorkletNode', Worklet);
  const button = control(), input = control();
  input.form = new EventTarget();
  const voice = installVoice(button, input, text => feedback.push(text), assert.fail, {
    canStream: () => true, getDeliveryMode: () => 'hybrid', ...opts
  });
  t.after(() => voice.cancel({ releaseMic: true }));
  prepareInput?.(input);
  if (opts.getTriggerMode?.() === 'hold') {
    assert.equal(micRequests, 0);
    button.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'touch', pointerId: 1 }));
  } else button.click();
  return { button, input, voice, socket: () => ws, processor: () => worklet, fallback: () => fallback,
    micRequests: () => micRequests, feedback };
}

test('Voice 3 确认长按后才请求麦克风，音频模块冷启动和慢握手均保留首帧', async t => {
  let ready;
  const ui = mockVoice(t, { useVoice3: () => true, getTriggerMode: () => 'hold' },
    () => new Promise(resolve => { ready = resolve; }));
  assert.equal(ui.micRequests(), 0);
  await delay(250);
  assert.equal(ui.micRequests(), 1);
  assert.equal(ui.button.dataset.voiceState, 'recording');
  const ws = ui.socket();
  assert.match(ws.url, /hold=1/);
  const samples = new Float32Array(2048).fill(0.5);
  ui.fallback().onaudioprocess({ inputBuffer: { getChannelData: () => samples } });
  assert.deepEqual(ws.sent, []);
  ready();
  await delay(5);
  ws.emit('ready', '', { voice3: true });
  assert.equal(ws.sent.length, 1);
  assert.equal(new Int16Array(ws.sent[0])[0], Math.round(0.5 * 32767));
  assert.equal(ui.micRequests(), 1);
  ui.button.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 1 }));
  await delay(340);
  assert.equal(ws.sent.at(-1), JSON.stringify({ type: 'end' }));
  ws.emit('done');
});

for (const layout of ['bar', 'toolbar']) {
  test(layout + ' 隐藏整理按钮后自动整理录音，保留前面的手动草稿', async t => {
    const calls = [];
    const ui = mockVoice(t, {
      getLayoutMode: () => layout, getDeliveryMode: () => 'stream', hidePolishButton: () => true,
      polishText: async text => { calls.push(text); return { text: text.trim() + '。' }; }
    }, false, input => { input.value = '原稿。'; });
    await delay(10);
    const ws = ui.socket();
    ws.emit('ready');
    ws.emit('final', '把这句话整理一下');
    ws.emit('done');
    await delay(10);
    assert.deepEqual(calls, ['把这句话整理一下']);
    assert.equal(ui.input.value, '原稿。把这句话整理一下。');
  });
}

test('Voice 3 手机首次点击等待独立音频线程，不抢先启用主线程采集', async t => {
  let ready;
  const ui = mockVoice(t, { useVoice3: () => true }, () => new Promise(resolve => { ready = resolve; }));
  await delay(10);
  assert.equal(ui.micRequests(), 0);
  assert.equal(ui.fallback(), undefined);
  ready();
  await delay(10);
  assert.equal(ui.micRequests(), 1);
  assert.equal(ui.fallback(), undefined);
  assert.ok(ui.processor());
  ui.socket().emit('ready', '', { voice3: true });
  for (let i = 0; i < 23; i++) ui.processor().process([[new Float32Array(128).fill(0.25)]]);
  await delay(10);
  assert.equal(ui.socket().sent[0].byteLength, 1920);
});

test('Voice 3 在模块加载期间点取消，模块迟到也不会开启麦克风或上传', async t => {
  let ready;
  const ui = mockVoice(t, { useVoice3: () => true }, () => new Promise(resolve => { ready = resolve; }));
  await delay(10);
  ui.button.click();
  ready();
  await delay(10);
  assert.equal(ui.micRequests(), 0);
  assert.equal(ui.socket(), undefined);
  assert.equal(ui.processor(), undefined);
});

test('Voice 3 录音只属于原配对电脑和原对话，切换后不再接收旧稿', async t => {
  let scope = 'host/chat1';
  const ui = mockVoice(t, { useVoice3: () => true, localScope: () => scope });
  await delay(10);
  const ws = ui.socket();
  ws.emit('ready', '', { voice3: true });
  assert.equal(ui.voice.localActive, true);
  scope = 'host/chat2';
  assert.equal(ui.voice.localActive, false);
  ws.emit('final', '旧对话成稿');
  assert.equal(ui.input.value, '');
  assert.equal(ws.readyState, 3);
});

test('Voice 3 旧版采集允许持续静音，卡顿后交替重复旧音频时停止并保留已有文字', async t => {
  const ui = mockVoice(t, { useVoice3: () => true }, 'unsupported');
  await delay(10);
  const ws = ui.socket();
  ws.emit('ready', '', { voice3: true });
  const write = samples => ui.fallback().onaudioprocess({ inputBuffer: { getChannelData: () => samples } });
  const a = Float32Array.from({ length: 2048 }, (_, n) => Math.sin(n / 24));
  const b = Float32Array.from({ length: 2048 }, (_, n) => Math.cos(n / 45));
  const silent = new Float32Array(2048);
  await delay(190);
  for (let i = 0; i < 10; i++) write(silent);
  assert.equal(ws.readyState, 1);
  ws.emit('partial', '已经听到的部分');
  for (let i = 0; i < 5; i++) { write(a); write(b); }
  assert.equal(ws.readyState, 3);
  assert.equal(ui.input.value, '已经听到的部分');
  assert.match(ui.feedback.at(-1), /录音不完整/);
  assert(!ws.sent.some(frame => typeof frame === 'string'));
});

test('Voice 3 只改写自己的初稿，忽略过期停顿，收尾后不叠加云端精修', async t => {
  const reviewed = [];
  const ui = mockVoice(t, {
    useVoice3: () => true, canCloudRefine: () => true, getSpeechProvider: () => 'aliyun',
    canAutoPolish: () => true, polishText: assert.fail,
    speechTools: { begin: () => ({}), review: (...args) => reviewed.push(args), reset() {} }
  });
  await delay(10);
  const ws = ui.socket();
  assert.match(ws.url, /voice3=1/);
  assert.doesNotMatch(ws.url, /enhance/);
  ws.emit('ready', '', { voice3: true, autoStop: true });
  for (let i = 0; i < 375; i++) ui.processor().process([[new Float32Array(128).fill(0.25)]]);
  await delay(10);
  ws.emit('partial', '先定九份');
  assert.equal(ui.input.value, '先定九份');
  ws.emit('partial', '先定九份，还是七份');
  assert.equal(ui.input.value, '先定九份，还是七份');
  ws.emit('voiceEndpoint', '', { audioMs: 100 });
  await delay(340);
  assert(!ws.sent.some(packet => typeof packet === 'string'));
  ws.emit('voiceEndpoint', '', { audioMs: 940 });
  ws.emit('voiceEndpoint', '', { audioMs: 940 });
  await delay(340);
  assert(!ws.sent.some(packet => typeof packet === 'string'));
  ws.emit('partial', '先定九份，还是七份？', { refined: true });
  assert.equal(ui.input.value, '先定九份，还是七份？');
  ws.emit('partial', '先定九份，还是七份？就七份');
  assert.equal(ui.input.value, '先定九份，还是七份？就七份');
  ui.button.click();
  await delay(340);
  assert.deepEqual(ws.sent.filter(packet => typeof packet === 'string'), ['{"type":"end"}']);
  ws.emit('refining', '', { model: 'voice3' });
  ws.emit('final', '午餐定七份。', { whole: true });
  ws.emit('done', '', { original: '先定九份，还是七份', mode: 'edited' });
  assert.equal(ui.input.value, '午餐定七份。');
  assert.deepEqual(reviewed[0].slice(0, 3), [0, 6, '先定九份，还是七份']);
});

test('Voice 3 重连后更新原有预览，手动修改后阻止迟来的成稿覆盖', async t => {
  const ui = mockVoice(t, { useVoice3: () => true });
  await delay(10);
  const first = ui.socket();
  first.emit('ready', '', { voice3: true });
  first.emit('partial', '开会');
  first.dispatchEvent(new Event('close'));
  await delay(260);
  const second = ui.socket();
  assert.notEqual(first, second);
  second.emit('ready', '', { voice3: true });
  second.emit('partial', '开会的地点');
  assert.equal(ui.input.value, '开会的地点');
  ui.input.value = '我自己改成线上评审。';
  ui.input.dispatchEvent(new Event('input'));
  first.emit('final', '前一轮迟到的结果');
  second.emit('final', '线下开会。');
  second.emit('done', '', { original: '开会的地点' });
  assert.equal(ui.input.value, '我自己改成线上评审。');
});

test('Voice 3 临时预览期间提交不能发送未核实文字，失败后恢复原选区', async t => {
  const ui = mockVoice(t, { useVoice3: () => true }, false, input => {
    input.value = '请确认旧时间再通知';
    document.activeElement = input;
    input.selectionStart = 3;
    input.selectionEnd = 6;
    input.setSelectionRange = (a,b) => { input.selectionStart = a; input.selectionEnd = b; };
  });
  let sent = 0;
  ui.input.form.addEventListener('submit', () => sent++);
  await delay(10);
  const ws = ui.socket();
  ws.emit('ready', '', { voice3: true, warming: true });
  ws.emit('preview', '周六');
  ws.emit('preview', '周六上午');
  assert.equal(ui.input.value, '请确认周六上午再通知');
  const submit = new Event('submit', { cancelable: true });
  ui.input.form.dispatchEvent(submit);
  assert.equal(submit.defaultPrevented, true);
  assert.equal(sent, 0);
  ws.emit('error', '', { error: '断开连接' });
  assert.equal(ui.input.value, '请确认旧时间再通知');
  assert.deepEqual([ui.input.selectionStart, ui.input.selectionEnd], [3, 6]);
  assert.equal(sent, 0);
});

test('Voice 3 快速预览覆盖同一位置，迟到的临时结果不能替换主模型', async t => {
  const ui = mockVoice(t, { useVoice3: () => true });
  await delay(10);
  const ws = ui.socket();
  ws.emit('ready', '', { voice3: true, warming: true });
  ws.emit('preview', '下周一上午九点');
  assert.equal(ui.input.value, '下周一上午九点');
  ws.emit('partial', '周三下午两点');
  ws.emit('preview', '下周一上午九点半');
  assert.equal(ui.input.value, '周三下午两点');
  ws.emit('final', '周三下午 2:00。');
  ws.emit('done', '', { original: '周三下午两点' });
  assert.equal(ui.input.value, '周三下午 2:00。');
});

for (const action of ['cancel', 'error', 'empty', 'manual']) {
  test('Voice 3 临时预览不作为成稿保留，并尊重手动输入 ' + action, async t => {
    const ui = mockVoice(t, { useVoice3: () => true });
    await delay(10);
    const ws = ui.socket();
    ws.emit('ready', '', { voice3: true, warming: true });
    ws.emit('preview', '临时预览');
    assert.equal(ui.input.value, '临时预览');
    if (action === 'manual') {
      ui.input.value = '手动修改';
      ui.input.dispatchEvent(new Event('input'));
    }
    if (action === 'cancel') ui.voice.cancel();
    else if (action === 'empty') ws.emit('done', '', { original: '' });
    else ws.emit('error', '', { error: '录音失败' });
    assert.equal(ui.input.value, action === 'manual' ? '手动修改' : '');
  });
}

test('Voice 3 整段上屏模式隐藏中间预览，仅在最后写入一次', async t => {
  const ui = mockVoice(t, { useVoice3: () => true, getDeliveryMode: () => 'whole' });
  await delay(10);
  const ws = ui.socket();
  ws.emit('ready', '', { voice3: true });
  ws.emit('preview', '说把');
  ws.emit('partial', '说把四B');
  assert.equal(ui.input.value, '');
  ws.emit('final', '说吧 4B');
  ws.emit('done', '', { original: '说把四B' });
  assert.equal(ui.input.value, '说吧 4B');
});

test('冷启动工作模块未加载时先捕获开头的音频，热词走连接后的消息', async t => {
  let received;
  const context = { thread: 'local-project', words: ['Vue3'] };
  const ui = mockVoice(t, { speechTools: {
    begin: () => ({ context, extend: terms => { received = terms; }, correct: text => text }),
    reset() {}
  } }, true);
  await delay(5);
  const ws = ui.socket();
  assert.doesNotMatch(ws.url, /local-project|Vue3/);
  ws.dispatchEvent(new Event('open'));
  assert.deepEqual(JSON.parse(ws.sent[0]), { type: 'context', ...context });
  const samples = new Float32Array(2048);
  samples[0] = 0.6;
  ui.fallback().onaudioprocess({ inputBuffer: { getChannelData: () => samples } });
  assert.equal(ws.sent.length, 1);
  ws.emit('ready', '', { terms: ['GitHub'] });
  assert.deepEqual(received, ['GitHub']);
  assert.equal(new Int16Array(ws.sent[1])[0], Math.round(0.6 * 32767));
});

test('48 kHz 采集的 1 秒音频完整送达，慢握手时最后 640 个采样先于唯一的 end', async t => {
  const ui = mockVoice(t);
  await delay(10);
  for (let i = 0; i < 375; i++) ui.processor().process([[new Float32Array(128).fill(0.25)]]);
  await delay(5);
  assert.equal(ui.processor().offset, 640);
  ui.button.click();
  await delay(340);
  const ws = ui.socket();
  assert.equal(ws.sent.length, 0);
  ws.emit('ready');
  await delay(10);
  assert.equal(ws.sent.at(-1), JSON.stringify({ type: 'end' }));
  assert.equal(ws.sent.slice(0, -1).reduce((n, frame) => n + frame.byteLength / 2, 0), 16000);
  assert.equal(ui.processor().offset, 0);
  ws.emit('done');
});

test('断线只补传未确认的语音，保留上一句和原草稿，丢弃旧连接的迟到消息', async t => {
  const ui = mockVoice(t);
  await delay(10);
  const first = ui.socket();
  first.emit('ready');
  ui.input.value = '前文。';
  const produce = async () => {
    for (let i = 0; i < 23; i++) ui.processor().process([[new Float32Array(128).fill(0.25)]]);
    await delay(5);
  };
  await produce();
  first.emit('final', '先备份。', { frame: 1 });
  await produce();
  first.emit('partial', '再');
  first.dispatchEvent(new Event('close'));
  first.emit('final', '错误的迟到消息');
  await produce();
  await delay(240);
  const second = ui.socket();
  assert.notEqual(second, first);
  second.emit('ready');
  assert.equal(second.sent.length, 2);
  second.emit('partial', '再检查');
  second.emit('final', '再检查。');
  second.emit('replace', '再检查。');
  second.emit('done');
  assert.equal(ui.input.value, '前文。先备份。再检查。');
});

test('停顿纠错只覆盖对应的片段，调整后续光标，重复、手改、取消后消息均忽略', async t => {
  const ui = mockVoice(t);
  await delay(10);
  const ws = ui.socket();
  ws.emit('ready', '', { pauseRefine: true });
  ui.input.value = '开头。';
  ws.emit('partial', '语音');
  ws.emit('final', '语音输入。', { frame: 8 });
  ws.emit('final', '接下来校队。', { frame: 16, paragraphBreak: true });
  ws.emit('partial', '第三', { paragraphBreak: true });
  ws.emit('revision', '语音输入更流畅。', { frame: 8 });
  assert.equal(ui.input.value, '开头。语音输入更流畅。\n接下来校队。\n第三');
  ws.emit('revision', '校对。', { frame: 16 });
  ws.emit('revision', '重复修正。', { frame: 16 });
  ws.emit('partial', '第三段');
  assert.equal(ui.input.value, '开头。语音输入更流畅。\n校对。\n第三段');
  ws.emit('final', '第三段。', { frame: 24 });
  ui.input.value = '手改。' + ui.input.value;
  ui.input.dispatchEvent(new Event('input'));
  ws.emit('revision', '迟到的结果。', { frame: 24 });
  ui.voice.cancel();
  ws.emit('revision', '取消后的结果。', { frame: 24 });
  assert.equal(ui.input.value, '手改。开头。语音输入更流畅。\n校对。\n第三段。');
});

test('取消录音后不再重连或补传', async t => {
  const ui = mockVoice(t);
  await delay(10);
  const first = ui.socket();
  first.emit('ready');
  first.dispatchEvent(new Event('close'));
  ui.voice.cancel();
  await delay(250);
  assert.equal(ui.socket(), first);
});

test('补传等待中手动编辑会保留文字并撤销重连', async t => {
  const ui = mockVoice(t);
  await delay(10);
  const ws = ui.socket();
  ws.emit('ready');
  ws.emit('partial', '待确认');
  ws.dispatchEvent(new Event('close'));
  ui.input.value = '改过的文字';
  ui.input.dispatchEvent(new Event('input'));
  await delay(240);
  assert.equal(ui.socket(), ws);
  assert.equal(ui.input.value, '改过的文字');
});

test('安卓手机流式听写在后文上屏时精修前段，保留原始稿、延迟统计并隔离网络', async t => {
  let done, emit, review, timing, options;
  const ui = mockVoice(t, {
    phoneSpeech: { mode: 'balanced', prepare: async () => ({ mode: 'balanced', model: 'paraformer', share: false }) },
    useDictation: () => true, canAutoPolish: () => true, canCloudRefine: () => true,
    canPreviewPolish: () => true, polishText: assert.fail, onTiming: value => { timing = value; },
    speechTools: { begin: () => ({ id: 'current', words: ['MORAI'], correct: value => value }),
      review: (...args) => { review = args; }, reset() {} }
  });
  window.__moraiAndroid = {
    listenLocal: (params, receive) => new Promise(resolve => { options = params; emit = receive; done = resolve; }),
    stopDictation: () => done()
  };
  await delay(5);
  assert.equal(options.share, false);
  assert.equal(options.focus, 'standard');
  assert.deepEqual(options.hotwords, ['MORAI']);
  emit({ type: 'ready', refine: true });
  emit({ type: 'partial', text: '先说' });
  assert.equal(ui.input.value, '先说');
  emit({ type: 'final', text: '请看当前校果', frame: 1 });
  emit({ type: 'partial', text: '端口', gap: 2000 });
  emit({ type: 'revision', text: '请看当前的效果。', frame: 1, elapsed: 1190 });
  assert.equal(ui.input.value, '请看当前的效果。\n端口');
  emit({ type: 'final', text: '端口改成幺八零八幺', frame: 2, gap: 2000 });
  emit({ type: 'revision', text: '端口改成 1808。', frame: 2 });
  ui.button.click();
  await delay(220);
  assert.equal(ui.input.value, '请看当前的效果。\n端口改成 18081。');
  assert.deepEqual(review, [0, ui.input.value.length, '请看当前校果\n端口改成幺八零八幺', 'current']);
  assert.equal(timing.revision, 1190);
  assert.ok(timing.first >= 0 && timing.stop >= 0);
  assert.equal(ui.socket(), undefined);
});

for (const resumed of [false, true]) {
  test('安卓刚确认停顿后可直接停止，接着说话时保留录音尾部 ' + resumed, async t => {
    let emit, done, stopped = false;
    const ui = mockVoice(t, {
      phoneSpeech: { mode: 'fast', prepare: async () => ({ mode: 'fast', model: 'xasr160', share: false }) },
      useDictation: () => true
    });
    window.__moraiAndroid = {
      listenLocal: (_, send) => new Promise(resolve => { emit = send; done = resolve; }),
      stopDictation: () => { stopped = true; done({}); }
    };
    await delay(10);
    emit({type:'ready'});
    emit({type:'final', text:'请看当前的效果。', quiet:512, frame:1});
    if (resumed) emit({type:'partial', text:'继续'});
    ui.button.click();
    await delay(60);
    assert.equal(stopped, !resumed);
    if (resumed) await delay(160);
    assert.equal(stopped, true);
  });
}

for (const delivery of ['hybrid','whole']) {
  test('安卓用音频区间区分重复片段和主动重读 ' + delivery, async t => {
    let emit, done, timing;
    const ui = mockVoice(t, {
      phoneSpeech:{ mode:'fast', prepare:async()=>({mode:'fast',model:'xasr160',share:false}) },
      getDeliveryMode:()=>delivery, useDictation:()=>true, onTiming:x=>timing=x,
      speechTools:{begin:()=>({correct:t=>t}), review(){},reset(){}}
    });
    window.__moraiAndroid = {
      listenLocal:(_,send)=>new Promise(resolve=>{emit=send;done=resolve}),stopDictation(){}
    };
    await delay(12);
    const line = '表达自己的想法，但是我并没有结束这次语音输入。所以系统应该保留前面已经识别完成的内容，并且根据上下文自然地衔接后面的文字。';
    const next = '我希望即使周围有人聊天，也可以继续说话。';
    const final = (frame,start,text=line)=>emit({type:'final',text,frame,audioStartMs:start,audioEndMs:start+8000});
    emit({type:'ready'});
    final(1,0);
    final(2,0);
    final(3,9100);
    final(4,18000,next);
    emit({type:'revision',frame:4,text:line+next,elapsed:530});
    done({});
    await delay(15);
    assert.equal(ui.input.value.match(/表达自己的想法/g)?.length,2);
    assert.equal(ui.input.value.match(/周围有人聊天/g)?.length,1);
    assert.equal(timing.capture.retainedRepeats,1);
    assert.equal(timing.capture.removedRepeats,2);
    assert.deepEqual(timing.capture.segmentLog.map(row=>row.repeat),[undefined,'replayed','retained','review']);
  });
}

test('手机停顿可以复用电脑提前解码，开口续说或低音量尾字须重新精修',async()=>{
  for(const tail of [0,.005,.25]) {
    let runs = 0;
    const review = {};
    const pass = collectUtterances(async ()=>'结果'+ ++runs,undefined,{phone:true, idle:()=>true, review});
    pass.push(new Float32Array(32000).fill(.1));
    pass.push(new Float32Array(5120),320);
    pass.prepare(320);
    assert.equal(runs,1);
    pass.push(new Float32Array(2560).fill(tail), tail === .25 ? 0 : 480);
    pass.commit(true);
    assert.deepEqual(await pass.finish(),[tail ? '结果2' : '结果1']);
    assert.equal(Boolean(review.prefetched),!tail);
  }
  const occupied=collectUtterances(assert.fail,undefined,{phone:true,idle:()=>false});
  occupied.push(new Float32Array(32000));
  occupied.prepare(480);
  occupied.cancel();
});

for (const mode of ['hybrid', 'whole', 'manual', 'disabled', 'changed']) {
  test('安卓精确过滤插话后主讲人前后文和原稿均可用 ' + mode, async t => {
    let done, emit, review, timing;
    const ui = mockVoice(t, {
      phoneSpeech: { mode: 'fast', prepare: async () => ({ mode: 'fast', model: 'xasr160', share: false,
        speakerCheck: true, speakerFilter: mode !== 'disabled' }) },
      useDictation: () => true, getDeliveryMode: () => mode === 'whole' ? 'whole' : 'hybrid',
      onTiming: value => { timing = value; },
      speechTools: { begin: () => ({ words: [], correct: value => value }),
        review: (...args) => { review = args; }, reset() {} }
    });
    window.__moraiAndroid = {
      listenLocal: (_, send) => new Promise(resolve => { emit = send; done = resolve; }),
      stopDictation() {}
    };
    await delay(10);
    const raw = '今天阳光很好，旁边有人聊天，继续欣赏美景。';
    const start = raw.indexOf('旁边'), end = raw.indexOf('，继续');
    emit({ type:'ready' });
    emit({ type:'partial', text:'今天阳光' });
    if (mode !== 'whole') assert.equal(ui.input.value, '今天阳光');
    emit({ type:'final', text:raw, frame:1 });
    if (mode === 'changed') {
      emit({type:'revision', text:'今天阳光很好，旁边有人说话，继续欣赏美景。', frame:1});
      assert.match(ui.input.value, /旁边有人说话/);
    }
    if (mode === 'manual') {
      ui.input.value = '已改过内容。';
      ui.input.dispatchEvent(new Event('input'));
    }
    done({ speakerCuts:[{frame:1,start,end}], filteredFrames:[], speakerCompared:1, speakerChanges:1,
      speakerWindows:9, micMs:15, onsetMs:30, firstDecodeMs:602 });
    await delay(15);
    assert.equal(timing.capture.speakerWindows, 9);
    assert.ok(timing.readyMs >= 0 && timing.prepareMs >= 0);
    assert.equal(timing.capture.speakerCuts, undefined);
    if (mode === 'manual') {
      assert.equal(ui.input.value, '已改过内容。');
      assert.equal(review, undefined);
      return;
    }
    assert.equal(review[2],raw);
    if (mode === 'disabled' || mode === 'changed') assert.match(ui.input.value, /旁边/);
    else {
      assert.equal(ui.input.value, '今天阳光很好，继续欣赏美景。');
      assert.equal(timing.capture.speakerPartial,1);
      assert.equal(timing.capture.speakerFiltered,1);
      assert.equal(review[1], ui.input.value.length);
    }
  });
}

for (const mode of ['stream', 'hybrid', 'whole', 'manual', 'off']) {
  test('安卓主讲人过滤保留精修和可恢复原稿，保护手改与未授权场景 ' + mode, async t => {
    let done, emit, review, timing;
    const ui = mockVoice(t, {
      phoneSpeech: { mode: 'balanced', prepare: async () => ({ mode: 'balanced', model: 'xasr160', share: false,
        speakerCheck: true, speakerFilter: mode !== 'off' }) },
      useDictation: () => true, getDeliveryMode: () => ['whole', 'stream'].includes(mode) ? mode : 'hybrid',
      onTiming: value => { timing = value; },
      speechTools: { begin: () => ({ words: [], correct: value => value }),
        review: (...args) => { review = args; }, reset() {} }
    });
    window.__moraiAndroid = {
      listenLocal: (_, send) => new Promise(resolve => { emit = send; done = resolve; }),
      stopDictation: () => done()
    };
    await delay(10);
    emit({ type: 'ready', refine: true });
    emit({ type: 'final', text: '请看当前校果。', frame: 1 });
    emit({ type: 'final', text: '明天下午去买水果。', frame: 2 });
    emit({ type: 'final', text: '继续说话。', frame: 3 });
    emit({ type: 'revision', text: '请看当前的效果。', frame: 1 });
    emit({ type: 'revision', text: '明天下午一起去买水果。', frame: 2 });
    if (mode === 'manual') {
      ui.input.value = '这是我手动修改的。';
      ui.input.dispatchEvent(new Event('input'));
    }
    done({ filteredFrames: [1, 2, 2, 9], speakerCompared: 2, speakerChanges: 1 });
    await delay(10);
    if (mode === 'manual') {
      assert.equal(ui.input.value, '这是我手动修改的。');
      assert.equal(review, undefined);
      return;
    }
    assert.equal(review[2], '请看当前校果。明天下午去买水果。继续说话。');
    assert.equal(review[1], ui.input.value.length);
    if (mode === 'off') assert.match(ui.input.value, /买水果/);
    else {
      assert.equal(ui.input.value, '请看当前的效果。继续说话。');
      assert.equal(timing.capture.speakerFiltered, 1);
    }
  });
}

test('手机整段听写与高精度协同按段传音，切换配对设备后立即放弃传输', async t => {
  let emit, done, focus, consent = true;
  const ui = mockVoice(t, {
    phoneSpeech: { mode: 'paired', prepare: async () => ({ mode: 'paired', model: 'zipformer', share: true, canShare: () => consent }) },
    getVoiceFocus: () => 'strong',
    useDictation: () => true, getDeliveryMode: () => 'whole', polishText: assert.fail
  });
  window.__moraiAndroid = {
    listenLocal: (options, send) => new Promise(resolve => { focus = options.focus; emit = send; done = resolve; }),
    stopDictation: () => done()
  };
  await delay(5);
  assert.equal(focus, 'strong');
  emit({ type: 'ready' });
  emit({ type: 'final', text: '当前的校果', frame: 1, audio: 'AQIDBA==' });
  const first = ui.socket();
  assert.match(first.url, /transcribe\/stream\?delivery=hybrid/);
  first.emit('ready');
  assert.deepEqual([...new Uint8Array(first.sent[0])], [1, 2, 3, 4]);
  first.emit('replace', '当前的效果。');
  first.emit('done');
  await delay(0);
  assert.equal(ui.input.value, '');
  emit({ type: 'final', text: '不要推送', gap: 2000, frame: 2, audio: 'AQIDBA==' });
  const second = ui.socket();
  consent = false;
  second.emit('ready');
  assert.equal(second.sent.length, 0);
  done();
  await delay(5);
  assert.equal(ui.input.value, '当前的效果。\n不要推送。');
});

test('安卓手改实时草稿后，迟到的原文和复核结果都不覆盖编辑', async t => {
  let emit, done;
  const ui = mockVoice(t, {
    phoneSpeech: { mode: 'fast', prepare: async () => ({ mode: 'fast', model: 'zipformer', share: false }) },
    useDictation: () => true, getDeliveryMode: () => 'stream', polishText: assert.fail
  });
  window.__moraiAndroid = {
    listenLocal: (_, send) => new Promise(resolve => { emit = send; done = resolve; }),
    stopDictation: () => done()
  };
  await delay(5);
  emit({ type: 'ready' });
  emit({ type: 'partial', text: '实时草稿' });
  ui.input.value = '手动输入。';
  ui.input.selectionStart = ui.input.selectionEnd = ui.input.value.length;
  ui.input.dispatchEvent(new Event('input'));
  emit({ type: 'final', text: '实时草稿', frame: 1 });
  emit({ type: 'revision', text: '实时稿件', frame: 1 });
  emit({ type: 'final', text: '下一句继续', frame: 2 });
  done();
  await delay(5);
  assert.equal(ui.input.value, '手动输入。下一句继续。');
  assert.equal(ui.socket(), undefined);
});

test('手机端只接受回听也确认的端口末位，拒绝单次精修改号', async t => {
  let emit, done;
  const ui = mockVoice(t, {
    phoneSpeech: { mode: 'balanced', prepare: async () => ({ mode: 'balanced', model: 'zipformer', share: false }) },
    useDictation: () => true, polishText: assert.fail
  });
  window.__moraiAndroid = {
    listenLocal: (_, send) => new Promise(resolve => { emit = send; done = resolve; }),
    stopDictation: () => done()
  };
  await delay(5);
  emit({ type: 'ready', refine: true });
  emit({ type: 'final', text: '端口改成 1808', frame: 1 });
  emit({ type: 'revision', text: '端口改成 18081', frame: 1, replay: '端口改成幺八零八幺' });
  emit({ type: 'final', text: '端口改成 1808', frame: 2, gap: 1850 });
  emit({ type: 'revision', text: '端口改成 18081', frame: 2, replay: '端口改成幺八零八零' });
  done();
  await delay(5);
  assert.equal(ui.input.value, '端口改成 18081。\n端口改成 1808。');
});

test('Android 系统返回单句或静音超时后继续听写，手动停止保留两段结果', async t => {
  const input = control(), button = control();
  const calls = [];
  setGlobal(t, 'document', new EventTarget());
  setGlobal(t, 'window', Object.assign(new EventTarget(), { __moraiAndroid: {
    dictate({ partial }) {
      const call = Promise.withResolvers();
      calls.push({ ...call, partial });
      return call.promise;
    },
    stopDictation: () => calls.at(-1).resolve('然后检查通知')
  } }));
  installVoice(button, input, () => {}, assert.fail, { useDictation: () => true });
  button.click();
  calls[0].resolve('嗯明天上午开会');
  await delay(250);
  assert.equal(input.value, '明天上午开会。');
  calls[1].reject(Error('没有听清，请再说一次。'));
  await delay(250);
  calls[2].partial('然后');
  calls[0].partial('迟到的上一段');
  assert.equal(input.value, '明天上午开会。然后');
  button.click();
  await delay(250);
  assert.equal(input.value, '明天上午开会。然后检查通知。');
  assert.equal(calls.length, 3);
  assert.equal(button.dataset.voiceState, '');
});

test('Android 离线听写共享热词、局部预览和文字整理，不调用网络精修', async t => {
  let done;
  const input = control(), button = control();
  setGlobal(t, 'document', new EventTarget());
  setGlobal(t, 'window', Object.assign(new EventTarget(), { __moraiAndroid: {
    dictate({ partial, hotwords }) {
      assert.deepEqual(hotwords, ['MORAI']);
      partial('端口');
      return new Promise(resolve => { done = resolve; });
    }
  } }));
  installVoice(button, input, () => {}, assert.fail, {
    useDictation: () => true, canAutoPolish: () => true, polishText: assert.fail,
    speechTools: { begin: () => ({ words: ['MORAI'], correct: x => x }), review() {} }
  });
  button.click();
  assert.equal(input.value, '端口');
  button.click();
  done('端口设为幺八零八零。接下来我们测试录音。');
  await delay(5);
  assert.equal(input.value, '端口设为 18080。\n接下来我们测试录音。');
});

test('Android 本机离线听写修正英文近音和重复字，保留原始文本用于撤销', async t => {
  const raw = '看看 get up 上的开源项目。还有一个问题，连接 web soccle 时会莫名名其妙的消失。';
  const input = control(), button = control();
  let review, calls = 0;
  setGlobal(t, 'document', new EventTarget());
  setGlobal(t, 'window', Object.assign(new EventTarget(), { __moraiAndroid: { dictate: async () => raw } }));
  installVoice(button, input, () => {}, () => { calls++; }, {
    useDictation: () => true, canAutoPolish: () => true, polishText: () => { calls++; },
    speechTools: { begin: () => ({ id: 'mobile', correct: projectCorrector('GitHub WebSocket') }),
      review: (...args) => { review = args; } }
  });
  button.click();
  button.click();
  await delay(5);
  assert.equal(input.value, '看看 GitHub 上的开源项目。\n还有一个问题，连接 WebSocket 时会莫名其妙地消失。');
  assert.deepEqual(review, [0, input.value.length, raw, 'mobile']);
  assert.equal(calls, 0);
});

test('分段在迟到的预览、整段替换和 AI 整理后保留，手改草稿不覆盖', async t => {
  let resolve;
  const ui = mockVoice(t, {
    canAutoPolish: () => true,
    polishText: () => new Promise(done => { resolve = done; })
  });
  await delay(10);
  const ws = ui.socket();
  ws.emit('ready');
  ws.emit('final', '这是开头。');
  ws.emit('partial', '另外');
  ws.emit('partial', '另外新版本', { paragraphBreak: true });
  ws.emit('final', '另外新版本也要测试。', { paragraphBreak: true });
  const draft = '这是开头。\n另外新版本也要测试。';
  assert.equal(ui.input.value, draft);
  ws.emit('replace', draft);
  ws.emit('done');
  resolve({ text: '这是开头。另外，新版本也要测试。' });
  await delay(10);
  assert.equal(ui.input.value, '这是开头。\n另外，新版本也要测试。');
  ui.button.click();
  await delay(10);
  const next = ui.socket();
  next.emit('ready');
  next.emit('final', '新的草稿。\n另一段话。');
  next.emit('done');
  ui.input.value = '手工修改的段落。\n不应被覆盖。';
  ui.input.dispatchEvent(new Event('input'));
  resolve({ text: '新的草稿。另一段话。' });
  await delay(10);
  assert.equal(ui.input.value, '手工修改的段落。\n不应被覆盖。');
});

test('松手时复用仍在运行的本机整理请求，不发起第二次请求', async t => {
  let complete, calls = 0;
  const ui = mockVoice(t, {
    canAutoPolish: () => true, canPreviewPolish: () => true, pausePolishDelayMs: 100,
    polishText: async (text, signal) => {
      calls++;
      return new Promise(resolve => { complete = () => resolve({ text: signal.aborted ? '' : text + '。' }); });
    }
  });
  await delay(10);
  const ws = ui.socket();
  ws.emit('ready');
  ws.emit('final', '检查登录');
  await delay(140);
  ws.emit('replace', '检查登录');
  ws.emit('done');
  assert.equal(calls, 1);
  complete();
  await delay(10);
  assert.equal(ui.input.value, '检查登录。');
});

test('本机 AI 提前整理复用等价的句末标点，切换会话后迟到的结果失效', async t => {
  const calls = [];
  let resolve;
  const ui = mockVoice(t, {
    canAutoPolish: () => true, canPreviewPolish: () => true, pausePolishDelayMs: 100,
    polishText: async (text, signal, opts) => {
      calls.push({ text, signal, opts });
      if (calls.length === 1) return { text: '检查登录。' };
      return new Promise(done => { resolve = done; });
    }
  });
  await delay(10);
  const ws = ui.socket();
  ws.emit('ready');
  ws.emit('final', '检查登录');
  await delay(140);
  assert.equal(calls[0].opts.localPreview, true);
  assert.equal(ui.input.value, '检查登录');
  ws.emit('replace', '检查登录。');
  ws.emit('done');
  await delay(5);
  assert.equal(calls.length, 1);
  assert.equal(ui.input.value, '检查登录。');
  ui.input.value = '';
  ui.button.click();
  await delay(10);
  ui.socket().emit('ready');
  ui.socket().emit('final', '检查文件');
  ui.socket().emit('done');
  assert.equal(calls.length, 2);
  ui.voice.cancel();
  assert.equal(calls[1].signal.aborted, true);
  resolve({ text: '检查文件。' });
  await delay(5);
  assert.equal(ui.input.value, '检查文件');
});
