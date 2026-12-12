const byId = id => document.getElementById(id);
const loginPath = '/api/chatgpt/login';

export const phoneLoginAvailable = location.protocol === 'https:' && window.isSecureContext;

async function responseData(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || '登录连接已中断。'), { status: response.status });
  return data;
}

function loginRequest(action, ticket, body, options) {
  const headers = { ...(ticket ? { 'X-Morai-Login-Session': ticket } : {}) };
  if (body === undefined) return fetch(loginPath + action, { ...options, headers });
  return fetch(loginPath + action, {
    ...options, method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

export function installPhoneLogin(onReady) {
  const dialog = byId('chatgpt-login-dialog');
  const status = byId('chatgpt-login-status');
  const browser = byId('chatgpt-login-browser');
  const image = byId('chatgpt-login-image');
  const host = byId('chatgpt-login-host');
  const back = byId('chatgpt-login-back');
  const retry = byId('chatgpt-login-retry');
  const form = byId('chatgpt-login-fill');
  const input = byId('chatgpt-login-text');
  const apply = byId('chatgpt-login-apply');
  let current;
  let displayedUrl;
  let gesture;
  let field;

  function note(text) {
    if (status.textContent !== text) status.textContent = text;
    status.hidden = !text;
  }

  function showField(next) {
    if (field === next) return;
    field = next;
    input.value = '';
    form.hidden = field === 'none';
    input.type = ['password', 'email', 'tel'].includes(field) ? field : 'text';
    input.inputMode = ['numeric', 'email', 'tel'].includes(field) ? field : 'text';
    input.autocomplete = field === 'numeric' ? 'one-time-code' : 'off';
    input.placeholder = ({ password: '输入密码', email: '输入邮箱', tel: '输入手机号', numeric: '输入验证码', text: '在手机输入' })[field] || '';
  }

  function clearImage() {
    if (displayedUrl) URL.revokeObjectURL(displayedUrl);
    displayedUrl = undefined;
    image.removeAttribute('src');
    image.hidden = true;
    showField('none');
  }

  function release(session) {
    if (!session) return;
    if (current === session) current = undefined;
    clearTimeout(session.timer);
    session.loading?.abort();
    if (session.ticket) void loginRequest('/close', session.ticket, {}, { keepalive: true }).catch(() => {});
  }

  function finish(session) {
    if (session !== current) return;
    session.ticket = undefined;
    release(session);
    dialog.close();
    onReady();
  }

  function recover(session, error) {
    if (session !== current) return;
    release(session);
    clearImage();
    browser.hidden = true;
    note(error.message);
    retry.hidden = false;
  }

  async function showFrame(session, response, signal) {
    const revision = Number(response.headers.get('X-Morai-Login-Revision'));
    const screenHost = response.headers.get('X-Morai-Login-Host');
    const nextField = response.headers.get('X-Morai-Login-Field');
    const url = URL.createObjectURL(await response.blob());
    const decoded = new Image();
    decoded.src = url;
    try { await decoded.decode(); }
    catch (error) { URL.revokeObjectURL(url); throw error; }
    if (session !== current || signal.aborted) {
      URL.revokeObjectURL(url);
      return;
    }
    if (displayedUrl) URL.revokeObjectURL(displayedUrl);
    displayedUrl = url;
    session.revision = revision;
    host.textContent = screenHost;
    image.src = url;
    image.hidden = false;
    browser.hidden = false;
    back.disabled = false;
    showField(nextField);
    note(nextField === 'none' ? '点选画面中的登录方式或输入框。' : '在下方输入并点「填入」，再在画面中继续。');
  }

  function schedule(session, delay = 0) {
    clearTimeout(session.timer);
    if (session !== current || session.acting || session.loading || !session.ticket || document.hidden) return;
    session.timer = setTimeout(() => void read(session), delay);
  }

  async function read(session) {
    if (session !== current || session.acting || document.hidden) return;
    const loading = new AbortController();
    session.loading = loading;
    try {
      const response = await loginRequest('/frame', session.ticket, undefined, { signal: loading.signal });
      if (response.ok && response.headers.get('Content-Type')?.startsWith('image/jpeg')) {
        await showFrame(session, response, loading.signal);
      } else {
        const state = await responseData(response);
        if (session !== current || loading.signal.aborted) return;
        if (state.state === 'ready') return finish(session);
        session.revision = undefined;
        clearImage();
        browser.hidden = false;
        host.textContent = 'ChatGPT';
        back.disabled = state.state !== 'outside';
        note(state.state === 'outside' ? '登录服务跳转到了未支持的页面。可以返回上一步。' : '正在加载登录页…');
      }
    } catch (error) {
      if (loading.signal.aborted || session !== current) return;
      if ([401, 403, 410].includes(error.status)) recover(session, error);
      else note('连接暂时中断，正在重新获取登录画面…');
    } finally {
      if (session.loading === loading) session.loading = undefined;
      schedule(session, 560);
    }
  }

  async function begin() {
    if (current) return;
    retry.hidden = true;
    browser.hidden = true;
    clearImage();
    note('正在打开 ChatGPT 登录页…');
    const session = { ticket: undefined, revision: undefined, acting: false };
    current = session;
    try {
      const result = await responseData(await loginRequest('', undefined, {}));
      if (current !== session) {
        if (result.ticket) release({ ticket: result.ticket });
        return;
      }
      if (result.state === 'ready') return finish(session);
      session.ticket = result.ticket;
      schedule(session);
    } catch (error) { recover(session, error); }
  }

  async function interact(action) {
    const session = current;
    if (!session?.ticket || session.acting) return;
    if (action.kind !== 'back' && (image.hidden || !Number.isInteger(session.revision))) return;
    clearTimeout(session.timer);
    session.loading?.abort();
    session.acting = true;
    apply.disabled = back.disabled = true;
    try {
      await responseData(await loginRequest('/action', session.ticket, { ...action, revision: session.revision }));
    } catch (error) {
      if ([401, 403, 410].includes(error.status)) recover(session, error);
      else if (session === current) note(error.message);
    } finally {
      session.acting = false;
      apply.disabled = back.disabled = false;
      schedule(session);
    }
  }

  function position(event) {
    const box = image.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const clamp = value => Math.max(0, Math.min(1, value));
    return { x: clamp((event.clientX - box.x) / box.width), y: clamp((event.clientY - box.y) / box.height) };
  }

  image.addEventListener('pointerdown', event => {
    if (!event.isPrimary) { gesture = undefined; return; }
    if (event.button !== 0) return;
    const point = position(event);
    if (!point) return;
    gesture = { point, y: event.clientY, pointer: event.pointerId, revision: current?.revision };
    image.setPointerCapture(event.pointerId);
  });
  image.addEventListener('pointerup', event => {
    const start = gesture;
    gesture = undefined;
    if (start?.pointer !== event.pointerId || start.revision !== current?.revision) return;
    const distance = start.y - event.clientY;
    if (Math.abs(distance) >= 12) {
      const delta = Math.max(-2400, Math.min(2400, distance * image.naturalHeight / image.clientHeight));
      void interact({ kind: 'scroll', ...start.point, delta });
    } else {
      showField('none');
      void interact({ kind: 'click', ...start.point });
    }
  });
  image.addEventListener('pointercancel', () => { gesture = undefined; });
  image.addEventListener('wheel', event => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    const point = position(event);
    if (point) void interact({ kind: 'scroll', ...point, delta: Math.max(-2400, Math.min(2400, event.deltaY)) });
  }, { passive: false });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value;
    if (!text) return;
    input.value = '';
    input.blur();
    void interact({ kind: 'fill', field, text });
  });
  back.addEventListener('click', () => void interact({ kind: 'back' }));
  retry.addEventListener('click', () => void begin());
  byId('chatgpt-login-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    release(current);
    clearImage();
    gesture = undefined;
  });
  document.addEventListener('visibilitychange', () => {
    if (current) schedule(current);
  });
  window.addEventListener('pagehide', () => {
    release(current);
    clearImage();
    if (dialog.open) dialog.close();
  });

  return () => {
    if (!phoneLoginAvailable || dialog.open) return;
    dialog.showModal();
    void begin();
  };
}
