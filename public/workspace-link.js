export function parseWebPort(value) {
  const port = Number(value);
  return /^\d{1,5}$/.test(value) && port > 0 && port <= 65535 ? port : null;
}

// Check both sides of URL normalization. For example, /a/..//host
// becomes //host, which would change the origin if reused as a link.
export function parseWebPath(value) {
  if (!/^\/(?!\/)/.test(value) || /[\\\r\n\t]/.test(value)) return null;
  const url = new URL(value, 'http://localhost');
  return url.pathname.startsWith('//') ? null : { path: url.pathname + url.search, hash: url.hash };
}

// A project is always reached through the paired computer's HTTP loopback.
// Do not turn arbitrary hosts, credentials or other protocols into ports.
export function parseLocalWebAddress(value) {
  const match = /^(?:http:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{1,5})([/?#][^\s\\]*)?$/i.exec(value);
  if (!match) return null;
  const port = parseWebPort(match[1]);
  const suffix = match[2] || '/';
  const location = parseWebPath(suffix.startsWith('/') ? suffix : '/' + suffix);
  return port && location ? { port, ...location } : null;
}

export function* localWebAddresses(text) {
  const candidates = /(?<![\w.+/@:\\%=-])(?:http:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d+[^\s<>"'`，。；：！？、（）【】《》“”‘’]*/gi;
  for (const match of text.matchAll(candidates)) {
    if (match[0].length > 8220) continue;
    const raw = match[0].replace(/[.,;!?)\]}]+$/, '');
    const project = parseLocalWebAddress(raw);
    if (project) yield { index: match.index, raw, project };
  }
}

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

// This only decides how to route a click. The host checks its own temp roots
// and the original conversation before opening a single file.
export function temporaryFilePath(path) {
  return /^(?:[a-z]:\/(?:[^/]+\/)*(?:temp|tmp)\/|\/(?:private\/)?(?:tmp\/|var\/(?:tmp|folders)\/))[^/]/i.test(path);
}

// Codex stores standalone HTML fragments outside the project. Only the host
// can verify the account home and the thread that owns this path.
export function codexVisualizationPath(path) {
  if (!/^(?:[a-z]:)?\/(?!\/)/i.test(path)) return null;
  const match = /\/visualizations\/(\d{4}\/\d{2}\/\d{2})\/([\w-]+)\/([^/\\:\x00-\x1f]+\.html?)$/i.exec(path);
  return match && { date: match[1], threadId: match[2], name: match[3] };
}
