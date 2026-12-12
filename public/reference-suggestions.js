import { element } from './message.js';
import { referenceIcon } from './icons.js';

const types = { plugin: '插件', skill: '技能', command: '桌面斜杠命令' };
const triggerPattern = /(^|[\s\p{Script=Han}([{"'，、。；：！？（【「『《])([@＠$＄])([\p{L}\p{M}\p{N}_.:+\- \t]*)$/u;

function tokenAtCaret(input) {
  const end = input.selectionStart;
  if (end !== input.selectionEnd) return null;
  const before = input.value.slice(0, end);
  const command = end === input.value.length && /^[/／]([^/／\r\n]{0,100})$/u.exec(before);
  if (command) return { kind: 'command', start: 0, end, query: command[1] };
  const match = triggerPattern.exec(before);
  if (!match) return null;
  const [, boundary, marker, query] = match;
  const kind = marker === '@' || marker === '＠' ? 'plugin' : 'skill';
  if (kind === 'skill' && /^\s*(?:\p{Nd}+(?:[.,]\p{Nd}*)?|\.\p{Nd}+)\s*$/u.test(query)) return null;
  return { kind, start: match.index + boundary.length, end, query };
}

const searchText = text => text.normalize('NFKC').toLowerCase();

export function filterReferences(entries, kind, query) {
  const terms = searchText(query).trim().split(/\s+/).filter(Boolean);
  const choices = entries.filter(entry => !kind || entry.kind === kind);
  if (!terms.length) return choices;
  return choices.map(entry => {
    const names = [entry.label, entry.name].map(name => searchText(name ?? ''));
    const searchable = searchText([entry.label, entry.name, entry.description, entry.source].join(' '));
    const exact = terms.join(' ');
    const score = names.some(name => name === exact) ? 0 : names.some(name => name.startsWith(exact)) ? 1
      : terms.every(term => names.some(name => name.includes(term))) ? 2 : terms.every(term => searchable.includes(term)) ? 3 : -1;
    return { entry, score };
  }).filter(match => match.score >= 0).sort((a, b) => a.score - b.score).map(match => match.entry);
}

export function installReferenceSuggestions({ input, popup, getThread, readCatalog, onChoose, readCommands, onCommand, getPageScale = () => 1 }) {
  const heading = popup.querySelector('.reference-popover-heading');
  const status = popup.querySelector('[role=status]');
  const list = popup.querySelector('[role=listbox]');
  let session;
  let dismissed;
  let composing = false;
  let commandTimer;
  let commandRead = Promise.resolve();

  function fit() {
    if (popup.hidden) return;
    const top = popup.parentElement.getBoundingClientRect().top;
    const viewportTop = window.visualViewport?.offsetTop ?? 0;
    popup.style.setProperty('--reference-available', Math.max(0, Math.floor((top - viewportTop) / getPageScale() - 12)) + 'px');
  }

  function close() {
    clearTimeout(commandTimer);
    session = undefined;
    popup.hidden = true;
    input.removeAttribute('aria-activedescendant');
  }

  function highlight(index, scroll = false) {
    session.active = index;
    for (const [position, row] of [...list.children].entries()) row.setAttribute('aria-selected', position === index);
    const row = list.children[index];
    if (row) {
      input.setAttribute('aria-activedescendant', row.id);
      if (scroll) row.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  function choose(index) {
    const entry = session?.options[index];
    const token = tokenAtCaret(input);
    if (!entry || session.thread !== getThread() || !token || token.start !== session.token.start ||
      token.kind !== session.token.kind || token.query !== session.token.query) return;
    const { thread, key } = session;
    close();
    if (token.kind === 'command') {
      dismissed = key;
      void onCommand(thread, token.query, entry, input.value);
      return;
    }
    input.setRangeText('', token.start, token.end, 'end');
    onChoose(entry);
    input.focus({ preventScroll: true });
  }

  function render() {
    const { token, thread, entries, error } = session;
    const label = types[token.kind];
    heading.textContent = label;
    list.setAttribute('aria-label', label);
    const command = token.kind === 'command';
    session.options = command ? entries ?? [] : entries ? filterReferences(entries, token.kind, token.query) : [];
    list.hidden = !session.options.length;
    list.replaceChildren();
    for (const [index, entry] of session.options.entries()) {
      const row = element('div', '', 'reference-popover-option');
      row.id = 'reference-option-' + index;
      row.setAttribute('role', 'option');
      const detail = element('span', '', 'reference-popover-detail');
      detail.append(element('strong', command ? entry.name : entry.label));
      const secondary = command ? entry.detail : entry.source;
      if (secondary) detail.append(element('small', secondary));
      if (!command) row.append(referenceIcon(entry, thread));
      row.append(detail);
      row.addEventListener('click', () => choose(index));
      list.append(row);
    }
    status.hidden = Boolean(session.options.length);
    status.textContent = error || (!entries ? '正在读取…'
      : token.query.trim() ? '没有匹配的' + label : '没有可用的' + label);
    highlight(0);
    list.scrollTop = 0;
    fit();
  }

  function loadCommands(pending) {
    clearTimeout(commandTimer);
    const token = pending.token;
    const current = () => session === pending && session.token === token;
    commandTimer = setTimeout(() => {
      commandRead = commandRead.then(async () => {
        if (!current()) return;
        try {
          const entries = await readCommands(pending.thread, token.query);
          if (current()) pending.entries = entries;
        } catch (error) {
          if (current()) pending.error = error.message;
        }
        if (current()) render();
      });
    }, 160);
  }

  function refresh() {
    if (!input.value) dismissed = undefined;
    if (composing || document.activeElement !== input) return;
    const thread = getThread();
    const token = thread && tokenAtCaret(input);
    if (!token || token.kind === 'command' && !readCommands) {
      dismissed = undefined;
      close();
      return;
    }
    const key = [thread, token.kind, token.start, token.kind === 'command' ? token.query : ''].join(':');
    if (key === dismissed) return;
    dismissed = undefined;
    if (session?.key === key) {
      if (session.token.query === token.query) return;
      session.token = token;
      render();
      return;
    }
    const next = { key, thread, token };
    session = next;
    popup.hidden = false;
    render();
    if (token.kind === 'command') {
      loadCommands(next);
      return;
    }
    void readCatalog(thread).then(entries => {
      if (session !== next) return;
      next.entries = entries;
      render();
    }).catch(() => {
      if (session !== next) return;
      next.error = '读取失败，请重新输入触发符。';
      render();
    });
  }

  input.addEventListener('input', refresh);
  input.addEventListener('focus', refresh);
  input.addEventListener('blur', close);
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; refresh(); });
  document.addEventListener('selectionchange', refresh);
  popup.addEventListener('mousedown', event => event.preventDefault());
  new ResizeObserver(fit).observe(popup.parentElement);
  window.addEventListener('resize', fit);
  window.visualViewport?.addEventListener('resize', fit);
  input.addEventListener('keydown', event => {
    if (!session || composing || event.isComposing || event.keyCode === 229 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    const { active, options, key } = session;
    if (event.key === 'Escape') {
      event.preventDefault();
      dismissed = key;
      close();
    } else if (event.key === 'Enter' || event.key === 'Tab' && options.length) {
      event.preventDefault();
      if (options.length) choose(active);
      else {
        dismissed = key;
        close();
      }
    } else if (options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      highlight((active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length, true);
    }
  });
  return { close };
}
