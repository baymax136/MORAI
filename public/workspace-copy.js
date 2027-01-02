import { createCopySelection, createSyncSelection, syncRequestSelection } from './copy-selection.js';

const CLIENT_LABELS = { codex: 'Codex', kimi: 'Kimi Code', antigravity: 'Antigravity' };

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(2) + ' MB';
  return (bytes / 1073741824).toFixed(2) + ' GB';
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return Math.max(1, Math.round(seconds)) + ' 秒';
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m < 60) return `${m} 分 ${s} 秒`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
}

function transportLabel(detail) {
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

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function directConnection(origin) {
  const url = new URL('/copy-receiver.html', origin);
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  url.hash = new URLSearchParams({ source: location.origin, token }).toString();
  const popup = window.open(url, '_blank');
  if (!popup) throw new Error('请允许打开目标电脑的接收窗口。');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener('message', ready);
      reject(new Error('未收到确认，请检查目标电脑是否已配对并升级。'));
    }, 90000);
    function ready(event) {
      if (event.origin !== url.origin || event.source !== popup || event.data?.type !== 'morai-copy' ||
          event.data.token !== token || !event.ports[0]) return;
      clearTimeout(timer);
      window.removeEventListener('message', ready);
      const port = event.ports[0];
      const pending = new Map();
      let sequence = 0;
      port.onmessage = ({ data }) => {
        const row = pending.get(data.id);
        if (!row) return;
        clearTimeout(row.timer);
        pending.delete(data.id);
        if (data.error) row.reject(Object.assign(new Error(data.error), { status: data.status }));
        else row.resolve(data.result);
      };
      resolve({
        transportKind: () => 'direct',
        call(action, body) {
          return new Promise((resolve, reject) => {
            const id = ++sequence;
            const timer = setTimeout(() => {
              pending.delete(id);
              reject(new Error('目标电脑响应超时。'));
            }, 120000);
            pending.set(id, { resolve, reject, timer });
            port.postMessage({ action, body, id });
          });
        },
        close() {
          port.postMessage({ action: 'close' });
          port.close();
          if (!popup.closed) popup.close();
          for (const row of pending.values()) { clearTimeout(row.timer); row.reject(new Error('连接已关闭。')); }
          pending.clear();
        }
      });
    }
    window.addEventListener('message', ready);
  });
}

function completedResult(state) {
  return state?.phase === 'done' && state.result?.ok && state.result.dest ? state.result : null;
}

function recoveredResult(result, transport) {
  return { ...result, transport: result.transport || transport, recovered: true };
}

export async function transferParts(source, target, meta, options, progress, signal) {
  if (meta.choices) throw new Error('请先确认传输范围。');
  const { resume, retryExisting, ...beginOptions } = options;
  let receiver;
  let completed = false;
  let lanPushed = false;
  let nextRead = null;
  let ticket;
  let retain = false;
  const receiverStatus = () => target?.call('reconnect', { id: receiver.id, peerId: meta.id }).catch(() => null);
  try {
    try {
      receiver = resume ? { id: resume.receiverId, resumeVersion: 1 } : await target.call('begin', { meta, ...beginOptions });
    } catch (error) {
      if (!retryExisting || meta.resumeVersion !== 1 || !meta.withFiles || !meta.threads || meta.sync ||
          !error?.message?.includes('目标已存在')) throw error;
      // Old browser records have no paired job IDs. Never infer success from
      // a matching name and never turn a create request into an overwrite.
      progress?.(0, { phase: 'checking', currentFile: '正在核对已有项目文件和已接收会话，不会覆盖目标目录…' });
      const proof = await source('verify', { id: meta.id });
      signal.throwIfAborted();
      return await target.call('verify', { meta, proof, ...beginOptions, ...retryExisting });
    }
    const paired = meta.resumeVersion === 1 && receiver.resumeVersion === 1;
    const checkpoint = mode => {
      if (!paired) return;
      ticket = { sourceId: meta.id, receiverId: receiver.id, mode };
      progress?.(resume?.bytes || 0, { resume: ticket, phase: 'connecting' });
    };
    const allowLan = resume ? resume.mode === 'lan' : Boolean(receiver?.lan?.urls?.length || (receiver?.lan && options.manualAddress))
      && options.transport !== 'relay' && options.sameMachine !== true;

    if (allowLan) {
      checkpoint('lan');
      progress?.(resume?.bytes || 0, {
        phase: resume ? 'reconnecting' : 'probing',
        transport: 'lan',
        bytes: resume?.bytes || 0,
        totalBytes: meta.bytes || 0,
        files: resume?.files || 0,
        totalFiles: meta.files || 0,
        currentFile: resume ? '正在恢复局域网直传进度…' : '正在探测局域网加密直连…'
      });
      signal.throwIfAborted();
      const pushed = resume ? { ok: true } : await source('push', {
        id: meta.id,
        lan: receiver.lan,
        transport: options.transport || 'auto',
        manualAddress: options.manualAddress || ''
      }).catch(error => {
        // A lost push response may mean the hosts are already transferring.
        if (paired || options.transport === 'lan' || error?.status === 404 || error?.status === 409) throw error;
        return { ok: false, fallback: 'relay', reason: error.message };
      });

      if (pushed?.ok) {
        lanPushed = true;
        let lastProgress = {
          phase: 'transferring',
          transport: 'lan',
          endpoint: pushed.endpoint || '',
          bytes: 0,
          totalBytes: meta.bytes || 0,
          files: 0,
          totalFiles: meta.files || 0
        };
        let pollErrors = 0;
        let checkedAttempt = 0;
        const maxPollErrors = 20;
        while (true) {
          signal.throwIfAborted();
          let st = null;
          try {
            st = await source('status', { id: meta.id });
            pollErrors = 0;
          } catch (pollErr) {
            if (signal.aborted) throw pollErr;
            // Fatal business errors (404/409: job no longer exists on source) -> check target before failing
            const terminal = pollErr?.status === 404 || pollErr?.status === 409;
            pollErrors++;
            // Check target receiver status in case transfer already completed or is still actively receiving
            const targetSt = paired ? await receiverStatus() : await target.call('status', { id: receiver.id }).catch(() => null);
            if (targetSt?.phase === 'done' && targetSt.result?.ok && targetSt.result?.dest) {
              completed = true;
              return { ...targetSt.result, transport: 'lan', endpoint: pushed.endpoint || lastProgress.endpoint };
            }
            if (targetSt?.progress) {
              lastProgress = {
                ...lastProgress,
                bytes: targetSt.progress.bytes ?? lastProgress.bytes,
                files: targetSt.progress.fileCount ?? lastProgress.files,
                currentFile: targetSt.progress.currentFile || lastProgress.currentFile
              };
            }
            if (terminal || pollErrors > maxPollErrors) {
              if (terminal && (!paired || targetSt?.phase === 'missing')) lanPushed = false;
              throw pollErr;
            }
            progress?.(lastProgress.bytes || 0, {
              ...lastProgress,
              phase: 'reconnecting',
              currentFile: `控制通道波动，正在重连进度（局域网传输仍在后台继续，第 ${pollErrors} 次重试）…`
            });
            await sleep(Math.min(3000, 700 * pollErrors), signal);
            continue;
          }
          if (st.progress) {
            lastProgress = { ...lastProgress, ...st.progress };
            progress?.(st.progress.bytes || 0, lastProgress);
          }
          if (paired && st.progress?.attempt > checkedAttempt) {
            checkedAttempt = st.progress.attempt;
            const saved = completedResult(await receiverStatus());
            if (saved) {
              completed = true;
              return recoveredResult(saved, 'lan');
            }
          }
          if (st.phase === 'done') {
            if (!st.result?.ok || !st.result?.dest) throw new Error('未确认目标电脑已保存。');
            completed = true;
            return st.result;
          }
          if (st.phase === 'error') {
            lanPushed = !!st.retryLan;
            throw Object.assign(new Error(st.error || '局域网直传失败。'), { status: 409 });
          }
          if (resume && st.phase === 'prepared' && !st.pushing) {
            lanPushed = false;
            throw Object.assign(new Error('原直传尚未建立，请重试。'), { status: 409 });
          }
          await sleep(800, signal);
        }
      }

      if (options.transport === 'lan') {
        throw new Error(pushed?.reason || '无法建立局域网直连。');
      }
      progress?.(0, {
        phase: 'fallback',
        transport: target.transportKind?.() || 'relay',
        bytes: 0,
        totalBytes: meta.bytes || 0,
        files: 0,
        totalFiles: meta.files || 0,
        currentFile: '局域网不可达，已自动切换为加密通道传输…',
        fallbackReason: pushed?.reason || ''
      });
    }

    checkpoint('batch');
    const startedAt = Date.now();
    const useCompress = options.compress === true;
    const channelKind = options.sameMachine ? 'local' : (target.transportKind?.() || 'direct');
    const firstSeq = resume?.seq || 0;
    const read = seq => source('read', {
      id: meta.id, seq, ...(paired ? { peerId: receiver.id } : {}), ...(useCompress && !seq ? { compress: true } : {})
    });
    nextRead = read(firstSeq);

    for (let seq = firstSeq; ; seq++) {
      signal.throwIfAborted();
      const batch = await nextRead;
      nextRead = null;
      signal.throwIfAborted();

      // Overlap reading the next batch while writing the current batch (2-stage pipeline)
      if (!batch.done) {
        nextRead = read(seq + 1);
        nextRead.catch(() => {});
      }

      const result = await target.call('write', { id: receiver.id, seq, ...(paired ? { peerId: meta.id } : {}), ...batch });
      if (batch.done) {
        if (!result.ok || !result.dest) throw new Error('未确认目标电脑已保存。');
        completed = true;
        return { ...result, transport: channelKind };
      }

      const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
      const bytes = result.bytes || 0;
      const speedBps = Math.round(Math.max(0, bytes - (resume?.bytes || 0)) / elapsedSec);
      const remaining = Math.max(0, (meta.bytes || 0) - bytes);
      const etaSeconds = speedBps > 0 ? Math.ceil(remaining / speedBps) : null;
      progress?.(bytes, {
        phase: 'transferring',
        transport: options.sameMachine ? 'local' : (target.transportKind?.() || channelKind),
        bytes,
        totalBytes: meta.bytes || 0,
        files: result.files ?? 0,
        totalFiles: meta.files || 0,
        speedBps,
        etaSeconds
      });
    }
  } catch (error) {
    if (ticket && !signal.aborted) {
      const saved = completedResult(await receiverStatus());
      if (saved) {
        completed = true;
        return recoveredResult(saved, ticket.mode === 'lan' ? 'lan' : target.transportKind?.());
      }
      retain = lanPushed || !error.status || error.status >= 500 || error.status === 408;
      if (!retain) progress?.(0, { resume: null });
    }
    throw error;
  } finally {
    nextRead?.catch(() => {});
    // When LAN push is already running between hosts, only cancel on explicit user abort or confirmed backend error,
    // not when the browser's own status polling temporarily loses connectivity.
    if (completed && ticket?.mode === 'batch') {
      await source('cancel', { id: meta.id }).catch(() => {});
    } else if (!completed && ((!lanPushed && !retain) || signal?.aborted)) {
      await source('cancel', { id: meta.id }).catch(() => {});
      if (receiver) await target?.call('cancel', { id: receiver.id }).catch(() => {});
    }
  }
}

function createPinnedSource(api, relay, sourceHostId) {
  let dedicated = null;
  const call = (action, body) => {
    if (sourceHostId && relay?.active) {
      dedicated ??= relay.openCopy(sourceHostId, { allowCurrent: true });
      return dedicated.call(action, body);
    }
    return api('/api/configuration/copy/' + action, body);
  };
  const close = () => {
    try { dedicated?.close?.(); } catch { /* ignore */ }
    dedicated = null;
  };
  return { call, close, transportKind: () => (dedicated ? dedicated.transportKind?.() : (relay?.active ? relay.getStatus?.().transport || 'relay' : 'direct')) };
}

async function refreshRelayAccountForHost(relay, hostId, fallbackAccount, signal) {
  if (!hostId || !relay?.active || typeof relay.fetchOnlineHosts !== 'function') return fallbackAccount || null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const data = await relay.fetchOnlineHosts(ctrl.signal);
    const host = (data?.hosts || []).find(h => h?.hostId === hostId);
    if (host) {
      return { ...host, relays: data.relays, sessionToken: data.relaySessionToken };
    }
  } catch {
    // Fall back to saved profile or cached account
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  return fallbackAccount || null;
}

async function openTargetFromSpec(spec, { api, relay, signal, pendingDirect = null }) {
  if (spec.destLocal) {
    return {
      transportKind: () => 'local',
      call: (action, body) => api('/api/configuration/copy/' + action, body),
      close() {}
    };
  }
  if (spec.destOrigin) {
    const direct = await (pendingDirect || directConnection(spec.destOrigin));
    if (!spec.destMachineId) return direct;
    try {
      const info = await direct.call('targets', { all: true });
      if (info.machineId !== spec.destMachineId) throw new Error('目标电脑身份已变化，请重新配对。');
      return direct;
    } catch (error) {
      direct.close();
      throw error;
    }
  }
  if (spec.destHostId) {
    if (!relay?.active || !relay?.openCopy) {
      throw new Error('当前为本地直连模式，无法重试公网中继任务；请通过公网入口重试，或重新选择目标电脑发起复制。');
    }
    const freshAccount = await refreshRelayAccountForHost(relay, spec.destHostId, spec.destAccount, signal);
    return relay.openCopy(spec.destHostId, { allowCurrent: true, account: freshAccount || null });
  }
  throw new Error('缺少目标电脑连接信息，请重新发起复制。');
}

export function openWorkspaceCopy({ content, element, api, relay, agent, client, machine, spec, destinations = [], loadDestinations, picker, onDismiss, copyTasks, onBackground, onOpenLocal }) {
  const source = (action, body) => api('/api/configuration/copy/' + action, body);
  const form = element('form', '', 'create-form');
  const field = (label, node) => {
    const row = element('label', '', 'create-field');
    row.append(element('span', label), node);
    return row;
  };
  const option = (name, value) => {
    const el = element('option', name);
    el.value = value;
    return el;
  };

  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  status.style.whiteSpace = 'pre-wrap';

  const progressBox = element('div', '', 'copy-progress-box');
  progressBox.hidden = true;
  progressBox.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:10px;border:1px solid var(--thin-line);background:var(--surface)';
  const progressHead = element('div', '');
  progressHead.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:13px;font-weight:600';
  const progressBadge = element('span', '');
  const progressPct = element('span', '');
  progressHead.append(progressBadge, progressPct);
  const progressTrack = element('div', '');
  progressTrack.style.cssText = 'height:8px;border-radius:999px;background:var(--thin-line);overflow:hidden';
  const progressFill = element('div', '');
  progressFill.style.cssText = 'height:100%;width:0%;border-radius:999px;background:var(--accent, #2166db);transition:width .2s ease';
  progressTrack.append(progressFill);
  const progressMeta = element('div', '', 'subtext');
  progressMeta.style.cssText = 'font-size:12px;margin:0;white-space:pre-wrap;word-break:break-all';
  progressBox.append(progressHead, progressTrack, progressMeta);

  const title = element('strong', spec.title);
  const select = element('select');
  select.id = 'copy-machine';
  const destNotice = element('div', '');
  destNotice.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--muted)';
  destNotice.hidden = true;
  const destNoticeText = element('span', '');
  const destRefresh = element('button', '刷新电脑列表', 'action-button');
  destRefresh.type = 'button';
  destRefresh.style.cssText = 'padding:3px 9px;min-height:28px;font-size:12px;flex:none';
  destNotice.append(destNoticeText, destRefresh);
  const connect = element('button', '连接目标电脑', 'action-button');
  connect.type = 'button';

  let allDestinations = [];
  let userPickedDest = false;
  let loadAbort = null;

  function mergeDestinations(extra = []) {
    const byId = new Map();
    const orderRank = item => item.local ? 3 : item.origin ? 0 : item.online ? 1 : 2;
    for (const item of [...destinations, ...extra]) {
      if (!item?.id) continue;
      const prev = byId.get(item.id);
      if (!prev || (item.online && !prev.online)) byId.set(item.id, item);
    }
    const list = [...byId.values()].sort((a, b) => orderRank(a) - orderRank(b));
    const labelCounts = new Map();
    for (const item of list) labelCounts.set(item.label, (labelCounts.get(item.label) || 0) + 1);
    allDestinations = list.map(item => (
      item.hint && (labelCounts.get(item.label) || 0) > 1
        ? { ...item, displayLabel: `${item.label} · ${item.hint}` }
        : { ...item, displayLabel: item.label }
    ));
    const prevValue = select.value;
    select.replaceChildren(...allDestinations.map(dest => option(dest.displayLabel, dest.id)));
    if (prevValue && allDestinations.some(d => d.id === prevValue) && (userPickedDest || prevValue !== '__local__')) {
      select.value = prevValue;
    } else {
      const firstRemote = allDestinations.find(d => !d.local);
      if (firstRemote) select.value = firstRemote.id;
    }
    const chosen = allDestinations.find(d => d.id === select.value);
    connect.disabled = !allDestinations.length;
    connect.textContent = chosen?.local ? '在本机选择目标客户端' : '连接目标电脑';
  }
  mergeDestinations();

  const account = element('select');
  account.id = 'copy-account';
  const crossClientNote = element('p', '', 'subtext');
  crossClientNote.hidden = true;
  crossClientNote.style.margin = '0';

  const mode = element('select');
  mode.id = 'copy-mode';
  mode.append(
    option(spec.threadId ? '仅复制这条会话' : '仅复制会话（可多选）', 'sessions'),
    option('仅同步已有会话', 'syncSessions'),
    option('会话和项目文件', 'project'),
    option('仅复制项目文件（不含历史会话）', 'filesOnly')
  );

  const transport = element('select');
  transport.id = 'copy-transport';
  transport.append(
    option('自动（优先局域网加密直传，不通走公网）', 'auto'),
    option('仅局域网直传（大项目推荐，不走公网流量）', 'lan'),
    option('公网中继 / P2P 加密通道', 'relay')
  );
  const transportField = field('传输通道', transport);

  const lanInput = element('input');
  lanInput.id = 'copy-lan-address';
  lanInput.placeholder = '留空自动发现，或手动填写如 192.168.1.20';
  const lanAddressField = field('目标局域网地址（可选）', lanInput);
  lanAddressField.hidden = true;

  const directory = element('input');
  directory.id = 'copy-directory';
  directory.required = true;
  directory.placeholder = '输入或选择目标电脑上的目录';
  const chooseWorkspace = element('button', '从已有工作区选择', 'action-button');
  chooseWorkspace.type = 'button';
  const workspaces = element('select');
  workspaces.id = 'copy-existing-workspace';
  const existingWorkspace = field('已有工作区', workspaces);
  existingWorkspace.hidden = true;
  let supportsWorkspaces = false;
  let pickerVersion = 0;
  function resetWorkspaceList() {
    pickerVersion++;
    workspaces.replaceChildren();
    existingWorkspace.hidden = true;
    chooseWorkspace.disabled = false;
    chooseWorkspace.hidden = !supportsWorkspaces || !['sessions', 'syncSessions'].includes(mode.value);
  }
  chooseWorkspace.onclick = async () => {
    const version = ++pickerVersion;
    chooseWorkspace.disabled = true;
    status.textContent = '正在读取目标客户端的工作区…';
    try {
      const result = await connection.call('workspaces', { agent: account.value });
      if (closed || version !== pickerVersion) return;
      if (!result.workspaces?.length) {
        status.textContent = '该客户端还没有可选工作区，请手动选择目标目录。';
        return;
      }
      workspaces.replaceChildren(option('选择工作区…', ''), ...result.workspaces.map(ws =>
        option(ws.name ? ws.name + ' · ' + ws.path : ws.path, ws.path)));
      if (result.workspaces.some(ws => ws.path === directory.value)) workspaces.value = directory.value;
      chooseWorkspace.hidden = true;
      existingWorkspace.hidden = false;
      status.textContent = '';
    } catch (error) {
      if (version === pickerVersion) status.textContent = error.message;
    } finally { if (version === pickerVersion) chooseWorkspace.disabled = false; }
  };
  workspaces.onchange = () => {
    if (workspaces.value) directory.value = workspaces.value;
    clearPreview();
  };
  directory.addEventListener('input', () => { workspaces.value = ''; });

  const name = element('input');
  name.id = 'copy-folder-name';
  name.placeholder = '新建文件夹名称';
  name.maxLength = 200;
  const folder = field('项目文件夹名', name);

  const includeGit = element('input');
  includeGit.id = 'copy-include-git';
  includeGit.type = 'checkbox';
  const gitRow = element('label', '', 'config-check');
  gitRow.append(includeGit, element('span', '包含 Git 仓库和提交历史（.git）'));
  const gitHint = element('p', 'Git 历史、远端配置和钩子将整体复制。历史中可能含已排除的文件或密钥，请确认目标可信。', 'subtext copy-git-hint');
  const includeBuild = element('input');
  includeBuild.id = 'copy-include-build';
  includeBuild.type = 'checkbox';
  const includeBuildRow = element('label', '', 'config-check');
  includeBuildRow.append(includeBuild, element('span', '包含构建与依赖目录（node_modules、.venv、缓存等）'));

  const includeSecrets = element('input');
  includeSecrets.id = 'copy-include-secrets';
  includeSecrets.type = 'checkbox';
  const includeSecretsRow = element('label', '', 'config-check');
  includeSecretsRow.append(includeSecrets, element('span', '包含环境与密钥文件（.env、.pem、.key 等敏感信息）'));

  const info = element('p', '', 'subtext');
  const start = element('button', '检查复制内容', 'action-button primary');
  start.type = 'submit';
  const cancel = element('button', '取消传输', 'action-button');
  cancel.type = 'button';
  cancel.hidden = true;
  const runBg = element('button', '后台运行（消息中心查看）', 'action-button primary');
  runBg.type = 'button';
  runBg.hidden = true;

  let connection, preview, selectionView, abort, activeHandle, closed = false, valid = true;
  let currentDest = null;
  let availableTargets = [];

  const fields = element('fieldset', '', 'create-form');
  fields.style.cssText = 'border:0;padding:0;margin:0;min-width:0';
  const review = element('fieldset', '', 'copy-review');
  review.hidden = true;
  const edit = element('button', '修改复制选项', 'action-button');
  edit.type = 'button';
  edit.onclick = () => clearPreview();
  const details = element('div', '', 'create-form');
  details.hidden = true;
  details.append(
    field('目标客户端 / 账号 / 聚合', account),
    crossClientNote,
    field('复制范围', mode),
    transportField,
    lanAddressField,
    chooseWorkspace,
    existingWorkspace,
    field('目标目录', directory),
    ...picker(directory, null, path => connection.call('folders', { path })),
    folder,
    gitRow,
    gitHint,
    includeBuildRow,
    includeSecretsRow,
    info
  );
  for (const input of [account, mode, select, transport, workspaces]) {
    input.style.cssText = 'width:100%;min-width:0;min-height:42px;background:var(--surface);color:inherit;border:1px solid var(--thin-line);border-radius:10px;padding:6px';
  }
  fields.append(title, field('复制到', select), destNotice, connect, details);
  start.hidden = true;
  form.classList.add('copy-form');
  const commit = element('div', '', 'copy-commit');
  commit.append(status, start);
  form.append(fields, review, progressBox, commit, runBg, cancel);
  content.append(form);

  async function refreshRemoteDestinations() {
    if (!loadDestinations || closed) return;
    loadAbort?.abort();
    const ctrl = loadAbort = new AbortController();
    destNotice.hidden = false;
    destNoticeText.textContent = '正在加载账号下的全部在线电脑…';
    destRefresh.disabled = true;
    try {
      const extra = await loadDestinations(ctrl.signal);
      if (closed || ctrl.signal.aborted) return;
      mergeDestinations(Array.isArray(extra) ? extra : []);
      if (allDestinations.length && status.textContent.includes('请先在电脑列表配对')) status.textContent = '';
      const onlineCount = (extra || []).length;
      destNoticeText.textContent = onlineCount ? `已加载 ${onlineCount} 台在线电脑` : '未发现其他在线电脑，可点击刷新重试';
    } catch (error) {
      if (closed || ctrl.signal.aborted) return;
      destNoticeText.textContent = '获取在线电脑失败：' + (error?.message || '请稍后重试');
    } finally {
      if (loadAbort === ctrl) loadAbort = null;
      destRefresh.disabled = false;
    }
  }
  destRefresh.onclick = () => void refreshRemoteDestinations();
  if (loadDestinations) void refreshRemoteDestinations();

  if (!allDestinations.length) {
    connect.disabled = true;
    status.textContent = '请先在电脑列表配对另一台电脑，或在本机接入其他客户端。';
  }

  function selectedTarget() {
    return availableTargets.find(item => item.id === account.value) || null;
  }

  function updateCrossClientHint() {
    const targetInfo = selectedTarget();
    const targetClient = targetInfo?.client || client;
    const notes = [];
    if (mode.value === 'sessions' && currentDest) notes.push(currentDest.sessionSync
      ? '已复制的会话会核对来源和内容后原地更新。同名但有冲突的副本不会被覆盖。'
      : '接收端版本较旧，重复复制可能产生多份会话。建议先更新接收端。');
    if (targetClient && targetClient !== client) notes.push(`跨客户端转移，历史将交给 ${CLIENT_LABELS[targetClient] || targetClient} 继续对话。`);
    if (targetInfo?.pool && mode.value !== 'filesOnly') notes.push('会话将直接进入此聚合工作区。首次续聊时由聚合选择账号，请确认允许成员共享历史。');
    if (!availableTargets.some(item => item.pool) && !currentDest?.local) notes.push('要复制到聚合，请先在目标电脑的「配置中心 → 多账号管理」启用聚合，并更新接收端。');
    crossClientNote.hidden = !notes.length;
    crossClientNote.textContent = notes.join(' ');
  }

  function clearPreview() {
    if (preview) void source('cancel', { id: preview.id }).catch(() => {});
    preview = undefined;
    selectionView = null;
    review.replaceChildren();
    review.hidden = true;
    fields.hidden = false;
    valid = true;
    start.disabled = false;
    start.textContent = '检查复制内容';
    if (connection) status.textContent = '';
  }

  function sync() {
    const isLocal = currentDest?.local === true;
    for (const item of mode.options) if (['project', 'filesOnly'].includes(item.value)) item.disabled = isLocal;
    if (isLocal && !['sessions', 'syncSessions'].includes(mode.value)) mode.value = 'sessions';
    const project = (mode.value === 'project' || mode.value === 'filesOnly') && !isLocal;
    folder.hidden = gitRow.hidden = includeBuildRow.hidden = includeSecretsRow.hidden = !project;
    gitHint.hidden = !project || !includeGit.checked;
    name.required = project;
    transportField.hidden = isLocal;
    lanAddressField.hidden = isLocal || transport.value === 'relay';
    info.textContent = mode.value === 'syncSessions'
      ? '从当前电脑单向更新接收端的已有副本。未匹配、已续聊或存在冲突的会话会跳过，不新增会话，不改动文件。'
      : isLocal
      ? '保留原会话，导入选中的对话到目标工作区。直接使用所选目录，不复制项目文件。'
      : mode.value === 'filesOnly'
        ? '仅复制项目文件到目标新文件夹（不读取历史会话），并在目标电脑绑定为工作区；优先走局域网加密二进制直传。'
        : project
          ? '项目将写入新文件夹，不覆盖现有文件。下一步可筛选大文件和会话。'
          : '会话将关联所选工作区，后续对话使用该目录，不会覆盖项目文件。';
    updateCrossClientHint();
  }

  function updateProgressView(bytes, detail) {
    progressBox.hidden = false;
    const total = detail?.totalBytes ?? preview?.bytes ?? 0;
    const pct = total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : (detail?.phase === 'done' ? 100 : 15);
    progressBadge.textContent = transportLabel(detail) || '正在传输';
    progressPct.textContent = total > 0 ? pct + '%' : '';
    progressFill.style.width = pct + '%';

    const lines = [];
    if (total > 0) {
      const parts = [`${formatSize(bytes)} / ${formatSize(total)}`];
      if (detail?.totalFiles) parts.push(`${detail.files ?? 0} / ${detail.totalFiles} 个文件`);
      if (detail?.speedBps > 0) parts.push(formatSize(detail.speedBps) + '/s');
      if (detail?.etaSeconds != null && detail.etaSeconds > 0) parts.push('约剩 ' + formatDuration(detail.etaSeconds));
      lines.push(parts.join(' · '));
    }
    if (detail?.wireBytes > 0 && bytes > 1024 * 64 && detail.wireBytes < bytes * 0.92) {
      const saved = Math.round((1 - detail.wireBytes / bytes) * 100);
      lines.push(`已启用流式压缩：实际传输 ${formatSize(detail.wireBytes)}（节省 ${saved}% 流量）`);
    }
    if (detail?.resumedFiles > 0) {
      lines.push(`已断点续传：跳过目标端已校验的 ${detail.resumedFiles} 个文件`);
    }
    if (detail?.currentFile) {
      lines.push(detail.currentFile);
    }
    progressMeta.textContent = lines.join('\n');
  }

  sync();
  mode.addEventListener('change', sync);
  mode.addEventListener('change', resetWorkspaceList);
  includeGit.addEventListener('change', sync);
  transport.addEventListener('change', sync);
  account.addEventListener('change', () => {
    if (workspaces.value) directory.value = currentDest?.local ? spec.root || '' : '';
    resetWorkspaceList();
    updateCrossClientHint();
    clearPreview();
  });
  fields.addEventListener('input', clearPreview);

  select.onchange = () => {
    userPickedDest = true;
    connection?.close();
    connection = null;
    currentDest = null;
    availableTargets = [];
    supportsWorkspaces = false;
    resetWorkspaceList();
    directory.value = name.value = lanInput.value = '';
    details.hidden = start.hidden = progressBox.hidden = true;
    connect.hidden = false;
    const chosen = allDestinations.find(d => d.id === select.value);
    connect.textContent = chosen?.local ? '在本机选择目标客户端' : '连接目标电脑';
    status.textContent = '';
  };

  connect.onclick = async () => {
    const dest = allDestinations.find(d => d.id === select.value);
    if (!dest) return;
    connect.disabled = select.disabled = true;
    status.textContent = dest.local
      ? '正在加载本机可用客户端…'
      : dest.origin
        ? '请在接收窗口确认来源，然后回到这里。'
        : '正在连接目标电脑…';
    try {
      if (dest.local) {
        connection = {
          transportKind: () => 'local',
          call: (action, body) => source(action, body),
          close() {}
        };
      } else {
        connection = dest.origin ? await directConnection(dest.origin) : dest.open();
      }
      if (closed) { connection.close(); return; }
      const data = await connection.call('targets', { all: true, client });
      if (!dest.local && data.machineId === machine.id) throw new Error('请选择另一台电脑，或选择「本机（转到其他客户端）」。');
      if (dest.machineId && dest.machineId !== data.machineId) throw new Error('目标电脑身份已变化，请重新配对。');
      let agents = Array.isArray(data.agents) ? data.agents : [];
      if (dest.local) {
        agents = agents.filter(a => a.id !== agent && (!spec.poolOnly || a.pool));
      }
      if (!agents.length) {
        if (spec.poolOnly) throw new Error('暂无可转入的聚合。请先在本机「配置中心 → 多账号管理」启用目标聚合，再从独立账号中选择会话。');
        throw new Error(dest.local ? '本机暂无其他已接入的客户端或账号可接收。' : '目标电脑尚未接入支持的客户端（Codex / Kimi / Antigravity）。');
      }
      // Put same client first for remote machine; put other clients first for local machine
      agents.sort((a, b) => {
        const aSame = (a.client || client) === client;
        const bSame = (b.client || client) === client;
        if (aSame !== bSame) return dest.local && !spec.poolOnly ? (aSame ? 1 : -1) : (aSame ? -1 : 1);
        if (!!a.pool !== !!b.pool) return a.pool ? 1 : -1;
        return String(a.label || a.id).localeCompare(String(b.label || b.id));
      });
      availableTargets = agents;
      supportsWorkspaces = data.workspacePicker === true;
      currentDest = { ...dest, machineId: data.machineId, sessionSync: data.sessionSync === true };
      account.replaceChildren(...agents.map(a => {
        const badge = a.client && a.client !== client ? ` [跨客户端 · ${CLIENT_LABELS[a.client] || a.client}]` : '';
        return option((a.label || a.id) + badge, a.id);
      }));
      connect.hidden = true;
      details.hidden = start.hidden = false;
      if (dest.local && spec.root && !directory.value) {
        directory.value = spec.root;
      }
      sync();
      resetWorkspaceList();
      status.textContent = '';
    } catch (error) {
      connection?.close();
      connection = null;
      currentDest = null;
      status.textContent = error.message;
    } finally {
      connect.disabled = select.disabled = false;
    }
  };

  cancel.onclick = () => {
    if (activeHandle) activeHandle.cancel();
    else abort?.abort();
  };
  runBg.onclick = () => {
    activeHandle?.detachUi();
    onBackground?.();
  };
  onDismiss(() => {
    closed = true;
    loadAbort?.abort();
    clearPreview();
    if (activeHandle) {
      // Keep the transfer running in background when user closes the modal!
      activeHandle.detachUi();
      return;
    }
    abort?.abort();
    if (!abort) connection?.close();
  });

  form.onsubmit = async event => {
    event.preventDefault();
    if (!connection || abort || closed || !valid || start.disabled) return;
    fields.disabled = review.disabled = start.disabled = true;
    try {
      if (!preview) {
        status.textContent = '正在清点会话和项目文件…';
        progressBox.hidden = true;
        const isLocal = currentDest?.local === true;
        const withFiles = !isLocal && (mode.value === 'project' || mode.value === 'filesOnly');
        const withThreads = isLocal || mode.value !== 'filesOnly';
        const sessionSync = mode.value === 'syncSessions';
        if (sessionSync && !currentDest.sessionSync) throw new Error('请先更新接收端 MORAI，再同步会话。');
        const meta = await source('prepare', {
          agent,
          sessionSync,
          threadId: spec.threadId,
          workspaceId: spec.workspaceId,
          withFiles,
          withThreads,
          review: true,
          includeGit: withFiles && includeGit.checked,
          includeBuild: includeBuild.checked,
          includeSecrets: includeSecrets.checked
        });
        if (closed) { void source('cancel', { id: meta.id }).catch(() => {}); return; }
        preview = meta;
        if (sessionSync && !meta.sessionSync) throw new Error('请先更新发送端 MORAI，再同步会话。');
        if (isLocal && !directory.value.trim() && meta.root) {
          directory.value = meta.root;
        }
        if (withFiles && !name.value.trim() && meta.name) {
          name.value = meta.name;
        }

        if (!meta.choices && withFiles && (includeGit.checked || includeBuild.checked)) {
          throw new Error('请先更新发送端 MORAI，旧版本不能单独选择 Git 和依赖目录。');
        }
        fields.hidden = true;
        review.hidden = false;
        const targetLabel = selectedTarget()?.label || account.value;
        review.replaceChildren(element('strong', spec.title || meta.name), edit,
          element('span', `${currentDest.label} · ${targetLabel}`, 'subtext'),
          element('span', directory.value.trim() + (withFiles ? ' → ' + name.value.trim() : ''), 'subtext'));
        if (withFiles && includeGit.checked && !meta.choices?.gitRepositories?.length) {
          review.append(element('span', meta.gitFiles
            ? `关联 Git 仓库和历史 · ${meta.gitFiles} 个文件 · ${formatSize(meta.gitBytes)}（整体复制）`
            : '此目录内未找到 Git 仓库。', 'subtext'));
        }
        if (withFiles && includeSecrets.checked) review.append(element('span', '已允许复制环境与密钥文件，请确认目标可信。', 'subtext copy-git-hint'));
        if (meta.threads) review.append(element('span', '会话中的上下文、工具输出和文件差异可能包含敏感信息，不受项目文件筛选影响。请只复制到可信设备和账号。', 'subtext copy-git-hint'));
        if (!meta.choices) review.append(element('span', '当前发送端不支持筛选，将按原范围复制。更新发送端后可勾选。', 'subtext'));
        const update = ({ threads, files, bytes, valid: canStart }) => {
          valid = canStart;
          start.disabled = !valid;
          const lines = [threads + ' 条会话' + (withFiles ? ` · ${files} 个文件 · ${formatSize(bytes)}` : '')];
          if (meta.skipped) lines.push(`按规则跳过 ${meta.skipped} 项` + (meta.skippedBytes ? `（约 ${formatSize(meta.skippedBytes)}）` : ''));
          if (!valid) lines.push('请至少选择一条可复制的会话。');
          else if (threads) lines.push('请确认允许目标账号查看所选会话和文件。');
          status.textContent = lines.join('\n');
        };
        if (meta.choices) selectionView = createCopySelection({
          element, node: review, meta, workspace: !spec.threadId, formatSize, onChange: update
        });
        else update({ ...meta, valid: true });
        start.textContent = sessionSync ? '确认同步会话' : '确认复制';
        form.closest('dialog')?.scrollTo(0, 0);
        return;
      }

      const selection = selectionView?.value();
      const meta = selection ? await source('select', { id: preview.id, selection }) : preview;
      if (closed) { void source('cancel', { id: meta.id }).catch(() => {}); return; }
      preview = null;
      selectionView = null;
      review.hidden = true;
      review.replaceChildren();
      const transferOptions = {
        agent: account.value,
        directory: directory.value.trim(),
        name: name.value.trim(),
        sameMachine: currentDest?.local === true,
        transport: currentDest?.local ? 'relay' : transport.value,
        manualAddress: lanInput.value.trim(),
        compress: true
      };
      const targetInfo = selectedTarget();
      const targetClient = targetInfo?.client || client;
      const ownedConnection = connection;

      start.hidden = true;
      cancel.hidden = false;
      runBg.hidden = !copyTasks;
      status.textContent = copyTasks
        ? '正在后台传输，你可以关闭此窗口，进度将显示在顶部导航栏和消息中心…'
        : '正在准备传输，请保持此页打开…';
      progressBox.hidden = false;
      updateProgressView(0, {
        phase: 'starting',
        transport: currentDest?.local ? 'local' : transport.value === 'relay' ? 'relay' : 'lan',
        totalBytes: meta.bytes,
        totalFiles: meta.files,
        currentFile: '正在与目标电脑协商传输通道…'
      });

      const handleProgress = (bytes, detail) => {
        if (closed) return;
        updateProgressView(bytes, detail);
        status.textContent = detail?.fallbackReason
          ? '局域网不可达（' + detail.fallbackReason + '），已自动切换加密通道传输…'
          : '正在复制 ' + formatSize(bytes) + (meta.bytes > 0 ? ' / ' + formatSize(meta.bytes) : '');
      };

      let res;
      if (copyTasks) {
        // Hand connection ownership to the background task manager so closing this modal never kills it.
        const sourceHostId = relay?.active ? (relay.getStatus?.().hostId || '') : '';
        const pinnedSource = createPinnedSource(api, relay, sourceHostId);
        const retrySpec = {
          kind: meta.sessionSync ? 'sessions' : 'copy',
          sourceMachineId: meta.machineId,
          title: spec.title || meta.name || '项目与会话',
          sourceHostId,
          sourceAgent: agent,
          sourceClient: client,
          sourceRoot: meta.root || spec.root || '',
          threadId: spec.threadId || '',
          workspaceId: spec.workspaceId || '',
          destId: currentDest?.id || '',
          destOrigin: currentDest?.origin || '',
          destHostId: currentDest?.isRelay ? currentDest.id : '',
          destAccount: currentDest?.account || null,
          destLocal: currentDest?.local === true,
          destMachineId: currentDest?.machineId || '',
          destLabel: currentDest?.label || '',
          targetAgent: account.value,
          targetClient,
          directory: directory.value.trim(),
          name: name.value.trim(),
          withFiles: meta.withFiles,
          withThreads: meta.threads > 0,
          selection,
          includeGit: meta.withFiles && includeGit.checked,
          includeBuild: includeBuild.checked,
          includeSecrets: includeSecrets.checked,
          transport: currentDest?.local ? 'relay' : transport.value,
          manualAddress: lanInput.value.trim()
        };
        connection = null;
        activeHandle = copyTasks.startTask({
          title: spec.title || meta.name || '项目与会话',
          targetMachine: currentDest?.label || '',
          sourceClient: client,
          targetClient,
          sourceRoot: meta.root || spec.root || '',
          withFiles: meta.withFiles,
          totalBytes: meta.bytes || 0,
          totalFiles: meta.files || 0,
          totalThreads: meta.threads || 0,
          initialTransport: currentDest?.local ? 'local' : transport.value === 'relay' ? 'relay' : 'lan',
          retrySpec,
          connection: ownedConnection,
          extraClose: pinnedSource.close,
          run: (onProgress, signal) => transferParts(pinnedSource.call, retrySpec.destLocal ? pinnedSource : ownedConnection, meta, transferOptions, (bytes, detail) => {
            onProgress(bytes, detail);
            handleProgress(bytes, detail);
          }, signal)
        });
        res = await activeHandle.promise;
        activeHandle = null;
      } else {
        abort = new AbortController();
        res = await transferParts(source, ownedConnection, meta, transferOptions, handleProgress, abort.signal);
        ownedConnection.close();
        connection = null;
      }

      if (closed) return;
      updateProgressView(meta.bytes || 0, {
        phase: 'done',
        transport: res.transport || (currentDest?.local ? 'local' : 'direct'),
        endpoint: res.endpoint,
        totalBytes: meta.bytes || 0,
        files: meta.files || 0,
        totalFiles: meta.files || 0,
        wireBytes: res.wireBytes,
        currentFile: '校验通过，已保存'
      });
      const doneLines = [
        (meta.sessionSync ? '会话同步完成 · ' : '复制完成 · ') + res.ids.length + ' 条会话' + (res.transport ? ' · ' + transportLabel(res) : ''),
        res.dest,
        '在目标电脑的「管理客户端」选择「' + res.label + '」。'
      ];
      if (res.warning) doneLines.push(res.warning);
      status.textContent = doneLines.join('\n');
      if (currentDest?.local && onOpenLocal && res.ids?.length && res.agent) {
        const open = element('button', '打开「' + res.label + '」会话', 'action-button primary');
        open.type = 'button';
        open.onclick = () => onOpenLocal(res.agent, res.ids[0]);
        commit.append(open);
      }
      fields.hidden = true;
    } catch (error) {
      if (closed) return;
      clearPreview();
      const cancelled = abort?.signal.aborted || error?.name === 'AbortError' || /已取消/.test(error?.message || '');
      status.textContent = cancelled ? '复制已取消。' : error.message;
      progressBox.hidden = true;
      start.textContent = '检查复制内容';
      start.hidden = false;
      // Connection was closed by failed background task; prompt reconnect if needed
      if (!connection) {
        details.hidden = start.hidden = true;
        connect.hidden = false;
      }
    } finally {
      activeHandle = null;
      if (closed && !copyTasks) connection?.close();
      abort = null;
      cancel.hidden = true;
      runBg.hidden = true;
      fields.disabled = review.disabled = false;
      start.disabled = !valid;
    }
  };
  if (spec.poolOnly) connect.click();
}

async function prepareRetry(sender, options, selection) {
  const review = Boolean(selection || options.includeGit);
  const draft = await sender.call('prepare', { ...options, review });
  if (!review) return draft;
  try {
    if (!draft.choices) throw new Error('发送端版本过旧，无法保留之前的选择。请先更新 MORAI。');
    if (options.sync && selection?.selectedPaths) {
      // A previous attempt may already have saved some files. Never widen an
      // empty intersection back to "send everything" when retrying.
      const available = new Set(draft.choices.changes.map(item => item.name));
      const selectedPaths = selection.selectedPaths.filter(path => available.has(path));
      if (!selectedPaths.length) return { id: draft.id, files: 0, emptyDirs: 0 };
      selection = syncRequestSelection(draft.choices.changes, selectedPaths);
    }
    return await sender.call('select', { id: draft.id, selection: selection || {} });
  } catch (error) {
    await sender.call('cancel', { id: draft.id }).catch(() => {});
    throw error;
  }
}

async function resumeTransfer(row, sender, receiver, progress, signal, automatic) {
  const { sourceId, receiverId, mode } = row.resume;
  if (!sourceId || !receiverId || !['lan', 'batch'].includes(mode)) throw new Error('原任务编号不完整，请重新检查复制内容。');
  const src = { id: sourceId, peerId: receiverId };
  const dst = { id: receiverId, peerId: sourceId };
  const meta = { id: sourceId, bytes: row.totalBytes, files: row.totalFiles, threads: row.totalThreads, resumeVersion: 1 };
  let sourceError;
  const sourceState = await sender.call('reconnect', src).catch(error => { sourceError = error; });
  const saved = completedResult(sourceState);
  if (saved) return recoveredResult(saved, row.transport);
  signal.throwIfAborted();
  const options = { resume: { ...row.resume, bytes: row.bytes, files: row.files }, compress: true, sameMachine: row.retrySpec.destLocal };
  // A LAN transfer is owned by the two hosts. Monitoring it after navigation
  // must neither open an unsolicited popup nor start another push.
  if (mode === 'lan' && sourceState?.pushing) {
    const received = completedResult(await receiver?.call('reconnect', dst).catch(() => null));
    if (received) return recoveredResult(received, 'lan');
    return transferParts(sender.call, receiver, meta, options, progress, signal);
  }
  if (!receiver) throw new Error('请点击继续并在目标电脑确认连接，核对上次保存结果。');
  const targetState = await receiver.call('reconnect', dst);
  const received = completedResult(targetState);
  if (received) {
    if (mode === 'batch' && sourceState?.phase === 'streaming') await sender.call('cancel', src).catch(() => {});
    return recoveredResult(received, row.transport);
  }
  if (sourceError) throw sourceError;
  signal.throwIfAborted();
  if (targetState.phase !== 'missing' && sourceState.phase !== 'missing') {
    if (mode === 'lan' && sourceState.retryLan) {
      const pushed = await sender.call('push', { ...src, resume: true });
      if (!pushed.ok) throw new Error(pushed.reason || '原直传暂时无法恢复，请稍后继续。');
      return transferParts(sender.call, receiver, meta, options, progress, signal);
    }
    if (mode === 'batch' && Number.isInteger(targetState.seq) &&
        targetState.seq >= sourceState.firstSeq && targetState.seq <= sourceState.seq) {
      Object.assign(options.resume, { seq: targetState.seq, bytes: targetState.progress?.bytes, files: targetState.progress?.files });
      return transferParts(sender.call, receiver, meta, options, progress, signal);
    }
  }
  // Automatic navigation never rescans or starts a new copy. A fresh attempt
  // is allowed only by an explicit retry after both hosts have answered.
  if (automatic) throw new Error('原传输已失效，点击继续可按原选择重试并核对目标目录。');
  if (sourceState.phase !== 'missing') await sender.call('cancel', src).catch(() => {});
  if (targetState.phase !== 'missing') await receiver.call('cancel', dst).catch(() => {});
  progress(0, { resume: null, files: 0 });
  return null;
}

export async function retryWorkspaceCopy({ row, api, relay, copyTasks, onToast, onOpenCenter, automatic = false }) {
  const spec = row?.retrySpec;
  if (!spec || !copyTasks) {
    onToast?.({
      kind: 'error',
      title: `无法重试 · ${row?.title || '项目与会话'}`,
      detail: '该记录缺少重试所需信息，请重新发起复制。'
    });
    return;
  }

  const isSync = spec.kind === 'sync';
  const sessionSync = spec.kind === 'sessions';
  const pull = isSync && spec.syncDirection === 'pull';
  const direct = !spec.destLocal && spec.destOrigin;
  if (automatic && (!row.resume || direct && (pull || row.resume.mode !== 'lan'))) return;
  // Direct cross-origin popup must be triggered synchronously inside the click gesture
  let pendingDirect = null;
  if (direct && !automatic) {
    try {
      pendingDirect = directConnection(spec.destOrigin);
      pendingDirect.catch(() => {});
    } catch (error) {
      onToast?.({
        kind: 'error',
        title: `重试失败 · ${row.title}`,
        detail: error?.message || '请允许打开目标电脑的接收窗口。'
      });
      return;
    }
  }

  const sourceHostId = spec.sourceHostId || (relay?.active ? (relay.getStatus?.().hostId || '') : '');
  const localPinned = createPinnedSource(api, relay, sourceHostId);
  let targetConn = null;

  const handle = copyTasks.startTask({
    existing: row.id ? row : undefined,
    ownerId: row.ownerId,
    title: spec.title || row.title || '项目与会话',
    targetMachine: spec.destLabel || row.targetMachine || '',
    sourceClient: spec.sourceClient || row.sourceClient || '',
    targetClient: spec.targetClient || row.targetClient || '',
    sourceRoot: isSync ? (spec.localDir || row.sourceRoot || '') : (spec.sourceRoot || row.sourceRoot || ''),
    withFiles: isSync ? true : Boolean(spec.withFiles),
    syncDirection: isSync ? (spec.syncDirection || '') : '',
    totalBytes: row.totalBytes || 0,
    totalFiles: row.totalFiles || 0,
    totalThreads: row.totalThreads || 0,
    unchangedFiles: row.unchangedFiles || 0,
    unchangedBytes: row.unchangedBytes || 0,
    initialTransport: row.transport || (spec.destLocal ? 'local' : spec.transport === 'relay' ? 'relay' : 'lan'),
    retrySpec: spec,
    connection: null,
    extraClose: () => {
      try { targetConn?.close?.(); } catch { /* ignore */ }
      targetConn = null;
      localPinned.close();
    },
    run: async (onProgress, signal) => {
      let preparedMeta = null;
      let preparedSender = null;
      try {
        onProgress(row.resume ? row.bytes : 0, {
          phase: 'connecting',
          currentFile: pendingDirect ? '请在接收窗口确认来源…' : row.resume ? '正在核对两台电脑的传输进度…' : '正在连接目标电脑…'
        });
        signal.throwIfAborted();
        if (spec.destLocal) targetConn = localPinned;
        else if (!automatic || !direct) targetConn = await openTargetFromSpec(spec, { api, relay, signal, pendingDirect });
        signal.throwIfAborted();

        if (row.resume) {
          const recovered = await resumeTransfer(row, pull ? targetConn : localPinned, pull ? localPinned : targetConn, onProgress, signal, automatic);
          if (recovered) return recovered;
          signal.throwIfAborted();
        }

        if (isSync) {
          const sender = pull ? targetConn : localPinned;
          const receiver = pull ? localPinned : targetConn;
          const senderDir = pull ? spec.remoteDir : spec.localDir;
          const receiverDir = pull ? spec.localDir : spec.remoteDir;

          onProgress(0, { phase: 'preparing', currentFile: '正在扫描两边目录差异…' });
          const scanned = await receiver.call('scan-dir', {
            directory: receiverDir,
            compact: Boolean(spec.selection),
            includeBuild: Boolean(spec.includeBuild),
            includeSecrets: Boolean(spec.includeSecrets)
          });
          signal.throwIfAborted();

          const meta = await prepareRetry(sender, {
            sync: true,
            sourceDir: senderDir,
            targetEntries: scanned.entries,
            includeBuild: Boolean(spec.includeBuild),
            includeSecrets: Boolean(spec.includeSecrets)
          }, spec.selection);
          preparedMeta = meta;
          preparedSender = sender;
          signal.throwIfAborted();

          if (!meta.files && !meta.emptyDirs) {
            void sender.call('cancel', { id: meta.id }).catch(() => {});
            preparedMeta = null;
            return { ok: true, dest: receiverDir, ids: [], noChanges: true };
          }
          onProgress(0, {
            phase: 'starting',
            totalBytes: meta.bytes || 0,
            totalFiles: meta.files || 0,
            unchangedFiles: meta.unchangedFiles || 0,
            unchangedBytes: meta.unchangedBytes || 0,
            currentFile: '正在与目标电脑协商传输通道…'
          });
          preparedMeta = null;
          return await transferParts(sender.call, receiver, meta, {
            directory: receiverDir,
            syncMode: 'incremental',
            transport: spec.transport || 'auto',
            manualAddress: spec.manualAddress || '',
            compress: true
          }, onProgress, signal);
        }

        if (sessionSync) {
          const info = await targetConn.call('targets', { all: true });
          if (!info.sessionSync) throw new Error('请先更新接收端 MORAI，再同步会话。');
          if (spec.destMachineId && info.machineId !== spec.destMachineId) throw new Error('接收电脑与原任务不一致。');
          if (!spec.selection?.threadIds?.length && !spec.threadId) throw new Error('原任务缺少会话范围，请重新选择。');
        }
        onProgress(0, { phase: 'preparing', currentFile: '正在清点会话与项目文件…' });
        const meta = await prepareRetry(localPinned, {
          agent: spec.sourceAgent,
          sessionSync,
          keepFolders: sessionSync && spec.keepFolders,
          threadId: spec.threadId || undefined,
          workspaceId: spec.workspaceId || undefined,
          withFiles: Boolean(spec.withFiles),
          withThreads: spec.withThreads !== false,
          includeGit: Boolean(spec.includeGit),
          includeBuild: Boolean(spec.includeBuild),
          includeSecrets: Boolean(spec.includeSecrets)
        }, spec.selection);
        preparedMeta = meta;
        preparedSender = localPinned;
        if (sessionSync && !meta.sessionSync) throw new Error('请先更新发送端 MORAI，再同步会话。');
        if (sessionSync && spec.sourceMachineId && meta.machineId !== spec.sourceMachineId) throw new Error('发送电脑与原任务不一致。');
        signal.throwIfAborted();

        onProgress(0, {
          phase: 'starting',
          totalBytes: meta.bytes || 0,
          totalFiles: meta.files || 0,
          totalThreads: meta.threads || 0,
          sourceRoot: meta.root || spec.sourceRoot || '',
          withFiles: meta.withFiles,
          currentFile: '正在与目标电脑协商传输通道…'
        });
        preparedMeta = null;
        return await transferParts(localPinned.call, targetConn, meta, {
          retryExisting: { includeBuild: Boolean(spec.includeBuild), includeSecrets: Boolean(spec.includeSecrets) },
          agent: spec.targetAgent,
          directory: spec.directory,
          name: spec.name,
          sameMachine: Boolean(spec.destLocal),
          transport: spec.destLocal ? 'relay' : (spec.transport || 'auto'),
          manualAddress: spec.manualAddress || '',
          compress: true
        }, onProgress, signal);
      } finally {
        if (preparedMeta && preparedSender) {
          void preparedSender.call('cancel', { id: preparedMeta.id }).catch(() => {});
        }
        try { targetConn?.close?.(); } catch { /* ignore */ }
        targetConn = null;
        localPinned.close();
      }
    }
  });

  if (!automatic) onOpenCenter?.('transfers');
  void handle.promise.catch(() => {});
}

export function openWorkspaceSync({ row, content, element, api, relay, copyTasks, onBackground, onDismiss, destinations, loadDestinations, picker }) {
  let baseSpec = row?.retrySpec || {};
  const localDirDefault = row.sourceRoot || baseSpec.localDir || baseSpec.sourceRoot || '';
  const remoteDirDefault = row.syncDirection === 'pull'
    ? (baseSpec.remoteDir || '')
    : (row.dest || baseSpec.remoteDir || '');

  const form = element('form', '', 'create-form');
  const field = (label, node) => {
    const wrapper = element('label', '', 'create-field');
    wrapper.append(element('span', label), node);
    return wrapper;
  };
  const option = (label, value) => {
    const el = element('option', label);
    el.value = value;
    return el;
  };

  const title = element('strong', [row.title || '项目', row.source, row.targetMachine].filter(Boolean).join(' · '));

  const direction = element('select');
  direction.id = 'sync-direction';
  direction.append(
    option('增量传输（推送更新：' + (row.source || '本机') + ' → 目标电脑）', 'push'),
    option('增量回传（拉回更新：目标电脑 → ' + (row.source || '本机') + '）', 'pull')
  );

  const localInput = element('input');
  localInput.id = 'sync-local-dir';
  localInput.required = true;
  localInput.value = localDirDefault;
  localInput.placeholder = '本机项目目录路径';

  const remoteInput = element('input');
  remoteInput.id = 'sync-remote-dir';
  remoteInput.required = true;
  remoteInput.value = remoteDirDefault;
  remoteInput.placeholder = '目标电脑项目目录路径';

  const transport = element('select');
  transport.id = 'sync-transport';
  transport.append(
    option('自动（优先局域网加密直传，不通走公网）', 'auto'),
    option('仅局域网直传（大项目推荐，不走公网流量）', 'lan'),
    option('公网中继 / P2P 加密通道', 'relay')
  );
  if (['auto', 'lan', 'relay'].includes(baseSpec.transport)) transport.value = baseSpec.transport;

  const lanInput = element('input');
  lanInput.id = 'sync-lan-address';
  lanInput.value = baseSpec.manualAddress || '';
  lanInput.placeholder = '留空自动发现，或手动填写如 192.168.1.20';
  const lanField = field('目标局域网地址（可选）', lanInput);

  const includeBuild = element('input');
  includeBuild.type = 'checkbox';
  includeBuild.checked = Boolean(baseSpec.includeBuild);
  const buildRow = element('label', '', 'config-check');
  buildRow.append(includeBuild, element('span', '包含构建与依赖目录（node_modules、.venv、缓存等）'));

  const includeSecrets = element('input');
  includeSecrets.type = 'checkbox';
  includeSecrets.checked = Boolean(baseSpec.includeSecrets);
  const secretRow = element('label', '', 'config-check');
  secretRow.append(includeSecrets, element('span', '包含环境与密钥文件（.env、.pem、.key 等敏感信息）'));

  const hint = element('p', '比对后可勾选文件或整个文件夹。仅覆盖勾选的修改，不删除其他文件。Git 历史请通过 Git 同步。', 'subtext');
  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  status.style.whiteSpace = 'pre-wrap';

  const submit = element('button', '比对差异', 'action-button primary');
  submit.type = 'submit';
  const cancelBtn = element('button', '返回消息中心', 'action-button');
  cancelBtn.type = 'button';

  for (const sel of [direction, transport]) {
    sel.style.cssText = 'width:100%;min-width:0;min-height:42px;background:var(--surface);color:inherit;border:1px solid var(--thin-line);border-radius:10px;padding:6px';
  }

  const fields = element('fieldset', '', 'create-form');
  fields.style.cssText = 'border:0;padding:0;margin:0;min-width:0';
  const review = element('fieldset', '', 'copy-review');
  review.hidden = true;
  const edit = element('button', '修改同步选项', 'action-button');
  edit.type = 'button';
  edit.onclick = () => clearDiff();
  fields.append(
    title,
    field('同步方向', direction),
    field('本机项目目录', localInput),
    field('目标电脑项目目录', remoteInput),
    field('传输通道', transport),
    lanField,
    buildRow,
    secretRow,
    hint
  );
  form.classList.add('copy-form');
  const commit = element('div', '', 'copy-commit');
  commit.append(status, submit);
  form.append(fields, review, commit, cancelBtn);
  content.append(form);

  let diffState = null; // { sender, receiver, meta, targetConn, localPinned, pull, localDir, remoteDir }
  let closed = false, valid = true;
  const loading = new AbortController();
  let browsing;
  function closeBrowser() {
    browsing?.then(connection => connection.close()).catch(() => {});
    browsing = null;
  }
  if (destinations) {
    const select = element('select');
    select.id = 'sync-target';
    select.required = true;
    select.style.cssText = direction.style.cssText;
    title.after(field('目标电脑', select));
    const saved = copyTasks.syncDirectories(localDirDefault);
    const targets = new Map();
    const identity = dest => dest.machineId || dest.id;
    const directoryPicker = element('div');
    remoteInput.parentElement.after(directoryPicker);
    function chooseTarget() {
      const dest = targets.get(select.value);
      if (!dest) return;
      closeBrowser();
      baseSpec = { ...row.retrySpec, destId: dest.id, destOrigin: dest.origin || '',
        destHostId: dest.isRelay ? dest.id : '', destMachineId: dest.machineId || '', destLabel: dest.label };
      remoteInput.value = saved.find(pair => pair.target === identity(dest))?.remote || '';
      if (picker) directoryPicker.replaceChildren(...picker(remoteInput, null, async path => {
        const pending = browsing ??= openTargetFromSpec(baseSpec, { api, relay, signal: loading.signal });
        try {
          const connection = await pending;
          if (pending !== browsing || closed) return;
          return await connection.call('folders', { path });
        } catch (error) {
          if (pending === browsing) closeBrowser();
          throw error;
        }
      }));
      lanInput.value = '';
      includeSecrets.checked = false;
      status.textContent = '';
    }
    function addTargets(list) {
      const previous = select.value;
      for (const dest of list) if (dest?.id && !dest.local) targets.set(dest.id, dest);
      const items = [...targets.values()];
      if (!items.length) {
        select.replaceChildren(option('请先配对另一台电脑', ''));
        return;
      }
      select.replaceChildren(...items.map(dest => option(dest.label + (dest.hint ? ' · ' + dest.hint : ''), dest.id)));
      if (targets.has(previous)) { select.value = previous; return; }
      const known = saved.find(pair => items.some(dest => identity(dest) === pair.target));
      if (known) select.value = items.find(dest => identity(dest) === known.target).id;
      chooseTarget();
    }
    select.addEventListener('change', chooseTarget);
    addTargets(destinations);
    if (loadDestinations) {
      void loadDestinations(loading.signal).then(list => {
        if (!closed && !diffState && !fields.disabled) addTargets(list);
      }).catch(() => {
        if (!closed && !targets.size) status.textContent = '无法获取在线电脑，请检查连接后重试。';
      });
    }
  }

  function syncUi() {
    lanField.hidden = transport.value === 'relay';
  }
  syncUi();

  function clearDiff() {
    if (!diffState) return;
    const old = diffState;
    diffState = null;
    review.hidden = true;
    review.replaceChildren();
    fields.hidden = false;
    valid = true;
    submit.disabled = false;
    status.textContent = '';
    void old.sender?.call('cancel', { id: old.meta.id }).catch(() => {});
    try { old.targetConn?.close?.(); } catch { /* ignore */ }
    old.localPinned?.close?.();
    submit.textContent = '比对差异';
  }

  transport.addEventListener('change', () => { syncUi(); clearDiff(); });
  fields.addEventListener('input', clearDiff);
  cancelBtn.onclick = () => onBackground?.();

  onDismiss?.(() => {
    closed = true;
    loading.abort();
    closeBrowser();
    clearDiff();
  });

  form.onsubmit = async event => {
    event.preventDefault();
    if (closed || !valid || submit.disabled) return;
    fields.disabled = review.disabled = submit.disabled = true;
    try {
      const pull = direction.value === 'pull';
      const localDir = localInput.value.trim();
      const remoteDir = remoteInput.value.trim();

      if (!diffState) {
        status.textContent = '正在连接两台电脑并扫描目录差异…';
        const sourceHostId = baseSpec.sourceHostId || (relay?.active ? (relay.getStatus?.().hostId || '') : '');
        const localPinned = createPinnedSource(api, relay, sourceHostId);
        let targetConn = null;
        try {
          const pending = browsing;
          browsing = null;
          targetConn = await (pending || openTargetFromSpec(baseSpec, { api, relay, signal: loading.signal }));
          if (closed) { targetConn.close(); localPinned.close(); return; }
          const sender = pull ? targetConn : localPinned;
          const receiver = pull ? localPinned : targetConn;
          const senderDir = pull ? remoteDir : localDir;
          const receiverDir = pull ? localDir : remoteDir;

          const scanned = await receiver.call('scan-dir', {
            directory: receiverDir,
            compact: true,
            includeBuild: includeBuild.checked,
            includeSecrets: includeSecrets.checked
          });
          if (closed) { targetConn.close(); localPinned.close(); return; }
          const meta = await sender.call('prepare', {
            sync: true,
            review: true,
            sourceDir: senderDir,
            targetEntries: scanned.entries,
            includeBuild: includeBuild.checked,
            includeSecrets: includeSecrets.checked
          });
          if (closed) {
            void sender.call('cancel', { id: meta.id }).catch(() => {});
            targetConn.close();
            localPinned.close();
            return;
          }

          if (!meta.choices?.changes) {
            await sender.call('cancel', { id: meta.id }).catch(() => {});
            throw new Error('发送端暂不支持按文件选择，请先更新' + (pull ? '目标电脑' : '本机') + '上的 MORAI。');
          }
          if (!meta.files && !meta.emptyDirs) {
            void sender.call('cancel', { id: meta.id }).catch(() => {});
            targetConn.close();
            localPinned.close();
            status.textContent = `共核对 ${meta.unchangedFiles || 0} 个文件，发送端没有需要同步的新增或修改。`;
            return;
          }

          diffState = { sender, receiver, meta, targetConn, localPinned, pull, localDir, remoteDir };
          fields.hidden = true;
          review.hidden = false;
          review.replaceChildren(element('strong', pull ? '增量回传 · 目标电脑 → 本机' : '增量推送 · 本机 → 目标电脑'), edit,
            element('span', `${senderDir} → ${receiverDir}`, 'subtext'),
            element('span', `跳过 ${meta.unchangedFiles} 个未变文件。勾选文件夹可选中其下的全部匹配项，未勾选项保持原状。`, 'subtext'));
          diffState.view = createSyncSelection({
            element, node: review, meta, formatSize,
            excludedFiles: baseSpec.excludedFiles || baseSpec.selection?.excludedFiles,
            onChange: ({ addedFiles, updatedFiles, emptyDirs, bytes, valid: canStart }) => {
              valid = canStart;
              submit.disabled = !valid;
              status.textContent = valid
                ? `新增 ${addedFiles} 个文件 · 覆盖 ${updatedFiles} 个文件` + (emptyDirs ? ` · ${emptyDirs} 个空文件夹` : '') + ` · ${formatSize(bytes)}`
                : '请至少选择一个文件或文件夹。';
            }
          });
          submit.textContent = pull ? '确认增量回传' : '确认增量推送';
          form.closest('dialog')?.scrollTo(0, 0);
          return;
        } catch (error) {
          try { targetConn?.close?.(); } catch { /* ignore */ }
          localPinned.close();
          throw error;
        }
      }

      // Hand off to background task manager and close sheet into message center
      const current = diffState;
      const selection = current.view.value();
      current.meta = await current.sender.call('select', {
        id: current.meta.id, selection: syncRequestSelection(current.meta.choices.changes, selection.selectedPaths)
      });
      if (closed) { void current.sender.call('cancel', { id: current.meta.id }).catch(() => {}); return; }
      diffState = null;
      const syncRetrySpec = {
        ...baseSpec,
        kind: 'sync',
        title: row.title,
        syncDirection: current.pull ? 'pull' : 'push',
        localDir: current.localDir,
        remoteDir: current.remoteDir,
        selection,
        excludedFiles: baseSpec.excludedFiles || baseSpec.selection?.excludedFiles || [],
        includeGit: false,
        includeBuild: includeBuild.checked,
        includeSecrets: includeSecrets.checked,
        transport: transport.value,
        manualAddress: lanInput.value.trim()
      };
      const receiverDir = current.pull ? current.localDir : current.remoteDir;
      const handle = copyTasks.startTask({
        ownerId: row.id,
        title: row.title,
        targetMachine: row.targetMachine || baseSpec.destLabel || '',
        sourceClient: baseSpec.sourceClient || '',
        targetClient: baseSpec.targetClient || '',
        sourceRoot: current.localDir,
        withFiles: true,
        syncDirection: current.pull ? 'pull' : 'push',
        unchangedFiles: current.meta.unchangedFiles || 0,
        unchangedBytes: current.meta.unchangedBytes || 0,
        totalBytes: current.meta.bytes || 0,
        totalFiles: current.meta.files || 0,
        totalThreads: 0,
        initialTransport: transport.value === 'relay' ? 'relay' : 'lan',
        retrySpec: syncRetrySpec,
        connection: current.targetConn,
        extraClose: current.localPinned.close,
        run: (onProgress, signal) => transferParts(current.sender.call, current.receiver, current.meta, {
          directory: receiverDir,
          syncMode: 'incremental',
          transport: transport.value,
          manualAddress: lanInput.value.trim(),
          compress: true
        }, onProgress, signal)
      });
      void handle.promise.catch(() => {});
      onBackground?.();
    } catch (error) {
      clearDiff();
      status.textContent = error?.message || '同步准备失败。';
      submit.textContent = '比对差异';
    } finally {
      fields.disabled = review.disabled = false;
      submit.disabled = !valid;
    }
  };
}
