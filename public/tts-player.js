import { localizeError, localizeErrorMessage } from './error-text.js';

export function cleanTextForSpeech(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/\r\n?/g, '\n');
  text = text.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, '。略过表格。');
  text = text.replace(/^[^\n|]*\|[^\n]*\n[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*\|[ \t:|-]+(?:\n(?=[^\n]*\|)[^\n]+)*/gm, '。略过表格。');
  text = text.replace(/^(?:[ \t]*\|[^\n]+\|[ \t]*(?:\n|$))+/gm, '。略过表格。');
  text = text.replace(/(?:data:[\w.+/-]+;base64,\S+|\b[A-Za-z0-9+/]{256,}={0,2})/g, '。');
  text = text.replace(/```[\s\S]*?```/g, '，此处略过代码块，');
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  text = text.replace(/\b(?:https?|file):\/\/[^\s)>]+/gi, '');
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/^>\s?/gm, '');
  text = text.replace(/^\s*[-*+]\s+/gm, '');
  text = text.replace(/^\s*\|?[-:| ]+\|?\s*$/gm, '');
  text = text.replace(/\|/g, '，');
  text = text.replace(/[*_~]+/g, '');
  text = text.replace(/<[^>]+>/g, '');
  return text
    .replace(/\n{2,}/g, '。')
    .replace(/\n/g, '，')
    .replace(/[ \t]+/g, ' ')
    .replace(/[，,]{2,}/g, '，')
    .replace(/[。]{2,}/g, '。')
    .replace(/^[，。、；：\s]+/, '')
    .trim();
}

export function splitSpeechSentences(raw, { maxChunkLength = 110 } = {}) {
  if (!Number.isInteger(maxChunkLength) || maxChunkLength < 1) maxChunkLength = 110;
  const cleaned = cleanTextForSpeech(raw);
  if (!cleaned) return [];
  const rawParts = cleaned.split(/(?<=[。！？；!?])/).map(s => s.trim()).filter(Boolean);
  const chunks = [];
  let buffer = '';
  for (const part of rawParts) {
    if (part.length > maxChunkLength) {
      if (buffer) { chunks.push(buffer); buffer = ''; }
      const subParts = part.split(/(?<=[，,：:])/).map(s => s.trim()).filter(Boolean);
      let subBuf = '';
      for (const sub of subParts) {
        if (subBuf && subBuf.length + sub.length > maxChunkLength) {
          chunks.push(subBuf);
          subBuf = sub;
        } else {
          subBuf += sub;
        }
      }
      if (subBuf) chunks.push(subBuf);
      continue;
    }
    if (buffer && buffer.length + part.length > maxChunkLength) {
      chunks.push(buffer);
      buffer = part;
    } else {
      buffer += part;
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks.flatMap(item => {
    if (item.length <= maxChunkLength) return [item];
    const chars = Array.from(item);
    const parts = [];
    for (let i = 0; i < chars.length; i += maxChunkLength) parts.push(chars.slice(i, i + maxChunkLength).join(''));
    return parts;
  }).filter(item => /[\p{L}\p{N}]/u.test(item));
}

export function speechFingerprint(text) {
  return String(text || '').trim().replace(/\s+/g, ' ').slice(0, 240);
}

export function createAutoSpeakTracker(now = Date.now()) {
  return {
    openedAt: now,
    userSentAt: 0,
    seeded: false,
    hydratedReplies: false,
    hasSavedHistory: false,
    knownTurnIds: new Set(),
    spokenIds: new Set(),
    spokenTexts: new Set(),
    inProgressIds: new Set()
  };
}

export function markSpokenRows(tracker, rows) {
  if (!tracker) return;
  for (const row of rows || []) {
    if (row.turn?.saved) tracker.hasSavedHistory = true;
    if (row.turn?.id) tracker.knownTurnIds.add(row.turn.id);
    for (const item of row.items || []) {
      if (item.kind !== 'agentMessage' || !item.text) continue;
      if (item.id) tracker.spokenIds.add(item.id);
      const fp = speechFingerprint(item.text);
      if (fp) tracker.spokenTexts.add(fp);
    }
  }
}

export function selectAutoSpeakReplies(tracker, {
  connection,
  active = false,
  allRows = [],
  liveRows = allRows,
  now = Date.now(),
  graceMs = 2500
} = {}) {
  if (!tracker) return [];

  const collectDone = rows => {
    const out = [];
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const row = rows[rowIndex];
      const rowItems = row.items || [];
      const turnId = row.turn?.id || '';
      const turnDone = row.turn?.status === 'completed' || (row.turn?.saved && !active);
      for (let itemIndex = 0; itemIndex < rowItems.length; itemIndex++) {
        const item = rowItems[itemIndex];
        if (item.kind !== 'agentMessage' || !item.text) continue;
        // A message bubble is finalized once its turn completes, OR once a subsequent item
        // (e.g. a Codex tool call or next reply bubble) has already appeared after it.
        // Never mark a still-streaming tail bubble as done just because its phase is final_answer.
        const followedByLaterItem = itemIndex < rowItems.length - 1 || rowIndex < rows.length - 1;
        const done = Boolean(turnDone || followedByLaterItem);
        if (done) {
          out.push({
            id: item.id,
            turnId: turnId || item.turnId || '',
            saved: Boolean(row.turn?.saved),
            rowIndex,
            text: item.text,
            fp: speechFingerprint(item.text)
          });
        } else {
          if (item.id) tracker.inProgressIds.add(item.id);
          if (turnId) tracker.inProgressIds.add(turnId);
        }
      }
    }
    return out;
  };

  const allCompleted = collectDone(allRows);
  const liveCompleted = liveRows === allRows ? allCompleted : collectDone(liveRows);

  const remember = (entries, rows) => {
    for (const row of rows || []) {
      if (row.turn?.id) tracker.knownTurnIds.add(row.turn.id);
    }
    for (const entry of entries) {
      if (entry.id) tracker.spokenIds.add(entry.id);
      if (entry.fp) tracker.spokenTexts.add(entry.fp);
    }
  };

  const hasAnySavedRow = rows => (rows || []).some(row => row.turn?.saved);

  if (connection !== 'live') {
    remember(allCompleted, allRows);
    if (allCompleted.length > 0) tracker.hydratedReplies = true;
    if (hasAnySavedRow(allRows)) tracker.hasSavedHistory = true;
    return [];
  }

  if (!tracker.seeded) {
    remember(allCompleted, allRows);
    if (allCompleted.length > 0) tracker.hydratedReplies = true;
    if (hasAnySavedRow(allRows)) tracker.hasSavedHistory = true;
    // Do not finalize seeding on an empty snapshot while an active thread is still hydrating.
    if (allRows.length > 0 || !active) tracker.seeded = true;
    return [];
  }

  const freshList = liveCompleted.filter(entry =>
    (!entry.id || !tracker.spokenIds.has(entry.id)) &&
    (!entry.fp || !tracker.spokenTexts.has(entry.fp))
  );
  if (!freshList.length) {
    for (const row of allRows) {
      if (row.turn?.id) tracker.knownTurnIds.add(row.turn.id);
      if (row.turn?.saved) tracker.hasSavedHistory = true;
    }
    return [];
  }

  const wasStreaming = entry =>
    (entry.id && tracker.inProgressIds.has(entry.id)) ||
    (entry.turnId && tracker.inProgressIds.has(entry.turnId));

  // Late hydration of historical replies on thread entry (when initial live snapshot had 0 completed replies):
  // seed them silently unless the entry was already observed streaming or the user sent a prompt here.
  if (!tracker.hydratedReplies) {
    const confirmedNew = freshList.filter(entry => wasStreaming(entry) || (tracker.userSentAt > 0 && !entry.saved));
    remember(freshList, allRows);
    tracker.hydratedReplies = true;
    if (hasAnySavedRow(allRows)) tracker.hasSavedHistory = true;
    if (!confirmedNew.length) {
      // Single non-streaming reply arriving right after opening an empty snapshot is still initial hydration.
      return [];
    }
    for (const entry of confirmedNew) {
      if (entry.id) tracker.inProgressIds.delete(entry.id);
      if (entry.turnId) tracker.inProgressIds.delete(entry.turnId);
    }
    return confirmedNew;
  }

  // First arrival of saved rollout history (e.g. Codex CDP initially streamed only the visible DOM tail,
  // then refreshSavedHistory asynchronously backfilled 8 saved turns / 48 historical replies).
  // Seed all saved historical replies silently so switching back to Codex never replays old messages.
  let candidates = freshList;
  if (!tracker.hasSavedHistory && hasAnySavedRow(allRows)) {
    tracker.hasSavedHistory = true;
    const savedBackfill = freshList.filter(entry => entry.saved && !wasStreaming(entry));
    if (savedBackfill.length) {
      remember(savedBackfill, allRows.filter(row => row.turn?.saved));
      candidates = freshList.filter(entry => !entry.saved || wasStreaming(entry));
      if (!candidates.length) {
        remember(freshList, allRows);
        return [];
      }
    }
  }

  // Anchor lastKnownRowIndex by BOTH turn ID and message ID/text fingerprint so synthetic->saved
  // turn ID transitions (e.g. Codex desktop turn -> rollout UUID) never lose the tail anchor.
  const rowIsKnown = row => {
    if (row.turn?.id && tracker.knownTurnIds.has(row.turn.id)) return true;
    return (row.items || []).some(item =>
      item.kind === 'agentMessage' && item.text && (
        (item.id && tracker.spokenIds.has(item.id)) ||
        tracker.spokenTexts.has(speechFingerprint(item.text))
      )
    );
  };
  const lastKnownRowIndex = liveRows.reduce((max, row, idx) => rowIsKnown(row) ? idx : max, -1);

  // If the anchor was completely lost (e.g. full thread reload/replacement), never replay historical turns.
  if (lastKnownRowIndex === -1) {
    const tailIndex = liveRows.length - 1;
    const confirmedNew = candidates.filter(entry =>
      wasStreaming(entry) || (tracker.userSentAt > 0 && entry.rowIndex === tailIndex)
    );
    remember(freshList, allRows);
    for (const entry of confirmedNew) {
      if (entry.id) tracker.inProgressIds.delete(entry.id);
      if (entry.turnId) tracker.inProgressIds.delete(entry.turnId);
    }
    return confirmedNew;
  }

  // Guard against bulk multi-turn historical backfill arriving in a single frame.
  const nonStreamingTurnIndexes = new Set(candidates.filter(e => !wasStreaming(e)).map(e => e.rowIndex));
  const looksLikeBulkBackfill = nonStreamingTurnIndexes.size > 2 && !tracker.userSentAt;

  const toSpeak = [];
  for (const entry of candidates) {
    const isAtOrAfterTail = entry.rowIndex >= lastKnownRowIndex;
    const isNew = wasStreaming(entry) || (!looksLikeBulkBackfill && isAtOrAfterTail);
    if (isNew) {
      toSpeak.push(entry);
      if (entry.id) tracker.inProgressIds.delete(entry.id);
      if (entry.turnId) tracker.inProgressIds.delete(entry.turnId);
    }
  }

  remember(freshList, allRows);
  return toSpeak;
}

let nextAndroidSpeechId = 0;

export function hasAndroidTts() {
  return typeof globalThis.moraiNativeTts?.postMessage === 'function';
}

function requestAndroidSpeech(text, speed, { signal, prompt }) {
  const bridge = globalThis.moraiNativeTts;
  const id = `${Date.now()}-${++nextAndroidSpeechId}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      try { bridge.postMessage(JSON.stringify({ action: 'cancel', id })); } catch {}
      reject(new Error('该段朗读超时。'));
    }, Math.max(20000, text.length * 600 / speed));
    function cleanup() {
      clearTimeout(timer);
      bridge.removeEventListener('message', receive);
      signal?.removeEventListener('abort', abort);
    }
    function receive(event) {
      let reply;
      try { reply = JSON.parse(event.data); } catch { return; }
      if (reply?.id !== id) return;
      cleanup();
      if (reply.result === 'done') resolve();
      else if (reply.result === 'cancelled') reject(new DOMException('朗读已取消。', 'AbortError'));
      else reject(new Error(reply.error || 'Android 语音朗读失败。'));
    }
    function abort() {
      cleanup();
      try { bridge.postMessage(JSON.stringify({ action: 'cancel', id })); } catch { /* frame closed */ }
      reject(signal.reason);
    }
    bridge.addEventListener('message', receive);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      bridge.postMessage(JSON.stringify({ action: 'speak', id, text, speed, prompt }));
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export async function speakAndroidText(text, speed, { signal, prompt = true } = {}) {
  // Keep unpunctuated text within Android's per-utterance limit without splitting surrogate pairs.
  for (let start = 0; start < text.length;) {
    if (signal?.aborted) throw signal.reason;
    let end = Math.min(start + 220, text.length);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    const chunk = text.slice(start, end).trim();
    if (chunk) await requestAndroidSpeech(chunk, speed, { signal, prompt });
    start = end;
  }
}

export async function deviceVoice(machine, value) {
  if (!machine) return null;
  if (window.__moraiAndroid?.deviceVoice) return window.__moraiAndroid.deviceVoice(machine, value);
  if (!window.isSecureContext) throw new Error('请通过 HTTPS 打开网页后再启用本机直连。');
  const name = 'morai:device-voice:' + machine;
  if (value?.key) sessionStorage.setItem(name, JSON.stringify(value));
  else if (value) sessionStorage.removeItem(name);
  return JSON.parse(sessionStorage.getItem(name) || 'null');
}

export function voiceProfile({ mode, baseUrl, model, voice, azureRegion, azureVoice }, key) {
  if (!key) throw new Error('请填写本机专用 Key。');
  if (mode === 'azure') {
    const region = azureRegion.toLowerCase();
    if (!/^[a-z0-9-]+$/.test(region)) throw new Error('Azure 区域代码无效。');
    const domain = region.startsWith('china') ? 'tts.speech.azure.cn' : 'tts.speech.microsoft.com';
    return { key, mode, url: 'https://' + region + '.' + domain + '/cognitiveservices/v1', voice: azureVoice };
  }
  const url = new URL(baseUrl);
  if (mode !== 'cloud' || !model || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('请填写 HTTPS 服务地址和云端模型名称。');
  }
  const path = url.pathname.replace(/\/+$/, '') || '/v1';
  url.pathname = /\/audio\/speech$/i.test(path) ? path : path + '/audio/speech';
  return { key, mode, url: url.href, model, voice };
}

export function directSpeech(profile, text, speed, signal) {
  signal?.throwIfAborted();
  const { url, mode, key, voice, model } = profile;
  if (new URL(url).protocol !== 'https:') throw new Error('语音直连仅支持 HTTPS。');
  const request = { url };
  if (mode === 'azure') {
    const escape = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const lang = voice.match(/^([a-z]{2,3}-[A-Z]{2})-/)?.[1] || 'zh-CN';
    const rate = Math.round((speed - 1) * 100);
    request.headers = { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3' };
    request.body = `<speak version="1.0" xml:lang="${lang}"><voice name="${escape(voice)}"><prosody rate="${rate >= 0 ? '+' : ''}${rate}%">${escape(text)}</prosody></voice></speak>`;
  } else {
    request.headers = { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
    request.body = JSON.stringify({ model, input: text, voice: voice || undefined, response_format: 'mp3', speed });
  }
  if (window.__moraiAndroid?.requestSpeech) return window.__moraiAndroid.requestSpeech(request);
  return new Promise((resolve, reject) => {
    const worker = new Worker('/tts-request.js');
    const finish = (error, audio) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker.terminate();
      if (error) reject(error);
      else resolve(audio);
    };
    const abort = () => finish(signal.reason);
    const timer = setTimeout(() => finish(new Error('语音服务连接超时。')), 25000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => finish(data.error && new Error(data.error), data.audio);
    worker.onerror = () => finish(new Error('浏览器无法启动语音请求。'));
    worker.postMessage(request);
  });
}

export function createTtsPlayer({
  backgroundPlayback = false,
  getMachineId,
  getMode = () => 'browser',
  getSpeed = () => 1.05,
  getClientId = () => '',
  canPlayAuto,
  fetchAudio,
  onError
} = {}) {
  let activeId = null;
  let activeController = null;
  let activeAudio = null;
  let sharedAudio;
  let context;
  const media = backgroundPlayback && globalThis.navigator?.mediaSession;
  let mediaActive = false;
  let resumePending;

  function setPlaybackState(state) {
    if (!media) return;
    try { media.playbackState = state; } catch { /* Optional browser integration. */ }
  }

  function startMediaSession(mode) {
    if (!media) return;
    mediaActive = true;
    const actions = {
      stop,
      pause() {
        if (resumePending || !mediaActive) return;
        activeAudio?.pause();
        if (context) void context.suspend().catch(() => {});
        if (mode === 'browser') window.speechSynthesis?.pause();
        resumePending = { resolve: null };
        setPlaybackState('paused');
      },
      play() {
        if (!resumePending || !mediaActive) return;
        const { resolve } = resumePending;
        resumePending = null;
        if (context) void context.resume().catch(() => {});
        if (resolve) resolve();
        else if (activeAudio && !activeAudio.ended) void activeAudio.play().catch(() => stop());
        if (mode === 'browser') window.speechSynthesis?.resume();
        setPlaybackState('playing');
      }
    };
    for (const [name, handler] of Object.entries(actions)) {
      try { media.setActionHandler(name, handler); } catch { /* Unsupported action. */ }
    }
    setPlaybackState('playing');
  }

  function endMediaSession() {
    if (context) {
      void context.close().catch(() => {});
      context = undefined;
    }
    if (!mediaActive) return;
    mediaActive = false;
    resumePending?.resolve?.();
    resumePending = null;
    for (const name of ['play', 'pause', 'stop']) {
      try { media.setActionHandler(name, null); } catch { /* Unsupported action. */ }
    }
    setPlaybackState('none');
  }
  let activeObjectUrl = null;
  let resolveActivePlayback = null;
  let itemSeq = 0;
  let draining = false;
  const queue = [];
  const listeners = new Set();

  function notify() {
    for (const fn of listeners) {
      try { fn(activeId, queue.map(entry => entry.id)); } catch { /* ignore */ }
    }
  }

  function cleanupAudio() {
    if (activeAudio) {
      try { activeAudio.pause(); } catch { /* ignore */ }
      if (activeAudio.removeAttribute) activeAudio.removeAttribute('src');
      else activeAudio.src = '';
      activeAudio = null;
    }
    if (activeObjectUrl) {
      try { URL.revokeObjectURL(activeObjectUrl); } catch { /* ignore */ }
      activeObjectUrl = null;
    }
  }

  function abortCurrentItem() {
    itemSeq++;
    endMediaSession();
    const cancelPlayback = resolveActivePlayback;
    resolveActivePlayback = null;
    if (activeController) {
      try { activeController.abort(); } catch { /* ignore */ }
      activeController = null;
    }
    cleanupAudio();
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    }
    cancelPlayback?.();
  }

  function stop() {
    const hadWork = activeId !== null || queue.length > 0 || draining;
    while (queue.length) {
      const pending = queue.shift();
      pending.resolve(false);
    }
    activeId = null;
    abortCurrentItem();
    if (hadWork) notify();
  }

  function skipActive() {
    if (activeId === null) return false;
    abortCurrentItem();
    return true;
  }

  function remove(id) {
    const index = queue.findIndex(entry => entry.id === id);
    if (index === -1) return false;
    const [removed] = queue.splice(index, 1);
    removed.resolve(false);
    notify();
    return true;
  }

  async function requestChunk(text, speed, signal, { auto = false } = {}) {
    if (fetchAudio) return fetchAudio(text, speed, signal, { auto });
    const mode = getMode?.();
    if (getMachineId && (mode === 'cloud' || mode === 'azure')) {
      const profile = await deviceVoice(getMachineId()).catch(() => null);
      signal.throwIfAborted();
      if (profile?.key && profile.mode === mode) {
        try { return await directSpeech(profile, text, speed, signal); }
        catch (error) {
          signal.throwIfAborted();
          onError?.('本机直连失败，已改由电脑合成。');
        }
      }
    }
    const clientId = getClientId?.() || '';
    let response;
    try {
      response = await fetch('/api/tts/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, speed, auto, ...(clientId ? { clientId } : {}) }),
        signal
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw Object.assign(new Error(localizeError(error, '语音合成网络连接失败，请稍后重试。')), { cause: error });
    }
    if (response.status === 204) return null;
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw Object.assign(new Error(localizeErrorMessage(err.error, `语音合成失败（HTTP ${response.status}）`)), { status: response.status });
    }
    return response.blob();
  }

  // Chrome can defer an HTML audio element's first play until its tab is visible.
  // Decode synthesized speech directly so switching tabs during synthesis also works.
  async function playDesktopChunk(blob, seq) {
    if (seq !== itemSeq) return;
    if (!context) return playBlob(blob, seq);
    const ctx = context;
    let buffer;
    try {
      buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
    } catch {
      return playBlob(blob, seq);
    }
    if (seq !== itemSeq) return;
    if (ctx.state === 'suspended' && !resumePending) return playBlob(blob, seq);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    await new Promise(resolve => {
      const finish = () => {
        source.onended = null;
        source.disconnect();
        if (resolveActivePlayback === cancel) resolveActivePlayback = null;
        resolve();
      };
      const cancel = () => {
        try { source.stop(); } catch { /* Already stopped. */ }
        finish();
      };
      resolveActivePlayback = cancel;
      source.onended = finish;
      source.start();
    });
  }

  function playBlob(blob, seq) {
    return new Promise((resolve, reject) => {
      if (seq !== itemSeq) return resolve();
      cleanupAudio();
      let settled = false;
      const url = URL.createObjectURL(blob);
      activeObjectUrl = url;
      // Reuse the element the user started, including across background chunks.
      const audio = backgroundPlayback ? (sharedAudio ??= new Audio()) : new Audio();
      audio.src = url;
      activeAudio = audio;
      const done = err => {
        if (settled) return;
        settled = true;
        if (resolveActivePlayback === cancel) resolveActivePlayback = null;
        audio.removeEventListener?.('ended', ended);
        audio.removeEventListener?.('error', failed);
        cleanupAudio();
        if (err && seq === itemSeq) reject(err);
        else resolve();
      };
      const cancel = () => done();
      resolveActivePlayback = cancel;
      const ended = () => done();
      const failed = () => done(new Error('音频播放失败，请检查设备音量或浏览器权限。'));
      audio.addEventListener('ended', ended, { once: true });
      audio.addEventListener('error', failed, { once: true });
      const promise = audio.play();
      if (promise && typeof promise.catch === 'function') {
        promise.catch(err => done(err));
      }
    });
  }

  function speakBrowserChunks(chunks, speed, seq) {
    return new Promise((resolve, reject) => {
      if (typeof window === 'undefined' || !window.speechSynthesis) {
        reject(new Error('当前浏览器不支持内置语音朗读。'));
        return;
      }
      let settled = false;
      let watchdog;
      const finish = err => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        if (resolveActivePlayback === cancel) resolveActivePlayback = null;
        if (err && seq === itemSeq) reject(err);
        else resolve();
      };
      const cancel = () => finish();
      resolveActivePlayback = cancel;
      window.speechSynthesis.cancel();
      let idx = 0;
      let successes = 0;
      const voices = window.speechSynthesis.getVoices?.() ?? [];
      const zhVoice = voices.find(v => /^zh[-_]?cn/i.test(v.lang)) || voices.find(v => /^zh/i.test(v.lang)) || null;
      function next() {
        if (settled || seq !== itemSeq || idx >= chunks.length) return finish();
        const utter = new SpeechSynthesisUtterance(chunks[idx++]);
        utter.lang = 'zh-CN';
        utter.rate = speed;
        if (zhVoice) utter.voice = zhVoice;
        const detach = () => {
          clearTimeout(watchdog);
          utter.onend = utter.onerror = null;
        };
        utter.onend = () => { detach(); successes++; next(); };
        utter.onerror = event => {
          detach();
          if (seq !== itemSeq || event?.error === 'canceled' || event?.error === 'interrupted') return finish();
          if (!successes && idx >= chunks.length) finish(new Error('浏览器语音朗读失败。'));
          else next();
        };
        watchdog = setTimeout(() => {
          detach();
          window.speechSynthesis.cancel();
          next();
        }, Math.max(20000, chunks[idx - 1].length * 600 / speed));
        window.speechSynthesis.speak(utter);
      }
      next();
    });
  }

  async function playSingleItem(entry) {
    const mode = getMode?.() || 'browser';
    if (mode === 'off') {
      onError?.('语音输出已关闭，请在配置中心 → 语音输出开启。');
      return false;
    }
    const seq = ++itemSeq;
    activeId = entry.id;
    activeController = new AbortController();
    notify();

    const speed = Number.isFinite(Number(getSpeed?.())) ? Number(getSpeed()) : 1.05;
    try {
      if (entry.auto && canPlayAuto) {
        const allowed = await canPlayAuto();
        if (!allowed || seq !== itemSeq) return false;
      }
      startMediaSession(mode);
      if (mode === 'browser') {
        if (hasAndroidTts()) {
          const signal = activeController.signal;
          let played = false;
          for (const chunk of entry.chunks) {
            if (signal.aborted || seq !== itemSeq) return false;
            try {
              await speakAndroidText(chunk, speed, { signal, prompt: !entry.auto });
              played = true;
            } catch (error) {
              if (signal.aborted || error.name === 'AbortError' || entry.chunks.length === 1) throw error;
            }
          }
          if (!played) throw new Error('没有可朗读的内容。');
        } else {
          await speakBrowserChunks(entry.chunks, speed, seq);
        }
      } else {
        if (backgroundPlayback && globalThis.AudioContext) {
          try { context = new AudioContext(); } catch { /* Use the HTML player. */ }
        }
        // Sentence-by-sentence prefetch pipeline: fetch chunk i+1 while playing chunk i.
        let played = false, lastError;
        let nextPromise = requestChunk(entry.chunks[0], speed, activeController.signal, { auto: entry.auto });
        for (let i = 0; i < entry.chunks.length; i++) {
          if (seq !== itemSeq) return false;
          let blob;
          try { blob = await nextPromise; }
          catch (error) {
            if (error.name === 'AbortError' || [401, 403, 429].includes(error.status)) throw error;
            lastError = error;
          }
          if (seq !== itemSeq) return false;
          if (i + 1 < entry.chunks.length) {
            nextPromise = requestChunk(entry.chunks[i + 1], speed, activeController.signal, { auto: entry.auto });
            // Attach noop rejection handler so aborting current item never causes unhandled rejection.
            nextPromise.catch(() => {});
          }
          if (resumePending) await new Promise(resolve => { resumePending.resolve = resolve; });
          if (!blob) continue;
          try { await playDesktopChunk(blob, seq); played = true; }
          catch (error) {
            if (error.name === 'AbortError' || error.name === 'NotAllowedError') throw error;
            lastError = error;
          }
        }
        if (!played && lastError) throw lastError;
        if (!played) return false;
      }
      return seq === itemSeq;
    } catch (error) {
      if (seq === itemSeq && error?.name !== 'AbortError') {
        onError?.(error?.message || '语音播报失败。');
      }
      return false;
    } finally {
      if (seq === itemSeq) {
        endMediaSession();
        activeController = null;
        cleanupAudio();
      }
    }
  }

  async function drainQueue() {
    if (draining) return;
    draining = true;
    try {
      while (queue.length > 0) {
        const nextEntry = queue.shift();
        const completed = await playSingleItem(nextEntry);
        nextEntry.resolve(completed);
      }
    } finally {
      draining = false;
      activeId = null;
      activeController = null;
      cleanupAudio();
      notify();
    }
  }

  function enqueue(id, rawText, { auto = false } = {}) {
    const mode = getMode?.() || 'browser';
    if (mode === 'off') {
      if (!auto) onError?.('语音输出已关闭，请在配置中心 → 语音输出开启。');
      return Promise.resolve(false);
    }
    const chunks = splitSpeechSentences(rawText);
    if (!chunks.length) {
      if (!auto) onError?.('这条消息没有可供朗读的正文内容。');
      return Promise.resolve(false);
    }
    // Avoid duplicating or interrupting if this message is already playing or queued.
    if (activeId === id || queue.some(entry => entry.id === id)) {
      return Promise.resolve(true);
    }
    let resolve;
    const done = new Promise(r => { resolve = r; });
    queue.push({ id, text: rawText, chunks, auto: Boolean(auto), resolve });
    notify();
    void drainQueue();
    return done;
  }

  function play(id, rawText, options) {
    return enqueue(id, rawText, options);
  }

  function queuePosition(id) {
    const index = queue.findIndex(entry => entry.id === id);
    return index === -1 ? 0 : index + 1;
  }

  function toggle(id, text) {
    if (activeId === id) {
      skipActive();
      return false;
    }
    if (remove(id)) {
      return false;
    }
    void enqueue(id, text);
    return true;
  }

  return {
    enqueue,
    play,
    stop,
    skipActive,
    remove,
    toggle,
    activeId: () => activeId,
    isPlaying: id => activeId !== null && activeId === id,
    isQueued: id => queuePosition(id) > 0,
    queuePosition,
    queuedIds: () => queue.map(entry => entry.id),
    queueLength: () => queue.length,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }
  };
}
