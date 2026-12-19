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
      id: 'cdp-guard', label: 'CDP 守护（推荐）', description: '只接入已选引擎，服务异常退出后自动重启',
      detail: '保留 CDP 模式的桌面同步能力。服务异常退出、源码或依赖更新后会自动重启 MORAI，适合需要长期保持手机连接的电脑。',
      drawback: '使用桌面同步的引擎需要启用 CDP，首次连接可能需要重启对应应用。'
    },
    {
      id: 'cdp', label: 'CDP 模式', description: '接入已选引擎，手动管理服务',
      detail: '通过本机连接同步已选的桌面应用，可用功能取决于各引擎的适配情况。适合临时连接或需要自行控制服务重启的场景。',
      drawback: 'MORAI 异常退出或文件更新后需要手动重启。'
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
