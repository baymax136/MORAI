import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Only add releases exercised with the official CLI and the local model fixture.
// A new tested release must never change the protocol used by older clients.
export const testedKimiVersions = Object.freeze(['2.10.2', '2.11.1']);
export const testedKimiVersion = testedKimiVersions.at(-1);
export const kapPutSince = '2.10.2';

export function kimiVersion(value) {
  if (typeof value !== 'string' || value.length > 64) return '';
  return /^v?(\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][a-z0-9.+-]+)?)$/i.exec(value)?.[1] || '';
}

// Reading the npm manifest doesn't start a CLI or touch an account. Native
// binaries supply their own version during KAP/ACP initialization.
export function installedKimiVersion(spec) {
  const entry = spec?.argsPrefix?.[0] || spec?.command;
  if (!entry) return '';
  try {
    const file = join(dirname(realpathSync(entry)), '..', 'package.json');
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    return pkg.name === '@moonshot-ai/kimi-code' ? kimiVersion(pkg.version) : '';
  } catch { return ''; }
}

export function compareKimiVersion(version, reference = testedKimiVersion) {
  const actual = kimiVersion(version);
  if (!actual) return;
  const target = reference.split('.');
  for (const [i, n] of actual.split('.').slice(0, 3).entries()) {
    const delta = parseInt(n, 10) - Number(target[i]);
    if (delta) return Math.sign(delta);
  }
  return actual.includes('-') ? -1 : 0;
}

export function kimiCompatibility(version, issue, { installed, source } = {}) {
  version = kimiVersion(version);
  installed = kimiVersion(installed);
  const stale = version && installed && ['cli', 'acp'].includes(source) && compareKimiVersion(version, installed) < 0;
  const old = compareKimiVersion(version, testedKimiVersions[0]) < 0;
  if (!issue && !stale && (!old || source === 'desktop')) return;
  const current = version ? 'Kimi Code ' + version : 'Kimi Code';
  const advice = source === 'desktop' ? '当前使用桌面内置服务，请在空闲后检查 Kimi 桌面版更新。'
    : stale ? '已安装 CLI ' + installed + '。请在任务和队列结束后重新连接该账号的服务。'
    : old ? '请在任务和队列结束后升级至 ' + testedKimiVersion + '。'
    : '请在空闲后重新连接 Kimi Code 并检查版本。';
  let summary = stale ? '当前服务 ' + version + '，已安装 CLI ' + installed
    : current + ' 早于已验证版本 ' + testedKimiVersions[0];
  let detail = advice;
  if (issue === 'protocol') {
    summary = current + ' 缺少兼容的 KAP 接口';
    detail = '运行中追加的消息将排队。' + advice;
  } else if (issue === 'steer') {
    summary = current + ' 当前连接不支持引导';
    detail = '运行中追加的消息将排队。' + advice;
  } else if (issue === 'interactions') {
    summary = current + ' 缺少审批与提问接口';
    detail = '请在 Kimi Code 中处理待办。' + advice;
  }
  return { version, testedVersion: testedKimiVersion, issue, summary, detail };
}
