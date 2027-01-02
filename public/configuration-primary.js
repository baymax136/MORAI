import { renderPrimaryOverview, sharingLabels as labels } from './primary-overview.js?v=mcp-mixed-1';
let following = new Set();
let manageLocal = false;

export function isFollowingSetting(key) {
  return following.has(key === 'show-pet' || key.startsWith('pet-') ? 'pets' : 'preferences');
}

// Direct MCP sharing can expose the underlying local settings. Other managed
// forms stay intact and return with their own permissions when sharing ends.
export function setFollowing(scopes = [], local) {
  const next = new Set(scopes || []);
  const canManage = next.has('mcp') && (local ?? manageLocal);
  if (canManage === manageLocal && following.size === next.size && [...next].every(scope => following.has(scope))) return;
  manageLocal = canManage;
  following = next;
  const panels = {
    // Only the notification form is managed. The source, availability and
    // test action are still used to check the shared computer's delivery.
    speech: '#config-speech', tts: '#config-tts', notifications: '#config-notifications-form',
    translation: '#config-translation-form', mcp: '#config-mcp',
    preferences: '#config-preferences, #config-client-defaults, .config-translation-client, #config-voice-input',
  };
  for (const [scope, selector] of Object.entries(panels)) {
    const shared = scope === 'mcp' ? next.has('mcpSync') || next.has('mcp') && !manageLocal : next.has(scope);
    for (const panel of document.querySelectorAll(selector)) {
      panel.classList.toggle('primary-managed', shared);
      for (const child of panel.children) {
        if (child.classList.contains('primary-source')) continue;
        if (shared && !child.inert) {
          child.inert = true;
          child.dataset.primaryInert = '';
        } else if (!shared && child.hasAttribute('data-primary-inert')) {
          child.inert = false;
          delete child.dataset.primaryInert;
        }
      }
      const note = panel.querySelector(':scope > .primary-source');
      if ((shared || scope === 'mcp' && manageLocal) && (!note || scope === 'mcp')) {
        const label = note || document.createElement('p');
        label.className = 'primary-source';
        if (scope === 'mcp' && next.has('mcp')) {
          const link = document.createElement('a');
          link.href = '#config-primary';
          link.textContent = manageLocal ? '选择 MCP 调用来源' : '选择调用主力机的 MCP';
          label.replaceChildren(link);
          if (manageLocal) label.prepend('这里管理副机配置。编辑和同步只影响本机，主力机配置保持不变。', ' ');
        } else label.textContent = '已经随主机更新';
        if (!note) panel.prepend(label);
      } else if (!shared) note?.remove();
    }
  }
  document.documentElement.toggleAttribute('data-primary-pets', next.has('pets'));
  document.documentElement.toggleAttribute('data-primary-prefs', next.has('preferences'));
  window.dispatchEvent(new CustomEvent('morai-following', { detail: { isFollowingSetting } }));
}

const route = '/api/configuration/primary';
const el = key => document.getElementById('primary-' + key);

function installMcpRoutes(run) {
  const list = el('mcp-list'), save = el('mcp-save'), status = el('mcp-status'), mode = el('mcp-mode');
  const clients = { codex: 'Codex', antigravity: 'Antigravity', kimi: 'Kimi Code' };
  const local = { enabled: '副机', disabled: '副机已停用', missing: '副机未配置', mixed: '按副机账号配置', unknown: '副机配置异常' };
  const key = row => row.client + '/' + row.name;
  const mixed = () => mode.value === 'mixed';
  let saved, rows = [], initializedLocal;
  const checked = field => rows.filter(row => row[field]?.checked).map(row => key(row.server || row.localRow));

  function update(all) {
    status.textContent = '';
    const both = mixed();
    const initial = saved.mode || 'prefer';
    let changed = mode.value !== initial;
    for (const { remote, here, label, server, localRow, note, alias } of rows) {
      label.hidden = !both && !server;
      if (typeof all === 'boolean') {
        if (remote) remote.checked = all;
        if (both && here) here.checked = all;
      }
      if ((remote && remote.checked !== server.remote) || (both && here && here.checked !== localRow.selected)) changed = true;
      if (both) {
        note.hidden = !remote?.checked || !here?.checked;
        if (!note.hidden && !note.querySelector('code')) {
          const code = document.createElement('code');
          code.setAttribute('data-no-ui-i18n', '');
          code.textContent = alias;
          note.replaceChildren('主力机别名', ' ', code);
        }
      } else {
        note.hidden = false;
        if (server) note.textContent = remote.checked ? (server.enabled ? '主力机' : '主力机已停用') : local[server.local];
      }
    }
    list.classList.toggle('mixed', both);
    const count = checked('remote').length + (both ? checked('here').length : 0);
    el('mcp-count').textContent = count + ' / ' + (saved.servers.length + (both ? saved.locals.length : 0));
    el('mcp-hint').textContent = both
      ? '可分别勾选主力机和副机。同名双选时，副机保留原名，下方显示主力机别名。两边都不选则暂停使用。停用的服务需先在对应电脑启用。'
      : !saved.servers.length ? '主力机暂无可供副机使用的全局 MCP。'
      : '勾选后调用主力机。取消勾选会恢复副机原配置，副机未配置则不使用。全选保存后，主力机新增的服务也会自动勾选。';
    save.disabled = !changed && !(all === true && !both && !saved.automatic);
  }
  function checkbox(row, side, selected) {
    const label = document.createElement('label');
    label.className = side;
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = (side === 'here' ? 'local/' : '') + key(row);
    box.checked = selected;
    const name = side === 'remote' ? '主力机' : '副机';
    box.setAttribute('aria-label', clients[row.client] + ' · ' + row.name + ' · ' + name);
    const text = document.createElement('span');
    text.textContent = side === 'remote' ? (row.enabled ? name : '主力机已停用') : local[row.local];
    label.append(box, text);
    return { label, box };
  }
  mode.onchange = () => {
    if (mixed() && !initializedLocal) {
      // Start from the current draft, including unsaved changes in prefer mode.
      for (const { remote, here } of rows) if (here) here.checked = !remote?.checked;
      initializedLocal = true;
    }
    update();
  };
  list.onchange = () => update();
  el('mcp-all').onclick = () => update(true);
  el('mcp-none').onclick = () => update(false);
  save.onclick = () => void run('mcp-routes', {
    revision: saved.revision, selected: checked('remote'),
    ...(saved.mode && { mode: mode.value }), ...(mixed() && { localSelected: checked('here') })
  });
  return (state, other) => {
    const view = state?.mcpRoutes;
    const visible = state?.role === 'follower' && state.scopes.includes('mcp');
    el('mcp').hidden = !visible;
    el('mcp-manage').hidden = !state?.mcpLocal || other;
    el('mcp-switch').hidden = !state?.mcpLocal || !other;
    // A heartbeat changes lastSeen, even when the editable list is identical.
    if (visible && saved && saved.revision === view?.revision) return;
    const editing = saved && !save.disabled;
    saved = view;
    rows = [];
    list.replaceChildren();
    status.textContent = '';
    const empty = !view?.servers.length && !view?.locals?.length;
    el('mcp-mode-row').hidden = !view?.mode || empty;
    mode.value = view?.mode || 'prefer';
    initializedLocal = mixed();
    el('mcp-options').hidden = el('mcp-count').hidden = empty;
    if (!visible) return;
    if (empty) {
      el('mcp-hint').textContent = !state.online ? '连接主力机后可调整 MCP。'
        : !view ? '暂时无法读取 MCP 列表，请刷新状态或更新副机。'
        : '主力机暂无可供副机使用的全局 MCP。';
      return;
    }
    for (const [client, title] of Object.entries(clients)) {
      const primary = new Map(view.servers.filter(row => row.client === client).map(row => [row.name, row]));
      const locals = new Map((view.locals || []).filter(row => row.client === client).map(row => [row.name, row]));
      if (!primary.size && !locals.size) continue;
      const group = document.createElement('fieldset');
      if (!primary.size) group.className = 'only-local';
      const legend = document.createElement('legend');
      legend.textContent = title;
      group.append(legend);
      for (const name of new Set([...primary.keys(), ...locals.keys()])) {
        const server = primary.get(name), localRow = locals.get(name);
        const label = document.createElement('div');
        label.className = 'mcp-route-row';
        const caption = document.createElement('span');
        caption.textContent = name;
        caption.setAttribute('data-no-ui-i18n', '');
        const note = document.createElement('small');
        const remote = server && checkbox(server, 'remote', server.remote);
        const here = localRow && checkbox(localRow, 'here', localRow.selected);
        if (remote) {
          caption.onclick = () => { if (!mixed()) remote.box.click(); };
          label.append(remote.label);
        }
        if (here) label.append(here.label);
        label.append(caption, note);
        group.append(label);
        rows.push({ server, localRow, label, remote: remote?.box, here: here?.box, note, alias: view.aliases?.[key(server || localRow)] });
      }
      list.append(group);
    }
    update();
    if (editing) status.textContent = 'MCP 列表已更新，请重新选择。';
  };
}

export function installPrimaryPanel(api, { copyText, report, changed, onConnectedStatus, routesChanged }) {
  // The selected computer owns this panel only. Voice and chat stay on the active connection.
  let connected, current, generation = 0, timer, busy = false, reading = false;
  let remote, managedId = '';
  const manager = el('managed');
  const panel = document.getElementById('config-primary');
  const renderMcp = installMcpRoutes(run);
  const checkboxes = Array.from(el('scopes').querySelectorAll('input'));
  const chosen = () => checkboxes.filter(box => box.checked).map(box => box.value);
  for (const box of checkboxes.filter(box => ['mcp', 'mcpSync'].includes(box.value))) {
    box.onchange = () => {
      if (!box.checked || current?.role === 'primary') return;
      for (const other of checkboxes) if (other !== box && ['mcp', 'mcpSync'].includes(other.value)) other.checked = false;
    };
  }
  const activeId = () => window.__moraiRelay?.getStatus?.()?.hostId;
  function request(input) {
    if (!managedId) return api(route, input);
    remote ??= window.__moraiRelay.openPrimarySettings(managedId);
    return remote.request(input);
  }
  function feedback(text, error = false) {
    el('feedback').textContent = text;
    el('feedback').dataset.error = String(error);
  }
  function clearSelection() {
    generation++;
    remote?.close();
    remote = current = undefined;
    managedId = '';
    busy = reading = false;
    el('mcp-options').inert = false;
    el('mcp-mode').disabled = false;
    panel.removeAttribute('aria-busy');
    if (manager) manager.disabled = false;
    for (const key of ['setup', 'leave', 'enable']) el(key).hidden = true;
    el('code').value = '';
    el('overview').replaceChildren();
    renderMcp();
    delete el('overview').dataset.selected;
    el('target').replaceChildren();
    el('status').textContent = '';
    feedback('');
    for (const box of checkboxes) box.checked = box.defaultChecked;
  }

  function reset() {
    clearInterval(timer);
    clearSelection();
    connected = undefined;
    manager?.replaceChildren();
    if (manager) el('computers').hidden = true;
  }

  function selectComputer(id) {
    clearSelection();
    managedId = id;
    manager.value = id;
    el('status').textContent = '正在连接所选电脑…';
    void refresh();
  }
  if (manager) manager.onchange = () => selectComputer(manager.value);

  function render(state) {
    const sourceChanged = state?.role !== current?.role || state?.fingerprint !== current?.fingerprint;
    if (sourceChanged || JSON.stringify(state?.scopes) !== JSON.stringify(current?.scopes)) {
      for (const box of checkboxes) box.checked = state?.role === 'follower' ? state.scopes.includes(box.value) : box.defaultChecked;
      el('code').value = '';
      el('target').replaceChildren();
    }
    current = state;
    renderMcp(state, Boolean(managedId));
    const primary = state?.role === 'primary', following = state?.role === 'follower';
    const active = !!state?.available;
    renderPrimaryOverview(el('overview'), state, member => {
      if (window.confirm('让「' + state.machine + '」停止向「' + member.name + '」提供共享服务？正在处理的请求会中断。')) {
        void run('revoke', { id: member.id });
      }
    });
    el('status').textContent = '';
    el('enable').hidden = primary || !active;
    el('leave').hidden = !primary && !following;
    el('leave').textContent = primary ? '结束共享' : '停止跟随';
    el('setup').hidden = !active;
    el('heading').textContent = primary ? '邀请副机' : following ? '切换主力机或调整服务' : '跟随其他主力机';
    el('hint').textContent = primary ? '选择允许这台副机使用的服务。邀请仅可使用一次，10 分钟内有效。'
      : '选择需要的服务。录音或文字将通过加密连接发送到主力机，并按其设置使用本地或云端服务。';
    const relay = window.__moraiRelay;
    const computers = relay?.primaryInvitation ? relay.savedMachines() : [];
    if (manager && !managedId) {
      const others = computers.filter(entry => entry.hostId !== activeId());
      el('computers').hidden = !relay?.openPrimarySettings || !others.length;
      manager.replaceChildren(new Option('当前连接 · ' + (state?.machine || '本机'), ''),
        ...others.map(row => new Option(row.machineName || row.hostId, row.hostId)));
    }
    const list = primary ? [] : computers.filter(entry => entry.hostId !== (managedId || activeId()));
    const previous = el('target').selectedIndex < 0 ? null : el('target').value;
    el('target').replaceChildren(...list.map(row => new Option(row.machineName || row.hostId, row.hostId)),
      new Option('粘贴主力机邀请', ''));
    if (previous === '' || list.some(row => row.hostId === previous)) el('target').value = previous;
    else if (following && list.length && relay.savedPrimary) {
      // Never guess an existing source by its name or the order of the saved devices.
      const ticket = generation;
      el('target').value = '';
      void relay.savedPrimary(state.fingerprint).then(id => {
        if (generation !== ticket || current !== state || el('target').value || el('code').value ||
            !list.some(row => row.hostId === id)) return;
        el('target').value = id;
        el('manual').hidden = true;
      });
    }
    el('targets').hidden = !list.length;
    el('manual').hidden = primary || !!el('target').value;
    el('invite').hidden = !primary;
    el('join').hidden = primary;
    if (managedId) return;
    connected = state;
    onConnectedStatus?.(state);
    setFollowing(state?.scopes, Boolean(state?.mcpLocal));
  }

  async function run(action, extra = {}) {
    if (busy || !current) return;
    const ticket = ++generation;
    reading = false;
    busy = true;
    el('mcp-options').inert = true;
    el('mcp-mode').disabled = true;
    if (manager) manager.disabled = true;
    panel.setAttribute('aria-busy', 'true');
    feedback('');
    const savingMcp = action === 'mcp-routes';
    const progress = savingMcp ? 'mcp-status' : 'status';
    el(progress).textContent = '正在处理…';
    try {
      if (action === 'join' || action === 'invite') {
        extra.scopes = chosen();
        if (!extra.scopes.length) throw Error('请至少选择一项共享服务。');
      }
      if (action === 'join') {
        const target = el('target').value;
        const code = !target ? el('code').value.trim()
          : target === activeId() ? (await api(route, { action: 'invite', scopes: extra.scopes })).code
            : await window.__moraiRelay.primaryInvitation(target, extra.scopes);
        if (ticket !== generation) return;
        const details = await request({ action: 'preview', code });
        if (ticket !== generation) return;
        extra.scopes = extra.scopes.filter(key => details.scopes.includes(key));
        if (!extra.scopes.length) throw Error('邀请未包含所选服务。');
        if (!window.confirm('让「' + current.machine + '」跟随「' + details.name + '」？\n请核对指纹 ' + details.fingerprint + '\n\n' +
            extra.scopes.map(key => labels[key]).join('、') +
            (extra.scopes.includes('mcpSync') ? '\n主力机的全局 MCP 命令及密钥将复制到副机，客户端可能自动执行这些命令。' : '') +
            (extra.scopes.includes('mcp') ? '\n副机可使用主力机的权限调用已启用的全局 MCP 工具。' : '') +
            '\n相关录音或文本将交由主力机处理，可能调用其云服务。原有本机设置保留。')) {
          el('status').textContent = '';
          return;
        }
        extra.code = code;
      }
      const result = await request({ action, ...extra });
      if (ticket !== generation) return;
      if (action === 'invite') {
        el('status').textContent = '';
        await copyText(result.code);
        if (ticket === generation) feedback('邀请已复制。在副机的「主力机共享」粘贴并核对指纹。再次生成会使旧邀请失效。');
      } else {
        if (action !== 'refresh' && !savingMcp) {
          el('code').value = '';
        }
        render(result);
        if (savingMcp) {
          if (!managedId) routesChanged?.();
          el(progress).textContent = result.message || 'MCP 选择已保存。客户端可能需要重启才能生效。';
        } else if (action !== 'refresh' && !managedId) changed();
      }
    } catch (error) {
      if (ticket === generation) report('primary-' + progress, error);
    } finally {
      if (ticket === generation) {
        busy = false;
        el('mcp-options').inert = false;
        el('mcp-mode').disabled = false;
        if (manager) manager.disabled = false;
        panel.removeAttribute('aria-busy');
      }
    }
  }

  async function refresh() {
    const ticket = generation;
    if (busy || reading || (!managedId && !connected)) return;
    reading = true;
    try {
      const state = await request();
      if (ticket === generation && (!current || JSON.stringify(current) !== JSON.stringify(state))) render(state);
    } catch (error) {
      if (ticket === generation) {
        current = undefined;
        if (!managedId) onConnectedStatus?.(connected, true);
        remote?.close();
        remote = undefined;
        for (const key of ['setup', 'leave', 'enable']) el(key).hidden = true;
        el('overview').replaceChildren();
        renderMcp();
        report('primary-status', error);
      }
    } finally {
      if (ticket === generation) reading = false;
    }
  }
  el('target').onchange = () => { el('manual').hidden = !!el('target').value; };
  el('invite').onclick = () => void run('invite');
  el('join').onclick = () => void run('join');
  el('refresh').onclick = () => current ? void run('refresh') : void refresh();
  el('enable').onclick = () => {
    if (current && window.confirm('将「' + current.machine + '」设为主力机？将使用该电脑已有服务，停止跟随其他电脑。')) void run('primary');
  };
  el('leave').onclick = () => {
    if (current && window.confirm(current.role === 'primary' ? '结束「' + current.machine + '」的共享并撤销所有副机授权？'
      : '让「' + current.machine + '」停止跟随并恢复原有配置？')) void run('leave');
  };
  function returnToConnected() {
    if (!managedId) return;
    clearSelection();
    render(connected);
  }
  window.addEventListener('pagehide', returnToConnected);
  return { reset, display(state) {
    connected = state;
    if (!managedId) render(state);
  }, refresh, current: () => connected, show(visible, observeConnected = false) {
    clearInterval(timer);
    if (!visible) returnToConnected();
    if ((visible || observeConnected) && (connected || managedId)) {
      void refresh();
      timer = setInterval(() => { if (!document.hidden) void refresh(); }, 8000);
    }
  } };
}
