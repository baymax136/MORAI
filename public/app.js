import { icon, referenceIcon } from './icons.js';
import { installQuickSettings } from './quick-settings.js?v=voice-toolbar-1';
import { bindPetSize, isSettingLocked, lockControls, settingLock } from './setting-controls.js';
import { initRelayTransport } from './relay-transport.js?v=sharing-3';
import { openWorkspaceCopy, openWorkspaceSync, retryWorkspaceCopy } from './workspace-copy.js?v=workspace-sync-1';
import { createCopyTaskManager } from './copy-tasks.js?v=workspace-sync-1';
import { installConversationActivity } from './conversation-activity.js?v=retry-fix-1';
import { copyText, element, formatTime, transcriptSearchContent } from './message.js';
import { installPairing } from './pairing.js?v=pwa-colors-1';
import { installSpeechTools, writeSpeechRange } from './speech-tools.js';
import { installPhoneSpeech } from './phone-speech.js?v=voice-hold-1';
import { installVoice } from './voice.js?v=voice-hold-2';
import { installOfflineDictation } from './offline-dictation.js';
import { createAutoSpeakTracker, createTtsPlayer, markSpokenRows, selectAutoSpeakReplies, speechFingerprint } from './tts-player.js';
import { installTtsControls } from './tts-controls.js';
import { attachmentType, imageFilename, imageFormat, maxAttachments, maxAttachmentBytes, maxDocumentBytes } from './attachment-types.js';
import { folderPath, insertFolderPaths, installAttachmentDrop, prepareAttachments } from './attachment-drop.js';
import { installTaskPanels } from './task-panels.js';
import { countTranscriptKeywords, createTranscript, highlightTranscriptKeywords } from './turns.js?v=prompt-order-1';
import { filterReferences, installReferenceSuggestions } from './reference-suggestions.js';
import { installQuestions, numberedOption, optionNumber } from './questions.js?v=collapse-1';
import { installConfiguration } from './configuration.js?v=primary-4';
import { installMachines } from './machines.js?v=machine-name-1';
import { installChatgpt } from './chatgpt.js?v=voice-hold-2';
import { defaultConversationId } from './conversation-selection.js';
import { showRemoteControl } from './remote-control.js';
import { createSendQueue, reconcileOptimisticRows, resolveSentPrompts } from './send-queue.js?v=receipt-expiry-1';
import { dismissibleError, localizeError, localizeErrorMessage } from './error-text.js';
import { createUsageCircle, displayQuota, exhaustedQuotaInfo, formatQuotaCountdown } from './usage-circles.js';
import { createTaskAlertMonitor, notificationSound, saveNotificationSound, playNotificationTone, requestTaskNotificationPermission } from './notifications.js?v=activity-1';
import * as workspaceDownloads from './workspace-download.js';
import {
  downloadWorkspaceLink,
  getDownloadsSnapshot,
  onDownloadChange,
  openWorkspaceFilesSheet,
  renderDownloadsPanel,
  setDownloadMachine,
  showDownloads
} from './workspace-files.js?v=activity-hub-1';
import { openWebTerminalSheet } from './web-terminal.js';
import { buildThreadMarkdown, downloadMarkdownFile, openShareCardSheet, openSubagentsSheet } from './share-export.js';
import { openHandoffSheet } from './thread-handoff.js';
import { installFloatingPet, normalizePetBehavior } from './pet.js';
import { openLive2dControlSheet, openPetBehaviorSheet, openPetStudioSheet } from './pet-studio.js';
import { getLocale, installDomI18n, onLocaleChange, setLocale, setLocalePersist } from './i18n.js';
import {
  bindInlineTranslation,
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
const renderQuestions = installQuestions(byId('questions'), (threadId, key, answers) =>
  api(agentBase() + '/threads/' + threadId + '/answer', { key, answers }));
const input = byId('input');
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
let workspaces = [];
let threadsReadAt = 0;
let pinRevision = 0;
let sidebarBrowser;
let hasChatgptSidebar = false;
let conversationMode = 'codex';
let activeAgent = 'codex';
let activityAgent;
let conversationActivity;
let desktopModeSync;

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
function availableClients() {
  if (!machine) return [];
  if (Array.isArray(machine.agents)) return machine.agents;
  return Array.isArray(machine.allowedEngines) ? [] : [{ id: 'codex', client: 'codex', label: 'Codex' }];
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
function visibleClients() {
  const entries = availableClients();
  if (!machine?.id || !Array.isArray(machine.agents)) return entries;
  const chosen = chosenClients(machine.id);
  return entries.filter(entry => chosen.has(entry.id));
}
// An explicit jump can open an account outside the device's saved switcher
// until the user changes clients. Never edit the device's selection here.
function canOpenClient(id) {
  return Boolean(id && id === activityAgent && agentInfo(id)) || visibleClients().some(entry => entry.id === id);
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
  'theme', 'ui-lang', 'send-behavior', 'translate-enabled', 'translate-target', 'translate-display',
  'translate-scope-workspaces', 'translate-scope-titles', 'translate-scope-reasoning', 'translate-scope-replies',
  'enter', 'show-voice', 'voice-trigger', 'voice-delivery', 'voice-layout', 'voice-polish',
  'auto-speak', 'notify-sound', 'show-context', 'show-token-summary', 'show-quota',
  'show-relay-badge', 'show-pet', 'pet-skin', 'pet-opacity', 'pet-behavior'
]);
const BUCKET_UI_PREF_KEYS = new Set([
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
let pendingSharedPatch = {};
let pendingBucketPatch = {};
let uiPrefSyncTimer;
let uiPrefEndpointSupported = true;

function queueUiPreferenceSync(name, value) {
  if (applyingRemoteUiPrefs || !paired || !uiPrefEndpointSupported) return;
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

function preference(name, fallback) {
  try { return localStorage.getItem('morai:' + name) || fallback; } catch { return fallback; }
}

function savePreference(name, value) {
  const str = String(value);
  try { localStorage.setItem('morai:' + name, str); } catch { /* The page still works without storage. */ }
  queueUiPreferenceSync(name, str);
}

function removePreference(name) {
  try { localStorage.removeItem('morai:' + name); } catch { /* ignore */ }
  queueUiPreferenceSync(name, null);
}

function rememberedConversation(key) {
  return machine?.id ? preference(`${key}:${machine.id}`, preference(key, '')) : preference(key, '');
}

function rememberConversation(key, id) {
  savePreference(machine?.id ? `${key}:${machine.id}` : key, id);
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
  return request(path, body === undefined ? { signal, onProgress } : {
    signal,
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
}

async function request(path, options) {
  const generation = hostGeneration;
  let response;
  try {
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
      code: data.code, draft: data.draft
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

const sendQueue = createSendQueue({
  resolveDraft: resolveDesktopDraft,
  sendDesktopDraft,
  api,
  upload: (threadId, file, agentId, signal) => request(agentBase(agentId) + '/threads/' + threadId + '/upload', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-MORAI-Filename': encodeURIComponent(file.name) },
    body: file, signal
  }),
  machine: () => threadTrigger.disabled ? undefined : machine?.id,
  agent: () => activeAgent,
  isCurrent: (id, agentId) => conversationMode === 'codex' && activeAgent === agentId && selected === id,
  hasEcho: row => activeAgent === (row.agent || 'codex') && selected === row.threadId && (
    state?.turns?.some(turn => turn.promptId === row.id) ||
    state?.items?.some(item => item.kind === 'userMessage' && item.requestId === row.id)),
  canSend: (id, agentId = 'codex') => conversationMode === 'codex' && activeAgent === agentId && selected === id && state?.connection === 'live' && state?.canSend !== false,
  onChange(rows) {
    queuedSendRows = rows;
    if (feedbackSource?.startsWith('send:') && !rows.some(row => 'send:' + row.id === feedbackSource)) resetFeedback();
    const tracker = historyFeed?.speechTracker;
    const requestId = tracker?.pendingPrompt?.requestId;
    if (requestId && !rows.some(row => row.id === requestId && !['failed', 'timedOut', 'held', 'cancelled'].includes(row.status))) {
      tracker.pendingPrompt = undefined;
    }
    if (conversationMode === 'codex' && selected && state && historyFeed?.id === selected) {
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
    const confirmed = rows.find(row => (row.agent || 'codex') === activeAgent && row.status === 'confirmed' && changed.has(row.id) && feedbackSource === 'send:' + row.id);
    if (confirmed) {
      const echo = state?.items?.find(item => item.requestId === confirmed.id && item.kind === 'userMessage');
      const fallback = echo?.queueState === 'queued' ||
        (!echo && confirmed.afterTurn === undefined && confirmed.delivery === 'queue' && state?.active)
        ? '已进入排队，等待当前回复完成' : '消息已发送';
      showFeedback(confirmed.message || fallback, false, false, 'send:' + confirmed.id);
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
const ttsPlayer = createTtsPlayer({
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
  return {
    toggle(id, text, item) {
      const uid = key(id, item);
      if ((!ttsPlayer.isPlaying(uid) || ttsPlayer.isPaused?.()) && !ttsPlayer.isQueued(uid)) claimTtsClient(true);
      return ttsPlayer.toggle(uid, text, { origin: origin(id, text, item) });
    },
    enqueue(id, text, item) {
      return ttsPlayer.enqueue(key(id, item), text, { auto: true, origin: origin(id, text, item) });
    },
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
  if (preference('notify-sound', 'true') === 'true' && (kind === 'success' || kind === 'error')) {
    try { playNotificationTone(kind === 'error' ? 'error' : 'complete'); } catch { /* ignore */ }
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
const refreshDownloads = setDownloadMachine(() => machine?.id || '', downloadActivity);
const openDownloadsCenter = () => {
  if (conversationActivity?.open) conversationActivity.open('downloads');
  else showDownloads({ showSheet, api });
};
downloadActivity?.addEventListener('click', openDownloadsCenter);
const copyTasks = createCopyTaskManager({
  getMachineId: () => machine?.id || '',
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
  if (detail.type === 'done') {
    showAppToast({
      kind: 'success',
      title: `下载完成 · ${detail.row.name}`,
      detail: '可在消息中心查看或打开已下载文件',
      actionLabel: '消息中心',
      onAction: () => openDownloadsCenter()
    });
  } else if (detail.type === 'error') {
    showAppToast({
      kind: 'error',
      title: `下载失败 · ${detail.row.name}`,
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
      if (status === 'confirmed') showFeedback('原消息已送达，无需重发。');
      if (status === 'cancelled') showFeedback('原消息已取消。');
    } catch (error) { showFeedback(error.message, true); }
  };
  content.append(element('p', item.text || '附件或引用', 'draft-comparison'));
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
        await sendQueue.retryLocal(item.localQueueId);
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
const comparablePrompt = text => comparableReply((text ?? '').replace(/\\(?=<\/?\w)|&#x20;/g, ''));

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
  const lastSavedId = [...current.values()].findLast(row => row.turn.saved)?.turn.id;
  const previousTail = feed.previous && [...feed.previous.values()].at(-1);
  const previousPrompt = !previousTail?.turn.saved && !previousTail?.turn.queued && previousTail?.items.findLast(item => item.kind === 'userMessage');
  const promptText = comparablePrompt(previousPrompt?.text);
  const promptMatches = item => {
    if (item.kind !== 'userMessage') return false;
    const candidate = comparablePrompt(item.text);
    if (promptText) return candidate === promptText || candidate.endsWith(promptText);
    return Boolean(previousPrompt?.attachments?.length && item.attachments?.length);
  };
  const adopted = previousPrompt && [...current.values()].findLast(row => {
    if (!row.turn.saved) return false;
    if (row.items.some(item => item.kind === 'userMessage' && item.id === previousPrompt.id)) return true;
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
  if (previousTail && !previousTail.turn.saved && !previousTail.turn.queued && !adopted && !replaced && !current.has(previousTail.turn.id) &&
      lastSavedId === feed.lastSavedId && (next.active || previousTail.turn.status === 'inProgress')) {
    current.set(previousTail.turn.id, previousTail);
  }
  feed.lastSavedId = lastSavedId;
  feed.previous = current;
  const local = queuedSendRows.filter(row => (row.agent || 'codex') === activeAgent && row.threadId === feed.id);
  const rows = resolveSentPrompts([...new Map([...feed.older, ...feed.recent, ...current]).values()], local);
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
searchNavBar.append(previousSearchHit, searchNavCount, nextSearchHit, closeSearchNav, searchNavStatus);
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
    if (conversationMode !== 'chatgpt' || chatgpt.id !== threadId) changeMode('chatgpt', threadId);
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
    const text = item.text || '';
    const values = [text, item.summary, item.label, item.source, ...(item.steps ?? []).map(step => step.title)]
      .filter(value => typeof value === 'string' && value).map(value => value.replace(/\s+/g, ' ').trim().toLowerCase());
    if (!values.length) continue;
    const needle = target.needles.find(word => values.some(value => value.includes(word)));
    if (target.excerpt && values.some(value => value.includes(target.excerpt))) return { item, needle };
    // A timestamp can locate a long reply even when the hit is outside its rendered preview.
    if (target.time && item.timestamp === target.time && (needle || item.textLength > text.length)) {
      fallback ??= { item, needle: needle || target.needles[0] };
    }
  }
  return fallback && { ...fallback, fallback: true };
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
  return { item, view, node, keywords: highlightTranscriptKeywords(node, words) };
}

function syncSearchNavigation() {
  const navigation = searchNavigation;
  searchNavBar.hidden = !navigation;
  previousSearchHit.disabled = nextSearchHit.disabled = Boolean(navigation?.busy);
  searchNavStatus.textContent = navigation?.busy ? '正在查找…' : navigation?.status ?? '';
  searchNavStatus.hidden = !searchNavStatus.textContent;
  const stats = navigation?.counts;
  const entry = navigation?.hit && stats?.items.get(navigationItemKey(navigation.hit.item));
  const index = stats?.total === 0 ? 0 : entry && navigation.index >= 0 && navigation.index < entry.count
    ? entry.before + navigation.index + 1 : '–';
  const label = stats ? `${index}/${stats.total}` : navigation?.countError ? '统计失败' : '统计中…';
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

function showHistorySearchItem(feed, item, needle, target) {
  const words = [...new Set([needle, ...target.needles].filter(Boolean).map(word => word.replace(/\s+/g, ' ').trim()))];
  const hit = historyHit(item, replies.itemView(item), words);
  if (!hit) return false;
  const navigation = searchNavigation = {
    feed, words, base: target.base, countController: new AbortController(), longCounts: new Map(),
    detachedCounts: new WeakMap(), pages: new Map(), countRevision: 0
  };
  syncSearchNavigation();
  showNavigationHit(navigation, hit, hit.keywords.count() ? 0 : -1);
  refreshSearchCount();
  if (!hit.keywords.count() && hit.view.loadMore && item.textLength > (item.text ?? '').length && words.length) {
    void runSearchNavigation(navigation, async current => {
      while (current() && await hit.view.loadMore({ throwOnError: true })) {
        if (!current()) return;
        if (hit.keywords.count()) {
          showNavigationHit(navigation, hit, 0);
          return;
        }
      }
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

  while (text.length < item.textLength) {
    const offset = text.length;
    const { signal } = navigation.countController;
    const timeout = AbortSignal.timeout?.(20_000);
    const page = await request(itemUrl(navigation.feed.id, item.id, { offset }, navigation.base), {
      signal: timeout && AbortSignal.any ? AbortSignal.any([signal, timeout]) : signal
    });
    if (typeof page.text !== 'string' || !page.text || (page.next !== null && page.next !== offset + page.text.length)) {
      throw new Error('回复分页未前进，请重试。');
    }
    text += page.text;
    if (page.next === null && text.length < item.textLength) throw new Error('回复内容已更新，请重试。');
  }
  const count = countTranscriptKeywords(transcriptSearchContent(item, text), navigation.words);
  navigation.longCounts.set(key, { preview: item.text, length: item.textLength, count });
  return count;
}

function refreshSearchCount(resetTranslations = false) {
  const navigation = searchNavigation;
  if (!navigation || navigation.feed !== historyFeed || !configPage.hidden) return;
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
  if (navigation.counting || navigation.countTimer !== undefined) return;
  navigation.countTimer = setTimeout(() => {
    navigation.countTimer = undefined;
    void updateSearchCount(navigation);
  }, 0);
}

async function updateSearchCount(navigation) {
  const { feed } = navigation;
  const current = () => searchNavigation === navigation && historyFeed === feed && configPage.hidden && conversationMode === 'codex';
  if (!current() || feed.cursor === undefined) return;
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
        const page = await requestHistoryPage(target.base, feed.id, feed.cursor, target.controller.signal);
        if (!current()) return;
        const older = prependHistoryPage(feed, page);
        changed = true;
        match = searchHistoryItems(older.values(), target);
        if (match?.fallback) fallback ??= match;
      }
      if (!current()) return;
      match = match && !match.fallback ? match : fallback;
      if (feed.cursor === undefined && !match) return;
      delete feed.search;
      if (changed) drawHistory(state);
      if (target.speech) {
        if (!match || !revealSpeechNode(replies.itemView(match.item)?.node)) {
          showFeedback('暂时未找到朗读对应的回复。', true);
        }
      } else if (!match || !showHistorySearchItem(feed, match.item, match.needle, target)) {
        showFeedback('找不到这条搜索结果在会话中的位置。', true);
      }
    } catch (error) {
      if (!current()) return;
      delete feed.search;
      if (changed) drawHistory(state);
      showFeedback(localizeError(error, target.speech ? '定位朗读原文失败，请重试。' : '定位搜索结果失败，请重试。'), true);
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
  clearSearchJump();
  scrollTop = 0;
  lastSessionMcpSignature = '';
  if (sessionMcpBanner) {
    sessionMcpBanner.hidden = true;
    sessionMcpBanner.open = false;
  }
  if (mcpTrigger) mcpTrigger.hidden = true;
  if (filesTrigger) filesTrigger.hidden = true;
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
const useDictation = () => phoneSpeech ? phoneSpeech.mode !== 'host'
  : Boolean(dictationToggle?.checked && window.__moraiAndroid?.dictate);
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
  android: window.__moraiAndroid, preference, savePreference, getMachine: voiceMachineId,
  readRoute: () => machine?.capabilities?.voiceRoute,
  useVoice3: () => machine?.capabilities?.voice3 === true,
  canStream: () => Boolean(machine?.capabilities?.streamingTranscription),
  phoneStream: () => machine?.capabilities?.phoneStream,
  cloudProvider: () => machine?.capabilities?.speechProvider,
  cancel() { voice.cancel({ releaseMic: true }); chatgpt.cancelVoice(); },
  changed() { syncVoiceAvailability(); configuration.refreshVoice(); }
});
installOfflineDictation({ android: window.__moraiAndroid, phone: phoneSpeech, copyText, focus: getVoiceFocus });
if (!phoneSpeech && dictationToggle && window.__moraiAndroid?.dictationAvailable) {
  void window.__moraiAndroid.dictationAvailable().then(available => {
    if (!available) return;
    dictationToggle.parentElement.hidden = false;
    dictationToggle.checked = preference('device-dictation') === 'true';
    syncVoiceAvailability();
  }).catch(() => {});
  dictationToggle.addEventListener('change', async () => {
    voice.cancel({ releaseMic: true });
    if (dictationToggle.checked && !await window.__moraiAndroid.allowDictation().catch(() => false)) {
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
  viewport.scrollTop = viewport.scrollHeight;
  scrollTop = viewport.scrollTop;
  byId('latest').hidden = true;
  byId('chatgpt-latest').hidden = true;
}

viewport.addEventListener('scroll', () => {
  const next = viewport.scrollTop;
  if (next < scrollTop && next < 240 && !searchNavigation?.busy) void loadOlderMessages();
  scrollTop = next;
  byId('latest').hidden = nearEnd();
}, { passive: true });
byId('latest').addEventListener('click', scrollToEnd);

function hasDraft() {
  return Boolean(input.value.trim() || attachments.length || references.length);
}

let floatingPet = null;
let paired = false;

function sizeInput() {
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
  const connecting = Boolean(selected && !live && !state?.readOnly);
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
    (live ? (!interrupt && (!draft || state?.canSend === false)) : !draft);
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

function showSheet(title, picker = false, parent) {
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
  if (searchNavigation) { clearSearchJump(); return true; }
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

function openRemote(threadId = selected) {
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
    preferredOffscreen: preference('remote-offscreen') === 'on',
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

  // Session-start banner right above messages: always visible when entering / starting a conversation.
  sessionMcpBanner.hidden = !servers.length && !isKimi;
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
  dismissSheetContent = openShareCardSheet({
    showSheet,
    dark: document.documentElement.dataset.theme === 'dark',
    ...options
  });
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
    sheetAction('image', '生成分享长图', () => {
      const shareRows = currentLoadedRows();
      const seenTurns = new Set(shareRows.map(row => row.turn.id));
      const threadId = selected;
      const base = agentBase();
      showConversationShareCard({
        title: state?.title || threadInfo?.title || 'MORAI 对话分享',
        agentLabel: agentLabel(),
        model: state?.model || '',
        rows: shareRows,
        cursor: historyFeed?.cursor,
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
    })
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

function renderExtraQuickTools(next) {
  const showing = conversationMode === 'codex' && Boolean(selected) && ['live', 'history'].includes(next?.connection);
  if (filesTrigger) filesTrigger.hidden = !showing;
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
  customPets = Array.isArray(list) ? list : [];
  floatingPet.setCustomPets(customPets);
  rememberLocalPet(floatingPet.getSkin());
}

let loadedPetHost;
async function loadCustomPets() {
  try {
    const res = await api('/api/pets');
    loadedPetHost = machine?.id;
    const skin = floatingPet.getSkin();
    const local = window.__moraiAndroid && customPets.find(item => item.id === skin && item.kind === 'live2d');
    customPets = Array.isArray(res?.pets) ? res.pets : [];
    if (local && !customPets.some(item => item.id === skin)) customPets.unshift(local);
    rememberLocalPet(skin);
    floatingPet.setCustomPets(customPets);
  } catch {}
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

function openPetBehaviorPanel() {
  openPetBehaviorSheet({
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

function openLive2dPanel(pet, initialTab = 'expr') {
  const latest = customPets.find(p => p.id === pet?.id) || pet;
  if (!latest || latest.kind !== 'live2d') return;
  openLive2dControlSheet({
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
  if (window.__moraiAndroid && loadedPetHost !== machine?.id) {
    const generation = hostGeneration;
    await loadCustomPets();
    if (generation !== hostGeneration) return;
  }
  openPetStudioSheet({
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

async function openCapabilities() {
  const content = showSheet(`${agentLabel()} 连接能力`);
  const status = element('p', '正在读取当前连接…', 'subtext');
  content.append(status);
  try {
    const { mode, operations, remoteControl } = await api(agentBase() + '/capabilities');
    if (!sheet.open || !status.isConnected) return;
    status.textContent = '当前连接方式 · ' + mode;
    const list = element('dl', '', 'connection-capabilities');
    for (const [feature, detail] of operations) list.append(element('dt', feature), element('dd', detail));
    content.append(list);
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

function pickerMenu(title, glyph, label, value, back, { pinAction, deleteAction, rename, handoff, subagents, copy } = {}) {
  const content = showSheet(title, false, back);
  const feedback = element('p', '', 'subtext');
  if (rename) content.append(sheetAction('edit', '重命名', rename));
  if (subagents) content.append(sheetAction('sparkles', '查看子代理', subagents));
  if (handoff) content.append(sheetAction('handoff', '交给另一个助手', handoff));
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
      const wasSelected = row.id === selected;
      await api(agentBase() + '/threads/' + row.id + '/delete', {});
      drafts.delete(draftKey(row.id));
      acknowledged.delete(draftKey(row.id));
      dismissedSuggestions.delete(draftKey(row.id));
      if (wasSelected && selected === row.id) {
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
      const desktopId = await loadThreads({ includeDesktopSelection: wasSelected });
      if (wasSelected && !selected) {
        const target = defaultConversationId(threads, desktopId, rememberedConversation(lastThreadKey()));
        if (target) select(target);
        else {
          showEmptyThreads();
          if (configPage.hidden && conversationMode === 'codex') syncChatPath();
        }
      }
      sidebarBrowser?.update();
      back();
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
    pickerMenu(row.title, 'link', '复制会话链接', location.origin + (activeAgent === 'codex' ? '/?thread=' : '/?agent=' + activeAgent + '&thread=') + row.id, back, {
      rename: desktopOnly ? undefined : () => renameThreadFromList(row, back, openOptions),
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

function buildSheetModeSwitch() {
  const wrap = element('div', '', 'mode-switch sheet-mode-switch');
  wrap.setAttribute('role', 'group');
  wrap.setAttribute('aria-label', '会话模式');
  const isChatgpt = conversationMode === 'chatgpt';
  const agentBtn = element('button', agentLabel());
  agentBtn.type = 'button';
  agentBtn.setAttribute('aria-pressed', String(!isChatgpt));
  agentBtn.addEventListener('click', () => {
    if (conversationMode !== 'codex') changeMode('codex');
    else openThreads();
  });
  const chatBtn = element('button', '对话');
  chatBtn.type = 'button';
  chatBtn.setAttribute('aria-label', 'ChatGPT 对话');
  chatBtn.setAttribute('aria-pressed', String(isChatgpt));
  chatBtn.addEventListener('click', () => {
    if (conversationMode !== 'chatgpt') changeMode('chatgpt');
    else chatgpt.openPicker();
  });
  wrap.append(agentBtn, chatBtn);
  return wrap;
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
  const contentTargets = new Map();
  const showThread = row => {
    const found = contentTargets.get(row.id);
    const target = found?.base === agentBase() ? found : undefined;
    clearSearchJump();
    rememberResult(row.id, row.resultAt);
    if (!inSidebar) sheet.close();
    if (row.id !== selected || !historyFeed || (!target && state?.connection !== 'live')) select(row.id);
    else sidebarBrowser?.update();
    if (target && historyFeed?.id === row.id) {
      historyFeed.search = { ...target, controller: new AbortController() };
      locateSearchHit(historyFeed);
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
  const utilityContainer = inSidebar ? element('div', '', 'sidebar-footer') : actions;
  utilityContainer.append(sheetAction('settings', '连接能力', () => void openCapabilities()));
  if (agentCapabilities().remoteControl) {
    utilityContainer.append(sheetAction('computer', '远程画面', () => openRemote()));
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
  let fullTextSeq = 0;

  async function runFullTextSearch(rawQuery, reqId) {
    const q = rawQuery.trim();
    const base = agentBase();
    fullTextBox.hidden = false;
    fullTextBox.replaceChildren(element('p', `正在全文搜索「${q}」…`, 'subtext'));
    try {
      const trState = getTranslationState();
      const params = new URLSearchParams({ q });
      if (trState.enabled) {
        params.set('translate', '1');
        params.set('lang', getTargetLang());
      }
      const data = await api(base + '/search?' + params);
      if (reqId !== fullTextSeq || base !== agentBase()) return;
      const lowerQ = q.toLowerCase();
      const locallyShownIds = new Set(
        threads
          .filter(row => [
            getSearchableText(row.title, 'title'),
            getSearchableText(row.preview, 'title'),
            getSearchableText(row.workspace, 'workspace')
          ].join(' ').toLowerCase().includes(lowerQ))
          .map(row => row.id)
      );
      for (const hit of data.matches || []) {
        const content = hit.contentMatch ?? (hit.matchedIn === 'content' ? hit : undefined);
        if (!content?.snippet) continue;
        const excerpt = content.snippet.replace(/^…|…$/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (excerpt) contentTargets.set(hit.id, {
          base, excerpt, time: content.matchTime,
          needles: [content.matchText, q, ...(data.extraQueries ?? [])].filter(Boolean).map(word => word.toLowerCase())
        });
      }
      const hits = (data.matches || []).filter(m =>
        contentTargets.has(m.id) || (m.matchedByTranslation && !locallyShownIds.has(m.id))
      );
      fullTextBox.replaceChildren();
      if (!hits.length) {
        fullTextBox.hidden = true;
        return;
      }
      fullTextBox.append(element('h2', `聊天全文匹配（${hits.length}）`, 'sidebar-section-label'));
      for (const hit of hits) {
        const btn = element('button', '', 'fulltext-hit');
        btn.type = 'button';
        const rawTitle = hit.title || '未命名会话';
        const titleEl = element('strong', rawTitle);
        bindInlineTranslation(titleEl, rawTitle, 'titles', 'title');
        const snippet = hit.contentMatch?.snippet || hit.snippet || '';
        const snippetEl = element('small', snippet);
        if (snippet) bindInlineTranslation(snippetEl, snippet, 'replies', 'plain');
        btn.append(titleEl, snippetEl);
        btn.addEventListener('click', () => {
          if (reqId !== fullTextSeq || base !== agentBase()) return;
          const existing = threads.find(t => t.id === hit.id);
          showThread(existing || { id: hit.id, title: hit.title, resultAt: hit.updatedAt || 0 });
        });
        fullTextBox.append(btn);
      }
    } catch {
      if (reqId === fullTextSeq) fullTextBox.hidden = true;
    }
  }

  query.addEventListener('input', () => {
    contentTargets.clear();
    list.scrollTop = 0;
    filter();
    clearTimeout(fullTextTimer);
    const reqId = ++fullTextSeq;
    const val = query.value;
    if (!val.trim() || val.trim().length < 2) {
      fullTextBox.hidden = true;
      fullTextBox.replaceChildren();
    } else {
      fullTextBox.hidden = true;
      fullTextTimer = setTimeout(() => void runFullTextSearch(val, reqId), 350);
    }
  });
  let signature;
  function update() {
    const workspace = currentWorkspace();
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
    if (actions.childElementCount) tools.append(actions);
    tools.append(field, tabs, listError);
    content.append(tools, fullTextBox, list);
    if (utilityContainer.childElementCount) content.append(utilityContainer);
  } else content.append(buildSheetModeSwitch(), actions, tabs, field, fullTextBox, list, listError);
  update();
  if (Date.now() - threadsReadAt > 5000) void refreshThreads();
  const refreshTimer = setInterval(() => {
    if (inSidebar) {
      if (!sidebar.hidden && conversationMode === 'codex' && !sheet.open && !document.hidden) void refreshThreads();
    } else if (!list.isConnected || !sheet.open) clearInterval(refreshTimer);
    else if (!document.hidden) void refreshThreads();
  }, 4000);
  return {
    update,
    refreshView() {
      filter();
    },
    revealWorkspace(id) {
      query.value = '';
      openGroups.add(id);
      changeGroup('workspace');
      list.querySelector(`[data-nav-key="${CSS.escape('workspace-' + id)}"]`)?.scrollIntoView({ block: 'nearest' });
    }
  };
}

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
window.addEventListener('resize', () => {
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
  const options = [{ id: '', name: '默认目录', path: '使用 MORAI 启动目录' }, ...workspaces];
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
      directory = result;
      address.textContent = result.path ?? '这台电脑';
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
    try {
      const result = await api(agentBase() + (project ? '/workspaces' : '/threads'), body);
      await loadThreads();
      if (!form.isConnected || !sheet.open) return;
      if (project) {
        if (fromSidebar && !sidebar.hidden) {
          sheet.close();
          sidebarBrowser.revealWorkspace(result.workspaceId);
        } else {
          savePreference('thread-tab', 'workspace');
          openThreads(result.workspaceId);
        }
      } else {
        sheet.close();
        select(result.threadId);
        if (result.defaultsWarning) showFeedback('会话已创建。' + result.defaultsWarning, true);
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
const configuration = installConfiguration(api, {
  getMachineId: voiceMachineId,
  getDefaultKey: activeDefaultKey,
  updateReady: () => paired,
  updateIdle: () => paired && !document.hidden && !document.querySelector('dialog[open]') &&
    !state?.active && !posting && !voice.localActive && !copyTasks.activeCount() && !input.value &&
    !attachments.length && !references.length && !preparingAttachments.size &&
    !queuedSendRows.some(row => ['queued', 'sending', 'uncertain'].includes(row.status)) &&
    ![...drafts.values()].some(draft => draft.text || draft.attachments?.length || draft.references?.length) &&
    !document.activeElement?.matches('input,textarea,[contenteditable=true]'),
  useVoice3: () => machine?.capabilities?.voice3 === true,
  readRoute: () => machine?.capabilities?.voiceRoute,
  readPhone: () => phoneSpeech?.mode || (useDictation() ? 'system' : 'host'),
  refreshPhone: route => phoneSpeech?.refreshHost?.(route),
  flushPreferences: flushUiPreferencesToHost,
  onTransferApplied() {
    void refreshClients().then(() => updateVoiceButton());
    void syncUiPreferencesFromHost();
  },
  transferDestinations() {
    const relay = window.__moraiRelay;
    const activeHost = relay?.getStatus?.().hostId;
    return [
      ...machines.savedMachines().filter(entry => entry.origin !== location.origin && (!machine?.id || entry.id !== machine.id))
        .map(entry => ({ id: entry.origin, label: entry.name + '（直连）', origin: entry.origin })),
      ...(relay?.savedMachines?.() ?? []).filter(entry => entry.hostId !== activeHost)
        .map(entry => ({ id: entry.hostId, label: (entry.machineName || 'MORAI') + '（公网中继）',
          apply: (profile, options) => relay.applyConfiguration(entry.hostId, profile, options) }))
    ];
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
      agentQuotas.delete(showId);
      if (activeAgent === showId) void refreshQuota();
    }
    reconcileClients();
  }
});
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

const chatgpt = installChatgpt({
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
  lastChatId: () => rememberedConversation('last-chatgpt'),
  rememberChat: id => rememberConversation('last-chatgpt', id),
  onTitle: updateSession,
  canImport: () => Boolean(selected),
  importLabel: () => '带入 ' + agentLabel(),
  importIntoCodex: chat => {
    if (posting || preparingAttachments.has(selected)) throw new Error('请等待当前会话的附件或消息处理完成。');
    addChatgptAttachment(chat);
    changeMode('codex');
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
  onHandoff: openThreadHandoff,
  onRename: openRenameConversation,
  onConversationHandoff: ({ threadId, title, model, rows }) => openConversationHandoff({
    threadId, title, sourceAgent: 'chatgpt',
    text: buildThreadMarkdown({ title, model, agentLabel: 'ChatGPT', rows })
  })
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
    ? params.get('mode') === 'chatgpt' && params.get('chat')?.toLowerCase() === chatgpt.id
    : params.get('mode') !== 'chatgpt' && (params.get('agent') || 'codex').toLowerCase() === activeAgent &&
      params.get('thread') === selected);
  // A refresh follows the desktop again for URLs that the app wrote itself.
  history.replaceState({ moraiDefaultSelection: history.state?.moraiDefaultSelection || !sameChat }, '', path);
}

function syncModeButtons() {
  byId('choose-clients').hidden = !paired || Boolean(activeAgent);
  byId('manage-clients').hidden = !paired;
  refreshDownloads?.();
  copyTasks?.refresh?.();
  const isChatgpt = conversationMode === 'chatgpt';
  const modeSwitchEl = byId('mode-switch');
  if (modeSwitchEl) modeSwitchEl.hidden = threadTrigger.disabled;
  const modeAgentBtn = byId('mode-codex');
  modeAgentBtn.textContent = agentLabel();
  modeAgentBtn.setAttribute('aria-pressed', String(!isChatgpt));
  byId('mode-chatgpt').setAttribute('aria-pressed', String(isChatgpt));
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
  byId('desktop-connections').hidden = !recoveryClients().length;
  const agents = visibleClients();
  const clientGroups = new Map();
  for (const entry of agents) {
    const clientKey = entry.client || entry.id;
    if (!clientGroups.has(clientKey)) clientGroups.set(clientKey, []);
    clientGroups.get(clientKey).push(entry);
  }
  const hasMultipleForAny = [...clientGroups.values()].some(items => items.length > 1);
  const clientHeadings = { codex: 'Codex', antigravity: 'Antigravity', kimi: 'Kimi Code' };
  const nodes = [];
  for (const [clientKey, entries] of clientGroups) {
    if (hasMultipleForAny && entries.length > 1) {
      nodes.push(element('div', clientHeadings[clientKey] || clientKey, 'settings-client-group-title'));
    }
    for (const entry of entries) {
      const btn = element('button', '', 'settings-client-item');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitemradio');
      const isCurrent = conversationMode === 'codex' && activeAgent === entry.id;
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
      copy.append(element('small', subParts.join(' · ')));
      btn.append(copy);
      const miniQuota = buildMiniQuotaRings(display);
      if (miniQuota) btn.append(miniQuota);
      if (isCurrent) btn.append(icon('check'));
      btn.addEventListener('click', () => {
        closeSettingsMenu();
        void switchAgent(entry.id);
      });
      nodes.push(btn);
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
  machine = next;
  reconcileClients();
}

function reconcileClients() {
  const entries = visibleClients();
  if (!canOpenClient(activeAgent)) {
    if (entries.length) void switchAgent(entries[0].id);
    else if (activeAgent) {
      resetSession('');
      showEmptyThreads();
      changeMode(conversationMode);
      if (configPage.hidden) syncChatPath();
    }
  }
  syncModeButtons();
}

function showClientPicker() {
  if (!paired || !machine?.id) return;
  closeSettingsMenu();
  const content = showSheet('管理客户端');
  const generation = hostGeneration;
  const key = clientListKey();
  const chosen = new Set(visibleClients().map(entry => entry.id));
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
      const subtitle = [entry.accountLabel, ['workbuddy', 'doubao'].includes(client) && '内测'].filter(Boolean).join(' · ');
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
      row.append(box, element('span', label), element('span', subtitle, 'subtext'));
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
    activityAgent = undefined;
    clientLists.set(key, new Set(ids));
    try { localStorage.setItem(key, JSON.stringify(ids)); } catch { showFeedback('本次选择仅在当前页面有效。'); }
    sheet.close();
    reconcileClients();
  });
  actions.append(count, refresh, save);
  content.append(intro, filter, rows, status, actions);
  renderOptions();
  void discover();
}
byId('manage-clients').addEventListener('click', showClientPicker);
byId('choose-clients').addEventListener('click', showClientPicker);

function resetSession(nextAgent) {
  if (activityAgent !== nextAgent) activityAgent = undefined;
  if (selected) drafts.set(draftKey(selected), { text: input.value, attachments, references });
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

async function switchAgent(nextAgent, requestedThread, missingMessage) {
  if (!canOpenClient(nextAgent)) return showClientPicker();
  if (nextAgent === activeAgent && conversationMode === 'codex' && !requestedThread) return;
  const switched = nextAgent !== activeAgent;
  if (switched) resetSession(nextAgent);
  changeMode('codex');
  if (!switched && !requestedThread && selected) return;
  if (!switched && requestedThread && Date.now() - threadsReadAt < 4000 && threads.some(row => row.id === requestedThread)) {
    if (selected !== requestedThread) select(requestedThread);
    else if (state) render(state);
    return;
  }
  notice.hidden = false;
  notice.textContent = `正在加载 ${agentLabel()} 会话…`;
  try {
    const desktopId = await loadThreads({ includeDesktopSelection: !requestedThread });
    if (activeAgent !== nextAgent || conversationMode !== 'codex') return;
    void refreshQuota();
    const target = requestedThread ? threads.find(row => row.id === requestedThread)?.id
      : selected || defaultConversationId(threads, desktopId, rememberedConversation(lastThreadKey()));
    if (target) {
      if (target !== selected) select(target);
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

function changeMode(mode, chatId) {
  const isChatgpt = mode === 'chatgpt';
  const returnToDesktopCodex = !isChatgpt && activeAgent === 'codex' && conversationMode === 'chatgpt' &&
    !threadTrigger.disabled && machine?.capabilities?.remoteControl;
  if (mode !== conversationMode) {
    clearSearchJump();
    if (sheet.open) sheet.close();
    referenceSuggestions.close();
    if (isChatgpt) {
      resetActivation();
      voice.cancel();
    }
    resetFeedback();
  }
  conversationMode = mode;
  byId('mode-switch').hidden = threadTrigger.disabled;
  syncModeButtons();
  threadTrigger.hidden = isChatgpt;
  byId('transcript').hidden = isChatgpt;
  byId('sidebar-content').hidden = isChatgpt;
  byId('chatgpt-sidebar-content').hidden = !isChatgpt;
  byId('chatgpt-trigger').hidden = !isChatgpt;
  dock.hidden = isChatgpt || !selected || threadTrigger.disabled;
  if (chatId !== undefined) chatgpt.select(chatId);
  chatgpt.show(isChatgpt && configPage.hidden);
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

byId('mode-codex').addEventListener('click', () => {
  if (conversationMode !== 'codex') changeMode('codex');
  if (!activeAgent) showClientPicker();
});
byId('mode-chatgpt').addEventListener('click', () => { if (conversationMode !== 'chatgpt') changeMode('chatgpt'); });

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
  if (globalThis.moraiPetSounds) {
    closeSettingsMenu();
    globalThis.moraiPetSounds.postMessage(JSON.stringify({ action: 'settings' }));
    return;
  }
  closeSettingsMenu();
  const content = showSheet('自定义提示音');
  content.append(element('p', '默认使用浏览器通知声，前台和试听时使用对应事件的电子音。可导入最长 15 秒、最大 512 KB 的本机音频。', 'subtext'));
  for (const [kind, title] of [['complete', '任务完成'], ['approval', '需要审批或回答'], ['error', '执行出错']]) {
    const field = choiceField(title);
    const note = element('p', '', 'subtext');
    const refresh = () => {
      const choice = notificationSound(kind);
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
    async function save(mode, file) {
      try {
        await saveNotificationSound(kind, mode, file);
        note.textContent = '已保存';
        playNotificationTone(kind);
      } catch (error) { note.textContent = error.message; }
      refresh();
    }
    field.control.onchange = () => void save(field.control.value);
    const picker = element('input');
    picker.type = 'file';
    picker.accept = 'audio/*';
    picker.hidden = true;
    picker.onchange = () => { if (picker.files[0]) void save('file', picker.files[0]); picker.value = ''; };
    const choose = element('button', '选择音频', 'action-button');
    choose.onclick = () => picker.click();
    const preview = element('button', '试听', 'action-button');
    preview.onclick = () => playNotificationTone(kind);
    content.append(field.row, picker, choose, preview, note);
  }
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
  const content = showSheet('桌面端接入');
  content.append(element('p', '选择要连接的应用。其他应用和 MORAI 服务会保持运行。', 'subtext'));
  for (const id of recoveryClients()) {
    content.append(sheetAction('computer', agentLabel(id), () => void recoverDesktop(id)));
  }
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
      const desktop = await loadThreads({ includeDesktopSelection: true });
      if (generation !== hostGeneration || id !== activeAgent || selected !== previous) return;
      if (selected && threads.some(t => t.id === selected)) {
        resetActivation();
        openThreadStream(selected);
        updateActivation();
      } else if (threads.length) select(threads.find(t => t.id === desktop)?.id || threads[0].id);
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
byId('composer-cdp').addEventListener('click', () => void recoverDesktop(activeAgent));

byId('composer-reconnect')?.addEventListener('click', () => {
  if (!selected) return;
  if (state?.desktopPrompt) return showDesktopPrompt(selected);
  resetActivation();
  if (state?.activation === 'available') {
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
byId('config-copy-thread').addEventListener('click', async () => {
  try {
    await copyText(location.origin + chatPath());
    byId('config-thread-status').textContent = '已复制会话链接。';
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

function openQuotaSheet() {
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
    if (Array.isArray(data?.pool)) {
      status.textContent = quotaNotice(data);
      for (const member of data.pool) {
        const card = element('section', '', 'quota-detail-group');
        const head = element('div', '', 'quota-detail-head');
        head.append(element('strong', member.label));
        if (member.id === state?.pool?.id) {
          card.dataset.active = 'true';
          head.append(element('span', '当前会话', 'quota-detail-badge'));
        }
        const message = member.blockedUntil > Date.now() ? '额度用完，' + new Date(member.blockedUntil).toLocaleString() + ' 后重试'
          : !member.available ? '请重新登录' : Number.isFinite(member.percent) ? '剩余 ' + member.percent + '% ' + formatQuotaReset(member)
          : '尚未获取额度';
        card.append(head);
        if (member.available && member.windows?.length) {
          if (member.stale) head.append(element('small', '缓存', 'subtext'));
          appendWindows(card, member.windows);
        } else {
          card.append(element('small', message + (member.available && member.stale ? '（缓存）' : ''), 'subtext'));
        }
        body.append(card);
      }
      body.append(sheetAction('shield', '管理聚合账号', () => {
        sheet.close();
        openFullConfiguration('#config-accounts');
      }));
      return;
    }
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

function showDesktopPrompt(target, operation, defaultPatch) {
  const content = showSheet('Codex 等待确认');
  const card = element('div', '');
  content.append(card);
  const generation = hostGeneration;
  const active = () => generation === hostGeneration && selected === target && activeAgent === 'codex' &&
    sheet.open && card.isConnected;
  const query = '?threadId=' + encodeURIComponent(target);
  const remote = () => sheetAction('computer', '打开远程画面', () => openRemote(target));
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
        card.replaceChildren(element('p', '无法确认原弹窗，请在远程画面或电脑上检查。'), remote(),
          sheetAction('refresh', '重新检查', check));
        return;
      }
      if (prompt.done) {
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
      const key = JSON.stringify(prompt);
      if (key === previous) return;
      previous = key;
      card.replaceChildren(element('p', prompt.checking ? '正在核对桌面设置…' : prompt.title));
      if (prompt.body) card.append(element('p', prompt.body, 'subtext'));
      if (prompt.expired) card.append(element('p', '本次点击授权已过期，请在远程画面或电脑上处理。'));
      for (const choice of prompt.buttons) {
        const button = element('button', /^(关闭|关闭对话框|close|close dialog)$/i.test(choice.label)
          ? '关闭桌面弹窗' : choice.label, 'action-button');
        button.type = 'button';
        button.addEventListener('click', async () => {
          if (busy || !active()) return;
          clearTimeout(timer);
          busy = true;
          previous = undefined;
          card.replaceChildren(element('p', '正在核对桌面设置…'));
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
    if (kimiYolo) card.append(element('p', '已开启 YOLO。MORAI 未能自动处理这次工具审批，请手动确认。', 'subtext'));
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
          await api(agentBase() + '/threads/' + target + '/approval', { id: request.id, decision });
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

function resetActivation({ cancel = true } = {}) {
  clearTimeout(activation.timer);
  if (cancel) activation.controller?.abort();
  activation = {};
}

function showActivationMessage(text, pending) {
  notice.textContent = text;
  if (state?.cdp && !byId('composer-connection').hidden && !state.desktopPrompt && !state.cdpUnavailable) {
    byId('composer-connection-text').textContent = text;
    byId('composer-reconnect').hidden = pending;
  }
}

function updateActivation() {
  if (state?.desktopPrompt || state?.cdpUnavailable) return;
  if (!selected || conversationMode !== 'codex' || !configPage.hidden || desktopModeSync || chatgpt.importing ||
      state?.connection === 'live') return;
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
  try {
    await api(agentBase() + '/threads/' + target + '/activate', options, { signal: attempt.controller?.signal });
    attempt.error = '';
    delay = delay === undefined ? undefined : Math.max(isCdp ? 3000 : 15000, delay);
  } catch (error) {
    attempt.error = error.message;
    if ([400, 401, 403, 404].includes(error.status) ||
        ['THREAD_OPEN_UNCONFIRMED', 'THREAD_NOT_VISIBLE', 'THREAD_WINDOW_AMBIGUOUS'].includes(error.code)) delay = undefined;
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
  state = next;
  if (memberChanged && lastQuotaResult?.agent === activeAgent) renderQuotaIndicator(lastQuotaResult.data);
  if (poolChanged && !next.pool.switching) {
    showFeedback(next.pool.notice, false);
    void refreshQuota();
  }
  const live = next.connection === 'live';
  if (wasLive && !live) resetFeedback();
  if (live && !activation.connected) {
    resetActivation({ cancel: false });
    activation.connected = true;
  }
  if (live) {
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
    const showConn = showingCodex && Boolean(selected) && !live && !next.readOnly && !refreshing;
    connBanner.hidden = !showConn;
    if (showConn) {
      const text = stateError || (activation.pending ? `正在连接 ${agentLabel()} 会话…` :
        history ? `已显示历史记录，正在连接 ${agentLabel()}…` : `正在连接 ${agentLabel()}…`);
      byId('composer-connection-text').textContent = text;
      const canRecover = next.cdpUnavailable && !next.desktopPrompt && recoveryClients().includes(activeAgent);
      byId('composer-cdp').hidden = !canRecover;
      const retryBtn = byId('composer-reconnect');
      if (retryBtn) {
        retryBtn.hidden = canRecover || !next.desktopPrompt && Boolean(activation.pending);
        retryBtn.textContent = next.desktopPrompt ? '处理弹窗' : '重试';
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
  if (showingCodex && desktopModeSync) {
    notice.hidden = false;
    notice.textContent = '正在切回桌面 Codex…';
  }
  updateActivation();
  if (readable) drawHistory(next, { allowAutoSpeak: true });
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
  const cwd = selected ? readItem.workspace(selected).cwd : undefined;
  const remember = path => {
    if (host && path) recentFolderPaths.set(host, [path, ...recent.filter(other => other !== path)].slice(0, 5));
    return path;
  };
  let matches;
  if (folder.pickPath) {
    matches = [...new Set([cwd, ...recent].filter(Boolean))].map(path => ({ path }));
  } else {
    const named = path => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() === folder.name;
    const known = [...new Set([cwd, ...recent, ...workspaces.map(item => item.path)].filter(Boolean))];
    const namedRoots = known.filter(named);
    const roots = [...new Set([cwd, ...namedRoots, ...known].filter(Boolean))].slice(0, 16);
    let local = false;
    try {
      const result = await api('/api/workspaces/folder-match', {
        name: folder.name, modified: folder.modified, hint: folder.hint, roots
      }, { signal: AbortSignal.timeout?.(4000) });
      matches = result.matches || [];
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
  content.append(element('p', '每条消息最多 10 个附件，合计 40 MB。单张图片最多 12 MB，其他文件每个最多 20 MB。', 'subtext'));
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
  if (entries.reduce((bytes, entry) => bytes + entry.file.size, file.size) > maxAttachmentBytes) throw new Error('附件合计最多 40 MB。');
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

function select(id) {
  if (selected === id && voice.localActive) {
    if (state?.connection !== 'live' || stream?.readyState === EventSource.CLOSED) openThreadStream(id);
    return;
  }
  rememberThreadPreview();
  referenceSuggestions.close();
  resetActivation();
  voice.cancel();
  clearTimeout(streamRetry);
  streamFailures = 0;
  if (selected) drafts.set(draftKey(selected), { text: input.value, attachments, references });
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

function openThreadStream(id, refreshSignal) {
  clearTimeout(streamRetry);
  stream?.close();
  streamActivity = Date.now();
  const streamAgent = activeAgent;
  const source = new EventSource(agentBase(streamAgent) + '/threads/' + id + '/stream');
  stream = source;
  source.addEventListener('heartbeat', () => { if (stream === source) streamActivity = Date.now(); });
  source.addEventListener('state', event => {
    if (stream !== source) return;
    streamFailures = 0;
    streamActivity = Date.now();
    const next = JSON.parse(event.data);
    if (next.reconnecting && !next.items && state?.items?.length) {
      render({ ...state, ...next, connection: 'history', managed: false, active: false, approvals: [], questions: [] });
    } else render(next, { keepPosition: refreshSignal && !refreshSignal.aborted });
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
  const desktopId = await loadThreads({ includeDesktopSelection: !id, signal });
  if (!current() || revision !== pinRevision) return;
  void refreshQuota(true);
  if (!id) {
    const target = defaultConversationId(threads, desktopId, rememberedConversation(lastThreadKey()));
    if (target) select(target);
    else showEmptyThreads();
    return;
  }
  if (!threads.some(row => row.id === id)) throw new Error('会话已不在列表中');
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

function wakeThreadStream() {
  if (document.hidden || !selected || !stream) return;
  const age = Date.now() - streamActivity;
  if (stream.readyState === EventSource.CLOSED || age > 35_000 ||
      (stream.readyState === EventSource.CONNECTING && age > 1500)) {
    openThreadStream(selected);
  }
}

window.addEventListener('online', () => {
  void refreshClients();
  if (state?.connection !== 'live') resetActivation();
  wakeThreadStream();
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
  if (next === 'connected' && relayReconnecting && stream?.readyState === EventSource.CLOSED) {
    wakeThreadStream();
  }
  relayReconnecting = next === 'connecting' || next === 'reconnecting';
});
document.addEventListener('visibilitychange', () => void refreshClients());
setInterval(async () => {
  if (!paired || document.hidden || !machine?.capabilities?.primary || voice.localActive) return;
  await refreshClients();
  updateVoiceButton();
  if (machine?.capabilities?.primary?.scopes?.includes('preferences')) void syncUiPreferencesFromHost();
}, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) sendQueue.wake(); });
setInterval(() => {
  if (stream?.readyState === EventSource.OPEN) wakeThreadStream();
}, 15_000);

function requirePairing(message) {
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

async function loadThreads({ includeDesktopSelection = false, signal } = {}) {
  const agent = activeAgent;
  if (!agent) return;
  const revision = pinRevision;
  const result = await api(agentBase(agent) + '/threads' + (includeDesktopSelection ? '?selection=1' : ''), undefined, { signal });
  if (signal?.aborted || agent !== activeAgent || revision !== pinRevision) return;
  applyThreadList(result);
  return result.desktopThreadId;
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
  threads = reconcileThreadPins(result.threads, pinChange);
  workspaces = result.workspaces;
  for (const row of threads) {
    if (row.resultAt <= (acknowledged.get(draftKey(row.id)) ?? 0)) row.unread = false;
  }
  readVisibleResult();
  threadsReadAt = Date.now();
  if (!sidebar.hidden) sidebarBrowser?.update();
}

input.addEventListener('input', () => {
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
  if (send.disabled) return;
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
      const baseUserCount = historyFeed?.id === target ? (historyFeed.serverUserCount ?? 0) : 0;
      const baseUserIds = historyFeed?.id === target ? (historyFeed.serverUserIds ?? []) : [];
      if (text.length > input.maxLength) throw new Error('消息过长，请分开发送。');
      if (source.length > maxAttachments) throw new Error('每条消息最多 10 个附件。');
      if (source.reduce((sum, entry) => sum + entry.file.size, 0) > maxAttachmentBytes) throw new Error('附件合计最多 40 MB。');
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
          baseUserCount, baseUserIds, delivery, referenceDetails: selectedReferences
        });
      } catch (error) {
        if (tracker?.pendingPrompt === pending) tracker.pendingPrompt = undefined;
        throw error;
      }
      for (const entry of source) if (entry.preview) URL.revokeObjectURL(entry.preview);
      if (selected === target) {
        if (input.value === raw) input.value = '';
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
        ? '当前连接无法引导，将优先排队' : '消息已发送';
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

function applySyncedUiPreferences() {
  syncPreferences();

  const nextPagePercent = pageScaleControl.disabled ? pageScaleControl.valueAsNumber :
    displayPercent('page-scale', defaultPagePercent, pageZoomBaseline);
  const nextTextPercent = textScaleControl.disabled ? textScaleControl.valueAsNumber : displayPercent('text-scale', 100);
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

  updateSession();
  void refreshQuota();
  if (!byId('settings-menu')?.hidden) renderSettingsMenu();
  else if (!configPage.hidden) syncQuickControls();
}

async function syncUiPreferencesFromHost({ seedIfEmpty = false } = {}) {
  if (!paired || !uiPrefEndpointSupported) return;
  try {
    const query = new URLSearchParams({ bucket: uiPrefsBucket });
    if (lastSyncedUiPrefsAt) query.set('since', lastSyncedUiPrefsAt);
    const res = await api('/api/ui-preferences?' + query);
    if (!res || typeof res !== 'object' || res.unchanged) return;
    const remoteShared = res.shared && typeof res.shared === 'object' ? res.shared : {};
    const remoteBucket = res.bucketValues && typeof res.bucketValues === 'object' ? res.bucketValues : {};

    // First device ever connecting to a fresh host: seed host with existing local browser prefs.
    if (!res.updatedAt && seedIfEmpty) {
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

    if (res.updatedAt && res.updatedAt === lastSyncedUiPrefsAt) return;
    lastSyncedUiPrefsAt = res.updatedAt || null;

    applyingRemoteUiPrefs = true;
    try {
      for (const [k, v] of Object.entries(remoteShared)) {
        if (!SHARED_UI_PREF_KEYS.has(k) || isSettingLocked(k) || typeof v !== 'string') continue;
        try { localStorage.setItem('morai:' + k, v); } catch {}
      }
      for (const prevKey of lastKnownSharedKeys) {
        if (!SHARED_UI_PREF_KEYS.has(prevKey) || isSettingLocked(prevKey)) continue;
        if (!Object.prototype.hasOwnProperty.call(remoteShared, prevKey)) {
          try { localStorage.removeItem('morai:' + prevKey); } catch {}
        }
      }
      for (const [k, v] of Object.entries(remoteBucket)) {
        if (!BUCKET_UI_PREF_KEYS.has(k) || isSettingLocked(k) || typeof v !== 'string') continue;
        try { localStorage.setItem('morai:' + k, v); } catch {}
      }
      for (const prevKey of lastKnownBucketKeys) {
        if (isSettingLocked(prevKey)) continue;
        if (!Object.prototype.hasOwnProperty.call(remoteBucket, prevKey)) {
          try { localStorage.removeItem('morai:' + prevKey); } catch {}
        }
      }
      lastKnownSharedKeys = new Set(Object.keys(remoteShared));
      lastKnownBucketKeys = new Set(Object.keys(remoteBucket));
      applySyncedUiPreferences();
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
  if (machine && paired && previousId) cachedHosts.set(previousId, { machine, threads, workspaces, activeAgent });
  paired = false;
  threadTrigger.disabled = true;
  clearInterval(quotaRefreshTimer);
  clearTimeout(uiPrefSyncTimer);
  pendingSharedPatch = {};
  pendingBucketPatch = {};
  lastKnownSharedKeys.clear();
  lastKnownBucketKeys.clear();
  lastSyncedUiPrefsAt = null;
  uiPrefEndpointSupported = true;
  agentQuotas.clear();
  allQuotasRefresh++;
  queuedSendRows = [];
  const cached = cachedHosts.get(hostId);
  resetSession(cached?.activeAgent ?? 'codex');
  loadedPetHost = undefined;
  customPets = customPets.filter(pet => pet.id === floatingPet.getSkin() && pet.kind === 'live2d');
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
  const params = new URLSearchParams(location.search);
  const requestedAgent = params.get('agent');
  const inChatgpt = params.get('mode') === 'chatgpt';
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
    known && chosenClients(known).has('codex');
  const initial = directCodex ? await api('/api/threads?selection=1&forMachine=' + encodeURIComponent(known)).catch(error => {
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
  if (host?.id) conversationActivity.start(host);
  let desktopId;
  if (host?.id && Array.isArray(host.agents)) {
    machine = host;
    machines.remember(machine);
    const entries = visibleClients();
    if (fromActivity && !inChatgpt && params.has('thread') && agentInfo(requested)) activityAgent = requested;
    const next = canOpenClient(requested) ? requested : entries[0]?.id || '';
    if (next !== activeAgent) resetSession(next);
  } else if (/^[a-z][a-z0-9_-]{1,31}$/i.test(requested)) activeAgent = requested;
  if (initial?.threads && initial.machine?.id === known && activeAgent === 'codex') {
    applyThreadList(initial);
    desktopId = initial.desktopThreadId;
  } else if (activeAgent) {
    desktopId = await loadThreads({ includeDesktopSelection: true });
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
  sendQueue.wake();
  if (inChatgpt) changeMode('chatgpt', explicitLink ? params.get('chat') || undefined : undefined);
  const target = fromActivity && !inChatgpt
    ? activeAgent === requested && threads.find(row => row.id === params.get('thread'))?.id
    : activeAgent && defaultConversationId(threads, explicitLink && activeAgent === requested ? params.get('thread') : undefined,
      desktopId, rememberedConversation(lastThreadKey()));
  if (target) select(target);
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

const machines = installMachines({ trigger: byId('machine-trigger'), openSheet: showSheet, scan: () => pairing.openScanner() });
byId('pairing-machine-list')?.addEventListener('click', () => byId('machine-trigger').click());
const pairing = installPairing(authenticate, enterApp, link => machines.connect(link), syncThemeColor);
const showHome = location.pathname === '/' && new URLSearchParams(location.search).get('view') === 'home';
const relay = await initRelayTransport({
  autoConnect: !showHome,
  onHostChange: switchAndroidHost,
  hasActiveTransfers: () => copyTasks.activeCount() > 0,
  onTransportReady: restoreLocalPet
});
const hideRelayBadge = byId('morai-relay-hide');
if (hideRelayBadge) lockControls('show-relay-badge', hideRelayBadge);
const homeActivity = window.__moraiAndroid && element('button', '消息中心', 'relay-link-btn');
if (homeActivity) {
  homeActivity.type = 'button';
  homeActivity.setAttribute('aria-haspopup', 'dialog');
  byId('pairing-machine-list')?.after(homeActivity);
}
conversationActivity = installConversationActivity({
  trigger: byId('activity-trigger'), homeTrigger: homeActivity, api, machines, relay,
  currentMachine: () => paired ? machine : undefined, acknowledged, relativeTime,
  notificationsEnabled, setSystemNotifications,
  copyTasks,
  downloadsHub: {
    activeCount: () => getDownloadsSnapshot().activeCount,
    getRows: () => getDownloadsSnapshot().rows,
    renderPanel: container => renderDownloadsPanel(container, { api }),
    onChange: listener => onDownloadChange(listener)
  },
  openPanel(dismiss) {
    const content = showSheet('消息中心');
    dismissSheetContent = dismiss;
    return content;
  },
  jumpLocal(row) {
    sheet.close();
    if (row.agent === 'chatgpt') return changeMode('chatgpt', row.id);
    activityAgent = row.agent;
    void switchAgent(row.agent, row.id, '目标会话暂不可用，请刷新消息中心。');
  },
  report(error) { sheetContent.append(element('p', localizeError(error, '连接失败'), 'subtext')); }
});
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
      if (params.get('mode') === 'chatgpt') changeMode('chatgpt', params.get('chat') || undefined);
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
    !state?.active && !posting && !voice.localActive && !copyTasks.activeCount() && !input.value &&
    !attachments.length && !references.length && !preparingAttachments.size &&
    !queuedSendRows.some(row => ['queued', 'sending', 'uncertain'].includes(row.status)) &&
    ![...drafts.values()].some(draft => draft.text || draft.attachments?.length || draft.references?.length) &&
    ![...document.querySelectorAll('textarea, [contenteditable="true"]')].some(field =>
      field.getClientRects().length && (field.value || field.innerText?.trim()));
  void import('./desktop-refresh.js').then(({ watchDesktopPage }) => watchDesktopPage(desktopAssets, canRefresh, showAppToast));
}
