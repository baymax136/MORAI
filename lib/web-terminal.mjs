import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_ACTIVE_SESSIONS = 6;
const windows = process.platform === 'win32';
const helper = fileURLToPath(new URL(windows ? './web-terminal.ps1' : './web-terminal.py', import.meta.url));
const dimension = (value, limit, fallback) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, limit) : fallback;
};

function findPython() {
  for (const dir of (process.env.PATH || '/usr/bin:/bin').split(':')) {
    if (!isAbsolute(dir)) continue;
    const path = join(dir, 'python3');
    // Avoid launching macOS's developer-tools installer from a remote session.
    if (process.platform === 'darwin' && path === '/usr/bin/python3' &&
        !existsSync('/Library/Developer/CommandLineTools/usr/bin/python3') &&
        !existsSync('/Applications/Xcode.app/Contents/Developer/usr/bin/python3')) continue;
    if (existsSync(path)) return path;
  }
}

function spawnInteractiveShell(cwd, cols, rows, legacy) {
  const env = { ...process.env, TERM: 'xterm-256color' };
  if ('NO_COLOR' in env) delete env.FORCE_COLOR;
  const options = { cwd, env, windowsHide: true };
  const shell = windows ? 'powershell.exe' : existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash';
  const name = windows ? 'PowerShell' : shell.split('/').pop();
  const python = !windows && !legacy && findPython();
  // Old bundled mobile clients display an append-only log and submit whole lines.
  if (legacy || (!windows && !python)) {
    const args = windows ? ['-NoLogo', '-NoProfile', '-NoExit', '-Command',
      '[Console]::InputEncoding=[Console]::OutputEncoding=$OutputEncoding=[Text.UTF8Encoding]::new($false)'] : ['-i'];
    return { child: spawn(shell, args, options), name, pty: false,
      notice: legacy ? undefined : '未找到 Python 3，仅支持命令输入框' };
  }
  const size = [String(cols), String(rows)];
  const child = windows
    ? spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, ...size], options)
    : spawn(python, ['-I', helper, shell, ...size], options);
  return { child, name, pty: true };
}

function stopShell(current) {
  if (!current) return;
  const { child, pty } = current;
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  if (pty) {
    // EOF closes the pseudoconsole and its attached processes.
    child.stdin.end();
    const timer = setTimeout(() => child.kill('SIGKILL'), 2500);
    timer.unref();
    child.once('close', () => clearTimeout(timer));
  } else if (windows) {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
  } else {
    child.kill('SIGTERM');
  }
}

export function createTerminalSessionManager() {
  const active = new Set();

  function attach(ws, { cwd, cols, rows, legacy = false }) {
    if (active.size >= MAX_ACTIVE_SESSIONS) {
      ws.send(JSON.stringify({ type: 'error', message: '最多同时打开 ' + MAX_ACTIVE_SESSIONS + ' 个终端会话，请先关闭其他终端标签。' }));
      ws.close(1013, 'Too many sessions');
      return;
    }

    cwd = cwd && existsSync(cwd) ? cwd : homedir();
    cols = dimension(cols, 500, 80);
    rows = dimension(rows, 250, 24);
    let current = null;
    let closed = false;
    const send = payload => {
      if (!closed && ws.readyState === ws.OPEN) {
        try { ws.send(JSON.stringify(payload)); } catch {}
      }
    };

    function startShell() {
      stopShell(current);
      current = null;
      try {
        current = spawnInteractiveShell(cwd, cols, rows, legacy);
      } catch (error) {
        send({ type: 'error', message: '终端进程启动失败：' + error.message });
        return;
      }
      const { child, name, pty, notice } = current;
      const report = error => {
        if (current?.child === child) send({ type: 'error', message: '终端连接失败：' + error.message });
      };
      child.on('error', report);
      child.stdin.on('error', report);
      child.once('spawn', () => {
        if (current?.child === child) send({ type: 'ready', cwd, shell: name, pty, notice });
      });
      for (const stream of ['stdout', 'stderr']) {
        // Decode across reads: a UTF-8 character or an escape sequence may span frames.
        child[stream].setEncoding('utf8').on('data', data => {
          if (current?.child === child) send({ type: 'output', stream, data });
        });
      }
      child.on('close', code => {
        if (current?.child !== child) return;
        current = null;
        send({ type: 'exit', code });
      });
    }

    function write(data) {
      if (current?.child.stdin.writable) current.child.stdin.write(data);
    }

    const session = {
      close() {
        if (closed) return;
        closed = true;
        stopShell(current);
        current = null;
        active.delete(session);
      }
    };
    active.add(session);
    startShell();

    ws.on('message', raw => {
      if (closed) return;
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg?.type === 'resize') {
        cols = dimension(msg.cols, 500, cols);
        rows = dimension(msg.rows, 250, rows);
        if (current?.pty) write('r:' + cols + ',' + rows + '\n');
      } else if (msg?.type === 'restart' || (!current?.pty && msg?.type === 'interrupt')) {
        startShell();
      } else if (msg?.type === 'interrupt' || (msg?.type === 'input' && typeof msg.data === 'string')) {
        if (!current && legacy) startShell();
        const data = msg.type === 'interrupt' ? '\x03' : msg.data;
        // Framing prevents a paste containing newlines from becoming a resize command.
        write(current?.pty ? Buffer.from(data).toString('base64') + '\n' : data);
      }
    });

    ws.on('close', session.close);
    ws.on('error', session.close);
  }

  return {
    attach,
    closeAll() {
      for (const s of [...active]) s.close();
    }
  };
}
