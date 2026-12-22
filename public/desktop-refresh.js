// Only the local desktop server inserts this marker. Public relay pages and
// the Android shell have their own release cycle and must not reload here.
export function watchDesktopPage(marker, safe, toast) {
  const [page, initial] = marker.split('/');
  let style = initial, activity = Date.now(), checking = false, notified = '';
  for (const event of ['keydown', 'pointerdown', 'input', 'scroll']) {
    document.addEventListener(event, () => { activity = Date.now(); }, { passive: true, capture: true });
  }

  async function replaceStyles(revision) {
    const links = [...document.querySelectorAll('link[rel="stylesheet"]')].filter(link => new URL(link.href).origin === location.origin);
    const fresh = [];
    try {
      await Promise.all(links.map(link => new Promise((resolve, reject) => {
        const next = link.cloneNode(false);
        const url = new URL(link.href);
        url.searchParams.set('revision', revision);
        next.href = url.href;
        next.media = 'not all';
        next.onload = resolve;
        next.onerror = reject;
        fresh.push(next);
        link.after(next);
      })));
      links.forEach((link, i) => { fresh[i].media = link.media; link.remove(); });
      style = revision;
    } catch { for (const link of fresh) link.remove(); }
  }

  async function check() {
    if (checking || document.hidden) return;
    checking = true;
    try {
      const response = await fetch('/api/desktop-assets', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
      if (!response.ok) return;
      const revision = await response.json();
      if (!/^[a-f0-9]{16}$/.test(revision.page) || !/^[a-f0-9]{16}$/.test(revision.style)) return;
      if (revision.page !== page) {
        if (safe() && Date.now() - activity >= 30000) location.reload();
        else if (notified !== revision.page) {
          notified = revision.page;
          toast({ title: 'MORAI 页面已更新', detail: '当前内容会保留，待操作完成并空闲后自动刷新。' });
        }
      } else if (revision.style !== style) await replaceStyles(revision.style);
    } catch { /* The local service may be restarting. Check again after reconnect. */ }
    finally { checking = false; }
  }
  setInterval(check, 20000);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('online', check);
}
