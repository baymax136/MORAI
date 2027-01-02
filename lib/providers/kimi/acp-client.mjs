import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { localizeError } from '../../../public/error-text.js';
import { createInterface } from 'node:readline';
import { detectKimiCli } from './platform.mjs';
import { kimiVersion } from './compatibility.mjs';
import { moraiVersion } from '../../version.mjs';

const ACP_PROTOCOL_VERSION = 1;
const DEFAULT_RPC_TIMEOUT_MS = 30_000;

function mapOptionKindToChoice(kind) {
  if (kind === 'allow_once') return 'accept';
  if (kind === 'allow_always') return 'acceptForSession';
  if (kind === 'reject_once') return 'decline';
  if (kind === 'reject_always') return 'cancel';
  return '';
}

function classifyApprovalKind(toolCall) {
  const kind = String(toolCall?.kind || '').toLowerCase();
  const title = String(toolCall?.title || '').toLowerCase();
  if (kind === 'execute' || /\b(?:bash|shell|command|run)\b/.test(title)) return 'command';
  if (kind === 'edit' || kind === 'delete' || kind === 'move' || /\b(?:edit|write|file|delete)\b/.test(title)) return 'file';
  return 'permissions';
}

function formatToolCallCommand(toolCall) {
  const input = toolCall?.rawInput;
  if (input && typeof input === 'object') {
    if (typeof input.command === 'string' && input.command.trim()) return input.command.trim();
    if (typeof input.cmd === 'string' && input.cmd.trim()) return input.cmd.trim();
    if (typeof input.file_path === 'string') return input.file_path;
    if (typeof input.path === 'string') return input.path;
  }
  return '';
}

function extractUpdateText(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (content.type === 'text' && typeof content.text === 'string') return content.text;
  if (Array.isArray(content)) {
    return content.map(part => extractUpdateText(part)).filter(Boolean).join('\n');
  }
  return '';
}

export function createKimiAcpClient({ cliSpec, cliPath, home, spawnProcess = spawn } = {}) {
  let resolvedSpec = cliSpec === undefined ? detectKimiCli({ cliPath, home }) : cliSpec;
  let child = null;
  let rl = null;
  let initPromise = null;
  let supportsSteering = false;
  let version = '';
  let closed = false;
  let nextId = 1;
  const pending = new Map();
  const sessions = new Map();
  const listeners = new Set();

  function emit(sessionId) {
    for (const listener of listeners) {
      try { listener(sessionId); } catch {}
    }
  }

  function ensureSessionEntry(sessionId) {
    let entry = sessions.get(sessionId);
    if (!entry) {
      entry = {
        id: sessionId,
        loaded: false,
        cwd: '',
        configOptions: [],
        modes: null,
        commands: [],
        active: false,
        liveTurn: null,
        approvals: new Map(),
        progress: null,
        error: ''
      };
      sessions.set(sessionId, entry);
    }
    return entry;
  }

  function cleanupProcess(reason) {
    const proc = child;
    child = null;
    initPromise = null;
    supportsSteering = false;
    version = '';
    if (rl) {
      try { rl.close(); } catch {}
      rl = null;
    }
    const err = Object.assign(new Error(reason || 'Kimi Code ACP 连接已断开。'), { status: 503 });
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
    for (const ses of sessions.values()) {
      ses.loaded = false;
      ses.active = false;
      ses.modes = null;
      ses.configOptions = [];
      ses.liveTurn = null;
      ses.approvals.clear();
      emit(ses.id);
    }
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill(); } catch {}
    }
  }

  function sendJson(message) {
    if (!child || !child.stdin || child.stdin.destroyed) {
      throw Object.assign(new Error('Kimi Code ACP 进程未就绪。'), { status: 503 });
    }
    child.stdin.write(JSON.stringify(message) + '\n');
  }

  function request(method, params, { timeoutMs = DEFAULT_RPC_TIMEOUT_MS } = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          pending.delete(id);
          reject(Object.assign(new Error(`Kimi Code ACP 请求超时（${method}）。`), { status: 504 }));
        }, timeoutMs);
      }
      pending.set(id, { resolve, reject, timer, method });
      try {
        sendJson({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }

  function notify(method, params) {
    try {
      sendJson({ jsonrpc: '2.0', method, params });
    } catch {}
  }

  function handleSessionUpdate(params) {
    const sessionId = params?.sessionId;
    const update = params?.update;
    if (!sessionId || !update || typeof update !== 'object') return;
    const ses = ensureSessionEntry(sessionId);
    const kind = update.sessionUpdate;

    if (kind === 'available_commands_update' && Array.isArray(update.availableCommands)) {
      ses.commands = update.availableCommands
        .filter(cmd => cmd && typeof cmd.name === 'string')
        .map(cmd => ({
          name: cmd.name.replace(/^\//, ''),
          description: typeof cmd.description === 'string' ? cmd.description : '',
          hint: typeof cmd.input?.hint === 'string' ? cmd.input.hint : ''
        }));
      emit(sessionId);
      return;
    }

    if (kind === 'config_option_update' && Array.isArray(update.configOptions)) {
      ses.configOptions = update.configOptions;
      emit(sessionId);
      return;
    }

    if (kind === 'current_mode_update' && typeof update.currentModeId === 'string') {
      ses.modes = {
        ...(ses.modes || { availableModes: [] }),
        currentModeId: update.currentModeId
      };
      const option = ses.configOptions.find(opt => opt.id === 'mode');
      if (option) option.currentValue = update.currentModeId;
      emit(sessionId);
      return;
    }

    if (kind === 'plan' && Array.isArray(update.entries)) {
      ses.progress = update.entries
        .filter(item => item && typeof item.content === 'string')
        .slice(0, 30)
        .map(item => ({
          title: item.content,
          status: item.status === 'completed' ? 'completed'
            : item.status === 'in_progress' ? 'inProgress' : 'pending'
        }));
      emit(sessionId);
      return;
    }

    if (!ses.liveTurn) return;

    if (kind === 'agent_thought_chunk') {
      const chunk = extractUpdateText(update.content);
      if (chunk) {
        ses.liveTurn.thought = (ses.liveTurn.thought + chunk).slice(0, 12_000);
        emit(sessionId);
      }
      return;
    }

    if (kind === 'agent_message_chunk') {
      const chunk = extractUpdateText(update.content);
      if (chunk) {
        if (ses.liveTurn.needBreak && ses.liveTurn.text && !ses.liveTurn.text.endsWith('\n\n')) {
          ses.liveTurn.text += ses.liveTurn.text.endsWith('\n') ? '\n' : '\n\n';
        }
        ses.liveTurn.needBreak = false;
        ses.liveTurn.text += chunk;
        ses.liveTurn.stepText = (ses.liveTurn.stepText || '') + chunk;
        emit(sessionId);
      }
      return;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const toolCallId = String(update.toolCallId || '');
      if (!toolCallId) return;
      if (kind === 'tool_call' && !ses.liveTurn.tools.has(toolCallId)) {
        if (ses.liveTurn.text) ses.liveTurn.needBreak = true;
        ses.liveTurn.stepText = '';
      }
      const existing = ses.liveTurn.tools.get(toolCallId) || {
        id: `live-tool-${toolCallId}`,
        toolCallId,
        label: update.title || '工具调用',
        status: 'inProgress',
        summary: ''
      };
      if (typeof update.title === 'string' && update.title) existing.label = update.title;
      if (typeof update.status === 'string') {
        existing.status = update.status === 'completed' ? 'completed'
          : update.status === 'failed' ? 'failed' : 'inProgress';
      }
      const outText = extractUpdateText(update.content) ||
        (typeof update.rawOutput === 'string' ? update.rawOutput : '');
      if (outText) existing.summary = outText.trim().split('\n')[0].slice(0, 180);
      ses.liveTurn.tools.set(toolCallId, existing);
      emit(sessionId);
    }
  }

  function approveYoloTools(ses) {
    if (!ses.active || !ses.loaded || ses.changingMode || closed) return;
    const modes = [ses.modes?.currentModeId, ses.configOptions.find(opt => opt.id === 'mode')?.currentValue].filter(Boolean);
    if (!modes.length || !modes.every(mode => mode === 'yolo')) return;
    for (const [id, req] of ses.approvals) {
      // Unknown options may be shown for manual review. Only a genuine
      // allow_once option can be selected on the user's behalf.
      if (!req.allowOnce) continue;
      try {
        sendJson({ jsonrpc: '2.0', id: req.rpcId, result: { outcome: { outcome: 'selected', optionId: req.allowOnce } } });
        ses.approvals.delete(id);
      } catch { req.allowOnce = undefined; }
    }
  }

  function handlePermissionRequest(rpcId, params) {
    const sessionId = params?.sessionId;
    if (!sessionId) {
      try {
        sendJson({ jsonrpc: '2.0', id: rpcId, result: { outcome: { outcome: 'cancelled' } } });
      } catch {}
      return;
    }
    const ses = ensureSessionEntry(sessionId);
    const toolCall = params.toolCall || {};
    const options = Array.isArray(params.options) ? params.options : [];
    const optionMap = new Map();
    const choices = [];
    for (const opt of options) {
      if (!opt?.optionId) continue;
      const mapped = mapOptionKindToChoice(opt.kind);
      if (mapped && !optionMap.has(mapped)) {
        optionMap.set(mapped, opt.optionId);
        choices.push(mapped);
      }
    }
    const allowOnce = toolCall.toolCallId && optionMap.get('accept');
    if (!choices.length && options.length) {
      optionMap.set('accept', options[0].optionId);
      choices.push('accept');
    }
    if (!optionMap.has('decline')) {
      choices.push('decline');
    }
    const approvalId = randomUUID();
    const command = formatToolCallCommand(toolCall);
    const title = typeof toolCall.title === 'string' ? toolCall.title.trim() : '';
    const reason = title && title !== command ? title : (command ? '' : 'Kimi Code 请求执行工具操作');
    ses.approvals.set(approvalId, {
      id: approvalId,
      rpcId,
      allowOnce,
      kind: classifyApprovalKind(toolCall),
      command: command || undefined,
      reason: reason || undefined,
      cwd: ses.cwd || undefined,
      choices,
      optionMap
    });
    approveYoloTools(ses);
    emit(sessionId);
  }

  function handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); }
    catch { return; }

    // Response to one of our outgoing JSON-RPC requests.
    if (msg.id !== undefined && !msg.method) {
      const waiter = pending.get(msg.id);
      if (!waiter) return;
      pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.error) {
        const details = msg.error.data?.details;
        const rawMessage = (typeof details === 'string' ? details.trim() : details?.message) || msg.error.message || '';
        const lockedByOtherInstance = /in use by another/i.test(rawMessage);
        const friendly = lockedByOtherInstance
          ? '该会话当前正由另一个 Kimi Code Desktop 或 CLI 实例占用。你可以继续在手机实时浏览历史，如需从手机发送或修改设置，请先在桌面端关闭/停止该会话，或在手机新建会话。'
          : localizeError(details, localizeError(msg.error.data, localizeError(msg.error, 'Kimi Code ACP 返回错误，请稍后重试。')));
        waiter.reject(Object.assign(new Error(friendly), {
          code: msg.error.code,
          data: msg.error.data,
          status: lockedByOtherInstance ? 409 : 500,
          beforeSend: lockedByOtherInstance,
          lockedByOtherInstance
        }));
      } else {
        waiter.resolve(msg.result);
      }
      return;
    }

    // Incoming notification from agent.
    if (msg.method && msg.id === undefined) {
      if (msg.method === 'session/update') {
        handleSessionUpdate(msg.params);
      }
      return;
    }

    // Incoming request from agent (expects JSON-RPC response).
    if (msg.method && msg.id !== undefined) {
      if (msg.method === 'session/request_permission') {
        handlePermissionRequest(msg.id, msg.params);
        return;
      }
      try {
        sendJson({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: `Unsupported client method: ${msg.method}` }
        });
      } catch {}
    }
  }

  async function ensureReady() {
    if (closed) throw Object.assign(new Error('Kimi Code ACP 客户端已关闭。'), { status: 503 });
    if (initPromise) return initPromise;
    if (cliSpec === undefined) resolvedSpec = detectKimiCli({ cliPath, home });
    if (!resolvedSpec) {
      throw Object.assign(new Error('未检测到 Kimi Code CLI，请先安装 @moonshot-ai/kimi-code。'), { status: 409, beforeSend: true });
    }
    initPromise = (async () => {
      const env = {
        ...process.env,
        ...(home ? { KIMI_CODE_HOME: home } : {}),
        ...(resolvedSpec.envExtra || {})
      };
      const proc = spawnProcess(resolvedSpec.command, [...resolvedSpec.argsPrefix, 'acp'], {
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      child = proc;
      rl = createInterface({ input: proc.stdout });
      rl.on('line', handleLine);
      proc.stderr?.on('data', () => {});
      proc.once('error', error => {
        if (child === proc) cleanupProcess(`Kimi Code ACP 启动失败：${error.message}`);
      });
      proc.once('exit', (code, signal) => {
        if (child === proc) {
          cleanupProcess(`Kimi Code ACP 进程已退出（${signal || code}）。`);
        }
      });
      const initResult = await request('initialize', {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'morai', version: moraiVersion }
      }, { timeoutMs: 15_000 });
      supportsSteering = initResult?._meta?.steering?.supported === true;
      version = kimiVersion(initResult?.agentInfo?.version);
      return initResult;
    })().catch(error => {
      cleanupProcess(error.message);
      throw error;
    });
    return initPromise;
  }

  async function ensureSession(sessionId, cwd) {
    await ensureReady();
    const ses = ensureSessionEntry(sessionId);
    const targetCwd = cwd || ses.cwd || homedir();
    ses.cwd = targetCwd;
    if (ses.loaded) return ses;
    const result = await request('session/resume', {
      sessionId,
      cwd: targetCwd,
      mcpServers: []
    }, { timeoutMs: 20_000 });
    ses.loaded = true;
    if (Array.isArray(result?.configOptions)) ses.configOptions = result.configOptions;
    if (result?.modes) ses.modes = result.modes;
    emit(sessionId);
    return ses;
  }

  async function createSession(cwd) {
    await ensureReady();
    const targetCwd = cwd || homedir();
    const result = await request('session/new', {
      cwd: targetCwd,
      mcpServers: []
    }, { timeoutMs: 20_000 });
    const sessionId = result?.sessionId;
    if (!sessionId) throw new Error('Kimi Code 未返回新会话编号。');
    const ses = ensureSessionEntry(sessionId);
    ses.loaded = true;
    ses.cwd = targetCwd;
    if (Array.isArray(result?.configOptions)) ses.configOptions = result.configOptions;
    if (result?.modes) ses.modes = result.modes;
    emit(sessionId);
    return { sessionId, configOptions: ses.configOptions, modes: ses.modes };
  }

  async function sendPrompt(sessionId, cwd, promptParts, { displayText = '', attachments = [], references = [], baseTurnCount = 0, baseTurnIds, requestId, signal } = {}) {
    const ses = await ensureSession(sessionId, cwd);
    signal?.throwIfAborted();
    ses.active = true;
    ses.error = '';
    ses.liveTurn = {
      id: 'live:' + randomUUID(),
      requestId,
      baseTurnCount,
      baseTurnIds: Array.isArray(baseTurnIds) ? new Set(baseTurnIds) : null,
      userText: displayText,
      attachments,
      references,
      thought: '',
      text: '',
      stepText: '',
      needBreak: false,
      tools: new Map(),
      startedAt: Date.now()
    };
    emit(sessionId);
    try {
      const result = await request('session/prompt', {
        sessionId,
        prompt: promptParts
      }, { timeoutMs: 0 });
      return result;
    } finally {
      ses.active = false;
      ses.liveTurn = null;
      for (const req of ses.approvals.values()) {
        try {
          sendJson({ jsonrpc: '2.0', id: req.rpcId, result: { outcome: { outcome: 'cancelled' } } });
        } catch {}
      }
      ses.approvals.clear();
      emit(sessionId);
    }
  }

  async function cancel(sessionId) {
    if (!child) return;
    const ses = sessions.get(sessionId);
    if (ses) {
      for (const req of ses.approvals.values()) {
        try {
          sendJson({ jsonrpc: '2.0', id: req.rpcId, result: { outcome: { outcome: 'cancelled' } } });
        } catch {}
      }
      ses.approvals.clear();
    }
    notify('session/cancel', { sessionId });
    emit(sessionId);
  }

  async function releaseSession(sessionId) {
    const session = sessions.get(sessionId);
    if (!session?.loaded) return;
    if (session.active) throw Object.assign(new Error('当前 Kimi 轮次仍在 ACP 中运行。'), { status: 409 });
    await request('session/close', { sessionId });
    session.loaded = false;
    emit(sessionId);
  }

  async function steer(sessionId, prompt) {
    if (!supportsSteering || !sessions.get(sessionId)?.active) return false;
    try {
      const result = await request('_session/steering', { sessionId, prompt }, { timeoutMs: 8000 });
      if (result?.outcome === 'promptRequired') return false;
      if (['injected', 'startedNewTurn'].includes(result?.outcome)) return true;
      throw Object.assign(new Error('Kimi Code 引导结果尚未确认，请查看会话。'), { status: 409, uncertain: true });
    } catch (error) {
      if (error.code === -32601) {
        supportsSteering = false;
        return false;
      }
      if ([503, 504].includes(error.status)) error.uncertain = true;
      throw error;
    }
  }

  async function setConfigOption(sessionId, cwd, configId, value) {
    const ses = await ensureSession(sessionId, cwd);
    const result = await request('session/set_config_option', {
      sessionId,
      configId,
      value
    }, { timeoutMs: 15_000 });
    if (Array.isArray(result?.configOptions)) ses.configOptions = result.configOptions;
    emit(sessionId);
    return ses.configOptions;
  }

  async function setMode(sessionId, cwd, modeId) {
    const ses = await ensureSession(sessionId, cwd);
    ses.changingMode = true;
    try {
      await request('session/set_mode', { sessionId, modeId }, { timeoutMs: 15_000 });
    } finally {
      ses.changingMode = false;
    }
    ses.modes = {
      ...(ses.modes || { availableModes: [] }),
      currentModeId: modeId
    };
    const modeOption = ses.configOptions.find(opt => opt.id === 'mode');
    if (modeOption) modeOption.currentValue = modeId;
    approveYoloTools(ses);
    emit(sessionId);
    return ses.modes;
  }

  async function respondApproval(sessionId, body) {
    const ses = sessions.get(sessionId);
    const id = typeof body?.id === 'string' ? body.id : '';
    const decision = typeof body?.decision === 'string' ? body.decision : '';
    const req = ses?.approvals.get(id);
    if (!req) throw Object.assign(new Error('该审批请求已失效或已被处理。'), { status: 404 });
    ses.approvals.delete(id);
    const optionId = req.optionMap.get(decision);
    const outcome = optionId
      ? { outcome: 'selected', optionId }
      : { outcome: 'cancelled' };
    sendJson({ jsonrpc: '2.0', id: req.rpcId, result: { outcome } });
    emit(sessionId);
  }

  function getSessionState(sessionId) {
    const ses = sessions.get(sessionId);
    if (!ses) return null;
    return {
      loaded: ses.loaded,
      active: ses.active,
      version,
      configOptions: ses.configOptions,
      modes: ses.modes,
      commands: ses.commands,
      progress: ses.progress,
      liveTurn: ses.liveTurn ? {
        id: ses.liveTurn.id,
        requestId: ses.liveTurn.requestId,
        baseTurnCount: ses.liveTurn.baseTurnCount,
        baseTurnIds: ses.liveTurn.baseTurnIds,
        userText: ses.liveTurn.userText,
        attachments: ses.liveTurn.attachments,
        references: ses.liveTurn.references,
        thought: ses.liveTurn.thought,
        text: ses.liveTurn.text,
        stepText: ses.liveTurn.stepText,
        tools: [...ses.liveTurn.tools.values()],
        startedAt: ses.liveTurn.startedAt
      } : null,
      approvals: [...ses.approvals.values()].map(({ id, kind, command, reason, cwd, choices }) => ({
        id, kind, command, reason, cwd, choices
      }))
    };
  }

  function onSessionEvent(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  async function close() {
    closed = true;
    cleanupProcess('Kimi Code ACP 客户端已关闭。');
  }

  return {
    get spec() { return resolvedSpec; },
    get version() { return version; },
    isAvailable: () => Boolean(resolvedSpec),
    ensureReady,
    ensureSession,
    createSession,
    sendPrompt,
    releaseSession,
    canSteer: sessionId => supportsSteering && sessions.get(sessionId)?.active === true,
    steer,
    cancel,
    setConfigOption,
    setMode,
    respondApproval,
    getSessionState,
    onSessionEvent,
    close
  };
}
