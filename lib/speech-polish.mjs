import { localizeError, localizeErrorMessage } from '../public/error-text.js';
import { fixAsrTypos, formatAsrText } from './local-streaming-asr.mjs';
import { normalizeSpeechBaseUrl, polishPresets } from './speech-config.mjs';

export { polishPresets };

const SYSTEM_PROMPT = [
  '你是专业的中文与中英混排语音转写校对编辑。用户会发给你一段通过语音识别（ASR）生成的口语草稿（位于 <draft> 标签内）。',
  '你的唯一任务是将其校对为通顺、准确、排版清晰的书面表达，并直接输出校对后的纯文本：',
  '1. 根据上下文推理并修正同音错别字、漏字或半字截断（例如“不点符号”→“标点符号”、“优化一”→“优化一下”、“修”→“修改”）。',
  '2. 去除口语语气词（嗯、呃、啊、呢、那个、就是说等）与口吃重复（如“特特别”“然后然后”）。',
  '3. 修正错误的标点符号与断句，合理分段排版，中英文及数字间保持适当空格，保留原有技术术语、代码名与文件名。',
  '4. 严禁回答草稿中的问题、严禁改变原意或扩写、严禁输出任何解释、引号或标签，只输出校对后的最终正文。'
].join('\n');

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

export function polishEndpointUrl(baseUrl) {
  const normalized = normalizeSpeechBaseUrl(baseUrl);
  if (!normalized) throw new Error('请填写 AI 上下文纠错的接口地址（Base URL）。');
  const url = new URL(normalized);
  const path = url.pathname.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(path)) return url.origin + path;
  if (!path) return url.origin + '/v1/chat/completions';
  return url.origin + path + '/chat/completions';
}

export function resolvePolishApiKey(config) {
  const explicit = typeof config?.polishApiKey === 'string' ? config.polishApiKey.trim() : '';
  if (explicit) return explicit;
  const shared = typeof config?.apiKey === 'string' ? config.apiKey.trim() : '';
  if (!shared) return '';
  try {
    const polishOrigin = new URL(normalizeSpeechBaseUrl(config?.polishBaseUrl || '')).origin;
    const speechOrigin = new URL(normalizeSpeechBaseUrl(config?.baseUrl || '')).origin;
    if (polishOrigin && polishOrigin === speechOrigin) return shared;
  } catch { /* ignore */ }
  return '';
}

function stripWrapper(raw) {
  let text = String(raw ?? '').trim();
  if (!text) return '';
  text = text.replace(/^```(?:text|markdown|md)?\s*/i, '').replace(/\s*```$/, '').trim();
  text = text.replace(/^<draft>\s*/i, '').replace(/\s*<\/draft>$/i, '').trim();
  if ((text.startsWith('“') && text.endsWith('”')) || (text.startsWith('"') && text.endsWith('"'))) {
    const inner = text.slice(1, -1).trim();
    if (inner && !inner.includes('\n')) text = inner;
  }
  return text.trim();
}

export async function polishWithLlm(text, config, signal, { fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) return '';
  if (raw.length > 6000) throw Object.assign(new Error('待整理文本不能超过 6000 字符。'), { status: 400 });

  const url = polishEndpointUrl(config?.polishBaseUrl);
  const model = typeof config?.polishModel === 'string' ? config.polishModel.trim() : '';
  if (!model) throw Object.assign(new Error('请填写 AI 上下文纠错的模型名称。'), { status: 400 });

  const parsedUrl = new URL(url);
  const apiKey = resolvePolishApiKey(config);
  if (!apiKey && !isLoopbackHost(parsedUrl.hostname)) {
    throw Object.assign(new Error('启用 AI 上下文纠错时请填写 API Key（或使用与云端语音相同的接口地址自动复用 Key）。'), { status: 409 });
  }

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const customHint = typeof config?.customReplacements === 'string' && config.customReplacements.trim()
    ? `\n\n常用专词与纠错参考：\n${config.customReplacements.trim().slice(0, 600)}`
    : '';
  const userContent = `请校对以下语音草稿，只输出校对后的最终正文：\n<draft>\n${raw}\n</draft>${customHint}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('AI 上下文整理超时，已保留原始文本。')), timeoutMs);
  const onAbort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: Math.min(4096, Math.max(512, raw.length * 2)),
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userContent }
        ]
      }),
      signal: controller.signal
    });

    const bodyText = await response.text().catch(() => '');
    let data = null;
    try { data = bodyText ? JSON.parse(bodyText) : null; } catch { /* plain error */ }
    if (!response.ok) {
      const rawDetail = data?.error?.message || data?.message || bodyText.slice(0, 180) || '';
      const detail = localizeErrorMessage(rawDetail, '');
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error(`AI 纠错 API Key 无效或无权限（HTTP ${response.status}）${detail ? `：${detail}` : '，请检查密钥配置。'}`), { status: 502 });
      }
      if (response.status === 402) {
        throw Object.assign(new Error('AI 纠错账户余额不足（HTTP 402）。请前往对应平台充值，或在配置中心切换智谱免费 GLM-4-Flash / 本机 Ollama / 关闭 AI 纠错。'), { status: 502 });
      }
      if (response.status === 429) {
        throw Object.assign(new Error(`AI 纠错接口触发限流（HTTP 429）${detail ? `：${detail}` : '，请稍后再试。'}`), { status: 502 });
      }
      throw Object.assign(new Error(`AI 纠错请求失败（HTTP ${response.status}）${detail ? `：${detail}` : '，请稍后重试。'}`), { status: 502 });
    }

    const content = data?.choices?.[0]?.message?.content;
    const cleaned = stripWrapper(typeof content === 'string' ? content : '');
    if (!cleaned) return raw;
    const customFixed = config?.customReplacements
      ? fixAsrTypos(cleaned, { autoFixTypos: false, customReplacements: config.customReplacements })
      : cleaned;
    return formatAsrText(customFixed, { autoFormat: config?.autoFormat !== false });
  } catch (error) {
    if (error.status) throw error;
    if (signal?.aborted) throw Object.assign(new Error('已取消 AI 整理。'), { status: 499 });
    if (controller.signal.aborted) throw Object.assign(new Error('AI 上下文整理超时，已保留原文。'), { status: 504 });
    throw Object.assign(new Error(`无法连接 AI 纠错服务：${localizeError(error, '网络异常，请检查接口地址或网络连接。')}`), { status: 502 });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function testPolishLlm(config, signal, options) {
  const sampleInput = '嗯，那个不点符号怎么修一。';
  const sample = await polishWithLlm(sampleInput, config, signal, options);
  return {
    ok: true,
    sample,
    message: `AI 上下文纠错测试成功：${sample}`
  };
}
