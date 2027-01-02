import { localizeError } from './error-text.js';
import { icon } from './icons.js';
import { element } from './message.js';

const commandStatuses = {
  inProgress: '运行中', pending: '待启动', completed: '已完成', failed: '失败',
  timedOut: '超时', interrupted: '已停止', declined: '已拒绝'
};
const stepStatuses = { pending: '待处理', inProgress: '进行中', completed: '已完成' };

function elapsed(task) {
  const milliseconds = task.duration ??
    (task.status === 'inProgress' && task.startedAt != null ? Date.now() - task.startedAt : null);
  if (milliseconds === null) return '';
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 1) return milliseconds <= 0 ? '刚开始' : '少于 1 秒';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours && hours + ' 小时', minutes && minutes + ' 分钟', seconds % 60 + ' 秒'].filter(Boolean).join(' ');
}

export function installTaskPanels({ sheet, openSheet, commandsButton, progressButton, progressLabel, readCommand }) {
  let commands = [];
  let steps = [];
  let threadId;
  let panel;

  function closePanel() {
    panel?.detail?.cancel();
    panel = undefined;
  }

  function isOpen(view) {
    return view === panel && sheet.open && view.content.isConnected;
  }

  function renderList() {
    if (!panel || !isOpen(panel) || panel.detail) return;
    const data = panel.kind === 'commands' ? commands : steps;
    const signature = JSON.stringify(data);
    if (signature === panel.signature) return;
    panel.signature = signature;
    if (panel.kind === 'commands') {
      const rows = commands.map(task => {
        const row = element('button', '', 'thread-row command-row');
        row.type = 'button';
        const label = element('div');
        const name = element('strong', task.title || '运行命令');
        name.title = name.textContent;
        label.append(name, element('small', commandStatuses[task.status] || '状态未知', 'task-status'));
        row.dataset.status = task.status;
        row.append(icon('terminal'), label, icon('chevron-right'));
        row.addEventListener('click', () => openDetail(task));
        return row;
      });
      panel.content.replaceChildren(...(rows.length ? rows : [element('p', '暂无命令任务。', 'subtext')]));
    } else {
      const list = element('ol', '', 'task-todo');
      for (const step of steps) {
        const row = element('li');
        row.dataset.status = step.status;
        const mark = element('span', '', 'task-step-icon');
        mark.setAttribute('aria-hidden', 'true');
        if (step.status === 'completed') mark.append(icon('check'));
        row.append(mark, element('span', step.title), element('small', stepStatuses[step.status], 'task-status'));
        list.append(row);
      }
      panel.content.replaceChildren(steps.length ? list : element('p', '当前任务暂无待办。', 'subtext'));
    }
  }

  function openDetail(task) {
    const view = panel;
    const target = threadId;
    const controller = new AbortController();
    let timer;
    const detail = { cancel() { controller.abort(); clearTimeout(timer); } };
    view.detail = detail;
    const back = element('button', '返回任务列表', 'action-button');
    back.type = 'button';
    back.dataset.backButton = '';
    back.addEventListener('click', () => {
      detail.cancel();
      view.detail = undefined;
      view.signature = undefined;
      renderList();
    });
    const stateLine = element('p', '', 'task-status');
    const cwd = element('p', '', 'task-directory');
    cwd.hidden = true;
    const status = element('p', '正在读取日志…', 'subtext');
    const log = element('pre', '', 'terminal-text command-log');
    log.hidden = true;
    const capability = element('p', '当前桌面连接无法从网页停止单条命令。', 'subtext');
    const line = element('pre', task.command, 'terminal-text command-line');
    const heading = element('h3', task.title || '运行命令', 'command-detail-title');
    view.content.replaceChildren(back, heading, line, stateLine, cwd, status, log, capability);

    function displayState(data) {
      stateLine.dataset.status = data.status;
      stateLine.textContent = [commandStatuses[data.status] || '状态未知', elapsed(data),
        data.exitCode != null ? '退出码 ' + data.exitCode : ''].filter(Boolean).join(' · ');
      capability.hidden = data.status !== 'inProgress';
    }

    async function refresh() {
      if (!isOpen(view) || view.detail !== detail) return;
      const current = commands.find(command => command.id === task.id) ?? task;
      displayState(current);
      let running = current.status === 'inProgress';
      try {
        const data = await readCommand(target, task.id, controller.signal);
        if (!isOpen(view) || view.detail !== detail) return;
        displayState(data);
        running = data.status === 'inProgress';
        line.textContent = data.command;
        cwd.hidden = !data.cwd;
        cwd.textContent = data.cwd;
        status.hidden = Boolean(data.output) && !data.truncated;
        status.textContent = data.truncated ? '显示最近 128,000 个字符。' : data.output ? '' : '暂无输出';
        log.hidden = !data.output;
        if (log.textContent !== data.output) {
          const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 30;
          log.textContent = data.output;
          if (atEnd) log.scrollTop = log.scrollHeight;
        }
      } catch (error) {
        if (controller.signal.aborted || !isOpen(view)) return;
        status.hidden = false;
        status.textContent = localizeError(error, '读取命令日志失败。');
      }
      if (running && isOpen(view) && view.detail === detail) timer = setTimeout(refresh, 750);
    }
    void refresh();
  }

  function open(kind, title) {
    closePanel();
    const content = element('div', '', 'task-panel');
    openSheet(title).append(content);
    panel = { kind, content };
    renderList();
  }

  commandsButton.addEventListener('click', () => open('commands', '后台 Bash'));
  progressButton.addEventListener('click', () => open('progress', '当前进度'));
  sheet.addEventListener('close', () => { if (!sheet.open) closePanel(); });

  return (thread, state) => {
    if (thread !== threadId && panel && isOpen(panel)) sheet.close();
    threadId = thread;
    commands = state.commands ?? [];
    steps = state.progress ?? [];
    commandsButton.hidden = !commands.length;
    progressButton.hidden = !steps.length;
    progressLabel.textContent = '当前进度 ' + steps.filter(step => step.status === 'completed').length + '/' + steps.length;
    renderList();
  };
}
