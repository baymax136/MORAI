// On the public landing page a first-time visitor needs only the two connection
// choices. Deep links, native shells, direct hosts and saved sessions always
// boot the application, including when returning from an offline launch.
const el = id => document.getElementById(id);
const screen = el('pairing-screen');
const first = el('first-visit');
const install = el('platform-install');
const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform);
const platform = /Android/i.test(navigator.userAgent) ? 'android' : mobile ? '' :
  /Mac/i.test(navigator.platform) ? 'macos' : /Win/i.test(navigator.platform) ? 'windows' : '';
if (platform) {
  install.href = '/download.html#download-' + platform;
  install.textContent = { macos: '下载 Mac 版', windows: '下载 Windows 版', android: '下载安卓 App' }[platform];
  install.hidden = false;
}
function firstVisit() {
  if (location.pathname !== '/' || location.search || location.hash || window.__moraiAndroid ||
    !['https://morai.huivos.com', 'https://morai2.huivos.com'].includes(location.origin)) return false;
  try { return !localStorage.getItem('morai:relay:profiles:v1') && !localStorage.getItem('morai:visited-client'); }
  catch { return false; }
}
let loading;
async function enter() {
  if (loading) return loading;
  const status = el('start-load-state');
  status.hidden = false;
  status.textContent = '正在打开连接页面…';
  loading = import('./app.js?v=0.1.67').then(() => {
    first.hidden = true;
    if (location.hash === '#pairing' && !el('pairing').hidden) el('pairing').scrollIntoView();
    try { localStorage.setItem('morai:visited-client', '1'); } catch {}
  }).catch(error => {
    loading = undefined;
    console.error(error);
    status.textContent = '连接页面未能加载，请检查网络后刷新。';
    if (first.hidden) {
      const message = el('notice');
      message.hidden = false;
      message.textContent = status.textContent;
    }
  });
  return loading;
}
if (firstVisit()) {
  screen.toggleAttribute('data-relay-landing', true);
  screen.toggleAttribute('data-official-relay', true);
  screen.hidden = first.hidden = false;
  // Fetch the application only on connection intent. Reading the home page
  // or choosing a download still leaves the full client unloaded.
  function prepare(event) {
    if (loading || !event.target.closest?.('a[href="#pairing"]') || el('app-preload')) return;
    const link = document.createElement('link');
    link.id = 'app-preload';
    link.rel = 'modulepreload';
    link.href = '/app.js?v=0.1.67';
    document.head.append(link);
  }
  document.addEventListener('pointerdown', prepare, { passive: true });
  document.addEventListener('click', event => {
    if (event.target.closest('a[href="#pairing"]')) void enter();
  });
  addEventListener('hashchange', () => {
    if (location.hash === '#pairing' || location.hash.startsWith('#mrelay=')) void enter();
  });
  // A returning relay subscriber may have cookies, without a saved host.
  void fetch('/api/account/online-hosts', { cache: 'no-store', signal: AbortSignal.timeout(4500) })
    .then(result => result.ok && enter()).catch(() => {});
} else await enter();
