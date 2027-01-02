import { pendingQuestions, questionReplyView } from './questions.mjs';
import { stripVTControlCharacters } from 'node:util';
import { fileChanges, publicTool } from './reply-content.mjs';
import { testSummary } from '../public/task-review.js';
import { commandTitle } from './command-title.mjs';
import { parsePromptEnvelopes } from './prompt-envelope.mjs';
import { messageReferences } from './references.mjs';
import { localizeTurnError } from '../public/error-text.js';
import { comparablePrompt, matchesDesktopPrompt } from '../public/send-queue.js';

const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype']);

export function applyDesktopPatches(state, patches) {
  for (const { op, path, value } of patches) {
    if (!Array.isArray(path) || path.some(part => unsafeKeys.has(part))) throw new Error('未知的会话补丁路径');
    if (!path.length && op === 'replace') {
      state = value;
      continue;
    }
    const parent = path.slice(0, -1).reduce((item, part) => Object.hasOwn(item ?? {}, part) ? item[part] : null, state);
    const key = path.at(-1);
    if (!parent || typeof parent !== 'object' || key === undefined) throw new Error('会话补丁与快照不匹配');
    if (op === 'replace') parent[key] = value;
    else if (op === 'add' && Array.isArray(parent)) parent.splice(key === '-' ? parent.length : Number(key), 0, value);
    else if (op === 'remove' && Array.isArray(parent)) parent.splice(Number(key), 1);
    else if (op === 'add') parent[key] = value;
    else if (op === 'remove') delete parent[key];
    else throw new Error('未知的会话补丁操作');
  }
  return state;
}

const approvalMethods = {
  'item/commandExecution/requestApproval': 'command',
  'item/fileChange/requestApproval': 'file',
  'item/permissions/requestApproval': 'permissions'
};

const policyDecisions = ['acceptWithExecpolicyAmendment', 'applyNetworkPolicyAmendment'];

export function approvalDecision(request, selected) {
  if (!request.choices.includes(selected)) throw new Error('这条审批不提供该选项');
  return request.policyChoices?.[selected] ?? selected;
}

function latestTurns(state) {
  const history = state.turnHistory?.history;
  if (state.turnHistory?.kind !== 'canonical' || !history?.entitiesByKey) return state.turns ?? [];
  return Object.values(history.entitiesByKey).sort((a, b) => (a.turnStartedAtMs ?? 0) - (b.turnStartedAtMs ?? 0));
}

export function threadRunning(state) {
  if (Object.hasOwn(state, 'managedTurnId')) return Boolean(state.managedTurnId);
  const last = latestTurns(state).at(-1);
  return !codexTurnFailure(last) && (state.threadRuntimeStatus?.type === 'active' || last?.status === 'inProgress');
}

export function hasUserMessage(state, clientId) {
  return Boolean(state && latestTurns(state).slice(-8).some(turn => turn.items?.some(item =>
    (item.type === 'userMessage' || item.type === 'steeringUserMessage') &&
      (item.clientId ?? item.clientUserMessageId) === clientId)));
}

function textFromInput(content) {
  return (content ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n');
}

function planSteps(plan) {
  const statuses = new Set(['pending', 'inProgress', 'completed']);
  return (Array.isArray(plan) ? plan : []).slice(0, 25)
    .filter(step => typeof step?.step === 'string' && statuses.has(step.status))
    .map(step => ({ title: step.step, status: step.status }));
}

function commandInfo(item, turn) {
  const startedAt = item.startedAtMs ?? turn.commandExecutionStartedAtMsById?.[item.id] ?? null;
  const stopped = turn.interruptedCommandExecutionItemIds?.includes(item.id);
  const status = stopped && item.status === 'inProgress' ? 'interrupted'
    : item.timedOut === true ? 'timedOut' : item.status;
  const duration = item.durationMs ??
    (startedAt !== null && item.completedAtMs != null ? Math.max(0, item.completedAtMs - startedAt) : null);
  return {
    id: item.id, command: item.command, title: commandTitle(item), status, startedAt, duration, exitCode: item.exitCode ?? null
  };
}

function isAgentCommand(item) {
  return item.type === 'commandExecution' && item.source !== 'userShell' &&
    typeof item.id === 'string' && typeof item.command === 'string';
}

function commandTasks(turns) {
  const commands = new Map();
  for (const turn of turns) {
    for (const item of turn.items ?? []) {
      if (isAgentCommand(item)) commands.set(item.id, { ...commandInfo(item, turn), command: item.command.slice(0, 300) });
    }
  }
  const ordered = [...commands.values()].reverse();
  return [
    ...ordered.filter(task => task.status === 'inProgress'),
    ...ordered.filter(task => task.status !== 'inProgress').slice(0, 40)
  ];
}

export function commandDetail(state, id) {
  for (const turn of latestTurns(state).toReversed()) {
    const item = turn.items?.find(item => item.id === id && isAgentCommand(item));
    if (!item) continue;
    const full = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '';
    const limit = 128_000;
    return {
      ...commandInfo(item, turn),
      cwd: item.cwd ?? '',
      output: stripVTControlCharacters(full.slice(-limit)).replace(/\r\n?/g, '\n'),
      truncated: full.length > limit
    };
  }
  return null;
}

function publicItem(item, turn, userInput) {
  let text;
  const timestamp = item.completedAtMs ?? item.startedAtMs ?? null;
  switch (item.type) {
    case 'userMessage':
    case 'steeringUserMessage': {
      const content = item.content ?? item.input ?? [];
      const { text: rawText, attachments } = userInput?.(content) ?? { text: textFromInput(content), attachments: [] };
      const display = questionReplyView(rawText);
      const env = display.questionReplies?.length
        ? { text: display.text, attachments: [], references: [], questionReplies: [], notifications: [], contextBlocks: [] }
        : parsePromptEnvelopes(display.text);
      const mergedAttachments = [...attachments];
      const existingAttNames = new Set(mergedAttachments.map(a => a.name));
      for (const att of env.attachments) {
        if (!existingAttNames.has(att.name)) {
          mergedAttachments.push(att);
          existingAttNames.add(att.name);
        }
      }
      const references = [...messageReferences(content), ...env.references];
      const questionReplies = display.questionReplies?.length ? display.questionReplies : env.questionReplies;
      const finalText = env.text || (!questionReplies.length && env.notifications.length ? env.notifications.map(n => n.text).join('\n') : '');
      const hasContent = Boolean(finalText || mergedAttachments.length || references.length || questionReplies.length || env.contextBlocks.length);
      const id = item.clientId ?? item.clientUserMessageId ?? item.id;
      return hasContent ? {
        id, ...(item.id && item.id !== id ? { historyId: item.id } : {}),
        kind: 'userMessage',
        timestamp,
        text: finalText.slice(0, 32_000),
        ...(questionReplies.length ? { questionReplies } : {}),
        ...(mergedAttachments.length ? { attachments: mergedAttachments } : {}),
        ...(references.length ? { references } : {}),
        ...(env.contextBlocks.length ? { contextBlocks: env.contextBlocks } : {})
      } : null;
    }
    case 'userInputResponse': {
      if (!item.completed) return null;
      const answers = (item.questions ?? []).flatMap(q => {
        const values = item.answers?.[q.id];
        if (!Array.isArray(values) || !values.length) return [];
        return [{ question: q.question, answer: q.isSecret ? '已填写' : values.join('、') }];
      });
      return answers.length ? { id: item.id, kind: 'userMessage', timestamp, questionReplies: answers,
        text: answers.map(({ question, answer }) => question + '：' + answer).join('\n').slice(0, 32_000) } : null;
    }
    case 'agentMessage':
    case 'plan':
      text = item.text;
      break;
    case 'todo-list': {
      const steps = planSteps(item.plan);
      return steps.length ? { id: item.id, kind: item.type, steps, timestamp } : null;
    }
    case 'commandExecution': {
      const output = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '';
      const meta = commandInfo(item, turn);
      const tests = output && testSummary(item.command, stripVTControlCharacters(output.slice(-8192)));
      return { id: item.id, kind: item.type, text: item.command?.slice(0, 4000), label: meta.title, status: meta.status,
        ...(tests && { tests }),
        summary: output ? stripVTControlCharacters(output.slice(-500)).trim().split(/\r?\n/).at(-1)?.slice(0, 160) : '',
        duration: meta.duration, exitCode: meta.exitCode, hasDetail: true, timestamp };
    }
    case 'fileChange': {
      const changes = fileChanges(item);
      return changes.length ? { id: item.id, kind: item.type, status: item.status, changes, timestamp } : null;
    }
    case 'reasoning': {
      const summary = (Array.isArray(item.summary) ? item.summary : []).filter(entry => typeof entry === 'string').join('\n\n');
      return summary.trim() ? { id: item.id, kind: 'reasoning', text: summary.slice(0, 12_000), timestamp } : null;
    }
    case 'contextCompaction':
      return { id: item.id, kind: 'event', text: '上下文已压缩', timestamp };
    case 'error':
      text = localizeTurnError(item.error ?? item, item.willRetry ? '请求暂时失败，正在重试。' : undefined);
      return { id: item.id, kind: 'event', text: text.slice(0, 2000),
        status: item.willRetry ? 'inProgress' : 'failed', timestamp };
    default:
      return publicTool(item);
  }
  return typeof text === 'string' && text ? {
    id: item.id, kind: item.type, phase: item.phase, text: text.slice(0, 32_000), textLength: text.length, timestamp
  } : null;
}

export function loadedReplyItem(state, id) {
  for (const turn of latestTurns(state).toReversed()) {
    const item = turn.items?.find(entry => entry.id === id);
    if (item) return item;
  }
  return null;
}

export function pendingApprovals(state, canGrantPermissions = false) {
  return (state?.requests ?? []).flatMap(request => {
    const kind = Object.hasOwn(approvalMethods, request.method) ? approvalMethods[request.method] : null;
    if (!kind || (typeof request.id !== 'string' && typeof request.id !== 'number')) return [];
    const params = request.params ?? {};
    if (params.threadId && params.threadId !== state.id) return [];
    if (kind === 'permissions') {
      if (!canGrantPermissions || !params.permissions || typeof params.permissions !== 'object' || Array.isArray(params.permissions)) return [];
      return [{ id: request.id, kind, reason: params.reason ?? '', cwd: params.cwd ?? '',
        permissions: params.permissions, choices: ['accept', 'acceptForSession', 'decline'] }];
    }
    const choices = Array.isArray(params.availableDecisions) ? params.availableDecisions : ['accept', 'decline'];
    const policyChoices = canGrantPermissions ? Object.fromEntries(policyDecisions.flatMap(key => {
      const decision = choices.find(choice => choice && typeof choice === 'object' && Object.hasOwn(choice, key));
      return decision ? [[key, decision]] : [];
    })) : {};
    return [{
      id: request.id, kind, command: params.command ?? '', reason: params.reason ?? '',
      cwd: params.cwd ?? params.grantRoot ?? '',
      choices: choices.filter(choice => ['accept', 'acceptForSession', 'decline', 'cancel'].includes(choice)).concat(Object.keys(policyChoices)),
      ...(Object.keys(policyChoices).length ? { policyChoices } : {})
    }];
  });
}

export function threadSettings(state) {
  const current = state.latestThreadSettings;
  const mode = current?.collaborationMode?.mode ?? state.latestCollaborationMode?.mode;
  return {
    model: current?.model ?? state.latestModel,
    effort: current?.effort ?? state.latestReasoningEffort,
    serviceTier: current?.serviceTier || 'default',
    approvalPolicy: current?.approvalPolicy ?? state.currentPermissions?.approvalPolicy,
    permissionProfile: current?.activePermissionProfile?.id,
    sandboxMode: (current?.sandboxPolicy ?? state.currentPermissions?.sandboxPolicy)?.type,
    collaborationMode: ['plan', 'default'].includes(mode) ? mode : undefined
  };
}

export function questionGroups(state, canSubmitUserInput) {
  return pendingQuestions(state, latestTurns(state).slice(-8), canSubmitUserInput);
}

export function codexTurnFailure(turn) {
  if (!turn) return '';
  const last = turn.items?.at(-1);
  const finalError = last?.type === 'error' && !last.willRetry ? last.error ?? last : null;
  const error = turn.error ?? finalError;
  if (turn.status !== 'failed' && (!error || error.willRetry || turn.status === 'interrupted')) return '';
  return localizeTurnError(error).slice(0, 2000);
}

export function projectTurns(turns, userInput, firstIndex = 0) {
  const visibleTurns = [];
  const recentItems = turns.flatMap((turn, index) => {
    const id = turn.turnId ?? turn.id ?? turn.params?.clientUserMessageId ?? `turn-${firstIndex + index}`;
    const currentPlan = turn.items?.findLast(item => item.type === 'todo-list');
    const error = codexTurnFailure(turn);
    visibleTurns.push({ id, status: error ? 'failed' : turn.status, error });
    return (turn.items ?? []).filter(item => item.type !== 'todo-list' || item === currentPlan)
      .map(item => publicItem(item, turn, userInput)).filter(Boolean).map(item => ({ ...item, turnId: id }));
  });
  const items = [...new Map(recentItems.map(item => [`${item.turnId}:${item.id}`, item])).values()];
  return { items, turns: visibleTurns };
}

export function recordedTurnStatuses(turns, activity) {
  if (!activity?.turnId) return turns;
  return turns.map(turn => {
    if (turn.id !== activity.turnId || turn.status === 'failed') return turn;
    if (activity.error) return { ...turn, status: 'failed', error: activity.error };
    if (activity.running) return { ...turn, status: 'inProgress', interruptionConfirmed: false };
    if (activity.interrupted) return { ...turn, status: 'interrupted', interruptionConfirmed: true };
    return turn;
  });
}

export function mergeSavedTurns(saved, live) {
  if (!saved) return live;
  const turns = new Map(saved.turns.map(turn => [turn.id, turn]));
  if (live.turns.length && !live.turns.some(turn => turns.has(turn.id))) return live;
  for (const turn of live.turns) {
    const previous = turns.get(turn.id);
    if (previous?.status === 'failed' && turn.status !== 'failed') continue;
    turns.set(turn.id, { ...previous, ...turn });
  }
  const aliases = new Map([...saved.items, ...live.items].filter(item => item.kind === 'userMessage' && item.historyId)
    .map(item => [item.historyId, item.id]));
  const itemKey = item => item.kind === 'userMessage' ? `userMessage:${aliases.get(item.id) || item.id}` : `${item.turnId}:${item.kind}:${item.id}`;
  const items = new Map(saved.items.map(item => [itemKey(item), item]));
  for (const item of live.items) {
    const key = itemKey(item);
    if (item.kind === 'userMessage' && aliases.has(item.id) && items.has(key)) continue;
    items.set(key, item);
  }
  return { turns: [...turns.values()], items: [...items.values()] };
}

export function appendDesktopMessages(saved, live) {
  const feed = mergeDesktopMessages(saved, live);
  const failure = live?.turns?.findLast(turn => turn.status === 'failed');
  if (!failure || feed === live) return feed;
  // The desktop can receive an error before the turn is visible in the DOM
  // or the saved history. Keep the error attached to its own turn ID.
  const turns = [...feed.turns];
  const index = turns.findIndex(turn => turn.id === failure.id || turn.desktopTurnId === failure.id);
  if (index < 0) turns.push(failure);
  else turns[index] = { ...turns[index], status: 'failed', error: failure.error };
  return { ...feed, turns };
}

function mergeDesktopMessages(saved, live) {
  if (!live?.items?.length) return saved ?? live;
  if (!saved?.items.length) return live;
  const last = saved.turns.at(-1);
  const prompts = saved.items.filter(item => item.turnId === last.id && item.kind === 'userMessage');
  const prompt = prompts.at(-1);
  if (!prompt) return saved;
  const clean = comparablePrompt;
  const chips = item => (item.references ?? []).map(ref => `${ref.kind}:${clean(ref.label.replace(/^[@$]/, ''))}`).join('\0');
  function same(a, b) {
    if (a.kind !== b.kind) return false;
    if (a.id === b.id) return true;
    const text = clean(a.text);
    if (text) return a.kind === 'userMessage' ? matchesDesktopPrompt(b, a) : text === clean(b.text);
    const mentions = chips(a);
    return Boolean(mentions && !clean(b.text) && mentions === chips(b));
  }
  const exact = (item, input) => item.kind === 'userMessage' &&
    (item.id === input.id || input.historyId && item.id === input.historyId);
  let anchor = live.items.findLastIndex(item => exact(item, prompt));
  // A local Codex turn can assign new IDs to every follow-up. Match from
  // the first known prompt in order, so a second identical send stays visible.
  if (anchor < 0 && prompts.length > 1) {
    let cursor = live.items.findIndex(item => exact(item, prompts[0]));
    for (let i = 1; cursor >= 0 && i < prompts.length; i++) {
      cursor = live.items.findIndex((item, j) => j > cursor && (exact(item, prompts[i]) || same(item, prompts[i])));
    }
    anchor = cursor;
  }
  if (anchor < 0) anchor = live.items.findLastIndex(item => same(item, prompt));
  // A virtualized desktop window may be scrolled to any point in the history.
  if (anchor < 0) return saved;
  const turns = [...saved.turns];
  const items = [...saved.items];
  const userIds = new Set(items.filter(item => item.kind === 'userMessage').flatMap(item => [item.id, item.historyId]).filter(Boolean));
  const echo = live.items[anchor];
  if (echo.desktopTurnId && echo.id && !userIds.has(echo.id)) {
    // Expose the actual desktop history ID to clients that already displayed
    // it. Keep the original App Server ID as an additional alias.
    items[items.indexOf(prompt)] = { ...prompt, nativeHistoryId: prompt.historyId, historyId: echo.id };
    userIds.add(echo.id);
  }
  const savedReplies = items.filter(item => item.turnId === last.id && item.kind === 'agentMessage');
  const generated = items.some(item => item.turnId === last.id && item.generatedImage);
  let current = last.id;
  for (const item of live.items.slice(anchor + 1)) {
    if (item.kind === 'userMessage') {
      if (userIds.has(item.id)) continue;
      userIds.add(item.id);
      current = 'desktop:' + item.id;
      turns.push({ id: current, desktopTurnId: item.desktopTurnId, status: live.active ? 'inProgress' : 'completed' });
    } else if (current === last.id && !item.text && /<img\b/i.test(item.html || '')) {
      // A text prefix check always matches an empty image-only reply.
      const sources = [...item.html.matchAll(/<img\b[^>]*?\bsrc="([^"]+)"/gi)].map(match => match[1]);
      if (sources.length && sources.every(src => (generated && /^(?:blob:|data:image\/)/i.test(src)) ||
        savedReplies.some(reply => reply.id === item.id || reply.text.includes(src)))) continue;
    } else if (current === last.id && (savedReplies.some(reply => same(reply, item) ||
      clean(reply.text).startsWith(clean(item.text))) ||
      (savedReplies.some(reply => reply.phase !== 'commentary') && last.status !== 'inProgress' && !live.active))) continue;
    items.push({ ...item, turnId: current });
  }
  return { ...saved, turns, items };
}

export function transcript(state, userInput, canSubmitUserInput = true, canGrantPermissions = false) {
  const turns = latestTurns(state);
  const recentTurns = turns.slice(-8);
  const messages = projectTurns(recentTurns, userInput, turns.length - recentTurns.length);
  const lastTurn = turns.at(-1);
  const approvals = pendingApprovals(state, canGrantPermissions);
  const questions = pendingQuestions(state, recentTurns, canSubmitUserInput);
  const usage = state.latestTokenUsageInfo;
  const plan = lastTurn?.items?.findLast(item => item.type === 'todo-list');
  return {
    title: state.title,
    ...threadSettings(state),
    goal: state.goal,
    tokenUsage: usage?.last && usage.modelContextWindow ? {
      used: usage.last.totalTokens, limit: usage.modelContextWindow
    } : null,
    progress: planSteps(plan?.plan),
    commands: commandTasks(turns),
    turnId: lastTurn?.turnId ?? lastTurn?.id ?? null,
    active: threadRunning(state),
    ...messages,
    approvals, questions,
    otherRequests: Math.max(0, (state.requests?.length ?? 0) - approvals.length - questions.filter(q => q.requestId !== undefined).length)
  };
}
