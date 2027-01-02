import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const random = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const isSecret = value => typeof value === 'string' && /^[\w-]{43}$/.test(value);
const fail = (message, status = 400) => { throw Object.assign(Error(message), { status }); };
const expired = () => fail('设置入口无效、已使用或已过期，请从服务器重新生成。', 403);
const cleanName = name => typeof name === 'string' ? name.trim().normalize('NFKC') : '';
const validPassword = password => typeof password === 'string' && password.length <= 256 && Array.from(password).length >= 15 && password.trim();
export const adminLifetime = 86400;

// Asynchronous, bounded work: the same Node process forwards live relay traffic.
let pending = 0;
async function key(password, salt) {
  if (pending >= 2) fail('登录请求较多，请稍后重试。', 429);
  pending++;
  try {
    return await derive(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 });
  } finally { pending--; }
}
async function passwordHash(password) {
  const salt = randomBytes(16);
  return 'scrypt-v1$' + salt.toString('hex') + '$' + (await key(password, salt)).toString('hex');
}
async function matches(password, stored) {
  if (typeof password !== 'string' || password.length > 256 || !stored) return false;
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt-v1' || !/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{128}$/.test(hash)) return false;
  return timingSafeEqual(await key(password, Buffer.from(salt, 'hex')), Buffer.from(hash, 'hex'));
}

export async function createAdminAuth(db) {
  const mysql = db.kind === 'mysql';
  const suffix = mysql ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';
  await db.execute('CREATE TABLE IF NOT EXISTS morai_admin_account (' +
    'id INTEGER PRIMARY KEY, username VARCHAR(48), password_hash VARCHAR(255), revision INTEGER NOT NULL DEFAULT 0,' +
    ' setup_hash CHAR(64), setup_until BIGINT, changed_at BIGINT)' + suffix);
  await db.execute('CREATE TABLE IF NOT EXISTS morai_admin_sessions (' +
    'session_hash CHAR(64) PRIMARY KEY, revision INTEGER NOT NULL, expires_at BIGINT NOT NULL)' + suffix);
  await db.execute((mysql ? 'INSERT IGNORE' : 'INSERT OR IGNORE') + ' INTO morai_admin_account (id) VALUES (1)');
  const account = () => db.queryOne('SELECT * FROM morai_admin_account WHERE id=1');

  // Server console only. Issuing a recovery link does not sign anyone out
  // or change the existing credentials. Only a successful redemption does.
  async function issueSetup(recover = false) {
    const ticket = random();
    const until = Date.now() + (recover ? 30 * 60000 : 24 * 3600000);
    const result = await db.execute('UPDATE morai_admin_account SET setup_hash=?,setup_until=? WHERE id=1' +
      (recover ? '' : ' AND password_hash IS NULL'), [digest(ticket), until]);
    if (!result.affectedRows) fail('已设置管理员。如需找回账号，请使用 --recover。', 409);
    return { ticket, until };
  }

  async function session(token) {
    if (!isSecret(token)) return null;
    return db.queryOne('SELECT a.username,a.revision FROM morai_admin_account a JOIN morai_admin_sessions s ON s.revision=a.revision' +
      ' WHERE a.id=1 AND s.session_hash=? AND s.expires_at>?', [digest(token), Date.now()]);
  }
  async function begin(revision, username) {
    const token = random();
    const now = Date.now();
    await db.execute('DELETE FROM morai_admin_sessions WHERE expires_at<=? OR revision<?', [now, revision]);
    const result = await db.execute('INSERT INTO morai_admin_sessions (session_hash,revision,expires_at)' +
      ' SELECT ?,revision,? FROM morai_admin_account WHERE id=1 AND revision=?', [digest(token), now + adminLifetime * 1000, revision]);
    if (!result.affectedRows) fail('账号已变更，请重新登录。', 401);
    return { token, username };
  }
  async function logout(token) {
    if (isSecret(token)) await db.execute('DELETE FROM morai_admin_sessions WHERE session_hash=?', [digest(token)]);
  }

  async function login(input) {
    const row = await account();
    const name = cleanName(input?.username);
    if (!name || name.length > 48 || !await matches(input?.password, row.password_hash) ||
        row.username.toLowerCase() !== name.toLowerCase()) fail('管理员账号或密码不正确。', 401);
    return begin(row.revision, row.username);
  }

  async function setCredentials(input, current) {
    const row = await account();
    const initial = current === undefined;
    if (initial) {
      if (!isSecret(input?.ticket) || row.setup_hash !== digest(input.ticket) || row.setup_until <= Date.now()) expired();
    } else if (!current || current.revision !== row.revision || !await matches(input?.currentPassword, row.password_hash)) {
      fail('当前密码不正确，请重新输入。', 403);
    }
    const username = cleanName(input?.username);
    const password = input?.password;
    if (!/^[\p{L}\p{N}_.@-]{3,48}$/u.test(username)) fail('管理员账号需为 3 至 48 个字符，可使用中英文、数字及 _ . @ -');
    if (!validPassword(password)) fail('密码需为 15 至 256 个字符，建议使用容易记住的长口令。');
    const hash = await passwordHash(password);
    const now = Date.now();
    const result = await db.execute('UPDATE morai_admin_account SET username=?,password_hash=?,revision=revision+1,' +
      'setup_hash=NULL,setup_until=NULL,changed_at=? WHERE id=1 AND revision=?' +
      (initial ? ' AND setup_hash=? AND setup_until>?' : ''),
    [username, hash, now, row.revision, ...(initial ? [digest(input.ticket), now] : [])]);
    if (!result.affectedRows) {
      if (initial) expired();
      fail('管理员账号已变更，请重新登录。', 401);
    }
    return begin(Number(row.revision) + 1, username);
  }
  return { issueSetup, login, logout, session, setup: input => setCredentials(input),
    change: (input, current) => setCredentials(input, current || null) };
}
