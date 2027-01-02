const source = new URLSearchParams(location.search).get('source');
const allow = document.getElementById('allow');
const status = document.getElementById('status');
document.getElementById('cancel').onclick = () => window.close();
if (window.opener && /^https?:\/\//.test(source) && URL.canParse(source) && new URL(source).origin === source) {
  document.getElementById('origin').textContent = source;
  allow.disabled = false;
  allow.onclick = async () => {
    allow.disabled = true;
    try {
      const response = await fetch('/api/activity/grant', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source })
      });
      if (!response.ok) throw new Error();
      const grant = await response.json();
      window.opener.postMessage({ type: 'morai-activity-grant', grant }, source);
      window.close();
    } catch {
      status.textContent = '请先在此浏览器中打开并配对这台电脑，然后重新授权。';
      allow.disabled = false;
    }
  };
} else status.textContent = '请从 MORAI 的消息中心打开授权页。';
