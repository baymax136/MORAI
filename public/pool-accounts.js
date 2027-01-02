import { element } from './message.js';
import { icon } from './icons.js';
import { createUsageCircle } from './usage-circles.js';

export function poolTiming(client, pool) {
  if (client !== 'codex' && pool?.reorderExisting) {
    return '保存后无需重启。当前会话下一条消息会按新顺序选择可用账号。换号时会把已保存的对话交给新账号。';
  }
  return client === 'codex'
    ? '保存后无需重启。下次发送时按新顺序选择可用账号，已有会话也适用。'
    : '保存后无需重启。新会话按新顺序选账号，已有会话优先沿用绑定账号，不可用时再按顺序切换。';
}

// Use the same touch, mouse and keyboard controls in chat and in settings.
export function orderControls(row, label, index, length, move) {
  const handle = element('span', '', 'pool-grip');
  handle.title = '拖动调整顺序';
  handle.setAttribute('aria-hidden', 'true');
  row.prepend(handle);
  const controls = element('div', '', 'pool-move');
  for (const [step, text, glyph] of [[-1, '上移', 'arrow-up'], [1, '下移', 'arrow-down']]) {
    const button = element('button', '', 'action-button');
    button.type = 'button';
    button.setAttribute('aria-label', text + label);
    button.title = text;
    button.disabled = index + step < 0 || index + step >= length;
    button.append(icon(glyph));
    button.onclick = () => {
      const list = row.parentElement;
      move(index, index + step);
      const buttons = list.children[index + step]?.querySelectorAll('.pool-move button');
      const next = buttons?.[step < 0 ? 0 : 1];
      (next?.disabled ? buttons[step < 0 ? 1 : 0] : next)?.focus();
    };
    controls.append(button);
  }
  row.append(controls);
  // Keep a fast drag on the grip from swallowing the next tap as a fling stop.
  handle.addEventListener('touchstart', event => {
    if (event.cancelable && event.touches.length === 1) event.preventDefault();
  }, { passive: false });
  handle.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    const children = [...row.parentElement.children].slice(0, length);
    let target = index;
    handle.setPointerCapture(event.pointerId);
    row.classList.add('pool-dragging');
    handle.onpointermove = e => {
      if (e.pointerId !== event.pointerId) return;
      const hit = children.findIndex(item => e.clientY < item.getBoundingClientRect().bottom);
      const next = hit < 0 ? length - 1 : hit;
      if (target === next) return;
      delete children[target].dataset.drop;
      target = next;
      if (target !== index) children[target].dataset.drop = target < index ? 'above' : 'below';
    };
    handle.onpointerup = handle.onlostpointercapture = handle.onpointercancel = e => {
      if (e.pointerId !== event.pointerId) return;
      handle.onpointermove = handle.onpointerup = handle.onlostpointercapture = handle.onpointercancel = null;
      row.classList.remove('pool-dragging');
      delete children[target].dataset.drop;
      if (e.type === 'pointerup' && target !== index && row.isConnected) move(index, target);
    };
  };
  return controls;
}

export function moveMember(ids, from, to) {
  const [id] = ids.splice(from, 1);
  ids.splice(to, 0, id);
}

export function sessionAccount(state) {
  if (state?.reconnecting || state?.connection !== 'live') return { text: '聚合账号' };
  const pool = state.pool;
  if (pool?.switching) return { text: '切换中' };
  if (pool?.paused) return { text: '已暂停' };
  if (!pool?.id) return { text: '待分配' };
  return { id: pool.id, label: pool.label, text: state.active ? '调用中' : pool.nextId ? '上次调用' : '本会话' };
}

export function showPoolAccounts({ content, agent, api, snapshot, current, threadId, otherThreads, session, formatReset, saved, switched, onQuota, manage }) {
  const client = agent.slice(0, -5);
  const base = '/api/agents/' + agent;
  const summary = element('div', '', 'pool-summary');
  const count = element('strong');
  const refresh = element('button', '刷新额度', 'action-button');
  summary.append(count, refresh);
  const hint = element('p', '', 'pool-hint');
  const scope = element('p', '点「切换」立即设为首选，影响这台电脑上此聚合的所有会话。', 'pool-hint');
  const selector = element('div', '', 'pool-modes');
  const single = element('button', '仅本会话', 'action-button');
  const defaults = element('button', '管理默认顺序', 'action-button');
  const auto = element('button', '恢复自动选择', 'action-button');
  const timeline = element('details', '', 'pool-events');
  const reviewed = element('button', '已核对，清除提醒', 'action-button');
  selector.append(single, defaults);
  selector.hidden = auto.hidden = timeline.hidden = reviewed.hidden = true;
  const list = element('div', '', 'pool-order');
  list.setAttribute('role', 'list');
  const message = element('p', '', 'pool-hint');
  message.setAttribute('role', 'status');
  const actions = element('div', '', 'pool-actions');
  const save = element('button', '保存顺序', 'action-button primary');
  actions.append(manage, save);
  content.append(summary, selector, scope, hint, message, timeline, reviewed, list, actions);
  actions.prepend(auto);
  const switches = [];
  let view, members = snapshot?.pool || [], ids = members.map(m => m.id);
  let loading = false, saving = false, stale = false, lastState, wasActive;
  let globalOrder = false;
  const scoped = () => Boolean(threadId && view?.scope && !globalOrder);
  const valid = () => list.isConnected && current();
  const dirty = () => ids.some((id, i) => id !== members[i]?.id);
  const editable = () => !!(view?.canEdit && view.revision && (!threadId || view.scope));
  const canSwitch = () => editable() && (view.reorderExisting || client === 'codex');
  const running = () => Boolean(session()?.active || session()?.pool?.switching);
  const busy = () => (scoped() ? view.scope.busy : view?.busy) || running();
  const stateKey = account => [account.id, account.text, session()?.pool?.nextId, !!busy()].join('/');
  function status(text = '') {
    const blocked = loading || saving || busy() || stale;
    save.hidden = !editable() || scoped();
    auto.hidden = !scoped() || !editable() || !view.scope.memberId;
    reviewed.hidden = !view?.scope?.review || !editable() || !scoped();
    auto.disabled = reviewed.disabled = blocked;
    single.disabled = defaults.disabled = saving || loading || dirty();
    save.disabled = !dirty() || blocked;
    for (const button of switches) button.disabled = blocked || dirty();
    refresh.disabled = loading || saving;
    manage.disabled = saving;
    refresh.textContent = stale ? '重新载入' : '刷新额度';
    list.inert = saving || stale;
    message.textContent = text || (busy() ? '请等待聚合任务及排队消息结束后再保存顺序。'
      : view && threadId && !view.scope ? '找不到当前会话，请重新打开后再切换。'
      : view && !editable() ? '当前连接只能查看，调整顺序需要管理权限。'
      : dirty() ? '顺序尚未保存，当前会话账号不变。' : '');
    message.hidden = !message.textContent;
  }
  function paint() {
    const account = sessionAccount(session());
    wasActive = running();
    lastState = stateKey(account);
    selector.hidden = !view?.scope || !editable();
    single.setAttribute('aria-pressed', String(!globalOrder));
    defaults.setAttribute('aria-pressed', String(globalOrder));
    const pin = members.find(m => m.id === view?.scope?.memberId);
    scope.textContent = scoped() ? (pin ? '本会话优先使用「' + pin.label + '」' : '本会话自动选择可用账号') +
      '。换号时会交接上下文，不改变其他会话。' : view?.scope ?
      '点「切换」会立即修改这台电脑的默认顺序。列表另有 ' + otherThreads + ' 条会话，单独指定的首选保持不变。' :
      '点「切换」立即设为首选，影响这台电脑上此聚合的所有会话。';
    hint.textContent = view === undefined || scoped() ? '' : poolTiming(client, view);
    const events = view?.scope?.events || [];
    timeline.hidden = !events.length;
    const mostRecent = events.at(-1);
    const names = { quota: '额度耗尽，核对原任务', paused: '交接暂停，请先核对原任务', attachments: '附件或引用需要人工核对',
      unavailable: '暂无可用账号', continued: '已交接并继续', switched: '已换号发送', resolved: '已核对', cancelled: '已停止交接' };
    timeline.replaceChildren(element('summary', '交接记录 · ' + (names[mostRecent?.kind] || '查看')));
    for (const row of events.slice().reverse()) {
      const stamp = new Date(row.at).toLocaleString();
      const transition = [row.from, row.to].filter(Boolean).join(' → ');
      timeline.append(element('p', [stamp, transition, names[row.kind]].filter(Boolean).join(' · ')));
    }
    scope.hidden = !canSwitch();
    count.textContent = members.filter(m => m.available).length + '/' + members.length + ' 可用';
    const byId = new Map(members.map(member => [member.id, member]));
    switches.length = 0;
    list.replaceChildren();
    ids.forEach((id, i) => {
      const member = byId.get(id);
      const row = element('section', '', 'quota-detail-group pool-row');
      row.setAttribute('role', 'listitem');
      row.dataset.poolId = id;
      const rank = element('span', String(i + 1), 'pool-rank');
      const copy = element('div', '', 'pool-copy');
      const head = element('div', '', 'pool-name');
      const name = element('strong', member.label);
      name.setAttribute('data-no-ui-i18n', '');
      head.append(name);
      if (id === account.id) {
        row.dataset.active = 'true';
        row.setAttribute('aria-current', 'true');
        head.append(element('span', account.text, 'quota-detail-badge'));
      }
      if (!dirty() && !wasActive && id === session()?.pool?.nextId) {
        head.append(element('span', '下次优先', 'quota-detail-badge'));
      }
      const info = member.blockedUntil > Date.now() ? '额度用完，' + new Date(member.blockedUntil).toLocaleString() + ' 后重试'
        : !member.available ? '请重新登录' : Number.isFinite(member.percent)
          ? '剩余 ' + member.percent + '% ' + formatReset(member) : '可用 · 尚未获取额度';
      copy.append(head, element('small', (i ? '备用 ' + i : '首选') + ' · ' + info + (member.stale ? ' · 缓存' : '')));
      row.append(rank, copy);
      if (editable()) {
        const moves = !scoped() && orderControls(row, member.label, i, ids.length, (from, to) => {
          moveMember(ids, from, to);
          paint();
          status();
        });
        if (canSwitch()) {
          // A fallback account can still be bound even if the desired account is first.
          const preferred = session()?.pool?.nextId || account.id;
          const first = scoped() ? view.scope.memberId === id : id === members[0].id && (!preferred || preferred === id);
          const label = !member.available ? '不可用' : first ? '已首选' : '切换';
          const button = element('button', label, 'action-button pool-switch');
          button.type = 'button';
          button.disabled = true;
          if (member.available && !first) {
            button.classList.add('primary');
            button.setAttribute('aria-label', '切换到' + member.label);
            button.onclick = () => scoped() ? void saveChoice(member) : void saveOrder(member);
            switches.push(button);
          }
          const controls = element('div', '', 'pool-row-actions');
          controls.append(button);
          if (moves) controls.append(moves);
          row.append(controls);
        }
      }
      if (member.available && member.windows?.length) {
        const windows = element('div', '', 'pool-windows');
        for (const win of member.windows.filter(w => Number.isFinite(w?.percent))) {
          const label = win.label || win.shortLabel || '剩余额度';
          const slot = element('span');
          slot.append(createUsageCircle(win.percent, label + ' ' + win.percent + '%', { remaining: true }),
            element('span', label + ' ' + formatReset(win)));
          windows.append(slot);
        }
        row.append(windows);
      }
      list.append(row);
    });
  }

  async function load(force) {
    if (!valid() || loading || saving) return;
    loading = true;
    status(force ? '正在刷新额度…' : '正在读取聚合账号…');
    try {
      const quota = force ? await api(base + '/rate-limits?refresh=1') : snapshot;
      if (!valid()) return;
      if (force && quota?.pool) onQuota(quota);
      const next = await api(base + '/pool' + (threadId ? '?thread=' + encodeURIComponent(threadId) : '')).catch(error => {
        if (error.status !== 404) throw error;
      });
      if (!valid()) return;
      if (!Array.isArray(next?.members)) {
        const data = quota?.pool ? quota : await api(base + '/rate-limits');
        if (!valid()) return;
        if (!Array.isArray(data?.pool)) throw Error('无法读取聚合账号，请刷新后重试。');
        view = null;
        members = data.pool;
        ids = members.map(m => m.id);
      } else {
        if (view && !stale && dirty() && view.revision !== next.revision) {
          stale = true;
          throw Error('账号顺序已在其他地方修改，请重新载入后再调整。');
        }
        const preserve = !stale && view && dirty();
        view = next;
        members = next.members;
        if (!preserve) ids = members.map(m => m.id);
      }
      stale = false;
      paint();
      loading = false;
      status(!view ? '更新电脑端 MORAI 后可在这里调整顺序。' : '');
    } catch (error) {
      loading = false;
      if (valid()) status(error.message);
    }
  }
  refresh.onclick = () => void load(!stale);
  single.onclick = defaults.onclick = event => {
    if (saving || loading || dirty()) return;
    globalOrder = event.currentTarget === defaults;
    paint();
    status();
  };
  auto.onclick = () => void saveChoice(null);
  reviewed.onclick = () => void saveChoice(null, true);
  async function saveChoice(target, review = false) {
    if (!valid() || !editable() || !scoped() || saving || loading || stale || busy()) return;
    saving = true;
    status('正在核对会话…');
    try {
      const last = view.scope.events?.at(-1);
      const result = await api('/api/configuration/' + agent + '/thread', {
        threadId, action: review ? 'review' : 'select', memberId: target?.id || '',
        revision: view.revision, threadRevision: view.scope.revision, at: last?.at, kind: last?.kind
      });
      if (!valid()) return;
      if (!result?.ok) throw Error('请更新电脑端后重试。');
      switched(target?.label, review ? 'review' : 'thread');
    } catch (error) {
      if (!valid()) return;
      saving = false;
      if (error.status === 409) stale = true;
      status(error.message);
    }
  }
  save.onclick = () => void saveOrder();
  async function saveOrder(target) {
    if (!valid() || saving || loading || stale || busy() || !editable()) return;
    if (target ? !canSwitch() || !target.available || !members.includes(target) || dirty() : !dirty()) return;
    const memberIds = target ? [target.id, ...ids.filter(id => id !== target.id)] : [...ids];
    saving = true;
    status('正在保存顺序…');
    try {
      const result = await api('/api/configuration/' + agent, {
        enabled: true, revision: view.revision, memberIds
      });
      const updated = result.pools[client];
      if (current()) saved(updated);
      if (!valid()) return;
      if (target) return switched(target.label);
      view = { ...updated, canEdit: true };
      members = view.members;
      ids = members.map(m => m.id);
      saving = false;
      paint();
      status(view.reorderExisting || client === 'codex'
        ? '顺序已保存，直接在当前会话发送下一条消息即可。' : '顺序已保存，无需重启 MORAI。');
    } catch (error) {
      if (!valid()) return;
      saving = false;
      if (error.status === 409) stale = true;
      status(error.message);
    }
  }
  paint();
  void load(false);
  return () => {
    if (!valid()) return;
    const account = sessionAccount(session());
    const idle = wasActive && !running();
    if (!idle && stateKey(account) === lastState) return;
    paint();
    if (idle && (view?.busy || view?.scope) && !stale) return void load(false);
    if (!loading && !saving && !stale) status();
  };
}
