import { sessionSyncRequest } from './copy-selection.js';
import { element } from './message.js';
import { iconButton } from './icons.js';
import { taskHistory } from './task-history.js';

const CLIENT_LABELS = { codex: 'Codex', kimi: 'Kimi Code', antigravity: 'Antigravity' };
const MAX_HISTORY = 40;

export function formatCopySize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(2) + ' MB';
  return (bytes / 1073741824).toFixed(2) + ' GB';
}

export function formatCopyDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return Math.max(1, Math.round(seconds)) + ' 秒';
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m < 60) return `${m} 分 ${s} 秒`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
}

export function copyTransportLabel(detail) {
  if (!detail) return '';
  if (detail.transport === 'local') return '本机跨客户端转移';
  if (detail.transport === 'lan') {
    let host = '';
    try { host = detail.endpoint ? ' · ' + new URL(detail.endpoint).hostname : ''; } catch { /* ignore */ }
    return '局域网加密直传' + host;
  }
  if (detail.transport === 'p2p') return '公网 WebRTC P2P';
  if (detail.transport === 'turn') return '公网 TURN 加速';
  if (detail.transport === 'relay') return '公网加密中继';
  return '直连加密传输';
}

function statusText(row) {
  const prefix = row.syncDirection === 'pull' ? '回传' : row.syncDirection === 'push' ? '同步' : '转移';
  if (row.status === 'running') return prefix + '中';
  if (row.status === 'done') return '已完成';
  if (row.status === 'cancelled') return '已取消';
  if (row.status === 'interrupted') return row.resume ? '待恢复' : '待核对';
  return prefix + '失败';
}

export function createCopyTaskManager({ getMachineId, getMachineName, indicator, onToast, onOpenCenter, onRetry, onSync }) {
  const events = new EventTarget();
  const history = taskHistory('morai:copy-tasks:', loadRowsForKey);
  const activeControllers = new Map(); // id -> { abort, connection, extraClose, row, key }
  const recovery = new WeakSet();
  // Reload in this tab may resume the controller. A different tab must never
  // automatically start sending batches on behalf of a live controller.
  let tabId;
  try {
    tabId = sessionStorage.getItem('morai:copy-tab') || crypto.randomUUID();
    sessionStorage.setItem('morai:copy-tab', tabId);
  } catch { /* manual recovery remains available without session storage */ }
  let seq = 0;

  // Keep only directory pairs, independently of message history. Reconnect
  // using the current paired computer list, never a stored relay credential.
  function syncDirectories(key) {
    try {
      const saved = JSON.parse(localStorage.getItem(key.replace('morai:copy-tasks:', 'morai:sync-dirs:')) || '[]');
      if (Array.isArray(saved)) return saved.filter(pair => pair?.local && pair?.target && pair?.remote);
    } catch { /* The paths can still be entered manually. */ }
    return [];
  }

  function rememberDirectories(key, rows) {
    const pairs = [];
    for (const row of rows) {
      if (!canSyncRow(row)) continue;
      const spec = row.retrySpec;
      const target = spec.destMachineId || spec.destHostId || spec.destOrigin;
      const remote = row.syncDirection === 'pull' ? spec.remoteDir : row.dest;
      if (target && remote) pairs.push({ local: row.sourceRoot, target, remote, at: row.updatedAt || 0 });
    }
    if (!pairs.length) return;
    const latest = new Map();
    for (const pair of [...syncDirectories(key), ...pairs].sort((a, b) => b.at - a.at)) {
      const id = JSON.stringify([pair.local, pair.target]);
      if (!latest.has(id)) latest.set(id, pair);
    }
    try {
      localStorage.setItem(key.replace('morai:copy-tasks:', 'morai:sync-dirs:'), JSON.stringify([...latest.values()].slice(0, 100)));
    } catch { /* Storage unavailable. */ }
  }

  function loadRowsForKey(key) {
    let rows = [];
    try { rows = JSON.parse(localStorage.getItem(key) || '[]').filter(row => row?.id); } catch {}
    for (const row of rows) {
      if (row.status !== 'running') continue;
      if (row.resume && tabId && row.tabId === tabId && row.retrySpec) recovery.add(row);
      row.status = 'interrupted';
      row.error = row.resume ? '页面已切换，点击继续可核对保存结果并恢复传输。'
        : '页面已切换，尚未确认接收结果，请重试核对。';
    }
    rememberDirectories(key, rows);
    return rows;
  }

  function loadRows(taskId, machineId) {
    if (machineId) return history.get(machineId);
    if (taskId) {
      const owner = history.all().find(g => g.rows.some(row => row.id === taskId));
      if (owner) return owner;
    }
    return history.get(getMachineId?.() || '');
  }

  function recover() {
    const { rows } = loadRows();
    for (const row of [...rows]) {
      if (!recovery.delete(row) || activeControllers.has(row.id)) continue;
      Promise.resolve(onRetry?.(row, { automatic: true })).catch(() => {});
    }
  }

  function combinedRows() {
    return history.all().flatMap(g => g.rows);
  }

  function persist(key, rows) {
    try {
      const serializable = rows.slice(0, MAX_HISTORY).map(({ _onUpdate, ...rest }) => {
        // The host profile is refreshed on retry. Never copy access tokens or
        // the receiver's LAN descriptor into the transfer history.
        if (rest.retrySpec) {
          rest.retrySpec = { ...rest.retrySpec };
          delete rest.retrySpec.destAccount;
        }
        return rest;
      });
      if (!serializable.length) return localStorage.removeItem(key);
      try {
        localStorage.setItem(key, JSON.stringify(serializable));
      } catch (error) {
        if (error.name !== 'QuotaExceededError') throw error;
        // A large sync can select tens of thousands of paths. Never replace an
        // interrupted selection with "all" if the browser cannot retain it.
        for (const row of serializable) {
          if (!row.retrySpec?.selection?.selectedPaths) continue;
          if (row.status === 'done') row.retrySpec = { ...row.retrySpec, selection: undefined };
          else {
            row.retrySpec = null;
            row.selectionUnavailable = true;
          }
        }
        localStorage.setItem(key, JSON.stringify(serializable));
      }
    } catch { /* ignore quota errors */ }
  }

  function emitChange(detail = {}) {
    refreshIndicator();
    events.dispatchEvent(new CustomEvent('change', { detail }));
  }

  function activeRows() {
    return [...activeControllers.values()].map(c => c.row);
  }

  function refreshIndicator() {
    if (!indicator) return;
    const running = activeRows();
    indicator.hidden = !running.length;
    if (!running.length) return;
    const total = running.reduce((sum, item) => sum + (item.totalBytes || 0), 0);
    const loaded = running.reduce((sum, item) => sum + Math.min(item.bytes || 0, item.totalBytes || 0), 0);
    const indeterminate = total <= 0 || running.every(item => (item.bytes || 0) === 0);
    const percent = !indeterminate && total > 0 ? Math.min(100, Math.floor((loaded * 100) / total)) : null;
    const arc = indicator.querySelector('.usage-value');
    if (arc) {
      arc.toggleAttribute('hidden', false);
      arc.setAttribute('stroke-dasharray', indeterminate ? '28 72' : (percent ?? 0) + ' 100');
    }
    indicator.toggleAttribute('data-indeterminate', indeterminate);
    const first = running[0];
    const speed = first?.speedBps > 0 ? ' · ' + formatCopySize(first.speedBps) + '/s' : '';
    const verb = first?.syncDirection === 'pull' ? '增量回传中' : first?.syncDirection === 'push' ? '增量同步中' : '项目/会话转移中';
    const title = `${verb}（${running.length} 项）` + (percent === null ? '' : ' · ' + percent + '%') + speed;
    indicator.title = title;
    indicator.setAttribute('aria-label', title);
  }

  indicator?.addEventListener('click', () => onOpenCenter?.('transfers'));

  function startTask({
    existing,
    ownerId,
    title,
    targetMachine,
    sourceClient,
    targetClient,
    sourceRoot = '',
    withFiles,
    syncDirection = '',
    unchangedFiles = 0,
    unchangedBytes = 0,
    totalBytes = 0,
    totalFiles = 0,
    totalThreads = 0,
    initialTransport = 'lan',
    retrySpec = null,
    connection,
    extraClose = null,
    run,
    onUpdate
  }) {
    const { key, rows, id: machineId } = loadRows(existing?.id || ownerId, retrySpec?.sourceMachineId);
    const index = existing ? rows.findIndex(r => r.id === existing.id) : -1;
    const id = index >= 0 ? existing.id : 'copy-' + Date.now() + '-' + (++seq);
    if (activeControllers.has(id)) throw new Error('该任务正在传输中。');
    const abort = new AbortController();
    const row = {
      id,
      tabId,
      source: getMachineName?.(machineId, retrySpec?.sourceHostId) || existing?.source,
      resume: existing?.resume || null,
      title: title || '项目与会话',
      targetMachine: targetMachine || '',
      sourceClient: sourceClient || '',
      targetClient: targetClient || sourceClient || '',
      sourceRoot: sourceRoot || '',
      withFiles: Boolean(withFiles),
      syncDirection: syncDirection || '',
      unchangedFiles,
      unchangedBytes,
      status: 'running',
      phase: 'starting',
      transport: initialTransport,
      endpoint: '',
      bytes: existing?.resume ? existing.bytes || 0 : 0,
      totalBytes,
      files: existing?.resume ? existing.files || 0 : 0,
      totalFiles,
      totalThreads,
      speedBps: 0,
      etaSeconds: null,
      wireBytes: 0,
      resumedFiles: 0,
      currentFile: '正在与目标电脑协商传输通道…',
      fallbackReason: '',
      dest: '',
      label: '',
      sessionCount: 0,
      error: '',
      retrySpec: retrySpec ? { ...retrySpec, sourceMachineId: machineId } : null,
      time: existing?.time || Date.now(),
      updatedAt: Date.now(),
      _onUpdate: onUpdate
    };
    if (index >= 0) rows.splice(index, 1);
    rows.unshift(row);
    if (rows.length > MAX_HISTORY) {
      const idx = rows.findLastIndex(item => item.status !== 'running');
      if (idx >= 0) rows.splice(idx, 1);
    }
    activeControllers.set(id, { abort, connection, extraClose, row, key });
    persist(key, rows);
    emitChange({ type: 'start', task: row });

    let lastSaved = 0;
    const promise = (async () => {
      try {
        const result = await run((bytes, detail = {}) => {
          row.bytes = Number.isFinite(bytes) ? bytes : row.bytes;
          if (detail.totalBytes != null) row.totalBytes = detail.totalBytes;
          if (detail.files != null) row.files = detail.files;
          if (detail.totalFiles != null) row.totalFiles = detail.totalFiles;
          if (detail.totalThreads != null) row.totalThreads = detail.totalThreads;
          if (detail.sourceRoot) row.sourceRoot = detail.sourceRoot;
          if (detail.withFiles != null) row.withFiles = Boolean(detail.withFiles);
          if (detail.unchangedFiles != null) row.unchangedFiles = detail.unchangedFiles;
          if (detail.unchangedBytes != null) row.unchangedBytes = detail.unchangedBytes;
          if (detail.speedBps != null) row.speedBps = detail.speedBps;
          if (detail.etaSeconds !== undefined) row.etaSeconds = detail.etaSeconds;
          if (detail.transport) row.transport = detail.transport;
          if (detail.endpoint) row.endpoint = detail.endpoint;
          if (detail.wireBytes != null) row.wireBytes = detail.wireBytes;
          if (detail.resumedFiles != null) row.resumedFiles = detail.resumedFiles;
          if (detail.currentFile !== undefined) row.currentFile = detail.currentFile;
          if (detail.fallbackReason !== undefined) row.fallbackReason = detail.fallbackReason;
          if (detail.phase) row.phase = detail.phase;
          row.updatedAt = Date.now();
          if (detail.resume !== undefined) row.resume = detail.resume;
          if (detail.resume !== undefined || row.resume && row.updatedAt - lastSaved > 2000) {
            persist(key, rows);
            lastSaved = row.updatedAt;
          }
          row._onUpdate?.(row);
          emitChange({ type: 'progress', task: row });
        }, abort.signal);

        row.status = 'done';
        row.phase = 'done';
        row.resume = null;
        row.recovered = Boolean(result.recovered || result.verified);
        row.targetAgent = result.agent || row.retrySpec?.targetAgent;
        row.bytes = row.totalBytes || row.bytes;
        row.files = row.totalFiles || row.files;
        row.etaSeconds = 0;
        row.dest = result.dest || row.dest || '';
        row.label = result.label || '';
        row.warning = result.warning || '';
        row.sessionCount = result.ids?.length ?? row.totalThreads;
        if (result.transport) row.transport = result.transport;
        if (result.endpoint) row.endpoint = result.endpoint;
        if (result.wireBytes != null) row.wireBytes = result.wireBytes;
        row.currentFile = result?.noChanges ? '所选范围无需同步' : '校验通过，已保存';
        row.updatedAt = Date.now();
        rememberDirectories(key, [row]);
        persist(key, rows);
        row._onUpdate?.(row, result);
        emitChange({ type: 'done', task: row, result });

        const channelText = copyTransportLabel(row);
        const actionTitle = row.retrySpec?.kind === 'sessions' ? '会话同步完成' : row.syncDirection === 'pull'
          ? '增量回传完成'
          : row.syncDirection === 'push'
            ? '增量同步完成'
            : '转移完成';
        const targetHint = row.label ? `在「管理客户端」选择「${row.label}」` : '';
        const summaryPart = row.syncDirection
          ? `${row.totalFiles} 个变更文件 (${formatCopySize(row.totalBytes)})` + (row.unchangedFiles ? ` · 跳过 ${row.unchangedFiles} 个未变` : '')
          : `${row.sessionCount} 条会话` + (row.withFiles ? ` · ${row.totalFiles} 个文件 (${formatCopySize(row.totalBytes)})` : '');
        onToast?.({
          kind: 'success',
          title: `${actionTitle} · ${row.title}`,
          detail: [row.warning || summaryPart, channelText, row.dest || targetHint].filter(Boolean).join(' · '),
          actionLabel: '消息中心',
          onAction: () => onOpenCenter?.('transfers')
        });
        return result;
      } catch (error) {
        const cancelled = abort.signal.aborted || (!row.resume && error?.name === 'AbortError');
        if (cancelled) row.resume = null;
        row.status = cancelled ? 'cancelled' : row.resume ? 'interrupted' : 'error';
        row.phase = row.status;
        row.error = cancelled ? '已取消传输。' : (error?.message || '转移失败。');
        row.updatedAt = Date.now();
        persist(key, rows);
        row._onUpdate?.(row, null, error);
        emitChange({ type: row.status, task: row, error });
        if (!cancelled) {
          const failTitle = row.resume ? '传输待恢复' : row.syncDirection === 'pull'
            ? '增量回传失败'
            : row.syncDirection === 'push'
              ? '增量同步失败'
              : '转移失败';
          onToast?.({
            kind: 'error',
            title: `${failTitle} · ${row.title}`,
            detail: row.error,
            actionLabel: '查看 / 重试',
            onAction: () => onOpenCenter?.('transfers')
          });
        }
        throw error;
      } finally {
        const ctrl = activeControllers.get(id);
        activeControllers.delete(id);
        try { ctrl?.connection?.close?.(); } catch { /* ignore */ }
        try { ctrl?.extraClose?.(); } catch { /* ignore */ }
        refreshIndicator();
      }
    })();

    return {
      id,
      task: row,
      promise,
      cancel: () => cancelTask(id),
      detachUi: () => { row._onUpdate = null; }
    };
  }

  function cancelTask(id) {
    const ctrl = activeControllers.get(id);
    if (!ctrl) return false;
    ctrl.abort.abort();
    return true;
  }

  function removeTask(id, machineId) {
    const { key, rows } = loadRows(id, machineId);
    const idx = rows.findIndex(r => r.id === id && r.status !== 'running');
    if (idx < 0) return false;
    rows.splice(idx, 1);
    persist(key, rows);
    emitChange({ type: 'remove' });
    return true;
  }

  function clearFinished() {
    let changed = false;
    for (const { key, rows } of history.all()) {
      const keep = rows.filter(r => r.status === 'running' || r.status === 'interrupted');
      if (keep.length === rows.length) continue;
      rows.splice(0, rows.length, ...keep);
      persist(key, rows);
      changed = true;
    }
    if (!changed) return false;
    emitChange({ type: 'clear' });
    return true;
  }

  function canSyncRow(row) {
    return row.status === 'done'
      && row.withFiles
      && Boolean(row.sourceRoot)
      && Boolean(row.dest)
      && Boolean(row.retrySpec)
      && !row.retrySpec.destLocal;
  }

  function renderTaskCard(row, { compact = false, group } = {}) {
    function canUseSource() {
      if (!group || group.id === getMachineId?.()) return true;
      if (row.retrySpec?.sourceHostId && window.__moraiRelay?.active && window.__moraiRelay.openCopy) return true;
      onToast?.({ kind: 'error', title: '请先切换到「' + group.name + '」', detail: '此记录缺少跨电脑连接信息。' });
      return false;
    }
    const card = element('div', '', 'copy-task-card');
    card.dataset.status = row.status;

    const head = element('div', '', 'copy-task-head');
    const titleWrap = element('div', '', 'copy-task-title');
    const dirPrefix = row.retrySpec?.kind === 'sessions' ? '[会话同步] ' :
      row.syncDirection === 'pull' ? '[回传] ' : row.syncDirection === 'push' ? '[同步] ' : '';
    const name = element('strong', dirPrefix + row.title);
    const routeParts = [];
    if (compact && row.source) routeParts.push(row.source);
    if (row.targetMachine) {
      routeParts.push((row.syncDirection === 'pull' ? '← ' : '→ ') + row.targetMachine);
    }
    if (!row.syncDirection && row.sourceClient && row.targetClient && row.sourceClient !== row.targetClient) {
      routeParts.push(`${CLIENT_LABELS[row.sourceClient] || row.sourceClient} → ${CLIENT_LABELS[row.targetClient] || row.targetClient}`);
    }
    const sub = element('small', [routeParts.join(' · '), copyTransportLabel(row)].filter(Boolean).join(' · '));
    titleWrap.append(name, sub);

    const badge = element('span', statusText(row), 'activity-status copy-task-badge');
    head.append(titleWrap, badge);

    if (row.status === 'running') {
      const stopBtn = element('button', '取消', 'action-button copy-task-cancel');
      stopBtn.type = 'button';
      stopBtn.onclick = () => cancelTask(row.id);
      head.append(stopBtn);
    } else if (!compact) {
      if (row.status !== 'done' && row.retrySpec && onRetry) {
        const retryLabel = row.resume ? '继续' : '重试';
        const retryBtn = element('button', retryLabel, 'action-button copy-task-action');
        retryBtn.type = 'button';
        retryBtn.onclick = () => {
          if (retryBtn.disabled || !canUseSource()) return;
          retryBtn.disabled = true;
          retryBtn.textContent = '启动中…';
          Promise.resolve(onRetry(row)).catch(err => {
            onToast?.({
              kind: 'error',
              title: `重试失败 · ${row.title}`,
              detail: err?.message || '无法发起重试，请重新发起复制。'
            });
          }).finally(() => {
            retryBtn.disabled = false;
            retryBtn.textContent = retryLabel;
          });
        };
        head.append(retryBtn);
      }
      const del = iconButton('trash', '删除记录 · ' + row.title);
      del.classList.add('download-history-delete');
      del.onclick = () => removeTask(row.id, group?.id);
      head.append(del);
    }

    card.append(head);
    if (!compact && row.status === 'done') {
      const actions = element('div', '', 'copy-task-head');
      const request = sessionSyncRequest(row);
      if (request && onRetry) {
        const button = element('button', '同步会话', 'action-button primary copy-task-action');
        button.type = 'button';
        button.onclick = () => {
          if (!canUseSource()) return;
          if (!window.confirm('将原选中的 ' + request.totalThreads + ' 条会话单向同步到 ' +
              [row.targetMachine, row.label, row.dest].filter(Boolean).join(' · ') +
              '？\n只更新已匹配的副本，跳过已续聊或有冲突的会话。不会新增会话或修改项目文件。')) return;
          button.disabled = true;
          Promise.resolve(onRetry(request)).catch(error => onToast?.({ kind: 'error', title: '无法同步会话',
            detail: error.message })).finally(() => { button.disabled = false; });
        };
        actions.append(button);
      }
      if (canSyncRow(row) && onSync) {
        const syncBtn = element('button', '同步文件', 'action-button copy-task-action');
        syncBtn.type = 'button';
        syncBtn.onclick = () => { if (canUseSource()) onSync({ ...row, source: group?.name || row.source }); };
        actions.append(syncBtn);
      }
      if (actions.childElementCount) card.append(actions);
    }

    if (row.status === 'running') {
      const total = row.totalBytes || 0;
      const pct = total > 0 ? Math.min(100, Math.round((row.bytes / total) * 100)) : null;
      const meter = element('div', '', 'copy-task-meter');
      const track = element('div', '', 'copy-task-track');
      const fill = element('div', '', 'copy-task-fill');
      if (pct === null) {
        track.dataset.indeterminate = 'true';
        fill.style.width = '35%';
      } else {
        fill.style.width = pct + '%';
      }
      track.append(fill);
      meter.append(track);

      const metaParts = [];
      if (pct !== null) metaParts.push(pct + '%');
      if (total > 0) metaParts.push(`${formatCopySize(row.bytes)} / ${formatCopySize(total)}`);
      if (row.totalFiles > 0) metaParts.push(`${row.files || 0} / ${row.totalFiles} 文件`);
      if (row.speedBps > 0) metaParts.push(formatCopySize(row.speedBps) + '/s');
      if (row.etaSeconds != null && row.etaSeconds > 0) metaParts.push('约剩 ' + formatCopyDuration(row.etaSeconds));
      const infoLine = element('div', metaParts.join(' · '), 'subtext copy-task-meta');
      meter.append(infoLine);
      if (row.currentFile && !compact) {
        meter.append(element('div', row.currentFile, 'subtext copy-task-file'));
      }
      card.append(meter);
    } else if (row.status === 'done') {
      const detailParts = [new Date(row.time).toLocaleString()];
      if (row.recovered) detailParts.push('已核对接收结果');
      if (row.syncDirection) {
        detailParts.push(`${row.totalFiles || 0} 个变更文件 (${formatCopySize(row.totalBytes)})`);
        if (row.unchangedFiles > 0) detailParts.push(`跳过 ${row.unchangedFiles} 个未变`);
      } else {
        detailParts.push(`${row.sessionCount ?? row.totalThreads ?? 0} 条会话`);
        if (row.withFiles) detailParts.push(`${row.totalFiles || 0} 文件 (${formatCopySize(row.totalBytes)})`);
      }
      if (row.wireBytes > 0 && row.totalBytes > 65536 && row.wireBytes < row.totalBytes * 0.92) {
        detailParts.push(`压缩省 ${Math.round((1 - row.wireBytes / row.totalBytes) * 100)}%`);
      }
      card.append(element('div', detailParts.join(' · '), 'subtext copy-task-meta'));
      if (row.dest) card.append(element('div', row.dest, 'subtext copy-task-file'));
      if (row.label) card.append(element('div', `在目标电脑「管理客户端」勾选「${row.label}」查看`, 'subtext copy-task-meta'));
      if (row.warning) card.append(element('div', row.warning, 'subtext copy-task-meta'));
    } else {
      card.append(element('div', `${new Date(row.time).toLocaleString()} · ${row.error || statusText(row)}`, 'subtext copy-task-meta'));
      if (row.selectionUnavailable) card.append(element('div', '浏览器未能保存选择范围，请从已完成的项目重新比对。', 'subtext copy-task-meta'));
    }

    return card;
  }

  function renderPanel(container) {
    const groups = history.groups(getMachineId?.(), getMachineName);
    const rows = groups.flatMap(g => g.rows);
    const header = element('div', '', 'setting-row download-history-header');
    const runningCount = rows.filter(r => r.status === 'running').length;
    const countText = runningCount
      ? `进行中 ${runningCount} 项 · 共 ${rows.length} 条记录`
      : `共 ${rows.length} 条转移 / 同步记录`;
    const count = element('span', countText, 'subtext');
    const clear = element('button', '清空已完成', 'action-button');
    clear.type = 'button';
    clear.disabled = !rows.some(r => r.status !== 'running' && r.status !== 'interrupted');
    clear.onclick = () => {
      if (groups.length > 1 && !window.confirm('清空所有电脑已结束的转移和同步记录？进行中和待恢复的任务会保留。')) return;
      clearFinished();
    };
    header.append(count, clear);

    const list = element('div', '', 'copy-task-list');
    if (!rows.length) {
      list.append(element('p', '暂无项目或会话转移记录。在会话或工作区菜单中点击「复制会话/工作区到另一台电脑」即可发起。', 'subtext'));
    } else {
      for (const group of groups) {
        const section = history.section(group);
        for (const row of group.rows) section.append(renderTaskCard(row, { group }));
        list.append(section);
      }
    }
    container.replaceChildren(header, list);
  }

  return {
    startTask,
    recover,
    cancelTask,
    removeTask,
    clearFinished,
    syncDirectories(root) {
      const { key } = loadRows();
      return syncDirectories(key).filter(pair => pair.local === root);
    },
    refresh: refreshIndicator,
    getRows: () => combinedRows(),
    activeCount: () => activeRows().length,
    renderTaskCard,
    renderPanel,
    onChange(listener) {
      events.addEventListener('change', listener);
      return () => events.removeEventListener('change', listener);
    }
  };
}
