import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { chromium, devices } from 'playwright-core';
import { createRelayServer } from '../relay-server/server.mjs';
import { answerPayload, questionReplies, questionReplyView } from '../lib/questions.mjs';
import { questionGroups, transcript } from '../lib/transcript.mjs';

const chrome = [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'
].find(existsSync);

test('on mobile only selected questions collapse, with edit and retry until submission succeeds', { skip: !chrome }, async t => {
  const server = createRelayServer({ accessToken: 'questions-fixture', staticDir: '', logger: { log() {} } });
  const { port } = await server.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage(devices['Pixel 7']);
  page.setDefaultTimeout(5000);
  await page.route('**/app.js?*', route => route.abort());
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.evaluate(async () => {
    const { installQuestions } = await import('/questions.js');
    const panel = document.querySelector('#questions');
    document.body.replaceChildren(panel);
    window.answers = [];
    const render = installQuestions(panel, async (thread, key, answers) => {
      window.answers.push(answers);
      if (window.answers.length === 1) throw new Error('网络中断');
    });
    window.refresh = () => render('test', [{ key: 'one', questions: [
      { id: 'color', title: '颜色', options: [{ label: '红' }, { label: '蓝' }], custom: true },
      { id: 'note', title: '备注', options: [], custom: true }
    ] }]);
    window.refresh();
  });
  const submit = page.getByRole('button', { name: '提交答案' });
  await page.getByText('红', { exact: true }).tap();
  await page.evaluate(() => window.refresh());
  assert.equal(await page.locator('fieldset:visible').count(), 1);
  assert.equal(await submit.isDisabled(), true);
  await page.getByRole('button', { name: '修改第 1 题，红' }).tap();
  await page.getByText('蓝', { exact: true }).tap();
  await page.getByLabel('备注（自填答案）').fill('保留');
  assert.deepEqual(await page.evaluate(() => window.answers), []);
  await submit.tap();
  await page.getByText('网络中断').waitFor();
  await submit.tap();
  await page.evaluate(() => window.refresh());
  assert.equal(await page.locator('#questions').isHidden(), true);
  assert.deepEqual(await page.evaluate(() => window.answers), Array(2).fill({ color: '蓝', note: '保留' }));
});

test('native questions belong to the current thread and only advertised methods are actionable', () => {
  const questions = [
    { id: 'drink', question: '选饮品', options: [{ label: '茶', description: '热饮' }] },
    { id: '__proto__', question: '备注', isSecret: true, options: null }
  ];
  const request = { method: 'item/tool/requestUserInput', id: 7, params: { threadId: 'one', turnId: 't1', itemId: 'i1', questions } };
  const state = { id: 'one', requests: [request,
    { ...request, id: 8, params: { ...request.params, threadId: 'two' } },
    { method: 'unsupported', id: 9 }] };
  const { questions: groups, otherRequests } = transcript(state);
  assert.equal(groups.length, 1);
  assert.equal(otherRequests, 2);
  assert.equal(transcript(state, undefined, false).otherRequests, 3);
  assert.equal(questionGroups(state, false).length, 0);
  const [group] = groups;
  assert.equal(group.questions[1].secret, true);
  const answers = { drink: '茶', ['__proto__']: '少糖' };
  assert.deepEqual(answerPayload(group, answers), { answers: { drink: { answers: ['茶'] }, ['__proto__']: { answers: ['少糖'] } } });
  for (const invalid of [{}, { drink: '茶' }, { ...answers, drink: '水' }, { ...answers, extra: 'ignored' }]) {
    assert.throws(() => answerPayload(group, invalid));
  }
  assert.equal(questionGroups({ ...state, requests: [] }, true).length, 0);
});

test('async answers retain desktop question identities, accept custom text and remove only answered questions', () => {
  const ask = { type: 'agentMessage', id: 'item', questions: [{ title: '颜色', options: ['红', '绿'] }, { title: '备注' }] };
  const state = { id: 'one', turns: [{ id: 't', status: 'completed', items: [ask] }] };
  const [group] = questionGroups(state, false);
  assert.equal(group.questions.length, 2);
  assert.notEqual(questionGroups({ ...state, id: 'fork' }, false)[0].key, group.key);
  const [color, note] = group.questions;
  const payload = answerPayload(group, { [color.id]: '蓝', [note.id]: '两行\n文字' });
  const first = { questionItemId: color.id, question: '颜色', answer: '蓝' };
  const second = { questionItemId: note.id, question: '备注', answer: '两行\n文字' };
  assert.deepEqual(JSON.parse(payload.split('\n')[1]), [first, second]);
  assert.equal(color.id, JSON.stringify(['request_user_input_async', 'item', 0]));
  const partial = payload.replace(JSON.stringify([first, second]), JSON.stringify([first]));
  const steer = { type: 'steeringUserMessage', id: 'reply', status: 'rejected', input: [{ type: 'text', text: partial }] };
  state.turns[0].items.push(steer);
  assert.equal(questionGroups(state)[0].questions.length, 2);
  steer.status = 'accepted';
  assert.deepEqual(questionGroups(state)[0].questions.map(q => q.id), [note.id]);
  state.turns.push({ id: 'later', items: [{ type: 'userMessage', id: 'both', content: [{ type: 'text', text: payload }] }] });
  assert.equal(questionGroups(state).length, 0);
  assert.equal(transcript(state).items.at(-1).text, '颜色：蓝\n备注：两行\n文字');
  state.turns.at(-1).items[0].content[0].text = '新的独立消息';
  assert.equal(questionGroups(state).length, 0);
});

test('secret question results stay masked in history', () => {
  const item = { id: 'reply', type: 'userInputResponse', completed: true, questions: [{ id: 'note', question: '备注', isSecret: true }], answers: { note: ['test-secret'] } };
  assert.equal(transcript({ turns: [{ items: [item] }] }).items[0].text, '备注：已填写');
});

test('question replies decode the protocol envelope while preserving the actual answer', () => {
  const rows = [{
    questionItemId: JSON.stringify(['request_user_input_async', 'fixture', 0]),
    question: '保留历史流水吗？',
    answer: '保留历史流水，拦截删除\n保留 D:\\reports\\[old].xlsx 和 <原文>'
  }];
  const body = JSON.stringify(rows);
  const envelope = (payload, start = '<', end = '>') =>
    start + 'send_user_message_question_reply' + end + '\n' + payload + '\n' + start + '/send_user_message_question_reply' + end;
  const escaped = body.replaceAll('\\', '\\\\\\\\');
  const html = body.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  for (const value of [
    envelope(body), envelope(JSON.stringify(body)), envelope(escaped, '\\\\\\<'),
    envelope(body.replace(/[!-/:-@[-`{-~]/g, '\\$&'), '\\<'),
    envelope(html, '&lt;', '&gt;'), envelope(html, '&#x3c;', '&#62;')
  ]) {
    assert.deepEqual(questionReplies(value), rows);
    const displayed = questionReplyView(value);
    assert.deepEqual(displayed.questionReplies, [{ question: rows[0].question, answer: rows[0].answer }]);
    assert.equal(displayed.text, rows[0].question + '：' + rows[0].answer);
  }
  const codeExample = '```text\n' + envelope(body) + '\n```';
  assert.deepEqual(questionReplyView(codeExample), { text: codeExample });
  const malformed = envelope('[{"answer":"MORAI"}]');
  assert.deepEqual(questionReplyView(malformed), { text: malformed });
});
