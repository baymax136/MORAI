import assert from 'node:assert/strict';
import test from 'node:test';
import { chatFollowUpContext, followUpContext, generateFollowUps, localFollowUps } from '../lib/follow-up.mjs';

test('follow-up generation receives dialogue and runs in a separate tool-free temporary turn', async () => {
  const context = followUpContext([
    { kind: 'userMessage', text: 'Test the theme toggle' },
    { kind: 'reasoning', text: 'Internal process' },
    { kind: 'agentMessage', phase: 'commentary', text: 'Checking the test' },
    { kind: 'tool', text: 'Tool output' },
    { kind: 'agentMessage', phase: 'final_answer', text: 'Desktop passes, mobile pending' }
  ]);
  assert.deepEqual(context, [
    { role: 'user', text: 'Test the theme toggle' }, { role: 'assistant', text: 'Desktop passes, mobile pending' }
  ]);

  const requests = [];
  const rejected = [];
  const connect = async (_binary, _home, work, notify) => work(async (method, params) => {
    requests.push({ method, params });
    if (method === 'config/read') return { config: { mcp_servers: { sample: {} } } };
    if (method === 'model/list') return { data: [{ id: 'configured', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }] };
    if (method === 'thread/start') return { thread: { id: 'temporary', ephemeral: true }, model: 'configured' };
    if (method === 'turn/start') {
      notify({ id: 6, method: 'item/tool/call', params: { threadId: 'temporary' } });
      notify({ method: 'turn/completed', params: { threadId: 'original', turn: { status: 'failed' } } });
      notify({ method: 'item/completed', params: { threadId: 'temporary', item: { type: 'agentMessage',
        phase: 'final_answer', text: JSON.stringify({ suggestions: ['Try the mobile test?', 'Try the mobile test?', 'Check saved themes?'] }) } } });
      notify({ method: 'turn/completed', params: { threadId: 'temporary', turn: { status: 'completed', items: [] } } });
      return { turn: { status: 'inProgress' } };
    }
    assert.fail('Unexpected method: ' + method);
  }, async (id, response) => rejected.push([id, response.error.code]), new Promise(() => {}));

  assert.deepEqual(await generateFollowUps('codex', 'home', context, connect), ['Try the mobile test?', 'Check saved themes?']);
  const start = requests.find(call => call.method === 'thread/start').params;
  assert.equal(start.ephemeral, true);
  assert.equal(start.sandbox, 'read-only');
  assert.deepEqual(start.environments, []);
  assert.equal(start.config.mcp_servers.sample.enabled, false);
  assert.equal(start.config.features.shell_tool, false);
  const turn = requests.find(call => call.method === 'turn/start').params;
  assert.equal(turn.threadId, 'temporary');
  assert.equal(turn.effort, 'low');
  assert.deepEqual(JSON.parse(turn.input[0].text), { conversation: context });
  assert.deepEqual(rejected, [[6, -32601]]);
});

test('local follow-ups use the latest dialogue, ignore tools and preserve user language', () => {
  const context = chatFollowUpContext([
    { role: 'user', text: '帮我看看这个问题' },
    { role: 'assistant', text: 'Error in `parser.js`' },
    { role: 'tool', text: 'private' }
  ]);
  assert.equal(context.length, 2);
  const suggestions = localFollowUps(context);
  assert.equal(suggestions.length, 3);
  assert.match(suggestions[0], /复现/);
  assert.match(suggestions[2], /parser.js/);
  assert.match(localFollowUps([{ role: 'user', text: 'Compare the options' }])[0], /Compare/);
});
