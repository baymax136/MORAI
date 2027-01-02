import { localizeError } from './error-text.js';
import { icon, iconButton } from './icons.js';
import { copyText, createMessage, element, formatStatus, renderMarkdown } from './message.js';
import { handoffButton } from './thread-handoff.js';
import { t } from './i18n.js';
import {
  getCachedTranslation,
  getTargetLang,
  getTranslationState,
  isScopeEnabled,
  needsTranslationClient,
  requestTranslation,
  subscribeTranslation
} from './translator.js';

// Stream snapshots contain fresh JSON objects, including the entire saved history.
// Compare data, not just IDs: old tools, attachments and queued prompts can still change.
function sameBlock(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameBlock(a[key], b[key]));
}

function reconcile(container, entries, views, create, update = (view, entry) => view.update(entry)) {
  // Remove missing entries first. Otherwise one missing prefix node causes
  // every remaining Markdown block to be detached and inserted again.
  const keys = new Set(entries.map(entry => entry.key));
  for (const [key, view] of views) {
    if (keys.has(key)) continue;
    view.dispose?.();
    view.node.remove();
    views.delete(key);
  }
  let position = container.firstChild;
  for (const entry of entries) {
    let view = views.get(entry.key);
    if (!view) {
      view = create(entry);
      views.set(entry.key, view);
    }
    update(view, entry);
    if (view.node !== position) container.insertBefore(view.node, position);
    position = view.node.nextSibling;
  }
}

function disclosure(label, glyph, kind) {
  const node = element('details', '', 'tool-card ' + kind);
  const heading = element('summary', '', 'tool-heading');
  const title = element('span', label, 'tool-title');
  const status = element('span', '', 'tool-status');
  const arrow = icon('chevron-right');
  arrow.classList.add('tool-chevron');
  heading.append(icon(glyph), title, status, arrow);
  const body = element('div', '', 'disclosure-body');
  node.append(heading, body);
  return { node, title, status, body };
}

function changeCounts(added, removed) {
  const counts = element('span', '', 'file-counts');
  if (added) counts.append(element('span', '+' + added, 'added'));
  if (removed) counts.append(element('span', '−' + removed, 'removed'));
  return counts;
}

function diffLines(pre, text) {
  pre.replaceChildren();
  for (const line of text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')) {
    const kind = /^\+\+\+ |^--- |^@@|^diff |^index /.test(line) ? 'header'
      : line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : 'context';
    pre.append(element('span', line || ' ', 'diff-line ' + kind));
  }
}

function pagedOutput(load, isDiff = false, onHandoff) {
  const node = element('div', '', 'paged-output');
  const actions = element('div', '', 'output-actions');
  const output = element('pre', '', isDiff ? 'diff-output' : 'terminal-text full-output');
  output.hidden = true;
  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  status.hidden = true;
  const more = element('button', '加载更多', 'action-button');
  more.type = 'button';
  more.hidden = true;
  let value = '';
  let next = 0;
  let busy = false;
  let requested = false;
  let retryRefresh = false;
  let refreshPending = false;
  const copy = iconButton('copy', '复制已加载内容');
  copy.disabled = true;
  copy.addEventListener('click', async () => {
    try {
      await copyText(value);
      copy.title = '已复制';
    } catch { copy.title = '复制失败'; }
  });
  actions.append(copy);
  const handoff = onHandoff && handoffButton([output], () => value,
    (text, hasSelection) => onHandoff(text, !hasSelection && next !== null));
  if (handoff) {
    handoff.disabled = true;
    actions.append(handoff);
  }
  if (isDiff) {
    const wrap = iconButton('wrap', '自动换行');
    wrap.setAttribute('aria-pressed', 'false');
    wrap.addEventListener('click', () => {
      output.dataset.wrap = output.dataset.wrap !== 'true';
      wrap.setAttribute('aria-pressed', output.dataset.wrap);
    });
    actions.prepend(wrap);
  }
  node.append(actions, output, status, more);

  async function read(refresh = false) {
    if (busy) {
      if (refresh) refreshPending = true;
      return;
    }
    if (next === null && !refresh) return;
    busy = true;
    requested = true;
    more.disabled = true;
    status.hidden = false;
    status.textContent = '正在加载…';
    try {
      const page = await load(refresh ? 0 : next);
      value = (refresh ? '' : value) + page.text;
      next = page.next;
      if (isDiff) diffLines(output, value);
      else output.textContent = value;
      output.hidden = !value;
      copy.disabled = !value;
      if (handoff) handoff.disabled = !value.trim();
      status.hidden = Boolean(value);
      status.textContent = '暂无输出';
      more.hidden = next === null;
      more.textContent = '加载更多';
      retryRefresh = false;
    } catch (error) {
      retryRefresh = refresh;
      status.textContent = localizeError(error, '加载内容失败，请重试。');
      more.hidden = false;
      more.textContent = '重试';
    } finally {
      busy = false;
      more.disabled = false;
      if (refreshPending) {
        refreshPending = false;
        void read(true);
      }
    }
  }
  more.addEventListener('click', () => void read(retryRefresh));
  return { node, open() { if (!requested) void read(); }, refresh() { if (requested && value.length <= 24_000) void read(true); } };
}

function toolCard(entry, request) {
  const command = entry.kind === 'commandExecution';
  const card = disclosure('', command ? 'terminal' : 'checklist', 'execution-card');
  const preview = element('span', '', 'tool-preview');
  const labels = element('span', '', 'tool-labels');
  card.title.replaceWith(labels);
  labels.append(card.title, preview);
  const description = element('p', '', 'execution-description');
  const agents = element('ul', '', 'agent-results');
  const media = element('div', '', 'tool-media');
  const output = pagedOutput(offset => request(entry.id, { offset }));
  card.body.append(description, agents, media, output.node);
  let timer;
  function watchOutput() {
    clearTimeout(timer);
    if (!command || !card.node.open || !card.node.isConnected || lastStatus !== 'inProgress') return;
    timer = setTimeout(() => {
      if (card.node.closest('.tool-stack')?.open) output.refresh();
      watchOutput();
    }, 1200);
  }
  card.node.addEventListener('toggle', () => {
    if (card.node.open && !output.node.hidden) output.open();
    watchOutput();
  });
  let signature;
  let lastStatus;
  let mediaSignature;
  return {
    node: card.node,
    dispose() { clearTimeout(timer); },
    update(next) {
      const changed = JSON.stringify(next);
      if (signature === changed) return;
      signature = changed;
      card.title.textContent = next.label || (command ? '运行命令' : '工具');
      card.title.title = card.title.textContent;
      preview.textContent = next.summary || '';
      preview.hidden = !preview.textContent;
      card.status.textContent = formatStatus(next.status);
      card.status.dataset.status = next.status ?? '';
      const duration = next.duration != null ? (next.duration / 1000).toFixed(1) + ' 秒' : '';
      const exit = next.exitCode != null ? '退出码 ' + next.exitCode : '';
      description.textContent = [command ? next.text : next.source, next.summary, duration, exit, next.model, next.effort,
        next.truncated ? '输出过长，仅保留末尾部分。' : '']
        .filter(Boolean).join('\n');
      description.hidden = !description.textContent;
      agents.replaceChildren(...(next.agents ?? []).map(agent =>
        element('li', [formatStatus(agent.status), agent.message].filter(Boolean).join(' · '))));
      agents.hidden = !agents.childElementCount;
      output.node.hidden = !next.hasDetail;
      if (lastStatus !== next.status) {
        lastStatus = next.status;
        if (card.node.open && next.hasDetail) output.refresh();
        watchOutput();
      }
      const newMedia = JSON.stringify(next.media ?? []);
      if (mediaSignature !== newMedia) {
        mediaSignature = newMedia;
        media.replaceChildren(...(next.media ?? []).map(file => {
          const player = element(file.type === 'image' ? 'img' : file.type);
          player.src = request.url(next.id, { media: file.index });
          if (file.type === 'image') {
            player.alt = '工具输出图片';
            player.loading = 'lazy';
          } else {
            player.controls = true;
            player.preload = 'none';
            if (file.type === 'video') player.playsInline = true;
          }
          return player;
        }));
        media.hidden = !media.childElementCount;
      }
    }
  };
}

function reasoningEntry() {
  const node = element('div', '', 'reasoning-entry');
  const header = element('div', '', 'reasoning-header');
  const label = element('div', '推理摘要', 'reasoning-label');
  const toggleBtn = element('button', '翻译', 'reasoning-translate-btn');
  toggleBtn.type = 'button';
  header.append(label, toggleBtn);
  const body = element('div', '', 'markdown');
  const translatedBox = element('div', '', 'reasoning-translated');
  translatedBox.hidden = true;
  const translatedLabel = element('div', '译文', 'message-translated-label');
  const translatedBody = element('div', '', 'markdown');
  translatedBox.append(translatedLabel, translatedBody);
  node.append(header, body, translatedBox);

  let text = '';
  let translatedText = '';
  let translatedForSource = '';
  let translatedForLang = '';
  let translating = false;
  let userOverride = null; // null | 'translated' | 'original'
  let timer = null;
  let retryTimer = null;
  let retryCount = 0;
  let seq = 0;
  let lastRenderSig = '';
  let everConnected = false;

  function shouldShowTranslated() {
    if (!text.trim()) return false;
    if (userOverride === 'original') return false;
    if (userOverride === 'translated') return true;
    return isScopeEnabled('reasoning');
  }

  function renderView() {
    if (node.isConnected) everConnected = true;
    const trState = getTranslationState();
    const targetLang = trState.effectiveTarget;
    const want = shouldShowTranslated();
    if (want && (!translatedText || translatedForSource !== text || translatedForLang !== targetLang)) {
      const cached = getCachedTranslation(text, 'reasoning', targetLang);
      if (cached !== null) {
        translatedText = cached;
        translatedForSource = text;
        translatedForLang = targetLang;
      }
    }
    const hasFresh = Boolean(translatedText && translatedForSource === text && translatedForLang === targetLang && translatedText !== text);
    const showing = want && hasFresh;

    toggleBtn.hidden = !text.trim();
    toggleBtn.disabled = translating;
    toggleBtn.setAttribute('aria-pressed', String(showing));
    toggleBtn.textContent = translating
      ? t('翻译中…')
      : showing
        ? t('查看原文')
        : t('翻译');

    const renderSig = showing
      ? `tr|${trState.display}|${targetLang}|${text}|${translatedText}`
      : `orig|${text}`;
    if (renderSig === lastRenderSig) return;
    lastRenderSig = renderSig;

    if (showing) {
      if (trState.display === 'bilingual') {
        renderMarkdown(body, text);
        translatedLabel.textContent = targetLang === 'en' ? 'Translation (EN)' : '译文（中文）';
        renderMarkdown(translatedBody, translatedText);
        translatedBox.hidden = false;
      } else {
        translatedBox.hidden = true;
        renderMarkdown(body, translatedText);
      }
    } else {
      translatedBox.hidden = true;
      renderMarkdown(body, text);
    }
  }

  function scheduleRetry(source, targetLang) {
    clearTimeout(retryTimer);
    if (retryCount >= 2) return;
    retryCount++;
    retryTimer = setTimeout(() => {
      if (node.isConnected && shouldShowTranslated() && text === source && getTargetLang() === targetLang) {
        void runTranslate();
      }
    }, 5_500);
  }

  async function runTranslate({ force = false } = {}) {
    if (!text.trim()) return;
    clearTimeout(retryTimer);
    const source = text;
    const targetLang = getTargetLang();
    if (!force && !needsTranslationClient(source, targetLang)) {
      translatedText = '';
      translatedForSource = source;
      translatedForLang = targetLang;
      renderView();
      return;
    }
    const cached = !force ? getCachedTranslation(source, 'reasoning', targetLang) : null;
    if (cached !== null) {
      translatedText = cached;
      translatedForSource = source;
      translatedForLang = targetLang;
      retryCount = 0;
      renderView();
      return;
    }
    const mySeq = ++seq;
    translating = true;
    renderView();
    try {
      const res = await requestTranslation(source, 'reasoning', { targetLang, force });
      if (mySeq !== seq || source !== text || targetLang !== getTargetLang()) return;
      if (res?.failed) {
        if (force) userOverride = null;
        else scheduleRetry(source, targetLang);
        return;
      }
      retryCount = 0;
      translatedText = res?.skipped ? '' : (res?.translated || '');
      translatedForSource = source;
      translatedForLang = targetLang;
    } catch {
      if (mySeq !== seq) return;
      if (force) userOverride = null;
      else scheduleRetry(source, targetLang);
    } finally {
      if (mySeq === seq) {
        translating = false;
        renderView();
      }
    }
  }

  function scheduleAutoTranslate(immediate = false) {
    clearTimeout(timer);
    if (!shouldShowTranslated() || !text.trim()) return;
    const targetLang = getTargetLang();
    if (translatedForSource === text && translatedForLang === targetLang) {
      renderView();
      return;
    }
    const cached = getCachedTranslation(text, 'reasoning', targetLang);
    if (cached !== null) {
      translatedText = cached;
      translatedForSource = text;
      translatedForLang = targetLang;
      retryCount = 0;
      renderView();
      return;
    }
    if (!needsTranslationClient(text, targetLang)) return;
    if (immediate) void runTranslate();
    else {
      timer = setTimeout(() => {
        if (node.isConnected && shouldShowTranslated()) void runTranslate();
      }, 850);
    }
  }

  toggleBtn.addEventListener('click', () => {
    if (translating) return;
    const targetLang = getTargetLang();
    const showing = shouldShowTranslated() && translatedText && translatedForSource === text && translatedForLang === targetLang;
    if (showing) {
      userOverride = 'original';
      renderView();
    } else {
      userOverride = 'translated';
      void runTranslate({ force: true });
    }
  });

  const unsubscribe = subscribeTranslation(() => {
    if (!node.isConnected) {
      if (everConnected) {
        clearTimeout(timer);
        clearTimeout(retryTimer);
        unsubscribe();
      }
      return;
    }
    everConnected = true;
    userOverride = null;
    retryCount = 0;
    renderView();
    if (shouldShowTranslated()) scheduleAutoTranslate(true);
  });

  return {
    node,
    dispose() {
      clearTimeout(timer);
      clearTimeout(retryTimer);
      unsubscribe();
    },
    update(next) {
      const nextText = String(next.text ?? '');
      if (text === nextText) return;
      const hadPrev = Boolean(text);
      text = nextText;
      retryCount = 0;
      renderView();
      scheduleAutoTranslate(!hadPrev);
    }
  };
}

function executionStack(request) {
  const card = disclosure('', 'terminal', 'tool-stack');
  const preview = element('span', '', 'tool-preview');
  const labels = element('span', '', 'tool-labels');
  card.title.replaceWith(labels);
  labels.append(card.title, preview);
  const views = new Map();
  let shownActiveAgent = false;
  let entries = [];
  function fill() {
    reconcile(card.body, entries, views, item => item.kind === 'reasoning' ? reasoningEntry() : toolCard(item, request));
  }
  card.node.addEventListener('toggle', () => { if (card.node.open && card.node.isConnected) fill(); });
  return {
    node: card.node,
    dispose() {
      for (const view of views.values()) view.dispose?.();
    },
    itemView(key) {
      if (entries.some(item => item.key === key)) {
        fill();
        return views.get(key);
      }
    },
    update(next) {
      entries = next.entries;
      const tools = next.entries.filter(item => item.kind !== 'reasoning');
      const hasReasoning = tools.length < next.entries.length;
      const running = tools.filter(item => item.status === 'inProgress').length;
      const failed = tools.filter(item => item.status === 'failed' || item.status === 'timedOut').length;
      card.title.textContent = hasReasoning
        ? (tools.length ? '执行过程 · ' + tools.length + ' 项工具调用' : '推理摘要')
        : (tools.length === 1 ? '工具调用' : '工具调用 · ' + tools.length + ' 项');
      card.status.textContent = [running ? running + ' 项进行中' : '', failed ? failed + ' 项失败' : ''].filter(Boolean).join(' · ');
      const titles = [...new Set(tools.map(tool => tool.label).filter(Boolean))];
      preview.textContent = titles.slice(0, 2).join('、');
      preview.hidden = !preview.textContent;
      // A collapsed tool group only needs its summary until expanded or searched.
      if (card.node.open) fill();
      if (!shownActiveAgent && tools.some(item => item.childActive)) {
        shownActiveAgent = true;
        card.node.open = true;
      }
    }
  };
}

function fileRow(file, request, onHandoff) {
  const card = disclosure('', 'file', 'diff-file');
  const edits = new Map();
  const empty = element('p', '此文件没有可显示的 diff。', 'subtext');
  return {
    node: card.node,
    update(next) {
      card.title.textContent = next.path;
      card.title.title = next.path;
      card.status.replaceChildren(changeCounts(next.added, next.removed));
      reconcile(card.body, next.edits, edits, edit => {
        const output = pagedOutput(offset => request(edit.id, { file: edit.index, offset }), true,
          onHandoff && ((text, partial) => onHandoff({ path: file.path, text, partial })));
        const show = () => { if (card.node.open) output.open(); };
        card.node.addEventListener('toggle', show);
        if (card.node.open) show();
        return { node: output.node, update() {} };
      });
      if (next.edits.length) empty.remove();
      else card.body.append(empty);
    }
  };
}

function fileCard(entry, request, onHandoff) {
  const card = disclosure('变更文件', 'edit', 'file-summary');
  const views = new Map();
  return {
    node: card.node,
    fileView(path) { return views.get(path); },
    update(next) {
      card.title.textContent = '变更文件 · ' + next.files.length + ' 个';
      card.status.replaceChildren(changeCounts(next.added, next.removed));
      reconcile(card.body, next.files, views, file => fileRow(file, request, onHandoff));
    }
  };
}

function textCard(item) {
  if (item.kind === 'event') {
    const node = element('p', '', 'turn-event');
    return {
      node,
      update(next) {
        node.textContent = next.text;
        node.dataset.status = next.status ?? '';
        node.dataset.variant = next.variant ?? '';
      }
    };
  }
  const card = disclosure('待办', 'checklist', 'todo-card');
  let signature;
  return {
    node: card.node,
    update(next) {
      const updated = JSON.stringify(next.steps);
      if (signature === updated) return;
      signature = updated;
      card.status.textContent = next.steps.filter(step => step.status === 'completed').length + '/' + next.steps.length;
      card.body.replaceChildren(...next.steps.map(step => {
        const row = element('div', '', 'setting-row');
        row.append(element('span', step.title), element('small', step.status === 'pending' ? '待处理' : formatStatus(step.status)));
        return row;
      }));
    }
  };
}

function turnBlocks(turn) {
  const blocks = [];
  const files = new Map();
  for (const item of turn.items) {
    const key = item.kind + ':' + item.id;
    if (item.kind === 'fileChange' && item.status === 'completed') {
      for (const change of item.changes) {
        if (!files.has(change.path)) files.set(change.path, { key: change.path, path: change.path, added: 0, removed: 0, edits: [] });
        const file = files.get(change.path);
        file.added += change.added;
        file.removed += change.removed;
        if (change.hasDiff) file.edits.push({ id: item.id, index: change.index, key: item.id + ':' + change.index });
      }
    } else if (item.kind === 'tool' && item.generatedImage) {
      blocks.push({ ...item, key, kind: 'generatedImage' });
    } else if (['reasoning', 'commandExecution', 'tool', 'fileChange'].includes(item.kind)) {
      const previous = blocks.at(-1);
      const entry = item.kind === 'fileChange' ? { ...item, kind: 'tool', label: '文件变更' } : item;
      if (previous?.kind === 'stack') previous.entries.push({ key, ...entry });
      else blocks.push({ key: 'stack:' + (previous?.key ?? 'start'), kind: 'stack', entries: [{ key, ...entry }] });
    } else {
      blocks.push({ key, ...item });
    }
  }
  if (files.size) {
    const list = [...files.values()];
    blocks.push({ key: 'files', kind: 'files', files: list,
      added: list.reduce((sum, file) => sum + file.added, 0), removed: list.reduce((sum, file) => sum + file.removed, 0) });
  }
  if ((turn.error || turn.status === 'failed') && !turn.items.some(item =>
    item.kind === 'event' && (turn.error ? item.text === turn.error : item.status === 'failed'))) {
    blocks.push({ key: 'turn-error', kind: 'event', status: 'failed', text: localizeError(turn.error, '这一轮执行失败，请重试。') });
  } else if (turn.status === 'interrupted' && turn.interruptionConfirmed) {
    blocks.push({ key: 'turn-status', kind: 'event', text: '这一轮已停止' });
  }
  return blocks;
}

function keywordPatterns(words) {
  return [...new Set(words.map(word => word.trim()).filter(Boolean))].map(word => new RegExp(
    word.split(/\s+/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'giu'));
}

function keywordOccurrences(node, patterns, countOnly = false) {
  const hasLayout = element => {
    if (countOnly) {
      if (!node.isConnected) return true;
      const closed = element.closest('details:not([open])');
      if (closed && !node.contains(closed)) return true;
    }
    return element.getClientRects().length > 0;
  };
  const bodies = [...node.querySelectorAll('.message-text, .message-translated-body, .reasoning-entry .markdown')];
  const occurrences = [];
  for (const body of bodies.length ? bodies : [node]) {
    if (!hasLayout(body)) continue;
    const groups = [];
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const parent = text.parentElement;
      if (!text.length || parent.closest('[hidden], button, .code-toolbar, .sr-only, .katex-mathml') || !hasLayout(parent)) continue;
      const block = parent.closest('p, li, pre, div, td, th, h1, h2, h3, h4, h5, h6, .code-line') ?? body;
      let group = groups.at(-1);
      if (!group || group.block !== block) {
        group = { block, text: '', nodes: [] };
        groups.push(group);
      }
      if (!countOnly) group.nodes.push({ text, offset: group.text.length });
      group.text += text.data;
    }
    for (const pattern of patterns) {
      const previous = occurrences.length;
      for (const group of groups) {
        let first = 0;
        for (const match of group.text.matchAll(pattern)) {
          if (countOnly) {
            occurrences.push(null);
            continue;
          }
          const pieces = [];
          const end = match.index + match[0].length;
          while (first < group.nodes.length && group.nodes[first].offset + group.nodes[first].text.length <= match.index) first++;
          for (let i = first; i < group.nodes.length && group.nodes[i].offset < end; i++) {
            const { text, offset } = group.nodes[i];
            pieces.push({ text, from: Math.max(0, match.index - offset), to: Math.min(text.length, end - offset) });
          }
          if (pieces.length) occurrences.push(pieces);
        }
      }
      if (occurrences.length > previous) break;
    }
  }
  return occurrences;
}

export function countTranscriptKeywords(node, words) {
  return keywordOccurrences(node, keywordPatterns(words), true).length;
}

export function highlightTranscriptKeywords(node, words) {
  const patterns = keywordPatterns(words);
  let hits = [];
  let active = -1;
  const clearMarks = () => {
    for (const mark of hits.flat()) {
      const parent = mark.parentNode;
      mark.replaceWith(...mark.childNodes);
      parent?.normalize();
    }
    hits = [];
  };
  const updateActive = () => hits.forEach((hit, index) => {
    for (const mark of hit) mark.classList.toggle('search-keyword-current', index === active);
  });
  const observer = new MutationObserver(paint);

  function paint() {
    observer.disconnect();
    clearMarks();
    const occurrences = keywordOccurrences(node, patterns);
    // Split from right to left so earlier offsets still address the original text nodes.
    for (const pieces of occurrences.reverse()) {
      const hit = [];
      for (const { text, from, to } of pieces.reverse()) {
        if (to < text.length) text.splitText(to);
        const word = from ? text.splitText(from) : text;
        const mark = element('mark', '', 'search-keyword-hit');
        word.replaceWith(mark);
        mark.append(word);
        hit.push(mark);
      }
      hits.push(hit.reverse());
    }
    hits.reverse();
    updateActive();
    observer.observe(node, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
  }

  if (patterns.length) paint();
  return {
    count: () => hits.length,
    select(index) {
      active = index;
      updateActive();
      return hits[index]?.[0];
    },
    clear() {
      observer.disconnect();
      clearMarks();
    }
  };
}

export function createTranscript(container, request, tts, onPromote, onHandoff, onCancelQueued) {
  const views = new Map();
  const viewport = container.closest('.viewport');
  let thread, frame, renderContext, resumeBatch, sizingFrame;
  const measured = new Map();
  function applySizing() {
    sizingFrame = undefined;
    if (document.querySelector('#sheet[data-opening]')) {
      sizingFrame = requestAnimationFrame(applySizing);
      return;
    }
    for (const [target, height] of measured) {
      if (!target.isConnected || !container.contains(target)) continue;
      target.style.containIntrinsicBlockSize = 'auto ' + height + 'px';
      target.style.contentVisibility = 'auto';
    }
    measured.clear();
  }
  let pending = [];

  // Keep the real height of each turn when WebView skips offscreen layout.
  // A batch can stop midway through a turn, so wait for its remaining blocks.
  const android = window.__moraiAndroid || window.Capacitor?.getPlatform?.() === 'android';
  const sizing = (android || window.matchMedia?.('(pointer: coarse)').matches) &&
    typeof ResizeObserver === 'function' && CSS.supports('contain-intrinsic-block-size: auto 1px')
    ? new ResizeObserver(entries => {
      const partial = pending.length && views.get(pending.at(-1).key)?.node;
      for (const { target, contentRect } of entries) {
        if (!target.isConnected) { sizing.unobserve(target); continue; }
        if (target === partial || !contentRect.height) continue;
        sizing.unobserve(target);
        // Changing containment inside the observer callback can resize
        // its parent turn again in the same pass and starve input.
        measured.set(target, contentRect.height);
        sizingFrame ??= requestAnimationFrame(applySizing);
      }
    }) : null;

  function updateBlock(view, block) {
    if (view.renderContext === renderContext && sameBlock(view.lastBlock, block)) return;
    view.update(block);
    view.lastBlock = block;
    view.renderContext = renderContext;
  }

  function createTurn() {
    const threadId = thread;
    const node = element('section', '', 'reply-turn');
    node.setAttribute('aria-label', '会话轮次');
    sizing?.observe(node);
    const blocks = new Map();
    const read = (id, query) => request(threadId, id, query);
    read.url = (id, query) => request.url(threadId, id, query);
    function createBlock(item) {
      if (item.kind === 'stack') return executionStack(read);
      if (item.kind === 'generatedImage') {
        const node = element('div', '', 'message markdown');
        const images = item.media.filter(file => file.type === 'image')
          .map(file => `![${t('生成图片')}](<${read.url(item.id, { media: file.index })}>)`);
        renderMarkdown(node, images.join('\n'));
        return { node, update() {} };
      }
      if (item.kind === 'files') return fileCard(item, read,
        onHandoff && (excerpt => onHandoff({ threadId, ...excerpt })));
      if (['event', 'todo-list'].includes(item.kind)) return textCard(item);
      const message = createMessage(item, offset => read(item.id, { offset }), threadId, tts, onPromote, onHandoff,
        request?.workspace?.(threadId), onCancelQueued);
      // A single live turn can contain hundreds of replies. Keeping only
      // turns contained still forces WebView to lay out that entire turn
      // when showModal changes focus and inertness across the page.
      if (sizing && item.kind === 'agentMessage') {
        sizing.observe(message.node);
        const dispose = message.dispose?.bind(message);
        message.dispose = () => { sizing.unobserve(message.node); dispose?.(); };
      }
      return message;
    }
    return {
      node,
      dispose() {
        sizing?.unobserve(node);
        for (const block of blocks.values()) block.dispose?.();
      },
      itemView(item) {
        const key = item.kind + ':' + item.id;
        const direct = blocks.get(key);
        if (direct) return direct;
        for (const view of blocks.values()) {
          const nested = view.itemView?.(key);
          if (nested) return nested;
        }
        return item.kind === 'fileChange' ? blocks.get('files') : undefined;
      },
      has: key => blocks.has(key),
      update(turn) { reconcile(node, turn.blocks, blocks, createBlock, updateBlock); },
      prepend(item) {
        const view = createBlock(item);
        blocks.set(item.key, view);
        updateBlock(view, item);
        node.prepend(view.node);
      }
    };
  }

  // Only the prefix above the visible messages is deferred. A stream update
  // replaces that prefix while keeping all mounted messages and controls live.
  function prependBatch(limit) {
    const deadline = limit === Infinity ? Infinity : performance.now() + (sizing ? 4 : 6);
    while (pending.length && limit-- > 0) {
      const row = pending.at(-1);
      let view = views.get(row.key);
      if (!view) {
        view = createTurn();
        views.set(row.key, view);
        container.prepend(view.node);
      }
      const block = row.blocks.pop();
      view.prepend(block);
      // Markdown rendering can use up the frame budget. Keep the adjacent
      // prompt with its reply, including when a saved turn replaces a draft.
      if (block.kind === 'agentMessage' && row.blocks.at(-1)?.kind === 'userMessage') {
        view.prepend(row.blocks.pop());
        limit--;
      }
      if (!row.blocks.length) pending.pop();
      if (performance.now() >= deadline) break;
    }
  }

  function continueRendering() {
    frame = undefined;
    if (!pending.length) return;
    // While a sheet is modal, don't measure and prepend hundreds of offscreen
    // messages behind it. Resume from exactly the same block after dismissal.
    const modal = document.querySelector('#sheet[open]');
    if (modal && sizing) {
      if (!resumeBatch) {
        resumeBatch = new AbortController();
        modal.addEventListener('close', () => {
          resumeBatch = undefined;
          if (pending.length && frame === undefined) frame = requestAnimationFrame(continueRendering);
        }, { once: true, signal: resumeBatch.signal });
      }
      return;
    }
    if (navigator.scheduling?.isInputPending?.() || document.querySelector('.topbar button:active, .quick-tools-row button:active, #sheet[data-opening]')) {
      frame = requestAnimationFrame(continueRendering);
      return;
    }
    const visible = viewport && container.getClientRects().length;
    const height = visible && viewport.scrollHeight;
    const top = visible && viewport.scrollTop;
    const pinned = visible && height - top - viewport.clientHeight < 3;
    prependBatch(sizing ? 12 : 32);
    if (visible) viewport.scrollTop = pinned ? viewport.scrollHeight : top + viewport.scrollHeight - height;
    if (pending.length) frame = requestAnimationFrame(continueRendering);
    else container.removeAttribute('aria-busy');
  }

  function cancel() {
    resumeBatch?.abort();
    resumeBatch = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    pending = [];
    container.removeAttribute('aria-busy');
  }

  return {
    mountedItemView(item) { return views.get(item.turnId)?.itemView(item); },
    itemView(item) {
      // Explicit search and reading-list jumps need their target synchronously.
      if (pending.length) {
        prependBatch(Infinity);
        cancel();
      }
      return views.get(item.turnId)?.itemView(item);
    },
    clear() {
      cancel();
      cancelAnimationFrame(sizingFrame);
      sizingFrame = undefined;
      measured.clear();
      for (const view of views.values()) view.dispose?.();
      views.clear();
      container.replaceChildren();
    },
    update(threadId, turns, items, { immediate = false } = {}) {
      if (thread !== threadId) this.clear();
      thread = threadId;
      // Dates, labels and speech availability also affect otherwise identical messages.
      renderContext = [new Date().toDateString(), document.documentElement.lang, tts?.isEnabled?.()].join('|');
      const rows = new Map(turns.map(turn => [turn.id, { ...turn, key: turn.id, items: [] }]));
      for (const item of items) rows.get(item.turnId)?.items.push(item);
      pending = [];
      const active = [];
      let reachedVisible = immediate;
      for (const turn of rows.values()) {
        if (!turn.items.length && !turn.error && turn.status !== 'failed') continue;
        const blocks = turnBlocks(turn);
        if (!reachedVisible) {
          const mounted = views.get(turn.key);
          let start = mounted ? blocks.findIndex(block => mounted.has(block.key)) : -1;
          if (start < 0) {
            if (blocks.length) pending.push({ key: turn.key, blocks });
            continue;
          }
          if (start && blocks[start - 1].kind === 'userMessage') start--;
          if (start) pending.push({ key: turn.key, blocks: blocks.splice(0, start) });
          reachedVisible = true;
        }
        active.push({ key: turn.key, blocks });
      }
      reconcile(container, active, views, createTurn);
      if (!active.length) prependBatch(4);
      if (!pending.length) cancel();
      else if (frame === undefined && !resumeBatch) {
        container.setAttribute('aria-busy', 'true');
        // Give the newest content a paint before adding older Markdown.
        frame = requestAnimationFrame(() => { frame = requestAnimationFrame(continueRendering); });
      }
    }
  };
}
