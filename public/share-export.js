import * as messageView from './message.js';
import { localizeError } from './error-text.js';
import { t } from './i18n.js';
import { openShareLinks } from './share-links.js';

const { element, formatStatus, formatTime, renderMarkdown } = messageView;

function sanitizeFilename(name) {
  return String(name || 'morai-chat')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64) || 'morai-chat';
}

export function buildThreadMarkdown({ title, agentLabel, model, workspace, rows }) {
  const lines = [
    `# ${title || 'MORAI 对话记录'}`,
    '',
    `- 客户端：${agentLabel || 'MORAI'}`,
    model ? `- 模型：${model}` : '',
    workspace ? `- 工作区：${workspace}` : '',
    `- 导出时间：${new Date().toLocaleString('zh-CN')}`,
    '',
    '---',
    ''
  ].filter(v => v !== '');

  for (const row of rows || []) {
    for (const item of row.items || []) {
      const ts = item.timestamp ? ` (${formatTime(item.timestamp, true)})` : '';
      if (item.kind === 'userMessage' && item.text) {
        lines.push(`### 用户${ts}`, '', item.text.trim(), '');
      } else if (item.kind === 'agentMessage' && item.text) {
        const tag = item.phase === 'commentary' ? '过程说明' : '助手回复';
        lines.push(`### ${tag}${ts}`, '', item.text.trim(), '');
      } else if (item.kind === 'fileChange' && Array.isArray(item.changes) && item.changes.length) {
        const list = item.changes.map(c => `- \`${c.path}\` (+${c.added || 0} / -${c.removed || 0})`).join('\n');
        lines.push(`> **文件变更**\n>\n${list.split('\n').map(l => '> ' + l).join('\n')}`, '');
      } else if (item.kind === 'commandExecution' && item.text) {
        lines.push(`> **运行命令**：\`${item.text.slice(0, 180)}\`（${formatStatus(item.status) || '完成'}）`, '');
      }
    }
  }
  return lines.join('\n');
}

export function downloadMarkdownFile(filename, markdown) {
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = sanitizeFilename(filename) + '.md';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function shareMessageLabel(item) {
  if (item.kind === 'userMessage') return t('提问');
  return t(item.phase === 'commentary' ? '过程说明' : '助手回复');
}

function shareMessages(rows, textOnly = false) {
  return rows.flatMap(row => {
    if (row.turn?.queued) return [];
    let prompt;
    return (row.items ?? []).flatMap(item => {
      if (textOnly && !item.text?.trim()) return [];
      if (item.kind === 'userMessage') {
        const text = item.text?.trim() ? item.text : [
          ...(item.questionReplies ?? []).map(({ question, answer }) => `${question}：${answer}`),
          ...(item.references ?? []).map(({ label }) => label).filter(Boolean)
        ].join('\n');
        prompt = text || item.attachments?.length ? { ...item, text } : undefined;
        return prompt ? [{ item: prompt }] : [];
      }
      if (item.kind === 'agentMessage' && (item.text?.trim() || item.html || item.attachments?.length)) {
        return [{ item: { ...item, text: item.text ?? '' }, prompt }];
      }
      return [];
    });
  });
}

const shareTooLong = '所选内容太长，无法生成单张图片，请缩小导出范围。';
let shareStyles;

function loadShareStyles() {
  shareStyles ??= new Promise((resolve, reject) => {
    const css = element('link');
    css.rel = 'stylesheet';
    css.href = '/share-render.css';
    css.onload = resolve;
    css.onerror = () => {
      css.remove();
      shareStyles = undefined;
      reject(new Error('无法加载长图排版样式。'));
    };
    document.head.append(css);
  });
  return shareStyles;
}

function shareImage(source, label) {
  const img = element('img');
  img.alt = label;
  img.dataset.shareSource = source;
  return img;
}

function appendShareAttachments(section, files) {
  if (!files?.length) return;
  const attachments = element('div', '', 'share-render-attachments');
  for (const file of files) {
    const name = file.name || t(file.kind === 'image' ? '图片' : '未命名附件');
    if (file.kind === 'image' && file.url) {
      const frame = element('div', '', 'share-render-photo');
      frame.append(shareImage(file.url, name));
      attachments.append(frame);
    } else {
      attachments.append(element('span', t('附件：{name}', { name }), 'share-render-file'));
    }
  }
  section.append(attachments);
}

async function loadShareImages(card, resources) {
  const images = [...card.querySelectorAll('img')];
  await Promise.all(images.map(async img => {
    const source = img.dataset.shareSource || img.__moraiApiSrc;
    try {
      const url = new URL(source, document.baseURI);
      if (!['https:', 'http:', 'blob:', 'data:'].includes(url.protocol)) throw new Error();
      if (url.protocol === 'data:') {
        if (!url.href.startsWith('data:image/')) throw new Error();
        img.src = url.href;
      } else {
        if (!resources.has(url.href)) {
          const cached = window.__moraiRelay?.cachedImage?.(url.href);
          resources.set(url.href, fetch(cached || url, {
            signal: AbortSignal.timeout(12_000),
            referrerPolicy: 'no-referrer'
          }).then(async response => {
            if (!response.ok) throw new Error();
            return URL.createObjectURL(await response.blob());
          }));
        }
        img.src = await resources.get(url.href);
      }
      await img.decode();
    } catch {
      const placeholder = element('span', t('图片无法加载：{name}', {
        name: img.alt || t('图片')
      }), 'share-render-image-placeholder');
      (img.closest('.markdown-image-link') ?? img).replaceWith(placeholder);
    }
  }));
}

export async function renderShareCardBlob({ title, agentLabel, model, messages, dark = false }) {
  const maxHeight = 16_384;
  const maxPixels = 16_000_000;
  const minScale = 0.5;
  const [{ default: capture }] = await Promise.all([import('/vendor/html2canvas-pro.js'), loadShareStyles()]);

  const stage = element('div', '', 'share-render-stage');
  stage.inert = true;
  stage.setAttribute('aria-hidden', 'true');
  const card = element('article', '', 'share-render-card');
  if (dark) card.dataset.theme = 'dark';
  stage.append(card);

  const header = element('header', '', 'share-render-header');
  header.append(
    element('p', ['MORAI', agentLabel || t('AI 助手'), model].filter(Boolean).join(' · ')),
    element('h1', title || t('MORAI 对话分享'))
  );
  card.append(header);

  const markdownRenders = [];
  for (const item of messages) {
    const user = item.kind === 'userMessage';
    const section = element('section', '', 'share-render-message');
    if (user) section.dataset.user = 'true';
    section.append(element('h2', shareMessageLabel(item)));
    if (item.text || (!user && item.html)) {
      const body = element('div', '', user ? 'share-render-user-text' : 'markdown');
      section.append(body);
      if (user) {
        body.textContent = item.text;
      } else {
        markdownRenders.push(item.html && messageView.renderMessageMarkup
          ? messageView.renderMessageMarkup(body, item.html)
          : renderMarkdown(body, item.text));
        for (const img of body.querySelectorAll('img[src]')) {
          img.dataset.shareSource = img.getAttribute('src');
          img.removeAttribute('src');
          img.loading = 'eager';
        }
      }
    }
    appendShareAttachments(section, item.attachments);
    card.append(section);
  }
  card.append(element('footer', t('由 MORAI 生成 · {date}', { date: new Date().toLocaleString() })));
  const resources = new Map();
  document.body.append(stage);
  try {
    await Promise.all([loadShareImages(card, resources), ...markdownRenders]);
    await document.fonts?.ready;

    const { width, height } = card.getBoundingClientRect();
    const outputHeight = Math.ceil(height);
    const scale = Math.min(2, maxHeight / outputHeight, Math.sqrt(maxPixels / (width * outputHeight)));
    if (scale < minScale) throw new Error(shareTooLong);
    const canvas = await capture(card, {
      backgroundColor: null,
      height: outputHeight,
      scale,
      logging: false,
      onclone: (_doc, copy) => { copy.parentElement.style.left = '0'; },
      ignoreElements: node => node.parentElement === document.body && node !== stage &&
        !['LINK', 'STYLE'].includes(node.tagName)
    });
    return await new Promise((resolve, reject) => {
      canvas.toBlob(blob => {
        if (blob) resolve(blob);
        else reject(new Error('无法生成分享图片，请缩小导出范围后重试。'));
      }, 'image/png');
    });
  } finally {
    stage.remove();
    for (const resource of resources.values()) void resource.then(URL.revokeObjectURL, () => {});
  }
}

export function openShareCardSheet({ showSheet, title, agentLabel, model, rows, cursor, loadOlder, readText, dark,
  link = false, api, current }) {
  const content = showSheet(link ? '分享会话链接' : '生成分享长图');
  const form = element('form', '', 'create-form');
  const start = element('select');
  const end = element('select');
  for (const [label, select] of [['起始消息', start], ['结束消息', end]]) {
    const field = element('label', label, 'create-field');
    field.append(select);
    form.append(field);
  }

  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  const older = element('button', '加载更早消息', 'action-button');
  older.type = 'button';
  const generate = element('button', link ? '核对分享内容' : '生成长图', 'action-button primary');
  generate.type = 'submit';
  const controls = element('div', '', 'share-card-actions');
  controls.append(older, generate);
  form.append(controls);
  const actions = element('div', '', 'share-card-actions');
  actions.hidden = true;
  const imgWrap = element('div', '', 'share-card-preview');
  content.append(form, status, actions, imgWrap);

  let messages = shareMessages(rows, link);
  let objectUrl = '';
  let busy = false;
  let dismissed = false;
  const filename = sanitizeFilename(title || 'morai-share') + '.png';

  function clearImage() {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = '';
    imgWrap.replaceChildren();
    actions.replaceChildren();
    actions.hidden = true;
  }

  function updateControls() {
    const invalid = start.selectedIndex > end.selectedIndex;
    start.disabled = end.disabled = busy || !messages.length;
    older.disabled = busy;
    older.hidden = !cursor;
    generate.disabled = busy || !messages.length || invalid;
  }

  function selectedMessages() {
    const first = start.selectedIndex;
    const last = end.selectedIndex;
    if (first < 0 || first > last) return [];
    const selected = messages.slice(first, last + 1).map(({ item }) => item);
    const prompt = messages[first].prompt;
    if (!link && prompt) selected.unshift(prompt);
    return selected;
  }

  function showSelection() {
    const selected = selectedMessages();
    const userCount = selected.filter(item => item.kind === 'userMessage').length;
    status.textContent = !messages.length ? '当前对话暂无可导出的文字消息。'
      : !selected.length ? '结束消息须在起始消息处或之后。'
      : `已选 ${selected.length} 条消息，含 ${userCount} 条你的消息`;
    updateControls();
  }

  function setOptions(first, last) {
    start.replaceChildren();
    end.replaceChildren();
    for (const [index, { item }] of messages.entries()) {
      const preview = Array.from(item.text.trim().replace(/\s+/g, ' ') ||
        (item.attachments ?? []).map(file => file.name || t('图片')).join('、'));
      const label = `${index + 1} · ${shareMessageLabel(item)} · ${preview.slice(0, 48).join('')}${preview.length > 48 ? '…' : ''}`;
      start.add(new Option(label));
      end.add(new Option(label));
    }
    start.selectedIndex = first;
    end.selectedIndex = last;
    showSelection();
  }

  function selectLatest() {
    const last = messages.length - 1;
    const latestQuestion = messages.findLastIndex(({ item }) => item.kind === 'userMessage');
    setOptions(latestQuestion < 0 ? last : latestQuestion, last);
  }

  for (const select of [start, end]) {
    select.addEventListener('change', () => {
      clearImage();
      showSelection();
    });
  }
  older.addEventListener('click', async () => {
    if (busy || !cursor) return;
    busy = true;
    updateControls();
    clearImage();
    status.textContent = '正在加载更早消息…';
    try {
      const page = await loadOlder(cursor);
      if (dismissed) return;
      cursor = page.cursor;
      const previous = shareMessages(page.rows, link);
      const hadMessages = messages.length > 0;
      messages = [...previous, ...messages];
      if (hadMessages) setOptions(start.selectedIndex + previous.length, end.selectedIndex + previous.length);
      else selectLatest();
    } catch (error) {
      if (!dismissed) status.textContent = localizeError(error, '加载更早消息失败，请重试。');
    } finally {
      busy = false;
      if (!dismissed) updateControls();
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (generate.disabled) return;
    const selected = selectedMessages();
    busy = true;
    updateControls();
    clearImage();
    status.textContent = link ? '正在读取所选消息…' : '正在绘制分享长图…';
    try {
      const fullMessages = await Promise.all(selected.map(async item => {
        if (item.text.length >= (item.textLength ?? 0)) return item;
        let text = item.text;
        while (text.length < item.textLength) {
          const page = await readText(item.id, text.length);
          if (dismissed) return item;
          if (!page?.text) throw new Error('部分消息读取失败，请重试。');
          text += page.text;
        }
        return { ...item, text, html: undefined };
      }));
      if (dismissed) return;
      if (link) {
        openShareLinks({ api, current: () => !dismissed && current(), messages: fullMessages });
        showSelection();
        return;
      }
      const blob = await renderShareCardBlob({ title, agentLabel, model, messages: fullMessages, dark });
      if (dismissed) return;
      objectUrl = URL.createObjectURL(blob);
      const img = element('img');
      img.src = objectUrl;
      img.alt = t('对话分享长图');
      const openImage = element('a');
      openImage.href = objectUrl;
      openImage.target = '_blank';
      openImage.rel = 'noopener';
      openImage.setAttribute('aria-label', '查看原尺寸长图');
      openImage.append(img);
      imgWrap.append(openImage);

      const downloadBtn = element('a', '保存 PNG 长图', 'action-button primary');
      downloadBtn.href = objectUrl;
      downloadBtn.download = filename;
      actions.append(downloadBtn);

      if (navigator.canShare && typeof File === 'function') {
        const file = new File([blob], filename, { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) {
          const shareBtn = element('button', '系统分享', 'action-button');
          shareBtn.type = 'button';
          shareBtn.addEventListener('click', () => void navigator.share({ files: [file], title: title || 'MORAI 分享' }).catch(() => {}));
          actions.append(shareBtn);
        }
      }
      const userCount = fullMessages.filter(item => item.kind === 'userMessage').length;
      status.textContent = `长图已生成，包含 ${fullMessages.length} 条消息，其中 ${userCount} 条是你发送的。`;
      actions.hidden = false;
    } catch (error) {
      if (!dismissed) {
        clearImage();
        status.textContent = localizeError(error, link ? '读取分享内容失败。' : '生成分享长图失败。');
      }
    } finally {
      busy = false;
      if (!dismissed) updateControls();
    }
  });

  selectLatest();
  return () => {
    dismissed = true;
    clearImage();
  };
}

export function openSubagentsSheet({ showSheet, api, agentBase, threadId }) {
  const content = showSheet('子代理列表');
  const status = element('p', '正在读取本会话派生的子代理…', 'subtext');
  const list = element('div', '', 'subagents-list');
  const detail = element('div', '', 'subagent-detail');
  detail.hidden = true;
  content.append(status, list, detail);

  async function viewSubagent(sub) {
    detail.hidden = false;
    list.hidden = true;
    status.textContent = `正在加载子代理「${sub.name || sub.title}」的轨迹…`;
    detail.replaceChildren();
    const backBtn = element('button', '← 返回子代理列表', 'action-button');
    backBtn.type = 'button';
    backBtn.dataset.backButton = '';
    backBtn.addEventListener('click', () => {
      detail.hidden = true;
      list.hidden = false;
      status.textContent = '';
    });
    detail.append(backBtn);
    try {
      const data = await api(`${agentBase()}/threads/${threadId}/subagents/${encodeURIComponent(sub.id)}`);
      status.textContent = '';
      const header = element('div', '', 'subagent-detail-head');
      header.append(
        element('strong', sub.title || sub.name || '子代理'),
        element('small', `${(data.turns || []).length} 轮 · ${(data.items || []).length} 项记录`, 'subtext')
      );
      detail.append(header);
      const items = data.items || [];
      if (!items.length) {
        detail.append(element('p', '该子代理暂无可读消息记录。', 'subtext'));
        return;
      }
      const feed = element('div', '', 'subagent-feed');
      for (const item of items) {
        if (item.kind === 'userMessage' && item.text) {
          const card = element('div', '', 'subagent-msg user');
          card.append(element('small', '任务指令', 'subagent-role'), element('p', item.text));
          feed.append(card);
        } else if (item.kind === 'agentMessage' && item.text) {
          const card = element('div', '', 'subagent-msg assistant');
          card.append(element('small', item.phase === 'commentary' ? '过程说明' : '子代理回复', 'subagent-role'));
          const body = element('div', '', 'markdown');
          renderMarkdown(body, item.text);
          card.append(body);
          feed.append(card);
        } else if (item.kind === 'tool' || item.kind === 'commandExecution') {
          const line = element('p', `工具：${item.label || item.kind}${item.summary ? ' · ' + item.summary : ''}（${formatStatus(item.status) || '已完成'}）`, 'subtext');
          feed.append(line);
        }
      }
      detail.append(feed);
    } catch (err) {
      status.textContent = localizeError(err, '读取子代理轨迹失败。');
    }
  }

  void api(`${agentBase()}/threads/${threadId}/subagents`).then(data => {
    const subs = data.subagents || [];
    if (!subs.length) {
      status.textContent = '当前会话没有检测到派生的子代理记录。';
      return;
    }
    status.textContent = `共 ${subs.length} 个子代理，点击可查看完整执行轨迹`;
    for (const sub of subs) {
      const btn = element('button', '', 'subagent-card');
      btn.type = 'button';
      const head = element('div', '', 'subagent-card-head');
      const badge = element('span', sub.running ? '运行中' : formatStatus(sub.status) || '已完成', 'session-mcp-badge');
      badge.dataset.status = sub.running ? 'loaded' : (sub.status === 'failed' ? 'failed' : '');
      head.append(element('strong', sub.title || sub.name || sub.id), badge);
      btn.append(head);
      if (sub.preview) btn.append(element('p', sub.preview, 'subtext'));
      const meta = [sub.name && sub.name !== sub.title ? sub.name : '', sub.stepCount ? `${sub.stepCount} 步` : '', sub.updatedAt ? formatTime(sub.updatedAt, true) : ''].filter(Boolean).join(' · ');
      if (meta) btn.append(element('small', meta, 'subtext'));
      btn.addEventListener('click', () => void viewSubagent(sub));
      list.append(btn);
    }
  }).catch(err => {
    status.textContent = localizeError(err, '读取子代理列表失败。');
  });
}
