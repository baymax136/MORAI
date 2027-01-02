import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { validateEngines } from '../lib/engine-selection.mjs';
import { checkWebPort, webPort } from '../lib/listen-addresses.mjs';
import { readRecord, writeRecord } from './update-storage.mjs';
import { validCloseAction } from './close-action.mjs';
import { voicePreferences } from './voice-input.mjs';

const launchers = {
  cdp: 'start-cdp.mjs',
  'cdp-guard': 'start-cdp-guard.mjs',
  shared: 'start-shared.mjs'
};

// Restored only from the local management page, never through shared preferences.
export function listenerSettings(value) {
  if (typeof value?.localOnly !== 'boolean' || typeof value.port !== 'string') {
    throw Error('本机监听设置无效。');
  }
  const port = value.port.trim();
  return { localOnly: value.localOnly, port: port ? String(webPort(port)) : '' };
}

export function loadListener(directory, env = process.env) {
  return listenerSettings(readRecord(join(directory, 'web-listener.json'), {
    localOnly: env.MORAI_LOCAL_ONLY === '1', port: env.MORAI_PORT || ''
  }));
}

export async function saveListener(directory, value, managementUrl) {
  const next = listenerSettings(value);
  const current = managementUrl && new URL(managementUrl);
  if (next.port && (!current || next.port !== (current.port || '80'))) {
    await checkWebPort(Number(next.port));
    if (!next.localOnly && current && current.hostname !== '127.0.0.1') {
      await checkWebPort(Number(next.port), current.hostname.replace(/^\[|\]$/g, ''));
    }
  }
  writeRecord(join(directory, 'web-listener.json'), next);
  return next;
}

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
      id: 'cdp-guard', label: '守护模式（推荐）', description: '自动恢复 MORAI 主进程和后台，支持客户端守护',
      detail: '通过 CDP 同步桌面会话。MORAI 意外退出或持续无响应时自动恢复。在手机或网页的「进程管理」里可为各应用开启卡死重启。',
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
