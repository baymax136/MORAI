import { element } from './message.js';
import { t } from './i18n.js';

const path = '/api/control/processes';
const platforms = { android: '安卓应用', 'ios-web': 'iOS 网页', 'android-web': '安卓网页', 'desktop-web': '电脑网页' };
const statuses = { online: '在线', background: '已转后台', inactive: '不活跃', offline: '离线',
  disconnected: '已断开', switched: '已切换' };

function bindingRow(client, currentClient) {
  const row = element('div', '', 'process-binding');
  const source = [client.tag === currentClient && t('本页'), client.device, t(platforms[client.platform] || '网页') + ' #' + client.tag,
    t(client.via === 'relay' ? '中继' : '直连') + (client.port ? ' :' + client.port : '')];
  const seen = client.lastSeen ? new Date(client.lastSeen).toLocaleTimeString([], { hour12: false }) : '';
  row.dataset.online = String(client.state === 'online');
  row.append(element('span', source.filter(Boolean).join(' · ')),
    element('span', [t(statuses[client.state] || '已断开'), seen].filter(Boolean).join(' · ')));
  return row;
}

export function openProcessManager({ api, content, active, configure, canReconnect, reconnect }) {
  const group = element('div', '', 'process-list');
  const info = element('p', '正在检查进程和窗口…', 'subtext');
  info.setAttribute('role', 'status');
  const notice = element('p', '', 'process-result');
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  const rows = element('div');
  content.append(group);
  const current = () => active() && group.isConnected;
  let timer, busy = false, revision = 0, restart;
  function report(message, error = false) {
    notice.hidden = !message;
    notice.textContent = message;
    notice.dataset.error = String(error);
    if (error) notice.scrollIntoView({ block: 'nearest' });
  }
  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => { if (current()) void refresh(); }, ms);
  }
  function button(parent, label, run) {
    const b = element('button', label, 'action-button');
    b.type = 'button';
    b.onclick = async () => {
      if (!current() || busy) return;
      clearTimeout(timer);
      revision++;
      busy = true;
      b.disabled = true;
      try {
        info.textContent = '正在检查…';
        if (!restart) report('');
        const result = await run();
        if (current() && !result?.stop) await refresh();
      } catch (error) {
        if (!current()) return;
        if (error.status === 403) return fail(error);
        // A rejected preparation or a partially completed close can change
        // the list too. Keep its reason visible across subsequent reads.
        report(error.message, true);
        await refresh();
      }
      finally { busy = false; b.disabled = false; }
    };
    parent.append(b);
    return b;
  }
  function fail(error) {
    if (!current()) return;
    info.textContent = error.message;
    if (error.status === 403) {
      clearTimeout(timer);
      restart = undefined;
      report('');
      rows.replaceChildren();
      button(rows, '打开配置中心', configure);
    } else schedule(3000);
  }
  function card(name, text) {
    const item = element('section', '', 'process-card');
    const actions = element('div', '', 'process-actions');
    item.append(element('strong', name), element('div', text, 'subtext'), actions);
    rows.append(item);
    return { item, actions };
  }
  async function run(app, intent) {
    const { id, label } = app;
    const force = intent === 'force-restart-all';
    const ticket = await api(path, { action: 'prepare', id, intent }, { signal: AbortSignal.timeout?.(30000) });
    if (!ticket.token || !current()) return;
    if (force && !ticket.forceRestartAll) throw Error(t('请先更新电脑端 MORAI，再使用全部强制重启。'));
    const restarting = ticket.action === 'restart';
    const message = intent === 'restart-all'
      ? t('关闭 Codex 的全部 {count} 个窗口并重启？重启后默认只保留一个窗口，并重新接入 CDP。请先保存工作。', { count: ticket.windowCount })
      : (restarting ? '重启 ' : '启动 ') + label + (ticket.cdp ? ' 并接入 CDP' : '') + '？' +
      (restarting ? '这会请求应用退出，可能关闭所有窗口，请先保存工作。' : '') +
      (ticket.cdp ? '电脑上的本地程序可通过调试端口控制此应用。' : '');
    const modes = intent === 'restart-all' && ticket.modes;
    const mixed = modes && (modes.work || modes.instant);
    const prompt = force ? [
      t('强制重启这台电脑上的全部 Codex、Work 和 Instant 窗口？'),
      t('所有终端都会断开。运行中的任务将被中断，草稿、附件和待审批内容可能丢失。'),
      t('确认后立即结束 Codex 主进程并重新启动，不再等待空闲。')
    ].join('\n\n') : mixed ? [
      t('同时关闭以下窗口并重启 Codex？'),
      'Codex × ' + modes.codex + ' · Work × ' + modes.work + ' · Instant × ' + modes.instant,
      t('空闲窗口的绑定将断开。重启后只保留一个 Codex 窗口，请先保存工作。')
    ].join('\n') : message;
    if (!window.confirm(prompt) || !current()) return;
    const result = await api(path, { action: 'run', id, token: ticket.token, confirm: true,
      ...(force && { forceRestartAll: true }), ...(mixed && { includeChatgpt: true }) },
      { signal: AbortSignal.timeout?.(20000) });
    if (current() && (force || intent === 'restart-all') && result?.job) {
      restart = { job: result.job, pid: app.pid, force, checks: 0 };
      report(t('正在关闭窗口并重启 Codex…'));
    }
  }
  function render(app, supported, currentClient) {
    const { id, pid, windows, watching } = app;
    const state = app.multiple ? '多个主进程，暂不可操作' : !pid && !app.cdp ? (app.windowsOnly ? 'CDP 未连接' : '未启动') :
      [app.hung ? '无响应' : '运行中', pid && '主进程 PID ' + pid,
        app.cdp ? 'CDP 已连接' + (app.cdpPort ? ' :' + app.cdpPort : '') : app.cdpEnabled ? 'CDP 无响应' : '',
        windows ? windows.length + ' 个窗口' : '', app.clients != null ? app.clients + ' 个客户端' : ''].filter(Boolean).join(' · ');
    const { item, actions } = card(app.label, state);
    const problem = app.issue || app.error;
    if (problem && problem !== notice.textContent) item.append(element('div', problem, 'subtext'));
    const pending = app.state === 'working' || id === 'codex' && !!restart;
    if (pending) item.append(element('div', '操作中，正在等候应用响应…', 'subtext'));
    else if (!app.multiple && !app.windowsOnly) {
      button(actions, pid ? '重启' : '启动', () => run(app, pid ? 'restart' : 'start'));
      if (id === 'codex' && pid && app.restartAll) {
        button(actions, '关闭全部窗口并重启', () => run(app, 'restart-all'));
      }
      if (id === 'codex' && pid && app.forceRestartAll) {
        button(actions, t('全部强制重启'), () => run(app, 'force-restart-all')).classList.add('process-force');
      }
      if (!app.nativeOnly && !app.cdp) button(actions, pid ? '重启至 CDP' : '启动至 CDP', () => run(app, 'cdp'));
      if (app.cdp && canReconnect(id)) button(actions, '重新接入', () => reconnect(id));
      if (supported) button(actions, watching ? '关闭卡死重启' : '开启卡死重启', async () => {
        if (!watching && !window.confirm('允许 ' + app.label + ' 持续无响应满一分钟后自动重启？强制退出可能丢失未保存的内容。主动退出后不会自动拉起。')) return;
        if (current()) await api(path, { action: 'watch', id, enabled: !watching, confirm: true });
      });
    }
    if (app.clients != null) {
      item.append(element('small', t('连接旁显示最近上报时间。多余的 Codex 窗口连续空闲 5 分钟后自动关闭，包括手动打开和固定绑定的窗口。'), 'subtext'));
    }
    windows?.forEach((w, i) => {
      const row = element('div', '', 'process-window');
      const title = [t('窗口') + ' ' + (w.number ? '#' + w.number : i + 1), w.title].filter(Boolean).join(' · ');
      const mode = w.mode === 'work' ? 'Work' : w.mode === 'instant' ? 'Instant' : w.chatgptMode ? 'ChatGPT' :
        id === 'codex' && w.number && !w.unknown ? 'Codex' : '';
      const detail = [w.unknown && '无法核实', w.hung && '无响应', mode,
        w.rendererPid && '渲染 PID ' + w.rendererPid, w.managed && 'MORAI 创建', w.fixed && t('固定绑定'),
        w.ambiguous && '会话在多个窗口中打开', w.connected && w.viewers + ' 个客户端', w.running && '任务中', w.draft && '有草稿',
        w.focused ? '前台' : w.minimized ? '最小化' : w.visible === false ? '后台' : '',
        w.protection || (w.blocked && !w.unknown && !w.chatgptMode && !w.fixed && w.idleMs == null && '受保护'), w.last && !w.chatgptMode && '保留最后一个窗口',
        w.idleMs != null ? '等待回收 · 空闲 ' + Math.floor(w.idleMs / 1000) + ' 秒' : w.canClose && '空闲'];
      row.append(element('div', title, 'process-window-title'),
        element('small', detail.filter(Boolean).join(' · ') || '已打开', 'subtext'));
      for (const client of w.bindings || []) row.append(bindingRow(client, currentClient));
      if (pending) {
        item.append(row);
        return;
      }
      const controls = element('div', '', 'process-actions');
      if (w.canClose) button(controls, '关闭', async () => {
        if (window.confirm('关闭此空闲窗口？关闭前会再次检查任务和草稿。') && current())
          await api(path, { action: 'close-window', key: w.key, confirm: true });
      });
      if (id === 'codex' && w.forceKey) button(controls, t('强制关闭'), async () => {
        const warning = [
          t('强制关闭 Codex 的「{title}」？', { title }),
          w.connected && t('正在使用此窗口的 {count} 个客户端会断开。', { count: w.viewers }),
          w.ambiguous && t('同一会话在多个窗口中打开，请核对窗口编号和渲染 PID。'),
          w.last && t('关闭最后一个窗口可能导致 Codex 退出。'),
          t('这会跳过正常关闭提示，可能中断任务、丢失草稿和未保存的内容。')
        ].filter(Boolean).join('\n');
        if (window.confirm(warning) && current())
          await api(path, { action: 'force-close-window', key: w.forceKey, confirm: true });
      }).classList.add('process-force');
      if (controls.childElementCount) row.append(controls);
      item.append(row);
    });
    if (app.unbound?.length) {
      item.append(element('small', t('尚未匹配到唯一窗口的连接'), 'subtext'));
      for (const client of app.unbound) item.append(bindingRow(client, currentClient));
    }
  }
  async function refresh() {
    // A late background refresh must not replace a newer confirmation or error.
    clearTimeout(timer);
    const request = ++revision;
    try {
      const view = await api(path, undefined, { signal: AbortSignal.timeout?.(20000) });
      if (request !== revision || !current()) return;
      if (!Array.isArray(view?.apps)) throw new Error(t('未能读取进程列表，稍后自动刷新。'));
      renderView(view);
    } catch (error) {
      if (request === revision) fail(error);
    }
  }
  function updateRestart(app) {
    if (!restart) return;
    if (app?.job && app.job !== restart.job) {
      report(t('已有新的进程操作，请查看最新窗口列表。'));
    } else if (app?.state === 'working') {
      const phase = {
        closing: '正在关闭多余窗口…', quitting: '正在等待 Codex 退出…',
        launching: '正在重新启动 Codex…', checking: '正在核对重启后的窗口…'
      };
      report(t(phase[app.phase] || '正在关闭窗口并重启 Codex…'));
      return;
    } else if (app?.state === 'failed') {
      report(app.error || t('Codex 重启失败，请检查窗口状态。'), true);
    } else if (restart.force && app?.state === 'connected' && app.cdp && app.pid && app.pid !== restart.pid) {
      report(t('已强制重启 Codex，新进程已接入 CDP。'));
    } else if (app?.state === 'connected' && app.cdp && app.pid && app.pid !== restart.pid &&
        app.windows?.length === 1 && app.windows[0].number && !app.windows[0].unknown && !app.windows[0].chatgptMode) {
      report(t('Codex 已重启，已核实仅保留 1 个窗口。'));
    } else if (++restart.checks < 4) {
      report(t('正在核对重启后的窗口…'));
      return;
    } else report(t(restart.force ? '尚未确认 Codex 新进程，请检查下方列表。' : '尚未确认 Codex 已重启并只保留一个窗口，请检查下方列表。'), true);
    restart = undefined;
  }
  function renderView(view) {
    updateRestart(view.apps.find(app => app.id === 'codex'));
    rows.replaceChildren();
    info.textContent = view.supported ? '按应用开启卡死重启。主动退出会保持关闭。' : '当前设备支持手动管理应用。';
    const { actions } = card('MORAI', [view.webPort && '端口 ' + view.webPort, view.supervised && '守护中 · 主进程 ' +
      view.desktopPid + ' · 守护进程 ' + view.guardPid, '服务 PID ' + view.webPid].filter(Boolean).join(' · '));
    if (view.supervised) button(actions, '重启 MORAI', async () => {
      if (!window.confirm('重启这台电脑上的 MORAI？手机和网页会短暂断开。') || !current()) return;
      await api(path, { action: 'restart-morai', confirm: true });
      info.textContent = '已请求重启，重新连接后请刷新。';
      return { stop: true };
    });
    for (const app of view.apps) render(app, view.supported, view.currentClient);
    // Even while the old PID is gone and CDP is not ready, keep polling.
    const pending = restart || view.apps.some(a => a.state === 'working' || a.windows?.some(w => w.idleMs != null));
    schedule(pending ? 1500 : 12000);
  }
  button(group, '刷新状态', async () => {});
  group.append(info, notice, rows);
  busy = true;
  void refresh().finally(() => { busy = false; });
}
