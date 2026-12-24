const endpoint = '/api/configuration/transfer';
const backupEndpoint = endpoint + '/backup';
const maxFileBytes = 4 * 1024 * 1024;
const groupNames = {
  settings: '常规设置', accounts: '客户端账号与登录凭证', keys: '云端服务、API 密钥和 MCP', pairing: '配对码与设备授权'
};
const sectionNames = {
  ui: '使用偏好', clientDefaults: '普通账号与聚合的新会话默认模型、推理强度及速度', speech: '语音转写',
  tts: '语音输出', translation: '翻译引擎'
};
const byId = id => document.getElementById(id);
const resultText = result => [
  '已应用「' + result.applied.map(key => groupNames[key] || sectionNames[key]).join('、') + '」。',
  ...result.skipped
].join(' ');

function describe(profile) {
  if (profile?.format !== 'morai-configuration' || profile?.version !== 1 ||
      !profile.settings || typeof profile.settings !== 'object' || Array.isArray(profile.settings)) {
    throw new Error('请选择 MORAI 导出的第 1 版配置文件。');
  }
  const sections = Object.keys(sectionNames).filter(key => Object.hasOwn(profile.settings, key));
  if (!sections.length) throw new Error('配置文件没有可导入的设置。');
  return sections.map(key => sectionNames[key]).join('、');
}

export function installConfigurationTransfer(api, { destinations, flushPreferences, onApplied, report }) {
  const status = byId('config-transfer-status');
  const fileInput = byId('config-transfer-file');
  const target = byId('config-transfer-target');
  const send = byId('config-transfer-send');
  const copyBackup = byId('config-transfer-copy-backup');
  const backupPassword = byId('config-backup-password');
  const restore = byId('config-restore-options');
  const restorePassword = byId('config-restore-password');
  const restoreGroups = byId('config-restore-groups');
  const restoreNote = byId('config-restore-note');
  const preview = byId('config-transfer-preview');
  const apply = byId('config-transfer-apply');
  const download = byId('config-transfer-download');
  const saveBackup = byId('config-transfer-save');
  const exportStatus = byId('config-transfer-export-status');
  let targets = new Map();
  let incoming;
  let receiving;
  let stopWaiting;
  const supportedOrigin = url => url.protocol === 'https:' ||
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const hasProtectedConnection = () => supportedOrigin(location) || window.__moraiRelay?.active === true;
  const chosen = name => [...document.querySelectorAll('input[name="' + name + '"]:checked')].map(input => input.value);
  function assertProtected() {
    if (!hasProtectedConnection()) throw new Error('请通过电脑本机管理入口、HTTPS 或加密中继处理全量备份。');
  }
  function exportOptions() {
    assertProtected();
    const groups = chosen('config-backup-group');
    const password = backupPassword.value;
    if (!groups.length) throw new Error('请至少选择一组配置。');
    if (password.length < 12 || password.length > 128 || !password.trim()) {
      throw new Error('请输入 12 至 128 个字符的备份密码。');
    }
    return { action: 'export', groups, password };
  }
  function updateCopyButtons() {
    send.disabled = copyBackup.disabled = !target.value;
  }
  function resetRestore() {
    incoming = undefined;
    restorePassword.value = '';
    restoreGroups.replaceChildren();
    restoreNote.hidden = restore.hidden = apply.hidden = true;
  }

  function refreshTargets() {
    const selected = target.value;
    targets = new Map(destinations().map(entry => [entry.id, entry]));
    target.replaceChildren(new Option(targets.size ? '请选择目标电脑' : '暂无其他已连接的电脑', ''),
      ...[...targets.values()].map(entry => new Option(entry.label, entry.id)));
    if (targets.has(selected)) target.value = selected;
    target.disabled = !targets.size;
    updateCopyButtons();
  }

  async function exportProfile() {
    if (flushPreferences) await flushPreferences();
    const profile = await api(endpoint);
    describe(profile);
    return profile;
  }

  function prepare(profile, sender) {
    resetRestore();
    if (profile?.format === 'morai-encrypted-configuration' && profile?.version === 2) {
      incoming = { profile, sender, encrypted: true };
      restore.hidden = false;
      status.textContent = '输入备份密码后，可选择要覆盖的配置。';
      return;
    }
    const summary = describe(profile);
    incoming = { profile, sender };
    apply.hidden = false;
    status.textContent = '可应用「' + summary + '」，同名设置将被覆盖。';
  }

  preview.addEventListener('click', async () => {
    if (!incoming?.encrypted) return;
    const operation = incoming;
    restoreGroups.replaceChildren();
    restoreNote.hidden = apply.hidden = true;
    preview.disabled = true;
    try {
      assertProtected();
      const result = await api(backupEndpoint, { action: 'preview', backup: operation.profile, password: restorePassword.value });
      if (incoming !== operation) return;
      for (const group of result.groups) {
        if (!Object.hasOwn(groupNames, group)) continue;
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.name = 'config-restore-group';
        input.value = group;
        input.checked = group === 'settings';
        const label = document.createElement('label');
        label.append(input, groupNames[group]);
        restoreGroups.append(label);
      }
      restoreNote.hidden = apply.hidden = false;
      status.textContent = '请选择要覆盖的配置。';
    } catch (error) { report(error); }
    finally { preview.disabled = false; }
  });

  const params = new URLSearchParams(location.search);
  const operation = params.get('configTransfer');
  const openerOrigin = params.get('source');
  if (location.pathname === '/settings' && window.opener && /^[a-f0-9]{32}$/.test(operation || '')) {
    try {
      const url = new URL(openerOrigin);
      if (['http:', 'https:'].includes(url.protocol) && url.origin === openerOrigin) {
        receiving = { operation, opener: window.opener, origin: openerOrigin };
        const accept = event => {
          if (event.source !== receiving.opener || event.origin !== receiving.origin ||
              event.data?.operation !== operation || event.data?.type !== 'morai-config-profile') return;
          window.removeEventListener('message', accept);
          try { prepare(event.data.profile, receiving); }
          catch (error) { report(error); }
          params.delete('configTransfer');
          params.delete('source');
          const query = params.toString();
          history.replaceState(history.state, '', location.pathname + (query ? '?' + query : '') + location.hash);
        };
        window.addEventListener('message', accept);
        receiving.opener.postMessage({ type: 'morai-config-ready', operation }, receiving.origin);
      }
    } catch { /* A file can still be imported directly. */ }
  }

  download.addEventListener('click', async () => {
    download.disabled = true;
    if (saveBackup.href) URL.revokeObjectURL(saveBackup.href);
    saveBackup.removeAttribute('href');
    saveBackup.hidden = true;
    let signal;
    try {
      const options = exportOptions();
      exportStatus.textContent = '正在生成加密备份…';
      if (flushPreferences) await flushPreferences();
      signal = AbortSignal.timeout?.(120_000);
      const profile = await api(backupEndpoint, options, { signal });
      signal?.throwIfAborted();
      if (profile?.format !== 'morai-encrypted-configuration' || profile?.version !== 2) {
        throw new Error('电脑端没有返回有效的加密备份，请重新连接后重试。');
      }
      saveBackup.href = URL.createObjectURL(new Blob([JSON.stringify(profile, null, 2) + '\n'], { type: 'application/json' }));
      saveBackup.hidden = false;
      backupPassword.value = '';
      const canAutoSave = navigator.userActivation?.isActive ?? true;
      exportStatus.textContent = canAutoSave
        ? '备份已生成。若浏览器没有自动下载，请点「保存加密备份」。'
        : '备份已生成，请点「保存加密备份」。';
      if (canAutoSave) saveBackup.click();
    } catch (error) {
      exportStatus.textContent = '';
      report(signal?.aborted ? new Error('生成加密备份超时，请检查电脑端连接后重试。') : error, exportStatus.id);
    }
    finally { download.disabled = false; }
  });

  byId('config-transfer-import').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    resetRestore();
    try {
      if (file.size > maxFileBytes) throw new Error('配置文件超过大小限制。');
      let profile;
      try { profile = JSON.parse(await file.text()); }
      catch { throw new Error('配置文件不是有效的 JSON。'); }
      prepare(profile);
    } catch (error) { report(error); }
  });

  apply.addEventListener('click', async () => {
    if (!incoming) return;
    const { profile, sender, encrypted } = incoming;
    apply.disabled = true;
    try {
      let result;
      if (encrypted) {
        assertProtected();
        const groups = chosen('config-restore-group');
        if (!groups.length) throw new Error('请先勾选要覆盖的配置。');
        result = await api(backupEndpoint, { action: 'restore', backup: profile, groups, password: restorePassword.value });
      } else result = await api(endpoint, profile);
      resetRestore();
      if (sender) {
        sender.opener.postMessage({ type: 'morai-config-applied', operation: sender.operation, result }, sender.origin);
      }
      status.textContent = resultText(result);
      await onApplied();
    } catch (error) { report(error); }
    finally { apply.disabled = false; }
  });

  target.addEventListener('change', updateCopyButtons);
  send.addEventListener('click', () => void copyToTarget(false));
  copyBackup.addEventListener('click', () => void copyToTarget(true));

  async function copyToTarget(encrypted) {
    const destination = targets.get(target.value);
    if (!destination) return;
    let options;
    if (encrypted) {
      try {
        options = exportOptions();
        if (destination.origin && !supportedOrigin(new URL(destination.origin))) {
          throw new Error('目标电脑使用的是 HTTP 局域网入口。请通过 HTTPS、加密中继，或在目标电脑的本机管理页导入备份。');
        }
      } catch (error) { report(error); return; }
    }
    async function outgoing() {
      if (!encrypted) return exportProfile();
      if (flushPreferences) await flushPreferences();
      return api(backupEndpoint, options);
    }
    stopWaiting?.();
    if (destination.origin) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
      const url = new URL('/settings', destination.origin);
      url.hash = 'config-transfer';
      url.searchParams.set('configTransfer', id);
      url.searchParams.set('source', location.origin);
      const popup = window.open(url.href, '_blank');
      if (!popup) {
        status.textContent = '浏览器拦截了目标设置窗口，可导出配置文件后在目标电脑导入。';
        return;
      }
      let forwarded = false;
      let timeout;
      const receive = async event => {
        if (event.source !== popup || event.origin !== url.origin || event.data?.operation !== id) return;
        if (event.data.type === 'morai-config-ready' && !forwarded) {
          forwarded = true;
          try {
            const profile = await outgoing();
            if (encrypted) backupPassword.value = '';
            popup.postMessage({ type: 'morai-config-profile', operation: id, profile }, url.origin);
            status.textContent = '配置已送达，请在目标设置窗口解锁并应用。';
          } catch (error) { stop(); report(error); }
        } else if (event.data.type === 'morai-config-applied' && forwarded) {
          stop();
          status.textContent = '「' + destination.label + '」' + resultText(event.data.result);
        }
      };
      const stop = () => {
        clearTimeout(timeout);
        window.removeEventListener('message', receive);
        if (stopWaiting === stop) stopWaiting = undefined;
      };
      stopWaiting = stop;
      window.addEventListener('message', receive);
      timeout = setTimeout(() => {
        stop();
        if (!forwarded) status.textContent = '目标窗口没有响应，可导出配置文件后在目标电脑导入。';
      }, 5 * 60_000);
      status.textContent = '正在打开目标电脑的配置中心…';
      return;
    }
    send.disabled = copyBackup.disabled = true;
    status.textContent = '正在应用到「' + destination.label + '」…';
    try {
      const profile = await outgoing();
      const result = encrypted
        ? await destination.apply({ action: 'restore', backup: profile, password: options.password, groups: options.groups }, { backup: true })
        : await destination.apply(profile);
      if (encrypted) backupPassword.value = '';
      status.textContent = '「' + destination.label + '」' + resultText(result);
    } catch (error) {
      // A remote permission failure must not lock the current computer's settings.
      report(new Error(error.message));
    } finally { updateCopyButtons(); }
  }

  return { refreshTargets };
}
