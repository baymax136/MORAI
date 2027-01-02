import { element } from './message.js';

const prefKey = 'morai.terminal.v1';
const keys = new Map([
  ['Esc', '\x1b'], ['Tab', '\t'], ['Shift+Tab', '\x1b[Z'], ['回车', '\r'], ['退格', '\x7f'],
  ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'],
  ['Home', '\x1b[H'], ['End', '\x1b[F'], ['Delete', '\x1b[3~'], ['PageUp', '\x1b[5~'], ['PageDown', '\x1b[6~'],
  ...Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', (c, i) => ['Ctrl+' + c, String.fromCharCode(i + 1)])
]);
const actions = [...keys.keys(), '清屏', '重启', '全屏 / 抽屉', '新终端', '命令'];
const defaults = ['Ctrl+C', 'Esc', 'Tab', '↑', '↓', '←', '→', '回车', '清屏', 'git status', 'ls', 'pwd', '重启']
  .map(label => actions.includes(label) ? { action: label } : { action: '命令', command: label });

export function terminalSequence(action, applicationCursor) {
  const data = keys.get(action);
  return applicationCursor && /^\x1b\[[A-DHF]$/.test(data) ? data.replace('[', 'O') : data;
}

export function terminalPreferences() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(prefKey)); } catch {}
  const shortcuts = saved?.shortcuts;
  return {
    fullscreen: saved?.fullscreen === true,
    fontSize: Number.isInteger(saved?.fontSize) && saved.fontSize >= 10 && saved.fontSize <= 22
      ? saved.fontSize : matchMedia('(pointer: coarse)').matches ? 12 : 14,
    showInput: saved?.showInput !== false,
    shortcuts: Array.isArray(shortcuts) && shortcuts.every(item => actions.includes(item?.action) &&
      (!item.hotkey || normalize(item.hotkey)) && (item.action !== '命令' || typeof item.command === 'string'))
      ? shortcuts : defaults
  };
}

export function saveTerminalPreferences(prefs) {
  try { localStorage.setItem(prefKey, JSON.stringify(prefs)); } catch {}
}

function normalize(raw) {
  const parts = String(raw).toUpperCase().replace(/\s/g, '').split('+');
  const key = parts.pop();
  const modifiers = ['CTRL', 'ALT', 'SHIFT', 'META'].filter(name => parts.includes(name));
  if (parts.length !== modifiers.length || !/^([A-Z0-9]|ENTER|F[1-9]|F1[0-2])$/.test(key)) return '';
  if (!modifiers.some(name => name !== 'SHIFT') && !/^F\d+$/.test(key)) return '';
  return [...modifiers.map(name => name[0] + name.slice(1).toLowerCase()), key === 'ENTER' ? 'Enter' : key].join('+');
}

export function hotkeyFor(event) {
  if (event.isComposing || event.getModifierState?.('AltGraph')) return '';
  const key = event.code?.match(/^(?:Key|Digit)([A-Z0-9])$/)?.[1] || event.key;
  return normalize((event.ctrlKey ? 'Ctrl+' : '') + (event.altKey ? 'Alt+' : '') +
    (event.shiftKey ? 'Shift+' : '') + (event.metaKey ? 'Meta+' : '') + key);
}

export function shortcutEditor(prefs, finish) {
  const form = element('form', '', 'web-terminal-settings');
  const options = element('div', '', 'terminal-settings-options');
  const size = element('select');
  for (let n = 10; n <= 22; n++) size.add(new Option(n + ' px', n));
  size.value = prefs.fontSize;
  const fontLabel = element('label', '字号 ');
  fontLabel.append(size);
  const showInput = element('input');
  showInput.type = 'checkbox';
  showInput.checked = prefs.showInput;
  const inputLabel = element('label');
  inputLabel.append(showInput, ' 显示命令输入框');
  options.append(fontLabel, inputLabel);

  const list = element('div', '', 'terminal-shortcut-list');
  function add({ action, command, hotkey }) {
    const row = element('div', '', 'terminal-shortcut-row');
    const select = element('select');
    select.setAttribute('aria-label', '快捷操作');
    for (const name of actions) select.add(new Option(name, name));
    select.value = action;
    const text = element('input');
    text.placeholder = '要执行的命令';
    text.value = command || '';
    text.autocapitalize = 'off';
    text.spellcheck = false;
    text.maxLength = 512;
    function toggleCommand() {
      text.hidden = select.value !== '命令';
      text.required = !text.hidden;
    }
    select.addEventListener('change', toggleCommand);
    toggleCommand();
    const binding = element('input');
    binding.placeholder = '如 Alt+1';
    binding.setAttribute('aria-label', '键盘快捷键');
    binding.value = hotkey || '';
    binding.autocomplete = 'off';
    binding.spellcheck = false;
    binding.addEventListener('keydown', event => {
      const combo = hotkeyFor(event);
      if (!combo) return;
      event.preventDefault();
      binding.value = combo;
      binding.setCustomValidity('');
    });
    binding.addEventListener('input', () => binding.setCustomValidity(''));
    const remove = element('button', '×', 'web-terminal-tab-close');
    remove.type = 'button';
    remove.title = '删除快捷操作';
    remove.onclick = () => row.remove();
    row.append(select, text, binding, remove);
    list.append(row);
    return select;
  }
  prefs.shortcuts.forEach(add);
  const footer = element('div', '', 'terminal-settings-options');
  const append = element('button', '+ 添加', 'action-button');
  const reset = element('button', '恢复默认', 'action-button');
  const cancel = element('button', '取消', 'action-button');
  const save = element('button', '保存', 'action-button primary');
  append.type = reset.type = cancel.type = 'button';
  append.onclick = () => add({ action: '命令' }).focus();
  reset.onclick = () => { list.replaceChildren(); defaults.forEach(add); };
  cancel.onclick = () => finish();
  footer.append(append, reset, cancel, save);
  form.append(options, element('p', '每行对应一个快捷按钮。可按下组合键或手填 Alt+1、Ctrl+Shift+K、F2 等，留空仅显示按钮。命令会保存在本机，触发后立即执行，请勿填写密码。', 'subtext'), list, footer);
  form.onsubmit = event => {
    event.preventDefault();
    const shortcuts = [];
    for (const row of list.children) {
      const [select, text, binding] = row.children;
      const action = select.value;
      const hotkey = normalize(binding.value);
      if (binding.value.trim() && (!hotkey || shortcuts.some(item => item.hotkey === hotkey))) {
        binding.setCustomValidity(hotkey ? '快捷键已被占用' : '请使用组合键或 F1 至 F12');
        binding.reportValidity();
        binding.setCustomValidity('');
        return;
      }
      shortcuts.push({ action, hotkey, command: action === '命令' ? text.value : undefined });
    }
    finish({ shortcuts, fontSize: Number(size.value), showInput: showInput.checked });
  };
  return form;
}
