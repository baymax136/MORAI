(() => {
  const native = (method, options = {}) => window.Capacitor.nativePromise('Morai', method, options);
  const relayOrigin = 'https://morai.huivos.com';
  window.__moraiAndroid = {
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
    const pairing = document.getElementById('pairing');
    pairing?.querySelectorAll('a[href="/portal"]').forEach(link => { link.href = relayOrigin + '/portal'; });
    const pet = document.createElement('button');
    pet.type = 'button';
    pet.className = 'action-button';
    pet.textContent = '桌宠悬浮';
    pet.addEventListener('click', () => void native('openPetSettings'));
    document.querySelector('.config-head-actions')?.prepend(pet);
  });
})();
