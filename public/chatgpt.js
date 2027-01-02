import { dismissibleError, localizeError } from './error-text.js';
import { icon, iconButton } from './icons.js';
import { copyText, element } from './message.js';
import { bindInlineTranslation, getSearchableText, subscribeTranslation } from './translator.js';
import { createTranscript } from './turns.js';
import { chatgptId, chatgptIdFromUrl, chatgptOrigin } from './chatgpt-page.js';
import { installPhoneLogin, phoneLoginAvailable } from './chatgpt-login.js';
import { attachmentType, imageFilename, imageFormat, maxAttachments } from './attachment-types.js';
import { insertFolderPaths, installAttachmentDrop, prepareAttachments } from './attachment-drop.js';
import { installVoice } from './voice.js?v=auto-pages-1';
import { writeSpeechRange } from './speech-tools.js';

const byId = id => document.getElementById(id);
const chatPath = '/api/chatgpt/chats';
const loginStates = ['setup', 'disconnected', 'login', 'waiting', 'error'];

const hints = {
  checking: '正在连接 ChatGPT…',
  setup: '登录 ChatGPT 后可查看账号里的对话。',
  disconnected: '电脑上的 ChatGPT 窗口已关闭。',
  login: '请登录 ChatGPT，完成后会自动连接。',
  waiting: '正在等待 ChatGPT 加载。如有验证提示，可打开登录页查看。',
  locked: '需要长效配对授权。可在配置中心输入长效配对码。'
};

function action(label, run, className = 'action-button') {
  const button = element('button', label, className);
  button.type = 'button';
  button.addEventListener('click', run);
  return button;
}

function transcriptRows(messages, active) {
  const turns = [];
  const items = [];
  for (const row of messages) {
    if (row.role === 'user' || !turns.length) turns.push({ id: 'turn-' + row.id });
    items.push({
      id: row.id,
      turnId: turns.at(-1).id,
      kind: row.role === 'user' ? 'userMessage' : 'agentMessage',
      text: row.text || '',
      ...(Array.isArray(row.attachments) && row.attachments.length ? { attachments: row.attachments } : {})
    });
  }
  if (active && turns.length) turns.at(-1).status = 'inProgress';
  return { turns, items };
}

export function installChatgpt({
  desktopWindows,
  chooseFolder,
  sheetAction,
  transcribeSpeech,
  voiceOptions,
  voiceMachineId,
  api,
  request,
  showSheet,
  openFollowUps,
  closeSheet,
  buildModeSwitch,
  openSettings,
  enterToSend,
  onSelection,
  defaultChatId,
  lastChat,
  rememberChat,
  onTitle,
  canImport,
  importLabel,
  importIntoCodex,
  nearEnd,
  scrollToEnd,
  tts,
  getMachineCapabilities,
  onStateChange,
  onExportMarkdown,
  onShareCard,
  manageShareLinks,
  onHandoff,
  onRename,
  onConversationHandoff,
  getSendBehavior = () => 'queue'
}) {
  const panel = byId('chatgpt-transcript');
  const dock = byId('chatgpt-dock');
  const input = byId('chatgpt-input');
  const autoSizeInput = CSS.supports('field-sizing: content');
  const send = byId('chatgpt-send');
  const form = byId('chatgpt-composer');
  const modeHint = element('div', '', 'chatgpt-mode-hint');
  modeHint.hidden = true;
  modeHint.setAttribute('role', 'status');
  form.prepend(modeHint);
  const importButton = byId('chatgpt-import');
  const importLabelEl = byId('chatgpt-import-label');
  const attachButton = byId('chatgpt-attach');
  const fileInput = byId('chatgpt-files');
  const attachmentsBox = byId('chatgpt-attachments');
  const modelButton = byId('chatgpt-model');
  const modelLabel = byId('chatgpt-model-label');
  const voiceButton = byId('chatgpt-voice');
  const polishButton = byId('chatgpt-polish');
  const newChip = byId('chatgpt-new-chip');
  const followUps = byId('chatgpt-follow-ups');
  const regenChip = byId('chatgpt-regen-chip');
  const exportChip = byId('chatgpt-export-chip');
  const frame = byId('chatgpt-welcome');
  const notice = byId('chatgpt-notice');
  const phoneLogin = byId('chatgpt-phone-login');
  const connect = byId('chatgpt-connect');
  const retry = byId('chatgpt-retry');
  const authorize = byId('chatgpt-authorize');
  const newWelcomeBtn = byId('chatgpt-new');
  const choose = byId('chatgpt-choose');
  const hostDrafts = new Map();
  let clientSessions = new Map();
  let client;
  const removedChats = new Set();
  let hostVersion = 0;
  let pendingQueue = new Map(); // chatId -> [{ id, text, files, timestamp }]
  const drainingQueue = new Set();
  const transcript = createTranscript(byId('chatgpt-messages'), undefined, tts,
    item => promoteQueued(selected, item.id), onHandoff, cancelQueued);
  const latest = byId('chatgpt-latest');

  let drafts = new Map();
  let desktopDraft = {};
  let pendingFiles = new Map(); // chatId(or undefined) -> [{ id, name, kind, size, previewUrl }]
  const lists = new Set();
  let visible = false;
  let selected, pendingReading;
  let chooseDefault = true;
  let version = 0;
  let view;
  let chats = [];
  let state = 'checking';
  let desktopSource = false;
  let supportsWork = false;
  let desktopName = '';
  let homeTarget;
  let switching;
  let requestedMode;
  let modeError = '';
  let listFailure = '';
  let chatFailure = '';
  let listRequest;
  let returningToCodex;
  let posting = false;
  let uploadingFiles = 0;
  let importPanel;
  let timer;
  let loginTimer;
  let signature;
  let refreshChat = false;
  let readAttempt = 0;
  let pendingRead;
  let reconnecting;
  let pendingSpeech;
  let selectedModelName = '';

  const speechTools = voiceOptions.speechTools.attach(input, () => ({
    project: selected && JSON.stringify([voiceMachineId(), client || 'chatgpt', selected]),
    terms: [title(), ...(view?.messages ?? []).slice(-4).map(row => String(row.text || '').slice(-700))].join('\n')
  }), feedback);
  const voiceSupported = () => voiceOptions.isVisible() && (voiceOptions.useDictation() ||
    Boolean(navigator.mediaDevices?.getUserMedia && getMachineCapabilities?.()?.serverTranscription &&
      (voiceOptions.canStream() || typeof MediaRecorder !== 'undefined')));
  const voice = installVoice(voiceButton, input, feedback, transcribeSpeech, {
    ...voiceOptions, speechTools, isVisible: voiceSupported,
    localScope: () => visible && voiceMachineId?.() && JSON.stringify([voiceMachineId(), client || 'chatgpt', selected]),
    onLocalEnd: () => queueMicrotask(render),
    holdSlot: null, comboSlot: null, toolbarSlot: null, toolbarAnchor: null, polishButton: null
  });

  const openPhoneLogin = installPhoneLogin(async () => {
    if (listRequest) await listRequest;
    await refresh();
  });
  connect.classList.toggle('primary', !phoneLoginAvailable);

  function currentAttachments() {
    return pendingFiles.get(selected) ?? [];
  }

  function title() {
    return view?.title || chats.find(chat => chat.id === selected)?.title || (selected ? 'ChatGPT 对话' : '新对话');
  }

  function workMode() {
    return desktopSource && (currentMode() === 'work' || (selected
      ? Boolean(view?.work ?? chats.find(chat => chat.id === selected)?.work) : homeTarget?.mode === 'work'));
  }

  function currentMode() {
    return (selected ? view : homeTarget)?.chatMode;
  }

  function updateTarget(target) {
    if (!selected) homeTarget = target;
    else if (view) view = { ...view, model: target.model, effort: target.effort, chatMode: target.chatMode,
      work: target.mode === 'work', project: target.project };
  }

  async function chooseMode(mode) {
    if (switching || posting || uploadingFiles || !visible) return;
    const action = switching = { mode };
    const host = hostVersion;
    const current = () => visible && host === hostVersion && switching === action;
    clearTimeout(timer);
    readAttempt++;
    modeError = '';
    feedback('');
    render();
    try {
      await returningToCodex;
      if (!current()) return;
      if (!supportsWork || state !== 'ready' || !selected || !view) await refresh();
      if (!current() || state !== 'ready') return;
      if (!supportsWork) throw new Error('请先更新这台电脑的 MORAI 桌面服务。');
      if (selected && (!view || refreshChat)) await read();
      if (!current()) return;
      if (client && selected && view?.ready && Boolean(view.work) !== (client === 'work')) {
        throw new Error('桌面未确认目标模式，请重新选择。');
      }
      // Returning to a running conversation only reconnects its transcript.
      // Reapplying its model would require an idle editor.
      if (selected && view?.ready && view.active && currentMode() === mode) return;
      if (selected && (!view?.ready || view.active || pendingQueue.get(selected)?.length)) {
        throw new Error('请等当前对话加载完成、任务和排队消息结束后再切换。');
      }
      const id = selected;
      const rev = version;
      requestedMode = mode;
      const result = await api('/api/chatgpt/model', { mode, id });
      if (!current() || rev !== version) return;
      if (result.id !== id || result.chatMode !== mode || !['work', 'chat'].includes(result.mode) ||
          client && result.mode !== (client === 'work' ? 'work' : 'chat')) {
        throw new Error('桌面未确认目标模式，请重新选择。');
      }
      updateTarget(result);
      chatFailure = '';
      feedback('');
    } catch (error) {
      if (!current()) return;
      if (error.status === 403) setList({ state: 'locked', chats: [] });
      else if (requestedMode === mode) modeError = error.message;
      else feedback(error.message, true);
    } finally {
      if (switching === action) {
        switching = undefined;
        render();
        beginPolling();
      }
    }
  }

  function projectLabel(project) {
    return project || (selected ? '项目路径未识别' : '使用桌面默认位置');
  }

  function feedback(text, error = false) {
    const status = byId('chatgpt-feedback');
    status.textContent = text;
    status.hidden = !text;
    status.dataset.error = String(error);
    if (text && error) dismissibleError(status, () => feedback(''));
  }

  function renderAttachments() {
    if (!attachmentsBox) return;
    const files = currentAttachments();
    attachmentsBox.replaceChildren();
    for (const file of files) {
      const chip = element('span', '', 'attachment');
      if (file.previewUrl) {
        const img = document.createElement('img');
        img.src = file.previewUrl;
        img.alt = file.name;
        chip.append(img);
      } else {
        chip.append(icon('file'));
      }
      chip.append(element('span', file.name));
      const remove = iconButton('close', '移除附件');
      remove.addEventListener('click', () => {
        if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
        const next = currentAttachments().filter(item => item.id !== file.id);
        if (next.length) pendingFiles.set(selected, next);
        else pendingFiles.delete(selected);
        renderAttachments();
        render();
      });
      chip.append(remove);
      attachmentsBox.append(chip);
    }
    attachmentsBox.hidden = !files.length;
  }

  function canRecommend() {
    return openFollowUps && visible && selected && !input.disabled && !input.value && !posting && !uploadingFiles &&
      view?.messages?.some(row => ['user', 'assistant'].includes(row.role) && row.text?.trim());
  }

  followUps?.addEventListener('click', () => {
    if (!canRecommend()) return;
    const id = selected;
    const token = version;
    openFollowUps({
      path: chatPath + '/' + encodeURIComponent(id) + '/follow-ups',
      external: true,
      current: () => token === version && selected === id && canRecommend(),
      fill: text => {
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus({ preventScroll: true });
        input.setSelectionRange(text.length, text.length);
      }
    });
  });

  async function showDesktopDraft() {
    const request = desktopDraft;
    request.checked = true;
    const draft = await desktopWindows.readDraft(client, selected);
    if (!draft || request !== desktopDraft || !visible || posting || switching || chatFailure || modeError) return;
    if (!draft.plain) return feedback('电脑草稿含附件、引用或超长内容，已保留在桌面。');
    request.snapshot = draft;
    if (request.edited || input.value || currentAttachments().length || uploadingFiles || voice.localActive) return;
    // Leave the desktop's own text in place. Only local edits enter drafts.
    request.imported = true;
    input.value = draft.text;
    render();
  }

  function render() {
    const ready = state === 'ready';
    const busy = Boolean(view?.active);
    const syncing = reconnecting === readAttempt;
    const work = workMode();
    const mismatch = requestedMode && currentMode() !== requestedMode || client && (client === 'work') !== work;
    modeHint.hidden = !ready || !desktopSource || !supportsWork;
    if (!modeHint.hidden) {
      const project = projectLabel(selected ? view?.project : homeTarget?.project);
      const mode = currentMode() === 'instant' ? 'Instant' : work || currentMode() === 'work'
        ? 'ChatGPT Work' : selected || homeTarget?.mode === 'chat' ? '普通 Chat' : '发送前核对桌面模式';
      const model = selected ? view?.model : homeTarget?.model;
      const label = syncing ? '正在重新连接这条对话，草稿会保留…'
        : switching ? '正在切换到 ' + (switching.mode === 'instant' ? 'Instant' : 'Work') + '…'
        : selected && !view && !chatFailure ? '正在打开对话…'
        : modeError || (mismatch ? '桌面模式已经改变，请重新选择 Instant 或 Work。' :
          [mode, model, desktopName, work && project, work && '可操作本机文件'].filter(Boolean).join(' · '));
      modeHint.dataset.work = String(work);
      if (modeHint.textContent !== label) modeHint.textContent = label;
    }
    const hasFiles = currentAttachments().length > 0;
    const canWrite = ready && (selected ? view?.ready : true) && !chatFailure;
    const text = listFailure || hints[state] || chatFailure || (selected
      ? (view?.ready ? '这条对话还没有消息。' : '正在打开对话…')
      : desktopSource ? '直接发消息开始新对话，或从桌面 ChatGPT 最近对话继续。' : '发条消息开始新对话，或从最近对话继续。');
    const needsLogin = !desktopSource && loginStates.includes(state);
    const help = text + (needsLogin && !phoneLoginAvailable ? ' 手机登录需使用 MORAI 的 HTTPS 入口。' : '');
    if (notice.textContent !== help) notice.textContent = help;
    frame.hidden = ready && !chatFailure && Boolean(view?.messages.length);
    phoneLogin.hidden = !needsLogin || !phoneLoginAvailable;
    connect.hidden = !needsLogin;
    retry.hidden = !chatFailure && !['login', 'waiting', 'error'].includes(state) && !(desktopSource && state === 'disconnected');
    authorize.hidden = state !== 'locked';
    if (newWelcomeBtn) newWelcomeBtn.hidden = !ready || !selected;
    choose.hidden = !ready || Boolean(selected && !chatFailure);
    // Keep the composer in place while loading the selected conversation.
    const dictating = voice.localActive;
    dock.hidden = !visible || (!dictating && (!ready || Boolean(chatFailure)));
    input.disabled = !canWrite && !dictating;
    if (visible && canWrite) voice.restoreDraft();
    if (visible && canWrite && desktopSource && !switching && !posting && !modeError && !mismatch &&
        !desktopDraft.checked && desktopWindows?.bound(client) && (selected || homeTarget)) void showDesktopDraft();
    if (attachButton) attachButton.disabled = !canWrite || posting || uploadingFiles > 0;
    const hasDraft = Boolean(input.value.trim() || hasFiles);
    const showStop = busy && !hasDraft;
    send.disabled = !canWrite || syncing || posting || Boolean(switching) || (!showStop && Boolean(mismatch || modeError)) ||
      uploadingFiles > 0 || (!busy && !hasDraft);
    if (send.dataset.interrupt !== String(showStop)) send.replaceChildren(icon(showStop ? 'stop' : 'arrow-up'));
    send.dataset.interrupt = String(showStop);
    send.setAttribute('aria-label', showStop ? '停止生成' : '发送');
    send.title = send.getAttribute('aria-label');
    byId('chatgpt-activity').hidden = !ready || !busy;

    if (importLabelEl && typeof importLabel === 'function') {
      importLabelEl.textContent = importLabel();
    }
    importButton.hidden = !view?.messages.length || !canImport();

    if (followUps) followUps.hidden = !canRecommend();
    if (newChip) newChip.hidden = !selected;
    if (regenChip) regenChip.hidden = !selected || busy || work || !view?.canRegenerate;
    if (exportChip) exportChip.hidden = !view?.messages?.length;

    if (modelButton && modelLabel) {
      const showModel = ready && !desktopSource;
      modelButton.hidden = !showModel;
      modelButton.disabled = !canWrite;
      modelLabel.textContent = view?.model || selectedModelName || '模型';
    }

    const caps = getMachineCapabilities?.() || {};
    if (voiceButton) {
      voiceButton.hidden = !voiceSupported();
      voiceButton.disabled = !canWrite && !dictating;
    }
    if (polishButton) {
      polishButton.hidden = voiceOptions.hidePolishButton?.() || !caps.speechPolish || !input.value.trim();
      polishButton.disabled = !canWrite || posting;
    }

    bindInlineTranslation(byId('chatgpt-title'), title(), 'titles', 'title');
    if (!autoSizeInput) {
      input.style.height = '0px';
      input.style.height = input.scrollHeight + 'px';
    }
    if (visible) onTitle();
  }

  function renderLists() {
    for (const list of lists) {
      if (!list.anchor.isConnected) lists.delete(list);
      else list.draw();
    }
  }

  function setList(next, error = '') {
    state = next.state;
    if (next.source) {
      desktopSource = next.source === 'desktop';
      supportsWork = desktopSource && next.supportsWork === true;
      desktopName = next.machineName || '';
      homeTarget = next.home;
    }
    listFailure = error || next.error || '';
    chats = (next.chats || []).filter(row => !removedChats.has(row.id));
    if (['locked', 'login', 'setup'].includes(state)) voice.cancel({ releaseMic: true });
    if (['locked', 'login', 'setup', 'disconnected'].includes(state)) {
      view = undefined;
      signature = undefined;
      transcript.clear();
    }
    if (state === 'ready' && visible && chooseDefault && next.defaultId) {
      select(next.defaultId);
      return;
    }
    renderLists();
    render();
  }

  function beginPolling(wait = 0) {
    clearTimeout(timer);
    const background = document.hidden && tts?.canSpeakInBackground?.();
    if (!switching && visible && (!document.hidden || background) && state === 'ready' && selected) {
      timer = setTimeout(read, background ? Math.max(wait, 2000) : wait);
    }
  }

  function checkLogin() {
    clearTimeout(loginTimer);
    if (visible && !document.hidden && ['login', 'waiting'].includes(state)) {
      loginTimer = setTimeout(() => void refresh(), 2600);
    }
  }

  async function refresh(reload = false, signal) {
    if (listRequest) return listRequest;
    const host = hostVersion;
    listRequest = (async () => {
      try {
        renderLists();
        const previous = state;
        const next = await api(chatPath + (reload ? '?refresh=1' : ''), undefined, { signal });
        if (signal?.aborted || host !== hostVersion) return;
        // Opening the picker must not navigate an idle desktop Home into a
        // recent local project, or replace a task already open on the desktop.
        let defaultId;
        if (next.state === 'ready' && visible && chooseDefault) {
          if (next.source === 'desktop' && next.supportsWork && next.home) chooseDefault = false;
          else defaultId = next.supportsWork && next.desktopThreadId || await defaultChatId(next.chats);
        }
        if (signal?.aborted || host !== hostVersion) return;
        setList({ source: 'browser', ...next, defaultId });
        if (state === 'ready' && (previous !== 'ready' || reload)) beginPolling();
      } catch (error) {
        if (!signal?.aborted && host === hostVersion) setList({ state: error.status === 403 ? 'locked' : 'error', chats: [] }, error.message);
      } finally {
        if (host !== hostVersion) return;
        listRequest = undefined;
        renderLists();
        checkLogin();
      }
    })();
    return listRequest;
  }

  async function openBrowser(button) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      await api('/api/chatgpt/connect', {});
      await refresh();
    } catch (error) {
      setList({ state: error.status === 403 ? 'locked' : 'error', chats: [] }, error.message);
    } finally { button.disabled = false; }
  }

  function revealReading() {
    if (!pendingReading || !view?.ready || !visible) return;
    const { origin, reveal } = pendingReading;
    pendingReading = undefined;
    const rows = transcriptRows(view.messages, view.active);
    const item = rows.items.find(row => row.kind === 'agentMessage' && row.id === origin.messageId);
    if (!item || !reveal(transcript.itemView(item)?.node)) feedback('暂时未找到朗读对应的回复。', true);
  }

  function renderTranscript(id = selected) {
    if (!id || !view) return;
    const rows = transcriptRows(view.messages, view.active);
    const queued = pendingQueue.get(id) ?? [];
    for (const entry of queued) {
      rows.turns.push({ id: entry.id, status: 'pending', saved: false, queued: true });
      rows.items.push({
        id: entry.id,
        turnId: entry.id,
        kind: 'userMessage',
        text: entry.text || '（已发送附件）',
        timestamp: entry.timestamp,
        queueState: 'queued',
        queueStatus: view.active ? '已排队 · 等待当前回复完成' : '正在发送…',
        canCancel: true,
        canPromote: true
      });
    }
    transcript.update(id, rows.turns, rows.items);
  }

  const promptText = text => String(text ?? '').trim().replace(/\s+/g, ' ');

  function expectReply(text) {
    const previous = view?.messages?.findLast(message => message.role === 'user');
    pendingSpeech = { text: promptText(text), previousUserId: previous?.id };
    return pendingSpeech;
  }

  function autoSpeakReply(next) {
    const last = next.messages?.at(-1);
    if (next.active) {
      // A turn started on another client, or the user requested regeneration.
      const previous = view?.messages?.at(-1) ?? last;
      pendingSpeech ??= { previousText: previous?.role === 'assistant' ? previous.text : undefined };
      return;
    }
    // Sending can briefly set active before the new question or its answer
    // appears. Never walk backwards past a user message to find something to play.
    if (pendingSpeech?.stopped) pendingSpeech = undefined;
    if (!pendingSpeech || !next.ready || last?.role !== 'assistant' || !last.text?.trim()) return;
    if (pendingSpeech.text !== undefined) {
      const user = next.messages.findLast(message => message.role === 'user');
      if (!user || user.id === pendingSpeech.previousUserId ||
          (pendingSpeech.text && promptText(user.text) !== pendingSpeech.text)) return;
    } else if (last.text === pendingSpeech.previousText) {
      pendingSpeech = undefined;
      return;
    }
    pendingSpeech = undefined;
    if (tts?.isAutoSpeak?.()) tts.speak?.(last.id, last.text);
  }

  async function confirmTarget(id, draftToken) {
    const work = workMode();
    const intendedMode = requestedMode || currentMode();
    if (desktopWindows?.supports(client) && !desktopWindows.bound(client)) throw new Error('请先为当前客户端选择桌面窗口。');
    if (!supportsWork || (id && !work && !intendedMode)) return;
    const host = hostVersion;
    const revision = version;
    const target = await api(id ? chatPath + '/' + id + '/send' : chatPath, { prepareSend: true, ...(draftToken && { draftToken }) });
    if (!visible || id !== selected || host !== hostVersion || revision !== version || target.id !== id ||
        !target.token || !['chat', 'work'].includes(target.mode)) {
      throw new Error('发送目标已变化，请重新选择对话。');
    }
    updateTarget(target);
    render();
    if (intendedMode && target.chatMode !== intendedMode || client && target.mode !== (client === 'work' ? 'work' : 'chat')) {
      modeError = '桌面模式已经改变，消息未发送。请重新选择 Instant 或 Work。';
      throw new Error(modeError);
    }
    if (target.mode !== 'work' && target.chatMode !== 'work') {
      if (work) throw new Error('桌面已切换到普通 Chat，请核对后重新发送。');
      return target.token;
    }
    const confirm = [target.chatMode === 'instant' ? '即将以 Instant 发送到本地 Work 会话' : '即将发送到 ChatGPT Work',
      '模型  ' + (target.model || '以桌面选择为准'),
      '电脑  ' + (target.machineName || desktopName || '当前电脑'),
      '项目  ' + projectLabel(target.project), '会话  ' + title(),
      '', 'Work 可能读取或修改本机文件并运行命令。确认发送吗？'].join('\n');
    if (!window.confirm(confirm)) throw new Error('已取消发送，草稿已保留。');
    return target.token;
  }

  async function sendPayloadNow(id, text, attachmentIds, { stopFirst = false, refresh = true, draftToken } = {}) {
    const host = hostVersion;
    const pending = expectReply(text);
    try {
      const targetToken = await confirmTarget(id, draftToken);
      if (stopFirst) {
        await api(chatPath + '/' + id + '/stop', {}).catch(() => {});
        await new Promise(resolve => setTimeout(resolve, 450));
        if (host !== hostVersion) throw new Error('电脑已切换，未继续发送。');
      }
      const payload = { text, targetToken, ...(attachmentIds?.length ? { attachments: attachmentIds } : {}) };
      await api(chatPath + '/' + id + '/send', payload);
      if (refresh) {
        refreshChat = true;
        beginPolling();
      }
    } catch (error) {
      if (pendingSpeech === pending) pendingSpeech = undefined;
      throw error;
    }
  }

  function takeQueued(id, itemId) {
    const queue = pendingQueue.get(id);
    const index = queue?.findIndex(entry => entry.id === itemId) ?? -1;
    if (index < 0) return;
    const [entry] = queue.splice(index, 1);
    if (!queue.length) pendingQueue.delete(id);
    renderTranscript(id);
    return entry;
  }

  function cancelQueued(item, id) {
    if (!id || selected !== id) return;
    const entry = takeQueued(id, item.id);
    if (!entry) return feedback('这条消息已离开队列，无法取消发送。', true);
    input.value = [input.value, entry.text].filter(Boolean).join('\n');
    if (entry.files.length) pendingFiles.set(id, [...currentAttachments(), ...entry.files]);
    renderAttachments();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    feedback('已取消发送，内容已放回输入框。');
  }

  function releaseQueuedFiles(entry) {
    for (const file of entry.files) if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
  }

  async function drainQueued(id) {
    if (!id || drainingQueue.has(id) || view?.active || workMode() || switching || modeError) return;
    const queue = pendingQueue.get(id);
    if (!queue?.length) return;
    drainingQueue.add(id);
    const entry = takeQueued(id, queue[0].id);
    releaseQueuedFiles(entry);
    try {
      await sendPayloadNow(id, entry.text, entry.files.map(file => file.id));
    } catch (error) {
      if (id === selected && visible) feedback(error.message, true);
    } finally {
      drainingQueue.delete(id);
    }
  }

  async function promoteQueued(id, itemId) {
    if (!id) return;
    const entry = takeQueued(id, itemId);
    if (!entry) return feedback('这条消息已离开队列或尚未到达桌面。', true);
    releaseQueuedFiles(entry);
    feedback('正在发送…');
    try {
      await sendPayloadNow(id, entry.text, entry.files.map(file => file.id), { stopFirst: Boolean(view?.active) });
      feedback('');
    } catch (error) {
      feedback(error.message, true);
      throw error;
    }
  }

  async function read(signal) {
    // The list refresh after creating a chat may finish while the desktop is
    // still opening it. A passive poll must not supersede that first read.
    if (!signal && pendingRead === readAttempt) return;
    const id = selected;
    const token = version;
    const attempt = ++readAttempt;
    const stillSelected = () => visible && id === selected && token === version && attempt === readAttempt;
    if (!id || !stillSelected()) return;
    let wait = 2700;
    const reload = refreshChat || Boolean(signal);
    refreshChat = false;
    pendingRead = attempt;
    try {
      let next;
      for (let retry = 0; ; retry++) {
        try {
          next = await api(chatPath + '/' + id + (reload && !retry ? '?refresh=1' : ''), undefined, { signal });
          break;
        } catch (error) {
          if (!stillSelected()) return;
          // While Instant assigns its remote id the visible transcript can
          // briefly disappear. Only observe the same chat, never navigate
          // again over a desktop selection or repeat the original send.
          if (!desktopSource || signal || error.status !== 404 || retry >= 3) throw error;
          reconnecting = attempt;
          render();
          await new Promise(resolve => setTimeout(resolve, 400 * (retry + 1)));
          if (!stillSelected()) return;
        }
      }
      if (!stillSelected()) return;
      reconnecting = undefined;
      const follow = nearEnd();
      chatFailure = '';
      if (next.ready && !view?.ready && (!client || Boolean(next.work) === (client === 'work'))) rememberChat(id, client);
      autoSpeakReply(next);
      view = next;
      if (next.model) selectedModelName = next.model;
      const queuedIds = (pendingQueue.get(id) ?? []).map(entry => entry.id);
      const serialized = JSON.stringify([next.active, next.messages, queuedIds]);
      if (serialized !== signature) {
        renderTranscript(id);
        signature = serialized;
      }
      if (!next.active && pendingQueue.get(id)?.length) {
        void drainQueued(id);
      }
      // Notify the floating pet on turn state transitions
      const nowActive = Boolean(next.active);
      onStateChange?.({
        active: nowActive,
        approvals: [],
        questions: [],
        turns: [{ id: 'chatgpt-last', status: nowActive ? 'inProgress' : 'completed' }]
      });
      render();
      if (pendingReading) revealReading();
      else if (follow) scrollToEnd();
      wait = next.active || !next.ready ? 650 : 2700;
    } catch (error) {
      if (!stillSelected()) return;
      if (signal) {
        // A failed manual refresh should leave the last readable reply on screen.
        beginPolling(1500);
        throw error;
      }
      if (desktopSource && error.status === 429 && reload) {
        refreshChat = true;
        wait = 800;
      } else if (error.status === 403) setList({ state: 'locked', chats: [] });
      else if (error.status === 428) {
        setList({ state: 'login', chats: [] });
        checkLogin();
      } else {
        if ([401, 404].includes(error.status)) voice.cancel({ releaseMic: true });
        chatFailure = error.message;
        if (!desktopSource || error.status !== 404) {
          view = undefined;
          signature = undefined;
          transcript.clear();
        }
        render();
        if (error.status === 404) return;
        if (error.status === 503) void refresh();
        wait = 4200;
      }
    } finally {
      if (pendingRead === attempt) pendingRead = undefined;
      if (reconnecting === attempt) reconnecting = undefined;
    }
    if (stillSelected()) beginPolling(wait);
  }

  function newConversation() {
    if (switching || posting || uploadingFiles) return;
    if (desktopWindows?.needsWindow(client)) return desktopWindows.enter(client, undefined, { ready: newConversation });
    const mode = requestedMode;
    if (client) rememberChat(undefined, client);
    select();
    if (mode) void chooseMode(mode);
    input.focus();
  }

  function select(id, { reopenDefault = false } = {}) {
    if (selected && selected === id && voice.localActive) {
      beginPolling();
      return;
    }
    voice.cancel({ releaseMic: true });
    pendingReading = undefined;
    selected = typeof id === 'string' && chatgptId.test(id) ? id.toLowerCase() : undefined;
    chooseDefault = reopenDefault || Boolean(id && !selected);
    requestedMode = client;
    desktopDraft = {};
    modeError = '';
    version++;
    readAttempt++;
    refreshChat = Boolean(selected);
    chatFailure = '';
    view = undefined;
    signature = undefined;
    pendingSpeech = undefined;
    transcript.clear();
    input.value = drafts.get(selected) ?? '';
    latest.hidden = true;
    feedback('');
    renderAttachments();
    renderLists();
    render();
    onSelection();
    beginPolling();
  }

  function saveClient() {
    clientSessions.set(client, { drafts, pendingFiles, pendingQueue, selected });
  }

  function selectClient(next, id) {
    if (desktopWindows?.supports(next)) {
      hostVersion++;
      listRequest = undefined;
      state = 'checking';
      chats = [];
    }
    saveClient();
    client = next;
    const saved = clientSessions.get(client);
    drafts = saved?.drafts || new Map();
    pendingFiles = saved?.pendingFiles || new Map();
    pendingQueue = saved?.pendingQueue || new Map();
    homeTarget = undefined;
    selectedModelName = '';
    select(id ?? (saved ? saved.selected : lastChat(client) || undefined));
  }

  async function uploadSelectedFiles(fileList) {
    const host = hostVersion;
    const token = version;
    const current = () => host === hostVersion && token === version && visible;
    const incoming = Array.from(fileList ?? []);
    if (!incoming.length || uploadingFiles || posting || input.disabled || !visible) return;
    const targetChat = selected;
    uploadingFiles++;
    render();
    try {
      const prepared = await prepareAttachments(incoming, currentAttachments(), {
        current,
        chooseFolder,
        packing: () => feedback('正在打包文件夹…'),
        async transform(file) {
          if (attachmentType(file.name)?.kind !== 'image' && (!file.type || file.type.startsWith('image/'))) {
            const format = imageFormat(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
            if (format) return new File([file], imageFilename(file.name || '截图', format), { type: format.mime });
          }
          return file;
        }
      });
      if (!prepared || !current()) return;
      const { entries, paths } = prepared;
      insertFolderPaths(input, paths);
      if (entries.length) feedback('正在上传附件…');
      const uploader = request || ((url, opts) => fetch(url, opts).then(async r => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || '上传失败');
        return data;
      }));
      for (const { file, kind } of entries) {
        const res = await uploader('/api/chatgpt/upload', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-MORAI-Filename': encodeURIComponent(file.name)
          },
          body: file
        });
        if (!current()) return;
        const previewUrl = kind === 'image' ? URL.createObjectURL(file) : '';
        pendingFiles.set(targetChat, [...currentAttachments(), { id: res.id, name: file.name, kind, size: file.size, previewUrl }]);
        renderAttachments();
      }
      feedback('');
    } catch (error) {
      if (current()) feedback(localizeError(error, '上传附件失败，请重试。'), true);
    } finally {
      uploadingFiles = Math.max(0, uploadingFiles - 1);
      render();
    }
  }

  async function openModelPicker() {
    const content = showSheet('切换 ChatGPT 模型');
    const status = element('p', '正在读取可用模型…', 'subtext');
    const list = element('div', '', 'picker-list');
    content.append(status, list);
    try {
      const q = selected ? '?id=' + encodeURIComponent(selected) : '';
      const data = await api('/api/chatgpt/models' + q);
      if (!content.isConnected) return;
      const models = data.models || [];
      if (!models.length) {
        status.textContent = '当前 ChatGPT 页面未检测到可切换的模型选项。';
        return;
      }
      status.textContent = data.current ? `当前模型：${data.current}` : '选择一个模型：';
      for (const model of models) {
        const btn = element('button', '', 'thread-row');
        btn.type = 'button';
        const line = element('span', '', 'thread-line');
        line.append(element('strong', model.name));
        if (model.description) line.append(element('span', model.description, 'thread-preview'));
        btn.append(line);
        if (data.current && data.current.toLowerCase().includes(model.name.toLowerCase())) {
          btn.setAttribute('aria-current', 'true');
        }
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          status.textContent = `正在切换到 ${model.name}…`;
          try {
            const res = await api('/api/chatgpt/model', { id: selected, model: model.name });
            selectedModelName = res?.current || model.name;
            closeSheet();
            render();
            feedback(`已切换 ChatGPT 模型：${selectedModelName}`);
          } catch (err) {
            status.textContent = localizeError(err, '切换模型失败。');
            btn.disabled = false;
          }
        });
        list.append(btn);
      }
    } catch (error) {
      status.textContent = localizeError(error, '读取模型列表失败。');
    }
  }

  function openExportSheet(targetView = view) {
    if (!targetView?.messages?.length) return;
    const rows = [{ items: transcriptRows(targetView.messages, targetView.active).items }];
    const content = showSheet('导出 / 分享 ChatGPT 对话');
    const list = element('div', '', 'sheet-actions');
    const addBtn = (glyph, label, fn) => {
      const b = action(label, fn, 'sheet-action');
      b.prepend(icon(glyph));
      list.append(b);
    };
    addBtn('file', '导出 Markdown 对话记录', () => {
      closeSheet();
      onExportMarkdown?.({
        title: targetView.title || title(),
        agentLabel: 'ChatGPT',
        model: targetView.model || selectedModelName || 'ChatGPT',
        rows
      });
    });
    if (typeof onShareCard === 'function') {
      const share = link => onShareCard({
        title: targetView.title || title(),
        agentLabel: 'ChatGPT',
        model: targetView.model || selectedModelName || 'ChatGPT',
        rows, link
      });
      addBtn('link', '分享会话链接', () => share(true));
      addBtn('sparkles', '生成分享长图', () => share(false));
      if (manageShareLinks) addBtn('copy', '管理分享链接', manageShareLinks);
    }
    addBtn('copy', '复制全部对话文字', async () => {
      const plain = targetView.messages.map(m => `${m.role === 'user' ? '用户' : 'ChatGPT'}：\n${m.text}`).join('\n\n');
      try {
        await copyText(plain);
        closeSheet();
        feedback('已复制全部对话文字。');
      } catch {
        feedback('复制失败，请手动复制。', true);
      }
    });
    content.append(list);
  }

  function openChatOptions(chat) {
    const content = showSheet(chat.title || '对话选项', false, () => openPicker());
    const list = element('div', '', 'sheet-actions');
    const status = element('p', '', 'subtext');
    const addBtn = (glyph, label, fn, danger = false) => {
      const b = action(label, fn, 'sheet-action');
      b.prepend(icon(glyph));
      if (danger) b.style.color = 'var(--danger)';
      list.append(b);
    };

    if (desktopWindows?.supports(client)) {
      addBtn('computer', desktopWindows.singleWindow?.() ? '终端窗口' : '指定本次打开窗口', () => desktopWindows.show(client, chat.id,
        { once: true, back: () => openChatOptions(chat) }));
    }
    if (onRename && !chat.work) {
      addBtn('edit', '重命名', () => onRename({ title: chat.title, maxLength: 120, back: () => openChatOptions(chat),
        async save(title) {
          const result = await api(`${chatPath}/${chat.id}/rename`, { title });
          chat.title = result.title || title;
          if (selected === chat.id && view) view = { ...view, title: chat.title };
          onTitle?.();
          void refresh(true);
          feedback('已重命名对话。');
        }
      }));
    }
    if (onConversationHandoff) {
      addBtn('handoff', '交给另一个助手', async () => {
        status.textContent = '正在读取对话…';
        try {
          const full = chat.id === selected && view?.messages?.length ? view : await api(`${chatPath}/${chat.id}?refresh=1`);
          if (!status.isConnected) return;
          if (!full?.messages?.length) throw new Error('这条对话暂无可交接的消息。');
          onConversationHandoff({ threadId: chat.id, title: full.title || chat.title, model: full.model,
            rows: [{ items: transcriptRows(full.messages, full.active).items }] });
        } catch (error) {
          status.textContent = localizeError(error, '读取对话失败，请重试。');
        }
      });
    }

    if (!chat.work) addBtn('copy', '复制对话链接', async () => {
      try {
        await copyText(`${chatgptOrigin}/c/${chat.id}`);
        closeSheet();
        feedback('已复制 ChatGPT 对话链接。');
      } catch {
        status.textContent = '复制失败。';
      }
    });

    if (canImport()) {
      addBtn('file', typeof importLabel === 'function' ? importLabel() : '带入当前会话', async () => {
        status.textContent = '正在读取对话…';
        try {
          const full = chat.id === selected && view?.messages?.length ? view : await api(`${chatPath}/${chat.id}?refresh=1`);
          if (!full?.messages?.length) throw new Error('该对话暂无可引入的内容。');
          closeSheet();
          importIntoCodex(full);
        } catch (err) {
          status.textContent = localizeError(err, '读取对话失败。');
        }
      });
    }

    addBtn('file', '导出 Markdown', async () => {
      status.textContent = '正在读取对话…';
      try {
        const full = chat.id === selected && view?.messages?.length ? view : await api(`${chatPath}/${chat.id}?refresh=1`);
        if (!full?.messages?.length) throw new Error('该对话暂无可导出的内容。');
        closeSheet();
        onExportMarkdown?.({
          title: full.title || chat.title,
          agentLabel: 'ChatGPT',
          model: full.model || 'ChatGPT',
          rows: [{ items: full.messages.map(m => ({ kind: m.role === 'user' ? 'userMessage' : 'agentMessage', text: m.text })) }]
        });
      } catch (err) {
        status.textContent = localizeError(err, '导出失败。');
      }
    });

    if (!chat.work) addBtn('close', '删除对话', async () => {
      if (!window.confirm(`确定删除 ChatGPT 对话「${chat.title}」吗？此操作不可撤销。`)) return;
      status.textContent = '正在删除…';
      const host = hostVersion, source = client;
      try {
        await api(`${chatPath}/${chat.id}/delete`, {});
        if (host !== hostVersion) return;
        removedChats.add(chat.id);
        chats = chats.filter(row => row.id !== chat.id);
        if (source !== client) return;
        drafts.delete(chat.id);
        for (const file of pendingFiles.get(chat.id) || []) if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
        pendingFiles.delete(chat.id);
        pendingQueue.get(chat.id)?.forEach(releaseQueuedFiles);
        pendingQueue.delete(chat.id);
        closeSheet();
        const replace = selected === chat.id;
        if (replace) {
          rememberChat(undefined, client);
          select(undefined);
        }
        const revision = version;
        await listRequest;
        if (host !== hostVersion || source !== client) return;
        await refresh(true);
        if (replace && revision === version && visible) {
          const options = chats.filter(row => !client || Boolean(row.work) === (client === 'work'));
          const next = await defaultChatId(options, client).catch(() => options[0]?.id);
          if (host !== hostVersion || revision !== version || !visible) return;
          if (next) select(next);
          if (client) void chooseMode(client);
        }
        feedback('已删除 ChatGPT 对话。');
      } catch (err) {
        status.textContent = localizeError(err, '删除对话失败。');
      }
    }, true);

    content.append(list, status);
  }

  function mount(container, { importing = false, sidebar = false, onImport } = {}) {
    const tools = element('div', '', sidebar ? 'sidebar-tools' : '');
    const results = element('div', '', 'thread-results chatgpt-results');
    const status = element('p', '', 'subtext');
    status.setAttribute('role', 'status');
    const searchRow = element('div', '', 'search-row');
    const query = element('input');
    query.type = 'search';
    query.placeholder = '搜索最近对话';
    query.setAttribute('aria-label', query.placeholder);
    const reload = iconButton('refresh', '刷新 ChatGPT 对话');
    reload.addEventListener('click', () => void refresh(true));
    searchRow.append(icon('search'), query, reload);
    const add = action('新建对话', () => {
      if (!sidebar) closeSheet();
      newConversation();
    }, sidebar ? 'sheet-action sidebar-action-primary' : 'sheet-action');
    add.prepend(icon('chat-plus'));
    const phone = action('手机登录 ChatGPT', openPhoneLogin, 'action-button primary');
    const login = action('重新连接 ChatGPT', () => void openBrowser(login),
      phoneLoginAvailable ? 'action-button' : 'action-button primary');
    const loginActions = element('div', '', 'chatgpt-actions');
    const grant = action('打开配置中心', () => { closeSheet(); openSettings(); });
    const links = element('details', '', 'chatgpt-link');
    const linkForm = element('form');
    const link = element('input');
    link.type = 'url';
    link.required = true;
    link.placeholder = 'https://chatgpt.com/c/…';
    link.setAttribute('aria-label', 'ChatGPT 对话链接');
    const go = element('button', importing ? '引入' : '打开', 'action-button');
    linkForm.append(link, go);
    links.append(element('summary', '使用对话链接'), linkForm);
    const errorText = element('p', '', 'subtext chatgpt-picker-feedback');
    errorText.setAttribute('role', 'status');
    loginActions.append(phone, login, grant);
    if (!sidebar && !importing && typeof buildModeSwitch === 'function') {
      tools.append(buildModeSwitch());
    }
    tools.append(add, searchRow, links, status, loginActions, errorText);
    container.append(tools, results);
    let importingNow = false;

    async function pick(id) {
      if (importingNow) return;
      errorText.textContent = '';
      if (!importing) {
        if (switching || posting || uploadingFiles) return;
        if (!sidebar) closeSheet();
        if (desktopWindows?.supports(client) && (!desktopWindows.bound(client) || desktopWindows.temporary(client) && id !== selected)) {
          return desktopWindows.enter(client, id);
        }
        select(id);
        if (client) void chooseMode(client);
        return;
      }
      importingNow = true;
      errorText.textContent = '正在读取对话…';
      try {
        const chat = await api(chatPath + '/' + id + '?refresh=1');
        if (!results.isConnected || byId('sheet').open === false) return;
        if (!chat.messages?.length) throw new Error('这条对话暂未加载到可引入的文字，请稍后重试。');
        onImport(chat);
        closeSheet();
      } catch (error) {
        errorText.textContent = localizeError(error, '导入对话失败，请稍后重试。');
      } finally { importingNow = false; }
    }

    function draw() {
      const ready = state === 'ready';
      add.hidden = importing || !ready;
      searchRow.hidden = !ready && !desktopSource;
      links.hidden = desktopSource || !ready;
      login.hidden = desktopSource || !loginStates.includes(state);
      phone.hidden = login.hidden || !phoneLoginAvailable;
      grant.hidden = state !== 'locked';
      reload.disabled = Boolean(listRequest);
      const filter = query.value.trim().toLowerCase();
      const matches = chats.filter(chat => (importing || !client || Boolean(chat.work) === (client === 'work')) &&
        (!filter || getSearchableText(chat.title, 'title').toLowerCase().includes(filter) ||
        supportsWork && (chat.work ? 'work' : 'instant chat').includes(filter)));
      status.textContent = ready ? (matches.length ? (desktopSource ? '桌面 ChatGPT · 使用已登录账号' : '')
        : filter ? '没有匹配的对话。' : desktopSource ? '桌面 ChatGPT 暂无最近对话，可直接点击上方新建对话。' : '没有最近对话，可直接新建或用链接打开。')
        : listFailure || hints[state];
      status.hidden = !status.textContent;
      results.replaceChildren(...matches.map(chat => {
        const wrap = element('div', '', 'chatgpt-row-wrap');
        const row = action('', () => void pick(chat.id), 'thread-row');
        const text = element('span', '', 'thread-line');
        const strong = element('strong', chat.title);
        bindInlineTranslation(strong, chat.title, 'titles', 'title');
        if (supportsWork) text.append(element('span', chat.work ? 'Work' : 'Instant', 'chatgpt-mode-tag' + (chat.work ? ' work' : '')));
        text.append(strong);
        row.append(text);
        row.title = chat.title;
        if (!importing && chat.id === selected) row.setAttribute('aria-current', 'true');
        wrap.append(row);
        if (!importing) {
          const more = iconButton('more', `${chat.title} 的选项`, 'icon-button chatgpt-row-more');
          more.addEventListener('click', event => {
            event.stopPropagation();
            openChatOptions(chat);
          });
          wrap.append(more);
        }
        return wrap;
      }));
    }

    subscribeTranslation(() => {
      if (results.isConnected) draw();
    });

    query.addEventListener('input', draw);
    linkForm.addEventListener('submit', event => {
      event.preventDefault();
      const id = chatgptIdFromUrl(link.value.trim());
      if (id) void pick(id);
      else errorText.textContent = '请输入账号内的 ChatGPT 对话链接。';
    });
    lists.add({ anchor: results, draw });
    draw();
  }

  function openPicker(onImport) {
    const parent = showSheet(onImport ? '引入 ChatGPT 对话' : client === 'instant' ? 'Instant 对话' : client === 'work' ? 'Work 对话' : 'ChatGPT 对话', false,
      onImport ? () => byId('add-trigger').click() : undefined);
    const content = onImport ? element('div') : parent;
    if (onImport) parent.append(content);
    importPanel = onImport ? content : undefined;
    if (onImport) content.append(element('p', '选中的对话文字会作为 Markdown 附件加入当前会话草稿。', 'subtext'));
    mount(content, { importing: Boolean(onImport), onImport });
    void refresh();
  }

  connect.addEventListener('click', () => void openBrowser(connect));
  phoneLogin.addEventListener('click', openPhoneLogin);
  retry.addEventListener('click', () => {
    chatFailure = '';
    refreshChat = Boolean(selected);
    if (desktopWindows?.supports(client)) return void desktopWindows.enter(client, selected);
    if (client) void chooseMode(client);
    else void refresh(true);
  });
  authorize.addEventListener('click', openSettings);
  newWelcomeBtn?.addEventListener('click', newConversation);
  choose.addEventListener('click', () => openPicker());
  byId('chatgpt-trigger').addEventListener('click', () => openPicker());
  latest.addEventListener('click', scrollToEnd);
  byId('viewport').addEventListener('scroll', () => { if (visible) latest.hidden = nearEnd(); }, { passive: true });
  document.addEventListener('visibilitychange', () => { beginPolling(); checkLogin(); });

  newChip?.addEventListener('click', newConversation);
  regenChip?.addEventListener('click', async () => {
    if (!selected || posting || view?.active) return;
    posting = true;
    feedback('正在重新生成回复…');
    render();
    try {
      await api(`${chatPath}/${selected}/regenerate`, {});
      feedback('');
      beginPolling(450);
    } catch (err) {
      feedback(localizeError(err, '重新生成失败。'), true);
    } finally {
      posting = false;
      render();
    }
  });
  exportChip?.addEventListener('click', () => openExportSheet(view));
  modelButton?.addEventListener('click', () => void openModelPicker());
  attachButton?.addEventListener('click', () => {
    const content = showSheet('添加');
    content.append(sheetAction('file', '选择文件', () => { closeSheet(); fileInput?.click(); }),
      sheetAction('folder-open', '引用电脑上的文件夹', () => { closeSheet(); void uploadSelectedFiles([{ pickPath: true }]); }),
      element('p', '引用路径只会发送文字。需要 ChatGPT 阅读文件内容时，请上传文件。', 'subtext'));
  });
  fileInput?.addEventListener('change', () => {
    if (fileInput.files?.length) void uploadSelectedFiles(fileInput.files);
    fileInput.value = '';
  });
  polishButton?.addEventListener('click', async () => {
    const raw = input.value;
    const current = version;
    if (!raw.trim() || posting) return;
    posting = true;
    feedback('正在整理文字…');
    render();
    try {
      const res = await api('/api/transcribe/polish', { text: raw });
      if (visible && version === current && input.value === raw && res?.text) {
        writeSpeechRange(input, res.text, 0, raw.length);
        speechTools.review(0, res.text.length, raw);
        drafts.set(selected, res.text);
        feedback('已整理文字。');
      }
    } catch (err) {
      feedback(localizeError(err, '整理文字失败。'), true);
    } finally {
      posting = false;
      render();
    }
  });

  // Paste image / drag-and-drop file upload on ChatGPT composer
  const handlePaste = event => {
    const items = [...(event.clipboardData?.items || [])];
    const files = items.filter(it => it.kind === 'file').map(it => it.getAsFile()).filter(Boolean);
    if (!files.length) return;
    event.preventDefault();
    void uploadSelectedFiles(files);
  };
  form.addEventListener('paste', handlePaste);
  installAttachmentDrop(form, () => visible && !input.disabled && !attachButton?.disabled, uploadSelectedFiles);

  input.addEventListener('input', () => {
    desktopDraft.edited = true;
    if (input.value) drafts.set(selected, input.value);
    else drafts.delete(selected);
    render();
  });
  input.addEventListener('keydown', event => {
    if ((input.value.trim() || currentAttachments().length) && !send.disabled && enterToSend(event)) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (send.disabled) return;
    voice.cancel();
    const id = selected;
    const token = version;
    const raw = input.value;
    const trimmed = raw.trim();
    const files = [...currentAttachments()];
    if (trimmed.length > input.maxLength) return feedback('消息过长，请分开发送。', true);
    if (files.length > maxAttachments) return feedback('每条消息最多 10 个附件。', true);
    const attachmentIds = files.map(f => f.id);
    const hasDraft = Boolean(trimmed || files.length);
    const stopping = Boolean(view?.active && !hasDraft);
    if (!stopping && workMode() && (view?.active || pendingQueue.get(id)?.length)) {
      return feedback('请等待 Work 任务结束后再确认发送，草稿已保留。', true);
    }
    if (!stopping && id && (view?.active || pendingQueue.get(id)?.length) && getSendBehavior() === 'queue') {
      const queue = pendingQueue.get(id) ?? [];
      queue.push({
        id: 'chatgpt-queue:' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        text: trimmed,
        files,
        timestamp: Date.now()
      });
      pendingQueue.set(id, queue);
      if (drafts.get(id) === raw) drafts.delete(id);
      pendingFiles.delete(id);
      renderAttachments();
      if (input.value === raw) input.value = '';
      signature = '';
      renderTranscript(id);
      render();
      if (visible) scrollToEnd();
      feedback('已加入排队，等待当前回复完成');
      return;
    }
    const snapshot = desktopDraft.snapshot;
    const draftToken = !stopping && snapshot?.token;
    if (draftToken && !desktopDraft.imported && snapshot.text !== raw &&
        !window.confirm('电脑上另有未发送的草稿。确认用当前输入框的内容替换并发送吗？')) return;
    posting = true;
    feedback(stopping ? '正在停止…' : id ? '正在发送…' : '正在新建对话并发送…');
    render();
    const beforeStop = pendingSpeech;
    try {
      if (stopping && id) {
        pendingQueue.get(id)?.forEach(releaseQueuedFiles);
        pendingQueue.delete(id);
        pendingSpeech = { stopped: true };
        await api(chatPath + '/' + id + '/stop', {});
      } else if (id) {
        const busy = Boolean(view?.active);
        await sendPayloadNow(id, trimmed, attachmentIds, { stopFirst: busy, refresh: busy, draftToken });
      } else {
        const targetToken = await confirmTarget(id, draftToken);
        const result = await api(chatPath, { text: trimmed, targetToken, ...(attachmentIds.length ? { attachments: attachmentIds } : {}) });
        if (token === version) {
          const confirmed = requestedMode;
          select(result.id);
          requestedMode = confirmed;
          expectReply(trimmed);
        }
      }
      if (!stopping) {
        if (drafts.get(id) === raw) drafts.delete(id);
        for (const f of files) if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
        pendingFiles.delete(id);
        renderAttachments();
      }
      if (token === version) {
        if (!stopping) desktopDraft = { checked: true };
        if (id && !stopping && input.value === raw) input.value = '';
        if (!stopping && visible) scrollToEnd();
        feedback('');
      }
      if (!id) void refresh(true);
    } catch (error) {
      if (stopping && token === version && pendingSpeech?.stopped) pendingSpeech = beforeStop;
      if (token === version && visible) {
        if (error.status === 403) setList({ state: 'locked', chats: [] });
        else if (error.status === 428) setList({ state: 'login', chats: [] });
        feedback(error.message, true);
      }
    } finally {
      posting = false;
      render();
      beginPolling();
    }
  });
  importButton.addEventListener('click', () => {
    if (!view?.messages.length) return;
    try { importIntoCodex(view); }
    catch (error) { feedback(error.message, true); }
  });

  return {
    get id() { return selected; },
    get client() { return client; },
    dialogClosed() {
      if (!visible || posting || uploadingFiles || switching) return;
      if (client && (modeError || !view?.ready)) {
        refreshChat = Boolean(selected);
        void chooseMode(client);
      }
      else if (selected) beginPolling();
      else void refresh(true);
    },
    selectClient,
    get switchingMode() { return switching?.mode; },
    get sending() { return posting || uploadingFiles > 0; },
    get windowDraft() { return !!(posting || uploadingFiles || input.value || pendingFiles.size || pendingQueue.size || drafts.size); },
    get updateBusy() {
      const unsaved = session => session.drafts.size || session.pendingFiles.size || session.pendingQueue.size;
      if (posting || uploadingFiles || switching || drainingQueue.size || view?.active || voice.busy || input.value ||
          unsaved({ drafts, pendingFiles, pendingQueue })) return true;
      for (const sessions of [clientSessions, ...hostDrafts.values()]) {
        for (const session of sessions.values()) if (unsaved(session)) return true;
      }
      return false;
    },
    get visibleResultAt() { return visible && view?.ready && !view.active && !chatFailure ? view.resultAt : 0; },
    async refreshCurrent(signal) {
      if (!visible) return;
      if (!selected || state !== 'ready') {
        await refresh(true, signal);
        if (listFailure || state !== 'ready') throw new Error('无法刷新 ChatGPT');
      } else {
        clearTimeout(timer);
        await read(signal);
      }
      return '已刷新';
    },
    locateReply(origin, reveal) {
      pendingReading = { origin, reveal };
      revealReading();
    },
    refreshVoice: render,
    cancelVoice: () => voice.cancel({ releaseMic: true }),
    resetHost(previous, next) {
      hostVersion++;
      removedChats.clear();
      switching = undefined;
      saveClient();
      if (previous) hostDrafts.set(previous, clientSessions);
      clientSessions = hostDrafts.get(next) || new Map();
      client = undefined;
      const saved = clientSessions.get(client);
      drafts = saved?.drafts || new Map();
      pendingFiles = saved?.pendingFiles || new Map();
      pendingQueue = saved?.pendingQueue || new Map();
      listRequest = undefined;
      returningToCodex = undefined;
      chats = [];
      state = 'checking';
      listFailure = '';
      desktopSource = false;
      supportsWork = false;
      homeTarget = undefined;
      desktopName = '';
      selectedModelName = '';
      select(undefined, { reopenDefault: true });
    },
    get importing() { return Boolean(importPanel?.isConnected && byId('sheet').open); },
    title,
    select,
    returnToCodex() {
      const host = hostVersion;
      returningToCodex ??= (async () => {
        await listRequest;
        if (host !== hostVersion) return;
        await api('/api/chatgpt/return-to-codex', {});
      })().finally(() => { if (host === hostVersion) returningToCodex = undefined; });
      return returningToCodex;
    },
    show(open, mode) {
      if (open && !visible && desktopSource && selected) {
        refreshChat = true;
        chatFailure = '';
        view = undefined;
      }
      if (!open && visible) {
        switching = undefined;
        voice.cancel({ releaseMic: true });
        feedback('');
      }
      if (!open) pendingReading = undefined;
      visible = open;
      panel.hidden = !open;
      if (open && mode) {
        void chooseMode(mode);
      } else if (open) {
        void Promise.resolve(returningToCodex).catch(() => {}).then(async () => {
          if (visible) await refresh();
          beginPolling();
        });
      } else {
        readAttempt++;
        clearTimeout(timer);
        clearTimeout(loginTimer);
      }
      renderAttachments();
      render();
    },
    mountSidebar(container) { mount(container, { sidebar: true }); },
    openPicker
  };
}
