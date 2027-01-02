const labels = { codex: 'Codex', work: 'Work', instant: 'Instant' };
const endpoint = '/api/control/desktop-windows';
export const codexWindowIdleMs = 5 * 60_000;

export function installDesktopWindows({ host, active, api, token, windowClient, showSheet, sheet, element,
  sheetAction, pickerIcon, activate, warn, busy, chatDraft, android }) {
  const states = new Map();
  const sameTab = !android && window.opener && performance.getEntriesByType('navigation')[0]?.type === 'navigate';
  let revision = 0;
  const supports = kind => !!(labels[kind] && host()?.id && host().capabilities?.desktopBindings &&
    (kind !== 'codex' || host().capabilities.cdp));
  const singleWindow = () => !!host()?.capabilities?.desktopSingleWindow;
  function load(key) {
    try { if (!sameTab) return JSON.parse((android ? localStorage : sessionStorage).getItem(key)); } catch {}
  }
  function state(kind) {
    const single = singleWindow();
    const previousKey = 'morai:window:v1:' + host().id + ':';
    const key = single ? 'morai:window:v2:' + host().id : previousKey + kind;
    if (!states.has(key)) {
      let data = load(key);
      if (single && !data) {
        const legacy = [];
        for (const client of Object.keys(labels)) {
          const old = load(previousKey + client);
          if (!old?.device) continue;
          for (const item of [old.fixed, old.temporary]) {
            if (item?.id) legacy.push({ client, device: old.device, id: item.id });
          }
          if (!data || !data.fixed && old.fixed) data = { ...old, client };
        }
        if (data) data.legacy = legacy;
      }
      const device = /^[a-f0-9]{32}$/.test(data?.device) ? data.device : token();
      // Android reopens the same client after a process restart or a page
      // update. Its stream identifier is public, so never use the binding
      // credential (device) as the terminal identifier in a URL.
      const terminal = single || android && kind === 'codex'
        ? (/^[a-f0-9]{32}$/.test(data?.terminal) && data.terminal !== device ? data.terminal : token())
        : undefined;
      const current = single ? data?.fixed || data?.temporary : data?.temporary || data?.fixed;
      if (single && current && !current.client) current.client = data.client || 'codex';
      const value = { key, kind: single ? 'codex' : kind, device, terminal, single, legacy: data?.legacy,
        policy: ['ask', 'fixed'].includes(data?.policy) ? data.policy : 'auto', fixed: data?.fixed, current };
      states.set(key, value);
    }
    return states.get(key);
  }
  function save(s) {
    try {
      const { device, terminal, policy, fixed, legacy } = s;
      (android ? localStorage : sessionStorage).setItem(s.key, JSON.stringify({ device, terminal, policy, fixed, legacy,
        temporary: s.current?.temporary ? s.current : undefined }));
    } catch { warn('当前绑定仅在本次打开期间有效。'); }
  }
  const valid = s => supports(s.kind) && state(s.kind) === s;
  const terminal = () => (android || singleWindow()) && supports('codex') ? state('codex').terminal : windowClient;
  // A sleeping WebView can keep a relay promise pending after its connection
  // is gone. Release the selection queue even when the transport ignores abort.
  async function call(s, action, options, signal) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timeout = setTimeout(abort, action === 'bind' && !options?.followOnly ? 20000 : 8000);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const timeoutError = () => Object.assign(Error('窗口连接超时，原会话和草稿已保留。'), { retryWindow: true });
      return await Promise.race([
        api(endpoint, { device: s.device, client: s.current?.client || s.kind, action, windowClient: terminal(),
          ...(s.single && { singleWindow: true, legacy: s.legacy, preferred: s.current?.id }), ...options }, { signal: controller.signal }),
        new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(timeoutError()), { once: true }))
      ]);
    } finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort); }
  }
  const ref = item => ({ id: item.id, temporary: !!item.temporary });
  const short = item => item && ({ ...ref(item), number: item.number, dedicated: item.dedicated, client: item.bound || item.mode });
  const describe = s => {
    const item = s.current;
    if (s.missing) return '等待重新连接';
    if (!item) return s.policy === 'ask' ? '每次询问' : '自动分配';
    const type = item.once ? '仅本次' : s.policy === 'auto' ? '自动' : item.temporary ? '临时' : '固定';
    return type + ' · #' + item.number + (s.status ? ' · ' + s.status : '');
  };
  function release(s, item) {
    if (valid(s) && item) return call(s, 'release', ref(item)).catch(() => {});
  }
  function forgetTemporary(s) {
    if (s.current?.temporary) {
      release(s, s.current);
      s.current = s.fixed;
      s.status = '';
      save(s);
    }
  }
  function use(s, item, policy, once, thread) {
    if (s.single) {
      s.legacy = undefined;
      s.lastInput = Date.now();
      s.fixed = item.temporary ? undefined : short(item);
      s.policy = item.temporary ? policy === 'ask' ? 'ask' : 'auto' : 'fixed';
      once = false;
    } else if (!once) {
      if (policy === 'fixed') {
        if (s.current?.temporary) release(s, s.current);
        s.fixed = short(item);
      } else {
        release(s, s.fixed);
        s.fixed = undefined;
      }
      s.policy = policy;
    }
    s.current = { ...short(item), once, thread };
    save(s);
    s.status = item.running ? '运行中' : '已连接';
    s.missing = false;
  }
  // During a rolling update the older host only considers visible windows.
  // Prefer the already open conversation and any blank renderer, even hidden.
  async function legacyAuto(s, thread, still, preferred, followOnly) {
    const { windows } = await call(s, 'list');
    if (!still()) return;
    const matches = thread && s.kind === 'codex' ? windows.filter(w => w.mode === s.kind && w.thread === thread) : [];
    const saved = [preferred, s.current?.temporary && s.current].filter(Boolean);
    const own = item => item.mine && saved.find(pin => pin.number === item.number);
    const free = windows.filter(w => w.mode === s.kind && !w.reason && !w.bound);
    let row = matches.find(w => own(w)) || matches.find(w => free.includes(w));
    if (followOnly && !matches.length) throw Error('电脑上已找不到这条会话的窗口。');
    if ((!row || followOnly && row.reason) && matches.length) {
      throw Object.assign(Error('这条会话的电脑窗口暂时忙碌。'), { retryWindow: true });
    }
    row ||= saved.map(pin => windows.find(w => w.mine && w.number === pin.number && w.mode === s.kind &&
      (!w.reason || !thread))).find(Boolean);
    if (row && own(row)) return call(s, 'resume', ref(own(row)));
    row ||= free.find(w => !w.thread && w.visible) || free.find(w => !w.thread) || free.find(w => w.visible && !w.focused) ||
      free.find(w => w.visible);
    if (!row && s.retryAfter > Date.now()) throw Error('上一个窗口仍在准备，请稍后重试。');
    if (!row) s.retryAfter = Date.now() + 30000;
    return call(s, 'bind', { key: row?.key || 'auto', temporary: true, thread });
  }
  async function resolve(s, thread, still, preferred, followOnly, signal) {
    const capabilities = host().capabilities;
    if (!capabilities.desktopWindowReuse || followOnly && !capabilities.desktopWindowRetry) {
      return legacyAuto(s, thread, still, preferred, followOnly);
    }
    return call(s, 'bind', { key: 'auto', temporary: true, thread, preferred: preferred?.id,
      ...(followOnly && { followOnly: true }) }, signal);
  }
  // A background retry cannot supersede a more recent user selection.
  function retry(thread, current, automatic, signal) {
    if (!thread || !supports('codex') || !current() || busy() || [...states.values()].some(s => s.pending)) return;
    return enter('codex', thread, { recovery: current, automatic, switching: true, signal });
  }
  function enter(kind, thread, options = {}) {
    const s = state(kind);
    // Coalesce repeat taps and only run the newest queued selection. A stale
    // response must not reopen a picker or switch the phone back.
    if (!options.recovery) s.recovery?.abort();
    if (s.pending && !s.recovery && s.rev === revision && s.kindTarget === kind && s.target === thread &&
        !options.ready && !s.creating) return s.pending;
    const rev = ++revision;
    const recovery = options.recovery ? new AbortController() : undefined;
    const abort = () => recovery?.abort();
    if (recovery) {
      s.recovery = recovery;
      options.signal?.addEventListener('abort', abort, { once: true });
    }
    const still = () => !recovery?.signal.aborted && valid(s) && rev === revision && (!options.recovery || options.recovery());
    if (!options.recovery && s.policy === 'ask' && (!options.switching || !s.current)) return show(kind, thread, options);
    save(s);
    const connect = async () => {
      if (!still()) return;
      const preferred = s.policy === 'fixed' ? s.fixed : undefined;
      try {
        let next;
        if (s.single) {
          next = await call(s, 'bind', { client: kind, key: 'auto', temporary: true, thread,
            ...(options.automatic && { followOnly: true }) }, recovery?.signal);
        } else if (options.fixedOnly && preferred) next = await call(s, 'resume', ref(preferred));
        else if ((!thread || kind !== 'codex') && (preferred || s.current && !s.current.once)) {
          const item = preferred || s.current;
          try { next = await call(s, 'resume', ref(item)); }
          catch (error) { if (error.status !== 410) throw error; }
        }
        if (!still()) return;
        if (!next) next = await resolve(s, thread, still, preferred, options.automatic, recovery?.signal);
        if (!still()) return;
        if (options.automatic && (next?.thread !== thread || next.reason)) {
          return { reason: '窗口已切换会话，已保留原消息。', retryWindow: false };
        }
        if (!s.single && !next.temporary && s.current?.temporary) {
          await release(s, s.current);
          if (!still()) return;
          s.current = s.fixed;
        }
        const once = !!preferred && next.temporary;
        use(s, next, !next.temporary ? 'fixed' : s.policy, once, thread);
        if (options.recovery) return { connected: true, thread: next.thread };
        // The shared stream can already be live in a different terminal.
        // A newly assigned window still needs to open the requested thread.
        const alignWindow = s.single && kind === 'codex' && thread && next.thread !== thread &&
          host().capabilities.codexSharedDrafts;
        return options.ready ? options.ready() : activate(kind, thread, { ...options, alignWindow });
      } catch (error) {
        if (!still()) return;
        s.missing = true;
        if (kind === 'codex' && thread && !options.ready) {
          const failure = { reason: error.message, retryWindow: !!error.retryWindow ||
            !host().capabilities.desktopWindowRetry && error.code === 'WINDOW_BINDING_CHANGED' && error.status === 409 };
          if (options.recovery) return failure;
          return activate(kind, thread, { readOnly: true, ...failure });
        }
        warn(error.message);
      }
    };
    const task = (s.pending || Promise.resolve()).catch(() => {}).then(connect).finally(() => {
      if (s.pending === task) s.pending = undefined;
      options.signal?.removeEventListener("abort", abort);
      if (s.recovery === recovery) s.recovery = undefined;
    });
    s.rev = rev;
    s.kindTarget = kind;
    s.target = thread;
    s.creating = !!options.ready;
    return s.pending = task;
  }
  function show(kind, thread, { once = false, note = '', back, ready } = {}) {
    if (!supports(kind)) return;
    if (busy()) return warn('请等待当前发送、附件处理或模式切换完成。');
    const rev = ++revision;
    const s = state(kind);
    const title = s.single ? '终端桌面窗口' : labels[kind] + (once ? ' · 本次打开方式' : ' · 桌面窗口');
    const panel = showSheet(title, false, back);
    const root = element('div', '', 'window-picker');
    panel.append(root);
    const still = () => valid(s) && sheet.open && root.isConnected && rev === revision;
    const open = target => ready ? ready() : activate(kind, target, { explicit: true });
    const header = element('div', '', 'window-picker-head');
    const summary = element('span', host().name + ' · ' + (once && !s.single ? '不改变固定绑定' : describe(s)));
    const status = element('p', note || (s.single ? 'Codex、Work 和 Instant 共用本终端的一个窗口。更换窗口前请先解除绑定。' :
      once ? '只对这次打开有效，下次仍按原来的方式连接。' :
      '平时直接点会话即可。自动分配会优先复用已有窗口，只有需要固定到某个窗口时才需要在这里选择。'), 'subtext window-picker-status');
    status.setAttribute('role', 'status');
    const rows = element('div', '', 'window-choices');
    const tools = element('div', '', 'window-picker-tools');
    let working = false, listRevision = 0;
    const ask = element('input');
    ask.type = 'checkbox';
    ask.checked = s.policy === 'ask';
    const askLabel = element('label', '', 'window-ask');
    askLabel.append(ask, element('span', '每次进入都询问'));
    const perform = async (message, fn) => {
      if (working || !still()) return;
      working = true;
      listRevision++;
      status.textContent = message;
      root.inert = true;
      try { await fn(); }
      catch (error) { if (still()) status.textContent = error.message; }
      finally { working = false; root.inert = false; }
    };
    const apply = (item, policy, target) => {
      if (!still()) return;
      use(s, item, policy, once, target);
      sheet.close();
      return open(target);
    };
    const choose = key => perform(key === 'new' ? '正在新建桌面窗口…' : '正在确认窗口…', async () => {
      const policy = ask.checked ? 'ask' : key === 'auto' ? 'auto' : 'fixed';
      // Persist the owner before the host can commit a manual choice.
      save(s);
      const reuse = key === 'auto' && s.fixed ? (once ? { preferred: s.fixed.id } : { replaceFixed: s.fixed.id }) : {};
      const item = await call(s, 'bind', { key, client: kind, temporary: once || policy !== 'fixed', thread, ...reuse });
      if (still()) return apply(item, policy, thread || (key !== 'auto' && key !== 'new' && item.thread) || undefined);
      if (valid(s)) {
        if (once && !s.single) release(s, item);
        else use(s, item, policy, false, thread);
      }
    });
    function draw(items) {
      rows.replaceChildren();
      tools.replaceChildren();
      const mine = items.find(item => item.mine && (s.single || item.temporary === s.current?.temporary));
      if (s.single) create.hidden = !!mine;
      if (s.current && !mine) s.missing = true;
      const ordered = items.slice().sort((a,b) => Number(b.mine) - Number(a.mine) ||
        Number(!!a.reason) - Number(!!b.reason) || Number(b.visible) - Number(a.visible));
      for (const item of ordered) {
        const line = element('div', '', 'window-choice');
        const button = element('button', '', 'window-choice-main');
        const name = labels[item.mode] || '桌面窗口';
        const caption = item.mine ? (item.temporary ? '本次使用' : '已固定') : item.focused ? '前台' : item.visible ? '' : '已隐藏';
        button.type = 'button';
        button.disabled = !!(s.single && mine && !item.mine) ||
          !!item.reason && !(item.mine && (s.single || item.mode === kind && item.thread && item.thread === thread));
        button.append(element('strong', [name + '  #' + item.number, caption].filter(Boolean).join(' · ')),
          element('span', item.title || '新会话'), element('small', item.reason || (item.mine ? '使用此窗口' : '空闲 · 点击绑定')));
        line.dataset.mine = String(item.mine);
        button.onclick = () => {
          if (s.single) return choose(once && item.mine ? 'auto' : item.key);
          if (!item.mine || !once && ask.checked !== item.temporary) return choose(item.key);
          const known = item.temporary ? s.current : s.fixed;
          if (!known || known.number !== item.number) return;
          void perform('正在连接…', async () => {
            const restored = await call(s, 'resume', ref(known));
            if (!still()) return;
            if (!item.temporary) forgetTemporary(s);
            s.current = { ...short(restored), once: once && item.temporary, thread: thread || restored.thread };
            if (!once) s.policy = ask.checked ? 'ask' : 'fixed';
            s.missing = false;
            save(s);
            sheet.close();
            return open(thread || restored.thread || undefined);
          });
        };
        const locate = element('button', '定位', 'window-locate');
        locate.type = 'button';
        locate.setAttribute('aria-label', '定位窗口 #' + item.number);
        locate.onclick = () => void perform('正在定位…', async () => {
          await call(s, 'locate', { key: item.key });
          status.textContent = '已置顶窗口 #' + item.number;
        });
        line.append(button, locate);
        rows.append(line);
      }
      if (!rows.childElementCount) rows.append(element('p', '没有可用的桌面窗口。', 'subtext'));
      if (s.current && !once) {
        const remove = close => perform('正在更新绑定…', async () => {
          if (close && !confirm('关闭电脑上的专属窗口 #' + s.current.number + '？')) return;
          await call(s, close ? 'close' : 'release', { ...ref(s.current), key: mine?.key });
          if (!still()) return;
          if (!s.current.temporary) { s.fixed = undefined; s.policy = 'auto'; }
          s.current = s.fixed;
          s.missing = false;
          s.status = '';
          save(s);
          summary.textContent = host().name + ' · ' + describe(s);
          status.textContent = close ? '已关闭专属窗口。' : '已解除绑定，电脑窗口保持打开。';
          await refresh();
        });
        tools.append(sheetAction('link', '解除当前绑定', () => remove(false)));
        if (mine?.dedicated && !mine.reason && !mine.draft) tools.append(sheetAction('close', '关闭专属窗口', () => remove(true)));
      }
    }
    async function refresh() {
      const seq = ++listRevision;
      rows.replaceChildren(element('p', '正在读取桌面窗口…', 'subtext'));
      try {
        const data = await call(s, 'list');
        if (still() && listRevision === seq) draw(data.windows);
      } catch (error) {
        if (still() && listRevision === seq) rows.replaceChildren(element('p', error.message, 'subtext'));
      }
    }
    header.append(summary, pickerIcon('refresh', '刷新窗口列表', () => void refresh()));
    root.append(header, status);
    if (once && s.fixed && !s.single) root.append(sheetAction('computer', '在固定窗口打开', () => {
      sheet.close();
      void enter(kind, thread, { fixedOnly: true });
    }));
    const create = sheetAction('plus', once ? '在新窗口打开' : '新建专属窗口', () => choose('new'));
    create.hidden = s.single;
    root.append(sheetAction('refresh', s.single && once ? '在终端窗口打开' : '自动分配窗口', () => choose('auto')), create);
    if (!once) {
      root.append(askLabel);
      ask.onchange = () => { status.textContent = ask.checked ? '本次选择有效，下次进入时再询问。' : '选择已有窗口或新建窗口后，将记住绑定。'; };
    }
    if (once && kind === 'codex') root.append(sheetAction('file', '仅查看历史消息', () => {
      sheet.close();
      void activate(kind, thread, { readOnly: true });
    }));
    root.append(element('strong', '已有窗口', 'window-section'), rows, tools);
    void refresh();
  }
  function header(path) {
    if (typeof path !== 'string') return;
    if (path === '/api/control/dialog' || path === '/api/control/desktop-draft') {
      const kind = active();
      if (!bound(kind)) return;
      const s = state(kind);
      return kind + '.' + s.device + '.' + s.current.id;
    }
    // A receipt is scoped by the authenticated computer, thread and request.
    // It must remain readable after this renderer closed or its lease expired.
    if (/^\/api\/threads\/[a-f\d-]+\/send\/[a-f\d-]+$/i.test(path)) return;
    const chatList = path === '/api/chatgpt/chats' && singleWindow() && supports('codex') && state('codex').current?.client;
    const kind = path.startsWith('/api/chatgpt/') ? (chatList || (active() === 'codex' ? undefined : active())) :
      /^\/api\/threads(?:$|\/[a-f\d-]+\/(?:activate|send|send-draft|draft|settings|approval|answer|interrupt|goal|native-panels|promote|slash-commands)(?:[/?]|$))/i.test(path)
        ? 'codex' : undefined;
    if (!supports(kind)) return;
    const s = state(kind);
    if (s.current) return kind + '.' + s.device + '.' + s.current.id;
  }
  async function refreshMenu() {
    const kinds = Object.keys(labels).filter(supports);
    if (!kinds.length) return;
    const s = state(kinds[0]);
    const { windows } = await call(s, 'list');
    if (!valid(s)) return;
    for (const kind of s.single ? [s.current?.client || s.kind] : kinds) {
      const slot = state(kind);
      if (!slot.current) continue;
      const item = windows.find(w => w.number === slot.current.number && w.bound === kind && w.mine !== false);
      slot.missing = !item;
      slot.status = !item ? '' : item.running ? '运行中' : '已连接';
    }
  }
  function interact() {
    const kind = active();
    if (!singleWindow() || kind === 'codex' || !supports(kind)) return;
    state(kind).lastInput = Date.now();
  }
  // ChatGPT does not open the Codex event stream. Report real input time
  // separately so polling for replies never counts as user activity.
  setInterval(() => {
    if (!singleWindow() || document.hidden) return;
    const kind = active();
    if (kind === 'codex' || !supports(kind)) return;
    const s = state(kind);
    const pin = s.current;
    if (!pin || pin.client !== kind || s.pending || s.missing) return;
    const idleMs = Math.max(0, Date.now() - (s.lastInput ??= Date.now()));
    void call(s, 'resume', { ...ref(pin), idleMs, draft: !!chatDraft?.() }).catch(error => {
      if (s.current === pin && [409, 410].includes(error.status)) s.missing = true;
    });
  }, 20000);
  setInterval(() => {
    if (document.hidden) return;
    const kind = active();
    if (supports(kind) && (!singleWindow() || kind === 'codex') && state(kind).current?.temporary) {
      const s = state(kind);
      const pin = s.current;
      void call(s, 'resume', ref(pin)).catch(error => {
        if (s.current === pin && [409, 410].includes(error.status)) s.missing = true;
      });
    }
  }, 4 * 60_000);
  const bound = kind => supports(kind) && !!state(kind).current && (!singleWindow() || state(kind).current.client === kind);
  async function readDraft(client, threadId) {
    if (client !== active() || !bound(client)) return;
    const s = state(client), pin = s.current;
    const current = () => client === active() && bound(client) && state(client) === s && s.current === pin;
    try {
      const { draft } = await api('/api/control/desktop-draft', { client, threadId }, { signal: AbortSignal.timeout?.(5000) });
      if (current() && draft && (!draft.plain || (draft.token || client === 'codex' && draft.peer) &&
          typeof draft.text === 'string')) return draft;
    } catch { /* Draft lookup never blocks the switch or triggers a rebind. */ }
  }
  return { supports, show, enter, retry, header, refreshMenu, terminal, interact, singleWindow, readDraft,
    label: kind => describe(state(kind)),
    bound,
    temporary: kind => supports(kind) && state(kind).current?.once,
    needsWindow: (kind, id) => supports(kind) && (!bound(kind) ||
      state(kind).current.once && state(kind).current.thread !== id),
    cancel() { revision++; for (const s of states.values()) s.recovery?.abort(); }
  };
}
