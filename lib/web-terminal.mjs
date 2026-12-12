import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';

const MAX_ACTIVE_SESSIONS = 6;

function spawnInteractiveShell(cwd) {
  const targetCwd = cwd && existsSync(cwd) ? cwd : homedir();
  if (process.platform === 'win32') {
    const child = spawn(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NoExit',
        '-Command',
        '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $OutputEncoding=[Text.UTF8Encoding]::new($false); function prompt { "PS " + (Get-Location).Path + "> " }'
      ],
      {
        cwd: targetCwd,
        env: { ...process.env, TERM: 'xterm-256color', FORCE_COLOR: '1' },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      }
    );
    return { child, cwd: targetCwd, shellName: 'PowerShell' };
  }
  const shell = existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash';
  const child = spawn(shell, ['-i'], {
    cwd: targetCwd,
    env: { ...process.env, TERM: 'xterm-256color', FORCE_COLOR: '1' },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  return { child, cwd: targetCwd, shellName: shell.split('/').pop() };
}

function killProcessTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch {}
}

export function createTerminalSessionManager() {
  const active = new Set();

  function attach(ws, { cwd }) {
    if (active.size >= MAX_ACTIVE_SESSIONS) {
      ws.send(JSON.stringify({ type: 'error', message: `最多同时打开 ${MAX_ACTIVE_SESSIONS} 个终端会话，请先关闭其他终端标签。` }));
      ws.close(1013, 'Too many sessions');
      return;
    }

    let current = null;
    let closed = false;
    const send = payload => {
      if (!closed && ws.readyState === ws.OPEN) {
        try { ws.send(JSON.stringify(payload)); } catch {}
      }
    };

    const startShell = nextCwd => {
      if (current?.child) killProcessTree(current.child);
      current = spawnInteractiveShell(nextCwd || cwd);
      const proc = current.child;
      send({ type: 'ready', cwd: current.cwd, shell: current.shellName });

      proc.stdout.on('data', chunk => {
        if (current?.child !== proc) return;
        send({ type: 'output', stream: 'stdout', data: chunk.toString('utf8') });
      });
      proc.stderr.on('data', chunk => {
        if (current?.child !== proc) return;
        send({ type: 'output', stream: 'stderr', data: chunk.toString('utf8') });
      });
      proc.on('error', err => {
        if (current?.child !== proc) return;
        send({ type: 'error', message: '终端进程启动失败：' + (err?.message || '未知错误') });
      });
      proc.on('exit', code => {
        if (current?.child !== proc || closed) return;
        send({ type: 'exit', code });
      });
    };

    const session = {
      close() {
        closed = true;
        if (current?.child) killProcessTree(current.child);
        current = null;
        active.delete(session);
      }
    };
    active.add(session);
    startShell(cwd);

    ws.on('message', raw => {
      if (closed) return;
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type === 'input' && typeof msg.data === 'string') {
        if (!current?.child || current.child.exitCode !== null) startShell(cwd);
        try {
          current.child.stdin.write(msg.data);
        } catch (err) {
          send({ type: 'error', message: '写入终端失败：' + (err?.message || '') });
        }
      } else if (msg.type === 'interrupt') {
        send({ type: 'output', stream: 'stderr', data: '\n^C（已中止当前进程并重置终端）\n' });
        startShell(cwd);
      } else if (msg.type === 'restart') {
        send({ type: 'output', stream: 'stdout', data: '\n--- 正在重启终端 ---\n' });
        startShell(cwd);
      }
    });

    ws.on('close', () => session.close());
    ws.on('error', () => session.close());
  }

  return {
    attach,
    closeAll() {
      for (const s of [...active]) s.close();
    }
  };
}
