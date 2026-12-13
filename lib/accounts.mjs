import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { agentIdPattern } from './providers/base.mjs';
import { detectAntigravityInstall } from './providers/antigravity/platform.mjs';
import { detectKimiCli } from './providers/kimi/platform.mjs';
import { hasKimiOAuthCredentials } from './providers/kimi/quota.mjs';
import { desktopCdpPort, verifyDesktopCdp } from '../scripts/cdp-port.mjs';

export const SUPPORTED_ACCOUNT_CLIENTS = ['codex', 'kimi', 'antigravity'];
export const CLIENT_DISPLAY_NAMES = {
  codex: 'Codex',
  kimi: 'Kimi Code',
  antigravity: 'Antigravity'
};

function sanitizeSlug(label) {
  const ascii = String(label || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 12);
  return ascii;
}

export function generateAccountId(client, label, existingIds = new Set()) {
  const slug = sanitizeSlug(label);
  for (let attempt = 0; attempt < 20; attempt++) {
    const suffix = randomBytes(2).toString('hex');
    const raw = slug ? `${client}-${slug}-${suffix}` : `${client}-${suffix}`;
    const candidate = raw.slice(0, 32).replace(/-+$/, '');
    if (agentIdPattern.test(candidate) && !existingIds.has(candidate) && !SUPPORTED_ACCOUNT_CLIENTS.includes(candidate)) {
      return candidate;
    }
  }
  const fallback = `${client}-${randomBytes(4).toString('hex')}`;
  return fallback.slice(0, 32);
}

export function normalizeAccountRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const client = SUPPORTED_ACCOUNT_CLIENTS.includes(raw.client) ? raw.client : '';
  const id = typeof raw.id === 'string' && agentIdPattern.test(raw.id) && !SUPPORTED_ACCOUNT_CLIENTS.includes(raw.id) ? raw.id : '';
  const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 40) : '';
  const homeDir = typeof raw.homeDir === 'string' ? raw.homeDir.trim() : '';
  if (!client || !id || !label || !homeDir) return null;
  const record = {
    id,
    client,
    label,
    homeDir,
    workspaceMode: raw.workspaceMode === 'shared' ? 'shared' : 'isolated',
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now()
  };
  if (client === 'kimi') {
    record.region = raw.region === 'global' ? 'global' : 'mainland-cn';
  }
  if (client === 'antigravity') {
    record.userDataDir = typeof raw.userDataDir === 'string' && raw.userDataDir.trim()
      ? raw.userDataDir.trim()
      : join(dirname(homeDir), 'userdata');
    if (Number.isInteger(raw.cdpPort) && raw.cdpPort > 0 && raw.cdpPort <= 65535) {
      record.cdpPort = raw.cdpPort;
    }
  }
  return record;
}

export function syncKimiSharedSessionsLink(accountHomeDir, sharedKimiHome, workspaceMode) {
  if (!accountHomeDir || !sharedKimiHome) return { linked: false };
  const linkPath = join(accountHomeDir, 'sessions');
  const targetPath = join(sharedKimiHome, 'sessions');

  let existingStat = null;
  try { existingStat = lstatSync(linkPath); } catch {}
  const isLink = Boolean(existingStat?.isSymbolicLink());

  if (workspaceMode === 'shared') {
    mkdirSync(targetPath, { recursive: true });
    if (isLink) return { linked: true };
    if (existingStat) {
      let entries = [];
      try { entries = readdirSync(linkPath); } catch {}
      if (entries.length > 0) {
        throw Object.assign(
          new Error('该账号的独立工作区目录中已有会话记录，无法直接覆盖为共用目录。请先新建一个共用工作区账号，或手动迁移会话后再切换。'),
          { status: 409 }
        );
      }
      rmSync(linkPath, { recursive: true, force: true });
    }
    mkdirSync(accountHomeDir, { recursive: true });
    symlinkSync(targetPath, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    return { linked: true };
  }

  // Isolated mode: remove junction/symlink without touching the primary sessions target!
  if (isLink) {
    try { unlinkSync(linkPath); }
    catch { rmSync(linkPath, { force: true }); }
  }
  mkdirSync(linkPath, { recursive: true });
  return { linked: false };
}

export function createAccountStore(moraiData) {
  const filePath = join(moraiData, 'accounts.json');
  const accountsRoot = join(moraiData, 'accounts');

  function load() {
    if (!existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      const list = Array.isArray(parsed?.accounts) ? parsed.accounts : [];
      return list.map(normalizeAccountRecord).filter(Boolean);
    } catch {
      return [];
    }
  }

  function save(accounts) {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    writeFileSync(tmp, JSON.stringify({ version: 1, accounts }, null, 2) + '\n', 'utf8');
    renameSync(tmp, filePath);
  }

  function create({ client, label, region, workspaceMode }) {
    if (!SUPPORTED_ACCOUNT_CLIENTS.includes(client)) {
      throw Object.assign(new Error('不支持的客户端类型。'), { status: 400 });
    }
    const cleanLabel = typeof label === 'string' ? label.trim().slice(0, 40) : '';
    if (!cleanLabel) {
      throw Object.assign(new Error('请输入账号名称（例如：工作号、个人号）。'), { status: 400 });
    }
    const mode = workspaceMode === 'shared' || workspaceMode === 'isolated'
      ? workspaceMode
      : (client === 'kimi' ? 'shared' : 'isolated');
    const accounts = load();
    const existingIds = new Set(accounts.map(a => a.id));
    const id = generateAccountId(client, cleanLabel, existingIds);
    const baseDir = join(accountsRoot, client, id);
    const homeDir = client === 'antigravity' ? join(baseDir, 'home') : baseDir;
    mkdirSync(homeDir, { recursive: true });
    const record = {
      id,
      client,
      label: cleanLabel,
      homeDir,
      workspaceMode: mode,
      createdAt: Date.now()
    };
    if (client === 'kimi') {
      record.region = region === 'global' ? 'global' : 'mainland-cn';
    }
    if (client === 'antigravity') {
      record.userDataDir = join(baseDir, 'userdata');
      mkdirSync(record.userDataDir, { recursive: true });
    }
    accounts.push(record);
    save(accounts);
    return record;
  }

  function rename(id, label) {
    const cleanLabel = typeof label === 'string' ? label.trim().slice(0, 40) : '';
    if (!cleanLabel) throw Object.assign(new Error('账号名称不能为空。'), { status: 400 });
    const accounts = load();
    const target = accounts.find(a => a.id === id);
    if (!target) throw Object.assign(new Error('找不到该账号。'), { status: 404 });
    target.label = cleanLabel;
    save(accounts);
    return target;
  }

  function update(id, patch) {
    const accounts = load();
    const target = accounts.find(a => a.id === id);
    if (!target) return null;
    Object.assign(target, patch);
    save(accounts);
    return target;
  }

  function remove(id, { removeData = false } = {}) {
    const accounts = load();
    const index = accounts.findIndex(a => a.id === id);
    if (index < 0) throw Object.assign(new Error('找不到该账号。'), { status: 404 });
    const [removed] = accounts.splice(index, 1);
    save(accounts);
    if (removeData) {
      if (removed.client === 'kimi') {
        const linkPath = join(removed.homeDir, 'sessions');
        try {
          if (lstatSync(linkPath).isSymbolicLink()) {
            try { unlinkSync(linkPath); } catch { rmSync(linkPath, { force: true }); }
          }
        } catch {}
      }
      const targetDir = removed.client === 'antigravity' ? dirname(removed.homeDir) : removed.homeDir;
      try { rmSync(targetDir, { recursive: true, force: true }); } catch {}
    }
    return removed;
  }

  function find(id) {
    return load().find(a => a.id === id) || null;
  }

  return {
    filePath,
    accountsRoot,
    load,
    find,
    create,
    rename,
    update,
    remove
  };
}

export function extractDeviceAuthPrompt(text) {
  const clean = stripVTControlCharacters(String(text || ''));
  const urlMatch = /https?:\/\/[^\s"'<>()]+/i.exec(clean);
  // Match device codes like ABCD-1234 or "code: XXXX-XXXX" / "Enter code: XXXXXXXX".
  const labeledCode = /(?:code|验证码|授权码)\s*[:：]\s*([A-Z0-9]{4,}(?:-[A-Z0-9]{3,})+|[A-Z0-9]{6,12})/i.exec(clean);
  const hyphenCode = /\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/.exec(clean);
  return {
    verificationUrl: urlMatch ? urlMatch[0].replace(/[.,;!?]+$/, '') : '',
    userCode: (labeledCode?.[1] || hyphenCode?.[1] || '').trim()
  };
}

export function checkAccountAuthStatus(account) {
  if (!account) return { loggedIn: false, detail: '未配置' };
  if (account.client === 'codex') {
    const hasAuth = existsSync(join(account.homeDir, 'auth.json'));
    return {
      loggedIn: hasAuth,
      detail: hasAuth ? '已登录（本地凭证就绪）' : '尚未登录，点击「设备码登录」或「API Key 登录」'
    };
  }
  if (account.client === 'kimi') {
    if (account.quotaRequiresLogin) return { loggedIn: false, detail: 'Kimi 授权已失效或尚未登录，请使用「设备码登录」。' };
    const hasOauth = hasKimiOAuthCredentials(account.homeDir);
    let hasApiKey = false;
    const cfgPath = join(account.homeDir, 'config.toml');
    if (!hasOauth && existsSync(cfgPath)) {
      try { hasApiKey = /\bapi_key\s*=\s*["'][^"']+["']/.test(readFileSync(cfgPath, 'utf8')); } catch {}
    }
    return {
      loggedIn: hasOauth || hasApiKey,
      detail: hasOauth ? '已登录（OAuth 凭证就绪）' : hasApiKey ? '已配置 API Key' : '尚未登录，点击「设备码登录」'
    };
  }
  if (account.client === 'antigravity') {
    const hasUserData = Boolean(account.userDataDir && existsSync(account.userDataDir));
    return {
      loggedIn: Boolean(account.cdpConnected),
      detail: account.cdpConnected
        ? `隔离桌面已连接（端口 ${account.cdpPort}）`
        : hasUserData
          ? '已创建隔离目录，点击「启动隔离桌面」即可登录或连接'
          : '尚未启动'
    };
  }
  return { loggedIn: false, detail: '' };
}

export function createAccountAuthManager({ codexBinary, kimiCliPath, spawnProcess = spawn } = {}) {
  const sessions = new Map();

  function snapshot(entry) {
    if (!entry) return null;
    return {
      accountId: entry.accountId,
      client: entry.client,
      status: entry.status,
      verificationUrl: entry.verificationUrl || '',
      userCode: entry.userCode || '',
      message: entry.message || '',
      output: entry.lines.slice(-12).join('\n'),
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt || null
    };
  }

  function cancel(accountId) {
    const existing = sessions.get(accountId);
    if (!existing) return;
    if (existing.child && existing.child.exitCode === null && existing.child.signalCode === null) {
      try { existing.child.kill(); } catch {}
    }
    if (existing.status === 'pending') {
      existing.status = 'cancelled';
      existing.message = '已取消登录流程。';
      existing.finishedAt = Date.now();
    }
  }

  function startProcessLogin(account, command, args, env, { onSucceeded } = {}) {
    cancel(account.id);
    const entry = {
      accountId: account.id,
      client: account.client,
      status: 'pending',
      verificationUrl: '',
      userCode: '',
      message: '正在获取登录授权链接和设备码…',
      lines: [],
      startedAt: Date.now(),
      finishedAt: null,
      child: null
    };
    sessions.set(account.id, entry);

    const child = spawnProcess(command, args, {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    entry.child = child;

    const handleLine = raw => {
      const clean = stripVTControlCharacters(raw).trim();
      if (!clean) return;
      entry.lines.push(clean);
      if (entry.lines.length > 40) entry.lines.shift();
      const extracted = extractDeviceAuthPrompt(entry.lines.join('\n'));
      if (extracted.verificationUrl && !entry.verificationUrl) {
        entry.verificationUrl = extracted.verificationUrl;
      }
      if (extracted.userCode && !entry.userCode) {
        entry.userCode = extracted.userCode;
      }
      if (entry.verificationUrl || entry.userCode) {
        entry.message = '请打开下方授权链接并确认设备码，完成后会自动生效。';
      }
    };

    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      const rl = createInterface({ input: stream });
      rl.on('line', handleLine);
    }

    child.once('error', error => {
      if (sessions.get(account.id) !== entry) return;
      entry.status = 'failed';
      entry.message = `无法启动登录进程：${error.message}`;
      entry.finishedAt = Date.now();
    });

    child.once('exit', code => {
      if (sessions.get(account.id) !== entry) return;
      entry.finishedAt = Date.now();
      if (entry.status === 'cancelled') return;
      if (code === 0) {
        entry.status = 'succeeded';
        entry.message = '登录成功！该账号已就绪。';
        try { onSucceeded?.(); } catch {}
      } else {
        entry.status = 'failed';
        entry.message = entry.lines.at(-1) || `登录进程异常退出（退出码 ${code}）。`;
      }
    });

    return snapshot(entry);
  }

  function startCodexDeviceLogin(account, { onSucceeded } = {}) {
    const bin = typeof codexBinary === 'function' ? codexBinary() : codexBinary;
    if (!bin) throw Object.assign(new Error('未检测到 Codex CLI 可执行文件。'), { status: 409 });
    mkdirSync(account.homeDir, { recursive: true });
    return startProcessLogin(
      account,
      bin,
      ['login', '--device-auth'],
      { ...process.env, CODEX_HOME: account.homeDir },
      { onSucceeded }
    );
  }

  async function loginCodexApiKey(account, apiKey, { onSucceeded } = {}) {
    const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!cleanKey) throw Object.assign(new Error('请输入有效的 OpenAI API Key。'), { status: 400 });
    const bin = typeof codexBinary === 'function' ? codexBinary() : codexBinary;
    if (!bin) throw Object.assign(new Error('未检测到 Codex CLI 可执行文件。'), { status: 409 });
    mkdirSync(account.homeDir, { recursive: true });

    await new Promise((resolve, reject) => {
      const child = spawnProcess(bin, ['login', '--with-api-key'], {
        env: { ...process.env, CODEX_HOME: account.homeDir },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      let errText = '';
      child.stderr?.on('data', chunk => { errText += chunk.toString('utf8'); });
      child.once('error', reject);
      child.once('exit', code => {
        if (code === 0) resolve();
        else reject(new Error(stripVTControlCharacters(errText).trim() || `API Key 登录失败（退出码 ${code}）。`));
      });
      child.stdin.write(cleanKey + '\n');
      child.stdin.end();
    });
    try { onSucceeded?.(); } catch {}
    return {
      accountId: account.id,
      client: account.client,
      status: 'succeeded',
      message: 'API Key 已保存，账号已就绪。'
    };
  }

  function startKimiDeviceLogin(account, { region, onSucceeded } = {}) {
    const spec = detectKimiCli({ cliPath: kimiCliPath, home: account.homeDir });
    if (!spec) throw Object.assign(new Error('未检测到 Kimi Code CLI，请先安装 @moonshot-ai/kimi-code。'), { status: 409 });
    mkdirSync(account.homeDir, { recursive: true });
    const targetRegion = (region || account.region) === 'global' ? 'global' : 'mainland-cn';
    return startProcessLogin(
      account,
      spec.command,
      [...spec.argsPrefix, 'login', '--region', targetRegion],
      { ...process.env, KIMI_CODE_HOME: account.homeDir, ...(spec.envExtra || {}) },
      { onSucceeded }
    );
  }

  async function launchAntigravityAccount(account, { onPortAssigned } = {}) {
    const install = detectAntigravityInstall();
    if (!install) throw Object.assign(new Error('未检测到 Antigravity 桌面安装包。'), { status: 409 });
    mkdirSync(account.homeDir, { recursive: true });
    mkdirSync(account.userDataDir, { recursive: true });

    // If this account's previous CDP port is already responding, reuse it without launching a duplicate window.
    if (account.cdpPort) {
      const existingOk = await fetch(`http://127.0.0.1:${account.cdpPort}/json/version`, {
        redirect: 'error', signal: AbortSignal.timeout(1000)
      }).then(res => res.ok).catch(() => false);
      if (existingOk) {
        return {
          accountId: account.id,
          client: 'antigravity',
          status: 'succeeded',
          port: account.cdpPort,
          endpoint: `http://127.0.0.1:${account.cdpPort}`,
          message: `该账号的隔离 Antigravity 桌面窗口已在运行（端口 ${account.cdpPort}）。`
        };
      }
    }

    const debug = await desktopCdpPort();
    const args = [`--user-data-dir=${account.userDataDir}`, ...debug.args];
    const child = spawnProcess(install.desktopPath, args, {
      cwd: install.desktopDir,
      env: {
        ...process.env,
        ANTIGRAVITY_HOME: account.homeDir,
        MORAI_ANTIGRAVITY_HOME: account.homeDir
      },
      detached: true,
      windowsHide: false,
      stdio: 'ignore'
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    const pid = child.pid;
    child.unref();

    // Wait briefly for CDP to start listening.
    const endpoint = `http://127.0.0.1:${debug.port}`;
    let connected = false;
    for (let attempt = 0; attempt < 25; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 400));
      const ok = await fetch(`${endpoint}/json/version`, {
        redirect: 'error', signal: AbortSignal.timeout(1000)
      }).then(res => res.ok).catch(() => false);
      if (ok) {
        connected = true;
        break;
      }
    }
    if (connected) {
      await verifyDesktopCdp(debug.port, pid).catch(() => {});
    }
    onPortAssigned?.(debug.port, endpoint, pid);
    return {
      accountId: account.id,
      client: 'antigravity',
      status: connected ? 'succeeded' : 'pending',
      port: debug.port,
      endpoint,
      message: connected
        ? `已在电脑端启动隔离 Antigravity 窗口（端口 ${debug.port}），请在该窗口内登录对应的 Google 账号。`
        : `已启动隔离 Antigravity 窗口（端口 ${debug.port}），等待桌面完成初始化…`
    };
  }

  function getStatus(accountId) {
    return snapshot(sessions.get(accountId));
  }

  function closeAll() {
    for (const id of [...sessions.keys()]) cancel(id);
    sessions.clear();
  }

  return {
    startCodexDeviceLogin,
    loginCodexApiKey,
    startKimiDeviceLogin,
    launchAntigravityAccount,
    getStatus,
    cancel,
    closeAll
  };
}
