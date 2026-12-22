import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { validateEngines } from '../lib/engine-selection.mjs';
import { validCloseAction } from './close-action.mjs';
import { voicePreferences } from './voice-input.mjs';

const launchers = {
  cdp: 'start-cdp.mjs',
  'cdp-guard': 'start-cdp-guard.mjs',
  shared: 'start-shared.mjs'
};

async function entry(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function legacyPreference(path) {
  const info = await entry(path);
  if (!info?.isFile() || info.size > 65536) return;
  const data = await readFile(path, 'utf8');
  try { return JSON.parse(data); } catch {}
}

// Older builds resolved userData before setting Electron's display name.
// Import only validated preferences on the first launch in the default profile.
export async function migrateLauncherPreferences(appData, userData) {
  if (resolve(userData) !== resolve(appData, 'MORAI')) return false;
  const current = await entry(userData);
  const target = join(userData, 'launcher.json');
  if ((current && !current.isDirectory()) || await entry(target)) return false;
  const old = join(appData, 'morai-desktop-probe');
  if (!(await entry(old))?.isDirectory()) return false;
  const settings = await legacyPreference(join(old, 'launcher.json'));
  if (!settings || !Object.hasOwn(launchers, settings.mode)) return false;
  let engines;
  try { engines = validateEngines(settings.engines ?? []); } catch { return false; }
  const prefs = { mode: settings.mode, closeAction: validCloseAction(settings.closeAction), engines };
  await mkdir(userData, { recursive: true });
  const create = (file, data) => writeFile(file, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  try { await create(target, prefs); }
  catch (error) { if (error.code === 'EEXIST') return false; throw error; }
  const voicePath = join(userData, 'voice-input.json');
  if (!(await entry(voicePath))) {
    const oldVoice = await legacyPreference(join(old, 'voice-input.json'));
    let voice;
    try { voice = voicePreferences(oldVoice); } catch {}
    if (voice) await create(voicePath, voice);
  }
  return true;
}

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
