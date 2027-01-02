import { zoomableImage } from './preview-zoom.js';
import { Marked } from '/vendor/marked.js';
import DOMPurify from '/vendor/dompurify.js';
import { icon, iconButton, referenceIcon } from './icons.js';
import { mathExtensions, renderFormulas } from './markdown-math.js';
import { handoffButton, handoffSourceLink } from './thread-handoff.js';
import { t } from './i18n.js';
import { localWebAddresses, parseLocalWebAddress, parseWorkspaceLink, temporaryFilePath, workspaceLinkRelative } from './workspace-link.js';
import {
  getCachedTranslation,
  getTargetLang,
  getTranslationState,
  isScopeEnabled,
  needsTranslationClient,
  requestTranslation,
  subscribeTranslation
} from './translator.js';

const cjkStrongExtension = {
  name: 'cjkStrong',
  level: 'inline',
  start(src) {
    return src.indexOf('**');
  },
  tokenizer(src) {
    if (src.startsWith('***')) return;
    const match = /^\*\*(?=\S)([^\n*]+?(?:\*(?!\*)[^\n*]+?)*)(?<=\S)\*\*(?!\*)/.exec(src);
    if (!match) return;
    const inner = match[1];
    // Fix CommonMark flanking delimiter edge cases with CJK / full-width punctuation.
    if (!/(?:^[\p{P}\p{S}]|[\p{P}\p{S}]$)/u.test(inner)) return;
    return {
      type: 'strong',
      raw: match[0],
      text: inner,
      tokens: this.lexer.inlineTokens(inner)
    };
  }
};

const citationPrefix = /:codex-file-citation\{|\ue200visualize\ue202/;
const fileCitation = /:codex-file-citation\{\s*(?:[\w-]+="[^"\n]*"\s+)*?path="([^"\n]+)"(?:\s+[\w-]+="[^"\n]*")*\s*\}|\ue200visualize\ue202([^\ue200\ue201\n]+)\ue201/g;
const fileCitationExtension = {
  name: 'codexFileCitation', level: 'inline',
  start(src) { return src.search(citationPrefix); },
  tokenizer(src) {
    // Keep Markdown punctuation in filenames literal until the same pass
    // that handles already-rendered desktop messages.
    if (!src.startsWith(':codex-file-citation{') && !src.startsWith('\ue200visualize\ue202')) return;
    const match = src.matchAll(fileCitation).next().value;
    if (match?.index === 0) return { type: 'text', raw: match[0], text: match[0] };
  }
};
const markdown = new Marked({ breaks: true, extensions: [...mathExtensions, cjkStrongExtension, fileCitationExtension] });
// Keep native paths out of src, including while the sanitized fragment is adopted.
const workspaceImages = new WeakMap();
DOMPurify.addHook('beforeSanitizeAttributes', node => {
  if (node.nodeName === 'IMG') {
    const src = node.getAttribute('src')?.trim();
    if (!src || /^(?:\/api\/|https?:\/\/|data:image\/)/i.test(src)) return;
    node.removeAttribute('src');
    const link = parseWorkspaceLink(src, { fileReference: true });
    if (link && /\.(?:png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(link.path)) workspaceImages.set(node, link);
    return;
  }
  if (node.nodeName !== 'A') return;
  node.removeAttribute('data-morai-workspace-link');
  const href = node.getAttribute('href');
  // A bare localhost link otherwise looks like a custom URL scheme.
  if (/^localhost:\d/i.test(href) && parseLocalWebAddress(href)) node.setAttribute('href', 'http://' + href);
  const fileReference = node.hasAttribute('data-file-reference');
  const link = parseWorkspaceLink(href, { fileReference });
  if (link?.explicit) {
    node.setAttribute('data-morai-workspace-link', href);
    node.setAttribute('href', '#');
  } else if (fileReference) {
    node.removeAttribute('href');
  }
});
let highlighter;
const extraGrammars = new Set(['powershell', 'dockerfile', 'dos', 'dart', 'gradle', 'latex', 'properties', 'protobuf', 'scala']);

export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // The local HTTP page can still copy during a button click.
    }
  }
  const buffer = element('textarea', '', 'copy-buffer');
  const focused = document.activeElement;
  buffer.value = text;
  buffer.readOnly = true;
  (focused?.closest('dialog') ?? document.body).append(buffer);
  buffer.focus({ preventScroll: true });
  buffer.select();
  const copied = document.execCommand('copy');
  buffer.remove();
  focused?.focus({ preventScroll: true });
  if (!copied) throw new Error('复制失败');
}

function copyButton(readText) {
  const button = iconButton('copy', '复制');
  let timer;
  button.addEventListener('click', async () => {
    clearTimeout(timer);
    let result;
    try {
      await copyText(readText());
      result = '已复制';
      button.replaceChildren(icon('check'));
    } catch {
      result = '复制失败';
    }
    button.title = result;
    button.setAttribute('aria-label', result);
    timer = setTimeout(() => {
      button.replaceChildren(icon('copy'));
      button.title = '复制';
      button.setAttribute('aria-label', '复制');
    }, 1450);
  });
  return button;
}

function codeBlock(pre, previous) {
  const original = pre.firstElementChild;
  const source = (original?.textContent ?? pre.textContent).replace(/\n$/, '');
  const language = original?.className?.match(/(?:^|\s)language-([\w+-]+)/)?.[1];
  return renderCodeBlock(pre, { source, language, previous });
}

// File previews use raw source so that HTML, Markdown fences and the final newline stay intact.
export function renderCodeBlock(pre, { source, language, previous, file = false, wrap = false }) {
  const block = element('div', '', 'code-block');
  const toolbar = element('div', '', 'code-toolbar');
  const actions = element('div', '', 'code-actions');
  const label = element('span', language || '纯文本');
  // A file can contain hundreds of thousands of short lines. Keep those previews as one text node.
  const plain = file && source.split('\n', 5001).length > 5000;
  pre.dataset.numbered = previous?.dataset.numbered ?? String(!plain);
  pre.dataset.wrap = previous?.dataset.wrap ?? String(wrap);
  for (const [flag, glyph, on, off] of [
    ['numbered', 'number', '显示行号', '隐藏行号'],
    ['wrap', 'wrap', '开启自动换行', '关闭自动换行']
  ]) {
    if (plain && flag === 'numbered') continue;
    const enabled = pre.dataset[flag] === 'true';
    const button = iconButton(glyph, enabled ? off : on);
    button.setAttribute('aria-pressed', enabled);
    button.addEventListener('click', () => {
      const pressed = pre.dataset[flag] !== 'true';
      pre.dataset[flag] = pressed;
      button.setAttribute('aria-pressed', pressed);
      button.setAttribute('aria-label', pressed ? off : on);
      button.title = pressed ? off : on;
    });
    actions.append(button);
  }
  actions.append(copyButton(() => source));
  toolbar.append(label, actions);
  const code = plain ? element('code', source) : setCodeLines(pre, source);
  if (plain) pre.replaceChildren(code);
  pre.replaceWith(block);
  block.append(toolbar, pre);
  if (previous) {
    const scroll = previous.scrollLeft;
    queueMicrotask(() => { pre.scrollLeft = scroll; });
  }
  if (language && !plain && (!file || source.length <= 128 * 1024)) {
    highlighter ??= import('/vendor/highlight.js').then(module => module.default);
    return highlighter.then(async engine => {
      const syntax = /^(?:ps1|pwsh|ps)$/i.test(language) ? 'powershell' : language.toLowerCase();
      if (!engine.getLanguage(syntax) && extraGrammars.has(syntax)) {
        const grammar = await import('/vendor/highlight-' + syntax + '.js');
        if (!engine.getLanguage(syntax)) engine.registerLanguage(syntax, grammar.default);
      }
      const grammar = engine.getLanguage(syntax);
      if (!code.isConnected || !grammar) return;
      if (file) label.textContent = grammar.name || language;
      const value = engine.highlight(source, { language: syntax, ignoreIllegals: true }).value;
      const tokens = DOMPurify.sanitize(value, { RETURN_DOM_FRAGMENT: true, ALLOWED_TAGS: ['span'], ALLOWED_ATTR: ['class'] });
      let line = 0;
      function colorize(node, classes = '') {
        if (node.nodeType === Node.TEXT_NODE) {
          const parts = node.textContent.split('\n');
          for (const [index, part] of parts.entries()) {
            if (index) line++;
            if (part) code.children[line]?.append(classes ? element('span', part, classes) : document.createTextNode(part));
          }
        } else {
          const next = [classes, node.className].filter(Boolean).join(' ');
          node.childNodes.forEach(child => colorize(child, next));
        }
      }
      for (const row of code.children) row.replaceChildren();
      colorize(tokens);
    }).catch(() => {});
  }
}

function setCodeLines(pre, source) {
  const code = element('code');
  code.append(...source.split('\n').map(line => element('span', line, 'code-line')));
  pre.replaceChildren(code);
  return code;
}

export function renderMarkdown(container, text, workspace) {
  return renderMessageMarkup(container, markdown.parse(text), workspace);
}

function renderFileCitations(fragment) {
  // A copied citation can already contain a link to the relay page. Only its
  // visible local path identifies the file, never the enclosing page URL.
  for (const anchor of fragment.querySelectorAll('a')) {
    if (/(?::codex-file-citation\{[^{}\n]*\bpath=|\ue200visualize\ue202\{[^\ue201\n]*"path"\s*:\s*)"$/.test(anchor.previousSibling?.nodeValue) &&
        anchor.nextSibling?.nodeValue?.startsWith('"') && !anchor.closest('pre,code')) {
      anchor.replaceWith(anchor.dataset.moraiWorkspaceLink || anchor.textContent);
    }
  }
  fragment.normalize();
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (citationPrefix.test(node.data) && !node.parentElement?.closest('a,pre,code,[data-morai-math]')) texts.push(node);
  }
  for (const node of texts) {
    const parts = [];
    let start = 0;
    for (const match of node.data.matchAll(fileCitation)) {
      let path = match[1];
      if (match[2]) {
        try { path = JSON.parse(match[2])?.path; } catch { continue; }
        if (typeof path !== 'string') continue;
      }
      const raw = /^\[(.+)\]\(.*\)$/.exec(path)?.[1] ?? path;
      const link = parseWorkspaceLink(raw, { fileReference: true });
      if (!link || match[2] && !/\.html?$/i.test(link.path)) continue;
      const anchor = element('a', link.path.split('/').at(-1));
      anchor.href = '#';
      anchor.dataset.moraiWorkspaceLink = raw;
      anchor.title = link.path;
      parts.push(node.data.slice(start, match.index), anchor);
      start = match.index + match[0].length;
    }
    if (parts.length) node.replaceWith(...parts, node.data.slice(start));
  }
}

function sanitizeMessageMarkup(markup, options) {
  const fragment = DOMPurify.sanitize(markup, {
    RETURN_DOM_FRAGMENT: true,
    ALLOW_DATA_ATTR: false,
    ADD_URI_SAFE_ATTR: ['data-morai-workspace-link'],
    ALLOWED_TAGS: [
      'p', 'br', 'hr', 'strong', 'em', 'del', 'blockquote', 'ol', 'ul', 'li',
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code', 'a', 'span',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
      'img', 'figure', 'figcaption', 'sup', 'sub', 'input'
    ],
    ALLOWED_ATTR: [
      'href', 'title', 'class', 'start', 'data-morai-math', 'data-morai-workspace-link',
      'src', 'alt', 'width', 'height', 'align', 'colspan', 'rowspan',
      'type', 'checked', 'disabled'
    ],
    ...options
  });
  for (const node of fragment.querySelectorAll('[class]:not(code)')) node.removeAttribute('class');
  if (citationPrefix.test(markup)) renderFileCitations(fragment);
  return fragment;
}

function markdownSearchContent(text, markup) {
  const content = element('div', '', 'message-text');
  content.append(sanitizeMessageMarkup(markup ?? markdown.parse(text), { FORBID_TAGS: ['img', 'input'] }));
  for (const pre of content.querySelectorAll('pre')) {
    const source = (pre.firstElementChild?.textContent ?? pre.textContent).replace(/\n$/, '');
    setCodeLines(pre, source);
  }
  return content;
}

export function transcriptSearchContent(item, text) {
  const wrapper = element('div');
  if (['agentMessage', 'reasoning', 'plan'].includes(item.kind)) {
    const reasoning = item.kind === 'reasoning';
    const original = markdownSearchContent(text, text === item.text ? item.html : undefined);
    const translated = isScopeEnabled(reasoning ? 'reasoning' : 'replies') &&
      getCachedTranslation(text, reasoning ? 'reasoning' : 'reply');
    if (translated && translated !== text) {
      if (getTranslationState().display === 'bilingual') wrapper.append(original);
      wrapper.append(markdownSearchContent(translated));
    } else wrapper.append(original);
  } else if (item.kind === 'userMessage') {
    const body = element('div', '', 'message-text');
    renderUserText(body, text, item.questionReplies);
    wrapper.append(body);
    for (const details of body.querySelectorAll('details:not([open])')) {
      for (const child of details.children) if (child.tagName !== 'SUMMARY') child.hidden = true;
    }
  } else {
    const fields = item.kind === 'event' ? [text] : [item.label, item.summary];
    for (const field of fields.filter(Boolean)) wrapper.append(element('div', field));
  }
  return wrapper;
}

// Direct Android connections may load this module alongside an older desktop UI.
function directWorkspace(threadId) {
  if (!window.moraiFileSaver || !threadId) return;
  const params = new URL(location.href).searchParams;
  if (params.get('mode') === 'chatgpt' || params.get('thread') !== threadId) return;
  const agent = params.get('agent');
  const base = agent && agent !== 'codex' ? '/api/agents/' + encodeURIComponent(agent) : '/api';
  return { base: base + '/threads/' + encodeURIComponent(threadId) };
}

async function workspaceImageUrl(link, workspace) {
  if (!workspace?.base) return '';
  let path = link.relative ? link.path : workspaceLinkRelative(link, workspace.cwd);
  if (!path && temporaryFilePath(link.path)) path = link.path;
  if (!path && !workspace.cwd) {
    workspace.rootRequest ??= fetch(workspace.base + '/files', { cache: 'no-store' })
      .then(response => response.ok ? response.json() : null).then(list => list?.root);
    path = workspaceLinkRelative(link, await workspace.rootRequest);
  }
  return path ? workspace.base + '/file?' + new URLSearchParams({ path }) : '';
}

function previewImage(image, name, source = image.currentSrc || image.src) {
  if (!source) return;
  const dialog = element('dialog', '', 'reply-image-preview');
  const close = iconButton('close', t('关闭'));
  const full = element('img');
  full.alt = image.alt;
  dialog.setAttribute('aria-label', image.alt || t('查看原图'));
  const save = element('a', '下载图片', 'reply-image-save');
  save.download = name || '图片.png';
  // A relay image acquires its local blob URL asynchronously. Never navigate
  // the WebView to the host's attachment endpoint while it is loading.
  save.hidden = true;
  save.addEventListener('click', async event => {
    event.stopPropagation();
    if (!window.moraiFileSaver) return;
    event.preventDefault();
    try {
      const { downloadWorkspaceFile } = await import('./workspace-files.js?v=file-access-1');
      const response = await fetch(save.href);
      if (!response.ok) throw Error();
      await downloadWorkspaceFile(save.href, save.download, message => {
        save.textContent = message || '下载图片';
      }, await response.blob());
    } catch { save.textContent = '保存失败，点此重试'; }
  });
  const controller = new AbortController();
  dialog.append(close, save);
  zoomableImage(dialog, full, controller.signal);
  full.addEventListener('load', () => {
    save.href = full.currentSrc || full.src;
    save.hidden = false;
  }, { signal: controller.signal });
  full.addEventListener('error', () => {
    save.hidden = true;
    full.replaceWith(element('span', t('图片无法加载：{name}', { name: full.alt || name || t('图片') }), 'reply-image-error'));
  }, { signal: controller.signal });
  full.src = source;
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    controller.abort();
    dialog.remove();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

function renderReplyImage(source, workspace) {
  const local = workspaceImages.get(source);
  const src = source.getAttribute('src')?.trim() || '';
  const remote = /^https?:\/\//i.test(src);
  const img = element('img', '', 'markdown-image');
  img.alt = source.alt || local?.path.split('/').at(-1) || t('图片');
  img.loading = 'lazy';
  img.decoding = 'async';
  const nested = source.closest('a');
  const wrapper = nested ? img : element(remote ? 'a' : 'button', '', 'markdown-image-link');
  if (!nested) {
    if (remote) {
      wrapper.href = src;
      wrapper.target = '_blank';
      wrapper.rel = 'noopener noreferrer';
    } else {
      wrapper.type = 'button';
      wrapper.addEventListener('click', async () => {
        if (local && workspace?.openFile) {
          const url = await workspaceImageUrl(local, workspace).catch(() => '');
          if (url) return workspace.openFile(new URL(url, location.href).searchParams.get('path'));
        }
        previewImage(img, local?.path.split('/').at(-1));
      });
    }
    wrapper.title = t('查看原图');
    wrapper.append(img);
  }
  source.replaceWith(wrapper);
  function unavailable() {
    const fallback = element('span', t('图片无法加载：{name}', { name: img.alt }), 'reply-image-error');
    if (remote) img.replaceWith(fallback);
    else wrapper.replaceWith(fallback);
  }
  img.addEventListener('error', unavailable, { once: true });
  if (local) {
    void workspaceImageUrl(local, workspace).then(url => {
      if (url) img.src = url;
      else unavailable();
    }, unavailable);
  } else if (remote || /^(?:\/api\/|data:image\/)/i.test(src)) {
    img.src = src;
  } else unavailable();
}

function localWebActions(project) {
  const group = element('span', '', 'local-web-actions');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'localhost:' + project.port + project.path + project.hash);
  for (const [action, label] of [['open', '打开网页'], ['share', '公网分享']]) {
    const button = element('button', t(label));
    button.type = 'button';
    button.onclick = () => button.dispatchEvent(new CustomEvent('morai:local-web', {
      bubbles: true, detail: { action, project }
    }));
    group.append(button);
  }
  return group;
}

function decorateLocalWebLinks(fragment) {
  // Use the actual href of named links. Marked can include Chinese punctuation
  // in an auto-link, so split it off only when the text matches the href.
  for (const anchor of fragment.querySelectorAll('a[href]')) {
    if (anchor.closest('pre,[data-morai-math]') || anchor.hasAttribute('data-morai-workspace-link')) continue;
    const href = anchor.getAttribute('href');
    const label = anchor.textContent;
    const match = localWebAddresses(label).next().value;
    if (match?.index === 0 && match.raw !== label && !anchor.childElementCount &&
        (href === label || href === encodeURI(label))) {
      anchor.textContent = match.raw;
      anchor.href = match.raw;
      anchor.after(localWebActions(match.project), label.slice(match.raw.length));
      continue;
    }
    const project = parseLocalWebAddress(href);
    if (project) anchor.after(localWebActions(project));
  }
  // Leave source text, syntax highlighting and the code copy action intact.
  for (const block of fragment.querySelectorAll('pre,code')) {
    if (block.parentElement?.closest('a,pre,code,[data-morai-math]')) continue;
    const targets = new Map();
    for (const { project } of localWebAddresses(block.textContent)) {
      targets.set('localhost:' + project.port + project.path + project.hash, project);
    }
    const actions = [];
    for (const project of targets.values()) {
      const group = localWebActions(project);
      if (targets.size > 1) group.classList.add('show-address');
      actions.push(group);
    }
    if (actions.length) block.after(...actions);
  }
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.data.includes(':') && !node.parentElement?.closest('a,pre,code,.local-web-actions,[data-morai-math]')) nodes.push(node);
  }
  for (const node of nodes) {
    let start = 0;
    const parts = [];
    for (const { index, raw, project } of localWebAddresses(node.data)) {
      const end = index + raw.length;
      parts.push(node.data.slice(start, end), localWebActions(project));
      start = end;
    }
    if (parts.length) node.replaceWith(...parts, node.data.slice(start));
  }
}

export function renderMessageMarkup(container, markup, workspace) {
  const previous = [...container.querySelectorAll('.code-block pre')];
  const fragment = sanitizeMessageMarkup(markup);
  for (const input of fragment.querySelectorAll('input')) {
    if (input.getAttribute('type')?.toLowerCase() !== 'checkbox') {
      input.remove();
    } else {
      input.disabled = true;
      input.className = 'task-checkbox';
    }
  }
  if (workspace?.cwd) {
    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.parentElement?.closest('a,pre,button,textarea,[data-morai-math]')) texts.push(node);
    }
    for (const node of texts) {
      const pattern = /(?:[a-z]:[\\/]|\/)[^\s<>"'`|，。；：！？（）【】()]+/gi;
      const parts = [];
      let start = 0;
      const matches = node.parentElement?.matches('code') ? [Object.assign([node.data], { index: 0 })] : node.data.matchAll(pattern);
      for (const match of matches) {
        const raw = match[0].replace(/[.,;]+$/, '');
        const path = parseWorkspaceLink(raw, { fileReference: true });
        if (!path || path.relative || !temporaryFilePath(path.path) && !workspaceLinkRelative(path, workspace.cwd) &&
            path.path.toLowerCase() !== workspace.cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()) continue;
        const anchor = element('a', raw);
        anchor.href = '#';
        anchor.dataset.moraiWorkspaceLink = raw;
        parts.push(node.data.slice(start, match.index), anchor);
        start = match.index + raw.length;
      }
      if (parts.length) node.replaceWith(...parts, node.data.slice(start));
    }
  }
  for (const anchor of fragment.querySelectorAll('a[href]')) {
    if (anchor.hasAttribute('data-morai-workspace-link')) continue;
    anchor.target = '_blank';
    anchor.rel = 'noreferrer noopener';
  }
  for (const img of fragment.querySelectorAll('img')) renderReplyImage(img, workspace);
  if (container.closest('.agentMessage') && /localhost:|127\.0\.0\.1:|0\.0\.0\.0:|\[::1\]:/i.test(markup)) {
    decorateLocalWebLinks(fragment);
  }
  const code = [...fragment.querySelectorAll('pre')].map((pre, index) => codeBlock(pre, previous[index]));
  for (const table of fragment.querySelectorAll('table')) {
    for (const cell of table.querySelectorAll('th[align], td[align]')) {
      const align = cell.getAttribute('align')?.toLowerCase();
      if (['left', 'center', 'right'].includes(align)) {
        cell.style.textAlign = align;
      }
    }
    const wrap = element('div', '', 'table-wrap');
    table.replaceWith(wrap);
    wrap.append(table);
    queueMicrotask(() => {
      if (wrap.isConnected && wrap.scrollWidth > wrap.clientWidth) wrap.dataset.wide = 'true';
    });
  }
  const formulas = renderFormulas(fragment);
  container.replaceChildren(fragment);
  return Promise.all([...code, formulas]);
}

export function formatTime(value, includeDate = false) {
  if (!Number.isFinite(value) || value < 1) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
  if (!includeDate || date.toDateString() === new Date().toDateString()) return time;
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }).format(date) + ' ' + time;
}

export function formatStatus(status) {
  return ({
    inProgress: '进行中', pending: '等待中', completed: '已完成', failed: '失败',
    declined: '已拒绝', interrupted: '已中断', timedOut: '超时', running: '运行中',
    pendingInit: '等待启动', shutdown: '已停止', notFound: '不可用', errored: '失败'
  })[status] ?? '';
}

const handoffSpace = '(?:\\s|&#x20;|&#32;|&nbsp;)*';
const handoffTag = name => '\\\\*(?:<|&lt;|&#60;|&#x3c;)' +
  (name.startsWith('/') ? '\\\\*' + name : name) + '\\\\*(?:>|&gt;|&#62;|&#x3e;)';
const handoffStart = new RegExp('^' + handoffSpace + [
  handoffTag('realtime_delegation'),
  handoffTag('source') + 'transcript_tail_flush' + handoffTag('/source'),
  handoffTag('input') + '[\\s\\S]*?' + handoffTag('/input'),
  handoffTag('transcript_delta')
].join(handoffSpace));
const handoffEnd = new RegExp(handoffTag('/transcript_delta') + handoffSpace + handoffTag('/realtime_delegation'));

function formatInlineNotification(raw) {
  const match = /^\s*<notification\b([^>]*)>([\s\S]*?)<\/notification>\s*$/i.exec(String(raw || ''));
  if (!match) return null;
  const attrs = {};
  for (const attr of match[1].matchAll(/([a-zA-Z0-9_:-]+)\s*=\s*"([^"]*)"/g)) attrs[attr[1]] = attr[2];
  const inner = match[2]
    .replace(/<output-file\b[^>]*>[\s\S]*?<\/output-file>/gi, '')
    .replace(/<output-file\b[^>]*\/>/gi, '');
  let title = '';
  let wallTime = '';
  const body = [];
  for (const line of inner.split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
    if (/^Title\s*:/i.test(line)) title = line.replace(/^Title\s*:\s*/i, '').trim();
    else if (/^Severity\s*:/i.test(line) || /^Read the output file to retrieve the result\s*:/i.test(line)) continue;
    else if (/^Wall\s*time\s*:/i.test(line)) {
      const m = /([\d.]+)\s*s(?:ec(?:ond)?s?)?/i.exec(line);
      if (m) {
        const sec = Number(m[1]);
        if (Number.isFinite(sec)) {
          wallTime = sec < 60
            ? `${sec < 10 ? sec.toFixed(1) : Math.round(sec)} 秒`
            : `${Math.floor(sec / 60)} 分 ${Math.round(sec % 60)} 秒`.replace(/ 0 秒$/, '钟');
        }
      }
    } else body.push(line);
  }
  const type = String(attrs.type || '').toLowerCase();
  const lowerTitle = title.toLowerCase();
  const prefix = type.includes('completed') || lowerTitle.includes('completed') ? '后台任务已完成'
    : type.includes('timed_out') || type.includes('timeout') || lowerTitle.includes('timed') ? '后台任务超时'
      : type.includes('killed') || type.includes('stopped') || lowerTitle.includes('killed') ? '后台任务已停止'
        : type.includes('lost') || lowerTitle.includes('lost') ? '后台任务已断开'
          : type.includes('failed') || type.includes('error') || lowerTitle.includes('failed') ? '后台任务失败'
            : '后台通知';
  let summary = body.join(' · ')
    .replace(/\s+(?:completed|failed|timed out|was stopped by user|was stopped)\.?$/i, '')
    .trim();
  if (!summary && title && !/^Background process\b/i.test(title)) summary = title;
  return [prefix, summary].filter(Boolean).join(' · ') + (wallTime ? `（${wallTime}）` : '');
}

function renderUserText(container, text, replies) {
  if (replies?.length) {
    container.classList.remove('has-voice-handoff');
    const list = element('dl', '', 'question-replies');
    for (const { question, answer } of replies) {
      const pair = element('div');
      pair.append(element('dt', question), element('dd', answer));
      list.append(pair);
    }
    container.replaceChildren(list);
    return replies.map(({ question, answer }) => question + '：' + answer).join('\n');
  }
  const formattedNote = formatInlineNotification(text);
  if (formattedNote) {
    container.classList.remove('has-voice-handoff');
    container.textContent = formattedNote;
    return formattedNote;
  }
  const start = handoffStart.exec(text);
  container.classList.toggle('has-voice-handoff', Boolean(start));
  if (!start) {
    const source = handoffSourceLink(text);
    if (source) {
      const link = element('a', source.label, 'handoff-source-link');
      link.href = source.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      container.replaceChildren(source.head, link, source.tail);
    } else container.textContent = text;
    return text;
  }
  const tail = text.slice(start[0].length);
  const end = handoffEnd.exec(tail);
  const transcript = tail.slice(0, end?.index ?? tail.length);
  const comment = end ? tail.slice(end.index + end[0].length).trim() : '';
  const card = element('details', '', 'voice-handoff');
  card.open = container.querySelector('.voice-handoff')?.open ?? false;
  const header = element('summary');
  header.append(icon('mic'), element('span', '语音会话转写'), icon('chevron-right'));
  const body = element('div', '', 'voice-handoff-body');

  const rows = transcript.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const role = /^(assistant|user|助手|用户)\s*[:：]\s*/i.exec(line);
    return role ? { speaker: /^(?:user|用户)$/i.test(role[1]) ? '用户' : '助手', text: line.slice(role[0].length) }
      : { text: line };
  });
  const speakers = new Set(rows.flatMap(row => row.speaker ? [row.speaker] : []));
  let previous;
  for (const row of rows) {
    if (row.speaker && row.speaker !== previous) {
      if (speakers.size > 1) body.append(element('strong', row.speaker));
      previous = row.speaker;
    }
    body.append(element('p', row.text));
  }
  if (!body.childElementCount) body.append(element('p', '没有转写文字。'));
  card.append(header, body);
  container.replaceChildren(card);
  if (comment) container.append(element('div', comment, 'voice-handoff-comment'));
  return [rows.map(row => row.speaker ? row.speaker + '：' + row.text : row.text).join('\n'), comment].filter(Boolean).join('\n\n');
}

export function createMessage(item, loadText, threadId, tts, onPromote, onHandoff, workspace = directWorkspace(threadId), onCancelQueued) {
  const node = element('article', '', 'message ' + item.kind);
  const user = item.kind === 'userMessage';
  const assistant = item.kind === 'agentMessage';
  const translatable = assistant || item.kind === 'plan';
  if (user || assistant) node.setAttribute('aria-label', user ? '你发送的消息' : '助手回复');
  const text = element('div', '', 'message-text' + (user ? '' : ' markdown'));
  const translatedBox = element('div', '', 'message-translated');
  translatedBox.hidden = true;
  const translatedLabel = element('div', '译文', 'message-translated-label');
  const translatedBody = element('div', '', 'message-translated-body markdown');
  translatedBox.append(translatedLabel, translatedBody);
  const attachments = element('div', '', 'message-attachments');
  attachments.hidden = true;
  const contextWrap = element('div', '', 'message-context-blocks');
  contextWrap.hidden = true;
  const metadata = element('div', '', 'message-meta');
  const queueStatus = element('span', '', 'message-status');
  queueStatus.hidden = true;
  const promoteButton = element('button', t('引导'), 'queue-promote-btn');
  promoteButton.type = 'button';
  promoteButton.hidden = true;
  const cancelButton = element('button', t('取消发送'), 'queue-cancel-btn');
  cancelButton.type = 'button';
  cancelButton.hidden = true;
  let currentItem = item;
  let queueBusy = false;
  const cancelButtonText = item => t(item.canDismiss ? '移除' : '取消发送');
  const queueButtonText = item => t(item.queueState === 'held' ? '处理手机消息' :
    item.repairWindow ? '重连并发送' :
    item.queueState === 'failed' || item.queueAction === 'retry' ? '重试发送' :
      item.queueAction === 'next' ? '优先发送' : '引导');
  async function runQueueAction(button, action, label) {
    if (queueBusy || button.hidden || !action) return;
    queueBusy = true;
    promoteButton.disabled = cancelButton.disabled = true;
    button.textContent = t(label);
    try {
      await action(currentItem, threadId);
    } catch {
      // The transcript owner displays the delivery error.
    } finally {
      queueBusy = false;
      promoteButton.disabled = cancelButton.disabled = false;
      promoteButton.textContent = queueButtonText(currentItem);
      cancelButton.textContent = cancelButtonText(currentItem);
    }
  }
  promoteButton.addEventListener('click', () => runQueueAction(promoteButton, onPromote, '正在提交…'));
  cancelButton.addEventListener('click', () => runQueueAction(cancelButton, onCancelQueued, currentItem.canDismiss ? '移除' : '正在取消…'));
  const time = element('time');
  let lastText = '';
  let preview = '';
  let lastMarkup;
  let lastReplies;
  let userCopy = '';
  let lastAttachments = '';
  let lastContextBlocks = '';
  let translatedText = '';
  let translatedForSource = '';
  let translatedForLang = '';
  let translating = false;
  let userTranslateOverride = null; // null | 'translated' | 'original'
  let autoTranslateTimer = null;
  let retryTimer = null;
  let retryCount = 0;
  let translateSeq = 0;
  let lastRenderSig = '';
  let everConnected = false;

  function activeDisplayedText() {
    if (user) return userCopy;
    if (translatable && shouldShowTranslated() && translatedText && translatedForSource === lastText && translatedForLang === getTargetLang()) {
      return translatedText;
    }
    return lastText;
  }

  function shouldShowTranslated() {
    if (!translatable || !lastText.trim()) return false;
    if (userTranslateOverride === 'original') return false;
    if (userTranslateOverride === 'translated') return true;
    return isScopeEnabled('replies');
  }

  let translateButton;
  function renderOriginalBody() {
    if (user) userCopy = renderUserText(text, lastText, lastReplies ? JSON.parse(lastReplies) : undefined);
    else if (lastMarkup) renderMessageMarkup(text, lastMarkup, workspace);
    else renderMarkdown(text, lastText, workspace);
  }

  function syncTranslateUi() {
    if (!translatable) return;
    if (node.isConnected) everConnected = true;
    const trState = getTranslationState();
    const targetLang = trState.effectiveTarget;
    const want = shouldShowTranslated();
    if (want && (!translatedText || translatedForSource !== lastText || translatedForLang !== targetLang)) {
      const cached = getCachedTranslation(lastText, 'reply', targetLang);
      if (cached !== null) {
        translatedText = cached;
        translatedForSource = lastText;
        translatedForLang = targetLang;
      }
    }
    const hasFresh = Boolean(translatedText && translatedForSource === lastText && translatedForLang === targetLang && translatedText !== lastText);
    const showingTranslated = want && hasFresh;

    if (translateButton) {
      translateButton.hidden = !lastText.trim();
      translateButton.disabled = translating;
      translateButton.setAttribute('aria-pressed', String(showingTranslated));
      translateButton.dataset.translating = String(translating);
      const label = translating
        ? t('翻译中…')
        : showingTranslated
          ? t('查看原文')
          : t('翻译此回复');
      translateButton.title = label;
      translateButton.setAttribute('aria-label', label);
    }

    const renderSig = showingTranslated
      ? `tr|${trState.display}|${targetLang}|${lastText}|${translatedText}|${lastMarkup || ''}`
      : `orig|${lastText}|${lastMarkup || ''}|${lastReplies || ''}`;
    if (renderSig === lastRenderSig) return;
    lastRenderSig = renderSig;

    if (showingTranslated) {
      if (trState.display === 'bilingual') {
        renderOriginalBody();
        translatedLabel.textContent = targetLang === 'en' ? 'Translation (EN)' : '译文（中文）';
        renderMarkdown(translatedBody, translatedText, workspace);
        translatedBox.hidden = false;
      } else {
        translatedBox.hidden = true;
        renderMarkdown(text, translatedText, workspace);
      }
    } else {
      translatedBox.hidden = true;
      renderOriginalBody();
    }
  }

  function scheduleRetry(source, targetLang) {
    clearTimeout(retryTimer);
    if (retryCount >= 2) return;
    retryCount++;
    retryTimer = setTimeout(() => {
      if (node.isConnected && shouldShowTranslated() && lastText === source && getTargetLang() === targetLang) {
        void runTranslate();
      }
    }, 5_500);
  }

  async function runTranslate({ force = false } = {}) {
    if (!translatable || !lastText.trim()) return;
    clearTimeout(retryTimer);
    const source = lastText;
    const targetLang = getTargetLang();
    if (!force && !needsTranslationClient(source, targetLang)) {
      translatedText = '';
      translatedForSource = source;
      translatedForLang = targetLang;
      syncTranslateUi();
      return;
    }
    const cached = !force ? getCachedTranslation(source, 'reply', targetLang) : null;
    if (cached !== null) {
      translatedText = cached;
      translatedForSource = source;
      translatedForLang = targetLang;
      retryCount = 0;
      syncTranslateUi();
      return;
    }
    const seq = ++translateSeq;
    translating = true;
    syncTranslateUi();
    try {
      const res = await requestTranslation(source, 'reply', { targetLang, force });
      if (seq !== translateSeq || source !== lastText || targetLang !== getTargetLang()) return;
      if (res?.failed) {
        if (force) userTranslateOverride = null;
        else scheduleRetry(source, targetLang);
        return;
      }
      retryCount = 0;
      translatedText = res?.skipped ? '' : (res?.translated || '');
      translatedForSource = source;
      translatedForLang = targetLang;
    } catch {
      if (seq !== translateSeq) return;
      if (force) userTranslateOverride = null;
      else scheduleRetry(source, targetLang);
    } finally {
      if (seq === translateSeq) {
        translating = false;
        syncTranslateUi();
      }
    }
  }

  function scheduleAutoTranslate(immediate = false) {
    clearTimeout(autoTranslateTimer);
    if (!translatable || !shouldShowTranslated() || !lastText.trim()) return;
    const targetLang = getTargetLang();
    if (translatedForSource === lastText && translatedForLang === targetLang) {
      syncTranslateUi();
      return;
    }
    const cached = getCachedTranslation(lastText, 'reply', targetLang);
    if (cached !== null) {
      translatedText = cached;
      translatedForSource = lastText;
      translatedForLang = targetLang;
      retryCount = 0;
      syncTranslateUi();
      return;
    }
    if (!needsTranslationClient(lastText, targetLang)) return;
    if (immediate) {
      void runTranslate();
    } else {
      autoTranslateTimer = setTimeout(() => {
        if (node.isConnected && shouldShowTranslated()) void runTranslate();
      }, 850);
    }
  }

  const more = element('button', '继续阅读', 'action-button reply-more');
  more.type = 'button';
  more.hidden = true;
  async function loadMore({ throwOnError = false } = {}) {
    if (more.disabled || more.hidden) return false;
    more.disabled = true;
    const before = lastText;
    try {
      const page = await loadText(before.length);
      if (before !== lastText) return false;
      lastText += page.text;
      translatedForSource = '';
      if (user) userCopy = renderUserText(text, lastText);
      else renderMarkdown(text, lastText, workspace);
      more.hidden = page.next === null;
      more.textContent = '继续阅读';
      if (translatable) scheduleAutoTranslate(true);
      return lastText.length > before.length;
    } catch (error) {
      more.textContent = '重新加载';
      more.title = error.message;
      if (throwOnError) throw error;
      return false;
    } finally { more.disabled = false; }
  }
  more.addEventListener('click', () => void loadMore());
  let speakButton, unsubscribeSpeak, unsubscribeTranslate;
  let speakId = item.id;
  let syncSpeak = () => {};
  if (translatable) {
    translateButton = iconButton('translate', '翻译此回复', 'icon-button translate-button');
    translateButton.setAttribute('aria-pressed', 'false');
    translateButton.addEventListener('click', () => {
      if (translating) return;
      const targetLang = getTargetLang();
      const currentlyShowing = shouldShowTranslated() && translatedText && translatedForSource === lastText && translatedForLang === targetLang;
      if (currentlyShowing) {
        userTranslateOverride = 'original';
        syncTranslateUi();
      } else {
        userTranslateOverride = 'translated';
        void runTranslate({ force: true });
      }
    });
    unsubscribeTranslate = subscribeTranslation(() => {
      if (!node.isConnected) {
        if (everConnected) {
          clearTimeout(autoTranslateTimer);
          clearTimeout(retryTimer);
          unsubscribeTranslate();
        }
        return;
      }
      everConnected = true;
      userTranslateOverride = null;
      retryCount = 0;
      syncTranslateUi();
      if (shouldShowTranslated()) scheduleAutoTranslate(true);
    });
  }
  if (assistant && tts) {
    speakButton = iconButton('volume', '朗读回复', 'icon-button speak-button');
    speakButton.setAttribute('aria-pressed', 'false');
    syncSpeak = () => {
      const active = tts.isPlaying(speakId, currentItem);
      const paused = active && tts.isPaused?.();
      const queuedPos = tts.queuePosition ? tts.queuePosition(speakId, currentItem) : 0;
      const queued = queuedPos > 0;
      speakButton.setAttribute('aria-pressed', String(active || queued));
      speakButton.dataset.speaking = String(active && !paused);
      speakButton.dataset.paused = String(Boolean(paused));
      speakButton.dataset.queued = String(queued);
      if (queued) speakButton.dataset.queuePos = String(queuedPos);
      else delete speakButton.dataset.queuePos;
      const label = active
        ? (paused ? '继续朗读' : '停止当前朗读')
        : queued
          ? `排队朗读中（第 ${queuedPos} 位，点击取消排队）`
          : '朗读回复（播放中将自动排队）';
      speakButton.title = label;
      speakButton.setAttribute('aria-label', label);
    };
    speakButton.addEventListener('click', () => {
      tts.toggle(speakId, activeDisplayedText(), currentItem);
      syncSpeak();
    });
    unsubscribeSpeak = tts.subscribe(() => { if (speakButton.isConnected) syncSpeak(); });
    syncSpeak();
    metadata.append(queueStatus, promoteButton, cancelButton, time, translateButton, speakButton, copyButton(() => activeDisplayedText()));
  } else if (translatable) {
    metadata.append(queueStatus, promoteButton, cancelButton, time, translateButton, copyButton(() => activeDisplayedText()));
  } else {
    metadata.append(queueStatus, promoteButton, cancelButton, time, copyButton(() => user ? userCopy : lastText));
  }
  const handoff = assistant && onHandoff && handoffButton([text, translatedBody], activeDisplayedText,
    (excerpt, hasSelection) => onHandoff({ threadId, text: excerpt, partial: !hasSelection && !more.hidden }));
  if (handoff) metadata.append(handoff);
  if (item.kind === 'plan') node.append(element('strong', '计划'));
  node.append(attachments, contextWrap, text, translatedBox, more, metadata);
  return {
    node,
    loadMore,
    dispose() {
      clearTimeout(autoTranslateTimer);
      clearTimeout(retryTimer);
      unsubscribeTranslate?.();
      unsubscribeSpeak?.();
    },
    searchText: () => lastText,
    update(next) {
      currentItem = next;
      if (handoff) handoff.hidden = !next.text?.trim();
      speakId = next.id || speakId;
      if (speakButton) {
        speakButton.hidden = !next.text || tts?.isEnabled?.() === false;
        syncSpeak();
      }
      const replies = next.questionReplies && JSON.stringify(next.questionReplies);
      const contentChanged = preview !== (next.text ?? '') || lastMarkup !== next.html || lastReplies !== replies;
      if (contentChanged) {
        const hadPrev = Boolean(preview);
        preview = lastText = next.text ?? '';
        lastMarkup = next.html;
        lastReplies = replies;
        retryCount = 0;
        if (translatable) {
          syncTranslateUi();
          scheduleAutoTranslate(!hadPrev);
        } else {
          renderOriginalBody();
        }
      } else if (translatable) {
        syncTranslateUi();
      }
      more.hidden = lastText.length >= (next.textLength ?? preview.length);
      node.dataset.phase = next.phase || '';
      node.dataset.queueState = next.queueState || '';
      queueStatus.textContent = next.queueStatus || '';
      queueStatus.hidden = !next.queueStatus;
      const showPromote = Boolean(onPromote && (next.queueState === 'queued' && next.canPromote ||
        ['failed', 'held'].includes(next.queueState) && next.localQueueId));
      promoteButton.hidden = !showPromote;
      const showCancel = next.canCancel && (next.queueState === 'queued' || next.queueState === 'failed' && next.localQueueId);
      cancelButton.hidden = !(onCancelQueued && (showCancel || next.localQueueId && next.canDismiss));
      if (!queueBusy) {
        promoteButton.textContent = queueButtonText(next);
        cancelButton.textContent = cancelButtonText(next);
      }
      text.hidden = !next.text && !next.html && !(next.questionReplies?.length);
      const ctxSig = JSON.stringify(next.contextBlocks ?? []);
      if (ctxSig !== lastContextBlocks) {
        const openTitles = new Set([...contextWrap.querySelectorAll('details[open]')].map(d => d.dataset.ctxKey));
        lastContextBlocks = ctxSig;
        contextWrap.replaceChildren();
        for (const [idx, block] of (next.contextBlocks ?? []).entries()) {
          const details = element('details', '', 'message-context-block');
          const key = `${idx}:${block.title || ''}`;
          details.dataset.ctxKey = key;
          details.dataset.kind = block.kind || 'envelope';
          if (openTitles.has(key)) details.open = true;
          const summary = element('summary', '', 'message-context-summary');
          const glyph = block.kind === 'ide' || block.kind === 'instructions' ? 'file'
            : block.kind === 'command' ? 'terminal'
            : 'info';
          summary.append(icon(glyph), element('span', block.title || '附加信息', 'message-context-title'));
          if (block.summary) summary.append(element('span', block.summary, 'message-context-preview'));
          const chevron = icon('chevron-right');
          chevron.classList.add('message-context-chevron');
          summary.append(chevron);
          const body = element('pre', block.content || '', 'message-context-body');
          details.append(summary, body);
          contextWrap.append(details);
        }
        contextWrap.hidden = !contextWrap.childElementCount;
      }
      const signature = JSON.stringify([next.references, next.attachments]);
      if (signature !== lastAttachments) {
        lastAttachments = signature;
        attachments.replaceChildren();
        for (const reference of next.references ?? []) {
          const badge = element('span', '', 'message-reference');
          badge.append(referenceIcon(reference, threadId), element('span', reference.label));
          attachments.append(badge);
        }
        const photos = (next.attachments ?? []).filter(f => f.kind === 'image' && f.url);
        attachments.dataset.photoCount = String(photos.length);
        for (const file of next.attachments ?? []) {
          const isPhoto = file.kind === 'image' && file.url;
          if (isPhoto) {
            const photo = element('button', '', 'message-photo');
            photo.type = 'button';
            photo.setAttribute('aria-haspopup', 'dialog');
            const image = element('img');
            image.loading = 'lazy';
            image.decoding = 'async';
            image.src = file.url;
            image.alt = file.name || '图片';
            photo.title = file.name ? `${file.name}（点击查看原图）` : '点击查看原图';
            photo.addEventListener('click', () => previewImage(image, file.name, file.url));
            photo.append(image);
            attachments.append(photo);
          } else {
            const link = element(file.url ? 'a' : 'span', '', 'message-document');
            if (file.url) {
              link.href = file.url.startsWith('/api/chatgpt/assets/')
                ? file.url + (file.url.includes('?') ? '&download=1' : '?download=1')
                : file.url;
              link.download = file.name || 'file';
              link.target = '_blank';
              link.rel = 'noopener';
            }
            const extMatch = /\.([a-z0-9]{1,8})$/i.exec(file.name || '');
            const badge = file.meta || (extMatch ? extMatch[1].toUpperCase() : '');
            const info = element('span', '', 'message-doc-info');
            info.append(element('span', file.name || '文件', 'message-doc-name'));
            if (badge) info.append(element('small', badge, 'message-doc-meta'));
            link.append(icon('file'), info);
            attachments.append(link);
          }
        }
        attachments.hidden = !attachments.childElementCount;
      }
      time.textContent = formatTime(next.timestamp, true);
      time.hidden = !time.textContent;
    }
  };
}
