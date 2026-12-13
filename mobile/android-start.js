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
    openDirect: url => native('openDirect', { url }),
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
