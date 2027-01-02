// Remove exactly one waiting message, synchronously with checking its queue.
// A drain shifts the message before sending. A steer can still hold it in place.
export function takeQueuedMessage(queues, threadId, itemId, busy = false) {
  const queue = queues.get(threadId);
  const index = queue && typeof itemId === 'string' && itemId
    ? queue.findIndex(entry => entry.id === itemId || entry.clientId === itemId || entry.body?.requestId === itemId)
    : -1;
  if (index < 0) throw Object.assign(new Error('这条消息已离开队列，无法取消发送。'), { status: 404 });
  if (busy) throw Object.assign(new Error('正在处理队列消息，请稍后重试。'), { status: 409 });
  const [entry] = queue.splice(index, 1);
  if (!queue.length) queues.delete(threadId);
  return entry;
}
