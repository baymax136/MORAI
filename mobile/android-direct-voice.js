// Direct mode exposes speech only. It cannot call relayRequest or loadIdentity.
(() => {
  const bridge = window.moraiDirectVoice;
  if (!bridge) return;
  const waiting = new Map();
  let seq = 0;
  bridge.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    const task = waiting.get(msg.id);
    if (!task) return;
    if ('event' in msg) return task.event?.(msg.event);
    waiting.delete(msg.id);
    clearTimeout(task.timer);
    if (msg.error) task.reject(Error(msg.error));
    else task.resolve(msg.result);
  };
  function send(method, body = {}, event) {
    return new Promise((resolve, reject) => {
      const id = Date.now() + '-' + ++seq;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(Error('手机语音请求超时。'));
      }, ['listen','system','manage'].includes(method) ? 3600000 : 60000);
      waiting.set(id, { resolve, reject, event, timer });
      bridge.postMessage(JSON.stringify({ ...body, method, id }));
    });
  }
  window.moraiPhoneSpeech = {
    allowDictation: async () => (await send('allow')).allowed,
    dictationAvailable: async () => (await send('available')).available,
    speechModels: () => send('status'),
    manageSpeechModel: (action, model) => send('manage', { action, model }),
    listenLocal: (options, event) => send('listen', options, event),
    dictate: async ({ partial, hotwords } = {}) =>
      (await send('system', { partial: Boolean(partial), hotwords }, partial)).text,
    stopDictation: cancel => send('stop', { cancel })
  };
})();
