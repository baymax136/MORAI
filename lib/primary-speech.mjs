import { selectHotwords } from './speech-hotwords.mjs';

// Keep desktop identifiers out of the remote socket, including its URL.
// The working computer resolves optional project words before forwarding.
export function bridgePrimarySpeech(ws, params, { client, id, report }, projectTerms) {
  const query = new URLSearchParams({ id });
  for (const field of ['delivery', 'voice3', 'context', 'verify', 'enhance', 'phone', 'hold']) {
    if (params.has(field)) query.set(field, params.get(field).slice(0, 32));
  }
  let context = params.get('context') === '1', channel, opened = false, closed = false, ready = false;
  let words = [], firstFrame, failed = false;
  const timer = setTimeout(() => fail(), 12000).unref();
  function stop() {
    clearTimeout(timer);
    closed = true;
    channel?.close();
  }
  function fail() {
    if (closed) return;
    report?.(false);
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'error', error: '主力机语音连接中断，请检查共享状态。' }));
      ws.close(1011, 'Primary unavailable');
    }
    stop();
  }
  function flush() {
    if (!closed && opened && channel && firstFrame) {
      channel.send(firstFrame);
      firstFrame = undefined;
    }
  }
  ws.on('close', stop);
  ws.on('error', stop);
  ws.on('message', async (data, binary) => {
    if (closed) return;
    try {
      if (context) {
        context = false;
        if (binary || data.length > 4096) return fail();
        const info = JSON.parse(data.toString());
        if (info?.type !== 'context') return fail();
        const terms = await projectTerms(info);
        words = selectHotwords(terms);
        firstFrame = JSON.stringify({ type: 'context', words: selectHotwords([...selectHotwords(info.words), ...words]) });
        return flush();
      }
      // The existing client buffers PCM until the engine's ready message.
      if (!ready || !channel) return fail();
      if (binary) channel.send(data);
      else if (data.length <= 256 && JSON.parse(data.toString())?.type === 'end') channel.send('{"type":"end"}');
      else fail();
    } catch { fail(); }
  });
  void client.openWebSocket('/api/primary/stream?' + query, {
    onOpen() { opened = true; flush(); },
    onMessage(data, binary) {
      if (closed || ws.readyState !== ws.OPEN) return;
      if (binary || ws.bufferedAmount > 1024 * 1024) return fail();
      try {
        const event = JSON.parse(data);
        if (event.type === 'error') { failed = true; report?.(false); }
        if (event.type === 'done' && !failed) report?.(true);
        if (event.type === 'ready') {
          clearTimeout(timer);
          ready = true;
          if (words.length) event.terms = words;
        }
        ws.send(JSON.stringify(event));
      } catch { fail(); }
    },
    onClose(code) {
      if (closed) return;
      if (!failed && code !== 1000) return fail();
      stop();
      ws.close(1000, 'done');
    }
  }).then(socket => {
    channel = socket;
    if (closed) socket.close();
    else flush();
  }).catch(fail);
}
