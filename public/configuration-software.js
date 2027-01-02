const node = (tag, text, className) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
};
const when = value => value ? new Date(value).toLocaleString() : '';
const states = { pass: '检查通过', partial: '待复测', fail: '需检查', missing: '未安装' };
const actions = { scan: '检测本机', check: '检查更新', test: '适配测试', install: '安装', upgrade: '升级' };

export function mountSoftware(root, request, onAlerts = () => {}) {
  let revision = 0, timer, visible, pending, data;
  const bar = node('div', '', 'software-bar');
  const status = node('p', '', 'software-status');
  status.setAttribute('role', 'status');
  const list = node('div', '', 'software-list');
  const notices = node('div', '', 'software-notices');
  const monitor = node('input');
  monitor.type = 'checkbox';
  const watch = node('label', '', 'software-watch');
  watch.append(monitor, '更新提醒（每半小时检查已允许的本机客户端，每 12 小时检查安装源）');
  const all = node('input');
  all.type = 'checkbox';
  const allLabel = node('label', '', 'software-watch');
  allLabel.append(all, '开发者模式 · 同时跟踪全部安装源，包括尚未接入的客户端');
  const help = node('p', '软件安装在这台电脑上。安装后，请在电脑端「选择引擎」中允许接入，并完成登录。测试只检查接口，不发送消息。', 'software-help');
  function button(text, fn, disabled = false, primary = false) {
    const btn = node('button', text, 'software-button' + (primary ? ' is-primary' : ''));
    btn.type = 'button';
    btn.disabled = !!disabled;
    btn.onclick = fn;
    return btn;
  }
  const act = (action, id) => refresh({ action, ...(id && { id }) });
  monitor.onchange = () => act(monitor.checked ? 'watch' : 'pause');
  all.onchange = () => act(all.checked ? 'watch-all' : 'watch');
  root.replaceChildren(bar, watch, allLabel, help, notices, status, list);

  function confirmInstall(entry) {
    const verb = entry.installed ? '升级' : '安装';
    if (!window.confirm('在当前电脑' + verb + ' ' + entry.label + '？\n\n来源为 ' + entry.source + ' · ' + entry.package +
        '。继续表示接受该软件及安装源的许可协议。请先保存工作，安装过程中可能需要在电脑上确认系统授权。')) return;
    void act(entry.installed ? 'upgrade' : 'install', entry.id);
  }

  function exportReport() {
    const { items, moraiVersion, platform } = data;
    const report = { moraiVersion, platform, created: new Date().toISOString(),
      clients: items.map(({ id, label, version, installed, active, latest, source, checkError, test, testedAt }) =>
        ({ id, label, version, installed, active, latest, source, checkError, test, testedAt })) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    const link = node('a');
    link.download = 'morai-clients-' + Date.now() + '.json';
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  function row(item, busy) {
    const el = node('article', '', 'software-item');
    const left = node('div', '', 'software-info');
    const title = node('div', '', 'software-name');
    const eligible = item.installed != null;
    title.append(node('strong', item.label), node('span', item.enabled ? '已允许' : '未接入', item.enabled ? 'allowed' : ''));
    const local = !eligible ? '待检测' : !item.installed ? '未安装' : item.version || '已安装 · 版本未知';
    const target = item.checkError ? '更新源不可用' : item.latest ? '源版本 ' + item.latest :
      item.store ? (item.update ? '商店可更新' : '商店按设备分发') : '';
    left.append(title, node('div', [local, target, item.source].filter(Boolean).join('  ·  '), 'software-meta'));
    if (item.test && item.installed !== false) {
      const result = node('p', (states[item.test.status] || '') + ' · ' + item.test.detail, 'software-test');
      result.dataset.result = item.test.status;
      result.title = when(item.testedAt);
      left.append(result);
    }
    const running = !item.cli && item.installed && item.running !== false;
    const message = item.requirement || (running ? '升级前请退出桌面客户端' : '');
    if (message) left.append(node('p', message, 'software-meta'));
    const controls = node('div', '', 'software-controls');
    if (item.installed && item.enabled) controls.append(button('复测', () => act('test', item.id), busy));
    const current = item.installed && item.version && item.latest && !item.update && !item.checkError;
    const text = item.installed ? current ? '无需升级' : item.update ? '立即升级' : '升级' : '一键安装';
    const install = button(text, () => confirmInstall(item), busy || !data.writable || !eligible || !item.ready || current || running,
      item.update || eligible && !item.installed);
    install.title = item.source + ' · ' + item.package;
    controls.append(install);
    if (item.update) el.classList.add('has-update');
    if (data.job?.id === item.id && data.job.running) el.setAttribute('aria-busy', 'true');
    el.append(left, controls);
    return el;
  }
  function draw(next) {
    data = next;
    const { items, alerts = [], job, writable } = data;
    const busy = !!job?.running;
    bar.replaceChildren(button('重新检测', () => act('scan'), busy), button('检查更新', () => act('check'), busy),
      button('适配测试', () => act('test'), busy, true), button('导出报告', exportReport, busy || !items.some(item => item.scannedAt)));
    monitor.checked = data.watch;
    monitor.disabled = busy || !writable;
    all.checked = data.watchAll;
    all.disabled = busy || !writable || !data.watch;
    notices.replaceChildren();
    onAlerts(alerts.length);
    if (!writable) notices.append(node('p', '安装和提醒设置需使用电脑端、本机管理页、HTTPS 或同账号加密中继。'));
    if (alerts.length) {
      const block = node('details');
      block.open = true;
      block.append(node('summary', '版本与适配提醒 · ' + alerts.length));
      for (const event of alerts) block.append(node('p', event.label + ' · ' + event.detail + ' ' + when(event.at)));
      if (writable) block.append(button('全部已读', () => act('ack'), busy));
      notices.append(block);
    }
    const summary = '已安装 ' + items.filter(i => i.installed).length + ' / ' + items.length +
      ' · 可更新 ' + items.filter(i => i.update).length + (data.checkedAt ? ' · 上次检查 ' + when(data.checkedAt) : '');
    status.textContent = busy ? '正在' + actions[job.action] + ' ' + (items.find(i => i.id === job.id)?.label || '') +
      (job.action === 'check' ? ' ' + job.done + ' / ' + job.total : '') + '…' : job?.error || job?.message || summary;
    status.classList.toggle('is-error', !!job?.error);
    list.replaceChildren();
    for (const cli of [false, true]) {
      const group = items.filter(item => !!item.cli === cli);
      list.append(node('h4', (cli ? '命令行 CLI' : '桌面应用') + ' · ' + group.length));
      for (const item of group) list.append(row(item, busy));
    }
  }
  async function refresh(body, initial = false) {
    if (!visible || pending) return;
    const current = revision;
    pending = true;
    clearTimeout(timer);
    if (body || initial) {
      status.textContent = '正在读取客户端状态…';
      for (const button of root.querySelectorAll('button,input')) button.disabled = true;
    }
    try {
      let next = await request(body);
      if (current !== revision) return;
      if (!Array.isArray(next?.items)) throw Error('请先更新电脑端 MORAI 服务。');
      if (initial && !next.job?.running && next.items.some(i => !i.scannedAt || Date.now() - i.scannedAt > 60000)) {
        next = await request({ action: 'scan' });
      }
      if (current !== revision) return;
      draw(next);
      if (next.job?.running) timer = setTimeout(() => refresh(undefined, initial && next.job.action !== 'scan'), 1300);
    } catch (error) {
      if (current !== revision) return;
      if (data) draw(data);
      status.textContent = error.message || '无法读取客户端状态。';
      status.classList.add('is-error');
      bar.replaceChildren(button('重试', () => refresh(undefined, true)));
    } finally { if (current === revision) pending = false; }
  }
  return {
    show(value) {
      clearTimeout(timer);
      revision++;
      pending = false;
      visible = value;
      data = undefined;
      for (const el of [bar, list, notices, status]) el.replaceChildren();
      monitor.disabled = all.disabled = true;
      if (visible) void refresh(undefined, true);
    }
  };
}
