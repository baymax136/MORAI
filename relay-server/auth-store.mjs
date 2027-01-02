import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createShareStore } from './share-store.mjs';
import { createAdminAuth } from './admin-auth.mjs';

export const PLANS = Object.freeze({
  trial: { id: 'trial', label: '体验版', maxHosts: 1, maxClientsPerHost: 3, allowTurn: true },
  basic: { id: 'basic', label: '标准版', maxHosts: 2, maxClientsPerHost: 4, allowTurn: true },
  pro: { id: 'pro', label: '专业版', maxHosts: 5, maxClientsPerHost: 8, allowTurn: true },
  team: { id: 'team', label: '团队版', maxHosts: 15, maxClientsPerHost: 16, allowTurn: true }
});

const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const BETA_CODE_RE = /^MORAI-BETA-(?:[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-){2}[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/;
const BETA_BATCH_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const KEY_ID_RE = /^[a-z0-9]{10,20}$/;
const USER_KEY_RE = /^mrk_([a-z0-9]{10,20})_([A-Za-z0-9_-]{24,64})$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function parseUserRelayKey(raw) {
  if (typeof raw !== 'string') return null;
  const match = USER_KEY_RE.exec(raw.trim());
  if (!match) return null;
  return { keyId: match[1], secret: match[2], fullKey: match[0] };
}

export function hashUserRelayKey(fullKey) {
  return createHash('sha256')
    .update('morai-relay-user-key-v1:')
    .update(String(fullKey || ''))
    .digest('hex');
}

export function generateUserRelayKey() {
  const keyId = randomBytes(6).toString('hex'); // 12 hex chars
  const secret = randomBytes(24).toString('base64url'); // 32 chars
  const fullKey = `mrk_${keyId}_${secret}`;
  const keyHash = hashUserRelayKey(fullKey);
  const keyPreview = `mrk_${keyId}_${secret.slice(0, 4)}••••${secret.slice(-4)}`;
  return { keyId, fullKey, keyHash, keyPreview };
}

export function generateRedeemCode() {
  const group = () => Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  return `MORAI-${group()}-${group()}-${group()}`;
}

export function normalizeRedeemCode(raw) {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const body = cleaned.startsWith('MORAI') ? cleaned.slice(5) : cleaned;
  if (body.length !== 12) return '';
  return `MORAI-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored.startsWith('scrypt$')) return false;
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  const [, salt, hex] = parts;
  const expected = Buffer.from(hex, 'hex');
  const actual = scryptSync(String(password), salt, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function signSessionToken(payload, secret, ttlSeconds = 7 * 86400) {
  const body = {
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds
  };
  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token, secret) {
  if (typeof token !== 'string' || !secret) return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac('sha256', secret).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isSubscriptionActive(user, nowMs = Date.now()) {
  if (!user) return { ok: false, code: 'KEY_INVALID', message: '中继访问密钥无效，请核对后重试。' };
  if (user.status === 'suspended') {
    return { ok: false, code: 'ACCOUNT_SUSPENDED', message: '您的账号已被暂停服务，请联系管理员。' };
  }
  if (user.betaActive) return { ok: true };
  const expiresMs = Number(user.expiresAt || 0);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return {
      ok: false,
      code: 'SUBSCRIPTION_EXPIRED',
      message: '您的公网中继订阅已到期，请前往用户中心续费后继续使用。'
    };
  }
  return { ok: true };
}

function mapUserRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name || '',
    passwordHash: row.password_hash,
    status: row.status || 'active',
    plan: row.plan || 'trial',
    expiresAt: Number(row.expires_at || 0),
    maxHosts: Number(row.max_hosts || 1),
    maxClientsPerHost: Number(row.max_clients_per_host || 3),
    allowTurn: Boolean(Number(row.allow_turn ?? 1)),
    betaActive: Boolean(Number(row.beta_active)),
    keyId: row.key_id,
    keyHash: row.key_hash,
    keyPreview: row.key_preview || '',
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
    lastLoginAt: Number(row.last_login_at || 0)
  };
}

export function publicUserView(user) {
  if (!user) return null;
  const now = Date.now();
  const activeCheck = isSubscriptionActive(user, now);
  const planMeta = PLANS[user.plan] || PLANS.trial;
  const betaActive = user.betaActive && activeCheck.ok;
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    status: user.status,
    subscriptionActive: activeCheck.ok,
    subscriptionState: activeCheck.ok ? 'active' : activeCheck.code,
    plan: betaActive ? 'beta' : user.plan,
    planLabel: betaActive ? '公测版' : planMeta.label,
    betaActive,
    expiresAt: user.expiresAt,
    expiresAtIso: user.expiresAt ? new Date(user.expiresAt).toISOString() : null,
    remainingDays: user.expiresAt > now ? Math.ceil((user.expiresAt - now) / 86_400_000) : 0,
    maxHosts: betaActive ? null : user.maxHosts,
    maxClientsPerHost: betaActive ? null : user.maxClientsPerHost,
    allowTurn: betaActive || user.allowTurn,
    keyId: user.keyId,
    keyPreview: user.keyPreview,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt
  };
}

function validateRegistrationInput({ email, password, displayName }) {
  const normEmail = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(normEmail) || normEmail.length > 160) {
    throw Object.assign(new Error('请输入有效的邮箱地址。'), { status: 400 });
  }
  const pwd = String(password || '');
  if (pwd.length < 8 || pwd.length > 128) {
    throw Object.assign(new Error('密码长度需在 8 到 128 位之间。'), { status: 400 });
  }
  const name = String(displayName || normEmail.split('@')[0]).replace(/[\r\n\t]/g, ' ').trim().slice(0, 48);
  return { email: normEmail, password: pwd, displayName: name || 'MORAI 用户' };
}

function buildPlanEntitlement(planId, overrides = {}) {
  const plan = PLANS[planId] || PLANS.basic;
  return {
    plan: plan.id,
    maxHosts: Number.isInteger(overrides.maxHosts) && overrides.maxHosts > 0 ? overrides.maxHosts : plan.maxHosts,
    maxClientsPerHost: Number.isInteger(overrides.maxClientsPerHost) && overrides.maxClientsPerHost > 0
      ? overrides.maxClientsPerHost
      : plan.maxClientsPerHost,
    allowTurn: typeof overrides.allowTurn === 'boolean' ? overrides.allowTurn : plan.allowTurn
  };
}

const BETA_CODES_SCHEMA = `
  CREATE TABLE IF NOT EXISTS morai_beta_codes (
    batch_id VARCHAR(64) NOT NULL,
    sequence_no INTEGER NOT NULL,
    code VARCHAR(32) NOT NULL UNIQUE,
    used_by_user_id VARCHAR(64) NULL,
    used_at BIGINT NULL,
    closed_at BIGINT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (batch_id, sequence_no),
    UNIQUE (used_by_user_id, batch_id)
  )
`;

const USER_SELECT = `
  SELECT u.*, EXISTS (
    SELECT 1 FROM morai_beta_codes b WHERE b.used_by_user_id = u.id AND b.closed_at IS NULL
  ) AS beta_active FROM morai_users u
`;

function relayKeyContext(userId, keyId) {
  return Buffer.from(`morai-relay-user-key-v1:${userId}:${keyId}`);
}

// ---------- SQLite Adapter (zero-external-dependency local & test store) ----------
function createSqliteAdapter(dbPath) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS morai_users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      plan TEXT NOT NULL DEFAULT 'trial',
      expires_at INTEGER NOT NULL DEFAULT 0,
      max_hosts INTEGER NOT NULL DEFAULT 1,
      max_clients_per_host INTEGER NOT NULL DEFAULT 3,
      allow_turn INTEGER NOT NULL DEFAULT 1,
      key_id TEXT NOT NULL UNIQUE,
      key_hash TEXT NOT NULL,
      key_preview TEXT NOT NULL DEFAULT '',
      key_ciphertext TEXT DEFAULT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_morai_users_key_id ON morai_users(key_id);
    CREATE INDEX IF NOT EXISTS idx_morai_users_expires ON morai_users(expires_at);

    CREATE TABLE IF NOT EXISTS morai_redeem_codes (
      code TEXT PRIMARY KEY,
      plan TEXT NOT NULL DEFAULT 'pro',
      duration_days INTEGER NOT NULL DEFAULT 30,
      max_hosts_override INTEGER DEFAULT NULL,
      status TEXT NOT NULL DEFAULT 'unused',
      used_by_user_id TEXT DEFAULT NULL,
      used_at INTEGER DEFAULT NULL,
      batch_note TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_morai_redeem_status ON morai_redeem_codes(status);

    CREATE TABLE IF NOT EXISTS morai_payment_events (
      order_id TEXT PRIMARY KEY,
      provider TEXT NOT NULL DEFAULT 'custom',
      user_id TEXT NOT NULL,
      plan TEXT NOT NULL,
      duration_days INTEGER NOT NULL,
      amount_cents INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    ${BETA_CODES_SCHEMA};
  `);
  const hasKeyCiphertext = () => db.prepare('PRAGMA table_info(morai_users)').all()
    .some(column => column.name === 'key_ciphertext');
  if (!hasKeyCiphertext()) {
    try {
      db.exec('ALTER TABLE morai_users ADD COLUMN key_ciphertext TEXT DEFAULT NULL');
    } catch (error) {
      if (!hasKeyCiphertext()) throw error;
    }
  }

  return {
    kind: 'sqlite',
    async queryOne(sql, params = []) {
      return db.prepare(sql).get(...params) || null;
    },
    async queryAll(sql, params = []) {
      return db.prepare(sql).all(...params);
    },
    async execute(sql, params = []) {
      const res = db.prepare(sql).run(...params);
      return { affectedRows: Number(res.changes || 0) };
    },
    async close() {
      db.close();
    }
  };
}

// ---------- MySQL / PolarDB Adapter (Production Dual-Server Shared DB) ----------
async function createMySqlAdapter(mysqlConfig) {
  let ssl;
  if (mysqlConfig.sslCaFile) {
    const ca = readFileSync(mysqlConfig.sslCaFile, 'utf8');
    ssl = { ca, rejectUnauthorized: true, verifyIdentity: true, minVersion: 'TLSv1.2' };
  } else if (mysqlConfig.ssl) {
    ssl = { rejectUnauthorized: false };
  }
  const mysql = await import('mysql2/promise');
  const pool = mysql.createPool({
    host: mysqlConfig.host,
    port: Number(mysqlConfig.port || 3306),
    user: mysqlConfig.user,
    password: mysqlConfig.password,
    database: mysqlConfig.database,
    charset: 'utf8mb4',
    waitForConnections: true,
    connectionLimit: Number(mysqlConfig.connectionLimit || 10),
    enableKeepAlive: true,
    keepAliveInitialDelay: 15_000,
    ssl
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS morai_users (
      id VARCHAR(64) PRIMARY KEY,
      email VARCHAR(191) NOT NULL UNIQUE,
      display_name VARCHAR(64) NOT NULL DEFAULT '',
      password_hash VARCHAR(255) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      plan VARCHAR(32) NOT NULL DEFAULT 'trial',
      expires_at BIGINT NOT NULL DEFAULT 0,
      max_hosts INT NOT NULL DEFAULT 1,
      max_clients_per_host INT NOT NULL DEFAULT 3,
      allow_turn TINYINT(1) NOT NULL DEFAULT 1,
      key_id VARCHAR(32) NOT NULL UNIQUE,
      key_hash VARCHAR(64) NOT NULL,
      key_preview VARCHAR(64) NOT NULL DEFAULT '',
      key_ciphertext VARCHAR(255) DEFAULT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      last_login_at BIGINT NOT NULL DEFAULT 0,
      KEY idx_morai_users_expires (expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  const [columns] = await pool.query('SHOW COLUMNS FROM morai_users');
  if (!columns.some(column => column.Field === 'key_ciphertext')) {
    try {
      await pool.query('ALTER TABLE morai_users ADD COLUMN key_ciphertext VARCHAR(255) DEFAULT NULL');
    } catch (error) {
      if (error.code !== 'ER_DUP_FIELDNAME') throw error;
    }
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS morai_redeem_codes (
      code VARCHAR(32) PRIMARY KEY,
      plan VARCHAR(32) NOT NULL DEFAULT 'pro',
      duration_days INT NOT NULL DEFAULT 30,
      max_hosts_override INT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'unused',
      used_by_user_id VARCHAR(64) NULL,
      used_at BIGINT NULL,
      batch_note VARCHAR(128) NOT NULL DEFAULT '',
      created_at BIGINT NOT NULL,
      KEY idx_morai_redeem_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS morai_payment_events (
      order_id VARCHAR(128) PRIMARY KEY,
      provider VARCHAR(32) NOT NULL DEFAULT 'custom',
      user_id VARCHAR(64) NOT NULL,
      plan VARCHAR(32) NOT NULL,
      duration_days INT NOT NULL,
      amount_cents INT NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await pool.query(`${BETA_CODES_SCHEMA} ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  return {
    kind: 'mysql',
    async queryOne(sql, params = []) {
      const [rows] = await pool.execute(sql, params);
      return rows[0] || null;
    },
    async queryAll(sql, params = []) {
      const [rows] = await pool.execute(sql, params);
      return rows;
    },
    async execute(sql, params = []) {
      const [result] = await pool.execute(sql, params);
      return { affectedRows: Number(result.affectedRows || 0) };
    },
    async close() {
      await pool.end();
    }
  };
}

export async function createRelayAuthStore(options = {}) {
  const trialDays = Number.isFinite(Number(options.trialDays))
    ? Math.max(0, Number(options.trialDays))
    : Math.max(0, Number(process.env.TRIAL_DAYS ?? 3));
  const trialAllowTurn = typeof options.trialAllowTurn === 'boolean'
    ? options.trialAllowTurn
    : String(process.env.TRIAL_ALLOW_TURN ?? 'true').toLowerCase() !== 'false';
  const allowRegistration = typeof options.allowRegistration === 'boolean'
    ? options.allowRegistration
    : String(process.env.ALLOW_REGISTRATION ?? 'true').toLowerCase() !== 'false';

  const sqlitePath = options.sqlitePath || ':memory:';
  const encryptionSecret = options.keyEncryptionSecret || process.env.RELAY_KEY_ENCRYPTION_SECRET || process.env.RELAY_SESSION_SECRET;
  if (!encryptionSecret && (options.mysql?.host || sqlitePath !== ':memory:')) {
    throw new Error('订阅模式需要配置 RELAY_SESSION_SECRET 或 RELAY_KEY_ENCRYPTION_SECRET，以便重启后仍能查看中继密钥。');
  }
  const encryptionKey = createHmac('sha256', encryptionSecret || randomBytes(32))
    .update('morai-relay-user-key-encryption-v1').digest();

  let adapter;
  if (options.mysql?.host) {
    adapter = await createMySqlAdapter(options.mysql);
  } else {
    adapter = createSqliteAdapter(sqlitePath);
  }

  // Only the subscription service knows whether an order actually had a
  // positive amount. Do not infer payment from a plan name or a redemption.
  // The cohort contains no event stream, client information or conversation data.
  const day = 86400000;
  const time = options.metricsClock || Date.now;
  await adapter.execute(`CREATE TABLE IF NOT EXISTS morai_signup_metrics (
    user_id VARCHAR(64) PRIMARY KEY, signed_day BIGINT NOT NULL, trial INTEGER NOT NULL,
    connected INTEGER NOT NULL DEFAULT 0, d1 INTEGER NOT NULL DEFAULT 0,
    d7 INTEGER NOT NULL DEFAULT 0, d30 INTEGER NOT NULL DEFAULT 0
  )`);
  let cleanedDay = -1;
  async function pruneMetrics(today) {
    if (cleanedDay === today) return;
    await adapter.execute('DELETE FROM morai_signup_metrics WHERE signed_day <= ?', [today - 90]);
    cleanedDay = today;
  }
  const seen = new Map();
  async function ownerConnected(userId) {
    const today = Math.floor(time() / day);
    if (!userId || seen.get(userId) === today) return;
    await pruneMetrics(today);
    await adapter.execute(`UPDATE morai_signup_metrics SET connected = 1,
      d1 = CASE WHEN signed_day = ? THEN 1 ELSE d1 END,
      d7 = CASE WHEN signed_day = ? THEN 1 ELSE d7 END,
      d30 = CASE WHEN signed_day = ? THEN 1 ELSE d30 END
      WHERE user_id = ? AND signed_day <= ?`, [today - 1, today - 7, today - 30, userId, today]);
    seen.set(userId, today);
    if (seen.size > 5000) seen.delete(seen.keys().next().value);
  }
  async function signupMetrics(period = 90) {
    const days = [7, 30, 90].includes(Number(period)) ? Number(period) : 90;
    const today = Math.floor(time() / day);
    await pruneMetrics(today);
    const data = await adapter.queryOne(`SELECT COUNT(*) AS signups, SUM(m.connected) AS connected,
      SUM(m.trial) AS trials, COUNT(p.user_id) AS paid,
      SUM(CASE WHEN p.user_id IS NOT NULL THEN m.trial ELSE 0 END) AS converted,
      SUM(CASE WHEN signed_day < ? THEN 1 ELSE 0 END) AS n1,
      SUM(CASE WHEN signed_day < ? THEN d1 ELSE 0 END) AS r1,
      SUM(CASE WHEN signed_day < ? THEN 1 ELSE 0 END) AS n7,
      SUM(CASE WHEN signed_day < ? THEN d7 ELSE 0 END) AS r7,
      SUM(CASE WHEN signed_day < ? THEN 1 ELSE 0 END) AS n30,
      SUM(CASE WHEN signed_day < ? THEN d30 ELSE 0 END) AS r30
      FROM morai_signup_metrics m
      LEFT JOIN (SELECT DISTINCT user_id FROM morai_payment_events WHERE amount_cents > 0) p ON m.user_id = p.user_id
      WHERE signed_day > ? AND signed_day <= ?`, [
      today - 1, today - 1, today - 7, today - 7, today - 30, today - 30, today - days, today
    ]);
    return { days, ...Object.fromEntries(Object.entries(data).map(([key, value]) => [key, Number(value) || 0])) };
  }

  const shares = await createShareStore(adapter);
  const admin = await createAdminAuth(adapter);
  // Short-lived in-memory cache by keyId for ultra-fast relay checks + brief DB blip resilience
  const keyCache = new Map(); // keyId -> { user, cachedAt }
  const CACHE_TTL_MS = 10_000;

  function invalidateCache(keyId) {
    if (keyId) keyCache.delete(keyId);
    else keyCache.clear();
  }

  async function findByEmail(email) {
    const row = await adapter.queryOne(`${USER_SELECT} WHERE email = ?`, [String(email || '').trim().toLowerCase()]);
    return mapUserRow(row);
  }

  async function findById(id) {
    const row = await adapter.queryOne(`${USER_SELECT} WHERE id = ?`, [String(id || '')]);
    return mapUserRow(row);
  }

  async function findByKeyId(keyId, { useCache = true } = {}) {
    if (!KEY_ID_RE.test(String(keyId || ''))) return null;
    if (useCache) {
      const cached = keyCache.get(keyId);
      if (cached && !cached.user.betaActive && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
        return cached.user;
      }
    }
    const row = await adapter.queryOne(`${USER_SELECT} WHERE key_id = ?`, [keyId]);
    const user = mapUserRow(row);
    if (user) keyCache.set(keyId, { user, cachedAt: Date.now() });
    else keyCache.delete(keyId);
    return user;
  }

  function encryptRelayKey(userId, key) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
    cipher.setAAD(relayKeyContext(userId, key.keyId));
    const ciphertext = Buffer.concat([cipher.update(key.fullKey, 'utf8'), cipher.final()]);
    const encoded = [iv, cipher.getAuthTag(), ciphertext].map(part => part.toString('base64url'));
    return `${key.keyId}.${encoded.join('.')}`;
  }

  async function readUserRelayKey(userId) {
    const row = await adapter.queryOne(
      'SELECT status, key_id, key_ciphertext FROM morai_users WHERE id = ?', [userId]
    );
    if (!row) throw Object.assign(new Error('账号不存在，请重新登录。'), { status: 401 });
    if (row.status === 'suspended') {
      throw Object.assign(new Error('该账号已被暂停服务，请联系管理员。'), { status: 403 });
    }
    if (!row.key_ciphertext) return null;
    const [keyId, iv, tag, ciphertext] = row.key_ciphertext.split('.');
    // An older relay node can rotate the key without updating this column.
    if (keyId !== row.key_id) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(iv, 'base64url'), { authTagLength: 16 });
      decipher.setAAD(relayKeyContext(userId, keyId));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
    } catch {
      throw Object.assign(new Error('暂时无法读取中继密钥，请联系管理员。'), { status: 503 });
    }
  }

  async function registerUser({ email, password, displayName }) {
    if (!allowRegistration) {
      throw Object.assign(new Error('当前暂未开放自助注册，请联系管理员。'), { status: 403 });
    }
    const clean = validateRegistrationInput({ email, password, displayName });
    const existing = await findByEmail(clean.email);
    if (existing) {
      throw Object.assign(new Error('该邮箱已注册，请直接登录。'), { status: 409 });
    }

    const now = Date.now();
    const id = randomUUID();
    const key = generateUserRelayKey();
    const expiresAt = trialDays > 0 ? now + trialDays * 86_400_000 : 0;
    const ent = buildPlanEntitlement('trial', { allowTurn: trialAllowTurn });

    await adapter.execute(
      `INSERT INTO morai_users
       (id, email, display_name, password_hash, status, plan, expires_at, max_hosts, max_clients_per_host, allow_turn, key_id, key_hash, key_preview, key_ciphertext, created_at, updated_at, last_login_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, clean.email, clean.displayName, hashPassword(clean.password),
        ent.plan, expiresAt, ent.maxHosts, ent.maxClientsPerHost, ent.allowTurn ? 1 : 0,
        key.keyId, key.keyHash, key.keyPreview, encryptRelayKey(id, key), now, now, now
      ]
    );

    try {
      const today = Math.floor(time() / day);
      await pruneMetrics(today);
      await adapter.execute('INSERT INTO morai_signup_metrics (user_id, signed_day, trial) VALUES (?, ?, ?)',
        [id, today, trialDays > 0 ? 1 : 0]);
    } catch { /* Statistics must not prevent registration. */ }
    const user = await findById(id);
    return { user, relayKey: key.fullKey };
  }

  async function loginUser({ email, password }) {
    const normEmail = String(email || '').trim().toLowerCase();
    const user = await findByEmail(normEmail);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      throw Object.assign(new Error('邮箱或密码不正确。'), { status: 401 });
    }
    if (user.status === 'suspended') {
      throw Object.assign(new Error('该账号已被暂停服务，请联系管理员。'), { status: 403 });
    }
    const now = Date.now();
    await adapter.execute('UPDATE morai_users SET last_login_at = ? WHERE id = ?', [now, user.id]);
    user.lastLoginAt = now;
    invalidateCache(user.keyId);
    return user;
  }

  async function rotateUserKey(userId) {
    const existing = await findById(userId);
    if (!existing) throw Object.assign(new Error('用户不存在。'), { status: 404 });
    if (existing.status === 'suspended') {
      throw Object.assign(new Error('该账号已被暂停服务，请联系管理员。'), { status: 403 });
    }
    const oldKeyId = existing.keyId;
    const key = generateUserRelayKey();
    const now = Date.now();
    const result = await adapter.execute(
      `UPDATE morai_users SET key_id = ?, key_hash = ?, key_preview = ?, key_ciphertext = ?, updated_at = ?
       WHERE id = ? AND key_id = ? AND status <> 'suspended'`,
      [key.keyId, key.keyHash, key.keyPreview, encryptRelayKey(userId, key), now, userId, oldKeyId]
    );
    if (result.affectedRows === 0) {
      throw Object.assign(new Error('账号状态或密钥已更新，请刷新页面后重试。'), { status: 409 });
    }
    invalidateCache(oldKeyId);
    invalidateCache(key.keyId);
    const updated = await findById(userId);
    return { user: updated, relayKey: key.fullKey, oldKeyId };
  }

  async function createRedeemCodes({ plan = 'pro', durationDays = 30, count = 1, maxHostsOverride = null, batchNote = '' }) {
    if (!PLANS[plan]) throw Object.assign(new Error('无效的套餐类型。'), { status: 400 });
    const days = Math.max(1, Math.min(3650, Math.round(Number(durationDays) || 30)));
    const qty = Math.max(1, Math.min(100, Math.round(Number(count) || 1)));
    const maxHosts = maxHostsOverride != null && Number(maxHostsOverride) > 0 ? Math.round(Number(maxHostsOverride)) : null;
    const note = String(batchNote || '').trim().slice(0, 120);
    const now = Date.now();
    const codes = [];
    for (let i = 0; i < qty; i++) {
      const code = generateRedeemCode();
      await adapter.execute(
        `INSERT INTO morai_redeem_codes (code, plan, duration_days, max_hosts_override, status, batch_note, created_at)
         VALUES (?, ?, ?, ?, 'unused', ?, ?)`,
        [code, plan, days, maxHosts, note, now]
      );
      codes.push({ code, plan, durationDays: days, maxHostsOverride: maxHosts, batchNote: note, createdAt: now });
    }
    return codes;
  }

  async function listRedeemCodes({ status = '', limit = 100 } = {}) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 100));
    const rows = status
      ? await adapter.queryAll(`SELECT * FROM morai_redeem_codes WHERE status = ? ORDER BY created_at DESC LIMIT ${cap}`, [status])
      : await adapter.queryAll(`SELECT * FROM morai_redeem_codes ORDER BY created_at DESC LIMIT ${cap}`);
    return rows.map(r => ({
      code: r.code,
      plan: r.plan,
      planLabel: (PLANS[r.plan] || PLANS.pro).label,
      durationDays: Number(r.duration_days),
      maxHostsOverride: r.max_hosts_override != null ? Number(r.max_hosts_override) : null,
      status: r.status,
      usedByUserId: r.used_by_user_id || null,
      usedAt: r.used_at ? Number(r.used_at) : null,
      batchNote: r.batch_note || '',
      createdAt: Number(r.created_at)
    }));
  }

  async function listBetaBatches() {
    const rows = await adapter.queryAll(`
      SELECT batch_id, COUNT(*) AS total, COUNT(used_at) AS used, MAX(closed_at) AS closed_at
      FROM morai_beta_codes GROUP BY batch_id ORDER BY MAX(created_at) DESC LIMIT 100
    `);
    return rows.map(row => ({
      batchId: row.batch_id,
      count: Number(row.total),
      used: Number(row.used),
      closedAt: row.closed_at == null ? null : Number(row.closed_at)
    }));
  }

  async function listBetaCodes(batchId) {
    if (!BETA_BATCH_RE.test(String(batchId || ''))) {
      throw Object.assign(new Error('公测批次编号无效。'), { status: 400 });
    }
    const rows = await adapter.queryAll(
      'SELECT code, used_at, closed_at FROM morai_beta_codes WHERE batch_id = ? ORDER BY sequence_no',
      [batchId]
    );
    return rows.map(row => ({
      code: row.code,
      status: row.closed_at != null ? 'closed' : row.used_at != null ? 'used' : 'unused'
    }));
  }

  async function createBetaCodes({ batchId, count = 100 }) {
    if (!Number.isInteger(count) || count < 1 || count > 100) {
      throw Object.assign(new Error('每个批次可生成 1 到 100 个公测码。'), { status: 400 });
    }
    let codes = await listBetaCodes(batchId);
    if (!codes.length) {
      const now = Date.now();
      const values = Array.from({ length: count }, (_, index) => [
        batchId, index + 1, generateRedeemCode().replace('MORAI-', 'MORAI-BETA-'), now
      ]);
      try {
        await adapter.execute(
          `INSERT INTO morai_beta_codes (batch_id, sequence_no, code, created_at)
           VALUES ${values.map(() => '(?, ?, ?, ?)').join(', ')}`,
          values.flat()
        );
      } catch (error) {
        // The same batch may have been created by another node while this request was in flight.
        codes = await listBetaCodes(batchId);
        if (!codes.length) throw error;
      }
      if (!codes.length) codes = await listBetaCodes(batchId);
    }
    if (codes.length !== count || codes.some(code => code.status === 'closed')) {
      throw Object.assign(new Error('该公测批次已结束，或生成数量与原批次不一致。'), { status: 409 });
    }
    return codes;
  }

  async function closeBetaBatch(batchId) {
    if (!(await listBetaCodes(batchId)).length) {
      throw Object.assign(new Error('找不到该公测批次。'), { status: 404 });
    }
    await adapter.execute('UPDATE morai_beta_codes SET closed_at = ? WHERE batch_id = ? AND closed_at IS NULL',
      [Date.now(), batchId]);
    invalidateCache();
  }

  async function redeemBetaCode(user, code) {
    const row = await adapter.queryOne(
      'SELECT batch_id FROM morai_beta_codes WHERE code = ?', [code]
    );
    if (!row) throw Object.assign(new Error('公测码不存在，请核对后重试。'), { status: 404 });

    let claimed;
    try {
      claimed = await adapter.execute(
        `UPDATE morai_beta_codes SET used_by_user_id = ?, used_at = ?
         WHERE code = ? AND used_by_user_id IS NULL AND closed_at IS NULL`,
        [user.id, Date.now(), code]
      );
    } catch (error) {
      const used = await adapter.queryOne(
        'SELECT code FROM morai_beta_codes WHERE used_by_user_id = ? AND batch_id = ?', [user.id, row.batch_id]
      );
      if (!used) throw error;
      throw Object.assign(new Error('该账号已兑换过这一批次的公测码。'), { status: 409 });
    }
    if (claimed.affectedRows !== 1) {
      throw Object.assign(new Error('该公测码已兑换，或所属公测批次已结束。'), { status: 409 });
    }
    invalidateCache(user.keyId);
    return {
      user: await findById(user.id),
      redeemed: { code, plan: 'beta', durationDays: null, expiresAt: null }
    };
  }

  async function redeemCodeForUser(userId, rawCode) {
    const candidate = String(rawCode || '').trim().toUpperCase();
    const betaCode = BETA_CODE_RE.test(candidate);
    const code = betaCode ? candidate : normalizeRedeemCode(rawCode);
    if (!code) throw Object.assign(new Error('卡密格式无效，请检查后重试。'), { status: 400 });
    const user = await findById(userId);
    if (!user) throw Object.assign(new Error('用户不存在。'), { status: 404 });
    if (user.status === 'suspended') {
      throw Object.assign(new Error('该账号已被暂停服务，无法兑换卡密。'), { status: 403 });
    }
    if (betaCode) return redeemBetaCode(user, code);

    const row = await adapter.queryOne('SELECT * FROM morai_redeem_codes WHERE code = ?', [code]);
    if (!row) throw Object.assign(new Error('卡密不存在，请核对是否输入错误。'), { status: 404 });
    if (row.status !== 'unused') throw Object.assign(new Error('该卡密已被使用或作废。'), { status: 409 });

    const now = Date.now();
    // Atomic single-use claim prevents concurrent double-spend across dual servers
    const claimed = await adapter.execute(
      "UPDATE morai_redeem_codes SET status = 'used', used_by_user_id = ?, used_at = ? WHERE code = ? AND status = 'unused'",
      [userId, now, code]
    );
    if (claimed.affectedRows !== 1) {
      throw Object.assign(new Error('该卡密已被使用。'), { status: 409 });
    }

    const days = Number(row.duration_days || 30);
    const baseTime = Math.max(now, user.expiresAt || 0);
    const nextExpires = baseTime + days * 86_400_000;
    const ent = buildPlanEntitlement(row.plan, {
      maxHosts: row.max_hosts_override != null ? Number(row.max_hosts_override) : undefined
    });

    await adapter.execute(
      'UPDATE morai_users SET plan = ?, expires_at = ?, max_hosts = ?, max_clients_per_host = ?, allow_turn = ?, updated_at = ? WHERE id = ?',
      [ent.plan, nextExpires, ent.maxHosts, ent.maxClientsPerHost, ent.allowTurn ? 1 : 0, now, userId]
    );
    invalidateCache(user.keyId);
    return {
      user: await findById(userId),
      redeemed: { code, plan: ent.plan, durationDays: days, expiresAt: nextExpires }
    };
  }

  async function applyPaymentOrder({ orderId, provider = 'custom', email, userId, plan = 'pro', durationDays = 30, amountCents = 0 }) {
    const cleanOrderId = String(orderId || '').trim();
    if (!cleanOrderId || cleanOrderId.length > 120) {
      throw Object.assign(new Error('订单号无效。'), { status: 400 });
    }
    const existing = await adapter.queryOne('SELECT * FROM morai_payment_events WHERE order_id = ?', [cleanOrderId]);
    if (existing) {
      const user = await findById(existing.user_id);
      return { duplicate: true, user };
    }
    const user = userId ? await findById(userId) : await findByEmail(email);
    if (!user) throw Object.assign(new Error('找不到订单对应的用户账号。'), { status: 404 });

    const now = Date.now();
    const days = Math.max(1, Math.min(3650, Math.round(Number(durationDays) || 30)));
    const ent = buildPlanEntitlement(plan);
    await adapter.execute(
      'INSERT INTO morai_payment_events (order_id, provider, user_id, plan, duration_days, amount_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [cleanOrderId, String(provider).slice(0, 32), user.id, ent.plan, days, Math.max(0, Math.round(Number(amountCents) || 0)), now]
    );

    const nextExpires = Math.max(now, user.expiresAt || 0) + days * 86_400_000;
    await adapter.execute(
      'UPDATE morai_users SET plan = ?, expires_at = ?, max_hosts = ?, max_clients_per_host = ?, allow_turn = ?, updated_at = ? WHERE id = ?',
      [ent.plan, nextExpires, ent.maxHosts, ent.maxClientsPerHost, ent.allowTurn ? 1 : 0, now, user.id]
    );
    invalidateCache(user.keyId);
    return { duplicate: false, user: await findById(user.id) };
  }

  async function adminUpdateUser(userId, patch = {}) {
    const user = await findById(userId);
    if (!user) throw Object.assign(new Error('用户不存在。'), { status: 404 });
    const now = Date.now();
    const nextStatus = ['active', 'suspended'].includes(patch.status) ? patch.status : user.status;
    const planId = PLANS[patch.plan] ? patch.plan : user.plan;
    const ent = buildPlanEntitlement(planId, {
      maxHosts: patch.maxHosts !== undefined ? Number(patch.maxHosts) : (patch.plan && patch.plan !== user.plan ? undefined : user.maxHosts),
      maxClientsPerHost: patch.maxClientsPerHost !== undefined ? Number(patch.maxClientsPerHost) : (patch.plan && patch.plan !== user.plan ? undefined : user.maxClientsPerHost),
      allowTurn: typeof patch.allowTurn === 'boolean' ? patch.allowTurn : user.allowTurn
    });
    let nextExpires = user.expiresAt;
    if (patch.addDays !== undefined && Number.isFinite(Number(patch.addDays))) {
      const addMs = Number(patch.addDays) * 86_400_000;
      nextExpires = Math.max(now, user.expiresAt || 0) + addMs;
    } else if (patch.expiresAt !== undefined && Number.isFinite(Number(patch.expiresAt))) {
      nextExpires = Math.max(0, Number(patch.expiresAt));
    }
    await adapter.execute(
      'UPDATE morai_users SET status = ?, plan = ?, expires_at = ?, max_hosts = ?, max_clients_per_host = ?, allow_turn = ?, updated_at = ? WHERE id = ?',
      [nextStatus, ent.plan, nextExpires, ent.maxHosts, ent.maxClientsPerHost, ent.allowTurn ? 1 : 0, now, userId]
    );
    invalidateCache(user.keyId);
    return findById(userId);
  }

  async function listUsers({ search = '', limit = 100 } = {}) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 100));
    const q = String(search || '').trim().toLowerCase();
    const rows = q
      ? await adapter.queryAll(
          `${USER_SELECT} WHERE LOWER(email) LIKE ? OR LOWER(display_name) LIKE ? OR key_id LIKE ? ORDER BY created_at DESC LIMIT ${cap}`,
          [`%${q}%`, `%${q}%`, `%${q}%`]
        )
      : await adapter.queryAll(`${USER_SELECT} ORDER BY created_at DESC LIMIT ${cap}`);
    return rows.map(row => publicUserView(mapUserRow(row)));
  }

  return {
    backend: adapter.kind,
    shares,
    admin,
    trialDays,
    allowRegistration,
    findByEmail,
    findById,
    findByKeyId,
    registerUser,
    loginUser,
    readUserRelayKey,
    rotateUserKey,
    createRedeemCodes,
    listRedeemCodes,
    createBetaCodes,
    listBetaCodes,
    listBetaBatches,
    closeBetaBatch,
    redeemCodeForUser,
    applyPaymentOrder,
    adminUpdateUser,
    signupMetrics, ownerConnected,
    listUsers,
    invalidateCache,
    close: () => adapter.close()
  };
}
