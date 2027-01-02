import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID, createHash } from 'node:crypto';

const valid = /^(codex|instant|work)$/;
const deviceId = /^[a-f0-9]{32}$/;
const uid = /^[a-f0-9-]{36}$/;
const lifetime = 15 * 60_000;
const invalid = (message = '绑定窗口已变化，请重新选择窗口。', status = 409) =>
  Object.assign(Error(message), { status, code: 'WINDOW_BINDING_CHANGED', beforeSend: true });
const identify = (user, device, client) => createHash('sha256').update(JSON.stringify([user, device, client])).digest('hex');

// A renderer survives MORAI restarts. Keep its claim there, never in its
// URL, the thread metadata or a PID. The display number is not a credential.
function rendererClaim(update) {
  const record = globalThis[Symbol.for('morai.cdp.window')] ??= {};
  if (update) {
    if (record.binding?.id !== update.previous) return false;
    record.binding = update.next;
    return true;
  }
  return record.binding || null;
}

export function createDesktopBindings({ pages, describe, create, close, switchClient, now = Date.now }) {
  const known = new WeakMap();
  const choices = new WeakMap();
  const context = new AsyncLocalStorage();
  const reads = new WeakMap();
  const monitored = new WeakSet();
  const pending = new WeakMap();
  const switching = new WeakSet();
  const launches = new Map();

  function remember(page, value) {
    known.set(page, value);
    return value;
  }
  async function restore(page) {
    if (known.has(page)) return;
    if (!monitored.has(page)) {
      monitored.add(page);
      page.on?.('framenavigated', frame => {
        if (frame === page.mainFrame()) known.delete(page);
      });
    }
    if (!reads.has(page)) reads.set(page, page.evaluate(rendererClaim).then(v => remember(page, v))
      .catch(() => {}).finally(() => reads.delete(page)));
    await reads.get(page);
  }
  function claim(page) {
    const v = known.get(page);
    return v && (!v.until || v.until > now() || pending.has(page)) ? v : null;
  }
  async function save(page, next) {
    if (pending.has(page)) throw invalid('窗口正在处理其他操作，请稍后重试。');
    const previous = known.get(page)?.id;
    if (!await page.evaluate(rendererClaim, { previous, next })) throw invalid();
    remember(page, next);
  }
  function current() {
    const entry = context.getStore();
    if (entry && (claim(entry.page)?.id !== entry.id || entry.page.isClosed())) throw invalid();
    return entry;
  }
  function check(page) {
    const target = current();
    if (target ? target.page !== page : claim(page)) throw invalid('该会话正在其他窗口中，请从客户端列表选择正确的窗口。');
  }
  async function run(header, user, kind, fn, { observe = false } = {}) {
    const [client, device, id, ...extra] = String(header).split('.');
    if (!valid.test(client) || !deviceId.test(device) || !uid.test(id) || extra.length ||
        (client === 'codex') !== (kind === 'codex')) throw invalid();
    const page = (await pages()).find(p => claim(p)?.id === id);
    if (!page || switching.has(page)) throw invalid();
    const binding = claim(page);
    if (binding.client !== client || binding.owner !== identify(user, device, binding.single ? 'codex' : client)) throw invalid();
    // Polling for a modal must not keep a terminal lease alive or prevent a
    // concurrent switch. Recheck the pin before returning any pixels.
    if (observe) {
      const value = await context.run({ page, client, id, single: binding.single }, fn);
      if (switching.has(page) || claim(page) !== binding || page.isClosed()) throw invalid();
      return value;
    }
    if (binding.until) binding.until = now() + lifetime;
    pending.set(page, (pending.get(page) || 0) + 1);
    try { return await context.run({ page, client, id, single: binding.single, resume: task => run(header, user, kind, task) }, fn); }
    finally {
      if (pending.get(page) === 1) pending.delete(page);
      else pending.set(page, pending.get(page) - 1);
    }
  }
  async function request(user, body, authorized) {
    const { action, client, device, key, temporary = false, followOnly = false, singleWindow: single = false } = body || {};
    if (typeof single !== 'boolean' || typeof followOnly !== 'boolean' || followOnly && (action !== 'bind' || key !== 'auto' || !temporary ||
        client !== 'codex' || typeof body.thread !== 'string' || !body.thread)) throw invalid('重连目标无效。', 400);
    if (!deviceId.test(device) || !valid.test(client) || typeof temporary !== 'boolean' ||
        !['list','bind','locate','release','close','resume'].includes(action)) throw invalid('窗口操作无效。', 400);
    // The private Codex binding credential survives the upgrade. The public
    // windowClient is only a presence identifier and cannot authorize a move.
    const owner = identify(user, device, single ? 'codex' : client);
    const all = await pages();
    const guard = () => { if (!authorized()) throw invalid('窗口操作已取消。', 403); };
    guard();
    // An offline phone may return after its lease expired. Reconnect to the
    // same renderer if it is still there and nobody has rebound it since.
    if (single && action === 'bind' && key === 'auto' && !followOnly && !all.some(p => claim(p)?.owner === owner)) {
      const saved = all.find(p => {
        const pin = known.get(p);
        return pin?.single && pin.owner === owner && pin.id === body.preferred && !claim(p);
      });
      if (saved) known.get(saved).until = now() + lifetime;
    }
    const legacy = new Map();
    if (single && Array.isArray(body.legacy)) {
      for (const entry of body.legacy.slice(0, 6)) {
        if (valid.test(entry?.client) && deviceId.test(entry.device) && uid.test(entry.id)) {
          legacy.set(entry.id, identify(user, entry.device, entry.client));
        }
      }
    }
    const mine = p => {
      const pin = claim(p);
      return !!pin && (pin.owner === owner && (single || !pin.single) || !pin.single && legacy.get(pin.id) === pin.owner);
    };
    const previous = single ? all.find(p => mine(p) && claim(p).single) ||
      all.find(p => mine(p) && claim(p).id === body.preferred) ||
      all.find(p => mine(p) && !claim(p).until) || all.find(mine) :
      all.find(p => mine(p) && Boolean(claim(p).until) === temporary);
    const row = async page => {
      const info = await describe(page, body.windowClient);
      const pin = claim(page);
      const fingerprint = JSON.stringify([info.key, info.thread, info.mode, pin?.id, info.reason]);
      if (choices.get(page)?.fingerprint !== fingerprint) choices.set(page, { fingerprint, key: randomUUID() });
      // Following a running conversation in its own renderer does not navigate
      // away from it. A dialog or another terminal still prevents takeover.
      const follow = key === 'auto' && client === 'codex' && info.mode === client && info.follow &&
        body.thread && info.thread === body.thread;
      const own = mine(page);
      const moving = single && own && action === 'bind' && !followOnly;
      const blank = single && !pin && !info.thread && !info.running && !info.background && !info.reason &&
        info.mode && (info.codexMode || info.chatgptMode);
      const reason = pin && !own ? '已绑定其他客户端' :
        action === 'close' && (info.draft || pin?.draft) ? '有未发送的草稿或附件' :
        action === 'close' && info.background ? '仍有后台任务' :
        (!follow && !(moving && info.navigable) && info.reason) ||
        (info.mode !== client && !(single && own || blank) ? '模式不同' : '');
      return { key: choices.get(page).key, number: info.number, mode: info.mode, title: info.title,
        thread: info.thread, visible: info.visible, focused: info.focused, reason,
        mine: own, temporary: !!pin?.until, dedicated: Boolean(pin?.dedicated),
        ...(own && (info.draft || pin?.draft) && { draft: true }),
        bound: pin?.client, running: !!info.running };
    };
    const result = async page => {
      const item = await row(page);
      const blankChat = !item.thread && ['instant', 'work'].includes(item.mode) && client !== 'codex' && !item.running;
      // Work and Instant use the same ChatGPT sidebar. Opening the requested
      // conversation and confirming its model happen after the shell switch.
      const sharedChat = single && client !== 'codex' && ['instant', 'work'].includes(item.mode);
      if (!mine(page) || claim(page).client !== client || item.mode !== client && !blankChat && !sharedChat) {
        throw invalid('桌面模式已改变，请重新选择绑定窗口。');
      }
      const pin = claim(page);
      return { ...item, mode: client, id: pin.id };
    };
    if (['resume','close','release'].includes(action)) {
      if (!previous || !uid.test(body.id) || claim(previous).id !== body.id || claim(previous).client !== client) {
        if (action === 'release') return { ok: true };
        throw invalid('原窗口已关闭，请重新选择窗口。', 410);
      }
      if (action === 'resume') {
        const pin = claim(previous);
        if (pin.until) pin.until = now() + lifetime;
        if (single && pin.single && client !== 'codex' && Number.isSafeInteger(body.idleMs) && body.idleMs >= 0) {
          pin.inputAt = Math.max(pin.inputAt || 0, now() - Math.min(body.idleMs, lifetime));
          pin.draft = body.draft === true;
          return { ok: true };
        }
        return result(previous);
      }
      if (pending.has(previous)) throw invalid('窗口仍在处理操作，请稍后重试。');
      if (action === 'close') {
        if (!claim(previous).dedicated) throw invalid('只能关闭本终端创建的专属窗口。');
        const info = await row(previous);
        if (info.reason || info.key !== key) throw invalid('窗口已变化或正在使用，已保留原窗口。');
        guard();
        await close(previous);
      } else await save(previous, null);
      return { ok: true };
    }
    const map = new Map();
    const windows = await Promise.all(all.map(async page => {
      const info = await row(page).catch(() => null);
      if (info?.number) map.set(info.key, page);
      return info;
    }));
    const items = windows.filter(item => item?.number);
    guard();
    if (action === 'list') return { windows: items };
    let page = map.get(key);
    let prior = null;
    if (action === 'locate') {
      if (!page) throw invalid();
      await page.bringToFront();
      return { ok: true };
    }
    if (single && previous) {
      const pin = claim(previous);
      const slot = items.find(i => map.get(i.key) === previous);
      if (!slot || !pin) throw invalid('原窗口暂时无法确认，已保留绑定，请稍后重试。');
      if (key !== 'auto' && page !== previous) throw invalid('本终端已有专属窗口。请先解除绑定再更换窗口。');
      const sameThread = pin.client === client && slot.mode === client && body.thread && slot.thread === body.thread;
      if (followOnly && !sameThread) throw invalid('窗口已切换会话，已保留原消息。');
      if (slot.reason && (!sameThread || followOnly)) {
        throw Object.assign(invalid(slot.reason + '，已保留原窗口。'), { retryWindow: true });
      }
      const changeShell = (slot.mode === 'codex') !== (client === 'codex');
      const keepFixed = key === 'auto' && !pin.until && !body.replaceFixed;
      const expires = temporary && !keepFixed;
      if (pin.single && pin.client === client && !changeShell && !!pin.until === expires) {
        if (pin.until) pin.until = now() + lifetime;
        return { ...slot, mode: client, id: pin.id };
      }
      if (followOnly || pending.has(previous) || switching.has(previous)) throw invalid('请先等当前窗口操作结束。');
      // A delayed request carrying a previous mode's ticket must fail even
      // after a round trip back to that mode. No fallback launch on failure.
      switching.add(previous);
      try {
        if (changeShell) await switchClient(previous, client, guard, body.windowClient);
        guard();
        if (claim(previous) !== pin) throw invalid();
        const next = { owner, single: true, client, dedicated: pin.dedicated, id: randomUUID(), until: expires ? now() + lifetime : 0 };
        await save(previous, next);
        const bound = await result(previous);
        // Retire the previous per-mode credentials without closing any desktop
        // window. A still-running request retains its existing protection.
        for (const other of all) {
          if (other !== previous && mine(other) && !claim(other).single && !pending.has(other)) {
            await save(other, null).catch(() => {});
          }
        }
        return bound;
      } finally { switching.delete(previous); }
    }
    let choice = key;
    if (key === 'auto') {
      const replace = temporary && body.replaceFixed && !body.preferred;
      const preferred = items.find(i => i.mine && !i.temporary && claim(map.get(i.key))?.id ===
        (replace ? body.replaceFixed : body.preferred));
      const slot = items.find(i => map.get(i.key) === previous);
      const matching = body.thread && client === 'codex' ? items.filter(i => i.mode === client && i.thread === body.thread) : [];
      // The app may have exited after a fixed bind succeeded but before
      // storing the response. Only the same authenticated owner and exact
      // conversation can recover that renderer without the cached pin ID.
      const recovered = !preferred && temporary && !replace && matching.find(i => i.mine && !i.temporary);
      const usable = i => i && !i.reason && (!i.bound || i === preferred || i === slot || i === recovered);
      const exact = [preferred, recovered, slot, ...matching.filter(i => i.visible), ...matching]
        .find(i => usable(i) && matching.includes(i));
      // A delayed retry may arrive after the user closed or changed the window.
      // Never turn it into a request to create a renderer or move another chat.
      if (followOnly && !matching.length) throw invalid('电脑上已找不到这条会话的窗口。');
      // A pin grants control of one renderer, never exclusive access to its
      // transcript. An explicit selection can open it in another free slot.
      // A background send retry may only follow an already usable renderer.
      const elsewhere = matching.every(i => i.bound && !i.mine || i.reason === '其他终端正在使用');
      if (matching.length && !exact && (followOnly || !elsewhere)) {
        const reason = matching.find(i => i.mine)?.reason || matching[0].reason;
        const message = elsewhere ? '原窗口未连接，重新打开会话后可继续发送。' :
          reason === '窗口待处理' ? '电脑窗口正在加载或有待处理的弹窗。' : '电脑窗口暂时忙碌。';
        throw Object.assign(invalid(message), { retryWindow: true });
      }
      // Hidden blank renderers are reusable. Never replace an unrelated hidden chat.
      const free = items.filter(i => !i.bound && usable(i));
      const selected = exact || [preferred, slot].find(usable) ||
        (single && free.find(i => !i.thread && i.mode === client)) ||
        free.find(i => !i.thread && i.visible) || free.find(i => !i.thread) ||
        free.find(i => i.visible && !i.focused) || free.find(i => i.visible);
      if (selected?.mine && !(replace && selected === preferred)) {
        const existing = map.get(selected.key);
        const pin = claim(existing);
        if (pin.until) pin.until = now() + lifetime;
        const bound = await result(existing);
        if (followOnly && (bound.thread !== body.thread || bound.reason)) throw invalid();
        return bound;
      }
      choice = selected?.key || 'new';
      page = map.get(choice);
    }
    if (previous && pending.has(previous)) throw invalid('请先等当前窗口操作结束。');
    if (choice === 'new') {
      if (all.length >= 20) throw invalid('电脑窗口已满，请关闭不用的窗口后重试。');
      if (key === 'auto') {
        for (const [who, recent] of launches) if (recent.until <= now()) launches.delete(who);
        const recent = launches.get(owner);
        if (recent && (!recent.ready || recent.thread === body.thread)) {
          throw invalid('正在等待上一个新窗口就绪，请稍后重试。');
        }
        launches.set(owner, { thread: body.thread, until: now() + 45_000 });
      }
      page = await create(client, guard);
      if (!page || all.includes(page)) throw invalid('未能确认新窗口，已保留原绑定。');
      await restore(page);
    } else {
      if (!page) throw invalid();
      const info = await row(page);
      if (previous === page) return result(page);
      prior = claim(page);
      if (info.key !== choice || info.reason || prior && !mine(page) || followOnly && info.thread !== body.thread) {
        throw invalid(info.reason || '此窗口已被使用，请换一个窗口。');
      }
      if (single && !info.thread && (info.mode === 'codex') !== (client === 'codex')) {
        await switchClient(page, client, guard, body.windowClient);
      }
    }
    guard();
    if (previous && pending.has(previous) || pending.has(page) || claim(page) !== prior) throw invalid();
    const pin = { owner, client, single, id: randomUUID(), dedicated: choice === 'new' || !!prior?.dedicated, until: temporary ? now() + lifetime : 0 };
    await save(page, pin);
    try {
      const bound = await result(page);
      if (followOnly && (bound.thread !== body.thread || bound.reason)) throw invalid();
      guard();
      if (previous && !previous.isClosed()) await save(previous, null);
      if (key === 'auto' && choice === 'new') {
        launches.set(owner, { thread: body.thread, ready: true, until: now() + 30_000 });
      }
      return bound;
    } catch (err) {
      await save(page, prior || null).catch(() => {});
      throw err;
    }
  }
  return { restore, claim, current, check, request, run, busy: page => pending.has(page) || switching.has(page) };
}
