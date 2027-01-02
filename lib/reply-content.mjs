import { stripVTControlCharacters } from 'node:util';
import { imageFormat } from '../public/attachment-types.js';

const toolKinds = new Set(['mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall', 'subAgentActivity',
  'webSearch', 'imageView', 'imageGeneration', 'sleep']);
const mimeTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'audio/wav',
  'audio/mpeg', 'audio/mp4', 'audio/ogg', 'video/mp4', 'video/webm']);
const agentActions = { spawnAgent: '启动子 Agent', sendInput: '向子 Agent 发送消息', resumeAgent: '恢复子 Agent',
  wait: '等待子 Agent', closeAgent: '关闭子 Agent' };

const text = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
function contentOf(item) {
  // Image generation can return the encoded file directly, without a tool content array.
  if (item.type === 'imageGeneration' && typeof item.result === 'string') {
    const data = item.result.replace(/^data:image\/[\w.+-]+;base64,/i, '');
    const format = imageFormat(Buffer.from(data.slice(0, 24), 'base64'));
    return format ? [{ data, mimeType: format.mime }] : [];
  }
  return item.result?.content ?? item.contentItems ?? [];
}

function mediaSource(block) {
  const url = block?.imageUrl ?? block?.audioUrl ?? block?.videoUrl;
  const match = typeof url === 'string' && /^data:([^;,]+);base64,/.exec(url);
  const mime = match ? match[1] : block?.mimeType;
  const data = match ? url.slice(match[0].length) : block?.data;
  if (!mimeTypes.has(mime) || typeof data !== 'string' || !data.length || data.length > 11_000_000) return null;
  return { mime, data };
}

export function toolMedia(item, index) {
  const source = mediaSource(contentOf(item)[index]);
  if (!source || !/^[A-Za-z0-9+/]+={0,2}$/.test(source.data)) return null;
  return { mime: source.mime, bytes: Buffer.from(source.data, 'base64') };
}

export function publicTool(item) {
  if (!toolKinds.has(item.type)) return null;
  const agents = Object.values(item.agentsStates ?? {}).slice(0, 24).map(agent => ({
    status: agent?.status, message: text(agent?.message, 400)
  }));
  const childActive = agents.some(agent => ['pendingInit', 'running'].includes(agent.status));
  const label = {
    collabAgentToolCall: agentActions[item.tool] || '子 Agent',
    subAgentActivity: text(item.agentPath, 160) || '子 Agent',
    webSearch: '网页搜索', imageView: '查看图片', imageGeneration: '生成图片', sleep: '等待'
  }[item.type] ?? (text(item.appContext?.actionName || item.tool, 160) || '工具');
  const content = contentOf(item);
  const media = content.slice(0, 24).flatMap((block, index) => {
    const source = mediaSource(block);
    return source ? [{ index, type: source.mime.split('/')[0] }] : [];
  });
  const error = text(item.error?.message, 300);
  const parts = content.filter(block => typeof block?.text === 'string');
  return {
    id: item.id, kind: 'tool', label, status: childActive ? 'inProgress' : item.status,
    summary: error || text(item.query || parts[0]?.text, 180),
    ...(error || parts.length || item.query ? { hasDetail: true } : {}),
    ...(item.server ? { source: text(item.server, 120) } : {}),
    ...(item.model || item.reasoningEffort ? { model: item.model, effort: item.reasoningEffort } : {}),
    ...(agents.length ? { agents, childActive } : {}),
    ...(item.type === 'imageGeneration' && item.status === 'completed' && media.some(file => file.type === 'image')
      ? { generatedImage: true } : {}),
    ...(media.length ? { media } : {})
  };
}

export function fileChanges(item) {
  return (item.changes ?? []).flatMap((change, index) => {
    if (typeof change.path !== 'string') return [];
    const diff = typeof change.diff === 'string' ? change.diff : '';
    return [{
      path: change.path, index, hasDiff: Boolean(diff),
      added: (diff.match(/^\+(?!\+\+ )/gm) ?? []).length,
      removed: (diff.match(/^-(?!-- )/gm) ?? []).length
    }];
  });
}

export function replyItemPage(item, file, offset) {
  let value;
  if (item.type === 'fileChange') {
    const change = item.changes?.[file];
    value = change && typeof change.diff === 'string' ? change.diff : undefined;
  } else if (item.type === 'commandExecution') {
    value = stripVTControlCharacters(typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '').replace(/\r\n?/g, '\n');
  } else if (['agentMessage', 'plan'].includes(item.type)) {
    value = item.text;
  } else if (toolKinds.has(item.type)) {
    value = [item.error?.message, item.query, ...contentOf(item).map(block => block?.text)]
      .filter(part => typeof part === 'string' && part).join('\n\n');
  }
  return textPage(value, offset);
}

export function textPage(value, offset = 0) {
  if (typeof value !== 'string') return null;
  let end = Math.min(value.length, offset + 24_000);
  if (end < value.length) {
    const line = value.lastIndexOf('\n', end - 1);
    if (line > offset + 12_000) end = line + 1;
    else if (/[\uD800-\uDBFF]/.test(value[end - 1])) end--;
  }
  return { text: value.slice(offset, end), next: end < value.length ? end : null };
}
