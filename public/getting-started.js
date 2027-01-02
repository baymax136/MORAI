import { isSettingLocked, settingsPlatform } from './setting-controls.js';
import { t } from './i18n.js';

const byId = id => document.getElementById(id);
// Navigation remains interactive while the larger settings module is loading.
export function installSettingsMenu() {
  const side = byId('config-side');
  const toggle = byId('config-nav-toggle');
  const setOpen = open => {
    if (!side || !toggle) return;
    side.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? '收起配置导航菜单' : '展开配置导航菜单');
  };
  toggle?.addEventListener('click', event => {
    event.stopPropagation();
    setOpen(!side?.classList.contains('is-open'));
  });
  document.addEventListener('click', event => {
    if (side?.classList.contains('is-open') && !side.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && side?.classList.contains('is-open')) {
      setOpen(false);
      toggle?.focus();
    }
  });
  return setOpen;
}

const storageKey = 'morai:setup:v1:' + settingsPlatform;
// Only portable, non-sensitive choices. Use the live settings controls so
// recommendations have the same validation, locks and sync as manual changes.
const recommendations = [
  ['theme', 'system', '外观', '跟随系统'],
  ['send-behavior', 'immediate', '运行中发送', '引导模式，直接补充指令'],
  ['voice-trigger', 'hold', '语音触发', '长按说话，松开结束'],
  ['voice-delivery', 'hybrid', '语音上屏', '实时预览，结束精修'],
  ['voice-layout', 'toolbar', '语音栏位', '并入下方工具栏']
];
const keywords = {
  logs: '日志 异常 故障 错误 卡顿 断线 失败 排查 日志导出 bug log',
  preferences: '主题 深色 浅色 字号 字体 文字 大小 缩放 外观 发送 回车 模型 审批 上下文 theme font zoom send',
  'more-quick': '桌宠 下载 快捷 声音 提示音 pet download sound',
  voice: '语音 听写 识别 朗读 麦克风 长按 整理 降噪 声音 输入 voice TTS ASR',
  translation: '中文 英文 language translate',
  accounts: '登录 切换 账号 account',
  'client-defaults': '权限 审批 模型 强度 model',
  notifications: '任务 飞书 消息 通知 推送 notification',
  pairing: '连接 扫码 配对码 二维码 QR',
  updates: '安卓 手机 升级 更新 update',
  network: '端口 局域网 IPv6 地址 network',
  relay: '公网 远程 外网 中继 relay',
  transfer: '备份 恢复 导入 导出 backup'
};

export function installGettingStarted({ clients, choose, configure, navigate, openThreads, shares }) {
  let saved;
  try { saved = localStorage.getItem(storageKey); } catch {}
  let step = ['1', '2'].includes(saved) ? Number(saved) : 0;
  const rejected = new Set();
  const welcome = byId('welcome-guide');
  const intro = byId('pairing-guide');
  const search = byId('start-filter');
  const results = byId('start-results');

  function remember(value) {
    saved = String(value);
    try { localStorage.setItem(storageKey, saved); } catch {}
  }
  function restorePicker() {
    const choose = byId('choose-clients');
    if (!welcome.contains(choose)) return;
    choose.classList.remove('primary');
    byId('notice').after(choose);
  }
  function dismiss() {
    remember('done');
    restorePicker();
    intro.hidden = welcome.hidden = true;
    render();
  }
  function showStep(index) {
    step = index;
    remember(step);
    restorePicker();
    welcome.hidden = true;
    render();
    const heading = document.querySelector('[data-start-step="' + step + '"] h3');
    heading.focus({ preventScroll: true });
    byId('config-start').scrollIntoView({ block: 'start' });
  }
  function renderChoices() {
    const rows = byId('start-recommendations');
    rows.replaceChildren();
    for (const [key, value, title, detail] of recommendations) {
      const control = byId('config-' + key);
      const locked = isSettingLocked(key) || control.disabled;
      const matches = control.value === value;
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = key;
      input.disabled = locked || matches;
      input.checked = matches || !locked && !rejected.has(key);
      input.onchange = () => input.checked ? rejected.delete(key) : rejected.add(key);
      const name = document.createElement('span');
      name.textContent = t(title);
      const info = document.createElement('small');
      info.textContent = t(detail);
      name.append(info);
      const status = document.createElement('small');
      status.textContent = locked ? t('已锁定') : matches ? t('已使用') : '';
      label.append(input, name, status);
      rows.append(label);
    }
  }
  function applyChoices() {
    let changed = false;
    for (const [key, value] of recommendations) {
      const control = byId('config-' + key);
      const input = byId('start-recommendations').querySelector('input[value="' + key + '"]');
      if (!input.checked || input.disabled || control.disabled || isSettingLocked(key) || control.value === value) continue;
      control.value = value;
      control.dispatchEvent(new Event('change', { bubbles: true }));
      changed = true;
    }
    byId('start-saved').textContent = t(changed ? '已应用选中的推荐设置。' : '保留了当前设置。');
  }
  function render() {
    const done = saved === 'done';
    byId('start-wizard').hidden = done;
    byId('start-replay').hidden = !done;
    if (done) return;
    const selected = clients();
    if (!selected.length) step = 0;
    byId('start-selected').textContent = selected.join('、') || t('尚未选择客户端');
    byId('start-clients').classList.toggle('primary', !selected.length);
    for (const [i, marker] of document.querySelectorAll('.start-progress li').entries()) {
      marker.toggleAttribute('data-done', i < step);
      if (i === step) marker.setAttribute('aria-current', 'step');
      else marker.removeAttribute('aria-current');
    }
    for (const pane of document.querySelectorAll('[data-start-step]')) pane.hidden = Number(pane.dataset.startStep) !== step;
    if (step === 1) renderChoices();
    byId('start-prev').hidden = step === 0;
    byId('start-next').disabled = step === 0 && !selected.length;
    byId('start-next').textContent = t(['下一步', '应用并继续', '选择会话'][step]);
    byId('start-skip').textContent = t(step === 2 ? '完成引导' : '跳过引导');
  }
  function filter() {
    const query = search.value.trim().toLowerCase();
    results.hidden = !query;
    byId('start-home').hidden = Boolean(query);
    results.replaceChildren();
    if (!query) return;
    function result(title, extra, open) {
      if (!(title + ' ' + extra).toLowerCase().includes(query)) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = title;
      button.onclick = () => {
        search.value = '';
        filter();
        open();
      };
      results.append(button);
    }
    result(t('管理客户端'), '选择客户端 client', choose);
    result(t('我的分享'), '链接 暂停 终止 share', shares);
    for (const link of byId('config-nav').querySelectorAll('a')) {
      if (link.hidden && !link.hasAttribute('data-admin')) continue;
      const key = link.hash.slice('#config-'.length);
      const title = link.textContent.trim() + (link.hidden ? ' · ' + t('管理解锁') : '');
      result(title, keywords[key] || '', () => navigate(link.hash.slice(1)));
    }
    if (!results.childElementCount) results.textContent = t('没有找到设置，试试更短的关键词。');
  }
  search.oninput = filter;
  search.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) results.querySelector('button')?.click();
  };
  for (const button of document.querySelectorAll('[data-start-target]')) {
    button.onclick = () => navigate('config-' + button.dataset.startTarget);
  }
  byId('start-shares').onclick = shares;
  byId('start-clients').onclick = choose;
  byId('start-prev').onclick = () => showStep(step - 1);
  byId('start-next').onclick = () => {
    if (step === 2) {
      dismiss();
      openThreads();
    } else {
      if (step === 1) applyChoices();
      showStep(step + 1);
    }
  };
  byId('start-skip').onclick = byId('welcome-skip').onclick = byId('pairing-guide-skip').onclick = dismiss;
  byId('start-replay').querySelector('button').onclick = () => {
    rejected.clear();
    byId('start-saved').textContent = '';
    showStep(0);
  };
  byId('welcome-start').onclick = () => configure('#config-start');
  byId('pairing-guide-next').onclick = () => {
    const relay = !byId('pairing-relay-pane').hidden;
    intro.querySelector('strong').textContent = t('连接这台电脑');
    byId('pairing-guide-text').textContent = t(relay
      ? '同一 Wi-Fi 下，扫描电脑上的本地二维码即可，无需账号。不同网络请先在电脑启用中继，再扫公网二维码或登录同一账号。'
      : '手机与电脑连同一个 Wi-Fi，输入电脑端显示的配对码，或扫描本地二维码。');
    const scan = byId('pairing-guide-next');
    scan.textContent = t('扫码连接');
    scan.classList.add('primary');
    scan.setAttribute('aria-haspopup', 'dialog');
    scan.onclick = () => byId(relay ? 'relay-scan-open' : 'pair-scan-open').click();
  };
  return {
    offerPairing(fresh) { intro.hidden = !fresh || Boolean(saved); },
    connected(fresh) {
      intro.hidden = true;
      welcome.hidden = !fresh || saved === 'done' || clients().length > 0;
      const choose = byId('choose-clients');
      if (!welcome.hidden) {
        choose.classList.add('primary');
        welcome.querySelector('.start-actions').prepend(choose);
      } else restorePicker();
      render();
    },
    refresh() {
      if (clients().length) {
        welcome.hidden = true;
        restorePicker();
      }
      if (!byId('configuration').hidden) {
        render();
        if (search.value) filter();
      }
    }
  };
}
