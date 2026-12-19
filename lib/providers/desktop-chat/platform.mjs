import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const desktopChatLabels = { doubao: '豆包', workbuddy: 'WorkBuddy' };

export function desktopChatInstall(id, { platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (!Object.hasOwn(desktopChatLabels, id)) return;
  const override = env['MORAI_' + id.toUpperCase() + '_BIN'];
  const candidates = [];
  if (override) candidates.push(resolve(override));
  else if (platform === 'win32') {
    const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    const folders = [local, join(local, 'Programs'), env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean);
    for (const folder of folders) {
      if (id === 'doubao') {
        candidates.push(join(folder, 'Doubao', 'Application', 'app', 'Doubao.exe'),
          join(folder, 'Doubao', 'Application', 'Doubao.exe'), join(folder, 'Doubao', 'Doubao.exe'));
      } else {
        const root = join(folder, 'WorkBuddy');
        // The Windows update launcher lives above the versioned Electron executable.
        try {
          const version = readFileSync(join(root, 'activation.record'), 'utf8').split(/\r?\n/).find(l => /^\d+(\.\d+){2,3}$/.test(l));
          if (version) candidates.push(join(root, 'versions', version, 'WorkBuddy-app.exe'));
        } catch { /* single-version install */ }
        candidates.push(join(root, 'WorkBuddy-app.exe'), join(root, 'WorkBuddy.exe'));
      }
    }
  } else if (platform === 'darwin') {
    for (const folder of ['/Applications', join(home, 'Applications')]) {
      for (const bundle of id === 'doubao' ? ['Doubao', '豆包'] : ['WorkBuddy']) {
        // WorkBuddy for macOS 5.13 ships the stock executable name inside its own bundle.
        for (const name of id === 'doubao' ? ['Doubao', '豆包'] : ['WorkBuddy', 'WorkBuddy-app', 'Electron']) {
          candidates.push(join(folder, bundle + '.app', 'Contents', 'MacOS', name));
        }
      }
    }
  }
  const desktopPath = candidates.find(p => existsSync(p));
  if (desktopPath) return { desktopPath, desktopDir: dirname(desktopPath), desktopName: basename(desktopPath) };
}

export function desktopChatPage(id, address) {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  if (id === 'doubao' && url.protocol === 'chrome:') {
    return url.hostname === 'doubao-chat' && /^\/chat(?:\/|$)/.test(url.pathname);
  }
  if (id === 'workbuddy') return url.protocol === 'file:' &&
    /\/resources\/app(?:\.asar)?\/renderer\/index\.html$/i.test(url.pathname) ||
    url.protocol === 'workbuddy:' && url.hostname === 'app';
  if (id === 'doubao') return url.protocol === 'https:' && ['www.doubao.com', 'doubao.com'].includes(url.hostname) &&
    /^(?:\/$|\/(?:chat|desktop|space|thread|app|assistant)(?:\/|$))/.test(url.pathname);
  return false;
}
