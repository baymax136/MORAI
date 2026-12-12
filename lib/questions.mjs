const replyTag = 'send_user_message_question_reply';
const angleOpen = '(?:<|&lt;|&#0*60;|&#x0*3c;)';
const angleClose = '(?:>|&gt;|&#0*62;|&#x0*3e;)';
const tag = name => '\\\\*' + angleOpen + name + '\\\\*' + angleClose;
const replyEnvelope = new RegExp('^\\s*' + tag(replyTag) + '\\s*([\\s\\S]+?)\\s*' +
  tag('\\\\*/' + replyTag) + '\\s*$', 'i');
const entities = { quot: '"', apos: "'", amp: '&', lt: '<', gt: '>', bsol: '\\', nbsp: ' ' };

function decodeEntities(text) {
  return text.replace(/&(?:([a-z]+)|#(\d+)|#x([a-f\d]+));/gi, (match, name, decimal, hex) => {
    if (name) return Object.hasOwn(entities, name.toLowerCase()) ? entities[name.toLowerCase()] : match;
    const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

function parseReplyRows(text) {
  try {
    let payload = JSON.parse(text);
    if (typeof payload === 'string') payload = JSON.parse(payload);
    const rows = (Array.isArray(payload) ? payload : [payload]).filter(row => typeof row?.questionItemId === 'string' &&
      typeof row.question === 'string' && typeof row.answer === 'string');
    return rows.length ? rows : undefined;
  } catch {}
}

export function questionReplies(text) {
  const match = typeof text === 'string' && replyEnvelope.exec(text);
  if (!match) return [];
  const body = match[1];
  for (let encoded of new Set([body, decodeEntities(body)])) {
    // Recover layers of Markdown punctuation escaping only inside the reply envelope.
    for (let layer = 0; layer <= 3; layer++) {
      const rows = parseReplyRows(encoded);
      if (rows) return rows;
      const plain = encoded.replace(/\\([!-/:-@[-`{-~])/g, '$1');
      if (plain === encoded) break;
      encoded = plain;
    }
  }
  return [];
}

export function questionReplyView(text) {
  const replies = questionReplies(text).map(({ question, answer }) => ({ question, answer }));
  if (!replies.length) return { text };
  return { text: replies.map(({ question, answer }) => question + '：' + answer).join('\n'), questionReplies: replies };
}

function requestGroup(request, threadId) {
  const p = request.params;
  if (request.completed || request.method !== 'item/tool/requestUserInput' || p?.threadId !== threadId ||
      !(typeof request.id === 'string' || Number.isSafeInteger(request.id)) || !Array.isArray(p.questions) || !p.questions.length) return;
  const questions = [];
  for (const q of p.questions) {
    if (!q?.id || typeof q.id !== 'string' || typeof q.question !== 'string' || !q.question.trim() ||
        questions.some(previous => previous.id === q.id)) return;
    if (q.options != null && (!Array.isArray(q.options) || q.options.some(o => typeof o?.label !== 'string' || !o.label))) return;
    const options = (q.options ?? []).map(o => ({ label: o.label, description: o.description ?? '' }));
    questions.push({ id: q.id, title: q.question, header: q.header, options, custom: !options.length || q.isOther === true, secret: q.isSecret === true });
  }
  return { key: JSON.stringify(['request', threadId, request.id, p.turnId, p.itemId]), requestId: request.id, questions };
}

export function pendingQuestions(state, turns, canSubmitUserInput) {
  const groups = [];
  if (canSubmitUserInput) {
    for (const req of state.requests ?? []) {
      const group = requestGroup(req, state.id);
      if (group) groups.push(group);
    }
  }
  const pending = new Map();
  for (const turn of turns) {
    for (const item of turn.items ?? []) {
      if (item.type === 'userMessage' || item.type === 'steeringUserMessage') {
        if (item.type === 'steeringUserMessage' && item.status !== 'accepted' && !item.steerAcknowledged) continue;
        const input = item.content ?? item.input ?? [];
        const replies = questionReplies(input.filter(i => i.type === 'text').map(i => i.text).join('\n'));
        if (replies.length) {
          for (const reply of replies) pending.delete(reply.questionItemId);
        } else if (item.type === 'userMessage') pending.clear();
        continue;
      }
      if (turn.status === 'interrupted' || item.type !== 'agentMessage' || !item.id || !Array.isArray(item.questions)) continue;
      const key = JSON.stringify(['async', state.id, turn.turnId ?? turn.id, item.id]);
      for (const [index, q] of item.questions.entries()) {
        if (typeof q?.title !== 'string' || !q.title.trim()) continue;
        const id = JSON.stringify(['request_user_input_async', item.id, index]);
        const options = (Array.isArray(q.options) ? q.options : []).filter(o => typeof o === 'string' && o).map(label => ({ label }));
        pending.set(id, { key, question: { id, title: q.title, options, custom: true } });
      }
    }
  }
  const byItem = new Map();
  for (const { key, question } of pending.values()) {
    if (!byItem.has(key)) byItem.set(key, { key, questions: [] });
    byItem.get(key).questions.push(question);
  }
  return groups.concat([...byItem.values()]);
}

export function answerPayload(group, answers) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers) ||
      Object.keys(answers).length !== group.questions.length) throw new Error('请完成这组问题后再提交。');
  const replies = group.questions.map(q => {
    const value = Object.hasOwn(answers, q.id) && answers[q.id];
    if (typeof value !== 'string' || !value.trim() || value.length > 6000 ||
        (!q.custom && !q.options.some(o => o.label === value))) throw new Error('请为每道题选择有效选项或填写答案。');
    return { questionItemId: q.id, question: q.title, answer: value };
  });
  if (group.requestId !== undefined) {
    return { answers: Object.fromEntries(replies.map(r => [r.questionItemId, { answers: [r.answer] }])) };
  }
  return '<' + replyTag + '>\n' + JSON.stringify(replies) + '\n</' + replyTag + '>';
}
