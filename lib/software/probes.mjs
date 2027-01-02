import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { verifyDesktopCdp } from '../../scripts/cdp-port.mjs';
import { readDesktopVersions, windowsVersions } from '../client-versions.mjs';
import { antigravitySelectors } from '../providers/antigravity/dom-selectors.mjs';
import { cliEnvironment, detectCli } from '../providers/cli/platform.mjs';
import { cliContracts } from '../providers/cli/protocol.mjs';
import { desktopChatPage } from '../providers/desktop-chat/platform.mjs';
import { detectKimiCli } from '../providers/kimi/platform.mjs';
import { installedKimiVersion } from '../providers/kimi/compatibility.mjs';
import { createKimiKapClient } from '../providers/kimi/kap-client.mjs';
import { cleanVersion, engineOf, softwareCatalog } from './packages.mjs';

const exec = promisify(execFile);
const pass = detail => ({ status: 'pass', detail });
const partial = detail => ({ status: 'partial', detail });
const fail = detail => ({ status: 'fail', detail });
const missing = { status: 'missing', detail: '未检测到安装' };
const kimiContract = { name: 'KAP / ACP', probes: [['web', '--port', '--no-open'], ['acp', 'acp']] };

export function cliSpec(id, options) {
  return id === 'kimi-cli' ? detectKimiCli(options) : detectCli(id);
}

export async function probeCommand(id, spec, test, signal) {
  if (!spec) return { installed: false, ...(test && { test: missing }) };
  const contract = id === 'kimi-cli' ? kimiContract : cliContracts[id];
  const result = { installed: true, version: cleanVersion(spec.version || (id === 'kimi-cli' && installedKimiVersion(spec))) };
  if (!test && result.version) return result;
  if (/\b(?:cmd|powershell)\.exe$/i.test(spec.command)) return { ...result, ...(test && { test: partial('请使用原生命令或 npm 入口') }) };
  const dir = await mkdtemp(join(tmpdir(), 'morai-cli-probe-'));
  const env = cliEnvironment(spec);
  // Some CLIs migrate settings on startup, even for --version. Do not use real homes.
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
    'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'KIMI_CODE_HOME', 'CODEX_HOME', 'DSH_HOME', 'CLAUDE_CONFIG_DIR',
    'ANTIGRAVITY_HOME']) env[key] = dir;
  for (const key of Object.keys(env)) if (/API_KEY|TOKEN|PASSWORD|SECRET/i.test(key)) delete env[key];
  const call = async args => {
    const { stdout, stderr } = await exec(spec.command, [...spec.argsPrefix, ...args], {
      env, cwd: dir, signal, timeout: 12000, windowsHide: true, maxBuffer: 512 * 1024
    });
    return stdout + '\n' + stderr;
  };
  try {
    if (!result.version) {
      const banner = await call(['--version']).catch(() => '');
      result.version = cleanVersion(/\bv?(\d+\.\d+\.\d+(?:\.\d+)?(?:[-+][\w.+-]+)?)/i.exec(banner)?.[1]);
    }
    if (test) {
      const absent = [];
      const checks = [];
      for (const [sub, ...tokens] of contract.probes) {
        const help = await call([...(sub ? sub.split(' ') : []), '--help']);
        const missing = tokens.filter(token => !help.toLowerCase().includes(token.toLowerCase()));
        absent.push(...missing);
        const name = { 'exec': '新建任务参数', 'exec resume': '指定会话续聊参数',
          'web': '本机 KAP 服务启动参数', 'acp': 'ACP 接入命令' }[sub];
        if (name) checks.push({ name, ...(missing.length ? fail('缺少 ' + missing.join('、')) : pass('命令参数可用')) });
        else {
          const resume = tokens.filter(value => ['--conversation', '--resume', '--session', '--session-id'].includes(value));
          for (const [label, group] of [['消息输入与结构化输出参数', tokens.filter(value => !resume.includes(value))],
            ['指定会话续聊参数', resume]]) {
            const unavailable = missing.filter(value => group.includes(value));
            if (group.length) checks.push({ name: label, ...(unavailable.length ? fail('缺少 ' + unavailable.join('、')) : pass('命令参数可用')) });
          }
        }
      }
      result.test = absent.length ? fail('命令帮助缺少 ' + absent.join('、')) :
        pass(contract.name + ' · 发送与续聊所需参数可用');
      result.test.checks = checks;
    }
    return result;
  } catch {
    return { ...result, test: fail('无法读取 CLI 帮助，请检查启动依赖或命令参数变化') };
  } finally { await rm(dir, { force: true, recursive: true, maxRetries: 3 }); }
}

const composers = {
  codex: '[data-codex-composer-root] [data-composer-input] :is([contenteditable="true"], textarea)',
  antigravity: antigravitySelectors.composer,
  workbuddy: '.cr-input-container [contenteditable=true][role=textbox], .cr-input-editor-host [contenteditable=true]',
  doubao: '[data-testid=chat_input_input] [contenteditable=true], textarea[data-testid=chat_input_input]'
};

function targetPage(id, address) {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  if (id === 'codex') return url.protocol === 'app:' && url.hostname === '-';
  if (id === 'antigravity') return ['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  return desktopChatPage(id, address);
}

// No navigation or interaction. The only evaluated value is a boolean. Never
// copy URLs (which may contain session ids), DOM contents or browser logs into a report.
async function visibleComposer(port, page, selector) {
  if (!/^[a-z0-9_-]+$/i.test(page.id)) return false;
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/devtools/page/' + page.id);
  return new Promise(resolve => {
    const timer = setTimeout(() => finish(false), 2500);
    function finish(found) {
      clearTimeout(timer);
      resolve(found);
      if (ws.readyState < 2) ws.close();
    }
    ws.onclose = ws.onerror = () => finish(false);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: {
      expression: 'Array.from(document.querySelectorAll(' + JSON.stringify(selector) + ')).some(el => el.getClientRects().length > 0)',
      returnByValue: true, timeout: 1000
    } }));
    ws.onmessage = event => {
      try {
        const reply = JSON.parse(event.data);
        if (reply.id === 1) finish(reply.result?.result?.value === true);
      } catch { finish(false); }
    };
  });
}

async function probeDesktop(id, proc, options) {
  if (id === 'kimi') {
    const kap = createKimiKapClient(options);
    try {
      const service = (await kap.servers()).find(item => item.source === 'desktop');
      if (service && !service.issue) return pass('KAP 元数据握手通过 · ' + (cleanVersion(service.version) || '版本未知'));
      if (service?.issue || kap.compatibility().issue) return fail('KAP 协议或服务元数据发生变化');
      return partial('未发现桌面 KAP 服务，请打开 Kimi Code 后重试');
    } finally { await kap.close(); }
  }
  const checks = [];
  const record = (name, result) => {
    checks.push({ name, ...result });
    return { ...result, checks };
  };
  if (!proc?.port || proc.multiple) return record('连接桌面窗口', partial('请在电脑端接入一个启用 CDP 的客户端实例后复测'));
  let stage = '校验桌面调试连接';
  try {
    const { port } = proc;
    await verifyDesktopCdp(port, proc, AbortSignal.timeout(6000));
    record(stage, pass('连接与客户端进程匹配'));
    stage = '识别聊天页面';
    const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list', {
      redirect: 'error', signal: AbortSignal.timeout(2500)
    })).json();
    const targets = pages.filter(page => page.type === 'page' && targetPage(id, page.url));
    if (!targets.length) return record(stage, fail('未识别客户端页面，请打开聊天窗口后复测'));
    record(stage, pass('找到了客户端页面'));
    stage = '识别消息输入框';
    const found = await Promise.all(targets.slice(0, 5).map(page => visibleComposer(port, page, composers[id])));
    return record(stage, found.some(Boolean) ? pass('CDP、页面地址与输入框匹配') : partial('未识别输入框，请打开聊天页复测或检查选择器'));
  } catch { return record(stage, fail('无法验证桌面连接，请重新接入后复测')); }
}

export async function inspectSoftware(entries = softwareCatalog, {
  archive, test = false, engines, kimi, probe = probeCommand, signal
} = {}) {
  const permitted = id => !engines || engines.includes(engineOf(id));
  const desktops = entries.filter(entry => !entry.cli).map(entry => entry.id);
  const data = await readDesktopVersions(desktops, archive, test ? async (id, proc) => {
    if (!permitted(id)) return partial('请先在电脑端允许接入，再检查运行中的接口');
    try { return await probeDesktop(id, proc, kimi); } catch { return fail('桌面探测失败'); }
  } : undefined);
  const files = [];
  const rows = await Promise.all(entries.map(async ({ id, cli }) => {
    if (!cli) {
      const row = data[id];
      return { id, installed: !!row, version: row?.installed || '', running: row?.running, active: row?.active,
        ...(test && { test: row?.test || missing }) };
    }
    try {
      const spec = cliSpec(id, kimi);
      if (spec && !permitted(id)) {
        // An unapproved CLI may be inventoried, but must never be executed.
        const version = cleanVersion(spec.version || (id === 'kimi-cli' && installedKimiVersion(spec)));
        if (!version && process.platform === 'win32' && !spec.argsPrefix.length && /\.exe$/i.test(spec.command)) {
          files.push({ key: id, path: spec.command });
        }
        return { id, installed: true, version,
          ...(test && { test: partial('请先在电脑端允许接入，再检查命令参数') }) };
      }
      return { id, ...await probe(id, spec, test, signal) };
    } catch {
      return { id, installed: null, test: fail('无法检测软件安装，请检查文件和权限') };
    }
  }));
  if (files.length) {
    const versions = await windowsVersions(files).catch(() => ({}));
    for (const row of rows) if (versions[row.id]) row.version = cleanVersion(versions[row.id].installed);
  }
  return rows;
}
