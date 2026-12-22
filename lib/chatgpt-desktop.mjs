import { setTimeout as delay } from 'node:timers/promises';
import { createChatgptAssetStore, fetchAssetFromPage } from './chatgpt-assets.mjs';
import { chatgptId } from './chatgpt-page.mjs';

const modeSwitch = /^(?:切换模式|Switch mode)[\s\S]*(?:ChatGPT|Codex)$/i;
const issue = (message, status = 409) => Object.assign(new Error(message), { status });
const inputText = value => typeof value === 'string' ? value.trim() : '';

// Use the visible desktop controls and scope the composer to the same conversation as the transcript.
function inspect({ action, id, text, format }) {
  if (location.protocol !== 'app:' || location.hostname !== '-') return;
  const visible = node => node?.getClientRects().length > 0 && !node.closest('[aria-hidden="true"], [inert]');
  const validId = new RegExp(format, 'i');
  const rows = [...document.querySelectorAll('[data-sidebar-navigation-root] [data-sidebar-archive-chatgpt-id][role="button"]')]
    .filter(visible);
  const rowId = row => row.getAttribute('data-sidebar-archive-chatgpt-id').toLowerCase();
  const row = id && rows.find(row => rowId(row) === id);

  if (action === 'list') {
    return [...new Map(rows.flatMap(row => {
      const id = rowId(row);
      const title = row.getAttribute('aria-label')?.trim().slice(0, 300);
      return validId.test(id) && title ? [[id, { id, title }]] : [];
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

  if (action === 'active-id') {
    const activeView = [...document.querySelectorAll('[data-chatgpt-conversation-selection-target][data-rail-chat-transcript]')]
      .filter(visible)[0];
    const fromView = activeView?.getAttribute('data-chatgpt-conversation-selection-target')?.toLowerCase() || '';
    if (validId.test(fromView)) return fromView;
    const curRow = rows.find(r => r.getAttribute('aria-current') === 'page');
    const fromRow = curRow ? rowId(curRow) : '';
    return validId.test(fromRow) ? fromRow : '';
  }

  if (action === 'new-editor' || action === 'new-submit') {
    const forms = [...document.querySelectorAll('form[data-chatgpt-composer]')].filter(visible);
    const form = forms.at(-1);
    const editor = form?.querySelector('[data-composer-input] [contenteditable="true"][role="textbox"]');
    const ordinaryChat = /^(?:Ask ChatGPT|Message ChatGPT|询问 ChatGPT|詢問 ChatGPT|ChatGPT)/i.test(editor?.getAttribute('aria-label') ?? '') || Boolean(editor);
    const controls = [...(form?.querySelectorAll('button') ?? [])].filter(visible);
    const stop = controls.find(button => /^(?:Stop|Stop generating|Stop generation|Stop responding|停止|停止生成|停止回复)$/i
      .test(button.getAttribute('aria-label') ?? ''));
    const draft = () => (editor?.innerText ?? '').replace(/[\u200b\ufeff]/g, '').trim();
    if (action === 'new-editor') return ordinaryChat && !stop && visible(editor) ? editor : null;
    const send = controls.find(button => button.type === 'submit' &&
      /^(?:Send|Send message|发送|发送消息)$/i.test(button.getAttribute('aria-label') ?? ''));
    if (!ordinaryChat || stop || (text && draft() !== text) || !send || send.disabled ||
      send.getAttribute('aria-disabled') === 'true') return false;
    send.click();
    return true;
  }

  const views = [...document.querySelectorAll('[data-chatgpt-conversation-selection-target][data-rail-chat-transcript]')]
    .filter(visible);
  const view = views.length === 1 && views[0].getAttribute('data-chatgpt-conversation-selection-target').toLowerCase() === id
    ? views[0] : undefined;
  if (action === 'open') {
    if (view && (!row || row.getAttribute('aria-current') === 'page')) return true;
    if (!row) return false;
    row.click();
    return true;
  }
  if (!view || (row && row.getAttribute('aria-current') !== 'page')) return;

  const scroll = view.closest('[data-app-action-timeline-scroll]');
  const forms = [...(scroll?.querySelectorAll('form[data-chatgpt-composer]') ?? [])].filter(visible);
  const form = forms.length === 1 ? forms[0] : undefined;
  const editor = form?.querySelector('[data-composer-input] [contenteditable="true"][role="textbox"]');
  const ordinaryChat = /^(?:Ask ChatGPT|Message ChatGPT|询问 ChatGPT|詢問 ChatGPT)$/i.test(editor?.getAttribute('aria-label') ?? '');
  const controls = [...(form?.querySelectorAll('button') ?? [])].filter(visible);
  const stop = controls.find(button => /^(?:Stop|Stop generating|Stop generation|Stop responding|停止|停止生成|停止回复)$/i
    .test(button.getAttribute('aria-label') ?? ''));
  if (action === 'activity') {
    if (!ordinaryChat || (!stop && !visible(editor))) return;
    return { id, title: row?.getAttribute('aria-label')?.slice(0, 300), running: Boolean(stop) };
  }
  const draft = () => (editor?.innerText ?? '').replace(/[\u200b\ufeff]/g, '').trim();
  const hasAttachments = Boolean(form?.querySelector('[data-composer-attachments]')?.childElementCount);
  if (action === 'editor') return ordinaryChat && !hasAttachments && !stop && !draft() ? editor : null;
  if (action === 'submit') {
    const send = controls.find(button => button.type === 'submit' &&
      /^(?:Send|Send message|发送|发送消息)$/i.test(button.getAttribute('aria-label') ?? ''));
    if (!ordinaryChat || stop || (text && draft() !== text) || !send || send.disabled ||
      send.getAttribute('aria-disabled') === 'true') return false;
    send.click();
    return true;
  }
  if (action === 'stop') {
    if (!ordinaryChat || !stop || stop.disabled || stop.getAttribute('aria-disabled') === 'true') return false;
    stop.click();
    return true;
  }
  if (action === 'regenerate') {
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
  return { id, title: row?.getAttribute('aria-label')?.slice(0, 300), ready: ordinaryChat && visible(editor),
    active: Boolean(stop), canRegenerate, work: /\bWork\b|工作/.test(editor?.getAttribute('aria-label') ?? ''), messages };
}

export function createDesktopChatgpt(desktop) {
  let operating;
  let listing;
  const titles = new Map();
  const assetStore = createChatgptAssetStore();
  const args = (action, id, text) => ({ action, id, text, format: chatgptId.source });
  const invoke = (page, action, id, text) => page.evaluate(inspect, args(action, id, text));

  async function window({ optional = false } = {}) {
    const pages = await desktop.pages();
    const probed = await Promise.allSettled(pages.map(async page => {
      const mode = page.getByRole('button', { name: modeSwitch }).filter({ visible: true });
      if (await mode.count() === 1) return { page, mode, focused: await page.evaluate(() => document.hasFocus()) };
    }));
    const matches = probed.flatMap(candidate => candidate.status === 'fulfilled' && candidate.value ? [candidate.value] : []);
    const focused = matches.filter(match => match.focused);
    if (matches.length === 1) return matches[0];
    if (focused.length === 1) return focused[0];
    if (optional) return;
    throw issue('未找到可用的桌面 ChatGPT 窗口。', 503);
  }

  async function switchMode({ page, mode }, target, stillCurrent = () => true) {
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
    await switchedButton.waitFor({ state: 'visible', timeout: 3500 });
    return true;
  }

  async function showSidebar(desktopWindow) {
    try {
      await switchMode(desktopWindow, 'ChatGPT');
      const { page } = desktopWindow;
      const sidebar = page.locator('[data-app-shell-sidebar-trigger][aria-expanded="false"]:visible');
      if (await sidebar.count() === 1) await sidebar.click({ force: true, timeout: 2000 });
      const recents = page.locator('[data-app-action-sidebar-section-heading="Recents"] [data-app-action-sidebar-section-toggle][aria-expanded="false"]:visible');
      if (await recents.count() === 1) await recents.click({ force: true, timeout: 2000 });
      return page;
    } catch {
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
    if (view?.work) throw issue('这条会话属于 ChatGPT Work，请选择一条普通 Chat。', 404);
    return view;
  }

  return {
    async activity() {
      const rows = await Promise.all((await desktop.pages()).map(async page => {
        const id = await invoke(page, 'active-id');
        if (id) return invoke(page, 'activity', id);
      }));
      return rows.filter(Boolean);
    },
    async returnToCodex({ optional = false, stillCurrent } = {}) {
      while (operating) await operating.catch(() => {});
      return exclusive(async () => {
        try {
          const desktopWindow = await window({ optional });
          return Boolean(desktopWindow && await switchMode(desktopWindow, 'Codex', stillCurrent));
        }
        catch { throw issue('桌面未能切回 Codex，请重新切换。', 503); }
      });
    },
    list() {
      listing ??= exclusive(async () => {
        const page = await showSidebar(await window());
        await page.locator('[data-sidebar-archive-chatgpt-id]:visible').first()
          .waitFor({ timeout: 3500 }).catch(() => {});
        const chats = await invoke(page, 'list');
        const activeId = await invoke(page, 'active-id').catch(() => undefined);
        if (activeId && !chats.some(chat => chat.id === activeId)) {
          const view = await readFrom(page, activeId).catch(() => undefined);
          if (view) chats.unshift({ id: activeId, title: view.title || '当前桌面对话' });
        }
        for (const { id, title } of chats) titles.set(id, title);
        return { source: 'desktop', state: 'ready', chats,
          desktopThreadId: chats.some(chat => chat.id === activeId) ? activeId : undefined };
      }).catch(error => ({
        source: 'desktop', state: error.status === 429 ? 'waiting' : 'disconnected', chats: [],
        error: error.status ? error.message : '与桌面 ChatGPT 的连接已断开。'
      })).finally(() => { listing = undefined; });
      return listing;
    },
    async read(id, open = false) {
      const view = open ? await exclusive(async () => {
        const page = await showSidebar(await window());
        if (!await invoke(page, 'open', id)) throw issue('这条对话未出现在桌面 ChatGPT 的最近列表中。', 404);
        for (let attempt = 0; attempt < 48; attempt++) {
          const snapshot = await readFrom(page, id);
          if (snapshot?.ready && (snapshot.messages.length || attempt > 29)) return snapshot;
          await delay(125);
        }
        throw issue('桌面 ChatGPT 尚未打开这条对话。');
      }) : await readFrom((await window()).page, id);
      if (!view) throw issue('桌面当前显示了其他会话，请重新选择这条 ChatGPT 对话。', 404);
      const { work, ...result } = view;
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
    async create(value, files = []) {
      const text = inputText(value);
      if ((!text && !files.length) || text.length > 6000) throw issue('请输入 1 至 6000 字的消息，或附带图片/文件。', 400);
      return exclusive(async () => {
        const page = await showSidebar(await window());
        const beforeList = await invoke(page, 'list').catch(() => []);
        const beforeIds = new Set(beforeList.map(entry => entry.id));
        const clickedNew = await invoke(page, 'new-chat');
        if (!clickedNew) throw issue('未在桌面 ChatGPT 找到「新建对话」按钮，请确认桌面窗口处于 ChatGPT 模式。');
        let editorHandle = null;
        for (let attempt = 0; attempt < 28; attempt++) {
          await delay(125);
          const candidate = await page.evaluateHandle(inspect, args('new-editor'));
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
            const fileIn = page.locator('form[data-chatgpt-composer] input[type="file"], input[type="file"]').first();
            if (!await fileIn.count()) throw issue('桌面 ChatGPT 当前未提供文件上传控件。');
            await fileIn.setInputFiles(files.map(file => file.path), { timeout: 6000 });
            await delay(450);
          }
          const editor = editorHandle.asElement();
          if (text) await editor.fill(text, { force: true, timeout: 2500 });
          for (let waitSend = 0; waitSend < (files.length ? 24 : 8); waitSend++) {
            clicked = await invoke(page, 'new-submit', undefined, text);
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
          if (activeId && !beforeIds.has(activeId)) return { id: activeId };
          const currentList = await invoke(page, 'list').catch(() => []);
          const added = currentList.find(entry => !beforeIds.has(entry.id));
          if (added?.id) return { id: added.id };
        }
        throw issue('桌面新对话已发送，但尚未读取到新对话编号，请刷新对话列表查看。');
      });
    },
    async send(id, value, files = []) {
      const text = inputText(value);
      if ((!text && !files.length) || text.length > 6000) throw issue('请输入 1 至 6000 字的消息，或附带图片/文件。', 400);
      return exclusive(async () => {
        const { page } = await window();
        const before = await readFrom(page, id);
        if (!before?.ready || before.active) throw issue('请打开目标普通 Chat，并等待当前回复结束。');
        const previous = new Set(before.messages.map(message => message.id));
        const handle = await page.evaluateHandle(inspect, args('editor', id));
        let clicked;
        try {
          const editor = handle.asElement();
          if (!editor) throw issue('桌面 ChatGPT 已有草稿或附件，请处理后再发送。');
          if (files.length) {
            const fileIn = page.locator('form[data-chatgpt-composer] input[type="file"], input[type="file"]').first();
            if (!await fileIn.count()) throw issue('桌面 ChatGPT 当前未提供文件上传控件。');
            await fileIn.setInputFiles(files.map(file => file.path), { timeout: 6000 });
            await delay(450);
          }
          if (text) await editor.fill(text, { force: true, timeout: 2500 });
          for (let waitSend = 0; waitSend < (files.length ? 24 : 4); waitSend++) {
            clicked = await invoke(page, 'submit', id, text);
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
        const { page } = await window();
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
