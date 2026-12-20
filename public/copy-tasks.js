import { element } from './message.js';
import { iconButton } from './icons.js';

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

function statusText(status) {
  if (status === 'running') return '转移中';
  if (status === 'done') return '已完成';
  if (status === 'cancelled') return '已取消';
  if (status === 'interrupted') return '已中断';
  return '转移失败';
}

export function createCopyTaskManager({ getMachineId, indicator, onToast, onOpenCenter }) {
  const events = new EventTarget();
  const byMachine = new Map();
  const activeControllers = new Map(); // id -> { abort, connection }
  let seq = 0;

  function storageKey() {
    return 'morai:copy-tasks:' + (getMachineId?.() || '');
  }

  function loadRows() {
    const key = storageKey();
    if (!byMachine.has(key)) {
      let rows = [];
      try {
        rows = JSON.parse(localStorage.getItem(key) || '[]').map(row =>
          row.status === 'running' ? { ...row, status: 'interrupted', error: '页面刷新前传输未完成' } : row
        );
      } catch { rows = []; }
      byMachine.set(key, rows);
    }
    return { key, rows: byMachine.get(key) };
  }

  function persist(key, rows) {
    try {
      const serializable = rows.slice(0, MAX_HISTORY).map(({ _onUpdate, ...rest }) => rest);
      if (serializable.length) localStorage.setItem(key, JSON.stringify(serializable));
      else localStorage.removeItem(key);
    } catch { /* ignore quota errors */ }
  }

  function emitChange(detail = {}) {
    refreshIndicator();
    events.dispatchEvent(new CustomEvent('change', { detail }));
  }

  function activeRows() {
    return loadRows().rows.filter(r => r.status === 'running');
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
    const title = '项目/会话转移中（' + running.length + ' 项）' + (percent === null ? '' : ' · ' + percent + '%') + speed;
    indicator.title = title;
    indicator.setAttribute('aria-label', title);
  }

  indicator?.addEventListener('click', () => onOpenCenter?.('transfers'));

  function startTask({
    title,
    targetMachine,
    sourceClient,
    targetClient,
    withFiles,
    totalBytes = 0,
    totalFiles = 0,
    totalThreads = 0,
    initialTransport = 'lan',
    connection,
    run,
    onUpdate
  }) {
    const { key, rows } = loadRows();
    const id = 'copy-' + Date.now() + '-' + (++seq);
    const abort = new AbortController();
    const row = {
      id,
      title: title || '项目与会话',
      targetMachine: targetMachine || '',
      sourceClient: sourceClient || '',
      targetClient: targetClient || sourceClient || '',
      withFiles: Boolean(withFiles),
      status: 'running',
      phase: 'starting',
      transport: initialTransport,
      endpoint: '',
      bytes: 0,
      totalBytes,
      files: 0,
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
      time: Date.now(),
      updatedAt: Date.now(),
      _onUpdate: onUpdate
    };
    rows.unshift(row);
    if (rows.length > MAX_HISTORY) {
      const idx = rows.findLastIndex(item => item.status !== 'running');
      if (idx >= 0) rows.splice(idx, 1);
    }
    activeControllers.set(id, { abort, connection });
    persist(key, rows);
    emitChange({ type: 'start', task: row });

    const promise = (async () => {
      try {
        const result = await run((bytes, detail = {}) => {
          row.bytes = Number.isFinite(bytes) ? bytes : row.bytes;
          if (detail.totalBytes != null) row.totalBytes = detail.totalBytes;
          if (detail.files != null) row.files = detail.files;
          if (detail.totalFiles != null) row.totalFiles = detail.totalFiles;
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
          row._onUpdate?.(row);
          emitChange({ type: 'progress', task: row });
        }, abort.signal);

        row.status = 'done';
        row.phase = 'done';
        row.bytes = row.totalBytes || row.bytes;
        row.files = row.totalFiles || row.files;
        row.etaSeconds = 0;
        row.dest = result.dest || '';
        row.label = result.label || '';
        row.sessionCount = result.ids?.length ?? row.totalThreads;
        if (result.transport) row.transport = result.transport;
        if (result.endpoint) row.endpoint = result.endpoint;
        if (result.wireBytes != null) row.wireBytes = result.wireBytes;
        row.currentFile = '校验通过，已保存';
        row.updatedAt = Date.now();
        persist(key, rows);
        row._onUpdate?.(row, result);
        emitChange({ type: 'done', task: row, result });

        const channelText = copyTransportLabel(row);
        const targetHint = row.label ? `在「管理客户端」选择「${row.label}」` : '';
        onToast?.({
          kind: 'success',
          title: `转移完成 · ${row.title}`,
          detail: [
            `${row.sessionCount} 条会话` + (row.withFiles ? ` · ${row.totalFiles} 个文件 (${formatCopySize(row.totalBytes)})` : ''),
            channelText,
            row.dest || targetHint
          ].filter(Boolean).join(' · '),
          actionLabel: '消息中心',
          onAction: () => onOpenCenter?.('transfers')
        });
        return result;
      } catch (error) {
        const cancelled = abort.signal.aborted || error?.name === 'AbortError';
        row.status = cancelled ? 'cancelled' : 'error';
        row.phase = row.status;
        row.error = cancelled ? '已取消传输。' : (error?.message || '转移失败。');
        row.updatedAt = Date.now();
        persist(key, rows);
        row._onUpdate?.(row, null, error);
        emitChange({ type: row.status, task: row, error });
        if (!cancelled) {
          onToast?.({
            kind: 'error',
            title: `转移失败 · ${row.title}`,
            detail: row.error,
            actionLabel: '查看详情',
            onAction: () => onOpenCenter?.('transfers')
          });
        }
        throw error;
      } finally {
        const ctrl = activeControllers.get(id);
        activeControllers.delete(id);
        try { ctrl?.connection?.close?.(); } catch { /* ignore */ }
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

  function removeTask(id) {
    const { key, rows } = loadRows();
    const idx = rows.findIndex(r => r.id === id && r.status !== 'running');
    if (idx < 0) return false;
    rows.splice(idx, 1);
    persist(key, rows);
    emitChange({ type: 'remove' });
    return true;
  }

  function clearFinished() {
    const { key, rows } = loadRows();
    const keep = rows.filter(r => r.status === 'running');
    if (keep.length === rows.length) return false;
    rows.splice(0, rows.length, ...keep);
    persist(key, rows);
    emitChange({ type: 'clear' });
    return true;
  }

  function renderTaskCard(row, { compact = false } = {}) {
    const card = element('div', '', 'copy-task-card');
    card.dataset.status = row.status;

    const head = element('div', '', 'copy-task-head');
    const titleWrap = element('div', '', 'copy-task-title');
    const name = element('strong', row.title);
    const routeParts = [];
    if (row.targetMachine) routeParts.push('→ ' + row.targetMachine);
    if (row.sourceClient && row.targetClient && row.sourceClient !== row.targetClient) {
      routeParts.push(`${CLIENT_LABELS[row.sourceClient] || row.sourceClient} → ${CLIENT_LABELS[row.targetClient] || row.targetClient}`);
    }
    const sub = element('small', [routeParts.join(' · '), copyTransportLabel(row)].filter(Boolean).join(' · '));
    titleWrap.append(name, sub);

    const badge = element('span', statusText(row.status), 'activity-status copy-task-badge');
    head.append(titleWrap, badge);

    if (row.status === 'running') {
      const stopBtn = element('button', '取消', 'action-button copy-task-cancel');
      stopBtn.type = 'button';
      stopBtn.onclick = () => cancelTask(row.id);
      head.append(stopBtn);
    } else if (!compact) {
      const del = iconButton('trash', '删除记录 · ' + row.title);
      del.classList.add('download-history-delete');
      del.onclick = () => removeTask(row.id);
      head.append(del);
    }

    card.append(head);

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
      const detailParts = [
        new Date(row.time).toLocaleString(),
        `${row.sessionCount || row.totalThreads || 0} 条会话`
      ];
      if (row.withFiles) detailParts.push(`${row.totalFiles || 0} 文件 (${formatCopySize(row.totalBytes)})`);
      if (row.wireBytes > 0 && row.totalBytes > 65536 && row.wireBytes < row.totalBytes * 0.92) {
        detailParts.push(`压缩省 ${Math.round((1 - row.wireBytes / row.totalBytes) * 100)}%`);
      }
      card.append(element('div', detailParts.join(' · '), 'subtext copy-task-meta'));
      if (row.dest) card.append(element('div', row.dest, 'subtext copy-task-file'));
      if (row.label) card.append(element('div', `在目标电脑「管理客户端」勾选「${row.label}」查看`, 'subtext copy-task-meta'));
    } else {
      card.append(element('div', `${new Date(row.time).toLocaleString()} · ${row.error || statusText(row.status)}`, 'subtext copy-task-meta'));
    }

    return card;
  }

  function renderPanel(container) {
    const { rows } = loadRows();
    const header = element('div', '', 'setting-row download-history-header');
    const runningCount = rows.filter(r => r.status === 'running').length;
    const countText = runningCount
      ? `进行中 ${runningCount} 项 · 共 ${rows.length} 条记录`
      : `共 ${rows.length} 条转移记录`;
    const count = element('span', countText, 'subtext');
    const clear = element('button', '清空已完成', 'action-button');
    clear.type = 'button';
    clear.disabled = !rows.some(r => r.status !== 'running');
    clear.onclick = () => clearFinished();
    header.append(count, clear);

    const list = element('div', '', 'copy-task-list');
    if (!rows.length) {
      list.append(element('p', '暂无项目或会话转移记录。在会话或工作区菜单中点击「复制会话/工作区到另一台电脑」即可发起。', 'subtext'));
    } else {
      for (const row of rows) list.append(renderTaskCard(row));
    }
    container.replaceChildren(header, list);
  }

  return {
    startTask,
    cancelTask,
    removeTask,
    clearFinished,
    refresh: refreshIndicator,
    getRows: () => loadRows().rows,
    activeCount: () => activeRows().length,
    renderTaskCard,
    renderPanel,
    onChange(listener) {
      events.addEventListener('change', listener);
      return () => events.removeEventListener('change', listener);
    }
  };
}
