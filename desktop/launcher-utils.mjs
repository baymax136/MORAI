const launchers = {
  cdp: 'start-cdp.mjs',
  'cdp-guard': 'start-cdp-guard.mjs',
  shared: 'start-shared.mjs'
};

export function defaultLauncherMode() {
  return 'cdp-guard';
}

export function launcherModes(platform = process.platform) {
  if (!['win32', 'darwin'].includes(platform)) return [];
  return [
    {
      id: 'cdp-guard', label: 'CDP 守护（推荐）', description: '默认推荐 · 完整功能与自动守护',
      detail: '具备 CDP 的全部桌面同步能力，并在服务异常退出后自动拉起，源码或依赖更新后自动重启，适合日常和长期运行。',
      drawback: '需要桌面以 CDP 方式启动；首次开启或桌面未启用 CDP 时需要重启 Codex。'
    },
    {
      id: 'cdp', label: 'CDP 模式', description: '直接连接桌面 Codex',
      detail: '通过本机 CDP 调试连接直接同步 Codex 桌面，会话、审批、模型和远程画面能力完整。',
      drawback: '没有进程守护；MORAI 异常退出或文件更新后需要手动重启。'
    },
    {
      id: 'shared', label: '共享模式', description: '桌面与手机共享 App Server',
      detail: '由 MORAI 启动一个本机 App Server，让 Codex 桌面和手机连接同一个服务，减少独立写入进程造成的会话占用。',
      drawback: '启动前必须完全退出 Codex，切换成本较高；共享服务异常会同时影响桌面和手机。'
    }
  ];
}

export function launcherScript(mode, platform = process.platform) {
  if (!launcherModes(platform).some(item => item.id === mode)) throw new Error('当前系统不支持这个运行模式。');
  return launchers[mode];
}

export function parseLauncherLine(line) {
  if (line.startsWith('管理页面 http')) return { managementUrl: line.slice(5).trim() };
  if (line.startsWith('手机配对链接 http')) return { pairingUrl: line.slice(7).trim() };
  if (line.startsWith('长效配对码 ')) {
    const value = line.slice(6).trim();
    if (!value.includes('不可用')) return { pairingCode: value.split(/[（\s]/)[0] };
  }
}
