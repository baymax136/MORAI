// Shared by the trusted launcher renderer and main process. A preference is a
// single, canonical shortcut. Never accept Electron commands or raw key codes.
export const voiceShortcuts = [
  'Ctrl+Alt+Space', 'Ctrl+Shift+F8', 'Alt+F8', 'Ctrl+Alt+M', 'Ctrl+Alt+V', 'F8',
  'Mouse4', 'Mouse5', 'Ctrl+Win'
];

export function isVoiceShortcut(value) {
  if (typeof value !== 'string' || value.length > 26) return false;
  if (voiceShortcuts.includes(value)) return true;
  const match = /^(Ctrl\+)?(Alt\+)?(Shift\+)?(Space|[0-9A-Z]|F(?:[1-9]|1[0-9]|2[0-4]))$/.exec(value);
  if (!match || match[0] !== value) return false;
  const [, ctrl, alt, , key] = match;
  // Don't turn normal typing, the debugger key or the close command into dictation.
  if (key === 'F12' || (alt && key === 'F4')) return false;
  return Boolean(ctrl || alt || /^F\d+$/.test(key));
}

export function shortcutLabel(value) {
  if (value === 'Mouse4') return '鼠标侧键 1';
  if (value === 'Mouse5') return '鼠标侧键 2';
  return value.replace('Space', '空格');
}

// This runs only while the user is editing the shortcut in the launcher.
export function shortcutFromEvent(event) {
  if (event.isComposing || event.repeat) return '';
  if (event.type === 'mousedown') {
    return event.button === 3 ? 'Mouse4' : event.button === 4 ? 'Mouse5' : '';
  }
  const { ctrlKey, altKey, shiftKey, metaKey, code } = event;
  if (metaKey) {
    return ctrlKey && !shiftKey && !altKey && /^(?:Control|Meta)(?:Left|Right)$/.test(code) ? 'Ctrl+Win' : '';
  }
  const key = /^(?:Key[A-Z]|Digit[0-9]|Space|F\d{1,2})$/.test(code) ? code.replace(/^(?:Key|Digit)/, '') : '';
  if (!key) return '';
  const result = [ctrlKey && 'Ctrl', altKey && 'Alt', shiftKey && 'Shift', key].filter(Boolean).join('+');
  return isVoiceShortcut(result) ? result : '';
}
