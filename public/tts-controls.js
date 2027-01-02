import { icon, iconButton } from './icons.js';
import { element } from './message.js';

const statusLabels = { playing: '正在朗读', paused: '已暂停', queued: '待朗读', played: '已读完', skipped: '已跳过' };

function labelButton(button, glyph, label) {
  button.replaceChildren(icon(glyph));
  button.title = label;
  button.setAttribute('aria-label', label);
}

function textButton(className) {
  const button = element('button', '', className);
  button.type = 'button';
  return button;
}

export function installTtsControls({ player, claim, locate, openList }) {
  const bar = element('div', '', 'tts-bar');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', '回复朗读');
  const toggle = iconButton('pause', '暂停朗读', 'icon-button tts-toggle');
  const target = textButton('tts-target');
  target.setAttribute('aria-label', '定位当前朗读');
  const caption = element('span', '', 'tts-caption');
  const excerpt = element('span', '', 'tts-excerpt');
  excerpt.setAttribute('data-no-ui-i18n', '');
  target.append(caption, excerpt);
  const locateButton = iconButton('locate', '定位当前回复');
  locateButton.classList.add('tts-locate');
  locateButton.append(element('span', '原文'));
  const list = textButton('tts-open-list');
  list.setAttribute('aria-haspopup', 'dialog');
  list.setAttribute('aria-label', '朗读列表');
  const count = element('span');
  list.append(icon('playlist'), element('span', '列表'), count);
  const remove = iconButton('close', '移除当前朗读');
  bar.append(toggle, target, locateButton, list, remove);
  bar.hidden = true;
  document.querySelector('.topbar').append(bar);

  function play(id) {
    claim();
    player.playFrom(id);
  }
  function togglePlaying() {
    if (player.isPaused()) { claim(); player.resume(); }
    else player.pause();
  }
  toggle.onclick = togglePlaying;
  remove.onclick = () => player.skipActive();
  const current = items => items.find(item => item.id === player.activeId());
  target.onclick = locateButton.onclick = () => {
    const item = current(player.playlist());
    if (item) locate(item.origin);
  };
  function sync() {
    const items = player.playlist();
    const item = current(items);
    bar.hidden = !item;
    if (!item) { excerpt.textContent = target.title = ''; return; }
    const paused = item.status === 'paused';
    labelButton(toggle, paused ? 'play' : 'pause', paused ? '继续朗读' : '暂停朗读');
    caption.textContent = statusLabels[item.status];
    excerpt.textContent = item.preview;
    target.title = item.origin.title + ' · ' + item.preview;
    count.textContent = String(items.length);
  }
  player.subscribe(sync);

  list.onclick = () => openList(content => {
    const dialog = content.closest('dialog');
    const summary = element('div', '', 'subtext tts-list-summary');
    const clear = textButton('action-button tts-clear-list');
    clear.textContent = '清空列表';
    clear.onclick = () => player.stop();
    dialog.querySelector('#sheet-close').before(clear);
    const rows = element('ol', '', 'tts-list');
    content.append(summary, rows);
    function render() {
      const items = player.playlist();
      const active = player.activeId();
      const pos = items.findIndex(item => item.id === active);
      summary.textContent = !items.length ? '点击 AI 回复旁的朗读按钮即可加入列表。' :
        pos < 0 ? '点击任意回复，从该条开始朗读。' : '第 ' + (pos + 1) + ' / ' + items.length + ' 条 · 点击任意回复切换';
      clear.hidden = !items.length;
      const focused = rows.contains(document.activeElement) ? document.activeElement : null;
      const rowIndex = focused?.closest('li')?.value;
      const control = focused?.className;
      const fragment = document.createDocumentFragment();
      items.forEach((item, i) => {
        const row = element('li', '', 'tts-row');
        row.value = i + 1;
        const selected = item.id === active;
        if (selected) row.setAttribute('aria-current', 'true');
        const playing = item.status === 'playing';
        const button = textButton('tts-track');
        button.title = playing ? '暂停朗读' : selected ? '继续朗读' : '从这里开始朗读';
        const detail = element('span', '', 'tts-track-detail');
        const title = element('span', item.origin.title, 'tts-track-title');
        title.setAttribute('data-no-ui-i18n', '');
        const snippet = element('span', item.preview, 'tts-track-text');
        snippet.setAttribute('data-no-ui-i18n', '');
        detail.append(element('span', statusLabels[item.status]), title);
        button.append(icon(playing ? 'pause' : 'play'), detail, snippet);
        button.onclick = () => playing ? player.pause() : play(item.id);
        const jump = iconButton('locate', '定位第 ' + (i + 1) + ' 条回复', 'icon-button tts-jump');
        jump.onclick = () => { dialog.close(); locate(item.origin); };
        const discard = iconButton('trash', '移除第 ' + (i + 1) + ' 条朗读', 'icon-button tts-discard');
        discard.onclick = () => player.remove(item.id);
        row.append(button, jump, discard);
        fragment.append(row);
      });
      rows.replaceChildren(fragment);
      if (rowIndex) {
        const row = rows.children[Math.min(rowIndex, items.length) - 1];
        Array.from(row?.children ?? []).find(b => b.className === control)?.focus({ preventScroll: true });
      }
    }
    render();
    rows.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    const unsubscribe = player.subscribe(render);
    return () => { unsubscribe(); clear.remove(); rows.replaceChildren(); };
  });
  return () => list.click();
}
