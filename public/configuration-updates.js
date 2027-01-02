import { icon } from './icons.js';

const path = '/api/configuration/desktop-updates/mobile';
const labels = { idle: '已连接', checking: '检查中', receiving: '下载中', waiting: '等待空闲',
  installing: '安装中', confirm: '等待确认', done: '已完成', skipped: '无适用更新', error: '更新失败' };
const el = id => document.getElementById('updates-' + id);
const text = (tag, value) => {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
};

export function deviceStatus(row, batch) {
  batch = row.targetBatch || batch;
  const stale = !!batch && batch !== row.batch;
  const complete = !stale && ['done', 'skipped'].includes(row.phase);
  const offline = !row.online && !complete;
  const phase = offline ? 'offline' : stale ? 'idle' : row.phase;
  const title = offline ? (stale ? '离线待补' : '离线') : stale ? '等待接收' : labels[phase] || '待确认';
  const detail = offline ? '重新上线后自动同步' : stale ? '' :
    phase === 'waiting' && row.supportsForce === false ? '此设备需先升级 MORAI 才能强制更新' : row.detail;
  return { phase, title, detail, complete };
}

function renderDevices(data, updateOne) {
  const { batch, devices } = data;
  const rows = devices.map(row => ({ ...row, state: deviceStatus(row, batch) }));
  const shared = rows.filter(row => !row.targetBatch);
  const updated = shared.filter(row => row.state.phase === 'done').length;
  const skipped = shared.filter(row => row.state.phase === 'skipped').length;
  el('summary').textContent = data.title || '组内设备';
  el('count').textContent = batch ? updated + '/' + shared.length + ' 已完成' + (skipped ? ' · ' + skipped + ' 台无需更新' : '')
    : rows.filter(row => row.online).length + '/' + rows.length + ' 在线';
  if (shared.length < rows.length) el('count').textContent += ' · ' + (rows.length - shared.length) + ' 台单独更新';
  el('count').dataset.active = String(!!batch && updated + skipped === shared.length);
  el('devices').replaceChildren(...rows.map(row => {
    const { phase, title, detail } = row.state;
    const item = document.createElement('article');
    item.className = 'update-device';
    item.dataset.phase = phase;
    item.dataset.publisher = String(row.publisher);
    const symbol = document.createElement('span');
    symbol.className = 'update-symbol';
    symbol.append(icon(row.android ? 'phone' : 'computer'));
    const info = document.createElement('div');
    info.append(text('strong', row.name), text('small', [row.publisher && '发起端', row.platform,
      row.version && 'v' + row.version].filter(Boolean).join(' · ')));
    item.append(symbol, info, text('b', title + (phase === 'receiving' && row.progress ? ' ' + row.progress + '%' : '')));
    if (row.android && row.page) {
      info.append(text('small', row.page.summary));
      info.append(text('small', (row.online ? '最近上报 ' : '离线 · 上次上报 ') + new Date(row.page.reportedAt).toLocaleString()));
    }
    if (row.targetBatch) info.append(text('small', '单独更新 · ' + row.targetTitle));
    if (detail && detail !== title) item.append(text('small', detail));
    if (phase === 'receiving') {
      const progress = document.createElement('progress');
      progress.max = 100;
      if (row.progress) progress.value = row.progress;
      progress.setAttribute('aria-label', row.name + ' 下载进度');
      item.append(progress);
    }
    if (row.target && !row.publisher) {
      const button = text('button', '仅更新此设备');
      button.className = 'action-button';
      button.type = 'button';
      button.onclick = () => updateOne(row);
      item.append(button);
    }
    return item;
  }));
  el('retry').hidden = !batch || shared.every(row => row.state.complete);
}

// The native bridge exists only in the Android shell and its origin-restricted
// direct WebView. A normal browser can initiate a batch without impersonating a phone.
export function androidBridge(bridge) {
  if (!bridge?.postMessage) return;
  const pending = new Map();
  let sequence = 0;
  bridge.onmessage = event => {
    let response;
    try { response = JSON.parse(event.data); } catch { return; }
    const task = pending.get(response?.request);
    if (!task) return;
    pending.delete(response.request);
    clearTimeout(task.timer);
    if (response.error) task.reject(Error(response.error));
    else task.resolve(response);
  };
  return (action, options = {}) => new Promise((resolve, reject) => {
    const request = String(++sequence);
    const timer = setTimeout(() => {
      pending.delete(request);
      reject(Error('Android 正在处理，请稍后刷新。'));
    }, ['join', 'leave', 'sync'].includes(action) ? 180000 : 30000);
    pending.set(request, { resolve, reject, timer });
    try { bridge.postMessage(JSON.stringify({ ...options, action, request })); }
    catch (error) { pending.delete(request); clearTimeout(timer); reject(error); }
  });
}

const pageVersion = /^\d{1,6}\.\d{1,6}\.\d{1,6}-\d{8}$/;
function pageSnapshot(info) {
  if (!info || !pageVersion.test(info.version)) return;
  const pending = pageVersion.test(info.pending) && info.pending !== info.version ? info.pending : '';
  const status = pending ? 'pending' : info.checking ? 'checking' :
    info.status === '已核对官网版本' ? 'verified' :
    info.status === '暂时无法同步，已保留当前页面' ? 'failed' :
    ['已回退，等待后续版本', '新页面未能启动，已恢复上个可用版本'].includes(info.status) ? 'rollback' : 'loaded';
  return { version: info.version, pending, status };
}

export function androidReport(group, state, supportsForce = false, targeting = false, pageInfo, pageReporting = false) {
  const { phone, name, version, batch, phase, detail, progress } = state;
  const report = { name, version, batch, phase: phase || 'idle', detail, progress };
  // Older publishers reject unknown fields in Android status reports.
  if (supportsForce) report.supportsForce = true;
  if (targeting) report.targeting = true;
  const page = state.joined && pageSnapshot(pageInfo);
  if (page && pageReporting) report.page = page;
  else if (page && ['idle', 'done', 'skipped'].includes(report.phase)) {
    // An older publisher only accepts the original fields during a rolling upgrade.
    report.detail = [detail, '页面 ' + page.version, page.pending && '待启用 ' + page.pending].filter(Boolean).join(' · ');
  }
  return { action: 'report', group, phone, report };
}

export async function synchronizeAndroid({ data, native, request, idle, active, display, retry, install, getAndroidPage }) {
  const { group } = data;
  const { batch, android, kind } = data.phoneOffer || data;
  const stillCurrent = () => {
    if (!active()) throw new DOMException('电脑已切换', 'AbortError');
  };
  let state, last;
  async function report(item = state) {
    stillCurrent();
    if (!item.joined || item.batch && item.batch !== batch) throw Error('手机的更新组已改变，请刷新。');
    const latest = await request(androidReport(group, item, typeof data.canForce === 'boolean', data.targeting,
      getAndroidPage?.(), data.pageReporting === true));
    stillCurrent();
    display(latest, item);
    if (latest.group !== group || (latest.phoneOffer || latest).batch !== batch) throw Error('更新批次已改变，正在刷新。');
    last = Date.now();
    return item.phase === 'waiting' && Number.isSafeInteger(latest.forceFor) && latest.forceFor > 0 && latest.forceFor <= 120000;
  }
  // Official APK bytes go straight to the native installer. Keep reporting
  // its progress even if a download takes longer than the online timeout.
  let progress;
  async function sync(allow) {
    const pulse = kind === 'official' && setInterval(() => {
      if (!active() || progress) return;
      progress = native('status', { group }).then(report).catch(() => {}).finally(() => { progress = null; });
    }, 4000);
    try { state = await native('sync', { group, batch, apk: android, kind, idle: allow, retry }); }
    finally { clearInterval(pulse); await progress; }
    stillCurrent();
  }
  await sync(idle());
  const paused = () => ({ ...state, phase: 'waiting', detail: '手机空闲后继续接收' });
  const forced = await report(state.phase === 'receiving' && !idle() ? paused() : state);
  if (forced) {
    await sync(true);
    await report();
  }
  while (android && kind === 'local' && state.phase === 'receiving' && (forced || idle())) {
    stillCurrent();
    const offset = state.offset;
    const chunk = await request({ action: 'apk', group, batch, offset, id: android.id, ...(data.phoneOffer && { phone: state.phone }) });
    stillCurrent();
    if (chunk.offset !== offset || typeof chunk.chunk !== 'string') throw Error('安装包分块不一致，请重试。');
    state = await native('write', { group, batch, offset, id: android.id, chunk: chunk.chunk });
    stillCurrent();
    if (state.offset <= offset || state.offset > android.size) throw Error('Android 接收进度无效。');
    if (!forced && !idle() && state.phase === 'receiving') { await report(paused()); break; }
    if (Date.now() - last >= 1800 || state.phase !== 'receiving') await report();
  }
  if (state.phase === 'confirm' && (install || !state.prompted && (forced || idle()))) {
    stillCurrent();
    await native('prompt', { group, batch, manual: install });
  }
  return state;
}

export function installUpdatePanel(api, { getMachineId, getAndroidPage, connected = () => false, idle = () => false }) {
  const native = androidBridge(globalThis.moraiGroupUpdates);
  const dialog = el('confirm');
  const channel = el('channel');
  let visible = false, working = false, enrolled = false, timer, revision = 0;
  let data, phone, confirmAction, retryPhone = false, installPhone = false, inFlight;
  let statusAt = 0;
  const message = (body, failed = false) => {
    el('message').textContent = body;
    el('message').dataset.failed = String(failed);
  };
  const schedule = delay => {
    clearTimeout(timer);
    if (visible || enrolled) timer = setTimeout(refresh, delay);
  };
  const available = (action, view = data) => view?.state === 'ready' && view.ready && !view.pending &&
    (action === 'force' ? !!view.batch && view.canForce === true : !view.busy);
  function buttons() {
    const unavailable = !available('all') || working;
    el('all').disabled = unavailable || channel.value === 'source' && !data?.source;
    for (const button of el('devices').querySelectorAll('button')) button.disabled = el('all').disabled;
    el('all').textContent = data?.pending ? '发起端正在处理…' : data?.busy ? '本批更新进行中' : '一键更新全部';
    el('retry').disabled = unavailable;
    el('force').hidden = !data?.canForce && !data?.forcing && data?.pending !== 'force';
    el('force').disabled = !available('force') || working;
    el('force').textContent = (data?.forcing && !data?.canForce) || data?.pending === 'force' ? '已请求强制更新' : '强制更新';
    el('refresh').disabled = working;
    el('membership').disabled = el('install').disabled = working;
    el('hint').textContent = channel.value === 'official'
      ? '各设备检查适合自己的正式版，安装时可能需要系统确认。'
      : data?.source ? '发起端会签名并分发当前代码，包含未提交的改动。Android 接收已备好的同签名 APK。'
        : '请先在发起端的「多电脑更新」中选择并信任源码目录。';
  }
  function render(next, device = phone) {
    if (dialog.open && (next.group !== data?.group || next.batch !== data?.batch || !available(confirmAction?.action, next) ||
        confirmAction?.target && !next.devices.some(row => row.target === confirmAction.target))) dialog.close();
    if (next.group && data?.group !== next.group) channel.value = next.source ? 'source' : 'official';
    data = next;
    phone = device;
    if (!visible) return;
    const ready = data.state === 'ready';
    el('body').hidden = !ready;
    if (!ready) {
      el('info').textContent = data.state === 'disabled' ? '请在发起端打开「设置 → 多电脑更新」，点击「允许手机更新」。'
        : data.state === 'off' ? '请先在电脑的「设置 → 多电脑更新」创建或加入更新组。'
        : '请先升级当前电脑的 MORAI 桌面版。';
      return;
    }
    el('info').textContent = !data.ready ? '正在等待发起端的 MORAI 桌面版连接…'
      : '由 ' + data.devices[0].name + ' 发起。默认空闲后更新，离线设备下次连接时补上。';
    renderDevices(data, row => confirm(channel.value + '-device', row));
    el('android').hidden = !native || !phone;
    if (native && phone) {
      el('phone').textContent = phone.joined ? '本机已加入同步' : '此 Android · v' + phone.version;
      el('membership').textContent = phone.joined ? '退出同步' : phone.enrolled ? '切换更新组' : '加入同步';
      el('phone-hint').textContent = phone.joined ? (phone.phase === 'confirm' && phone.target
        ? 'v' + phone.version + ' → v' + phone.target : '回到前台自动接收，安装前询问') :
        phone.enrolled ? '当前手机已加入另一更新组' : '加入后，安装仍需系统确认';
      el('install').hidden = !phone.joined || !['error', 'confirm'].includes(phone.phase);
      el('install').textContent = phone.phase === 'error' ? '重新接收' : '安装更新';
    }
    if (data.error) message(data.error, true);
    else if (data.pending) message(data.pending === 'source' ? '发起端正在准备并签名…' : '已提交，等待发起端确认。');
    else if (Date.now() > statusAt) message('');
    buttons();
  }
  function failure(error) {
    if (error?.name === 'AbortError' || !visible) return;
    if ([401, 403, 404].includes(error.status)) {
      data = undefined;
      el('body').hidden = true;
      el('info').textContent = error.status === 404 ? '当前电脑还不支持手机更新，请先升级桌面版。' : '请检查配置中心管理权限。';
    }
    message(error.message || '无法连接发起端，请稍后刷新。', true);
  }
  function session() {
    const machine = getMachineId?.(), epoch = revision;
    const active = () => epoch === revision && machine === getMachineId?.();
    const request = async body => {
      if (!active()) throw new DOMException('电脑已切换', 'AbortError');
      const result = await api(path, body, { signal: AbortSignal.timeout?.(25000) });
      if (!active()) throw new DOMException('电脑已切换', 'AbortError');
      return result;
    };
    return { active, request };
  }
  async function refresh() {
    clearTimeout(timer);
    if (inFlight || working || document.hidden || (!visible && (!enrolled || !connected()))) {
      schedule(4500);
      return;
    }
    const task = session();
    inFlight = task;
    try {
      let next = await task.request({ action: 'status' });
      if (!next?.state || next.state === 'ready' && !next.devices?.length) throw Error('请先升级电脑端 MORAI。');
      const state = native && next.group ? await native('status', { group: next.group }) : null;
      if (!task.active()) return;
      if (state?.joined && next.devices.some(row => row.android && row.targetBatch)) {
        next = await task.request({ action: 'status', group: next.group, phone: state.phone });
        if (next.state !== 'ready') return render(next, state);
      }
      if (state) enrolled = state.enrolled;
      render(next, state);
      if (state?.joined) {
        const [retry, install] = [retryPhone, installPhone];
        retryPhone = installPhone = false;
        await synchronizeAndroid({ data: next, native, ...task, idle, display: render, retry, install, getAndroidPage });
      }
    } catch (error) { if (task.active()) failure(error); }
    finally {
      if (inFlight === task) inFlight = null;
      schedule(visible ? (data?.pending ? 1600 : 4200) : 20000);
    }
  }

  async function execute(action, include = false, target) {
    if (working || !data?.group) return;
    const { group, batch } = data;
    revision++;
    const task = session();
    working = true;
    buttons();
    try {
      if (include || action === 'join') {
        const state = await native('join', { group });
        if (!state.joined) throw Error('加入未完成。');
        enrolled = true;
        if (!task.active()) return;
        phone = state;
        render(await task.request(androidReport(group, state, typeof data.canForce === 'boolean', data.targeting,
          getAndroidPage?.(), data.pageReporting === true)), state);
      }
      if (action === 'leave') {
        const previous = phone.phone;
        const state = await native('leave', { group });
        if (state.joined) throw Error('退出未完成。');
        enrolled = false;
        render(await task.request({ action: 'leave', group, phone: previous }), state);
      } else if (action !== 'join') {
        if (!visible || !task.active() || data?.group !== group || data.batch !== batch) throw Error('当前电脑或批次已改变，请重新确认。');
        const next = await task.request({ action, group, batch, ...(target && { target }) });
        render(next);
      }
    } catch (error) {
      if (task.active()) { statusAt = Date.now() + 8000; failure(error); }
    } finally {
      working = false;
      buttons();
      schedule(700);
    }
  }
  function confirm(action, row) {
    if (!available(action) || working || dialog.open) return;
    const name = data.devices[0].name;
    confirmAction = { action, group: data.group, batch: data.batch, machine: getMachineId?.(), target: row?.target };
    el('confirm-title').textContent = action === 'force' ? '强制更新本批等待空闲的在线设备？'
      : action === 'retry' ? '重试未完成的设备？' : '由 ' + name + ' 发起更新？';
    el('confirm-detail').textContent = action === 'force'
      ? '将跳过空闲检查，MORAI 可能立即重启。运行中的任务、终端和录音可能中断，请先保存内容。传输、备份和写入仍受保护，Android 安装仍需本机确认。'
      : action === 'retry' ? '重新下发上一批更新，已经生效的修复不会重复安装。'
      : action === 'source' ? '将签名并分发已信任目录中的代码，包括未提交的修改。电脑在空闲时应用，Android 仅接收已准备好的安装包。'
        : '组内设备将分别检查官网正式版。系统安装提示需要在对应设备确认。';
    el('submit').textContent = action === 'force' ? '确认强制更新' : '确认更新';
    if (row) {
      el('confirm-title').textContent = '仅更新「' + row.name + '」？';
      el('confirm-detail').textContent = (action === 'official-device' ? '此设备将检查官网正式版。'
        : row.android ? '此手机将接收已准备好的 Android 安装包。' : '仅向此电脑发送发起端签名的本机源码，包含未提交的修改。')
        + '离线时会在下次连接后接收，其他设备保持原样。';
    }
    el('include').hidden = !!row || !native || !phone || phone.enrolled || action === 'retry' || action === 'force';
    el('include-phone').checked = true;
    dialog.showModal();
  }
  el('cancel').onclick = () => dialog.close();
  el('submit').onclick = () => {
    const item = confirmAction;
    dialog.close();
    if (!item || !available(item.action) || item.group !== data.group ||
        item.batch !== data.batch || item.machine !== getMachineId?.()) {
      message('当前电脑或批次已改变，请重新确认。', true);
      return;
    }
    void execute(item.action, !el('include').hidden && el('include-phone').checked, item.target);
  };
  el('all').onclick = () => confirm(channel.value);
  el('retry').onclick = () => confirm('retry');
  el('force').onclick = () => confirm('force');
  channel.onchange = buttons;
  el('refresh').onclick = () => { statusAt = 0; void refresh(); };
  el('membership').onclick = () => void execute(phone?.joined ? 'leave' : 'join');
  el('install').onclick = () => {
    retryPhone = phone?.phase === 'error';
    installPhone = !retryPhone;
    void refresh();
  };
  function reset() {
    revision++;
    retryPhone = installPhone = false;
    data = phone = confirmAction = null;
    if (dialog.open) dialog.close();
    el('body').hidden = true;
    el('devices').replaceChildren();
    el('info').textContent = '正在连接更新发起端…';
    message('');
    schedule(100);
  }
  function wake() { if (!document.hidden && (visible || enrolled)) schedule(100); }
  window.addEventListener('morai:foreground', wake);
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', wake);
  if (native) {
    void native('probe').then(result => { enrolled = result.enrolled; wake(); }).catch(() => {});
  }
  return {
    reset,
    show(value) {
      if (visible === value) return;
      visible = value;
      if (!visible) reset();
      else { el('body').hidden = true; schedule(0); }
    }
  };
}
