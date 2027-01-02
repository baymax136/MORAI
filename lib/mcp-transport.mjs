import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

const limit = 8 * 1024 * 1024;
const failed = (mcpIssue = 'transport') => Object.assign(Error('主力机 MCP 未能完成请求。'), { mcpIssue });

function transportError(error) {
  if (error?.mcpIssue) return error;
  const code = error?.cause?.code ?? error?.code;
  if (code === 'ECONNREFUSED') return failed('refused');
  if (code === 'ENOENT') return failed('missing');
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return failed('timeout');
  return failed();
}

// Do not pass the MORAI service process's own credentials to child processes.
function launch(server, cwd) {
  const allow = ['PATH', 'HOME', 'LANG', 'USER', 'USERPROFILE', 'USERNAME', 'APPDATA', 'LOCALAPPDATA',
    'TEMP', 'TMP', 'TMPDIR', 'SYSTEMROOT', 'WINDIR', 'PATHEXT', 'COMSPEC', 'PROGRAMFILES', ...(server.envVars || [])];
  const env = Object.fromEntries(allow.filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
  let { command, args } = server;
  if (process.platform === 'win32' && /^(npx|npm)(\.cmd)?$/i.test(command)) {
    const name = command.split('.')[0].toLowerCase();
    for (const dir of (env.PATH || '').split(delimiter).filter(Boolean)) {
      const script = join(dir, 'node_modules', 'npm', 'bin', name + '-cli.js');
      if (!existsSync(script)) continue;
      command = existsSync(join(dir, 'node.exe')) ? join(dir, 'node.exe') : 'node';
      args = [script, ...args];
      break;
    }
  }
  return spawn(command, args, { shell: false, windowsHide: true, cwd: cwd || undefined,
    env: { ...env, ...server.env }, stdio: ['pipe', 'pipe', 'pipe'] });
}

async function consume(stream, sse, receive) {
  let pending = '';
  for await (const text of stream) {
    pending += text;
    if (pending.length > limit) throw failed();
    const frames = pending.split(sse ? /\r?\n\r?\n/ : /\r?\n/);
    pending = frames.pop();
    for (const frame of frames) {
      const data = sse ? frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart()).join('\n') : frame;
      if (!data.trim()) continue;
      if (sse && /^event:\s*endpoint\s*$/m.test(frame)) {
        receive(null, data);
        continue;
      }
      let message;
      try { message = JSON.parse(data); } catch { continue; }
      if (receive(message)) return;
    }
  }
}

function headersFor(server) {
  const headers = new Headers(server.headers);
  if (server.bearerEnv && process.env[server.bearerEnv]) headers.set('Authorization', 'Bearer ' + process.env[server.bearerEnv]);
  for (const [name, env] of Object.entries(server.envHttpHeaders || {})) {
    if (process.env[env]) headers.set(name, process.env[env]);
  }
  headers.set('accept', 'application/json, text/event-stream');
  return headers;
}

// A session owns exactly one upstream process or HTTP session. Only the
// locally loaded server record supplies the command, endpoint and headers.
export function connectMcp(server, entry) {
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  const pending = new Map();
  let child, sessionId, version, endpoint = server.url, started, settleEndpoint;

  function close(reason = failed('closed')) {
    if (signal.aborted) return;
    lifetime.abort(reason);
    settleEndpoint?.();
    child?.stdin.destroy();
    child?.kill();
    for (const item of pending.values()) item.reject(reason);
    pending.clear();
    if (sessionId) {
      const headers = headersFor(server);
      headers.set('mcp-session-id', sessionId);
      if (version) headers.set('mcp-protocol-version', version);
      void fetch(endpoint, { method: 'DELETE', headers, redirect: 'error', signal: AbortSignal.timeout(3000) })
        .then(response => response.body?.cancel()).catch(() => {});
    }
  }

  function receive(message, address) {
    if (address && settleEndpoint) {
      const url = new URL(address, server.url);
      if (url.origin !== new URL(server.url).origin) throw failed();
      endpoint = url.href;
      settleEndpoint(true);
      settleEndpoint = undefined;
      return;
    }
    if (message?.jsonrpc !== '2.0' || message.method) return;
    pending.get(message.id)?.resolve(message);
  }

  if (server.transport === 'stdio') {
    child = launch(server, entry.cwd);
    // IDE launchers can exit after failing to connect to the actual IDE.
    // Retain only the classification, never stderr, paths or credentials.
    let issue = 'closed';
    child.stderr.setEncoding('utf8').on('data', text => {
      if (/ECONNREFUSED|connection refused|拒绝连接/i.test(text)) issue = 'refused';
    }).on('error', () => {});
    const exited = () => close(failed(issue));
    child.on('error', error => close(transportError(error))).on('close', exited);
    child.stdin.on('error', exited);
    void consume(child.stdout.setEncoding('utf8'), false, receive).then(exited, error => close(transportError(error)));
  } else if (server.transport === 'sse') {
    started = new Promise(resolve => { settleEndpoint = resolve; });
    const headers = headersFor(server);
    headers.set('accept', 'text/event-stream');
    void fetch(endpoint, { headers, redirect: 'error', signal }).then(response => {
      if (!response.ok || !response.body) throw failed('http');
      return consume(response.body.pipeThrough(new TextDecoderStream()), true, receive);
    }).then(() => close(), error => close(transportError(error)));
  }

  async function send(message) {
    const body = JSON.stringify(message);
    if (child) {
      child.stdin.write(body + '\n');
      return;
    }
    if (started && !await started) throw signal.reason || failed();
    const headers = headersFor(server);
    headers.set('content-type', 'application/json');
    if (sessionId) headers.set('mcp-session-id', sessionId);
    if (version) headers.set('mcp-protocol-version', version);
    const response = await fetch(endpoint, { method: 'POST', headers, body, signal, redirect: 'error' });
    if (!response.ok) throw failed('http');
    if (message.method === 'initialize') sessionId = response.headers.get('mcp-session-id');
    if (started || message.id === undefined) {
      await response.body?.cancel();
      return;
    }
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      await consume(response.body.pipeThrough(new TextDecoderStream()), true, value => {
        receive(value);
        return value?.id === message.id && !value.method;
      });
    } else {
      let output = '';
      for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
        output += part;
        if (output.length > limit) throw failed();
      }
      receive(JSON.parse(output));
    }
  }

  function allowed(name) {
    const enabled = entry.enabled_tools || entry.enabledTools;
    const disabled = entry.disabled_tools || entry.disabledTools;
    return (!Array.isArray(enabled) || enabled.includes(name)) && !disabled?.includes(name);
  }

  async function request(message) {
    const { id, method } = message;
    if (signal.aborted) throw signal.reason;
    if (pending.has(id) || pending.size >= 12) throw failed('busy');
    if (method === 'tools/call' && !allowed(message.params?.name)) {
      return { jsonrpc: '2.0', id, error: { code: -32601, message: '主力机未启用此工具。' } };
    }
    const timer = setTimeout(() => close(failed('timeout')), 90000).unref();
    try {
      if (id === undefined) {
        await send(message);
        return null;
      }
      const answer = await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        void send(message).catch(reject);
      });
      if (method === 'initialize') version = answer.result?.protocolVersion;
      if (method === 'tools/list' && Array.isArray(answer.result?.tools)) {
        answer.result.tools = answer.result.tools.filter(tool => allowed(tool.name));
      }
      return answer;
    } catch (error) {
      throw signal.reason || transportError(error);
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }
  return { request, close, signal };
}
