import { dismissibleError } from './error-text.js';
import { BUILTIN_RELAY_ORIGINS, canonicalRelayOrigin } from './relay-origins.mjs?v=landing-1';

function scannedCredentials(value) {
  const text = value.trim();
  if (/^(?:[A-Z2-9]{12}|[A-Z2-9]{20})$/i.test(text.replace(/[\s-]/g, ''))) return { code: text };
  let url;
  try { url = new URL(text); } catch { /* A QR code can contain arbitrary text. */ }
  const hashParams = url && new URLSearchParams(url.hash.slice(1));
  const mrelay = hashParams?.get('mrelay');
  if (mrelay && ['http:', 'https:'].includes(url.protocol)) {
    if (window.__moraiRelay?.active) return { code: text };
    const origin = canonicalRelayOrigin(url.origin);
    if (origin !== url.origin) url.host = new URL(origin).host;
    return { machineLink: url.href };
  }
  const key = hashParams?.get('pair');
  if (!key || !['http:', 'https:'].includes(url.protocol)) throw new Error('这个二维码没有 MORAI 配对信息。');
  if (url.origin !== location.origin) {
    return { machineLink: url.href };
  }
  return { key };
}

const savedCode = 'morai:pairing-code';
let decoder;

function loadDecoder() {
  if (decoder) return decoder;
  decoder = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/jsqr.js';
    const fail = () => {
      script.remove();
      decoder = undefined;
      reject(new Error('扫码组件加载失败，请重试或输入配对码。'));
    };
    script.onload = () => typeof window.jsQR === 'function' ? resolve(window.jsQR) : fail();
    script.onerror = fail;
    document.head.append(script);
  });
  return decoder;
}

export function installPairing(authenticate, onReady, onMachineLink, onVisibilityChange) {
  const byId = id => document.getElementById(id);
  const screen = byId('pairing-screen');
  const panel = byId('pairing');
  const titleEl = byId('pairing-title');
  const subtitleEl = byId('pairing-subtitle');
  const lanPane = byId('pairing-lan-pane');
  const relayPane = byId('pairing-relay-pane');
  const relayTabs = byId('relay-pair-tabs');
  const form = byId('pairing-form');
  const submit = byId('pairing-submit');
  const code = byId('pairing-code');
  const remember = byId('pairing-remember');
  const feedback = byId('pairing-feedback');
  const scanOpen = byId('pair-scan-open');
  const relayScanOpen = byId('relay-scan-open');
  const relayLinkForm = byId('relay-link-form');
  const relayLinkInput = byId('relay-link-input');
  const relayAccountForm = byId('relay-account-form');
  const relayEmail = byId('relay-email');
  const relayPassword = byId('relay-password');
  const relayAccountSubmit = byId('relay-account-submit');
  const relayAuthToggle = byId('relay-auth-toggle');
  const relayAccountHosts = byId('relay-account-hosts');
  const relayUserEmail = byId('relay-user-email');
  const relayUserSub = byId('relay-user-sub');
  const relayHostsRefresh = byId('relay-hosts-refresh');
  const relayAccountLogout = byId('relay-account-logout');
  const relayNewKeyBox = byId('relay-new-key-box');
  const relayNewKeyVal = byId('relay-new-key-val');
  const relayNewKeyCopy = byId('relay-new-key-copy');
  const relayHostList = byId('relay-host-list');
  const relayHostAuthBox = byId('relay-host-auth-box');
  const relayHostAuthTitle = byId('relay-host-auth-title');
  const relayHostAuthCode = byId('relay-host-auth-code');
  const relayHostAuthSubmit = byId('relay-host-auth-submit');
  const relayHostAuthScan = byId('relay-host-auth-scan');
  const relayHostAuthCancel = byId('relay-host-auth-cancel');
  const scan = byId('pair-scan');
  const video = byId('pair-scan-video');
  const scanFeedback = byId('pair-scan-feedback');
  const cameraButton = byId('pair-scan-camera');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const supportsCamera = Boolean(navigator.mediaDevices?.getUserMedia);
  let camera;
  let cameraRequest = 0;
  let scanTimer;
  let pairing = false;
  let relayRegisterMode = false;
  let relayTab = 'account';
  let relaySessionToken = '';
  let relayRelays = [];
  let pendingAuthHost = null;

  function report(element, message, error = false) {
    element.textContent = message;
    element.hidden = !message;
    element.dataset.error = error;
    if (message && error) dismissibleError(element, () => report(element, ''));
  }

  function stopCamera() {
    cameraRequest++;
    clearTimeout(scanTimer);
    camera?.getTracks().forEach(track => track.stop());
    camera = null;
    video.srcObject = null;
    video.hidden = true;
    cameraButton.hidden = !supportsCamera;
  }

  function decode(qr, source, width, height, maxSize) {
    if (!context) throw new Error('当前浏览器无法识别二维码，请输入配对码。');
    const scale = Math.min(1, maxSize / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    return qr(pixels.data, pixels.width, pixels.height)?.data ?? null;
  }

  async function connect(credentials) {
    if (pairing) return;
    const keepCode = remember.checked;
    pairing = submit.disabled = scanOpen.disabled = true;
    remember.disabled = true;
    if (scan.open) {
      stopCamera();
      report(scanFeedback, '正在配对…');
    } else {
      report(feedback, '正在配对…');
    }
    try {
      await authenticate(credentials);
      try {
        if (!keepCode) localStorage.removeItem(savedCode);
        else if (credentials.code) localStorage.setItem(savedCode, credentials.code);
      } catch { /* Pairing still works when browser storage is unavailable. */ }
      if (scan.open) scan.close();
      await onReady();
    } catch (error) {
      report(scan.open ? scanFeedback : feedback, error.message, true);
    } finally {
      pairing = submit.disabled = scanOpen.disabled = false;
      remember.disabled = false;
    }
  }

  async function acceptScan(value) {
    stopCamera();
    try {
      const credentials = scannedCredentials(value);
      if (credentials.machineLink) {
        await onMachineLink(credentials.machineLink);
        scan.close();
      } else void connect(credentials);
    } catch (error) {
      report(scanFeedback, error.message, true);
    }
  }

  async function startCamera() {
    if (!supportsCamera || pairing || camera) return;
    const request = ++cameraRequest;
    cameraButton.hidden = true;
    report(scanFeedback, '正在打开摄像头…');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }
      });
      if (!scan.open || request !== cameraRequest) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      camera = stream;
      video.srcObject = stream;
      video.hidden = false;
      await video.play();
      if (request !== cameraRequest) return;
      report(scanFeedback, '正在加载扫码组件…');
      const qr = await loadDecoder();
      if (request !== cameraRequest) return;
      report(scanFeedback, '将摄像头对准电脑管理页中对应地址的二维码。');
      const tick = () => {
        if (!scan.open || request !== cameraRequest) return;
        let value;
        try {
          if (video.videoWidth && video.videoHeight) value = decode(qr, video, video.videoWidth, video.videoHeight, 960);
        } catch (error) {
          stopCamera();
          report(scanFeedback, error.message, true);
          return;
        }
        if (value) acceptScan(value);
        else scanTimer = setTimeout(tick, 180);
      };
      tick();
    } catch (error) {
      if (!scan.open || request !== cameraRequest) return;
      stopCamera();
      const message = error.message?.includes('扫码组件') ? error.message : '摄像头无法打开。可以拍照、选图，或返回输入配对码。';
      report(scanFeedback, message, true);
    }
  }

  async function scanImage(file) {
    if (!file || !scan.open || pairing) return;
    stopCamera();
    const request = cameraRequest;
    report(scanFeedback, '正在识别二维码…');
    const source = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = source;
      const [qr] = await Promise.all([loadDecoder(), image.decode()]);
      if (!scan.open || request !== cameraRequest) return;
      const value = decode(qr, image, image.naturalWidth, image.naturalHeight, 1600);
      if (!value) throw new Error('没识别到二维码，请选择清晰的二维码图片。');
      acceptScan(value);
    } catch (error) {
      if (scan.open && request === cameraRequest) report(scanFeedback, error.name === 'EncodingError' ? '图片无法读取，请换一张。' : error.message, true);
    } finally {
      URL.revokeObjectURL(source);
    }
  }

  function setRelayTab(nextTab) {
    relayTab = nextTab === 'scan' ? 'scan' : 'account';
    for (const btn of relayTabs.querySelectorAll('[data-relay-tab]')) {
      const selected = btn.dataset.relayTab === relayTab;
      btn.setAttribute('aria-selected', String(selected));
      btn.tabIndex = selected ? 0 : -1;
    }
    const accPanel = byId('relay-tab-account');
    const scanPanel = byId('relay-tab-scan');
    if (accPanel) accPanel.hidden = relayTab !== 'account';
    if (scanPanel) scanPanel.hidden = relayTab !== 'scan';
  }

  function syncRelayAuthMode() {
    if (!relayAccountSubmit || !relayAuthToggle) return;
    relayAccountSubmit.textContent = relayRegisterMode ? '注册并开通试用' : '登录并查找在线电脑';
    relayAuthToggle.textContent = relayRegisterMode ? '已有账号？返回登录' : '没有账号？免费注册';
    if (relayPassword) {
      relayPassword.autocomplete = relayRegisterMode ? 'new-password' : 'current-password';
    }
  }

  function formatSubStatus(user, sub) {
    if (!user) return '';
    if (sub && !sub.ok) return sub.message || '订阅已到期';
    if (user.expiresAt) {
      const date = new Date(user.expiresAt);
      if (!Number.isNaN(date.getTime())) {
        return `${user.plan || 'trial'} · 有效期至 ${date.toLocaleDateString('zh-CN')}`;
      }
    }
    return user.plan || '有效';
  }

  function openHostAuthBox(host, message = '') {
    pendingAuthHost = host;
    if (!relayHostAuthBox) return;
    relayHostAuthTitle.textContent = `首次连接「${host.machineName || 'MORAI'}」${host.fingerprint ? `（指纹 ${host.fingerprint}）` : ''}需要一次电脑端设备授权：`;
    relayHostAuthCode.value = '';
    relayHostAuthBox.hidden = false;
    report(feedback, message, Boolean(message));
    relayHostAuthCode.focus();
  }

  function closeHostAuthBox() {
    pendingAuthHost = null;
    if (relayHostAuthBox) relayHostAuthBox.hidden = true;
    if (relayHostAuthCode) relayHostAuthCode.value = '';
  }

  async function connectViaAccountHost(host, pairingCode = '') {
    const relay = window.__moraiRelay;
    if (!relay || pairing) return;
    pairing = true;
    if (relayHostAuthSubmit) relayHostAuthSubmit.disabled = true;
    report(feedback, `正在加密连接「${host.machineName || 'MORAI'}」…`);
    try {
      await relay.connectAccountHost({
        hostId: host.hostId,
        machineName: host.machineName,
        hostPublicKey: host.hostPublicKey,
        relays: relayRelays,
        sessionToken: relaySessionToken,
        pairingCode
      });
      closeHostAuthBox();
      await onReady();
    } catch (error) {
      if (error?.code === 'AUTH_REQUIRED' || error?.code === 'DEVICE_REVOKED') {
        openHostAuthBox(host, error.message || '当前浏览器尚未获该电脑授权，请输入一次电脑端配对码或改用扫码授权。');
      } else {
        report(feedback, error?.message || '连接电脑失败，请确认电脑端 MORAI 在线后重试。', true);
      }
    } finally {
      pairing = false;
      if (relayHostAuthSubmit) relayHostAuthSubmit.disabled = false;
    }
  }

  function renderOnlineHosts(data) {
    if (!relayHostList) return;
    relayAccountForm.hidden = true;
    relayAccountHosts.hidden = false;
    relayUserEmail.textContent = data?.user?.email || '已登录';
    relayUserSub.textContent = formatSubStatus(data?.user, data?.subscription);
    relaySessionToken = data?.relaySessionToken || '';
    relayRelays = Array.isArray(data?.relays) ? data.relays : [];

    const hosts = Array.isArray(data?.hosts) ? data.hosts : [];
    relayHostList.replaceChildren();
    if (data?.subscription && !data.subscription.ok) {
      const box = document.createElement('div');
      box.className = 'relay-host-empty';
      box.textContent = data.subscription.message || '当前订阅已到期，请前往用户中心续费或兑换订阅码。';
      relayHostList.append(box);
      return;
    }
    if (!hosts.length) {
      const empty = document.createElement('div');
      empty.className = 'relay-host-empty';
      empty.textContent = '名下暂无在线电脑。请先在电脑端 MORAI → 设置 → 公网安全中继 填入个人密钥并开启服务，然后点上方「刷新」。';
      relayHostList.append(empty);
      return;
    }
    for (const host of hosts) {
      const card = document.createElement('div');
      card.className = 'relay-host-card';
      const info = document.createElement('div');
      info.className = 'relay-host-info';
      const nameRow = document.createElement('div');
      nameRow.className = 'relay-host-name';
      const dot = document.createElement('span');
      dot.className = 'relay-host-dot';
      const title = document.createElement('span');
      title.textContent = host.machineName || 'MORAI';
      nameRow.append(dot, title);
      const fp = document.createElement('div');
      fp.className = 'relay-host-fp';
      fp.textContent = host.fingerprint ? `指纹 ${host.fingerprint}` : host.hostId.slice(0, 12);
      info.append(nameRow, fp);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'action-button primary';
      btn.textContent = '连接';
      btn.addEventListener('click', () => void connectViaAccountHost(host));
      card.append(info, btn);
      relayHostList.append(card);
    }
  }

  async function refreshRelayAccountHosts({ silent = false } = {}) {
    const relay = window.__moraiRelay;
    if (!relay?.active) return;
    if (relayHostsRefresh) relayHostsRefresh.disabled = true;
    try {
      const data = await relay.fetchOnlineHosts();
      renderOnlineHosts(data);
      if (!silent) report(feedback, '');
    } catch (error) {
      if (error?.status === 401 || error?.status === 503) {
        relayAccountHosts.hidden = true;
        relayAccountForm.hidden = false;
        closeHostAuthBox();
        if (error?.status === 503) {
          setRelayTab('scan');
        }
      } else if (!silent) {
        report(feedback, error?.message || '获取在线电脑列表失败。', true);
      }
    } finally {
      if (relayHostsRefresh) relayHostsRefresh.disabled = false;
    }
  }

  for (const btn of document.querySelectorAll('#relay-pair-tabs [data-relay-tab]')) {
    btn.addEventListener('click', () => {
      setRelayTab(btn.dataset.relayTab);
      report(feedback, '');
    });
  }

  relayAuthToggle?.addEventListener('click', () => {
    relayRegisterMode = !relayRegisterMode;
    syncRelayAuthMode();
    report(feedback, '');
  });

  relayTabs.addEventListener('keydown', event => {
    const next = ['ArrowLeft', 'ArrowRight'].includes(event.key)
      ? (relayTab === 'account' ? 'scan' : 'account')
      : { Home: 'account', End: 'scan' }[event.key];
    if (!next) return;
    event.preventDefault();
    setRelayTab(next);
    relayTabs.querySelector('[aria-selected="true"]').focus();
    report(feedback, '');
  });

  relayAccountForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const relay = window.__moraiRelay;
    if (!relay || pairing) return;
    const email = relayEmail.value.trim();
    const password = relayPassword.value;
    if (!email || !password) return;
    pairing = true;
    relayAccountSubmit.disabled = true;
    report(feedback, relayRegisterMode ? '正在注册账号…' : '正在登录…');
    try {
      if (relayRegisterMode) {
        const res = await relay.accountRegister({ email, password });
        if (res.relayKey && relayNewKeyBox && relayNewKeyVal) {
          relayNewKeyVal.textContent = res.relayKey;
          relayNewKeyBox.hidden = false;
        }
        relayRegisterMode = false;
        syncRelayAuthMode();
      } else {
        await relay.accountLogin({ email, password });
        if (relayNewKeyBox) relayNewKeyBox.hidden = true;
      }
      relayPassword.value = '';
      await refreshRelayAccountHosts();
    } catch (error) {
      report(feedback, error?.message || '账号操作失败，请重试。', true);
    } finally {
      pairing = false;
      relayAccountSubmit.disabled = false;
    }
  });

  relayNewKeyCopy?.addEventListener('click', async () => {
    const val = relayNewKeyVal?.textContent || '';
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      relayNewKeyCopy.textContent = '已复制';
      setTimeout(() => { relayNewKeyCopy.textContent = '复制'; }, 1800);
    } catch {}
  });

  relayHostsRefresh?.addEventListener('click', () => void refreshRelayAccountHosts());

  relayAccountLogout?.addEventListener('click', async () => {
    const relay = window.__moraiRelay;
    if (!relay) return;
    try { await relay.accountLogout(); } catch {}
    relay.clearBinding?.();
    if (relayNewKeyBox) relayNewKeyBox.hidden = true;
    closeHostAuthBox();
    relayAccountHosts.hidden = true;
    relayAccountForm.hidden = false;
    report(feedback, '已退出账号。');
  });

  relayHostAuthBox?.addEventListener('submit', event => {
    event.preventDefault();
    if (!pendingAuthHost) return;
    const authCode = relayHostAuthCode.value.trim();
    if (!authCode) return;
    void connectViaAccountHost(pendingAuthHost, authCode);
  });
  relayHostAuthScan?.addEventListener('click', openScanner);
  relayHostAuthCancel?.addEventListener('click', () => {
    closeHostAuthBox();
    report(feedback, '');
  });

  relayScanOpen?.addEventListener('click', openScanner);
  relayLinkForm?.addEventListener('submit', event => {
    event.preventDefault();
    const val = relayLinkInput.value.trim();
    if (!val) return;
    if (!val.includes('#mrelay=')) {
      report(feedback, '请粘贴包含 #mrelay= 的完整公网配对链接。', true);
      return;
    }
    void connect({ code: val });
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    const value = code.value.trim();
    if (value) void connect({ code: value });
  });
  function openScanner() {
    if (pairing) return;
    scan.showModal();
    if (window.__moraiAndroid) {
      void window.__moraiAndroid.scan().then(value => {
        if (scan.open && value) return acceptScan(value);
      }).catch(() => {
        if (scan.open) report(scanFeedback, '扫码已取消或摄像头不可用，可以选择二维码图片。');
      });
    } else if (supportsCamera) void startCamera();
    else report(scanFeedback, '当前地址可以拍照或选择二维码图片进行识别。');
  }
  scanOpen.addEventListener('click', openScanner);
  cameraButton.addEventListener('click', startCamera);
  byId('pair-scan-close').addEventListener('click', () => scan.close());
  scan.addEventListener('close', stopCamera);
  scan.addEventListener('click', event => { if (event.target === scan) scan.close(); });
  window.addEventListener('pagehide', stopCamera);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && scan.open) stopCamera();
  });

  for (const mode of ['photo', 'image']) {
    const input = byId('pair-scan-' + mode);
    byId('pair-scan-' + mode + '-button').addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const file = input.files[0];
      input.value = '';
      void scanImage(file);
    });
  }

  return {
    openScanner,
    show(message = '') {
      const wasHidden = screen?.hidden;
      const relay = window.__moraiRelay;
      const isRelay = Boolean(relay?.active);
      const relayOrigin = canonicalRelayOrigin(relay?.serverInfo?.publicOrigin || location.origin);
      screen?.toggleAttribute('data-relay-landing', isRelay);
      screen?.toggleAttribute('data-official-relay', isRelay && BUILTIN_RELAY_ORIGINS.includes(relayOrigin));
      if (lanPane) lanPane.hidden = isRelay;
      if (relayPane) relayPane.hidden = !isRelay;
      if (isRelay) {
        if (titleEl) titleEl.textContent = '连接你的电脑';
        if (subtitleEl) subtitleEl.textContent = window.__moraiAndroid
          ? '登录或扫码，继续桌面上的 AI 会话'
          : '登录中继账号选择在线电脑，或扫描电脑端的配对二维码。';
        const supportsSub = relay.serverInfo?.authMode === 'subscription' || relay.serverInfo?.authMode === undefined;
        relayTabs.hidden = !supportsSub;
        setRelayTab(supportsSub ? relayTab : 'scan');
        syncRelayAuthMode();
        const activeProfile = relay.getActiveProfile?.();
        const authErr = relay.getLastAuthError?.();
        if (activeProfile && authErr && (authErr.code === 'AUTH_REQUIRED' || authErr.code === 'DEVICE_REVOKED')) {
          openHostAuthBox({
            hostId: activeProfile.hostId,
            machineName: activeProfile.machineName,
            hostPublicKey: activeProfile.hostPublicKey,
            fingerprint: relay.getStatus?.()?.hostFingerprint || ''
          }, message || authErr.message);
        }
        void refreshRelayAccountHosts({ silent: true });
      } else {
        if (titleEl) titleEl.textContent = '配对电脑';
        if (subtitleEl) subtitleEl.textContent = '输入长效配对码，或扫描电脑管理页中对应地址的二维码。';
        if (panel.hidden) {
          remember.checked = true;
          try { code.value = localStorage.getItem(savedCode) ?? ''; }
          catch { /* The user can enter a code without browser storage. */ }
        }
      }
      panel.hidden = false;
      if (screen) screen.hidden = false;
      onVisibilityChange?.();
      if (wasHidden && isRelay && location.hash === '#pairing') panel.scrollIntoView();
      report(feedback, message, Boolean(message));
    },
    hide() {
      panel.hidden = true;
      if (screen) screen.hidden = true;
      onVisibilityChange?.();
      code.value = '';
      closeHostAuthBox();
      report(feedback, '');
    }
  };
}
