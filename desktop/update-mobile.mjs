import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { androidChunk, androidInfo } from './update-android.mjs';
import { createPeerTransport, digestOf, forceRemaining, publicReport, readTargets, validOffer } from './update-channel.mjs';
import { readRecord, writeRecord } from './update-storage.mjs';

export const mobileRoute = '/api/configuration/desktop-updates/mobile';
const single = ['source-device', 'official-device'];
const channels = ['source', 'official', 'retry', 'force', ...single];
const phases = ['idle', 'checking', 'receiving', 'waiting', 'installing', 'confirm', 'done', 'error', 'skipped'];
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).every(k => keys.includes(k));
const uid = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);

// This opaque identifier changes on re-creation, even with the same publisher.
// It is never accepted as a credential.
export function mobileGroup(group) {
  return digestOf(['mobile-v1', group.hostId, group.trusted, group.token].join('/'));
}

// Bind an opaque selection to this group, device and its current assignment.
const selection = (group, id, batch) => digestOf([group, id, batch || ''].join('/'));
function androidId(group, phone) {
  if (!uid(phone)) throw Error('Android 设备标识无效。');
  return 'android-' + digestOf(group + '/' + phone);
}

const pageVersion = /^\d{1,6}\.\d{1,6}\.\d{1,6}-\d{8}$/;
const pageLabels = { loaded: '已加载', verified: '已核对官网', checking: '正在检查', pending: '待启用',
  failed: '检查失败，继续使用原页面', rollback: '已回退' };
function reportedPage(page, reportedAt) {
  if (page === undefined) return;
  if (!exact(page, ['version', 'pending', 'status']) || typeof page.version !== 'string' ||
      !pageVersion.test(page.version) || typeof page.status !== 'string' || !Object.hasOwn(pageLabels, page.status) ||
      typeof page.pending !== 'string' || (page.status === 'pending'
        ? !pageVersion.test(page.pending) || page.pending === page.version : page.pending !== '')) {
    throw Error('Android 页面状态无效。');
  }
  const { version, pending, status } = page;
  const summary = '页面 ' + version + ' · ' + pageLabels[status] + (pending ? ' ' + pending : '');
  return { version, pending, status, reportedAt, summary };
}

function reportAndroid(path, request, deviceId, batch, now) {
  const members = readRecord(path, []).filter(item => item.deviceId !== deviceId);
  if (request.action !== 'leave') {
    const report = request.report;
    if (!exact(report, ['name', 'version', 'phase', 'detail', 'progress', 'batch', 'supportsForce', 'targeting', 'page']) ||
        !phases.includes(report.phase) || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(report.version) ||
        (report.batch && report.batch !== batch) || members.filter(item => item.android).length >= 10) {
      throw Error('Android 状态已过期或无效，请刷新。');
    }
    const row = publicReport({ ...report, platform: 'Android' });
    const page = reportedPage(report.page, now);
    members.push({ ...row, ...(page && { page }), android: true, targeting: report.targeting === true, deviceId, seen: now });
  }
  writeRecord(path, members);
  return deviceId;
}

function visible(item, online, publisher = false) {
  const row = publicReport(item);
  // Native installer errors can contain local paths. The full diagnostic
  // stays in the desktop window.
  if (row.phase === 'error' && !item.android) row.detail = '请在这台电脑的多电脑更新中查看原因。';
  return { ...row, publisher, android: item.android === true, online, ...(item.android && item.page && { page: item.page }) };
}

// A single, short-lived mailbox. Only the desktop launcher can consume it.
// The web process never opens the signing key or accepts an upload, filesystem
// path, installer URL or group invitation.
export function createMobileUpdates({ dir, dataDir, now = Date.now, transport = createPeerTransport(dataDir) }) {
  const policy = () => readRecord(join(dir, 'group.json'));
  const membersPath = join(dir, 'members.json');
  const offerPath = join(dir, 'offer.json');
  let heartbeat, pending, error;
  function expire(group) {
    if (pending && (pending.group !== group || pending.until <= now())) {
      if (pending.group === group) error = { group, at: now(), text: '发起端未及时确认，请查看最新批次后重试。' };
      pending = null;
    }
  }
  function desktop(input) {
    const config = policy();
    if (config?.role !== 'publisher' || config.mobile !== true || input?.group !== mobileGroup(config)) {
      pending = heartbeat = error = null;
      return {};
    }
    const { group, result } = input;
    expire(group);
    heartbeat = { group, at: now(), self: publicReport(input.self), active: input.active === true, targeting: input.targeting === true,
      canForce: input.canForce === true, forcing: input.forcing === true };
    if (pending?.action.startsWith('source') && !pending.taken && pending.source !== config.source) {
      pending = null;
      error = { group, at: now(), text: '发起端已切换源码目录，请重新确认。' };
    }
    if (pending && result?.id === pending.id) {
      if (!result.ok) error = { group, at: now(), text: pending.action === 'force'
        ? '未能强制更新，请刷新并检查当前批次和设备状态。' : '发起端未能发布，请检查桌面版的更新设置和源码目录。' };
      pending = null;
    }
    if (!pending || pending.taken) return {};
    pending.taken = true;
    return { command: { action: pending.action, group, batch: pending.batch, target: pending.target, id: pending.id, until: pending.until } };
  }
  function publisher(request) {
    const config = policy();
    if (config?.role !== 'publisher') throw Error('此电脑不是更新发起端。');
    const action = request?.action;
    if (config.mobile !== true) {
      if (action === 'status') return { state: 'disabled' };
      throw Error('请先在更新发起端允许手机更新。');
    }
    const group = mobileGroup(config);
    if (action !== 'status' && request.group !== group) throw Error('更新组已改变，请重新确认。');
    expire(group);
    const offer = readRecord(offerPath);
    const current = validOffer(offer) ? offer : null;
    const batch = current?.batch || '';
    const targets = readTargets(dir);
    const phone = request.phone !== undefined ? androidId(group, request.phone) : null;
    const assigned = phone && targets[phone];
    const phoneBatch = assigned?.batch || batch;
    const online = heartbeat?.group === group && now() - heartbeat.at < 15000;
    const targeting = Boolean(online && heartbeat.targeting);
    const forceReady = !!batch && online && heartbeat.canForce && heartbeat.self.batch === batch;
    let forceFor = 0;
    if (action === 'apk' && exact(request, ['action', 'group', 'batch', 'id', 'offset', 'phone'])) {
      return androidChunk(config.source, assigned || current, request);
    }
    if (action === 'report' || action === 'leave') {
      if (!exact(request, ['action', 'group', 'phone', 'report'])) throw Error('Android 请求格式无效。');
      if (!phone) throw Error('Android 设备标识无效。');
      const id = reportAndroid(membersPath, request, phone, phoneBatch, now());
      if (action === 'report' && request.report.supportsForce === true &&
          request.report.batch === batch && request.report.phase === 'waiting') {
        forceFor = forceRemaining(dir, batch, id, now());
      }
    } else if (channels.includes(action)) {
      const targeted = single.includes(action);
      if (!exact(request, targeted ? ['action', 'group', 'batch', 'target'] : ['action', 'group', 'batch']) ||
          request.batch !== batch) throw Error('更新批次已改变，请刷新。');
      if (targeted && (!targeting || !readRecord(membersPath, []).some(row => (!row.android || row.targeting) &&
          selection(group, row.deviceId, targets[row.deviceId]?.batch) === request.target))) {
        throw Error('指定设备或单台更新批次已改变，请刷新。');
      }
      if (!online) throw Error('请打开更新发起端的 MORAI 桌面版。');
      if (pending || (heartbeat.active && action !== 'force') || heartbeat.self.batch !== batch) throw Error('上一次更新仍在处理，请稍后再试。');
      if (action === 'force' && !forceReady) throw Error('没有可强制更新的设备，请刷新。');
      if (action.startsWith('source') && !config.source) throw Error('请先在发起端选择并信任源码目录。');
      if (action === 'retry' && !current) throw Error('还没有可以重试的批次。');
      error = null;
      pending = { action, group, batch, target: request.target, source: config.source, id: randomUUID(), until: now() + 30000 };
    } else if (action !== 'status' || !exact(request, phone ? ['action', 'group', 'phone'] : ['action']) ||
        phone && request.group !== group) throw Error('不支持的手机更新操作。');
    const self = online ? heartbeat.self : { name: '更新发起端', platform: '桌面端', phase: 'idle' };
    const members = readRecord(membersPath, []).sort((a, b) => Number(!!a.android) - Number(!!b.android) ||
      a.name.localeCompare(b.name, 'zh-CN'));
    return {
      state: 'ready', group, batch, targeting, pageReporting: true, kind: current?.kind || '', title: current?.title || '',
      ...(assigned && { phoneOffer: { batch: assigned.batch, kind: assigned.kind, android: androidInfo(assigned.android) } }),
      android: current?.kind === 'local' ? androidInfo(current.android) : null,
      ready: !!online, source: Boolean(config.source), pending: pending?.action || '',
      canForce: !!forceReady && !pending, forcing: !!online && heartbeat.forcing, ...(forceFor ? { forceFor } : {}),
      busy: Boolean(pending || online && (heartbeat.active || heartbeat.self.batch !== batch)),
      error: error?.group === group && now() - error.at < 60000 ? error.text : '',
      devices: [visible(self, !!online, true), ...members.map(item => {
        const offer = targets[item.deviceId];
        return { ...visible(item, now() - item.seen < 70000),
          ...(offer && { targetBatch: offer.batch, targetTitle: offer.title }),
          ...(targeting && (!item.android || item.targeting) && { target: selection(group, item.deviceId, offer?.batch) }) };
      })]
    };
  }
  async function request(body) {
    const config = policy();
    if (!config) return { state: 'off' };
    if (config.role === 'publisher') return publisher(body);
    if (config.role !== 'member') throw Error('更新组配置无效。');
    const result = await transport.send(config, { mobile: body });
    if (!result?.state && typeof result?.chunk !== 'string') throw Error('请先升级发起端的 MORAI。');
    return result;
  }
  return { request, desktop, publisher, close: () => transport.close() };
}

// Run inside the desktop process, independently of whether its window is open.
// Keep the current batch and the trusted directory pinned through async packing.
export function createMobileLauncher({ updates, exchange, run, now = Date.now, onError = () => {} }) {
  let running = false, result;
  async function tick() {
    if (running) return;
    running = true;
    try {
      const view = updates.status();
      if (view.role !== 'publisher' || !view.mobile) { result = undefined; return; }
      const group = updates.mobileGroup();
      const { command } = await exchange({ group, self: view.self, active: !!view.active, targeting: typeof updates.publishTo === 'function',
        canForce: view.canForce, forcing: view.forcing, result });
      result = undefined;
      if (!command) return;
      const targeted = single.includes(command.action);
      const selected = state => state.members?.find(row => (!row.android || row.targeting) &&
        selection(group, row.deviceId, row.targetBatch) === command.target);
      const guard = () => {
        const next = updates.status();
        const blocked = command.action === 'force' ? !next.canForce || !command.batch : next.active;
        if (!next.mobile || blocked || command.group !== group || updates.mobileGroup() !== group ||
            command.batch !== next.self.batch || next.source !== view.source ||
            !Number.isFinite(command.until) || command.until <= now() || !channels.includes(command.action) ||
            targeted && !selected(next) || command.action.startsWith('source') && !view.source) throw Error('更新组、源码目录或当前批次已改变。');
      };
      result = { id: command.id, ok: false };
      try {
        guard();
        await run(command.action, guard, targeted ? selected(view).deviceId : command.batch);
        result.ok = true;
      } catch (failure) { onError(failure); }
    } finally { running = false; }
  }
  return { tick };
}
