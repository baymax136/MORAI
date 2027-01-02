import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../providers/cli/run.mjs';

function answer(url, response, text) {
  const event = (name, data) => response.write('event: ' + name + '\ndata: ' + JSON.stringify({ type: name, ...data }) + '\n\n');
  if (url.includes('/responses')) {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const item = { type: 'message', id: 'msg_fixture', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text, annotations: [] }] };
    event('response.created', { response: { id: 'resp_fixture', status: 'in_progress' } });
    event('response.output_item.added', { output_index: 0, item: { ...item, content: [], status: 'in_progress' } });
    event('response.output_text.delta', { output_index: 0, content_index: 0, item_id: item.id, delta: text });
    event('response.output_item.done', { output_index: 0, item });
    event('response.completed', { response: { id: 'resp_fixture', status: 'completed', output: [item],
      usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } } });
  } else if (url.includes('/messages') && !url.includes('count_tokens')) {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    event('message_start', { message: { id: 'msg_fixture', type: 'message', role: 'assistant', content: [],
      model: 'claude-sonnet-4-6', stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } });
    event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
    event('content_block_stop', { index: 0 });
    event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } });
    event('message_stop', {});
  } else if (url.includes('/chat/completions')) {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const stop of [false, true]) response.write('data: ' + JSON.stringify({ id: 'chatcmpl-fixture',
      object: 'chat.completion.chunk', created: 1, model: 'test', choices: [{ index: 0,
        delta: stop ? {} : { role: 'assistant', content: text }, finish_reason: stop ? 'stop' : null }] }) + '\n\n');
    response.write('data: [DONE]\n\n');
  } else return response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":10,"data":[]}');
  response.end();
}

// Test data and the listener live only for the duration of this check. Never
// reuse a user's API credentials, model settings, workspace or real CLI home.
export async function withLocalModel(id, signal, execute) {
  signal.throwIfAborted();
  const root = await mkdtemp(join(tmpdir(), 'morai-model-'));
  const cwd = join(root, 'project');
  const seen = { first: false, second: false, context: false };
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('error', () => res.destroy());
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 4_000_000) req.destroy();
    });
    req.on('end', () => {
      if (res.destroyed) return;
      const first = body.includes('MORAI_FIRST_PROMPT');
      const second = body.includes('MORAI_SECOND_PROMPT');
      seen.first ||= first && !second;
      seen.second ||= second;
      seen.context ||= first && second;
      answer(req.url, res, second ? 'SECOND_OK' : 'FIRST_OK');
    });
  });
  try {
    await mkdir(cwd);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(?:PATH|PATHEXT|SystemRoot|TEMP|TMP|ComSpec|WINDIR|ProgramFiles|SystemDrive)$/i.test(key)));
    Object.assign(env, {
      HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, CODEX_HOME: root, CLAUDE_CONFIG_DIR: root,
      XDG_CONFIG_HOME: root, XDG_STATE_HOME: root, XDG_DATA_HOME: root, XDG_CACHE_HOME: root, CI: '1',
      TEMP: root, TMP: root, TMPDIR: root, HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
      NO_PROXY: 'localhost,127.0.0.1', KIMI_CODE_HOME: root, KIMI_DISABLE_TELEMETRY: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
      ANTHROPIC_BASE_URL: origin, ANTHROPIC_API_KEY: 'fixture', OPENCODE_DISABLE_AUTOUPDATE: 'true',
      OPENCODE_DISABLE_MODELS_FETCH: 'true', OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
      DSH_HOME: join(root, 'dsh'), DEEPSEEK_API_KEY: 'fixture', DEEPSEEK_BASE_URL: origin,
      OPENAI_API_KEY: 'fixture', OPENAI_BASE_URL: origin + '/v1'
    });
    if (id === 'codex-cli') await writeFile(join(root, 'config.toml'),
      'model = "gpt-5.4"\nmodel_provider = "fixture"\n[model_providers.fixture]\nname="fixture"\nbase_url="' + origin + '/v1"\nwire_api="responses"\n');
    if (id === 'opencode') {
      env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ model: 'fixture/test', small_model: 'fixture/test',
        enabled_providers: ['fixture'], provider: { fixture: { npm: '@ai-sdk/openai-compatible', name: 'Fixture',
          options: { baseURL: origin + '/v1', apiKey: 'fixture' }, models: { test: { name: 'Test' } } } } });
    }
    signal.throwIfAborted();
    return await execute({ root, cwd, origin, env, seen });
  } finally {
    server.close();
    server.closeAllConnections();
    await rm(root, { recursive: true, force: true, maxRetries: 6 });
  }
}

export const localModelClients = ['codex-cli', 'claude-code', 'deepseek-harness', 'opencode'];

export async function checkLocalConversation(id, spec, signal, progress = () => {}) {
  if (!localModelClients.includes(id) || !spec) throw Error('客户端不支持本机模拟对话');
  return withLocalModel(id, signal, async ({ cwd, env, seen }) => {
    const ask = (text, session) => runCli({ id, spec, text, session, cwd, env,
      signal: AbortSignal.any([signal, AbortSignal.timeout(40000)]) });
    progress('first', 'running');
    const first = await ask('MORAI_FIRST_PROMPT');
    if (!seen.first || !first.text.includes('FIRST_OK')) throw Error('本机首轮收发未通过');
    progress('first', 'pass');
    progress('resume', 'running');
    const second = await ask('MORAI_SECOND_PROMPT', first.session);
    if (!seen.second || second.session !== first.session || !second.text.includes('SECOND_OK')) {
      throw Error('指定会话续聊未通过');
    }
    progress('resume', 'pass');
    if (!seen.context) throw Error('续聊未携带上文');
    progress('context', 'pass');
    return { first: first.text, second: second.text, context: seen.context };
  });
}
