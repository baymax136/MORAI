import { createHash } from 'node:crypto';
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { createAccountPool, noQuota } from '../account-pool.mjs';
import { join, relative, isAbsolute, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readCodexTurns, usingCodexServer } from '../../create-native.mjs';

export const codexPoolId = 'codex-pool';
const incomplete = '无法确认完整的 Codex 会话记录，已保留原会话并暂停自动续跑。';

// Only structured, terminal account quota failures are eligible. In particular,
// a plain 429, a busy model, and a transport failure are not proof of exhaustion.
export function poolQuotaError(error) {
  if (!error || error.willRetry) return false;
  const detail = error.codexErrorInfo ?? error.codex_error_info ?? error.code ?? error.type;
  const type = typeof detail === 'string' ? detail : detail?.type ?? Object.keys(detail ?? {})[0];
  return /^(usageLimitExceeded|usage_limit_(?:reached|exceeded)|insufficient_quota|quota_exceeded|exceeded_current_quota_error)$/i.test(type);
}

// Keep the original failure in Codex. Only replace its retry prompt in MORAI
// when a subsequent turn explicitly belongs to that same chain of work.
export function showPoolHandoffs(view, turns) {
  const continued = new Set();
  for (let i = 0; i < turns.length - 1; i++) {
    const turn = turns[i];
    if (turn.status === 'failed' && poolQuotaError(turn.error) &&
        turns[i + 1].rootTurnId === (turn.rootTurnId || turn.id)) continued.add(turn.id);
  }
  if (!continued.size) return;
  const errors = new Map();
  view.turns = view.turns.map(turn => {
    if (!continued.has(turn.id)) return turn;
    errors.set(turn.id, turn.error);
    return { ...turn, status: 'continued', error: '' };
  });
  view.items = view.items.filter(item => !(errors.has(item.turnId) && item.kind === 'event' &&
    (item.id === 'handoff:' + item.turnId || (item.status === 'failed' && errors.get(item.turnId) === item.text))));
  for (const turnId of errors.keys()) {
    const index = view.items.findLastIndex(item => item.turnId === turnId);
    view.items.splice(index + 1, 0, { id: 'handoff:' + turnId, turnId, kind: 'event', text: '账号额度用完，已切换账号继续任务。' });
  }
}

function samePath(left, right) {
  try { return realpathSync.native(left) === realpathSync.native(right); } catch { return false; }
}

function inside(home, path) {
  try {
    const name = relative(realpathSync.native(join(home, 'sessions')), realpathSync.native(path));
    return name && name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name);
  } catch { return false; }
}

function digest(turns) {
  // Exclude volatile timing fields. Keep order, content and tool results.
  const items = turns.map(turn => [turn.id, turn.status, turn.items?.map(({ startedAtMs, completedAtMs, durationMs, ...item }) => item)]);
  return createHash('sha256').update(JSON.stringify(items)).digest('hex');
}

// The RPC view is paginated and omits some tool results. Verify the whole
// original rollout prefix, allowing Codex to append records while resuming.
async function rolloutDigest(path, size) {
  if (!size) throw new Error(incomplete);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { end: size - 1 })) hash.update(chunk);
  return hash.digest('hex');
}

export function createCodexPool({ moraiData, accounts, binary, readQuota, now = Date.now, connect = usingCodexServer }) {
  const pool = createAccountPool({ moraiData, accounts, client: 'codex', readQuota, now });
  const { home, choose, available, exhaust } = pool;
  function route(id) {
    let current = choose(id);
    let original;
    let next;
    let paused = !current;
    let notice = '';
    const tried = new Set();
    return {
      info() {
        return { id: current?.id, label: current?.label, notice: paused ? noQuota : notice, switching: !!next, paused };
      },
      begin() {
        if (!available(current)) throw Object.assign(new Error(noQuota), { beforeSend: true, status: 409 });
        tried.clear();
        paused = false;
        notice = '';
      },
      connect(work, notify) {
        return connect(binary, current?.homeDir ?? home, work, notify, home);
      },
      check(result) {
        const thread = result.thread;
        if (thread?.id !== id || !inside(home, thread.path)) throw new Error(incomplete);
        if (original && (!samePath(original.path, thread.path) || original.modelProvider !== thread.modelProvider ||
            !samePath(original.cwd, result.cwd ?? thread.cwd) || thread.status?.type === 'active')) {
          throw new Error(incomplete);
        }
        original = { path: thread.path, cwd: result.cwd ?? thread.cwd, modelProvider: thread.modelProvider };
      },
      fail(error) {
        if (!current || next || !poolQuotaError(error)) return false;
        exhaust(current, error);
        tried.add(current.id);
        next = choose(id, tried);
        pool.record(id, next ? 'quota' : 'unavailable', current.id, next?.id);
        paused = !next;
        if (next) notice = current.label + ' 额度用完，正在切换至 ' + next.label;
        return !!next;
      },
      async checkpoint(request, turnId) {
        // A terminal error event can beat the final state in the history DB.
        let turns = await readCodexTurns(request, id);
        for (const ms of [75, 150, 300, 600]) {
          if (turns.at(-1)?.id === turnId && turns.at(-1).status !== 'inProgress') break;
          await delay(ms);
          turns = await readCodexTurns(request, id);
        }
        const last = turns.at(-1);
        if (last?.id !== turnId || last.status !== 'failed' ||
            (tried.size === 1 && !last.items?.some(i => i.type === 'userMessage')) ||
            last.items?.some(i => ['inProgress', 'pending', 'running', 'interrupted'].includes(i.status) ||
              (['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall'].includes(i.type) &&
                !['completed', 'failed', 'declined'].includes(i.status)))) {
          throw new Error(incomplete);
        }
        const { size, ino } = statSync(original.path);
        return { turnId, rootTurnId: last.rootTurnId || turnId, hash: digest(turns), size, ino,
          rollout: await rolloutDigest(original.path, size) };
      },
      advance() {
        if (!available(next)) next = choose(id, tried);
        if (!next) throw new Error(noQuota);
        current = next;
      },
      async verify(turns, checkpoint) {
        const { size, ino } = statSync(original.path);
        if (size < checkpoint.size || ino !== checkpoint.ino || turns.at(-1)?.id !== checkpoint.turnId ||
            digest(turns) !== checkpoint.hash ||
            await rolloutDigest(original.path, checkpoint.size) !== checkpoint.rollout) throw new Error(incomplete);
        if (!available(current)) throw new Error(noQuota);
        next = undefined;
        pool.prefer(id, current.id);
        notice = '已切换至 ' + current.label + '，从原会话继续';
      }
    };
  }

  return {
    ...pool, route,
    owns: path => inside(home, path),
    needsReconnect: (id, currentId) => choose(id)?.id !== currentId,
    control: (work, notify) => connect(binary, home, work, notify, home)
  };
}
