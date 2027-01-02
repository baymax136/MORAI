import { element, copyText } from './message.js';
import { t } from './i18n.js';
import { parseLocalWebAddress, parseWebPath, parseWebPort } from './workspace-link.js';

const route = '/api/share-links';
const network = scope => scope === 'relay' ? '公网' : '局域网';

// Calendar days and months are interpreted in the sender's time zone.
export function shareExpiry(value, custom, now = new Date()) {
  if (value === 'custom') return new Date(custom).getTime();
  const date = new Date(now);
  if (value === 'month') {
    const day = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + 1);
    const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(day, last));
  } else if (value === 'day' || value === 'week') {
    date.setDate(date.getDate() + (value === 'week' ? 7 : 1));
  } else return date.getTime() + Number(value) * 60000;
  return date.getTime();
}

function button(text, action, primary = false) {
  const node = element('button', text, 'action-button' + (primary ? ' primary' : ''));
  node.type = 'button';
  node.onclick = action;
  return node;
}

// Debugging and sharing use the same loopback target and optional /api proxy.
export function webProjectFields(fields, initial = {}, sharing = false) {
  function input(label, placeholder, value) {
    const line = element('label', label);
    const control = element('input');
    control.placeholder = placeholder;
    control.value = value ?? '';
    control.autocomplete = 'off';
    line.append(control);
    fields.append(line);
    return control;
  }
  const port = input('网页端口', '如 8080，也可粘贴本机 HTTP 地址', initial.port);
  port.required = true;
  port.inputMode = 'numeric';
  const path = input('打开路径', '/', (initial.path || '') + (initial.hash || ''));
  const backend = input('转发 /api 到后端端口（选填）', '如 8080，保留 /api 前缀', initial.apiPort);
  backend.type = 'number';
  backend.min = '1';
  backend.max = '65535';
  backend.inputMode = 'numeric';
  const note = element('p', '分享入口不包含 # 及后面的页面片段。', 'subtext');
  function updateNote() { note.hidden = !path.value.includes('#'); }
  if (sharing) {
    fields.append(note);
    path.oninput = updateNote;
    updateNote();
  }
  function splitAddress() {
    const project = parseLocalWebAddress(port.value.trim());
    if (!project) return;
    port.value = project.port;
    path.value = project.path + project.hash;
    updateNote();
  }
  port.onchange = splitAddress;
  port.oninput = event => { if (event.inputType === 'insertFromPaste') splitAddress(); };
  return () => {
    splitAddress();
    const webPort = parseWebPort(port.value.trim());
    const apiPort = parseWebPort(backend.value);
    if (!webPort || (backend.value && !apiPort)) throw Error('请输入 1 到 65535 的端口号或本机 HTTP 地址。');
    const target = parseWebPath(path.value.trim() || '/');
    if (!target) throw Error('打开路径请以 / 开始。');
    const options = { port: webPort, path: target.path };
    if (apiPort) options.apiPort = apiPort;
    if (!sharing && target.hash) options.hash = target.hash;
    return options;
  };
}

function expiryFields(fields) {
  const duration = element('select'), until = element('input');
  for (const [label, value] of [['10 分钟', 10], ['1 小时', 60], ['1 天', 'day'], ['1 星期', 'week'],
    ['1 个月', 'month'], ['自定义到期时间', 'custom']]) duration.add(new Option(label, value));
  duration.value = '60';
  const period = element('label', '有效期'), custom = element('label', '到期时间（本地时间）');
  period.append(duration);
  until.type = 'datetime-local';
  custom.append(until);
  const expiry = element('p', '', 'subtext');
  function updateExpiry() {
    until.required = duration.value === 'custom';
    until.disabled = custom.hidden = !until.required;
    const end = shareExpiry(duration.value, until.value);
    expiry.textContent = end > Date.now() ? t('预计到期') + ' · ' + new Date(end).toLocaleString() : '请选择未来的到期时间。';
  }
  duration.onchange = until.oninput = updateExpiry;
  updateExpiry();
  fields.append(period, custom, expiry);
  return () => {
    if (['10','60'].includes(duration.value)) return { minutes: Number(duration.value) };
    const expiresAt = shareExpiry(duration.value, until.value);
    if (!(expiresAt > Date.now())) throw Error('请选择未来的到期时间。');
    return { expiresAt };
  };
}

function nativeSharing() {
  const native = window.moraiShareLink;
  let pending;
  return {
    send: native && ((url, failed) => {
      native.onmessage = pending = failed;
      native.postMessage(url);
    }),
    clear() {
      if (pending && native.onmessage === pending) native.onmessage = null;
      pending = undefined;
    }
  };
}

function linkActions(link, input, actions, status, live, native) {
  actions.append(button('复制链接', async () => {
    if (!live()) return;
    try {
      await copyText(link.url);
      status.textContent = '链接已复制。';
    } catch {
      input.hidden = false;
      input.focus();
      input.select();
      status.textContent = '请长按地址复制链接。';
    }
  }, true));
  if (native.send || navigator.share) actions.append(button('系统分享', async () => {
    if (!live()) return;
    const failed = () => { if (live()) status.textContent = '请复制链接后分享。'; };
    try {
      if (native.send) native.send(link.url, failed);
      else await navigator.share({ url: link.url });
    } catch (error) { if (error.name !== 'AbortError') failed(); }
  }));
}

const states = { active: '分享中', paused: '已暂停', disabled: '已禁用', offline: '等待网络',
  revoked: '已终止', expired: '已到期', replaced: '已换新链接' };
const kinds = { chat: '会话', site: '网站', html: '网页', audio: '音频', video: '视频' };

// The message center and the quick menu use the same owner-scoped view.
// Do not cache guest URLs in browser storage or reuse them across computers.
export function renderShareManager(container, { api, current = () => true, machineName }) {
  const native = nativeSharing();
  const root = element('section', '', 'share-manager');
  const bar = element('div', '', 'share-manager-head');
  const machine = element('strong', machineName || t('当前电脑'));
  machine.dataset.noUiI18n = '';
  const reload = button('刷新', () => load());
  let editor;
  const add = button('分享本机端口', () => {
    if (!live() || editor?.open) return;
    editor = openShareLinks({ api, current: live, project: {}, machineName, onCreated() {
      filter = 'all';
      search.value = '';
      void load();
    } });
  });
  bar.append(machine, add, reload);
  const search = element('input');
  search.type = 'search';
  search.placeholder = '搜索分享标题或文件名';
  search.setAttribute('aria-label', search.placeholder);
  const filters = element('div', '', 'share-filters');
  const note = element('p', '', 'subtext');
  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  const list = element('div', '', 'share-list');
  root.append(bar, search, filters, note, status, list);
  container.replaceChildren(root);
  let data, filter = 'all', stopped = false, busy = false, revision = 0, loading = false;
  const live = () => !stopped && current() && root.isConnected;
  const date = time => new Date(time).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
  const options = [['all', '全部'], ['active', '分享中'], ['paused', '已暂停'], ['ended', '已结束']];
  const matches = (row, value) => value === 'all' || (value === 'ended' ? row.endedAt : row.state === value);
  for (const [key, label] of options) {
    const tab = button(label, () => { filter = key; status.textContent = ''; render(); });
    tab.dataset.filter = key;
    tab.append(element('span'));
    filters.append(tab);
  }
  search.oninput = () => render();

  async function load(quiet = false) {
    if (busy || (loading && quiet) || !live()) return;
    const request = ++revision;
    reload.disabled = loading = true;
    if (!quiet) status.textContent = '正在读取分享设置…';
    try {
      const next = await api(route);
      if (request !== revision || !live()) return;
      if (quiet && root.querySelector('.share-edit:not([hidden])')) return;
      if (!quiet) status.textContent = '';
      if (!quiet || JSON.stringify(next) !== JSON.stringify(data)) {
        data = next;
        render();
      }
    } catch (error) {
      if (live() && request === revision) status.textContent = error.status === 404
        ? '请先将电脑上的 MORAI 更新到支持链接分享的版本。' : error.message;
    } finally {
      if (request === revision) reload.disabled = loading = false;
    }
  }

  async function act(link, action, message, details = {}) {
    if (!live() || busy) return;
    revision++;
    loading = false;
    root.inert = busy = true;
    status.textContent = '正在处理…';
    try {
      const result = await api(route + '/' + action, { id: link.id, ...details });
      if (!live()) return;
      if (action === 'reshare') {
        filter = 'active';
        search.value = '';
      } else if (['pause','resume'].includes(action)) filter = 'all';
      data.links = data.links.filter(row => row.id !== link.id);
      if (action === 'forget') data.history = data.history.filter(row => row.id !== link.id);
      else if (action !== 'revoke') data.links.push(result);
      render();
      status.textContent = message;
    } catch (error) {
      if (live()) status.textContent = error.message;
    } finally {
      root.inert = busy = reload.disabled = false;
      if (live()) void load(true);
    }
  }

  function card(link) {
    const row = element('article', '', 'share-row');
    row.dataset.state = link.state || 'active';
    const head = element('div', '', 'share-manager-head');
    const title = element('strong', link.title || link.label);
    title.dataset.noUiI18n = '';
    head.append(title, element('span', states[row.dataset.state], 'share-state'));
    const summary = [t(network(link.scope)), t(kinds[link.kind] || '分享链接')];
    if (link.label && link.label !== link.title) summary.push(link.label);
    const subtitle = element('p', summary.join(' · '), 'subtext');
    subtitle.dataset.noUiI18n = '';
    const time = (link.createdAt ? date(link.createdAt) + ' → ' : '') + date(link.endedAt || link.expiresAt);
    row.append(head, subtitle, element('p', time + ' ' + t(link.endedAt ? '结束' : '到期'), 'subtext'));
    const actions = element('div', '', 'share-actions');
    if (link.endedAt) {
      actions.append(button('删除记录', () => act(link, 'forget', '已删除这条记录。')));
      row.append(actions);
      return row;
    }
    const local = element('p', '', 'subtext');
    local.setAttribute('role', 'status');
    const edit = element('div', '', 'workspace-web-fields share-edit');
    edit.hidden = true;
    function confirm(renew) {
      edit.hidden = false;
      actions.hidden = true;
      const warning = renew ? '新链接创建成功后，原链接立即失效。请把新链接发给访客。' :
        '终止后无法继续使用原链接。暂时停止访问请选择「暂停分享」。';
      edit.replaceChildren(element('p', warning, 'subtext'));
      const name = element('input');
      let expiry;
      if (renew) {
        edit.append(element('p', link.kind === 'chat' ? '沿用原来勾选的消息，后续对话不会加入。' :
          '请先核对原文件或服务端口。新链接将提供当前内容。', 'subtext'));
        const label = element('label', '分享标题');
        name.maxLength = 80;
        name.value = link.title || '';
        label.append(name);
        edit.append(label);
        expiry = expiryFields(edit);
      }
      const commands = element('div', '', 'share-actions');
      const cancel = button('取消', () => { edit.hidden = true; actions.hidden = false; local.textContent = ''; });
      const submit = button(renew ? '生成新链接' : '确认终止', () => {
        if (!renew) return act(link, 'revoke', '分享已终止，原链接已失效。');
        try { void act(link, 'reshare', '新链接已生成，原链接已失效。', { title: name.value.trim(), ...expiry() }); }
        catch (error) { local.textContent = error.message; }
      }, renew);
      if (!renew) submit.classList.add('share-revoke');
      commands.append(cancel, submit);
      edit.append(commands);
      edit.scrollIntoView({ block: 'nearest' });
    }
    if (row.dataset.state === 'active') {
      const input = element('input');
      input.hidden = input.readOnly = true;
      input.value = link.url;
      input.setAttribute('aria-label', '分享地址');
      row.append(input);
      linkActions(link, input, actions, local, () => live() && row.isConnected, native);
    } else if (link.state === 'paused') {
      row.append(element('p', '访客暂时无法访问。继续分享后原链接和到期时间不变。', 'subtext'));
    } else row.append(element('p', link.state === 'offline' ? '正在等待原局域网地址和端口恢复。' : '此分享已被禁用。', 'subtext'));
    if (data.management && link.state !== 'disabled') {
      actions.append(link.state === 'paused'
        ? button('继续分享', () => act(link, 'resume', '已继续分享，原链接不变。'), true)
        : button('暂停分享', () => act(link, 'pause', '已暂停分享。')));
      actions.append(button('重新分享', () => confirm(true)));
    }
    const end = button('终止分享', () => confirm(false));
    end.classList.add('share-revoke');
    actions.append(end);
    row.append(actions, edit, local);
    return row;
  }
  function render() {
    if (!data) return;
    native.clear();
    const query = search.value.trim().toLowerCase();
    const rows = [...data.links].reverse().concat(data.history || []).filter(row =>
      [row.title, row.label, kinds[row.kind]].some(text => text?.toLowerCase().includes(query)));
    for (const tab of filters.children) {
      const key = tab.dataset.filter;
      tab.setAttribute('aria-pressed', String(key === filter));
      tab.hidden = !data.management && ['paused', 'ended'].includes(key);
      tab.querySelector('span').textContent = rows.filter(row => matches(row, key)).length;
    }
    note.textContent = !data.management ? '升级配对电脑后可暂停、继续和重新分享。' : filter === 'ended'
      ? '电脑最多保留最近 50 条结束摘要，不保留链接和正文。' : '仅显示当前连接创建的分享。';
    list.replaceChildren(...rows.filter(row => matches(row, filter)).map(card));
    if (!list.childElementCount) list.append(element('p', query ? '没有匹配的分享。' : '这里还没有分享记录。', 'subtext'));
  }
  void load();
  const timer = setInterval(() => {
    if (!live()) return stop();
    if (!document.hidden && !editor?.open && !root.querySelector('.share-edit:not([hidden])')) void load(true);
  }, 15000);
  function stop() {
    stopped = true;
    editor?.close();
    native.clear();
    clearInterval(timer);
    root.remove();
  }
  return { stop };
}

// Closing a preview or a sheet never revokes a link already handed to a guest.
export function openShareLinks({ api, current = () => true, signal, base, project, messages, machineName, relayOnly, onCreated }) {
  if (signal?.aborted || !current()) return;
  const creating = Boolean(project || messages);
  const native = nativeSharing();
  const dialog = element('dialog', '', 'workspace-web-dialog share-links-dialog');
  const form = element('form');
  const portEditor = project && !base;
  if (portEditor) dialog.classList.add('port-share-dialog');
  const title = element('h3', portEditor ? (relayOnly ? '公网分享' : '分享本机端口') : creating ? '分享链接' : '我的分享');
  if (portEditor && project.port) {
    // Don't cover a prefilled confirmation with the phone keyboard.
    title.tabIndex = -1;
    title.autofocus = true;
  }
  dialog.setAttribute('aria-label', title.textContent);
  const fields = element('div', '', 'workspace-web-fields');
  const links = element('div', '', 'shared-links');
  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  const cancel = button('关闭', () => dialog.close());
  const actions = element('div', '', 'workspace-preview-actions');
  const create = element('button', '创建分享链接', 'action-button primary');
  create.type = 'submit';
  create.disabled = true;
  const scope = element('select'), name = element('input');
  const selected = [];
  let pending = false, expiry, manager, readProject, created = false;
  const live = () => dialog.open && !signal?.aborted && current();
  const updateCreate = () => { create.disabled = pending || !scope.value || Boolean(messages && !selected.some(b => b.checked)); };
  function field(name, input) {
    const label = element('label', name);
    label.append(input);
    fields.append(label);
    return label;
  }
  if (creating) {
    if (messages) {
      const choices = element('div', '', 'share-message-choices');
      fields.append(element('p', '只分享勾选的文字，不含附件、会话标题和后续消息。请先检查是否包含隐私。', 'subtext'), choices);
      for (const item of messages) {
        const box = element('input');
        box.type = 'checkbox';
        box.checked = true;
        box.onchange = updateCreate;
        selected.push(box);
        const label = element('label');
        const body = element('span', item.text);
        body.setAttribute('data-no-ui-i18n', '');
        label.append(box, element('b', item.kind === 'userMessage' ? '提问' : '助手回复'), body);
        choices.append(label);
      }
    } else {
      const html = /\.x?html?$/i.test(project.file || '');
      if (portEditor) {
        const host = element('strong', machineName || t('当前电脑'));
        host.dataset.noUiI18n = '';
        fields.append(host);
        readProject = webProjectFields(fields, project, true);
      } else {
        const target = project.file || 'localhost:' + project.port + project.path +
          (project.apiPort ? ' · /api → ' + project.apiPort : '');
        fields.append(element('strong', target));
      }
      fields.append(element('p', !project.file ?
        '访客可访问所选端口的整个网站和接口，提交表单会实际生效。请勿分享管理后台或含私密数据的服务。' :
        html ? '访客可读取入口所在目录及子目录中的网页资源。请确认目录内没有私密文件。' :
          '访客可以播放和保存这个文件。', 'subtext'));
    }
    name.type = 'text';
    name.maxLength = 80;
    name.placeholder = '选填，最多 80 个字符';
    name.autocomplete = 'off';
    field('分享标题', name);
    field('访问范围', scope);
    expiry = expiryFields(fields);
    fields.append(element('p', messages ?
      '本机会检查标题和勾选的文字，并保存这份文字快照，重启后恢复至到期。撤销、终止或到期后清除。' :
      '本机检查标题、文件名和支持的网页文本。图片、音视频、实时流及部分动态内容未经审核，请自行核对。重启后链接会自动恢复。', 'subtext'));
    if (project && !project.file) fields.append(element('p', '创建时将访问一次网站入口。请为分享保留专用端口，避免重启后误公开其他服务。', 'subtext'));
    fields.append(element('p', '拿到链接的人无需配对即可打开。分享期间请保持电脑和 MORAI 在线。', 'subtext'));
    actions.append(create);
  }
  actions.append(cancel);
  form.append(title, fields, links, status, actions);
  dialog.append(form);
  document.body.append(dialog);
  dialog.showModal();
  const close = () => dialog.close();
  const watch = setInterval(() => { if (!current()) close(); }, 1000);
  signal?.addEventListener('abort', close, { once: true });
  dialog.onclose = () => {
    clearInterval(watch);
    manager?.stop();
    native.clear();
    signal?.removeEventListener('abort', close);
    dialog.remove();
    if (created && current()) onCreated?.();
  };
  if (!creating) {
    dialog.classList.add('share-manager-dialog');
    form.onsubmit = event => event.preventDefault();
    title.append(cancel);
    form.replaceChildren(title, links);
    manager = renderShareManager(links, { api, current: live, machineName });
    return dialog;
  }
  function renderLink(link) {
    const card = element('div', '', 'shared-link');
    const input = element('input');
    input.readOnly = true;
    input.setAttribute('aria-label', '分享地址');
    input.value = link.url;
    input.onclick = () => input.select();
    const buttons = element('div', '', 'workspace-preview-actions');
    linkActions(link, input, buttons, status, live, native);
    const revoke = button('撤销链接', async () => {
      if (!live()) return;
      revoke.disabled = true;
      try {
        await api(route + '/revoke', { id: link.id });
        card.remove();
        status.textContent = '已撤销，链接无法再打开。';
      } catch (error) {
        status.textContent = error.message;
        revoke.disabled = false;
      }
    });
    revoke.classList.add('share-revoke');
    buttons.append(revoke);
    const label = element('strong', link.title || link.label);
    label.setAttribute('data-no-ui-i18n', '');
    if (link.state && link.state !== 'active') {
      input.hidden = true;
      for (const b of buttons.children) if (b !== revoke) b.hidden = true;
      card.append(element('p', link.state === 'offline' ? '正在等待原局域网地址和端口恢复。' : '此分享已被禁用。', 'subtext'));
    }
    card.append(label, element('p', network(link.scope) + ' · ' +
      new Date(link.expiresAt).toLocaleString() + ' 到期', 'subtext'), input, buttons);
    links.append(card);
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (!live() || create.disabled || !creating) return;
    const body = { scope: scope.value };
    if (name.value.trim()) body.title = name.value.trim();
    function showError(error) {
      status.textContent = portEditor && error.status === 404 ? '请更新电脑端 MORAI 后再分享本机端口。' : error.message;
      status.scrollIntoView({ block: 'nearest' });
    }
    try {
      if (project) Object.assign(body, readProject ? readProject() : project);
      Object.assign(body, expiry());
    }
    catch (error) { showError(error); return; }
    pending = true;
    updateCreate();
    status.textContent = '正在创建分享链接…';
    if (messages) {
      body.messages = messages.filter((_, i) => selected[i].checked).map(({ kind, text }) => ({ kind, text }));
      if (body.messages.length > 1000 || new Blob([JSON.stringify(body)]).size > 2 * 1024 ** 2) {
        status.textContent = '一次最多分享 1000 条、2 MB 文字，请减少勾选的内容。';
        pending = false;
        updateCreate();
        return;
      }
    }
    form.inert = true;
    try {
      const result = messages ? await api(route + '/chat', body) :
        await api(portEditor ? '/api/workspace-web/port' : base + '/web', { ...body, mode: 'share' });
      if (!live()) return;
      created = true;
      fields.hidden = create.hidden = true;
      renderLink(result);
      status.textContent = '关闭此窗口后链接仍有效，可在「管理分享链接」中撤销。';
    } catch (error) {
      showError(error);
      pending = false;
      updateCreate();
    } finally { form.inert = false; }
  };
  status.textContent = '正在读取分享设置…';
  void api(route).then(data => {
    if (!live()) return;
    status.textContent = '';
    if (portEditor && (data.portSharing === false || relayOnly && !data.relay)) {
      const reason = data.portSharing === false ? '电脑端已限制远程控制，无法共享项目端口。' :
        '请在电脑端「设置 → 中继服务」连接支持分享的公网中继。';
      scope.disabled = true;
      scope.add(new Option(relayOnly ? '公网 · 异地可用' : '暂无可用网络', ''));
      fields.prepend(element('p', reason, 'share-revoke'));
      return;
    }
    if (data.relay) scope.add(new Option('公网 · 异地可用', 'relay'));
    if (data.lan && !relayOnly) scope.add(new Option('局域网 · 同一网络', 'lan'));
    function hint() {
      status.textContent = scope.value === 'lan' ? (data.relay ? '' : '未连接支持分享的公网中继。') +
        '此链接仅限同一局域网，使用明文 HTTP。' : scope.value ? '公网管理后台可见分享标题、到期时间和访问统计。请勿在标题中填写隐私。' :
          '没有可用的分享网络，请连接支持分享的公网中继或开启局域网访问。';
    }
    scope.onchange = hint;
    hint();
    updateCreate();
  }).catch(error => {
    status.textContent = error.status === 404 ? '请先将电脑上的 MORAI 更新到支持链接分享的版本。' : error.message;
  });
  return dialog;
}
