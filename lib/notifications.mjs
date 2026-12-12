import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const WEBHOOK_TYPES = ['feishu', 'wecom', 'dingtalk', 'custom'];

export const DEFAULT_NOTIFICATION_CONFIG = {
  enabled: false,
  onComplete: true,
  onApproval: true,
  onError: true,
  webhookType: 'feishu',
  webhookUrl: '',
  secret: ''
};

function maskUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  try {
    const u = new URL(value);
    const tail = u.pathname.length > 10 ? '…' + u.pathname.slice(-6) : u.pathname;
    return `${u.origin}${tail}`;
  } catch {
    return value.length > 16 ? value.slice(0, 10) + '…' + value.slice(-4) : '••••';
  }
}

export function normalizeNotificationConfig(input, previous = DEFAULT_NOTIFICATION_CONFIG) {
  const prev = { ...DEFAULT_NOTIFICATION_CONFIG, ...(previous || {}) };
  const raw = input && typeof input === 'object' ? input : {};
  const webhookType = WEBHOOK_TYPES.includes(raw.webhookType) ? raw.webhookType : prev.webhookType;

  let webhookUrl = prev.webhookUrl;
  if (typeof raw.webhookUrl === 'string') {
    const trimmed = raw.webhookUrl.trim();
    if (trimmed === '__CLEAR__') webhookUrl = '';
    else if (trimmed && trimmed !== '__KEEP__') {
      if (!/^https?:\/\//i.test(trimmed)) {
        throw Object.assign(new Error('Webhook 地址必须以 http:// 或 https:// 开头。'), { status: 400 });
      }
      webhookUrl = trimmed;
    }
  }

  let secret = prev.secret;
  if (typeof raw.secret === 'string') {
    const trimmed = raw.secret.trim();
    if (trimmed === '__CLEAR__') secret = '';
    else if (trimmed && trimmed !== '__KEEP__') secret = trimmed;
  }

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : prev.enabled,
    onComplete: typeof raw.onComplete === 'boolean' ? raw.onComplete : prev.onComplete,
    onApproval: typeof raw.onApproval === 'boolean' ? raw.onApproval : prev.onApproval,
    onError: typeof raw.onError === 'boolean' ? raw.onError : prev.onError,
    webhookType,
    webhookUrl,
    secret
  };
}

export function loadNotificationConfig(filePath) {
  if (!filePath || !existsSync(filePath)) return { ...DEFAULT_NOTIFICATION_CONFIG };
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return normalizeNotificationConfig(parsed, DEFAULT_NOTIFICATION_CONFIG);
  } catch {
    return { ...DEFAULT_NOTIFICATION_CONFIG };
  }
}

export function writeNotificationConfig(filePath, config) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

export function publicNotificationConfig(config) {
  const cfg = { ...DEFAULT_NOTIFICATION_CONFIG, ...(config || {}) };
  return {
    enabled: Boolean(cfg.enabled),
    onComplete: Boolean(cfg.onComplete),
    onApproval: Boolean(cfg.onApproval),
    onError: Boolean(cfg.onError),
    webhookType: cfg.webhookType,
    hasWebhookUrl: Boolean(cfg.webhookUrl),
    webhookPreview: maskUrl(cfg.webhookUrl),
    hasSecret: Boolean(cfg.secret)
  };
}

function buildWebhookRequest(config, { event = 'complete', agentLabel = 'MORAI', threadTitle = '', detail = '' }) {
  const titles = {
    complete: '任务已完成',
    approval: '等待你的审批或确认',
    error: '任务执行出错',
    test: '通知通道测试'
  };
  const heading = `[MORAI · ${agentLabel}] ${titles[event] || '状态更新'}`;
  const lines = [
    heading,
    threadTitle ? `会话：${threadTitle}` : '',
    detail ? `详情：${detail.slice(0, 300)}` : ''
  ].filter(Boolean);
  const plainText = lines.join('\n');
  const mdText = [
    `### ${heading}`,
    threadTitle ? `- **会话**：${threadTitle}` : '',
    detail ? `- **详情**：${detail.slice(0, 300)}` : ''
  ].filter(Boolean).join('\n');

  let url = config.webhookUrl;
  let body;

  if (config.webhookType === 'feishu') {
    body = { msg_type: 'text', content: { text: plainText } };
    if (config.secret) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const sign = createHmac('sha256', `${timestamp}\n${config.secret}`).digest('base64');
      body.timestamp = timestamp;
      body.sign = sign;
    }
  } else if (config.webhookType === 'wecom') {
    body = { msgtype: 'markdown', markdown: { content: mdText } };
  } else if (config.webhookType === 'dingtalk') {
    body = { msgtype: 'markdown', markdown: { title: heading, text: mdText } };
    if (config.secret) {
      const timestamp = String(Date.now());
      const sign = encodeURIComponent(
        createHmac('sha256', config.secret).update(`${timestamp}\n${config.secret}`).digest('base64')
      );
      const sep = url.includes('?') ? '&' : '?';
      url = `${url}${sep}timestamp=${timestamp}&sign=${sign}`;
    }
  } else {
    body = {
      event,
      title: heading,
      text: plainText,
      agent: agentLabel,
      threadTitle,
      detail,
      timestamp: new Date().toISOString()
    };
  }
  return { url, body };
}

export async function sendWebhookNotification(config, payload, { fetchImpl = fetch } = {}) {
  if (!config?.webhookUrl) {
    throw Object.assign(new Error('尚未配置 Webhook 地址。'), { status: 400 });
  }
  const { url, body } = buildWebhookRequest(config, payload);
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout?.(10_000)
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    throw Object.assign(new Error(`Webhook 返回 HTTP ${res.status}${text ? '：' + text.slice(0, 120) : ''}`), { status: 502 });
  }
  if (config.webhookType === 'feishu') {
    let result;
    try { result = JSON.parse(text); } catch { result = null; }
    const code = result?.code ?? result?.StatusCode;
    if (code !== 0 && code !== '0') {
      const label = /^\d+$/.test(String(code)) ? `（错误码 ${code}）` : '';
      throw Object.assign(new Error(`飞书机器人未确认送达${label}。`), { status: 502 });
    }
  }
  return { ok: true, status: res.status };
}

export function createNotificationDispatcher(getConfig) {
  const recent = new Map();
  return async function notify({ dedupKey, event, agentLabel, threadTitle, detail }) {
    const config = getConfig();
    if (!config?.enabled || !config.webhookUrl) return { sent: false };
    if (event === 'complete' && !config.onComplete) return { sent: false };
    if (event === 'approval' && !config.onApproval) return { sent: false };
    if (event === 'error' && !config.onError) return { sent: false };

    const now = Date.now();
    for (const [k, ts] of recent) {
      if (now - ts > 60_000) recent.delete(k);
    }
    const key = dedupKey || `${event}:${agentLabel}:${threadTitle}`;
    if (recent.has(key) && now - recent.get(key) < 8_000) return { sent: false, deduped: true };
    recent.set(key, now);

    try {
      await sendWebhookNotification(config, { event, agentLabel, threadTitle, detail });
      return { sent: true };
    } catch {
      return { sent: false };
    }
  };
}
