import { createSocket } from 'node:dgram';
import { execFile } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const folders = ['desktop', 'documents', 'downloads'];
const execute = promisify(execFile);
const folderProbe = fileURLToPath(new URL('./mac-folder-probe.mjs', import.meta.url));

export function macSettingsUrl(section) {
  const pane = section === 'network' ? 'Privacy_LocalNetwork' :
    section === 'files' ? 'Privacy_FilesAndFolders' : '';
  if (!pane) throw new Error('未知的系统设置项。');
  return 'x-apple.systempreferences:com.apple.preference.security?' + pane;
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

// macOS can hold opendir() until the user answers. Keep that system call out
// of Electron's thread pool so a pending consent sheet cannot block app.quit().
async function probeFolder(path, signal) {
  const {stdout} = await execute(process.execPath, [folderProbe, path], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    signal, killSignal: 'SIGKILL', maxBuffer: 4096
  });
  const result = stdout.trim();
  return ['available', 'denied', 'missing'].includes(result) ? result : 'unavailable';
}

export function createMacAccessCheck(getPath, { folder = probeFolder, interfaces = networkInterfaces, probe = probeNetwork, signal } = {}) {
  let current;
  async function network(progress) {
    progress('network');
    try { return await probe(lanTarget(interfaces())); }
    catch { return 'unavailable'; }
  }
  async function check(progress) {
    // The first UDP connect may fail while macOS is still asking for consent.
    const status = { network: await network(progress) };
    // Ask one at a time. Denying a folder must not skip the remaining prompts.
    for (const id of folders) {
      if (signal?.aborted) return;
      progress(id);
      try { status[id] = await folder(getPath(id), signal); }
      catch { status[id] = 'unavailable'; }
    }
    if (signal?.aborted) return;
    if (status.network === 'unavailable' || status.network === 'denied') {
      status.network = await network(progress);
    }
    return status;
  }
  return (progress = () => {}) => current ??= check(progress).finally(() => { current = undefined; });
}
