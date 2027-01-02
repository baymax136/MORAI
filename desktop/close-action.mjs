export function validCloseAction(value) {
  return ['ask', 'tray', 'quit'].includes(value) ? value : 'ask';
}

export function closeActionForDialog(response, remember) {
  if (!remember) return;
  return response === 0 ? 'tray' : response === 1 ? 'quit' : undefined;
}
