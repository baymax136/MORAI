import { localizeError } from './error-text.js';
import { icon } from './icons.js';
import { drawAvatar, mountAvatarEditor } from './machine-avatar.js';
import { element } from './message.js';
import { cleanMachines, machineUrl, mergeMachines, transferMachineUrl } from './machine-directory.js?v=machine-tabs-2';

const storageKey = 'morai:machines';
const systems = { win32: 'Windows', darwin: 'Mac' };

export function installMachines({ trigger, openSheet, scan, beforeSwitch, report, api }) {
  let directory = [];
  try { directory = cleanMachines(JSON.parse(localStorage.getItem(storageKey))); } catch { /* A new browser starts with this computer. */ }
  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(directory)); } catch { /* Navigation also transfers the directory. */ }
  }
  const hash = new URLSearchParams(location.hash.slice(1));
  const incoming = hash.get('machines');
  if (incoming) {
    try { if (incoming.length < 16_384) directory = mergeMachines(directory, JSON.parse(incoming)); } catch { /* Ignore an invalid directory. */ }
    hash.delete('machines');
    history.replaceState(null, '', location.pathname + location.search + (hash.size ? '#' + hash : ''));
    save();
  }

  function connect(destination, name, newTab = false) {
    const url = machineUrl(destination);
    const existing = directory.find(item => item.origin === url.origin);
    const row = { ...existing, origin: url.origin, name: name?.trim() || existing?.name || url.host };
    directory = mergeMachines([row], directory);
    save();
    if (window.__moraiAndroid) return window.__moraiAndroid.openDirect(url.href);
    const href = transferMachineUrl(url.href, directory);
    if (newTab) window.open(href, '_blank', 'noopener');
    else location.assign(href);
  }

  // Use the same live routes as the message center. Only names and selection
  // go into the DOM. Resolve the latest account and relay credentials on click.
  const byName = new Intl.Collator('zh-CN', { numeric: true });
  let computers = [];
  let tabSignature = '';
  function updateTabs(hosts) {
    const unique = new Map();
    for (const host of hosts) {
      if (!host.current && ['mismatch', 'offline'].includes(host.state)) continue;
      const key = host.data?.machine.id || host.id || host.key;
      const known = unique.get(key);
      if (!known || host.current || (!known.current && !known.data && host.data)) unique.set(key, host);
    }
    computers = [...unique.values()].map(host => ({
      host,
      name: (host.hostId && host.data?.machine.name) || host.name || 'MORAI',
      route: host.hostId || host.origin
    })).sort((a, b) => byName.compare(a.name, b.name) || a.route.localeCompare(b.route));
    const signature = JSON.stringify(computers.map(({ host, name, route }) => [route, name, host.current]));
    if (signature === tabSignature) return;
    tabSignature = signature;
    document.querySelectorAll('.machine-tabs').forEach(drawTabs);
  }

  function drawTabs(bar) {
    bar.hidden = !computers.some(item => item.host.current);
    const focused = document.activeElement?.closest('.machine-tabs') === bar;
    bar.replaceChildren(...computers.map(({ host, name, route }) => {
      const sameName = computers.some(item => item.name === name && item.route !== route);
      const label = sameName ? name + ' · ' + (host.hostId?.slice(-6) || new URL(route).host) : name;
      const button = element('button', label);
      button.dataset.noUiI18n = '';
      button.type = 'button';
      button.title = label;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(!!host.current));
      button.tabIndex = host.current ? 0 : -1;
      button.addEventListener('click', async () => {
        const target = computers.find(item => item.route === route)?.host;
        if (!target || target.current || !button.isConnected) return;
        try {
          const newTab = beforeSwitch?.(target.origin);
          const url = new URL('/?view=threads', target.origin || location.origin);
          if (target.origin) await connect(url.href, undefined, newTab);
          else if (target.account) window.__moraiRelay.switchAccountHost(target.account, url);
          else window.__moraiRelay.switchSavedMachine(target.hostId, url);
        } catch (error) { report(localizeError(error, '切换电脑失败，请重试。')); }
      });
      return button;
    }));
    const current = bar.querySelector('[aria-selected=true]');
    if (focused) current?.focus({ preventScroll: true });
    if (current) requestAnimationFrame(() => {
      if (!current.isConnected || !bar.clientWidth) return;
      const left = current.offsetLeft;
      if (left < bar.scrollLeft || left + current.offsetWidth > bar.scrollLeft + bar.clientWidth) {
        bar.scrollLeft = left - (bar.clientWidth - current.offsetWidth) / 2;
      }
    });
  }

  function tabs() {
    const bar = element('div', '', 'machine-tabs');
    bar.setAttribute('role', 'tablist');
    bar.setAttribute('aria-label', '切换电脑');
    bar.addEventListener('keydown', event => {
      const items = [...bar.children];
      const index = items.indexOf(event.target);
      if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
        (index + (event.key === 'ArrowLeft' ? -1 : 1) + items.length) % items.length;
      items[next].focus();
    });
    drawTabs(bar);
    return bar;
  }

  function addComputer() {
    const content = openSheet('添加电脑');
    const form = element('form', '', 'create-form');
    const address = element('input');
    address.type = 'url';
    address.required = true;
    address.placeholder = 'http://192.168.1.10:8787';
    address.autocapitalize = 'off';
    address.spellcheck = false;
    const name = element('input');
    name.placeholder = '例如 家里的 Mac';
    name.maxLength = 60;
    for (const [label, input] of [['电脑地址或配对链接', address], ['备注名称（可选）', name]]) {
      const field = element('label', '', 'create-field');
      input.setAttribute('aria-label', label);
      field.append(element('span', label), input);
      form.append(field);
    }
    const feedback = element('p', '', 'subtext');
    feedback.setAttribute('role', 'status');
    form.append(element('p', '填写那台电脑 MORAI 管理页里的会话入口地址。打开后，输入它的配对码完成连接。', 'subtext'), feedback);
    const buttons = element('div', '', 'create-form-actions');
    const back = element('button', '返回电脑列表', 'action-button');
    back.type = 'button';
    back.dataset.backButton = '';
    back.addEventListener('click', show);
    const submit = element('button', '打开并配对', 'action-button primary');
    submit.type = 'submit';
    buttons.append(back, submit);
    form.append(buttons);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      try { await connect(address.value, name.value); } catch (error) { feedback.textContent = localizeError(error, '连接地址无效。'); }
    });
    content.append(form);
  }

  function machineChoice(name, description, active, select) {
    const choose = element('button', '', 'sheet-action machine-choice');
    choose.type = 'button';
    choose.setAttribute('aria-current', String(active));
    const detail = element('span', '', 'reference-detail');
    detail.append(element('strong', name), element('small', description));
    choose.append(icon('computer'), detail);
    if (active) choose.append(element('small', '当前', 'machine-current'));
    choose.addEventListener('click', select);
    return choose;
  }

  function closeSheet() {
    document.getElementById('sheet').close();
  }

  function scanButton() {
    const qr = element('button', '', 'sheet-action');
    qr.type = 'button';
    qr.append(icon('scan'), element('span', '扫描电脑配对二维码'));
    qr.addEventListener('click', () => { closeSheet(); scan(); });
    return qr;
  }

  async function showRelayMachines(relay, content) {
    const list = element('div', '', 'machine-list');
    content.append(list);
    const choices = new Map();
    const status = relay.getStatus();
    const activeHostId = status.hostId;
    if (activeHostId) {
      const name = status.machineName || relay.getActiveProfile()?.machineName || 'MORAI';
      choices.set(activeHostId, machineChoice(name, '公网连接', true, closeSheet));
    }
    // Paint the active host immediately. Revalidate the account before
    // exposing any other account-only host, even if a tab still has a name.
    list.replaceChildren(...choices.values());
    const feedback = element('p', '正在获取在线电脑…', 'subtext');
    feedback.setAttribute('role', 'status');
    content.append(feedback);
    const current = () => list.isConnected && !!list.closest('dialog[open]') &&
      window.__moraiRelay === relay && relay.getStatus().hostId === activeHostId;
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    if (!current()) return;
    const saved = window.__moraiAndroid ? relay.savedMachines?.() || [] : [];
    for (const host of saved) {
      if (choices.has(host.hostId)) continue;
      choices.set(host.hostId, machineChoice(host.machineName || 'MORAI', '已配对', false,
        () => relay.switchSavedMachine(host.hostId)));
    }
    list.replaceChildren(...choices.values());
    if (relay.serverInfo?.authMode && relay.serverInfo.authMode !== 'subscription') {
      feedback.remove();
      return;
    }
    try {
      const data = await relay.fetchOnlineHosts();
      if (!current()) return;
      if (data.subscription && !data.subscription.ok) {
        feedback.textContent = data.subscription.message || '当前订阅已到期。';
        return;
      }
      const hosts = data.hosts || [];
      feedback.textContent = hosts.some(host => host.hostId !== activeHostId) ? '' : '暂无其他在线电脑。';
      feedback.hidden = !feedback.textContent;
      for (const host of hosts) {
        const active = host.hostId === activeHostId;
        const description = host.fingerprint ? `指纹 ${host.fingerprint}` : host.hostId.slice(0, 12);
        choices.set(host.hostId, machineChoice(host.machineName || 'MORAI', description, active, () => {
          if (active) return closeSheet();
          try {
            relay.switchAccountHost({ ...host, relays: data.relays, sessionToken: data.relaySessionToken });
          } catch (error) {
            feedback.textContent = localizeError(error, '切换电脑失败，请重试。');
            feedback.hidden = false;
          }
        }));
      }
      list.replaceChildren(...choices.values());
    } catch (error) {
      if (!current()) return;
      if (error?.status === 401) {
        feedback.textContent = '登录中继账号后可查看其他在线电脑。';
        const login = element('a', '前往账号登录', 'sheet-action');
        login.href = '/?view=home#pairing';
        feedback.after(login);
      } else {
        feedback.textContent = localizeError(error, '获取在线电脑失败，请重新打开列表。');
      }
    }
  }

  function show() {
    const relay = window.__moraiRelay;
    const content = openSheet('电脑');
    if (avatarHost?.capabilities?.machineAvatar) {
      const edit = element('button', '设置这台电脑的头像', 'sheet-action');
      edit.type = 'button';
      edit.onclick = editAvatar;
      content.append(edit);
    }
    if (relay?.active) void showRelayMachines(relay, content);
    const list = element('div', '', 'machine-list');
    for (const row of directory) {
      const active = row.origin === location.origin;
      if (active && relay?.active) continue;
      const entry = element('div', '', 'machine-row');
      const description = [systems[row.platform], row.origin].filter(Boolean).join(' · ');
      const choose = machineChoice(row.name, description, active, async () => {
        if (active) closeSheet();
        else {
          try { await connect(row.origin); }
          catch (error) { content.append(element('p', localizeError(error, '连接地址无效。'), 'subtext')); }
        }
      });
      entry.append(choose);
      if (!active) {
        const remove = element('button', '', 'icon-button');
        remove.type = 'button';
        remove.setAttribute('aria-label', '移除 ' + row.name);
        remove.title = '移除电脑记录';
        remove.append(icon('close'));
        remove.addEventListener('click', () => {
          directory = directory.filter(item => item.origin !== row.origin);
          try { localStorage.removeItem('morai:activity-grant:' + row.origin); } catch {}
          save();
          show();
        });
        entry.append(remove);
      }
      list.append(entry);
    }
    const add = element('button', '', 'sheet-action');
    add.type = 'button';
    add.append(icon('plus'), element('span', '添加电脑'));
    add.addEventListener('click', addComputer);
    if (list.childElementCount) content.append(list);
    content.append(add, scanButton());
  }

  trigger.addEventListener('click', show);
  const currentName = document.createElement('button');
  currentName.type = 'button';
  currentName.className = 'current-machine-name machine-avatar';
  currentName.hidden = true;
  currentName.dataset.noUiI18n = '';
  currentName.onclick = editAvatar;
  document.getElementById('thread-trigger').before(currentName);
  let avatarHost, savedAvatar, requestNumber = 0;
  function showAvatar() {
    const { name, capabilities } = avatarHost;
    currentName.hidden = !name;
    currentName.title = name + (capabilities?.machineAvatar ? ' · 设置电脑头像' : '');
    currentName.setAttribute('aria-label', currentName.title);
    currentName.setAttribute('aria-disabled', String(!capabilities?.machineAvatar));
    drawAvatar(currentName, { ...savedAvatar, name });
  }
  async function refreshAvatar() {
    if (!avatarHost?.capabilities?.machineAvatar) return;
    const request = ++requestNumber;
    const result = await api('/api/machine/avatar');
    if (request !== requestNumber || result.id !== avatarHost?.id) return;
    savedAvatar = result;
    showAvatar();
    return result;
  }
  async function editAvatar() {
    if (!avatarHost?.capabilities?.machineAvatar) return;
    const content = openSheet('电脑头像');
    const slot = element('div', '正在读取电脑头像…');
    content.append(slot);
    try {
      const profile = await refreshAvatar();
      if (!slot.isConnected || !profile) return;
      if (!profile.canEdit) {
        slot.textContent = '请使用长效配对码、解锁配置中心或在电脑端设置头像。';
        return;
      }
      mountAvatarEditor(slot, profile, async value => {
        if (value.id !== avatarHost?.id || !slot.isConnected) throw Error('已切换电脑，请重新选择头像。');
        const result = await api('/api/machine/avatar', value);
        if (result.id !== avatarHost?.id) return;
        requestNumber++;
        savedAvatar = result;
        showAvatar();
      });
    } catch (error) { slot.textContent = error.message; }
  }
  window.addEventListener('focus', () => {
    if (!document.hidden && !document.querySelector('dialog[open] .avatar-editor')) void refreshAvatar().catch(() => {});
  });
  return {
    tabs, updateTabs,
    connect,
    savedMachines: () => [...directory],
    remember(machine) {
      trigger.title = '切换电脑 · ' + (machine.name || location.host);
      const changed = avatarHost?.id !== machine.id || !avatarHost?.capabilities?.machineAvatar && machine.capabilities?.machineAvatar;
      const renamed = avatarHost?.name !== machine.name;
      avatarHost = machine;
      if (changed) savedAvatar = undefined;
      if (changed || renamed) showAvatar();
      if (changed) void refreshAvatar().catch(() => {});
      if (window.__moraiRelay?.active) return;
      const existing = directory.find(row => row.origin === location.origin);
      directory = mergeMachines([{
        origin: location.origin, id: machine.id, name: existing?.name && existing.name !== location.host ? existing.name : machine.name,
        platform: machine.platform
      }], directory);
      save();
    }
  };
}
