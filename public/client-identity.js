const logos = new Map([
  ['codex', 'codex.png'], ['chatgpt', 'chatgpt.png'], ['antigravity', 'antigravity.svg'],
  ['kimi', 'kimi.png'], ['doubao', 'doubao.png'], ['workbuddy', 'workbuddy.svg'],
  ['claude-code', 'claude-code.png'], ['deepseek-harness', 'deepseek.svg'], ['opencode', 'opencode.png']
]);

export function clientMark(entry) {
  const { id, client, label } = entry;
  const brand = ['instant', 'work'].includes(id) ? 'chatgpt' : logos.has(client) ? client :
    [...logos.keys()].find(key => id === key || id.startsWith(key + '-'));
  const mark = document.createElement('span');
  mark.className = 'client-mark';
  mark.dataset.brand = brand || 'other';
  mark.setAttribute('aria-hidden', 'true');
  mark.title = label || id;
  const src = logos.get(brand);
  const fallback = () => { mark.textContent = Array.from(label || id)[0].toUpperCase(); };
  if (src) {
    const img = document.createElement('img');
    img.alt = '';
    img.onerror = fallback;
    img.src = new URL('./client-icons/' + src, import.meta.url).href;
    mark.append(img);
  } else fallback();
  return mark;
}

export function clientTabs(entries, active, select) {
  const bar = document.createElement('div');
  bar.className = 'client-tabs';
  bar.setAttribute('role', 'tablist');
  bar.setAttribute('aria-label', '切换客户端');
  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.client = entry.id;
    button.dataset.noUiI18n = '';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(entry.id === active));
    button.tabIndex = entry.id === active ? 0 : -1;
    const label = document.createElement('span');
    const name = entry.label || entry.id;
    label.textContent = entry.accountLabel && !name.includes(entry.accountLabel) ? name + ' · ' + entry.accountLabel : name;
    button.title = label.textContent;
    button.append(clientMark(entry), label);
    button.onclick = async () => {
      if (entry.id === active || bar.hasAttribute('aria-busy') || !bar.isConnected) return;
      bar.setAttribute('aria-busy', 'true');
      try { await select(entry.id); }
      finally { bar.removeAttribute('aria-busy'); }
    };
    bar.append(button);
  }
  bar.onkeydown = event => {
    const buttons = [...bar.children];
    const index = buttons.indexOf(event.target);
    if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
      (index + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length;
    buttons[next].focus();
  };
  const selected = bar.querySelector('[aria-selected=true]') || bar.firstElementChild;
  if (selected) {
    selected.tabIndex = 0;
    requestAnimationFrame(() => {
      if (bar.isConnected) bar.scrollLeft = selected.offsetLeft - (bar.clientWidth - selected.offsetWidth) / 2;
    });
  }
  return bar;
}
