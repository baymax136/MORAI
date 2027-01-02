export const chatgptOrigin = 'https://chatgpt.com';
export const chatgptId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export function chatgptIdFromUrl(value) {
  try {
    const url = new URL(value);
    if (url.origin !== chatgptOrigin) return;
    const id = url.pathname.match(/^(?:\/g\/[\w-]+)?\/c\/([\da-f-]+)\/?$/i)?.[1];
    if (id && chatgptId.test(id)) return id.toLowerCase();
  } catch { /* A redirect or a blank tab can lack a chat URL. */ }
}

export const promptSelector = '#prompt-textarea, form textarea[name="prompt-textarea"], form [contenteditable="true"][role="textbox"]';
export const sendSelector = 'button[data-testid="send-button"], button[aria-label="Send prompt"], button[aria-label="发送提示"], button[aria-label="发送消息"], #composer-submit-button[type="submit"]';
export const stopSelector = 'button[data-testid="stop-button"], button[aria-label="Stop generating"], button[aria-label="Stop streaming"], button[aria-label="停止生成"], button[aria-label="停止流式传输"]';
export const modelButtonSelector = '[data-testid="model-switcher-dropdown-button"], button[aria-label*="Model selector" i], button[aria-label*="模型" i]';
export const regenerateSelector = 'button[data-testid="regenerate-turn-action-button"], button[aria-label*="Regenerate" i], button[aria-label*="Try again" i], button[aria-label*="重新生成" i], button[aria-label*="重试" i]';

// This function runs in the browser and reads the rendered conversation with high-fidelity Markdown + media.
export function inspectChatgpt({ origin, promptSelector, stopSelector, modelButtonSelector: modelSel, regenerateSelector: regenSel, listing }) {
  if (location.origin !== origin) return { login: true, messages: [], links: [] };
  const visible = node => Boolean(node?.getClientRects().length);
  const composer = [...document.querySelectorAll(promptSelector)].some(visible);
  const login = [...document.querySelectorAll('button, a[href*="/auth/login"], [data-testid="login-button"]')]
    .some(node => visible(node) && (node.dataset.testid === 'login-button' ||
      /^(log\s*in|sign\s*in|登录|登入)$/i.test((node.innerText || node.textContent || '').trim())));
  const title = document.title.replace(/\s*[|·–—-]\s*ChatGPT\s*$/i, '').trim();
  if (listing) {
    const links = [...document.querySelectorAll('a[href*="/c/"]')].filter(node =>
      node.closest('nav, aside, [role="navigation"], [id*="sidebar"], [data-testid*="sidebar"]'));
    return {
      composer, login,
      links: links.map(node => ({ url: node.href, title: (node.innerText || node.getAttribute('aria-label') || node.textContent || '').trim() }))
    };
  }

  const FILE_EXT_RE = /\.(?:pdf|docx?|xlsx?|pptx?|csv|tsv|txt|md|json|ya?ml|xml|zip|tar|gz|7z|rar|py|js|mjs|cjs|ts|tsx|jsx|html?|css|sql|sh|ps1|java|go|rs|cpp|cc|c|h|hpp|log|svg|png|jpe?g|webp|gif|mp3|wav|mp4|webm)$/i;
  const UI_NOISE_SELECTOR = 'button, script, style, svg, noscript, template, [hidden], [aria-hidden="true"], [data-testid*="copy" i], [data-testid*="turn-action" i]';

  function backticks(text, minimum) {
    let count = minimum;
    for (const match of text.matchAll(/`+/g)) count = Math.max(count, match[0].length + 1);
    return '`'.repeat(count);
  }

  function isContentImage(img) {
    if (!img || img.tagName !== 'IMG' || !visible(img)) return false;
    if (img.closest('[aria-hidden="true"], [hidden]')) return false;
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
        let text = '';
        if (code) {
          text = (code.innerText ?? code.textContent ?? '').replace(/\n$/, '');
        } else {
          const clone = node.cloneNode(true);
          clone.querySelectorAll('button, [role="button"], svg').forEach(el => el.remove());
          text = (clone.innerText ?? clone.textContent ?? '').replace(/\n$/, '');
        }
        const language = detectCodeLanguage(node, code);
        const fence = backticks(text, 3);
        return '\n\n' + fence + language + '\n' + text + '\n' + fence + '\n\n';
      }

      if (tag === 'CODE') {
        const text = (node.innerText ?? node.textContent ?? '');
        const fence = backticks(text, 1);
        return fence + (text.includes('`') ? ' ' + text + ' ' : text) + fence;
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

  function extractAttachments(root, seenImgSrcs) {
    const attachments = [];
    const seenSrc = new Set(seenImgSrcs || []);
    const seenFileNames = new Set();

    // 1. Images outside already-inlined markdown images
    for (const img of root.querySelectorAll('img')) {
      if (!isContentImage(img)) continue;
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

    // 2. Downloadable file links
    for (const a of root.querySelectorAll('a[href], a[download]')) {
      if (!visible(a)) continue;
      const href = a.href || a.getAttribute('href') || '';
      const dl = (a.getAttribute('download') || '').trim();
      const text = (a.innerText || a.getAttribute('aria-label') || a.textContent || '').replace(/\s+/g, ' ').trim();
      const isFileLink = Boolean(dl)
        || /estuary\/content|files\.oaiusercontent\.com|\/backend-api\/files\/|^sandbox:/i.test(href)
        || FILE_EXT_RE.test(text);
      if (!isFileLink) continue;
      const name = (dl || text || href.split('/').pop()?.split('?')[0] || '文件').slice(0, 160);
      if (!name || seenFileNames.has(name.toLowerCase())) continue;
      seenFileNames.add(name.toLowerCase());
      const usableSrc = /^https?:\/\/|^blob:|^data:/i.test(href) ? href : '';
      attachments.push({
        kind: 'file',
        name,
        ...(usableSrc ? { src: usableSrc } : {})
      });
    }

    // 3. File attachment cards / chips (e.g., user-uploaded PDF/DOCX/CSV chips without <a>)
    const cardSelectors = [
      '[data-testid*="attachment" i]',
      '[data-testid*="file" i]',
      '[data-file-name]',
      '[data-attachment-name]'
    ].join(', ');
    for (const card of root.querySelectorAll(cardSelectors)) {
      if (!visible(card) || card.closest('pre, code, table')) continue;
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

  const selector = '[data-message-author-role="assistant"], [data-message-author-role="user"]';
  const messages = [];
  for (const [index, node] of [...document.querySelectorAll(selector)].entries()) {
    if (!visible(node) || node.parentElement.closest(selector)) continue;
    const role = node.dataset.messageAuthorRole;
    const inlineAssets = [];
    const seenInlineSrcs = new Set();
    let text = '';
    if (role === 'assistant') {
      const mdBlocks = [...node.querySelectorAll('.markdown')].filter(el => visible(el) && !el.parentElement.closest('.markdown'));
      const convert = createMarkdownConverter(inlineAssets, seenInlineSrcs);
      if (mdBlocks.length) {
        text = mdBlocks.map(b => convert(b)).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
      } else {
        text = convert(node).replace(/\n{3,}/g, '\n\n').trim();
      }
    } else {
      const textEl = node.querySelector('.whitespace-pre-wrap') || node;
      const clone = textEl.cloneNode(true);
      clone.querySelectorAll('[data-testid*="attachment" i], [data-testid*="file" i], button, svg').forEach(el => el.remove());
      text = (clone.innerText ?? clone.textContent ?? '').trim();
    }
    const attachments = extractAttachments(node, seenInlineSrcs);
    if (text || attachments.length) {
      messages.push({
        id: node.dataset.messageId || role + '-' + index,
        role,
        text,
        ...(inlineAssets.length ? { inlineAssets } : {}),
        ...(attachments.length ? { attachments } : {})
      });
    }
  }
  const active = [...document.querySelectorAll(stopSelector)].some(visible);
  const modelBtn = modelSel ? [...document.querySelectorAll(modelSel)].find(visible) : null;
  const model = modelBtn ? (modelBtn.innerText || modelBtn.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  const canRegenerate = Boolean(!active && regenSel && [...document.querySelectorAll(regenSel)].some(visible));
  return { url: location.origin + location.pathname, composer, login, active, title, model, canRegenerate, messages };
}
