// Runs inside the selected renderer. Resolve the selection and act in the same
// task, so a stale sidebar entry cannot redirect a send to another chat.
export function inspectChat({ id, action = 'read', key, text, url }) {
  if (location.href !== url) return { error: '窗口已切换，请刷新会话。' };
  const wb = id === 'workbuddy';
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const all = (selector, root = document) => Array.from(root.querySelectorAll(selector)).filter(visible);
  const unique = selector => {
    const matches = all(selector);
    return matches.length === 1 ? matches[0] : null;
  };
  const clean = value => (value || '').replace(/[\u200b\ufeff]/g, '').replace(/\r\n?/g, '\n').trim();
  const read = el => clean(el?.innerText || el?.textContent);
  const editor = unique(wb
    ? '.cr-input-container [contenteditable=true][role=textbox], .cr-input-editor-host [contenteditable=true]'
    : '[data-testid=chat_input_input] [contenteditable=true], textarea[data-testid=chat_input_input]');
  const stop = unique(wb ? 'button.cr-send-button--stop, .cr-input-box button[aria-label="停止"]'
    : '[data-testid=chat_input_stop_button], [data-testid=stop_button], [data-testid=chat_input] button[aria-label="停止生成"]');
  const candidates = all(wb
    ? '.conversation-sidebar .conversation-agent-card, .conversation-sidebar .conversation-item'
    : '[data-testid=conversation-list-v2-item][data-conversation-id], [data-testid=chat_list_wrapper] [data-conversation-id], [data-testid=conversation-list-v2-flat] [data-conversation-id], [data-testid=conversation-item], a[href*="/chat/"][data-conversation-id]');
  const selected = '[aria-current=page], [aria-selected=true], [data-active=true], [data-conversation-active=true], [data-selected=true], [data-state=active]';
  const isSelected = el => el.matches(selected) || /(?:^|\s|--|__)(?:selected|active)(?:$|\s|[_-])/.test(el.className) ||
    /\bbg-[^\s:]+-selected\b/.test(el.className);
  const rows = [];
  for (const el of candidates) {
    if (candidates.some(parent => parent !== el && parent.contains(el))) continue;
    const card = el.querySelector('.conversation-agent-card') || el;
    const titleEl = card.querySelector('[data-testid="conversation-title"], [class*="title" i]:not([class*="titlePrefix"]):not([class*="titleTag"])') ||
      card.querySelector('[title]');
    const title = (read(titleEl) || card.title || read(card)).split('\n')[0].trim().slice(0, 200);
    if (!title) continue;
    const data = el.dataset;
    const nativeId = data.conversationId || data.sessionId || data.taskId || card.dataset.conversationId ||
      card.dataset.sessionId || card.dataset.taskId || data.id || card.dataset.id;
    const href = (card.closest('a') || card.querySelector('a'))?.getAttribute('href');
    const stable = nativeId || (href && href !== '#' && href !== '/' ? href : '');
    const active = isSelected(el) || isSelected(card) || wb && card.matches('.conversation-agent-card[class*="selected"]:not([class*="unselected"])') ||
      Boolean(el.querySelector(selected)) ||
      Boolean(nativeId && location.pathname.split('/').includes(nativeId));
    rows.push({ key: stable ? 'id:' + stable : 'title:' + title, title, active, card });
  }
  const matches = rows.filter(row => row.active);
  const active = matches.length === 1 ? matches[0].key : '';
  const count = key => rows.filter(row => row.key === key).length;
  if (action === 'select') {
    if (!key || count(key) !== 1) return { error: '未找到唯一会话，请在远程画面中选择。' };
    if (active !== key) rows.find(row => row.key === key).card.click();
    return { ok: true };
  }

  const loggedOut = !wb && Boolean(unique('[data-testid=to_login_button]'));
  const ready = Boolean(editor && !loggedOut && !editor.disabled && !editor.readOnly);
  const draft = () => editor?.hasAttribute('data-slate-editor')
    ? clean([...editor.querySelectorAll('p')].map(p => Array.from(p.querySelectorAll('[data-slate-string]'), el => el.textContent).join('')).join('\n'))
    : clean(editor?.value ?? editor?.innerText);
  if (['insert', 'submit', 'interrupt'].includes(action)) {
    if (matches.length > 1 || key !== active || (key && count(key) !== 1)) return { error: '桌面会话已切换，请重新选择目标会话。' };
    if (action === 'interrupt') {
      if (!stop || stop.disabled) return { error: '未找到可用的停止按钮。' };
      stop.click();
      return { ok: true };
    }
    if (!ready || stop || document.querySelector('[data-testid=message_text_content][data-streaming=true]')) return { error: '桌面输入框暂不可用，请检查是否正在回复、等待登录或弹窗确认。' };
    if (editor.querySelector('img, [contenteditable=false]:not([data-slate-placeholder])') || (draft() && draft() !== text)) {
      return { error: '桌面有未发送的草稿，请在远程画面中保留或清空后再发送。' };
    }
    if (action === 'insert') {
      if (!draft()) {
        editor.focus();
        if (document.activeElement !== editor || draft()) return { error: '输入框焦点已改变。' };
        const handled = editor.hasAttribute('data-slate-editor') && !editor.dispatchEvent(new InputEvent('beforeinput',
          { bubbles: true, cancelable: true, inputType: 'insertText', data: text }));
        if (!handled && !document.execCommand('insertText', false, text)) {
          return { error: '无法在桌面输入框中写入消息。' };
        }
      }
      return { ok: true };
    }
    if (draft() !== text) return { error: '输入内容已变化，请检查桌面草稿。' };
    const send = unique(wb
      ? 'button.cr-send-button:not(.cr-send-button--stop), .cr-input-box button[aria-label="发送"]'
      : '[data-testid=chat_input_send_button], [data-testid=send_button], [data-testid=chat_input] button[aria-label="发送"]');
    if (!send || send.disabled || send.getAttribute('aria-disabled') === 'true' || send.classList.contains('wb-button--disabled')) return { wait: true };
    if (document.querySelector('[role=dialog][aria-modal=true]:not([aria-hidden=true])')?.getClientRects().length) {
      return { error: '请先在远程画面中处理桌面弹窗。' };
    }
    send.click();
    return { ok: true };
  }

  const messages = [];
  if (action === 'read') {
    const nodes = all(wb
      ? '.cr-message-list .cr-user-content, .cr-message-list .cr-agent__content, .cr-message-list .cr-agent__body .cr-markdown'
      : '[data-testid=message-block-container], [data-message-id], [data-testid=message-content]');
    for (const node of nodes.slice(-180)) {
      if (nodes.some(parent => parent !== node && parent.contains(node))) continue;
      const role = node.dataset.messageRole || node.dataset.role || node.dataset.authorRole;
      const user = wb ? node.matches('.cr-user-content') : role === 'user' || node.dataset.isMine === 'true' ||
        Boolean(node.querySelector('[data-message-role=user], [data-testid=user-message], [data-testid=send_message]')) ||
        /(?:justify-end|user-message|message-user|self-end)/.test(node.className + ' ' + node.parentElement.className);
      const content = node.querySelector('[data-testid=message-content], [data-testid=message_content]') || node;
      const paragraphs = all('[data-testid=message_text_content]', content);
      const value = (paragraphs.length ? paragraphs.map(read).join('\n\n') : read(content)).slice(0, 32000);
      if (value) messages.push({ user, text: value, key: node.dataset.messageId || node.querySelector('[data-message-id]')?.dataset.messageId });
    }
  }
  return { rows: rows.map(({ key, title }) => ({ key, title })), active, ready, loggedOut,
    desktopPrompt: Boolean(all('[role=dialog][aria-modal=true]:not([aria-hidden=true])').length),
    busy: Boolean(stop || document.querySelector('[data-testid=message_text_content][data-streaming=true]')),
    empty: Boolean(editor && !draft()), messages, ambiguous: matches.length > 1 || Boolean(active && count(active) > 1) };
}
