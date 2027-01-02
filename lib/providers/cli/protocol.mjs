// Keep command contracts and their non-interactive probes together. Never resume "last"
// (it may belong to a different MORAI thread or to an interactive terminal).
export const cliContracts = {
  'codex-cli': {
    name: 'exec JSONL', probes: [['exec', '--json'], ['exec resume', '--json', 'SESSION_ID']],
    args: session => ['exec', ...(session ? ['resume'] : []), '--json', '--skip-git-repo-check', ...(session ? [session] : []), '-']
  },
  'antigravity-cli': {
    name: 'stream-json', probes: [['', '--conversation', '--input-format', '--output-format', 'stream-json']],
    args: session => ['--input-format', 'stream-json', '--output-format', 'stream-json', ...(session ? ['--conversation', session] : [])],
    input: text => JSON.stringify({ event: 'user', message: { content: text } }) + '\n'
  },
  'claude-code': {
    name: 'print / stream-json', probes: [['', '--print', '--output-format', 'stream-json', '--resume', '--verbose']],
    args: session => ['-p', '--verbose', '--output-format', 'stream-json', ...(session ? ['--resume', session] : [])]
  },
  'deepseek-harness': {
    name: 'headless JSON', probes: [['--profile headless', '--session-id', '--json']],
    args: session => ['--profile', 'headless', '--json', ...(session ? ['--session-id', session] : []), '-']
  },
  opencode: {
    name: 'run JSON', probes: [['run', '--format', 'json', '--session']],
    args: session => ['run', '--format', 'json', ...(session ? ['--session', session] : [])]
  }
};

const validId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_.-]{0,159}$/i.test(value);

export function cliRequest(id, text, session) {
  if (!Object.hasOwn(cliContracts, id) || (session && !validId(session))) throw Error('无效的命令行会话。');
  const contract = cliContracts[id];
  return { args: contract.args(session), input: contract.input ? contract.input(text) : text };
}

// Only carry the assistant's public response and protocol status across the boundary.
// Tools, thinking, init metadata, stderr and unknown future events are not chat text.
export function cliResponse(id, session) {
  const state = { session: undefined, text: '', done: false, failure: '' };
  const fail = () => { state.failure = '客户端报告任务失败。请检查终端登录、模型配置或工具权限。'; };
  function identify(value) {
    if (!value) return;
    if (!validId(value) || (session && value !== session) || (state.session && value !== state.session)) {
      throw Error('客户端返回的会话编号不匹配，已停止接收。');
    }
    state.session = value;
  }
  function append(text, separator = '\n\n') {
    if (typeof text === 'string' && text) state.text += (state.text ? separator : '') + text;
  }
  function finish(text) {
    if (typeof text === 'string' && text) state.text = text;
    state.done = true;
  }
  function accept(event) {
    if (!event || typeof event !== 'object') return;
    const { type } = event;
    if (type === 'error') fail();
    if (id === 'codex-cli') {
      if (type === 'thread.started') identify(event.thread_id);
      if (type === 'item.completed' && event.item?.type === 'agent_message') append(event.item.text);
      if (type === 'turn.completed') finish();
      if (type === 'turn.failed') fail();
    } else if (id === 'antigravity-cli') {
      const step = event.step_update;
      if (event.event === 'step_update' && step) {
        identify(step.conversation_id);
        if (step.step_type === 'agent_response') append(step.text_delta, '');
      }
      if (event.event === 'result') {
        identify(event.result?.conversation_id);
        if (event.result?.status !== 'SUCCESS') fail();
        else finish(event.result.response);
      }
    } else if (id === 'claude-code') {
      if (event.parent_tool_use_id) return;
      identify(event.session_id);
      if (type === 'assistant' && Array.isArray(event.message?.content)) {
        for (const part of event.message.content) if (part?.type === 'text') append(part.text);
      }
      if (type === 'result') {
        if (event.is_error || event.subtype !== 'success') fail();
        else finish(event.result);
      }
    } else if (id === 'deepseek-harness') {
      if (type === 'session' || type === 'final') identify(event.sessionId);
      if (type === 'text') append(event.text);
      if (type === 'final') {
        if (event.reason?.kind !== 'completed') fail();
        else finish(event.text);
      }
    } else if (id === 'opencode') {
      identify(event.sessionID || event.part?.sessionID);
      if (type === 'text') append(event.part?.text);
      if (type === 'step_start') state.done = false;
      if (type === 'step_finish' && event.part?.reason !== 'tool-calls') finish();
    }
    if (state.text.length > 1_000_000) throw Error('客户端回复过长，请在终端查看完整结果。');
  }
  function result(code) {
    if (state.failure) throw Error(state.failure);
    if (code !== 0) throw Error('命令行异常退出，请检查登录、配置与工作区权限。');
    if (!state.done || !state.session || !state.text.trim()) throw Error('未收到完整的会话编号、回复和结束事件。请运行客户端适配测试。');
    return state;
  }
  return { state, accept, result };
}
