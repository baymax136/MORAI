import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { localizeError } from '../public/error-text.js';
import { downloadModelFile } from './model-download.mjs';

export const localStreamingModels = Object.freeze([
  {
    id: 'paraformer-zh-en',
    name: 'Paraformer 中英双语流式（推荐）',
    description: '阿里达摩院开源流式模型（int8 量化），中文口语与中英混说准确度高，低延迟逐字出字。',
    sizeLabel: '约 226 MB',
    type: 'paraformer',
    repo: 'csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en',
    files: [
      { name: 'encoder.int8.onnx', role: 'encoder', minBytes: 50_000_000 },
      { name: 'decoder.int8.onnx', role: 'decoder', minBytes: 20_000_000 },
      { name: 'tokens.txt', role: 'tokens', minBytes: 1_000 }
    ]
  },
  {
    id: 'zipformer-zh-en',
    name: 'Zipformer 中英双语流式（轻量）',
    description: 'Next-gen Kaldi Zipformer 流式模型（int8 量化），体积更小、CPU 占用更低。',
    sizeLabel: '约 190 MB',
    type: 'transducer',
    repo: 'csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20',
    files: [
      { name: 'encoder-epoch-99-avg-1.int8.onnx', role: 'encoder', minBytes: 50_000_000 },
      { name: 'decoder-epoch-99-avg-1.onnx', role: 'decoder', minBytes: 5_000_000 },
      { name: 'joiner-epoch-99-avg-1.int8.onnx', role: 'joiner', minBytes: 1_000_000 },
      { name: 'tokens.txt', role: 'tokens', minBytes: 1_000 }
    ]
  }
]);

export const localPunctuationModel = Object.freeze({
  id: 'punct-ct-transformer-zh-en',
  name: 'CT-Transformer 中英双语标点模型（推荐）',
  description: '达摩院开源神经网络标点恢复模型（int8 量化），自动补全中文/英文逗号、句号、问号与感叹号。',
  sizeLabel: '约 72 MB',
  repo: 'ranger810/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8',
  files: [
    { name: 'model.int8.onnx', role: 'ctTransformer', minBytes: 40_000_000 }
  ]
});

const mirrorBases = Object.freeze([
  { name: '国内镜像 (hf-mirror)', base: 'https://hf-mirror.com' },
  { name: 'HuggingFace 官方', base: 'https://huggingface.co' }
]);

const CJK = '\\u3400-\\u9fff\\uf900-\\ufaff';
const cjkSpaceCjk = new RegExp(`([${CJK}])\\s+([${CJK}])`, 'g');
const cjkSpacePunct = new RegExp(`([${CJK}])\\s+([，。！？、；：（）【】《》“”‘’])`, 'g');
const punctSpaceCjk = new RegExp(`([，。！？、；：（）【】《》“”‘’])\\s+([${CJK}])`, 'g');
const punctSpaceAny = /([，。！？、；：])\s+/g;
const spaceBeforeFullPunct = /\s+([，。！？、；：])/g;
const cjkBeforeAsciiPunct = new RegExp(`([${CJK}])\\s*([,?!;])`, 'g');
const asciiPunctBeforeCjk = new RegExp(`([,?!;])\\s*([${CJK}])`, 'g');
const cjkBeforeDotEndOrCjk = new RegExp(`([${CJK}])\\.(?=$|\\s|[${CJK}])`, 'g');
const cjkBeforeColonCjk = new RegExp(`([${CJK}])\\s*:(?=\\s*[${CJK}A-Za-z0-9])`, 'g');
const cjkToLatin = new RegExp(`([${CJK}])([A-Za-z0-9])`, 'g');
const latinToCjk = new RegExp(`([A-Za-z0-9])([${CJK}])`, 'g');
const cjkPresent = new RegExp(`[${CJK}]`);
const terminalPunct = /[。！？.!?…；;：:]$/;
const questionSuffix = new RegExp(`[${CJK}](?:吗|呢|嘛|么)$`);
const questionCue = /(?:什么|怎么|怎样|为什么|为何|能不能|能否|是不是|可不可以|可以吗|行不行|有没有|多少|哪里|哪儿|哪个|哪些|谁|是否|几[个天次点小时分钟位项条步])/;
const listBreakCue = /^(?:第[一二三四五六七八九十\d]+[、，,\s]?|首先[，,\s]?|其次[，,\s]?|再次[，,\s]?|最后[，,\s]?|另外[，,\s]?)/;

const PARAGRAPH_PAUSE_MS = 2600;
const PARTIAL_PUNCT_MIN_CHARS = 10;
const PARTIAL_PUNCT_THROTTLE_MS = 450;

// Common natural Chinese ABAB verb reduplications that must NOT be collapsed as stutters.
const naturalAbab = new Set([
  '讨论', '研究', '测试', '检查', '整理', '确认', '思考', '考虑', '沟通', '交流',
  '商量', '学习', '练习', '体验', '了解', '分析', '比较', '打扫', '收拾', '活动',
  '放松', '休息', '锻炼', '观察', '感受', '体会', '总结', '回顾', '梳理', '排查',
  '验证', '演示', '调试', '琢磨', '核对', '核实', '复习', '预习', '准备', '安排'
]);

// High-precision single characters that indicate spoken stutters when doubled (excludes natural AA like 看看/试试/想想/慢慢/等等/刚刚/常常/谢谢).
const stutterSingleChar = /([我你他她它这那的了是在就都也还把被让给和跟但要会能去来对从向为因所再又特然现没不只最更])\1+/g;
const stutterPrefixWord = /可(?=可以|可能|可是)|一(?=一下|一起|一般|一直|一定|一个|一些)/g;
const tripleSingleChar = new RegExp(`([${CJK}])\\1{2,}`, 'g');
const consecutivePhraseRepeat = new RegExp(`([${CJK}]{2,10})\\1+`, 'g');
const crossPunctPhraseRepeat = new RegExp(`([${CJK}A-Za-z0-9]{2,14})[，。、；\\s]+\\1`, 'g');

// Hesitation fillers & spoken pause particles (carefully avoids real compounds like 额度/余额/额外).
const leadingFillers = /^(?:(?:嗯+|呃+|唔+|啊+|哎+|哎呀|诶+|哦+|噢+)[，、。\s]*|(?:额+|那个|这个|就是说|怎么说呢|然后呢)[，、\s]+)+/;
const inlineHesitation = /(?<=[\u3400-\u9fff\uf900-\ufaff，。！？、；：\s])(?:嗯+|呃+|唔+)(?=[\u3400-\u9fff\uf900-\ufaff，。！？、；：\s]|$)/g;
const boundedFillers = /([，。！？、；：])(?:嗯+|呃+|额+|唔+|啊+|哎+|哎呀|诶+|哦+|噢+|那个|就是说|怎么说呢)(?=[，。！？、；：])/g;
const clausePauseParticle = new RegExp(`([${CJK}])(?:啊|呀|呐|嘛|呗|咯|咧|哦|噢|哈|呃|嗯)+(?=[，。；：、]|$)`, 'g');
const midClauseNeParticle = new RegExp(`([${CJK}])呢(?=[，、])`, 'g');
const trailingFillerAfterPunct = /[，、]\s*(?:嗯+|呃+|额+|唔+|啊+|哦+|噢+)[。]?$/;
const danglingPeriodBeforeContinue = new RegExp(`((?:一些|一个|一下|这个|那个|这种|那种|以及|或者|并且|而且|但是|因为|所以|如果|虽然|关于|通过|使用|进行|实现|帮我|需要|想要|可以|去掉|加上|修改|添加|删除))。(?=[${CJK}A-Za-z0-9])`, 'g');
const inlineListSectionBreak = /([。！？])\s*(?=(?:第[一二三四五六七八九十\d]+[、，,\s]|首先[，,\s]|其次[，,\s]|再次[，,\s]|最后[，,\s]|另外[，,\s]))/g;

// Known tech acronyms often split into single spaced letters by bilingual streaming ASR (e.g. "A P I" -> "API").
const spacedAcronyms = Object.freeze({
  api: 'API', cdp: 'CDP', mcp: 'MCP', exe: 'EXE', ui: 'UI', ux: 'UX', ai: 'AI',
  cpu: 'CPU', gpu: 'GPU', ram: 'RAM', fps: 'FPS', ip: 'IP', ws: 'WS', wss: 'WSS',
  http: 'HTTP', https: 'HTTPS', url: 'URL', uri: 'URI', ssh: 'SSH', sql: 'SQL',
  sdk: 'SDK', vpn: 'VPN', pdf: 'PDF', npm: 'NPM', css: 'CSS', html: 'HTML',
  json: 'JSON', yaml: 'YAML', xml: 'XML', js: 'JS', ts: 'TS', os: 'OS', id: 'ID',
  app: 'App', vs: 'VS', vscode: 'VS Code', ipv4: 'IPv4', ipv6: 'IPv6'
});
const spacedLetterRun = /\b(?:[A-Za-z]\s+){1,5}[A-Za-z0-9]\b/g;

// High-precision built-in Chinese homophone & developer phonetic typo corrections (zero false positives on normal prose).
const builtinTypoRules = Object.freeze([
  ['语音转血', '语音转写'], ['语音转斜', '语音转写'], ['语音专写', '语音转写'],
  ['标点符浩', '标点符号'], ['标点福号', '标点符号'], ['不点符号', '标点符号'], ['表点符号', '标点符号'], ['白点符号', '标点符号'],
  ['断据', '断句'],
  ['流逝语音', '流式语音'], ['留式语音', '流式语音'],
  ['按住说化', '按住说话'], ['自动排班', '自动排版'],
  ['语音借口', '语音接口'], ['云端借口', '云端接口'], ['服务端借口', '服务端接口'],
  ['电击说话', '点击说话'], ['电击按钮', '点击按钮'], ['电击开始', '点击开始'],
  ['电击发送', '点击发送'], ['电击设置', '点击设置'], ['点鸡', '点击'],
  ['输入法框', '输入框'], ['输人框', '输入框'], ['快捷健', '快捷键'],
  ['错别子', '错别字'], ['错别自', '错别字'], ['语气此', '语气词'], ['语气次', '语气词'],
  ['麦可风', '麦克风'], ['卖克风', '麦克风'], ['扣得克斯', 'Codex'], ['考德克斯', 'Codex'],
  ['科德克斯', 'Codex'], ['扣德克斯', 'Codex'], ['吉特哈布', 'GitHub'], ['给特哈布', 'GitHub'],
  ['盖特哈布', 'GitHub'], ['查特GPT', 'ChatGPT'], ['查特gpt', 'ChatGPT'], ['恰特GPT', 'ChatGPT'],
  ['维埃斯科德', 'VS Code'], ['诺德JS', 'Node.js'], ['诺德js', 'Node.js'],
  ['莫莱', 'MORAI'], ['摩莱', 'MORAI'], ['磨莱', 'MORAI'], ['默莱', 'MORAI'], ['墨莱', 'MORAI'], ['魔莱', 'MORAI'],
  ['派森', 'Python'], ['拍森', 'Python'],
  ['因该', '应该'], ['以经', '已经'], ['做为', '作为'], ['觉的', '觉得'],
  ['哪么', '那么'], ['什吗', '什么'], ['怎吗', '怎么'], ['地话', '的话'],
  ['在次', '再次'], ['从启', '重启'], ['安庄', '安装'], ['按装', '安装'],
  ['下栽', '下载'], ['下在', '下载'], ['上瓶', '上屏'], ['上平', '上屏'],
  ['托盼', '托盘'], ['按牛', '按钮'], ['暗钮', '按钮'], ['延持', '延迟'], ['沿迟', '延迟'],
  ['提是', '提示'], ['提式', '提示'], ['长暗', '长按'], ['常按', '长按'],
  ['步署', '部署'], ['部属', '部署'], ['带码', '代码'], ['代吗', '代码'],
  ['侧试', '测试'], ['策试', '测试'], ['文建', '文件'], ['配至', '配置'], ['赔置', '配置'],
  ['借面', '界面'], ['刷心', '刷新'], ['发颂', '发送'], ['取销', '取消'],
  ['保村', '保存'], ['删处', '删除'], ['山除', '删除'], ['修该', '修改'],
  ['工能', '功能'], ['摸型', '模型'], ['模形', '模型'], ['语因', '语音'],
  ['实别', '识别'], ['时别', '识别'], ['中问', '中文'], ['应文', '英文'],
  ['电闹', '电脑'], ['社置', '设置'], ['设至', '设置'], ['问提', '问题'],
  ['罗辑', '逻辑'], ['缓村', '缓存'], ['样是', '样式'], ['悬符', '悬浮']
]);

export function parseReplacementRules(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const rules = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    const match = trimmed.match(/^(.+?)(?:\s*(?:->|=>|=|：)\s*)(.+)$/);
    if (!match) continue;
    const from = match[1].trim();
    const to = match[2].trim();
    if (!from || from === to || from.length > 60 || to.length > 100) continue;
    rules.push([from, to]);
  }
  rules.sort((a, b) => b[0].length - a[0].length);
  return rules;
}

export function fixAsrTypos(raw, { autoFixTypos = true, customReplacements = '' } = {}) {
  if (typeof raw !== 'string' || !raw) return '';
  let text = raw;
  if (autoFixTypos) {
    text = text.replace(spacedLetterRun, match => {
      const joined = match.replace(/\s+/g, '').toLowerCase();
      return spacedAcronyms[joined] || match;
    });
    text = text.replace(/\bvscode\b/gi, 'VS Code');
    for (const [wrong, right] of builtinTypoRules) {
      if (text.includes(wrong)) text = text.split(wrong).join(right);
    }
  }
  const customRules = Array.isArray(customReplacements) ? customReplacements : parseReplacementRules(customReplacements);
  for (const [wrong, right] of customRules) {
    if (text.includes(wrong)) text = text.split(wrong).join(right);
  }
  return text;
}

export function findLocalModel(id) {
  return localStreamingModels.find(item => item.id === id) ?? localStreamingModels[0];
}

export function cleanAsrSpaces(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/\r\n?/g, '\n');
  const lines = text.split('\n').map(line => {
    let cleaned = line.replace(/[ \t]+/g, ' ').trim();
    if (!cleaned) return '';
    let previous;
    do {
      previous = cleaned;
      cleaned = cleaned.replace(cjkSpaceCjk, '$1$2');
    } while (cleaned !== previous);
    cleaned = cleaned.replace(cjkSpacePunct, '$1$2');
    cleaned = cleaned.replace(punctSpaceCjk, '$1$2');
    return cleaned.trim();
  }).filter(Boolean);
  return lines.join('\n');
}

export function cleanSpokenText(raw, { isFinal = true, autoFormat = true } = {}) {
  let text = cleanAsrSpaces(raw);
  if (!text) return '';

  // 1. Remove pure hesitation fillers and spoken pause particles.
  text = text.replace(leadingFillers, '');
  text = text.replace(inlineHesitation, '');
  text = text.replace(boundedFillers, '$1');
  if (isFinal) {
    text = text.replace(midClauseNeParticle, '$1');
    text = text.replace(clausePauseParticle, '$1');
    text = text.replace(trailingFillerAfterPunct, '');
    text = text.replace(danglingPeriodBeforeContinue, '$1');
  } else {
    text = text.replace(midClauseNeParticle, '$1');
  }

  // 2. Collapse spoken stutters and repeated words/phrases (preserving natural Chinese reduplications).
  let previous;
  let guard = 0;
  do {
    previous = text;
    text = text
      .replace(tripleSingleChar, '$1')
      .replace(stutterSingleChar, '$1')
      .replace(stutterPrefixWord, '')
      .replace(consecutivePhraseRepeat, (match, phrase) => (naturalAbab.has(phrase) ? match : phrase))
      .replace(crossPunctPhraseRepeat, (match, phrase) => (naturalAbab.has(phrase) ? match : phrase));
    guard++;
  } while (text !== previous && guard < 4);

  // 3. Tidy punctuation artifacts left after filler removal and format inline numbered lists.
  text = text
    .replace(/^[，、；：。]+/, '')
    .replace(/[，、]{2,}/g, '，')
    .replace(/[，、]([。！？])/g, '$1')
    .replace(/([。！？])[，、]+/g, '$1');

  if (isFinal && autoFormat) {
    text = text.replace(inlineListSectionBreak, '$1\n');
  }

  return text.trim();
}

export function formatAsrText(raw, { autoFormat = true } = {}) {
  let text = cleanAsrSpaces(raw);
  if (!text) return '';
  if (!autoFormat) return text;

  const lines = text.split('\n').map(line => {
    let out = line;
    const hasCjk = cjkPresent.test(out);
    if (hasCjk) {
      const mapPunct = (_, left, p) => left + ({ ',': '，', '?': '？', '!': '！', ';': '；' }[p] || p);
      const mapPunctRight = (_, p, right) => ({ ',': '，', '?': '？', '!': '！', ';': '；' }[p] || p) + right;
      out = out
        .replace(cjkBeforeAsciiPunct, mapPunct)
        .replace(asciiPunctBeforeCjk, mapPunctRight)
        .replace(cjkBeforeDotEndOrCjk, '$1。')
        .replace(cjkBeforeColonCjk, '$1：');
    }

    // Classic Pangu spacing between CJK and Latin/digit tokens without touching identifiers or decimals.
    out = out
      .replace(cjkToLatin, '$1 $2')
      .replace(latinToCjk, '$1 $2')
      .replace(spaceBeforeFullPunct, '$1')
      .replace(punctSpaceAny, '$1')
      .replace(/，{2,}/g, '，')
      .replace(/。{2,}/g, '。')
      .replace(/？{2,}/g, '？')
      .replace(/！{2,}/g, '！')
      .replace(/[ \t]+/g, ' ')
      .trim();

    return out;
  }).filter(Boolean);

  return lines.join('\n');
}

export function applyFallbackPunctuation(raw) {
  const text = cleanAsrSpaces(raw);
  if (!text || text.length < 2 || terminalPunct.test(text)) return text;
  if (!cjkPresent.test(text)) return text + '.';
  if (questionSuffix.test(text) || questionCue.test(text)) return text + '？';
  return text + '。';
}

export function shouldStartNewParagraph(text, { hasPrevious, pauseGapMs, autoFormat = true } = {}) {
  if (!autoFormat || !hasPrevious) return false;
  if (pauseGapMs >= PARAGRAPH_PAUSE_MS) return true;
  if (pauseGapMs >= 900 && listBreakCue.test(text)) return true;
  return false;
}

export function joinAsrSegments(segments) {
  let out = '';
  for (const part of segments || []) {
    const cleaned = cleanAsrSpaces(String(part || ''));
    if (!cleaned) continue;
    if (!out) {
      out = cleaned;
      continue;
    }
    const needsSpace = /[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(cleaned);
    out += (needsSpace ? ' ' : '') + cleaned;
  }
  return cleanAsrSpaces(out);
}

export function stripPunctuationForRepunctuate(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  let text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\n+/g, ' ')
    .replace(/[，。！？、；：…]/g, ' ')
    .replace(/([,?!;])(?=\s|$)/g, ' ')
    .replace(/(?<![A-Za-z0-9])\.(?![A-Za-z0-9])/g, ' ');
  return cleanAsrSpaces(text);
}

export function polishTranscript(raw, {
  autoClean = true,
  autoFormat = true,
  autoFixTypos = true,
  customReplacements = ''
} = {}) {
  let text = typeof raw === 'string' ? raw : '';
  if (!text.trim()) return '';
  if (autoClean) {
    text = cleanSpokenText(text, { isFinal: true, autoFormat });
  }
  if (autoFixTypos || customReplacements) {
    text = fixAsrTypos(text, { autoFixTypos, customReplacements });
  }
  return formatAsrText(text, { autoFormat });
}

export function pcm16ToFloat32(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const count = Math.floor(bytes.byteLength / 2);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = bytes.readInt16LE(i * 2) / 32768;
  }
  return out;
}

export function createLocalStreamingAsr({
  dataDir,
  fetchImpl,
  loadAddon
} = {}) {
  const modelsRoot = join(dataDir, 'asr-models');
  let sherpaModulePromise;
  let recognizer = null;
  let recognizerLoading = null;
  let loadedModelId = '';
  let punctuator = null;
  let punctuatorLoading = null;
  let installState = null;
  let installAbort = null;
  let lastError = '';

  function modelDir(modelId) {
    return join(modelsRoot, findLocalModel(modelId).id);
  }

  function punctuationDir() {
    return join(modelsRoot, localPunctuationModel.id);
  }

  function punctuationModelPath() {
    return join(punctuationDir(), localPunctuationModel.files[0].name);
  }

  function isModelInstalled(modelId) {
    const model = findLocalModel(modelId);
    const dir = modelDir(model.id);
    return model.files.every(file => {
      const full = join(dir, file.name);
      if (!existsSync(full)) return false;
      try { return statSync(full).size >= file.minBytes; }
      catch { return false; }
    });
  }

  function isPunctuationInstalled() {
    const file = localPunctuationModel.files[0];
    const full = punctuationModelPath();
    if (!existsSync(full)) return false;
    try { return statSync(full).size >= file.minBytes; }
    catch { return false; }
  }

  async function loadSherpa() {
    if (!sherpaModulePromise) {
      sherpaModulePromise = (async () => {
        const mod = loadAddon ? await loadAddon() : await import('sherpa-onnx-node');
        return mod.default || mod;
      })().catch(error => {
        sherpaModulePromise = undefined;
        throw new Error(`本地流式语音引擎加载失败：${localizeError(error, '请检查本地模型或运行环境。')}`);
      });
    }
    return sherpaModulePromise;
  }

  function buildRecognizerConfig(model) {
    const dir = modelDir(model.id);
    const byRole = Object.fromEntries(model.files.map(file => [file.role, join(dir, file.name)]));
    const threads = Math.max(2, Math.min(4, Math.floor((cpus()?.length || 4) / 2)));
    const modelConfig = model.type === 'paraformer'
      ? {
          paraformer: { encoder: byRole.encoder, decoder: byRole.decoder },
          tokens: byRole.tokens,
          numThreads: threads,
          provider: 'cpu',
          modelType: 'paraformer',
          debug: 0
        }
      : {
          transducer: { encoder: byRole.encoder, decoder: byRole.decoder, joiner: byRole.joiner },
          tokens: byRole.tokens,
          numThreads: threads,
          provider: 'cpu',
          debug: 0
        };
    return {
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig,
      decodingMethod: 'greedy_search',
      maxActivePaths: 4,
      enableEndpoint: 1,
      rule1MinTrailingSilence: 3.0,
      rule2MinTrailingSilence: 1.8,
      rule3MinUtteranceLength: 35
    };
  }

  async function ensureRecognizer(modelId) {
    const model = findLocalModel(modelId);
    if (!isModelInstalled(model.id)) {
      throw Object.assign(new Error(`本地流式模型「${model.name}」尚未下载，请在配置中心一键部署。`), { status: 409 });
    }
    if (recognizer && loadedModelId === model.id) return recognizer;
    if (recognizerLoading && recognizerLoading.modelId === model.id) return recognizerLoading.promise;
    const promise = (async () => {
      const sherpa = await loadSherpa();
      const instance = new sherpa.OnlineRecognizer(buildRecognizerConfig(model));
      recognizer = instance;
      loadedModelId = model.id;
      lastError = '';
      return instance;
    })().finally(() => {
      if (recognizerLoading?.promise === promise) recognizerLoading = null;
    });
    recognizerLoading = { modelId: model.id, promise };
    return promise;
  }

  async function ensurePunctuator() {
    if (!isPunctuationInstalled()) return null;
    if (punctuator) return punctuator;
    if (punctuatorLoading) return punctuatorLoading;
    const promise = (async () => {
      const sherpa = await loadSherpa();
      if (typeof sherpa.OfflinePunctuation !== 'function') return null;
      const threads = Math.max(1, Math.min(2, Math.floor((cpus()?.length || 4) / 2)));
      punctuator = new sherpa.OfflinePunctuation({
        model: {
          ctTransformer: punctuationModelPath(),
          numThreads: threads,
          provider: 'cpu',
          debug: 0
        }
      });
      return punctuator;
    })().finally(() => {
      if (punctuatorLoading === promise) punctuatorLoading = null;
    });
    punctuatorLoading = promise;
    return promise;
  }

  async function warmup(modelId, { autoPunctuation = true } = {}) {
    const model = findLocalModel(modelId);
    if (!isModelInstalled(model.id)) return false;
    try {
      await ensureRecognizer(model.id);
      if (autoPunctuation && isPunctuationInstalled()) {
        await ensurePunctuator().catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  function downloadFileWithMirrors(repo, file, destPath, signal, onProgress) {
    const sources = mirrorBases.map(mirror => ({
      label: mirror.name,
      url: `${mirror.base}/${repo}/resolve/main/${file.name}`
    }));
    return downloadModelFile(sources, file.minBytes, destPath, signal, onProgress, fetchImpl);
  }

  function startInstall(modelId, { includePunctuation = true, onComplete } = {}) {
    const model = findLocalModel(modelId);
    if (installState) {
      if (installState.kind === 'asr' && installState.modelId === model.id) return getStatus(model.id);
      throw Object.assign(new Error('已有模型正在下载中，请稍候或先取消。'), { status: 409 });
    }
    const dir = modelDir(model.id);
    mkdirSync(dir, { recursive: true });
    const wantPunct = Boolean(includePunctuation) && !isPunctuationInstalled();
    if (wantPunct) mkdirSync(punctuationDir(), { recursive: true });

    const queue = [
      ...model.files.map(file => ({ kind: 'asr', repo: model.repo, file, dest: join(dir, file.name) })),
      ...(wantPunct ? localPunctuationModel.files.map(file => ({
        kind: 'punctuation',
        repo: localPunctuationModel.repo,
        file,
        dest: join(punctuationDir(), file.name)
      })) : [])
    ];

    const abort = new AbortController();
    installAbort = abort;
    lastError = '';
    installState = {
      kind: 'asr',
      modelId: model.id,
      modelName: model.name,
      file: queue[0].file.name,
      fileIndex: 0,
      fileCount: queue.length,
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      mirror: ''
    };

    void (async () => {
      let punctuationError = '';
      try {
        await loadSherpa();
        abort.signal.throwIfAborted();
        for (let i = 0; i < queue.length; i++) {
          const step = queue[i];
          installState.file = step.kind === 'punctuation' ? `标点模型/${step.file.name}` : step.file.name;
          installState.fileIndex = i + 1;
          if (existsSync(step.dest) && statSync(step.dest).size >= step.file.minBytes) {
            installState.percent = Math.round(((i + 1) / queue.length) * 100);
            continue;
          }
          try {
            await downloadFileWithMirrors(step.repo, step.file, step.dest, abort.signal, ({ mirror, received, total }) => {
              if (!installState) return;
              installState.mirror = mirror;
              installState.receivedBytes = received;
              installState.totalBytes = total;
              const fileFrac = total > 0 ? Math.min(1, received / total) : 0;
              installState.percent = Math.min(99, Math.round(((i + fileFrac) / queue.length) * 100));
            });
          } catch (error) {
            // If ASR files succeeded and only optional punctuation failed (not aborted), still activate ASR.
            if (step.kind === 'punctuation' && !abort.signal.aborted && isModelInstalled(model.id)) {
              punctuationError = `流式识别已启用。标点模型下载失败，可单独重试：${error.message}`;
              break;
            }
            throw error;
          }
        }
        abort.signal.throwIfAborted();
        installState.stage = 'loading';
        await ensureRecognizer(model.id);
        if (includePunctuation && isPunctuationInstalled()) {
          await ensurePunctuator().catch(error => {
            punctuationError = `流式识别已启用。标点模型加载失败：${error.message}`;
          });
        }
        abort.signal.throwIfAborted();
        onComplete?.(model.id);
        lastError = punctuationError;
      } catch (error) {
        lastError = abort.signal.aborted ? '已取消模型部署。' : error.message || '模型部署失败。';
      } finally {
        installState = null;
        installAbort = null;
      }
    })();

    return getStatus(model.id);
  }

  function startPunctuationInstall(activeModelId, { onComplete } = {}) {
    if (installState) {
      if (installState.kind === 'punctuation') return getStatus(activeModelId);
      throw Object.assign(new Error('已有模型正在下载中，请稍候或先取消。'), { status: 409 });
    }
    mkdirSync(punctuationDir(), { recursive: true });
    const abort = new AbortController();
    installAbort = abort;
    lastError = '';
    const fileSpec = localPunctuationModel.files[0];
    installState = {
      kind: 'punctuation',
      modelId: localPunctuationModel.id,
      modelName: localPunctuationModel.name,
      file: fileSpec.name,
      fileIndex: 1,
      fileCount: 1,
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      mirror: ''
    };

    void (async () => {
      try {
        const dest = punctuationModelPath();
        if (!(existsSync(dest) && statSync(dest).size >= fileSpec.minBytes)) {
          await downloadFileWithMirrors(localPunctuationModel.repo, fileSpec, dest, abort.signal, ({ mirror, received, total }) => {
            if (!installState) return;
            installState.mirror = mirror;
            installState.receivedBytes = received;
            installState.totalBytes = total;
            installState.percent = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0;
          });
        }
        installState.percent = 100;
        await ensurePunctuator();
        onComplete?.();
      } catch (error) {
        lastError = error.message || '标点模型下载失败。';
      } finally {
        installState = null;
        installAbort = null;
      }
    })();

    return getStatus(activeModelId);
  }

  function cancelInstall() {
    if (installAbort) {
      installAbort.abort();
      return true;
    }
    return false;
  }

  function deleteModel(modelId) {
    const model = findLocalModel(modelId);
    if (installState?.kind === 'asr' && installState?.modelId === model.id) {
      throw Object.assign(new Error('模型正在下载中，请先取消下载。'), { status: 409 });
    }
    if (loadedModelId === model.id) {
      recognizer = null;
      loadedModelId = '';
    }
    rmSync(modelDir(model.id), { recursive: true, force: true });
    lastError = '';
  }

  function deletePunctuationModel() {
    if (installState) {
      throw Object.assign(new Error('有模型正在部署，请等待完成或取消后再删除。'), { status: 409 });
    }
    punctuator = null;
    rmSync(punctuationDir(), { recursive: true, force: true });
    lastError = '';
  }

  function getStatus(activeModelId = localStreamingModels[0].id) {
    const active = findLocalModel(activeModelId);
    const models = localStreamingModels.map(model => ({
      id: model.id,
      name: model.name,
      description: model.description,
      sizeLabel: model.sizeLabel,
      installed: isModelInstalled(model.id),
      active: model.id === active.id
    }));
    const installedModels = models.filter(m => m.installed).map(m => m.id);
    const punctInstalled = isPunctuationInstalled();
    return {
      supported: ['win32', 'darwin', 'linux'].includes(process.platform),
      activeModelId: active.id,
      ready: isModelInstalled(active.id),
      loaded: Boolean(recognizer && loadedModelId === active.id),
      installedModels,
      installing: installState ? { ...installState } : null,
      error: lastError,
      models,
      punctuation: {
        id: localPunctuationModel.id,
        name: localPunctuationModel.name,
        description: localPunctuationModel.description,
        sizeLabel: localPunctuationModel.sizeLabel,
        installed: punctInstalled,
        loaded: Boolean(punctuator && punctInstalled)
      }
    };
  }

  async function createSession(modelId, {
    autoPunctuation = true,
    autoFormat = true,
    autoClean = true,
    autoFixTypos = true,
    customReplacements = '',
    delivery = 'stream',
    now = () => Date.now()
  } = {}) {
    const deliveryMode = delivery === 'whole' || delivery === 'hybrid' ? delivery : 'stream';
    const model = findLocalModel(modelId);
    const rec = await ensureRecognizer(model.id);
    const parsedCustomRules = parseReplacementRules(customReplacements);
    let activePunctuator = null;
    if (autoPunctuation && isPunctuationInstalled()) {
      try { activePunctuator = await ensurePunctuator(); }
      catch { activePunctuator = null; }
    }
    const stream = rec.createStream();
    const rawSegments = [];
    let lastPartial = '';
    let closed = false;
    let hasCommitted = false;
    let lastFinalAt = 0;
    let utteranceStarted = false;
    let utteranceParagraphBreak = false;
    let lastPartialPunctAt = 0;
    let lastPunctRaw = '';
    let lastPunctOut = '';

    function decodeRaw() {
      while (rec.isReady(stream)) {
        rec.decode(stream);
      }
      return cleanAsrSpaces(rec.getResult(stream)?.text || '');
    }

    function punctuatePartial(cleaned) {
      if (!autoPunctuation || !activePunctuator || cleaned.length < PARTIAL_PUNCT_MIN_CHARS) {
        return cleaned;
      }
      const ts = now();
      const shouldRun = !lastPunctRaw ||
        !cleaned.startsWith(lastPunctRaw) ||
        ts - lastPartialPunctAt >= PARTIAL_PUNCT_THROTTLE_MS ||
        cleaned.length - lastPunctRaw.length >= 8;
      if (shouldRun) {
        try {
          const out = cleanAsrSpaces(activePunctuator.addPunct(cleaned)).replace(/[。.]$/, '');
          lastPunctRaw = cleaned;
          lastPunctOut = out;
          lastPartialPunctAt = ts;
          return out;
        } catch {
          return cleaned;
        }
      }
      return lastPunctOut + cleaned.slice(lastPunctRaw.length);
    }

    function punctuateFinal(cleaned) {
      if (!autoPunctuation || !cleaned) return cleaned;
      if (activePunctuator) {
        try {
          return cleanAsrSpaces(activePunctuator.addPunct(cleaned));
        } catch { /* fall through to lightweight rule punctuation */ }
      }
      return applyFallbackPunctuation(cleaned);
    }

    function processUtterance(raw, isFinal) {
      const pre = autoClean ? cleanSpokenText(raw, { isFinal, autoFormat }) : raw;
      if (!pre) return '';
      const punctuated = isFinal ? punctuateFinal(pre) : punctuatePartial(pre);
      const post = autoClean ? cleanSpokenText(punctuated, { isFinal, autoFormat }) : punctuated;
      const fixed = (autoFixTypos || parsedCustomRules.length)
        ? fixAsrTypos(post, { autoFixTypos, customReplacements: parsedCustomRules })
        : post;
      return formatAsrText(fixed, { autoFormat });
    }

    function noteUtteranceStart(cleaned) {
      if (!cleaned || utteranceStarted) return;
      utteranceStarted = true;
      const pauseGapMs = hasCommitted ? Math.max(0, now() - lastFinalAt) : 0;
      utteranceParagraphBreak = shouldStartNewParagraph(cleaned, {
        hasPrevious: hasCommitted,
        pauseGapMs,
        autoFormat
      });
    }

    function resetUtteranceState(committedText) {
      rec.reset(stream);
      lastPartial = '';
      utteranceStarted = false;
      utteranceParagraphBreak = false;
      lastPartialPunctAt = 0;
      lastPunctRaw = '';
      lastPunctOut = '';
      if (committedText) {
        hasCommitted = true;
        lastFinalAt = now();
      }
    }

    return {
      modelId: model.id,
      modelName: model.name,
      punctuationMode: !autoPunctuation ? 'off' : activePunctuator ? 'neural' : 'rule',
      pushPcm16(buffer) {
        if (closed || !buffer?.byteLength) return [];
        const samples = pcm16ToFloat32(buffer);
        if (!samples.length) return [];
        stream.acceptWaveform({ sampleRate: 16000, samples });
        const raw = decodeRaw();
        const cleanedHint = autoClean ? cleanSpokenText(raw, { isFinal: false, autoFormat }) : raw;
        noteUtteranceStart(cleanedHint);
        const events = [];
        if (rec.isEndpoint(stream)) {
          // Flush Paraformer's lookahead chunk before resetting so the trailing syllable is not clipped.
          stream.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(4800) });
          const flushedRaw = decodeRaw() || raw;
          if (flushedRaw) rawSegments.push(flushedRaw);
          if (deliveryMode === 'whole') {
            resetUtteranceState(flushedRaw);
            return events;
          }
          const finalText = processUtterance(flushedRaw, true);
          const paragraphBreak = utteranceParagraphBreak;
          if (finalText) {
            events.push(paragraphBreak ? { type: 'final', text: finalText, paragraphBreak: true } : { type: 'final', text: finalText });
          }
          resetUtteranceState(finalText);
        } else if (deliveryMode !== 'whole') {
          const partialText = processUtterance(raw, false);
          if (partialText !== lastPartial) {
            lastPartial = partialText;
            events.push(utteranceParagraphBreak
              ? { type: 'partial', text: partialText, paragraphBreak: true }
              : { type: 'partial', text: partialText });
          }
        }
        return events;
      },
      finish() {
        if (closed) return [];
        closed = true;
        // Feed 0.85s trailing silence so Paraformer's chunk lookahead flushes the final syllables cleanly.
        stream.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(13600) });
        stream.inputFinished();
        const raw = decodeRaw();
        if (raw) rawSegments.push(raw);

        if (deliveryMode === 'whole') {
          const combinedRaw = joinAsrSegments(rawSegments);
          const finalText = processUtterance(combinedRaw, true);
          resetUtteranceState(finalText);
          return finalText ? [{ type: 'final', text: finalText, whole: true }] : [];
        }

        const events = [];
        const cleanedHint = autoClean ? cleanSpokenText(raw, { isFinal: true, autoFormat }) : raw;
        noteUtteranceStart(cleanedHint);
        const finalText = processUtterance(raw, true);
        const paragraphBreak = utteranceParagraphBreak;
        resetUtteranceState(finalText);
        if (finalText) {
          events.push(paragraphBreak ? { type: 'final', text: finalText, paragraphBreak: true } : { type: 'final', text: finalText });
        }
        if (deliveryMode === 'hybrid' && rawSegments.length > 0) {
          const combinedRaw = joinAsrSegments(rawSegments);
          const refinedText = processUtterance(combinedRaw, true);
          if (refinedText) {
            events.push({ type: 'replace', text: refinedText, whole: true });
          }
        }
        return events;
      },
      close() {
        closed = true;
      }
    };
  }

  return {
    modelsRoot,
    isReady: modelId => isModelInstalled(modelId),
    isPunctuationReady: () => isPunctuationInstalled(),
    getStatus,
    startInstall,
    startPunctuationInstall,
    cancelInstall,
    deleteModel,
    deletePunctuationModel,
    ensureRecognizer,
    ensurePunctuator,
    warmup,
    createSession
  };
}
