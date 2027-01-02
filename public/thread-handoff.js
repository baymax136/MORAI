import { maxDocumentBytes } from './attachment-types.js';
import { localizeError } from './error-text.js';
import { iconButton } from './icons.js';
import { t } from './i18n.js';

const sourcePrefix = 'MORAI 会话交接\n原会话：';
const attachmentName = 'MORAI 会话交接.md';
const inlineLimit = 6000;

export function handoffSourceLink(text) {
  if (typeof text !== 'string' || !text.startsWith(sourcePrefix)) return;
  const boundary = text.indexOf('\n', sourcePrefix.length);
  if (boundary < 0) return;
  const value = text.slice(sourcePrefix.length, boundary);
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.pathname !== '/') return;
    if (!url.searchParams.get('thread') && !(url.searchParams.get('mode') === 'chatgpt' && url.searchParams.get('chat'))) return;
    return { head: sourcePrefix, label: value, url: url.href, tail: text.slice(boundary) };
  } catch { /* Leave invalid links as plain text. */ }
}

export function handoffButton(sources, readText, open) {
  const button = iconButton('handoff', t('交给另一个助手'));
  function selectedText() {
    const selection = document.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return '';
    const range = selection.getRangeAt(0);
    const inside = sources.some(source => source.contains(range.startContainer) && source.contains(range.endContainer));
    return inside ? selection.toString() : '';
  }

  let beforeFocus = '';
  button.addEventListener('pointerdown', () => { beforeFocus = selectedText(); });
  button.addEventListener('pointercancel', () => { beforeFocus = ''; });
  button.addEventListener('click', event => {
    const excerpt = (event.detail ? beforeFocus : '') || selectedText();
    beforeFocus = '';
    const text = excerpt.trim() ? excerpt : readText();
    if (text?.trim()) open(text, Boolean(excerpt.trim()));
  });
  return button;
}

function field(label, control) {
  const wrapper = document.createElement(control.matches('select, textarea') ? 'label' : 'div');
  wrapper.className = 'handoff-field';
  const caption = document.createElement('span');
  caption.textContent = t(label);
  wrapper.append(caption, control);
  return wrapper;
}

export function openHandoffSheet({ showSheet, source, targets, listThreads, enqueue, onQueued }) {
  const content = showSheet(t('交给另一个助手'));
  if (!targets.length) {
    content.textContent = t('这台电脑暂无可接收交接的其他助手。');
    return;
  }

  const form = document.createElement('form');
  form.className = 'handoff-form';
  const agent = document.createElement('select');
  agent.add(new Option(t('请选择助手'), ''));
  for (const target of targets) agent.add(new Option(target.label, target.id));
  const thread = document.createElement('select');
  const link = document.createElement('a');
  link.textContent = source.title || t('打开原会话');
  link.href = source.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const excerpt = document.createElement('textarea');
  excerpt.value = source.text;
  excerpt.rows = 8;
  excerpt.spellcheck = false;
  excerpt.classList.toggle('handoff-diff', Boolean(source.path));
  const status = document.createElement('p');
  status.className = 'subtext';
  status.setAttribute('role', 'status');
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'action-button';
  retry.textContent = t('重试');
  const send = document.createElement('button');
  send.type = 'submit';
  send.className = 'action-button primary';
  send.textContent = t('确认发送');
  const sourceInfo = [field('原会话', link)];
  if (source.path) {
    const path = document.createElement('code');
    path.textContent = source.path;
    sourceInfo.push(field('文件路径', path));
  }
  form.append(field('目标助手', agent), field('目标会话', thread), ...sourceInfo, field('交接内容（可编辑）', excerpt));
  if (source.partial) {
    const hint = document.createElement('p');
    hint.className = 'subtext';
    hint.textContent = t('预览包含已加载的内容。返回原会话可加载更多。');
    form.append(hint);
  }
  form.append(status, retry, send);
  content.append(form);

  const header = [sourcePrefix + source.url, source.title && `会话标题：${source.title.replace(/\s+/g, ' ').slice(0, 200)}`,
    source.path && `变更文件：${source.path}`].filter(Boolean).join('\n');
  let choices = [];
  let load;
  let closed = false;
  let submitting = false;
  let message = '';
  let loadFailed = false;

  function update() {
    const text = header + '\n\n' + excerpt.value;
    const attach = text.length > inlineLimit;
    const tooLarge = attach && new Blob([text]).size > maxDocumentBytes;
    agent.disabled = excerpt.disabled = submitting;
    thread.disabled = submitting || !choices.length;
    send.disabled = submitting || !thread.value || !excerpt.value.trim() || tooLarge;
    retry.hidden = !loadFailed;
    status.textContent = message || (tooLarge ? t('交接内容超过附件大小限制，请缩小选择范围。')
      : attach ? t('长内容将作为 Markdown 附件随消息发送。') : '');
    status.hidden = !status.textContent;
    return { text, attach };
  }

  async function loadChoices() {
    load?.abort();
    choices = [];
    loadFailed = false;
    message = '';
    thread.replaceChildren(new Option(t('请选择会话'), ''));
    if (!agent.value) return void update();
    const controller = load = new AbortController();
    message = t('正在加载目标会话…');
    update();
    try {
      const rows = await listThreads(agent.value, controller.signal);
      if (controller.signal.aborted) return;
      choices = rows;
      for (const row of choices) {
        thread.add(new Option([row.title || row.id, row.workspace || row.cwd].filter(Boolean).join(' · '), row.id));
      }
      message = choices.length ? '' : t('该助手还没有可选会话。');
    } catch (error) {
      if (controller.signal.aborted) return;
      message = localizeError(error, t('加载目标会话失败，请重试。'));
      loadFailed = true;
    }
    update();
  }

  agent.addEventListener('change', loadChoices);
  retry.addEventListener('click', loadChoices);
  thread.addEventListener('change', update);
  excerpt.addEventListener('input', update);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (send.disabled || !choices.some(row => row.id === thread.value)) return;
    const { text, attach } = update();
    const target = { agentId: agent.value, threadId: thread.value };
    const files = attach ? [{ file: new File([text], attachmentName, { type: 'text/markdown' }) }] : [];
    submitting = true;
    message = t('正在加入发送队列…');
    update();
    let id;
    try {
      id = await enqueue(target, attach ? `${header}\n\n交接内容见附件「${attachmentName}」。` : text, files);
    } catch (error) {
      submitting = false;
      message = localizeError(error, t('交接未能加入发送队列，请重试。'));
      update();
      return;
    }
    if (!closed) onQueued(target, id);
  });
  void loadChoices();
  return () => {
    closed = true;
    load?.abort();
  };
}
