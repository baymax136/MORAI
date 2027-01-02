import { hostLabel, hostBundle, tiers, buildTierButtons } from './speech-strategy.js?v=voice-bundle-2';

const field = key => document.getElementById('config-speech-' + key);
const routeLabels = { host: '配对电脑', system: '系统离线', fast: '手机实时', balanced: '手机精修',
  paired: '手机初稿 + 电脑复核', enhanced: '手机初稿 + 云端复核' };

function verbatim(mode, policy) {
  return mode === 'exact' || mode === 'inherit' && policy?.defaultExact;
}

export function pairedVoiceNotice({ localOnly, voice3Mode, voice3OnlineTerms, voice3TermPolicy } = {}) {
  if (verbatim(voice3Mode, voice3TermPolicy) || voice3TermPolicy?.enabled === false ||
      voice3OnlineTerms === false || voice3OnlineTerms === undefined && localOnly === true)
    return '录音和成稿仅在配对电脑处理，不联网查词。';
  if (voice3OnlineTerms && voice3TermPolicy?.enabled)
    return '电脑本地识别 + 联网查词。遇到疑难词时，可能向百度和必应发送拼音、类别、品牌或型号。';
  // Older hosts may expose only the route, without the desktop permission.
  return '配对电脑在本地识别和整理。若电脑允许联网查词，可能向百度和必应发送疑难词的拼音、类别、品牌或型号。';
}

export { buildTierButtons };

export function installVoicePlanner({ sync, download, applyBundle, readRoute, readPhone, refreshPhone, readPrimary }) {
  const engine = field('engine'), mode = field('mode'), base = field('local-model');
  const style = field('style'), pause = field('pause'), refine = field('refine');
  const onlineTerms = field('online-terms');
  const details = field('details'), custom = field('customize'), get = field('get');
  let speech, preset = '', planEngine = '', needed = '';
  const buttons = buildTierButtons(field('tiers'), choose);
  const routeFallback = () => speech?.local?.gpu?.state === 'fallback';
  const defaultRoute = () => speech?.route || readRoute?.();

  function device() {
    const phone = readPhone?.() || 'host';
    const primary = readPrimary?.();
    const shared = primary?.scopes?.includes('speech');
    const route = shared ? primary.voiceRoute || readRoute?.() : defaultRoute();
    refreshPhone?.(route);
    const label = phone === 'host' && shared && primary.voiceRoute
      ? primary.source + ' · ' + hostLabel(route) : phone === 'host' ? hostLabel(route) : routeLabels[phone];
    document.getElementById('config-voice-current').textContent = label || '本机输入';
    const guide = phone === 'host'
      ? route?.engine === 'voice3' ? pairedVoiceNotice(speech)
      : route?.engine === 'unavailable' ? '所选引擎暂不可用。请在电脑识别中更换方案或启用组件。'
      : route?.engine === 'disabled' ? '电脑识别已关闭。可在电脑识别中启用，安卓也可选择仅手机识别。'
      : route?.engine === 'cloud' ? '录音将经配对电脑发送至已配置的云端语音服务。'
      : '麦克风使用配对电脑的识别方案。选择预览精修可以边说边看，结束后再核对。'
      : ['fast', 'balanced', 'system'].includes(phone) ? '语音在这台手机上识别。完成后只写入输入框。'
      : phone === 'paired' ? '手机实时出字。经授权后，配对电脑在本地复核。'
      : '手机实时出字。单独授权后，录音经电脑发送给所选的云服务。';
    const remote = phone === 'host' || phone === 'paired' || phone === 'enhanced';
    document.getElementById('config-voice-path').textContent = shared && remote
      ? primary.voiceRoute
        ? '录音将发送到主力机「' + primary.source + '」。' +
          (primary.cloud?.includes('speech.audio') ? '识别或复核可使用云端服务。' : '录音在主力机本地处理。') +
          (primary.cloud?.includes('speech.text') ? '文字纠错可使用云端服务。' : '') +
          (phone === 'host' && primary.cloud?.includes('speech.terms') ? '主力机可能向百度和必应联网查词。' : '')
        : '主力机识别暂不可用。仅使用已启用的本地识别，可在「主力机共享」中检查连接。'
      : guide;
  }

  function expand(on) {
    details.hidden = !on;
    custom.setAttribute('aria-expanded', String(on));
    custom.textContent = on ? '收起自定义' : '自定义组合';
  }

  function restore(next, preserve) {
    speech = next;
    const route = defaultRoute() || {};
    if (!preserve) {
      preset = planEngine = '';
      engine.value = next.localEngine || 'auto';
      style.value = next.voice3Mode || 'inherit';
      onlineTerms.checked = next.voice3OnlineTerms === true;
      pause.value = String(next.voice3SilenceMs ?? -1);
      expand(next.mode === 'cloud' || Boolean(next.polishEnabled) || Boolean(next.configuredVendors?.includes(next.refineMode)));
      field('source').open = !next.bundles || next.mode === 'cloud';
    }
    const system = route.system || (next.windowsOfflineAvailable ? 'Windows' : '电脑');
    const names = {
      auto: '自动匹配此电脑',
      cpu: system + ' · CPU 流式识别',
      gpu: 'Windows · GPU 精修' + (route.gpu ? '' : '（缺少组件）'),
      voice3: 'Windows · GPU · Voice 3.0' + (route.voice3 ? '' : route.installed ? '（未允许配对）' : '（未安装）')
    };
    for (const option of engine.options) {
      option.textContent = names[option.value];
      option.disabled = option.value === 'gpu' ? !route.gpu : option.value === 'voice3' ? !route.voice3 :
        option.value === 'cpu' && !next.route;
      option.hidden = (option.value === 'voice3' || option.value === 'gpu') && system !== 'Windows' && !option.selected;
    }
    device();
  }

  const bundleEngine = () => mode.value === 'local-stream' && field('source').open ? engine.value : 'auto';
  field('source').addEventListener('toggle', () => { if (speech?.bundles) render(); });
  function choose(id) {
    if (!speech) return;
    if (speech.bundles) return applyBundle(id, bundleEngine());
    const { config } = hostBundle(id, speech, engine.value);
    preset = id;
    // The automatic menu remains automatic while comparing tiers, but the
    // saved route is concrete so a GPU can never shadow an explicit CPU pick.
    planEngine = config.localEngine;
    if (!speech.route) planEngine = 'auto';
    if (engine.value !== 'auto') engine.value = planEngine;
    base.value = config.localModel;
    refine.value = config.refineMode;
    style.value = config.voice3Mode;
    pause.value = String(config.voice3SilenceMs);
    for (const [key, value] of Object.entries({
      private: true, 'polish-enabled': false, 'neural-vad': config.neuralVad,
      'auto-punct': true, 'auto-clean': true, 'auto-typos': config.autoFixTypos,
      'auto-format': config.autoFormat, numbers: true
    })) field(key).checked = value;
    field('status').textContent = '已填入方案，保存后生效。';
    sync();
  }

  function profile() {
    const route = defaultRoute();
    const value = planEngine || engine.value || 'auto';
    const local = mode.value === 'local-stream';
    const voice = local && (value === 'voice3' ||
      value === 'auto' && base.value !== 'morai-lite' && route?.voice3);
    return { value, local, voice: Boolean(voice), gpu: local && value === 'gpu' };
  }

  function renderTerms(voice, route) {
    const policy = speech.voice3TermPolicy;
    const exact = verbatim(style.value, policy);
    if (!voice || exact) onlineTerms.checked = false;
    const reason = !policy ? '请更新配对电脑后设置联网查词。'
      : !route.voice3 ? '联网查词需要 Windows 电脑安装 Voice 3.0，并在语音中心允许安卓和网页调用。'
      : !voice ? '请在「电脑与引擎」选择 Voice 3.0，再开启联网查词。'
      : exact ? '逐字模式不查词。请选择「智能整理」或「整段成稿」。'
      : !policy.enabled ? '电脑总开关已关闭。请在电脑「设置 → 语音中心 → Windows 全局听写」勾选「疑难词联网核对」，保存后刷新此页。'
      : '';
    // An existing opt-in can still be revoked while the desktop switch is off.
    onlineTerms.disabled = Boolean(reason) && !onlineTerms.checked;
    field('terms-hint').textContent = reason || (onlineTerms.checked
      ? '搜索服务可能保留查询记录，不会收到录音或整段原文。'
      : '仅向百度和必应发送疑难词的拼音及必要的类别、品牌或型号。搜索服务可能保留查询记录。');
  }

  function notice() {
    return pairedVoiceNotice({ localOnly: field('private').checked, voice3Mode: style.value,
      voice3OnlineTerms: speech?.voice3TermPolicy ? onlineTerms.checked : undefined,
      voice3TermPolicy: speech?.voice3TermPolicy });
  }

  function render() {
    if (!speech) return;
    const { value, local, voice, gpu } = profile();
    field('tier-box').hidden = !local && !speech.bundles;
    field('engine-field').hidden = !local;
    field('bundle-hint').hidden = !speech.bundles;
    field('v3').hidden = !voice;
    custom.hidden = voice || mode.value === 'disabled';
    if (voice || mode.value === 'disabled') expand(false);
    if (mode.value === 'cloud') expand(true);
    const route = defaultRoute() || {};
    renderTerms(voice, route);
    const status = speech.local || {};
    const actualModel = status.models?.find(m => m.id === base.value);
    const requested = { localEngine: value, localModel: base.value, refineMode: refine.value,
      voice3Mode: style.value, neuralVad: field('neural-vad').checked,
      autoFormat: field('auto-format').checked, autoFixTypos: field('auto-typos').checked };
    for (const { id, button, detail } of buttons) {
      const plan = hostBundle(id, speech, speech.bundles ? bundleEngine() : engine.value);
      detail.textContent = plan.label + (speech.bundles ? ' · ' + plan.download : '');
      const same = voice ? plan.config.localEngine === 'voice3' && plan.config.voice3Mode === style.value :
        Object.entries(requested).every(([key, v]) => v === plan.config[key]) &&
          !field('polish-enabled').checked && field('private').checked;
      button.setAttribute('aria-pressed', String(local && (preset ? preset === id : same)));
      button.disabled = !speech.route || Boolean(status.installing);
    }
    const refiner = refine.selectedOptions[0]?.textContent || '';
    const model = actualModel?.name?.split(' ')[0] || '本地初稿';
    field('plan').textContent = voice ? 'Qwen3-ASR 1.7B → ' + (verbatim(style.value, speech.voice3TermPolicy) ? '逐字上屏' : 'Qwen3.5 9B') :
      [route.system, gpu || refine.value === 'qwen-gpu' ? 'GPU 优先' : 'CPU', model,
       refine.value !== 'off' ? refiner : '', field('polish-enabled').checked ? 'AI 纠错' : ''].filter(Boolean).join(' · ');
    needed = '';
    if (local && !voice && actualModel && !actualModel.installed) needed = actualModel.id;
    else if (local && !voice && ['sensevoice', 'qwen3'].includes(refine.value) &&
      !status.installedExtras?.includes(refine.value)) needed = refine.value;
    else if (local && !voice && field('neural-vad').checked && !status.installedExtras?.includes('silero')) needed = 'silero';
    const missing = { sensevoice: 'SenseVoice', qwen3: 'Qwen3-ASR 0.6B', silero: 'Silero' }[needed] || model;
    get.hidden = !needed || Boolean(status.installing);
    field('stop-pack').hidden = !status.installing?.bundle;
    get.textContent = (needed === 'morai-lite' ? '导入 ' : '下载 ') + missing;
    const problem = voice && !route.voice3 || gpu && !route.gpu;
    const note = !speech.route ? '请更新配对电脑后使用智能选档。原有自定义参数仍可用。'
      : problem ? '这台电脑缺少所选组件，请切换可用方案。'
      : status.installing ? (status.installing.bundle || '正在下载并校验模型') + ' · ' + (status.installing.percent || 0) + '%'
      : !local ? '当前使用' + hostLabel(route) + '，选择组合包会切换为电脑本地识别。'
      : needed ? '还需要' + missing + '。安装后再保存，当前听写不受影响。'
      : voice ? notice()
      : (gpu || refine.value === 'qwen-gpu') && routeFallback() ? 'GPU 暂不可用，当前保留 CPU 初稿，已安装的 0.6B 可继续本地复核。'
      : field('policy').textContent;
    field('requirements').textContent = note;
  }

  function payload() {
    const { value, voice } = profile();
    return { localEngine: value, voice3Mode: style.value, voice3SilenceMs: Number(pause.value),
      voice3OnlineTerms: voice && onlineTerms.checked && !verbatim(style.value, speech?.voice3TermPolicy) };
  }

  engine.addEventListener('change', () => {
    planEngine = preset = '';
    if (engine.value === 'gpu' && base.value === 'morai-lite') base.value = 'paraformer-zh-en';
    if (engine.value === 'cpu' && refine.value === 'qwen-gpu') refine.value = 'off';
    field('private').checked = true;
    field('polish-enabled').checked = false;
    if (engine.value !== 'gpu' && refine.value === 'qwen-gpu' && !defaultRoute()?.gpu) refine.value = 'off';
    sync();
  });
  custom.addEventListener('click', () => expand(details.hidden));
  field('stop-pack').onclick = () => field('local-cancel').click();
  get.addEventListener('click', () => { if (needed) download(needed); });
  field('form').addEventListener('change', e => {
    if (e.target === mode || e.target === engine) planEngine = '';
    preset = '';
    render();
  });
  field('form').addEventListener('invalid', e => {
    if (details.contains(e.target)) expand(true);
  }, true);
  return { restore, render, profile, payload, notice, device, reset() { speech = undefined; preset = planEngine = ''; } };
}
