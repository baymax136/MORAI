import { icon } from './icons.js';

// Locks follow the local quick settings, even when preference values sync with a host.
export const settingsPlatform = typeof window !== 'undefined' &&
  (window.__moraiAndroid || window.moraiFileSaver || window.Capacitor?.getPlatform?.() === 'android')
  ? 'android' : 'browser';
const storageKey = 'morai:quick-locks:v1:' + settingsPlatform;

function readLocks() {
  if (typeof window === 'undefined') return new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(saved)) return new Set(saved);
  } catch {}
  return new Set();
}

let locks = readLocks();
// The Android overlay can run without a configuration page.
export let isFollowingSetting = () => false;

export function isSettingLocked(key) {
  if (key === 'pet-drag') {
    try {
      const saved = localStorage.getItem('morai:pet-drag');
      if (saved !== null || isFollowingSetting(key)) return saved === 'true';
    } catch {}
  }
  if (isFollowingSetting(key)) return true;
  return locks.has(key === 'translate-display' ? 'translate-enabled' : key);
}

// Use native disabled controls. A fieldset can also preserve its children's
// own disabled states, e.g. when the stepper has reached its upper limit.
export function lockControls(key, ...controls) {
  for (const control of controls) {
    control.dataset.lockedBy = key;
    control.disabled = isSettingLocked(key);
  }
}

function renderButton(button) {
  button.disabled = isFollowingSetting(button.dataset.lockFor);
  const locked = isSettingLocked(button.dataset.lockFor);
  if (button.getAttribute('aria-pressed') === String(locked)) return;
  button.title = (locked ? '解锁' : '锁定') + '「' + button.dataset.lockName + '」';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-pressed', String(locked));
  button.replaceChildren(icon(locked ? 'lock' : 'unlock'));
}

function syncLocks(changedKey) {
  for (const control of document.querySelectorAll('[data-locked-by]')) {
    if (changedKey && control.dataset.lockedBy !== changedKey) continue;
    const locked = isSettingLocked(control.dataset.lockedBy);
    if (control.disabled !== locked) control.disabled = locked;
  }
  for (const button of document.querySelectorAll('[data-lock-for]')) renderButton(button);
}

export function settingLock(key, name, ...controls) {
  lockControls(key, ...controls);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'setting-lock';
  button.dataset.lockFor = key;
  button.dataset.lockName = name;
  renderButton(button);
  button.addEventListener('click', event => {
    // Replacing the SVG must not turn a click on it into an outside-menu click.
    event.stopPropagation();
    if (isFollowingSetting(key)) return;
    if (isSettingLocked(key)) locks.delete(key);
    else locks.add(key);
    if (key === 'pet-drag') {
      const value = String(locks.has(key));
      try { localStorage.setItem('morai:pet-drag', value); } catch {}
      window.dispatchEvent(new CustomEvent('morai-quick-change', { detail: { key, value } }));
    }
    try { localStorage.setItem(storageKey, JSON.stringify([...locks])); } catch { /* Keep the lock for this page. */ }
    syncLocks(key);
  });
  return button;
}

if (typeof window !== 'undefined') {
  window.addEventListener('morai-following', event => {
    isFollowingSetting = event.detail.isFollowingSetting;
    syncLocks();
  });
  window.addEventListener('morai-browser-restored', () => {
    locks = readLocks();
    syncLocks();
  });
  window.addEventListener('storage', event => {
    if (event.key !== storageKey && event.key !== null) return;
    locks = readLocks();
    syncLocks();
  });
}

// Only deliberate clicks change the size. The percentage is a readout, and
// the 100% preset doubles as reset.
export function bindPetSize(stepper, presets, size, onChange, step = 5) {
  let percent;
  const smaller = document.createElement('button');
  const value = document.createElement('output');
  const larger = document.createElement('button');
  smaller.textContent = '−';
  larger.textContent = '+';
  smaller.type = larger.type = 'button';
  smaller.setAttribute('aria-label', '缩小桌宠');
  larger.setAttribute('aria-label', '放大桌宠');
  smaller.onclick = () => change(percent - step);
  larger.onclick = () => change(percent + step);
  stepper.append(smaller, value, larger);

  for (const pct of [50, 75, 100, 150, 200, 250, 300, 350]) {
    const button = document.createElement('button');
    button.textContent = pct + '%';
    button.type = 'button';
    button.dataset.petSize = String(pct);
    button.onclick = () => change(pct);
    presets.append(button);
  }
  function sync(nextSize) {
    percent = Math.round(nextSize * 100);
    value.value = percent + '%';
    smaller.disabled = percent <= 30;
    larger.disabled = percent >= 350;
    for (const button of presets.children) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.petSize) === percent));
    }
  }
  function change(nextPercent) {
    if (isSettingLocked('pet-size')) return;
    const next = Math.max(30, Math.min(350, nextPercent)) / 100;
    sync(next);
    onChange?.(next);
  }
  sync(size);
  return sync;
}
