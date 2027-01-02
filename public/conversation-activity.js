import { icon, iconButton } from './icons.js';
import { element } from './message.js';
import { t } from './i18n.js';
import { lockControls } from './setting-controls.js';
import { createActivityNotifier } from './notifications.js';
import { mergeSharedActivity, sharedThreadAccounts } from './activity-threads.js';

const labels = { approval: '待审批', question: '待回答', attention: '待确认', running: '运行中', unread: '已完成未读', complete: '已完成' };
const filters = { all: '全部', pending: '待处理', running: labels.running, unread: labels.unread };
const states = { loading: '连接中', ready: '在线', offline: '离线', grant: '需要授权', auth: '需要配对',
  unavailable: '连接失败', outdated: '请更新电脑端', mismatch: '电脑身份已变更' };
const category = status => ['running', 'unread'].includes(status) ? status : 'pending';
const priority = { pending: 0, running: 1, unread: 2 };
export function mergeLocalReviews(groups, machineId, local) {
  const host = machineId && groups.find(item => item.current && item.id === machineId);
  if (!host) return;
  for (const entry of local) {
    if (entry.machineId !== machineId) continue;
    const match = row => row.agent === entry.agent && row.id === entry.id;
    let row = host.rows.find(match);
    if (!row) {
      row = host.recent.find(match) || { ...entry };
      host.recent = host.recent.filter(other => !match(other));
      host.rows.push(row);
    }
    if (row.kind !== 'pending') row.status = 'attention';
    row.kind = 'pending';
    row.localChecks ??= [];
    row.localChecks.push(entry.localId);
  }
  host.rows.sort((a, b) => priority[a.kind] - priority[b.kind] || b.updatedAt - a.updatedAt);
}
const grantKey = origin => 'morai:activity-grant:' + origin;

function readGrant(origin) {
  try {
    const grant = JSON.parse(localStorage.getItem(grantKey(origin)));
    if (grant?.expires > Date.now()) return grant.token;
  } catch {}
}

async function withDeadline(parent, ms, run) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timeout = setTimeout(cancel, ms);
  parent.addEventListener('abort', cancel, { once: true });
  try {
    return await Promise.race([run(controller.signal), new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
    })]);
  } finally {
    clearTimeout(timeout);
    parent.removeEventListener('abort', cancel);
  }
}

function directSocket(origin, stream = false) {
  const token = readGrant(origin);
  if (!token) throw Object.assign(new Error(), { reason: 'grant' });
  const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/api/activity/shared' + (stream ? '?stream=1' : ''));
  socket.onopen = () => socket.send(token);
  return socket;
}

function readDirect(origin, signal) {
  if (window.__moraiAndroid?.directActivity) {
    return window.__moraiAndroid.directActivity(origin).then(({ status, data }) => {
      if (status !== 200) throw Object.assign(new Error(), { status });
      return data;
    });
  }
  return new Promise((resolve, reject) => {
    const socket = directSocket(origin);
    const close = () => socket.close();
    signal.addEventListener('abort', close, { once: true });
    socket.onmessage = event => {
      try { resolve(JSON.parse(event.data)); } catch (error) { reject(error); }
      close();
    };
    socket.onclose = event => {
      signal.removeEventListener('abort', close);
      reject(Object.assign(new Error(), { reason: event.code === 4001 ? 'grant' : 'unavailable' }));
    };
  });
}

function conversationUrl(host, row) {
  const url = new URL('/', host.origin || location.origin);
  url.searchParams.set('activity', host.data.machine.id);
  if (row.agent === 'chatgpt') {
    url.searchParams.set('mode', 'chatgpt');
    url.searchParams.set('chat', row.id);
  } else {
    url.searchParams.set('agent', row.agent);
    url.searchParams.set('thread', row.id);
  }
  return url;
}

// Keep the routing identity independent from the display name. One computer
// can be reachable via multiple LAN addresses as well as a relay.
function grouped(hosts, acknowledged) {
  const byMachine = new Map();
  for (const host of hosts.values()) {
    const key = host.data?.machine.id || host.id || host.key;
    const previous = byMachine.get(key);
    if (previous && (previous.data || !host.data)) continue;
    const rows = [];
    const recent = [];
    const unavailable = [];
    for (const agent of host.data?.agents ?? []) {
      if (agent.unavailable) unavailable.push(agent.label);
      const accounts = host.peers?.get(agent.id) || [agent.id];
      for (const row of [...agent.threads, ...(agent.recent || [])]) {
        if (!Object.hasOwn(labels, row.status)) continue;
        const seen = row.status === 'unread' &&
          accounts.some(id => row.resultAt <= acknowledged.get(JSON.stringify([key, id, row.id])));
        const status = seen ? 'complete' : row.status;
        const entry = { ...row, status, kind: category(status), agent: agent.id, label: agent.label };
        (status === 'complete' ? recent : rows).push(entry);
      }
    }
    rows.sort((a, b) => priority[a.kind] - priority[b.kind] || b.updatedAt - a.updatedAt);
    recent.sort((a, b) => b.resultAt - a.resultAt);
    byMachine.set(key, { ...host, rows, recent, unavailable });
  }
  return [...byMachine.values()];
}

export function installConversationActivity({ trigger, logOptions, homeTrigger, api, machines, relay, currentMachine, acknowledged, localReviews, checkLocal, onDirectory,
  openPanel, jumpLocal, relativeTime, report, notificationsEnabled, setSystemNotifications, copyTasks, downloadsHub, renderShares }) {
  const badge = element('span', '', 'activity-count');
  badge.hidden = true;
  badge.setAttribute('aria-hidden', 'true');
  trigger.append(badge);
  const hosts = new Map();
  let inlineLog, panel, running, directoryTimer, wakeTimer, directoryRequest, popup, connectedMachine;
  let relayState = relay.active && relay.getStatus().state;
  let filter = 'all';
  let activeTab = 'messages';
  let directory, directoryAt = 0;
  const bridge = globalThis.moraiTaskNotifications;
  const watching = () => Boolean(running && bridge && notificationsEnabled());
  const post = message => {
    if (message.action === 'show' && message.relayHost) {
      const host = hosts.get('relay:' + message.relayHost);
      if (host?.account) relay.rememberActivityHost(host.account);
    }
    bridge.postMessage(JSON.stringify(message));
  };
  const notify = bridge && createActivityNotifier({ post, storage: localStorage });
  function watch() {
    try { if (bridge) post({ action: 'watch', enabled: watching() }); } catch {}
    if (panel?.toggle) panel.toggle.textContent = t(watching() ? '关闭系统通知' : '开启系统通知');
  }

  function jump(host, row) {
    try {
      if (host.current) return jumpLocal(row);
      const url = row && conversationUrl(host, row);
      if (host.origin) return Promise.resolve(machines.connect(url?.href || host.origin)).catch(report);
      if (host.account) relay.switchAccountHost(host.account, url);
      else relay.switchSavedMachine(host.hostId, url);
    } catch (error) { report(error); }
  }

  function authorize(host) {
    const url = new URL('/activity-access.html', host.origin);
    url.searchParams.set('source', location.origin);
    const target = window.open(url.href, '_blank');
    if (!target) return report(new Error('请允许弹出授权页。'));
    popup = { target, origin: host.origin };
  }
  window.addEventListener('message', event => {
    if (!popup || event.source !== popup.target || event.origin !== popup.origin || event.data?.type !== 'morai-activity-grant') return;
    const { token, expires } = event.data.grant ?? {};
    if (!/^[\w-]{43}$/.test(token) || !Number.isSafeInteger(expires)) return;
    try { localStorage.setItem(grantKey(popup.origin), JSON.stringify({ token, expires })); }
    catch { return report(new Error('无法保存会话动态授权。')); }
    popup = null;
    void refresh(true);
  });

  function section(host, rows, duplicate) {
    const group = element('section', '', 'activity-host');
    const head = element('div', '', 'activity-head');
    const name = element('strong', host.name);
    name.dataset.noUiI18n = '';
    head.append(icon('computer'), name);
    if (host.current) head.append(element('small', '当前'));
    const state = element('span', states[host.state], 'activity-connection');
    state.dataset.state = host.state;
    head.append(state);
    group.append(head);
    if (duplicate) group.append(element('small', host.origin || host.hostId?.slice(-8), 'subtext'));
    if (host.state === 'grant') {
      const grant = element('button', '授权查看', 'action-button');
      grant.onclick = () => authorize(host);
      head.append(grant);
    } else if (!host.current && host.state === 'auth') {
      const pair = element('button', '打开并配对', 'action-button');
      pair.onclick = () => jump(host);
      head.append(pair);
    }
    if (!rows.length && host.data && !host.unavailable.length && !host.recent.length) group.append(element('p', '暂无会话动态', 'subtext'));
    function threadButton(row) {
      const button = element('button', '', 'thread-row activity-row');
      button.type = 'button';
      button.dataset.kind = row.status === 'complete' ? 'complete' : row.kind;
      button.dataset.key = JSON.stringify([host.key, row.agent, row.id]);
      const detail = element('div');
      const title = element('strong', row.title || '未命名会话');
      const subtitle = element('small', [row.label, row.workspace !== row.label && row.workspace,
        relativeTime(row.updatedAt)].filter(Boolean).join(' · '));
      subtitle.dataset.noUiI18n = '';
      detail.append(title, subtitle);
      if (row.review === 'handoff') detail.append(element('small', '换号暂停 · 打开会话核对交接记录', 'activity-reason'));
      if (row.localChecks?.length) detail.append(element('small', '送达待核对 · 仅此设备', 'activity-reason'));
      button.append(detail, element('span', labels[row.status], 'activity-status'), icon('chevron-right'));
      button.onclick = () => jump(host, row);
      if (!row.localChecks?.length || !checkLocal) return button;
      const wrapper = element('div', '', 'local-review');
      const check = element('button', '核对发送结果', 'action-button');
      const note = element('small');
      note.setAttribute('role', 'status');
      check.onclick = async () => {
        check.disabled = true;
        note.textContent = '核对中…';
        try {
          for (const id of row.localChecks) note.textContent = await checkLocal(id);
        } catch { note.textContent = '暂时无法核对，请检查连接。'; }
        finally { check.disabled = false; }
      };
      wrapper.append(button, note, check);
      return wrapper;
    }
    group.append(...rows.map(threadButton));
    if (filter === 'all' && host.recent.length) {
      const details = element('details', '', 'activity-recent');
      details.open = panel.expanded.has(host.key);
      details.ontoggle = () => {
        if (!panel?.list.contains(details)) return;
        if (details.open) panel.expanded.add(host.key);
        else panel.expanded.delete(host.key);
      };
      details.append(element('summary', t('最近已读 · 24 小时') + ' (' + host.recent.length + ')'), ...host.recent.map(threadButton));
      group.append(details);
    }
    if (host.unavailable.length) group.append(element('p', host.unavailable.join('、') + ' · ' + t('暂不可用'), 'subtext'));
    return group;
  }

  function loadLog(slot, root, thread) {
    const current = () => (thread ? panel : inlineLog) === slot && root.isConnected;
    root.textContent = '正在读取记录…';
    const options = logOptions(thread);
    import('./journal-view.js').then(({ mountJournal }) => {
      if (!current()) return;
      root.textContent = '';
      slot.journal = mountJournal({ ...options, root, jump, reload: () => void refresh(true) });
      render();
    }).catch(() => { if (current()) root.textContent = '日志加载失败，请重新打开。'; });
    void refresh(true);
  }

  function showDiagnostics(root) {
    const id = currentMachine()?.id;
    if (root && id && inlineLog?.id === id && inlineLog.root === root) return;
    if (inlineLog) {
      inlineLog.journal?.close();
      inlineLog.root.replaceChildren();
      inlineLog = undefined;
    }
    if (!root) return;
    if (!id || !running) {
      root.textContent = '连接电脑后可查看相关诊断。';
      return;
    }
    inlineLog = { root, id };
    loadLog(inlineLog, root);
  }

  function openLog(thread) {
    if (!running || !logOptions || !currentMachine()?.id || !thread?.threadId) return;
    const content = openPanel(() => { panel?.journal?.close(); panel = null; }, '对话日志');
    const root = element('div', '', 'journal-root');
    content.append(root);
    panel = { log: true };
    loadLog(panel, root, thread);
  }

  function render() {
    machines.updateTabs?.(hosts.values());
    const groups = grouped(hosts, acknowledged);
    if (localReviews) mergeLocalReviews(groups, currentMachine()?.id, localReviews());
    const counts = { all: 0, pending: 0, running: 0, unread: 0 };
    for (const host of groups) for (const row of host.rows) {
      counts.all++;
      counts[row.kind]++;
    }
    const copyActive = copyTasks?.activeCount?.() || 0;
    const downloadActive = downloadsHub?.activeCount?.() || 0;
    const totalBadge = counts.pending || counts.all;
    badge.hidden = !totalBadge;
    badge.textContent = totalBadge > 99 ? '99+' : String(totalBadge);
    badge.dataset.pending = String(counts.pending > 0);
    const titleParts = [t('消息中心'), ...Object.keys(priority).map(key => t(filters[key]) + ' ' + counts[key])];
    if (copyActive) titleParts.push('转移中 ' + copyActive);
    if (downloadActive) titleParts.push('下载中 ' + downloadActive);
    trigger.title = titleParts.join(' · ');
    trigger.setAttribute('aria-label', trigger.title);
    inlineLog?.journal?.update(groups);
    if (!panel) return;
    if (panel.log) return panel.journal?.update(groups);
    const request = directoryRequest || [...hosts.values()].some(host => host.request);
    panel.refresh.disabled = Boolean(request) && !groups.some(group => group.data);

    if (panel.tabs) {
      const copyTotal = copyTasks?.getRows?.().length || 0;
      const dlTotal = downloadsHub?.getRows?.().length || 0;
      const tabCounts = {
        messages: counts.all,
        transfers: copyActive || copyTotal,
        downloads: downloadActive || dlTotal
      };
      const tabActiveFlags = {
        messages: counts.pending > 0,
        transfers: copyActive > 0,
        downloads: downloadActive > 0
      };
      for (const [tabKey, btn] of panel.tabs) {
        btn.setAttribute('aria-pressed', String(activeTab === tabKey));
        const pill = btn.querySelector('span');
        if (pill) {
          const val = tabCounts[tabKey];
          pill.hidden = !val;
          pill.textContent = val > 99 ? '99+' : String(val);
          pill.dataset.live = String(Boolean(tabActiveFlags[tabKey]));
        }
      }
    }

    if (panel.filterBar) panel.filterBar.hidden = activeTab !== 'messages';

    if (activeTab === 'shares' && renderShares) {
      if (panel.signature !== 'shares') {
        panel.downloadCtrl?.stop?.();
        panel.downloadCtrl = null;
        panel.signature = 'shares';
        panel.shares = renderShares(panel.list);
      }
      return;
    }
    panel.shares?.stop();
    panel.shares = null;

    if (activeTab === 'transfers' && copyTasks) {
      panel.downloadCtrl?.stop?.();
      panel.downloadCtrl = null;
      const copySig = 'transfers:' + JSON.stringify(copyTasks.getRows().map(r => [r.id, r.status, r.bytes, r.files, r.speedBps, r.currentFile, r.error, r.dest]));
      if (panel.signature !== copySig) {
        panel.signature = copySig;
        copyTasks.renderPanel(panel.list);
      }
      return;
    }

    if (activeTab === 'downloads' && downloadsHub) {
      const dlSig = 'downloads';
      if (panel.signature !== dlSig) {
        panel.signature = dlSig;
        panel.downloadCtrl?.stop?.();
        panel.downloadCtrl = downloadsHub.renderPanel(panel.list);
      } else {
        panel.downloadCtrl?.refresh?.();
      }
      return;
    }

    panel.downloadCtrl?.stop?.();
    panel.downloadCtrl = null;

    for (const [key, button] of panel.buttons) {
      button.setAttribute('aria-pressed', String(filter === key));
      button.lastChild.textContent = counts[key];
    }
    const activeCopyRows = copyTasks?.getRows?.().filter(r => r.status === 'running') || [];
    const activeDlRows = downloadsHub?.getRows?.().filter(r => r.status === '下载中') || [];
    const signature = JSON.stringify([
      'messages',
      filter,
      !counts[filter] && Boolean(request),
      activeCopyRows.map(r => [r.id, r.bytes, r.totalBytes, r.speedBps, r.currentFile]),
      activeDlRows.map(r => [r.name, r.loaded, r.total]),
      groups.map(({ key, state, name, rows, recent, unavailable }) => [key, state, name, rows, recent, unavailable]),
      Math.floor(Date.now() / 60000)
    ]);
    if (panel.signature === signature) return;
    panel.signature = signature;
    const focused = document.activeElement?.dataset?.key;
    const cards = [];
    if (filter === 'all' || filter === 'running') {
      if (activeCopyRows.length) {
        const box = element('section', '', 'activity-host activity-live-section');
        const head = element('div', '', 'activity-head');
        head.append(icon('computer'), element('strong', '进行中的转移'));
        const viewAll = element('button', '查看全部', 'action-button');
        viewAll.type = 'button';
        viewAll.onclick = () => switchTab('transfers');
        head.append(viewAll);
        box.append(head, ...activeCopyRows.map(r => copyTasks.renderTaskCard(r, { compact: true })));
        cards.push(box);
      }
      if (activeDlRows.length) {
        const box = element('section', '', 'activity-host activity-live-section');
        const head = element('div', '', 'activity-head');
        head.append(icon('folder'), element('strong', '进行中的下载'));
        const viewAll = element('button', '查看全部', 'action-button');
        viewAll.type = 'button';
        viewAll.onclick = () => switchTab('downloads');
        head.append(viewAll);
        for (const r of activeDlRows) {
          const pct = r.total > 0 ? Math.min(100, Math.floor((r.loaded || 0) * 100 / r.total)) : null;
          const rowEl = element('div', '', 'copy-task-card');
          const rowHead = element('div', '', 'copy-task-head');
          rowHead.append(element('strong', [r.source, r.name].filter(Boolean).join(' · ')), element('span', pct === null ? '下载中' : pct + '%', 'activity-status'));
          const track = element('div', '', 'copy-task-track');
          const fill = element('div', '', 'copy-task-fill');
          if (pct === null) { track.dataset.indeterminate = 'true'; fill.style.width = '35%'; }
          else fill.style.width = pct + '%';
          track.append(fill);
          rowEl.append(rowHead, track);
          box.append(rowEl);
        }
        cards.push(box);
      }
    }
    for (const host of groups) {
      const rows = host.rows.filter(row => filter === 'all' || row.kind === filter);
      if (filter !== 'all' && !rows.length) continue;
      cards.push(section(host, rows, groups.some(other => other !== host && other.name === host.name)));
    }
    panel.list.replaceChildren(...(cards.length ? cards : [element('p', request ? '刷新中' : '暂无会话动态', 'subtext')]));
    if (focused) [...panel.list.querySelectorAll('.activity-row')].find(row => row.dataset.key === focused)?.focus({ preventScroll: true });
  }

  const enabled = () => running && (!document.hidden || watching());

  function accept(host, data) {
    if (!data?.machine?.id || !Array.isArray(data.agents) ||
        !data.agents.every(agent => Array.isArray(agent?.threads) && (!agent.recent || Array.isArray(agent.recent)))) {
      throw Object.assign(new Error(), { status: 404 });
    }
    if (host.id && data.machine.id !== host.id) throw Object.assign(new Error(), { reason: 'mismatch' });
    // A slower snapshot must not undo an update received over the stream.
    if (host.data?.at > data.at) return;
    const profiles = host.current ? (currentMachine() ?? connectedMachine)?.agents : data.machine.agents;
    host.peers = sharedThreadAccounts(Array.isArray(profiles) ? profiles : data.agents);
    host.data = { ...data, agents: mergeSharedActivity(data.agents, host.peers) };
    host.state = 'ready';
    if (watching()) {
      try {
        notify(host.data, host.hostId ? { relayHost: host.hostId } : { directOrigin: host.origin });
      } catch { /* The notification bridge may have been detached. */ }
    }
  }

  function disconnect(host) {
    clearTimeout(host.watchdog);
    const source = host.source;
    host.source = null;
    source?.close();
    host.channel?.close();
    host.channel = null;
  }

  function cancel(host) {
    clearTimeout(host.timer);
    host.request?.abort();
    host.request = null;
    disconnect(host);
  }

  function subscribe(host) {
    if (host.source || Date.now() < host.retryAt) return;
    let source;
    function expectFrame(ms) {
      clearTimeout(host.watchdog);
      host.expires = Date.now() + ms;
      host.watchdog = setTimeout(lost, ms);
    }
    function lost() {
      if (host.source !== source) return;
      disconnect(host);
      // A proxy that rejects streams must not trigger a tight reconnect loop.
      host.retryAt = Date.now() + 6000;
      void load(host);
    }
    function receive(text) {
      if (host.source !== source) return;
      try {
        const data = JSON.parse(text);
        if (data !== null) {
          accept(host, data);
          render();
        }
        expectFrame(30000);
      } catch { lost(); }
    }
    try {
      if (!host.current && host.origin && window.__moraiAndroid?.directActivity) {
        source = window.__moraiAndroid.streamDirectActivity?.(host.origin, receive, lost);
        if (!source) return;
      } else {
        source = host.current ? new EventSource('/api/activity/events')
          : host.origin ? directSocket(host.origin, true) : host.channel.events();
        source.onmessage = event => receive(event.data);
        source.onerror = lost;
        source.onclose = lost;
      }
      host.source = source;
      expectFrame(11000);
    } catch {
      disconnect(host);
    }
  }

  function load(host, { force = false, initial = false } = {}) {
    if (!enabled() || host.request && !force) return;
    host.loading = loadSnapshot(host, initial);
    return host.loading;
  }

  async function loadSnapshot(host, initial) {
    clearTimeout(host.timer);
    if (host.request) {
      host.request.abort();
      if (!host.source) disconnect(host);
    }
    const controller = host.request = new AbortController();
    const before = host.data;
    try {
      const data = await withDeadline(controller.signal, 11000, signal => {
        if (host.current) return api('/api/activity', undefined, { signal });
        if (host.origin) return readDirect(host.origin, signal);
        host.channel ??= relay.openActivity(host.hostId, host.account);
        return host.channel.read(signal);
      });
      if (host.request !== controller) return;
      if (before !== host.data && !(data?.at > host.data?.at)) return;
      accept(host, data);
      if (data?.events === true) subscribe(host);
      else disconnect(host);
    } catch (error) {
      if (host.request !== controller) return;
      // Keep a healthy stream if only its periodic verification timed out.
      if (!host.source || error.reason || error.terminal || [401, 403, 404].includes(error.status)) {
        disconnect(host);
        host.data = null;
        host.state = error.reason || (error.status === 404 ? 'outdated' : error.code === 'HOST_OFFLINE' ? 'offline'
          : error.terminal || error.code === 'DIRECT_NOT_OPENED' || [401, 403].includes(error.status) ? 'auth' : 'unavailable');
      }
    } finally {
      if (host.request === controller) {
        host.request = null;
        if (!host.source) disconnect(host);
        render();
        const retry = initial && host.current && (!host.data || host.data.agents.some(agent => agent.unavailable) || badge.hidden);
        const delay = retry ? 2500 : host.source ? 60000 : panel ? 7000 : 15000;
        host.due = Date.now() + delay;
        if (!document.hidden) host.timer = setTimeout(() => void load(host), delay);
      }
    }
  }

  // Keep one independent request, subscription and fallback clock per route.
  // Discovering account machines never blocks the current or saved machines.
  function reconcile({ force = false, initial = false, backgroundCheck = false } = {}) {
    const machine = currentMachine() ?? connectedMachine;
    const active = machine && relay.active && relay.getStatus().hostId;
    const keys = new Set();
    function register(entry) {
      keys.add(entry.key);
      let host = hosts.get(entry.key);
      if (host && (host.id !== entry.id || host.hostId !== entry.hostId ||
          host.account?.hostPublicKey !== entry.account?.hostPublicKey)) {
        cancel(host);
        host = null;
      }
      const fresh = !host;
      host ??= { state: 'loading' };
      Object.assign(host, entry);
      hosts.set(entry.key, host);
      // A suspended WebView may wake before the watchdog timer is delivered.
      const expired = host.source && Date.now() >= host.expires;
      if (expired) disconnect(host);
      if (initial) host.retryAt = 0;
      const due = backgroundCheck && (!host.source || Date.now() >= host.due);
      if (fresh || initial || force || due || expired) void load(host, { force, initial });
    }
    if (machine) register({ key: 'current', current: true, id: machine.id, name: machine.name || location.host,
      hostId: active, origin: active ? undefined : location.origin });
    for (const row of machines.savedMachines()) {
      if (row.origin !== location.origin && (!machine || row.id !== machine.id)) register({ ...row, key: row.origin });
    }
    if (relay.active) {
      const saved = new Map(relay.savedMachines().map(host => [host.hostId, host]));
      for (const host of directory?.hosts || []) {
        saved.set(host.hostId, { ...host, account: { ...host, relays: directory.relays, sessionToken: directory.relaySessionToken } });
      }
      for (const { hostId, machineName, account } of saved.values()) {
        if (hostId !== active) register({ key: 'relay:' + hostId, name: machineName || 'MORAI', hostId, account });
      }
    }
    for (const [key, host] of hosts) {
      if (keys.has(key)) continue;
      cancel(host);
      hosts.delete(key);
    }
    render();
  }

  async function refresh(force = false, initial = false) {
    if (!enabled()) return;
    if (force) clearTimeout(wakeTimer);
    clearTimeout(directoryTimer);
    if (!document.hidden) directoryTimer = setTimeout(refresh, 15000);
    reconcile({ force, initial, backgroundCheck: document.hidden });
    if (!relay.active || relay.serverInfo?.authMode && relay.serverInfo.authMode !== 'subscription') return;
    if (!force && (directoryRequest || Date.now() - directoryAt < 30000)) return;
    directoryRequest?.abort();
    const controller = directoryRequest = new AbortController();
    directoryAt = Date.now();
    try {
      const result = await withDeadline(controller.signal, 6000, signal => relay.fetchOnlineHosts(signal));
      if (!controller.signal.aborted) {
        directory = result;
        onDirectory?.(result);
      }
    } catch (error) {
      if ([401, 403].includes(error.status) && !controller.signal.aborted) directory = null;
    } finally {
      if (directoryRequest === controller) {
        directoryRequest = null;
        reconcile();
      }
    }
  }

  function switchTab(nextTab) {
    if (!panel) return;
    if (activeTab !== nextTab) {
      activeTab = nextTab;
      panel.signature = '';
      panel.list.scrollTop = 0;
    }
    render();
  }

  function openCenter(initialTab = 'messages') {
    const nextTab = (initialTab === 'transfers' && copyTasks) || (initialTab === 'downloads' && downloadsHub) ||
      (initialTab === 'shares' && renderShares)
      ? initialTab
      : 'messages';
    if (panel && !panel.log) {
      switchTab(nextTab);
      if (panel?.list) panel.list.scrollTop = 0;
      return;
    }
    filter = 'all';
    activeTab = nextTab;
    const content = openPanel(() => {
      panel?.downloadCtrl?.stop?.();
      panel?.shares?.stop();
      panel = null;
    }, '消息中心');
    let tabs = null;
    let tabBar = null;
    if (copyTasks || downloadsHub || renderShares) {
      tabBar = element('div', '', 'activity-tabs');
      tabBar.setAttribute('role', 'tablist');
      tabs = new Map();
      const defs = [
        ['messages', '消息'],
        ...(copyTasks ? [['transfers', '转移']] : []),
        ...(downloadsHub ? [['downloads', '下载']] : []),
        ...(renderShares ? [['shares', '分享']] : [])
      ];
      for (const [key, label] of defs) {
        const btn = element('button', label);
        btn.type = 'button';
        btn.dataset.tab = key;
        const pill = element('span', '', 'activity-tab-pill');
        pill.hidden = true;
        btn.append(pill);
        btn.onclick = () => switchTab(key);
        tabs.set(key, btn);
        tabBar.append(btn);
      }
    }
    const bar = element('div', '', 'activity-filters');
    const buttons = new Map();
    for (const [key, label] of Object.entries(filters)) {
      const button = element('button', label);
      button.type = 'button';
      button.append(element('b'));
      button.onclick = () => {
        if (filter !== key) panel.list.scrollTop = 0;
        filter = key;
        render();
      };
      buttons.set(key, button);
      bar.append(button);
    }
    const reload = iconButton('refresh', '刷新状态');
    reload.onclick = () => void refresh(true);
    bar.append(reload);
    const list = element('div', '', 'activity-list');
    panel = { tabs, filterBar: bar, buttons, refresh: reload, list, expanded: new Set(), downloadCtrl: null };
    if (bridge) {
      const settings = element('div', '', 'activity-notifications');
      const toggle = panel.toggle = element('button', watching() ? '关闭系统通知' : '开启系统通知', 'action-button');
      lockControls('notify-browser', toggle);
      toggle.onclick = async () => {
        toggle.disabled = true;
        try { await setSystemNotifications(!notificationsEnabled()); } finally { lockControls('notify-browser', toggle); }
      };
      settings.append(element('small', '接收各电脑的待处理和完成提醒，后台运行时会显示常驻通知。'), toggle);
      content.append(settings);
    }
    if (tabBar) content.append(tabBar);
    content.append(bar, list);
    render();
    void refresh(true);
  }

  trigger.addEventListener('click', () => openCenter('messages'));
  homeTrigger?.addEventListener('click', () => openCenter('messages'));
  copyTasks?.onChange?.(event => {
    render();
    if (event?.detail?.type === 'start' && panel && activeTab === 'transfers') {
      panel.list.scrollTop = 0;
    }
  });
  downloadsHub?.onChange?.(() => render());

  function pause() {
    clearTimeout(wakeTimer);
    clearTimeout(directoryTimer);
    directoryRequest?.abort();
    directoryRequest = null;
    for (const host of hosts.values()) cancel(host);
  }
  // A WebView can resume without a visibilitychange. Coalesce the native,
  // browser and network events, then replace any stale background request.
  function wake() {
    if (!running || document.hidden) return;
    clearTimeout(wakeTimer);
    wakeTimer = setTimeout(() => {
      if (!running || document.hidden) return;
      watch();
      void refresh(true, true);
    }, 100);
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) wake();
    else if (!watching()) pause();
  });
  window.addEventListener('morai:foreground', wake);
  window.addEventListener('pageshow', event => { if (event.persisted) wake(); });
  window.addEventListener('morai:message-check', () => {
    if (document.hidden && watching()) void refresh();
  });
  window.addEventListener('online', wake);
  window.addEventListener('morai:relay-status', event => {
    const next = event.detail?.state;
    if (next === 'connected' && relayState !== next) wake();
    relayState = next;
  });
  return {
    open: openCenter, openLog, showDiagnostics,
    render,
    async currentRows(machineId) {
      const host = hosts.get('current');
      if (!host || host.id !== machineId) return [];
      if (!host.data) await host.loading;
      return hosts.get('current') === host ? grouped([host], acknowledged)[0].rows : [];
    },
    handlesNativeAlerts: () => watching() && hosts.get('current')?.state === 'ready',
    check() {
      const host = hosts.get('current');
      if (host && !host.source) void load(host);
    },
    syncNotifications() {
      watch();
      if (enabled()) void refresh(true);
      else pause();
    },
    start(machine = currentMachine()) {
      if (running && machine?.id === connectedMachine?.id) return;
      if (running) pause();
      running = true;
      connectedMachine = machine;
      watch();
      trigger.hidden = !machine;
      if (inlineLog) showDiagnostics(inlineLog.root);
      (machine || !homeTrigger ? trigger : homeTrigger).append(badge);
      void refresh(false, true);
    },
    stop() {
      running = false;
      connectedMachine = undefined;
      watch();
      trigger.hidden = true;
      showDiagnostics(null);
      pause();
      panel?.journal?.close();
      panel?.shares?.stop();
      directory = popup = panel = null;
      directoryAt = 0;
      hosts.clear();
      render();
    }
  };
}
