import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const CLIENT_DEFAULT_PERMISSION_MODES = Object.freeze({
  codex: Object.freeze([
    {
      id: 'manual',
      label: '始终询问',
      tone: 'safe',
      icon: 'hand',
      description: '仅自动读取，其余操作逐一向你确认'
    },
    {
      id: 'auto-review',
      label: '必要时询问',
      tone: 'warn',
      icon: 'shield-question',
      description: '自动完成常规修改和命令；高危操作、提问和计划仍会问你'
    },
    {
      id: 'full-access',
      label: '完全自动',
      tone: 'danger',
      icon: 'shield-alert',
      description: '所有操作和判断自动完成；只有计划模式下的计划仍会等你审阅'
    }
  ]),
  antigravity: Object.freeze([
    {
      id: 'request_review',
      label: '始终询问',
      tone: 'safe',
      icon: 'hand',
      description: '仅自动读取，其余修改与终端命令逐一向你确认'
    },
    {
      id: 'default',
      label: '默认权限',
      tone: 'safe',
      icon: 'hand',
      description: '按 Antigravity 默认安全策略执行，关键操作向你确认'
    },
    {
      id: 'auto',
      label: '必要时询问',
      tone: 'warn',
      icon: 'shield-question',
      description: '自动完成常规修改和命令；高危操作仍会向你确认'
    },
    {
      id: 'turbo',
      label: '完全自动 (Turbo)',
      tone: 'danger',
      icon: 'shield-alert',
      description: '自动放行文件修改与终端操作，减少人工确认中断'
    }
  ]),
  kimi: Object.freeze([
    {
      id: 'default',
      label: '始终询问',
      tone: 'safe',
      icon: 'hand',
      description: '仅自动读取，其余操作逐一向你确认'
    },
    {
      id: 'plan',
      label: '规划模式',
      tone: 'plan',
      icon: 'checklist',
      description: '只读分析并先制定方案，不直接修改文件或执行命令'
    },
    {
      id: 'auto',
      label: '必要时询问',
      tone: 'warn',
      icon: 'shield-question',
      description: '自动完成常规修改和命令；高危操作、提问和计划仍会问你'
    },
    {
      id: 'yolo',
      label: '完全自动 (YOLO)',
      tone: 'danger',
      icon: 'shield-alert',
      description: 'MORAI 会逐次自动同意 Kimi 的工具审批，包括执行高风险命令、删除文件和访问敏感文件。问题仍由你回答。'
    }
  ])
});

export const CLIENT_DEFAULT_EFFORTS = Object.freeze([
  { id: '', label: '跟随客户端默认' },
  { id: 'minimal', label: '极低' },
  { id: 'low', label: '低' },
  { id: 'medium', label: '中' },
  { id: 'high', label: '高' },
  { id: 'xhigh', label: '超高' },
  { id: 'max', label: '最高' },
  { id: 'ultra', label: 'Ultra' },
  { id: 'persistent', label: 'Persistent' }
]);

const validClients = Object.keys(CLIENT_DEFAULT_PERMISSION_MODES);
export const CLIENT_DEFAULT_KEYS = validClients.flatMap(client => [client, client + '-pool']);
const validEffortIds = new Set(CLIENT_DEFAULT_EFFORTS.map(entry => entry.id));

function emptyClientEntry(key) {
  return { permissionMode: '', model: '', effort: '',
    ...(key === 'codex-pool' ? { serviceTier: '', approvalPolicy: '', permissions: '' } : {}) };
}

export function defaultClientDefaults() {
  return {
    ...Object.fromEntries(CLIENT_DEFAULT_KEYS.map(key => [key, emptyClientEntry(key)])),
    revision: ''
  };
}

export function normalizeClientEntry(key, raw, current = emptyClientEntry(key)) {
  const client = key.replace(/-pool$/, '');
  const input = raw && typeof raw === 'object' ? raw : {};
  const allowedModes = new Set(['', ...CLIENT_DEFAULT_PERMISSION_MODES[client].map(m => m.id)]);
  if (input.permissionMode != null && typeof input.permissionMode !== 'string') throw new Error('不支持的权限模式。');
  const rawMode = Object.hasOwn(input, 'permissionMode') ? (input.permissionMode ?? '').trim() : current.permissionMode;
  if (!allowedModes.has(rawMode)) {
    throw new Error(`不支持的权限模式：${rawMode}`);
  }
  const rawModel = Object.hasOwn(input, 'model') ? String(input.model ?? '').trim() : current.model;
  if (rawModel.length > 160 || /\p{Cc}/u.test(rawModel)) {
    throw new Error('默认模型名称格式无效。');
  }
  const rawEffort = Object.hasOwn(input, 'effort') ? String(input.effort ?? '').trim().toLowerCase() : current.effort;
  if (!validEffortIds.has(rawEffort)) {
    throw new Error(`不支持的推理强度：${rawEffort}`);
  }
  const entry = { permissionMode: rawMode, model: rawModel, effort: rawEffort };
  if (key === 'codex-pool') {
    const choice = (field, allowed) => {
      const value = Object.hasOwn(input, field) ? input[field] : current[field] || '';
      if (value !== '' && !allowed.includes(value)) throw new Error('不支持的 Codex 聚合设置：' + field);
      return value;
    };
    entry.serviceTier = choice('serviceTier', ['default', 'priority', 'fast', 'ultrafast', 'flex']);
    entry.approvalPolicy = choice('approvalPolicy', ['on-request', 'untrusted', 'on-failure', 'never']);
    entry.permissions = choice('permissions', [':workspace', ':read-only', ':danger-full-access']);
    // The native pool exposes App Server policy/profile pairs instead of the desktop presets.
    if (Object.hasOwn(input, 'approvalPolicy') || Object.hasOwn(input, 'permissions')) {
      if (!Object.hasOwn(input, 'permissionMode') || entry.approvalPolicy || entry.permissions) entry.permissionMode = '';
    } else if (Object.hasOwn(input, 'permissionMode')) {
      entry.approvalPolicy = entry.permissions = '';
    }
    if (entry.permissions === ':danger-full-access') entry.approvalPolicy = 'never';
  }
  return entry;
}

// Resolve only at creation time. Empty pool fields inherit the ordinary account
// defaults, but an explicit policy/profile replaces the entire permission preset.
export function poolDefaults(client, getClientDefaults) {
  const base = getClientDefaults?.(client);
  const overrides = getClientDefaults?.(client + '-pool');
  const settings = {};
  for (const key of Object.keys(emptyClientEntry(client + '-pool'))) {
    const value = overrides?.[key] || base?.[key];
    if (value) settings[key] = value;
  }
  if (settings.approvalPolicy || settings.permissions) delete settings.permissionMode;
  return settings;
}

export function normalizeClientDefaults(input, current = defaultClientDefaults()) {
  const source = input && typeof input === 'object' ? input : {};
  const next = { revision: typeof source.revision === 'string' && source.revision ? source.revision : randomUUID() };
  for (const client of CLIENT_DEFAULT_KEYS) {
    next[client] = normalizeClientEntry(client, source[client], current[client]);
  }
  return next;
}

export function loadClientDefaults(path) {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    return normalizeClientDefaults(raw, defaultClientDefaults());
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('读取客户端默认设置失败，已使用默认值。', error.message);
    }
    return { ...defaultClientDefaults(), revision: randomUUID() };
  }
}

export function writeClientDefaults(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function publicClientDefaults(data, modelCatalogs = {}) {
  const current = data ?? defaultClientDefaults();
  return {
    revision: current.revision || '',
    clients: Object.fromEntries(CLIENT_DEFAULT_KEYS.map(key => {
      const client = key.replace(/-pool$/, '');
      return [key, {
        ...current[key],
        ...(key === 'codex-pool' ? codexPermissionModeToAppServer(current[key]?.permissionMode) : {}),
        permissionModes: CLIENT_DEFAULT_PERMISSION_MODES[client],
        models: modelCatalogs[key] ?? modelCatalogs[client] ?? []
      }];
    })),
    efforts: CLIENT_DEFAULT_EFFORTS
  };
}

export function codexPermissionModeToAppServer(permissionMode) {
  if (permissionMode === 'manual') return { approvalPolicy: 'untrusted' };
  if (permissionMode === 'auto-review') return { approvalPolicy: 'on-request' };
  if (permissionMode === 'full-access') return { approvalPolicy: 'never', permissions: ':danger-full-access' };
  return null;
}

// "auto" is a desktop picker choice, not an App Server model id.
export function codexModelDefaults(defaults) {
  if (!defaults) return {};
  const speed = defaults.serviceTier ? { serviceTier: defaults.serviceTier } : {};
  if (defaults.model === 'auto') return speed;
  return {
    ...speed,
    ...(defaults.model ? { model: defaults.model } : {}),
    ...(defaults.effort ? { effort: defaults.effort } : {})
  };
}

export function codexStartSettings(defaults) {
  const { model, effort, serviceTier } = codexModelDefaults(defaults);
  return {
    ...(model ? { model } : {}),
    ...(serviceTier ? { serviceTier: serviceTier === 'default' ? null : serviceTier } : {}),
    ...(effort ? { config: { model_reasoning_effort: effort } } : {})
  };
}

export async function applyCodexDesktopDefaults(desktop, id, defaults, getCatalog) {
  const { permissionMode, model, effort } = defaults;
  if (!permissionMode && !model && !effort) return;
  // Opening the deep link only launches the navigation. Wait for the new thread's own controls.
  const deadline = Date.now() + 6000;
  for (;;) {
    let view, timer;
    try {
      // A suspended renderer may never finish even the first snapshot.
      view = await Promise.race([
        desktop.snapshot(id),
        new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); })
      ]);
    } catch (error) {
      if (error.status !== 503 || error.cdpDisconnected) throw error;
    } finally { clearTimeout(timer); }
    if (Date.now() >= deadline) return '桌面尚未打开新会话，请核对默认设置。';
    if (view?.desktopPrompt) return '请先处理 Codex 弹窗，再核对新会话设置。';
    if (view?.active || view?.items?.some(item => item.kind === 'userMessage')) {
      return '会话已经开始，未再更改桌面设置。';
    }
    if (view?.canSend && (!(model || effort) || view.model)) break;
    await delay(150);
  }
  const issues = [];
  if (permissionMode) {
    try {
      await desktop.setPermissionMode(id, { permissionMode, confirmFullAccess: permissionMode === 'full-access' });
    } catch (error) { issues.push('未确认默认权限。' + error.message); }
  }
  if (model || effort) {
    try {
      const settings = model === 'auto' ? { model } : codexModelDefaults(defaults);
      const result = await desktop.setModelSettings(id, { ...settings, confirmUltra: effort === 'ultra' }, await getCatalog());
      if (result?.operation) issues.push('请处理 Codex 弹窗以确认默认推理强度。');
    } catch (error) { issues.push('未确认默认模型与推理强度。' + error.message); }
  }
  return issues.join('') || undefined;
}
