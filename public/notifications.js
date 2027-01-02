let audioCtx;
let soundSequence = 0;
let playingKind;
const playing = new Set();

function startSound(source, when) {
  playing.add(source);
  source.onended = () => playing.delete(source);
  source.start(when);
}
let notificationPermission;
const bundledCompletionSound = null;

function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) audioCtx = new Ctor();
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function volumePercent(value) {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 100;
}

export function notificationSound(kind) {
  try {
    const saved = JSON.parse(localStorage.getItem('morai:tone:' + kind));
    if (saved?.mode) return { ...saved, volume: volumePercent(saved.volume) };
  } catch {}
  return { mode: 'browser', volume: 100 };
}

export async function saveNotificationSound(kind, mode, file, volume) {
  const previous = notificationSound(kind);
  const choice = { mode };
  if (!file && previous.data) Object.assign(choice, { data: previous.data, name: previous.name });
  if (file) {
    if (!file.type.startsWith('audio/') || file.size > 512 * 1024) throw Error('请选择不超过 512 KB 的音频。');
    const bytes = await file.arrayBuffer();
    const decoded = await getAudioContext().decodeAudioData(bytes.slice(0));
    if (decoded.duration > 15) throw Error('提示音最长为 15 秒。');
    choice.name = file.name;
    choice.data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }
  // An import may finish after the user has moved the volume slider.
  choice.volume = volume === undefined ? (file ? notificationSound(kind) : previous).volume : volumePercent(volume);
  localStorage.setItem('morai:tone:' + kind, JSON.stringify(choice));
}

export function playNotificationTone(kind = 'complete') {
  const { mode, data, volume } = notificationSound(kind);
  const silent = mode === 'off' || volume === 0;
  if (silent && playingKind !== kind) return;
  const sequence = ++soundSequence;
  for (const source of playing) source.stop();
  playing.clear();
  playingKind = kind;
  if (silent) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  const output = ctx.createGain();
  output.gain.value = volume / 100;
  output.connect(ctx.destination);
  if (mode === 'jiang' || mode === 'file' && data) {
    void (async () => {
      const encoded = mode === 'file' ? data : bundledCompletionSound;
      const audio = encoded ? Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0)).buffer
        : await (await fetch('/task-complete.mp3')).arrayBuffer();
      const source = ctx.createBufferSource();
      source.buffer = await ctx.decodeAudioData(audio);
      if (sequence !== soundSequence) return;
      source.connect(output);
      startSound(source, 0);
    })().catch(() => { if (sequence === soundSequence) playTone(ctx, kind, output); });
    return;
  }
  playTone(ctx, mode === 'tone' || mode === 'browser' ? kind : mode, output);
}

function playTone(ctx, kind, output) {
  try {
    const now = ctx.currentTime;
    const melodies = {
      bell: [[1046.5, 0, 0.38], [1568, 0.12, 0.4]],
      soft: [[392, 0, 0.26], [523.25, 0.22, 0.36]],
      short: [[880, 0, 0.12]],
      rise: [[523.25, 0, 0.16], [659.25, 0.12, 0.16], [784, 0.24, 0.32]],
      drop: [[988, 0, 0.16], [659.25, 0.18, 0.22]]
    };
    const notes = melodies[kind] || (kind === 'approval'
      ? [[659.25, 0, 0.13], [880, 0.14, 0.18], [659.25, 0.34, 0.15]]
      : kind === 'error'
        ? [[440, 0, 0.14], [349.23, 0.16, 0.22]]
        : [[587.33, 0, 0.12], [880, 0.13, 0.22]]);
    for (const [freq, offset, dur] of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + offset);
      gain.gain.setValueAtTime(0.001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.08, now + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + dur);
      osc.connect(gain);
      gain.connect(output);
      startSound(osc, now + offset);
      osc.stop(now + offset + dur + 0.02);
    }
  } catch {
    // Ignore autoplay restriction errors.
  }
}

export async function requestTaskNotificationPermission() {
  const bridge = globalThis.moraiTaskNotifications;
  if (bridge) {
    notificationPermission ??= new Promise(resolve => {
      bridge.onmessage = event => resolve(event.data === 'granted' ? 'granted' : 'denied');
      try { bridge.postMessage(JSON.stringify({ action: 'permission' })); }
      catch { resolve('denied'); }
    }).finally(() => {
      bridge.onmessage = null;
      notificationPermission = undefined;
    });
    return notificationPermission;
  }
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

// Keep only event keys, never conversation titles or message contents. A
// missing client or a failed request is not evidence that a prompt was closed.
export function createActivityNotifier({ post, storage }) {
  const saved = new Map();
  return function observe({ machine, agents, at }, route) {
    for (const agent of agents) {
      const key = 'morai:activity-events:' + JSON.stringify([machine.id, agent.id]);
      if (!saved.has(key)) {
        try { saved.set(key, JSON.parse(storage?.getItem(key))); } catch {}
      }
      const previous = saved.get(key);
      const last = new Map(previous?.events ?? []);
      const events = new Map(agent.unavailable ? last : []);
      function send(action, thread, fields) {
        post({ action, ...route, machine: machine.id, agent: agent.id, thread, ...fields });
      }
      for (const row of [...agent.threads, ...(agent.recent ?? [])]) {
        if (row.status === 'running') continue;
        const complete = row.status === 'unread' || row.status === 'complete';
        if (!complete && !['approval', 'question', 'attention'].includes(row.status)) continue;
        const event = complete ? 'complete' : row.status;
        const stamp = complete ? 'complete:' + row.resultAt : event + ':' + (row.requestKey || '');
        const old = last.get(row.id);
        const read = row.status === 'complete';
        if (old?.stamp !== stamp) {
          if (!read || previous?.at && row.resultAt > previous.at) {
            send('show', row.id, { event, machineName: machine.name, agentLabel: agent.label, title: row.title });
          } else if (old && !old.read) send('clear', row.id);
        } else if (read && !old.read) send('clear', row.id);
        events.set(row.id, { stamp, read });
      }
      for (const [id, old] of last) {
        if (!events.has(id) && !old.read) send('clear', id);
      }
      const value = { at: agent.unavailable ? previous?.at : at, events: [...events] };
      saved.set(key, value);
      try { storage?.setItem(key, JSON.stringify(value)); } catch {}
    }
  };
}

function showBrowserNotification(title, body, silent) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  try {
    const note = new Notification(title, { body, silent, icon: '/morai-icon-192.png', tag: 'morai-task-alert', renotify: true });
    note.onclick = () => {
      window.focus();
      note.close();
    };
    return true;
  } catch {
    return false;
  }
}

export function canObserveTaskState(next, threadId) {
  return Boolean(threadId && next && !next.desktopPrompt && (!next.threadId || next.threadId === threadId) &&
    !next.reconnecting && !next.writerReconnect && next.activation !== 'opening' &&
    ['live', 'history'].includes(next.connection));
}

export function createTaskAlertMonitor({
  soundEnabled,
  systemEnabled,
  notifyInitialApprovals = false,
  onAlert
} = {}) {
  let prevThread = '';
  let prevApprovalKeys = new Set();
  let run;
  const terminal = new Set(['completed', 'failed', 'interrupted']);
  const turnKeys = turn => [turn?.id, turn?.desktopTurnId].filter(Boolean);

  return {
    reset() {
      prevThread = '';
      prevApprovalKeys = new Set();
      run = undefined;
    },
    observe(next, { threadId, agent, agentLabel, threadTitle, relayHost } = {}) {
      if (!canObserveTaskState(next, threadId)) return null;
      const isSameThread = prevThread === threadId;
      if (!isSameThread) run = undefined;
      const active = Boolean(next.active);
      const approvals = Array.isArray(next.approvals) ? next.approvals : [];
      const questions = Array.isArray(next.questions) ? next.questions : [];
      const requests = new Map([
        ...approvals.map(a => ['a:' + a.id, a.reason || a.command]),
        ...questions.map(q => ['q:' + q.key, q.questions?.[0]?.question])
      ]);
      const approvalKeys = new Set(requests.keys());
      const newApproval = [...approvalKeys].find(key => !isSameThread || !prevApprovalKeys.has(key));
      const turns = Array.isArray(next.turns) ? next.turns.filter(turn => !turn.queued && turn.status !== 'pending') : [];
      const lastTurn = turns.at(-1);
      const reply = (Array.isArray(next.items) ? next.items : []).findLast(item => item.kind === 'agentMessage' && item.turnId === lastTurn?.id && item.text &&
        (!next.cdp || item.phase === 'final_answer'));
      if (active) {
        run ??= { before: new Set(turns.filter(turn => terminal.has(turn.status)).flatMap(turnKeys)), running: new Set() };
        const runningTurn = turns.findLast(turn => turn.status === 'inProgress');
        for (const key of turnKeys(runningTurn)) run.running.add(key);
      }
      const lastKeys = turnKeys(lastTurn);
      const matchingRun = run && lastKeys.some(key => run.running.has(key));
      const newlySaved = run && lastTurn?.saved && lastKeys.length && lastKeys.every(key => !run.before.has(key));
      const finished = !active && terminal.has(lastTurn?.status) && (
        (lastTurn.saved && (matchingRun || newlySaved)) ||
        (next.connection === 'live' && matchingRun &&
          (!next.cdp || lastTurn.saved || reply || next.finalReply || lastTurn.status !== 'completed'))
      );

      let triggered = null;

      if (newApproval && (isSameThread || notifyInitialApprovals)) {
        const detail = requests.get(newApproval) || '有一项操作等待你的确认';
        triggered = { event: 'approval', title: `${agentLabel} 等待确认`, detail };
      } else if (isSameThread && finished) {
        if (lastTurn.status === 'failed' || lastTurn.status === 'completed' && lastTurn.error) {
          triggered = { event: 'error', title: `${agentLabel} 执行出错`, detail: lastTurn.error || '本轮任务执行失败' };
        } else if (lastTurn.status === 'completed') {
          const snippet = reply?.text ? reply.text.replace(/\s+/g, ' ').slice(0, 90) : '任务已完成';
          triggered = { event: 'complete', title: `${agentLabel} 任务已完成`, detail: snippet };
        }
      }

      prevThread = threadId;
      prevApprovalKeys = approvalKeys;
      if (finished && triggered?.event !== 'approval') run = undefined;

      if (triggered) {
        const dedupKey = [agent || 'codex', threadId, triggered.event,
          triggered.event === 'approval' ? newApproval : lastTurn.desktopTurnId || lastTurn.id].join(':');
        const webSound = !globalThis.moraiPetSounds && soundEnabled?.();
        let useDefaultSound = false;
        if (globalThis.moraiPetSounds) {
          try { globalThis.moraiPetSounds.postMessage(JSON.stringify({ action: 'play', event: triggered.event, dedupKey })); }
          catch { /* The native window closed. */ }
        }
        if (systemEnabled?.(triggered.event)) {
          const bridge = globalThis.moraiTaskNotifications;
          if (bridge) {
            try {
              bridge.postMessage(JSON.stringify({
                action: 'show', event: triggered.event, agent, thread: threadId, relayHost
              }));
            } catch { /* The WebView may have closed. */ }
          } else if (document.hidden || triggered.event === 'approval') {
            // Browser notifications only support silent on/off. For reduced
            // levels keep the banner silent and play the scaled event tone.
            const sound = webSound && notificationSound(triggered.event);
            const audible = sound && sound.mode === 'browser' && sound.volume === 100;
            useDefaultSound = showBrowserNotification(triggered.title, `${threadTitle ? threadTitle + ' · ' : ''}${triggered.detail}`, !audible) && audible;
          }
        }
        if (webSound && !useDefaultSound) playNotificationTone(triggered.event);
        onAlert?.({
          dedupKey,
          event: triggered.event,
          agentLabel,
          threadTitle,
          detail: triggered.detail
        });
      }
      return triggered;
    }
  };
}
