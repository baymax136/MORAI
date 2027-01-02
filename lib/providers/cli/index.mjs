import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { workspaceDirectory } from '../../create-native.mjs';
import { loadCustomWorkspaces, saveCustomWorkspace, validateWorkspaceName } from '../../custom-workspaces.mjs';
import { pathKey } from '../../thread-index.mjs';
import { defaultCapabilities } from '../base.mjs';
import { detectCli } from './platform.mjs';
import { cliContracts } from './protocol.mjs';
import { runCli } from './run.mjs';

const conflict = (message, status = 409) => Object.assign(Error(message), { status, beforeSend: true });
const pageSize = 8;

// MORAI owns its conversation index. Native session ids are private to the adapter:
// they never come from the requester, including when a conversation is resumed.
export function createCliProvider({ id, label }, { moraiData, onActivity, resolve = detectCli, run = runCli, installing } = {}) {
  const contract = cliContracts[id];
  if (!contract) throw Error('未知 CLI。');
  const workspacesPath = join(moraiData, 'workspaces-' + id + '.json');
  const db = new DatabaseSync(join(moraiData, id + '.sqlite'));
  db.exec("PRAGMA foreign_keys = ON;" +
    "CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, updatedAt INTEGER, resultAt INTEGER DEFAULT 0, pinned INTEGER DEFAULT 0, session TEXT, preview TEXT);" +
    "CREATE TABLE IF NOT EXISTS turns (seq INTEGER PRIMARY KEY, thread TEXT REFERENCES threads(id) ON DELETE CASCADE, id TEXT UNIQUE, status TEXT, requestId TEXT, prompt TEXT, answer TEXT, error TEXT, timestamp INTEGER);" +
    "CREATE INDEX IF NOT EXISTS history ON turns(thread,seq);" +
    "UPDATE turns SET status='interrupted', error='服务重启，上一轮结果未确认，请在终端核对。' WHERE status='inProgress'");
  const tracks = new Map();
  const running = new Map();
  let closed = false;

  function get(thread) {
    const row = db.prepare('SELECT * FROM threads WHERE id=?').get(thread);
    if (!row) throw conflict('找不到该 CLI 会话。', 404);
    return row;
  }
  function summary({ session, ...row }) {
    return { ...row, workspaceId: 'directory:' + pathKey(row.cwd), running: running.has(row.id), pinned: !!row.pinned };
  }
  function listThreads() {
    const workspaces = new Map(loadCustomWorkspaces(workspacesPath).map(ws => [ws.id, { ...ws, count: 0 }]));
    const threads = db.prepare('SELECT * FROM threads ORDER BY pinned DESC, updatedAt DESC').all().map(row => {
      const item = summary(row);
      const key = item.workspaceId;
      if (!workspaces.has(key)) workspaces.set(key, { id: key, name: basename(row.cwd) || row.cwd, path: row.cwd, count: 0 });
      const workspace = workspaces.get(key);
      workspace.count++;
      return { ...item, workspace: workspace.name };
    });
    return { threads, workspaces: [...workspaces.values()] };
  }

  function page(thread, cursor) {
    if (cursor != null && (!/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))) throw conflict('历史位置无效。', 400);
    const rows = db.prepare('SELECT * FROM turns WHERE thread=? AND seq<? ORDER BY seq DESC LIMIT ?')
      .all(thread, Number(cursor ?? Number.MAX_SAFE_INTEGER), pageSize + 1);
    const more = rows.length > pageSize;
    if (more) rows.pop();
    const items = [], turns = [];
    for (const row of rows.reverse()) {
      const { id: turnId, timestamp, error, status, requestId } = row;
      const active = running.get(thread);
      const text = active?.turnId === turnId ? active.answer : row.answer;
      turns.push({ id: turnId, status, error: error || undefined, saved: status !== 'inProgress' });
      items.push({ id: turnId + '-user', turnId, timestamp, requestId, kind: 'userMessage', text: row.prompt });
      if (text) items.push({ id: turnId + '-reply', turnId, timestamp, kind: 'agentMessage', text, phase: 'final_answer' });
    }
    return { items, turns, cursor: more ? String(rows[0].seq) : undefined };
  }

  function snapshot(thread) {
    const { title, resultAt } = get(thread);
    const job = running.get(thread);
    const { items, turns, cursor } = page(thread);
    return { agent: id, title, threadId: thread, cdp: false, connection: 'live', model: label,
      items, turns, historyCursor: cursor, resultAt, active: !!job, turnId: job?.turnId, canSend: !job,
      questions: [], approvals: [], error: turns.at(-1)?.error };
  }
  function notify(thread, immediate = false) {
    const track = tracks.get(thread);
    if (!track) {
      if (immediate) onActivity?.({}, { active: running.has(thread), resultAt: get(thread).resultAt });
      return;
    }
    if (!immediate) {
      track.timer ??= setTimeout(() => notify(thread, true), 90);
      return;
    }
    clearTimeout(track.timer);
    track.timer = null;
    const state = snapshot(thread);
    onActivity?.(track, state);
    const payload = 'event: state\ndata: ' + JSON.stringify(state) + '\n\n';
    for (const sink of track.clients) if (!sink.writableEnded && !sink.writableNeedDrain) sink.write(payload);
  }
  function stream(thread, sink) {
    get(thread);
    sink.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    const track = tracks.get(thread) || { clients: new Set() };
    tracks.set(thread, track);
    track.clients.add(sink);
    const beat = setInterval(() => {
      if (!sink.writableEnded && !sink.writableNeedDrain) sink.write('event: heartbeat\ndata: {}\n\n');
    }, 15000);
    sink.once('close', () => {
      clearInterval(beat);
      track.clients.delete(sink);
      if (!track.clients.size) { clearTimeout(track.timer); tracks.delete(thread); }
    });
    notify(thread, true);
  }

  async function execute(row, job, text, spec) {
    const thread = row.id;
    let status = 'completed', error;
    const onChange = data => {
      if (data.session && !row.session) {
        db.prepare('UPDATE threads SET session=? WHERE id=?').run(data.session, thread);
        row.session = data.session;
      }
      job.answer = data.text;
      notify(thread);
    };
    try {
      const result = await run({ id, spec, cwd: row.cwd, text, session: row.session, signal: job.control.signal, onChange });
      onChange(result);
    } catch (cause) {
      status = job.control.signal.aborted ? 'interrupted' : 'failed';
      error = status === 'interrupted' ? '已停止本轮任务。' : cause.code ? '启动失败，请检查客户端和工作区。' : cause.message;
    } finally {
      running.delete(thread);
      const now = Date.now();
      db.prepare('UPDATE turns SET answer=?,status=?,error=? WHERE id=?').run(job.answer, status, error || null, job.turnId);
      db.prepare('UPDATE threads SET updatedAt=?,resultAt=? WHERE id=?').run(now, now, thread);
      notify(thread, true);
    }
  }

  async function send(thread, body) {
    const row = get(thread);
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > 6000 || body.attachments?.length || body.references?.length) {
      throw conflict(label + ' 仅支持发送 1 到 6000 字的文本。', 400);
    }
    if (closed || running.has(thread) || installing?.(id)) throw conflict('客户端正在执行任务或更新，请稍后重试。');
    const spec = resolve(id);
    if (!spec) throw conflict('未检测到 ' + label + '，请到客户端管理安装。');
    const job = { turnId: randomUUID(), control: new AbortController(), answer: '' };
    const now = Date.now();
    db.prepare("INSERT INTO turns (thread,id,status,requestId,prompt,timestamp) VALUES (?,?,'inProgress',?,?,?)")
      .run(thread, job.turnId, body.requestId || null, text, now);
    db.prepare('UPDATE threads SET updatedAt=?, preview=? WHERE id=?').run(now, text.slice(0, 120), thread);
    running.set(thread, job);
    job.finished = execute(row, job, text, spec);
    job.finished.catch(() => console.warn(label + ' 保存本轮状态失败。'));
    notify(thread, true);
    return { turnId: job.turnId };
  }

  return {
    id, client: id, label, modeLabel: () => 'CLI · ' + contract.name,
    capabilities: defaultCapabilities({ cli: true, createThread: true, createWorkspace: true, sendMessages: true,
      attachments: false, settings: false, pin: true }),
    phoneCapabilities: () => ({ mode: 'CLI · ' + contract.name, remoteControl: false, operations: [
      ['命令行会话', '新建工作区、发送文字、查看回复、停止任务。只显示从 MORAI 创建的会话。'],
      ['登录与权限', '使用本机命令行账号和设置。需要交互式授权时请回到终端处理。']
    ] }),
    listThreads,
    findThread(thread) {
      const row = db.prepare('SELECT * FROM threads WHERE id=?').get(thread);
      return row && summary(row);
    },
    async createWorkspace(body) {
      const name = validateWorkspaceName(body?.name);
      const path = await workspaceDirectory(body?.path, body?.createFolder === true);
      return saveCustomWorkspace(workspacesPath, { name, path });
    },
    async createThread(body) {
      const { workspaces } = listThreads();
      const ws = body?.workspaceId && workspaces.find(item => item.id === body.workspaceId);
      if (body?.workspaceId && !ws && body.workspaceId !== 'unassigned') throw conflict('工作区已失效，请刷新。');
      const cwd = await workspaceDirectory(ws?.path || body?.cwd || homedir(), false);
      const threadId = randomUUID();
      db.prepare('INSERT INTO threads (id,title,cwd,updatedAt) VALUES (?,?,?,?)').run(threadId, body?.name || '新会话', cwd, Date.now());
      return { threadId, workspaceId: 'directory:' + pathKey(cwd) };
    },
    threadTitleState: thread => ({ title: get(thread).title, running: false }),
    async renameThread(thread, title, current) {
      if (current && !current()) return;
      get(thread);
      db.prepare('UPDATE threads SET title=? WHERE id=?').run(title, thread);
      notify(thread, true);
    },
    async setPin(thread, pinned) {
      get(thread);
      db.prepare('UPDATE threads SET pinned=? WHERE id=?').run(Number(pinned), thread);
      return listThreads();
    },
    stream, send, readHistoryPage: page, readItemPage: () => null, readCommandDetail: () => null,
    activate: thread => { get(thread); },
    async interrupt(thread, body) {
      const job = running.get(thread);
      if (!job || (body?.turnId && body.turnId !== job.turnId)) throw conflict('当前轮次已结束。');
      job.control.abort();
      await job.finished;
    },
    restartBlocker: () => running.size ? label + ' 有任务正在运行' : '',
    async close() {
      closed = true;
      const jobs = [...running.values()];
      for (const job of jobs) job.control.abort();
      await Promise.allSettled(jobs.map(job => job.finished));
      for (const track of tracks.values()) {
        clearTimeout(track.timer);
        for (const sink of track.clients) sink.end();
      }
      tracks.clear();
      db.close();
    }
  };
}
