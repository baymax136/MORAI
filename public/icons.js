const paths = {
  inbox: '<path d="m3 13 3.6-9h10.8l3.6 9v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 13h5a4 4 0 0 0 8 0h5"/>',
  pause: '<path d="M8 5v14M16 5v14" stroke-width="3"/>',
  play: '<path d="m7 4 13 8-13 8Z" fill="currentColor" stroke="none"/>',
  locate: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  playlist: '<path d="M3 5h17M3 12h9M3 19h9m4-10 6 5-6 5Z"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  'arrow-up': '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  'arrow-down': '<path d="M12 5v14m-6-6 6 6 6-6"/>',
  'user-switch': '<circle cx="9" cy="7" r="3.7"/><path d="M2.5 20v-1a6.5 6.5 0 0 1 9-6M14 13h7.5m-2.5-2.5 2.5 2.5-2.5 2.5M21.5 19H14m2.5-2.5L14 19l2.5 2.5"/>',
  handoff: '<path d="M4 18v-3a5 5 0 0 1 5-5h10m-5-5 5 5-5 5"/>',
  undo: '<path d="m9 4-5 5 5 5M4 9h10a5 5 0 0 1 0 10H8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  lock: '<rect x="4" y="10" width="16" height="12" rx="3"/><path d="M7 10V7a5 5 0 0 1 10 0v3M12 15v2"/>',
  unlock: '<rect x="4" y="10" width="16" height="12" rx="3"/><path d="M7 10V7a5 5 0 0 1 10-1M12 15v2"/>',
  more: '<circle cx="5" cy="12" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/><circle cx="19" cy="12" r="1" fill="currentColor"/>',
  folder: '<path d="M3 7v12h16l2-8H7l-2 8M3 7V5h6l2 2h7v4"/>',
  'folder-open': '<path d="M3 7v12h16l2-10H7L3 19M3 7V5h6l2 2h7v2"/>',
  'folder-plus': '<path d="M3 19V5h6l2 2h10v12H3m9-8v6m-3-3h6"/>',
  'chat-plus': '<path d="M20.5 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.5-4.1A8.5 8.5 0 1 1 20.5 11.5ZM12 8v7m-3.5-3.5h7"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1" fill="currentColor" stroke="none"/>',
  settings: '<path d="M3 6h7m4 0h7M3 12h12m4 0h2M3 18h3m4 0h11"/><circle cx="12" cy="6" r="2"/><circle cx="17" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>',
  computer: '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M8 21h8m-4-5v5"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  expand: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  shrink: '<path d="M4 9h5V4m6 0v5h5M9 20v-5H4m16 0h-5v5"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5m10.2-3a7.5 7.5 0 0 0-12.3-3L4 9m16 6-2.9 3A7.5 7.5 0 0 1 4.8 15"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  shield: '<path d="M12 22s7-3.5 7-9V5l-7-3-7 3v8c0 5.5 7 9 7 9Zm0-15v5m0 4h.01"/>',
  'shield-alert': '<path d="M12 21.5s7-3.4 7-8.8V5.2L12 2.5 5 5.2v7.5c0 5.4 7 8.8 7 8.8Z"/><path d="M12 8.2v4.3m0 3.3h.01"/>',
  'shield-question': '<path d="M12 21.5s7-3.4 7-8.8V5.2L12 2.5 5 5.2v7.5c0 5.4 7 8.8 7 8.8Z"/><path d="M9.8 9.6a2.3 2.3 0 0 1 4.4.8c0 1.4-2.2 1.8-2.2 3.1m0 2.5h.01"/>',
  hand: '<path d="M18 11.5V6.5a1.5 1.5 0 0 0-3 0V10m0-4.5V4.5a1.5 1.5 0 0 0-3 0V10m0-4.5V5.5a1.5 1.5 0 0 0-3 0v7.2l-1.9-1.9a1.5 1.5 0 0 0-2.1 2.1l4.1 5.6A4.5 4.5 0 0 0 12.7 21H15a4 4 0 0 0 4-4v-5.5a1.5 1.5 0 0 0-1-1.4Z"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  checklist: '<path d="m3 6 1.5 1.5L7 5m-4 7 1.5 1.5L7 11m-4 7 1.5 1.5L7 17m4-11h9m-9 6h9m-9 6h9"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M8 13h8m-8 4h6"/>',
  camera: '<path d="M4 7h4l2-3h4l2 3h4a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="3.5"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  plugin: '<path d="M12 4h-3v4H5v4a2 2 0 1 1 0 4v4h5v-2a2 2 0 1 1 4 0v2h5v-4h-1a2 2 0 1 1 0-4h1V8h-6a2 2 0 1 0-1-4Z"/>',
  skill: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Zm6 12v6m-3-3h6"/>',
  sparkles: '<path d="M10.5 3.5 12 8l4.5 1.5L12 11l-1.5 4.5L9 11 4.5 9.5 9 8l1.5-4.5Zm7.5 10.5.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9.9-2.6Z"/>',
  edit: '<path d="m14 5 5 5M4 20l5-1 11-11a2.1 2.1 0 0 0-3-3L6 16Z"/>',
  number: '<path d="M9 4 7 20M17 4l-2 16M4 9h16M3 15h16"/>',
  wrap: '<path d="M3 6h17M3 12h13a3 3 0 0 1 0 6h-5m2-2-2 2 2 2M3 18h4"/>',
  scan: '<path d="M4 8V4h4m8 0h4v4m0 8v4h-4m-8 0H4v-4m0-4h16"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3m-3 0h6"/>',
  volume: '<path d="M11 5 6 9H3v6h3l5 4V5Zm4.5 3.5a5 5 0 0 1 0 7m2.8-9.8a9 9 0 0 1 0 12.6"/>',
  pin: '<path d="m16 3 5 5-3 1-3 3v3l-1 1-6-6 1-1h3l3-3zM11 13l-7 7"/>',
  link: '<path d="M10 13a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-6-6l-1 1m2 6a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 6 6l1-1"/>',
  translate: '<path d="m5 8 6 6m-7 0 6-6 2-3M2 5h12M7 2h1m14 20-5-10-5 10m2-4h6"/>',
  trash: '<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0-1 13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2L4 6m5 5v6m6-6v6"/>'
};

export function icon(name) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.65',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false'
  })) node.setAttribute(key, value);
  node.innerHTML = paths[name] ?? '';
  return node;
}

export function iconButton(name, label, className = 'icon-button') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(icon(name));
  return button;
}

export function referenceIcon(reference, threadId) {
  const tile = document.createElement('span');
  tile.className = 'reference-icon';
  tile.setAttribute('aria-hidden', 'true');
  const fallback = () => tile.replaceChildren(icon(reference.kind));
  if (!reference.iconId || !threadId) {
    fallback();
    return tile;
  }
  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.addEventListener('error', fallback, { once: true });
  image.src = '/api/threads/' + encodeURIComponent(threadId) + '/reference-icons/' + encodeURIComponent(reference.iconId);
  tile.append(image);
  return tile;
}
