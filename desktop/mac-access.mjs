import { createSocket } from 'node:dgram';
import { homedir, networkInterfaces } from 'node:os';

export function macSettingsUrl(section, version) {
  const pane = section === 'network' ? 'Privacy_LocalNetwork' :
    section === 'disk' ? 'Privacy_AllFiles' :
    section === 'files' ? 'Privacy_FilesAndFolders' : '';
  if (!pane) throw new Error('未知的系统设置项。');
  const settings = Number.parseInt(version, 10) < 13 ? 'com.apple.preference.security' :
    'com.apple.settings.PrivacySecurity.extension';
  return 'x-apple.systempreferences:' + settings + '?' + pane;
}

// Let macOS infer user intent from one Open panel. Reading the directories
// to verify the selection can itself trigger separate consent sheets.
export function createMacFolderPicker(showOpenDialog) {
  let current;
  async function choose() {
    const { canceled, filePaths } = await showOpenDialog({
      defaultPath: homedir(),
      properties: ['openDirectory', 'multiSelections'],
      message: '选择允许 MORAI 访问的文件夹。按住 ⌘ 可多选桌面、文稿和下载等位置。',
      buttonLabel: '选择文件夹'
    });
    return canceled ? 0 : filePaths.length;
  }
  return () => current ??= choose().finally(() => { current = undefined; });
}

// Apple TN3179: connecting an unconnected UDP socket prompts without sending a packet.
// Skip loopback, VPNs and virtual adapters. Prefer an on-link address on Ethernet/Wi-Fi.
export function lanTarget(interfaces) {
  let ipv6;
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!/^en\d+$/.test(name)) continue;
    for (const entry of entries ?? []) {
      if (entry.internal) continue;
      if (entry.family === 'IPv6' && /^fe80:/i.test(entry.address)) {
        ipv6 ??= { type: 'udp6', address: (entry.address === 'fe80::1' ? 'fe80::2' : 'fe80::1') + '%' + name };
      }
      if (entry.family !== 'IPv4' || !entry.netmask) continue;
      const octets = entry.address.split('.').map(Number);
      const mask = Number(entry.netmask.split('.').at(-1));
      if (mask > 252) continue;
      const first = (octets[3] & mask) + 1;
      octets[3] = first === octets[3] ? first + 1 : first;
      return { type: 'udp4', address: octets.join('.') };
    }
  }
  return ipv6;
}

export function probeNetwork(target, socketFactory = createSocket) {
  if (!target) return Promise.resolve('offline');
  return new Promise(resolve => {
    let socket;
    const timer = setTimeout(() => finish('unavailable'), 3000);
    function finish(status) {
      clearTimeout(timer);
      try { socket?.close(); } catch { /* Socket was never bound. */ }
      resolve(status);
    }
    const failed = error => finish(['EPERM', 'EACCES'].includes(error.code) ? 'denied' : 'unavailable');
    try {
      socket = socketFactory(target.type);
      socket.once('error', failed);
      socket.connect(9, target.address, error => error ? failed(error) : finish('available'));
    } catch (error) {
      failed(error);
    }
  });
}

export async function checkMacNetwork(interfaces = networkInterfaces, probe = probeNetwork) {
  try { return await probe(lanTarget(interfaces())); }
  catch { return 'unavailable'; }
}
