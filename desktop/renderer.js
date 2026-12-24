import { localizeError, localizeErrorMessage } from '../public/error-text.js';
import { renderPrimaryOverview } from '../public/primary-overview.js';
import { engineCatalog, launcherModeFor } from '../lib/engine-selection.mjs';
import { shortcutFromEvent, shortcutLabel } from './voice-shortcuts.js';

const $ = id => document.getElementById(id);
const elements = Object.fromEntries([
  'platform', 'server-status', 'mode', 'mode-description', 'start', 'stop', 'manage', 'error', 'cdp-status',
  'cdp-badge', 'restart-cdp', 'agy-cdp-status', 'agy-cdp-badge', 'restart-agy-cdp', 'kimi-status', 'kimi-badge',
  'qr', 'qr-placeholder', 'pairing-code', 'copy-pairing-code', 'open-pairing', 'pairing-relay-settings', 'logs', 'version'
].map(id => [id, $(id)]));

async function copyCodeWithFeedback(button, text) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  const orig = button.dataset.origLabel || button.textContent;
  button.dataset.origLabel = orig;
  button.textContent = '已复制';
  clearTimeout(button.__copyTimer);
  button.__copyTimer = setTimeout(() => { button.textContent = orig; }, 1800);
}
let state;
let busy = false;
let selectedMode;
let lastLogsText = '';

const labels = { stopped: '未启动', starting: '启动中', running: '运行中', stopping: '停止中', failed: '启动失败' };

function setText(el, value) {
  const nextText = String(value ?? '');
  if (el.textContent !== nextText) el.textContent = nextText;
}

function textNode(tag, value, className = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = value;
  return el;
}

function chatPanel(entry) {
  const row = textNode('article', '', 'client-row');
  row.id = entry.id + '-panel';
  const main = textNode('div', '', 'client-main');
  const copy = textNode('div', '', 'client-copy');
  const head = textNode('div', '', 'client-head');
  head.append(textNode('h3', entry.label), textNode('span', '', 'badge'));
  copy.append(head, textNode('p', '', 'client-status'), textNode('p', '内测 · ' + entry.detail, 'client-hint'));
  main.append(textNode('div', entry.label[0], 'client-icon client-icon-chat'), copy);
  const actions = textNode('div', '', 'client-actions');
  const connect = textNode('button', '启动并接入', 'secondary btn-sm');
  connect.type = 'button';
  connect.onclick = () => void run(() => window.morai.connectEngine(entry.id));
  actions.append(connect);
  row.append(main, actions);
  $('engine-list').append(row);
  return row;
}

function renderEngines(next) {
  const ids = next.engines || [];
  $('engine-count').textContent = ids.length ? '已允许 ' + ids.length + ' 个引擎' : '尚未允许任何引擎';
  $('engine-empty').hidden = ids.length > 0;
  $('engine-picker').disabled = busy || ['starting', 'stopping'].includes(next.server);
  for (const entry of engineCatalog) {
    let panel = $(entry.id + '-panel');
    if (!ids.includes(entry.id)) {
      if (panel) panel.hidden = true;
      continue;
    }
    panel ||= chatPanel(entry);
    panel.hidden = false;
    panel.style.order = ids.indexOf(entry.id);
    if (!entry.preview) continue;
    const status = next.chats?.[entry.id];
    const badge = panel.querySelector('.badge');
    badge.dataset.active = String(Boolean(status?.cdp));
    setText(badge, !status ? '检测中' : !status.installed ? '未检测到' :
      status.multiple ? '多个进程' : status.cdp ? 'CDP 已连接' : status.running ? '未开启 CDP' : '桌面未运行');
    setText(panel.querySelector('.client-status'), status?.cdp ? '桌面 PID ' + status.pid + ' · 本机端口 ' + status.port :
      status?.running ? '请从应用菜单或托盘完全退出后再接入。' : '接入后可在手机和网页的客户端管理中添加。');
    const button = panel.querySelector('button');
    button.hidden = !status?.installed || status?.cdp;
    button.disabled = busy || status?.multiple || status?.running;
  }
}

const engineDialog = $('engine-dialog');
let choices;
let scanRevision = 0;
function updateEngineSummary() {
  setText($('engine-total'), '已选择 ' + choices.size + ' 个');
  const changed = JSON.stringify([...choices]) !== JSON.stringify(state.engines || []);
  const running = state.server === 'running';
  $('engine-save').disabled = !changed || busy;
  setText($('engine-save'), running ? '保存并重启服务' : '保存');
  setText($('engine-note'), running && changed ? '更改会短暂中断手机和网页连接。请先确认没有运行中的任务。' :
    '新发现的应用不会自动加入。可随时修改选择。');
}

async function scanEngines() {
  const revision = ++scanRevision;
  $('engine-scan').disabled = $('engine-save').disabled = true;
  $('engine-choices').replaceChildren();
  setText($('engine-note'), '正在检测本机可用的引擎…');
  try {
    const entries = await window.morai.discoverEngines();
    if (revision !== scanRevision || !engineDialog.open) return;
    for (const entry of entries.sort((a, b) => Number(b.installed) - Number(a.installed))) {
      const row = textNode('label', '', 'engine-choice');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = choices.has(entry.id);
      check.disabled = !entry.installed && !check.checked;
      check.setAttribute('aria-label', entry.label);
      check.onchange = () => {
        if (check.checked) choices.add(entry.id);
        else choices.delete(entry.id);
        updateEngineSummary();
      };
      const copy = textNode('span', '');
      copy.append(textNode('strong', entry.label + (entry.preview ? ' · 内测' : '')), textNode('small', entry.detail));
      row.append(check, copy, textNode('small', entry.installed ? '已发现' : '未检测到', entry.installed ? 'detected' : ''));
      $('engine-choices').append(row);
    }
    updateEngineSummary();
  } catch (error) {
    setText($('engine-note'), localizeError(error, '检测失败，请重试。'));
  } finally {
    if (revision === scanRevision) $('engine-scan').disabled = false;
  }
}

$('engine-picker').onclick = () => {
  choices = new Set(state.engines || []);
  engineDialog.showModal();
  void scanEngines();
};
$('engine-scan').onclick = () => void scanEngines();
$('engine-cancel').onclick = () => engineDialog.close();
$('engine-save').onclick = () => {
  const ids = [...choices];
  engineDialog.close();
  void run(() => window.morai.selectEngines(ids));
};

const accessNames = {desktop: '桌面', documents: '文稿', downloads: '下载', network: '本地网络'};
const accessLabels = {
  available: '可访问', denied: '访问受限', offline: '未连接局域网', missing: '文件夹不存在', unavailable: '未能确认'
};
let lastAccess;

function renderMacAccess({macAccess, checkingMacAccess}) {
  const panel = $('mac-access');
  panel.hidden = !macAccess && !checkingMacAccess;
  if (panel.hidden) return;
  $('mac-access-check').disabled = Boolean(checkingMacAccess);
  const summary = $('mac-access-summary');
  if (checkingMacAccess) {
    setText(summary, '正在检查「' + accessNames[checkingMacAccess] + '」权限，请留意 macOS 提示…');
    return;
  }
  const pending = Object.keys(accessNames).filter(id => macAccess[id] !== 'available');
  setText(summary, pending.length ? 'macOS 权限 · 请检查' + pending.map(id => accessNames[id]).join('、') :
    'macOS 权限 · 文件夹和本地网络均可访问');
  summary.classList.toggle('attention', pending.length > 0);
  const key = JSON.stringify(macAccess);
  if (lastAccess === key) return;
  lastAccess = key;
  panel.open = Boolean(pending.length);
  $('mac-access-list').replaceChildren(...Object.entries(accessNames).map(([id, name]) => {
    const status = macAccess[id];
    const label = status === 'available' && id === 'network' ? '连接检查通过' : accessLabels[status] || '未能确认';
    return textNode('span', name + ' · ' + label, status === 'available' ? 'available' : 'attention');
  }));
}

$('mac-access-check').onclick = () => void run(() => window.morai.checkMacAccess());
for (const section of ['files', 'network']) {
  $('mac-access-' + section).onclick = () => void run(() => window.morai.openMacSettings(section));
}

let plansVersion = 0;
let pendingTier;
function renderPlans(result) {
  const area = $('host-profile-tiers');
  area.replaceChildren();
  pendingTier = undefined;
  $('host-profile-current').textContent = result.label;
  $('host-profile-save').disabled = true;
  $('host-profile-hint').textContent = result.installing ? '正在准备语音模型，下载完成后请刷新。'
    : '各档位在这台电脑上本地识别。应用后，使用配对电脑识别的手机和网页同步切换。';
  for (const plan of result.plans) {
    const option = document.createElement('button');
    option.type = 'button';
    option.setAttribute('aria-pressed', String(plan.active));
    const name = document.createElement('strong');
    name.textContent = plan.title;
    const model = document.createElement('small');
    model.textContent = plan.label;
    option.append(name, model);
    option.disabled = result.installing;
    option.addEventListener('click', () => {
      for (const item of area.children) item.setAttribute('aria-pressed', String(item === option));
      pendingTier = { id: plan.id, revision: result.revision };
      $('host-profile-save').disabled = Boolean(plan.missing.length);
      $('host-profile-hint').textContent = plan.missing.length
        ? '请先在「自定义与模型下载」中' + plan.missing.join('、') + '。'
        : '将使用 ' + plan.label + '，关闭云端识别与外部文字纠错。';
    });
    area.append(option);
  }
}

async function refreshPlans(apply = false) {
  const current = ++plansVersion;
  const selection = apply && pendingTier;
  const hint = $('host-profile-hint');
  $('host-profile-save').disabled = true;
  $('host-profile-refresh').disabled = true;
  $('host-profile-tiers').replaceChildren();
  $('host-profile-current').textContent = '';
  hint.textContent = selection ? '正在切换本机识别方案…' : '正在检查本机模型…';
  try {
    if (!state?.managementUrl || !window.morai.speechPlans) {
      hint.textContent = '请先启动 MORAI 服务，再为手机和网页选择识别方案。';
      return;
    }
    const data = selection ? await window.morai.applySpeechPlan(selection.id, selection.revision)
      : await window.morai.speechPlans();
    if (current !== plansVersion) return;
    renderPlans(data);
    if (selection) hint.textContent = '已应用。已连接的设备可重新打开会话以刷新。';
  } catch (error) {
    if (current === plansVersion) hint.textContent = errorText(error);
  } finally {
    if (current === plansVersion) $('host-profile-refresh').disabled = false;
  }
}

$('host-profile-save').addEventListener('click', () => void refreshPlans(true));
$('host-profile-refresh').addEventListener('click', () => void refreshPlans());
for (const [id, section] of [['host-profile-open', 'speech'], ['host-tts-open', 'tts']]) {
  $(id).addEventListener('click', async () => {
    try { await window.morai.openLink(section); }
    catch (error) { $('host-profile-hint').textContent = errorText(error); }
  });
}

const shortcutField = $('voice-shortcut');
const bindButton = $('voice-bind');
let bindingTimeout;
function showShortcut(value) {
  shortcutField.querySelector('[data-custom]')?.remove();
  if (![...shortcutField.options].some(o => o.value === value)) {
    const custom = new Option(shortcutLabel(value).replaceAll('+', ' + '), value);
    custom.dataset.custom = 'true';
    shortcutField.append(custom);
  }
  shortcutField.value = value;
}
function shortcutHint() {
  const hold = $('voice-trigger').value === 'hold';
  const hint = $('voice-key-hint');
  const key = shortcutField.value;
  const mouse = ['Mouse4', 'Mouse5'].includes(key);
  const win = key === 'Ctrl+Win';
  hint.dataset.warn = String(mouse || win);
  const gesture = hold ? '按住期间可停顿，松开结束。' : '停顿后可继续说话，再按一次结束。';
  hint.textContent = gesture + (mouse ? '启用后会占用该侧键的' + (key === 'Mouse4' ? '后退' : '前进') + '功能。'
    : win ? '同时按住 Ctrl 和 Win。其他输入法如占用同一组合，请换键。'
    : '点「自定义」录入按键，也可在列表里选鼠标侧键。');
}
function stopBinding() {
  clearTimeout(bindingTimeout);
  bindingTimeout = undefined;
  bindButton.textContent = '自定义';
  bindButton.setAttribute('aria-pressed', 'false');
  shortcutHint();
}
bindButton.addEventListener('click', () => {
  if (bindingTimeout) return stopBinding();
  bindButton.focus();
  bindButton.textContent = '请按键';
  bindButton.setAttribute('aria-pressed', 'true');
  $('voice-key-hint').dataset.warn = 'false';
  $('voice-key-hint').textContent = '在窗口内按鼠标侧键，或按 Ctrl / Alt 加字母、数字、空格，也可用功能键（F12 除外）。Esc 取消。';
  bindingTimeout = setTimeout(stopBinding, 12000);
});
function chooseShortcut(key) {
  showShortcut(key);
  stopBinding();
  $('voice-result').dataset.kind = '';
  $('voice-result').textContent = '已选择 ' + shortcutLabel(key) + '，点击「保存全局听写」生效。';
}
// The recorder only sees clicks in the focused settings dialog. Keep the
// dropdown available for mouse drivers that consume side buttons themselves.
let capturedButton;
$('settings-dialog').addEventListener('mousedown', event => {
  if (!bindingTimeout || document.activeElement !== bindButton) return;
  const key = shortcutFromEvent(event);
  if (!key) return;
  event.preventDefault();
  event.stopPropagation();
  capturedButton = event.button;
  chooseShortcut(key);
}, true);
// Chromium performs history navigation on button up, after the recorder has
// already closed. Consume just the matching release, even outside the button.
window.addEventListener('mouseup', event => {
  if (event.button !== capturedButton) return;
  capturedButton = undefined;
  event.preventDefault();
  event.stopPropagation();
}, true);
bindButton.addEventListener('keydown', event => {
  if (!bindingTimeout || event.key === 'Tab') return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') return stopBinding();
  if (event.repeat || event.isComposing) return;
  const key = shortcutFromEvent(event);
  if (key) {
    chooseShortcut(key);
  } else if (!['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) {
    $('voice-key-hint').dataset.warn = 'true';
    $('voice-key-hint').textContent = '此按键不适合全局听写，请换一个组合，例如 Ctrl + Shift + K。Esc 取消。';
  }
});
bindButton.addEventListener('blur', stopBinding);
window.addEventListener('blur', () => {
  capturedButton = undefined;
  if (bindingTimeout) stopBinding();
});
$('settings-dialog').addEventListener('close', stopBinding);
for (const select of [shortcutField, $('voice-trigger')]) select.addEventListener('change', () => {
  stopBinding();
  $('voice-result').dataset.kind = '';
  $('voice-result').textContent = '点击「保存全局听写」生效。手机和网页的触发方式不变。';
});

let savedVoice, savedDevices;
function renderVoice(data, reset = false) {
  $('voice-global').hidden = !data;
  $('host-profile-open').disabled = $('host-tts-open').disabled = !state?.managementUrl;
  if (!data) {
    $('voice-label').textContent = '语音中心';
    $('voice-open').title = '手机与网页语音设置';
    return;
  }
  const { enabled, paired, mode, mic, shortcut, trigger = 'toggle', silenceMs, resident, onlineTerms = false,
    activity, registered, worker, issue } = data;
  const signature = JSON.stringify([enabled, paired, mode, mic, shortcut, trigger, silenceMs, resident, onlineTerms]);
  const changed = savedVoice !== signature || reset;
  if (changed) {
    savedVoice = signature;
    $('voice-enabled').checked = enabled;
    $('voice-paired').checked = paired;
    $('voice-resident').checked = resident;
    $('voice-online-terms').checked = onlineTerms;
    $('voice-mode').value = mode;
    showShortcut(shortcut);
    $('voice-trigger').value = trigger;
    stopBinding();
    $('voice-silence').value = String(silenceMs);
  }
  const devices = JSON.stringify(data.devices);
  if (changed || savedDevices !== devices) {
    savedDevices = devices;
    const previous = changed ? mic : $('voice-mic').value || mic;
    const choices = data.devices.map(item => new Option(item.name, item.id));
    if (!choices.some(option => option.value === previous)) {
      choices.push(new Option(previous === 'default' ? '系统默认麦克风' : '麦克风已断开，请重新选择', previous));
    }
    $('voice-mic').replaceChildren(...choices);
    $('voice-mic').value = previous;
  }
  const live = { checking: '确认位置', listening: '听写中', finishing: '整理中', delivering: '正在写入', pending: '等待写入' }[activity];
  const health = live || (issue ? '需要检查' : !registered && !paired ? '已关闭' : {
    warming: '正在预热', sleep: '待唤醒', ready: worker.llm ? '模型就绪' : '仅识别',
    failed: '模型加载失败', occupied: '独立版占用'
  }[worker.status] || '准备中');
  const kind = issue || ['failed', 'occupied'].includes(worker.status) ? 'error' : live ? 'live' :
    worker.status === 'ready' && (registered || paired) ? 'ready' : 'idle';
  $('voice-health').dataset.kind = $('voice-open').dataset.kind = kind;
  $('voice-health').textContent = health;
  $('voice-label').textContent = live || (kind === 'error' ? '语音异常' : registered ? shortcutLabel(shortcut) : '语音输入');
  $('voice-open').title = '语音输入设置 · ' + (issue || health) +
    (registered ? (trigger === 'hold' ? ' · 按住说话，松开整理' : ' · 点按听写') : '');
  $('voice-models').textContent = issue || (worker.status === 'occupied' ? '请关闭独立版后重新保存设置。' :
    worker.status === 'failed' ? '请检查模型和可用显存后重新保存。' :
    'Qwen3-ASR 1.7B · ' + (worker.status === 'ready' && !worker.llm ? '整理模型不可用' : 'Qwen3.5 9B') +
    (worker.status === 'ready' && !worker.vad && trigger !== 'hold' ? ' · 需手动结束' : ''));
  const check = onlineTerms && worker.termCheck;
  const result = $('voice-term-result');
  result.hidden = !check;
  result.textContent = check ? ['最近核对', check.searched && '联网 ' + check.searched + ' 个词',
    check.cached && '缓存 ' + check.cached + ' 个词', check.corrected && '修正 ' + check.corrected + ' 处',
    check.unconfirmed && '未确认 ' + check.unconfirmed + ' 个词', check.ms + ' 毫秒'].filter(Boolean).join(' · ') : '';
  $('voice-apply').disabled = Boolean(live) || voiceSaving;
}

let voiceSaving = false;
$('voice-apply').addEventListener('click', async () => {
  if (voiceSaving) return;
  const hint = $('voice-result');
  const paired = $('voice-paired').checked;
  const reload = paired !== state?.voiceInput?.paired;
  voiceSaving = $('voice-apply').disabled = true;
  hint.textContent = '正在应用设置…';
  try {
    const data = await window.morai.saveVoiceInput({
      paired, enabled: $('voice-enabled').checked, resident: $('voice-resident').checked,
      onlineTerms: $('voice-online-terms').checked,
      mode: $('voice-mode').value, shortcut: shortcutField.value, trigger: $('voice-trigger').value, mic: $('voice-mic').value,
      silenceMs: Number($('voice-silence').value)
    });
    renderVoice(data, true);
    hint.dataset.kind = 'ok';
    hint.textContent = reload ? '配对权限已更新。请确认上方的电脑识别方案。' : '已保存，下一次听写时生效。';
    if (reload) setTimeout(() => void refreshPlans(), 550);
  } catch (error) {
    hint.dataset.kind = 'error';
    hint.textContent = String(error?.message || '保存失败，请重试。').split('Error: ').at(-1);
  } finally {
    voiceSaving = false;
    $('voice-apply').disabled = state?.voiceInput?.activity !== 'idle';
  }
});

function render(next) {
  const previousMode = state?.mode;
  state = next;
  renderVoice(next.voiceInput);
  if (selectedMode === undefined || next.mode !== previousMode) selectedMode = next.mode;
  setText(elements.platform, next.platformLabel);
  setText(elements.version, `版本 ${next.version}`);
  setText($('check-updates'), next.updateLabel || '检查更新');
  $('check-updates').disabled = Boolean(next.updating);
  setText(elements['server-status'], labels[next.server] || next.server);
  if (elements['server-status'].dataset.state !== next.server) elements['server-status'].dataset.state = next.server;
  if (elements.mode.options.length !== next.modes.length) {
    elements.mode.replaceChildren(...next.modes.map(mode => {
      const option = document.createElement('option');
      option.value = mode.id;
      option.textContent = mode.label;
      return option;
    }));
    $('mode-guide-content').replaceChildren(...next.modes.map(mode => {
      const item = document.createElement('div');
      item.className = 'mode-guide-item';
      const title = document.createElement('strong');
      title.textContent = mode.label;
      const description = document.createElement('p');
      description.textContent = mode.detail;
      const drawback = document.createElement('p');
      drawback.className = 'mode-drawback';
      drawback.textContent = `局限：${mode.drawback}`;
      item.append(title, description, drawback);
      return item;
    }));
  }
  if (selectedMode === undefined) selectedMode = next.mode;
  selectedMode = launcherModeFor(next.engines || [], selectedMode);
  for (const option of elements.mode.options) option.disabled = option.value !== launcherModeFor(next.engines || [], option.value);
  if (document.activeElement !== elements.mode && elements.mode.value !== selectedMode) elements.mode.value = selectedMode;
  const mode = next.modes.find(item => item.id === selectedMode);
  setText(elements['mode-description'], mode?.description || '');
  setText(elements.start, next.server === 'stopped' || next.server === 'failed' ? '启动服务' : '重启服务');
  elements.start.disabled = busy || next.server === 'starting' || next.server === 'stopping';
  elements.stop.disabled = busy || next.server === 'stopped' || next.server === 'stopping';
  elements.mode.disabled = busy || next.server === 'starting' || next.server === 'stopping';
  elements.manage.disabled = !next.managementUrl;
  elements['pairing-relay-settings'].disabled = !next.managementUrl;
  elements['open-pairing'].disabled = !next.pairingUrl;
  setText(elements.error, next.error ? localizeErrorMessage(next.error, '服务运行异常，请查看日志。') : '');
  elements.error.hidden = !next.error;
  const activeEp = (next.qrEndpoints || []).find(ep => ep.origin === next.qrOrigin);
  const isAccountDirect = Boolean(activeEp?.accountDirect);
  $('pairing-mode-note').hidden = !isAccountDirect;
  $('pairing-code-label').hidden = isAccountDirect;
  $('pairing-code-box').hidden = isAccountDirect;
  setText(elements['pairing-code'], next.pairingCode || '—');
  elements['copy-pairing-code'].disabled = !next.pairingCode;
  const qrSelect = $('main-qr-origin');
  const endpoints = next.qrEndpoints || [];
  const endpointKey = endpoints.map(endpoint => endpoint.origin).join('|');
  if (qrSelect.dataset.endpointKey !== endpointKey) {
    qrSelect.dataset.endpointKey = endpointKey;
    qrSelect.replaceChildren(...endpoints.map(endpoint => {
      const option = document.createElement('option');
      option.value = endpoint.origin;
      option.textContent = endpoint.label.startsWith('公网 E2EE ')
        ? `公网 E2EE · ${new URL(endpoint.origin).host}`
        : endpoint.label.startsWith('公网 ') ? `公网 · ${new URL(endpoint.origin).host}` :
        endpoint.label === '本地' ? '本地 IPv4' : endpoint.label;
      return option;
    }));
  }
  qrSelect.hidden = !endpoints.length;
  if (qrSelect.value !== next.qrOrigin) qrSelect.value = next.qrOrigin;
  elements.qr.hidden = !next.qrCode;
  elements['qr-placeholder'].hidden = Boolean(next.qrCode);
  setText(elements['qr-placeholder'], next.qrError || '启动服务后显示配对二维码');
  if (next.qrCode && elements.qr.src !== next.qrCode) elements.qr.src = next.qrCode;
  setText(elements['cdp-badge'], next.cdp.cdp ? 'CDP 已连接' : next.cdp.running ? '未开启 CDP' : '桌面未运行');
  if (elements['cdp-badge'].dataset.active !== String(Boolean(next.cdp.cdp))) {
    elements['cdp-badge'].dataset.active = String(Boolean(next.cdp.cdp));
  }
  setText(elements['cdp-status'], !next.cdp.supported ? '当前系统暂不支持 CDP 启动器' :
    next.cdp.cdp ? `桌面 PID ${next.cdp.pid} · 本机端口 ${next.cdp.port}` :
    next.cdp.running ? `检测到 Codex 桌面 PID ${next.cdp.pid}，但没有可用的 CDP 代理` : '未检测到 Codex 桌面进程');
  elements['restart-cdp'].hidden = !next.cdp.supported;
  elements['restart-cdp'].disabled = busy;
  const agy = next.antigravityCdp || { supported: false, installed: false, running: false, cdp: false };
  setText(elements['agy-cdp-badge'], agy.cdp ? 'CDP 已连接' : !agy.installed ? '未安装' : agy.running ? '未开启 CDP' : '桌面未运行');
  if (elements['agy-cdp-badge'].dataset.active !== String(Boolean(agy.cdp))) {
    elements['agy-cdp-badge'].dataset.active = String(Boolean(agy.cdp));
  }
  setText(elements['agy-cdp-status'], !agy.supported ? '当前系统暂不支持 CDP 启动器' :
    !agy.installed ? '未检测到 Antigravity 桌面安装，如已安装可配置 MORAI_ANTIGRAVITY_BIN' :
    agy.cdp ? `桌面 PID ${agy.pid} · 本机端口 ${agy.port}` :
    agy.running ? `检测到 Antigravity 桌面 PID ${agy.pid}，但没有可用的 CDP 代理` : '未检测到 Antigravity 桌面进程');
  elements['restart-agy-cdp'].hidden = !agy.supported || !agy.installed;
  elements['restart-agy-cdp'].disabled = busy;
  renderEngines(next);
  renderMacAccess(next);
  const kimi = next.kimiState || { supported: false, desktopInstalled: false, desktopRunning: false, cliReady: false, hasData: false };
  setText(elements['kimi-badge'], kimi.cliReady ? 'ACP 已就绪' : kimi.hasData || kimi.desktopInstalled ? '本地只读' : '未安装');
  if (elements['kimi-badge'].dataset.active !== String(Boolean(kimi.cliReady))) {
    elements['kimi-badge'].dataset.active = String(Boolean(kimi.cliReady));
  }
  const kimiParts = [
    kimi.cliReady ? 'CLI ACP：已就绪' : 'CLI ACP：未检测到',
    kimi.desktopRunning ? `Desktop：运行中（PID ${kimi.desktopPid}）` : kimi.desktopInstalled ? 'Desktop：已安装（未运行）' : 'Desktop：未安装'
  ];
  setText(elements['kimi-status'], !kimi.supported ? '当前系统暂不支持 Kimi Code 检测' :
    (!kimi.cliReady && !kimi.desktopInstalled && !kimi.hasData) ? '未检测到 Kimi Code Desktop 或 CLI，安装后自动接入' : kimiParts.join(' · '));
  const logsText = next.logs.join('\n') || '暂无日志';
  if (logsText !== lastLogsText) {
    const nearBottom = elements.logs.scrollHeight - elements.logs.scrollTop - elements.logs.clientHeight < 28;
    lastLogsText = logsText;
    elements.logs.textContent = logsText;
    if (nearBottom) elements.logs.scrollTop = elements.logs.scrollHeight;
  }
}

async function run(action) {
  if (busy) return;
  busy = true;
  elements.error.hidden = true;
  render(state);
  try {
    const next = await action();
    if (next) render(next);
  } catch (error) {
    state = { ...state, error: localizeError(error, '操作失败，请稍后重试。') };
    elements.error.textContent = localizeError(error, '操作失败，请稍后重试。');
    elements.error.hidden = false;
  } finally {
    busy = false;
    if (state) render(state);
  }
}

elements.mode.addEventListener('change', () => {
  selectedMode = elements.mode.value;
  if (state?.server !== 'stopped') void run(() => window.morai.setMode(selectedMode));
  else render({ ...state, mode: selectedMode });
});
elements.start.addEventListener('click', () => void run(() => window.morai.start(selectedMode)));
elements.stop.addEventListener('click', () => void run(() => window.morai.stop()));
elements['open-pairing'].addEventListener('click', () => window.morai.openLink('pairing'));
elements['copy-pairing-code'].addEventListener('click', () => {
  if (state?.pairingCode) void copyCodeWithFeedback(elements['copy-pairing-code'], state.pairingCode);
});
$('main-qr-origin').addEventListener('change', event => void window.morai.selectQrOrigin(event.target.value));
elements['restart-cdp'].addEventListener('click', () => void run(() => window.morai.restartCdp()));
elements['restart-agy-cdp'].addEventListener('click', () => void run(() => window.morai.restartAntigravityCdp()));

let configuration;
let configurationBusy = false;
const errorText = error => error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function syncNetworkAddress() {
  $('network-address-field').hidden = $('network-ipv6').value !== 'manual';
}

function displayPairing(pairing) {
  $('pairing-long-state').textContent = !pairing ? '配对文件不可用' : pairing.enabled ? '已启用，可在重启后继续配对。' : '已关闭';
  $('pairing-long-copy').hidden = true;
  $('pairing-long-copy').dataset.code = '';
  $('pairing-long-show').hidden = !pairing;
  $('pairing-long-show').textContent = '查看长效码';
  $('pairing-long-show').dataset.visible = 'false';
  $('pairing-long-toggle').textContent = pairing?.enabled ? '关闭长效码' : '启用长效码';
  for (const id of ['pairing-long-toggle', 'pairing-regenerate']) $(id).disabled = !pairing;
}

function renderRelay(relay) {
  if (!relay) return;
  const cfg = relay.config || {};
  const st = relay.status || {};
  $('relay-enabled').checked = Boolean(cfg.enabled);
  $('relay-p2p').checked = cfg.enableP2p !== false;
  $('relay-token').value = '';
  $('relay-token').placeholder = cfg.hasAccessToken ? `已配置 (${cfg.accessTokenPreview})，留空不修改` : '未设置（公开或无密钥）';
  $('relay-allow-terminal').checked = cfg.policy?.allowTerminal !== false;
  $('relay-allow-remote').checked = cfg.policy?.allowRemoteControl !== false;
  $('relay-allow-config').checked = cfg.policy?.allowConfiguration !== false;
  $('relay-allow-fullauto').checked = cfg.policy?.allowFullAuto !== false;
  const sub = (st.nodes || []).find(n => n.subscription)?.subscription;
  const subEl = $('relay-subscription');
  if (subEl) {
    subEl.textContent = sub
      ? `订阅账号：${sub.email} · ${sub.planLabel || sub.plan}（剩余 ${sub.remainingDays} 天，额度 ${sub.maxHosts} 台电脑）`
      : '';
  }
  $('relay-fingerprint').textContent = st.fingerprint
    ? `主机安全指纹：${st.fingerprint} · 当前在线公网连接：${st.activeSessions || 0}`
    : '';

  const nodes = st.nodes || [];
  $('relay-nodes').replaceChildren(...(nodes.length ? nodes.map((node, index) => {
    const row = document.createElement('div');
    row.className = 'relay-row';
    const left = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = `${index === 0 ? '主节点' : `备节点 ${index}`} · ${node.origin}`;
    const detail = document.createElement('small');
    const stateLabel = { connected: '已连接', connecting: '连接中…', error: '异常', offline: '未连接', disabled: '未启用' }[node.status] || node.status;
    detail.textContent = `${stateLabel}${node.hasTurn ? ' · TURN 就绪' : ''} · 在线设备 ${node.activeClients || 0}${node.lastError ? ` · ${node.lastError}` : ''}`;
    left.append(title, detail);
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.dataset.active = String(node.status === 'connected');
    badge.textContent = stateLabel;
    row.append(left, badge);
    return row;
  }) : [Object.assign(document.createElement('p'), { className: 'muted', textContent: '尚未配置公网中继节点。' })]));

  const qrEndpoints = relay.endpoints || [];
  $('relay-qr-cards').replaceChildren(...qrEndpoints.map((ep, idx) => {
    const card = document.createElement('article');
    card.className = 'qr-card';
    const title = document.createElement('h4');
    title.textContent = idx === 0 ? '公网 E2EE 配对码（主节点）' : `公网 E2EE 配对码（备节点 ${idx}）`;
    const origin = document.createElement('p');
    origin.textContent = ep.origin;
    const image = document.createElement('img');
    image.alt = `${ep.origin} 公网 E2EE 配对二维码`;
    if (ep.qrCode) image.src = ep.qrCode;
    else image.hidden = true;
    card.append(title, origin, image);
    if (ep.pairingCode) {
      const codeRow = document.createElement('div');
      codeRow.className = 'qr-card-code-row';
      const code = document.createElement('code');
      code.textContent = ep.pairingCode;
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'secondary copy-code-btn';
      copyBtn.textContent = '复制';
      copyBtn.addEventListener('click', () => void copyCodeWithFeedback(copyBtn, ep.pairingCode));
      codeRow.append(code, copyBtn);
      card.append(codeRow);
    }
    if (ep.qrError) {
      const msg = document.createElement('p');
      msg.textContent = ep.qrError;
      card.append(msg);
    }
    return card;
  }));

  const devices = st.devices || [];
  $('relay-devices').replaceChildren(...(devices.length ? devices.map(dev => {
    const row = document.createElement('div');
    row.className = 'relay-row';
    const info = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = `${dev.name}${dev.online ? `（在线 · ${dev.lastTransport === 'p2p' ? 'P2P直连' : '中继'}）` : dev.revoked ? '（已吊销）' : '（离线）'}`;
    const detail = document.createElement('small');
    detail.textContent = `指纹 ${dev.fingerprint} · 最近活跃 ${dev.lastSeenAt ? new Date(dev.lastSeenAt).toLocaleString('zh-CN') : '—'}`;
    info.append(title, detail);
    const actions = document.createElement('div');
    actions.className = 'relay-row-actions';
    if (!dev.revoked) {
      const revokeBtn = document.createElement('button');
      revokeBtn.type = 'button';
      revokeBtn.className = 'secondary';
      revokeBtn.textContent = '吊销';
      revokeBtn.addEventListener('click', async () => {
        try {
          const res = await window.morai.relayRevokeDevice(dev.id);
          renderRelay(res.relay);
          $('relay-status').textContent = `已吊销设备 ${dev.name} 并立即断开连接。`;
        } catch (err) {
          $('relay-status').textContent = errorText(err);
        }
      });
      actions.append(revokeBtn);
    }
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'secondary';
    delBtn.textContent = '删除';
    delBtn.addEventListener('click', async () => {
      try {
        const res = await window.morai.relayDeleteDevice(dev.id);
        renderRelay(res.relay);
        $('relay-status').textContent = `已删除设备 ${dev.name}。`;
      } catch (err) {
        $('relay-status').textContent = errorText(err);
      }
    });
    actions.append(delBtn);
    row.append(info, actions);
    return row;
  }) : [Object.assign(document.createElement('p'), { className: 'muted', textContent: '暂无已配对的公网设备。' })]));
}

function renderConfiguration(result) {
  configuration = result;
  $('network-origins').value = result.config.origins.join('\n');
  $('network-ipv6').value = result.config.ipv6Mode;
  $('network-address').value = result.config.ipv6Address;
  syncNetworkAddress();
  const listeners = result.listenHosts.map(ip => ip.includes(':') ? `[${ip}]:${result.port}` : `${ip}:${result.port}`);
  $('network-listeners').textContent = `当前监听 ${listeners.join('、')}。${result.restartRequired ? 'IPv6 设置将在重启 MORAI 后启用。' : ''}`;
  if (result.relay) renderRelay(result.relay);
  displayPairing(result.longPairing);
  $('qr-cards').replaceChildren(...result.endpoints.map(endpoint => {
    const card = document.createElement('article');
    card.className = 'qr-card';
    const title = document.createElement('h4');
    title.textContent = endpoint.label.startsWith('公网 ') ? '公网入口' : endpoint.label;
    const origin = document.createElement('p');
    origin.textContent = endpoint.origin;
    const image = document.createElement('img');
    image.alt = `${endpoint.origin} 的配对二维码`;
    if (endpoint.qrCode) image.src = endpoint.qrCode;
    else image.hidden = true;
    const codeRow = document.createElement('div');
    codeRow.className = 'qr-card-code-row';
    const code = document.createElement('code');
    code.textContent = endpoint.pairingCode || '—';
    codeRow.append(code);
    if (endpoint.pairingCode) {
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'secondary copy-code-btn';
      copyBtn.textContent = '复制';
      copyBtn.addEventListener('click', () => void copyCodeWithFeedback(copyBtn, endpoint.pairingCode));
      codeRow.append(copyBtn);
    }
    card.append(title, origin, image, codeRow);
    if (endpoint.qrError) {
      const message = document.createElement('p');
      message.textContent = endpoint.qrError;
      card.append(message);
    }
    return card;
  }));
}

async function loadConfiguration() {
  if (configurationBusy) return;
  configurationBusy = true;
  $('network-status').textContent = '正在读取配置…';
  try {
    renderConfiguration(await window.morai.configurationGet());
    $('network-status').textContent = '';
    $('pairing-status').textContent = '';
  } catch (error) {
    $('network-status').textContent = errorText(error);
  } finally {
    configurationBusy = false;
  }
}

let sharingTimer, sharingRequest = 0;
function clearSharing() {
  clearInterval(sharingTimer);
  sharingRequest++;
  $('sharing-overview').replaceChildren();
  $('sharing-result').textContent = '';
  $('sharing-refresh').disabled = false;
}
async function refreshSharing(force = false) {
  const request = ++sharingRequest;
  const result = $('sharing-result');
  const root = $('sharing-overview');
  $('sharing-refresh').disabled = true;
  if (!root.childElementCount) result.textContent = '正在读取共享状态…';
  try {
    const view = await window.morai.primaryStatus(force);
    if (request !== sharingRequest) return;
    result.textContent = '';
    renderPrimaryOverview(root, view);
  } catch (error) {
    if (request !== sharingRequest) return;
    root.replaceChildren();
    result.dataset.kind = 'error';
    result.textContent = errorText(error);
  } finally {
    if (request === sharingRequest) $('sharing-refresh').disabled = false;
  }
}
$('sharing-refresh').onclick = () => void refreshSharing(true);
$('sharing-manage').onclick = async () => {
  try { await window.morai.openLink('primary'); }
  catch (error) {
    $('sharing-result').dataset.kind = 'error';
    $('sharing-result').textContent = errorText(error);
  }
};
function activateSettingsTab(name = 'general') {
  document.querySelector('.settings-body').scrollTop = 0;
  clearInterval(groupTimer);
  clearSharing();
  if (name === 'primary') {
    void refreshSharing();
    sharingTimer = setInterval(() => {
      if (!document.hidden && !$('sharing-refresh').disabled) void refreshSharing();
    }, 8000);
  }
  if (name === 'updates') {
    void groupAction('status');
    groupTimer = setInterval(() => { if (!document.hidden) void groupAction('status'); }, 3000);
  }
  if (name === 'voice') {
    renderVoice(state?.voiceInput, true);
    void refreshPlans();
    $('voice-result').dataset.kind = '';
    $('voice-result').textContent = '只写入文字，不自动发送。切换输入框后需再次按快捷键确认。';
    if (state?.voiceInput) void window.morai.refreshVoiceDevices?.();
  }
  for (const tab of document.querySelectorAll('.settings-tab')) {
    const active = tab.dataset.settingsTab === name;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  for (const pane of document.querySelectorAll('.settings-pane')) {
    const active = pane.dataset.settingsPane === name;
    pane.classList.toggle('is-active', active);
    pane.hidden = !active;
  }
}

let deferredConfiguration = false;
function openSettings(tab = 'general') {
  for (const input of document.querySelectorAll('[name="close-action"]')) input.checked = input.value === state.closeAction;
  $('settings-status').textContent = '';
  activateSettingsTab(tab);
  if (!$('settings-dialog').open) $('settings-dialog').showModal();
  const activeTab = document.querySelector(`.settings-tab[data-settings-tab="${tab}"]`);
  activeTab?.focus({ preventScroll: true });
  activeTab?.blur();
  deferredConfiguration = ['voice', 'updates', 'primary'].includes(tab);
  if (!deferredConfiguration) void loadConfiguration();
}

for (const tab of document.querySelectorAll('.settings-tab')) {
  tab.addEventListener('click', () => {
    activateSettingsTab(tab.dataset.settingsTab);
    if (deferredConfiguration && !['voice', 'general', 'updates', 'primary'].includes(tab.dataset.settingsTab)) {
      deferredConfiguration = false;
      void loadConfiguration();
    }
  });
}

elements.manage.addEventListener('click', () => openSettings('network'));
elements['pairing-relay-settings'].addEventListener('click', () => openSettings('relay'));
$('settings-open').addEventListener('click', () => openSettings('general'));
$('group-open').addEventListener('click', () => openSettings('updates'));
$('voice-open').addEventListener('click', () => openSettings('voice'));
window.morai.onVoiceSettings?.(() => openSettings('voice'));
$('settings-close').addEventListener('click', () => $('settings-dialog').close());
$('settings-dialog').addEventListener('click', event => {
  if (event.target === $('settings-dialog')) $('settings-dialog').close();
});
for (const input of document.querySelectorAll('[name="close-action"]')) {
  input.addEventListener('change', async () => {
    try {
      const next = await window.morai.setCloseAction(input.value);
      render(next);
      $('settings-status').textContent = '关闭设置已保存。';
    } catch (error) {
      $('settings-status').textContent = errorText(error);
    }
  });
}

$('network-ipv6').addEventListener('change', syncNetworkAddress);
$('network-reload').addEventListener('click', () => void loadConfiguration());
$('network-save').addEventListener('click', async () => {
  if (!configuration) return;
  $('network-save').disabled = true;
  try {
    const config = {
      origins: $('network-origins').value.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
      ipv6Mode: $('network-ipv6').value,
      ipv6Address: $('network-address').value
    };
    renderConfiguration(await window.morai.configurationSave(configuration.revision, config));
    $('network-status').textContent = '网络设置已保存。';
  } catch (error) {
    $('network-status').textContent = errorText(error);
  } finally {
    $('network-save').disabled = false;
  }
});

$('pairing-long-show').addEventListener('click', async () => {
  const button = $('pairing-long-show');
  if (button.dataset.visible === 'true') {
    displayPairing(configuration?.longPairing);
    return;
  }
  try {
    const { code } = await window.morai.configurationLongCode();
    $('pairing-long-state').textContent = code;
    $('pairing-long-copy').dataset.code = code;
    $('pairing-long-copy').hidden = !code;
    button.textContent = '隐藏长效码';
    button.dataset.visible = 'true';
  } catch (error) {
    $('pairing-status').textContent = errorText(error);
  }
});
$('pairing-long-copy').addEventListener('click', () => {
  const code = $('pairing-long-copy').dataset.code;
  if (code) void copyCodeWithFeedback($('pairing-long-copy'), code);
});

async function changePairing(action, code) {
  if (!configuration?.longPairing) return;
  const question = {
    disable: '关闭长效配对？用长效码配对或管理的设备将断开。',
    regenerate: '生成新的长效配对码并断开使用旧码的设备？'
  }[action];
  if (question && !window.confirm(question)) return;
  try {
    const next = await window.morai.configurationPair(action, configuration.longPairing.revision, code);
    renderConfiguration(next);
    $('pairing-code-editor').open = false;
    $('pairing-new-code').value = '';
    $('pairing-status').textContent = action === 'set' ? '已保存长效配对码。' :
      action === 'regenerate' ? '已生成新的长效配对码。' : '已更新长效配对设置。';
  } catch (error) {
    $('pairing-status').textContent = errorText(error);
  }
}

$('pairing-long-toggle').addEventListener('click', () => void changePairing(configuration?.longPairing?.enabled ? 'disable' : 'enable'));
$('pairing-regenerate').addEventListener('click', () => void changePairing('regenerate'));
$('pairing-code-form').addEventListener('submit', event => {
  event.preventDefault();
  void changePairing('set', $('pairing-new-code').value);
});

$('relay-open-portal')?.addEventListener('click', () => {
  void window.morai.openLink('relay-portal');
});

$('relay-reload').addEventListener('click', async () => {
  $('relay-status').textContent = '正在刷新公网节点状态…';
  try {
    const res = await window.morai.relayGet();
    renderRelay(res.relay);
    $('relay-status').textContent = '';
  } catch (error) {
    $('relay-status').textContent = errorText(error);
  }
});

$('relay-save').addEventListener('click', async () => {
  $('relay-save').disabled = true;
  $('relay-status').textContent = '正在保存并同步主备中继…';
  try {
    const tokenInput = $('relay-token').value.trim();
    const payload = {
      enabled: $('relay-enabled').checked,
      enableP2p: $('relay-p2p').checked,
      useBuiltinRelays: true,
      accessToken: tokenInput ? tokenInput : '__KEEP__',
      policy: {
        allowTerminal: $('relay-allow-terminal').checked,
        allowRemoteControl: $('relay-allow-remote').checked,
        allowConfiguration: $('relay-allow-config').checked,
        allowFullAuto: $('relay-allow-fullauto').checked
      }
    };
    const res = await window.morai.relaySave(payload);
    renderRelay(res.relay);
    $('relay-status').textContent = payload.enabled ? '公网主备中继已保存并开始连接。' : '已关闭公网安全中继。';
  } catch (error) {
    $('relay-status').textContent = errorText(error);
  } finally {
    $('relay-save').disabled = false;
  }
});

$('relay-rotate-key').addEventListener('click', async () => {
  if (!window.confirm('轮换主机身份密钥后，所有已配对公网手机都需要重新扫描新的公网二维码。确认继续？')) return;
  try {
    const res = await window.morai.relayRotateIdentity();
    renderRelay(res.relay);
    $('relay-status').textContent = '已生成新的主机安全密钥并清空旧设备授权。';
  } catch (error) {
    $('relay-status').textContent = errorText(error);
  }
});

$('copy-logs')?.addEventListener('click', () => {
  const text = elements.logs.textContent || '';
  if (text && text !== '暂无日志') void copyCodeWithFeedback($('copy-logs'), text);
});

const applyMaximizedState = maximized => {
  document.documentElement.classList.toggle('is-maximized', Boolean(maximized));
  const btn = $('win-maximize');
  if (btn) {
    const label = maximized ? '还原' : '最大化';
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }
};

$('win-minimize')?.addEventListener('click', () => void window.morai.minimizeWindow?.());
$('win-maximize')?.addEventListener('click', () => void window.morai.toggleMaximizeWindow?.().then(applyMaximizedState));
$('win-close')?.addEventListener('click', () => void window.morai.closeWindow?.());
$('titlebar')?.addEventListener('dblclick', event => {
  if (event.target.closest('button, select, input, a')) return;
  void window.morai.toggleMaximizeWindow?.().then(applyMaximizedState);
});
window.morai.isMaximized?.().then(applyMaximizedState);
window.morai.onMaximizedChange?.(applyMaximizedState);

let groupTimer, groupPending = false;
function renderUpdates(data) {
  const off = data.role === 'off', publisher = data.role === 'publisher';
  $('group-setup').hidden = !off;
  $('group-overview').hidden = $('group-leave').hidden = off;
  $('group-publisher').hidden = !publisher;
  $('group-leave').disabled = data.self.phase === 'installing';
  $('group-update').disabled = Boolean(data.active);
  $('group-mobile').textContent = data.mobile ? '关闭手机更新' : '允许手机更新';
  $('group-mobile-state').textContent = data.mobile
    ? '手机可在「配置中心 → 多设备更新」发起更新。' + (data.android ? '本批含 Android ' + data.android.version + '。' : '')
    : '仅在发起端开启。请只授权自己的管理设备。';
  $('group-fingerprint').textContent = data.trusted;
  $('group-source-path').textContent = data.source || '首次更新时选择 MORAI 源码仓库';
  $('group-source-path').title = data.source || '';
  $('group-directory').textContent = data.source ? '更换目录' : '选择目录';
  $('group-connection').textContent = data.connection;
  $('group-heading').textContent = off ? '多电脑更新' : publisher ? '本机是更新发起端' : '已加入更新组';
  if (off) return;
  $('group-code').value = '';
  const rows = [{ ...data.self, online: true, local: true }, ...data.members];
  const applied = rows.filter(row => row.batch === data.self.batch && row.phase === 'done').length;
  const skipped = rows.filter(row => row.batch === data.self.batch && row.phase === 'skipped').length;
  $('group-batch').textContent = data.offer ? data.offer + ' · ' + applied + '/' + rows.length + ' 已完成'
    + (skipped ? ' · ' + skipped + ' 台无适用更新' : '')
    : publisher ? '已加入 ' + rows.length + (rows.some(row => row.android) ? ' 台设备' : ' 台电脑') : '等待发起端发布更新';
  $('group-retry').hidden = publisher && (!data.offer || data.active || applied + skipped === rows.length);
  $('group-force').hidden = !data.canForce && !data.forcing;
  $('group-force').disabled = !data.canForce;
  $('group-force').dataset.batch = data.self.batch;
  $('group-force').textContent = data.forcing && !data.canForce ? '强制更新中…' : publisher ? '强制更新' : '强制更新本机';
  $('group-retry').textContent = publisher ? '重试未完成的设备' : data.self.phase === 'error' ? '重试' : '立即同步';
  const labels = { idle: '已连接', checking: '检查中', receiving: '下载中', waiting: '等待空闲',
    installing: '应用中', confirm: '等待手机确认', skipped: '无适用更新', done: '已完成', error: '更新失败' };
  const list = $('group-machines');
  list.replaceChildren(...rows.map(row => {
    const card = textNode('article', '', 'group-machine');
    const pending = data.offer && data.self.batch !== row.batch;
    const offline = !row.online;
    const completed = !pending && ['done', 'skipped'].includes(row.phase);
    const status = pending ? (offline ? '离线待补' : '等待接收') :
      !offline && row.forced && row.phase === 'waiting' ? '已请求强制更新' :
      offline && !completed ? '离线' : (labels[row.phase] || '待确认');
    const info = textNode('div', '', 'group-machine-name');
    info.append(textNode('strong', row.name + (row.local ? '（本机）' : '')),
      textNode('span', [row.platform, row.version && 'v' + row.version, row.current].filter(Boolean).join(' · ')));
    const state = textNode('div', '', 'group-machine-status');
    state.dataset.phase = pending || (offline && !completed) ? 'offline' : row.phase;
    const downloading = !pending && !offline && row.phase === 'receiving';
    const detail = offline ? '上次在线 ' + new Date(row.seen).toLocaleString('zh-CN', { hour12: false }) :
      pending ? '下次检查时自动接收' :
      row.phase === 'waiting' && !row.supportsForce ? '此设备需先升级 MORAI 才能强制更新' : row.detail;
    state.append(textNode('strong', status + (downloading && row.progress ? ' ' + row.progress + '%' : '')),
      textNode('span', detail));
    card.append(info, state);
    if (downloading) {
      const progress = document.createElement('progress');
      progress.setAttribute('aria-label', row.name + ' 下载进度');
      progress.max = 100;
      if (row.progress) progress.value = row.progress;
      card.append(progress);
    }
    return card;
  }));
}
async function groupAction(action) {
  if (groupPending || !window.morai.groupUpdates) return;
  groupPending = true;
  const note = $('group-result');
  try {
    if (action !== 'status') {
      note.dataset.kind = '';
      note.textContent = action === 'source' ? '正在读取本机源码并签名…' : '';
      $('group-update').disabled = true;
    }
    const value = action === 'join' ? $('group-code').value.trim() : action === 'force' ? $('group-force').dataset.batch : undefined;
    const data = await window.morai.groupUpdates(action, value);
    if (data.error) throw Error(data.error);
    renderUpdates(data);
    if (action === 'source') note.textContent = '';
    if (action === 'copy') {
      note.dataset.kind = 'success';
      note.textContent = '邀请已复制，请在其他电脑的「多电脑更新」中粘贴并核对指纹。';
    }
  } catch (error) {
    $('group-update').disabled = false;
    note.dataset.kind = 'error';
    note.textContent = error.message;
  } finally { groupPending = false; }
}
for (const action of ['create', 'join', 'copy', 'leave', 'retry', 'directory', 'mobile', 'force']) {
  $('group-' + action).addEventListener('click', () => void groupAction(action));
}
$('group-update').addEventListener('click', () => void groupAction($('group-channel').value));
function describeChannel() {
  const channel = $('group-channel').value;
  $('group-source').hidden = channel !== 'source';
  $('group-channel-help').textContent = channel === 'source'
    ? '包含未提交的运行代码，新增文件先用 git add 纳入。Android 随批次接收 npm run update:android 生成的签名 APK。'
    : channel === 'local'
    ? '在本机源码目录运行 npm run update:pack，再选择生成的 .morai 文件。修复包只发给组内电脑。'
    : '每台电脑独立检查适用的正式版，下载并校验后自动安装。系统权限提示需在该电脑确认。';
}
$('group-channel').addEventListener('change', describeChannel);
describeChannel();
$('settings-dialog').addEventListener('close', () => {
  clearInterval(groupTimer);
  clearSharing();
  $('group-code').value = '';
});
window.morai.getState().then(value => {
  render(value);
  void window.morai.groupUpdates?.('ready');
});
$('check-updates').addEventListener('click', () => window.morai.checkUpdates());
window.morai.onState(render);
