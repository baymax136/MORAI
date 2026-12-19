// PCM never leaves this authenticated connection or goes to persistent storage.
// Keep frames until the server commits their text. Frame numbers restart at
// one on each socket, so a retry never replays a committed utterance.
export function openVoiceStream(url, context, { message, retry, canRetry, sentEnd, fail, opened, sentPacket, ack, retain = true, allow = () => true }) {
  let socket, timeout, next, pumpTimer, ready = false, closed = false, heartbeat = false;
  let ending = false, ended = false, retries = 0, replayable = retain;
  let frames = [], bytes = 0, sent = 0, confirmed = 0;
  const maxBytes = 16000 * 2 * 150;
  function disconnect() {
    clearTimeout(timeout);
    timeout = null;
    clearTimeout(pumpTimer);
    clearTimeout(next);
    const old = socket;
    socket = null;
    ready = false;
    try { old?.close(); } catch {}
  }
  function close() {
    closed = true;
    disconnect();
    frames = [];
    bytes = 0;
  }
  function error(reason) {
    if (closed) return;
    close();
    fail(reason);
  }
  function reconnect(ws) {
    if (closed || socket !== ws) return;
    disconnect();
    if (!replayable || !canRetry() || retries >= 2) {
      error('实时语音连接中断，已保留收到的文字。');
      return;
    }
    sent = confirmed = 0;
    ended = false;
    retry();
    next = setTimeout(connect, ++retries === 1 ? 200 : 650);
  }
  function pump() {
    if (!ready || closed || ended || !socket) return;
    if (socket.readyState !== WebSocket.OPEN) return reconnect(socket);
    clearTimeout(pumpTimer);
    try {
      let batch = 0;
      while (sent < frames.length) {
        if (socket.bufferedAmount > 256 * 1024 || ++batch > 32) {
          pumpTimer = setTimeout(pump, 35);
          return;
        }
        if (heartbeat && !timeout && !ending) {
          const current = socket;
          timeout = setTimeout(() => reconnect(current), 6500);
        }
        if (!allow()) return error('语音授权已改变。');
        const packet = frames[sent++];
        socket.send(packet);
        sentPacket?.(packet);
      }
      if (!replayable) {
        frames = [];
        bytes = sent = 0;
      }
      if (ending) {
        clearTimeout(timeout);
        socket.send(JSON.stringify({ type: 'end' }));
        ended = true;
        sentEnd();
      }
    } catch { reconnect(socket); }
  }
  function connect() {
    if (closed) return;
    if (retries && !canRetry()) return error('已停止补传，保留你的编辑。');
    let ws;
    try { ws = new WebSocket(url); } catch { return error('无法连接实时语音服务。'); }
    socket = ws;
    ws.binaryType = 'arraybuffer';
    timeout = setTimeout(() => reconnect(ws), 8000);
    if (context || opened) ws.addEventListener('open', () => {
      if (ws !== socket) return;
      if (!allow()) return error('语音授权已改变。');
      opened?.();
      if (!context) return;
      try { ws.send(JSON.stringify({ type: 'context', ...context })); } catch { reconnect(ws); }
    });
    ws.addEventListener('close', () => reconnect(ws));
    ws.addEventListener('error', () => reconnect(ws));
    ws.addEventListener('message', event => {
      if (ws !== socket || closed) return;
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'ready') {
        clearTimeout(timeout);
        timeout = null;
        heartbeat = msg.heartbeat === true;
        if (retries && !canRetry()) return error('已停止补传，保留你的编辑。');
        ready = true;
        message(msg);
        pump();
        return;
      }
      if (heartbeat && ready) {
        clearTimeout(timeout);
        timeout = null;
        if (msg.type === 'ack') { ack?.(msg); return; }
      }
      if (msg.type === 'final' && replayable) {
        const count = msg.frame - confirmed;
        if (Number.isInteger(count) && count > 0 && count <= sent) {
          for (const frame of frames.splice(0, count)) bytes -= frame.byteLength;
          sent -= count;
          confirmed = msg.frame;
        } else {
          // Older servers and the very last final do not promise a checkpoint.
          replayable = false;
        }
      }
      if (msg.type === 'replace' || msg.type === 'refining') replayable = false;
      message(msg);
    });
  }
  connect();
  return {
    push(buffer) {
      if (closed || ending) return;
      bytes += buffer.byteLength;
      frames.push(buffer);
      if (bytes > maxBytes) replayable = false;
      if ((!ready && bytes > 16000 * 2 * 18 && !retries) || (!replayable && bytes > maxBytes + 512 * 1024)) {
        return error('连接过慢，已停止录音并保留收到的文字。');
      }
      pump();
    },
    end() { ending = true; pump(); },
    close
  };
}
