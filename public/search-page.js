import { element, formatTime } from './message.js';
import { icon } from './icons.js';
import { bodyTypes, searchTypes } from './search-model.js';

function button(text, action, className = 'action-button') {
  const node = element('button', text, className);
  node.type = 'button';
  node.onclick = action;
  return node;
}

export function previewText(hit, tag = 'span') {
  const line = element(tag, '', 'search-snippet');
  const text = hit.snippet || '';
  const word = hit.matchText || '';
  line.dataset.noUiI18n = '';
  if (!word) line.textContent = text;
  else {
    let from = 0;
    const lower = text.toLowerCase();
    const target = hit.matchOffset ?? lower.indexOf(word);
    for (let pos = lower.indexOf(word, from); pos >= 0; pos = lower.indexOf(word, from)) {
      line.append(text.slice(from, pos), element('mark', text.slice(pos, pos + word.length),
        pos === target ? 'search-keyword-hit search-preview-current' : 'search-keyword-hit'));
      from = pos + word.length;
    }
    line.append(text.slice(from));
  }
  return line;
}

export function resultCount(session) {
  const total = session.groups.reduce((count, group) => count + group.count, 0);
  return (session.scope === 'global' ? session.groups.length + ' 个会话 · ' : '') + total + ' 处命中';
}

export function renderSearchPage(container, session, { currentTitle, clientName, search, open, saveTypes }) {
  const root = element('div', '', 'search-page');
  const scope = element('div', '', 'thread-tabs');
  const field = element('form', '', 'search-row');
  const input = element('input');
  input.type = 'search';
  input.maxLength = 256;
  input.value = session.query;
  input.placeholder = '输入关键词';
  input.setAttribute('aria-label', '搜索消息');
  const submit = button('搜索', undefined, 'action-button primary');
  submit.type = 'submit';
  field.append(icon('search'), input, submit);
  const filters = element('div', '', 'search-filters');
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', '搜索内容');
  const stats = element('div', '', 'search-stats');
  stats.setAttribute('role', 'status');
  const list = element('div', '', 'search-results');
  const scopeInfo = element('span', '', 'subtext search-scope');
  root.append(scope, scopeInfo, field, filters, stats, list);
  container.replaceChildren(root);
  const choose = (label, name) => {
    const tab = button(label, () => {
      if (session.scope === name) return;
      session.scope = name;
      updateControls();
      schedule();
    }, '');
    tab.disabled = name === 'thread' && !currentTitle;
    scope.append(tab);
    return tab;
  };
  const localTab = choose('会话内搜索', 'thread');
  const globalTab = choose('全局搜索', 'global');
  const checks = new Map();
  for (const [name, label] of Object.entries(searchTypes)) {
    const option = button(label, () => {
      const selected = new Set(session.types);
      if (selected.has(name)) selected.delete(name);
      else selected.add(name);
      session.types = [...selected];
      updateFilters();
    });
    filters.append(option);
    checks.set(name, option);
  }
  const toggle = button('', () => {
    session.types = session.types.length === checks.size ? [...bodyTypes] : [...checks.keys()];
    updateFilters();
  }, 'action-button search-toggle-all');
  filters.append(toggle);
  function updateFilters() {
    if (session.types.length) saveTypes(session.types);
    updateControls();
    schedule();
  }
  function updateControls() {
    const local = session.scope === 'thread';
    if (local && session.groups.some(group => group.hits.length < group.count)) {
      stats.append(' · 单条消息最多速览 100 处，打开后可逐处查看');
    }
    localTab.setAttribute('aria-selected', local);
    globalTab.setAttribute('aria-selected', !local);
    scopeInfo.textContent = local ? currentTitle : clientName + ' · 全部会话';
    for (const [name, option] of checks) option.setAttribute('aria-pressed', session.types.includes(name));
    toggle.textContent = session.types.length === checks.size ? '仅正文' : '全选';
  }
  function render() {
    list.replaceChildren();
    const info = session.unsupported ? '此客户端暂不支持全局搜索，请使用会话内搜索。' :
      resultCount(session) + (session.unreadable ? ' · ' + session.unreadable + ' 条记录未能读取' : '') +
      (session.scope === 'global' && session.unavailable?.length ? ' · 未搜索 ' + session.unavailable.join('、') : '');
    stats.textContent = info;
    if (!session.groups.length && !session.unsupported) {
      list.append(element('p', '没有匹配的消息，可以更换关键词或调整筛选。', 'subtext'));
    }
    const local = session.scope === 'thread';
    const length = local ? session.groups[0]?.hits.length || 0 : session.groups.length;
    let rendered = 0;
    function more() {
      list.querySelector('.search-more')?.remove();
      const end = Math.min(length, rendered + 30);
      while (rendered < end) {
        const index = local ? 0 : rendered;
        const group = session.groups[index];
        const block = element('section', '', 'search-group');
        if (!local) {
          const head = element('div', '', 'search-group-head');
          const title = element('strong', group.title || '未命名会话');
          title.dataset.noUiI18n = '';
          head.append(title, element('small', group.count + ' 处'));
          block.append(head);
          const location = [group.agentLabel, group.workspace].filter(Boolean).join(' · ');
          if (location) block.append(element('small', location, 'search-workspace'));
        }
        for (const hit of local ? [group.hits[rendered]] : group.hits) {
          const jump = button('', () => {
            session.scroll = list.scrollTop;
            session.shown = rendered;
            open(session, index, hit);
          }, 'search-preview');
          const label = [searchTypes[hit.category], hit.matchTime && formatTime(hit.matchTime, true)].filter(Boolean).join(' · ');
          if (label) jump.append(element('small', label));
          jump.append(previewText(hit));
          block.append(jump);
        }
        if (!local && group.count > group.hits.length) {
          block.append(element('small', '速览最近 ' + group.hits.length + ' 处，打开会话可逐条查看', 'search-workspace'));
        }
        list.append(block);
        rendered++;
      }
      if (rendered < length) list.append(button('显示更多结果', more, 'action-button search-more'));
    }
    do { more(); } while (rendered < Math.min(session.shown || 0, length));
    list.scrollTop = session.scroll || 0;
  }
  let timer, controller;
  function cancel() {
    clearTimeout(timer);
    controller?.abort();
  }
  function schedule(delay = 0) {
    cancel();
    session.query = input.value;
    session.groups = undefined;
    session.scroll = session.shown = 0;
    list.replaceChildren();
    if (!input.value.trim() || !session.types.length) {
      stats.textContent = !session.types.length ? '请至少选择一种搜索内容' : '输入关键词后查看结果和前后文';
      return;
    }
    stats.textContent = '正在搜索…';
    controller = new AbortController();
    const { signal } = controller;
    timer = setTimeout(async () => {
      try {
        const result = await search(session, signal);
        if (signal.aborted) return;
        Object.assign(session, result);
        render();
      } catch (error) {
        if (!signal.aborted) stats.textContent = error.message || '搜索失败，请重试。';
      }
    }, delay);
  }
  input.oninput = event => { if (!event.isComposing) schedule(320); };
  input.oncompositionend = () => schedule(320);
  field.onsubmit = event => { event.preventDefault(); input.blur(); schedule(); };
  updateControls();
  if (session.groups) render();
  else schedule();
  if (!session.query) input.focus();
  return cancel;
}
