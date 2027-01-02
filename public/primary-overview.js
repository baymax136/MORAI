// Shared by the native settings window and the web configuration center.
export const sharingLabels = { speech: '识别与纠错', tts: '朗读', translation: '翻译', preferences: '偏好与新会话模型',
  notifications: '任务通知', pets: '桌宠', mcp: '直接调用主力机 MCP', mcpSync: '同步 MCP 配置到副机' };
const modes = { voice3: 'Voice 3.0', gpu: 'GPU 识别', cpu: 'CPU 识别', 'windows-offline': '系统离线识别',
  unavailable: '引擎不可用', disabled: '已停用', off: '已关闭', enabled: '已启用', local: '本地合成', cloud: '云端服务',
  azure: 'Azure', browser: '播放端系统声音', auto: '自动选择翻译引擎', llm: 'AI 大模型', google: 'Google',
  microsoft: 'Microsoft', mymemory: 'MyMemory' };
const prefs = { theme: '主题', 'ui-lang': '界面语言', 'translate-target': '翻译目标', 'translate-display': '译文显示',
  'show-context': '上下文', 'show-token-summary': '用量', 'show-quota': '额度' };
const values = { light: '浅色', dark: '深色', system: '跟随系统', auto: '跟随界面', bilingual: '双语',
  replace: '仅译文', 'zh-CN': '简体中文', en: '英文', true: '显示', false: '隐藏' };
const clients = { codex: 'Codex', kimi: 'Kimi', antigravity: 'Antigravity' };
const fields = { model: '模型', effort: '推理强度', serviceTier: '速度' };
const lookup = (dict, key) => Object.hasOwn(dict, key) ? dict[key] : '';
function item(tag, name, text = '') {
  const el = document.createElement(tag);
  el.className = name;
  el.textContent = text;
  return el;
}
function badge(text, tone = '') {
  const el = item('span', 'sharing-badge', text);
  el.dataset.tone = tone;
  return el;
}
function stamp(timestamp) {
  const time = new Date(timestamp);
  const today = new Date().toDateString() === time.toDateString();
  return (today ? '' : time.toLocaleDateString('zh-CN') + ' ') +
    time.toLocaleTimeString('zh-CN', { hour12: false });
}
const contact = peer => peer.lastSeen ? '最近联系 ' + stamp(peer.lastSeen) : '尚未收到状态';
function describe(settings, key) {
  if (!settings) return '';
  const mode = settings?.summary?.[key];
  const extra = settings?.descriptions?.[key];
  if (key === 'preferences') {
    const ui = settings?.preferences?.ui || {};
    return Object.keys(prefs).filter(k => Object.hasOwn(ui, k))
      .map(k => prefs[k] + ' ' + (lookup(values, ui[k]) || ui[k])).join(' · ') || '主力机未设置可跟随的偏好';
  }
  const speed = settings?.tts?.ttsSpeed;
  return [lookup(modes, mode), extra, key === 'tts' && speed && !['browser', 'off'].includes(mode) ? speed + '×' : '']
    .filter(Boolean).join(' · ');
}
function serviceState(peer, settings, key) {
  if (!peer.scopes.includes(key)) return ['本机设置', ''];
  if (!peer.online) return ['已暂停', 'warn'];
  if (peer.blocked?.includes(key)) return ['需重新授权', 'warn'];
  if (peer.legacy || !peer.confirmed) return ['未确认', ''];
  if (!peer.confirmed.includes(key)) return ['待确认', 'wait'];
  if (key === 'mcp' && peer.mcpRoutes) {
    const { servers, mode, locals } = peer.mcpRoutes;
    const count = servers.filter(row => row.remote).length;
    if (mode === 'mixed') {
      const local = locals.filter(row => row.selected).length;
      return ['主力机 ' + count + ' · 副机 ' + local, count || local ? 'ok' : ''];
    }
    if (!count) return ['沿用本机', ''];
    return ['主机代调 ' + count + ' / ' + servers.length, 'ok'];
  }
  const mode = settings?.summary?.[key];
  if (['disabled', 'off', 'unavailable'].includes(mode)) return [mode === 'unavailable' ? '不可用' : '已停用', 'warn'];
  if (key === 'speech' && settings?.speech?.serverTranscription === false) return ['引擎未就绪', 'warn'];
  if (key === 'tts' && mode === 'browser') return ['播放端朗读', ''];
  if (['preferences', 'pets', 'mcpSync'].includes(key)) return ['已同步', 'ok'];
  return ['主机代调', 'ok'];
}
function addModels(parent, peer, settings) {
  const confirmed = peer.online && peer.confirmed?.includes('preferences');
  const entries = settings?.preferences?.clients || {};
  for (const [key, defaults] of Object.entries(entries)) {
    const chosen = Object.keys(fields).filter(k => defaults[k]);
    if (!chosen.length) continue;
    const active = chosen.filter(k => confirmed && peer.applied?.includes(key + '.' + k));
    const status = !confirmed ? (peer.online ? '待确认' : '已暂停') : active.length === chosen.length ? '已采用'
      : active.length ? '部分采用' : '沿用本机';
    const name = clients[key.replace(/-pool$/, '')] + (key.endsWith('-pool') ? ' 聚合' : '');
    const row = item('div', 'sharing-model');
    row.append(item('strong', '', name), item('span', '', chosen.map(k =>
      (k === 'model' ? '' : fields[k] + ' ') + defaults[k] + (active.length && !active.includes(k) ? '（未采用）' : '')).join(' · ')),
      item('span', 'sharing-model-state', status));
    parent.append(row);
  }
}
const mcpActions = { initialize: '初始化连接', 'notifications/initialized': '确认初始化', 'tools/list': '读取工具列表',
  'tools/call': '执行工具', 'mcp-list': '读取服务列表', 'mcp-config': '同步配置', close: '关闭连接', ping: '检查连接' };
const mcpIssues = { refused: '主力机上的服务拒绝连接，请检查应用是否已启动、端口是否正确',
  missing: '主力机找不到启动程序或工作目录', closed: '主力机上的 MCP 进程或连接已关闭',
  timeout: '等待主力机上的 MCP 响应超时', http: '上游 MCP 返回 HTTP 错误', transport: '主力机与 MCP 通信失败',
  busy: '并发请求或会话过多', config: '服务未启用或配置无效', session: '会话已失效，请重新连接',
  rpc: 'MCP 返回协议错误', tool: '工具报告执行失败', denied: '主力机未授权',
  offline: '主力机离线或中继连接中断', relay: '主力机未完成请求' };
function mcpDetail(activity) {
  const action = lookup(mcpActions, activity.method) || activity.method;
  return [lookup(clients, activity.client), activity.server, action, activity.tool,
    lookup(mcpIssues, activity.issue)].filter(Boolean).join(' · ');
}
function serviceRows(peer, settings) {
  const list = item('div', 'sharing-list');
  list.id = 'primary-services';
  for (const [key, title] of Object.entries(sharingLabels)) {
    const followed = peer.scopes.includes(key);
    const row = item('div', 'sharing-row');
    row.dataset.service = key;
    row.dataset.followed = String(followed);
    const [state, tone] = serviceState(peer, settings, key);
    const caption = item('div', 'sharing-caption');
    caption.append(item('strong', '', key === 'preferences' ? '界面偏好与新会话默认' : title), badge(state, tone));
    row.append(caption);
    if (followed) {
      const description = describe(settings, key);
      const activity = peer.activity?.[key];
      if (description || activity) {
        const line = item('div', 'sharing-caption sharing-description');
        line.append(item('span', '', description));
        if (activity) line.append(item('span', activity.ok ? '' : 'sharing-failure',
          '上次调用' + (activity.ok ? '成功 ' : '失败 ') + stamp(activity.at)));
        row.append(line);
      }
      if ((key === 'mcp' || key === 'mcpSync') && activity) {
        const detail = mcpDetail(activity);
        if (detail) row.append(item('div', 'sharing-description' + (activity.ok ? '' : ' sharing-failure'), detail));
        const failure = activity.lastFailure;
        if (failure) row.append(item('div', 'sharing-description sharing-failure',
          '最近失败 ' + stamp(failure.at) + ' · ' + mcpDetail(failure)));
      }
      if (key === 'preferences') addModels(row, peer, settings);
    }
    list.append(row);
  }
  return list;
}

export function renderPrimaryOverview(root, state, revoke) {
  const focus = root.contains(document.activeElement) && document.activeElement.dataset.device;
  const primary = state?.role === 'primary', following = state?.role === 'follower';
  const members = state?.members || [];
  const online = members.filter(peer => peer.online).length;
  const heading = item('div', 'sharing-heading');
  const role = primary ? '主力机' : following ? (state.online ? '副机 · 已连接' : '副机 · 未连接') : '独立使用';
  heading.append(item('strong', 'sharing-machine', state?.machine || '本机'), badge(role,
    primary && state.available || following && state.online ? 'ok' : following || primary ? 'warn' : ''));
  if (primary) heading.append(item('span', 'sharing-count', online + ' / ' + members.length + ' 台副机在线'));
  const info = item('div', 'sharing-info', !state ? '请先更新电脑端 MORAI。'
    : !state.available ? '请在参与共享的电脑上启用同一账号的公网中继个人密钥。'
    : primary ? '本机指纹 ' + state.fingerprint : following ? '跟随 ' + state.source + ' · ' + state.fingerprint
      : '本机可设为主力机，也可以跟随其他电脑。主副机角色与多电脑更新相互独立。');
  info.id = 'primary-info';
  root.replaceChildren(heading, info);
  let peer = state;
  if (primary) {
    if (!members.length) return root.append(item('div', 'sharing-empty', '尚无副机加入。请先邀请其他电脑。'));
    peer = members.find(m => m.id === root.dataset.selected) || members[0];
    root.dataset.selected = peer.id;
    const devices = item('div', 'sharing-devices');
    devices.setAttribute('role', 'group');
    devices.setAttribute('aria-label', '选择副机查看共享详情');
    for (const m of members) {
      const button = item('button', 'sharing-device');
      button.type = 'button';
      button.dataset.device = m.id;
      button.setAttribute('aria-pressed', String(m === peer));
      const note = m.blocked?.length ? '需授权' : m.legacy ? '未确认' :
        (m.confirmed?.length ?? 0) + '/' + m.scopes.length + ' 项已确认';
      button.append(item('strong', '', m.name), badge(m.online ? '在线' : '离线', m.online ? 'ok' : ''),
        item('small', '', m.online ? note : contact(m)));
      button.onclick = () => {
        root.dataset.selected = m.id;
        renderPrimaryOverview(root, state, revoke);
      };
      devices.append(button);
    }
    root.append(devices);
    if (focus) [...devices.children].find(btn => btn.dataset.device === focus)?.focus({ preventScroll: true });
  } else if (!following) return;
  const caption = item('div', 'sharing-caption sharing-subhead');
  caption.append(item('strong', '', primary ? peer.name + ' · 共享详情' : '共享详情'),
    item('span', 'sharing-time', contact(peer)));
  root.append(caption);
  const warning = !peer.online ? peer.message || '连接已断开。共享暂停，语音和朗读可按本机能力回退。'
    : peer.blocked?.length ? '主力机新增了云端处理用途。请重新邀请并确认标记的项目。'
    : peer.legacy ? '副机版本较旧，尚不能确认接收情况。' : peer.message || '';
  if (warning) root.append(item('div', 'sharing-warning', warning));
  // Avoid showing today's host settings as the offline computer's last confirmed state.
  root.append(serviceRows(peer, peer.online ? state.settings : null));
  root.append(item('div', 'sharing-info', '约每 20 秒核对一次。调用结果来自本次连接中的实际请求，仅采用副机支持的模型选项。'));
  if (primary && revoke) {
    const footer = item('div', 'sharing-caption sharing-footer');
    const button = item('button', 'action-button', '撤销授权');
    button.type = 'button';
    button.onclick = () => revoke(peer);
    footer.append(item('span', '', peer.name + ' · ' + peer.fingerprint), button);
    root.append(footer);
  }
}
