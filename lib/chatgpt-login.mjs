import { randomBytes } from 'node:crypto';
import { chatgptOrigin } from './chatgpt-page.mjs';

const signInOrigins = [
  chatgptOrigin, 'https://auth.openai.com', 'https://accounts.google.com', 'https://login.microsoftonline.com',
  'https://login.live.com', 'https://appleid.apple.com', 'https://account.apple.com'
];
const viewport = { width: 420, height: 690 };
const lifetime = 12 * 60_000;

function error(message, status = 409) {
  return Object.assign(new Error(message), { status });
}

function signInHost(url) {
  if (!URL.canParse(url)) return;
  const location = new URL(url);
  if (signInOrigins.includes(location.origin)) return location.hostname;
}

function focusedField(origins) {
  if (!origins.includes(location.origin)) return;
  let input = document.activeElement;
  while (input?.shadowRoot?.activeElement) input = input.shadowRoot.activeElement;
  if (!input?.matches('input, textarea') || input.disabled || input.readOnly || !input.getClientRects().length) return 'none';
  if (input.type === 'password') return 'password';
  if (input.type === 'email' || input.inputMode === 'email') return 'email';
  if (input.type === 'tel' || input.inputMode === 'tel') return 'tel';
  if (input.type === 'number' || input.inputMode === 'numeric' || input.autocomplete === 'one-time-code') return 'numeric';
  return ['text', 'search', 'textarea'].includes(input.type) ? 'text' : 'none';
}

function coordinate(value, max) {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw error('位置无效。', 400);
  return Math.min(max - 1, Math.floor(value * max));
}

export function createChatgptPhoneLogin(bridge) {
  let current;

  function dispose(session, keep) {
    if (current === session) current = undefined;
    clearTimeout(session.timer);
    for (const page of session.pages) if (page !== keep) void page.close().catch(() => {});
  }

  function active(session) {
    if (!session || session !== current) throw error('手机登录已结束，请重新打开登录页。', 410);
    return session;
  }

  function lookup(owner, ticket) {
    const session = current;
    if (!session || session.owner !== owner || session.ticket !== ticket) {
      throw error('手机登录已结束，请重新打开登录页。', 410);
    }
    return session;
  }

  function watch(session, page) {
    session.pages.add(page);
    page.on('popup', async popup => {
      if (session !== current) {
        await popup.close().catch(() => {});
        return;
      }
      watch(session, popup);
      session.revision++;
      await popup.setViewportSize(viewport).catch(() => {});
    });
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) session.revision++;
    });
    page.once('close', () => {
      session.pages.delete(page);
      if (session === current && !session.pages.size) dispose(session);
    });
  }

  function queue(session, operation) {
    const result = session.pending.then(() => operation(active(session)));
    session.pending = result.catch(() => {});
    return result;
  }

  function lastPage(session) {
    return [...session.pages].at(-1);
  }

  async function capture(session) {
    const page = lastPage(session);
    if (!page) return { state: 'loading' };
    // OAuth popups can finish by also navigating their parent.
    for (const candidate of session.pages) {
      if (await bridge.acceptPhoneLogin(candidate, () => session === current).catch(() => false)) {
        active(session);
        dispose(session, candidate);
        return { state: 'ready' };
      }
    }
    const url = page.url();
    const host = signInHost(url);
    if (!host) return { state: url === 'about:blank' ? 'loading' : 'outside' };
    const revision = session.revision;
    const field = await page.evaluate(focusedField, signInOrigins);
    if (!field) return { state: 'loading' };
    const image = await page.screenshot({ type: 'jpeg', quality: 61, scale: 'css', timeout: 5000 });
    active(session);
    if (page !== lastPage(session) || page.url() !== url || revision !== session.revision) return { state: 'loading' };
    return { image, host, field, revision };
  }

  async function interact(session, input) {
    const page = lastPage(session);
    if (!page) throw error('登录页还在加载。');
    const { kind, revision } = input ?? {};
    if (kind === 'back') {
      session.revision++;
      // Closing a new OAuth tab returns to the originating login page.
      if (session.pages.size > 1) await page.close();
      else await page.goBack({ waitUntil: 'commit', timeout: 5000 }).catch(() => null);
      return;
    }
    if (revision !== session.revision || !signInHost(page.url())) throw error('登录页已更新，请在最新画面上继续。');
    const url = page.url();
    const size = page.viewportSize() || viewport;
    if (kind === 'click' || kind === 'scroll') {
      const x = coordinate(input.x, size.width);
      const y = coordinate(input.y, size.height);
      if (kind === 'scroll' && (!Number.isFinite(input.delta) || Math.abs(input.delta) > 2_400)) throw error('滚动距离无效。', 400);
      session.revision++;
      if (kind === 'click') await page.mouse.click(x, y);
      else {
        await page.mouse.move(x, y);
        if (page.url() !== url) throw error('登录页已更新，请在最新画面上继续。');
        await page.mouse.wheel(0, input.delta);
      }
    } else if (kind === 'fill') {
      if (typeof input.text !== 'string' || !input.text || input.text.length > 2048) throw error('输入内容无效。', 400);
      const field = await page.evaluate(focusedField, signInOrigins);
      if (!field || field === 'none' || field !== input.field || page.url() !== url || revision !== session.revision) {
        throw error('请重新点选登录页上要填写的输入框。');
      }
      session.revision++;
      await page.locator('input:focus, textarea:focus').fill(input.text, { timeout: 2500 })
        .catch(() => { throw error('无法填入当前输入框，请重新点选。'); });
    } else throw error('未知的手机登录操作。', 400);
  }

  return {
    async start(owner, signal) {
      if (signal?.aborted) throw error('手机登录已结束，请重新打开登录页。', 410);
      if (current) throw error('已有设备正在登录 ChatGPT。关闭原来的登录面板后可重试。', 429);
      const session = { owner, ticket: randomBytes(32).toString('base64url'), pages: new Set(), revision: 0, pending: Promise.resolve() };
      current = session;
      const onAbort = () => dispose(session);
      signal?.addEventListener('abort', onAbort, { once: true });
      session.timer = setTimeout(onAbort, 55_000).unref();
      try {
        const page = await bridge.openPhoneLogin(viewport);
        if (page) watch(session, page);
        active(session);
        if (page) return { ticket: session.ticket };
        dispose(session);
        return { state: 'ready' };
      } catch (failure) {
        dispose(session);
        throw failure;
      } finally { signal?.removeEventListener('abort', onAbort); }
    },
    frame(owner, ticket) {
      const session = lookup(owner, ticket);
      if (!session.claimed) {
        session.claimed = true;
        clearTimeout(session.timer);
        session.timer = setTimeout(() => dispose(session), lifetime).unref();
      }
      session.frame ??= queue(session, capture).finally(() => { session.frame = undefined; });
      return session.frame;
    },
    async act(owner, ticket, input) {
      const session = lookup(owner, ticket);
      if (session.acting) throw error('上一项操作尚未完成。', 429);
      session.acting = true;
      try { await queue(session, slot => interact(slot, input)); }
      finally { session.acting = false; }
    },
    cancel(owner, ticket) {
      dispose(lookup(owner, ticket));
    },
    revoke(shouldClose = () => true) {
      if (current && shouldClose(current.owner)) dispose(current);
    }
  };
}
