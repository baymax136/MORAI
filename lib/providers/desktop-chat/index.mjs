import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultCapabilities } from '../base.mjs';
import { createReplyTracker } from '../../conversation-activity.mjs';
import { createElectronCdpCore } from '../../cdp-core.mjs';
import { assertDesktopUnblocked } from '../../desktop-dialog.mjs';
import { runningAppProcess } from '../../desktop-process.mjs';
import { verifyDesktopCdp } from '../../../scripts/cdp-port.mjs';
import { desktopChatInstall, desktopChatLabels, desktopChatPage } from './platform.mjs';
import { inspectChat } from './window.mjs';

const current = 'desktop-current';
const hash = key => createHash('sha256').update(key).digest('hex').slice(0, 24);
const threadKey = key => key ? 'chat-' + hash(key) : current;
const failure = message => Object.assign(new Error(message), { status: 409, beforeSend: true });

function history(snapshot, threadId) {
  const turns = [], items = [];
  for (const [index, message] of snapshot.messages.entries()) {
    const id = hash(threadId + ':' + (message.key || index));
    if (message.user || !turns.length) turns.push({ id: 'turn-' + id, status: 'completed' });
    items.push({ id, turnId: turns.at(-1).id, text: message.text,
      kind: message.user ? 'userMessage' : 'agentMessage', phase: message.user ? undefined : 'final_answer' });
  }
  if (snapshot.busy && turns.length) turns.at(-1).status = 'inProgress';
  return { turns, items };
}

export function createDesktopChatProvider(id, { core: initialCore, install = () => desktopChatInstall(id), onActivity } = {}) {
  const label = desktopChatLabels[id];
  if (!Object.hasOwn(desktopChatLabels, id)) throw new Error('未知桌面客户端。');
  let core = initialCore, probing, nextProbe = 0, writing = false, closed = false;
  const tracks = new Map();
  const replies = createReplyTracker();
  let rows = [], pendingRead;
  const findThread = thread => rows.find(row => row.id === thread);
  const modeLabel = () => core ? '桌面 CDP' : '等待桌面接入';
  async function setCdpEndpoint({ endpoint, pid }) {
    const next = createElectronCdpCore({ endpoint, label, browserProcessId: async () => pid,
      isTargetPage: address => desktopChatPage(id, address),
      shellSelector: id === 'doubao' ? '[data-testid=chat-route-layout]' : '.conversation-sidebar' });
    const browser = await next.connect();
    if (closed) return next.close();
    const previous = core;
    core = next;
    browser.once('disconnected', () => {
      if (core === next) { core = undefined; nextProbe = 0; }
    });
    await previous?.close();
    return core;
  }
  async function discover() {
    const app = install();
    if (!app) return;
    const proc = await runningAppProcess(app.desktopPath, [app.desktopName]);
    if (!proc?.port || proc.multiple || proc.port > 65535) return;
    await verifyDesktopCdp(proc.port, proc, AbortSignal.timeout(3000));
    if (!core && !closed) return setCdpEndpoint({ pid: proc.pid, endpoint: 'http://127.0.0.1:' + proc.port });
    return core;
  }
  async function ensureCdp() {
    if (closed || core) return core;
    if (probing) return probing;
    if (Date.now() < nextProbe) return;
    nextProbe = Date.now() + 8000;
    probing = discover().catch(() => undefined).finally(() => { probing = undefined; });
    return probing;
  }
  async function windowPage() {
    const active = await ensureCdp();
    if (!active) throw failure(label + ' 尚未连接，请打开「桌面端接入」。');
    const pages = await active.pages();
    if (pages.length !== 1) throw failure(pages.length
      ? '检测到多个 ' + label + ' 对话窗口，请只保留一个。' : '请先在电脑端打开 ' + label + ' 的会话窗口。');
    return pages[0];
  }
  async function inspect(page, action, options) {
    const url = page.url();
    if (!desktopChatPage(id, url)) throw failure('桌面窗口已切换。');
    if (['select', 'insert', 'submit'].includes(action)) await assertDesktopUnblocked(page);
    const result = await page.evaluate(inspectChat, { id, action, url, ...options });
    if (result.error) throw failure(result.error);
    return result;
  }
  function read() {
    // The thread stream, notification watcher and sidebar can share one in-flight read.
    return pendingRead ??= windowPage().then(page => inspect(page, 'read')).finally(() => { pendingRead = undefined; });
  }
  async function resolvePage() {
    const page = await windowPage();
    const snap = await inspect(page, 'index');
    return { page, threadId: threadKey(snap.active) };
  }
  function remote() {
    if (!core) return;
    const active = core;
    return {
      async dialogTarget(thread) {
        if (core !== active) return;
        const target = await resolvePage();
        if (core === active && (!thread || thread === current || target.threadId === thread)) return target;
      },
      remoteFrame: (endpoint, thread, options) => active.remoteFrame(endpoint, thread, options, resolvePage),
      openRemoteVideo: (endpoint, body, authorized) => active.openRemoteVideo(endpoint, body, authorized, resolvePage),
      closeRemoteVideo: active.closeRemoteVideo, closeRemoteVideos: active.closeRemoteVideos,
      remoteAction: active.remoteAction
    };
  }
  async function listThreads({ overview = false } = {}) {
    const snapshot = await windowPage().then(page => inspect(page, 'index')).catch(() => null);
    if (overview && (!snapshot || snapshot.loggedOut)) return { threads: [], unavailable: true };
    const desktopThreadId = threadKey(snapshot?.active);
    const listed = (snapshot?.rows || []).filter(({ key }, _, list) => list.filter(row => row.key === key).length === 1);
    if (!listed.some(entry => threadKey(entry.key) === desktopThreadId)) {
      listed.unshift({ key: '', title: label + ' · 当前桌面' });
    }
    rows = listed.map(({ key, title }) => {
      const thread = threadKey(key);
      const selected = thread === desktopThreadId && snapshot && !snapshot.ambiguous && !snapshot.loggedOut;
      if (selected && (snapshot.busy || snapshot.ready)) replies.observe(thread, Boolean(snapshot.busy));
      return { id: thread, title, workspace: label, workspaceId: 'desktop', preview: '',
        updatedAt: 0, running: Boolean(selected && snapshot.busy), resultAt: replies.resultAt(thread),
        ...(selected && snapshot.desktopPrompt ? { pending: 'attention' } : {}) };
    });
    return { threads: rows, workspaces: [{ id: 'desktop', name: label, count: rows.length }], desktopThreadId };
  }
  async function view(threadId) {
    const base = { agent: id, threadId, title: findThread(threadId)?.title || label, model: label,
      connection: 'history', canSend: false, active: false, approvals: [], questions: [], otherRequests: 0, turns: [], items: [] };
    try {
      const snap = await read();
      const selected = threadId === current || threadKey(snap.active) === threadId;
      if (!selected) {
        const exists = snap.rows.some(row => threadKey(row.key) === threadId);
        return { ...base, cdp: true, activation: exists ? 'available' : undefined,
          error: exists ? undefined : '桌面侧栏未显示这条会话，请刷新列表或在远程画面中打开。' };
      }
      const content = history(snap, threadId);
      const error = snap.loggedOut ? '请先在桌面登录 ' + label + '。' : snap.ambiguous ? '无法确认唯一会话，请在远程画面中选择。'
        : !snap.ready && !snap.busy ? '未找到输入框，请在远程画面检查当前页面。' : undefined;
      const resultAt = error ? 0 : replies.observe(threadKey(snap.active), Boolean(snap.busy));
      return { ...base, ...content, cdp: true, connection: error ? 'history' : 'live', error, active: snap.busy, resultAt,
        canSend: snap.ready && !snap.busy && !error, turnId: content.turns.at(-1)?.id };
    } catch (error) {
      return { ...base, cdpUnavailable: !core || Boolean(error.cdpDisconnected),
        error: error.status === 409 ? error.message : '无法读取 ' + label + ' 窗口，请重新连接。' };
    }
  }
  function stream(threadId, response) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    let track = tracks.get(threadId);
    if (!track) {
      track = { clients: new Set() };
      tracks.set(threadId, track);
      const poll = async () => {
        const snapshot = await view(threadId);
        if (tracks.get(threadId) !== track) return;
        const payload = 'event: state\ndata: ' + JSON.stringify(snapshot) + '\n\n';
        if (payload !== track.payload) {
          onActivity?.(track, snapshot);
          track.payload = payload;
          for (const sink of track.clients) if (!sink.writableEnded) sink.write(payload);
        }
        track.timer = setTimeout(poll, snapshot.active ? 700 : 1500);
      };
      void poll();
    }
    track.clients.add(response);
    if (track.payload) response.write(track.payload);
    const heartbeat = setInterval(() => {
      if (!response.writableEnded && !response.writableNeedDrain) response.write('event: heartbeat\ndata: {}\n\n');
    }, 15000);
    response.on('close', () => {
      clearInterval(heartbeat);
      track.clients.delete(response);
      if (!track.clients.size) {
        clearTimeout(track.timer);
        tracks.delete(threadId);
      }
    });
  }

  async function operate(thread, action, body) {
    if (writing) throw failure(label + ' 正在处理另一项操作，请稍后再试。');
    writing = true;
    try {
      const page = await windowPage();
      const snap = await inspect(page, 'index');
      const key = thread === current ? snap.active : snap.rows.find(row => threadKey(row.key) === thread)?.key;
      if (key === undefined) throw failure('未找到这条桌面会话，请刷新列表。');
      if (action === 'activate') {
        if (thread === current) return;
        await inspect(page, 'select', { key });
        for (let i = 0; i < 16; i++) {
          await delay(160);
          if ((await inspect(page, 'index')).active === key) return;
        }
        throw failure('未能确认切换结果，请在远程画面中检查。');
      }
      if (action === 'interrupt') return await inspect(page, 'interrupt', { key });
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 6000 || body.attachments?.length || body.references?.length) {
        throw failure(label + ' 仅支持发送 1 到 6000 字的纯文本，附件请使用远程画面。');
      }
      await inspect(page, 'insert', { key, text });
      for (let i = 0; i < 15; i++) {
        await delay(120);
        const result = await inspect(page, 'submit', { key, text });
        if (result.wait) continue;
        // Never retry a click. A slow clear can also mean the client is asking for confirmation.
        for (let n = 0; n < 18; n++) {
          await delay(150);
          const check = await inspect(page, 'index').catch(() => null);
          if (check?.empty && (!key || check.active === key)) {
            replies.observe(threadKey(check.active), true);
            return;
          }
        }
        throw Object.assign(new Error('已点击发送，结果尚未确认，请在远程画面核对后再操作。'), { status: 409 });
      }
      throw failure('发送按钮暂不可用，已保留桌面草稿，请在远程画面中检查。');
    } finally { writing = false; }
  }

  return {
    id, client: id, label, modeLabel, ensureCdp, setCdpEndpoint, get remoteDesktop() { return remote(); },
    getCapabilities: () => defaultCapabilities({ cdp: Boolean(core), remoteControl: Boolean(core),
      sendMessages: Boolean(core), attachments: false, settings: false, pin: false }),
    phoneCapabilities: () => ({ mode: modeLabel(), remoteControl: Boolean(core), operations: [
      ['会话与消息', '同步桌面侧栏已加载的会话和当前窗口中的消息，支持切换和发送纯文本。'],
      ['远程画面', '可操作当前桌面窗口。登录、附件、弹窗和未显示的会话请在远程画面中处理。']
    ] }),
    listThreads, findThread, stream,
    readHistoryPage: view, readItemPage: async () => null,
    activate: thread => operate(thread, 'activate'),
    send: (thread, body) => operate(thread, 'send', body),
    interrupt: thread => operate(thread, 'interrupt'),
    async close() {
      closed = true;
      for (const track of tracks.values()) for (const sink of track.clients) sink.end();
      await core?.close();
    }
  };
}
