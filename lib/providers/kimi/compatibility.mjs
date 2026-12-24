import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

// A tested release, not a minimum version. Capabilities come from the live connection.
export const testedKimiVersion = '2.10.2';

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

export function kimiCompatibility(version, issue) {
  version = kimiVersion(version);
  if (!issue && (!version || version === testedKimiVersion)) return;
  const current = version ? 'Kimi Code ' + version : 'Kimi Code';
  const tested = 'MORAI 已验证版本为 ' + testedKimiVersion + '。';
  const mismatch = version && version !== testedKimiVersion;
  const delta = compareKimiVersion(version);
  const advice = delta < 0 ? '请在任务和队列结束后升级至 ' + testedKimiVersion + '。'
    : mismatch ? tested + '如遇问题，请检查版本兼容性。' : '请在空闲后重新连接 Kimi Code 并检查版本。';
  let summary = current + ' 与已验证版本 ' + testedKimiVersion + ' 不同';
  let detail = delta < 0 ? advice : '当前功能按实际接口启用，无需仅因版本不同而降级。';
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
