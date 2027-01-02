const labels = {
  waiting: '等待中', running: '检查中', pass: '通过', fail: '未通过', partial: '待验证',
  skip: '已跳过', missing: '未安装', manual: '待手动验证', cancelled: '已停止'
};
const groups = {
  probe: '本机环境与接口', replay: 'MORAI 临时会话 · 样例回放', mock: '真实程序 · 本机模拟回复',
  live: '真实账号', manual: '手动验证 · 请在实际使用后记录结果'
};
function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function badge(status) {
  const el = element('span', labels[status], 'diagnostic-badge');
  el.dataset.status = status;
  return el;
}
function button(text, action, primary = false) {
  const el = element('button', text, (primary ? 'primary' : 'secondary') + ' btn-sm');
  el.type = 'button';
  el.onclick = action;
  return el;
}
function count(checks) {
  const passed = checks.filter(c => c.status === 'pass').length;
  const failed = checks.filter(c => c.status === 'fail').length;
  return passed + ' / ' + checks.length + ' 通过' + (failed ? ' · ' + failed + ' 未通过' : '');
}

export function mountDiagnostics(root, request) {
  const expanded = new Map();
  let timer, revision = 0, visible = false, pending = false;
  const title = element('h3', '客户端功能自检');
  const hint = element('p', '默认使用临时会话和本机模拟回复，不向真实账号发消息。未允许接入的客户端只检查安装信息。', 'muted');
  const bar = element('div', '', 'diagnostic-actions');
  const target = element('select');
  target.setAttribute('aria-label', '选择自检客户端');
  target.append(new Option('全部客户端', ''));
  const start = button('开始自检', () => {
    expanded.clear();
    void update({ action: 'start', ...(target.value && { id: target.value }) });
  }, true);
  const once = button('含未接入 · 仅本次测试', () => {
    expanded.clear();
    void update({ action: 'once', ...(target.value && { id: target.value }) });
  });
  once.hidden = true;
  const stop = button('停止自检', () => update({ action: 'stop' }));
  const save = button('导出报告', () => update({ action: 'export' }));
  const status = element('p', '', 'diagnostic-status');
  status.setAttribute('role', 'status');
  const progress = element('progress');
  progress.setAttribute('aria-label', '自检进度');
  const list = element('div', '', 'diagnostic-list');
  bar.append(target, start, once, stop, save);
  root.replaceChildren(title, hint, bar, progress, status, list);
  const renderRow = (row, report) => {
    const card = element('details');
    const summary = element('summary');
    summary.append(element('strong', row.label), element('span', row.version || '', 'muted'),
      element('span', row.checks.length && row.installed ? count(row.checks) : '', 'diagnostic-count'), badge(row.status));
    card.append(summary);
    card.open = expanded.get(row.id) ?? (report.rows.length === 1 || row.status === 'running' || row.status === 'fail');
    summary.addEventListener('click', () => expanded.set(row.id, !card.open));
    for (const [kind, name] of Object.entries(groups)) {
      const items = row.checks.filter(c => c.kind === kind);
      if (!items.length) continue;
      card.append(element('h4', name));
      for (const item of items) {
        const line = element('div', '', 'diagnostic-line');
        const main = element('div');
        main.append(element('span', item.name));
        if (item.detail) main.append(element('p', item.detail, 'muted'));
        line.append(main);
        if (kind === 'manual' && row.status !== 'cancelled') {
          const choice = element('select');
          choice.setAttribute('aria-label', row.label + ' · 手动确认' + item.name);
          for (const value of ['manual', 'pass', 'fail']) choice.append(new Option(labels[value], value));
          choice.value = item.status;
          choice.disabled = report.running;
          choice.onchange = () => {
            expanded.set(row.id, true);
            void update({ action: 'mark', id: row.id, index: row.checks.indexOf(item), status: choice.value });
          };
          line.append(choice);
        } else line.append(badge(item.status));
        card.append(line);
      }
    }
    if (!report.running) {
      const controls = element('div', '', 'diagnostic-actions');
      controls.append(button(row.needsAccess ? '仅本次测试' : '单独复测', () => {
        expanded.set(row.id, true);
        void update({ action: row.needsAccess ? 'retry-once' : 'retry', id: row.id });
      }));
      if (row.canLive && row.status !== 'cancelled') {
        controls.append(button('真实对话测试', () => {
          expanded.set(row.id, true);
          void update({ action: 'live', id: row.id });
        }), element('span', '需再次确认，可能消耗额度', 'muted'));
      }
      if (row.testedAt) controls.append(element('span', new Date(row.testedAt).toLocaleString(), 'muted'));
      card.append(controls);
    }
    return card;
  };
  function draw(report) {
    const { rows, running, stopping, choices } = report;
    if (target.options.length === 1) for (const { label, id } of choices) target.append(new Option(label, id));
    target.disabled = running;
    target.onchange = () => {
      once.hidden = running || !choices.some(c => c.enabled === false && (!target.value || c.id === target.value));
    };
    target.onchange();
    once.disabled = false;
    start.hidden = !!running;
    start.disabled = false;
    stop.hidden = !running;
    stop.disabled = !!stopping;
    save.disabled = running || !rows.length;
    progress.hidden = !running;
    progress.max = report.total || 1;
    progress.value = report.done || 0;
    const active = rows.find(row => row.status === 'running');
    const current = active?.checks.find(item => item.status === 'running');
    const checks = rows.filter(row => row.installed).flatMap(row => row.checks);
    const missing = rows.filter(row => row.status === 'missing').length;
    const manual = checks.filter(c => c.status === 'manual').length;
    const summary = [report.cancelled ? '自检已停止' : '自检完成', checks.length && count(checks),
      manual && manual + ' 项待手动验证', missing && missing + ' 个未安装'].filter(Boolean);
    status.textContent = report.error || (running ? stopping ? '正在停止并清理测试文件…' :
      [report.done + ' / ' + report.total, active?.label || '正在检测本机程序和接口', current?.name].filter(Boolean).join(' · ') :
      rows.length ? summary.join(' · ') : '选择全部或单个客户端，点击「开始自检」。');
    list.replaceChildren(...rows.map(row => renderRow(row, report)));
  }
  async function update(body = { action: 'status' }) {
    if (!visible || (pending && body.action !== 'stop')) return;
    const version = ++revision;
    clearTimeout(timer);
    pending = true;
    if (body.action !== 'status') {
      for (const control of root.querySelectorAll('button,select')) control.disabled = true;
    }
    try {
      let report = await request(body);
      if (version !== revision) return;
      const saved = report.saved;
      if (body.action === 'export') report = await request({ action: 'status' });
      if (version !== revision) return;
      draw(report);
      if (saved) status.textContent = '自检报告已保存。';
      if (report.running) timer = setTimeout(() => update(), 500);
    } catch {
      if (version !== revision) return;
      status.textContent = '操作未完成，请重新打开功能自检后重试。';
      start.disabled = false;
      stop.disabled = false;
    } finally {
      if (version === revision) pending = false;
    }
  }
  return { show(value) {
    visible = value;
    revision++;
    clearTimeout(timer);
    pending = false;
    if (!visible) return;
    stop.hidden = progress.hidden = true;
    start.disabled = save.disabled = true;
    status.textContent = '正在读取自检结果…';
    void update();
  } };
}
