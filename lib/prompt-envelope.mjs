import { isAbsolute } from 'node:path';
import { readDocumentInput } from './attachments.mjs';

const REFERENCE_HEADING = '# References mentioned by the user:';
const IDE_CONTEXT_HEADING = /^#\s*Context from my IDE setup:\s*$/i;
const IDE_REQUEST_HEADING = /^##\s*My request(?: for [^\n:]+)?:\s*$/i;
const AGENTS_MD_HEADING = /^#\s*AGENTS\.md instructions\b[^\n]*$/i;

const KNOWN_CONTEXT_TAGS = new Map([
  ['environment_context', { kind: 'env', title: '运行环境上下文' }],
  ['codex_internal_context', { kind: 'system', title: 'Codex 内部上下文' }],
  ['external_codex_apps_open_page', { kind: 'ide', title: '当前打开页面上下文' }],
  ['git-context', { kind: 'git', title: 'Git 仓库上下文' }],
  ['ide_opened_file', { kind: 'ide', title: 'IDE 打开文件' }],
  ['ide_selection', { kind: 'ide', title: 'IDE 选中代码' }],
  ['local-command-stdout', { kind: 'command', title: '本地命令输出' }],
  ['turn_aborted', { kind: 'system', title: '任务已中止' }],
  ['instructions', { kind: 'instructions', title: '工作区规则指令' }],
  ['context_summary', { kind: 'summary', title: '历史上下文摘要' }],
  ['user_settings_change', { kind: 'settings', title: '设置变更' }],
  ['system_message', { kind: 'system', title: '系统消息' }],
  ['ephemeral_message', { kind: 'system', title: '系统临时提示' }],
  ['system', { kind: 'system', title: '系统提示' }]
]);

const SILENT_DROP_TAGS = new Set([
  'additional_metadata',
  'system-reminder',
  'task-notification',
  'skill-loaded'
]);

const STANDARD_MARKUP_TAGS = new Set([
  'a', 'abbr', 'article', 'aside', 'audio', 'b', 'blockquote', 'body', 'br', 'button',
  'canvas', 'caption', 'code', 'col', 'colgroup', 'data', 'datalist', 'dd', 'del', 'details',
  'dfn', 'dialog', 'div', 'dl', 'dt', 'em', 'fieldset', 'figcaption', 'figure', 'footer',
  'form', 'g', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hr', 'html', 'i',
  'iframe', 'img', 'input', 'ins', 'kbd', 'label', 'legend', 'li', 'link', 'main', 'map',
  'mark', 'menu', 'meta', 'meter', 'nav', 'noscript', 'object', 'ol', 'optgroup', 'option',
  'output', 'p', 'path', 'picture', 'polygon', 'pre', 'progress', 'q', 'rect', 'rp', 'rt',
  'ruby', 's', 'samp', 'script', 'section', 'select', 'slot', 'small', 'source', 'span',
  'strong', 'style', 'sub', 'summary', 'sup', 'svg', 'table', 'tbody', 'td', 'template',
  'textarea', 'tfoot', 'th', 'thead', 'time', 'title', 'tr', 'track', 'u', 'ul', 'var', 'video'
]);

function isLikelyAbsolutePath(value) {
  return typeof value === 'string' && (isAbsolute(value) || /^(?:[a-z]:[\\/]|\/)/i.test(value));
}

function formatWallTime(secondsRaw) {
  const sec = Number(secondsRaw);
  if (!Number.isFinite(sec) || sec < 0) return '';
  if (sec < 60) return `${sec < 10 ? sec.toFixed(1) : Math.round(sec)} 秒`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem ? `${mins} 分 ${rem} 秒` : `${mins} 分钟`;
}

function parseXmlAttributes(attrText = '') {
  const attrs = {};
  for (const match of String(attrText).matchAll(/([a-zA-Z0-9_:-]+)\s*=\s*"([^"]*)"/g)) {
    attrs[match[1]] = match[2];
  }
  return attrs;
}

export function parseTaskNotificationBlock(block, origin = null) {
  const match = /<notification\b([^>]*)>([\s\S]*?)<\/notification>/i.exec(String(block || ''));
  if (!match) return null;
  const attrs = parseXmlAttributes(match[1]);
  const inner = match[2]
    .replace(/<output-file\b[^>]*>[\s\S]*?<\/output-file>/gi, '')
    .replace(/<output-file\b[^>]*\/>/gi, '');
  const lines = inner.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  let title = '';
  let wallTime = '';
  const bodyLines = [];
  for (const line of lines) {
    if (/^Title\s*:/i.test(line)) {
      title = line.replace(/^Title\s*:\s*/i, '').trim();
    } else if (/^Severity\s*:/i.test(line)) {
      continue;
    } else if (/^Wall\s*time\s*:/i.test(line)) {
      const m = /([\d.]+)\s*s(?:ec(?:ond)?s?)?/i.exec(line);
      if (m) wallTime = formatWallTime(m[1]);
    } else if (/^Read the output file to retrieve the result\s*:/i.test(line)) {
      continue;
    } else {
      bodyLines.push(line);
    }
  }

  const rawType = String(attrs.type || origin?.status || '').toLowerCase();
  const lowerTitle = title.toLowerCase();
  let status = '';
  let prefix = '后台通知';
  if (rawType.includes('completed') || lowerTitle.includes('completed')) {
    status = 'completed';
    prefix = '后台任务已完成';
  } else if (rawType.includes('timed_out') || rawType.includes('timeout') || lowerTitle.includes('timed_out') || lowerTitle.includes('timed out')) {
    status = 'timedOut';
    prefix = '后台任务超时';
  } else if (rawType.includes('killed') || rawType.includes('cancelled') || rawType.includes('stopped') || lowerTitle.includes('killed')) {
    status = 'interrupted';
    prefix = '后台任务已停止';
  } else if (rawType.includes('lost') || lowerTitle.includes('lost')) {
    status = 'interrupted';
    prefix = '后台任务已断开';
  } else if (rawType.includes('failed') || rawType.includes('error') || lowerTitle.includes('failed')) {
    status = 'failed';
    prefix = '后台任务失败';
  }

  let summary = bodyLines.join(' · ').trim();
  summary = summary
    .replace(/\s+(?:completed|failed|timed out|was stopped by user|was stopped|was lost)\.?$/i, '')
    .replace(/\s+was stopped\.\s*Reason\s*:\s*/i, '（原因：')
    .trim();
  if (summary.includes('（原因：') && !summary.endsWith('）')) summary += '）';
  if (!summary && title && !/^Background process\b/i.test(title)) summary = title;

  const parts = [prefix];
  if (summary) parts.push(summary.slice(0, 160));
  let text = parts.join(' · ');
  if (wallTime) text += `（${wallTime}）`;
  return { status, text, notificationId: attrs.id || origin?.notificationId || '' };
}

function parseAnswerTag(rawJson) {
  try {
    const parsed = JSON.parse(String(rawJson || '').trim());
    const map = parsed?.answers && typeof parsed.answers === 'object' ? parsed.answers
      : (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null);
    if (!map) return null;
    const replies = [];
    for (const [question, rawAnswer] of Object.entries(map)) {
      const q = String(question || '').trim();
      if (!q) continue;
      const answer = Array.isArray(rawAnswer)
        ? rawAnswer.map(v => String(v ?? '').trim()).filter(Boolean).join('、')
        : String(rawAnswer ?? '').trim();
      if (answer) replies.push({ question: q, answer });
    }
    return replies.length ? replies : null;
  } catch {
    return null;
  }
}

function isProtocolTagName(tagName) {
  const lower = tagName.toLowerCase();
  if (STANDARD_MARKUP_TAGS.has(lower)) return false;
  if (KNOWN_CONTEXT_TAGS.has(lower) || SILENT_DROP_TAGS.has(lower)) return true;
  // Protocol/envelope tags use snake_case, kebab-case, or ALL_CAPS (e.g. CONTEXT_SUMMARY, ide_selection, custom-meta)
  return /^[A-Z][A-Z0-9_]{2,}$/.test(tagName) || /[_-]/.test(tagName);
}

function summarizeBlockContent(content, maxLen = 72) {
  const firstLine = String(content || '')
    .replace(/<[^>]+>/g, ' ')
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(Boolean) || '';
  return firstLine.length > maxLen ? firstLine.slice(0, maxLen) + '…' : firstLine;
}

function transformOutsideCodeFences(input, transformer) {
  const parts = String(input || '').split(/(```[\s\S]*?```)/g);
  return parts.map((part, idx) => (idx % 2 === 1 ? part : transformer(part))).join('');
}

function extractLeadingReferences(text) {
  const lines = text.split('\n');
  if (lines[0]?.trim() !== REFERENCE_HEADING) return { text, references: [] };
  const references = [];
  let idx = 1;
  while (idx < lines.length && lines[idx].trim().startsWith('- ')) {
    const rawLine = lines[idx].trim().slice(2).trim();
    const label = rawLine.replace(/\s+\([^)]+\)$/, '').trim() || rawLine;
    if (label) references.push({ label });
    idx++;
  }
  while (idx < lines.length && !lines[idx].trim()) idx++;
  return { text: lines.slice(idx).join('\n').trim(), references };
}

function extractIdeContextEnvelope(text) {
  const lines = text.split('\n');
  if (!IDE_CONTEXT_HEADING.test(lines[0]?.trim() || '')) return null;
  const reqIdx = lines.findIndex((line, i) => i > 0 && IDE_REQUEST_HEADING.test(line.trim()));
  if (reqIdx < 1) return null;
  const ideBody = lines.slice(1, reqIdx).join('\n').trim();
  const rest = lines.slice(reqIdx + 1).join('\n').trim();
  return {
    text: rest,
    block: ideBody ? {
      kind: 'ide',
      title: 'IDE 上下文',
      summary: summarizeBlockContent(ideBody),
      content: ideBody.slice(0, 6000)
    } : null
  };
}

function extractAgentsMdEnvelope(text) {
  const lines = text.split('\n');
  if (!AGENTS_MD_HEADING.test(lines[0]?.trim() || '')) return null;
  const instMatch = /^#\s*AGENTS\.md instructions[^\n]*\n\s*<INSTRUCTIONS>([\s\S]*?)<\/INSTRUCTIONS>\s*/i.exec(text);
  if (!instMatch) return null;
  const heading = lines[0].replace(/^#\s*/, '').trim();
  const content = instMatch[1].trim();
  const rest = text.slice(instMatch[0].length).trim();
  return {
    text: rest,
    block: {
      kind: 'instructions',
      title: heading.slice(0, 64) || '工作区规则（AGENTS.md）',
      summary: summarizeBlockContent(content),
      content: content.slice(0, 6000)
    }
  };
}

function extractDocumentEnvelope(text) {
  const docInput = readDocumentInput(text);
  if (!docInput) return null;
  const attachments = [];
  const valid = docInput.files.length > 0 && docInput.files.every((line, index) => {
    if (line === 'Image attachment: true') return /^## .+?: .+$/.test(docInput.files[index - 1] ?? '');
    const match = /^## (.+?): (.+)$/.exec(line);
    if (!match || !isLikelyAbsolutePath(match[2])) return false;
    if (docInput.files[index + 1] === 'Image attachment: true') return true;
    attachments.push({ name: match[1].trim(), kind: 'document' });
    return true;
  });
  if (!valid) return null;
  return {
    text: docInput.text.trim(),
    attachments,
    rawDocumentEnvelope: text
  };
}

/**
 * Unified special-text / protocol-envelope parser across Codex, Antigravity, and Kimi Code.
 * Unwraps attachments, references, interactive Q&A answers, task notifications,
 * Antigravity <USER_REQUEST>, IDE context, AGENTS.md, and known/unknown protocol XML blocks
 * into structured fields + collapsible `contextBlocks` without losing information.
 */
export function parsePromptEnvelopes(rawText, { origin = null, unwrapGenericXml = true } = {}) {
  let working = String(rawText || '').replace(/\r\n?/g, '\n').trim();
  const attachments = [];
  const references = [];
  const questionReplies = [];
  const notifications = [];
  const contextBlocks = [];
  let rawDocumentEnvelope = '';

  if (!working) {
    return { text: '', attachments, references, questionReplies, notifications, contextBlocks, rawDocumentEnvelope };
  }

  // 1. Antigravity outer <USER_REQUEST> + sibling metadata tags
  const userReqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(working);
  if (userReqMatch) {
    const outside = (working.slice(0, userReqMatch.index) + '\n' + working.slice(userReqMatch.index + userReqMatch[0].length)).trim();
    const inner = userReqMatch[1].trim();
    // Parse sibling metadata tags outside <USER_REQUEST> (e.g., <USER_SETTINGS_CHANGE>, <CONTEXT_SUMMARY>, <SYSTEM_MESSAGE>)
    if (outside) {
      transformOutsideCodeFences(outside, seg => {
        seg.replace(/<([a-zA-Z][a-zA-Z0-9_-]{2,40})(?:\s[^<>]{0,160})?>([\s\S]*?)<\/\1>/g, (full, tag, body) => {
          const lower = tag.toLowerCase();
          if (SILENT_DROP_TAGS.has(lower)) return '';
          const meta = KNOWN_CONTEXT_TAGS.get(lower);
          const trimmedBody = body.trim();
          if (meta && trimmedBody) {
            contextBlocks.push({
              kind: meta.kind,
              title: meta.title,
              summary: summarizeBlockContent(trimmedBody),
              content: trimmedBody.slice(0, 6000)
            });
          }
          return '';
        });
        return seg;
      });
    }
    if (inner) {
      working = inner;
    } else if (/The user has approved this document/i.test(outside)) {
      working = '已批准方案并开始执行';
    } else {
      working = '';
    }
  }

  // 2. Slash command wrapper (<command-name> / <command-args>)
  const cmdNameMatch = /<command-name>\s*\/?([^<\n]+?)\s*<\/command-name>/i.exec(working);
  if (cmdNameMatch) {
    const cmdArgs = /<command-args>\s*([\s\S]*?)\s*<\/command-args>/i.exec(working)?.[1]?.trim() || '';
    const stripped = working
      .replace(/<command-name>[\s\S]*?<\/command-name>/gi, '')
      .replace(/<command-message>[\s\S]*?<\/command-message>/gi, '')
      .replace(/<command-args>[\s\S]*?<\/command-args>/gi, '')
      .trim();
    working = [`/${cmdNameMatch[1].trim()}${cmdArgs ? ' ' + cmdArgs : ''}`, stripped].filter(Boolean).join('\n').trim();
  }

  // 2b. Extract leading AGENTS.md + <INSTRUCTIONS> envelope before generic XML tag stripping
  const leadingAgents = extractAgentsMdEnvelope(working);
  if (leadingAgents) {
    if (leadingAgents.block) contextBlocks.push(leadingAgents.block);
    working = leadingAgents.text;
  }

  // 3. Extract XML protocol blocks outside fenced code blocks
  working = transformOutsideCodeFences(working, segment => {
    let out = segment;

    // 3a. Background task notifications
    out = out.replace(/<notification\b[^>]*>[\s\S]*?<\/notification>/gi, match => {
      const parsed = parseTaskNotificationBlock(match, origin);
      if (parsed) notifications.push(parsed);
      return '';
    });

    // 3b. Interactive question <answer>{"answers":{...}}</answer>
    out = out.replace(/<answer>\s*([\s\S]*?)\s*<\/answer>/gi, (match, inner) => {
      const replies = parseAnswerTag(inner);
      if (replies) {
        questionReplies.push(...replies);
        return '';
      }
      return match;
    });

    // 3c. Self-closing known noise tags (e.g. <git-context/>)
    out = out.replace(/<(?:git-context|system-reminder|task-notification|skill-loaded)\b[^>]*\/>/gi, '');

    // 3d. Known and generic protocol paired XML blocks at block level
    out = out.replace(/(?:^|\n)[ \t]*<([a-zA-Z][a-zA-Z0-9_-]{2,40})(?:\s[^<>]{0,160})?>([\s\S]*?)<\/\1>[ \t]*(?=\n|$)/g, (full, tag, body) => {
      const lower = tag.toLowerCase();
      if (lower === 'realtime_delegation') return full; // Handled natively by voice handoff renderer
      if (SILENT_DROP_TAGS.has(lower)) return '\n';
      const known = KNOWN_CONTEXT_TAGS.get(lower);
      const cleanBody = body.trim();
      if (known) {
        if (cleanBody) {
          contextBlocks.push({
            kind: known.kind,
            title: known.title,
            summary: summarizeBlockContent(cleanBody),
            content: cleanBody.slice(0, 6000)
          });
        }
        return '\n';
      }
      if (unwrapGenericXml && isProtocolTagName(tag) && cleanBody) {
        contextBlocks.push({
          kind: 'envelope',
          title: `附加信息 · ${tag}`,
          summary: summarizeBlockContent(cleanBody),
          content: cleanBody.slice(0, 6000)
        });
        return '\n';
      }
      return full;
    });

    return out;
  }).replace(/\n{3,}/g, '\n\n').trim();

  // 4. Iteratively unwrap leading Markdown envelopes in any order:
  //    AGENTS.md instructions / References / IDE context / Files mentioned by the user
  for (let pass = 0; pass < 4 && working; pass++) {
    let changed = false;

    const agents = extractAgentsMdEnvelope(working);
    if (agents) {
      if (agents.block) contextBlocks.push(agents.block);
      working = agents.text;
      changed = true;
      continue;
    }

    const refs = extractLeadingReferences(working);
    if (refs.references.length) {
      references.push(...refs.references);
      working = refs.text;
      changed = true;
      continue;
    }

    const ide = extractIdeContextEnvelope(working);
    if (ide) {
      if (ide.block) contextBlocks.push(ide.block);
      working = ide.text;
      changed = true;
      continue;
    }

    const doc = extractDocumentEnvelope(working);
    if (doc) {
      attachments.push(...doc.attachments);
      if (!rawDocumentEnvelope) rawDocumentEnvelope = doc.rawDocumentEnvelope;
      working = doc.text;
      changed = true;
      continue;
    }

    if (!changed) break;
  }

  return {
    text: working.trim(),
    attachments,
    references,
    questionReplies,
    notifications,
    contextBlocks,
    rawDocumentEnvelope
  };
}

/**
 * Produces a concise single-line summary for sidebar titles / previews,
 * stripping envelopes (even when truncated at ~80 chars by a CLI).
 */
export function summarizePromptText(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.replace(/\r\n?/g, '\n').trim();
  if (!trimmed) return '';
  const parsed = parsePromptEnvelopes(trimmed);
  const candidate = parsed.text.replace(/\s+/g, ' ').trim();
  if (candidate &&
      !/^# (?:Files|References|Context from my IDE|AGENTS\.md)\b/i.test(candidate) &&
      !/^<(?:USER_REQUEST|ADDITIONAL_METADATA|CONTEXT_SUMMARY|environment_context|codex_internal_context|git-context|notification|system)\b/i.test(candidate)) {
    return candidate;
  }
  if (parsed.questionReplies.length) {
    return parsed.questionReplies.map(r => `${r.question}：${r.answer}`).join(' · ').slice(0, 160);
  }
  if (parsed.attachments.length) {
    return parsed.attachments.map(a => a.name).join('、');
  }
  if (parsed.notifications.length) {
    return parsed.notifications[0].text;
  }
  // Truncated envelope fallback (e.g. state.json title cut at 80 chars mid-envelope)
  if (/^# (?:Files|References|Context from my IDE|AGENTS\.md)\b/i.test(trimmed) ||
      /^# (?:Files|References|Context from my IDE|AGENTS\.md)\b/i.test(parsed.text)) {
    const names = [...trimmed.matchAll(/^## (.+?):/gm)].map(m => m[1].trim()).filter(Boolean);
    return names.length ? names.join('、') : '';
  }
  if (/^<(?:USER_REQUEST|ADDITIONAL_METADATA|CONTEXT_SUMMARY|environment_context|codex_internal_context|git-context|notification|system)\b/i.test(trimmed)) {
    return '';
  }
  if (parsed.contextBlocks.length) {
    return parsed.contextBlocks[0].title;
  }
  return trimmed.replace(/\s+/g, ' ').trim();
}
