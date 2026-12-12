import { EventEmitter } from 'node:events';
import { canObserveTaskState, createTaskAlertMonitor } from '../public/notifications.js';

const statePrefix = 'event: state\ndata: ';

export function createDesktopTaskNotifications({
  enabled, sources, notify, scanInterval = 10_000, idleTimeout = 60_000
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
    await Promise.allSettled(providers.map(async source => {
      const { threads } = await source.listThreads();
      if (!running || current !== generation) return;
      for (const row of threads) {
        if (row.running) watch(source, row.id, false);
      }
    }));
    if (running && current === generation) scanTimer = setTimeout(() => void scan(current), scanInterval).unref();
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
