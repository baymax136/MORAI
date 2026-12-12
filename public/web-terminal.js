import { element } from './message.js';

const ANSI_COLORS = {
  30: '#64748b', 31: '#ef4444', 32: '#22c55e', 33: '#eab308',
  34: '#3b82f6', 35: '#a855f7', 36: '#06b6d4', 37: '#e2e8f0',
  90: '#94a3b8', 91: '#f87171', 92: '#4ade80', 93: '#facc15',
  94: '#60a5fa', 95: '#c084fc', 96: '#22d3ee', 97: '#f8fafc'
};

function appendAnsiText(container, text, isError = false) {
  const clean = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const regex = /\x1b\[([0-9;]*)m/g;
  let lastIdx = 0;
  let color = isError ? '#f87171' : '';
  let bold = false;
  let match;
  const frag = document.createDocumentFragment();
  while ((match = regex.exec(clean))) {
    if (match.index > lastIdx) {
      const part = clean.slice(lastIdx, match.index);
      if (color || bold) {
        const span = document.createElement('span');
        if (color) span.style.color = color;
        if (bold) span.style.fontWeight = '600';
        span.textContent = part;
        frag.append(span);
      } else {
        frag.append(document.createTextNode(part));
      }
    }
    const codes = (match[1] || '0').split(';').map(Number);
    for (const c of codes) {
      if (c === 0) { color = isError ? '#f87171' : ''; bold = false; }
      else if (c === 1) bold = true;
      else if (ANSI_COLORS[c]) color = ANSI_COLORS[c];
    }
    lastIdx = regex.lastIndex;
  }
  if (lastIdx < clean.length) {
    const part = clean.slice(lastIdx);
    if (color || bold) {
      const span = document.createElement('span');
      if (color) span.style.color = color;
      if (bold) span.style.fontWeight = '600';
      span.textContent = part;
      frag.append(span);
    } else {
      frag.append(document.createTextNode(part));
    }
  }
  container.append(frag);
  while (container.childNodes.length > 1500) {
    container.firstChild?.remove();
  }
  container.scrollTop = container.scrollHeight;
}

export function openWebTerminalSheet({ showSheet, agentId, threadId, onDismiss }) {
  const content = showSheet('工作区终端');
  const wrap = element('div', '', 'web-terminal');

  const tabBar = element('div', '', 'web-terminal-tabs');
  const addTabBtn = element('button', '+ 新终端', 'action-button');
  addTabBtn.type = 'button';
  tabBar.append(addTabBtn);

  const metaLine = element('p', '正在连接终端…', 'subtext web-terminal-cwd');
  const outputHost = element('div', '', 'web-terminal-screen-host');

  const quickBar = element('div', '', 'web-terminal-keys');
  const quickKeys = [
    ['Ctrl+C', () => activeTab?.interrupt()],
    ['↑', () => cycleHistory(-1)],
    ['↓', () => cycleHistory(1)],
    ['git status', () => runCommand('git status')],
    ['ls', () => runCommand('ls')],
    ['pwd', () => runCommand('pwd')],
    ['清屏', () => { if (activeTab) activeTab.screen.replaceChildren(); }],
    ['重启', () => activeTab?.restart()]
  ];
  for (const [label, fn] of quickKeys) {
    const btn = element('button', label, 'chip web-terminal-key');
    btn.type = 'button';
    btn.addEventListener('click', fn);
    quickBar.append(btn);
  }

  const form = element('form', '', 'web-terminal-input-row');
  const input = element('input');
  input.type = 'text';
  input.autocomplete = 'off';
  input.autocapitalize = 'off';
  input.spellcheck = false;
  input.placeholder = '输入命令后回车执行…';
  const runBtn = element('button', '执行', 'action-button primary');
  runBtn.type = 'submit';
  form.append(input, runBtn);

  wrap.append(tabBar, metaLine, outputHost, quickBar, form);
  content.append(wrap);

  const tabs = [];
  let activeTab = null;
  let seq = 0;
  let historyIndex = -1;

  function cycleHistory(dir) {
    if (!activeTab || !activeTab.history.length) return;
    if (historyIndex === -1) historyIndex = activeTab.history.length;
    historyIndex = Math.max(0, Math.min(activeTab.history.length, historyIndex + dir));
    input.value = activeTab.history[historyIndex] || '';
    input.focus();
  }

  function runCommand(cmd) {
    if (!activeTab) return;
    const text = String(cmd ?? '');
    if (text.trim()) {
      activeTab.history.push(text.trim());
      if (activeTab.history.length > 80) activeTab.history.shift();
    }
    historyIndex = -1;
    appendAnsiText(activeTab.screen, `\x1b[36m$ ${text}\x1b[0m\n`);
    activeTab.sendInput(text + '\n');
  }

  function activateTab(tab) {
    activeTab = tab;
    historyIndex = -1;
    for (const t of tabs) {
      t.tabBtn.classList.toggle('primary', t === tab);
      t.screen.hidden = t !== tab;
    }
    metaLine.textContent = tab ? (tab.cwd ? `${tab.shell} · ${tab.cwd}` : tab.statusText) : '已关闭全部终端';
    if (tab) {
      tab.screen.scrollTop = tab.screen.scrollHeight;
      input.focus();
    }
  }

  function createTab() {
    const id = ++seq;
    const screen = element('pre', '', 'web-terminal-screen');
    screen.hidden = true;
    outputHost.append(screen);

    const tabChip = element('span', '', 'web-terminal-tab-group');
    const tabBtn = element('button', `终端 ${id}`, 'action-button');
    tabBtn.type = 'button';
    const closeBtn = element('button', '×', 'web-terminal-tab-close');
    closeBtn.type = 'button';
    closeBtn.title = '关闭该终端';
    tabChip.append(tabBtn, closeBtn);
    tabBar.insertBefore(tabChip, addTabBtn);

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${location.host}/api/terminal/ws?` + new URLSearchParams({
      agent: agentId || 'codex',
      thread: threadId || ''
    });
    const ws = new WebSocket(wsUrl);

    const tab = {
      id,
      ws,
      screen,
      tabBtn,
      tabChip,
      cwd: '',
      shell: 'Shell',
      statusText: '正在连接终端…',
      history: [],
      sendInput(data) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data }));
        } else {
          appendAnsiText(screen, '终端连接已断开，请点击「重启」或新建标签。\n', true);
        }
      },
      interrupt() {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'interrupt' }));
      },
      restart() {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'restart' }));
      },
      close() {
        try { ws.close(); } catch {}
        tabChip.remove();
        screen.remove();
        const idx = tabs.indexOf(tab);
        if (idx >= 0) tabs.splice(idx, 1);
        if (activeTab === tab) activateTab(tabs[Math.max(0, idx - 1)] || null);
      }
    };

    ws.addEventListener('message', event => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'ready') {
        tab.cwd = msg.cwd || '';
        tab.shell = msg.shell || 'Shell';
        tab.statusText = `${tab.shell} · ${tab.cwd}`;
        if (activeTab === tab) metaLine.textContent = tab.statusText;
      } else if (msg.type === 'output') {
        appendAnsiText(screen, msg.data, msg.stream === 'stderr');
      } else if (msg.type === 'error') {
        appendAnsiText(screen, `\n[错误] ${msg.message}\n`, true);
      } else if (msg.type === 'exit') {
        appendAnsiText(screen, `\n[进程已退出，退出码 ${msg.code ?? 0}]\n`, true);
      }
    });
    ws.addEventListener('close', () => {
      tab.statusText = '终端连接已关闭';
      if (activeTab === tab) metaLine.textContent = tab.statusText;
    });

    tabBtn.addEventListener('click', () => activateTab(tab));
    closeBtn.addEventListener('click', () => tab.close());
    tabs.push(tab);
    activateTab(tab);
  }

  addTabBtn.addEventListener('click', () => createTab());
  form.addEventListener('submit', event => {
    event.preventDefault();
    const cmd = input.value;
    input.value = '';
    runCommand(cmd);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowUp') { event.preventDefault(); cycleHistory(-1); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); cycleHistory(1); }
    else if (event.key === 'c' && event.ctrlKey && !input.value) { event.preventDefault(); activeTab?.interrupt(); }
  });

  createTab();

  onDismiss?.(() => {
    for (const t of [...tabs]) {
      try { t.ws.close(); } catch {}
    }
    tabs.length = 0;
  });
}
