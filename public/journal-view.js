import { actionNames, categories, cleanEvent, eventTypes, exportEvents, logTag, threadTag } from './operation-log.js';
import { element } from './message.js';

const types = { all: '全部', ...categories };
const date = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const when = value => value > 0 && value <= 8640000000000000 ? date.format(value) : '时间未知';

export function mountJournal({ root, scope, journal, remote, jump, reload, download, currentRows }) {
  let groups = [], local = [], server = [], rows = [], closed = false;
  const scoped = Boolean(scope?.threadId);
  let pageSize = 40, kind = 'all', ref = '', current = '', pending, seq = 0, remoteSeq = 0;
  let remoteState = remote ? '正在读取电脑记录' : '当前电脑未提供详细记录', temporary = false;
  const tag = scope && threadTag(scope.agent, scope.threadId);
  const button = (text, run, className = 'action-button') => {
    const node = element('button', text, className);
    node.type = 'button';
    node.onclick = run;
    return node;
  };
  const panel = element('div', '', 'journal-panel');
  const bar = element('div', '', 'journal-bar');
  const search = element('input', '', 'journal-search');
  search.type = 'search';
  search.placeholder = scoped ? '搜索故障、状态码或关联号' : '搜索电脑、会话、故障或关联号';
  search.setAttribute('aria-label', search.placeholder);
  bar.append(search);
  const counts = element('div', '', 'journal-tabs');
  const quick = new Map();
  for (const [key, text] of Object.entries(types)) {
    const option = button(text, () => { kind = key; changed(); }, 'chip');
    quick.set(key, option);
    counts.append(option);
  }
  const clearRef = button('取消关联筛选', () => { ref = ''; changed(); }, 'chip');
  clearRef.hidden = true;
  counts.append(clearRef);
  const list = element('div', '', 'journal-list activity-list');
  const info = element('small', '', 'subtext journal-info');
  const tools = element('div', '', 'journal-tools');
  const settings = element('details', '', 'journal-settings');
  settings.append(element('summary', '记录与导出'), element('p',
    '只保留异常、慢响应和恢复记录，不含聊天正文和附件名。本机和电脑各保留 7 天，最多 2,000 条。可查看所连电脑最近 400 条诊断。暂停和清空只影响本机。', 'subtext'));
  const toggle = button('', () => {
    journal.pause(!journal.paused);
    toggle.textContent = journal.paused ? '恢复记录' : '暂停记录';
    render();
  });
  toggle.textContent = journal.paused ? '恢复记录' : '暂停记录';
  const exportButton = button('导出筛选记录', () => {
    if (!rows.length) return;
    download(scoped ? 'MORAI-对话日志' : 'MORAI-全局日志', exportEvents(rows));
  });
  const remove = button('清空本机记录', async () => {
    if (!window.confirm('清空这台设备上所有会话的本机诊断记录？电脑记录和会话内容将保留。')) return;
    remove.disabled = true;
    const ok = await journal.clear();
    remove.disabled = false;
    await refreshLocal();
    if (!ok) info.textContent = '清空失败，请检查本机存储。';
  });
  tools.append(toggle, exportButton, remove);
  settings.append(tools);
  const refresh = button('刷新', () => { reload(); void refreshLocal(); void refreshServer(); }, 'chip');
  bar.append(refresh);
  panel.append(bar, counts, info, settings, list);
  root.replaceChildren(panel);
  function changed() {
    pageSize = 40;
    list.scrollTop = 0;
    current = '';
    render();
  }
  search.oninput = changed;

  function card(row) {
    const wrap = element('article', '', 'journal-row');
    wrap.dataset.type = row.kind;
    const head = element('div', '', 'journal-line');
    const timestamp = element('time', when(row.at));
    const label = types[row.kind];
    head.append(element('strong', label), timestamp);
    if (row.ref) head.append(button('#' + row.ref.slice(0, 8), () => { ref = row.ref; kind = 'all'; search.value = ''; changed(); }, 'journal-ref'));
    const title = row.title || (row.thread ? '会话 ' + row.thread.slice(0, 8) : '');
    const name = [!scoped && row.hostName, !scoped && title].filter(Boolean).join(' · ');
    const detail = element('span', name, 'journal-context');
    detail.dataset.noUiI18n = '';
    const description = element('strong', row.text);
    wrap.append(head, description);
    if (name) wrap.append(detail);
    wrap.append(element('small', [row.server ? '电脑记录' : '本机记录', row.status && 'HTTP ' + row.status,
      row.ms != null && row.ms + ' ms'].filter(Boolean).join(' · '), 'subtext'));
    if (row.target && !scoped) {
      wrap.append(button('打开会话', () => jump(row.owner, row.target), 'activity-row journal-go'));
    }
    return wrap;
  }
  function render() {
    if (closed) return;
    const owners = new Map(), links = new Map(), entries = [];
    const currentHost = logTag(scope.machineId);
    for (const owner of groups) {
      if (owner.state !== 'ready' || !owner.data) continue;
      const host = logTag(owner.data.machine.id);
      if (scoped && host !== currentHost) continue;
      owners.set(host, owner);
      // Activity supplies display names and authorized navigation targets only.
      for (const target of [...owner.rows, ...owner.recent, ...(owner.current ? currentRows() : [])]) {
        const key = host + threadTag(target.agent, target.id);
        if (!links.has(key)) links.set(key, { title: target.title, target, owner });
      }
    }
    for (const row of [...local, ...server]) {
      if (scoped && (row.host !== currentHost || row.thread !== tag)) continue;
      const owner = owners.get(row.host);
      if (!owner && row.host !== currentHost) continue;
      const link = links.get(row.host + row.thread);
      const { label, kind } = eventTypes.get(row.code);
      entries.push({ ...row, ...link, hostName: owner?.name || scope.name, kind,
        text: [row.action && actionNames[row.action], label].filter(Boolean).join(' · ') });
    }
    const term = search.value.trim().toLowerCase().replace(/^#/, '');
    const matches = entries.filter(row => (!ref || row.ref === ref) && (!term ||
      [row.hostName, row.title, row.text, row.target?.label, row.target?.workspace, row.ref, row.thread,
        row.status, types[row.kind]].join(' ').toLowerCase().includes(term)));
    rows = matches.filter(row => kind === 'all' || row.kind === kind).sort((a, b) => b.at - a.at);
    for (const [key, option] of quick) {
      const n = key === 'all' ? matches.length : matches.filter(row => row.kind === key).length;
      option.textContent = types[key] + ' ' + n;
      option.setAttribute('aria-pressed', key === kind);
    }
    clearRef.hidden = !ref;
    exportButton.disabled = !rows.length;
    info.textContent = [scoped && (links.get(currentHost + tag)?.title || scope.name), journal.paused && '已暂停本机记录',
      temporary && '仅暂存本页', remoteState].filter(Boolean).join(' · ');
    const visible = rows.slice(0, pageSize);
    const signature = JSON.stringify([rows.length, visible.map(r => [r.at, r.text, r.ref, r.kind,
      r.hostName, r.thread, r.title, r.ms, r.status, r.server, r.target?.id])]);
    if (current === signature) return;
    current = signature;
    const scroll = list.scrollTop;
    list.replaceChildren(...(visible.length ? visible.map(card) : [element('p', term || ref || kind !== 'all' ? '暂无匹配记录' : '暂无异常记录', 'subtext')]));
    if (rows.length > pageSize) list.append(button('再显示 40 条', () => { pageSize += 40; render(); }));
    list.scrollTop = scroll;
  }
  async function refreshLocal() {
    const version = ++seq;
    const result = await journal.read();
    if (closed || version !== seq) return;
    local = result.rows;
    temporary = result.temporary;
    render();
  }
  async function refreshServer() {
    if (!remote || closed) return;
    const version = ++remoteSeq;
    try {
      const data = await remote(tag);
      if (closed || version !== remoteSeq) return;
      server = data.events.map(cleanEvent).filter(row => row && (!scoped || row.thread === tag))
        .map(row => ({ ...row, server: true, host: logTag(scope.machineId) }));
      remoteState = (scoped ? '本会话电脑记录 ' : '当前电脑诊断 ') + server.length + ' 条';
    } catch (error) {
      if (closed || version !== remoteSeq) return;
      server = [];
      remoteState = error.status === 403 ? '电脑诊断需管理权限' : '电脑诊断暂不可用';
    }
    render();
  }
  const unsubscribe = journal.subscribe(() => { pending ??= setTimeout(() => { pending = undefined; void refreshLocal(); }, 300); });
  void refreshLocal();
  void refreshServer();
  // Keep diagnostics live only while the panel is visible.
  const resume = () => {
    if (!document.hidden && root.isConnected && !closed) { void refreshLocal(); void refreshServer(); }
  };
  document.addEventListener('visibilitychange', resume);
  const poll = remote && setInterval(() => {
    if (!document.hidden && root.getClientRects().length) void refreshServer();
  }, 30000);
  return {
    update(next) { groups = next; render(); },
    close() {
      closed = true;
      clearTimeout(pending);
      clearInterval(poll);
      document.removeEventListener('visibilitychange', resume);
      unsubscribe();
    }
  };
}
