import { localizeError } from './error-text.js';
import { icon } from './icons.js';
import { element } from './message.js';
import { cleanMachines, machineUrl, mergeMachines, transferMachineUrl } from './machine-directory.js';

const storageKey = 'morai:machines';
const systems = { win32: 'Windows', darwin: 'Mac' };

export function installMachines({ trigger, openSheet, scan }) {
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

  function connect(destination, name) {
    const url = machineUrl(destination);
    const existing = directory.find(item => item.origin === url.origin);
    const row = { ...existing, origin: url.origin, name: name?.trim() || existing?.name || url.host };
    directory = mergeMachines([row], directory);
    save();
    if (window.__moraiAndroid) return window.__moraiAndroid.openDirect(url.href);
    location.assign(transferMachineUrl(url.href, directory));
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
    const saved = window.__moraiAndroid ? relay.savedMachines?.() || [] : [];
    for (const host of saved) {
      if (choices.has(host.hostId)) continue;
      choices.set(host.hostId, machineChoice(host.machineName || 'MORAI', '已配对', false,
        () => relay.switchSavedMachine(host.hostId)));
    }
    list.replaceChildren(...choices.values());
    if (relay.serverInfo?.authMode && relay.serverInfo.authMode !== 'subscription') return;

    const feedback = element('p', '正在获取在线电脑…', 'subtext');
    feedback.setAttribute('role', 'status');
    content.append(feedback);
    try {
      const data = await relay.fetchOnlineHosts();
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
  const currentName = document.createElement('span');
  currentName.className = 'current-machine-name';
  trigger.before(currentName);
  return {
    connect,
    savedMachines: () => [...directory],
    remember(machine) {
      trigger.title = '切换电脑 · ' + (machine.name || location.host);
      currentName.textContent = machine.name && machine.name !== 'MORAI' ? machine.name : '';
      currentName.title = currentName.textContent;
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
