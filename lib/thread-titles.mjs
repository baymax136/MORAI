import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parsePromptEnvelopes } from './prompt-envelope.mjs';
import { threadActivity } from './thread-activity.mjs';

export const codexPlaceholderName = '新会话';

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
  // A persisted placeholder is visible in Codex until the rename is confirmed.
  return codexNativeTitle(row, liveTitle) || row?.name?.trim()
    || titleFromFirstMessage(row?.first_user_message) || '未命名会话';
}

function waitingForIdle(state) {
  return state.running && !state.canRenameWhileRunning;
}

export function createCodexThreadNaming({ findThread, getTrack, connect, desktop, push }) {
  function threadTitleState(id, liveTitle) {
    const row = findThread(id);
    if (!row) return;
    const track = getTrack(id);
    return {
      title: codexNativeTitle(row, liveTitle || track?.cdpView?.title || track?.state?.title),
      firstMessage: row.first_user_message,
      // MORAI has already set a name to persist the empty thread. Once Codex
      // records its first message, replacing that name needn't wait for turn end.
      canRenameWhileRunning: row.name === codexPlaceholderName && Boolean(row.first_user_message?.trim()),
      running: Boolean(track?.cdpView?.active || track?.state?.managedTurnId) || threadActivity(row.rollout_path).running
    };
  }

  async function confirmName(threadId, title) {
    for (let i = 0; i < 15; i++) {
      if (findThread(threadId)?.name === title) return;
      await delay(100);
    }
    const check = await connect(rpc => rpc('thread/read', { threadId, includeTurns: false }));
    if (check?.thread?.id !== threadId || check.thread.name !== title) {
      throw Object.assign(new Error('Codex 尚未确认新名称，请刷新后检查。'), { status: 409 });
    }
  }

  async function renameThread(threadId, title, current) {
    if (!findThread(threadId)) throw Object.assign(new Error('找不到这条 Codex 会话。'), { status: 404 });
    // Connecting or opening a menu can take long enough for a native or
    // manual rename to win. Recheck at the point of each possible write.
    function canWrite(liveTitle) {
      if (!current) return true;
      const state = threadTitleState(threadId, liveTitle);
      return current() && state && !state.title && !waitingForIdle(state);
    }
    async function write(rpc) {
      if (!canWrite()) return false;
      await rpc('thread/name/set', { threadId, name: title });
      return true;
    }
    async function writeName() {
      if (!desktop) return connect(write);
      const visible = await desktop.renameVisibleThread(threadId, title, current && canWrite).catch(error => {
        if (error.status === 503) return false;
        throw error;
      });
      if (visible !== false) return visible;
      const native = await desktop.appRequester().catch(() => undefined);
      if (native) {
        try { return await write(native); }
        catch (error) {
          if (error.code !== 'CDP_LEGACY_REQUEST_UNSUPPORTED') throw error;
        }
      }
      return connect(write);
    }
    if (!canWrite() || !await writeName()) return;
    await confirmName(threadId, title);
    const track = getTrack(threadId);
    if (track && (!current || current())) {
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
// across queued follow-ups and let native naming take priority.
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
    if (!job || job.recovering || job.title) return;
    job.title = titleFromFirstMessage(text);
    if (!job.title) return;
    clearTimeout(job.timer);
    const deadline = Date.now() + 3600_000;
    const current = () => pending.get(k) === job;
    let retries = 0;
    async function check() {
      try {
        const state = await provider.threadTitleState(id);
        if (!current()) return;
        if (!state && provider.client === 'codex') throw new Error('Codex 暂未保存这条会话。');
        if (state && !customThreadTitle(state.title)) {
          if (!waitingForIdle(state)) {
            const title = titleFromFirstMessage(state.firstMessage) || job.title;
            await provider.renameThread(id, title, current);
          } else if (Date.now() < deadline) {
            job.timer = setTimeout(check, delayMs).unref();
            return;
          }
        }
      } catch (error) {
        if (!current()) return;
        if (provider.client === 'codex' && retries < 4 && Date.now() < deadline) {
          job.timer = setTimeout(check, delayMs * 2 ** retries++).unref();
          return;
        }
        console.warn('自动命名会话失败', provider.id, id.slice(0, 8), error.message);
      }
      if (current()) cancel(provider, id);
    }
    job.timer = setTimeout(check, delayMs).unref();
  }

  // Recover missed jobs on reopening just this conversation. A placeholder
  // alone isn't proof: require a confirmed MORAI send after the initial name
  // and no subsequent rename (including a manual change back to 新会话).
  async function resumeCodex(provider, row, home, sends) {
    if (row?.name !== codexPlaceholderName || !row.first_user_message || !row.created_at_ms || codexNativeTitle(row)) return;
    const { id } = row;
    const k = key(provider, id);
    if (pending.has(k)) return;
    const job = { recovering: true };
    pending.set(k, job);
    try {
      const confirmed = sends.firstConfirmedAt(provider.id === 'codex' ? id : provider.id + ':' + id);
      if (!confirmed) return;
      const index = await readFile(join(home, 'session_index.jsonl'), 'utf8');
      if (pending.get(k) !== job) return;
      const entries = index.split('\n')
        .filter(line => line.includes(id)).map(line => JSON.parse(line)).filter(entry => entry.id === id);
      if (entries.length !== 1 || entries[0].thread_name !== codexPlaceholderName) return;
      const namedAt = Date.parse(entries[0].updated_at);
      // Creation writes the placeholder immediately, before the first send.
      if (!(namedAt >= row.created_at_ms && namedAt <= row.created_at_ms + 30_000 && namedAt <= confirmed)) return;
      job.recovering = false;
      sent(provider, id, row.first_user_message);
    } catch { /* Missing or incomplete index: leave the name alone. */ }
    finally { if (pending.get(k) === job && !job.timer) pending.delete(k); }
  }

  return { created, sent, cancel, resumeCodex };
}
