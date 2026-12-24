import { renderPrimaryOverview, sharingLabels as labels } from './primary-overview.js';

const route = '/api/configuration/primary';
const el = key => document.getElementById('primary-' + key);
function node(tag, text, style) {
  const item = document.createElement(tag);
  item.textContent = text;
  if (style) item.className = style;
  return item;
}

export function installPrimaryPanel(api, { copyText, report, changed, onConnectedStatus }) {
  // The selected computer owns this panel only. Voice and chat stay on the active connection.
  let connected, current, generation = 0, timer, busy = false, reading = false;
  let remote, managedId = '';
  const manager = el('managed');
  const panel = document.getElementById('config-primary');
  const checkboxes = Array.from(el('scopes').querySelectorAll('input'));
  const chosen = () => checkboxes.filter(box => box.checked).map(box => box.value);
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
    panel.removeAttribute('aria-busy');
    if (manager) manager.disabled = false;
    for (const key of ['setup', 'leave', 'enable']) el(key).hidden = true;
    el('code').value = '';
    el('overview').replaceChildren();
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
    for (const note of document.querySelectorAll('.primary-source')) note.remove();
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
    for (const note of document.querySelectorAll('.primary-source')) note.remove();
    for (const scope of state?.scopes || []) {
      if (scope === 'notifications') continue;
      const target = document.getElementById('config-' + (scope === 'preferences' ? 'client-defaults' : scope));
      const where = state.online && !state.blocked?.includes(scope) ? '正在跟随「' + state.source + '」' : '「' + state.source + '」暂不可用';
      const note = node('p', where + '。下方为本机设置，修改不会影响主力机。', 'primary-source');
      note.append(node('a', '管理共享'));
      note.lastChild.href = '#config-primary';
      target?.prepend(note);
    }
  }

  async function run(action, extra = {}) {
    if (busy || !current) return;
    const ticket = ++generation;
    reading = false;
    busy = true;
    if (manager) manager.disabled = true;
    panel.setAttribute('aria-busy', 'true');
    feedback('');
    el('status').textContent = '正在处理…';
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
        if (action !== 'refresh') {
          el('code').value = '';
          if (!managedId) changed();
        }
        render(result);
      }
    } catch (error) {
      if (ticket === generation) report('primary-status', error);
    } finally {
      if (ticket === generation) {
        busy = false;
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
