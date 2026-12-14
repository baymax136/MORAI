import { focusMicrophone, voiceConstraints } from './voice-focus.js';
import { localizeError, microphonePermissionMessage } from './error-text.js';

const VAD_INTERVAL_MS = 60;
const PAUSE_FLUSH_MS = 500;
const MIN_SPEECH_MS = 250;
const LONG_SPEECH_LULL_AFTER_MS = 4_500;
const LONG_SPEECH_LULL_MS = 180;
const MAX_SEGMENT_SPEECH_MS = 8_000;
const IDLE_RESET_MS = 12_000;
const FALLBACK_MAX_RECORDING_MS = 60_000;
const WHOLE_MAX_RECORDING_MS = 120_000;
const WARM_MIC_IDLE_MS = 20_000;
const MAX_PENDING_PCM_CHUNKS = 160;
const PAUSE_POLISH_DELAY_MS = 1_100;

function joinBufferedSegments(parts) {
  let out = '';
  for (const raw of parts || []) {
    const cleaned = String(raw || '').trim();
    if (!cleaned) continue;
    if (!out) {
      out = cleaned;
      continue;
    }
    const needsSpace = /[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(cleaned);
    out += (needsSpace ? ' ' : '') + cleaned;
  }
  return out;
}

export function insertTranscript(input, text, { preferEndWhenUnfocused = true } = {}) {
  const cleaned = String(text ?? '').trim();
  if (!cleaned) return false;
  const focused = typeof document !== 'undefined' && document.activeElement === input;
  const start = focused || !preferEndWhenUnfocused ? (input.selectionStart ?? input.value.length) : input.value.length;
  const end = focused || !preferEndWhenUnfocused ? (input.selectionEnd ?? start) : start;
  const before = input.value.slice(0, start);
  const after = input.value.slice(end);
  const spaceBefore = /[A-Za-z0-9]$/.test(before) && /^[A-Za-z0-9]/.test(cleaned) ? ' ' : '';
  const spaceAfter = /[A-Za-z0-9]$/.test(cleaned) && /^[A-Za-z0-9]/.test(after) ? ' ' : '';
  const available = Math.max(0, 6000 - (input.value.length - (end - start)));
  if (!available) return false;
  const insertion = (spaceBefore + cleaned + spaceAfter).slice(0, available);
  input.setRangeText(insertion, start, end, 'end');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

export function createLiveRangeInserter(input, onProgrammatic, onRange) {
  let start = null;
  let end = null;
  let rangePrefix = null;

  function ensureAnchor() {
    if (start !== null && end !== null && start <= input.value.length && end <= input.value.length && start <= end) return;
    const focused = typeof document !== 'undefined' && document.activeElement === input;
    const pos = focused ? (input.selectionStart ?? input.value.length) : input.value.length;
    start = pos;
    end = focused ? (input.selectionEnd ?? pos) : pos;
    rangePrefix = null;
  }

  function apply(text, commit, { paragraphBreak = false } = {}) {
    const cleaned = String(text ?? '').trim();
    if (!cleaned && start === end) return false;
    ensureAnchor();
    const before = input.value.slice(0, start);
    const after = input.value.slice(end);
    if (rangePrefix === null) {
      if (paragraphBreak && before.trim().length > 0 && !before.endsWith('\n')) {
        rangePrefix = '\n';
      } else {
        rangePrefix = '';
      }
    }
    const prefix = cleaned ? rangePrefix : '';
    const spaceBefore = !prefix && cleaned && /[A-Za-z0-9]$/.test(before) && /^[A-Za-z0-9]/.test(cleaned) ? ' ' : '';
    const spaceAfter = cleaned && /[A-Za-z0-9]$/.test(cleaned) && /^[A-Za-z0-9]/.test(after) ? ' ' : '';
    const available = Math.max(0, 6000 - (input.value.length - (end - start)));
    if (!available) return false;
    const insertion = (prefix + spaceBefore + cleaned + spaceAfter).slice(0, available);
    onProgrammatic?.(true);
    try {
      input.setRangeText(insertion, start, end, 'end');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    } finally {
      onProgrammatic?.(false);
    }
    const nextEnd = start + insertion.length;
    onRange?.(start, nextEnd);
    if (commit) {
      start = nextEnd;
      end = start;
      rangePrefix = null;
    } else {
      end = nextEnd;
    }
    return true;
  }

  return {
    partial: (text, options) => apply(text, false, options),
    commit: (text, options) => apply(text, true, options),
    hasActivePartial: () => start !== null && end !== null && end > start,
    setCaret(pos) {
      start = pos;
      end = pos;
      rangePrefix = null;
    },
    reanchor() {
      const pos = input.selectionStart ?? input.value.length;
      start = pos;
      end = input.selectionEnd ?? pos;
      rangePrefix = null;
    },
    reset() {
      start = null;
      end = null;
      rangePrefix = null;
    }
  };
}

export function createVadDetector({
  pauseMs = PAUSE_FLUSH_MS,
  minSpeechMs = MIN_SPEECH_MS,
  longSpeechLullAfterMs = LONG_SPEECH_LULL_AFTER_MS,
  longSpeechLullMs = LONG_SPEECH_LULL_MS,
  maxSpeechMs = MAX_SEGMENT_SPEECH_MS,
  idleResetMs = IDLE_RESET_MS
} = {}) {
  let noiseFloor = 0.01;
  let speechTicks = 0;
  let hasSpeech = false;
  let speakingNow = false;
  let segmentPeakRms = 0;
  let speechStartedAt = 0;
  let lastSpeechAt = 0;
  let segmentStartedAt = null;
  let seenSignal = false;

  function resetSegment(now) {
    speechTicks = 0;
    hasSpeech = false;
    speakingNow = false;
    segmentPeakRms = 0;
    speechStartedAt = 0;
    lastSpeechAt = 0;
    segmentStartedAt = now;
  }

  return {
    resetSegment,
    hasSpeech: () => hasSpeech,
    isSpeaking: () => speakingNow,
    seenSignal: () => seenSignal,
    step(rms, now) {
      if (segmentStartedAt === null) segmentStartedAt = now;
      if (rms > 0.0005) seenSignal = true;

      const startThreshold = Math.max(0.022, noiseFloor * 2.6);
      const continueThreshold = Math.max(0.016, noiseFloor * 2.0, segmentPeakRms * 0.25);
      const activeThreshold = hasSpeech ? continueThreshold : startThreshold;

      if (rms >= activeThreshold) {
        speechTicks++;
        lastSpeechAt = now;
        speakingNow = true;
        if (rms > segmentPeakRms) segmentPeakRms = rms;
        if (!hasSpeech && speechTicks >= 2) {
          hasSpeech = true;
          speechStartedAt = now;
        }
      } else {
        speechTicks = 0;
        speakingNow = false;
        if (!hasSpeech) {
          noiseFloor = Math.max(0.006, Math.min(0.045, noiseFloor * 0.9 + rms * 0.1));
        } else if (rms < noiseFloor) {
          noiseFloor = Math.max(0.006, noiseFloor * 0.85 + rms * 0.15);
        }
      }

      if (hasSpeech) {
        const spokenMs = now - speechStartedAt;
        const silenceMs = now - lastSpeechAt;
        if (spokenMs >= minSpeechMs && silenceMs >= pauseMs) return 'flush';
        if (spokenMs >= longSpeechLullAfterMs && silenceMs >= longSpeechLullMs) return 'flush';
        if (spokenMs >= maxSpeechMs) return 'flush';
      } else if (seenSignal && now - segmentStartedAt >= idleResetMs) {
        return 'discard';
      }
      return 'continue';
    }
  };
}

function computeRms(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const centered = (samples[i] - 128) / 128;
    sum += centered * centered;
  }
  return Math.sqrt(sum / samples.length);
}

function downsampleToInt16(float32, inputRate, targetRate = 16000) {
  if (Math.abs(inputRate - targetRate) < 1) {
    const out = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const outLength = Math.floor(float32.length / ratio);
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = float32[idx];
    const s1 = float32[Math.min(float32.length - 1, idx + 1)];
    const val = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
    out[i] = val < 0 ? Math.round(val * 32768) : Math.round(val * 32767);
  }
  return out;
}

export function installVoice(button, input, feedback, transcribe, {
  useDictation = () => false,
  getVoiceFocus = () => 'standard',
  canStream = () => false,
  canCloudRefine = () => false,
  getTriggerMode = () => 'toggle',
  getLayoutMode = () => 'single',
  getDeliveryMode = () => 'stream',
  isVisible = () => true,
  canAutoPolish = () => false,
  polishText,
  pausePolishDelayMs = PAUSE_POLISH_DELAY_MS,
  holdSlot = typeof document !== 'undefined' ? document.getElementById?.('voice-hold-bar') : null,
  comboSlot = typeof document !== 'undefined' ? document.getElementById?.('voice-combo') : null,
  polishButton = typeof document !== 'undefined' ? document.getElementById?.('polish-draft') : null,
  toolbarSlot = typeof document !== 'undefined' ? document.querySelector?.('#composer .composer-tools') : null,
  toolbarAnchor = typeof document !== 'undefined' ? document.getElementById?.('send') : null
} = {}) {
  let active;
  let composing = false;
  let programmatic = false;
  let pendingInserts = [];
  let holdPointerId = null;
  let holdStartedAt = 0;
  let sharedAudioCtx = null;
  let sharedWorkletPromise = null;
  let warmStream = null;
  let warmGain;
  let warmStreamTimer;
  const toggleParent = button.parentNode || null;
  const toggleNextSibling = button.nextSibling || null;
  const labelNode = button.querySelector?.('.voice-label') || null;
  const liveInserter = createLiveRangeInserter(
    input,
    flag => { programmatic = flag; },
    (rangeStart, rangeEnd) => {
      if (!active) return;
      if (active.spanStart === null || rangeStart < active.spanStart) active.spanStart = rangeStart;
      active.spanEnd = rangeEnd;
    }
  );
  const triggerMode = () => (getTriggerMode?.() === 'hold' ? 'hold' : 'toggle');
  const deliveryMode = () => {
    const raw = getDeliveryMode?.();
    if (raw === 'whole' || raw === 'hybrid' || raw === 'stream') return raw;
    return 'stream';
  };
  const layoutMode = () => {
    const raw = getLayoutMode?.();
    if (raw === 'bar' || raw === 'toolbar' || raw === 'single') return raw;
    return 'single';
  };
  const shouldAutoPolish = () => Boolean(polishText && (canAutoPolish() || layoutMode() === 'single'));

  function syncPlacement(mode) {
    const visible = isVisible?.() !== false;
    const layout = layoutMode();
    if (button.dataset) button.dataset.layout = layout;
    if (!visible) {
      if (holdSlot) holdSlot.hidden = true;
      if (comboSlot) comboSlot.hidden = true;
      button.hidden = true;
      if (polishButton) polishButton.hidden = true;
      return;
    }
    button.hidden = false;
    if (layout === 'single') {
      if (holdSlot) holdSlot.hidden = true;
      if (comboSlot) comboSlot.hidden = true;
      if (polishButton) polishButton.hidden = true;
      if (toolbarSlot && typeof toolbarSlot.insertBefore === 'function') {
        const anchor = toolbarAnchor?.parentNode === toolbarSlot ? toolbarAnchor : null;
        if (button.parentNode !== toolbarSlot) {
          toolbarSlot.insertBefore(button, anchor);
        }
      }
      return;
    }
    if (comboSlot) {
      comboSlot.hidden = false;
      if (button.parentNode !== comboSlot && typeof comboSlot.append === 'function') {
        comboSlot.append(button);
      }
      if (polishButton) {
        polishButton.hidden = false;
        if (polishButton.parentNode !== comboSlot && typeof comboSlot.append === 'function') {
          comboSlot.append(polishButton);
        }
      }
      if (comboSlot.dataset) {
        comboSlot.dataset.mode = mode;
        comboSlot.dataset.layout = layout;
      }
      if (layout === 'toolbar' && toolbarSlot && typeof toolbarSlot.insertBefore === 'function') {
        const anchor = toolbarAnchor?.parentNode === toolbarSlot ? toolbarAnchor : null;
        if (comboSlot.parentNode !== toolbarSlot) {
          toolbarSlot.insertBefore(comboSlot, anchor);
        }
        if (holdSlot) holdSlot.hidden = true;
      } else if (holdSlot) {
        if (comboSlot.parentNode !== holdSlot && typeof holdSlot.append === 'function') {
          holdSlot.append(comboSlot);
        }
        holdSlot.hidden = false;
      }
      return;
    }
    if (!holdSlot) return;
    if (mode === 'hold') {
      if (button.parentNode !== holdSlot && typeof holdSlot.append === 'function') {
        holdSlot.append(button);
      }
      holdSlot.hidden = false;
    } else {
      if (toggleParent && button.parentNode !== toggleParent && typeof toggleParent.insertBefore === 'function') {
        toggleParent.insertBefore(button, toggleNextSibling?.parentNode === toggleParent ? toggleNextSibling : null);
      }
      holdSlot.hidden = true;
    }
  }

  function flushPendingInserts() {
    if (composing || !pendingInserts.length || input.disabled) return;
    const batch = pendingInserts;
    pendingInserts = [];
    let overflow = false;
    for (const entry of batch) {
      if (entry.kind === 'partial') {
        if (!liveInserter.partial(entry.text, entry.options)) overflow = true;
      } else if (entry.kind === 'commit') {
        if (!liveInserter.commit(entry.text, entry.options)) overflow = true;
      } else if (!insertTranscript(input, entry.text)) {
        overflow = true;
      }
    }
    if (overflow) feedback('输入框已达到 6000 字符。', true);
  }

  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => {
    composing = false;
    flushPendingInserts();
  });
  input.addEventListener('input', () => {
    if (!programmatic && active) {
      active.manualEdited = true;
      cancelPausePolish(active);
      if (active.streaming) liveInserter.reanchor();
    }
  });

  function enqueueInsert(text, kind = 'append', options) {
    if (input.disabled) return;
    if (kind === 'append' && !text) return;
    if (composing) {
      if (kind === 'partial' && pendingInserts.at(-1)?.kind === 'partial') {
        pendingInserts[pendingInserts.length - 1].text = text;
        pendingInserts[pendingInserts.length - 1].options = options;
      } else {
        pendingInserts.push({ kind, text, options });
      }
      return;
    }
    let ok = true;
    if (kind === 'partial') ok = liveInserter.partial(text, options);
    else if (kind === 'commit') ok = liveInserter.commit(text, options);
    else {
      const beforeLen = input.value.length;
      const startPos = typeof input.selectionStart === 'number' && typeof document !== 'undefined' && document.activeElement === input
        ? input.selectionStart
        : beforeLen;
      ok = insertTranscript(input, text);
      if (ok && active) {
        const delta = input.value.length - beforeLen;
        if (delta > 0) {
          if (active.spanStart === null || startPos < active.spanStart) active.spanStart = startPos;
          active.spanEnd = Math.max(active.spanEnd ?? 0, startPos + delta);
        }
      }
    }
    if (!ok && text) feedback('输入框已达到 6000 字符。', true);
  }

  function setStatus(state) {
    const mode = active?.triggerMode || triggerMode();
    if (!active) syncPlacement(mode);
    const idleLabel = mode === 'hold' ? '按住说话，松开结束' : '点击开始语音输入';
    const label = {
      opening: '取消语音输入',
      recording: mode === 'hold' ? '松开结束语音' : '停止实时语音',
      processing: '取消语音转写'
    }[state] || idleLabel;
    button.setAttribute('aria-pressed', String(Boolean(state)));
    button.setAttribute('aria-label', label);
    button.title = label;
    button.dataset.voiceState = state || '';
    button.dataset.triggerMode = mode;
    if (labelNode) {
      labelNode.textContent = {
        opening: '正在连接…',
        recording: mode === 'hold' ? '松开结束' : '点击结束',
        processing: '正在整理…'
      }[state] || (mode === 'hold' ? '按住说话' : '点击说话');
    }
  }

  function updateLiveHint(session) {
    if (active !== session) return;
    const isHold = session.triggerMode === 'hold';
    const endCue = isHold ? '松开结束' : '再点结束';
    const delivery = session.deliveryMode || 'stream';
    if (session.streaming) {
      if (session.stopping) {
        setStatus('processing');
        feedback(
          delivery === 'whole'
            ? '正在整段转写与整理标点…'
            : delivery === 'hybrid'
              ? '正在整段精修并替换草稿…'
              : '正在收尾最后一句并整理标点…',
          false,
          true
        );
      } else {
        setStatus('recording');
        if (delivery === 'whole') {
          feedback(isHold ? '按住整段录音中（松开后一次性转写）' : '整段录音中（说完一次性转写，不中途切句）· 再点结束', false, true);
        } else if (delivery === 'hybrid') {
          feedback(isHold ? '按住说话中（实时预览 · 松开整段精修）' : '实时预览中（结束时整段精修替换）· 再点结束', false, true);
        } else {
          const tag = session.punctuationMode === 'neural' ? '实时标点与排版' : '边说边逐字上屏';
          feedback(isHold ? `按住说话中（${tag}）· 松开结束` : `本地流式语音中（${tag}，可随时打字）· 再点结束`, false, true);
        }
      }
      return;
    }
    if (session.stopping) {
      setStatus('processing');
      feedback(
        delivery === 'whole'
          ? '正在整段转写录音…'
          : delivery === 'hybrid'
            ? '正在用完整录音精修替换草稿…'
            : '正在转写最后一句…',
        false,
        true
      );
      return;
    }
    setStatus('recording');
    if (delivery === 'whole') {
      feedback(isHold ? '按住整段录音中，松开后一次性转写（最长 2 分钟）。' : '整段录音中（不中途切句），再点一次结束并转写。最长 2 分钟。', false, true);
    } else if (session.inFlight || session.queue.length) {
      feedback(
        delivery === 'hybrid'
          ? `实时预览中（正在上屏 · 结束将整段精修）· ${endCue}`
          : `实时语音中（正在上屏… 可继续说）· ${endCue}`,
        false,
        true
      );
    } else if (session.vadEnabled && session.vad?.hasSpeech()) {
      feedback(
        delivery === 'hybrid'
          ? `实时预览中（停顿预览，结束时整段重转精修）· ${endCue}`
          : `实时语音中（检测到说话，停顿 0.5 秒自动上屏）· ${endCue}`,
        false,
        true
      );
    } else if (session.vadEnabled) {
      feedback(
        delivery === 'hybrid'
          ? (isHold ? '按住说话中（实时预览 · 松开整段精修）' : '实时预览中（等待开口，结束时整段精修）· 再点结束')
          : (isHold ? '按住说话中（等待开口）· 松开结束' : '实时语音中（等待开口，停顿自动上屏，可随时打字）· 再点结束'),
        false,
        true
      );
    } else {
      feedback(isHold ? '按住录音中，松开麦克风即可转写。最长 60 秒。' : '录音中（可随时打字），再点一次麦克风转写。最长 60 秒。', false, true);
    }
  }

  function ensureSharedAudioContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return undefined;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      try {
        sharedAudioCtx = new AudioCtx();
        sharedWorkletPromise = null;
      } catch {
        sharedAudioCtx = null;
        return undefined;
      }
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  }

  function ensureWorkletLoaded(audioCtx) {
    if (!audioCtx?.audioWorklet) return Promise.resolve(false);
    if (!sharedWorkletPromise) {
      sharedWorkletPromise = audioCtx.audioWorklet.addModule('/voice-worklet.js')
        .then(() => true)
        .catch(() => {
          sharedWorkletPromise = null;
          return false;
        });
    }
    return sharedWorkletPromise;
  }

  function releaseWarmStream() {
    clearTimeout(warmStreamTimer);
    warmStreamTimer = undefined;
    if (!warmStream) return;
    const stream = warmStream;
    warmStream = null;
    stream.getTracks().forEach(track => { try { track.stop(); } catch { /* ignore */ } });
  }

  function parkWarmStream(stream, gain) {
    warmGain = gain;
    if (!stream) return;
    const live = stream.getAudioTracks?.().some(track => track.readyState === 'live');
    if (!live) return;
    if (warmStream && warmStream !== stream) releaseWarmStream();
    warmStream = stream;
    stream.getAudioTracks().forEach(track => { track.enabled = false; });
    clearTimeout(warmStreamTimer);
    warmStreamTimer = setTimeout(releaseWarmStream, WARM_MIC_IDLE_MS);
  }

  async function acquireMicStream(session, autoGain) {
    const mode = getVoiceFocus();
    const constraints = voiceConstraints(mode, autoGain);
    const gain = constraints.audio.autoGainControl;
    if (warmStream && warmGain !== gain) releaseWarmStream();
    const raw = await acquireRawStream(constraints);
    const capture = await focusMicrophone(raw, mode, session.audioCtx);
    if (active !== session || session.cancelled) {
      capture.dispose();
      raw.getTracks().forEach(track => track.stop());
    } else {
      session.capture = { raw, gain, dispose: capture.dispose };
      if (capture.fallback) feedback('当前设备不支持近讲处理，已使用标准降噪。', false);
    }
    return capture.stream;
  }

  async function acquireRawStream(constraints) {
    clearTimeout(warmStreamTimer);
    warmStreamTimer = undefined;
    if (warmStream) {
      const live = warmStream.getAudioTracks?.().some(track => track.readyState === 'live');
      if (live) {
        const reused = warmStream;
        warmStream = null;
        reused.getAudioTracks().forEach(track => { track.enabled = true; });
        return reused;
      }
      releaseWarmStream();
    }
    return navigator.mediaDevices.getUserMedia(constraints);
  }

  function teardownAudio(session, { keepWarm = false } = {}) {
    clearInterval(session.vadTimer);
    clearTimeout(session.fallbackTimer);
    clearTimeout(session.stopTimer);
    session.vadTimer = undefined;
    session.fallbackTimer = undefined;
    session.stopTimer = undefined;
    try { session.worklet?.port?.close?.(); } catch { /* ignore */ }
    try { session.worklet?.disconnect(); } catch { /* ignore */ }
    try { session.processor?.disconnect(); } catch { /* ignore */ }
    try { session.source?.disconnect(); } catch { /* ignore */ }
    try { session.analyser?.disconnect(); } catch { /* ignore */ }
    try { session.muteGain?.disconnect(); } catch { /* ignore */ }
    if (session.audioCtx && session.audioCtx !== sharedAudioCtx && session.audioCtx.state !== 'closed') {
      void session.audioCtx.close().catch(() => {});
    }
    session.audioCtx = undefined;
    if (session.stream) {
      const capture = session.capture;
      const stream = capture?.raw || session.stream;
      session.stream = session.capture = undefined;
      capture?.dispose();
      if (keepWarm) parkWarmStream(stream, capture?.gain);
      else stream.getTracks().forEach(track => track.stop());
    }
  }

  function clearHoldListeners() {
    if (holdPointerId === null) return;
    holdPointerId = null;
    window.removeEventListener('pointerup', onWindowPointerUp);
    window.removeEventListener('pointercancel', onWindowPointerUp);
  }

  function cancelPausePolish(session) {
    if (!session) return;
    clearTimeout(session.pausePolishTimer);
    session.pausePolishTimer = undefined;
    if (session.pausePolishController) {
      try { session.pausePolishController.abort(); } catch { /* ignore */ }
      session.pausePolishController = undefined;
    }
  }

  function schedulePausePolish(session) {
    if (!session || active !== session || session.stopping || session.cancelled || session.manualEdited) return;
    if (!shouldAutoPolish() || input.disabled) return;
    cancelPausePolish(session);
    session.pausePolishTimer = setTimeout(() => {
      session.pausePolishTimer = undefined;
      void runPausePolish(session);
    }, Math.max(100, Number(pausePolishDelayMs) || PAUSE_POLISH_DELAY_MS));
  }

  async function runPausePolish(session) {
    if (!session || active !== session || session.stopping || session.cancelled || session.manualEdited) return;
    if (!shouldAutoPolish() || input.disabled || composing) return;
    if (session.streaming && liveInserter.hasActivePartial()) return;
    const s = session.spanStart;
    const e = session.spanEnd;
    if (s === null || e === null || e <= s || e > input.value.length) return;
    const rawSegment = input.value.slice(s, e);
    if (rawSegment.trim().length < 4 || rawSegment === session.lastPolishedText) return;

    const controller = new AbortController();
    session.pausePolishController = controller;
    try {
      const result = await polishText(rawSegment, controller.signal);
      if (controller.signal.aborted || active !== session || session.cancelled || session.manualEdited) return;
      if (session.streaming && liveInserter.hasActivePartial()) return;
      const cleaned = typeof result?.text === 'string' ? result.text.trim() : '';
      if (!cleaned) return;
      if (input.value.slice(s, e) !== rawSegment) return;
      const leadingNewline = rawSegment.startsWith('\n') && !cleaned.startsWith('\n') ? '\n' : '';
      const replacement = leadingNewline + cleaned;
      session.lastPolishedText = replacement;
      if (replacement !== rawSegment) {
        programmatic = true;
        try {
          input.setRangeText(replacement, s, e, 'end');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        } finally {
          programmatic = false;
        }
        session.spanEnd = s + replacement.length;
        if (session.streaming) liveInserter.setCaret(session.spanEnd);
        feedback('✨ 停顿已自动整理，可继续说话或再点结束', false, true);
      }
    } catch {
      // Ignore abort or transient pause-polish failures; final stop polish or raw text remains intact.
    } finally {
      if (session.pausePolishController === controller) session.pausePolishController = undefined;
    }
  }

  function replaceInputSpan(start, end, expectedRaw, nextText) {
    if (input.disabled || start === null || end === null || end < start || end > input.value.length) return null;
    if (input.value.slice(start, end) !== expectedRaw) return null;
    const cleaned = String(nextText ?? '').trim();
    if (!cleaned) return null;
    const leadingNewline = expectedRaw.startsWith('\n') && !cleaned.startsWith('\n') ? '\n' : '';
    const replacement = leadingNewline + cleaned;
    if (replacement !== expectedRaw) {
      programmatic = true;
      try {
        input.setRangeText(replacement, start, end, 'end');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      } finally {
        programmatic = false;
      }
    }
    return { start, end: start + replacement.length, text: replacement, changed: replacement !== expectedRaw };
  }

  function startParallelFullRecorder(session, stream) {
    if (typeof MediaRecorder !== 'function' || !stream) return;
    try {
      const mimeType = session.mimeType || ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
        .find(type => MediaRecorder.isTypeSupported(type)) || '';
      const recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 48_000
      });
      const chunks = [];
      let resolveAudio;
      session.fullAudioPromise = new Promise(resolve => { resolveAudio = resolve; });
      session.resolveFullAudio = resolveAudio;
      recorder.ondataavailable = event => {
        if (event.data && event.data.size) chunks.push(event.data);
      };
      recorder.onerror = () => {
        resolveAudio(null);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunks);
        const format = (chunks[0]?.type || recorder.mimeType || mimeType || 'audio/webm').split(';', 1)[0];
        resolveAudio(blob.size > 0 ? { blob, format } : null);
      };
      session.fullRecorder = recorder;
      recorder.start();
    } catch {
      session.fullRecorder = undefined;
      session.fullAudioPromise = undefined;
    }
  }

  function stopParallelFullRecorder(session, { discard = false } = {}) {
    const rec = session?.fullRecorder;
    if (!rec) return;
    session.fullRecorder = undefined;
    if (discard) {
      session.fullAudioPromise = undefined;
      try { session.resolveFullAudio?.(null); } catch {}
    }
    if (rec.state === 'recording') {
      try { rec.stop(); } catch {
        try { session.resolveFullAudio?.(null); } catch {}
      }
    } else if (!discard) {
      try { session.resolveFullAudio?.(null); } catch {}
    }
  }

  async function runAutoPolish(start, end, rawSegment, { repunctuate = false, doneMessage = '' } = {}) {
    if (!polishText || input.disabled) return;
    feedback(repunctuate ? '✨ 正在整段重排标点与纠错…' : '✨ 正在根据上下文纠错与排版…', false, true);
    try {
      const result = await polishText(rawSegment, undefined, repunctuate ? { repunctuate: true } : undefined);
      const cleaned = typeof result?.text === 'string' ? result.text.trim() : '';
      if (!cleaned) {
        feedback(doneMessage || '语音输入已结束，可编辑后发送。');
        return;
      }
      const applied = replaceInputSpan(start, end, rawSegment, cleaned);
      if (!applied) return;
      if (!applied.changed) {
        feedback(doneMessage || '语音输入已结束，可编辑后发送。');
        return;
      }
      feedback(repunctuate ? '✨ 已完成整段标点重排与纠错' : '✨ 已根据上下文完成纠错与排版');
    } catch (error) {
      feedback(error?.message || 'AI 上下文整理失败，已保留原文本。', true);
    }
  }

  async function runHybridAudioRefine(start, end, rawSegment, fullAudioPromise, { thenPolish = false } = {}) {
    if (!fullAudioPromise || input.disabled) return;
    feedback('✨ 正在用完整录音精修替换草稿…', false, true);
    try {
      const captured = await fullAudioPromise;
      if (!captured?.blob?.size) {
        if (thenPolish && rawSegment.trim().length >= 4) {
          await runAutoPolish(start, end, rawSegment, { repunctuate: true });
        } else {
          feedback('实时语音已结束，可编辑后发送。');
        }
        return;
      }
      const res = await transcribe(captured.blob, captured.format, undefined, { live: false, refine: true });
      const refined = typeof res?.text === 'string' ? res.text.trim() : '';
      if (!refined) {
        if (thenPolish && rawSegment.trim().length >= 4) {
          await runAutoPolish(start, end, rawSegment, { repunctuate: true });
        } else {
          feedback('实时语音已结束，可编辑后发送。');
        }
        return;
      }
      const applied = replaceInputSpan(start, end, rawSegment, refined);
      if (!applied) return;
      if (thenPolish && applied.text.trim().length >= 4) {
        await runAutoPolish(applied.start, applied.end, applied.text, { doneMessage: '✨ 已用完整录音精修替换草稿' });
      } else {
        feedback('✨ 已用完整录音精修替换草稿');
      }
    } catch {
      if (thenPolish && rawSegment.trim().length >= 4) {
        await runAutoPolish(start, end, rawSegment, { repunctuate: true });
      } else {
        feedback('整段精修失败，已保留实时预览文本。');
      }
    }
  }

  function finishSession(session, { clearFeedback = false, message = '', error = false } = {}) {
    if (active !== session) return;
    active = undefined;
    cancelPausePolish(session);
    clearHoldListeners();
    liveInserter.reset();
    if (session.ws) {
      const ws = session.ws;
      session.ws = undefined;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try { ws.close(); } catch { /* ignore */ }
      }
    }
    stopParallelFullRecorder(session, { discard: error });
    teardownAudio(session, { keepWarm: !error && session.streaming });
    setStatus();
    if (!error && session.insertedCount > 0 && !session.manualEdited) {
      const s = session.spanStart;
      const e = session.spanEnd;
      if (s !== null && e !== null && e > s && e <= input.value.length) {
        const rawSegment = input.value.slice(s, e);
        if (session.deliveryMode === 'hybrid' && session.fullAudioPromise) {
          void runHybridAudioRefine(s, e, rawSegment, session.fullAudioPromise, { thenPolish: canAutoPolish() });
          return;
        }
        const needHybridFallbackRepunct = session.deliveryMode === 'hybrid' && !session.serverReplaced && Boolean(polishText);
        const needWholeFallbackRepunct = session.deliveryMode === 'whole' && session.needsRepunctuate && Boolean(polishText);
        if (needHybridFallbackRepunct || needWholeFallbackRepunct || shouldAutoPolish()) {
          if (rawSegment === session.lastPolishedText && !needHybridFallbackRepunct && !needWholeFallbackRepunct) {
            feedback('✨ 已自动完成纠错与排版，可直接发送。');
            return;
          }
          if (rawSegment.trim().length >= 4) {
            void runAutoPolish(s, e, rawSegment, {
              repunctuate: needHybridFallbackRepunct || needWholeFallbackRepunct,
              doneMessage: message
            });
            return;
          }
        }
      }
    }
    if (message) feedback(message, error);
    else if (clearFeedback) feedback('');
  }

  function cancel({ clearFeedback = true, releaseMic = false } = {}) {
    clearHoldListeners();
    if (releaseMic) releaseWarmStream();
    if (!active) return;
    const session = active;
    active = undefined;
    cancelPausePolish(session);
    session.cancelled = true;
    if (session.dictation) void window.__moraiAndroid.stopDictation(true);
    session.stopping = true;
    session.queue.length = 0;
    session.controller.abort();
    liveInserter.reset();
    if (session.ws) {
      const ws = session.ws;
      session.ws = undefined;
      try { ws.close(); } catch { /* ignore */ }
    }
    const rec = session.recorder;
    session.recorder = undefined;
    if (rec && rec.state === 'recording') {
      try { rec.stop(); } catch { /* ignore */ }
    }
    stopParallelFullRecorder(session, { discard: true });
    teardownAudio(session);
    setStatus();
    if (clearFeedback) feedback('');
  }

  // --- Mode 1: True Local WebSocket Word-by-Word Streaming ASR ---
  async function startStreamingSession(session) {
    session.streaming = true;
    session.wsReadyDone = false;
    session.pendingPcm = [];
    session.bufferedFinals = [];
    session.bufferedPartial = '';
    session.serverWholeFinal = false;
    session.serverReplaced = false;
    session.needsRepunctuate = false;
    liveInserter.reset();
    const delivery = session.deliveryMode || 'stream';
    const wsScheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
    const query = delivery !== 'stream' ? `?delivery=${encodeURIComponent(delivery)}` : '';
    const ws = new WebSocket(wsScheme + location.host + '/api/transcribe/stream' + query);
    ws.binaryType = 'arraybuffer';
    session.ws = ws;

    const audioCtx = session.audioCtx;
    if (!audioCtx) throw new Error('当前浏览器不支持 Web Audio 实时采集。');
    const workletPromise = ensureWorkletLoaded(audioCtx);

    const flushPendingPcm = () => {
      if (!session.pendingPcm?.length || ws.readyState !== WebSocket.OPEN) return;
      const queued = session.pendingPcm;
      session.pendingPcm = [];
      for (const chunk of queued) {
        if (ws.readyState !== WebSocket.OPEN) break;
        ws.send(chunk);
      }
    };

    const wsReady = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('实时语音连接超时，请检查电脑端状态。')), 8000);
      ws.addEventListener('message', function onFirst(event) {
        let msg;
        try { msg = JSON.parse(event.data); } catch { return; }
        if (msg.type === 'ready') {
          clearTimeout(timeout);
          ws.removeEventListener('message', onFirst);
          resolve(msg);
        } else if (msg.type === 'error') {
          clearTimeout(timeout);
          ws.removeEventListener('message', onFirst);
          reject(new Error(msg.error || '本地流式语音模型未就绪。'));
        }
      });
      ws.addEventListener('error', () => {
        clearTimeout(timeout);
        reject(new Error('无法建立实时语音 WebSocket 连接。'));
      }, { once: true });
      ws.addEventListener('close', () => {
        clearTimeout(timeout);
        reject(new Error('实时语音连接已断开。'));
      }, { once: true });
    });
    session.wsReady = wsReady;
    // A permission dialog can outlive the handshake or prevent the await below.
    void wsReady.catch(() => {});

    ws.addEventListener('message', event => {
      if (active !== session || session.cancelled) return;
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'ready') return;
      const options = msg.paragraphBreak ? { paragraphBreak: true } : undefined;
      if (delivery === 'whole') {
        if (msg.type === 'partial') {
          session.bufferedPartial = msg.text || '';
        } else if (msg.type === 'final') {
          if (msg.text) session.bufferedFinals.push(msg.text);
          session.bufferedPartial = '';
          if (msg.whole) session.serverWholeFinal = true;
        } else if (msg.type === 'done') {
          const combined = joinBufferedSegments(
            session.bufferedFinals.length ? session.bufferedFinals : [session.bufferedPartial]
          );
          if (combined) {
            session.insertedCount++;
            enqueueInsert(combined, 'commit');
            if (!session.serverWholeFinal && session.bufferedFinals.length > 1) {
              session.needsRepunctuate = true;
            }
          }
          finishSession(session, {
            message: session.insertedCount > 0 ? '整段语音已转写，可编辑后发送。' : '未检测到语音内容。',
            error: session.insertedCount === 0
          });
        } else if (msg.type === 'error') {
          finishSession(session, { message: msg.error || '实时语音转写异常。', error: true });
        }
        return;
      }

      if (msg.type === 'partial') {
        if (msg.text) {
          session.insertedCount++;
          cancelPausePolish(session);
        }
        enqueueInsert(msg.text || '', 'partial', options);
      } else if (msg.type === 'final') {
        if (msg.text) session.insertedCount++;
        enqueueInsert(msg.text || '', 'commit', options);
        if (msg.text && delivery === 'stream') schedulePausePolish(session);
      } else if (msg.type === 'replace') {
        if (msg.text && !session.manualEdited && session.spanStart !== null && session.spanEnd !== null) {
          const curRaw = input.value.slice(session.spanStart, session.spanEnd);
          const applied = replaceInputSpan(session.spanStart, session.spanEnd, curRaw, msg.text);
          if (applied) {
            session.spanEnd = applied.end;
            liveInserter.setCaret(applied.end);
            session.serverReplaced = true;
          }
        }
      } else if (msg.type === 'done') {
        finishSession(session, {
          message: session.insertedCount > 0
            ? (session.serverReplaced ? '✨ 已完成整段标点重排与精修，可编辑后发送。' : '实时语音已结束，可编辑后发送。')
            : '未检测到语音内容。',
          error: session.insertedCount === 0
        });
      } else if (msg.type === 'error') {
        finishSession(session, { message: msg.error || '实时语音转写异常。', error: true });
      }
    });
    ws.addEventListener('close', () => {
      if (active !== session || session.cancelled) return;
      finishSession(session, {
        message: session.stopping
          ? (session.insertedCount > 0 ? '实时语音已结束，可编辑后发送。' : '未检测到语音内容。')
          : '实时语音连接已断开。',
        error: !session.stopping
      });
    });

    // Capture audio immediately in parallel with WebSocket handshake so the first syllable is never clipped!
    const [stream, workletReady] = await Promise.all([
      acquireMicStream(session, true),
      workletPromise
    ]);
    if (active !== session || session.cancelled) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    session.stream = stream;
    if (delivery === 'hybrid' && canCloudRefine()) {
      startParallelFullRecorder(session, stream);
    }

    if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
    const source = audioCtx.createMediaStreamSource(stream);
    const muteGain = audioCtx.createGain();
    muteGain.gain.value = 0;
    session.source = source;
    session.muteGain = muteGain;

    const sendPcm = arrayBuffer => {
      if (active !== session || session.stopping || session.cancelled) return;
      if (session.wsReadyDone && ws.readyState === WebSocket.OPEN) {
        if (ws.bufferedAmount < 128 * 1024) ws.send(arrayBuffer);
      } else if (session.pendingPcm.length < MAX_PENDING_PCM_CHUNKS) {
        session.pendingPcm.push(arrayBuffer);
      }
    };

    let attachedWorklet = false;
    if (workletReady && audioCtx.audioWorklet) {
      try {
        const worklet = new AudioWorkletNode(audioCtx, 'morai-pcm16-processor');
        worklet.port.onmessage = event => {
          if (event.data instanceof ArrayBuffer) sendPcm(event.data);
        };
        source.connect(worklet);
        worklet.connect(muteGain);
        muteGain.connect(audioCtx.destination);
        session.worklet = worklet;
        attachedWorklet = true;
      } catch {
        attachedWorklet = false;
      }
    }

    if (!attachedWorklet) {
      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      processor.onaudioprocess = event => {
        const pcm = downsampleToInt16(event.inputBuffer.getChannelData(0), audioCtx.sampleRate, 16000);
        if (pcm.byteLength) sendPcm(pcm.buffer);
      };
      source.connect(processor);
      processor.connect(muteGain);
      muteGain.connect(audioCtx.destination);
      session.processor = processor;
    }

    // Audio is now capturing immediately — flip UI to active recording without waiting for WS!
    session.started = true;
    updateLiveHint(session);

    const readyInfo = await wsReady;
    if (active !== session || session.cancelled) return;
    session.wsReadyDone = true;
    session.punctuationMode = readyInfo?.punctuationMode || 'off';
    flushPendingPcm();
    if (session.stopping) {
      try { ws.send(JSON.stringify({ type: 'end' })); } catch { /* ignore */ }
    } else {
      updateLiveHint(session);
    }
  }

  function stopStreamingGracefully(session) {
    if (active !== session || session.stopping) return;
    session.stopping = true;
    stopParallelFullRecorder(session, { discard: false });
    teardownAudio(session, { keepWarm: true });
    updateLiveHint(session);
    const sendEnd = () => {
      if (active !== session || session.cancelled) return;
      if (session.ws?.readyState === WebSocket.OPEN) {
        try { session.ws.send(JSON.stringify({ type: 'end' })); } catch { /* ignore */ }
        clearTimeout(session.stopTimer);
        session.stopTimer = setTimeout(() => {
          finishSession(session, {
            message: session.insertedCount > 0 ? '实时语音已结束，可编辑后发送。' : '未检测到语音内容。',
            error: session.insertedCount === 0
          });
        }, 2500);
      } else {
        finishSession(session, {
          message: session.insertedCount > 0 ? '实时语音已结束，可编辑后发送。' : '未检测到语音内容。',
          error: session.insertedCount === 0
        });
      }
    };
    if (session.wsReadyDone) {
      sendEnd();
    } else if (session.wsReady) {
      // User spoke briefly and released while WS was finishing handshake — wait briefly so buffered PCM flushes!
      session.stopTimer = setTimeout(() => {
        finishSession(session, {
          message: session.insertedCount > 0 ? '实时语音已结束，可编辑后发送。' : '未检测到语音内容。',
          error: session.insertedCount === 0
        });
      }, 3500);
      session.wsReady.then(() => {
        if (active === session && !session.cancelled && session.stopping) {
          clearTimeout(session.stopTimer);
          session.stopTimer = setTimeout(() => {
            finishSession(session, {
              message: session.insertedCount > 0 ? '实时语音已结束，可编辑后发送。' : '未检测到语音内容。',
              error: session.insertedCount === 0
            });
          }, 2500);
        }
      }).catch(() => {});
    } else {
      sendEnd();
    }
  }

  // --- Mode 2: HTTP Cloud / Local Offline Segmented Fallback ---
  async function drainQueue(session) {
    if (session.draining) return;
    session.draining = true;
    try {
      while (active === session && !session.cancelled && session.queue.length) {
        const item = session.queue.shift();
        session.inFlight = true;
        updateLiveHint(session);
        try {
          const { text } = await transcribe(item.blob, item.format, session.controller.signal, { live: item.live });
          if (active !== session || session.cancelled) return;
          if (text && text.trim()) {
            session.insertedCount++;
            enqueueInsert(text, 'append');
            if (item.live && !session.stopping && session.deliveryMode === 'stream') schedulePausePolish(session);
          }
        } catch (error) {
          if (active !== session || session.cancelled) return;
          if (item.live) {
            feedback(localizeError(error, '语音转写失败，请检查配置。'), true, true);
          } else {
            finishSession(session, { message: localizeError(error, '语音转写失败，请重试。'), error: true });
            return;
          }
        } finally {
          session.inFlight = false;
        }
      }
    } finally {
      session.draining = false;
    }
    if (active !== session || session.cancelled) return;
    if (session.stopping && !session.pendingRecorders && !session.queue.length) {
      finishSession(session, {
        message: session.insertedCount > 0 ? '语音输入已结束，可编辑后发送。' : '未检测到语音内容，请靠近麦克风重试。',
        error: session.insertedCount === 0
      });
    } else {
      updateLiveHint(session);
    }
  }

  function startSegmentRecorder(session) {
    if (active !== session || session.cancelled || session.stopping || !session.stream) return;
    const recorder = new MediaRecorder(session.stream, {
      ...(session.mimeType ? { mimeType: session.mimeType } : {}),
      audioBitsPerSecond: 48_000
    });
    const chunks = [];
    const meta = { discard: false, live: session.vadEnabled, restartAfterStop: false };
    recorder.__moraiMeta = meta;
    session.recorder = recorder;
    session.rotating = false;
    session.vad?.resetSegment(performance.now());

    recorder.ondataavailable = event => {
      if (event.data && event.data.size) chunks.push(event.data);
    };
    recorder.onerror = () => {
      if (active !== session || session.cancelled) return;
      cancel({ clearFeedback: false });
      feedback('麦克风录音中断，请重试。', true);
    };
    recorder.onstop = () => {
      session.pendingRecorders = Math.max(0, session.pendingRecorders - 1);
      if (active !== session || session.cancelled) return;
      if (meta.restartAfterStop && !session.stopping && session.stream) {
        startSegmentRecorder(session);
      }
      const blob = new Blob(chunks);
      const format = (chunks[0]?.type || recorder.mimeType || session.mimeType || 'audio/webm').split(';', 1)[0];
      if (!meta.discard && blob.size > 0) {
        session.queue.push({ blob, format, live: meta.live });
        void drainQueue(session);
      } else if (session.stopping && !session.pendingRecorders && !session.queue.length && !session.inFlight) {
        finishSession(session, {
          message: session.insertedCount > 0 ? '语音输入已结束，可编辑后发送。' : '未检测到语音内容，请靠近麦克风重试。',
          error: session.insertedCount === 0
        });
      }
    };

    session.pendingRecorders++;
    recorder.start();
  }

  function rotateSegment(session, { discard = false } = {}) {
    if (active !== session || session.cancelled || session.stopping || session.rotating) return;
    const current = session.recorder;
    if (!current || current.state !== 'recording') return;
    session.rotating = true;
    current.__moraiMeta.discard = discard;
    current.__moraiMeta.live = true;
    current.__moraiMeta.restartAfterStop = true;
    session.recorder = undefined;
    try { current.stop(); } catch {
      session.rotating = false;
      startSegmentRecorder(session);
    }
  }

  function stopGracefully(session) {
    if (session.dictation) {
      session.stopping = true;
      setStatus('processing');
      void window.__moraiAndroid.stopDictation(false);
      return;
    }
    if (session.streaming) return stopStreamingGracefully(session);
    if (active !== session || session.stopping) return;
    session.stopping = true;
    const hadSpeech = !session.vadEnabled || !session.vad?.seenSignal() || session.vad.hasSpeech();
    const current = session.recorder;
    session.recorder = undefined;
    clearInterval(session.vadTimer);
    clearTimeout(session.fallbackTimer);
    session.vadTimer = undefined;
    session.fallbackTimer = undefined;
    if (current && current.state === 'recording') {
      current.__moraiMeta.restartAfterStop = false;
      current.__moraiMeta.discard = session.vadEnabled && session.vad.seenSignal() && !hadSpeech && session.insertedCount > 0;
      current.__moraiMeta.live = session.insertedCount > 0;
      try { current.stop(); } catch { /* ignore */ }
    }
    stopParallelFullRecorder(session, { discard: false });
    teardownAudio(session);
    if (!session.pendingRecorders && !session.queue.length && !session.inFlight) {
      finishSession(session, {
        message: session.insertedCount > 0 ? '语音输入已结束，可编辑后发送。' : '未检测到语音内容，请靠近麦克风重试。',
        error: session.insertedCount === 0
      });
    } else {
      updateLiveHint(session);
    }
  }

  async function startSession(mode) {
    if (useDictation()) {
      releaseWarmStream();
      const session = { dictation: true, started: true, triggerMode: mode, queue: [], controller: new AbortController() };
      active = session;
      setStatus('recording');
      feedback('本机离线听写中…', false, true);
      try {
        const text = await window.__moraiAndroid.dictate();
        if (active !== session) return;
        enqueueInsert(text);
        finishSession(session, { clearFeedback: true });
      } catch (error) {
        finishSession(session, { error: true, message: error.message });
      }
      return;
    }
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      feedback(window.moraiNativeTts || window.moraiFileSaver
        ? '当前连接无法录音，请改用 HTTPS 地址或公网加密中继，也可以使用输入法的语音键。'
        : '网页录音需要 HTTPS 和支持录音的浏览器。你也可以使用手机输入法的语音键。', true);
      return;
    }

    const delivery = deliveryMode();
    const useStreaming = Boolean(canStream() && typeof WebSocket === 'function' && (window.AudioContext || window.webkitAudioContext));
    if (!useStreaming && !window.MediaRecorder) {
      feedback('当前浏览器不支持网页录音，请使用手机输入法的语音键。', true);
      return;
    }

    const session = {
      controller: new AbortController(),
      queue: [],
      draining: false,
      inFlight: false,
      pendingRecorders: 0,
      insertedCount: 0,
      started: false,
      stopping: false,
      cancelled: false,
      rotating: false,
      vadEnabled: false,
      streaming: false,
      triggerMode: mode,
      deliveryMode: delivery,
      spanStart: null,
      spanEnd: null,
      manualEdited: false
    };
    active = session;
    setStatus('opening');
    feedback(
      useStreaming
        ? (delivery === 'whole' ? '正在准备本地整段录音…' : '正在连接本地实时语音引擎…')
        : '正在打开麦克风…',
      false,
      true
    );

    session.audioCtx = ensureSharedAudioContext();

    try {
      if (useStreaming) {
        await startStreamingSession(session);
        return;
      }

      const stream = await acquireMicStream(session, false);
      if (active !== session || session.cancelled) {
        stream.getTracks().forEach(track => track.stop());
        teardownAudio(session);
        return;
      }
      session.stream = stream;
      session.mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
        .find(type => MediaRecorder.isTypeSupported(type)) || '';

      if (delivery !== 'whole' && session.audioCtx) {
        try {
          if (session.audioCtx.state === 'suspended') await session.audioCtx.resume().catch(() => {});
          const source = session.audioCtx.createMediaStreamSource(stream);
          const analyser = session.audioCtx.createAnalyser();
          analyser.fftSize = 1024;
          const muteGain = session.audioCtx.createGain();
          muteGain.gain.value = 0;
          source.connect(analyser);
          analyser.connect(muteGain);
          muteGain.connect(session.audioCtx.destination);

          const samples = new Uint8Array(analyser.fftSize);
          const vad = createVadDetector();
          const vadStartedAt = performance.now();
          let lastHadSpeech = false;
          session.source = source;
          session.analyser = analyser;
          session.muteGain = muteGain;
          session.vad = vad;
          session.vadEnabled = true;
          session.vadTimer = setInterval(() => {
            if (active !== session || session.stopping || session.cancelled || session.rotating) return;
            const now = performance.now();
            analyser.getByteTimeDomainData(samples);
            const rms = computeRms(samples);
            if (!vad.seenSignal() && now - vadStartedAt > 2000 && rms < 0.0002) {
              clearInterval(session.vadTimer);
              session.vadTimer = undefined;
              session.vadEnabled = false;
              session.fallbackTimer = setTimeout(() => {
                if (active === session && !session.stopping) stopGracefully(session);
              }, FALLBACK_MAX_RECORDING_MS);
              updateLiveHint(session);
              return;
            }
            const action = vad.step(rms, now);
            const hasSpeechNow = vad.hasSpeech();
            if (hasSpeechNow !== lastHadSpeech) {
              lastHadSpeech = hasSpeechNow;
              updateLiveHint(session);
            }
            if (action === 'flush') {
              lastHadSpeech = false;
              rotateSegment(session, { discard: false });
            } else if (action === 'discard') {
              lastHadSpeech = false;
              rotateSegment(session, { discard: true });
            }
          }, VAD_INTERVAL_MS);
        } catch {
          session.vadEnabled = false;
        }
      }

      session.started = true;
      startSegmentRecorder(session);
      if (delivery === 'hybrid' && session.vadEnabled) {
        startParallelFullRecorder(session, stream);
      }
      if (!session.vadEnabled) {
        session.fallbackTimer = setTimeout(() => {
          if (active === session && !session.stopping) stopGracefully(session);
        }, delivery === 'whole' ? WHOLE_MAX_RECORDING_MS : FALLBACK_MAX_RECORDING_MS);
      }
      updateLiveHint(session);
    } catch (error) {
      if (active !== session) return;
      cancel();
      const messages = {
        NotAllowedError: microphonePermissionMessage(),
        NotFoundError: '找不到可用麦克风。',
        NotReadableError: '无法读取麦克风，请检查麦克风是否被其他应用占用。'
      };
      feedback(messages[error.name] || error.message || '无法开始录音，可以使用手机输入法的语音键。', true);
    }
  }

  function releaseHold(pointerId) {
    if (holdPointerId === null) return;
    if (pointerId !== undefined && pointerId !== holdPointerId) return;
    clearHoldListeners();
    if (!active || active.triggerMode !== 'hold') return;
    if (!active.started) {
      const quickTap = Date.now() - holdStartedAt < 220;
      cancel({ clearFeedback: !quickTap });
      if (quickTap) feedback('当前为长按说话模式：请按住麦克风说话，松开结束。', false);
      return;
    }
    if (!active.stopping) stopGracefully(active);
  }

  function onWindowPointerUp(event) {
    releaseHold(event.pointerId);
  }

  button.addEventListener('pointerdown', event => {
    if (triggerMode() !== 'hold') return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    if (active) {
      if (active.stopping || !active.started) cancel();
      return;
    }
    holdPointerId = event.pointerId ?? 0;
    holdStartedAt = Date.now();
    try { button.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowPointerUp);
    void startSession('hold');
  });

  button.addEventListener('pointerup', event => {
    if (holdPointerId !== null) releaseHold(event.pointerId);
  });
  button.addEventListener('pointercancel', event => {
    if (holdPointerId !== null) releaseHold(event.pointerId);
  });
  button.addEventListener('contextmenu', event => {
    if (triggerMode() === 'hold') event.preventDefault();
  });

  button.addEventListener('click', async event => {
    if (triggerMode() === 'hold' && event.detail > 0) return;
    if (active) {
      if (active.stopping || !active.started) return cancel();
      return stopGracefully(active);
    }
    await startSession('toggle');
  });

  window.addEventListener('pagehide', () => cancel({ releaseMic: true }));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancel({ releaseMic: true });
  });

  function syncTriggerMode() {
    if (!active) setStatus();
  }
  setStatus();
  return { cancel, syncTriggerMode };
}
