import { readCodexTurnPage } from './create-native.mjs';

// Only saved history reads share this short-lived app-server. Never reuse
// it for a managed thread, a writer or a different Codex account.
export function createCdpHistoryReader(connect, { idleMs = 30000 } = {}) {
  let current, closed = false;

  function release(session) {
    if (current === session) current = undefined;
    clearTimeout(session.timer);
    session.stop.resolve();
  }

  function start() {
    const session = { ready: Promise.withResolvers(), stop: Promise.withResolvers(), readers: 0 };
    current = session;
    session.done = Promise.resolve().then(() => connect(async (request, _respond, disconnected) => {
      session.ready.resolve(request);
      await Promise.race([session.stop.promise, disconnected]);
      release(session);
    })).catch(error => {
      release(session);
      session.ready.reject(error);
    }).finally(() => release(session));
    return session;
  }

  async function read(id, options) {
    if (closed) throw Error('历史记录连接已关闭。');
    const session = current ?? start();
    clearTimeout(session.timer);
    session.readers++;
    try {
      return await readCodexTurnPage(await session.ready.promise, id, options);
    } catch (error) {
      if (error.code === 'CODEX_TIMEOUT') release(session);
      throw error;
    } finally {
      session.readers--;
      if (!session.readers && current === session) {
        session.timer = setTimeout(() => release(session), idleMs).unref();
      }
    }
  }

  async function close() {
    closed = true;
    const session = current;
    if (!session) return;
    release(session);
    await session.done;
  }
  return { read, close };
}
