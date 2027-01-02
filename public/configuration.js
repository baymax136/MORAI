import { installSettingsMenu } from './getting-started.js?v=diagnostics-1';
import { installMcpConfiguration } from './configuration-mcp.js?v=mcp-mixed-1';
import { moveMember, orderControls, poolTiming } from './pool-accounts.js?v=5';
import { installUpdatePanel } from './configuration-updates.js?v=page-status-1';
import { mountSoftware } from './configuration-software.js';
import { installPrimaryPanel } from './configuration-primary.js?v=mcp-mixed-1';
import { installConfigurationTransfer } from './configuration-transfer.js?v=backup-models-1';
import { dismissibleError, localizeError } from './error-text.js';
import { icon } from './icons.js';
import { installVoicePlanner } from './voice-settings.js?v=voice-bundle-2';
import { hostLabel } from './speech-strategy.js?v=voice-bundle-2';
import { copyText, element } from './message.js';
import { clearClientTranslationCache } from './translator.js';
import { deviceVoice, directSpeech, voiceProfile } from './tts-player.js';

const byId = id => document.getElementById(id);
const modes = { auto: '自动检测', manual: '指定地址', off: '关闭附加监听' };
const clientTitles = { codex: 'Codex', kimi: 'Kimi Code', antigravity: 'Antigravity' };

export function installConfiguration(api, { updates: sharedUpdates, getMachineId, getDefaultKey, updateReady, updateIdle, getAndroidPage, useVoice3 = () => false, readRoute, readPhone, refreshPhone, onAgentsChanged, onAccountLogin, flushPreferences, browserSettings, onTransferApplied, getPoolAccount, showDiagnostics, setNavOpen = installSettingsMenu() } = {}) {
  const page = byId('configuration');
  const updates = sharedUpdates || installUpdatePanel(api, { getMachineId, connected: updateReady, idle: updateIdle, getAndroidPage });
  const primary = installPrimaryPanel(api, { copyText, report, onConnectedStatus(state, readFailed) {
    displayNotificationSource(state, readFailed);
    if (!view || readFailed) return;
    const shared = state?.scopes?.includes('mcp');
    if (state?.scopes?.includes('mcpSync') || shared && !state.mcpLocal) {
      mcp.reset();
      view.mcp = null;
    } else if (view.mcp === null || !!view.primary?.mcpLocal !== !!state?.mcpLocal) {
      view.mcp = undefined;
      view.primary = state;
      void reload();
    } else {
      mcp.setRoutes(state?.mcpRoutes);
      view.primary = state;
    }
  }, routesChanged() {
    mcp.reloadGlobal();
  }, changed() {
    clearClientTranslationCache();
    onTransferApplied?.();
  } });
  const configNav = byId('config-nav');
  const configNavCurrent = byId('config-nav-current');
  const configNavLogin = byId('config-nav-login');
  const form = byId('config-form');
  const login = byId('config-login');
  const origins = byId('config-origins');
  const mode = byId('config-ipv6');
  const address = byId('config-address');
  const codeEditor = byId('config-edit-code');
  const newCode = byId('config-new-code');
  const speechForm = byId('config-speech-form');
  const translationForm = byId('config-translation-form');
  const translationEngine = byId('config-translation-engine');
  const translationLlmBox = byId('config-translation-llm-box');
  const translationPresetsBox = byId('config-translation-presets');
  const translationUrl = byId('config-translation-url');
  const translationKey = byId('config-translation-key');
  const translationKeyHint = byId('config-translation-key-hint');
  const translationModel = byId('config-translation-model');
  const translationClearKey = byId('config-translation-clear-key');
  const translationCacheMeta = byId('config-translation-cache-meta');
  let translationClearKeyPending = false;
  const speechMode = byId('config-speech-mode');
  const speechLocalBox = byId('config-speech-local-box');
  const speechCloudBox = byId('config-speech-cloud-box');
  const speechLocalModel = byId('config-speech-local-model');
  const speechLocalState = byId('config-speech-local-state');
  const speechLocalDesc = byId('config-speech-local-desc');
  const speechProgressBox = byId('config-speech-progress-box');
  const speechProgress = byId('config-speech-progress');
  const speechProgressText = byId('config-speech-progress-text');
  const speechLocalInstall = byId('config-speech-local-install');
  const speechLocalCancel = byId('config-speech-local-cancel');
  const speechLocalDelete = byId('config-speech-local-delete');
  const speechPrivate = byId('config-speech-private');
  const speechRefine = byId('config-speech-refine');
  const speechVad = byId('config-speech-neural-vad');
  const speechExtras = [
    ['sensevoice', 'SenseVoice', 'refine'], ['qwen3', 'Qwen3-ASR', 'qwen3'], ['silero', 'Silero', 'silero']
  ].map(([id, name, key]) => ({
    id, name, install: byId('config-speech-' + key + '-install'), remove: byId('config-speech-' + key + '-delete')
  }));
  const speechNumbers = byId('config-speech-numbers');
  const speechAutoPunct = byId('config-speech-auto-punct');
  const speechAutoClean = byId('config-speech-auto-clean');
  const speechAutoTypos = byId('config-speech-auto-typos');
  const speechAutoFormat = byId('config-speech-auto-format');
  const speechReplacements = byId('config-speech-replacements');
  const speechPunctState = byId('config-speech-punct-state');
  const speechPunctInstall = byId('config-speech-punct-install');
  const speechPunctDelete = byId('config-speech-punct-delete');
  const speechUrl = byId('config-speech-url');
  const speechKey = byId('config-speech-key');
  const speechModel = byId('config-speech-model');
  const speechLang = byId('config-speech-lang');
  const speechPrompt = byId('config-speech-prompt');
  const speechPresetsBox = byId('config-speech-presets');
  const speechClearKey = byId('config-speech-clear-key');
  const speechPolishEnabled = byId('config-speech-polish-enabled');
  const speechPolishFields = byId('config-speech-polish-fields');
  const speechPolishBadge = byId('config-speech-polish-badge');
  const speechPolishPresetsBox = byId('config-speech-polish-presets');
  const speechPolishUrl = byId('config-speech-polish-url');
  const speechPolishKey = byId('config-speech-polish-key');
  const speechPolishModel = byId('config-speech-polish-model');
  const speechPolishClearKey = byId('config-speech-polish-clear-key');
  const ttsForm = byId('config-tts-form');
  const ttsMode = byId('config-tts-mode');
  const ttsAzureBox = byId('config-tts-azure-box');
  const ttsAzureRegionsBox = byId('config-tts-azure-regions');
  const ttsAzureRegion = byId('config-tts-azure-region');
  const ttsAzureKey = byId('config-tts-azure-key');
  const ttsAzureVoiceSelect = byId('config-tts-azure-voice-select');
  const ttsAzureVoice = byId('config-tts-azure-voice');
  const ttsAzureClearKey = byId('config-tts-azure-clear-key');
  const ttsLocalBox = byId('config-tts-local-box');
  const ttsCloudBox = byId('config-tts-cloud-box');
  const ttsLocalModel = byId('config-tts-local-model');
  const ttsLocalState = byId('config-tts-local-state');
  const ttsLocalDesc = byId('config-tts-local-desc');
  const ttsLocalSpeaker = byId('config-tts-local-speaker');
  const ttsProgressBox = byId('config-tts-progress-box');
  const ttsProgress = byId('config-tts-progress');
  const ttsProgressText = byId('config-tts-progress-text');
  const ttsLocalInstall = byId('config-tts-local-install');
  const ttsLocalCancel = byId('config-tts-local-cancel');
  const ttsLocalDelete = byId('config-tts-local-delete');
  const ttsPresetsBox = byId('config-tts-presets');
  const ttsUrl = byId('config-tts-url');
  const ttsKey = byId('config-tts-key');
  const ttsModel = byId('config-tts-model');
  const ttsVoice = byId('config-tts-voice');
  const ttsClearKey = byId('config-tts-clear-key');
  const ttsSpeed = byId('config-tts-speed');
  const ttsSpeedVal = byId('config-tts-speed-val');
  const ttsAutoSpeak = byId('config-tts-auto-speak');
  let view;
  let clearStoredSpeechKey = false;
  let clearStoredPolishKey = false;
  let clearStoredTtsKey = false;
  let clearStoredAzureKey = false;
  let speechPollTimer;
  let ttsPollTimer;
  let accountLoginPollTimer;
  const poolPanels = [installPool('kimi', 'Kimi Code'), installPool('antigravity', 'Antigravity'),
    installPool('codex', 'Codex')].filter(Boolean);
  let activeLoginAccountId = '';
  let loginAttempt = 0;
  const loginBox = byId('config-account-login-box');
  const loginHome = byId('config-account-login-home');
  const accountCards = new Map();
  let previewAudio;
  let sequence = 0;
  let revealSequence = 0;
  const current = request => request === sequence && !page.hidden;

  const planner = installVoicePlanner({ readRoute, readPhone, refreshPhone, readPrimary: primary.current, download: downloadPlanModel,
    applyBundle: applySpeechBundle,
    sync() {
      syncPolishPanel();
      syncSpeechModePanels();
      if (view?.speech) renderLocalSpeechDetails(view.speech);
    }
  });
  const voiceTabs = byId('config-voice-tabs');
  const settingsTabs = [...page.querySelectorAll('.config-tabs')];
  const voicePages = new Set(['config-voice', 'config-speech', 'config-tts']);
  const preferencePages = new Set(['config-preferences', 'config-more-quick']);
  let activePanel = 'config-start';
  let afterUnlock = '';
  let versionRequest = 0;
  const versionList = byId('config-versions-list');
  const versionStatus = byId('config-versions-status');
  const versionRefresh = byId('config-versions-refresh');
  const softwareAlerts = count => { byId('software-alerts').textContent = count ? ' · ' + count : ''; };
  const software = mountSoftware(byId('web-software'), body => api('/api/configuration/software', body), softwareAlerts);

  function clientVersionRow({ label, desktop, accounts, tested }) {
    const row = element('article');
    const title = element('h3', label);
    const status = !desktop ? '未检测到桌面版' : desktop.multiple ? '多个进程' :
      desktop.running == null ? '运行状态未知' : desktop.running ? '桌面版运行中' : '桌面版未运行';
    title.append(element('span', status, 'version-state' + (desktop?.running ? ' live' : '')));
    const list = element('dl');
    const add = (name, value) => list.append(element('dt', name), element('dd', value || '版本未知'));
    const note = text => list.append(element('dd', text, 'version-note'));
    if (desktop) {
      add('桌面安装版', desktop.installed);
      if (desktop.running && !desktop.multiple) add('运行版本', desktop.active);
      if (desktop.active && desktop.installed && desktop.active !== desktop.installed) {
        note('桌面程序仍在使用其他版本。请在任务结束后退出并重新打开客户端。');
      }
    }
    if (tested?.length) add('已验证服务版本', tested.join('、'));
    const sources = { desktop: '桌面内置 KAP', cli: 'CLI · KAP', acp: 'CLI · ACP', kap: 'KAP' };
    for (const account of accounts ?? []) {
      const details = element('dd');
      const field = (name, value) => {
        const line = element('div');
        line.append(element('span', name), ' ', element('span', value || '版本未知'));
        details.append(line);
      };
      list.append(element('dt', account.label), details);
      if (account.unavailable) { details.textContent = '检测失败'; continue; }
      if (account.installed) field('已安装 CLI', account.installed);
      if (!account.runtimes.length) details.append(element('div', '未检测到运行中的服务'));
      for (const runtime of account.runtimes) {
        field(sources[runtime.source] || 'KAP', runtime.version);
        if (runtime.notice) note(runtime.notice);
      }
    }
    row.append(title);
    if (list.children.length) row.append(list);
    return row;
  }

  async function refreshVersions() {
    if (!view || activePanel !== 'config-versions' || page.hidden) return;
    const request = ++versionRequest;
    const generation = sequence;
    versionRefresh.disabled = true;
    versionStatus.textContent = '正在检测客户端版本…';
    try {
      const { clients, moraiVersion } = await api('/api/configuration/client-versions');
      if (!current(generation) || request !== versionRequest) return;
      versionList.replaceChildren(...clients.filter(item => !item.cli).map(clientVersionRow));
      versionStatus.textContent = clients.length ? 'MORAI ' + moraiVersion + ' · ' + new Date().toLocaleTimeString() :
        '这台电脑尚未允许接入客户端。';
    } catch (error) {
      if (current(generation) && request === versionRequest) report('config-versions-status', error);
    } finally {
      if (request === versionRequest) versionRefresh.disabled = false;
    }
  }
  versionRefresh.addEventListener('click', refreshVersions);

  function setActiveNav(targetId) {
    if (!configNav) return;
    // Keep one settings area in view. CSS controls navigation visibility;
    // permission and feature flags are still owned by their original panels.
    let target = byId(targetId || 'config-start');
    if (!target || !target.matches('.config-sections > .config-panel')) target = byId('config-start');
    if (target.hidden) target = target.hasAttribute('data-admin') && !view ? login : byId('config-start');
    activePanel = target.id;
    showDiagnostics?.(!page.hidden && activePanel === 'config-logs');
    software.show(Boolean(view && !page.hidden && activePanel === 'config-versions'));
    if (activePanel === 'config-versions') void refreshVersions();
    updates.show(Boolean(view && !page.hidden && activePanel === 'config-updates'));
    primary.show(Boolean(view && !page.hidden && activePanel === 'config-primary'),
      Boolean(view && !page.hidden && activePanel === 'config-notifications'));
    for (const panel of page.querySelectorAll('.config-sections > .config-panel')) {
      const show = panel === target || preferencePages.has(target.id) && preferencePages.has(panel.id);
      panel.classList.toggle('config-inactive', !show);
    }
    const voice = voicePages.has(activePanel);
    if (voice) planner.device();
    byId('config-voice-bar').hidden = !voice;
    byId('config-voice-unlock').hidden = Boolean(view);
    let section = voice ? 'config-voice' : activePanel;
    for (const tabs of settingsTabs) {
      const selected = tabs.querySelector('a[href="#' + activePanel + '"]');
      if (tabs !== voiceTabs) {
        tabs.hidden = !selected;
        if (selected) {
          target.before(tabs);
          section = tabs.querySelector('a').hash.slice(1);
        }
      }
      for (const link of tabs.querySelectorAll('a')) {
        if (link === selected) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
    }
    for (const link of configNav.querySelectorAll('a[href^="#"]')) {
      if (link.hash === '#' + section) {
        link.setAttribute('aria-current', 'location');
        const group = link.closest('details');
        if (group) group.open = true;
        if (configNavCurrent) configNavCurrent.textContent = link.textContent.trim();
      } else link.removeAttribute('aria-current');
    }
  }

  function navigateTo(targetId) {
    setActiveNav(targetId);
    setNavOpen(false);
    history.replaceState(history.state, '', location.pathname + location.search + '#' + activePanel);
    const body = byId(activePanel);
    const anchor = voicePages.has(activePanel) ? byId('config-voice-bar') :
      body.previousElementSibling?.matches('.config-tabs:not([hidden])') ? body.previousElementSibling : body;
    // At the page top only More Quick Settings sits below another visible panel.
    if (window.scrollY > 0 || activePanel === 'config-more-quick') anchor.scrollIntoView({ block: 'start' });
    const heading = body.querySelector('h2');
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }

  for (const nav of [configNav, ...settingsTabs]) nav.addEventListener('click', event => {
    const link = event.target.closest('a[href^="#"]');
    if (!link || link.hidden || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    afterUnlock = link.id === 'config-voice-unlock' ? 'config-speech' :
      !view && link.hash === '#config-primary' ? 'config-primary' : '';
    navigateTo(link.hash.slice(1));
  });
  window.addEventListener('hashchange', () => {
    if (!page.hidden) setActiveNav(location.hash.slice(1));
  });

  function lock() {
    view = undefined;
    softwareAlerts(0);
    versionRequest++;
    versionRefresh.disabled = false;
    versionList.replaceChildren();
    versionStatus.textContent = '';
    primary.reset();
    revealSequence++;
    login.hidden = false;
    if (configNavLogin) configNavLogin.hidden = false;
    for (const part of page.querySelectorAll('[data-admin]')) part.hidden = true;
    setActiveNav(location.hash.slice(1));
    byId('config-machine').textContent = location.host;
    byId('config-cards').replaceChildren();
    byId('config-long-state').textContent = '';
    byId('config-code').value = '';
    codeEditor.open = false;
    newCode.value = '';
    clearStoredSpeechKey = false;
    clearStoredPolishKey = false;
    clearStoredTtsKey = false;
    clearTimeout(speechPollTimer);
    clearTimeout(ttsPollTimer);
    clearTimeout(accountLoginPollTimer);
    speechPollTimer = undefined;
    ttsPollTimer = undefined;
    accountLoginPollTimer = undefined;
    activeLoginAccountId = '';
    renderAccountLoginBox(null);
    accountCards.clear();
    if (byId('config-accounts-list')) byId('config-accounts-list').replaceChildren();
    for (const panel of poolPanels) panel.reset();
    if (byId('config-client-defaults-list')) byId('config-client-defaults-list').replaceChildren();
    mcp.reset();
    if (previewAudio) { try { previewAudio.pause(); } catch { /* ignore */ } previewAudio = undefined; }
    planner.reset();
    speechForm?.reset();
    ttsForm?.reset();
    translationForm?.reset();
    translationClearKeyPending = false;
    if (translationPresetsBox) translationPresetsBox.replaceChildren();
    if (speechPresetsBox) speechPresetsBox.replaceChildren();
    if (speechPolishPresetsBox) speechPolishPresetsBox.replaceChildren();
    if (ttsPresetsBox) ttsPresetsBox.replaceChildren();
    form.reset();
  }
  function syncAddress() {
    byId('config-ipv6-field').hidden = mode.value !== 'manual';
    address.required = mode.value === 'manual';
  }
  mode.addEventListener('change', syncAddress);

  function display(result) {
    view = result;
    byId('config-processes').hidden = !result.processManagement;
    softwareAlerts(result.softwareAlerts);
    login.hidden = true;
    if (configNavLogin) configNavLogin.hidden = true;
    for (const part of page.querySelectorAll('[data-admin]')) part.hidden = false;
    const enabled = id => !Array.isArray(result.allowedEngines) || result.allowedEngines.includes(id);
    mcpClientsOrder = mcpClients.filter(meta => enabled(meta.id));
    for (const { id } of mcpClients) byId('config-mcp-client-' + id).closest('label').hidden = !enabled(id);
    for (const section of ['config-accounts', 'config-mcp', 'config-client-defaults']) {
      byId(section).hidden = !mcpClientsOrder.length;
      const link = page.querySelector('a[href="#' + section + '"]');
      if (link) link.hidden = !mcpClientsOrder.length;
    }
    const accountClient = byId('config-account-client');
    for (const option of accountClient.options) option.hidden = option.disabled = !enabled(option.value);
    if (!enabled(accountClient.value)) accountClient.value = mcpClientsOrder[0]?.id || '';
    syncAccountClientFields();
    primary.display(result.primary);
    const requested = location.hash.slice(1);
    if (afterUnlock && requested === 'config-login') navigateTo(afterUnlock);
    else setActiveNav(requested);
    afterUnlock = '';
    byId('config-machine').textContent = result.machine;
    origins.value = result.config.origins.join('\n');
    mode.value = result.config.ipv6Mode;
    address.value = result.config.ipv6Address;
    syncAddress();
    const listeners = result.listenHosts.map(ip => ip.includes(':') ? '[' + ip + ']:' + result.port : ip + ':' + result.port);
    byId('config-listeners').textContent = '当前监听 ' + listeners.join('、') + '。IPv6 模式为' + modes[result.ipv6Mode] +
      (result.ipv6Mode === 'auto' && !result.ipv6Host ? '，未检测到可展示的附加地址。' : '。') +
      (result.localOnly ? ' 仅本机监听，IPv6 设置暂停生效。' :
        result.restartRequired ? ' 已保存的 IPv6 设置将在重启 MORAI 后启用。' : '') +
      ' 端口和监听范围请在电脑端「设置 → 网络入口」修改。';
    const pairable = result.localOnly ? result.endpoints.slice(1) : result.endpoints;
    byId('config-cards').replaceChildren(...pairable.map(entry => {
      const card = element('article', '', 'config-qr');
      const title = entry.label.startsWith('公网 ') ? '公网入口' : entry.label === '本地' ? '本地 IPv4' : entry.label;
      const img = document.createElement('img');
      img.alt = entry.origin + ' 的配对二维码';
      img.hidden = !result.longPairing?.enabled;
      if (result.longPairing?.enabled) img.src = '/api/configuration/qr?' + new URLSearchParams({ origin: entry.origin });
      card.append(element('h3', title), element('p', entry.origin), img, element('code', entry.pairingCode));
      if (!result.longPairing?.enabled) card.append(element('p', '长效配对码已停用，请先启用。'));
      return card;
    }));
    displayPairing(result.longPairing);
    displayRelay(result.relay);
    displayClientDefaults(result.clientDefaults, getDefaultKey?.());
    mcp.display(result.mcp, mcpClientsOrder);
    displayNotifications(result.notifications);
    displaySpeech(result.speech);
    displayTts(result.tts);
    displayTranslation(result.translation);
    displayAccounts(result.accounts, result.pools ?? { codex: result.codexPool });
    if (Array.isArray(result.agents)) onAgentsChanged?.(result.agents);
  }

  function syncTranslationPresets() {
    if (!translationPresetsBox) return;
    const currentUrl = translationUrl?.value?.trim().replace(/\/+$/, '') || '';
    for (const btn of translationPresetsBox.querySelectorAll('button[data-preset-url]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.presetUrl === currentUrl));
    }
  }

  function syncTranslationEngineBox() {
    if (!translationLlmBox || !translationEngine) return;
    translationLlmBox.hidden = translationEngine.value !== 'llm';
  }

  function displayTranslation(tr) {
    if (!translationForm || !tr) return;
    translationClearKeyPending = false;
    if (translationEngine) translationEngine.value = tr.engine || 'auto';
    if (translationUrl) translationUrl.value = tr.llmBaseUrl || '';
    if (translationModel) translationModel.value = tr.llmModel || '';
    if (translationKey) {
      translationKey.value = '';
      translationKey.placeholder = tr.hasLlmApiKey
        ? `已保存 (${tr.llmApiKeyMask})，留空保持不变`
        : tr.canReusePolishKey
          ? '留空将自动复用语音 AI 纠错密钥'
          : '填写 API Key（本机 Ollama 可留空）';
    }
    if (translationKeyHint) {
      translationKeyHint.textContent = tr.hasLlmApiKey
        ? `（已配置 ${tr.llmApiKeyMask}）`
        : tr.canReusePolishKey
          ? '（将复用语音 AI 纠错 Key）'
          : '';
    }
    if (translationClearKey) translationClearKey.hidden = !tr.hasLlmApiKey;
    if (translationCacheMeta) {
      translationCacheMeta.textContent = `已缓存 ${Number(tr.cacheSize || 0)} 条译文`;
    }
    if (translationPresetsBox && Array.isArray(tr.presets)) {
      translationPresetsBox.replaceChildren(...tr.presets.map(preset => {
        const btn = element('button', preset.name, 'speech-preset-chip');
        btn.type = 'button';
        btn.dataset.presetUrl = preset.baseUrl;
        btn.title = preset.guide || preset.name;
        btn.addEventListener('click', () => {
          if (translationUrl) translationUrl.value = preset.baseUrl;
          if (translationModel) translationModel.value = preset.model;
          syncTranslationPresets();
        });
        return btn;
      }));
      syncTranslationPresets();
    }
    syncTranslationEngineBox();
  }

  function translationPayload() {
    return {
      engine: translationEngine?.value || 'auto',
      llmBaseUrl: translationUrl?.value?.trim() || '',
      llmApiKey: translationKey?.value?.trim() || '',
      llmModel: translationModel?.value?.trim() || '',
      clearLlmApiKey: translationClearKeyPending
    };
  }

  translationEngine?.addEventListener('change', syncTranslationEngineBox);
  translationUrl?.addEventListener('input', syncTranslationPresets);
  translationClearKey?.addEventListener('click', () => {
    translationClearKeyPending = true;
    if (translationKey) {
      translationKey.value = '';
      translationKey.placeholder = '已标记清除，点击保存生效';
    }
    if (translationClearKey) translationClearKey.hidden = true;
  });

  translationForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!view) return;
    const button = byId('config-translation-save');
    const request = sequence;
    button.disabled = true;
    byId('config-translation-status').textContent = '正在保存翻译配置…';
    try {
      const next = await api('/api/configuration/translation', translationPayload());
      if (!current(request)) return;
      view.translation = next.translation;
      displayTranslation(next.translation);
      clearClientTranslationCache();
      byId('config-translation-status').textContent = '已保存翻译设置。';
    } catch (error) {
      if (current(request)) report('config-translation-status', error);
    } finally {
      button.disabled = false;
    }
  });

  byId('config-translation-test')?.addEventListener('click', async () => {
    if (!view) return;
    const button = byId('config-translation-test');
    const request = sequence;
    button.disabled = true;
    byId('config-translation-status').textContent = '正在测试翻译引擎…';
    try {
      const res = await api('/api/configuration/translation/test', {
        ...translationPayload(),
        targetLang: 'zh-CN'
      });
      if (!current(request)) return;
      byId('config-translation-status').textContent =
        `测试成功（引擎：${res.engine}，耗时 ${res.latencyMs}ms）：${res.translated}`;
    } catch (error) {
      if (current(request)) report('config-translation-status', error);
    } finally {
      button.disabled = false;
    }
  });

  byId('config-translation-clear-cache')?.addEventListener('click', async () => {
    if (!view) return;
    const button = byId('config-translation-clear-cache');
    const request = sequence;
    button.disabled = true;
    try {
      const next = await api('/api/configuration/translation/clear-cache', {});
      if (!current(request)) return;
      view.translation = next.translation;
      displayTranslation(next.translation);
      clearClientTranslationCache();
      byId('config-translation-status').textContent = '已清空翻译缓存。';
    } catch (error) {
      if (current(request)) report('config-translation-status', error);
    } finally {
      button.disabled = false;
    }
  });

  function syncSpeechPresets() {
    if (!speechPresetsBox) return;
    const currentUrl = speechUrl.value.trim().replace(/\/+$/, '');
    const currentModel = speechModel.value.trim();
    for (const button of speechPresetsBox.querySelectorAll('button')) {
      const matched = button.dataset.url === currentUrl && button.dataset.model === currentModel;
      button.setAttribute('aria-pressed', String(matched));
    }
  }

  function syncPolishPresets() {
    if (!speechPolishPresetsBox) return;
    const currentUrl = speechPolishUrl.value.trim().replace(/\/+$/, '');
    const currentModel = speechPolishModel.value.trim();
    for (const button of speechPolishPresetsBox.querySelectorAll('button')) {
      const matched = button.dataset.url === currentUrl && button.dataset.model === currentModel;
      button.setAttribute('aria-pressed', String(matched));
    }
  }

  function syncPolishPanel() {
    if (!speechPolishEnabled) return;
    const active = speechPolishEnabled.checked;
    if (speechPolishFields) speechPolishFields.hidden = !active;
    if (speechPolishBadge) {
      speechPolishBadge.textContent = active ? '已启用' : '未启用';
      speechPolishBadge.dataset.active = String(active);
    }
  }

  const vendorNames = { aliyun: '阿里云', doubao: '豆包', tencent: '腾讯混元' };
  const vendorFields = byId('config-speech-vendors');
  function renderVendorKeys(configured) {
    const keys = byId('config-speech-vendor-keys');
    keys.replaceChildren();
    for (const field of vendorFields.querySelectorAll('[data-field]')) {
      field.value = '';
      field.placeholder = configured.includes(field.closest('fieldset').dataset.vendor) ? '已保存，留空保留' : '未设置';
    }
    for (const id of configured) {
      const label = document.createElement('label'), box = document.createElement('input');
      label.className = 'config-speech-toggle';
      box.type = 'checkbox';
      box.dataset.removeVendor = id;
      label.append(box, '删除已保存的' + vendorNames[id] + '复核凭据');
      keys.append(label);
    }
    keys.hidden = !keys.childElementCount;
  }
  function vendorPayload() {
    const result = {};
    for (const field of vendorFields.querySelectorAll('fieldset:not([hidden]) [data-field]')) {
      const id = field.closest('fieldset').dataset.vendor;
      (result[id] ??= {})[field.dataset.field] = field.value.trim();
    }
    for (const box of byId('config-speech-vendor-keys').querySelectorAll('input:checked')) {
      result[box.dataset.removeVendor] = { clear: true };
    }
    return result;
  }

  function syncSpeechModePanels() {
    if (!speechMode) return;
    const modeValue = speechMode.value;
    const { value, voice, gpu } = planner.profile();
    if (speechLocalBox) speechLocalBox.hidden = voice || !['local-stream', 'disabled'].includes(modeValue);
    const local = ['local-stream', 'windows-offline'].includes(modeValue);
    const lite = !voice && modeValue === 'local-stream' && speechLocalModel?.value === 'morai-lite';
    speechPrivate.disabled = speechRefine.disabled = voice || gpu || lite;
    speechVad.disabled = voice || lite;
    if (gpu) {
      speechPrivate.checked = true;
      speechRefine.value = 'qwen-gpu';
    }
    if (speechPolishEnabled) speechPolishEnabled.disabled = voice || lite;
    if (lite || voice && value === 'voice3') {
      speechPrivate.checked = true;
      speechRefine.value = 'off';
      speechVad.checked = false;
      if (speechPolishEnabled) speechPolishEnabled.checked = false;
      syncPolishPanel();
    }
    const offline = local && speechPrivate.checked;
    byId('config-speech-privacy').hidden = voice || !local;
    const cloudChoice = speechRefine.querySelector('option[value="cloud"]');
    const senseChoice = speechRefine.querySelector('option[value="sensevoice"]');
    cloudChoice.disabled = offline;
    senseChoice.disabled = modeValue !== 'local-stream';
    speechRefine.querySelector('option[value="qwen3"]').disabled = modeValue !== 'local-stream';
    speechRefine.querySelector('option[value="qwen-gpu"]').disabled = modeValue !== 'local-stream' ||
      value === 'cpu' || view?.speech?.route?.platform === 'darwin';
    for (const option of speechRefine.options) {
      if (vendorNames[option.value]) option.disabled = offline || modeValue !== 'local-stream';
    }
    if (speechRefine.selectedOptions[0]?.disabled) speechRefine.value = 'off';
    byId('config-speech-gpu').hidden = speechRefine.value !== 'qwen-gpu';
    byId('config-speech-refiner').hidden = modeValue !== 'local-stream';
    const vendor = vendorNames[speechRefine.value];
    vendorFields.hidden = !vendor;
    for (const panel of vendorFields.querySelectorAll('fieldset')) panel.hidden = panel.dataset.vendor !== speechRefine.value;
    const cloudRefine = local && speechRefine.value === 'cloud';
    if (speechCloudBox) speechCloudBox.hidden = modeValue !== 'cloud' && !cloudRefine;
    byId('config-speech-policy').textContent = voice || modeValue === 'local-stream' && !view?.speech?.route && useVoice3()
      ? planner.notice()
      : lite
      ? 'MORAI Lite 仅使用本机小模型、内置纠错和规则标点。英文术语与数字需要核对。'
      : offline
      ? '不会调用第三方语音或文字纠错服务。可使用本机 Ollama。'
      : vendor ? '选择「预览精修」会实时将音频发送给' + vendor + '，可能产生费用。项目热词不会发送给该服务。安卓高精度仍仅用配对电脑复核。'
      : cloudRefine ? '选择「预览精修」时会上传完整录音，可能产生费用。'
        : '录音保留在本地。启用下方 AI 纠错后，仅发送文字草稿。';
    for (const button of speechPolishPresetsBox?.querySelectorAll('button') || []) {
      button.disabled = lite || offline && !localPolishUrl(button.dataset.url);
    }
    planner.render();
  }

  function localPolishUrl(value) {
    try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname); }
    catch { return false; }
  }

  function formatMegabytes(bytes) {
    return Number.isFinite(bytes) && bytes > 0 ? (bytes / (1024 * 1024)).toFixed(1) + ' MB' : '';
  }

  function renderLocalSpeechDetails(speech) {
    const local = speech?.local;
    if (!local || !speechLocalModel) return;
    const gpu = local.gpu;
    byId('config-speech-gpu').textContent = (gpu?.state === 'ready' ? 'GPU 就绪 · ' + gpu.device :
      gpu?.state === 'warming' ? '正在预热 GPU 模型。' : gpu?.state === 'fallback' ? 'CUDA 启动失败。' :
        gpu?.installed ? 'GPU 模型已安装，启用后自动检测 CUDA。' : '请在电脑运行 scripts/setup-speech-gpu.ps1 安装独立推理环境和模型。') +
      (gpu?.cpu ? ' 预热或不可用时使用本机 0.6B。' : ' 建议下载 0.6B 作为后备，否则仅保留实时识别结果。');
    const models = local.models ?? [];
    const selectedId = speechLocalModel.value || speech.localModel || local.activeModelId;
    const chosen = models.find(item => item.id === selectedId) || models[0];
    const installing = local.installing;
    for (const { id, install, remove } of speechExtras) {
      const installed = local.installedExtras?.includes(id) ?? (id === 'sensevoice' && local.refineInstalled);
      install.disabled = remove.disabled = Boolean(installing);
      install.hidden = installed;
      remove.hidden = !installed;
    }
    const installingAsr = installing?.kind === 'asr';
    const installingPunct = installing?.kind === 'punctuation';
    if (speechLocalDesc && chosen) {
      speechLocalDesc.textContent = `${chosen.description}（体积 ${chosen.sizeLabel}）`;
    }
    if (speechLocalState) {
      if (installingAsr) {
        speechLocalState.textContent = installing.stage === 'loading' ? '正在加载语音模型…' : `下载中 ${installing.percent}%`;
        speechLocalState.dataset.active = 'true';
      } else if (chosen?.installed) {
        speechLocalState.textContent = local.loaded && local.activeModelId === chosen.id ? '已部署 · 已热加载' : '已部署';
        speechLocalState.dataset.active = 'true';
      } else {
        speechLocalState.textContent = '未下载';
        speechLocalState.dataset.active = 'false';
      }
    }
    const punct = local.punctuation;
    if (speechPunctState && punct) {
      if (installingPunct) {
        speechPunctState.textContent = `下载中 ${installing.percent}%`;
        speechPunctState.dataset.active = 'true';
      } else if (punct.installed) {
        speechPunctState.textContent = punct.loaded ? '已部署 · 实时神经网络标点' : '已部署（CT-Transformer）';
        speechPunctState.dataset.active = 'true';
      } else {
        speechPunctState.textContent = '未下载 · 轻量句末标点';
        speechPunctState.dataset.active = 'false';
      }
    }
    if (speechPunctInstall && punct) {
      speechPunctInstall.hidden = chosen?.id === 'morai-lite' || punct.installed && !installingPunct;
      if (chosen?.id === 'morai-lite' && speechPunctState) {
        speechPunctState.textContent = 'Lite 使用内置规则标点';
        speechPunctState.dataset.active = 'true';
      }
      speechPunctInstall.disabled = Boolean(installing);
      speechPunctInstall.textContent = installingPunct ? '标点模型下载中…' : `一键下载标点模型（${punct.sizeLabel}）`;
    }
    if (speechPunctDelete && punct) {
      speechPunctDelete.hidden = Boolean(installing) || !punct.installed;
    }
    if (speechProgressBox) {
      speechProgressBox.hidden = !installing;
      if (installing) {
        speechProgress.value = installing.percent ?? 0;
        const sizeInfo = installing.totalBytes
          ? `（${formatMegabytes(installing.receivedBytes)} / ${formatMegabytes(installing.totalBytes)}）`
          : installing.receivedBytes ? `（已下载 ${formatMegabytes(installing.receivedBytes)}）` : '';
        speechProgressText.textContent = installing.stage === 'loading' ? '正在加载语音模型…' :
          `[${installing.fileIndex}/${installing.fileCount}] ${installing.file} · ${installing.percent}% ${sizeInfo} ${installing.mirror || ''}`.trim();
      }
    }
    if (speechLocalInstall) {
      speechLocalInstall.disabled = Boolean(installing);
      speechLocalInstall.textContent = installingAsr ? '正在部署中…' : chosen?.installed ? '立即启用此模型'
        : chosen?.id === 'morai-lite' ? '从本机导入并启用' : '一键下载并启用';
    }
    if (speechLocalCancel) speechLocalCancel.hidden = !installing;
    if (speechLocalDelete) speechLocalDelete.hidden = Boolean(installing) || !chosen?.installed;
    if (local.error && !installing) {
      byId('config-speech-status').textContent = local.error;
    }
  }

  function scheduleLocalSpeechPoll(request) {
    clearTimeout(speechPollTimer);
    const local = view?.speech?.local;
    if ((!local?.installing && local?.gpu?.state !== 'warming') || !current(request)) return;
    speechPollTimer = setTimeout(async () => {
      if (!current(request)) return;
      try {
        const original = view.speech;
        const next = await api('/api/configuration/speech/local');
        if (!current(request) || !view || original !== view.speech) return;
        const prevKind = original?.local?.installing?.kind;
        const switched = original?.revision && next.speech?.revision !== original.revision;
        view.speech = next.speech;
        displaySpeech(next.speech, { preserveInputs: !switched });
        if (switched) {
          byId('config-speech-status').textContent = '电脑上的语音配置已变化，已同步当前方案。';
          return;
        }
        if (prevKind && !next.speech?.local?.installing && !next.speech?.local?.error) {
          byId('config-speech-status').textContent = prevKind === 'refine'
            ? '本地模型已下载并校验。选择对应选项并保存后生效。'
            : prevKind === 'punctuation'
            ? '自动标点模型（CT-Transformer）部署完成，下次点击麦克风即自动实时打标点与排版！'
            : '本地流式模型已准备好。请检查所选方案并保存。';
        }
      } catch { scheduleLocalSpeechPoll(request); }
    }, 800);
  }

  function displaySpeech(speech, { preserveInputs = false } = {}) {
    if (!speechForm || !speech) return;
    const request = sequence;
    const windowsOffline = speechMode.querySelector('option[value="windows-offline"]');
    const hasWindowsOffline = speech.windowsOfflineAvailable ?? speech.mode === 'windows-offline';
    planner.restore(speech, preserveInputs);
    windowsOffline.hidden = windowsOffline.disabled = !hasWindowsOffline;
    if (!preserveInputs) {
      clearStoredSpeechKey = false;
      clearStoredPolishKey = false;
      speechMode.value = speech.mode || (speech.enabled ? 'cloud' : hasWindowsOffline ? 'windows-offline' : 'disabled');
      if (speechMode.value === 'windows-offline' && !hasWindowsOffline) speechMode.value = 'disabled';
      speechPrivate.checked = speech.localOnly !== false;
      speechRefine.value = speech.refineMode || 'off';
      renderVendorKeys(speech.configuredVendors || []);
      speechVad.checked = Boolean(speech.neuralVad);
      byId('speech-dictionary').dispatchEvent(new Event('refresh'));
      speechNumbers.checked = speech.normalizeNumbers !== false;
      if (speechAutoPunct) speechAutoPunct.checked = speech.autoPunctuation !== false;
      if (speechAutoClean) speechAutoClean.checked = speech.autoCleanSpeech !== false;
      if (speechAutoTypos) speechAutoTypos.checked = speech.autoFixTypos !== false;
      if (speechAutoFormat) speechAutoFormat.checked = speech.autoFormat !== false;
      if (speechReplacements) speechReplacements.value = speech.customReplacements || '';
      speechUrl.value = speech.baseUrl || '';
      speechKey.value = '';
      speechModel.value = speech.model || '';
      speechLang.value = ['', 'zh', 'en', 'ja'].includes(speech.language) ? speech.language : '';
      speechPrompt.value = speech.prompt || '';
      if (speechPolishEnabled) speechPolishEnabled.checked = Boolean(speech.polishEnabled);
      if (speechPolishUrl) speechPolishUrl.value = speech.polishBaseUrl || '';
      if (speechPolishKey) speechPolishKey.value = '';
      if (speechPolishModel) speechPolishModel.value = speech.polishModel || '';
      syncPolishPanel();
    }

    const models = speech.local?.models ?? [];
    if (speechLocalModel && models.length) {
      const keepId = preserveInputs && speechLocalModel.value ? speechLocalModel.value : (speech.localModel || speech.local?.activeModelId);
      speechLocalModel.replaceChildren(...models.map(item => {
        const opt = new Option(`${item.name}（${item.sizeLabel}${item.installed ? ' · 已安装' : ''}）`, item.id);
        return opt;
      }));
      if (keepId && models.some(item => item.id === keepId)) speechLocalModel.value = keepId;
    }
    syncSpeechModePanels();
    renderLocalSpeechDetails(speech);

    const badge = byId('config-speech-badge');
    if (badge) {
      if (speech.mode === 'local-stream' && speech.route && (speech.route.engine === 'voice3' || speech.route.engine === 'unavailable' || speech.local?.ready)) {
        badge.textContent = hostLabel(speech.route);
        badge.dataset.active = String(speech.route.engine !== 'unavailable');
      } else if (speech.mode === 'local-stream' && speech.local?.ready) {
        badge.textContent = vendorNames[speech.refineMode] ? '本地流式 + ' + vendorNames[speech.refineMode] + '复核' : '本地流式已启用';
        badge.dataset.active = 'true';
      } else if (speech.mode === 'cloud') {
        badge.textContent = '云端 API 已启用';
        badge.dataset.active = 'true';
      } else {
        badge.textContent = speech.mode === 'windows-offline' ? 'Windows 离线识别' : '未启用';
        badge.dataset.active = 'false';
      }
    }
    const keyHint = byId('config-speech-key-hint');
    if (keyHint) {
      keyHint.textContent = speech.hasApiKey
        ? `当前已保存 API Key：${speech.apiKeyPreview}（留空保存将保持不变）`
        : '当前尚未保存 API Key。';
    }
    speechClearKey.hidden = !speech.hasApiKey;
    const polishKeyHint = byId('config-speech-polish-key-hint');
    if (polishKeyHint) {
      polishKeyHint.textContent = speech.hasPolishApiKey
        ? `当前已保存独立 API Key：${speech.polishApiKeyPreview}（留空保存将保持不变）`
        : speech.polishUsesSharedKey
          ? `未填独立 Key，将自动复用云端语音已保存的同源 API Key（${speech.apiKeyPreview}）。`
          : '使用硅基流动同源地址时可自动复用云端语音 Key；本机 Ollama（127.0.0.1）无需填写 Key。';
    }
    if (speechPolishClearKey) speechPolishClearKey.hidden = !speech.hasPolishApiKey;
    if (!preserveInputs) {
      speechPresetsBox.replaceChildren(...(speech.presets ?? []).map(preset => {
        const button = element('button', preset.name, 'action-button');
        button.type = 'button';
        button.dataset.url = preset.baseUrl;
        button.dataset.model = preset.model;
        button.addEventListener('click', () => {
          if (speechRefine.value !== 'cloud') speechMode.value = 'cloud';
          syncSpeechModePanels();
          speechUrl.value = preset.baseUrl;
          speechModel.value = preset.model;
          if (preset.language !== undefined) speechLang.value = preset.language;
          syncSpeechPresets();
          byId('config-speech-status').textContent = `已填入「${preset.name}」预设。${preset.guide || '请填写 API Key 后保存。'}`;
        });
        return button;
      }));
      syncSpeechPresets();
      if (speechPolishPresetsBox) {
        speechPolishPresetsBox.replaceChildren(...(speech.polishPresets ?? []).map(preset => {
          const button = element('button', preset.name, 'action-button');
          button.type = 'button';
          button.dataset.url = preset.baseUrl;
          button.dataset.model = preset.model;
          button.addEventListener('click', () => {
            if (speechPolishEnabled) speechPolishEnabled.checked = true;
            syncPolishPanel();
            if (speechPolishUrl) speechPolishUrl.value = preset.baseUrl;
            if (speechPolishModel) speechPolishModel.value = preset.model;
            syncPolishPresets();
            byId('config-speech-status').textContent = `已填入「${preset.name}」AI 纠错预设。${preset.guide || '点击「保存语音配置」或先点「测试 AI 纠错效果」。'}`;
          });
          return button;
        }));
        syncPolishPresets();
      }
    }
    syncSpeechModePanels();
    if (speech.local?.installing || speech.local?.gpu?.state === 'warming') scheduleLocalSpeechPoll(request);
  }

  const deviceKey = byId('device-voice-key');
  const enableVoice = byId('device-voice-enable');
  const clearVoice = byId('device-voice-clear');
  async function showDeviceVoice() {
    const machine = getMachineId?.();
    if (!machine || !deviceKey) return;
    const saved = await deviceVoice(machine).catch(() => null);
    if (machine !== getMachineId()) return;
    const cloud = ['cloud', 'azure'].includes(ttsMode.value);
    byId('device-voice').hidden = !cloud && !saved?.key;
    clearVoice.hidden = !saved?.key;
    enableVoice.disabled = !cloud;
    const storage = window.__moraiAndroid?.requestSpeech ? '密钥在本机加密保存。' : '密钥仅保留在当前标签页，需要 HTTPS 且服务允许跨域。';
    const active = saved?.key ? '已保存 ' + new URL(saved.url).host + ' · ' + (saved.voice || saved.model) + '。' : '';
    byId('device-voice-info').textContent = active + '使用上方的服务地址、模型和音色，仅对当前电脑的同类云端引擎生效。直连失败时由电脑合成。' + storage;
  }
  clearVoice?.addEventListener('click', async () => {
    try {
      await deviceVoice(getMachineId(), {});
      deviceKey.value = '';
      await showDeviceVoice();
      byId('config-tts-status').textContent = '已清除本机直连配置。';
    } catch (error) { report('config-tts-status', error); }
  });
  enableVoice?.addEventListener('click', async () => {
    const request = sequence;
    const machine = getMachineId();
    const status = byId('config-tts-status');
    enableVoice.disabled = clearVoice.disabled = true;
    try {
      const payload = ttsPayload();
      if (payload.mode !== view?.tts?.mode) throw new Error('请先保存对应的云端语音引擎。');
      const profile = voiceProfile(payload, deviceKey.value.trim());
      status.textContent = '本机正在直连 ' + new URL(profile.url).host + '…';
      const audio = await directSpeech(profile, '你好，这是本机直连语音试听。', payload.speed);
      if (!current(request) || machine !== getMachineId()) return;
      await previewSpeech(audio);
      if (!current(request) || machine !== getMachineId()) return;
      await deviceVoice(machine, profile);
      deviceKey.value = '';
      status.textContent = '本机直连已启用。';
      await showDeviceVoice();
    } catch (error) {
      if (current(request)) report('config-tts-status', error);
    } finally { enableVoice.disabled = clearVoice.disabled = false; }
  });
  function syncTtsModePanels() {
    if (!ttsMode) return;
    void showDeviceVoice();
    const val = ttsMode.value;
    if (ttsAzureBox) ttsAzureBox.hidden = val !== 'azure';
    if (ttsLocalBox) ttsLocalBox.hidden = val !== 'local';
    if (ttsCloudBox) ttsCloudBox.hidden = val !== 'cloud';
  }

  function syncAzureRegions() {
    if (!ttsAzureRegionsBox || !ttsAzureRegion) return;
    const currentRegion = ttsAzureRegion.value.trim().toLowerCase();
    for (const button of ttsAzureRegionsBox.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.region === currentRegion));
    }
  }

  function syncAzureVoiceSelect() {
    if (!ttsAzureVoiceSelect || !ttsAzureVoice) return;
    const currentVoice = ttsAzureVoice.value.trim();
    const matched = [...ttsAzureVoiceSelect.options].some(opt => opt.value === currentVoice);
    ttsAzureVoiceSelect.value = matched ? currentVoice : '__custom__';
  }

  function syncTtsPresets() {
    if (!ttsPresetsBox) return;
    const currentUrl = ttsUrl.value.trim().replace(/\/+$/, '');
    const currentModel = ttsModel.value.trim();
    for (const button of ttsPresetsBox.querySelectorAll('button')) {
      const matched = button.dataset.url === currentUrl && button.dataset.model === currentModel;
      button.setAttribute('aria-pressed', String(matched));
    }
  }

  function renderLocalTtsDetails(tts, { preserveSpeaker = false } = {}) {
    const local = tts?.local;
    if (!local || !ttsLocalModel) return;
    const models = local.models ?? [];
    const selectedId = ttsLocalModel.value || tts.localModel || local.activeModelId;
    const chosen = models.find(item => item.id === selectedId) || models[0];
    const installing = local.installing;
    if (ttsLocalDesc && chosen) {
      ttsLocalDesc.textContent = `${chosen.description}（协议 ${chosen.license} · 体积 ${chosen.sizeLabel}）`;
    }
    if (ttsLocalSpeaker && chosen) {
      const prevVal = preserveSpeaker && ttsLocalSpeaker.value !== '' ? Number(ttsLocalSpeaker.value) : Number(tts.localSpeakerId ?? chosen.defaultSpeakerId);
      const speakers = chosen.speakers ?? [{ id: 0, label: '默认音色' }];
      ttsLocalSpeaker.replaceChildren(...speakers.map(sp => new Option(sp.label, String(sp.id))));
      const targetSid = speakers.some(sp => sp.id === prevVal) ? prevVal : chosen.defaultSpeakerId;
      ttsLocalSpeaker.value = String(targetSid);
    }
    if (ttsLocalState) {
      if (installing) {
        ttsLocalState.textContent = installing.stage === 'extracting' ? '解压中…' : installing.stage === 'loading' ? '预热中…' : `下载中 ${installing.percent}%`;
        ttsLocalState.dataset.active = 'true';
      } else if (chosen?.installed) {
        ttsLocalState.textContent = local.loaded && local.activeModelId === chosen.id ? '已部署 · 已热加载' : '已部署';
        ttsLocalState.dataset.active = 'true';
      } else {
        ttsLocalState.textContent = '未下载';
        ttsLocalState.dataset.active = 'false';
      }
    }
    if (ttsProgressBox) {
      ttsProgressBox.hidden = !installing;
      if (installing) {
        ttsProgress.value = installing.percent ?? 0;
        const sizeInfo = installing.totalBytes
          ? `（${formatMegabytes(installing.receivedBytes)} / ${formatMegabytes(installing.totalBytes)}）`
          : installing.receivedBytes ? `（已下载 ${formatMegabytes(installing.receivedBytes)}）` : '';
        ttsProgressText.textContent = `[${installing.fileIndex}/${installing.fileCount}] ${installing.file} · ${installing.percent}% ${sizeInfo} ${installing.mirror || ''}`.trim();
      }
    }
    if (ttsLocalInstall) {
      ttsLocalInstall.disabled = Boolean(installing);
      ttsLocalInstall.textContent = installing ? '正在部署中…' : (chosen?.installed ? '立即启用此模型' : '一键下载并启用');
    }
    if (ttsLocalCancel) ttsLocalCancel.hidden = !installing;
    if (ttsLocalDelete) ttsLocalDelete.hidden = Boolean(installing) || !chosen?.installed;
    if (local.error && !installing) {
      byId('config-tts-status').textContent = local.error;
    }
  }

  function scheduleLocalTtsPoll(request) {
    clearTimeout(ttsPollTimer);
    if (!view?.tts?.local?.installing || !current(request)) return;
    ttsPollTimer = setTimeout(async () => {
      if (!current(request)) return;
      try {
        const next = await api('/api/configuration/tts/local');
        if (!current(request) || !view) return;
        const wasInstalling = Boolean(view.tts?.local?.installing);
        view.tts = next.tts;
        displayTts(next.tts, { preserveInputs: true });
        if (wasInstalling && !next.tts?.local?.installing && !next.tts?.local?.error) {
          byId('config-tts-status').textContent = '本地离线 TTS 模型部署完成并已自动启用，可以点「试听当前音色」体验！';
        }
      } catch { scheduleLocalTtsPoll(request); }
    }, 900);
  }

  function displayTts(tts, { preserveInputs = false } = {}) {
    if (!ttsForm || !tts) return;
    const request = sequence;
    if (!preserveInputs) {
      clearStoredTtsKey = false;
      clearStoredAzureKey = false;
      ttsMode.value = tts.mode || 'browser';
      if (deviceKey) deviceKey.value = '';
      if (ttsAzureRegion) ttsAzureRegion.value = tts.azureRegion || 'eastasia';
      if (ttsAzureKey) ttsAzureKey.value = '';
      if (ttsAzureVoice) ttsAzureVoice.value = tts.azureVoice || 'zh-CN-XiaoxiaoNeural';
      ttsUrl.value = tts.baseUrl || '';
      ttsKey.value = '';
      ttsModel.value = tts.model || '';
      ttsVoice.value = tts.voice || '';
      if (ttsSpeed) ttsSpeed.value = String(tts.speed ?? 1.05);
      if (ttsSpeedVal) ttsSpeedVal.textContent = `${Number(tts.speed ?? 1.05).toFixed(2).replace(/0$/, '')}x`;
      if (ttsAutoSpeak) ttsAutoSpeak.checked = Boolean(tts.autoSpeak);
    } else if (tts.mode === 'local' && !tts.local?.installing) {
      ttsMode.value = 'local';
    }

    const models = tts.local?.models ?? [];
    if (ttsLocalModel && models.length) {
      const keepId = preserveInputs && ttsLocalModel.value ? ttsLocalModel.value : (tts.localModel || tts.local?.activeModelId);
      ttsLocalModel.replaceChildren(...models.map(item => new Option(`${item.name}（${item.sizeLabel}${item.installed ? ' · 已安装' : ''}）`, item.id)));
      if (keepId && models.some(item => item.id === keepId)) ttsLocalModel.value = keepId;
    }
    syncTtsModePanels();
    renderLocalTtsDetails(tts, { preserveSpeaker: preserveInputs });

    const badge = byId('config-tts-badge');
    if (badge) {
      if (tts.mode === 'local' && tts.local?.ready) {
        badge.textContent = '本地离线 TTS';
        badge.dataset.active = 'true';
      } else if (tts.mode === 'azure') {
        badge.textContent = 'Azure Speech 官方';
        badge.dataset.active = 'true';
      } else if (tts.mode === 'cloud') {
        badge.textContent = '云端 / 自建 API';
        badge.dataset.active = 'true';
      } else if (tts.mode === 'browser') {
        badge.textContent = '系统朗读';
        badge.dataset.active = 'true';
      } else {
        badge.textContent = '已关闭';
        badge.dataset.active = 'false';
      }
    }
    const azureKeyHint = byId('config-tts-azure-key-hint');
    if (azureKeyHint) {
      azureKeyHint.textContent = tts.hasAzureKey
        ? `当前已保存 Azure Speech Key：${tts.azureKeyPreview}（留空保存将保持不变）`
        : '尚未配置 Azure Speech Key。在 Azure 门户创建语音资源（F0 免费层）后，粘贴密钥和区域代码即可试听。';
    }
    if (ttsAzureClearKey) ttsAzureClearKey.hidden = !tts.hasAzureKey;
    if (!preserveInputs && ttsAzureRegionsBox) {
      ttsAzureRegionsBox.replaceChildren(...(tts.azureRegions ?? []).map(region => {
        const button = element('button', region.label, 'action-button');
        button.type = 'button';
        button.dataset.region = region.id;
        button.addEventListener('click', () => {
          if (ttsAzureRegion) ttsAzureRegion.value = region.id;
          syncAzureRegions();
        });
        return button;
      }));
      syncAzureRegions();
    }
    if (!preserveInputs && ttsAzureVoiceSelect) {
      const options = (tts.azureVoices ?? []).map(v => new Option(v.label, v.id));
      options.push(new Option('自定义音色（请在右侧填写）', '__custom__'));
      ttsAzureVoiceSelect.replaceChildren(...options);
      syncAzureVoiceSelect();
    }
    const keyHint = byId('config-tts-key-hint');
    if (keyHint) {
      keyHint.textContent = tts.hasApiKey
        ? `当前已保存独立 API Key：${tts.apiKeyPreview}（留空保存将保持不变）`
        : tts.usesSharedKey
          ? `未填独立 Key，将自动复用云端语音已保存的同源 API Key（${tts.sharedKeyPreview}）。`
          : '使用硅基流动同源地址时可自动复用云端语音 Key；本机自建服务（127.0.0.1）无需填写 Key。';
    }
    if (ttsClearKey) ttsClearKey.hidden = !tts.hasApiKey;
    if (!preserveInputs && ttsPresetsBox) {
      ttsPresetsBox.replaceChildren(...(tts.presets ?? []).map(preset => {
        const button = element('button', preset.name, 'action-button');
        button.type = 'button';
        button.dataset.url = preset.baseUrl;
        button.dataset.model = preset.model;
        button.addEventListener('click', () => {
          ttsMode.value = 'cloud';
          syncTtsModePanels();
          ttsUrl.value = preset.baseUrl;
          ttsModel.value = preset.model;
          ttsVoice.value = preset.voice || '';
          syncTtsPresets();
          byId('config-tts-status').textContent = `已填入「${preset.name}」预设。${preset.guide || '确认 Key 后点击「保存语音输出配置」或先试听。'}`;
        });
        return button;
      }));
      syncTtsPresets();
    }
    if (tts.local?.installing) scheduleLocalTtsPoll(request);
  }

  function displayPairing(pairing) {
    revealSequence++;
    byId('config-long-state').textContent = !pairing ? '配对文件不可用' : pairing.enabled ? '已启用，可在重启后继续配对。' : '已关闭';
    byId('config-long-show').hidden = codeEditor.hidden = !pairing;
    byId('config-long-show').textContent = '查看长效码';
    byId('config-long-toggle').textContent = pairing?.enabled ? '关闭长效码' : '启用长效码';
    for (const id of ['config-long-toggle', 'config-regenerate']) byId(id).disabled = !pairing;
  }

  function report(target, error) {
    if (error.status === 401) { lock(); setActiveNav('config-login'); target = 'config-login-status'; }
    const status = byId(target);
    status.textContent = localizeError(error, '操作失败，请稍后重试。');
    dismissibleError(status);
  }

  async function reload(startupKey) {
    const request = ++sequence;
    try {
      if (startupKey) await api('/api/configuration/unlock', { key: startupKey });
      const result = await api('/api/configuration');
      if (current(request)) display(result);
    } catch (error) {
      if (!current(request)) return;
      if (error.status === 401) lock();
      else report(view ? 'config-save-status' : 'config-login-status', error);
    }
  }

  installConfigurationTransfer(api, {
    flushPreferences, browserSettings,
    async onApplied(result) {
      await onTransferApplied?.(result);
      await reload();
    },
    report: (error, target = 'config-transfer-status') => report(target, error)
  });

  function clearStatus() {
    for (const id of ['config-login-status', 'config-mcp-status', 'config-notifications-status', 'config-client-defaults-status', 'config-accounts-status', 'config-save-status', 'config-speech-status', 'config-tts-status', 'config-pair-status', 'config-thread-status']) {
      const node = byId(id);
      if (node) node.textContent = '';
    }
  }
  byId('config-reload').addEventListener('click', () => { clearStatus(); void reload(); });
  byId('config-unlock').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter;
    const request = sequence;
    button.disabled = true;
    try {
      await api('/api/configuration/unlock', { code: byId('config-code').value });
      if (!current(request)) return;
      byId('config-code').value = '';
      clearStatus();
      await reload();
    } catch (error) { if (current(request)) report('config-login-status', error); }
    finally { button.disabled = false; }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!view) return;
    const button = event.submitter;
    const config = { origins: origins.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
      ipv6Mode: mode.value, ipv6Address: address.value };
    const revision = view.revision;
    const request = sequence;
    button.disabled = true;
    try {
      const next = await api('/api/configuration', { revision, config });
      if (!current(request)) return;
      if (view.endpoints.some(entry => entry.origin === location.origin) &&
          !next.endpoints.some(entry => entry.origin === location.origin)) {
        lock();
        const link = element('a', '从本地入口打开配置中心');
        link.href = next.endpoints[0].origin + '/settings';
        byId('config-login-status').replaceChildren('已保存，当前域名已移除。', link);
        return;
      }
      display(next);
      byId('config-save-status').textContent = '配置已保存。';
    } catch (error) { if (current(request)) report('config-save-status', error); }
    finally { button.disabled = false; }
  });

  byId('config-long-show').addEventListener('click', async () => {
    const button = byId('config-long-show');
    if (!view?.longPairing) return;
    if (button.textContent === '隐藏长效码') {
      displayPairing(view.longPairing);
      return;
    }
    const request = sequence;
    const reveal = ++revealSequence;
    const stillRequested = () => current(request) && reveal === revealSequence;
    try {
      const { code } = await api('/api/configuration/long-code');
      if (!stillRequested()) return;
      byId('config-long-state').textContent = code;
      button.textContent = '隐藏长效码';
    } catch (error) { if (stillRequested()) report('config-pair-status', error); }
  });

  async function changePairing(action) {
    if (!view?.longPairing) return;
    const request = sequence;
    const question = { disable: '关闭长效配对？用长效码配对或管理的设备将断开，可以从启动链接重新启用。',
      regenerate: '生成新的长效配对码并断开使用旧码的设备？' }[action];
    if (question && !window.confirm(question)) return;
    try {
      const next = await api('/api/configuration/long-pairing', { action, revision: view.longPairing.revision,
        ...(action === 'set' ? { code: newCode.value } : {}) });
      if (!current(request)) return;
      if (next.locked) {
        lock();
        byId('config-login-status').textContent = '长效配对已关闭。请使用启动窗口里的管理链接继续管理。';
        return;
      }
      if (!view) return;
      if (action === 'set') { newCode.value = ''; codeEditor.open = false; }
      // Network edits and pairing controls are saved independently.
      view.longPairing = next.longPairing;
      displayPairing(next.longPairing);
      byId('config-pair-status').textContent = action === 'set' ? '已保存长效配对码。' :
        action === 'regenerate' ? '已生成新的长效配对码。' : '已更新长效配对设置。';
    } catch (error) { if (current(request)) report('config-pair-status', error); }
  }
  byId('config-long-toggle').addEventListener('click', () => changePairing(view?.longPairing?.enabled ? 'disable' : 'enable'));
  byId('config-regenerate').addEventListener('click', () => changePairing('regenerate'));
  byId('config-code-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    try { await changePairing('set'); } finally { button.disabled = false; }
  });
  codeEditor.addEventListener('toggle', () => { if (!codeEditor.open) newCode.value = ''; });
  function speechPayload() {
    const localOnly = ['local-stream', 'windows-offline'].includes(speechMode.value) && speechPrivate.checked;
    if (localOnly && speechPolishEnabled.checked && !localPolishUrl(speechPolishUrl.value)) {
      throw new Error('纯本地模式请关闭 AI 纠错或选择本机 Ollama。如需云端文字纠错，请先取消勾选纯本地。');
    }
    return {
      ...planner.payload(),
      localOnly,
      refineMode: speechRefine.value,
      vendorKeys: vendorPayload(),
      neuralVad: speechVad.checked,
      normalizeNumbers: speechNumbers.checked,
      revision: view?.speech?.revision,
      mode: speechMode.value,
      localModel: speechLocalModel?.value || view?.speech?.localModel,
      autoPunctuation: speechAutoPunct ? speechAutoPunct.checked : true,
      autoCleanSpeech: speechAutoClean ? speechAutoClean.checked : true,
      autoFixTypos: speechAutoTypos ? speechAutoTypos.checked : true,
      autoFormat: speechAutoFormat ? speechAutoFormat.checked : true,
      customReplacements: speechReplacements ? speechReplacements.value.trim() : '',
      polishEnabled: speechPolishEnabled ? speechPolishEnabled.checked : false,
      polishBaseUrl: speechPolishUrl ? speechPolishUrl.value.trim() : '',
      polishApiKey: speechPolishKey ? speechPolishKey.value.trim() : '',
      clearPolishApiKey: clearStoredPolishKey && !(speechPolishKey && speechPolishKey.value.trim()),
      polishModel: speechPolishModel ? speechPolishModel.value.trim() : '',
      enabled: speechMode.value === 'cloud',
      baseUrl: speechUrl.value.trim(),
      apiKey: speechKey.value.trim(),
      clearApiKey: clearStoredSpeechKey && !speechKey.value.trim(),
      model: speechModel.value.trim(),
      language: speechLang.value,
      prompt: speechPrompt.value.trim()
    };
  }
  speechMode?.addEventListener('change', () => {
    if (speechMode.value !== 'cloud') {
      speechPrivate.checked = true;
      if (!localPolishUrl(speechPolishUrl.value)) speechPolishEnabled.checked = false;
      syncPolishPanel();
    }
    syncSpeechModePanels();
  });
  speechPrivate.addEventListener('change', () => {
    if (speechPrivate.checked && !localPolishUrl(speechPolishUrl.value)) speechPolishEnabled.checked = false;
    syncPolishPanel();
    syncSpeechModePanels();
  });
  speechRefine.addEventListener('change', syncSpeechModePanels);
  let applyingSpeech = false;
  async function applySpeechBundle(bundle, engine) {
    if (!view || applyingSpeech || view.speech?.local?.installing) return;
    const request = sequence;
    const status = byId('config-speech-status');
    applyingSpeech = true;
    speechForm.inert = true;
    status.textContent = '正在准备电脑识别组合包…';
    try {
      const next = await api('/api/configuration/speech', {
        bundle, engine, revision: view.speech.revision
      });
      if (!current(request) || !view) return;
      view.speech = next.speech;
      displaySpeech(next.speech);
      status.textContent = next.speech.local?.installing ? '正在电脑上下载，完成后自动切换。可以关闭此页面。'
        : next.speech.local?.error || '已应用 · ' + hostLabel(next.speech.route);
    } catch (error) {
      if (current(request)) report('config-speech-status', error);
    } finally { applyingSpeech = false; speechForm.inert = false; }
  }
  async function downloadPlanModel(id) {
    if (!view || !id || view.speech?.local?.installing) return;
    const request = sequence;
    const button = byId('config-speech-get');
    const status = byId('config-speech-status');
    const extra = speechExtras.find(row => row.id === id);
    if (extra) return changeRefiner(extra, false);
    button.disabled = true;
    try {
      const next = await api('/api/configuration/speech/local/install', {
        modelId: id, autoEnable: false, includePunctuation: false
      });
      if (!current(request) || !view) return;
      view.speech = next.speech;
      displaySpeech(next.speech, { preserveInputs: true });
      status.textContent = '正在准备初稿模型，完成后可继续选择和保存。';
    } catch (error) {
      if (current(request)) report('config-speech-status', error);
    } finally { button.disabled = false; }
  }

  async function changeRefiner(extra, remove) {
    const { id, name } = extra;
    if (!view || (remove && !window.confirm('删除 ' + name + ' 并停用该模型？'))) return;
    const request = sequence;
    const button = remove ? extra.remove : extra.install;
    button.disabled = true;
    try {
      const next = await api('/api/configuration/speech/local/refine-' + (remove ? 'delete' : 'install'), { modelId: id });
      if (!current(request)) return;
      view.speech = next.speech;
      if (remove && speechRefine.value === id) speechRefine.value = 'off';
      if (remove && id === 'silero') speechVad.checked = false;
      displaySpeech(next.speech, { preserveInputs: true });
      byId('config-speech-status').textContent = remove ? '已删除 ' + name + '。' : '正在下载并校验 ' + name + '…';
    } catch (error) {
      if (current(request)) report('config-speech-status', error);
    } finally { if (current(request) && !view?.speech?.local?.installing) button.disabled = false; }
  }
  for (const extra of speechExtras) {
    extra.install.addEventListener('click', () => changeRefiner(extra, false));
    extra.remove.addEventListener('click', () => changeRefiner(extra, true));
  }
  speechLocalModel?.addEventListener('change', () => {
    syncSpeechModePanels();
    if (view?.speech) renderLocalSpeechDetails(view.speech);
  });
  speechLocalInstall?.addEventListener('click', async () => {
    if (!view) return;
    const modelId = speechLocalModel.value;
    const chosen = view.speech?.local?.models?.find(item => item.id === modelId);
    const request = sequence;
    speechLocalInstall.disabled = true;
    try {
      if (chosen?.installed) {
        byId('config-speech-status').textContent = '正在切换到本地开源流式语音…';
        const next = await api('/api/configuration/speech', {
          ...speechPayload(),
          mode: 'local-stream',
          localModel: modelId
        });
        if (!current(request)) return;
        view.speech = next.speech;
        displaySpeech(next.speech);
        byId('config-speech-status').textContent = `已启用本地开源流式语音（${chosen.name}）。`;
      } else {
        byId('config-speech-status').textContent = modelId === 'morai-lite'
            ? '正在校验本机模型包…' : '正在启动一键下载并部署，请保持电脑联网…';
        const next = await api('/api/configuration/speech/local/install', {
          modelId,
          autoEnable: true,
          includePunctuation: speechAutoPunct ? speechAutoPunct.checked : true
        });
        if (!current(request)) return;
        view.speech = next.speech;
        displaySpeech(next.speech, { preserveInputs: true });
      }
    } catch (error) {
      if (current(request)) report('config-speech-status', error);
    } finally {
      if (current(request) && !view?.speech?.local?.installing) speechLocalInstall.disabled = false;
    }
  });
  speechLocalCancel?.addEventListener('click', async () => {
    const request = sequence;
    try {
      const next = await api('/api/configuration/speech/local/cancel', {});
      if (!current(request)) return;
      view.speech = next.speech;
      displaySpeech(next.speech, { preserveInputs: true });
      byId('config-speech-status').textContent = '已取消模型下载。';
    } catch (error) {
      if (current(request)) report('config-speech-status', error);
    }
  });
  speechLocalDelete?.addEventListener('click', async () => {
    if (!view || !window.confirm('删除此本地流式语音模型文件以释放磁盘空间？')) return;
    const request = sequence;
    try {
      const next = await api('/api/configuration/speech/local/delete', { modelId: speechLocalModel.value });
      if (!current(request)) return;
      view.speech = next.speech;
      displaySpeech(next.speech);
      byId('config-speech-status').textContent = '已删除本地模型文件。';
    } catch (error) {
      if (current(request)) report('config-speech-status', error);
    }
  });
  speechPunctInstall?.addEventListener('click', async () => {
    if (!view) return;
    const request = sequence;
    speechPunctInstall.disabled = true;
    try {
      byId('config-speech-status').textContent = '正在下载自动标点模型（CT-Transformer · 约 72 MB）…';
      const next = await api('/api/configuration/speech/local/punct-install', {});
      if (!current(request)) return;
      view.speech = next.speech;
      displaySpeech(next.speech, { preserveInputs: true });
    } catch (error) {
      if (current(request)) report('config-speech-status', error);
    } finally {
      if (current(request) && !view?.speech?.local?.installing) speechPunctInstall.disabled = false;
    }
  });
  speechPunctDelete?.addEventListener('click', async () => {
    if (!view || !window.confirm('删除自动标点模型？删除后将回退为轻量句末标点。')) return;
    const request = sequence;
    try {
      const next = await api('/api/configuration/speech/local/punct-delete', {});
      if (!current(request)) return;
      view.speech = next.speech;
      displaySpeech(next.speech, { preserveInputs: true });
      byId('config-speech-status').textContent = '已删除自动标点模型。';
    } catch (error) {
      if (current(request)) report('config-speech-status', error);
    }
  });
  speechUrl?.addEventListener('input', syncSpeechPresets);
  speechModel?.addEventListener('input', syncSpeechPresets);
  speechKey?.addEventListener('input', () => { if (speechKey.value.trim()) clearStoredSpeechKey = false; });
  speechClearKey?.addEventListener('click', () => {
    clearStoredSpeechKey = true;
    speechKey.value = '';
    byId('config-speech-key-hint').textContent = '已标记清除 API Key，点击「保存语音配置」后生效。';
  });
  speechPolishEnabled?.addEventListener('change', syncPolishPanel);
  speechPolishUrl?.addEventListener('input', syncPolishPresets);
  speechPolishModel?.addEventListener('input', syncPolishPresets);
  speechPolishKey?.addEventListener('input', () => { if (speechPolishKey.value.trim()) clearStoredPolishKey = false; });
  speechPolishClearKey?.addEventListener('click', () => {
    clearStoredPolishKey = true;
    speechPolishKey.value = '';
    byId('config-speech-polish-key-hint').textContent = '已标记清除独立 AI 纠错 Key，点击「保存语音配置」后生效。';
  });
  byId('config-speech-polish-test')?.addEventListener('click', async () => {
    if (!view) return;
    const button = byId('config-speech-polish-test');
    const request = sequence;
    button.disabled = true;
    byId('config-speech-status').textContent = '正在测试 AI 上下文纠错效果…';
    try {
      const result = await api('/api/configuration/speech/polish-test', speechPayload());
      if (current(request)) byId('config-speech-status').textContent = result.message || 'AI 上下文纠错测试成功。';
    } catch (error) {
      if (current(request)) report('config-speech-status', error);
    } finally {
      button.disabled = false;
    }
  });
  speechForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!view) return;
    const button = byId('config-speech-save');
    const customSave = byId('config-speech-save-custom');
    if (button.disabled) return;
    customSave.disabled = true;
    const request = sequence;
    button.disabled = true;
    byId('config-speech-status').textContent = '正在保存语音配置…';
    try {
      const next = await api('/api/configuration/speech', speechPayload());
      if (!current(request)) return;
      view.speech = next.speech;
      displaySpeech(next.speech);
      byId('config-speech-status').textContent = vendorNames[next.speech.refineMode]
        ? '已保存。在「预览精修」模式下，录音将发送至' + vendorNames[next.speech.refineMode] + '复核。'
        : next.speech.mode === 'local-stream' ? '已保存，电脑识别使用' + hostLabel(next.speech.route) + '。'
        : next.speech.mode === 'cloud' ? '云端语音转写配置已保存并生效。'
          : next.speech.mode === 'windows-offline' ? '已切换为本机 Windows 离线语音。' : '已停用语音转写。';
    } catch (error) {
      if (current(request)) report('config-speech-status', error);
    } finally {
      button.disabled = customSave.disabled = false;
      if (button.offsetParent && event.submitter === customSave && current(request)) {
        byId('config-speech-status').scrollIntoView({ block: 'nearest' });
      }
    }
  });
  byId('config-speech-test')?.addEventListener('click', async () => {
    if (!view) return;
    const button = byId('config-speech-test');
    const request = sequence;
    button.disabled = true;
    byId('config-speech-status').textContent = '正在测试云端语音接口连通性…';
    try {
      const result = await api('/api/configuration/speech/test', speechPayload());
      if (current(request)) byId('config-speech-status').textContent = result.message || '云端语音转写接口连接成功。';
    } catch (error) {
      if (current(request)) report('config-speech-status', error);
    } finally {
      button.disabled = false;
    }
  });

  function ttsPayload() {
    return {
      revision: view?.tts?.revision,
      mode: ttsMode?.value || 'browser',
      localModel: ttsLocalModel?.value || view?.tts?.localModel,
      localSpeakerId: ttsLocalSpeaker ? Number(ttsLocalSpeaker.value) : (view?.tts?.localSpeakerId ?? 0),
      speed: ttsSpeed ? Number(ttsSpeed.value) : 1.05,
      autoSpeak: ttsAutoSpeak ? ttsAutoSpeak.checked : false,
      azureRegion: ttsAzureRegion?.value.trim() || 'eastasia',
      azureKey: ttsAzureKey?.value.trim() || '',
      clearAzureKey: clearStoredAzureKey && !(ttsAzureKey && ttsAzureKey.value.trim()),
      azureVoice: ttsAzureVoice?.value.trim() || 'zh-CN-XiaoxiaoNeural',
      baseUrl: ttsUrl?.value.trim() || '',
      apiKey: ttsKey?.value.trim() || '',
      clearApiKey: clearStoredTtsKey && !(ttsKey && ttsKey.value.trim()),
      model: ttsModel?.value.trim() || '',
      voice: ttsVoice?.value.trim() || ''
    };
  }
  ttsMode?.addEventListener('change', syncTtsModePanels);
  ttsAzureRegion?.addEventListener('input', syncAzureRegions);
  ttsAzureVoiceSelect?.addEventListener('change', () => {
    if (ttsAzureVoiceSelect.value !== '__custom__' && ttsAzureVoice) {
      ttsAzureVoice.value = ttsAzureVoiceSelect.value;
    }
  });
  ttsAzureVoice?.addEventListener('input', syncAzureVoiceSelect);
  ttsAzureKey?.addEventListener('input', () => { if (ttsAzureKey.value.trim()) clearStoredAzureKey = false; });
  ttsAzureClearKey?.addEventListener('click', () => {
    clearStoredAzureKey = true;
    ttsAzureKey.value = '';
    byId('config-tts-azure-key-hint').textContent = '已标记清除 Azure Speech Key，点击「保存语音输出配置」后生效。';
  });
  ttsLocalModel?.addEventListener('change', () => { if (view?.tts) renderLocalTtsDetails(view.tts, { preserveSpeaker: false }); });
  ttsSpeed?.addEventListener('input', () => {
    if (ttsSpeedVal) ttsSpeedVal.textContent = `${Number(ttsSpeed.value).toFixed(2).replace(/0$/, '')}x`;
  });
  ttsUrl?.addEventListener('input', syncTtsPresets);
  ttsModel?.addEventListener('input', syncTtsPresets);
  ttsKey?.addEventListener('input', () => { if (ttsKey.value.trim()) clearStoredTtsKey = false; });
  ttsClearKey?.addEventListener('click', () => {
    clearStoredTtsKey = true;
    ttsKey.value = '';
    byId('config-tts-key-hint').textContent = '已标记清除独立 TTS Key，点击「保存语音输出配置」后生效。';
  });
  ttsLocalInstall?.addEventListener('click', async () => {
    if (!view) return;
    const modelId = ttsLocalModel.value;
    const chosen = view.tts?.local?.models?.find(item => item.id === modelId);
    const request = sequence;
    ttsLocalInstall.disabled = true;
    try {
      if (chosen?.installed) {
        byId('config-tts-status').textContent = '正在切换到本地离线 TTS…';
        const next = await api('/api/configuration/tts', {
          ...ttsPayload(),
          mode: 'local',
          localModel: modelId
        });
        if (!current(request)) return;
        view.tts = next.tts;
        displayTts(next.tts);
        byId('config-tts-status').textContent = `已启用本地离线 TTS（${chosen.name}）。`;
      } else {
        byId('config-tts-status').textContent = '正在一键下载并解压开源 TTS 模型，请保持电脑联网…';
        const next = await api('/api/configuration/tts/local/install', { modelId, autoEnable: true });
        if (!current(request)) return;
        view.tts = next.tts;
        displayTts(next.tts, { preserveInputs: true });
      }
    } catch (error) {
      if (current(request)) report('config-tts-status', error);
    } finally {
      if (current(request) && !view?.tts?.local?.installing) ttsLocalInstall.disabled = false;
    }
  });
  ttsLocalCancel?.addEventListener('click', async () => {
    const request = sequence;
    try {
      const next = await api('/api/configuration/tts/local/cancel', {});
      if (!current(request)) return;
      view.tts = next.tts;
      displayTts(next.tts, { preserveInputs: true });
      byId('config-tts-status').textContent = '已取消 TTS 模型下载。';
    } catch (error) {
      if (current(request)) report('config-tts-status', error);
    }
  });
  ttsLocalDelete?.addEventListener('click', async () => {
    if (!view || !window.confirm('删除此本地 TTS 模型文件以释放磁盘空间？')) return;
    const request = sequence;
    try {
      const next = await api('/api/configuration/tts/local/delete', { modelId: ttsLocalModel.value });
      if (!current(request)) return;
      view.tts = next.tts;
      displayTts(next.tts);
      byId('config-tts-status').textContent = '已删除本地 TTS 模型文件。';
    } catch (error) {
      if (current(request)) report('config-tts-status', error);
    }
  });
  ttsForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!view) return;
    const button = byId('config-tts-save');
    const request = sequence;
    button.disabled = true;
    byId('config-tts-status').textContent = '正在保存语音输出配置…';
    try {
      const next = await api('/api/configuration/tts', ttsPayload());
      if (!current(request)) return;
      view.tts = next.tts;
      displayTts(next.tts);
      byId('config-tts-status').textContent = next.tts.mode === 'local'
        ? '本地离线 TTS 配置已保存并生效。'
        : next.tts.mode === 'azure' ? 'Azure Speech 官方 TTS 配置已保存并生效。'
        : next.tts.mode === 'cloud' ? '云端 / 自建 TTS 配置已保存并生效。'
        : next.tts.mode === 'browser' ? '已切换为系统浏览器内置朗读。' : '已关闭语音输出。';
    } catch (error) {
      if (current(request)) report('config-tts-status', error);
    } finally {
      button.disabled = false;
    }
  });
  async function previewSpeech(blob) {
    if (previewAudio) {
      previewAudio.pause();
      URL.revokeObjectURL(previewAudio.src);
    }
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    previewAudio = audio;
    audio.addEventListener('ended', () => URL.revokeObjectURL(url), { once: true });
    audio.addEventListener('error', () => URL.revokeObjectURL(url), { once: true });
    await audio.play();
  }
  byId('config-tts-test')?.addEventListener('click', async () => {
    if (!view) return;
    const payload = ttsPayload();
    const button = byId('config-tts-test');
    const request = sequence;
    if (payload.mode === 'off') {
      byId('config-tts-status').textContent = '请先选择一种语音合成引擎后再试听。';
      return;
    }
    if (payload.mode === 'browser') {
      if (!window.speechSynthesis) {
        byId('config-tts-status').textContent = '当前浏览器不支持内置语音合成。';
        return;
      }
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance('你好，这是 MORAI 系统浏览器朗读试听，Hello World！');
      utter.lang = 'zh-CN';
      utter.rate = payload.speed || 1.05;
      window.speechSynthesis.speak(utter);
      byId('config-tts-status').textContent = '正在使用系统浏览器朗读试听…';
      return;
    }
    button.disabled = true;
    byId('config-tts-status').textContent = '正在合成试听音频…';
    try {
      const response = await fetch('/api/configuration/tts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || `试听失败（HTTP ${response.status}）`);
      }
      const blob = await response.blob();
      if (!current(request)) return;
      await previewSpeech(blob);
      byId('config-tts-status').textContent = '正在播放试听音频…';
    } catch (error) {
      if (current(request)) report('config-tts-status', error);
    } finally {
      button.disabled = false;
    }
  });

  function syncAccountClientFields() {
    const clientSelect = byId('config-account-client');
    const regionField = byId('config-account-region-field');
    const wsModeSelect = byId('config-account-workspace-mode');
    if (regionField) regionField.hidden = clientSelect?.value !== 'kimi';
    if (wsModeSelect) wsModeSelect.value = clientSelect?.value === 'kimi' ? 'shared' : 'shared';
  }
  byId('config-account-client')?.addEventListener('change', syncAccountClientFields);
  syncAccountClientFields();

  function placeAccountLogin(reveal = false) {
    if (!loginBox) return;
    const card = accountCards.get(activeLoginAccountId);
    if (!card || loginBox.hidden) {
      if (loginBox.parentElement !== loginHome) loginHome.append(loginBox);
      return;
    }
    if (loginBox.parentElement !== card) card.append(loginBox);
    // Polling may rerender the list. Only an explicit login should scroll.
    if (reveal) requestAnimationFrame(() => {
      if (!page.hidden && !loginBox.hidden && loginBox.parentElement === card) {
        loginBox.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    });
  }

  function renderAccountLoginBox(login, reveal = false) {
    const box = loginBox;
    if (!box) return;
    if (!login || login.status === 'cancelled') {
      box.hidden = true;
      activeLoginAccountId = '';
      loginAttempt++;
      placeAccountLogin();
      byId('config-account-login-url').removeAttribute('href');
      for (const id of ['code', 'url', 'output', 'msg', 'feedback']) {
        byId('config-account-login-' + id).textContent = '';
      }
      clearTimeout(accountLoginPollTimer);
      accountLoginPollTimer = undefined;
      return;
    }
    box.hidden = false;
    const nextAccount = login.accountId || activeLoginAccountId;
    if (nextAccount !== activeLoginAccountId || reveal) byId('config-account-login-feedback').textContent = '';
    activeLoginAccountId = nextAccount;
    placeAccountLogin(reveal);
    const title = byId('config-account-login-title');
    if (title) {
      const prefix = clientTitles[login.client] || login.client || '客户端';
      title.textContent = login.status === 'succeeded'
        ? `${prefix} 登录成功`
        : login.status === 'failed'
          ? `${prefix} 登录失败`
          : `${prefix} 设备码登录`;
    }
    const msg = byId('config-account-login-msg');
    if (msg) msg.textContent = login.message || '';
    const urlRow = byId('config-account-login-url-row');
    const urlLink = byId('config-account-login-url');
    if (urlRow && urlLink) {
      urlRow.hidden = !login.verificationUrl;
      urlLink.removeAttribute('href');
      urlLink.textContent = '';
      if (login.verificationUrl) {
        urlLink.href = login.verificationUrl;
        urlLink.textContent = login.verificationUrl + ' ↗';
      }
    }
    const codeRow = byId('config-account-login-code-row');
    const codeEl = byId('config-account-login-code');
    if (codeRow && codeEl) {
      codeRow.hidden = !login.userCode;
      codeEl.textContent = login.userCode || '';
    }
    const outputEl = byId('config-account-login-output');
    if (outputEl) {
      outputEl.hidden = !login.output || (Boolean(login.verificationUrl) && login.status === 'pending');
      outputEl.textContent = login.output || '';
    }
    const cancelBtn = byId('config-account-login-cancel');
    if (cancelBtn) cancelBtn.textContent = login.status === 'pending' ? '取消' : '关闭';
  }

  function scheduleAccountLoginPoll(accountId) {
    clearTimeout(accountLoginPollTimer);
    if (!accountId) return;
    const request = sequence;
    const attempt = loginAttempt;
    accountLoginPollTimer = setTimeout(async () => {
      if (!current(request) || activeLoginAccountId !== accountId) return;
      try {
        const result = await api('/api/configuration/accounts/login/status?' + new URLSearchParams({ id: accountId }));
        if (!current(request) || attempt !== loginAttempt || activeLoginAccountId !== accountId) return;
        if (Array.isArray(result.accounts)) displayAccounts(result.accounts);
        if (Array.isArray(result.agents)) onAgentsChanged?.(result.agents);
        if (result.login) {
          renderAccountLoginBox(result.login);
          if (result.login.status === 'pending') {
            scheduleAccountLoginPoll(accountId);
          } else if (result.login.status === 'succeeded') {
            onAccountLogin?.(accountId);
            byId('config-accounts-status').textContent = result.login.message || '账号登录成功。';
          }
        }
      } catch {
        if (current(request) && attempt === loginAttempt && activeLoginAccountId === accountId) scheduleAccountLoginPoll(accountId);
      }
    }, 1500);
  }

  function installPool(client, title) {
    const template = byId('config-codex-pool');
    if (!template) return;
    const poolForm = client === 'codex' ? template : template.cloneNode(true);
    const prefix = client === 'codex' ? '' : client + '-';
    if (prefix) {
      poolForm.id = 'config-' + client + '-pool';
      for (const node of poolForm.querySelectorAll('[id]')) node.id = prefix + node.id;
      poolForm.querySelector('label').lastChild.textContent = title + ' 多账号聚合';
      const hints = poolForm.querySelectorAll('.config-hint');
      hints[0].textContent = '单独增加「' + title + ' · 聚合」入口，原账号仍可独立使用。关闭后保留聚合会话。';
      hints[1].textContent = '按顺序选择至少两个' + (client === 'kimi' ? '已登录账号。' : '已连接的隔离桌面。') +
        '额度耗尽后，备用账号将在新会话中接收已保存的对话和工具记录。原生进程、审批和附件不会迁移。';
      template.parentNode.insertBefore(poolForm, byId('config-accounts-list'));
    }
    const field = name => byId(prefix + name);
    const poolEnabled = field('pool-enabled');
    let poolIds = [];
    function highlight() {
      if (poolForm.hidden) return;
      const account = getPoolAccount?.(client);
      for (const row of field('pool-members').children) {
        const current = account?.id === row.dataset.poolId;
        const badge = row.querySelector('.quota-detail-badge');
        if (!current) {
          if (badge) { badge.remove(); delete row.dataset.active; }
        } else if (!badge) {
          row.dataset.active = 'true';
          row.querySelector('.config-check > span').append(element('span', account.text, 'quota-detail-badge'));
        } else if (badge.textContent !== account.text) badge.textContent = account.text;
      }
    }
    function renderPool() {
      if (!poolForm || !view?.pools?.[client]) return;
      const pool = view.pools[client];
      field('pool-timing').textContent = poolTiming(client, pool);
      const accounts = view.accounts.filter(a => a.client === client);
      const selected = poolIds.map(id => accounts.find(a => a.id === id)).filter(Boolean);
      const label = field('pool-state');
      label.textContent = pool.enabled ? '已开启 · ' + pool.memberIds.length + ' 个账号' : '未开启';
      label.dataset.ready = String(pool.enabled);
      field('pool-options').hidden = !poolEnabled.checked;
      const list = field('pool-members');
      list.replaceChildren();
      for (const account of [...selected, ...accounts.filter(a => !poolIds.includes(a.id))]) {
        const row = element('div', '', 'pool-member');
        row.setAttribute('role', 'listitem');
        row.dataset.poolId = account.id;
        const index = poolIds.indexOf(account.id);
        const check = element('label', '', 'config-check');
        const box = element('input');
        box.type = 'checkbox';
        box.value = account.id;
        box.checked = index >= 0;
        box.disabled = index < 0 && !account.auth?.loggedIn;
        box.addEventListener('change', () => {
          poolIds = box.checked ? [...poolIds, account.id] : poolIds.filter(id => id !== account.id);
          renderPool();
        });
        const name = element('span', account.label);
        const info = pool.members.find(m => m.id === account.id);
        const detail = !account.auth?.loggedIn ? '请先登录' : info?.blockedUntil > Date.now()
          ? '额度已用完，稍后重试' : index < 0 ? '未加入' : index === 0 ? '首选' : '备用 ' + index;
        name.append(element('small', detail));
        check.append(box, name);
        if (index >= 0) row.append(element('span', String(index + 1), 'pool-rank'));
        row.append(check);
        if (index >= 0) orderControls(row, account.label, index, poolIds.length, (from, to) => {
          moveMember(poolIds, from, to);
          renderPool();
        });
        list.append(row);
      }
      highlight();
      field('pool-status').textContent = poolEnabled.checked && selected.length < 2
        ? '还需选择 ' + (2 - selected.length) + ' 个账号'
        : poolEnabled.checked && JSON.stringify(poolIds) !== JSON.stringify(pool.memberIds) ? '顺序尚未保存' : '';
      field('pool-save').disabled = poolEnabled.checked
        ? selected.length < 2 || selected.some(a => !a.auth?.loggedIn) : !pool.enabled;
    }

    poolEnabled?.addEventListener('change', renderPool);
    poolForm?.addEventListener('submit', async event => {
      event.preventDefault();
      if (!view?.pools?.[client]) return;
      const request = sequence;
      const enabled = poolEnabled.checked;
      field('pool-save').disabled = true;
      poolForm.inert = true;
      try {
        const result = await api('/api/configuration/' + client + '-pool', {
          enabled, memberIds: enabled ? poolIds : [], revision: view.pools[client].revision
        });
        if (!current(request)) return;
        displayAccounts(result.accounts, { [client]: result.pools[client] });
        onAgentsChanged?.(result.agents, enabled ? client + '-pool' : undefined);
        field('pool-status').textContent = enabled ? '已保存，可在本机客户端列表选择「' + title + ' · 聚合」。无需重启 MORAI。' : '已关闭，聚合会话已保留。';
      } catch (error) {
        if (current(request)) {
          renderPool();
          report(field('pool-status').id, error);
        }
      } finally {
        poolForm.inert = false;
      }
    });

    return {
      highlight,
      reset() {
        poolIds = [];
        field('pool-members').replaceChildren();
        poolForm.hidden = true;
      },
      update(rows, pool) {
        if (pool) {
          view.pools[client] = pool;
          poolEnabled.checked = pool.enabled;
          poolIds = [...pool.memberIds];
        }
        poolIds = poolIds.filter(id => rows.some(a => a.id === id));
        poolForm.hidden = !view.pools[client] || !rows.some(a => a.client === client);
        if (!poolForm.hidden) renderPool();
      }, client
    };
  }

  function displayAccounts(accounts, pools) {
    const list = byId('config-accounts-list');
    if (!list) return;
    const focusedLoginControl = loginBox?.contains(document.activeElement) ? document.activeElement : null;
    if (loginBox && loginBox.parentElement !== loginHome) loginHome.append(loginBox);
    accountCards.clear();
    list.replaceChildren();
    const rows = Array.isArray(accounts) ? accounts : [];
    if (view) {
      view.accounts = rows;
      view.pools ??= {};
      for (const panel of poolPanels) panel.update(rows, pools?.[panel.client]);
    }
    const grouped = new Map([['codex', []], ['kimi', []], ['antigravity', []]]);
    for (const acc of rows) {
      if (!grouped.has(acc.client)) grouped.set(acc.client, []);
      grouped.get(acc.client).push(acc);
    }

    const pendingAccount = rows.find(acc => acc.activeLogin?.status === 'pending' &&
      (!activeLoginAccountId || activeLoginAccountId === acc.id));

    for (const [client, items] of grouped) {
      if (!items.length) continue;
      const group = element('section', '', 'account-group');
      const head = element('div', '', 'account-group-head');
      head.append(element('strong', clientTitles[client] || client), element('span', `${items.length} 个账号`, 'account-pill'));
      group.append(head);

      for (const acc of items) {
        const card = element('article', '', 'account-card');
        accountCards.set(acc.id, card);
        const top = element('div', '', 'account-card-top');
        const title = element('span', '', 'account-card-title');
        title.append(element('span', acc.label));
        if (acc.isDefault) title.append(element('span', '默认', 'account-pill'));
        else title.append(element('span', acc.workspaceMode === 'shared' ? '共用工作区' : '独立工作区', 'account-pill'));
        if (acc.region === 'global') title.append(element('span', '国际版', 'account-pill'));
        else if (acc.region === 'mainland-cn') title.append(element('span', '国内版', 'account-pill'));
        const badge = element('span', acc.auth?.loggedIn ? (acc.mode || '已就绪') : (client === 'kimi' ? '需登录' : acc.mode || '未登录'), 'account-pill');
        badge.dataset.ready = String(Boolean(acc.auth?.loggedIn));
        top.append(title, badge);

        const meta = element('p', acc.auth?.detail || '', 'account-card-meta');
        const actions = element('div', '', 'account-card-actions');

        if (client === 'codex') {
          const deviceBtn = element('button', '设备码登录', 'action-button primary');
          deviceBtn.type = 'button';
          deviceBtn.addEventListener('click', () => void triggerAccountLogin(acc, { method: 'device' }));
          const keyBtn = element('button', 'API Key 登录', 'action-button');
          keyBtn.type = 'button';
          keyBtn.addEventListener('click', async () => {
            const apiKey = window.prompt(`请输入「${acc.displayLabel}」的 OpenAI API Key（仅提交给本机 codex login，不保存在 MORAI）：`);
            if (!apiKey || !apiKey.trim()) return;
            await triggerAccountLogin(acc, { method: 'api-key', apiKey: apiKey.trim() });
          });
          actions.append(deviceBtn, keyBtn);
        } else if (client === 'kimi') {
          const deviceBtn = element('button', '设备码登录', 'action-button primary');
          deviceBtn.type = 'button';
          deviceBtn.addEventListener('click', () => void triggerAccountLogin(acc, { method: 'device', region: acc.region }));
          actions.append(deviceBtn);
        } else if (client === 'antigravity' && !acc.isDefault) {
          const launchBtn = element('button', acc.auth?.loggedIn ? '重新连接隔离桌面' : '启动隔离桌面（登录）', 'action-button primary');
          launchBtn.type = 'button';
          launchBtn.addEventListener('click', () => void triggerAccountLogin(acc, { method: 'desktop' }));
          actions.append(launchBtn);
        }

        if (!acc.isDefault) {
          const nextWsMode = acc.workspaceMode === 'shared' ? 'isolated' : 'shared';
          const wsBtn = element('button', nextWsMode === 'shared' ? '改为共用工作区' : '改为独立工作区', 'action-button');
          wsBtn.type = 'button';
          wsBtn.addEventListener('click', async () => {
            const request = sequence;
            wsBtn.disabled = true;
            try {
              const res = await api('/api/configuration/accounts/workspace-mode', { id: acc.id, workspaceMode: nextWsMode });
              if (!current(request)) return;
              displayAccounts(res.accounts);
              if (Array.isArray(res.agents)) onAgentsChanged?.(res.agents);
              byId('config-accounts-status').textContent = `已将「${acc.label}」切换为${nextWsMode === 'shared' ? '共用默认工作区' : '独立工作区'}。`;
            } catch (error) { if (current(request)) report('config-accounts-status', error); }
            finally { wsBtn.disabled = false; }
          });

          const renameBtn = element('button', '重命名', 'action-button');
          renameBtn.type = 'button';
          renameBtn.addEventListener('click', async () => {
            const nextLabel = window.prompt('输入新的账号名称：', acc.label);
            if (!nextLabel || !nextLabel.trim() || nextLabel.trim() === acc.label) return;
            const request = sequence;
            try {
              const res = await api('/api/configuration/accounts/rename', { id: acc.id, label: nextLabel.trim() });
              if (!current(request)) return;
              displayAccounts(res.accounts);
              if (Array.isArray(res.agents)) onAgentsChanged?.(res.agents);
              byId('config-accounts-status').textContent = `已重命名为「${nextLabel.trim()}」。`;
            } catch (error) { if (current(request)) report('config-accounts-status', error); }
          });

          const delBtn = element('button', '删除', 'action-button');
          delBtn.type = 'button';
          delBtn.addEventListener('click', async () => {
            if (!window.confirm(`确定移除账号「${acc.displayLabel}」？`)) return;
            const removeData = window.confirm('是否同时清理该账号的本地隔离目录与历史记录？（点「取消」则仅从列表移除，保留本地文件）');
            const request = sequence;
            try {
              const res = await api('/api/configuration/accounts/delete', { id: acc.id, removeData });
              if (!current(request)) return;
              if (activeLoginAccountId === acc.id) renderAccountLoginBox(null);
              displayAccounts(res.accounts);
              if (Array.isArray(res.agents)) onAgentsChanged?.(res.agents);
              byId('config-accounts-status').textContent = `已移除账号「${acc.displayLabel}」。`;
            } catch (error) { if (current(request)) report('config-accounts-status', error); }
          });
          actions.append(wsBtn, renameBtn, delBtn);
        }

        card.append(top, meta, actions);
        group.append(card);
      }
      list.append(group);
    }
    if (pendingAccount) {
      renderAccountLoginBox({ ...pendingAccount.activeLogin, accountId: pendingAccount.id });
      scheduleAccountLoginPoll(pendingAccount.id);
    } else if (activeLoginAccountId && !accountCards.has(activeLoginAccountId)) {
      renderAccountLoginBox(null);
    } else {
      placeAccountLogin();
    }
    if (focusedLoginControl && !loginBox.hidden) focusedLoginControl.focus({ preventScroll: true });
  }

  async function triggerAccountLogin(acc, params) {
    const request = sequence;
    const interactive = acc.client !== 'antigravity';
    const attempt = interactive ? ++loginAttempt : loginAttempt;
    if (interactive) {
      clearTimeout(accountLoginPollTimer);
      renderAccountLoginBox({ accountId: acc.id, client: acc.client, status: 'pending',
        message: '正在请求登录授权…' }, true);
    }
    byId('config-accounts-status').textContent = acc.client === 'antigravity'
      ? `正在电脑端启动「${acc.displayLabel}」的隔离 Antigravity 桌面窗口…`
      : '';
    try {
      const res = await api('/api/configuration/accounts/login', { id: acc.id, ...params });
      if (!current(request) || interactive && attempt !== loginAttempt) return;
      if (!res?.login) throw new Error('未收到登录信息，请重试。');
      if (Array.isArray(res.accounts)) displayAccounts(res.accounts);
      if (Array.isArray(res.agents)) onAgentsChanged?.(res.agents);
      if (interactive && attempt !== loginAttempt) return;
      if (acc.client === 'antigravity') {
        byId('config-accounts-status').textContent = res.login.message || '已启动隔离 Antigravity 桌面窗口。';
      } else {
        renderAccountLoginBox({ ...res.login, accountId: acc.id, client: acc.client }, true);
        if (res.login.status === 'pending') {
          scheduleAccountLoginPoll(acc.id);
        } else {
          if (res.login.status === 'succeeded') onAccountLogin?.(acc.id);
          byId('config-accounts-status').textContent = res.login.message || '登录已完成。';
        }
      }
    } catch (error) {
      if (!current(request) || interactive && attempt !== loginAttempt) return;
      if (interactive) renderAccountLoginBox({ accountId: acc.id, client: acc.client, status: 'failed', message: error.message }, true);
      report('config-accounts-status', error);
    }
  }

  byId('config-account-add-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!view) return;
    const client = byId('config-account-client')?.value;
    const labelInput = byId('config-account-label');
    const region = byId('config-account-region')?.value;
    const workspaceMode = byId('config-account-workspace-mode')?.value || 'shared';
    const button = event.submitter;
    const request = sequence;
    if (button) button.disabled = true;
    try {
      const res = await api('/api/configuration/accounts', { client, label: labelInput?.value || '', region, workspaceMode });
      if (!current(request)) return;
      if (labelInput) labelInput.value = '';
      displayAccounts(res.accounts);
      if (Array.isArray(res.agents)) onAgentsChanged?.(res.agents);
      byId('config-accounts-status').textContent = `已添加账号「${res.account?.label || ''}」，可立即点击登录。`;
    } catch (error) {
      if (current(request)) report('config-accounts-status', error);
    } finally {
      if (button) button.disabled = false;
    }
  });

  byId('config-accounts-reload')?.addEventListener('click', async () => {
    if (!view) return;
    const request = sequence;
    try {
      const res = await api('/api/configuration/accounts');
      if (!current(request)) return;
      displayAccounts(res.accounts, res.pools ?? { codex: res.codexPool });
      if (Array.isArray(res.agents)) onAgentsChanged?.(res.agents);
      byId('config-accounts-status').textContent = '账号状态已刷新。';
    } catch (error) {
      if (current(request)) report('config-accounts-status', error);
    }
  });

  byId('config-account-login-cancel')?.addEventListener('click', async () => {
    const id = activeLoginAccountId;
    renderAccountLoginBox(null);
    if (!id) return;
    try { await api('/api/configuration/accounts/login/cancel', { id }); } catch {}
  });

  byId('config-account-login-copy')?.addEventListener('click', async () => {
    const code = byId('config-account-login-code')?.textContent?.trim();
    if (!code) return;
    try {
      await copyText(code);
      byId('config-account-login-feedback').textContent = '设备码已复制。';
    } catch (error) {
      report('config-accounts-status', error);
    }
  });

  const defaultTarget = byId('config-client-defaults-target');
  const clientDefaultMeta = Object.entries(clientTitles).flatMap(([client, name]) => [
    { id: client, client, name: name + ' · 普通账号', hint: '适用于该客户端的主账号和副账号。' },
    { id: client + '-pool', client, name: name + ' · 聚合', pool: true, hint: '只覆盖该聚合的新会话，不修改普通账号的默认值。' }
  ]);
  function showDefaultTarget() {
    for (const card of byId('config-client-defaults-list').children) card.hidden = card.dataset.client !== defaultTarget.value;
  }
  defaultTarget?.addEventListener('change', showDefaultTarget);

  function defaultPermissions(meta, entry, inherit) {
    const permBlock = element('div', '', 'client-default-block');
    permBlock.append(element('div', '默认审批与权限模式', 'client-default-label'));
    const permGrid = element('div', '', 'perm-choice-list');
    const hiddenPerm = element('input');
    hiddenPerm.type = 'hidden';
    hiddenPerm.name = `${meta.id}-permissionMode`;
    hiddenPerm.value = entry.permissionMode || '';
    permBlock.append(hiddenPerm);

    const allModes = [
      { id: '', label: inherit, tone: 'neutral', icon: 'settings', description: meta.pool ? '使用普通账号的新会话审批权限' : '保持客户端自身默认权限策略' },
      ...(entry.permissionModes || [])
    ];
    const buttons = [];
    const syncPerm = selectedId => {
      hiddenPerm.value = selectedId;
      for (const btn of buttons) {
        const active = btn.dataset.modeId === selectedId;
        btn.dataset.selected = String(active);
        btn.setAttribute('aria-pressed', String(active));
      }
    };
    for (const mode of allModes) {
      const btn = element('button', '', 'perm-choice-item');
      btn.type = 'button';
      btn.dataset.modeId = mode.id;
      btn.dataset.tone = mode.tone || 'safe';
      const lead = element('span', '', 'perm-choice-icon');
      lead.append(icon(mode.icon || 'shield'));
      const copy = element('span', '', 'perm-choice-copy');
      copy.append(element('strong', mode.label, 'perm-choice-title'), element('small', mode.description || '', 'perm-choice-desc'));
      const mark = element('span', '', 'perm-choice-check');
      mark.append(icon('check'));
      btn.append(lead, copy, mark);
      btn.addEventListener('click', () => syncPerm(mode.id));
      buttons.push(btn);
      permGrid.append(btn);
    }
    syncPerm(entry.permissionMode || '');
    permBlock.append(permGrid);
    return permBlock;
  }

  function displayClientDefaults(data, preferred = defaultTarget?.value) {
    const list = byId('config-client-defaults-list');
    if (!list) return;
    if (!data?.clients) {
      list.replaceChildren();
      return;
    }
    const efforts = data.efforts ?? [{ id: '', label: '跟随客户端默认' }];
    const targets = clientDefaultMeta.filter(meta => data.clients[meta.id] &&
      (!Array.isArray(view?.allowedEngines) || view.allowedEngines.includes(meta.client)));
    defaultTarget.replaceChildren(...targets.map(meta => new Option(meta.name, meta.id)));
    if (targets.some(meta => meta.id === preferred)) defaultTarget.value = preferred;
    list.replaceChildren(...targets.map(meta => {
      const entry = data.clients[meta.id];
      const inherit = meta.pool ? '沿用普通账号默认' : '跟随客户端默认';
      const card = element('section', '', 'client-default-card');
      card.dataset.client = meta.id;
      const head = element('div', '', 'client-default-head');
      head.append(element('h3', meta.name), element('p', meta.hint, 'config-hint'));
      card.append(head);

      const nativePool = meta.id === 'codex-pool';
      const fields = element('div', '', 'config-fields');
      function selectField(label, field, choices) {
        const row = element('label', label);
        const select = element('select');
        select.name = meta.id + '-' + field;
        for (const [value, text] of choices) select.add(new Option(text, value));
        select.value = entry[field] || '';
        row.append(select);
        fields.append(row);
        return select;
      }

      if (nativePool) {
        const policy = selectField('默认审批策略', 'approvalPolicy', [['', inherit], ['on-request', '按需审批'],
          ['untrusted', '受限审批'], ['on-failure', '失败后审批'], ['never', '不弹审批']]);
        const profile = selectField('默认权限范围', 'permissions', [['', '跟随工作区'], [':read-only', '只读'],
          [':workspace', '工作区'], [':danger-full-access', '完全访问']]);
        const syncAccess = () => {
          policy.disabled = profile.value === ':danger-full-access';
          if (policy.disabled) policy.value = 'never';
        };
        profile.addEventListener('change', syncAccess);
        syncAccess();
      } else card.append(defaultPermissions(meta, entry, inherit));
      const modelLabel = element('label', '默认模型');
      const modelSelect = element('select');
      modelSelect.name = `${meta.id}-model-select`;
      const models = Array.isArray(entry.models) ? entry.models : [];
      const hasKnown = Boolean(entry.model && models.some(m => m.id === entry.model));
      modelSelect.append(new Option(inherit, ''));
      for (const m of models) modelSelect.append(new Option(m.name || m.id, m.id));
      modelSelect.append(new Option('自定义输入模型名称…', '__custom__'));
      const modelInput = element('input');
      modelInput.type = 'text';
      modelInput.name = `${meta.id}-model-custom`;
      modelInput.maxLength = 160;
      modelInput.spellcheck = false;
      modelInput.autocapitalize = 'off';
      modelInput.placeholder = meta.client === 'kimi' ? '如：kimi-k2.5' : meta.client === 'codex' ? '如：gpt-5.4' : '如：Gemini 3.1 Pro';
      if (!entry.model) {
        modelSelect.value = '';
        modelInput.hidden = true;
      } else if (hasKnown) {
        modelSelect.value = entry.model;
        modelInput.value = entry.model;
        modelInput.hidden = true;
      } else {
        modelSelect.value = '__custom__';
        modelInput.value = entry.model;
        modelInput.hidden = false;
      }
      modelSelect.addEventListener('change', () => {
        if (modelSelect.value === '__custom__') {
          modelInput.hidden = false;
          modelInput.focus();
        } else {
          modelInput.hidden = true;
          modelInput.value = modelSelect.value;
        }
      });
      modelLabel.append(modelSelect, modelInput);

      const effortLabel = element('label', '默认推理强度');
      const effortSelect = element('select');
      effortSelect.name = `${meta.id}-effort`;
      for (const ef of efforts) {
        if (ef.id !== 'persistent' || meta.client === 'codex') effortSelect.append(new Option(ef.id ? ef.label : inherit, ef.id));
      }
      effortSelect.value = entry.effort || '';
      effortLabel.append(effortSelect);

      fields.append(modelLabel, effortLabel);
      if (nativePool) {
        const speed = selectField('默认速度', 'serviceTier', []);
        const syncSpeed = value => {
          const choices = models.find(model => model.id === modelSelect.value)?.speeds ??
            [{ id: 'default', name: '标准' }, { id: 'priority', name: '快速' }];
          speed.replaceChildren(new Option('跟随账号', ''), ...choices.map(choice => new Option(choice.name, choice.id)));
          if (value && !choices.some(choice => choice.id === value)) speed.add(new Option(value, value));
          speed.value = value || '';
        };
        syncSpeed(entry.serviceTier);
        modelSelect.addEventListener('change', () => {
          const choices = models.find(model => model.id === modelSelect.value)?.speeds;
          syncSpeed(!choices || choices.some(choice => choice.id === speed.value) ? speed.value : '');
        });
      }
      card.append(fields);
      card.dataset.initial = JSON.stringify(readDefaultCard(card));
      return card;
    }));
    showDefaultTarget();
  }

  function readDefaultCard(card) {
    const id = card.dataset.client;
    const value = field => card.querySelector(`[name="${id}-${field}"]`).value.trim();
    const model = value('model-select');
    return {
      model: model === '__custom__' ? value('model-custom') : model,
      effort: value('effort'),
      ...(id === 'codex-pool' ? { serviceTier: value('serviceTier'), approvalPolicy: value('approvalPolicy'),
        permissions: value('permissions') } : { permissionMode: value('permissionMode') })
    };
  }

  byId('config-client-defaults-refresh')?.addEventListener('click', async () => {
    if (!view) return;
    const btn = byId('config-client-defaults-refresh');
    const request = sequence;
    btn.disabled = true;
    byId('config-client-defaults-status').textContent = '正在读取各客户端可用模型…';
    try {
      const res = await api('/api/configuration/client-defaults/models');
      if (!current(request)) return;
      if (res.clientDefaults) displayClientDefaults(res.clientDefaults);
      byId('config-client-defaults-status').textContent = '已刷新各端可用模型列表。';
    } catch (error) {
      if (current(request)) report('config-client-defaults-status', error);
    } finally {
      btn.disabled = false;
    }
  });

  byId('config-client-defaults-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!view) return;
    const list = byId('config-client-defaults-list');
    const button = byId('config-client-defaults-save');
    const request = sequence;
    const payload = {};
    for (const card of list.children) {
      const initial = JSON.parse(card.dataset.initial);
      const changes = Object.entries(readDefaultCard(card)).filter(([field, value]) => initial[field] !== value);
      if (changes.length) payload[card.dataset.client] = Object.fromEntries(changes);
    }
    if (button) button.disabled = true;
    byId('config-client-defaults-status').textContent = '正在保存默认选项…';
    try {
      const res = await api('/api/configuration/client-defaults', payload);
      if (!current(request)) return;
      if (res.clientDefaults) displayClientDefaults(res.clientDefaults);
      byId('config-client-defaults-status').textContent = '已保存新会话默认选项，下次新建会话时将自动生效。';
    } catch (error) {
      if (current(request)) report('config-client-defaults-status', error);
    } finally {
      if (button) button.disabled = false;
    }
  });

  const mcpClients = [
    { id: 'codex', label: 'Codex' },
    { id: 'antigravity', label: 'Antigravity' },
    { id: 'kimi', label: 'Kimi Code' }
  ];
  let mcpClientsOrder = mcpClients;
  const mcp = installMcpConfiguration(api, report);

  let notificationRoute, testingNotifications = false;
  function displayNotificationSource(state, readFailed = false) {
    const shared = state?.role === 'follower' && state.scopes?.includes('notifications');
    const machine = state?.machine || view?.machine || '本机';
    const source = shared ? state.source : machine;
    const fingerprint = shared ? state.fingerprint : undefined;
    let problem = '';
    if (readFailed) problem = '无法确认推送配置来源，已暂停测试。';
    else if (shared) {
      if (!state.online || state.blocked?.includes('notifications')) {
        problem = '主力机离线或共享不可用，推送已暂停，不会改用副机地址。';
      } else if (!state.settings?.canTestNotifications || !fingerprint) {
        problem = '请更新主力机和副机后再测试共享推送。';
      } else if (!state.settings.notifications?.enabled) {
        problem = '请在主力机启用推送并保存 Webhook 地址。';
      }
    }
    if (notificationRoute?.source !== source || notificationRoute?.fingerprint !== fingerprint) {
      byId('config-notifications-status').textContent = '';
    }
    notificationRoute = { shared, source, fingerprint, ready: !problem };
    byId('config-notify-connected').textContent = machine;
    byId('config-notify-computer').textContent = source;
    const mode = byId('config-notify-mode');
    mode.textContent = shared ? '主力机共享' : state?.role === 'primary' ? '本机（主力机）' : '本机配置';
    mode.dataset.active = String(shared && !problem);
    const hint = byId('config-notify-hint');
    hint.dataset.error = String(Boolean(problem));
    hint.textContent = problem || (shared ? '任务和测试通知均由主力机发送。停止共享后恢复副机原有配置。' : '');
    byId('config-notifications-form').hidden = byId('config-notify-save').hidden = shared;
    const button = byId('config-notify-test');
    button.classList.toggle('primary', shared);
    button.disabled = testingNotifications || !notificationRoute.ready;
  }

  function displayNotifications(data) {
    if (!data) return;
    if (byId('config-notify-enabled')) byId('config-notify-enabled').checked = Boolean(data.enabled);
    if (byId('config-notify-type')) byId('config-notify-type').value = data.webhookType || 'feishu';
    if (byId('config-notify-complete')) byId('config-notify-complete').checked = data.onComplete !== false;
    if (byId('config-notify-approval')) byId('config-notify-approval').checked = data.onApproval !== false;
    if (byId('config-notify-error')) byId('config-notify-error').checked = data.onError !== false;
    const urlInput = byId('config-notify-url');
    if (urlInput) {
      urlInput.value = '';
      urlInput.placeholder = data.hasWebhookUrl
        ? `已保存：${data.webhookPreview}（留空保持不变）`
        : 'https://open.feishu.cn/open-apis/bot/v2/hook/...';
    }
    const secretInput = byId('config-notify-secret');
    if (secretInput) {
      secretInput.value = '';
      secretInput.placeholder = data.hasSecret ? '已保存加签密钥（留空保持不变）' : '留空表示不使用加签';
    }
  }

  function readNotificationFormPayload() {
    const urlVal = byId('config-notify-url')?.value.trim() || '';
    const secVal = byId('config-notify-secret')?.value.trim() || '';
    return {
      enabled: Boolean(byId('config-notify-enabled')?.checked),
      webhookType: byId('config-notify-type')?.value || 'feishu',
      webhookUrl: urlVal || '__KEEP__',
      secret: secVal || '__KEEP__',
      onComplete: Boolean(byId('config-notify-complete')?.checked),
      onApproval: Boolean(byId('config-notify-approval')?.checked),
      onError: Boolean(byId('config-notify-error')?.checked)
    };
  }

  byId('config-notifications-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!view || notificationRoute?.shared) return;
    const btn = byId('config-notify-save');
    const request = sequence;
    if (btn) btn.disabled = true;
    byId('config-notifications-status').textContent = '正在保存提醒配置…';
    try {
      const res = await api('/api/configuration/notifications', readNotificationFormPayload());
      if (!current(request)) return;
      if (res.notifications) displayNotifications(res.notifications);
      byId('config-notifications-status').textContent = '已保存任务提醒与 Webhook 配置。';
    } catch (error) {
      if (current(request)) report('config-notifications-status', error);
    } finally { if (btn) btn.disabled = false; }
  });

  byId('config-notify-test')?.addEventListener('click', async () => {
    if (!view || testingNotifications || !notificationRoute?.ready) return;
    const { shared, source, fingerprint } = notificationRoute;
    const btn = byId('config-notify-test');
    const request = sequence;
    testingNotifications = btn.disabled = true;
    byId('config-notifications-status').textContent = '正在发送测试通知…';
    try {
      const payload = shared ? { usePrimary: true, primaryFingerprint: fingerprint }
        : { usePrimary: false, ...readNotificationFormPayload() };
      const result = await api('/api/configuration/notifications/test', payload);
      if (!current(request)) return;
      byId('config-notifications-status').textContent = '「' + (result.source || source) + '」已发送测试通知，请在对应通道查看。';
    } catch (error) {
      if (current(request)) {
        report('config-notifications-status', error);
        void primary.refresh();
      }
    } finally {
      testingNotifications = false;
      btn.disabled = !notificationRoute?.ready;
    }
  });

  function displayRelay(relay) {
    if (!relay || !byId('config-relay-form')) return;
    const cfg = relay.config || {};
    const st = relay.status || {};
    byId('config-relay-enabled').checked = Boolean(cfg.enabled);
    byId('config-relay-p2p').checked = cfg.enableP2p !== false;
    byId('config-relay-token').value = '';
    byId('config-relay-token').placeholder = cfg.hasAccessToken
      ? `已配置 (${cfg.accessTokenPreview})，留空不修改`
      : '未设置（公开或无密钥）';
    byId('config-relay-allow-terminal').checked = cfg.policy?.allowTerminal !== false;
    byId('config-relay-allow-remote').checked = cfg.policy?.allowRemoteControl !== false;
    byId('config-relay-allow-config').checked = cfg.policy?.allowConfiguration !== false;
    byId('config-relay-allow-fullauto').checked = cfg.policy?.allowFullAuto !== false;
    const sub = (st.nodes || []).find(n => n.subscription)?.subscription;
    if (byId('config-relay-subscription')) {
      byId('config-relay-subscription').textContent = sub
        ? `订阅账号：${sub.email} · ${sub.planLabel || sub.plan}（剩余 ${sub.remainingDays} 天，额度 ${sub.maxHosts} 台电脑）`
        : '';
    }
    byId('config-relay-fingerprint').textContent = st.fingerprint
      ? `主机安全指纹：${st.fingerprint} · 当前在线公网连接：${st.activeSessions || 0}`
      : '';

    const nodes = st.nodes || [];
    byId('config-relay-nodes').replaceChildren(...(nodes.length ? nodes.map((node, index) => {
      const row = element('div', '', 'config-relay-row');
      const stateLabel = { connected: '已连接', connecting: '连接中…', error: '异常', offline: '未连接', disabled: '未启用' }[node.status] || node.status;
      const info = element('div');
      info.append(
        element('strong', `${index === 0 ? '主节点' : `备节点 ${index}`} · ${node.origin}`),
        element('p', `${stateLabel}${node.hasTurn ? ' · TURN 就绪' : ''} · 在线设备 ${node.activeClients || 0}${node.lastError ? ` · ${node.lastError}` : ''}`, 'config-hint')
      );
      const badge = element('span', stateLabel, 'config-badge');
      badge.dataset.active = String(node.status === 'connected');
      row.append(info, badge);
      return row;
    }) : [element('p', '尚未配置公网中继节点。', 'config-hint')]));

    const urls = Array.isArray(relay.pairingUrls) ? relay.pairingUrls : [];
    const usesPersonalKey = Boolean(relay.usesPersonalKey);
    const canShowQr = usesPersonalKey || Boolean(view?.longPairing?.enabled);
    byId('config-relay-qrs').replaceChildren(...(cfg.enabled && urls.length ? urls.map((item, idx) => {
      const card = element('article', '', 'config-qr');
      const img = document.createElement('img');
      img.alt = item.origin + ' 公网 E2EE 配对二维码';
      img.hidden = !canShowQr;
      if (canShowQr) {
        img.src = '/api/configuration/relay/qr?' + new URLSearchParams({ origin: item.origin, t: String(Date.now()) });
      }
      const copyBtn = element('button', '复制公网 E2EE 配对链接', 'action-button');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => {
        if (item.url) void copyText(item.url).then(() => { byId('config-relay-status').textContent = '已复制公网 E2EE 配对链接。'; });
      });
      const codeRow = [];
      if (usesPersonalKey) {
        codeRow.push(element('p', '同账号登录公网即可免配对码直连，或直接扫码接入。'));
      } else if (relay.pairingCode) {
        const wrap = element('div', '', 'config-actions');
        const codeEl = element('code', relay.pairingCode);
        const copyCodeBtn = element('button', '复制长效码', 'action-button');
        copyCodeBtn.type = 'button';
        copyCodeBtn.addEventListener('click', () => {
          void copyText(relay.pairingCode).then(() => { byId('config-relay-status').textContent = '已复制长效配对码。'; });
        });
        wrap.append(codeEl, copyCodeBtn);
        codeRow.push(wrap);
      }
      card.append(
        element('h3', idx === 0 ? '公网 E2EE 配对码（主节点）' : `公网 E2EE 配对码（备节点 ${idx}）`),
        element('p', item.origin),
        img,
        ...codeRow,
        ...(canShowQr ? [copyBtn] : [element('p', '长效配对码已停用，请先启用。')])
      );
      return card;
    }) : []));

    const devices = st.devices || [];
    byId('config-relay-devices').replaceChildren(...(devices.length ? devices.map(dev => {
      const row = element('div', '', 'config-relay-row');
      const info = element('div');
      const statusText = dev.online ? `在线 · ${dev.lastTransport === 'p2p' ? 'P2P直连' : '中继'}` : dev.revoked ? '已吊销' : '离线';
      info.append(
        element('strong', `${dev.name}（${statusText}）`),
        element('p', `指纹 ${dev.fingerprint} · 最近活跃 ${dev.lastSeenAt ? new Date(dev.lastSeenAt).toLocaleString('zh-CN') : '—'}`, 'config-hint')
      );
      const actions = element('div', '', 'config-actions');
      if (!dev.revoked) {
        const revokeBtn = element('button', '吊销', 'action-button');
        revokeBtn.type = 'button';
        revokeBtn.addEventListener('click', async () => {
          const request = sequence;
          try {
            const res = await api('/api/configuration/relay/devices/revoke', { id: dev.id });
            if (!current(request)) return;
            displayRelay(res.relay);
            byId('config-relay-status').textContent = `已吊销设备 ${dev.name} 并立即断开连接。`;
          } catch (err) { if (current(request)) report('config-relay-status', err); }
        });
        actions.append(revokeBtn);
      }
      const delBtn = element('button', '删除', 'action-button');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        const request = sequence;
        try {
          const res = await api('/api/configuration/relay/devices/delete', { id: dev.id });
          if (!current(request)) return;
          displayRelay(res.relay);
          byId('config-relay-status').textContent = `已删除设备 ${dev.name}。`;
        } catch (err) { if (current(request)) report('config-relay-status', err); }
      });
      actions.append(delBtn);
      row.append(info, actions);
      return row;
    }) : [element('p', '暂无已配对的公网设备。', 'config-hint')]));
  }

  byId('config-relay-reload')?.addEventListener('click', async () => {
    if (!view) return;
    const request = sequence;
    byId('config-relay-status').textContent = '正在刷新公网节点状态…';
    try {
      const res = await api('/api/configuration/relay');
      if (!current(request)) return;
      displayRelay(res.relay);
      byId('config-relay-status').textContent = '';
    } catch (err) { if (current(request)) report('config-relay-status', err); }
  });

  byId('config-relay-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!view) return;
    const request = sequence;
    const btn = byId('config-relay-save');
    btn.disabled = true;
    byId('config-relay-status').textContent = '正在保存并连接公网主备中继…';
    try {
      const tokenInput = byId('config-relay-token').value.trim();
      const payload = {
        enabled: byId('config-relay-enabled').checked,
        enableP2p: byId('config-relay-p2p').checked,
        useBuiltinRelays: true,
        accessToken: tokenInput ? tokenInput : '__KEEP__',
        policy: {
          allowTerminal: byId('config-relay-allow-terminal').checked,
          allowRemoteControl: byId('config-relay-allow-remote').checked,
          allowConfiguration: byId('config-relay-allow-config').checked,
          allowFullAuto: byId('config-relay-allow-fullauto').checked
        }
      };
      const res = await api('/api/configuration/relay', payload);
      if (!current(request)) return;
      displayRelay(res.relay);
      await primary.refresh();
      byId('config-relay-status').textContent = payload.enabled ? '公网中继设置已保存，请点击「刷新状态」确认在线。' : '已关闭公网安全中继。';
    } catch (err) {
      if (current(request)) report('config-relay-status', err);
    } finally { btn.disabled = false; }
  });

  byId('config-relay-rotate')?.addEventListener('click', async () => {
    if (!view || !window.confirm('轮换主机身份密钥后，所有已配对公网手机都需要重新扫描新二维码。确认继续？')) return;
    const request = sequence;
    try {
      const res = await api('/api/configuration/relay/rotate-identity', {});
      if (!current(request)) return;
      displayRelay(res.relay);
      byId('config-relay-status').textContent = '已生成新的主机安全密钥并清空旧设备授权。';
    } catch (err) { if (current(request)) report('config-relay-status', err); }
  });

  return {
    open() {
      clearStatus();
      lock();
      afterUnlock = '';
      const hash = new URLSearchParams(location.hash.slice(1));
      const key = hash.get('manage');
      if (hash.has('manage')) {
        const section = hash.get('section');
        const target = voicePages.has(section) || section === 'config-primary' ? '#' + section : '';
        history.replaceState(history.state, '', location.pathname + location.search + target);
      }
      setActiveNav(location.hash.slice(1));
      if (activePanel === 'config-start') byId('config-advanced').open = false;
      void reload(key);
    },
    navigate(id) {
      afterUnlock = !view && byId(id)?.hasAttribute('data-admin') ? id : '';
      navigateTo(id);
    },
    refreshVoice: planner.device,
    highlightPoolAccount() { for (const panel of poolPanels) panel.highlight(); },
    resetUpdates: updates.reset,
    close() { ++sequence; clearStatus(); setNavOpen(false); lock(); showDiagnostics?.(false); }
  };
}
