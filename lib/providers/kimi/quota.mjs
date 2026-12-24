import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { arch, hostname, release, type } from 'node:os';
import { dirname, join } from 'node:path';
import { defaultKimiHome } from './platform.mjs';

const DEFAULT_KIMI_BASE_URL = 'https://api.kimi.com/coding/v1';
const DEFAULT_KIMI_OAUTH_HOST = 'https://auth.kimi.com';
const KIMI_OAUTH_CLIENT_ID = '17e5f671-d194-4dfb-9706-5516cb48c098';
const QUOTA_CACHE_TTL_MS = 60_000;
const QUOTA_STALE_MS = 5 * 60_000;
const REFRESH_MARGIN_SEC = 60;
const LOGIN_REQUIRED = { percent: null, reason: 'login_required' };
const UNAVAILABLE = { percent: null, reason: 'unavailable' };

function unquoteTomlString(raw) {
  const trimmed = String(raw ?? '').trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).replace(/\\(["\\ntr])/g, (_, ch) => ({
      '"': '"', '\\': '\\', n: '\n', t: '\t', r: '\r'
    }[ch] ?? ch));
  }
  return trimmed;
}

function readKimiProviderAuthConfig(home) {
  const configPath = join(home, 'config.toml');
  const fallback = {
    baseUrl: (process.env.KIMI_CODE_BASE_URL || DEFAULT_KIMI_BASE_URL).replace(/\/+$/, ''),
    oauthHost: (process.env.KIMI_CODE_OAUTH_HOST || process.env.KIMI_OAUTH_HOST || DEFAULT_KIMI_OAUTH_HOST).replace(/\/+$/, ''),
    oauthFileName: 'kimi-code',
    apiKey: ''
  };
  if (!existsSync(configPath)) return fallback;
  let content = '';
  try { content = readFileSync(configPath, 'utf8'); }
  catch { return fallback; }

  let section = '';
  let managedBaseUrl = '';
  let managedApiKey = '';
  let managedOauthKey = '';
  let managedOauthHost = '';
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const secMatch = /^\[(.+)\]$/.exec(line);
    if (secMatch) {
      section = secMatch[1].trim();
      continue;
    }
    const kv = /^([a-zA-Z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    const val = unquoteTomlString(kv[2].replace(/\s+#.*$/, '').trim());
    if (section === 'providers."managed:kimi-code"' || section === "providers.'managed:kimi-code'") {
      if (key === 'base_url' && val) managedBaseUrl = val;
      else if (key === 'api_key' && val) managedApiKey = val;
    } else if (section === 'providers."managed:kimi-code".oauth' || section === "providers.'managed:kimi-code'.oauth") {
      if (key === 'key' && val) managedOauthKey = val;
      else if ((key === 'host' || key === 'oauth_host') && val) managedOauthHost = val;
    }
  }

  let oauthFileName = 'kimi-code';
  if (managedOauthKey) {
    const stripped = managedOauthKey.startsWith('oauth/') ? managedOauthKey.slice(6) : managedOauthKey;
    if (stripped && !stripped.includes('/') && !stripped.includes('\\') && !stripped.startsWith('.')) {
      oauthFileName = stripped;
    }
  }
  const baseUrl = (process.env.KIMI_CODE_BASE_URL || managedBaseUrl || DEFAULT_KIMI_BASE_URL).replace(/\/+$/, '');
  const oauthHost = (process.env.KIMI_CODE_OAUTH_HOST || process.env.KIMI_OAUTH_HOST || managedOauthHost || DEFAULT_KIMI_OAUTH_HOST).replace(/\/+$/, '');
  return { baseUrl, oauthHost, oauthFileName, apiKey: managedApiKey };
}

function readOAuthCredentialFile(home, authConfig) {
  const credDir = join(home, 'credentials');
  const candidates = [authConfig.oauthFileName, 'kimi-code', 'kimi-code-ai']
    .filter((name, idx, arr) => Boolean(name) && arr.indexOf(name) === idx);
  for (const name of candidates) {
    const filePath = join(credDir, `${name}.json`);
    if (!existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object' && (typeof parsed.access_token === 'string' || typeof parsed.refresh_token === 'string')) {
        return {
          filePath,
          name,
          accessToken: typeof parsed.access_token === 'string' ? parsed.access_token.trim() : '',
          refreshToken: typeof parsed.refresh_token === 'string' ? parsed.refresh_token.trim() : '',
          expiresAt: typeof parsed.expires_at === 'number' && Number.isFinite(parsed.expires_at) ? parsed.expires_at : 0,
          expiresIn: typeof parsed.expires_in === 'number' && Number.isFinite(parsed.expires_in) ? parsed.expires_in : 0,
          scope: typeof parsed.scope === 'string' ? parsed.scope : '',
          tokenType: typeof parsed.token_type === 'string' ? parsed.token_type : 'Bearer'
        };
      }
    } catch {}
  }
  return null;
}

export function hasKimiOAuthCredentials(home, auth = readKimiProviderAuthConfig(home)) {
  const cred = readOAuthCredentialFile(home, auth);
  return Boolean(cred?.accessToken || cred?.refreshToken);
}

function saveOAuthCredentialAtomic(filePath, token) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  const payload = {
    access_token: token.accessToken,
    refresh_token: token.refreshToken,
    expires_at: token.expiresAt,
    scope: token.scope,
    token_type: token.tokenType,
    expires_in: token.expiresIn
  };
  const data = Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const fd = openSync(tmp, 'w', 0o600);
  try {
    let written = 0;
    while (written < data.length) {
      written += writeSync(fd, data, written, data.length - written);
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    try { chmodSync(tmp, 0o600); } catch {}
    renameSync(tmp, filePath);
  } catch (error) {
    try { unlinkSync(tmp); } catch {}
    throw error;
  }
}

function readKimiDeviceHeaders(home) {
  const ascii = value => String(value || '').replace(/[^\x20-\x7e]/g, '').trim() || 'unknown';
  let deviceId = '';
  const deviceIdPath = join(home, 'device_id');
  if (existsSync(deviceIdPath)) {
    try { deviceId = readFileSync(deviceIdPath, 'utf8').trim(); } catch {}
  }
  const headers = {
    'X-Msh-Platform': 'kimi_code_cli',
    'X-Msh-Version': '2.8.1',
    'X-Msh-Device-Name': ascii(hostname()),
    'X-Msh-Device-Model': ascii(`${process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : type()} ${release()} ${arch()}`),
    'X-Msh-Os-Version': ascii(release())
  };
  if (deviceId) headers['X-Msh-Device-Id'] = ascii(deviceId);
  return headers;
}

function toRatio(value) {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(1, num));
}

function parseIsoSeconds(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
  }
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : undefined;
}

function formatRelativeReset(resetsAtSec, nowMs) {
  if (!Number.isFinite(resetsAtSec) || resetsAtSec <= 0) return '';
  const diffSec = Math.floor(resetsAtSec - nowMs / 1000);
  if (diffSec <= 0) return '即将重置';
  if (diffSec < 60) return '1分钟内重置';
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0 && days === 0) parts.push(`${mins}m`);
  return parts.length ? `Resets in ${parts.join(' ')}` : '即将重置';
}

function ratioFromLegacyDetail(detail) {
  if (!detail || typeof detail !== 'object') return null;
  const limit = Number(detail.limit);
  const used = Number(detail.used);
  const remaining = Number(detail.remaining);
  if (Number.isFinite(limit) && limit > 0) {
    if (Number.isFinite(used) && used >= 0) return Math.max(0, Math.min(1, used / limit));
    if (Number.isFinite(remaining) && remaining >= 0) return Math.max(0, Math.min(1, 1 - remaining / limit));
  }
  return null;
}

function buildWindow(id, label, shortLabel, usedRatio, resetTime, nowMs) {
  if (usedRatio === null) return null;
  const usedPercent = Math.round(usedRatio * 10000) / 100;
  const percent = Math.round(Math.min(100, Math.max(0, (1 - usedRatio) * 100)));
  const resetsAt = parseIsoSeconds(resetTime);
  const resetText = formatRelativeReset(resetsAt, nowMs);
  return {
    id,
    label,
    shortLabel,
    percent,
    usedPercent,
    ...(resetsAt ? { resetsAt } : {}),
    ...(resetText ? { resetText } : {})
  };
}

export function parseKimiQuotaPayload(payload, nowMs = Date.now()) {
  if (!payload || typeof payload !== 'object') return { percent: null };
  // KAP returns the normalized entries, the direct /usages API uses snake_case.
  const usages = payload.usages ?? {};
  const fiveHours = usages.limit_5h ?? usages.limit5h;
  const weekly = usages.limit_7d ?? usages.limit7d;
  const monthly = usages.limit_month_total ?? usages.monthTotal;
  const ratio = entry => toRatio(entry?.used_ratio ?? entry?.usedRatio);
  const reset = entry => entry?.reset_time ?? entry?.resetAt;

  let ratio5h = ratio(fiveHours);
  let reset5h = reset(fiveHours);
  if (ratio5h === null && Array.isArray(payload.limits)) {
    const entry5h = payload.limits.find(item => {
      const dur = Number(item?.window?.duration);
      const unit = String(item?.window?.timeUnit || '').toUpperCase();
      return (unit === 'TIME_UNIT_MINUTE' && dur === 300) || (unit === 'TIME_UNIT_HOUR' && dur === 5);
    }) || payload.limits[0];
    if (entry5h?.detail) {
      ratio5h = ratioFromLegacyDetail(entry5h.detail);
      reset5h = entry5h.detail.resetTime ?? entry5h.detail.reset_time;
    }
  }

  let ratio7d = ratio(weekly);
  let reset7d = reset(weekly);
  if (ratio7d === null && payload.usage && typeof payload.usage === 'object') {
    ratio7d = ratioFromLegacyDetail(payload.usage);
    reset7d = payload.usage.resetTime ?? payload.usage.reset_time;
  }

  const windows = [
    buildWindow('5h', '5小时额度', '5h', ratio5h, reset5h, nowMs),
    buildWindow('weekly', '周额度', '周', ratio7d, reset7d, nowMs),
    buildWindow('monthly', '月额度', '月', ratio(monthly), reset(monthly), nowMs)
  ].filter(Boolean);

  if (!windows.length) return { percent: null };

  // A nearly full window can display 0% too. Prefer the actually exhausted
  // window, and wait for all exhausted windows to reset.
  const limiting = windows.reduce((min, win) => win.usedPercent > min.usedPercent ||
    win.usedPercent === 100 && min.usedPercent === 100 && (win.resetsAt || 0) > (min.resetsAt || 0) ? win : min);
  return {
    percent: limiting.percent,
    usedPercent: limiting.usedPercent,
    resetsAt: limiting.resetsAt,
    resetText: limiting.resetText,
    group: 'Kimi Code',
    windows,
    updatedAt: nowMs
  };
}

export function createKimiQuotaReader({ home = defaultKimiHome(), groupLabel = 'Kimi Code', kap, fetchImpl = fetch, now = () => Date.now() } = {}) {
  let cache = null;
  let inFlight = null;

  function credentials() {
    const auth = readKimiProviderAuthConfig(home);
    const cred = readOAuthCredentialFile(home, auth);
    const key = createHash('sha256').update(JSON.stringify([auth, cred?.accessToken, cred?.refreshToken])).digest('hex');
    return { auth, cred, key };
  }

  function isTokenFresh(cred) {
    if (!cred?.accessToken) return false;
    if (!cred.expiresAt) return true;
    return cred.expiresAt - Math.floor(now() / 1000) > REFRESH_MARGIN_SEC;
  }

  async function refreshOAuthToken(snapshot) {
    const { auth, cred, key } = snapshot;
    const before = credentials();
    if (before.key !== key) return before;
    const body = new URLSearchParams({
      client_id: KIMI_OAUTH_CLIENT_ID,
      grant_type: 'refresh_token',
      refresh_token: cred.refreshToken
    });
    const res = await fetchImpl(`${auth.oauthHost}/api/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        ...readKimiDeviceHeaders(home)
      },
      body: body.toString(),
      signal: AbortSignal.timeout(12_000)
    });
    const data = await res.json().catch(() => null);
    const rejected = res.status === 401 || res.status === 403 || data?.error === 'invalid_grant';
    if (rejected) await new Promise(resolve => setTimeout(resolve, 150));
    // A concurrent desktop refresh or device login must win even if our request succeeded.
    const latest = credentials();
    if (latest.key !== key) return latest;
    if (rejected) return null;
    if (!res.ok || typeof data?.access_token !== 'string' || !data.access_token.trim()) {
      throw new Error('Kimi 续期暂时不可用。');
    }
    const expiresIn = Number(data.expires_in) || cred.expiresIn || 900;
    saveOAuthCredentialAtomic(cred.filePath, {
      accessToken: data.access_token.trim(),
      refreshToken: typeof data.refresh_token === 'string' && data.refresh_token.trim()
        ? data.refresh_token.trim()
        : cred.refreshToken,
      expiresIn,
      expiresAt: Math.floor(now() / 1000) + expiresIn,
      scope: typeof data.scope === 'string' ? data.scope : cred.scope,
      tokenType: typeof data.token_type === 'string' ? data.token_type : cred.tokenType
    });
    return credentials();
  }

  async function fetchUsages(baseUrl, token) {
    return fetchImpl(`${baseUrl}/usages`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(8000)
    });
  }

  function hasCredentials() {
    const auth = readKimiProviderAuthConfig(home);
    return Boolean(auth.apiKey) || hasKimiOAuthCredentials(home, auth);
  }

  async function query(snapshot) {
    // Let an already connected Kimi process manage its own rotating credentials.
    const apiKeyOnly = snapshot.auth.apiKey && !snapshot.cred?.accessToken && !snapshot.cred?.refreshToken;
    const [server] = !apiKeyOnly && kap?.servers ? await kap.servers().catch(() => []) : [];
    if (server) {
      const usage = await server.request('/api/v1/oauth/usage', undefined, { timeout: 8000 }).catch(() => null);
      if (usage?.kind === 'ok') {
        const parsed = parseKimiQuotaPayload(usage.quota, now());
        if (parsed.windows?.length) return parsed;
      }
      if (usage?.kind === 'error') {
        if (usage.status === 401 || /invalid_grant|grant is invalid|re-login|\/login/i.test(usage.message)) {
          return LOGIN_REQUIRED;
        }
        return UNAVAILABLE;
      }
    }

    // Older KAP versions and offline desktop apps use the direct API. Never
    // submit an expired token after a rejected refresh or refresh twice per read.
    const token = snapshot.cred?.accessToken || snapshot.auth.apiKey;
    let response;
    if (token && (!snapshot.cred?.refreshToken || isTokenFresh(snapshot.cred))) {
      response = await fetchUsages(snapshot.auth.baseUrl, token);
    }
    if ((!response || response.status === 401) && snapshot.cred?.refreshToken) {
      const next = await refreshOAuthToken(snapshot);
      if (!next?.cred?.accessToken) return LOGIN_REQUIRED;
      Object.assign(snapshot, next);
      response = await fetchUsages(snapshot.auth.baseUrl, snapshot.cred.accessToken);
    }
    if (!response || response.status === 401) return LOGIN_REQUIRED;
    if (!response.ok) return UNAVAILABLE;
    return parseKimiQuotaPayload(await response.json(), now());
  }

  async function load(snapshot, retry = true) {
    const result = await query(snapshot).catch(() => UNAVAILABLE);
    // Do not cache an old response under a new account after a device login.
    const latest = credentials();
    if (latest.key !== snapshot.key) return retry ? load(latest, false) : UNAVAILABLE;
    const { key } = snapshot;
    if (result.windows?.length) {
      const data = { ...result, group: groupLabel };
      cache = { key, data, until: now() + QUOTA_CACHE_TTL_MS };
      return data;
    }
    if (result.reason === 'login_required') {
      // A KAP session can become available even when there is no local token file.
      const until = snapshot.cred?.refreshToken ? Infinity : now() + QUOTA_CACHE_TTL_MS;
      cache = { key, data: LOGIN_REQUIRED, until };
      return LOGIN_REQUIRED;
    }
    if (cache?.key === key && cache.data.windows?.length && now() - cache.data.updatedAt < QUOTA_STALE_MS) {
      cache.until = 0;
      return { ...cache.data, stale: true };
    }
    return UNAVAILABLE;
  }

  async function read({ force = false } = {}) {
    if (inFlight) return inFlight;
    const snapshot = credentials();
    if (cache?.key !== snapshot.key) cache = null;
    if (!force && cache && cache.until > now()) return cache.data;
    inFlight = load(snapshot).finally(() => { inFlight = null; });
    return inFlight;
  }

  return {
    hasCredentials,
    requiresLogin: () => cache?.data.reason === 'login_required' && cache.key === credentials().key,
    read
  };
}
