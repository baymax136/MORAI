import { focusMicrophone, voiceConstraints } from './voice-focus.js';
import { dismissibleError, localizeError, microphonePermissionMessage } from './error-text.js';
import { icon, iconButton } from './icons.js';
import { copyText, element } from './message.js';
import { bindInlineTranslation, getSearchableText, subscribeTranslation } from './translator.js';
import { createTranscript } from './turns.js';
import { chatgptId, chatgptIdFromUrl, chatgptOrigin } from './chatgpt-page.js';
import { installPhoneLogin, phoneLoginAvailable } from './chatgpt-login.js';
import { attachmentType, imageFilename, imageFormat, maxAttachments } from './attachment-types.js';
import { defaultConversationId } from './conversation-selection.js';
import { insertTranscript } from './voice.js';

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
  useDictation = () => false,
  getVoiceFocus = () => 'standard',
  api,
  request,
  showSheet,
  openFollowUps,
  closeSheet,
  buildModeSwitch,
  openSettings,
  enterToSend,
  onSelection,
  lastChatId,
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
  onHandoff,
  onRename,
  onConversationHandoff,
  getSendBehavior = () => 'queue'
}) {
  const panel = byId('chatgpt-transcript');
  const dock = byId('chatgpt-dock');
  const input = byId('chatgpt-input');
  const send = byId('chatgpt-send');
  const form = byId('chatgpt-composer');
  const importButton = byId('chatgpt-import');
  const importLabelEl = byId('chatgpt-import-label');
  const attachButton = byId('chatgpt-attach');
  const fileInput = byId('chatgpt-files');
  const attachmentsBox = byId('chatgpt-attachments');
  const modelButton = byId('chatgpt-model');
  const modelLabel = byId('chatgpt-model-label');
  const voiceButton = byId('chatgpt-voice');
  const voiceLabel = byId('chatgpt-voice-label');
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
  let hostVersion = 0;
  let pendingQueue = new Map(); // chatId -> [{ id, text, attachmentIds, timestamp }]
  const drainingQueue = new Set();
  const transcript = createTranscript(byId('chatgpt-messages'), undefined, tts, item => promoteQueued(selected, item?.id), onHandoff);
  const latest = byId('chatgpt-latest');

  let drafts = new Map();
  let pendingFiles = new Map(); // chatId(or undefined) -> [{ id, name, kind, previewUrl }]
  const lists = new Set();
  let visible = false;
  let selected, pendingReading;
  let chooseDefault = true;
  let version = 0;
  let view;
  let chats = [];
  let state = 'checking';
  let desktopSource = false;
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
  let prevActive = false;
  let lastSpokenId = '';
  let selectedModelName = '';

  // Simple voice recorder for ChatGPT composer
  let recorder = null;
  let recordStream = null;
  let recordCapture;
  let requestingMicrophone = false;
  let recordChunks = [];
  let recording = false;
  let transcribingVoice = false;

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

  function render() {
    const ready = state === 'ready';
    const busy = Boolean(view?.active);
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
    if (newWelcomeBtn) newWelcomeBtn.hidden = !ready || !selected || Boolean(chatFailure);
    choose.hidden = !ready || Boolean(selected && !chatFailure);
    dock.hidden = !visible || !canWrite;
    input.disabled = !canWrite;
    if (attachButton) attachButton.disabled = !canWrite || posting || uploadingFiles > 0;
    const hasDraft = Boolean(input.value.trim() || hasFiles);
    const showStop = busy && !hasDraft;
    send.disabled = !canWrite || posting || uploadingFiles > 0 || (!busy && !hasDraft);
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
    if (regenChip) regenChip.hidden = !selected || busy || !view?.canRegenerate;
    if (exportChip) exportChip.hidden = !view?.messages?.length;

    if (modelButton && modelLabel) {
      const showModel = ready && !desktopSource;
      modelButton.hidden = !showModel;
      modelLabel.textContent = view?.model || selectedModelName || '模型';
    }

    const caps = getMachineCapabilities?.() || {};
    if (voiceButton) {
      const voiceSupported = useDictation() || Boolean(navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined' && caps.serverTranscription);
      voiceButton.hidden = !voiceSupported;
      voiceButton.disabled = !canWrite || transcribingVoice;
      voiceButton.setAttribute('aria-pressed', String(recording));
      voiceButton.dataset.recording = String(recording);
      if (voiceLabel) voiceLabel.textContent = transcribingVoice ? '转写中…' : recording ? '结束' : '说话';
    }
    if (polishButton) {
      polishButton.hidden = !caps.speechPolish || !input.value.trim();
      polishButton.disabled = !canWrite || posting;
    }

    bindInlineTranslation(byId('chatgpt-title'), title(), 'titles', 'title');
    input.style.height = '0px';
    input.style.height = input.scrollHeight + 'px';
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
    if (next.source) desktopSource = next.source === 'desktop';
    listFailure = error || next.error || '';
    chats = next.chats;
    if (['locked', 'login', 'setup', 'disconnected'].includes(state)) {
      view = undefined;
      signature = undefined;
      transcript.clear();
    }
    if (state === 'ready' && visible && chooseDefault) {
      const id = defaultConversationId(chats, next.desktopThreadId, lastChatId());
      if (id) {
        select(id);
        return;
      }
    }
    renderLists();
    render();
  }

  function beginPolling(wait = 0) {
    clearTimeout(timer);
    const background = document.hidden && tts?.canSpeakInBackground?.();
    if (visible && (!document.hidden || background) && state === 'ready' && selected) {
      timer = setTimeout(read, background ? Math.max(wait, 2000) : wait);
    }
  }

  function checkLogin() {
    clearTimeout(loginTimer);
    if (visible && !document.hidden && ['login', 'waiting'].includes(state)) {
      loginTimer = setTimeout(() => void refresh(), 2600);
    }
  }

  async function refresh(reload = false) {
    if (listRequest) return listRequest;
    const host = hostVersion;
    listRequest = (async () => {
      try {
        renderLists();
        const previous = state;
        const next = await api(chatPath + (reload ? '?refresh=1' : ''));
        if (host !== hostVersion) return;
        setList({ source: 'browser', ...next });
        if (state === 'ready' && (previous !== 'ready' || reload)) beginPolling();
      } catch (error) {
        if (host === hostVersion) setList({ state: error.status === 403 ? 'locked' : 'error', chats: [] }, error.message);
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
        canPromote: true
      });
    }
    transcript.update(id, rows.turns, rows.items);
  }

  async function sendPayloadNow(id, text, attachmentIds, { stopFirst = false } = {}) {
    const host = hostVersion;
    if (stopFirst) {
      await api(chatPath + '/' + id + '/stop', {}).catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 450));
      if (host !== hostVersion) throw new Error('电脑已切换，未继续发送。');
    }
    const payload = { text, ...(attachmentIds?.length ? { attachments: attachmentIds } : {}) };
    await api(chatPath + '/' + id + '/send', payload);
    refreshChat = true;
    beginPolling();
  }

  async function drainQueued(id) {
    if (!id || drainingQueue.has(id) || view?.active) return;
    const queue = pendingQueue.get(id);
    if (!queue?.length) return;
    drainingQueue.add(id);
    const entry = queue.shift();
    if (!queue.length) pendingQueue.delete(id);
    renderTranscript(id);
    try {
      await sendPayloadNow(id, entry.text, entry.attachmentIds);
    } catch (error) {
      if (id === selected && visible) feedback(error.message, true);
    } finally {
      drainingQueue.delete(id);
    }
  }

  async function promoteQueued(id, itemId) {
    if (!id) return;
    const queue = pendingQueue.get(id);
    if (!queue?.length) return;
    const idx = itemId ? queue.findIndex(entry => entry.id === itemId) : 0;
    const [entry] = queue.splice(idx >= 0 ? idx : 0, 1);
    if (!queue.length) pendingQueue.delete(id);
    renderTranscript(id);
    feedback('正在发送…');
    try {
      await sendPayloadNow(id, entry.text, entry.attachmentIds, { stopFirst: Boolean(view?.active) });
      feedback('');
    } catch (error) {
      feedback(error.message, true);
      throw error;
    }
  }

  async function read() {
    const id = selected;
    const token = version;
    const attempt = ++readAttempt;
    const stillSelected = () => visible && id === selected && token === version && attempt === readAttempt;
    if (!id || !stillSelected()) return;
    let wait = 2700;
    const reload = refreshChat;
    refreshChat = false;
    try {
      const next = await api(chatPath + '/' + id + (reload ? '?refresh=1' : ''));
      if (!stillSelected()) return;
      const follow = nearEnd();
      chatFailure = '';
      if (next.ready && !view?.ready) rememberChat(id);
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
      // Notify floating pet & TTS auto-speak on turn state transitions
      const nowActive = Boolean(next.active);
      onStateChange?.({
        active: nowActive,
        approvals: [],
        questions: [],
        turns: [{ id: 'chatgpt-last', status: nowActive ? 'inProgress' : 'completed' }]
      });
      if (prevActive && !nowActive && tts?.isAutoSpeak?.()) {
        const lastAssistant = [...(next.messages || [])].reverse().find(m => m.role === 'assistant' && m.text);
        if (lastAssistant && id + '/' + lastAssistant.id !== lastSpokenId) {
          lastSpokenId = id + '/' + lastAssistant.id;
          tts.speak?.(lastAssistant.id, lastAssistant.text);
        }
      }
      prevActive = nowActive;
      render();
      if (pendingReading) revealReading();
      else if (follow) scrollToEnd();
      wait = next.active || !next.ready ? 650 : 2700;
    } catch (error) {
      if (!stillSelected()) return;
      if (desktopSource && error.status === 429 && reload) {
        refreshChat = true;
        wait = 800;
      } else if (error.status === 403) setList({ state: 'locked', chats: [] });
      else if (error.status === 428) {
        setList({ state: 'login', chats: [] });
        checkLogin();
      } else {
        chatFailure = error.message;
        view = undefined;
        signature = undefined;
        transcript.clear();
        render();
        if (error.status === 404) return;
        if (error.status === 503) void refresh();
        wait = 4200;
      }
    }
    if (stillSelected()) beginPolling(wait);
  }

  function select(id, { reopenDefault = false } = {}) {
    pendingReading = undefined;
    selected = typeof id === 'string' && chatgptId.test(id) ? id.toLowerCase() : undefined;
    chooseDefault = reopenDefault || Boolean(id && !selected);
    version++;
    refreshChat = Boolean(selected);
    chatFailure = '';
    view = undefined;
    signature = undefined;
    prevActive = false;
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

  async function uploadSelectedFiles(fileList) {
    const host = hostVersion;
    const incoming = [...(fileList || [])].filter(Boolean);
    if (!incoming.length) return;
    const current = currentAttachments();
    if (current.length + incoming.length > maxAttachments) {
      feedback(`单条消息最多添加 ${maxAttachments} 个附件。`, true);
      return;
    }
    const targetChat = selected;
    uploadingFiles++;
    feedback('正在上传附件…');
    render();
    try {
      const next = [...(pendingFiles.get(targetChat) ?? [])];
      for (const file of incoming) {
        let uploadName = file.name || '';
        let type = attachmentType(uploadName);
        if (!type && (!file.type || file.type.startsWith('image/'))) {
          const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
          const detected = imageFormat(head);
          if (detected) {
            uploadName = imageFilename(uploadName || '截图', detected);
            type = attachmentType(uploadName);
          }
        }
        if (!type) {
          feedback(`暂不支持「${file.name || '该文件'}」的文件格式。`, true);
          continue;
        }
        if (file.size > type.maxBytes) {
          feedback(`「${uploadName}」超出大小限制。`, true);
          continue;
        }
        const uploader = request || ((url, opts) => fetch(url, opts).then(async r => {
          const data = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(data.error || '上传失败');
          return data;
        }));
        if (host !== hostVersion) return;
        const res = await uploader('/api/chatgpt/upload', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-MORAI-Filename': encodeURIComponent(uploadName)
          },
          body: file
        });
        const previewUrl = type.kind === 'image' ? URL.createObjectURL(file) : '';
        next.push({ id: res.id, name: uploadName, kind: type.kind, previewUrl });
      }
      if (next.length) pendingFiles.set(targetChat, next);
      if (targetChat === selected) renderAttachments();
      feedback('');
    } catch (error) {
      feedback(localizeError(error, '上传附件失败，请重试。'), true);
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
      addBtn('sparkles', '生成分享长图', () => {
        onShareCard({
          title: targetView.title || title(),
          agentLabel: 'ChatGPT',
          model: targetView.model || selectedModelName || 'ChatGPT',
          rows
        });
      });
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
    const content = showSheet(chat.title || '对话选项');
    const list = element('div', '', 'sheet-actions');
    const status = element('p', '', 'subtext');
    const addBtn = (glyph, label, fn, danger = false) => {
      const b = action(label, fn, 'sheet-action');
      b.prepend(icon(glyph));
      if (danger) b.style.color = 'var(--danger)';
      list.append(b);
    };

    if (onRename) {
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

    addBtn('copy', '复制对话链接', async () => {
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

    addBtn('close', '删除对话', async () => {
      if (!window.confirm(`确定删除 ChatGPT 对话「${chat.title}」吗？此操作不可撤销。`)) return;
      status.textContent = '正在删除…';
      try {
        await api(`${chatPath}/${chat.id}/delete`, {});
        closeSheet();
        await listRequest;
        if (selected === chat.id) select(undefined, { reopenDefault: true });
        await refresh(true);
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
      select();
      input.focus();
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
        if (!sidebar) closeSheet();
        select(id);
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
      const matches = chats.filter(chat => !filter || getSearchableText(chat.title, 'title').toLowerCase().includes(filter));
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
    const parent = showSheet(onImport ? '引入 ChatGPT 对话' : 'ChatGPT 对话');
    const content = onImport ? element('div') : parent;
    if (onImport) parent.append(content);
    importPanel = onImport ? content : undefined;
    if (onImport) content.append(element('p', '选中的对话文字会作为 Markdown 附件加入当前会话草稿。', 'subtext'));
    mount(content, { importing: Boolean(onImport), onImport });
    void refresh();
  }

  async function toggleVoice() {
    const host = hostVersion;
    if (transcribingVoice || requestingMicrophone) return;
    if (recording && !recorder) return window.__moraiAndroid.stopDictation(false);
    if (recording && recorder) {
      recording = false;
      recorder.stop();
      render();
      return;
    }
    try {
      tts?.stop?.();
      if (useDictation()) {
        const current = version;
        recording = true;
        render();
        try {
          const text = await window.__moraiAndroid.dictate();
          if (visible && version === current && recording) insertTranscript(input, text);
        } finally {
          recording = false;
          render();
        }
        return;
      }
      const focus = getVoiceFocus();
      requestingMicrophone = true;
      recordStream = await navigator.mediaDevices.getUserMedia(voiceConstraints(focus));
      recordCapture = await focusMicrophone(recordStream, focus);
      if (host !== hostVersion || !visible) {
        recordCapture.dispose();
        recordStream.getTracks().forEach(track => track.stop());
        recordStream = recordCapture = null;
        return;
      }
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4' : '';
      recordChunks = [];
      recorder = mime ? new MediaRecorder(recordCapture.stream, { mimeType: mime }) : new MediaRecorder(recordCapture.stream);
      recorder.ondataavailable = e => { if (e.data?.size) recordChunks.push(e.data); };
      recorder.onstop = async () => {
        recordCapture?.dispose();
        recordCapture = null;
        recordStream?.getTracks().forEach(t => t.stop());
        recordStream = null;
        const blob = new Blob(recordChunks, { type: recorder?.mimeType || 'audio/webm' });
        recorder = null;
        if (host !== hostVersion || blob.size < 200) { render(); return; }
        transcribingVoice = true;
        feedback('正在识别语音…');
        render();
        try {
          const fmt = (blob.type || 'audio/webm').split(';', 1)[0].trim().toLowerCase() || 'audio/webm';
          const res = await fetch('/api/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream', 'X-MORAI-Audio-Format': fmt },
            body: blob
          }).then(async r => {
            const data = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(data.error || '语音转写失败');
            return data;
          });
          if (host !== hostVersion) return;
          if (res?.text) {
            const sep = input.value && !/\s$/.test(input.value) ? ' ' : '';
            input.value = (input.value + sep + res.text).slice(0, 6000);
            drafts.set(selected, input.value);
            input.focus();
            feedback('');
          } else {
            feedback('未识别到语音内容。');
          }
        } catch (err) {
          feedback(localizeError(err, '语音转写失败。'), true);
        } finally {
          transcribingVoice = false;
          render();
        }
      };
      recording = true;
      recorder.start();
      feedback('正在录音，再点一次结束…');
      render();
    } catch (err) {
      recording = false;
      recordCapture?.dispose();
      recordCapture = null;
      recordStream?.getTracks().forEach(track => track.stop());
      recordStream = null;
      feedback(err.name === 'NotAllowedError' ? microphonePermissionMessage() : localizeError(err, '无法访问麦克风，请检查权限。'), true);
      render();
    } finally { requestingMicrophone = false; }
  }

  connect.addEventListener('click', () => void openBrowser(connect));
  phoneLogin.addEventListener('click', openPhoneLogin);
  retry.addEventListener('click', () => { chatFailure = ''; refreshChat = Boolean(selected); void refresh(true); });
  authorize.addEventListener('click', openSettings);
  newWelcomeBtn?.addEventListener('click', () => { select(); input.focus(); });
  choose.addEventListener('click', () => openPicker());
  byId('chatgpt-trigger').addEventListener('click', () => openPicker());
  latest.addEventListener('click', scrollToEnd);
  byId('viewport').addEventListener('scroll', () => { if (visible) latest.hidden = nearEnd(); }, { passive: true });
  document.addEventListener('visibilitychange', () => { beginPolling(); checkLogin(); });

  newChip?.addEventListener('click', () => {
    select();
    input.focus();
  });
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
  attachButton?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', () => {
    if (fileInput.files?.length) void uploadSelectedFiles(fileInput.files);
    fileInput.value = '';
  });
  voiceButton?.addEventListener('click', () => void toggleVoice());
  polishButton?.addEventListener('click', async () => {
    const raw = input.value.trim();
    if (!raw || posting) return;
    posting = true;
    feedback('正在整理文字…');
    render();
    try {
      const res = await api('/api/transcribe/polish', { text: raw });
      if (res?.text) {
        input.value = res.text;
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
  form.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types?.includes('Files') || input.disabled) return;
    event.preventDefault();
    form.dataset.dropActive = 'true';
  });
  form.addEventListener('dragleave', () => { delete form.dataset.dropActive; });
  form.addEventListener('drop', event => {
    delete form.dataset.dropActive;
    const files = [...(event.dataTransfer?.files || [])];
    if (!files.length) return;
    event.preventDefault();
    void uploadSelectedFiles(files);
  });

  input.addEventListener('input', () => {
    drafts.set(selected, input.value);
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
    const id = selected;
    const token = version;
    const raw = input.value;
    const trimmed = raw.trim();
    const files = [...currentAttachments()];
    const attachmentIds = files.map(f => f.id);
    const hasDraft = Boolean(trimmed || files.length);
    const stopping = Boolean(view?.active && !hasDraft);
    if (!stopping && id && (view?.active || pendingQueue.get(id)?.length) && getSendBehavior() === 'queue') {
      const queue = pendingQueue.get(id) ?? [];
      queue.push({
        id: 'chatgpt-queue:' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        text: trimmed,
        attachmentIds,
        timestamp: Date.now()
      });
      pendingQueue.set(id, queue);
      if (drafts.get(id) === raw) drafts.delete(id);
      for (const f of files) if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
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
    const path = id ? chatPath + '/' + id + (stopping ? '/stop' : '/send') : chatPath;
    posting = true;
    feedback(stopping ? '正在停止…' : id ? '正在发送…' : '正在新建对话并发送…');
    render();
    try {
      if (stopping && id) pendingQueue.delete(id);
      if (!stopping && id && view?.active) {
        await sendPayloadNow(id, trimmed, attachmentIds, { stopFirst: true });
      } else {
        const payload = stopping ? {} : { text: trimmed, ...(attachmentIds.length ? { attachments: attachmentIds } : {}) };
        const result = await api(path, payload);
        if (!stopping && !id && token === version) select(result.id);
      }
      if (!stopping) {
        if (drafts.get(id) === raw) drafts.delete(id);
        for (const f of files) if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
        pendingFiles.delete(id);
        renderAttachments();
      }
      if (token === version) {
        if (id && !stopping && input.value === raw) input.value = '';
        if (!stopping && visible) scrollToEnd();
        feedback('');
      }
      if (!id) void refresh(true);
    } catch (error) {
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
    locateReply(origin, reveal) {
      pendingReading = { origin, reveal };
      revealReading();
    },
    refreshVoice: render,
    resetHost(previous, next) {
      hostVersion++;
      if (previous) hostDrafts.set(previous, { drafts, pendingFiles, pendingQueue });
      const saved = hostDrafts.get(next);
      drafts = saved?.drafts || new Map();
      pendingFiles = saved?.pendingFiles || new Map();
      pendingQueue = saved?.pendingQueue || new Map();
      listRequest = undefined;
      returningToCodex = undefined;
      lastSpokenId = '';
      chats = [];
      state = 'checking';
      listFailure = '';
      desktopSource = false;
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
    show(open) {
      if (open && !visible && desktopSource && selected) {
        refreshChat = true;
        chatFailure = '';
        view = undefined;
      }
      if (!open && visible) {
        if (recording && !recorder) {
          recording = false;
          void window.__moraiAndroid.stopDictation(true);
        }
        feedback('');
        if (recording && recorder) { recording = false; try { recorder.stop(); } catch {} }
      }
      if (!open) pendingReading = undefined;
      visible = open;
      panel.hidden = !open;
      if (open) {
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
