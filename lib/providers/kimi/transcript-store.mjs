import { existsSync, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { localizeError, localizeErrorMessage } from '../../../public/error-text.js';
import { maxAttachments } from '../../../public/attachment-types.js';
import { commandTitle } from '../../command-title.mjs';
import { parsePromptEnvelopes, parseTaskNotificationBlock } from '../../prompt-envelope.mjs';
import { resolveSessionWirePath } from './index-store.mjs';
import { readKimiConfig } from './platform.mjs';

const DEFAULT_CONTEXT_WINDOW = 262_144;
const COMMAND_OUTPUT_LIMIT = 128_000;

const toolDisplayNames = {
  Read: '读取文件',
  ReadFile: '读取文件',
  ReadMediaFile: '读取媒体',
  Write: '写入文件',
  WriteFile: '写入文件',
  Edit: '编辑文件',
  StrReplaceFile: '编辑文件',
  MultiEdit: '批量编辑',
  Bash: '运行命令',
  Shell: '运行命令',
  RunCommand: '运行命令',
  Glob: '查找文件',
  Grep: '搜索代码',
  WebSearch: '网页搜索',
  SearchWeb: '网页搜索',
  FetchURL: '抓取网页',
  WebFetch: '抓取网页',
  Agent: '子 Agent',
  Task: '子任务',
  SetTodoList: '更新待办',
  TodoWrite: '更新待办',
  TodoList: '更新待办',
  WaitFor: '等待后台任务',
  TaskOutput: '读取任务输出',
  TaskList: '查看任务列表',
  Skill: '调用技能',
  AskUserQuestion: '发起问答'
};

function normalizeTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeTodoStatus(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'done' || s === 'completed') return 'completed';
  if (s === 'in_progress' || s === 'inprogress' || s === 'running') return 'inProgress';
  return 'pending';
}

function extractTextParts(content) {
  if (typeof content === 'string') return { text: content.trim(), imageCount: 0, media: [] };
  if (!Array.isArray(content)) return { text: '', imageCount: 0, media: [] };
  const texts = [];
  const media = [];
  let imageCount = 0;
  for (const part of content) {
    if (!part) continue;
    if (typeof part === 'string') {
      if (part.trim()) texts.push(part);
      continue;
    }
    if (part.type === 'text' && typeof part.text === 'string') {
      if (part.text.trim()) texts.push(part.text);
    } else if (part.type === 'image' || part.type === 'image_url') {
      imageCount++;
      const url = typeof part.url === 'string' && part.url
        ? part.url
        : typeof part.image_url?.url === 'string' && part.image_url.url
          ? part.image_url.url
          : typeof part.data === 'string' && part.data
            ? `data:${part.mimeType || part.media_type || 'image/png'};base64,${part.data}`
            : '';
      if (url) media.push({ type: 'image', url });
      else if (typeof part.path === 'string' && isAbsolute(part.path)) media.push({ type: 'localImage', path: part.path });
    }
  }
  return { text: texts.join('\n').trim(), imageCount, media };
}

export function parseKimiPromptEnvelope(rawText) {
  return parsePromptEnvelopes(rawText);
}

function isSystemNotification(row, text) {
  const messageId = typeof row?.messageId === 'string' ? row.messageId : '';
  if (messageId.startsWith('task:') || messageId.startsWith('system:')) return true;
  if (/^\s*<(?:notification|system|system-reminder|task-notification|git-context|skill-loaded)\b/i.test(text)) return true;
  return false;
}

export function parseKimiNotification(block, origin = null) {
  return parseTaskNotificationBlock(block, origin);
}

export function cleanKimiUserInput(text, origin = null) {
  const raw = String(text || '');
  if (origin?.kind === 'skill_activation' || /<skill-loaded\b/i.test(raw)) {
    const skillName = origin?.skillName || /<skill-loaded\b[^>]*\bname="([^"]+)"/i.exec(raw)?.[1] || '';
    const displayFromMeta = origin?.clientMetadata?.find?.(m => typeof m?.display_text === 'string' && m.display_text.trim())?.display_text?.trim() || '';
    const rawArgs = typeof origin?.skillArgs === 'string'
      ? origin.skillArgs.replace(/\[([^\]]+)\]\(kimi-code:\/\/[^)]+\)/g, '').trim()
      : '';
    let cleaned = '';
    if (skillName) {
      cleaned = `/${skillName}${rawArgs ? ' ' + rawArgs : ''}`;
    } else if (displayFromMeta) {
      cleaned = displayFromMeta;
    } else {
      cleaned = raw
        .replace(/<skill-loaded\b[^>]*>[\s\S]*?<\/skill-loaded>/gi, '')
        .replace(/^User activated the skill\s+"([^"]+)"\.\s*Follow the loaded skill instructions\.?\s*/i, '/$1')
        .trim();
    }
    return {
      text: cleaned,
      attachments: [],
      references: [],
      questionReplies: [],
      notifications: [],
      contextBlocks: [],
      rawDocumentEnvelope: ''
    };
  }
  return parsePromptEnvelopes(raw, { origin });
}

function parseToolArgs(event) {
  if (event?.args && typeof event.args === 'object' && !Array.isArray(event.args)) {
    return event.args;
  }
  if (typeof event?.argsRaw === 'string' && event.argsRaw.trim()) {
    try {
      const parsed = JSON.parse(event.argsRaw);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {}
  }
  return {};
}

function stringifyToolOutput(result) {
  if (result == null) return { text: '', isError: false, exitCode: null };
  if (typeof result === 'string') {
    const clean = stripVTControlCharacters(result).replace(/\r\n?/g, '\n');
    return { text: clean, isError: false, exitCode: parseExitCode(clean) };
  }
  const isError = Boolean(result.is_error || result.isError || result.error || result.status === 'error' || result.status === 'failed');
  let raw = '';
  if (typeof result.output === 'string') raw = result.output;
  else if (Array.isArray(result.output)) {
    raw = result.output.map(part => typeof part === 'string' ? part : (part?.text ?? JSON.stringify(part))).join('\n');
  } else if (typeof result.content === 'string') raw = result.content;
  else if (Array.isArray(result.content)) {
    raw = result.content.map(part => typeof part === 'string' ? part : (part?.text ?? JSON.stringify(part))).join('\n');
  } else if (typeof result.message === 'string') raw = result.message;
  else if (typeof result.error === 'string') raw = result.error;
  else if (result.output && typeof result.output === 'object') raw = JSON.stringify(result.output, null, 2);

  if (result.error && typeof result.error === 'string' && !raw.includes(result.error)) {
    raw = [result.error, raw].filter(Boolean).join('\n');
  }
  const clean = stripVTControlCharacters(raw).replace(/\r\n?/g, '\n');
  const exitCode = Number.isInteger(result.exitCode) ? result.exitCode
    : Number.isInteger(result.exit_code) ? result.exit_code
    : parseExitCode(clean);
  return { text: clean, isError: isError || (exitCode !== null && exitCode !== 0), exitCode };
}

function parseExitCode(text) {
  const match = /(?:Exit code|exited with code)\s*:?\s*(-?\d+)/i.exec(String(text || ''));
  return match ? Number(match[1]) : null;
}

function buildEditDiff(filePath, oldText = '', newText = '') {
  const lines = [`--- a/${filePath}`, `+++ b/${filePath}`, '@@ edit @@'];
  if (oldText) {
    for (const line of String(oldText).replace(/\r\n?/g, '\n').split('\n').slice(0, 300)) {
      lines.push('-' + line);
    }
  }
  if (newText) {
    for (const line of String(newText).replace(/\r\n?/g, '\n').split('\n').slice(0, 300)) {
      lines.push('+' + line);
    }
  }
  return lines.join('\n');
}

function buildWriteDiff(filePath, content = '') {
  const lines = ['--- /dev/null', `+++ b/${filePath}`, '@@ write @@'];
  for (const line of String(content).replace(/\r\n?/g, '\n').split('\n').slice(0, 400)) {
    lines.push('+' + line);
  }
  return lines.join('\n');
}

function parseJsonl(filePath) {
  if (!filePath || !existsSync(filePath)) return [];
  const raw = readFileSync(filePath, 'utf8');
  const rows = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try { rows.push(JSON.parse(trimmed)); }
    catch { /* Ignore partial line while Kimi Code is actively appending. */ }
  }
  return rows;
}

function contextLimitForModel(modelAlias, config) {
  if (modelAlias && config?.models?.[modelAlias]?.maxContextSize) {
    return config.models[modelAlias].maxContextSize;
  }
  if (config?.defaultModel && config?.models?.[config.defaultModel]?.maxContextSize) {
    return config.models[config.defaultModel].maxContextSize;
  }
  return DEFAULT_CONTEXT_WINDOW;
}

function displayModelName(modelAlias, config) {
  if (!modelAlias) return '';
  return config?.models?.[modelAlias]?.name || modelAlias;
}

function extractUsageTotal(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const input = (Number(usage.inputOther ?? usage.input_other ?? usage.input_tokens ?? 0) || 0) +
    (Number(usage.inputCacheRead ?? usage.input_cache_read ?? usage.cache_read_tokens ?? 0) || 0) +
    (Number(usage.inputCacheCreation ?? usage.input_cache_creation ?? usage.cache_creation_tokens ?? 0) || 0);
  const output = Number(usage.output ?? usage.output_tokens ?? 0) || 0;
  return input + output;
}

export function parseKimiWire(rows, { running = false, config = null } = {}) {
  const turns = [];
  const details = new Map();
  const userInputs = new Map();
  const commands = new Map();
  const toolItemsByCallId = new Map();
  const mcpServers = new Map();
  let latestProgress = [];
  let latestTokenUsage = null;
  let latestModelAlias = '';
  let replyModel = '';
  let modelRevision = 0;
  let latestEffort = config?.defaultEffort || '';
  let latestPermission = config?.defaultPermissionMode || '';
  let currentTurn = null;
  let currentEnded = false;
  let currentStepThink = null;
  let currentStepText = null;
  let stepCounter = 0;
  let modelRetry;
  let attempt = 1;
  // A steer can be consumed in-place, or start a new user turn with trigger
  // "notify". Keep its provisional item only until the corresponding prompt.
  const steered = new Map();

  function startTurn(id, ts, { isSystemTurn = false } = {}) {
    modelRetry = undefined;
    attempt = 1;
    currentEnded = false;
    currentStepThink = null;
    currentStepText = null;
    currentTurn = {
      id: id || `turn-${turns.length}`,
      status: 'completed',
      error: '',
      saved: true,
      isSystemTurn,
      startedAt: ts,
      items: []
    };
    turns.push(currentTurn);
    return currentTurn;
  }

  function ensureTurn(ts) {
    return currentTurn || startTurn(`turn-${turns.length}`, ts);
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || typeof row !== 'object') continue;
    const type = row.type;
    const ts = normalizeTimestamp(row.timestamp ?? row.ts ?? row.time);

    if (type === 'profile.bind' || type === 'config.update') {
      if (typeof row.modelAlias === 'string' && row.modelAlias.trim()) {
        latestModelAlias = row.modelAlias.trim();
        modelRevision = i + 1;
      }
      if (typeof row.thinkingEffort === 'string' && row.thinkingEffort) latestEffort = row.thinkingEffort;
      continue;
    }

    if (type === 'permission.set_mode') {
      if (typeof row.mode === 'string' && row.mode) latestPermission = row.mode;
      continue;
    }

    if (type === 'mcp.tools_discovered') {
      const serverName = typeof row.serverName === 'string' ? row.serverName.trim() : '';
      if (serverName) {
        const tools = Array.isArray(row.tools)
          ? row.tools.map(t => (typeof t?.name === 'string' ? t.name.trim() : '')).filter(Boolean)
          : [];
        mcpServers.set(serverName, {
          name: serverName,
          status: 'loaded',
          transport: typeof row.transport === 'string' ? row.transport : '',
          toolCount: tools.length,
          tools: tools.slice(0, 60),
          error: ''
        });
      }
      continue;
    }

    if (type === 'mcp.server_failed') {
      const serverName = typeof row.serverName === 'string' ? row.serverName.trim() : '';
      if (serverName) {
        const firstLine = String(row.error || '').split(/\r?\n/).find(line => line.trim())?.trim() || '';
        mcpServers.set(serverName, {
          name: serverName,
          status: 'failed',
          transport: typeof row.transport === 'string' ? row.transport : '',
          toolCount: 0,
          tools: [],
          error: localizeErrorMessage(firstLine, 'MCP 连接失败')
        });
      }
      continue;
    }

    if (type === 'turn.prompt') {
      const turnId = typeof row.turnId === 'string' && row.turnId
        ? row.turnId
        : Number.isSafeInteger(row.turnId)
          ? `turn-${row.turnId}`
          : (typeof row.id === 'string' && row.id ? row.id : `turn-${turns.length}`);
      const origin = row.origin && typeof row.origin === 'object' ? row.origin : null;
      const { text, imageCount, media } = extractTextParts(row.input ?? row.content);
      const envelope = cleanKimiUserInput(text, origin);
      const promoted = steered.get(row.promptId);
      const fromMorai = origin?.clientMetadata?.find?.(meta => meta?.morai)?.morai;
      const ids = fromMorai?.draft?.attachments;
      const notifications = envelope.notifications || [];
      const hasAttachmentPayload = envelope.attachments.length > 0 || envelope.references.length > 0 || envelope.questionReplies.length > 0 || imageCount > 0;
      const isNotifyTurn = origin?.kind === 'task' || (row.trigger === 'notify' && !promoted && !fromMorai) ||
        (notifications.length > 0 && !envelope.text && !hasAttachmentPayload);
      const isRetryTurn = origin?.kind === 'retry' && !envelope.text && !hasAttachmentPayload;
      const turn = startTurn(turnId, ts, { isSystemTurn: isNotifyTurn || isRetryTurn });
      if (typeof row.promptId === 'string') turn.promptId = row.promptId;

      for (let nIdx = 0; nIdx < notifications.length; nIdx++) {
        const note = notifications[nIdx];
        turn.items.push({
          id: `notify-${i}-${nIdx}`,
          kind: 'event',
          variant: 'notification',
          status: note.status,
          text: note.text,
          timestamp: ts,
          turnId: turn.id
        });
      }

      const displayText = envelope.text || (!isNotifyTurn && !isRetryTurn && !envelope.attachments.length && !envelope.questionReplies.length && imageCount && !media.length ? `（附 ${imageCount} 张图片）` : '');
      if ((displayText || envelope.attachments.length || envelope.references.length || envelope.questionReplies.length || envelope.contextBlocks.length || media.length) && !isNotifyTurn) {
        if (promoted) {
          promoted.turn.items = promoted.turn.items.filter(item => item.id !== promoted.itemId);
          userInputs.delete(promoted.itemId);
          steered.delete(row.promptId);
        }
        const itemId = `user-${i}`;
        turn.items.push({
          id: itemId,
          kind: 'userMessage',
          ...((fromMorai || promoted) && turn.promptId ? { requestId: turn.promptId } : {}),
          text: displayText.slice(0, 32_000),
          ...(envelope.attachments.length ? { attachments: envelope.attachments } : {}),
          ...(envelope.references.length ? { references: envelope.references } : {}),
          ...(envelope.questionReplies.length ? { questionReplies: envelope.questionReplies } : {}),
          ...(envelope.contextBlocks.length ? { contextBlocks: envelope.contextBlocks } : {}),
          timestamp: ts,
          turnId: turn.id
        });
        if (envelope.rawDocumentEnvelope || media.length || imageCount && Array.isArray(ids)) {
          userInputs.set(itemId, {
            rawText: envelope.rawDocumentEnvelope || envelope.text,
            media,
            // KAP persists uploaded images as kimi-file:// references. Only
            // resolve the original MORAI uploads scoped to this native thread.
            ...(!media.length && imageCount && Array.isArray(ids) && { uploadIds: ids.slice(0, maxAttachments) })
          });
        }
      }
      continue;
    }

    if (type === 'prompt.steered') {
      const { text, imageCount, media } = extractTextParts(row.content ?? row.input);
      if (isSystemNotification(row, text)) continue;
      modelRetry = undefined;
      const envelope = cleanKimiUserInput(text, null);
      const displayText = envelope.text || (!envelope.attachments.length && !envelope.questionReplies.length && imageCount && !media.length ? `（附 ${imageCount} 张图片）` : '');
      if (!displayText && !envelope.attachments.length && !envelope.references.length && !envelope.questionReplies.length && !envelope.contextBlocks.length && !media.length) continue;
      const turn = ensureTurn(ts);
      currentStepThink = null;
      currentStepText = null;
      const requestId = row.promptIds?.length === 1 ? row.promptIds[0] : row.messageId;
      if (requestId && steered.has(requestId)) continue;
      const itemId = `steered-${row.messageId || i}`;
      if (requestId) steered.set(requestId, { turn, itemId });
      turn.items.push({
        id: itemId,
        kind: 'userMessage',
        ...(requestId ? { requestId } : {}),
        text: displayText.slice(0, 32_000),
        ...(envelope.attachments.length ? { attachments: envelope.attachments } : {}),
        ...(envelope.references.length ? { references: envelope.references } : {}),
        ...(envelope.questionReplies.length ? { questionReplies: envelope.questionReplies } : {}),
        ...(envelope.contextBlocks.length ? { contextBlocks: envelope.contextBlocks } : {}),
        timestamp: ts,
        turnId: turn.id
      });
      if (envelope.rawDocumentEnvelope || media.length) {
        userInputs.set(itemId, {
          rawText: envelope.rawDocumentEnvelope || envelope.text,
          media
        });
      }
      continue;
    }

    if (type === 'tools.update_store') {
      if (row.key === 'todo' && Array.isArray(row.value)) {
        latestProgress = row.value
          .filter(item => item && typeof (item.title || item.content) === 'string')
          .slice(0, 30)
          .map(item => ({
            title: String(item.title || item.content).trim(),
            status: normalizeTodoStatus(item.status)
          }));
      }
      continue;
    }

    if (type === 'task.started' || type === 'task.terminated') {
      const info = row.info || row;
      const taskId = info?.taskId || info?.id;
      if (!taskId) continue;
      const cmdId = `task-${taskId}`;
      const existing = commands.get(cmdId);
      const status = type === 'task.started'
        ? 'inProgress'
        : (info.status === 'failed' || (Number.isInteger(info.exitCode) && info.exitCode !== 0))
          ? 'failed'
          : info.status === 'cancelled' || info.status === 'interrupted'
            ? 'interrupted'
            : 'completed';
      const cmdText = typeof info.command === 'string' ? info.command : (existing?.command || '');
      const title = (typeof info.description === 'string' && info.description.trim()) ||
        commandTitle({ command: cmdText }) || existing?.title || '后台任务';
      const startedAt = normalizeTimestamp(info.startedAt) || existing?.startedAt || ts;
      const endedAt = normalizeTimestamp(info.endedAt) || (type === 'task.terminated' ? ts : null);
      const duration = startedAt && endedAt ? Math.max(0, endedAt - startedAt) : existing?.duration ?? null;
      const exitCode = Number.isInteger(info.exitCode) ? info.exitCode : existing?.exitCode ?? null;
      commands.set(cmdId, {
        id: cmdId,
        command: cmdText.slice(0, 300),
        fullCommand: cmdText,
        title,
        status,
        startedAt,
        duration,
        exitCode,
        output: typeof info.output === 'string' ? stripVTControlCharacters(info.output) : (existing?.output || '')
      });
      continue;
    }

    if (type === 'token_counting.measured' || type === 'token_counting.turn_recorded') {
      const used = Number(row.tokens) || extractUsageTotal(row.usage);
      if (used > 0) {
        latestTokenUsage = { used, limit: contextLimitForModel(latestModelAlias, config) };
      }
      continue;
    }

    if (type === 'usage.record') {
      const used = extractUsageTotal(row.usage || row);
      if (used > 0) {
        latestTokenUsage = { used, limit: contextLimitForModel(latestModelAlias, config) };
      }
      continue;
    }

    if (type === 'turn.ended' || type === 'prompt.completed') {
      // A reply may use a backend model shared by multiple selectable profiles.
      const reply = typeof row.replyModel === 'string' ? row.replyModel : row.replyModel?.model;
      if (typeof reply === 'string' && reply.trim()) {
        const id = reply.trim();
        const matches = Object.keys(config?.models ?? {}).filter(key => key.endsWith('/' + id));
        replyModel = !config?.models?.[id] && matches.length === 1 ? matches[0] : id;
      }
      if (currentTurn) {
        if (type === 'prompt.completed' && row.promptId && currentTurn.promptId && row.promptId !== currentTurn.promptId) continue;
        if (typeof row.promptId === 'string') currentTurn.promptId = row.promptId;
        currentEnded = true;
        const reason = String(row.reason || '').toLowerCase();
        // turn.ended carries the actual provider error. The later prompt.completed
        // generally has only a reason and must not erase it.
        if (currentTurn.status === 'failed' && !row.error) continue;
        if (reason === 'cancelled' || reason === 'interrupted' || reason === 'aborted') {
          currentTurn.status = 'interrupted';
        } else if (reason === 'error' || reason === 'failed' || reason === 'blocked' || row.error) {
          currentTurn.status = 'failed';
          currentTurn.error = localizeError(row.error, currentTurn.error || (reason === 'blocked'
            ? 'Kimi 已暂停处理这条消息，请检查上一轮的错误后重试。'
            : 'Kimi 本轮执行失败，请重试。'));
        } else {
          currentTurn.status = 'completed';
        }
      }
      currentStepThink = null;
      currentStepText = null;
      continue;
    }

    if (type === 'context.append_loop_event') {
      const ev = row.event;
      if (!ev || typeof ev !== 'object') continue;
      const turn = ensureTurn(ts);

      if (ev.type === 'step.begin') {
        // Kimi reuses the step number, but assigns a new UUID on each retry.
        if (modelRetry?.waiting && modelRetry.step === ev.step) {
          attempt++;
          modelRetry = { ...modelRetry, attempt, waiting: false };
        } else {
          attempt = 1;
          modelRetry = undefined;
        }
        stepCounter++;
        currentStepThink = null;
        currentStepText = null;
        continue;
      }

      if (ev.type === 'step.end') {
        modelRetry = ev.finishReason === 'error' && Number.isInteger(ev.step) ? {
          turnId: turn.id, step: ev.step, attempt, waiting: true
        } : undefined;
        const used = extractUsageTotal(ev.usage);
        if (used > 0) {
          latestTokenUsage = { used, limit: contextLimitForModel(latestModelAlias, config) };
        }
        currentStepThink = null;
        currentStepText = null;
        continue;
      }

      if (ev.type === 'content.part') {
        modelRetry = undefined;
        const part = ev.part;
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'think') {
          const chunk = typeof part.think === 'string' ? part.think : (typeof part.text === 'string' ? part.text : '');
          if (!chunk) continue;
          if (!currentStepThink) {
            currentStepThink = {
              id: `think-${stepCounter}-${i}`,
              kind: 'reasoning',
              text: chunk.slice(0, 12_000),
              timestamp: ts,
              turnId: turn.id
            };
            turn.items.push(currentStepThink);
          } else if (currentStepThink.text.length < 12_000) {
            currentStepThink.text = (currentStepThink.text + chunk).slice(0, 12_000);
          }
          continue;
        }
        if (part.type === 'text') {
          const chunk = typeof part.text === 'string' ? part.text : '';
          if (!chunk) continue;
          if (!currentStepText) {
            const msgId = `msg-${stepCounter}-${i}`;
            currentStepText = {
              id: msgId,
              kind: 'agentMessage',
              phase: 'final_answer',
              text: chunk.slice(0, 32_000),
              textLength: chunk.length,
              fullText: chunk,
              timestamp: ts,
              turnId: turn.id
            };
            turn.items.push(currentStepText);
            details.set(msgId, { kind: 'text', text: chunk });
          } else {
            currentStepText.fullText += chunk;
            currentStepText.textLength = currentStepText.fullText.length;
            currentStepText.text = currentStepText.fullText.slice(0, 32_000);
            details.set(currentStepText.id, { kind: 'text', text: currentStepText.fullText });
          }
        }
        continue;
      }

      if (ev.type === 'tool.call') {
        modelRetry = undefined;
        if (currentStepText && currentStepText.phase === 'final_answer') {
          currentStepText.phase = 'commentary';
        }
        const name = String(ev.name || 'tool');
        const args = parseToolArgs(ev);
        const callId = String(ev.toolCallId || `call-${stepCounter}-${i}`);
        const itemId = `tool-${callId}`;

        if ((name === 'TodoWrite' || name === 'SetTodoList' || name === 'TodoList') && Array.isArray(args.todos)) {
          latestProgress = args.todos
            .filter(item => item && typeof (item.title || item.content) === 'string')
            .slice(0, 30)
            .map(item => ({
              title: String(item.title || item.content).trim(),
              status: normalizeTodoStatus(item.status)
            }));
          continue;
        }

        if (name === 'Bash' || name === 'Shell' || name === 'RunCommand') {
          const cmd = String(args.command || args.cmd || '');
          const label = (typeof args.description === 'string' && args.description.trim()) ||
            commandTitle({ command: cmd }) || '运行命令';
          const item = {
            id: itemId,
            kind: 'commandExecution',
            text: cmd.slice(0, 4000),
            label,
            status: 'inProgress',
            summary: '',
            duration: null,
            exitCode: null,
            hasDetail: true,
            timestamp: ts,
            turnId: turn.id
          };
          turn.items.push(item);
          const cmdEntry = {
            id: itemId,
            command: cmd.slice(0, 300),
            fullCommand: cmd,
            title: label,
            status: 'inProgress',
            startedAt: ts,
            duration: null,
            exitCode: null,
            output: ''
          };
          commands.set(itemId, cmdEntry);
          details.set(itemId, { kind: 'command', text: '' });
          toolItemsByCallId.set(callId, { kind: 'command', item, cmdEntry, startedAt: ts });
          continue;
        }

        if (name === 'Edit' || name === 'StrReplaceFile' || name === 'Write' || name === 'WriteFile') {
          const filePath = String(args.file_path || args.path || args.filePath || '');
          if (filePath) {
            const diff = (name === 'Write' || name === 'WriteFile')
              ? buildWriteDiff(filePath, args.content ?? '')
              : buildEditDiff(filePath, args.old_string ?? args.old_text ?? args.old ?? '', args.new_string ?? args.new_text ?? args.new ?? '');
            const added = (diff.match(/^\+(?!\+\+ )/gm) ?? []).length;
            const removed = (diff.match(/^-(?!-- )/gm) ?? []).length;
            const item = {
              id: itemId,
              kind: 'fileChange',
              status: 'inProgress',
              changes: [{ path: filePath, index: 0, hasDiff: true, added, removed }],
              timestamp: ts,
              turnId: turn.id
            };
            turn.items.push(item);
            details.set(itemId, { kind: 'fileChange', changes: [{ path: filePath, diff }] });
            toolItemsByCallId.set(callId, { kind: 'fileChange', item, startedAt: ts });
            continue;
          }
        }

        const displayName = name.startsWith('mcp__')
          ? name.slice(5).replace(/__/g, ':')
          : (toolDisplayNames[name] || name);
        const argHint = args.file_path || args.path || args.pattern || args.query || args.url || args.description || '';
        const item = {
          id: itemId,
          kind: 'tool',
          label: displayName,
          status: 'inProgress',
          summary: argHint ? String(argHint).slice(0, 180) : '',
          hasDetail: true,
          timestamp: ts,
          turnId: turn.id
        };
        turn.items.push(item);
        details.set(itemId, { kind: 'tool', text: JSON.stringify(args, null, 2) });
        toolItemsByCallId.set(callId, { kind: 'tool', item, args, startedAt: ts });
        continue;
      }

      if (ev.type === 'tool.result') {
        const callId = String(ev.toolCallId || '');
        const tracked = toolItemsByCallId.get(callId);
        if (!tracked) continue;
        const { text, isError, exitCode } = stringifyToolOutput(ev.result);
        const status = isError ? 'failed' : 'completed';
        const duration = tracked.startedAt && ts ? Math.max(0, ts - tracked.startedAt) : null;
        tracked.item.status = status;
        if (ts) tracked.item.timestamp = ts;
        if (tracked.kind === 'command') {
          tracked.item.exitCode = exitCode;
          tracked.item.duration = duration;
          tracked.item.summary = text.trim().split('\n').at(-1)?.slice(0, 160) || '';
          tracked.cmdEntry.status = status;
          tracked.cmdEntry.exitCode = exitCode;
          tracked.cmdEntry.duration = duration;
          tracked.cmdEntry.output = text;
          details.set(tracked.item.id, { kind: 'command', text });
        } else if (tracked.kind === 'tool') {
          if (!tracked.item.summary) {
            tracked.item.summary = text.trim().split('\n')[0]?.slice(0, 180) || '';
          }
          details.set(tracked.item.id, { kind: 'tool', text: text || JSON.stringify(tracked.args, null, 2) });
        }
        continue;
      }
    }
  }

  // Strip internal fullText helper before returning items.
  for (const turn of turns) {
    for (const item of turn.items) {
      if ('fullText' in item) delete item.fullText;
    }
  }

  if (turns.length && running && !currentEnded) {
    turns.at(-1).status = 'inProgress';
  }

  const orderedCommands = [...commands.values()].reverse();
  const publicCommands = [
    ...orderedCommands.filter(task => task.status === 'inProgress'),
    ...orderedCommands.filter(task => task.status !== 'inProgress').slice(0, 40)
  ].map(({ id, command, title, status, startedAt, duration, exitCode }) => ({
    id, command, title, status, startedAt, duration, exitCode
  }));

  return {
    turns,
    lastTurnEnded: currentEnded,
    modelRetry: running && !currentEnded ? modelRetry : undefined,
    details,
    userInputs,
    commands: publicCommands,
    commandMap: commands,
    progress: latestProgress,
    tokenUsage: latestTokenUsage,
    modelRevision,
    modelAlias: latestModelAlias || replyModel,
    model: displayModelName(latestModelAlias || replyModel, config) || 'Kimi Code',
    effort: latestEffort || undefined,
    currentPermission: latestPermission || undefined,
    mcpServers: [...mcpServers.values()]
  };
}

function slicePage(text, offset = 0) {
  if (typeof text !== 'string') return null;
  let end = Math.min(text.length, offset + 24_000);
  if (end < text.length) {
    const line = text.lastIndexOf('\n', end - 1);
    if (line > offset + 12_000) end = line + 1;
    else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  }
  return { text: text.slice(offset, end), next: end < text.length ? end : null };
}

function turnSummary({ id, status, error, saved, promptId }) {
  return { id, status, error, saved, ...(promptId ? { promptId } : {}) };
}

export function createKimiTranscriptStore(home, indexStore, { uploads, agentId = 'kimi' } = {}) {
  const cache = new Map();

  function wirePathFor(threadId, sessionDir) {
    if (sessionDir) return resolveSessionWirePath(sessionDir);
    const info = indexStore?.find(threadId);
    return info?.wirePath || (info?.sessionDir ? resolveSessionWirePath(info.sessionDir) : '');
  }

  async function loadParsed(threadId, { running = false, sessionDir } = {}) {
    const wirePath = wirePathFor(threadId, sessionDir);
    const info = wirePath ? await stat(wirePath).catch(() => null) : null;
    const revision = info ? `${wirePath}:${info.mtimeMs}:${info.size}:${running ? 1 : 0}` : `missing:${threadId}:${running ? 1 : 0}`;
    const cached = cache.get(threadId);
    if (cached && cached.revision === revision) return cached.data;
    const config = readKimiConfig(home);
    const rows = info ? parseJsonl(wirePath) : [];
    const data = {
      ...parseKimiWire(rows, { running, config }),
      resolvedUserInputs: new Map()
    };
    cache.delete(threadId);
    cache.set(threadId, { revision, data });
    if (cache.size > 16) cache.delete(cache.keys().next().value);
    return data;
  }

  async function resolveUserItem(threadId, parsed, item) {
    if (!uploads || item.kind !== 'userMessage') return item;
    if (parsed.resolvedUserInputs.has(item.id)) return parsed.resolvedUserInputs.get(item.id);
    const raw = parsed.userInputs?.get(item.id);
    if (!raw) {
      parsed.resolvedUserInputs.set(item.id, item);
      return item;
    }
    const content = [
      ...(raw.rawText ? [{ type: 'text', text: raw.rawText }] : []),
      ...(raw.media ?? [])
    ];
    for (const id of raw.uploadIds ?? []) {
      const file = await uploads.find?.(threadId, id).catch(() => null);
      if (file?.kind === 'image') content.push({ type: 'localImage', path: file.path });
    }
    if (!content.length) {
      parsed.resolvedUserInputs.set(item.id, item);
      return item;
    }
    const urlBase = `/api/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}/upload`;
    const resolved = await uploads.savedUserInput(threadId, content, { urlBase });
    const nextItem = {
      ...item,
      text: resolved.text.slice(0, 32_000),
      ...(resolved.attachments.length ? { attachments: resolved.attachments } : {})
    };
    parsed.resolvedUserInputs.set(item.id, nextItem);
    return nextItem;
  }

  async function readPage(threadId, { limit = 8, cursor, running = false, sessionDir } = {}) {
    const parsed = await loadParsed(threadId, { running, sessionDir });
    const allTurns = parsed.turns;
    const end = cursor !== undefined && /^\d+$/.test(String(cursor))
      ? Math.max(0, Math.min(allTurns.length, Number(cursor)))
      : allTurns.length;
    const maxRawTurns = Math.max(limit, limit * 4);
    let start = end;
    let userTurns = 0;
    while (start > 0 && userTurns < limit && (end - start) < maxRawTurns) {
      start--;
      if (!allTurns[start].isSystemTurn) userTurns++;
    }
    const slice = allTurns.slice(start, end);
    const turns = slice.map(turnSummary);
    const rawItems = slice.flatMap(turn => turn.items);
    const items = uploads
      ? await Promise.all(rawItems.map(item => resolveUserItem(threadId, parsed, item)))
      : rawItems;
    const nextCursor = start > 0 ? String(start) : null;
    return {
      turns,
      items,
      cursor: nextCursor,
      modelRetry: end === allTurns.length ? parsed.modelRetry : undefined,
      commands: parsed.commands,
      progress: parsed.progress,
      tokenUsage: parsed.tokenUsage,
      model: parsed.model,
      modelAlias: parsed.modelAlias,
      modelRevision: parsed.modelRevision,
      effort: parsed.effort,
      currentPermission: parsed.currentPermission,
      mcpServers: parsed.mcpServers
    };
  }

  // Keep one wire revision for the entire export. Looking up a command through
  // readCommandDetail would locate the session again for every single tool call.
  async function readFullHistory(threadId, { running = false, sessionDir, forCopy = false, onPage } = {}) {
    const parsed = await loadParsed(threadId, { running, sessionDir });
    const turns = [];
    const items = [];
    const seen = new Set();
    for (const [index, turn] of parsed.turns.entries()) {
      const summary = turnSummary(turn);
      // Kimi can reuse a turn ID for separate task notifications.
      while (seen.has(summary.id)) summary.id += '#' + index;
      seen.add(summary.id);
      turns.push(summary);
      for (const original of turn.items) {
        const resolved = original.kind === 'userMessage' ? await resolveUserItem(threadId, parsed, original) : original;
        const item = { ...resolved, turnId: summary.id };
        if (item.kind === 'agentMessage' && item.textLength > item.text.length) {
          item.text = parsed.details.get(item.id)?.text ?? item.text;
        }
        if (item.kind === 'commandExecution' && item.hasDetail) {
          const output = parsed.commandMap.get(item.id)?.output || '';
          item.output = output.slice(-COMMAND_OUTPUT_LIMIT);
          if (output.length > COMMAND_OUTPUT_LIMIT) item.truncated = true;
        }
        if (item.kind === 'tool' && item.hasDetail) {
          item.output = parsed.details.get(item.id)?.text;
        }
        if (item.kind === 'fileChange') {
          const changes = parsed.details.get(item.id)?.changes;
          item.changes = item.changes.map(change => ({ ...change, diff: changes?.[change.index]?.diff }));
        }
        // A cancelled tool can lack tool.result even after a later prompt finished.
        // Only annotate the exported copy, never the live view or the last turn.
        if (forCopy && !running && parsed.lastTurnEnded && index < parsed.turns.length - 1 &&
            item.status === 'inProgress' && ['commandExecution', 'tool', 'fileChange'].includes(item.kind)) {
          item.status = 'interrupted';
          item.summary = [item.summary, '［历史操作未记录结果］'].filter(Boolean).join('\n');
        }
        items.push(item);
      }
    }
    onPage?.({ pages: 1, turns: turns.length });
    return { turns, items };
  }

  async function readItemPage(threadId, itemId, file = 0, offset = 0) {
    const parsed = await loadParsed(threadId);
    const detail = parsed.details.get(itemId);
    if (!detail) return null;
    if (detail.kind === 'fileChange') {
      const change = detail.changes?.[file];
      return change ? slicePage(change.diff, offset) : null;
    }
    return slicePage(detail.text || '', offset);
  }

  async function readCommandDetail(threadId, itemId) {
    const parsed = await loadParsed(threadId);
    const cmd = parsed.commandMap.get(itemId);
    if (!cmd) return null;
    const output = cmd.output || '';
    return {
      id: cmd.id,
      command: cmd.fullCommand || cmd.command,
      title: cmd.title,
      status: cmd.status,
      startedAt: cmd.startedAt,
      duration: cmd.duration,
      exitCode: cmd.exitCode,
      cwd: '',
      output: output.slice(-COMMAND_OUTPUT_LIMIT),
      truncated: output.length > COMMAND_OUTPUT_LIMIT
    };
  }

  return {
    loadParsed,
    readPage,
    readFullHistory,
    readItemPage,
    readCommandDetail
  };
}
