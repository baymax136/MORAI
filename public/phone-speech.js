import { liteCorrect } from './speech-lite.js';
import { hostLabel, phoneBundle, buildTierButtons } from './speech-strategy.js?v=voice-bundle-2';
import { openVoiceStream } from './voice-stream.js';
import { conflictingPort, numberProbePlan, reviewNumbers } from './speech-numbers.js';
import { adjacentRepair, consensusPhrases, resumedClause, spellingRestart } from './speech-consensus.js';
import { arbitrateSpeech, needsHostContext, retrySeries } from './speech-arbitration.js';
import { consistentIntent, contextualDraft } from './speech-intent.js';
import { confirmedSpeechTerms } from './speech-tools.js';
import { recoveryPlan, recoverPhoneEnding } from './speech-recovery.js';
import { repairPauseText, applyFallbackPunctuation, checkTranscriptRevision, polishTranscript, shouldStartNewParagraph, formatPhoneParagraphs } from './speech-format.js';
import { normalizeSpokenNumbers, revisionGuard } from './speech-text.js';

const providerNames = { aliyun: '阿里云', doubao: '豆包', tencent: '腾讯混元' };
export const phoneModels = { 'morai-lite': 'MORAI Lite', xasr160: 'X-ASR 160 ms', xasr480: 'X-ASR 480 ms', zipformer: 'Zipformer', paraformer: 'Paraformer' };

// Android's system recognizer returns one result per utterance. Keep a
// single editable draft across restarts, including silent timeouts.
export async function dictateOnDevice(android, session, format, preview) {
  const { signal } = session.controller;
  const originals = [];
  let text = '';
  while (!session.stopping && !signal.aborted) {
    const start = performance.now();
    let raw, listening = true;
    try {
      raw = await android.dictate({
        hotwords: session.terms?.words || [],
        partial: session.deliveryMode === 'whole' ? undefined : value => {
          if (listening && !signal.aborted && !session.manualEdited) preview(text + value);
        }
      });
    } catch (error) {
      if (signal.aborted) break;
      // Older Android bridges report NO_MATCH and SPEECH_TIMEOUT as text.
      if (!['没有听清，请再说一次。', '未识别到语音。', '本机听写超时，请重试。'].includes(error.message)) throw error;
    } finally {
      listening = false;
    }
    if (signal.aborted) break;
    if (raw?.trim()) {
      originals.push(raw);
      const part = polishTranscript(repairPauseText(raw, format), format) || raw;
      text += format?.autoPunctuation === false ? part : applyFallbackPunctuation(part);
    }
    if (session.deliveryMode !== 'whole' && !session.manualEdited) preview(text);
    // Bound retries if the system service returns immediately.
    if (!session.stopping && performance.now() - start < 200) await new Promise(resolve => setTimeout(resolve, 200));
  }
  return { text, original: originals.join('\n') };
}

export function choosePhoneModel(status, choice, mode) {
  const installed = id => status.models.some(pack => pack.id === id && pack.installed);
  const preferred = status.limited || mode === 'fast' ? ['xasr160', 'xasr480', 'zipformer', 'paraformer']
    : ['xasr480', 'xasr160', 'paraformer', 'zipformer'];
  return (choice === 'auto' ? preferred : [choice]).find(installed);
}

export function installPhoneSpeech({ android, preference, savePreference, getMachine, canStream, phoneStream = () => false, cloudProvider = () => '', useVoice3 = () => false, readRoute, cancel, changed }) {
  if (!android?.listenLocal) return;
  // Revoke the old recording opt-in independently of normal live review.
  try { localStorage.removeItem('morai:phone-speech-test:auto:v1'); } catch { /* Storage unavailable. */ }
  const byId = id => document.getElementById('phone-speech' + (id ? '-' + id : ''));
  const mode = byId('mode'), model = byId('model'), list = byId('list'), progress = byId('progress');
  const remember = byId('remember');
  const grantKey = 'morai:phone-review-grant:v1';
  // Private to this installation. Never sync a grant through UI preferences.
  // Bind it to the actual paired public key and transport, never to a label.
  function identity(host) {
    const profile = window.__moraiRelay?.getActiveProfile?.();
    return host && profile?.hostId === host && profile.hostPublicKey ?
      JSON.stringify([host, profile.hostPublicKey]) : '';
  }
  function storedGrant() {
    try { return localStorage.getItem(grantKey) || ''; } catch { return ''; }
  }
  let rememberFor = '';
  function renderGrant() {
    if (!remember) return;
    const id = identity(getMachine());
    const paired = mode.value === 'paired' && model.value !== 'morai-lite';
    byId('remember-option').hidden = !paired || !id;
    remember.checked = Boolean(id && paired && (rememberFor === id ||
      storedGrant() === JSON.stringify([id, !!status?.livePcm && !!phoneStream()])));
  }
  if (remember) remember.onchange = () => {
    grantedHost = null;
    rememberFor = remember.checked ? identity(getMachine()) : '';
    if (!remember.checked) {
      try { localStorage.removeItem(grantKey); } catch { /* Storage is unavailable. */ }
      notice('已撤销本机保存的电脑复核授权。');
    } else notice('下次录音时确认授权后生效。');
  };
  window.addEventListener('morai:relay-status', renderGrant);
  window.addEventListener('storage', event => {
    if (event.key !== grantKey && event.key != null) return;
    grantedHost = null;
    rememberFor = '';
    renderGrant();
  });
  const speaker = byId('speaker'), filter = byId('filter');
  const speakerModel = state => state?.models.find(pack => pack.id === 'speaker');
  if (speaker) speaker.checked = preference('phone-speaker-check', 'false') === 'true';
  if (filter) filter.checked = speaker?.checked && preference('phone-speaker-filter', 'false') === 'true';
  const legacy = preference('device-dictation') === 'true' ? 'system' : 'host';
  mode.value = preference('phone-speech-mode', legacy);
  if (!mode.value || mode.value === 'server') mode.value = 'host';
  model.value = preference('phone-speech-model', 'auto');
  if (!model.value) model.value = 'auto';
  let status, grantedHost, polling, installing;
  const notice = text => { byId('status').textContent = text; };
  const size = bytes => (bytes / 1e6).toFixed(bytes < 1e6 ? 1 : 0) + ' MB';
  const needsEngine = data => data?.engine && !data.engine.installed;
  let selecting = false, changing = false;
  const routes = [...document.querySelectorAll('#phone-routes [data-route]')];
  const localPlans = document.getElementById('phone-local-plans');
  const retry = byId('retry'), stop = byId('cancel');
  let showPlans = ['fast', 'balanced'].includes(mode.value);
  const tiers = buildTierButtons(document.getElementById('phone-presets'), selectBundle);
  const summary = plan => !plan.supported ? '此版本不支持' :
    plan.downloads.length ? '下载 ' + size(plan.bytes) : '已就绪';
  for (const button of routes) button.onclick = async () => {
    if (selecting || changing || installing) return;
    const route = button.dataset.route;
    retry.hidden = true;
    showPlans = route === 'local';
    if (route === 'host') {
      mode.value = 'host';
      await mode.onchange();
    } else if (route === 'paired') await selectBundle('paired');
    else describe();
  };
  async function selectBundle(id) {
    if (selecting || changing || installing || !status || status.busy) return;
    const plan = phoneBundle(id, status);
    if (!plan.supported) return;
    if (retry) retry.hidden = true;
    selecting = true;
    mode.disabled = model.disabled = true;
    describe();
    try {
      if (!status.microphoneGranted && !await android.allowDictation().catch(() => false)) {
        notice('请允许麦克风权限后再切换。');
        return;
      }
      installing = { cancelled: false };
      for (const [index, part] of plan.downloads.entries()) {
        installing.part = part;
        installing.prefix = '手机 · ' + (index + 1) + '/' + plan.downloads.length + ' · ';
        notice(installing.prefix + '正在下载 ' + part.title + '…');
        if (stop) stop.hidden = false;
        clearTimeout(polling);
        polling = setTimeout(() => refresh().catch(e => notice(e.message)), 200);
        await android.manageSpeechModel('install', part.id);
        if (installing.cancelled) throw Error('下载已取消。');
        await refresh();
        if (installing.cancelled) throw Error('下载已取消。');
      }
      const checked = phoneBundle(id, status);
      if (!checked.supported || checked.downloads.length || plan.model !== checked.model)
        throw Error('组件尚未通过校验。');
      cancel();
      grantedHost = null;
      rememberFor = '';
      model.value = plan.model;
      mode.value = plan.mode;
      savePreference('phone-speech-model', plan.model);
      savePreference('phone-speech-mode', plan.mode);
      showPlans = id !== 'paired';
      notice('已启用' + (showPlans ? '手机离线识别' : '手机初稿，复核前仍需授权') + ' · ' + plan.label);
    } catch (error) {
      await refresh().catch(() => {});
      notice(error.message + ' 原方案未更改。');
      if (retry) {
        retry.hidden = false;
        retry.onclick = () => selectBundle(id);
      }
    } finally {
      clearTimeout(polling);
      installing = null;
      if (stop) stop.hidden = true;
      progress.hidden = true;
      mode.disabled = model.disabled = false;
      selecting = false;
      describe();
      warm();
      changed();
    }
  }
  if (stop) stop.onclick = () => {
    if (installing?.part) void manage('cancel', installing.part);
  };
  const hints = {
    host: '沿用配对电脑的识别、隐私和精修设置。',
    system: '使用手机系统离线语音服务。停顿后整理上一句并继续听写。',
    fast: '录音留在手机。实时显示文字，停顿时整理标点和用词。',
    balanced: '录音留在手机。停顿时用 SenseVoice 核对上一句，省电或发热时只做实时识别。',
    paired: '授权后边说边传给配对电脑做本地复核，断网时保留手机结果。旧版按整句传输。',
    enhanced: '需先在电脑的「预览精修方式」启用云服务。经单独授权，配对电脑会将语音实时转发到该服务，可能产生费用。'
  };
  function describe(route = readRoute?.()) {
    renderGrant();
    const hostOption = mode.querySelector('[value="host"]');
    const voice3 = route ? route.engine === 'voice3' : useVoice3();
    if (hostOption) hostOption.textContent = voice3 ? '配对电脑 · MORAI Voice 3.0' : '配对电脑 · ' + hostLabel(route);
    if (localPlans) localPlans.hidden = !showPlans;
    for (const button of routes) {
      const location = button.dataset.route;
      const active = ['fast','balanced','system'].includes(mode.value) ? 'local' : mode.value;
      button.setAttribute('aria-pressed', String(location === active));
      button.disabled = selecting || changing || Boolean(installing);
      if (location === 'paired') {
        const plan = phoneBundle('paired', status);
        button.disabled ||= !plan.supported || !!status?.busy;
        button.querySelector('span').textContent = '手机出字，授权后电脑本地复核 · ' + plan.label + ' · ' + summary(plan);
      }
      if (location === 'host') button.querySelector('span').textContent =
        '录音发到电脑 · ' + hostLabel(route) + ' · 手机免下载';
      if (location === 'local') button.setAttribute('aria-expanded', String(showPlans));
    }
    if (tiers.length) {
      for (const { id, button, detail } of tiers) {
        const plan = phoneBundle(id, status);
        detail.textContent = plan.label + ' · ' + summary(plan);
        button.disabled = selecting || changing || Boolean(installing || status?.busy) || !plan.supported;
        button.setAttribute('aria-pressed', String(plan.mode === mode.value && plan.model === model.value && !plan.downloads.length));
      }
    }
    const selected = status && choosePhoneModel(status, model.value, mode.value);
    const local = !['host', 'system'].includes(mode.value);
    const lite = model.value === 'morai-lite' && local;
    const modelRow = model.closest('label');
    if (modelRow) modelRow.hidden = !local;
    if (speaker) {
      const pack = speakerModel(status);
      byId('speaker-option').hidden = !local || !pack || lite;
      speaker.disabled = !pack?.installed;
      if (filter) {
        byId('filter-option').hidden = !status?.speakerFilter || lite;
        filter.disabled = !speaker.checked || speaker.disabled || !status?.speakerFilter;
      }
    }
    let note = lite ? '仅在本机识别和纠错。使用规则标点，停用云端、配对复核、录音留样和声纹模型。请核对英文及数字。' : hints[mode.value];
    if (mode.value === 'host' && voice3) note = '配对电脑用 Qwen3-ASR 1.7B 出初稿，用 Qwen3.5 9B 整理。手机无需下载模型。联网查词限制见语音中心。';
    if (mode.value === 'host' && route?.engine === 'cloud') note = '录音经配对电脑发送至已配置的云端语音服务。';
    if (mode.value === 'host' && route?.engine === 'unavailable') note = '电脑选定的语音引擎不可用，请更换方案或使用仅手机识别。';
    if (mode.value === 'paired' && !phoneStream()) note += ' 当前电脑未准备好本地流式复核，将保留手机结果。';
    if (!lite && mode.value === 'enhanced' && (!status?.livePcm || !phoneStream() || !cloudProvider())) {
      note += ' 当前云端复核不可用，将仅在手机识别。';
    }
    if (local && status) {
      if (status.engine?.supported === false) note = '本机暂不支持该引擎，请使用配对电脑识别或系统听写。';
      else if (needsEngine(status)) note += selected ? ' 请下载离线语音引擎，已安装的模型可以继续使用。'
        : ' 请在下方下载离线语音引擎和一个流式模型。';
      else if (!selected) note += lite ? ' 请在管理引擎和模型中导入配套 ZIP 文件。' : ' 请先下载所选流式模型。';
      else {
        note += ' 当前使用 ' + phoneModels[selected] + '。';
        if (!lite && mode.value === 'balanced' && !status.models.some(m => m.id === 'sensevoice' && m.installed))
          note += ' 未安装 SenseVoice，暂用实时识别。';
        if (status.limited) note += ' 当前按低功耗运行。';
      }
    }
    byId('hint').textContent = note;
  }
  let lastWarm = -Infinity, warmTimer;
  function warm() {
    clearTimeout(warmTimer);
    warmTimer = undefined;
    if (!android.warmSpeechModel || !status || status.busy || installing || document.hidden) return;
    const local = !['host', 'system'].includes(mode.value) && !needsEngine(status) && !status.limited;
    const id = local && choosePhoneModel(status, model.value, mode.value);
    lastWarm = performance.now();
    // Empty id drops the old model. No microphone, terms or audio are involved.
    void android.warmSpeechModel(id || '').catch(() => {});
  }
  let resumeTimer;
  function resume() {
    clearTimeout(resumeTimer);
    clearTimeout(warmTimer);
    warmTimer = undefined;
    if (!document.hidden && android.warmSpeechModel) {
      resumeTimer = setTimeout(() => { if (!document.hidden) void refresh().catch(() => {}); }, 100);
    }
  }
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('morai:foreground', resume);
  // The native cache expires after five foreground minutes. A tap can fire
  // both pointerdown and focus; let the keyboard open before renewing once.
  function renewModel(event) {
    if (performance.now() - lastWarm < 240000 || !['fast', 'paired', 'enhanced', 'balanced'].includes(mode.value)) return;
    if (event.target.id === 'input' || event.target.id === 'chatgpt-input') {
      warmTimer ??= setTimeout(warm, 450);
    } else warm();
  }
  for (const id of ['input', 'chatgpt-input']) document.getElementById(id)?.addEventListener('focus', renewModel);
  document.addEventListener('pointerdown', renewModel, { passive: true });
  async function refresh() {
    const data = await android.speechModels();
    status = data;
    for (const option of model.options) {
      if (option.value.startsWith('xasr')) option.disabled = !data.models.some(pack => pack.id === option.value);
    }
    // Older apps bundle the runtime and only report the model list.
    const packs = data.engine ? [data.engine, ...data.models] : data.models;
    const busy = packs.find(m => m.id === data.busy);
    progress.hidden = !busy;
    if (busy) {
      progress.max = busy.bytes;
      progress.value = data.received;
      notice((installing?.prefix || '') + (busy.id === 'morai-lite' ? '正在导入 ' : '正在下载 ') + busy.title + ' · ' + Math.floor(data.received / busy.bytes * 100) + '%');
    }
    const rows = packs.map(pack => {
      const row = document.createElement('div'), label = document.createElement('span');
      const details = pack.abi ? ' · ' + pack.abi : '';
      label.textContent = pack.title + details + (pack.supported === false ? ' · 本机不支持' :
        pack.installed ? ' · 已安装' : ' · ' + size(pack.bytes));
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'action-button';
      button.disabled = (busy && pack !== busy) || (!pack.installed && data.engine?.supported === false);
      button.textContent = pack === busy ? '取消' : pack.installed ? '删除' : pack.id === 'morai-lite' ? '导入 ZIP' : '下载';
      button.setAttribute('aria-label', button.textContent + pack.title);
      button.onclick = () => manage(pack === busy ? 'cancel' : pack.installed ? 'delete' : 'install', pack);
      row.append(label, button);
      if (pack.id === 'morai-lite' && pack.installed && !busy) {
        const replace = button.cloneNode(false);
        replace.textContent = '重新导入';
        replace.setAttribute('aria-label', '重新导入 MORAI Lite');
        replace.onclick = () => manage('install', pack);
        row.append(replace);
      }
      return row;
    });
    list.replaceChildren(...rows);
    describe();
    byId().dispatchEvent(new Event('morai:models'));
    warm();
    clearTimeout(polling);
    if (busy) polling = setTimeout(() => refresh().catch(e => notice(e.message)), 700);
  }
  async function manage(action, pack) {
    if (action === 'cancel') {
      if (installing) installing.cancelled = true;
      notice('正在取消下载…');
      await android.manageSpeechModel(action, pack.id).catch(e => notice(e.message));
      return;
    }
    if (installing) return;
    const engine = status.engine;
    if (action === 'delete' && !window.confirm('从本机删除 ' + pack.title + '？' +
      (pack === engine ? '已下载的语音模型会保留。' : ''))) return;
    const withEngine = action === 'install' && needsEngine(status) && Object.hasOwn(phoneModels, pack.id);
    if (withEngine && !window.confirm('首次使用手机识别还需下载离线语音引擎（' + size(engine.bytes) +
      (pack.id === 'morai-lite' ? '）。先下载引擎再选择本机模型包？' :
        '）。一起下载引擎和 ' + pack.title + '（共 ' + size(engine.bytes + pack.bytes) + '）？'))) return;
    installing = { cancelled: false };
    let result;
    try {
      for (const item of withEngine ? [engine, pack] : [pack]) {
        clearTimeout(polling);
        const task = android.manageSpeechModel(action, item.id);
        if (action === 'install') {
          notice(item.id === 'morai-lite' ? '请选择本机 MORAI Lite ZIP 模型包。' : '正在下载 ' + item.title + '…');
          polling = setTimeout(() => refresh().catch(e => notice(e.message)), 200);
        }
        await task;
        if (installing.cancelled) throw Error('下载已取消。');
      }
      if (action === 'delete' && pack.id === 'speaker' && speaker) {
        speaker.checked = false;
        if (filter) filter.checked = false;
        savePreference('phone-speaker-filter', 'false');
        savePreference('phone-speaker-check', 'false');
      }
      result = (withEngine ? '离线语音引擎和 ' : '') + pack.title + (action === 'delete' ? ' 已删除。' : pack.id === 'morai-lite' ? ' 已导入并校验。' : ' 已下载并校验。');
    } catch (e) { result = e.message; }
    installing = null;
    clearTimeout(polling);
    await refresh().catch(() => {});
    notice(result);
  }
  if (speaker) speaker.onchange = () => {
    savePreference('phone-speaker-check', String(speaker.checked));
    if (!speaker.checked && filter) {
      filter.checked = false;
      savePreference('phone-speaker-filter', 'false');
    }
    describe();
    notice(speaker.checked ? '下次听写将在本机比对说话人。' : '下次听写将关闭说话人比对。');
  };
  if (filter) filter.onchange = () => {
    savePreference('phone-speaker-filter', String(filter.checked));
    notice(filter.checked ? '请先由主讲人单独说一句，停顿后继续。过滤结果可恢复。' : '已关闭主讲人过滤。');
  };
  mode.onchange = async () => {
    if (selecting) return;
    if (retry) retry.hidden = true;
    showPlans = ['fast', 'balanced'].includes(mode.value);
    cancel();
    grantedHost = null;
    rememberFor = '';
    const choice = mode.value;
    if (changing) return;
    mode.disabled = model.disabled = changing = true;
    try {
      if (choice !== 'host' && !status?.microphoneGranted && !await android.allowDictation().catch(() => false)) {
        mode.value = preference('phone-speech-mode', legacy);
        notice('请允许麦克风权限后再切换。');
      } else {
        // Lite cannot share audio or run a second pass. Switch away from it
        // only for an explicit change of processing route.
        if (model.value === 'morai-lite' && ['paired', 'enhanced', 'balanced'].includes(choice)) {
          model.value = 'auto';
          savePreference('phone-speech-model', 'auto');
        }
        savePreference('phone-speech-mode', choice);
        notice('');
        if (!['host', 'system'].includes(choice) && (needsEngine(status) ||
          !status || !choosePhoneModel(status, model.value, choice))) byId('packs').open = true;
      }
    } finally {
      mode.disabled = model.disabled = changing = false;
    }
    describe();
    warm();
    changed();
  };
  model.onchange = () => {
    if (retry) retry.hidden = true;
    cancel();
    if (model.value === 'morai-lite' && !['host', 'system'].includes(mode.value)) {
      mode.value = 'fast';
      savePreference('phone-speech-mode', mode.value);
      grantedHost = null;
      rememberFor = '';
      changed();
    }
    savePreference('phone-speech-model', model.value);
    describe();
    warm();
  };
  byId('packs').addEventListener('toggle', () => {
    if (byId('packs').open) void refresh().catch(e => notice(e.message));
  });
  byId().hidden = false;
  void android.dictationAvailable().then(ok => {
    mode.querySelector('[value="system"]').disabled = !ok;
    if (!ok && mode.value === 'system') notice('本机系统尚未提供离线听写，请选择手机流式模型。');
  }).catch(() => {});
  describe();
  void refresh().catch(e => notice(e.message));
  return {
    refreshHost: describe,
    refreshModels: refresh,
    get status() { return status; },
    get mode() {
      return model.value === 'morai-lite' && !['system','host'].includes(mode.value) ? 'fast' : mode.value;
    },
    get supportsFocus() { return status && status.voiceFocus === true; },
    async prepare(timing = {}, signal, hold = false) {
      const choice = mode.value;
      const began = performance.now();
      // Avoid a second native model scan on every press. The foreground
      // refresh and model manager maintain this snapshot. Native listenLocal
      // still checks permission, installation and busy state on each start.
      const state = hold && status?.microphoneGranted && !status.busy && !installing
        ? status : await android.speechModels();
      if (state.engine?.supported === false) throw Error('本机暂不支持离线语音引擎，请使用配对电脑识别或系统听写。');
      if (needsEngine(state)) throw Error('请在「语音中心 → 本机输入 → 管理引擎和模型」下载离线语音引擎。');
      const selected = choosePhoneModel(state, model.value, choice);
      if (!selected) throw Error('请在「语音中心 → 本机输入」下载手机流式模型。');
      timing.modelsMs = elapsed(began);
      // Newer native builds return the permission state along with model
      // availability. listenLocal still checks the actual OS permission.
      if (signal?.aborted || mode.value !== choice) throw Error('已取消听写。');
      const permission = performance.now();
      if (!state.microphoneGranted && !await android.allowDictation()) throw Error('请先允许 MORAI 使用麦克风。');
      timing.permissionMs = elapsed(permission);
      if (signal?.aborted || mode.value !== choice) throw Error('已取消听写。');
      if (selected === 'morai-lite') return {
        mode:'fast', model:selected, share:false, canShare:()=>false, livePcm:false, provider:'',
        speakerCheck:false, speakerFilter:false
      };
      const host = getMachine();
      const provider = choice === 'enhanced' ? cloudProvider() : '';
      const livePcm = !!state.livePcm && !!phoneStream();
      const available = () => (choice === 'paired' || choice === 'enhanced') &&
      !(useVoice3() && !phoneStream()) &&
        mode.value === choice && host && host === getMachine() && canStream() &&
        (choice === 'paired' || (choice === 'enhanced' && livePcm && provider && provider === cloudProvider()));
      const pair = identity(host);
      const key = JSON.stringify([host, pair, choice, livePcm, provider]);
      const saved = choice === 'paired' && pair ? JSON.stringify([pair, livePcm]) : '';
      renderGrant();
      if (available() && saved && storedGrant() === saved) grantedHost = key;
      if (available() && grantedHost !== key) {
        const purpose = provider ? '通过配对电脑实时发给' + providerNames[provider] + '复核，可能产生费用' :
          (livePcm ? '实时发给当前配对电脑做本地识别' : '按句发给当前配对电脑做本地识别');
        const promptAt = performance.now();
        const persist = saved && rememberFor === pair && remember?.checked;
        const question = persist ? '允许将本次和以后听写的录音' + purpose + '，并在本机记住授权？可在安卓语音输入设置中撤销。'
          : '允许将本次及本页面后续听写的录音' + purpose + '？取消后仅在手机识别。';
        if (window.confirm(question) && !signal?.aborted && available() && identity(host) === pair) {
          grantedHost = key;
          if (persist) {
            try { localStorage.setItem(grantKey, saved); }
            catch { notice('授权仅在当前页面有效，本机无法保存。'); }
          }
        }
        rememberFor = '';
        renderGrant();
        timing.consentMs = elapsed(promptAt);
      }
      const canShare = () => !!available() && grantedHost === key && identity(host) === pair;
      const speakerCheck = !!speaker?.checked && !!speakerModel(state)?.installed;
      const speakerFilter = speakerCheck && !!filter?.checked && state.speakerFilter === true;
      return { mode: choice, model: selected, share: canShare(), canShare, livePcm, provider, speakerCheck, speakerFilter };
    }
  };
}

// Cap the wait after native capture has drained, independently of the number
// of pending utterances. Never interrupt the phone while it has audio left.
const REVIEW_TAIL_MS = 3200;
const REVIEW_FRAME_MS = 8000;
const elapsed = start => Math.max(0, Math.round(performance.now() - start));

// Reuse the authenticated local-only streaming endpoint. No HTTP cloud
// transcription, text polishing, offline audio queue or cross-host retries.
export function verifyPhoneSegment(audio, context, canShare, signal, stats = {}, onTimeout) {
  if (!audio || !canShare() || signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    let channel, candidate = '', timer, closed = false;
    function finish(result) {
      if (closed) return;
      closed = true;
      signal.removeEventListener('abort', abort);
      clearTimeout(timer);
      channel?.close();
      resolve(result);
    }
    const abort = () => finish();
    const started = performance.now();
    timer = setTimeout(() => { stats.timeout = 'frame'; onTimeout?.(); abort(); }, REVIEW_FRAME_MS);
    signal.addEventListener('abort', abort, { once: true });
    const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host +
      '/api/transcribe/stream?delivery=hybrid&verify=1' + (context ? '&context=1' : '');
    channel = openVoiceStream(url, context, {
      opened: () => { stats.connectMs = elapsed(started); },
      allow: () => canShare() && !signal.aborted,
      canRetry: () => false, retry() {}, sentEnd() {}, fail: abort,
      message(msg) {
        if (!canShare() || signal.aborted || msg.type === 'error') return abort();
        if (msg.type === 'ready') {
          const pcm = Uint8Array.from(atob(audio), c => c.charCodeAt(0));
          for (let start = 0; start < pcm.length; start += 16384) channel.push(pcm.slice(start, start + 16384).buffer);
          channel.end();
        }
        if (msg.type === 'replace') candidate = msg.text;
        if (msg.type === 'done') {
          stats.roundTripMs = elapsed(started);
          finish({ text: candidate, replay: msg.acousticCheck });
        }
      }
    });
  });
}

// The PC counts utterances from 1 on each socket. After a drop, start
// again at the next complete phone utterance. Never replay old audio or
// send a fragment that started while offline.
export function needsPriorityReview(text) {
  return typeof text==='string' && text.length<=6000 &&
    /[a-z]{2,}|\d{2,}|[零〇幺一二两三四五六七八九]{3,}|(?:最大|重试|连接|请求).{0,6}(?:间隔|次数|超时)|不对[，, ]|说错了|(?:颜|聊天项|其中的|应该)[，。]?\s*$/i.test(text);
}

export function streamPhoneAudio({ canShare, provider }, context, signal, onResult, degrade, stats = {}, status = () => {}, measure = () => {}) {
  let channel, ended = false, ending = false, resolve, timeout, generation = 0;
  let offset = 0, lastAudio = 0, failures = 0, retryAfter = 0, interrupted = false;
  let offline = globalThis.navigator?.onLine === false;
  const pending = new Map();
  let progress = false, acceptsNumberPosition = false, acceptsContextHint = false, acceptsPriority = false, sequence = 0, stalled = 0, unsent = 0, inflight = 0;
  const packets = [], queued = new WeakMap();
  const done = new Promise(ok => { resolve = ok; });
  const allow = () => !signal.aborted && canShare();
  function record(frame, item, result) {
    const values = { ...item.metrics, roundTripMs: elapsed(item.sent) };
    if (item.acknowledged != null) values.afterAckMs = elapsed(item.acknowledged);
    if (result) {
      for (const name of ['processingMs','inputQueueMs','queueMs','inferenceMs']) {
        if (Number.isFinite(result[name]) && result[name] >= 0) values[name] = Math.round(result[name]);
      }
      if (values.processingMs != null) values.transferMs = Math.max(0, values.roundTripMs - values.processingMs);
      if (result.light) values.route = 'light';
    } else if (progress) values.route = values.ackMs == null ? 'unacked' : 'waiting';
    measure(frame, values);
    return values;
  }
  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host +
    '/api/transcribe/stream?phone=1&delivery=hybrid' + (context ? '&context=1' : '') +
    (provider ? '&enhance=' + encodeURIComponent(provider) : '');

  function detach(reason) {
    generation++;
    channel?.close();
    channel = undefined;
    packets.length = sequence = inflight = unsent = 0;
    for (const [frame, item] of pending) {
      clearTimeout(item.timer);
      if (reason && !signal.aborted) { record(frame,item); degrade(frame, reason); }
    }
    progress = false;
    acceptsNumberPosition = false;
    acceptsContextHint = false;
    acceptsPriority = false;
    pending.clear();
  }
  function close(failed = true, reason) {
    if (ended) return;
    ended = true;
    if (failed && !signal.aborted) degrade();
    clearTimeout(timeout);
    signal.removeEventListener('abort', close);
    globalThis.removeEventListener?.('offline', lostNetwork);
    globalThis.removeEventListener?.('online', online);
    globalThis.removeEventListener?.('morai:relay-status', relayStatus);
    detach(reason);
    resolve();
  }
  function lost(congested = false) {
    if (ended) return;
    if (ending || !allow()) return close();
    detach('fallback');
    degrade();
    if (!interrupted) status(false,congested);
    interrupted = true;
    if (++failures > 1) retryAfter = performance.now() + Math.min(8000, 500 * 2 ** Math.min(failures - 1, 4));
  }
  function lostNetwork() {
    if (offline) return;
    offline = true;
    lost();
  }
  function online() {
    if (offline) retryAfter = 0;
    offline = false;
  }
  // The relay does not expose bufferedAmount. Bound unacknowledged audio
  // with the host's packet counter, not the number of outstanding edits.
  function backoff() {
    stats.backoffs = (stats.backoffs || 0) + 1;
    stalled = 0;
    lost(true);
    retryAfter = performance.now() + Math.min(8000, 2000 * stats.backoffs);
  }
  function relayStatus(event) {
    const state = event.detail?.state;
    if (state === 'connected') online();
    else if (state === 'reconnecting') lostNetwork();
    else if (state === 'auth_error') close();
  }
  function settle(frame, result) {
    const item = pending.get(frame);
    if (!item || ended) return;
    pending.delete(frame);
    clearTimeout(item.timer);
    const metrics = record(frame,item,result);
    stalled = !result || result.timedOut ? stalled + 1 : 0;
    if (result) {
      stats.roundTripMs = metrics.roundTripMs;
      if (result.light) stats.light = (stats.light || 0) + 1;
      if (Number.isFinite(result.processingMs) && result.processingMs >= 0) {
        stats.hostMs = Math.round(result.processingMs);
        stats.transferMs = Math.max(0, stats.roundTripMs - stats.hostMs);
      } else { delete stats.hostMs; delete stats.transferMs; }
      if (Number.isFinite(result.queueMs)) stats.queueMs = Math.max(0, Math.round(result.queueMs));
      else delete stats.queueMs;
      if (result.timedOut) stats.timeout = 'host';
      if (result.tailDraft) stats.tailDraft = (stats.tailDraft || 0) + 1;
      onResult(result);
    } else {
      stats.timeout = 'frame';
      degrade(frame, 'timeout');
    }
    if (ending && !pending.size) close(false);
    else if (!ending && stalled >= 2 && !pending.size && frame === lastAudio) backoff();
  }
  function connect(base) {
    const id = ++generation, started = performance.now();
    offset = base;
    const socket = openVoiceStream(url, context, {
      retain: false, allow, canRetry: () => false, sentEnd() {},
      fail: () => { if (id === generation) lost(); },
      opened: () => { stats.connectMs = elapsed(started); },
      sentPacket(packet) {
        if (!progress || id !== generation) return;
        const at = performance.now();
        const submitted = queued.get(packet) ?? at;
        unsent -= packet.byteLength;
        inflight += packet.byteLength;
        packets.push({ id: ++sequence, bytes: packet.byteLength, at: submitted });
        if (packet.byteLength === 4 || packet.byteLength===5 && new Uint8Array(packet)[4]>=126) {
          const item = pending.get(new DataView(packet).getUint32(0,true) + base);
          if (item) {
            item.flushed = at;
            item.metrics.sendWaitMs = elapsed(submitted);
            item.metrics.backlogMs = Math.round(inflight / 32);
          }
        }
      },
      ack(msg) {
        if (!progress || id !== generation || !Number.isSafeInteger(msg.packets) || msg.packets > sequence) return;
        while (packets.length && packets[0].id <= msg.packets) inflight -= packets.shift().bytes;
        const item = pending.get(msg.frame + base);
        if (msg.committed && item?.flushed != null && item.acknowledged == null) {
          item.acknowledged = performance.now();
          item.metrics.ackMs = elapsed(item.flushed);
        }
      },
      message(msg) {
        if (ended || id !== generation) return;
        if (!allow() || msg.type === 'error' || (msg.type === 'ready' && !msg.phone)) return close();
        if (msg.type === 'ready') {
          progress = msg.phoneProgress === true;
          acceptsNumberPosition = msg.numberPosition === true && !provider;
          acceptsContextHint = msg.contextHint === true && !provider;
          acceptsPriority = msg.reviewPriority === true && !provider;
          failures = 0;
          if (interrupted) {
            interrupted = false;
            stats.reconnects = (stats.reconnects || 0) + 1;
            status(true);
          }
        }
        if (msg.type === 'verified' && Number.isSafeInteger(msg.frame) && msg.frame > 0) {
          const frame = msg.frame + base;
          settle(frame, { ...msg, frame });
        }
        if (msg.type === 'done') close(pending.size > 0);
      }
    });
    // A WebSocket constructor can fail synchronously.
    if (id === generation) channel = socket;
    else socket.close();
  }
  if (allow()) {
    signal.addEventListener('abort', close, { once: true });
    globalThis.addEventListener?.('offline', lostNetwork);
    globalThis.addEventListener?.('online', online);
    globalThis.addEventListener?.('morai:relay-status', relayStatus);
    if (!offline) connect(0);
    else lost();
  } else close();
  return {
    push(event) {
      if (ended || ending) return;
      if (!allow()) return close();
      if (event.type === 'pcm' && event.frame > lastAudio) {
        if (channel && stalled >= 2) backoff();
        lastAudio = event.frame;
        if (!channel && !offline && performance.now() >= retryAfter) connect(event.frame - 1);
      }
      if (channel && progress && (unsent + inflight > 160000 && packets.length && elapsed(packets[0].at) > 3200 ||
          unsent > 256000 || packets.length > 512)) backoff();
      if (!channel) {
        if (event.type === 'final') {
          if (stats.backoffs) measure(event.frame, { route: 'local' });
          degrade(event.frame, 'fallback');
        }
        return;
      }
      if (event.type === 'final') {
        pending.set(event.frame, {
          sent: performance.now(), metrics: {}, timer: setTimeout(() => settle(event.frame), REVIEW_FRAME_MS)
        });
      }
      const data = event.type === 'pcm' ? atob(event.audio) : '';
      // A negotiated commit hint carries a relative position, never text
      // or digits. An old host continues receiving four-byte commits.
      const hint=event.type==='final' && acceptsNumberPosition && numberProbePlan(event.text,'');
      const hostHint=!hint && event.type==='final' && acceptsContextHint && needsHostContext(event.text);
      const priority=event.type==='final' && acceptsPriority && needsPriorityReview(event.text);
      const bytes = new Uint8Array(4 + (event.type === 'discard' || hint || hostHint || priority ? 1 : data.length));
      new DataView(bytes.buffer).setUint32(0, event.frame - offset, true);
      if (hint) bytes[4]=128+Math.round(100*hint.center);
      else if (hostHint) bytes[4]=127;
      else if (priority) bytes[4]=126;
      for (let i = 0; i < data.length; i++) bytes[4 + i] = data.charCodeAt(i);
      queued.set(bytes.buffer, performance.now());
      unsent += bytes.byteLength;
      channel.push(bytes.buffer);
    },
    finish() {
      if (!ended && !ending) {
        ending = true;
        channel?.end();
        if (!pending.size) close(false);
        else timeout = setTimeout(() => { stats.timeout = 'tail'; close(true, 'timeout'); }, REVIEW_TAIL_MS);
      }
      return done;
    },
    close
  };
}

// Never infer a speaker from language. Only allow a separately verified
// stretch of conversational English, with no identifiers or directives.
function englishAside(value) {
  const phrase = value.trim().replace(/[.?!。？！]+$/, '').replaceAll('’', "'");
  if (phrase.length > 96 || !/^[A-Za-z]+(?:'(?:s|re|m|ve))?(?:[ \t]+[A-Za-z]+(?:'(?:s|re|m|ve))?){3,14}$/i.test(phrase)) return false;
  const narration = /^(?:there|it|this|that|these|those|he|she|we|they|i|you|here|what|how)(?:'|\s)/i.test(phrase) &&
    /(?:'(?:s|re|m|ve)|\b(?:is|was|are|were|has|have|had|am|looks?|seems?|says?|said))\b/i.test(phrase);
  if (!narration && !/^welcome (?:back )?to (?:the|our|another) /i.test(phrase)) return false;
  if (/\b(?:no|not|never|none|without|unless|if|before|after|must|should|can|could|shall|will|would|please|delete|remove|run|install|download|send|merge|push|commit|deploy|build|open|close|change|allow|stop|start|reset|keep|enable|disable|one|two|three|four|five|six|seven|eight|nine|ten|zero|port|password|version|server|git|github|docker|python|typescript|javascript|websocket|android|windows|linux|java|node|sql|api)\b/i.test(phrase)) return false;
  return !/[a-z][A-Z]|[A-Z]{2}/.test(phrase) &&
    phrase.split(/\s+/).slice(1).every(word => /^[a-z]/.test(word) || /^(?:I|A)$/.test(word));
}

const quotedOrCode = text => /[\x60“”「」『』"‘’']|https?:|[\\\/]/i.test(
  text.replace(/\b(there|it|that|he|she|here|we|they|you|i)['’](s|re|m|ve)\b/gi,'$1$2'));
const literalCue = /(?:原文|拼写|保留|英文|英语|引用|翻译|举例|例如|代码|变量|函数|命令|读作|写成|叫做|叫作|标题|内容是|输入|他说|我说)[，。,:：\s]*$/;

// Permit one common media abbreviation inside Mandarin narration only.
// Names, code, requests, literal cues, conditions and quantities stay protected.
function mixedNarration(part, proof, previous) {
  if (!proof || proof.shortCheck || !(proof.windows >= 3 && proof.anchors >= 2 && proof.changes >= 1 &&
      proof.max >= -1000 && proof.max < 470 && (proof.gap ?? part.log.gap) >= 1800) ||
      literalCue.test(previous) || /(?:比如|示例|逐字|下一句|术语|缩写|如下)[，。,:：\s]*$/.test(previous)) return false;
  if (proof.max > 220 && !(proof.anchors >= 3 && proof.windows >= 4 && proof.gap >= 4000 &&
      proof.min <= proof.max && proof.max - proof.min <= 100)) return false;
  const raw = compactVoice(part.raw), next = compactVoice(part.text);
  if (raw !== next || !/^[\u3400-\u9fff]{1,16}(?:AI|AR|VR|TV)[\u3400-\u9fff]{4,26}$/.test(raw)) return false;
  const words = raw.replace(/[A-Z]+/, '');
  return words.length >= 8 && !protectedVoice(words) && !quotedOrCode(part.raw + part.text) &&
    !/请|帮|我想|我要|希望|应该|必须|需要|务必|能否|能不能|原文|举例|例如|比如|翻译|引用|指令|代码|文件|命令|生成|运行|部署|保存|打开|创建|添加|输出|输入|优化|改动|更改|检查|调用|启用|禁用|配置|提示词|[两亿]/.test(words) &&
    /(?:他|她|它|自己|他们|大家|观众|如今|现在|今天|咱们|原来)/.test(words);
}

// A token boundary from the phone is valid for the native draft only.
// Re-locate the exact words after punctuation/PC review, require unique
// neighbours and protect numbers, commands, negations and literals.
export function removeSpeakerInserts(raw, text, intervals, previous = '') {
  const keep = { text, removed: 0 };
  if (!intervals?.length || !raw || !text || raw.length > 6000 || text.length > 6000 ||
      quotedOrCode(raw) || quotedOrCode(text)) return keep;
  const compact = value => value.replace(/[\s，。？！、；：,.?!;]/g, '');
  const source = compact(raw), current = compact(text);
  const positions = [];
  for (let i = 0; i < text.length; i++) if (compact(text[i])) positions.push(i);
  let result = text, removed = 0, limit = text.length;
  for (const { start, end, independent, transition } of [...intervals].sort((a,b) => b.start - a.start)) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > raw.length || end <= start) continue;
    const slice = raw.slice(start, end), token = compact(slice);
    const english = independent === true && englishAside(slice);
    if (transition && !english && (token.length < 4 || protectedVoice(token))) continue;
    // Only a self-contained conversational aside can carry its own
    // negative. A loose "不" next to either neighbour is never safe.
    const aside = independent === true && /^[\u3400-\u9fff]{2,12}不[\u3400-\u9fff]{1,5}[，。,]\s*(?:怎么|什么|哪儿|为什么|谁)[\u3400-\u9fff]{0,6}$/.test(raw.slice(start,end)) &&
      (!start || /[，。！？,?!]\s*$/.test(raw.slice(0,start))) &&
      (!raw.slice(end).trim() || /^\s*[。！？?!]/.test(raw.slice(end))) &&
      !/不(?:要|许|能|得|可|必|用|应|想|需要|对|是|同意|允许|希望)|禁|提交|执行|安装|下载|覆盖|清除|发送|停止|结束|重置|保存|重试/.test(token);
    if (!english && !/^[\u3400-\u9fff]{3,32}$/.test(token) ||
        (!aside && token.includes('不')) ||
        /不要|禁止|勿|别|否|没有|不对|取消|撤销|改成|改为|提交|推送|删除|执行|清空|部署|重启|关闭|打开|修改|保留|端口|密码|版本|[零〇幺一二三四五六七八九十百千万]+(?:秒|次|个|分|元|天|点|毫秒)/.test(token)) continue;
    let offset = current.indexOf(token);
    if (source.indexOf(token) !== source.lastIndexOf(token)) continue;
    const before = compact(raw.slice(0, start)), after = compact(raw.slice(end));
    if (offset < 0 && independent && !english && !aside && !protectedVoice(token) &&
        token.length >= 5 && before.length >= 3 && after.length >= 3) {
      // One homophone correction inside a bounded aside. Require both
      // original flanks, unchanged length and a unique location on both passes.
      const fold = s => s.replace(/[地得]/g,'的').replace(/[它她]/g,'他');
      const key = fold(token), loc = fold(current);
      offset = loc.indexOf(key);
      if (offset < 0 || offset !== loc.lastIndexOf(key) || fold(source).lastIndexOf(key) !== before.length ||
          fold(source).indexOf(key) !== before.length || !current.slice(0,offset).endsWith(before.slice(-3)) ||
          !current.slice(offset+token.length).startsWith(after.slice(0,3)) ||
          [...token].filter((ch,i) => ch !== current[offset+i]).length !== 1) continue;
    } else if (offset < 0 || offset !== current.lastIndexOf(token)) continue;
    const left = current.slice(0, offset), right = current.slice(offset + token.length);
    if ((before ? !left.endsWith(before.slice(-2)) : left) || (after ? !right.startsWith(after.slice(0, 2)) : right) ||
        !left && !right || /(?:不|别|没|勿|禁止|不要|如果|除非|只有|之前|之后|执行|修改|删除|[0-9])$/.test(left) ||
        /^(?:不|别|没|勿|允许|执行|修改|删除|[0-9])/.test(right)) continue;
    let from = positions[offset], to = positions[offset + token.length - 1] + 1;
    if (to > limit) continue;
    if (english && (!englishAside(text.slice(from,to)) || !left && literalCue.test(previous) || /[A-Za-z0-9_."'’/-]$/.test(left) ||
        /^[A-Za-z0-9_."'’/-]/.test(right) || literalCue.test(raw.slice(0,start)) || literalCue.test(text.slice(0,from)) ||
        !/[\u3400-\u9fff]/.test(left + right))) continue;
    if (!left) from = 0;
    if (!right) {
      while (from > 0 && /[，、,\s]/.test(text[from - 1])) from--;
      if (/^[！？?!]\s*$/.test(text.slice(to))) {
        result = result.slice(0,to) + (/[。？！?!]$/.test(text.slice(0,from)) ? '' : '。');
      }
    } else if (!left || /[，。！？、；,.?!;\s]/.test(text[from - 1])) {
      while (to < limit && /[，。！？、；,.?!; \t]/.test(text[to])) to++;
    }
    result = result.slice(0, from) + result.slice(to);
    limit = from;
    removed++;
  }
  return { text: result, removed };
}

// Compare only the current recording's sample ranges. Arrival times are
// unreliable across model loads, retries and slow paired reviews.
const compactVoice = text => text.replace(/[\s，。！？、；：,.!?;:]/g, '');
const guardedWords = /[0-9A-Za-z零〇幺二三四五六七八九十百千万不没无别勿未否禁“”「」『』"'\x60]|一(?!起|下|直|样|般|定)|如果|除非|之前|之后|打包|上传|下载|安装|卸载|执行|重试|发送|停止|删除|清理|修改|备份|推送|允许|撤销|提交|重启|设置|开启|关闭|覆盖|还原|取消|改成|改为|切换|端口|密码|版本/;
const protectedVoice = text => guardedWords.test(text) || /保留/.test(text);

// Two low CAM++ votes inside an energy valley are only a location hint.
// Require the independent acoustic pass to join the exact flanks, with
// no replacement words. Never substitute its numbers or instructions.
function removeQuietPassages(part,cuts,previous) {
  const keep={text:part.text,removed:0};
  if (part.outcome!=='success' || !part.heard || !cuts.length || cuts.length>2 ||
      [part.raw,part.text,part.heard].some(s=>
        !s || s.length>6000 || quotedOrCode(s) || /原文|逐字|举例|复述|保留字面|翻译|引用|拼写/.test(s))) return keep;
  const key=s=>compactVoice(normalizeSpokenNumbers(s));
  const one=(s,k)=>k && s.includes(k) && s.indexOf(k)===s.lastIndexOf(k);
  const source=key(part.raw), heard=key(part.heard);
  let text=part.text, removed=0, limit=part.raw.length;
  for(const {start,end} of [...cuts].sort((a,b)=>b.start-a.start)) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start<0 || end<=start || end>limit) continue;
    const first=part.raw.slice(0,start), last=part.raw.slice(end), raw=part.raw.slice(start,end);
    const token=key(raw), target=compactVoice(text);
    if (!/^[\u3400-\u9fff\d]{3,18}$/.test(token) || !one(source,token) || /[？?！!。；;]/.test(raw) ||
        /请|帮|希望|需要|必须|应该|继续|暂停|结束|重新|保存|授权|取消|同意|可以|确定|确认|选择|稍后|以及|或者|除非|只要|先把|再把|还是|你|我们/.test(token) ||
        literalCue.test(first.trim() || previous)) continue;
    const before=key(first).slice(-4), after=key(last).slice(0,4);
    const date=!after && /^(?:19|20)\d{2}年的?(?:1[012]|[1-9]|[一二三四五六七八九十]|十[一二])月$/.test(token) &&
      /[。！!]\s*$/.test(first) && heard.endsWith(token) && !/日期|时间|月份|纪念|记录|生于|出生|年[份龄]|计划|截至|开始|从何|哪年|如下|会议|安排/.test(first+previous);
    const yearFragment=/^(?:19|20)\d$/.test(token) && /[？?！!。]\s*$/.test(first) &&
      /^[，,。]\s*/.test(last) &&
      new RegExp(token+'[0-9]年').test(key(part.proposal||'')) && !/编号|版本|端口|状态|数字|代码|地址|密码|时间|日期|多少|第几|型号/.test(first);
    if (date) {
      // A date needs a separate, complete preceding sentence. An ASR
      // agreement on the date alone says nothing about the speaker.
      const tail=text.match(/([。！!])\s*([^。！？!?]+)[。.]?$/);
      if (tail && key(tail[2])===token && one(key(text),token)) {
        text=text.slice(0,tail.index+1); removed++; limit=start;
      }
      continue;
    }
    if (!after || after.length<4 || before && before.length<4 ||
        !yearFragment && protectedVoice(token.replace(/^一会儿/,'稍后')) ||
        !/^[\u3400-\u9fff]+$/.test(before+after) ||
        /(?:不要|没有|如果|除非|别|不|将|把|修改|删除|确认|请|禁止|保留|应该|执行|输入|设置|允许)$/.test(before) ||
        /^(?:不|没|勿|别|除非|如果|允许|禁止|执行|删除)/.test(after)) continue;
    const flank=before+after;
    if (!one(heard,flank) || !before && !heard.startsWith(after) ||
        !one(source,before+token+after) || !one(target,before+token+after) ||
        !before && !target.startsWith(token+after)) continue;
    const offset=target.indexOf(before+token+after)+before.length;
    const positions=[];
    for(let i=0;i<text.length;i++) if(compactVoice(text[i])) positions.push(i);
    const from=before?positions[offset]:0, to=positions[offset+token.length];
    if (to==null || compactVoice(text.slice(from,to))!==token) continue;
    text=text.slice(0,from)+text.slice(to);
    removed++; limit=start;
  }
  return {text,removed};
}

// A re-decode can invent a lone numeral inside a Mandarin word. Only allow
// this exception in a confirmed continuation of audio already removed.
function backgroundWord(part, proof) {
  if (!(proof.anchors>=2 && proof.windows>=3 && proof.max>=-1000 && proof.max<180 &&
        proof.backgroundMatch>=650 && proof.backgroundMatch<=1000)) return false;
  // Fixed idioms carry no quantity. Never strip digits from the actual
  // transcript, or treat an adjacent unit or instruction as an idiom.
  const lexical = s=>s.replace(/五花八门|五颜六色|乱七八糟|七嘴八舌|七上八下|四面八方|五湖四海|七零八落|十全十美|九牛一毛/g,'成语');
  const raw=compactVoice(part.raw), text=compactVoice(part.text);
  if (protectedVoice(lexical(part.raw)) || ![raw,text].every(s=>/^[\u3400-\u9fff]{8,36}$/.test(s)) ||
      /请|帮|我|需要|必须|时间|次数|间隔|大小|编号|数量|地址|配置|价格|预算|总共|共计|运行|保存|第|两|亿/.test(raw+text)) return false;
  if (!protectedVoice(lexical(part.text))) return true;
  const digit=part.text.match(/(?<=[\u3400-\u9fff])[二三四五六七八九](?=[\u3400-\u9fff])/);
  if (!digit || /[为到是有用加减乘除等共约分选设改从每前后再和或]/.test(part.text[digit.index-1])) return false;
  const after=part.text.slice(digit.index+1);
  if (/^(?:[个次秒分时年月日天点元块万亿米斤度号台项条倍折百成级位组种岁行页章套步版键轮字节十千本件张笔颗辆场段份处小周人盒包排列层座局支幅班间课所]|门(?:课|学科|语言|功课))/.test(after)) return false;
  return !protectedVoice(part.text.slice(0,digit.index)+after);
}

// A quantity can belong entirely to the other speaker. Require covering
// speaker votes and the same narrative duration on every ASR pass. This
// never edits a digit in an utterance attributed to the owner.
function distantNarration(part,proof,previous) {
  if (proof?.reason!=='candidate' || !proof.confirmed || proof.shortCheck ||
      !(proof.anchors===3 && proof.windows>=3 && proof.gap>=1000 && proof.min>=-1000 &&
        proof.max>=proof.min && proof.max<150 && proof.max-proof.min<180) ||
      part.outcome!=='success' || !part.heard || !previous || literalCue.test(previous) ||
      /[？?：:]$|原文|逐字|复述|举例|朗读|引用|下一句|如下/.test(previous)) return false;
  let duration;
  return [part.raw,part.text,part.heard].every(line=>{
    if (quotedOrCode(line) || /[？?！!]|请|帮|我|你|需要|希望|应该|必须|如果|举例|比如|运行|配置|保存|记住|计划|预算|项目|有效期|期限|时间|合同|保修/.test(line)) return false;
    const s=compactVoice(normalizeSpokenNumbers(line)).replace(/[一二两三四五六七八九十百]{1,5}(?=年)/g,
      n=>normalizeSpokenNumbers('编号'+n).slice(2));
    const m=s.match(/^([\u3400-\u9fff]{1,10})(\d{1,3}年)(?:的)?([\u3400-\u9fff]{4,24})$/);
    if (!m || protectedVoice(m[1]+m[3]) || !/(?:长达|历经|历时|持续|经过|度过|跨越|走过)$/.test(m[1])) return false;
    duration??=m[2];
    return duration===m[2];
  });
}

// Short, quiet audio gets only a provisional native vote. Wait for two
// verified owner neighbours, including the return after the interruption.
// Do not treat a missing PC result or low volume alone as background.
function checkInterlude(parts,proofs,frame,format) {
  const proof=proofs.get(frame), part=parts.get(frame);
  const left=parts.get(frame-1), right=parts.get(frame+1);
  const main=p=>p?.reason==='same' && p.anchors===3 && p.windows>=2 && p.min>=550 && p.max>=p.min && p.max<=1000;
  if (!main(proofs.get(frame-1)) || !main(proofs.get(frame+1)) || !left || !right || !part ||
      proof?.reason!=='interlude' || proof.detail!=='shortContrast' || !proof.confirmed || !proof.shortCheck ||
      !(proof.anchors===3 && proof.windows===3 && proof.min>=-1000 && proof.max>=proof.min && proof.max<180 &&
        proof.gap>=384 && proof.gap<1600 && part.log.duration>=704 && part.log.duration<=2176 &&
        part.audioStartMs>=left.audioEndMs && part.audioStartMs-left.audioEndMs<=1000 &&
        right.audioStartMs>=part.audioEndMs && right.audioStartMs-part.audioEndMs<=2600) ||
      part.log.boundary!=='pause' || left.log.boundary!=='pause' ||
      literalCue.test(left.text) || /[？?：:]$|逐字|重复|请说|回答|举例|原样|引用/.test(left.text) ||
      quotedOrCode(left.text+right.text) || left.outcome!=='success' || right.outcome!=='success') return;
  for (const s of [part.raw,part.text,part.heard,part.computer].filter(Boolean)) {
    if (!/^[\u3400-\u9fff]{3,10}$/.test(compactVoice(s)) || protectedVoice(s) ||
        /[?？!！]|帮|请|我|好|答应|需要|可以|应该|同意|对的|行了|确认|确定|完成|继续|暂停|开始|结束|保存|退出|谢谢|等等|知道|返回|打开|关掉|记住|输入|朗读|录音|重新|改|删|发给|付款|保持|原样|照旧|维持|撤回|允许|算了|停下|重来|再来|重复|没错|行行|对对/.test(s)) return;
  }
  const repair=resumedClause(left,right,format);
  if (repair) return {repair};
  // Without a restart require a failed review, very strong contrast and
  // a standalone narrative fragment, never a reply to an owner prompt.
  if (part.outcome!=='success' && !part.heard && proof.max<50 && /[。.]$/.test(left.text) &&
      !/[？?]/.test(left.text) && /^(?:他|她|它|他们|她们|这时|那时|后来|当时|然后他)/.test(part.raw) &&
      compactVoice(part.raw)===compactVoice(part.text)) return {};
}

function canOmitVoice(part, proof, previous, follows) {
  if (/(?:不|别|没有|禁止|如果|除非|不要|不能|执行|修改|删除)[，。！？\s]*$/.test(previous)) return false;
  if (proof?.detail==='sequence') {
    if (!follows || literalCue.test(previous) || quotedOrCode(part.raw+part.text)) return false;
    if (backgroundWord(part,proof)) return true;
  }
  if (distantNarration(part,proof,previous) || mixedNarration(part,proof,previous)) return true;
  if (proof && !proof.shortCheck && !literalCue.test(previous) && englishAside(part.raw) &&
      englishAside(part.text) && compactVoice(part.raw) === compactVoice(part.text)) return true;
  const reply = /^(?:好|是|可以|同意|确认|确定|继续|暂停|行|要|对|算了|等等|等一下|等一等|保存|退出|返回|取消|结束|完成|知道了|没错)[啦了吧啊吗的呀呢]*$/;
  return ![part.raw,part.text].some(text => protectedVoice(text) || reply.test(compactVoice(text)));
}

// Two low, broken phrases at stop may belong to *different* voices on a
// video. Each must independently match its own preceding pause, and every
// available transcript can veto removal. Never use an ASR language guess.
export function backgroundTailPair(previous,first,last,proofs) {
  if (!previous || literalCue.test(previous) || !/[。！!]$/.test(previous) ||
      /[？?：:]$|回答|回复|补充|原文|引用|朗读|接着说|下一句/.test(previous) ||
      first?.log?.boundary!=='pause' || last?.log?.boundary!=='stop' ||
      last.log.frame!==first.log.frame+1 || last.audioStartMs<first.audioEndMs ||
      last.audioEndMs-first.audioStartMs>6500 || !Array.isArray(proofs)) return false;
  for (const part of [first,last]) {
    const proof=proofs.find(row=>row?.frame===part.log.frame);
    if (proof?.detail!=='pausePair' || proof.reason!=='tail' || !proof.confirmed || !proof.shortCheck ||
        !(proof.windows===5 && proof.anchors>=2 && proof.anchors<=3 && proof.min>=-1000 &&
          proof.max>=proof.min && proof.max<250 && proof.backgroundMatch>=300 && proof.backgroundMatch<=1000 &&
          proof.gap>=2000 && part.log.duration>=768 && part.log.duration<=3000)) return false;
    const inferred=!/[？?]/.test(part.raw) && /^[你他她]没什么(?:太|很)$/.test(compactVoice(part.raw)) &&
      compactVoice(part.raw)===compactVoice(part.text);
    const fragments=[part.raw,inferred?part.text.replace(/？$/,''):part.text,part.heard,part.computer].filter(Boolean);
    if (!part.raw || !part.text || fragments.some(line=>{
      const words=compactVoice(line);
      // An isolated negative or a refusal is always meaningful. Only a
      // dangling degree modifier can relax the negation check.
      const rest=words.replace(/没什么(?:特别|太|很|多|大)/,'');
      return !/^[\u3400-\u9fff]{2,12}$/.test(words) || /[？?！!：:]/.test(line) ||
        protectedVoice(rest) || /请|帮|能否|要|希望|应该|需要|好|是|对|行|同意|确定|确认|继续|暂停|完成|退出|谢谢|刚才|再来|等|知道|补充|算了|可以|消息|错了|打开|修改|完了|结束|保存|再说|我想/.test(words);
    })) return false;
    if (![part.raw,part.text].some(line=>/^(?:因为|然后|所以|但是|于是|那我|他就|她就)|(?:太|很|有点|并|跟|把|这种|就是)$/.test(compactVoice(line)))) return false;
  }
  return true;
}

// A short final syllable is easy to confuse with a reply. Require a
// complete preceding statement, corroboration from the computer and a
// broken phrase. A real one-word answer, instruction or number stays.
function unfinishedAside(part,proof,previous) {
  const single=proof.anchors===1;
  if (proof.reason!=='tail' || proof.confirmed!==true || proof.windows!==4 ||
      !(proof.gap>=896 && proof.anchors>=1 && proof.anchors<=3 &&
        proof.min>=-1000 && proof.max>=proof.min && proof.max<(single?100:180) &&
        proof.backgroundMatch>=(single?620:560) && proof.backgroundMatch<=1000 &&
        proof.backgroundMatch-proof.max>=480) ||
      part.log?.boundary!=='stop' || !(part.log.duration>=384 && part.log.duration<1000) ||
      part.outcome!=='success' || !part.heard || !previous || !/[。！!]$/.test(previous.trim()) ||
      /[？?：:]|回答|回复|接着说|原样|请说/.test(previous) || literalCue.test(previous) ||
      quotedOrCode(part.raw+part.text+part.heard)) return false;
  const words=[part.raw,part.text,part.heard];
  if (words.some(s=>/[？?！!]/.test(s) || !/^[\u3400-\u9fff]{2,6}$/.test(compactVoice(s)))) return false;
  const [raw,text,heard]=words.map(compactVoice);
  if (text!==heard || raw===text || raw.at(-1)!==text.at(-1)) return false;
  // A negation on its own can be meaningful. Demand particularly clear
  // non-owner evidence, and never accept a predicate or a full answer.
  const unfinished=/^(?:这时|现在|那时|刚才|刚刚|然后|正在|接着|已经|还|再|又|就|才|正)(?:在|把|的|没)$/;
  return unfinished.test(raw) && unfinished.test(text) &&
    (!text.endsWith('没') || proof.max<0 && proof.backgroundMatch>=620);
}

// A new, very short distant speaker is only a hint until the microphone
// closes. A return to dictation, a requested quote, or a reply vetoes it.
export function isolatedTail(part,proof,previous,follows=false) {
  if (proof?.detail==='sequenceEnd') {
    if (!follows || proof.reason!=='tail' || !proof.confirmed || !proof.shortCheck ||
        !(proof.windows===3 && proof.anchors===3 && proof.min>=-1000 && proof.max>=proof.min &&
          proof.max<160 && proof.backgroundMatch>=380 && proof.backgroundMatch<=1000 &&
          proof.gap>=0 && proof.gap<=960 && part.log?.duration>=512 && part.log.duration<1000) ||
        part.log.boundary!=='stop' || part.outcome!=='success' || !part.heard) return false;
    const words=[part.raw,part.text,part.heard];
    if (words.some(s=>!/^[\u3400-\u9fff]{3,9}$/.test(compactVoice(s)) ||
        protectedVoice(s) || /[！!？?]|我|你|请|好|同意|确认|可以|继续|暂停|完成|保存|退出|等等|谢谢|需要/.test(s))) return false;
    const [raw,text,heard]=words.map(compactVoice);
    return raw.endsWith(text.slice(-2)) && heard===text && /^(?:他|她|它|这|那|当时|后来|还有|以及|和|跟)/.test(text);
  }
  if (proof?.detail==='endVoice') return unfinishedAside(part,proof,previous);
  const continuation=proof?.detail==='pauseVoice' && proof.windows>=4 && proof.gap>=3456 &&
    proof.backgroundMatch>=490 && proof.backgroundMatch<=1000 && proof.backgroundMatch-proof.max>=320 &&
    proof.max<270;
  if (proof?.reason!=='tail' || proof.confirmed!==true ||
      !(continuation || proof.detail==='tailVoice' && proof.max<200) ||
      !(proof.anchors>=2 && proof.windows>=3 && proof.gap>=2304 && proof.min>=-1000 &&
        proof.max>=proof.min) || !previous || literalCue.test(previous) ||
      /[？?：:]$/.test(previous.trim()) || quotedOrCode(part.raw+part.text)) return false;
  for (const line of [part.raw,part.text]) {
    const words=compactVoice(line);
    if (!/^[\u3400-\u9fff]{4,12}$/.test(words) ||
        /请|帮|我|你|需要|可以|好的|同意|确认|继续|暂停|结束|完成|保存|返回|退出|等等|重新|开始|允许|清空|打开|切换|改|提示|命令|还有|另外|补充|最后|一下|谢谢|[？?]/.test(line)) return false;
  }
  if (continuation && part.heard && (protectedVoice(part.heard) ||
      /[？?]|请|帮|我|你|需要|应该|确认|继续|暂停|结束|完成|保存|返回|退出/.test(part.heard))) return false;
  if (canOmitVoice(part,proof,previous,false)) return true;
  // Occasionally a clipped competing voice prefixes a fragment with
  // "不能". Require disagreement on that prefix, a common noun phrase
  // and unusually strong evidence of background continuity. Never
  // discard a standalone negative, command, reply, or numeric detail.
  if (!continuation || proof.anchors<3 || proof.max>=150 || proof.backgroundMatch-proof.max<400 ||
      part.outcome!=='success' || !part.heard || !/[。！!]$/.test(previous.trim())) return false;
  const raw=compactVoice(part.raw), heard=compactVoice(part.heard);
  const fragment=raw.match(/^不能[\u3400-\u9fff]{1,3}了([\u3400-\u9fff]{4,8})$/);
  if (raw!==compactVoice(part.text) || !fragment ||
      !/^[\u3400-\u9fff]{4,12}$/.test(heard) ||
      /请|帮|需要|必须|应该|立刻|推|删|发|关|开|动|改|用掉|做完|再做|执行|继续|取消|转账|付款|权限/.test(raw+heard) ||
      protectedVoice(raw.slice(2)+heard)) return false;
  const rest=fragment[1];
  return /(?:的是|就是|这个|那个)$/.test(rest) && heard.endsWith(rest.slice(0,-1));
}

// The join is private to the active recording. Only rejoin an actual
// sample boundary when a third, overlapping decode confirms both anchors.
export function finishPhoneText(text, joins, format = {}) {
  for (const { left, right, heard, row, restart, repair } of joins || []) {
    if (repair?.kind==='spelling' && format.autoClean!==false && format.autoFixTypos!==false &&
        format.autoPunctuation!==false && repair.frames.length>=3 && repair.frames.length<=7) {
      // Only touch the exact, uninterrupted sequence. A live editor may
      // use different paragraph separators from buffered dictation.
      const first=repair.frames[0];
      const start=text.indexOf(first);
      if (start<0 || text.lastIndexOf(first)!==start || quotedOrCode(text.slice(0,start))) continue;
      let end=start+first.length;
      for (const fragment of repair.frames.slice(1)) {
        const spacing=text.slice(end,end+3).match(/^[ \n]*/)[0];
        end+=spacing.length;
        if (!fragment || !text.startsWith(fragment,end)) { end=-1; break; }
        end+=fragment.length;
      }
      if (end>=0) {
        text=text.slice(0,start)+repair.replacement+text.slice(end);
        row.join='spelling';
      }
      continue;
    }
    if (repair && format.autoClean!==false && format.autoFixTypos!==false && !quotedOrCode(text) &&
        (!['version','port'].includes(repair.kind) || format.normalizeNumbers!==false)) {
      const key=left+(text.includes(left+'\n'+right)?'\n':'')+right;
      const at=text.indexOf(key);
      if (at>=0 && at===text.lastIndexOf(key)) {
        text=text.slice(0,at)+repair.replacement+text.slice(at+key.length);
        row.join=repair.kind;
        continue;
      }
    }
    if (format.autoClean !== false && format.autoFixTypos !== false && format.autoPunctuation !== false &&
        left && right && !quotedOrCode(text) && !/原文|示例|逐字|不|勿|禁止|没|如果|除非/.test(left) &&
        /(?:按钮|输入框|字体|文字|图标|背景|边框)的?颜[。，]?$/.test(left) &&
        /^(?:色|是)要?(?:改成|改为|设为|设置为)[红橙黄绿青蓝紫黑白灰粉]色(?:[，。！？]|$)/.test(right) &&
        (restart || /颜色(?:要)?(?:改|设)/.test(heard))) {
      const at = text.indexOf(left + right);
      if (at >= 0 && at === text.lastIndexOf(left + right)) {
        const cut = at + left.lastIndexOf('颜') + 1;
        text = text.slice(0,cut) + '色' + text.slice(at + left.length + 1);
        row.join = 'connected';
        continue;
      }
    }
    if (format.autoClean === false || !heard || heard.length > 100 || !left || !right) continue;
    if (quotedOrCode(text)) continue;
    const suffix = left.match(/([\u3400-\u9fff]{5,14})([。，]?)$/);
    const prefix = right.match(/^[\u3400-\u9fff]{5,14}/)?.[0];
    const protectedJoin = value => guardedWords.test(value.replaceAll('识别','识'));
    if (suffix && prefix && !protectedJoin(suffix[1]) && !protectedJoin(prefix)) {
      // Re-decoding both sides must contain the overlap exactly once.
      // A repeat spoken twice, or an ambiguous location, is intentional.
      let fixed = false;
      for (let size=Math.min(8,suffix[1].length-3,prefix.length-3);size>=2;size--) {
        const overlap = prefix.slice(0,size);
        if (!suffix[1].endsWith(overlap) || /^(?:看看|谢谢|试试|说说|想想|等等|慢慢|刚刚|大家)$/.test(overlap)) continue;
        const key = suffix[1].slice(-size-3)+prefix.slice(size,size+3);
        const pos = text.indexOf(suffix[0]+prefix);
        if (pos < 0 || pos !== text.lastIndexOf(suffix[0]+prefix) || heard.indexOf(key) < 0 ||
            heard.indexOf(key) !== heard.lastIndexOf(key) || compactVoice(heard).includes(overlap+overlap)) break;
        const at = pos + suffix[1].length;
        text = text.slice(0,at) + text.slice(at + suffix[2].length + size);
        row.join = 'echo';
        fixed = true;
        break;
      }
      if (fixed) continue;
    }
    const a = left.match(/([\u3400-\u9fff]{3,5})([。？，]?)$/);
    const b = right.match(/^[\u3400-\u9fff]{4,6}/)?.[0];
    if (!a || !b || guardedWords.test(a[1]+b)) continue;
    const evidence = compactVoice(heard);
    const end = a[1].slice(-3), start = b.slice(0,4);
    const echo = end.at(-1) === start[0] || /^(留流|流留|接结|结接|式是|是式|字自|自字)$/.test(end.at(-1)+start[0]);
    const key = end + start.slice(1);
    const match = end + start;
    const remove = echo && !evidence.includes(match) && evidence.includes(key) &&
      evidence.indexOf(key) === evidence.lastIndexOf(key) && !/(看看|试试|想想|等等|说说|谢谢|慢慢|刚刚|常常|大家)$/.test(end+start[0]);
    if (!remove && (echo || !a[2] || !evidence.includes(match))) continue;
    // Do not turn a real question or a deliberate repeat into a statement.
    if (/[吗呢吧]$/.test(end) || !heard.includes(remove ? key : match)) continue;
    const position = text.indexOf(a[0] + b);
    if (position < 0 || position !== text.lastIndexOf(a[0] + b)) continue;
    const cut = position + a[1].length;
    text = text.slice(0,cut) + text.slice(cut + a[2].length + Number(remove));
    row.join = remove ? 'echo' : 'connected';
  }
  return formatPhoneParagraphs(repairPauseText(contextualDraft(text,format), format), format);
}
function repeatedAudio(previous, event) {
  if (!previous || !event.text || event.text.length > 6000) return;
  const current = compactVoice(event.text);
  if (current.length < 10 || !compactVoice(previous.raw).endsWith(current)) return;
  const { audioStartMs: a, audioEndMs: b } = previous;
  const { audioStartMs: c, audioEndMs: d } = event;
  if (![a,b,c,d].every(n => Number.isSafeInteger(n) && n >= 0) ||
      b <= a || d - c < 480 || c < a || d > b + 64 || (Math.min(b,d) - c) / (d-c) < .95) return 'retained';
  return 'replayed';
}

// A new PC result sometimes includes a long prefix already confirmed by
// both the phone and the previous sentence. Never remove a spoken repeat
// in the current phone draft, or rewrite a command based on overlap.
function trimReviewEcho(previous, draft, candidate) {
  if (!previous || !draft || !candidate || candidate.length > 6000) return candidate;
  const intro = compactVoice(draft).slice(0, 10);
  if (!/^[\u3400-\u9fff]{10}$/.test(intro)) return candidate;
  const incoming = compactVoice(candidate);
  const split = incoming.indexOf(intro);
  if (split < 10 || split > 240 || split !== incoming.lastIndexOf(intro)) return candidate;
  const prefix = incoming.slice(0,split);
  if (!compactVoice(previous).endsWith(prefix) || compactVoice(draft).includes(prefix) ||
      !/^[\u3400-\u9fff]+$/.test(prefix) || /禁止|删除|提交|推送|执行|不要|不对|别再|切勿|[“”「」"'`]/.test(candidate)) return candidate;
  const at = candidate.indexOf(intro.slice(0,4));
  if (at < 0 || compactVoice(candidate.slice(0,at)) !== prefix) return candidate;
  return candidate.slice(at);
}

// Adapt native utterance ids to the same range updates as desktop streams.
// Delayed corrections can only replace their own still-unchanged segment.
export async function listenOnPhone(android, settings, session, format, message, streamFactory=streamPhoneAudio) {
  if (settings.model === 'morai-lite') settings = {
    ...settings, mode:'fast', share:false, canShare:()=>false, livePcm:false,
    speakerCheck:false, speakerFilter:false, provider:''
  };
  const { mode, model, share, canShare } = settings;
  const focus = ['near', 'strong'].includes(settings.focus) ? settings.focus : 'standard';
  const { signal } = session.controller;
  const whole = session.deliveryMode === 'whole';
  const parts = new Map(), pending = new Set();
  const log = [];
  let removedRepeats = 0, retainedRepeats = 0;
  const note = (event, repeat) => {
    const { frame, audioStartMs, audioEndMs, gap } = event;
    const row = { frame, gap, duration: audioEndMs - audioStartMs, rawSize: event.text?.length, repeat,
      boundary: event.boundary };
    if (log.length === 32) log.shift();
    log.push(row);
    return row;
  };
  const stats = {};
  const join = (key, omit) => [...parts].filter(([frame]) => !omit?.has(frame))
    .map(([, p]) => (p.paragraphBreak ? '\n' : '') + p[key]).join('');
  let partial = '';
  if (whole) session.bufferedVoice = () => join('text') + partial;
  const legacy = new AbortController();
  const cancelLegacy = () => legacy.abort();
  signal.addEventListener('abort', cancelLegacy, { once: true });
  let deadline, lastFrame = 0;
  let last, capture, limited = false, degraded = ['paired', 'enhanced'].includes(mode) && !share;
  // Keep live counters available if a WebView lifecycle event interrupts native capture.
  if (session.timing) session.timing.capture = { focus, review: stats };

  const paragraph = event => shouldStartNewParagraph(event.text, {
    hasPrevious: !!last, previousText: last?.raw, pauseGapMs: event.gap, autoFormat: format?.autoFormat
  });
  function clean(value) {
    const text = polishTranscript(model === 'morai-lite' ? liteCorrect(value, format) : value, format);
    return format?.autoPunctuation === false || !text ? text : applyFallbackPunctuation(text);
  }
  function revise(frame, candidate, elapsed, replay, probe, phrase, provisional=false) {
    const part = parts.get(frame);
    if (!part || !candidate || signal.aborted || session.manualEdited) return;
    let next = clean(candidate);
    // A streaming-only response is a peer hypothesis, not a verified
    // correction. It may punctuate equivalent words but not substitute a
    // name, clip a noun or supply evidence for later numeric repairs.
    if (provisional) {
      const plain=s=>s.replace(/[\s，。！？、；,!?;]/g,'').replace(/\.$/,'');
      if (plain(part.text)!==plain(next) || revisionGuard(part.text,next)) {
        part.log.decision='draft';
        part.log.result='guarded';
        part.log.revisionMs=elapsed;
        return;
      }
      replay=probe=phrase=undefined;
      next=part.text.replace(/[，。！？,.!?]*$/,next.match(/[。？！.!?]$/)?.[0]||part.text.match(/[。？！.!?]$/)?.[0]||'');
    }
    if (format?.autoClean !== false && part.previous) {
      const separate = trimReviewEcho(part.previous, part.text, next);
      if (next !== separate) {
        if (part.log.repeat !== 'review') removedRepeats++;
        part.log.repeat = 'review';
        next = separate;
      }
    }
    if (format?.autoClean !== false && part.previous && !part.paragraphBreak) {
      // A PC pass can include a repeated lead-in. Require the previous
      // suffix and the current phone draft to agree on both sides of it.
      const intro = part.text.match(/^[\u3400-\u9fff]{4,}/)?.[0].slice(0, 4);
      const split = intro ? next.indexOf(intro) : -1;
      if (split >= 5 && split <= 36) {
        const echo = next.slice(0, split).replace(/[，。！？]+$/, '');
        if (/^[\u3400-\u9fff]{5,}$/.test(echo) && part.previous.replace(/[，。！？]+$/, '').endsWith(echo)) next = next.slice(split);
      }
    }
    const restored = replay && recoveryPlan(part.text, next, {
      confirmRestart: format?.autoClean !== false, normalizeNumbers: format?.normalizeNumbers
    })?.apply(replay);
    if (replay && next.length<=100) part.proposal=next;
    const portConflict=conflictingPort(part.text,restored,probe);
    let baseline = !portConflict && restored && restored !== part.text ? clean(restored) : part.text;
    if (replay && format?.autoClean!==false && format?.autoFixTypos!==false) {
      const completed=recoverPhoneEnding(baseline,replay);
      if (completed!==baseline) {
        baseline=completed;
        part.log.ending='restored';
      }
    }
    if (replay && format?.autoFixTypos!==false) {
      const confirmed=confirmedSpeechTerms(baseline,replay);
      if (confirmed!==baseline && !revisionGuard(confirmed,replay)) baseline=confirmed;
    }
    // A shorter late pass alone is insufficient evidence for dropping a
    // recognized operation from an otherwise identical phrase.
    const missing = /(?:识别|转写|纠错|复核|保存|下载|上传)完成/.test(baseline) &&
      !/(?:识别|转写|纠错|复核|保存|下载|上传)完成/.test(next) && next.includes('完成');
    const clipped = part.log.ending === 'restored' && !compactVoice(next).endsWith(compactVoice(baseline).slice(-4));
    const previous=parts.get(frame-1)?.text || '';
    const following=parts.get(frame+1)?.raw || '';
    // Across a discarded noise frame use only the preceding parameter
    // label for a short time. Never bridge its audio or edit either frame.
    const earlier=parts.get(frame-2);
    const gap=part.audioStartMs-earlier?.audioEndMs;
    const priorField=!previous && gap>=0 && gap<=2200 && earlier?.outcome==='success' ? earlier.text : '';
    const choice=arbitrateSpeech(baseline,{candidate:next,heard:replay,context:part.context,previous,following,phrase,priorField,
      raw:part.log.ending==='restored'?recoverPhoneEnding(part.raw,replay||part.tailCheck):part.raw},format);
    const local=choice || consensusPhrases(baseline,{computer:candidate,heard:replay,phrase,previous},format);
    const checked = local.decision ? local.text :
      missing || clipped || !consistentIntent(baseline,next) ? baseline : checkTranscriptRevision(baseline, next, format) || baseline;
    if (local.decision) {
      part.log.decision=local.decision;
      if (local.text!==baseline) stats.localEdits=(stats.localEdits||0)+1;
    }
    const numbers=reviewNumbers(checked,{computer:candidate,heard:replay,probe},format);
    if (portConflict || numbers.choices.some(c=>c.candidates.length)) part.log.numeric='disputed';
    else if (numbers.repairs.length) part.log.numeric='repaired';
    const text=numbers.text;
    part.numberChoices=numbers.choices;
    if (numbers.repairs.length) stats.repairedNumbers=(stats.repairedNumbers||0)+numbers.repairs.length;
    if (!text) return;
    part.log.revisionMs = elapsed;
    part.log.result = text === part.text ? next === text ? 'same' : 'guarded' :
      text !== next && text !== baseline ? 'partial' : 'revised';
    part.log.guard = ['guarded','partial'].includes(part.log.result) ?
      (missing || clipped ? 'tail' : revisionGuard(baseline,next) || (choice?.vote==='phone' ? 'term' : local.decision ? 'context' : 'tail')) : undefined;
    // Count once per accepted frame. Equality and model choice are distinct
    // from ground-truth recognition accuracy.
    if (part.outcome==='success') {
      const equal=(a,b)=>compactVoice(a).toLowerCase()===compactVoice(b).toLowerCase();
      const vote=choice?.vote || (equal(part.text,next) && equal(text,next) ? 'same' :
        equal(text,part.text) ? 'phone' : equal(text,next) ? 'computer' : 'partial');
      part.log.vote=vote;
      const counts=stats.votes ||= {};
      counts[vote]=(counts[vote]||0)+1;
      if (choice?.vote==='phone' && !equal(part.text,next)) counts.protected=(counts.protected||0)+1;
      if (replay) {
        counts.heard=(counts.heard||0)+1;
        if (equal(text,clean(replay))) counts.matched=(counts.matched||0)+1;
      }
    }
    part.log.finalSize = text.length;
    part.text = text;
    if (!whole) message({ type: 'revision', text, frame, elapsed });
    session.checkpoint?.();
  }
  const live = share && settings.livePcm ? streamFactory(settings, session.terms?.context, signal, result => {
    const part = parts.get(result.frame);
    const provisional=result.skipped || result.degraded || result.timedOut || result.tailDraft;
    if (part && typeof result.text === 'string' && result.text.length<=6000) part.computer=result.text;
    if (part && !provisional && typeof result.replay === 'string' && result.replay.length<=6000) part.heard=result.replay;
    if (part && result.contextState) {
      part.log.contextState=result.contextState;
      part.log.contextMs=result.contextMs;
      if (!result.timedOut && !result.tailDraft && !result.degraded && !result.skipped &&
          typeof result.contextReplay==='string' && result.contextReplay.length<=240 && result.contextReplay.trim()) {
        part.context=result.contextReplay;
        stats.contextChecks=(stats.contextChecks||0)+1;
      } else stats.contextSkipped=(stats.contextSkipped||0)+1;
    }
    const phrase=typeof result.phraseProbe==='string' && result.phraseProbe.length<=160 ? result.phraseProbe : undefined;
    if (phrase && part) {
      stats.phraseProbes=(stats.phraseProbes||0)+1;
    }
    const probe=typeof result.numericProbe==='string' && result.numericProbe.length<=160 ? result.numericProbe : undefined;
    if (probe && part) {
      stats.numberProbes=(stats.numberProbes||0)+1;
    }
    if (result.prefixes>0) stats.earlyParts=(stats.earlyParts||0)+1;
    if (!part || !result.text?.trim() || result.degraded || result.timedOut) degraded = true;
    if (part) part.outcome = result.timedOut ? 'timeout' : result.skipped ? 'skipped' :
      !result.degraded && result.text?.trim() ? 'success' : 'fallback';
    if (result.prefetched === true) stats.prefetched = (stats.prefetched || 0) + 1;
    if (part && result.text && !result.tailDraft && !result.timedOut)
      revise(result.frame, result.text, Math.round(performance.now() - part.start), part.heard, probe, phrase,provisional);
  }, (frame, reason) => {
    degraded = true;
    if (parts.has(frame)) parts.get(frame).outcome = reason;
  }, stats, (connected, congested) => message({ type: 'reviewConnection', connected, congested }),
  (frame, metrics) => { if (parts.has(frame)) Object.assign(parts.get(frame).log, metrics); }) : null;
  try {
    capture = await android.listenLocal({ mode, model, focus, share, livePcm: !!live,
      speakerCheck: settings.speakerCheck === true, speakerFilter: settings.speakerCheck === true && settings.speakerFilter === true,
      hotwords: session.terms?.words || [],
      punctuate: !share && format?.autoPunctuation !== false }, event => {
      if (signal.aborted) return;
      if (event.type === 'partial' || event.type === 'pcm' || event.type === 'backlog') session.quietEndpointAt = null;
      if (event.type === 'pcm' || event.type === 'discard') {
        if (live) live.push(event);
      } else if (event.type === 'ready') {
        if (session.timing) session.timing.readyMs = elapsed(session.timing.start);
        limited = event.limited;
        degraded ||= mode === 'balanced' && !event.refine;
        message({ type: 'ready', pauseRefine: true, limited, degraded });
      } else if (event.type === 'backlog' || event.type === 'caughtUp' || event.type === 'captureLimit') {
        message({ type: event.type, loading: event.loading });
      } else if (event.type === 'limited') {
        limited = true;
        message({ type: 'limited' });
      } else if (event.type === 'partial') {
        partial = event.text || '';
        if (!whole) message({ type: 'partial', text: event.text, paragraphBreak: paragraph(event) });
      } else if (event.type === 'final') {
        const frame = event.frame;
        if (!Number.isSafeInteger(frame) || frame <= lastFrame) return;
        lastFrame = frame;
        session.quietEndpointAt = event.quiet >= 512 ? performance.now() : null;
        partial = '';
        const repeat = repeatedAudio(last, event);
        const row = note(event, repeat);
        if (repeat === 'replayed') {
          removedRepeats++;
          live?.push({type:'discard',frame});
          if (!whole) message({type:'partial',text:''});
          return;
        }
        if (repeat === 'retained') retainedRepeats++;
        let draft = event.text;
        if (!session.manualEdited && typeof event.tailCheck === 'string' &&
            format?.autoClean !== false && format?.autoFixTypos !== false) {
          draft = recoverPhoneEnding(event.text,event.tailCheck);
          row.ending = draft === event.text ? 'kept' : 'restored';
        }
        const part = { log: row, audioStartMs: event.audioStartMs, audioEndMs: event.audioEndMs,
          start: performance.now() - (event.quiet || 0), raw: event.text, text: clean(draft), previous: last?.text, paragraphBreak: paragraph(event) };
        if (!part.text) {
          live?.push({ type: 'discard', frame });
          if (!whole) message({ type: 'partial', text: '' });
          return;
        }
        if (last && !part.paragraphBreak &&
            ['limit','valley','speaker'].includes(last.log.boundary) && event.gap <= 96 &&
            last.log.frame === frame-1 && Number.isSafeInteger(event.audioStartMs) &&
            Math.abs(last.audioEndMs-event.audioStartMs) <= 96) {
          if (typeof event.bridge === 'string' && event.bridge.length <= 100) part.bridge = event.bridge;
          part.restart = /^(?:色|是)要?(?:改成|改为|设为|设置为)[红橙黄绿青蓝紫黑白灰粉]色[，。,\s]*(?:不对|我?说错了)[，。,\s]*(?:改成|改为|设为|设置为)[红橙黄绿青蓝紫黑白灰粉]色[。！]?$/.test(event.text);
          if (part.bridge) row.join = 'kept';
        }
        row.finalSize = part.text.length;
        last = part;
        parts.set(frame, part);
        if (!whole) message({ type: 'final', frame, text: part.text, original: part.raw, paragraphBreak: part.paragraphBreak });
        session.checkpoint?.();
        if (live) { live.push(event); return; }
        if (share && canShare() && event.audio && !session.manualEdited && pending.size < 2) {
          const start = performance.now();
          // Older hosts use one connection per utterance. Keep two independent
          // requests at most so a stalled one cannot block the next sentence.
          const task = verifyPhoneSegment(event.audio, session.terms?.context, canShare, legacy.signal, stats,
            () => { part.outcome = 'timeout'; })
            .then(result => {
              if (result?.text?.trim() && canShare()) {
                part.outcome = 'success';
                revise(frame, result.text, Math.round(performance.now() - start) + (event.quiet || 0), result.replay);
              } else {
                part.outcome ||= legacy.signal.aborted && stats.timeout === 'tail' ? 'timeout' : 'fallback';
                degraded = true;
              }
            }).catch(() => { degraded = true; }).finally(() => pending.delete(task));
          pending.add(task);
        } else if (share) degraded = true;
      } else if (event.type === 'revision') revise(event.frame, event.text, event.elapsed, event.replay);
    });
    if (session.timing) {
      const { filteredFrames, speakerCuts, ...measurements } = capture || {};
      session.timing.capture = { ...measurements, review: stats, speakerCheck: settings.speakerCheck === true };
    }
    const drained = performance.now();
    if (session.stopRequestedAt != null) stats.phoneMs = elapsed(session.stopRequestedAt);
    if (session.manualEdited || signal.aborted) {
      live?.close();
      cancelLegacy();
    } else if (live) {
      await live.finish();
    } else if (pending.size) {
      deadline = setTimeout(() => { stats.timeout = 'tail'; cancelLegacy(); }, REVIEW_TAIL_MS);
      await Promise.all(pending);
    }
    if (share) {
      stats.waitMs = elapsed(drained);
      // Count once per nonempty native final, including missed or refused
      // frames. Receipt and acceptance of a proposed edit are separate.
      const outcomes = [...parts.values()].map(part => part.outcome);
      const count = outcome => outcomes.filter(value => value === outcome).length;
      const success = count('success'), timeout = count('timeout'), skipped = count('skipped');
      stats.segments = { total: parts.size, success, timeout, skipped, fallback: parts.size - success - timeout - skipped };
    }
    capture = { ...capture, review: stats, speakerCheck: settings.speakerCheck === true };
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', cancelLegacy);
    cancelLegacy();
    live?.close();
  }
  if (signal.aborted) return;
  const original = join('raw');
  const { filteredFrames, speakerCuts, ...timing } = capture;
  timing.removedRepeats = removedRepeats;
  timing.retainedRepeats = retainedRepeats;
  timing.segmentLog = log;
  for (const row of log) {
    const part = parts.get(row.frame);
    if (part) row.review = part.outcome;
  }
  const omit = new Set(), patches = [], resumptions = new Map();
  let candidates = 0;
  if (settings.speakerCheck && settings.speakerFilter && original.length <= 6000) {
    const first = parts.keys().next().value;
    const groups = new Map();
    for (const cut of Array.isArray(speakerCuts) ? speakerCuts : []) {
      if (!parts.has(cut?.frame)) continue;
      if (!groups.has(cut.frame)) groups.set(cut.frame, []);
      groups.get(cut.frame).push(cut);
    }
    const frames = new Set(Array.isArray(filteredFrames) ? filteredFrames.filter(id => id !== first && parts.has(id)) : []);
    const proofs=new Map((Array.isArray(timing.speakerLog)?timing.speakerLog:[]).map(p=>[p.frame,p]));
    if (focus==='strong') for (const [id,p] of proofs) {
      if (p.reason==='interlude' && id!==first && parts.has(id)) frames.add(id);
    }
    const lastId=[...parts.keys()].at(-1);
    const tail=Array.isArray(timing.speakerLog) && timing.speakerLog.find(row=>row.frame===lastId &&
      row.reason==='tail' && row.detail!=='pausePair');
    const priorTail=parts.get(lastId-1) || (tail?.detail==='endVoice' && parts.get(lastId-2));
    if (tail && lastId!==first && priorTail) frames.add(lastId);
    candidates = frames.size + [...groups.values()].reduce((sum, list) => sum + list.length, 0);
    if (!session.manualEdited && (!whole || session.canRestore?.(original))) {
      if (focus==='strong' && backgroundTailPair(parts.get(lastId-2)?.text,parts.get(lastId-1),parts.get(lastId),timing.speakerLog)) {
        for (const id of [lastId-1,lastId]) {
          if (!frames.has(id)) candidates++;
          frames.add(id);
          omit.add(id);
        }
      }
      const evidence = new Map((Array.isArray(timing.speakerLog) ? timing.speakerLog : [])
        .filter(row => row?.reason === 'candidate' && row.confirmed === true).map(row => [row.frame,row]));
      for (const frame of [...frames].sort((a,b)=>a-b)) {
        if (omit.has(frame)) continue;
        const part = parts.get(frame);
        if (proofs.get(frame)?.reason==='interlude') {
          const result=focus==='strong' && checkInterlude(parts,proofs,frame,format);
          if (result && !frames.has(frame-1) && !frames.has(frame+1) && !groups.has(frame-1) && !groups.has(frame+1)) {
            omit.add(frame);
            if (result.repair) resumptions.set(frame+1,result.repair);
          } else part.log.filter='shortKeep';
          continue;
        }
        const prior = parts.get(frame-1)?.text ?? part.previous ?? '';
        if (frame===lastId && tail ? priorTail && isolatedTail(part,tail,priorTail.text,omit.has(frame-1)) :
            canOmitVoice(part,evidence.get(frame),prior,omit.has(frame-1))) omit.add(frame);
        else part.log.filter = 'protected';
      }
      for (const [frame, cuts] of groups) {
        if (omit.has(frame)) continue;
        const part = parts.get(frame);
        const previous=parts.get(frame-1)?.text ?? part.previous ?? '';
        const patch = cuts.some(c=>c.quiet) ?
          removeQuietPassages(part,cuts.filter(c=>c.quiet),previous) :
          removeSpeakerInserts(part.raw,part.text,cuts,previous);
        if (!patch.removed) { part.log.filter = 'text'; continue; }
        // Recompute an inferred question mark if the only question was
        // the removed aside. Never change a mark returned by the recognizer.
        if (format?.autoPunctuation !== false && !part.log.result && !/[。！？.!?]$/.test(part.raw.trim()) &&
            patch.text.endsWith('？')) patch.text = applyFallbackPunctuation(patch.text.slice(0,-1));
        part.log.filter = whole ? 'cut' : 'pending';
        patches.push({ frame, before: part.text, ...patch });
        if (whole) part.text = patch.text;
      }
    }
    for (const row of log) {
      if (frames.has(row.frame) && !row.filter) row.filter = whole && omit.has(row.frame) ? 'cut' : 'pending';
      if (groups.has(row.frame) && !row.filter) row.filter = 'pending';
    }
  }
  if (settings.speakerFilter) {
    if (Array.isArray(timing.speakerLog)) timing.speakerSequences=timing.speakerLog.filter(row=>row?.detail==='sequence').length;
    timing.speakerCandidates = candidates;
    timing.speakerPartial = whole ? patches.reduce((n, x) => n + x.removed, 0) : 0;
    timing.speakerFiltered = whole ? omit.size + timing.speakerPartial : 0;
  }
  const joins = [];
  if (!session.manualEdited && original.length <= 6000) {
    // Live delivery applies patches before joins. Use their new values
    // for matching without changing the saved pre-patch phone evidence.
    const effective=new Map(parts);
    if (!whole) for (const patch of patches)
      effective.set(patch.frame,{...parts.get(patch.frame),text:patch.text});
    const joined=new Set();
    for (const [id,repair] of resumptions) {
      const right=effective.get(id);
      joins.push({left:effective.get(id-2).text,right:right.text,repair,row:right.log});
      joined.add(id-2);
      joined.add(id);
    }
    for (const [frame,part] of effective) {
      const repair=spellingRestart(effective,frame,format);
      if (!repair || whole && !session.canRestore?.(original)) continue;
      const ids=repair.frames.map((_,i)=>frame-i);
      if (ids.some(id=>omit.has(id) || joined.has(id))) continue;
      for (const id of ids) joined.add(id);
      joins.push({repair,row:part.log});
    }
    for (const [frame,part] of effective) {
      if (omit.has(frame) || omit.has(frame-1)) continue;
      const priorId=parts.has(frame-1)?frame-1:frame-2;
      if (joined.has(frame) || joined.has(priorId)) continue;
      const prev=effective.get(priorId);
      if (omit.has(priorId)) continue;
      const series=!omit.has(priorId-1) && retrySeries(effective.get(priorId-1),prev,part,format);
      if (!series && priorId!==frame-1) continue;
      const repair=series || adjacentRepair(prev,part,format);
      if (['restart','port','modifier','resume'].includes(repair?.kind) && whole && !session.canRestore?.(original)) continue;
      if (!part.bridge && !part.restart && !repair) continue;
      joins.push({ left: prev?.text, right: part.text, heard: part.bridge, restart: part.restart, repair, row: part.log });
    }
  }
  if (whole && parts.size) message({ type: 'final', text: finishPhoneText(join('text', omit), joins, format), whole: true });
  if (!session.manualEdited) session.numberChoices=[...parts].flatMap(([id,p])=>omit.has(id)?[]:p.numberChoices||[]);
  message({ type: 'done', original, degraded, limited, capture: timing, omit: [...omit], patches, joins });
  return parts;
}
