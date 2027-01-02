import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { localizeError, modelRetryLabel } from '../../../public/error-text.js';
import { attachmentType, maxAttachments } from '../../../public/attachment-types.js';
import { composeDocumentInput } from '../../attachments.mjs';
import { pendingRequest } from '../../conversation-activity.mjs';
import { takeQueuedMessage } from '../../queued-message.mjs';
import { workspaceDirectory } from '../../create-native.mjs';
import { validateWorkspaceName } from '../../custom-workspaces.mjs';
import { publicReference, referenceIds, selectedReferences } from '../../references.mjs';
import { pathKey } from '../../thread-index.mjs';
import { setPinnedThread } from '../../thread-pins.mjs';
import { customThreadTitle } from '../../thread-titles.mjs';
import { listConfiguredMcpForClient } from '../../mcp-manager.mjs';
import { searchTranscriptFiles } from '../../thread-search.mjs';
import { collectThreadArtifacts } from '../../workspace-files.mjs';
import { defaultCapabilities } from '../base.mjs';
import { createKimiAcpClient } from './acp-client.mjs';
import { compareKimiVersion, kapPutSince, kimiCompatibility, testedKimiVersions } from './compatibility.mjs';
import { createKimiIndexStore, resolveSessionWirePath } from './index-store.mjs';
import { createKimiScanner } from './index-scan.mjs';
import { createKimiKapClient, kapSessionPath } from './kap-client.mjs';
import { defaultKimiHome, detectKimiCli, detectKimiDesktopInstall, kimiDataExists, readKimiConfig } from './platform.mjs';
import { createKimiQuotaReader } from './quota.mjs';
import { createKimiReferenceCatalog } from './references.mjs';
import { createKimiTranscriptStore, parseKimiWire } from './transcript-store.mjs';

function extractConfigValue(configOptions, id) {
  const opt = Array.isArray(configOptions) ? configOptions.find(item => item?.id === id) : null;
  if (!opt) return { value: '', name: '', options: [] };
  const value = typeof opt.currentValue === 'string' ? opt.currentValue : '';
  const options = Array.isArray(opt.options) ? opt.options : [];
  const matched = options.find(item => item.value === value);
  return {
    value,
    name: matched?.name || value,
    options
  };
}

function acpParts(parts) {
  return parts.map(part => part.type === 'image'
    ? { type: 'image', data: part.bytes.toString('base64'), mimeType: part.mimeType } : part);
}

async function kapContent(server, entry) {
  const content = [];
  const deadline = Date.now() + 15_000;
  for (const part of entry.promptParts) {
    if (part.type !== 'image') {
      content.push(part);
      continue;
    }
    if (!server.fileUpload) {
      content.push({ type: 'image', source: {
        kind: 'base64', media_type: part.mimeType, data: part.bytes.toString('base64')
      } });
      continue;
    }
    // File IDs are scoped to this KAP server. Upload before submitting the
    // prompt so an interrupted upload can never be mistaken for delivery.
    entry.signal?.throwIfAborted();
    const form = new FormData();
    form.append('expires_in_sec', '86400');
    form.append('file', new Blob([part.bytes], { type: part.mimeType }), part.name);
    try {
      const timeout = deadline - Date.now();
      if (timeout <= 0) throw new Error('图片上传超时');
      const file = await server.request('/api/v1/files', form, { timeout });
      if (typeof file?.id !== 'string' || !file.id.trim()) throw new Error('缺少文件编号');
      content.push({ type: 'image', source: { kind: 'file', file_id: file.id } });
    } catch (cause) {
      throw Object.assign(new Error('图片上传到 Kimi 失败，消息尚未发送。请检查 Kimi 连接后重试。', { cause }),
        { status: cause?.status || 502, beforeSend: true });
    }
  }
  return content;
}

function buildModelSettings(config, acpState) {
  const acpModels = extractConfigValue(acpState?.configOptions, 'model');
  const acpThinking = extractConfigValue(acpState?.configOptions, 'thinking');
  const acpEfforts = acpThinking.options.map(opt => opt.value).filter(Boolean);
  const models = [];

  if (acpModels.options.length) {
    for (const opt of acpModels.options) {
      const cfg = config?.models?.[opt.value];
      const efforts = cfg?.efforts?.length ? cfg.efforts : acpEfforts;
      models.push({
        id: opt.value,
        name: opt.name || cfg?.name || opt.value,
        efforts,
        defaultEffort: cfg?.defaultEffort || acpThinking.value || efforts[0] || '',
        speeds: []
      });
    }
  } else {
    for (const cfg of Object.values(config?.models || {})) {
      models.push({
        id: cfg.id,
        name: cfg.name || cfg.id,
        efforts: cfg.efforts || [],
        defaultEffort: cfg.defaultEffort || config?.defaultEffort || '',
        speeds: []
      });
    }
  }

  return {
    current: {
      model: acpModels.value || config?.defaultModel || models[0]?.id || '',
      effort: acpThinking.value || config?.defaultEffort || ''
    },
    models
  };
}

function buildPermissionSettings(config, acpState) {
  const acpMode = extractConfigValue(acpState?.configOptions, 'mode');
  const modesFromOptions = acpMode.options.map(opt => opt.value).filter(Boolean);
  const modesFromModes = Array.isArray(acpState?.modes?.availableModes)
    ? acpState.modes.availableModes.map(mode => mode.id).filter(Boolean)
    : [];
  const modes = modesFromOptions.length ? modesFromOptions
    : modesFromModes.length ? modesFromModes
    : ['default', 'plan', 'auto', 'yolo'];
  const current = acpMode.value || acpState?.modes?.currentModeId || config?.defaultPermissionMode || 'default';
  return { current, modes };
}

function formatReferencesPrefix(references) {
  if (!references?.length) return '';
  const lines = references.map(ref => {
    const label = ref.name || ref.label || ref.id;
    return ref.path ? `- ${label} (${ref.path})` : `- ${label}`;
  });
  return ['# References mentioned by the user:', ...lines, ''].join('\n');
}

function kapAgentConfig(settings) {
  const config = {};
  if (typeof settings?.model === 'string' && settings.model) config.model = settings.model;
  if (typeof settings?.effort === 'string' && settings.effort) config.thinking = settings.effort;
  const mode = settings?.permissionMode;
  if (['default', 'plan', 'auto', 'yolo'].includes(mode)) {
    config.permission_mode = mode === 'default' || mode === 'plan' ? 'manual' : mode;
    config.plan_mode = mode === 'plan';
  }
  return config;
}

function kapPermission(profile) {
  return profile?.plan_mode ? 'plan' : profile?.permission_mode === 'manual' ? 'default' : profile?.permission_mode;
}

function idleKapSession({ session, prompts }) {
  return session.activity === 'idle' && (!session.pending_interaction || session.pending_interaction === 'none') &&
    !prompts.active && !prompts.queued.length;
}

const kapDecisions = new Map([
  ['accept', { decision: 'approved' }],
  ['acceptForSession', { decision: 'approved', scope: 'session' }],
  ['decline', { decision: 'rejected' }]
]);

function kapInteractionsView(interactions, cwd) {
  const approvals = [];
  const questions = [];
  for (const item of interactions ?? []) {
    const req = item.request;
    if (item.kind === 'approval') {
      const input = req?.tool_input_display;
      approvals.push({ id: item.interaction_id, kind: 'permissions', cwd,
        reason: [req?.tool_name, req?.action].filter(Boolean).join(' · '),
        ...(item.autoStatus && { autoStatus: item.autoStatus }),
        command: typeof input === 'string' ? input : input == null ? undefined : JSON.stringify(input, null, 2),
        choices: [...kapDecisions.keys()] });
    } else if (item.kind === 'question') {
      questions.push({ key: item.interaction_id, questions: req.questions.map(q => ({
        id: q.id, title: q.question, header: q.header, options: q.options, custom: q.allow_other === true
      })) });
    }
  }
  return { approvals, questions };
}

export function createKimiProvider({
  id = 'kimi',
  label = 'Kimi Code',
  accountLabel = '默认',
  isDefaultAccount = true,
  workspaceMode = 'isolated',
  sharedHome,
  home = defaultKimiHome(),
  cliPath,
  moraiData,
  uploads,
  acpClient,
  kapClient,
  quotaReader,
  onActivity,
  getClientDefaults
} = {}) {
  const effectiveSharedHome = !isDefaultAccount && workspaceMode === 'shared' ? sharedHome : undefined;
  const pinsPath = moraiData ? join(moraiData, effectiveSharedHome ? 'thread-pins-kimi.json' : `thread-pins-${id}.json`) : undefined;
  const indexStore = createKimiIndexStore(home, pinsPath, { sharedHome: effectiveSharedHome });
  const scanThreads = createKimiScanner(home, pinsPath, effectiveSharedHome);
  const transcriptStore = createKimiTranscriptStore(home, indexStore, { uploads, agentId: id });
  const referenceCatalog = createKimiReferenceCatalog(home, { sharedHome: effectiveSharedHome });
  const acp = acpClient || createKimiAcpClient({ cliPath, home });
  const kap = kapClient ?? (acpClient ? null : createKimiKapClient({ cliPath, home }));
  const quota = quotaReader || createKimiQuotaReader({ home, groupLabel: label, kap });
  const tracks = new Map();
  const promptQueues = new Map();
  const activeDispatch = new Set();
  const steeringDispatch = new Set();
  const dispatchRetries = new Map();
  const failedDispatches = new Map();
  const kapProfiles = new Map();
  const changingMode = new Set();
  let closed = false;
  let mcpConfigCache = { at: 0, servers: [] };

  function selectedModel(threadId, runtime, acpState, saved, config) {
    const profile = kapProfiles.get(threadId);
    const session = runtime?.session;
    const live = session?.agent_config?.model || session?.agent?.model || session?.model;
    if (typeof live === 'string' && live) return live;
    if (runtime && profile?.model && (saved?.modelRevision ?? 0) <= (profile.modelRevision ?? 0)) return profile.model;
    const acpModel = !runtime && extractConfigValue(acpState?.configOptions, 'model').value;
    return acpModel || saved?.modelAlias || getClientDefaults?.('kimi')?.model || config.defaultModel || '';
  }

  function listSubagentsSync(threadId) {
    const info = findThread(threadId);
    if (!info?.sessionDir) return [];
    const agentsDir = join(info.sessionDir, 'agents');
    if (!existsSync(agentsDir)) return [];
    const results = [];
    try {
      for (const dir of readdirSync(agentsDir, { withFileTypes: true })) {
        if (!dir.isDirectory() || dir.name === 'main') continue;
        const wirePath = join(agentsDir, dir.name, 'wire.jsonl');
        if (!existsSync(wirePath)) continue;
        let st = null;
        try { st = statSync(wirePath); } catch {}
        let title = dir.name;
        let preview = '';
        try {
          const lines = readFileSync(wirePath, 'utf8').split(/\r?\n/).filter(Boolean);
          for (const line of lines.slice(0, 20)) {
            const row = JSON.parse(line);
            if (row?.type === 'turn.prompt') {
              const txt = Array.isArray(row.input) ? row.input.map(p => p?.text || '').join(' ') : String(row.input || '');
              const clean = txt.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
              if (clean) { preview = clean.slice(0, 140); title = clean.slice(0, 48); break; }
            }
          }
        } catch {}
        results.push({
          id: dir.name,
          name: dir.name,
          title,
          preview,
          status: 'completed',
          running: false,
          stepCount: 0,
          updatedAt: st?.mtimeMs || 0
        });
      }
    } catch {}
    return results.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function readSubagentSync(threadId, subId) {
    const info = findThread(threadId);
    if (!info?.sessionDir || !subId || !/^[A-Za-z0-9_.:-]{1,120}$/.test(subId)) return { turns: [], items: [] };
    const wirePath = join(info.sessionDir, 'agents', subId, 'wire.jsonl');
    if (!existsSync(wirePath)) return { turns: [], items: [] };
    const raw = readFileSync(wirePath, 'utf8');
    const rows = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try { rows.push(JSON.parse(trimmed)); } catch {}
    }
    const parsed = parseKimiWire(rows, { config: readKimiConfig(home) });
    const slice = parsed.turns.slice(-30);
    return {
      turns: slice.map(({ id: tid, status, error, saved }) => ({ id: tid, status, error, saved })),
      items: slice.flatMap(t => t.items)
    };
  }

  function readConfiguredMcp(cwd) {
    const now = Date.now();
    if (mcpConfigCache.cwd === cwd && now - mcpConfigCache.at < 8000) return mcpConfigCache.servers;
    const servers = listConfiguredMcpForClient('kimi', home, cwd, sharedHome);
    mcpConfigCache = { at: now, cwd, servers };
    return servers;
  }

  const unsubscribeAcp = acp.onSessionEvent?.(sessionId => {
    const track = tracks.get(sessionId);
    if (!track) return;
    track.signature = '';
    push(track);
  });

  function hasAcp() {
    return Boolean(acp?.isAvailable?.());
  }

  function modeLabel() {
    return kap?.connected() ? 'KAP 实时' : hasAcp() ? 'ACP 实时' : kap?.available() ? 'KAP 待连接' : '本地只读';
  }

  function getCapabilities() {
    const live = hasAcp() || Boolean(kap?.available());
    return defaultCapabilities({
      cdp: false,
      remoteControl: false,
      quota: true,
      goal: false,
      followUps: true,
      slashCommands: live,
      references: true,
      createWorkspace: true,
      sendMessages: live,
      createThread: live
    });
  }

  function connectionInfo(runtime, ses, allowDefault = false) {
    if (ses?.active || (!runtime && ses?.loaded)) return { version: ses.version, source: 'acp' };
    if (runtime) return runtime.server;
    const fallback = kap?.compatibility?.() ?? {};
    return allowDefault || fallback.issue === 'protocol' ? fallback : {};
  }

  async function versionInfo() {
    const installed = kap?.installedVersion?.(true) || '';
    const servers = await kap?.servers?.() ?? [];
    const runtimes = servers.map(({ source, version, issue }) => ({ source, version, issue }));
    if (!servers.length && kap?.compatibility?.().issue) runtimes.push(kap.compatibility());
    if (acp.version) runtimes.push({ source: 'acp', version: acp.version });
    return { installed, runtimes };
  }

  function phoneCapabilities(endpoint, threadId) {
    const live = hasAcp() || kap?.available();
    const desktopInstall = detectKimiDesktopInstall();
    const cli = detectKimiCli({ cliPath, home });
    const { version, issue, source } = connectionInfo(tracks.get(threadId)?.kap, acp.getSessionState?.(threadId), !threadId);
    const installed = kap?.installedVersion?.();
    const notice = kimiCompatibility(version, issue, { source, installed });
    const runtime = { desktop: '桌面内置 KAP', cli: 'CLI · KAP', acp: 'CLI · ACP' }[source] || 'KAP';
    return {
      mode: modeLabel(),
      remoteControl: false,
      operations: [
        ['Kimi Code 版本', [
          version ? runtime + ' ' + version + (testedKimiVersions.includes(version) ? '（已验证）' : '') : '连接后检测',
          installed && '已安装 CLI ' + installed, notice && notice.summary + '。' + notice.detail
        ].filter(Boolean).join(' · ')],
        ['会话与消息', live
          ? '连接当前账号的 Kimi KAP 实例，支持排队和运行中引导。已在 ACP 中运行的轮次继续由 ACP 处理。'
          : '当前为只读历史模式，可浏览 Kimi Code Desktop 与 CLI 共享的本地会话记录、工具输出与待办进度。安装 Kimi Code CLI 后可开启实时控制。'],
        ['模型与权限', live
          ? '支持切换 Kimi Code 模型、思考深度（low / high / max）及权限模式（default / plan / auto / yolo）。'
          : '切换模型与权限模式需要安装 Kimi Code CLI。'],
        ['审批处理', live
          ? 'Kimi Code 请求命令执行或文件改动审批时，会在手机端弹出审批卡片，支持批准一次、本会话允许或拒绝。'
          : '实时审批需要 Kimi Code CLI ACP 模式。'],
        ['斜杠命令与引用', live
          ? '支持调用 Kimi Code 会话内可用斜杠命令，并引用本地技能、工作区技能及 MCP 服务器。'
          : '可浏览和查看 Kimi Code 本地技能与 MCP 服务器。'],
        ['剩余额度', '可查看 Kimi Code 的 5 小时剩余额度和重置倒计时。账号提供月总额度时也会显示。点顶部额度环可手动刷新。'],
        ['客户端环境', [
          cli ? `CLI：已就绪（${cli.displayPath}）` : 'CLI：未检测到',
          desktopInstall ? 'Desktop：已安装' : 'Desktop：未检测到'
        ].join(' · ')]
      ]
    };
  }

  async function listThreads({ overview = false } = {}) {
    const stored = await scanThreads(overview);
    const probes = [];
    for (const row of stored.threads) {
      const ses = acp.getSessionState?.(row.id);
      if (ses?.active) row.running = true;
      if (!overview) continue;
      if (ses?.approvals?.length) Object.assign(row, pendingRequest('approval', ses.approvals[0].id));
      if (ses?.active || activeDispatch.has(row.id)) row.running = row.activeHere = true;
      const runtime = tracks.get(row.id)?.kap;
      if (runtime) applyRuntime(row, runtime);
      else if (kap && !ses?.active && (row.running || !row.resultAt && row.updatedAt > Date.now() - 86400_000)) {
        probes.push(row);
      }
    }
    function applyRuntime(row, runtime) {
      if (!runtime || runtime.prompts.active?.status === 'failed') return;
      if (runtime.session.activity === 'turn' || runtime.prompts.active?.status === 'running') {
        row.running = row.activeHere = true;
        // Only a confirmed KAP prompt can be rediscovered after restart.
        // A wire tail or a stdio ACP session alone is insufficient.
        row.restartSafe = runtime.prompts.active?.status === 'running' && !acp.getSessionState?.(row.id)?.active;
      }
      const action = runtime?.session.pending_interaction;
      if (action === 'approval' || action === 'question') {
        const track = tracks.get(row.id);
        const pending = track?.interactionsFor === runtime ? track.kapInteractions : undefined;
        const interaction = pending?.find(item => item.kind === action) ?? pending?.[0];
        if (!pending || interaction) Object.assign(row, pendingRequest(interaction?.kind ?? action,
          interaction?.interaction_id ?? runtime.prompts.active?.prompt_id));
      }
    }
    // Only ask already running KAP instances. Never start a client or resume a session for the overview.
    if (!probes.length) return stored;
    probes.sort((a, b) => Number(a.running) - Number(b.running) || a.updatedAt - b.updatedAt);
    let finished = false;
    async function probe() {
      while (!finished && probes.length) {
        const row = probes.pop();
        try {
          const runtime = await findKap(row.id);
          if (!finished) applyRuntime(row, runtime);
        } catch { /* Keep the wire state. */ }
      }
    }
    let timer;
    await Promise.race([Promise.all(Array.from({ length: Math.min(probes.length, 4) }, probe)),
      new Promise(resolve => { timer = setTimeout(resolve, 3000); })]);
    finished = true;
    clearTimeout(timer);
    return stored;
  }

  function findThread(id) {
    return indexStore.find(id);
  }

  function attachmentView(threadId, fileId, name, kind) {
    return { name, kind, url: `/api/agents/${encodeURIComponent(id)}/threads/${encodeURIComponent(threadId)}/upload/${encodeURIComponent(fileId)}` };
  }

  function findKap(threadId, start = false) {
    if (acp.getSessionState?.(threadId)?.active || activeDispatch.has(threadId)) return null;
    return kap?.findSession(threadId, { start }) ?? null;
  }

  async function sendKap(threadId, runtime, entry, immediate) {
    await acp.releaseSession?.(threadId);
    entry.signal?.throwIfAborted();
    const { server } = runtime;
    const content = await kapContent(server, entry);
    entry.signal?.throwIfAborted();
    const steer = immediate && runtime.prompts.active?.status === 'running' && server.issue !== 'steer';
    const path = kapSessionPath(threadId);
    const promptId = entry.clientId ?? entry.id;
    const submission = {
      content,
      metadata: { morai: { text: entry.displayText, attachmentNames: entry.attachments.map(file => file.name), draft: entry.body } }
    };
    if (!server.fileUpload && content.some(part => part.type === 'image') &&
        Buffer.byteLength(JSON.stringify({ ...submission, prompt_id: promptId, delivery: 'queue' })) > 1024 * 1024) {
      throw Object.assign(new Error('当前 Kimi 连接不支持单独上传图片，消息过大。请缩小图片或升级 Kimi 后重试。'),
        { status: 413, beforeSend: true });
    }
    let result;
    // The current API reports how Kimi actually accepted the prompt. Legacy
    // POSTs cannot distinguish a steer from a turn that just finished.
    let usePut = compareKimiVersion(server.version, kapPutSince) >= 0 && !server.legacyPrompts;
    if (usePut) {
      try {
        result = await server.request(`${path}/prompts/${encodeURIComponent(promptId)}`,
          { ...submission, delivery: steer ? 'steer' : 'queue' }, { method: 'PUT', timeout: 15_000 });
      } catch (error) {
        if (!error.missingEndpoint || !error.beforeSend) throw error;
        server.legacyPrompts = true;
        usePut = false;
        entry.signal?.throwIfAborted();
      }
    }
    if (!usePut) {
      result = await server.request(`${path}/${steer ? 'steer' : 'prompts'}`,
        { ...submission, prompt_id: promptId }, { timeout: 15_000 });
    }
    // The phone can close its stream immediately after sending. Keep a
    // lightweight watch until this provider's prompts have finished.
    if (!closed) {
      const track = trackFor(threadId);
      // A queued prompt may lose its metadata in a KAP snapshot. Remember
      // only IDs actually submitted to this particular server and session.
      if (track.sentServer !== server) {
        track.sentServer = server;
        track.sentPrompts = new Set();
      }
      track.sentPrompts.add(promptId);
      if (result?.prompt_id) track.sentPrompts.add(result.prompt_id);
      while (track.sentPrompts.size > 128) track.sentPrompts.delete(track.sentPrompts.values().next().value);
      track.background = true;
      if (!track.clients.size) schedulePoll(track);
    }
    const steered = result?.accepted_as ? result.accepted_as === 'steer' :
      steer && !['queued', 'blocked', 'failed'].includes(result?.status);
    return { delivery: steered ? 'steered' : 'next' };
  }

  async function readKapInteractions(threadId, runtime) {
    const { items } = await runtime.server.request(`${kapSessionPath(threadId)}/interactions`);
    return Array.isArray(items) ? items : [];
  }

  async function submitApproval(threadId, runtime, key, decision) {
    const decisions = tracks.get(threadId)?.decisions;
    if (['sending', 'resolved'].includes(decisions?.get(key))) {
      throw Object.assign(new Error('该审批请求正在处理或已处理。'), { status: 409 });
    }
    decisions?.set(key, 'sending');
    try {
      await runtime.server.request(`${kapSessionPath(threadId)}/interactions/${encodeURIComponent(key)}`, {
        kind: 'approval', ...decision
      });
      decisions?.set(key, 'resolved');
    } catch (error) {
      decisions?.set(key, 'failed');
      throw error;
    }
  }

  function managedPrompt(track, runtime, prompt) {
    return !!(prompt?.metadata?.morai || (prompt?.prompt_id && track.sentServer === runtime?.server &&
      track.sentPrompts?.has(prompt.prompt_id)) || (track.selectedYolo && track.selectedYolo === runtime?.server));
  }

  async function pendingInteractions(track, runtime) {
    const id = track.id;
    const active = runtime?.prompts.active;
    const pending = runtime?.session?.pending_interaction;
    const items = ['approval', 'question'].includes(pending) ? await readKapInteractions(id, runtime) : [];
    // Never grant permissions based on a default, saved transcript or old
    // profile. Only act for a MORAI turn or a session explicitly set here.
    const managed = managedPrompt(track, runtime, active);
    const explain = (item, autoStatus) => item.kind === 'approval' ? { ...item, autoStatus } : item;
    if (!managed || active?.status !== 'running' || changingMode.has(id)) {
      return items.map(item => explain(item, changingMode.has(id) ? 'checking' : 'unverified'));
    }
    const approvals = items.filter(item => item.kind === 'approval' && item.interaction_id &&
      (!item.session_id || item.session_id === id) && (!item.prompt_id || item.prompt_id === active.prompt_id) &&
      (item.request?.tool_name || (item.request?.tool_input_display?.kind === 'command' &&
        typeof item.request.tool_input_display.command === 'string' && item.request.tool_input_display.command.trim())));
    if (!approvals.length) return items.map(item => explain(item, 'unverified'));
    const epoch = track.permissionEpoch;
    const current = () => !closed && tracks.get(id) === track && !changingMode.has(id) &&
      track.permissionEpoch === epoch && track.kap === runtime;
    const unseen = approvals.filter(item => !track.decisions.has(item.interaction_id));
    if (unseen.length && current() && Date.now() >= (track.checkAfter || 0)) {
      let mode;
      try { mode = await runtime.server.readPermission?.(id); } catch { /* Keep manual approval available. */ }
      if (!current()) return items;
      track.liveMode = mode === 'manual' ? 'default' : mode;
      track.checkAfter = mode === 'yolo' ? 0 : Date.now() + (mode ? 3000 : 600);
      if (mode === 'yolo') {
        for (const item of unseen) {
          const key = item.interaction_id;
          if (!current() || track.decisions.has(key)) continue;
          // One attempt per interaction. A lost response must never cause a
          // second automatic approval. Leave failures available for review.
          await submitApproval(id, runtime, key, kapDecisions.get('accept')).catch(() => {});
        }
      }
    }
    return items.filter(item => item.kind !== 'approval' || track.decisions.get(item.interaction_id) !== 'resolved')
      .map(item => explain(item, !approvals.includes(item) ? 'unverified' :
        track.decisions.get(item.interaction_id) === 'failed' ? 'failed' : !track.liveMode ? 'checking' : undefined));
  }

  function syncRetryWatch(track, server) {
    if (track.retryServer === server) return;
    track.stopRetries?.();
    track.retryServer = server;
    track.retryDetail = undefined;
    track.stopRetries = server?.watchRetries?.(track.id, detail => {
      if (track.retryServer === server) track.retryDetail = detail;
    });
  }

  function buildView(track) {
    const info = findThread(track.id);
    const saved = track.savedPage;
    const ses = acp.getSessionState?.(track.id);
    const runtime = track.kap;
    const liveCapable = hasAcp() || Boolean(runtime || kap?.available());
    const activePrompt = runtime?.prompts.active;
    const kapActive = activePrompt?.status === 'running';
    const queued = promptQueues.get(track.id) ?? [];
    const interactions = kapInteractionsView(runtime ? track.kapInteractions : [], info?.cwd);

    const turns = [...(saved?.turns ?? [])];
    const items = [...(saved?.items ?? [])];
    const last = turns.at(-1);
    const liveTurn = ses?.liveTurn;
    const hasNewSavedTurn = liveTurn && (liveTurn.baseTurnIds
      ? turns.some(turn => !liveTurn.baseTurnIds.has(turn.id))
      : turns.length > liveTurn.baseTurnCount);
    // A KAP activity snapshot or an ACP stream may lag behind the wire log.
    // A new prompt must still be able to start immediately after a failed one.
    const newAcpTurn = liveTurn && !hasNewSavedTurn;
    const newKapTurn = kapActive && last?.promptId && activePrompt.prompt_id !== last.promptId;
    const ended = !newAcpTurn && (activePrompt?.status === 'failed' || (last?.status === 'failed' && !newKapTurn));
    const isActive = !ended && Boolean(ses?.active || kapActive || runtime?.session.activity === 'turn' || info?.running);
    const canSteer = isActive && Boolean(kapActive && runtime.server.issue !== 'steer' || acp.canSteer?.(track.id));
    const { version, issue, source } = connectionInfo(runtime, ses);
    const compatibility = kimiCompatibility(version, issue || (ses?.active && !canSteer ? 'steer' : undefined),
      { source, installed: kap?.installedVersion?.() });
    const retry = isActive && !newKapTurn && !newAcpTurn && saved?.modelRetry;
    if (retry && !interactions.questions.length && !interactions.approvals.length) {
      const detail = track.retryDetail;
      const matched = detail && detail.turnId === retry.turnId && detail.step === retry.step &&
        detail.failedAttempt === (retry.waiting ? retry.attempt : retry.attempt - 1);
      // Older mobile clients display the transient event inline. New clients
      // move it to the activity label without adding it to saved history.
      items.push({
        id: `retry-${retry.turnId}-${retry.step}`, turnId: retry.turnId, kind: 'event', variant: 'modelRetry',
        text: modelRetryLabel(matched ? { ...retry, ...detail } : retry)
      });
    }

    // Overlay live ACP turn while wire.jsonl hasn't persisted the new turn yet,
    // or while ACP has fresher streaming text than the last flushed wire step.
    if (liveTurn && !ended) {
      if (newAcpTurn) {
        turns.push({ id: liveTurn.id, status: 'inProgress', error: '', saved: false });
        if (liveTurn.userText) {
          items.push({
            id: `${liveTurn.id}:user`,
            turnId: liveTurn.id,
            requestId: liveTurn.requestId,
            kind: 'userMessage',
            text: liveTurn.userText,
            attachments: liveTurn.attachments,
            references: liveTurn.references,
            timestamp: liveTurn.startedAt
          });
        }
        if (liveTurn.thought) {
          items.push({
            id: `${liveTurn.id}:think`,
            turnId: liveTurn.id,
            kind: 'reasoning',
            text: liveTurn.thought,
            timestamp: Date.now()
          });
        }
        for (const tool of liveTurn.tools) {
          items.push({
            id: tool.id,
            turnId: liveTurn.id,
            kind: 'tool',
            label: tool.label,
            status: tool.status,
            summary: tool.summary,
            hasDetail: false,
            timestamp: Date.now()
          });
        }
        if (liveTurn.text) {
          items.push({
            id: `${liveTurn.id}:msg`,
            turnId: liveTurn.id,
            kind: 'agentMessage',
            phase: 'final_answer',
            text: liveTurn.text.slice(0, 32_000),
            textLength: liveTurn.text.length,
            timestamp: Date.now()
          });
        }
      } else if (liveTurn.stepText || liveTurn.text) {
        const streamingText = typeof liveTurn.stepText === 'string' ? liveTurn.stepText : liveTurn.text;
        const lastTurnId = turns.at(-1)?.id;
        const lastTurnItem = [...items].reverse().find(item => item.turnId === lastTurnId);
        const lastSavedAgent = lastTurnItem?.kind === 'agentMessage' ? lastTurnItem : null;
        if (streamingText && !lastSavedAgent) {
          items.push({
            id: `${liveTurn.id}:msg`,
            turnId: lastTurnId,
            kind: 'agentMessage',
            phase: 'final_answer',
            text: streamingText.slice(0, 32_000),
            textLength: streamingText.length,
            timestamp: Date.now()
          });
        } else if (streamingText && lastSavedAgent && streamingText.length > (lastSavedAgent.text?.length || 0)) {
          const idx = items.indexOf(lastSavedAgent);
          if (idx >= 0) {
            items[idx] = {
              ...lastSavedAgent,
              text: streamingText.slice(0, 32_000),
              textLength: streamingText.length
            };
          }
        }
      }
    }

    // A rejected ACP request may never reach wire.jsonl. Keep it in the
    // conversation until Kimi saves the turn or another message is submitted.
    const failure = failedDispatches.get(track.id);
    if (failure && saved && last?.id === failure.baseTurnId) {
      turns.push({ id: failure.id, status: 'failed', saved: false, provisional: true, error: failure.error });
      items.push(failure.item);
    }

    const delivered = new Set(items.filter(item => item.kind === 'userMessage' && item.requestId).map(item => item.requestId));
    for (const entry of queued) {
      if (delivered.has(entry.clientId)) continue;
      turns.push({ id: entry.id, status: 'pending', saved: false, queued: true });
      items.push({
        id: entry.id,
        turnId: entry.id,
        kind: 'userMessage',
        text: entry.displayText,
        references: entry.references,
        attachments: entry.attachments,
        timestamp: entry.timestamp,
        queueState: 'queued',
        queueStatus: entry.priority ? (issue === 'protocol' ? '未引导 · 已排队，请升级 Kimi Code' : '未引导 · 下轮优先发送')
          : isActive ? '已排队 · 等待当前回复完成' : '已发送 · 等待 Kimi Code 响应',
        queueAction: canSteer ? 'steer' : 'next',
        requestId: entry.clientId,
        canCancel: true,
        canPromote: Boolean(isActive && !entry.priority)
      });
    }

    const pendingPrompts = runtime?.prompts.queued ?? [];
    for (const prompt of activePrompt?.status === 'failed' ? [activePrompt, ...pendingPrompts] : pendingPrompts) {
      const id = prompt.prompt_id;
      if (!id || !['queued', 'blocked', 'failed'].includes(prompt.status) || queued.some(entry => entry.id === id || entry.clientId === id)) continue;
      if (delivered.has(id) || turns.some(turn => turn.promptId === id || turn.id === id)) continue;
      const text = typeof prompt.metadata?.morai?.text === 'string' && prompt.metadata.morai.text ||
        (prompt.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n') || '（已发送附件）';
      const failed = prompt.status === 'failed';
      const meta = prompt.metadata?.morai;
      const ids = meta?.draft?.attachments;
      const attachments = Array.isArray(ids) ? ids.slice(0, maxAttachments).flatMap((fileId, index) => {
        const name = meta.attachmentNames?.[index];
        const type = attachmentType(name);
        return type && typeof fileId === 'string' && /^[a-f\d-]{36}$/i.test(fileId)
          ? [attachmentView(track.id, fileId, name, type.kind)] : [];
      }) : [];
      turns.push(failed
        ? { id, status: 'failed', saved: false, provisional: true, error: localizeError(prompt.error, 'Kimi 本轮执行失败，请重试。') }
        : { id, status: 'pending', saved: false, queued: true });
      items.push({
        id, turnId: id, kind: 'userMessage', text,
        ...(attachments.length && { attachments }),
        timestamp: typeof prompt.created_at === 'number' ? prompt.created_at : Date.parse(prompt.created_at) || undefined,
        ...(!failed && {
          queueState: 'queued', queueStatus: prompt.status === 'blocked' ? '暂停发送' : '已排队 · 等待当前回复完成',
          queueAction: 'steer', canPromote: Boolean(canSteer && prompt.status === 'queued'),
          requestId: prompt.metadata?.morai ? id : undefined,
          canCancel: Boolean(prompt.metadata?.morai)
        })
      });
    }

    const config = readKimiConfig(home);
    const model = selectedModel(track.id, runtime, ses, saved, config);
    const acpModel = extractConfigValue(ses?.configOptions, 'model');
    const acpThinking = extractConfigValue(ses?.configOptions, 'thinking');
    const acpMode = extractConfigValue(ses?.configOptions, 'mode');
    const sessionMcp = Array.isArray(saved?.mcpServers) && saved.mcpServers.length
      ? saved.mcpServers
      : null;
    const mcpServers = sessionMcp || readConfiguredMcp(info?.cwd);
    const mcpSource = sessionMcp ? 'session' : 'configured';

    return {
      agent: id,
      threadId: track.id,
      cdp: false,
      connection: runtime || liveTurn ? 'live' : saved ? (liveCapable ? 'live' : 'history') : track.waiting || 'connecting',
      title: runtime?.session.title || info?.title || 'Kimi Code 会话',
      turnId: turns.at(-1)?.id || (isActive ? 'active' : null),
      active: isActive,
      canSend: liveCapable,
      kimiCompatibility: compatibility,
      queueAction: canSteer ? 'steer' : 'next',
      turns,
      items,
      commands: saved?.commands ?? [],
      progress: ses?.progress ?? saved?.progress ?? [],
      tokenUsage: saved?.tokenUsage ?? null,
      resultAt: info?.resultAt,
      model: config.models[model]?.name || (model === acpModel.value && acpModel.name) || model || 'Kimi Code',
      effort: (runtime && kapProfiles.get(track.id)?.thinking) || acpThinking.value || saved?.effort || undefined,
      currentPermission: (runtime && (track.liveMode || kapPermission(kapProfiles.get(track.id)))) ||
        acpMode.value || ses?.modes?.currentModeId || saved?.currentPermission || undefined,
      approvals: runtime ? interactions.approvals : ses?.approvals ?? [],
      questions: interactions.questions,
      otherRequests: 0,
      mcpServers,
      mcpSource,
      subagentCount: listSubagentsSync(track.id).length,
      ...(saved ? { historyCursor: saved.cursor } : {}),
      error: track.error
    };
  }

  function push(track) {
    if (track.pendingPush) return;
    track.pendingPush = setTimeout(() => {
      track.pendingPush = null;
      const state = buildView(track);
      onActivity?.(track, state);
      const payload = `event: state\ndata: ${JSON.stringify(state)}\n\n`;
      for (const client of track.clients) {
        if (!client.writableEnded && !client.writableNeedDrain) {
          client.write(payload);
        }
      }
    }, 65);
  }

  function trackFor(id) {
    let track = tracks.get(id);
    if (!track) {
      track = { id, clients: new Set(), waiting: 'connecting', decisions: new Map(), permissionEpoch: 0 };
      tracks.set(id, track);
    }
    return track;
  }

  function schedulePoll(track, delay = 850) {
    clearTimeout(track.timer);
    track.timer = setTimeout(() => void pollTrack(track), delay).unref();
  }

  // A KAP task can outlive a desktop update with no phone connected. Only
  // inspect already-running instances. pollTrack checks prompt ownership.
  async function resumeKapTasks() {
    const servers = await kap?.servers?.() ?? [];
    await Promise.allSettled(servers.map(async server => {
      const { items } = await server.request('/api/v1/sessions?activity=turn');
      for (const session of items ?? []) {
        if (closed || !session.id || session.activity !== 'turn' || tracks.has(session.id)) continue;
        schedulePoll(trackFor(session.id), 0);
      }
    }));
  }

  function stopWatching(track) {
    syncRetryWatch(track);
    clearTimeout(track.timer);
    clearTimeout(track.pendingPush);
    if (tracks.get(track.id) === track) tracks.delete(track.id);
  }

  async function pollTrack(track) {
    if (tracks.get(track.id) !== track || track.polling) return;
    track.polling = true;
    clearTimeout(track.timer);
    const info = track.clients.size && findThread(track.id);
    const ses = acp.getSessionState?.(track.id);
    try {
      track.kap = await findKap(track.id);
      if (tracks.get(track.id) !== track) return;
      const active = track.kap?.prompts.active;
      if (active?.prompt_id !== track.promptId) {
        track.decisions = new Map();
        track.liveMode = undefined;
        track.checkAfter = 0;
        track.promptId = active?.prompt_id;
      }
      track.background = Boolean(active?.status === 'running' && managedPrompt(track, track.kap, active) ||
        track.kap?.prompts.queued?.some(row => row.status === 'queued' && managedPrompt(track, track.kap, row)));
      if (!track.background && !track.clients.size) return;
      syncRetryWatch(track, track.clients.size && active?.status === 'running' ? track.kap.server : undefined);
      track.kapInteractions = await pendingInteractions(track, track.kap);
      track.interactionsFor = track.kap;
      if (tracks.get(track.id) !== track || !track.clients.size) return;
      const running = Boolean(ses?.active || track.kap?.session?.activity === 'turn' || info?.running);
      const saved = await transcriptStore.readPage(track.id, {
        limit: 8,
        running,
        sessionDir: info?.sessionDir
      });
      track.savedPage = saved;
      const failure = failedDispatches.get(track.id);
      if (failure && saved.turns.at(-1)?.id !== failure.baseTurnId) failedDispatches.delete(track.id);
      if (!hasAcp() && !kap?.available()) {
        track.error = '未检测到 Kimi Code CLI，当前为本地只读历史模式。';
      } else {
        track.error = undefined;
      }
      const nextSig = JSON.stringify(buildView(track));
      if (nextSig !== track.signature) {
        track.signature = nextSig;
        push(track);
      }
    } catch (error) {
      track.error = localizeError(error, '读取 Kimi Code 会话状态失败，请稍后重试。');
      if (track.clients.size) push(track);
    } finally {
      track.polling = false;
      if (tracks.get(track.id) === track) {
        if (!track.clients.size && !track.background) stopWatching(track);
        else schedulePoll(track, track.background || acp.getSessionState?.(track.id)?.active ||
          track.kap?.session?.activity === 'turn' || info?.running ? 700 : 1800);
      }
    }
  }

  function stream(threadId, response) {
    const track = trackFor(threadId);
    const first = track.clients.size === 0;
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    track.clients.add(response);
    response.write(`event: state\ndata: ${JSON.stringify(buildView(track))}\n\n`);
    if (first) void pollTrack(track);
    const keepAlive = setInterval(() => {
      if (!response.writableEnded && !response.writableNeedDrain) {
        response.write('event: heartbeat\ndata: {}\n\n');
      }
    }, 15_000);
    response.on('close', () => {
      clearInterval(keepAlive);
      track.clients.delete(response);
      if (!track.clients.size && tracks.get(threadId) === track) {
        if (track.background) syncRetryWatch(track);
        else stopWatching(track);
      }
    });
  }

  async function readReferences(threadId) {
    const info = findThread(threadId);
    return referenceCatalog(info?.cwd || '');
  }

  function retryDispatch(threadId) {
    if (dispatchRetries.has(threadId)) return;
    dispatchRetries.set(threadId, setTimeout(() => {
      dispatchRetries.delete(threadId);
      void dispatchNext(threadId);
    }, 1800).unref());
  }

  async function dispatchNext(threadId) {
    if (activeDispatch.has(threadId) || steeringDispatch.has(threadId)) return;
    const queue = promptQueues.get(threadId);
    if (!queue?.length) return;
    const info = findThread(threadId);
    const entry = queue.shift();
    if (!queue.length) promptQueues.delete(threadId);
    activeDispatch.add(threadId);
    const track = tracks.get(threadId);
    let baseTurnId = track?.savedPage?.turns.at(-1)?.id;
    if (track) {
      track.signature = '';
      push(track);
    }
    try {
      const runtime = !acp.getSessionState?.(threadId)?.active &&
        await kap?.findSession(threadId, { start: !info?.running });
      if (entry.signal?.aborted) return;
      if (runtime && (!info?.running || runtime.prompts.active?.status === 'running')) {
        await sendKap(threadId, runtime, entry, entry.priority);
        return;
      }
      if (info?.running) {
        const waiting = promptQueues.get(threadId) ?? [];
        waiting.unshift(entry);
        promptQueues.set(threadId, waiting);
        return retryDispatch(threadId);
      }
      const saved = await transcriptStore.readPage(threadId, { limit: 8, sessionDir: info?.sessionDir });
      baseTurnId = saved.turns.at(-1)?.id;
      await acp.sendPrompt(threadId, entry.cwd || info?.cwd || homedir(), acpParts(entry.promptParts), {
        signal: entry.signal,
        requestId: entry.clientId,
        displayText: entry.displayText,
        attachments: entry.attachments,
        references: entry.references,
        baseTurnCount: saved?.turns?.length ?? 0,
        baseTurnIds: (saved?.turns ?? []).map(turn => turn.id)
      });
    } catch (error) {
      if (entry.signal?.aborted) return;
      if (error.lockedByOtherInstance || error.data?.code === 'turn.agent_busy') {
        const waiting = promptQueues.get(threadId) ?? [];
        waiting.unshift(entry);
        promptQueues.set(threadId, waiting);
        retryDispatch(threadId);
        return;
      }
      const { id, displayText, attachments, references, timestamp } = entry;
      failedDispatches.set(threadId, {
        id, baseTurnId, error: localizeError(error, 'Kimi Code 发送消息失败，请稍后重试。'),
        item: { id, turnId: id, kind: 'userMessage', requestId: entry.clientId, text: displayText, attachments, references, timestamp }
      });
      if (failedDispatches.size > 32) failedDispatches.delete(failedDispatches.keys().next().value);
      const currentTrack = tracks.get(threadId);
      if (currentTrack) {
        currentTrack.signature = '';
        push(currentTrack);
      }
    } finally {
      activeDispatch.delete(threadId);
      const currentTrack = tracks.get(threadId);
      if (currentTrack) {
        clearTimeout(currentTrack.timer);
        void pollTrack(currentTrack);
      }
      if (promptQueues.get(threadId)?.length && !dispatchRetries.has(threadId)) {
        void dispatchNext(threadId);
      }
    }
  }

  async function send(threadId, body, signal) {
    if (!hasAcp() && !kap?.available()) {
      throw Object.assign(new Error('未检测到 Kimi Code CLI，无法发送消息。'), { status: 409, beforeSend: true });
    }
    const info = findThread(threadId);
    let files = [];
    if (body?.attachments?.length) {
      try { files = await uploads.resolve(threadId, body.attachments); }
      catch (cause) {
        throw Object.assign(new Error(localizeError(cause, '附件无法读取，请重新添加。'), { cause }), { beforeSend: true, status: 400 });
      }
    }
    const ids = referenceIds(body?.references);
    const references = ids.length ? selectedReferences(ids, await readReferences(threadId)) : [];
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    const documents = files.filter(file => file.kind === 'document');
    const images = files.filter(file => file.kind === 'image');
    const refPrefix = formatReferencesPrefix(references);
    const bodyText = composeDocumentInput(text, documents);
    const combinedText = [refPrefix, bodyText].filter(Boolean).join('\n').trim();

    const promptParts = [];
    if (combinedText) promptParts.push({ type: 'text', text: combinedText });
    for (const img of images) {
      const bytes = await readFile(img.path).catch(cause => {
        throw Object.assign(new Error('图片已失效，请重新添加。', { cause }), { status: 400, beforeSend: true });
      });
      promptParts.push({
        type: 'image',
        name: img.name, bytes,
        mimeType: img.mime || 'image/png'
      });
    }
    if (!promptParts.length) {
      throw Object.assign(new Error('发送内容不能为空。'), { status: 400, beforeSend: true });
    }

    const displayText = text || (documents.length ? documents.map(doc => doc.name).join('、') : images.length ? '（已发送图片）' : '');
    const entry = {
      // Automatic handoffs have no client request ID. KAP prompt IDs only
      // permit letters, digits, underscores and hyphens.
      id: 'queued-' + randomUUID(),
      signal,
      clientId: body?.requestId,
      body: { text, attachments: body?.attachments ?? [], references: ids },
      cwd: info?.cwd || homedir(),
      promptParts,
      displayText,
      references: references.map(ref => ({ id: ref.id, label: ref.name || ref.label || ref.id })),
      attachments: files.map((file, index) => attachmentView(threadId, body.attachments[index], file.name, file.kind)),
      timestamp: Date.now()
    };

    const immediate = body?.delivery === 'immediate';
    const runtime = await findKap(threadId, !info?.running);
    signal?.throwIfAborted();
    failedDispatches.delete(threadId);
    const native = runtime && (!info?.running || runtime.prompts.active?.status === 'running');
    if (native && (immediate || !promptQueues.get(threadId)?.length)) {
      try {
        const result = await sendKap(threadId, runtime, entry, immediate);
        const track = tracks.get(threadId);
        if (track) void pollTrack(track);
        return result;
      } catch (error) {
        if (!error.lockedByOtherInstance) throw error;
      }
    }
    if (!runtime && !info?.running && hasAcp()) await acp.ensureSession(threadId, info?.cwd || homedir());
    signal?.throwIfAborted();
    if (!runtime && !info?.running && !hasAcp()) {
      throw Object.assign(new Error('当前账号的 Kimi KAP 会话尚未接通。'), { status: 409, beforeSend: true });
    }
    const queue = promptQueues.get(threadId) ?? [];
    queue.push(entry);
    promptQueues.set(threadId, queue);
    const track = tracks.get(threadId);
    if (track) {
      track.signature = '';
      push(track);
    }
    if (immediate) return promote(threadId, { itemId: entry.id });
    void dispatchNext(threadId);
  }

  async function cancelQueued(threadId, { itemId }) {
    if (steeringDispatch.has(threadId)) throw Object.assign(new Error('正在处理队列消息，请稍后重试。'), { status: 409 });
    steeringDispatch.add(threadId);
    try {
      if (promptQueues.get(threadId)?.some(entry => entry.id === itemId || entry.clientId === itemId)) {
        const entry = takeQueuedMessage(promptQueues, threadId, itemId);
        return { ...entry.body, requestId: entry.clientId };
      }
      const runtime = await findKap(threadId);
      const prompt = runtime?.prompts.queued.find(entry => entry.prompt_id === itemId &&
        ['queued', 'blocked'].includes(entry.status) && entry.metadata?.morai);
      if (!prompt) throw Object.assign(new Error('这条消息已离开队列，无法取消发送。'), { status: 404 });
      const result = await runtime.server.request(`${kapSessionPath(threadId)}/prompts/${encodeURIComponent(itemId)}:abort`, {});
      if (!result?.aborted) throw Object.assign(new Error('取消发送失败，请稍后重试。'), { status: 409 });
      const { draft, text } = prompt.metadata.morai;
      return { requestId: itemId, text: draft?.text ?? text, attachments: draft?.attachments, references: draft?.references };
    } finally {
      steeringDispatch.delete(threadId);
      const track = tracks.get(threadId);
      if (track) { push(track); void pollTrack(track); }
      void dispatchNext(threadId);
    }
  }

  async function promote(threadId, body) {
    const queue = promptQueues.get(threadId);
    const itemId = typeof body?.itemId === 'string' ? body.itemId : '';
    const entry = queue?.find(item => item.id === itemId || item.clientId === itemId);
    if (steeringDispatch.has(threadId)) throw new Error('正在处理另一条消息，请稍后重试。');
    steeringDispatch.add(threadId);
    try {
      const runtime = await findKap(threadId);
      entry?.signal?.throwIfAborted();
      if (runtime?.prompts.queued.some(prompt => prompt.prompt_id === itemId && prompt.status === 'queued')) {
        await runtime.server.request(`${kapSessionPath(threadId)}/prompts:steer`, { prompt_ids: [itemId] });
        return { delivery: 'steered' };
      }
      if (!entry) throw Object.assign(new Error('这条消息已离开队列或尚未到达桌面。'), { status: 404 });
      const submitted = runtime?.prompts.active?.status === 'running'
        ? await sendKap(threadId, runtime, entry, true) : null;
      const steered = submitted ? submitted.delivery === 'steered' : await acp.steer?.(threadId, acpParts(entry.promptParts));
      if (promptQueues.get(threadId) === queue) {
        queue.splice(queue.indexOf(entry), 1);
        if (!steered && !submitted) {
          entry.priority = true;
          queue.unshift(entry);
        }
        if (!queue.length) promptQueues.delete(threadId);
      }
      return { delivery: steered ? 'steered' : 'next' };
    } catch (error) {
      if (entry && (error.uncertain || entry.signal?.aborted) && promptQueues.get(threadId) === queue) {
        queue.splice(queue.indexOf(entry), 1);
        if (!queue.length) promptQueues.delete(threadId);
      }
      throw error;
    } finally {
      steeringDispatch.delete(threadId);
      const track = tracks.get(threadId);
      if (track) { push(track); void pollTrack(track); }
      void dispatchNext(threadId);
    }
  }

  async function createWorkspace(body) {
    const name = validateWorkspaceName(body?.name);
    const path = await workspaceDirectory(body?.path, body?.createFolder === true);
    return indexStore.addWorkspace({ name, path, preserveExisting: body?.preserveExisting === true });
  }

  async function modelCatalog(config, server) {
    const settings = buildModelSettings(config);
    if (!settings.models.length && server) {
      const data = await server.request('/api/v1/models');
      settings.models = data.items.map(model => ({ id: model.model, name: model.display_name || model.model,
        efforts: model.support_efforts || [], defaultEffort: model.default_effort || '', speeds: [] }));
    }
    return settings;
  }

  async function createThread(body, { poolSettings } = {}) {
    if (!hasAcp() && !kap?.available()) {
      throw Object.assign(new Error('新建 Kimi Code 会话需要安装 Kimi Code CLI。'), { status: 409 });
    }
    let cwd = typeof body?.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : '';
    let workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId : '';
    if (!cwd && workspaceId) {
      const ws = indexStore.findWorkspace(workspaceId);
      if (ws?.path) cwd = ws.path;
    }
    if (!cwd) {
      const { workspaces } = indexStore.list();
      const firstWithPath = workspaces.find(ws => ws.path);
      if (firstWithPath) {
        cwd = firstWithPath.path;
        workspaceId = firstWithPath.id;
      } else {
        cwd = homedir();
      }
    }
    const defaults = poolSettings ?? getClientDefaults?.('kimi');
    const [server] = await kap?.servers({ start: true }) ?? [];
    let sessionId;
    if (server) {
      const agent_config = kapAgentConfig(defaults);
      const session = await server.request('/api/v1/sessions', { cwd, agent_config }, { timeout: 15_000 });
      sessionId = session.id;
      if (body?.name?.trim()) await server.request(`${kapSessionPath(sessionId)}/profile`, { title: body.name.trim() });
      kapProfiles.set(sessionId, agent_config);
    } else {
      ({ sessionId } = await acp.createSession(cwd));
      // A pooled send must stop if the selected account rejects an override.
      const failed = error => { if (poolSettings) throw error; };
      if (defaults?.permissionMode) {
        await acp.setMode(sessionId, cwd, defaults.permissionMode).catch(failed);
      }
      if (defaults?.model) {
        await acp.setConfigOption(sessionId, cwd, 'model', defaults.model).catch(failed);
      }
      if (defaults?.effort) {
        await acp.setConfigOption(sessionId, cwd, 'thinking', defaults.effort).catch(failed);
      }
    }
    const createdThread = findThread(sessionId);
    const pk = pathKey(cwd);
    return {
      threadId: sessionId,
      ...(poolSettings ? { settingsApplied: true } : {}),
      workspaceId: createdThread?.workspaceId || workspaceId || (pk ? 'directory:' + pk : 'unassigned')
    };
  }

  async function applyKapSettings(threadId, runtime, agent_config, resultAt) {
    const { server } = runtime;
    const path = kapSessionPath(threadId);
    const write = () => server.request(`${path}/profile`, { agent_config });
    // 2.10.2 can acknowledge a stale profile and then discard it on the
    // next prompt. A newer completed turn on disk identifies that case.
    const stale = server.version === '2.10.2' && resultAt > Date.parse(runtime.session.updated_at) && idleKapSession(runtime);
    let rejection;
    if (!stale) {
      try { return await write(); }
      catch (error) {
        if (!error.staleSession || !error.beforeSend || !idleKapSession(runtime)) throw error;
        rejection = error;
      }
    }
    const verifyIdle = async () => {
      const current = await findKap(threadId);
      if (closed || current?.server !== server || !idleKapSession(current) ||
          promptQueues.has(threadId) || steeringDispatch.has(threadId) || findThread(threadId)?.running) {
        throw rejection ?? Object.assign(new Error('Kimi 会话状态已变化，请在会话空闲后重试。'), { status: 409, beforeSend: true });
      }
    };
    await verifyIdle();
    try {
      await server.request(`${path}:reload`, {}, { timeout: 10_000 });
    } catch (cause) {
      if (cause.lockedByOtherInstance) throw cause;
      throw rejection ?? cause;
    }
    await verifyIdle();
    return write();
  }

  async function applySettings(threadId, body) {
    const info = findThread(threadId);
    const runtime = await findKap(threadId, !info?.running);
    if (runtime) {
      const agent_config = kapAgentConfig(body);
      if (!Object.keys(agent_config).length) return;
      await acp.releaseSession?.(threadId);
      const before = await transcriptStore.readPage(threadId, { limit: 1, sessionDir: info?.sessionDir });
      const { agent } = await applyKapSettings(threadId, runtime, agent_config, info?.resultAt);
      kapProfiles.set(threadId, { ...kapProfiles.get(threadId), ...agent_config, ...agent,
        ...(agent_config.model || agent?.model ? { modelRevision: before.modelRevision } : {}) });
      const track = tracks.get(threadId) ?? (body.permissionMode === 'yolo' &&
        runtime.prompts.active?.status === 'running' && !closed ? trackFor(threadId) : undefined);
      if (track && body.permissionMode) track.selectedYolo = body.permissionMode === 'yolo' ? runtime.server : null;
      if (track && !body.permissionMode) void pollTrack(track);
      return;
    }
    if (!hasAcp()) {
      throw Object.assign(new Error('修改 Kimi Code 设置需要安装 Kimi Code CLI。'), { status: 409 });
    }
    const cwd = info?.cwd || homedir();
    if (typeof body?.permissionMode === 'string' && body.permissionMode) {
      await acp.setMode(threadId, cwd, body.permissionMode);
    }
    if (typeof body?.model === 'string' && body.model) {
      await acp.setConfigOption(threadId, cwd, 'model', body.model);
    }
    if (typeof body?.effort === 'string' && body.effort) {
      await acp.setConfigOption(threadId, cwd, 'thinking', body.effort);
    }
    const track = tracks.get(threadId);
    if (track) {
      track.signature = '';
      push(track);
    }
  }

  return {
    id,
    client: 'kimi',
    label,
    accountLabel,
    isDefaultAccount,
    workspaceMode,
    home,
    modeLabel,
    versionInfo,
    getCapabilities,
    phoneCapabilities,
    remoteDesktop: null,
    resumeKapTasks,
    restartBlocker: () => promptQueues.size || activeDispatch.size || steeringDispatch.size || changingMode.size ||
      [...tracks.values()].some(track => [...track.decisions.values()].includes('sending'))
      ? 'Kimi Code 正在本机发送消息或等待处理排队消息' : '',
    listThreads,
    findThread,
    stream,
    followUpItems(threadId) {
      const track = tracks.get(threadId);
      if (!track?.clients.size) throw Object.assign(new Error('请先打开这条会话。'), { status: 409 });
      return buildView(track).items;
    },
    async withHistorySession(fn, threadId) {
      // Account handoff needs just the current session, not a scan of every
      // project or probes of unrelated KAP sessions.
      if (threadId) return fn(new Map([[threadId, findThread(threadId)]]));
      // Refresh once when the user confirms the copy, not once per page or command.
      const { threads } = await listThreads({ overview: true });
      return fn(new Map(threads.map(row => [row.id, row])));
    },
    async readFullHistory(threadId, session, onPage) {
      const info = session ? session.get(threadId) : findThread(threadId);
      if (!info) return;
      const track = tracks.get(threadId);
      let runtime = track?.kap;
      // A fast quota failure can reach the wire while the last KAP poll
      // still shows the original prompt running. Check the owner again before
      // exporting. Missing or inconclusive results keep the original guard.
      if (session && runtime && track.savedPage?.turns.at(-1)?.status === 'failed' &&
          (runtime.session.activity === 'turn' || runtime.prompts.active?.status === 'running')) {
        runtime = await findKap(threadId) ?? runtime;
      }
      const state = acp.getSessionState?.(threadId);
      const running = Boolean(info.running || state?.active || activeDispatch.has(threadId) ||
        runtime?.session.activity === 'turn' || runtime?.prompts.active?.status === 'running');
      if (session && (running || info.pending || state?.approvals?.length || state?.questions?.length ||
          ['approval', 'question'].includes(runtime?.session.pending_interaction) || runtime?.prompts.queued?.length ||
          promptQueues.get(threadId)?.length || steeringDispatch.has(threadId))) {
        throw Object.assign(new Error('请先结束运行中的会话和待处理审批。'), { status: 409 });
      }
      return transcriptStore.readFullHistory(threadId, {
        running, sessionDir: info.sessionDir, forCopy: Boolean(session), onPage
      });
    },
    readHistoryPage: async (threadId, cursor) => {
      const info = findThread(threadId);
      const running = Boolean(acp.getSessionState?.(threadId)?.active || info?.running);
      return transcriptStore.readPage(threadId, { limit: 8, cursor, running, sessionDir: info?.sessionDir });
    },
    readItemPage: (threadId, itemId, file, offset) => transcriptStore.readItemPage(threadId, itemId, file, offset),
    readCommandDetail: (threadId, itemId) => transcriptStore.readCommandDetail(threadId, itemId),
    readReferences: async threadId => (await readReferences(threadId)).map(publicReference),
    searchThreads: async (query, opts = {}) => {
      const { threads } = await listThreads();
      return searchTranscriptFiles(threads, {
        ...opts,
        format: 'kimi',
        query,
        getFilePath: row => row.wirePath || resolveSessionWirePath(row.sessionDir)
      });
    },
    listSubagents: async threadId => listSubagentsSync(threadId),
    readSubagent: async (threadId, subId) => readSubagentSync(threadId, subId),
    readArtifacts: async threadId => {
      const info = findThread(threadId);
      if (!info?.cwd) return [];
      const page = await transcriptStore.readPage(threadId, { limit: 60, sessionDir: info.sessionDir });
      return collectThreadArtifacts(info.cwd, page.items);
    },
    setPin: async (threadId, pinned) => {
      if (!findThread(threadId)) throw Object.assign(new Error('找不到这条 Kimi Code 会话。'), { status: 404 });
      if (pinsPath) setPinnedThread(pinsPath, threadId, pinned);
      return listThreads();
    },
    threadTitleState: threadId => {
      const info = findThread(threadId);
      if (!info) return;
      const runtime = tracks.get(threadId)?.kap;
      return {
        title: customThreadTitle(runtime?.session.title) || indexStore.sessionTitle(info.sessionDir),
        running: Boolean(info.running || runtime?.session.activity === 'turn' || acp.getSessionState?.(threadId)?.active || activeDispatch.has(threadId))
      };
    },
    renameThread: async (threadId, title, current) => {
      const info = findThread(threadId);
      if (!info) throw Object.assign(new Error('找不到这条 Kimi Code 会话。'), { status: 404 });
      const runtime = await findKap(threadId, !info.running);
      if (!runtime) throw Object.assign(new Error('请等当前轮结束并接入 Kimi KAP 后再重命名。'), { status: 409 });
      await acp.releaseSession?.(threadId);
      if (current && (!current() || customThreadTitle(runtime.session.title) || customThreadTitle(indexStore.sessionTitle(info.sessionDir)))) return;
      await runtime.server.request(`${kapSessionPath(threadId)}/profile`, { title });
      const track = tracks.get(threadId);
      if (track) void pollTrack(track);
    },
    deleteThread: async threadId => {
      if (!findThread(threadId)) throw Object.assign(new Error('找不到这条 Kimi Code 会话。'), { status: 404 });
      const runtime = await findKap(threadId);
      if (runtime) await runtime.server.request(`${kapSessionPath(threadId)}:delete`, {});
      else await acp.cancel(threadId).catch(() => {});
      promptQueues.delete(threadId);
      failedDispatches.delete(threadId);
      kapProfiles.delete(threadId);
      const track = tracks.get(threadId);
      if (track) {
        syncRetryWatch(track);
        clearTimeout(track.timer);
        clearTimeout(track.pendingPush);
        for (const client of track.clients) {
          try { if (!client.writableEnded) client.end(); } catch {}
        }
        tracks.delete(threadId);
      }
      if (pinsPath) setPinnedThread(pinsPath, threadId, false);
      if (!runtime) indexStore.deleteThread(threadId);
      return listThreads();
    },
    activate: async threadId => {
      const info = findThread(threadId);
      const runtime = await findKap(threadId, !info?.running);
      if (!runtime && hasAcp()) await acp.ensureSession(threadId, info?.cwd || homedir());
      const track = tracks.get(threadId);
      if (track) void pollTrack(track);
    },
    send,
    promote,
    cancelQueued,
    interrupt: async threadId => {
      promptQueues.delete(threadId);
      const track = tracks.get(threadId);
      if (track) track.permissionEpoch++;
      const runtime = await findKap(threadId);
      if (runtime?.prompts.active?.status === 'running') {
        await runtime.server.request(`${kapSessionPath(threadId)}:cancel`, { include_background: false });
      } else if (!runtime) await acp.cancel(threadId);
    },
    approve: async (threadId, body) => {
      const runtime = await findKap(threadId);
      if (!runtime) return acp.respondApproval(threadId, body);
      const decision = kapDecisions.get(body?.decision);
      const pending = (await readKapInteractions(threadId, runtime)).find(item => item.kind === 'approval' && item.interaction_id === body?.id);
      if (!pending || !decision) throw Object.assign(new Error('该审批请求已失效或已被处理。'), { status: 404 });
      await submitApproval(threadId, runtime, pending.interaction_id, decision);
    },
    answer: async (threadId, body) => {
      const runtime = await findKap(threadId);
      if (!runtime) throw Object.assign(new Error('Kimi Code 当前通过会话消息直接回复即可。'), { status: 409 });
      const pending = (await readKapInteractions(threadId, runtime)).find(item => item.kind === 'question' && item.interaction_id === body?.key);
      if (!pending) throw Object.assign(new Error('该问题已失效或已被处理。'), { status: 404 });
      const answers = Object.fromEntries(pending.request.questions.map(question => {
        const raw = Object.hasOwn(body?.answers ?? {}, question.id) ? body.answers[question.id] : '';
        const value = typeof raw === 'string' ? raw.trim() : '';
        const option = question.options.find(item => item.label === value);
        if (option) return [question.id, question.multi_select
          ? { kind: 'multi', option_ids: [option.id] } : { kind: 'single', option_id: option.id }];
        if (question.allow_other && value && value.length <= 6000) return [question.id, { kind: 'other', text: value }];
        throw Object.assign(new Error('请完成这组问题后再提交。'), { status: 400 });
      }));
      await runtime.server.request(`${kapSessionPath(threadId)}/interactions/${encodeURIComponent(pending.interaction_id)}`, { kind: 'question', answers });
    },
    async getNewThreadSettings() {
      const config = readKimiConfig(home);
      const [server] = Object.keys(config.models).length ? [] : await kap?.servers?.({ start: true }) ?? [];
      return modelCatalog(config, server);
    },
    getSettings: async (threadId, approvalOnly) => {
      const info = findThread(threadId);
      const config = readKimiConfig(home);
      let acpState = acp.getSessionState?.(threadId);
      let lockMessage = '';
      const runtime = await findKap(threadId, !info?.running);
      if (runtime) {
        const saved = await transcriptStore.readPage(threadId, { limit: 1, sessionDir: info?.sessionDir });
        const profile = kapProfiles.get(threadId);
        if (approvalOnly) {
          const desktopPermissions = buildPermissionSettings(config);
          desktopPermissions.current = tracks.get(threadId)?.liveMode || kapPermission(profile) || saved?.currentPermission || desktopPermissions.current;
          return { desktopPermissions };
        }
        const settings = await modelCatalog(config, runtime.server);
        settings.current.model = selectedModel(threadId, runtime, acpState, saved, config);
        settings.current.effort = profile?.thinking || saved?.effort || settings.current.effort;
        return settings;
      }
      if (hasAcp() && !acpState?.loaded) {
        await acp.ensureSession(threadId, info?.cwd || homedir()).catch(err => {
          if (err?.lockedByOtherInstance) lockMessage = err.message;
        });
        acpState = acp.getSessionState?.(threadId);
      }
      if (approvalOnly) {
        const desktopPermissions = buildPermissionSettings(config, acpState);
        if (!hasAcp()) desktopPermissions.disabledReason = '切换权限模式需要安装 Kimi Code CLI。';
        else if (lockMessage) desktopPermissions.disabledReason = lockMessage;
        return { desktopPermissions };
      }
      const settings = buildModelSettings(config, acpState);
      const saved = await transcriptStore.readPage(threadId, { limit: 1, sessionDir: info?.sessionDir });
      settings.current.model = selectedModel(threadId, null, acpState, saved, config);
      return settings;
    },
    setSettings: async (threadId, body) => {
      if (!body?.permissionMode) return applySettings(threadId, body);
      if (changingMode.has(threadId)) throw Object.assign(new Error('正在切换 Kimi 权限模式。'), { status: 409 });
      changingMode.add(threadId);
      const previous = tracks.get(threadId);
      if (previous) previous.permissionEpoch++;
      try {
        await applySettings(threadId, body);
      } finally {
        changingMode.delete(threadId);
        const track = tracks.get(threadId);
        if (track) {
          track.liveMode = undefined;
          track.checkAfter = 0;
          void pollTrack(track);
        }
      }
    },
    slashCommands: async (threadId, body) => {
      const info = findThread(threadId);
      const runtime = await findKap(threadId, !info?.running);
      if (runtime) {
        const path = kapSessionPath(threadId);
        const name = typeof body?.name === 'string' ? body.name.trim().replace(/^\//, '') : '';
        const detail = typeof body?.detail === 'string' ? body.detail.trim() : '';
        const { skills } = await runtime.server.request(`${path}/skills`);
        const usable = skills.filter(skill => skill.type !== 'workflow' && (!skill.scopes || skill.scopes.includes('web')));
        if (name) {
          await acp.releaseSession?.(threadId);
          const skill = usable.find(skill => skill.name === name);
          if (name === 'compact') await runtime.server.request(`${path}:compact`, detail ? { instruction: detail } : {});
          else if (skill) await runtime.server.request(`${path}/skills/${encodeURIComponent(name)}:activate`, { path: skill.path, args: detail });
          else throw Object.assign(new Error('当前 Kimi 会话没有这个斜杠命令。'), { status: 404 });
          return { submitted: true, message: `已发送 /${name}` };
        }
        const query = typeof body?.query === 'string' ? body.query.trim().toLowerCase() : '';
        return { commands: [{ name: 'compact', description: '压缩会话上下文' }, ...usable]
          .map(({ name, description = '' }) => ({ name, description }))
          .filter(cmd => !query || `${cmd.name} ${cmd.description}`.toLowerCase().includes(query)) };
      }
      if (!hasAcp()) {
        throw Object.assign(new Error('斜杠命令需要 Kimi Code CLI ACP 模式。'), { status: 409 });
      }
      const cwd = info?.cwd || homedir();
      const wasLoaded = Boolean(acp.getSessionState?.(threadId)?.loaded);
      await acp.ensureSession(threadId, cwd);
      if (!wasLoaded && !(acp.getSessionState?.(threadId)?.commands?.length)) {
        await new Promise(resolve => {
          const timer = setTimeout(() => { off?.(); resolve(); }, 250);
          const off = acp.onSessionEvent?.(sid => {
            if (sid === threadId && acp.getSessionState?.(threadId)?.commands?.length) {
              clearTimeout(timer);
              off?.();
              resolve();
            }
          });
        });
      }
      if (typeof body?.name === 'string' && body.name.trim()) {
        const cleanName = body.name.trim().replace(/^\//, '');
        const detail = typeof body.detail === 'string' ? body.detail.trim() : '';
        const text = `/${cleanName}${detail ? ' ' + detail : ''}`;
        await send(threadId, { text });
        return { submitted: true, message: `已发送 ${text}` };
      }
      const query = typeof body?.query === 'string' ? body.query.trim().toLowerCase() : '';
      const commands = (acp.getSessionState?.(threadId)?.commands ?? [])
        .filter(cmd => !query || cmd.name.toLowerCase().includes(query) || cmd.description.toLowerCase().includes(query))
        .map(cmd => ({
          name: cmd.name,
          description: cmd.description || cmd.hint || ''
        }));
      return { commands };
    },
    createWorkspace,
    createThread,
    listDefaultModels: () => {
      const config = readKimiConfig(home);
      return Object.values(config?.models || {}).map(m => ({
        id: m.id,
        name: m.name || m.id,
        efforts: m.efforts || []
      }));
    },
    readQuota: async opts => quota.read(opts),
    quotaRequiresLogin: () => quota.requiresLogin?.() ?? false,
    isAvailable: () => !isDefaultAccount || kimiDataExists(home) || hasAcp() || Boolean(kap?.available() || detectKimiDesktopInstall()),
    close: async () => {
      closed = true;
      unsubscribeAcp?.();
      for (const track of tracks.values()) {
        syncRetryWatch(track);
        clearTimeout(track.timer);
        clearTimeout(track.pendingPush);
      }
      tracks.clear();
      for (const timer of dispatchRetries.values()) clearTimeout(timer);
      dispatchRetries.clear();
      promptQueues.clear();
      failedDispatches.clear();
      kapProfiles.clear();
      await Promise.all([acp.close(), kap?.close()]);
    }
  };
}
