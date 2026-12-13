// Dedicated worker so only this request needs outbound HTTPS in the web CSP.
self.onmessage = async ({ data: { url, headers, body } }) => {
  try {
    if (new URL(url).protocol !== 'https:') throw new Error();
    const response = await fetch(url, {
      method: 'POST', headers, body, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer'
    });
    if (!response.ok || /json|text\//i.test(response.headers.get('Content-Type'))) {
      return self.postMessage({ error: '云端语音请求失败（HTTP ' + response.status + '）' });
    }
    const audio = await response.blob();
    if (!audio.size) throw new Error();
    self.postMessage({ audio });
  } catch {
    self.postMessage({ error: '无法直连语音服务，请检查网络和服务的跨域设置。' });
  }
};
