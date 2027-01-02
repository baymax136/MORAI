import { hostLabel, hostBundle, tiers } from '../public/speech-strategy.js';

function speechSelection(speech) {
  const plans = tiers.map(({ id, title }) => {
    const { label, missing, config, download } = hostBundle(id, speech);
    const active = speech.mode === 'local-stream' && speech.route?.engine === config.localEngine &&
      (config.localEngine === 'voice3' ? speech.voice3Mode === config.voice3Mode :
        ['localModel', 'refineMode', 'localOnly', 'polishEnabled', 'autoFormat', 'autoFixTypos'].every(key => speech[key] === config[key]));
    return { id, title, label, missing, active, download };
  });
  const progress = speech.local?.installing;
  return { plans, label: hostLabel(speech.route), revision: speech.revision, installing: Boolean(progress),
    bundles: speech.bundles, progress: progress?.bundle && progress.bundle + ' · ' + (progress.percent || 0) + '%',
    error: speech.local?.error };
}

export function createConfigurationClient(getManagementUrl) {
  let cookie;
  let unlockedFor;

  async function unlock() {
    const managementUrl = getManagementUrl();
    if (!managementUrl) throw new Error('请先启动 MORAI 服务，再修改网络与配对设置。');
    const url = new URL(managementUrl);
    const key = new URLSearchParams(url.hash.slice(1)).get('manage');
    if (!key) throw new Error('当前管理凭据不可用，请重启 MORAI 后重试。');
    if (unlockedFor !== managementUrl) {
      cookie = undefined;
      unlockedFor = managementUrl;
    }
    if (cookie) return url.origin;
    const response = await fetch(url.origin + '/api/configuration/unlock', {
      method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ key })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '无法解锁桌面配置。');
    cookie = response.headers.get('set-cookie')?.split(';')[0];
    if (!cookie) throw new Error('配置服务未返回管理会话。');
    return url.origin;
  }

  async function request(path, options = {}, retry = true) {
    const origin = await unlock();
    const response = await fetch(origin + path, {
      method: options.method || 'GET',
      headers: { Origin: origin, cookie, ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal
    });
    if (response.status === 401 && retry) {
      cookie = undefined;
      return request(path, options, false);
    }
    const contentType = response.headers.get('content-type') || '';
    const result = contentType.startsWith('image/png') ? Buffer.from(await response.arrayBuffer()) :
      await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '配置操作失败。');
    return result;
  }

  async function withRelayQr(relay, fallbackPairingCode = '') {
    if (!relay?.config?.relays?.length) return relay;
    const accountDirect = Boolean(relay.usesPersonalKey);
    const pairingCode = accountDirect ? '' : (relay.pairingCode || fallbackPairingCode || '');
    const pairingUrls = Array.isArray(relay.pairingUrls) ? relay.pairingUrls : [];
    const relayEndpoints = await Promise.all(relay.config.relays.map(async origin => {
      const pairingUrl = pairingUrls.find(item => item.origin === origin)?.url || '';
      if (!relay.config.enabled) {
        return { label: `公网 E2EE ${new URL(origin).host}`, origin, pairingUrl, pairingCode, accountDirect, qrCode: '', qrError: '公网中继未启用' };
      }
      try {
        const png = await request('/api/configuration/relay/qr?' + new URLSearchParams({ origin }));
        return {
          label: `公网 E2EE ${new URL(origin).host}`,
          origin,
          pairingUrl,
          pairingCode,
          accountDirect,
          qrCode: 'data:image/png;base64,' + png.toString('base64')
        };
      } catch (error) {
        return {
          label: `公网 E2EE ${new URL(origin).host}`,
          origin,
          pairingUrl,
          pairingCode,
          accountDirect,
          qrCode: '',
          qrError: error.message
        };
      }
    }));
    return { ...relay, pairingCode, accountDirect, endpoints: relayEndpoints };
  }

  async function withQr(result) {
    // The first endpoint is also used to manage the service. A phone cannot
    // use a QR code pointing to the computer's loopback address.
    const pairable = result.localOnly ? result.endpoints.slice(1) : result.endpoints;
    const endpoints = await Promise.all(pairable.map(async endpoint => {
      try {
        const png = await request('/api/configuration/qr?' + new URLSearchParams({ origin: endpoint.origin }));
        return { ...endpoint, qrCode: 'data:image/png;base64,' + png.toString('base64') };
      } catch (error) {
        return { ...endpoint, qrCode: '', qrError: error.message };
      }
    }));
    const fallbackCode = result.endpoints.find(e => e.pairingCode)?.pairingCode || '';
    const relay = result.relay ? await withRelayQr(result.relay, fallbackCode) : undefined;
    return {
      ...result,
      endpoints,
      ...(relay ? { relay } : {})
    };
  }

  // The launcher refreshes QR codes on startup. The full settings view also
  // reads project files, which can trigger macOS folder permission prompts.
  function networkView(path, body) {
    return request(path + '?view=network', body ? { method: 'POST', body } : {}).then(withQr);
  }

  return {
    view: () => networkView('/api/configuration'),
    software: body => request('/api/configuration/software', body ? { method: 'POST', body } : {}),
    softwareAlerts: () => request('/api/configuration/software?alerts=1'),
    codexDialog: choice => choice ? request('/api/control/prompt/resolve?threadId=' + encodeURIComponent(choice.threadId), {
      method: 'POST', body: { operation: choice.operation, version: choice.version, buttonId: choice.buttonId,
        automatic: choice.automatic === true }, signal: AbortSignal.timeout(8000)
    }) : request('/api/control/prompt/current', { signal: AbortSignal.timeout(8000) }),
    primaryStatus: refresh => request('/api/configuration/primary', {
      ...(refresh === true ? { method: 'POST', body: { action: 'refresh' } } : {}),
      signal: AbortSignal.timeout(15000)
    }),
    desktopUpdate: (action, batch) => request('/api/configuration/desktop-updates/local', {
      method: 'POST', body: { action, batch }, signal: AbortSignal.timeout(12000)
    }),
    async speechPlans() {
      const { speech, following } = await request('/api/configuration/speech/local');
      return { ...speechSelection(speech), following };
    },
    async applySpeechPlan(id, revision) {
      const { speech, following } = await request('/api/configuration/speech/local');
      if (following?.includes('speech')) throw Error('已经随主机更新');
      if (revision !== speech.revision || !revision) throw Error('方案已变化，请刷新后重试。');
      const { config, missing } = hostBundle(id, speech);
      if (speech.bundles) {
        const next = await request('/api/configuration/speech', { method: 'POST', body: { bundle: id, revision } });
        return { ...speechSelection(next.speech), following };
      }
      if (missing.length || speech.local?.installing) throw Error('请先在语音中心完成模型下载。');
      const next = await request('/api/configuration/speech', { method: 'POST', body: { ...config, revision } });
      return { ...speechSelection(next.speech), following };
    },
    save: (revision, config) => networkView('/api/configuration', { revision, config }),
    pair: (action, revision, code) => networkView('/api/configuration/long-pairing', {
      action, revision, ...(action === 'set' ? { code } : {})
    }),
    longCode: () => request('/api/configuration/long-code'),
    relayGet: () => request('/api/configuration/relay').then(async res => ({ ...res, relay: await withRelayQr(res.relay) })),
    relaySave: payload => request('/api/configuration/relay', { method: 'POST', body: payload }).then(async res => ({ ...res, relay: await withRelayQr(res.relay) })),
    relayRevokeDevice: id => request('/api/configuration/relay/devices/revoke', { method: 'POST', body: { id } }).then(async res => ({ ...res, relay: await withRelayQr(res.relay) })),
    relayDeleteDevice: id => request('/api/configuration/relay/devices/delete', { method: 'POST', body: { id } }).then(async res => ({ ...res, relay: await withRelayQr(res.relay) })),
    relayRotateIdentity: () => request('/api/configuration/relay/rotate-identity', { method: 'POST', body: {} }).then(async res => ({ ...res, relay: await withRelayQr(res.relay) }))
  };
}
