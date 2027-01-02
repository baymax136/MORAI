import { localizeError, localizeErrorMessage } from '../public/error-text.js';
import { checkTranscriptRevision, polishTranscript } from '../public/speech-format.js';
import { consistentIntent, contextualDraft } from '../public/speech-intent.js';
import { isLocalPolish, normalizeSpeechBaseUrl, polishPresets } from './speech-config.mjs';

export { polishPresets };

const SYSTEM_PROMPT = [
  '你是专业的中文与中英混排语音转写校对编辑。用户会发给你一段通过语音识别（ASR）生成的口语草稿（位于 <draft> 标签内）。',
  '你的唯一任务是将其校对为通顺、准确、排版清晰的书面表达，并直接输出校对后的纯文本：',
  '1. 结合附近的技术语境校正英文近音、同音字、的地得和明显漏字。保留真实英语表达、命令、路径和标识符。',
  '2. 清理口吃、语气词和说到一半又改口的残句。保留有完整含义的并列项、自然叠词和强调。',
  '3. 保留原有段落、数字、单位、否定对象、时间条件和操作顺序。不得猜测缺失的单位、条件或动作。不确定时保留原话。',
  '结合前后两句判断同音短语、断句和口误。保留不同对象的相同动作、起点与终点、测试与生产环境的区别。禁止根据常识补全人名、服务器名或缺失参数。',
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

  if (config?.localOnly && !isLocalPolish(config)) {
    throw Object.assign(new Error('纯本地模式只可使用本机纠错服务。'), { status: 409 });
  }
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
      redirect: 'error',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: Math.min(4096, Math.max(512, raw.length * 2)),
        messages: [
          { role: 'system', content: config?.autoFormat === false ? SYSTEM_PROMPT :
            SYSTEM_PROMPT + '\n换话题、分点叙述或连续多句形成一个完整意思时换行。短句不必单独成段。' },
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

    const choice = data?.choices?.[0];
    if (choice?.message?.refusal || (choice?.finish_reason && choice.finish_reason !== 'stop')) return raw;
    const content = choice?.message?.content;
    const cleaned = stripWrapper(typeof content === 'string' ? content.replace(/<think>[\s\S]*?<\/think>/gi, '') : '');
    const checked = checkTranscriptRevision(raw, cleaned, config);
    if (!checked || !consistentIntent(raw,checked)) return raw;
    const format = {
      autoClean: config.autoCleanSpeech !== false, autoFixTypos: config.autoFixTypos !== false,
      normalizeNumbers: config.normalizeNumbers !== false, autoPunctuation: config.autoPunctuation !== false,
      autoFormat: config.autoFormat !== false, customReplacements: config.customReplacements
    };
    const result = polishTranscript(contextualDraft(checked,format),format);
    if (!consistentIntent(raw,result)) return checked;
    return checkTranscriptRevision(raw, result, config) || checked;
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
