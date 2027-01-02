import { EventEmitter } from 'node:events';
import { canObserveTaskState, createTaskAlertMonitor } from '../public/notifications.js';

const statePrefix = 'event: state\ndata: ';

// The Android overlay only animates task transitions. Keep message bodies,
// tool arguments, approval commands and file contents out of its second stream.
export function petStatusStream(response) {
  let previous;
  return {
    get writableEnded() { return response.writableEnded; },
    get writableNeedDrain() { return response.writableNeedDrain; },
    writeHead: (...args) => response.writeHead(...args),
    on: (...args) => response.on(...args),
    once: (...args) => response.once(...args),
    end: () => response.end(),
    write(chunk) {
      if (!chunk.startsWith(statePrefix)) return response.write(chunk);
      const state = JSON.parse(chunk.slice(statePrefix.length));
      const { threadId, connection, active, cdp, reconnecting, writerReconnect, activation, otherRequests } = state;
      const turns = (state.turns || []).filter(t => !t.queued && t.status !== 'pending')
        .map(({ id, desktopTurnId, status, saved, error }) => ({ id, desktopTurnId, status, saved, error: Boolean(error) }));
      const finalReply = Boolean(cdp && !active && state.items?.some(item => item.kind === 'agentMessage' &&
        item.phase === 'final_answer' && item.turnId === turns.at(-1)?.id && item.text));
      const payload = JSON.stringify({
        threadId, connection, active, cdp, reconnecting, writerReconnect, activation, otherRequests, turns, finalReply,
        approvals: state.approvals?.map(({ id }) => ({ id })),
        questions: state.questions?.map(({ key }) => ({ key }))
      });
      if (payload === previous) return true;
      previous = payload;
      return response.write(statePrefix + payload + '\n\n');
    }
  };
}

export function createDesktopTaskNotifications({
  enabled, sources, activity, notify, scanInterval = 10_000, idleTimeout = 60_000
}) {
  const watches = new Map();
  let scanTimer;
  let running = false;
  let generation = 0;

  function watch(source, thread, refresh = true) {
    if (!running || !source || !thread) return;
    const key = `${source.id}/${thread}`;
    const previous = watches.get(key);
    if (previous?.source === source) {
      if (refresh) previous.refreshIdleTimer();
      return;
    }
    previous?.sink.end();

    const monitor = createTaskAlertMonitor({ notifyInitialApprovals: true, onAlert: notify });
    const sink = new EventEmitter();
    let release;
    const releaseWhenIdle = () => {
      release ??= setTimeout(() => sink.end(), idleTimeout).unref();
    };
    sink.writableEnded = false;
    sink.writeHead = () => {};
    sink.end = () => {
      if (sink.writableEnded) return;
      sink.writableEnded = true;
      clearTimeout(release);
      watches.delete(key);
      sink.emit('close');
    };
    sink.write = chunk => {
      if (sink.writableEnded || !chunk.startsWith(statePrefix)) return true;
      const state = JSON.parse(chunk.slice(statePrefix.length));
      if (canObserveTaskState(state, thread)) {
        monitor.observe(state, { threadId: thread, agent: source.id, agentLabel: source.label, threadTitle: state.title });
        if (state.active || state.approvals?.length || state.questions?.length) {
          clearTimeout(release);
          release = undefined;
          return true;
        }
      }
      releaseWhenIdle();
      return true;
    };
    watches.set(key, {
      source, sink,
      refreshIdleTimer: () => release?.refresh()
    });
    releaseWhenIdle();
    try { source.stream(thread, sink); }
    catch { sink.end(); }
  }

  async function scan(current) {
    const providers = sources();
    const available = new Set(providers);
    for (const { source, sink } of watches.values()) {
      if (!available.has(source)) sink.end();
    }
    // Subscribe to the same logical conversations as the notification
    // center. In particular, never add a second watch for a pool member.
    const summary = await activity().catch(() => null);
    if (!running || current !== generation) return;
    const byId = new Map(providers.map(source => [source.id, source]));
    for (const agent of summary?.agents || []) {
      for (const row of agent.threads) {
        if (row.status !== 'unread') watch(byId.get(agent.id), row.id, false);
      }
    }
    scanTimer = setTimeout(() => void scan(current), scanInterval).unref();
  }

  function close() {
    running = false;
    generation++;
    clearTimeout(scanTimer);
    for (const { sink } of watches.values()) sink.end();
  }

  return {
    watch,
    close,
    sync() {
      if (!enabled()) close();
      else if (!running) {
        running = true;
        void scan(++generation);
      }
    }
  };
}
