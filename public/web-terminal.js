import { element } from './message.js';
import {
  terminalPreferences, saveTerminalPreferences, shortcutEditor, terminalSequence, hotkeyFor
} from './terminal-shortcuts.js';

export function openWebTerminalSheet({ showSheet, agentId, threadId, onDismiss }) {
  const content = showSheet('工作区终端');
  const sheet = content.closest('dialog');
  const prefs = terminalPreferences();
  const tabs = [];
  let active, editor, Terminal, FitAddon;
  let seq = 0;
  let disposed = false;
  const controller = new AbortController();
  const { signal } = controller;
  const touch = matchMedia('(pointer: coarse)').matches;

  function button(label, click, className = 'action-button') {
    const btn = element('button', label, className);
    btn.type = 'button';
    btn.addEventListener('click', click);
    return btn;
  }

  const toolbar = element('div', '', 'web-terminal-toolbar');
  const tabBar = element('div', '', 'web-terminal-tabs');
  const addTab = button('+', createTab);
  addTab.title = '新终端';
  addTab.setAttribute('aria-label', addTab.title);
  addTab.disabled = true;
  const settings = button('快捷键', () => editor ? finishEditing() : editShortcuts());
  settings.disabled = true;
  const mode = button('', toggleMode);
  toolbar.append(tabBar, addTab, settings, mode);
  sheet.querySelector('.sheet-header').insertBefore(toolbar, sheet.querySelector('#sheet-close'));

  const wrap = element('div', '', 'web-terminal');
  const meta = element('div', '正在加载终端…', 'web-terminal-cwd');
  const host = element('div', '', 'web-terminal-screen-host');
  host.dataset.noUiI18n = '';
  const quickBar = element('div', '', 'web-terminal-keys');
  const form = element('form', '', 'web-terminal-input-row');
  const input = element('input');
  input.autocomplete = 'off';
  input.autocapitalize = 'off';
  input.spellcheck = false;
  input.placeholder = '输入命令，或点终端直接打字';
  const run = element('button', '执行', 'action-button primary');
  run.type = 'submit';
  form.append(input, run);
  wrap.append(meta, host, quickBar, form);
  content.append(wrap);

  function syncViewport() {
    const view = window.visualViewport;
    const height = Math.min(view?.height || innerHeight, innerHeight);
    sheet.style.setProperty('--terminal-height', height + 'px');
    sheet.style.setProperty('--terminal-top', (view?.offsetTop || 0) + 'px');
    sheet.toggleAttribute('data-terminal-compact', height < 480);
  }
  function updateMode() {
    wrap.classList.toggle('is-fullscreen', prefs.fullscreen);
    mode.textContent = prefs.fullscreen ? '抽屉' : '全屏';
    mode.title = prefs.fullscreen ? '切换到抽屉模式' : '切换到全屏模式';
  }
  function toggleMode() {
    prefs.fullscreen = !prefs.fullscreen;
    saveTerminalPreferences(prefs);
    updateMode();
    focusTerminal();
  }
  function focusTerminal() {
    if (!touch && !editor) active?.term.focus();
  }

  function status() {
    meta.textContent = active ? active.status : Terminal ? '已关闭全部终端' : '正在加载终端…';
    meta.title = meta.textContent;
    form.hidden = !prefs.showInput && active?.pty !== false;
    input.disabled = run.disabled = !active?.ready;
  }

  function activate(tab) {
    if (active) active.draft = input.value;
    active = tab;
    input.value = tab?.draft || '';
    for (const t of tabs) {
      t.btn.classList.toggle('primary', t === tab);
      t.screen.hidden = t !== tab;
    }
    status();
    if (!tab) return;
    tab.fit.fit();
    tab.chip.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    focusTerminal();
  }

  function send(tab, message) {
    if (tab?.ws?.readyState === WebSocket.OPEN) tab.ws.send(JSON.stringify(message));
  }

  function type(tab, data) {
    if (!tab?.ready) return;
    // Respect the server's 64 KiB limit even for JSON-escaped control bytes.
    for (let pos = 0; pos < data.length;) {
      let end = Math.min(pos + 8192, data.length);
      if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
      send(tab, { type: 'input', data: data.slice(pos, end) });
      pos = end;
    }
  }

  function command(text) {
    if (!active?.ready) return;
    if (text.trim()) {
      active.history.push(text);
      if (active.history.length > 80) active.history.shift();
    }
    active.cursor = active.history.length;
    type(active, text + (active.pty ? '\r' : '\n'));
  }

  function trigger({ action, command: text }) {
    if (action === '全屏 / 抽屉') return toggleMode();
    if (action === '新终端') return createTab();
    if (!active) return;
    if (action === '清屏') active.term.clear();
    else if (action === '重启') {
      if (active.ws.readyState === WebSocket.OPEN) send(active, { type: 'restart' });
      else if (active.ws.readyState === WebSocket.CLOSED) connect(active);
    } else if (action === '命令') command(text);
    else if (action === 'Ctrl+C') send(active, { type: 'interrupt' });
    else if (active.pty) type(active, terminalSequence(action, active.term.modes.applicationCursorKeysMode));
    focusTerminal();
  }

  function renderKeys() {
    status();
    quickBar.hidden = !prefs.shortcuts.length;
    quickBar.replaceChildren(...prefs.shortcuts.map(item => {
      const label = item.command || item.action;
      const btn = button(label, () => trigger(item), 'chip web-terminal-key');
      btn.title = item.hotkey ? label + ' · ' + item.hotkey : label;
      if (item.command) btn.dataset.noUiI18n = '';
      // Keep the mobile keyboard open when sending an extra key.
      btn.addEventListener('mousedown', event => event.preventDefault());
      return btn;
    }));
  }

  function editShortcuts() {
    editor = shortcutEditor(prefs, finishEditing);
    content.append(editor);
    wrap.inert = true;
    settings.classList.add('primary');
    editor.querySelector('select').focus({ preventScroll: true });
  }
  function finishEditing(changes) {
    editor.remove();
    editor = null;
    wrap.inert = false;
    settings.classList.remove('primary');
    if (changes) {
      Object.assign(prefs, changes);
      saveTerminalPreferences(prefs);
      renderKeys();
      for (const tab of tabs) tab.term.options.fontSize = prefs.fontSize;
      active?.fit.fit();
    }
    if (touch) settings.focus({ preventScroll: true });
    else focusTerminal();
  }

  function connect(tab) {
    const { term } = tab;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = new URL(proto + '//' + location.host + '/api/terminal/ws');
    url.search = new URLSearchParams({
      agent: agentId || 'codex', thread: threadId || '', pty: '1', cols: term.cols, rows: term.rows
    });
    const ws = tab.ws = new WebSocket(url.href);
    tab.status = '正在连接终端…';
    status();
    function resize() {
      if (tab.pty) send(tab, { type: 'resize', cols: term.cols, rows: term.rows });
    }
    tab.resize = resize;
    ws.addEventListener('message', event => {
      if (ws !== tab.ws) return;
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'ready') {
        term.reset();
        tab.pty = Boolean(msg.pty);
        tab.ready = true;
        term.options.disableStdin = !tab.pty;
        term.options.convertEol = !tab.pty;
        tab.status = msg.shell + ' · ' + msg.cwd + (tab.pty ? '' : ' · ' + (msg.notice || '旧版服务仅支持命令输入框'));
        resize();
      } else if (msg.type === 'output') {
        term.write(msg.data);
        return;
      } else if (msg.type === 'error' || msg.type === 'exit') {
        tab.status = msg.type === 'error' ? msg.message : '进程已退出，退出码 ' + (msg.code ?? 0);
        if (msg.type === 'exit') tab.ready = false;
        term.writeln('\r\n\x1b[0;91m[' + tab.status + ']\x1b[0m');
      }
      if (tab === active) status();
    });
    ws.addEventListener('close', () => {
      if (ws !== tab.ws) return;
      tab.ready = false;
      tab.status = '终端连接已关闭，请重启或新建终端';
      if (tab === active) status();
    });
  }

  function destroy(tab) {
    const ws = tab.ws;
    tab.ws = null;
    ws?.close();
    tab.term.dispose();
    tab.chip.remove();
    tab.screen.remove();
  }
  function createTab() {
    if (!Terminal || editor) return;
    const screen = element('div', '', 'web-terminal-screen');
    host.append(screen);
    const chip = element('span', '', 'web-terminal-tab-group');
    const btn = button('终端 ' + (++seq), () => activate(tab));
    const close = button('×', () => {
      const index = tabs.indexOf(tab);
      tabs.splice(index, 1);
      destroy(tab);
      if (tab === active) activate(tabs[Math.max(0, index - 1)]);
    }, 'web-terminal-tab-close');
    close.title = '关闭该终端';
    chip.append(btn, close);
    tabBar.append(chip);
    const term = new Terminal({
      fontFamily: '"SFMono-Regular", Consolas, "Liberation Mono", monospace',
      fontSize: prefs.fontSize, lineHeight: 1.15, scrollback: 3000, cursorBlink: true,
      theme: { background: '#0f172a', foreground: '#e2e8f0', cursor: '#93c5fd', selectionBackground: '#334e74' }
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(screen);
    const tab = { term, fit, screen, chip, btn, history: [], cursor: 0, status: '正在连接终端…' };
    tabs.push(tab);
    activate(tab);
    connect(tab);
    term.onResize(() => tab.resize());
    term.onData(data => { if (tab.pty) type(tab, data); });
    // Escape belongs to the foreground program while the terminal has focus.
    term.attachCustomKeyEventHandler(event => {
      if (event.key !== 'Escape') return true;
      event.preventDefault();
      if (event.type === 'keydown' && tab.pty) type(tab, '\x1b');
      return false;
    });
  }

  form.onsubmit = event => {
    event.preventDefault();
    command(input.value);
    input.value = '';
    if (touch) input.focus();
    else focusTerminal();
  };
  input.onkeydown = event => {
    if (!active || event.isComposing) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const dir = event.key === 'ArrowUp' ? -1 : 1;
      active.cursor = Math.max(0, Math.min(active.history.length, active.cursor + dir));
      input.value = active.history[active.cursor] || '';
    } else if (event.key === 'c' && event.ctrlKey && !input.value) {
      event.preventDefault();
      trigger({ action: 'Ctrl+C' });
    }
  };
  sheet.addEventListener('keydown', event => {
    if (editor) return;
    const combo = hotkeyFor(event);
    const item = combo && prefs.shortcuts.find(entry => entry.hotkey === combo);
    if (!item) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) trigger(item);
  }, { capture: true, signal });
  sheet.addEventListener('cancel', event => {
    if (editor) finishEditing();
    else if (prefs.fullscreen) toggleMode();
    else return;
    event.preventDefault();
  }, { signal });

  syncViewport();
  updateMode();
  renderKeys();
  window.visualViewport?.addEventListener('resize', syncViewport, { signal });
  window.visualViewport?.addEventListener('scroll', syncViewport, { signal });
  window.addEventListener('resize', syncViewport, { signal });
  const observer = new ResizeObserver(() => active?.fit.fit());
  observer.observe(host);
  onDismiss?.(() => {
    disposed = true;
    controller.abort();
    observer.disconnect();
    toolbar.remove();
    sheet.style.removeProperty('--terminal-height');
    sheet.style.removeProperty('--terminal-top');
    sheet.removeAttribute('data-terminal-compact');
    for (const tab of tabs) destroy(tab);
    active = null;
    editor?.remove();
    wrap.remove();
  });

  // Only download the emulator when the terminal is opened.
  Promise.all([import('./xterm.js'), import('./xterm-fit.js')]).then(([core, addon]) => {
    if (disposed) return;
    Terminal = core.Terminal;
    FitAddon = addon.FitAddon;
    addTab.disabled = false;
    settings.disabled = false;
    createTab();
  }).catch(error => { meta.textContent = '终端加载失败：' + error.message; });
}
