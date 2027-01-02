// Minimal synthetic protocol samples. No account data, home directories or tokens.
export const native = 'session-12345678';
export const fixtures = {
  'codex-cli': [
    { type: 'thread.started', thread_id: native },
    { type: 'item.completed', item: { type: 'agent_message', text: '收到' } },
    { type: 'turn.completed' }
  ],
  'antigravity-cli': [
    { event: 'step_update', step_update: { step_type: 'agent_response', conversation_id: native, text_delta: '收' } },
    { event: 'step_update', step_update: { step_type: 'agent_response', conversation_id: native, text_delta: '到' } },
    { event: 'result', result: { conversation_id: native, status: 'SUCCESS', response: '收到' } }
  ],
  'claude-code': [
    { type: 'system', session_id: native },
    { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: '收到' }] } },
    { type: 'result', subtype: 'success', result: '收到', session_id: native }
  ],
  'deepseek-harness': [
    { type: 'session', sessionId: native }, { type: 'text', text: '收到' },
    { type: 'final', sessionId: native, reason: { kind: 'completed' }, text: '收到' }
  ],
  opencode: [
    { type: 'step_start', sessionID: native }, { type: 'text', sessionID: native, part: { text: '收到' } },
    { type: 'step_finish', sessionID: native, part: { reason: 'stop' } }
  ]
};
