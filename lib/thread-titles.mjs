import { parsePromptEnvelopes } from './prompt-envelope.mjs';
import { threadActivity } from './thread-activity.mjs';

const placeholder = /^(?:新(?:建)?(?:会话|对话|聊天)|未命名(?:会话|对话)?|(?:Kimi Code|Antigravity) 会话|当前桌面会话|(?:new|untitled)(?: chat| conversation| thread| session)|untitled)$/i;

export function customThreadTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  return placeholder.test(title) ? '' : title;
}

export function titleFromFirstMessage(message) {
  if (typeof message !== 'string' || !message.trim()) return '';
  const { text } = parsePromptEnvelopes(message);
  const sentences = text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
    .split(/\n|[。！？!?]|\.(?=\s|$)/u)
    .map(line => line.replace(/^[\s#>*-]+|[`*]/g, '').replace(/[\s\p{Cc}]+/gu, ' ').trim())
    .filter(Boolean);
  const sentence = sentences.find(line => !/^(?:你好|您好|hello|hi)[，,]?$/i.test(line)) || sentences[0];
  if (!sentence || /^(?:AGENTS\.md instructions|(?:Files|References) mentioned by the user|Context from my IDE setup|<\w+[_-])/i.test(sentence)) return '';
  const concise = sentence
    .replace(/^(?:你好|您好)[,，]\s*/, '')
    .replace(/^(?:能不能|可以|麻烦|请问|请)?(?:帮我|帮忙|给我)\s*|^(?:我想要?|我希望|请问|现在发现)\s*/, '')
    .replace(/^(修复|检查|优化|分析|解决)一下/, '$1')
    .replace(/^(?:(?:could|can|would) you (?:please )?|please )/i, '')
    .replace(/[，,；;：:]+$/, '').trim() || sentence;
  const chars = Array.from(concise);
  return chars.length > 36 ? chars.slice(0, 35).join('').trimEnd() + '…' : concise;
}

// Codex may copy the opening prompt to title, while name still holds the
// placeholder used to persist an empty thread.
export function codexNativeTitle(row, liveTitle) {
  const first = row?.first_user_message?.trim();
  const distinct = value => value?.trim() === first ? '' : customThreadTitle(value);
  return customThreadTitle(row?.name) || distinct(row?.title) || distinct(liveTitle);
}

export function codexThreadTitle(row, liveTitle) {
  return codexNativeTitle(row, liveTitle) || titleFromFirstMessage(row?.first_user_message)
    || row?.name?.trim() || '未命名会话';
}

export function createCodexThreadNaming({ findThread, getTrack, connect, connectManual = connect, push }) {
  function threadTitleState(id) {
    const row = findThread(id);
    if (!row) return;
    const track = getTrack(id);
    return {
      title: codexNativeTitle(row, track?.cdpView?.title || track?.state?.title),
      firstMessage: row.first_user_message,
      running: Boolean(track?.cdpView?.active || track?.state?.managedTurnId) || threadActivity(row.rollout_path).running
    };
  }

  async function renameThread(threadId, title, current) {
    if (!findThread(threadId)) throw Object.assign(new Error('找不到这条 Codex 会话。'), { status: 404 });
    const changed = await (current ? connect : connectManual)(async rpc => {
      // Connecting may take long enough for a native or manual rename to win.
      if (current) {
        const state = threadTitleState(threadId);
        if (!current() || !state || state.title || state.running) return false;
      }
      await rpc('thread/name/set', { threadId, name: title });
      return true;
    });
    const track = getTrack(threadId);
    if (changed && track && (!current || current())) {
      if (track.cdpView) track.cdpView.title = title;
      if (track.state) track.state.title = title;
      if (track.savedHistory) track.savedHistory = { ...track.savedHistory, title };
      track.historyPages?.delete('');
      push(track);
    }
  }
  return { threadTitleState, renameThread };
}

// Only a new, unnamed conversation is eligible. Keep the first accepted text
// across queued follow-ups and let native naming finish before writing.
export function createThreadAutoNamer({ delayMs = 5000 } = {}) {
  const pending = new Map();
  const key = (provider, id) => provider.id + '/' + id;

  function cancel(provider, id) {
    const k = key(provider, id);
    clearTimeout(pending.get(k)?.timer);
    pending.delete(k);
  }

  function created(provider, id) {
    if (!id) return;
    cancel(provider, id);
    pending.set(key(provider, id), { timer: setTimeout(() => cancel(provider, id), 24 * 3600_000).unref() });
  }

  function sent(provider, id, text) {
    const k = key(provider, id);
    const job = pending.get(k);
    if (!job || job.title) return;
    job.title = titleFromFirstMessage(text);
    if (!job.title) return;
    clearTimeout(job.timer);
    const deadline = Date.now() + 3600_000;
    const current = () => pending.get(k) === job;
    async function check() {
      try {
        const state = await provider.threadTitleState(id);
        if (!current()) return;
        if (state && !customThreadTitle(state.title)) {
          if (state.running && Date.now() < deadline) {
            job.timer = setTimeout(check, delayMs).unref();
            return;
          }
          if (!state.running) {
            const title = titleFromFirstMessage(state.firstMessage) || job.title;
            await provider.renameThread(id, title, current);
          }
        }
      } catch (error) {
        console.warn('自动命名会话失败', provider.id, id.slice(0, 8), error.message);
      }
      if (current()) cancel(provider, id);
    }
    job.timer = setTimeout(check, delayMs).unref();
  }

  return { created, sent, cancel };
}
