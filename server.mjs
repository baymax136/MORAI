import QRCode from 'qrcode';
import { spawn } from 'node:child_process';
import { WebSocketServer } from 'ws';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, readdirSync, watchFile } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { answerPayload, pendingQuestions, questionReplyView } from './lib/questions.mjs';
import { appendDesktopMessages, approvalDecision, commandDetail, hasUserMessage, loadedReplyItem, mergeSavedTurns, pendingApprovals, projectTurns, questionGroups, recordedTurnStatuses, threadRunning, threadSettings, transcript } from './lib/transcript.mjs';
import { chatFollowUpContext, followUpContext, generateFollowUps, localFollowUps } from './lib/follow-up.mjs';
import { remainingQuota } from './lib/rate-limits.mjs';
import { highlightAssets } from './lib/highlight-assets.mjs';
import { previewAssets } from './lib/preview-assets.mjs';
import { replyItemPage, toolMedia } from './lib/reply-content.mjs';
import { bridgeConfig, hasLocalIpv6, loadConfig, managementGrant, managementSession, writeConfig } from './lib/bridge-config.mjs';
import { webAccess, longSession, matchesCode, pairingLink, sessionCookie } from './lib/web-access.mjs';
import { listenerHosts, matchingIpv6, normalizeHost, portConflictExit, webPort } from './lib/listen-addresses.mjs';
import { changeLongPairing, loadLongPairing, longPairingPath, longPairingSummary, moraiData, readLongPairing } from './lib/long-pairing.mjs';
import { availableSettings, createSettingsCatalog, desktopModelCatalog, validateThreadSettings } from './lib/settings-catalog.mjs';
import { createThreadReads } from './lib/thread-reads.mjs';
import { sharedThreadAccounts } from './public/activity-threads.js';
import { codexPendingAction, createActivityFeed, createConversationActivity, createReplyTracker } from './lib/conversation-activity.mjs';
import { createActivityAccess } from './lib/activity-access.mjs';
import { prepareCodexCatalog, isSubagent } from './lib/codex-catalog.mjs';
import { buildThreadIndex, desktopSidebar, mergeThreadIndex, pathKey, resolveWorkspace } from './lib/thread-index.mjs';
import { applyThreadPins, setPinnedThread, setThreadPinOverride } from './lib/thread-pins.mjs';
import { codexPlaceholderName, codexThreadTitle, createCodexThreadNaming, createThreadAutoNamer } from './lib/thread-titles.mjs';
import { threadActivity } from './lib/thread-activity.mjs';
import { matchWorkspaceFolder, openDesktopChat, readAllCodexTurns, readCodexTurnPage, readCodexTurns, sharedCodexEndpoint, startNamedCodexThread, usingCodexHost, usingCodexServer, usingSharedCodexServer, workspaceDirectory, workspaceFolders } from './lib/create-native.mjs';
import { createCdpHistoryReader } from './lib/cdp-history.mjs';
import { loadCustomWorkspaces, saveCustomWorkspace } from './lib/custom-workspaces.mjs';
import { createManagedThreads } from './lib/managed-threads.mjs';
import { cdpDesktopEndpoint, createCdpDesktop, createCodexWindowClients } from './lib/cdp-desktop.mjs';
import { createCodexDrafts } from './lib/codex-drafts.mjs';
import { createDesktopDialogs } from './lib/desktop-dialog.mjs';
import { windowsCaptureBinary } from './lib/windows-capture.mjs';
import { attachmentStore, composeDocumentInput } from './lib/attachments.mjs';
import { createCodexInstallResolver } from './lib/platform.mjs';
import { clientVersions } from './lib/client-versions.mjs';
import { createSoftwareManager } from './lib/software/manager.mjs';
import { machineIdentity } from './lib/machine.mjs';
import { avatarLimit, machineAvatar } from './lib/machine-avatar.mjs';
import { problemCode } from './public/operation-log.js';
import { openSendLedger, sendRequestId } from './lib/send-ledger.mjs';
import { takeQueuedMessage } from './lib/queued-message.mjs';
import { cdpSendUnconfirmed, savedSendFingerprint, savedSendRecorded } from './lib/saved-send.mjs';
import { createReferenceCatalog, enabledReferences, publicReference, referenceId, referenceIds, resolveReferences, selectedReferences } from './lib/references.mjs';
import { readReferenceIcon } from './lib/reference-icons.mjs';
import { maxRecordingBytes, testCloudSpeech, transcribe } from './lib/speech.mjs';
import { getVoiceBackend, serveVoice3 } from './lib/voice3-bridge.mjs';
import { hostRoute, hostBundle, hostEngines, tiers, voiceOverrides } from './public/speech-strategy.js';
import { createSpeechBundles } from './lib/speech-bundles.mjs';
import { polishWithLlm, testPolishLlm } from './lib/speech-polish.mjs';
import { safeSpeechRevision, protectLiterals } from './public/speech-text.js';
import { projectSpeechTerms, selectHotwords } from './lib/speech-hotwords.mjs';
import { allowsCloudRefine, allowsVoice3Terms, canPolishSpeech, isLocalPolish, loadSpeechConfig, normalizeSpeechConfig, publicSpeechConfig, writeSpeechConfig } from './lib/speech-config.mjs';
import { activeVendor, openVendorUtterance } from './lib/speech-vendors.mjs';
import { phoneVerification } from './lib/speech-phone.mjs';
import { speechTestStore } from './lib/speech-test.mjs';
import { createLocalStreamingAsr, polishTranscript, stripPunctuationForRepunctuate } from './lib/local-streaming-asr.mjs';
import { loadTtsConfig, normalizeTtsConfig, publicTtsConfig, writeTtsConfig } from './lib/tts-config.mjs';
import { createLocalTts, synthesizeAzureTts, synthesizeCloudTts } from './lib/tts-engine.mjs';
import { createChatgptBridge } from './lib/chatgpt.mjs';
import { createDesktopChatgpt } from './lib/chatgpt-desktop.mjs';
import { createChatgptPhoneLogin } from './lib/chatgpt-login.mjs';
import { chatgptAssetIdPattern } from './lib/chatgpt-assets.mjs';
import { chatgptId } from './lib/chatgpt-page.mjs';
import { cdpEndpoint as parseCdpEndpoint } from './lib/cdp-core.mjs';
import { defaultCapabilities, normalizeAgentId } from './lib/providers/base.mjs';
import { createProviderRegistry } from './lib/providers/registry.mjs';
import { createAntigravityProvider } from './lib/providers/antigravity/index.mjs';
import { createDesktopChatProvider } from './lib/providers/desktop-chat/index.mjs';
import { cliEngines, enabledEngines, providersForEngines, validateEngines } from './lib/engine-selection.mjs';
import { detectCli } from './lib/providers/cli/platform.mjs';
import { createCliProvider } from './lib/providers/cli/index.mjs';
import { desktopChatInstall, desktopChatLabels } from './lib/providers/desktop-chat/platform.mjs';
import { defaultAntigravityHome, detectAntigravityInstall } from './lib/providers/antigravity/platform.mjs';
import { desktopExecutable } from './lib/desktop-process.mjs';
import { createDesktopRecovery, closeInstalledDesktop } from './lib/desktop-recovery.mjs';
import { createProcessManager } from './lib/process-manager.mjs';
import { detectKimiDesktopInstall } from './lib/providers/kimi/platform.mjs';
import { runningCodexTasks, runningAntigravityTasks } from './desktop/cdp.mjs';
import { createCodexAccountProvider } from './lib/providers/codex/index.mjs';
import { codexPoolId, createCodexPool } from './lib/providers/codex/pool.mjs';
import { createAccountPool } from './lib/providers/account-pool.mjs';
import { createContinuityProvider } from './lib/providers/continuity.mjs';
import { createWorkspaceCopy } from './lib/workspace-copy.mjs';
import { accountImports } from './lib/workspace-imports.mjs';
import { createKimiProvider } from './lib/providers/kimi/index.mjs';
import { defaultKimiHome } from './lib/providers/kimi/platform.mjs';
import { checkAccountAuthStatus, CLIENT_DISPLAY_NAMES, createAccountAuthManager, createAccountStore, syncKimiSharedSessionsLink } from './lib/accounts.mjs';
import { CLIENT_DEFAULT_KEYS, applyCodexDesktopDefaults, codexStartSettings, loadClientDefaults, normalizeClientDefaults, publicClientDefaults, writeClientDefaults } from './lib/client-defaults.mjs';
import { createMcpManager, listConfiguredMcpForClient } from './lib/mcp-manager.mjs';
import { createMcpSharing } from './lib/primary-mcp.mjs';
import { createNotificationDispatcher, loadNotificationConfig, normalizeNotificationConfig, publicNotificationConfig, sendWebhookNotification, writeNotificationConfig } from './lib/notifications.mjs';
import { createDesktopTaskNotifications, petStatusStream } from './lib/task-notifications.mjs';
import { collectThreadArtifacts, createThreadFileAccess, listWorkspaceFiles, resolveThreadFile, streamWorkspaceFile, readWorkspaceFilePreview, readWorkspaceFileInfo, workspaceDirectoryPath } from './lib/workspace-files.mjs';
import { codexVisualizationPath } from './public/workspace-link.js';
import { createWorkspaceWeb } from './lib/workspace-web.mjs';
import { checkVideoTranscoding, serveFileVideo } from './lib/workspace-video.mjs';
import { createShareLinks } from './lib/share-links.mjs';
import { createTerminalSessionManager } from './lib/web-terminal.mjs';
import { searchOptions, searchTranscriptFiles } from './lib/thread-search.mjs';
import { createPetStore, loadL2dVendorAssets, petAssetMime } from './lib/pet-store.mjs';
import { loadUiPreferences, mergeUiPreferences, normalizeUiPreferences, TONE_KEYS, viewUiPreferencesForBucket, writeUiPreferences } from './lib/ui-preferences.mjs';
import { loadTranslationConfig, publicTranslationConfig, validateTranslationConfig, writeTranslationConfig } from './lib/translation-config.mjs';
import { createTranslatorService } from './lib/translator.mjs';
import { backupGroups, decryptBackup, encryptBackup, isRecord, maxBackupBytes, missingBackupModels, planClientBackup, readTransferFile, selectedBackupGroups, snapshotClientBackup, writePrivateTransferFile } from './lib/configuration-backup.mjs';
import { launcherModes, listenerSettings } from './desktop/launcher-utils.mjs';
import { voicePreferences } from './desktop/voice-input.mjs';
import { validCloseAction } from './desktop/close-action.mjs';
import { exportConfiguration, maxConfigurationTransferBytes, planConfigurationImport, writeImportedConfiguration } from './lib/configuration-transfer.mjs';
import { loadRelayConfig, normalizeRelayConfig, publicRelayConfig, writeRelayConfig } from './lib/relay-config.mjs';
import { createRelayDeviceStore, loadOrCreateHostIdentity, rotateHostIdentity } from './lib/relay-devices.mjs';
import { createRelayHostManager } from './lib/relay-host.mjs';
import { createPrimaryServices, followModel, preferenceScope, sharedPreferences, sharedUi } from './lib/primary-services.mjs';
import { bridgePrimarySpeech } from './lib/primary-speech.mjs';
import { serveUpdatePeer, syncRoute } from './desktop/update-channel.mjs';
import { createMobileUpdates, mobileRoute } from './desktop/update-mobile.mjs';
import { updateDirectory } from './desktop/update-storage.mjs';
import { blockingWork, createLiveAssets } from './lib/desktop-update-service.mjs';
import { computeKeyFingerprint, parseUserRelayKeyId } from './lib/tunnel-crypto.mjs';
import { localizeError } from './public/error-text.js';

const { values: options } = parseArgs({ options: {
  host: { type: 'string', default: '127.0.0.1' },
  port: { type: 'string' },
  'local-only': { type: 'boolean' },
  loopback: { type: 'boolean' },
  ipv6: { type: 'boolean' },
  'ipv6-host': { type: 'string' },
  'console-qr': { type: 'boolean' }, // Accepted for launchers from older releases.
  'console-pair-link': { type: 'boolean' },
  'public-origin': { type: 'string', multiple: true },
  archive: { type: 'string', default: process.env.MORAI_CODEX_ARCHIVE },
  'codex-bin': { type: 'string', default: process.env.MORAI_CODEX_BIN },
  'machine-name': { type: 'string', default: process.env.MORAI_MACHINE_NAME },
  'codex-home': { type: 'string', default: process.env.CODEX_HOME || join(homedir(), '.codex') },
  'antigravity-home': { type: 'string', default: defaultAntigravityHome() },
  'antigravity-cdp': { type: 'string', default: process.env.MORAI_ANTIGRAVITY_CDP_ENDPOINT },
  'kimi-home': { type: 'string', default: defaultKimiHome() },
  'kimi-cli': { type: 'string', default: process.env.MORAI_KIMI_CLI }
} });
if (!['win32', 'darwin'].includes(process.platform)) throw new Error('MORAI 桌面桥接服务支持 Windows 和 macOS。');
const localOnly = Boolean(options['local-only']);
const host = localOnly ? '127.0.0.1' : normalizeHost(options.host);
const requestedPort = options.port === undefined ? (localOnly ? 0 : 8787) : webPort(options.port);
const configPath = join(moraiData, 'settings.json');
let config = loadConfig(configPath, {
  origins: options['public-origin'] ?? [],
  ipv6Mode: options['ipv6-host'] ? 'manual' : options.ipv6 ? 'auto' : 'off',
  ipv6Address: options['ipv6-host']
});
let configRevision = randomUUID();
const speechConfigPath = join(moraiData, 'speech-config.json');
let speechConfig = loadSpeechConfig(speechConfigPath);
const voice3 = getVoiceBackend();
const localAsr = createLocalStreamingAsr({ dataDir: moraiData });
const speechBundles = createSpeechBundles(localAsr);
function speechRoute(config = speechConfig, gpu) {
  return hostRoute(config, { platform: process.platform, gpu: gpu ?? localAsr.gpuStatus(),
    installed: Boolean(voice3), available: Boolean(voice3 && voice3.enabled !== false) });
}
const useVoice3 = () => speechRoute(speechConfig, {}).engine === 'voice3';
function speechView(local = localAsr.getStatus(speechConfig.localModel)) {
  return { ...publicSpeechConfig(speechConfig, speechBundles.status(local)), bundles: true, route: speechRoute(speechConfig, local.gpu),
    voice3TermPolicy: voice3?.termPolicy ?? { enabled: false } };
}
// Expire legacy recordings on schedule without starting a new replay.
speechTestStore({ dataDir: moraiData }).start();
const ttsConfigPath = join(moraiData, 'tts-config.json');
let ttsConfig = loadTtsConfig(ttsConfigPath, speechConfig);
const localTts = createLocalTts({ dataDir: moraiData });
const translationConfigPath = join(moraiData, 'translation-config.json');
let translationConfig = loadTranslationConfig(translationConfigPath);
const translatorService = createTranslatorService({
  cachePath: join(moraiData, 'translation-cache.json'),
  getRemote: () => primary.follows('translation') ? { tag: 'primary-' + primary.status(false).fingerprint,
    translate: payload => primary.request('translate', payload) } : null,
  getConfig: () => translationConfig,
  getSpeechConfig: () => speechConfig
});
// Peer results can be used for local search on the working computer. Keep
// them out of the primary computer's persistent translation history.
const primaryTranslator = createTranslatorService({
  getConfig: () => translationConfig, getSpeechConfig: () => speechConfig
});
let activeTtsClientId = '';
// A saved IPv6 policy must never override an explicit loopback-only launch.
const ipv6Mode = localOnly ? 'off' : config.ipv6Mode === 'manual' && !hasLocalIpv6(config.ipv6Address) ? 'auto' : config.ipv6Mode;
if (!localOnly && ipv6Mode !== config.ipv6Mode) console.warn('指定的 IPv6 地址已不在本机，本次使用自动模式。可在配置中心修改。');
const ipv6Host = ipv6Mode === 'manual' ? config.ipv6Address :
  ipv6Mode === 'auto' && isIP(host) === 4 ? matchingIpv6(host) : undefined;
const streams = new Map();
const longStreams = new Set();
const workspaceWeb = createWorkspaceWeb({ allowLan: !localOnly });
const shareLinks = createShareLinks({
  dir: join(moraiData, '.active-shares'),
  stamp: (owner, origin) => createHash('sha256').update(JSON.stringify([
    owner.startsWith('direct:') ? longPairing?.revision : null,
    origin || owner.startsWith('relay:') ? relayConfig.accessToken : null
  ])).digest('hex'),
  allowLan: !localOnly, identity: () => relayIdentity,
  relayOrigin: () => relayHost?.shareOrigin(), changed: () => relayHost?.syncShares()
});
let longPairing;
let chatgptPhoneLogin;
try {
  longPairing = loadLongPairing();
} catch (error) {
  console.error('无法读取长效配对设置。', error.message);
}

watchFile(longPairingPath, { persistent: false, interval: 400 }, () => {
  let next;
  try {
    next = readLongPairing();
  } catch (error) {
    console.error('无法读取长效配对设置。', error.message);
  }
  updateLongPairing(next);
});

function updateLongPairing(next, { logCode = true } = {}) {
  if (longPairing?.revision === next?.revision) return;
  longPairing = next;
  chatgptPhoneLogin?.revoke();
  workspaceWeb.close(owner => owner.startsWith('direct:'));
  shareLinks.close(owner => owner.startsWith('direct:'));
  for (const client of longStreams) client.end('event: unpaired\ndata: {}\n\n');
  if (logCode) console.log(longPairingSummary(next));
}
const codexHome = options['codex-home'];
const engines = enabledEngines();
const codexEnabled = engines.includes('codex');
const cdpEndpoint = codexEnabled ? cdpDesktopEndpoint(process.env.MORAI_CDP_ENDPOINT) : undefined;
const cdp = codexEnabled && (cdpEndpoint || process.env.MORAI_CODEX_RECOVERY === '1') ? createCdpDesktop(cdpEndpoint) : undefined;
const shared = codexEnabled ? sharedCodexEndpoint(process.env.MORAI_SHARED_APP_SERVER_URL, process.env.MORAI_SHARED_APP_SERVER_TOKEN) : undefined;
if (cdp && shared) throw new Error('桌面 CDP 模式和共享 App Server 模式需要分别启动。');
const controlEndpoint = codexEnabled ? cdpDesktopEndpoint(process.env.MORAI_DESKTOP_CONTROL_ENDPOINT) : undefined;
const remoteDesktop = cdp || (controlEndpoint && createCdpDesktop(controlEndpoint));
const mayOpenDesktop = pathKey(codexHome) === pathKey(process.env.CODEX_HOME || join(homedir(), '.codex'));
delete process.env.MORAI_SHARED_APP_SERVER_TOKEN;
const fixedBinary = options['codex-bin'] && resolve(options['codex-bin']);
if (codexEnabled && !cdp && fixedBinary && !(await stat(fixedBinary).catch(() => null))?.isFile()) {
  throw new Error('找不到指定的 Codex CLI 可执行文件。');
}
const resolveCodexInstall = createCodexInstallResolver({
  archive: options.archive, hint: process.env.MORAI_CODEX_ARCHIVE_HINT
});

function codexBinary() {
  if (!codexEnabled) throw new Error('电脑端未允许接入 Codex。');
  if (fixedBinary) return fixedBinary;
  return resolveCodexInstall().binary;
}

if (codexEnabled && !cdp) {
  try {
    resolveCodexInstall();
  } catch (error) {
    if (!shared && !fixedBinary && options.archive) throw error;
  }
}
const appServer = shared ? (work, onEvent) => usingSharedCodexServer(shared, work, onEvent) :
  (work, onEvent) => usingCodexServer(codexBinary, codexHome, work, onEvent);
const desktopHistory = cdp && !shared ? createCdpHistoryReader(appServer) : undefined;
let quotaCache;
async function readQuota(force = false) {
  if (!force && quotaCache?.until > Date.now()) return quotaCache.promise;
  const promise = appServer(request => request('account/rateLimits/read')).then(remainingQuota);
  quotaCache = { until: Date.now() + 60_000, promise };
  try { return await promise; }
  catch (error) {
    if (quotaCache?.promise === promise) quotaCache = undefined;
    throw error;
  }
}
const machine = machineIdentity(moraiData, options['machine-name']);
machine.desktopVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
machine.allowedEngines = engines;
if (cdp) {
  machine.capabilities.cdp = true;
  machine.capabilities.codexWindowPresence = true;
  machine.capabilities.codexWindowFocus = true;
  machine.capabilities.codexSharedDrafts = true;
}
machine.capabilities.remoteControl = Boolean(remoteDesktop);
machine.capabilities.desktopDialogs = true;
const desktopDialogs = createDesktopDialogs();
machine.capabilities.chatgptModes = Boolean(remoteDesktop);
machine.capabilities.desktopBindings = Boolean(remoteDesktop);
machine.capabilities.desktopWindowReuse = Boolean(remoteDesktop);
machine.capabilities.desktopWindowRetry = Boolean(cdp && remoteDesktop);
machine.capabilities.desktopSingleWindow = Boolean(cdp && remoteDesktop);
const relayConfigPath = join(moraiData, 'relay-config.json');
let relayConfig = loadRelayConfig(relayConfigPath);
let relayIdentity = await loadOrCreateHostIdentity(moraiData, machine.id);
const relayDeviceStore = createRelayDeviceStore(moraiData);
const internalRelayAuthToken = randomBytes(32).toString('base64url');
const internalRelayAuthBuf = Buffer.from(internalRelayAuthToken);
let relayHost = null;

function isInternalRelayRequest(request) {
  const token = request?.headers?.['x-morai-internal-auth'];
  if (typeof token !== 'string' || !token) return false;
  const buf = Buffer.from(token);
  if (buf.length !== internalRelayAuthBuf.length || !timingSafeEqual(buf, internalRelayAuthBuf)) return false;
  const remote = String(request.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  return remote === '127.0.0.1' || remote === '::1' || remote === host;
}
const uploads = attachmentStore(join(moraiData, 'uploads'));
const clientDefaultsPath = join(moraiData, 'client-defaults.json');
let clientDefaults = loadClientDefaults(clientDefaultsPath);
const threadReads = createThreadReads(join(moraiData, 'thread-reads.sqlite'));

function decorateThreadList(agent, index) {
  const shared = sharedThreadAccounts(providerRegistry.list()).get(agent);
  return threadReads.decorate(agent, importsFor(agent)?.merge(index) || index, { shared });
}

async function reviewThread(request, response, agent, threadId) {
  if (request.method === 'GET') return json(response, 200, threadReads.checkpoint(agent, threadId));
  if (request.method !== 'POST') return json(response, 405, { error: '不支持的操作。' });
  const body = await readJson(request, 12288);
  if (body?.accept) return json(response, 400, { error: '此接口仅支持同步阅读进度，请更新客户端。' });
  const result = threadReads.record(agent, threadId, body || {});
  if (!result) return json(response, 400, { error: '会话进度无效。' });
  return json(response, 200, result);
}

async function acknowledgeResult(request, response, agent, threadId) {
  const body = await readJson(request, 1024);
  if (!threadReads.mark(agent, threadId, body?.resultAt)) {
    return json(response, 400, { error: '无效的会话结果时间。' });
  }
  if (agent === 'chatgpt' && chatReplies.isWorkResult(threadId, body.resultAt)) {
    threadReads.mark('codex', threadId, body.resultAt);
  }
  activityFeed.changed();
  return json(response, 200, { ok: true });
}

// Don't rescan every account for individual text deltas in a streaming reply.
function onActivity(track, state) {
  const key = JSON.stringify([state.active, state.resultAt, state.approvals?.[0]?.id,
    state.questions?.[0]?.key, Boolean(state.desktopPrompt), state.otherRequests]);
  if (key === track.activityKey) return;
  track.activityKey = key;
  activityFeed.changed();
}

const uiPreferencesPath = join(moraiData, 'ui-preferences.json');
let uiPreferences = loadUiPreferences(uiPreferencesPath);
const notificationConfigPath = join(moraiData, 'notifications.json');
let notificationConfig = loadNotificationConfig(notificationConfigPath);
const notifyDispatcher = createNotificationDispatcher(() => notificationConfig);
const terminalManager = createTerminalSessionManager();
const petStore = createPetStore(moraiData);
const cachedClientModels = { codex: [], antigravity: [], kimi: [] };
const clientCatalog = key => cachedClientModels[key] ?? cachedClientModels[key.replace(/-pool$/, '')];
const primary = createPrimaryServices({
  file: join(moraiData, 'primary-services.json'), name: machine.name,
  identity: () => relayIdentity, relay: () => relayConfig,
  snapshot: primarySnapshot,
  localModels: key => ({ local: clientDefaults[key], catalog: clientCatalog(key) }),
  changed() {
    taskNotifications.sync();
    void mcpSharing.refresh();
    if (primary.data('preferences')) void refreshClientDefaultModels();
  }
});
const getClientDefaults = client => followModel(client, clientDefaults[client],
  primary.data('preferences')?.clients?.[client], clientCatalog(client)) || null;
const sends = openSendLedger(join(moraiData, 'send-requests.sqlite'));
const sendingThreads = new Set();
const antigravityCandidate = engines.includes('antigravity') && createAntigravityProvider({
  onActivity,
  home: options['antigravity-home'],
  cdpEndpoint: parseCdpEndpoint(options['antigravity-cdp']),
  moraiData,
  uploads,
  getClientDefaults
});
const antigravity = antigravityCandidate && antigravityCandidate.isAvailable() ? antigravityCandidate : null;
if (antigravityCandidate && !antigravity) void antigravityCandidate.close();
const kimiCandidate = engines.includes('kimi') && createKimiProvider({
  onActivity,
  home: options['kimi-home'],
  cliPath: options['kimi-cli'],
  moraiData,
  uploads,
  getClientDefaults
});
const kimi = kimiCandidate && kimiCandidate.isAvailable() ? kimiCandidate : null;
if (kimiCandidate && !kimi) void kimiCandidate.close();
const codexProviderDescriptor = {
  id: 'codex',
  client: 'codex',
  createThread: createChat,
  ...createCodexThreadNaming({ findThread: id => findThread(id), getTrack: id => tracks.get(id),
    connect: appServer, desktop: mayOpenDesktop && remoteDesktop, push }),
  label: 'Codex',
  accountLabel: '默认',
  isDefaultAccount: true,
  modeLabel: () => cdp ? '桌面 CDP' : shared ? '共享 App Server' : 'App Server',
  getCapabilities: () => defaultCapabilities({
    cdp: Boolean(cdp),
    remoteControl: Boolean(remoteDesktop),
    quota: true,
    goal: Boolean(remoteDesktop),
    followUps: true,
    slashCommands: Boolean(remoteDesktop),
    references: true,
    createWorkspace: true,
    createThread: true
  })
};
const accountStore = createAccountStore(moraiData);
const mcpManager = createMcpManager({
  localSettings: () => mcpSharing.localSettings(),
  codexHome: codexEnabled ? codexHome : undefined,
  antigravityHome: engines.includes('antigravity') ? options['antigravity-home'] : undefined,
  kimiHome: engines.includes('kimi') ? options['kimi-home'] : undefined,
  listWorkspaces: () => {
    const files = new Set();
    if (codexEnabled) files.add('workspaces-codex-shared.json');
    if (engines.includes('antigravity')) files.add('workspaces-antigravity.json');
    for (const acc of accountStore.load()) {
      if (engines.includes(acc.client) && acc.workspaceMode !== 'shared') files.add(`workspaces-${acc.id}.json`);
    }
    return [...files].flatMap(file => loadCustomWorkspaces(join(moraiData, file)));
  },
  listSecondaryHomes: () => {
    const grouped = { codex: [], kimi: [], antigravity: [] };
    for (const acc of accountStore.load()) {
      if (engines.includes(acc.client) && acc.homeDir && grouped[acc.client]) grouped[acc.client].push(acc.homeDir);
    }
    return grouped;
  }
});
const mcpSharing = createMcpSharing({ directory: moraiData, paths: mcpManager.sharingPaths, primary });
function primaryView() {
  const view = primary.status();
  if (primary.follows('mcp')) {
    view.mcpLocal = true;
    view.mcpRoutes = mcpSharing.routes();
  }
  if (mcpSharing.status()) {
    view.message = mcpSharing.status();
    if (view.confirmed) view.confirmed = view.confirmed.filter(key => !['mcp', 'mcpSync'].includes(key));
  }
  return view;
}
let codexMcpCache = { at: 0, servers: [] };
function readCodexMcpServers(cwd) {
  const now = Date.now();
  if (codexMcpCache.cwd === cwd && now - codexMcpCache.at < 8000) return codexMcpCache.servers;
  codexMcpCache = { at: now, cwd, servers: listConfiguredMcpForClient('codex', codexHome, cwd) };
  return codexMcpCache.servers;
}
const accountAuth = createAccountAuthManager({
  codexBinary: () => {
    try { return codexBinary(); } catch { return ''; }
  },
  kimiCliPath: options['kimi-cli']
});

function instantiateAccountProvider(account) {
  if (!engines.includes(account.client)) return null;
  const clientName = CLIENT_DISPLAY_NAMES[account.client] || account.client;
  const displayLabel = `${clientName} · ${account.label}`;
  const workspaceMode = account.workspaceMode === 'shared' ? 'shared' : 'isolated';
  if (account.client === 'codex') {
    return createCodexAccountProvider({
      onActivity,
      id: account.id,
      label: displayLabel,
      accountLabel: account.label,
      isDefaultAccount: false,
      workspaceMode,
      sharedHome: codexHome,
      home: account.homeDir,
      codexBinary,
      moraiData,
      uploads,
      getClientDefaults
    });
  }
  if (account.client === 'kimi') {
    try { syncKimiSharedSessionsLink(account.homeDir, options['kimi-home'], workspaceMode); }
    catch (err) { console.warn(`Kimi 账号 ${account.id} 工作区链接检查失败：${err.message}`); }
    return createKimiProvider({
      onActivity,
      id: account.id,
      label: displayLabel,
      accountLabel: account.label,
      isDefaultAccount: false,
      workspaceMode,
      sharedHome: options['kimi-home'],
      home: account.homeDir,
      cliPath: options['kimi-cli'],
      moraiData,
      uploads,
      getClientDefaults
    });
  }
  if (account.client === 'antigravity') {
    return createAntigravityProvider({
      onActivity,
      id: account.id,
      label: displayLabel,
      accountLabel: account.label,
      isDefaultAccount: false,
      workspaceMode,
      home: workspaceMode === 'shared' ? options['antigravity-home'] : account.homeDir,
      userDataDir: account.userDataDir,
      cdpPort: account.cdpPort,
      moraiData,
      uploads,
      getClientDefaults
    });
  }
  return null;
}

const extraAccountProviders = accountStore.load().map(instantiateAccountProvider).filter(Boolean);
const cliProviders = cliEngines.filter(entry => engines.includes(entry.id) && detectCli(entry.id))
  .map(entry => createCliProvider(entry, { moraiData, onActivity, installing: id => software.installing(id) }));
const desktopChats = engines.filter(id => Object.hasOwn(desktopChatLabels, id) && desktopChatInstall(id)).map(id => createDesktopChatProvider(id, { onActivity }));
const providerRegistry = createProviderRegistry(
  providersForEngines(engines, [codexProviderDescriptor, antigravity, kimi, ...desktopChats, ...cliProviders, ...extraAccountProviders]),
  engines[0]
);
const software = createSoftwareManager({
  dir: moraiData, engines, archive: options.archive,
  kimi: { cliPath: options['kimi-cli'], home: options['kimi-home'] },
  busy: client => providerRegistry.list().some(provider => provider.client === client && provider.restartBlocker?.())
});
software.monitor();
for (const provider of providerRegistry.list()) {
  if (provider.resumeKapTasks) void provider.resumeKapTasks().catch(() => {});
}
const codexPool = codexEnabled ? createCodexPool({
  moraiData, binary: codexBinary,
  accounts: () => [{ id: 'codex', client: 'codex', label: '默认', homeDir: codexHome }, ...accountStore.load()],
  readQuota: (id, force) => id === 'codex' ? readQuota(force) : providerRegistry.get(id)?.readQuota?.({ force })
}) : null;
const pools = new Map();
if (codexPool) pools.set('codex', codexPool);
for (const client of ['kimi', 'antigravity']) {
  if (!engines.includes(client)) continue;
  pools.set(client, createAccountPool({
    moraiData, client, accounts: () => {
      const stored = new Map(accountStore.load().map(a => [a.id, a]));
      return accountsView().filter(a => a.client === client).map(a => ({ ...stored.get(a.id), ...a }));
    },
    readQuota: (id, force) => providerRegistry.get(id)?.readQuota?.({ force })
  }));
}
const poolViews = () => Object.fromEntries([...pools].map(([client, pool]) => [client, pool.view()]));
const poolForMember = id => [...pools.values()].find(pool => pool.includes(id));
let copiedCodex;
function nativeAccount(id) {
  if (id !== 'codex') return providerRegistry.get(id);
  if (!codexEnabled) return;
  return copiedCodex ??= createCodexAccountProvider({
    id: 'codex', isDefaultAccount: true, home: codexHome, codexBinary, moraiData, uploads, getClientDefaults
  });
}
function registerPool(client) {
  const pool = pools.get(client);
  if (!pool?.enabled()) return;
  providerRegistry.register(client === 'codex' ? createCodexAccountProvider({
    id: codexPoolId, label: 'Codex · 聚合', accountLabel: '聚合', pool,
    home: pool.home, workspaceMode: 'shared', sharedHome: codexHome,
    codexBinary, moraiData, uploads, onActivity, getClientDefaults
  }) : createContinuityProvider({ client, pool, moraiData, lookup: nativeAccount, uploads, onActivity, getClientDefaults }));
}
function inbox(client) {
  return providerRegistry.get(client + '-inbox') ?? providerRegistry.register(
    createContinuityProvider({ client, moraiData, lookup: nativeAccount, uploads, onActivity }));
}
// Codex uses its native pool for execution. Keep the portable history
// separate until the first user message starts a real managed pool thread.
let codexPoolImports;
function importStore(client, account, create = false) {
  if (account === codexPoolId) {
    if (!codexPoolImports && (create || existsSync(join(moraiData, 'codex-pool-imports', 'threads.json')))) {
      codexPoolImports = createContinuityProvider({
        client: 'codex', storageName: 'codex-pool-imports', moraiData, lookup: nativeAccount, uploads, onActivity, getClientDefaults
      });
    }
    return codexPoolImports;
  }
  if (account?.endsWith('-pool')) return providerRegistry.get(account);
  return create ? inbox(client) : providerRegistry.get(client + '-inbox');
}
function importsFor(agent) {
  const provider = providerRegistry.get(agent);
  if (!provider || agent.endsWith('-inbox') || !pools.has(provider.client)) return null;
  const native = agent === 'codex' ? { ...provider, listThreads: availableThreads } : provider;
  return accountImports(native, importStore(provider.client, agent));
}
for (const client of pools.keys()) {
  registerPool(client);
  if (existsSync(join(moraiData, client + '-inbox', 'threads.json'))) inbox(client);
}
const privateDirs = [moraiData, codexHome, options['kimi-home'], options['antigravity-home']];
const workspaceCopy = createWorkspaceCopy({
  machineId: machine.id,
  dataDir: moraiData,
  received: (client, account) => importStore(client, account),
  privateDirs,
  source(agent) {
    if (agent !== 'codex') return importsFor(agent)?.source() || providerRegistry.get(agent);
    if (!codexEnabled) return;
    const pages = new Map();
    const native = {
      id: 'codex', client: 'codex', listThreads: () => availableThreads({ overview: true }), findThread: key => findThread(key),
      withHistorySession: fn => appServer(request => fn(request)),
      async readFullHistory(key, sessionRequest, onPage) {
        const row = findThread(key);
        if (!row) return;
        const loadTurns = async request => {
          try {
            return await readAllCodexTurns(request, key, { pageSize: 50, onPage });
          } catch (error) {
            if (!shared || error.code !== 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') throw error;
            return await readAllCodexTurns(request, key, { pageSize: 8, itemsView: 'summary', onPage });
          }
        };
        const turns = sessionRequest ? await loadTurns(sessionRequest) : await appServer(loadTurns);
        for (const turn of turns) for (const item of turn.items ?? []) pages.set(item.id, item);
        const view = projectTurns(turns, content => uploads.publicUserInput(key, content));
        const activity = threadActivity(row.rollout_path);
        view.turns = recordedTurnStatuses(view.turns, activity);
        for (const turn of view.turns) turn.saved = true;
        return view;
      },
      async readHistoryPage(key, cursor) {
        const page = await savedPage({ id: key }, cursor);
        if (!page) return;
        for (const turn of page.turns) for (const item of turn.items ?? []) pages.set(item.id, item);
        return { ...page.view, cursor: page.cursor };
      },
      async readItemPage(key, itemId, file, offset) {
        const item = pages.get(itemId);
        return item && replyItemPage(item, file, offset);
      },
      async readCommandDetail(key, itemId) {
        return commandDetail({ turns: [{ items: [pages.get(itemId)].filter(Boolean) }] }, itemId);
      }
    };
    return accountImports(native, importStore('codex', 'codex'))?.source() || native;
  },
  targets: client => providerRegistry.summaries()
    .filter(a => ['codex', 'kimi', 'antigravity'].includes(a.client)
      && (!client || a.client === client)
      && !a.id.endsWith('-inbox'))
    .map(({ id, label, client: itemClient }) => ({ id, label, client: itemClient, pool: id.endsWith('-pool') })),
  async register(client, account, conversations, cwd, { createdProject = false } = {}) {
    const target = providerRegistry.get(account);
    if (!target || target.client !== client || account.endsWith('-inbox')) {
      throw Object.assign(new Error('所选账号或聚合已停用，请重新选择接收目标。'), { status: 409 });
    }
    const ids = [];
    let warning;
    const workspace = { path: cwd, name: basename(cwd) || '接收的项目' };
    if (conversations.length) {
      const dest = importStore(client, account, true);
      // Native Kimi / Antigravity pools choose a member on the first send.
      const stats = {};
      ids.push(...dest.importConversations(conversations, dest === target ? undefined : account, stats));
      if (stats.updated || stats.unchanged || stats.skipped) {
        warning = '会话新增 ' + stats.created + ' 条，更新 ' + stats.updated + ' 条，保留已有版本 ' + stats.unchanged + ' 条。';
        if (stats.skipped) warning += '跳过 ' + stats.skipped + ' 条，可能已续聊、内容冲突或无法唯一匹配。';
      }
      if (createdProject && client === 'kimi' && !account.endsWith('-pool')) {
        try { await target.createWorkspace({ ...workspace, preserveExisting: true }); }
        catch { warning = (warning || '') + '已保存到 MORAI 的 Kimi 工作区，未能更新 Kimi 的本地项目列表。'; }
      }
    } else {
      if (account === 'codex') saveCustomWorkspace(codexSharedWorkspacesPath, workspace);
      else await target.createWorkspace({ ...workspace, preserveExisting: true });
    }
    currentMachine();
    return { agent: target.id, label: target.label, client, ids, warning };
  }
});
machine.defaultAgent = providerRegistry.defaultId();
machine.agents = providerRegistry.summaries();
const desktopTargets = Object.create(null);
const supervised = process.env.MORAI_GUARD === '1' && !!process.connected;
const closeDesktop = (_pid, proc, hung, force) => closeInstalledDesktop(proc, hung, force);
const clientBusy = id => providerRegistry.list().some(p => (p.client || p.id) === id && p.restartBlocker?.());
if (process.env.MORAI_CDP_RECOVERY === '1' && ['win32','darwin'].includes(process.platform) && !shared) {
  for (const chat of desktopChats) desktopTargets[chat.id] = {
    tasks: () => clientBusy(chat.id), close: closeDesktop,
    label: chat.label, install: () => desktopChatInstall(chat.id), attach: chat.setCdpEndpoint
  };
  if (engines.includes('kimi') && detectKimiDesktopInstall()) desktopTargets.kimi = {
    nativeOnly: true, label: 'Kimi Code', tasks: () => clientBusy('kimi'), close: closeDesktop,
    install() {
      const app = detectKimiDesktopInstall();
      return app && { ...app, desktopName: basename(app.desktopPath) };
    }
  };
  if (cdp) desktopTargets.codex = {
    label: 'Codex',
    install: () => desktopExecutable(resolveCodexInstall().archive),
    async tasks(proc, intent) {
      if ([...tracks.values()].some(isCodexTrackActive) || sendingThreads.size ||
          deferredCodexSends.size || runningCodexTasks(codexHome)) return true;
      if (proc.ready && intent !== 'hung' && intent !== 'restart-all') {
        const { windows } = await cdp.windows(codexWindowPolicy);
        if (!windows.length || windows.some(w => w.draft || w.running || w.blocked))
          return 'Codex 有草稿、任务、待确认操作或无法核实的窗口，已保留当前进程。';
      }
      return false;
    },
    restartWindows: options => cdp.restartWindows(codexWindowPolicy, options),
    close: closeDesktop,
    attach: ({ endpoint }) => cdp.setCdpEndpoint(endpoint)
  };
  if (antigravity) desktopTargets.antigravity = {
    label: 'Antigravity',
    install: () => detectAntigravityInstall(),
    tasks: () => runningAntigravityTasks(options['antigravity-home'], { strict: true }),
    close: closeDesktop,
    attach: info => antigravity.setCdpEndpoint(info.endpoint, info)
  };
}
const desktopRecovery = createDesktopRecovery(desktopTargets);
machine.capabilities.desktopRecovery = Object.keys(desktopTargets).filter(id => !desktopTargets[id].nativeOnly);
machine.capabilities.processManagement = supervised || !!cdp || !!Object.keys(desktopTargets).length;
const desktopChatgpt = remoteDesktop && createDesktopChatgpt(remoteDesktop, {
  machineName: machine.name,
  projectFor: id => findThread(id)?.cwd || '',
  inUse: id => !!id && (codexWindowPolicy.inUse(id) || codexWindowPolicy.running(id))
});
const desktopBindings = remoteDesktop && remoteDesktop.enableBindings(desktopChatgpt,
  (id, client) => codexWindowInUse(id, client) || codexWindowPolicy.running(id), codexWindowInUse, codexWindowWriting);
const browserChatgpt = !desktopChatgpt && createChatgptBridge(join(moraiData, 'chatgpt-browser'));
const chatgpt = desktopChatgpt || browserChatgpt;
const chatReplies = createReplyTracker(() => activityFeed.changed(), id => {
  try {
    const path = findThread(id)?.rollout_path;
    return path ? threadActivity(path).resultAt : undefined;
  } catch { /* An unavailable local catalog must not interrupt a desktop read. */ }
});
if (browserChatgpt) chatgptPhoneLogin = createChatgptPhoneLogin(browserChatgpt);
let uploading = 0;
let transcribing = 0;
let recommending = 0;
const settingsCatalog = createSettingsCatalog(codexBinary, codexHome);
const desktopModels = cwd => desktopModelCatalog(settingsCatalog, codexHome, cwd);
const referenceCatalog = createReferenceCatalog(codexBinary, codexHome);
let catalog;
function threadCatalog() {
  if (!codexEnabled) return;
  if (catalog) return catalog;
  let db;
  try {
    db = new DatabaseSync(join(codexHome, 'state_5.sqlite'), { readOnly: true });
    const { listThreads, listSubagents, findThread } = prepareCodexCatalog(db);
    const listProjects = db.prepare('SELECT id, name, updated_at_ms FROM projects');
    const listProjectRoots = db.prepare('SELECT project_id, path FROM project_roots ORDER BY position');
    return catalog = { db, listThreads, listProjects, listProjectRoots, findThread, listSubagents };
  } catch (error) {
    db?.close();
    if (!cdp && !antigravity && !kimi && !desktopChats.length && !cliProviders.length) throw error;
  }
}
const findThread = id => threadCatalog()?.findThread.get(id);
const threadIdPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const providerThreadIdPattern = /^[a-z0-9][a-z0-9_-]{7,127}$/i;
const tracks = new Map();
const deferredCodexSends = new Map();
const drainingDeferredCodex = new Set();
const creations = new Map();
const autoNames = createThreadAutoNamer();
const activations = new Map();
let historyQueue = Promise.resolve();
const observing = track => Boolean(track?.clients.size || track?.sendHolds);
const managed = createManagedThreads(appServer, updateManaged, id => observing(tracks.get(id)), Boolean(shared),
  id => threadActivity(findThread(id)?.rollout_path));

const threadPinsPath = join(moraiData, 'thread-pins.json');
const codexSharedWorkspacesPath = join(moraiData, 'workspaces-codex-shared.json');

function threadIndex(includeActivity = true, live) {
  const sidebar = desktopSidebar(join(codexHome, '.codex-global-state.json'));
  const index = threadCatalog();
  const rows = index?.listThreads.all() ?? [];
  if (includeActivity) {
    const liveTitles = live && new Map(live.threads.map(row => [row.id, row.title]));
    for (const row of rows) {
      if (isSubagent(row)) continue;
      const track = tracks.get(row.id);
      row.liveTitle = liveTitles?.get(row.id) || track?.cdpView?.title;
      const state = managed.state(row.id) ?? (track?.managed || track?.owner ? track.state : undefined);
      Object.assign(row, codexPendingAction(state, track));
      const activity = threadActivity(row.rollout_path);
      row.running = state ? threadRunning(state) : activity.running;
      row.resultAt = activity.resultAt;
      row.nativeRead = Boolean(row.readTurn && row.readTurn === activity.turnId && !activity.running);
    }
  }
  const result = buildThreadIndex(rows, index?.listProjects.all() ?? [], index?.listProjectRoots.all() ?? [], sidebar);
  const existingKeys = new Set(result.workspaces.map(ws => pathKey(ws.path)).filter(Boolean));
  const extraWorkspaces = [];
  for (const ws of loadCustomWorkspaces(codexSharedWorkspacesPath)) {
    const pk = pathKey(ws.path);
    if (!pk || existingKeys.has(pk)) continue;
    existingKeys.add(pk);
    extraWorkspaces.push({ id: ws.id, name: ws.name, path: ws.path, count: 0 });
  }
  if (extraWorkspaces.length) result.workspaces = [...extraWorkspaces, ...result.workspaces];
  return result;
}

async function availableThreads({ includeDesktopSelection = false, overview = false } = {}) {
  let desktopError;
  const live = cdp && await cdp.index().catch(error => { desktopError = error; });
  const index = threadIndex(true, live);
  if (overview && !cdp && remoteDesktop) {
    const desktop = await remoteDesktop.index().catch(() => null);
    for (const row of index.threads) {
      const info = desktop?.activity?.[row.id];
      if (info?.pending) Object.assign(row, { pending: info.pending, requestKey: info.requestKey });
      if (info?.active) row.running = true;
    }
  }
  if (desktopError && !catalog && !index.workspaces.length && !desktopTargets.codex) throw desktopError;
  if (!cdp && includeDesktopSelection && remoteDesktop) {
    const id = await remoteDesktop.activeThreadId().catch(() => undefined);
    if (index.threads.some(row => row.id === id)) index.desktopThreadId = id;
  }
  return applyThreadPins(live ? mergeThreadIndex(index, live) : index, threadPinsPath);
}

function createOnce(kind, body, operation) {
  const requestId = typeof body?.requestId === 'string' ? body.requestId : '';
  if (!/^[a-f\d-]{16,64}$/i.test(requestId)) throw new Error('创建请求无效。');
  const key = kind + '/' + requestId;
  const now = Date.now();
  for (const [id, entry] of creations) if (now - entry.created > 600_000) creations.delete(id);
  const entry = creations.get(key) ?? { created: now };
  if (entry.promise) return entry.promise;
  entry.promise = operation(entry).catch(error => {
    if (!error.uncertain) {
      if (entry.threadId) entry.promise = undefined;
      else creations.delete(key);
    }
    throw error;
  });
  creations.set(key, entry);
  return entry.promise;
}

function createOnHost(operation) {
  return usingCodexHost(mayOpenDesktop && cdp, appServer, operation);
}

function conversationTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || title.length > 80 || /\p{Cc}/u.test(title)) {
    throw Object.assign(new Error('请填写 1 至 80 字的对话名称。'), { status: 400 });
  }
  return title;
}

function createConversation(provider, body) {
  return createOnce(provider.id + '/threads', body, async entry => {
    const name = typeof body.name === 'string' && body.name.trim() ? conversationTitle(body.name) : '';
    const result = await provider.createThread({ ...body, name }, entry);
    if (!name) autoNames.created(provider, result.threadId);
    return result;
  });
}

async function createWorkspace(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 80 || /\p{Cc}/u.test(name)) throw new Error('请填写不超过 80 字的工作区名称。');
  const path = await workspaceDirectory(body.path, body.createFolder === true);
  const matches = (threadCatalog()?.listProjectRoots.all() ?? []).filter(root => pathKey(root.path) === pathKey(path));
  if (matches.length) {
    const { workspaces } = threadIndex(false);
    const existing = matches.map(root => resolveWorkspace(workspaces, 'project:' + root.project_id)).filter(Boolean);
    const workspace = existing.find(row => row.name === name) ?? existing[0];
    if (workspace) return { workspaceId: workspace.id };
  }
  const idempotencyKey = createHash('sha256').update('morai-workspace/' + pathKey(path)).digest('hex');
  try {
    const { project } = await createOnHost(request =>
      request('project/create', { name, roots: [{ path }], idempotencyKey }));
    if (project?.id) return { workspaceId: 'project:' + project.id };
  } catch {
    // Fallback to local shared workspace store when Codex App Server is unavailable.
  }
  const saved = saveCustomWorkspace(codexSharedWorkspacesPath, { name, path });
  return { workspaceId: saved.workspaceId };
}

async function createChat(body, creation) {
  const workspaceId = body.workspaceId;
  const workspace = workspaceId ? resolveWorkspace(threadIndex(false).workspaces, workspaceId) : null;
  if (workspaceId && !workspace) throw new Error('找不到选中的工作区，请刷新列表。');
  const cwd = workspace?.path ? await workspaceDirectory(workspace.path, false) : process.cwd();
  const projects = threadCatalog()?.listProjects.all() ?? [];
  const projectId = projects.find(project => 'project:' + project.id === workspaceId)?.id ?? projects.find(project => {
    const key = 'project:' + project.id;
    return workspace?.id === key || workspace?.aliases?.includes(key);
  })?.id;
  const codexDefaults = creation.defaults ??= getClientDefaults('codex');
  const id = await startNamedCodexThread({
    desktop: mayOpenDesktop && cdp, connect: appServer, creation,
    params: { cwd, historyMode: 'paginated', ephemeral: false, projectId, ...codexStartSettings(codexDefaults) },
    name: body.name || codexPlaceholderName
  });
  if (!cdp) managed.rememberInitialModel(id, codexDefaults);
  let defaultsWarning;
  if (mayOpenDesktop) {
    const desktopDefaults = cdp ? codexDefaults : { model: codexDefaults?.model, effort: codexDefaults?.effort };
    try {
      if (cdp) {
        // The URI handler can replace a different terminal's project.
        codexClients.creating(body.windowClient, id);
        await cdp.open(id, { ...codexWindowOptions(body.windowClient), separate: body.separateWindow === true,
          knownThread: target => target === id, openMissing: openDesktopChat });
      } else await openDesktopChat(id);
      if (remoteDesktop && desktopDefaults) {
        defaultsWarning = await applyCodexDesktopDefaults(remoteDesktop, id, desktopDefaults, () => desktopModels(cwd));
      }
    } catch (error) {
      if (remoteDesktop && (desktopDefaults?.model || desktopDefaults?.effort || desktopDefaults?.permissionMode)) {
        defaultsWarning = '未能确认桌面默认设置，请打开新会话核对。';
      }
      console.warn('新建会话已保存，暂未确认桌面状态。', error.message);
    }
  }
  return { threadId: id, defaultsWarning };
}

const katexRoot = new URL('./node_modules/katex/dist/', import.meta.url);
const l2dVendor = loadL2dVendorAssets(new URL('./node_modules/l2d/dist/index.js', import.meta.url));

const publicPaths = new Map();
const staticFiles = new Map([
  ['/', './public/index.html', 'text/html'],
  ['/settings', './public/index.html', 'text/html'],
  ['/machine-avatar.js', './public/machine-avatar.js', 'text/javascript'],
  ['/client-identity.js', './public/client-identity.js', 'text/javascript'],
  ['/identity.css', './public/identity.css', 'text/css'],
  ['/client-icons/antigravity.svg', './public/client-icons/antigravity.svg', 'image/svg+xml'],
  ['/client-icons/chatgpt.png', './public/client-icons/chatgpt.png', 'image/png'],
  ['/client-icons/claude-code.png', './public/client-icons/claude-code.png', 'image/png'],
  ['/client-icons/codex.png', './public/client-icons/codex.png', 'image/png'],
  ['/client-icons/deepseek.svg', './public/client-icons/deepseek.svg', 'image/svg+xml'],
  ['/client-icons/doubao.png', './public/client-icons/doubao.png', 'image/png'],
  ['/client-icons/kimi.png', './public/client-icons/kimi.png', 'image/png'],
  ['/client-icons/opencode.png', './public/client-icons/opencode.png', 'image/png'],
  ['/client-icons/workbuddy.svg', './public/client-icons/workbuddy.svg', 'image/svg+xml'],
  ['/configuration.js', './public/configuration.js', 'text/javascript'],
  ['/getting-started.js', './public/getting-started.js', 'text/javascript'],
  ['/configuration-updates.js', './public/configuration-updates.js', 'text/javascript'],
  ['/configuration-software.js', './public/configuration-software.js', 'text/javascript'],
  ['/configuration-software.css', './public/configuration-software.css', 'text/css'],
  ['/configuration-mcp.js', './public/configuration-mcp.js', 'text/javascript'],
  ['/configuration-transfer.js', './public/configuration-transfer.js', 'text/javascript'],
  ['/configuration-primary.js', './public/configuration-primary.js', 'text/javascript'],
  ['/primary-overview.js', './public/primary-overview.js', 'text/javascript'],
  ['/primary-overview.css', './public/primary-overview.css', 'text/css'],
  ['/workspace-copy.js', './public/workspace-copy.js', 'text/javascript'],
  ['/copy-selection.js', './public/copy-selection.js', 'text/javascript'],
  ['/copy-tasks.js', './public/copy-tasks.js', 'text/javascript'],
  ['/task-history.js', './public/task-history.js', 'text/javascript'],
  ['/search-model.js', './public/search-model.js', 'text/javascript'],
  ['/search-page.js', './public/search-page.js', 'text/javascript'],
  ['/copy-receiver.html', './public/copy-receiver.html', 'text/html'],
  ['/copy-receiver.js', './public/copy-receiver.js', 'text/javascript'],
  ['/configuration.css', './public/configuration.css', 'text/css'],
  ['/app.css', './public/app.css', 'text/css'],
  ['/voice-hold.css', './public/voice-hold.css', 'text/css'],
  ['/quick-settings.css', './public/quick-settings.css', 'text/css'],
  ['/quick-settings.js', './public/quick-settings.js', 'text/javascript'],
  ['/setting-controls.js', './public/setting-controls.js', 'text/javascript'],
  ['/landing.css', './public/landing.css', 'text/css'],
  ['/guide.html', './public/guide.html', 'text/html'],
  ['/changelog.html', './public/changelog.html', 'text/html'],
  ['/community.html', './public/community.html', 'text/html'],
  ['/app.js', './public/app.js', 'text/javascript'],
  ['/entry.js', './public/entry.js', 'text/javascript'],
  ['/desktop-refresh.js', './public/desktop-refresh.js', 'text/javascript'],
  ['/conversation-activity.js', './public/conversation-activity.js', 'text/javascript'],
  ['/activity-threads.js', './public/activity-threads.js', 'text/javascript'],
  ['/activity-access.html', './public/activity-access.html', 'text/html'],
  ['/activity-access.js', './public/activity-access.js', 'text/javascript'],
  ['/conversation-selection.js', './public/conversation-selection.js', 'text/javascript'],
  ['/i18n.js', './public/i18n.js', 'text/javascript'],
  ['/translator.js', './public/translator.js', 'text/javascript'],
  ['/remote-control.js', './public/remote-control.js', 'text/javascript'],
  ['/remote-video.js', './public/remote-video.js', 'text/javascript'],
  ['/send-queue.js', './public/send-queue.js', 'text/javascript'],
  ['/error-text.js', './public/error-text.js', 'text/javascript'],
  ['/usage-circles.js', './public/usage-circles.js', 'text/javascript'],
  ['/pool-accounts.js', './public/pool-accounts.js', 'text/javascript'],
  ['/operation-log.js', './public/operation-log.js', 'text/javascript'],
  ['/local-journal.js', './public/local-journal.js', 'text/javascript'],
  ['/journal-view.js', './public/journal-view.js', 'text/javascript'],
  ['/task-review.js', './public/task-review.js', 'text/javascript'],
  ['/desktop-windows.js', './public/desktop-windows.js', 'text/javascript'],
  ['/desktop-dialog.js', './public/desktop-dialog.js', 'text/javascript'],
  ['/chatgpt.js', './public/chatgpt.js', 'text/javascript'],
  ['/chatgpt-login.js', './public/chatgpt-login.js', 'text/javascript'],
  ['/chatgpt-page.js', './lib/chatgpt-page.mjs', 'text/javascript'],
  ['/message.js', './public/message.js', 'text/javascript'],
  ['/turns.js', './public/turns.js', 'text/javascript'],
  ['/markdown-math.js', './public/markdown-math.js', 'text/javascript'],
  ['/questions.js', './public/questions.js', 'text/javascript'],
  ['/pairing.js', './public/pairing.js', 'text/javascript'],
  ['/machines.js', './public/machines.js', 'text/javascript'],
  ['/machine-directory.js', './public/machine-directory.js', 'text/javascript'],
  ['/speech-text.js', './public/speech-text.js', 'text/javascript'],
  ['/speech-numbers.js', './public/speech-numbers.js', 'text/javascript'],
  ['/speech-consensus.js', './public/speech-consensus.js', 'text/javascript'],
  ['/speech-arbitration.js', './public/speech-arbitration.js', 'text/javascript'],
  ['/speech-intent.js', './public/speech-intent.js', 'text/javascript'],
  ['/speech-lite.js', './public/speech-lite.js', 'text/javascript'],
  ['/speech-lite-model.js', './public/speech-lite-model.js', 'text/javascript'],
  ['/speech-format.js', './public/speech-format.js', 'text/javascript'],
  ['/speech-tools.js', './public/speech-tools.js', 'text/javascript'],
  ['/voice.js', './public/voice.js', 'text/javascript'],
  ['/voice-stream.js', './public/voice-stream.js', 'text/javascript'],
  ['/phone-speech.js', './public/phone-speech.js', 'text/javascript'],
  ['/speech-strategy.js', './public/speech-strategy.js', 'text/javascript'],
  ['/voice-settings.js', './public/voice-settings.js', 'text/javascript'],
  ['/offline-dictation.js', './public/offline-dictation.js', 'text/javascript'],
  ['/speech-recovery.js', './public/speech-recovery.js', 'text/javascript'],
  ['/voice-focus.js', './public/voice-focus.js', 'text/javascript'],
  ['/voice-worklet.js', './public/voice-worklet.js', 'text/javascript'],
  ['/tts-controls.js', './public/tts-controls.js', 'text/javascript'],
  ['/tts-player.js', './public/tts-player.js', 'text/javascript'],
  ['/host-tts-player.js', './public/tts-player.js', 'text/javascript'],
  ['/tts-request.js', './public/tts-request.js', 'text/javascript'],
  ['/attachment-types.js', './public/attachment-types.js', 'text/javascript'],
  ['/attachment-drop.js', './public/attachment-drop.js', 'text/javascript'],
  ['/reference-suggestions.js', './public/reference-suggestions.js', 'text/javascript'],
  ['/task-panels.js', './public/task-panels.js', 'text/javascript'],
  ['/task-complete.mp3', './assets/酱酱.mp3', 'audio/mpeg'],
  ['/notifications.js', './public/notifications.js', 'text/javascript'],
  ['/workspace-files.js', './public/workspace-files.js', 'text/javascript'],
  ['/workspace-document.js', './public/workspace-document.js', 'text/javascript'],
  ['/workspace-preview.js', './public/workspace-preview.js', 'text/javascript'],
  ['/video-player.js', './public/video-player.js', 'text/javascript'],
  ['/hls-light.js', './public/hls-light.js', 'text/javascript'],
  ['/preview-drawer.js', './public/preview-drawer.js', 'text/javascript'],
  ['/preview-zoom.js', './public/preview-zoom.js', 'text/javascript'],
  ['/workspace-html.js', './public/workspace-html.js', 'text/javascript'],
  ['/workspace-web.js', './public/workspace-web.js', 'text/javascript'],
  ['/process-manager.js', './public/process-manager.js', 'text/javascript'],
  ['/workspace-runner.html', './public/workspace-runner.html', 'text/html; charset=utf-8'],
  ['/sheet-worker.js', './public/sheet-worker.js', 'text/javascript'],
  ['/vendor/xlsx.js', './node_modules/@e965/xlsx/dist/xlsx.full.min.js', 'text/javascript'],
  ['/workspace-download.js', './public/workspace-download.js', 'text/javascript'],
  ['/workspace-link.js', './public/workspace-link.js', 'text/javascript'],
  ['/web-terminal.js', './public/web-terminal.js', 'text/javascript'],
  ['/terminal-shortcuts.js', './public/terminal-shortcuts.js', 'text/javascript'],
  ['/xterm.js', './public/xterm.js', 'text/javascript'],
  ['/xterm-fit.js', './public/xterm-fit.js', 'text/javascript'],
  ['/xterm.css', './public/xterm.css', 'text/css'],
  ['/share-export.js', './public/share-export.js', 'text/javascript'],
  ['/share-links.js', './public/share-links.js', 'text/javascript'],
  ['/share-render.css', './public/share-render.css', 'text/css'],
  ['/thread-handoff.js', './public/thread-handoff.js', 'text/javascript'],
  ['/pet.js', './public/pet.js', 'text/javascript'],
  ['/pet-seated.js', './public/pet-seated.js', 'text/javascript'],
  ['/pet-jiangxue-0.webp', './public/pet-jiangxue-0.webp', 'image/webp'],
  ['/pet-jiangxue-1.webp', './public/pet-jiangxue-1.webp', 'image/webp'],
  ['/pet-jiangxue-2.webp', './public/pet-jiangxue-2.webp', 'image/webp'],
  ['/pet-luxian-0.webp', './public/pet-luxian-0.webp', 'image/webp'],
  ['/pet-luxian-1.webp', './public/pet-luxian-1.webp', 'image/webp'],
  ['/pet-luxian-2.webp', './public/pet-luxian-2.webp', 'image/webp'],
  ['/pet-studio.js', './public/pet-studio.js', 'text/javascript'],
  ['/icons.js', './public/icons.js', 'text/javascript'],
  ['/tunnel-crypto.mjs', './lib/tunnel-crypto.mjs', 'text/javascript'],
  ['/tunnel-mux.mjs', './lib/tunnel-mux.mjs', 'text/javascript'],
  ['/relay-origins.mjs', './lib/relay-origins.mjs', 'text/javascript'],
  ['/relay-client.mjs', './lib/relay-client.mjs', 'text/javascript'],
  ['/relay-transport.js', './public/relay-transport.js', 'text/javascript'],
  ['/sw.js', './public/sw.js', 'text/javascript'],
  ['/manifest.json', './public/manifest.json', 'application/manifest+json'],
  ['/morai-icon.svg', './public/morai-icon.svg', 'image/svg+xml'],
  ['/morai-icon-192.png', './public/morai-icon-192.png', 'image/png'],
  ['/morai-icon-512.png', './public/morai-icon-512.png', 'image/png'],
  ['/vendor/marked.js', import.meta.resolve('marked'), 'text/javascript'],
  ['/vendor/dompurify.js', import.meta.resolve('dompurify'), 'text/javascript'],
  ['/vendor/html2canvas-pro.js', './node_modules/html2canvas-pro/dist/html2canvas-pro.esm.js', 'text/javascript'],
  ['/vendor/jsqr.js', import.meta.resolve('jsqr'), 'text/javascript'],
  ['/vendor/highlight.js', './node_modules/@highlightjs/cdn-assets/es/highlight.min.js', 'text/javascript'],
  ...highlightAssets.map(([route, file]) => [route, file, 'text/javascript']),
  ['/vendor/katex/katex.mjs', new URL('katex.mjs', katexRoot), 'text/javascript'],
  ['/vendor/katex/katex.css', new URL('katex.min.css', katexRoot), 'text/css'],
  ...readdirSync(new URL('fonts/', katexRoot)).filter(name => name.endsWith('.woff2'))
    .map(name => [`/vendor/katex/fonts/${name}`, new URL(`fonts/${name}`, katexRoot), 'font/woff2'])
].map(([path, source, type]) => {
  if (typeof source === 'string' && source.startsWith('./public/')) publicPaths.set(path, source.slice(2));
  const body = readFileSync(new URL(source, import.meta.url));
  return [path, { type: type.startsWith('text/') ? `${type}; charset=utf-8` : type, body, gzip: gzipSync(body) }];
}));
for (const [route, body, type] of previewAssets()) staticFiles.set(route, { type, body, gzip: gzipSync(body) });
staticFiles.set('/vendor/l2d.js', {
  type: 'text/javascript; charset=utf-8',
  body: l2dVendor.moduleBytes,
  gzip: gzipSync(l2dVendor.moduleBytes)
});
staticFiles.set('/vendor/l2d-cubism2.js', {
  type: 'text/javascript; charset=utf-8',
  body: l2dVendor.cubism2Bytes,
  gzip: gzipSync(l2dVendor.cubism2Bytes)
});

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

function logEvent(endpoint, description) {
  console.log(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${endpoint.label} ${description}`);
}

function serveStatic(request, response, file) {
  const acceptsGzip = request.headers['accept-encoding']?.split(',').some(encoding => {
    const [name, quality] = encoding.trim().split(';');
    return name.trim() === 'gzip' && (quality === undefined || Number(quality.split('=')[1]) > 0);
  });
  const payload = acceptsGzip ? file.gzip : file.body;
  const headers = { 'Content-Type': file.type, 'Content-Length': payload.length, Vary: 'Accept-Encoding' };
  if (acceptsGzip) headers['Content-Encoding'] = 'gzip';
  response.writeHead(200, headers);
  response.end(payload);
}

function serveToolMedia(request, response, media) {
  const { mime, bytes } = media;
  const headers = { 'Content-Type': mime, 'Accept-Ranges': 'bytes' };
  if (!request.headers.range) {
    response.writeHead(200, { ...headers, 'Content-Length': bytes.length });
    return response.end(bytes);
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
  const start = match?.[1] ? Number(match[1]) : Math.max(0, bytes.length - Number(match?.[2]));
  const end = match?.[1] && match?.[2] ? Math.min(bytes.length - 1, Number(match[2])) : bytes.length - 1;
  if (!match || !Number.isSafeInteger(start) || start > end) {
    response.writeHead(416, { 'Content-Range': `bytes */${bytes.length}` });
    return response.end();
  }
  response.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${bytes.length}`, 'Content-Length': end + 1 - start });
  response.end(bytes.subarray(start, end + 1));
}

function checkBodyLength(request, limit) {
  if (Number(request.headers['content-length']) > limit) {
    request.resume();
    throw Object.assign(new Error('上传内容超过大小限制。'), { status: 413 });
  }
}

async function uploadAttachment(request, threadId, name) {
  try {
    return await uploads.upload(threadId, name, limit => {
      checkBodyLength(request, limit);
      return request.iterator({ destroyOnReturn: false });
    });
  } finally {
    // Drain rejected chunked uploads so the client can still read the error.
    if (!request.readableEnded) request.resume();
  }
}

async function readBody(request, limit) {
  checkBodyLength(request, limit);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) {
      request.resume();
      throw Object.assign(new Error('上传内容超过大小限制。'), { status: 413 });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request, limit = 32_000) {
  return JSON.parse((await readBody(request, limit)).toString());
}

// A quick return to a thread should share the same history read, including an
// in-flight app-server process. Keep no strong reference to discarded histories.
const recentDesktopPages = new Map();

async function savedPage(track, cursor, row = findThread(track.id)) {
  if (!row) return;
  const file = !cursor && row.rollout_path && await stat(row.rollout_path).catch(() => null);
  const revision = file && `${row.rollout_path}:${file.mtimeMs}:${file.size}:${row.name || row.title || ''}`;
  const key = cursor ?? '';
  track.historyPages ??= new Map();
  const cached = track.historyPages.get(key);
  if (cached && !cached.failed && (cursor || (revision ? cached.revision === revision : Date.now() - cached.at < 4000))) return cached.read;
  if (cdp && revision) {
    const recent = recentDesktopPages.get(track.id)?.deref();
    if (recent?.revision === revision && !recent.failed && Date.now() - recent.at < 30_000) {
      track.historyPages.set(key, recent);
      return recent.read;
    }
  }
  const pageOptions = { limit: 8, cursor };
  const reading = desktopHistory ? desktopHistory.read(track.id, pageOptions) :
    appServer(request => readCodexTurnPage(request, track.id, pageOptions));
  const read = reading.catch(error => {
    if (!shared || error.code !== 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') throw error;
    return appServer(request => readCodexTurnPage(request, track.id, { limit: 8, cursor, itemsView: 'summary' }));
  }).then(async page => {
    const inputs = new Map();
    if (cdp || track.writerDesktop) {
      for (const turn of page.turns) {
        for (const item of turn.items ?? []) {
          if (item.type !== 'userMessage' && item.type !== 'steeringUserMessage') continue;
          const content = item.content ?? item.input;
          if (Array.isArray(content)) inputs.set(content, await uploads.savedUserInput(track.id, content));
        }
      }
    }
    const view = projectTurns(page.turns, content => inputs.get(content) ?? uploads.publicUserInput(track.id, content));
    const activity = threadActivity(row.rollout_path);
    view.turns = recordedTurnStatuses(view.turns, activity);
    for (const turn of view.turns) turn.saved = true;
    return { ...page, view, activity, title: row.name || row.title };
  }).catch(error => {
    entry.failed = true;
    if (track.historyPages.get(key)?.read === read) track.historyPages.delete(key);
    if (recentDesktopPages.get(track.id)?.deref()?.read === read) recentDesktopPages.delete(track.id);
    throw error;
  });
  track.historyPages.delete(key);
  const entry = { read, revision, at: Date.now() };
  track.historyPages.set(key, entry);
  if (cdp && revision) {
    recentDesktopPages.delete(track.id);
    recentDesktopPages.set(track.id, new WeakRef(entry));
    if (recentDesktopPages.size > 8) recentDesktopPages.delete(recentDesktopPages.keys().next().value);
  }
  if (track.historyPages.size > 4) track.historyPages.delete(track.historyPages.keys().next().value);
  return read;
}

async function savedReplyItem(track, id) {
  const recent = track.savedHistory && loadedReplyItem(track.savedHistory, id);
  if (recent) return recent;
  const cursor = track.historyItemPages?.get(id);
  if (cursor === undefined) return;
  const page = await savedPage(track, cursor);
  return page && loadedReplyItem(page, id);
}

async function refreshSavedHistory(track) {
  if (track.readingSaved || Date.now() < (track.nextSavedRead ?? 0)) return;
  track.readingSaved = true;
  track.nextSavedRead = Date.now() + 2500;
  try {
    const page = await savedPage(track);
    if (page && page !== track.savedHistory && tracks.get(track.id) === track) {
      track.savedHistory = page;
      push(track);
    }
  } catch { /* Continue streaming live state while the saved history is unavailable. */ }
  finally { track.readingSaved = false; }
}

function listCodexSubagents(parentId) {
  return threadCatalog()?.listSubagents(parentId) ?? [];
}

async function revealWorkspaceFolder(request, response, endpoint, cookies, cwd) {
  const body = await readJson(request, 8192);
  if (!access.endpoints.includes(endpoint) || !hasManagementAccess(cookies, endpoint, request)) {
    return json(response, 403, { error: '请先解锁配置中心，再在电脑上打开文件夹。' });
  }
  if (!cwd || typeof body?.path !== 'string') return json(response, 400, { error: '工作区目录无效。' });
  const folder = workspaceDirectoryPath(cwd, body.path);
  const program = process.platform === 'win32' ? join(process.env.SystemRoot, 'explorer.exe') : '/usr/bin/open';
  await new Promise((resolve, reject) => {
    const child = spawn(program, [folder], { stdio: 'ignore', shell: false });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  return json(response, 200, { ok: true });
}

function webOwner(request) {
  return isInternalRelayRequest(request) ? 'relay:' + request.headers['x-morai-remote-device'] : 'direct:' + request.headers.host;
}

// The local-only listener gets a new OS port on each start.
function shareOwner(request) {
  if (localOnly && !isInternalRelayRequest(request) && request.headers.host === '127.0.0.1:' + port) return 'direct:loopback';
  return webOwner(request);
}

function validDirectShare(owner) {
  return owner === 'direct:loopback' ? localOnly : access.byHost.has(owner.slice(7).toLowerCase());
}

function stopRelayWeb(deviceId) {
  workspaceWeb.close(owner => deviceId === undefined ? owner.startsWith('relay:') : owner === 'relay:' + deviceId);
  shareLinks.close((owner, origin) => deviceId === undefined ? Boolean(origin) || owner.startsWith('relay:') : owner === 'relay:' + deviceId);
}

function protectedWebPorts() {
  const endpoints = [cdp?.endpoint, controlEndpoint, options['antigravity-cdp'], process.env.MORAI_SHARED_APP_SERVER_URL];
  return [port, ...endpoints.filter(url => url && URL.canParse(url)).map(url => Number(new URL(url).port))];
}

async function startWorkspaceWeb(thread, request, response) {
  if (!thread?.cwd) return json(response, 404, { error: '该会话未绑定本地工作区目录。' });
  return startProjectWeb(request, response, { cwd: thread.cwd });
}

// Without a thread only a loopback HTTP service can be opened. Never take
// a filesystem root from the client, even when it supplies a file as well.
async function startProjectWeb(request, response, { cwd, loopback = false }) {
  const project = await readJson(request, 16384);
  if (!cwd && (project?.file != null || !Number.isInteger(project?.port))) {
    return json(response, 400, { error: '请选择有效的本机 HTTP 项目端口。' });
  }
  if (isInternalRelayRequest(request)) {
    const restricted = !relayConfig.policy.allowTerminal || !relayConfig.policy.allowRemoteControl;
    if (restricted && (project?.file == null || project.mode === 'lan' || project.mode === 'share' && project.scope === 'lan')) {
      return json(response, 403, { error: '电脑端已限制远程控制，无法共享项目端口。' });
    }
    if (project?.webLan && (restricted || !relayConfig.enableP2p)) delete project.webLan;
  }
  const blocked = protectedWebPorts();
  if (project?.mode === 'share') {
    return json(response, 200, await shareLinks.create(shareOwner(request), project, { cwd, blocked }));
  }
  return json(response, 200, await workspaceWeb.start(webOwner(request), cwd, project, blocked, loopback));
}

const threadFiles = createThreadFileAccess({ privateDirs, store: join(moraiData, 'file-access.json') });
const fileThreadKey = (provider, id) => JSON.stringify([provider?.id || 'codex', id]);
function fileAccessOwner(request, endpoint, cookies) {
  if (isInternalRelayRequest(request)) {
    if (request.headers['x-morai-update-owner'] !== '1' || !request.headers['x-morai-remote-device']) return;
    return webOwner(request);
  }
  if (longPairing?.revision && hasManagementAccess(cookies, endpoint, request)) return 'direct:' + longPairing.revision;
}

async function serveWorkspaceFileRoute(thread, home, searchParams, request, response, { endpoint, cookies, provider, id = thread?.id }) {
  const path = searchParams.get('path') || '';
  const previewOnly = searchParams.get('preview') === '1' && searchParams.get('kind') !== '1';
  const { root, relPath, visualization, temporary, external, permission } = thread && id && isAbsolute(path) && !codexVisualizationPath(path)
    ? await threadFiles.lookup(fileThreadKey(provider, id), path, async (remember, found) => {
      const track = !provider && tracks.get(id);
      if (provider) {
        try { remember(provider.followUpItems?.(id)); } catch { /* A download may outlive the open conversation. */ }
      } else if (track) remember(view(track).items);
      if (!found() && !thread.rollout_path) {
        const page = provider ? await provider.readHistoryPage(id) : (await savedPage(track || { id }, undefined, thread))?.view;
        remember(page?.items);
      }
    }, thread.rollout_path, { owner: fileAccessOwner(request, endpoint, cookies), preview: previewOnly }) : resolveThreadFile(thread, home, path);
  if (permission) return json(response, 403, { code: 'FILE_ACCESS_REQUIRED', error: '请先授权读取这个文件。', permission });
  if (searchParams.get('kind') === '1') return json(response, 200, readWorkspaceFileInfo(root, relPath, { kindOnly: true }));
  if (!relPath) return json(response, 400, { error: '请提供文件路径。' });
  if (previewOnly) {
    const preview = readWorkspaceFilePreview(root, relPath);
    if (preview.kind === 'video') preview.adaptiveVideo = true;
    if (visualization) preview.visualization = true;
    if (temporary || external) {
      if (temporary) preview.temporary = true;
      if (external) preview.external = true;
      preview.relPath = preview.name;
    }
    return json(response, 200, preview);
  }
  if (searchParams.has('__morai_hls') && !searchParams.has('download')) {
    return serveFileVideo(request, response, readWorkspaceFileInfo(root, relPath));
  }
  return streamWorkspaceFile(root, relPath, request, response, searchParams.get('download') === '1');
}

function isCodexTrackActive(track) {
  if (!track) return false;
  if (cdp || track.writerDesktop) {
    const snapshot = track.cdpView;
    return Boolean(snapshot?.active && !track.savedHistory?.view.turns.some(turn =>
      turn.id === snapshot.turnId && turn.status === 'failed'));
  }
  return Boolean(track.managed && track.state?.managedTurnId);
}

function appendDeferredCodex(result, threadId) {
  const deferred = deferredCodexSends.get(threadId);
  if (!deferred?.length || !result) return result;
  const active = Boolean(result.active);
  return {
    ...result,
    turns: [
      ...(result.turns ?? []),
      ...deferred.map(entry => ({ id: entry.id, status: 'pending', saved: false, queued: true }))
    ],
    items: [
      ...(result.items ?? []),
      ...deferred.map(entry => ({
        id: entry.id,
        turnId: entry.id,
        kind: 'userMessage',
        text: entry.displayText,
        timestamp: entry.timestamp,
        queueState: 'queued',
        queueStatus: entry.blocked || (active ? '已排队 · 等待当前回复完成' : '正在发送…'),
        queueAction: entry.blocked ? 'retry' : undefined,
        requestId: entry.clientId,
        canCancel: true,
        canPromote: active || Boolean(entry.blocked)
      }))
    ]
  };
}

function view(track) {
  const row = findThread(track.id);
  const next = { ...baseView(track, row), ...(row?.cwd ? { cwd: row.cwd } : {}) };
  next.title = codexThreadTitle(row, track.cdpView?.title || next.title);
  return appendDeferredCodex(next, track.id);
}

function baseView(track, row) {
  const saved = track.savedHistory;
  const savedActive = saved?.activity.running && saved.view.turns.at(-1)?.status !== 'failed';
  const activity = threadActivity(row?.rollout_path);
  const history = saved ? { historyCursor: saved.cursor } : {};
  if (cdp || track.writerDesktop) {
    const snapshot = track.cdpView;
    const live = snapshot?.items?.length ? { ...snapshot, items: snapshot.items.map(item => {
      if (item.kind !== 'userMessage') return item;
      const { text, attachments } = uploads.publicUserInput(track.id, [{ type: 'text', text: item.text }]);
      return attachments.length ? { ...item, ...questionReplyView(text), attachments } : item;
    }) } : snapshot;
    const feed = appendDesktopMessages(saved?.view, live);
    const items = feed?.items?.map(item => {
      const input = item.kind === 'userMessage' && track.cdpAttachments?.get(item.id);
      return input && !item.attachments?.length ? { ...item, ...input } : item;
    });
    const questions = (live?.questions ?? []).concat(pendingQuestions({ id: track.id }, saved?.turns ?? [], false))
      .filter(group => !track.answered.has(group.key));
    return { threadId: track.id, cdp: true, shared: Boolean(shared), connection: 'connecting', ...live,
      active: isCodexTrackActive(track),
      tokenUsage: live?.tokenUsage ?? activity.tokenUsage, ...history, questions,
      mcpServers: readCodexMcpServers(row?.cwd), mcpSource: 'client',
      resultAt: activity.resultAt, subagentCount: listCodexSubagents(track.id).length,
      goalEditable: live?.connection === 'live' && live.goal !== undefined,
      ...(feed ? { turns: feed.turns, items } : {}),
      ...(saved ? { title: saved.title || live?.title,
        ...(live?.connection !== 'live' ? { connection: 'history', active: savedActive } : {}) } : {}) };
  }
  const subscription = shared ? {
    shared: true, reconnecting: !track.managed, error: track.error, writerReconnect: Boolean(track.writerConflict)
  } : {};
  if (!track.state) {
    const attempt = activations.get(track.id);
    const opening = attempt && !attempt.failed && attempt.until > Date.now();
    const activation = opening || managed.pending(track.id) ? 'opening' : track.needsActivation ? 'available' : undefined;
    return { connection: saved ? 'history' : track.waiting, threadId: track.id, error: track.error, activation,
      mcpServers: readCodexMcpServers(row?.cwd), mcpSource: 'client',
      resultAt: activity.resultAt, subagentCount: listCodexSubagents(track.id).length,
      ...(saved ? { ...saved.view, title: saved.title, active: savedActive } : {}), ...subscription, ...history };
  }
  const live = Boolean(track.managed && !track.state.readOnly);
  const data = transcript(track.state, content => uploads.publicUserInput(track.id, content), track.managed, track.managed);
  const feed = mergeSavedTurns(saved?.view, data);
  return {
    connection: live ? 'live' : 'history', managed: track.managed,
    suggestedReply: live ? track.suggestedReply : undefined,
    activation: !live ? managed.pending(track.id) ? 'opening' : shared ? undefined : 'available' : undefined,
    threadId: track.id, revision: track.revision, ...data, ...feed, tokenUsage: data.tokenUsage ?? activity.tokenUsage,
    turns: recordedTurnStatuses(feed.turns, activity), ...history,
    mcpServers: readCodexMcpServers(row?.cwd), mcpSource: 'client',
    resultAt: activity.resultAt, subagentCount: listCodexSubagents(track.id).length,
    ...subscription,
    collaborationMode: track.desktopIndicators?.collaborationMode ?? data.collaborationMode,
    goal: track.desktopIndicators?.goal === undefined ? data.goal : track.desktopIndicators.goal,
    goalEditable: live && track.desktopIndicators?.goal !== undefined,
    otherRequests: Math.max(data.otherRequests ?? 0, track.desktopRequests ?? 0),
    ...(shared ? { approvalResult: track.state.approvalResult } : {}),
    ...(track.managed ? { turnId: track.state.managedTurnId, active: Boolean(track.state.managedTurnId) } : {}),
    questions: data.questions.filter(group => !track.answered.has(group.key)),
    approvals: data.approvals.filter(request => !track.decided.has(request.id))
  };
}

async function recommendFor(threadId) {
  const track = tracks.get(threadId);
  if (!track?.clients.size) throw Object.assign(new Error('请先打开这条会话。'), { status: 409 });
  const state = view(track);
  if (state.connection !== 'live' || state.canSend === false) throw Object.assign(new Error('请先连接这条会话。'), { status: 409 });
  return recommendFrom('codex', threadId, followUpContext(state.items), codexHome);
}

const followUpTasks = new Map();

async function recommendFrom(agent, threadId, context, home) {
  if (!context.length) throw Object.assign(new Error('有会话内容后才能生成追问。'), { status: 400 });
  if (!home) return localFollowUps(context);
  const key = JSON.stringify([agent, threadId]);
  const source = createHash('sha256').update(JSON.stringify(context)).digest('hex');
  const previous = followUpTasks.get(key);
  if (previous?.source === source) return previous.promise;
  if (previous?.running || recommending >= 2) {
    throw Object.assign(new Error('正在生成追问，请稍后再试。'), { status: 429 });
  }
  const task = { source, running: true };
  followUpTasks.set(key, task);
  recommending++;
  task.promise = generateFollowUps(codexBinary, home, context).catch(error => {
    followUpTasks.delete(key);
    console.warn('推荐追问生成失败', typeof error.code === 'string' || typeof error.code === 'number' ? error.code : error.name);
    throw Object.assign(new Error('暂时无法生成追问，请确认电脑上的 Codex 可以正常回复后重试。'), { status: 503 });
  }).finally(() => {
    task.running = false;
    recommending--;
    const timer = setTimeout(() => {
      if (followUpTasks.get(key) === task) followUpTasks.delete(key);
    }, 60_000);
    timer.unref();
  });
  return task.promise;
}

function updateManaged(id, state, failure) {
  const track = tracks.get(id);
  if (!observing(track)) return;
  if (!state && shared) {
    track.managed = false;
    if (track.state) track.state = { ...track.state, requests: [] };
    const { phase = '接收会话更新', error } = failure ?? {};
    const detail = error?.message.replace(/\s+/g, ' ').slice(0, 240);
    const providerMismatch = error?.data?.type === 'modelProviderMismatch' || /model.provider.*mismatch/i.test(detail ?? '');
    const writer = /active writer|writer lock/i.test(detail ?? '');
    track.writerConflict = writer && Boolean(remoteDesktop) && mayOpenDesktop;
    track.error = providerMismatch ? '此会话的模型提供商与当前 Codex 配置不同。当前可以查看历史和连接能力。' :
      writer ? '这条会话由另一个 Codex 进程写入，MORAI 正在查找可操作此会话的本机连接。' :
      `共享会话在「${phase}」时未能接通，MORAI 正在重试。`;
    const diagnostic = [phase, error?.code, detail].filter(Boolean).join(' · ');
    if (diagnostic !== track.lastFailure) {
      console.warn(`共享订阅 ${id.slice(0, 8)} · ${diagnostic}`);
      track.lastFailure = diagnostic;
    }
    track.waiting = 'waiting';
    track.failures = (track.failures ?? 0) + 1;
    clearTimeout(track.retryTimer);
    const wait = track.writerConflict ? 500 : providerMismatch || writer ? 30_000 :
      Math.min(20_000, 1500 * 2 ** Math.min(track.failures - 1, 4));
    track.retryTimer = setTimeout(() => void follow(track), wait + Math.floor(Math.random() * 250));
    push(track);
    return;
  }
  clearTimeout(track.retryTimer);
  track.writerConflict = false;
  track.writerDesktop = false;
  track.failures = 0;
  track.lastFailure = undefined;
  track.error = undefined;
  if (state?.historyPending && track.state?.turns?.length && !state.turns.length) {
    state = { ...state, turns: track.state.turns };
  }
  track.state = state ?? (track.state && { ...track.state, requests: [] });
  track.managed = Boolean(state);
  track.historyRevision = null;
  track.revision = (track.revision ?? 0) + 1;
  push(track);
  if (!state) void followHistory(track);
}

async function sharedHistory(track) {
  if (track.state || track.preview) return;
  track.preview = (async () => {
    const row = findThread(track.id);
    if (!row) return;
    const turns = await appServer(request => readCodexTurns(request, track.id, { itemsView: 'summary' }));
    if (tracks.get(track.id) !== track || track.state) return;
    track.state = { title: row.name || row.title, cwd: row.cwd, turns };
    track.revision = (track.revision ?? 0) + 1;
    push(track);
  })();
  try { await track.preview; }
  catch { /* The live subscription reports its own status. */ }
  finally { track.preview = undefined; }
}

function push(track, immediate = false) {
  if (!isCodexTrackActive(track) && deferredCodexSends.get(track.id)?.length) {
    void drainDeferredCodex(track.id);
  }
  if (track.pendingPush && !immediate) return;
  function flush() {
    track.pendingPush = null;
    const event = stateEvent(track);
    for (const client of track.clients) {
      if (client.writableEnded) continue;
      if (!client.writableNeedDrain) {
        client.write(event);
      } else if (!track.backpressure.has(client)) {
        // Send only the latest snapshot after the phone catches up.
        track.backpressure.add(client);
        client.once('drain', () => {
          track.backpressure.delete(client);
          if (track.clients.has(client) && !client.writableEnded) client.write(stateEvent(track));
        });
      }
    }
  }
  if (immediate) {
    clearTimeout(track.pendingPush);
    flush();
  } else track.pendingPush = setTimeout(flush, 65);
}

function stateEvent(track) {
  try {
    const state = view(track);
    onActivity(track, state);
    return `event: state\ndata: ${JSON.stringify(state)}\n\n`;
  } catch (error) {
    console.error(`会话快照生成失败 · ${track.id.slice(0, 8)}`, error);
    const waiting = { threadId: track.id, connection: 'waiting', reconnecting: true, error: '会话状态暂时不可用，正在重新连接。' };
    return `event: state\ndata: ${JSON.stringify(waiting)}\n\n`;
  }
}

function retry(track, error) {
  if (tracks.get(track.id) !== track || !observing(track)) return;
  clearTimeout(track.snapshotTimer);
  clearTimeout(track.retryTimer);
  track.state = null;
  track.error = error;
  track.waiting = 'waiting';
  push(track);
  track.retryTimer = setTimeout(() => void follow(track), 3000);
}

async function followHistory(track) {
  const stillFollowing = () => tracks.get(track.id) === track && observing(track) && !track.managed;
  const read = historyQueue.then(async () => {
    if (!stillFollowing()) return;
    const row = findThread(track.id);
    if (!row) throw new Error('会话已归档或移除。');
    const file = row.rollout_path && await stat(row.rollout_path).catch(() => null);
    const revision = file && JSON.stringify([row.rollout_path, file.mtimeMs, file.size, row.name, row.title]);
    if (track.state && revision && track.historyRevision === revision) return;
    const turns = await appServer(request => readCodexTurns(request, track.id));
    if (!stillFollowing()) return;
    track.historyRevision = revision;
    track.revision = (track.revision ?? 0) + 1;
    track.state = { title: row.name || row.title, cwd: row.cwd, turns };
    push(track);
  });
  historyQueue = read.catch(() => {});
  try {
    await read;
    if (stillFollowing()) track.retryTimer = setTimeout(() => void followHistory(track), 4000);
  } catch {
    if (stillFollowing()) retry(track, '暂时无法读取会话记录，正在重试。');
  }
}

async function followDesktopSuggestion(track) {
  const snapshot = await remoteDesktop.snapshot(track.id).catch(() => undefined);
  const reply = snapshot?.suggestedReply;
  const requests = snapshot?.otherRequests ?? 0;
  const indicators = snapshot && { collaborationMode: snapshot.collaborationMode, goal: snapshot.goal };
  if (tracks.get(track.id) !== track || !observing(track)) return;
  if (track.suggestedReply !== reply || track.desktopRequests !== requests ||
      JSON.stringify(track.desktopIndicators) !== JSON.stringify(indicators)) {
    track.suggestedReply = reply;
    track.desktopRequests = requests;
    track.desktopIndicators = indicators;
    push(track);
  }
  track.suggestionTimer = setTimeout(() => void followDesktopSuggestion(track), 1600);
}

async function follow(track) {
  const cycle = track.followCycle = Symbol();
  clearTimeout(track.retryTimer);
  let cdpConnection = cdp;
  let snapshot, issue, unavailable;
  if (!cdpConnection && track.writerConflict) {
    snapshot = await remoteDesktop.snapshot(track.id).catch(() => undefined);
    if (cycle !== track.followCycle) return;
    if (snapshot?.desktopPrompt) {
      track.writerDesktop = true;
      cdpConnection = remoteDesktop;
    } else if (snapshot && (snapshot.canSend || snapshot.active || snapshot.otherRequests || snapshot.approvals.length)) {
      if (Date.now() >= (track.nextOwnerCheck ?? 0)) {
        track.nextOwnerCheck = Date.now() + 5000;
        const request = await remoteDesktop.appRequester().catch(() => undefined);
        const info = await request?.('thread/read', { threadId: track.id, includeTurns: false }).catch(() => undefined);
        if (cycle !== track.followCycle) return;
        track.writerDesktop = info?.thread?.id === track.id && ['active', 'idle'].includes(info.thread.status?.type);
      }
      if (track.writerDesktop) cdpConnection = remoteDesktop;
    }
    if (!observing(track) || tracks.get(track.id) !== track || !track.writerConflict) return;
    if (!cdpConnection) {
      track.writerDesktop = false;
      track.nextOwnerCheck = undefined;
      track.cdpView = undefined;
      push(track);
    }
  }
  if (cdpConnection) {
    void refreshSavedHistory(track);
    let boundWindow, desktopSwitch;
    try {
      snapshot ??= await cdpConnection.snapshot(track.id, {
        windowClient: codexClients.owner(track.id),
        boundWindow: track.boundWindow,
        onWindow: page => { boundWindow = page; },
        onSwitch: id => { desktopSwitch = id; }
      });
    }
    catch (failure) { issue = failure.message; unavailable = failure.cdpDisconnected; }
    if (cycle !== track.followCycle || tracks.get(track.id) !== track || !observing(track)) return;
    if (boundWindow) {
      track.boundWindow = boundWindow;
      track.windowClosed = false;
      codexClients.bind(track.id, boundWindow);
    }
    const next = snapshot?.desktopPrompt ? {
      ...track.cdpView, ...snapshot, desktopSwitch: undefined, connection: 'history', active: false, suggestedReply: undefined,
      otherRequests: 0, activation: undefined, error: 'Codex 等待确认，请处理桌面弹窗。'
    } : snapshot ? { ...snapshot, connection: 'live' } : {
      ...track.cdpView, connection: track.cdpView?.items ? 'history' : 'waiting', active: false, suggestedReply: undefined,
      desktopPrompt: undefined, desktopSwitch, windowClosed: track.windowClosed,
      approvals: [], questions: [], otherRequests: 0, canSend: false, activation: 'available', cdpUnavailable: Boolean(unavailable), error: issue
    };
    if (JSON.stringify(next) !== JSON.stringify(track.cdpView)) {
      const changed = next.connection !== track.cdpView?.connection;
      track.cdpView = next;
      push(track, changed);
    }
    track.retryTimer = setTimeout(() => void follow(track), 850);
    return;
  }
  const owned = managed.state(track.id);
  if (owned) return updateManaged(track.id, owned);
  if (shared) {
    void sharedHistory(track);
    return managed.resume(track.id).catch(() => {});
  }
  return followHistory(track);
}

async function activateThread(threadId) {
  const track = tracks.get(threadId);
  if (!track?.clients.size) throw new Error('请先打开这条会话。');
  clearTimeout(track.retryTimer);
  const opening = managed.resume(threadId);
  push(track);
  return opening;
}

function codexClient(request, token) {
  return typeof token === 'string' && /^[a-f0-9]{32}$/.test(token) ? webOwner(request) + '/' + token : undefined;
}

const codexClients = createCodexWindowClients();
const codexDrafts = createCodexDrafts();
function watchCodexWindow(request, endpoint, params, threadId, response, draftAccess) {
  const client = codexClient(request, params.get('windowClient'));
  const stream = params.get('windowStream');
  const relay = isInternalRelayRequest(request);
  const device = relay ? relayDeviceStore.findById(request.headers['x-morai-remote-device']) : null;
  const platform = params.get('windowPlatform') || device?.platform;
  // A published HTTPS entrance can use a different port from the bridge.
  const origin = new URL(endpoint.origin);
  codexClients.watch(client, threadId, response, {
    draftAccess,
    stream: client && /^[a-f0-9]{32}$/.test(stream) ? stream : undefined,
    platform: ['android', 'ios-web', 'android-web', 'desktop-web'].includes(platform) ? platform : 'web',
    port: relay ? request.socket.localPort : Number(origin.port || (origin.protocol === 'https:' ? 443 : 80)),
    via: relay ? 'relay' : 'direct', device: device?.name
  });
  const track = tracks.get(threadId);
  if (track?.cdpView?.connection === 'live') codexClients.bind(threadId, track.boundWindow);
}
function codexWindowWriting(id) {
  if (!id) return false;
  const track = tracks.get(id);
  return Boolean(track?.writing || track?.sendHolds || sendingThreads.has(id) || drainingDeferredCodex.has(id) ||
    deferredCodexSends.get(id)?.length);
}
function codexWindowInUse(id, except) {
  return codexWindowWriting(id) || codexClients.inUse(id, except);
}

function codexWindowOptions(windowClient) {
  return { windowClient, isInUse: id => codexWindowInUse(id, windowClient),
    ensureNewCodex: desktopChatgpt.ensureNewCodex,
    windowLimit: windowClient && (() => codexClients.count(windowClient)) };
}

const desktopActivations = new Map();
const codexWindowPolicy = {
  count: () => codexClients.size,
  viewers: id => codexClients.viewers(id),
  activity: codexClients.activity,
  pending(id) {
    const track = tracks.get(id);
    return track && codexPendingAction(track.state, track);
  },
  bind: codexClients.bind,
  unbound: codexClients.unbound,
  bound(id) {
    const track = tracks.get(id);
    if (track?.cdpView?.connection === 'live') return track.boundWindow;
  },
  closed(id, page, number, mode) {
    const action = { force: '强制关闭', manual: '手动关闭', auto: '自动关闭' }[mode];
    console.log(`MORAI 端口 ${port} · ${action} Codex 窗口 #${number}`);
    const track = tracks.get(id);
    if (!track || track.boundWindow && track.boundWindow !== page) return;
    track.boundWindow = undefined;
    track.windowClosed = true;
    void follow(track);
  },
  running: id => (tracks.has(id) && isCodexTrackActive(tracks.get(id))) || threadActivity(findThread(id)?.rollout_path).running,
  inUse: id => codexWindowInUse(id) || desktopActivations.has(id)
};
const processes = createProcessManager({
  targets: desktopTargets, recovery: desktopRecovery, supervised,
  config: join(moraiData, 'process-guard.json'),
  windows: cdp && (async proc => {
    const endpoint = cdp.endpoint;
    if (!endpoint || proc?.port && endpoint !== 'http://127.0.0.1:' + proc.port) return;
    const pid = proc?.pid || await cdp.pid().catch(() => undefined);
    const state = await cdp.windows(codexWindowPolicy, { includeProcesses: true });
    if (endpoint === cdp.endpoint) return { ...state, pid, cdpPort: Number(new URL(endpoint).port) };
  })
});
async function activateCdpThread(threadId, body, response) {
  const track = tracks.get(threadId);
  const client = body?.windowClient;
  const subscribed = () => tracks.get(threadId) === track && Boolean(track?.clients.size) && !response?.destroyed &&
    (!client || codexClients.watching(client, threadId));
  if (!subscribed()) throw Object.assign(new Error('会话已切换。'), { status: 409 });
  if (body?.focusOnly === true) {
    // A foreground request must not navigate, create a window or fall back
    // to another thread if its live subscription changed in the meantime.
    const bound = track.boundWindow;
    if (client && !body.separateWindow) await remoteDesktop.focusThread(threadId, bound,
      () => subscribed() && track.boundWindow === bound && track.cdpView?.connection === 'live');
    return;
  }
  if (track.windowClosed && body?.reopenWindow !== true) {
    throw Object.assign(new Error('此 Codex 窗口已关闭，点击重试可重新打开。'), { status: 409, code: 'THREAD_WINDOW_REQUIRED' });
  }
  const binding = desktopBindings?.current();
  const modeOnly = !binding && body?.recoverModeOnly === true;
  // A live transcript has many subscribers. Opening it on one terminal
  // must not cancel another terminal's pending navigation to the same ID.
  const activations = desktopActivations.get(threadId) ?? new Map();
  const previous = activations.get(binding?.id);
  if (previous?.track === track && (modeOnly || !previous.modeOnly)) {
    previous.waiters.add(subscribed);
    return previous.promise;
  }
  const entry = { track, modeOnly, waiters: new Set([subscribed]) };
  activations.set(binding?.id, entry);
  desktopActivations.set(threadId, activations);
  const stillCurrent = () => activations.get(binding?.id) === entry && tracks.get(threadId) === track &&
    Boolean(track.clients.size) && [...entry.waiters].some(current => current());
  const openMissing = async id => {
    if (!mayOpenDesktop) throw Object.assign(new Error('该会话使用独立的 Codex 目录，请先在对应的桌面窗口里打开它。'), { status: 409, code: 'THREAD_NOT_VISIBLE' });
    if (!findThread(id)) throw Object.assign(new Error('此会话已不在本机 Codex 的可用会话列表中。'), { status: 404 });
    if (stillCurrent()) await openDesktopChat(id);
  };
  entry.promise = (async () => {
    if (previous) await previous.promise.catch(() => {});
    if (!stillCurrent()) return;
    const returnToCodex = () => desktopChatgpt.returnToCodex({ optional: true, stillCurrent });
    const another = [...tracks.keys()].some(id => id !== threadId && codexWindowInUse(id, client));
    const separate = body?.separateWindow === true || modeOnly && another;
    if (modeOnly && separate && track.boundWindow) return;
    if (modeOnly && !separate && !await returnToCodex()) return;
    const options = { stillCurrent, openMissing, separate, ...codexWindowOptions(client),
      knownThread: id => mayOpenDesktop && Boolean(findThread(id)) };
    try { await remoteDesktop.open(threadId, options); }
    catch (error) {
      if (binding || error.code !== 'DESKTOP_MODE_MISMATCH' || modeOnly || body?.checkDesktopMode === false || !stillCurrent()) throw error;
      if (!await returnToCodex()) throw error;
      await remoteDesktop.open(threadId, options);
    }
    if (stillCurrent()) await follow(track);
    if (binding && stillCurrent() && body.focusBound) {
      if (!await remoteDesktop.focusThread(threadId, binding.page, stillCurrent)) {
        throw Object.assign(Error('绑定窗口未确认目标会话，请重新选择窗口。'), { code: 'WINDOW_BINDING_CHANGED' });
      }
    }
  })().finally(() => {
    if (activations.get(binding?.id) === entry) activations.delete(binding?.id);
    if (!activations.size) desktopActivations.delete(threadId);
  });
  return entry.promise;
}

function stream(threadId, response) {
  let track = tracks.get(threadId);
  if (!track) {
    track = {
      id: threadId, clients: new Set(), backpressure: new WeakSet(), waiting: 'connecting',
      decided: new Set(), answered: new Set()
    };
    tracks.set(threadId, track);
  }
  const first = !observing(track);
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
  track.clients.add(response);
  response.write(stateEvent(track));
  if (first) {
    if (!cdp) void refreshSavedHistory(track);
    if (!cdp && remoteDesktop) void followDesktopSuggestion(track);
    follow(track);
  }
  managed.visibility(threadId);
  const keepAlive = setInterval(() => {
    if (!response.writableEnded && !response.writableNeedDrain) response.write('event: heartbeat\ndata: {}\n\n');
  }, 15_000);
  response.on('close', () => {
    clearInterval(keepAlive);
    track.clients.delete(response);
    forgetTrack(track);
  });
}

function forgetTrack(track) {
  if (observing(track) || tracks.get(track.id) !== track) return;
  clearTimeout(track.snapshotTimer);
  clearTimeout(track.retryTimer);
  clearTimeout(track.suggestionTimer);
  clearTimeout(track.pendingPush);
  tracks.delete(track.id);
  managed.visibility(track.id);
}

async function threadReferences(track) {
  if (!track) throw new Error('请先连接这条桌面会话。');
  const desktopView = cdp || track.writerDesktop;
  const workspace = () => desktopView ? findThread(track.id)?.cwd ?? homedir() : track.state?.cwd;
  const cwd = workspace();
  const entries = await referenceCatalog(cwd);
  if ((!desktopView && !track.state) || tracks.get(track.id) !== track || workspace() !== cwd) throw new Error('桌面会话已经切换');
  return desktopView ? entries : enabledReferences(entries, track.state);
}

async function mutate(threadId, action, body, clientId) {
  const track = tracks.get(threadId);
  if (!track?.state || !track.managed) throw new Error('请先连接或继续这条会话。');
  if (track.state.readOnly) throw new Error('这条会话只能查看历史。');
  if (track.writing) throw new Error('桌面端正在处理上一步');
  track.writing = true;
  try {
    const files = action === 'send' ? await uploads.resolve(threadId, body.attachments) : [];
    const sameOwner = () => tracks.get(threadId) === track && track.state && track.managed;
    if (!sameOwner()) {
      throw new Error('会话已经切换，请重新连接。');
    }
    const send = (text, attachments, references) => managed.send(threadId, text, attachments, references, clientId);
    if (action === 'send') {
      const input = typeof body.text === 'string' ? body.text.trim() : '';
      const ids = referenceIds(body.references);
      if ((!input && !files.length && !ids.length) || input.length > 6000) {
        throw new Error('请输入消息、添加附件或引用插件或技能，消息最多 6000 字符。');
      }
      const references = ids.length ? resolveReferences(ids, await threadReferences(track)) : [];
      if (!sameOwner()) throw new Error('会话已经切换，请重新连接。');
      await send(input, files, references);
    } else if (action === 'answer') {
      const group = questionGroups(track.state, true).find(item => item.key === body.key);
      if (!group || track.answered.has(group.key)) throw new Error('这组问题已回答或不再有效。');
      const payload = answerPayload(group, body.answers);
      if (group.requestId === undefined) await send(payload, [], []);
      else await managed.reply(threadId, group.requestId, payload);
      track.answered.add(group.key);
      push(track);
    } else if (action === 'interrupt') {
      await managed.interrupt(threadId, body.turnId);
    } else if (action === 'settings') {
      if (['model', 'effort', 'serviceTier'].some(key => Object.hasOwn(body ?? {}, key))) {
        throw new Error('MORAI 继续会话时使用 Codex App Server 的模型设置。');
      }
      const catalog = await policyCatalog(track.state.cwd);
      if (!sameOwner()) throw new Error('桌面会话已经切换，请重新连接');
      const current = threadSettings(track.state);
      const update = validateThreadSettings(body, current, catalog);
      await managed.updateSettings(threadId, update);
    } else {
      const request = pendingApprovals(track.state, true).find(item => item.id === body.id);
      if (!request || track.decided.has(request.id)) throw new Error('这条审批已处理或不再有效');
      const decision = approvalDecision(request, body.decision);
      if (request.kind === 'permissions') await managed.reply(threadId, request.id, {
        permissions: body.decision === 'decline' ? {} : request.permissions,
        scope: body.decision === 'acceptForSession' ? 'session' : 'turn'
      });
      else await managed.reply(threadId, request.id, { decision });
      track.decided.add(request.id);
      push(track);
    }
  } finally {
    track.writing = false;
  }
}

function invalidSend(message) {
  return Object.assign(new Error(message), { status: 400, beforeSend: true });
}

async function drainDeferredCodex(threadId) {
  if (drainingDeferredCodex.has(threadId)) return;
  const track = tracks.get(threadId);
  if (isCodexTrackActive(track)) return;
  const queue = deferredCodexSends.get(threadId);
  if (!queue?.length || queue[0].blocked) return;
  drainingDeferredCodex.add(threadId);
  const entry = queue.shift();
  if (!queue.length) deferredCodexSends.delete(threadId);
  sends.dispatch(threadId, entry.clientId);
  if (track) push(track);
  try {
    const send = () => sendMessage(threadId, entry.body, entry.clientId);
    await (entry.withBinding ? entry.withBinding(send) : send());
    if (entry.clientId) sends.finish(threadId, entry.clientId, 'confirmed');
  } catch (error) {
    if (error.beforeSend) {
      sends.defer(threadId, entry.clientId);
      entry.blocked = error.message;
      const pending = deferredCodexSends.get(threadId) ?? [];
      pending.unshift(entry);
      deferredCodexSends.set(threadId, pending);
      if (track) push(track);
    } else if (entry.clientId) sends.finishError(threadId, entry.clientId, error);
    console.warn(`Codex 排队消息发送失败 · ${threadId.slice(0, 8)}`, error?.message || error);
  } finally {
    drainingDeferredCodex.delete(threadId);
  }
}

function cancelDeferredCodex(threadId, { itemId }) {
  const entry = takeQueuedMessage(deferredCodexSends, threadId, itemId, drainingDeferredCodex.has(threadId));
  const track = tracks.get(threadId);
  if (track) push(track);
  return { ...entry.body, requestId: entry.clientId };
}

async function cancelQueuedSend(request, response, endpoint, threadId, provider) {
  const { itemId } = await readJson(request, 1024) ?? {};
  const cancel = provider ? provider.cancelQueued : cancelDeferredCodex;
  if (!cancel || !itemId || typeof itemId !== 'string') throw invalidSend('无法取消这条排队消息。');
  const { requestId, text, attachments = [], references = [] } = await cancel(threadId, { itemId });
  if (requestId) sends.cancelQueued(provider ? provider.id + ':' + threadId : threadId, requestId);
  const files = await Promise.all(attachments.map(async id => {
    const file = await uploads.find(threadId, id).catch(() => null);
    return file ? { id, name: file.name, kind: file.kind, size: file.size } : { id };
  }));
  logEvent(endpoint, `已取消排队消息 · 会话 ${threadId.slice(0, 8)}`);
  return json(response, 200, { ok: true, threadId, requestId, text, files, references });
}

async function promoteDeferredCodex(threadId, body) {
  const queue = deferredCodexSends.get(threadId);
  const itemId = typeof body?.itemId === 'string' ? body.itemId : '';
  const entry = queue?.find(item => item.id === itemId || item.clientId === itemId);
  if (!entry) throw Object.assign(new Error('这条消息已离开队列或尚未到达桌面。'), { status: 404 });
  if (drainingDeferredCodex.has(threadId)) throw new Error('正在处理另一条消息，请稍后重试。');
  const track = tracks.get(threadId);
  drainingDeferredCodex.add(threadId);
  try {
    const desktop = cdp || (track?.writerDesktop && remoteDesktop);
    const draft = desktop && await desktop.draftConflict(threadId);
    if (draft && draft.token !== body.draftToken) {
      entry.blocked = '手机消息已保留，请手动重试发送。';
      return { draft };
    }
    if (!draft && body.draftToken) throw invalidSend('桌面草稿已不存在，请重新核对后发送。');
    const text = draft?.plain && body.merge ? draft.text + '\n' + entry.body.text : entry.body.text;
    sends.dispatch(threadId, entry.clientId);
    await sendMessage(threadId, { ...entry.body, text, draftToken: draft?.token, delivery: 'immediate' }, entry.clientId);
    if (entry.clientId) sends.finish(threadId, entry.clientId, 'confirmed');
    removeDeferredCodex(threadId, entry);
  } catch (error) {
    if (error.uncertain || error.code === 'CODEX_TIMEOUT') {
      if (entry.clientId) sends.finishError(threadId, entry.clientId, error);
      removeDeferredCodex(threadId, entry);
    } else sends.defer(threadId, entry.clientId);
    throw error;
  } finally {
    drainingDeferredCodex.delete(threadId);
    if (track) push(track);
  }
}

function removeDeferredCodex(threadId, entry) {
  const queue = deferredCodexSends.get(threadId);
  const index = queue?.indexOf(entry) ?? -1;
  if (index < 0) return;
  queue.splice(index, 1);
  if (!queue.length) deferredCodexSends.delete(threadId);
}

async function sendMessage(threadId, body, clientId) {
  const track = tracks.get(threadId);
  if (body?.delivery === 'queue' && (isCodexTrackActive(track) || deferredCodexSends.get(threadId)?.length)) {
    if (body.draftToken) throw invalidSend('桌面会话状态已变化，请重新核对草稿后发送。');
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    const queue = deferredCodexSends.get(threadId) ?? [];
    queue.push({
      id: 'deferred:' + randomUUID(),
      withBinding: desktopBindings?.current()?.resume,
      displayText: text || (body?.attachments?.length ? '（已发送附件）' : ''),
      body: { text, attachments: body?.attachments ?? [], references: body?.references ?? [] },
      clientId,
      timestamp: Date.now()
    });
    deferredCodexSends.set(threadId, queue);
    sends.defer(threadId, clientId);
    if (track) push(track);
    return;
  }
  const connection = cdp || (track?.writerDesktop && remoteDesktop);
  if (!connection && body?.draftToken) throw invalidSend('桌面会话已切换，请重新核对草稿后发送。');
  if (!connection) return mutate(threadId, 'send', body, clientId);
  const files = await uploads.resolve(threadId, body?.attachments).catch(error => {
    throw invalidSend(error.message);
  });
  let references = [];
  try {
    const ids = referenceIds(body?.references);
    if (ids.length) references = selectedReferences(ids, await threadReferences(tracks.get(threadId)))
      .map(({ kind, name, label, path }) => ({ kind, name, label, path }));
  } catch (error) {
    throw invalidSend(error.message);
  }
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  const documents = files.filter(file => file.kind === 'document');
  const images = files.filter(file => file.kind === 'image');
  const message = composeDocumentInput(text, documents);
  if (!body.draftToken && body.delivery === 'immediate' && await connection.steer(threadId, [
    ...(message ? [{ type: 'text', text: message, text_elements: [] }] : []),
    ...images.map(file => ({ type: 'localImage', path: file.path })),
    ...references.map(ref => ({ type: ref.kind === 'skill' ? 'skill' : 'mention', name: ref.kind === 'skill' ? ref.name : ref.label, path: ref.path }))
  ], clientId)) return;
  const remember = clientId && !references.length ? async (text, imageDigests) => {
    const path = findThread(threadId)?.rollout_path;
    const file = path && await stat(path).catch(() => undefined);
    sends.rememberCdp(threadId, clientId, { at: Date.now(), path, offset: file?.size ?? 0,
      fingerprint: savedSendFingerprint(text, imageDigests), images: imageDigests.length });
  } : undefined;
  let echoed;
  try {
    echoed = await connection.send(threadId, { text: message, references, immediate: body.delivery === 'immediate',
      draftCheck: { protect: true, token: body.draftToken } }, images, remember);
  } catch (error) {
    const confirmation = clientId && !error.beforeSend && sends.cdpConfirmation(threadId, clientId);
    if (!confirmation?.submitted) throw error;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (await savedSendRecorded(findThread(threadId)?.rollout_path, confirmation)) return;
      if (attempt < 4) await delay(250);
    }
    throw error;
  }
  if (files.length && echoed && track) {
    track.cdpAttachments ??= new Map();
    track.cdpAttachments.set(echoed.id, uploads.publicUserInput(threadId, [
      { type: 'text', text: message }, ...images.map(file => ({ type: 'localImage', path: file.path }))
    ]));
    if (track.cdpAttachments.size > 64) track.cdpAttachments.delete(track.cdpAttachments.keys().next().value);
    push(track);
  }
}

async function sendResult(threadId, id) {
  const result = sends.lookup(threadId, id);
  if (result?.stage === 'deferred' && !deferredCodexSends.get(threadId)?.some(entry => entry.clientId === id)) {
    return { requestId: id, status: 'uncertain', message: '电脑队列已中断，请核对这条消息。' };
  }
  if (result?.status === 'uncertain') {
    const legacy = result.message?.startsWith('发送结果尚未确认，请核对手机上的会话');
    const confirmation = sends.cdpConfirmation(threadId, id);
    if (confirmation && (confirmation.submitted || result.message === cdpSendUnconfirmed || legacy) &&
        await savedSendRecorded(findThread(threadId)?.rollout_path, confirmation)) {
      sends.finish(threadId, id, 'confirmed');
      autoNames.sent(codexProviderDescriptor, threadId, findThread(threadId)?.first_user_message);
      return sends.lookup(threadId, id);
    }
    if (legacy) return { ...result, message: cdpSendUnconfirmed };
  }
  if (result && ['sending', 'uncertain'].includes(result.status) && hasUserMessage(tracks.get(threadId)?.state, id)) {
    sends.finish(threadId, id, 'confirmed');
    autoNames.sent(codexProviderDescriptor, threadId, findThread(threadId)?.first_user_message);
    return sends.lookup(threadId, id);
  }
  return result;
}

async function queueSend(request, response, threadId, endpoint) {
  const body = await readJson(request);
  if (body?.requestId === undefined) {
    if (!cdp && !findThread(threadId)) return json(response, 404, { error: '找不到该会话。' });
    taskNotifications.watch(codexNotificationSource, threadId);
    await sendMessage(threadId, body);
    autoNames.sent(codexProviderDescriptor, threadId, body?.text);
    logEvent(endpoint, `已发送消息 · 会话 ${threadId.slice(0, 8)}`);
    return json(response, 200, { ok: true, threadId });
  }
  const { requestId, text, attachments = [], references = [], delivery } = body;
  if (typeof requestId !== 'string' || !sendRequestId.test(requestId) || typeof text !== 'string' || text.length > 6000 ||
      ![attachments, references].every(items => Array.isArray(items) && items.every(id => typeof id === 'string')) ||
      (!text.trim() && !attachments.length && !references.length)) throw invalidSend('发送请求或消息内容无效。');
  const id = requestId.toLowerCase();
  const normalizedDelivery = delivery === 'queue' ? 'queue' : delivery === 'immediate' ? 'immediate' : undefined;
  const content = { text: text.trim(), attachments, references, ...(normalizedDelivery ? { delivery: normalizedDelivery } : {}) };
  const fingerprint = createHash('sha256').update(JSON.stringify(content)).digest('hex');
  const existing = sends.lookup(threadId, id, fingerprint);
  if (existing) return json(response, 200, await sendResult(threadId, id));
  const track = tracks.get(threadId);
  const ready = cdp || track?.writerDesktop ? track?.cdpView?.connection === 'live' && track.cdpView.canSend :
    track?.state && !track.state.readOnly && track.managed;
  if (!ready || track.writing || sendingThreads.has(threadId)) {
    const view = track?.cdpView;
    const reason = !track ? '电脑尚未接通这条会话' : view?.desktopPrompt ? '电脑有弹窗等待确认' :
      view?.windowClosed ? '原窗口已关闭' : view?.desktopSwitch ? '电脑已切换会话' :
      view?.cdpUnavailable ? 'Codex 桌面连接已断开' : !ready ? '当前会话输入框尚未就绪' : '正在提交上一条消息';
    sends.record(view?.desktopPrompt ? 'modal' : view?.windowClosed ? 'closed' : view?.desktopSwitch ? 'switchedThread' :
      view?.cdpUnavailable ? 'disconnected' : 'wait', threadId, id, { status: 409 });
    return json(response, 409, { code: 'SEND_WAIT', error: reason });
  }
  const desktop = cdp || (track.writerDesktop && remoteDesktop);
  const defer = normalizedDelivery === 'queue' && (isCodexTrackActive(track) || deferredCodexSends.get(threadId)?.length);
  if (defer && desktop && desktopBindings?.current() && !await desktop.boundThreadMatches(threadId)) {
    return json(response, 409, { code: 'WINDOW_BINDING_CHANGED', error: '排队目标与绑定窗口不一致，消息尚未提交。' });
  }
  if (body.draftToken && (!desktop || defer)) {
    return json(response, 409, { error: '桌面会话状态已变化，请重新核对草稿后发送。' });
  }
  if (desktop && !defer) {
    const draft = await desktop.draftConflict(threadId);
    if (draft && draft.token !== body.draftToken) {
      return json(response, 409, { code: 'DESKTOP_DRAFT', error: '桌面有未发送的草稿。', draft });
    }
    if (body.draftToken && !draft) return json(response, 409, { error: '桌面草稿已不存在，请重新核对后发送。' });
    if (draft) content.draftToken = draft.token;
    if (sendingThreads.has(threadId)) return json(response, 409, { code: 'SEND_WAIT', error: '正在发送上一条消息。' });
  }
  const { accepted, result } = sends.begin(threadId, id, fingerprint);
  if (!accepted) return json(response, 200, result);
  taskNotifications.watch(codexNotificationSource, threadId);
  sendingThreads.add(threadId);
  track.sendHolds = (track.sendHolds ?? 0) + 1;
  void sendMessage(threadId, content, id).then(() => {
    autoNames.sent(codexProviderDescriptor, threadId, content.text);
    sends.finish(threadId, id, 'confirmed');
    logEvent(endpoint, `已发送队列消息 · 会话 ${threadId.slice(0, 8)}`);
  }, error => {
    sends.finishError(threadId, id, error);
  }).catch(error => console.warn('无法保存手机发送状态。', error.message)).finally(() => {
    sendingThreads.delete(threadId);
    track.sendHolds--;
    forgetTrack(track);
  });
  return json(response, 202, result);
}

async function policyCatalog(cwd) {
  const directory = cwd && existsSync(cwd) ? cwd : process.cwd();
  return appServer(async request => {
    const [config, profiles] = await Promise.all([
      request('configRequirements/read', {}),
      request('permissionProfile/list', { cwd: directory }).catch(error => {
        if (error.code !== -32601) throw error;
      })
    ]);
    return availableSettings([], config, profiles?.data);
  });
}

function accountsView() {
  const defaults = [
    ...(codexEnabled ? [{
      id: 'codex',
      client: 'codex',
      label: '默认',
      displayLabel: 'Codex',
      isDefault: true,
      homeDir: codexHome,
      mode: codexProviderDescriptor.modeLabel(),
      auth: checkAccountAuthStatus({ client: 'codex', homeDir: codexHome }),
      activeLogin: accountAuth.getStatus('codex')
    }] : []),
    ...(kimi ? [{
      id: 'kimi',
      client: 'kimi',
      label: '默认',
      displayLabel: 'Kimi Code',
      isDefault: true,
      homeDir: options['kimi-home'],
      mode: kimi.modeLabel(),
      auth: checkAccountAuthStatus({ client: 'kimi', homeDir: options['kimi-home'], quotaRequiresLogin: kimi.quotaRequiresLogin() }),
      activeLogin: accountAuth.getStatus('kimi')
    }] : []),
    ...(antigravity ? [{
      id: 'antigravity',
      client: 'antigravity',
      label: '默认',
      displayLabel: 'Antigravity',
      isDefault: true,
      homeDir: options['antigravity-home'],
      mode: antigravity.modeLabel(),
      auth: {
        loggedIn: Boolean(antigravity.remoteDesktop),
        detail: antigravity.remoteDesktop ? '桌面 CDP 已连接' : '本地历史只读（可在桌面启动器开启 CDP）'
      },
      activeLogin: null
    }] : [])
  ];
  const customs = accountStore.load().filter(account => engines.includes(account.client)).map(account => {
    const provider = providerRegistry.get(account.id);
    const cdpConnected = Boolean(provider?.remoteDesktop);
    return {
      id: account.id,
      client: account.client,
      label: account.label,
      displayLabel: `${CLIENT_DISPLAY_NAMES[account.client] || account.client} · ${account.label}`,
      isDefault: false,
      region: account.region,
      workspaceMode: account.workspaceMode || 'isolated',
      cdpPort: account.cdpPort,
      mode: provider ? provider.modeLabel() : '未加载',
      auth: checkAccountAuthStatus({ ...account, cdpConnected, quotaRequiresLogin: provider?.quotaRequiresLogin?.() }),
      activeLogin: accountAuth.getStatus(account.id)
    };
  });
  return [...defaults, ...customs];
}

function readKimiDefaultModels() {
  try {
    const list = kimi?.listDefaultModels?.() ?? [];
    if (list.length) cachedClientModels.kimi = list;
  } catch {}
  return cachedClientModels.kimi;
}

async function refreshClientDefaultModels() {
  readKimiDefaultModels();
  await Promise.allSettled([
    ...[...pools].map(async ([client, pool]) => {
      if (!pool.enabled()) return;
      const member = pool.choose('');
      if (!member || (client !== 'codex' && member.id === client)) return;
      const target = providerRegistry.get(client === 'codex' ? pool.id : member.id);
      const catalog = await target?.getNewThreadSettings?.();
      if (catalog?.models?.length && member.id === pool.choose('')?.id) cachedClientModels[pool.id] = catalog.models;
    }),
    (async () => {
      if (!codexEnabled) return;
      const cat = await settingsCatalog().catch(() => null);
      if (cat?.models?.length) {
        cachedClientModels.codex = cat.models.map(m => ({
          id: m.id, name: m.name || m.id, efforts: m.efforts ?? [], speeds: m.speeds
        }));
      }
    })(),
    (async () => {
      const activeAgy = await antigravity?.ensureCdp?.().catch(() => null);
      const agySet = activeAgy ? await activeAgy.modelSettings().catch(() => null) : null;
      if (agySet?.models?.length) {
        cachedClientModels.antigravity = agySet.models.map(m => ({
          id: m.id, name: m.name || m.id, efforts: m.efforts ?? []
        }));
      }
    })()
  ]);
  return cachedClientModels;
}

function relayView() {
  const usesPersonalKey = Boolean(parseUserRelayKeyId(relayConfig.accessToken));
  const pairingCode = !usesPersonalKey && longPairing?.enabled ? longPairing.code : '';
  return {
    config: publicRelayConfig(relayConfig),
    usesPersonalKey,
    pairingCode,
    status: relayHost
      ? relayHost.status()
      : {
          enabled: Boolean(relayConfig.enabled),
          hostId: relayIdentity.hostId,
          fingerprint: relayIdentity.fingerprint,
          nodes: relayConfig.relays.map(origin => ({ origin, status: 'offline', nodeId: '', hasTurn: false, lastError: '', connectedAt: null, activeClients: 0 })),
          activeSessions: 0,
          devices: relayDeviceStore.list()
        },
    pairingUrls: relayConfig.relays.map(origin => ({
      origin,
      url: relayHost ? relayHost.buildPairingUrl(origin, pairingCode) : ''
    }))
  };
}

function networkView() {
  return {
    config, revision: configRevision, ipv6Mode, ipv6Host, listenHosts, port,
    localOnly,
    restartRequired: !localOnly && (config.ipv6Mode !== ipv6Mode || config.ipv6Mode === 'manual' && config.ipv6Address !== ipv6Host),
    endpoints: access.endpoints.map(({ label, origin }) => ({
      label, origin, pairingCode: longPairing?.enabled ? longPairing.code : ''
    })),
    longPairing: longPairing && { enabled: longPairing.enabled, revision: longPairing.revision },
    relay: relayView()
  };
}

function configurationView() {
  readKimiDefaultModels();
  return {
    ...networkView(),
    machine: machine.name, allowedEngines: engines, softwareAlerts: software.alerts().length,
    processManagement: machine.capabilities.processManagement,
    speech: speechView(),
    tts: publicTtsConfig(ttsConfig, localTts.getStatus(ttsConfig.localModel), speechConfig),
    translation: publicTranslationConfig(translationConfig, { cacheSize: translatorService.getCacheSize(), speechConfig }),
    clientDefaults: publicClientDefaults(clientDefaults, cachedClientModels),
    mcp: primary.follows('mcpSync') ? null : mcpManager.list(),
    notifications: publicNotificationConfig(notificationConfig),
    accounts: accountsView(),
    codexPool: codexPool?.view(),
    pools: poolViews(),
    agents: providerRegistry.summaries(),
    primary: primaryView()
  };
}

function hasManagementAccess(cookies, endpoint, request) {
  if (isInternalRelayRequest(request)) return true;
  return cookies.includes(managementSession(endpoint)) || (longPairing?.enabled && (
    cookies.includes(managementSession(endpoint, longPairing.revision)) || cookies.includes(longSession(endpoint, longPairing.revision))
  ));
}

// A browser on the server can also use the computer's own LAN address.
function sameComputerPage(request, endpoint) {
  const localIp = request.socket.localAddress?.replace(/^::ffff:/, '');
  return Boolean(localIp && isIP(localIp) && localIp === request.socket.remoteAddress?.replace(/^::ffff:/, '') &&
    localIp === new URL(endpoint.origin).hostname.replace(/^\[|\]$/g, ''));
}

function phoneCapabilities(endpoint) {
  if (!codexEnabled) return {
    mode: machine.agents.map(agent => agent.label).join('、') || '尚未选择引擎',
    remoteControl: false, operations: []
  };
  return {
    mode: cdp ? '桌面 CDP' : shared ? '共享 App Server' : 'App Server',
    remoteControl: Boolean(remoteDesktop),
    operations: [
      ['会话与消息', cdp ? '手机可翻阅已保存的历史、查看桌面实时消息、打开会话、发送和停止当前轮次。' : '手机可读历史、激活会话、发送和停止。被其他进程占用时，会话写入取决于当前连接的所有者。'],
      ...(cdp ? [['多终端并行', '每个终端选择不同会话。新窗口无法自动打开时，请在电脑上为该会话单独开窗。两端共用 Codex 账号、权限与本机文件。']] : []),
      ['审批与问答', remoteDesktop ? '可在 MORAI 提交审批和问答，也可在「处理 Codex 请求」里操作桌面提供的特殊审批和计划确认。' :
        '可处理当前 Codex 协议提供的审批和问答。'],
      ['会话与工作区创建', '可直接在手机的会话列表创建。工作区绑定电脑上的文件夹。'],
      ['模型与权限', cdp ? '手机可直接切换桌面 Codex 当前开放的模型、推理强度、速度和权限预设。' : 'App Server 会话可调整支持的审批和权限。'],
      ['附件与引用', '支持图片、文档和已安装的插件或技能。'],
      ['远程画面', remoteDesktop ? '拥有管理权限的配对设备可以操作 Codex 窗口。' : '当前启动方式没有提供 Codex 窗口连接。可用的会话操作继续通过上面的协议处理。'],
      ['ChatGPT 对话', desktopChatgpt ? '复用桌面 ChatGPT 已登录的账号，支持新建对话、继续对话、发送图片/文件、停止/重新生成与实时回复。'
        : endpoint.secure ? '可从手机打开登录界面，支持新建对话、附件上传、切换模型、重命名/删除与重新生成。'
        : '当前 HTTP 入口可以使用已经登录的 ChatGPT，支持新建对话、附件上传、切换模型与管理对话。首次登录需启用 HTTPS 入口。'],
      ['系统与服务启动', '远程画面只控制 Codex 窗口。系统弹窗、原生文件选择器、开机和 MORAI 停止后的重新启动不在当前连接能力内。IPv6 监听变更在服务重新启动后生效。']
    ]
  };
}

async function controlTarget(desktopTarget, label, request, response, endpoint, cookies, pathname) {
  const authorized = () => access.endpoints.includes(endpoint) && hasManagementAccess(cookies, endpoint, request);
  if (!authorized()) return json(response, 403, { error: '请使用长效配对码配对或解锁配置中心，再打开远程画面。' });
  if (!desktopTarget) return json(response, 409, { error: `当前启动方式没有提供 ${label} 远程画面，详情见「连接能力」。` });
  const body = await readJson(request);
  if (!authorized()) return json(response, 403, { error: '远程操控授权已失效。' });
  try {
    if (pathname === '/api/control/frame') {
      const startedAt = performance.now();
      const frame = await desktopTarget.remoteFrame(endpoint, body?.threadId, {
        conserveBandwidth: body?.conserveBandwidth === true, videoId: body?.videoId
      });
      if (!authorized()) return json(response, 403, { error: '远程操控授权已失效。' });
      if (!frame.image) return json(response, 200, frame);
      response.writeHead(200, {
        'Content-Type': 'image/jpeg', 'X-MORAI-Frame': frame.id,
        'X-MORAI-Frame-Ms': Math.round(performance.now() - startedAt),
        'X-MORAI-Thread': frame.threadId ?? '', 'X-MORAI-Layout': frame.layout,
        'X-MORAI-Viewport': `${frame.width}x${frame.height}`,
        'X-MORAI-Text-Focus': frame.textFocus, 'X-MORAI-Text-Targets': JSON.stringify(frame.textTargets),
        'X-MORAI-History-Pending': frame.historyPending ? '1' : '0'
      });
      return response.end(frame.image);
    }
    if (pathname === '/api/control/video') {
      const video = await desktopTarget.openRemoteVideo(endpoint, body ?? {}, authorized);
      if (authorized() && !response.destroyed) return json(response, 200, video);
      await desktopTarget.closeRemoteVideo(endpoint, video.id);
      return json(response, 403, { error: '远程操控授权已失效。' });
    }
    if (pathname === '/api/control/video/close') {
      await desktopTarget.closeRemoteVideo(endpoint, body?.id);
      return json(response, 200, { ok: true });
    }
    const result = await desktopTarget.remoteAction(endpoint, body, authorized);
    return json(response, 200, { ok: true, ...result });
  } catch (error) {
    return error.status ? json(response, error.status, { error: localizeError(error) }) :
      json(response, 503, { error: `${label} 远程连接暂时不可用，请重新读取画面。` });
  }
}

async function control(request, response, endpoint, cookies, pathname) {
  return controlTarget(remoteDesktop, 'Codex', request, response, endpoint, cookies, pathname);
}

function currentMachine() {
  machine.capabilities.operationLog = true;
  machine.capabilities.machineAvatar = true;
  machine.capabilities.taskReview = { scopedPool: true, idleCodex: Boolean(cdp), handoff: true, checkpoints: true };
  machine.defaultAgent = providerRegistry.defaultId();
  machine.agents = providerRegistry.summaries();
  machine.capabilities.nativeRemoteCapture = Boolean(remoteDesktop && windowsCaptureBinary());
  const { speech, tts } = localServiceCapabilities();
  const fallbackSpeech = localSpeechPrivate()
    ? speech : { ...speech, serverTranscription: false, voice3: false, streamingTranscription: false, phoneStream: false,
      cloudTranscriptionReady: false, speechProvider: '', localSpeechPolish: false, speechPolish: false,
      voiceRoute: { engine: 'unavailable', system: '主力机离线' } };
  const fallbackTts = tts.ttsMode === 'local' ? tts : { ttsMode: 'browser', ttsReady: true, ttsSpeed: tts.ttsSpeed };
  Object.assign(machine.capabilities,
    primary.follows('speech') ? primary.data('speech') || fallbackSpeech : speech,
    primary.follows('tts') ? primary.data('tts') || fallbackTts : tts);
  machine.capabilities.ttsAutoSpeak = Boolean(primary.data('tts')?.ttsAutoSpeak ?? ttsConfig.autoSpeak);
  const shared = primary.status(false);
  machine.capabilities.primary = shared.role === 'follower' ? { name: shared.source, online: shared.online, scopes: shared.scopes } : null;
  return machine;
}

function localServiceCapabilities() {
  const speech = {}, tts = {};
  const localReady = speechConfig.mode === 'local-stream' && localAsr.isReady(speechConfig.localModel);
  const route = speech.voiceRoute = speechRoute();
  const enabled = route.engine !== 'unavailable';
  speech.voice3 = route.engine === 'voice3';
  speech.streamingTranscription = enabled && (useVoice3() || localReady);
  speech.phoneStream = localReady;
  speech.speechProvider = !useVoice3() && localReady && activeVendor(speechConfig) || '';
  speech.cloudTranscriptionReady = !useVoice3() && (speechConfig.mode === 'cloud' || allowsCloudRefine(speechConfig));
  speech.localSpeechPolish = !useVoice3() && Boolean(canPolishSpeech(speechConfig) && isLocalPolish(speechConfig));
  speech.dictationFormat = {
    autoClean: speechConfig.autoCleanSpeech !== false,
    normalizeNumbers: speechConfig.normalizeNumbers !== false,
    autoPunctuation: speechConfig.autoPunctuation !== false,
    autoFormat: speechConfig.autoFormat !== false,
    autoFixTypos: speechConfig.autoFixTypos !== false
  };
  speech.serverTranscription = enabled && (useVoice3() || localReady || speechConfig.mode === 'cloud' ||
    (process.platform === 'win32' && speechConfig.mode !== 'disabled'));
  speech.speechPolish = !useVoice3() && Boolean(canPolishSpeech(speechConfig));
  const localTtsReady = ttsConfig.mode === 'local' && localTts.isReady(ttsConfig.localModel);
  tts.ttsMode = ttsConfig.mode === 'local' && !localTtsReady ? 'browser' : ttsConfig.mode;
  tts.ttsReady = ttsConfig.mode === 'browser' || ttsConfig.mode === 'cloud' || ttsConfig.mode === 'azure' || localTtsReady;
  tts.ttsSpeed = Number.isFinite(ttsConfig.speed) ? ttsConfig.speed : 1.05;
  tts.ttsAutoSpeak = Boolean(ttsConfig.autoSpeak);
  return { speech, tts };
}

function primarySnapshot(scopes) {
  const { speech, tts } = localServiceCapabilities();
  const result = { summary: {}, descriptions: {}, cloud: [] };
  if (scopes.includes('speech')) {
    result.speech = speech;
    result.summary.speech = speech.voiceRoute.engine;
    result.descriptions.speech = [speech.voiceRoute.system, speechConfig.localOnly ? '仅本地' : '',
      speech.speechPolish ? (speech.localSpeechPolish ? '本地纠错' : '云端纠错') : ''].filter(Boolean).join(' · ');
    if (speechConfig.mode === 'cloud' || allowsCloudRefine(speechConfig) || activeVendor(speechConfig)) result.cloud.push('speech.audio');
    if (canPolishSpeech(speechConfig) && !isLocalPolish(speechConfig)) result.cloud.push('speech.text');
    // The Voice broker has a separate switch for looking up terms online.
    // Require consent whenever this profile would permit it to do so.
    if (speech.voice3 && allowsVoice3Terms(speechConfig, { shared: true })) result.cloud.push('speech.terms');
  }
  if (scopes.includes('tts')) {
    result.tts = tts;
    result.summary.tts = tts.ttsMode;
    result.descriptions.tts = tts.ttsMode === 'azure' ? ttsConfig.azureVoice : '';
    if (['cloud', 'azure'].includes(tts.ttsMode)) result.cloud.push('tts');
  }
  if (scopes.includes('translation')) {
    result.translation = { engine: translationConfig.engine };
    result.summary.translation = translationConfig.engine;
    if (translationConfig.engine !== 'llm' || !isLocalPolish({ polishBaseUrl: translationConfig.llmBaseUrl })) result.cloud.push('translation');
  }
  if (scopes.includes('preferences')) {
    result.preferences = sharedPreferences(uiPreferences, clientDefaults);
    const tones = tonePreferences(uiPreferences.shared);
    if (Object.keys(tones).length) result.preferences.tones = createHash('sha256').update(JSON.stringify(tones)).digest('hex').slice(0, 24);
  }
  for (const key of ['mcp', 'mcpSync']) {
    if (!scopes.includes(key)) continue;
    const { revision, description } = mcpSharing.describe(key === 'mcpSync');
    result[key] = { revision };
    result.descriptions[key] = description;
  }
  if (scopes.includes('pets')) {
    const versions = petStore.versions();
    result.pets = { ...sharedUi(uiPreferences, 'pets'),
      revision: createHash('sha256').update(JSON.stringify(versions)).digest('hex').slice(0, 24) };
    result.descriptions.pets = versions.length + ' 个自定义桌宠';
  }
  if (scopes.includes('notifications')) {
    result.canTestNotifications = true;
    result.notifications = { enabled: Boolean(notificationConfig.enabled && notificationConfig.webhookUrl) };
    result.summary.notifications = result.notifications.enabled ? 'enabled' : 'disabled';
  }
  return result;
}

async function handleProviderRequest(provider, subPath, request, response, endpoint, cookies, searchParams, long) {
  if (request.method === 'GET' && subPath === '/pool') {
    const pool = pools.get(provider.client);
    if (!pool?.enabled() || pool.id !== provider.id) return json(response, 404, { error: '聚合未开启。' });
    // The same member summaries as the quota picker, without contacting any
    // quota service or exposing the full account management configuration.
    const canEdit = hasManagementAccess(cookies, endpoint, request) &&
      (!isInternalRelayRequest(request) || relayConfig.policy.allowConfiguration);
    const { members, revision, reorderExisting } = pool.view();
    const key = searchParams.get('thread');
    const thread = key && key.length <= 512 && provider.findThread?.(key);
    const scope = thread ? { ...pool.threadView(key), busy: provider.threadBusy(key), review: pool.needsReview(key) } : null;
    return json(response, 200, { members, reorderExisting, busy: provider.busy(), canEdit, ...(canEdit && { revision }),
      ...(scope && { scope }) });
  }
  if (request.method === 'GET' && subPath === '/capabilities') {
    await provider.ensureCdp?.();
    return json(response, 200, provider.phoneCapabilities(endpoint, searchParams.get('thread')));
  }
  if (request.method === 'GET' && subPath === '/rate-limits') {
    const quota = await provider.readQuota?.({ force: searchParams.get('refresh') === '1' }) ?? {};
    return json(response, 200, quota);
  }
  if (request.method === 'POST' && ['/control/frame', '/control/action', '/control/video', '/control/video/close'].includes(subPath)) {
    await provider.ensureCdp?.();
    return await controlTarget(provider.remoteDesktop, provider.label, request, response, endpoint, cookies, '/api' + subPath);
  }
  if (request.method === 'GET' && subPath === '/threads') {
    return json(response, 200, { ...decorateThreadList(provider.id, await provider.listThreads()), machine: currentMachine() });
  }
  if (request.method === 'GET' && subPath === '/search') {
    const q = searchParams.get('q') || '';
    const lang = searchParams.get('lang') || 'zh-CN';
    const altLang = lang === 'en' ? 'zh-CN' : 'en';
    const extraQueries = searchParams.get('translate') === '1'
      ? await translatorService.expandSearchQueries(q)
      : [];
    const lookupTranslation = (text, kind) =>
      translatorService.lookupCachedTranslation(text, kind, lang)
      || translatorService.lookupCachedTranslation(text, kind, altLang);
    const result = typeof provider.searchThreads === 'function'
      ? await provider.searchThreads(q, { extraQueries, lookupTranslation, ...searchOptions(searchParams, response) })
      : { matches: [], unsupported: true };
    return json(response, 200, { query: q, extraQueries, ...(Array.isArray(result) ? { matches: result } : result) });
  }
  if (request.method === 'POST' && subPath === '/workspaces') {
    if (typeof provider.createWorkspace !== 'function') {
      return json(response, 405, { error: `${provider.label} 暂不支持新建工作区。` });
    }
    const body = await readJson(request);
    const created = await createOnce(`${provider.id}/workspaces`, body, () => provider.createWorkspace(body));
    logEvent(endpoint, `已新建 ${provider.label} 工作区 · ${body?.name || created?.workspaceId || ''}`);
    return json(response, 201, created);
  }
  if (request.method === 'POST' && subPath === '/threads') {
    if (!provider.createThread) return json(response, 405, { error: '请在远程画面中新建会话。' });
    const body = await readJson(request);
    return json(response, 201, await createConversation(provider, body));
  }
  const [, resource, threadId, action, fileId, ...extra] = subPath.split('/');
  const threadRoute = resource === 'threads' && providerThreadIdPattern.test(threadId ?? '') && !extra.length;
  if (!threadRoute) return json(response, 404, { error: '找不到该会话或操作。' });
  provider = importsFor(provider.id)?.route(threadId) || provider;
  if (action === 'review' && fileId === undefined) return await reviewThread(request, response, provider.id, threadId);
  if (cliProviders.includes(provider) && !['stream', 'history', 'items', 'send', 'activate', 'interrupt', 'read',
    'pin', 'rename', 'files', 'file', 'open-folder', 'artifacts', 'web', 'subagents'].includes(action)) {
    return json(response, 405, { error: '当前 CLI 不支持该操作。' });
  }
  if (desktopChats.includes(provider) && !['stream', 'history', 'items', 'send', 'activate', 'interrupt', 'read'].includes(action)) {
    return json(response, 405, { error: '请在远程画面中操作 ' + provider.label + '。' });
  }

  if (action === 'follow-ups' && request.method === 'POST' && fileId === undefined && provider.followUpItems) {
    const body = await readJson(request, 1024);
    const home = provider.client === 'codex' ? provider.home : body?.useCodex === true ? codexHome : undefined;
    const context = followUpContext(provider.followUpItems(threadId));
    return json(response, 200, { suggestions: await recommendFrom(provider.id, threadId, context, home) });
  }
  if (action === 'read' && request.method === 'POST' && fileId === undefined) {
    return await acknowledgeResult(request, response, provider.id, threadId);
  }
  if (action === 'pin' && request.method === 'POST' && fileId === undefined) {
    const body = await readJson(request);
    if (typeof body?.pinned !== 'boolean') throw new Error('请选择置顶或取消置顶。');
    const updated = await provider.setPin(threadId, body.pinned);
    return json(response, 200, { ...decorateThreadList(provider.id, updated), ok: true, pinned: body.pinned });
  }
  if (action === 'rename' && request.method === 'POST' && fileId === undefined) {
    if (typeof provider.renameThread !== 'function') {
      return json(response, 405, { error: `${provider.label} 暂不支持重命名会话。` });
    }
    const title = conversationTitle((await readJson(request, 1024))?.title);
    autoNames.cancel(provider, threadId);
    await provider.renameThread(threadId, title);
    return json(response, 200, { id: threadId, title });
  }
  if ((action === 'delete' && request.method === 'POST' && fileId === undefined) ||
      (action === undefined && request.method === 'DELETE' && fileId === undefined)) {
    if (typeof provider.deleteThread !== 'function') {
      return json(response, 405, { error: `${provider.label} 暂不支持删除会话。` });
    }
    autoNames.cancel(provider, threadId);
    const updated = await provider.deleteThread(threadId);
    logEvent(endpoint, `已删除 ${provider.label} 会话 ${threadId.slice(0, 8)}`);
    return json(response, 200, { ...updated, ok: true, deleted: threadId });
  }
  if (action === 'stream' && request.method === 'GET' && fileId === undefined) {
    const row = provider.findThread(threadId);
    if (!row && !provider.remoteDesktop) {
      return json(response, 404, { error: `找不到该 ${provider.label} 会话。` });
    }
    logEvent(endpoint, `开始订阅 ${provider.label} 会话 ${threadId.slice(0, 8)}`);
    streams.set(response, endpoint);
    response.once('close', () => streams.delete(response));
    if (long) {
      longStreams.add(response);
      response.once('close', () => longStreams.delete(response));
    }
    taskNotifications.watch(provider, threadId);
    if (provider.client === 'codex' && searchParams.get('view') !== 'pet') {
      void autoNames.resumeCodex(provider, row, provider.home, sends);
    }
    return provider.stream(threadId, searchParams.get('view') === 'pet' ? petStatusStream(response) : response);
  }
  if (action === 'history' && request.method === 'GET' && fileId === undefined) {
    if (!provider.findThread(threadId)) return json(response, 404, { error: '本机找不到这条会话的历史记录。' });
    const cursor = searchParams.get('cursor') ?? undefined;
    if (cursor === '' || cursor?.length > 1024) return json(response, 400, { error: '历史分页位置无效。' });
    const page = await provider.readHistoryPage(threadId, cursor);
    threadFiles.remember(fileThreadKey(provider, threadId), page.items);
    return json(response, 200, { turns: page.turns, items: page.items, historyCursor: page.cursor });
  }
  if (action === 'items' && request.method === 'GET' && fileId) {
    const offset = Number(searchParams.get('offset') ?? 0);
    const file = Number(searchParams.get('file') ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(file) || file < 0) {
      return json(response, 400, { error: '详情位置无效。' });
    }
    const detail = await provider.readItemPage(threadId, decodeURIComponent(fileId), file, offset);
    if (!detail) return json(response, 404, { error: '此内容当前不可用。' });
    return json(response, 200, detail);
  }
  if (action === 'commands' && request.method === 'GET' && fileId) {
    const detail = await provider.readCommandDetail(threadId, decodeURIComponent(fileId));
    if (!detail) return json(response, 404, { error: '此命令日志当前不可用。' });
    return json(response, 200, detail);
  }
  if (action === 'references' && request.method === 'GET' && fileId === undefined) {
    return json(response, 200, { entries: await provider.readReferences(threadId) });
  }
  if (action === 'open-folder' && request.method === 'POST' && fileId === undefined) {
    return await revealWorkspaceFolder(request, response, endpoint, cookies, provider.findThread(threadId)?.cwd);
  }
  if (action === 'files' && request.method === 'GET' && fileId === undefined) {
    const info = provider.findThread(threadId);
    if (!info?.cwd) return json(response, 404, { error: '该会话未绑定本地工作区目录。' });
    return json(response, 200, listWorkspaceFiles(info.cwd, {
      rel: searchParams.get('path') || '',
      query: searchParams.get('q') || '',
      focus: searchParams.get('focus') || '',
      showHidden: searchParams.get('hidden') === '1'
    }));
  }
  if (action === 'file' && request.method === 'GET' && fileId === undefined) {
    const info = provider.findThread(threadId);
    const home = provider.client === 'codex' ? provider.home : undefined;
    return await serveWorkspaceFileRoute(info, home, searchParams, request, response, { endpoint, cookies, provider, id: threadId });
  }
  if (action === 'web' && request.method === 'POST' && fileId === undefined) {
    return await startWorkspaceWeb(provider.findThread(threadId), request, response);
  }
  if (action === 'artifacts' && request.method === 'GET' && fileId === undefined) {
    const files = typeof provider.readArtifacts === 'function' ? await provider.readArtifacts(threadId) : [];
    return json(response, 200, { files });
  }
  if (action === 'subagents' && request.method === 'GET') {
    if (fileId === undefined) {
      const subagents = typeof provider.listSubagents === 'function' ? await provider.listSubagents(threadId) : [];
      return json(response, 200, { subagents });
    }
    const detail = typeof provider.readSubagent === 'function'
      ? await provider.readSubagent(threadId, decodeURIComponent(fileId))
      : { turns: [], items: [] };
    return json(response, 200, detail);
  }
  if (action === 'settings' && request.method === 'GET' && fileId === undefined) {
    return json(response, 200, await provider.getSettings(threadId, searchParams.get('approval') === '1'));
  }
  if (action === 'upload') {
    if (fileId === undefined && request.method === 'POST') {
      if (uploading >= 3) return json(response, 429, { error: '正在处理其他附件，请稍后重试。' });
      const name = decodeURIComponent(request.headers['x-morai-filename'] || '');
      if (!name || name.length > 255) return json(response, 400, { error: '文件名无效。' });
      uploading++;
      try {
        const id = await uploadAttachment(request, threadId, name);
        return json(response, 201, { id });
      } finally { uploading--; }
    }
    if (fileId && request.method === 'GET') {
      const file = await uploads.find(threadId, fileId);
      if (!file) return json(response, 404, { error: '附件已失效。' });
      const headers = { 'Content-Type': file.mime, 'Content-Length': file.size };
      if (file.kind === 'document') {
        const name = encodeURIComponent(file.name).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16));
        headers['Content-Disposition'] = `attachment; filename*=UTF-8''${name}`;
      }
      response.writeHead(200, headers);
      const data = createReadStream(file.path);
      data.once('error', () => response.destroy());
      response.once('close', () => data.destroy());
      return data.pipe(response);
    }
  }
  if (action === 'send') {
    const ledgerKey = `${provider.id}:${threadId}`;
    if (request.method === 'GET' && sendRequestId.test(fileId ?? '')) {
      const result = sends.lookup(ledgerKey, fileId.toLowerCase());
      return result ? json(response, 200, result) : json(response, 404, { error: '尚未收到这条发送请求。' });
    }
    if (request.method === 'POST' && fileId === undefined) {
      const body = await readJson(request);
      if (body?.requestId === undefined) {
        taskNotifications.watch(provider, threadId);
        await provider.send(threadId, body);
        autoNames.sent(provider, threadId, body?.text);
        logEvent(endpoint, `已发送 ${provider.label} 消息 · 会话 ${threadId.slice(0, 8)}`);
        return json(response, 200, { ok: true, threadId });
      }
      const { requestId, text = '', attachments = [], references = [], delivery } = body;
      if (typeof requestId !== 'string' || !sendRequestId.test(requestId) || typeof text !== 'string' || text.length > 6000 ||
          ![attachments, references].every(items => Array.isArray(items) && items.every(id => typeof id === 'string')) ||
          (!text.trim() && !attachments.length && !references.length)) throw invalidSend('发送请求或消息内容无效。');
      const id = requestId.toLowerCase();
      const normalizedDelivery = delivery === 'queue' ? 'queue' : delivery === 'immediate' ? 'immediate' : undefined;
      const content = { text: text.trim(), attachments, references, ...(normalizedDelivery ? { delivery: normalizedDelivery } : {}) };
      const fingerprint = createHash('sha256').update(JSON.stringify(content)).digest('hex');
      const existing = sends.lookup(ledgerKey, id, fingerprint);
      if (existing) return json(response, 200, existing);
      const { accepted, result } = sends.begin(ledgerKey, id, fingerprint);
      if (!accepted) return json(response, 200, result);
      taskNotifications.watch(provider, threadId);
      void provider.send(threadId, { ...content, requestId: id }).then(result => {
        autoNames.sent(provider, threadId, content.text);
        sends.finish(ledgerKey, id, 'confirmed', result?.delivery === 'steered' ? '已发送引导' : null);
        logEvent(endpoint, `已发送 ${provider.label} 队列消息 · 会话 ${threadId.slice(0, 8)}`);
      }, error => {
        sends.finishError(ledgerKey, id, error);
      }).catch(() => {});
      return json(response, 202, result);
    }
  }
  if (request.method === 'POST' && fileId === undefined) {
    if (action === 'cancel-queued') return await cancelQueuedSend(request, response, endpoint, threadId, provider);
    if (action === 'slash-commands') {
      if (!hasManagementAccess(cookies, endpoint, request)) return json(response, 403, { error: '请使用长效配对码或解锁配置中心，再打开桌面斜杠命令。' });
      const body = await readJson(request, 4096) ?? {};
      return json(response, 200, await provider.slashCommands(threadId, body));
    }
    const operations = {
      activate: provider.activate,
      interrupt: provider.interrupt,
      promote: provider.promote,
      approval: provider.approve,
      answer: provider.answer,
      settings: provider.setSettings
    };
    if (Object.hasOwn(operations, action) && typeof operations[action] === 'function') {
      const body = await readJson(request, action === 'answer' ? 128_000 : undefined);
      const result = await operations[action](threadId, body);
      logEvent(endpoint, `${provider.label} 已处理 ${action} · 会话 ${threadId.slice(0, 8)}`);
      return json(response, 200, { ok: true, threadId, ...(action === 'promote' ? result : undefined) });
    }
  }
  return json(response, 404, { error: `找不到该 ${provider.label} 操作。` });
}

const backupPath = '/api/configuration/transfer/backup';
const backupHomes = { codex: codexHome, kimi: options['kimi-home'], antigravity: options['antigravity-home'] };
const launcherSettingsPath = process.env.MORAI_LAUNCHER_SETTINGS_FILE;
const updateDir = process.env.MORAI_DESKTOP_LAUNCHER === '1' && launcherSettingsPath && updateDirectory(launcherSettingsPath);
const liveAssets = updateDir && createLiveAssets(staticFiles, publicPaths);
const mobileUpdates = updateDir && createMobileUpdates({ dir: updateDir, dataDir: moraiData });
let drainingUntil = 0;
let pendingWrites = 0;
const backupExtraFile = /^(?:thread-pins|workspaces)(?:-[a-z][a-z0-9_-]{1,31})?\.json$/;
const backupContext = () => ({
  ui: uiPreferences, clientDefaults, speech: speechConfig, tts: ttsConfig, translation: translationConfig
});
const modelAvailability = {
  platform: process.platform, asrReady: id => localAsr.isReady(id), ttsReady: id => localTts.isReady(id)
};
function backupModels(settings) {
  return missingBackupModels(settings, localAsr.getStatus(), localTts.getStatus(),
    settings.speech && speechRoute(settings.speech).engine);
}
const transferStores = {
  ui: [uiPreferencesPath, writeUiPreferences],
  clientDefaults: [clientDefaultsPath, writeClientDefaults],
  speech: [speechConfigPath, writeSpeechConfig],
  tts: [ttsConfigPath, writeTtsConfig],
  translation: [translationConfigPath, writeTranslationConfig],
  network: [configPath, writeConfig],
  notifications: [notificationConfigPath, writeConfig],
  relay: [relayConfigPath, writeRelayConfig],
  pairing: [longPairingPath, writeConfig],
  devices: [relayDeviceStore.devicesPath, writeConfig],
  accounts: [accountStore.filePath, writeConfig]
};
let backupInProgress = false;

function protectedBackupRequest(request, endpoint) {
  const peer = request.socket?.remoteAddress?.replace(/^::ffff:/, '');
  const host = new URL(endpoint.origin).hostname;
  return endpoint.secure || isInternalRelayRequest(request) ||
    (['127.0.0.1', '::1'].includes(peer) && ['127.0.0.1', '[::1]', 'localhost'].includes(host));
}

function backupBrowserSettings(input) {
  const result = {};
  for (const key of ['clients', 'locks', 'shortcuts']) {
    const values = input?.[key];
    if (Array.isArray(values) && values.length <= 256 && values.every(value =>
        typeof value === 'string' && /^[\w.:-]{1,100}$/.test(value))) result[key] = [...new Set(values)];
  }
  return result;
}

const desktopBackupFiles = { 'voice-input.json': voicePreferences, 'web-listener.json': listenerSettings };

function backupSnapshot(selection, browser) {
  const current = backupContext();
  const portable = exportConfiguration(current).settings;
  const accounts = accountStore.load();
  const budget = { remaining: 2_900_000, localText: mcpSharing.backupText };
  const snapshot = {};
  if (selection.includes('settings')) {
    const extra = {};
    for (const name of readdirSync(moraiData).filter(name => backupExtraFile.test(name))) {
      const text = readTransferFile(join(moraiData, name), budget);
      if (text !== undefined) extra[name] = JSON.parse(text);
    }
    const launcher = readTransferFile(launcherSettingsPath, budget);
    const desktop = {};
    if (launcherSettingsPath) for (const name of Object.keys(desktopBackupFiles)) {
      const value = readTransferFile(join(dirname(launcherSettingsPath), name), budget);
      if (value !== undefined) desktop[name] = JSON.parse(value);
    }
    snapshot.settings = { ...portable, ui: current.ui, clientDefaults, network: config, extra, desktop,
      browser: backupBrowserSettings(browser), pets: petStore.backupSettings(),
      ...(launcher === undefined ? {} : { launcher: JSON.parse(launcher) }),
      notifications: { enabled: notificationConfig.enabled, onComplete: notificationConfig.onComplete,
        onApproval: notificationConfig.onApproval, onError: notificationConfig.onError },
      relay: { enabled: relayConfig.enabled, enableP2p: relayConfig.enableP2p, policy: relayConfig.policy }
    };
  }
  if (selection.includes('accounts')) {
    snapshot.accounts = snapshotClientBackup(accounts, backupHomes, true, budget);
    snapshot.accounts.pools = {};
    for (const client of ['codex', 'kimi', 'antigravity']) {
      const text = readTransferFile(join(moraiData, client + '-pool.json'), budget);
      if (text !== undefined) {
        const { enabled, memberIds } = JSON.parse(text);
        snapshot.accounts.pools[client] = { enabled, memberIds };
      }
    }
  }
  if (selection.includes('keys')) {
    snapshot.keys = { speech: speechConfig, tts: ttsConfig, translation: translationConfig,
      notifications: notificationConfig, relay: relayConfig, clients: snapshotClientBackup(accounts, backupHomes, false, budget) };
  }
  if (selection.includes('pairing')) {
    snapshot.pairing = {
      ...(longPairing ? { long: { enabled: longPairing.enabled, code: longPairing.code } } : {}),
      devices: relayDeviceStore.backupRecords()
    };
  }
  return snapshot;
}

async function planBackupDevices(incoming) {
  if (!Array.isArray(incoming) || incoming.length > 256) throw new Error('备份中的公网配对设备无效。');
  const devices = new Map(relayDeviceStore.backupRecords().map(device => [device.publicKeyB64, device]));
  const inputKeys = new Set();
  for (const source of incoming) {
    const key = source?.publicKeyB64;
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(key) || inputKeys.has(key) ||
        typeof source.name !== 'string' || typeof source.revoked !== 'boolean') throw new Error('备份中的公网配对设备无效。');
    inputKeys.add(key);
    const fingerprint = await computeKeyFingerprint(key);
    const existing = devices.get(key);
    devices.set(key, {
      id: existing?.id ?? randomUUID(), publicKeyB64: key, fingerprint, name: source.name.replace(/[\r\n\t]/g, ' ').slice(0, 64),
      customName: Boolean(source.customName), revoked: source.revoked, platform: String(source.platform ?? '').slice(0, 48),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      lastSeenAt: existing?.lastSeenAt ?? null, lastTransport: existing?.lastTransport ?? '',
      revokedAt: source.revoked ? new Date().toISOString() : null
    });
  }
  return { version: 1, devices: [...devices.values()] };
}

function planBackupRestore(backup, devices, remote, localPage) {
  const { settings, keys, accounts, pairing } = backup;
  const current = backupContext();
  const next = {};
  const stores = { ...transferStores };
  const skipped = [];
  const putFile = (path, text) => {
    const slot = 'file:' + path;
    if (Object.hasOwn(next, slot)) throw new Error('备份包含重复的配置文件。');
    stores[slot] = [path, writePrivateTransferFile];
    next[slot] = text;
  };
  if (settings) {
    // Service settings with keys are restored together so a key cannot be sent to a different provider.
    const basic = keys ? { ui: settings.ui, clientDefaults: settings.clientDefaults } : settings;
    const report = planConfigurationImport({ format: 'morai-configuration', version: 1, settings: basic },
      current, modelAvailability);
    Object.assign(next, report.next);
    skipped.push(...report.skipped);
    next.ui = { ...normalizeUiPreferences(settings.ui), updatedAt: new Date().toISOString() };
    if (settings.pets) {
      const pets = petStore.planSettings(settings.pets);
      if (pets.text) putFile(pets.file, pets.text);
      if (pets.missing) skipped.push('本机缺少 ' + pets.missing + ' 个 Live2D 形象，已跳过对应装饰和互动设置。');
    }
    next.clientDefaults = normalizeClientDefaults(settings.clientDefaults, clientDefaults);
    if (remote && !relayConfig.policy.allowFullAuto) {
      for (const key of CLIENT_DEFAULT_KEYS) {
        for (const field of ['permissionMode', 'approvalPolicy', 'permissions']) {
          if (Object.hasOwn(clientDefaults[key], field)) next.clientDefaults[key][field] = clientDefaults[key][field];
        }
      }
      skipped.push('目标电脑的公网权限策略保留了现有的客户端审批权限。');
    }
    next.network = bridgeConfig(settings.network);
    if (next.network.ipv6Mode === 'manual' && !hasLocalIpv6(next.network.ipv6Address)) {
      next.network = { ...next.network, ipv6Mode: config.ipv6Mode, ipv6Address: config.ipv6Address };
      skipped.push('源电脑的手动 IPv6 地址不在本机，已保留目标电脑的 IPv6 设置。');
    }
    next.notifications = normalizeNotificationConfig(settings.notifications, notificationConfig);
    next.relay = normalizeRelayConfig(settings.relay, relayConfig);
    if (!isRecord(settings.extra)) throw new Error('备份中的工作区设置无效。');
    for (const [file, value] of Object.entries(settings.extra)) {
      if (!backupExtraFile.test(file) || (!isRecord(value) && !Array.isArray(value))) throw new Error('备份中的工作区设置无效。');
      putFile(join(moraiData, file), JSON.stringify(value) + '\n');
    }
    if (settings.launcher && launcherSettingsPath) {
      if (!launcherModes().some(mode => mode.id === settings.launcher.mode)) throw new Error('备份中的启动器模式无效。');
      putFile(launcherSettingsPath, JSON.stringify({ mode: settings.launcher.mode, closeAction: validCloseAction(settings.launcher.closeAction),
        engines: localPage && settings.launcher.engines ? validateEngines(settings.launcher.engines) : engines }));
      skipped.push('启动器设置将在下次打开 MORAI 时生效。');
    }
    if (settings.desktop && launcherSettingsPath) {
      for (const [name, validate] of Object.entries(desktopBackupFiles)) {
        if (!Object.hasOwn(settings.desktop, name)) continue;
        if (localPage) putFile(join(dirname(launcherSettingsPath), name), JSON.stringify(validate(settings.desktop[name])));
        else skipped.push('监听范围、端口和全局听写需在电脑本机管理页恢复。');
      }
    }
  }
  if (keys) {
    if (![keys.speech, keys.tts, keys.translation, keys.notifications, keys.relay, keys.clients].every(isRecord)) {
      throw new Error('备份中的服务配置无效。');
    }
    const speech = { ...keys.speech, revision: randomUUID() };
    if (speech.mode === 'windows-offline' && process.platform !== 'win32' ||
        speech.mode === 'local-stream' && (speechRoute(speech).engine === 'unavailable' ||
          speechRoute(speech).engine !== 'voice3' && !modelAvailability.asrReady(speech.localModel))) {
      Object.assign(speech, { mode: speechConfig.mode, localModel: speechConfig.localModel,
          localEngine: speechConfig.localEngine, refineMode: speechConfig.refineMode, localOnly: speechConfig.localOnly,
          voice3Mode: speechConfig.voice3Mode, voice3SilenceMs: speechConfig.voice3SilenceMs,
          voice3OnlineTerms: speechConfig.voice3OnlineTerms });
      if (speech.mode === 'cloud') {
        Object.assign(speech, { baseUrl: speechConfig.baseUrl, model: speechConfig.model, apiKey: speechConfig.apiKey });
      }
      skipped.push('目标电脑缺少对应的本地转写功能或模型，已保留原转写模式和服务。');
    }
    next.speech = normalizeSpeechConfig(speech, { ...speechConfig, apiKey: '', polishApiKey: '' });
    const tts = { ...keys.tts, revision: randomUUID() };
    if (tts.mode === 'local' && !modelAvailability.ttsReady(tts.localModel)) {
      Object.assign(tts, { mode: ttsConfig.mode, localModel: ttsConfig.localModel, localSpeakerId: ttsConfig.localSpeakerId });
      if (tts.mode === 'azure') {
        Object.assign(tts, { azureKey: ttsConfig.azureKey, azureRegion: ttsConfig.azureRegion, azureVoice: ttsConfig.azureVoice });
      } else if (tts.mode === 'cloud') {
        Object.assign(tts, { apiKey: ttsConfig.apiKey, baseUrl: ttsConfig.baseUrl, model: ttsConfig.model, voice: ttsConfig.voice });
      }
      skipped.push('目标电脑尚未部署所选朗读模型，已保留原朗读模式和服务。');
    }
    next.tts = normalizeTtsConfig(tts, { ...ttsConfig, apiKey: '', azureKey: '' }, next.speech);
    next.translation = validateTranslationConfig(keys.translation, { ...translationConfig, llmApiKey: '' });
    next.notifications = normalizeNotificationConfig(keys.notifications, { ...notificationConfig, secret: '', webhookUrl: '' });
    next.relay = normalizeRelayConfig(keys.relay, { ...relayConfig, accessToken: '' });
  }
  if (remote && next.relay) {
    next.relay.policy = relayConfig.policy;
    skipped.push('公网恢复保留了目标电脑的中继访问策略。');
  }
  const clientConfig = remote && !relayConfig.policy.allowFullAuto ? undefined : keys?.clients;
  if (keys && !clientConfig) skipped.push('目标电脑的公网权限策略保留了现有客户端配置和 MCP。');
  const client = planClientBackup(accounts, clientConfig, accountStore.load(), accountStore.accountsRoot, backupHomes);
  const commitMcp = mcpSharing.prepareRestore(client.files);
  if (accounts?.pools) {
    for (const id of ['codex', 'kimi', 'antigravity']) {
      const pool = accounts.pools[id];
      if (!pool) continue;
      if (!Array.isArray(pool.memberIds) || pool.memberIds.some(member => member !== id &&
          !client.accounts.some(account => account.id === member && account.client === id))) throw Error('备份中的聚合账号无效。');
      if (remote && !relayConfig.policy.allowFullAuto) { skipped.push('公网权限策略保留了本机账号池。'); continue; }
      putFile(join(moraiData, id + '-pool.json'), JSON.stringify({ enabled: pool.enabled === true,
        memberIds: [...new Set(pool.memberIds)], revision: randomUUID() }));
      skipped.push('账号池设置将在下次打开 MORAI 时生效。');
    }
  }
  for (const [path, text] of client.files) putFile(path, text);
  skipped.push(...client.skipped);
  if (accounts) next.accounts = { version: 1, accounts: client.accounts };
  if (pairing?.long) {
    const { enabled, code } = pairing.long;
    if (typeof enabled !== 'boolean' || typeof code !== 'string' || !/^[2-9A-HJKMNP-Z]{4}(?:-[2-9A-HJKMNP-Z]{4}){4}$/.test(code)) {
      throw new Error('备份中的长效配对码无效。');
    }
    if (enabled !== longPairing?.enabled || code !== longPairing?.code) next.pairing = { enabled, code, revision: randomUUID() };
  }
  if (devices) next.devices = devices;
  return { next, stores, skipped: [...new Set(skipped)], client, commitMcp };
}

async function handleConfigurationBackup(request, response, endpoint, hasAccess, fromStartup) {
  if (!protectedBackupRequest(request, endpoint)) {
    return json(response, 403, { error: '全量备份需要电脑本机管理入口、HTTPS 或加密中继。' });
  }
  if (backupInProgress) return json(response, 429, { error: '正在处理另一项配置备份，请稍后重试。' });
  const body = await readJson(request, maxBackupBytes);
  if (!hasAccess()) return json(response, 401, { error: '请重新解锁配置中心。' });
  if (backupInProgress) return json(response, 429, { error: '正在处理另一项配置备份，请稍后重试。' });
  backupInProgress = true;
  try {
    if (body?.action === 'export') {
      const selection = selectedBackupGroups(body.groups);
      const backup = await encryptBackup(backupSnapshot(selection, body.browser), body.password);
      if (!hasAccess()) return json(response, 401, { error: '请重新解锁配置中心。' });
      return json(response, 200, backup);
    }
    if (!['preview', 'restore'].includes(body?.action)) return json(response, 400, { error: '无效的备份操作。' });
    let source;
    let selection;
    let devices;
    let selected;
    let deviceVersion;
    let plan;
    const remote = isInternalRelayRequest(request);
    try {
      source = await decryptBackup(body.backup, body.password);
      if (!hasAccess()) return json(response, 401, { error: '请重新解锁配置中心。' });
      const available = backupGroups.filter(key => isRecord(source[key]));
      if (body.action === 'preview') {
        const settings = source.keys || source.settings || {};
        const missing = backupModels(settings);
        return json(response, 200, { groups: available, missing });
      }
      selection = selectedBackupGroups(body.groups, available);
      selected = Object.fromEntries(selection.map(group => [group, source[group]]));
      if (selected.pairing) {
        deviceVersion = JSON.stringify(relayDeviceStore.backupRecords());
        devices = await planBackupDevices(selected.pairing.devices);
      }
      if (!hasAccess()) return json(response, 401, { error: '请重新解锁配置中心。' });
      if (devices && deviceVersion !== JSON.stringify(relayDeviceStore.backupRecords())) {
        return json(response, 409, { error: '目标电脑的公网设备刚发生变化，请重试。' });
      }
      plan = planBackupRestore(selected, devices, remote, !remote && sameComputerPage(request, endpoint));
    } catch (error) {
      return json(response, 400, { error: error.message });
    }
    const { next, stores, skipped, client } = plan;
    const updatedAccess = next.network && webAccess(host, port, next.network.origins, ipv6Host, access);
    writeImportedConfiguration(next, stores);
    plan.commitMcp?.();
    uiPreferences = next.ui ?? uiPreferences;
    clientDefaults = next.clientDefaults ?? clientDefaults;
    speechConfig = next.speech ?? speechConfig;
    ttsConfig = next.tts ?? ttsConfig;
    translationConfig = next.translation ?? translationConfig;
    notificationConfig = next.notifications ?? notificationConfig;
    if (updatedAccess) {
      config = next.network;
      configRevision = randomUUID();
      access = updatedAccess;
      shareLinks.close(owner => owner.startsWith('direct:') && !validDirectShare(owner));
      chatgptPhoneLogin?.revoke(endpoint => !access.endpoints.includes(endpoint));
      for (const [client, source] of streams) {
        if (!access.endpoints.includes(source)) client.end('event: unpaired\ndata: {}\n\n');
      }
    }
    for (const account of client.accounts.filter(account => client.installed.has(account.id))) {
      accountAuth.cancel(account.id);
      const provider = providerRegistry.unregister(account.id);
      void provider?.close?.().catch(() => {});
      try {
        const updated = instantiateAccountProvider(account);
        if (updated) providerRegistry.register(updated);
      } catch {
        skipped.push('部分账号将在 MORAI 重启后重新载入。');
      }
    }
    currentMachine();
    if (next.pairing) {
      updateLongPairing(next.pairing, { logCode: false });
      if (!fromStartup && !remote && next.pairing.enabled) {
        const previouslyPaired = request.headers.cookie?.split(/;\s*/).some(cookie =>
          cookie.startsWith(endpoint.sessionName + '='));
        response.setHeader('Set-Cookie', sessionCookie(endpoint, previouslyPaired
          ? longSession(endpoint, next.pairing.revision) : managementSession(endpoint, next.pairing.revision)));
      }
    }
    const reconnectRelay = next.relay && next.relay.accessToken !== relayConfig.accessToken;
    const syncRelay = next.relay && JSON.stringify(next.relay) !== JSON.stringify(relayConfig);
    if (next.relay) relayConfig = next.relay;
    if (syncRelay || next.devices) {
      stopRelayWeb();
      resetPrimaryConnection();
    }
    for (const device of next.devices?.devices ?? []) if (device.revoked) primary.revokeDevice(device.publicKeyB64);
    if (syncRelay || next.devices) {
      // Let the restoring device receive its result before reconfiguring tunnels.
      response.once('finish', () => setTimeout(() => {
        if (reconnectRelay) relayHost?.reconnectAll();
        else if (syncRelay) relayHost?.sync();
        for (const device of next.devices?.devices ?? []) {
          if (device.revoked) relayHost?.disconnectDevice(device.id, 'DEVICE_REVOKED');
        }
      }, 500).unref());
    }
    if (next.speech?.mode === 'local-stream') {
      void localAsr.ensureRecognizer(next.speech.localModel).catch(() => {});
      if (next.speech.autoPunctuation !== false) void localAsr.ensurePunctuator().catch(() => {});
    }
    if (next.tts?.mode === 'local') void localTts.warmup(next.tts.localModel);
    logEvent(endpoint, '已恢复 MORAI 全量配置备份');
    return json(response, 200, { ok: true, applied: selection, skipped, browser: backupBrowserSettings(selected.settings?.browser) });
  } finally { backupInProgress = false; }
}

async function desktopReadiness(reserve, forced = false, ownWrites = 0) {
  function reason(activities) {
    if (speechBundles.busy) return '正在下载语音组合包';
    if (software.installing()) return '正在安装或升级客户端';
    // Forced restarts may interrupt interactive work, but must not discard
    // queued messages or leave a write, backup or transfer half committed.
    const critical = blockingWork({ copying: workspaceCopy.busy(), backup: backupInProgress });
    if (critical) return critical;
    if (pendingWrites > ownWrites || sendingThreads.size || drainingDeferredCodex.size || [...tracks.values()].some(track => track.writing)) {
      return '正在写入数据或发送消息';
    }
    if ([...deferredCodexSends.values()].some(queue => queue.length)) return '有排队消息，请先发送或取消';
    for (const provider of providerRegistry.list()) {
      const busy = provider.restartBlocker?.();
      if (busy) return busy;
    }
    if (forced) return '';
    return blockingWork({
      terminal: terminalWsServer.clients.size > 0, recording: speechWsServer.clients.size > 0,
      sending: [...tracks.values()].some(isCodexTrackActive), activities
    });
  }
  const busy = reason();
  if (busy) return { busy };
  if (!forced) {
    const { agents } = await conversationActivity(true);
    const after = reason(agents);
    if (after) return { busy: after };
  }
  if (reserve) drainingUntil = Date.now() + 8000;
  return { busy: '' };
}

let readingClientVersions;
async function configure(request, response, endpoint, pathname, searchParams) {
  const post = request.method === 'POST';
  if (post && pathname === '/api/configuration/unlock') {
    const credentials = await readJson(request);
    const grant = managementGrant(endpoint, credentials, startup, longPairing);
    if (!grant) return json(response, 403, { error: '管理链接已失效或长效配对码无效，请查看当前启动窗口。' });
    response.setHeader('Set-Cookie', sessionCookie(endpoint, grant));
    return json(response, 200, { ok: true });
  }
  const cookies = request.headers.cookie?.split(/;\s*/) ?? [];
  const fromStartup = cookies.includes(managementSession(endpoint));
  const hasAccess = () => hasManagementAccess(cookies, endpoint, request);
  const locked = () => json(response, 401, { error: '请打开启动窗口中的管理链接，或输入当前启用的长效配对码。' });
  if (!hasAccess()) return locked();
  const scope = pathname.split('/')[3];
  if (post && (scope === 'mcp' && primary.follows('mcpSync') ||
      scope === 'client-defaults' && primary.follows('preferences') ||
      ['speech', 'tts', 'translation', 'notifications'].includes(scope) && primary.follows(scope) &&
      !pathname.endsWith('/test') && !pathname.endsWith('-test') && !pathname.endsWith('install'))) {
    return json(response, 409, { error: '已经随主机更新' });
  }
  if (pathname === '/api/configuration/software') {
    const relay = isInternalRelayRequest(request);
    const authorized = () => hasAccess() && access.endpoints.includes(endpoint) &&
      (!relay || (request.headers['x-morai-update-owner'] === '1' && relayConfig.policy.allowConfiguration));
    if (!authorized()) return json(response, 403, { error: '请使用本机管理页面或同账号的授权设备管理软件。' });
    const writable = sameComputerPage(request, endpoint) || protectedBackupRequest(request, endpoint);
    if (request.method === 'GET' && searchParams.get('alerts') === '1') return json(response, 200, { alerts: software.alerts() });
    if (request.method === 'GET') return json(response, 200, { ...software.view(), writable });
    if (!post) return json(response, 405, { error: '无效的软件管理操作。' });
    const body = await readJson(request, 1024);
    if (!writable && !['scan', 'check', 'test'].includes(body?.action)) {
      return json(response, 403, { error: '请从本机管理页、HTTPS 或同账号加密中继操作。' });
    }
    const result = software.start(body, authorized);
    if (software.installing()) logEvent(endpoint, '已请求安装或升级客户端 ' + body.id);
    return json(response, result.job?.running ? 202 : 200, { ...result, writable });
  }
  if (request.method === 'GET' && pathname === '/api/configuration/client-versions') {
    readingClientVersions ??= clientVersions({ engines, providers: providerRegistry.list(), archive: options.archive })
      .finally(() => { readingClientVersions = undefined; });
    const result = await readingClientVersions;
    return hasAccess() ? json(response, 200, result) : locked();
  }
  if (pathname === '/api/configuration/primary') {
    if (request.method === 'GET') return json(response, 200, primaryView());
    const localPage = sameComputerPage(request, endpoint);
    if (!post || (!localPage && !protectedBackupRequest(request, endpoint)) ||
        isInternalRelayRequest(request) && (request.headers['x-morai-update-owner'] !== '1' || !relayConfig.policy.allowConfiguration)) {
      return json(response, 403, { error: '请从本机管理页面、HTTPS 或同账号加密中继管理主力机。' });
    }
    // Separate client/name selections for the primary and local catalogs.
    const body = await readJson(request, 192 * 1024);
    const routes = body?.action === 'mcp-routes';
    if (isInternalRelayRequest(request) && !relayConfig.policy.allowFullAuto &&
        (routes || body?.scopes?.some?.(key => ['mcp', 'mcpSync'].includes(key)))) {
      return json(response, 403, { error: '当前公网权限策略不允许授权 MCP，请在本机管理。' });
    }
    const authorized = () => hasAccess() && access.endpoints.includes(endpoint);
    if (routes) {
      if (!authorized()) return locked();
      mcpSharing.setRoutes(body);
    } else {
      const result = await primary.manage(body, authorized);
      if (!result.role) return json(response, 200, result);
    }
    await mcpSharing.refresh();
    codexMcpCache.at = 0;
    return json(response, 200, primaryView());
  }
  if (post && (pathname === syncRoute || pathname === mobileRoute)) {
    const relay = isInternalRelayRequest(request);
    if (!relay && pathname === syncRoute) return locked();
    if (!updateDir) return json(response, 409, { error: '请用 MORAI 桌面版启动服务后再更新。' });
    const data = await readJson(request, 4096);
    const deviceId = request.headers['x-morai-remote-device'];
    if (relay) {
      const device = relayDeviceStore.findById(deviceId);
      if (request.headers['x-morai-update-owner'] !== '1' || !relayConfig.policy.allowConfiguration ||
          !device || device.revoked) return json(response, 403, { error: '请使用发起端同一账号的已授权设备访问配置中心。' });
    }
    if (!hasAccess()) return locked();
    try {
      const reply = pathname === syncRoute
        ? serveUpdatePeer(updateDir, deviceId, data, Date.now(), mobileUpdates.publisher)
        : await mobileUpdates.request(data);
      return json(response, 200, reply);
    } catch (error) {
      const message = error.code === 'HOST_OFFLINE' ? '更新发起端离线，请待它上线后刷新。' :
        error.code || error instanceof TypeError || error instanceof SyntaxError ? '更新服务暂不可用，请稍后重试。' : error.message;
      return json(response, 409, { error: message });
    }
  }
  if (post && updateDir && pathname === '/api/configuration/desktop-updates/local') {
    if (!fromStartup || isInternalRelayRequest(request)) return locked();
    const { action, batch } = await readJson(request, 4096);
    if (action === 'mobile') return json(response, 200, mobileUpdates.desktop(batch));
    if (action === 'ready' || action === 'reserve') return json(response, 200, await desktopReadiness(action === 'reserve'));
    if (action === 'force-ready' || action === 'force-reserve') return json(response, 200, await desktopReadiness(action === 'force-reserve', true));
    if (action === 'apply') {
      const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
      return json(response, 200, liveAssets.apply(updateDir, batch, pkg));
    }
    return json(response, 400, { error: '不支持的更新请求。' });
  }
  const copyRoute = post && pathname.match(/^\/api\/configuration\/copy\/(prepare|select|read|targets|folders|workspaces|begin|write|cancel|push|status|reconnect|verify|scan-dir)$/);
  if (copyRoute) {
    const maxBody = ['write', 'prepare', 'select', 'verify'].includes(copyRoute[1]) ? 12 * 1024 * 1024 : 65536;
    const body = await readJson(request, maxBody);
    if (!hasAccess()) return locked();
    const result = await workspaceCopy.request(copyRoute[1], body);
    if (result.ids?.length) logEvent(endpoint, '收到会话/项目副本 · ' + result.ids.length + ' 条会话');
    else if (result.syncMode === 'incremental') logEvent(endpoint, '收到增量同步 · ' + (result.files || 0) + ' 个文件');
    return json(response, 200, result);
  }
  if (post && pathname === backupPath) return handleConfigurationBackup(request, response, endpoint, hasAccess, fromStartup);
  if (post && pathname === '/api/configuration/transfer/models') {
    const profile = await readJson(request, maxConfigurationTransferBytes);
    if (!hasAccess()) return locked();
    planConfigurationImport(profile, backupContext(), modelAvailability);
    return json(response, 200, { missing: backupModels(profile.settings) });
  }
  if (pathname === '/api/configuration/transfer') {
    const current = () => ({ ui: uiPreferences, clientDefaults, speech: speechConfig, tts: ttsConfig, translation: translationConfig });
    if (request.method === 'GET') return json(response, 200, exportConfiguration(current()));
    if (post) {
      const profile = await readJson(request, maxConfigurationTransferBytes);
      if (!hasAccess()) return locked();
      const previous = current();
      let plan;
      try {
        plan = planConfigurationImport(profile, previous, {
          platform: process.platform,
          asrReady: id => localAsr.isReady(id),
          ttsReady: id => localTts.isReady(id)
        });
      } catch (error) {
        return json(response, 400, { error: error.message });
      }
      const { next, skipped } = plan;
      if (next.speech?.mode === 'local-stream' &&
          (previous.speech.mode !== next.speech.mode || previous.speech.localModel !== next.speech.localModel)) {
        await localAsr.ensureRecognizer(next.speech.localModel);
        if (!hasAccess()) return locked();
        const latest = current();
        if (Object.keys(next).some(key => latest[key] !== previous[key]) || latest.speech !== previous.speech) {
          return json(response, 409, { error: '目标配置在导入时发生变更，请重试。' });
        }
      }
      writeImportedConfiguration(next, transferStores);
      uiPreferences = next.ui ?? uiPreferences;
      clientDefaults = next.clientDefaults ?? clientDefaults;
      speechConfig = next.speech ?? speechConfig;
      ttsConfig = next.tts ?? ttsConfig;
      translationConfig = next.translation ?? translationConfig;
      currentMachine();
      if (next.speech?.mode === 'local-stream' && next.speech.autoPunctuation !== false) {
        void localAsr.ensurePunctuator().catch(() => {});
      }
      if (next.tts?.mode === 'local') void localTts.warmup(next.tts.localModel);
      logEvent(endpoint, '已导入 MORAI 配置');
      return json(response, 200, { ok: true, applied: Object.keys(next), skipped });
    }
  }
  if (request.method === 'GET' && pathname === '/api/configuration/qr') {
    const entry = access.endpoints.find(item => item.origin === searchParams.get('origin'));
    if (!entry) return json(response, 404, { error: '入口已移除，请刷新配置。' });
    if (!longPairing?.enabled) return json(response, 409, { error: '长效配对码已停用，请先启用。' });
    const png = await QRCode.toBuffer(pairingLink(entry, longPairing.code), { scale: 6, margin: 4 });
    response.writeHead(200, { 'Content-Type': 'image/png' });
    return response.end(png);
  }
  const settingsView = searchParams.get('view') === 'network' ? networkView : configurationView;
  if (request.method === 'GET' && pathname === '/api/configuration') return json(response, 200, settingsView());
  if (post && pathname === '/api/configuration') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    if (body?.revision !== configRevision) return json(response, 409, { error: '配置已变更，请重新载入后编辑。' });
    const next = bridgeConfig(body.config);
    if (next.ipv6Mode === 'manual' && !hasLocalIpv6(next.ipv6Address)) throw new Error('指定的 IPv6 地址尚未分配给这台电脑。');
    const futureIpv6 = next.ipv6Mode === 'manual' ? next.ipv6Address :
      next.ipv6Mode === 'auto' && isIP(host) === 4 ? matchingIpv6(host) : undefined;
    if (futureIpv6 !== ipv6Host) webAccess(host, port, next.origins, futureIpv6);
    const updated = webAccess(host, port, next.origins, ipv6Host, access);
    writeConfig(configPath, next);
    config = next;
    configRevision = randomUUID();
    access = updated;
    shareLinks.close(owner => owner.startsWith('direct:') && !validDirectShare(owner));
    chatgptPhoneLogin?.revoke(endpoint => !access.endpoints.includes(endpoint));
    for (const [client, source] of streams) {
      if (!access.endpoints.includes(source)) client.end('event: unpaired\ndata: {}\n\n');
    }
    return json(response, 200, settingsView());
  }
  if (request.method === 'GET' && pathname === '/api/configuration/long-code' && longPairing) {
    return json(response, 200, { code: longPairing.code });
  }
  if (post && pathname === '/api/configuration/long-pairing') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    if (!['enable', 'disable', 'regenerate', 'set'].includes(body?.action)) throw new Error('未知的长效配对操作。');
    const current = loadLongPairing();
    if (body.revision !== current.revision) return json(response, 409, { error: '配对设置已变更，请重新载入。' });
    updateLongPairing(changeLongPairing(body.action, longPairingPath, body.code));
    if (!fromStartup) {
      if (!longPairing.enabled) return json(response, 200, { locked: true });
      response.setHeader('Set-Cookie', sessionCookie(endpoint, managementSession(endpoint, longPairing.revision)));
    }
    return json(response, 200, settingsView());
  }
  if (request.method === 'GET' && pathname === '/api/configuration/speech/local') {
    return json(response, 200, {
      speech: speechView(), following: ['speech', 'tts'].filter(key => primary.follows(key))
    });
  }
  if (post && scope === 'speech' && speechBundles.busy && pathname !== '/api/configuration/speech/local/cancel')
    return json(response, 409, { error: '语音组合包正在准备中，请等待完成或取消下载。' });
  if (post && pathname === '/api/configuration/speech') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const previous = speechConfig;
    if (body?.revision && previous.revision && body.revision !== previous.revision) {
      return json(response, 409, { error: '语音转写配置已变更，请重新载入后编辑。' });
    }
    if (body?.bundle !== undefined && (!tiers.some(t => t.id === body.bundle) ||
        !hostEngines.includes(body.engine ?? 'auto') || !body.revision)) {
      return json(response, 400, { error: '无效的组合包，请刷新。' });
    }
    const plan = body?.bundle && hostBundle(body.bundle, speechView(), body.engine ?? 'auto');
    const next = normalizeSpeechConfig({ ...(plan ? plan.config : body), revision: randomUUID() }, previous);
    const route = speechRoute(next);
    if (route.engine === 'unavailable') {
      return json(response, 409, { error: next.localEngine === 'voice3' ?
        'Voice 3.0 尚未安装或未允许配对。请在 Windows 客户端检查语音设置。' :
        '未检测到支持的 GPU 识别组件，已保留现有配置。' });
    }
    const apply = () => {
      speechBundles.clear();
      writeSpeechConfig(speechConfigPath, next);
      speechConfig = next;
      currentMachine();
      if (route.engine !== 'voice3' && next.refineMode === 'qwen-gpu') void localAsr.warmup(next.localModel, next);
      else if (previous.refineMode === 'qwen-gpu') localAsr.releaseGpu();
      if (next.mode === 'local-stream' && route.engine !== 'voice3' && next.autoPunctuation !== false) void localAsr.ensurePunctuator().catch(() => {});
      logEvent(endpoint, route.engine === 'voice3' ? '已启用配对电脑 Voice 3.0' : next.mode === 'local-stream'
        ? `已切换本地开源流式语音 · ${next.localModel}`
        : next.mode === 'cloud' ? `已启用云端语音转写 · ${next.model}`
          : next.mode === 'windows-offline' ? '已切换为 Windows 离线语音' : '已停用语音转写');
    };
    if (plan?.parts.length) {
      speechBundles.start(plan, () => !shuttingDown && previous === speechConfig && !primary.follows('speech') &&
        access.endpoints.includes(endpoint) && hasAccess() && speechRoute(next).engine !== 'unavailable', apply);
      return json(response, 202, { speech: speechView() });
    }
    if (next.mode === 'local-stream' && route.engine !== 'voice3') {
      if (!localAsr.isReady(next.localModel)) {
        return json(response, 409, { error: '所选本地流式模型尚未下载完成，请先点击「一键部署并启用」。' });
      }
      if (['sensevoice', 'qwen3'].includes(next.refineMode) && !localAsr.isRefinerReady(next.refineMode)) {
        return json(response, 409, { error: '请先下载所选的本地精修模型。' });
      }
      if (next.neuralVad && !localAsr.isRefinerReady('silero')) {
        return json(response, 409, { error: '请先下载 Silero 语音活动检测模型。' });
      }
      await localAsr.ensureRecognizer(next.localModel);
    }
    if (speechConfig !== previous) return json(response, 409, { error: '语音转写配置已变更，请重新载入后编辑。' });
    apply();
    return json(response, 200, { speech: speechView() });
  }
  if (post && pathname === '/api/configuration/speech/local/install') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const modelId = typeof body?.modelId === 'string' && body.modelId.trim() ? body.modelId.trim() : speechConfig.localModel;
    const autoEnable = body?.autoEnable !== false;
    const includePunctuation = typeof body?.includePunctuation === 'boolean'
      ? body.includePunctuation
      : speechConfig.autoPunctuation !== false;
    const revision = speechConfig.revision;
    const status = localAsr.startInstall(modelId, {
      includePunctuation,
      onComplete(installedId) {
        if (!autoEnable || primary.follows('speech') || revision !== speechConfig.revision) return;
        const next = normalizeSpeechConfig({
          localEngine: 'cpu', localOnly: true, refineMode: 'off',
          mode: 'local-stream',
          localModel: installedId,
          revision: randomUUID()
        }, speechConfig);
        writeSpeechConfig(speechConfigPath, next);
        speechConfig = next;
        currentMachine();
        logEvent(endpoint, `本地开源流式语音部署完成并已启用 · ${installedId}`);
      }
    });
    return json(response, 202, { speech: speechView(status) });
  }
  if (post && pathname === '/api/configuration/speech/local/refine-install') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const id = body?.modelId ?? 'sensevoice';
    if (!['sensevoice', 'qwen3', 'silero'].includes(id)) return json(response, 400, { error: '无效的语音模型。' });
    const status = localAsr.startInstall(speechConfig.localModel, { refine: id });
    return json(response, 202, { speech: speechView(status) });
  }
  if (post && pathname === '/api/configuration/speech/local/refine-delete') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const id = body?.modelId ?? 'sensevoice';
    localAsr.deleteRefiner(id);
    if (speechConfig.refineMode === id || (id === 'silero' && speechConfig.neuralVad)) {
      const next = normalizeSpeechConfig(id === 'silero' ? { neuralVad: false } : { refineMode: 'off' }, speechConfig);
      writeSpeechConfig(speechConfigPath, next);
      speechConfig = next;
      currentMachine();
    }
    return json(response, 200, { speech: speechView() });
  }
  if (post && pathname === '/api/configuration/speech/local/punct-install') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const status = localAsr.startPunctuationInstall(speechConfig.localModel, {
      onComplete() {
        if (body?.autoEnable !== false && !primary.follows('speech') && !speechConfig.autoPunctuation) {
          const next = normalizeSpeechConfig({ autoPunctuation: true, revision: randomUUID() }, speechConfig);
          writeSpeechConfig(speechConfigPath, next);
          speechConfig = next;
        }
        logEvent(endpoint, '本地自动标点模型（CT-Transformer）部署完成');
      }
    });
    return json(response, 202, { speech: speechView(status) });
  }
  if (post && pathname === '/api/configuration/speech/local/punct-delete') {
    await readJson(request);
    if (!hasAccess()) return locked();
    localAsr.deletePunctuationModel();
    logEvent(endpoint, '已删除本地自动标点模型');
    return json(response, 200, { speech: speechView() });
  }
  if (post && pathname === '/api/configuration/speech/local/cancel') {
    await readJson(request);
    if (!hasAccess()) return locked();
    speechBundles.cancel();
    localAsr.cancelInstall();
    return json(response, 200, { speech: speechView() });
  }
  if (post && pathname === '/api/configuration/speech/local/delete') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const modelId = typeof body?.modelId === 'string' && body.modelId.trim() ? body.modelId.trim() : speechConfig.localModel;
    localAsr.deleteModel(modelId);
    if (speechConfig.mode === 'local-stream' && !useVoice3() && speechConfig.localModel === modelId) {
      const fallbackMode = 'windows-offline';
      const next = normalizeSpeechConfig({ mode: fallbackMode, revision: randomUUID() }, speechConfig);
      writeSpeechConfig(speechConfigPath, next);
      speechConfig = next;
      currentMachine();
    }
    return json(response, 200, { speech: speechView() });
  }
  if (post && pathname === '/api/configuration/speech/test') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const candidate = normalizeSpeechConfig({ ...body, mode: 'cloud', enabled: true }, speechConfig);
    const controller = new AbortController();
    response.once('close', () => { if (!response.writableEnded) controller.abort(); });
    const result = await testCloudSpeech(candidate, controller.signal);
    return json(response, 200, result);
  }
  if (post && pathname === '/api/configuration/speech/polish-test') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const candidate = normalizeSpeechConfig({ ...body, polishEnabled: true }, speechConfig);
    const controller = new AbortController();
    response.once('close', () => { if (!response.writableEnded) controller.abort(); });
    const result = await testPolishLlm(candidate, controller.signal);
    return json(response, 200, result);
  }
  if (request.method === 'GET' && pathname === '/api/configuration/tts/local') {
    return json(response, 200, {
      tts: publicTtsConfig(ttsConfig, localTts.getStatus(ttsConfig.localModel), speechConfig)
    });
  }
  if (post && pathname === '/api/configuration/tts') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    if (body?.revision && ttsConfig.revision && body.revision !== ttsConfig.revision) {
      return json(response, 409, { error: '语音输出配置已变更，请重新载入后编辑。' });
    }
    const next = normalizeTtsConfig({ ...body, revision: randomUUID() }, ttsConfig, speechConfig);
    if (next.mode === 'local' && !localTts.isReady(next.localModel)) {
      return json(response, 409, { error: '所选本地 TTS 模型尚未下载完成，请先点击「一键下载并启用」。' });
    }
    writeTtsConfig(ttsConfigPath, next);
    ttsConfig = next;
    currentMachine();
    if (next.mode === 'local' && localTts.isReady(next.localModel)) {
      void localTts.warmup(next.localModel);
    }
    logEvent(endpoint, next.mode === 'local'
      ? `已启用本地离线语音合成 · ${next.localModel}`
      : next.mode === 'azure' ? `已启用 Azure Speech 官方 TTS · ${next.azureVoice} (${next.azureRegion})`
      : next.mode === 'cloud' ? `已启用云端/自建 TTS · ${next.model}` : next.mode === 'browser' ? '已切换为系统浏览器朗读' : '已关闭语音输出');
    return json(response, 200, { tts: publicTtsConfig(ttsConfig, localTts.getStatus(ttsConfig.localModel), speechConfig) });
  }
  if (post && pathname === '/api/configuration/tts/local/install') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const modelId = typeof body?.modelId === 'string' && body.modelId.trim() ? body.modelId.trim() : ttsConfig.localModel;
    const autoEnable = body?.autoEnable !== false;
    const status = localTts.startInstall(modelId, {
      onComplete(installedId) {
        if (!autoEnable || primary.follows('tts')) return;
        const spec = localTts.getStatus(installedId).models.find(m => m.id === installedId);
        const next = normalizeTtsConfig({
          mode: 'local',
          localModel: installedId,
          localSpeakerId: spec?.defaultSpeakerId ?? 0,
          revision: randomUUID()
        }, ttsConfig, speechConfig);
        writeTtsConfig(ttsConfigPath, next);
        ttsConfig = next;
        currentMachine();
        logEvent(endpoint, `本地离线 TTS 模型部署完成并已启用 · ${installedId}`);
      }
    });
    return json(response, 202, { tts: publicTtsConfig(ttsConfig, status, speechConfig) });
  }
  if (post && pathname === '/api/configuration/tts/local/cancel') {
    await readJson(request);
    if (!hasAccess()) return locked();
    localTts.cancelInstall();
    return json(response, 200, { tts: publicTtsConfig(ttsConfig, localTts.getStatus(ttsConfig.localModel), speechConfig) });
  }
  if (post && pathname === '/api/configuration/tts/local/delete') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const modelId = typeof body?.modelId === 'string' && body.modelId.trim() ? body.modelId.trim() : ttsConfig.localModel;
    localTts.deleteModel(modelId);
    if (ttsConfig.mode === 'local' && ttsConfig.localModel === modelId) {
      const next = normalizeTtsConfig({ mode: 'browser', revision: randomUUID() }, ttsConfig, speechConfig);
      writeTtsConfig(ttsConfigPath, next);
      ttsConfig = next;
      currentMachine();
    }
    return json(response, 200, { tts: publicTtsConfig(ttsConfig, localTts.getStatus(ttsConfig.localModel), speechConfig) });
  }
  if (post && pathname === '/api/configuration/tts/test') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const candidate = normalizeTtsConfig(body, ttsConfig, speechConfig);
    const sample = '你好，这是商用开源语音输出测试，欢迎使用，Hello World！';
    const controller = new AbortController();
    response.once('close', () => { if (!response.writableEnded) controller.abort(); });
    let audio;
    if (candidate.mode === 'local') {
      audio = await localTts.synthesize(sample, {
        modelId: candidate.localModel,
        speakerId: candidate.localSpeakerId,
        speed: candidate.speed
      });
    } else if (candidate.mode === 'azure') {
      audio = await synthesizeAzureTts(sample, candidate, controller.signal);
    } else if (candidate.mode === 'cloud') {
      audio = await synthesizeCloudTts(sample, candidate, speechConfig, controller.signal);
    } else {
      return json(response, 409, { error: '当前为浏览器朗读或已关闭，无需调用服务端试听接口。' });
    }
    response.writeHead(200, { 'Content-Type': audio.contentType, 'Content-Length': audio.buffer.length });
    return response.end(audio.buffer);
  }
  if (request.method === 'GET' && pathname === '/api/configuration/translation') {
    return json(response, 200, {
      translation: publicTranslationConfig(translationConfig, { cacheSize: translatorService.getCacheSize(), speechConfig })
    });
  }
  if (post && pathname === '/api/configuration/translation') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const next = validateTranslationConfig(body, translationConfig);
    writeTranslationConfig(translationConfigPath, next);
    translationConfig = next;
    logEvent(endpoint, `已更新翻译引擎配置 · ${next.engine}`);
    return json(response, 200, {
      translation: publicTranslationConfig(translationConfig, { cacheSize: translatorService.getCacheSize(), speechConfig })
    });
  }
  if (post && pathname === '/api/configuration/translation/test') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const candidate = validateTranslationConfig(body, translationConfig);
    const sample = typeof body?.sample === 'string' && body.sample.trim()
      ? body.sample.trim().slice(0, 300)
      : 'Hello! Global translation in MORAI is working properly with `code_block` preserved.';
    const targetLang = body?.targetLang === 'en' ? 'en' : 'zh-CN';
    const started = Date.now();
    const result = await translatorService.translateBatch(
      [{ id: 'test', text: sample, kind: 'reply' }],
      targetLang,
      { overrideConfig: candidate }
    );
    return json(response, 200, {
      ok: true,
      engine: result.engine,
      latencyMs: Date.now() - started,
      sample,
      translated: result.results[0]?.translated ?? sample
    });
  }
  if (post && pathname === '/api/configuration/translation/clear-cache') {
    if (!hasAccess()) return locked();
    translatorService.clearCache();
    return json(response, 200, {
      ok: true,
      translation: publicTranslationConfig(translationConfig, { cacheSize: translatorService.getCacheSize(), speechConfig })
    });
  }
  if (request.method === 'GET' && pathname === '/api/configuration/accounts') {
    return json(response, 200, { accounts: accountsView(), agents: providerRegistry.summaries(), codexPool: codexPool?.view(), pools: poolViews() });
  }
  const selection = post && pathname.match(/^\/api\/configuration\/(codex|kimi|antigravity)-pool\/thread$/);
  if (selection) {
    const body = await readJson(request, 4096);
    const pool = pools.get(selection[1]);
    const provider = pool && providerRegistry.get(pool.id);
    const key = body?.threadId;
    if (!hasAccess()) return locked();
    if (!pool?.enabled() || !provider || typeof key !== 'string' || !key || key.length > 512 || !provider.findThread(key)) {
      return json(response, 404, { error: '聚合会话不存在，请重新打开。' });
    }
    if (provider.threadBusy(key)) return json(response, 409, { error: '请先处理本会话的任务、队列或待确认请求。' });
    if (body.action === 'review') {
      const last = pool.threadView(key).events.at(-1);
      if (!pool.needsReview(key) || !last || last.at !== body.at || last.kind !== body.kind) {
        return json(response, 409, { error: '交接状态已改变，请重新核对。' });
      }
      pool.record(key, 'resolved');
    } else if (body.action === 'select') pool.selectThread(key, body);
    else return json(response, 400, { error: '未知的会话操作。' });
    provider.poolChanged(key);
    activityFeed.changed();
    return json(response, 200, { ok: true, scope: pool.threadView(key) });
  }
  const poolRoute = post && pathname.match(/^\/api\/configuration\/(codex|kimi|antigravity)-pool$/);
  if (poolRoute) {
    const client = poolRoute[1];
    const pool = pools.get(client);
    if (!pool) return json(response, 403, { error: '电脑端未允许接入该引擎。' });
    const body = await readJson(request, 8192);
    if (!hasAccess()) return locked();
    const existing = providerRegistry.get(pool.id);
    if (existing?.busy()) return json(response, 409, { error: '请等待聚合任务及排队消息结束后再调整账号池。' });
    pool.save(body);
    delete cachedClientModels[pool.id];
    providerRegistry.unregister(pool.id);
    registerPool(client);
    currentMachine();
    await existing?.close();
    logEvent(endpoint, CLIENT_DISPLAY_NAMES[client] + (pool.enabled() ? ' 已更新聚合模式' : ' 已停用聚合模式'));
    return json(response, 200, { codexPool: codexPool?.view(), pools: poolViews(), accounts: accountsView(), agents: providerRegistry.summaries() });
  }
  if (post && pathname === '/api/configuration/accounts') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    if (!engines.includes(body?.client)) return json(response, 403, { error: '请先在电脑端允许接入该引擎。' });
    const account = accountStore.create({
      client: body?.client,
      label: body?.label,
      region: body?.region,
      workspaceMode: body?.workspaceMode
    });
    if (account.client === 'kimi') {
      try { syncKimiSharedSessionsLink(account.homeDir, options['kimi-home'], account.workspaceMode); } catch {}
    }
    const provider = instantiateAccountProvider(account);
    if (provider) providerRegistry.register(provider);
    currentMachine();
    logEvent(endpoint, `已添加多账号 · ${CLIENT_DISPLAY_NAMES[account.client] || account.client} (${account.label})`);
    return json(response, 201, { account, accounts: accountsView(), agents: providerRegistry.summaries() });
  }
  if (post && pathname === '/api/configuration/accounts/workspace-mode') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    const nextMode = body?.workspaceMode === 'shared' ? 'shared' : body?.workspaceMode === 'isolated' ? 'isolated' : '';
    if (!nextMode) return json(response, 400, { error: '工作区模式无效。' });
    const account = accountStore.find(id);
    if (!account) return json(response, 404, { error: '找不到该账号。' });
    if (!engines.includes(account.client)) return json(response, 403, { error: '电脑端未允许接入该引擎。' });
    if (account.client === 'kimi') {
      syncKimiSharedSessionsLink(account.homeDir, options['kimi-home'], nextMode);
    }
    const updated = accountStore.update(id, { workspaceMode: nextMode });
    const existing = providerRegistry.unregister(id);
    if (existing) await existing.close?.().catch(() => {});
    const recreated = instantiateAccountProvider(updated);
    if (recreated) providerRegistry.register(recreated);
    currentMachine();
    logEvent(endpoint, `已切换多账号工作区模式 · ${id} -> ${nextMode}`);
    return json(response, 200, { account: updated, accounts: accountsView(), agents: providerRegistry.summaries() });
  }
  if (post && pathname === '/api/configuration/accounts/rename') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    if (!engines.includes(accountStore.find(id)?.client)) return json(response, 403, { error: '电脑端未允许接入该引擎。' });
    const updated = accountStore.rename(id, body?.label);
    const existing = providerRegistry.unregister(id);
    if (existing) await existing.close?.().catch(() => {});
    const recreated = instantiateAccountProvider(updated);
    if (recreated) providerRegistry.register(recreated);
    currentMachine();
    logEvent(endpoint, `已重命名多账号 · ${id} -> ${updated.label}`);
    return json(response, 200, { account: updated, accounts: accountsView(), agents: providerRegistry.summaries() });
  }
  if (post && pathname === '/api/configuration/accounts/delete') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    if (!engines.includes(accountStore.find(id)?.client)) return json(response, 403, { error: '电脑端未允许接入该引擎。' });
    if (poolForMember(id)) return json(response, 409, { error: '请先在聚合设置中移除此账号并保存。' });
    accountAuth.cancel(id);
    const existing = providerRegistry.unregister(id);
    if (existing) await existing.close?.().catch(() => {});
    accountStore.remove(id, { removeData: body?.removeData === true });
    currentMachine();
    logEvent(endpoint, `已删除多账号 · ${id}`);
    return json(response, 200, { ok: true, accounts: accountsView(), agents: providerRegistry.summaries() });
  }
  if (post && pathname === '/api/configuration/accounts/login') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    if (poolForMember(id) && providerRegistry.get(poolForMember(id).id)?.busy()) {
      return json(response, 409, { error: '请等待聚合任务结束后再更换此账号的登录。' });
    }
    const custom = accountStore.find(id);
    const target = custom || (id === 'codex'
      ? { id: 'codex', client: 'codex', label: '默认', homeDir: codexHome }
      : id === 'kimi'
        ? { id: 'kimi', client: 'kimi', label: '默认', homeDir: options['kimi-home'], region: body?.region || 'mainland-cn' }
        : null);
    if (!target) return json(response, 404, { error: '找不到该账号。' });
    if (!engines.includes(target.client)) return json(response, 403, { error: '电脑端未允许接入该引擎。' });
    let login;
    if (target.client === 'codex') {
      if (body?.method === 'api-key') {
        login = await accountAuth.loginCodexApiKey(target, body?.apiKey, { onSucceeded: () => currentMachine() });
      } else {
        login = accountAuth.startCodexDeviceLogin(target, { onSucceeded: () => currentMachine() });
      }
    } else if (target.client === 'kimi') {
      login = accountAuth.startKimiDeviceLogin(target, { region: body?.region || target.region, onSucceeded: () => currentMachine() });
    } else if (target.client === 'antigravity') {
      if (!custom) return json(response, 409, { error: '默认 Antigravity 账号请直接在桌面启动器中开启 CDP。' });
      login = await accountAuth.launchAntigravityAccount(custom, {
        onPortAssigned: (assignedPort, ep, pid) => {
          accountStore.update(custom.id, { cdpPort: assignedPort });
          const provider = providerRegistry.get(custom.id);
          void provider?.setCdpEndpoint?.(ep, { port: assignedPort, pid });
          currentMachine();
        }
      });
      if (login.endpoint) {
        const provider = providerRegistry.get(custom.id);
        await provider?.setCdpEndpoint?.(login.endpoint, { port: login.port });
        currentMachine();
      }
    }
    logEvent(endpoint, `已发起多账号登录 · ${target.client} (${target.label})`);
    return json(response, 200, { login, accounts: accountsView(), agents: providerRegistry.summaries() });
  }
  if (post && pathname === '/api/configuration/accounts/login/cancel') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    accountAuth.cancel(id);
    return json(response, 200, { ok: true, accounts: accountsView() });
  }
  if (request.method === 'GET' && pathname === '/api/configuration/client-defaults/models') {
    await refreshClientDefaultModels();
    return json(response, 200, { clientDefaults: publicClientDefaults(clientDefaults, cachedClientModels) });
  }
  if (post && pathname === '/api/configuration/client-defaults') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const next = normalizeClientDefaults(body, clientDefaults);
    writeClientDefaults(clientDefaultsPath, next);
    clientDefaults = next;
    logEvent(endpoint, '已更新客户端默认模型与审批权限设置');
    return json(response, 200, { ok: true, clientDefaults: publicClientDefaults(clientDefaults, cachedClientModels) });
  }
  if (request.method === 'GET' && pathname === '/api/configuration/mcp') {
    if (primary.follows('mcpSync')) return json(response, 200, { mcp: null });
    return json(response, 200, { mcp: mcpManager.list({ projectId: searchParams.get('projectId') ?? '' }) });
  }
  if (post && /^\/api\/configuration\/mcp\/(save|toggle|sync|sync-accounts|delete)$/.test(pathname)) {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    if (primary.follows('mcpSync') || primary.follows('mcp') && !body?.revision) {
      return json(response, 409, { error: 'MCP 配置来源已变化，请刷新后重试。' });
    }
    if (primary.follows('mcp') && isInternalRelayRequest(request) &&
        (request.headers['x-morai-update-owner'] !== '1' || !relayConfig.policy.allowFullAuto)) {
      return json(response, 403, { error: '当前公网权限策略不允许授权 MCP，请在本机管理。' });
    }
    const [update, message] = {
      save: [mcpManager.saveServer, '已保存 MCP 配置 · ' + body?.name],
      toggle: [mcpManager.toggleServer, '已切换 MCP 状态 · ' + body?.name + ' (' + body?.client + ')'],
      sync: [mcpManager.syncServers, body?.name ? '已同步 MCP · ' + body.name : '已同步全部 MCP 配置'],
      'sync-accounts': [mcpManager.syncSecondaryAccounts, '已同步 MCP 配置到多账号目录'],
      delete: [mcpManager.deleteServer, '已删除 MCP 配置 · ' + body?.name]
    }[pathname.split('/').at(-1)];
    let mcp = update(body);
    if (!body?.projectId && primary.follows('mcp')) {
      await mcpSharing.refresh();
      if (!hasAccess()) return locked();
      mcp = primary.follows('mcpSync') ? null : mcpManager.list();
    }
    codexMcpCache.at = 0;
    logEvent(endpoint, message);
    return json(response, 200, { ok: true, mcp, mcpRoutes: mcpSharing.routes(), warning: mcpSharing.status() });
  }
  if (post && pathname === '/api/configuration/notifications') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const next = normalizeNotificationConfig(body, notificationConfig);
    writeNotificationConfig(notificationConfigPath, next);
    notificationConfig = next;
    taskNotifications.sync();
    logEvent(endpoint, '已保存任务提醒 Webhook 配置');
    return json(response, 200, { ok: true, notifications: publicNotificationConfig(notificationConfig) });
  }
  if (post && pathname === '/api/configuration/notifications/test') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const shared = primary.follows('notifications');
    const state = primary.status(false);
    // Older clients always submit the local form. Route by the current grant, never by its URL.
    if ((body?.usePrimary !== undefined && body.usePrimary !== shared) ||
        (body?.primaryFingerprint !== undefined && (!shared || body.primaryFingerprint !== state.fingerprint))) {
      return json(response, 409, { error: '推送配置来源已变化，请核对后再试。' });
    }
    if (shared) {
      const result = await primary.request('notify', { event: 'test' });
      if (result?.deduped) return json(response, 429, { error: '刚刚已发起测试，请稍后再试。' });
      if (result?.disabled) return json(response, 409, { error: '请在主力机启用推送并保存 Webhook 地址。' });
      if (result?.sent !== true) return json(response, 502, { error: '主力机推送失败，请检查主力机的推送配置和网络。' });
      return json(response, 200, { ok: true, shared: true, source: state.source });
    }
    const candidate = body && Object.keys(body).length
      ? normalizeNotificationConfig(body, notificationConfig)
      : notificationConfig;
    await sendWebhookNotification(candidate, {
      event: 'test',
      agentLabel: 'MORAI',
      threadTitle: '配置中心测试通知',
      detail: 'Webhook 通道连接正常，后续任务完成或待审批时将自动推送提醒。'
    });
    return json(response, 200, { ok: true, shared: false, source: machine.name });
  }
  if (request.method === 'GET' && pathname === '/api/configuration/accounts/login/status') {
    const id = searchParams.get('id') || '';
    return json(response, 200, {
      login: accountAuth.getStatus(id),
      accounts: accountsView(),
      agents: providerRegistry.summaries()
    });
  }
  if (request.method === 'GET' && pathname === '/api/configuration/relay') {
    return json(response, 200, { relay: relayView() });
  }
  if (request.method === 'GET' && pathname === '/api/configuration/relay/status') {
    const status = relayHost?.status();
    return json(response, 200, { enabled: Boolean(status?.enabled ?? relayConfig.enabled),
      online: status?.nodes?.filter(node => node.status === 'connected').length ?? 0 });
  }
  if (request.method === 'GET' && pathname === '/api/configuration/relay/qr') {
    const origin = searchParams.get('origin') || '';
    if (!relayConfig.relays.includes(origin)) return json(response, 404, { error: '该公网中继节点未配置。' });
    const usesPersonalKey = Boolean(parseUserRelayKeyId(relayConfig.accessToken));
    if (!usesPersonalKey && !longPairing?.enabled) {
      return json(response, 409, { error: '长效配对码已停用，请先启用后再生成公网配对二维码。' });
    }
    const url = relayHost?.buildPairingUrl(origin, usesPersonalKey ? '' : longPairing.code);
    if (!url) return json(response, 503, { error: '公网安全中继尚未就绪。' });
    const png = await QRCode.toBuffer(url, { scale: 6, margin: 4 });
    response.writeHead(200, { 'Content-Type': 'image/png' });
    return response.end(png);
  }
  if (post && pathname === '/api/configuration/relay') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const prevToken = relayConfig.accessToken;
    const next = normalizeRelayConfig(body, relayConfig);
    writeRelayConfig(relayConfigPath, next);
    if (!next.enabled || prevToken !== next.accessToken || relayConfig.enableP2p && !next.enableP2p ||
        relayConfig.relays.some(origin => !next.relays.includes(origin)) ||
        relayConfig.policy.allowRemoteControl && !next.policy.allowRemoteControl ||
        relayConfig.policy.allowTerminal && !next.policy.allowTerminal) stopRelayWeb();
    relayConfig = next;
    resetPrimaryConnection();
    if (relayHost) {
      if (prevToken !== next.accessToken) relayHost.reconnectAll();
      else relayHost.sync();
    }
    logEvent(endpoint, next.enabled ? `已保存公网 E2EE 主备中继配置（${next.relays.length} 个节点）` : '已关闭公网 E2EE 安全中继');
    return json(response, 200, { ok: true, relay: relayView() });
  }
  if (post && pathname === '/api/configuration/relay/devices/revoke') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    const device = relayDeviceStore.revoke(body?.id);
    stopRelayWeb(device.id);
    primary.revokeDevice(device.publicKeyB64);
    relayHost?.disconnectDevice(device.id, 'DEVICE_REVOKED');
    logEvent(endpoint, `已吊销公网设备 · ${device.name}（${device.fingerprint}）`);
    return json(response, 200, { ok: true, relay: relayView() });
  }
  if (post && pathname === '/api/configuration/relay/devices/delete') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    primary.revokeDevice(relayDeviceStore.findById(body?.id)?.publicKeyB64);
    if (body?.id) stopRelayWeb(body.id);
    relayHost?.disconnectDevice(body?.id, 'DEVICE_DELETED');
    relayDeviceStore.remove(body?.id);
    logEvent(endpoint, '已移除公网设备记录');
    return json(response, 200, { ok: true, relay: relayView() });
  }
  if (post && pathname === '/api/configuration/relay/devices/rename') {
    const body = await readJson(request);
    if (!hasAccess()) return locked();
    relayDeviceStore.rename(body?.id, body?.name);
    return json(response, 200, { ok: true, relay: relayView() });
  }
  if (post && pathname === '/api/configuration/relay/rotate-identity') {
    if (!hasAccess()) return locked();
    relayIdentity = await rotateHostIdentity(moraiData, relayIdentity.hostId);
    resetPrimaryConnection();
    relayDeviceStore.clearAll();
    stopRelayWeb();
    relayHost?.reconnectAll();
    logEvent(endpoint, `已轮换公网主机身份密钥（新指纹 ${relayIdentity.fingerprint}）`);
    return json(response, 200, { ok: true, relay: relayView() });
  }
  return json(response, 404, { error: '找不到该配置操作。' });
}

async function handleChatgpt(request, response, endpoint, cookies, pathname, searchParams, desktopChatgpt) {
  const chatgpt = desktopChatgpt || browserChatgpt;
  const authorized = () => access.endpoints.includes(endpoint) && hasManagementAccess(cookies, endpoint, request);
  const locked = () => json(response, 403, { error: '请先用长效配对码授权访问这台电脑上的 ChatGPT。' });
  if (!authorized()) return locked();
  const post = request.method === 'POST';
  const get = request.method === 'GET';
  const del = request.method === 'DELETE';
  const [, , , resource, id, action, ...extra] = pathname.split('/');
  try {
    let result;
    if (resource === 'upload' && id === undefined && post) {
      if (uploading >= 3) return json(response, 429, { error: '正在处理其他附件，请稍后重试。' });
      const name = decodeURIComponent(request.headers['x-morai-filename'] || '');
      if (!name || name.length > 255) return json(response, 400, { error: '文件名无效。' });
      uploading++;
      try {
        const uploadId = await uploadAttachment(request, 'chatgpt', name);
        return authorized() ? json(response, 201, { id: uploadId }) : locked();
      } finally { uploading--; }
    } else if (resource === 'models' && id === undefined && get) {
      const targetId = searchParams.get('id') || undefined;
      result = typeof chatgpt.listModels === 'function'
        ? await chatgpt.listModels(targetId && chatgptId.test(targetId) ? targetId.toLowerCase() : undefined)
        : { current: '', models: [] };
    } else if (resource === 'login' && action === undefined) {
      if (desktopChatgpt) return json(response, 409, { error: '当前使用桌面 ChatGPT 的登录会话。' });
      if (!endpoint.secure) return json(response, 403, { error: '手机登录 ChatGPT 请使用 HTTPS 的 MORAI 入口。' });
      const ticket = request.headers['x-morai-login-session'];
      if (get && id === 'frame') {
        result = await chatgptPhoneLogin.frame(endpoint, ticket);
        if (!authorized()) return locked();
        if (result.image) {
          response.writeHead(200, {
            'Content-Type': 'image/jpeg', 'Content-Length': result.image.length,
            'X-Morai-Login-Host': result.host, 'X-Morai-Login-Field': result.field, 'X-Morai-Login-Revision': result.revision
          });
          return response.end(result.image);
        }
      } else if (post && [undefined, 'action', 'close'].includes(id)) {
        const body = await readJson(request, 16_000);
        if (!authorized()) return locked();
        if (id === 'action') await chatgptPhoneLogin.act(endpoint, ticket, body);
        else if (id === 'close') chatgptPhoneLogin.cancel(endpoint, ticket);
        else {
          const controller = new AbortController();
          response.once('close', () => { if (!response.writableEnded) controller.abort(); });
          result = await chatgptPhoneLogin.start(endpoint, controller.signal);
        }
      } else return json(response, 404, { error: '找不到该登录操作。' });
    } else if (get && resource === 'assets' && chatgptAssetIdPattern.test(id || '') && action === undefined) {
      if (typeof chatgpt.readAsset !== 'function') return json(response, 404, { error: '当前 ChatGPT 模式暂不支持读取媒体附件。' });
      const asset = await chatgpt.readAsset(id.toLowerCase());
      if (!authorized()) return locked();
      const mime = String(asset.contentType || 'application/octet-stream');
      const isInlineImage = /^image\/(?:png|jpeg|jpg|webp|gif|avif)/i.test(mime) && searchParams.get('download') !== '1';
      const safeName = String(asset.name || 'attachment').replace(/[\r\n"]/g, '_');
      const headers = {
        'Content-Type': mime,
        'Content-Length': asset.buffer.length,
        'Cache-Control': 'private, max-age=600',
        'Content-Disposition': `${isInlineImage ? 'inline' : 'attachment'}; filename="${safeName.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
      };
      response.writeHead(200, headers);
      return response.end(asset.buffer);
    } else if (get && resource === 'chats' && id === undefined) {
      result = await chatgpt.list(searchParams.get('refresh') === '1');
    } else if (get && resource === 'chats' && chatgptId.test(id) && action === undefined) {
      result = await chatgpt.read(id.toLowerCase(), searchParams.get('refresh') === '1');
      if (result.ready || result.active) {
        result.resultAt = chatReplies.observe(id.toLowerCase(), Boolean(result.active), result.title, Boolean(result.work));
      }
    } else if (post && resource === 'chats' && chatgptId.test(id) && !extra.length && action === 'read') {
      return acknowledgeResult(request, response, 'chatgpt', id.toLowerCase());
    } else if (del && resource === 'chats' && chatgptId.test(id) && action === undefined) {
      if (typeof chatgpt.deleteChat !== 'function') return json(response, 405, { error: '当前 ChatGPT 模式暂不支持删除对话。' });
      result = await chatgpt.deleteChat(id.toLowerCase());
      logEvent(endpoint, `已删除 ChatGPT 对话 ${id.slice(0, 8)}`);
    } else if (post) {
      const body = await readJson(request);
      if (!authorized()) return locked();
      const resolveChatFiles = async () => (
        Array.isArray(body?.attachments) && body.attachments.length
          ? await uploads.resolve('chatgpt', body.attachments)
          : []
      );
      if (resource === 'return-to-codex' && id === undefined && desktopChatgpt) {
        await desktopChatgpt.returnToCodex();
      } else if (resource === 'connect' && id === undefined) {
        if (desktopChatgpt) return json(response, 409, { error: '请刷新桌面 ChatGPT 对话列表。' });
        await chatgpt.connect();
      } else if (resource === 'model' && id === undefined && desktopChatgpt) {
        const targetId = typeof body?.id === 'string' ? body.id.toLowerCase() : body?.id;
        result = await desktopChatgpt.selectMode(targetId, body?.mode);
      } else if (resource === 'model' && id === undefined) {
        if (typeof chatgpt.selectModel !== 'function') return json(response, 409, { error: '当前 ChatGPT 模式暂不支持切换模型。' });
        const targetId = typeof body?.id === 'string' && chatgptId.test(body.id) ? body.id.toLowerCase() : undefined;
        result = await chatgpt.selectModel(targetId, body?.model);
      } else if (resource === 'chats' && desktopChatgpt && body?.prepareSend === true &&
          (id === undefined || chatgptId.test(id) && action === 'send' && !extra.length)) {
        result = await desktopChatgpt.prepare(id?.toLowerCase(), webOwner(request), body.draftToken);
      } else if (resource === 'chats' && id === undefined) {
        const files = await resolveChatFiles();
        if (!authorized()) return locked();
        result = await chatgpt.create(body?.text, files, body?.targetToken, webOwner(request));
        logEvent(endpoint, `已新建 ChatGPT 对话 ${result?.id?.slice(0, 8) || ''}`);
      } else if (resource === 'chats' && chatgptId.test(id) && !extra.length && action === 'send') {
        const files = await resolveChatFiles();
        if (!authorized()) return locked();
        await chatgpt.send(id.toLowerCase(), body?.text, files, body?.targetToken, webOwner(request));
      } else if (resource === 'chats' && chatgptId.test(id) && !extra.length && action === 'stop') {
        await chatgpt.stop(id.toLowerCase());
      } else if (resource === 'chats' && chatgptId.test(id) && !extra.length && action === 'follow-ups') {
        const chat = await chatgpt.read(id.toLowerCase(), false);
        if (!authorized()) return locked();
        const context = chatFollowUpContext(chat.messages);
        result = { suggestions: await recommendFrom('chatgpt', id, context, body?.useCodex === true ? codexHome : undefined) };
      } else if (resource === 'chats' && chatgptId.test(id) && !extra.length && action === 'regenerate') {
        if (typeof chatgpt.regenerate !== 'function') return json(response, 409, { error: '当前 ChatGPT 模式暂不支持重新生成。' });
        await chatgpt.regenerate(id.toLowerCase());
      } else if (resource === 'chats' && chatgptId.test(id) && !extra.length && action === 'rename') {
        if (typeof chatgpt.renameChat !== 'function') return json(response, 409, { error: '当前 ChatGPT 模式暂不支持重命名对话。' });
        result = await chatgpt.renameChat(id.toLowerCase(), body?.title);
      } else if (resource === 'chats' && chatgptId.test(id) && !extra.length && action === 'delete') {
        if (typeof chatgpt.deleteChat !== 'function') return json(response, 409, { error: '当前 ChatGPT 模式暂不支持删除对话。' });
        result = await chatgpt.deleteChat(id.toLowerCase());
        logEvent(endpoint, `已删除 ChatGPT 对话 ${id.slice(0, 8)}`);
      } else return json(response, 404, { error: '找不到该 ChatGPT 操作。' });
    } else return json(response, 404, { error: '找不到该 ChatGPT 操作。' });
    if (resource === 'chats') {
      if (del || action === 'delete') chatReplies.forget(id.toLowerCase());
      else if (post && !result?.token && (!id || action === 'send' || action === 'regenerate')) {
        const target = id || result?.id;
        if (chatgptId.test(target)) {
          const client = desktopBindings?.current()?.client;
          chatReplies.observe(target.toLowerCase(), true, result?.title, client && client === 'work');
        }
      }
    }
    return authorized() ? json(response, 200, result ?? { ok: true }) : locked();
  } catch (error) {
    if (!authorized()) return locked();
    return error.status ? json(response, error.status, { error: localizeError(error) }) :
      json(response, 503, { error: desktopChatgpt ? '与桌面 ChatGPT 失去连接，请刷新后再试。' : '与电脑上的 ChatGPT 浏览器失去连接，请刷新后再试。' });
  }
}

const primaryRoutes = new Map([['transcribe', '/api/transcribe'], ['polish', '/api/transcribe/polish'],
  ['speak', '/api/tts/speak'], ['translate', '/api/translate']]);

function resetPrimaryConnection() {
  primary.reset();
  void primary.refresh();
}

function effectivePreferences() {
  const profiles = ['preferences', 'pets'].filter(key => primary.data(key));
  if (!profiles.length) return uiPreferences;
  const prefs = normalizeUiPreferences(uiPreferences);
  for (const scope of profiles) {
    const source = primary.data(scope);
    for (const [local, incoming] of [[prefs.shared, source.ui], [prefs.buckets.desktop, source.buckets.desktop],
      [prefs.buckets.mobile, source.buckets.mobile]]) {
      for (const key of Object.keys(local)) if (preferenceScope(key) === scope) delete local[key];
      Object.assign(local, incoming);
    }
  }
  prefs.updatedAt = createHash('sha256').update(JSON.stringify([profiles, prefs, primary.data('pets')?.revision,
    primary.data('preferences')?.tones])).digest('hex');
  return prefs;
}

const tonePreferences = shared => Object.fromEntries(TONE_KEYS.filter(key => shared?.[key]).map(key => [key, shared[key]]));
let toneCache;
async function preferenceView(prefs, bucket) {
  // Keep the audio out of the 20-second status check and public sharing overview.
  const revision = primary.data('preferences')?.tones;
  if (revision) {
    const source = primary.sourceId();
    if (toneCache?.revision !== revision || toneCache.source !== source) {
      const tones = await primary.request('tones', {});
      toneCache = { source, revision, values: tonePreferences(normalizeUiPreferences({ shared: tones }).shared) };
    }
    Object.assign(prefs.shared, toneCache.values);
  } else toneCache = undefined;
  return { ...viewUiPreferencesForBucket(prefs, bucket), following: ['preferences', 'pets'].filter(key => primary.follows(key)),
    petRevision: primary.data('pets')?.revision };
}

function localSpeechPrivate() {
  return ['local-stream', 'windows-offline'].includes(speechConfig.mode) && speechConfig.localOnly !== false &&
    !activeVendor(speechConfig) && !allowsCloudRefine(speechConfig) &&
    (!canPolishSpeech(speechConfig) || isLocalPolish(speechConfig));
}

function canUseLocalSpeech() {
  return !primary.follows('speech') || !primary.data('speech') && localSpeechPrivate();
}

async function handleRequest(request, response, scoped = false) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss: blob: data:; img-src 'self' blob: data:; media-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  const endpoint = access.byHost.get(request.headers.host?.toLowerCase());
  if (!endpoint) return json(response, 421, { error: '请使用管理页中已启用的访问地址' });
  const { pathname: rawPathname, searchParams } = new URL(request.url, endpoint.origin);
  if (rawPathname === '/tts-request.js') response.setHeader('Content-Security-Policy', "default-src 'none'; connect-src https:");
  if (rawPathname === '/workspace-runner.html') response.setHeader('Content-Security-Policy', "sandbox allow-scripts allow-forms allow-downloads allow-modals; frame-ancestors 'self'; object-src 'none'");
  let pathname = rawPathname;
  const peerAction = rawPathname.startsWith('/api/primary/') ? rawPathname.slice('/api/primary/'.length) : '';
  if (peerAction) pathname = primaryRoutes.get(peerAction) || pathname;
  let routedAgent = '';
  let agentSubPath = '';
  if (rawPathname.startsWith('/api/agents/')) {
    const parts = rawPathname.split('/');
    routedAgent = normalizeAgentId(parts[3]);
    agentSubPath = '/' + parts.slice(4).join('/');
    if (routedAgent === 'codex') pathname = '/api' + agentSubPath;
  }
  if (liveAssets && request.method === 'GET' && pathname === '/api/desktop-assets') {
    return json(response, 200, liveAssets.revision());
  }
  if (updateDir && request.method === 'POST' && pathname !== syncRoute && pathname !== mobileRoute &&
      pathname !== '/api/configuration/desktop-updates/local' && pathname !== '/api/configuration/unlock') {
    if (Date.now() < drainingUntil) return json(response, 503, { error: 'MORAI 正在更新，请稍后重试。' });
    if (pathname !== '/api/control/dialog' && pathname !== '/api/control/desktop-draft') {
      pendingWrites++;
      response.once('close', () => { pendingWrites--; });
    }
  }
  const [, api, resource, threadId, action, fileId, ...extra] = pathname.split('/');
  const threadRoute = api === 'api' && resource === 'threads' && threadIdPattern.test(threadId) && !extra.length;
  const agentUpload = Boolean(routedAgent && routedAgent !== 'codex' && /^\/threads\/[^/]+\/upload$/.test(agentSubPath));
  const binary = pathname === '/api/transcribe' || pathname === '/api/pets/live2d/file' || pathname === '/api/chatgpt/upload' || (threadRoute && action === 'upload' && fileId === undefined) || agentUpload;
  const contentType = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (request.method === 'POST' && (request.headers.origin !== endpoint.origin ||
      contentType !== (binary ? 'application/octet-stream' : 'application/json'))) {
    return json(response, 403, { error: '请求来源与配对网页不符' });
  }
  try {
    let member;
    // Pin routing for the duration of the upload. A switch or revocation
    // must not send a recording to a different computer or a new provider.
    const source = primary.sourceId();
    function checkService() {
      if (response.destroyed || source !== primary.sourceId()) throw Error('共享状态已变化，请重试。');
      if (member) primary.check(member.device, member.id, peerAction);
    }
    if (peerAction) {
      if (request.method !== 'POST' || !isInternalRelayRequest(request) || request.headers['x-morai-update-owner'] !== '1') {
        return json(response, 403, { error: '仅限已授权的副机。' });
      }
      const device = request.headers['x-morai-remote-device'];
      if (['join', 'status', 'leave'].includes(peerAction)) {
        return json(response, 200, await primary.handshake(device, peerAction, await readJson(request, 4096)));
      }
      member = primary.authorize(device, request.headers['x-morai-grant'], peerAction, response);
      if (peerAction === 'tones') return json(response, 200, tonePreferences(uiPreferences.shared));
      if (peerAction.startsWith('mcp-')) {
        const body = await readJson(request, 4 * 1024 * 1024);
        checkService();
        const result = await primary.serveMcp(member, peerAction, body, () => peerAction === 'mcp-call'
          ? mcpSharing.call(member, body) : mcpSharing.catalog(peerAction === 'mcp-config'));
        checkService();
        return json(response, 200, result);
      }
      if (peerAction.startsWith('pet-')) {
        const body = await readJson(request, 4096);
        checkService();
        if (peerAction === 'pet-list') return json(response, 200, { pets: petStore.list(body.id) });
        if (peerAction === 'pet-export') return json(response, 200, petStore.exportPack(body.id));
        const asset = petStore.resolveAsset(body.id, body.path);
        if (!asset || !petStore.versions().some(([id]) => id === body.id)) return json(response, 404, {});
        response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        const stream = createReadStream(asset.path);
        stream.once('error', () => response.destroy());
        response.once('close', () => stream.destroy());
        return stream.pipe(response);
      }
      if (peerAction === 'notify') {
        const body = await readJson(request);
        checkService();
        if (body?.event === 'test') {
          if (!notificationConfig.enabled || !notificationConfig.webhookUrl) {
            return json(response, 200, { sent: false, disabled: true });
          }
          return json(response, 200, await notifyDispatcher({ event: 'test', dedupKey: 'test/' + member.id,
            agentLabel: member.name, threadTitle: '主力机推送测试',
            detail: '由副机「' + member.name + '」发起，使用主力机「' + machine.name + '」的推送配置。' }));
        }
        if (!['complete', 'approval', 'error'].includes(body?.event)) throw Error('无效通知。');
        return json(response, 200, await notifyDispatcher({ event: body.event, dedupKey: member.id + '/' + body.dedupKey,
          agentLabel: member.name + ' · ' + String(body.agentLabel || '').slice(0, 80),
          threadTitle: String(body.threadTitle || '').slice(0, 200), detail: String(body.detail || '').slice(0, 1000) }));
      }
    }
    if (request.method === 'POST' && pathname === '/api/pair') {
      const credentials = await readJson(request);
      const long = longPairing?.enabled && (matchesCode(credentials?.code, longPairing.code) ||
        matchesCode(credentials?.key, longPairing.code));
      if (!long) return json(response, 403, { error: '长效配对码不正确或已停用，请核对桌面设置中的配对信息。' });
      response.setHeader('Set-Cookie', sessionCookie(endpoint, longSession(endpoint, longPairing.revision)));
      logEvent(endpoint, '设备长效配对成功');
      return json(response, 200, { ok: true });
    }
    if (request.method === 'GET' && staticFiles.has(pathname)) {
      return serveStatic(request, response, staticFiles.get(pathname));
    }
    if (pathname === '/api/configuration' || pathname.startsWith('/api/configuration/')) {
      return await configure(request, response, endpoint, pathname, searchParams);
    }
    const cookies = request.headers.cookie?.split(/;\s*/) ?? [];
    const windowAccess = () => !shuttingDown && access.endpoints.includes(endpoint) && hasManagementAccess(cookies, endpoint, request)
      && (!isInternalRelayRequest(request) || relayConfig.policy.allowRemoteControl);
    const machineForClient = () => {
      const view = currentMachine();
      return windowAccess() ? view : { ...view, capabilities: { ...view.capabilities, desktopBindings: false,
        desktopDialogs: false, codexSharedDrafts: false } };
    };
    if (!scoped && request.method === 'POST' && (threadRoute || agentUpload)) {
      const operation = new Map([['approval','approval'], ['answer','answer'], ['activate','chooseWindow'],
        ['send-draft','draft'], ['upload','upload'], ['interrupt','interrupt'], ['cancel-queued','cancel']]).get(action);
      if (operation) {
        const start = Date.now();
        response.once('finish', () => {
          if (response.statusCode < 400) return;
          sends.record(problemCode({ status: response.statusCode }),
            routedAgent && routedAgent !== 'codex' ? routedAgent + ':' + threadId : threadId, '',
            { action: operation, status: response.statusCode, ms: Date.now() - start });
        });
      }
    }
    const windowHeader = request.headers['x-morai-window-binding'];
    if (pathname === '/api/control/desktop-draft' && request.method === 'POST') {
      response.setHeader('Cache-Control', 'no-store');
      if (!windowAccess()) return json(response, 403, { error: '请先解锁配置中心并允许远程控制。' });
      if (!windowHeader || !desktopBindings) return json(response, 409, { error: '请先绑定桌面窗口。' });
      const { client, threadId = '' } = await readJson(request, 1024) || {};
      const codex = client === 'codex';
      if (typeof threadId !== 'string' || (codex ? !cdp || !threadIdPattern.test(threadId) :
          !['work', 'instant'].includes(client) || threadId && !chatgptId.test(threadId))) {
        return json(response, 400, { error: '草稿目标无效。' });
      }
      const draft = await desktopBindings.run(windowHeader, webOwner(request), codex ? 'codex' : 'chatgpt', async () => {
        const pin = desktopBindings.current();
        if (!windowAccess() || response.destroyed || pin.client !== client) return;
        if (!codex) return desktopChatgpt.forBinding(pin).draft(threadId || undefined);
        if (!sendingThreads.has(threadId) && !tracks.get(threadId)?.writing) return cdp.draftConflict(threadId, { previewPeers: true });
      }, { observe: true });
      if (!windowAccess()) return json(response, 403, { error: '草稿访问授权已失效。' });
      return json(response, 200, { draft: draft?.plain ? draft : draft ? { plain: false } : null });
    }
    if (pathname === '/api/control/dialog' && request.method === 'POST') {
      const authorized = () => windowAccess() && !response.destroyed;
      if (!authorized()) return json(response, 403, { error: '请解锁配置中心并允许远程控制。' });
      const input = await readJson(request, 24 * 1024);
      const { client, threadId = '' } = input || {};
      // Passive checks are reads, including when the phone stays open for
      // hours. Only a user action needs to hold the desktop update barrier.
      if (updateDir && input?.action) {
        if (Date.now() < drainingUntil) return json(response, 503, { error: 'MORAI 正在更新，请稍后重试。' });
        pendingWrites++;
        response.once('close', () => { pendingWrites--; });
      }
      if (typeof client !== 'string' || client.length > 100 || typeof threadId !== 'string' || threadId.length > 512) {
        return json(response, 400, { error: '弹窗目标无效。' });
      }
      const codex = ['codex', 'instant', 'work', 'chatgpt'].includes(client);
      const desktop = codex ? remoteDesktop : providerRegistry.get(client)?.remoteDesktop;
      if (!desktop?.dialogTarget) return json(response, 200, { open: false });
      const user = webOwner(request);
      const exchange = () => desktopDialogs({
        owner: JSON.stringify([user, client, threadId, windowHeader]), input, authorized,
        resolve: () => desktop.dialogTarget(threadId, client)
      });
      if (windowHeader && !(codex && desktopBindings)) return json(response, 409, { error: '窗口绑定已变化。' });
      const result = windowHeader ? await desktopBindings.run(windowHeader, user,
        client === 'codex' ? 'codex' : 'chatgpt', exchange, { observe: !input.action }) : await exchange();
      if (!authorized()) return json(response, 403, { error: '弹窗操作授权已失效。' });
      response.setHeader('Cache-Control', 'no-store');
      return json(response, 200, result);
    }
    const bindingPath = pathname === '/api/control/desktop-windows';
    if (bindingPath || windowHeader && !scoped && (threadRoute || pathname === '/api/threads' || pathname.startsWith('/api/chatgpt/'))) {
      if (!windowAccess()) return json(response, 403, { error: '请先用长效配对码授权或解锁配置中心，并允许远程控制。' });
      if (!desktopBindings) return json(response, 409, { error: '此电脑未启用桌面窗口。' });
      if (bindingPath) {
        if (request.method !== 'POST') return json(response, 405, { error: '请从客户端列表选择窗口。' });
        const body = await readJson(request, 2048);
        if (!cdp && body?.client === 'codex') return json(response, 409, { error: '此 Codex 客户端未使用桌面窗口。' });
        const started = Date.now();
        const target = body?.client === 'codex' && threadIdPattern.test(body.thread) ? body.thread : undefined;
        const operation = body?.followOnly ? 'retryWindow' : 'chooseWindow';
        try {
          const result = await remoteDesktop.windowRequest(webOwner(request),
            { ...body, windowClient: codexClient(request, body?.windowClient) }, () => windowAccess() && !response.destroyed);
          if (body?.action === 'bind' && Date.now() - started > 5000) {
            sends.record('delay', target, '', { action: operation, ms: Date.now() - started });
          }
          return json(response, 200, result);
        } catch (error) {
          sends.record(problemCode(error), target, '', { action: operation, ms: Date.now() - started, status: error.status });
          throw error;
        }
      }
      return await desktopBindings.run(windowHeader, webOwner(request), pathname.startsWith('/api/chatgpt/') ? 'chatgpt' : 'codex',
        () => handleRequest(request, response, true));
    }
    if (pathname.startsWith('/api/chatgpt/')) return await handleChatgpt(request, response, endpoint, cookies, pathname, searchParams,
      desktopChatgpt?.forBinding(desktopBindings.current()));
    const fromRelay = isInternalRelayRequest(request);
    const long = fromRelay || (longPairing?.enabled && cookies.includes(longSession(endpoint, longPairing.revision)));
    if (!long && !cookies.includes(endpoint.session) &&
        !(pathname === '/api/control/processes' && hasManagementAccess(cookies, endpoint, request))) {
      return json(response, 401, { error: '请用长效配对码或管理页中的二维码重新配对。' });
    }
    if (pathname === '/api/file-access' && ['GET', 'POST'].includes(request.method)) {
      const owner = fileAccessOwner(request, endpoint, cookies);
      if (!owner) return json(response, 403, { error: '管理文件授权需要使用长效配对码或电脑所属的中继账号。' });
      if (request.method === 'POST') threadFiles.update(owner, await readJson(request, 1024) ?? {});
      return json(response, 200, { entries: threadFiles.list(owner) });
    }
    if (pathname === '/api/share-links' && request.method === 'GET') {
      const result = shareLinks.list(shareOwner(request));
      result.portSharing = !fromRelay || relayConfig.policy.allowTerminal && relayConfig.policy.allowRemoteControl;
      if (!result.portSharing) result.lan = false;
      return json(response, 200, result);
    }
    if (pathname === '/api/share-links/revoke' && request.method === 'POST') {
      shareLinks.revoke(shareOwner(request), (await readJson(request, 1024))?.id);
      return json(response, 200, { ok: true });
    }
    if (request.method === 'POST' && /^\/api\/share-links\/(pause|resume|reshare|forget)$/.test(pathname)) {
      const action = pathname.split('/').at(-1);
      const owner = shareOwner(request);
      const input = await readJson(request, 2048);
      if (action === 'forget') {
        shareLinks.forget(owner, input?.id);
        return json(response, 200, { ok: true });
      }
      return json(response, 200, await shareLinks.manage(owner, action, input, link =>
        !fromRelay || relayConfig.policy.allowTerminal && relayConfig.policy.allowRemoteControl ||
        link.scope === 'relay' && link.kind !== 'site'));
    }
    if (pathname === '/api/share-links/chat' && request.method === 'POST') {
      const body = await readJson(request, 2 * 1024 ** 2);
      if (body?.scope === 'lan' && fromRelay && (!relayConfig.policy.allowTerminal || !relayConfig.policy.allowRemoteControl)) {
        return json(response, 403, { error: '电脑端已限制远程创建局域网分享。' });
      }
      return json(response, 200, await shareLinks.create(shareOwner(request), body));
    }
    if (pathname === '/api/workspace-web/port' && request.method === 'POST') {
      return await startProjectWeb(request, response, { loopback: !fromRelay && sameComputerPage(request, endpoint) });
    }
    if (pathname === '/api/workspace-web/stop' && request.method === 'POST') {
      workspaceWeb.stop(webOwner(request), (await readJson(request, 1024))?.id);
      return json(response, 200, { ok: true });
    }
    if (routedAgent && routedAgent !== 'codex') {
      const provider = providerRegistry.get(routedAgent);
      if (!provider) return json(response, 404, { error: '未启用该桌面助手。' });
      return await handleProviderRequest(provider, agentSubPath, request, response, endpoint, cookies, searchParams, long);
    }
    // The folder picker is shared by all composers. A paired relay authenticates
    // through the host's internal request, not the browser's direct-session cookie.
    if (engines.length && request.method === 'POST' && (pathname === '/api/workspaces/folders' || pathname === '/api/workspaces/folder-match')) {
      // Recheck after routing because agent-prefixed URLs also reach this handler.
      if (fromRelay && !relayConfig.policy.allowConfiguration) {
        return json(response, 403, { code: 'RELAY_POLICY_BLOCKED', error: '电脑端已禁止通过公网浏览文件夹，请在电脑端 MORAI 设置中允许访问配置中心。' });
      }
      if (!hasManagementAccess(cookies, endpoint, request)) {
        return json(response, 403, { error: '用长效配对码配对，或解锁配置中心，即可浏览电脑上的文件夹。' });
      }
      if (pathname === '/api/workspaces/folder-match') {
        const { matches } = await matchWorkspaceFolder(await readJson(request) ?? {});
        return json(response, 200, { matches, local: !fromRelay && sameComputerPage(request, endpoint) });
      }
      const { path } = await readJson(request) ?? {};
      if (path != null && (typeof path !== 'string' || path.length > 32767)) {
        return json(response, 400, { error: '文件夹路径无效。' });
      }
      return json(response, 200, await workspaceFolders(path));
    }
    if (!codexEnabled) {
      // Older clients bootstrap from this route. Pairing must still work with an empty list.
      if (pathname === '/api/threads' && request.method === 'GET') {
        return json(response, 200, { threads: [], workspaces: [], machine: machineForClient() });
      }
      if (threadRoute || /^\/api\/(?:threads|workspaces|search|rate-limits|capabilities)(?:\/|$)/.test(pathname) ||
          (pathname.startsWith('/api/control/') && !['/api/control/cdp', '/api/control/processes'].includes(pathname))) {
        return json(response, 403, { error: '电脑端未允许接入 Codex。' });
      }
    }
    if (threadRoute && importsFor('codex')?.find(threadId)) {
      return await handleProviderRequest(codexProviderDescriptor, pathname.slice(4), request, response, endpoint, cookies, searchParams, long);
    }
    if (request.method === 'GET' && pathname === '/api/client-defaults') {
      readKimiDefaultModels();
      return json(response, 200, publicClientDefaults(clientDefaults, cachedClientModels));
    }
    if (request.method === 'POST' && pathname === '/api/client-defaults') {
      if (primary.follows('preferences')) return json(response, 409, { error: '已经随主机更新' });
      const body = await readJson(request);
      const next = normalizeClientDefaults(body, clientDefaults);
      writeClientDefaults(clientDefaultsPath, next);
      clientDefaults = next;
      logEvent(endpoint, '已更新客户端默认权限/模型设置');
      return json(response, 200, { ok: true, clientDefaults: publicClientDefaults(clientDefaults, cachedClientModels) });
    }
    if (pathname === '/api/machine/avatar' && ['GET', 'POST'].includes(request.method)) {
      const canEdit = () => access.endpoints.includes(endpoint) && hasManagementAccess(cookies, endpoint, request);
      let input;
      if (request.method === 'POST') {
        if (!canEdit()) return json(response, 403, { error: '请使用长效配对码或在电脑上设置头像。' });
        input = await readJson(request, avatarLimit);
        if (!canEdit()) return json(response, 403, { error: '连接已变化，请重新进入。' });
      }
      response.setHeader('Cache-Control', 'private, no-store');
      return json(response, 200, { ...machineAvatar(moraiData, machine, input), canEdit: Boolean(canEdit()) });
    }
    if (request.method === 'GET' && pathname === '/api/machine') {
      return json(response, 200, machineForClient());
    }
    // Full diagnostics are never included in the shared activity grant or feed.
    if (request.method === 'GET' && pathname === '/api/activity/log') {
      if (!hasManagementAccess(cookies, endpoint, request)) return json(response, 403, { error: '电脑日志需要管理权限。' });
      const thread = searchParams.get('thread') ?? '';
      if (thread && !/^[a-f0-9]{16}$/.test(thread)) return json(response, 400, { error: '会话标记无效。' });
      response.setHeader('Cache-Control', 'no-store');
      return json(response, 200, { events: sends.events(thread) });
    }
    if (request.method === 'GET' && pathname === '/api/activity') {
      return json(response, 200, await conversationActivity(hasManagementAccess(cookies, endpoint, request)));
    }
    if (request.method === 'GET' && pathname === '/api/activity/events') {
      const includeChatgpt = Boolean(hasManagementAccess(cookies, endpoint, request));
      const allowed = () => access.endpoints.includes(endpoint) &&
        (fromRelay || cookies.includes(endpoint.session) ||
          longPairing?.enabled && cookies.includes(longSession(endpoint, longPairing.revision))) &&
        (!includeChatgpt || hasManagementAccess(cookies, endpoint, request));
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
      response.flushHeaders();
      const unsubscribe = activityFeed.subscribe(includeChatgpt, {
        allowed,
        send(payload) {
          if (response.writableNeedDrain) return response.destroy();
          response.write('data: ' + payload + '\n\n');
        },
        close: () => response.end()
      });
      response.once('close', unsubscribe);
      return;
    }
    if (request.method === 'POST' && rawPathname === '/api/activity/grant') {
      const { source } = await readJson(request, 1024);
      if (fromRelay || !longPairing?.enabled || !cookies.includes(longSession(endpoint, longPairing.revision))) {
        return json(response, 403, { error: '请先用长效配对码配对目标电脑。' });
      }
      return json(response, 200, activityAccess.grant(endpoint, source));
    }
    if (request.method === 'GET' && pathname === '/api/capabilities') return json(response, 200, phoneCapabilities(endpoint));
    if (request.method === 'GET' && pathname === '/api/rate-limits') return json(response, 200, await readQuota());
    if (request.method === 'GET' && pathname === '/api/quotas') {
      const force = searchParams.get('refresh') === '1';
      const requested = new Set(searchParams.getAll('agent'));
      const providers = providerRegistry.list().filter(provider => !requested.size || requested.has(provider.id));
      const entries = await Promise.all(providers.map(async provider => {
        const task = provider.id === 'codex'
          ? readQuota()
          : (typeof provider.readQuota === 'function' ? provider.readQuota({ force }) : Promise.resolve({}));
        const unavailable = provider.client === 'kimi' ? { percent: null, reason: 'unavailable' } : {};
        const data = await Promise.race([
          Promise.resolve(task).catch(() => unavailable),
          delay(5000).then(() => unavailable)
        ]);
        return [provider.id, data && typeof data === 'object' ? data : {}];
      }));
      return json(response, 200, { quotas: Object.fromEntries(entries) });
    }
    if (pathname === '/api/control/processes' && machine.capabilities.processManagement && ['GET','POST'].includes(request.method)) {
      const authorized = () => !shuttingDown && access.endpoints.includes(endpoint) && hasManagementAccess(cookies, endpoint, request) &&
        (!isInternalRelayRequest(request) || request.headers['x-morai-update-owner'] === '1' &&
          relayConfig.policy.allowConfiguration && relayConfig.policy.allowRemoteControl);
      const deny = () => json(response, 403, { error: '请使用管理权限解锁配置中心。中继还需设备所有者和远程控制权限。' });
      if (!authorized()) return deny();
      if (request.method === 'GET') {
        const view = await processes.view();
        const currentClient = codexClients.tag(codexClient(request, request.headers['x-morai-window-client']));
        return authorized() ? json(response, 200, { ...view, webPort: port, currentClient }) : deny();
      }
      const body = await readJson(request, 1024);
      if (!authorized()) return deny();
      const { action, id, intent, token, confirm, key, enabled } = body || {};
      if (['close-window', 'force-close-window'].includes(action) && cdp && confirm === true && typeof key === 'string' && key) {
        const force = action === 'force-close-window';
        const result = await cdp.windows(codexWindowPolicy, { close: key, force, authorized });
        logEvent(endpoint, force ? '强制关闭单个 Codex 窗口' : '关闭空闲 Codex 窗口');
        return json(response, 200, result);
      }
      if (action === 'restart-morai' && supervised && process.connected && confirm === true) {
        const { busy } = await desktopReadiness(true, false, updateDir ? 1 : 0);
        if (busy) return json(response, 409, { error: busy });
        if (!authorized()) return deny();
        logEvent(endpoint, '请求重启 MORAI');
        response.once('finish', () => { if (authorized() && process.connected) process.send('relaunch', () => {}); });
        return json(response, 202, { ok: true });
      }
      if (typeof id === 'string' && Object.hasOwn(desktopTargets, id)) {
        if (action === 'prepare' && (['start', 'restart', 'cdp'].includes(intent) || id === 'codex' && ['restart-all', 'force-restart-all'].includes(intent)))
          return json(response, 200, await desktopRecovery.prepare(id, authorized, intent));
        if (action === 'watch' && confirm === true) {
          const result = processes.watch(id, enabled);
          logEvent(endpoint, (enabled ? '已开启守护 ' : '已关闭守护 ') + desktopTargets[id].label);
          return json(response, 200, result);
        }
        if (action === 'run' && confirm === true) {
          const forceRestartAll = body.forceRestartAll === true;
          const result = desktopRecovery.start(id, { token, confirm, ...(body.includeChatgpt === true && { includeChatgpt: true }) },
            authorized, { forceRestartAll });
          logEvent(endpoint, forceRestartAll ? '已确认强制重启全部 Codex 窗口' : '请求管理桌面进程 ' + desktopTargets[id].label);
          return json(response, 202, result);
        }
      }
      return json(response, 400, { error: '不支持的进程操作。' });
    }
    if (pathname === '/api/control/cdp' && ['GET','POST'].includes(request.method)) {
      const authorized = () => access.endpoints.includes(endpoint) && hasManagementAccess(cookies, endpoint, request);
      if (!authorized()) return json(response, 403, { error: '请先解锁配置中心，再管理桌面连接。' });
      const id = searchParams.get('client');
      const job = searchParams.get('job');
      if (request.method === 'POST') {
        const operation = desktopRecovery.start(id, await readJson(request, 1024), authorized);
        logEvent(endpoint, '请求接入桌面 ' + desktopTargets[id].label);
        return json(response, 202, operation);
      }
      return json(response, 200, job ? desktopRecovery.progress(id, job, authorized) : await desktopRecovery.prepare(id, authorized));
    }
    if (remoteDesktop && pathname === '/api/control/prompt/current' && request.method === 'GET') {
      const allowed = () => !isInternalRelayRequest(request) && sameComputerPage(request, endpoint) &&
        access.endpoints.includes(endpoint) && hasManagementAccess(cookies, endpoint, request);
      if (!allowed()) return json(response, 403, { error: '请从本机的 MORAI 桌面端检查弹窗。' });
      const result = await remoteDesktop.currentDialog(endpoint);
      if (!allowed()) return json(response, 403, { error: '授权已失效。' });
      return json(response, 200, result);
    }
    if (remoteDesktop && (pathname === '/api/control/prompt' && request.method === 'GET' ||
        pathname === '/api/control/prompt/resolve' && request.method === 'POST')) {
      const authorized = () => access.endpoints.includes(endpoint) && hasManagementAccess(cookies, endpoint, request);
      if (!authorized()) return json(response, 403, { error: '请解锁配置中心，或在电脑上处理弹窗。' });
      const id = searchParams.get('threadId');
      if (!threadIdPattern.test(id)) return json(response, 400, { error: '会话编号无效。' });
      if (request.method === 'POST') {
        const choice = await readJson(request, 4096);
        await remoteDesktop.resolvePrompt(id, endpoint, choice, authorized);
        return json(response, 200, { ok: true });
      }
      const prompt = await remoteDesktop.desktopPrompt(id, searchParams.get('operation'), endpoint);
      if (!authorized()) return json(response, 403, { error: '授权已失效。' });
      return json(response, 200, { prompt });
    }
    if (request.method === 'POST' && ['/api/control/frame', '/api/control/action', '/api/control/video', '/api/control/video/close'].includes(pathname)) {
      return await control(request, response, endpoint, cookies, pathname);
    }
    if (request.method === 'GET' && pathname === '/api/threads') {
      if (searchParams.has('forMachine') && searchParams.get('forMachine') !== machine.id) {
        return json(response, 200, { machine: machineForClient() });
      }
      void antigravity?.ensureCdp?.().catch(() => {});
      return json(response, 200, { ...decorateThreadList('codex', await availableThreads({ includeDesktopSelection: searchParams.get('selection') === '1' })),
        machine: machineForClient() });
    }
    if (request.method === 'GET' && pathname === '/api/search') {
      const q = searchParams.get('q') || '';
      const lang = searchParams.get('lang') || 'zh-CN';
      const altLang = lang === 'en' ? 'zh-CN' : 'en';
      const extraQueries = searchParams.get('translate') === '1'
        ? await translatorService.expandSearchQueries(q)
        : [];
      const lookupTranslation = (text, kind) =>
        translatorService.lookupCachedTranslation(text, kind, lang)
        || translatorService.lookupCachedTranslation(text, kind, altLang);
      const { threads } = await availableThreads();
      const byId = new Map((threadCatalog()?.listThreads.all() ?? []).map(r => [r.id, r.rollout_path]));
      const result = await searchTranscriptFiles(threads, {
        ...searchOptions(searchParams, response),
        query: q,
        extraQueries,
        lookupTranslation,
        getFilePath: row => byId.get(row.id) || ''
      });
      return json(response, 200, { query: q, extraQueries, ...result });
    }
    if (request.method === 'GET' && pathname === '/api/ui-preferences') {
      const bucket = searchParams.get('bucket') || 'desktop';
      const prefs = effectivePreferences();
      if (prefs.updatedAt && searchParams.get('since') === prefs.updatedAt) {
        return json(response, 200, { unchanged: true });
      }
      return json(response, 200, await preferenceView(prefs, bucket));
    }
    if (request.method === 'POST' && pathname === '/api/ui-preferences') {
      const body = await readJson(request, 2304 * 1024);
      for (const patch of [body?.shared, body?.bucketValues]) {
        for (const key of Object.keys(patch || {})) if (primary.follows(preferenceScope(key))) delete patch[key];
      }
      const { prefs, changed } = mergeUiPreferences(uiPreferences, body);
      if (changed || !uiPreferences.updatedAt) {
        uiPreferences = writeUiPreferences(uiPreferencesPath, prefs);
      }
      return json(response, 200, await preferenceView(effectivePreferences(), body?.bucket));
    }
    if (request.method === 'POST' && pathname === '/api/translate') {
      const body = await readJson(request, 256 * 1024);
      checkService();
      const items = Array.isArray(body?.items) ? body.items : [];
      const targetLang = typeof body?.targetLang === 'string' ? body.targetLang : 'zh-CN';
      const output = await (member ? primaryTranslator : translatorService).translateBatch(items, targetLang);
      if (member) for (const item of output.results) if (item.error) item.error = '主力机翻译失败。';
      return json(response, 200, { ok: true, ...output });
    }
    if (request.method === 'GET' && pathname === '/api/pets') {
      const id = searchParams.get('id');
      if (primary.follows('pets')) return json(response, 200, await primary.request('pet-list', { id }));
      return json(response, 200, { pets: petStore.list(id) });
    }
    if (request.method === 'POST' && pathname.startsWith('/api/pets/') && primary.follows('pets')) {
      return json(response, 409, { error: '已经随主机更新' });
    }
    if (request.method === 'POST' && pathname === '/api/pets/save') {
      const body = await readJson(request, 18 * 1024 * 1024);
      const saved = petStore.save(body);
      logEvent(endpoint, `已保存自定义桌宠 · ${saved.pet.name}`);
      return json(response, 200, { ok: true, ...saved });
    }
    if (request.method === 'POST' && pathname === '/api/pets/save-live2d') {
      const body = await readJson(request, 50 * 1024 * 1024);
      const saved = petStore.saveLive2d(body);
      logEvent(endpoint, `已导入本地 Live2D 桌宠 · ${saved.pet.name}`);
      return json(response, 200, { ok: true, ...saved });
    }
    if (request.method === 'POST' && pathname === '/api/pets/live2d/start') {
      const body = await readJson(request, 16_384);
      return json(response, 200, { ok: true, ...petStore.startLive2dUpload(body) });
    }
    if (request.method === 'POST' && pathname === '/api/pets/live2d/file') {
      const uploadId = searchParams.get('uploadId') || '';
      const relPath = searchParams.get('path') || '';
      const buf = await readBody(request, 80 * 1024 * 1024);
      return json(response, 200, petStore.appendLive2dFile(uploadId, relPath, buf));
    }
    if (request.method === 'POST' && pathname === '/api/pets/live2d/finish') {
      const body = await readJson(request, 16_384);
      const saved = petStore.finishLive2dUpload(body);
      logEvent(endpoint, `已导入本地 Live2D 桌宠 · ${saved.pet.name}`);
      return json(response, 200, { ok: true, ...saved });
    }
    if (request.method === 'POST' && pathname === '/api/pets/import-live2d-url') {
      const body = await readJson(request, 8192);
      const saved = await petStore.importLive2dUrl(body);
      logEvent(endpoint, `已从在线地址导入 Live2D 桌宠 · ${saved.pet.name}`);
      return json(response, 200, { ok: true, ...saved });
    }
    if (request.method === 'POST' && pathname === '/api/pets/update-bindings') {
      const body = await readJson(request, 16_384);
      const updated = petStore.updateBindings(body?.id, body?.moodBindings);
      logEvent(endpoint, `已更新桌宠触发表情配置 · ${updated.pet.name}`);
      return json(response, 200, updated);
    }
    if (request.method === 'POST' && pathname === '/api/pets/update-state') {
      const body = await readJson(request, 16_384);
      const updated = petStore.updateLive2dState(body?.id, body);
      return json(response, 200, updated);
    }
    if (request.method === 'POST' && pathname === '/api/pets/delete') {
      const body = await readJson(request, 4096);
      const removed = petStore.remove(body?.id);
      logEvent(endpoint, `已删除自定义桌宠 · ${body?.id || ''}`);
      return json(response, 200, removed);
    }
    if (request.method === 'GET' && pathname.startsWith('/api/pets/export/')) {
      const id = decodeURIComponent(pathname.slice('/api/pets/export/'.length));
      const pack = primary.follows('pets') ? await primary.request('pet-export', { id }) : petStore.exportPack(id);
      const encoded = encodeURIComponent(pack.name + '.morai-pet.json').replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16));
      response.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encoded}`
      });
      return response.end(JSON.stringify(pack, null, 2));
    }
    if (request.method === 'GET' && pathname.startsWith('/api/pets/assets/')) {
      const segs = pathname.slice('/api/pets/assets/'.length).split('/').filter(Boolean);
      if (segs.length < 2) return json(response, 404, { error: '找不到该桌宠素材。' });
      const petId = decodeURIComponent(segs[0]);
      const relPath = segs.slice(1).map(s => decodeURIComponent(s)).join('/');
      if (primary.follows('pets')) {
        const bytes = await primary.request('pet-asset', { id: petId, path: relPath });
        response.writeHead(200, { 'Content-Type': petAssetMime(relPath), 'Content-Length': bytes.length,
          'Cache-Control': 'private, no-cache', 'Content-Security-Policy': 'sandbox', 'X-Content-Type-Options': 'nosniff' });
        return response.end(bytes);
      }
      const asset = petStore.resolveAsset(petId, relPath);
      if (!asset) return json(response, 404, { error: '找不到该桌宠素材。' });
      const st = await stat(asset.path);
      const headers = {
        'Content-Type': asset.mime,
        'Content-Length': st.size,
        'Cache-Control': 'private, max-age=3600'
      };
      if (asset.isSvg) headers['Content-Security-Policy'] = 'sandbox';
      response.writeHead(200, headers);
      const stream = createReadStream(asset.path);
      stream.once('error', () => response.destroy());
      response.once('close', () => stream.destroy());
      return stream.pipe(response);
    }
    if (threadRoute && action === 'review' && fileId === undefined) return await reviewThread(request, response, 'codex', threadId);
    if (threadRoute && action === 'read' && request.method === 'POST' && fileId === undefined) {
      return await acknowledgeResult(request, response, 'codex', threadId);
    }
    if (threadRoute && action === 'pin' && request.method === 'POST') {
      if (!findThread(threadId) && !(cdp && (await cdp.index()).threads.some(row => row.id === threadId))) {
        return json(response, 404, { error: '找不到这条会话。' });
      }
      const body = await readJson(request);
      if (typeof body?.pinned !== 'boolean') throw new Error('请选择置顶或取消置顶。');
      setThreadPinOverride(threadPinsPath, threadId, body.pinned);
      return json(response, 200, { ...decorateThreadList('codex', await availableThreads()), ok: true, pinned: body.pinned });
    }
    if (threadRoute && action === 'rename' && fileId === undefined && request.method === 'POST') {
      const title = conversationTitle((await readJson(request, 1024))?.title);
      autoNames.cancel(codexProviderDescriptor, threadId);
      await codexProviderDescriptor.renameThread(threadId, title);
      return json(response, 200, { id: threadId, title });
    }
    if (threadRoute && ((action === 'delete' && request.method === 'POST' && fileId === undefined) ||
        (action === undefined && request.method === 'DELETE' && fileId === undefined))) {
      if (!findThread(threadId)) return json(response, 404, { error: '找不到这条会话。' });
      autoNames.cancel(codexProviderDescriptor, threadId);
      await managed.release(threadId).catch(() => {});
      const track = tracks.get(threadId);
      if (track) {
        clearTimeout(track.pushTimer);
        for (const client of track.clients) {
          try { if (!client.writableEnded) client.end(); } catch {}
        }
        tracks.delete(threadId);
      }
      setPinnedThread(threadPinsPath, threadId, false);
      await createOnHost(req => req('thread/archive', { threadId })).catch(() => {});
      if (findThread(threadId)) {
        const dbPath = join(codexHome, 'state_5.sqlite');
        if (existsSync(dbPath)) {
          let rwDb;
          try {
            rwDb = new DatabaseSync(dbPath);
            rwDb.exec('PRAGMA busy_timeout = 3000');
            rwDb.prepare('UPDATE threads SET archived = 1, archived_at = ? WHERE id = ?')
              .run(Math.floor(Date.now() / 1000), threadId);
          } finally {
            try { rwDb?.close(); } catch {}
          }
        }
      }
      logEvent(endpoint, `已删除会话 ${threadId.slice(0, 8)}`);
      return json(response, 200, { ...await availableThreads(), ok: true, deleted: threadId });
    }
    if (threadRoute && action === 'open-folder' && request.method === 'POST' && fileId === undefined) {
      return await revealWorkspaceFolder(request, response, endpoint, cookies, findThread(threadId)?.cwd);
    }
    if (threadRoute && action === 'files' && request.method === 'GET' && fileId === undefined) {
      const row = findThread(threadId);
      if (!row?.cwd) return json(response, 404, { error: '该会话未绑定本地工作区目录。' });
      return json(response, 200, listWorkspaceFiles(row.cwd, {
        rel: searchParams.get('path') || '',
        query: searchParams.get('q') || '',
        focus: searchParams.get('focus') || '',
        showHidden: searchParams.get('hidden') === '1'
      }));
    }
    if (threadRoute && action === 'file' && request.method === 'GET' && fileId === undefined) {
      return await serveWorkspaceFileRoute(findThread(threadId), codexHome, searchParams, request, response, { endpoint, cookies });
    }
    if (threadRoute && action === 'web' && request.method === 'POST' && fileId === undefined) {
      return await startWorkspaceWeb(findThread(threadId), request, response);
    }
    if (threadRoute && action === 'artifacts' && request.method === 'GET' && fileId === undefined) {
      const row = findThread(threadId);
      if (!row?.cwd) return json(response, 200, { files: [] });
      const track = tracks.get(threadId) || { id: threadId };
      const page = await savedPage(track, undefined, row).catch(() => null);
      return json(response, 200, { files: collectThreadArtifacts(row.cwd, page?.view?.items || []) });
    }
    if (threadRoute && action === 'subagents' && request.method === 'GET') {
      if (fileId === undefined) {
        return json(response, 200, { subagents: listCodexSubagents(threadId) });
      }
      const subId = decodeURIComponent(fileId);
      const subRow = findThread(subId);
      const page = subRow ? await savedPage({ id: subId }, undefined, subRow).catch(() => null) : null;
      return json(response, 200, page ? { turns: page.view.turns, items: page.view.items } : { turns: [], items: [] });
    }
    if (threadRoute && action === 'cancel-queued' && request.method === 'POST' && fileId === undefined) {
      return await cancelQueuedSend(request, response, endpoint, threadId);
    }
    if (threadRoute && action === 'send') {
      if (request.method === 'GET' && sendRequestId.test(fileId ?? '')) {
        const result = await sendResult(threadId, fileId.toLowerCase());
        return result ? json(response, 200, result) : json(response, 404, { error: '尚未收到这条发送请求。' });
      }
      if (request.method === 'POST' && fileId === undefined) return await queueSend(request, response, threadId, endpoint);
    }
    if (threadRoute && fileId === undefined && action === 'slash-commands' && request.method === 'POST') {
      const authorized = () => access.endpoints.includes(endpoint) && hasManagementAccess(cookies, endpoint);
      if (!authorized()) return json(response, 403, { error: '请使用长效配对码或解锁配置中心，再打开桌面斜杠命令。' });
      if (!remoteDesktop) return json(response, 409, { error: '斜杠命令需要桌面 CDP 连接。' });
      const { query, name, detail } = await readJson(request, 4096) ?? {};
      if (typeof query !== 'string' || query.length > 100 || /[/／\r\n]/u.test(query) ||
          (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 200 ||
            typeof detail !== 'string' || detail.length > 600))) {
        return json(response, 400, { error: '斜杠命令无效。' });
      }
      const result = await remoteDesktop.slashCommands(threadId, { query, name, detail }, authorized);
      return json(response, 200, result);
    }
    if (threadRoute && fileId === undefined && action === 'goal' && request.method === 'POST') {
      if (!hasManagementAccess(cookies, endpoint)) return json(response, 403, { error: '请解锁配置中心，再管理会话目标。' });
      if (!remoteDesktop || !tracks.get(threadId)?.clients.size) return json(response, 409, { error: '请先连接这条会话。' });
      const { operation, objective } = await readJson(request, 32_000) ?? {};
      if (!['save', 'pause', 'resume', 'clear'].includes(operation) ||
          operation === 'save' && (typeof objective !== 'string' || !objective.trim() || objective.length > 4000)) {
        return json(response, 400, { error: '请填写有效的目标，最多 4000 字符。' });
      }
      return json(response, 200, await remoteDesktop.goal(threadId, { operation, objective: operation === 'save' ? objective.trim() : undefined }));
    }
    if (threadRoute && fileId === undefined && action === 'native-panels' && request.method === 'POST') {
      const { token, operation, panel, control, value } = await readJson(request, 32_000) ?? {};
      const track = tracks.get(threadId);
      const cancel = operation === 'cancel';
      if (!remoteDesktop || !cancel && !track?.clients.size) return json(response, 409, { error: '请先连接这条会话。' });
      if (token !== undefined && (!sendRequestId.test(token) || !hasManagementAccess(cookies, endpoint))) {
        return json(response, 403, { error: '请解锁配置中心，再继续斜杠命令。' });
      }
      if (cancel ? !token : operation !== undefined && (!['click', 'fill'].includes(operation) ||
        !sendRequestId.test(panel ?? '') || !sendRequestId.test(control ?? '') ||
        operation === 'fill' && (typeof value !== 'string' || value.length > 6000))) {
        return json(response, 400, { error: '请求操作无效。' });
      }
      const panels = await remoteDesktop.nativePanels(threadId, {
        mode: token ? 'command' : 'request', token, operation, panel, control, value
      });
      return json(response, 200, { panels });
    }
    if (threadRoute && fileId === undefined && action === 'follow-ups' && request.method === 'POST') {
      await readJson(request, 1024);
      return json(response, 200, { suggestions: await recommendFor(threadId) });
    }
    if (cdp && threadRoute && fileId === undefined && request.method === 'POST' && action === 'draft') {
      response.setHeader('Cache-Control', 'no-store');
      const pin = desktopBindings?.current();
      if (!scoped || pin?.client !== 'codex' || !windowAccess()) return json(response, 403, { error: '请先连接桌面窗口。' });
      const body = await readJson(request, 40_000);
      const client = codexClient(request, body?.windowClient);
      const subscription = () => client && codexClients.subscription(client, threadId, body?.stream);
      const target = subscription();
      const current = () => subscription() === target && windowAccess() &&
        !pin.page.isClosed() && desktopBindings.claim(pin.page)?.id === pin.id;
      if (!target || !current()) return json(response, 409, { error: '会话连接已变化，草稿已保留在当前终端。' });
      const draft = body.text === undefined ? codexDrafts.subscribe(threadId, target, current) :
        codexDrafts.update(threadId, target, body);
      return json(response, 200, draft);
    }
    if (cdp && threadRoute && fileId === undefined && request.method === 'POST' && action === 'window-presence') {
      const body = await readJson(request, 1024);
      const client = codexClient(request, body?.windowClient);
      const ok = Boolean(client && codexClients.presence(client, threadId, body));
      return json(response, 200, { ok });
    }
    if (threadRoute && fileId === undefined && request.method === 'GET' && action === 'stream' &&
        (cdp || findThread(threadId))) {
      logEvent(endpoint, `开始订阅会话 ${threadId.slice(0, 8)}`);
      streams.set(response, endpoint);
      response.once('close', () => streams.delete(response));
      if (long) {
        longStreams.add(response);
        response.once('close', () => longStreams.delete(response));
      }
      taskNotifications.watch(codexNotificationSource, threadId);
      if (searchParams.get('view') !== 'pet') {
        // History viewers must not reserve a terminal and block the active client.
        if (cdp && searchParams.get('view') !== 'history') watchCodexWindow(request, endpoint, searchParams, threadId, response, windowAccess);
        void autoNames.resumeCodex(codexProviderDescriptor, findThread(threadId), codexHome, sends);
      }
      return stream(threadId, searchParams.get('view') === 'pet' ? petStatusStream(response) : response);
    }
    if (threadRoute && fileId === undefined && request.method === 'GET' && action === 'history') {
      const row = findThread(threadId);
      if (!row) return json(response, 404, { error: '本机找不到这条会话的历史记录。' });
      const track = tracks.get(threadId);
      const cursor = searchParams.get('cursor') ?? undefined;
      if (cursor === '' || cursor?.length > 1024) return json(response, 400, { error: '历史分页位置无效。' });
      const page = await savedPage(track ?? { id: threadId }, cursor, row);
      threadFiles.remember(fileThreadKey(null, threadId), page.view.items);
      if (track && cursor !== undefined) {
        track.historyItemPages ??= new Map();
        for (const item of page.view.items) track.historyItemPages.set(item.id, cursor);
      }
      return json(response, 200, { ...page.view, historyCursor: page.cursor });
    }
    if (request.method === 'POST' && (pathname === '/api/workspaces' || pathname === '/api/threads')) {
      const body = await readJson(request);
      const result = pathname === '/api/workspaces' ? await createOnce(pathname, body, () => createWorkspace(body))
        : await createConversation(codexProviderDescriptor, { ...body, windowClient: codexClient(request, body?.windowClient) });
      return json(response, 201, result);
    }
    if (request.method === 'POST' && pathname === '/api/transcribe') {
      if (!member && !canUseLocalSpeech()) {
        const controller = new AbortController();
        response.once('close', () => { if (!response.writableEnded) controller.abort(); });
        const headers = {};
        for (const field of ['x-morai-audio-format', 'x-morai-audio-live', 'x-morai-audio-refine']) {
          if (request.headers[field]) headers[field] = request.headers[field];
        }
        const audio = await readBody(request, maxRecordingBytes);
        checkService();
        return json(response, 200, await primary.request('transcribe', audio, { headers, signal: controller.signal }));
      }
      if (speechConfig.mode === 'disabled') return json(response, 409, { error: '请先在配置中心启用语音转写。' });
      const limit = speechConfig.enabled ? 3 : 1;
      if (transcribing >= limit) return json(response, 429, { error: '电脑正在转写另一段录音，请稍后重试。' });
      transcribing++;
      const controller = new AbortController();
      response.once('close', () => { if (!response.writableEnded) controller.abort(); });
      const allowEmpty = request.headers['x-morai-audio-live'] === '1';
      const refine = request.headers['x-morai-audio-refine'] === '1';
      try {
        const audio = await readBody(request, maxRecordingBytes);
        checkService();
        const config = speechConfig;
        if (speechRoute(config).engine === 'unavailable') return json(response, 409, { error: '所选的本地引擎不可用，请检查电脑识别设置。' });
      if (config.mode === 'disabled') return json(response, 409, { error: '语音转写已停用。' });
        if (refine && config.mode !== 'cloud' && !allowsCloudRefine(config)) {
          return json(response, 409, { error: '未授权云端录音精修，已保留本地草稿。' });
        }
        const effectiveCloudConfig = refine ? { ...config, enabled: true } : config;
        const rawText = await transcribe(audio, request.headers['x-morai-audio-format'], controller.signal, {
          cloudConfig: effectiveCloudConfig,
          allowEmpty
        });
        const text = polishTranscript(rawText, {
          autoClean: config.autoCleanSpeech !== false,
          normalizeNumbers: config.normalizeNumbers,
          autoPunctuation: config.autoPunctuation !== false,
          autoFormat: config.autoFormat !== false,
          autoFixTypos: config.autoFixTypos !== false,
          customReplacements: config.customReplacements || ''
        });
        if (text) logEvent(endpoint, effectiveCloudConfig.enabled ? `已转写语音（云端 · ${effectiveCloudConfig.model}）` : '已转写语音（本机）');
        return json(response, 200, { text, original: rawText.slice(0, 6000) });
      } finally { transcribing = Math.max(0, transcribing - 1); }
    }
    if (request.method === 'POST' && pathname === '/api/transcribe/polish') {
      const body = await readJson(request, 32_000);
      checkService();
      const raw = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!raw || raw.length > 6000) return json(response, 400, { error: '请提供 1–6000 字的待整理文本。' });
      const controller = new AbortController();
      response.once('close', () => { if (!response.writableEnded) controller.abort(); });
      if (!member && !canUseLocalSpeech()) {
        return json(response, 200, await primary.request('polish', { text: raw, localPreview: !!body.localPreview,
          repunctuate: !!body.repunctuate }, { signal: controller.signal }));
      }
      if (canPolishSpeech(speechConfig) && (!body?.localPreview || isLocalPolish(speechConfig))) {
        const text = await polishWithLlm(raw, speechConfig, controller.signal);
        return json(response, 200, { text, engine: 'llm' });
      }
      let source = raw;
      const usePunctuation = !protectLiterals(raw).hasLiterals && speechConfig.autoPunctuation !== false && localAsr.isPunctuationReady();
      if (usePunctuation) {
        try {
          const punct = await localAsr.ensurePunctuator();
          if (punct) {
            source = raw.split(/\r?\n/).map(line => {
              const input = body?.repunctuate ? stripPunctuationForRepunctuate(line) : line;
              if (!input.trim()) return line;
              const candidate = punct.addPunct(input);
              return safeSpeechRevision(line, candidate) ? candidate : line;
            }).join('\n');
          }
        } catch { /* fall back cleanly */ }
      }
      const text = polishTranscript(source, {
        normalizeNumbers: speechConfig.normalizeNumbers,
        autoClean: speechConfig.autoCleanSpeech !== false,
        autoPunctuation: speechConfig.autoPunctuation !== false,
        autoFormat: speechConfig.autoFormat !== false,
        autoFixTypos: speechConfig.autoFixTypos !== false,
        customReplacements: speechConfig.customReplacements || ''
      });
      return json(response, 200, { text: text || raw, engine: 'local' });
    }
    if (request.method === 'GET' && pathname === '/api/tts/owner') {
      return json(response, 200, { activeClientId: activeTtsClientId });
    }
    if (request.method === 'POST' && pathname === '/api/tts/claim') {
      const body = await readJson(request, 4096);
      const clientId = typeof body?.clientId === 'string' ? body.clientId.trim().slice(0, 80) : '';
      if (clientId && /^[a-z0-9._-]+$/i.test(clientId)) activeTtsClientId = clientId;
      return json(response, 200, { activeClientId: activeTtsClientId });
    }
    if (request.method === 'POST' && pathname === '/api/tts/speak') {
      const body = await readJson(request, 32_000);
      checkService();
      const raw = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!raw || raw.length > 4000) return json(response, 400, { error: '请提供 1–4000 字的朗读内容。' });
      const clientId = typeof body?.clientId === 'string' ? body.clientId.trim().slice(0, 80) : '';
      const isAuto = Boolean(body?.auto);
      if (!member && clientId && /^[a-z0-9._-]+$/i.test(clientId)) {
        if (isAuto && activeTtsClientId && clientId !== activeTtsClientId) {
          response.writeHead(204);
          return response.end();
        }
        if (!isAuto || !activeTtsClientId) activeTtsClientId = clientId;
      }
      const speed = Number.isFinite(Number(body?.speed)) ? Number(body.speed) : primary.data('tts')?.ttsSpeed ?? ttsConfig.speed;
      const controller = new AbortController();
      response.once('close', () => { if (!response.writableEnded) controller.abort(); });
      let audio;
      if (!member && primary.follows('tts') && (primary.data('tts') || ttsConfig.mode !== 'local')) {
        audio = await primary.request('speak', { text: raw, ...(body.speed === undefined ? {} : { speed }) }, { signal: controller.signal });
      } else if (ttsConfig.mode === 'local' && localTts.isReady(ttsConfig.localModel)) {
        audio = await localTts.synthesize(raw, {
          modelId: ttsConfig.localModel,
          speakerId: Number.isInteger(body?.speakerId) ? body.speakerId : ttsConfig.localSpeakerId,
          speed
        });
      } else if (ttsConfig.mode === 'azure') {
        audio = await synthesizeAzureTts(raw, { ...ttsConfig, speed }, controller.signal);
      } else if (ttsConfig.mode === 'cloud') {
        audio = await synthesizeCloudTts(raw, { ...ttsConfig, speed }, speechConfig, controller.signal);
      } else {
        return json(response, 409, { error: '当前未启用服务端语音合成（TTS）。' });
      }
      response.writeHead(200, { 'Content-Type': audio.contentType, 'Content-Length': audio.buffer.length });
      return response.end(audio.buffer);
    }
    if (threadRoute && request.method === 'GET' && fileId === undefined && action === 'references') {
      const track = tracks.get(threadId);
      if (!(cdp || track?.writerDesktop ? track?.cdpView?.connection === 'live' : track?.state)) {
        return json(response, 409, { error: '请先连接这条桌面会话。' });
      }
      return json(response, 200, { entries: (await threadReferences(track)).map(publicReference) });
    }
    const threadTrack = threadRoute && tracks.get(threadId);
    const threadCdp = cdp || (threadTrack?.writerDesktop && remoteDesktop);
    if (threadRoute && threadCdp && !['upload', 'items', 'reference-icons'].includes(action)) {
      if (request.method === 'POST' && action === 'send-draft' && fileId === undefined) {
        const draftToken = (await readJson(request, 1024))?.draftToken;
        if (threadTrack?.cdpView?.connection !== 'live' || threadTrack.writing || sendingThreads.has(threadId) ||
            drainingDeferredCodex.has(threadId)) {
          return json(response, 409, { error: '请等待桌面会话就绪后重试。' });
        }
        sendingThreads.add(threadId);
        try {
          taskNotifications.watch(codexNotificationSource, threadId);
          const sent = await threadCdp.sendDraft(threadId, draftToken);
          autoNames.sent(codexProviderDescriptor, threadId, sent.text);
          logEvent(endpoint, `已发送桌面草稿 · 会话 ${threadId.slice(0, 8)}`);
          return json(response, 200, { ok: true, threadId });
        } finally {
          sendingThreads.delete(threadId);
        }
      }
      if (request.method === 'GET' && action === 'settings' && fileId === undefined) {
        const catalog = searchParams.get('approval') === '1' ? { desktopPermissions: await threadCdp.permissionSettings(threadId) } :
          await threadCdp.modelSettings(threadId, await desktopModels(findThread(threadId)?.cwd));
        return json(response, 200, catalog);
      }
      if (request.method === 'POST' && fileId === undefined) {
        const operation = { activate: (id, body) => activateCdpThread(id,
          { ...body, windowClient: codexClient(request, body?.windowClient) }, response),
          approval: threadCdp.approve, interrupt: threadCdp.interrupt,
          promote: promoteDeferredCodex,
          answer: async (id, body) => {
            const track = tracks.get(id);
            const group = track && view(track).questions?.find(item => item.key === body.key);
            if (!group || track.writing) throw new Error('问题已处理或会话正在更新，请刷新后继续。');
            track.writing = true;
            try {
              if (group.requestId !== undefined) await threadCdp.answer(id, body);
              else await threadCdp.send(id, { text: answerPayload(group, body.answers) });
              track.answered.add(group.key);
              push(track);
            } finally { track.writing = false; }
          },
          settings: (id, body) => Object.hasOwn(body ?? {}, 'permissionMode') ? threadCdp.setPermissionMode(id, body) :
            desktopModels(findThread(id)?.cwd).then(catalog => threadCdp.setModelSettings(id, body, catalog, endpoint,
              () => access.endpoints.includes(endpoint) && hasManagementAccess(cookies, endpoint, request))) };
        if (Object.hasOwn(operation, action)) {
          const body = await readJson(request, action === 'answer' ? 128_000 : undefined);
          const result = await operation[action](threadId, body);
          if (action === 'promote' && result?.draft) return json(response, 200, result);
          if (action === 'settings' && result?.operation) {
            return json(response, 202, { threadId, operation: result.operation });
          }
          logEvent(endpoint, `桌面 CDP 已处理 ${action} · 会话 ${threadId.slice(0, 8)}`);
          return json(response, 200, { ok: true, threadId });
        }
      }
      return json(response, 409, { error: '当前连接未开放此操作，请查看「连接能力」。' });
    }
    if (threadRoute && action === 'upload' && (cdp || findThread(threadId))) {
      if (fileId === undefined && request.method === 'POST') {
        // Staging files is independent of the desktop editor. The send route checks whether the target can accept a message.
        if (!findThread(threadId) && threadTrack?.cdpView?.connection !== 'live') {
          return json(response, 404, { error: '找不到要上传附件的会话。' });
        }
        if (uploading >= 3) return json(response, 429, { error: '正在处理其他附件，请稍后重试。' });
        const name = decodeURIComponent(request.headers['x-morai-filename'] || '');
        if (!name || name.length > 255) return json(response, 400, { error: '文件名无效。' });
        uploading++;
        try {
          const id = await uploadAttachment(request, threadId, name);
          return json(response, 201, { id });
        } finally { uploading--; }
      }
      if (fileId && request.method === 'GET') {
        const file = await uploads.find(threadId, fileId);
        if (!file) return json(response, 404, { error: '附件已失效。' });
        const headers = { 'Content-Type': file.mime, 'Content-Length': file.size };
        if (file.kind === 'document') {
          const name = encodeURIComponent(file.name).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16));
          headers['Content-Disposition'] = `attachment; filename*=UTF-8''${name}`;
        }
        response.writeHead(200, headers);
        const data = createReadStream(file.path);
        data.once('error', () => response.destroy());
        response.once('close', () => data.destroy());
        return data.pipe(response);
      }
    }
    if (threadRoute && request.method === 'GET' && ['commands', 'items'].includes(action) && fileId && findThread(threadId)) {
      const track = tracks.get(threadId);
      if (!track) return json(response, 409, { error: '请先连接这条桌面会话。' });
      const itemId = decodeURIComponent(fileId);
      let item = track.state && loadedReplyItem(track.state, itemId);
      if (!item && action === 'items') item = await savedReplyItem(track, itemId);
      if (action === 'items' && item && searchParams.has('media')) {
        const index = Number(searchParams.get('media'));
        const media = Number.isSafeInteger(index) && index >= 0 ? toolMedia(item, index) : null;
        if (!media) return json(response, 404, { error: '此媒体当前不可用。' });
        return serveToolMedia(request, response, media);
      }
      const offset = Number(searchParams.get('offset') ?? 0);
      const file = Number(searchParams.get('file') ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(file) || file < 0) {
        return json(response, 400, { error: '详情位置无效。' });
      }
      const detail = action === 'commands' ? track.state && commandDetail(track.state, itemId) : item && replyItemPage(item, file, offset);
      if (!detail) return json(response, 404, { error: '此内容当前不可用。' });
      return json(response, 200, detail);
    }
    if (threadRoute && action === 'reference-icons' && request.method === 'GET' && referenceId.test(fileId) && (cdp || findThread(threadId))) {
      const track = tracks.get(threadId);
      if (!(cdp ? track : track?.state)) return json(response, 404, { error: '图标不可用' });
      const entry = (await threadReferences(track)).find(item => item.id === fileId);
      const asset = await readReferenceIcon(entry?.icons);
      if (!asset) return json(response, 404, { error: '图标不可用' });
      response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      response.setHeader('Cache-Control', 'private, max-age=120');
      response.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': asset.bytes.length });
      return response.end(asset.bytes);
    }
    if (threadRoute && fileId === undefined && findThread(threadId)) {
      if (request.method === 'GET' && action === 'settings') {
        const track = tracks.get(threadId);
        if (!track?.state) return json(response, 409, { error: '请先连接这条桌面会话' });
        const catalog = track.managed && searchParams.get('approval') === '1' ?
          await policyCatalog(track.state.cwd) : await settingsCatalog(track.state.cwd);
        if (!track.state || tracks.get(threadId) !== track) return json(response, 409, { error: '桌面会话已经切换' });
        return json(response, 200, {
          ...catalog, permissionProfiles: track.managed ? catalog.permissionProfiles : [], current: threadSettings(track.state)
        });
      }
      if (request.method === 'POST' && action === 'activate') {
        const body = await readJson(request);
        if (body?.writerReconnect === true && tracks.get(threadId)?.writerConflict) {
          await activateCdpThread(threadId, { checkDesktopMode: false }, response);
        } else {
          await activateThread(threadId);
        }
        return json(response, 202, { ok: true, threadId });
      }
      if (request.method === 'POST' && action === 'release' && !shared) {
        await readJson(request);
        await managed.release(threadId);
        return json(response, 200, { ok: true });
      }
      if (request.method === 'POST' && action === 'promote') {
        await promoteDeferredCodex(threadId, await readJson(request));
        logEvent(endpoint, `已立即上屏排队消息 · 会话 ${threadId.slice(0, 8)}`);
        return json(response, 200, { ok: true, threadId });
      }
      if (request.method === 'POST' && ['approval', 'answer', 'interrupt', 'settings'].includes(action)) {
        if (action === 'interrupt') deferredCodexSends.delete(threadId);
        await mutate(threadId, action, await readJson(request, action === 'answer' ? 128_000 : undefined));
        const label = { approval: '已提交审批', answer: '已回答问题', interrupt: '已请求停止', settings: '已更新会话设置' }[action];
        logEvent(endpoint, `${label} · 会话 ${threadId.slice(0, 8)}`);
        return json(response, 200, { ok: true, threadId });
      }
    }
    return json(response, 404, { error: '找不到该会话或操作' });
  } catch (error) {
    if (peerAction && !response.headersSent) return json(response, error.status || 502, {
      error: '主力机请求未完成。', ...(peerAction.startsWith('mcp-') && error.mcpIssue && { mcpIssue: error.mcpIssue })
    });
    if (!response.headersSent && error.code === 'WINDOW_BINDING_CHANGED') return json(response, error.status || 409, {
      error: error.message, code: error.code, ...(error.retryWindow && { retryWindow: true })
    });
    if (!response.headersSent && threadRoute && action === 'activate' &&
        ['THREAD_OPEN_UNCONFIRMED', 'THREAD_NOT_VISIBLE', 'THREAD_WINDOW_AMBIGUOUS', 'THREAD_WINDOW_REQUIRED'].includes(error.code)) {
      return json(response, error.status || 409, { error: localizeError(error), code: error.code });
    }
    if (!response.headersSent) return json(response, error.status || 409, { error: localizeError(error) });
    response.end();
  }
}

const speechWsServer = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

async function speechProjectTerms(context) {
  if (context?.type !== 'context' || typeof context.thread !== 'string' || !context.thread || context.thread.length > 240) return [];
  const agent = typeof context.agent === 'string' ? context.agent : 'codex';
  const row = providerRegistry.has(agent) && (agent === 'codex' ? findThread(context.thread)
    : providerRegistry.get(agent)?.findThread?.(context.thread));
  return projectSpeechTerms(row?.cwd);
}
const terminalWsServer = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

function attachSpeechStreamingUpgrade(server) {
  server.on('upgrade', (request, socket, head) => {
    const endpoint = access.byHost.get(request.headers.host?.toLowerCase());
    if (!endpoint) { socket.write('HTTP/1.1 421 Misdirected Request\r\n\r\n'); socket.destroy(); return; }
    const { pathname, searchParams } = new URL(request.url || '/', endpoint.origin);
    if (pathname === '/api/activity/shared') return activityAccess.upgrade(request, socket, head, endpoint);
    const peerStream = pathname === '/api/primary/stream';
    if (!peerStream && pathname !== '/api/transcribe/stream' && pathname !== '/api/terminal/ws' && pathname !== '/api/workspace-web/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    if (request.headers.origin !== endpoint.origin) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const cookies = request.headers.cookie?.split(/;\s*/) ?? [];
    const long = isInternalRelayRequest(request) || (longPairing?.enabled && cookies.includes(longSession(endpoint, longPairing.revision)));
    if (!long && !cookies.includes(endpoint.session)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    if (pathname === '/api/workspace-web/ws') {
      return workspaceWeb.upgrade(webOwner(request), searchParams.get('id'), request, socket, head);
    }
    if (pathname === '/api/terminal/ws') {
      const agentId = normalizeAgentId(searchParams.get('agent') || 'codex');
      if (!providerRegistry.has(agentId)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      const tid = searchParams.get('thread') || '';
      let cwd = homedir();
      if (tid) {
        if (agentId === 'codex') {
          cwd = findThread(tid)?.cwd || cwd;
        } else {
          const prov = providerRegistry.get(agentId);
          cwd = prov?.findThread?.(tid)?.cwd || cwd;
        }
      }
      terminalWsServer.handleUpgrade(request, socket, head, ws => {
        logEvent(endpoint, `已开启工作区终端 · ${cwd}`);
        terminalManager.attach(ws, {
          cwd, cols: searchParams.get('cols'), rows: searchParams.get('rows'),
          legacy: searchParams.get('pty') !== '1'
        });
      });
      return;
    }
    if (peerStream) {
      try {
        if (!isInternalRelayRequest(request) || request.headers['x-morai-update-owner'] !== '1') throw Error();
        primary.authorize(request.headers['x-morai-remote-device'], searchParams.get('id'), 'stream', socket);
      } catch {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        return socket.destroy();
      }
    }
    const delivery = ['whole', 'hybrid'].includes(searchParams.get('delivery'))
      ? searchParams.get('delivery')
      : 'stream';
    speechWsServer.handleUpgrade(request, socket, head, ws => {
      if (!peerStream && !canUseLocalSpeech()) {
        try { return bridgePrimarySpeech(ws, searchParams, primary.stream(), speechProjectTerms); }
        catch { return ws.close(1011, 'Primary unavailable'); }
      }
      let session;
      let alive = true;
      const initialSpeech = speechConfig;
      let revisedDuringPause = false, phone;
      const aligned = searchParams.get('phone') === '1';
      const enhance = searchParams.get('enhance');
      const sendJson = payload => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
      };
      // Wait for an opt-in context frame. Do not expose project names,
      // transcripts or dictionary entries in the handshake URL or logs.
      const wantsContext = searchParams.get('context') === '1';
      // Only paired dictation uses the shared worker. Legacy per-segment phone
      // checks have a different binary framing and a separate permission grant.
      const modern = searchParams.get('voice3') === '1';
      const dictation = !aligned && !searchParams.has('verify') && !searchParams.has('enhance');
      if (useVoice3() && dictation) {
        const config = speechConfig;
        return serveVoice3(ws, voice3, {
          modern, context: wantsContext, delivery, hold: searchParams.get('hold') === '1',
          preferences: { ...voiceOverrides(config),
            allowTermSearch: allowsVoice3Terms(config, { shared: peerStream || primary.follows('speech') }) },
          valid: () => config === speechConfig && useVoice3()
        });
      }
      if (modern || dictation && speechRoute().engine === 'unavailable') {
        sendJson({ type: 'error', error: '配对电脑的语音配置已变化，请刷新后重试。' });
        return ws.close(1008, 'Voice settings changed');
      }
      async function prepare(context) {
        if (peerStream && initialSpeech !== speechConfig) throw Error('语音转写配置已变更，请重新开始。');
        if (speechConfig.mode !== 'local-stream' || !localAsr.isReady(speechConfig.localModel)) {
          throw new Error('本地开源流式模型尚未部署或未启用，请在配置中心一键部署。');
        }
        const config = speechConfig;
        const terms = peerStream ? [] : await speechProjectTerms(context);
        if (!alive) return;
        if (config !== speechConfig) throw new Error('语音转写配置已变更，请重新开始。');
        const hotwords = selectHotwords([...selectHotwords(context?.words), ...terms]);
        // Legacy verify=1 and local phone verification can never opt into cloud.
        const vendor = activeVendor(config);
        if (enhance && (enhance !== vendor || searchParams.has('verify') || delivery !== 'hybrid'))
          throw Error('云端复核授权已变化，请重新开始。');
        const create = () => localAsr.createSession(config.localModel, {
          openVendor: enhance ? () => openVendorUtterance(vendor, config.vendorKeys[vendor], {
            near: aligned, valid: () => alive && config === speechConfig
          }) : null,
          phoneAligned: aligned,
          hotwords,
          autoPunctuation: speechConfig.autoPunctuation !== false,
          autoFormat: speechConfig.autoFormat !== false,
          autoClean: speechConfig.autoCleanSpeech !== false,
          autoFixTypos: speechConfig.autoFixTypos !== false,
          customReplacements: speechConfig.customReplacements || '',
          normalizeNumbers: speechConfig.normalizeNumbers,
          refineMode: vendor && !enhance ? (localAsr.isRefinerReady('qwen3') ? 'qwen3' : 'off') : config.refineMode,
          neuralVad: speechConfig.neuralVad,
          onRevision(event) {
            if (aligned || !alive || finishing) return;
            sendJson(event);
            revisedDuringPause = true;
          },
          delivery: aligned ? 'hybrid' : delivery
        });
        session = await create();
        if (!alive) { session.close(); return; }
        if (aligned) phone = phoneVerification(session, create, sendJson, () => alive && config === speechConfig);
        sendJson({ type: 'ready', phone: aligned, numberPosition: Boolean(aligned && session.review), model: session.modelName, punctuationMode: session.punctuationMode,
          delivery, heartbeat: true, phoneProgress: aligned, contextHint:Boolean(aligned && session.contextSource),
          reviewPriority: Boolean(aligned && session.review),
          pauseRefine: Boolean(session.refine), neuralVad: session.neuralVad, hotwordCount: session.hotwordCount, terms });
        logEvent(endpoint, `已开启本地语音（${delivery === 'whole' ? '整段' : delivery === 'hybrid' ? '预览+精修' : '流式'} · ${session.modelId}）`);
      }
      function unavailable(error) {
        sendJson({ type: 'error', error: peerStream ? '主力机语音引擎暂不可用，请检查识别设置。' : localizeError(error, '无法启动本地流式语音引擎。') });
        ws.close(1011, 'ASR unavailable');
      }
      let contextTimer;
      if (wantsContext) {
        contextTimer = setTimeout(() => ws.close(1008, 'Context timeout'), 6000);
        ws.once('message', (data, isBinary) => {
          clearTimeout(contextTimer);
          try {
            if (isBinary || data.length > 4096) throw new Error('语音热词格式不正确。');
            void prepare(JSON.parse(data.toString('utf8'))).catch(unavailable);
          } catch (error) { unavailable(error); }
        });
      } else void prepare().catch(unavailable);

      let finishing = false;
      let frame = 0;
      ws.on('message', async (data, isBinary) => {
        if (!session || !alive || finishing) return;
        try {
          if (phone) {
            if (isBinary) {
              await phone.push(data);
              const committed=data.length===4 || data.length===5 && data[4]>=126 && data[4]<=228;
              if (++frame % 5 === 0 || committed) sendJson({ type: 'ack', packets: frame,
                frame: data.readUInt32LE(0), committed });
            } else if (JSON.parse(data.toString('utf8')).type === 'end') {
              finishing = true;
              await phone.finish();
              sendJson({ type: 'done' });
              ws.close(1000, 'done');
            }
            return;
          }
          if (isBinary) {
            frame++;
            const events = session.pushPcm16(data, frame);
            for (const event of events) sendJson(event.type === 'final'
              ? { ...event, frame, original: session.lastOriginal() } : event);
            if (!events.length && frame % 16 === 0) sendJson({ type: 'ack' });
          } else {
            const msg = JSON.parse(data.toString('utf8'));
            if (msg?.type === 'end') {
              finishing = true;
              const events = session.finish();
              for (const event of events) sendJson(event);
              const preview = events.find(event => event.type === 'replace')?.text;
              let refined = revisedDuringPause;
              if (session.refine && preview) {
                sendJson({ type: 'refining', model: session.refineMode });
                const text = await session.refine(preview).catch(() => '');
                if (!alive) return;
                if (text) {
                  sendJson({ type: 'replace', text, whole: true });
                  refined = true;
                }
              }
              sendJson({ type: 'done', original: session.original(), refined, attempted: Boolean(session.refine),
                vendor: enhance || undefined, degraded: session.degraded(),
                acousticCheck: searchParams.get('verify') === '1' ? session.acousticCheck() : undefined });
              ws.close(1000, 'done');
            }
          }
        } catch (error) {
          if (phone) { phone.close(); return unavailable(error); }
          sendJson({ type: 'error', error: peerStream ? '主力机实时语音解码异常。' : localizeError(error, '实时语音解码异常。') });
        }
      });

      ws.on('close', () => {
        clearTimeout(contextTimer);
        alive = false;
        if (phone) phone.close();
        else session?.close();
      });
      ws.on('error', () => {
        alive = false;
        if (phone) phone.close();
        else session?.close();
      });
    });
  });
}

const codexNotificationSource = { ...codexProviderDescriptor, listThreads: availableThreads, stream };
const chatActivitySource = {
  id: 'chatgpt', label: 'ChatGPT',
  async listThreads() {
    const rows = await chatgpt.activity();
    for (const row of rows) chatReplies.observe(row.id, row.running, row.title, row.work);
    return { threads: chatReplies.visible(new Set(rows.map(row => row.id))) };
  }
};
const conversationActivity = createConversationActivity({
  machine, reads: threadReads,
  sources(includeChatgpt) {
    const sources = providerRegistry.visibleList().map(provider => provider.id === 'codex' ? codexNotificationSource : provider);
    if (includeChatgpt) sources.push(chatActivitySource);
    return sources;
  }
});
const activityFeed = createActivityFeed(conversationActivity);
const activityAccess = createActivityAccess(conversationActivity, () => longPairing?.enabled && longPairing.revision,
  activityFeed, endpoint => access.endpoints.includes(endpoint));
const taskNotifications = createDesktopTaskNotifications({
  activity: conversationActivity,
  enabled: () => primary.follows('notifications') ? !!primary.data('notifications')?.enabled
    : Boolean(notificationConfig.enabled && notificationConfig.webhookUrl),
  sources: () => providerRegistry.list().map(provider => provider.id === 'codex' ? codexNotificationSource : provider),
  notify: alert => primary.follows('notifications')
    ? primary.request('notify', alert).catch(() => ({ sent: false })) : notifyDispatcher(alert)
});
taskNotifications.sync();

const listenHosts = listenerHosts(host, {
  ipv6: ipv6Mode === 'auto',
  ipv6Host: ipv6Mode === 'manual' ? ipv6Host : undefined,
  loopback: options.loopback
});
const listeners = await Promise.all(listenHosts.map(address => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen({ port: requestedPort, host: address, ipv6Only: isIP(address) === 6 }, () => {
    server.off('error', reject);
    resolve(server);
  });
}))).catch(error => {
  if (!['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
  console.error(`无法监听 ${error.address} 的端口 ${requestedPort}，端口被占用或系统限制了访问。`);
  process.exit(portConflictExit);
});
// In local-only mode the OS can assign the single loopback listener a free
// port. Use the bound port for management, Host validation and both tunnels.
const port = listeners[0].address().port;
let access = webAccess(host, port, config.origins, ipv6Host);
const startup = { origin: access.endpoints[0].origin, key: randomUUID() };
for (const server of listeners) {
  server.on('request', handleRequest);
  attachSpeechStreamingUpgrade(server);
}
const localEndpointUrl = new URL(access.endpoints[0].origin);
await shareLinks.restore({
  blocked: protectedWebPorts(),
  allowed({ owner, origin, data }) {
    if (origin && (!relayConfig.enabled || !relayConfig.relays.includes(origin))) return false;
    if (owner.startsWith('direct:')) return validDirectShare(owner);
    if (!owner.startsWith('relay:') || !relayConfig.enabled) return false;
    const device = relayDeviceStore.findById(owner.slice(6));
    return device && !device.revoked && (relayConfig.policy.allowTerminal && relayConfig.policy.allowRemoteControl ||
      data.scope === 'relay' && data.port == null);
  }
});
relayHost = createRelayHostManager({
  shareLinks,
  getIdentity: () => relayIdentity,
  deviceStore: relayDeviceStore,
  getConfig: () => relayConfig,
  getMachineName: () => machine.name,
  verifyPairingCode: code => Boolean(longPairing?.enabled && matchesCode(code, longPairing.code)),
  localOrigin: localEndpointUrl.origin,
  localHost: localEndpointUrl.host,
  localConnectHost: listenHosts.includes('127.0.0.1') ? '127.0.0.1' : host,
  localPort: port,
  internalAuthToken: internalRelayAuthToken,
  onEvent: message => logEvent({ label: '公网E2EE' }, message)
});
relayHost.sync();
const refreshPrimary = () => void primary.refresh().then(mcpSharing.refresh);
refreshPrimary();
const primaryTimer = setInterval(refreshPrimary, 20000).unref();
if (relayConfig.enabled && relayConfig.relays.length) {
  console.log(`公网 E2EE 主备中继已启用 · 节点 ${relayConfig.relays.join(' / ')} · 主机指纹 ${relayIdentity.fingerprint}`);
}
console.log('管理页面 ' + startup.origin + '/settings#manage=' + startup.key);
if (process.env.MORAI_DESKTOP_LAUNCHER === '1') {
  // Share the background check with the first viewer. A failed attempt can retry on demand.
  void checkVideoTranscoding().catch(() => {});
}
const capabilities = phoneCapabilities(access.endpoints[0]);
console.log('手机连接方式 ' + capabilities.mode);
for (const [feature, description] of capabilities.operations) console.log(`手机操作 · ${feature} · ${description}`);
if (antigravity) {
  console.log(`Antigravity 连接方式 ${antigravity.modeLabel()}（数据目录 ${antigravity.home}）`);
}
if (kimi) {
  console.log(`Kimi Code 连接方式 ${kimi.modeLabel()}（数据目录 ${kimi.home}）`);
}
if (['cpu', 'gpu'].includes(speechRoute().engine) && localAsr.isReady(speechConfig.localModel)) {
  const warmupTimer = setTimeout(() => {
    if (['cpu', 'gpu'].includes(speechRoute().engine)) void localAsr.warmup(speechConfig.localModel, speechConfig);
  }, 600);
  warmupTimer.unref?.();
}
if (ttsConfig.mode === 'local' && localTts.isReady(ttsConfig.localModel)) {
  const ttsWarmupTimer = setTimeout(() => {
    void localTts.warmup(ttsConfig.localModel);
  }, 1500);
  ttsWarmupTimer.unref?.();
}
if (localOnly) {
  console.log('仅本机监听，已关闭局域网和 IPv6 直连。公网 E2EE 可独立启用。');
} else if (options['console-pair-link']) {
  const local = access.endpoints.find(endpoint => endpoint.label.startsWith('本地') &&
    !['127.0.0.1', '[::1]'].includes(new URL(endpoint.origin).hostname));
  if (local && longPairing?.enabled) console.log('手机配对链接 ' + pairingLink(local, longPairing.code));
  else if (local) console.warn('长效配对码已停用，请先在桌面设置中启用。');
  else console.warn('没有可供手机访问的局域网地址。请连接 Wi-Fi 或网线后重新启动 MORAI。');
}
console.log(longPairingSummary(longPairing));

let shuttingDown = false;
const processMonitor = setInterval(() => void processes.tick(), 20000).unref();
let inspectingWindows = false;
const windowCleanup = cdp && setInterval(async () => {
  if (inspectingWindows || shuttingDown) return;
  inspectingWindows = true;
  try {
    await cdp.windows(codexWindowPolicy, { sweep: true, authorized: () => !shuttingDown });
  } catch { /* The desktop can be disconnected or restarting. Retry on the next tick. */ }
  finally { inspectingWindows = false; }
}, 10000).unref();
if (process.env.MORAI_GUARD === '1' && process.send) {
  setInterval(() => { if (process.connected) process.send('alive', () => {}); }, 5000).unref();
  process.on('message', message => { if (message === 'stop') void shutdown(); });
  process.once('disconnect', () => void shutdown());
}
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(windowCleanup);
  clearInterval(processMonitor);
  processes.stop();
  translatorService.flushCacheNow();
  taskNotifications.close();
  clearInterval(primaryTimer);
  mcpSharing.close();
  primary.close();
  mobileUpdates?.close();
  activityFeed.close();
  workspaceWeb.close();
  shareLinks.shutdown();
  relayHost?.close();
  accountAuth.closeAll();
  await workspaceCopy.close();
  await codexPoolImports?.close();
  await copiedCodex?.close();
  catalog?.db.close();
  chatgptPhoneLogin?.revoke();
  try { await Promise.all([browserChatgpt?.close(), managed.close(), desktopHistory?.close(), remoteDesktop?.closeRemoteVideos(), providerRegistry.closeAll()]); }
  finally { process.exit(0); }
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
