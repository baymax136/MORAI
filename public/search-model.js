// The history reader, quick preview and previous/next buttons must agree on
// which messages are included. Older clients may omit the phase on a reply.
export const searchTypes = {
  user: '我发送的', answer: 'AI 最终回复', reasoning: '思考过程', progress: '中间回复', tool: '工具调用'
};
export const bodyTypes = ['user', 'answer'];

export function searchKind(item) {
  if (item.kind === 'userMessage') return 'user';
  if (item.kind === 'agentMessage') return item.phase === 'commentary' ? 'progress' : 'answer';
  if (item.kind === 'reasoning') return 'reasoning';
  if (['commandExecution', 'tool', 'fileChange'].includes(item.kind)) return 'tool';
  return 'progress';
}

export function itemSearchText(item, text = item.text) {
  return [...new Set([text, item.label, item.summary, item.source,
    ...(item.steps || []).map(step => step.title), ...(item.changes || []).map(change => change.path),
    ...(item.questionReplies || []).flatMap(reply => [reply.question, reply.answer])]
    .filter(value => typeof value === 'string' && value))].join('\n');
}

export function searchWords(words) {
  return [...new Set(words.filter(Boolean).map(word => word.replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean))];
}

export function plainSearchText(text) {
  return text.replace(/\[([^\]\n]+)\]\([^\n)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|\x60)(.+?)\1/g, '$2').replace(/\s+/g, ' ').trim();
}

// Choose one language per message, just like transcript highlighting. Keep
// counts independent of the number of snippets sent over the phone link.
export function searchMessage(item, text, words, limit = 3) {
  const clean = text.replace(/\s+/g, ' ').trim();
  let value = ['agentMessage', 'reasoning', 'plan'].includes(item.kind) ? plainSearchText(clean) : clean;
  let lower = value.toLowerCase();
  let word = words.find(w => lower.includes(w));
  if (!word && clean !== value) {
    value = clean;
    lower = value.toLowerCase();
    word = words.find(w => lower.includes(w));
  }
  if (!word) return;
  const hits = [];
  let count = 0;
  for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + word.length)) {
    if (hits.length < limit) {
      const start = Math.max(0, at - 52), end = Math.min(value.length, at + word.length + 72);
      hits.push({
        snippet: (start ? '…' : '') + value.slice(start, end) + (end < value.length ? '…' : ''),
        matchText: word, matchTime: item.timestamp || undefined, category: searchKind(item),
        itemId: item.id, turnId: item.turnId, occurrence: count, matchOffset: at - start + (start ? 1 : 0)
      });
    }
    count++;
  }
  return { count, hits };
}
