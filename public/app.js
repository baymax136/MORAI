import { icon, referenceIcon } from './icons.js';
import { installQuickSettings } from './quick-settings.js?v=voice-toolbar-1';
import { isFollowingSetting, setFollowing } from './configuration-primary.js?v=mcp-mixed-1';
import { bindPetSize, isSettingLocked, lockControls, settingLock, settingsPlatform } from './setting-controls.js';
import { initRelayTransport } from './relay-transport.js?v=machine-tabs-1';
import { createCopyTaskManager } from './copy-tasks.js?v=search-history-1';
import { installConversationActivity } from './conversation-activity.js?v=diagnostics-1';
import { copyText, element, formatTime, transcriptSearchContent } from './message.js';
import { bodyTypes, searchTypes, searchKind, searchMessage, searchWords, itemSearchText, plainSearchText } from './search-model.js';
import { previewText, renderSearchPage, resultCount } from './search-page.js';
import { installPairing } from './pairing.js?v=pwa-colors-1';
import { installSpeechTools, writeSpeechRange } from './speech-tools.js';
import { installPhoneSpeech } from './phone-speech.js?v=voice-bundle-1';
import { installVoice } from './voice.js?v=auto-pages-1';
import { installOfflineDictation } from './offline-dictation.js';
import { createAutoSpeakTracker, markSpokenRows, selectAutoSpeakReplies, speechFingerprint } from './tts-player.js';
import * as speechPlayer from './tts-player.js';
import { installTtsControls } from './tts-controls.js';
import { attachmentLimitsText, attachmentTotalError, attachmentType, imageFilename, imageFormat, maxAttachments, maxAttachmentBytes, maxDocumentBytes } from './attachment-types.js';
import { folderPath, insertFolderPaths, installAttachmentDrop, prepareAttachments } from './attachment-drop.js';
import { installTaskPanels } from './task-panels.js';
import { countTranscriptKeywords, createTranscript, highlightTranscriptKeywords } from './turns.js';
import { filterReferences, installReferenceSuggestions } from './reference-suggestions.js';
import { installQuestions, numberedOption, optionNumber } from './questions.js?v=collapse-1';
import { installUpdatePanel } from './configuration-updates.js?v=page-status-1';
import { sessionAccount, showPoolAccounts } from './pool-accounts.js?v=5';
import { createJournal, watchOperations } from './local-journal.js';
import { problemCode } from './operation-log.js';
import { reviewChanges, reviewSnapshot, createReviewHistory, createReceiptTrace, createUsageSummary, createUsageDays } from './task-review.js';
import { installGettingStarted, installSettingsMenu } from './getting-started.js?v=diagnostics-1';
import { installMachines } from './machines.js?v=client-tabs-1';
import { clientMark, clientTabs } from './client-identity.js';
import { installChatgpt } from './chatgpt.js?v=drafts-1';
import { codexWindowIdleMs, installDesktopWindows } from './desktop-windows.js?v=9';
import { installDesktopDialogs } from './desktop-dialog.js?v=1';
import { defaultConversationId, defaultFromActivity } from './conversation-selection.js';
import { comparablePrompt, createSendQueue, matchesDesktopPrompt, reconcileOptimisticRows, resolveSentPrompts } from './send-queue.js?v=drafts-1';
import { dismissibleError, localizeError, localizeErrorMessage } from './error-text.js';
import { createUsageCircle, displayQuota, exhaustedQuotaInfo, formatQuotaCountdown } from './usage-circles.js';
import { createTaskAlertMonitor, notificationSound, saveNotificationSound, playNotificationTone, requestTaskNotificationPermission } from './notifications.js';
import * as workspaceDownloads from './workspace-download.js';
import {
  downloadWorkspaceLink,
  getDownloadsSnapshot,
  onDownloadChange,
  openWorkspaceFilesSheet,
  renderDownloadsPanel,
  setDownloadMachine,
  showDownloads
} from './workspace-files.js?v=file-access-1';
import { buildThreadMarkdown, downloadMarkdownFile, openShareCardSheet, openSubagentsSheet } from './share-export.js?v=share-1';
// Older Android direct connections supply their own share-links.js, with
// only the original dialog. Do not require a new named export at startup.
import * as shareLinks from './share-links.js';
import { openHandoffSheet } from './thread-handoff.js';
import { installFloatingPet, normalizePetBehavior } from './pet.js';
import { getLocale, installDomI18n, onLocaleChange, setLocale, setLocalePersist } from './i18n.js';
import {
  bindInlineTranslation,
  chineseReplyForSpeech,
  getCachedTranslation,
  getSearchableText,
  getTargetLang,
  getTranslationState,
  initTranslator,
  reloadTranslatorPrefs,
  subscribeTranslation,
  updateTranslationSettings
} from './translator.js';

for (const type of ['gesturestart', 'gesturechange']) {
  document.addEventListener(type, event => event.preventDefault(), { capture: true, passive: false });
}
document.addEventListener('wheel', event => {
  if (event.ctrlKey) event.preventDefault();
}, { capture: true, passive: false });

const byId = id => document.getElementById(id);
const viewport = byId('viewport');
let scrollTop = 0;
const messages = byId('messages');
const olderMessages = byId('older-messages');
const notice = byId('notice');
const releaseButton = byId('release-thread');
const dock = byId('dock');
const approval = byId('approval');
const usageSummary = createUsageSummary();
const usageDays = createUsageDays(() => localStorage);
usageDays.note('open');
document.addEventListener('visibilitychange', () => { if (!document.hidden) usageDays.note('open'); });
const renderQuestions = installQuestions(byId('questions'), async (threadId, key, answers) => {
  const thread = draftKey(threadId);
  const response = await api(agentBase() + '/threads/' + threadId + '/answer', { key, answers });
  usageSummary.handled(thread, 'answer', key);
  usageDays.note('handled');
  return response;
});
const input = byId('input');
const autoSizeInput = CSS.supports('field-sizing: content');
const generateFollowUps = byId('generate-follow-ups');
const draftSuggestion = byId('draft-suggestion');
const draftSuggestionText = byId('draft-suggestion-text');
const send = byId('send');
const composer = byId('composer');
const sheet = byId('sheet');
const sheetContent = byId('sheet-content');
const sidebar = byId('conversation-sidebar');
const shell = sidebar.parentElement;
const sidebarResizer = byId('sidebar-resizer');
const sidebarShow = byId('sidebar-show');
const sidebarHide = byId('sidebar-hide');
const threadTrigger = byId('thread-trigger');
let wideLayout;
const drafts = new Map();
const dismissedSuggestions = new Map();
const approvalsInFlight = new Set();
const dark = matchMedia('(prefers-color-scheme: dark)');
const desktopKeyboard = matchMedia('(pointer: fine)');
const efforts = { minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大', ultra: '超高', persistent: 'Persistent' };
const policies = { 'on-request': '按需审批', 'on-failure': '失败后审批', untrusted: '受限审批', never: '不弹审批' };
const permissionNames = { ':read-only': '只读', ':workspace': '工作区', ':danger-full-access': '完全访问' };
const desktopPermissionNames = {
  manual: '始终询问', 'auto-review': '必要时询问', 'full-access': '完全自动', custom: '自定义',
  request_review: '始终询问', default: '默认权限', plan: '规划模式', auto: '必要时询问', yolo: '完全自动 (YOLO)', turbo: '完全自动 (Turbo)'
};
function activeClientType() {
  const agent = agentInfo();
  if (agent?.client) return agent.client;
  const raw = String(activeAgent || 'codex');
  if (raw.startsWith('kimi')) return 'kimi';
  if (raw.startsWith('antigravity')) return 'antigravity';
  return 'codex';
}
function activeDefaultKey() {
  const client = activeClientType();
  return activeAgent === client + '-pool' ? activeAgent : client;
}
function permissionModeMeta(id, client = activeClientType()) {
  const key = String(id || '').trim().toLowerCase().replace(/\s+/g, '_');
  const map = {
    manual: { label: '始终询问', tone: 'safe', icon: 'hand', description: '仅自动读取，其余操作逐一向你确认' },
    untrusted: { label: '始终询问', tone: 'safe', icon: 'hand', description: '仅自动读取，其余操作逐一向你确认' },
    request_review: { label: '始终询问', tone: 'safe', icon: 'hand', description: '仅自动读取，其余修改与终端命令逐一向你确认' },
    default: client === 'kimi'
      ? { label: '始终询问', tone: 'safe', icon: 'hand', description: '仅自动读取，其余操作逐一向你确认' }
      : { label: '默认权限', tone: 'safe', icon: 'hand', description: '按默认安全策略执行，关键操作向你确认' },
    plan: { label: '规划模式', tone: 'plan', icon: 'checklist', description: '只读分析并先制定方案，不直接修改文件或执行命令' },
    'auto-review': { label: '必要时询问', tone: 'warn', icon: 'shield-question', description: '自动完成常规修改和命令；高危操作、提问和计划仍会问你' },
    'on-request': { label: '必要时询问', tone: 'warn', icon: 'shield-question', description: '自动完成常规修改和命令；高危操作、提问和计划仍会问你' },
    auto: { label: '必要时询问', tone: 'warn', icon: 'shield-question', description: '自动完成常规修改和命令；高危操作、提问和计划仍会问你' },
    'full-access': { label: '完全自动', tone: 'danger', icon: 'shield-alert', description: '所有操作和判断自动完成；只有计划模式下的计划仍会等你审阅' },
    never: { label: '完全自动', tone: 'danger', icon: 'shield-alert', description: '所有操作和判断自动完成；只有计划模式下的计划仍会等你审阅' },
    ':danger-full-access': { label: '完全自动', tone: 'danger', icon: 'shield-alert', description: '所有操作和判断自动完成；只有计划模式下的计划仍会等你审阅' },
    yolo: { label: '完全自动 (YOLO)', tone: 'danger', icon: 'shield-alert', description: 'MORAI 会逐次自动同意 Kimi 的工具审批，包括执行高风险命令、删除文件和访问敏感文件。问题仍由你回答。' },
    turbo: { label: '完全自动 (Turbo)', tone: 'danger', icon: 'shield-alert', description: '自动放行文件修改与终端操作，减少人工确认中断' }
  };
  return map[key] || {
    label: desktopPermissionNames[id] || policies[id] || id || '审批与权限',
    tone: 'safe',
    icon: 'shield',
    description: ''
  };
}
function isFullAutoMode(id) {
  return ['full-access', 'yolo', 'turbo', 'never'].includes(String(id || '').trim().toLowerCase());
}
const approvalChoices = {
  accept: '批准一次', acceptForSession: '本会话允许', alwaysAllow: '始终允许', decline: '拒绝', cancel: '取消此轮',
  acceptWithExecpolicyAmendment: '批准并更新命令规则', applyNetworkPolicyAmendment: '应用网络规则'
};
const writerReconnect = element('button', '连接本机 Codex 会话', 'action-button');
writerReconnect.type = 'button';
writerReconnect.hidden = true;
notice.after(writerReconnect);
writerReconnect.addEventListener('click', async () => {
  const target = selected;
  writerReconnect.disabled = true;
  try {
    await api(agentBase() + '/threads/' + target + '/activate', { writerReconnect: true });
  } catch (error) {
    if (target === selected) showFeedback(error.message, true);
  } finally { writerReconnect.disabled = false; }
});
const speeds = { default: '标准', priority: '快速', fast: '快速', ultrafast: '极速', flex: '灵活' };
let state;
let machine;
let hostGeneration = 0;
const cachedHosts = new Map();
let selected;
let stream;
let streamRetry;
let streamFailures = 0;
let streamActivity = 0;
let activation = {};
const activationDelays = [1000, 2500, 5000, 10000];
let historyFeed;
let searchNavigation;
let threads = [];
let indexedDesktopThread;
let workspaces = [];
let threadsReadAt = 0;
let pinRevision = 0;
let sidebarBrowser;
let hasChatgptSidebar = false;
let conversationMode = 'codex';
let activeAgent = 'codex';
let updatePoolSheet;
let activityAgent;
let conversationActivity;
let desktopModeSync;
let desktopWindows;
let viewOnly = false;
let windowRetry;
const windowRetryDelays = [2000, 4000, 8000, 15000, 30000, 30000];

const journalContext = () => ({ machineId: machine?.id, agent: activeAgent, threadId: conversationMode === 'codex' ? selected : undefined });
const journal = createJournal(journalContext);
const observations = watchOperations(journal, journalContext, problemCode);
function traceSend(id, code, row) {
  receiptTrace.note(id, code);
  journal.note(code, { id, context: row, once: true, action: 'send' });
}

function agentInfo(id = activeAgent) {
  return machine?.agents?.find(entry => entry.id === id);
}
function agentLabel(id = activeAgent) {
  if (!id) return '选择客户端';
  return agentInfo(id)?.label || (id.startsWith('antigravity') ? 'Antigravity' : id.startsWith('kimi') ? 'Kimi Code' : 'Codex');
}
// Deliberately local. Two devices paired to the same host can display different accounts.
const clientLists = new Map();
function clientListKey(id = machine.id) {
  const platform = window.__moraiAndroid || window.Capacitor?.getPlatform?.() === 'android' ? 'android' : 'browser';
  return 'morai:client-list:v1:' + platform + ':' + id;
}
// These are two desktop clients on the same ChatGPT transport. Neither is
// an /api/agents provider, a quota source or a Codex handoff destination.
const desktopClients = [
  { id: 'instant', client: 'chatgpt', label: 'Instant', mode: '即时对话', desktopMode: true },
  { id: 'work', client: 'chatgpt', label: 'Work', mode: '工作对话 · 可操作本机文件', desktopMode: true }
];
function desktopClient(id) {
  return machine?.capabilities?.chatgptModes && desktopClients.find(entry => entry.id === id);
}
function currentClient() {
  return conversationMode === 'chatgpt' && chatgpt.client ? chatgpt.client : activeAgent;
}
function availableClients() {
  if (!machine) return [];
  const providers = Array.isArray(machine.agents) ? machine.agents :
    Array.isArray(machine.allowedEngines) ? [] : [{ id: 'codex', client: 'codex', label: 'Codex' }];
  return machine.capabilities?.chatgptModes ? [...providers, ...desktopClients] : providers;
}
function chosenClients(id) {
  const key = clientListKey(id);
  if (!clientLists.has(key)) {
    let ids;
    try { ids = JSON.parse(localStorage.getItem(key)); } catch {}
    clientLists.set(key, new Set(Array.isArray(ids) ? ids : []));
  }
  return clientLists.get(key);
}
function selectedClients() {
  const entries = availableClients();
  if (!machine?.id || !Array.isArray(machine.agents)) return entries;
  const chosen = chosenClients(machine.id);
  return entries.filter(entry => chosen.has(entry.id));
}
function visibleClients() {
  return selectedClients().filter(entry => !entry.desktopMode);
}
// An explicit jump can open an account outside the device's saved switcher
// until the user changes clients. Never edit the device's selection here.
function canOpenClient(id) {
  return Boolean(id && id === activityAgent && agentInfo(id)) || selectedClients().some(entry => entry.id === id);
}
function agentCapabilities(id = activeAgent) {
  return agentInfo(id)?.capabilities || (id === 'codex' ? machine?.capabilities : {}) || {};
}
function agentBase(id = activeAgent) {
  return id === 'codex' ? '/api' : '/api/agents/' + id;
}
function draftKey(id) {
  return JSON.stringify([machine?.id, activeAgent, id]);
}
function lastThreadKey() {
  return activeAgent === 'codex' ? 'last-thread' : 'last-thread:' + activeAgent;
}
let attachments = [];
let references = [];
let referenceCatalog;
const preparingAttachments = new Set();
let posting = false;
let feedbackTimer;
let feedbackSource;
let feedbackVersion = 0;
let approvalSignature;

for (const node of document.querySelectorAll('[data-icon]')) node.append(icon(node.dataset.icon));

const SHARED_UI_PREF_KEYS = new Set([
  'tone:complete', 'tone:approval', 'tone:error',
  'speech-use-context', 'speech-use-bias', 'speech-use-learning',
  'font', 'voice-focus', 'notify-browser', 'search-types', 'pet-drag',
  'theme', 'ui-lang', 'send-behavior', 'translate-enabled', 'translate-target', 'translate-display',
  'translate-scope-workspaces', 'translate-scope-titles', 'translate-scope-reasoning', 'translate-scope-replies',
  'enter', 'show-voice', 'voice-trigger', 'voice-delivery', 'voice-layout', 'voice-polish',
  'auto-speak', 'notify-sound', 'show-context', 'show-token-summary', 'show-quota',
  'show-relay-badge', 'show-pet', 'pet-skin', 'pet-opacity', 'pet-behavior'
]);
const BUCKET_UI_PREF_KEYS = new Set([
  'quick-settings:v1:browser', 'quick-settings:v1:android',
  'page-scale', 'text-scale', 'pet-size', 'pet-pos-v2', 'sidebar-width', 'sidebar-open',
  'remote-fps', 'remote-mode', 'remote-button-transparency', 'remote-fps-indicator',
  'remote-offscreen', 'remote-swipe-amplitude', 'remote-swipe-inertia'
]);
// Android keeps its selected model even when the desktop has a different library.
if (window.__moraiAndroid) SHARED_UI_PREF_KEYS.delete('pet-skin');
let uiPrefsBucket = 'desktop';
let applyingRemoteUiPrefs = false;
let lastSyncedUiPrefsAt = null;
let lastKnownSharedKeys = new Set();
let lastKnownBucketKeys = new Set();
let inheritedUiKeys = new Set();
let pendingSharedPatch = {};
let pendingBucketPatch = {};
let uiPrefSyncTimer;
let uiPrefEndpointSupported = true;

function queueUiPreferenceSync(name, value) {
  if (applyingRemoteUiPrefs || !paired || !uiPrefEndpointSupported || isFollowingSetting(name)) return;
  if (SHARED_UI_PREF_KEYS.has(name)) {
    pendingSharedPatch[name] = value;
  } else if (BUCKET_UI_PREF_KEYS.has(name)) {
    pendingBucketPatch[name] = value;
  } else {
    return;
  }
  clearTimeout(uiPrefSyncTimer);
  uiPrefSyncTimer = setTimeout(() => void flushUiPreferencesToHost(), 350);
}

async function flushUiPreferencesToHost() {
  clearTimeout(uiPrefSyncTimer);
  uiPrefSyncTimer = undefined;
  if (!paired || !uiPrefEndpointSupported) return;
  const shared = pendingSharedPatch;
  const bucketValues = pendingBucketPatch;
  if (!Object.keys(shared).length && !Object.keys(bucketValues).length) return;
  pendingSharedPatch = {};
  pendingBucketPatch = {};
  try {
    const res = await api('/api/ui-preferences', {
      bucket: uiPrefsBucket,
      shared,
      bucketValues
    });
    if (res?.updatedAt) lastSyncedUiPrefsAt = res.updatedAt;
    if (res?.shared) lastKnownSharedKeys = new Set(Object.keys(res.shared));
    if (res?.bucketValues) lastKnownBucketKeys = new Set(Object.keys(res.bucketValues));
  } catch (error) {
    if (error?.status === 404) uiPrefEndpointSupported = false;
  }
}

window.addEventListener('morai-quick-change', ({ detail }) => queueUiPreferenceSync(detail.key, detail.value));

function preference(name, fallback) {
  try { return localStorage.getItem('morai:' + name) || fallback; } catch { return fallback; }
}

function savePreference(name, value) {
  if ((SHARED_UI_PREF_KEYS.has(name) || BUCKET_UI_PREF_KEYS.has(name)) && isFollowingSetting(name)) return;
  const str = String(value);
  try { localStorage.setItem('morai:' + name, str); } catch { /* The page still works without storage. */ }
  queueUiPreferenceSync(name, str);
}

function removePreference(name) {
  if ((SHARED_UI_PREF_KEYS.has(name) || BUCKET_UI_PREF_KEYS.has(name)) && isFollowingSetting(name)) return;
  try { localStorage.removeItem('morai:' + name); } catch { /* ignore */ }
  queueUiPreferenceSync(name, null);
}

function rememberedConversation(key) {
  return machine?.id ? preference(`${key}:${machine.id}`, preference(key, '')) : preference(key, '');
}

function rememberConversation(key, id) {
  savePreference(machine?.id ? `${key}:${machine.id}` : key, id);
}

const currentActivity = () => conversationActivity.currentRows(machine?.id);
function defaultClientId(entries) {
  return defaultFromActivity(entries, rememberedConversation('last-agent'), currentActivity);
}
function defaultThreadId(requested) {
  return defaultConversationId(threads, requested, rememberedConversation(lastThreadKey()));
}

function preferenceFlag(name) {
  return preference(name, 'true') === 'true';
}

function displayPercent(name, fallback = 100, baseline = 100) {
  const stored = Number(preference(name, fallback * baseline / 100));
  return Number.isFinite(stored) ? Math.max(40, Math.min(300, Math.round(stored * 100 / baseline))) : fallback;
}

// Stored percentages still represent effective CSS zoom, so older choices use the same baseline.
const isDesktopViewport = desktopKeyboard.matches && !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
uiPrefsBucket = isDesktopViewport ? 'desktop' : 'mobile';
const pageZoomBaseline = 80;
const density = byId('control-density');
const densityKey = window.__moraiAndroid ? 'android-density' : 'browser-density';
density.value = preference(densityKey) === 'comfortable' ? 'comfortable' : 'compact';
document.documentElement.dataset.density = density.value;
density.onchange = () => {
  document.documentElement.dataset.density = density.value;
  savePreference(densityKey, density.value);
  scheduleTools();
};
const defaultPagePercent = isDesktopViewport ? 120 : 100;
const initialPagePercent = displayPercent('page-scale', defaultPagePercent, pageZoomBaseline);
let pageScale = initialPagePercent * pageZoomBaseline / 10000;
const legacyTextPercent = new Map([['compact', 93], ['large', 121]]);
const initialTextPercent = displayPercent('text-scale', legacyTextPercent.get(preference('font', 'regular')) ?? 100);
document.documentElement.style.setProperty('--page-scale', pageScale);
document.documentElement.style.setProperty('--text-scale', initialTextPercent / 100);

function syncThemeColor() {
  const rootStyle = getComputedStyle(document.documentElement);
  const color = rootStyle.getPropertyValue('--browser-theme-color').trim();
  if (color) document.querySelector('meta[name=theme-color]').content = color;
  window.__moraiAndroid?.setStatusBarTheme?.(rootStyle.colorScheme);
}

function syncPreferences() {
  const theme = preference('theme', 'light');
  document.documentElement.dataset.theme = theme === 'dark' || theme === 'system' && dark.matches ? 'dark' : 'light';
  syncThemeColor();
}

syncPreferences();
dark.addEventListener('change', syncPreferences);

async function api(path, body, { signal, onProgress } = {}) {
  return observations.request(() => request(path, body === undefined ? { signal, onProgress } : {
    signal,
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }), path, body, body === undefined ? 'GET' : 'POST');
}

async function request(path, options) {
  const generation = hostGeneration;
  let response;
  try {
    const target = (path !== '/api/threads' || options?.method === 'POST') &&
      !(path === '/api/control/dialog' && conversationMode === 'chatgpt' && !chatgpt.client)
      ? desktopWindows?.header(path) : undefined;
    if (target) {
      const headers = new Headers(options?.headers);
      headers.set('X-Morai-Window-Binding', target);
      options = { ...options, headers };
    }
    response = await fetch(path, options);
    // 旧版 Android 直连会从 APK 加载下载模块。
    if (options?.onProgress && workspaceDownloads.trackResponse) {
      response = workspaceDownloads.trackResponse(response, options.onProgress);
    }
  } catch (error) {
    throw Object.assign(new Error(localizeError(error, '网络连接失败，请检查网络或确认服务正在运行。')), { cause: error });
  }
  const data = await response.json().catch(() => ({}));
  if (generation !== hostGeneration) throw new DOMException('电脑已切换', 'AbortError');
  if (response.status === 413) throw new Error('上传内容超过服务器大小限制，请减少单个文件的大小。');
  if (!response.ok) {
    throw Object.assign(new Error(localizeErrorMessage(data.error, '操作失败，请稍后重试。')), {
      status: response.status,
      code: data.code, draft: data.draft, permission: data.permission, retryWindow: data.retryWindow === true
    });
  }
  return data;
}

let queuedSendRows = [];

function resolveDesktopDraft(row, draft) {
  const current = () => selected === row.threadId && activeAgent === 'codex' && row.machineId === machine?.id;
  if (!current()) return;
  return new Promise(resolve => {
    const content = showSheet('桌面有未发送的草稿');
    const choose = choice => { resolve(current() ? choice : null); sheet.close(); };
    dismissSheetContent = () => resolve(null);
    content.append(element('p', '桌面草稿' + (draft.plain ? '' : '（可能含附件、引用或截断内容）'), 'subtext'),
      element('p', draft.text || '附件或引用', 'draft-comparison'), element('p', '本次手机消息', 'subtext'),
      element('p', row.text || '附件或引用', 'draft-comparison'),
      sheetAction('arrow-up', '仅发送桌面草稿，保留手机消息', () => choose('desktop')),
      sheetAction('edit', '保留桌面草稿，取消本次发送', () => choose(null)));
    if (draft.plain && draft.text && !input.value && !attachments.length && !references.length) {
      content.append(sheetAction('edit', '把桌面草稿带回手机编辑，暂不发送', () => {
        if (!current() || input.value || attachments.length || references.length) return;
        input.value = draft.text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        choose(null);
      }));
    }
    if (draft.plain && draft.text.length + row.text.length < 6000) {
      content.append(sheetAction('arrow-up', '合并草稿与手机消息后发送', () => choose('merge')));
    }
    content.append(sheetAction('arrow-up', '清空桌面草稿和附件，仅发送手机消息', () => choose('replace')));
  });
}

async function sendDesktopDraft(row, draft) {
  const current = () => activeAgent === 'codex' && selected === row.threadId && row.machineId === machine?.id;
  if (!current()) return;
  showFeedback('正在发送桌面草稿…', false, true);
  try {
    await api('/api/threads/' + row.threadId + '/send-draft', { draftToken: draft.token });
    if (current()) showFeedback('桌面草稿已发送，手机消息已保留');
  } catch (error) {
    if (current()) showFeedback(error.message, true);
  }
}

const receiptTrace = createReceiptTrace();
byId('trace-enabled').onchange = event => receiptTrace.enable(event.target.checked);
byId('trace-preview').onclick = () => {
  const content = showSheet('本机发送记录');
  const entries = receiptTrace.entries();
  if (!entries.length) return content.append(element('p', '暂无记录。开启诊断后再发送消息即可记录。', 'subtext'));
  const stages = { queued: '已在手机保存', held: '保留待处理', request: '请求提交', sending: '电脑正在接收',
    deferred: '电脑已排队', dispatch: '电脑开始处理', live: '实时会话已显示', saved: '会话记录已保存',
    confirmed: '电脑已确认', uncertain: '等待核对', timedOut: '等待超时', failed: '发送失败', cancelled: '已取消',
    rebind: '重新核对窗口', reconnect: '重新连接原会话', duplicate: '合并重复回显', history: '匹配历史记录',
    anchored: '定位原消息', desktop: '匹配桌面回显' };
  const text = ['MORAI · ' + document.querySelector('meta[name="morai-web"]')?.content,
    ...entries.map(e => e.at + '  #' + e.ref + '  ' + stages[e.step])].join('\n');
  content.append(element('pre', text, 'receipt-log'),
    sheetAction('copy', '复制这份记录', () => copyText(text)),
    sheetAction('download', '导出这份记录', () => downloadMarkdownFile('MORAI-发送诊断', text)));
};
const sendQueue = createSendQueue({
  trace: traceSend,
  async reconnect(row, binding, manual, signal) {
    const generation = hostGeneration, feed = historyFeed;
    const current = () => !signal.aborted && paired && !viewOnly && generation === hostGeneration && historyFeed === feed &&
      machine?.id === row.machineId && selected === row.threadId && activeAgent === 'codex' &&
      conversationMode === 'codex' && !document.hidden && configPage.hidden && !state?.desktopPrompt &&
      (manual || !state?.desktopSwitch) && !state?.readOnly && !voice.localActive && !desktopModeSync;
    if (manual && state?.desktopPrompt) throw new Error('电脑有弹窗等待处理。点“处理弹窗”确认后再发送。');
    if (!current()) return false;
    if (binding && desktopWindows.supports('codex')) {
      // Automatic recovery can only follow the same open conversation.
      // An explicit retry may also reopen a closed window.
      const result = await desktopWindows.retry(row.threadId, current, !manual, signal);
      if (!current()) return false;
      if (!result?.connected) throw new Error(result?.reason || '窗口正在连接，请稍后重试。');
      if (manual && result.thread !== row.threadId) {
        resetActivation();
        await api(agentBase() + '/threads/' + row.threadId + '/activate',
          { windowClient: codexWindowClient(), reopenWindow: true, checkDesktopMode: true }, { signal });
        if (!current()) return false;
      }
    } else if (manual && usesCodexWindows() && state?.activation === 'available') {
      resetActivation();
      activation.reopenWindow = state.windowClosed === true;
      activation.separate = Boolean(state.desktopSwitch);
      await activateCurrent();
      if (!current()) return false;
      if (activation.error) throw new Error(activation.error);
    }
    if (activation.pending) return false;
    if (manual || binding) {
      resetActivation();
      render({ ...state, connection: 'connecting', canSend: false }, { keepPosition: true });
    }
    openThreadStream(row.threadId, new AbortController().signal);
    return true;
  },
  resolveDraft: resolveDesktopDraft,
  sendDesktopDraft,
  api,
  upload: (threadId, file, agentId, signal) => observations.request(() => request(agentBase(agentId) + '/threads/' + threadId + '/upload', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-MORAI-Filename': encodeURIComponent(file.name) },
    body: file, signal
  }), agentBase(agentId) + '/threads/' + threadId + '/upload', null, 'POST'),
  machine: () => threadTrigger.disabled ? undefined : machine?.id,
  agent: () => activeAgent,
  isCurrent: (id, agentId) => conversationMode === 'codex' && activeAgent === agentId && selected === id,
  hasEcho: row => machine?.id === row.machineId && activeAgent === (row.agent || 'codex') && selected === row.threadId && (
    state?.turns?.some(turn => !turn.queued && turn.promptId === row.id) ||
    state?.items?.some(item => item.kind === 'userMessage' && !item.queueState && (item.requestId || item.id) === row.id)),
  canSend: (id, agentId = 'codex') => !viewOnly && conversationMode === 'codex' && activeAgent === agentId &&
    (agentId !== 'codex' || !activation.confirmingWindow && !desktopWindows?.needsWindow('codex', id)) &&
    selected === id && state?.connection === 'live' && state?.canSend !== false,
  onChange(rows) {
    const visible = list => list.filter(r => r.threadId === selected && r.machineId === machine?.id && (r.agent || 'codex') === activeAgent)
      .map(r => [r.id, r.status, r.attempted, r.delivery, r.message, r.confirmedAt, r.createdAt, r.draftToken]);
    const redraw = JSON.stringify(visible(queuedSendRows)) !== JSON.stringify(visible(rows));
    const reviewKey = list => list.filter(r => r.attempted && ['uncertain','timedOut'].includes(r.status)).map(r => r.id).join(',');
    const refreshInbox = reviewKey(queuedSendRows) !== reviewKey(rows);
    queuedSendRows = rows;
    if (refreshInbox) conversationActivity?.render();
    if (feedbackSource?.startsWith('send:') && !rows.some(row => 'send:' + row.id === feedbackSource)) resetFeedback();
    const tracker = historyFeed?.speechTracker;
    const requestId = tracker?.pendingPrompt?.requestId;
    if (requestId && !rows.some(row => row.id === requestId && !['failed', 'timedOut', 'held', 'cancelled'].includes(row.status))) {
      tracker.pendingPrompt = undefined;
    }
    if (redraw && conversationMode === 'codex' && selected && state && historyFeed?.id === selected) {
      const stick = !historyFeed.search && !searchNavigation && nearEnd();
      drawHistory(state);
      if (stick) scrollToEnd();
    }
  },
  progress(row, text) {
    if (conversationMode === 'codex' && (row.agent || 'codex') === activeAgent && configPage.hidden && !threadTrigger.disabled && row.threadId === selected) {
      showFeedback(text, false, true, 'send:' + row.id);
    }
  },
  publish(rows, changed) {
    if (conversationMode !== 'codex' || !configPage.hidden || threadTrigger.disabled) return;
    const confirmed = rows.find(row => (row.agent || 'codex') === activeAgent && row.threadId === selected &&
      ['confirmed','deferred'].includes(row.status) && changed.has(row.id) && feedbackSource === 'send:' + row.id);
    if (confirmed) {
      const echo = state?.items?.find(item => item.requestId === confirmed.id && item.kind === 'userMessage');
      const fallback = echo?.queueState === 'queued' ||
        (!echo && confirmed.afterTurn === undefined && confirmed.delivery === 'queue' && state?.active)
        ? '已进入排队，等待当前回复完成' : '消息已发送';
      showFeedback(confirmed.status === 'deferred' ? '电脑已接收，等待当前回复完成' : confirmed.message || fallback, false, false, 'send:' + confirmed.id);
    }
    const issue = rows.findLast(row => (row.agent || 'codex') === activeAgent && row.threadId === selected);
    if (!issue || !changed.has(issue.id) || !['failed', 'uncertain', 'timedOut'].includes(issue.status)) return;
    // Older CDP receipts can still resolve after an upgrade with the retired desktop-draft warning.
    if (issue.message?.startsWith('Codex 输入框已有草稿或附件，请通过远程画面处理后再发送')) return;
    showFeedback(issue.message || '发送结果未确认，请查看会话。', true, false, 'send:' + issue.id);
  }
});

function ttsEnabled() {
  const mode = machine?.capabilities?.ttsMode || 'browser';
  return mode !== 'off';
}

function autoSpeakEnabled() {
  const localPref = preference('auto-speak', '');
  if (localPref === 'true') return ttsEnabled();
  if (localPref === 'false') return false;
  return Boolean(machine?.capabilities?.ttsAutoSpeak && ttsEnabled());
}

const ttsClientId = (() => {
  const key = 'morai:tts-client-id';
  try {
    const stored = sessionStorage.getItem(key);
    if (stored && /^[a-z0-9._-]{6,80}$/i.test(stored)) return stored;
  } catch { /* ignore */ }
  const id = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    ? crypto.randomUUID()
    : `client-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  try { sessionStorage.setItem(key, id); } catch { /* ignore */ }
  return id;
})();
const ttsChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('morai-tts-client') : null;
let lastTtsClaimAt = 0;

function claimTtsClient(force = false) {
  if (!machine) return;
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible' && !force) return;
  const now = Date.now();
  if (!force && now - lastTtsClaimAt < 3000) return;
  lastTtsClaimAt = now;
  try { ttsChannel?.postMessage({ type: 'claim', clientId: ttsClientId }); } catch { /* ignore */ }
  void fetch('/api/tts/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: ttsClientId })
  }).catch(() => {});
}

function voiceMachineId() {
  return window.__moraiRelay?.getActiveProfile?.()?.hostId || machine?.id;
}
// Older Android direct connections intercept /tts-player.js with the APK copy.
const player = window.__moraiAndroid && !speechPlayer.supportsReplyTranslation
  ? await import('./host-tts-player.js').catch(() => speechPlayer) : speechPlayer;
const ttsPlayer = player.createTtsPlayer({
  backgroundPlayback: isDesktopViewport,
  getMachineId: () => machine?.capabilities?.primary?.scopes?.includes('tts') ? null : voiceMachineId(),
  getMode: () => machine?.capabilities?.ttsMode || 'browser',
  getSpeed: () => machine?.capabilities?.ttsSpeed ?? 1.05,
  getClientId: () => ttsClientId,
  canPlayAuto: async () => {
    const background = document.visibilityState !== 'visible';
    if (background && !isDesktopViewport) return false;
    try {
      const response = await fetch('/api/tts/owner', { cache: 'no-store' });
      if (!response.ok) return !background;
      const data = await response.json();
      return data?.activeClientId ? data.activeClientId === ttsClientId : !background;
    } catch { return !background; }
  },
  onError: message => showFeedback(message, true, false, 'tts')
});
// Older Android direct connections can supply a bundled player without playlist support.
const pauseTts = ttsPlayer.pause ?? ttsPlayer.stop;
ttsChannel?.addEventListener('message', event => {
  if (event?.data?.type === 'claim' && event.data.clientId && event.data.clientId !== ttsClientId) {
    pauseTts();
  }
});
// Focusing another desktop tab must not stop a reply already playing.
if (!isDesktopViewport) {
  window.addEventListener('focus', () => claimTtsClient(false));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) claimTtsClient(false);
  });
}
function speechBridge(isChat = false) {
  const thread = () => isChat ? chatgpt.id : selected;
  const agent = () => isChat ? 'chatgpt' : activeAgent;
  // Message IDs may repeat across agents, conversations and turns.
  const key = (id, item) => JSON.stringify([agent(), thread(), isChat ? '' : item?.turnId || '', id || speechFingerprint(item?.text)]);
  function origin(messageId, text, item) {
    const threadId = thread();
    const title = isChat ? chatgpt.title() : threads.find(row => row.id === threadId)?.title || state?.title;
    return {
      agent: agent(), threadId, messageId, turnId: item?.turnId,
      title: (isChat ? 'ChatGPT' : agentLabel()) + ' · ' + (title || '当前会话'),
      excerpt: speechFingerprint(item?.text || text)
    };
  }
  function speak(id, text, item, auto) {
    const uid = key(id, item);
    const options = { auto, origin: origin(id, text, item) };
    // The message button may already supply the displayed translation.
    if (getTargetLang() === 'zh-CN' && (auto || text === item?.text)) {
      const cached = getCachedTranslation(text, 'reply');
      if (cached) text = cached;
      else options.getTranslation = () => chineseReplyForSpeech(text);
    }
    if (auto) return ttsPlayer.enqueue(uid, text, options);
    if ((!ttsPlayer.isPlaying(uid) || ttsPlayer.isPaused?.()) && !ttsPlayer.isQueued(uid)) claimTtsClient(true);
    return ttsPlayer.toggle(uid, text, options);
  }
  return {
    toggle: (id, text, item) => speak(id, text, item, false),
    enqueue: (id, text, item) => speak(id, text, item, true),
    isPlaying: (id, item) => ttsPlayer.isPlaying(key(id, item)),
    isPaused: () => ttsPlayer.isPaused?.(),
    queuePosition: (id, item) => ttsPlayer.queuePosition(key(id, item)),
    isEnabled: () => ttsEnabled(),
    subscribe: fn => ttsPlayer.subscribe(fn)
  };
}
const ttsBridge = speechBridge();
const chatTts = speechBridge(true);

function itemUrl(threadId, id, query, base = agentBase()) {
  return base + '/threads/' + threadId + '/items/' + encodeURIComponent(id) + '?' + new URLSearchParams(query);
}
const readItem = (threadId, id, query) => request(itemUrl(threadId, id, query));
readItem.url = itemUrl;
const toastStack = byId('app-toast-stack');
function syncToastHost() {
  if (!toastStack) return;
  const openDialogs = [...document.querySelectorAll('dialog[open]')];
  const host = openDialogs.at(-1) || document.body;
  if (toastStack.parentElement !== host) host.append(toastStack);
}
sheet?.addEventListener('close', () => {
  if (toastStack && toastStack.parentElement !== document.body) document.body.append(toastStack);
});
function showAppToast({ title, detail = '', kind = 'info', actionLabel = '', onAction, duration = 6000 } = {}) {
  if (!toastStack || !title) return;
  if (kind === 'success' || kind === 'error') {
    const event = kind === 'error' ? 'error' : 'complete';
    try {
      // File transfers use the same two event settings as task alerts.
      if (globalThis.moraiPetSounds) {
        globalThis.moraiPetSounds.postMessage(JSON.stringify({ action: 'play', event, dedupKey: 'toast:' + event + ':' + Date.now() }));
      } else if (preference('notify-sound', 'true') === 'true') playNotificationTone(event);
    } catch { /* The notification is still visible without audio. */ }
  }
  syncToastHost();
  const card = element('div', '', 'app-toast');
  card.dataset.kind = kind;
  const body = element('div', '', 'app-toast-body');
  body.append(element('strong', title));
  if (detail) body.append(element('small', detail));
  const actions = element('div', '', 'app-toast-actions');
  const dismiss = () => {
    clearTimeout(timer);
    card.remove();
  };
  if (actionLabel && onAction) {
    const btn = element('button', actionLabel, 'action-button app-toast-btn');
    btn.type = 'button';
    btn.onclick = () => { dismiss(); onAction(); };
    actions.append(btn);
  }
  const closeBtn = element('button', '×', 'icon-button app-toast-close');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', '关闭提示');
  closeBtn.onclick = dismiss;
  actions.append(closeBtn);
  card.append(body, actions);
  toastStack.append(card);
  while (toastStack.children.length > 3) toastStack.firstElementChild?.remove();
  const timer = setTimeout(dismiss, duration);
}

const downloadActivity = byId('download-activity');
const copyActivity = byId('copy-activity');
function taskMachineName(id, hostId) {
  if (machine?.id === id && machine.name) return machine.name;
  if (hostId) return window.__moraiRelay?.savedMachines?.().find(entry => entry.hostId === hostId)?.machineName;
  return machines.savedMachines().find(entry => entry.id === id)?.name;
}
const refreshDownloads = setDownloadMachine(() => machine?.id || '', downloadActivity, taskMachineName);
const openDownloadsCenter = () => {
  if (conversationActivity?.open) conversationActivity.open('downloads');
  else showDownloads({ showSheet, api });
};
downloadActivity?.addEventListener('click', openDownloadsCenter);
const copyTasks = createCopyTaskManager({
  getMachineId: () => machine?.id || '',
  getMachineName: taskMachineName,
  indicator: copyActivity,
  onToast: showAppToast,
  onOpenCenter: tab => conversationActivity?.open?.(tab || 'transfers'),
  onRetry: (row, { automatic = false } = {}) => retryWorkspaceCopy({
    row,
    automatic,
    api,
    relay: window.__moraiRelay,
    copyTasks,
    onToast: showAppToast,
    onOpenCenter: tab => conversationActivity?.open?.(tab || 'transfers')
  }),
  onSync: row => {
    const content = showSheet('项目增量同步', false, () => conversationActivity?.open?.('transfers'));
    openWorkspaceSync({
      row,
      content,
      element,
      api,
      relay: window.__moraiRelay,
      copyTasks,
      onBackground: () => conversationActivity?.open?.('transfers'),
      onDismiss: handler => { dismissSheetContent = handler; }
    });
  }
});
onDownloadChange(event => {
  const detail = event?.detail;
  if (!detail?.row) return;
  const source = detail.otherMachine && detail.row.source ? detail.row.source + ' · ' : '';
  if (detail.type === 'done') {
    const share = detail.row.handoff === 'share';
    const browser = !window.moraiFileSaver && !share;
    showAppToast({
      kind: 'success',
      title: source + (share ? '已交给系统分享' : browser ? '已交给浏览器' : '下载完成') + ' · ' + detail.row.name,
      detail: share ? '保存位置由系统分享菜单中的选择决定' : browser ? '请在浏览器中确认是否保存成功' : '可在消息中心查看或打开已下载文件',
      actionLabel: '消息中心',
      onAction: () => openDownloadsCenter()
    });
  } else if (detail.type === 'error') {
    showAppToast({
      kind: 'error',
      title: source + `下载失败 · ${detail.row.name}`,
      detail: detail.error?.message || '请检查网络连接后重试',
      actionLabel: '查看详情',
      onAction: () => openDownloadsCenter()
    });
  }
});
function browseWorkspace(defaultTab, initialPath, initialDirectory) {
  if (!selected) return;
  const threadId = selected;
  const agent = activeAgent;
  const generation = hostGeneration;
  openWorkspaceFilesSheet({
    showSheet, api, agentBase, threadId, machineId: machine?.id, defaultTab, initialPath, initialDirectory,
    current: () => generation === hostGeneration && selected === threadId && activeAgent === agent && conversationMode === 'codex'
  });
}
readItem.workspace = threadId => ({
  openDirectory: path => { if (selected === threadId) browseWorkspace('browse', undefined, path); },
  openFile: path => { if (selected === threadId) browseWorkspace('recent', path); },
  base: `${agentBase()}/threads/${encodeURIComponent(threadId)}`,
  cwd: (state?.threadId === threadId && state.cwd) || threads.find(thread => thread.id === threadId)?.cwd
});
function currentSendBehavior() {
  return preference('send-behavior', 'queue') === 'immediate' ? 'immediate' : 'queue';
}

async function checkLocalReceipt(localId) {
  const row = queuedSendRows.find(item => item.id === localId);
  const generation = hostGeneration;
  const status = await sendQueue.checkLocal(localId);
  if (generation !== hostGeneration) return '连接已切换。';
  if (status === 'confirmed' && !sheet.open && row && row.machineId === machine?.id &&
      (row.agent || 'codex') === activeAgent && row.threadId === selected) {
    const match = state?.items?.find(item => item.kind === 'userMessage' &&
      [item.requestId, item.id, item.historyId, item.nativeHistoryId].includes(localId));
    const node = match && replies.itemView(match)?.node;
    if (node?.isConnected) revealSpeechNode(node);
  }
  const text = ({ confirmed: '原消息已送达，无需重发。', cancelled: '原消息已取消。', sending: '电脑仍在发送，请稍后核对。',
    deferred: '电脑已接收，等待当前回复结束后提交。', failed: '电脑已报告发送失败，请回到原会话检查。', missing: '会话已切换或本地记录已移除。' })[status] ||
    '还不能确认结果，请先核对原会话。没有重发。';
  showFeedback(text);
  return text;
}
function showLocalMessageActions(item, threadId, removeOnly = false) {
  const key = draftKey(threadId);
  const content = showSheet(removeOnly ? '移除本地记录？' : item.unconfirmed ? '核对发送结果' : '保留的手机消息');
  if (removeOnly) {
    content.append(element('p', '只移除这条消息在本机的发送记录，不会撤回消息或停止桌面任务。', 'subtext'));
  } else if (item.unconfirmed) {
    content.append(element('p', '原消息可能已送达。请先核对会话，重复发送可能让任务执行两次。', 'subtext'));
  }
  const handle = async discard => {
    sheet.close();
    if (draftKey(selected) !== key) return;
    try {
      if (discard) return await sendQueue.discardLocal(item, threadId);
      const status = await sendQueue.retryLocal(item.localQueueId);
      if (status === 'deferred') showFeedback('电脑已接收，仍在排队。');
      if (status === 'confirmed') showFeedback('原消息已送达，无需重发。');
      if (status === 'cancelled') showFeedback('原消息已取消。');
    } catch (error) { showFeedback(error.message, true); }
  };
  content.append(element('p', item.text || '附件或引用', 'draft-comparison'));
  if (!removeOnly && item.unconfirmed) content.append(sheetAction('refresh', '只核对结果，不重发', async () => {
    if (draftKey(selected) !== key) return;
    sheet.close();
    try { await checkLocalReceipt(item.localQueueId); } catch { showFeedback('暂时无法核对，请检查连接。', true); }
  }));
  if (!removeOnly) content.append(sheetAction('arrow-up', item.unconfirmed ? '核对回执并重试' : '发送手机消息', () => handle(false)));
  content.append(sheetAction('close', item.canDismiss ? '仅移除本地记录' : '移除这条手机消息', () => handle(true)));
}

async function promoteQueuedMessage(item) {
  if (!selected) return;
  const path = agentBase() + '/threads/' + selected + '/promote';
  try {
    if (item?.localQueueId) {
      if (item.queueState === 'held' || item.unconfirmed) {
        return showLocalMessageActions(item, selected);
      }
      if (item.queueState === 'failed') {
        const result = await sendQueue.retryLocal(item.localQueueId);
        if (result === 'deferred') showFeedback('电脑已接收，仍在排队。');
        if (result === 'confirmed') showFeedback('原消息已送达，无需重发。');
        if (result === 'cancelled') showFeedback('原消息已取消。');
        return;
      }
      if (!await sendQueue.promoteLocal(item.localQueueId)) {
        sendQueue.refreshView();
        throw new Error('这条消息正在提交，请稍候。进入桌面队列后可再次引导。');
      }
      showFeedback(item.queueAction === 'next' ? '已请求优先发送' : '已请求引导');
      return;
    }
    const row = { threadId: selected, machineId: machine?.id, text: item.text || '' };
    let result = await api(path, { itemId: item?.id || '' });
    if (result.draft) {
      const choice = await resolveDesktopDraft(row, result.draft);
      if (!choice || selected !== row.threadId || machine?.id !== row.machineId) return;
      if (choice === 'desktop') return sendDesktopDraft(row, result.draft);
      result = await api(path, { itemId: item.id, draftToken: result.draft.token, merge: choice === 'merge' });
      if (result.draft) throw new Error('草稿内容已变化，请重新确认。');
    }
    showFeedback(result?.delivery === 'next' ? '已置为下一条发送' : '已发送引导');
  } catch (error) {
    showFeedback(error.message || '引导失败，请稍后重试。', true);
    throw error;
  }
}

async function cancelQueuedMessage(item, threadId) {
  if (!selected || selected !== threadId) return;
  if (item.localQueueId && item.canDismiss) return showLocalMessageActions(item, threadId, true);
  const key = draftKey(threadId);
  const current = () => draftKey(selected) === key;
  const base = agentBase() + '/threads/' + threadId;
  try {
    const row = await sendQueue.cancel(item, threadId);
    const ids = row.references || [];
    let details = row.referenceDetails || item.references || [];
    if (ids.length && !details.length && current()) details = await readReferenceCatalog(threadId).catch(() => []);
    // Read the draft after cancellation. Typing and switching threads are both allowed while waiting.
    const draft = current() ? { text: input.value, attachments, references } : drafts.get(key);
    const restored = {
      text: [draft?.text, row.phoneText ?? row.text].filter(Boolean).join('\n'),
      attachments: [...(draft?.attachments || [])],
      references: [...(draft?.references || [])]
    };
    for (const id of ids) {
      if (restored.references.some(ref => ref.id === id)) continue;
      restored.references.push(details.find(ref => ref.id === id) || { id, kind: 'plugin', label: id });
    }
    for (const entry of row.files || []) {
      if (entry.id && restored.attachments.some(file => file.id === entry.id)) continue;
      const file = entry.file || { name: entry.name || '附件', size: entry.size || 0 };
      const kind = entry.kind || attachmentType(file.name)?.kind;
      const preview = kind === 'image' ? entry.file ? URL.createObjectURL(file) : base + '/upload/' + encodeURIComponent(entry.id) : '';
      restored.attachments.push({ file, kind, preview, id: entry.id });
    }
    drafts.set(key, restored);
    if (!current()) return;
    if (!item.localQueueId && state?.items?.some(entry => entry.id === item.id)) {
      state.items = state.items.filter(entry => entry.id !== item.id);
      state.turns = state.turns.filter(turn => turn.id !== item.turnId);
      drawHistory(state);
    }
    input.value = restored.text;
    attachments = restored.attachments;
    references = restored.references;
    renderDraftItems();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (conversationMode === 'codex' && configPage.hidden) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
      showFeedback('已取消发送，内容已放回输入框。');
    }
  } catch (error) {
    if (current()) showFeedback(error.message || '取消发送失败，请稍后重试。', true);
  }
}

const replies = createTranscript(messages, readItem, ttsBridge, promoteQueuedMessage, openThreadHandoff, cancelQueuedMessage);
const readMarks = createReviewHistory(() => localStorage);
const reviewTrigger = byId('review-trigger');
const threadLog = byId('thread-log-trigger');
threadLog.onclick = () => { if (selected) conversationActivity.openLog({ threadId: selected, agent: activeAgent }); };
function startReview(feed) {
  feed.reviewKey = draftKey(feed.id);
  feed.before = readMarks.get(feed.reviewKey);
  feed.visited = readMarks.time(feed.reviewKey);
  if (!machine.capabilities?.taskReview?.checkpoints) return;
  feed.reviewPath = agentBase() + '/threads/' + encodeURIComponent(feed.id) + '/review';
  feed.generation = hostGeneration;
  feed.sync = api(feed.reviewPath).then(mark => {
    if (!Number.isSafeInteger(mark.rev)) return;
    feed.mark = mark;
    if (historyFeed === feed && !feed.dismissed && mark.cursor?.length && (!feed.before || mark.visited > feed.visited)) {
      feed.before = mark.cursor;
      feed.visited = mark.visited;
      feed.returned = undefined;
      if (feed.reviewItems && state) updateReview(feed, feed.reviewItems, state);
    }
  }).catch(() => {});
}
function syncReview(feed) {
  if (!feed.reviewPath) return Promise.resolve(false);
  const cursor = reviewSnapshot(feed.reviewItems);
  const write = async () => {
    if (feed.generation !== hostGeneration || !feed.mark || !cursor.length || feed.conflict) return false;
    const result = await api(feed.reviewPath, { cursor, rev: feed.mark.rev });
    feed.mark = result;
    feed.conflict = !result.saved;
    if (result.saved) feed.savedCursor = cursor.at(-1);
    return result.saved;
  };
  feed.sync = feed.sync.then(write).catch(() => false);
  return feed.sync;
}
function rememberReview(force = false) {
  const feed = historyFeed;
  if (!feed) return;
  clearTimeout(feed.saveReview);
  feed.saveReview = undefined;
  if (!feed.reviewKey || !feed.reviewItems?.length || feed.search || force !== true && (!nearEnd() || !reviewTrigger.hidden)) return;
  readMarks.save(feed.reviewKey, feed.reviewItems);
  feed.before = reviewSnapshot(feed.reviewItems);
  feed.visited = Date.now();
  feed.returned = undefined;
  feed.dismissed = true;
  if (force !== true && feed.savedCursor !== feed.before.at(-1)) void syncReview(feed);
}
function taskStatus(next, change) {
  if (next.pool?.review) return '换号暂停 · 需要核对';
  if (change.pending) return change.pending + ' 项待审批或回答';
  if (next.active) return '任务运行中';
  if (next.turns?.at(-1)?.status === 'failed') return '任务失败';
  if (next.turns?.at(-1)?.status === 'interrupted') return '任务已中断';
  return change.replies.length || next.resultAt ? '任务已完成' : '最近的进展';
}
function taskLines(change) {
  const t = change.totals;
  const failed = change.commands.filter(i => i.status === 'failed' || Number(i.exitCode) > 0).length;
  return [
    change.files.size && ('修改了 ' + change.files.size + ' 个文件' + (t.diffs ? ' · 新增 ' + t.added + ' 行，删除 ' + t.removed + ' 行' : '')),
    t.runs && ('测试通过 ' + t.pass + ' 项，失败 ' + t.fail + ' 项' + (t.skip ? '，跳过 ' + t.skip + ' 项' : '')),
    change.tests.length > t.runs && (change.tests.length - t.runs) + ' 次测试需查看原始输出',
    failed && failed + ' 条命令失败',
    change.switches && '已自动切换账号 ' + change.switches + ' 次',
    !change.files.size && !change.tests.length && change.commands.length && '执行了 ' + change.commands.length + ' 条命令',
    change.replies.length && change.replies.length + ' 条新答复'
  ].filter(Boolean);
}
function updateReview(feed, items, next) {
  if (conversationMode !== 'codex' || !machine?.id || selected !== feed.id || feed.search) return;
  if (!feed.reviewKey) startReview(feed);
  if (document.hidden) return;
  feed.reviewItems = items;
  const pending = (next.questions?.length || 0) + (next.approvals?.length || 0);
  if (next.reconnecting || next.historyPending || next === feed.waitForResume && performance.now() <= feed.resumeUntil) return;
  if (!feed.returned && feed.before && items.length) {
    feed.returned = items.slice();
    feed.returnedAt = Date.now();
    feed.waitForResume = undefined;
  }
  const snapshot = feed.returned;
  if (snapshot !== feed.lastReview || !feed.change || pending !== feed.change.pending || feed.before !== feed.lastBefore) {
    feed.change = reviewChanges(feed.before, snapshot || [], pending);
    feed.lastReview = snapshot;
    feed.lastBefore = feed.before;
  }
  const change = feed.change;
  change.switches = feed.visited && (next.pool?.choice?.events || []).filter(e =>
    e.at > feed.visited && e.at <= feed.returnedAt && ['continued', 'switched'].includes(e.kind)).length;
  const lines = taskLines(change);
  const wasHidden = reviewTrigger.hidden;
  reviewTrigger.hidden = !lines.length && !next.pool?.review && !(pending && feed.before && !feed.dismissedPending);
  const minutes = Math.round((feed.returnedAt - feed.visited) / 60000);
  feed.reviewTitle = (change.partial ? '最近的进展' : '离开期间的进展') +
    (feed.visited && minutes > 0 ? ' · 过去 ' + (minutes < 60 ? minutes + ' 分钟' : Math.floor(minutes / 60) + ' 小时') : '');
  if (!reviewTrigger.hidden) {
    const title = [feed.reviewTitle, taskStatus(next, change), ...lines].join(' · ');
    if (reviewTrigger.title !== title) reviewTrigger.title = title;
    if (wasHidden) toolsBar.scrollLeft = 0;
  }
  if (feed.reviewPath && !feed.conflict && items.length && reviewTrigger.hidden && !feed.saveReview && !pending) {
    feed.saveReview = setTimeout(() => {
      feed.saveReview = undefined;
      if (historyFeed !== feed || document.hidden || !reviewTrigger.hidden || feed.search || !nearEnd() || sheet.open) return;
      if (reviewSnapshot(feed.reviewItems).at(-1) !== feed.savedCursor) void syncReview(feed);
    }, next.active ? 15000 : 3500);
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    rememberReview();
    // A suspended WebView may return before the first fresh server event.
    if (historyFeed) {
      historyFeed.waitForResume = state;
      historyFeed.dismissedPending = false;
    }
  }
  else if (state && historyFeed && state.threadId === historyFeed.id) {
    historyFeed.resumeUntil = performance.now() + 5000;
    const feed = historyFeed;
    if (feed.waitForResume === state) setTimeout(() => {
      if (feed === historyFeed && !document.hidden && feed.waitForResume === state) drawHistory(state);
    }, 5100);
    drawHistory(state);
  }
});
window.addEventListener('pagehide', rememberReview);
reviewTrigger.onclick = () => state?.pool?.review ? openPoolSheet() : showProgress();
function showProgress() {
  const feed = historyFeed;
  if (!feed?.reviewItems || !state || feed.search || !feed.change) return;
  const current = () => historyFeed === feed && feed.reviewKey === draftKey(selected);
  const { change, reviewItems: items } = feed;
  const content = showSheet(feed.reviewTitle);
  const summary = element('div', '', 'review-summary');
  const status = taskStatus(state, change);
  summary.append(element('strong', status, 'review-result'));
  for (const line of taskLines(change)) summary.append(element('div', line, /[1-9]\d* 条命令失败|失败 [1-9]/.test(line) ? 'review-failure' : ''));
  const answer = change.replies.at(-1);
  if (answer) summary.append(element('p', answer.text.slice(0, 420), 'review-answer'));
  const bar = element('div', '', 'review-actions');
  const action = (label, click) => {
    const button = element('button', label, 'action-button');
    button.onclick = () => { if (current()) click(button); };
    bar.append(button);
  };
  const scope = change.partial ? '上次位置已超出当前记录，仅统计已加载的内容。' : '仅统计离开期间新增或完成的操作。';
  content.append(summary, element('p', scope + ' 行数和测试按操作累计，重复运行会重复计数。', 'subtext'), bar);
  const locate = (item, path) => {
    if (!current()) return;
    const view = replies.itemView(item);
    const node = view?.fileView?.(path)?.node || view?.node;
    if (!node?.isConnected) return showFeedback('原记录已更新，请在会话中查看。');
    sheet.close();
    for (let el = node; el && el !== messages; el = el.parentElement) if (el.tagName === 'DETAILS') el.open = true;
    revealSpeechNode(node);
  };
  if (change.pending) action(state.approvals?.length ? '处理审批' : '回答问题', () => {
    sheet.close();
    const target = state.approvals?.length ? byId('approval') : byId('questions');
    target.scrollIntoView({ block: 'nearest' });
    target.querySelector('button:not(:disabled),input,textarea')?.focus({ preventScroll: true });
  });
  if (state.pool?.review || change.switches) action('交接记录', openPoolSheet);
  const fileList = element('div');
  if (change.files.size) {
    action('查看改动', () => fileList.scrollIntoView({ block: 'nearest' }));
    fileList.append(element('strong', '文件改动'));
    for (const [path, item] of change.files) {
      const line = element('div', '', 'review-files');
      line.append(sheetAction('folder', path, () => locate(item, path)));
      if (!filesTrigger.hidden) {
        const preview = element('button', '预览', 'action-button');
        preview.onclick = () => { if (current()) browseWorkspace('recent', path); };
        line.append(preview);
      }
      fileList.append(line);
    }
  }
  const commands = element('div');
  if (change.tests.length) action('查看测试', () => commands.scrollIntoView({ block: 'start' }));
  const other = change.commands.filter(i => !change.tests.includes(i));
  if (change.tests.length) commands.append(element('strong', '测试记录'));
  const details = element('details');
  if (other.length) details.append(element('summary', '其他命令 · ' + other.length));
  for (const item of [...change.tests, ...other]) {
    const test = change.tests.includes(item);
    const label = test ? '查看测试输出' : '查看命令';
    const failed = item.status === 'failed' || Number(item.exitCode) > 0;
    const text = [label, failed ? '失败' : '已完成', (item.label || item.text || '').slice(0, 96), failed && item.summary].filter(Boolean).join(' · ');
    (test ? commands : details).append(sheetAction('terminal', text, () => locate(item)));
  }
  if (answer) action('定位最新答复', () => locate(answer));
  const webItem = items.findLast(item => item.kind === 'agentMessage' &&
    replies.mountedItemView(item)?.node?.querySelector('.local-web-actions button:first-child'));
  const link = webItem && replies.mountedItemView(webItem).node.querySelector('.local-web-actions button:first-child');
  if (link) action('打开预览', () => { if (link.isConnected) { sheet.close(); link.click(); } });
  if (feed.cursor) action('加载更早消息', () => { sheet.close(); olderMessages.click(); });
  action('已查看进展', () => {
    rememberReview(true);
    feed.dismissedPending = true;
    feed.returned = feed.reviewItems.slice();
    reviewTrigger.hidden = true;
    sheet.close();
    void syncReview(feed);
  });
  content.append(fileList, commands);
  if (other.length) content.append(details);
}
// Plain-text previews live only in this page. Never treat them as live messages
// for read receipts, TTS, search or composer permissions.
const threadPreviews = new Map();
function rememberThreadPreview() {
  if (!selected || !historyFeed?.previous || selected !== historyFeed.id) return;
  const tail = [...historyFeed.previous.values()].findLast(row => !row.turn.queued && row.items.length);
  const item = tail?.items.findLast(item => ['agentMessage', 'userMessage'].includes(item.kind) && item.text?.trim());
  if (!item) return;
  const key = draftKey(selected);
  threadPreviews.delete(key);
  threadPreviews.set(key, item.text.length > 360 ? item.text.slice(0, 360) + '…' : item.text);
  if (threadPreviews.size > 8) threadPreviews.delete(threadPreviews.keys().next().value);
}

function historyRows(page) {
  const rows = new Map((page.turns ?? []).map(turn => [turn.id, { turn, items: [] }]));
  for (const item of page.items ?? []) {
    if (item.variant !== 'modelRetry') rows.get(item.turnId)?.items.push(item);
  }
  return rows;
}

const progressKinds = new Set(['reasoning', 'commandExecution', 'tool', 'fileChange', 'plan']);
const comparableReply = text => (text ?? '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[\s*_~`#>]/g, '');

function retainProgress(previous, current) {
  // Most streaming snapshots keep the same item order and extend the tail.
  // Avoid scanning the entire turn for each item when nothing needs restoring.
  if (!previous || previous.items.every((item, i) => {
    const next = current.items[i];
    return next && item.kind === next.kind && item.id === next.id && item.phase === next.phase;
  })) return current;
  const items = [...current.items];
  let position = items.findIndex(item => item.kind === 'agentMessage' && item.phase === 'final_answer');
  if (position < 0) position = items.length;
  for (const item of previous.items.toReversed()) {
    const text = item.kind === 'agentMessage' ? comparableReply(item.text) : '';
    const match = items.findLastIndex(candidate => {
      if (candidate.kind !== item.kind) return false;
      if (candidate.id === item.id && candidate.phase === item.phase) return true;
      if (item.kind !== 'agentMessage') return false;
      const next = comparableReply(candidate.text);
      return Boolean(text && (text === next || (text.length >= 16 && next.startsWith(text))));
    });
    if (match >= 0) {
      position = match;
    } else if (progressKinds.has(item.kind) || item.kind === 'agentMessage' && item.phase === 'commentary') {
      const id = items.some(candidate => candidate.kind === item.kind && candidate.id === item.id) ? 'retained:' + item.id : item.id;
      items.splice(position, 0, { ...item, id, turnId: current.turn.id });
    }
  }
  return { turn: current.turn, items };
}

function adoptLiveTurn(live, saved) {
  const reply = live.items.findLast(item => item.kind === 'agentMessage' && item.phase === 'final_answer');
  if (reply && saved.turn.status === 'inProgress' && !saved.items.some(item =>
    item.kind === 'agentMessage' && item.phase === 'final_answer')) {
    saved = { ...saved, items: [...saved.items, { ...reply, turnId: saved.turn.id }] };
  }
  return retainProgress(live, saved);
}

function drawHistory(next, { allowAutoSpeak = false } = {}) {
  const feed = historyFeed;
  if (!feed) return;
  if (feed.cursor === undefined) {
    if (next.historyCursor !== undefined) feed.cursor = next.historyCursor;
  } else if (feed.cursor === null && !feed.older.size && !feed.recent.size && next.historyCursor) {
    feed.cursor = next.historyCursor;
  }
  olderMessages.hidden = !feed.cursor;
  const current = historyRows(next);
  // The rendered history may retain a previous desktop tail after the new prompt.
  // Speech follows the server's message order, without retained or optimistic rows.
  const liveRows = allowAutoSpeak ? [...current.values()] : [];
  const lastSaved = [...current.values()].findLast(row => row.turn.saved)?.turn;
  const lastSavedId = lastSaved?.id;
  const previousTail = feed.previous && [...feed.previous.values()].at(-1);
  const previousPrompt = !previousTail?.turn.saved && !previousTail?.turn.queued && previousTail?.items.findLast(item => item.kind === 'userMessage');
  const promptText = comparablePrompt(previousPrompt?.text);
  const promptMatches = item => {
    if (item.kind !== 'userMessage') return false;
    if (previousPrompt.requestId && item.requestId && previousPrompt.requestId !== item.requestId) return false;
    if (promptText) return matchesDesktopPrompt(item, previousPrompt) ||
      Boolean(previousPrompt.references?.length && comparablePrompt(item.text).endsWith(promptText));
    return Boolean(previousPrompt?.attachments?.length && item.attachments?.length);
  };
  const adopted = previousPrompt && [...current.values()].findLast(row => {
    if (!row.turn.saved) return false;
    if (row.items.some(item => item.kind === 'userMessage' &&
      previousPrompt.id && [item.id, item.historyId, item.nativeHistoryId].includes(previousPrompt.id))) return true;
    const existing = feed.previous.get(row.turn.id)?.items ?? [];
    return row.items.filter(promptMatches).length > existing.filter(promptMatches).length;
  });
  if (adopted && previousTail.turn.id !== adopted.turn.id) {
    feed.adoptedTurns.set(previousTail.turn.id, adopted.turn.id);
  }
  // A desktop placeholder can acquire a native message ID before the saved history arrives.
  const liveTail = previousPrompt && !adopted && !current.has(previousTail.turn.id)
    ? [...current.values()].findLast(row => !row.turn.saved && row.items.some(item => item.kind === 'userMessage'))
    : undefined;
  const incomingPrompt = liveTail?.items.findLast(item => item.kind === 'userMessage');
  const priorTurn = previousTail?.turn.desktopTurnId;
  const incomingTurn = liveTail?.turn.desktopTurnId;
  const replaced = incomingPrompt && (incomingPrompt.id === previousPrompt.id ||
    (previousPrompt.provisional && (!priorTurn || !incomingTurn || priorTurn === incomingTurn) && promptMatches(incomingPrompt))) ? liveTail : undefined;
  const carry = new Map();
  for (const [id, row] of current) {
    if (row.turn.saved) continue;
    const savedId = feed.adoptedTurns.get(id);
    const saved = current.get(savedId) ?? feed.recent.get(savedId);
    if (!saved) continue;
    current.delete(id);
    current.set(savedId, saved);
    carry.set(savedId, row);
  }
  for (const [id, incoming] of current) {
    const provisional = carry.get(id) ?? (adopted === incoming || replaced === incoming ? previousTail : undefined);
    const retained = retainProgress(feed.previous?.get(id), incoming);
    const row = provisional ? adoptLiveTurn(provisional, retained) : retained;
    current.set(id, row);
    if (row.turn.saved || feed.cursor !== undefined && !row.turn.provisional && !next.cdp && ['completed', 'failed', 'interrupted'].includes(row.turn.status)) {
      feed.recent.set(id, row);
    }
  }
  // Bridge a temporary gap in a streaming desktop snapshot. Once the same
  // saved turn finishes, never restore a vanished preview from the cache.
  const settled = next.cdp && next.active === false && previousTail?.turn.id.startsWith('desktop:') &&
    feed.previous.get(lastSavedId)?.turn.status === 'inProgress' &&
    ['completed', 'interrupted', 'failed'].includes(lastSaved?.status);
  if (previousTail && !previousTail.turn.saved && !previousTail.turn.queued && !settled && !adopted && !replaced && !current.has(previousTail.turn.id) &&
      lastSavedId === feed.lastSavedId && (next.active || previousTail.turn.status === 'inProgress')) {
    current.set(previousTail.turn.id, previousTail);
  }
  feed.lastSavedId = lastSavedId;
  feed.previous = current;
  const local = queuedSendRows.filter(row => (row.agent || 'codex') === activeAgent && row.threadId === feed.id);
  const rows = resolveSentPrompts([...new Map([...feed.older, ...feed.recent, ...current]).values()], local, Date.now(), traceSend);
  updateReview(feed, rows.filter(row => !row.turn.queued).flatMap(row => row.items), next);
  const serverUsers = rows.flatMap(row => row.items.filter(item => item.kind === 'userMessage'));
  const settledUsers = rows.filter(row => !row.turn.queued).flatMap(row => row.items.filter(item => item.kind === 'userMessage'));
  feed.serverUserCount = settledUsers.length;
  feed.serverUserIds = settledUsers.map(item => item.id).slice(-32);
  const optimisticRows = reconcileOptimisticRows({
    queuedSendRows: local,
    serverUsers,
    activeAgent,
    threadId: feed.id,
    active: Boolean(next.active),
    queueAction: next.queueAction,
    now: Date.now(),
    comparablePrompt
  });
  const allRows = optimisticRows.length ? [...rows, ...optimisticRows] : rows;
  replies.update(feed.id, allRows.map(row => row.turn), allRows.flatMap(row => row.items), {
    immediate: Boolean(feed.loading || feed.search || searchNavigation)
  });
  // Auto-speak ONLY genuinely new final AI replies that arrive AFTER the thread finishes hydrating.
  // Never plays historical messages when entering idle or in-progress conversations.
  if (allowAutoSpeak && feed.speechTracker) {
    const toSpeak = selectAutoSpeakReplies(feed.speechTracker, {
      connection: next.connection,
      active: Boolean(next.active),
      allRows: rows,
      liveRows,
      comparablePrompt
    });
    if (toSpeak.length && autoSpeakEnabled() && (isDesktopViewport || document.visibilityState === 'visible') &&
        configPage.hidden && conversationMode === 'codex') {
      for (const entry of toSpeak) {
        void ttsBridge.enqueue(entry.id, entry.text, entry);
      }
    }
  }
  revealOlderMessages(feed);
}

function revealOlderMessages(feed) {
  if (!feed?.revealOlder || feed.loading || feed.cursor === undefined) return;
  feed.revealOlder = false;
  queueMicrotask(() => {
    if (feed !== historyFeed) return;
    if (feed.cursor) void loadOlderMessages(true);
    else viewport.scrollTop = 0;
  });
}

async function requestHistoryPage(base, threadId, cursor, signal) {
  const timeout = AbortSignal.timeout?.(20_000);
  const query = cursor ? '?' + new URLSearchParams({ cursor }) : '';
  const page = await request(base + '/threads/' + encodeURIComponent(threadId) + '/history' + query, {
    signal: signal && timeout && AbortSignal.any ? AbortSignal.any([signal, timeout]) : signal ?? timeout
  });
  if (cursor && page.historyCursor === cursor) throw new Error('历史分页未前进，请重试。');
  return page;
}

function prependHistoryPage(feed, page) {
  const rows = historyRows(page);
  markSpokenRows(feed.speechTracker, rows.values());
  feed.older = new Map([...rows, ...feed.older]);
  feed.cursor = page.historyCursor;
  return rows;
}

function newSearch(query = '', scope = 'global') {
  const types = preference('search-types', '').split(',').filter(k => Object.hasOwn(searchTypes, k));
  return { base: agentBase(), generation: hostGeneration, query, scope, types: types.length ? types : [...bodyTypes] };
}

function searchValid(session) {
  return session && session.generation === hostGeneration && session.base === agentBase() && conversationMode === 'codex';
}

async function searchMessages(session, signal) {
  const { base, types, scope } = session;
  const query = session.query.trim();
  if (scope === 'thread') {
    const feed = historyFeed;
    if (!feed || !selected) throw new Error('请先打开一个会话。');
    const words = searchWords([query]);
    const pages = new Map();
    const older = [];
    let cursor = feed.cursor;
    while (cursor) {
      if (pages.has(cursor)) throw new Error('历史分页未前进，请重试。');
      const page = await requestHistoryPage(base, feed.id, cursor, signal);
      signal.throwIfAborted();
      pages.set(cursor, page);
      older.push(historyRows(page));
      cursor = page.historyCursor;
    }
    const hits = [];
    let count = 0, unreadable = 0, visited = 0;
    for (const item of searchItems(feed, older.reverse().flatMap(rows => [...rows])).reverse()) {
      signal.throwIfAborted();
      if (feed !== historyFeed) throw new Error('会话已切换，请重新搜索。');
      if (!types.includes(searchKind(item))) continue;
      let text = item.text || '';
      if (item.textLength > text.length) {
        try { text = await readSearchText(base, feed.id, item, text, signal); }
        catch { signal.throwIfAborted(); unreadable++; }
      }
      const match = searchMessage(item, itemSearchText(item, text), words, 100);
      if (match) {
        hits.push(...match.hits);
        count += match.count;
      }
      if (++visited % 64 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    return { groups: hits.length ? [{ id: feed.id, count, hits }] : [], unreadable, words, pages, unsupported: false };
  }
  const params = new URLSearchParams({ q: query, types: types.join(',') });
  if (getTranslationState().enabled) {
    params.set('translate', '1');
    params.set('lang', getTargetLang());
  }
  const agents = [...new Set([activeAgent, ...visibleClients().map(client => client.id)])].filter(Boolean);
  const results = await Promise.allSettled(agents.map(agent =>
    api(agentBase(agent) + '/search?' + params, undefined, { signal })));
  signal.throwIfAborted();
  const groups = [];
  let unreadable = 0;
  const unavailable = [];
  for (const [i, result] of results.entries()) {
    const agent = agents[i];
    if (result.status === 'rejected' || result.value.unsupported) {
      unavailable.push(agentLabel(agent));
      continue;
    }
    const data = result.value;
    const words = searchWords([query, ...(data.extraQueries ?? [])]);
    unreadable += data.unreadable || 0;
    for (const group of data.matches || []) {
      const content = group.contentMatch ?? (group.matchedIn === 'content' ? group : undefined);
      const hits = (group.hits || (content ? [content] : [])).filter(hit => hit.snippet && (!hit.category || types.includes(hit.category)));
      if (hits.length) groups.push({ ...group, agent, agentLabel: agentLabel(agent), words, hits,
        count: hits.length === group.hits?.length ? group.count || hits.length : hits.length });
    }
  }
  if (results.every(result => result.status === 'rejected')) throw results[0].reason;
  groups.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return { groups, pages: undefined, unreadable, unavailable, unsupported: unavailable.length === agents.length };
}

function openSearchPage(session) {
  if (!searchValid(session)) return;
  const copy = { ...session };
  const content = showSheet('搜索结果');
  dismissSheetContent = renderSearchPage(content, copy, {
    currentTitle: selected && (threads.find(row => row.id === selected)?.title || state?.title || '当前会话'),
    clientName: machine?.name || '当前电脑', search: searchMessages, open: openSearchHit,
    saveTypes: types => { try { localStorage.setItem('morai:search-types', types.join(',')); } catch {} }
  });
}

async function openSearchHit(session, groupIndex, hit = session.groups[groupIndex]?.hits[0]) {
  if (!searchValid(session) || !hit) return;
  const group = session.groups[groupIndex];
  clearSearchJump();
  if (sheet.open) sheet.close();
  if (group.agent && group.agent !== activeAgent) {
    if (!canOpenClient(group.agent)) return showFeedback('请先在管理客户端中启用这组会话。', true);
    await switchAgent(group.agent, group.id, '目标会话不可用。');
    if (session.generation !== hostGeneration || activeAgent !== group.agent || conversationMode !== 'codex') return;
    session = { ...session, base: agentBase() };
    if (selected !== group.id) return openSearchPage(session);
  }
  const row = threads.find(thread => thread.id === group.id) || group;
  const target = { ...hit, session, groupIndex, base: session.base, controller: new AbortController(),
    excerpt: hit.snippet.replace(/^…|…$/g, '').replace(/\s+/g, ' ').trim().toLowerCase(),
    needles: searchWords([hit.matchText, ...(group.words || session.words)]) };
  rememberResult(row.id, row.resultAt);
  if (row.id !== selected || !historyFeed) select(row.id, { focusDesktop: true });
  if (historyFeed?.id !== row.id) return;
  const feed = historyFeed;
  feed.search = target;
  syncSearchNavigation();
  target.timeout = setTimeout(() => {
    if (feed === historyFeed && feed.search === target && !target.running) {
      delete feed.search;
      unavailableSearchHit(feed, target, '尚未收到会话内容，请重新打开这条结果。');
    }
  }, 20000);
  locateSearchHit(feed);
}

const searchNavBar = element('div', '', 'history-search-navigation');
searchNavBar.hidden = true;
searchNavBar.setAttribute('role', 'group');
searchNavBar.setAttribute('aria-label', '会话内搜索结果');
const previousSearchHit = element('button', '上一个', 'action-button');
const nextSearchHit = element('button', '下一个', 'action-button');
const searchNavCount = element('output', '', 'history-search-count');
const closeSearchNav = element('button', '', 'icon-button');
const searchNavStatus = element('span', '', 'history-search-status');
searchNavStatus.setAttribute('role', 'status');
closeSearchNav.setAttribute('aria-label', '关闭搜索定位');
closeSearchNav.title = '关闭搜索定位';
closeSearchNav.append(icon('close'));
for (const button of [previousSearchHit, nextSearchHit, closeSearchNav]) button.type = 'button';
const searchOther = element('div', '', 'history-search-threads');
const previousThreadHit = element('button', '上个会话', 'action-button');
const nextThreadHit = element('button', '下个会话', 'action-button');
const backSearch = element('button', '返回结果', 'action-button');
const searchThreadCount = element('span', '', 'subtext');
function currentTarget() { return searchNavigation?.target || historyFeed?.search; }
function moveThreadHit(delta) {
  const target = currentTarget();
  if (target?.session) openSearchHit(target.session, target.groupIndex + delta);
}
previousThreadHit.onclick = () => moveThreadHit(-1);
nextThreadHit.onclick = () => moveThreadHit(1);
backSearch.onclick = () => openSearchPage(currentTarget()?.session);
searchOther.append(backSearch, previousThreadHit, searchThreadCount, nextThreadHit);
searchNavBar.append(previousSearchHit, searchNavCount, nextSearchHit, closeSearchNav, searchOther, searchNavStatus);
byId('transcript').prepend(searchNavBar);
previousSearchHit.addEventListener('click', () => moveSearchHit(-1));
nextSearchHit.addEventListener('click', () => moveSearchHit(1));
closeSearchNav.addEventListener('click', clearSearchJump);

function clearHistoryHit(hit) {
  hit?.node.classList.remove('search-result-target');
  hit?.keywords.clear();
}

function clearSearchJump() {
  clearTimeout(historyFeed?.search?.timeout);
  historyFeed?.search?.controller.abort();
  if (historyFeed) delete historyFeed.search;
  clearHistoryHit(searchNavigation?.hit);
  searchNavigation?.candidate?.keywords.clear();
  searchNavigation?.countController.abort();
  clearTimeout(searchNavigation?.countTimer);
  searchNavigation = undefined;
  syncSearchNavigation();
}

let highlightedReply, replyHighlightTimer;
function revealSpeechNode(node) {
  if (!node?.isConnected) return false;
  clearTimeout(replyHighlightTimer);
  highlightedReply?.classList.remove('tts-highlight');
  highlightedReply = node;
  node.classList.add('tts-highlight');
  scrollToHistoryHit(node);
  replyHighlightTimer = setTimeout(() => {
    node.classList.remove('tts-highlight');
    highlightedReply = undefined;
  }, 2500);
  return true;
}

async function locateSpeech(origin) {
  const { agent, threadId } = origin;
  if (sheet.open) sheet.close();
  clearSearchJump();
  if (agent === 'chatgpt') {
    if (conversationMode !== 'chatgpt' || chatgpt.id !== threadId) await openChatLink(threadId);
    if (conversationMode !== 'chatgpt' || chatgpt.id !== threadId) return;
    chatgpt.locateReply(origin, revealSpeechNode);
    return;
  }
  if (activeAgent !== agent) {
    await switchAgent(agent, threadId, '朗读对应的会话暂不可用。');
  } else {
    if (conversationMode !== 'codex') changeMode('codex');
    if (selected !== threadId) select(threadId);
  }
  if (historyFeed?.id !== threadId || agent !== activeAgent || conversationMode !== 'codex') return;
  const feed = historyFeed;
  const target = { speech: origin, base: agentBase(), controller: new AbortController() };
  feed.search = target;
  // Some desktop adapters do not report a history cursor until the first saved turn.
  target.timeout = setTimeout(() => {
    if (historyFeed !== feed || feed.search !== target || target.running) return;
    clearSearchJump();
    showFeedback('暂时未找到朗读对应的回复。', true);
  }, 12000);
  locateSearchHit(feed);
}

function searchHistoryItems(rows, target) {
  const items = [...rows].flatMap(row => row.items).reverse();
  if (target.speech) {
    const { turnId, messageId, excerpt } = target.speech;
    const replies = items.filter(item => item.kind === 'agentMessage');
    const item = replies.find(row => messageId && row.id === messageId && (!turnId || row.turnId === turnId));
    if (item) return { item };
    // A live reply can be assigned a new ID when it is saved to history.
    const saved = replies.find(row => excerpt && speechFingerprint(row.text) === excerpt);
    return saved ? { item: saved, fallback: saved.turnId !== turnId } : undefined;
  }
  let fallback;
  for (const item of items) {
    if (!target.session.types.includes(searchKind(item))) continue;
    const text = itemSearchText(item);
    const value = text.replace(/\s+/g, ' ').trim().toLowerCase();
    const plain = plainSearchText(value);
    const needle = target.needles.find(word => value.includes(word) || plain.includes(word));
    const exact = target.itemId && item.id === target.itemId && (!target.turnId || item.turnId === target.turnId);
    const partial = item.textLength > (item.text || '').length;
    if (exact && (needle || partial || target.category === 'tool')) return { item, needle };
    const excerpt = target.excerpt && (value.includes(target.excerpt) || plain.includes(plainSearchText(target.excerpt)));
    const time = target.matchTime && item.timestamp && Math.abs(item.timestamp - target.matchTime) <= 10;
    if (excerpt && (!target.itemId || time || !target.matchTime)) return { item, needle };
    if (!needle && !(time && partial)) continue;
    const score = Number(Boolean(excerpt)) * 8 + Number(Boolean(time)) * 4 +
      Number(item.turnId === target.turnId) * 2 + Number(target.category === searchKind(item));
    if (!fallback || score > fallback.score) fallback = { item, needle, score, fallback: true };
  }
  return fallback;
}

function scrollToHistoryHit(node) {
  const { top } = node.getBoundingClientRect();
  const inset = Math.max(searchNavBar.offsetHeight + 10, Math.min(72, viewport.clientHeight / 4));
  viewport.scrollTop += (top - viewport.getBoundingClientRect().top) / pageScale - inset;
  scrollTop = viewport.scrollTop;
  byId('latest').hidden = nearEnd();
}

function historyHit(item, view, words) {
  if (!view) return false;
  const { node } = view;
  for (let details = node.parentElement?.closest('details'); details && messages.contains(details);
    details = details.parentElement?.closest('details')) details.open = true;
  if (node.matches('details')) node.open = true;
  for (const details of node.querySelectorAll('details:not([open])')) {
    if (words.some(word => details.textContent.toLowerCase().includes(word))) details.open = true;
  }
  return { item, view, node, keywords: highlightTranscriptKeywords(node, words) };
}

function syncSearchNavigation() {
  const navigation = searchNavigation;
  const target = currentTarget();
  const session = target?.session;
  searchNavBar.hidden = !navigation && !session;
  const global = session?.scope === 'global';
  searchOther.hidden = !session;
  previousThreadHit.hidden = nextThreadHit.hidden = searchThreadCount.hidden = !global;
  if (global) {
    previousThreadHit.disabled = target.groupIndex === 0;
    nextThreadHit.disabled = target.groupIndex + 1 >= session.groups.length;
    searchThreadCount.textContent = (target.groupIndex + 1) + '/' + session.groups.length;
  }
  previousSearchHit.disabled = nextSearchHit.disabled = Boolean(navigation?.busy || !navigation?.hit);
  searchNavStatus.textContent = navigation?.busy || !navigation && session ? '正在查找…' : navigation?.status ?? '';
  searchNavStatus.hidden = !searchNavStatus.textContent;
  const stats = navigation?.counts;
  const entry = navigation?.hit && stats?.items.get(navigationItemKey(navigation.hit.item));
  const index = stats?.total === 0 ? 0 : entry && navigation.index >= 0 && navigation.index < entry.count
    ? entry.before + navigation.index + 1 : '–';
  const label = !navigation?.hit ? '–' : stats ? `${index}/${stats.total}` : navigation?.countError ? '统计失败' : '统计中…';
  if (searchNavCount.value !== label) searchNavCount.value = label;
  searchNavCount.title = navigation?.countError || '当前命中／会话总命中';
}

function showNavigationHit(navigation, hit, index) {
  if (navigation.hit !== hit) clearHistoryHit(navigation.hit);
  navigation.hit = hit;
  navigation.index = index;
  hit.node.classList.add('search-result-target');
  scrollToHistoryHit(hit.keywords.select(index) ?? hit.node);
  const counted = navigation.counts?.items.get(navigationItemKey(hit.item));
  const loadedLength = (hit.view.searchText?.() ?? hit.item.text ?? '').length;
  if (counted && !(hit.item.textLength > loadedLength) && counted.count !== hit.keywords.count()) {
    queueSearchCount(navigation);
  }
  syncSearchNavigation();
}

async function runSearchNavigation(navigation, work) {
  if (!navigation || navigation.busy) return;
  const current = () => searchNavigation === navigation && historyFeed === navigation.feed &&
    conversationMode === 'codex' && configPage.hidden;
  if (!current()) return;
  navigation.busy = true;
  syncSearchNavigation();
  try {
    navigation.status = await work(current);
  } catch (error) {
    navigation.status = localizeError(error, '读取搜索命中失败，请重试。');
  } finally {
    navigation.busy = false;
    if (searchNavigation === navigation) syncSearchNavigation();
  }
}

function searchPosition(feed, target, words) {
  return { feed, target, words, base: target.base, countController: new AbortController(), longCounts: new Map(),
    detachedCounts: new WeakMap(), pages: new Map(target.session.pages), countRevision: 0 };
}

function unavailableSearchHit(feed, target, status) {
  searchNavigation = { ...searchPosition(feed, target, target.needles), status };
  syncSearchNavigation();
}

function showHistorySearchItem(feed, item, needle, target) {
  const words = [...new Set([needle, ...target.needles].filter(Boolean).map(word => word.replace(/\s+/g, ' ').trim()))];
  const hit = historyHit(item, replies.itemView(item), words);
  if (!hit) return false;
  const navigation = searchNavigation = searchPosition(feed, target, words);
  const index = target.occurrence || 0;
  syncSearchNavigation();
  showNavigationHit(navigation, hit, hit.keywords.count() ? Math.min(index, hit.keywords.count() - 1) : -1);
  refreshSearchCount();
  if (hit.keywords.count() <= index && hit.view.loadMore && item.textLength > (item.text ?? '').length && words.length) {
    void runSearchNavigation(navigation, async current => {
      while (current() && await hit.view.loadMore({ throwOnError: true })) {
        if (!current()) return;
        if (hit.keywords.count() > index) {
          showNavigationHit(navigation, hit, index);
          return;
        }
      }
      if (current() && !hit.keywords.count()) return '已定位到对应消息，原文显示方式已变化。';
    });
  }
  return true;
}

function navigationItemKey(item) {
  return JSON.stringify([item.turnId, item.kind, item.id]);
}

function searchItems(feed, moreRows = []) {
  const rows = new Map([...moreRows, ...feed.older, ...feed.recent, ...(feed.previous ?? [])]);
  return [...rows.values()].flatMap(row => row.items);
}

function searchHistoryPage(navigation, cursor) {
  let page = navigation.pages.get(cursor);
  if (!page) {
    page = requestHistoryPage(navigation.base, navigation.feed.id, cursor, navigation.countController.signal).catch(error => {
      navigation.pages.delete(cursor);
      throw error;
    });
    navigation.pages.set(cursor, page);
  }
  return page;
}

async function countSearchItem(navigation, item, view) {
  let text = view?.searchText?.() ?? item.text ?? '';
  if (!(item.textLength > text.length)) {
    return countTranscriptKeywords(view?.node ?? transcriptSearchContent(item, text), navigation.words);
  }
  const key = navigationItemKey(item);
  const cached = navigation.longCounts.get(key);
  if (cached?.preview === item.text && cached.length === item.textLength) return cached.count;

  text = await readSearchText(navigation.base, navigation.feed.id, item, text, navigation.countController.signal);
  const count = countTranscriptKeywords(transcriptSearchContent(item, text), navigation.words);
  navigation.longCounts.set(key, { preview: item.text, length: item.textLength, count });
  return count;
}

async function readSearchText(base, threadId, item, text, signal) {
  while (text.length < item.textLength) {
    const offset = text.length;
    const timeout = AbortSignal.timeout?.(20_000);
    const page = await request(itemUrl(threadId, item.id, { offset }, base), {
      signal: timeout && AbortSignal.any ? AbortSignal.any([signal, timeout]) : signal
    });
    if (typeof page.text !== 'string' || !page.text || (page.next !== null && page.next !== offset + page.text.length)) {
      throw new Error('回复分页未前进，请重试。');
    }
    text += page.text;
    if (page.next === null && text.length < item.textLength) throw new Error('回复内容已更新，请重试。');
  }
  return text;
}

function refreshSearchCount(resetTranslations = false) {
  const navigation = searchNavigation;
  if (!navigation?.hit || navigation.feed !== historyFeed || !configPage.hidden) return;
  const version = JSON.stringify([navigation.feed.cursor !== undefined, state?.items ?? []]);
  if (!resetTranslations && navigation.countVersion === version) return;
  if (resetTranslations) {
    navigation.detachedCounts = new WeakMap();
    navigation.longCounts.clear();
  }
  navigation.countVersion = version;
  navigation.countRevision++;
  queueSearchCount(navigation);
}

function queueSearchCount(navigation) {
  if (!navigation.hit || navigation.counting || navigation.countTimer !== undefined) return;
  navigation.countTimer = setTimeout(() => {
    navigation.countTimer = undefined;
    void updateSearchCount(navigation);
  }, 0);
}

async function updateSearchCount(navigation) {
  const { feed } = navigation;
  const current = () => searchNavigation === navigation && historyFeed === feed && configPage.hidden && conversationMode === 'codex';
  if (!current()) return;
  navigation.counting = true;
  navigation.counts = undefined;
  navigation.countError = undefined;
  syncSearchNavigation();
  let revision = navigation.countRevision;
  try {
    const older = [];
    const seen = new Set();
    let cursor = feed.cursor;
    while (current() && cursor) {
      if (seen.has(cursor)) throw new Error('历史分页未前进，请重试。');
      seen.add(cursor);
      const page = await searchHistoryPage(navigation, cursor);
      older.push(historyRows(page));
      cursor = page.historyCursor;
    }
    if (!current()) return;
    revision = navigation.countRevision;
    const items = new Map();
    const nodes = new Map();
    let total = 0;
    let visited = 0;
    for (const item of searchItems(feed, older.reverse().flatMap(rows => [...rows]))) {
      if (!current()) return;
      if (!navigation.target.session.types.includes(searchKind(item))) continue;
      const view = replies.itemView(item);
      let entry = nodes.get(view?.node);
      if (!entry) {
        const count = view ? await countSearchItem(navigation, item, view) :
          navigation.detachedCounts.get(item) ?? await countSearchItem(navigation, item, view);
        if (!view && revision === navigation.countRevision) navigation.detachedCounts.set(item, count);
        entry = { before: total, count };
        if (view) nodes.set(view.node, entry);
        total += count;
      }
      items.set(navigationItemKey(item), entry);
      if (++visited % 32 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (current() && revision === navigation.countRevision) navigation.counts = { total, items };
  } catch (error) {
    if (current()) navigation.countError = localizeError(error, '统计会话命中失败，请重试。');
  } finally {
    navigation.counting = false;
    if (current()) {
      syncSearchNavigation();
      if (revision !== navigation.countRevision) queueSearchCount(navigation);
    } else if (searchNavigation === navigation) {
      navigation.countVersion = undefined;
    }
  }
}

function moveSearchHit(direction) {
  const navigation = searchNavigation;
  if (navigation?.countError) queueSearchCount(navigation);
  void runSearchNavigation(navigation, async current => {
    const { hit, feed, words } = navigation;
    const index = navigation.index + direction;
    if (direction > 0 && hit.view.loadMore) {
      while (index >= hit.keywords.count() && current() && await hit.view.loadMore({ throwOnError: true })) { /* reveal the next part */ }
    }
    if (!current()) return;
    if (index >= 0 && index < hit.keywords.count()) {
      showNavigationHit(navigation, hit, index);
      return;
    }

    const key = navigationItemKey(hit.item);
    const checked = new Set();
    while (current()) {
      const items = searchItems(feed);
      const from = items.findIndex(item => navigationItemKey(item) === key);
      if (from < 0) return '当前命中已离开会话记录。';
      const candidates = direction < 0 ? items.slice(0, from).reverse() : items.slice(from + 1);
      for (const item of candidates) {
        if (!current()) return;
        if (!navigation.target.session.types.includes(searchKind(item))) continue;
        const itemKey = navigationItemKey(item);
        if (checked.has(itemKey)) continue;
        checked.add(itemKey);
        const view = replies.itemView(item);
        if (!view || view.node === hit.node) continue;
        const canLoad = view.loadMore && item.textLength > (item.text ?? '').length;
        const visibleText = view.node.textContent.replace(/\s+/g, ' ').toLowerCase();
        if (!canLoad && !words.some(word => visibleText.includes(word))) continue;
        const candidate = historyHit(item, view, words);
        navigation.candidate = candidate;
        try {
          if (canLoad) {
            while (current() && (direction < 0 || !candidate.keywords.count()) && await view.loadMore({ throwOnError: true })) { /* read remaining text */ }
          }
          if (!current()) return;
          const count = candidate.keywords.count();
          if (count) {
            showNavigationHit(navigation, candidate, direction < 0 ? count - 1 : 0);
            return;
          }
        } finally {
          if (navigation.hit !== candidate) candidate.keywords.clear();
          navigation.candidate = undefined;
        }
      }
      if (direction > 0 || !feed.cursor) return direction > 0 ? '没有更新的命中' : '没有更早的命中';
      const cursor = feed.cursor;
      await loadOlderMessages();
      if (current() && feed.cursor === cursor) return '读取更早消息失败，请重试。';
    }
  });
}

function locateSearchHit(feed) {
  const target = feed?.search;
  if (!target || feed.loading || target.running || !['live', 'history'].includes(state?.connection) ||
      !configPage.hidden || conversationMode !== 'codex') return;
  target.running = true;
  const current = () => feed === historyFeed && feed.search === target && conversationMode === 'codex' && configPage.hidden;
  void (async () => {
    let changed = false;
    let loading = false;
    try {
      const rows = new Map([...feed.older, ...feed.recent, ...(feed.previous ?? [])]);
      let match = searchHistoryItems(rows.values(), target);
      let fallback = match?.fallback ? match : undefined;
      const seen = new Set();
      while ((!match || match.fallback) && feed.cursor && current()) {
        if (seen.has(feed.cursor)) throw new Error('历史分页未前进，请重试。');
        seen.add(feed.cursor);
        if (!loading) {
          loading = feed.loading = true;
          olderMessages.textContent = target.speech ? '正在定位朗读原文…' : '正在定位搜索结果…';
          olderMessages.disabled = true;
        }
        const page = target.session?.pages?.get(feed.cursor) ??
          await requestHistoryPage(target.base, feed.id, feed.cursor, target.controller.signal);
        if (!current()) return;
        const older = prependHistoryPage(feed, page);
        changed = true;
        match = searchHistoryItems(older.values(), target);
        if (match?.fallback && (!fallback || match.score > fallback.score)) fallback = match;
      }
      if (!current()) return;
      // Older search responses sometimes have neither a usable ID nor a
      // timestamp. Check the rest of a long reply before taking a weaker
      // same-word match from a different message.
      if (!target.speech && (!match || match.fallback) && !(fallback?.score >= 4)) {
        for (const item of searchItems(feed).reverse()) {
          if (!(item.textLength > (item.text || '').length) || !target.session.types.includes(searchKind(item))) continue;
          let value;
          try { value = await readSearchText(target.base, feed.id, item, item.text || '', target.controller.signal); }
          catch { if (!current()) return; continue; }
          if (!current()) return;
          const full = searchHistoryItems([{ items: [{ ...item, text: value }] }], target);
          if (!full) continue;
          full.item = item;
          if (!full.fallback || full.score >= 8) { match = { ...full, fallback: false }; break; }
          if (!fallback || full.score > fallback.score) fallback = full;
        }
      }
      match = match && !match.fallback ? match : fallback;
      if (feed.cursor === undefined && !match) return;
      delete feed.search;
      if (changed) drawHistory(state);
      if (target.speech) {
        if (!match || !revealSpeechNode(replies.itemView(match.item)?.node)) {
          showFeedback('暂时未找到朗读对应的回复。', true);
        }
      } else if (!match || !showHistorySearchItem(feed, match.item, match.needle, target)) {
        unavailableSearchHit(feed, target, '会话内容已变化，暂时无法定位。可返回结果查看速览。');
      }
    } catch (error) {
      if (!current()) return;
      delete feed.search;
      if (changed) drawHistory(state);
      if (target.speech) showFeedback(localizeError(error, '定位朗读原文失败，请重试。'), true);
      else unavailableSearchHit(feed, target, localizeError(error, '定位搜索结果失败，请重试。'));
    } finally {
      if (feed.search !== target) clearTimeout(target.timeout);
      target.running = false;
      if (loading) {
        feed.loading = false;
        if (feed === historyFeed) {
          olderMessages.textContent = '加载更早消息';
          olderMessages.disabled = false;
          olderMessages.removeAttribute('title');
          locateSearchHit(feed);
        }
      }
    }
  })();
}

function loadOlderMessages(reveal = false) {
  const feed = historyFeed;
  if (feed?.olderRequest) return feed.olderRequest;
  if (!feed?.cursor || feed.loading || conversationMode !== 'codex') return;
  feed.olderRequest = readOlderMessages(feed, reveal).finally(() => { delete feed.olderRequest; });
  return feed.olderRequest;
}

async function readOlderMessages(feed, reveal) {
  feed.loading = true;
  olderMessages.disabled = true;
  olderMessages.textContent = '正在加载更早消息…';
  try {
    const navigation = searchNavigation?.feed === feed ? searchNavigation : undefined;
    const cursor = feed.cursor;
    const page = navigation ? await searchHistoryPage(navigation, cursor).catch(error => {
      if (!navigation.countController.signal.aborted || feed !== historyFeed) throw error;
      return requestHistoryPage(agentBase(), feed.id, cursor);
    }) : await requestHistoryPage(agentBase(), feed.id, cursor);
    if (feed !== historyFeed) return;
    const anchor = messages.firstElementChild;
    const top = anchor?.getBoundingClientRect().top;
    prependHistoryPage(feed, page);
    drawHistory(state);
    if (reveal) viewport.scrollTop = 0;
    else if (anchor?.isConnected) viewport.scrollTop += (anchor.getBoundingClientRect().top - top) / pageScale;
    scrollTop = viewport.scrollTop;
    olderMessages.textContent = '加载更早消息';
    olderMessages.removeAttribute('title');
  } catch (error) {
    if (feed !== historyFeed) return;
    olderMessages.textContent = '读取失败，重试';
    olderMessages.title = error.message;
  } finally {
    feed.loading = false;
    if (feed === historyFeed) {
      olderMessages.disabled = false;
      revealOlderMessages(feed);
      locateSearchHit(feed);
    }
  }
}

function resetHistory(id) {
  rememberReview();
  reviewTrigger.hidden = true;
  threadLog.hidden = !id;
  clearSearchJump();
  scrollTop = 0;
  lastSessionMcpSignature = '';
  if (sessionMcpBanner) {
    sessionMcpBanner.hidden = true;
    sessionMcpBanner.open = false;
  }
  if (mcpTrigger) mcpTrigger.hidden = true;
  if (filesTrigger) filesTrigger.hidden = true;
  if (searchTrigger) searchTrigger.hidden = true;
  if (terminalTrigger) terminalTrigger.hidden = true;
  if (subagentsTrigger) subagentsTrigger.hidden = true;
  if (overviewTrigger) overviewTrigger.hidden = true;
  taskAlertMonitor.reset();
  historyFeed = id ? { id, recent: new Map(), older: new Map(), adoptedTurns: new Map(), serverUserCount: 0, serverUserIds: [], speechTracker: createAutoSpeakTracker() } : undefined;
  olderMessages.hidden = true;
  olderMessages.disabled = false;
  olderMessages.textContent = '加载更早消息';
  olderMessages.removeAttribute('title');
  if (id) {
    if (!document.hidden) claimTtsClient(true);
    sendQueue.refreshView();
  }
}

olderMessages.addEventListener('click', () => void loadOlderMessages());

function handleLocalWeb({ detail: { action, project } }) {
  const generation = hostGeneration;
  const current = () => paired && generation === hostGeneration;
  const options = { api, current, machineName: machine?.name, project };
  if (action === 'share') shareLinks.openShareLinks({ ...options, relayOnly: true });
  else if (action === 'open') {
    const feed = historyFeed;
    void import('./workspace-web.js?v=share-1').then(module => {
      if (current() && feed === historyFeed) module.openWorkspaceWeb(options);
    }).catch(() => { if (current()) showFeedback('网页预览模块加载失败，请重试。', true); });
  }
}
messages.addEventListener('morai:local-web', handleLocalWeb);
byId('chatgpt-messages').addEventListener('morai:local-web', handleLocalWeb);

messages.addEventListener('click', event => {
  if (!selected || conversationMode !== 'codex') return;
  const target = selected;
  const agent = activeAgent;
  void downloadWorkspaceLink(event, {
    ...readItem.workspace(target),
    api,
    current: () => selected === target && activeAgent === agent,
    report: (message, error) => showFeedback(message, error, /^(?:正在|请选择)/.test(message), 'workspace-link')
  });
});

function showFeedback(text, error = false, persistent = false, source) {
  if (!text && source && source !== feedbackSource) return;
  feedbackSource = source;
  const feedback = byId('feedback');
  clearTimeout(feedbackTimer);
  const displayText = text && error ? localizeErrorMessage(text, '操作失败，请稍后重试。') : text;
  feedback.textContent = displayText;
  feedback.hidden = !displayText;
  feedback.dataset.error = error;
  if (displayText && error) dismissibleError(feedback, resetFeedback);
  else if (displayText && !persistent) feedbackTimer = setTimeout(() => { feedback.hidden = true; }, 2400);
}

function resetFeedback() {
  feedbackVersion++;
  showFeedback('');
}

const speechTools = installSpeechTools(input, () => {
  const row = threads.find(item => item.id === selected);
  const cwd = (state?.threadId === selected && state?.cwd) || row?.cwd || row?.workspace || '';
  const project = JSON.stringify([voiceMachineId(), cwd || [activeAgent, selected]]);
  const name = String(cwd).split(/[\\/]/).filter(Boolean).at(-1) || '';
  const recent = currentLoadedRows().slice(-3).flatMap(item => item.items ?? [])
    .filter(item => ['userMessage', 'agentMessage'].includes(item.kind))
    .slice(-5).reverse().map(item => String(item.text || '').slice(-700)).join('\n');
  return { project, thread: selected, agent: activeAgent, terms: [name, activeAgent, row?.title, recent].join('\n') };
}, text => showFeedback(text, false, false, 'voice'), () => conversationMode === 'chatgpt');
const polishDraft = byId('polish-draft');
const polishSpeechText = (text, signal, opts) => request('/api/transcribe/polish', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text, repunctuate: opts?.repunctuate, localPreview: opts?.localPreview }),
  signal: signal || AbortSignal.timeout?.(16_000)
});

const dictationToggle = byId('quick-device-dictation');
const getVoiceFocus = () => preference('voice-focus', 'standard');
const phoneBridge = window.__moraiAndroid ?? window.moraiPhoneSpeech;
const useDictation = () => phoneSpeech ? phoneSpeech.mode !== 'host'
  : Boolean(dictationToggle?.checked && phoneBridge?.dictate);
function updateVoiceButton(live = state?.connection === 'live') {
  phoneSpeech?.refreshHost?.();
  const onDevice = useDictation();
  // Earlier Android direct connections may supply their bundled voice.js.
  const early = !live && paired && machine?.id && conversationMode === 'codex' && !onDevice &&
    voice.canDraftWhileConnecting?.(state, selected, machine.capabilities);
  byId('voice').disabled = input.disabled || (!voice.localActive && !early &&
    (!live || (!onDevice && machine?.capabilities?.serverTranscription === false)));
}
function syncVoiceAvailability() {
  updateVoiceButton();
  chatgpt.refreshVoice();
}
const phoneSpeech = installPhoneSpeech({
  android: phoneBridge, preference, savePreference, getMachine: voiceMachineId,
  readRoute: () => machine?.capabilities?.voiceRoute,
  useVoice3: () => machine?.capabilities?.voice3 === true,
  canStream: () => Boolean(machine?.capabilities?.streamingTranscription),
  phoneStream: () => machine?.capabilities?.phoneStream,
  cloudProvider: () => machine?.capabilities?.speechProvider,
  cancel() { voice.cancel({ releaseMic: true }); chatgpt.cancelVoice(); },
  changed() { syncVoiceAvailability(); configuration.refreshVoice(); }
});
installOfflineDictation({ android: phoneBridge, phone: phoneSpeech, copyText, focus: getVoiceFocus });
if (!phoneSpeech && dictationToggle && phoneBridge?.dictationAvailable) {
  void phoneBridge.dictationAvailable().then(available => {
    if (!available) return;
    dictationToggle.parentElement.hidden = false;
    dictationToggle.checked = preference('device-dictation') === 'true';
    syncVoiceAvailability();
  }).catch(() => {});
  dictationToggle.addEventListener('change', async () => {
    voice.cancel({ releaseMic: true });
    if (dictationToggle.checked && !await phoneBridge.allowDictation().catch(() => false)) {
      dictationToggle.checked = false;
      showFeedback('请允许麦克风权限后再开启离线听写。', true);
    }
    savePreference('device-dictation', dictationToggle.checked);
    syncVoiceAvailability();
  });
}

const transcribeSpeech = (audio, format, signal, { live = false, refine = false } = {}) => request('/api/transcribe', {
  method: 'POST', headers: {
    'Content-Type': 'application/octet-stream',
    'X-MORAI-Audio-Format': format,
    ...(live ? { 'X-MORAI-Audio-Live': '1' } : {}),
    ...(refine ? { 'X-MORAI-Audio-Refine': '1' } : {})
  },
  body: audio, signal
});
const voiceOptions = {
  onStart: pauseTts,
  useVoice3: () => machine?.capabilities?.voice3 === true,
  getSpeechProvider: () => machine?.capabilities?.speechProvider || '',
  canStream: () => Boolean(machine?.capabilities?.streamingTranscription),
  useDictation,
  phoneSpeech,
  localScope: () => paired && selected && machine?.id && conversationMode === 'codex' &&
    JSON.stringify([voiceMachineId(), machine.id, activeAgent, selected]),
  onLocalEnd: () => updateVoiceButton(),
  getVoiceFocus,
  canCloudRefine: () => Boolean(machine?.capabilities?.cloudTranscriptionReady),
  canPreviewPolish: () => Boolean(machine?.capabilities?.localSpeechPolish),
  getDictationFormat: () => machine?.capabilities?.dictationFormat,
  speechTools,
  getTriggerMode: () => preference('voice-trigger', 'toggle'),
  getDeliveryMode: () => preference('voice-delivery', 'hybrid'),
  getLayoutMode: () => preference('voice-layout', 'single'),
  hidePolishButton: () => preference('voice-polish', 'button') === 'auto',
  isVisible: () => preferenceFlag('show-voice'),
  canAutoPolish: () => Boolean(machine?.capabilities?.speechPolish),
  polishText: polishSpeechText
};
const voice = installVoice(byId('voice'), input, (text, error, persistent) => showFeedback(text, error, persistent, 'voice'),
  transcribeSpeech, voiceOptions);

polishDraft?.addEventListener('click', async () => {
  const target = draftKey(selected);
  const raw = input.value;
  if (!raw.trim() || polishDraft.disabled) return;
  const polishLabel = polishDraft.querySelector('.polish-label');
  polishDraft.disabled = true;
  polishDraft.dataset.busy = 'true';
  if (polishLabel) polishLabel.textContent = '整理中…';
  showFeedback(machine?.capabilities?.speechPolish ? '✨ 正在根据上下文纠错与排版…' : '✨ 正在整理文字与排版…', false, true, 'voice');
  try {
    const { text, engine } = await polishSpeechText(raw);
    if (target !== draftKey(selected)) return;
    if (text && input.value === raw) {
      if (text === raw) {
        showFeedback('当前文本已较规整，无需修改。', false, false, 'voice');
      } else {
        writeSpeechRange(input, text, 0, raw.length);
        speechTools.review(0, text.length, raw);
        showFeedback(engine === 'llm' ? '✨ 已根据上下文完成纠错与排版' : '✨ 已完成文字清洗与排版', false, false, 'voice');
      }
    } else if (text) {
      showFeedback('输入框内容已手动变更，未覆盖你的编辑。', false, false, 'voice');
    }
  } catch (error) {
    showFeedback(error.message || '文字整理失败，已保留原文。', true, false, 'voice');
  } finally {
    polishDraft.dataset.busy = 'false';
    if (polishLabel) polishLabel.textContent = '整理文字';
    updateSend();
  }
});
const renderTaskPanels = installTaskPanels({
  sheet, openSheet: showSheet, commandsButton: byId('commands-trigger'),
  progressButton: byId('progress-trigger'), progressLabel: byId('progress-label'),
  readCommand: (threadId, id, signal) => request(agentBase() + '/threads/' + threadId + '/commands/' + encodeURIComponent(id), { signal })
});

function nearEnd() {
  return viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 85;
}

function scrollToEnd() {
  if (!byId('pairing-screen').hidden) return;
  viewport.scrollTop = viewport.scrollHeight;
  scrollTop = viewport.scrollTop;
  const latest = byId('latest'), chatLatest = byId('chatgpt-latest');
  if (!latest.hidden) latest.hidden = true;
  if (!chatLatest.hidden) chatLatest.hidden = true;
}

viewport.addEventListener('scroll', () => {
  const next = viewport.scrollTop;
  if (next < scrollTop && next < 240 && !searchNavigation?.busy) void loadOlderMessages();
  scrollTop = next;
  const latest = byId('latest'), pinned = nearEnd();
  if (latest.hidden !== pinned) latest.hidden = pinned;
}, { passive: true });
byId('latest').addEventListener('click', scrollToEnd);

function hasDraft() {
  return Boolean(input.value.trim() || attachments.length || references.length);
}

function rememberDraft() {
  if (!selected) return;
  const key = draftKey(selected);
  const shared = historyFeed?.sharedDraft;
  shared?.flush();
  // An untouched desktop preview belongs to the renderer. Fetch it again
  // on return instead of storing a second copy that can become stale.
  if (historyFeed?.desktopDraft?.text === input.value && !historyFeed.draftEdited &&
      !attachments.length && !references.length) return drafts.delete(key);
  if (input.value || attachments.length || references.length) drafts.set(key, {
    text: input.value, attachments, references, mirrored: shared?.matches(input.value)
  });
  else drafts.delete(key);
}

// Keep unsent text on a separate, authorized channel. Never copy an attachment,
// a native editor token or a half-composed IME value into another terminal.
function watchSharedDraft(source, id, streamId) {
  const feed = historyFeed, generation = hostGeneration, key = draftKey(id);
  const current = () => source === stream && feed === historyFeed && selected === id && generation === hostGeneration &&
    !viewOnly && activeAgent === 'codex' && conversationMode === 'codex' && desktopWindows.bound('codex');
  const endpoint = '/api/threads/' + id + '/draft';
  const exchange = body => api(endpoint, { windowClient: codexWindowClient(), stream: streamId, ...body },
    { signal: AbortSignal.timeout?.(6000) });
  const previous = feed.sharedDraft;
  const mirrored = previous ? previous.matches(input.value) : drafts.get(key)?.mirrored;
  let local = mirrored ? input.value : '';
  let latest, pending, saving, timer, retry, subscribing, composing = false;
  const matches = text => latest && pending === undefined && !saving && text === latest.text && text === local;

  function receive(next) {
    if (!current() || !Number.isSafeInteger(next?.revision) || typeof next.text !== 'string' ||
        latest && next.revision <= latest.revision) return;
    const initial = !latest;
    latest = next;
    if (next.text === input.value) {
      local = next.text;
      if (pending === local && !saving) pending = undefined;
      return;
    }
    if (pending !== undefined || saving || composing) {
      // An edit made before the initial read can safely follow an empty draft.
      // Concurrent edits are resolved by comparing the original revision.
      if (!saving && !composing && pending !== undefined && (!initial || next.text)) {
        pending = undefined;
        showFeedback('另一端也修改了草稿，已保留本机输入。');
      }
      return;
    }
    const peerPreview = feed.desktopDraft?.peer && feed.desktopDraft.text === input.value && !feed.draftEdited;
    if ((!peerPreview && (input.value !== local || feed.desktopDraft)) || posting || attachments.length || references.length ||
        voice.localActive || preparingAttachments.has(id)) return;
    if (peerPreview) delete feed.desktopDraft;
    input.value = local = next.text;
    updateSend();
    windowPresence?.sync();
  }

  async function subscribe() {
    if (!current() || subscribing || source.readyState !== EventSource.OPEN) return;
    clearTimeout(retry);
    subscribing = true;
    try {
      const before = latest;
      const snapshot = await exchange();
      // A restart or an expired draft resets the server's version to zero.
      // A newer push on this stream always wins over a delayed initial read.
      if (!current()) return;
      if (before === latest && snapshot.revision === 0 && latest?.revision) {
        latest = undefined;
        if (input.value && !feed.desktopDraft) pending = input.value;
      }
      receive(snapshot);
      void flush();
    } catch (error) {
      if (current() && ![401, 403, 404].includes(error.status)) retry = setTimeout(subscribe, 3000);
    } finally { subscribing = false; }
  }

  async function flush() {
    clearTimeout(timer);
    if (!current() || saving || composing || !latest || pending === undefined || source.readyState !== EventSource.OPEN) return;
    const text = pending, base = latest.revision;
    pending = undefined;
    saving = true;
    try {
      const result = await exchange({ text, base });
      if (!current()) return;
      if (result.conflict || result.revision < latest.revision) {
        if (result.revision > latest.revision) latest = result;
        pending = undefined;
        if (input.value !== latest.text) showFeedback('另一端也修改了草稿，已保留本机输入。');
      } else {
        latest = result;
        local = text;
      }
    } catch {
      if (!current()) return;
      if (latest.revision !== base) {
        pending = undefined;
        showFeedback('另一端也修改了草稿，已保留本机输入。');
        return;
      }
      pending ??= text;
      clearTimeout(retry);
      retry = setTimeout(subscribe, 3000);
    } finally { saving = false; }
    if (pending !== undefined) void flush();
  }

  function edit(inComposition = false) {
    if (!current()) return;
    composing = inComposition;
    clearTimeout(timer);
    if (composing) return;
    pending = input.value;
    timer = setTimeout(flush, pending ? 180 : 0);
  }
  feed.sharedDraft = {
    matches, edit, flush,
    get dirty() { return pending !== undefined || saving || composing; },
    sent(text) {
      if (pending === text || saving || latest?.text === text && local === text) edit();
    }
  };
  if (previous?.dirty || !previous && input.value && !mirrored && !feed.desktopDraft) pending = input.value;
  source.addEventListener('draft', event => receive(JSON.parse(event.data)));
  source.addEventListener('open', subscribe);
}

async function showCodexDraft(feed) {
  const key = draftKey(feed.id);
  const eligible = () => historyFeed === feed && selected === feed.id && draftKey(selected) === key &&
    conversationMode === 'codex' && activeAgent === 'codex' && desktopWindows.bound('codex') && !viewOnly &&
    state?.connection === 'live' && state.threadId === selected && !state.desktopPrompt && !state.readOnly &&
    !posting && !feed.draftEdited && !input.value && !attachments.length && !references.length &&
    !voice.localActive && !preparingAttachments.has(selected);
  if (feed.draftChecked || !eligible()) return;
  feed.draftChecked = true;
  const draft = await desktopWindows.readDraft('codex', feed.id);
  if (!eligible() || !draft) return;
  if (!draft.plain) return showFeedback('电脑草稿含附件、引用或超长内容，已保留在桌面。', false);
  feed.desktopDraft = draft;
  input.value = draft.text;
  updateSend();
}

let floatingPet = null;
let paired = false;

function sizeInput() {
  if (autoSizeInput) return;
  input.style.height = '0px';
  input.style.height = input.scrollHeight + 'px';
  floatingPet?.reposition?.();
}

function availableSuggestion() {
  const text = state?.suggestedReply;
  if (!text || conversationMode !== 'codex' || state.threadId !== selected || state.connection !== 'live' ||
      state.active || input.disabled || input.value || hasDraft() || posting || preparingAttachments.has(selected)) return;
  const key = (state.turnId ?? state.turns?.at(-1)?.id ?? '') + '\0' + text;
  if (dismissedSuggestions.get(draftKey(selected)) !== key) return { text, key };
}

function canRecommend() {
  return conversationMode === 'codex' && agentCapabilities().followUps !== false && state?.threadId === selected && state?.connection === 'live' &&
    !input.disabled && !input.value && !posting && !preparingAttachments.has(selected) &&
    state.items?.some(item => item.text && (item.kind === 'userMessage' || item.kind === 'agentMessage' && item.phase !== 'commentary'));
}

function renderDraftSuggestion() {
  const suggestion = availableSuggestion();
  generateFollowUps.hidden = !suggestion && !canRecommend();
  generateFollowUps.title = suggestion ? '按 Tab 填入：' + suggestion.text : '推荐追问';
  draftSuggestion.hidden = !suggestion;
  const text = suggestion?.text ?? '';
  if (draftSuggestionText.textContent !== text) draftSuggestionText.textContent = text;
}

function fillSuggestedReply(text) {
  input.value = text;
  historyFeed?.sharedDraft?.edit();
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
  updateSend();
}

function useDraftSuggestion() {
  const suggestion = availableSuggestion();
  if (!suggestion) return false;
  dismissedSuggestions.set(draftKey(selected), suggestion.key);
  fillSuggestedReply(suggestion.text);
  return true;
}

byId('apply-draft-suggestion').addEventListener('click', useDraftSuggestion);
byId('dismiss-draft-suggestion').addEventListener('click', () => {
  const suggestion = availableSuggestion();
  if (suggestion) dismissedSuggestions.set(draftKey(selected), suggestion.key);
  renderDraftSuggestion();
});

function openFollowUps({ path, current, fill, native, external = false }) {
  const generation = hostGeneration;
  const content = showSheet('推荐追问');
  const panel = element('div', '', 'follow-up-choices');
  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  const actions = element('div');
  content.append(panel, status, actions);
  const valid = () => generation === hostGeneration && sheet.open && panel.isConnected && current();

  function showChoices(suggestions) {
    panel.replaceChildren(...[...new Set([native, ...suggestions].filter(Boolean))].slice(0, 3).map(text => {
      const option = element('button', text, 'action-button follow-up-choice');
      option.type = 'button';
      option.addEventListener('click', () => {
        if (!valid()) {
          status.textContent = '请在原会话的输入框为空时填入。';
          return;
        }
        sheet.close();
        fill(text);
      });
      return option;
    }));
  }

  async function load(useCodex = false) {
    if (!valid()) return;
    status.textContent = '正在根据当前会话生成追问…';
    actions.replaceChildren();
    try {
      const { suggestions } = await api(path, useCodex ? { useCodex: true } : {});
      if (!valid()) return;
      if (!suggestions?.length) throw new Error('暂无可用的追问。');
      showChoices(suggestions);
      status.textContent = '';
      if (external && !useCodex) {
        status.textContent = '以上为本地建议。选择下方按钮会将最近最多 6 条对话文本交给默认 Codex 账号生成追问。';
        actions.append(sheetAction('sparkles', '用 Codex 生成', () => void load(true)));
      }
    } catch (error) {
      if (!valid()) return;
      status.textContent = error.message;
      actions.append(sheetAction('refresh', '再试一次', () => void load(useCodex)));
    }
  }

  if (native) {
    showChoices([]);
    if (canRecommend()) actions.append(sheetAction('sparkles', '生成更多追问', () => void load()));
  } else void load();
}

generateFollowUps.addEventListener('click', () => {
  const target = selected;
  const agent = activeAgent;
  const native = availableSuggestion();
  if (!native && !canRecommend()) return;
  openFollowUps({
    path: agentBase() + '/threads/' + encodeURIComponent(target) + '/follow-ups',
    external: activeClientType() !== 'codex',
    current: () => agent === activeAgent && selected === target && (canRecommend() || Boolean(availableSuggestion())),
    native: native?.text,
    fill: text => {
      if (native) dismissedSuggestions.set(draftKey(target), native.key);
      fillSuggestedReply(text);
    }
  });
});

function updateSend() {
  const draft = hasDraft();
  const live = state?.connection === 'live';
  const pendingWindow = live && usesCodexWindows() && state?.canSend === false && !state?.active &&
    !state.desktopPrompt && !state.questions?.length && !state.approvals?.length && !state.desktopSwitch && !state.windowClosed;
  const connecting = Boolean(selected && (!live || pendingWindow) && !state?.readOnly);
  const active = live && state.active && Boolean(state.turnId);
  const interrupt = active && !draft;
  const showSpinner = connecting && !draft;
  const label = interrupt ? '停止生成' : showSpinner ? `正在连接 ${agentLabel()}` : active ? '追加指令' : connecting ? '加入发送队列' : '发送';
  if (showSpinner) {
    if (send.dataset.connecting !== 'true') {
      send.replaceChildren(element('span', '', 'composer-spinner'));
      send.dataset.connecting = 'true';
      send.dataset.interrupt = 'false';
    }
  } else {
    if (send.dataset.connecting === 'true' || send.dataset.interrupt !== String(interrupt)) {
      send.replaceChildren(icon(interrupt ? 'stop' : 'arrow-up'));
    }
    send.dataset.connecting = 'false';
    send.dataset.interrupt = interrupt;
  }
  if (polishDraft) {
    const busy = polishDraft.dataset.busy === 'true';
    const hasText = Boolean(input.value.trim());
    polishDraft.disabled = busy || input.disabled || !hasText;
  }
  send.disabled = posting || preparingAttachments.has(selected) || Boolean(state?.readOnly || state?.desktopPrompt) ||
    (live ? (!interrupt && (!draft || state?.canSend === false && !pendingWindow)) : !draft);
  byId('add-trigger').disabled = Boolean(state?.readOnly) || (live && state?.canSend === false) || posting || preparingAttachments.has(selected);
  send.setAttribute('aria-label', label);
  send.title = posting ? '正在发送' : label;
  sizeInput();
  renderDraftSuggestion();
}

let dismissSheetContent;
let sheetParent;
let sheetFromMenu = false;
let menuClick = false;
byId('settings-menu').addEventListener('click', () => {
  menuClick = true;
  setTimeout(() => { menuClick = false; }, 0);
}, true);
const openTtsList = ttsPlayer.playlist && installTtsControls({
  player: ttsPlayer,
  claim: () => claimTtsClient(true),
  locate: locateSpeech,
  openList: render => {
    const content = showSheet('朗读列表');
    dismissSheetContent = render(content);
  }
});
function dismissSheet() {
  const dismiss = dismissSheetContent;
  dismissSheetContent = undefined;
  dismiss?.();
}

let sheetRevision = 0, prioritizeSheetUntil = 0, pendingTranscript, lastClick;
document.addEventListener('click', event => {
  const at = lastClick = event.timeStamp;
  // A later, automatic dialog should not be attributed to an earlier tap.
  setTimeout(() => { if (lastClick === at) lastClick = undefined; }, 0);
}, true);
document.addEventListener('pointerdown', event => {
  if (event.target.closest?.('.topbar button, .quick-tools-row button, [aria-haspopup="dialog"]')) {
    prioritizeSheetUntil = performance.now() + 150;
  }
}, { capture: true, passive: true });
function drawLatest(feed, next) {
  // State, questions and approvals always stay live. Only coalesce painting
  // the underlying transcript during a tap, never across conversations.
  // Continue processing live approvals and receipts while a modal is open,
  // but give the visible controls priority over a long streaming transcript.
  const now = performance.now();
  if (sheet.open && feed?.previous && next.active && next.items?.length > 96 && !feed.search && !searchNavigation) {
    feed.nextPaint ??= now + 240;
  }
  const until = Math.max(prioritizeSheetUntil, feed?.nextPaint || 0);
  if (now >= until || !feed?.previous || feed.search || !next.active) {
    if (feed) feed.nextPaint = undefined;
    clearTimeout(pendingTranscript);
    drawHistory(next, { allowAutoSpeak: true });
    return;
  }
  clearTimeout(pendingTranscript);
  pendingTranscript = setTimeout(() => {
    if (historyFeed !== feed || state !== next) return;
    feed.nextPaint = undefined;
    const stick = !feed.search && !searchNavigation && nearEnd();
    drawHistory(next, { allowAutoSpeak: true });
    if (stick) scrollToEnd();
  }, Math.max(1, until - performance.now()));
}
async function loadSheetTool(load, name, options) {
  const revision = sheetRevision, generation = hostGeneration;
  const current = () => sheet.open && sheetRevision === revision && generation === hostGeneration;
  const note = element('p', '正在加载…', 'subtext');
  options.content.append(note);
  try {
    const module = await load();
    if (!current()) return;
    note.remove();
    module[name](options);
  } catch (error) {
    if (current()) options.content.replaceChildren(element('p', localizeError(error, '加载失败，请重新打开。'), 'subtext'));
  }
}
function openWebTerminalSheet(options) {
  const content = showSheet('工作区终端');
  return loadSheetTool(() => import('./web-terminal.js?v=pty-1'), 'openWebTerminalSheet', { ...options, content, showSheet: () => content });
}
const loadCopyTools = () => import('./workspace-copy.js?v=search-history-1');
function openWorkspaceCopy(options) { return loadSheetTool(loadCopyTools, 'openWorkspaceCopy', options); }
function openWorkspaceSync(options) { return loadSheetTool(loadCopyTools, 'openWorkspaceSync', options); }
async function retryWorkspaceCopy(options) {
  const generation = hostGeneration;
  const tools = await loadCopyTools();
  if (generation === hostGeneration) return tools.retryWorkspaceCopy(options);
}
function openProcessManager(options) {
  return loadSheetTool(() => import('./process-manager.js?v=force-restart-1'), 'openProcessManager', options);
}
function showRemoteControl(options) {
  return loadSheetTool(() => import('./remote-control.js'), 'showRemoteControl', options);
}
function showSheet(title, picker = false, parent) {
  sheetRevision++;
  const revision = sheetRevision, clicked = lastClick, context = journalContext();
  sheet.dataset.opening = '';
  requestAnimationFrame(() => { if (revision === sheetRevision) delete sheet.dataset.opening; });
  if (clicked && performance.now() - clicked < 3000) requestAnimationFrame(() => {
    if (revision === sheetRevision && sheet.open && !document.hidden) {
      const ms = performance.now() - clicked;
      usageSummary.painted(ms);
      if (ms >= 100) {
        const action = new Map([['电脑','machines'], ['消息中心','inbox'], ['对话日志','diagnostics'], ['会话工具','tools']]).get(title);
        journal.note('slow', { ms, action, context });
      }
    }
  });
  prioritizeSheetUntil = performance.now() + 70;
  if (!sheet.open) sheetFromMenu = menuClick;
  sheetParent = parent;
  dismissSheet();
  referenceSuggestions.close();
  byId('sheet-title').textContent = title;
  sheet.classList.toggle('thread-picker', picker);
  sheetContent.replaceChildren();
  if (!sheet.open) sheet.showModal();
  return sheetContent;
}
byId('sheet-close').addEventListener('click', () => sheet.close());
sheet.addEventListener('click', event => { if (event.target === sheet) sheet.close(); });
sheet.addEventListener('close', () => {
  if (sheet.open) return;
  sheetParent = undefined;
  sheetFromMenu = false;
  dismissSheet();
  prioritizeSheetUntil = 0;
  if (historyFeed?.nextPaint && state) {
    historyFeed.nextPaint = undefined;
    drawLatest(historyFeed, state);
  }
});

// Android's gesture and hardware key go through the same path. Let the top
// layer unwind its own state before considering the page underneath.
window.__moraiHandleBack = () => {
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => {});
    return true;
  }
  const dialog = document.activeElement?.closest('dialog[open]') || [...document.querySelectorAll('dialog[open]')].at(-1);
  if (dialog) {
    if (dialog === sheet) {
      const toggle = sheet.querySelector('[aria-controls="create-workspace-choices"][aria-expanded="true"], [aria-controls="computer-folder-picker"][aria-expanded="true"]');
      if (toggle) { toggle.click(); return true; }
      const nested = sheet.querySelector('[data-back-handler]');
      if (nested && !nested.dispatchEvent(new Event('morai-back', { cancelable: true }))) return true;
      const back = [...sheet.querySelectorAll('[data-back-button]')].find(button => button.getClientRects().length);
      if (back) { back.click(); return true; }
      if (sheetParent) { sheetParent(); return true; }
    }
    // Dispatch cancel on older Android WebViews too. A preview drawer can
    // consume this event and return to its file list without closing the sheet.
    if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) {
      dialog.close();
      if (dialog === sheet && sheetFromMenu && configPage.hidden && byId('settings-menu').hidden) byId('settings-trigger').click();
    }
    return true;
  }
  if (!byId('settings-menu').hidden) { closeSettingsMenu(); return true; }
  const relayToggle = document.querySelector('.morai-relay-pill[aria-expanded="true"]');
  if (relayToggle) { relayToggle.click(); return true; }
  if (!configPage.hidden) {
    const nav = byId('config-nav-toggle');
    if (nav.getAttribute('aria-expanded') === 'true') nav.click();
    else if (byId('config-mcp-form').getClientRects().length) byId('config-mcp-form-cancel').click();
    else byId('config-back').click();
    return true;
  }
  if (!byId('reference-popover').hidden) { referenceSuggestions.close(); return true; }
  if (!byId('permission-popover').hidden) { closePermissionPopover(); return true; }
  if (searchNavigation || historyFeed?.search?.session) { clearSearchJump(); return true; }
  if (byId('relay-host-auth-box').getClientRects().length) { byId('relay-host-auth-cancel').click(); return true; }
  if (byId('relay-tab-scan').getClientRects().length) { byId('relay-account-tab').click(); return true; }
  return false;
};

function sheetAction(glyph, label, activate) {
  const button = element('button', '', 'sheet-action');
  button.type = 'button';
  button.append(icon(glyph), element('span', label));
  button.addEventListener('click', activate);
  return button;
}

// Keep frequently used controls reachable without horizontal scrolling.
const toolsBar = byId('quick-tools');
const moreTools = byId('more-tools');
function measureTools() {
  const row = toolsBar.parentElement;
  const gap = parseFloat(getComputedStyle(row).gap) || 0;
  const poolWidth = byId('pool-trigger').offsetWidth;
  const width = row.clientWidth - (poolWidth ? poolWidth + gap : 0);
  const widths = [...toolsBar.children].map(tool => tool.offsetWidth).filter(Boolean);
  const total = widths.reduce((sum, size) => sum + size + gap, -gap);
  moreTools.hidden = !widths.length || total <= width + 1;
  let visible = 0;
  if (!moreTools.hidden) {
    moreTools.style.flexGrow = '0';
    const space = width - moreTools.offsetWidth - gap;
    moreTools.style.flexGrow = '';
    for (const size of widths) {
      const next = visible ? visible + gap + size : size;
      if (next > space) break;
      visible = next;
    }
  }
  // Leave a complete last chip at rest. The entire strip is still scrollable.
  toolsBar.style.maxWidth = visible >= 125 ? Math.ceil(visible + widths.length / 2) + 'px' : '';
}
let toolsFrame;
function scheduleTools() {
  cancelAnimationFrame(toolsFrame);
  toolsFrame = requestAnimationFrame(measureTools);
}
const toolsResize = new ResizeObserver(scheduleTools);
for (const item of [toolsBar.parentElement, byId('pool-trigger'), ...toolsBar.children]) toolsResize.observe(item);
moreTools.onclick = () => {
  const key = draftKey(selected);
  const content = showSheet('会话工具');
  for (const tool of toolsBar.querySelectorAll('button:not([hidden])')) {
    const action = sheetAction(tool.querySelector('[data-icon]')?.dataset.icon || 'chevron-right', tool.textContent.trim(), () => {
      if (key !== draftKey(selected) || tool.hidden || tool.disabled) return sheet.close();
      tool.click();
      if (action.isConnected) sheet.close();
    });
    action.disabled = tool.disabled;
    content.append(action);
  }
};

function openRemote(threadId = selected, originalWindow = false) {
  if (!agentCapabilities().remoteControl) return void openCapabilities();
  const label = agentLabel();
  showRemoteControl({ content: showSheet(`${label} 远程画面`), sheet, threadId,
    controlBase: agentBase() + '/control/', agentLabel: label,
    nativeCaptureAvailable: activeAgent === 'codex' && (machine?.capabilities?.nativeRemoteCapture ?? machine?.platform === 'win32'),
    showFrameRate: remoteFrameRate.checked,
    buttonTransparency: Number(preference('remote-button-transparency', '25')),
    saveButtonTransparency: value => savePreference('remote-button-transparency', String(value)),
    preferredFps: Number(preference('remote-fps', '60')), saveFps: rate => savePreference('remote-fps', String(rate)),
    preferredMode: preference('remote-mode', preference('remote-fps', '') ? 'video' : 'auto'),
    saveMode: mode => savePreference('remote-mode', mode),
    preferredOffscreen: !originalWindow && preference('remote-offscreen') === 'on',
    saveOffscreen: value => savePreference('remote-offscreen', value ? 'on' : 'off'),
    swipeSettings: {
      amplitude: Number(preference('remote-swipe-amplitude')),
      inertia: Number(preference('remote-swipe-inertia'))
    },
    saveSwipeSetting: (name, strength) => savePreference('remote-swipe-' + name, String(strength)),
    openSettings: () => byId('settings-trigger').click(), async openThread(id, earlier) {
      await loadThreads();
      if (!threads.some(row => row.id === id)) throw new Error('这条会话还没有同步到列表，可以稍后再试。');
      if (id !== selected) select(id);
      sheet.close();
      if (earlier && historyFeed?.id === id) {
        historyFeed.revealOlder = true;
        revealOlderMessages(historyFeed);
      }
    } });
}

function showMcpStatus({ servers, message }) {
  const content = showSheet('MCP 服务器状态');
  if (!servers.length) {
    content.append(element('p', message || '没有配置 MCP 服务器。', 'subtext'));
    return;
  }
  const list = element('ul', '', 'mcp-servers');
  for (const { name, status, auth } of servers) {
    const row = element('li');
    row.append(element('strong', name));
    const detail = [status, auth].filter(Boolean).join(' · ');
    if (detail) row.append(element('small', detail, 'subtext'));
    list.append(row);
  }
  content.append(list);
}

const sessionMcpBanner = byId('session-mcp-banner');
const sessionMcpTitle = byId('session-mcp-title');
const sessionMcpChips = byId('session-mcp-chips');
const sessionMcpBody = byId('session-mcp-body');
const mcpTrigger = byId('mcp-trigger');
const mcpLabel = byId('mcp-label');
let lastSessionMcpSignature = '';

function buildSessionMcpDetails(container, servers, source, { inSheet = false } = {}) {
  container.replaceChildren();
  const isKimi = activeClientType() === 'kimi';
  const noteText = source === 'session'
    ? '以下为本次会话实际初始化并加载的 MCP 服务器与工具数量：'
    : source === 'configured'
      ? '以下是当前项目和全局配置中的 MCP。会话返回工具发现结果后，这里会显示实际加载状态。'
      : `以下为当前 ${agentLabel()} 客户端配置的 MCP 服务器状态：`;
  container.append(element('p', noteText, 'subtext'));
  if (!servers.length) {
    container.append(element('p', isKimi
      ? '当前会话未加载任何 MCP 服务器。你可以前往「MCP 统一管理」添加或一键同步到 Kimi Code。'
      : '当前尚未配置 MCP 服务器。', 'subtext'));
  } else {
    const list = element('ul', '', 'session-mcp-list');
    for (const server of servers) {
      const item = element('li', '', 'session-mcp-item');
      item.dataset.status = server.status || 'configured';
      const head = element('div', '', 'session-mcp-item-head');
      const statusText = server.status === 'loaded'
        ? (server.toolCount > 0 ? `已加载 · ${server.toolCount} 个工具` : '已加载')
        : server.status === 'failed'
          ? '加载失败'
          : server.status === 'disabled'
            ? '已停用'
            : '已配置（待加载）';
      const badge = element('span', statusText, 'session-mcp-badge');
      badge.dataset.status = server.status || 'configured';
      head.append(element('strong', server.name + (server.project ? ' · 项目' : '')), badge);
      item.append(head);
      if (server.error) {
        item.append(element('p', server.error, 'session-mcp-error'));
      } else if (Array.isArray(server.tools) && server.tools.length) {
        const previewTools = server.tools.slice(0, inSheet ? 24 : 10).join('、');
        const suffix = server.tools.length > (inSheet ? 24 : 10) ? ` 等 ${server.toolCount || server.tools.length} 项` : '';
        item.append(element('small', `工具：${previewTools}${suffix}`, 'subtext'));
      }
      list.append(item);
    }
    container.append(list);
  }
  const footer = element('div', '', 'session-mcp-footer');
  const manageBtn = element('button', '打开 MCP 统一管理', 'action-button');
  manageBtn.type = 'button';
  manageBtn.addEventListener('click', () => {
    if (sheet.open) sheet.close();
    openFullConfiguration('#config-mcp');
  });
  footer.append(manageBtn);
  container.append(footer);
}

function renderSessionMcp(next) {
  if (!sessionMcpBanner || !mcpTrigger) return;
  const showing = conversationMode === 'codex' && Boolean(selected) && ['live', 'history'].includes(next?.connection);
  const rawServers = Array.isArray(next?.mcpServers) ? next.mcpServers : null;
  const isKimi = activeClientType() === 'kimi';
  if (!showing || (!rawServers && !isKimi)) {
    sessionMcpBanner.hidden = true;
    mcpTrigger.hidden = true;
    lastSessionMcpSignature = '';
    return;
  }
  const servers = rawServers ?? [];
  const source = next?.mcpSource || 'configured';
  const loaded = servers.filter(s => s.status === 'loaded');
  const failed = servers.filter(s => s.status === 'failed');
  const configured = servers.filter(s => s.status === 'configured');
  const activeList = source === 'session' ? loaded : [...loaded, ...configured];

  const signature = JSON.stringify({ agent: activeAgent, id: selected, source, servers });
  if (signature === lastSessionMcpSignature) return;
  lastSessionMcpSignature = signature;

  // Compact chip above composer so MCP status is always 1 tap away even in long threads.
  mcpTrigger.hidden = !servers.length && !isKimi;
  mcpTrigger.dataset.state = failed.length ? 'warn' : activeList.length ? 'ok' : 'empty';
  if (source === 'session') {
    mcpLabel.textContent = failed.length
      ? `MCP ${loaded.length} · ${failed.length} 失败`
      : loaded.length ? `MCP ${loaded.length}` : 'MCP 未加载';
  } else if (source === 'configured') {
    mcpLabel.textContent = configured.length ? `MCP ${configured.length}（待加载）` : 'MCP 未配置';
  } else {
    mcpLabel.textContent = activeList.length ? `MCP ${activeList.length}` : 'MCP 未启用';
  }

  // The toolbar already has the setup entry. Empty configuration needs no warning.
  sessionMcpBanner.hidden = !servers.length;
  sessionMcpBanner.dataset.state = failed.length ? 'warn' : activeList.length ? 'ok' : 'empty';
  if (source === 'session') {
    sessionMcpTitle.textContent = failed.length
      ? `本会话已加载 ${loaded.length} 个 MCP · ${failed.length} 个失败`
      : loaded.length ? `本会话已加载 ${loaded.length} 个 MCP` : '本会话未加载 MCP';
  } else if (source === 'configured') {
    sessionMcpTitle.textContent = configured.length
      ? `已配置 ${configured.length} 个 MCP（首轮对话时加载）`
      : '未配置 MCP（点击查看或统一添加）';
  } else {
    sessionMcpTitle.textContent = activeList.length
      ? `${agentLabel()} 已启用 ${activeList.length} 个 MCP`
      : `${agentLabel()} 暂未启用 MCP`;
  }

  sessionMcpChips.replaceChildren();
  const visibleServers = servers.filter(s => s.status !== 'disabled');
  for (const server of visibleServers.slice(0, 6)) {
    const chip = element('span', '', 'session-mcp-pill');
    chip.dataset.status = server.status || 'configured';
    chip.textContent = server.status === 'failed'
      ? `${server.name} · 失败`
      : server.toolCount > 0 ? `${server.name} (${server.toolCount})` : server.name;
    sessionMcpChips.append(chip);
  }
  if (visibleServers.length > 6) {
    sessionMcpChips.append(element('span', `+${visibleServers.length - 6}`, 'session-mcp-pill more'));
  }
  buildSessionMcpDetails(sessionMcpBody, servers, source, { inSheet: false });
}

mcpTrigger?.addEventListener('click', () => {
  const servers = Array.isArray(state?.mcpServers) ? state.mcpServers : [];
  const source = state?.mcpSource || 'configured';
  const content = showSheet('当前会话 MCP 状态');
  buildSessionMcpDetails(content, servers, source, { inSheet: true });
});

const filesTrigger = byId('files-trigger');
const searchTrigger = byId('search-trigger');
const terminalTrigger = byId('terminal-trigger');
const subagentsTrigger = byId('subagents-trigger');
const subagentsLabel = byId('subagents-label');
const overviewTrigger = byId('overview-trigger');

function currentLoadedRows() {
  const feed = historyFeed;
  if (!feed) return [];
  const current = state ? historyRows(state) : new Map();
  return [...new Map([...feed.older, ...feed.recent, ...current]).values()];
}

function showConversationShareCard(options) {
  const generation = hostGeneration;
  dismissSheetContent = openShareCardSheet({
    showSheet, api, current: () => generation === hostGeneration,
    dark: document.documentElement.dataset.theme === 'dark',
    ...options
  });
}

function manageShareLinks() {
  const generation = hostGeneration;
  shareLinks.openShareLinks({ api, machineName: machine?.name, current: () => generation === hostGeneration });
}

function openThreadHandoff({ threadId, text, path, partial }) {
  const fromChatgpt = conversationMode === 'chatgpt';
  if (!threadId || threadId !== (fromChatgpt ? chatgpt.id : selected)) return;
  openConversationHandoff({
    threadId, text, path, partial, sourceAgent: fromChatgpt ? 'chatgpt' : activeAgent,
    title: fromChatgpt ? chatgpt.title() : state?.title || threads.find(row => row.id === threadId)?.title
  });
}

function openConversationHandoff({ threadId, text, path, partial, sourceAgent, title, parent }) {
  if (!machine?.id || threadTrigger.disabled) return;
  const machineId = machine.id;
  const url = new URL('/', location.origin);
  if (sourceAgent === 'chatgpt') {
    url.searchParams.set('mode', 'chatgpt');
    url.searchParams.set('chat', threadId);
  } else {
    if (sourceAgent !== 'codex') url.searchParams.set('agent', sourceAgent);
    url.searchParams.set('thread', threadId);
  }
  const relayHost = window.__moraiRelay?.getStatus?.().hostId;
  if (relayHost) url.searchParams.set('relayHost', relayHost);
  const agents = visibleClients();
  const targets = agents.filter(entry => entry.id !== sourceAgent);
  dismissSheetContent = openHandoffSheet({
    showSheet: title => showSheet(title, false, parent),
    source: { text, path, partial, url: url.href, title },
    targets,
    async listThreads(agentId, signal) {
      const result = await request(agentBase(agentId) + '/threads', { signal });
      if (result.machine?.id && result.machine.id !== machineId) throw new Error('当前电脑已切换，请重新打开交接。');
      const target = result.machine?.agents?.find(entry => entry.id === agentId);
      if (target?.capabilities?.sendMessages === false) throw new Error('目标助手当前为只读，连接后可重试。');
      return result.threads;
    },
    enqueue(target, message, files) {
      if (machine?.id !== machineId || threadTrigger.disabled) throw new Error('当前电脑已切换，请重新打开交接。');
      return sendQueue.enqueue(target.threadId, message, files, [], { agent: target.agentId, delivery: 'queue' });
    },
    async onQueued(target, id) {
      sheet.close();
      await switchAgent(target.agentId, target.threadId);
      if (activeAgent === target.agentId && selected === target.threadId) {
        showFeedback('交接已加入发送队列，目标会话接通后自动发送。', false, false, 'send:' + id);
      }
    }
  });
}

async function openThreadMenuHandoff(row, back, parent) {
  const threadId = row.id;
  const sourceAgent = activeAgent;
  const machineId = machine?.id;
  const label = agentLabel();
  const base = agentBase();
  const content = showSheet('交给另一个助手', false, parent);
  const status = element('p', '正在读取对话…', 'subtext');
  status.setAttribute('role', 'status');
  content.append(status, sheetAction('chevron-down', '返回列表', back));
  const controller = new AbortController();
  dismissSheetContent = () => controller.abort();

  try {
    let rows = selected === threadId && historyFeed?.id === threadId ? currentLoadedRows() : [];
    let cursor = rows.length ? historyFeed.cursor : undefined;
    const included = new Set();
    const seenCursors = new Set();
    const excerpt = [];
    let partial = false;
    let bytes = 0;
    while (!controller.signal.aborted) {
      let limited = false;
      for (const entry of rows.toReversed()) {
        if (entry.turn.queued || included.has(entry.turn.id)) continue;
        included.add(entry.turn.id);
        const items = entry.items.filter(item => ['userMessage', 'agentMessage'].includes(item.kind) && item.text);
        if (!items.length) continue;
        const weight = new Blob(items.map(item => item.text)).size + items.length * 160;
        if (bytes + weight > maxDocumentBytes - 65_536) {
          limited = partial = true;
          break;
        }
        bytes += weight;
        partial ||= items.some(item => item.textLength > item.text.length);
        excerpt.push({ ...entry, items });
      }
      if (limited || cursor === null) break;
      if (seenCursors.has(cursor)) throw new Error('历史分页未前进，请重试。');
      seenCursors.add(cursor);
      const page = await requestHistoryPage(base, threadId, cursor, controller.signal);
      rows = [...historyRows(page).values()];
      cursor = page.historyCursor ?? null;
    }
    if (controller.signal.aborted || machine?.id !== machineId) return;
    if (!excerpt.length) throw new Error('这条对话暂无可交接的消息。');
    openConversationHandoff({
      threadId, sourceAgent, title: row.title, partial, parent,
      text: buildThreadMarkdown({ title: row.title, agentLabel: label, workspace: row.workspace, rows: excerpt.reverse() })
    });
  } catch (error) {
    if (!controller.signal.aborted) {
      status.textContent = localizeError(error, '读取对话失败，请重试。');
      content.append(sheetAction('refresh', '重试', () => void openThreadMenuHandoff(row, back, parent)));
    }
  }
}

async function shareConversation(link, threadId = selected) {
  if (!threadId) return;
  const base = agentBase();
  let rows = selected === threadId && historyFeed?.id === threadId ? currentLoadedRows() : [];
  let cursor = historyFeed?.cursor;
  if (!rows.length) {
    const status = element('p', '正在读取对话…', 'subtext');
    showSheet('分享会话链接').append(status);
    const abort = new AbortController();
    dismissSheetContent = () => abort.abort();
    try {
      const page = await requestHistoryPage(base, threadId, undefined, abort.signal);
      if (abort.signal.aborted) return;
      rows = [...historyRows(page).values()];
      cursor = page.historyCursor;
    } catch (error) {
      status.textContent = localizeError(error, '读取分享内容失败。');
      return;
    }
  }
  const seenTurns = new Set(rows.map(row => row.turn.id));
  showConversationShareCard({
    title: (selected === threadId && state?.title) || threads.find(row => row.id === threadId)?.title || 'MORAI 对话分享',
    agentLabel: agentLabel(),
    model: state?.model || '',
    rows, link, cursor,
    async loadOlder(cursor) {
      const page = await requestHistoryPage(base, threadId, cursor);
      const rows = [];
      for (const [id, row] of historyRows(page)) {
        if (seenTurns.has(id)) continue;
        seenTurns.add(id);
        rows.push(row);
      }
      return { rows, cursor: page.historyCursor };
    },
    readText: (id, offset) => request(itemUrl(threadId, id, { offset }, base), {
      signal: AbortSignal.timeout?.(20_000)
    })
  });
}

function openOverviewSheet() {
  if (!selected) return;
  const content = showSheet('对话详情总览');
  const threadInfo = threads.find(row => row.id === selected);
  const rows = currentLoadedRows();
  const userMsgs = rows.flatMap(r => r.items.filter(i => i.kind === 'userMessage' && i.text));
  const agentMsgs = rows.flatMap(r => r.items.filter(i => i.kind === 'agentMessage' && i.text));
  const fileSet = new Set();
  for (const r of rows) {
    for (const it of r.items) {
      if (it.kind === 'fileChange') for (const c of it.changes || []) if (c.path) fileSet.add(c.path);
    }
  }
  const mcpCount = (state?.mcpServers || []).filter(s => s.status === 'loaded' || s.status === 'configured').length;
  const subCount = Number(state?.subagentCount) || 0;

  const stats = element('div', '', 'overview-stats');
  for (const [k, v] of [
    ['客户端', agentLabel()],
    ['模型', state?.model || '默认'],
    ['当前已加载轮次', `${rows.length} 轮（${userMsgs.length} 问 / ${agentMsgs.length} 答）`],
    ['涉及改动文件', `${fileSet.size} 个`],
    ['MCP 服务器', `${mcpCount} 个`],
    ['子代理', `${subCount} 个`],
    ['工作区', threadInfo?.cwd || threadInfo?.workspace || '无']
  ]) {
    const cell = element('div', '', 'overview-stat');
    cell.append(element('small', k), element('strong', v));
    stats.append(cell);
  }
  content.append(stats);

  const actions = element('div', '', 'overview-actions');
  actions.append(
    sheetAction('folder', '工作区与产出文件', () => browseWorkspace(fileSet.size ? 'artifacts' : 'browse')),
    sheetAction('terminal', '打开工作区终端', () => openWebTerminalSheet({ showSheet, agentId: activeAgent, threadId: selected, onDismiss: fn => { dismissSheetContent = fn; } })),
    sheetAction('sparkles', subCount ? `查看子代理（${subCount}）` : '查看子代理', () => openSubagentsSheet({ showSheet, api, agentBase, threadId: selected })),
    sheetAction('file', '导出 Markdown 对话记录', () => {
      const md = buildThreadMarkdown({
        title: state?.title || threadInfo?.title,
        agentLabel: agentLabel(),
        model: state?.model,
        workspace: threadInfo?.cwd || threadInfo?.workspace,
        rows
      });
      downloadMarkdownFile(state?.title || threadInfo?.title || 'morai-chat', md);
      showFeedback('已导出 Markdown 文件');
    }),
    sheetAction('link', '分享会话链接', () => shareConversation(true)),
    sheetAction('image', '生成分享长图', () => shareConversation(false)),
    sheetAction('copy', '管理分享链接', manageShareLinks)
  );
  content.append(actions);
}

filesTrigger?.addEventListener('click', () => {
  if (!selected) return;
  browseWorkspace('browse');
});
terminalTrigger?.addEventListener('click', () => {
  if (!selected) return;
  openWebTerminalSheet({ showSheet, agentId: activeAgent, threadId: selected, onDismiss: fn => { dismissSheetContent = fn; } });
});
subagentsTrigger?.addEventListener('click', () => {
  if (!selected) return;
  openSubagentsSheet({ showSheet, api, agentBase, threadId: selected });
});
overviewTrigger?.addEventListener('click', () => openOverviewSheet());
searchTrigger?.addEventListener('click', () => openSearchPage(newSearch('', 'thread')));

function renderExtraQuickTools(next) {
  const showing = conversationMode === 'codex' && Boolean(selected) && ['live', 'history'].includes(next?.connection);
  if (filesTrigger) filesTrigger.hidden = !showing;
  if (searchTrigger) searchTrigger.hidden = !showing;
  if (terminalTrigger) terminalTrigger.hidden = !showing;
  if (overviewTrigger) overviewTrigger.hidden = !showing;
  const subCount = Number(next?.subagentCount) || 0;
  if (subagentsTrigger) {
    subagentsTrigger.hidden = !showing || subCount === 0;
    if (subagentsLabel) subagentsLabel.textContent = subCount ? `子代理 ${subCount}` : '子代理';
  }
}

const notificationsEnabled = () => preference('notify-browser', 'false') === 'true';
const taskAlertMonitor = createTaskAlertMonitor({
  soundEnabled: () => preference('notify-sound', 'true') !== 'false',
  systemEnabled: event => notificationsEnabled() && (event === 'error' || !conversationActivity?.handlesNativeAlerts()),
  onAlert: () => conversationActivity?.check()
});

let customPets = [];
function restoreLocalPet() {
  if (!window.__moraiAndroid) return;
  try {
    const pet = JSON.parse(preference('android-live2d', 'null'));
    if (pet?.kind === 'live2d' && pet.id === savedPetSkin()) {
      customPets = [pet];
      floatingPet.setCustomPets(customPets);
    }
  } catch {}
}

function rememberLocalPet(skin) {
  if (!window.__moraiAndroid) return;
  const pet = customPets.find(item => item.id === skin && item.kind === 'live2d');
  if (pet) savePreference('android-live2d', JSON.stringify(pet));
}

function updateStudioPets(list) {
  cancelPetRequest();
  customPets = Array.isArray(list) ? list : [];
  floatingPet.setCustomPets(customPets);
  rememberLocalPet(floatingPet.getSkin());
}

let loadedPetHost;
let petRevision;
let petRequest = 0;
let petRetryTimer;
let petListUnavailable = false;
function cancelPetRequest() {
  clearTimeout(petRetryTimer);
  petListUnavailable = false;
  petRequest++;
}

function recoverPet() {
  if (!paired || document.hidden) return;
  if (petListUnavailable) void loadCustomPets();
  else floatingPet.retryFailedModel?.();
}

async function loadCustomPets(attempt = 0) {
  cancelPetRequest();
  const request = petRequest;
  let res;
  try {
    res = await api('/api/pets', undefined, { signal: AbortSignal.timeout?.(20000) });
    if (!Array.isArray(res?.pets)) throw new Error('桌宠列表未就绪');
  } catch (error) {
    if (request !== petRequest || !paired || [401, 403, 404].includes(error.status)) return;
    petListUnavailable = true;
    if (attempt < 2) petRetryTimer = setTimeout(() => {
      if (request === petRequest && paired) void loadCustomPets(attempt + 1);
    }, attempt ? 3000 : 800);
    return;
  }
  if (request !== petRequest) return;
  loadedPetHost = machine?.id;
  const skin = floatingPet.getSkin();
  const local = window.__moraiAndroid && customPets.find(item => item.id === skin && item.kind === 'live2d');
  customPets = res.pets;
  if (local && !customPets.some(item => item.id === skin)) customPets.unshift(local);
  rememberLocalPet(skin);
  floatingPet.setCustomPets(customPets);
}

function savedPetBehavior() {
  try {
    const raw = preference('pet-behavior', '');
    return normalizePetBehavior(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizePetBehavior(null);
  }
}

function savePetBehavior(next) {
  const clean = normalizePetBehavior(next);
  savePreference('pet-behavior', JSON.stringify(clean));
  return clean;
}

function changePetSize(size) {
  if (isSettingLocked('pet-size')) return;
  savePreference('pet-size', floatingPet.setSize(size));
  syncQuickControls();
}

function changePetOpacity(opacity) {
  if (isSettingLocked('pet-opacity')) return;
  savePreference('pet-opacity', floatingPet.setOpacity(opacity));
  syncQuickControls();
}

async function petEditor() {
  const generation = hostGeneration;
  try {
    const editor = await import('./pet-studio.js');
    if (generation === hostGeneration && !isFollowingSetting('pet-skin')) return editor;
  } catch { showFeedback('未能加载桌宠编辑器，请检查连接后重试。', true); }
}

async function openPetBehaviorPanel() {
  if (isFollowingSetting('pet-skin')) return showFeedback('已经随主机更新');
  (await petEditor())?.openPetBehaviorSheet({
    showSheet,
    currentSize: floatingPet.getSize(),
    currentOpacity: floatingPet.getOpacity(),
    currentBehavior: floatingPet.getBehavior(),
    onSizeChange: changePetSize,
    onOpacityChange: changePetOpacity,
    onBehaviorChange: (next, opts) => {
      const applied = floatingPet.setBehavior(next, { notify: false, ...(opts || {}) });
      savePetBehavior(applied);
    }
  });
}

async function openLive2dPanel(pet, initialTab = 'expr') {
  if (isFollowingSetting('pet-skin')) return showFeedback('已经随主机更新');
  const latest = customPets.find(p => p.id === pet?.id) || pet;
  if (!latest || latest.kind !== 'live2d') return;
  (await petEditor())?.openLive2dControlSheet({
    showSheet,
    api,
    pet: latest,
    initialTab,
    currentSize: floatingPet.getSize(),
    currentOpacity: floatingPet.getOpacity(),
    currentBehavior: floatingPet.getBehavior(),
    runtimeCatalog: floatingPet.getSkin() === latest.id ? floatingPet.getLive2dRuntimeCatalog() : null,
    liveState: floatingPet.getSkin() === latest.id ? floatingPet.getLive2dLiveState() : null,
    onPetsUpdated: updateStudioPets,
    onSelectSkin: skin => {
      if (!isSettingLocked('pet-skin') && floatingPet.getSkin() !== skin) {
        savePreference('pet-skin', skin);
        floatingPet.setSkin(skin);
        renderSettingsMenu();
      }
    },
    onSizeChange: changePetSize,
    onOpacityChange: changePetOpacity,
    onBehaviorChange: (next, opts) => {
      const applied = floatingPet.setBehavior(next, { notify: false, ...(opts || {}) });
      savePetBehavior(applied);
    },
    onTriggerExpression: (id, opts) => floatingPet.playLive2dExpression(id, opts),
    onTriggerAction: spec => floatingPet.triggerLive2dAction(spec),
    onResetAction: () => floatingPet.resetLive2dAction(),
    onToggleItem: (category, id) => floatingPet.toggleLive2dItem(category, id),
    onClearCategory: category => floatingPet.clearLive2dCategory(category),
    onTriggerPreview: (expression, motion) => floatingPet.triggerLive2dPreview(expression, motion)
  });
}

async function openPetStudio() {
  if (isFollowingSetting('pet-skin')) return showFeedback('已经随主机更新');
  if (petListUnavailable || (window.__moraiAndroid && loadedPetHost !== machine?.id)) {
    const generation = hostGeneration;
    await loadCustomPets();
    if (generation !== hostGeneration) return;
  }
  (await petEditor())?.openPetStudioSheet({
    showSheet,
    api,
    currentSkin: floatingPet.getSkin(),
    currentSize: floatingPet.getSize(),
    customPets,
    onPetsUpdated: updateStudioPets,
    onSelectSkin: skin => {
      savePreference('pet-skin', skin);
      floatingPet.setSkin(skin);
      renderSettingsMenu();
    },
    onSizeChange: changePetSize,
    onOpenLive2dConfig: (pet, tab) => openLive2dPanel(pet, tab || 'expr'),
    onOpenBehaviorSettings: () => openPetBehaviorPanel(),
    onResetPosition: () => {
      floatingPet.resetDockPosition();
    }
  });
}

function savedPetSkin() {
  const raw = preference('pet-skin', 'slime');
  if (raw === 'aria' || raw === 'mika' || raw === 'saki') return 'slime';
  return raw || 'slime';
}

floatingPet = installFloatingPet({
  anchorEl: composer,
  getComposerEl: () => (conversationMode === 'chatgpt' ? byId('chatgpt-composer') : composer),
  getTranscriptEl: () => (conversationMode === 'chatgpt' ? byId('chatgpt-transcript') : byId('transcript')),
  getEnabled: () => paired && !threadTrigger.disabled && byId('pairing')?.hidden !== false && configPage.hidden && preference('show-pet', 'true') !== 'false',
  getSkin: () => savedPetSkin(),
  getSize: () => Number(preference('pet-size', '1')) || 1,
  getOpacity: () => {
    const raw = Number(preference('pet-opacity', '1'));
    return Number.isFinite(raw) ? raw : 1;
  },
  getBehavior: () => savedPetBehavior(),
  getCustomPets: () => customPets,
  onSkinChange: skin => {
    rememberLocalPet(skin);
    savePreference('pet-skin', skin);
    renderSettingsMenu();
  },
  onSizeChange: size => {
    savePreference('pet-size', String(size));
    renderSettingsMenu();
  },
  onOpacityChange: opacity => {
    savePreference('pet-opacity', String(opacity));
    renderSettingsMenu();
  },
  onBehaviorChange: next => {
    savePetBehavior(next);
  },
  onPositionChange: nextPos => {
    if (nextPos) queueUiPreferenceSync('pet-pos-v2', JSON.stringify(nextPos));
    else queueUiPreferenceSync('pet-pos-v2', null);
  },
  onHide: () => {
    savePreference('show-pet', 'false');
    floatingPet.syncVisibility();
    renderSettingsMenu();
    showFeedback('已隐藏悬浮桌宠，可在右上角设置随时重新开启。');
  },
  onOpenStudio: () => openPetStudio(),
  onOpenLive2dPanel: (pet, tab) => openLive2dPanel(pet, tab || 'expr'),
  onOpenBehaviorSettings: () => openPetBehaviorPanel(),
  onJumpApproval: () => {
    const target = !approval.hidden ? approval : !byId('questions').hidden ? byId('questions') : null;
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },
  onOpenOverview: () => openOverviewSheet(),
  onOpenFiles: () => {
    if (selected) browseWorkspace('artifacts');
  },
  onOpenTerminal: () => {
    if (selected) openWebTerminalSheet({ showSheet, agentId: activeAgent, threadId: selected, onDismiss: fn => { dismissSheetContent = fn; } });
  }
});

const goalStatuses = { active: '进行中', paused: '已暂停', complete: '已完成', blocked: '受阻', budgetLimited: '已达到预算', usageLimited: '已达到用量上限' };

function goalUsage(goal) {
  const details = [];
  if (Number.isSafeInteger(goal?.tokensUsed)) {
    const used = goal.tokensUsed.toLocaleString();
    details.push(Number.isSafeInteger(goal.tokenBudget) ? used + ' / ' + goal.tokenBudget.toLocaleString() + ' Token' : used + ' Token');
  }
  if (goal?.timeUsedSeconds > 0) {
    const seconds = goal.timeUsedSeconds;
    const minutes = Math.floor(seconds / 60);
    details.push('用时 ' + (minutes ? minutes + ' 分 ' : '') + seconds % 60 + ' 秒');
  }
  return details.join(' · ');
}

function showGoalSheet(thread, goal, editable = true) {
  const content = showSheet('会话目标');
  if (!editable) {
    content.append(element('p', [goalStatuses[goal.status], goalUsage(goal)].filter(Boolean).join(' · '), 'subtext'),
      element('p', goal.objective, 'native-request-text'));
    return;
  }
  const form = element('form', '', 'thread-settings');
  const label = element('label', '目标内容', 'create-field');
  const objective = element('textarea', '', 'question-text');
  objective.required = true;
  objective.maxLength = 4000;
  objective.rows = 3;
  objective.value = goal?.objective ?? '';
  label.append(objective);
  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  const actions = element('div', '', 'approval-actions');
  form.append(status, label, actions);
  content.append(form);
  let busy = false;
  async function update(operation) {
    if (busy || selected !== thread || !form.isConnected) return;
    if (operation === 'clear' && !window.confirm('清除当前会话的目标？')) return;
    busy = true;
    const controls = [...form.querySelectorAll('button, textarea')];
    for (const control of controls) control.disabled = true;
    status.textContent = '正在与 Codex 同步…';
    try {
      const result = await api(agentBase() + '/threads/' + thread + '/goal', { operation, ...(operation === 'save' ? { objective: objective.value } : {}) });
      if (!form.isConnected || selected !== thread) return;
      goal = result.goal;
      objective.value = goal?.objective ?? '';
      renderActions();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      for (const control of controls) control.disabled = false;
      busy = false;
    }
  }
  function renderActions() {
    status.textContent = goal ? [goalStatuses[goal.status] ?? goal.status, goalUsage(goal)].filter(Boolean).join(' · ') : '';
    const save = element('button', goal ? '更新目标' : '设置目标', 'action-button primary');
    save.type = 'submit';
    actions.replaceChildren(save);
    if (!goal) return;
    const options = goal.status === 'paused' ? [['resume', '继续目标']] : goal.status === 'active' ? [['pause', '暂停目标']] : [];
    for (const [operation, caption] of [...options, ['clear', '清除目标']]) {
      const button = element('button', caption, 'action-button');
      button.type = 'button';
      button.addEventListener('click', () => void update(operation));
      actions.append(button);
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (objective.value.trim()) void update('save');
  });
  renderActions();
}

byId('goal-indicator').addEventListener('click', () => {
  if (state?.connection === 'live' && state.threadId === selected && state.goal) {
    showGoalSheet(selected, state.goal, state.goalEditable === true);
  }
});

// Browser tabs keep independent clients. Android restores a separate
// terminal per paired host, and still renews the stream token each time.
const windowToken = () => [...crypto.getRandomValues(new Uint8Array(16))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('');
const pageWindowClient = windowToken();
const codexWindowClient = () => desktopWindows?.terminal() ?? pageWindowClient;
const windowPlatform = settingsPlatform === 'android' ? 'android' : /iPhone|iPad|iPod/i.test(navigator.userAgent)
  ? 'ios-web' : /Android/i.test(navigator.userAgent) ? 'android-web' : 'desktop-web';
let windowPresence;

// Use the same authenticated transport as the conversation (including relay).
// A stream ID fences delayed reports from an earlier visit to this thread.
function trackWindowPresence(source, id, streamId) {
  const generation = hostGeneration;
  let seq = 0, lastInput = Date.now(), previous, previousDraft;
  const draftPending = () => selected === id && (hasDraft() || preparingAttachments.has(id) || posting?.threadId === id);
  function send(state) {
    if (stream !== source || generation !== hostGeneration || source.readyState !== EventSource.OPEN) return;
    const draft = draftPending();
    if (state !== 'online' && previous === state && previousDraft === draft) return;
    previous = state;
    previousDraft = draft;
    void request('/api/threads/' + id + '/window-presence', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: state === 'offline',
      body: JSON.stringify({ windowClient: codexWindowClient(), stream: streamId, seq: ++seq, state,
        idleMs: Math.max(0, Date.now() - lastInput), draft })
    }).catch(() => {}); // Missed reports expire on the host.
  }
  function sync() {
    send(!navigator.onLine ? 'offline' : document.hidden || conversationMode !== 'codex' ? 'background' :
      Date.now() - lastInput >= codexWindowIdleMs && !draftPending() ? 'inactive' : 'online');
  }
  source.addEventListener('open', () => { previous = undefined; sync(); });
  return {
    sync,
    interact() {
      const idle = Date.now() - lastInput >= codexWindowIdleMs;
      lastInput = Date.now();
      if (idle || previous === 'inactive' || previousDraft !== draftPending()) sync();
    },
    wake() { lastInput = Date.now(); sync(); },
    leave() {
      if (stream !== source || generation !== hostGeneration) return;
      send('offline');
      source.close();
    }
  };
}
setInterval(() => windowPresence?.sync(), 20000);
for (const event of ['pointerdown', 'keydown', 'input', 'wheel', 'touchstart']) {
  document.addEventListener(event, () => {
    windowPresence?.interact();
    if (conversationMode === 'chatgpt') desktopWindows?.interact();
  }, { passive: true, capture: true });
}
document.addEventListener('visibilitychange', () => windowPresence?.wake());
window.addEventListener('pagehide', () => windowPresence?.leave());
window.addEventListener('offline', () => windowPresence?.leave());

function usesCodexWindows() {
  return activeAgent === 'codex' && (machine?.capabilities?.cdp || agentCapabilities().cdp);
}

function keepCodexWindow() {
  if (desktopWindows?.bound('codex')) return false;
  if (activeAgent !== 'codex' || !machine?.id) return false;
  try { return sessionStorage.getItem('morai:separate-codex:' + machine.id) === 'on'; }
  catch { return false; }
}

function followCodexWindow() {
  if (activeAgent !== 'codex' || !machine?.id) return false;
  try { return sessionStorage.getItem('morai:follow-codex:' + machine.id) === 'on'; }
  catch { return false; }
}

function canFollowWithoutInterrupting() {
  return followCodexWindow() && paired && !document.hidden && configPage.hidden && !document.querySelector('dialog[open]') &&
    conversationMode === 'codex' && !posting && !voice.localActive && !preparingAttachments.size &&
    !searchNavigation && !historyFeed?.search &&
    !document.activeElement?.matches('input,textarea,[contenteditable=true]') &&
    !queuedSendRows.some(row => ['queued', 'sending', 'uncertain', 'deferred'].includes(row.status));
}

async function syncCodexWindow({ moved, automatic = false } = {}) {
  if (activeAgent !== 'codex' || !machine?.id || conversationMode !== 'codex' || !paired) return;
  const generation = hostGeneration, original = selected, owner = machine.id, attempt = activation;
  const current = () => generation === hostGeneration && activeAgent === 'codex' && machine?.id === owner &&
    paired && conversationMode === 'codex' && selected === original && activation === attempt &&
    (!moved || state?.desktopSwitch === moved) && (!automatic || canFollowWithoutInterrupting());
  if (!current() || attempt.syncing) return;
  if (voice.localActive || posting || preparingAttachments.size) {
    if (!automatic) showFeedback('请先完成录音、发送或附件处理。', true);
    return;
  }
  attempt.syncing = true;
  try {
    const list = await api('/api/threads?selection=1&forMachine=' + encodeURIComponent(owner));
    if (!current()) return;
    if (list.machine?.id !== owner) throw new Error('电脑身份已变化，请重新连接。');
    const target = moved || list.desktopThreadId;
    if (!target || !list.threads?.some(row => row.id === target)) throw new Error('无法确认电脑会话，请在电脑上点一下目标窗口再同步。');
    if (posting || voice.localActive || preparingAttachments.size) return;
    applyThreadList(list);
    if (!current()) return;
    if (sheet.open) sheet.close();
    if (target === original && state?.connection === 'live') return showFeedback('已与电脑显示同一会话。', false);
    clearSearchJump();
    // Following is read-only until the target stream confirms it is live.
    // A second change on the computer must never trigger a reverse switch.
    select(target, { observeOnly: true });
  } catch (error) {
    if (current() && !automatic) showFeedback(error.message, true);
  } finally { attempt.syncing = false; }
}

async function openCapabilities() {
  const content = showSheet(`${agentLabel()} 连接能力`);
  const status = element('p', '正在读取当前连接…', 'subtext');
  content.append(status);
  try {
    const thread = selected && activeAgent !== 'codex' ? '?thread=' + encodeURIComponent(selected) : '';
    const { mode, operations, remoteControl } = await api(agentBase() + '/capabilities' + thread);
    if (!sheet.open || !status.isConnected) return;
    status.textContent = '当前连接方式 · ' + mode;
    if (activeAgent === 'codex' && machine?.id && (machine.capabilities?.cdp || agentCapabilities().cdp)) {
      const key = 'morai:separate-codex:' + machine.id;
      const label = element('label', '保留电脑当前窗口', 'setting-row');
      const toggle = element('input');
      toggle.type = 'checkbox';
      toggle.checked = keepCodexWindow();
      toggle.onchange = () => {
        try { sessionStorage.setItem(key, toggle.checked ? 'on' : 'off'); }
        catch { toggle.checked = false; status.textContent = '无法保存选项，请允许此页面使用会话存储。'; }
      };
      label.append(toggle);
      if (machine.capabilities?.desktopSingleWindow) {
        content.append(element('p', '本终端的 Codex、Work 和 Instant 共用一个窗口。可在客户端列表点显示器图标查看或更换绑定。', 'subtext'));
      } else content.append(label, element('p', '两个终端使用不同会话时会自动分配窗口。电脑上也有人直接操作 Codex 时，开启后本标签页切换或新建会话会优先使用独立窗口。', 'subtext'));
      const followLabel = element('label', '跟随电脑切换会话', 'setting-row');
      const follow = element('input');
      follow.type = 'checkbox';
      follow.checked = followCodexWindow();
      const followKey = 'morai:follow-codex:' + machine.id;
      follow.onchange = () => {
        try { sessionStorage.setItem(followKey, follow.checked ? 'on' : 'off'); }
        catch { follow.checked = false; status.textContent = '无法保存选项，请允许此页面使用会话存储。'; }
      };
      followLabel.append(follow);
      content.append(followLabel, element('p', '只跟随本页已连接的 Codex 窗口。草稿留在原会话。正在输入、录音或发送时暂停跟随。只对本标签页和这台电脑生效。', 'subtext'));
    }
    const list = element('dl', '', 'connection-capabilities');
    for (const [feature, detail] of operations) list.append(element('dt', feature), element('dd', detail));
    content.append(list);
    content.append(sheetAction('computer', '客户端版本', () => {
      sheet.close();
      openFullConfiguration('#config-versions');
    }));
    if (recoveryClients().includes(activeAgent)) content.append(sheetAction('computer', '桌面端接入', () => void recoverDesktop(activeAgent)));
    if (remoteControl) content.append(sheetAction('computer', '打开远程画面', () => openRemote()));
  } catch (error) { status.textContent = error.message; }
}

const questionNext = /^(?:下一题|下一问|下一个问题|下一步|继续|next(?: question| step)?|continue)$/i;
const questionSubmit = /^(?:发送(?:答案)?|提交(?:答案|回答)?|(?:send|submit)(?: answers?)?)$/i;
const questionAction = label => questionNext.test(label) || questionSubmit.test(label);

function currentQuestion(rows, panel) {
  const choices = row => row.controls.filter(item => item.number).map(item => [item.number, item.title, item.description]);
  const matches = rows.filter(row => row.question && row.multiple === panel.multiple && row.heading === panel.heading &&
    row.text === panel.text && JSON.stringify(choices(row)) === JSON.stringify(choices(panel)) &&
    (row.key === panel.key || panel.text || panel.heading !== '问题' ||
      row.controls.some(item => panel.controls.some(previous => item.key === previous.key))));
  if (matches.length === 1) return matches[0];
}

function confirmedQuestionAction(rows, { panel, control }) {
  // Only advance the exact answer just chosen. Codex can already have moved to another question.
  const row = currentQuestion(rows, panel);
  if (!row) return;
  const selected = row.controls.filter(item => item.number && item.checked);
  if (selected.length !== 1 || selected[0].number !== control.number || selected[0].title !== control.title) return;
  const actions = row.controls.filter(item => !item.number && !item.disabled && questionAction(item.title));
  if (actions.length === 1) return { panel: row, control: actions[0] };
}

// A desktop can append the submitted answer before dismissing its native card.
// Ignore older answers to a repeated question, including identical replies.
function watchQuestionReply(panel, answer) {
  if (!panel?.question || !answer) return () => false;
  const clean = value => value?.trim().replace(/\s+/g, ' ');
  const question = clean(panel.text || panel.heading);
  const expected = clean(answer);
  const matches = item => item.questionReplies?.some(reply =>
    clean(reply.question) === question && clean(reply.answer) === expected);
  const previous = new Set(state?.items?.filter(matches).map(item => item.id));
  return () => state?.items?.some(item => !previous.has(item.id) && matches(item));
}

let closeSubmittedRequest;
async function nativeRequestSheet(thread, { title = `处理 ${agentLabel()} 请求`, token, panels } = {}) {
  const content = showSheet(title);
  const body = element('div', '', 'native-request');
  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  const refresh = sheetAction('refresh', '刷新状态', () => void load());
  content.append(status, body, refresh);
  sheet.scrollTop = 0;
  const base = agentBase();
  const url = base + '/threads/' + thread + '/native-panels';
  let busy = false;
  let cancelled = false;
  function cancelCommand() {
    void api(url, { token, operation: 'cancel' }).catch(error => {
      if (selected === thread && conversationMode === 'codex') showFeedback(error.message, true);
    });
  }
  dismissSheetContent = () => {
    closeSubmittedRequest = undefined;
    if (token) {
      cancelled = true;
      if (!busy) cancelCommand();
    }
  };
  const current = () => sheet.open && body.isConnected && conversationMode === 'codex' && selected === thread && agentBase() === base;
  body.addEventListener('input', () => { closeSubmittedRequest = undefined; });
  let reading;
  function click(panel, control, reply) {
    return load({ operation: 'click', panel: panel.key, control: control.key }, { panel, control, reply });
  }
  async function submitReply({ panel, control, reply }, resolved) {
    // Filling a controlled input can replace the panel and its buttons.
    // Send only through the current action for this exact question.
    let { panels: rows } = await api(url, {
      operation: 'fill', panel: panel.key, control: panel.fields[0].key, value: reply
    });
    for (const delay of [0, 150, 350, 600]) {
      if (delay) {
        await new Promise(resolve => setTimeout(resolve, delay));
        if (!current() || resolved()) return rows;
        ({ panels: rows } = await api(url, {}));
      }
      if (!current() || resolved()) return rows;
      if (!rows.length) continue;
      const row = currentQuestion(rows, panel);
      if (!row) return rows;
      const actions = row.controls.filter(item => !item.number && !item.disabled && item.title === control.title);
      if (actions.length === 1 && row.fields.length === 1 && row.fields[0].title === panel.fields[0].title) {
        const result = await api(url, { operation: 'click', panel: row.key, control: actions[0].key, value: reply });
        return result.panels;
      }
    }
    if (!rows.length) return rows;
    throw Error('暂时无法提交，请确认答案后重试。');
  }
  async function followClick(rows, { panel, selection, advancing, answered, draft }) {
    const close = () => { if (current()) sheet.close(); };
    // A zero count between questions can arrive before the next panel or linger in the stream.
    const settlingUntil = advancing ? Date.now() + 1000 : 0;
    const onState = () => {
      if (Date.now() >= settlingUntil && (state.otherRequests === 0 || answered())) close();
    };
    closeSubmittedRequest = onState;
    const watching = () => current() && closeSubmittedRequest === onState;
    // Desktop controls may be remounted or dismissed after the click response.
    // Re-read without replaying clicks or blocking the user from editing the next question.
    for (const delay of [180, 400, 800, 1500, 2500]) {
      await new Promise(resolve => setTimeout(resolve, delay));
      if (!watching()) return;
      let latest;
      try {
        reading = api(url, {});
        latest = (await reading).panels;
      } catch { continue; }
      finally { reading = undefined; }
      if (!watching()) return;
      if (!latest.length) {
        if (Date.now() < settlingUntil) continue;
        return close();
      }
      if (JSON.stringify(latest) !== JSON.stringify(rows)) {
        rows = latest;
        render(rows, undefined, draft);
        if (panel.question && !currentQuestion(rows, panel)) {
          closeSubmittedRequest = undefined;
          return;
        }
      }
      // Some versions submit immediately on a radio click. Only send if a
      // fresh snapshot still asks us to confirm that same selection.
      const action = selection && confirmedQuestionAction(rows, selection);
      if (action) return click(action.panel, action.control);
    }
  }
  async function load(operation = {}, { panel, control, reply } = {}) {
    if (busy || !current()) return;
    closeSubmittedRequest = undefined;
    busy = true;
    const inputs = body.querySelectorAll(':is(button, input, select, textarea):enabled');
    for (const control of inputs) control.disabled = true;
    refresh.disabled = true;
    status.hidden = false;
    status.textContent = '正在与 Codex 同步…';
    const requestClick = !token && operation.operation === 'click';
    // Older desktops don't distinguish radio buttons from checkboxes.
    const selection = panel?.question && panel.multiple === false && control.number ? { panel, control } : undefined;
    const advancing = panel?.question && (selection
      ? panel.controls.some(item => !item.number && questionNext.test(item.title))
      : !control.number && questionNext.test(control.title));
    const answer = reply || (selection ? control.title : panel?.question && questionSubmit.test(control.title) &&
      panel.controls.find(item => item.number && item.checked)?.title);
    const answered = watchQuestionReply(panel, answer);
    const draft = reply ? { panel, control, reply } : undefined;
    const hadRequests = state?.otherRequests > 0;
    const resolved = () => requestClick && !advancing && state?.connection === 'live' &&
      (answered() || hadRequests && state.otherRequests === 0);
    const changedQuestion = rows => panel?.question && rows?.length && !currentQuestion(rows, panel);
    let rows;
    try {
      if (reading) await reading.catch(() => {});
      if (!current()) return;
      rows = draft ? await submitReply(draft, resolved) : (await api(url, { token, ...operation })).panels;
      if (!current()) return;
      if (resolved() && !changedQuestion(rows)) {
        sheet.close();
        return;
      }
      if (requestClick && !rows.length) {
        // There can be a short gap between two questions in the same request.
        for (const delay of advancing ? [160, 320, 600] : [200]) {
          if (!advancing && !state?.otherRequests) break;
          await new Promise(resolve => setTimeout(resolve, delay));
          if (!current()) return;
          ({ panels: rows } = await api(url, {}));
          if (!current()) return;
          if (rows.length) break;
        }
      }
      if (!token && !rows.length && body.childElementCount && operation.operation !== 'fill') {
        sheet.close();
        return;
      }
      render(rows, operation, draft);
    } catch (error) {
      if (!current()) return;
      if (requestClick) {
        // A click can race the desktop closing or replacing its card. Read
        // back the result even on a stale-control error. Never retry a click.
        if (resolved()) return sheet.close();
        const latest = await api(url, {}).catch(() => null);
        if (!current()) return;
        if (resolved() || !advancing && latest?.panels?.length === 0) return sheet.close();
        if (latest?.panels?.length) render(latest.panels, undefined, draft);
        if (changedQuestion(latest?.panels)) return;
        void followClick(latest?.panels, { panel, advancing, answered, draft });
      }
      status.hidden = false;
      status.textContent = error.message;
      return;
    } finally {
      busy = false;
      refresh.disabled = false;
      for (const control of inputs) control.disabled = false;
      if (cancelled) cancelCommand();
    }
    if (requestClick && !changedQuestion(rows)) void followClick(rows, { panel, selection, advancing, answered, draft });
  }
  function render(rows, operation, draft) {
    status.textContent = rows.length ? '' : token ? '当前命令没有后续操作。' : '当前没有可继续处理的请求。';
    status.hidden = !status.textContent;
    body.replaceChildren();
    sheet.scrollTop = 0;
    const draftPanel = draft && currentQuestion(rows, draft.panel);
    for (const panel of rows) {
      const card = element('section', '', 'native-request-card');
      if (panel.heading !== title) card.append(element('h3', panel.heading));
      const controls = panel.controls.map(control => ({
        ...control, option: control.number ? { number: String(control.number), title: control.title } : numberedOption(control.title)
      }));
      const [first, ...rest] = (panel.text ?? '').trim().split('\n');
      const text = first.trim().replace(/\s+/g, ' ') === panel.heading ? rest.join('\n').trim() : panel.text;
      if (text) card.append(element('p', text, 'native-request-text'));
      const options = element('div', '', 'native-request-options');
      const actions = element('div', '', 'approval-actions native-request-actions');
      const submitters = controls.filter(item => !item.option && questionAction(item.title));
      const submit = !token && panel.question && panel.fields.length === 1 && !panel.fields[0].options &&
        !panel.fields[0].secret && submitters.length === 1 ? submitters[0] : undefined;
      let replyInput, sendButton;
      for (const control of controls) {
        const label = control.option?.title ?? control.title;
        if (panel.question && !control.option && /^(?:忽略|听写|dismiss|dictate|dictation)$/i.test(label)) continue;
        const primary = panel.question && questionAction(label);
        const button = control.option ? element('button', '', 'request-option native-request-option') :
          element('button', label, 'action-button' + (primary ? ' primary' : ''));
        if (control.option) {
          const copy = element('span', '', 'request-option-copy');
          copy.append(element('span', label, 'request-option-title'));
          if (control.description) copy.append(element('small', control.description, 'request-option-description'));
          button.append(optionNumber(control.option.number), copy);
        }
        button.type = 'button';
        button.disabled = control.disabled === true;
        if (control === submit) sendButton = button;
        if (control.checked !== undefined) button.setAttribute('aria-pressed', String(control.checked));
        button.addEventListener('click', () => {
          if (!token && /^(?:allow|approve|always allow|accept|implement|允许|批准|始终允许|实施|执行)/i.test(label) &&
              !window.confirm('确认「' + label + '」？')) return;
          void click(panel, control, control === submit ? replyInput.value.trim() : undefined);
        });
        (control.option ? options : actions).append(button);
      }
      if (options.childElementCount) card.append(options);
      for (const field of panel.fields) {
        const form = element('form', '', 'native-request-field' + (panel.question ? ' native-request-reply' : ''));
        const label = element('label', field.title);
        const input = element(field.options ? 'select' : field.multiline ? 'textarea' : 'input');
        if (field.options) {
          for (const choice of field.options) {
            const option = element('option', choice.label);
            option.value = choice.value;
            input.append(option);
          }
        } else {
          if (field.secret) input.type = 'password';
          const applied = operation?.operation === 'fill' && operation.control === field.key && !field.secret;
          input.value = applied ? operation.value : field.value ?? '';
          input.maxLength = field.limit;
          input.autocomplete = 'off';
        }
        label.append(input);
        if (submit) {
          replyInput = input;
          if (draftPanel === panel) input.value = draft.reply;
          const checked = panel.multiple === false ? options.querySelectorAll('[aria-pressed="true"]') : [];
          const update = () => {
            const hasText = Boolean(input.value.trim());
            sendButton.disabled = !hasText && (submit.disabled === true || draftPanel === panel);
            for (const option of checked) option.setAttribute('aria-pressed', String(!hasText));
          };
          input.addEventListener('input', update);
          update();
          form.append(label);
          form.addEventListener('submit', event => {
            event.preventDefault();
            sendButton.click();
          });
          card.append(form);
          continue;
        }
        const apply = element('button', panel.question ? '填入' : '应用', 'action-button');
        apply.type = 'submit';
        form.append(label, apply);
        form.addEventListener('submit', event => {
          event.preventDefault();
          void load({ operation: 'fill', panel: panel.key, control: field.key, value: input.value });
        });
        card.append(form);
      }
      if (actions.childElementCount) card.append(actions);
      body.append(card);
    }
  }
  if (panels) render(panels);
  else await load();
}


// The host owns read state. Keep acknowledgements in memory to cover list
// responses that were already in flight when the user opened a result.
const acknowledged = new Map();

function rememberResult(id, at, agent = activeAgent) {
  if (!id || !at || document.hidden) return;
  const key = JSON.stringify([machine?.id, agent, id]);
  const previous = acknowledged.get(key) ?? 0;
  if (previous >= at) return;
  const row = agent === activeAgent && threads.find(item => item.id === id);
  if (row && !row.unread && row.resultAt >= at) return;
  acknowledged.set(key, at);
  if (row && row.resultAt <= at) row.unread = false;
  conversationActivity?.render();
  const base = agent === 'chatgpt' ? '/api/chatgpt/chats' : agentBase(agent) + '/threads';
  void api(base + '/' + encodeURIComponent(id) + '/read', { resultAt: at }).catch(() => {
    if (acknowledged.get(key) === at) acknowledged.delete(key);
    conversationActivity?.render();
  });
}

function readVisibleResult() {
  if (!configPage.hidden || sheet.open || document.hidden) return;
  if (conversationMode === 'chatgpt') return rememberResult(chatgpt.id, chatgpt.visibleResultAt, 'chatgpt');
  if (!selected ||
      state?.threadId !== selected || state.active || !['history', 'live'].includes(state.connection)) return;
  const row = threads.find(item => item.id === selected);
  rememberResult(selected, Math.max(state.resultAt || 0, row?.resultAt || 0));
}

document.addEventListener('visibilitychange', readVisibleResult);
sheet.addEventListener('close', readVisibleResult);

function relativeTime(value) {
  if (!Number.isFinite(value) || value <= 0) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - value) / 60_000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + 'm';
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h';
  if (minutes < 1440 * 30) return Math.floor(minutes / 1440) + 'd';
  return formatTime(value, true);
}

function pickerIcon(glyph, label, activate) {
  const button = element('button', '', 'icon-button');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(icon(glyph));
  button.addEventListener('click', activate);
  return button;
}

function pickerMenu(title, glyph, label, value, back, { pinAction, deleteAction, rename, handoff, subagents, copy, chooseWindow } = {}) {
  const content = showSheet(title, false, back);
  const feedback = element('p', '', 'subtext');
  if (chooseWindow) content.append(sheetAction('computer', machine?.capabilities?.desktopSingleWindow ?
    '终端窗口与查看方式' : '指定本次打开窗口', chooseWindow));
  if (rename) content.append(sheetAction('edit', '重命名', rename));
  if (subagents) content.append(sheetAction('sparkles', '查看子代理', subagents));
  if (handoff) content.append(sheetAction('handoff', '交给另一个助手', handoff));
  if (copy?.threadId) content.append(sheetAction('link', '分享会话链接', () => shareConversation(true, copy.threadId)));
  const client = agentInfo()?.client || activeAgent;
  if (copy && ['codex', 'kimi', 'antigravity'].includes(client)) {
    const caption = copy.threadId ? '复制会话到另一台电脑' : '复制工作区到另一台电脑';
    const openTransfer = mode => {
      const poolOnly = mode === 'pool';
      const relay = window.__moraiRelay;
      const activeHostId = relay?.active ? relay.getStatus?.().hostId : '';
      const destinations = [
        ...machines.savedMachines().filter(m => m.origin !== location.origin && (!machine?.id || m.id !== machine.id))
          .map(m => ({ id: m.origin, origin: m.origin, label: m.name + '（直连）', machineId: m.id, hint: m.origin })),
        ...(relay?.savedMachines?.() ?? []).filter(m => m.hostId && m.hostId !== activeHostId)
          .map(m => ({ id: m.hostId, label: (m.machineName || 'MORAI') + '（公网已配对）', isRelay: true, hint: m.hostId.slice(-8), open: () => relay.openCopy(m.hostId) })),
        { id: '__local__', local: true, label: (machine.name || '本机') + (poolOnly ? '（本机聚合）' : '（本机账号或聚合）'), machineId: machine.id }
      ];
      const canFetchOnline = Boolean(relay?.active && relay.fetchOnlineHosts &&
        (!relay.serverInfo?.authMode || relay.serverInfo.authMode === 'subscription'));
      const loadDestinations = canFetchOnline ? async signal => {
        const data = await relay.fetchOnlineHosts(signal);
        if (data?.subscription && !data.subscription.ok) return [];
        return (data?.hosts || [])
          .filter(host => host?.hostId && host.hostId !== activeHostId)
          .map(host => {
            const account = { ...host, relays: data.relays, sessionToken: data.relaySessionToken };
            return {
              id: host.hostId,
              isRelay: true,
              online: true,
              label: (host.machineName || 'MORAI') + '（公网在线）',
              hint: host.fingerprint || host.hostId.slice(-8),
              account,
              open: () => relay.openCopy(host.hostId, { account })
            };
          });
      } : null;
      const copyMachine = machine.id;
      if (mode === 'sync') {
        openWorkspaceSync({
          content: showSheet('同步工作区', false, back), element, api, relay, copyTasks, loadDestinations,
          destinations: destinations.filter(dest => !dest.local), picker: computerFolderPicker,
          row: { title, sourceRoot: copy.root, retrySpec: { sourceClient: client, sourceMachineId: copyMachine, sourceHostId: activeHostId } },
          onBackground: () => conversationActivity?.open?.('transfers'),
          onDismiss: handler => { dismissSheetContent = handler; }
        });
        return;
      }
      openWorkspaceCopy({ content: showSheet(poolOnly ? '转入本机聚合' : caption, false, back), client, machine,
        destinations: poolOnly ? destinations.filter(dest => dest.local) : destinations,
        loadDestinations: poolOnly ? null : loadDestinations,
        agent: activeAgent, api, relay, element, picker: computerFolderPicker, spec: { title, ...copy, poolOnly },
        onOpenLocal: async (agent, thread) => {
          if (machine?.id !== copyMachine) return;
          sheet.close();
          await refreshClients();
          if (machine?.id !== copyMachine) return;
          activityAgent = agent;
          await switchAgent(agent, thread);
        },
        copyTasks, onBackground: () => { if (sheet.open) sheet.close(); },
        onDismiss: handler => { dismissSheetContent = handler; } });
    };
    content.append(sheetAction('computer', caption, () => openTransfer('copy')));
    if (copy.workspaceId && copy.root) content.append(sheetAction('refresh', '同步工作区', () => openTransfer('sync')));
    content.append(sheetAction('handoff', '转入本机聚合', () => openTransfer('pool')));
  }
  if (pinAction) content.append(sheetAction('pin', pinAction.label, event => pinAction.run(event, feedback)));
  content.append(sheetAction(glyph, label, async () => {
    try {
      await copyText(value);
      feedback.textContent = '已复制';
    } catch (error) { feedback.textContent = error.message; }
  }));
  if (deleteAction) {
    const del = sheetAction('trash', deleteAction.label || '删除对话', deleteAction.run);
    del.classList.add('danger');
    content.append(del);
  }
  content.append(sheetAction('chevron-down', '返回列表', back), feedback);
}

function openRenameConversation({ title, maxLength = 80, save, back, parent = back }) {
  const content = showSheet('重命名对话', false, parent);
  const form = element('form', '', 'create-form');
  const field = element('label', '', 'create-field');
  const name = element('input');
  name.type = 'text';
  name.value = title || '';
  name.maxLength = maxLength;
  name.required = true;
  field.append(element('span', '对话名称'), name);
  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  const buttons = element('div', '', 'create-form-actions');
  const cancel = element('button', '取消', 'action-button');
  cancel.type = 'button';
  cancel.addEventListener('click', back);
  const submit = element('button', '保存', 'action-button primary');
  submit.type = 'submit';
  buttons.append(cancel, submit);
  form.append(field, status, buttons);
  content.append(form);
  const update = () => { submit.disabled = !name.value.trim() || name.value.trim() === title; };
  name.addEventListener('input', update);
  update();
  name.focus();
  name.select();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const next = name.value.trim();
    name.disabled = submit.disabled = true;
    status.textContent = '正在保存…';
    try {
      await save(next);
      if (form.isConnected && sheet.open) back();
    } catch (error) {
      if (!form.isConnected || !sheet.open) return;
      status.textContent = localizeError(error, '重命名失败，请重试。');
      name.disabled = false;
      update();
    }
  });
}

function renameThreadFromList(row, back, parent) {
  const base = agentBase();
  const machineId = machine?.id;
  openRenameConversation({ title: row.title, back, parent, async save(title) {
    const result = await api(base + '/threads/' + encodeURIComponent(row.id) + '/rename', { title });
    if (machine?.id !== machineId || agentBase() !== base) return;
    const name = result.title || title;
    threads = threads.map(thread => thread.id === row.id ? { ...thread, title: name } : thread);
    if (selected === row.id && state) state = { ...state, title: name };
    sidebarBrowser?.update();
    updateSession();
    showFeedback('已重命名对话。');
  } });
}

function confirmDeleteThread(row, back, parent) {
  const agent = activeAgent, generation = hostGeneration;
  const content = showSheet('删除对话', false, parent);
  const name = row.title || '未命名会话';
  const note = activeClientType() === 'kimi'
    ? '删除后会移除该会话的本地记录，且无法恢复。'
    : '删除后该会话会被归档并从列表中移除。';
  content.append(
    element('p', `确定删除「${name}」吗？`, 'confirm-delete-title'),
    element('p', note, 'subtext')
  );
  const errorText = element('p', '', 'subtext confirm-delete-error');
  errorText.hidden = true;
  const actions = element('div', '', 'confirm-delete-actions');
  const cancelBtn = element('button', '取消', 'action-button');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', back);
  const confirmBtn = element('button', '确认删除', 'action-button danger-button');
  confirmBtn.type = 'button';
  confirmBtn.addEventListener('click', async () => {
    confirmBtn.disabled = true;
    cancelBtn.disabled = true;
    confirmBtn.textContent = '正在删除…';
    errorText.hidden = true;
    try {
      if (activeAgent !== agent || hostGeneration !== generation) return;
      const result = await api(agentBase(agent) + '/threads/' + row.id + '/delete', {});
      if (activeAgent !== agent || hostGeneration !== generation) return;
      const wasSelected = row.id === selected;
      // Ignore older in-flight lists and rows still present in the native
      // sidebar after archiving. A failed refresh must not undo a deletion.
      pinRevision++;
      deletedThreads.add(draftKey(row.id));
      drafts.delete(draftKey(row.id));
      acknowledged.delete(draftKey(row.id));
      dismissedSuggestions.delete(draftKey(row.id));
      if (wasSelected) {
        clearWindowRetry();
        resetActivation();
        rememberConversation(lastThreadKey(), '');
        voice.cancel();
        clearTimeout(streamRetry);
        stream?.close();
        stream = undefined;
        selected = undefined;
        state = undefined;
        resetHistory();
        replies.clear();
        input.value = '';
        attachments = [];
        references = [];
        renderDraftItems();
      }
      if (Array.isArray(result?.threads)) {
        applyThreadList({ ...result, workspaces: result.workspaces || workspaces });
      } else {
        threads = threads.filter(thread => thread.id !== row.id);
        await loadThreads().catch(() => { threadsReadAt = 0; });
      }
      if (activeAgent !== agent || hostGeneration !== generation) return;
      if (wasSelected && !selected && conversationMode === 'codex') {
        const target = defaultThreadId();
        if (target) select(target, { focusDesktop: true });
        else {
          showEmptyThreads();
          if (configPage.hidden && conversationMode === 'codex') syncChatPath();
        }
      }
      sidebarBrowser?.update();
      if (content.isConnected && sheet.open) {
        if (wasSelected) sheet.close();
        else back();
      }
      showFeedback('已删除对话');
    } catch (error) {
      errorText.textContent = localizeErrorMessage(error?.message, '删除对话失败，请稍后重试。');
      errorText.hidden = false;
      confirmBtn.disabled = false;
      cancelBtn.disabled = false;
      confirmBtn.textContent = '确认删除';
    }
  });
  actions.append(cancelBtn, confirmBtn);
  content.append(errorText, actions);
}

function threadRow(row, onSelect, back, pinnedShortcut = false) {
  const entry = element('div', '', 'session-entry');
  const button = element('button', '', 'thread-row');
  button.type = 'button';
  button.dataset.navKey = (pinnedShortcut ? 'pinned-' : 'thread-') + row.id;
  button.setAttribute('aria-current', String(row.id === selected));
  const info = element('div');
  const rawTitle = row.title || '未命名会话';
  const title = element('strong', rawTitle);
  title.title = rawTitle;
  bindInlineTranslation(title, rawTitle, 'titles', 'title');
  info.append(title);
  if (row.preview) {
    const preview = element('small', row.preview, 'thread-preview');
    preview.title = row.preview;
    bindInlineTranslation(preview, row.preview, 'titles', 'title');
    info.append(preview);
  }
  const indicators = element('span', '', 'thread-indicators');
  const unread = row.unread;
  if (row.running || unread) {
    const state = row.running ? '运行中' : '有新结果';
    const marker = element('span', state, 'thread-status');
    marker.dataset.state = row.running ? 'running' : 'unread';
    marker.title = state;
    marker.setAttribute('aria-label', state);
    indicators.append(marker);
  }
  if (row.pinned && !pinnedShortcut) {
    const badge = element('span', '置顶', 'thread-pin');
    badge.prepend(icon('pin'));
    indicators.append(badge);
  }
  if (row.updatedAt) {
    const time = element('time', relativeTime(row.updatedAt));
    time.title = formatTime(row.updatedAt, true);
    indicators.append(time);
  }
  const desktopOnly = agentCapabilities().settings === false;
  button.append(info, indicators);
  button.addEventListener('click', () => onSelect(row));
  const openOptions = () =>
    pickerMenu(row.title, 'copy', '复制自用链接', location.origin + (activeAgent === 'codex' ? '/?thread=' : '/?agent=' + activeAgent + '&thread=') + row.id, back, {
      rename: desktopOnly && !agentCapabilities().cli ? undefined : () => renameThreadFromList(row, back, openOptions),
      chooseWindow: activeAgent === 'codex' && desktopWindows.supports('codex') ?
        () => desktopWindows.show('codex', row.id, { once: true, back: openOptions }) : undefined,
      handoff: () => void openThreadMenuHandoff(row, back, openOptions),
      copy: { threadId: row.id, root: workspaces.find(w => w.id === row.workspaceId || w.aliases?.includes(row.workspaceId))?.path || '' },
      subagents: desktopOnly ? undefined : () => openSubagentsSheet({
        showSheet: title => showSheet(title, false, openOptions), api, agentBase, threadId: row.id
      }),
      pinAction: agentCapabilities().pin === false ? undefined : {
        label: row.pinned ? '取消置顶' : '置顶',
        run: async (event, feedback) => {
          const action = event.currentTarget;
          const agent = activeAgent;
          const pinned = !row.pinned;
          action.disabled = true;
          feedback.textContent = '';
          try {
            const result = await api(agentBase(agent) + '/threads/' + row.id + '/pin', { pinned });
            if (agent !== activeAgent) return;
            if (!result.ok || result.pinned !== pinned || !Array.isArray(result.threads)) throw new Error('置顶状态未保存，请刷新后重试。');
            pinRevision++;
            applyThreadList(result, { id: row.id, pinned });
            if (!action.isConnected || !sheet.open) return;
            if (wideLayout.matches) sheet.close();
            else back();
          } catch (error) {
            action.disabled = false;
            if (action.isConnected && sheet.open) feedback.textContent = error.message;
            else if (agent === activeAgent && error.name !== 'AbortError') showFeedback(error.message, true);
          }
        }
      },
      deleteAction: desktopOnly ? undefined : { label: '删除对话', run: () => confirmDeleteThread(row, back, openOptions) }
    });
  entry.append(button, pickerIcon('more', row.title + ' 的选项', openOptions));
  return entry;
}

function syncChatModes() {
  const label = byId('chatgpt-client');
  const name = desktopClient(chatgpt.client)?.label;
  label.hidden = !name;
  if (label.textContent !== (name || '')) label.textContent = name || '';
  syncSidebarClients();
}

function pickerClientId() {
  return conversationMode === 'chatgpt' ? chatgpt.client || 'chatgpt' : activeAgent;
}

function syncClientIcon() {
  const id = pickerClientId();
  const trigger = conversationMode === 'chatgpt' ? byId('chatgpt-trigger') : threadTrigger;
  const previous = trigger.querySelector('.client-mark');
  if (previous && previous.dataset.client === id) return;
  previous?.remove();
  if (!id) return;
  const mark = clientMark(desktopClient(id) || agentInfo(id) || { id, label: id === 'chatgpt' ? 'ChatGPT' : agentLabel(id) });
  mark.dataset.client = id;
  trigger.prepend(mark);
}

function pickerClients() {
  const entries = [...selectedClients()];
  const active = pickerClientId();
  // A link from the activity center may refer to an account outside the saved selection.
  if (activityAgent === active && agentInfo(active) && !entries.some(entry => entry.id === active)) entries.unshift(agentInfo(active));
  if (!machine?.capabilities?.chatgptModes && !threadTrigger.disabled) {
    entries.push({ id: 'chatgpt', label: 'ChatGPT' });
  }
  return { entries, active };
}

function buildClientTabs({ entries, active }, inSidebar) {
  return clientTabs(entries, active, async id => {
    const revision = sheetRevision, generation = hostGeneration;
    if (posting || preparingAttachments.size || voice.busy || chatgpt.sending || chatgpt.switchingMode) {
      return showFeedback('请等待当前消息或窗口切换完成。');
    }
    try {
      if (id === 'chatgpt') changeMode('chatgpt');
      else await switchAgent(id);
      // A binding prompt, a newer picker or a new computer takes precedence.
      if (inSidebar || generation !== hostGeneration || sheetRevision !== revision || pickerClientId() !== id) return;
      if (conversationMode === 'chatgpt') chatgpt.openPicker();
      else openThreads();
    } catch (error) { showFeedback(error.message, true); }
  });
}

function buildSheetModeSwitch() {
  const controls = document.createDocumentFragment();
  controls.append(machines.tabs());
  const clients = pickerClients();
  if (clients.entries.length) controls.append(buildClientTabs(clients, false));
  return controls;
}

// Only replace the persistent row when the computer, selection or labels
// change. Background title updates must preserve focus and horizontal scroll.
let sidebarClientKey;
function syncSidebarClients() {
  if (sidebar.hidden) return;
  const clients = pickerClients();
  const key = JSON.stringify([hostGeneration, clients.active,
    clients.entries.map(({ id, client, label, accountLabel }) => [id, client, label, accountLabel])]);
  if (key === sidebarClientKey) return;
  sidebarClientKey = key;
  const previous = sidebar.querySelector(':scope > .client-tabs');
  const focused = previous?.contains(document.activeElement);
  previous?.remove();
  if (!clients.entries.length) return;
  const bar = buildClientTabs(clients, true);
  byId('sidebar-content').before(bar);
  if (focused) bar.querySelector('[tabindex="0"]')?.focus({ preventScroll: true });
}

function openThreads(preferredWorkspace) {
  if (!activeAgent) return showClientPicker();
  mountThreadBrowser(showSheet('切换会话 / 工作区', true), { preferredWorkspace });
}

function mountThreadBrowser(content, { inSidebar = false, preferredWorkspace } = {}) {
  const back = inSidebar ? () => sheet.close() : () => openThreads();
  const currentWorkspace = () => threads.find(row => row.id === selected)?.workspaceId;
  const tabPreference = inSidebar ? 'sidebar-tab' : 'thread-tab';
  const defaultTab = inSidebar || machine?.capabilities?.cdp ? 'workspace' : 'recent';
  const tabPrefix = inSidebar ? 'sidebar-tab-' : 'thread-tab-';
  const listId = inSidebar ? 'sidebar-results' : 'thread-results';
  let selection = selected;
  let selectedWorkspace = currentWorkspace();
  const openGroups = new Set([preferredWorkspace ?? selectedWorkspace ?? workspaces[0]?.id]);
  const fullGroups = new Set();
  let quick, quickController;
  const showThread = row => {
    const index = quick?.groups?.findIndex(group => group.id === row.id && group.agent === activeAgent);
    if (index >= 0 && searchValid(quick)) return openSearchHit(quick, index);
    clearSearchJump();
    rememberResult(row.id, row.resultAt);
    if (!inSidebar) sheet.close();
    if (activeAgent === 'codex' && desktopWindows.supports('codex')) {
      return void desktopWindows.enter('codex', row.id, { switching: true });
    }
    if (viewOnly || row.id !== selected || !historyFeed || state?.connection !== 'live') select(row.id, { focusDesktop: true });
    else {
      focusCodexWindow();
      sidebarBrowser?.update();
    }
  };
  const makeThread = row => threadRow(row, showThread, back);
  const createThread = id => openCreate('thread', id, inSidebar);
  const actions = element('div', '', 'thread-create-actions');
  if (agentCapabilities().createThread !== false) {
    const createBtn = sheetAction('chat-plus', '新建会话', () => createThread(preferredWorkspace ?? currentWorkspace()));
    if (inSidebar) createBtn.classList.add('sidebar-action-primary');
    actions.append(createBtn);
  }
  if (agentCapabilities().createWorkspace !== false) {
    actions.append(sheetAction('folder-plus', '新建工作区', () => openCreate('workspace', undefined, inSidebar)));
  }
  const desktopActions = element('details', '', 'desktop-actions');
  const summary = element('summary', '', 'sheet-action');
  summary.append(icon('computer'), element('span', '电脑操作'), icon('chevron-down'));
  const utilityContainer = element('div', '', inSidebar ? 'sidebar-footer' : 'desktop-action-list');
  desktopActions.append(summary, utilityContainer);
  function utility(glyph, label, activate, compact) {
    const action = sheetAction(glyph, label, activate);
    if (inSidebar && compact) {
      action.title = label;
      action.setAttribute('aria-label', label);
      action.append(element('span', compact, 'compact-label'));
    }
    utilityContainer.append(action);
  }
  utility('settings', '连接能力', () => void openCapabilities());
  if (activeAgent === 'codex' && (state?.cdp || machine?.capabilities?.cdp || agentCapabilities().cdp)) {
    utility('refresh', '同步电脑当前会话', () => {
      if (!inSidebar) sheet.close();
      void syncCodexWindow();
    }, '同步会话');
  }
  if (agentCapabilities().remoteControl) {
    utility('computer', '远程画面', () => openRemote());
    if (activeAgent === 'codex' && selected) {
      utility('hand', '处理桌面弹窗', () => showDesktopPrompt(selected), '处理弹窗');
    }
  }
  const tabs = element('div', '', 'thread-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', '会话分组');
  let group = preferredWorkspace || preference(tabPreference, defaultTab) === 'workspace' ? 'workspace' : 'recent';
  const tabButtons = new Map();
  for (const [key, label] of [['recent', '最近会话'], ['workspace', '按工作区']]) {
    const button = element('button', label);
    button.type = 'button';
    button.id = tabPrefix + key;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', listId);
    if (key === 'recent') button.title = '最近会话';
    button.addEventListener('click', () => changeGroup(key));
    tabs.append(button);
    tabButtons.set(key, button);
  }
  tabs.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 'recent' : event.key === 'End' ? 'workspace' : group === 'recent' ? 'workspace' : 'recent';
    changeGroup(next);
    tabButtons.get(next).focus();
  });
  function changeGroup(next) {
    group = next;
    savePreference(tabPreference, group);
    list.scrollTop = 0;
    filter();
  }
  const field = element('div', '', 'search-row');
  field.append(icon('search'));
  const query = element('input');
  query.type = 'search';
  query.setAttribute('aria-label', '搜索会话或工作区');
  query.placeholder = '搜索会话或工作区';
  const reload = element('button', '', 'thread-refresh');
  reload.type = 'button';
  reload.title = '刷新会话和工作区';
  reload.setAttribute('aria-label', reload.title);
  const reloadLabel = element('span', '刷新');
  reload.append(icon('refresh'), reloadLabel);
  field.append(query, reload);
  const list = element('div');
  list.id = listId;
  list.className = 'thread-results';
  list.setAttribute('role', 'tabpanel');
  const listError = element('p', '', 'subtext');
  listError.setAttribute('role', 'status');
  listError.hidden = true;
  function groupRow(workspace, rows, searching) {
    const group = element('section', '', 'workspace-group');
    const header = element('div', '', 'workspace-group-header');
    const ids = [workspace.id, ...(workspace.aliases ?? [])];
    const expanded = ids.some(id => openGroups.has(id)) || searching;
    header.dataset.open = expanded;
    const toggle = element('button', '', 'workspace-toggle');
    toggle.type = 'button';
    toggle.dataset.navKey = 'workspace-' + workspace.id;
    toggle.setAttribute('aria-expanded', String(expanded));
    const title = element('span', workspace.name);
    title.title = workspace.name;
    bindInlineTranslation(title, workspace.name, 'workspaces', 'workspace');
    toggle.append(icon(expanded ? 'folder-open' : 'folder'), title);
    if (workspace.path) {
      const path = element('small', workspace.path);
      path.title = workspace.path;
      toggle.append(path);
    }
    toggle.append(icon('chevron-down'));
    toggle.addEventListener('click', () => {
      if (ids.some(id => openGroups.has(id))) ids.forEach(id => openGroups.delete(id));
      else openGroups.add(workspace.id);
      filter();
    });
    header.append(toggle);
    if (workspace.path) {
      header.append(pickerIcon('more', workspace.name + ' 的选项', () =>
        pickerMenu(workspace.name, 'folder', '复制文件夹路径', workspace.path, back, { copy: { workspaceId: workspace.id, root: workspace.path } })));
    }
    if (agentCapabilities().createThread !== false) {
      header.append(pickerIcon('chat-plus', '在 ' + workspace.name + ' 新建会话', () => createThread(workspace.id)));
    }
    group.append(header);
    if (expanded) {
      const children = element('div', '', 'workspace-threads');
      const maximum = Math.max(5, rows.filter(row => row.pinned || row.running).length);
      const expandedList = ids.some(id => fullGroups.has(id)) || searching;
      children.append(...(expandedList ? rows : rows.slice(0, maximum)).map(makeThread));
      if (!rows.length) {
        const empty = machine?.capabilities?.cdp ? '桌面侧栏当前未显示该工作区的会话。' : '暂无会话';
        children.append(element('p', empty, 'subtext'));
      }
      if (rows.length > maximum && !searching) {
        const more = sheetAction('chevron-down', expandedList ? '收起' : '展开更多', () => {
          if (expandedList) ids.forEach(id => fullGroups.delete(id));
          else fullGroups.add(workspace.id);
          filter();
        });
        more.dataset.navKey = 'more-' + workspace.id;
        children.append(more);
      }
      group.append(children);
    }
    return group;
  }
  function filter() {
    for (const [key, tab] of tabButtons) {
      tab.setAttribute('aria-selected', String(key === group));
      tab.tabIndex = key === group ? 0 : -1;
    }
    list.setAttribute('aria-labelledby', tabPrefix + group);
    const key = query.value.trim().toLowerCase();
    const matches = row => !key || [
      getSearchableText(row.title, 'title'),
      getSearchableText(row.preview, 'title'),
      getSearchableText(row.workspace, 'workspace')
    ].join(' ').toLowerCase().includes(key);
    const pinned = inSidebar ? threads.filter(row => row.pinned && matches(row)).map(row => threadRow(row, showThread, back, true)) : [];
    let rows;
    if (group === 'workspace') {
      const byWorkspace = new Map();
      for (const row of threads) {
        if (!byWorkspace.has(row.workspaceId)) byWorkspace.set(row.workspaceId, []);
        byWorkspace.get(row.workspaceId).push(row);
      }
      rows = workspaces.flatMap(workspace => {
        const matchesWorkspace = !key || [
          getSearchableText(workspace.name, 'workspace'),
          workspace.path
        ].join(' ').toLowerCase().includes(key);
        const candidates = byWorkspace.get(workspace.id) ?? [];
        const children = matchesWorkspace ? candidates : candidates.filter(matches);
        return matchesWorkspace || children.length ? [groupRow(workspace, children, Boolean(key))] : [];
      });
    } else {
      const all = threads.filter(matches);
      const running = all.filter(row => row.running && !row.pinned);
      const recent = all.filter(row => !row.pinned && !row.running).slice(0, 60);
      rows = (inSidebar ? [...running, ...recent] : [...all.filter(row => row.pinned), ...running, ...recent]).map(makeThread);
    }
    const focusKey = list.contains(document.activeElement) && document.activeElement.dataset.navKey;
    const scroll = list.scrollTop;
    if (inSidebar) {
      list.replaceChildren();
      if (pinned.length) list.append(element('h2', '置顶', 'sidebar-section-label'), ...pinned);
      list.append(...rows);
    } else list.replaceChildren(...rows);
    if (!rows.length && !pinned.length) list.append(element('p', '没有匹配的会话', 'subtext'));
    list.scrollTop = scroll;
    if (focusKey) list.querySelector(`[data-nav-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  }
  const fullTextBox = element('div', '', 'fulltext-search-box');
  fullTextBox.hidden = true;
  let fullTextTimer;
  const scopes = element('div', '', 'search-scopes');
  for (const [scope, label] of [['thread', '会话内搜索'], ['global', '全局搜索']]) {
    const button = element('button', label, 'action-button');
    button.type = 'button';
    button.disabled = scope === 'thread' && !selected;
    button.onclick = () => openSearchPage(scope === 'global' && quick?.groups ? quick : newSearch(query.value, scope));
    scopes.append(button);
  }
  query.maxLength = 256;
  query.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    openSearchPage(quick?.groups ? quick : newSearch(query.value));
  });

  async function runFullTextSearch(session, signal) {
    if (signal.aborted || !query.isConnected || !searchValid(session)) return;
    fullTextBox.hidden = false;
    fullTextBox.replaceChildren(element('p', '正在搜索全部会话…', 'subtext'));
    try {
      const result = await searchMessages(session, signal);
      if (signal.aborted || !query.isConnected || !searchValid(session)) return;
      quick = Object.assign(session, result);
      const all = element('button', '查看全部结果', 'action-button');
      all.type = 'button';
      all.onclick = () => openSearchPage(session);
      const head = element('div', '', 'search-group-head');
      head.append(element('strong', resultCount(session)), all);
      fullTextBox.replaceChildren(head);
      for (const [index, group] of session.groups.slice(0, 3).entries()) {
        const btn = element('button', '', 'fulltext-hit');
        btn.type = 'button';
        const title = element('strong', group.title || '未命名会话');
        bindInlineTranslation(title, title.textContent, 'titles', 'title');
        btn.append(title, previewText(group.hits[0], 'small'));
        btn.onclick = () => openSearchHit(session, index);
        fullTextBox.append(btn);
      }
      if (session.unsupported) fullTextBox.hidden = true;
    } catch (error) {
      if (!signal.aborted && query.isConnected) fullTextBox.replaceChildren(element('p', error.message, 'subtext'));
    }
  }

  function resetQuick() {
    clearTimeout(fullTextTimer);
    quickController?.abort();
    quick = undefined;
    fullTextBox.hidden = true;
    fullTextBox.replaceChildren();
  }
  query.addEventListener('input', event => {
    resetQuick();
    list.scrollTop = 0;
    filter();
    if (!event.isComposing && query.value.trim()) {
      const session = newSearch(query.value);
      quickController = new AbortController();
      const { signal } = quickController;
      fullTextTimer = setTimeout(() => void runFullTextSearch(session, signal), 350);
    }
  });
  let signature;
  function update() {
    const workspace = currentWorkspace();
    scopes.firstElementChild.disabled = !selected;
    if (quick && !searchValid(quick)) resetQuick();
    const changed = selection !== selected || selectedWorkspace !== workspace;
    const expand = changed && workspace && !openGroups.has(workspace);
    selection = selected;
    selectedWorkspace = workspace;
    if (expand) openGroups.add(workspace);
    const next = JSON.stringify([threads, workspaces]);
    if (next !== signature || (expand && group === 'workspace')) {
      signature = next;
      filter();
    } else if (changed) {
      for (const button of list.querySelectorAll('.thread-row')) {
        const key = button.dataset.navKey;
        const current = key === 'thread-' + selected || key === 'pinned-' + selected;
        if (current !== (button.getAttribute('aria-current') === 'true')) button.setAttribute('aria-current', String(current));
      }
    }
  }
  async function refreshThreads(manual = false) {
    if (reload.disabled) return;
    reload.disabled = true;
    if (manual) reloadLabel.textContent = '刷新中';
    listError.hidden = true;
    try {
      await loadThreads();
      if (list.isConnected) update();
    } catch (error) {
      if (error.status === 401 && !threadTrigger.disabled) requirePairing('配对已失效，请重新配对。');
      listError.textContent = error.message;
      listError.hidden = false;
    }
    finally {
      reload.disabled = false;
      reloadLabel.textContent = '刷新';
    }
  }
  reload.addEventListener('click', () => void refreshThreads(true));
  if (inSidebar) {
    const tools = element('div', '', 'sidebar-tools');
    tools.append(field, tabs, scopes);
    if (actions.childElementCount) tools.append(actions);
    tools.append(listError);
    content.append(tools, desktopActions, fullTextBox, list);
  } else {
    actions.append(desktopActions);
    content.append(buildSheetModeSwitch(), field, tabs, scopes, actions, fullTextBox, list, listError);
    dismissSheetContent = resetQuick;
  }
  update();
  if ((!inSidebar || threadsReadAt) && Date.now() - threadsReadAt > 5000) void refreshThreads();
  const refreshTimer = setInterval(() => {
    if (inSidebar) {
      if (!sidebar.hidden && conversationMode === 'codex' && !sheet.open && !document.hidden) void refreshThreads();
    } else if (!list.isConnected || !sheet.open) clearInterval(refreshTimer);
    else if (!document.hidden) void refreshThreads();
  }, 4000);
  return {
    update,
    dispose() {
      clearInterval(refreshTimer);
      resetQuick();
      content.replaceChildren();
    },
    refreshView() {
      filter();
    },
    revealWorkspace(id) {
      query.value = '';
      resetQuick();
      openGroups.add(id);
      changeGroup('workspace');
      list.querySelector(`[data-nav-key="${CSS.escape('workspace-' + id)}"]`)?.scrollIntoView({ block: 'nearest' });
    }
  };
}

// The conversation picker shares its dialog with other sheets. Only the
// picker uses this CSS variable. Remember a viewport fraction on this client.
function installThreadSheetResize(handle) {
  if (!handle) return;
  const key = 'thread-sheet-height';
  const min = 35, max = 98;
  const saved = Number(preference(key, ''));
  let preferred = saved >= min && saved <= max ? saved : undefined;
  let drag;
  const height = () => sheet.getBoundingClientRect().height;
  function apply(percent) {
    if (percent === undefined) return sheet.style.removeProperty('--thread-sheet-height');
    sheet.style.setProperty('--thread-sheet-height', 'calc(var(--ui-height) * ' + percent / 100 + ')');
  }
  function remember(percent) {
    preferred = Math.min(max, Math.max(min, Math.round(percent * 10) / 10));
    apply(preferred);
    savePreference(key, preferred);
  }
  apply(preferred);
  handle.setAttribute('aria-valuemin', min);
  handle.setAttribute('aria-valuemax', max);
  new ResizeObserver(() => {
    if (!handle.offsetHeight) return;
    const percent = Math.round(100 * height() / innerHeight);
    handle.setAttribute('aria-valuenow', percent);
    handle.setAttribute('aria-valuetext', percent + '%');
  }).observe(sheet);
  function cancel() {
    if (!drag) return;
    const { id } = drag;
    drag = undefined;
    handle.classList.remove('is-dragging');
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    apply(preferred);
  }
  handle.addEventListener('pointerdown', event => {
    if (drag || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('is-dragging');
    // Wide layouts center the dialog, so both edges move equally.
    drag = { id: event.pointerId, y: event.clientY, height: height(), factor: matchMedia('(min-width: 680px)').matches ? 2 : 1 };
  });
  handle.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const delta = drag.y - event.clientY;
    if (drag.percent === undefined && Math.abs(delta) < 3) return;
    drag.percent = Math.max(min, Math.min(max, 100 * (drag.height + delta * drag.factor) / innerHeight));
    apply(drag.percent);
  });
  handle.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    if (drag.percent !== undefined) remember(drag.percent);
    cancel();
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    handle.addEventListener(type, event => { if (event.pointerId === drag?.id) cancel(); });
  }
  sheet.addEventListener('close', cancel);
  handle.addEventListener('keydown', event => {
    if (drag) return;
    const current = 100 * height() / innerHeight;
    const target = { ArrowUp: current + 5, ArrowDown: current - 5, Home: min, End: max }[event.key];
    if (typeof target !== 'number') return;
    event.preventDefault();
    remember(target);
  });
}
installThreadSheetResize(byId('thread-sheet-resizer'));

const storedSidebarWidth = Number(preference('sidebar-width', ''));
let preferredSidebarWidth = Number.isFinite(storedSidebarWidth) && storedSidebarWidth > 0 ? storedSidebarWidth : undefined;
let sidebarDrag;

function sidebarWidthLimits() {
  const min = parseFloat(getComputedStyle(shell).getPropertyValue('--sidebar-min-width'));
  const inset = parseFloat(getComputedStyle(sidebar).paddingLeft);
  const chatInset = parseFloat(getComputedStyle(viewport).paddingRight);
  const max = Math.max(min, Math.min(520, Math.floor(shell.clientWidth - inset - chatInset - 420)));
  return { min, max, inset };
}

function applySidebarWidth(width, { min, max, inset } = sidebarWidthLimits()) {
  if (width === undefined) {
    shell.style.removeProperty('--sidebar-width');
    width = Math.round(sidebar.getBoundingClientRect().width / pageScale - inset);
  } else {
    width = Math.max(min, Math.min(max, Math.round(width)));
    shell.style.setProperty('--sidebar-width', width + 'px');
  }
  sidebarResizer.setAttribute('aria-valuemin', min);
  sidebarResizer.setAttribute('aria-valuemax', max);
  sidebarResizer.setAttribute('aria-valuenow', width);
  sidebarResizer.setAttribute('aria-valuetext', width + ' 像素');
  return width;
}

function restoreChatLayout(stick) {
  sizeInput();
  if (stick) scrollToEnd();
}

function resizeSidebar(width, limits) {
  const stick = byId('latest').hidden;
  const applied = applySidebarWidth(width, limits);
  restoreChatLayout(stick);
  return applied;
}

function rememberSidebarWidth(width) {
  preferredSidebarWidth = width;
  savePreference('sidebar-width', String(width));
}

function clearSidebarDrag() {
  const drag = sidebarDrag;
  if (!drag) return;
  sidebarDrag = undefined;
  cancelAnimationFrame(drag.frame);
  sidebarResizer.classList.remove('is-dragging');
  if (sidebarResizer.hasPointerCapture(drag.id)) sidebarResizer.releasePointerCapture(drag.id);
  return drag;
}

sidebarResizer.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || sidebarDrag) return;
  event.preventDefault();
  sidebarResizer.setPointerCapture(event.pointerId);
  sidebarResizer.classList.add('is-dragging');
  sidebarDrag = {
    id: event.pointerId, start: event.clientX, x: event.clientX, frame: 0,
    width: Number(sidebarResizer.getAttribute('aria-valuenow')), limits: sidebarWidthLimits()
  };
});
sidebarResizer.addEventListener('pointermove', event => {
  const drag = sidebarDrag;
  if (event.pointerId !== drag?.id) return;
  drag.x = event.clientX;
  if (drag.frame) return;
  drag.frame = requestAnimationFrame(() => {
    drag.frame = 0;
    resizeSidebar(drag.width + (drag.x - drag.start) / pageScale, drag.limits);
  });
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  sidebarResizer.addEventListener(type, event => {
    if (event.pointerId !== sidebarDrag?.id) return;
    const drag = clearSidebarDrag();
    if (type === 'pointerup' && Math.abs(event.clientX - drag.start) >= 2) {
      const width = resizeSidebar(drag.width + (event.clientX - drag.start) / pageScale, drag.limits);
      if (width !== drag.width) {
        rememberSidebarWidth(width);
        return;
      }
    }
    resizeSidebar(preferredSidebarWidth);
  });
}
sidebarResizer.addEventListener('keydown', event => {
  if (sidebarDrag || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const limits = sidebarWidthLimits();
  const current = Number(sidebarResizer.getAttribute('aria-valuenow'));
  const targets = { ArrowLeft: current - 16, ArrowRight: current + 16, Home: limits.min, End: limits.max };
  const applied = resizeSidebar(targets[event.key], limits);
  if (applied !== current) rememberSidebarWidth(applied);
});

function syncSidebar() {
  clearSidebarDrag();
  const available = wideLayout.matches && !threadTrigger.disabled && Boolean(activeAgent || conversationMode === 'chatgpt');
  const expanded = available && preference('sidebar', 'expanded') === 'expanded';
  const stick = byId('latest').hidden;
  sidebar.hidden = !expanded;
  sidebarResizer.hidden = !expanded;
  sidebarShow.hidden = !available || expanded;
  sidebarShow.setAttribute('aria-expanded', String(expanded));
  sidebarHide.setAttribute('aria-expanded', String(expanded));
  shell.classList.toggle('with-sidebar', expanded);
  if (expanded) {
    applySidebarWidth(preferredSidebarWidth);
    syncSidebarClients();
    if (conversationMode === 'chatgpt') {
      if (!hasChatgptSidebar) {
        chatgpt.mountSidebar(byId('chatgpt-sidebar-content'));
        hasChatgptSidebar = true;
      }
    } else {
      sidebarBrowser ??= mountThreadBrowser(byId('sidebar-content'), { inSidebar: true });
      sidebarBrowser.update();
    }
  }
  restoreChatLayout(stick);
}

function watchSidebarWidth() {
  wideLayout?.removeEventListener('change', syncSidebar);
  wideLayout = matchMedia(`(min-width: ${700 * pageScale}px)`);
  wideLayout.addEventListener('change', syncSidebar);
}

watchSidebarWidth();
let layoutWidth = window.innerWidth;
window.addEventListener('resize', () => {
  // Android animates the keyboard with a series of height-only resizes.
  if (layoutWidth === window.innerWidth && autoSizeInput) {
    if (byId('latest').hidden) scrollToEnd();
    return;
  }
  layoutWidth = window.innerWidth;
  clearSidebarDrag();
  if (!sidebar.hidden && wideLayout.matches) resizeSidebar(preferredSidebarWidth);
  else restoreChatLayout(byId('latest').hidden);
});
sidebarShow.addEventListener('click', () => {
  savePreference('sidebar', 'expanded');
  syncSidebar();
  sidebarHide.focus();
});
sidebarHide.addEventListener('click', () => {
  savePreference('sidebar', 'collapsed');
  syncSidebar();
  sidebarShow.focus();
});

function workspacePicker(workspaceId) {
  const node = element('div', '', 'create-field workspace-picker');
  const label = element('span', '工作区');
  label.id = 'create-workspace-label';
  const options = [{ id: '', name: '默认目录', path: agentCapabilities().cli ? '使用本机用户主目录' : '使用 MORAI 启动目录' }, ...workspaces];
  let selected = options.find(row => row.id === workspaceId || row.aliases?.includes(workspaceId)) ?? options[0];
  const value = element('input');
  value.type = 'hidden';
  value.name = 'workspaceId';
  const toggle = element('button', '', 'workspace-choice workspace-choice-trigger');
  toggle.type = 'button';
  toggle.setAttribute('aria-labelledby', 'create-workspace-label create-workspace-value');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'create-workspace-choices');
  const panel = element('div', '', 'workspace-picker-panel');
  panel.id = 'create-workspace-choices';
  panel.hidden = true;
  const searchBar = element('div', '', 'search-row workspace-choice-search');
  const search = element('input');
  search.type = 'search';
  search.placeholder = '搜索名称或目录';
  search.setAttribute('aria-label', '搜索工作区');
  searchBar.append(icon('search'), search);
  const list = element('div', '', 'workspace-choice-list');
  panel.append(searchBar, list);

  function choice(button, option, trigger = false) {
    const detail = element('span', '', 'workspace-choice-text');
    const name = element('strong', option.name);
    if (trigger) name.id = 'create-workspace-value';
    const folder = element('span', '', 'workspace-choice-icon');
    folder.append(icon('folder'));
    detail.append(name);
    if (option.path) {
      const path = element('small', option.path, 'workspace-choice-path');
      path.title = option.path;
      detail.append(path);
    }
    button.replaceChildren(folder, detail);
    if (trigger) button.append(icon('chevron-down'));
    else if (option.id === selected.id) button.append(icon('check'));
  }

  function togglePanel(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
      search.value = '';
      filter();
      if (desktopKeyboard.matches) search.focus();
    } else {
      toggle.focus();
    }
  }

  function filter() {
    const query = search.value.trim().toLowerCase();
    const choices = options.filter(option => [option.name, option.path].join(' ').toLowerCase().includes(query));
    list.replaceChildren(...choices.map(option => {
      const button = element('button', '', 'workspace-choice');
      button.type = 'button';
      button.setAttribute('aria-pressed', String(option.id === selected.id));
      choice(button, option);
      button.addEventListener('click', () => {
        selected = option;
        value.value = option.id;
        choice(toggle, selected, true);
        value.dispatchEvent(new Event('input', { bubbles: true }));
        togglePanel(false);
      });
      return button;
    }));
    if (!choices.length) list.append(element('p', '没有匹配的工作区', 'subtext'));
    list.scrollTop = 0;
  }

  toggle.addEventListener('click', () => togglePanel(panel.hidden));
  search.addEventListener('input', event => {
    event.stopPropagation();
    filter();
  });
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter') event.preventDefault();
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      list.querySelector('button')?.focus();
    }
  });
  node.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || panel.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    togglePanel(false);
  });
  value.value = selected.id;
  choice(toggle, selected, true);
  node.append(label, value, toggle, panel);
  return { node, value };
}

function computerFolderPicker(field, nameField, remoteBrowse, onChoose) {
  const toggle = sheetAction('folder-open', '选择电脑上的文件夹', () => {
    if (!panel.hidden) return hide();
    panel.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    void browse(field.value.trim() || null);
  });
  const panel = element('section', '', 'workspace-picker-panel computer-folder-picker');
  panel.id = 'computer-folder-picker';
  panel.hidden = true;
  panel.setAttribute('aria-label', '电脑上的文件夹');
  toggle.setAttribute('aria-controls', panel.id);
  toggle.setAttribute('aria-expanded', 'false');
  const toolbar = element('div', '', 'computer-folder-toolbar');
  const up = pickerIcon('arrow-up', '返回上一级', () => void browse(directory?.parent ?? null));
  const address = element('span', '这台电脑');
  toolbar.append(up, address);
  const list = element('div', '', 'workspace-choice-list');
  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  const choose = element('button', '使用此文件夹', 'action-button primary');
  choose.type = 'button';
  choose.addEventListener('click', () => {
    if (!directory?.path) return;
    field.value = directory.path;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    if (nameField && !nameField.value.trim()) {
      const folderName = directory.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
      if (folderName) {
        nameField.value = folderName.slice(0, 80);
        nameField.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    hide();
    toggle.focus({ preventScroll: true });
    onChoose?.(directory.path);
  });
  panel.append(toolbar, status, list, choose);
  let directory;
  let pending;
  function hide() {
    pending?.abort();
    pending = undefined;
    panel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
  }
  async function browse(path) {
    pending?.abort();
    path = folderPath(path) || path;
    const abort = new AbortController();
    pending = abort;
    const timer = setTimeout(() => abort.abort(), 10_000);
    const current = () => pending === abort && panel.isConnected && !panel.hidden;
    address.textContent = path ?? '这台电脑';
    status.textContent = '正在读取文件夹…';
    status.hidden = false;
    up.disabled = true;
    choose.hidden = true;
    list.replaceChildren();
    try {
      const result = remoteBrowse ? await remoteBrowse(path) : await request('/api/workspaces/folders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }),
        signal: abort.signal
      });
      if (!current()) return;
      directory = { ...result, path: folderPath(result.path) || result.path };
      address.textContent = directory.path ?? '这台电脑';
      up.disabled = !result.path;
      choose.hidden = !result.path;
      for (const folder of result.folders) {
        const row = element('button', '', 'workspace-choice');
        row.type = 'button';
        row.append(icon(result.path ? 'folder' : 'computer'), element('span', folder.name), icon('chevron-right'));
        row.addEventListener('click', () => void browse(folder.path));
        list.append(row);
      }
      list.scrollTop = 0;
      status.textContent = result.folders.length ? '' : '这里没有子文件夹。';
      status.hidden = result.folders.length > 0;
    } catch (error) {
      if (!current()) return;
      directory = undefined;
      status.textContent = abort.signal.aborted ? '读取文件夹超时，请重试。' : error.message;
      up.disabled = error.status === 403;
    } finally { clearTimeout(timer); }
  }
  return [toggle, panel];
}

function openCreate(kind, workspaceId, fromSidebar) {
  const project = kind === 'workspace';
  if (!project && activeAgent === 'codex' && desktopWindows.needsWindow('codex')) {
    return void desktopWindows.enter('codex', undefined, { ready: () => openCreate(kind, workspaceId, fromSidebar) });
  }
  const caption = project ? '新建工作区' : '新建会话';
  const content = showSheet(caption, false, fromSidebar ? undefined : () => openThreads(workspaceId));
  const form = element('form', '', 'create-form');
  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  const name = element('input');
  name.type = 'text';
  name.required = project;
  name.maxLength = 80;
  name.placeholder = project ? '工作区名称' : '会话名称（可选）';
  function field(label, control) {
    const row = element('label', '', 'create-field');
    control.setAttribute('aria-label', label);
    row.append(element('span', label), control);
    form.append(row);
  }
  field(project ? '工作区名称' : '会话名称', name);
  let path;
  let createFolder;
  let workspace;
  if (project) {
    path = element('input');
    path.type = 'text';
    path.required = true;
    path.placeholder = machine?.platform === 'darwin' ? '/Users/你的用户名/Projects/demo' : 'D:\\Projects\\demo';
    path.autocapitalize = 'off';
    path.spellcheck = false;
    field('电脑上的文件夹路径', path);
    form.append(...computerFolderPicker(path, name));
    createFolder = element('input');
    createFolder.type = 'checkbox';
    const option = element('label', '', 'create-option');
    option.append(createFolder, element('span', '路径不存在时创建文件夹'));
    form.append(option);
  } else {
    const picker = workspacePicker(workspaceId);
    workspace = picker.value;
    form.append(picker.node);
  }
  const submit = element('button', caption, 'action-button primary');
  submit.type = 'submit';
  const buttons = element('div', '', 'create-form-actions');
  buttons.append(pickerIcon('chevron-down', '返回会话列表', () => {
    if (fromSidebar) sheet.close();
    else openThreads();
  }), submit);
  form.append(status, buttons);
  content.append(form);
  let requestId;
  form.addEventListener('input', () => { if (!submit.disabled) requestId = undefined; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    requestId ??= [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    submit.disabled = true;
    status.textContent = '正在创建…';
    const body = { requestId, name: name.value, ...(project
      ? { path: path.value, createFolder: createFolder.checked } : { workspaceId: workspace.value }) };
    if (!project && usesCodexWindows()) body.windowClient = codexWindowClient();
    if (!project && keepCodexWindow()) body.separateWindow = true;
    try {
      const result = await api(agentBase() + (project ? '/workspaces' : '/threads'), body);
      if (!project) {
        // The desktop index may lag behind a successful creation. Open the
        // confirmed id immediately and refresh the sidebar independently.
        if (form.isConnected && sheet.open) {
          sheet.close();
          select(result.threadId, { focusDesktop: true });
          if (result.defaultsWarning) showFeedback('会话已创建。' + result.defaultsWarning, true);
        }
        threadsReadAt = 0;
        void loadThreads({ signal: AbortSignal.timeout?.(15_000) }).then(() => {
          if (selected === result.threadId) updateSession();
        }).catch(() => {}); // The next list refresh can retry without creating another thread.
        return;
      }
      await loadThreads();
      if (!form.isConnected || !sheet.open) return;
      if (fromSidebar && !sidebar.hidden) {
        sheet.close();
        sidebarBrowser.revealWorkspace(result.workspaceId);
      } else {
        savePreference('thread-tab', 'workspace');
        openThreads(result.workspaceId);
      }
    } catch (error) { status.textContent = error.message; }
    finally { submit.disabled = false; }
  });
}

function setting(label, key, entries, fallback) {
  const row = element('label', label, 'setting-row');
  const control = element('select');
  control.id = 'config-' + key;
  control.setAttribute('aria-label', label);
  for (const [value, name] of entries) control.add(new Option(name, value));
  control.value = preference(key, fallback);
  control.addEventListener('change', () => {
    savePreference(key, control.value);
    syncPreferences();
    updateSend();
  });
  row.append(control);
  return row;
}

const configPage = byId('configuration');
let chooseThreadOnReturn = false;
const gettingStarted = installGettingStarted({
  clients: () => paired ? selectedClients().map(entry => [entry.label || entry.id, entry.accountLabel].filter(Boolean).join(' · ')) : [],
  choose: showClientPicker, configure: openFullConfiguration, shares: manageShareLinks,
  navigate: id => configuration.navigate(id),
  openThreads() {
    chooseThreadOnReturn = true;
    byId('config-back').click();
  }
});
function browserSettings(restored) {
  const result = {};
  const keys = { clients: clientListKey(machine?.id || ''), locks: 'morai:quick-locks:v1:' + settingsPlatform,
    shortcuts: 'morai:quick-settings:v1:' + settingsPlatform };
  for (const [name, key] of Object.entries(keys)) {
    try {
      if (Array.isArray(restored?.[name]) && (name !== 'shortcuts' || !isFollowingSetting('quick-settings'))) {
        localStorage.setItem(key, JSON.stringify(restored[name]));
      }
      const values = JSON.parse(localStorage.getItem(key));
      if (Array.isArray(values)) result[name] = values;
    } catch {}
  }
  if (restored?.clients) clientLists.delete(keys.clients);
  return result;
}

const pageIdle = () => !document.hidden && !document.querySelector('dialog[open]') &&
    !state?.active && !posting && !voice.busy && !copyTasks.activeCount() && !getDownloadsSnapshot().activeCount && !input.value &&
    !attachments.length && !references.length && !preparingAttachments.size &&
    !queuedSendRows.some(row => ['queued', 'sending', 'uncertain'].includes(row.status)) &&
    ![...drafts.values()].some(draft => draft.text || draft.attachments?.length || draft.references?.length) &&
    !document.activeElement?.matches('input,textarea,[contenteditable=true]');
const updateIdle = () => paired && pageIdle();
let androidPage;
// Keep Android update discovery active even when settings are never opened.
const updates = installUpdatePanel(api, { getMachineId: voiceMachineId, connected: () => paired, idle: updateIdle,
  getAndroidPage: () => androidPage });
let settingsInstance, settingsPromise;
const setNavOpen = installSettingsMenu();
byId('config-nav').addEventListener('click', event => {
  if (settingsInstance || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const link = event.target.closest('a[href^="#"]');
  if (!link || link.hidden) return;
  event.preventDefault();
  setNavOpen(false);
  configuration.navigate(link.hash.slice(1));
});
function loadSettings() {
  settingsPromise ??= import('./configuration.js?v=diagnostics-1').then(module => {
    settingsInstance = module.installConfiguration(api, configurationOptions);
    return settingsInstance;
  }).catch(error => {
    settingsPromise = undefined;
    if (!configPage.hidden) showAppToast({ kind: 'error', title: '设置加载失败，请重新打开', detail: localizeError(error) });
  });
  return settingsPromise;
}
const configuration = {
  resetUpdates: updates.reset,
  refreshVoice: () => settingsInstance?.refreshVoice(),
  highlightPoolAccount: () => settingsInstance?.highlightPoolAccount(),
  close() { setNavOpen(false); settingsInstance?.close(); },
  open() {
    setNavOpen(false);
    if (settingsInstance) return settingsInstance.open();
    void loadSettings().then(panel => { if (!configPage.hidden) panel?.open(); });
  },
  navigate(id) {
    if (settingsInstance) return settingsInstance.navigate(id);
    void loadSettings().then(panel => { if (!configPage.hidden) panel?.navigate(id); });
  }
};
const configurationOptions = {
  setNavOpen,
  showDiagnostics: open => conversationActivity?.showDiagnostics(open ? byId('config-log-content') : null),
  updates,
  getAndroidPage: () => androidPage,
  getPoolAccount: client => activeAgent === client + '-pool' && selected && selected === state?.threadId
    ? sessionAccount(state) : undefined,
  getMachineId: voiceMachineId,
  getDefaultKey: activeDefaultKey,
  updateReady: () => paired,
  updateIdle,
  useVoice3: () => machine?.capabilities?.voice3 === true,
  readRoute: () => machine?.capabilities?.voiceRoute,
  readPhone: () => phoneSpeech?.mode || (useDictation() ? 'system' : 'host'),
  refreshPhone: route => phoneSpeech?.refreshHost?.(route),
  flushPreferences: flushUiPreferencesToHost,
  browserSettings,
  async onTransferApplied(result) {
    const restore = result?.applied?.includes('settings');
    if (restore && !isFollowingSetting('pet-skin')) await loadCustomPets();
    await syncUiPreferencesFromHost({ restore });
    if (result?.browser) {
      browserSettings(result.browser);
      window.dispatchEvent(new Event('morai-browser-restored'));
      window.dispatchEvent(new Event('morai-preferences'));
    }
    await refreshClients();
    updateVoiceButton();
  },
  onAccountLogin(id) {
    allQuotasRefresh++;
    agentQuotas.delete(id);
    if (id === activeAgent) void refreshQuota(true);
  },
  onAgentsChanged(nextAgents, showId) {
    if (!machine || !Array.isArray(nextAgents)) return;
    machine.agents = nextAgents;
    if (showId?.endsWith('-pool') && machine.id && agentInfo(showId)) {
      const key = clientListKey();
      visibleClients();
      const chosen = clientLists.get(key);
      chosen.add(showId);
      try { localStorage.setItem(key, JSON.stringify([...chosen])); } catch {}
      if (activeAgent === showId) poolOrderSaved();
      else agentQuotas.delete(showId);
    }
    reconcileClients();
  }
};
if (location.pathname === '/settings') await loadSettings();
const resetScale = byId('config-reset-scale');
const pageScaleControl = byId('config-page-scale');
const textScaleControl = byId('config-text-scale');

function syncScaleReset() {
  resetScale.disabled = (pageScaleControl.disabled || pageScaleControl.valueAsNumber === defaultPagePercent) &&
    (textScaleControl.disabled || textScaleControl.valueAsNumber === 100);
}
const scaleLocks = new MutationObserver(syncScaleReset);
function bindDisplayScale(control, key, initial, { baseline = 100, defaultValue = 100, onApply } = {}) {
  const output = control.parentElement.querySelector('output');
  control.parentElement.append(settingLock(key, control.labels[0].textContent, control));
  scaleLocks.observe(control, { attributes: true, attributeFilter: ['disabled'] });
  function render() {
    output.value = control.value + '%';
    control.setAttribute('aria-valuetext', output.value);
  }
  function apply(resetting = false) {
    if (isSettingLocked(key)) return;
    if (resetting) control.value = String(defaultValue);
    const effectivePercent = control.valueAsNumber * baseline / 100;
    const scale = effectivePercent / 100;
    document.documentElement.style.setProperty('--' + key, scale);
    if (resetting) removePreference(key);
    else savePreference(key, String(effectivePercent));
    onApply?.(scale);
    render();
    syncScaleReset();
  }
  control.value = String(initial);
  render();
  control.addEventListener('input', render);
  // Keep the slider track stationary while dragging, then apply the new layout on release.
  control.addEventListener('change', () => apply(false));
  return () => apply(true);
}

const resetPageScale = bindDisplayScale(pageScaleControl, 'page-scale', initialPagePercent, {
  baseline: pageZoomBaseline,
  defaultValue: defaultPagePercent,
  onApply(scale) {
    pageScale = scale;
    watchSidebarWidth();
    positionSettingsMenu();
  }
});
const resetTextScale = bindDisplayScale(textScaleControl, 'text-scale', initialTextPercent);
syncScaleReset();
resetScale.addEventListener('click', () => { resetPageScale(); resetTextScale(); });

desktopWindows = installDesktopWindows({
  host: () => machine, active: currentClient, api, token: windowToken, windowClient: pageWindowClient,
  showSheet, sheet, element, sheetAction, pickerIcon, android: settingsPlatform === 'android',
  busy: () => posting || voice.localActive || chatgpt.sending || chatgpt.switchingMode,
  chatDraft: () => chatgpt.windowDraft,
  warn: message => showFeedback(message, true),
  activate: (kind, thread, options) => switchAgent(kind, thread, undefined, options)
});

const chatgpt = installChatgpt({
  desktopWindows,
  chooseFolder: chooseAttachmentFolder,
  sheetAction,
  openFollowUps,
  transcribeSpeech,
  voiceOptions,
  voiceMachineId,
  api,
  request,
  showSheet,
  nearEnd,
  scrollToEnd,
  closeSheet: () => { if (sheet.open) sheet.close(); },
  buildModeSwitch: () => buildSheetModeSwitch(),
  openSettings: () => byId('settings-trigger').click(),
  enterToSend,
  getSendBehavior: currentSendBehavior,
  onSelection: () => { if (configPage.hidden && conversationMode === 'chatgpt') syncChatPath(); },
  defaultChatId: (chats, client) => defaultFromActivity(chats,
    rememberedConversation(client ? 'last-chatgpt-' + client : 'last-chatgpt'), currentActivity, 'chatgpt'),
  lastChat: client => rememberedConversation('last-chatgpt-' + client),
  rememberChat: (id, client) => rememberConversation(client ? 'last-chatgpt-' + client : 'last-chatgpt', id || ''),
  onTitle: () => { syncChatModes(); updateSession(); },
  canImport: () => Boolean(selected),
  importLabel: () => '带入 ' + agentLabel(),
  importIntoCodex: chat => {
    if (posting || preparingAttachments.has(selected)) throw new Error('请等待当前会话的附件或消息处理完成。');
    addChatgptAttachment(chat);
    if (machine?.capabilities?.desktopSingleWindow && activeAgent === 'codex') void switchAgent('codex', selected);
    else changeMode('codex');
    showFeedback(`已加入 ChatGPT 对话附件到 ${agentLabel()}。`);
  },
  tts: {
    ...chatTts,
    isAutoSpeak: () => autoSpeakEnabled(),
    canSpeakInBackground: () => isDesktopViewport && autoSpeakEnabled(),
    speak: (id, text) => {
      if (!document.hidden) claimTtsClient(true);
      return chatTts.enqueue(id, text);
    },
    stop: () => pauseTts()
  },
  getMachineCapabilities: () => machine?.capabilities || {},
  onStateChange: next => {
    if (conversationMode === 'chatgpt') {
      readVisibleResult();
      floatingPet.updateFromState(next, { visible: true });
    }
  },
  onExportMarkdown: ({ title, agentLabel, model, rows }) => {
    const md = buildThreadMarkdown({ title, agentLabel, model, rows });
    downloadMarkdownFile(title || 'chatgpt-chat', md);
    showFeedback('已导出 ChatGPT Markdown 对话记录。');
  },
  onShareCard: showConversationShareCard,
  manageShareLinks,
  onHandoff: openThreadHandoff,
  onRename: openRenameConversation,
  onConversationHandoff: ({ threadId, title, model, rows }) => openConversationHandoff({
    threadId, title, sourceAgent: 'chatgpt',
    text: buildThreadMarkdown({ title, model, agentLabel: 'ChatGPT', rows })
  })
});
const desktopDialogs = installDesktopDialogs({
  request, element, icon,
  beforeShow() {
    if (sheet.open && sheet.querySelector('[data-desktop-prompt-fallback]')) sheet.close();
  },
  context() {
    if (!paired || !machine?.capabilities?.desktopDialogs || !configPage.hidden ||
        document.querySelector('dialog[open] .remote-control')) return;
    const chat = conversationMode === 'chatgpt';
    const client = chat ? chatgpt.client || 'chatgpt' : activeAgent;
    if (!client || (chat ? !machine.capabilities.chatgptModes :
      viewOnly || !(agentCapabilities().remoteControl || agentCapabilities().cdp ||
        client === 'codex' && machine.capabilities.remoteControl))) return;
    const threadId = (chat ? chatgpt.id : selected) || '';
    const pin = client !== 'chatgpt' && desktopWindows.header('/api/control/dialog');
    const label = chat ? desktopClient(client)?.label || 'ChatGPT' : agentLabel();
    return { client, threadId, label: [machine.name, label].filter(Boolean).join(' · '),
      key: JSON.stringify([hostGeneration, machine.id, client, threadId, pin]) };
  },
  resume({ threadId }) {
    if (conversationMode === 'chatgpt') chatgpt.dialogClosed();
    else if (threadId && !posting) openThreadStream(threadId);
  }
});
const frameRateSetting = element('label', '显示远程画面帧率', 'setting-row');
const remoteFrameRate = element('input', '', 'setting-switch');
remoteFrameRate.type = 'checkbox';
remoteFrameRate.setAttribute('role', 'switch');
remoteFrameRate.checked = preference('remote-fps-indicator', 'on') === 'on';
remoteFrameRate.addEventListener('change', () => {
  savePreference('remote-fps-indicator', remoteFrameRate.checked ? 'on' : 'off');
});
frameRateSetting.append(remoteFrameRate);
const relayBadgeSetting = element('label', '显示公网连接与延迟角标', 'setting-row');
const relayBadgeSwitch = element('input', '', 'setting-switch');
relayBadgeSwitch.id = 'config-show-relay-badge';
relayBadgeSwitch.type = 'checkbox';
relayBadgeSwitch.setAttribute('role', 'switch');
const syncRelayBadgeControls = () => {
  const active = Boolean(window.__moraiRelay?.active);
  const visible = active ? window.__moraiRelay.isBadgeVisible?.() !== false : false;
  relayBadgeSetting.hidden = !active;
  relayBadgeSwitch.checked = visible;
  const quickRow = byId('quick-relay-badge-row');
  const quickToggle = byId('quick-show-relay-badge');
  if (quickRow) quickRow.hidden = !active;
  if (quickToggle) quickToggle.checked = visible;
};
relayBadgeSwitch.addEventListener('change', () => {
  const visible = relayBadgeSwitch.checked;
  savePreference('show-relay-badge', String(visible));
  window.__moraiRelay?.setBadgeVisible?.(visible);
  showFeedback(visible ? '已显示公网连接角标。' : '已隐藏公网连接角标，可在设置中重新开启。');
});
window.addEventListener('morai:relay-badge-visibility', event => {
  syncRelayBadgeControls();
  if (!applyingRemoteUiPrefs && typeof event?.detail?.visible === 'boolean') {
    queueUiPreferenceSync('show-relay-badge', String(event.detail.visible));
  }
});
relayBadgeSetting.append(relayBadgeSwitch);
syncRelayBadgeControls();
const voiceTriggerSetting = setting('语音触发', 'voice-trigger', [
  ['toggle', '点击开始 / 再点结束'],
  ['hold', '长按说话 / 松开结束']
], 'toggle');
voiceTriggerSetting.querySelector('select')?.addEventListener('change', () => {
  voice.syncTriggerMode();
  updateSend();
  if (!byId('settings-menu')?.hidden) renderSettingsMenu();
});
const voiceDeliverySetting = setting('语音上屏', 'voice-delivery', [
  ['hybrid', '实时预览，结束精修（默认）'],
  ['whole', '整段识别，说完上屏'],
  ['stream', '边说边上屏']
], 'hybrid');
voiceDeliverySetting.querySelector('select')?.addEventListener('change', () => {
  if (!byId('settings-menu')?.hidden) renderSettingsMenu();
});
const voiceLayoutSetting = setting('语音栏位', 'voice-layout', [
  ['single', '单语音键（默认）'],
  ['bar', '独立一行'],
  ['toolbar', '并入下方工具栏']
], 'single');
voiceLayoutSetting.querySelector('select')?.addEventListener('change', () => {
  syncComposerLayout();
  if (!byId('settings-menu')?.hidden) renderSettingsMenu();
});
const voicePolishSetting = setting('整理文字', 'voice-polish', [
  ['button', '显示按钮'], ['auto', '隐藏并自动整理']
], 'button');
function syncVoicePolish() {
  syncComposerLayout();
  chatgpt.refreshVoice();
  if (!byId('settings-menu')?.hidden) renderSettingsMenu();
}
voicePolishSetting.querySelector('select').addEventListener('change', syncVoicePolish);
byId('config-appearance').append(
  setting('外观', 'theme', [['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']], 'light'),
  setting('发送方式', 'enter', [['desktop', '电脑上回车发送'], ['send', '回车发送'], ['button', '点击按钮发送']], 'desktop'),
  setting('运行中发送', 'send-behavior', [['queue', '排队模式'], ['immediate', '引导模式']], 'queue'),
  frameRateSetting,
  relayBadgeSetting
);
byId('config-voice-input').append(
  voiceTriggerSetting, voiceDeliverySetting, voiceLayoutSetting, voicePolishSetting,
  setting('降噪', 'voice-focus', [['standard', '标准'], ['near', '近讲'], ['strong', '强近讲']], 'standard')
);

function syncComposerLayout() {
  const showVoice = preferenceFlag('show-voice');
  const rawLayout = preference('voice-layout', 'single');
  const layout = rawLayout === 'toolbar' || rawLayout === 'bar' || rawLayout === 'single' ? rawLayout : 'single';
  const toolbar = showVoice && layout === 'toolbar';
  const compact = toolbar && !voiceOptions.hidePolishButton();
  voicePolishSetting.hidden = layout === 'single';
  const quickPolish = byId('quick-voice-polish-group')?.closest('.settings-quick-row');
  if (quickPolish) quickPolish.hidden = voicePolishSetting.hidden;
  const composerEl = byId('composer');
  if (composerEl) {
    composerEl.dataset.voiceLayout = layout;
    composerEl.dataset.voiceVisible = String(showVoice);
    composerEl.dataset.voiceOnly = String(toolbar && !compact);
  }
  if (!showVoice) voice.cancel();
  const approvalBtn = byId('approval-trigger');
  const modelBtn = byId('model-trigger');
  const mergedBtn = byId('session-options-trigger');
  const nativeOnly = agentCapabilities().settings === false;
  byId('add-trigger').hidden = agentCapabilities().attachments === false;
  if (approvalBtn) approvalBtn.hidden = compact || nativeOnly;
  if (modelBtn) modelBtn.hidden = compact || nativeOnly;
  if (mergedBtn) {
    mergedBtn.hidden = !compact || nativeOnly;
    const modelText = [byId('model-label')?.textContent, byId('effort')?.textContent, byId('speed')?.hidden ? '' : byId('speed')?.textContent]
      .filter(Boolean).join(' ').trim() || agentLabel();
    const policyText = byId('policy-label')?.textContent || '审批与权限';
    const summary = `模型与审批权限（${modelText} · ${policyText}）`;
    mergedBtn.title = summary;
    mergedBtn.setAttribute('aria-label', summary);
    mergedBtn.dataset.pending = String(Boolean(state?.approvals?.length));
  }
  voice.syncTriggerMode();
  updateSend();
}
syncComposerLayout();

function relayHostParams() {
  const params = new URLSearchParams();
  const hostId = window.__moraiRelay?.getStatus?.()?.hostId;
  if (hostId) params.set('relayHost', hostId);
  return params;
}

function chatPath() {
  const params = relayHostParams();
  if (conversationMode === 'chatgpt') {
    params.set('mode', 'chatgpt');
    if (chatgpt.client) params.set('client', chatgpt.client);
    if (chatgpt.id) params.set('chat', chatgpt.id);
  } else {
    if (activeAgent && activeAgent !== 'codex') params.set('agent', activeAgent);
    if (selected) params.set('thread', selected);
  }
  return params.size ? '/?' + params : '/';
}

function syncChatPath() {
  const path = chatPath();
  if (path === location.pathname + location.search) return;
  const params = new URLSearchParams(location.search);
  const sameChat = location.pathname === '/' && (conversationMode === 'chatgpt'
    ? params.get('mode') === 'chatgpt' && (params.get('client') || undefined) === chatgpt.client && params.get('chat')?.toLowerCase() === chatgpt.id
    : params.get('mode') !== 'chatgpt' && (params.get('agent') || 'codex').toLowerCase() === activeAgent &&
      params.get('thread') === selected);
  // URLs written by this page are not explicit links on reload.
  history.replaceState({ moraiDefaultSelection: history.state?.moraiDefaultSelection || !sameChat }, '', path);
}

function syncModeButtons() {
  byId('choose-clients').hidden = !paired || Boolean(currentClient());
  byId('manage-clients').hidden = !paired;
  refreshDownloads?.();
  copyTasks?.refresh?.();
  syncChatModes();
  const importLabelEl = byId('chatgpt-import-label');
  if (importLabelEl) importLabelEl.textContent = '带入 ' + agentLabel();
  if (!byId('settings-menu')?.hidden) renderSettingsMenu();
}

let quotaCountdownTimer;

function stopQuotaCountdownTicker() {
  if (quotaCountdownTimer) {
    clearInterval(quotaCountdownTimer);
    quotaCountdownTimer = undefined;
  }
}

function tickQuotaCountdowns() {
  const menu = byId('settings-menu');
  if (!menu || menu.hidden) {
    stopQuotaCountdownTicker();
    return;
  }
  const nodes = menu.querySelectorAll('.settings-client-countdown[data-resets-at]');
  if (!nodes.length) {
    stopQuotaCountdownTicker();
    return;
  }
  const nowMs = Date.now();
  let expired = false;
  for (const node of nodes) {
    const resetsAt = Number(node.dataset.resetsAt);
    const prefix = node.dataset.prefix || '';
    const nextText = formatQuotaCountdown(resetsAt, { prefix, nowMs });
    if (node.textContent !== nextText) node.textContent = nextText;
    if (resetsAt > 0 && Math.floor(resetsAt - nowMs / 1000) <= 0 && !node.dataset.refreshed) {
      node.dataset.refreshed = '1';
      expired = true;
    }
  }
  if (expired) void refreshAllAgentQuotas(true);
}

function syncQuotaCountdownTicker() {
  const menu = byId('settings-menu');
  const hasCountdowns = Boolean(menu && !menu.hidden && menu.querySelector('.settings-client-countdown[data-resets-at]'));
  if (!hasCountdowns) {
    stopQuotaCountdownTicker();
    return;
  }
  if (!quotaCountdownTimer) {
    quotaCountdownTimer = setInterval(tickQuotaCountdowns, 1000);
  }
}

function closeSettingsMenu() {
  const menu = byId('settings-menu');
  stopQuotaCountdownTicker();
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  byId('settings-trigger')?.setAttribute('aria-expanded', 'false');
}

function quotaNotice(result) {
  if (Array.isArray(result?.pool)) return result.available + '/' + result.pool.length + ' 可用';
  if (result?.reason === 'login_required') return '需登录';
  if (result?.reason === 'unavailable') return '额度暂不可用';
  return '';
}

function buildMiniQuotaRings(result) {
  if (!result) return null;
  const notice = quotaNotice(result);
  if (notice) return element('span', notice, 'settings-client-countdown');
  const exhausted = !result.stale && exhaustedQuotaInfo(result);
  if (exhausted) {
    const pill = element('span', exhausted.text, 'settings-client-countdown');
    pill.title = exhausted.title;
    pill.setAttribute('aria-label', exhausted.title);
    if (exhausted.resetsAt > 0) {
      pill.dataset.resetsAt = String(exhausted.resetsAt);
      pill.dataset.prefix = exhausted.prefix || '';
    }
    return pill;
  }
  const windows = Array.isArray(result.windows) ? result.windows.filter(win => Number.isFinite(win?.percent)) : [];
  if (windows.length) {
    const wrap = element('span', '', 'settings-client-quota');
    if (result.stale) wrap.append(element('span', '缓存', 'quota-tag'));
    for (const win of windows) {
      const slot = element('span', '', 'quota-slot');
      const short = win.shortLabel || (win.id === '5h' ? '5h' : win.id === 'weekly' ? '周' : '');
      if (short) slot.append(element('span', short, 'quota-tag'));
      const reset = formatQuotaReset(win);
      const title = `${win.label || short}剩余 ${win.percent}%${reset ? '，' + reset : ''}`;
      slot.append(createUsageCircle(win.percent, title, { remaining: true }));
      wrap.append(slot);
    }
    return wrap;
  }
  if (Number.isFinite(result.percent)) {
    const wrap = element('span', '', 'settings-client-quota');
    const reset = formatQuotaReset(result);
    const title = `剩余额度 ${result.percent}%${reset ? '，' + reset : ''}`;
    wrap.append(createUsageCircle(result.percent, title, { remaining: true }));
    return wrap;
  }
  return null;
}

function renderSettingsMenu() {
  const list = byId('settings-client-list');
  if (!list) return;
  const manager = machine?.capabilities?.processManagement;
  byId('desktop-connections').hidden = !manager && !recoveryClients().length;
  byId('desktop-connections').lastElementChild.textContent = manager ? '进程管理' : '桌面端接入';
  const agents = selectedClients();
  const clientGroups = new Map();
  for (const entry of agents) {
    const clientKey = entry.client || entry.id;
    if (!clientGroups.has(clientKey)) clientGroups.set(clientKey, []);
    clientGroups.get(clientKey).push(entry);
  }
  const hasMultipleForAny = [...clientGroups.values()].some(items => items.length > 1);
  const clientHeadings = { codex: 'Codex', antigravity: 'Antigravity', kimi: 'Kimi Code', chatgpt: 'ChatGPT' };
  const nodes = [];
  if (conversationMode === 'codex' && activeAgent?.endsWith('-pool')) {
    const switchAccount = element('button', '', 'settings-menu-item');
    switchAccount.type = 'button';
    switchAccount.setAttribute('aria-haspopup', 'dialog');
    switchAccount.append(icon('handoff'), element('span', '切换聚合账号'));
    switchAccount.onclick = () => {
      closeSettingsMenu();
      openPoolSheet();
    };
    nodes.push(switchAccount);
  }
  for (const [clientKey, entries] of clientGroups) {
    if (hasMultipleForAny && entries.length > 1) {
      nodes.push(element('div', clientHeadings[clientKey] || clientKey, 'settings-client-group-title'));
    }
    for (const entry of entries) {
      const btn = element('button', '', 'settings-client-item');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitemradio');
      const isCurrent = currentClient() === entry.id && (conversationMode === 'codex' || Boolean(entry.desktopMode));
      btn.setAttribute('aria-checked', String(isCurrent));
      const copy = element('span', '', 'settings-client-copy');
      const displayName = entries.length > 1
        ? (entry.accountLabel || entry.label || entry.id)
        : (entry.label || entry.id);
      const subParts = [entry.mode || (entry.capabilities?.cdp ? '桌面 CDP' : '已就绪')];
      if (!entry.isDefaultAccount && entry.workspaceMode === 'shared') subParts.push('共用工作区');
      const info = agentQuotas.get(entry.id);
      const display = displayQuota(info, isCurrent ? state?.pool?.id : undefined);
      if (display !== info) subParts.push(quotaNotice(info));
      copy.append(element('strong', displayName));
      const windows = desktopWindows.supports(entry.id);
      copy.append(element('small', windows ? desktopWindows.label(entry.id) : subParts.join(' · ')));
      btn.append(clientMark(entry), copy);
      const miniQuota = buildMiniQuotaRings(display);
      if (miniQuota) btn.append(miniQuota);
      if (isCurrent) btn.append(icon('check'));
      btn.addEventListener('click', () => {
        closeSettingsMenu();
        void switchAgent(entry.id);
      });
      if (windows) {
        const line = element('div', '', 'client-window-row');
        line.append(btn, pickerIcon('computer', entry.label + ' 窗口绑定', () => {
          closeSettingsMenu();
          desktopWindows.show(entry.id);
        }));
        nodes.push(line);
      } else nodes.push(btn);
    }
  }
  const manageBtn = element('button', '', 'settings-menu-item settings-client-manage');
  manageBtn.type = 'button';
  manageBtn.append(icon('shield'), element('span', '管理多账号…'));
  manageBtn.addEventListener('click', () => openFullConfiguration('#config-accounts'));
  if (availableClients().some(entry => ['codex', 'antigravity', 'kimi'].includes(entry.client || entry.id))) nodes.push(manageBtn);
  list.replaceChildren(...nodes);
  syncQuickControls();
}

function syncQuickControls() {
  const currentTheme = preference('theme', 'light');
  for (const btn of document.querySelectorAll('#quick-theme-group [data-theme-choice]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.themeChoice === currentTheme));
  }
  const currentLang = getLocale();
  for (const btn of document.querySelectorAll('#quick-lang-group [data-ui-lang]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.uiLang === currentLang));
  }
  const sendBehavior = currentSendBehavior();
  for (const btn of document.querySelectorAll('#quick-send-behavior-group [data-send-behavior]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.sendBehavior === sendBehavior));
  }
  const trState = getTranslationState();
  const quickTranslateEnabled = byId('quick-translate-enabled');
  if (quickTranslateEnabled) quickTranslateEnabled.checked = trState.enabled;
  for (const btn of document.querySelectorAll('#quick-translate-display-group [data-translate-display]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.translateDisplay === trState.display));
  }
  const quickDisplayRow = byId('quick-translate-display-row');
  if (quickDisplayRow) quickDisplayRow.hidden = !trState.enabled;
  const currentVoiceTrigger = preference('voice-trigger', 'toggle');
  for (const btn of document.querySelectorAll('#quick-voice-trigger-group [data-voice-trigger]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.voiceTrigger === currentVoiceTrigger));
  }
  for (const btn of document.querySelectorAll('[data-voice-focus]')) btn.setAttribute('aria-pressed', String(btn.dataset.voiceFocus === getVoiceFocus()));
  const currentVoiceDelivery = preference('voice-delivery', 'hybrid');
  for (const btn of document.querySelectorAll('#quick-voice-delivery-group [data-voice-delivery]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.voiceDelivery === currentVoiceDelivery));
  }
  const currentVoiceLayout = preference('voice-layout', 'single');
  for (const btn of document.querySelectorAll('#quick-voice-layout-group [data-voice-layout]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.voiceLayout === currentVoiceLayout));
  }
  for (const btn of document.querySelectorAll('#quick-voice-polish-group [data-voice-polish]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.voicePolish === preference('voice-polish', 'button')));
  }
  if (byId('quick-show-voice')) byId('quick-show-voice').checked = preferenceFlag('show-voice');
  byId('quick-show-context').checked = preferenceFlag('show-context');
  byId('quick-show-token-summary').checked = preferenceFlag('show-token-summary');
  byId('quick-show-quota').checked = preferenceFlag('show-quota');
  const quickAutoSpeak = byId('quick-auto-speak');
  if (quickAutoSpeak) quickAutoSpeak.checked = autoSpeakEnabled();
  byId('config-auto-speak').checked = autoSpeakEnabled();
  const quickNotifySound = byId('quick-notify-sound');
  if (quickNotifySound) quickNotifySound.checked = preference('notify-sound', 'true') !== 'false';
  const quickNotifyBrowser = byId('quick-notify-browser');
  if (quickNotifyBrowser) quickNotifyBrowser.checked = preference('notify-browser', 'false') === 'true';
  const quickShowPet = byId('quick-show-pet');
  if (quickShowPet) quickShowPet.checked = preference('show-pet', 'true') !== 'false';
  syncRelayBadgeControls();
  const currentPetSkin = savedPetSkin();
  for (const button of document.querySelectorAll('#quick-pet-skin-group [data-pet-skin]')) {
    button.setAttribute('aria-pressed', String(button.dataset.petSkin === currentPetSkin));
  }
  syncQuickPetSize(floatingPet.getSize());
  const quickPetOpacity = byId('quick-pet-opacity');
  const quickPetOpacityReset = byId('quick-pet-opacity-reset');
  if (quickPetOpacity && quickPetOpacityReset) {
    const rawOp = floatingPet?.getOpacity?.();
    const op = Number.isFinite(rawOp) ? rawOp : (Number(preference('pet-opacity', '1')) || 1);
    const pct = Math.round(op * 100);
    quickPetOpacity.value = String(pct);
    quickPetOpacityReset.textContent = `${pct}%`;
    for (const button of document.querySelectorAll('#quick-pet-opacity-presets [data-pet-opacity]')) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.petOpacity) === pct));
    }
  }
  const quotaLabel = byId('quick-quota-label');
  if (quotaLabel) quotaLabel.textContent = `${agentLabel()} 剩余额度`;
  byId('quick-quota-row').hidden = activeAgent !== 'codex' && !agentCapabilities().quota;
  byId('quick-remote').hidden = threadTrigger.disabled || !agentCapabilities().remoteControl;
  byId('quick-capabilities').hidden = threadTrigger.disabled || !activeAgent;
  syncQuotaCountdownTicker();
}

function openFullConfiguration(hash = '') {
  closeSettingsMenu();
  const params = relayHostParams();
  const query = params.size ? '?' + params : '';
  history.pushState({ fromChat: true }, '', '/settings' + query + (typeof hash === 'string' && hash.startsWith('#') ? hash : ''));
  syncConfigRoute();
}

async function refreshClients(signal) {
  if (!paired || !machine?.id || document.hidden) return;
  const generation = hostGeneration;
  const next = await api('/api/machine', undefined, { signal }).catch(error => {
    if (signal) throw error;
    return null;
  });
  if (signal && (next?.id !== machine?.id || !Array.isArray(next?.agents))) throw new Error('电脑状态不可用');
  if (!paired || generation !== hostGeneration || next?.id !== machine?.id || !Array.isArray(next?.agents)) return;
  const previousScopes = machine.capabilities?.primary?.scopes;
  machine = next;
  setFollowing(next.capabilities?.primary?.scopes);
  if (JSON.stringify(previousScopes) !== JSON.stringify(next.capabilities?.primary?.scopes)) void syncUiPreferencesFromHost();
  reconcileClients();
}

function reconcileClients() {
  const entries = selectedClients();
  if (conversationMode === 'chatgpt' && activeAgent && !canOpenClient(activeAgent)) resetSession('');
  if (!canOpenClient(currentClient())) {
    if (entries.length) {
      const generation = hostGeneration;
      void defaultClientId(entries).then(id => {
        if (paired && generation === hostGeneration && !canOpenClient(currentClient()) && canOpenClient(id)) void switchAgent(id);
      });
    } else if (currentClient()) {
      resetSession('');
      showEmptyThreads();
      changeMode('codex');
      if (configPage.hidden) syncChatPath();
    }
  }
  syncModeButtons();
  gettingStarted.refresh();
}

function saveClients(ids) {
  const key = clientListKey();
  activityAgent = undefined;
  clientLists.set(key, new Set(ids));
  try { localStorage.setItem(key, JSON.stringify(ids)); } catch { showFeedback('本次选择仅在当前页面有效。'); }
  if (sheet.open) sheet.close();
  reconcileClients();
}
function firstAssistants() {
  const list = byId('first-assistants');
  list.replaceChildren();
  if (byId('welcome-guide').hidden) return;
  const ready = entry => !entry.desktopMode && entry.available !== false && !/待登录|未登录|不可用|未连接/.test(entry.mode || '');
  const generation = hostGeneration;
  for (const entry of availableClients().filter(ready).slice(0, 3)) {
    const label = [entry.label || entry.id, entry.accountLabel].filter(Boolean).join(' · ');
    const button = element('button', '启用并打开 ' + label, 'action-button');
    button.type = 'button';
    button.onclick = () => {
      if (generation !== hostGeneration || !paired || selectedClients().length ||
          !availableClients().some(item => item.id === entry.id && ready(item))) return firstAssistants();
      saveClients([entry.id]);
    };
    list.append(button);
  }
}
function showClientPicker() {
  if (!paired || !machine?.id) return;
  closeSettingsMenu();
  const content = showSheet('管理客户端');
  if (!currentClient()) content.append(machines.tabs());
  const generation = hostGeneration;
  const key = clientListKey();
  const chosen = new Set(selectedClients().map(entry => entry.id));
  const intro = element('p', '只在当前设备显示勾选的客户端。要接入其他引擎，请在电脑端打开「选择引擎」。', 'subtext');
  const filter = element('input', '', 'client-filter');
  filter.type = 'search';
  filter.placeholder = '搜索客户端或账号';
  const rows = element('div', '', 'client-options');
  const actions = element('div', '', 'client-actions');
  const status = element('p', '', 'subtext');
  status.role = 'status';
  const refresh = element('button', '重新检测', 'action-button');
  const save = element('button', '保存', 'action-button primary');
  const count = element('span', '', 'subtext');
  const updateCount = () => {
    count.textContent = '已选 ' + availableClients().filter(entry => chosen.has(entry.id)).length + ' 个';
  };
  const renderOptions = () => {
    rows.replaceChildren();
    const entries = availableClients();
    const query = filter.value.trim().toLowerCase();
    filter.hidden = !entries.length;
    for (const entry of entries) {
      const client = entry.client || entry.id;
      const label = entry.label || entry.id;
      const subtitle = [entry.desktopMode && entry.mode, entry.accountLabel, ['workbuddy', 'doubao'].includes(client) && '内测'].filter(Boolean).join(' · ');
      if (![client, label, subtitle].some(text => text.toLowerCase().includes(query))) continue;
      const row = element('label');
      const box = element('input');
      box.type = 'checkbox';
      box.value = entry.id;
      box.checked = chosen.has(entry.id);
      box.addEventListener('change', () => {
        if (box.checked) chosen.add(entry.id);
        else chosen.delete(entry.id);
        updateCount();
      });
      row.append(box, clientMark(entry), element('span', label), element('span', subtitle, 'subtext'));
      rows.append(row);
    }
    status.textContent = !entries.length ? '电脑端尚无可用客户端。启用引擎并启动服务后，请重新检测。' :
      rows.childElementCount ? '' : '没有匹配的客户端。';
    updateCount();
  };
  const current = () => generation === hostGeneration && paired && machine?.id && key === clientListKey() && sheet.open && rows.isConnected;
  const discover = async () => {
    refresh.disabled = true;
    try {
      const next = await api('/api/machine');
      if (!current() || next?.id !== machine.id) return;
      machine = next;
      reconcileClients();
      renderOptions();
    } catch (error) {
      if (current()) status.textContent = '检测失败，' + error.message;
    } finally { refresh.disabled = false; }
  };
  filter.addEventListener('input', renderOptions);
  refresh.addEventListener('click', discover);
  save.addEventListener('click', () => {
    if (!current()) return;
    const ids = availableClients().filter(entry => chosen.has(entry.id)).map(entry => entry.id);
    saveClients(ids);
  });
  actions.append(count, refresh, save);
  content.append(intro, filter, rows, status, actions);
  renderOptions();
  void discover();
}
byId('manage-clients').addEventListener('click', showClientPicker);
byId('choose-clients').addEventListener('click', showClientPicker);

function resetSession(nextAgent) {
  if (nextAgent !== activeAgent) {
    // The mounted search field and actions belong to the previous client's capabilities.
    sidebarBrowser?.dispose();
    sidebarBrowser = undefined;
  }
  clearWindowRetry();
  viewOnly = false;
  if (activityAgent !== nextAgent) activityAgent = undefined;
  rememberDraft();
  referenceSuggestions.close();
  resetActivation();
  voice.cancel();
  clearTimeout(streamRetry);
  stream?.close();
  stream = undefined;
  referenceCatalog = undefined;
  selected = undefined;
  state = undefined;
  lastQuotaResult = undefined;
  byId('quota').hidden = true;
  byId('activity').hidden = true;
  byId('release-thread').hidden = true;
  byId('latest').hidden = true;
  resetHistory();
  replies.clear();
  input.value = '';
  attachments = [];
  references = [];
  renderDraftItems();
  threads = [];
  workspaces = [];
  threadsReadAt = 0;
  pinRevision++;
  activeAgent = nextAgent;
}

async function switchAgent(nextAgent, requestedThread, missingMessage, windowChoice) {
  if (!canOpenClient(nextAgent)) return showClientPicker();
  if (conversationMode === 'chatgpt' && chatgpt.sending) return showFeedback('请等待当前消息或附件处理完成。', true);
  if (!windowChoice && desktopWindows.supports(nextAgent)) {
    if (chatgpt.switchingMode || posting) return showFeedback('请等待当前消息或窗口切换完成。');
    const target = requestedThread || (nextAgent === 'codex' && activeAgent === 'codex' ? defaultThreadId(selected) : undefined);
    return desktopWindows.enter(nextAgent, target, { missingMessage });
  }
  if (!windowChoice) desktopWindows.cancel();
  if (desktopClient(nextAgent)) {
    if (chatgpt.switchingMode) return showFeedback('正在切换客户端，请稍候。');
    return changeMode('chatgpt', requestedThread, nextAgent);
  }
  if (!windowChoice && nextAgent === activeAgent && conversationMode === 'codex' && !requestedThread) return;
  const switched = nextAgent !== activeAgent;
  if (switched) resetSession(nextAgent);
  changeMode('codex');
  const open = id => select(id, { focusDesktop: !windowChoice?.startup, viewOnly: windowChoice?.readOnly,
    alignWindow: windowChoice?.alignWindow, reason: windowChoice?.reason, retryWindow: windowChoice?.retryWindow, resolved: !!windowChoice });
  if (!switched && !requestedThread && selected) {
    if (windowChoice) open(selected);
    return;
  }
  if (!switched && requestedThread && Date.now() - threadsReadAt < 4000 && threads.some(row => row.id === requestedThread)) {
    if (selected !== requestedThread || windowChoice) open(requestedThread);
    else if (state) render(state);
    return;
  }
  notice.hidden = false;
  notice.textContent = `正在加载 ${agentLabel()} 会话…`;
  try {
    await loadThreads();
    if (activeAgent !== nextAgent || conversationMode !== 'codex') return;
    void refreshQuota();
    const target = requestedThread ? threads.find(row => row.id === requestedThread)?.id
      : defaultThreadId(selected);
    if (target) {
      if (target !== selected || windowChoice) open(target);
      else if (state) render(state);
    } else if (requestedThread) {
      updateSession();
      notice.hidden = false;
      notice.textContent = missingMessage || '目标会话暂不可用。重新打开该会话后将继续发送队列中的交接。';
    } else showEmptyThreads();
    if (configPage.hidden && !threadTrigger.disabled) syncChatPath();
  } catch (error) {
    if (activeAgent !== nextAgent || conversationMode !== 'codex') return;
    notice.hidden = false;
    notice.textContent = error.message;
  }
}

// Older links and desktop notifications identify the conversation, but
// don't specify a client. Never apply the previous client's model to it.
async function linkedChatClient(id) {
  if (!id) return;
  // A legacy deep link omits the mode. Inspect the shared sidebar through
  // the terminal binding so discovering the mode cannot launch a second window.
  const lookup = () => api('/api/chatgpt/chats').catch(() => undefined);
  const list = machine?.capabilities?.desktopSingleWindow && !desktopWindows.bound('work') && !desktopWindows.bound('instant')
    ? await desktopWindows.enter('work', undefined, { ready: lookup }) : await lookup();
  const row = list?.chats?.find(chat => chat.id === id);
  if (row) return row.work ? 'work' : 'instant';
}

async function openChatLink(id) {
  if (!machine?.capabilities?.chatgptModes) return changeMode('chatgpt', id);
  const generation = hostGeneration;
  const prior = currentClient();
  const target = await linkedChatClient(id);
  if (generation !== hostGeneration || prior !== currentClient()) return;
  if (!target || !canOpenClient(target)) return showClientPicker();
  return switchAgent(target, id);
}

function changeMode(mode, chatId, desktopMode) {
  const isChatgpt = mode === 'chatgpt';
  const returnToDesktopCodex = !desktopWindows?.supports('codex') && !isChatgpt && activeAgent === 'codex' && conversationMode === 'chatgpt' &&
    !threadTrigger.disabled && machine?.capabilities?.remoteControl;
  if (mode !== conversationMode) {
    clearSearchJump();
    if (sheet.open) sheet.close();
    referenceSuggestions.close();
    if (isChatgpt) {
      clearWindowRetry();
      resetActivation();
      voice.cancel();
    }
    resetFeedback();
  }
  if (conversationMode !== mode) {
    conversationMode = mode;
    windowPresence?.wake();
  }
  if (paired && !isChatgpt && visibleClients().some(entry => entry.id === activeAgent)) {
    rememberConversation('last-agent', activeAgent);
  }
  syncModeButtons();
  threadTrigger.hidden = isChatgpt;
  byId('transcript').hidden = isChatgpt;
  byId('sidebar-content').hidden = isChatgpt;
  byId('chatgpt-sidebar-content').hidden = !isChatgpt;
  byId('chatgpt-trigger').hidden = !isChatgpt;
  dock.hidden = isChatgpt || !selected || threadTrigger.disabled;
  if (isChatgpt && desktopMode) {
    chatgpt.selectClient(desktopMode, chatId);
    rememberConversation('last-agent', desktopMode);
  } else if (chatId !== undefined) chatgpt.select(chatId);
  chatgpt.show(isChatgpt && configPage.hidden, desktopMode);
  if (isChatgpt) {
    floatingPet.updateFromState({ active: false, approvals: [], questions: [], turns: [] }, { visible: configPage.hidden });
  } else {
    floatingPet.updateFromState(state, { visible: configPage.hidden && Boolean(selected) });
  }
  if (returnToDesktopCodex && !desktopModeSync) {
    activation.modeChecked = false;
    notice.hidden = false;
    notice.textContent = '正在切回桌面 Codex…';
    const generation = hostGeneration;
    desktopModeSync = chatgpt.returnToCodex();
    void desktopModeSync.finally(() => { if (generation === hostGeneration) desktopModeSync = undefined; }).then(() => {
      if (generation !== hostGeneration) return;
      if (conversationMode !== 'codex' || activeAgent !== 'codex') return;
      resetActivation();
      activation.focusDesktop = true;
      if (selected) openThreadStream(selected);
      else showEmptyThreads();
    }).catch(error => {
      if (generation === hostGeneration && conversationMode === 'codex' && activeAgent === 'codex') {
        notice.hidden = false;
        notice.textContent = error.message;
        updateActivation();
      }
    });
  }
  if (configPage.hidden && !threadTrigger.disabled) syncChatPath();
  syncSidebar();
  updateSession();
  updateActivation();
  renderDraftSuggestion();
  scrollToEnd();
}

function syncConfigRoute() {
  closeSettingsMenu();
  const open = location.pathname === '/settings';
  configPage.hidden = !open;
  showQuickPreferences?.(open);
  shell.hidden = open;
  syncThemeColor();
  if (conversationMode === 'chatgpt') chatgpt.show(!open);
  floatingPet.updateFromState(
    conversationMode === 'chatgpt' ? { active: false, approvals: [], questions: [], turns: [] } : state,
    { visible: !open && (conversationMode === 'chatgpt' || Boolean(selected)) }
  );
  if (open) {
    syncQuickControls();
    byId('config-auto-speak').checked = autoSpeakEnabled();
    voice.cancel();
    pauseTts();
    resetFeedback();
    if (sheet.open) sheet.close();
    configuration.open();
    gettingStarted.refresh();
    configPage.querySelector('h1').focus({ preventScroll: true });
    window.scrollTo(0, 0);
    // The target may have been hidden until the quick settings moved into the page.
    const panel = location.hash && byId(location.hash.slice(1));
    if (panel && panel.matches('.config-panel:not(.config-inactive)') && !['config-voice', 'config-speech', 'config-tts'].includes(panel.id)) requestAnimationFrame(() => {
      if (!configPage.hidden && !panel.hidden && location.hash === '#' + panel.id) {
        panel.scrollIntoView({ block: 'start' });
      }
    });
  } else {
    configuration.close();
    readVisibleResult();
    syncSidebar();
    refreshSearchCount();
    if (searchNavigation && !searchNavigation.counts) queueSearchCount(searchNavigation);
    byId('settings-trigger').focus();
    updateActivation();
    if (chooseThreadOnReturn) {
      chooseThreadOnReturn = false;
      if (conversationMode !== 'codex') changeMode('codex');
      openThreads();
    }
    if (!threadTrigger.disabled) {
      void api('/api/machine').then(next => {
        if (!next?.id || next.id !== machine?.id) return;
        machine = next;
        reconcileClients();
        const live = state?.connection === 'live' && state?.canSend !== false;
        updateVoiceButton(live);
        updateSend();
      }).catch(() => {});
    }
  }
  updateSession();
}

const settingsMenuPortal = byId('settings-menu');
if (settingsMenuPortal && settingsMenuPortal.parentElement !== document.body) {
  document.body.append(settingsMenuPortal);
}

function positionSettingsMenu() {
  const menu = byId('settings-menu');
  const trigger = byId('settings-trigger');
  if (!menu || menu.hidden || !trigger) return;
  const scale = pageScale || 1;
  const rect = trigger.getBoundingClientRect();
  const top = Math.max(8, Math.round(rect.bottom / scale + 7));
  const viewport = window.innerWidth / scale;
  const right = Math.max(12, Math.min(Math.round((window.innerWidth - rect.right) / scale), viewport - menu.offsetWidth - 12));
  const maxH = Math.max(200, Math.round((window.innerHeight - rect.bottom) / scale - 21));
  menu.style.top = `${top}px`;
  menu.style.right = `${right}px`;
  menu.style.maxHeight = `${maxH}px`;
}

window.addEventListener('resize', positionSettingsMenu);

byId('settings-trigger').addEventListener('click', event => {
  event.stopPropagation();
  const menu = byId('settings-menu');
  if (!menu) return openFullConfiguration();
  const opening = menu.hidden;
  if (opening) {
    renderSettingsMenu();
    menu.hidden = false;
    void desktopWindows.refreshMenu().then(() => {
      if (!menu.hidden && machine?.capabilities?.desktopBindings) renderSettingsMenu();
    }).catch(() => {});
    positionSettingsMenu();
    byId('settings-trigger').setAttribute('aria-expanded', 'true');
    syncQuotaCountdownTicker();
    void refreshAllAgentQuotas();
  } else {
    closeSettingsMenu();
  }
});
byId('settings-open-full')?.addEventListener('click', openFullConfiguration);
byId('open-sharing')?.addEventListener('click', () => openFullConfiguration('#config-primary'));
byId('quick-downloads')?.addEventListener('click', () => {
  closeSettingsMenu();
  openDownloadsCenter();
});
byId('quick-share-links')?.addEventListener('click', () => {
  closeSettingsMenu();
  manageShareLinks();
});
byId('quick-remote')?.addEventListener('click', () => {
  closeSettingsMenu();
  openRemote();
});
byId('quick-capabilities')?.addEventListener('click', () => {
  closeSettingsMenu();
  void openCapabilities();
});
for (const btn of document.querySelectorAll('#quick-theme-group [data-theme-choice]')) {
  btn.addEventListener('click', () => {
    const choice = btn.dataset.themeChoice;
    savePreference('theme', choice);
    syncPreferences();
    byId('config-theme').value = choice;
    renderSettingsMenu();
  });
}
for (const btn of document.querySelectorAll('#quick-lang-group [data-ui-lang]')) {
  btn.addEventListener('click', () => {
    const choice = btn.dataset.uiLang;
    setLocale(choice);
    renderSettingsMenu();
    syncTranslationControls();
  });
}
for (const btn of document.querySelectorAll('#quick-send-behavior-group [data-send-behavior]')) {
  btn.addEventListener('click', () => {
    const choice = btn.dataset.sendBehavior === 'immediate' ? 'immediate' : 'queue';
    savePreference('send-behavior', choice);
    byId('config-send-behavior').value = choice;
    renderSettingsMenu();
    showFeedback(choice === 'immediate'
      ? '已切换为引导模式。'
      : '已切换为排队模式。');
  });
}
byId('quick-translate-enabled')?.addEventListener('change', event => {
  updateTranslationSettings({ enabled: Boolean(event.target.checked) });
  renderSettingsMenu();
  syncTranslationControls();
});
for (const btn of document.querySelectorAll('#quick-translate-display-group [data-translate-display]')) {
  btn.addEventListener('click', () => {
    updateTranslationSettings({ display: btn.dataset.translateDisplay });
    renderSettingsMenu();
    syncTranslationControls();
  });
}
for (const btn of document.querySelectorAll('#quick-voice-trigger-group [data-voice-trigger]')) {
  btn.addEventListener('click', () => {
    const choice = btn.dataset.voiceTrigger;
    savePreference('voice-trigger', choice);
    voice.syncTriggerMode();
    updateSend();
    byId('config-voice-trigger').value = choice;
    renderSettingsMenu();
    showFeedback(choice === 'hold' ? '已切换为长按说话模式（按住说话，松开结束）。' : '已切换为点击语音模式（点击说话，再点结束）。');
  });
}
for (const btn of document.querySelectorAll('[data-voice-focus]')) {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.voiceFocus;
    savePreference('voice-focus', mode);
    byId('config-voice-focus').value = mode;
    renderSettingsMenu();
    if (useDictation() && (!phoneSpeech || phoneSpeech.mode === 'system')) {
      showFeedback('设置已保存。系统离线听写由安卓处理录音，不使用近讲降噪。');
    } else if (mode !== 'standard' && useDictation() && phoneSpeech.supportsFocus === false) {
      showFeedback('设置已保存。请更新安卓 App，或切换到「配对电脑」识别以使用近讲降噪。');
    } else {
      showFeedback(mode === 'standard' ? '下次录音将使用标准降噪。' :
        '下次录音请靠近麦克风。近讲会压低较轻的背景声，无法完全分离同时说话的人。');
    }
  });
}
for (const btn of document.querySelectorAll('#quick-voice-delivery-group [data-voice-delivery]')) {
  btn.addEventListener('click', () => {
    const choice = btn.dataset.voiceDelivery;
    savePreference('voice-delivery', choice);
    byId('config-voice-delivery').value = choice;
    renderSettingsMenu();
    const tip = choice === 'whole'
      ? '已切换为「整段识别」：录音中不上屏不切句，说完一次性转写（长句准确率更高）。'
      : choice === 'hybrid'
        ? '已切换为「预览 + 结束精修」：边说边显示实时草稿，结束时整段重排/高精度替换。'
        : '已切换为「实时上屏」：边说边逐字上屏。';
    showFeedback(tip);
  });
}
for (const btn of document.querySelectorAll('#quick-voice-layout-group [data-voice-layout]')) {
  btn.addEventListener('click', () => {
    const choice = btn.dataset.voiceLayout;
    savePreference('voice-layout', choice);
    syncComposerLayout();
    byId('config-voice-layout').value = choice;
    renderSettingsMenu();
    const tip = choice === 'single'
      ? '已切换为单语音键，语音自动整理。'
      : choice === 'toolbar'
        ? '语音已并入下方工具栏。'
        : '语音已切换为独立一行。';
    showFeedback(tip);
  });
}
for (const btn of document.querySelectorAll('#quick-voice-polish-group [data-voice-polish]')) {
  btn.addEventListener('click', () => {
    savePreference('voice-polish', btn.dataset.voicePolish);
    byId('config-voice-polish').value = btn.dataset.voicePolish;
    syncVoicePolish();
  });
}
for (const [quickId, configId, key, update] of [
  ['quick-show-voice', 'config-show-voice', 'show-voice', () => syncComposerLayout()],
  ['quick-show-context', 'config-show-context', 'show-context', updateSession],
  ['quick-show-token-summary', 'config-show-token-summary', 'show-token-summary', updateSession],
  ['quick-show-quota', 'config-show-quota', 'show-quota', () => void refreshQuota()]
]) {
  byId(quickId)?.addEventListener('change', event => {
    const checked = event.target.checked;
    savePreference(key, String(checked));
    const mirror = byId(configId);
    if (mirror) mirror.checked = checked;
    update();
  });
}
for (const toggle of [byId('config-auto-speak'), byId('quick-auto-speak')]) toggle?.addEventListener('change', event => {
  const checked = event.target.checked;
  savePreference('auto-speak', String(checked));
  byId('config-auto-speak').checked = byId('quick-auto-speak').checked = checked;
  if (checked) claimTtsClient(true);
  else pauseTts();
  showFeedback(checked ? '已开启：收到 AI 回复后自动语音播报。' : '已关闭自动语音播报。');
});
if (globalThis.moraiPetSounds) {
  byId('quick-notify-sound')?.closest('label')?.remove();
  globalThis.moraiPetSounds.postMessage(JSON.stringify({ action: 'init', enabled: preference('notify-sound', 'true') !== 'false' }));
}
if (!openTtsList) byId('config-tts-list').hidden = byId('quick-tts-list').hidden = true;
const syncQuickPetSize = bindPetSize(byId('quick-pet-size'), byId('quick-pet-size-presets'), floatingPet.getSize(), changePetSize);
const showQuickPreferences = installQuickSettings();
for (const button of [byId('quick-tts-list'), byId('config-tts-list')]) button?.addEventListener('click', () => {
  closeSettingsMenu();
  openTtsList?.();
});
byId('task-sounds')?.addEventListener('click', () => {
  if (isFollowingSetting('notify-sound')) return showFeedback('已经随主机更新');
  if (globalThis.moraiPetSounds) {
    closeSettingsMenu();
    globalThis.moraiPetSounds.postMessage(JSON.stringify({ action: 'settings' }));
    return;
  }
  closeSettingsMenu();
  const content = showSheet('自定义提示音');
  content.append(element('p', '各项音量单独保存，0% 为静音。浏览器默认提示音调低后，改用对应事件的电子音。', 'subtext'));
  for (const [kind, title] of [['complete', '任务完成'], ['approval', '需要审批或回答'], ['error', '执行出错']]) {
    const section = element('section', '', 'task-sound');
    const field = choiceField(title);
    const note = element('span', '', 'subtext');
    note.setAttribute('role', 'status');
    const level = element('label', '音量', 'task-sound-volume');
    const slider = element('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '100';
    slider.step = '1';
    slider.setAttribute('aria-label', title + '音量');
    const percent = element('span');
    slider.oninput = () => {
      percent.textContent = slider.value + '%';
      slider.setAttribute('aria-valuetext', percent.textContent);
      note.textContent = '';
    };
    level.append(slider, percent);
    const preview = element('button', '试听', 'action-button');
    const refresh = () => {
      const choice = notificationSound(kind);
      slider.value = String(choice.volume);
      percent.textContent = slider.value + '%';
      slider.setAttribute('aria-valuetext', percent.textContent);
      preview.disabled = choice.mode === 'off' || choice.volume === 0;
      const options = [
        { id: 'browser', name: '浏览器默认提示音' }, { id: 'tone', name: '按事件区分的电子音' }, { id: 'bell', name: '清脆铃声' },
        { id: 'soft', name: '柔和双音' }, { id: 'short', name: '短促提示' },
        { id: 'rise', name: '上扬三音' }, { id: 'drop', name: '水滴双响' },
        { id: 'jiang', name: '酱酱' }, { id: 'off', name: '静音' }
      ];
      if (choice.data) options.push({ id: 'file', name: choice.name });
      setChoices(field.control, options, choice.mode);
    };
    refresh();
    async function save(mode, file, volume) {
      try {
        await saveNotificationSound(kind, mode, file, volume);
        queueUiPreferenceSync('tone:' + kind, JSON.stringify(notificationSound(kind)));
        note.textContent = '已保存';
        if (volume === undefined || preference('notify-sound', 'true') !== 'false') playNotificationTone(kind);
      } catch (error) { note.textContent = error.message; }
      refresh();
    }
    slider.onchange = () => void save(field.control.value, undefined, slider.valueAsNumber);
    field.control.onchange = () => void save(field.control.value);
    const picker = element('input');
    picker.type = 'file';
    picker.accept = 'audio/*';
    picker.hidden = true;
    picker.onchange = () => { if (picker.files[0]) void save('file', picker.files[0]); picker.value = ''; };
    const choose = element('button', '选择音频', 'action-button');
    choose.onclick = () => picker.click();
    preview.onclick = () => playNotificationTone(kind);
    const actions = element('div', '', 'task-sound-actions');
    actions.append(note, choose, preview);
    section.append(field.row, level, picker, actions);
    content.append(section);
  }
  content.append(element('p', '可导入最长 15 秒、最大 512 KB 的本机音频。', 'subtext'));
});
byId('quick-notify-sound')?.addEventListener('change', event => {
  const checked = event.target.checked;
  savePreference('notify-sound', String(checked));
  if (checked) playNotificationTone('complete');
  showFeedback(checked ? '已开启任务提示音。' : '已关闭提示音。');
});
async function setSystemNotifications(checked) {
  const toggle = byId('quick-notify-browser');
  if (checked) {
    const perm = await requestTaskNotificationPermission();
    if (perm !== 'granted') {
      if (toggle) toggle.checked = false;
      savePreference('notify-browser', 'false');
      conversationActivity?.syncNotifications();
      showFeedback(perm === 'unsupported' ? '当前环境不支持系统通知。' : '未获得通知权限，请在设置中允许发送通知。', true);
      return;
    }
  }
  if (toggle) toggle.checked = checked;
  savePreference('notify-browser', String(checked));
  conversationActivity?.syncNotifications();
  showFeedback(checked ? '已开启系统通知。' : '已关闭系统通知。');
}
byId('quick-notify-browser')?.addEventListener('change', event => void setSystemNotifications(event.target.checked));
byId('quick-show-relay-badge')?.addEventListener('change', event => {
  const checked = event.target.checked;
  savePreference('show-relay-badge', String(checked));
  window.__moraiRelay?.setBadgeVisible?.(checked);
  showFeedback(checked ? '已显示公网连接角标。' : '已隐藏公网连接角标，可在设置中重新开启。');
});
byId('quick-show-pet')?.addEventListener('change', event => {
  const checked = event.target.checked;
  savePreference('show-pet', String(checked));
  floatingPet.syncVisibility();
  showFeedback(checked ? '已显示窗口悬浮桌宠（可随意拖动）。' : '已隐藏悬浮桌宠。');
});
for (const button of document.querySelectorAll('#quick-pet-skin-group [data-pet-skin]')) {
  button.addEventListener('click', () => {
    const skin = button.dataset.petSkin || 'slime';
    savePreference('pet-skin', skin);
    floatingPet.setSkin(skin);
    renderSettingsMenu();
  });
}
byId('quick-pet-opacity')?.addEventListener('input', event => {
  changePetOpacity(Number(event.target.value) / 100);
});
byId('quick-pet-opacity-reset')?.addEventListener('click', () => changePetOpacity(1));
for (const button of document.querySelectorAll('#quick-pet-opacity-presets [data-pet-opacity]')) {
  button.addEventListener('click', () => changePetOpacity(Number(button.dataset.petOpacity) / 100));
}
byId('quick-pet-studio')?.addEventListener('click', () => {
  closeSettingsMenu();
  openPetStudio();
});
document.addEventListener('click', event => {
  const anchor = byId('settings-anchor');
  const menu = byId('settings-menu');
  if ((!anchor || !anchor.contains(event.target)) && (!menu || !menu.contains(event.target))) {
    closeSettingsMenu();
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeSettingsMenu();
});
function recoveryClients() {
  const allowed = new Set(visibleClients().map(entry => entry.client || entry.id));
  return (machine?.capabilities?.desktopRecovery || []).filter(id => allowed.has(id));
}

function desktopConnections() {
  closeSettingsMenu();
  if (machine?.capabilities?.processManagement) return manageProcesses();
  const content = showSheet('桌面端接入');
  content.append(element('p', '选择要连接的应用。其他应用和 MORAI 服务会保持运行。', 'subtext'));
  for (const id of recoveryClients()) {
    content.append(sheetAction('computer', agentLabel(id), () => void recoverDesktop(id)));
  }
}

function manageProcesses() {
  const generation = hostGeneration;
  const name = machine?.name || byId('config-machine').textContent || '当前电脑';
  openProcessManager({
    api: (path, body, options) => body === undefined
      ? request(path, { ...options, headers: { 'X-Morai-Window-Client': codexWindowClient() } }) : api(path, body, options),
    content: showSheet('进程管理 · ' + name),
    active: () => generation === hostGeneration && sheet.open,
    configure: () => { sheet.close(); openFullConfiguration(); },
    canReconnect: id => paired && recoveryClients().includes(id),
    reconnect: recoverDesktop
  });
}

async function recoverDesktop(id) {
  if (!recoveryClients().includes(id)) return;
  closeSettingsMenu();
  const generation = hostGeneration;
  const label = agentLabel(id);
  const path = '/api/control/cdp?client=' + encodeURIComponent(id);
  const content = showSheet('桌面端接入', false, sheet.open ? desktopConnections : undefined);
  const group = element('div', '', 'desktop-recovery');
  const title = element('strong', label + ' · ' + (machine.name || '当前电脑'));
  const detail = element('p', '正在检查桌面连接…', 'subtext');
  detail.setAttribute('role', 'status');
  const actions = element('div', '', 'approval-actions');
  group.append(title, detail, actions);
  content.append(group);
  const current = () => generation === hostGeneration && sheet.open && group.isConnected;
  function actionButton(text, run, primary = false) {
    const button = element('button', text, primary ? 'action-button primary' : 'action-button');
    button.type = 'button';
    button.onclick = run;
    actions.append(button);
  }
  function fail(error) {
    if (generation !== hostGeneration) return;
    if (!current()) return showFeedback(error.message, true);
    detail.textContent = error.message;
    actions.replaceChildren();
    if (error.status === 403) actionButton('打开配置中心', () => openFullConfiguration(), true);
    else actionButton('重新检查', () => void recoverDesktop(id), true);
    actionButton('关闭', () => sheet.close());
  }
  async function waitForDesktop(job) {
    const until = Date.now() + 75000;
    while (job.state === 'working' && generation === hostGeneration) {
      if (Date.now() >= until) throw new Error('桌面启动时间较长，请稍后重新检查。');
      await new Promise(resolve => setTimeout(resolve, 900));
      if (generation !== hostGeneration) return;
      job = await api(path + '&job=' + encodeURIComponent(job.job));
    }
    if (generation !== hostGeneration) return;
    if (job.state !== 'connected') throw new Error(job.error || '桌面未接通，请重新检查。');
    if (current()) sheet.close();
    if (id === activeAgent && conversationMode === 'codex') {
      const previous = selected;
      await loadThreads();
      if (generation !== hostGeneration || id !== activeAgent || selected !== previous) return;
      if (selected && threads.some(t => t.id === selected)) {
        resetActivation();
        openThreadStream(selected);
        updateActivation();
      } else if (threads.length) select(defaultThreadId());
    } else {
      machine = await api('/api/machine');
      syncModeButtons();
    }
    showFeedback(label + ' 已接通 CDP。');
  }
  try {
    const plan = await api(path);
    if (!current()) return;
    if (plan.state === 'working') {
      detail.textContent = '正在接入桌面，请稍候…';
      return await waitForDesktop(plan);
    }
    const restart = plan.action === 'restart';
    const connect = plan.action === 'connect';
    if (!plan.token) throw new Error('请先更新电脑端 MORAI。');
    detail.textContent = restart ? '应用未开启可用的 CDP。确认后电脑会退出并重新打开该应用，未保存的草稿可能丢失。检测到运行中的任务时会取消重启。' :
      connect ? '已收到本机 CDP 响应。重新连接时会核对进程和端口，保留当前窗口和任务。' :
      '电脑将启动此应用并开启仅本机可访问的 CDP。';
    actionButton('取消', () => sheet.close());
    actionButton(restart ? '重启到 CDP 模式' : connect ? '重新连接' : '启动并连接', async () => {
      if (!current()) return;
      actions.replaceChildren();
      detail.textContent = restart ? '正在等待应用退出并重新启动…' : '正在接入桌面，请稍候…';
      try { await waitForDesktop(await api(path, { token: plan.token, confirm: true })); }
      catch (error) { fail(error); }
    }, true);
  } catch (error) { fail(error); }
}

byId('desktop-connections').addEventListener('click', desktopConnections);
byId('config-processes').addEventListener('click', manageProcesses);
byId('composer-cdp').addEventListener('click', () => void recoverDesktop(activeAgent));

byId('composer-follow').addEventListener('click', () => {
  if (state?.desktopSwitch) void syncCodexWindow({ moved: state.desktopSwitch });
});

byId('composer-reconnect')?.addEventListener('click', () => {
  if (!selected) return;
  if (windowRetry) return void retryCodexWindow(windowRetry, false);
  if (state?.desktopPrompt) return showDesktopPrompt(selected);
  if (activeAgent === 'codex' && desktopWindows.supports('codex')) {
    return void desktopWindows.enter('codex', selected, { switching: true });
  }
  resetActivation();
  if (state?.activation === 'available') {
    activation.separate = Boolean(state.desktopSwitch);
    activation.reopenWindow = state.windowClosed === true;
    void activateCurrent();
  } else {
    openThreadStream(selected);
  }
});
byId('config-back').addEventListener('click', event => {
  event.preventDefault();
  if (history.state?.fromChat && history.length > 1) history.back();
  else {
    syncChatPath();
    syncConfigRoute();
  }
});
window.addEventListener('popstate', syncConfigRoute);
byId('config-model').addEventListener('click', () => byId('model-trigger').click());
byId('config-policy').addEventListener('click', () => byId('approval-trigger').click());
byId('config-share-thread')?.addEventListener('click', () => shareConversation(true));
byId('config-manage-shares')?.addEventListener('click', manageShareLinks);
byId('config-copy-thread').addEventListener('click', async () => {
  try {
    await copyText(location.origin + chatPath());
    byId('config-thread-status').textContent = '已复制自用链接，打开时仍需配对。';
  } catch (error) { byId('config-thread-status').textContent = error.message; }
});
threadTrigger.addEventListener('click', () => openThreads());

function tokenSummary(usage) {
  if (!Number.isFinite(usage?.used) || !usage.limit) return '';
  const short = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
  return short.format(usage.used) + ' / ' + short.format(usage.limit) + ' tokens';
}

let quotaRefresh = 0;
let quotaRefreshTimer;
let lastQuotaResult;
const agentQuotas = new Map();
let allQuotasRefresh = 0;

function rememberQuota(id, data) {
  if (quotaNotice(data) || data?.windows?.length || Number.isFinite(data?.percent)) {
    agentQuotas.set(id, data);
  } else if (agentInfo(id)?.client === 'kimi' || id.startsWith('kimi')) {
    data = { percent: null, reason: 'unavailable' };
    agentQuotas.set(id, data);
  }
  return data;
}

async function refreshAllAgentQuotas(force = false) {
  if (!byId('pairing').hidden) return;
  const params = new URLSearchParams();
  for (const entry of visibleClients()) params.append('agent', entry.id);
  if (!params.size) return;
  if (force) params.set('refresh', '1');
  const req = ++allQuotasRefresh;
  try {
    const res = await api('/api/quotas?' + params);
    if (req !== allQuotasRefresh || !res?.quotas) return;
    for (const [id, data] of Object.entries(res.quotas)) rememberQuota(id, data);
    const menu = byId('settings-menu');
    if (menu && !menu.hidden) renderSettingsMenu();
  } catch {}
}

function formatQuotaReset(entry) {
  const raw = String(entry?.resetText || '').trim();
  if (raw) {
    const match = raw.match(/Resets?\s+in\s+(.+)/i);
    if (match) {
      const zh = match[1]
        .replace(/(\d+)\s*d\b/gi, '$1天')
        .replace(/(\d+)\s*h\b/gi, '$1小时')
        .replace(/(\d+)\s*m\b/gi, '$1分钟')
        .replace(/\s+/g, '');
      return zh + '后重置';
    }
    return raw;
  }
  if (Number.isFinite(entry?.resetsAt) && entry.resetsAt > 0) {
    return new Date(entry.resetsAt * 1000).toLocaleString('zh-CN') + ' 重置';
  }
  return '';
}

function renderQuotaIndicator(data) {
  renderPoolTrigger();
  const result = displayQuota(data, state?.pool?.id);
  const quota = byId('quota');
  const visible = preferenceFlag('show-quota') && byId('pairing').hidden;
  if (!visible || !result) {
    quota.hidden = true;
    return;
  }
  const notice = quotaNotice(result);
  if (notice) {
    quota.hidden = false;
    quota.title = `${agentLabel()} 额度 · ${notice}`;
    quota.setAttribute('aria-label', quota.title);
    quota.replaceChildren(element('span', notice, 'settings-client-countdown'));
    return;
  }
  const prefix = result.group ? `${agentLabel()} · ${result.group}` : agentLabel();
  const windows = Array.isArray(result.windows) ? result.windows.filter(win => Number.isFinite(win?.percent)) : [];
  if (windows.length) {
    const parts = windows.map(win => {
      const reset = formatQuotaReset(win);
      return `${win.label || win.shortLabel} ${win.percent}%${reset ? `（${reset}）` : ''}`;
    });
    const summary = `${prefix}：${parts.join(' / ')}${result.stale ? '（缓存）' : ''}`;
    quota.hidden = false;
    quota.title = summary;
    quota.setAttribute('aria-label', summary);
    quota.replaceChildren(...windows.map(win => {
      const slot = element('span', '', 'quota-slot');
      const short = win.shortLabel || (win.id === '5h' ? '5h' : win.id === 'weekly' ? '周' : '');
      if (short) slot.append(element('span', short, 'quota-tag'));
      const winReset = formatQuotaReset(win);
      const winTitle = `${win.label || short}剩余 ${win.percent}%${winReset ? '，' + winReset : ''}`;
      slot.append(createUsageCircle(win.percent, winTitle, { remaining: true }));
      return slot;
    }));
    if (result.stale) quota.append(element('span', '缓存', 'quota-tag'));
    return;
  }
  if (!Number.isFinite(result.percent)) {
    quota.hidden = true;
    return;
  }
  const reset = formatQuotaReset(result);
  const title = `${prefix} 剩余额度 ${result.percent}%${reset ? '，' + reset : ''}${result.stale ? '（缓存）' : ''}`;
  quota.hidden = false;
  quota.title = title;
  quota.setAttribute('aria-label', title);
  quota.replaceChildren(createUsageCircle(result.percent, title, { remaining: true }));
  if (result.stale) quota.append(element('span', '缓存', 'quota-tag'));
}

function renderPoolTrigger() {
  const button = byId('pool-trigger');
  if (!configPage.hidden) configuration.highlightPoolAccount();
  const visible = activeAgent?.endsWith('-pool') && selected && conversationMode === 'codex';
  button.hidden = !visible;
  if (!visible) return;
  const account = sessionAccount(state?.threadId === selected ? state : undefined);
  const data = lastQuotaResult?.agent === activeAgent ? lastQuotaResult.data : undefined;
  const name = account.label || (account.id && data?.pool?.find(row => row.id === account.id)?.label);
  button.title = [account.text, name, '切换账号'].filter(Boolean).join(' · ');
  button.setAttribute('aria-label', button.title);
  updatePoolSheet?.();
}

function poolOrderSaved() {
  agentQuotas.delete(activeAgent);
  lastQuotaResult = undefined;
  // Saving replaces this pool's provider. Reopen the same conversation
  // without resetting the local draft, attachments or scroll position.
  if (selected && conversationMode === 'codex') {
    if (state?.pool && activeAgent === 'codex-pool') state = { ...state, pool: undefined };
    openThreadStream(selected, new AbortController().signal);
  }
  renderPoolTrigger();
  void refreshQuota();
}

function openPoolSheet() {
  const agent = activeAgent, generation = hostGeneration, thread = selected;
  if (!agent?.endsWith('-pool')) return;
  const current = () => generation === hostGeneration && agent === activeAgent && thread === selected;
  const content = showSheet(agentLabel() + ' · 切换账号');
  updatePoolSheet = showPoolAccounts({
    otherThreads: threads.filter(row => row.id !== thread).length,
    threadId: machine?.capabilities?.taskReview?.scopedPool ? thread : undefined,
    content, agent, api, current, formatReset: formatQuotaReset,
    session: () => state?.threadId === thread ? state : undefined,
    snapshot: lastQuotaResult?.agent === agent ? lastQuotaResult.data : undefined,
    onQuota: data => {
      ++quotaRefresh;
      lastQuotaResult = { agent, data: rememberQuota(agent, data) };
      renderQuotaIndicator(data);
    },
    saved: poolOrderSaved,
    switched: (label, scope) => {
      sheet.close();
      if (scope === 'review') return showFeedback('已清除交接提醒，未发送指令。');
      if (scope === 'thread') return showFeedback(label ? '仅本会话下次优先使用「' + label + '」。' : '本会话已恢复自动选择。');
      showFeedback('已将「' + label + '」设为首选，下一条消息优先使用。');
    },
    manage: sheetAction('shield', '管理聚合账号', () => {
      sheet.close();
      openFullConfiguration('#config-accounts');
    })
  });
  dismissSheetContent = () => { updatePoolSheet = undefined; };
}

byId('pool-trigger').addEventListener('click', openPoolSheet);

function openQuotaSheet() {
  if (activeAgent?.endsWith('-pool')) return openPoolSheet();
  const snapshot = lastQuotaResult;
  if (!snapshot || snapshot.agent !== activeAgent) return;
  const result = snapshot.data;
  const content = showSheet(`${agentLabel()} 剩余额度`);
  const body = element('div');
  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  function fill(data) {
    body.replaceChildren();
    status.textContent = '';
    if (data?.reason === 'login_required') {
      body.append(element('p', 'Kimi 授权已失效或尚未登录。请在多账号管理中为该账号选择「设备码登录」。', 'subtext'),
        sheetAction('shield', '前往账号管理', () => {
          sheet.close();
          openFullConfiguration('#config-accounts');
        }));
      return;
    }
    if (data?.reason === 'unavailable') {
      body.append(element('p', '暂时无法获取额度，请稍后点击「刷新额度」重试。', 'subtext'));
      return;
    }
    const groups = Array.isArray(data?.groups) && data.groups.length
      ? data.groups
      : Array.isArray(data?.windows) && data.windows.length
        ? [{ name: data.group || agentLabel(), windows: data.windows }]
        : Number.isFinite(data?.percent)
          ? [{ name: agentLabel(), windows: [{ id: 'primary', label: '剩余额度', percent: data.percent, resetsAt: data.resetsAt }] }]
          : [];
    if (!groups.length) {
      body.append(element('p', '当前暂未获取到额度信息。', 'subtext'));
      return;
    }
    for (const group of groups) {
      const card = element('section', '', 'quota-detail-group');
      const isCurrent = Boolean(data?.group && group.name === data.group);
      if (isCurrent) card.dataset.active = 'true';
      const head = element('div', '', 'quota-detail-head');
      head.append(element('strong', group.name));
      if (isCurrent) head.append(element('span', '当前模型', 'quota-detail-badge'));
      card.append(head);
      appendWindows(card, group.windows ?? []);
      body.append(card);
    }
    function appendWindows(card, windows) {
      for (const win of windows) {
        if (!Number.isFinite(win?.percent)) continue;
        const row = element('div', '', 'quota-detail-row');
        const label = win.label || (win.id === '5h' ? '5小时额度' : win.id === 'weekly' ? '周额度' : '剩余额度');
        const reset = formatQuotaReset(win);
        const copy = element('div', '', 'quota-detail-copy');
        copy.append(element('strong', label));
        copy.append(element('small', reset || '当前满额 / 暂无重置倒计时'));
        const pct = element('span', `${win.percent}%`, 'quota-detail-pct');
        row.append(createUsageCircle(win.percent, `${label} ${win.percent}%`, { remaining: true }), copy, pct);
        card.append(row);
      }
    }
    if (Number.isFinite(data?.updatedAt)) {
      status.textContent = (data.stale ? '刷新失败，上次更新于 ' : '更新于 ') + new Date(data.updatedAt).toLocaleTimeString('zh-CN');
    } else {
      status.textContent = '';
    }
  }
  fill(result);
  const refreshBtn = sheetAction('refresh', '刷新额度', async () => {
    refreshBtn.disabled = true;
    status.textContent = '正在刷新额度…';
    try {
      const next = await refreshQuota(true);
      if (sheet.open && body.isConnected) fill(next || lastQuotaResult?.data);
    } finally {
      refreshBtn.disabled = false;
    }
  });
  content.append(body, status, refreshBtn);
}

byId('quota').addEventListener('click', openQuotaSheet);

async function refreshQuota(force = false) {
  const request = ++quotaRefresh;
  const requestedAgent = activeAgent;
  const quota = byId('quota');
  if (!preferenceFlag('show-quota') || !byId('pairing').hidden || (requestedAgent !== 'codex' && !agentCapabilities().quota && !state?.cdp)) {
    quota.hidden = true;
    return null;
  }
  const endpoint = agentBase(requestedAgent) + '/rate-limits' + (force ? '?refresh=1' : '');
  const response = await api(endpoint).catch(() => null);
  if (request !== quotaRefresh || requestedAgent !== activeAgent) return null;
  const result = rememberQuota(requestedAgent, response);
  lastQuotaResult = { agent: requestedAgent, data: result };
  renderQuotaIndicator(result);
  return result;
}

function showEmptyThreads() {
  dock.hidden = true;
  updateSession();
  notice.hidden = false;
  notice.textContent = activeAgent ? `暂无 ${agentLabel()} 会话。` : '还没有选择客户端';
}

function updateSession() {
  syncClientIcon();
  renderPoolTrigger();
  const row = threads.find(thread => thread.id === selected);
  const title = state?.title || row?.title || (threads.length || !activeAgent ? agentLabel() : '暂无会话');
  const wsName = row?.workspace || 'MORAI';
  const wsNode = byId('workspace-name');
  wsNode.dataset.placeholder = String(wsName === 'MORAI');
  const titleNode = byId('thread-name');
  if (row?.workspace) bindInlineTranslation(wsNode, wsName, 'workspaces', 'workspace');
  else wsNode.textContent = wsName;
  if (selected && (state?.title || row?.title)) bindInlineTranslation(titleNode, title, 'titles', 'title');
  else titleNode.textContent = title;
  threadTrigger.title = title;
  const configOpen = !configPage.hidden;
  const isChatgpt = conversationMode === 'chatgpt';
  const liveCodex = !isChatgpt && state?.connection === 'live' && state.threadId === selected;
  byId('plan-mode-indicator').hidden = !liveCodex || state.collaborationMode !== 'plan';
  const goal = liveCodex ? state.goal : undefined;
  const goalIndicator = byId('goal-indicator');
  goalIndicator.hidden = !goal;
  if (goal) {
    goalIndicator.dataset.status = goal.status;
    byId('goal-indicator-status').textContent = goalStatuses[goal.status] ?? goal.status;
    byId('goal-indicator-objective').textContent = goal.objective;
  }
  document.title = configOpen ? '配置中心 · MORAI' : isChatgpt ? chatgpt.title() + ' · ChatGPT | MORAI' :
    selected ? title + ' | MORAI' : 'MORAI · ' + agentLabel();
  if (configOpen) {
    byId('config-thread').hidden = isChatgpt || !selected || threadTrigger.disabled;
    byId('config-thread-title').textContent = title;
    byId('config-back').href = chatPath();
  }
  byId('model-label').textContent = state?.model || agentLabel();
  byId('effort').textContent = state?.effort ? '· ' + (efforts[state.effort] || state.effort) : '';
  const speedLabel = byId('speed');
  speedLabel.hidden = !state?.serviceTier || state.serviceTier === 'default';
  speedLabel.textContent = speedLabel.hidden ? '' : '· ' + (speeds[state.serviceTier] || state.serviceTier);
  const permKey = state?.sandboxMode === 'dangerFullAccess' && state.approvalPolicy === 'never'
    ? 'full-access'
    : (typeof state?.currentPermission === 'string' && state.currentPermission.trim()) || state?.approvalPolicy || '';
  const permMeta = permKey ? permissionModeMeta(permKey) : { label: '审批与权限', tone: 'safe', icon: 'shield' };
  byId('policy-label').textContent = permMeta.label;
  const policyIconEl = byId('policy-icon');
  if (policyIconEl) policyIconEl.replaceChildren(icon(permMeta.icon || 'shield'));
  const approvalTriggerEl = byId('approval-trigger');
  approvalTriggerEl.dataset.tone = permMeta.tone || 'safe';
  approvalTriggerEl.dataset.pending = Boolean(state?.approvals?.length);
  const mergedTriggerEl = byId('session-options-trigger');
  if (mergedTriggerEl) mergedTriggerEl.dataset.permTone = permMeta.tone || 'safe';
  syncComposerLayout();
  const usage = state?.tokenUsage;
  const tokens = byId('tokens');
  const tokenValue = byId('token-summary');
  const summary = tokenSummary(usage);
  tokens.hidden = !summary || !preferenceFlag('show-context');
  tokenValue.hidden = !summary || !preferenceFlag('show-token-summary');
  if (summary) {
    const percent = Math.min(100, Math.max(0, Math.round(usage.used / usage.limit * 100)));
    tokens.title = summary + '（' + percent + '%）';
    tokens.setAttribute('aria-label', tokens.title);
    tokens.replaceChildren(createUsageCircle(percent, '上下文 ' + summary, { remaining: false, tone: 'blue' }));
    tokenValue.textContent = summary;
  } else {
    tokens.replaceChildren();
    tokenValue.textContent = '';
  }
}

function clearsModelDefault(patch) {
  return Object.values(patch ?? {}).some(entry => entry.model === '' && entry.effort === '');
}

async function saveClientDefaults(patch) {
  const { clientDefaults } = await api('/api/client-defaults', patch);
  for (const [client, fields] of Object.entries(patch)) {
    const saved = clientDefaults?.clients?.[client];
    if (Object.entries(fields).some(([key, value]) => saved?.[key] !== value)) {
      throw new Error('电脑端未确认新会话默认设置，请重新读取后核对。');
    }
  }
}

const dismissSetting = () => 'dismiss-codex-tips:' + machine?.id;
let dismissCheck, lastDismissedTip = 0;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state?.desktopPrompt) void dismissKnownTip(selected);
});
async function dismissKnownTip(target) {
  if (machine?.capabilities?.desktopDialogs) return desktopDialogs.refresh();
  if (!machine?.id || preference(dismissSetting(), 'off') !== 'on' || !target || dismissCheck ||
      Date.now() - lastDismissedTip < 30000) return;
  const generation = hostGeneration;
  const active = () => generation === hostGeneration && activeAgent === 'codex' && target === selected &&
    state?.desktopPrompt && conversationMode === 'codex' && !document.hidden && !sheet.open && configPage.hidden &&
    preference(dismissSetting(), 'off') === 'on';
  if (!active()) return;
  const query = '?threadId=' + encodeURIComponent(target);
  dismissCheck = true;
  try {
    const { prompt } = await api('/api/control/prompt' + query);
    if (!active() || prompt?.kind !== 'dialog' || !prompt.auto || prompt.buttons?.length !== 1) return;
    lastDismissedTip = Date.now();
    await api('/api/control/prompt/resolve' + query, { operation: prompt.operation, version: prompt.version,
      buttonId: prompt.buttons[0].id, automatic: true });
  } catch { /* Preserve the manual action when a window changes or access expires. */ }
  finally { dismissCheck = false; }
}

function showDesktopPrompt(target, operation, defaultPatch) {
  if (!operation && machine?.capabilities?.desktopDialogs && desktopDialogs.reveal()) return;
  const content = showSheet('处理 Codex 桌面弹窗');
  const card = element('div', '');
  if (!operation) card.dataset.desktopPromptFallback = '';
  content.append(card);
  if (machine?.id && !machine.capabilities?.desktopDialogs) {
    const label = element('label', '自动关闭常见提示', 'setting-row');
    const input = element('input');
    input.type = 'checkbox';
    input.checked = preference(dismissSetting(), 'off') === 'on';
    input.onchange = () => {
      if (!active()) return;
      try { localStorage.setItem('morai:' + dismissSetting(), input.checked ? 'on' : 'off'); }
      catch { input.checked = false; }
      if (input.checked) void check();
    };
    label.append(input);
    content.append(label, element('p', '仅在此设备查看这台电脑的会话时生效。只自动关闭已识别的欢迎、新功能、快捷键等单按钮提示。登录、授权、付费等请手动处理。', 'subtext'));
  }
  const generation = hostGeneration;
  const active = () => generation === hostGeneration && selected === target && activeAgent === 'codex' &&
    sheet.open && card.isConnected;
  const query = '?threadId=' + encodeURIComponent(target);
  const remote = () => sheetAction('computer', '打开原窗口查看', () => openRemote(target, true));
  let timer, previous, busy = false;
  dismissSheetContent = () => clearTimeout(timer);
  async function check() {
    if (!active() || busy) return;
    busy = true;
    clearTimeout(timer);
    try {
      const { prompt } = await api('/api/control/prompt' + query + (operation ? '&operation=' + encodeURIComponent(operation) : ''));
      if (!active()) return;
      if (!prompt) {
        if (operation?.startsWith('dialog:')) operation = undefined;
        previous = undefined;
        card.replaceChildren(element('p', '无法确认原弹窗，请在远程画面或电脑上检查。'), remote(),
          sheetAction('refresh', '重新检查', check));
        return;
      }
      if (prompt.done) {
        if (prompt.kind === 'dialog') {
          byId('sheet-title').textContent = 'Codex 桌面弹窗';
          card.replaceChildren(element('p', operation ? '弹窗已关闭，可以继续操作。' : '当前会话没有检测到遮挡弹窗。'),
            sheetAction('refresh', '重新检查', () => { operation = previous = undefined; void check(); }), remote());
          if (operation && state?.desktopPrompt) openThreadStream(target);
          return;
        }
        byId('sheet-title').textContent = prompt.matched ? '已确认设置' : '请核对桌面设置';
        const { actual, expected } = prompt;
        const describe = value => [value.model, efforts[value.effort] || value.effort, speeds[value.serviceTier] || value.serviceTier,
          ({ 'full-access': '完整访问', manual: '手动审批', 'auto-review': '自动审批' })[value.permission] || value.permission].filter(Boolean).join(' · ');
        card.replaceChildren(element('p', actual ? '当前设置为 ' + describe(actual) : prompt.message || '暂未确认结果，请重新检查设置。'));
        if (!prompt.matched && expected) card.append(element('p', '预期为 ' + describe(expected), 'subtext'));
        if (defaultPatch && prompt.matched) {
          await saveClientDefaults(defaultPatch);
          card.append(element('p', clearsModelDefault(defaultPatch) ? '已恢复跟随客户端默认模型与推理强度。' : '已设为新建会话默认设置。', 'subtext'));
        }
        card.append(sheetAction('refresh', '重新读取设置', () => byId('model-trigger').click()));
        return;
      }
      operation = prompt.operation;
      timer = setTimeout(check, 950);
      if (!machine?.capabilities?.desktopDialogs && prompt.kind === 'dialog' && prompt.auto && prompt.buttons?.length === 1 &&
          machine?.id && preference(dismissSetting(), 'off') === 'on' && !document.hidden && Date.now() - lastDismissedTip >= 30000) {
        clearTimeout(timer);
        lastDismissedTip = Date.now();
        await api('/api/control/prompt/resolve' + query, { operation, version: prompt.version,
          buttonId: prompt.buttons[0].id, automatic: true });
        timer = setTimeout(check, 300);
        return;
      }
      const key = JSON.stringify(prompt);
      if (key === previous) return;
      previous = key;
      card.replaceChildren(element('p', prompt.checking ? '正在核对桌面设置…' : prompt.title));
      if (prompt.body) card.append(element('p', prompt.body, 'subtext'));
      if (prompt.expired) card.append(element('p', '本次点击授权已过期，请在远程画面或电脑上处理。'));
      for (const choice of prompt.buttons) {
        const button = element('button', /^(关闭|关闭对话框|关闭弹窗|close|close dialog|dismiss)$/i.test(choice.label)
          ? '关闭桌面弹窗' : choice.label, 'action-button');
        button.type = 'button';
        button.addEventListener('click', async () => {
          if (busy || !active()) return;
          clearTimeout(timer);
          busy = true;
          previous = undefined;
          card.replaceChildren(element('p', prompt.kind === 'dialog' ? '正在处理桌面弹窗…' : '正在核对桌面设置…'));
          try {
            await api('/api/control/prompt/resolve' + query, { operation, version: prompt.version, buttonId: choice.id });
          } catch (error) {
            card.replaceChildren(element('p', error.message), sheetAction('refresh', '重新检查', check), remote());
            return;
          } finally { busy = false; }
          void check();
        });
        card.append(button);
      }
      if (defaultPatch) card.append(element('p', '请保持此页面打开，核对成功后再写入新会话默认设置。', 'subtext'));
      card.append(remote());
    } catch (error) {
      previous = undefined;
      card.replaceChildren(element('p', error.message), sheetAction('refresh', '重新检查', check), remote());
    } finally { busy = false; }
  }
  void check();
}

async function sessionSettingsSheet(title, approvalOnly = false, parent = sheetContent.querySelector('.session-options-panel') ?
  () => byId('session-options-trigger').click() : undefined) {
  if (state?.desktopPrompt) return showDesktopPrompt(selected);
  const content = showSheet(title, false, parent);
  const target = selected;
  const unavailable = message => {
    content.append(element('p', message, 'subtext'));
    if (selected === target && state?.connection === 'live') {
      content.append(sheetAction('refresh', '重试读取设置', () => sessionSettingsSheet(title, approvalOnly, parent)));
    }
  };
  if (state?.connection !== 'live') {
    unavailable('这条会话尚未接通，连接后可以检查可用设置。');
    return;
  }
  if (state.managed && !approvalOnly && activeAgent !== 'codex-pool') {
    unavailable('当前会话使用 Codex App Server 的模型设置。');
    return;
  }
  const status = element('p', `正在读取 ${agentLabel()} 可用设置…`, 'subtext');
  content.append(status);
  try {
    const [catalog, defaults] = await Promise.all([
      api(agentBase() + '/threads/' + target + '/settings' + (approvalOnly ? '?approval=1' : '')),
      api('/api/client-defaults').catch(() => null)
    ]);
    if (!sheet.open || !status.isConnected || target !== selected) return;
    status.remove();
    return { content, target, ...catalog, defaults: defaults?.clients?.[activeDefaultKey()] };
  } catch (error) {
    if (status.isConnected) {
      status.remove();
      unavailable(error.message);
    }
  }
}

function choiceField(label) {
  const row = element('label', label, 'setting-row');
  const control = element('select');
  control.setAttribute('aria-label', label);
  row.append(control);
  return { row, control };
}

function setChoices(control, choices, value, unavailableLabel) {
  control.replaceChildren(...choices.map(choice => new Option(choice.name, choice.id)));
  if (value && !choices.some(choice => choice.id === value)) {
    const option = new Option(unavailableLabel || value, value);
    option.disabled = true;
    control.add(option, 0);
  }
  if (value) control.value = value;
  control.disabled = choices.length === 0;
}

function addSettingsSave(form, target, label, getUpdates, getDefaultPatch) {
  const note = element('p', '', 'subtext');
  note.setAttribute('role', 'status');
  const button = element('button', label, 'action-button primary');
  button.type = 'submit';
  form.append(note, button);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled || selected !== target) return;
    const update = getUpdates();
    if (!update) return;
    const defaultPatch = typeof getDefaultPatch === 'function' ? getDefaultPatch() : null;
    const hasSessionUpdate = Object.keys(update).length > 0;
    const hasDefaultUpdate = Boolean(defaultPatch && Object.keys(defaultPatch).length > 0);
    if (!hasSessionUpdate && !hasDefaultUpdate) {
      sheet.close();
      return;
    }
    button.disabled = true;
    note.textContent = '正在保存…';
    const version = feedbackVersion;
    try {
      if (hasSessionUpdate) {
        const result = await api(agentBase() + '/threads/' + target + '/settings', update);
        if (result?.operation && activeAgent === 'codex') {
          if (form.isConnected && sheet.open && target === selected) showDesktopPrompt(target, result.operation, defaultPatch);
          return;
        }
      }
      if (hasDefaultUpdate) {
        await saveClientDefaults(defaultPatch);
      }
      if (form.isConnected && sheet.open) sheet.close();
      if (update.model && activeAgent === 'antigravity') void refreshQuota();
      if (target === selected && version === feedbackVersion) {
        let msg = '已保存会话设置';
        if (clearsModelDefault(defaultPatch)) msg = '新建会话已恢复跟随客户端默认模型与推理强度';
        else if (hasDefaultUpdate) msg = hasSessionUpdate ? '已保存会话设置，并设为新建会话默认' : '已设为新建会话默认设置';
        if (configPage.hidden) showFeedback(msg);
        else byId('config-thread-status').textContent = msg + '。';
      }
    } catch (error) {
      note.textContent = localizeError(error, '保存设置失败，请稍后重试。');
      dismissibleError(note);
    } finally {
      button.disabled = false;
    }
  });
}

byId('session-options-trigger')?.addEventListener('click', () => {
  const content = showSheet('模型与审批权限');
  const panel = element('div', '', 'session-options-panel');

  const modelSummary = [
    byId('model-label')?.textContent,
    byId('effort')?.textContent,
    byId('speed')?.hidden ? '' : byId('speed')?.textContent
  ].filter(Boolean).join(' ').trim() || agentLabel();
  const policySummary = byId('policy-label')?.textContent || '审批与权限';
  const pendingCount = state?.approvals?.length ?? 0;

  const makeCard = (glyph, title, detail, pending, onClick) => {
    const btn = element('button', '', 'session-option-card');
    btn.type = 'button';
    if (pending) btn.dataset.pending = 'true';
    const copy = element('span', '', 'session-option-copy');
    copy.append(element('strong', title), element('small', detail));
    btn.append(icon(glyph), copy, icon('chevron-right'));
    btn.addEventListener('click', onClick);
    return btn;
  };

  const currentPermKey = state?.sandboxMode === 'dangerFullAccess' && state.approvalPolicy === 'never'
    ? 'full-access'
    : (typeof state?.currentPermission === 'string' && state.currentPermission.trim()) || state?.approvalPolicy || '';
  const currentPermMeta = currentPermKey ? permissionModeMeta(currentPermKey) : { icon: 'shield', tone: 'safe' };
  const policyCard = makeCard(
    currentPermMeta.icon || 'shield',
    '审批与权限模式',
    pendingCount ? `当前：${policySummary} · ${pendingCount} 项待审批` : `当前：${policySummary}`,
    pendingCount > 0,
    () => void openApprovalSheet()
  );
  policyCard.dataset.permTone = currentPermMeta.tone || 'safe';
  panel.append(
    makeCard('sparkles', '模型、强度与速度', `当前：${modelSummary}`, false, () => byId('model-trigger').click()),
    policyCard
  );
  content.append(panel);

  const usage = state?.tokenUsage;
  if (tokenSummary(usage)) {
    content.append(element('p', '最近一轮上下文用量 ' + tokenSummary(usage), 'subtext'));
    const bar = element('progress', '', 'progress-meter');
    bar.max = usage.limit;
    bar.value = usage.used;
    bar.setAttribute('aria-label', '上下文用量');
    content.append(bar);
  }
});

byId('model-trigger').addEventListener('click', async () => {
  const settings = await sessionSettingsSheet('模型、强度与速度');
  if (!settings) return;
  const { content, target, current, models, defaults } = settings;
  const key = activeDefaultKey();
  const pooled = key.endsWith('-pool');
  const saveSpeed = key === 'codex-pool';
  const desktopModels = Boolean(state?.cdp);
  const form = element('form', '', 'thread-settings');
  const model = choiceField('模型');
  const effort = choiceField('推理强度');
  const speed = choiceField('速度');
  const customModel = settings.draft && !models.length;
  if (customModel) {
    const input = element('input');
    input.setAttribute('aria-label', '模型');
    input.placeholder = '输入模型名称，留空跟随账号';
    input.maxLength = 160;
    input.value = current.model || '';
    model.control.replaceWith(input);
    model.control = input;
  } else setChoices(model.control, models, current.model);
  const detail = element('p', '', 'subtext');
  const ultra = element('label', '', 'policy-confirm');
  const confirmUltra = element('input');
  const automatic = element('label', '', 'policy-confirm');
  const autoUltra = element('input');
  autoUltra.type = 'checkbox';
  automatic.append(autoUltra, element('span', '仅本次遇到 Ultra 提示时，自动点击「使用完整访问权限」'));
  confirmUltra.type = 'checkbox';
  ultra.append(confirmUltra, element('span', '确认在完全访问权限下启用 Ultra。Codex 可无需询问地运行命令、联网和修改文件。'));
  const requiresUltraConfirmation = () => desktopModels && current.currentPermission === 'full-access' &&
    effort.control.value === 'ultra' && (current.effort !== 'ultra' || model.control.value !== current.model);
  function syncUltra() {
    ultra.hidden = !requiresUltraConfirmation();
    automatic.hidden = ultra.hidden;
    autoUltra.checked = false;
    confirmUltra.required = !ultra.hidden;
    if (ultra.hidden) confirmUltra.checked = false;
  }
  function updateFields(keepEffort, keepSpeed) {
    const selectedModel = models.find(candidate => candidate.id === model.control.value);
    const options = customModel ? Object.keys(efforts).filter(id => id !== 'persistent' || saveSpeed) : selectedModel?.efforts ?? [];
    const availableEfforts = options.map(id => ({ id, name: efforts[id] || id }));
    if (customModel) availableEfforts.unshift({ id: '', name: '跟随账号' });
    const availableSpeeds = selectedModel?.speeds ?? [];
    const nextEffort = availableEfforts.some(choice => choice.id === keepEffort) ? keepEffort : selectedModel?.defaultEffort;
    const nextSpeed = availableSpeeds.some(choice => choice.id === keepSpeed) ? keepSpeed : 'default';
    setChoices(effort.control, availableEfforts, nextEffort);
    setChoices(speed.control, availableSpeeds, availableSpeeds.length ? nextSpeed : undefined);
    speed.row.hidden = !availableSpeeds.length;
    showSpeedDetails();
    syncUltra();
  }
  function showSpeedDetails() {
    const selectedModel = models.find(candidate => candidate.id === model.control.value);
    if (desktopModels && selectedModel?.id === 'auto') {
      detail.textContent = '桌面会自动选择模型。选择具体模型可调整强度与速度。';
      return;
    }
    detail.textContent = selectedModel?.speeds?.find(option => option.id === speed.control.value)?.description ||
      (settings.draft ? '首次发送时应用到接手账号，切换账号时沿用。' : '保存后从下一轮生效。');
  }
  const saveDefaultRow = element('label', '', 'policy-confirm');
  const saveAsDefault = element('input');
  saveAsDefault.type = 'checkbox';
  saveDefaultRow.append(saveAsDefault, element('span', `同时设为 ${agentLabel()} 新建会话的默认${saveSpeed ? '模型、推理强度与速度' : '模型与推理强度'}`));
  model.control.addEventListener('change', () => updateFields(effort.control.value, speed.control.value));
  effort.control.addEventListener('change', syncUltra);
  speed.control.addEventListener('change', showSpeedDetails);
  updateFields(current.effort, current.serviceTier);
  const modelFields = () => ({ model: model.control.value.trim(), effort: effort.control.value,
    ...(saveSpeed ? { serviceTier: speed.control.value } : {}) });
  const matchesDefault = () => Boolean(defaults?.model || defaults?.effort || defaults?.serviceTier) &&
    Object.entries(modelFields()).every(([field, value]) => (defaults[field] || '') === value);
  saveAsDefault.defaultChecked = matchesDefault();
  const clearDefault = () => saveAsDefault.defaultChecked && !saveAsDefault.checked && matchesDefault();
  const defaultHint = element('p', '', 'subtext');
  function describeDefault() {
    const saved = [defaults?.model, efforts[defaults?.effort] || defaults?.effort, speeds[defaults?.serviceTier]].filter(Boolean).join(' · ');
    defaultHint.textContent = !defaults ? '未能读取新会话默认设置。' :
      clearDefault() ? (pooled ? '保存后，聚合新会话将跟随普通账号的模型设置。' : '保存后，新会话将恢复跟随客户端默认模型与推理强度。') :
        saved ? '当前新会话默认：' + saved : pooled ? '聚合新会话当前沿用普通账号的模型设置。' : '';
    defaultHint.hidden = !defaultHint.textContent;
  }
  saveAsDefault.addEventListener('change', describeDefault);
  model.control.addEventListener('change', describeDefault);
  effort.control.addEventListener('change', describeDefault);
  speed.control.addEventListener('change', describeDefault);
  describeDefault();
  form.append(model.row, effort.row, speed.row, detail, ultra, automatic, saveDefaultRow, defaultHint);
  addSettingsSave(form, target, '保存设置', () => {
    const values = [['model', model.control.value.trim()], ['effort', effort.control.value], ['serviceTier', speed.control.value]];
    const changes = values.filter(([key, value]) => value && value !== current[key]);
    if (pooled && (changes.length || customModel || (settings.draft && saveAsDefault.checked))) {
      if (saveSpeed) return Object.fromEntries(values.filter(([, value]) => value));
      return modelFields();
    }
    if (!desktopModels || !changes.length) return Object.fromEntries(changes);
    return { ...Object.fromEntries(values.filter(([, value]) => value)),
      ...(requiresUltraConfirmation() ? { confirmUltra: confirmUltra.checked, autoUltra: autoUltra.checked } : {}) };
  }, () => {
    if (saveAsDefault.checked) return { [key]: modelFields() };
    return clearDefault() ? { [key]: { model: '', effort: '', ...(saveSpeed ? { serviceTier: '' } : {}) } } : null;
  });
  content.append(form);
  const usage = state?.tokenUsage;
  if (tokenSummary(usage)) {
    content.append(element('p', '最近一轮 ' + tokenSummary(usage), 'subtext'));
    const bar = element('progress', '', 'progress-meter');
    bar.max = usage.limit;
    bar.value = usage.used;
    bar.setAttribute('aria-label', '上下文用量');
    content.append(bar);
  }
});

const permissionPopover = byId('permission-popover');
let permissionPopoverSeq = 0;

function closePermissionPopover() {
  if (!permissionPopover || permissionPopover.hidden) return;
  permissionPopover.hidden = true;
  permissionPopover.replaceChildren();
  byId('approval-trigger')?.setAttribute('aria-expanded', 'false');
}

document.addEventListener('click', event => {
  if (!permissionPopover || permissionPopover.hidden) return;
  if (permissionPopover.contains(event.target) || byId('approval-trigger')?.contains(event.target)) return;
  closePermissionPopover();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && permissionPopover && !permissionPopover.hidden) {
    event.stopPropagation();
    closePermissionPopover();
  }
});

function buildPermissionChoiceList({ modes, activeMode, defaultMode, disabled, onPick }) {
  const list = element('div', '', 'perm-choice-list');
  const client = activeClientType();
  const buttons = [];
  const sync = currentId => {
    for (const btn of buttons) {
      const selectedItem = btn.dataset.modeId === currentId;
      btn.dataset.selected = String(selectedItem);
      btn.setAttribute('aria-pressed', String(selectedItem));
    }
  };
  for (const modeId of modes) {
    const meta = permissionModeMeta(modeId, client);
    const btn = element('button', '', 'perm-choice-item');
    btn.type = 'button';
    btn.disabled = Boolean(disabled);
    btn.dataset.modeId = modeId;
    btn.dataset.tone = meta.tone;
    const lead = element('span', '', 'perm-choice-icon');
    lead.append(icon(meta.icon || 'shield'));
    const copy = element('span', '', 'perm-choice-copy');
    const head = element('span', '', 'perm-choice-head');
    head.append(element('strong', meta.label, 'perm-choice-title'));
    if (defaultMode && defaultMode === modeId) {
      head.append(element('span', '新建默认', 'perm-choice-default-tag'));
    }
    copy.append(head);
    if (meta.description) copy.append(element('small', meta.description, 'perm-choice-desc'));
    const mark = element('span', '', 'perm-choice-check');
    mark.append(icon('check'));
    btn.append(lead, copy, mark);
    btn.addEventListener('click', () => onPick(modeId, sync));
    buttons.push(btn);
    list.append(btn);
  }
  sync(activeMode ?? '');
  return { list, sync };
}

function confirmAutomaticMode(mode, client) {
  const meta = permissionModeMeta(mode, client);
  return window.confirm(`允许 ${agentLabel()} 使用「${meta.label}」权限？${mode === 'yolo' ? meta.description : '这会解除审批限制。'}`);
}

async function applyPermissionMode(target, permissionMode, activeMode) {
  const client = activeClientType();
  if (permissionMode && permissionMode !== activeMode) {
    const confirmFullAccess = isFullAutoMode(permissionMode);
    if (confirmFullAccess && !confirmAutomaticMode(permissionMode, client)) {
      return false;
    }
    await api(agentBase() + '/threads/' + target + '/settings', { permissionMode, confirmFullAccess });
  }
  return true;
}

async function openPermissionPopover() {
  if (!permissionPopover) return openApprovalSheet();
  if (!permissionPopover.hidden) {
    closePermissionPopover();
    return;
  }
  if (state?.connection !== 'live') {
    showFeedback('这条会话尚未接通，连接后可切换审批权限。', true);
    return;
  }
  const target = selected;
  const seq = ++permissionPopoverSeq;
  permissionPopover.hidden = false;
  byId('approval-trigger')?.setAttribute('aria-expanded', 'true');
  permissionPopover.replaceChildren(element('p', `正在读取 ${agentLabel()} 权限模式…`, 'permission-popover-status'));

  try {
    const [catalog, defaultsData] = await Promise.all([
      api(agentBase() + '/threads/' + target + '/settings?approval=1'),
      api('/api/client-defaults').catch(() => null)
    ]);
    if (seq !== permissionPopoverSeq || permissionPopover.hidden || target !== selected) return;
    if (!catalog.desktopPermissions) {
      closePermissionPopover();
      return openApprovalSheet({ ...catalog, defaults: defaultsData?.clients?.[activeDefaultKey()] });
    }
    const client = activeClientType();
    const { current: activeMode, modes, disabledReason } = catalog.desktopPermissions;
    const key = activeDefaultKey();
    const savedDefault = defaultsData?.clients?.[key]?.permissionMode || '';
    const nodes = [];
    const { list } = buildPermissionChoiceList({
      modes,
      activeMode,
      defaultMode: savedDefault,
      disabled: Boolean(disabledReason),
      onPick: async (pickedMode, sync) => {
        if (pickedMode === activeMode) {
          closePermissionPopover();
          return;
        }
        for (const btn of list.querySelectorAll('button')) btn.disabled = true;
        try {
          const ok = await applyPermissionMode(target, pickedMode, activeMode);
          if (!ok) {
            for (const btn of list.querySelectorAll('button')) btn.disabled = false;
            return;
          }
          sync(pickedMode);
          closePermissionPopover();
          showFeedback(`已切换为「${permissionModeMeta(pickedMode, client).label}」`);
        } catch (error) {
          for (const btn of list.querySelectorAll('button')) btn.disabled = false;
          showFeedback(error.message, true);
        }
      }
    });
    nodes.push(list);
    if (disabledReason) {
      nodes.push(element('p', disabledReason, 'permission-popover-status'));
    }
    const footer = element('div', '', 'permission-popover-footer');
    if (activeMode) {
      const setDefBtn = element('button', savedDefault === activeMode ? '已设为新建默认' : '设为新建会话默认', 'permission-popover-link primary-link');
      setDefBtn.type = 'button';
      setDefBtn.disabled = savedDefault === activeMode;
      setDefBtn.addEventListener('click', async () => {
        setDefBtn.disabled = true;
        try {
          await saveClientDefaults({ [key]: { permissionMode: activeMode } });
          closePermissionPopover();
          showFeedback(`已将「${permissionModeMeta(activeMode, client).label}」设为 ${agentLabel()} 新建会话默认`);
        } catch (error) {
          setDefBtn.disabled = false;
          showFeedback(error.message, true);
        }
      });
      footer.append(setDefBtn);
    }
    const openDefaultsBtn = element('button', '新会话默认设置 ↗', 'permission-popover-link');
    openDefaultsBtn.type = 'button';
    openDefaultsBtn.addEventListener('click', () => {
      closePermissionPopover();
      openFullConfiguration('#config-client-defaults');
    });
    footer.append(openDefaultsBtn);
    nodes.push(footer);
    permissionPopover.replaceChildren(...nodes);
  } catch (error) {
    if (seq !== permissionPopoverSeq || permissionPopover.hidden) return;
    permissionPopover.replaceChildren(element('p', error.message, 'permission-popover-status'));
  }
}

async function openApprovalSheet(preloaded) {
  closePermissionPopover();
  const settings = preloaded ? { content: showSheet('审批与权限'), target: selected, ...preloaded } : await sessionSettingsSheet('审批与权限', true);
  if (!settings) return;
  const { content, target, current, approvalPolicies, permissionProfiles = [], desktopPermissions, defaults } = settings;
  const form = element('form', '', 'thread-settings');
  if (desktopPermissions) {
    const client = activeClientType();
    const key = activeDefaultKey();
    const savedDefault = defaults?.permissionMode || '';
    const { current: activeMode, modes, disabledReason } = desktopPermissions;
    let chosenMode = activeMode ?? '';
    const { list } = buildPermissionChoiceList({
      modes,
      activeMode: chosenMode,
      defaultMode: savedDefault,
      disabled: Boolean(disabledReason),
      onPick: (modeId, sync) => {
        chosenMode = modeId;
        sync(modeId);
      }
    });
    form.append(list);
    if (disabledReason) {
      form.append(element('p', disabledReason, 'subtext'));
    } else {
      const saveDefaultRow = element('label', '', 'policy-confirm');
      const saveAsDefault = element('input');
      saveAsDefault.type = 'checkbox';
      saveDefaultRow.append(saveAsDefault, element('span', `同时设为 ${agentLabel()} 新建会话默认权限`));
      form.append(saveDefaultRow);
      addSettingsSave(form, target, '保存设置', () => {
        const permissionMode = chosenMode;
        if (!permissionMode || permissionMode === activeMode) return {};
        const confirmFullAccess = isFullAutoMode(permissionMode);
        if (confirmFullAccess && !confirmAutomaticMode(permissionMode, client)) return;
        return { permissionMode, confirmFullAccess };
      }, () => {
        if (!saveAsDefault.checked || !chosenMode) return null;
        return { [key]: { permissionMode: chosenMode } };
      });
    }
    content.append(form);
    return;
  }
  const policy = choiceField('审批策略');
  const permissions = choiceField('权限范围');
  const selectedPolicy = typeof current.approvalPolicy === 'string' ? current.approvalPolicy : 'custom';
  const selectedProfile = current.permissionProfile ?? 'custom';
  setChoices(policy.control, approvalPolicies.map(id => ({ id, name: policies[id] || id })), selectedPolicy, '当前由 Codex 配置');
  form.append(policy.row);
  if (permissionProfiles.length) {
    setChoices(permissions.control, permissionProfiles.map(id => ({ id, name: permissionNames[id] || id })),
      selectedProfile, '当前由 Codex 配置');
    const syncFullAccess = () => {
      const enablingFullAccess = permissions.control.value === ':danger-full-access';
      if (enablingFullAccess) policy.control.value = 'never';
      policy.control.disabled = enablingFullAccess || !approvalPolicies.length;
    };
    permissions.control.addEventListener('change', syncFullAccess);
    if (activeAgent === 'codex-pool') syncFullAccess();
    form.append(permissions.row);
    if (permissionProfiles.includes(':danger-full-access')) {
      form.append(element('p', '选择完全访问会移除沙箱限制，并设为不弹审批。', 'subtext'));
    }
  }
  form.append(element('p', '从下一轮生效。已弹出的审批仍可以在会话中处理。', 'subtext'));
  const saveAsDefault = element('input');
  if (activeAgent === 'codex-pool') {
    const row = element('label', '', 'policy-confirm');
    saveAsDefault.type = 'checkbox';
    row.append(saveAsDefault, element('span', `同时设为 ${agentLabel()} 新建会话默认审批策略与权限范围`));
    form.append(row);
    const saved = [policies[defaults?.approvalPolicy], permissionNames[defaults?.permissions]].filter(Boolean);
    if (defaults) form.append(element('p', saved.length ? '当前聚合新会话默认：' + saved.join(' · ') :
      '聚合新会话当前沿用普通账号的默认权限。', 'subtext'));
  }
  const selectedAccess = () => ({
    approvalPolicy: approvalPolicies.includes(policy.control.value) ? policy.control.value : '',
    permissions: permissionProfiles.includes(permissions.control.value) ? permissions.control.value : ''
  });
  addSettingsSave(form, target, '保存设置', () => {
    const access = selectedAccess();
    const changes = Object.fromEntries(Object.entries(access).filter(([key, value]) =>
      value && value !== (key === 'approvalPolicy' ? selectedPolicy : selectedProfile)));
    if (activeAgent === 'codex-pool' && (changes.permissions === ':danger-full-access' ||
        (saveAsDefault.checked && access.permissions === ':danger-full-access')) &&
        !confirmAutomaticMode('full-access', 'codex')) return;
    return changes;
  }, () => saveAsDefault.checked ? { 'codex-pool': selectedAccess() } : null);
  content.append(form);
  if (state?.approvals?.length) content.append(sheetAction('shield', '查看待处理审批', () => {
    sheet.close();
    if (!configPage.hidden) byId('config-back').click();
    approval.scrollTop = 0;
    approval.querySelector('button')?.focus();
  }));
}

byId('approval-trigger').addEventListener('click', event => {
  event.stopPropagation();
  if (!configPage.hidden) return void openApprovalSheet();
  void openPermissionPopover();
});

function renderApprovals(requests, otherRequests, result) {
  const kimiYolo = activeClientType() === 'kimi' && state?.currentPermission === 'yolo';
  const signature = JSON.stringify([requests, otherRequests, result, kimiYolo, [...approvalsInFlight]]);
  if (signature === approvalSignature) return;
  approvalSignature = signature;
  approval.replaceChildren();
  approval.hidden = !requests.length && !otherRequests && !result;
  approval.classList.toggle('approval-resolved', Boolean(result && !requests.length && !otherRequests));
  for (const request of requests) {
    const card = element('article');
    const title = element('strong');
    const titleText = { file: '等待批准文件改动', command: '等待批准命令', desktop: '等待桌面审批', permissions: '等待授权工具权限' };
    title.append(icon('shield'), element('span', titleText[request.kind] ?? '等待审批'));
    card.append(title);
    if (kimiYolo) {
      const reason = request.autoStatus === 'checking' ? '正在核对 Kimi 实时权限。确认 YOLO 后会自动审批，暂时无需操作。'
        : request.autoStatus === 'unverified' ? '无法确认这项审批属于当前 MORAI 任务。请核对后手动处理。'
        : request.autoStatus === 'failed' ? 'Kimi 未确认收到自动审批。为避免重复执行，请核实任务状态后手动处理。'
        : '已开启 YOLO。MORAI 未能自动处理这次工具审批，请手动确认。';
      card.append(element('p', reason, 'subtext'));
    }
    if (request.command) card.append(element('pre', request.command));
    if (request.reason) card.append(element('p', request.reason));
    if (request.permissions) card.append(element('pre', JSON.stringify(request.permissions, null, 2)));
    if (request.cwd) card.append(element('p', request.cwd, 'subtext'));
    const actions = element('div', '', 'approval-actions');
    for (const decision of request.choices) {
      const label = decision === 'accept' && request.kind === 'permissions' ? '本轮允许' : approvalChoices[decision];
      if (!label) continue;
      const allow = decision !== 'decline' && decision !== 'cancel';
      const rule = request.policyChoices?.[decision];
      const details = rule ? JSON.stringify(rule, null, 2) : request.command || request.reason || '';
      const button = element('button', label, 'action-button' + (decision === 'accept' ? ' primary' : ''));
      button.type = 'button';
      const target = selected;
      const operation = target + ':' + request.id;
      button.disabled = approvalsInFlight.has(operation);
      button.addEventListener('click', async () => {
        if (allow && !window.confirm('确认「' + label + '」？\n\n' + details)) return;
        approvalsInFlight.add(operation);
        renderApprovals(state?.approvals ?? [], state?.otherRequests, state?.approvalResult);
        const version = feedbackVersion;
        try {
          const thread = draftKey(target);
          await api(agentBase() + '/threads/' + target + '/approval', { id: request.id, decision });
          usageSummary.handled(thread, 'approval', request.id);
          usageDays.note('handled');
          if (selected === target && version === feedbackVersion) showFeedback(label + '请求已发送');
        } catch (error) {
          if (selected === target && version === feedbackVersion) showFeedback(error.message, true);
        } finally {
          approvalsInFlight.delete(operation);
          if (selected === target && state?.connection === 'live') {
            renderApprovals(state.approvals ?? [], state.otherRequests, state.approvalResult);
          }
        }
      });
      actions.append(button);
    }
    card.append(actions);
    approval.append(card);
  }
  if (otherRequests) {
    approval.append(element('p', `${agentLabel()} 有待处理的请求。`));
    if (agentCapabilities().remoteControl) {
      approval.append(sheetAction('shield', `处理 ${agentLabel()} 请求`, () => nativeRequestSheet(selected)));
    }
  }
  if (result) {
    const kind = result.kind === 'file' ? '文件改动' : '命令';
    const label = {
      resolved: kind + '审批已处理',
      completed: kind + '审批已处理，执行完成',
      failed: kind + '审批已处理，执行失败',
      declined: kind + '已拒绝',
      interrupted: kind + '已中断'
    }[result.status];
    const status = element('p', label, 'subtext');
    status.setAttribute('role', 'status');
    approval.append(status);
  }
}

function clearWindowRetry() {
  if (!windowRetry) return;
  clearTimeout(windowRetry.timer);
  windowRetry = undefined;
  dock.classList.remove('window-retry', 'is-retrying');
  byId('composer-reconnect').disabled = false;
  input.placeholder = '输入消息…';
}

function renderWindowRetry(row) {
  const banner = byId('composer-connection');
  const button = byId('composer-reconnect');
  dock.classList.add('window-retry');
  dock.classList.toggle('is-retrying', !!row.pending);
  banner.hidden = false;
  banner.classList.remove('is-switched');
  byId('composer-follow').hidden = true;
  byId('composer-cdp').hidden = true;
  byId('composer-connection-text').textContent = row.pending ? '正在重新连接电脑…' :
    row.reason + (row.next < windowRetryDelays.length ? ' 将自动重试。' : ' 可手动重试。');
  button.textContent = '重试连接';
  button.hidden = false;
  button.disabled = !!row.pending;
  input.placeholder = '当前仅查看，连接后即可输入';
}

function scheduleWindowRetry(row, delay = windowRetryDelays[row.next]) {
  clearTimeout(row.timer);
  if (delay !== undefined) row.timer = setTimeout(() => void retryCodexWindow(row, true), delay);
}

async function retryCodexWindow(row, automatic) {
  const current = () => row === windowRetry && row.generation === hostGeneration && paired && viewOnly &&
    selected === row.id && activeAgent === 'codex' && conversationMode === 'codex';
  if (!current() || row.pending) return;
  const ready = () => current() && !document.hidden && configPage.hidden && !desktopModeSync && !posting &&
    !voice.localActive && !document.querySelector('dialog[open]') && byId('settings-menu').hidden;
  if (automatic && (!ready() || !navigator.onLine)) return scheduleWindowRetry(row, 3000);
  clearTimeout(row.timer);
  row.pending = true;
  renderWindowRetry(row);
  const result = await desktopWindows.retry(row.id, ready, automatic);
  if (!current()) return;
  row.pending = false;
  if (result?.connected) {
    clearWindowRetry();
    viewOnly = false;
    resetActivation();
    activation.focusDesktop = !automatic;
    // Keep the transcript, scroll position and local draft. Subscribe as a
    // live terminal only after the correct renderer has been confirmed.
    render({ ...state, connection: 'connecting', active: false, readOnly: false, canSend: false }, { keepPosition: true });
    openThreadStream(row.id);
    return;
  }
  if (result) {
    row.reason = result.reason;
    row.next = result.retryWindow ? automatic ? row.next + 1 : 0 : windowRetryDelays.length;
  }
  renderWindowRetry(row);
  scheduleWindowRetry(row);
}

function resetActivation({ cancel = true } = {}) {
  clearTimeout(activation.timer);
  if (cancel) activation.controller?.abort();
  activation.focusController?.abort();
  activation = {};
}

// Ask for focus only after a deliberate selection becomes live. Polling,
// restoring a tab and following the desktop must not raise a window.
function focusCodexWindow(raise = true) {
  if (viewOnly || !machine?.capabilities?.codexWindowFocus || !usesCodexWindows() || keepCodexWindow() ||
      document.hidden || !configPage.hidden || conversationMode !== 'codex' || desktopModeSync ||
      !selected || !state?.cdp || state.threadId !== selected || state.connection !== 'live') return;
  const attempt = activation;
  attempt.focusController?.abort();
  const controller = attempt.focusController = new AbortController();
  const bound = desktopWindows.bound('codex');
  attempt.confirmingWindow = bound;
  void api(agentBase() + '/threads/' + selected + '/activate', {
    windowClient: codexWindowClient(), ...(bound ? { focusBound: raise, reopenWindow: true } : { focusOnly: true })
  }, { signal: controller.signal }).catch(error => {
    if (!controller.signal.aborted && activation === attempt) {
      showFeedback(bound ? error.message : '会话已连接，桌面窗口未能切到前台。', true);
    }
  }).finally(() => {
    if (controller.signal.aborted || activation !== attempt) return;
    attempt.focusController = undefined;
    attempt.confirmingWindow = false;
    // A shared stream can replay a live snapshot, then the former window's
    // position, before the bound window has confirmed this selection.
    if (bound && state?.desktopSwitch && !state.desktopPrompt && !state.cdpUnavailable) {
      openThreadStream(selected, new AbortController().signal);
    } else if (bound && historyFeed && state?.connection === 'live') {
      void showCodexDraft(historyFeed);
      sendQueue.wake();
    }
  });
}

function showActivationMessage(text, pending) {
  notice.textContent = text;
  if (state?.cdp && !byId('composer-connection').hidden && !state.desktopPrompt && !state.cdpUnavailable) {
    byId('composer-connection-text').textContent = text;
    byId('composer-reconnect').hidden = pending;
  }
}

// The first snapshot of a deliberately selected thread can still describe
// the previous desktop view. Only follow a desktop move after this selection
// has gone live. Passive restores and "跟到电脑" never drive the desktop back.
function openingSelectedThread() {
  return activation.focusDesktop && !activation.connected && !viewOnly && activeAgent === 'codex' &&
    state?.cdp && state.threadId === selected && !state.readOnly && !state.windowClosed;
}

function updateActivation() {
  if (viewOnly || activeAgent === 'codex' && desktopWindows?.supports('codex') && !desktopWindows.bound('codex')) return;
  if (state?.desktopPrompt || state?.cdpUnavailable) return;
  if (!selected || conversationMode !== 'codex' || !configPage.hidden || desktopModeSync || chatgpt.importing ||
      state?.connection === 'live') return;
  if (activation.confirmingWindow) {
    showActivationMessage('正在确认桌面会话…', true);
    return;
  }
  if (state?.windowClosed && !activation.reopenWindow && !desktopWindows.bound('codex')) {
    showActivationMessage('此 Codex 窗口已关闭，点击重试可重新打开。', false);
    return;
  }
  if (state?.desktopSwitch && !activation.separate && !openingSelectedThread()) {
    if (activation.connected && !activation.syncing && canFollowWithoutInterrupting()) {
      void syncCodexWindow({ moved: state.desktopSwitch, automatic: true });
    }
    return;
  }
  if (activation.observeOnly && state?.activation === 'available') {
    showActivationMessage('电脑会话已变化，点击重试可重新打开。', false);
    return;
  }
  const modeOnly = state?.cdp && activation.connected;
  if (state?.activation === 'opening' || activation.pending) {
    showActivationMessage(modeOnly ? '正在检查桌面模式…' : '正在连接这条会话…', true);
  }
  if (state?.activation !== 'available' || activation.pending) return;
  if (activation.error) showActivationMessage(activation.error, false);
  if (document.hidden || !navigator.onLine) return;
  if (modeOnly) {
    if (!activation.modeChecked) void activateCurrent(true);
    return;
  }
  if (activation.timer || activation.finished) return;
  void activateCurrent();
}

async function activateCurrent(modeOnly = false) {
  const target = selected;
  const attempt = activation;
  if (attempt.pending || !target) return;
  const isCdp = state?.cdp;
  if (modeOnly) attempt.modeChecked = true;
  else attempt.count = (attempt.count ?? 0) + 1;
  attempt.pending = true;
  if (isCdp) attempt.controller = new AbortController();
  showActivationMessage(modeOnly ? '正在检查桌面模式…' : '正在连接这条会话…', true);
  let delay = modeOnly ? undefined : activationDelays[attempt.count - 1];
  const options = modeOnly ? { recoverModeOnly: true } : isCdp ? { checkDesktopMode: attempt.count === 1 } : {};
  if (isCdp && usesCodexWindows()) options.windowClient = codexWindowClient();
  if (isCdp && (attempt.reopenWindow || desktopWindows.bound('codex'))) options.reopenWindow = true;
  if (isCdp && (keepCodexWindow() || attempt.separate)) options.separateWindow = true;
  try {
    await api(agentBase() + '/threads/' + target + '/activate', options, { signal: attempt.controller?.signal });
    attempt.error = '';
    delay = delay === undefined ? undefined : Math.max(isCdp ? 3000 : 15000, delay);
  } catch (error) {
    attempt.error = error.message;
    if (isCdp && desktopWindows.bound('codex') && error.code === 'WINDOW_BINDING_CHANGED') {
      delay = undefined;
      const feed = historyFeed, generation = hostGeneration;
      const current = () => attempt === activation && feed === historyFeed && hostGeneration === generation &&
        selected === target && paired && !viewOnly && activeAgent === 'codex' && conversationMode === 'codex' &&
        !document.hidden && configPage.hidden && !state?.desktopPrompt && !state?.desktopSwitch && !state?.readOnly;
      if (feed && !feed.activationRebound && current()) {
        feed.activationRebound = true;
        const result = await desktopWindows.retry(target, current, true, attempt.controller?.signal);
        if (current() && result?.connected && result.thread === target) {
          attempt.error = '';
          attempt.modeChecked = false;
          delay = 1500;
          openThreadStream(target, new AbortController().signal);
        } else if (result?.reason) attempt.error = result.reason;
      }
    }
    if ([400, 401, 403, 404].includes(error.status) ||
        ['THREAD_OPEN_UNCONFIRMED', 'THREAD_NOT_VISIBLE', 'THREAD_WINDOW_AMBIGUOUS', 'THREAD_WINDOW_REQUIRED', 'DESKTOP_MODE_MISMATCH'].includes(error.code)) delay = undefined;
  }
  finally {
    attempt.pending = false;
    if (attempt === activation) {
      attempt.controller = undefined;
      if (modeOnly) {
        if (conversationMode === 'codex' && state?.connection !== 'live') {
          showActivationMessage(attempt.error || state?.error || '桌面已切换会话，点击重试可重新打开。', false);
        }
      } else {
        if (!attempt.error && state?.connection !== 'live') showActivationMessage('正在等待桌面确认…', false);
        attempt.finished = delay === undefined;
        if (!attempt.finished) attempt.timer = setTimeout(() => {
          attempt.timer = undefined;
          updateActivation();
        }, delay);
      }
      updateActivation();
    }
  }
}

releaseButton.addEventListener('click', async () => {
  if (!state?.managed || state.active || posting) return;
  const target = selected;
  const version = feedbackVersion;
  releaseButton.disabled = true;
  activation.finished = true;
  try { await api(agentBase() + '/threads/' + target + '/release', {}); }
  catch (error) { if (selected === target && version === feedbackVersion) showFeedback(error.message, true); }
  finally { releaseButton.disabled = false; }
});
document.addEventListener('visibilitychange', updateActivation);
sheet.addEventListener('close', updateActivation);

function render(next, { keepPosition = false } = {}) {
  if (viewOnly) next = { ...next, readOnly: true, canSend: false, desktopPrompt: false, approvals: [], questions: [] };
  const showingCodex = conversationMode === 'codex';
  const history = next.connection === 'history';
  const readable = history || next.connection === 'live';
  const wasLive = state?.connection === 'live';
  const follow = showingCodex && (nearEnd() || !keepPosition && !['history', 'live'].includes(state?.connection) && readable);
  // The pull gesture already shows progress. Don't also move the composer
  // for an intermediate snapshot, but surface errors and prompts immediately.
  const refreshing = keepPosition && next.connection === 'connecting' && !next.error &&
    !next.desktopPrompt && !next.cdpUnavailable && !next.activation;
  const newlyWritable = next.connection === 'live' && next.canSend !== false &&
    (state?.connection !== 'live' || state?.canSend === false);
  const poolChanged = next.pool?.notice && next.pool.notice !== state?.pool?.notice;
  const memberChanged = next.pool?.id !== state?.pool?.id;
  const compatibility = byId('kimi-compatibility');
  if (compatibility) {
    const alert = next.kimiCompatibility;
    const hidden = compatibility.hidden;
    compatibility.hidden = !alert || !readable || next.pool?.switching === true;
    if (!compatibility.hidden && (hidden || memberChanged || alert.summary !== state?.kimiCompatibility?.summary ||
        alert.detail !== state?.kimiCompatibility?.detail || next.threadId !== state?.threadId)) {
      compatibility.open = Boolean(alert.issue);
      compatibility.classList.toggle('has-issue', Boolean(alert.issue));
      compatibility.querySelector('summary').textContent = alert.summary;
      compatibility.querySelector('span').textContent = alert.detail;
    }
  }
  const newDialog = next.desktopPrompt && (!state?.desktopPrompt || next.threadId !== state.threadId);
  state = next;
  if (newDialog && showingCodex) void dismissKnownTip(selected);
  if (memberChanged && lastQuotaResult?.agent === activeAgent) renderQuotaIndicator(lastQuotaResult.data);
  if (poolChanged && !next.pool.switching) {
    showFeedback(next.pool.notice, false);
    void refreshQuota();
  }
  const live = next.connection === 'live';
  if (wasLive && !live && !feedbackSource?.startsWith('send:')) resetFeedback();
  if (live && !activation.connected) {
    const focus = activation.focusDesktop;
    const align = activation.alignWindow;
    resetActivation({ cancel: false });
    activation.connected = true;
    if (focus || align) focusCodexWindow(!!focus);
  }
  if (live) {
    if (historyFeed && next.canSend !== false) historyFeed.activationRebound = false;
    if (showingCodex && next.cdp && historyFeed && !historyFeed.draftChecked && !activation.confirmingWindow) void showCodexDraft(historyFeed);
    activation.separate = false;
    activation.modeChecked = false;
    activation.error = '';
  }
  readVisibleResult();
  dock.hidden = !showingCodex || !selected;
  releaseButton.hidden = next.shared || !next.managed || next.active || Boolean(next.approvals?.length || next.questions?.length);
  input.disabled = Boolean(next.readOnly);
  if (!live) referenceSuggestions.close();
  const connBanner = byId('composer-connection');
  const stateError = next.error ? localizeErrorMessage(next.error, '会话连接异常，请稍后重试。') : '';
  if (connBanner) {
    const blocked = live && next.cdp && next.canSend === false && !next.active && !next.questions?.length && !next.approvals?.length;
    const showConn = showingCodex && Boolean(selected) && (!live || blocked) && !next.readOnly && !refreshing;
    connBanner.hidden = !showConn;
    const moved = showConn && next.cdp && !next.desktopPrompt && !next.cdpUnavailable && next.desktopSwitch;
    const switched = Boolean(moved && !activation.pending && !activation.confirmingWindow && !openingSelectedThread());
    connBanner.classList.toggle('is-switched', switched);
    byId('composer-follow').hidden = !switched;
    if (showConn) {
      const text = stateError || (blocked ? '已显示会话，电脑输入框尚未就绪。' : activation.pending ? `正在连接 ${agentLabel()} 会话…` :
        history ? `已显示历史记录，正在连接 ${agentLabel()}…` : `正在连接 ${agentLabel()}…`);
      const destination = switched && threads.find(row => row.id === moved)?.title;
      byId('composer-connection-text').textContent = switched
        ? (destination ? '电脑已切换到「' + destination + '」' : '电脑已切换会话，当前草稿会留在原会话。') : text;
      const canRecover = next.cdpUnavailable && !next.desktopPrompt && recoveryClients().includes(activeAgent);
      byId('composer-cdp').hidden = !canRecover;
      const retryBtn = byId('composer-reconnect');
      if (retryBtn) {
        retryBtn.hidden = canRecover || !next.desktopPrompt && Boolean(activation.pending);
        retryBtn.textContent = next.desktopPrompt ? '处理弹窗' : switched ? '继续原会话' : '重试';
      }
    }
  }
  // A thread subscription can fall back to a history snapshot while the
  // phone microphone and its independent review socket are still healthy.
  const interrupted = !live && (next.reconnecting || history || ['connecting', 'waiting'].includes(next.connection));
  if (!live && !(interrupted && voice.localActive && !next.readOnly)) voice.cancel();
  updateVoiceButton(live);
  if (readable && showingCodex && !next.readOnly) voice.restoreDraft();
  byId('activity').hidden = !live || !next.active;
  byId('activity-label').textContent = next.approvals?.length ? '等待审批' : next.questions?.length ? '等待回答' :
    next.pool?.switching ? next.pool.notice :
    next.items?.findLast(item => item.variant === 'modelRetry')?.text || `${next.pool?.label || agentLabel()} 正在运行`;
  notice.hidden = refreshing || Boolean(readable && (next.items?.length || next.turns?.some(turn => turn.error)));
  writerReconnect.hidden = !showingCodex || !next.writerReconnect || live;
  notice.textContent = next.cdp && stateError ? stateError : next.reconnecting && stateError ? stateError : history && next.reconnecting ?
    '已显示会话历史，正在建立实时订阅…' : history ?
    '已显示会话历史，正在连接…' :
    live ? '这条会话还没有消息。' : stateError || (next.shared ? '正在订阅共享会话…' : `正在连接 ${agentLabel()} 会话…`);
  if (showingCodex && selected && !readable && !stateError && !historyFeed?.previous?.size && !notice.hidden) {
    const preview = threadPreviews.get(draftKey(selected));
    const text = preview || threads.find(row => row.id === selected)?.preview;
    if (text) {
      const excerpt = element('span', text, 'thread-loading-preview');
      excerpt.dataset.noUiI18n = '';
      notice.append(element('small', preview ? '上次查看' : '会话摘要'), excerpt);
    }
  }
  if (showingCodex && viewOnly) {
    notice.hidden = !!windowRetry;
    writerReconnect.hidden = true;
    releaseButton.hidden = true;
    dock.hidden = !windowRetry;
    if (windowRetry) renderWindowRetry(windowRetry);
    else notice.textContent = '仅查看历史消息 · 重新选择会话即可连接桌面。';
  }
  if (showingCodex && desktopModeSync) {
    notice.hidden = false;
    notice.textContent = '正在切回桌面 Codex…';
  }
  updateActivation();
  if (readable) {
    if (!document.hidden && selected) usageSummary.see(draftKey(selected), next);
    if (!document.hidden && selected && next.items?.length) usageDays.note('read');
    drawLatest(historyFeed, next);
  }
  updateSession();
  if (live) closeSubmittedRequest?.();
  renderApprovals(live ? next.approvals ?? [] : [], live ? next.otherRequests : 0, live ? next.approvalResult : undefined);
  renderQuestions(selected, live ? next.questions ?? [] : []);
  renderTaskPanels(selected, next);
  renderSessionMcp(next);
  renderExtraQuickTools(next);
  floatingPet.updateFromState(next, { visible: configPage.hidden && conversationMode === 'codex' && Boolean(selected) });
  if (newlyWritable) sendQueue.wake();
  if (activeAgent !== 'codex' && (agentCapabilities().quota || live) && (!lastQuotaResult || lastQuotaResult.agent !== activeAgent)) {
    void refreshQuota();
  }
  updateSend();
  if (follow && !historyFeed?.search && !searchNavigation) scrollToEnd();
  locateSearchHit(historyFeed);
  refreshSearchCount();
}

function draftChip(mark, label, removeItem, className = 'attachment') {
  const chip = element('span', '', className);
  chip.title = label;
  const remove = pickerIcon('close', '移除 ' + label, removeItem);
  remove.disabled = posting && posting.threadId === selected;
  chip.append(mark, element('span', label), remove);
  return chip;
}

function renderDraftItems() {
  const wrapper = byId('attachments');
  wrapper.replaceChildren();
  wrapper.hidden = !attachments.length && !references.length;
  for (const entry of references) {
    wrapper.append(draftChip(referenceIcon(entry, selected), entry.label, () => {
      references = references.filter(reference => reference.id !== entry.id);
      renderDraftItems();
    }, 'attachment draft-reference'));
  }
  for (const attachment of attachments) {
    const mark = attachment.preview ? element('img') : icon('file');
    if (attachment.preview) {
      mark.src = attachment.preview;
      mark.alt = '';
    }
    wrapper.append(draftChip(mark, attachment.file.name, () => {
      if (attachment.preview) URL.revokeObjectURL(attachment.preview);
      attachments = attachments.filter(file => file !== attachment);
      renderDraftItems();
    }));
  }
  updateSend();
}

const recentFolderPaths = new Map();

async function chooseAttachmentFolder(folder, current) {
  const host = machine?.id;
  const recent = recentFolderPaths.get(host) || [];
  const cwd = selected ? folderPath(readItem.workspace(selected).cwd) : '';
  const remember = path => {
    if (host && path) recentFolderPaths.set(host, [path, ...recent.filter(other => other !== path)].slice(0, 5));
    return path;
  };
  let matches;
  if (folder.pickPath) {
    matches = [...new Set([cwd, ...recent].filter(Boolean))].map(path => ({ path }));
  } else {
    const named = path => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() === folder.name;
    const known = [...new Set([cwd, ...recent, ...workspaces.map(item => folderPath(item.path))].filter(Boolean))];
    const namedRoots = known.filter(named);
    const roots = [...new Set([cwd, ...namedRoots, ...known].filter(Boolean))].slice(0, 16);
    let local = false;
    try {
      const result = await api('/api/workspaces/folder-match', {
        name: folder.name, modified: folder.modified, hint: folder.hint, roots
      }, { signal: AbortSignal.timeout?.(4000) });
      matches = (result.matches || []).map(match => ({ ...match, path: folderPath(match.path) })).filter(match => match.path);
      local = result.local === true && !window.__moraiRelay?.active;
    } catch {
      // The host may only allow this client to see the workspace paths already in the sidebar.
      matches = namedRoots.map(path => ({ path }));
    }
    if (!current() || sheet.open) return null;
    const exact = matches.find(item => item.explicit);
    const timed = matches.filter(item => item.sameTime);
    // Never infer a path from a bare name, or silently substitute a folder on another host.
    if (local && exact) return remember(exact.path);
    if (local && !folder.hint && timed.length === 1) return remember(timed[0].path);
  }
  return new Promise(resolve => {
    const content = showSheet('引用文件夹路径');
    const finish = path => {
      resolve(current() ? remember(path) : null);
      sheet.close();
    };
    dismissSheetContent = () => resolve(null);
    const form = element('form', '', 'create-form');
    const field = element('input');
    field.type = 'text';
    field.placeholder = machine?.platform === 'darwin' ? '/Users/name/Projects/demo' : 'D:\\Projects\\demo';
    field.autocomplete = 'off';
    field.value = matches.find(match => match.explicit)?.path || folder.hint || '';
    const label = element('label', '', 'create-field');
    label.append(element('span', '文件夹完整路径'), field);
    const status = element('p', !folder.pickPath && !matches.length && !folder.hint
      ? '未能识别完整路径。请选择电脑上的文件夹，或粘贴路径。'
      : '只把路径加入草稿，不上传文件夹内容。', 'subtext');
    status.setAttribute('role', 'status');
    const name = folder.pickPath ? '' : ' · ' + folder.name;
    form.append(element('strong', (machine?.name || '当前电脑') + name, 'folder-path-name'), status);
    for (const { path } of matches) {
      const choice = sheetAction('folder', path, () => finish(path));
      choice.classList.add('folder-path-name');
      form.append(choice);
    }
    const [toggle, picker] = computerFolderPicker(field, null, null, finish);
    const submit = element('button', '加入路径', 'action-button primary');
    submit.type = 'submit';
    form.append(label, toggle, picker, submit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const path = folderPath(field.value);
      if (!path) {
        status.textContent = '请选择文件夹或粘贴完整路径。';
        field.focus();
        return;
      }
      finish(path);
    });
    if (!folder.pickPath) {
      form.append(sheetAction('file', '打包上传 ZIP', () => finish('')),
        element('p', '文件夹在其他设备上时可选择上传，ZIP 可能包含隐藏文件。', 'subtext'));
    }
    content.append(form);
    if (folder.pickPath) toggle.click();
  });
}

const attachmentPickers = [
  ['camera-photo', 'camera', '拍照'],
  ['photo-files', 'image', '选择图片'],
  ['document-files', 'file', '选择文件'],
  ['folder-files', 'folder', '上传文件夹（ZIP）']
];

function readReferenceCatalog(threadId) {
  const now = Date.now();
  const key = activeAgent + ':' + threadId;
  if (referenceCatalog?.key === key && now < referenceCatalog.until) return referenceCatalog.promise;
  const promise = api(agentBase() + '/threads/' + threadId + '/references').then(({ entries }) => entries).catch(error => {
    if (referenceCatalog?.promise === promise) referenceCatalog = undefined;
    throw error;
  });
  referenceCatalog = { key, until: now + 10_000, promise };
  return promise;
}

byId('add-trigger').addEventListener('click', () => {
  const content = showSheet('添加');
  content.append(sheetAction('folder-open', '引用电脑上的文件夹', () => {
    sheet.close();
    void addAttachmentFiles([{ pickPath: true }]);
  }));
  for (const [id, glyph, label] of attachmentPickers) {
    if (id === 'folder-files' && !('webkitdirectory' in byId(id))) continue;
    content.append(sheetAction(glyph, label, () => {
      sheet.close();
      byId(id).click();
    }));
  }
  content.append(sheetAction('plugin', '引用插件或技能', () => void openReferences()));
  if (activeAgent === 'codex') {
    content.append(sheetAction('link', '引入 ChatGPT 对话', () => {
      const target = selected;
      chatgpt.openPicker(chat => {
        if (conversationMode !== 'codex' || selected !== target || posting) throw new Error('请回到要引入对话的 Codex 会话。');
        addChatgptAttachment(chat);
        showFeedback('已加入 ChatGPT 对话附件。');
      });
    }));
  }
  content.append(element('p', '可拖入文件或文件夹。电脑上的文件夹可直接引用路径，其他设备上的文件夹可打包上传。', 'subtext'));
  content.append(element('p', attachmentLimitsText, 'subtext'));
});

function addChatgptAttachment(chat) {
  const title = (chat.title || '对话').replace(/\s+/g, ' ').trim();
  const name = 'ChatGPT - ' + title.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 100).trim() + '.md';
  const messages = chat.messages.map(message => '## ' + (message.role === 'user' ? '用户' : 'ChatGPT') + '\n\n' + message.text);
  const file = new File(['# ' + title + '\n\n来源：https://chatgpt.com/c/' + chat.id + '\n\n' + messages.join('\n\n') + '\n'],
    name, { type: 'text/markdown' });
  if (file.size > attachmentType(name).maxBytes) throw new Error('对话文字超过单个文档的大小限制。');
  const entries = attachments.filter(entry => entry.chatgptId !== chat.id);
  if (entries.length >= maxAttachments) throw new Error('每条消息最多 10 个附件。');
  if (entries.reduce((bytes, entry) => bytes + entry.file.size, file.size) > maxAttachmentBytes) throw new Error(attachmentTotalError);
  attachments = [...entries, { file, kind: 'document', chatgptId: chat.id }];
  renderDraftItems();
}

async function openReferences() {
  const target = selected;
  const content = showSheet('引用插件或技能', false, () => byId('add-trigger').click());
  const field = element('div', '', 'search-row reference-search');
  const search = element('input');
  search.type = 'search';
  search.placeholder = '搜索插件或技能';
  search.setAttribute('aria-label', search.placeholder);
  search.disabled = true;
  field.append(icon('search'), search);
  const filters = element('div', '', 'thread-tabs reference-filters');
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', '引用类型');
  filters.hidden = true;
  const list = element('div', '', 'reference-results');
  const loading = element('p', `正在读取 ${agentLabel()} 已启用的插件和技能…`, 'subtext');
  loading.setAttribute('role', 'status');
  list.append(loading);
  const done = element('button', '完成', 'action-button primary reference-done');
  done.type = 'button';
  done.addEventListener('click', () => sheet.close());
  content.append(field, filters, list, done);

  try {
    const entries = await readReferenceCatalog(target);
    if (!sheet.open || !list.isConnected || target !== selected) return;
    const kinds = [['plugin', '插件'], ['skill', '技能']];
    let type = '';
    const buttons = new Map();
    for (const [kind, label] of [['', '全部'], ...kinds]) {
      const button = element('button', label);
      button.type = 'button';
      button.addEventListener('click', () => {
        type = kind;
        filter();
      });
      buttons.set(kind, button);
      filters.append(button);
    }
    function filter() {
      for (const [kind, button] of buttons) button.setAttribute('aria-pressed', kind === type);
      const key = search.value.trim().toLowerCase();
      const matches = filterReferences(entries, type, key);
      list.replaceChildren();
      for (const [kind, title] of kinds) {
        const choices = matches.filter(entry => entry.kind === kind);
        if (!choices.length) continue;
        if (!type) list.append(element('h3', title, 'reference-heading'));
        for (const entry of choices) {
          const chosen = () => references.some(reference => reference.id === entry.id);
          const button = element('button', '', 'sheet-action reference-choice');
          button.type = 'button';
          button.setAttribute('aria-pressed', chosen());
          const detail = element('span', '', 'reference-detail');
          detail.append(element('strong', entry.label));
          if (entry.source) detail.append(element('small', entry.source));
          if (entry.description) detail.append(element('small', entry.description));
          const check = icon('check');
          check.classList.add('reference-check');
          button.append(referenceIcon(entry, target), detail, check);
          button.addEventListener('click', () => {
            if (target !== selected || posting) return;
            references = chosen() ? references.filter(reference => reference.id !== entry.id) : [...references, entry];
            button.setAttribute('aria-pressed', chosen());
            renderDraftItems();
          });
          list.append(button);
        }
      }
      if (!matches.length) {
        const category = type ? kinds.find(([kind]) => kind === type)[1] : '插件或技能';
        list.append(element('p', key ? '没有匹配的' + category + '。' : '此会话没有可用的' + category + '。', 'subtext'));
      }
      list.scrollTop = 0;
    }
    search.disabled = false;
    filters.hidden = !entries.length;
    search.addEventListener('input', filter);
    filter();
  } catch (error) {
    if (list.isConnected) list.replaceChildren(element('p', error.message, 'subtext'),
      sheetAction('refresh', '重试', () => void openReferences()));
  }
}

async function standardImage(file, photoPicker) {
  // Generic file selection and drops should preserve originals such as SVG and TIFF.
  if (!photoPicker && attachmentType(file.name)?.kind !== 'image' && !/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) return file;
  if (!file.size) throw new Error(file.name + ' 是空文件。');
  const format = imageFormat(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  if (format) {
    const name = imageFilename(file.name, format);
    return name === file.name && file.type === format.mime ? file :
      new File([file], name, { type: format.mime, lastModified: file.lastModified });
  }
  const url = URL.createObjectURL(file.slice());
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (blob) return new File([blob], imageFilename(file.name, { extension: 'jpg', mime: blob.type }), { type: blob.type });
  } catch { /* The browser may lack a decoder for this format. */ }
  finally { URL.revokeObjectURL(url); }
  throw new Error('无法读取「' + file.name + '」。请在手机相册中重新导出为 JPG 或 PNG。');
}

function pastedImageName(file, index = 0) {
  const raw = typeof file?.name === 'string' ? file.name.trim() : '';
  const extFromType = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[String(file?.type || '').toLowerCase()] || 'png';
  if (raw && !/^(?:image|blob|screenshot|pasted)(?:\.[a-z0-9]+)?$/i.test(raw)) {
    return raw.includes('.') ? raw : `${raw}.${extFromType}`;
  }
  const now = new Date();
  const stamp = [now.getHours(), now.getMinutes(), now.getSeconds()].map(n => String(n).padStart(2, '0')).join('');
  const suffix = index > 0 ? `-${index + 1}` : '';
  return `剪贴板图片-${stamp}${suffix}.${extFromType}`;
}

function extractClipboardFiles(clipboardData) {
  if (!clipboardData) return [];
  const files = [];
  const items = Array.from(clipboardData.items ?? []);
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile?.();
    if (!file) continue;
    if (file.type?.startsWith('image/') || attachmentType(file.name || '')) {
      files.push(file);
    }
  }
  if (!files.length && clipboardData.files?.length) {
    for (const file of Array.from(clipboardData.files)) {
      if (file.type?.startsWith('image/') || attachmentType(file.name || '')) {
        files.push(file);
      }
    }
  }
  return files;
}

async function addAttachmentFiles(chosen, { photoPicker = false, pasted = false } = {}) {
  const target = selected;
  const feed = historyFeed;
  const version = feedbackVersion;
  const current = () => target === selected && feed === historyFeed && conversationMode === 'codex';
  if (!chosen.length || !target || preparingAttachments.has(target) || posting) return;
  if (state?.readOnly || (state?.connection === 'live' && state?.canSend === false)) return;
  preparingAttachments.add(target);
  updateSend();
  try {
    const prepared = await prepareAttachments(chosen, attachments, {
      current,
      chooseFolder: chooseAttachmentFolder,
      packing: () => showFeedback('正在打包文件夹…', false, true, 'attachments'),
      transform(picked, index) {
        if (pasted && picked.type?.startsWith('image/')) {
          const nextName = pastedImageName(picked, index);
          if (nextName !== picked.name) {
            picked = new File([picked], nextName, { type: picked.type, lastModified: picked.lastModified });
          }
        }
        return standardImage(picked, photoPicker);
      }
    });
    if (!prepared || !current()) return;
    const { entries, paths } = prepared;
    insertFolderPaths(input, paths);
    for (const entry of entries) if (entry.kind === 'image') entry.preview = URL.createObjectURL(entry.file);
    attachments = [...attachments, ...entries];
    renderDraftItems();
    if (version === feedbackVersion) {
      const imageCount = entries.filter(e => e.kind === 'image').length;
      if (pasted && imageCount) showFeedback(`已粘贴 ${imageCount} 张图片`);
      else if (pasted) showFeedback(`已添加 ${entries.length} 个附件`);
      else showFeedback('');
    }
  } catch (error) { if (current()) showFeedback(localizeError(error, '读取附件失败，请重试。'), true); }
  finally {
    if (current()) showFeedback('', false, false, 'attachments');
    preparingAttachments.delete(target);
    updateSend();
  }
}

async function chooseAttachments(event) {
  const picker = event.currentTarget;
  const chosen = Array.from(picker.files);
  picker.value = '';
  if (picker.id === 'folder-files' && chosen[0]?.webkitRelativePath) {
    const name = chosen[0].webkitRelativePath.split('/')[0];
    return addAttachmentFiles([{ isDirectory: true, name, selection: chosen }]);
  }
  return addAttachmentFiles(chosen, { photoPicker: picker.id === 'photo-files' || picker.id === 'camera-photo' });
}

function handleComposerPaste(event) {
  if (event.__moraiPasteHandled || conversationMode !== 'codex' || !configPage.hidden || input.disabled) return;
  const files = extractClipboardFiles(event.clipboardData);
  if (!files.length) return;
  event.__moraiPasteHandled = true;
  const plainText = event.clipboardData?.getData?.('text/plain') || '';
  if (!plainText) event.preventDefault();
  void addAttachmentFiles(files, { photoPicker: files.every(f => f.type?.startsWith('image/')), pasted: true });
}

input.addEventListener('paste', handleComposerPaste);
composer.addEventListener('paste', handleComposerPaste);

installAttachmentDrop(composer, () => conversationMode === 'codex' && configPage.hidden &&
  !input.disabled && !byId('add-trigger').disabled, addAttachmentFiles);

for (const [id] of attachmentPickers) byId(id).addEventListener('change', chooseAttachments);

function select(id, { observeOnly = false, focusDesktop = false, alignWindow = false, viewOnly: preview = false, reason, retryWindow, resolved = false } = {}) {
  if (!preview && !resolved && activeAgent === 'codex' && desktopWindows?.supports('codex') &&
      (focusDesktop || desktopWindows.needsWindow('codex', id))) {
    return void desktopWindows.enter('codex', id, { switching: true });
  }
  clearWindowRetry();
  viewOnly = preview;
  if (preview && reason) {
    windowRetry = { id, generation: hostGeneration, reason, next: retryWindow ? 0 : windowRetryDelays.length };
    scheduleWindowRetry(windowRetry);
  }
  if (selected === id && voice.localActive && !preview) {
    if (state?.connection !== 'live' || stream?.readyState === EventSource.CLOSED) openThreadStream(id);
    return;
  }
  rememberThreadPreview();
  referenceSuggestions.close();
  resetActivation();
  activation.observeOnly = observeOnly;
  activation.focusDesktop = focusDesktop && !observeOnly;
  activation.alignWindow = alignWindow && !observeOnly;
  voice.cancel();
  clearTimeout(streamRetry);
  streamFailures = 0;
  rememberDraft();
  selected = id;

  resetHistory(id);
  sidebarBrowser?.update();
  rememberConversation(lastThreadKey(), id);
  if (configPage.hidden && conversationMode === 'codex') syncChatPath();
  replies.clear();
  const draft = drafts.get(draftKey(id));
  input.value = draft?.text || '';
  attachments = draft?.attachments || [];
  references = draft?.references || [];
  resetFeedback();
  renderDraftItems();
  render({ connection: 'connecting' });
  openThreadStream(id);
}

// A repeated snapshot can contain hundreds of messages. When only the
// transcript changed during a tap, keep the latest snapshot immediately but
// avoid rewriting the composer, header and scroll position before the dialog
// paints. Changes to approvals, window state, account or delivery bypass this.
function postponeStreamPaint(next, source) {
  const wait = prioritizeSheetUntil - performance.now();
  if (wait <= 0) return false;
  const feed = historyFeed;
  if (!feed?.previous || feed.search || searchNavigation || viewOnly || !next.active ||
      next.connection !== 'live' || state?.connection !== 'live' || !state.active ||
      next.threadId !== feed.id || next.threadId !== selected || state.threadId !== selected ||
      !next.items?.length || !state.items?.length || next.approvals?.length || next.questions?.length ||
      next.desktopPrompt || next.error || posting || queuedSendRows.some(row =>
        row.machineId === machine?.id && row.threadId === selected && row.status !== 'confirmed')) return false;
  const { items: previousItems, ...previous } = state;
  const { items, ...current } = next;
  if (items.at(-1)?.kind !== 'agentMessage' || previousItems.at(-1)?.id !== items.at(-1).id ||
      JSON.stringify(previous) !== JSON.stringify(current)) return false;
  state = next;
  feed.pendingSnapshot = { next, source };
  feed.paintTimer ??= setTimeout(() => {
    feed.paintTimer = undefined;
    const latest = feed.pendingSnapshot;
    feed.pendingSnapshot = undefined;
    if (feed === historyFeed && stream === latest.source && state === latest.next) render(latest.next);
  }, Math.min(150, wait));
  return true;
}

function openThreadStream(id, refreshSignal) {
  clearTimeout(streamRetry);
  stream?.close();
  streamActivity = Date.now();
  const streamAgent = activeAgent;
  const preview = viewOnly && usesCodexWindows() && machine?.capabilities?.desktopWindowRetry;
  const streamId = !preview && usesCodexWindows() && machine?.capabilities?.codexWindowPresence && windowToken();
  const query = preview ? '?view=history' : usesCodexWindows() ? '?windowClient=' + codexWindowClient() + '&windowPlatform=' + windowPlatform +
    (streamId ? '&windowStream=' + streamId : '') : '';
  const source = new EventSource(agentBase(streamAgent) + '/threads/' + id + '/stream' + query);
  stream = source;
  windowPresence = streamId ? trackWindowPresence(source, id, streamId) : undefined;
  if (streamId && historyFeed?.id === id && machine?.capabilities?.codexSharedDrafts && desktopWindows?.bound('codex')) {
    watchSharedDraft(source, id, streamId);
  }
  source.addEventListener('heartbeat', () => { if (stream === source) streamActivity = Date.now(); });
  source.addEventListener('state', event => {
    if (stream !== source) return;
    streamFailures = 0;
    streamActivity = Date.now();
    const next = JSON.parse(event.data);
    if (next.threadId && next.threadId !== id && streamAgent === 'codex') {
      journal.note('mismatch');
      source.close();
      render({ ...state, connection: 'history', canSend: false, activation: undefined, error: '会话与目标不符，已暂停发送。请重连原会话。' }, { keepPosition: true });
      if (historyFeed && !historyFeed.rechecked) {
        historyFeed.rechecked = true;
        streamRetry = setTimeout(() => { if (stream === source && selected === id) openThreadStream(id); }, 600);
      }
      return;
    }
    if (historyFeed && next.threadId === id) historyFeed.rechecked = false;
    observations.stream(historyFeed, next);
    if (next.reconnecting && !next.items && state?.items?.length) {
      render({ ...state, ...next, connection: 'history', managed: false, active: false, approvals: [], questions: [] });
    } else if (refreshSignal || !postponeStreamPaint(next, source)) {
      render(next, { keepPosition: refreshSignal && !refreshSignal.aborted });
    }
    if (!next.reconnecting && ['history', 'live'].includes(next.connection)) refreshSignal = undefined;
    if (stream === source && selected === id && activeAgent === streamAgent) {
      taskAlertMonitor.observe(next, {
        threadId: id, agent: streamAgent, agentLabel: agentLabel(streamAgent),
        threadTitle: threads.find(row => row.id === id)?.title || next.title || '',
        relayHost: window.__moraiRelay?.getActiveProfile?.()?.hostId
      });
    }
  });
  source.addEventListener('unpaired', () => {
    if (stream === source) requirePairing('配对已变更，请重新配对。');
  });
  source.onerror = async () => {
    if (stream !== source) return;
    if (historyFeed) historyFeed.lastConnection = 'interrupted';
    journal.note('interrupted');
    const shown = state?.connection === 'live' || state?.connection === 'history';
    render({ ...state, connection: shown ? 'history' : 'waiting', activation: undefined, reconnecting: true,
      managed: false, active: false, approvals: [], questions: [], error: '连接暂时中断，正在重连。' });
    if (source.readyState !== EventSource.CLOSED) return;
    clearTimeout(streamRetry);
    const delay = Math.min(15_000, 1000 * 2 ** Math.min(streamFailures++, 4));
    streamRetry = setTimeout(async () => {
      if (stream !== source) return;
      await refreshClients();
      if (stream !== source) return;
      try {
        const { threads: available } = await api(agentBase(streamAgent) + '/threads');
        if (stream !== source) return;
        if (!available.some(thread => thread.id === id)) {
          render({ ...state, error: '这条会话已不在当前电脑的会话列表中。' });
          return;
        }
      } catch (error) {
        if (stream !== source) return;
        if (error.status === 401) return requirePairing('配对已失效，请重新配对。');
      }
      openThreadStream(id);
    }, delay);
  };
  return source;
}

// Re-read the current session without re-selecting it or reloading the WebView.
window.__moraiRefreshConversation = async signal => {

  const generation = hostGeneration, agent = activeAgent, id = selected, mode = conversationMode;
  const current = () => paired && configPage.hidden && !document.hidden && !signal.aborted &&
    generation === hostGeneration && agent === activeAgent && id === selected && mode === conversationMode;
  if (!current()) return;
  if (mode === 'chatgpt') return chatgpt.refreshCurrent(signal);
  await refreshClients(signal);
  if (!current() || !agent) return;
  const revision = pinRevision;
  await loadThreads({ signal });
  if (!current() || revision !== pinRevision) return;
  void refreshQuota(true);
  if (!id) {
    const target = defaultThreadId();
    if (target) select(target);
    else showEmptyThreads();
    return;
  }
  if (!threads.some(row => row.id === id)) {
    const target = defaultThreadId();
    if (target) {
      select(target, { focusDesktop: true });
      return '原会话已不在列表中，已切换会话';
    }
    throw new Error('会话已不在列表中');
  }
  // An intermediate "connecting" event is not a newly opened conversation.
  const source = openThreadStream(id, signal);
  return new Promise((resolve, reject) => {
    const finish = event => {
      if (event.type === 'state' && current() && stream === source &&
          (state?.connection === 'connecting' || state?.reconnecting)) return;
      source.removeEventListener('state', finish);
      source.removeEventListener('error', finish);
      source.removeEventListener('unpaired', finish);
      signal.removeEventListener('abort', finish);
      if (event.type === 'abort' && stream === source && state?.connection === 'connecting') render(state);
      if (!current() || stream !== source) return resolve();
      if (event.type !== 'state' || !['live', 'history'].includes(state?.connection)) {
        return reject(new Error('会话暂不可用'));
      }
      resolve(state.connection === 'history' ? '已刷新历史记录' : '已刷新');
    };
    source.addEventListener('state', finish);
    source.addEventListener('error', finish);
    source.addEventListener('unpaired', finish);
    signal.addEventListener('abort', finish);
  });
};

function wakeThreadStream(event) {
  if (document.hidden || !selected || !stream || !paired || conversationMode !== 'codex') return;
  if (event && windowRetry && !windowRetry.pending && windowRetry.next < windowRetryDelays.length) {
    scheduleWindowRetry(windowRetry, 250);
  }
  if (event && queuedSendRows.some(row => row.threadId === selected && row.status !== 'confirmed')) sendQueue.wake(80);
  const age = Date.now() - streamActivity;
  if (stream.readyState === EventSource.CLOSED || age > 35_000 ||
      (event && state?.reconnecting && age > 1500) ||
      (stream.readyState === EventSource.CONNECTING && age > 1500)) {
    if (historyFeed && state?.connection === 'live' && age > 35000 && usesCodexWindows()) {
      // Don't authorize a fresh send based on a stale WebView snapshot.
      render({ ...state, connection: 'history', activation: undefined, reconnecting: true, canSend: false }, { keepPosition: true });
    }
    openThreadStream(selected, new AbortController().signal);
  }
}

window.addEventListener('online', () => {
  recoverPet();
  void refreshClients();
  if (state?.connection !== 'live' && !activation.pending) resetActivation();
  wakeThreadStream({ type: 'online' });
  updateActivation();
  sendQueue.wake();
});
document.addEventListener('visibilitychange', wakeThreadStream);
window.addEventListener('morai:foreground', wakeThreadStream);
window.addEventListener('pageshow', event => { if (event.persisted) wakeThreadStream(); });
let relayReconnecting = false;
window.addEventListener('morai:relay-status', event => {
  const next = event.detail?.state;
  // Resume a dropped subscription immediately, once per connection, not on each ping.
  if (next === 'connected' && relayReconnecting) {
    recoverPet();
    wakeThreadStream(event);
    sendQueue.wake(80);
  }
  relayReconnecting = next === 'connecting' || next === 'reconnecting';
});
document.addEventListener('visibilitychange', () => void refreshClients());
setInterval(async () => {
  if (!paired || document.hidden || !machine?.capabilities?.primary || voice.localActive) return;
  await refreshClients();
  updateVoiceButton();
  if (machine?.capabilities?.primary?.scopes?.some(key => ['preferences', 'pets'].includes(key))) void syncUiPreferencesFromHost();
}, 20000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  recoverPet();
  sendQueue.wake();
});
setInterval(() => {
  if (stream && (stream.readyState === EventSource.OPEN || stream.readyState === EventSource.CONNECTING && Date.now() - streamActivity > 35000)) wakeThreadStream();
}, 15_000);

function requirePairing(message) {
  cancelPetRequest();
  clearWindowRetry();
  voice.cancel({ releaseMic: true });
  chatgpt.cancelVoice();
  threadPreviews.clear();
  conversationActivity?.stop();
  activityAgent = undefined;
  ttsPlayer.stop();
  paired = false;
  byId('quota').hidden = true;
  referenceCatalog = undefined;
  clearTimeout(streamRetry);
  stream?.close();
  stream = undefined;
  resetActivation();
  resetFeedback();
  if (sheet.open) sheet.close();
  render({ connection: 'connecting' });
  replies.clear();
  dock.hidden = true;
  notice.hidden = true;
  threadTrigger.disabled = true;
  resetHistory();
  byId('config-thread').hidden = true;
  changeMode('codex');
  dock.hidden = true;
  pairing.show(message);
  if (window.__moraiAndroid) conversationActivity?.start();
  floatingPet?.syncVisibility?.();
}

async function loadThreads({ signal } = {}) {
  const agent = activeAgent;
  if (!agent) return;
  const revision = pinRevision;
  const result = await api(agentBase(agent) + '/threads', undefined, { signal });
  if (signal?.aborted || agent !== activeAgent || revision !== pinRevision) return;
  applyThreadList(result);
}

// Older hosts acknowledge unpinning but merge Codex's native pins back into the same response.
// Only keep a browser override when that conflict actually occurs, scoped to the computer and account.
function reconcileThreadPins(rows, change) {
  if (!machine?.id || (activeAgent !== 'codex' && agentInfo()?.client !== 'codex')) return rows;
  const key = 'unpin-fallback:' + machine.id + ':' + activeAgent;
  let saved;
  try { saved = JSON.parse(preference(key, '[]')); } catch {}
  const unpinned = new Set(Array.isArray(saved) ? saved : []);
  const before = unpinned.size;
  if (change) {
    if (!change.pinned && rows.some(row => row.id === change.id && row.pinned)) unpinned.add(change.id);
    else unpinned.delete(change.id);
  }
  if (unpinned.size) {
    for (const row of rows) if (row.pinned === false) unpinned.delete(row.id);
  }
  if (unpinned.size !== before || change && before) {
    if (unpinned.size) savePreference(key, JSON.stringify([...unpinned]));
    else removePreference(key);
  }
  if (!unpinned.size) return rows;
  return rows.map(row => unpinned.has(row.id) ? { ...row, pinned: false } : row)
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

const deletedThreads = new Set();
function applyThreadList(result, pinChange) {
  if (result.machine) {
    machine = result.machine;
    machines.remember(machine);
    if (paired && !canOpenClient(activeAgent)) {
      reconcileClients();
      return;
    }
    syncModeButtons();
  }
  const current = new Set(result.threads.map(row => draftKey(row.id)));
  for (const key of deletedThreads) {
    const [host, agent] = JSON.parse(key);
    if (host === machine?.id && agent === activeAgent && !current.has(key)) deletedThreads.delete(key);
  }
  threads = reconcileThreadPins(result.threads.filter(row => !deletedThreads.has(draftKey(row.id))), pinChange);
  indexedDesktopThread = threads.find(row => row.id === result.desktopThreadId)?.id;
  workspaces = result.workspaces;
  for (const row of threads) {
    if (row.resultAt <= (acknowledged.get(draftKey(row.id)) ?? 0)) row.unread = false;
  }
  readVisibleResult();
  threadsReadAt = Date.now();
  if (!sidebar.hidden) sidebarBrowser?.update();
}

input.addEventListener('compositionend', () => historyFeed?.sharedDraft?.edit());
input.addEventListener('input', event => {
  if (historyFeed) historyFeed.draftEdited = true;
  historyFeed?.sharedDraft?.edit(event.isComposing);
  updateSend();
  floatingPet?.notifyTyping?.({ active: Boolean(input.value.trim()), textLength: input.value.length });
});
input.addEventListener('focus', () => {
  if (!input.disabled) floatingPet?.notifyTyping?.({ active: true, textLength: input.value.length });
});
input.addEventListener('blur', () => {
  floatingPet?.notifyTyping?.({ active: false });
});
const chatgptInputEl = byId('chatgpt-input');
const chatgptComposerEl = byId('chatgpt-composer');
chatgptInputEl?.addEventListener('input', () => {
  floatingPet?.notifyTyping?.({ active: Boolean(chatgptInputEl.value.trim()), textLength: chatgptInputEl.value.length });
});
chatgptInputEl?.addEventListener('focus', () => {
  floatingPet?.notifyTyping?.({ active: true, textLength: chatgptInputEl.value.length });
});
chatgptInputEl?.addEventListener('blur', () => {
  floatingPet?.notifyTyping?.({ active: false });
});
chatgptComposerEl?.addEventListener('submit', () => {
  floatingPet?.notifyUserSend?.();
});
const referenceSuggestions = installReferenceSuggestions({
  input,
  popup: byId('reference-popover'),
  getPageScale: () => pageScale,
  getThread: () => conversationMode === 'codex' && state?.connection === 'live' && !sheet.open && !posting ? selected : undefined,
  readCatalog: readReferenceCatalog,
  readCommands: async (thread, query) => {
    if (!agentCapabilities().slashCommands && !agentCapabilities().remoteControl) throw new Error('当前客户端连接不支持斜杠命令。');
    const { commands } = await api(agentBase() + '/threads/' + thread + '/slash-commands', { query });
    return commands;
  },
  onCommand: async (thread, query, { name, detail }, draft) => {
    posting = { threadId: thread };
    updateSend();
    try {
      const { continuation, panels, mcpStatus, planMode, settings, goal, submitted, message } = await api(agentBase() + '/threads/' + thread + '/slash-commands', { query, name, detail });
      if (selected !== thread || conversationMode !== 'codex') {
        if (continuation) void api(agentBase() + '/threads/' + thread + '/native-panels', { token: continuation, operation: 'cancel' }).catch(() => {});
        return;
      }
      if (input.value === draft) {
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (mcpStatus) showMcpStatus(mcpStatus);
      else if (goal !== undefined) showGoalSheet(thread, goal);
      else if (settings === 'model') byId('model-trigger').click();
      else if (settings === 'permissions') byId('approval-trigger').click();
      else if (typeof planMode === 'boolean') showFeedback(planMode ? '已开启计划模式' : '已关闭计划模式');
      else if (continuation) void nativeRequestSheet(thread, { title: '继续「' + name + '」', token: continuation, panels });
      else if (submitted || message) showFeedback(message || ('已发送「/' + name + '」。'));
      else showFeedback('已在桌面执行「' + name + '」。');
    } catch (error) {
      if (selected === thread) showFeedback(error.message, true);
    } finally {
      posting = false;
      updateSend();
    }
  },
  onChoose: entry => {
    if (!references.some(reference => reference.id === entry.id)) references = [...references, entry];
    renderDraftItems();
  }
});
function enterToSend(event) {
  const mode = preference('enter', 'desktop');
  return !(event.defaultPrevented || event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229 ||
    mode === 'button' || mode === 'desktop' && !desktopKeyboard.matches);
}
input.addEventListener('keydown', event => {
  if (event.key === 'Tab' && !event.defaultPrevented && !event.shiftKey && !event.altKey && !event.ctrlKey &&
      !event.metaKey && !event.isComposing && event.keyCode !== 229 && useDraftSuggestion()) {
    event.preventDefault();
    return;
  }
  if (!enterToSend(event) || !hasDraft()) return;
  event.preventDefault();
  composer.requestSubmit();
});

composer.addEventListener('submit', async event => {
  event.preventDefault();
  if (send.disabled || viewOnly) return;
  if (activeAgent === 'codex' && desktopWindows.needsWindow('codex', selected)) return desktopWindows.enter('codex', selected);
  claimTtsClient(true);
  floatingPet?.notifyUserSend?.();
  voice.cancel();
  referenceSuggestions.close();
  const target = selected;
  const version = feedbackVersion;
  const raw = input.value;
  const source = attachments;
  const selectedReferences = references;
  const text = raw.trim();
  const sending = hasDraft();
  const path = agentBase() + '/threads/' + target;
  posting = { threadId: target };
  renderDraftItems();
  try {
    const delivery = currentSendBehavior();
    if (sending) {
      if (historyFeed) historyFeed.draftEdited = true;
      const baseUserCount = historyFeed?.id === target ? (historyFeed.serverUserCount ?? 0) : 0;
      const baseUserIds = historyFeed?.id === target ? (historyFeed.serverUserIds ?? []) : [];
      if (text.length > input.maxLength) throw new Error('消息过长，请分开发送。');
      if (source.length > maxAttachments) throw new Error('每条消息最多 10 个附件。');
      if (source.reduce((sum, entry) => sum + entry.file.size, 0) > maxAttachmentBytes) throw new Error(attachmentTotalError);
      const tracker = historyFeed?.id === target ? historyFeed.speechTracker : undefined;
      const pending = { text: comparablePrompt(text), baseUserIds };
      // A queued follow-up must not suppress the answer that is still being generated.
      if (tracker && (!state?.active || (delivery === 'immediate' && state.queueAction !== 'next'))) {
        tracker.pendingPrompt = pending;
      }
      try {
        pending.requestId = await sendQueue.enqueue(target, text, source, selectedReferences.map(entry => entry.id), {
          afterTurn: !state?.active && historyFeed?.id === target && !state?.turns?.some(turn => turn.queued)
            ? state?.turns?.at(-1)?.id ?? null : undefined,
          baseUserCount, baseUserIds, delivery, referenceDetails: selectedReferences,
          draftToken: !state?.active && historyFeed?.id === target ? historyFeed.desktopDraft?.token : undefined
        });
      } catch (error) {
        if (tracker?.pendingPrompt === pending) tracker.pendingPrompt = undefined;
        throw error;
      }
      for (const entry of source) if (entry.preview) URL.revokeObjectURL(entry.preview);
      if (selected === target) {
        if (historyFeed?.id === target) delete historyFeed.desktopDraft;
        if (input.value === raw) {
          input.value = '';
          historyFeed?.sharedDraft?.sent(raw);
        }
        if (attachments === source) attachments = [];
        if (references === selectedReferences) references = [];
        scrollToEnd();
      }
      const saved = drafts.get(draftKey(target));
      if (saved?.attachments === source) {
        if (saved.text === raw) saved.text = '';
        saved.attachments = [];
      }
      if (saved?.references === selectedReferences) saved.references = [];
    } else {
      await api(path + '/interrupt', { turnId: state.turnId });
    }
    if (selected === target && version === feedbackVersion) {
      const willQueue = Boolean(state?.active && delivery === 'queue');
      const willSteer = state?.active && delivery === 'immediate' && state?.queueAction !== 'next';
      const fallback = state?.active && delivery === 'immediate' && state?.queueAction === 'next'
        ? '当前连接无法引导，将优先排队' : '已在本机排队，等待电脑确认';
      showFeedback(sending
        ? (willQueue ? '已加入排队，等待当前回复完成' : willSteer ? '正在引导…' : fallback)
        : '已请求停止');
    }
  } catch (error) {
    if (selected === target && version === feedbackVersion) showFeedback(error.message, true);
  } finally {
    posting = false;
    renderDraftItems();
  }
});

for (const [id, key, update] of [
  ['config-show-voice', 'show-voice', () => syncComposerLayout()],
  ['config-show-quota', 'show-quota', () => void refreshQuota()],
  ['config-show-context', 'show-context', updateSession],
  ['config-show-token-summary', 'show-token-summary', updateSession]
]) {
  const control = byId(id);
  control.checked = preferenceFlag(key);
  control.addEventListener('change', () => {
    savePreference(key, String(control.checked));
    update();
  });
}

function applySyncedUiPreferences(restoreScale = false) {
  window.dispatchEvent(new Event('morai-preferences'));
  syncPreferences();

  const nextPagePercent = pageScaleControl.disabled && !restoreScale ? pageScaleControl.valueAsNumber :
    displayPercent('page-scale', defaultPagePercent, pageZoomBaseline);
  const nextTextPercent = textScaleControl.disabled && !restoreScale ? textScaleControl.valueAsNumber : displayPercent('text-scale', 100);
  pageScale = nextPagePercent * pageZoomBaseline / 10000;
  document.documentElement.style.setProperty('--page-scale', pageScale);
  document.documentElement.style.setProperty('--text-scale', nextTextPercent / 100);
  if (pageScaleControl) {
    pageScaleControl.value = String(nextPagePercent);
    const out = pageScaleControl.parentElement?.querySelector('output');
    if (out) out.value = nextPagePercent + '%';
  }
  if (textScaleControl) {
    textScaleControl.value = String(nextTextPercent);
    const out = textScaleControl.parentElement?.querySelector('output');
    if (out) out.value = nextTextPercent + '%';
  }
  syncScaleReset();
  watchSidebarWidth();
  positionSettingsMenu();

  const selectMap = [
    ['theme', 'light'],
    ['enter', 'desktop'],
    ['send-behavior', 'queue'],
    ['voice-trigger', 'toggle'],
    ['voice-delivery', 'hybrid'],
    ['voice-layout', 'single'],
    ['voice-polish', 'button'],
    ['voice-focus', 'standard']
  ];
  for (const [key, fallback] of selectMap) byId('config-' + key).value = preference(key, fallback);
  if (remoteFrameRate) remoteFrameRate.checked = preference('remote-fps-indicator', 'on') === 'on';
  for (const [id, key] of [
    ['config-show-voice', 'show-voice'],
    ['config-show-quota', 'show-quota'],
    ['config-show-context', 'show-context'],
    ['config-show-token-summary', 'show-token-summary']
  ]) {
    const el = byId(id);
    if (el) el.checked = preferenceFlag(key);
  }

  syncComposerLayout();
  chatgpt.refreshVoice();

  if (window.__moraiRelay?.active) {
    const wantBadge = preference('show-relay-badge', 'true') !== 'false';
    if (window.__moraiRelay.isBadgeVisible?.() !== wantBadge) {
      window.__moraiRelay.setBadgeVisible?.(wantBadge);
    }
    syncRelayBadgeControls();
  }

  if (floatingPet) {
    const desiredSkin = savedPetSkin();
    if (floatingPet.getSkin() !== desiredSkin) floatingPet.setSkin(desiredSkin);
    floatingPet.setSize(Number(preference('pet-size', '1')) || 1);
    const rawOp = Number(preference('pet-opacity', '1'));
    floatingPet.setOpacity(Number.isFinite(rawOp) ? rawOp : 1);
    floatingPet.setBehavior(savedPetBehavior(), { notify: false });
    floatingPet.reloadPosition?.();
    floatingPet.syncVisibility();
  }

  const nextLang = preference('ui-lang', 'zh-CN');
  if (nextLang !== getLocale()) setLocale(nextLang, { persist: false });
  reloadTranslatorPrefs();
  syncTranslationControls();
  gettingStarted.refresh();

  updateSession();
  void refreshQuota();
  if (!byId('settings-menu')?.hidden) renderSettingsMenu();
  else if (!configPage.hidden) syncQuickControls();
}

async function syncUiPreferencesFromHost({ seedIfEmpty = false, restore = false } = {}) {
  if (!paired || !uiPrefEndpointSupported) return;
  const generation = hostGeneration;
  try {
    const query = new URLSearchParams({ bucket: uiPrefsBucket });
    if (lastSyncedUiPrefsAt && !restore) query.set('since', lastSyncedUiPrefsAt);
    const res = await api('/api/ui-preferences?' + query);
    if (generation !== hostGeneration || !res || typeof res !== 'object' || res.unchanged) return;
    const remoteShared = res.shared && typeof res.shared === 'object' ? res.shared : {};
    const remoteBucket = res.bucketValues && typeof res.bucketValues === 'object' ? res.bucketValues : {};

    // First device ever connecting to a fresh host: seed host with existing local browser prefs.
    if (!res.updatedAt && seedIfEmpty && !res.following?.length) {
      const seedShared = {};
      const seedBucket = {};
      for (const k of SHARED_UI_PREF_KEYS) {
        try {
          const val = localStorage.getItem('morai:' + k);
          if (val !== null) seedShared[k] = val;
        } catch {}
      }
      for (const k of BUCKET_UI_PREF_KEYS) {
        try {
          const val = localStorage.getItem('morai:' + k);
          if (val !== null) seedBucket[k] = val;
        } catch {}
      }
      if (Object.keys(seedShared).length || Object.keys(seedBucket).length) {
        const seeded = await api('/api/ui-preferences', {
          bucket: uiPrefsBucket,
          shared: seedShared,
          bucketValues: seedBucket
        });
        if (seeded?.updatedAt) lastSyncedUiPrefsAt = seeded.updatedAt;
        lastKnownSharedKeys = new Set(Object.keys(seeded?.shared || seedShared));
        lastKnownBucketKeys = new Set(Object.keys(seeded?.bucketValues || seedBucket));
      }
      return;
    }

    if (!restore && res.updatedAt && res.updatedAt === lastSyncedUiPrefsAt) return;
    if (res.petRevision !== petRevision) {
      petRevision = res.petRevision;
      await loadCustomPets();
      if (generation !== hostGeneration) return;
    }
    lastSyncedUiPrefsAt = res.updatedAt || null;

    applyingRemoteUiPrefs = true;
    try {
      const keepLocal = key => !restore && !inheritedUiKeys.has(key) && !isFollowingSetting(key) && isSettingLocked(key);
      for (const key of SHARED_UI_PREF_KEYS) if (restore || isFollowingSetting(key)) lastKnownSharedKeys.add(key);
      for (const key of BUCKET_UI_PREF_KEYS) if (restore || isFollowingSetting(key)) lastKnownBucketKeys.add(key);
      for (const [k, v] of Object.entries(remoteShared)) {
        if (!SHARED_UI_PREF_KEYS.has(k) || keepLocal(k) || typeof v !== 'string') continue;
        try { localStorage.setItem('morai:' + k, v); } catch {}
      }
      for (const prevKey of lastKnownSharedKeys) {
        if (!SHARED_UI_PREF_KEYS.has(prevKey) || keepLocal(prevKey)) continue;
        if (!Object.prototype.hasOwnProperty.call(remoteShared, prevKey)) {
          try { localStorage.removeItem('morai:' + prevKey); } catch {}
        }
      }
      for (const [k, v] of Object.entries(remoteBucket)) {
        if (!BUCKET_UI_PREF_KEYS.has(k) || keepLocal(k) || typeof v !== 'string') continue;
        try { localStorage.setItem('morai:' + k, v); } catch {}
      }
      for (const prevKey of lastKnownBucketKeys) {
        if (keepLocal(prevKey)) continue;
        if (!Object.prototype.hasOwnProperty.call(remoteBucket, prevKey)) {
          try { localStorage.removeItem('morai:' + prevKey); } catch {}
        }
      }
      lastKnownSharedKeys = new Set(Object.keys(remoteShared));
      lastKnownBucketKeys = new Set(Object.keys(remoteBucket));
      const restoreScale = restore || inheritedUiKeys.has('page-scale') || isFollowingSetting('page-scale');
      inheritedUiKeys = new Set([...SHARED_UI_PREF_KEYS, ...BUCKET_UI_PREF_KEYS].filter(isFollowingSetting));
      applySyncedUiPreferences(restoreScale);
    } finally {
      applyingRemoteUiPrefs = false;
    }
  } catch (error) {
    if (error?.status === 404) uiPrefEndpointSupported = false;
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && paired) void syncUiPreferencesFromHost();
});

async function switchAndroidHost(hostId, previousId) {
  configuration.resetUpdates();
  threadPreviews.clear();
  conversationActivity?.stop();
  activityAgent = undefined;
  ttsPlayer.stop();
  const generation = ++hostGeneration;
  if (sheet.open) sheet.close();
  sidebarBrowser?.dispose();
  sidebarBrowser = undefined;
  if (machine && paired && previousId) cachedHosts.set(previousId, { machine, threads, workspaces, activeAgent });
  paired = false;
  threadTrigger.disabled = true;
  clearInterval(quotaRefreshTimer);
  clearTimeout(uiPrefSyncTimer);
  pendingSharedPatch = {};
  pendingBucketPatch = {};
  lastKnownSharedKeys.clear();
  lastKnownBucketKeys.clear();
  inheritedUiKeys.clear();
  lastSyncedUiPrefsAt = null;
  uiPrefEndpointSupported = true;
  agentQuotas.clear();
  allQuotasRefresh++;
  queuedSendRows = [];
  const cached = cachedHosts.get(hostId);
  resetSession(cached?.activeAgent ?? 'codex');
  loadedPetHost = undefined;
  petRevision = undefined;
  cancelPetRequest();
  setFollowing();
  customPets = window.__moraiAndroid
    ? customPets.filter(pet => pet.id === floatingPet.getSkin() && pet.kind === 'live2d') : [];
  floatingPet.setCustomPets(customPets);
  machine = cached?.machine;
  refreshDownloads?.();
  copyTasks?.refresh?.();
  threads = cached?.threads || [];
  workspaces = cached?.workspaces || [];
  threadsReadAt = 0;
  changeMode('codex');
  desktopModeSync = undefined;
  chatgpt.resetHost(previousId, hostId);
  if (!configPage.hidden) syncConfigRoute();
  pairing.hide();
  const target = window.__moraiRelay.getActiveProfile();
  machines.remember(machine || { name: target.machineName });
  updateSession();
  sidebarBrowser?.update();
  notice.hidden = false;
  notice.textContent = '正在连接 ' + target.machineName + '…';
  try {
    await enterApp();
  } catch (error) {
    if (generation !== hostGeneration) return;
    if (error.status === 401) requirePairing(error.message);
    else {
      notice.hidden = false;
      notice.textContent = error.message;
    }
  }
}

async function enterApp() {
  const generation = hostGeneration;
  usageSummary.begin(relay.active);
  usageDays.begin(relay.active);
  const params = new URLSearchParams(location.search);
  await loadApp(params, generation);
  if (params.get('view') !== 'threads' || generation !== hostGeneration || !paired || sheet.open || !configPage.hidden) return;
  // Switching computers keeps the picker open, unless the sidebar already
  // shows the new list or the user needs to answer a window prompt first.
  if (!sidebar.hidden) return;
  if (conversationMode === 'chatgpt') chatgpt.openPicker();
  else openThreads();
}

async function loadApp(params, generation) {
  const requestedAgent = params.get('agent');
  let inChatgpt = params.get('mode') === 'chatgpt';
  let desktopMode;
  const explicitLink = !history.state?.moraiDefaultSelection;
  const requested = requestedAgent?.toLowerCase() || 'codex';
  const fromActivity = explicitLink && Boolean(params.get('activity'));
  // Only ask for a combined response for a machine whose Codex account was selected on this device.
  const relayHost = window.__moraiRelay?.getActiveProfile?.()?.hostId;
  const hintKey = relayHost && 'morai:relay-machine:' + relayHost;
  let known = machine?.id;
  if (!known && !relayHost) known = machines.savedMachines().find(row => row.origin === location.origin)?.id;
  if (!known && hintKey) try { known = sessionStorage.getItem(hintKey); } catch {}
  const directCodex = requested === 'codex' && params.has('thread') && !fromActivity && !inChatgpt &&
    known && chosenClients(known).has('codex') && (explicitLink || preference('last-agent:' + known) === 'codex');
  const initial = directCodex ? await api('/api/threads?forMachine=' + encodeURIComponent(known)).catch(error => {
    if (![403, 404].includes(error.status)) throw error;
  }) : undefined;
  if (generation !== hostGeneration) return;
  const host = initial?.machine || await api('/api/machine').catch(error => {
    if (error.status !== 404) throw error;
  });
  if (generation !== hostGeneration) return;
  if (fromActivity && params.get('activity') !== host?.id) throw new Error('电脑身份已变更，请重新确认连接。');
  if (hintKey && host?.id) try { sessionStorage.setItem(hintKey, host.id); } catch {}
  // The activity summary only needs the authenticated host, not a loaded conversation.
  if (host?.id) {
    usageDays.note(relay.active ? 'relay' : 'direct');

    conversationActivity.start(host);
  }
  if (host?.id && Array.isArray(host.agents)) {
    machine = host;
    machines.remember(machine);
    const entries = selectedClients();
    if (fromActivity && !inChatgpt && params.has('thread') && agentInfo(requested)) activityAgent = requested;
    const linked = explicitLink && !inChatgpt && (params.has('agent') || params.has('thread'));
    const linkedMode = inChatgpt && explicitLink && host.capabilities?.chatgptModes &&
      (params.get('client') || await linkedChatClient(params.get('chat')));
    if (generation !== hostGeneration) return;
    if (linkedMode && canOpenClient(linkedMode)) params.set('client', linkedMode);
    let next = linkedMode && desktopClient(linkedMode) && canOpenClient(linkedMode) ? linkedMode :
      linked && canOpenClient(requested) ? requested : await defaultClientId(entries) || '';
    if (generation !== hostGeneration) return;
    if (desktopClient(next)) {
      desktopMode = next;
      next = '';
      inChatgpt = true;
    } else if (host.capabilities?.chatgptModes) inChatgpt = false;
    if (next !== activeAgent) resetSession(next);
  } else if (/^[a-z][a-z0-9_-]{1,31}$/i.test(requested)) activeAgent = requested;
  if (initial?.threads && initial.machine?.id === known && activeAgent === 'codex') {
    applyThreadList(initial);
  } else if (activeAgent) {
    await loadThreads();
    if (generation !== hostGeneration) return;
  }
  if (Array.isArray(machine?.agents) && !canOpenClient(activeAgent)) resetSession('');
  if (params.get('view') === 'home') {
    params.delete('view');
    const query = params.toString();
    history.replaceState(history.state, '', location.pathname + (query ? '?' + query : '') + location.hash);
    byId('pairing-resume').hidden = true;
  }
  pairing.hide();
  paired = true;
  setFollowing(machine?.capabilities?.primary?.scopes);
  gettingStarted.connected(freshConnection && !params.has('thread') && !inChatgpt && !fromActivity);
  firstAssistants();
  if (machine?.id) {
    conversationActivity.start(machine);
    copyTasks.recover();
  }
  threadTrigger.disabled = false;
  floatingPet?.syncVisibility?.();
  if (!window.__moraiAndroid || !customPets.some(pet => pet.id === floatingPet.getSkin() && pet.kind === 'live2d')) {
    void loadCustomPets();
  }
  void syncUiPreferencesFromHost({ seedIfEmpty: true });
  void refreshQuota();
  clearInterval(quotaRefreshTimer);
  quotaRefreshTimer = setInterval(async () => {
    if (generation !== hostGeneration || document.hidden) return;
    await refreshClients();
    if (generation === hostGeneration) void refreshQuota();
  }, 60_000);
  const windowKind = inChatgpt ? desktopMode : activeAgent;
  if (desktopWindows.supports(windowKind) && configPage.hidden) {
    const requestedId = explicitLink ? params.get(inChatgpt ? 'chat' : 'thread') || undefined : undefined;
    const target = windowKind === 'codex' ? requestedId || defaultThreadId() : requestedId;
    showEmptyThreads();
    notice.textContent = '正在连接电脑…';
    return desktopWindows.enter(windowKind, target, { startup: true });
  }
  sendQueue.wake();
  if (inChatgpt) {
    const linkedChat = explicitLink && (!desktopMode || params.get('client') === desktopMode);
    changeMode('chatgpt', linkedChat ? params.get('chat') || undefined : undefined, desktopMode);
  }
  const syncOnEntry = !inChatgpt && !fromActivity && !(explicitLink && params.has('thread')) &&
    followCodexWindow() && indexedDesktopThread;
  const target = fromActivity && !inChatgpt
    ? activeAgent === requested && threads.find(row => row.id === params.get('thread'))?.id
    : syncOnEntry || activeAgent && defaultThreadId(explicitLink && activeAgent === requested ? params.get('thread') : undefined);
  if (target) select(target, { observeOnly: Boolean(syncOnEntry) });
  else {
    selected = undefined;
    state = undefined;
    showEmptyThreads();
  }
  if (!inChatgpt) changeMode('codex');
  if (fromActivity && !inChatgpt && !target) {
    notice.hidden = false;
    notice.textContent = '目标会话暂不可用，请刷新消息中心。';
  }
}

async function authenticate(credentials) {
  await api('/api/pair', credentials);
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}

function syncTranslationControls() {
  const langSelect = byId('config-ui-lang');
  if (langSelect) langSelect.value = getLocale();
  const tr = getTranslationState();
  const enabledEl = byId('config-translate-enabled');
  if (enabledEl) enabledEl.checked = tr.enabled;
  const targetEl = byId('config-translate-target');
  if (targetEl) targetEl.value = tr.target;
  const displayEl = byId('config-translate-display');
  if (displayEl) displayEl.value = tr.display;
  const scopeMap = [
    ['config-translate-scope-workspaces', 'workspaces'],
    ['config-translate-scope-titles', 'titles'],
    ['config-translate-scope-reasoning', 'reasoning'],
    ['config-translate-scope-replies', 'replies']
  ];
  for (const [id, scope] of scopeMap) {
    const el = byId(id);
    if (el) el.checked = Boolean(tr.scopes[scope]);
  }
  const fieldsBox = byId('config-translate-client-fields');
  if (fieldsBox) fieldsBox.classList.toggle('is-muted', !tr.enabled);
}

byId('config-ui-lang')?.addEventListener('change', event => {
  setLocale(event.target.value);
  syncTranslationControls();
  if (!byId('settings-menu')?.hidden) renderSettingsMenu();
});
byId('config-translate-enabled')?.addEventListener('change', event => {
  updateTranslationSettings({ enabled: Boolean(event.target.checked) });
  syncTranslationControls();
  if (!byId('settings-menu')?.hidden) renderSettingsMenu();
});
byId('config-translate-target')?.addEventListener('change', event => {
  updateTranslationSettings({ target: event.target.value });
  syncTranslationControls();
});
byId('config-translate-display')?.addEventListener('change', event => {
  updateTranslationSettings({ display: event.target.value });
  syncTranslationControls();
  if (!byId('settings-menu')?.hidden) renderSettingsMenu();
});
for (const [id, scope] of [
  ['config-translate-scope-workspaces', 'workspaces'],
  ['config-translate-scope-titles', 'titles'],
  ['config-translate-scope-reasoning', 'reasoning'],
  ['config-translate-scope-replies', 'replies']
]) {
  byId(id)?.addEventListener('change', event => {
    updateTranslationSettings({ scopes: { [scope]: Boolean(event.target.checked) } });
    syncTranslationControls();
  });
}

setLocalePersist(lang => savePreference('ui-lang', lang));
installDomI18n();
initTranslator({ api, readPreference: preference, savePreference });
syncTranslationControls();

subscribeTranslation(() => {
  sidebarBrowser?.refreshView?.();
  refreshSearchCount(true);
  updateSession();
  if (!byId('settings-menu')?.hidden) renderSettingsMenu();
  else if (!configPage.hidden) syncQuickControls();
  syncTranslationControls();
});
onLocaleChange(() => {
  updateSession();
  if (!byId('settings-menu')?.hidden) renderSettingsMenu();
  else if (!configPage.hidden) syncQuickControls();
  syncTranslationControls();
});

const machines = installMachines({
  api, trigger: byId('machine-trigger'), openSheet: showSheet, scan: () => pairing.openScanner(),
  beforeSwitch(direct) {
    if (!paired || posting || preparingAttachments.size || voice.busy || chatgpt.sending || chatgpt.switchingMode) {
      throw new Error('请等待当前消息或附件处理完成。');
    }

    // A different direct origin requires a full navigation. Keep unsent
    // text and attachments in the original tab without copying them across.
    return direct && !window.__moraiAndroid && (hasDraft() || drafts.size || chatgpt.updateBusy ||
      copyTasks.activeCount() || getDownloadsSnapshot().activeCount);
  },
  report: title => showAppToast({ title, kind: 'error' })
});
byId('sidebar-content').before(machines.tabs());
byId('pairing-machine-list')?.addEventListener('click', () => byId('machine-trigger').click());
const pairing = installPairing(authenticate, enterApp, link => machines.connect(link), syncThemeColor);
const freshConnection = !machines.savedMachines().length;
const showHome = location.pathname === '/' && new URLSearchParams(location.search).get('view') === 'home';
const relay = await initRelayTransport({
  autoConnect: !showHome,
  onHostChange: switchAndroidHost,
  hasActiveTransfers: () => copyTasks.activeCount() > 0 || getDownloadsSnapshot().activeCount > 0,
  onTransportReady: restoreLocalPet
});
gettingStarted.offerPairing(freshConnection && !relay.hasSavedProfile);
const hideRelayBadge = byId('morai-relay-hide');
if (hideRelayBadge) lockControls('show-relay-badge', hideRelayBadge);
const homeActivity = window.__moraiAndroid && element('button', '消息中心', 'relay-link-btn');
if (homeActivity) {
  homeActivity.type = 'button';
  homeActivity.setAttribute('aria-haspopup', 'dialog');
  byId('pairing-machine-list')?.after(homeActivity);
}
conversationActivity = installConversationActivity({
  onDirectory: data => usageDays.entitlement(data),
  checkLocal: checkLocalReceipt,
  localReviews: () => queuedSendRows.filter(row => row.attempted && ['uncertain', 'timedOut'].includes(row.status)).map(row => {
    const agent = row.agent || 'codex';
    const thread = activeAgent === agent && threads.find(t => t.id === row.threadId);
    return { agent, id: row.threadId, localId: row.id, updatedAt: row.createdAt, machineId: row.machineId,
      title: thread?.title || '待核对的发送', workspace: thread?.workspace, label: agentInfo(agent)?.label || agent };
  }),
  trigger: byId('activity-trigger'), homeTrigger: homeActivity, api, machines, relay,
  logOptions(thread) {
    const scope = { machineId: machine.id, name: machine.name, ...thread };
    return { journal, scope, download: downloadMarkdownFile,
      currentRows: () => machine?.id === scope.machineId ? threads.map(row => ({ ...row, agent: activeAgent })) : [],
      remote: machine.capabilities?.operationLog && (key => api('/api/activity/log' + (key ? '?thread=' + key : ''))) };
  },
  currentMachine: () => paired ? machine : undefined, acknowledged, relativeTime,
  notificationsEnabled, setSystemNotifications,
  copyTasks,
  renderShares: shareLinks.renderShareManager && (container => {
    const generation = hostGeneration;
    if (!paired) {
      container.replaceChildren(element('p', '请先连接分享时使用的电脑。', 'subtext'));
      return;
    }
    return shareLinks.renderShareManager(container, { api, machineName: machine?.name, current: () => paired && generation === hostGeneration });
  }),
  downloadsHub: {
    activeCount: () => getDownloadsSnapshot().activeCount,
    getRows: () => getDownloadsSnapshot().rows,
    renderPanel: container => renderDownloadsPanel(container, { api }),
    onChange: listener => onDownloadChange(listener)
  },
  openPanel(dismiss, title) {
    const content = showSheet(title || '消息中心');
    dismissSheetContent = dismiss;
    return content;
  },
  jumpLocal(row) {
    if (!configPage.hidden) byId('config-back').click();
    if (sheet.open) sheet.close();
    if (row.review === 'handoff' && selected === row.id && activeAgent === row.agent) return openPoolSheet();
    if (row.agent === 'chatgpt') return openChatLink(row.id);
    activityAgent = row.agent;
    void switchAgent(row.agent, row.id, '目标会话暂不可用，请刷新消息中心。');
  },
  report(error) { sheetContent.append(element('p', localizeError(error, '连接失败'), 'subtext')); }
});
function installPageVersions() {
  const panel = byId('page-versions');
  const pages = window.moraiPages;
  if (!panel) return;
  const note = byId('page-sync-status');
  const check = byId('page-check');
  const apply = byId('page-apply');
  const desktop = byId('page-desktop');
  const version = document.querySelector('meta[name="morai-web"]')?.content;
  const readiness = byId('relay-readiness');
  const checkConnection = byId('check-relay-ready');
  const recordDays = byId('record-usage-days'), period = byId('days-period');
  function showDays() {
    recordDays.checked = usageDays.enabled;
    byId('days-report').hidden = !usageDays.enabled;
    byId('days-metrics').replaceChildren(...usageDays.lines(Number(period.value)).map(line => element('li', line)));
  }
  recordDays.onchange = () => {
    usageDays.enable(recordDays.checked);
    if (usageDays.enabled && paired) {
      usageDays.note(relay.active ? 'relay' : 'direct');
      if (state?.items?.length) usageDays.note('read');
    }
    showDays();
  };
  period.onchange = showDays;
  byId('copy-days').onclick = async event => {
    try { await copyText(usageDays.lines(Number(period.value)).join('\n')); event.target.textContent = '已复制汇总'; }
    catch { event.target.textContent = '复制失败，请重试'; }
  };
  function featureStatus() {
    showDays();
    const support = machine?.capabilities?.taskReview;
    const rows = ['会话列表高度记忆、聚合文字按钮 · 当前页面已支持',
      '发送结果核对、进度摘要 · 当前页面已支持',
      '跨设备阅读进度 · ' + (support?.checkpoints ? '电脑已支持' : '需连接新版电脑'),
      '仅本会话换号 · ' + (!paired ? '连接电脑后检查' : support?.scopedPool ? '电脑已支持，聚合需管理权限' : '需更新所连电脑'),
      '空闲 Codex 窗口回收 · ' + (!paired ? '连接电脑后检查' : !support ? '电脑未报告此能力' :
        support.idleCodex ? '电脑已支持，空闲满 5 分钟后核对' : '需连接 Codex 桌面模式')];
    if (androidPage?.pending) {
      const reason = input.value || [...drafts.values()].some(d => d.text) ? '有未发送草稿' :
        attachments.length || references.length || preparingAttachments.size ? '有待发送附件或引用' :
        state?.approvals?.length || state?.questions?.length || state?.desktopPrompt ? '有待确认事项' :
        voice.busy ? '正在录音或识别' : state?.active || posting ? '任务进行中' :
        copyTasks.activeCount() || getDownloadsSnapshot().activeCount ? '正在传输文件' :
        document.querySelector('.web-terminal') ? '终端已打开' :
        queuedSendRows.some(r => ['queued', 'sending', 'uncertain'].includes(r.status)) ? '有消息等待确认' :
        chatgpt.updateBusy ? '对话尚未空闲' : '退出设置后等待空闲';
      rows.push('新页面已下载 · ' + reason);
    }
    byId('feature-status').replaceChildren(...rows.map(row => element('li', row)));
    const metrics = usageSummary.lines();
    const events = state?.pool?.choice?.events ?? [];
    const count = kind => events.filter(event => event.kind === kind).length;
    if (events.length) metrics.push('当前会话最近的交接记录里，额度耗尽 ' + count('quota') + ' 次，已接续 ' +
      count('continued') + ' 次，保护性暂停 ' + (count('paused') + count('attachments')) + ' 次，无可用账号 ' + count('unavailable') + ' 次。');
    const outcome = state?.pool?.choice?.summary;
    if (outcome) {
      const total = outcome.continued + outcome.unavailable + outcome.paused + outcome.attachments;
      if (total) metrics.push('当前账号池近 30 天 · 额度耗尽后接续 ' + outcome.continued + '/' + total +
        ' 次（' + (100 * outcome.continued / total).toFixed(1) + '%），无可用账号 ' + outcome.unavailable +
        ' 次，附件保护 ' + outcome.attachments + ' 次，其他暂停 ' + outcome.paused + ' 次。');
    }
    byId('local-metrics').replaceChildren(...metrics.map(row => element('li', row)));
  }
  checkConnection.onclick = async () => {
    const generation = hostGeneration;
    checkConnection.disabled = true;
    readiness.hidden = false;
    readiness.textContent = '正在检查本次连接与电脑在线状态…';
    try {
      const host = await api('/api/machine');
      if (!paired || generation !== hostGeneration || host?.id !== machine?.id) return;
      if (relay.active) {
        usageDays.note('ready');
        readiness.textContent = '通过公网入口已收到电脑响应。请保持电脑开机、MORAI 运行。';
      } else {
        if (!host.capabilities?.taskReview) {
          readiness.textContent = '电脑直连正常。更新电脑端后可以检查中继状态。';
          return;
        }
        const { enabled, online } = await api('/api/configuration/relay/status');
        if (generation !== hostGeneration) return;
        if (enabled && online) usageDays.note('ready');
        readiness.textContent = !enabled ? '电脑直连正常。公网中继未开启，可在「配对与网络」中设置。' :
          online ? '电脑已连接 ' + online + ' 个公网节点。关闭 Wi-Fi 后通过公网入口再检查一次，可验证手机外网连接。' :
            '电脑可以直连，但尚未连上公网中继。请核对网络和中继配置。';
      }
    } catch (error) {
      if (generation === hostGeneration) readiness.textContent = [401, 403].includes(error.status) ?
        '查看中继配置需要管理权限，也可以用手机流量直接测试公网登录。' : '未能确认公网连接，请检查电脑和网络后重试。';
    } finally { checkConnection.disabled = false; }
  };
  byId('page-entry').textContent = (pages ? '安卓应用' : '浏览器') + (relay.active ? ' · 公网' : ' · 直连');
  byId('page-build').textContent = version || '未提供';
  panel.addEventListener('toggle', async () => {
    if (!panel.open) return;
    readiness.hidden = true;
    featureStatus();
    pages?.postMessage('status');
    desktop.textContent = machine?.desktopVersion || '暂未提供版本信息';
    if (!machine?.name || !paired) return;
    try {
      const name = machine.name;
      const data = await api('/api/configuration/desktop-updates/mobile', { action: 'status' });
      const matches = data.devices?.filter(row => !row.android && row.name === name && row.online);
      if (matches?.length === 1 && name === machine?.name && matches[0].version) {
        desktop.textContent = [matches[0].version, matches[0].current].filter(Boolean).join(' · ');
      }
    } catch { /* Version reporting does not require remote administration. */ }
  });
  if (!pages) {
    note.textContent = '刷新页面即可加载当前站点提供的版本。';
    return;
  }
  // The loaded document, a staged download and the installed APK are independent.
  androidPage = { version };
  let poll, retry;
  let lastInteraction = Date.now();
  const idle = () => pageIdle() && !chatgpt.updateBusy && !state?.approvals?.length && !state?.questions?.length &&
    !document.querySelector('.web-terminal') && !state?.desktopPrompt;
  const touch = () => { lastInteraction = Date.now(); };
  for (const event of ['pointerdown', 'keydown', 'input', 'scroll']) {
    document.addEventListener(event, touch, { capture: true, passive: true });
  }
  function tryApply() {
    if (document.hidden) return;
    // Recheck at the moment of activation, including drafts in inactive clients.
    const ready = configPage.hidden && byId('settings-menu').hidden &&
      (paired || !byId('pairing').hidden && !byId('pairing-code').value) &&
      Date.now() - lastInteraction >= 5000 && idle();
    retry = setTimeout(() => pages.postMessage('status'), ready ? 15000 : 5000);
    if (ready) pages.postMessage('apply');
  }
  pages.onmessage = ({ data }) => {
    let value;
    try { value = JSON.parse(data); } catch { return; }
    if (!value || typeof value !== 'object') return;
    androidPage = { version, pending: value.pending, checking: value.checking, status: value.status };
    if (panel.open) featureStatus();
    byId('page-apk-row').hidden = false;
    byId('page-apk').textContent = value.apk;
    check.hidden = false;
    check.disabled = value.checking;
    const canApply = value.main || value.canApply;
    apply.hidden = !(value.pending && canApply);
    clearTimeout(poll);
    clearTimeout(retry);
    if (value.pending) {
      note.textContent = '页面 ' + value.pending + ' 已就绪。' + (canApply ?
        '退出设置后，页面空闲时会自动启用。' : '返回应用主页后自动启用。');
      if (canApply && !document.hidden) retry = setTimeout(tryApply, 5000);
    } else {
      note.textContent = value.checking ? '正在检查并验证页面…' : value.status || '启动及回到前台时自动检查官网更新。';
    }
    if (value.checking && !document.hidden) poll = setTimeout(() => pages.postMessage('status'), 1000);
  };
  check.onclick = () => pages.postMessage('check');
  apply.onclick = () => {
    if (!idle()) { note.textContent = '请先完成当前任务、传输或录音，保存草稿后再切换。'; return; }
    if (window.confirm('即将重新打开应用页面，请先保存设置。现在切换吗？')) pages.postMessage('apply');
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { clearTimeout(poll); clearTimeout(retry); return; }
    touch();
    pages.postMessage('periodic');
  });
  setInterval(() => {
    if (!document.hidden) pages.postMessage('periodic');
  }, 5 * 60 * 1000);
  pages.postMessage('ready');
  if (!document.hidden) pages.postMessage('periodic');
}
installPageVersions();
if (location.pathname === '/settings') syncConfigRoute();
if (window.__moraiAndroid) {
  window.__moraiAndroid.openConversation = href => {
    const target = new URL(href);
    if (target.origin !== location.origin || target.pathname !== '/') return false;
    const host = target.searchParams.get('relayHost');
    if (!host || !relay.savedMachines().some(row => row.hostId === host)) return false;
    if (sheet.open) sheet.close();
    if (!paired || host !== relay.getActiveProfile()?.hostId) relay.switchSavedMachine(host, target);
    else {
      const params = target.searchParams;
      if (params.has('activity') && params.get('activity') !== machine?.id) return false;
      if (params.has('activity') && params.has('thread')) activityAgent = params.get('agent') || 'codex';
      history.replaceState(null, '', target.href);
      if (!configPage.hidden) syncConfigRoute();
      if (params.get('mode') === 'chatgpt' && desktopClient(params.get('client'))) {
        void switchAgent(params.get('client'), params.get('chat') || undefined);
      } else if (params.get('mode') === 'chatgpt') void openChatLink(params.get('chat') || undefined);
      else void switchAgent(params.get('agent') || 'codex', params.get('thread') || undefined);
    }
    return true;
  };
}
if (showHome) {
  notice.hidden = true;
  byId('pairing-resume').hidden = relay.active && !relay.hasSavedProfile;
  pairing.show();
} else {
  const key = new URLSearchParams(location.hash.slice(1)).get('pair');
  try {
    if (key) await authenticate({ key });
    await enterApp();
  } catch (error) {
    if (error.status === 401 || key && error.status === 403) {
      conversationActivity.stop();
      paired = false;
      notice.hidden = true;
      pairing.show(error.status === 403 ? error.message : '');
      floatingPet?.syncVisibility?.();
    } else {
      notice.textContent = error.message;
    }
  }
}
if (!paired && homeActivity) conversationActivity.start();
window.__moraiAndroid?.ready?.();
const desktopAssets = document.querySelector('meta[name="morai-desktop-assets"]')?.content;
if (desktopAssets && !relay?.active && !window.__moraiAndroid) {
  const canRefresh = () => paired && configPage.hidden && !document.querySelector('dialog[open]') &&
    !state?.active && !posting && !voice.localActive && !copyTasks.activeCount() && !getDownloadsSnapshot().activeCount && !input.value &&
    !attachments.length && !references.length && !preparingAttachments.size &&
    !queuedSendRows.some(row => ['queued', 'sending', 'uncertain'].includes(row.status)) &&
    ![...drafts.values()].some(draft => draft.text || draft.attachments?.length || draft.references?.length) &&
    ![...document.querySelectorAll('textarea, [contenteditable="true"]')].some(field =>
      field.getClientRects().length && (field.value || field.innerText?.trim()));
  void import('./desktop-refresh.js').then(({ watchDesktopPage }) => watchDesktopPage(desktopAssets, canRefresh, showAppToast));
}
