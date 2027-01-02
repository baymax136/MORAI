import { downloadWorkspaceLink } from './workspace-files.js?v=search-history-1';
import './android-tts.js';
import './android-pull-refresh.js';
import { installQuickSettings } from './quick-settings.js';

// Direct connections may still use the previous desktop's settings menu.
installQuickSettings();
if (!document.querySelector('link[href^="/voice-hold.css"]')) {
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = '/voice-hold.css';
  document.head.append(style);
}

async function api(path) {
  const response = await fetch(path, { cache: 'no-store' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `下载失败（HTTP ${response.status}）。`);
  return data;
}

document.addEventListener('click', event => {
  if (event.defaultPrevented || !window.moraiFileSaver || !event.target.closest?.('#messages')) return;
  const locationAtClick = location.href;
  const params = new URL(locationAtClick).searchParams;
  const thread = params.get('thread');
  if (!thread || params.get('mode') === 'chatgpt') return;
  const agent = params.get('agent');
  const base = agent && agent !== 'codex' ? `/api/agents/${encodeURIComponent(agent)}` : '/api';
  void downloadWorkspaceLink(event, {
    base: `${base}/threads/${encodeURIComponent(thread)}`,
    api,
    current: () => location.href === locationAtClick,
    report(message, error = false) {
      const feedback = document.getElementById('feedback');
      if (!feedback) return;
      feedback.textContent = message;
      feedback.hidden = !message;
      feedback.dataset.error = error;
    }
  });
});
