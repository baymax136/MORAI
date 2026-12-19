(() => {
  const native = (method, options = {}) => window.Capacitor.nativePromise('Morai', method, options);
  const relayOrigin = 'https://morai.huivos.com';
  function ready() {
    const launch = document.getElementById('android-launch');
    if (!launch || launch.classList.contains('leaving')) return;
    launch.classList.add('leaving');
    setTimeout(() => launch.remove(), 240);
  }
  window.__moraiAndroid = {
    ready,
    relayOrigin,
    setStatusBarTheme: scheme => {
      // Capacitor names the style after the background, not the icons.
      window.Capacitor.nativePromise('SystemBars', 'setStyle', {
        bar: 'StatusBar', style: scheme === 'dark' ? 'DARK' : 'LIGHT'
      }).catch(error => console.warn('无法设置状态栏主题', error));
    },
    dictationAvailable: async () => (await native('dictationAvailable')).available,
    allowDictation: async () => (await native('checkPermissions')).microphone === 'granted' ||
      (await native('requestPermissions', { permissions: ['microphone'] })).microphone === 'granted',
    speechModels: () => native('speechModels'),
    warmSpeechModel: model => native('warmSpeechModel', { model }),
    manageSpeechModel: (action, model) => native('manageSpeechModel', { action, model }),
    listenLocal: async (options, message) => {
      const id = crypto.randomUUID();
      const listener = window.Capacitor.addListener('Morai', 'phoneSpeech', event => {
        if (event?.id === id) message(event);
      });
      try { return await native('listenLocal', { ...options, id }); }
      finally { listener.remove(); }
    },
    dictate: async ({ partial, hotwords = [] } = {}) => {
      const id = crypto.randomUUID();
      const listener = partial && window.Capacitor.addListener('Morai', 'dictationPartial', event => {
        if (event?.id === id && event.text) partial(event.text);
      });
      try { return (await native('dictate', { id, partial: Boolean(partial), hotwords })).text; }
      finally { listener?.remove(); }
    },
    stopDictation: cancel => native('stopDictation', { cancel }),
    measureRelay: async origin => (await native('measureRelay', { origin })).ms,
    deviceVoice: async (machine, value) => (await native('deviceVoice', { machine, value })).value,
    requestSpeech: async ({ url, headers, body }) => {
      const result = await window.Capacitor.nativePromise('CapacitorHttp', 'request', {
        url, method: 'POST', headers, data: body, responseType: 'arraybuffer',
        disableRedirects: true, connectTimeout: 5000, readTimeout: 20000
      });
      if (result.status !== 200 || typeof result.data !== 'string' || !result.data) {
        throw new Error('云端语音请求失败（HTTP ' + result.status + '）');
      }
      return new Blob([Uint8Array.from(atob(result.data), c => c.charCodeAt(0))], { type: 'audio/mpeg' });
    },
    openDirect: url => native('openDirect', { url }),
    directActivity: origin => native('directActivity', { origin }),
    streamDirectActivity(origin, receive, lost) {
      const id = crypto.randomUUID();
      const listener = window.Capacitor.addListener('Morai', 'activity:' + id, event => receive(event.data));
      void native('directActivity', { origin, id }).then(lost, lost);
      return {
        close() {
          void listener.remove();
          void native('stopDirectActivity', { origin, id }).catch(() => {});
        }
      };
    },
    scan: async () => {
      const result = await window.Capacitor.nativePromise('CapacitorBarcodeScanner', 'scanBarcode', {
        hint: 0, scanInstructions: '扫描电脑 MORAI 的配对二维码', cameraDirection: 1, scanOrientation: 1,
        scanButton: false, android: { scanningLibrary: 'zxing' }
      });
      return result.ScanResult;
    },
    relayRequest: async (path, options = {}) => {
      const result = await native('relayRequest', { path, method: options.method || 'GET', body: options.body });
      if (result.status >= 400) throw Object.assign(new Error(result.data.error || `中继请求失败（HTTP ${result.status}）`), {
        status: result.status, code: result.data.code || ''
      });
      return result.data;
    },
    loadIdentity: async () => (await native('readIdentity')).value,
    saveIdentity: value => native('writeIdentity', { value })
  };

  document.addEventListener('DOMContentLoaded', () => {
    try {
      if (localStorage.getItem('morai:relay:active-host:v1')) document.getElementById('android-launch')?.remove();
    } catch {}
    setTimeout(ready, 3500);
    const pairing = document.getElementById('pairing');
    const mark = pairing?.querySelector('.pairing-mark');
    if (mark) {
      const orbit = document.createElement('div');
      orbit.className = 'android-orbit';
      mark.replaceWith(orbit);
      mark.src = '/morai-signal.svg';
      orbit.append(mark);
      const brand = document.createElement('strong');
      brand.className = 'android-brand';
      brand.textContent = 'MORAI';
      orbit.after(brand);
    }
    pairing?.querySelectorAll('a[href="/portal"]').forEach(link => { link.href = relayOrigin + '/portal'; });
    const pet = document.createElement('button');
    pet.type = 'button';
    pet.className = 'action-button';
    pet.textContent = '桌宠悬浮';
    pet.addEventListener('click', () => void native('openPetSettings'));
    document.querySelector('.config-head-actions')?.prepend(pet);
    for (const parent of [document.querySelector('.config-head-actions'), pairing]) {
      const update = document.createElement('button');
      update.type = 'button';
      update.className = parent === pairing ? 'android-check-update' : 'action-button';
      update.textContent = '检查更新';
      update.addEventListener('click', () => void native('checkUpdate'));
      parent?.append(update);
    }
  });
})();
