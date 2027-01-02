import { setTimeout as delay } from 'node:timers/promises';
import { createElectronCdpCore } from '../../cdp-core.mjs';
import { assertDesktopUnblocked } from '../../desktop-dialog.mjs';
import { antigravityLabels, antigravitySelectors, antigravityShellSelector, effortNameMap } from './dom-selectors.mjs';

const uuidPattern = /[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/i;
const issue = (message, status = 409, extra) => Object.assign(new Error(message), { status, ...extra });

export function isAntigravityPageUrl(url) {
  if (!url || typeof url !== 'string') return false;
  if (/^(?:data:|about:|devtools:|chrome-extension:|plugin:)/i.test(url)) return false;
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(url);
}

export function parseModelAndEffort(rawText = '') {
  let clean = String(rawText || '').trim();
  const fromAria = /current:\s*([^.]+?)(?:\.|$)/i.exec(clean);
  if (fromAria) clean = fromAria[1].trim();
  clean = clean.replace(/^\d+\s+[A-Za-z]{1,3}\s+/, '').replace(/\bNew\b/gi, '').replace(/\s+/g, ' ').trim();
  if (!clean) return { model: '', effort: '' };
  const effortMatch = /\s+(minimal|low|medium|high|xhigh|max|ultra)$/i.exec(clean);
  if (effortMatch) {
    const effort = effortNameMap[effortMatch[1].toLowerCase()] || effortMatch[1].toLowerCase();
    return { model: clean.slice(0, effortMatch.index).trim(), effort };
  }
  return { model: clean, effort: '' };
}

export function parsePermissionLabel(text = '', aria = '') {
  const fromAria = /(?:current|preset):\s*([^,.]+)/i.exec(String(aria || ''));
  const raw = (fromAria ? fromAria[1] : String(text || '')).replace(/\s+/g, ' ').trim();
  const slug = raw.toLowerCase().replace(/\s+/g, '_');
  if (['request_review', 'default', 'auto', 'turbo'].includes(slug)) return slug;
  return raw;
}

// Executed inside Antigravity Electron renderer.
function inspectAntigravityDom({ action, selectors, labels, threadId, title, requestId, decision, query, commandName }) {
  const hiddenSurface = '[hidden], [inert], [aria-hidden="true"]';
  const visible = node => Boolean(node?.getClientRects?.().length && getComputedStyle(node).visibility === 'visible' && !node.closest(hiddenSurface));
  const enabled = node => visible(node) && !node.matches(':disabled, [aria-disabled="true"]');
  const normalize = value => String(value || '').trim().replace(/\s+/g, ' ');
  const labelOf = node => {
    if (!node) return '';
    const explicit = node.getAttribute?.('aria-label') || node.getAttribute?.('title') || '';
    const textContent = node.innerText || node.textContent || '';
    return normalize(explicit || textContent).toLowerCase();
  };
  const matchesAny = (textValue, keywords) => {
    const clean = normalize(textValue).toLowerCase();
    if (!clean) return false;
    return keywords.some(kw => clean === kw || clean.includes(kw));
  };
  const extractUuid = value => {
    const m = /[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/i.exec(String(value || ''));
    return m ? m[0].toLowerCase() : null;
  };

  const composers = [...document.querySelectorAll(selectors.composer)].filter(visible);
  const composer = composers.at(-1) || null;
  const allButtons = [...document.querySelectorAll('button, [role="button"]')].filter(visible);

  const explicitCancel = document.querySelector(selectors.cancelButton);
  const stopButton = (explicitCancel && enabled(explicitCancel)) ? explicitCancel
    : allButtons.find(btn => enabled(btn) && matchesAny(labelOf(btn), labels.stop));

  const explicitSend = document.querySelector(selectors.sendButton);
  const sendButton = (explicitSend && visible(explicitSend)) ? explicitSend
    : allButtons.find(btn => matchesAny(labelOf(btn), labels.send));

  // Read native Antigravity sidebar rows first, then fall back to generic sidebar links.
  const nativeRows = [...document.querySelectorAll(selectors.sidebarRow)].filter(visible).map(row => {
    const link = row.querySelector('a[href*="/c/"], a[href]');
    const id = extractUuid(row.getAttribute('data-cascade-id') || link?.getAttribute('href'));
    const itemTitle = normalize(link?.getAttribute('aria-label') || row.innerText).slice(0, 200);
    const selected = row.getAttribute('data-selected') === 'true' || link?.getAttribute('aria-current') === 'page';
    const pinned = row.getAttribute('data-pinned') === 'true';
    const running = row.getAttribute('data-ag-cs-row-running') === '1';
    return { node: link || row, id, title: itemTitle, selected, pinned, running };
  }).filter(item => item.id);

  const sidebarRoot = [...document.querySelectorAll(selectors.sidebar)].find(visible);
  const fallbackItems = !nativeRows.length && sidebarRoot
    ? [...sidebarRoot.querySelectorAll(selectors.sidebarItem)].filter(visible).map(node => {
      const id = extractUuid(node.getAttribute('href') || node.getAttribute('data-conversation-id') || node.getAttribute('data-cascade-id') || node.getAttribute('data-id') || node.id);
      const itemTitle = normalize(node.getAttribute('aria-label') || node.innerText).slice(0, 200);
      const selected = node.getAttribute('aria-current') === 'page' || node.getAttribute('aria-selected') === 'true' || node.getAttribute('data-selected') === 'true' || node.getAttribute('data-active') === 'true';
      return { node, id, title: itemTitle, selected, pinned: false, running: false };
    }).filter(item => item.id || item.title)
    : [];

  const sidebarItems = nativeRows.length ? nativeRows : fallbackItems;
  const viewNode = document.querySelector(selectors.conversationView);
  const viewCascadeId = extractUuid(viewNode?.getAttribute('data-cascade-id'));
  const urlId = extractUuid(location.pathname + location.search);
  const activeId = viewCascadeId || urlId || sidebarItems.find(item => item.selected && item.id)?.id || null;
  const activeTitle = sidebarItems.find(item => item.selected)?.title || normalize(document.title.replace(/\s*[-–|·]\s*Antigravity.*$/i, ''));

  if (action === 'index') {
    const threads = sidebarItems
      .filter(item => item.id)
      .map(item => ({
        id: item.id,
        title: item.title || 'Antigravity 会话',
        workspaceId: 'unassigned',
        workspace: '无工作区',
        selected: item.selected,
        pinned: item.pinned,
        running: item.running
      }));
    if (activeId && !threads.some(row => row.id === activeId)) {
      threads.unshift({ id: activeId, title: activeTitle || 'Antigravity 会话', workspaceId: 'unassigned', workspace: '无工作区' });
    }
    return { threads, activeId, activeTitle };
  }

  if (action === 'open') {
    if (activeId && threadId && activeId === threadId.toLowerCase()) return { ok: true };
    const target = sidebarItems.find(item =>
      (threadId && item.id === threadId.toLowerCase()) ||
      (title && item.title && item.title.toLowerCase() === title.toLowerCase()) ||
      (title && item.title && item.title.toLowerCase().includes(title.toLowerCase().slice(0, 32)))
    );
    if (target) {
      target.node.click();
      return { ok: true };
    }
    const directLink = threadId && document.querySelector(`a[href*="/c/${threadId.toLowerCase()}"]`);
    if (directLink) {
      directLink.click();
      return { ok: true };
    }
    return { ok: false, error: '未在 Antigravity 侧栏找到目标会话。' };
  }

  if (action === 'new-chat') {
    const explicitNew = document.querySelector(selectors.newChat);
    const btn = (explicitNew && visible(explicitNew)) ? explicitNew
      : allButtons.find(b => enabled(b) && matchesAny(labelOf(b), labels.newChat));
    if (!btn) return { ok: false, error: '未在 Antigravity 窗口找到新建对话按钮。' };
    btn.click();
    return { ok: true };
  }

  if (action === 'interrupt') {
    if (!stopButton) return { ok: false, error: '当前没有可停止的 Antigravity 运行任务。' };
    stopButton.click();
    return { ok: true };
  }

  function findApprovals() {
    const cards = [];
    const seen = new Set();
    for (const btn of allButtons) {
      if (!enabled(btn) || !matchesAny(labelOf(btn), labels.accept)) continue;
      if (btn.closest('header, nav, aside, [data-testid="conversation-list-sidebar"]')) continue;
      const container = btn.closest('[role="alertdialog"], [role="dialog"], section, article, [class*="approval" i], [class*="permission" i], [class*="confirm" i], [class*="card" i]') || btn.parentElement?.parentElement;
      if (!container || seen.has(container)) continue;
      const groupButtons = [...container.querySelectorAll('button, [role="button"]')].filter(enabled);
      const acceptBtn = groupButtons.find(b => matchesAny(labelOf(b), labels.accept));
      const declineBtn = groupButtons.find(b => matchesAny(labelOf(b), labels.decline));
      if (!acceptBtn || !declineBtn) continue;
      seen.add(container);
      const sessionBtn = groupButtons.find(b => matchesAny(labelOf(b), labels.acceptForSession));
      const alwaysBtn = groupButtons.find(b => matchesAny(labelOf(b), labels.alwaysAllow));
      const choices = ['accept'];
      if (sessionBtn) choices.push('acceptForSession');
      if (alwaysBtn) choices.push('alwaysAllow');
      choices.push('decline');
      const code = normalize(container.querySelector('pre, code')?.innerText || '').slice(0, 600);
      const summary = normalize(container.innerText).slice(0, 400);
      const id = 'agy-approval-' + cards.length;
      cards.push({
        id,
        kind: code ? 'command' : 'permissions',
        command: code,
        reason: summary,
        cwd: '',
        choices,
        buttons: { accept: acceptBtn, acceptForSession: sessionBtn, alwaysAllow: alwaysBtn, decline: declineBtn }
      });
    }
    return cards;
  }

  if (action === 'approval') {
    const cards = findApprovals();
    const target = cards.find(card => card.id === requestId) || cards[0];
    if (!target) return { ok: false, error: '这条审批已处理或不再显示。' };
    const button = target.buttons[decision];
    if (!button) return { ok: false, error: '当前审批不支持该选项。' };
    button.click();
    return { ok: true };
  }

  if (action === 'focus-composer') {
    if (!composer) return { ok: false, error: '当前 Antigravity 窗口未显示输入框。' };
    composer.focus();
    if (composer.matches('textarea')) {
      composer.value = '';
      composer.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(composer);
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand('delete', false);
    }
    return { ok: true, isTextarea: composer.matches('textarea') };
  }

  if (action === 'submit-composer') {
    if (sendButton && enabled(sendButton)) {
      sendButton.click();
      return { ok: true, method: 'click' };
    }
    return { ok: false, method: 'enter' };
  }

  if (action === 'read-slash') {
    const menus = [...document.querySelectorAll(selectors.slashMenu)].filter(visible);
    const menu = menus.findLast(m => m.querySelector('[role="option"], [role="menuitem"]'));
    if (!menu) return { commands: [] };
    const options = [...menu.querySelectorAll('[role="option"], [role="menuitem"], button, li')].filter(visible);
    const commands = options.map(opt => {
      const full = normalize(opt.innerText);
      const [first, ...rest] = full.split(/\s+/);
      return {
        name: first.startsWith('/') ? first : '/' + first,
        detail: rest.join(' ').slice(0, 200)
      };
    }).filter(item => item.name.length > 1 && (!query || item.name.toLowerCase().includes(query.toLowerCase()) || item.detail.toLowerCase().includes(query.toLowerCase())));
    if (commandName) {
      const target = options.find(opt => normalize(opt.innerText).toLowerCase().startsWith(commandName.toLowerCase()));
      if (target) {
        target.click();
        return { commands, executed: true };
      }
    }
    return { commands };
  }

  if (action === 'read-model-panel') {
    const panel = document.querySelector(selectors.modelPanel) || [...document.querySelectorAll('[role="menu"], [role="listbox"]')].find(visible);
    if (!panel || !visible(panel)) return { open: false, models: [], slider: null };
    const rows = [...panel.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"]')].filter(visible);
    const models = [];
    for (const row of rows) {
      const dt = row.getAttribute('data-testid') || '';
      if (['model-selector-view-usage', 'model-selector-plan-footer'].includes(dt)) continue;
      const baseSpan = row.querySelector(selectors.modelGroupLabel);
      const rawText = normalize(row.innerText);
      if (!baseSpan && !dt.includes('orchestrator') && !/gemini|claude|gpt|o[134]/i.test(rawText)) continue;
      const baseName = baseSpan
        ? normalize(baseSpan.getAttribute('data-model-base') || baseSpan.innerText)
        : rawText.replace(/\bNew\b/gi, '').replace(/\s+(minimal|low|medium|high|xhigh|max|ultra)$/i, '').trim();
      if (!baseName) continue;
      const selected = row.getAttribute('data-ces-model-selected') === 'true' || row.getAttribute('aria-checked') === 'true' || row.getAttribute('aria-selected') === 'true';
      const hasSubmenu = row.getAttribute('aria-haspopup') === 'menu' || row.hasAttribute('data-ces-effort-group-item');
      models.push({ id: baseName, name: baseName, rawText, selected, hasSubmenu });
    }
    const sliderEl = document.querySelector(selectors.effortSlider);
    const slider = sliderEl && visible(sliderEl) ? {
      min: Number(sliderEl.getAttribute('aria-valuemin') ?? 0),
      max: Number(sliderEl.getAttribute('aria-valuemax') ?? 3),
      now: Number(sliderEl.getAttribute('aria-valuenow') ?? 1),
      text: normalize(sliderEl.getAttribute('aria-valuetext') || ''),
      disabled: sliderEl.getAttribute('aria-disabled') === 'true'
    } : null;
    return { open: true, models, slider };
  }

  if (action === 'read-permission-menu') {
    const trigger = document.querySelector(selectors.permissionsTrigger) || allButtons.find(btn => matchesAny(labelOf(btn), labels.policyTrigger));
    const explicitMenu = document.querySelector(selectors.permissionsMenu);
    const menu = (explicitMenu && visible(explicitMenu)) ? explicitMenu
      : [...document.querySelectorAll('[role="menu"], [role="listbox"]')]
        .filter(visible)
        .findLast(m => m.querySelector('[data-testid^="permissions-preset-option-"], [role="menuitem"], [role="menuitemradio"], [role="option"]'));
    const explicitItems = menu ? [...menu.querySelectorAll(selectors.permissionsOption)].filter(visible) : [];
    const items = explicitItems.length ? explicitItems
      : (menu ? [...menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"]')].filter(visible) : []);
    const modes = items.map(item => {
      const dt = item.getAttribute('data-testid') || '';
      const idFromDt = dt.startsWith('permissions-preset-option-') ? dt.slice('permissions-preset-option-'.length) : '';
      const firstLine = (item.innerText || '').split(/\r?\n/).map(s => s.trim()).find(Boolean) || normalize(item.innerText);
      const id = idFromDt || firstLine;
      const checked = item.getAttribute('aria-checked') === 'true' ||
        item.getAttribute('aria-selected') === 'true' ||
        item.getAttribute('data-checked') === 'true' ||
        item.getAttribute('data-selected') === 'true' ||
        Boolean(item.querySelector('[data-selected="true"], [aria-checked="true"]'));
      return { id, label: firstLine || id, fullText: normalize(item.innerText), checked, disabled: item.matches(':disabled, [aria-disabled="true"]') };
    }).filter(entry => entry.id && !entry.disabled);
    return {
      triggerText: normalize(trigger?.innerText || ''),
      triggerAria: trigger?.getAttribute('aria-label') || '',
      disabled: Boolean(!trigger || trigger.disabled || trigger.getAttribute('aria-disabled') === 'true'),
      modes
    };
  }

  // Default: snapshot
  const approvals = findApprovals().map(({ buttons, ...card }) => card);
  const modelTrigger = document.querySelector(selectors.modelTrigger) || allButtons.find(btn => matchesAny(labelOf(btn), labels.modelTrigger));
  const policyTrigger = document.querySelector(selectors.permissionsTrigger) || allButtons.find(btn => matchesAny(labelOf(btn), labels.policyTrigger));

  return {
    id: activeId,
    title: activeTitle,
    canSend: Boolean(composer && enabled(composer)),
    active: Boolean(stopButton),
    approvals,
    questions: [],
    otherRequests: 0,
    modelRaw: modelTrigger?.getAttribute('aria-label') || normalize(modelTrigger?.innerText || ''),
    permissionText: normalize(policyTrigger?.innerText || ''),
    permissionAria: policyTrigger?.getAttribute('aria-label') || '',
    shellVisible: Boolean(composer || sidebarRoot || viewNode)
  };
}

export function parseQuotaResetCountdown(text, nowMs = Date.now()) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  let totalMinutes = 0;
  let matched = false;
  const patterns = [
    [/(\d+)\s*(?:d|days?|天)/gi, 24 * 60],
    [/(\d+)\s*(?:h|hrs?|hours?|小时)/gi, 60],
    [/(\d+)\s*(?:m|mins?|minutes?|分钟?)/gi, 1]
  ];
  for (const [regex, multiplier] of patterns) {
    for (const m of raw.matchAll(regex)) {
      const value = Number(m[1]);
      if (Number.isFinite(value)) {
        totalMinutes += value * multiplier;
        matched = true;
      }
    }
  }
  if (!matched) return null;
  return Math.round((nowMs + totalMinutes * 60_000) / 1000);
}

export function selectActiveQuotaGroup(groups, currentModel = '') {
  if (!groups?.length) return null;
  const wantsClaudeOrGpt = /\b(?:claude|opus|sonnet|haiku|gpt|o1|o3|o4)\b/i.test(currentModel || '');
  return (
    (wantsClaudeOrGpt && groups.find(g => /claude|gpt/i.test(g.name))) ||
    (!wantsClaudeOrGpt && groups.find(g => /gemini/i.test(g.name))) ||
    groups[0]
  );
}

export function parseQuotaPanelData(rawGroups, currentModel = '', nowMs = Date.now()) {
  const groups = [];
  for (const entry of rawGroups ?? []) {
    const name = String(entry?.name ?? '').trim();
    const windows = [];
    for (const row of entry?.rows ?? []) {
      const rowText = String(row ?? '').trim();
      if (!rowText) continue;
      const pctMatch = rowText.match(/(\d{1,3})\s*%/);
      if (!pctMatch) continue;
      const percent = Math.max(0, Math.min(100, Number(pctMatch[1])));
      const isFiveHour = /5\s*h|5\s*小时/i.test(rowText);
      const isWeekly = /weekly|week|周/i.test(rowText);
      const id = isFiveHour ? '5h' : isWeekly ? 'weekly' : `w${windows.length}`;
      const label = isFiveHour ? '5小时额度' : isWeekly ? '周额度' : (rowText.split('\n')[0]?.trim() || '额度');
      const shortLabel = isFiveHour ? '5h' : isWeekly ? '周' : label.slice(0, 2);
      const resetMatch = rowText.match(/(?:Resets?\s+in\s+[^\n]+|[^\n]+后重置|重置[：:]\s*[^\n]+)/i);
      const resetText = resetMatch ? resetMatch[0].trim() : '';
      const resetsAt = parseQuotaResetCountdown(resetText, nowMs);
      windows.push({
        id,
        label,
        shortLabel,
        percent,
        usedPercent: 100 - percent,
        resetsAt,
        resetText: resetText || undefined
      });
    }
    if (!windows.length) continue;
    const order = { '5h': 0, weekly: 1 };
    windows.sort((a, b) => (order[a.id] ?? 9) - (order[b.id] ?? 9));
    groups.push({ name: name || 'Models', windows });
  }
  const activeGroup = selectActiveQuotaGroup(groups, currentModel);
  if (!activeGroup) return {};
  const fiveHour = activeGroup.windows.find(w => w.id === '5h');
  const weekly = activeGroup.windows.find(w => w.id === 'weekly');
  const primary = fiveHour ?? weekly ?? activeGroup.windows[0];
  return {
    agent: 'antigravity',
    model: currentModel || undefined,
    group: activeGroup.name,
    percent: primary?.percent,
    usedPercent: primary?.usedPercent,
    resetsAt: primary?.resetsAt ?? null,
    windows: activeGroup.windows,
    groups,
    updatedAt: nowMs
  };
}

export function createAntigravityCdpDesktop(endpoint, { browserProcessId, wakeWindow } = {}) {
  const core = createElectronCdpCore({
    endpoint,
    label: 'Antigravity',
    isTargetPage: isAntigravityPageUrl,
    shellSelector: antigravityShellSelector,
    browserProcessId,
    wakeWindow
  });

  let operating = Promise.resolve();
  let quotaCache = null;
  let quotaInFlight = null;
  function serialized(work) {
    const next = operating.then(work, work);
    operating = next.catch(() => {});
    return next;
  }

  async function waitForTargetPages(timeoutMs = 6500) {
    const deadline = Date.now() + timeoutMs;
    let list = [];
    while (Date.now() < deadline) {
      list = await core.pages().catch(() => []);
      if (list.length) break;
      await delay(250);
    }
    if (!list.length) return [];
    const shellDeadline = Math.min(deadline, Date.now() + 3000);
    while (Date.now() < shellDeadline) {
      for (const page of list) {
        const hasShell = await page.evaluate(
          sel => Boolean(document.querySelector(sel)),
          antigravityShellSelector
        ).catch(() => false);
        if (hasShell) return list;
      }
      await delay(200);
      const refreshed = await core.pages().catch(() => []);
      if (refreshed.length) list = refreshed;
    }
    return list;
  }

  async function waitUntilSelectorVisible(page, selector, timeoutMs = 1500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const shown = await page.evaluate(sel => {
        const node = document.querySelector(sel);
        if (!node) return false;
        return Boolean(
          node.getClientRects?.().length &&
          getComputedStyle(node).visibility === 'visible' &&
          !node.closest('[hidden], [inert], [aria-hidden="true"]')
        );
      }, selector).catch(() => false);
      if (shown) return true;
      await delay(120);
    }
    return false;
  }

  async function clickLocator(locator, { timeout = 1200, forceTimeout = 2000 } = {}) {
    try {
      await locator.click({ timeout });
    } catch {
      await locator.click({ force: true, timeout: forceTimeout });
    }
  }

  async function scoreLivePages(list) {
    const scored = [];
    for (const page of list) {
      if (page.isClosed()) continue;
      const url = page.url();
      const probe = await page.evaluate(sel => ({
        hasFocus: document.hasFocus(),
        hasShell: Boolean(document.querySelector(sel))
      }), antigravitySelectors.conversationView + ', ' + antigravitySelectors.composer).catch(() => null);
      if (!probe || page.isClosed()) continue;
      const hasConvRoute = /\/c\/[a-f\d-]{36}/i.test(url);
      scored.push({ page, score: (probe.hasShell ? 10 : 0) + (hasConvRoute ? 5 : 0) + (probe.hasFocus ? 2 : 0) });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored;
  }

  async function primaryPage({ wake = false } = {}) {
    let scored = await scoreLivePages(await core.pages());
    if (!scored.length && wake && typeof wakeWindow === 'function') {
      const woke = await wakeWindow({ reason: 'no-window' }).catch(() => false);
      if (woke) {
        scored = await scoreLivePages(await waitForTargetPages(6500));
      }
    }
    if (!scored.length) {
      throw issue('Antigravity 窗口未打开（可能已最小化到托盘），点击重连、发送消息或打开远程画面将自动唤醒。', 503, {
        code: 'NO_WINDOW',
        cdpDisconnected: false
      });
    }
    return scored[0].page;
  }

  function invoke(page, action, extra = {}) {
    return page.evaluate(inspectAntigravityDom, {
      action,
      selectors: antigravitySelectors,
      labels: antigravityLabels,
      ...extra
    });
  }

  async function resolvePage(threadId, { wake = false } = {}) {
    const page = await primaryPage({ wake });
    const snap = await invoke(page, 'snapshot').catch(() => ({}));
    return { page, threadId: snap.id || threadId || '' };
  }

  async function dismissOpenPopups(page) {
    for (let attempt = 0; attempt < 3; attempt++) {
      await assertDesktopUnblocked(page);
      const closed = await page.evaluate(() => {
        const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
        const menu = [...document.querySelectorAll('[data-testid="model-selector-panel"], [data-testid="permissions-menu"], [data-testid="model-quota-panel"]')]
          .find(visible);
        const emptyMask = [...document.querySelectorAll('[data-base-ui-portal] [role="presentation"][data-base-ui-inert]')]
          .find(n => visible(n) && !n.childElementCount && n.parentElement.childElementCount === 1);
        const target = menu || emptyMask;
        if (!target || [...document.querySelectorAll('dialog[open],[aria-modal="true"],[role="dialog"]')].some(visible)) return false;
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        return true;
      }).catch(() => false);
      if (!closed) return;
      await delay(140);
    }
  }

  async function openModelPanel(page) {
    const panel = page.locator(antigravitySelectors.modelPanel).first();
    if (!await panel.isVisible().catch(() => false)) {
      await dismissOpenPopups(page);
      const trigger = page.locator(antigravitySelectors.modelTrigger).first();
      if (!await trigger.count()) throw issue('当前 Antigravity 窗口未显示模型选择器。', 409);
      try {
        await trigger.click({ timeout: 1200 });
      } catch {
        await dismissOpenPopups(page);
        await trigger.click({ force: true, timeout: 2000 }).catch(() => {
          throw issue('Antigravity 模型菜单暂时无法打开，请稍后重试。', 409);
        });
      }
      await delay(220);
    }
    return panel;
  }

  async function openPermissionsMenu(page) {
    const menu = page.locator(antigravitySelectors.permissionsMenu).first();
    if (await menu.isVisible().catch(() => false)) return;
    await dismissOpenPopups(page);
    const trigger = page.locator(antigravitySelectors.permissionsTrigger).first();
    if (!await trigger.count()) throw issue('未找到 Antigravity 权限切换按钮。', 409);
    try {
      await trigger.click({ timeout: 1200 });
    } catch {
      await dismissOpenPopups(page);
      await trigger.click({ force: true, timeout: 2000 }).catch(() => {
        throw issue('Antigravity 权限菜单暂时被弹窗遮挡，请稍后重试。', 409);
      });
    }
    await delay(220);
  }

  async function probeEffortLevels(page, sliderInfo) {
    if (!sliderInfo || sliderInfo.disabled) return { efforts: [], byLabel: new Map() };
    const slider = page.locator(antigravitySelectors.effortSlider).first();
    const originalNow = sliderInfo.now;
    const min = Number.isFinite(sliderInfo.min) ? sliderInfo.min : 0;
    const max = Number.isFinite(sliderInfo.max) ? sliderInfo.max : 3;
    const standardByCount = {
      2: ['low', 'high'],
      3: ['low', 'medium', 'high'],
      4: ['low', 'medium', 'high', 'max'],
      5: ['minimal', 'low', 'medium', 'high', 'max']
    };
    const count = max - min + 1;
    const currentText = (sliderInfo.text || '').toLowerCase();
    const currentMapped = effortNameMap[currentText] || currentText;
    const guessed = standardByCount[count] ? [...standardByCount[count]] : ['low', 'medium', 'high'];
    if (currentMapped && originalNow >= min && originalNow <= max) {
      guessed[originalNow - min] = currentMapped;
    }
    const byLabel = new Map();
    guessed.forEach((id, idx) => byLabel.set(id, min + idx));
    return { efforts: guessed, byLabel, slider, min, max };
  }

  return {
    origin: core.origin,
    pages: core.pages,
    async dialogTarget(thread) {
      // This passive check must not wake, focus or navigate a desktop.
      const matches = await Promise.all((await core.pages()).map(async page => {
        const { activeId } = await invoke(page, 'index');
        return !thread || activeId === thread ? { page, threadId: activeId || '' } : null;
      }));
      const targets = matches.filter(Boolean);
      return targets.length === 1 ? targets[0] : undefined;
    },
    remoteFrame: (endpointKey, threadId, options) => core.remoteFrame(endpointKey, threadId, options, resolvePage),
    openRemoteVideo: (endpointKey, body, authorized) => core.openRemoteVideo(endpointKey, body, authorized, resolvePage),
    closeRemoteVideo: core.closeRemoteVideo,
    closeRemoteVideos: core.closeRemoteVideos,
    remoteAction: core.remoteAction,

    async index() {
      const page = await primaryPage();
      const data = await invoke(page, 'index');
      return {
        threads: data.threads ?? [],
        workspaces: [],
        activity: {},
        activeId: data.activeId
      };
    },

    async snapshot(threadId, title) {
      const page = await primaryPage();
      const snap = await invoke(page, 'snapshot', { threadId, title });
      const matchesTarget = !snap.id || !threadId || snap.id === threadId.toLowerCase() ||
        (title && snap.title && snap.title.toLowerCase() === title.toLowerCase());
      if (!matchesTarget) return null;
      const { model, effort } = parseModelAndEffort(snap.modelRaw);
      const currentPermission = parsePermissionLabel(snap.permissionText, snap.permissionAria);
      return {
        title: snap.title || title || 'Antigravity 会话',
        active: Boolean(snap.active),
        canSend: Boolean(snap.canSend),
        approvals: snap.approvals ?? [],
        questions: snap.questions ?? [],
        otherRequests: snap.otherRequests ?? 0,
        model: model || undefined,
        effort: effort || undefined,
        currentPermission: currentPermission || undefined
      };
    },

    async open(threadId, title, { wake = true } = {}) {
      return serialized(async () => {
        const page = await primaryPage({ wake });
        await assertDesktopUnblocked(page);
        const res = await invoke(page, 'open', { threadId, title });
        if (res?.ok) return;
        // Fallback: navigate directly to /c/<threadId> on the same Antigravity local origin.
        const currentUrl = page.url();
        if (threadId && uuidPattern.test(threadId) && isAntigravityPageUrl(currentUrl)) {
          const dest = new URL(`/c/${threadId.toLowerCase()}`, currentUrl).href;
          await page.goto(dest, { waitUntil: 'domcontentloaded', timeout: 8000 });
          return;
        }
        throw issue(res?.error || '无法在 Antigravity 桌面打开该会话。', 404);
      });
    },

    async send(threadId, { text = '', references = [] } = {}, images = [], onSubmit, title) {
      return serialized(async () => {
        const page = await primaryPage({ wake: true });
        const refPrefix = references.map(ref => `@${ref.name}`).join(' ');
        const composed = [refPrefix, text].filter(Boolean).join('\n').trim() || (images.length ? '请查看所附图片。' : '');
        if (!composed || composed.length > 6000) {
          throw Object.assign(new Error('请输入消息或添加附件，消息最多 6000 字符。'), { status: 400, beforeSend: true });
        }
        await assertDesktopUnblocked(page);
        const snap = await invoke(page, 'snapshot', { threadId, title });
        if (snap.id && threadId && snap.id !== threadId.toLowerCase()) {
          const opened = await invoke(page, 'open', { threadId, title });
          if (!opened?.ok) {
            const currentUrl = page.url();
            if (isAntigravityPageUrl(currentUrl)) {
              await page.goto(new URL(`/c/${threadId.toLowerCase()}`, currentUrl).href, { waitUntil: 'domcontentloaded', timeout: 8000 });
            } else {
              throw issue('当前桌面未打开目标 Antigravity 会话，请先切到该会话。', 409);
            }
          }
          await delay(350);
        }
        if (images.length) {
          const fileInput = page.locator(antigravitySelectors.fileInput).first();
          if (await fileInput.count()) {
            await fileInput.setInputFiles(images.map(img => img.path));
            await delay(250);
          }
        }
        const composerLoc = page.locator(antigravitySelectors.composer).last();
        if (!await composerLoc.isVisible().catch(() => false)) {
          throw Object.assign(new Error('当前 Antigravity 窗口未显示输入框。'), { status: 409, beforeSend: true });
        }
        // A forced click could press a button on a newly opened overlay.
        await assertDesktopUnblocked(page);
        const focused = await invoke(page, 'focus-composer');
        if (!focused?.ok) {
          throw Object.assign(new Error(focused?.error || '当前 Antigravity 窗口未显示输入框。'), { status: 409, beforeSend: true });
        }
        await page.keyboard.insertText(composed);
        await delay(120);
        await assertDesktopUnblocked(page);
        if (typeof onSubmit === 'function') await onSubmit(composed);
        const submitted = await invoke(page, 'submit-composer');
        if (!submitted?.ok) {
          await page.keyboard.press('Enter');
        }
        return { id: 'agy-' + Date.now() };
      });
    },

    async interrupt() {
      return serialized(async () => {
        const page = await primaryPage({ wake: true });
        const res = await invoke(page, 'interrupt');
        if (!res?.ok) throw issue(res?.error || '当前没有运行中的任务。', 409);
      });
    },

    async approve(_threadId, { id: requestId, decision } = {}) {
      return serialized(async () => {
        const page = await primaryPage({ wake: true });
        const res = await invoke(page, 'approval', { requestId, decision });
        if (!res?.ok) throw issue(res?.error || '无法提交审批。', 409);
      });
    },

    async answer(threadId, body, title) {
      const text = typeof body?.text === 'string' ? body.text : JSON.stringify(body?.answers ?? {});
      return this.send(threadId, { text }, [], undefined, title);
    },

    async slashCommands(_threadId, { query = '', name } = {}) {
      return serialized(async () => {
        const page = await primaryPage({ wake: true });
        const focused = await invoke(page, 'focus-composer');
        if (!focused?.ok) return { commands: [] };
        await page.keyboard.insertText('/' + query);
        await delay(250);
        const res = await invoke(page, 'read-slash', { query, commandName: name });
        if (!res.executed) {
          await assertDesktopUnblocked(page);
          await page.keyboard.press('Escape');
          await invoke(page, 'focus-composer');
        }
        return { commands: res.commands ?? [] };
      });
    },

    async modelSettings() {
      return serialized(async () => {
        const page = await primaryPage({ wake: true });
        const snap = await invoke(page, 'snapshot');
        const currentParsed = parseModelAndEffort(snap.modelRaw);
        try {
          await openModelPanel(page);
          // Hover the selected/first effort-group row so the effort slider becomes active.
          const firstRow = page.locator(`${antigravitySelectors.modelPanel} [role="menuitem"][aria-haspopup="menu"]`).first();
          const box = await firstRow.boundingBox({ timeout: 1500 }).catch(() => null);
          if (box) {
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await delay(300);
          }
          const panel = await invoke(page, 'read-model-panel');
          const { efforts } = await probeEffortLevels(page, panel.slider);
          const models = (panel.models || []).map(item => ({
            id: item.id,
            name: item.name,
            efforts: item.hasSubmenu ? (efforts.length ? efforts : ['low', 'medium', 'high']) : [],
            defaultEffort: currentParsed.effort || 'medium',
            speeds: []
          }));
          if (!models.length && currentParsed.model) {
            models.push({ id: currentParsed.model, name: currentParsed.model, efforts: [], speeds: [] });
          }
          return {
            models,
            current: {
              model: currentParsed.model || models.find(m => m.selected)?.id || models[0]?.id || '',
              effort: currentParsed.effort || (panel.slider?.text ? (effortNameMap[panel.slider.text.toLowerCase()] || panel.slider.text.toLowerCase()) : ''),
              serviceTier: 'default'
            }
          };
        } finally {
          await dismissOpenPopups(page);
        }
      });
    },

    async setModelSettings(_threadId, body = {}) {
      return serialized(async () => {
        const page = await primaryPage({ wake: true });
        const targetModel = typeof body.model === 'string' ? body.model.trim() : '';
        const targetEffort = typeof body.effort === 'string' ? body.effort.trim().toLowerCase() : '';
        if (!targetModel && !targetEffort) return;
        try {
          await openModelPanel(page);
          const panelLocator = page.locator(antigravitySelectors.modelPanel);
          let targetRow = targetModel
            ? panelLocator.locator('[role="menuitem"]').filter({ hasText: targetModel }).first()
            : panelLocator.locator('[role="menuitem"][data-ces-model-selected="true"]').first();
          if (!await targetRow.count()) {
            if (targetModel) throw issue(`当前 Antigravity 账号未提供模型「${targetModel}」，请重新选择。`, 409);
            targetRow = panelLocator.locator('[role="menuitem"]').first();
          }
          const box = await targetRow.boundingBox({ timeout: 2000 }).catch(() => null);
          if (box) {
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await delay(320);
          }
          if (targetEffort) {
            const panelInfo = await invoke(page, 'read-model-panel');
            const sliderInfo = panelInfo.slider;
            if (sliderInfo && !sliderInfo.disabled) {
              const { byLabel, slider, min, max } = await probeEffortLevels(page, sliderInfo);
              const wantedIndex = byLabel.get(targetEffort);
              if (wantedIndex !== undefined) {
                await slider.focus();
                let currentNow = sliderInfo.now;
                const steps = Math.abs(wantedIndex - currentNow);
                const key = wantedIndex > currentNow ? 'ArrowRight' : 'ArrowLeft';
                for (let step = 0; step < Math.min(steps, max - min + 1); step++) {
                  await page.keyboard.press(key);
                  await delay(80);
                }
              }
            }
          }
          if (targetModel && await targetRow.isVisible().catch(() => false)) {
            await clickLocator(targetRow);
            await delay(150);
          }
          quotaCache = null;
        } finally {
          await dismissOpenPopups(page);
        }
      });
    },

    async permissionSettings() {
      return serialized(async () => {
        const page = await primaryPage({ wake: true });
        const initial = await invoke(page, 'read-permission-menu');
        const current = parsePermissionLabel(initial.triggerText, initial.triggerAria);
        if (initial.disabled) {
          return {
            current,
            modes: current ? [current] : [],
            disabledReason: 'Antigravity 正在运行中，请等当前轮次结束后再调整权限预设。'
          };
        }
        try {
          await openPermissionsMenu(page);
          const opened = await invoke(page, 'read-permission-menu');
          const modes = (opened.modes || []).map(item => item.id);
          const active = opened.modes?.find(item => item.checked)?.id || current || modes[0] || '';
          return { current: active, modes: modes.length ? modes : (active ? [active] : []) };
        } finally {
          await dismissOpenPopups(page);
        }
      });
    },

    async setPermissionMode(_threadId, body = {}) {
      return serialized(async () => {
        const targetMode = typeof body.permissionMode === 'string' ? body.permissionMode.trim() : '';
        if (!targetMode) throw issue('请选择有效的权限预设。', 400);
        const page = await primaryPage({ wake: true });
        const initial = await invoke(page, 'read-permission-menu');
        if (initial.disabled) {
          throw issue('Antigravity 正在运行中，请等当前轮次结束后再调整权限预设。', 409);
        }
        try {
          await openPermissionsMenu(page);
          const slug = targetMode.toLowerCase().replace(/\s+/g, '_');
          const byTestId = page.locator(`[data-testid="permissions-preset-option-${slug}"]`).first();
          if (await byTestId.isVisible().catch(() => false)) {
            await clickLocator(byTestId);
            await delay(150);
            return;
          }
          const menuScope = (await page.locator(antigravitySelectors.permissionsMenu).isVisible().catch(() => false))
            ? page.locator(antigravitySelectors.permissionsMenu)
            : page.locator('[role="menu"]');
          const menuItem = menuScope.locator('[data-testid^="permissions-preset-option-"], [role="menuitem"], [role="menuitemradio"], [role="option"]')
            .filter({ hasText: new RegExp(targetMode.replace(/[_-]+/g, '[\\s_-]+'), 'i') }).first();
          if (!await menuItem.count()) throw issue(`未找到权限预设「${targetMode}」。`, 409);
          await clickLocator(menuItem);
          await delay(150);
        } finally {
          await dismissOpenPopups(page);
        }
      });
    },

    async createConversation() {
      return serialized(async () => {
        const page = await primaryPage({ wake: true });
        const before = (await invoke(page, 'index')).activeId;
        const res = await invoke(page, 'new-chat');
        if (!res?.ok) throw issue(res?.error || '无法在 Antigravity 新建会话。', 409);
        for (let attempt = 0; attempt < 20; attempt++) {
          await delay(200);
          const after = (await invoke(page, 'index')).activeId;
          if (after && after !== before && uuidPattern.test(after)) return { threadId: after };
        }
        return { threadId: null };
      });
    },

    async readQuota({ force = false } = {}) {
      const now = Date.now();
      if (!force && quotaCache && now - quotaCache.at < 120_000) {
        return quotaCache.data;
      }
      if (quotaInFlight) return quotaInFlight;
      quotaInFlight = serialized(async () => {
        const page = await primaryPage({ wake: false });
        const snap = await invoke(page, 'snapshot').catch(() => ({}));
        const currentModel = parseModelAndEffort(snap.modelRaw).model || '';
        try {
          await openModelPanel(page);
          const viewUsage = page.locator(antigravitySelectors.viewUsage).first();
          if (!await viewUsage.count()) return quotaCache?.data ?? {};
          await viewUsage.hover({ force: true, timeout: 2500 }).catch(() => {});
          let visible = await waitUntilSelectorVisible(page, antigravitySelectors.quotaPanel, 1400);
          if (!visible) {
            await viewUsage.click({ force: true, timeout: 2000 }).catch(() => {});
            visible = await waitUntilSelectorVisible(page, antigravitySelectors.quotaPanel, 1800);
          }
          if (!visible) return quotaCache?.data ?? {};
          // Give the quota panel a brief moment if it just started fetching fresh percentages.
          for (let attempt = 0; attempt < 8; attempt++) {
            const hasPercent = await page.evaluate(sel => {
              const root = document.querySelector(sel);
              return Boolean(root && /\d+\s*%/.test(root.innerText || ''));
            }, antigravitySelectors.quotaPanel).catch(() => false);
            if (hasPercent) break;
            await delay(200);
          }
          const rawGroups = await page.evaluate(sel => {
            const root = document.querySelector(sel);
            if (!root) return [];
            const groups = [...root.querySelectorAll('[role="group"]')];
            if (groups.length) {
              return groups.map(group => {
                const heading = group.querySelector('[role="presentation"]')?.innerText?.trim() || '';
                const rows = [...group.children]
                  .filter(child => child.getAttribute('role') !== 'presentation')
                  .map(child => (child.innerText || '').trim())
                  .filter(Boolean);
                return { name: heading, rows };
              });
            }
            const text = (root.innerText || '').trim();
            return text ? [{ name: 'Antigravity', rows: [text] }] : [];
          }, antigravitySelectors.quotaPanel);
          const parsed = parseQuotaPanelData(rawGroups, currentModel);
          if (parsed.windows?.length) {
            quotaCache = { at: Date.now(), data: parsed };
            return parsed;
          }
          return quotaCache?.data ?? {};
        } finally {
          await dismissOpenPopups(page);
        }
      }).finally(() => { quotaInFlight = null; });
      return quotaInFlight;
    },

    async close() {
      await core.close();
    }
  };
}
