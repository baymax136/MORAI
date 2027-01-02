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

export function installConfigurationTransfer(api, { flushPreferences, browserSettings, onApplied, report }) {
  const status = byId('config-transfer-status');
  const fileInput = byId('config-transfer-file');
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
  let incoming;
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
    const browser = groups.includes('settings') ? browserSettings?.() : undefined;
    return { action: 'export', groups, password, ...(browser && { browser }) };
  }
  function resetRestore() {
    incoming = undefined;
    restorePassword.value = '';
    restoreGroups.replaceChildren();
    restoreNote.hidden = restore.hidden = apply.hidden = true;
  }

  function prepare(profile) {
    resetRestore();
    if (profile?.format === 'morai-encrypted-configuration' && profile?.version === 2) {
      incoming = { profile, encrypted: true };
      restore.hidden = false;
      status.textContent = '输入备份密码后，可选择要覆盖的配置。';
      return;
    }
    const summary = describe(profile);
    incoming = { profile };
    apply.hidden = false;
    status.textContent = '可应用「' + summary + '」，同名设置将被覆盖。';
  }

  restorePassword.addEventListener('input', () => {
    restoreGroups.replaceChildren();
    restoreNote.hidden = apply.hidden = true;
  });
  preview.addEventListener('click', async () => {
    if (!incoming?.encrypted) return;
    const operation = incoming;
    restoreGroups.replaceChildren();
    restoreNote.hidden = apply.hidden = true;
    preview.disabled = restorePassword.disabled = true;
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
        input.checked = true;
        const label = document.createElement('label');
        label.append(input, groupNames[group]);
        restoreGroups.append(label);
      }
      restoreNote.hidden = apply.hidden = false;
      operation.missing = result.missing || [];
      status.textContent = '已选中全部备份内容，可取消不需要恢复的项目。';
    } catch (error) { report(error); }
    finally { preview.disabled = restorePassword.disabled = false; }
  });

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

  async function installMissing(models, operation) {
    if (!models?.length) return true;
    const dialog = byId('config-backup-models');
    dialog.querySelector('ul').replaceChildren(...models.map(model => {
      const row = document.createElement('li');
      row.textContent = model.name + (model.size ? '（' + model.size + '）' : '');
      return row;
    }));
    dialog.returnValue = 'cancel';
    await new Promise(resolve => {
      dialog.addEventListener('close', resolve, { once: true });
      dialog.showModal();
    });
    if (dialog.returnValue !== 'install') return dialog.returnValue === 'skip';
    for (const model of [...models]) {
      if (incoming !== operation) return false;
      const key = model.kind === 'tts' ? 'tts' : 'speech';
      const path = '/api/configuration/' + key + '/local';
      const action = { punct: 'punct-install', refine: 'refine-install', speech: 'install', tts: 'install' }[model.kind];
      const ready = local => model.kind === 'punct' ? local.punctuation?.installed :
        model.kind === 'refine' ? local.installedExtras?.includes(model.id) :
        local.models?.some(item => item.id === model.id && item.installed);
      status.textContent = '正在安装 ' + model.name + '，请保持页面打开。';
      let local = (await api(path))[key].local;
      if (!ready(local)) {
        if (local.installing) throw Error('正在安装其他模型，请稍后重试。');
        local = (await api(path + '/' + action, { modelId: model.id, autoEnable: false, includePunctuation: false }))[key].local;
        while (local.installing) {
          await new Promise(resolve => setTimeout(resolve, 1200));
          if (incoming !== operation) return false;
          local = (await api(path))[key].local;
        }
        if (!ready(local)) throw Error(local.error || model.name + ' 安装未完成，请重试或跳过安装。');
      }
      models.shift();
    }
    return true;
  }

  apply.addEventListener('click', async () => {
    if (!incoming) return;
    const { profile, encrypted } = incoming;
    const operation = incoming;
    apply.disabled = preview.disabled = restore.disabled = byId('config-transfer-import').disabled = true;
    try {
      let result;
      if (encrypted) {
        assertProtected();
        const groups = chosen('config-restore-group');
        if (!groups.length) throw new Error('请先勾选要覆盖的配置。');
        if ((groups.includes('keys') || groups.includes('settings')) && !await installMissing(operation.missing, operation)) return;
        status.textContent = '正在恢复配置…';
        result = await api(backupEndpoint, { action: 'restore', backup: profile, groups, password: restorePassword.value });
      } else {
        const { missing } = await api(endpoint + '/models', profile);
        if (!await installMissing(missing, operation)) return;
        result = await api(endpoint, profile);
      }
      resetRestore();
      status.textContent = resultText(result);
      await onApplied?.(result);
    } catch (error) { report(error); }
    finally { apply.disabled = preview.disabled = restore.disabled = byId('config-transfer-import').disabled = false; }
  });
}
