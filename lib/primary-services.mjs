import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeConfig } from './bridge-config.mjs';
import { createRelayClient } from './relay-client.mjs';
import { computeKeyFingerprint, parseUserRelayKeyId } from './tunnel-crypto.mjs';
import { CLIENT_DEFAULT_KEYS, normalizeClientEntry } from './client-defaults.mjs';
import { normalizeUiPreferences, TONE_KEYS } from './ui-preferences.mjs';

const prefix = 'MORAI-PRIMARY-1.';
const groups = ['speech', 'tts', 'translation', 'preferences', 'notifications', 'pets', 'mcp', 'mcpSync'];
const validPeer = value => typeof value === 'string' && /^[\w-]{87}$/.test(value);
const validId = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const validHost = value => typeof value === 'string' && /^[\w-]{8,64}$/.test(value);
const validMember = m => validId(m?.id) && /^service-[\w-]{87}$/.test(m.device) &&
  Array.isArray(m.cloud) && select(m.scopes).length > 0;
const operations = new Map([['transcribe', 'speech'], ['polish', 'speech'], ['stream', 'speech'],
  ['speak', 'tts'], ['translate', 'translation'], ['notify', 'notifications'],
  ['pet-list', 'pets'], ['pet-asset', 'pets'], ['pet-export', 'pets'],
  ['tones', 'preferences'],
  ['mcp-list', 'mcp'], ['mcp-call', 'mcp'], ['mcp-config', 'mcpSync']]);
const select = values => groups.filter(key => Array.isArray(values) && values.includes(key));
const label = value => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 60) : '';
const offline = '主力机暂时离线或连接中断，请检查主力机和中继连接。';
const denied = '主力机未授权、邀请已失效或共享已关闭，请重新邀请。';
const fail = (message, status = 409) => Object.assign(Error(message), { status });
const pick = (source, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(source || {}, k)).map(k => [k, source[k]]));

export const preferenceScope = key => key === 'show-pet' || key.startsWith('pet-') ? 'pets' : 'preferences';
export function sharedUi(ui, scope) {
  const { shared, buckets } = normalizeUiPreferences(ui);
  const filter = obj => pick(obj, Object.keys(obj).filter(key => preferenceScope(key) === scope && !TONE_KEYS.includes(key)));
  return { ui: filter(shared), buckets: { desktop: filter(buckets.desktop), mobile: filter(buckets.mobile) } };
}

// Keep credentials and permission grants out of profiles and receipts.
export function sharedPreferences(ui, defaults) {
  return {
    ...sharedUi(ui, 'preferences'),
    clients: Object.fromEntries(CLIENT_DEFAULT_KEYS.map(key => [key, pick(defaults?.[key], ['model', 'effort', 'serviceTier'])]))
  };
}

// A peer can't grant the local browser extra privileges via /api/machine.
function readProfile(value, scopes) {
  if (!value || typeof value !== 'object') throw fail(denied);
  const result = { blocked: select(value.blocked), summary: {}, descriptions: {}, cloud: value.cloud?.filter(id =>
    ['speech.audio', 'speech.text', 'speech.terms', 'tts', 'translation'].includes(id)) || [] };
  for (const key of scopes) {
    result.summary[key] = label(value.summary?.[key]);
    if (result.blocked.includes(key)) continue;
    result.descriptions[key] = label(value.descriptions?.[key]);
    const source = value[key];
    if (!source || typeof source !== 'object') throw fail(denied);
    const ui = { shared: source.ui, buckets: source.buckets };
    if (key === 'preferences') {
      result.preferences = sharedPreferences(ui, source.clients);
      if (source.tones) result.preferences.tones = label(source.tones);
    }
    if (key === 'pets') result.pets = { ...sharedUi(ui, 'pets'), revision: label(source.revision) };
    if (key === 'mcp' || key === 'mcpSync') result[key] = { revision: label(source.revision) };
    if (key === 'speech') {
      result.speech = pick(source, ['voice3', 'streamingTranscription', 'phoneStream', 'speechProvider',
        'cloudTranscriptionReady', 'localSpeechPolish', 'serverTranscription', 'speechPolish']);
      result.speech.voiceRoute = pick(source.voiceRoute, ['engine', 'system', 'platform', 'voice3', 'installed', 'gpu', 'gpuFallback']);
      result.speech.dictationFormat = pick(source.dictationFormat, ['autoClean', 'normalizeNumbers', 'autoPunctuation', 'autoFormat', 'autoFixTypos']);
    }
    if (key === 'tts') result.tts = pick(source, ['ttsMode', 'ttsSpeed', 'ttsReady', 'ttsAutoSpeak']);
    if (key === 'translation') result.translation = { engine: label(source.engine) };
    if (key === 'notifications') {
      result.notifications = { enabled: source.enabled === true };
      // Capabilities stay outside the settings digest so older peers can still confirm the same settings.
      result.canTestNotifications = value.canTestNotifications === true;
    }
  }
  return result;
}

function compatibleModel(key, local, incoming, catalog) {
  if (!incoming || !local) return null;
  const model = catalog?.find(entry => entry.id === (incoming.model || local.model));
  if (!model) return null;
  const patch = { model: model.id };
  const supports = (list, value) => value && list?.some(item => (item.id ?? item) === value);
  if (supports(model.efforts, incoming.effort)) patch.effort = incoming.effort;
  else if (model.id !== local.model) patch.effort = '';
  if (key === 'codex-pool') {
    if (supports(model.speeds, incoming.serviceTier)) patch.serviceTier = incoming.serviceTier;
    else if (model.id !== local.model) patch.serviceTier = '';
  }
  try { return { entry: normalizeClientEntry(key, patch, local), patch }; } catch { return null; }
}

export function followModel(key, local, incoming, catalog) {
  return compatibleModel(key, local, incoming, catalog)?.entry || local;
}

// Confirm individual public settings on the next heartbeat. No credentials,
// local models, account names or permissions are part of the acknowledgement.
const modelFields = CLIENT_DEFAULT_KEYS.flatMap(key => ['model', 'effort', 'serviceTier'].map(field => key + '.' + field));
function receipts(profile, scopes) {
  return Object.fromEntries(scopes.filter(key => profile?.[key]).map(key => [key,
    createHash('sha256').update(JSON.stringify([profile[key], profile.descriptions[key],
      profile.cloud.filter(use => use.split('.')[0] === key)])).digest('hex').slice(0, 24)]));
}

// Only protocol identifiers and fixed categories may leave the MCP bridge.
// Never retain arguments, response content, endpoints, stderr or error text.
const mcpIssues = new Set(['refused', 'missing', 'closed', 'timeout', 'http', 'transport', 'busy',
  'config', 'session', 'rpc', 'tool', 'denied', 'offline', 'relay']);
function mcpFields(row) {
  const fields = {};
  if (['codex', 'antigravity', 'kimi'].includes(row.client)) fields.client = row.client;
  if (typeof row.server === 'string' && /^[\w.:-]{1,64}$/.test(row.server)) fields.server = row.server;
  if (typeof row.method === 'string' && /^[\w/-]{1,48}$/.test(row.method)) fields.method = row.method;
  if (fields.method === 'tools/call' && typeof row.tool === 'string' && /^[\w.:-]{1,128}$/.test(row.tool)) fields.tool = row.tool;
  if (mcpIssues.has(row.issue)) fields.issue = row.issue;
  return fields;
}

function mcpActivity(previous, at, action, body, result, error) {
  const message = body?.message;
  const method = action !== 'mcp-call' ? action : body?.close === true ? 'close' : message?.method;
  const reply = result?.result;
  let issue;
  if (error) {
    const byStatus = { 403: 'denied', 409: 'config', 429: 'busy', 503: 'offline' };
    issue = mcpIssues.has(error.mcpIssue) ? error.mcpIssue : byStatus[error.status] || 'relay';
  } else if (reply?.error) issue = 'rpc';
  else if (reply?.result?.isError === true) issue = 'tool';
  const row = { at, ok: !issue, ...mcpFields({ client: body?.client, server: body?.name, method,
    tool: message?.params?.name, issue }) };
  const failure = previous?.ok ? previous.lastFailure : previous;
  if (row.ok && failure) row.lastFailure = failure;
  return row;
}

const validTime = at => Number.isSafeInteger(at) && at > 0 && at < 8640000000000000;
function readActivity(source, scopes) {
  const entries = {};
  for (const scope of scopes) {
    const row = source?.[scope];
    if (scope === 'preferences' || typeof row?.ok !== 'boolean' || !validTime(row.at)) continue;
    entries[scope] = { at: row.at, ok: row.ok };
    if (scope === 'mcp' || scope === 'mcpSync') {
      Object.assign(entries[scope], mcpFields(row));
      const last = row.lastFailure;
      if (row.ok && last?.ok === false && validTime(last.at)) {
        entries[scope].lastFailure = { at: last.at, ok: false, ...mcpFields(last) };
      }
    }
  }
  return entries;
}

function parseInvite(code) {
  try {
    if (typeof code === 'string' && code.startsWith(prefix) && code.length < 1024) {
      const { hostId, hostPublicKey, nonce, name, scopes } = JSON.parse(Buffer.from(code.slice(prefix.length), 'base64url'));
      if (validHost(hostId) && validPeer(hostPublicKey) && validId(nonce) && select(scopes).length) {
        return { hostId, hostPublicKey, nonce, name: label(name), scopes: select(scopes) };
      }
    }
  } catch {}
  throw fail('主力机邀请无效，请重新复制。');
}

async function exchange(client, action, body, { signal, headers, timeout = 10000 } = {}) {
  const binary = action === 'transcribe';
  const deadline = AbortSignal.timeout(timeout);
  try {
    const response = await client.fetch('/api/primary/' + action, {
      method: 'POST', signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
      headers: { 'content-type': binary ? 'application/octet-stream' : 'application/json', ...headers },
      body: binary ? body : JSON.stringify(body)
    });
    if (!response.ok) {
      if (action.startsWith('mcp-') && response.status === 409) {
        const info = await response.json().catch(() => null);
        throw Object.assign(fail('主力机 MCP 请求未完成，请查看主力机共享详情。'),
          { mcpIssue: mcpIssues.has(info?.mcpIssue) ? info.mcpIssue : 'config' });
      }
      await response.body?.cancel();
      if (response.status === 403 || response.status === 401) throw fail(denied, 403);
      if (response.status === 429) throw fail('主力机正在处理其他请求，请稍后重试。', 429);
      if (response.status === 409) throw fail('主力机配置已变化或功能不可用，请刷新共享状态。');
      throw fail('主力机未能完成请求，请在主力机检查服务设置。', 502);
    }
    if (action === 'pet-asset') return Buffer.from(await response.arrayBuffer());
    if (action === 'speak') {
      const contentType = response.headers.get('content-type') || '';
      if (!/^audio\/[\w.+-]+$/i.test(contentType)) throw fail('主力机未返回有效音频。');
      return { contentType, buffer: Buffer.from(await response.arrayBuffer()) };
    }
    return await response.json();
  } catch (error) {
    if (error.status) throw error;
    throw fail(offline, 503);
  }
}

export function createPrimaryServices({ file, name, identity, relay, snapshot, changed = () => {}, localModels = () => ({}),
  connect = createRelayClient, now = Date.now }) {
  let config = { role: 'standalone' };
  try {
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    if (stored.version === 1 && stored.self === identity().publicKeyB64) {
      if (stored.role === 'primary' && Array.isArray(stored.members) && stored.members.every(validMember)) config = stored;
      if (stored.role === 'follower' && validId(stored.id) && validHost(stored.hostId) && validPeer(stored.hostPublicKey)
        && stored.hostPublicKey !== stored.self && stored.hostId !== identity().hostId && select(stored.scopes).length) {
        config = { ...stored, scopes: select(stored.scopes) };
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('主力机配置读取失败，未开启共享。');
  }
  let invitation, client, pending, profile, lastSeen = 0, message = '', changing = false;
  const active = new Map();
  const seen = new Map();
  const mcpResults = new Map();
  let activity = {};
  const available = () => Boolean(relay().enabled && parseUserRelayKeyId(relay().accessToken));
  const follows = key => config.role === 'follower' && config.scopes.includes(key);
  const data = key => follows(key) && available() && profile?.[key] || null;
  const self = () => 'service-' + identity().publicKeyB64;

  function reset() {
    const old = client;
    client = pending = profile = invitation = undefined;
    lastSeen = 0;
    message = '';
    old?.close();
    for (const entries of active.values()) for (const item of entries) item.destroy();
    active.clear();
    seen.clear();
    mcpResults.clear();
    activity = {};
  }

  function save(next, replacing = false) {
    const record = { version: 1, self: identity().publicKeyB64, ...next };
    writeConfig(file, record);
    if (replacing) reset();
    config = record;
    changed();
  }

  function appliedModels() {
    const clients = data('preferences')?.clients;
    if (!clients) return [];
    return CLIENT_DEFAULT_KEYS.flatMap(key => {
      const { local, catalog } = localModels(key);
      const { patch } = compatibleModel(key, local, clients[key], catalog) || {};
      return Object.keys(patch || {}).filter(field => patch[field] && clients[key][field] === patch[field])
        .map(field => key + '.' + field);
    });
  }

  function status(detailed = true) {
    const view = { role: config.role, available: available(), machine: name, fingerprint: identity().fingerprint };
    if (config.role === 'primary' && detailed) {
      const source = snapshot(groups);
      const settings = view.settings = readProfile(source, groups.filter(key => source[key]));
      const versions = receipts(settings, groups);
      view.members = config.members.map(member => {
        const { id, name, scopes, fingerprint } = member;
        const last = seen.get(id);
        const online = !!last && view.available && now() - last.at < 50000;
        const blocked = blockedScopes(settings.cloud, member).filter(key => scopes.includes(key));
        const confirmed = online ? scopes.filter(key => !blocked.includes(key) && versions[key] &&
          last.received[key] === versions[key]) : [];
        const activity = { ...last?.activity };
        const local = mcpResults.get(id);
        // Old followers acknowledge only HTTP success. Prefer the actual
        // result here, including JSON-RPC errors inside a successful POST.
        if (local) {
          const remote = activity[local.scope];
          if (!remote?.method || remote.at < local.row.at) activity[local.scope] = local.row;
        }
        return { id, name, scopes, fingerprint, online, lastSeen: last?.at || 0, blocked, confirmed,
          legacy: !!last?.legacy, activity, applied: confirmed.includes('preferences') ? last.applied : [] };
      });
    } else if (config.role === 'follower') {
      Object.assign(view, { source: config.name, fingerprint: config.fingerprint, scopes: config.scopes,
        online: !!profile && available(), lastSeen, message, services: profile?.summary, blocked: profile?.blocked || [],
        voiceRoute: profile?.speech?.voiceRoute, cloud: profile?.cloud || [] });
      if (detailed) Object.assign(view, { settings: profile, applied: appliedModels(), activity,
        confirmed: config.scopes.filter(key => data(key)) });
    }
    return view;
  }

  function open(target) {
    const { relays, accessToken } = relay();
    return connect({ hostId: target.hostId, hostPublicKey: target.hostPublicKey, relays, accessToken,
      servicePeer: true, clientKeyPair: identity().keyPair, enableP2p: false, connectTimeoutMs: 5000 });
  }

  function refresh(force = false) {
    if (config.role !== 'follower' || !available()) return Promise.resolve();
    if (!force && message === denied) return Promise.resolve();
    if (pending) return pending;
    const current = client ??= open(config);
    pending = exchange(current, 'status', { id: config.id, received: receipts(profile, config.scopes),
      applied: appliedModels(), activity }).then(result => {
      if (current !== client) return;
      if (result?.id !== config.id || !result.profile) throw fail(denied);
      const next = readProfile(result.profile, config.scopes);
      const updated = JSON.stringify(profile) !== JSON.stringify(next);
      profile = next;
      lastSeen = now();
      message = '';
      if (updated) changed();
    }).catch(error => {
      if (current !== client) return;
      message = error.message;
      client = profile = undefined;
      current.close();
      changed();
    }).finally(() => { if (!client || current === client) pending = undefined; });
    return pending;
  }

  function revoke(id) {
    const members = config.members.filter(m => m.id !== id);
    if (members.length === config.members.length) throw fail('未找到已授权的副机。');
    save({ role: 'primary', members });
    for (const item of active.get(id) || []) item.destroy();
    active.delete(id);
    seen.delete(id);
    mcpResults.delete(id);
  }

  async function manage(body, authorized = () => true) {
    if (changing) throw fail('正在切换主力机，请稍后重试。');
    if (!authorized()) throw fail('请重新解锁配置中心。', 403);
    const { action } = body || {};
    if (action === 'refresh') { await refresh(true); return status(); }
    if (action === 'preview') {
      const target = parseInvite(String(body.code || '').trim());
      if (target.hostId === identity().hostId || target.hostPublicKey === identity().publicKeyB64) throw fail('请选择另一台电脑。');
      return { name: target.name, fingerprint: await computeKeyFingerprint(target.hostPublicKey), scopes: target.scopes };
    }
    if (action === 'revoke' && config.role === 'primary') { revoke(body.id); return status(); }
    if (action === 'primary' || action === 'leave') {
      if (action === 'primary' && !available()) throw fail('请先启用同一账号的公网中继个人密钥。');
      if (action === 'primary' && config.role === 'primary') return status();
      const previous = config;
      save(action === 'primary' ? { role: 'primary', members: [] } : { role: 'standalone' }, true);
      forget(previous);
      return status();
    }
    if (!available()) throw fail('请先启用同一账号的公网中继个人密钥。');
    if (action === 'invite' && config.role === 'primary') {
      const scopes = select(body.scopes);
      if (!scopes.length) throw fail('请至少选择一项共享服务。');
      const nonce = randomUUID();
      invitation = { nonce, scopes, until: now() + 600000 };
      return { code: prefix + Buffer.from(JSON.stringify({ hostId: identity().hostId, hostPublicKey: identity().publicKeyB64,
        nonce, name, scopes })).toString('base64url') };
    }
    if (action !== 'join' || config.role === 'primary') throw fail('请检查本机角色，先在目标电脑启用主力机共享。');
    const target = parseInvite(String(body.code || '').trim());
    if (target.hostId === identity().hostId || target.hostPublicKey === identity().publicKeyB64) throw fail('不能跟随本机。');
    const scopes = select(body.scopes).filter(key => target.scopes.includes(key));
    if (scopes.includes('mcp') && scopes.includes('mcpSync')) throw fail('请只选择一种 MCP 共享方式。');
    if (!scopes.length) throw fail('请至少选择一项需要跟随的服务。');
    changing = true;
    const before = config, source = relay();
    let candidate;
    try {
      const fingerprint = await computeKeyFingerprint(target.hostPublicKey);
      candidate = open(target);
      const result = await exchange(candidate, 'join', { nonce: target.nonce, name, scopes });
      if (!authorized() || before !== config || source !== relay() || !validId(result?.id)) throw fail('共享配置已改变，请重新确认。');
      const incoming = readProfile(result.profile, scopes);
      save({ role: 'follower', hostId: target.hostId, hostPublicKey: target.hostPublicKey,
        name: label(result.name), id: result.id, fingerprint, scopes }, true);
      client = candidate;
      profile = incoming;
      lastSeen = now();
      changed();
      if (before.hostPublicKey !== target.hostPublicKey) forget(before);
      return status();
    } finally {
      if (candidate !== client) candidate?.close();
      changing = false;
    }
  }

  function forget(previous) {
    if (previous.role !== 'follower' || !available()) return;
    const old = open(previous);
    void exchange(old, 'leave', { id: previous.id }).catch(() => {}).finally(() => old.close());
  }

  function assertPeer(device) {
    if (!available() || config.role !== 'primary' || !/^service-[\w-]{87}$/.test(device) || device === self()) throw fail(denied, 403);
  }

  function memberFor(device, id) {
    assertPeer(device);
    const member = config.members.find(entry => entry.device === device && entry.id === id);
    if (!member) throw fail(denied, 403);
    return member;
  }

  async function handshake(device, action, body) {
    assertPeer(device);
    let member;
    if (action === 'join') {
      const fingerprint = await computeKeyFingerprint(device.slice(8));
      const scopes = select(body?.scopes);
      if (scopes.includes('mcp') && scopes.includes('mcpSync')) throw fail(denied, 403);
      if (config.role !== 'primary' || !invitation || invitation.nonce !== body?.nonce || invitation.until <= now() ||
          !scopes.length || scopes.some(key => !invitation.scopes.includes(key))) throw fail(denied, 403);
      invitation = undefined;
      const old = config.members.find(m => m.device === device);
      if (old) revoke(old.id);
      if (config.members.length >= 40) throw fail('主力机授权数量已达上限。');
      member = { device, id: randomUUID(), name: label(body.name) || 'MORAI', fingerprint, scopes, cloud: snapshot(scopes).cloud };
      save({ role: 'primary', members: [...config.members, member] });
    } else {
      member = memberFor(device, body?.id);
      if (action === 'leave') { revoke(member.id); return { ok: true }; }
    }
    const received = Object.fromEntries(member.scopes.filter(key => typeof body?.received?.[key] === 'string' &&
      /^[a-f0-9]{24}$/.test(body.received[key])).map(key => [key, body.received[key]]));
    const applied = received.preferences && Array.isArray(body.applied) ? modelFields.filter(k => body.applied.includes(k)) : [];
    seen.set(member.id, { at: now(), received, applied, activity: readActivity(body.activity, member.scopes),
      legacy: action === 'status' && !body.received });
    const result = snapshot(member.scopes);
    result.blocked = blockedScopes(result.cloud, member);
    for (const key of result.blocked) delete result[key];
    return { id: member.id, name, profile: result };
  }

  function blockedScopes(cloud, member) {
    return select(cloud.filter(key => !member.cloud.includes(key)).map(key => key.split('.')[0]));
  }

  function check(device, id, action) {
    const member = memberFor(device, id);
    const scope = operations.get(action);
    if (!scope || !member.scopes.includes(scope)) throw fail(denied, 403);
    if (['speech', 'tts', 'translation'].includes(scope) &&
        blockedScopes(snapshot([scope]).cloud, member).includes(scope)) throw fail(denied, 403);
    return member;
  }

  function authorize(device, id, action, connection) {
    const member = check(device, id, action);
    const entries = active.get(id) || new Set();
    if (entries.size >= 12) throw fail('主力机请求过多。', 429);
    active.set(id, entries);
    entries.add(connection);
    connection.once('close', () => entries.delete(connection));
    return member;
  }

  async function serveMcp(member, action, body, run) {
    let result, failure;
    try {
      result = await run();
      return result;
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      if (config.members?.includes(member)) {
        const row = mcpActivity(mcpResults.get(member.id)?.row, now(), action, body, result, failure);
        mcpResults.set(member.id, { scope: operations.get(action), row });
      }
    }
  }

  async function request(action, body, { signal, headers } = {}) {
    const scope = operations.get(action);
    const initial = config;
    if (!follows(scope)) throw fail(denied, 403);
    if (!data(scope)) await refresh();
    if (initial !== config) throw fail('主力机已改变，请重试。');
    if (!data(scope) || !client) {
      const error = fail(profile?.blocked?.includes(scope) ? '主力机已切换到云服务，请重新授权。' : message || offline, 503);
      if (action.startsWith('mcp-') && !signal?.aborted) activity[scope] = mcpActivity(activity[scope], now(), action, body, null, error);
      throw error;
    }
    if (action === 'notify' && body?.event === 'test' && !profile.canTestNotifications) {
      throw fail('请更新主力机后再测试共享推送。');
    }
    const current = client;
    try {
      const result = await exchange(current, action, body, { signal, timeout: 95000,
        headers: { ...headers, 'x-morai-grant': config.id } });
      if (current !== client) throw fail('主力机已改变，请重试。');
      if (action !== 'notify' || !result.deduped) {
        const ok = action === 'notify' ? result.sent === true : action !== 'translate' || !result.results?.some(row => row.failed);
        activity[scope] = action.startsWith('mcp-') ? mcpActivity(activity[scope], now(), action, body, result) : { at: now(), ok };
      }
      return result;
    } catch (error) {
      if (current === client && !signal?.aborted) {
        activity[scope] = action.startsWith('mcp-') ? mcpActivity(activity[scope], now(), action, body, null, error) : { at: now(), ok: false };
        void refresh();
      }
      throw error;
    }
  }

  return { status, manage, handshake, authorize, check, follows, data, request, refresh, serveMcp,
    denied: () => message === denied,
    sourceId: () => config.role === 'follower' ? config.id : '',
    stream() {
      if (!data('speech') || !client) throw fail(offline);
      const source = config.id;
      return { client, id: source, report(ok) {
        if (config.id === source) activity.speech = { at: now(), ok };
      } };
    },
    reset() {
      reset();
      if (config.self !== identity().publicKeyB64) config = { role: 'standalone' };
      changed();
    },
    revokeDevice(key) {
      const member = config.members?.find(m => m.device === 'service-' + key);
      if (member) revoke(member.id);
    },
    close: reset };
}
