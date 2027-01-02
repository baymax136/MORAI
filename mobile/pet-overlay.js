import { BUILTIN_PETS, SEATED_PETS, getLive2dMotionChoices, installFloatingPet, PET_OVERLAY_COMMANDS } from './pet.js';
import { createTaskAlertMonitor } from './notifications.js';
import { connectPetRelay, installOverlayAssets } from './relay-transport.js';

const builtins = new Set([...BUILTIN_PETS, ...SEATED_PETS].map(pet => pet.id));
const status = document.getElementById('overlay-status');
const monitor = createTaskAlertMonitor({ notifyInitialApprovals: true, onAlert({ event, dedupKey }) {
  window.moraiOverlayEvents?.postMessage(JSON.stringify({ event, dedupKey }));
} });
const connectionFetch = installOverlayAssets();
window.fetch = connectionFetch;
const BrowserEventSource = window.EventSource;
let options = {};
let pets = [];
let renderer;
let renderedSkin;
let renderedAnimations;
let readySkin;
const pendingControls = [];
const controls = new Set([...PET_OVERLAY_COMMANDS, 'interact']);

window.moraiPetCommand = command => {
  if (!controls.has(command?.type) || !Array.isArray(command.args) || command.skin !== options.skin) return;
  if (!renderer || renderedSkin !== options.skin || (options.skin.startsWith('l2d-') && readySkin !== options.skin)) {
    if (pendingControls.length === 16) pendingControls.shift();
    pendingControls.push(command);
    return;
  }
  renderer[command.type](...command.args);
};
window.moraiTapPet = () => window.moraiPetCommand({ skin: options.skin, type: 'interact', args: [] });
let usingTaskAnimation = false;
let pendingReminder = false;
let connection;
let stream;
let streamPath = '';
let lastState;
let currentHost = '';
let update = 0;
let alertTimer;
let streamRetry;
let settingsRetry;

const notices = { approval: '待审批', complete: '已完成', error: '执行失败' };
const emitReminder = event => window.moraiOverlayEvents?.postMessage(event);

function notice(event, message) {
  clearTimeout(alertTimer);
  if (Object.hasOwn(notices, status.dataset.event) && !Object.hasOwn(notices, event)) {
    pendingReminder = false;
    emitReminder('clear');
  }
  status.dataset.event = event;
  status.textContent = message;
  status.hidden = !message;
  if (event === 'complete' || event === 'error') {
    alertTimer = setTimeout(() => notice('', ''), 10_000);
  }
}

function selectedMotion(slot) {
  const selected = options.motions?.[slot];
  if (!selected) return '';
  const pet = pets.find(item => item.id === options.skin);
  return getLive2dMotionChoices(pet, renderer?.getLive2dRuntimeCatalog()).some(choice => choice.value === selected) ? selected : '';
}

function playPendingReminder() {
  if (!pendingReminder || !renderer || renderedSkin !== options.skin) return;
  const motion = selectedMotion('reminder');
  if (!motion) return;
  const action = motion.startsWith('exp:') ? { type: 'exp', id: motion.slice(4) } : { type: 'motion', file: motion };
  if (renderer.triggerLive2dAction(action)) pendingReminder = false;
}

function showReminder(event) {
  notice(event, notices[event]);
  emitReminder(event);
  pendingReminder = Boolean(options.motions?.reminder);
  playPendingReminder();
}

function animateState(state) {
  const taskAnimation = options.animation !== 'idle' || Boolean(state.active && selectedMotion('working'));
  if (taskAnimation) renderer?.updateFromState(state);
  else if (usingTaskAnimation) renderer?.resetMood();
  usingTaskAnimation = taskAnimation;
}

function fitPet() {
  const live = pets.some(pet => pet.id === options.skin && pet.kind === 'live2d');
  const width = live ? 136 : 78;
  const height = live ? 168 : 78;
  const size = Number(options.size) || 1;
  return Math.max(0.3, Math.min(size, innerWidth / width, innerHeight / height));
}

// The window can already touch the screen while the artwork is still inset.
// Measure the resting silhouette only when aligning, never on every animation frame.
function artworkBounds(avatar) {
  const robot = avatar.querySelector('.pet-body-group');
  if (robot) {
    const box = robot.getBBox();
    const side = robot.ownerSVGElement.viewBox.baseVal.width;
    return [box.x / side, box.y / side, (box.x + box.width) / side, (box.y + box.height) / side];
  }
  const source = avatar.querySelector('canvas, img');
  if (!source) return;
  const size = 128;
  let w = size, h = size;
  if (source instanceof HTMLImageElement) {
    if (!source.naturalWidth) return;
    // Custom images use object-fit: contain and may also have a skin scale.
    const scale = source.getBoundingClientRect().width / avatar.offsetWidth;
    const fit = size * scale / Math.max(source.naturalWidth, source.naturalHeight);
    w = source.naturalWidth * fit;
    h = source.naturalHeight * fit;
  }
  const sample = document.createElement('canvas');
  sample.width = sample.height = size;
  const ctx = sample.getContext('2d');
  ctx.drawImage(source, (size - w) / 2, (size - h) / 2, w, h);
  const pixels = ctx.getImageData(0, 0, size, size).data;
  let left = size, top = size, right = 0, bottom = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (pixels[(y * size + x) * 4 + 3] < 16) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
  }
  if (right) return [left / size, top / size, right / size, bottom / size];
}

let edgeX = 0, edgeY = 0, alignTimer;
function alignPet(retries = 5) {
  clearTimeout(alignTimer);
  const avatar = document.querySelector('.morai-pet-avatar');
  if (!avatar) return;
  avatar.toggleAttribute('data-vertical-edge', edgeY !== 0);
  let box;
  if (edgeX || edgeY) {
    try {
      box = artworkBounds(avatar);
      // Resizing clears the canvas until the model draws its next frame.
      if (!box && retries) {
        alignTimer = setTimeout(() => alignPet(retries - 1), 100 * 2 ** (5 - retries));
        return;
      }
    } catch { /* Unreadable images stay centered. */ }
  }
  const [left, top, right, bottom] = box || [0, 0, 1, 1];
  const x = edgeX < 0 ? -left : edgeX > 0 ? 1 - right : 0;
  const y = edgeY < 0 ? -top : edgeY > 0 ? 1 - bottom : 0;
  avatar.style.setProperty('--align-x', x * 100 + '%');
  avatar.style.setProperty('--align-y', y * 100 + '%');
}

document.addEventListener('load', event => {
  if (event.target.matches?.('.pet-custom-img')) alignPet();
}, true);

window.moraiSetOverlayEdges = (x, y) => {
  edgeX = x;
  edgeY = y;
  alignPet();
};

function overlayBehavior() {
  const behavior = { ...options.behavior, roamMode: 'off' };
  if (selectedMotion('working')) behavior.workingAction = 'auto';
  else if (options.animation === 'random') behavior.workingAction = 'random_action';
  return behavior;
}

function renderPet() {
  if (!builtins.has(options.skin) && !pets.some(pet => pet.id === options.skin)) {
    renderer?.syncVisibility();
    notice('resources', '等待桌宠资源');
    return;
  }
  const live = options.liveSettings;
  const pet = pets.find(item => item.id === options.skin && item.kind === 'live2d');
  const settingsChanged = pet && live?.id === pet.id && ['moodBindings','savedToggles'].some(key =>
    live[key] && JSON.stringify(live[key]) !== JSON.stringify(pet[key]));
  if (settingsChanged) {
    if (live.moodBindings) pet.moodBindings = live.moodBindings;
    if (live.savedToggles) pet.savedToggles = live.savedToggles;
    try { localStorage.setItem('morai:overlay-live2d', JSON.stringify(pet)); } catch {}
  }
  if (!renderer) {
    renderer = installFloatingPet({
      getEnabled: () => builtins.has(options.skin) || pets.some(pet => pet.id === options.skin),
      getSkin: () => options.skin,
      getSize: fitPet,
      getOpacity: () => options.opacity,
      getCustomPets: () => pets,
      getBehavior: overlayBehavior,
      getLive2dMotion: mood => mood === 'working' ? selectedMotion('working')
        : ['idle', 'sleeping'].includes(mood) ? selectedMotion('idle') : '',
      onLive2dReady: id => {
        if (id !== options.skin) return;
        readySkin = id;
        requestAnimationFrame(() => alignPet());
        renderer.setBehavior(overlayBehavior());
        if (lastState?.active && selectedMotion('working')) {
          renderer.resetMood();
          animateState(lastState);
        }
        playPendingReminder();
        pendingControls.splice(0).forEach(window.moraiPetCommand);
      }
    });
    renderedSkin = options.skin;
  } else if (renderedSkin !== options.skin) {
    readySkin = undefined;
    renderer.setCustomPets(pets);
    renderer.setSkin(options.skin);
    renderedSkin = options.skin;
  }
  renderer.setOpacity(options.opacity);
  renderer.setSize(fitPet());
  renderer.setBehavior(overlayBehavior());
  renderer.syncVisibility();
  alignPet();
  if (settingsChanged && live.savedToggles) renderer.syncLive2dToggles(live.savedToggles);
  const animations = JSON.stringify([options.skin, options.animation, options.motions, pet?.moodBindings,
    options.behavior?.workingAction, options.behavior?.workingTarget]);
  if (renderedAnimations !== animations) {
    renderedAnimations = animations;
    usingTaskAnimation = false;
    renderer.resetMood();
    if (lastState) animateState(lastState);
  }
  if (status.dataset.event === 'resources') notice('', '');
}

function stopStream(reset = true) {
  clearTimeout(streamRetry);
  stream?.close();
  stream = null;
  if (reset) {
    streamPath = '';
    lastState = undefined;
    monitor.reset();
  }
}

function followSession() {
  const { thread, agent, mode } = options;
  if (!thread || mode === 'chatgpt') { stopStream(); return; }
  const prefix = agent === 'codex' ? '/api' : `/api/agents/${encodeURIComponent(agent)}`;
  const path = `${prefix}/threads/${encodeURIComponent(thread)}/stream?view=pet`;
  if (streamPath !== path) {
    if (streamPath) notice('', '');
    stopStream();
    streamPath = path;
  } else if (stream || streamRetry) return;
  const source = new EventSource(path);
  stream = source;
  source.addEventListener('state', event => {
    if (source !== stream) return;
    try {
      const state = JSON.parse(event.data);
      if (state.reconnecting || state.writerReconnect || state.activation === 'opening' || !['live', 'history'].includes(state.connection)) return;
      lastState = state;
      animateState(state);
      const alert = monitor.observe(state, { threadId: thread, agent, agentLabel: agent });
      if (alert) showReminder(alert.event);
      else if (state.approvals?.length || state.questions?.length || state.otherRequests > 0) {
        if (status.dataset.event !== 'approval') {
          showReminder('approval');
          if (state.otherRequests > 0) window.moraiOverlayEvents?.postMessage(JSON.stringify({
            event: 'approval', dedupKey: [agent, thread, 'approval', state.turns?.at(-1)?.id, state.otherRequests].join(':')
          }));
        }
      } else if (status.dataset.event === 'approval' || status.dataset.event === 'offline') notice('', '');
    } catch { /* Wait for the next complete snapshot. */ }
  });
  source.onerror = () => {
    if (source !== stream) return;
    if (status.hidden) notice('offline', '连接中…');
    if (source.readyState === EventSource.CLOSED) {
      stopStream(false);
      streamRetry = setTimeout(() => { streamRetry = null; followSession(); }, 3000);
    }
  };
}

async function applyOverlaySettings(next) {
  const sequence = ++update;
  clearTimeout(settingsRetry);
  const skin = !next.skin || ['aria', 'mika', 'saki'].includes(next.skin) ? 'slime' : next.skin;
  const host = next.profile ? JSON.stringify(next.profile) : next.directOrigin || '';
  const hostChanged = currentHost !== host;
  if (skin !== options.skin || next.profile?.hostId !== options.profile?.hostId ||
      next.directOrigin !== options.directOrigin) pendingControls.length = 0;
  options = { ...next, skin };
  if (hostChanged) {
    notice('', '');
    stopStream();
    connection?.close();
    connection = null;
    window.fetch = connectionFetch;
    window.EventSource = BrowserEventSource;
    currentHost = '';
    pets = pets.filter(pet => pet.id === skin && pet.kind === 'live2d');
    if (next.profile) {
      // An existing model can keep responding while a different computer connects.
      if (renderedSkin === skin && renderer) renderPet();
      try {
        const linked = await connectPetRelay(next.profile, next.identity);
        if (sequence !== update) { linked.close(); return; }
        connection = linked;
        window.fetch = linked.fetch;
        window.EventSource = linked.EventSource;
      } catch {
        if (sequence === update) {
          notice('offline', '等待电脑连接');
          settingsRetry = setTimeout(() => void applyOverlaySettings(options), 5000);
        }
        return;
      }
    }
    currentHost = host;
  }

  if (skin.startsWith('l2d-') && !pets.some(pet => pet.id === skin)) {
    try {
      const saved = JSON.parse(localStorage.getItem('morai:overlay-live2d'));
      if (saved?.id === skin) pets = [saved];
    } catch {}
  }
  if (!builtins.has(options.skin) && !pets.some(pet => pet.id === options.skin)) {
    renderer?.syncVisibility();
    notice('resources', '正在加载桌宠…');
    try {
      const reply = await fetch('/api/pets?id=' + encodeURIComponent(skin), { cache: 'no-store' });
      if (!reply.ok) throw new Error('桌宠资源不可用');
      const data = await reply.json();
      if (sequence !== update) return;
      pets = Array.isArray(data.pets) ? data.pets : [];
      const selected = pets.find(pet => pet.id === skin && pet.kind === 'live2d');
      if (selected) {
        try { localStorage.setItem('morai:overlay-live2d', JSON.stringify(selected)); } catch {}
      }
      renderer?.setCustomPets(pets);
    } catch {
      if (sequence !== update) return;
      notice('resources', '等待桌宠资源');
      settingsRetry = setTimeout(() => void applyOverlaySettings(options), 5000);
    }
  }
  renderPet();
  if (host) followSession();
}

window.moraiSetOverlaySettings = value => {
  void applyOverlaySettings(value);
};
window.addEventListener('resize', () => {
  renderer?.setSize(fitPet());
  alignPet();
});
window.addEventListener('pagehide', () => { clearTimeout(settingsRetry); stopStream(); connection?.close(); });
