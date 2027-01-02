import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { moraiVersion } from './version.mjs';

const approvalPolicies = ['on-request', 'untrusted', 'on-failure', 'never'];
const permissionProfiles = { ':read-only': 'read-only', ':workspace': 'workspace-write', ':danger-full-access': 'danger-full-access' };

function readCatalog(binary, home, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['app-server', '--listen', 'stdio://'], {
      cwd, windowsHide: true, env: { ...process.env, CODEX_HOME: home }, stdio: ['pipe', 'pipe', 'ignore']
    });
    const lines = createInterface({ input: child.stdout });
    const models = [];
    let requirements;
    let profiles;
    let modelPage = 1;
    let modelsDone = false;
    let requirementsDone = false;
    let settled = false;
    const timer = setTimeout(() => finish(new Error('读取 Codex 可用设置超时')), 12_000);
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      if (child.exitCode === null) child.kill();
      if (error) reject(error);
      else resolve(availableSettings(models, requirements, profiles));
    }
    function call(id, method, params) {
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    }
    child.once('error', error => finish(error));
    child.once('exit', () => finish(new Error('Codex 设置服务已退出')));
    child.stdin.on('error', error => finish(error));
    lines.on('line', line => {
      try {
        const response = JSON.parse(line);
        if (response.id === 0) {
          if (response.error) throw new Error(response.error.message);
          child.stdin.write('{"method":"initialized"}\n');
          call(modelPage, 'model/list', { includeHidden: false, limit: 100 });
          call(-1, 'configRequirements/read', {});
          call(-2, 'permissionProfile/list', { cwd });
        } else if (response.id === modelPage) {
          if (response.error) throw new Error(response.error.message);
          models.push(...response.result.data);
          const cursor = response.result.nextCursor;
          if (cursor) call(++modelPage, 'model/list', { includeHidden: false, limit: 100, cursor });
          else modelsDone = true;
        } else if (response.id === -1) {
          if (response.error) throw new Error(response.error.message);
          requirements = response.result;
          requirementsDone = true;
        } else if (response.id === -2) {
          // Older App Servers may not expose permission profiles.
          profiles = response.result?.data ?? [];
        }
        if (modelsDone && requirementsDone && profiles) finish();
      } catch (error) {
        finish(error);
      }
    });
    call(0, 'initialize', {
      clientInfo: { name: 'morai', title: 'MORAI', version: moraiVersion },
      capabilities: { experimentalApi: true }
    });
  });
}

export function availableSettings(models, config, profiles = []) {
  const features = config?.requirements?.featureRequirements;
  const policies = config?.requirements?.allowedApprovalPolicies;
  const sandboxModes = config?.requirements?.allowedSandboxModes;
  const allowedPolicies = Array.isArray(policies) ? approvalPolicies.filter(policy => policies.includes(policy)) : approvalPolicies;
  return {
    approvalPolicies: allowedPolicies,
    permissionProfiles: Object.entries(permissionProfiles)
      .filter(([id, mode]) => profiles.some(profile => profile.id === id && profile.allowed === true) &&
        (!Array.isArray(sandboxModes) || sandboxModes.includes(mode)) &&
        (id !== ':danger-full-access' || allowedPolicies.includes('never')))
      .map(([id]) => id),
    models: models.filter(model => !model.hidden).map(model => {
      const speeds = [{ id: 'default', name: '标准' }];
      for (const tier of model.serviceTiers ?? []) {
        if (!tier.id || tier.id === 'default') continue;
        const fast = /^(priority|fast)$/i.test(tier.id) || /^fast$/i.test(tier.name);
        const ultra = /^ultrafast$/i.test(tier.id) || /^ultrafast$/i.test(tier.name);
        if (fast && features?.fast_mode === false) continue;
        if (ultra && (features?.ultrafast_mode === false || !config?.supportsIndependentSpeedModes && features?.fast_mode === false)) continue;
        speeds.push({ id: tier.id, name: fast ? '快速' : ultra ? '极速' : tier.name || tier.id, description: tier.description });
      }
      return {
        id: model.model || model.id, name: model.displayName || model.model || model.id,
        defaultEffort: model.defaultReasoningEffort,
        efforts: (model.supportedReasoningEfforts ?? []).map(option => option.reasoningEffort),
        speeds
      };
    }).filter(model => model.id)
  };
}

export function createSettingsCatalog(binary, home) {
  let cached;
  return async cwd => {
    const directory = cwd && existsSync(cwd) ? cwd : process.cwd();
    if (cached?.cwd === directory && cached.until > Date.now()) return cached.promise;
    const promise = readCatalog(typeof binary === 'function' ? binary() : binary, home, directory);
    cached = { cwd: directory, until: Date.now() + 60_000, promise };
    try {
      return await promise;
    } catch (error) {
      if (cached?.promise === promise) cached = undefined;
      throw error;
    }
  };
}

// The desktop picker verifies every choice against the open window. Don't
// block that picker on a cold app-server or an unrelated permission request.
// Only supply model metadata here, never cached permissions or approval rules.
export async function desktopModelCatalog(readSettings, home, cwd, timeout = 1500) {
  let timer;
  try {
    const catalog = await Promise.race([
      readSettings(cwd),
      new Promise(resolve => { timer = setTimeout(resolve, timeout); })
    ]);
    if (catalog?.models?.length) return { models: catalog.models };
  } catch {
    // Desktop can still be running when its separate CLI is unavailable.
  } finally {
    clearTimeout(timer);
  }
  try {
    const cache = JSON.parse(await readFile(join(home, 'models_cache.json'), 'utf8'));
    const entries = cache.models.filter(m => m?.visibility === 'list' && typeof m.slug === 'string').map(m => ({
      model: m.slug, displayName: m.display_name, defaultReasoningEffort: m.default_reasoning_level,
      supportedReasoningEfforts: (m.supported_reasoning_levels ?? []).map(level => ({ reasoningEffort: level.effort })),
      serviceTiers: m.service_tiers
    }));
    return { models: availableSettings(entries).models, fallback: true };
  } catch {
    return { models: [], fallback: true };
  }
}

export function validateThreadSettings(request, current, catalog) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('无效的会话设置');
  const allowed = ['model', 'effort', 'serviceTier', 'approvalPolicy', 'permissions'];
  if (Object.entries(request).some(([key, value]) => !allowed.includes(key) || typeof value !== 'string')) {
    throw new Error('不支持的会话设置');
  }
  const update = {};
  if (Object.hasOwn(request, 'approvalPolicy')) {
    if (!catalog.approvalPolicies.includes(request.approvalPolicy)) throw new Error('此 Codex 工作区不支持该审批策略');
    update.approvalPolicy = request.approvalPolicy;
  }
  if (Object.hasOwn(request, 'permissions')) {
    if (!catalog.permissionProfiles?.includes(request.permissions)) throw new Error('此 Codex 工作区不支持该权限配置');
    update.permissions = request.permissions;
    if (update.permissions === ':danger-full-access') {
      if (update.approvalPolicy && update.approvalPolicy !== 'never') throw new Error('完全访问需要使用不弹审批策略');
      update.approvalPolicy = 'never';
    }
  }
  if (['model', 'effort', 'serviceTier'].some(key => Object.hasOwn(request, key))) {
    const model = catalog.models.find(option => option.id === (request.model ?? current.model));
    if (!model) throw new Error('当前账号未提供此模型');
    if (Object.hasOwn(request, 'model')) update.model = model.id;
    if (Object.hasOwn(request, 'effort')) {
      if (!model.efforts.includes(request.effort)) throw new Error('此模型不支持该推理强度');
      update.effort = request.effort;
    } else if (model.id !== current.model && !model.efforts.includes(current.effort) && model.defaultEffort) {
      update.effort = model.defaultEffort;
    }
    if (Object.hasOwn(request, 'serviceTier')) {
      if (!model.speeds.some(choice => choice.id === request.serviceTier)) throw new Error('此模型不支持该速度');
      update.serviceTier = request.serviceTier;
    } else if (model.id !== current.model && !model.speeds.some(choice => choice.id === current.serviceTier)) {
      update.serviceTier = 'default';
    }
  }
  if (!Object.keys(update).length) throw new Error('没有要更新的设置');
  return update;
}
