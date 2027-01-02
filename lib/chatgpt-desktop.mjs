import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { createChatgptAssetStore, fetchAssetFromPage } from './chatgpt-assets.mjs';
import { chatgptId } from './chatgpt-page.mjs';

const modeSwitch = /^(?:切换模式|Switch mode)[\s\S]*(?:ChatGPT|Codex)$/i;
const collapsedSidebar = '[data-app-shell-sidebar-trigger][aria-expanded="false"]:visible';
const issue = (message, status = 409) => Object.assign(new Error(message), { status });
const inputText = value => typeof value === 'string' ? value.trim() : '';

// Use the visible desktop controls and scope the composer to the same conversation as the transcript.
function inspect({ action, id, text, format, expected }) {
  if (location.protocol !== 'app:' || location.hostname !== '-') return;
  const visible = node => node?.getClientRects().length > 0 &&
    !node.closest('[aria-hidden="true"], [inert], [data-app-shell-active-page="false"]');
  const dialog = 'dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"],[data-slot="dialog-content"][data-state="open"]';
  if (action === 'blocked-mode') {
    if (![...document.querySelectorAll(dialog)].some(visible)) return;
    // A modal can make the sidebar inert. Read its underlying mode without
    // interacting with it, so the terminal can still bind and show the dialog.
    const modes = [...document.querySelectorAll('[data-sidebar-navigation-root] button[aria-label]')]
      .filter(n => !n.closest('[data-app-shell-active-page="false"]'))
      .map(n => n.getAttribute('aria-label').match(/^(?:切换模式|Switch mode)[\s\S]*(ChatGPT|Codex)$/i)?.[1]).filter(Boolean);
    return modes.length === 1 ? modes[0] : undefined;
  }
  const transcript = '[data-chatgpt-conversation-selection-target]:is([data-rail-chat-transcript],[data-thread-find-target="conversation"])';
  const chatForm = 'form[data-chatgpt-composer], [data-merged-composer-mode="chat"] form[data-thread-find-composer]';
  const chatForms = root => [...(root?.querySelectorAll(chatForm) ?? [])].filter(form =>
    visible(form) && !form.closest('[data-merged-composer-mode="work"]'));
  const validId = new RegExp(format, 'i');
  const workShell = [...document.querySelectorAll('[data-sidebar-navigation-root] button[aria-label]')].some(button =>
    /^(?:切换模式|Switch mode)[\s\S]*ChatGPT$/i.test(button.getAttribute('aria-label')) &&
    (visible(button) || !button.closest('[data-app-shell-active-page="false"]') &&
      [...document.querySelectorAll('[data-app-shell-sidebar-trigger][aria-expanded="false"]')].some(visible)));
  const localRow = '[data-app-action-sidebar-thread-row][data-app-action-sidebar-thread-kind="local"][data-app-action-sidebar-thread-host-id="local"]';
  const rows = [...document.querySelectorAll('[data-sidebar-navigation-root] [data-sidebar-archive-chatgpt-id][role="button"]' +
    (workShell ? ',[data-sidebar-navigation-root] ' + localRow : ''))].filter(visible);
  const rowId = row => (row.getAttribute('data-sidebar-archive-chatgpt-id') ??
    row.getAttribute('data-app-action-sidebar-thread-id')?.match(/^local:(.+)$/)?.[1] ?? '').toLowerCase();
  const row = id && rows.find(row => rowId(row) === id);
  const workRoots = workShell ? [...document.querySelectorAll('[data-request-input-activity-root]')].filter(n =>
    visible(n) && !n.closest('[data-app-shell-focus-area="right-panel"]') && n.querySelector('[data-codex-composer-root]')) : [];
  const root = workRoots.length === 1 ? workRoots[0] : null;
  const selected = rows.filter(n => n.getAttribute('data-app-action-sidebar-thread-selected') === 'true');
  const owners = new Set([...root?.querySelectorAll('[data-above-composer-conversation-id]') ?? []]
    .map(n => n.getAttribute('data-above-composer-conversation-id')?.toLowerCase().replace(/^local:/, ''))
    .filter(key => validId.test(key)));
  const owner = owners.size === 1 ? [...owners][0] : undefined;
  const workId = owner && selected.every(n => rowId(n) === owner) ? owner : undefined;
  const homes = workShell && !workRoots.length ?
    [...document.querySelectorAll('[data-merged-composer-mode="work"] form[data-thread-find-composer]')].filter(visible) : [];
  const blank = homes.length === 1 ? homes[0] : null;
  const project = blank ? [...blank.querySelectorAll('[data-composer-leading-controls] button[aria-label]')]
    .filter(visible).map(n => n.getAttribute('aria-label').match(/^(?:移除项目|Remove project)\s*[:：]?\s*(.+)$/i)?.[1])
    .filter(Boolean).join('、') : '';
  const work = Boolean(id && id === workId);
  const workForm = [...root?.querySelectorAll('[data-codex-composer-root]') ?? []].find(visible);
  const workReady = work && workForm?.querySelector('[data-codex-composer]');
  const chatEditors = chatForms(document);
  const surface = workForm || blank || (chatEditors.length === 1 ? chatEditors[0] : null);
  const buttons = [...surface?.querySelectorAll('button[data-selected-reasoning-effort]') ?? []].filter(visible);
  const modelButton = buttons.length === 1 ? buttons[0] : null;
  const model = (modelButton?.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const effort = modelButton?.getAttribute('data-selected-reasoning-effort') || '';
  const chatMode = /^(?:none|instant)$/i.test(effort) ? 'instant'
    : /^(?:minimal|low|medium|high|xhigh|max|ultra)$/i.test(effort) ? 'work' : undefined;
  const settings = modelButton ? { model, effort, chatMode } : {};
  const sameModel = expected ? expected.model === settings.model && expected.effort === settings.effort : chatMode !== 'work';
  const safeWork = expected?.mode === 'work' && expected.id === id && sameModel &&
    (id ? workReady : blank && project === expected.project);
  const modal = [...document.querySelectorAll(dialog + ',[role="menu"],[role="listbox"]')].some(visible);
  const approval = [...document.querySelectorAll('[data-codex-approval-surface],[data-codex-composer-request-navigation]')].some(visible);
  const views = [...document.querySelectorAll(transcript)].filter(visible);
  const chatView = views.length === 1 ? views[0] : null;
  const rawId = chatView?.getAttribute('data-chatgpt-conversation-selection-target')?.toLowerCase() || '';
  const activeRows = rows.filter(n => n.matches('[aria-current="page"],[data-app-action-sidebar-thread-selected="true"]'));
  const activeRow = activeRows.length === 1 && !activeRows[0].matches(localRow) ? activeRows[0] : null;
  const current = activeRow && rowId(activeRow);
  const chatKeys = new Set([...chatEditors[0]?.querySelectorAll('[data-above-composer-conversation-id]') ?? []]
    .map(n => n.getAttribute('data-above-composer-conversation-id').toLowerCase().replace(/^chatgpt:/, '')));
  const sameEditor = !workRoots.length && !blank && chatEditors.length === 1 &&
    (chatView?.closest('[data-request-input-activity-root]')?.contains(chatEditors[0]) ?? true);
  // A new Instant conversation can keep its local key for its entire lifetime.
  // Only the selected remote row has the real id. Never infer it from list
  // order, title, or by stripping the local key's prefix.
  const localChat = sameEditor && rawId.startsWith('local-chatgpt:') && validId.test(rawId.slice('local-chatgpt:'.length)) &&
    chatKeys.size === 1 && chatKeys.has(rawId);
  let chatId = validId.test(rawId) && (!chatKeys.size || chatKeys.size === 1 && chatKeys.has(rawId)) ? rawId : '';
  if (localChat && current && validId.test(current)) {
    // The sidebar can switch one render before the old transcript goes away.
    const aliases = globalThis[Symbol.for('morai.cdp.chatgpt-aliases')] ??= new Map();
    // A probe during creation may still see the previous selection. Only
    // remember a pair once the caller checks a particular conversation.
    if (id === current && !aliases.has(rawId) && ['read', 'target', 'restart-state'].includes(action)) {
      if (aliases.size >= 128) aliases.delete(aliases.keys().next().value);
      aliases.set(rawId, current);
    }
    if (!aliases.has(rawId) || aliases.get(rawId) === current) chatId = current;
  }
  if (activeRows.length && chatId !== current) chatId = '';
  // The desktop renders a Tab completion inside the editable paragraph. It
  // is not a draft until accepted. Inspect a copy, never edit the live DOM.
  const draftText = node => {
    if (!node) return '';
    const doc = node.pmViewDesc?.node;
    if (doc?.type?.name === 'doc' && doc.textBetween) {
      return doc.textBetween(0, doc.content.size, '\n', leaf => leaf.type.name === 'hard_break' ? '\n' : '');
    }
    let value = node.value ?? node.innerText;
    if (node.querySelector('[data-cumberbatch]')) {
      const copy = node.cloneNode(true);
      copy.querySelectorAll('[data-cumberbatch]').forEach(n => n.remove());
      value = copy.textContent;
    }
    return value ?? '';
  };
  const hasDraft = node => Boolean(draftText(node).replace(/[\u200b\u2060\ufeff]/g, '').trim());
  const stopping = button => /^(?:stop|stop generating|stop generation|stop responding|停止|停止运行|停止生成|停止回复)$/i
    .test(button.getAttribute('aria-label')?.trim() ?? '');
  const inputs = () => [...document.querySelectorAll('[data-composer-input] :is([role="textbox"],textarea,[contenteditable="true"])')]
    .filter(visible);
  const attachments = (form, editor) => !!form?.querySelector('[data-composer-attachments]')?.childElementCount ||
    // ProseMirror puts an empty separator image after a Tab prediction.
    !!editor?.querySelector('[data-mention-id],[data-type="mention"],img:not(.ProseMirror-separator),img[src]') ||
    [...form?.querySelectorAll('[data-composer-attachment-pill],[data-attachment-id],.composer-attachment-surface') ?? []].some(visible);
  // A draft can be shown on the phone without authorizing any change. A
  // later explicit send must still match the editor, target and exact text.
  const checks = globalThis[Symbol.for('morai.cdp.chatgpt-drafts')] ??= new WeakMap();
  const matchesDraft = (editor, token) => {
    const saved = checks.get(editor);
    return !!token && saved?.token === token && saved.id === id && saved.text === draftText(editor) &&
      !attachments(surface, editor);
  };
  if (['target', 'model-button', 'restart-state', 'draft', 'check-draft'].includes(action)) {
    const ordinary = sameEditor && (id ? chatId === id : !views.length);
    const target = workReady ? { mode: 'work', id, ...settings } :
      !id && blank && !views.length ? { mode: 'work', project, ...settings } :
      ordinary ? { mode: 'chat', ...(id && { id }), ...settings } : null;
    if (action === 'target') return target;
    if (action === 'draft' || action === 'check-draft') {
      const editors = inputs();
      const editor = editors[0];
      if (!workShell || !target || modal || approval || editors.length !== 1 || !surface.contains(editor) ||
          !id && activeRows.length || target.mode !== expected.mode || !sameModel) return null;
      if (action === 'check-draft') return matchesDraft(editor, expected.draftToken);
      if (attachments(surface, editor)) return { plain: false };
      if (!hasDraft(editor)) return null;
      const value = draftText(editor);
      if (value.length > 6000) return { plain: false };
      const token = checks.get(editor)?.token;
      const record = matchesDraft(editor, token) ? checks.get(editor) : { token: expected.token, id, text: value };
      checks.set(editor, record);
      return { plain: true, text: value, token: record.token };
    }
    if (action === 'restart-state') {
      // Work and Instant share an Electron process but use different
      // composers. A missing or ambiguous editor is never an empty one.
      // An idle local transcript without a synced sidebar can still be left
      // safely. It must never be used as a blank or confirmed send target.
      const pendingChat = !id && localChat && !chatId;
      if (!workShell || !(target || pendingChat) || !surface) return null;
      const editors = inputs();
      if (editors.length !== 1 || !surface.contains(editors[0])) return null;
      const draft = hasDraft(editors[0]) || attachments(surface, editors[0]);
      const running = [...surface.querySelectorAll('button')].some(n => visible(n) && stopping(n));
      const slot = globalThis[Symbol.for('morai.cdp.window')];
      if (id && slot?.binding?.single) {
        if (running) {
          (slot.background ??= new Map()).set(id, globalThis[Symbol.for('morai.cdp.turn-state')]?.get(id));
          (slot.chatActivity ??= new Map()).set(id, { id, running: true, work });
        } else {
          slot.background?.delete(id);
          slot.chatActivity?.delete(id);
        }
      }
      return { mode: target?.mode === 'work' ? 'work' : 'instant', thread: id, draft, running, blocked: !!(modal || approval) };
    }
    return workShell && target && !modal && !approval && sameModel && target.mode === expected.mode &&
      (id || target.project === expected.project) && !modelButton?.disabled ? modelButton : null;
  }
  if (action === 'can-switch' || action === 'can-leave') {
    if (modal || approval) return false;
    if (!surface) return !workRoots.length && !views.length;
    if ([...surface.querySelectorAll('button')].some(n => visible(n) && stopping(n))) return false;
    const editors = inputs();
    if (editors.length !== 1 || !surface.contains(editors[0])) return false;
    return action === 'can-switch' || !hasDraft(editors[0]) && !attachments(surface, editors[0]);
  }

  if (action === 'list') {
    return [...new Map(rows.flatMap(row => {
      const id = rowId(row);
      const title = (row.getAttribute('data-app-action-sidebar-thread-title') || row.getAttribute('aria-label'))?.trim().slice(0, 300);
      return validId.test(id) && title ? [[id, { id, title, ...(row.matches(localRow) && { work: true }) }]] : [];
    })).values()];
  }

  if (action === 'new-chat') {
    const newBtn = [...document.querySelectorAll('[data-sidebar-navigation-root] button, [data-sidebar-navigation-root] a, header button, button[data-testid*="new-chat" i], a[href="/"]')]
      .filter(visible)
      .find(node => {
        const lbl = (node.getAttribute('aria-label') || node.getAttribute('title') || node.innerText || '').trim();
        return /^(?:New chat|New conversation|新对话|新建对话|新聊天|开始新对话)$/i.test(lbl) ||
          /new[-_]?chat/i.test(node.getAttribute('data-testid') || '');
      });
    if (!newBtn) return false;
    newBtn.click();
    return true;
  }

  if (action === 'active-id') return workId || chatId;

  if (action === 'new-editor' || action === 'new-submit') {
    if (modal || approval || views.length || workRoots.length || !sameModel) return action === 'new-editor' ? null : false;
    const forms = expected?.mode === 'work' ? safeWork ? [blank] : [] : chatForms(document);
    const form = forms.length === 1 ? forms[0] : undefined;
    const editor = form?.querySelector('[data-composer-input] [contenteditable="true"][role="textbox"]');
    const controls = [...(form?.querySelectorAll('button') ?? [])].filter(visible);
    const stop = controls.find(stopping);
    const draft = () => (editor?.innerText ?? '').replace(/[\u200b\ufeff]/g, '').trim();
    if (action === 'new-editor') return !stop && visible(editor) && !attachments(form, editor) &&
      (expected?.draftToken ? matchesDraft(editor, expected.draftToken) : !hasDraft(editor)) ? editor : null;
    const send = controls.find(button => (safeWork || button.type === 'submit') &&
      /^(?:Send|Send message|Send prompt|发送|发送消息|发送提示)$/i.test(button.getAttribute('aria-label') ?? ''));
    if (!visible(editor) || stop || draft() !== text || !send || send.disabled ||
      send.getAttribute('aria-disabled') === 'true') return false;
    send.click();
    return true;
  }

  const view = work ? root.querySelector('[data-thread-find-target="conversation"]') :
    id && chatId === id ? chatView : undefined;
  if (action === 'open') {
    if (view && (work || !row || row === activeRow)) return true;
    if (!row) return false;
    row.click();
    return true;
  }
  if (!view || (!work && row && row !== activeRow)) return;

  const scroll = view.closest('[data-app-action-timeline-scroll]');
  const scoped = chatForms(scroll);
  const forms = work ? [...root.querySelectorAll('[data-codex-composer-root]')].filter(visible) :
    scoped.length ? scoped : chatForms(view.closest('[data-app-shell-active-page="true"]') || document);
  const form = forms.length === 1 ? forms[0] : undefined;
  const editor = form?.querySelector('[data-composer-input] [contenteditable="true"][role="textbox"]');
  const ordinaryChat = !work && /^(?:Ask ChatGPT|Message ChatGPT|询问 ChatGPT|詢問 ChatGPT)$/i.test(editor?.getAttribute('aria-label') ?? '');
  const supported = Boolean(ordinaryChat || workReady && editor === workReady);
  const safeTarget = !modal && !approval && sameModel && (work ? safeWork : expected?.mode !== 'work');
  const title = (row?.getAttribute('data-app-action-sidebar-thread-title') || row?.getAttribute('aria-label'))?.slice(0, 300);
  const controls = [...(form?.querySelectorAll('button') ?? [])].filter(visible);
  const stop = controls.find(stopping);
  if (action === 'activity') {
    if (!supported || (!stop && !visible(editor))) return;
    return { id, title, running: Boolean(stop), work };
  }
  const draft = () => (editor?.innerText ?? '').replace(/[\u200b\ufeff]/g, '').trim();
  if (action === 'editor') return supported && visible(editor) && safeTarget && !attachments(form, editor) && !stop &&
    (expected?.draftToken ? matchesDraft(editor, expected.draftToken) : !hasDraft(editor)) ? editor : null;
  if (action === 'submit') {
    const send = controls.find(button => (work || button.type === 'submit') &&
      /^(?:Send|Send message|Send prompt|发送|发送消息|发送提示)$/i.test(button.getAttribute('aria-label') ?? ''));
    if (!supported || !visible(editor) || !safeTarget || stop || draft() !== text || !send || send.disabled ||
      send.getAttribute('aria-disabled') === 'true') return false;
    send.click();
    return true;
  }
  if (action === 'stop') {
    if (!supported || !stop || stop.disabled || stop.getAttribute('aria-disabled') === 'true') return false;
    stop.click();
    return true;
  }
  if (action === 'regenerate') {
    if (work) return false;
    const regen = [...view.querySelectorAll('button')].filter(visible).reverse().find(button =>
      /^(?:Regenerate|Try again|Retry|重新生成|重试)$/i.test((button.getAttribute('aria-label') || button.innerText || '').trim()));
    if (!regen || regen.disabled) return false;
    regen.click();
    return true;
  }

  const FILE_EXT_RE = /\.(?:pdf|docx?|xlsx?|pptx?|csv|tsv|txt|md|json|ya?ml|xml|zip|tar|gz|7z|rar|py|js|mjs|cjs|ts|tsx|jsx|html?|css|sql|sh|ps1|java|go|rs|cpp|cc|c|h|hpp|log|svg|png|jpe?g|webp|gif|mp3|wav|mp4|webm)$/i;
  const UI_NOISE_SELECTOR = 'button, script, style, svg, noscript, template, [hidden], [aria-hidden="true"], [data-testid*="copy" i], [data-testid*="turn-action" i]';

  function backticks(str, minimum) {
    let count = minimum;
    for (const match of str.matchAll(/`+/g)) count = Math.max(count, match[0].length + 1);
    return '`'.repeat(count);
  }

  function isContentImage(img) {
    if (!img || img.tagName !== 'IMG' || !visible(img)) return false;
    const src = img.currentSrc || img.getAttribute('src') || '';
    if (!src) return false;
    const alt = (img.getAttribute('alt') || '').trim();
    if (/^(?:user|avatar|profile|favicon|icon)$/i.test(alt)) return false;
    if (/\/favicon|s2\/favicons|gravatar\.com\/avatar/i.test(src)) return false;
    const rect = img.getBoundingClientRect();
    const w = img.naturalWidth || Math.round(rect.width);
    const h = img.naturalHeight || Math.round(rect.height);
    if (w > 0 && h > 0 && w <= 28 && h <= 28) return false;
    if (rect.width > 0 && rect.height > 0 && rect.width <= 28 && rect.height <= 28) return false;
    return true;
  }

  function detectCellAlign(cell) {
    const alignAttr = (cell.getAttribute('align') || '').toLowerCase();
    const styleAlign = (cell.style?.textAlign || '').toLowerCase();
    const cls = String(cell.className || '');
    const val = alignAttr || styleAlign || (/\btext-right\b|\btext-end\b/.test(cls) ? 'right' : /\btext-center\b/.test(cls) ? 'center' : '');
    if (val === 'right' || val === 'end') return '---:';
    if (val === 'center') return ':---:';
    return '---';
  }

  function detectCodeLanguage(pre, code) {
    const fromClass = code?.className?.match(/(?:^|\s)language-([\w+#.-]+)/i)?.[1];
    if (fromClass) return fromClass;
    const header = pre.querySelector(':scope > div:first-child');
    if (header && (!code || !header.contains(code))) {
      const candidate = [...header.querySelectorAll('span, div')]
        .map(el => (el.childElementCount === 0 ? (el.textContent || '').trim() : ''))
        .find(t => t && t.length <= 24 && /^[a-z0-9_+#.-]+$/i.test(t) && !/^(?:copy|copied|edit|run|wrap)$/i.test(t));
      if (candidate) return candidate.toLowerCase();
    }
    return '';
  }

  function createMarkdownConverter(inlineAssets, seenInlineSrcs) {
    function convert(node, inCell = false) {
      if (!node) return '';
      if (node.nodeType === 3) return node.nodeValue;
      if (node.nodeType !== 1) return '';
      if (node.matches(UI_NOISE_SELECTOR)) return '';

      const tag = node.tagName;
      if (node.matches('.katex-display')) {
        const formula = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
        if (formula) return inCell ? `$${formula}$` : `\n\n$$\n${formula}\n$$\n\n`;
      }
      if (node.matches('.katex')) {
        const formula = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
        if (formula) return `$${formula}$`;
      }

      if (tag === 'PRE') {
        const code = node.querySelector('code');
        let codeText = '';
        if (code) {
          codeText = (code.innerText ?? code.textContent ?? '').replace(/\n$/, '');
        } else {
          const clone = node.cloneNode(true);
          clone.querySelectorAll('button, [role="button"], svg').forEach(el => el.remove());
          codeText = (clone.innerText ?? clone.textContent ?? '').replace(/\n$/, '');
        }
        const language = detectCodeLanguage(node, code);
        const fence = backticks(codeText, 3);
        return '\n\n' + fence + language + '\n' + codeText + '\n' + fence + '\n\n';
      }

      if (tag === 'CODE') {
        const codeText = (node.innerText ?? node.textContent ?? '');
        const fence = backticks(codeText, 1);
        return fence + (codeText.includes('`') ? ' ' + codeText + ' ' : codeText) + fence;
      }

      if (tag === 'IMG') {
        if (!isContentImage(node)) return '';
        const src = node.currentSrc || node.getAttribute('src') || '';
        const alt = (node.getAttribute('alt') || '图片').replace(/[\[\]\r\n]+/g, ' ').trim() || '图片';
        const placeholder = `__MORAI_CGPT_ASSET_${inlineAssets.length}__`;
        inlineAssets.push({ placeholder, src, kind: 'image', name: alt });
        seenInlineSrcs.add(src);
        return inCell ? `![${alt}](${placeholder})` : `\n\n![${alt}](${placeholder})\n\n`;
      }

      if (tag === 'A') {
        const label = Array.from(node.childNodes, child => convert(child, inCell)).join('').trim();
        const href = node.href || node.getAttribute('href') || '';
        if (label && /^https?:\/\//i.test(href)) {
          return `[${label}](<${href}>)`;
        }
        return label;
      }

      if (tag === 'BR') return inCell ? '<br>' : '\n';
      if (tag === 'HR') return '\n\n---\n\n';

      if (tag === 'UL' || tag === 'OL') {
        const lines = Array.from(node.children).filter(child => child.tagName === 'LI').map((child, index) => {
          const checkbox = child.querySelector(':scope > input[type="checkbox"]');
          const taskPrefix = checkbox ? (checkbox.checked ? '[x] ' : '[ ] ') : '';
          const marker = tag === 'UL' ? '- ' : ((Number(node.start) || 1) + index) + '. ';
          const body = Array.from(child.childNodes, c => (c === checkbox ? '' : convert(c, inCell))).join('').trim();
          return marker + taskPrefix + body.replace(/\n/g, '\n' + ' '.repeat(marker.length));
        });
        return inCell ? lines.join('<br>') : '\n\n' + lines.join('\n') + '\n\n';
      }

      if (tag === 'TABLE') {
        const rawRows = [];
        const alignments = [];
        const trList = [...node.querySelectorAll('tr')].filter(tr => tr.closest('table') === node);
        for (const tr of trList) {
          const cells = [...tr.children].filter(el => el.tagName === 'TH' || el.tagName === 'TD');
          if (!cells.length) continue;
          const rowOut = [];
          for (const cell of cells) {
            const cellText = Array.from(cell.childNodes, c => convert(c, true)).join('')
              .replace(/\r?\n+/g, '<br>')
              .replace(/(?:<br>\s*){2,}/g, '<br>')
              .replace(/^<br>|<br>$/g, '')
              .replace(/\|/g, '\\|')
              .trim();
            const span = Math.max(1, Math.min(8, Number(cell.getAttribute('colspan')) || 1));
            rowOut.push(cellText);
            if (rawRows.length === 0) alignments.push(detectCellAlign(cell));
            for (let s = 1; s < span; s++) {
              rowOut.push('');
              if (rawRows.length === 0) alignments.push('---');
            }
          }
          rawRows.push(rowOut);
        }
        if (!rawRows.length) return '';
        const colCount = Math.max(...rawRows.map(r => r.length));
        const padRow = r => {
          const copy = r.slice();
          while (copy.length < colCount) copy.push('');
          return '| ' + copy.join(' | ') + ' |';
        };
        while (alignments.length < colCount) alignments.push('---');
        const header = padRow(rawRows[0]);
        const divider = '| ' + alignments.slice(0, colCount).join(' | ') + ' |';
        const bodyRows = rawRows.slice(1).map(padRow);
        return '\n\n' + [header, divider, ...bodyRows].join('\n') + '\n\n';
      }

      if (tag === 'BLOCKQUOTE') {
        const inner = Array.from(node.childNodes, c => convert(c, inCell)).join('').trim();
        return inner ? '\n\n' + inner.replace(/^/gm, '> ') + '\n\n' : '';
      }

      if (/^H[1-6]$/.test(tag)) {
        const inner = Array.from(node.childNodes, c => convert(c, inCell)).join('').trim();
        return inner ? '\n\n' + '#'.repeat(Number(tag[1])) + ' ' + inner + '\n\n' : '';
      }

      if (tag === 'P') {
        const inner = Array.from(node.childNodes, c => convert(c, inCell)).join('').trim();
        return inner ? (inCell ? inner + '<br>' : '\n\n' + inner + '\n\n') : '';
      }

      if (tag === 'B' || tag === 'STRONG') {
        const inner = Array.from(node.childNodes, c => convert(c, inCell)).join('');
        return inner.trim() ? '**' + inner + '**' : inner;
      }

      if (tag === 'I' || tag === 'EM') {
        const inner = Array.from(node.childNodes, c => convert(c, inCell)).join('');
        return inner.trim() ? '*' + inner + '*' : inner;
      }

      if (tag === 'DEL' || tag === 'S') {
        const inner = Array.from(node.childNodes, c => convert(c, inCell)).join('');
        return inner.trim() ? '~~' + inner + '~~' : inner;
      }

      if (tag === 'SUP') {
        const inner = Array.from(node.childNodes, c => convert(c, inCell)).join('').trim();
        return inner ? `<sup>${inner}</sup>` : '';
      }

      if (tag === 'SUB') {
        const inner = Array.from(node.childNodes, c => convert(c, inCell)).join('').trim();
        return inner ? `<sub>${inner}</sub>` : '';
      }

      return Array.from(node.childNodes, c => convert(c, inCell)).join('');
    }
    return convert;
  }

  function extractAttachments(root, seenImgSrcs, excludeRoot = null) {
    const attachments = [];
    if (!root) return attachments;
    const seenSrc = new Set(seenImgSrcs || []);
    const seenFileNames = new Set();
    const skipped = el => Boolean(excludeRoot && (el === excludeRoot || excludeRoot.contains(el)));

    for (const img of root.querySelectorAll('img')) {
      if (skipped(img) || !isContentImage(img)) continue;
      const src = img.currentSrc || img.getAttribute('src') || '';
      if (!src || seenSrc.has(src)) continue;
      seenSrc.add(src);
      const rect = img.getBoundingClientRect();
      attachments.push({
        kind: 'image',
        name: (img.getAttribute('alt') || '图片').trim().slice(0, 120) || '图片',
        src,
        width: img.naturalWidth || Math.round(rect.width) || 0,
        height: img.naturalHeight || Math.round(rect.height) || 0
      });
    }

    for (const a of root.querySelectorAll('a[href], a[download]')) {
      if (skipped(a) || !visible(a)) continue;
      const href = a.href || a.getAttribute('href') || '';
      const dl = (a.getAttribute('download') || '').trim();
      const label = (a.innerText || a.getAttribute('aria-label') || a.textContent || '').replace(/\s+/g, ' ').trim();
      const isFileLink = Boolean(dl)
        || /estuary\/content|files\.oaiusercontent\.com|\/backend-api\/files\/|^sandbox:/i.test(href)
        || FILE_EXT_RE.test(label);
      if (!isFileLink) continue;
      const name = (dl || label || href.split('/').pop()?.split('?')[0] || '文件').slice(0, 160);
      if (!name || seenFileNames.has(name.toLowerCase())) continue;
      seenFileNames.add(name.toLowerCase());
      const usableSrc = /^https?:\/\/|^blob:|^data:|^app:/i.test(href) ? href : '';
      attachments.push({
        kind: 'file',
        name,
        ...(usableSrc ? { src: usableSrc } : {})
      });
    }

    const cardSelectors = [
      '[data-testid*="attachment" i]',
      '[data-testid*="file" i]',
      '[data-file-name]',
      '[data-attachment-name]',
      '[data-message-attachment]'
    ].join(', ');
    for (const card of root.querySelectorAll(cardSelectors)) {
      if (skipped(card) || !visible(card) || card.closest('pre, code, table')) continue;
      if (card.querySelector('img') && isContentImage(card.querySelector('img'))) continue;
      const attrName = (card.getAttribute('data-file-name') || card.getAttribute('data-attachment-name') || '').trim();
      const lines = (card.innerText || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const nameLine = attrName || lines.find(l => FILE_EXT_RE.test(l)) || (lines.length <= 3 ? lines[0] : '');
      if (!nameLine || nameLine.length > 160 || seenFileNames.has(nameLine.toLowerCase())) continue;
      const metaLine = lines.find(l => l !== nameLine && l.length <= 40) || '';
      seenFileNames.add(nameLine.toLowerCase());
      attachments.push({
        kind: 'file',
        name: nameLine,
        ...(metaLine ? { meta: metaLine } : {})
      });
    }

    return attachments;
  }

  const messages = [];
  for (const turn of view.querySelectorAll('[data-turn-key]')) {
    const key = turn.getAttribute('data-turn-key');
    const reply = turn.querySelector('[data-local-conversation-final-assistant]');
    const userBubble = turn.querySelector('[data-user-message-bubble]');
    let userText = '';
    if (userBubble) {
      const clone = userBubble.cloneNode(true);
      clone.querySelectorAll('[data-testid*="attachment" i], [data-testid*="file" i], [data-message-attachment], button, svg').forEach(el => el.remove());
      userText = (clone.innerText ?? clone.textContent ?? '').trim();
    }
    const userAttachments = extractAttachments(turn, null, reply);
    if (userText || userAttachments.length) {
      messages.push({
        id: key + '-user',
        role: 'user',
        text: userText,
        ...(userAttachments.length ? { attachments: userAttachments } : {})
      });
    }

    if (reply) {
      const inlineAssets = [];
      const seenInlineSrcs = new Set();
      const convert = createMarkdownConverter(inlineAssets, seenInlineSrcs);
      const allBodies = [...reply.querySelectorAll('[data-response-body]')].filter(visible);
      const topBodies = allBodies.filter(el => !el.parentElement.closest('[data-response-body]'));
      let assistantText = '';
      if (topBodies.length) {
        assistantText = topBodies.map(b => convert(b)).filter(Boolean).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
      } else {
        const mdEl = reply.querySelector('[data-markdown-animated], .markdown') || reply;
        assistantText = convert(mdEl).replace(/\n{3,}/g, '\n\n').trim();
      }
      const assistantAttachments = extractAttachments(reply, seenInlineSrcs);
      if (assistantText || assistantAttachments.length) {
        messages.push({
          id: key + '-assistant',
          role: 'assistant',
          text: assistantText,
          ...(inlineAssets.length ? { inlineAssets } : {}),
          ...(assistantAttachments.length ? { attachments: assistantAttachments } : {})
        });
      }
    }
  }
  const canRegenerate = Boolean(!stop && [...view.querySelectorAll('button')].filter(visible).some(button =>
    /^(?:Regenerate|Try again|Retry|重新生成|重试)$/i.test((button.getAttribute('aria-label') || button.innerText || '').trim())));
  return { id, title, ready: supported && visible(editor), ...settings,
    active: Boolean(stop), canRegenerate: !work && canRegenerate, work, messages };
}

// Only operate the merged menu owned by the active ChatGPT composer.
function modelMenu(button, command) {
  const menu = document.getElementById(button.getAttribute('aria-controls'));
  if (!button.isConnected || button.getAttribute('aria-expanded') !== 'true' ||
      !menu?.matches('[role="menu"]') || !menu.getClientRects().length ||
      button.closest('[data-app-shell-active-page="false"]')) return;
  if (command === 'close') {
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    return true;
  }
  const picker = menu.querySelector('[data-merged-picker="true"]');
  if (!picker || [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].some(n => n.getClientRects().length)) return;
  const enabled = node => node?.getClientRects().length && !node.matches(':disabled,[aria-disabled="true"],[data-disabled],[data-locked="true"]');
  const advanced = picker.getAttribute('data-model-picker-view') === 'advanced';
  if (command === 'default') {
    const choices = [...picker.querySelectorAll('[role="menuitemradio"]')].filter(n => enabled(n) &&
      /^(?:默认|預設|Default)$/i.test(n.innerText.trim()) && n.getAttribute('aria-checked') !== 'true');
    if (!advanced || choices.length !== 1) return false;
    choices[0].click();
    return true;
  }
  if (command === 'models') {
    const toggle = picker.querySelector('[data-model-picker-view-toggle]');
    if (!enabled(toggle)) return false;
    toggle.click();
    return true;
  }
  if (advanced) return { advanced };
  const slider = picker.querySelector('[data-reasoning-slider="true"]');
  const thumb = slider?.querySelector('[role="slider"]');
  if (!enabled(slider) || !thumb?.hasAttribute('aria-valuenow') || thumb.getAttribute('aria-valuemin') !== '0') return;
  const index = Number(thumb.getAttribute('aria-valuenow'));
  const max = Number(thumb.getAttribute('aria-valuemax'));
  if (!Number.isInteger(index) || !Number.isInteger(max) || index < 0 || index > max || max < 1 || max > 15) return;
  if (command?.step) {
    if (index !== command.index || ![-1, 1].includes(command.step)) return false;
    const next = index + command.step;
    if (next < 0 || next > max || slider.querySelectorAll('[data-selected]')[next]?.getAttribute('data-locked') === 'true') return false;
    const key = command.step > 0 ? 'ArrowRight' : 'ArrowLeft';
    slider.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
    return true;
  }
  return { index, max, instant: /^(?:none|instant)$/i.test(button.getAttribute('data-selected-reasoning-effort')) };
}

export function createDesktopChatgpt(desktop, { inUse, machineName = '', projectFor = () => '', binding, assets } = {}) {
  const scoped = new WeakMap();
  let operating;
  let listing;
  const titles = new Map();
  const assetStore = assets || createChatgptAssetStore();
  const args = (action, id, text, expected) => ({ action, id, text, expected, format: chatgptId.source });
  const invoke = (page, action, id, text, expected) => page.evaluate(inspect, args(action, id, text, expected));
  const tickets = new Map();
  const workLevels = new WeakMap();
  const changed = () => issue('桌面窗口、模式、模型或项目已变更，或确认已过期。请重新核对发送目标。');
  async function target(page, id) {
    const data = await invoke(page, 'target', id);
    if (!data) return null;
    if (data.mode === 'work' && id) data.project = projectFor(id) || '';
    return data;
  }
  async function verify(page, id, expected) {
    const current = await target(page, id);
    if (!current || expected.mode !== current.mode || expected.project !== current.project ||
        expected.id !== current.id || expected.model !== current.model || expected.effort !== current.effort) throw changed();
  }
  async function consume(page, id, token, owner) {
    if (!token && binding) throw changed();
    if (!token) return;
    const ticket = tickets.get(token);
    if (!ticket || ticket.owner !== owner || ticket.page !== page || ticket.expected.id !== id) throw changed();
    tickets.delete(token);
    if (ticket.expires < Date.now()) throw changed();
    await verify(page, id, ticket.expected);
    return ticket.expected;
  }

  async function probe(page) {
    const mode = page.getByRole('button', { name: modeSwitch }).filter({ visible: true });
    const count = await mode.count();
    let button = mode;
    if (!count && await page.locator(collapsedSidebar).count() === 1) {
      // Codex keeps the switch in the DOM of the collapsed sidebar. Inspect
      // its label without expanding sidebars in every other desktop window.
      button = page.locator('[data-sidebar-navigation-root] button:is([aria-label^="切换模式"],[aria-label^="Switch mode" i]):not([data-app-shell-active-page="false"] *)');
      if (await button.count() !== 1) return;
    } else if (count !== 1) return;
    const label = await button.getAttribute('aria-label', { timeout: 1000 });
    if (!modeSwitch.test(label)) return;
    const visibility = await page.evaluate(() => ({ focused: document.hasFocus(), visible: !document.hidden }));
    return { page, mode, label, ...visibility };
  }

  async function window({ optional = false, target = 'ChatGPT', id } = {}) {
    if (binding) {
      desktop.bindings.check(binding.page);
      const selected = await probe(binding.page);
      if (!selected?.label.endsWith('ChatGPT') || target !== 'ChatGPT') throw changed();
      return selected;
    }
    const pages = (await desktop.pages()).filter(page => !desktop.bindings?.claim(page));
    const probed = await Promise.allSettled(pages.map(probe));
    const all = probed.flatMap(candidate => candidate.status === 'fulfilled' && candidate.value ? [candidate.value] : []);
    const current = all.filter(candidate => candidate.label.endsWith(target));
    if (id && current.length > 1) {
      const linked = (await Promise.all(current.map(async win =>
        await invoke(win.page, 'active-id').catch(() => '') === id ? win : null))).filter(Boolean);
      if (linked.length === 1) return linked[0];
      if (linked.length > 1) throw issue('有多个窗口打开了同一条对话，请先保留一个目标窗口。');
    }
    const matches = current.length ? current : all;
    const focused = matches.filter(match => match.focused && match.visible);
    if (matches.length === 1) return matches[0];
    if (focused.length === 1) return focused[0];
    const visible = matches.filter(match => match.visible);
    if (visible.length === 1) return visible[0];
    // Minimized Work windows can all keep their own selected local thread.
    // Start from a visible Codex renderer and let openChatgpt reserve a
    // safe destination. Never guess which hidden conversation to overwrite.
    if (!visible.length && target === 'ChatGPT' && desktop.openChatgpt) {
      const source = all.find(win => win.visible && win.label.endsWith('Codex'));
      if (source) return source;
    }
    if (!current.length && target === 'ChatGPT' && desktop.openChatgpt && all.length) return all[0];
    if (target === 'Codex' && current.length) return current[0];
    if (optional) return;
    if (matches.length > 1) throw issue('有多个桌面 ChatGPT 窗口，请先在电脑上选中要使用的窗口。');
    throw issue('未找到可用的桌面 ChatGPT 窗口。', 503);
  }

  async function expandSidebar(page) {
    const sidebar = page.locator(collapsedSidebar);
    if (await sidebar.count() === 1) {
      await sidebar.click({ timeout: 2500 });
      await sidebar.waitFor({ state: 'hidden', timeout: 2500 });
    }
  }

  async function switchMode({ page, mode, label: initial }, target, stillCurrent = () => true, waitForComposer = false) {
    if (initial?.endsWith(target) || !stillCurrent()) return false;
    await expandSidebar(page);
    const label = await mode.getAttribute('aria-label', { timeout: 2500 });
    if (label?.endsWith(target) || !stillCurrent()) return false;
    const targetItem = page.getByRole('menuitem', { name: new RegExp('^' + target + '\\b', 'i') });
    if (await mode.getAttribute('aria-expanded') !== 'true' || !await targetItem.isVisible().catch(() => false)) {
      await mode.click({ force: true, timeout: 2500 });
    }
    if (!stillCurrent()) return false;
    await targetItem.waitFor({ state: 'visible', timeout: 2500 });
    if (!stillCurrent()) return false;
    await targetItem.click({ force: true, timeout: 2500 });
    const switchedButton = page.getByRole('button', { name: new RegExp('^(?:切换模式|Switch mode)[\\s\\S]*' + target + '$', 'i') });
    // A first-use dialog may make the entire sidebar inert before the mode
    // button is visible to accessibility queries. Wait for the transition
    // here, never dismiss dialogs during discovery of other windows.
    const deadline = Date.now() + (waitForComposer ? 7500 : 3500);
    let stable = 0;
    do {
      if (!stillCurrent()) return false;
      if (await invoke(page, 'blocked-mode') === target) return 'dialog';
      stable = await switchedButton.isVisible() ? stable + 1 : 0;
      if (stable >= 3) {
        // The label may change before the restored editor is ready.
        const state = waitForComposer && await navigationState(page);
        if (!waitForComposer || state && !state.blocked) return true;
      }
      await delay(90);
    } while (Date.now() < deadline);
    throw issue('桌面模式或输入框尚未就绪，请检查原窗口中的弹窗或审批。');
  }

  async function showSidebar(desktopWindow) {
    const open = async page => {
      const selected = await probe(page);
      if (!selected) throw issue('桌面模式切换按钮暂不可用，请刷新连接。', 503);
      await switchMode(selected, 'ChatGPT');
      await expandSidebar(page);
      const recents = page.locator('[data-app-action-sidebar-section-heading="Recents"] [data-app-action-sidebar-section-toggle][aria-expanded="false"]:visible');
      if (await recents.count() === 1) await recents.click({ force: true, timeout: 2000 });
      return page;
    };
    try {
      if (desktop.openChatgpt && !desktopWindow.label.endsWith('ChatGPT')) {
        return await desktop.openChatgpt(desktopWindow.page, open, inUse);
      }
      return await open(desktopWindow.page);
    } catch (error) {
      if (error.status) throw error;
      throw issue('桌面 ChatGPT 的会话列表暂时打不开。', 503);
    }
  }

  async function exclusive(operation) {
    if (operating) throw issue('桌面 ChatGPT 正在处理上一项操作，请稍候。', 429);
    operating = Promise.resolve().then(operation);
    try { return await operating; }
    finally { operating = undefined; }
  }

  async function readFrom(page, id) {
    const view = await invoke(page, 'read', id);
    if (binding && view?.ready && Boolean(view.work) !== (binding.client === 'work')) throw changed();
    if (view?.work) view.project = projectFor(id) || '';
    return view;
  }

  // A local turn can outlive its visible editor. Only navigation in the
  // terminal's own window may leave that editor while generation continues.
  async function navigationState(page) {
    const id = await invoke(page, 'active-id') || undefined;
    const state = await invoke(page, 'restart-state', id);
    if (!state || (await invoke(page, 'active-id') || undefined) !== id) return;
    return state;
  }
  const navigable = state => !!state && !state.blocked && (!state.running || !!state.thread);
  async function mayNavigate(page) {
    return binding?.single ? navigable(await navigationState(page)) : invoke(page, 'can-switch');
  }

  async function prepareComposer(page, id) {
    let info = await target(page, id);
    if (!id && !info) {
      if (!await mayNavigate(page)) throw issue('请先处理桌面弹窗或等待当前操作完成。');
      if (!await invoke(page, 'new-chat')) throw issue('未找到桌面 ChatGPT 新聊天入口。');
      for (let i = 0; i < 32 && !info; i++) {
        await delay(125);
        info = await target(page);
      }
    }
    if (!info) throw changed();
    if (!await invoke(page, 'can-switch')) throw issue('桌面仍在回复或有弹窗待处理，请稍后重试。');
    return info;
  }

  async function stableMode(page, id, info) {
    // The transient Chat form on first render can be replaced by Work as
    // the desktop loads the account preference. Do not treat it as Instant.
    // A fresh renderer can show the composer seconds before its account
    // model arrives. Return immediately after two matching observations.
    for (let i = 0; i < 60; i++) {
      await delay(100);
      const next = await target(page, id);
      if (next?.chatMode && info?.mode === next.mode && info.model === next.model && info.effort === next.effort &&
          (id || next.mode === (next.chatMode === 'instant' ? 'chat' : 'work'))) {
        if (!await invoke(page, 'can-switch')) throw issue('请先处理桌面弹窗或等待当前任务结束。');
        return next;
      }
      info = next;
    }
    throw issue('未识别到桌面 ChatGPT 的模型档位，请等待加载完成或打开新对话再试。');
  }

  async function adjustMode(page, id, requested, before) {
    const unavailable = () => issue('当前桌面对话没有可用的 ' + (requested === 'instant' ? 'Instant' : 'Work') +
      ' 档位。请检查模型选择器，或在新对话中重试。');
    if (before.chatMode === requested) return before;
    const handle = await page.evaluateHandle(inspect, args('model-button', id, undefined, before));
    const button = handle.asElement();
    const command = arg => button.evaluate(modelMenu, arg);
    async function waitForPanel(accept) {
      for (let i = 0; i < 20; i++) {
        await delay(60);
        const panel = await command();
        if (panel && accept(panel)) return panel;
      }
      throw unavailable();
    }
    try {
      if (!button) throw unavailable();
      await button.click({ timeout: 2000 });
      let panel = await waitForPanel(p => !p.advanced);
      const last = workLevels.get(page);
      const restore = requested === 'work' && last && last.id === id && last.max === panel.max;
      const destination = requested === 'instant' ? 0 : restore && last.index > 0 ? last.index : 1;
      if (requested === 'instant' && before.chatMode === 'work') {
        workLevels.set(page, { id, index: panel.index, max: panel.max });
      }
      async function move() {
        while (panel.index !== destination) {
          const step = Math.sign(destination - panel.index);
          if (!await command({ step, index: panel.index })) throw unavailable();
          panel = await waitForPanel(p => p.index === panel.index + step && p.max === panel.max);
        }
        await delay(130);
        panel = await waitForPanel(p => p.index === destination);
      }
      await move();
      // A pinned model may lack Instant. Only the default scale can then
      // supply the requested level without guessing a different model.
      if (requested === 'instant' && !panel.instant) {
        if (!await command('models')) throw unavailable();
        await waitForPanel(p => p.advanced);
        if (!await command('default')) throw unavailable();
        panel = await waitForPanel(p => !p.advanced);
        await move();
      }
      if (panel.instant !== (requested === 'instant')) throw unavailable();
    } catch (error) {
      if (error.status) throw error;
      throw unavailable();
    } finally {
      if (button) await command('close').catch(() => {});
      await handle.dispose().catch(() => {});
    }
    const after = await stableMode(page, id);
    if (after.chatMode !== requested) throw changed();
    return after;
  }

  return {
    forBinding(entry) {
      if (!entry) return this;
      let item = scoped.get(entry.page);
      if (item?.id !== entry.id) {
        item = { id: entry.id, bridge: createDesktopChatgpt(desktop, {
          inUse, machineName, projectFor, assets: assetStore, binding: entry
        }) };
        scoped.set(entry.page, item);
      }
      return item.bridge;
    },
    get busy() { return !!operating; },
    async restartState(page) {
      const state = await navigationState(page);
      if (!state) return null;
      return { ...state, busy: !!operating || !!scoped.get(page)?.bridge.busy };
    },
    blockedMode: page => invoke(page, 'blocked-mode'),
    activeChat: page => invoke(page, 'active-id'),
    async switchClient(page, client, guard) {
      const win = await probe(page);
      const expected = client === 'codex' ? 'Codex' : 'ChatGPT';
      if (!win || scoped.get(page)?.bridge.busy) throw changed();
      if (win.label.endsWith(expected)) return;
      if (expected === 'Codex' && !navigable(await navigationState(page))) {
        throw issue('已保留桌面窗口，请先处理弹窗或等待当前操作完成。');
      }
      const current = () => { guard(); return true; };
      try {
        return await switchMode(win, expected, current, expected === 'ChatGPT');
      } catch (error) {
        if (error.status) throw error;
        throw issue('原窗口未能确认模式切换，请稍后重试。');
      }
    },
    async restoreCodex(page, guard) {
      // The desktop may have restored an existing Work thread. initialize()
      // only accepts a new, empty page, so recheck this specific window.
      const win = await probe(page);
      const state = await this.restartState(page);
      if (!win || !state || state.busy || state.blocked || state.running || state.draft) throw changed();
      await switchMode(win, 'Codex', () => { guard(); return true; });
    },
    async describe(page) {
      const thread = await invoke(page, 'active-id') || undefined;
      const info = await target(page, thread);
      const title = thread && (await invoke(page, 'list')).find(row => row.id === thread)?.title;
      const idle = await invoke(page, 'can-switch');
      const state = await invoke(page, 'restart-state', thread);
      const mode = info?.mode === 'work' ? 'work' : info?.mode === 'chat' ? 'instant' : state?.mode;
      return { mode, thread, title: title || (thread ? '当前对话' : '新对话'), running: !!state?.running,
        draft: !!state?.draft, navigable: navigable(state) && !scoped.get(page)?.bridge.busy,
        reason: !mode || !state ? '正在加载' : state.blocked ? '有待处理的弹窗或审批' :
          !idle ? '有弹窗或正在回复' : !info ? '正在同步对话编号' : '' };
    },
    async initialize(page, client, guard) {
      const expected = client === 'codex' ? 'Codex' : 'ChatGPT';
      const current = () => { guard(); return true; };
      let switched = false;
      for (let attempt = 0; attempt < 70; attempt++) {
        guard();
        if (await invoke(page, 'blocked-mode') === expected) return;
        const win = await probe(page).catch(() => null);
        if (win?.label.endsWith(expected)) {
          if (client === 'codex') return;
          const info = await target(page);
          if (info) {
            const stable = await stableMode(page, undefined, info);
            guard();
            const selected = await adjustMode(page, undefined, client, stable);
            if (selected.mode !== (client === 'work' ? 'work' : 'chat') || selected.chatMode !== client) throw changed();
            return;
          }
        } else if (win && !switched) {
          if (client !== 'codex') switched = await switchMode(win, expected, current);
          else if (await target(page) && await invoke(page, 'can-switch')) switched = await switchMode(win, expected, current);
        }
        await delay(100);
      }
      throw issue('新窗口未能进入指定模式，请检查桌面窗口。');
    },
    async activity() {
      const rows = await Promise.all((await desktop.pages()).map(async page => {
        const id = await invoke(page, 'active-id');
        const visible = id && await invoke(page, 'activity', id);
        const background = await page.evaluate(() => [...globalThis[Symbol.for('morai.cdp.window')]?.chatActivity?.values() ?? []]);
        return [...background.filter(row => row.id !== visible?.id), visible].filter(Boolean);
      }));
      return rows.flat();
    },
    async ensureNewCodex(page, stillCurrent, routedId) {
      // Called inside the Codex navigation queue. Never pick a different
      // renderer, wait on a queued sidebar operation, or touch an open chat.
      const candidate = await probe(page);
      if (!candidate?.label.endsWith('ChatGPT') || !stillCurrent()) return false;
      const active = await invoke(page, 'active-id');
      if (active && active !== routedId) throw issue('新窗口已打开其他对话，请在电脑上确认。');
      if (!await target(page, active || undefined)) return false;
      if (!await invoke(page, 'can-switch')) throw issue('请先处理桌面弹窗或等待当前任务结束。');
      return switchMode(candidate, 'Codex', stillCurrent);
    },
    async returnToCodex({ optional = false, stillCurrent } = {}) {
      while (operating) await operating.catch(() => {});
      return exclusive(async () => {
        try {
          const desktopWindow = await window({ optional, target: 'Codex' });
          if (desktopWindow?.label.endsWith('ChatGPT') && !await invoke(desktopWindow.page, 'can-switch')) {
            throw issue('已保留桌面的任务或待处理操作，请先处理后再切回 Codex。');
          }
          return Boolean(desktopWindow && await switchMode(desktopWindow, 'Codex', stillCurrent));
        }
        catch (error) {
          if (error.status) throw error;
          throw issue('桌面未能切回 Codex，请重新切换。', 503);
        }
      });
    },
    list() {
      listing ??= exclusive(async () => {
        const page = await showSidebar(await window());
        await page.locator('[data-sidebar-archive-chatgpt-id]:visible, [data-app-action-sidebar-thread-row]:visible, [data-merged-composer-mode]:visible').first()
          .waitFor({ timeout: 3500 }).catch(() => {});
        const chats = await invoke(page, 'list');
        const activeId = await invoke(page, 'active-id').catch(() => undefined);
        if (activeId && !chats.some(chat => chat.id === activeId)) {
          const view = await readFrom(page, activeId).catch(() => undefined);
          if (view) chats.unshift({ id: activeId, title: view.title || '当前桌面对话', ...(view.work && { work: true }) });
        }
        for (const { id, title } of chats) titles.set(id, title);
        const home = await target(page);
        return { source: 'desktop', state: 'ready', chats, machineName, supportsWork: true, home,
          desktopThreadId: chats.some(chat => chat.id === activeId) ? activeId : undefined };
      }).catch(error => ({
        source: 'desktop', state: error.status === 429 ? 'waiting' : 'disconnected', chats: [],
        error: error.status ? error.message : '与桌面 ChatGPT 的连接已断开。'
      })).finally(() => { listing = undefined; });
      return listing;
    },
    async read(id, open = false) {
      const view = open ? await exclusive(async () => {
        const page = await showSidebar(await window({ id }));
        if (binding) {
          const row = (await invoke(page, 'list')).find(item => item.id === id);
          if (row && Boolean(row.work) !== (binding.client === 'work')) throw changed();
        }
        if (await invoke(page, 'active-id') !== id && !await mayNavigate(page)) {
          throw issue('桌面窗口正在使用，请先处理弹窗或等待当前操作完成。');
        }
        if (!await invoke(page, 'open', id)) throw issue('这条对话未出现在桌面 ChatGPT 的最近列表中。', 404);
        for (let attempt = 0; attempt < 48; attempt++) {
          const snapshot = await readFrom(page, id);
          if (snapshot?.ready && (snapshot.messages.length || attempt > 29)) return snapshot;
          await delay(125);
        }
        throw issue('桌面 ChatGPT 尚未打开这条对话。');
      }) : await readFrom((await window({ id })).page, id);
      if (!view) throw issue('桌面当前显示了其他会话，请重新选择这条 ChatGPT 对话。', 404);
      const result = view;
      const messages = assetStore.rewriteMessages(id, result.messages);
      return { ...result, messages, title: view.title || titles.get(id) || 'ChatGPT 对话' };
    },
    async readAsset(assetId) {
      const cached = assetStore.getCached(assetId);
      if (cached) return cached;
      const record = assetStore.getRecord(assetId);
      if (!record) throw issue('找不到该 ChatGPT 图片或文件，请刷新对话后重试。', 404);
      const desktopWindow = await window({ optional: true });
      const fetched = await fetchAssetFromPage(desktopWindow?.page, record);
      assetStore.setCached(assetId, fetched);
      return fetched;
    },
    async selectMode(id, mode) {
      if (binding && binding.client !== mode) throw changed();
      if (!['instant', 'work'].includes(mode) || id !== undefined && !chatgptId.test(id)) throw issue('对话或模式无效。', 400);
      return exclusive(async () => {
        const page = await showSidebar(await window({ id }));
        const before = await stableMode(page, id, await prepareComposer(page, id));
        for (const [key, ticket] of tickets) if (ticket.page === page) tickets.delete(key);
        await page.bringToFront?.().catch(() => {});
        const info = await adjustMode(page, id, mode, before);
        return { ...info, machineName };
      });
    },
    async draft(id) {
      if (!binding || operating) return;
      const { page } = await window({ id });
      const info = await target(page, id);
      if (!info || info.mode !== (binding.client === 'work' ? 'work' : 'chat')) return;
      return invoke(page, 'draft', id, undefined, { ...info, token: randomUUID() });
    },
    async prepare(id, owner, draftToken) {
      return exclusive(async () => {
        const page = await showSidebar(await window({ id }));
        const expected = await prepareComposer(page, id);
        if (draftToken) {
          if (!await invoke(page, 'check-draft', id, undefined, { ...expected, draftToken })) {
            throw issue('桌面草稿已变化，请重新核对后再发送。');
          }
        } else if (!await invoke(page, 'can-leave')) throw issue('桌面已有草稿或附件，请核对后再发送。');
        if (binding && (expected.chatMode !== binding.client || expected.mode !== (binding.client === 'work' ? 'work' : 'chat'))) throw changed();
        const token = randomUUID();
        for (const [key, item] of tickets) if (item.expires < Date.now() || item.owner === owner) tickets.delete(key);
        while (tickets.size >= 64) tickets.delete(tickets.keys().next().value);
        tickets.set(token, { expected: { ...expected, draftToken }, page, owner, expires: Date.now() + 90000 });
        return { ...expected, machineName, token };
      });
    },
    async create(value, files = [], token, owner) {
      const text = inputText(value);
      if ((!text && !files.length) || text.length > 6000) throw issue('请输入 1 至 6000 字的消息，或附带图片/文件。', 400);
      return exclusive(async () => {
        const candidate = await window();
        if (token && !candidate.label.endsWith('ChatGPT')) throw changed();
        const page = token ? candidate.page : await showSidebar(candidate);
        const expected = await consume(page, undefined, token, owner);
        const beforeList = await invoke(page, 'list');
        const beforeIds = new Set(beforeList.map(entry => entry.id));
        if (!expected) {
          const current = await invoke(page, 'active-id');
          if ((await target(page, current || undefined))?.mode === 'work') throw issue('请更新 MORAI 页面后确认 Work 发送目标。');
          if (!await invoke(page, 'can-leave')) throw issue('请先处理桌面草稿或等待当前任务结束。');
        }
        const clickedNew = expected || await invoke(page, 'new-chat');
        if (!clickedNew) throw issue('未在桌面 ChatGPT 找到「新建对话」按钮，请确认桌面窗口处于 ChatGPT 模式。');
        let editorHandle = null;
        for (let attempt = 0; attempt < 28; attempt++) {
          await delay(125);
          const candidate = await page.evaluateHandle(inspect, args('new-editor', undefined, undefined, expected));
          if (candidate.asElement()) {
            editorHandle = candidate;
            break;
          }
          await candidate.dispose().catch(() => {});
        }
        if (!editorHandle) throw issue('桌面 ChatGPT 新对话输入框尚未准备好，请重试。');
        let clicked;
        try {
          if (files.length) {
            const fileIn = page.locator(expected?.mode === 'work' ?
              '[data-merged-composer-mode="work"]:visible form:visible input[type="file"][multiple]:is(:not([accept]),[accept=""])' :
              'form[data-chatgpt-composer] input[type="file"], input[type="file"]').first();
            if (!await fileIn.count()) throw issue('桌面 ChatGPT 当前未提供文件上传控件。');
            await fileIn.setInputFiles(files.map(file => file.path), { timeout: 6000 });
            await delay(450);
          }
          const editor = editorHandle.asElement();
          if (text || expected?.draftToken) await editor.fill(text, { force: true, timeout: 2500 });
          for (let waitSend = 0; waitSend < (files.length ? 24 : 8); waitSend++) {
            clicked = await invoke(page, 'new-submit', undefined, text, expected);
            if (clicked) break;
            await delay(180);
          }
        } catch (error) {
          if (error.status) throw error;
          throw issue('桌面新对话提交未能确认，请查看桌面 ChatGPT 后重试。');
        } finally {
          await editorHandle.dispose().catch(() => {});
        }
        if (!clicked) throw issue('桌面 ChatGPT 发送按钮暂不可用，请重试。');
        for (let attempt = 0; attempt < 60; attempt++) {
          await delay(250);
          const activeId = await invoke(page, 'active-id').catch(() => '');
          if (!activeId || beforeIds.has(activeId)) continue;
          if (expected?.mode === 'chat') {
            const snapshot = await readFrom(page, activeId);
            if (!snapshot || snapshot.work) continue;
            // An unrelated conversation may have arrived from another
            // device. For plain text, verify the first echo before handing
            // its id to the phone. Attachment previews can change the text.
            if (text && !files.length) {
              const echo = snapshot.messages.find(message => message.role === 'user');
              const normalize = value => value?.replace(/\s+/g, ' ').trim();
              if (normalize(echo?.text) !== normalize(text)) continue;
            }
          }
          return { id: activeId };
        }
        throw issue('桌面新对话已发送，但尚未读取到新对话编号，请刷新对话列表查看。');
      });
    },
    async send(id, value, files = [], token, owner) {
      const text = inputText(value);
      if ((!text && !files.length) || text.length > 6000) throw issue('请输入 1 至 6000 字的消息，或附带图片/文件。', 400);
      return exclusive(async () => {
        const { page } = await window({ id });
        const expected = await consume(page, id, token, owner);
        const before = await readFrom(page, id);
        if (before?.work && expected?.mode !== 'work') throw issue('请先在新版 MORAI 页面确认 Work 发送目标。');
        if (!before?.ready || before.active) throw issue('请打开目标对话，并等待当前回复结束。');
        const previous = new Set(before.messages.map(message => message.id));
        const handle = await page.evaluateHandle(inspect, args('editor', id, undefined, expected));
        let clicked;
        try {
          const editor = handle.asElement();
          if (!editor) throw issue('桌面 ChatGPT 已有草稿或附件，请处理后再发送。');
          if (files.length) {
            const fileIn = page.locator(before.work ? '[data-codex-composer-root]:visible input[type="file"][multiple]:is(:not([accept]),[accept=""])' :
              'form[data-chatgpt-composer] input[type="file"], input[type="file"]').first();
            if (!await fileIn.count()) throw issue('桌面 ChatGPT 当前未提供文件上传控件。');
            await fileIn.setInputFiles(files.map(file => file.path), { timeout: 6000 });
            await delay(450);
          }
          if (text || expected?.draftToken) await editor.fill(text, { force: true, timeout: 2500 });
          for (let waitSend = 0; waitSend < (files.length ? 24 : 4); waitSend++) {
            if (expected?.mode === 'work' && (projectFor(id) || '') !== expected.project) throw changed();
            clicked = await invoke(page, 'submit', id, text, expected);
            if (clicked) break;
            await delay(180);
          }
        } catch (error) {
          if (error.status) throw error;
          throw issue('桌面发送状态未能确认，请先查看对话再重试。');
        } finally {
          await handle.dispose().catch(() => {});
        }
        if (!clicked) throw issue('桌面对话或输入框状态已变化，消息未提交。');
        for (let attempt = 0; attempt < 36; attempt++) {
          const current = await readFrom(page, id);
          if (current?.active || current?.messages.some(message => message.role === 'user' && !previous.has(message.id) && (!text || message.text === text))) return;
          await delay(125);
        }
        throw issue('桌面发送状态未能确认，请先查看对话再重试。');
      });
    },
    async stop(id) {
      return exclusive(async () => {
        const { page } = await window({ id });
        if (!await invoke(page, 'stop', id)) throw issue('这条桌面对话没有可停止的回复。');
      });
    },
    async regenerate(id) {
      return exclusive(async () => {
        const { page } = await window();
        if (!await invoke(page, 'regenerate', id)) throw issue('这条桌面对话当前无法重新生成。');
      });
    },
    async listModels() {
      return { current: '', models: [] };
    },
    async renameChat(id, value) {
      const title = typeof value === 'string' ? value.trim() : '';
      if (!chatgptId.test(id) || !title || title.length > 120 || /\p{Cc}/u.test(title)) {
        throw issue('请输入 1 至 120 字的有效对话名称。', 400);
      }
      return exclusive(async () => {
        const page = await showSidebar(await window());
        const row = page.locator(`[data-sidebar-navigation-root] [data-sidebar-archive-chatgpt-id="${id}"]`).first();
        if (!await row.isVisible().catch(() => false)) throw issue('未在桌面 ChatGPT 侧栏找到该对话。', 404);
        const menu = row.locator('button[aria-haspopup="menu"]:visible').first();
        if (await menu.count()) await menu.click({ timeout: 2500 });
        else await row.click({ button: 'right', timeout: 2500 });
        const rename = page.locator('[role="menuitem"]').filter({ hasText: /^(?:Rename|重命名)$/i }).first();
        try {
          await rename.waitFor({ state: 'visible', timeout: 2000 });
        } catch {
          await page.keyboard.press('Escape').catch(() => {});
          throw issue('桌面 ChatGPT 当前没有可用的重命名菜单。');
        }
        await rename.click({ timeout: 2500 });
        const dialog = page.getByRole('dialog').last();
        const input = row.locator('input:visible').or(dialog.locator('input:visible')).first();
        try {
          await input.fill(title, { timeout: 2500 });
          const save = dialog.getByRole('button', { name: /^(?:Save|Rename|Done|保存|重命名|完成)$/i });
          if (await save.count() === 1 && await save.isVisible()) await save.click({ timeout: 2500 });
          else await input.press('Enter');
        } catch {
          throw issue('桌面 ChatGPT 未能确认重命名，请刷新对话列表后重试。');
        }
        for (let attempt = 0; attempt < 12; attempt++) {
          const list = await invoke(page, 'list');
          if (list.some(chat => chat.id === id && chat.title === title)) {
            titles.set(id, title);
            return { id, title };
          }
          await delay(125);
        }
        throw issue('桌面 ChatGPT 尚未确认新名称，请刷新对话列表查看。');
      });
    },
    async deleteChat(id) {
      return exclusive(async () => {
        const page = await showSidebar(await window());
        const row = page.locator(`[data-sidebar-navigation-root] [data-sidebar-archive-chatgpt-id="${id}"]`).first();
        if (!await row.isVisible().catch(() => false)) throw issue('未在桌面 ChatGPT 侧栏找到该对话。', 404);
        await row.click({ button: 'right', timeout: 2500 }).catch(() => {});
        const delItem = page.locator('[role="menuitem"]').filter({ hasText: /^(?:Delete|Archive|删除|归档)$/i }).first();
        if (!await delItem.isVisible({ timeout: 2000 }).catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {});
          throw issue('桌面 ChatGPT 侧栏暂未暴露删除/归档菜单。');
        }
        await delItem.click({ timeout: 2500 });
        const confirmBtn = page.locator('[role="dialog"] button').filter({ hasText: /^(?:Delete|Archive|删除|归档|确认)$/i }).last();
        if (await confirmBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
          await confirmBtn.click({ timeout: 2500 });
        }
        titles.delete(id);
        return { deleted: id };
      });
    }
  };
}
