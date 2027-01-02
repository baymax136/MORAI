import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { createPeerTransport, chunkSize, digestOf, forceWindow, groupCode, makeOffer, parseGroup, publicReport, readForce,
  readTargets, relayProfile, validOffer } from './update-channel.mjs';
import { atomicWrite, bundleFile, readRecord, writeRecord } from './update-storage.mjs';
import { loadPublisher } from './update-publisher.mjs';
import { androidInfo } from './update-android.mjs';
import { mobileGroup } from './update-mobile.mjs';
import { newer } from './updates.mjs';

const safeError = error => String(error?.message || '更新未完成。').slice(0, 200);
const forceTarget = (row, batch) => !row.targetBatch && row.online && row.supportsForce && row.batch === batch && row.phase === 'waiting';
const labels = { style: '热更新样式', page: '热更新页面', service: '重启 MORAI 后台服务',
  desktop: '重启 MORAI 桌面版', same: '确认本机版本', official: '安装正式版并重启 MORAI' };

export function createDesktopUpdates({
  dir, dataDir, slots, version, platform, name = hostname(), installer, busy, switchService,
  changePage, relaunch, healthy, videoStatus = () => '', transport = createPeerTransport(dataDir), now = Date.now, grace = 15000
}) {
  const policyFile = join(dir, 'group.json'), jobFile = join(dir, 'job.json');
  const offerFile = join(dir, 'offer.json'), membersFile = join(dir, 'members.json');
  const targetsFile = join(dir, 'targets.json');
  const forceFile = join(dir, 'force.json');
  let forceUntil = 0;
  let group = readRecord(policyFile), job = readRecord(jobFile);
  const started = now();
  let connection = '', nextPoll = 0, attemptAt = 0, idleSince, nextCheck = 0, failures = 0;
  let working = false, closed = false, verifying = true, timer;
  const publisher = () => group?.role === 'publisher';
  const readOffer = () => readRecord(offerFile);
  const save = () => writeRecord(jobFile, job);
  const ready = () => {
    if (working || closed || job?.phase === 'installing') throw Error('正在处理更新，请稍后重试。');
  };
  function collect() {
    if (!existsSync(dir)) return;
    const { active, trial, pending } = slots.snapshot();
    const keep = [active?.id, trial?.id, pending?.id, job?.offer?.id, readOffer()?.id,
      ...Object.values(readTargets(dir)).map(offer => offer.id)];
    for (const file of readdirSync(dir)) {
      const match = /^([a-f0-9]{64})\.morai(?:\.part)?$/.exec(file);
      if (match && !keep.includes(match[1])) rmSync(join(dir, file), { force: true });
    }
  }
  function setPhase(phase, detail, progress = 0) {
    const changed = job.phase !== phase || job.detail !== detail;
    Object.assign(job, { phase, detail, progress });
    if (changed) { save(); nextPoll = 0; }
  }
  function report() {
    const { active } = slots.snapshot();
    return publicReport({ name, platform, version, current: active?.title, supportsForce: true,
      phase: job?.phase || 'idle', progress: job?.progress, batch: job?.offer?.batch,
      detail: job?.phase === 'done' ? [job.detail, videoStatus()].filter(Boolean).join(' · ') : job?.detail });
  }
  async function progressWhile(task) {
    if (publisher()) return task();
    let sending = false;
    const send = async () => {
      if (closed || sending || !group) return;
      sending = true;
      try { await transport.send(group, { report: report() }); }
      catch { /* The next scheduled synchronization refreshes status. */ }
      finally { sending = false; }
    };
    const pulse = setInterval(send, 8000).unref();
    try { return await task(); } finally { clearInterval(pulse); }
  }
  function status() {
    const time = now();
    const batch = job?.offer.batch;
    const forced = publisher() && readForce(dir, batch, time);
    const targets = publisher() && readTargets(dir);
    const members = publisher() ? readRecord(membersFile, []).map(item => ({ ...item, online: time - item.seen < 70000,
      targetBatch: targets[item.deviceId]?.batch, targetTitle: targets[item.deviceId]?.title,
      forced: !targets[item.deviceId] && !!forced?.devices.includes(item.deviceId) })) : [];
    const waiting = members.filter(m => forceTarget(m, batch));
    const local = job?.phase === 'waiting';
    const canForce = !!batch && job.phase !== 'installing' &&
      ((local && time >= forceUntil) || waiting.some(m => !m.forced));
    return {
      role: group?.role || 'off', trusted: group?.trusted || '', connection, self: report(),
      source: publisher() ? group.source || '' : '', mobile: publisher() && group.mobile === true,
      android: publisher() ? androidInfo(job?.offer?.android) : null,
      members, canForce, forcing: (local && time < forceUntil) || waiting.some(m => m.forced),
      offer: job?.offer?.title, active: job && ['checking', 'receiving', 'waiting', 'installing'].includes(job.phase)
    };
  }
  function forget() {
    ready();
    transport.close();
    group = job = null;
    connection = '';
    writeRecord(policyFile, null);
    for (const path of [jobFile, membersFile, offerFile, targetsFile, forceFile]) rmSync(path, { force: true });
    collect();
  }
  function enable(code) {
    ready();
    if (group) throw Error('请先退出当前更新组。');
    const { identity } = relayProfile(dataDir);
    const invitation = code || groupCode(identity, loadPublisher(dataDir).trusted);
    const parsed = parseGroup(invitation);
    if (code && parsed.hostId === identity.hostId) throw Error('请在另一台电脑加入更新组。');
    group = { role: code ? 'member' : 'publisher', ...parsed };
    writeRecord(policyFile, group);
    nextPoll = attemptAt = nextCheck = 0;
    connection = code ? '正在连接发起端…' : '';
  }
  function invitation() {
    if (!publisher()) throw Error('请先将本机设为发起端。');
    const { identity } = relayProfile(dataDir);
    if (identity.publicKeyB64 !== group.hostPublicKey || identity.hostId !== group.hostId) {
      throw Error('主机身份已更换，请重新创建更新组。');
    }
    return groupCode(identity, group.trusted, group.token);
  }
  function setSource(source) {
    ready();
    invitation();
    group.source = source;
    writeRecord(policyFile, group);
  }
  function setMobile(enabled) {
    ready();
    invitation();
    const next = { ...group, mobile: enabled === true };
    writeRecord(policyFile, next);
    group = next;
  }
  function enqueue(offer) {
    forceUntil = 0;
    job = { offer, phase: 'checking', detail: '正在检查更新', progress: 0 };
    save();
    nextPoll = attemptAt = nextCheck = failures = 0;
    idleSince = undefined;
  }
  function force(batch) {
    const view = status();
    if (closed || !group || !batch || batch !== view.self.batch || !view.canForce) {
      throw Error('更新批次已改变或没有正在等待空闲的设备，请刷新。');
    }
    const until = now() + forceWindow;
    if (publisher()) {
      invitation();
      if (readOffer()?.batch !== batch) throw Error('更新批次已改变，请刷新。');
      const devices = view.members.filter(m => forceTarget(m, batch)).map(m => m.deviceId);
      writeRecord(forceFile, { batch, devices, until });
    }
    if (job.phase === 'waiting') {
      forceUntil = until;
      nextCheck = 0;
    }
  }
  function prepareOffer(bytes) {
    ready();
    invitation();
    const active = slots.snapshot().active;
    const id = bytes && digestOf(bytes);
    const title = bytes && (active?.id === id ? active.title : slots.inspect(bytes, group.trusted).title);
    const latest = Math.max(readOffer()?.time || 0, ...Object.values(readTargets(dir)).map(item => item.time));
    return makeOffer({ bytes, title, now: Math.max(now(), latest + 1) });
  }
  function publishTo(deviceId, bytes, android) {
    const members = readRecord(membersFile, []);
    const member = members.find(item => item.deviceId === deviceId);
    if (!deviceId || !member) throw Error('指定设备已不在更新组，请刷新。');
    if (member.android && (!group?.mobile || !member.targeting)) throw Error('请开启手机更新，并用支持单台更新的 Android 客户端重新同步。');
    if (member.android ? bytes : android) throw Error('更新包与指定设备不匹配。');
    const offer = prepareOffer(bytes);
    if (android) {
      const apk = androidInfo(android);
      if (!apk) throw Error('Android 安装包清单无效。');
      Object.assign(offer, { kind: 'local', android: apk, title: 'Android ' + apk.version });
    }
    if (bytes) atomicWrite(bundleFile(dir, offer.id), bytes);
    const targets = readTargets(dir);
    for (const id of Object.keys(targets)) {
      if (!members.some(row => row.deviceId === id)) delete targets[id];
    }
    targets[deviceId] = offer;
    writeRecord(targetsFile, targets);
    // Neither enqueue on the publisher nor change the offer of other peers.
    collect();
    return offer.batch;
  }
  function publish(bytes, android, retryGroup = false) {
    const offer = prepareOffer(bytes);
    if (bytes && android) {
      offer.android = androidInfo(android);
      if (!offer.android) throw Error('Android 安装包清单无效。');
    }
    if (bytes) atomicWrite(bundleFile(dir, offer.id), bytes);
    writeRecord(offerFile, offer);
    if (!retryGroup) rmSync(targetsFile, { force: true });
    enqueue(offer);
    collect();
  }
  function retry() {
    ready();
    if (!group) throw Error('请先设置更新组。');
    if (publisher() && job) {
      const offer = readOffer();
      publish(offer.kind === 'local' ? readFileSync(bundleFile(dir, offer.id)) : undefined, offer.android, true);
    } else {
      if (job?.phase === 'error') enqueue(job.offer);
      nextPoll = nextCheck = attemptAt = 0;
    }
  }
  // A local maintenance command must neither supersede a group job nor
  // advertise a new offer. The normal bootstrap verifies and confirms it.
  async function maintain({ pack, reserve, restart }) {
    ready();
    if (verifying || status().active) throw Error('正在处理更新，请稍后重试。');
    working = true;
    try {
      let bytes;
      if (pack) {
        if (!publisher() || !group.source) throw Error('请先在更新发起端选择并信任源码目录。');
        bytes = await pack(group.source);
        if (slots.inspect(bytes, group.trusted).kind === 'same') return { unchanged: true };
      }
      await reserve();
      if (closed) throw Error('MORAI 正在退出。');
      if (!pack) return await restart();
      const batch = randomUUID();
      slots.stage(bytes, group.trusted, batch);
      try { relaunch(); }
      catch (error) {
        slots.fail(safeError(error));
        throw error;
      }
      return { pending: batch };
    } finally { working = false; }
  }
  async function synchronize() {
    if (now() < nextPoll) return;
    nextPoll = now() + 20000;
    try {
      let offer;
      if (publisher()) {
        invitation();
        offer = readOffer();
      } else {
        const sent = now();
        const reply = await transport.send(group, { report: report() });
        offer = reply.offer;
        if (job?.phase === 'waiting' && validOffer(offer) && offer.batch === job.offer.batch &&
            Number.isSafeInteger(reply.forceFor) && reply.forceFor > 0 && reply.forceFor <= forceWindow) {
          forceUntil = Math.max(forceUntil, sent + reply.forceFor);
          nextCheck = 0;
        }
      }
      connection = '';
      if (validOffer(offer) && offer.batch !== job?.offer.batch && offer.time > (job?.offer.time || 0) &&
          !closed && job?.phase !== 'installing') {
        enqueue(offer);
        collect();
      }
    } catch (error) {
      connection = safeError(error) + ' 将自动重连。';
    }
  }
  async function receive(offer) {
    const file = bundleFile(dir, offer.id);
    const fine = () => existsSync(file) && statSync(file).size === offer.size && digestOf(readFileSync(file)) === offer.id;
    if (fine()) return readFileSync(file);
    if (publisher()) throw Error('本机更新包丢失，请重新选择。');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const part = file + '.part';
    let offset = existsSync(part) ? statSync(part).size : 0;
    if (offset > offer.size || (offset !== offer.size && offset % chunkSize)) {
      rmSync(part, { force: true });
      offset = 0;
    }
    while (offset < offer.size) {
      if (closed) throw Error('下次打开时将继续下载。');
      const { chunk } = await transport.send(group, { batch: offer.batch, offset })
        .catch(error => { throw Object.assign(Error(safeError(error)), { retryable: true }); });
      const bytes = Buffer.from(chunk, 'base64');
      if (bytes.length !== Math.min(chunkSize, offer.size - offset)) throw Error('更新分块不完整。');
      appendFileSync(part, bytes, { mode: 0o600 });
      offset += bytes.length;
      job.progress = Math.floor(offset / offer.size * 99);
    }
    const bytes = readFileSync(part);
    if (digestOf(bytes) !== offer.id) {
      rmSync(part, { force: true });
      throw Error('接收内容校验失败。');
    }
    renameSync(part, file);
    return bytes;
  }
  const done = message => { setPhase('done', message, 100); collect(); };
  async function prepare() {
    const { offer } = job;
    if (offer.kind === 'official') {
      setPhase('receiving', '正在检查并下载适用于本机的正式版');
      job.release = await progressWhile(() => installer.prepare(value => { job.progress = value; }));
      if (!job.release) return done('已是最新正式版');
      job.kind = 'official';
    } else {
      if (slots.snapshot().active?.id === offer.id) return done('已应用此修复');
      setPhase('receiving', '正在接收并校验本地修复');
      const bytes = await progressWhile(() => receive(offer));
      setPhase('checking', '正在验证签名和运行依赖', 100);
      const item = slots.inspect(bytes, group.trusted);
      job.kind = item.kind;
    }
    setPhase('waiting', '已校验，等待空闲后' + labels[job.kind], 100);
    failures = 0;
    idleSince = undefined;
    nextCheck = 0;
  }
  async function apply() {
    const { kind, offer, release } = job;
    if (kind !== 'same' && !healthy()) return setPhase('waiting', '等待本机 MORAI 服务启动', 100);
    const disruptive = ['desktop', 'service', 'official'].includes(kind);
    if (kind !== 'same' && kind !== 'style') {
      if (now() < nextCheck) return;
      nextCheck = now() + 5000;
      const forced = now() < forceUntil;
      const reserve = disruptive && (forced || idleSince !== undefined && now() - idleSince >= grace);
      let reason;
      try { reason = await busy(reserve, forced); }
      catch { reason = '暂时无法确认后台是否空闲'; }
      if (closed) return;
      if (reason) {
        idleSince = undefined;
        return setPhase('waiting', reason + (forced ? '，暂不能强制更新' : '，稍后自动更新'), 100);
      }
      idleSince ??= now();
      if (disruptive && !reserve) return setPhase('waiting', '确认空闲后将' + labels[kind], 100);
    }
    setPhase('installing', '正在' + labels[kind], 100);
    if (release) return installer.install(release);
    const bytes = readFileSync(bundleFile(dir, offer.id));
    if (digestOf(bytes) !== offer.id) throw Error('更新包已改变，请重新选择。');
    const item = slots.stage(bytes, group.trusted, offer.batch);
    if (item.kind === 'desktop') return relaunch();
    let next;
    try {
      next = slots.activate();
      if (item.kind === 'service') await switchService(next);
      else if (item.kind !== 'same') await changePage(offer.batch, next);
      slots.confirm(next);
      done(item.kind === 'same' ? '本机内容已一致' : labels[item.kind] + '完成');
    } catch (error) {
      if (next && next !== slots.snapshot().root) slots.dispose(next);
      slots.fail(safeError(error));
      throw error;
    }
  }
  async function verifyStartup() {
    const { trial, active, failure } = slots.snapshot();
    if (trial || job?.phase === 'installing') {
      if (!healthy()) {
        if (now() - started < 90000) return;
        if (trial) {
          slots.fail('新版服务未通过启动检查，已退回旧版。');
          relaunch();
          return;
        }
        throw Error('服务尚未成功启动，请检查本机状态。');
      }
      if (trial) slots.confirm();
      if (job?.phase === 'installing') {
        if (job.release && !newer(job.release.version, version)) {
          await installer.finish(job.release);
          done('已安装正式版 ' + version);
        } else if ((trial || active)?.batch === job.offer.batch) done('已启用本地修复');
        else setPhase('error', failure?.reason || '未检测到新版启动，请检查系统安装提示后重试。');
      }
    }
    verifying = false;
  }
  async function tick() {
    if (working || closed) return;
    working = true;
    try {
      if (verifying) await verifyStartup();
      if (verifying || !group || job?.phase === 'installing') return;
      await synchronize();
      if (closed || !job || now() < attemptAt) return;
      if (job.phase === 'checking' || job.phase === 'receiving') {
        if (!publisher() && connection && job.offer.kind === 'local' &&
            !existsSync(bundleFile(dir, job.offer.id))) return;
        await prepare();
      }
      if (!closed && job.phase === 'waiting') await apply();
    } catch (error) {
      if (!job) { connection = safeError(error); return; }
      if (job.phase === 'receiving' && (error.retryable || error.name === 'TimeoutError' ||
          ['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET'].includes(error.cause?.code))) {
        failures = Math.min(5, failures + 1);
        attemptAt = now() + Math.min(60000, 4000 * 2 ** failures);
        setPhase('receiving', safeError(error) + ' 将自动重试。', job.progress);
      } else setPhase('error', safeError(error));
    } finally { working = false; }
  }
  function start() {
    if (!timer) timer = setInterval(() => void tick(), 2500).unref();
    void tick();
  }
  function close() { closed = true; clearInterval(timer); transport.close(); }
  return { status, enable, forget, invitation, setSource, setMobile, publish, publishTo, retry, force, maintain, tick, start, close,
    mobileGroup: () => publisher() && group.mobile === true ? mobileGroup(group) : '' };
}
