import { hasAndroidTts, speakAndroidText } from './tts-player.js';

if (hasAndroidTts()) {
  const mode = document.getElementById('config-tts-mode');
  const systemOption = mode?.querySelector('option[value="browser"]');
  if (systemOption) systemOption.textContent = '安卓系统朗读（离线中文音色）';

  // The direct WebView can display settings served by an older desktop version.
  document.addEventListener('click', async event => {
    const button = event.target.closest?.('#config-tts-test');
    const status = document.getElementById('config-tts-status');
    if (!button || button.disabled || !status || mode?.value !== 'browser') return;
    event.stopImmediatePropagation();
    button.disabled = true;
    status.textContent = '正在使用安卓系统朗读试听…';
    try {
      const speed = Number(document.getElementById('config-tts-speed')?.value) || 1.05;
      await speakAndroidText('你好，这是 MORAI 安卓系统朗读试听。', speed);
      status.textContent = '试听完成。';
    } catch (error) {
      status.textContent = error.name === 'AbortError' ? '' : error.message;
    } finally {
      button.disabled = false;
    }
  }, { capture: true });
}
