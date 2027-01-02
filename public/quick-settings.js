import { icon, iconButton } from './icons.js';
import { t } from './i18n.js';
import { lockControls, settingLock, settingsPlatform } from './setting-controls.js';

const defaults = ['quick-theme-group', 'quick-send-behavior-group', 'quick-voice-focus',
  'quick-tts-list', 'quick-downloads', 'quick-remote'];

// Mirrored in the settings pages even when a shortcut is not pinned.
const inPreferences = new Set([
  'quick-theme-group', 'quick-send-behavior-group', 'quick-show-voice',
  'quick-voice-trigger-group', 'quick-voice-delivery-group', 'quick-voice-layout-group', 'quick-voice-polish-group',
  'quick-voice-focus', 'quick-auto-speak', 'quick-tts-list',
  'quick-show-context', 'quick-show-token-summary', 'quick-show-quota', 'quick-show-relay-badge'
]);

function node(tag, text, style) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (style) el.className = style;
  if (tag === 'button') el.type = 'button';
  return el;
}

function addSettingLocks(id, group, row) {
  const key = id === 'quick-lang-group' ? 'ui-lang' : id.slice('quick-'.length).replace(/-group$/, '');
  const name = row.querySelector(':scope > span').textContent;
  const controls = group.querySelectorAll('input, fieldset, button:not(fieldset button)');
  group.classList.add('setting-with-lock');
  row.after(settingLock(key, name, ...controls));

  // The full settings page can have a separate select or checkbox for the same value.
  const mirror = document.getElementById('config-' + key);
  const label = mirror?.closest('label');
  if (label && (inPreferences.has(id) || key === 'ui-lang' || key === 'translate-enabled')) {
    const wrap = node('div', '', 'setting-with-lock');
    label.before(wrap);
    wrap.append(label, settingLock(key, name, mirror));
    if (key === 'translate-enabled') lockControls(key, document.getElementById('config-translate-display'));
  }
}

// Keep each live control and its existing event handlers. Hiding the wrapper
// leaves capability checks (e.g. remote control, dictation) in charge of the row.
function collectSettings(section) {
  const entries = new Map();
  const rows = section.querySelectorAll(':scope > .settings-quick-row, :scope > .settings-quick-toggle, ' +
    ':scope > .settings-menu-item, :scope > .settings-quick-actions > .settings-menu-item');
  for (const row of rows) {
    if (row.id === 'quick-translate-display-row') continue;
    const id = row.matches('button') ? row.id : row.querySelector('.quick-segmented[id], input[id], fieldset[id]')?.id;
    if (!id) continue;
    const group = node('div');
    group.dataset.quickSetting = id;
    const extra = row.nextElementSibling;
    group.append(row);
    if (extra?.matches('#quick-translate-display-row, .quick-pet-size-presets')) group.append(extra);
    if (!row.matches('button')) addSettingLocks(id, group, row);
    entries.set(id, { group, row });
  }
  const actions = section.querySelector('.settings-quick-actions');
  if (actions && !actions.childElementCount) actions.remove();
  return entries;
}

export function installQuickSettings() {
  const section = document.getElementById('quick-theme-group')?.closest('.settings-menu-section');
  const heading = section?.querySelector('.settings-menu-heading');
  if (!heading || section.querySelector('#quick-customize')) return;
  // Android can also install this menu on an older desktop page.
  if (!document.querySelector('link[href="/quick-settings.css"]')) {
    const css = node('link');
    css.rel = 'stylesheet';
    css.href = '/quick-settings.css';
    document.head.append(css);
  }

  const key = 'morai:quick-settings:v1:' + settingsPlatform;
  const entries = collectSettings(section);
  const initial = defaults.filter(id => entries.has(id));
  let chosen = initial;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) {
      const known = [...new Set(saved.filter(id => entries.has(id)))];
      if (known.length || !saved.length) chosen = known;
    }
  } catch {}

  const toggle = node('button');
  toggle.id = 'quick-show-all';
  toggle.setAttribute('aria-controls', 'quick-settings-items');
  const edit = node('button');
  edit.id = 'quick-customize';
  edit.setAttribute('aria-haspopup', 'dialog');
  edit.append(icon('edit'), node('span', '自定义'));
  heading.classList.add('quick-settings-heading');
  heading.replaceChildren(node('span', '常用设置'), toggle, edit);
  const list = node('div');
  list.id = 'quick-settings-items';
  const empty = node('p', '点「自定义」添加常用设置。', 'quick-settings-empty');
  section.append(list, empty);

  function render(expanded) {
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.textContent = expanded ? '收起' : '展开全部';
    const order = new Set([...chosen, ...entries.keys()]);
    for (const id of order) {
      const { group } = entries.get(id);
      group.hidden = !expanded && !chosen.includes(id);
      list.append(group);
    }
    empty.hidden = expanded || chosen.some(id => !entries.get(id).row.hidden);
  }

  toggle.onclick = () => render(toggle.getAttribute('aria-expanded') !== 'true');
  edit.onclick = () => editSettings(entries, chosen, initial, draft => {
    const value = JSON.stringify(draft);
    localStorage.setItem(key, value);
    window.dispatchEvent(new CustomEvent('morai-quick-change', { detail: { key: key.slice(6), value } }));
    chosen = draft;
    render(false);
  });
  window.addEventListener('morai-preferences', () => {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      chosen = Array.isArray(saved) ? [...new Set(saved.filter(id => entries.has(id)))] : initial;
      if (list.isConnected && !document.querySelector('#config-more-quick [data-quick-setting]')) render(false);
    } catch {}
  });
  // Expanding the menu is temporary. Reopening it returns to favorites.
  const menu = section.closest('#settings-menu');
  document.getElementById('settings-trigger').addEventListener('click', () => {
    if (!menu.hidden) {
      if (toggle.getAttribute('aria-expanded') === 'true') render(false);
      empty.hidden = chosen.some(id => !entries.get(id).row.hidden);
      menu.scrollTop = 0;
    }
  });
  render(false);

  // Move the live rows only while viewing preferences. Keep associated presets
  // and capability-dependent visibility intact, even after a temporary expansion.
  const more = document.getElementById('config-more-quick');
  const moreLink = document.getElementById('config-nav-more-quick');
  function syncMoreVisibility() {
    const empty = !more.querySelector('[data-quick-setting] > :first-child:not([hidden])');
    if (more.hidden !== empty) more.hidden = empty;
    if (moreLink) moreLink.hidden = empty;
  }
  const visibility = new MutationObserver(syncMoreVisibility);
  return function showPreferences(open) {
    if (!more) return;
    visibility.disconnect();
    if (!open) {
      render(false);
      syncMoreVisibility();
      return;
    }
    for (const [id, { group }] of entries) {
      if (chosen.includes(id) || inPreferences.has(id)) continue;
      group.hidden = false;
      more.append(group);
    }
    syncMoreVisibility();
    visibility.observe(more, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
  };
}

function editSettings(entries, chosen, initial, save) {
  let draft = [...chosen];
  const dialog = node('dialog', '', 'quick-editor');
  dialog.setAttribute('aria-labelledby', 'quick-editor-title');
  const title = node('h2', '自定义常用设置');
  title.id = 'quick-editor-title';
  const header = node('div', '', 'sheet-header');
  const cancel = node('button', '取消');
  cancel.onclick = () => dialog.close();
  header.append(title, cancel);

  const body = node('div', '', 'quick-editor-body');
  const list = node('div');
  body.append(node('p', '勾选要显示的项目，使用箭头调整顺序。'), list);
  const footer = node('div', '', 'quick-editor-footer');
  const reset = node('button', '恢复默认');
  const clear = node('button', '清空选择');
  const submit = node('button', '保存', 'action-button primary');
  const error = node('p');
  error.role = 'alert';
  error.hidden = true;
  footer.append(reset, clear, submit);
  dialog.append(header, body, error, footer);

  function render() {
    const others = [...entries.keys()].filter(id => !draft.includes(id));
    const fragment = document.createDocumentFragment();
    const selected = node('h3', '已选项目');
    selected.append(node('span', String(draft.length)));
    fragment.append(selected);
    for (const [index, id] of draft.entries()) fragment.append(option(id, index));
    if (others.length) fragment.append(node('h3', '更多设置'));
    for (const id of others) fragment.append(option(id, -1));
    list.replaceChildren(fragment);
    clear.disabled = !draft.length;
  }

  function option(id, index) {
    const { row } = entries.get(id);
    const name = row.querySelector(':scope > span:not([data-icon])')?.textContent || id;
    const item = node('div', '', 'quick-editor-item');
    item.dataset.setting = id;
    const label = node('label');
    const box = node('input');
    box.type = 'checkbox';
    box.checked = index >= 0;
    box.onchange = () => {
      draft = box.checked ? [...draft, id] : draft.filter(key => key !== id);
      render();
      list.querySelector('[data-setting="' + id + '"] input').focus({ preventScroll: true });
    };
    label.append(box, node('span', name));
    if (row.hidden) label.append(node('small', '暂不可用'));
    item.append(label);
    if (index >= 0) {
      for (const step of [-1, 1]) {
        const next = index + step;
        const button = iconButton(step < 0 ? 'arrow-up' : 'arrow-down', t(step < 0 ? '上移' : '下移') + ' ' + name);
        button.disabled = next < 0 || next >= draft.length;
        button.onclick = () => {
          [draft[index], draft[next]] = [draft[next], draft[index]];
          render();
          const moved = list.querySelector('[data-setting="' + id + '"]');
          moved.querySelectorAll('button')[step < 0 ? 0 : 1].focus({ preventScroll: true });
          moved.scrollIntoView({ block: 'nearest' });
        };
        item.append(button);
      }
    }
    return item;
  }

  reset.onclick = () => { draft = [...initial]; render(); body.scrollTop = 0; };
  clear.onclick = () => { draft = []; render(); body.scrollTop = 0; };
  submit.onclick = () => {
    try { save(draft); }
    catch {
      error.textContent = '无法保存，请检查本地存储后重试。';
      error.hidden = false;
      return;
    }
    dialog.close();
  };
  dialog.addEventListener('click', event => {
    event.stopPropagation();
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  render();
  document.body.append(dialog);
  dialog.showModal();
}
