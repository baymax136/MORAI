import { openVoiceStream } from './voice-stream.js';
import { dictateOnDevice, finishPhoneText, listenOnPhone, phoneModels } from './phone-speech.js?v=voice-bundle-1';
import { writeSpeechRange } from './speech-tools.js';
import { finalNumberChoices } from './speech-numbers.js';
import { invalidSpeechPorts, repairPauseText, checkTranscriptRevision, shouldStartNewParagraph } from './speech-format.js';
import { focusMicrophone, prepareVoiceFocus, voiceConstraints } from './voice-focus.js?v=voice-hold-1';
import { localizeError, microphonePermissionMessage } from './error-text.js';

const VAD_INTERVAL_MS = 60;
const HOLD_DELAY_MS = 220;
const PAUSE_FLUSH_MS = 500;
const MIN_SPEECH_MS = 250;
const LONG_SPEECH_LULL_AFTER_MS = 4_500;
const LONG_SPEECH_LULL_MS = 180;
const MAX_SEGMENT_SPEECH_MS = 8_000;
const IDLE_RESET_MS = 12_000;
const FALLBACK_MAX_RECORDING_MS = 60_000;
const WHOLE_MAX_RECORDING_MS = 120_000;
const WARM_MIC_IDLE_MS = 20_000;
const PAUSE_POLISH_DELAY_MS = 1_100;

// The paired Voice 3.0 socket does not depend on a conversation subscription.
// Let the user dictate a draft while history loads, without changing the
// sending rules or enabling any cloud provider during connection recovery.
export function canDraftWhileConnecting(state, thread, capabilities) {
  return Boolean(thread && ['connecting', 'history'].includes(state?.connection) &&
    (!state.threadId || state.threadId === thread) && !state.readOnly && !state.error &&
    !state.desktopPrompt && state.canSend !== false && !capabilities?.speechProvider &&
    capabilities?.voice3 === true && capabilities.streamingTranscription === true &&
    capabilities.serverTranscription === true);
}

function joinBufferedSegments(parts, paragraphBreak = false) {
  let out = '';
  for (const raw of parts || []) {
    const cleaned = String(raw || '').trim();
    if (!cleaned) continue;
    if (!out) {
      out = cleaned;
      continue;
    }
    const needsSpace = /[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(cleaned);
    out += (paragraphBreak ? '\n' : needsSpace ? ' ' : '') + cleaned;
  }
  return out;
}

export function insertTranscript(input, text, { preferEndWhenUnfocused = true, paragraphBreak = false } = {}) {
  const cleaned = String(text ?? '').trim();
  if (!cleaned) return false;
  const focused = typeof document !== 'undefined' && document.activeElement === input;
  const start = focused || !preferEndWhenUnfocused ? (input.selectionStart ?? input.value.length) : input.value.length;
  const end = focused || !preferEndWhenUnfocused ? (input.selectionEnd ?? start) : start;
  const before = input.value.slice(0, start);
  const after = input.value.slice(end);
  const spaceBefore = paragraphBreak && before.trim() && !before.endsWith('\n') ? '\n'
    : /[A-Za-z0-9]$/.test(before) && /^[A-Za-z0-9]/.test(cleaned) ? ' ' : '';
  const spaceAfter = /[A-Za-z0-9]$/.test(cleaned) && /^[A-Za-z0-9]/.test(after) ? ' ' : '';
  const available = Math.max(0, 6000 - (input.value.length - (end - start)));
  if (!available) return false;
  const insertion = (spaceBefore + cleaned + spaceAfter).slice(0, available);
  writeSpeechRange(input, insertion, start, end);
  return true;
}

// Hold a large rollback for one more hypothesis. Appends and small edits
// remain instant, and a final always wins even when the recognizer jumps.
export function stableSpeechPreview() {
  let shown = '', waiting = '';
  return text => {
    let common = 0;
    while (common < Math.min(shown.length, text.length) && shown[common] === text[common]) common++;
    if (text && shown.length - common > 4 && !waiting) {
      waiting = text;
      return null;
    }
    waiting = '';
    shown = text;
    return text;
  };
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
    if (rangePrefix === null || paragraphBreak) {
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
      writeSpeechRange(input, insertion, start, end);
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
    shiftAfter(boundary, delta) {
      if (start !== null && start >= boundary) {
        start += delta;
        end += delta;
      }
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
  phoneSpeech,
  localScope = () => undefined,
  onStart,
  onLocalEnd,
  onTiming,
  getDictationFormat = () => undefined,
  getVoiceFocus = () => 'standard',
  canStream = () => false,
  useVoice3 = () => false,
  canCloudRefine = () => false,
  getSpeechProvider = () => '',
  canPreviewPolish = () => false,
  speechTools,
  getTriggerMode = () => 'toggle',
  getLayoutMode = () => 'single',
  hidePolishButton = () => false,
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
  let pendingRevision;
  let composing = false;
  let programmatic = false;
  let pendingInserts = [];
  let holdPointerId = null;
  let holdTimer;
  let sharedAudioCtx = null;
  let sharedWorkletPromise = null;
  let warmStream = null;
  let warmGain;
  let warmStreamTimer;
  // Keep at most one interrupted phone draft in this WebView. Never store
  // PCM, speaker data, authorization or a request to restart the microphone.
  const draftKey = 'morai:phone-draft:v1';
  const draftLifetime = 10 * 60_000;
  let checkedScope;
  function checkpoint(session) {
    if (!session?.phone || active !== session || !session.scope || session.scope !== localScope()) return;
    const buffered = !session.manualEdited && session.bufferedVoice?.();
    const text = buffered ? joinBufferedSegments([input.value, buffered]) : input.value;
    try {
      if (text.trim()) sessionStorage.setItem(draftKey, JSON.stringify({
        scope: session.scope, text: text.slice(0, 6000), at: Date.now()
      }));
      else sessionStorage.removeItem(draftKey);
      checkedScope = undefined;
    } catch { /* Storage can be disabled. Live dictation still works. */ }
  }
  function clearCheckpoint(session) {
    if (session?.phone && session.scope) {
      try { sessionStorage.removeItem(draftKey); } catch {}
    }
  }
  function restoreDraft() {
    if (!phoneSpeech || active || input.disabled || document.hidden) return;
    const scope = localScope();
    if (!scope || checkedScope === scope) return;
    checkedScope = scope;
    let draft;
    try {
      draft = JSON.parse(sessionStorage.getItem(draftKey));
      if (!draft) return;
      const age = Date.now() - draft.at;
      const valid = age >= 0 && age <= draftLifetime && typeof draft.text === 'string' &&
        draft.text.length <= 6000 && draft.text.trim();
      if (valid && draft.scope !== scope) return;
      sessionStorage.removeItem(draftKey);
      if (!valid || input.value) return;
    } catch { return; }
    writeSpeechRange(input, draft.text, 0, 0);
    feedback('已恢复中断前的听写草稿，请核对后再发送。');
  }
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
  const shouldAutoPolish = () => Boolean(polishText && (canAutoPolish() || layoutMode() === 'single' || hidePolishButton()));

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
        polishButton.hidden = hidePolishButton();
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
      } else if (!insertTranscript(input, entry.text, entry.options)) {
        overflow = true;
      }
    }
    if (overflow) feedback('输入框已达到 6000 字符。', true);
  }

  function discardRevision() {
    pendingRevision?.previewTask?.controller.abort();
    pendingRevision?.controller.abort();
    pendingRevision = undefined;
  }
  input.form?.addEventListener('submit', event => {
    // A send during the brief CPU preview must neither submit unverified
    // words nor send only the text that preceded the recording.
    if (!active?.undoPreview || active.manualEdited) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (active.started && !active.stopping) stopGracefully(active);
    feedback('正在核对原声，成稿后请再点发送。', false, true);
  }, true);
  input.addEventListener('compositionstart', () => {
    composing = true;
    discardRevision();
    if (active?.voice3) active.manualEdited = true;
  });
  input.addEventListener('compositionend', () => {
    composing = false;
    flushPendingInserts();
  });
  const portWarning = typeof document !== 'undefined' && document.getElementById?.(input.id + '-speech-warning');
  const warningLabel=portWarning?.textContent;
  function resetNumbers() {
    if (!portWarning) return;
    portWarning.hidden=true;
    portWarning.textContent=warningLabel;
  }
  function showNumbers(session, hints, start, end, choices) {
    if (!portWarning) return;
    resetNumbers();
    const value=input.value, raw=value.slice(start,end);
    choices ??= finalNumberChoices(raw,hints);
    if (!choices.length) {
      portWarning.hidden=!invalidSpeechPorts(raw);
      return;
    }
    const field=choices[0];
    portWarning.hidden=false;
    const row=document.createElement('div');
    row.className='speech-number-options';
    const title=document.createElement('span');
    title.textContent=field.label+' '+field.from+field.unit+
      (field.outOfRange?' 超出 0–65535 范围':' 识别有分歧')+(choices.length>1?'（还有 '+(choices.length-1)+' 处）':'');
    row.append(title);
    for (const choice of [...field.candidates,null]) {
      const button=document.createElement('button');
      button.type='button';
      button.textContent=choice==null?'保留原文':'改为 '+choice+field.unit;
      button.onclick=()=>{
        if (!portWarning.contains(row)) return;
        if (input.disabled || composing || active || value!==input.value ||
            session.scope && localScope()!==session.scope) return resetNumbers();
        const remaining=choices.slice(1);
        if (choice!=null) {
          discardRevision();
          const from=start+field.start;
          const patch=replaceInputSpan(from,from+field.from.length,field.from,choice,true);
          if (!patch) return resetNumbers();
          const delta=choice.length-field.from.length;
          end+=delta;
          for (const later of remaining) { later.start+=delta; later.end+=delta; }
          review(session,start,end);
        }
        if (remaining.length) showNumbers(session,hints,start,end,remaining);
        else resetNumbers();
      };
      row.append(button);
    }
    portWarning.replaceChildren(row);
  }
  input.addEventListener('input', () => {
    if (portWarning && !portWarning.hidden) resetNumbers();
    if (!programmatic) discardRevision();
    if (!programmatic && active) {
      active.manualEdited = true;
      checkpoint(active);
      cancelPausePolish(active);
      if (active.reconnecting) return cancel({ clearFeedback: true });
      if (active.streaming && liveInserter.hasActivePartial()) active.skipEditedPartial = true;
      if (active.streaming) liveInserter.reanchor();
    }
  });

  function enqueueInsert(text, kind = 'append', options) {
    if (input.disabled) return;
    if (kind === 'append' && !text) return;
    if (text && active?.terms) text = active.terms.correct(text);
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
      programmatic = true;
      try { ok = insertTranscript(input, text, options); } finally { programmatic = false; }
      if (ok && active && input.selectionEnd > startPos) {
        if (active.spanStart == null || startPos < active.spanStart) active.spanStart = startPos;
        active.spanEnd = input.selectionEnd;
      }
    }
    if (!ok && text) feedback('输入框已达到 6000 字符。', true);
    if (ok && text && active?.timing && active.timing.first == null) {
      active.timing.first = Math.round(performance.now() - active.timing.start);
    }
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
    button.title = useVoice3() && !useDictation() ? 'MORAI Voice 3.0 · ' + label : label;
    // Touch screens have no hover interval. Prepare just the processor while
    // the paired composer is visible. Only a recording gesture can open a mic.
    if (!state && !sharedAudioCtx && button.isConnected && (useVoice3() || (mode === 'hold' && canStream())) && !useDictation() &&
        window.isSecureContext && typeof window.AudioWorkletNode === 'function' &&
        !document.hidden && button.getClientRects().length) {
      const ctx = ensureSharedAudioContext(false);
      void ensureWorkletLoaded(ctx);
      void prepareVoiceFocus(ctx, getVoiceFocus());
    }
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
    if (session.voice3) {
      setStatus(session.stopping ? 'processing' : 'recording');
      const label = delivery === 'whole' ? '整段录音' : '实时初稿';
      const cue = session.pauseRefine && delivery !== 'whole' ? '停顿自动精修 · ' + endCue : endCue;
      const hint = session.stopping ? '正在整理成稿…' :
        session.undoPreview ? '本地快速预览，正在核对原声' :
        session.warming ? '模型加载中，已保留开头的录音' : label + ' · ' + cue;
      feedback('MORAI Voice 3.0 · ' + hint, false, true);
      return;
    }
    if (session.streaming) {
      if (session.stopping) {
        setStatus('processing');
        feedback(
          delivery === 'whole'
            ? '正在整段转写与整理标点…'
            : delivery === 'hybrid'
              ? (session.pauseRefine ? '正在核对最后一段…' : '正在整段精修并替换草稿…')
              : '正在收尾最后一句并整理标点…',
          false,
          true
        );
      } else {
        setStatus('recording');
        if (delivery === 'whole') {
          feedback(isHold ? '按住整段录音中（松开后一次性转写）' : '整段录音中（说完一次性转写，不中途切句）· 再点结束', false, true);
        } else if (session.pauseRefine) {
          feedback('录音中，停顿时自动精修上一段 · ' + endCue, false, true);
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

  function ensureSharedAudioContext(resume = true) {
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
    if (!resume && sharedAudioCtx.state === 'running') {
      void sharedAudioCtx.suspend().catch(() => {});
    } else if (resume && sharedAudioCtx.state === 'suspended') {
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

  function sameVoiceTarget(session) {
    return useVoice3() && !useDictation() && (!session.scope || session.scope === localScope());
  }

  async function preparePairedRecorder(session, ready) {
    let timer;
    try {
      // Do not claim to be recording while the worklet module is opening.
      // A slow or unsupported webview still has a bounded fallback.
      return await Promise.race([ready, new Promise(resolve => {
        timer = setTimeout(() => resolve(false), 2400);
        session.controller.signal.addEventListener('abort', () => resolve(false), { once: true });
      })]);
    } finally { clearTimeout(timer); }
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
    if (active !== session || session.cancelled) {
      raw.getTracks().forEach(track => track.stop());
      return raw;
    }
    session.openingStream = raw;
    const capture = await focusMicrophone(raw, mode, session.audioCtx, {
      direct: session.voice3, immediate: session.triggerMode === 'hold'
    });
    session.openingStream = null;
    if (active !== session || session.cancelled) {
      capture.dispose();
      raw.getTracks().forEach(track => track.stop());
    } else {
      session.capture = { raw, gain, node: capture.node, dispose: capture.dispose };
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
    if (session.voice3) {
      keepWarm = false;
      input.removeAttribute?.('data-voice-draft');
    }
    session.openingStream?.getTracks().forEach(track => track.stop());
    session.openingStream = null;
    clearInterval(session.vadTimer);
    clearTimeout(session.fallbackTimer);
    clearTimeout(session.stopTimer);
    clearTimeout(session.tailTimer);
    clearTimeout(session.flushTimer);
    session.onFlushed = null;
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
    if (session.stream || session.capture) {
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
    clearTimeout(holdTimer);
    holdTimer = undefined;
    holdPointerId = null;
    window.removeEventListener('pointerup', onWindowPointerUp);
    window.removeEventListener('pointercancel', onWindowPointerUp);
  }

  function cancelPausePolish(session, keepRequest = false) {
    if (!session) return;
    clearTimeout(session.pausePolishTimer);
    session.pausePolishTimer = undefined;
    if (session.pausePolishController && !keepRequest) {
      session.previewTask = null;
      try { session.pausePolishController.abort(); } catch { /* ignore */ }
      session.pausePolishController = undefined;
    }
  }

  function schedulePausePolish(session) {
    if (!session || active !== session || session.stopping || session.cancelled || session.manualEdited) return;
    if (session.lite || !shouldAutoPolish() || input.disabled) return;
    if (session.previewTask?.rawSegment === input.value.slice(session.spanStart, session.spanEnd)) return;
    cancelPausePolish(session);
    session.pausePolishTimer = setTimeout(() => {
      session.pausePolishTimer = undefined;
      void runPausePolish(session);
    }, Math.max(100, Number(pausePolishDelayMs) || PAUSE_POLISH_DELAY_MS));
  }

  async function runPausePolish(session) {
    if (!session || active !== session || session.stopping || session.cancelled || session.manualEdited) return;
    if (!shouldAutoPolish() || input.disabled || composing) return;
    const speculative = session.streaming && session.deliveryMode === 'hybrid';
    if (!speculative && session.streaming && liveInserter.hasActivePartial()) return;
    const s = session.spanStart;
    const e = session.spanEnd;
    if (s === null || e === null || e <= s || e > input.value.length) return;
    const rawSegment = input.value.slice(s, e);
    if (rawSegment.trim().length < 4 || rawSegment === session.lastPolishedText || rawSegment === session.preview?.rawSegment) return;

    const controller = new AbortController();
    session.pausePolishController = controller;
    try {
      const task = polishText(rawSegment, controller.signal, { localPreview: true });
      if (speculative) session.previewTask = { rawSegment, controller, task };
      const result = await task;
      if (controller.signal.aborted || active !== session || session.cancelled || session.manualEdited) return;
      if (!speculative && session.streaming && liveInserter.hasActivePartial()) return;
      const cleaned = typeof result?.text === 'string' ? checkTranscriptRevision(rawSegment, result.text.trim(), getDictationFormat()) : '';
      if (!cleaned || input.value.length - (e - s) + cleaned.length > 6000) return;
      if (input.value.slice(s, e) !== rawSegment) return;
      if (speculative) {
        // Preview never edits the streaming caret. Validate again on completion.
        session.preview = { rawSegment, cleaned };
        return;
      }
      const leadingNewline = rawSegment.startsWith('\n') && !cleaned.startsWith('\n') ? '\n' : '';
      const replacement = leadingNewline + cleaned;
      session.lastPolishedText = replacement;
      if (replacement !== rawSegment) {
        programmatic = true;
        try {
          writeSpeechRange(input, replacement, s, e);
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
      if (session.previewTask?.controller === controller) session.previewTask = null;
      if (session.pausePolishController === controller) session.pausePolishController = undefined;
    }
  }

  function replaceInputSpan(start, end, expectedRaw, nextText, preserveCaret = false) {
    if (input.disabled || start === null || end === null || end < start || end > input.value.length) return null;
    if (input.value.slice(start, end) !== expectedRaw) return null;
    const cleaned = String(nextText ?? '').trim();
    if (!cleaned) return null;
    const leadingNewline = expectedRaw.startsWith('\n') && !cleaned.startsWith('\n') ? '\n' : '';
    const replacement = leadingNewline + (expectedRaw.startsWith(' ') ? ' ' : '') + cleaned +
      (expectedRaw.endsWith(' ') ? ' ' : '');
    if (input.value.length - (end - start) + replacement.length > 6000) return null;
    if (replacement !== expectedRaw) {
      programmatic = true;
      try {
        writeSpeechRange(input, replacement, start, end, preserveCaret);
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

  function review(session, start, end) {
    speechTools?.review(start, end, session.original, session.terms?.id);
  }

  async function reviseDraft(session, start, end, initial, { cloudAudio, repunctuate, polish, message }) {
    const signal = session.controller.signal;
    pendingRevision = session;
    let raw = initial;
    const valid = () => pendingRevision === session && !signal.aborted && !input.disabled &&
      !composing && input.value.slice(start, end) === raw;
    const apply = candidate => {
      if (!valid()) return false;
      const checked = checkTranscriptRevision(raw, candidate, getDictationFormat());
      if (!checked) return false;
      const text = session.terms?.correct(checked) ?? checked;
      const result = replaceInputSpan(start, end, raw, text);
      if (!result) return false;
      raw = result.text;
      end = result.end;
      if (result.changed) review(session, start, end);
      return true;
    };
    try {
      if (cloudAudio) {
        feedback('正在用完整录音进行云端精修…', false, true);
        try {
          const audio = await cloudAudio;
          if (!valid()) return;
          const result = audio?.blob?.size && canCloudRefine()
            ? await transcribe(audio.blob, audio.format, signal, { live: false, refine: true }) : null;
          const accepted = result?.text && apply(result.text.trim());
          message = accepted ? '已完成云端录音精修。' : '精修结果未通过检查，已保留实时草稿。';
          repunctuate = !accepted;
        } catch {
          message = '云端精修失败，已保留实时草稿。';
          repunctuate = true;
        }
      }
      if (!valid()) return;
      if (polish && raw.trim().length >= 4 && polishText) {
        const preview = session.preview;
        const equivalent = preview && (preview.rawSegment === raw ||
          (preview.rawSegment + '。' === raw && preview.cleaned.endsWith('。')));
        const cached = equivalent && checkTranscriptRevision(raw, preview.cleaned, getDictationFormat());
        feedback('正在整理语音草稿…', false, true);
        const pending = session.previewTask?.rawSegment === raw ? session.previewTask.task : null;
        const result = cached || (await (pending || polishText(raw, signal, { repunctuate })))?.text;
        if (!valid()) return;
        if (result && result !== raw && apply(result)) message = '已整理语音草稿，可编辑或恢复原文。';
      }
      if (valid()) feedback(message || '语音输入已结束，可编辑后发送。');
    } catch (error) {
      if (valid()) feedback(error?.message || '整理失败，已保留原文。', true);
    } finally {
      if (pendingRevision === session) pendingRevision = undefined;
    }
  }

  // Include silent and interrupted attempts. Only measurements leave the composer.
  function reportTiming(session, outcome) {
    const timing = session.timing;
    if (!timing) return;
    const now = performance.now();
    timing.duration = Math.round(now - timing.start);
    timing.outcome = outcome;
    if (timing.stopped != null && !session.cancelled) timing.stop = Math.round(now - timing.stopped);
    if (!session.cancelled && session.spanStart != null && session.spanEnd != null) {
      timing.invalidPorts = invalidSpeechPorts(input.value.slice(session.spanStart, session.spanEnd));
      if (portWarning && !session.manualEdited && (timing.invalidPorts || session.numberChoices?.length))
        showNumbers(session,session.numberChoices,session.spanStart,session.spanEnd);
    }
    onTiming?.(timing);
  }

  function finishSession(session, { clearFeedback = false, message = '', error = false, outcome } = {}) {
    if (active !== session) return;
    session.undoPreview?.();
    active = undefined;
    clearCheckpoint(session);
    if (session.dictation || session.voice3) onLocalEnd?.();
    reportTiming(session, outcome || (error ? 'failed' : session.timing.first == null && !session.original ? 'empty' : 'done'));
    if (session.phone) {
      session.controller.abort();
      if (!error && !session.manualEdited && session.original) review(session, session.spanStart, session.spanEnd);
    }
    const reuse = !error && !session.manualEdited && session.previewTask &&
      session.previewTask.rawSegment === input.value.slice(session.spanStart, session.spanEnd);
    cancelPausePolish(session, reuse);
    clearHoldListeners();
    liveInserter.reset();
    session.transport?.close();
    stopParallelFullRecorder(session, { discard: error });
    teardownAudio(session, { keepWarm: !error && session.streaming });
    setStatus();
    if (!error && session.voice3 && !session.manualEdited && session.original && session.insertedCount) {
      review(session, session.spanStart, session.spanEnd);
    }
    if (!error && !session.voice3 && !session.dictation && session.insertedCount > 0 && !session.manualEdited) {
      const s = session.spanStart;
      const e = session.spanEnd;
      if (s !== null && e !== null && e > s && e <= input.value.length) {
        const rawSegment = input.value.slice(s, e);
        session.original ||= rawSegment;
        review(session, s, e);
        const cloudAudio = session.deliveryMode === 'hybrid' && session.fullAudioPromise;
        const repunctuate = session.deliveryMode === 'hybrid' && !session.serverReplaced ||
          session.deliveryMode === 'whole' && session.needsRepunctuate;
        const polish = session.lite ? false : cloudAudio ? canAutoPolish() : Boolean(polishText &&
          (repunctuate || (shouldAutoPolish() && (!session.serverReplaced || canAutoPolish()))) &&
          (repunctuate || rawSegment !== session.lastPolishedText));
        if (cloudAudio || polish) {
          void reviseDraft(session, s, e, rawSegment, { cloudAudio, repunctuate, polish, message });
          return;
        }
      }
    }
    if (reuse) cancelPausePolish(session);
    if (message) feedback(message, error);
    else if (clearFeedback) feedback('');
  }

  function cancel({ clearFeedback = true, releaseMic = false, interrupted = false } = {}) {
    clearHoldListeners();
    pendingInserts = [];
    discardRevision();
    speechTools?.reset();
    resetNumbers();
    if (releaseMic) releaseWarmStream();
    if (!active) return;
    const session = active;
    session.undoPreview?.();
    if (interrupted) checkpoint(session);
    else clearCheckpoint(session);
    active = undefined;
    if (session.dictation || session.voice3) onLocalEnd?.();
    cancelPausePolish(session);
    session.cancelled = true;
    reportTiming(session, interrupted ? 'interrupted' : 'cancelled');
    if (session.dictation) void (window.__moraiAndroid ?? window.moraiPhoneSpeech).stopDictation(true);
    session.stopping = true;
    session.queue.length = 0;
    session.controller.abort();
    liveInserter.reset();
    session.transport?.close();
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
  async function startStreamingSession(session, earlyCapture) {
    session.streaming = true;
    session.bufferedFinals = [];
    session.bufferedPartial = '';
    session.serverWholeFinal = false;
    session.serverReplaced = false;
    session.needsRepunctuate = false;
    liveInserter.reset();
    const delivery = session.deliveryMode || 'stream';
    let prefix = '', committed = '', original = '';
    // Frame numbers identify confirmed audio on this socket. A revision may
    // arrive after the next partial or even another final has been inserted.
    const ranges = new Map();
    const stable = stableSpeechPreview();
    // Voice 3 sends complete, revisable hypotheses. Keep a single owned span
    // and never run the old cloud recorder, pause polisher or rewriter on it.
    let expected, from, to, selectedText;
    if (session.voice3) {
      expected = input.value;
      const focused = document.activeElement === input || session.hadFocus;
      from = focused ? input.selectionStart ?? expected.length : expected.length;
      to = focused ? input.selectionEnd ?? from : from;
      selectedText = expected.slice(from, to);
    }
    function undoPreview() {
      session.undoPreview = undefined;
      if (session.manualEdited || input.value !== expected || composing) return;
      programmatic = true;
      try {
        writeSpeechRange(input, selectedText, from, to);
        input.setSelectionRange?.(from, from + selectedText.length);
      } finally { programmatic = false; }
      session.insertedCount = 0;
      session.spanStart = session.spanEnd = null;
    }
    function voice3Message(msg) {
      if (!sameVoiceTarget(session)) return cancel({ releaseMic: true });
      if (msg.type === 'error') return finishSession(session, { message: msg.error || '语音服务不可用。', error: true });
      if (msg.type === 'ready' || msg.type === 'voiceReady') {
        if (msg.type === 'ready' && !msg.voice3) return finishSession(session, { message: '电脑语音设置已变化，请刷新后重试。', error: true });
        session.reconnecting = false;
        session.warming = !!msg.warming;
        if (msg.type === 'ready') session.pauseRefine = msg.pauseRefine;
        if (msg.vad === false) session.pauseRefine = false;
        if (session.started) updateLiveHint(session);
        return;
      }
      if (msg.type === 'refining') {
        if (session.stopping) armFinishTimeout(session, 60000);
        return;
      }
      if (msg.type === 'done') {
        session.original = msg.original;
        const ok = session.committed || session.manualEdited;
        const hint = session.manualEdited ? '已保留你的手动编辑。' :
          session.overflow ? '输入框空间不足，已保留原有文字。' :
          !session.committed ? '没有听清，请再说一次。' :
          msg.degraded ? '本地整理模型暂不可用，已保留识别结果。' :
          msg.mode === 'review' ? '原声有歧义，已保留初稿，请核对。' :
          'MORAI Voice 3.0 · 已完成，可编辑后发送。';
        return finishSession(session, { message: hint, error: !ok, outcome: ok ? 'done' : 'empty' });
      }
      const final = msg.type === 'final';
      const preview = msg.type === 'preview';
      if ((!final && ((!preview && msg.type !== 'partial') || delivery === 'whole')) || !msg.text) return;
      if (preview && (session.primaryDraft || session.committed)) return;
      if (session.manualEdited || composing || input.disabled || input.value !== expected) {
        session.manualEdited = true;
        return;
      }
      if (msg.refined) stable('');
      if (!final && !preview && stable(msg.text) === null) return;
      const text = msg.text.trim();
      if (!text) return;
      const left = /[A-Za-z0-9]$/.test(expected.slice(0, from)) && /^[A-Za-z0-9]/.test(text) ? ' ' : '';
      const right = /[A-Za-z0-9]$/.test(text) && /^[A-Za-z0-9]/.test(expected.slice(to)) ? ' ' : '';
      const piece = left + text + right;
      if (expected.length - (to - from) + piece.length > 6000) {
        session.overflow = true;
        return;
      }
      programmatic = true;
      try {
        if (piece !== expected.slice(from, to)) writeSpeechRange(input, piece, from, to);
      } finally { programmatic = false; }
      expected = input.value;
      to = from + piece.length;
      session.spanStart = from;
      session.spanEnd = to;
      session.insertedCount = 1;
      session.overflow = false;
      session.committed = final;
      const wasPreview = !!session.undoPreview;
      if (!preview) session.primaryDraft = true;
      session.undoPreview = preview ? undoPreview : undefined;
      if (preview !== wasPreview && !final) updateLiveHint(session);
      session.timing.first ??= Math.round(performance.now() - session.timing.start);
      if (!final) input.setAttribute?.('data-voice-draft', '');
    }
    function reviseUtterance(msg) {
      const range = ranges.get(msg.frame);
      if (!session.phone) ranges.delete(msg.frame);
      if (!range || !msg.text || session.manualEdited || composing || input.disabled) return;
      const text = session.terms?.correct(msg.text) ?? msg.text;
      const result = replaceInputSpan(range.start, range.end, range.value, text, true);
      if (!result?.changed) return;
      const delta = result.end - range.end;
      liveInserter.shiftAfter(range.end, delta);
      session.spanEnd += delta;
      committed = input.value.slice(session.spanStart, session.spanStart + committed.length + delta);
      for (const next of ranges.values()) {
        if (next.start < range.end) continue;
        next.start += delta;
        next.end += delta;
      }
      if (session.phone) {
        range.end = result.end;
        range.value = result.text;
      }
      if (!session.stopping && !liveInserter.hasActivePartial()) {
        feedback('已纠正上一段，可继续说话。', false, true);
      }
    }
    // Keep frame boundaries until all paired reviews and speaker decisions
    // have arrived. Apply only exact, untouched ranges in reverse order.
    function finishPhoneDraft(msg) {
      if (!speechTools?.review || session.manualEdited || composing || input.disabled) return;
      const { spanStart, spanEnd } = session;
      if (spanStart == null || spanEnd == null || input.value.slice(spanStart, spanEnd) !== committed ||
          !msg.original || input.value.length - committed.length + msg.original.length > 6000) return;
      let next = committed, removed = 0, partial = 0;
      const appliedFrames = new Set();
      const targets = [];
      if (session.speakerFilter) {
        for (const id of msg.omit || []) if (ranges.has(id)) targets.push({ frame:id, range: ranges.get(id) });
        for (const edit of msg.patches || []) if (ranges.has(edit.frame)) targets.push({ frame:edit.frame, range: ranges.get(edit.frame), edit });
      }
      targets.sort((a, b) => b.range.start - a.range.start);
      for (const { frame, range: { start, end, value }, edit } of targets) {
        if (start < spanStart || end > spanEnd || input.value.slice(start, end) !== value) continue;
        if (edit && value.trim() !== edit.before.trim()) continue;
        const replacement = edit ? value.replace(edit.before.trim(), () => edit.text.trim()) : '';
        next = next.slice(0, start - spanStart) + replacement + next.slice(end - spanStart);
        appliedFrames.add(frame);
        if (edit) partial += edit.removed;
        else removed++;
      }
      if (!next.trim()) return;
      // A late PC revision may have completed a sentence across a pause.
      next = finishPhoneText(next, msg.joins, getDictationFormat());
      if (next === committed) return;
      const patch = replaceInputSpan(spanStart, spanEnd, committed, next, true);
      if (!patch?.changed) return;
      session.spanEnd = patch.end;
      if (msg.capture?.speakerFiltered != null) {
        for (const row of msg.capture.segmentLog || []) if (appliedFrames.has(row.frame)) row.filter = 'cut';
        msg.capture.speakerPartial = partial;
        msg.capture.speakerFiltered = removed + partial;
      }
    }
    function message(msg) {
      if (active !== session || session.cancelled) return;
      if (session.voice3) return voice3Message(msg);
      if (msg.type === 'partial' || msg.type === 'final') {
        if (msg.type === 'final') stable('');
        if (session.skipEditedPartial) {
          if (msg.type === 'final') session.skipEditedPartial = false;
          return;
        }
        if (msg.type === 'partial' && stable(msg.text || '') === null) return;
      }
      if (session.phone) {
        if (msg.type === 'reviewConnection') {
          session.reviewOffline = !msg.connected;
          if (session.started && !session.stopping) {
            feedback(msg.connected ? '复核已恢复，继续听写中。' : msg.congested ?
              '复核积压，手机继续听写，稍后自动重试。' : '复核连接已中断，手机继续听写。', false, true);
          }
          return;
        }
        if (msg.type === 'ready') {
          session.started = true;
          session.pauseRefine = true;
          setStatus('recording');
          const hint = session.reviewOffline ? '复核连接已中断，手机继续听写' :
            msg.limited ? '手机省电听写中' : msg.degraded ? '仅手机实时识别中' :
            session.share ? (session.provider ? '手机听写中，云端复核' : '手机听写中，配对电脑分段精修') : '手机本地听写中';
          session.recordingHint = hint + (session.triggerMode === 'hold' ? ' · 松开结束' : ' · 再点结束');
          feedback(session.recordingHint, false, true);
          return;
        }
        if (msg.type === 'backlog') {
          session.backlogged = true;
          if (session.stopping) return armFinishTimeout(session, 45000);
          return feedback(msg.loading ? '已开始录音，模型加载中，开头的语音会保留。' :
            '正在补转前面的语音，录音仍在继续。', false, true);
        }
        if (msg.type === 'caughtUp') {
          session.backlogged = false;
          if (!session.stopping) feedback(session.reviewOffline ? '复核连接已中断，手机继续听写。' : session.recordingHint, false, true);
          return;
        }
        if (msg.type === 'captureLimit') {
          session.stopping = true;
          setStatus('processing');
          armFinishTimeout(session, 45000);
          return feedback('手机识别积压，已停止录音，正在转写已录内容。', false, true);
        }
        if (msg.type === 'limited') return feedback('手机已降低识别负载，继续实时听写。', false, true);
        if (msg.type === 'done') {
          session.original = msg.original;
          if (delivery !== 'whole') finishPhoneDraft(msg);
          session.timing.capture = { ...msg.capture, limited: msg.limited, degraded: msg.degraded };
          if (delivery === 'whole' && !session.manualEdited && session.bufferedFinals.length) {
            enqueueInsert(session.bufferedFinals.join(''), 'commit');
          }
          const info = msg.capture?.bufferFull ? '手机处理较慢，录音已提前停止。请核对末尾，或改用「配对电脑」识别。' :
            !msg.original ? '没有听清，请再说一次。' : session.manualEdited ? '已保留手动修改。' :
            msg.capture?.speakerFiltered ? '已过滤疑似旁人语音 ' + msg.capture.speakerFiltered + ' 段，可恢复原文。' :
            msg.capture?.review?.timeout ? '部分复核超时，未完成的片段已保留手机识别结果。' :
            msg.capture?.review?.reconnects ? '复核已恢复，中断期间保留手机识别结果。' :
            msg.degraded ? '部分精修不可用，已保留手机识别结果。' :
            msg.capture?.speakerChanges > 0 ? '检测到可能的说话人变化，请核对文字后发送。' : '听写完成，可编辑后发送。';
          return finishSession(session, { message: info, error: !msg.original,
            outcome: msg.capture?.bufferFull ? 'limit' : !msg.original ? 'empty' : 'done' });
        }
      }
      if (msg.type === 'ready') {
        session.reconnecting = false;
        session.pauseRefine = msg.pauseRefine === true;
        if (Array.isArray(msg.terms)) session.terms?.extend?.(msg.terms);
        session.punctuationMode = msg.punctuationMode || 'off';
        if (session.started && !session.stopping) updateLiveHint(session);
        return;
      }
      if (msg.type === 'revision') {
        if (Number.isFinite(msg.elapsed)) session.timing.revision = msg.elapsed;
        reviseUtterance(msg);
        return;
      }
      if (msg.type === 'refining') {
        const qwen = ['qwen3', 'qwen-gpu'].includes(msg.model);
        armFinishTimeout(session, qwen ? 45000 : 15000);
        feedback(qwen ? 'Qwen3-ASR 正在本机精修…' : msg.model === 'sensevoice' ? 'SenseVoice 正在本机精修…' : '正在等待云端复核…', false, true);
        return;
      }
      if (msg.type === 'done') session.original = joinBufferedSegments([session.previousOriginal, msg.original]);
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
            outcome: session.insertedCount ? 'done' : 'empty', error: session.insertedCount === 0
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
        if (delivery === 'hybrid' && !session.pauseRefine && msg.text?.length >= 8 && canPreviewPolish() && !session.fullAudioPromise) {
          schedulePausePolish(session);
        }
      } else if (msg.type === 'final') {
        if (msg.text) session.insertedCount++;
        enqueueInsert(msg.text || '', 'commit', options);
        if (msg.frame && session.spanStart != null && session.spanEnd != null) {
          let repaired = false;
          if (committed && !session.speakerFilter && !session.manualEdited && !composing) {
            const draft = input.value.slice(session.spanStart, session.spanEnd);
            const fixed = repairPauseText(draft, getDictationFormat());
            if (draft.startsWith(committed) && draft !== fixed) {
              // Change only the affected tail. Invalidate late recognition
              // for the two joined pieces, leaving unrelated ranges active.
              let offset = 0;
              while (offset < draft.length && draft[offset] === fixed[offset]) offset++;
              const start = session.spanStart + offset;
              const patch = replaceInputSpan(start, session.spanEnd, draft.slice(offset), fixed.slice(offset));
              if (patch?.changed) {
                repaired = true;
                session.spanEnd = patch.end;
                liveInserter.setCaret(patch.end);
                for (const [id, range] of ranges) if (range.end >= start) ranges.delete(id);
              }
            }
          }
          if (!repaired && session.pauseRefine && !session.manualEdited && !composing) {
            const start = session.spanStart + committed.length;
            const end = session.spanEnd;
            if (end > start) ranges.set(msg.frame, { start, end, value: input.value.slice(start, end) });
          }
          committed = input.value.slice(session.spanStart, session.spanEnd);
          original = joinBufferedSegments([original, msg.original || msg.text], msg.paragraphBreak);
        }
        if (!session.phone && msg.text && ((delivery === 'stream' && (!canAutoPolish() || canPreviewPolish())) ||
          (delivery === 'hybrid' && !session.pauseRefine && canPreviewPolish() && !session.fullAudioPromise))) schedulePausePolish(session);
      } else if (msg.type === 'replace') {
        ranges.clear();
        if (msg.text && !session.manualEdited && session.spanStart !== null && session.spanEnd !== null) {
          const curRaw = input.value.slice(session.spanStart, session.spanEnd);
          const revised = joinBufferedSegments([prefix, session.terms?.correct(msg.text) ?? msg.text]);
          const applied = replaceInputSpan(session.spanStart, session.spanEnd, curRaw, revised);
          if (applied) {
            session.spanEnd = applied.end;
            liveInserter.setCaret(applied.end);
            session.serverReplaced = true;
          }
        }
      } else if (msg.type === 'done') {
        finishSession(session, {
          message: session.insertedCount > 0
            ? (msg.degraded ? '精修服务暂不可用，已保留本地结果。' :
              msg.refined ? (msg.vendor ? '已完成云端复核。' : '已完成本地二次识别。') : msg.attempted ? '已保留流式草稿，本次未采用二次识别结果。'
              : session.serverReplaced ? '已完成整段整理，可编辑后发送。' : '实时语音已结束，可编辑后发送。')
            : '未检测到语音内容。',
          outcome: session.insertedCount ? 'done' : 'empty', error: session.insertedCount === 0
        });
      } else if (msg.type === 'error') {
        finishSession(session, { message: msg.error || '实时语音转写异常。', error: true });
      }
    }
    if (session.phone) {
      const focus = getVoiceFocus();
      const options = await phoneSpeech.prepare(session.timing, session.controller.signal, session.triggerMode === 'hold');
      session.timing.prepareMs = Math.round(performance.now() - session.timing.start);
      session.lite = options.model === 'morai-lite';
      session.speakerFilter = options.speakerCheck && options.speakerFilter;
      if (active !== session || session.cancelled) return;
      session.canRestore = raw => Boolean(speechTools?.review) && !input.disabled && !composing && input.value.length + raw.length <= 6000;
      session.share = options.share;
      session.provider = options.share && options.provider;
      session.timing.engine = phoneModels[options.model] +
        (options.share ? ' + ' + (options.provider || '配对电脑') : ' · 手机');
      return listenOnPhone((window.__moraiAndroid ?? window.moraiPhoneSpeech), { ...options, focus }, session, getDictationFormat(), message);
    }
    const wsScheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
    const params = new URLSearchParams();
    if (delivery !== 'stream') params.set('delivery', delivery);
    if (session.voice3) {
      params.set('voice3', '1');
      if (session.triggerMode === 'hold') params.set('hold', '1');
    } else if (delivery === 'hybrid' && getSpeechProvider()) {
      session.provider = getSpeechProvider();
      params.set('enhance', session.provider);
    }
    const context = session.terms?.context;
    if (context) params.set('context', '1');
    const url = wsScheme + location.host + '/api/transcribe/stream' + (params.size ? '?' + params : '');
    const audioCtx = session.audioCtx;
    if (!audioCtx) throw new Error('当前浏览器不支持 Web Audio 实时采集。');
    let loaded = false;
    const workletPromise = ensureWorkletLoaded(audioCtx).then(ok => (loaded = ok));
    // A tap can wait for the audio thread. For hold-to-talk the first samples
    // already belong to the user, so use the guarded fallback if still cold.
    if (session.voice3 && audioCtx.audioWorklet && !earlyCapture) {
      const ready = await preparePairedRecorder(session, workletPromise);
      if (active !== session || session.cancelled) return;
      if (!sameVoiceTarget(session)) return cancel({ releaseMic: true });
      if (!ready && !audioCtx.createScriptProcessor) throw new Error('音频模块未就绪，请重试。');
    }
    const capture = earlyCapture || acquireMicStream(session, true);
    session.transport = openVoiceStream(url, context, {
      message,
      allow: () => !session.provider || session.provider === getSpeechProvider(),
      canRetry: () => !session.provider && active === session && !session.manualEdited && !composing && !input.disabled && !session.cancelled,
      retry() {
        ranges.clear();
        stable('');
        prefix = committed;
        session.previousOriginal = original;
        session.reconnecting = true;
        cancelPausePolish(session);
        clearTimeout(session.stopTimer);
        if (session.tailDrained) armFinishTimeout(session, 12000);
        feedback('正在重新连接，未确认的录音会自动补传…', false, true);
      },
      sentEnd: () => armFinishTimeout(session, session.voice3 ? 95000 : prefix || session.reconnecting ? 12000 : 6000),
      fail: reason => finishSession(session, { message: reason, error: true })
    });
    // Other speech modes keep their existing immediate cold capture.
    const stream = await capture;
    const workletReady = loaded || (!audioCtx.createScriptProcessor && await preparePairedRecorder(session, workletPromise));
    if (active !== session || session.cancelled) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    session.stream = stream;
    if (session.voice3 && !sameVoiceTarget(session)) return cancel({ releaseMic: true });
    if (!workletReady && !audioCtx.createScriptProcessor) throw new Error('音频模块未就绪，请重试。');
    if (!session.voice3 && delivery === 'hybrid' && canCloudRefine()) {
      startParallelFullRecorder(session, stream);
    }

    if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
    if (active !== session || session.cancelled) return;
    const source = session.capture?.node ?? audioCtx.createMediaStreamSource(stream);
    const muteGain = audioCtx.createGain();
    muteGain.gain.value = 0;
    session.source = source;
    session.muteGain = muteGain;

    const sendPcm = arrayBuffer => {
      if (active !== session || (session.stopping && !session.drainingTail) || session.cancelled) return;
      if (session.voice3) {
        if (!sameVoiceTarget(session)) return cancel({ releaseMic: true });
        const room = 300 * 32000 - session.sentBytes;
        if (room <= 0) return;
        if (arrayBuffer.byteLength > room) arrayBuffer = arrayBuffer.slice(0, room);
        session.sentBytes += arrayBuffer.byteLength;
        if (!session.stopping && session.sentBytes >= 299 * 32000) stopGracefully(session);
      }
      const samples = new Int16Array(arrayBuffer);
      let energy = 0;
      for (let i = 0; i < samples.length; i++) energy += samples[i] ** 2;
      if (energy > samples.length * 400 ** 2) session.lastVoiceAt = performance.now();
      session.transport.push(arrayBuffer);
    };

    let attachedWorklet = false;
    if (workletReady && audioCtx.audioWorklet) {
      try {
        const worklet = new AudioWorkletNode(audioCtx, 'morai-pcm16-processor');
        worklet.port.onmessage = event => {
          if (event.data instanceof ArrayBuffer) sendPcm(event.data);
          else if (event.data === 'flushed') session.onFlushed?.();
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
      let older, newer, repeats = 0, previousAt = performance.now(), checkUntil = 0;
      processor.onaudioprocess = event => {
        if (active !== session || session.cancelled) return;
        const pcm = downsampleToInt16(event.inputBuffer.getChannelData(0), audioCtx.sampleRate, 16000);
        if (session.voice3) {
          const now = performance.now();
          if (now - previousAt > 4 * 2048 * 1000 / audioCtx.sampleRate) checkUntil = now + 1000;
          previousAt = now;
          // A real pause or a sustained vowel is valid. Only reject a backlog
          // replaying two non-silent, bit-identical blocks over multiple cycles.
          const replayed = now < checkUntil && older?.length === pcm.length &&
            pcm.some(v => Math.abs(v - pcm[0]) > 64) && pcm.every((v, i) => v === older[i]);
          repeats = replayed ? repeats + 1 : 0;
          older = newer;
          newer = pcm;
          if (repeats >= 4) return finishSession(session, {
            error: true, message: '页面卡顿，录音不完整。请核对当前文字，补说缺失的内容。'
          });
        }
        if (pcm.byteLength) sendPcm(pcm.buffer);
      };
      source.connect(processor);
      processor.connect(muteGain);
      muteGain.connect(audioCtx.destination);
      session.processor = processor;
    }

    session.started = true;
    updateLiveHint(session);
  }
  function waitForTail(session, finish) {
    session.stopping = true;
    session.drainingTail = true;
    clearInterval(session.vadTimer);
    clearTimeout(session.fallbackTimer);
    updateLiveHint(session);
    const silence = performance.now() - (session.lastVoiceAt ?? -Infinity);
    session.tailTimer = setTimeout(() => {
      if (active === session && !session.cancelled) finish();
    }, silence < 500 ? 300 : session.lastVoiceAt != null && silence > 750 ? 80 : 140);
  }

  function armFinishTimeout(session, delay) {
    clearTimeout(session.stopTimer);
    session.stopTimer = setTimeout(() => {
      finishSession(session, {
        outcome: 'timeout',
        message: session.insertedCount ? '转写等待超时，已保留实时草稿。' : '未检测到语音内容。',
        error: !session.insertedCount
      });
    }, delay);
  }

  function stopStreamingGracefully(session) {
    if (active !== session || session.stopping) return;
    waitForTail(session, () => {
      stopParallelFullRecorder(session);
      const complete = () => {
        if (active !== session || session.cancelled || session.tailDrained) return;
        session.drainingTail = false;
        session.tailDrained = true;
        teardownAudio(session, { keepWarm: true });
        armFinishTimeout(session, 12000);
        session.transport.end();
      };
      const port = session.worklet?.port;
      if (!port?.postMessage) return complete();
      session.onFlushed = complete;
      session.flushTimer = setTimeout(complete, 350);
      try { port.postMessage('flush'); } catch { complete(); }
    });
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
          const { text, original } = await transcribe(item.blob, item.format, session.controller.signal, { live: item.live });
          if (active !== session || session.cancelled) return;
          if (text && text.trim()) {
            const paragraphBreak = shouldStartNewParagraph(text, {
              hasPrevious: session.insertedCount > 0 && !session.manualEdited,
              pauseGapMs: item.pauseGapMs,
              previousText: session.lastSegmentText,
              autoFormat: getDictationFormat()?.autoFormat !== false
            });
            session.insertedCount++;
            session.lastSegmentText = text.replace(/[。！？]$/, '');
            session.original = joinBufferedSegments([session.original, original || text], paragraphBreak);
            enqueueInsert(text, 'append', { paragraphBreak });
            if (item.live && !session.stopping && session.deliveryMode === 'stream' && (!canAutoPolish() || canPreviewPolish())) {
              schedulePausePolish(session);
            }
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
    if (session.stopping && !session.drainingTail && !session.pendingRecorders && !session.queue.length) {
      finishSession(session, {
        message: session.insertedCount > 0 ? '语音输入已结束，可编辑后发送。' : '未检测到语音内容，请靠近麦克风重试。',
        outcome: session.insertedCount ? 'done' : 'empty', error: session.insertedCount === 0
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
        session.queue.push({ blob, format, live: meta.live, pauseGapMs: meta.pauseGapMs });
        void drainQueue(session);
      } else if (session.stopping && !session.pendingRecorders && !session.queue.length && !session.inFlight) {
        finishSession(session, {
          message: session.insertedCount > 0 ? '语音输入已结束，可编辑后发送。' : '未检测到语音内容，请靠近麦克风重试。',
          outcome: session.insertedCount ? 'done' : 'empty', error: session.insertedCount === 0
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
    session.timing.stopped = performance.now();
    if (session.dictation) {
      session.stopping = true;
      setStatus('processing');
      // A fresh native endpoint already includes half a second of silence.
      // Keep the usual tail for ongoing speech, a backlog or an older bridge.
      const quiet = session.phone && !session.backlogged && session.quietEndpointAt != null &&
        performance.now() - session.quietEndpointAt < 240;
      session.tailTimer = setTimeout(() => {
        if (active !== session) return;
        session.stopRequestedAt = performance.now();
        void (window.__moraiAndroid ?? window.moraiPhoneSpeech).stopDictation(false);
      }, quiet ? 0 : 180);
      if (session.phone) armFinishTimeout(session, session.backlogged ? 45000 : 16000);
      return;
    }
    if (session.streaming) return stopStreamingGracefully(session);
    if (active !== session || session.stopping) return;
    waitForTail(session, () => stopSegmentRecording(session));
  }

  function stopSegmentRecording(session) {
    session.drainingTail = false;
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
        outcome: session.insertedCount ? 'done' : 'empty', error: session.insertedCount === 0
      });
    } else {
      updateLiveHint(session);
    }
  }

  async function startSession(mode) {
    onStart?.();
    resetNumbers();
    discardRevision();
    const timing = { start: performance.now(), engine: '配对电脑' };
    if (useDictation()) {
      const terms = speechTools?.begin();
      releaseWarmStream();
      const phone = Boolean(phoneSpeech && phoneSpeech.mode !== 'system');
      timing.engine = phone ? '手机识别' : '系统听写';
      const session = { terms, timing, phone, scope: localScope(), dictation: true, started: !phone, triggerMode: mode, queue: [],
        deliveryMode: deliveryMode(), insertedCount: 0,
        spanStart: null, spanEnd: null, controller: new AbortController() };
      session.checkpoint = () => checkpoint(session);
      liveInserter.reset();
      active = session;
      setStatus(phone ? 'opening' : 'recording');
      feedback(phone ? '正在加载手机语音模型…' : '本机离线听写中…', false, true);
      try {
        if (phone) return await startStreamingSession(session);
        const { text, original } = await dictateOnDevice((window.__moraiAndroid ?? window.moraiPhoneSpeech), session, getDictationFormat(),
          value => enqueueInsert(value, 'partial'));
        if (active !== session) return;
        if (session.manualEdited) return finishSession(session, { message: '已保留手动修改的听写内容。' });
        // Keep native dictation entirely on-device, including text cleanup.
        enqueueInsert(text, 'commit');
        session.original = original;
        if (text) review(session, session.spanStart, session.spanEnd);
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

    const voice3 = useVoice3();
    if (voice3 && !useStreaming) {
      feedback('MORAI Voice 3.0 需要支持实时音频的浏览器。', true);
      return;
    }
    if (voice3) timing.engine = 'MORAI Voice 3.0';
    const session = {
      timing, voice3, scope: voice3 ? localScope() : undefined, sentBytes: 0, hadFocus: startedInInput,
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
    try {
      // Request permission and start the device as soon as the hold is confirmed,
      // before extracting hotwords, updating the UI or waiting for modules.
      const earlyCapture = mode === 'hold' ? acquireMicStream(session, useStreaming) : null;
      session.audioCtx = ensureSharedAudioContext();
      session.terms = speechTools?.begin();
      setStatus('opening');
      feedback(useStreaming
        ? (delivery === 'whole' ? '正在准备本地整段录音…' : '正在连接本地实时语音引擎…')
        : '正在打开麦克风…', false, true);
      if (useStreaming) {
        await startStreamingSession(session, earlyCapture);
        return;
      }

      const stream = await (earlyCapture || acquireMicStream(session, false));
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
            if (rms > 0.012) session.lastVoiceAt = now;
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
            if (vad.isSpeaking()) {
              const meta = session.recorder?.__moraiMeta;
              if (meta) meta.pauseGapMs ??= now - (session.lastSpokenAt ?? now);
              session.lastSpokenAt = now;
            }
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
      if (delivery === 'hybrid' && session.vadEnabled && canCloudRefine()) {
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
    const pending = holdTimer !== undefined;
    clearHoldListeners();
    if (pending || !active || active.triggerMode !== 'hold') return;
    if (!active.started) {
      cancel();
      feedback('麦克风尚未就绪，未开始录音。请等到显示录音中再说话。', true);
      return;
    }
    if (!active.stopping) stopGracefully(active);
  }

  function onWindowPointerUp(event) {
    releaseHold(event.pointerId);
  }

  // Warm up processing modules only. No microphone access until activation.
  function prepareCapture() {
    if (!active && canStream() && !useDictation()) {
      const ctx = ensureSharedAudioContext();
      void ensureWorkletLoaded(ctx);
      void prepareVoiceFocus(ctx, getVoiceFocus());
    }
  }
  button.addEventListener('pointerenter', prepareCapture);
  button.addEventListener('focus', prepareCapture);
  let startedInInput = false;
  button.addEventListener('pointerdown', event => {
    if (holdPointerId !== null || event.isPrimary === false) return;
    startedInInput = document.activeElement === input;
    if (triggerMode() !== 'hold') return prepareCapture();
    if (button.disabled || input.disabled) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    holdPointerId = event.pointerId ?? 0;
    try { button.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowPointerUp);
    holdTimer = setTimeout(() => {
      holdTimer = undefined;
      if (triggerMode() !== 'hold' || button.disabled || button.hidden || input.disabled || document.hidden) {
        return clearHoldListeners();
      }
      if (active) {
        if (active.stopping || !active.started) cancel();
        return;
      }
      void startSession('hold');
    }, HOLD_DELAY_MS);
  });

  button.addEventListener('pointerup', onWindowPointerUp);
  button.addEventListener('pointercancel', onWindowPointerUp);
  button.addEventListener('lostpointercapture', onWindowPointerUp);
  button.addEventListener('contextmenu', event => {
    if (triggerMode() === 'hold') event.preventDefault();
  });

  button.addEventListener('click', async event => {
    // Keyboard and assistive activation can still toggle without a pointer.
    if (triggerMode() === 'hold' && (event.detail > 0 || event.pointerType)) return;
    if (active) {
      if (active.stopping || !active.started) return cancel();
      return stopGracefully(active);
    }
    await startSession('toggle');
  });

  window.addEventListener('pagehide', () => cancel({ releaseMic: true, interrupted: true }));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancel({ releaseMic: true, interrupted: true });
    else restoreDraft();
  });

  function syncTriggerMode() {
    if (holdTimer !== undefined && triggerMode() !== 'hold') clearHoldListeners();
    if (!active) setStatus();
  }
  setStatus();
  return {
    cancel, syncTriggerMode, restoreDraft, canDraftWhileConnecting,
    get busy() { return Boolean(active || holdTimer !== undefined); },
    get localActive() {
      // A transient history refresh for this exact chat is independent of
      // its microphone socket. Switching a host/account/thread still cancels.
      return Boolean(active?.scope && active.scope === localScope() &&
        (active.dictation || (active.voice3 && sameVoiceTarget(active))));
    }
  };
}
