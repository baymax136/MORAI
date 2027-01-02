import { execFile, spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliEnvironment } from './platform.mjs';
import { cliRequest, cliResponse } from './protocol.mjs';

function terminate(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode) return;
  if (process.platform === 'win32') {
    execFile(join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
      ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 5000 }, error => {
        if (error) child.kill();
      });
  } else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); }
    const timer = setTimeout(() => {
      if (child.exitCode === null && !child.signalCode) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      }
    }, 3000);
    child.once('close', () => clearTimeout(timer));
  }
}

// OpenCode 2 can otherwise run tools in a long-lived shared service after
// the foreground process is interrupted. Older CLIs do not have this switch.
let openCodeMode;
function standalone(spec, env) {
  const key = [spec.command, ...spec.argsPrefix, statSync(spec.argsPrefix[0] || spec.command).mtimeMs].join('|');
  if (openCodeMode?.key !== key) {
    const read = new Promise(resolve => execFile(spec.command, [...spec.argsPrefix, 'run', '--help'],
      { cwd: tmpdir(), env, windowsHide: true, timeout: 10000 },
      (error, stdout, stderr) => resolve(!error && (stdout + stderr).includes('--standalone'))));
    openCodeMode = { key, read };
  }
  return openCodeMode.read;
}

export async function runCli({ id, spec, text, session, cwd, signal, onChange, env }) {
  const { args, input } = cliRequest(id, text, session);
  const childEnv = cliEnvironment(spec, env);
  if (id === 'opencode' && await standalone(spec, childEnv)) args.push('--standalone');
  const parser = cliResponse(id, session);
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(spec.command, [...spec.argsPrefix, ...args], {
      cwd, windowsHide: true, detached: process.platform !== 'win32', env: childEnv,
      shell: false, stdio: ['pipe', 'pipe', 'pipe']
    });
    let problem, pending = '', login = false;
    function stop(error) {
      if (problem) return;
      problem = error;
      terminate(child);
    }
    const abort = () => stop(Error('任务已停止。'));
    signal.addEventListener('abort', abort, { once: true });
    function line(raw) {
      if (problem || !raw.trim()) return;
      if (raw.length > 4_000_000) return stop(Error('命令行事件过大，已停止接收。'));
      let event;
      try { event = JSON.parse(raw); } catch { return; } // Some versions emit a non-JSON banner.
      try {
        const { session, text } = parser.state;
        parser.accept(event);
        if (text !== parser.state.text || session !== parser.state.session) onChange?.(parser.state);
      } catch (error) { stop(error); }
    }
    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (problem) return;
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      if (pending.length > 4_000_000) return stop(Error('命令行事件过大，已停止接收。'));
      for (const raw of lines) line(raw);
    });
    child.stderr.setEncoding('utf8').on('data', data => {
      if (/authenticat|not logged in|please log in|api[_ -]?key|login required|未登录/i.test(data)) login = true;
    });
    child.on('error', () => stop(Error('无法启动命令行，请检查软件安装和工作区路径。')));
    child.stdin.on('error', () => stop(Error('客户端未能读取请求，请检查命令行版本。')));
    child.once('close', code => {
      signal.removeEventListener('abort', abort);
      line(pending);
      if (problem) return reject(problem);
      if (login && code !== 0) return reject(Error('请先在本机终端登录或配置该 CLI 的 API 密钥。'));
      try { resolve(parser.result(code)); } catch (error) { reject(error); }
    });
    child.stdin.end(input);
  });
}
