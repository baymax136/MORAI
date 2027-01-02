import { createHash, randomUUID } from 'node:crypto';

const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const stale = () => fail('桌面弹窗已变化，正在重新核对。');
const lifetime = 15_000;

// Run in the selected CDP renderer. Keep the DOM, its text and field values
// in that renderer. Only the visible crop and a short-lived handle leave it.
export function inspectDesktopDialog({ url, candidate, expected, action }) {
  if (location.href !== url) return null;
  const key = Symbol.for('morai.cdp.dialog');
  const visible = n => n.getClientRects().length && !n.closest(
    '[hidden],[inert],[aria-hidden="true"],[data-state="closed"],[data-app-shell-active-page="false"]') &&
    n.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false;
  const surfaces = 'dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"],' +
    '[data-slot="dialog-content"][data-state="open"],[data-radix-dialog-content],.monaco-dialog-box,' +
    '.ant-modal,.arco-modal,.semi-modal,.el-dialog,.t-dialog,.dialog-widget,.modal-content,.modal-dialog,' +
    '[data-testid="modal-content"],[data-testid="dialog-content"],[data-base-ui-dialog-popup],' +
    '[data-slot="alert-dialog-content"],[data-modal-content],.modal,.dialog-content,.dialog-container';
  const candidates = [...document.querySelectorAll(surfaces)].filter(n => visible(n) &&
    !(n.matches('.dialog-content,.modal-content') && n.parentElement?.closest('dialog[open],[role="dialog"],[role="alertdialog"]')) &&
    !n.closest('[data-turn-key],[data-message-author-role],[role="menu"],[role="listbox"],[data-app-shell-focus-area="right-panel"]'));
  if (!candidates.length) {
    delete globalThis[key];
    return null;
  }
  const field = [...document.querySelectorAll('[data-composer-input] [role="textbox"],[data-codex-composer],'+
    '[data-slate-editor="true"],.ProseMirror[contenteditable="true"],textarea,[role="textbox"],[contenteditable="true"]')]
    .find(n => n.getClientRects().length && !n.closest(surfaces + ',[data-app-shell-active-page="false"]'));
  const box = n => {
    const r = n.getBoundingClientRect();
    const x = Math.max(0, Math.ceil(r.left)), y = Math.max(0, Math.ceil(r.top));
    return { x, y, width: Math.min(innerWidth, Math.floor(r.right)) - x,
      height: Math.min(innerHeight, Math.floor(r.bottom)) - y };
  };
  const at = r => document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  const hit = field && at(box(field));
  const masked = field && (field.closest('[inert],[aria-hidden="true"]') ||
    hit && !field.contains(hit) && !hit.contains(field) && (hit.closest('[data-slot="dialog-overlay"],'+
      '[data-radix-dialog-overlay],.ant-modal-mask,.arco-modal-mask,[data-base-ui-portal]') ||
      getComputedStyle(hit).position === 'fixed' || getComputedStyle(document.body).pointerEvents === 'none'));
  const backdrop = '[data-slot="dialog-overlay"],[data-radix-dialog-overlay],.ant-modal-mask,.arco-modal-mask,' +
    '.semi-modal-mask,.el-overlay,.t-dialog__mask,.modal-backdrop,[data-base-ui-dialog-backdrop]';
  const obstructed = masked || [...document.querySelectorAll(backdrop)].some(visible) ||
    !field && document.querySelector('main[inert],[data-sidebar-navigation-root][inert],body > [inert]');
  const dialogs = candidates.filter(n => !n.contains(field) &&
    (n.closest(':modal,[aria-modal="true"],.monaco-dialog-box') ||
      n.matches('[role="alertdialog"]') && getComputedStyle(n).position === 'fixed' ||
      obstructed && (!n.matches('[role="alertdialog"]') || getComputedStyle(n).position === 'absolute') ||
      hit && n.contains(hit)));
  // Prefer the actual top panel over a wrapping dialog, a backdrop or a
  // still-mounted lower layer. Do not capture a full viewport overlay.
  const panels = dialogs.filter(n => !dialogs.some(other => other !== n && n.contains(other)));
  const node = panels.reverse().map(n => {
    const r = box(n);
    if (r.width < innerWidth * 0.96 || r.height < innerHeight * 0.96) return n;
    // Some shells put role=dialog on the mask. Only consider a single
    // bounded content panel inside it, never send the underlying desktop.
    const cards = [...n.children].filter(child => {
      const b = box(child);
      return visible(child) && b.width >= 24 && b.height >= 20 &&
        (b.width < innerWidth * 0.96 || b.height < innerHeight * 0.96) && child.contains(at(b));
    });
    return cards.length === 1 ? cards[0] : null;
  }).find(n => {
    if (!n) return false;
    const r = box(n);
    return r.width >= 24 && r.height >= 20 && n.contains(at(r));
  });
  if (!node) {
    delete globalThis[key];
    return null;
  }
  const clip = box(node);
  const controls = [...node.querySelectorAll('button,a,input,textarea,select,[role],[contenteditable="true"]')].filter(visible);
  const focus = document.activeElement;
  const editable = n => n && node.contains(n) && !n.matches(':disabled,[readonly],[aria-disabled="true"]') &&
    (n.matches('textarea,input:not([type]),input:is([type=text],[type=search],[type=tel],[type=url],[type=email],[type=number])') ||
      n.isContentEditable);
  const signature = JSON.stringify([clip, location.href, innerWidth, innerHeight, node.innerText,
    node.scrollTop, node.scrollLeft, controls.map(n => [box(n), n.getAttribute('aria-label'), n.getAttribute('aria-checked'),
      n.getAttribute('aria-disabled'), n.getAttribute('href'), n.disabled, n.checked, n === focus, n.scrollTop, n.scrollLeft,
      editable(n) ? n.value : undefined]),
    [...document.querySelectorAll('[data-chatgpt-conversation-selection-target],[data-above-composer-conversation-id],'+
      '[data-app-action-sidebar-thread-selected="true"],[aria-current="page"][data-sidebar-archive-chatgpt-id]')]
      .map(n => n.dataset.chatgptConversationSelectionTarget || n.dataset.aboveComposerConversationId ||
        n.dataset.appActionSidebarThreadId || n.dataset.sidebarArchiveChatgptId)]);
  let slot = globalThis[key];
  if (!slot || slot.node !== node || slot.signature !== signature || controls.some((n,i) => slot.controls[i] !== n)) {
    slot = globalThis[key] = { node, signature, controls, version: candidate,
      dialog: slot?.node === node ? slot.dialog : candidate };
  }
  if (expected && slot.version !== expected) return null;
  if (!action) return { clip, version: slot.version, dialog: slot.dialog, typing: Boolean(editable(focus)) };
  // Check the hit and perform the operation in the same renderer task.
  // A page-level mouse/keyboard event could land behind a disappearing dialog.
  if (!expected) return null;
  const x = clip.x + action.x * clip.width, y = clip.y + action.y * clip.height;
  const target = action.kind === 'text' ? focus : document.elementFromPoint(x, y);
  if (!target || !node.contains(target) || target.closest('[inert],:disabled,[aria-disabled="true"],iframe')) return null;
  if (action.kind === 'text' && !editable(target)) return null;
  slot.version = candidate;
  if (action.kind === 'scroll') {
    for (let n = target; n && node.contains(n); n = n.parentElement) {
      if (n.scrollHeight > n.clientHeight && /auto|scroll|overlay/.test(getComputedStyle(n).overflowY)) {
        n.scrollBy({ top: action.dy, behavior: 'instant' });
        break;
      }
    }
  } else if (action.kind === 'text') {
    if (!document.execCommand('insertText', false, action.text)) return null;
  } else if (action.kind === 'tap') {
    const button = target.closest('button,a,label,[role="button"],[role="checkbox"],[role="radio"],input,textarea,select');
    const el = button && node.contains(button) ? button : target;
    const control = el.closest('label')?.control || el;
    if (!node.contains(control) || control.matches('input[type=file],input[type=password],select')) return { native: true };
    if (editable(el)) el.focus({ preventScroll: true });
    else if (typeof el.click === 'function') el.click();
    else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
  } else return null;
  return { applied: true };
}

export async function assertDesktopUnblocked(page) {
  if (await page.evaluate(inspectDesktopDialog, { url: page.url(), candidate: randomUUID() })) {
    throw Object.assign(fail('请先处理当前桌面弹窗。'), { beforeSend: true });
  }
}

export function createDesktopDialogs() {
  const frames = new Map();
  const writing = new WeakSet();
  return async function exchange({ owner, resolve, authorized, input }) {
    const guard = () => { if (!authorized()) throw fail('远程操控授权已失效。', 403); };
    guard();
    for (const [id, frame] of frames) if (frame.expires <= Date.now()) frames.delete(id);
    const { frame, action } = input;
    const prior = frames.get(frame);
    if (action) {
      if (!prior || prior.owner !== owner) throw stale();
      if (!['tap','scroll','text'].includes(action.kind) || (action.kind === 'text'
        ? typeof action.text !== 'string' || !action.text || action.text.length > 4000
        : ![action.x,action.y].every(v => Number.isFinite(v) && v >= 0 && v < 1) ||
          action.kind === 'scroll' && (!Number.isFinite(action.dy) || Math.abs(action.dy) > 3000))) {
        throw fail('弹窗操作无效。', 400);
      }
      frames.delete(frame);
    }
    const context = await resolve();
    guard();
    const page = context?.page;
    if (!page || page.isClosed()) {
      if (action) throw stale();
      return { open: false };
    }
    const url = page.url();
    const inspect = (expected, action) => page.evaluate(inspectDesktopDialog, { url, candidate: randomUUID(), expected, action });
    if (writing.has(page)) throw fail('正在处理弹窗，请稍候。', 429);
    if (action) {
      if (prior.page !== page || prior.url !== url || prior.thread !== context.threadId || prior.expires <= Date.now()) throw stale();
      writing.add(page);
      try {
        if (context.matches && !await context.matches()) throw stale();
        guard();
        const result = await inspect(prior.version, action);
        if (result?.native) throw fail('请在电脑上操作此控件。', 422);
        if (!result?.applied) throw stale();
        return { applied: true };
      } finally { writing.delete(page); }
    }
    const before = await inspect();
    if (!before) return { open: false };
    if (context.matches && !await context.matches()) return { open: false };
    guard();
    const image = await page.screenshot({ type: 'jpeg', quality: 90, scale: 'css', clip: before.clip, timeout: 2200 });
    const after = await inspect(before.version);
    const current = await resolve();
    guard();
    if (!after || page !== current?.page || current.threadId !== context.threadId || page.url() !== url) throw stale();
    const digest = createHash('sha256').update(image).digest('hex');
    const same = prior?.owner === owner && prior.page === page && prior.version === after.version &&
      prior.thread === context.threadId && prior.digest === digest;
    const id = same ? frame : randomUUID();
    for (const [key, old] of frames) {
      if (old.page === page && (old.version !== after.version || old.digest !== digest)) frames.delete(key);
    }
    while (frames.size >= 64) frames.delete(frames.keys().next().value);
    frames.set(id, { owner, page, url, version: after.version, thread: context.threadId, digest, expires: Date.now() + lifetime });
    return { open: true, dialog: after.dialog, frame: id, typing: after.typing, width: after.clip.width, height: after.clip.height,
      ...(same ? {} : { image: image.toString('base64') }) };
  };
}
