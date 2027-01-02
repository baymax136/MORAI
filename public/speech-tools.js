import { protectLiterals, safeSpeechRevision } from './speech-text.js';

const aliases = new Map([
  ['MORAI', ['莫莱', '摩莱', '默莱', '魔莱']],
  ['Codex', ['扣得克斯', '科德克斯', '扣德克斯']],
  ['Antigravity', ['反重力', '安提格拉维提']],
  ['WebSocket', ['外部 socket', '外部索克特', 'web socket']],
  ['Electron', ['伊莱克创', '依赖克创']],
  ['Paraformer', ['派拉佛吗', '帕拉佛默']],
  ['GitHub', ['吉特哈布', '给特哈布', 'gthub', 'git hub']],
  ['TypeScript', ['type script', '泰普斯克里普特']],
  ['JavaScript', ['java script']],
  ['Qwen3', ['千问三', '扣文三', 'qwen 3']],
  ['Node.js', ['诺德杰斯', '诺德JS', 'NodeJS']],
  ['Vue3', ['vue 3', '维尤三']],
  ['SenseVoice', ['sense voice']]
]);
const safeTerm = /^(?:[\u3400-\u9fff]{2,10}|[a-z][a-z0-9-]{1,23}(?:\.(?:js|ts|net|io))?)$/i;
const sensitive = /(?:token|password|credential|secret|apikey|privatekey|^sk-|^[a-f\d]{12,}|(?:\d.*){6})/i;
const validTerm = word => typeof word === 'string' && word.length <= 24 && safeTerm.test(word) && !sensitive.test(word);
const escape = term => term.replace(/[.*+?^$()|[\]\\]/g, '\\$&');

export function technicalTerms(context) {
  const words = new Set();
  const raw = String(context).slice(0, 4096);
  const source = protectLiterals(raw.replace(/(?<![\w/.:\\])node\.js(?![\w/.:\\])/gi, 'NodeJS')).masked;
  for (const term of source.match(/\b[a-zA-Z][a-zA-Z0-9]{1,23}\b/g) || []) {
    if (!validTerm(term)) continue;
    const canonical = [...aliases.keys()].find(name => name.replace('.', '').toLowerCase() === term.toLowerCase());
    if (canonical) words.add(canonical);
    else if (/[a-z][A-Z]|[a-zA-Z]\d/.test(term) || /^[A-Z]{3,6}$/.test(term)) words.add(term);
    if (words.size >= 16) break;
  }
  return [...words];
}

// The input must be literal-masked. Match *spoken* word boundaries, not
// arbitrary substrings of English sentences, commands or package names.
const repository = /(?:开源|仓库|项目|代码|源码|分支|拉取|克隆|合并请求|提交记录|托管|地址|链接|主页|issue|repo|pull request)/i;
const socket = /(?:连接|重连|断开|握手|通信|通讯|协议|推送|通道|消息|心跳|端口|服务端|客户端|接口|实时|长连|双工)/;
// A mixed-case identifier is ordinarily immutable. Only the protocol in a
// spoken connection phrase has enough context for these ambiguous homophones.
export function repairSocketPhrase(text) {
  return text.replace(/(?<![\w./-])web[ \t]*s[iy]rcu?it(?![\w./-])(?=[ \t]*(?:建立|保持|进行|提供|实现|的)?(?:实时|双向|长)?(?:连接|通信|通讯|推送|握手))/gi,
    (word, pos) => {
      const left = text.slice(Math.max(0,pos-48),pos).split(/[。！？；\n]/).at(-1);
      return /(?:通过|使用|支持|采用|基于|检查|建立)[ \t]*$/.test(left) &&
        !/[“「『"']|变量|拼写|原文|举例|翻译|删除|禁止|不要/.test(left) ? 'WebSocket' : word;
    });
}
const nearTerms = [
  ['WebSocket', /(?<![\w./-])web(?:[ \t]+circle|[ \t]*(?:sircle|sircl|sirkle|soket|soclet))(?![\w./-])/gi, socket],
  ['GitHub', /(?<![\w./-])(?:g[ie]t[ \t]*(?:hub|hab|hup|ub)|g[ie]t[ \t]+up|gith[au]bb|gutub)(?![\w./-])/gi, repository],
  ['WebSocket', /(?<![\w./-])web[ \t]*(?:so(?:ck?|k|cc)[ \t]*(?:et|it|le)|sokket|socker|socer|socked)(?![\w./-])/gi, socket],
  ['TypeScript', /(?<![\w./-])type[ \t]*(?:script|skript|scrip)(?![\w./-])/gi, /类型|前端|编译|脚本|语言|代码|工程/],
  ['JavaScript', /(?<![\w./-])java[ \t]*(?:script|skript|scrip)(?![\w./-])/gi, /前端|浏览器|脚本|语言|代码|引擎/]
];

// A dictated list often lacks per-word context. Require both a Chinese cue
// and another known tool or language in this clause. WebSQL is a real name.
function technicalList(line, pos, length) {
  const before = line.slice(Math.max(0, pos - 72), pos).split(/[。！？；\n]/).at(-1);
  const after = line.slice(pos + length, pos + length + 72).split(/[。！？；\n]/)[0];
  const nearby = before + ' ' + after;
  if (/翻译|拼写|包名|变量名|命令|原文|歌词|[“”「」"']/.test(nearby)) return false;
  return /技术(?:名词|术语|栈)|编程语言|开发工具|代码仓库|开源项目/.test(nearby) &&
    /\b(?:github|typescript|javascript|android[ \t]+studio|docker|websocket|python|react|kotlin)\b/i.test(nearby);
}

// A pause can split a list of English names before the Chinese cue. Only
// bridge one false stop and require recognized neighbours on the same list.
export function repairTechnicalList(text) {
  if (!/技术(?:名词|术语|栈)|编程语言|开发工具/.test(text)) return text;
  return text.replace(/(?<![\w./-])(?:g[ei]t[ \t]+tap|have[ \t]+scrip)(?![\w./-])/gi, (word, pos, line) => {
    const left = line.slice(Math.max(0, pos - 72), pos).split(/[！？；\n]/).at(-1);
    const right = line.slice(pos + word.length, pos + word.length + 104).replace(/^[ \t]*。[ \t]*/, '').split(/[。！？；\n]/)[0];
    if (/翻译|拼写|包名|变量名|命令|原文|歌词|保留|禁止|删除|不要|[“”「」『』"']/.test(left + right) ||
        !/技术(?:名词|术语|栈)|编程语言|开发工具/.test(left + right) ||
        !/\b(?:typescript|javascript|android[ \t]+studio|docker|websocket|python|react|kotlin)\b/i.test(right)) return word;
    if (/^have/i.test(word)) {
      if (/\b(?:I|we|you|they|to|will|can)\s*$/i.test(left) || !/^[、，,和与 \t]*javascript\b/i.test(right)) return word;
      return 'TypeScript';
    }
    return /^[、，,和与 \t]*(?:have[ \t]+scrip|typescript|javascript|android[ \t]+studio|docker|websocket|python|react|kotlin)\b/i.test(right)
      ? 'GitHub' : word;
  }).replace(/\bGitHub[ \t]*。[ \t]*(?=TypeScript[ \t、，,和与]+JavaScript\b)/g, (word, pos, line) =>
    technicalList(line, pos, word.length) ? 'GitHub ' : word);
}

export function contextualTerms(masked, hints) {
  if (!/[a-z]/i.test(masked)) return masked;
  masked = repairSocketPhrase(masked);
  for (const [term, pattern, cue] of nearTerms) {
    masked = masked.replace(pattern, (word, pos, line) => {
      const left = line.slice(Math.max(0, pos - 20), pos).split(/[。！？；\n]/).at(-1);
      const right = line.slice(pos + word.length, pos + word.length + 20).split(/[。！？；\n]/)[0];
      if (/(?:包名|变量名|命令|原文|单词|英文|翻译|拼写|歌词|叫做?|名为|[“「"'])\s*$/.test(left) ||
          /(?:删除|移除|卸载|覆盖|重置|不要|禁止)[^，、]{0,8}$/.test(left)) return word;
      if (/^web\s*(?:circle|sircle|sircl|sirkle|soket|soclet)$/i.test(word) && !socket.test(left + right) && !technicalList(line, pos, word.length)) return word;
      if (term==='WebSocket' && !socket.test(left+right) &&
          /数据库|存储|储存|本地数据|离线缓存|索引|表结构/.test(left+right)) return word;
      // "get up" is ordinary English. A project hint alone is insufficient.
      if (/^g[ei]t[ \t]+up$/i.test(word)) {
        const location = /^\s*(?:上[面边]?|里[面]?)/.test(right);
        if (!location && !/^\s*的?(?:开源|仓库|项目|代码|分支|源码|链接|主页|地址)/.test(right)) return word;
        if (!(cue.test(right) || cue.test(left) || hints?.has(term))) return word;
      } else if (!cue.test(left + right) && !technicalList(line, pos, word.length) && !(hints?.has(term) && /[\u3400-\u9fff]/.test(left + right))) return word;
      return term;
    });
  }
  return masked.replace(/(?<![\w./-])(?:android[ \t]+studio|docker)(?![\w./-])/gi, (word, pos, line) =>
    technicalList(line, pos, word.length) ? (/^docker$/i.test(word) ? 'Docker' : 'Android Studio') : word);
}

// A bilingual stream may double letters at token boundaries. Require the
// same prefix and at most one differing letter after removing the repeat.
function repeatedSpelling(word, term) {
  if (term.length < 5 || !/([a-z])\1/.test(word)) return false;
  const single = value => value.replace(/([a-z])\1+/g, '$1');
  const a = single(word), b = single(term);
  if (a.length !== b.length || a.slice(0, 3) !== b.slice(0, 3)) return false;
  let differences = 0;
  for (let i = 3; i < a.length; i++) if (a[i] !== b[i]) differences++;
  return differences <= 1;
}

// One dropped letter in a long spoken identifier is plausible, but an
// arbitrary close identifier could be a different project. This check is
// only used when a second pass independently returns the exact name.
function missingLetter(word, term) {
  if (term.length < 6 || term.length !== word.length + 1 ||
      word.slice(0, 2) !== term.slice(0, 2)) return false;
  for (let i = 2; i < term.length; i++) {
    if (word === term.slice(0, i) + term.slice(i + 1)) return true;
  }
  return false;
}

// Only for agreement checks between recognition passes. Never use approximate
// spellings to rewrite a draft, command or identifier on their own.
export function confirmedSpeechTerms(draft, candidate) {
  if (!/[a-z]/.test(draft) || !/[A-Z]/.test(candidate)) return draft;
  const literals = protectLiterals(draft);
  const terms = technicalTerms(candidate);
  let text = contextualTerms(literals.masked, new Set(terms));
  // A split phonetic spelling must occupy the same slot in the other
  // model's sentence. Keep real APIs (including WebSQL) and literals intact.
  const compact = value => value.toLowerCase().replace(/[\s，,。！？!?、]/g,'');
  if (!literals.hasLiterals && !/[“”「」"']|原文|逐字|拼写|变量名|包名|命令|字面/.test(draft)) {
    for (const [term, pattern, context] of [
      ['TypeScript',/\btype[ \t]+(?:scrip[ept]?|skript|scripet)\b/g,/编写|前端|开发|代码|脚本|JavaScript/],
      ['JavaScript',/\bjava[ \t]+(?:scrip[ept]?|skript|scripet)\b/g,/编写|前端|开发|代码|脚本|TypeScript/],
      ['WebSocket',/\bweb[ \t]+(?:soirc(?:le|it)|soc?k?er|sircle|soccle|soket|sircui?t)\b/g,socket]
    ]) {
      if (!candidate.includes(term) || !context.test(draft)) continue;
      const proposed=text.replace(pattern,term);
      if (proposed!==text && compact(proposed)===compact(candidate)) text=proposed;
    }
  }
  // Apps Script is a real language. Accept this ambiguity only when a
  // second recognizer supplied the full TypeScript/JavaScript pair.
  if (/TypeScript\s*(?:和|与|、)\s*JavaScript/.test(candidate)) {
    text = text.replace(/(?<![\w./-])appscript(?=\s*(?:和|与|、)\s*JavaScript)/g, (match, pos) =>
      /(?:Google|谷歌|变量名|包名|原文|拼写|[“「"'])\s*$/i.test(text.slice(0, pos)) ? match : 'TypeScript');
  }
  for (const term of terms) {
    if (!aliases.has(term) || !candidate.includes(term) || !/^[A-Za-z]+$/.test(term)) continue;
    const lower = term.toLowerCase();
    const forms = aliases.get(term).filter(alias => /^[a-z ]+$/.test(alias));
    const sound = term === 'GitHub' ? ['g[aeiou]{1,2}[dt] +h[au]b'] : [];
    const pattern = new RegExp('\\b(?:' + [...forms.map(escape), ...sound, '[a-z]{3,24}'].join('|') + ')\\b', 'g');
    text = text.replace(pattern, (word, pos) => {
      if (word === lower) return term;
      const nearby = text.slice(Math.max(0, pos - 14), pos + word.length + 14);
      const evidence = term === 'GitHub' ? repository.test(nearby) : term === 'WebSocket' ? socket.test(nearby) : false;
      if (!forms.includes(word) && !repeatedSpelling(word, lower) &&
          !(evidence && (word.includes(' ') || missingLetter(word, lower)))) return word;
      const proposed = text.slice(0, pos) + lower + text.slice(pos + word.length);
      return safeSpeechRevision(text, proposed) ? term : word;
    });
  }
  return literals.restore(text);
}

export function projectCorrector(context, learned = [], extra = []) {
  const rules = new Map();
  const hints = new Set();
  for (const term of [...technicalTerms(context), ...extra.filter(validTerm)]) {
    const canonical = [...aliases.keys()].find(name => name.toLowerCase() === term.toLowerCase());
    if (canonical) {
      hints.add(canonical);
      for (const alias of aliases.get(canonical)) rules.set(alias, canonical);
      rules.set(canonical, canonical);
    } else if (/[a-z][A-Z]|\d/.test(term) || /^[A-Z]{3,6}$/.test(term)) {
      rules.set(term, term);
    }
    if (rules.size >= 36) break;
  }
  for (const pair of learned) {
    if (!Array.isArray(pair) || !acceptablePair(...pair)) continue;
    if (/^g[ei]t +up$/i.test(pair[0]) && pair[1] === 'GitHub') hints.add(pair[1]);
    else rules.set(pair[0], pair[1]);
  }
  if (!rules.size && !hints.size) return text => text;
  const entries = [...rules].sort(([a], [b]) => b.length - a.length);
  const pattern = new RegExp(entries.map(([word]) =>
    (/^[a-z]/i.test(word) ? '(?<![a-z0-9_])' : '') + escape(word) + (/[a-z0-9]$/i.test(word) ? '(?![a-z0-9_])' : '')
  ).join('|'), 'gi');
  const lookup = new Map(entries.map(([from, to]) => [from.toLowerCase(), to]));
  return text => {
    const literals = protectLiterals(text);
    const exact = entries.length ? literals.masked.replace(pattern, m => lookup.get(m.toLowerCase()) ?? m) : literals.masked;
    return literals.restore(contextualTerms(exact, hints));
  };
}

function acceptablePair(from, to) {
  if (!validTerm(to) || typeof from !== 'string' || from === to || /[不无没勿别禁]/.test(from + to)) return false;
  if (!validTerm(from)) {
    // Split English ASR spellings are allowed only for a technical name.
    if (from.length > 24 || !/^[a-z]{2,12}(?: [a-z]{2,12}){1,2}$/i.test(from) ||
        sensitive.test(from.replace(/ /g, '')) || !technicalTerms(to).includes(to)) return false;
  }
  if (/删除|备份|提交|推送|部署|清空|重置|覆盖|卸载|发布|禁止|允许|之前|之后|暂时|永远|毫秒|分钟|小时/.test(from + to) ||
      /\b(?:not|no|never|before|after|delete|drop|remove|commit|push|deploy|run|install)\b/i.test(from + ' ' + to)) return false;
  if (/[零〇一二两三四五六七八九十]/.test(from + to)) {
    const digits = '零一二三四五六七八九';
    return /^[\u3400-\u9fff]{2,}[零一二三四五六七八九]$/.test(from) &&
      !/[零〇一二两三四五六七八九十]/.test(from.slice(0, -1)) &&
      /^[a-z][a-z-]+\d$/i.test(to) && digits.indexOf(from.at(-1)) === Number(to.at(-1));
  }
  return !/\d/.test(from) || from.replace(/\D/g, '') === to.replace(/\D/g, '');
}

// Only a single small edit within each clause is eligible. Never store
// the surrounding draft, a full transcript or a project path in localStorage.
export function correctionPair(before, after) {
  if (before === after || protectLiterals(before).hasLiterals ||
      protectLiterals(after.replace(/\bnode\.js\b/gi, 'NodeJS')).hasLiterals) return null;
  let start = 0, end = 0;
  while (start < before.length && before[start] === after[start]) start++;
  while (end + start < Math.min(before.length, after.length) && before.at(-1 - end) === after.at(-1 - end)) end++;
  // Keep the complete identifier when both spellings share letters or digits.
  while (start && /[a-z\d.-]/i.test(before[start - 1]) && /[a-z\d.-]/i.test(before[start])) start--;
  while (end && /[a-z\d.-]/i.test(before.at(-end)) && /[a-z\d.-]/i.test(before.at(-end - 1))) end--;
  const from = before.slice(start, before.length - end).trim();
  const to = after.slice(start, after.length - end).trim();
  if (!acceptablePair(from, to)) return null;
  return [from, to];
}

// Align short edits by unchanged clause boundaries. Avoid guessing how to
// pair words across a rewrite, and count a repeated edit once per recording.
export function correctionPairs(before, after) {
  if (before.length > 6000 || after.length > 6000 || before === after) return [];
  const split = text => text.split(/([，。！？、；\n,!?;]+)/);
  const source = split(before), result = split(after);
  if (source.length !== result.length || source.some((s, i) => i % 2 && s !== result[i])) return [];
  const edits = new Map();
  for (let i = 0; i < source.length; i += 2) {
    const pair = correctionPair(source[i], result[i]);
    if (!pair) continue;
    const key = pair[0].toLowerCase();
    if (edits.has(key) && edits.get(key)?.[1] !== pair[1]) edits.set(key, null);
    else edits.set(key, pair);
    if (edits.size > 8) return [];
  }
  return [...edits.values()].filter(Boolean);
}

// Remember the occurrence, never the transcript or an unconfirmed word.
// Without Web Crypto the repeat counter stays in memory for this page only.
async function editFingerprint(id, from, to) {
  const data = JSON.stringify([id, from.toLowerCase(), to]);
  try {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  } catch { return data; }
}

function projectId(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

// Speech writes dispatch a synchronous input event which resizes the composer.
// Follow only the live tail. Leave focus, the page and a reader's scroll alone.
export function writeSpeechRange(input, text, start, end, preserve = false) {
  const top = input.scrollTop;
  const a = input.selectionStart, b = input.selectionEnd;
  const atTail = end === input.value.length || (preserve && a === b && b === input.value.length);
  const follow = atTail && input.scrollHeight - input.clientHeight - top <= 4;
  input.setRangeText(text, start, end, preserve ? 'preserve' : 'end');
  if (preserve && a >= end) {
    const delta = text.length - (end - start);
    input.setSelectionRange?.(a + delta, b + delta);
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  if (input.clientHeight > 0) {
    input.scrollTop = follow ? input.scrollHeight : top;
    // A WebView may resize the textarea a frame after its input listener.
    // Stop following as soon as the reader scrolls away or moves the caret.
    if (follow && typeof requestAnimationFrame === 'function') {
      const anchor = input.scrollTop;
      requestAnimationFrame(() => {
        if (input.isConnected && input.scrollTop >= anchor - 4 && input.selectionStart === input.value.length)
          input.scrollTop = input.scrollHeight;
      });
    }
  }
}

export function installSpeechTools(input, getContext, feedback, useSecondContext = () => false) {
  let currentInput = input, currentFeedback = feedback;
  let secondContext;
  const byId = id => document.getElementById(id);
  const bar = byId('speech-tools'), undo = byId('speech-restore'), learn = byId('speech-learn');
  const context = byId('speech-use-context'), learning = byId('speech-use-learning');
  const bias = byId('speech-use-bias');
  const key = 'morai:speech-project-terms-v1';
  const historyKey = 'morai:speech-edit-digests-v1';
  const lifetime = 30 * 86400_000;
  const counts = new Map();
  let dictionary = [], sample, timer, suggestions = [];
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '[]');
    if (Array.isArray(saved)) dictionary = saved.filter(row => Array.isArray(row) && [3, 4].includes(row.length) &&
      typeof row[0] === 'string' && acceptablePair(row[1], row[2])).slice(-100);
  } catch {}
  function hide() {
    clearTimeout(timer);
    bar.hidden = undo.hidden = learn.hidden = true;
    learn.textContent = '';
    sample = undefined;
    suggestions = [];
  }
  function saveHistory() {
    try {
      const entries = [...counts].filter(([hash, time]) =>
        /^[a-f0-9]{64}$/.test(hash) && time > Date.now() - lifetime);
      if (entries.length) localStorage.setItem(historyKey, JSON.stringify(entries));
      else localStorage.removeItem(historyKey);
    } catch {}
  }
  for (const box of [context, learning, bias]) {
    // The admin form is reset on lock/unlock. These are device preferences,
    // independent of the host settings that are cleared by that reset.
    try { box.checked = (localStorage.getItem('morai:' + box.id) ?? localStorage.getItem(box.id) ?? String(box === context)) === 'true'; } catch {}
    box.defaultChecked = box.checked;
    box.addEventListener('change', () => {
      box.defaultChecked = box.checked;
      try {
        const value = String(box.checked);
        localStorage.setItem(box.id, value);
        localStorage.setItem('morai:' + box.id, value);
        globalThis.window?.dispatchEvent(new CustomEvent('morai-quick-change', { detail: { key: box.id, value } }));
      }
      catch { byId('config-speech-status').textContent = '本机存储不可用，本次选择仅在当前页面生效。'; }
      if (!learning.checked) { counts.clear(); saveHistory(); }
      hide();
    });
  }
  globalThis.window?.addEventListener('morai-preferences', () => {
    for (const box of [context, learning, bias]) {
      const shared = document.documentElement.hasAttribute('data-primary-prefs');
      box.disabled = shared;
      try {
        const value = localStorage.getItem('morai:' + box.id) ?? (shared ? null : localStorage.getItem(box.id));
        box.checked = box.defaultChecked = (value ?? String(box === context)) === 'true';
      } catch {}
    }
  });
  if (learning.checked) {
    try {
      const saved = JSON.parse(localStorage.getItem(historyKey) || '[]');
      if (Array.isArray(saved)) for (const row of saved.slice(-64)) {
        if (Array.isArray(row) && /^[a-f0-9]{64}$/.test(row[0]) && Number.isFinite(row[1]) &&
            row[1] > Date.now() - lifetime && row[1] <= Date.now()) counts.set(row[0], row[1]);
      }
    } catch {}
  }
  saveHistory();
  const editor = byId('speech-dictionary'), rows = byId('speech-dictionary-list');
  const fromField = byId('speech-dictionary-from'), toField = byId('speech-dictionary-to');
  const status = byId('speech-dictionary-status');
  let editing, displayedProject;
  function selectedProject() {
    const { project } = (useSecondContext() && secondContext ? secondContext : getContext)();
    return project && projectId(project);
  }
  function persist() {
    try { localStorage.setItem(key, JSON.stringify(dictionary)); return true; }
    catch { return false; }
  }
  function store(id, from, to, previous) {
    dictionary = dictionary.filter(row => row !== previous && (row[0] !== id ||
      row[1].toLowerCase() !== from.toLowerCase())).slice(-99);
    dictionary.push([id, from, to, previous?.[3] || 0]);
    return persist();
  }
  function render(message = '') {
    if (!editor.open) return;
    editing = undefined;
    fromField.value = toField.value = '';
    rows.replaceChildren();
    displayedProject = selectedProject();
    const entries = dictionary.filter(row => row[0] === displayedProject);
    for (const row of entries) {
      const line = document.createElement('div');
      const label = document.createElement('span');
      label.textContent = row[1] + ' → ' + row[2];
      const edit = document.createElement('button'), remove = document.createElement('button');
      edit.type = remove.type = 'button';
      edit.className = remove.className = 'action-button';
      edit.textContent = '编辑';
      remove.textContent = '删除';
      edit.addEventListener('click', () => {
        editing = row;
        fromField.value = row[1];
        toField.value = row[2];
        fromField.focus();
      });
      remove.addEventListener('click', () => {
        if (selectedProject() !== displayedProject) return render();
        dictionary = dictionary.filter(entry => entry !== row);
        void editFingerprint(...row).then(hash => { counts.delete(hash); saveHistory(); });
        hide();
        render(persist() ? '已删除词条。' : '未能保存，刷新后将恢复。');
      });
      line.append(label, edit, remove);
      rows.append(line);
    }
    status.textContent = !displayedProject ? '请先选择会话。' : message || '当前项目有 ' + entries.length + ' 条纠错词。';
  }
  editor.addEventListener('toggle', () => render());
  editor.addEventListener('refresh', () => render());
  byId('speech-dictionary-save').addEventListener('click', () => {
    if (!displayedProject || selectedProject() !== displayedProject) return render();
    const from = fromField.value.trim(), to = toField.value.trim();
    if (!acceptablePair(from, to)) {
      status.textContent = '请输入不同的短词。支持 2–10 个汉字、技术名称和拆成两三个英文单词的误识别结果。请保留数字和否定词。';
      return;
    }
    hide();
    render(store(displayedProject, from, to, editing) ? '已保存，下次听写生效。' : '无法保存，仅本次打开时生效。');
  });
  byId('speech-forget').addEventListener('click', () => {
    if (!window.confirm('清空当前浏览器中所有项目的语音词条？')) return;
    dictionary = [];
    counts.clear();
    saveHistory();
    hide();
    try { localStorage.removeItem(key); } catch {}
    render();
    byId('config-speech-status').textContent = '已清空此设备的项目词库。';
  });
  byId('speech-dismiss').addEventListener('click', hide);
  undo.addEventListener('click', () => {
    const input = currentInput;
    if (!sample || undo.hidden || input.disabled || input.value !== sample.value) return hide();
    const { start, end, original } = sample;
    hide();
    writeSpeechRange(input, original, start, end);
    currentFeedback('已恢复整理前的文字。');
  });
  function showSuggestion() {
    const next = suggestions[0];
    bar.hidden = learn.hidden = !next;
    learn.textContent = next ? '记住「' + next.from + ' → ' + next.to + '」' : '';
  }
  learn.addEventListener('click', () => {
    const next = suggestions.shift();
    if (!next || !learning.checked || next.id !== selectedProject() ||
        currentInput.value !== sample?.edited) return hide();
    const persisted = store(next.id, next.from, next.to);
    counts.delete(next.hash);
    saveHistory();
    render();
    if (suggestions.length) showSuggestion();
    else hide();
    currentFeedback(persisted ? '已加入当前项目词库。' : '浏览器无法保存词条，仅本次打开时生效。');
  });
  async function observe() {
    if (!sample?.id || !learning.checked) return;
    const observed = sample, edited = currentInput.value;
    const { value, start, end, id } = sample;
    if (!edited.startsWith(value.slice(0, start)) || !edited.endsWith(value.slice(end))) return;
    const pairs = correctionPairs(value.slice(start, end), edited.slice(start, edited.length - (value.length - end)));
    const matches = await Promise.all(pairs.map(async ([from, to]) =>
      ({ id, from, to, hash: await editFingerprint(id, from, to) })));
    if (sample !== observed || currentInput.value !== edited || !learning.checked || id !== selectedProject()) return;
    // Undo the provisional counts of this same recording before re-evaluating.
    for (const [hash, time] of sample.counted || []) {
      if (time) counts.set(hash, time);
      else counts.delete(hash);
    }
    sample.counted = new Map();
    sample.edited = edited;
    suggestions = [];
    for (const match of matches) {
      if (dictionary.some(row => row[0] === id && row[1].toLowerCase() === match.from.toLowerCase() && row[2] === match.to)) continue;
      const previous = counts.get(match.hash);
      sample.counted.set(match.hash, previous);
      counts.delete(match.hash);
      counts.set(match.hash, Date.now());
      if (previous > Date.now() - lifetime) suggestions.push(match);
    }
    while (counts.size > 64) counts.delete(counts.keys().next().value);
    saveHistory();
    showSuggestion();
  }
  function attach(target, contextFor, notify) {
    if (target !== input) secondContext = contextFor;
    target.addEventListener('input', event => {
      if (!sample || target !== currentInput) return;
      clearTimeout(timer);
      bar.hidden = undo.hidden = learn.hidden = true;
      suggestions = [];
      if (!event.isComposing && learning.checked && sample.id) timer = setTimeout(observe, 550);
    });
    return {
      reset() { if (target === currentInput) hide(); },
      begin() {
        hide();
        const { project, terms, thread, agent } = contextFor();
        const id = project && projectId(project);
        const source = context.checked ? terms : '';
        const learned = dictionary.filter(row => row[0] === id)
          .sort((a, b) => (b[3] || 0) - (a[3] || 0)).map(row => row.slice(1, 3));
        const words = [...new Set([...learned.map(pair => pair[1]), ...technicalTerms(source)])].slice(0, 24);
        const result = {
          id, words, correct: projectCorrector(source, learned),
          context: bias.checked ? { words, thread, agent } : null,
          extend(extra) { if (bias.checked) result.correct = projectCorrector(source, learned, extra); }
        };
        return result;
      },
      review(start, end, original, id) {
        hide();
        const value = target.value;
        if (!original || !Number.isInteger(start) || !Number.isInteger(end) || end <= start || end > value.length) return;
        currentInput = target;
        currentFeedback = notify;
        if (learning.checked && id) {
          const changed = dictionary.filter(row => row[0] === id && original.includes(row[1]) && value.slice(start, end).includes(row[2]));
          for (const row of changed) row[3] = Math.min(999, (Number(row[3]) || 0) + 1);
          if (changed.length) persist();
        }
        target.before?.(bar);
        sample = { value, start, end, original, id };
        if (original !== value.slice(start, end) && value.length - end + start + original.length <= 6000) {
          if (target === input) byId('overview-trigger')?.after?.(undo);
          else byId('chatgpt-quick-tools')?.append?.(undo);
          undo.hidden = false;
          // Reveal the chip on narrow screens without scrolling the conversation.
          const row = undo.parentElement;
          if (row && row.scrollWidth > row.clientWidth) {
            const bounds = row.getBoundingClientRect(), button = undo.getBoundingClientRect();
            const scale = bounds.width / row.offsetWidth || 1;
            if (button.right > bounds.right) row.scrollLeft += Math.ceil((button.right - bounds.right) / scale);
            else if (button.left < bounds.left) row.scrollLeft -= Math.ceil((bounds.left - button.left) / scale);
          }
        }
      }
    };
  }
  return { ...attach(input, getContext, feedback), attach };
}
