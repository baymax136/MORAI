export function parseWorkspaceLink(href, { fileReference = false } = {}) {
  if (typeof href !== 'string') return null;
  let text = href.trim();
  const fileUri = /^file:/i.test(text);
  try {
    if (fileUri) {
      const url = new URL(text);
      if (url.hostname && url.hostname !== 'localhost') return null;
      text = url.pathname;
    } else {
      text = text.split(/[?#]/, 1)[0];
    }
    text = decodeURIComponent(text).replace(/\\/g, '/');
  } catch { return null; }

  if (text.startsWith('//') || /[\u0000-\u001f\u007f]/.test(text)) return null;
  text = text.replace(/^\/([a-z]:\/)/i, '$1');
  const drive = /^[a-z]:\//i.test(text);
  const relative = !drive && !text.startsWith('/');
  if (relative) {
    if (!fileReference || /^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
    text = text.replace(/^\.\//, '');
  }
  if (drive || fileReference) text = text.replace(/:\d+(?::\d+)?$/, '');
  if (fileReference || drive || fileUri) text = text.replace(/\/+$/, '');
  if (!text || /(?:^|\/)\.{1,2}(?:\/|$)/.test(text) || text.endsWith('/')) return null;
  return { path: text, explicit: fileUri || drive || fileReference, ...(relative ? { relative: true } : {}) };
}

export function workspaceLinkRelative(link, workspace) {
  if (!link || typeof workspace !== 'string' || !workspace) return '';
  if (link.relative) return link.path;
  const root = workspace.replace(/\\/g, '/')
    .replace(/^\/\/\?\/([a-z]:\/)/i, '$1')
    .replace(/\/+$/, '') + '/';
  if (root === '/' && !link.explicit) return '';
  if (/^[a-z]:\//i.test(root)) {
    if (!link.path.toLowerCase().startsWith(root.toLowerCase())) return '';
  } else if (!link.path.startsWith(root)) return '';
  return link.path.slice(root.length);
}
