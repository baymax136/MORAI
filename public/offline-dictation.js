import { listenOnPhone, finishPhoneText, phoneModels } from './phone-speech.js?v=voice-center-4';

// Independent of sessions, project terms, server settings and relay credentials.
// Only the native recognizer and the on-device text formatter see this draft.
export function installOfflineDictation({ android, phone, copyText, focus }) {
  if (!phone || !android?.listenLocal) return;
  const el = id => document.getElementById('offline-' + id);
  const dialog = el('dictation'), editor = el('text'), record = el('record');
  const selector = el('model'), undo = el('undo'), status = el('status');
  const packs = document.getElementById('phone-speech-packs');
  const progress = document.getElementById('phone-speech-status');
  const home = packs.parentElement;
  let active, system = false, prior, generation = 0, remembered = '', wasOpen;
  const tell = text => { status.textContent = text; };
  function controls() {
    editor.readOnly = selector.disabled = Boolean(active);
    el('copy').disabled = el('clear').disabled = Boolean(active) || !editor.value.trim();
    record.disabled = active ? !active.started || active.stopping : !selector.value;
    record.textContent = !active ? '开始听写' : active.stopping ? '正在整理…' : active.started ? '结束听写' : '正在准备…';
    record.setAttribute('aria-pressed', String(Boolean(active)));
    undo.hidden = Boolean(active) || !prior || prior.after !== editor.value;
  }
  function models() {
    if (!dialog.open || active) return;
    const state = phone.status, available = [];
    const has = id => state?.models.some(model => model.id === id && model.installed);
    if (state && (!state.engine || state.engine.installed && state.engine.supported !== false)) {
      for (const id of ['morai-lite', 'xasr160', 'zipformer', 'xasr480', 'paraformer']) {
        if (!has(id)) continue;
        const label = (id === 'morai-lite' || id === 'xasr160' ? '低 · ' : '中 · ') + phoneModels[id];
        available.push(new Option(label, id));
        if (id !== 'morai-lite' && has('sensevoice'))
          available.push(new Option('高 · ' + phoneModels[id] + ' + SenseVoice', id + ':balanced'));
      }
    }
    if (system) available.push(new Option('安卓系统离线听写', 'system'));
    selector.replaceChildren(...available);
    if (available.some(row => row.value === remembered)) selector.value = remembered;
    if (!available.length) {
      selector.add(new Option('需要本机识别模型', ''));
      packs.open = true;
      tell('请先联网下载离线引擎和一个流式模型，或导入已准备好的模型。');
    } else if (!editor.value) tell('准备就绪。点开始后说话，停顿或点结束完成。');
    controls();
  }
  async function open() {
    if (dialog.open) return;
    const current = ++generation;
    wasOpen = packs.open;
    el('downloads').append(packs, progress);
    dialog.showModal();
    tell('正在检查本机语音组件…');
    controls();
    const [ok] = await Promise.all([
      android.dictationAvailable().catch(() => false),
      phone.refreshModels().catch(() => {})
    ]);
    if (generation !== current || !dialog.open) return;
    system = ok && Boolean(android.dictate);
    models();
  }
  function stop(session, cancel) {
    if (!session || active !== session) return;
    clearTimeout(session.silence);
    if (cancel) {
      session.controller.abort();
      active = null;
      // A partial draft has not passed final recognition. Do not append it.
      editor.value = session.before;
      tell('本次录音已取消。');
    }
    if (session.started && (!session.stopping || cancel)) {
      session.stopping = true;
      void android.stopDictation(cancel).catch(error => {
        if (active !== session) return;
        session.stopping = false;
        tell(error.message || '未能结束听写，请重试。');
        controls();
      });
    }
    controls();
  }
  async function begin() {
    if (active || !selector.value || !dialog.open) return;
    const [model, mode = 'fast'] = selector.value.split(':');
    const session = active = { controller: new AbortController(), deliveryMode: 'hybrid', before: editor.value };
    const prefix = session.before && !session.before.endsWith('\n') ? session.before+'\n' : session.before;
    const parts = new Map();
    const render = text => {
      if (active !== session) return;
      editor.value = text ? prefix+text : session.before;
      editor.scrollTop = editor.scrollHeight;
      controls();
    };
    const body = () => [...parts.values()].map(p => (p.paragraphBreak ? '\n' : '') + p.text).join('');
    const format = { autoClean: true, autoFixTypos: true, normalizeNumbers: true, autoPunctuation: true, autoFormat: true };
    controls();
    try {
      const allowed = await android.allowDictation();
      if (active !== session || !dialog.open) return;
      if (!allowed) throw Error('请允许麦克风权限后再开始听写。');
      tell('正在听写，文字仅在本机处理。');
      session.started = true;
      controls();
      if (model === 'system') {
        const text = await android.dictate({ partial: render, hotwords: [] });
        if (active !== session) return;
        render(text);
        tell(text ? '已完成系统离线听写。' : '没有听清，请再试一次。');
      } else {
        await listenOnPhone(android, { model, mode, focus: focus?.(), share: false, livePcm: false,
          canShare: () => false, provider: '', speakerCheck: false, speakerFilter: false }, session, format, message => {
          if (active !== session || !dialog.open) return;
          if (message.type === 'partial' || message.type === 'backlog') clearTimeout(session.silence);
          if (message.type === 'partial') render(body() + (message.paragraphBreak ? '\n' : '') + message.text);
          if (message.type === 'final' || message.type === 'revision') {
            const old = parts.get(message.frame);
            if (message.type === 'revision' && !old) return;
            parts.set(message.frame, { ...old, ...message });
            render(body());
            if (message.type === 'final' && session.quietEndpointAt != null && !session.stopping) {
              clearTimeout(session.silence);
              session.silence = setTimeout(() => {
                if (session.quietEndpointAt != null) stop(session, false);
              }, 2300);
            }
          }
          if (message.type === 'done') {
            const output = finishPhoneText(body(), message.joins, format);
            render(output);
            if (message.original && output && message.original !== output)
              prior = { before: prefix+message.original, after: editor.value };
            tell(!output ? '没有听清，请再试一次。' : message.degraded || message.limited
              ? '已保留手机识别结果，当前未完成全部精修。' : '本机听写完成，可以继续编辑或追加。');
          }
        });
      }
    } catch (error) {
      if (session !== active) return;
      render(body());
      tell((error.message || '离线听写中断。') + (parts.size ? ' 已保留识别完成的部分。' : ''));
    } finally {
      clearTimeout(session.silence);
      if (active === session) {
        active = null;
        controls();
      }
    }
  }

  el('open').hidden = false;
  el('open').addEventListener('click', open);
  document.getElementById('phone-open-note').addEventListener('click', open);
  document.getElementById('phone-speech').addEventListener('morai:models', models);
  selector.addEventListener('change', () => { remembered = selector.value; });
  record.addEventListener('click', () => active ? stop(active, false) : void begin());
  el('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    generation++;
    stop(active, true);
    home.append(packs, progress);
    packs.open = wasOpen;
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(active, true); });
  window.addEventListener('pagehide', () => stop(active, true));
  editor.addEventListener('input', () => { prior = null; controls(); });
  el('copy').addEventListener('click', async () => {
    try { await copyText(editor.value); tell('已复制。'); }
    catch { tell('复制失败，请长按文字选择。'); }
  });
  undo.addEventListener('click', () => {
    if (!active && prior && prior.after === editor.value) {
      editor.value = prior.before;
      prior = null;
      controls();
      tell('已恢复。');
    }
  });
  el('clear').addEventListener('click', () => {
    if (active || !editor.value) return;
    prior = { before: editor.value, after: '' };
    editor.value = '';
    controls();
    tell('已清空，可恢复原文。');
  });
}
