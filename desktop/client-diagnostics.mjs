import { softwareCatalog, engineOf } from '../lib/software/packages.mjs';
import { cliSpec, inspectSoftware } from '../lib/software/probes.mjs';
import { checkLocalConversation, localModelClients } from '../lib/software/local-model.mjs';
import { conversation } from '../lib/software/live-conversation.mjs';
import { moraiVersion } from '../lib/version.mjs';
import { checkAdapter, checkKimi } from './client-tests.mjs';

const steps = {
  workspace: '新建工作区会话', replay: '解析回复与结束事件', rename: '重命名会话', pin: '置顶和取消置顶',
  history: '重新打开后读取历史并续聊', interrupt: '停止测试任务', kap: '启动临时 KAP 服务', model: '读取当前模型',
  first: '首次发送与接收回复', resume: '在原会话继续对话', context: '第二轮保留第一轮内容'
};
const chat = ['first', 'resume', 'context'];
const replay = ['workspace', 'replay', 'rename', 'pin', 'history', 'interrupt'];
const actions = ['切换会话与读取历史', '发送文字与接收回复', '停止回复'];
const manual = {
  codex: [...actions, '新建会话', '模型切换', '审批卡片', '远程画面'],
  antigravity: [...actions, '远程画面'],
  doubao: [...actions, '远程画面'],
  workbuddy: [...actions, '远程画面'],
  kimi: [...actions, '发送附件', '队列与引导', '模型与权限', '审批卡片'],
  'kimi-cli': ['发送附件', '排队和撤销', '引导与停止', '审批卡片']
};

function add(row, name, status, detail = '', kind = 'probe') {
  const check = { name, status, detail, kind };
  row.checks.push(check);
  return check;
}

async function runSteps(row, ids, kind, signal, execute) {
  const tests = new Map(ids.map(id => [id, add(row, steps[id], 'waiting', '', kind)]));
  function step(id, status) {
    signal.throwIfAborted();
    tests.get(id).status = status;
  }
  step(ids[0], 'running');
  try {
    await execute(step);
  } catch {
    signal.throwIfAborted();
    const failed = [...tests.values()].find(c => c.status === 'running') ??
      [...tests.values()].find(c => c.status === 'waiting');
    if (failed) {
      failed.status = 'fail';
      failed.detail = kind === 'mock' ? '未得到预期结果，请检查客户端版本、运行依赖或本机回环连接后重试。' :
        'MORAI 的临时会话检查未通过，请导出报告。';
    } else add(row, '清理测试环境', 'fail', '请关闭临时测试进程后重试。', kind);
  }
  for (const check of tests.values()) if (['waiting', 'running'].includes(check.status)) {
    check.status = 'skip';
    check.detail = '前置检查未通过';
  }
}

function finish(row, cancelled = false) {
  if (cancelled) {
    for (const check of row.checks) if (['running', 'waiting'].includes(check.status)) check.status = 'cancelled';
    row.status = 'cancelled';
    return;
  }
  const status = row.checks.map(check => check.status);
  row.status = status.includes('fail') ? 'fail' : !row.installed ? 'missing' :
    status.some(value => value !== 'pass') ? 'partial' : 'pass';
  row.testedAt = Date.now();
}

// Only the trusted local desktop may start these checks. No paths, commands,
// prompts, model endpoints or arbitrary test code are accepted from the UI.
export function createClientDiagnostics({ engines, inspect = inspectSoftware, resolve = cliSpec, adapter = checkAdapter,
  local = checkLocalConversation, kimi = checkKimi, live = conversation, confirmLive = async () => false,
  confirmOnce = async () => false } = {}) {
  let task, controller;
  const choices = softwareCatalog.map(({ id, label }) => ({ id, label }));
  let report = { moraiVersion, platform: process.platform, rows: [], running: false };
  const permitted = id => engines().includes(engineOf(id));
  const view = () => structuredClone({ ...report, choices: choices.map(item => ({ ...item, enabled: permitted(item.id) })) });

  async function check(row, entry, probe, signal, once) {
    const { id } = row;
    Object.assign(row, { installed: probe.installed, version: probe.version || '' });
    if (probe.installed == null) {
      add(row, '检测安装', 'fail', '无法读取安装信息，请检查文件权限。');
      return;
    }
    if (!probe.installed) {
      add(row, '检测安装', 'missing', '可在客户端管理中安装。');
      return;
    }
    add(row, '检测安装', 'pass');
    add(row, '读取版本', probe.version ? 'pass' : 'partial', probe.version || '未获得版本号');
    if (!permitted(id) && !once) {
      add(row, '接入权限', 'skip', '可以仅本次测试，或在「选择引擎」中允许接入后复测。未启动此客户端。');
      row.needsAccess = true;
      return;
    }
    if (!entry.cli) add(row, '检查桌面进程', probe.running ? 'pass' : 'partial',
      probe.running ? '' : '请打开客户端，进入对话页面后复测。');
    const basic = probe.test;
    if (basic?.checks?.length) for (const item of basic.checks) add(row, item.name, item.status, item.detail);
    else if (basic) add(row, entry.cli ? '读取命令参数' : id === 'kimi' ? '连接 KAP 服务' : '连接窗口', basic.status, basic.detail);
    if (entry.cli && id !== 'kimi-cli') await runSteps(row, replay, 'replay', signal, step => adapter(entry, signal, step));
    signal.throwIfAborted();
    if (entry.cli && basic?.status === 'pass' && (once || permitted(id))) {
      const spec = resolve(id);
      if (!spec) add(row, '重新定位程序', 'fail', '程序路径已变化，请复测。');
      else if (id === 'kimi-cli') {
        await runSteps(row, ['kap', 'workspace', 'rename', 'model', ...chat], 'mock', signal, step => kimi(spec, signal, step));
      } else if (localModelClients.includes(id)) {
        await runSteps(row, chat, 'mock', signal, step => local(id, spec, signal, step));
      } else {
        add(row, '实际收发与续聊', 'partial', '此版本不能接入本机模拟模型。可单独选择「真实对话测试」。', 'live');
      }
      row.canLive = !!spec && id !== 'kimi-cli' && permitted(id);
    } else if (entry.cli) {
      add(row, '本机模拟对话', 'skip', '请先解决命令参数或启动问题。', 'mock');
    }
    for (const name of manual[id] || []) add(row, name, 'manual', '', 'manual');
    if (id === 'codex') add(row, '两个终端并行使用不同项目', 'manual',
      '两端连接同一台电脑，分别打开不同会话。在 A 保留草稿，B 切换项目后检查 A 仍可输入、草稿未变。分别发送测试消息并核对回复，可能消耗额度。', 'manual');
  }

  async function run(entries, signal, once) {
    const entriesById = new Map(entries.map(entry => [entry.id, entry]));
    const allowed = once ? entries.map(entry => engineOf(entry.id)) : [...engines()];
    const probes = await inspect(entries, { test: true, engines: allowed, signal });
    for (const row of report.rows) {
      if (row.status !== 'waiting') continue;
      signal.throwIfAborted();
      row.status = 'running';
      try {
        await check(row, entriesById.get(row.id), probes.find(p => p.id === row.id), signal, once);
      } catch {
        signal.throwIfAborted();
        add(row, '功能检查', 'fail', '无法完成该客户端检查，请单独复测。');
      }
      signal.throwIfAborted();
      finish(row);
      report.done++;
    }
  }

  function launch(work) {
    controller = new AbortController();
    const { signal } = controller;
    report.running = true;
    report.stopping = false;
    report.startedAt = Date.now();
    delete report.error;
    delete report.finishedAt;
    task = Promise.resolve().then(() => work(signal)).catch(() => {
      if (!signal.aborted) report.error = '自检未能完成，请检查本机权限后重试。';
    }).finally(() => {
      for (const row of report.rows) if (['waiting', 'running'].includes(row.status)) finish(row, true);
      report.cancelled = signal.aborted;
      report.finishedAt = Date.now();
      report.stopping = report.running = false;
      task = controller = undefined;
    });
  }
  async function request(body = {}) {
    const { action = 'status', id } = body;
    const validFields = action === 'mark' ? ['action', 'id', 'index', 'status'] : ['action', 'id'];
    if (Object.keys(body).some(name => !validFields.includes(name))) throw Error('无效的检查参数。');
    if (action === 'status') return view();
    if (action === 'stop') {
      if (controller) { report.stopping = true; controller.abort(); }
      return view();
    }
    if (task) throw Error('其他自检正在进行。');
    const entries = softwareCatalog.filter(item => id === undefined || id === item.id);
    if (!entries.length) throw Error('请选择正确的客户端。');
    const once = action === 'once' || action === 'retry-once';
    if (once) {
      const previous = report;
      if (!await confirmOnce(entries.map(item => item.label))) return view();
      if (task || previous !== report) throw Error('自检状态已变化，请重试。');
    }
    if (action === 'start' || action === 'once') {
      report = { moraiVersion, platform: process.platform, done: 0, total: entries.length,
        rows: entries.map(({ id, label }) => ({ id, label, status: 'waiting', checks: [] })) };
      launch(signal => run(entries, signal, once));
    } else {
      const row = report.rows.find(item => item.id === id);
      if (!row) throw Error('请先发起功能自检。');
      if (action === 'mark') {
        const check = Number.isInteger(body.index) && row.checks[body.index];
        if (check?.kind !== 'manual' || !['manual', 'pass', 'fail'].includes(body.status) || row.status === 'cancelled') throw Error('只能记录手动验证项。');
        check.status = body.status;
        check.updatedAt = Date.now();
        finish(row);
      } else if (action === 'retry' || action === 'retry-once') {
        Object.assign(row, { status: 'waiting', checks: [], canLive: false, needsAccess: false, testedAt: undefined });
        report.done = 0;
        report.total = 1;
        launch(signal => run(entries, signal, once));
      } else if (action === 'live' && row.canLive && row.status !== 'cancelled' && permitted(id)) {
        const previous = report;
        if (!await confirmLive(row.label)) return view();
        if (task || previous !== report || !permitted(id) || !row.canLive) throw Error('客户端状态已变化，请重新检查。');
        report.done = 0;
        report.total = 1;
        row.status = 'running';
        row.checks = row.checks.filter(item => item.kind !== 'live');
        const item = add(row, '真实账号收发与续聊', 'running', '', 'live');
        launch(async signal => {
          signal.throwIfAborted();
          const result = await live(id, signal).catch(() => ({ status: 'fail', detail: '未能完成真实对话，请检查登录和模型设置。' }));
          signal.throwIfAborted();
          Object.assign(item, result);
          finish(row);
          report.done++;
        });
      } else throw Error('此客户端暂不支持该检查。');
    }
    return view();
  }
  return { request, view, wait: () => task, close: () => { controller?.abort(); return task; } };
}
