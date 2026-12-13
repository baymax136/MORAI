import { existsSync, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { localizeTurnError } from '../../../public/error-text.js';
import { commandTitle } from '../../command-title.mjs';
import { parsePromptEnvelopes } from '../../prompt-envelope.mjs';
import { antigravityTranscriptPaths } from './platform.mjs';

const DEFAULT_CONTEXT_WINDOW = 1_000_000;

const toolDisplayNames = {
  read_file: '读取文件',
  write_file: '写入文件',
  edit_file: '编辑文件',
  run_command: '运行命令',
  search_web: '网页搜索',
  update_focus: '更新状态',
  update_steps: '更新步骤',
  ask_question: '发起问答',
  invoke_subagent: '启动子 Agent',
  manage_task: '后台任务',
  manage_subagents: '管理子 Agent',
  call_mcp_tool: '调用 MCP 工具',
  search_marketplace: '搜索插件市场'
};

export function unwrapToolArgs(args) {
  if (!args || typeof args !== 'object') return {};
  const result = {};
  for (const [key, raw] of Object.entries(args)) {
    if (typeof raw !== 'string') {
      result[key] = raw;
      continue;
    }
    try {
      result[key] = JSON.parse(raw);
    } catch {
      result[key] = raw;
    }
  }
  return result;
}

export function extractUserRequestText(raw) {
  if (typeof raw !== 'string') return '';
  const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(raw);
  const body = match ? match[1].trim() : raw.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '').trim();
  if (body) return body;
  const commentPrefix = raw.split('<USER_REQUEST>', 1)[0].trim();
  if (/The user has approved this document/i.test(commentPrefix)) return '已批准方案并开始执行';
  return parsePromptEnvelopes(commentPrefix).text.slice(0, 1000);
}

function normalizeImageMediaEntry(rawUri, mimeType = '') {
  if (typeof rawUri !== 'string') return null;
  const value = rawUri.trim();
  if (!value) return null;
  if (mimeType && !/^image\//i.test(mimeType)) return null;
  if (/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(value)) {
    return { type: 'image', url: value };
  }
  if (/^file:\/\//i.test(value)) {
    try {
      const localPath = fileURLToPath(value);
      return localPath ? { type: 'localImage', path: localPath } : null;
    } catch {
      return null;
    }
  }
  if (isAbsolute(value) || /^[a-z]:[/\\]/i.test(value)) {
    return { type: 'localImage', path: value };
  }
  return null;
}

export function extractUserRequestMedia(row) {
  if (!row || typeof row !== 'object') return [];
  const results = [];
  const seen = new Set();
  const add = item => {
    if (!item) return;
    const key = item.type === 'localImage'
      ? (process.platform === 'win32' ? item.path.replaceAll('\\', '/').toLowerCase() : item.path)
      : item.url;
    if (seen.has(key)) return;
    seen.add(key);
    results.push(item);
  };

  if (Array.isArray(row.media)) {
    for (const entry of row.media) {
      if (!entry) continue;
      if (typeof entry === 'string') {
        add(normalizeImageMediaEntry(entry));
        continue;
      }
      if (typeof entry !== 'object') continue;
      const mime = typeof entry.mime_type === 'string' ? entry.mime_type
        : (typeof entry.mimeType === 'string' ? entry.mimeType : '');
      const uri = entry.uri ?? entry.path ?? entry.file_path ?? entry.url;
      add(normalizeImageMediaEntry(uri, mime));
    }
  }

  if (typeof row.content === 'string') {
    const metaMatch = /<ADDITIONAL_METADATA>([\s\S]*?)<\/ADDITIONAL_METADATA>/i.exec(row.content);
    const meta = metaMatch ? metaMatch[1] : '';
    const uploadSection = /The user has uploaded \d+ image\(s\):\s*\r?\n([\s\S]*)/i.exec(meta);
    if (uploadSection) {
      for (const line of uploadSection[1].split(/\r?\n/)) {
        const bullet = /^\s*-\s+(.+?)\s*$/.exec(line);
        if (!bullet) break;
        add(normalizeImageMediaEntry(bullet[1]));
      }
    }
  }

  return results;
}

function normalizeStepStatus(status) {
  if (status === 'done' || status === 'completed') return 'completed';
  if (status === 'in_progress' || status === 'inProgress') return 'inProgress';
  return 'pending';
}

function normalizeExecutionStatus(step) {
  if (!step) return 'inProgress';
  const raw = String(step.status || '').toUpperCase();
  if (raw === 'ERROR' || raw === 'FAILED' || step.error) return 'failed';
  if (raw === 'CANCELLED' || raw === 'INTERRUPTED') return 'interrupted';
  if (raw === 'DONE' || raw === 'COMPLETED') return 'completed';
  return 'inProgress';
}

function parseExitCode(content) {
  const match = /Command exited with code (-?\d+)/i.exec(String(content || ''));
  return match ? Number(match[1]) : null;
}

function buildEditDiff(path, target = '', replacement = '') {
  const lines = [`--- a/${path}`, `+++ b/${path}`, '@@ edit @@'];
  for (const line of String(target).replace(/\r\n?/g, '\n').split('\n')) {
    if (target) lines.push('-' + line);
  }
  for (const line of String(replacement).replace(/\r\n?/g, '\n').split('\n')) {
    if (replacement) lines.push('+' + line);
  }
  return lines.join('\n');
}

function buildWriteDiff(path, content = '') {
  const lines = [`--- /dev/null`, `+++ b/${path}`, '@@ write @@'];
  for (const line of String(content).replace(/\r\n?/g, '\n').split('\n').slice(0, 400)) {
    lines.push('+' + line);
  }
  return lines.join('\n');
}

function parseJsonl(filePath) {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, 'utf8');
  const rows = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try { rows.push(JSON.parse(trimmed)); }
    catch { /* Ignore partial line while Antigravity is actively appending. */ }
  }
  return rows;
}

function contextLimitForModel(model) {
  if (!model || typeof model !== 'string') return DEFAULT_CONTEXT_WINDOW;
  if (/2m/i.test(model)) return 2_000_000;
  return DEFAULT_CONTEXT_WINDOW;
}

export function parseAntigravityTranscript(rows, { running = false } = {}) {
  const turns = [];
  const details = new Map();
  const userMedia = new Map();
  const userRawDocs = new Map();
  const commands = new Map();
  let latestProgress = [];
  let latestTokenUsage = null;
  let latestModel = '';
  let currentTurn = null;

  function ensureTurn(step) {
    if (currentTurn) return currentTurn;
    currentTurn = {
      id: `turn-${turns.length}`,
      status: 'completed',
      error: '',
      saved: true,
      items: []
    };
    turns.push(currentTurn);
    return currentTurn;
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || typeof row !== 'object') continue;
    const ts = Date.parse(row.created_at) || null;

    if (row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT') {
      const env = parsePromptEnvelopes(typeof row.content === 'string' ? row.content : '');
      const text = env.text || (!env.questionReplies.length && !env.attachments.length && !env.contextBlocks.length ? extractUserRequestText(row.content) : '');
      const media = extractUserRequestMedia(row);
      currentTurn = {
        id: `turn-${row.step_index ?? turns.length}`,
        status: 'completed',
        error: '',
        saved: true,
        items: []
      };
      turns.push(currentTurn);
      if (text || media.length || env.attachments.length || env.references.length || env.questionReplies.length || env.contextBlocks.length) {
        const itemId = `user-${row.step_index ?? turns.length}`;
        currentTurn.items.push({
          id: itemId,
          kind: 'userMessage',
          text: text.slice(0, 32_000),
          ...(env.attachments.length ? { attachments: env.attachments } : {}),
          ...(env.references.length ? { references: env.references } : {}),
          ...(env.questionReplies.length ? { questionReplies: env.questionReplies } : {}),
          ...(env.contextBlocks.length ? { contextBlocks: env.contextBlocks } : {}),
          timestamp: ts,
          turnId: currentTurn.id
        });
        if (media.length) userMedia.set(itemId, media);
        if (env.rawDocumentEnvelope) userRawDocs.set(itemId, env.rawDocumentEnvelope);
      }
      continue;
    }

    // ERROR_MESSAGE is a standalone terminal step, even when its own status
    // is DONE. A GENERIC tool failure can still be followed by a valid reply.
    if (row.type === 'ERROR_MESSAGE' || (row.type === 'PLANNER_RESPONSE' &&
        (row.error || ['ERROR', 'FAILED'].includes(row.status)))) {
      if (row.willRetry || row.will_retry || row.error?.willRetry) continue;
      const turn = ensureTurn(row);
      turn.status = 'failed';
      turn.error = localizeTurnError(row.error || row.content, 'Antigravity 本轮执行失败，请重试。');
      continue;
    }

    if (row.type === 'PLANNER_RESPONSE') {
      const turn = ensureTurn(row);
      if (typeof row.model === 'string' && row.model) latestModel = row.model;
      const total = (Number(row.input_tokens) || 0) + (Number(row.cache_read_tokens) || 0) + (Number(row.output_tokens) || 0);
      if (total > 0) {
        latestTokenUsage = { used: total, limit: contextLimitForModel(latestModel) };
      }

      const thinking = typeof row.thinking === 'string' ? row.thinking.trim() : '';
      if (thinking) {
        turn.items.push({
          id: `think-${row.step_index}`,
          kind: 'reasoning',
          text: thinking.slice(0, 12_000),
          timestamp: ts,
          turnId: turn.id
        });
      }

      const replyText = typeof row.content === 'string' ? row.content.trim() : '';
      const calls = Array.isArray(row.tool_calls) ? row.tool_calls : [];

      if (replyText) {
        const msgId = `msg-${row.step_index}`;
        const phase = calls.length ? 'commentary' : 'final_answer';
        turn.items.push({
          id: msgId,
          kind: 'agentMessage',
          phase,
          text: replyText.slice(0, 32_000),
          textLength: replyText.length,
          timestamp: ts,
          turnId: turn.id
        });
        details.set(msgId, { kind: 'text', stepIndex: row.step_index, text: replyText });
      }

      // Pair each tool call with the following GENERIC step when available.
      let resultCursor = i + 1;
      for (let callIdx = 0; callIdx < calls.length; callIdx++) {
        const call = calls[callIdx];
        const args = unwrapToolArgs(call.args);
        let resultRow;
        if (resultCursor < rows.length && rows[resultCursor]?.type === 'GENERIC') {
          resultRow = rows[resultCursor++];
        }
        const itemId = `tool-${row.step_index}-${callIdx}`;
        const status = normalizeExecutionStatus(resultRow);
        const outputRaw = typeof resultRow?.content === 'string' ? resultRow.content : '';
        const cleanOutput = stripVTControlCharacters(outputRaw).replace(/\r\n?/g, '\n');
        const resultStepIndex = resultRow?.step_index;
        const truncated = Array.isArray(resultRow?.truncated_fields) && resultRow.truncated_fields.length > 0;

        if (call.name === 'update_steps' && Array.isArray(args.steps)) {
          latestProgress = args.steps
            .filter(step => typeof step?.title === 'string')
            .slice(0, 25)
            .map(step => ({ title: step.title, status: normalizeStepStatus(step.status) }));
          continue;
        }
        if (call.name === 'update_focus') continue;

        if (call.name === 'run_command') {
          const cmd = typeof args.CommandLine === 'string' ? args.CommandLine : '';
          const label = (typeof args.toolSummary === 'string' && args.toolSummary.trim()) || commandTitle({ command: cmd }) || '运行命令';
          const exitCode = parseExitCode(cleanOutput);
          const summaryLine = cleanOutput.trim().split('\n').at(-1)?.slice(0, 160) || '';
          const startedAt = ts;
          const completedAt = Date.parse(resultRow?.created_at) || null;
          const duration = startedAt && completedAt ? Math.max(0, completedAt - startedAt) : null;
          const item = {
            id: itemId,
            kind: 'commandExecution',
            text: cmd.slice(0, 4000),
            label,
            status,
            summary: summaryLine,
            duration,
            exitCode,
            hasDetail: true,
            timestamp: completedAt ?? ts,
            turnId: turn.id
          };
          turn.items.push(item);
          commands.set(itemId, {
            id: itemId, command: cmd.slice(0, 300), fullCommand: cmd, title: label,
            status, startedAt, duration, exitCode, output: cleanOutput, stepIndex: resultStepIndex, truncated
          });
          details.set(itemId, { kind: 'command', stepIndex: resultStepIndex, text: cleanOutput, truncated });
          continue;
        }

        if (call.name === 'edit_file' || call.name === 'write_file') {
          const filePath = typeof args.Path === 'string' ? args.Path : '';
          if (filePath) {
            const diff = call.name === 'edit_file'
              ? buildEditDiff(filePath, args.Target, args.Replacement)
              : buildWriteDiff(filePath, args.Content);
            const added = (diff.match(/^\+(?!\+\+ )/gm) ?? []).length;
            const removed = (diff.match(/^-(?!-- )/gm) ?? []).length;
            turn.items.push({
              id: itemId,
              kind: 'fileChange',
              status,
              changes: [{ path: filePath, index: 0, hasDiff: true, added, removed }],
              timestamp: ts,
              turnId: turn.id
            });
            details.set(itemId, { kind: 'fileChange', changes: [{ path: filePath, diff }] });
            continue;
          }
        }

        const baseName = call.name === 'call_mcp_tool'
          ? `${args.ServerName || 'MCP'}:${args.ToolName || 'tool'}`
          : (toolDisplayNames[call.name] || call.name || '工具');
        const argHint = args.Path || args.query || args.Role || args.Description || '';
        const summary = resultRow?.error
          ? String(resultRow.error).slice(0, 180)
          : (argHint ? String(argHint).slice(0, 180) : cleanOutput.trim().split('\n')[0]?.slice(0, 180) || '');
        turn.items.push({
          id: itemId,
          kind: 'tool',
          label: baseName,
          status,
          summary,
          hasDetail: Boolean(cleanOutput || resultRow?.error || Object.keys(args).length),
          timestamp: ts,
          turnId: turn.id
        });
        details.set(itemId, {
          kind: 'tool',
          stepIndex: resultStepIndex,
          text: cleanOutput || JSON.stringify(args, null, 2),
          error: resultRow?.error,
          truncated
        });
      }
      i = resultCursor - 1;
    }
  }

  if (turns.length && running && turns.at(-1).status !== 'failed') {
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
    details,
    userMedia,
    userRawDocs,
    commands: publicCommands,
    commandMap: commands,
    progress: latestProgress,
    tokenUsage: latestTokenUsage,
    model: latestModel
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

function readFullStepContent(fullPath, stepIndex) {
  if (stepIndex === undefined || !existsSync(fullPath)) return null;
  const rows = parseJsonl(fullPath);
  const match = rows.find(row => row.step_index === stepIndex);
  if (!match) return null;
  const raw = typeof match.content === 'string' ? match.content : '';
  return stripVTControlCharacters(raw).replace(/\r\n?/g, '\n');
}

export function createAntigravityTranscriptStore(home, { uploads, agentId = 'antigravity' } = {}) {
  const cache = new Map();

  async function loadParsed(conversationId, { running = false } = {}) {
    const { compact, full } = antigravityTranscriptPaths(home, conversationId);
    const info = await stat(compact).catch(() => null);
    const revision = info ? `${info.mtimeMs}:${info.size}:${running ? 1 : 0}` : `missing:${running ? 1 : 0}`;
    const cached = cache.get(conversationId);
    if (cached && cached.revision === revision) return cached.data;
    const rows = info ? parseJsonl(compact) : [];
    const data = {
      ...parseAntigravityTranscript(rows, { running }),
      resolvedUserInputs: new Map(),
      compactPath: compact,
      fullPath: full
    };
    cache.delete(conversationId);
    cache.set(conversationId, { revision, data });
    if (cache.size > 16) cache.delete(cache.keys().next().value);
    return data;
  }

  async function resolveUserItem(conversationId, parsed, item) {
    if (!uploads || item.kind !== 'userMessage') return item;
    if (parsed.resolvedUserInputs.has(item.id)) return parsed.resolvedUserInputs.get(item.id);
    const media = parsed.userMedia?.get(item.id) ?? [];
    const rawDoc = parsed.userRawDocs?.get(item.id) || '';
    const textForUploads = rawDoc || item.text;
    const content = [
      ...(textForUploads ? [{ type: 'text', text: textForUploads }] : []),
      ...media
    ];
    if (!content.length) {
      parsed.resolvedUserInputs.set(item.id, item);
      return item;
    }
    const urlBase = `/api/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(conversationId)}/upload`;
    const resolved = await uploads.savedUserInput(conversationId, content, { urlBase });
    const nextItem = {
      ...item,
      text: (rawDoc ? resolved.text : item.text).slice(0, 32_000),
      ...(resolved.attachments.length ? { attachments: resolved.attachments } : {})
    };
    parsed.resolvedUserInputs.set(item.id, nextItem);
    return nextItem;
  }

  async function readPage(conversationId, { limit = 8, cursor, running = false } = {}) {
    const parsed = await loadParsed(conversationId, { running });
    const allTurns = parsed.turns;
    const end = cursor !== undefined && /^\d+$/.test(String(cursor))
      ? Math.max(0, Math.min(allTurns.length, Number(cursor)))
      : allTurns.length;
    const start = Math.max(0, end - limit);
    const slice = allTurns.slice(start, end);
    const turns = slice.map(({ id, status, error, saved }) => ({ id, status, error, saved }));
    const rawItems = slice.flatMap(turn => turn.items);
    const items = uploads
      ? await Promise.all(rawItems.map(item => resolveUserItem(conversationId, parsed, item)))
      : rawItems;
    const nextCursor = start > 0 ? String(start) : null;
    return {
      turns,
      items,
      cursor: nextCursor,
      commands: parsed.commands,
      progress: parsed.progress,
      tokenUsage: parsed.tokenUsage,
      model: parsed.model
    };
  }

  async function readItemPage(conversationId, itemId, file = 0, offset = 0) {
    const parsed = await loadParsed(conversationId);
    const detail = parsed.details.get(itemId);
    if (!detail) return null;
    if (detail.kind === 'fileChange') {
      const change = detail.changes?.[file];
      return change ? slicePage(change.diff, offset) : null;
    }
    let text = detail.text || '';
    if (detail.truncated && detail.stepIndex !== undefined) {
      const fullText = readFullStepContent(parsed.fullPath, detail.stepIndex);
      if (fullText) text = fullText;
    }
    if (detail.error && !text.includes(detail.error)) {
      text = [detail.error, text].filter(Boolean).join('\n\n');
    }
    return slicePage(text, offset);
  }

  async function readCommandDetail(conversationId, itemId) {
    const parsed = await loadParsed(conversationId);
    const cmd = parsed.commandMap.get(itemId);
    if (!cmd) return null;
    let output = cmd.output || '';
    if (cmd.truncated && cmd.stepIndex !== undefined) {
      const fullText = readFullStepContent(parsed.fullPath, cmd.stepIndex);
      if (fullText) output = fullText;
    }
    const limit = 128_000;
    return {
      id: cmd.id,
      command: cmd.fullCommand || cmd.command,
      title: cmd.title,
      status: cmd.status,
      startedAt: cmd.startedAt,
      duration: cmd.duration,
      exitCode: cmd.exitCode,
      cwd: '',
      output: output.slice(-limit),
      truncated: output.length > limit
    };
  }

  async function hasRecordedUserMessage(conversationId, expectedText, sinceStep = -1) {
    const { compact } = antigravityTranscriptPaths(home, conversationId);
    const rows = parseJsonl(compact);
    const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
    const target = clean(expectedText);
    if (!target) return false;
    return rows.some(row =>
      row.type === 'USER_INPUT' &&
      (row.step_index ?? 0) > sinceStep &&
      clean(extractUserRequestText(row.content)) === target
    );
  }

  return {
    loadParsed,
    readPage,
    readItemPage,
    readCommandDetail,
    hasRecordedUserMessage
  };
}
