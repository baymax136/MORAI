import { createHash } from 'node:crypto';
import { defaultShareWords, sharePolicy } from '../lib/share-policy.mjs';

const fail = (message, status = 400) => { throw Object.assign(Error(message), { status }); };
const stateSql = "CASE WHEN s.status IN ('active','disabled') AND s.expires_at<=? THEN 'expired' ELSE s.status END";

// Only public metadata belongs here. The URL fragment, guest grant, local
// paths, selected messages and the visitor's raw browser ID never go to SQL.
export async function createShareStore(db) {
  const mysql = db.kind === 'mysql';
  const insert = mysql ? 'INSERT IGNORE' : 'INSERT OR IGNORE';
  const binary = mysql ? ' CHARACTER SET ascii COLLATE ascii_bin' : '';
  const suffix = mysql ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';
  await db.execute('CREATE TABLE IF NOT EXISTS morai_shares (' +
    'id VARCHAR(32)' + binary + ' PRIMARY KEY, user_id VARCHAR(64) NOT NULL, host_id VARCHAR(128)' + binary +
    ' NOT NULL, node_id VARCHAR(191) NOT NULL, title VARCHAR(80) NOT NULL, kind VARCHAR(16) NOT NULL,' +
    ' created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, status VARCHAR(16) NOT NULL, reason VARCHAR(200),' +
    ' changed_at BIGINT, opens BIGINT DEFAULT 0, last_at BIGINT, up_bytes BIGINT DEFAULT 0, down_bytes BIGINT DEFAULT 0,' +
    ' live_bps BIGINT DEFAULT 0, online_count INTEGER DEFAULT 0, sample_at BIGINT DEFAULT 0' +
    (mysql ? ', INDEX share_host(host_id,user_id,status), INDEX share_time(created_at)' : '') + ')' + suffix);
  if (!mysql) {
    await db.execute('CREATE INDEX IF NOT EXISTS share_host ON morai_shares(host_id,user_id,status)');
    await db.execute('CREATE INDEX IF NOT EXISTS share_time ON morai_shares(created_at)');
  }
  await db.execute('CREATE TABLE IF NOT EXISTS morai_share_visitors (share_id VARCHAR(32)' + binary +
    ' NOT NULL, visitor_hash CHAR(64) NOT NULL, PRIMARY KEY (share_id, visitor_hash))' + suffix);
  await db.execute('CREATE TABLE IF NOT EXISTS morai_share_policy (id INTEGER PRIMARY KEY, phrases TEXT NOT NULL)' + suffix);
  await db.execute(insert + ' INTO morai_share_policy(id,phrases) VALUES(1,?)', [JSON.stringify(defaultShareWords)]);

  async function words() {
    return JSON.parse((await db.queryOne('SELECT phrases FROM morai_share_policy WHERE id=1')).phrases);
  }

  async function setWords(input) {
    if (!Array.isArray(input)) fail('请提供敏感词列表。');
    const policy = sharePolicy(input);
    await db.execute('UPDATE morai_share_policy SET phrases=? WHERE id=1', [JSON.stringify(policy.words)]);
    return policy.words;
  }

  async function states(ids) {
    if (!ids.length) return [];
    return db.queryAll('SELECT s.id,' + stateSql + ' AS state FROM morai_shares s WHERE s.id IN (' +
      ids.map(() => '?').join(',') + ')', [Date.now(), ...ids]);
  }

  async function register(host, node, links, policy) {
    const owner = [host.ownerUserId, host.hostId, node];
    const ids = links.map(item => item.id);
    // A full listing reconciles offline revocations. A socket disconnect on
    // its own is not a revocation. Never overwrite a terminal or disabled row.
    await db.execute("UPDATE morai_shares SET status='revoked',changed_at=? WHERE user_id=? AND host_id=? AND node_id=?" +
      " AND status IN ('active','disabled') AND expires_at>?" +
      (ids.length ? ' AND id NOT IN (' + ids.map(() => '?').join(',') + ')' : ''), [Date.now(), ...owner, Date.now(), ...ids]);
    const result = [];
    for (const item of links) {
      const { id, title, kind, createdAt, expiresAt } = item;
      const blocked = policy.matches(title);
      await db.execute(insert + ' INTO morai_shares(id,user_id,host_id,node_id,title,kind,created_at,expires_at,status)' +
        ' VALUES(?,?,?,?,?,?,?,?,?)', [id, ...owner, title, kind, createdAt, expiresAt, blocked ? 'disabled' : 'active']);
      const row = await db.queryOne('SELECT s.*,' + stateSql + ' AS state FROM morai_shares s WHERE id=?', [Date.now(), id]);
      if (!row || row.user_id !== owner[0] || row.host_id !== owner[1] || row.node_id !== node ||
          row.kind !== kind || row.title !== title || Number(row.expires_at) !== expiresAt || Number(row.created_at) !== createdAt) {
        result.push({ id, state: 'terminated' });
        continue;
      }
      if (blocked && row.state === 'active') {
        await db.execute("UPDATE morai_shares SET status='disabled',reason=?,changed_at=? WHERE id=? AND status='active'",
          ['标题命中敏感词', Date.now(), id]);
        row.state = 'disabled';
      }
      result.push({ id, state: row.state });
    }
    return result;
  }

  async function update(input) {
    const { id, action, reason = '' } = input || {};
    const state = new Map([['disable', 'disabled'], ['enable', 'active'], ['terminate', 'terminated']]).get(action);
    if (!state || typeof id !== 'string' || !/^[\w-]{32}$/.test(id) ||
        typeof reason !== 'string' || reason.length > 200) fail('请核对分享编号、操作和原因。');
    if (action === 'enable') {
      const row = await db.queryOne('SELECT title FROM morai_shares WHERE id=?', [id]);
      if (row && sharePolicy(await words()).matches(row.title)) fail('标题命中当前敏感词，无法恢复。', 409);
    }
    const before = action === 'enable' ? "('disabled')" : action === 'disable' ? "('active')" : "('active','disabled')";
    const now = Date.now();
    const result = await db.execute('UPDATE morai_shares SET status=?,reason=?,changed_at=? WHERE id=? AND expires_at>? AND status IN ' + before,
      [state, reason.trim(), now, id, now]);
    if (!result.affectedRows) fail('分享不存在、已结束或状态已改变，请刷新。', 409);
    return { id, state };
  }

  async function opened(id, visitorId) {
    const digest = createHash('sha256').update(id + ':' + visitorId).digest('hex');
    const now = Date.now();
    const changed = await db.execute("UPDATE morai_shares SET opens=opens+1,last_at=? WHERE id=? AND status='active' AND expires_at>?", [now, id, now]);
    if (!changed.affectedRows) return false;
    await db.execute(insert + ' INTO morai_share_visitors(share_id,visitor_hash) VALUES(?,?)', [id, digest]);
    return true;
  }

  async function sample(id, up, down, online, bps, now) {
    await db.execute('UPDATE morai_shares SET up_bytes=up_bytes+?,down_bytes=down_bytes+?,online_count=?,live_bps=?,sample_at=? WHERE id=?',
      [up, down, online, bps, now, id]);
  }

  async function list({ search = '', state = '', page = 1 } = {}) {
    const offset = (Math.max(1, Math.min(1000000, Math.trunc(+page) || 1)) - 1) * 30;
    const now = Date.now();
    const q = search.trim().slice(0, 128);
    const rows = await db.queryAll('SELECT s.*,u.email,' + stateSql + ' AS state,' +
      ' (SELECT COUNT(*) FROM morai_share_visitors v WHERE v.share_id=s.id) AS visitors' +
      ' FROM morai_shares s LEFT JOIN morai_users u ON u.id=s.user_id WHERE 1=1' +
      (state ? ' AND (' + stateSql + ')=?' : '') +
      (q ? ' AND (INSTR(s.id,?)>0 OR INSTR(LOWER(s.title),LOWER(?))>0 OR INSTR(LOWER(u.email),LOWER(?))>0)' : '') +
      ' ORDER BY s.created_at DESC,s.id LIMIT 31 OFFSET ' + offset,
    [now, ...(state ? [now, state] : []), ...(q ? [q, q, q] : [])]);
    return { more: rows.length > 30, shares: rows.slice(0, 30).map(row => {
      const recent = row.state === 'active' && now - Number(row.sample_at) < 10000;
      return { id: row.id, title: row.title, kind: row.kind, state: row.state, reason: row.reason || '',
        email: row.email || '', node: row.node_id, createdAt: +row.created_at, expiresAt: +row.expires_at,
        changedAt: +row.changed_at, lastAt: +row.last_at, opens: +row.opens, visitors: +row.visitors,
        upBytes: +row.up_bytes, downBytes: +row.down_bytes,
        online: recent ? +row.online_count : 0, bps: recent ? +row.live_bps : 0 };
    }) };
  }
  return { words, setWords, register, update, states, opened, sample, list };
}
