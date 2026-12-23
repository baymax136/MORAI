import { chromium } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { validateThreadSettings } from './settings-catalog.mjs';
import { createRemoteVideo } from './remote-video.mjs';
import { locateWindowsCapture, windowsCaptureBinary, windowsCaptureForeground } from './windows-capture.mjs';
import { cdpSendUnconfirmed, sha256 } from './saved-send.mjs';
import { inspectRequests } from './cdp-requests.mjs';
import { pendingAction, pendingRequest } from './conversation-activity.mjs';
import { pendingQuestions, answerPayload, questionReplies, questionReplyView } from './questions.mjs';
import { publicThreadGoal } from './thread-goal.mjs';
import { remoteCaptureMaxSize, remoteVideoRates } from '../public/remote-video.js';
import { localizeTurnError } from '../public/error-text.js';

const threadIdPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const composer = '[data-codex-composer-root] [data-composer-input] :is([contenteditable="true"], textarea)';

const labels = {
  send: ['send', 'send message', 'steer', 'queue', '发送', '发送消息', '引导', '加入队列', '排队'],
  steer: ['steer', '引导'],
  queue: ['queue', '加入队列', '排队'],
  stop: ['stop', 'stop generation', '停止', '停止生成', '停止运行'],
  accept: ['allow once', 'approve once', '允许一次', '批准一次', '仅允许一次', '仅本次允许'],
  acceptForSession: ['allow this conversation', 'allow for this chat', 'allow for this session', 'approve for this session', '允许此对话', '允许在此对话中使用', '允许本次对话', '本次会话允许'],
  alwaysAllow: ['always allow', '始终允许', '总是允许'],
  decline: ['deny', 'decline', 'reject', '拒绝', '不允许']
};

const permissionModes = {
  manual: ['ask for approval', 'default permissions', 'manual', '请求批准', '请求审批', '征求批准', '询问审批', '默认权限', '手动'],
  'auto-review': ['approve for me', 'auto-review', 'auto', '替我批准', '替我审批', '为我审批', '帮我批准', '自动审核', '自动审批', '自动'],
  'full-access': ['full access', '完全访问', '完整访问', '完全访问权限', '完整访问权限'],
  custom: ['custom (config.toml)', 'custom', '自定义 (config.toml)', '自定义（config.toml）', '自定义']
};

const settings = { format: threadIdPattern.source, composer, labels, permissionModes };
const error = (message, status = 409) => Object.assign(new Error(message), { status });

export function effortOrder(model, panel) {
  if (panel?.slider?.options?.length) return panel.slider.options;
  return panel?.slider?.max + 1 === model.efforts.length ? model.efforts :
    model.efforts.filter(effort => effort !== 'max' || !model.efforts.includes('ultra'));
}

export function cdpDesktopEndpoint(value) {
  if (!value) return;
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.pathname !== '/' || url.username || url.password || url.hash || url.search) {
    throw new Error('桌面 CDP 必须使用带端口的本机回环 HTTP 地址。');
  }
  return url.origin;
}

function desktopPage(url) {
  if (!URL.canParse(url)) return false;
  const page = new URL(url);
  return page.protocol === 'app:' && page.hostname === '-';
}

function initialWindowRoute(url) {
  return desktopPage(url) ? new URL(url).searchParams.get('initialRoute') : undefined;
}

// This function runs in the renderer. Read only the displayed conversation and use its visible controls.
function inspectDesktop({ format, composer, labels, permissionModes, target, action, threadId, message, requestId, decision, turnId, image, draftId, immediate, permissionMode, modelValue, slash, nativePanel, references = [] }) {
  function desktopEffortOptions(picker) {
    const slider = picker.querySelector('[data-model-picker-power-slider]');
    const key = slider && Object.keys(slider).find(name => name.startsWith('__reactFiber$'));
    let fiber = key && slider[key];
    for (let depth = 0; fiber && depth < 16; depth++, fiber = fiber.return) {
      const options = fiber.memoizedProps?.options;
      if (Array.isArray(options) && options.length && options.every(option => typeof option?.id === 'string' && option.id.includes(':'))) {
        return options.map(option => option.id.split(':').at(-1));
      }
    }
    return [];
  }
  if (location.protocol + '//' + location.host !== target) return { issue: '当前窗口已离开 Codex 桌面。' };
  const pattern = new RegExp(format, 'i');
  const localId = value => typeof value === 'string' && pattern.test(value) ? value.toLowerCase() : null;
  const hiddenSurface = '[hidden], [inert], [aria-hidden="true"], [data-app-shell-active-page="false"]';
  const visible = element => Boolean(element?.getClientRects().length && getComputedStyle(element).visibility === 'visible' &&
    !element.closest(hiddenSurface));
  // Codex can mount a separate conversation in its right-hand pane.
  const mainVisible = element => visible(element) && !element.closest('[data-app-shell-focus-area="right-panel"]');
  const fixedText = (element, limit = 240) => (element?.innerText || '').trim().slice(0, limit);
  const normalize = text => text.trim().replace(/\s+/g, ' ');
  function label(node) {
    const explicit = node.getAttribute('aria-label');
    if (explicit) return normalize(explicit).toLowerCase();
    const copy = node.cloneNode(true);
    copy.querySelectorAll('kbd, [aria-hidden="true"]').forEach(hint => hint.remove());
    return normalize(copy.textContent || node.title || '').toLowerCase();
  }
  const enabled = node => visible(node) && !node.matches(':disabled, [aria-disabled="true"]');
  const result = value => ({ value });
  const fail = (issue, code) => ({ issue, code });
  const messageControls = 'button, [role="button"]';
  const messageDecorations = '[data-conversation-role], .sr-only, [hidden], [role="tooltip"]';
  const messageChrome = messageDecorations + ', ' + messageControls;
  const mentionMarkup = '[plugin-mention-path], [skill-mention-path], [data-prompt-link-href^="plugin://"], ' +
    '[data-prompt-link-label^="$"][data-prompt-link-href], a[href^="plugin://"]';
  const nativeKind = { plugin: 'pluginMention', skill: 'skillMention' };

  function messageText(node, ignored = messageChrome) {
    if (node.matches(ignored)) return '';
    if (!node.querySelector(ignored)) return node.innerText;
    return [...node.childNodes].map(child => {
      if (child.nodeType === Node.TEXT_NODE) return child.textContent;
      if (!(child instanceof HTMLElement) || child.matches(ignored)) return '';
      const { display, visibility } = getComputedStyle(child);
      if (visibility !== 'visible' || child.closest(hiddenSurface) ||
          (display !== 'contents' && !child.getClientRects().length)) return '';
      if (child.matches('br')) return '\n';
      return messageText(child, ignored) + (display === 'contents' || display.startsWith('inline') ? '' : '\n');
    }).join('');
  }

  function localThread(href) {
    if (!href) return null;
    try {
      const url = new URL(href, location.href);
      const localLink = url.protocol === 'app:' && url.hostname === '-';
      const deepLink = url.protocol === 'codex:' && url.hostname === 'threads';
      if (!localLink && !deepLink) return null;
      const route = localLink ? (url.hash.startsWith('#/local/') ? url.hash.slice(1) : url.pathname) : '/local' + url.pathname;
      const id = route.split('?')[0].match(/^\/local\/([^/]+)\/?$/)?.[1];
      const host = url.searchParams.get('hostId') || new URLSearchParams(route.split('?')[1]).get('hostId');
      return !host || host === 'local' ? localId(id) : null;
    } catch { return null; }
  }

  const rowMarker = 'data-app-action-sidebar-thread-';
  const nativeSelector = `[${rowMarker}row]`;
  const navigating = action === 'locate' || action === 'open';
  const scopedRead = action === 'read' && Boolean(threadId);
  function nativeThreadId(row) {
    const key = row.getAttribute(rowMarker + 'id');
    if (!key?.startsWith('local:')) return null;
    const value = key.slice('local:'.length);
    const id = localId(value);
    if (id) return id;
    // A new conversation can keep its temporary client key after it has
    // been saved. The stable ID is on the row itself, not a child action.
    const temporary = 'client-new-thread:';
    if (!value.startsWith(temporary) || !localId(value.slice(temporary.length)) ||
        row.getAttribute(rowMarker + 'kind') !== 'local' || row.getAttribute(rowMarker + 'host-id') !== 'local') return null;
    return localId(row.getAttribute('data-sidebar-archive-thread-id'));
  }
  function rowControl(row, id) {
    // Current Codex uses the row itself as a button. Its child buttons pin or archive.
    const selector = 'button[data-interactive-row-button], [role="button"][data-interactive-row-button], a[data-interactive-row-link], a[href]';
    const safe = node => enabled(node) && !node.matches('[aria-haspopup]:not([aria-haspopup="false"]), [data-disabled]:not([data-disabled="false"])') &&
      (!node.hasAttribute('href') || localThread(node.getAttribute('href')) === id);
    if (!safe(row)) return;
    if (row.matches('button, [role="button"], a[data-interactive-row-link], a[href]')) return row;
    const controls = [...row.querySelectorAll(selector)].filter(node =>
      node.closest(nativeSelector) === row && safe(node));
    if (controls.length === 1) return controls[0];
  }
  const nativeRows = [...document.querySelectorAll(`[data-sidebar-navigation-root] ${nativeSelector}`)].flatMap(row => {
    const field = name => row.getAttribute(rowMarker + name);
    const id = nativeThreadId(row);
    const selected = field('selected') === 'true';
    if ((navigating || scopedRead) && !selected && id !== threadId) return [];
    if (!id || field('kind') !== 'local' || field('host-id') !== 'local' || !mainVisible(row)) return [];
    const active = field('active');
    return [{ id, row, selected, title: field('title')?.trim().slice(0, 240),
      pinned: field('pinned') === 'true', running: active === 'true' ? true : active === 'false' ? false : undefined }];
  });
  const links = [...document.querySelectorAll('[data-sidebar-navigation-root] a[href], [data-sidebar-cycle-item] a[href], ' +
    'a[data-sidebar-cycle-item][href], a[aria-current="page"][href]')].flatMap(link => {
    const id = localThread(link.getAttribute('href'));
    if (!id || !mainVisible(link) || link.closest(nativeSelector)) return [];
    return [{ id, row: link, selected: Boolean(link.closest('[aria-current="page"]')) }];
  });
  const rows = [...nativeRows, ...links];
  const currentRows = rows.filter(row => row.selected);
  const composerOwners = [...document.querySelectorAll('[data-request-input-activity-root] [data-above-composer-conversation-id]')]
    .filter(node => mainVisible(node.closest('[data-request-input-activity-root]')) &&
      !node.closest('[data-app-shell-active-page="false"], [data-app-shell-focus-area="right-panel"]'))
    .map(node => localId(node.getAttribute('data-above-composer-conversation-id')));
  const identities = new Set([localThread(location.href), ...currentRows.map(row => row.id), ...composerOwners].filter(Boolean));
  const chatgptMode = [...document.querySelectorAll('button[aria-label]')].some(button =>
    /^(?:切换模式|Switch mode)[\s\S]*ChatGPT$/i.test(button.getAttribute('aria-label')) && mainVisible(button));
  const id = !chatgptMode && identities.size === 1 ? [...identities][0] : null;
  const menuKey = Symbol.for('morai.cdp.model-menu');
  function desktopDialogs() {
    const nodes = [...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')]
      .filter(node => mainVisible(node) && !node.closest('[data-state="closed"], [role="menu"]') &&
        getComputedStyle(node).opacity !== '0');
    return nodes.filter(node => !nodes.some(other => node !== other && node.contains(other)));
  }
  const opening = [...document.querySelectorAll('[data-thread-opening-skeleton]')].some(mainVisible);
  if (navigating) {
    const candidates = rows.filter(row => row.id === threadId);
    const blockedByDialog = desktopDialogs().length > 0;
    const selecting = currentRows.some(row => row.id === threadId) || !currentRows.length && identities.has(threadId);
    if (action === 'locate') return result({
      id, opening, chatgptMode, blockedByDialog, selecting, hasRow: candidates.length > 0,
      focused: document.hasFocus(), visible: !document.hidden
    });
    if (chatgptMode) return fail('桌面当前处于 ChatGPT 模式。', 'DESKTOP_MODE_MISMATCH');
    if (blockedByDialog) return fail('请先处理 Codex 弹窗。');
    if (id === threadId || selecting) return result(true);
    for (const { row } of candidates) {
      const control = rowControl(row, threadId);
      if (!control) continue;
      control.click();
      return result(true);
    }
    return fail('桌面侧栏没有可用的会话入口。', 'THREAD_NOT_VISIBLE');
  }
  // Only the subscribed thread needs transcript extraction and request inspection.
  if (scopedRead && (id !== threadId || opening)) {
    return result({ id, opening, blockedByDialog: !id && desktopDialogs().length > 0 });
  }
  // A modal can hide both the sidebar and composer. Only a step issued in this
  // document can authorize a prompt action while the normal identity is absent.
  if (action === 'model-prompt') {
    const lease = globalThis[menuKey];
    const { operation, version, buttonId } = modelValue;
    const conflicts = [...document.querySelectorAll('[data-app-action-sidebar-thread-selected="true"], [data-above-composer-conversation-id]')]
      .filter(node => !node.closest('[data-app-shell-active-page="false"], [data-app-shell-focus-area="right-panel"]'))
      .some(node => {
        const owner = localId(node.getAttribute('data-above-composer-conversation-id')) ?? nativeThreadId(node);
        return owner && owner !== threadId;
      });
    if (!lease || lease.operation !== operation || lease.id !== threadId || lease.href !== location.href ||
        chatgptMode || conflicts || identities.size > 1 || id && id !== threadId ||
        [...document.querySelectorAll('[data-thread-opening-skeleton]')].some(mainVisible)) return result({ invalid: true });
    const dialogs = desktopDialogs();
    if (!dialogs.length) {
      lease.prompt = undefined;
      return result(null);
    }
    const [dialog] = dialogs;
    const fallback = { title: '请在远程画面或电脑上处理 Codex 弹窗', buttons: [] };
    if (dialogs.length !== 1 || lease.before.has(dialog)) {
      lease.prompt = undefined;
      return result(fallback);
    }
    const heading = document.getElementById(dialog.getAttribute('aria-labelledby')) ??
      dialog.querySelector('h1,h2,h3,[role="heading"],[data-slot="dialog-title"]');
    const title = normalize(fixedText(heading) || dialog.getAttribute('aria-label') || dialog.innerText.split('\n')[0] || '');
    const controls = [...dialog.querySelectorAll('button,[role="button"]')].filter(visible);
    const names = controls.map(node => normalize(node.innerText?.trim() || node.getAttribute('aria-label') || node.title || ''));
    const text = normalize(dialog.innerText);
    const signature = JSON.stringify([title, text, names]);
    let prompt = lease.prompt;
    if (!prompt || prompt.dialog !== dialog || prompt.signature !== signature ||
        controls.some((node, i) => node !== prompt.controls[i])) {
      prompt = lease.prompt = { dialog, signature, controls, version: crypto.randomUUID(), keys: controls.map(() => crypto.randomUUID()) };
    }
    const hittable = node => {
      const box = node.getBoundingClientRect();
      return enabled(node) && !node.hasAttribute('data-disabled') &&
        node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    };
    const keep = '使用完整访问权限';
    const close = /^(关闭|关闭对话框|close|close dialog)$/i;
    const known = /^是否启用\s*Ultra\s*搭配完整访问权限[？?]$/i.test(title) &&
      names.includes(keep) && names.includes('继续') && new Set(names).size === names.length &&
      names.every(name => name === keep || name === '继续' || close.test(name)) && text.length <= 1200;
    const buttons = known && !prompt.used ? controls.flatMap((node, i) => hittable(node)
      ? [{ id: prompt.keys[i], label: names[i] }] : []) : [];
    const warning = '开启Ultra和完整访问权限后，Codex可在未经询问的前提下，运行命令、联网检索、编辑电脑内任意路径文件，同时启用深度推理。你可切换至管控更严格的权限模式，或使用完整访问权限。';
    const body = text.replace(title, '').trim().replace(/(使用完整访问权限\s*继续|继续\s*使用完整访问权限)$/, '').trim();
    const auto = known && lease.permission === 'full-access' && body.replace(/\s/g, '') === warning &&
      names.length <= 3 && buttons.length === controls.length && !dialog.querySelector('input,textarea,select,[contenteditable]');
    if (buttonId) {
      const choice = buttons.find(button => button.id === buttonId);
      if (!choice || version !== prompt.version || Date.now() >= lease.expires ||
          modelValue.automatic && (!auto || choice.label !== keep)) return result({ stale: true });
      prompt.used = true;
      controls[prompt.keys.indexOf(buttonId)].click();
      return result({ clicked: true });
    }
    return result(known ? { title, body, version: prompt.version, buttons, auto, used: prompt.used } : fallback);
  }
  const rowTitle = ({ title, row }) => title || fixedText(row.querySelector('[data-thread-title]') ?? row);
  const currentRow = currentRows[0] ?? rows.find(row => row.id === id);
  const currentTitle = currentRow ? rowTitle(currentRow) : '';
  const projectSelector = '[data-sidebar-project-container-id]:not([data-sidebar-project-drop-zone])';
  const projects = new Map(scopedRead ? [] : [...document.querySelectorAll(`[data-sidebar-navigation-root] ${projectSelector}`)].flatMap(group => {
    const id = group.getAttribute('data-sidebar-project-container-id');
    const kind = group.getAttribute('data-sidebar-project-kind');
    if (!id || id === 'pinned' || id === 'chats' || (kind && kind !== 'local') || !visible(group)) return [];
    const name = group.getAttribute('aria-label')?.trim() ||
      fixedText(group.querySelector('h2,h3,[role="heading"],[data-sidebar-sticky-heading]'));
    return name ? [[id, { id, name }]] : [];
  }));
  const threads = scopedRead ? [] : rows.map(item => {
    const group = item.row.closest(projectSelector);
    const project = projects.get(group?.getAttribute('data-sidebar-project-container-id'));
    return { id: item.id, title: rowTitle(item) || '未命名会话', workspaceId: project?.id || 'unassigned',
      workspace: project?.name || '无工作区', pinned: item.pinned, running: item.running };
  });
  if (!scopedRead && id && !threads.some(row => row.id === id)) {
    threads.unshift({ id, title: currentTitle || '当前桌面会话', workspaceId: 'unassigned', workspace: '无工作区' });
  }

  if (action === 'rename-row') {
    const candidates = rows.filter(item => item.id === threadId && item.row.matches(nativeSelector));
    if (!candidates.length || chatgptMode || desktopDialogs().length ||
        [...document.querySelectorAll('[role="menu"]')].some(mainVisible)) return result(false);
    const item = candidates.find(item => item.selected) || candidates[0];
    const triggers = [...item.row.querySelectorAll('button[aria-haspopup="menu"]')].filter(enabled);
    if (triggers.length !== 1 || !rowTitle(item)) return result(false);
    return { element: triggers[0], title: rowTitle(item) };
  }

  const editors = [...document.querySelectorAll(composer)].filter(mainVisible);
  const editor = editors.length === 1 ? editors[0] : null;
  const root = editor?.closest('[data-codex-composer-root]') ??
    [...document.querySelectorAll('[data-codex-composer-root]')].find(mainVisible);
  function collaborationControls() {
    for (let node = editor ?? root; node && root.contains(node); node = node.parentElement) {
      const key = Object.keys(node).find(name => name.startsWith('__reactFiber$'));
      let fiber = node[key];
      let renderer = fiber;
      while (renderer?.return) renderer = renderer.return;
      if (renderer?.alternate && renderer.stateNode?.current === renderer.alternate) fiber = fiber.alternate ?? fiber;
      for (let depth = 0; fiber && depth < 24; fiber = fiber.return, depth++) {
        const props = fiber.memoizedProps;
        if (typeof props?.setSelectedCollaborationMode !== 'function' ||
            !Array.isArray(props.collaborationModes) ||
            !['plan', 'default'].every(mode => props.collaborationModes.some(entry => entry?.mode === mode))) continue;
        if (['default', 'plan'].includes(props.activeCollaborationMode?.mode)) return props;
        break;
      }
    }
  }
  const attachmentAreas = '[data-composer-attachments-row], [data-composer-attachments]';
  const attachmentButtons = [...root?.querySelectorAll('button') ?? []].filter(node => node.closest(attachmentAreas) &&
    visible(node) && /^(?:(?:remove|delete)(?:\s|$)|clear (?:all )?attachments$|移除|删除|清空附件)/.test(label(node)));
  const tiles = [...root?.querySelectorAll('.composer-attachment-surface, [data-composer-attachment-pill], [data-attachment-id]') ?? []]
    .filter(node => node.closest(attachmentAreas) && visible(node));
  const thumbnails = [...root?.querySelectorAll('img') ?? []].filter(node => node.closest(attachmentAreas) && visible(node));
  const previews = thumbnails.length;
  const hasAttachments = Boolean(previews || tiles.length || attachmentButtons.length || [...root?.querySelectorAll('[data-visible-attachments]') ?? []]
    .some(node => visible(node) && node.getAttribute('data-visible-attachments') !== 'false'));
  const prediction = '[data-cumberbatch]';
  // Only use the controller belonging to the visible composer, never a side chat's view.
  function composerView() {
    const container = editor?.closest('[data-composer-input]');
    const fiberKey = Object.keys(container ?? {}).find(name => name.startsWith('__reactFiber$'));
    for (let fiber = container?.[fiberKey], depth = 0; fiber && depth < 12; fiber = fiber.return, depth++) {
      const candidate = fiber.memoizedProps?.composerController?.view;
      if (candidate?.dom === editor && !candidate.isDestroyed && typeof candidate.dispatch === 'function') return candidate;
    }
  }
  const view = editor && composerView();
  const draftDocument = () => view?.state?.doc ?? editor?.pmViewDesc?.node;
  const documentText = doc => doc.textBetween(0, doc.content.size, '\n', leaf => leaf.type.name === 'hard_break' ? '\n' : '');
  const draftText = () => {
    const doc = draftDocument();
    if ((view || doc?.type?.name === 'doc') && doc?.textBetween) return documentText(doc);
    return (editor?.value ?? (editor ? messageText(editor, prediction) : '')).replace(/\r\n?/g, '\n');
  };
  const hasText = () => Boolean(draftText().replace(/[\u200b\u2060\ufeff]/g, '').trim());
  function structuredDraft() {
    const doc = draftDocument();
    if (!doc?.descendants || !doc.textBetween) return { text: draftText(), mentions: [] };
    const mentions = [];
    doc.descendants(node => {
      if (node.type.spec.inlineMention || node.type.name.endsWith('Mention') ||
          (node.isLeaf && !node.isText && node.type.name !== 'hard_break')) {
        mentions.push({ type: node.type.name, name: node.attrs.name, path: node.attrs.path });
      }
    });
    return { text: documentText(doc), mentions };
  }
  const matchingMentions = (actual, planned) => actual.length === planned.length && planned.every(({ kind, name, path }, index) =>
    actual[index].type === nativeKind[kind] && actual[index].name === name && actual[index].path === path);
  const buttons = [...root?.querySelectorAll('button') ?? []].filter(enabled);
  const buttonsFor = (set, nodes = buttons) => nodes.filter(node => labels[set].includes(label(node)));
  const modelControl = root?.querySelector('button[data-composer-navigation-target="reasoning"]');
  const composerModel = modelControl?.querySelector('[data-model-selection-label]')?.getAttribute('data-model-selection-label');
  const composerEffort = modelControl?.getAttribute('data-selected-reasoning-effort') || undefined;
  const composerSpeed = composerModel ? (modelControl.querySelector(
    'svg[class*="ModelPickerTriggerInlineModeIcon"]:not([data-daybreak-indicator])') ? 'priority' : 'default') : undefined;
  const permissionControls = [...root?.querySelectorAll('button[data-composer-navigation-target="permissions"]') ?? []].filter(visible);
  const permissionControl = permissionControls.length === 1 ? permissionControls[0] : undefined;
  const modeFor = words => Object.keys(permissionModes).find(mode => words.some(word => permissionModes[mode].includes(word)));
  const permissionHintIds = (permissionControl?.getAttribute('aria-describedby') ?? '').trim().split(/\s+/).filter(Boolean);
  const currentPermission = modeFor([
    fixedText(permissionControl), permissionControl?.getAttribute('aria-label'), permissionControl?.title,
    ...permissionHintIds.map(hintId => document.getElementById(hintId)?.textContent)
  ].filter(Boolean).map(text => normalize(text).toLowerCase()));
  const transcript = '[data-local-conversation-user-anchor], [data-user-message-bubble], ' +
    '[data-local-conversation-final-assistant], [data-turn-response="answer"], [data-markdown-text-style="assistant-message"]';
  const messageIds = globalThis[Symbol.for('morai.cdp.message-ids')] ??= new WeakMap();
  const userIds = new Set();
  let markupDocument;
  // An approval fingerprint includes its current turn. Preserve that identity when indexing.
  const skipMessages = action === 'index' && !document.querySelector('[data-codex-approval-surface]');
  const sessionItems = skipMessages ? [] : [...document.querySelectorAll(transcript)].filter(node => (
    mainVisible(node) && !node.parentElement?.closest(transcript) &&
    !node.closest('[data-codex-approval-surface], [data-codex-composer-root]')
  )).slice(-80).map((node, index) => {
    const user = node.matches('[data-local-conversation-user-anchor], [data-user-message-bubble]');
    const turn = node.closest('[data-turn-key]');
    const desktopTurnId = turn?.getAttribute('data-turn-key');
    const key = desktopTurnId || 'turn-' + index;
    const content = `[data-markdown-text-style="${user ? 'user-message' : 'assistant-message'}"]`;
    const formatted = node.matches(content) ? [node] : [...node.querySelectorAll(content)]
      .filter(part => mainVisible(part) && !part.parentElement.closest(content));
    const parts = formatted.length ? formatted : [user ? node.querySelector('[data-user-message-bubble]') ?? node : node];
    const ignored = user ? `${messageChrome}, ${mentionMarkup}` : messageChrome;
    const text = parts.map(part => messageText(part, ignored)).join('\n\n').trim().slice(0, 32_000);
    const mentions = user ? [...node.querySelectorAll(mentionMarkup)].filter(chip => visible(chip) && !chip.parentElement.closest(mentionMarkup))
      .flatMap(chip => {
        const path = chip.getAttribute('plugin-mention-path') || chip.getAttribute('skill-mention-path') ||
          chip.getAttribute('data-prompt-link-href') || chip.getAttribute('href');
        if (!path) return [];
        const kind = path.startsWith('plugin://') ? 'plugin' : 'skill';
        const label = chip.getAttribute(`${kind}-mention-display-name`) || fixedText(chip) || chip.getAttribute('data-prompt-link-label');
        return label ? [{ kind, label, path }] : [];
      }) : [];
    const html = !user && formatted.length ? formatted.map(part => {
      markupDocument ??= document.implementation.createHTMLDocument('');
      const copy = markupDocument.importNode(part, true);
      copy.querySelectorAll(messageDecorations).forEach(node => node.remove());
      copy.querySelectorAll('[data-prompt-link-href]').forEach(reference => {
        const href = reference.getAttribute('data-prompt-link-href');
        const preview = reference.matches('img') ? reference : reference.querySelector('img');
        if (preview && /\.(?:png|jpe?g|gif|webp|svg|bmp|ico)(?:[?#]|$)/i.test(href)) {
          // Desktop blob URLs only exist in the source WebView. Keep the file reference instead.
          const image = markupDocument.createElement('img');
          image.setAttribute('src', href);
          image.alt = preview.alt || reference.getAttribute('data-prompt-link-label') || '';
          reference.replaceWith(image);
          return;
        }
        if (!reference.hasAttribute('data-file-reference')) return;
        const link = markupDocument.createElement('a');
        link.setAttribute('href', href);
        link.setAttribute('data-file-reference', '');
        link.textContent = reference.getAttribute('data-prompt-link-label') || reference.textContent;
        reference.replaceWith(link);
      });
      copy.querySelectorAll(messageControls).forEach(control => {
        if (control.matches('img[src]')) return;
        control.replaceWith(...control.querySelectorAll('img[src]:not([aria-hidden="true"])'));
      });
      return copy.innerHTML;
    }).join('\n') : '';
    const owner = user ? node.closest('[data-history-message-id]') : node;
    const historyId = owner && (owner === node || (turn && owner.closest('[data-turn-key]') === turn)) ?
      owner.getAttribute('data-history-message-id') : undefined;
    let messageId = historyId || node.getAttribute('data-transcript-key');
    if (!messageId) {
      if (!messageIds.has(node)) messageIds.set(node, 'desktop-message:' + crypto.randomUUID());
      messageId = messageIds.get(node);
    }
    return {
      id: messageId,
      kind: user ? 'userMessage' : 'agentMessage', turnId: key, text,
      ...(user && !historyId ? { provisional: true } : {}),
      ...(desktopTurnId ? { desktopTurnId } : {}),
      ...(mentions.length ? { mentions } : {}),
      ...(!user ? { phase: node.closest('[data-local-conversation-final-assistant], [data-turn-response="answer"]') ? 'final_answer' : 'commentary' } : {}),
      ...(html && html.length <= 128_000 ? { html } : {})
    };
  }).filter(item => {
    if (!item.text && !item.mentions?.length && !/<img\b/i.test(item.html || '')) return false;
    if (item.kind !== 'userMessage') return true;
    if (userIds.has(item.id)) return false;
    userIds.add(item.id);
    return true;
  });
  const currentTurn = sessionItems.at(-1)?.turnId ?? 'cdp-current';
  const active = globalThis[Symbol.for('morai.cdp.turn-state')]?.get(id)?.active ?? buttonsFor('stop').length === 1;
  // Codex marks the prediction inert and puts its Tab hint outside the actual text.
  const predictions = !active && !hasText() ? [...editor?.querySelectorAll(`${prediction} .cumberbatch-content`) ?? []]
    .filter(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible') : [];
  const suggestionText = predictions.length === 1 ? predictions[0].innerText.trim() : '';
  const suggestedReply = suggestionText && suggestionText.length <= 6000 ? suggestionText : undefined;

  const identity = Symbol.for('morai.cdp.approval');
  const approvalsSeen = globalThis[identity] ??= new WeakMap();
  const requestFlowKey = Symbol.for('morai.cdp.request-flow');
  const requestFlow = globalThis[requestFlowKey];
  const panels = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
  const visiblePanels = () => [...document.querySelectorAll(panels)].filter(node =>
    mainVisible(node) && node.getAttribute('data-state') !== 'closed');
  function requestPanels(openPanels) {
    if (!requestFlow || requestFlow.id !== id || requestFlow.expires < Date.now()) return [];
    const attached = openPanels.filter(node => !requestFlow.before.has(node) &&
      (requestFlow.roots.has(node) || requestFlow.transition > Date.now()));
    for (const node of attached) requestFlow.roots.add(node);
    return attached;
  }
  const approvalSurface = '[data-codex-approval-surface]';
  const approvalScope = '[data-request-input-activity-root], [data-turn-key], [data-codex-composer-root]';
  const cards = [...document.querySelectorAll(approvalSurface)].filter(card => id && mainVisible(card) && card.closest(approvalScope) &&
    ![...card.querySelectorAll(approvalSurface)].some(mainVisible));
  const safetyPanels = nodes => nodes.filter(node => /为安全起见，聊天已暂停|chat is paused for safety/i.test(node.innerText));
  const requests = cards.flatMap(card => {
    const owner = card.closest('[data-above-composer-conversation-id]')?.getAttribute('data-above-composer-conversation-id');
    if (owner && owner.toLowerCase() !== id) return [];
    const controls = [...card.querySelectorAll('button:not([aria-haspopup])')].filter(visible);
    const choices = ['accept', 'acceptForSession', 'alwaysAllow', 'decline']
      .filter(choice => buttonsFor(choice, controls).filter(enabled).length === 1);
    if (!choices.includes('decline') || choices.length < 2) return [];
    const command = fixedText(card.querySelector('pre'), 4000);
    const reason = fixedText(card, 4000);
    const fingerprint = JSON.stringify([id, currentTurn, command, reason]);
    let ref = approvalsSeen.get(card);
    if (!ref || (!ref.submitted && ref.fingerprint !== fingerprint)) {
      ref = { id: crypto.randomUUID(), fingerprint };
      approvalsSeen.set(card, ref);
    }
    return [{ choices, id: ref.id, kind: command ? 'command' : 'desktop', command, reason, controls, ref }];
  });

  if (action === 'read' || action === 'index') return result({
    id, threads, projects: [...projects.values()], title: currentTitle, opening, active, canSend: Boolean(editor),
    focused: document.hasFocus(), visible: !document.hidden,
    blockedByDialog: !editor && desktopDialogs().length > 0,
    shell: [...document.querySelectorAll('[data-sidebar-navigation-root], [data-codex-composer-root]')].some(visible) ||
      Boolean(document.querySelector('[data-codex-composer-root]') && desktopDialogs().length),
    items: action === 'read' ? sessionItems : undefined, turnId: currentTurn, currentPermission, suggestedReply,
    model: composerModel, effort: composerEffort, serviceTier: composerSpeed,
    collaborationMode: action === 'read' && id && !opening ? collaborationControls()?.activeCollaborationMode.mode : undefined,
    visibleApprovalIds: cards.map(card => approvalsSeen.get(card)?.id).filter(Boolean),
    otherRequests: cards.length - requests.length + safetyPanels(visiblePanels()).length +
      (requestFlow ? requestPanels(visiblePanels()).length : 0) +
      [...document.querySelectorAll('[data-codex-composer-request-navigation]')].filter(mainVisible).length,
    approvals: requests.filter(request => !request.ref.submitted && request.choices.length)
      .map(({ controls, ref, ...request }) => request)
  });

  const visiblePanel = () => visiblePanels().length > 0;
  const editorValue = () => editor?.value ?? editor?.textContent;
  // Verify the thread and control in the same renderer call that dispatches the action.
  if (!id || id !== threadId || opening) return fail('桌面当前会话已切换，请重新打开目标会话。', action === 'send' ? 'CDP_BEFORE_SEND' : undefined);
  const commandKey = Symbol.for('morai.cdp.command');
  const command = globalThis[commandKey];
  const commandToken = slash?.token ?? nativePanel?.token;
  const sameCommand = command && command.id === id && command.token === commandToken && command.expires > Date.now();
  const slashPlaceholder = sameCommand && command.lease.editor === editor && !hasAttachments && !structuredDraft().mentions.length &&
    (editorValue() === '/' || editorValue() === command.lease.text);

  function clearSlashText(lease, text) {
    if (lease.view && !lease.view.isDestroyed) {
      const { state } = lease.view;
      if (state.doc.textContent !== text) return;
      lease.view.dispatch(state.tr.replaceWith(0, state.doc.content.size, lease.original.content).setMeta('addToHistory', false));
      return;
    }
    editor.focus({ preventScroll: true });
    if (editor instanceof HTMLTextAreaElement) editor.setSelectionRange(0, text.length);
    else {
      const selection = document.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    document.execCommand('delete');
  }

  if (action === 'slash-capabilities' || action === 'slash-plan-mode') {
    const collaboration = collaborationControls();
    if (action === 'slash-plan-mode') {
      if (!collaboration) return fail('当前桌面会话未开放计划模式。');
      if (!['plan', 'default'].includes(slash.mode)) return fail('计划模式无效。');
      if (collaboration.activeCollaborationMode.mode !== slash.mode) collaboration.setSelectedCollaborationMode(slash.mode);
      return result(true);
    }
    return result({ plan: collaboration?.activeCollaborationMode.mode, model: enabled(modelControl), permissions: enabled(permissionControl) });
  }

  if (action === 'command-dismiss' || action === 'command-cleanup') {
    if (!sameCommand) return result(true);
    const openPanels = visiblePanels().filter(node => command.roots?.some(previous => previous === node || previous.contains(node)));
    if (action === 'command-dismiss') {
      const close = openPanels.flatMap(panel => [...panel.querySelectorAll('button, [role="button"], [role="menuitem"]')])
        .filter(node => enabled(node) && /^(?:cancel|close|close dialog|dismiss|取消|关闭|关闭菜单|关闭对话框)$/.test(label(node)));
      if (close.length === 1) close[0].click();
      else if (openPanels.length) {
        const focus = openPanels.find(panel => panel.contains(document.activeElement));
        (focus ? document.activeElement : openPanels.at(-1)).dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      }
      return result(true);
    }
    if (openPanels.length) return result(false);
    if (slashPlaceholder) {
      const { lease } = command;
      if (!command.placeholderDoc || lease.view?.state.doc === command.placeholderDoc) {
        const focus = document.activeElement;
        clearSlashText(lease, editorValue());
        if (focus !== editor && document.activeElement === editor && focus?.isConnected) {
          if (focus === document.body) editor.blur();
          else focus.focus({ preventScroll: true });
        }
      }
    }
    delete globalThis[commandKey];
    return result(true);
  }
  if (action.startsWith('native-panel') || action === 'slash-result') {
    const nativeKey = Symbol.for('morai.cdp.native-panels');
    const identities = globalThis[nativeKey] ??= new WeakMap();
    const mode = commandToken || nativePanel?.mode === 'command' ? 'command' : 'request';
    if (mode === 'command' && !sameCommand) return result([]);
    if (slashPlaceholder && !command.placeholderDoc) command.placeholderDoc = command.lease.view?.state.doc;
    const openPanels = visiblePanels();
    const cardsInThread = [...new Set([
      ...cards.filter(card => !requests.some(request => request.ref === approvalsSeen.get(card))),
      ...document.querySelectorAll('[data-codex-composer-request-navigation]'),
      ...safetyPanels(openPanels)
    ])].filter(node => {
      const owner = node.closest('[data-above-composer-conversation-id]')?.getAttribute('data-above-composer-conversation-id');
      return mainVisible(node) && (!owner || owner.toLowerCase() === id) && node.closest(approvalScope + ', [data-above-composer-conversation-id]');
    });
    const draft = mode === 'command' && !openPanels.length && !slashPlaceholder && enabled(editor) && editorValue()?.trim();
    const attached = requestPanels(openPanels);
    const candidates = mode === 'command' ? (openPanels.length ? openPanels : draft ? [editor] : []) :
      attached.length ? attached : cardsInThread;
    const roots = candidates.filter(node => !candidates.some(other => other !== node && other.contains(node)))
      .filter(node => mode !== 'command' || !command.roots || command.transition > Date.now() ||
        command.roots.some(previous => previous.contains(node) || node.contains(previous))).slice(0, 12);
    if (mode === 'command' && roots.length) command.roots = roots;
    const controlSelector = 'button, [role="button"], [role="option"], [role^="menuitem"], [role="radio"], ' +
      '[role="checkbox"], input:is([type="radio"], [type="checkbox"])';
    const fieldSelector = 'textarea, input:not([type]), input:is([type="text"], [type="password"], [type="search"], [type="url"], [type="email"], [type="number"]), [contenteditable="true"], select';
    const choiceSelector = '[role="radio"], [role="checkbox"], input:is([type="radio"], [type="checkbox"])';
    const questionFooter = '[data-request-input-other-row]';
    const panelChrome = [controlSelector, fieldSelector, 'label', questionFooter, '[role="tooltip"]', '[hidden]', '[inert]', '[aria-hidden="true"]'].join(', ');
    function name(node) {
      return normalize(node.getAttribute('aria-label') ||
        node.labels?.[0]?.innerText || node.getAttribute('placeholder') || messageText(node, 'kbd, [aria-hidden="true"]') || node.title || '').slice(0, 260);
    }
    function ref(node, kind, signature) {
      let keys = identities.get(node);
      if (!keys) identities.set(node, keys = new Map());
      let identity = keys.get(kind);
      if (identity?.signature !== signature) {
        identity = { signature, key: crypto.randomUUID() };
        keys.set(kind, identity);
      }
      return identity.key;
    }
    const descriptions = roots.flatMap(root => {
      const isDraft = root === editor;
      const titleNode = root.querySelector('h1, h2, h3, [role="heading"], legend');
      const heading = isDraft ? '命令草稿' : titleNode ? name(titleNode) : root.getAttribute('aria-label');
      const question = mode === 'request' && root.matches('[data-codex-composer-request-navigation]') &&
        Boolean(root.querySelector(choiceSelector + ', ' + questionFooter));
      const multiple = question && [...root.querySelectorAll('[role="checkbox"], input[type="checkbox"]')]
        .some(node => visible(node) && !node.closest(questionFooter));
      let optionNumber = 0;
      const controls = (isDraft ? buttonsFor('send') : [...root.querySelectorAll(controlSelector)])
        .filter(node => (question ? visible(node) : enabled(node)) && !node.closest('a[href]') &&
          !node.parentElement?.closest(controlSelector))
        .filter(node => !node.matches('[type="file"]'))
        .flatMap(node => {
          const choice = question && node.matches(choiceSelector) && !node.closest(questionFooter);
          const title = choice && !node.matches('input') && !node.getAttribute('aria-label')
            ? normalize(fixedText(node, 260).replace(/^\d{1,3}[^\S\n]*\n+/u, ''))
            : name(node);
          if (!title) return [];
          const checked = node.getAttribute('aria-checked') ?? node.getAttribute('aria-selected') ?? node.getAttribute('aria-pressed') ??
            (node.matches('input') ? String(node.checked) :
              choice && node.matches('[data-state="checked"], [data-state="unchecked"]') ? String(node.dataset.state === 'checked') : undefined);
          const description = choice ? node.getAttribute('aria-description')?.trim().slice(0, 2000) : undefined;
          return [{ node, key: ref(node, 'action', JSON.stringify([id, mode, title])), title,
            ...(choice ? { number: ++optionNumber, description } : {}),
            ...(!enabled(node) ? { disabled: true } : {}),
            ...(checked !== undefined ? { checked: checked === 'true' } : {}) }];
        }).slice(0, 80);
      const fields = (isDraft ? [editor] : [...root.querySelectorAll(fieldSelector)])
        .filter(node => enabled(node) && !node.readOnly && !node.parentElement?.closest('[contenteditable="true"]'))
        .map(node => {
          const title = isDraft ? '消息内容' : name(node) || '补充内容';
          const options = node.matches('select') ? [...node.options].filter(option => !option.disabled)
            .map(option => ({ label: option.label.slice(0, 260), value: option.value.slice(0, 6000) })) : undefined;
          return { node, key: ref(node, 'field', JSON.stringify([id, mode, title])), title, options,
            value: isDraft ? editorValue().slice(0, 6000) : undefined,
            multiline: isDraft || node.matches('textarea, [contenteditable="true"]'), secret: node.type === 'password',
            limit: node.maxLength > 0 ? Math.min(6000, node.maxLength) : 6000 };
        }).slice(0, 20);
      if (!controls.length && !fields.length) return [];
      const text = isDraft ? '' : messageText(root, panelChrome).trim().replace(/\n[^\S\n]*(?:\n[^\S\n]*){2,}/g, '\n\n').slice(0, 8000);
      // A previously verified Send/Next action must expire if the answer changes on the desktop.
      const controlState = controls.map(c => c.number ? [c.key, c.checked] : c.key);
      const key = ref(root, 'panel', JSON.stringify([id, mode, command?.token, heading, text, multiple, controlState, fields.map(f => f.key)]));
      return [{ key, heading: heading || (question ? '问题' : mode === 'command' ? '继续斜杠命令' : '处理 Codex 请求'),
        text, controls, fields, ...(question ? { question: true, multiple } : {}) }];
    });
    if (action === 'native-panel-action') {
      const panel = descriptions.find(row => row.key === nativePanel.panel);
      const control = panel?.controls.find(row => row.key === nativePanel.control);
      const field = panel?.fields.find(row => row.key === nativePanel.control);
      // The user may have edited the draft on the desktop since the phone
      // filled it. Check the actual text in the same call as the click.
      const reply = panel?.question && panel.fields.length === 1 && panel.fields[0].node;
      const matchesReply = nativePanel.value === undefined || (reply && typeof nativePanel.value === 'string' &&
        (reply.value ?? reply.innerText).trim() === nativePanel.value.trim());
      if (nativePanel.operation === 'click' && control && matchesReply && enabled(control.node)) {
        if (mode === 'command') command.transition = Date.now() + 700;
        else if (attached.length) requestFlow.transition = Date.now() + 700;
        else globalThis[requestFlowKey] = { id, before: new WeakSet(openPanels), roots: new WeakSet(),
          transition: Date.now() + 700, expires: Date.now() + 300_000 };
        control.node.click();
        return result(true);
      }
      if (nativePanel.operation === 'fill' && field && typeof nativePanel.value === 'string' && nativePanel.value.length <= field.limit &&
        (!field.options || field.options.some(option => option.value === nativePanel.value))) {
        if (mode === 'command') command.transition = Date.now() + 700;
        return { element: field.node };
      }
      return fail('请求或菜单已经变化，请刷新后继续。');
    }
    return result(descriptions.map(({ controls, fields, ...panel }) => ({ ...panel,
      controls: controls.map(({ node, ...control }) => control), fields: fields.map(({ node, ...field }) => field) })));
  }
  if (action.startsWith('slash-')) {
    const key = Symbol.for('morai.cdp.slash-menu');
    if (action === 'slash-open') {
      if (!enabled(editor) || editorValue() !== '' || hasAttachments || structuredDraft().mentions.length) {
        return fail('请先保留或清空桌面输入框中的草稿和附件，再打开斜杠命令。');
      }
      if (visiblePanel()) return fail('请先关闭桌面已打开的菜单或对话框。');
      const text = '/' + slash.query;
      globalThis[key] = { id, editor, view, original: view?.state.doc, token: slash.token, text, focus: document.activeElement };
      editor.focus({ preventScroll: true });
      if (view) {
        view.dispatch(view.state.tr.insertText(text).setMeta('addToHistory', false));
        return result(true);
      }
      return document.execCommand('insertText', false, text) ? result(true) : fail('桌面输入框无法打开斜杠命令。');
    }
    const lease = globalThis[key];
    if (lease?.token !== slash.token || lease.id !== id) return result(null);
    const sameDraft = lease.editor === editor && editorValue() === lease.text;
    if (action === 'slash-mcp-status' || action === 'slash-mcp-close') {
      if (!lease.selected || lease.editor !== editor) return result(null);
      const sections = [...document.querySelectorAll('[data-mention-list-scroll-area] [data-mention-section-id="mcp-servers"]')].filter(mainVisible);
      const section = sections.length === 1 ? sections[0] : null;
      if (section) lease.mcp = section;
      if (action === 'slash-mcp-close') {
        const text = editorValue();
        if (!lease.mcp || (text !== '' && text !== '/' && !sameDraft)) return result(null);
        if (section && document.activeElement === editor) {
          editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        }
        // The desktop resets the command query to a single slash when its submenu opens.
        if (editorValue() === '/' || editorValue() === '' || editorValue() === lease.text) {
          lease.selected = false;
          if (editorValue()) lease.text = editorValue();
        }
        return result(true);
      }
      if (!section) return result(null);
      const rows = section.querySelector('[data-mention-section-items]')?.children ?? [];
      const servers = [...rows].filter(row => visible(row) && row.getAttribute('aria-disabled') === 'true').flatMap(row => {
        const status = row.querySelector('span.text-codex-description');
        const name = fixedText(status?.previousElementSibling);
        return name ? [{ name, status: fixedText(status), auth: fixedText(status.parentElement?.nextElementSibling) }] : [];
      });
      if (servers.length) return result({ servers });
      const message = fixedText(section);
      if (!message || /loading|正在|加载中|读取中|加载 MCP 状态/i.test(message) && !/无法|失败|unable|failed/i.test(message)) return result(null);
      return result({ servers, message });
    }
    if (action === 'slash-close') {
      if (lease.selected || lease.editor !== editor || (!sameDraft && editorValue() !== '')) {
        delete globalThis[key];
        return result(true);
      }
      if (sameDraft) {
        if (document.activeElement !== editor) lease.focus = document.activeElement;
        clearSlashText(lease, lease.text);
        return result(false);
      }
      // Give the native editor time to commit the deletion before firing its blur handlers.
      if (draftDocument()?.textContent) return result(false);
      delete globalThis[key];
      if (document.activeElement === editor && lease.focus !== editor && lease.focus?.isConnected) {
        if (lease.focus === document.body) editor.blur();
        else lease.focus.focus({ preventScroll: true });
      }
      return result(true);
    }
    if (!sameDraft || document.activeElement !== editor) return fail('桌面输入框已变化，请重新打开斜杠命令。');
    const list = document.getElementById(editor.getAttribute('aria-controls'));
    if (!list?.matches('[role="listbox"][data-mention-list-scroll-area]') || !visible(list)) return result(null);
    const options = [...list.querySelectorAll('[role="option"][data-list-navigation-item]')].filter(enabled)
      .map(control => {
        const description = control.querySelector('span.text-codex-description');
        const lines = control.innerText.trim().split('\n');
        const name = normalize(description?.previousElementSibling?.innerText || lines[0]).slice(0, 200);
        const detail = normalize(description?.innerText || lines.slice(1).join(' ')).slice(0, 600);
        let key;
        const fiberKey = Object.keys(control).find(key => key.startsWith('__reactFiber$'));
        for (let fiber = control[fiberKey], depth = 0; fiber && depth < 8; fiber = fiber.return, depth++) {
          const item = fiber.memoizedProps?.item;
          const identity = item?.key ?? fiber.key;
          if (typeof identity === 'string' && identity.startsWith('command:')) {
            key = identity.slice('command:'.length);
            break;
          }
          if (fiber.stateNode === list) break;
        }
        const compatible = /^(?:mcp|计划模式|plan mode|project|项目|工作区|code review|代码审查|personality|个性)$/i.test(name);
        const supported = key ? ['mcp', 'plan-mode', 'project', 'review', 'code-review', 'personality'].includes(key) : compatible;
        return { control, name, detail, supported };
      }).filter(option => option.name && option.supported);
    if (action === 'slash-list') return result(options.map(({ name, detail }) => ({ name, detail })));
    const matching = options.filter(option => option.name === slash.name && option.detail === slash.detail);
    if (action !== 'slash-select' || matching.length !== 1) return fail('该命令在桌面菜单中已变化，请重新选择。');
    lease.selected = true;
    if (!/^mcp$/i.test(slash.name)) {
      globalThis[commandKey] = { id, token: slash.token, lease, expires: Date.now() + 300_000 };
    }
    matching[0].control.click();
    return result(true);
  }
  if (action.startsWith('model-')) {
    const key = menuKey;
    const menus = [...document.querySelectorAll('[role="menu"]')].filter(node => mainVisible(node) && node.getAttribute('data-state') !== 'closed');
    const dialogs = desktopDialogs();
    if (action === 'model-current') return result({ model: composerModel, effort: composerEffort, serviceTier: composerSpeed, permission: currentPermission });
    if (action === 'model-open') {
      if (!enabled(modelControl)) return fail('桌面暂未开放模型设置。');
      if (menus.length || dialogs.length) return fail('桌面正在显示其他菜单或对话框，请稍后重试。');
      globalThis[key] = { id, trigger: modelControl, model: composerModel, permission: currentPermission };
      return { element: modelControl };
    }
    const lease = globalThis[key];
    if (lease?.id !== id) return result(null);
    const controlled = lease.trigger.getAttribute('aria-controls');
    const menu = menus.find(node => controlled && node.id === controlled);
    const picker = menu?.querySelector('[data-model-picker-view]');
    if (action === 'model-close') {
      delete globalThis[key];
      return result(Boolean(picker) && !dialogs.length);
    }
    if (!picker) return result(null);
    const toggle = picker.querySelector('[data-model-picker-view-toggle]');
    const modelChoices = [...picker.querySelectorAll('[role="menuitemradio"]')].filter(visible).map(control => {
      const described = document.getElementById(control.getAttribute('aria-describedby'));
      return { control, name: (control.innerText || '').trim().split('\n')[0],
        enabled: enabled(control) && !control.hasAttribute('data-disabled') &&
          !/已锁定|使用限额|rate.limit|locked/i.test(described?.textContent || '') };
    });
    const speed = [...picker.querySelectorAll('[role="menuitemcheckbox"]')].find(control => visible(control) &&
      /(?:标准模式|快速模式|standard mode|fast mode)/i.test(label(control)));
    const slider = picker.querySelector('[data-reasoning-slider]');
    const marker = picker.querySelector('[data-model-picker-power-slider] [role="slider"]');
    if (action === 'model-panel') {
      return result({
        view: picker.getAttribute('data-model-picker-view'),
        selectedModel: modelChoices.find(choice => choice.control.getAttribute('aria-checked') === 'true')?.name,
        model: picker.querySelector('[data-model-selection-label]')?.getAttribute('data-model-selection-label') || lease.model,
        effort: composerEffort, serviceTier: speed ? (speed.getAttribute('aria-checked') === 'true' ? 'priority' : 'default') : composerSpeed,
        fast: enabled(speed) && !speed.hasAttribute('data-disabled'),
        slider: enabled(slider) && marker ? {
          index: Number(marker.getAttribute('aria-valuenow')), max: Number(marker.getAttribute('aria-valuemax')),
          options: desktopEffortOptions(picker),
          locked: [...picker.querySelectorAll('[data-model-picker-power-slider] [data-selected][data-locked]')]
            .flatMap((tick, index) => tick.getAttribute('data-locked') === 'true' ? [index] : [])
        } : null,
        choices: modelChoices.filter(choice => choice.enabled && choice.name).map(choice => choice.name)
      });
    }
    if (action === 'model-list' && enabled(toggle)) { toggle.click(); return result(true); }
    if (action === 'model-choose' || action === 'model-back') {
      const options = modelChoices.filter(choice => choice.enabled &&
        (action === 'model-choose' ? choice.name === modelValue : choice.control.getAttribute('aria-checked') === 'true'));
      if (options.length === 1) { options[0].control.click(); return result(true); }
    }
    if (action === 'model-set-speed' && enabled(speed) && !speed.hasAttribute('data-disabled')) {
      if ((speed.getAttribute('aria-checked') === 'true') !== (modelValue === 'priority')) speed.click();
      return result(true);
    }
    if (action === 'model-step' && enabled(slider) && ['ArrowLeft', 'ArrowRight'].includes(modelValue.key)) {
      if (dialogs.length) return fail('请先处理桌面弹窗。');
      Object.assign(lease, { operation: modelValue.operation, href: location.href, before: new Set(dialogs),
        expires: Date.now() + 120000, prompt: undefined });
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: modelValue.key, code: modelValue.key, bubbles: true, cancelable: true }));
      return result(true);
    }
    return fail('所选模型、强度或速度在桌面上暂不可用。');
  }
  if (action.startsWith('permission-')) {
    if (action === 'permission-current') return result(currentPermission);
    const key = Symbol.for('morai.cdp.permission-menu');
    const menus = [...document.querySelectorAll('[role="menu"], [role="listbox"]')].filter(mainVisible);
    if (action === 'permission-open') {
      if (!enabled(permissionControl) || permissionControl.getAttribute('aria-busy') === 'true') {
        return fail('Codex 当前没有开放会话权限设置。');
      }
      if (menus.length) return fail('Codex 已打开其他菜单，请稍后重试。');
      globalThis[key] = { id, trigger: permissionControl, current: currentPermission };
      return { element: permissionControl };
    }
    const lease = globalThis[key];
    if (lease?.id !== id) return result(null);
    const controlled = lease.trigger.getAttribute('aria-controls');
    const menu = menus.find(node => controlled && node.id === controlled) ?? (menus.length === 1 ? menus[0] : null);
    if (action === 'permission-close') {
      delete globalThis[key];
      return result(Boolean(menu));
    }
    if (action === 'permission-confirm') {
      const warnings = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter(dialog => mainVisible(dialog) &&
        /full access|完全访问|完整访问/i.test(fixedText(dialog.querySelector('h1,h2,h3,[role="heading"], [data-slot="dialog-title"]'))));
      const confirm = warnings.length === 1 && [...warnings[0].querySelectorAll('button[type="submit"]')]
        .filter(button => enabled(button) && ['confirm', '确认', '确定'].includes(label(button)));
      if (confirm?.length !== 1 || lease.selected !== 'full-access') return result(false);
      confirm[0].click();
      return result(true);
    }
    if (!menu) return result(null);
    const controls = [...menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]')].filter(visible);
    const options = controls.flatMap(control => {
      const snippets = [label(control), ...[...control.querySelectorAll('span')].map(span => normalize(fixedText(span)).toLowerCase())];
      const value = modeFor(snippets);
      return value ? [{
        value, control, enabled: enabled(control) && !control.hasAttribute('data-disabled'),
        selected: control.matches('[aria-checked="true"], [aria-selected="true"], [data-state="checked"]')
      }] : [];
    });
    if (action === 'permission-options') {
      return result({
        current: options.find(option => option.selected)?.value ?? currentPermission ?? lease.current,
        modes: options.filter(option => option.enabled).map(option => option.value)
      });
    }
    const targets = options.filter(option => option.value === permissionMode && option.enabled);
    if (action !== 'permission-select' || targets.length !== 1) return fail('所选权限模式当前不可用。');
    lease.selected = permissionMode;
    targets[0].control.click();
    return result(true);
  }
  function sendControls() {
    const steer = buttonsFor('steer');
    const controls = immediate && active ? (steer.length ? steer : buttonsFor('queue')) : buttonsFor('send');
    if (controls.length || active) return controls;
    return buttons.filter(node => node.matches('[data-testid="send-button"], [data-composer-navigation-target="send"]') &&
      !labels.stop.includes(label(node)));
  }
  const draftChecks = globalThis[Symbol.for('morai.cdp.draft-check')] ??= new WeakMap();
  if (['draft-check', 'send-draft', 'reset-attachments', 'editor'].includes(action)) {
    if (!enabled(editor)) return fail('桌面的消息输入框尚未就绪。');
    if (view?.composing) return fail('桌面正在输入，请完成输入后重试。', 'CDP_DRAFT_CHANGED');
    const text = draftText();
    const native = structuredDraft();
    const { mentions } = native;
    const occupied = hasText() || hasAttachments || mentions.length;
    const previous = draftChecks.get(editor);
    const nodes = [...tiles, ...thumbnails, ...attachmentButtons];
    const signature = node => node.tagName === 'IMG' ? node.src :
      node.tagName === 'BUTTON' ? label(node) : node.getAttribute('data-attachment-id');
    const removing = previous?.started && previous.started === draftId;
    const doc = draftDocument();
    const same = previous?.id === id && previous.nodes instanceof Map && previous.text === text && previous.expires > Date.now() &&
      (!previous.doc || doc && previous.doc.eq(doc)) && previous.mentions === JSON.stringify(mentions) &&
      nodes.every(node => previous.nodes.has(node) && previous.nodes.get(node) === signature(node)) &&
      (removing || previous.nodes.size === nodes.length && previous.hasAttachments === hasAttachments);
    if (action === 'draft-check') {
      if (!occupied) {
        draftChecks.delete(editor);
        return result(null);
      }
      const token = same && !previous.started ? previous.token : crypto.randomUUID();
      draftChecks.set(editor, { id, token, text, doc: doc?.eq ? doc : undefined, hasAttachments,
        nodes: new Map(nodes.map(node => [node, signature(node)])),
        mentions: JSON.stringify(mentions), expires: Date.now() + 120000 });
      const preview = mentions.length ? editor.value ?? messageText(editor, prediction) : text;
      return result({ token, text: preview.slice(0, 6000), plain: !hasAttachments && !mentions.length && text.length <= 6000 });
    }
    if (action === 'send-draft') {
      if (!occupied || !same || previous.started || previous.token !== modelValue?.token) {
        return fail('桌面草稿已变化，请重新确认后发送。', 'CDP_DRAFT_CHANGED');
      }
      const controls = sendControls();
      if (controls.length !== 1) return fail('Codex 发送按钮暂不可用。', 'CDP_SEND_NOT_READY');
      const expected = { text: mentions.length ? native.text : text, before: [...userIds],
        paths: mentions.map(mention => mention.path).filter(Boolean) };
      // Consume this confirmation before clicking. Never clear or recreate the native attachments or mentions.
      draftChecks.delete(editor);
      controls[0].click();
      return result(expected);
    }
    if (modelValue?.protect && (occupied || modelValue.token)) {
      if (!same || previous.token !== modelValue.token || previous.started && previous.started !== draftId) {
        return fail('桌面草稿已变化，请重新确认后发送。', 'CDP_DRAFT_CHANGED');
      }
      previous.started = draftId;
    }
  }
  if (action === 'reset-attachments') {
    if (!enabled(editor)) return fail('桌面的消息输入框尚未就绪。');
    if (immediate && !modelValue?.token && (hasText() || hasAttachments || structuredDraft().mentions.length)) {
      return fail('桌面输入框有未发送的草稿，请先保存草稿再引导。');
    }
    const nodes = draftDocument()?.type.schema.nodes;
    if (references.some(entry => !nodes?.[nativeKind[entry.kind]])) return fail('当前 Codex 输入框未开放原生插件或技能引用。');
    if (!hasAttachments) return result(true);
    attachmentButtons.find(enabled)?.click();
    return result(false);
  }
  const draftKey = Symbol.for('morai.cdp.prepared-drafts');
  const drafts = globalThis[draftKey] ??= new WeakMap();
  const draft = editor && drafts.get(editor);
  const ownDraft = draft && draft.threadId === id && draft.id === draftId;
  if (action === 'editor') {
    if (!enabled(editor)) return fail('桌面的消息输入框尚未就绪。');
    if (hasAttachments) return fail('桌面输入框的附件已变化，请重新发送。');
    if (immediate && !modelValue?.token && (hasText() || structuredDraft().mentions.length)) {
      return fail('桌面输入框有未发送的草稿，请先保存草稿再引导。');
    }
    const doc = draftDocument();
    drafts.set(editor, { id: draftId, threadId: id, images: new Map(), message, references, initialText: draftText(),
      initialDoc: doc?.eq ? doc : undefined, initialMentions: JSON.stringify(structuredDraft().mentions) });
    return { element: editor };
  }
  function matchesInitialDraft(mentions) {
    const doc = draftDocument();
    return draft.initialText === draftText() && draft.initialMentions === JSON.stringify(mentions) &&
      (!draft.initialDoc || doc && draft.initialDoc.eq(doc));
  }
  const sameImages = ownDraft && thumbnails.every(node => draft.images.has(node)) && previews === draft.images.size;
  const hasOtherTiles = tiles.some(tile => !thumbnails.some(node => tile.contains(node)));
  const attachmentsMatch = sameImages && !hasOtherTiles && (previews > 0 || !hasAttachments) &&
    attachmentButtons.every(node => [...draft.images.values()].includes(node));
  if (action === 'paste-image' || action === 'drop-image') {
    if (!enabled(editor) || !attachmentsMatch) {
      if (action === 'drop-image') return result(false);
      return fail('桌面输入框的附件已变化，请重新发送。');
    }
    if (action === 'paste-image') {
      const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(image.bytes) : Uint8Array.from(atob(image.bytes), char => char.charCodeAt(0));
      draft.pendingImage = { name: image.name, bytes, file: new File([bytes], image.name, { type: image.mime }) };
    }
    if (!draft.pendingImage || action === 'drop-image' && draft.pendingImage.pasteClaimed) return result(false);
    const files = new DataTransfer();
    files.items.add(draft.pendingImage.file);
    editor.focus({ preventScroll: true });
    if (action === 'paste-image') {
      draft.pendingImage.pasteClaimed = !editor.dispatchEvent(new ClipboardEvent('paste', {
        bubbles: true, cancelable: true, clipboardData: files
      }));
    } else {
      editor.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: files }));
    }
    return result(true);
  }
  if (action === 'confirm-image') {
    const pending = draft?.pendingImage;
    if (!ownDraft || !pending || previews !== draft.images.size + 1 || hasOtherTiles ||
        [...draft.images.keys()].some(node => !thumbnails.includes(node))) return result(false);
    const newImage = thumbnails.find(node => !draft.images.has(node));
    const fileKey = value => normalize(value ?? '').normalize('NFC').toLowerCase();
    const filename = fileKey(pending.name);
    let remove;
    for (let tile = newImage.parentElement; tile && !tile.matches(attachmentAreas); tile = tile.parentElement) {
      const candidates = attachmentButtons.filter(node => tile.contains(node));
      if (candidates.length !== 1 || tile.querySelectorAll('img').length !== 1) continue;
      [remove] = candidates;
      break;
    }
    const source = newImage.currentSrc || newImage.src;
    function confirm() {
      if (draft.pendingImage !== pending || !root.contains(newImage) || (newImage.currentSrc || newImage.src) !== source) return result(false);
      draft.images.set(newImage, remove);
      draft.pendingImage = undefined;
      return result(true);
    }
    const displayedNames = [pending.name, `“${pending.name}”`, `「${pending.name}」`, `"${pending.name}"`];
    const namedPreview = [newImage.alt, newImage.title].some(value => fileKey(value) === filename);
    const removalLabel = remove && fileKey(label(remove));
    const namedRemoval = removalLabel && ['remove', 'remove image', 'remove attachment', 'delete', '移除', '移除图片',
      '移除附件', '删除', '删除图片', '删除附件'].some(prefix => [' ', ': ', '：', ''].some(separator =>
      displayedNames.some(name => removalLabel === fileKey(prefix + separator + name))));
    if (namedPreview || namedRemoval) return confirm();

    // The inline preview can be loaded by <img> even when fetch(data:) is blocked by the page CSP.
    const inline = /^data:image\/[^,;]+;base64,([A-Za-z0-9+/=]+)$/i.exec(source)?.[1];
    if (inline) {
      if (inline.length !== 4 * Math.ceil(pending.bytes.length / 3)) return result(false);
      try {
        const decoded = atob(inline);
        return decoded.length === pending.bytes.length &&
          pending.bytes.every((byte, index) => decoded.charCodeAt(index) === byte) ? confirm() : result(false);
      } catch { return result(false); }
    }
    if (!source.startsWith('blob:')) return result(false);
    return fetch(source).then(response => response.blob()).then(blob => {
      if (blob.size !== pending.bytes.length || !/^image\//i.test(blob.type)) return result(false);
      return blob.arrayBuffer().then(buffer =>
        new Uint8Array(buffer).every((byte, index) => byte === pending.bytes[index]) ? confirm() : result(false));
    }).catch(() => result(false));
  }
  if (action === 'prepare-text') {
    if (!enabled(editor) || !attachmentsMatch) {
      return fail('桌面输入框的附件已变化，请重新发送。');
    }
    if (view?.composing) return fail('桌面正在输入，请完成输入后重试。', 'CDP_DRAFT_CHANGED');
    if (modelValue?.protect && !matchesInitialDraft(structuredDraft().mentions)) {
      // A delayed render may have finished during the retry delay. Verify again without writing over it.
      if (draft.preparedText) return result('verify');
      return fail('桌面草稿已变化，请重新确认后发送。', 'CDP_DRAFT_CHANGED');
    }
    draft.preparedText = true;
    // Updating only contenteditable can leave the old ProseMirror document in charge of the next render.
    const state = view?.state;
    const paragraph = state?.schema?.nodes?.paragraph;
    if (paragraph) {
      const text = references.length ? '' : draft.message.replace(/\r\n?/g, '\n');
      const blocks = text.split('\n').map(line => paragraph.create(null, line ? state.schema.text(line) : null));
      view.dispatch(state.tr.replaceWith(0, state.doc.content.size, blocks).setMeta('addToHistory', false));
      return result('native');
    }
    return result('fill');
  }
  if (action === 'paste-references') {
    if (!enabled(editor) || !attachmentsMatch || !draft.preparedText || hasText()) {
      return fail('桌面输入框已变化，手机消息未提交。');
    }
    const markup = document.createElement('div');
    for (const line of draft.message.replace(/\r\n?/g, '\n').split('\n')) {
      const paragraph = document.createElement('p');
      paragraph.textContent = line;
      markup.append(paragraph);
    }
    const first = markup.firstElementChild;
    first.setAttribute('data-pm-slice', '1 1 []');
    const chips = document.createDocumentFragment();
    for (const { kind, name, label, path } of draft.references) {
      const chip = document.createElement('span');
      chip.setAttribute(`${kind}-mention-name`, name);
      chip.setAttribute(`${kind}-mention-display-name`, label);
      chip.setAttribute(`${kind}-mention-path`, path);
      chip.textContent = label;
      chips.append(chip, document.createTextNode(' '));
    }
    first.prepend(chips);
    const transfer = new DataTransfer();
    transfer.setData('text/html', markup.innerHTML);
    transfer.setData('text/plain', draft.message);
    editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
    return result(true);
  }
  if (action === 'cleanup-draft') {
    if (!ownDraft) return result(false);
    drafts.delete(editor);
    if (view?.composing) return result(false);
    const native = structuredDraft();
    const ours = !native.mentions.length || matchingMentions(native.mentions, draft.references);
    const sameText = draft.references.length ? normalize(native.text) === normalize(draft.message) :
      draftText() === draft.message.replace(/\r\n?/g, '\n');
    if (!sameImages || hasOtherTiles || !ours || (hasText() && (!draft.preparedText || !sameText))) return result(false);
    for (const remove of draft.images.values()) {
      if (remove && root.contains(remove) && enabled(remove)) remove.click();
    }
    if (draft.preparedText && (hasText() || native.mentions.length)) {
      const previouslyFocused = document.activeElement;
      editor.focus({ preventScroll: true });
      if (editor instanceof HTMLTextAreaElement) editor.select();
      else {
        const selection = getSelection();
        const range = document.createRange();
        range.selectNodeContents(editor);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      document.execCommand('delete');
      if (previouslyFocused !== editor) previouslyFocused?.focus?.({ preventScroll: true });
    }
    return result(true);
  }
  const nativeQueueKey = Symbol.for('morai.cdp.queued-steer');
  function nativeQueueControls() {
    return buttonsFor('steer', [...document.querySelectorAll('button[data-markdown-copy="exclude"]')].filter(mainVisible));
  }
  if (action === 'promote-native-queued') {
    const pending = globalThis[nativeQueueKey];
    if (pending?.draftId !== draftId || pending.threadId !== id) return result(false);
    if (pending.expires < Date.now()) {
      delete globalThis[nativeQueueKey];
      return result(false);
    }
    const found = nativeQueueControls().filter(control => {
      if (pending.existing.has(control) || !enabled(control)) return false;
      // The native queue's preview and its actions live in the same row.
      for (let row = control.parentElement, depth = 0; row && depth < 5; row = row.parentElement, depth++) {
        const groups = [...row.querySelectorAll('[role="group"][aria-label]')].filter(mainVisible);
        if (groups.length) return groups.length === 1 && normalize(groups[0].innerText) === normalize(message);
      }
      return false;
    });
    if (found.length !== 1) return result(false);
    delete globalThis[nativeQueueKey];
    found[0].click();
    return result(true);
  }
  if (action === 'send') {
    const controls = sendControls();
    if (view?.composing) return fail('桌面正在输入，请完成输入后重试。', 'CDP_DRAFT_CHANGED');
    if (!enabled(editor) || !attachmentsMatch) {
      return fail('桌面输入框尚未就绪或附件已变化，请重新发送。', 'CDP_BEFORE_SEND');
    }
    const { text, mentions } = structuredDraft();
    const mentionsMatch = matchingMentions(mentions, draft.references);
    const textMatch = normalize(draft.references.length ? text : draftText()) === normalize(message);
    if ((!mentionsMatch || !textMatch) && matchesInitialDraft(mentions)) {
      return fail('桌面恢复了原草稿，手机消息未提交。请重新核对。', 'CDP_DRAFT_RESTORED');
    }
    if (!mentionsMatch) {
      return fail('未能确认所选插件或技能已加入 Codex，手机消息未提交。', 'CDP_REFERENCES_NOT_READY');
    }
    if (!textMatch) {
      return fail('桌面输入内容与待发消息不一致，未发送。请核对草稿后重试。', 'CDP_DRAFT_TEXT_CHANGED');
    }
    if (controls.length !== 1) return fail('Codex 发送按钮暂不可用。', 'CDP_SEND_NOT_READY');
    const queued = immediate && active && labels.queue.includes(label(controls[0]));
    if (queued) {
      globalThis[nativeQueueKey] = { draftId, threadId: id, existing: new WeakSet(nativeQueueControls()), expires: Date.now() + 4000 };
    }
    drafts.delete(editor);
    controls[0].click();
    return result(queued ? 'queued' : true);
  }
  if (action === 'approval') {
    const request = requests.find(row => row.id === requestId && !row.ref.submitted && row.choices.includes(decision));
    const control = request && buttonsFor(decision, request.controls).find(enabled);
    if (!control) return fail('这条审批已变化，请刷新后确认。');
    request.ref.submitted = true;
    control.click();
    return result(true);
  }
  const controls = buttonsFor('stop');
  if (action === 'interrupt' && turnId === currentTurn && controls.length === 1) {
    controls[0].click();
    return result(true);
  }
  return fail('这一轮已结束或桌面的停止按钮不可用。');
}

function inspectRemoteViewport({ point, captureTargets } = {}) {
  const blocked = 'iframe, webview, [inert], input[type="password" i], input[type="file" i], [autocomplete="one-time-code" i]';
  const textFields = 'textarea, input:not([type]), input:is([type="text" i], [type="search" i], [type="email" i], [type="url" i], [type="tel" i], [type="number" i]), [contenteditable="true"], [contenteditable="plaintext-only"]';
  const field = node => {
    const editor = node?.closest(textFields);
    return editor?.getClientRects().length && !editor.closest(blocked) &&
      !editor.matches(':disabled, [readonly], [aria-disabled="true"], [aria-readonly="true"]') &&
      getComputedStyle(editor).visibility === 'visible' ? editor : null;
  };
  const active = field(document.activeElement);
  const registry = globalThis[Symbol.for('morai.cdp.remote-inputs')] ??= { ids: new WeakMap() };
  if (active && !registry.ids.has(active)) registry.ids.set(active, String(Math.random()).slice(2));
  const target = point ? document.elementFromPoint(point.x, point.y) : document.activeElement;
  const result = {
    width: innerWidth, height: innerHeight, focus: active ? registry.ids.get(active) : '',
    allowedTarget: Boolean(target && !target.closest(blocked)), textTarget: Boolean(field(target))
  };
  if (captureTargets) {
    result.pixelRatio = devicePixelRatio;
    result.background = document.hidden;
    const timeline = document.querySelector('[data-app-action-timeline-scroll]');
    if (timeline && timeline.scrollTop < 192) {
      const top = Math.max(0, timeline.getBoundingClientRect().top);
      result.historyPending = [...timeline.querySelectorAll('[aria-busy="true"], [role="progressbar"], [class*="animate-spin"]')].some(node => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.bottom >= top && rect.top <= top + 160;
      });
    }
    result.textTargets = [...document.querySelectorAll(textFields)].flatMap(candidate => {
      if (field(candidate) !== candidate) return [];
      const rect = candidate.getBoundingClientRect();
      const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
      const right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
      if (left >= right || top >= bottom || field(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)) !== candidate) return [];
      return [[left, top, right, bottom]];
    }).slice(0, 16);
  }
  return result;
}

function remoteLayout(input) {
  if (input.layout === 'desktop') return { mode: 'desktop' };
  if (!['portrait', 'landscape', 'offscreen'].includes(input.layout)) return null;
  const { layout: mode, captureSize } = input;
  const portrait = mode !== 'landscape';
  const { width, height } = input.width === undefined && input.height === undefined
    ? portrait ? { width: 480, height: 960 } : { width: 1280, height: 720 }
    : input;
  if (![width, height].every(value => Number.isInteger(value) && value >= 400 && value <= 2560) ||
      width * height > 3_000_000 || (portrait ? width > height : width < height)) return null;
  if (captureSize !== undefined && (!Number.isInteger(captureSize) || captureSize < 400 || captureSize > remoteCaptureMaxSize)) return null;
  return { mode, width, height, captureSize };
}

export function createCdpDesktop(endpoint, { connect = chromium.connectOverCDP.bind(chromium), isPage = desktopPage } = {}) {
  let connection;
  const readings = new Map();
  let writing = false;
  let capturing = false;
  let scrollRevision = 0;
  const frames = new Map();
  const remoteViewports = new WeakMap();
  const captureSessions = new WeakMap();
  const videoSessions = new Map();
  const sessionGoals = new WeakMap();
  const legacyAppRequestUnavailable = new WeakSet();

  async function browser() {
    if (!connection) {
      const unavailable = () => Object.assign(error('桌面 CDP 尚未连接，请检查 CDP 启动窗口。', 503), { cdpDisconnected: true });
      if (!endpoint) throw unavailable();
      const current = connect(endpoint, { timeout: 4500, noDefaults: true }).then(browser => {
        browser.once('disconnected', () => { if (connection === current) connection = undefined; });
        return browser;
      }).catch(() => {
        if (connection === current) connection = undefined;
        throw unavailable();
      });
      connection = current;
    }
    return connection;
  }

  function args(page, action, input) {
    if (!isPage(page.url())) throw error('当前页面已离开 Codex 桌面。');
    const url = new URL(page.url());
    return { ...settings, action, target: url.protocol + '//' + url.host, ...input };
  }

  async function invoke(page, action, input) {
    const output = await page.evaluate(inspectDesktop, args(page, action, input));
    if (output.issue) throw Object.assign(error(output.issue), { code: output.code, beforeSend: Boolean(output.code) });
    return output.value;
  }

  async function pages() {
    return (await browser()).contexts().flatMap(context => context.pages()).filter(page =>
      isPage(page.url()) && !initialWindowRoute(page.url())?.includes('?morai-offscreen='));
  }

  async function appRequester(preferredPage) {
    const windows = preferredPage ? [preferredPage] : await pages();
    for (const page of windows) {
      if (legacyAppRequestUnavailable.has(page) ||
          !await page.evaluate(() => typeof window.electronBridge?.sendMessageFromView === 'function').catch(() => false)) continue;
      return async (method, params) => {
        if (!['project/create', 'thread/start', 'thread/name/set', 'thread/read', 'thread/archive', 'thread/turns/list', 'turn/steer',
          'thread/goal/get', 'thread/goal/set', 'thread/goal/clear'].includes(method)) throw error('此操作未开放。', 400);
        const outcome = await page.evaluate(({ method, params, id, target }) => new Promise(resolve => {
          if (location.protocol + '//' + location.host !== target) return resolve({ issue: 'Codex 窗口已切换。' });
          function finish(result) {
            clearTimeout(timer);
            window.removeEventListener('message', receive);
            resolve(result);
          }
          function receive(event) {
            const data = event.data;
            if (data?.type !== 'mcp-response' || data.hostId !== 'local' || data.message?.id !== id) return;
            finish(data.message.error ? { issue: data.message.error.message } : { value: data.message.result });
          }
          const timer = setTimeout(() => finish({ issue: 'Codex 操作尚未确认，请先刷新状态。', uncertain: true }), 8000);
          window.addEventListener('message', receive);
          Promise.resolve().then(() => window.electronBridge.sendMessageFromView({
            type: 'mcp-request', hostId: 'local', request: { id, method, params }
          })).catch(failure => {
            if (/"mcp-request" is not implemented in Electron/i.test(failure?.message)) {
              return finish({ unsupported: true });
            }
            finish({ issue: 'Codex 桌面连接已断开，请先刷新状态。', uncertain: true });
          });
        }), { method, params, id: randomUUID(), target: args(page).target }).catch(() => ({
          issue: 'Codex 操作尚未确认，请先刷新状态。', uncertain: true
        }));
        if (outcome.unsupported) {
          legacyAppRequestUnavailable.add(page);
          throw Object.assign(error('当前 Codex 桌面版本不支持旧版请求接口。'), { code: 'CDP_LEGACY_REQUEST_UNSUPPORTED' });
        }
        if (outcome.issue) throw Object.assign(error(outcome.issue), { uncertain: outcome.uncertain });
        return outcome.value;
      };
    }
  }

  function snapshots(action = 'read', threadId) {
    const key = action + ':' + (threadId || '');
    if (readings.has(key)) return readings.get(key);
    const reading = (async () => {
      const windows = await pages();
      if (!windows.length) throw error('CDP 中暂未找到 Codex 桌面窗口。', 503);
      const reads = await Promise.allSettled(windows.map(async page => {
        const view = await invoke(page, action, { threadId });
        if (action === 'locate' || threadId && (view.id !== threadId || view.opening)) return { page, view };
        const observed = await readRequests(page, view.id);
        return { page, view, ...observed };
      }));
      const ready = reads.flatMap(row => row.status === 'fulfilled' ? [row.value] : []);
      if (!ready.length) throw error('暂时无法读取 Codex 桌面窗口。', 503);
      if (action === 'locate' && threadId && ready.length !== windows.length) {
        throw error('Codex 窗口正在变化，暂时无法确认目标会话。', 503);
      }
      return ready;
    })().finally(() => {
      if (readings.get(key) === reading) readings.delete(key);
    });
    readings.set(key, reading);
    return reading;
  }

  function desktopThreadId(windows) {
    const views = windows.map(({ view }) => view);
    const current = views.find(view => view.focused) ?? views.find(view => view.visible && view.id) ??
      views.find(view => view.id);
    return current?.id ?? undefined;
  }

  function readRequests(page, threadId) {
    return page.evaluate(inspectRequests, { operation: 'read', threadId, target: args(page).target });
  }

  function snapshotGoal(page, id, revision) {
    let entry = sessionGoals.get(page);
    if (entry?.id !== id) {
      entry = { id, nextRead: 0, generation: 0 };
      sessionGoals.set(page, entry);
    }
    if (entry.revision !== revision) {
      entry.revision = revision;
      entry.generation++;
      entry.nextRead = 0;
    }
    if (!entry.reading && Date.now() >= entry.nextRead) {
      const generation = entry.generation;
      entry.reading = true;
      entry.nextRead = Date.now() + 4000;
      void threadGoal(page, id, {}).then(result => {
        if (entry.generation === generation) entry.value = publicThreadGoal(result?.goal, id);
      }, () => {
        if (entry.generation === generation) entry.nextRead = Date.now() + 15_000;
      }).finally(() => { entry.reading = false; });
    }
    return entry.value;
  }

  // The sidebar's native action refreshes the renderer cache on Electron
  // versions without the legacy app-server request bridge.
  // false allows an RPC fallback. null means the auto-rename lost a race
  // and must stop even if the stored name is still the placeholder.
  async function renameVisibleThread(threadId, title, canRename) {
    if (writing || capturing) throw error('桌面正在同步，请稍后重试。', 429);
    writing = true;
    frames.clear();
    try {
      const windows = (await snapshots()).filter(({ view }) => view.threads.some(row => row.id === threadId));
      if (canRename && windows.some(({ view }) => view.threads.some(row =>
        row.id === threadId && !canRename(row.title)))) return null;
      if (windows.length !== 1 || pendingPrompts.has(threadId)) return false;
      const [{ page }] = windows;
      // Leave the keyboard with the user. A background RPC can still rename
      // the thread without opening a modal over a draft or another chat.
      if (canRename && await page.evaluate(() => {
        const field = document.activeElement;
        return document.hasFocus() && (field?.isContentEditable || field?.matches('input, textarea')) &&
          Boolean((field.value ?? field.textContent)?.trim());
      })) return false;
      const row = await page.evaluateHandle(inspectDesktop, args(page, 'rename-row', { threadId }));
      const handle = await row.getProperty('element');
      try {
        const trigger = handle.asElement();
        if (!trigger) return false;
        const oldTitle = await row.evaluate(value => value.title);
        if (canRename && !canRename(oldTitle)) return null;
        if (oldTitle === title) return true;
        await trigger.click({ timeout: 1500 });
        const menuId = await trigger.getAttribute('aria-controls');
        const menu = page.locator('[role="menu"]:visible');
        if (!menuId || await menu.count() !== 1 || await menu.getAttribute('id') !== menuId) {
          if (await trigger.getAttribute('aria-expanded') === 'true') await trigger.click({ timeout: 1000 });
          return false;
        }
        const rename = menu.getByRole('menuitem', { name: /^(重命名(?:对话|会话)?|Rename(?: chat| thread| conversation)?)$/i });
        if (await rename.count() !== 1) {
          await menu.press('Escape', { timeout: 1000 });
          return false;
        }
        await rename.click({ timeout: 1200 });
        const dialog = page.locator('dialog[open], [role="dialog"]:visible').filter({ hasText: /重命名|Rename/i });
        const field = dialog.locator('input:not([type]),input[type="text"],textarea').filter({ visible: true });
        await field.waitFor({ timeout: 1800 });
        const initial = await field.inputValue();
        if (canRename && (initial !== oldTitle || !canRename(initial))) {
          await field.press('Escape', { timeout: 1000 });
          return null;
        }
        if (initial !== oldTitle) throw error('桌面标题已变化，请刷新后重试。');
        await field.fill(title, { timeout: 1500 });
        const save = dialog.getByRole('button', { name: /^(保存|确认|重命名|Save|Rename|Confirm)$/i });
        if (canRename && (await field.inputValue() !== title || !canRename(oldTitle))) {
          await field.press('Escape', { timeout: 1000 });
          return null;
        }
        await save.click({ timeout: 1500 });
        for (let i = 0; i < 20; i++) {
          const items = (await invoke(page, 'read')).threads.filter(item => item.id === threadId);
          if (items.length && items.every(item => item.title === title)) return true;
          await delay(100);
        }
        throw error('Codex 侧栏尚未确认新名称，请刷新后检查。');
      } finally { await handle.dispose(); await row.dispose(); }
    } finally { writing = false; }
  }

  async function permissions(page, threadId, permissionMode) {
    const scoped = { threadId, permissionMode };
    const opened = await page.evaluateHandle(inspectDesktop, args(page, 'permission-open', scoped));
    let handle;
    try {
      handle = await opened.getProperty('element');
      const button = handle.asElement();
      if (!button) {
        const issue = await opened.getProperty('issue');
        try { throw error(await issue.jsonValue()); }
        finally { await issue.dispose(); }
      }
      await button.press('Enter', { timeout: 1200 });
      let catalog;
      for (let attempt = 0; attempt < 12; attempt++) {
        catalog = await invoke(page, 'permission-options', scoped);
        if (catalog?.modes.length) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!catalog?.modes.length) throw error('暂时无法读取 Codex 权限菜单。');
      if (!permissionMode) return catalog;
      if (catalog.current === permissionMode) return;
      await invoke(page, 'permission-select', scoped);
      let confirmed = false;
      for (let attempt = 0; attempt < 15; attempt++) {
        if (await invoke(page, 'permission-current', scoped) === permissionMode) return;
        if (!confirmed && permissionMode === 'full-access') confirmed = await invoke(page, 'permission-confirm', scoped);
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      throw error('Codex 尚未确认权限变更，请查看当前权限。');
    } finally {
      if (handle?.asElement() && await invoke(page, 'permission-close', scoped).catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {});
      }
      await handle?.dispose().catch(() => {});
      await opened.dispose().catch(() => {});
    }
  }

  async function slashCommands(page, threadId, { query, name, detail, authorized }) {
    const slash = { token: randomUUID(), query, name, detail };
    const run = action => invoke(page, action, { threadId, slash });
    const checkAccess = () => {
      if (!authorized()) throw error('远程操控授权已失效。', 403);
    };
    checkAccess();
    const caps = await run('slash-capabilities');
    const matchesQuery = (...terms) => terms.some(term => term.toLowerCase().includes(query.trim().toLowerCase()));
    const direct = [];
    const mode = caps.plan === 'plan' ? 'default' : 'plan';
    if (caps.plan && matchesQuery('计划模式', 'plan mode')) {
      direct.push({ name: '计划模式', detail: mode === 'plan' ? '开启计划模式' : '关闭计划模式', kind: 'plan' });
    }
    if (caps.model && matchesQuery('模型与强度', 'model reasoning effort speed')) {
      direct.push({ name: '模型与强度', detail: '选择模型、推理强度或速度', kind: 'model' });
    }
    if (caps.permissions && matchesQuery('审批与权限', 'approval permissions')) {
      direct.push({ name: '审批与权限', detail: '查看或切换权限模式', kind: 'permissions' });
    }
    if (matchesQuery('目标', 'goal')) {
      const goal = await threadGoal(page, threadId, {}).catch(() => undefined);
      if (goal && Object.hasOwn(goal, 'goal')) {
        direct.push({ name: '目标', detail: '查看或管理当前会话的目标', kind: 'goal', goal: goal.goal });
      }
    }
    const directChoice = direct.find(option => option.name === name && option.detail === detail);
    if (directChoice) {
      checkAccess();
      if (directChoice.kind === 'goal') return { goal: directChoice.goal };
      if (directChoice.kind !== 'plan') return { settings: directChoice.kind };
      const scope = { threadId, slash: { ...slash, mode } };
      await invoke(page, 'slash-plan-mode', scope);
      for (let attempt = 0; attempt < 10; attempt++) {
        if ((await run('slash-capabilities')).plan === mode) return { planMode: mode === 'plan' };
        await delay(75);
      }
      throw error('桌面尚未确认计划模式变更，请刷新会话。');
    }
    const directOptions = direct.map(({ name, detail }) => ({ name, detail }));
    try {
      await run('slash-open');
      let commands;
      for (let attempt = 0; attempt < 10; attempt++) {
        commands = await run('slash-list');
        if (commands) break;
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      checkAccess();
      if (name === undefined) return { commands: directOptions.concat((commands ?? []).filter(option =>
        !directOptions.some(entry => entry.name.toLowerCase() === option.name.toLowerCase()) &&
        !(caps.plan && /^(?:plan mode|计划模式)$/i.test(option.name)))) };
      if (!commands || !await run('slash-select')) throw error('桌面斜杠命令已经关闭，请重新选择。');
      if (/^mcp$/i.test(name)) {
        try {
          for (let attempt = 0; attempt < 20; attempt++) {
            checkAccess();
            const mcpStatus = await run('slash-mcp-status');
            if (mcpStatus) return { mcpStatus };
            await new Promise(resolve => setTimeout(resolve, 150));
          }
          return { mcpStatus: { servers: [], message: '暂时无法读取桌面的 MCP 服务器状态。' } };
        } finally {
          await run('slash-mcp-close').catch(() => {});
        }
      }
      for (let attempt = 0; attempt < 8; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 75));
        checkAccess();
        const panels = await run('slash-result').catch(() => []);
        if (panels.length) return { continuation: slash.token, panels };
      }
      await run('command-cleanup').catch(() => {});
      return {};
    } catch (failure) {
      if (name === undefined && directOptions.length && failure.status === 409) return { commands: directOptions };
      throw failure;
    } finally {
      for (let attempt = 0; attempt < 6; attempt++) {
        if (await run('slash-close').catch(() => null) !== false) break;
        await new Promise(resolve => setTimeout(resolve, 70));
      }
    }
  }

  async function threadGoal(page, threadId, { operation, objective }) {
    const request = await appRequester(page);
    if (!request) throw error('当前桌面连接未开放会话目标。');
    if (!operation) return request('thread/goal/get', { threadId });
    let response;
    if (operation === 'clear') {
      await request('thread/goal/clear', { threadId });
      response = { goal: null };
    } else if (operation === 'save') {
      response = await request('thread/goal/set', { threadId, objective, origin: 'user' });
    } else if (['pause', 'resume'].includes(operation)) {
      response = await request('thread/goal/set', { threadId, status: operation === 'pause' ? 'paused' : 'active', origin: 'user' });
    } else {
      throw error('会话目标操作无效。', 400);
    }
    const entry = sessionGoals.get(page);
    if (entry?.id === threadId) {
      entry.generation++;
      entry.value = publicThreadGoal(response.goal, threadId);
      entry.nextRead = Date.now() + 4000;
    }
    return response;
  }

  const pendingPrompts = new Map();
  const lastThreads = new WeakMap();
  const promptResults = new Map();
  const probePrompt = (entry, choice = {}) => invoke(entry.page, 'model-prompt', {
    threadId: entry.threadId, modelValue: { operation: entry.operation, ...choice }
  });

  function finishPrompt(entry, result) {
    if (pendingPrompts.get(entry.threadId) !== entry) return;
    pendingPrompts.delete(entry.threadId);
    promptResults.set(entry.operation, { threadId: entry.threadId, ...result });
    setTimeout(() => promptResults.delete(entry.operation), 120000).unref();
  }

  async function refreshPrompt(entry) {
    if (entry.refreshing) return entry.refreshing;
    entry.refreshing = (async () => {
      const { page, threadId, expected } = entry;
      const prompt = await probePrompt(entry);
      if (prompt?.invalid) return finishPrompt(entry, { message: '窗口或会话已变化，请重新检查设置。' });
      if (prompt) {
        entry.closedAt = undefined;
        entry.prompt = prompt;
        return;
      }
      entry.prompt = undefined;
      entry.closedAt ??= Date.now();
      const matches = (await snapshots()).filter(({ view }) => view.id === threadId && !view.opening);
      const actual = matches.length === 1 && matches[0].page === page
        ? await invoke(page, 'model-current', { threadId }).catch(() => null) : null;
      const matched = actual && Object.keys(expected).every(key => !expected[key] || actual[key] === expected[key]);
      if (matched || Date.now() - entry.closedAt >= 5000) {
        if (await probePrompt(entry)) return;
        if (await invoke(page, 'model-close', { threadId }).catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {});
        }
        finishPrompt(entry, { matched: Boolean(matched), actual, expected });
      }
    })().catch(() => finishPrompt(entry, { message: '桌面连接已中断，请重新检查设置。' }))
      .finally(() => { entry.refreshing = undefined; });
    return entry.refreshing;
  }

  async function desktopPrompt(threadId, operation) {
    const entry = pendingPrompts.get(threadId);
    if (entry && (!operation || operation === entry.operation)) {
      await refreshPrompt(entry);
      if (pendingPrompts.get(threadId) === entry) {
        const expired = Date.now() >= entry.expires;
        const prompt = entry.prompt;
        return { operation: entry.operation, title: prompt?.title, body: prompt?.body, version: prompt?.version,
          buttons: expired ? [] : prompt?.buttons ?? [], expired, checking: !prompt || Boolean(prompt.used) };
      }
      operation = entry.operation;
    }
    const result = promptResults.get(operation);
    return result?.threadId === threadId ? { done: true, ...result } : null;
  }

  async function resolvePrompt(threadId, owner, choice, authorized) {
    const entry = pendingPrompts.get(threadId);
    if (!entry || entry.owner && entry.owner !== owner || entry.operation !== choice?.operation || Date.now() >= entry.expires ||
        typeof choice.version !== 'string' || typeof choice.buttonId !== 'string') throw error('弹窗已变化，请刷新。');
    if (writing || capturing) throw error('桌面正在同步，请稍后重试。', 429);
    writing = true;
    frames.clear();
    try {
      if (entry.refreshing) await entry.refreshing;
      if (!authorized()) throw error('请重新解锁配置中心。', 403);
      if (pendingPrompts.get(threadId) !== entry || !(await probePrompt(entry, {
        version: choice.version, buttonId: choice.buttonId
      }))?.clicked) throw error('弹窗已处理或已变化，请刷新。');
    } finally { writing = false; }
  }

  async function modelSettings(page, threadId, catalog, request, owner, authorized) {
    const run = (action, modelValue) => invoke(page, action, { threadId, modelValue });
    async function waitFor(read, matches, message) {
      for (let attempt = 0; attempt < 16; attempt++) {
        const value = await read();
        if (matches(value)) return value;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw error(message);
    }
    async function withMenu(operation) {
      const opened = await page.evaluateHandle(inspectDesktop, args(page, 'model-open', { threadId }));
      let control;
      try {
        control = await opened.getProperty('element');
        if (!control.asElement()) {
          const issue = await opened.getProperty('issue');
          try { throw error(await issue.jsonValue()); }
          finally { await issue.dispose(); }
        }
        await control.asElement().click({ timeout: 1500 });
        let panel = await waitFor(() => run('model-panel'), value => Boolean(value?.view), '暂时无法读取桌面模型菜单。');
        if (panel.view === 'advanced') {
          await run('model-back');
          panel = await waitFor(() => run('model-panel'), value => value?.view === 'simple', '暂时无法打开桌面强度菜单。');
        }
        return await operation(panel);
      } finally {
        if (!pendingPrompts.has(threadId) && control?.asElement() && (await run('model-panel').catch(() => null))?.view === 'advanced') {
          await run('model-back').catch(() => {});
        }
        if (!pendingPrompts.has(threadId) && control?.asElement() && await run('model-close').catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {});
        }
        await control?.dispose().catch(() => {});
        await opened.dispose().catch(() => {});
      }
    }
    const nameKey = value => value.toLowerCase().replace(/[\s_-]/g, '');
    const sliderMatches = (panel, order) => panel.slider && panel.slider.max + 1 === order.length &&
      order[panel.slider.index] === panel.effort;
    const permission = (await run('model-current')).permission;
    let settingsUpdate;
    let expectedModel;
    const readModelList = async () => {
      await run('model-list');
      return waitFor(() => run('model-panel'), value => value?.view === 'advanced' && value.choices.length,
        '暂时无法读取当前桌面提供的模型。');
    };
    const isDefaultModel = name => /^(?:默认|Default)$/i.test(name ?? '');
    const settings = await withMenu(async panel => {
      const list = await readModelList();
      const defaultModel = list.choices.find(isDefaultModel);
      const currentId = isDefaultModel(list.selectedModel) ? 'auto' : panel.model;
      if (!currentId) throw error('暂时无法识别桌面当前模型。');
      const nativeChoices = new Map(defaultModel ? [['auto', defaultModel]] : []);
      const models = catalog.models.flatMap(model => {
        const names = [nameKey(model.id), nameKey(model.name)];
        const visibleNames = list.choices.filter(name => names.includes(nameKey(name)));
        if (visibleNames.length !== 1) return [];
        nativeChoices.set(model.id, visibleNames[0]);
        const currentModel = model.id === currentId;
        const order = effortOrder(model, currentModel ? panel : undefined);
        const efforts = !currentModel ? order : sliderMatches(panel, order)
          ? order.filter((_, index) => !panel.slider.locked.includes(index)) : [panel.effort].filter(Boolean);
        const speeds = model.speeds.filter(tier => tier.id === 'default' ||
          (['fast', 'priority'].includes(tier.id) && (!currentModel || panel.fast)))
          .map(tier => tier.id === 'fast' ? { ...tier, id: 'priority' } : tier);
        return [{ ...model, name: visibleNames[0], defaultEffort: efforts.includes(model.defaultEffort) ? model.defaultEffort : efforts[0], efforts, speeds }];
      });
      if (defaultModel) models.unshift({ id: 'auto', name: defaultModel, efforts: [], speeds: [] });
      const current = { model: currentId, effort: panel.effort, serviceTier: panel.serviceTier, currentPermission: permission };
      if (request) {
        const { confirmUltra, autoUltra, ...fields } = request;
        if (fields.model === 'auto' && defaultModel && Object.keys(fields).length === 1) settingsUpdate = { model: 'auto' };
        else settingsUpdate = validateThreadSettings(fields, current, { models });
        expectedModel = settingsUpdate.model || current.model;
        if (settingsUpdate.effort === 'ultra' && (current.effort !== 'ultra' || expectedModel !== current.model) &&
          permission === 'full-access' && confirmUltra !== true) {
          throw error('在完全访问权限下启用 Ultra，需要先在手机设置中确认。', 400);
        }
        if (expectedModel !== current.model) await run('model-choose', nativeChoices.get(expectedModel));
      }
      return { current, models };
    });
    if (!settingsUpdate) return settings;
    if (expectedModel === 'auto' || settings.current.model === 'auto') {
      const selectionMatches = await withMenu(async () => {
        const list = await readModelList();
        return expectedModel === 'auto' ? isDefaultModel(list.selectedModel) :
          nameKey(list.selectedModel ?? '') === nameKey(settings.models.find(model => model.id === expectedModel).name);
      });
      if (!selectionMatches) throw error('桌面尚未确认模型变更。');
      if (expectedModel === 'auto') return { model: 'auto' };
    }
    const { effort, serviceTier } = settingsUpdate;
    const targetModel = catalog.models.find(model => model.id === expectedModel);
    await waitFor(() => run('model-current'), current => current?.model === expectedModel, '桌面尚未确认模型变更。');
    if (effort || serviceTier) await withMenu(async panel => {
      if (panel.model !== expectedModel) throw error('桌面当前模型已变更，请刷新设置。');
      const order = effortOrder(targetModel, panel);
      if (effort && effort !== panel.effort && (!sliderMatches(panel, order) ||
        !order.includes(effort) || panel.slider.locked.includes(order.indexOf(effort)))) {
        throw error('此推理强度当前未在桌面开放。');
      }
      if (serviceTier && serviceTier !== panel.serviceTier) {
        await run('model-set-speed', serviceTier);
        panel = await waitFor(() => run('model-panel'), value => value?.serviceTier === serviceTier, '桌面尚未确认速度变更。');
      }
      if (!effort || effort === panel.effort) return;
      let index = panel.slider.index;
      const destination = order.indexOf(effort);
      const direction = destination > index ? 1 : -1;
      while (index !== destination) {
        const next = index + direction;
        if (panel.slider.locked.includes(next)) throw error('桌面未开放目标推理强度。');
        const entry = { page, threadId, owner, operation: randomUUID(), expires: Date.now() + 120000,
          expected: { model: expectedModel, effort, serviceTier: serviceTier || panel.serviceTier, permission } };
        await run('model-step', { key: direction > 0 ? 'ArrowRight' : 'ArrowLeft', operation: entry.operation });
        let stable = 0;
        await waitFor(async () => {
          const prompt = await probePrompt(entry);
          if (prompt?.invalid) throw error('窗口或会话已变化，请重新检查设置。');
          if (prompt) {
            entry.prompt = prompt;
            pendingPrompts.set(threadId, entry);
            const keep = prompt.buttons.find(button => button.label === '使用完整访问权限');
            if (keep && prompt.auto && effort === 'ultra' && order[next] === effort && permission === 'full-access' &&
                request.confirmUltra && request.autoUltra && authorized?.()) {
              await probePrompt(entry, { version: prompt.version, buttonId: keep.id, automatic: true }).catch(() => {});
            }
            return true;
          }
          const current = await run('model-current').catch(() => null);
          stable = current?.effort === order[next] ? stable + 1 : 0;
          return stable >= (order[next] === 'ultra' ? 5 : 1);
        }, Boolean, '桌面尚未确认推理强度变更。');
        if (pendingPrompts.has(threadId)) return;
        index = next;
      }
    });
    if (pendingPrompts.has(threadId)) return { operation: pendingPrompts.get(threadId).operation };
    return waitFor(() => run('model-current'), value => value?.model === expectedModel &&
      (!effort || value.effort === effort) && (!serviceTier || value.serviceTier === serviceTier) &&
      (effort !== 'ultra' || !permission || value.permission === permission),
    '桌面设置未能全部确认，请重新查看当前设置。');
  }

  async function checkPrompts(page, id) {
    for (const entry of pendingPrompts.values()) {
      if (entry.page !== page && entry.threadId !== id) continue;
      await refreshPrompt(entry);
      if (pendingPrompts.has(entry.threadId)) throw error('请先处理 Codex 弹窗。');
    }
  }

  async function navigate(id, { stillCurrent = () => true, openMissing } = {}) {
    if (!stillCurrent()) return;
    const windows = await snapshots('locate', id);
    const active = windows.filter(({ view }) => view.id === id);
    const candidates = active.length ? active : windows.filter(({ view }) => view.hasRow);
    const targets = candidates.length ? candidates : windows;
    const ambiguous = () => Object.assign(error('无法确认唯一的目标窗口，请先在电脑上打开对应会话。'), { code: 'THREAD_WINDOW_AMBIGUOUS' });
    if (targets.length !== 1) throw ambiguous();
    const [{ page, view }] = targets;
    if (view.id === id && !view.opening) return;
    function checkWindow(view) {
      if (view.chatgptMode) throw Object.assign(error('桌面当前处于 ChatGPT 模式。'), { code: 'DESKTOP_MODE_MISMATCH' });
      if (view.blockedByDialog) throw error('请先处理 Codex 弹窗。');
    }
    await checkPrompts(page, id);
    checkWindow(view);
    if (!stillCurrent()) return;
    let started = view.selecting;
    let clicked = false;
    if (!started && view.hasRow) {
      try { clicked = await invoke(page, 'open', { threadId: id }); }
      catch (failure) { if (failure.code !== 'THREAD_NOT_VISIBLE') throw failure; }
    }

    // A click can be ignored during a sidebar redraw. Only retry via the OS
    // before navigation starts and while the same local window is unambiguous.
    let native = false;
    let since = Date.now();
    const fallback = async () => {
      if (!openMissing) throw Object.assign(error('桌面侧栏没有可用的会话入口。'), { code: 'THREAD_NOT_VISIBLE' });
      if (windows.length !== 1) throw ambiguous();
      if (!stillCurrent()) return;
      await openMissing(id);
      native = true;
      since = Date.now();
    };
    if (!clicked && !started) await fallback();
    for (let attempt = 0; stillCurrent(); attempt++) {
      if (attempt) await delay(Math.min(25 * 2 ** (attempt - 1), 150));
      if (!stillCurrent()) return;
      const latest = await snapshots('locate', id);
      const matches = latest.filter(({ view }) => view.id === id);
      if (matches.length > 1) throw ambiguous();
      if (matches.length && !matches[0].view.opening) {
        readings.delete('read:' + id);
        return;
      }
      const current = latest.find(window => window.page === page)?.view;
      if (current) {
        checkWindow(current);
        started ||= current.selecting || current.opening;
        if (!native && !started && Date.now() - since >= 300) {
          if (latest.length !== 1 || current.id !== view.id) throw ambiguous();
          await fallback();
        }
      }
      if (Date.now() - since >= 3500) {
        throw Object.assign(error('Codex 尚未确认打开目标会话，请检查桌面是否仍在加载。'), { code: 'THREAD_OPEN_UNCONFIRMED' });
      }
    }
  }

  async function change(id, action, input) {
    if (!threadIdPattern.test(id)) throw error('会话编号无效。', 400);
    if (writing || capturing) throw Object.assign(error('MORAI 正在与 Codex 同步，请稍后重试。', 429),
      { beforeSend: action === 'send' });
    writing = true;
    frames.clear();
    let staging = false;
    try {
      if (action === 'open') return await navigate(id, input);
      const views = await snapshots();
      const targets = views.filter(({ view }) => view.id === id && !view.opening);
      if (targets.length !== 1) throw error('桌面未打开唯一的目标会话，请先选中对应窗口。');
      const [{ page, view, turnStates }] = targets;
      await checkPrompts(page, id);
      if (action === 'steer') {
        if (!view.active) return false;
        const request = await appRequester(page);
        if (!request) return false;
        let expectedTurnId = turnStates?.[id]?.turnId;
        if (!expectedTurnId) {
          const { data } = await request('thread/turns/list', { threadId: id, limit: 1, sortDirection: 'desc', itemsView: 'summary' });
          expectedTurnId = data?.find(turn => turn.status === 'inProgress')?.id;
        }
        if (!expectedTurnId) throw error('尚未同步到当前 Codex 轮次，请稍后重试。');
        await request('turn/steer', {
          threadId: id, expectedTurnId, input: input.items, clientUserMessageId: input.clientId
        });
        return true;
      }
      if (action === 'answer') {
        const { requests } = await readRequests(page, id);
        const group = pendingQuestions({ id, requests }, [], true)
          .find(group => group.key === input.key);
        if (!group) throw error('问题已处理或不再有效。');
        if ((await invoke(page, 'read')).id !== id) throw error('桌面当前会话已切换。');
        const reply = await page.evaluate(inspectRequests, { operation: 'answer', target: args(page).target,
          threadId: id, requestId: group.requestId, result: answerPayload(group, input.answers) });
        if (!reply.confirmed) throw error(reply.issue ?? '回答尚未确认，请刷新会话。');
        return;
      }
      if (action === 'slash-commands') return await slashCommands(page, id, input);
      if (action === 'goal') return await threadGoal(page, id, input);
      if (action === 'native-panels' || action === 'native-panel-action') {
        const scope = { threadId: id, nativePanel: input };
        if (input.operation === 'cancel') {
          await invoke(page, 'command-dismiss', scope);
          for (let attempt = 0; attempt < 6; attempt++) {
            if (await invoke(page, 'command-cleanup', scope)) return [];
            await delay(75);
          }
          throw error('Codex 菜单尚未关闭，请重试。');
        }
        if (input.operation === 'fill') {
          const output = await page.evaluateHandle(inspectDesktop, args(page, action, scope));
          let handle;
          try {
            handle = await output.getProperty('element');
            const field = handle.asElement();
            if (!field) throw error('请求或输入框已变化，请刷新后继续。');
            if (await field.evaluate(node => node.tagName === 'SELECT')) await field.selectOption(input.value, { timeout: 1500 });
            else await field.fill(input.value, { timeout: 1500 });
          } finally {
            await handle?.dispose();
            await output.dispose();
          }
        } else if (input.operation === 'click') {
          if (!await invoke(page, action, scope)) throw error('请求已结束，请刷新后继续。');
          await delay(100);
        }
        const panels = await invoke(page, 'native-panels', scope);
        if (input.token && !panels.length) await invoke(page, 'command-cleanup', scope);
        return panels;
      }
      if (action === 'permissions') return await permissions(page, id, input.permissionMode);
      if (action === 'model-settings') return await modelSettings(page, id, input.catalog, input.request, input.owner, input.authorized);
      if (action === 'send-draft') {
        let expected;
        for (let attempt = 0; ; attempt++) {
          try {
            expected = await invoke(page, action, { threadId: id, modelValue: input });
            break;
          } catch (failure) {
            if (failure.code !== 'CDP_SEND_NOT_READY' || attempt >= 30) throw failure;
            await delay(160);
          }
        }
        const comparable = text => text.trim().replace(/\s+/g, ' ');
        const text = comparable(expected.text);
        for (let attempt = 0; attempt < 16; attempt++) {
          const latest = await invoke(page, 'read').catch(() => null);
          if (latest?.id !== id) break;
          const echoed = latest.items.find(item => item.kind === 'userMessage' && !expected.before.includes(item.id) &&
            comparable(item.text) === text && expected.paths.every(path => item.mentions?.some(mention => mention.path === path)));
          if (echoed) return echoed;
          await delay(180);
        }
        throw error('已点击发送，尚未确认桌面草稿的发送结果。请核对会话，避免重复发送。');
      }
      if (action !== 'send') {
        await invoke(page, action, { threadId: id, ...input });
        if (action === 'approval') {
          for (let attempt = 0; attempt < 16; attempt++) {
            const latest = await invoke(page, 'read');
            if (latest.id !== id) break;
            if (!latest.visibleApprovalIds.includes(input.requestId)) return;
            await new Promise(resolve => setTimeout(resolve, 180));
          }
          throw error('审批结果尚未确认，请查看会话里的最新请求状态。');
        }
        return;
      }
      staging = true;
      const draftId = randomUUID();
      const scopedDraft = { threadId: id, draftId, references: input.references, immediate: input.immediate,
        modelValue: input.draftCheck };
      let draft;
      let handle;
      let submitAttempted = false;
      let nativeQueued;
      try {
        for (let attempt = 0; ; attempt++) {
          if (await invoke(page, 'reset-attachments', scopedDraft)) break;
          if (attempt === 31) throw error('未能移除桌面输入框中的旧附件，手机消息未提交。');
          await new Promise(resolve => setTimeout(resolve, 75));
        }
        draft = await page.evaluateHandle(inspectDesktop, args(page, 'editor', { ...scopedDraft, message: input.message }));
        handle = await draft.getProperty('element');
        const editor = handle.asElement();
        if (!editor) {
          const issue = await draft.getProperty('issue');
          try { throw error(await issue.jsonValue()); }
          finally { await issue.dispose(); }
        }
        const imageDigests = [];
        for (const file of input.images) {
          const bytes = await readFile(file.path);
          if (input.onSubmit) imageDigests.push(sha256(bytes));
          await invoke(page, 'paste-image', { ...scopedDraft, image: { name: file.name, mime: file.mime, bytes: bytes.toString('base64') } });
          let ready = false;
          for (let attempt = 0; attempt < 24; attempt++) {
            if (await invoke(page, 'confirm-image', scopedDraft)) { ready = true; break; }
            if (attempt === 11) await invoke(page, 'drop-image', scopedDraft);
            await new Promise(resolve => setTimeout(resolve, 150));
          }
          if (!ready) throw error('Codex 未确认图片附件，消息未发送。图片仍保存在 MORAI 的发送队列中。');
        }
        async function stageMessage() {
          const method = await invoke(page, 'prepare-text', scopedDraft);
          if (method === 'verify') return;
          if (method === 'fill') await editor.fill(input.references.length ? '' : input.message, { timeout: 2000 });
          if (input.references.length) await invoke(page, 'paste-references', scopedDraft);
        }
        await editor.focus({ timeout: 2000 });
        await stageMessage();
        await input.onSubmit?.(input.message, imageDigests);
        for (let attempt = 0; ; attempt++) {
          try {
            submitAttempted = true;
            nativeQueued = await invoke(page, 'send', { ...scopedDraft, message: input.message }) === 'queued';
            break;
          } catch (failure) {
            if (!['CDP_SEND_NOT_READY', 'CDP_DRAFT_RESTORED', 'CDP_DRAFT_TEXT_CHANGED', 'CDP_REFERENCES_NOT_READY'].includes(failure.code) ||
                attempt >= (failure.code === 'CDP_SEND_NOT_READY' ? 30 : 5)) throw failure;
            submitAttempted = false;
            await new Promise(resolve => setTimeout(resolve, 160));
            if (failure.code === 'CDP_DRAFT_RESTORED' ||
                failure.code === 'CDP_DRAFT_TEXT_CHANGED' && !input.draftCheck?.protect) await stageMessage();
          }
        }
      } catch (failure) {
        if (!submitAttempted || failure.beforeSend) {
          await invoke(page, 'cleanup-draft', scopedDraft).catch(() => {});
          if (!failure.status) throw Object.assign(error('Codex 输入尚未准备好，消息未提交。'), { beforeSend: true });
          failure.beforeSend = true;
        } else {
          failure.uncertain = true;
        }
        throw failure;
      } finally {
        await handle?.dispose().catch(() => {});
        await draft?.dispose().catch(() => {});
      }
      const before = new Set(view.items.map(item => item.id));
      const normalize = value => value.trim().replace(/\s+/g, ' ');
      const match = normalize(input.message);
      const replies = questionReplies(input.message);
      const echoed = item => {
        if (item.kind !== 'userMessage' || before.has(item.id)) return false;
        if (replies.length) {
          const received = questionReplies(item.text);
          return received.length === replies.length && replies.every((reply, index) => {
            const row = received[index];
            return row.questionItemId === reply.questionItemId && row.question === reply.question && row.answer === reply.answer;
          });
        }
        if (normalize(item.text) !== match) return false;
        return Boolean(match) || input.references.every(reference => item.mentions?.some(mention => mention.kind === reference.kind &&
          (mention.path === reference.path || normalize(mention.label.replace(/^[@$]/, '')) === normalize(reference.label))));
      };
      for (let attempt = 0; attempt < 16; attempt++) {
        const latest = await invoke(page, 'read').catch(() => undefined);
        if (latest?.id !== id) break;
        const submitted = latest.items.find(echoed);
        if (submitted) return submitted;
        if (nativeQueued && latest.active) {
          nativeQueued = !await invoke(page, 'promote-native-queued', { ...scopedDraft, message: input.message }).catch(() => false);
        }
        await delay(180);
      }
      throw Object.assign(error(cdpSendUnconfirmed), { uncertain: true });
    } catch (failure) {
      if (action === 'send' && !staging) failure.beforeSend = true;
      if (failure.status) throw failure;
      throw Object.assign(error('桌面已变化或断开，请检查目标会话后重试。'), { cause: failure });
    } finally { writing = false; }
  }

  async function captureRemoteImage(page, size, quality) {
    const deadline = Date.now() + 4500;
    const fallback = timeout => page.screenshot({ type: 'jpeg', quality, scale: 'css', timeout });
    if (size.width * size.height * size.pixelRatio ** 2 > 16_000_000) return fallback(4500);

    let session = captureSessions.get(page);
    let timer;
    const timedOut = () => error('桌面画面抓取超时，请稍后再试。', 503);
    try {
      const capture = async () => {
        session ??= await page.context().newCDPSession(page);
        if (Date.now() >= deadline) {
          void session.detach().catch(() => {});
          throw timedOut();
        }
        return session.send('Page.captureScreenshot', { format: 'jpeg', quality, optimizeForSpeed: true });
      };
      const { data } = await Promise.race([
        capture(), new Promise((_, reject) => { timer = setTimeout(() => reject(timedOut()), 4500); })
      ]);
      captureSessions.set(page, session);
      return Buffer.from(data, 'base64');
    } catch (failure) {
      captureSessions.delete(page);
      if (session) void session.detach().catch(() => {});
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw failure;
      return fallback(remaining);
    } finally { clearTimeout(timer); }
  }

  async function remoteView(threadId) {
    if (threadId !== undefined && !threadIdPattern.test(threadId)) throw error('会话编号无效。', 400);
    const visible = (await snapshots()).filter(({ view }) => view.shell && !view.opening);
    const bound = pendingPrompts.get(threadId);
    if (bound) {
      const target = visible.find(item => item.page === bound.page);
      if (!target || (await probePrompt(bound))?.invalid) throw error('原窗口已变化，请在电脑处理。');
      return target;
    }
    const matched = threadId ? visible.filter(({ view }) => view.id === threadId) : [];
    if (visible.length !== 1 && matched.length !== 1) throw error('目前无法确定要控制的 Codex 窗口。', 409);
    return matched[0] ?? visible[0];
  }

  async function openOffscreenPage(source, threadId, authorized) {
    if (!threadIdPattern.test(threadId ?? '')) throw error('请先打开一条本地 Codex 会话。', 422);
    const route = '/local/' + threadId + '?morai-offscreen=' + randomUUID();
    const opened = await source.evaluate(async path => {
      if (typeof window.electronBridge?.sendMessageFromView !== 'function') return false;
      await window.electronBridge.sendMessageFromView({ type: 'open-in-new-window', path });
      return true;
    }, route);
    if (!opened) throw error('此版本的 Codex 无法打开独立会话窗口。', 422);
    // Match the exact startup route on a new window. Parallel desktop windows may open the same thread.
    let page;
    const deadline = performance.now() + 12_000;
    try {
      do {
        page ??= source.context().pages().find(candidate => initialWindowRoute(candidate.url()) === route);
        if (!authorized()) throw error('远程操控授权已失效。', 403);
        if (page) {
          const ready = await page.evaluate(() =>
            Boolean(document.querySelector('[data-sidebar-navigation-root], [data-codex-composer-root]'))).catch(() => false);
          if (ready) return page;
        }
        await delay(100);
      } while (performance.now() < deadline);
      throw error(page ? 'Codex 离屏窗口加载超时。' : 'Codex 未能创建独立离屏窗口。', 422);
    } catch (failure) {
      await page?.close().catch(() => {});
      throw failure;
    }
  }

  async function openRemoteVideo(owner, { threadId, offer, viewport, compatible, fps = 60, requireFps }, authorized) {
    if (!remoteVideoRates.includes(fps)) throw error('目标帧率无效。请选择 60、90 或 120 FPS。', 400);
    const media = typeof offer === 'string' && offer.startsWith('v=0') ? offer.split(/\r?\n(?=m=)/).slice(1) : [];
    const streams = media.filter(section => section.startsWith('m=video '));
    const channels = media.filter(section => /^m=application \d+ (?:UDP|TCP)\/DTLS\/SCTP webrtc-datachannel\r?$/m.test(section));
    if (streams.length !== 1 || !/^a=recvonly\r?$/m.test(streams[0]) || channels.length > 1 || media.length !== 1 + channels.length) {
      throw error('无效的 WebRTC 连接请求。', 400);
    }
    const layout = viewport && remoteLayout(viewport);
    const offscreen = viewport?.layout === 'offscreen';
    const { page: source, view } = await remoteView(threadId);
    const isDesktopPage = desktopPage(source.url());
    const background = !offscreen && isDesktopPage && await source.evaluate(() => document.hidden);
    if (!authorized()) throw error('远程操控授权已失效。', 403);
    if (videoSessions.size >= 2 || [...videoSessions.values()].some(video => video.source === source)) {
      throw error('这个桌面窗口已在推流。', 409);
    }
    const canCapture = compatible !== true && layout && isDesktopPage && !background && /^a=rtpmap:\d+ H264\/90000\r?$/im.test(streams[0]);
    if (offscreen && (!canCapture || !windowsCaptureBinary())) throw error('离屏竖屏需要 Windows 原生采集和 H.264 WebRTC。', 422);
    if (offscreen && writing) throw error('桌面正在更新，请稍后重试离屏连接。', 429);
    const offscreenThread = offscreen ? (threadId ?? view.id) : undefined;
    let page = source;
    const id = randomUUID();
    const scroll = channels.length ? ({ frame, x, y, direction, distance }) => {
      if (typeof frame !== 'string' || frames.get(frame)?.videoId !== id) throw error('画面已过期，请在新画面上操作。', 410);
      return remoteAction(owner, { kind: 'scroll', continuous: true, frame, x, y, direction, distance }, authorized);
    } : undefined;
    const canView = () => authorized() && isPage(page.url());
    const entry = { owner, page, source, ...(background ? { capture: 'background' } : {}) };
    videoSessions.set(id, entry);
    if (canCapture && writing && requireFps === true && fps > 60) {
      videoSessions.delete(id);
      throw error('远程画面正在更新，请稍候重试高帧率推流。', 429);
    }
    if (canCapture && !writing) {
      writing = true;
      const previous = offscreen ? undefined : remoteViewports.get(source);
      let target, native;
      try {
        let previousForeground;
        if (offscreen) {
          previousForeground = await windowsCaptureForeground();
          page = await openOffscreenPage(source, offscreenThread, authorized);
          entry.page = page;
          entry.close = () => page.close();
        } else await setRemoteLayout(page, { mode: 'desktop' });
        target = await locateWindowsCapture(await browser(), page, { offscreen, previousForeground });
        if (target && canView()) {
          const dimensions = await target.setLayout(layout);
          const { createNativeRemoteVideo } = await import('./native-remote-video.mjs');
          native = createNativeRemoteVideo(page, target, canView, () => {
            if (entry.nativeLayout) videoSessions.delete(id);
          }, scroll, fps);
          const answer = await native.start(offer, dimensions);
          Object.assign(entry, native, {
            nativeLayout: layout, fixedNativeLayout: dimensions.fixedLayout, inputScale: dimensions.viewport.inputScale ?? 1,
            targetFps: fps, pendingOffscreenThread: offscreenThread, threadDeadline: offscreen ? Date.now() + 15_000 : undefined
          });
          return { id, answer, capture: 'native', scrollPipeline: Boolean(scroll) };
        }
      } catch (failure) {
        if (native) await native.close();
        else if (target) await target.restore().catch(() => {});
        if (offscreen) {
          videoSessions.delete(id);
          if (page !== source) await page.close().catch(() => {});
          console.warn('离屏画面无法启动。', failure.message);
          throw failure.status ? failure : error('Codex 离屏采集暂时不可用。', 422);
        }
        console.warn('原生画面不可用，切换到兼容采集。', failure.message);
      } finally {
        if (previous && !entry.nativeLayout) await setRemoteLayout(page, previous).catch(() => {});
        writing = false;
      }
    }
    if (offscreen) {
      videoSessions.delete(id);
      if (page !== source) await page.close().catch(() => {});
      throw error('无法匹配独立 Codex 窗口。', 422);
    }
    if (!canView()) {
      videoSessions.delete(id);
      throw error('远程操控授权已失效。', 403);
    }
    if (requireFps === true && fps > 60 && !background) {
      videoSessions.delete(id);
      throw error(`当前无法启动 ${fps} FPS 原生推流。可以重试，或在菜单中选择 60 FPS。`, 422);
    }
    const video = createRemoteVideo(page, id, canView, () => videoSessions.delete(id), scroll, background);
    Object.assign(entry, video);
    return { id, answer: await video.start(offer), capture: entry.capture, scrollPipeline: Boolean(scroll) };
  }

  function closeRemoteVideo(owner, id) {
    const video = videoSessions.get(id);
    if (video?.owner === owner) return video.close?.();
  }

  async function remoteFrame(owner, threadId, { conserveBandwidth = false, videoId } = {}) {
    const screenshot = videoId === undefined;
    if (writing || screenshot && capturing) throw error('远程画面正在更新。', 429);
    if (screenshot) capturing = true;
    const revision = scrollRevision;
    try {
      const video = videoSessions.get(videoId);
      if (videoId !== undefined && (!video || video.owner !== owner || !video.keepAlive?.())) throw error('WebRTC 画面已关闭。', 410);
      const { page, view } = video ? { page: video.page, view: await invoke(video.page, 'read') } : await remoteView(threadId);
      if (video?.nativeLayout?.mode === 'offscreen') {
        if (view.id === video.pendingOffscreenThread && !view.opening) video.pendingOffscreenThread = undefined;
        if (video.pendingOffscreenThread && Date.now() >= video.threadDeadline) {
          video.close();
          throw error('Codex 未能打开请求的离屏会话。', 422);
        }
        if (view.opening || video.pendingOffscreenThread) throw error('Codex 正在载入离屏会话。', 409);
      }
      if (video && (!view.shell || view.opening)) {
        video.close();
        throw error('WebRTC 画面已关闭。', 410);
      }
      const url = page.url();
      const size = await page.evaluate(inspectRemoteViewport, { captureTargets: true });
      if (!size.width || !size.height || size.width * size.height > 16_000_000) throw error('Codex 窗口尺寸暂不支持远程显示。');
      video?.setBackground?.(size.background);
      const image = video ? undefined : await captureRemoteImage(page, size, conserveBandwidth ? 65 : 86);
      const latest = video ? view : await invoke(page, 'read');
      if (writing) throw error('远程画面正在更新。', 429);
      if (page.url() !== url || latest.id !== view.id || !latest.shell || latest.opening ||
          latest.visibleApprovalIds.join(',') !== view.visibleApprovalIds.join(',')) {
        throw error('Codex 画面已变化，正在等待新画面。', 409);
      }
      const now = Date.now();
      for (const [id, frame] of frames) if (frame.expires <= now) frames.delete(id);
      if (frames.size >= 12) frames.delete(frames.keys().next().value);
      const id = randomUUID();
      frames.set(id, {
        owner, page, url, videoId, revision, threadId: view.id, approvals: latest.visibleApprovalIds.join(','),
        width: size.width, height: size.height, expires: now + 12_000
      });
      const layout = video?.nativeLayout ?? remoteViewports.get(page);
      return {
        id, image, threadId: view.id, layout: layout?.mode ?? 'desktop',
        ...(video ? { targetFps: video.targetFps ?? 60, capture: video.capture } : {}),
        ...(video?.nativeLayout ? {
          capture: 'native', layoutWidth: layout.width, layoutHeight: layout.height, layoutCaptureSize: layout.captureSize,
          fixedNativeLayout: video.fixedNativeLayout
        } : {}),
        width: size.width, height: size.height, textFocus: size.focus, textTargets: size.textTargets,
        historyPending: Boolean(size.historyPending),
        streamStats: video?.diagnostics()
      };
    } finally { if (screenshot) capturing = false; }
  }

  async function setRemoteLayout(page, { mode, width, height }) {
    const previous = remoteViewports.get(page);
    if (mode === 'desktop') {
      if (!previous) return;
      await previous.session.send('Emulation.clearDeviceMetricsOverride');
      remoteViewports.delete(page);
      await previous.session.detach().catch(() => {});
      return;
    }
    if (previous?.mode === mode && previous.width === width && previous.height === height) return;
    const session = previous?.session ?? await page.context().newCDPSession(page);
    try {
      await session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      remoteViewports.set(page, { session, mode, width, height });
    } catch (error) {
      if (!previous) await session.detach().catch(() => {});
      throw error;
    }
  }

  async function remoteAction(owner, input, authorized = () => true) {
    const kind = input?.kind;
    const continuous = kind === 'scroll' && input.continuous === true;
    if (writing || capturing && !continuous) throw error('远程画面正在更新，请稍后再试。', 429);
    const frame = frames.get(input?.frame);
    if (!frame || frame.owner !== owner || frame.expires <= Date.now()) throw error('画面已过期，请在新画面上操作。', 410);
    const video = videoSessions.get(frame.videoId);
    if (continuous ? !video || video.owner !== owner : frame.revision !== scrollRevision) {
      throw error('画面已过期，请在新画面上操作。', 410);
    }
    const point = (value, dimension) => Number.isFinite(value) && value >= 0 && value < 1 ? Math.floor(value * dimension) : -1;
    const x = point(input.x, frame.width);
    const y = point(input.y, frame.height);
    const steps = ['tap', 'scroll'].includes(kind) && x >= 0 && y >= 0;
    const text = kind === 'text' && typeof input.text === 'string' && input.text.length > 0 && input.text.length <= 6000;
    const key = kind === 'key' && ['Enter', 'Escape', 'Backspace', 'Tab'].includes(input.key);
    const viewport = kind === 'viewport' && remoteLayout(input);
    if (!steps && !text && !key && !viewport) throw error('远程操作参数无效。', 400);
    if (kind === 'scroll' && ![-1, 1].includes(input.direction)) throw error('滚动方向无效。', 400);
    if (kind === 'scroll' && input.distance !== undefined &&
        (!Number.isInteger(input.distance) || input.distance < 1 || input.distance > frame.height)) {
      throw error('滚动距离无效。', 400);
    }
    writing = true;
    if (!continuous) frames.clear();
    try {
      const { page, url } = frame;
      if (page.url() !== url || !isPage(url)) throw error('Codex 窗口已切换，请刷新画面。', 410);
      if (continuous) {
        if (!authorized()) throw error('远程操控授权已失效。', 403);
        if (!video.keepAlive()) throw error('WebRTC 画面已关闭。', 410);
        const distance = input.distance ?? Math.min(560, frame.height * 0.75);
        const applied = await video.wheel({ x, y, delta: input.direction * distance, width: frame.width, height: frame.height, url },
          () => authorized() && page.url() === url);
        if (!applied) {
          if (!authorized()) throw error('远程操控授权已失效。', 403);
          throw error('画面或滑动位置已变化，请刷新画面。', 409);
        }
        scrollRevision++;
        return;
      }
      const latest = await invoke(page, 'read');
      if (latest.id !== frame.threadId || !latest.shell || latest.opening || latest.visibleApprovalIds.join(',') !== frame.approvals) {
        throw error('Codex 窗口或审批已变化，请刷新画面。', 410);
      }
      const state = await page.evaluate(inspectRemoteViewport, { point: steps ? { x, y } : undefined });
      if (state.width !== frame.width || state.height !== frame.height || (!viewport && !state.allowedTarget) ||
          (text && !state.focus) || page.url() !== url) {
        throw error('画面或输入焦点已变化。请刷新画面或先点选文字输入框。', 409);
      }
      if (!authorized()) throw error('远程操控授权已失效。', 403);
      if (frame.videoId !== undefined && !video?.keepAlive()) throw error('WebRTC 画面已关闭。', 410);
      if (viewport) {
        if (video?.nativeLayout) return { restartVideo: true };
        if (viewport.mode === 'offscreen') throw error('请通过 WebRTC 打开离屏竖屏。', 409);
        return await setRemoteLayout(page, viewport);
      }
      const inputScale = video?.inputScale ?? 1;
      if (kind === 'tap') {
        await page.mouse.click(x * inputScale, y * inputScale);
        return { textFocus: (await page.evaluate(inspectRemoteViewport)).focus, tappedText: state.textTarget };
      } else if (kind === 'scroll') {
        const distance = input.distance ?? Math.min(560, frame.height * 0.75);
        await page.mouse.move(x * inputScale, y * inputScale);
        await page.mouse.wheel(0, input.direction * distance * inputScale ** 2);
      } else if (text) await page.keyboard.insertText(input.text);
      else await page.keyboard.press(input.key);
    } finally { writing = false; }
  }

  return {
    pages,
    async setCdpEndpoint(address) {
      const next = cdpDesktopEndpoint(address);
      if (!next) throw error('桌面连接地址无效。');
      if (endpoint !== next) {
        await this.closeRemoteVideos();
        frames.clear();
        pendingPrompts.clear();
        endpoint = next;
        connection = undefined;
        readings.clear();
      }
      await browser();
    },
    openRemoteVideo,
    closeRemoteVideo,
    async closeRemoteVideos() {
      await Promise.allSettled([...videoSessions.values()].map(video => video.close?.()));
    },
    remoteFrame,
    remoteAction,
    async activeThreadId() { return desktopThreadId(await snapshots('locate')); },
    async index() {
      const views = await snapshots('index');
      const workspaces = new Map();
      const threads = new Map();
      const activeThreads = new Map(views.flatMap(({ view }) =>
        view.id && !view.opening && (view.canSend || view.active) ? [[view.id, view.active]] : []));
      const activity = new Map(views.flatMap(({ turnStates }) => Object.entries(turnStates ?? {})));
      for (const { page, view, pendingActions = [] } of views) {
        for (const [id, pending, requestId] of pendingActions) {
          if (!activity.get(id)?.pending) activity.set(id, { ...activity.get(id), ...pendingRequest(pending, requestId) });
        }
        const id = view.id || (view.blockedByDialog && lastThreads.get(page));
        if (!id || view.opening) continue;
        const pending = pendingAction(view) || (view.blockedByDialog || pendingPrompts.has(id) ? { pending: 'attention' } : null);
        if (pending && !activity.get(id)?.pending) activity.set(id, { ...activity.get(id), ...pending });
      }
      for (const { view } of views) {
        for (const project of view.projects) {
          if (!workspaces.has(project.id)) workspaces.set(project.id, { ...project, count: 0 });
        }
        for (const row of view.threads) {
          const previous = threads.get(row.id);
          const preferred = previous && previous.workspaceId !== 'unassigned' ? previous : row;
          const nativeRunning = row.running === true || previous?.running === true;
          const running = activity.get(row.id)?.active ?? activeThreads.get(row.id) ?? (nativeRunning || (row.running ?? previous?.running));
          threads.set(row.id, { ...preferred, pinned: Boolean(previous?.pinned || row.pinned),
            running });
        }
      }
      for (const row of threads.values()) {
        const group = workspaces.get(row.workspaceId) ?? { id: row.workspaceId, name: row.workspace, count: 0 };
        group.count++;
        workspaces.set(group.id, group);
      }
      return { threads: [...threads.values()], workspaces: [...workspaces.values()], activity: Object.fromEntries(activity),
        desktopThreadId: desktopThreadId(views) };
    },
    async snapshot(id) {
      if (pendingPrompts.has(id)) {
        const prompt = await desktopPrompt(id);
        if (prompt && !prompt.done) return { desktopPrompt: true, canSend: false, approvals: [], questions: [] };
      }
      const windows = await snapshots('read', id);
      const matching = windows.filter(({ view }) => view.id === id && !view.opening);
      if (!matching.length && windows.some(({ page, view }) => !view.id && view.blockedByDialog &&
          (lastThreads.get(page) === id || windows.length === 1 && !lastThreads.has(page)))) {
        return { desktopPrompt: true, canSend: false, approvals: [], questions: [] };
      }
      if (matching.length !== 1) return;
      const [{ page, view, requests, goalRevision, turnStates, turnFailure }] = matching;
      lastThreads.set(page, id);
      if (view.blockedByDialog && !view.otherRequests && !view.approvals.length && !requests?.length) {
        return { desktopPrompt: true, canSend: false, approvals: [], questions: [] };
      }
      const { title, canSend, items, approvals, otherRequests, currentPermission, suggestedReply,
        model, effort, serviceTier, collaborationMode } = view;
      const active = turnStates?.[id]?.active ?? view.active;
      const turnId = turnStates?.[id]?.turnId ?? view.turnId;
      const messages = items.map(({ mentions, ...item }) => ({
        ...item,
        ...(item.kind === 'userMessage' ? questionReplyView(item.text) : {}),
        ...(mentions ? { references: mentions.map(({ kind, label }) => ({ kind, label })) } : {})
      }));
      const turns = [...new Map(items.map(item => [item.turnId, item.desktopTurnId]))].map(([key, desktopTurnId]) => ({
        id: key, desktopTurnId, status: active && key === turnId ? 'inProgress' : 'completed'
      }));
      if (turnFailure) {
        const failedId = turnStates[id].turnId;
        const turn = turns.find(row => row.id === failedId);
        const failure = { status: 'failed', error: localizeTurnError(turnFailure) };
        if (turn) Object.assign(turn, failure);
        else turns.push({ id: failedId, desktopTurnId: failedId, ...failure });
      }
      return { title, active, turnId, canSend, items: messages, approvals, otherRequests, currentPermission, suggestedReply,
        model, effort, serviceTier, collaborationMode, goal: snapshotGoal(page, id, goalRevision),
        questions: pendingQuestions({ id, requests }, [], true), commands: [], progress: [],
        turns };
    },
    open: (id, options) => change(id, 'open', options),
    appRequester,
    answer: (id, body) => change(id, 'answer', body),
    nativePanels: (id, input) => change(id, input.operation ? 'native-panel-action' : 'native-panels', input),
    modelSettings: (id, catalog) => change(id, 'model-settings', { catalog }),
    desktopPrompt, resolvePrompt, renameVisibleThread,
    setModelSettings(id, request, catalog, owner, authorized) {
      if (!request || typeof request !== 'object' || Array.isArray(request) ||
        Object.entries(request).some(([key, value]) => ['confirmUltra', 'autoUltra'].includes(key) ? typeof value !== 'boolean' :
          !['model', 'effort', 'serviceTier'].includes(key) || typeof value !== 'string')) {
        throw error('模型设置无效。', 400);
      }
      return change(id, 'model-settings', { catalog, request, owner, authorized });
    },
    slashCommands: (id, input, authorized) => change(id, 'slash-commands', { ...input, authorized }),
    goal: (id, input) => change(id, 'goal', input),
    permissionSettings: id => change(id, 'permissions', {}),
    setPermissionMode(id, body) {
      const mode = body?.permissionMode;
      if (!Object.hasOwn(permissionModes, mode) || (mode === 'full-access' && body.confirmFullAccess !== true)) {
        throw error('请选择有效权限模式，并确认完全访问变更。', 400);
      }
      return change(id, 'permissions', { permissionMode: mode });
    },
    async draftConflict(id) {
      const targets = (await snapshots()).filter(({ view }) => view.id === id && !view.opening);
      if (targets.length !== 1 || writing || pendingPrompts.has(id)) throw error('请等待桌面就绪。', 429);
      return invoke(targets[0].page, 'draft-check', { threadId: id });
    },
    sendDraft(id, token) {
      if (typeof token !== 'string' || !token) throw error('请先确认桌面草稿。', 400);
      return change(id, 'send-draft', { token });
    },
    send(id, body, images = [], onSubmit) {
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      const references = body?.references ?? [];
      const message = text || (images.length ? '请查看所附图片。' : '');
      if (!Array.isArray(references) || references.some(entry => !entry || !['plugin', 'skill'].includes(entry.kind) ||
        ![entry.name, entry.label, entry.path].every(value => typeof value === 'string' && value) ||
        entry.kind === 'plugin' && !entry.path.startsWith('plugin://'))) {
        throw error('插件或技能引用无效。', 400);
      }
      if ((!message && !references.length) || message.length > 6000 || body?.attachments?.length) {
        throw error('请输入消息或添加附件、插件、技能，消息最多 6000 字符。', 400);
      }
      return change(id, 'send', { message, images, references, onSubmit, immediate: body.immediate === true, draftCheck: body.draftCheck });
    },
    async steer(id, items, clientId) {
      try { return await change(id, 'steer', { items, clientId }); }
      catch (failure) {
        if (failure.code === 'CDP_LEGACY_REQUEST_UNSUPPORTED') return false;
        failure.beforeSend = !failure.uncertain;
        throw failure;
      }
    },
    approve: (id, body) => change(id, 'approval', { requestId: body?.id, decision: body?.decision }),
    interrupt: (id, body) => change(id, 'interrupt', { turnId: body?.turnId })
  };
}
