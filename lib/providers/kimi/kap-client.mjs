import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { pathKey } from '../../thread-index.mjs';
import { detectKimiCli, defaultKimiHome } from './platform.mjs';
import { installedKimiVersion, kimiVersion } from './compatibility.mjs';

const api = '/api/v1';

export const kapSessionPath = id => `${api}/sessions/${encodeURIComponent(id)}`;

function sessionSocket(origin, token) {
  return new WebSocket(origin.replace(/^http:/, 'ws:') + api + '/ws', {
    headers: { Authorization: `Bearer ${token}` }, handshakeTimeout: 5000,
    perMessageDeflate: false, maxPayload: 4 * 1024 * 1024
  });
}

// The session summary omits permissions. A fresh subscription returns the
// main agent's effective mode, including changes made outside MORAI.
function readPermission(origin, token, sessionId) {
  return new Promise(resolve => {
    const socket = sessionSocket(origin, token);
    const timer = setTimeout(() => finish(), 2000);
    function finish(mode) {
      clearTimeout(timer);
      resolve(mode);
      if (socket.readyState < WebSocket.CLOSING) socket.terminate();
    }
    socket.once('error', () => finish());
    socket.once('close', () => finish());
    socket.once('open', () => socket.send(JSON.stringify({
      type: 'subscribe', request_id: 'permission', session_id: sessionId, agent_ids: ['main']
    })));
    socket.on('message', data => {
      let frame;
      try { frame = JSON.parse(data.toString()); } catch { return; }
      if (frame?.type === 'response' && frame.code !== 0) return finish();
      if (frame?.type !== 'agent' || frame.session_id !== sessionId || frame.agent_id !== 'main') return;
      finish(frame.plan_mode === true ? 'plan' : frame.plan_mode === false ? frame.permission_mode : undefined);
    });
  });
}

// KAP drops retry.error and max_attempts as soon as the next attempt starts.
// The backoff can be shorter than a single MORAI poll. Keep just the safe
// fields needed to annotate the matching failed step in wire.jsonl.
function watchRetries(origin, token, sessionId, report) {
  const socket = sessionSocket(origin, token);
  let heartbeat, turnId, turnNumber, step;
  socket.on('open', () => {
    socket.send(JSON.stringify({ type: 'subscribe', request_id: 'retry', session_id: sessionId, agent_ids: ['main'] }));
    heartbeat = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send('{"type":"ping"}');
    }, 8000);
    heartbeat.unref();
  });
  socket.on('message', data => {
    let frame;
    try { frame = JSON.parse(data.toString()); } catch { return; }
    if (frame?.type === 'response' && frame.code !== 0) return socket.close();
    if (frame?.session_id !== sessionId || frame.agent_id !== 'main') return;
    let retry;
    if (frame.type === 'turns' || frame.type === 'turn.started') {
      const turn = frame.type === 'turns' ? frame.turns?.at(-1) : frame.turn;
      turnId = turn?.turn_id;
      turnNumber = turn?.turn_number;
      step = turn?.steps?.at(-1)?.index;
      retry = turn?.retry;
    } else if (frame.type === 'turn.updated' && frame.turn_id === turnId) {
      step = frame.step?.index ?? step;
      retry = frame.retry;
    }
    if (!retry || !Number.isSafeInteger(turnNumber) || !Number.isSafeInteger(step) ||
        !Number.isSafeInteger(retry.attempt) || retry.attempt < 1 ||
        !Number.isSafeInteger(retry.max_attempts) || retry.max_attempts <= retry.attempt) return;
    const error = retry.error;
    report({
      turnId: `turn-${turnNumber}`, step, failedAttempt: retry.attempt, maxAttempts: retry.max_attempts,
      timeout: /timeout|timed out/i.test(`${error?.name} ${error?.message}`)
    });
  });
  socket.on('error', () => { /* Older KAP versions still have the wire fallback. */ });
  socket.on('close', () => clearInterval(heartbeat));
  return () => socket.terminate();
}

function readInstances(home) {
  const dir = join(home, 'server', 'instances');
  try {
    return readdirSync(dir).filter(file => file.endsWith('.json')).flatMap(file => {
      try {
        const row = JSON.parse(readFileSync(join(dir, file), 'utf8'));
        if (!Number.isInteger(row.pid) || row.pid <= 0 || !Number.isInteger(row.port) || row.port < 1 || row.port > 65535) return [];
        let host;
        if (['127.0.0.1', 'localhost', '0.0.0.0'].includes(row.host)) host = '127.0.0.1';
        else if (['::', '::1', '[::1]'].includes(row.host)) host = '[::1]';
        else return [];
        process.kill(row.pid, 0);
        return [{ ...row, origin: `http://${host}:${row.port}` }];
      } catch { return []; }
    }).sort((a, b) => Number(b.product === 'kimi-code-desktop') - Number(a.product === 'kimi-code-desktop') ||
      Number(b.started_at ?? 0) - Number(a.started_at ?? 0));
  } catch { return []; }
}

function readToken(home) {
  try { return readFileSync(join(home, 'server.token'), 'utf8').trim(); }
  catch { return ''; }
}

function kapError(status, payload) {
  const code = typeof payload?.code === 'number' ? payload.code : undefined;
  // Older KAP wraps Fastify's body parser rejection in a 50001 envelope.
  // The handler never ran, so the client can safely correct the attachment.
  if (status === 413 || (code === 50001 && /^Request body is too large\.?$/i.test(payload.msg))) {
    return Object.assign(new Error('Kimi 未接收消息，内容超过当前接口的大小限制。请分开发送或缩小图片。'),
      { status: 413, code, beforeSend: true, uncertain: false });
  }
  const codeStatus = code && Math.floor(code / 100);
  const httpStatus = status >= 400 ? status : codeStatus >= 400 && codeStatus < 600 ? codeStatus : 502;
  const lockedByOtherInstance = code === 40931;
  const staleSession = code === 40932;
  const message = lockedByOtherInstance ? '这条 Kimi 会话正由另一个实例占用，请等该实例释放会话后重试。'
    : staleSession ? '这条 Kimi 会话的记录已更新，请在会话空闲后重试。如果仍失败，请重新连接该账号的 Kimi 服务。'
    : payload?.msg || 'Kimi KAP 请求失败，请稍后重试。';
  return Object.assign(new Error(message), {
    status: httpStatus, code, beforeSend: httpStatus < 500, uncertain: httpStatus >= 500,
    lockedByOtherInstance, staleSession
  });
}

async function launchIndependent(command, args, options) {
  if (process.platform !== 'win32') return spawn(command, args, options);
  const launcher = fork(new URL('./kap-launch.mjs', import.meta.url), [command, ...args], {
    ...options, detached: false, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
  const exit = once(launcher, 'exit');
  const timer = AbortSignal.timeout(8000);
  const pid = await Promise.race([
    once(launcher, 'message', { signal: timer }).then(([pid]) => pid), exit.then(() => null)
  ]).catch(error => {
    if (launcher.connected) launcher.disconnect();
    throw error;
  });
  if (!pid) throw Error('启动 Kimi KAP 失败。');
  return {
    pid,
    get exited() { return !launcher.connected; },
    kill() { if (launcher.connected) launcher.disconnect(); },
    async detach() {
      launcher.send('ready');
      const [code] = await exit;
      if (code !== 0) throw Error('Kimi KAP 未能独立运行。');
    }
  };
}

export function createKimiKapClient({ home = defaultKimiHome(), cliPath, cliSpec, fetchImpl = fetch, spawnProcess = launchIndependent } = {}) {
  let cli = cliSpec === undefined ? detectKimiCli({ cliPath, home }) : cliSpec;
  let installed = installedKimiVersion(cli);
  let checkedAt = Date.now();
  const verified = new Map();
  let incompatible;
  let owned;
  let starting;
  let failedAt = 0;
  let closed = false;

  // A detached server can outlive both MORAI and an npm upgrade. Refresh the
  // manifest without invoking the CLI or making PATH lookups on each poll.
  function installedVersion(refresh = false) {
    if (refresh || Date.now() - checkedAt > 15_000) {
      if (refresh && cliSpec === undefined) cli = detectKimiCli({ cliPath, home });
      installed = installedKimiVersion(cli);
      checkedAt = Date.now();
    }
    return installed;
  }

  async function inspect(row, token) {
    const previous = verified.get(row.origin);
    if (previous?.pid === row.pid && previous.instance === row.server_id && previous.token === token) return previous.server;
    verified.delete(row.origin);
    const server = {
      pid: row.pid,
      readPermission: id => readPermission(row.origin, token, id),
      watchRetries: (id, report) => watchRetries(row.origin, token, id, report),
      async request(path, body, { timeout = 6000, method } = {}) {
        const post = body !== undefined;
        let response, payload;
        try {
          const form = body instanceof FormData;
          response = await fetchImpl(row.origin + path, {
            method: method ?? (post ? 'POST' : 'GET'), redirect: 'error',
            headers: { Authorization: `Bearer ${token}`, ...(post && !form ? { 'Content-Type': 'application/json' } : {}) },
            ...(post ? { body: form ? body : JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeout)
          });
          payload = await response.json().catch(() => null);
        } catch {
          throw Object.assign(new Error(post ? 'Kimi KAP 操作结果尚未确认，请查看会话。' : 'Kimi KAP 连接暂时不可用。'),
            { status: 503, uncertain: post });
        }
        if (!response.ok || payload?.code !== 0) {
          const error = kapError(response.status, payload);
          // A missing session or prompt also returns 404, with a KAP error code.
          // Do not infer an unsupported API from that or from a network failure.
          if (response.status === 405 || response.status === 501 || (response.status === 404 && !payload?.code)) {
            error.missingEndpoint = true;
            if (path.endsWith('/steer') || path.endsWith('/prompts:steer')) {
              server.issue = 'steer';
              error.message = '当前 Kimi Code 缺少引导接口，请检查版本。';
            } else if (/\/interactions(?:\/[^/]+)?$/.test(path)) {
              server.issue = 'interactions';
              error.message = '当前 Kimi Code 缺少审批与提问接口，请检查版本。';
            } else if (path.endsWith('/prompts')) {
              server.issue = 'protocol';
            }
          }
          throw error;
        }
        return payload.data;
      }
    };
    const meta = await server.request(`${api}/meta`, undefined, { timeout: 1000 }).catch(error => {
      if (error.missingEndpoint) {
        incompatible = { pid: row.pid, version: kimiVersion(row.host_version), issue: 'protocol' };
      }
      return null;
    });
    if (!meta) return null;
    if (meta.home_dir && (typeof meta.home_dir !== 'string' || pathKey(meta.home_dir) !== pathKey(home))) {
      if (incompatible?.pid === row.pid) incompatible = undefined;
      return null;
    }
    server.version = kimiVersion(meta.server_version) || kimiVersion(row.host_version);
    const product = meta.product || row.product;
    server.source = product === 'kimi-code-desktop' ? 'desktop' : product === 'kimi-code-cli' ? 'cli' : 'kap';
    server.fileUpload = meta.capabilities?.file_upload === true;
    if (!meta.kimi_agent_protocol_version || !meta.home_dir) {
      // Older CLI builds return /meta without an account directory. Report
      // the incompatibility, but never use that instance for account traffic.
      incompatible = { pid: row.pid, version: server.version, issue: 'protocol' };
      return null;
    }
    if (meta.capabilities?.interactions_list === false) server.issue = 'interactions';
    incompatible = undefined;
    verified.set(row.origin, { pid: row.pid, instance: row.server_id, token, server });
    return server;
  }

  async function existing() {
    const token = readToken(home);
    const rows = token ? readInstances(home) : [];
    if (incompatible && !rows.some(row => row.pid === incompatible.pid)) incompatible = undefined;
    const origins = new Set(rows.map(row => row.origin));
    for (const origin of verified.keys()) if (!origins.has(origin)) verified.delete(origin);
    return (await Promise.all(rows.map(row => inspect(row, token)))).filter(Boolean);
  }

  async function launch() {
    if (closed || Date.now() - failedAt < 30_000) return null;
    // A user may have replaced the npm launcher with a standalone CLI
    // since MORAI started. Resolve again only before starting a new process.
    installedVersion(true);
    if (!cli) return null;
    const child = await spawnProcess(cli.command, [...cli.argsPrefix, 'web', '--port', '0', '--no-open'], {
      env: { ...process.env, ...cli.envExtra, KIMI_CODE_HOME: home },
      // Do not keep an old desktop update directory open on Windows.
      cwd: existsSync(home) ? home : homedir(), detached: true, windowsHide: true, stdio: 'ignore'
    });
    let exited = false;
    child.once?.('error', () => { exited = true; });
    child.once?.('exit', () => { exited = true; if (owned?.pid === child.pid) owned = undefined; });
    child.unref?.();
    for (let attempt = 0; attempt < 45 && !exited && !child.exited && !closed; attempt++) {
      const row = readInstances(home).find(instance => instance.pid === child.pid);
      const token = readToken(home);
      if (row && token) {
        const server = await inspect(row, token);
        if (server) {
          await child.detach?.();
          owned = server;
          return server;
        }
        if (incompatible?.pid === child.pid) break;
      }
      await delay(140);
    }
    if (!exited) child.kill();
    failedAt = Date.now();
    return null;
  }

  async function servers({ start = false } = {}) {
    if (closed) return [];
    const running = await existing();
    if (running.length || !start) return running;
    starting ??= launch().catch(() => { failedAt = Date.now(); return null; }).finally(() => { starting = undefined; });
    const server = await starting;
    return server ? [server] : existing();
  }

  async function findSession(id, options) {
    const candidates = await servers(options);
    const path = kapSessionPath(id);
    const reads = await Promise.allSettled(candidates.map(async server => {
      try {
        const [session, prompts] = await Promise.all([server.request(path), server.request(`${path}/prompts`)]);
        if (session?.id !== id || !Array.isArray(prompts?.queued)) return null;
        return { server, session, prompts };
      } catch (error) {
        if (error.status === 404 || error.lockedByOtherInstance) return null;
        throw error;
      }
    }));
    const results = reads.flatMap(read => read.status === 'fulfilled' && read.value ? [read.value] : []);
    const active = results.filter(result => result.prompts.active?.status === 'running');
    const owning = active.length ? active : results.filter(result =>
      result.prompts.queued.some(prompt => ['queued', 'blocked'].includes(prompt.status)));
    if (owning.length > 1) throw Object.assign(new Error('多个本机 KAP 实例报告这条会话正在运行，请检查 Kimi 会话后重试。'), { status: 409 });
    if (owning.length) return owning[0];
    const failed = reads.find(read => read.status === 'rejected');
    if (failed) throw failed.reason;
    return results[0] ?? null;
  }

  return {
    available: () => Boolean(cli || readInstances(home).length),
    connected: () => verified.size > 0,
    installedVersion,
    compatibility() {
      const { version, issue, source } = verified.values().next().value?.server ?? incompatible ?? {};
      return { version: version || '', issue, ...(source && { source }) };
    },
    servers,
    findSession,
    async close() {
      closed = true;
      await starting;
      if (owned) await owned.request(`${api}/shutdown?if_idle=true`, {}).catch(() => {});
      verified.clear();
    }
  };
}
