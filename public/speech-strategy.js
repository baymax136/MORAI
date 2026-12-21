// Shared by the web, Android WebView, desktop launcher and the local server.
// The device chooses where to capture. Only the computer owner can change the
// host's recognizer. A profile never grants permission for a network service.
export const hostEngines = ['auto', 'cpu', 'gpu', 'voice3'];
export const voiceStyles = ['inherit', 'exact', 'auto', 'edit'];
export const voicePauses = [-1, 0, 1200, 2300, 3500];
export const tiers = [
  { id: 'low', title: '低 · 轻量' },
  { id: 'medium', title: '中 · 均衡' },
  { id: 'high', title: '高 · 精细' }
];

export function hostRoute(config, { platform, available, installed, gpu } = {}) {
  const windows = platform === 'win32';
  const system = windows ? 'Windows' : platform === 'darwin' ? 'Mac' : 'Linux';
  const requested = hostEngines.includes(config.localEngine) ? config.localEngine : 'auto';
  const voice3 = windows && Boolean(available);
  const hasGpu = windows && Boolean(gpu?.installed);
  let engine = config.mode;
  if (engine === 'local-stream') {
    if (requested === 'voice3') engine = voice3 ? 'voice3' : 'unavailable';
    else if (requested === 'gpu') engine = hasGpu ? 'gpu' : 'unavailable';
    else if (requested === 'auto' && voice3 && config.localModel !== 'morai-lite') engine = 'voice3';
    else if (requested === 'auto' && config.refineMode === 'qwen-gpu' && hasGpu) engine = 'gpu';
    else engine = 'cpu';
  }
  return { platform, system, engine, voice3, installed: windows && Boolean(installed || available), gpu: hasGpu,
    gpuFallback: engine === 'gpu' && gpu?.state === 'fallback' };
}

export function hostLabel(route) {
  if (!route) return '跟随电脑配置';
  const label = { voice3: 'GPU · Voice 3.0', gpu: 'GPU · Qwen3-ASR', cpu: 'CPU 流式识别',
    'windows-offline': '系统离线识别', cloud: '云端转写', unavailable: '选定引擎不可用', disabled: '已停用' };
  const current = route.gpuFallback ? 'GPU 不可用 · CPU 后备' : label[route.engine];
  return [route.system, current].filter(Boolean).join(' · ') || '跟随电脑配置';
}

export function voiceOverrides(config = {}) {
  const options = {};
  if (voiceStyles.includes(config.voice3Mode) && config.voice3Mode !== 'inherit') options.mode = config.voice3Mode;
  if (voicePauses.includes(config.voice3SilenceMs) && config.voice3SilenceMs >= 0)
    options.silenceMs = config.voice3SilenceMs;
  return options;
}

export function hostPreset(id, speech = {}, choice = 'auto') {
  if (!tiers.some(item => item.id === id) || !hostEngines.includes(choice)) throw Error('请选择有效的识别方案。');
  const { route = {}, local = {} } = speech;
  const low = id === 'low', high = id === 'high';
  const voice = choice === 'voice3' || high && choice === 'auto' && route.voice3;
  const gpu = !voice && (choice === 'gpu' || high && choice === 'auto' && route.gpu);
  const localEngine = voice ? 'voice3' : gpu ? 'gpu' : 'cpu';
  const localModel = voice ? (speech.localModel && speech.localModel !== 'morai-lite' ? speech.localModel : 'paraformer-zh-en')
    : low ? 'zipformer-zh-en' : 'paraformer-zh-en';
  const refineMode = voice ? 'off' : gpu ? 'qwen-gpu' : low ? 'off' : high ? 'qwen3' : 'sensevoice';
  const neuralVad = !voice && high && (gpu || Boolean(local.installedExtras?.includes('silero')));
  const voice3Mode = voice ? low ? 'exact' : high ? 'edit' : 'auto' : 'inherit';
  const config = { mode: 'local-stream', localEngine, localModel, refineMode, neuralVad, localOnly: true,
    polishEnabled: false, autoPunctuation: true, normalizeNumbers: true, autoCleanSpeech: true,
    autoFixTypos: !low, autoFormat: !low, voice3Mode, voice3SilenceMs: -1 };
  const base = low ? 'Zipformer' : 'Paraformer';
  const text = voice ? ['Voice 3.0', low ? '逐字' : high ? '整段成稿' : '智能整理'] :
    [base, gpu ? 'Qwen3-ASR 1.7B' : low ? '实时初稿' : high ? 'Qwen3-ASR 0.6B' : 'SenseVoice'];
  const missing = [];
  if (voice && !route.voice3) missing.push('启用桌面 Voice 3.0 配对');
  if (gpu && !route.gpu) missing.push('安装电脑 GPU 组件');
  if (gpu && high) {
    text.push('Silero');
    if (!local.installedExtras?.includes('silero')) missing.push('下载 Silero');
  }
  if (!voice && !local.models?.some(m => m.id === localModel && m.installed)) missing.push('下载 ' + base);
  if (!voice && !gpu && !low && !local.installedExtras?.includes(refineMode)) missing.push('下载 ' + text[1]);
  return { config, label: text.join(' + '), missing };
}

export function phonePreset(id, status = {}) {
  if (!tiers.some(item => item.id === id)) throw Error('请选择有效的手机档位。');
  const installed = key => status.models?.some(m => m.id === key && m.installed);
  const low = id === 'low', high = id === 'high';
  const model = low ? (installed('morai-lite') ? 'morai-lite' : 'xasr160') : 'xasr480';
  const mode = high ? 'balanced' : 'fast';
  const label = model === 'morai-lite' ? 'MORAI Lite' : low ? 'X-ASR 160 ms' :
    high ? 'X-ASR 480 ms + SenseVoice' : 'X-ASR 480 ms';
  const missing = !installed(model) || high && !installed('sensevoice');
  return { model, mode, label, missing };
}
