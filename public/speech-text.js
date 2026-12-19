// Shared by the recognizer and the composer. Never run spelling or spacing
// rules inside a literal, including when the user polishes an existing draft.
const literals = /```[\s\S]*?```|\x60[^\x60\n]+\x60|(?:https?:\/\/|www\.)[^\s，。！？；、]+|[\w.+-]+@[\w.-]+\.\w+|(?:[A-Za-z]:[\\/]|(?:\.{0,2}|~|\.?[\w-]+)[\\/])[\w.\-+@/\\:]+|(?:\.?[\w-]+\.)+[a-zA-Z][\w-]*(?:[\\/][\w./\\-]+)*|(?<![\w-])--?[a-zA-Z][\w-]*(?:=[^\s，。！？；、]+)?|\b[A-Za-z]\w*_\w+\b|\b(?:git|npm|npx|pnpm|yarn|node|python3?|pip|docker|kubectl|cargo|go) +[a-z][a-z0-9:-]*(?: +[-\w./\\=:~@]+)*/g;

export function protectLiterals(text) {
  const parts = [];
  let token = '\uE000';
  while (text.includes(token)) token += '\uE001';
  const masked = text.replace(literals, value => {
    parts.push(value);
    return (/^[a-z0-9]/i.test(value) ? 'X' : '') + token + parts.length + '\uE002' + (/[a-z0-9]$/i.test(value) ? 'X' : '');
  });
  return {
    masked,
    hasLiterals: parts.length > 0,
    restore: value => parts.length
      ? value.replace(new RegExp('(X?)' + token + '(\\d+)\\uE002(X?)', 'g'), (m, a, n, b) => {
        const original = parts[n - 1];
        if (!original) return m;
        return (/^[a-z0-9]/i.test(original) ? '' : a) + original + (/[a-z0-9]$/i.test(original) ? '' : b);
      })
      : value
  };
}

const digits = '零一二三四五六七八九';
const digit = ch => ch === '两' ? 2 : ch === '〇' ? 0 : ch === '幺' ? 1 : digits.indexOf(ch);
const units = { 千: 1000, 百: 100, 十: 10 };

// Deliberately leave ambiguous colloquial numbers such as 三五天 and 两千五 alone.
function decimal(raw) {
  if (!/[十百千]/.test(raw)) return Array.from(raw, digit).join('');
  let n = 0, last = 10000, d = null, zero = false;
  for (const ch of raw) {
    const unit = units[ch];
    if (unit) {
      if (unit >= last || (d === null && !(unit === 10 && !n))) return raw;
      n += (d ?? 1) * unit;
      last = unit;
      d = null;
      zero = false;
    } else if (d !== null) return raw;
    else if (digit(ch) === 0) zero = true;
    else d = digit(ch);
  }
  return last > 10 && d !== null && !zero ? raw : String(n + (d ?? 0));
}

const numberRun = /(百分之|千分之|负)?([零〇幺一二两三四五六七八九十百千]+(?:点[零〇幺一二三四五六七八九十百千]+)*)/g;
const numberCue = /(?:端口(?:号)?|版本(?:号)?|地址|编号|延迟|超时|重试|参数|大小|宽度|高度|设为|改成|设置为|设置成|等于|升级到)(?:是|为|到|改成|改为|设为)?\s*$/;
const measured = /^(?:毫秒|秒钟?|分钟|小时|像素|字节|倍速|[KMGT]i?B\b|[kM]?Hz\b|FPS\b|ms\b|px\b)/i;

// A recognizer can echo the last digit when switching from spoken Chinese
// to digits. Restrict the repair to a complete duration with a repeated
// suffix. Preserve decimal points, lists, new sentences and unrelated values.
export function repairDurationEcho(text) {
  return text.replace(/((?:超时(?:时间|时长)?|重试间隔|等待时间|延迟)(?:设置为|调整为|改成|改为|设为|为|是)[ \t]*)([零〇一二两三四五六七八九十百千]{2,8})。[ \t]*(\d)[ \t]*(毫秒|秒钟?|分钟|小时)(?=[，。！？；,!?;\n]|$)/g,
    (match, prefix, spoken, echo, unit, pos) => {
      if (!/[十百千]/.test(spoken) || /[“「"']|原文|举例|例如|不要|不得|禁止/.test(text.slice(0, pos).split(/[。！？；\n]/).at(-1))) return match;
      const value = decimal(spoken);
      return /^\d{2,4}$/.test(value) && value.endsWith(echo) ? prefix.trimEnd() + ' ' + value + ' ' + unit : match;
    });
}

export function normalizeSpokenNumbers(text) {
  text = text.replace(/(版本号?(?:是|为|改为|升级到|更新到)?[ \t]*)(\d{1,3})[ \t]*点。?[ \t]*(\d{1,4}(?:\.\d{1,5}){1,2})(?![\w.]|\s*分)/g, '$1$2.$3');
  // Some decoders normalize all but the last spoken digit.
  text = text.replace(/(端口号?(?:设置为|设为|改成|改为|是|为)?[ \t]*)(\d{2,4})[ \t]*([零〇幺一二三四五六七八九])(?=$|[，。！？；、,\n])/g,
    (all, prefix, n, last) => Number(n + digit(last)) <= 65535 ? prefix + n + digit(last) : all);
  // The recognizer may have already converted some of the octets to digits.
  text = text.replace(/(?<![\w.点])(?:[\d零〇幺一二三四五六七八九]{1,3}[ \t]*[.点][ \t]*){3}[\d零〇幺一二三四五六七八九]{1,3}(?![\w.点])/g, raw => {
    const bytes = raw.split(/[ \t]*[.点][ \t]*/).map(s => s.replace(/\D/g, ch => digit(ch)));
    return bytes.every(s => Number(s) < 256) ? bytes.join('.') : raw;
  });
  return text.replace(numberRun, (match, prefix, raw, pos) => {
    const before = text.slice(Math.max(0, pos - 12), pos);
    const after = text.slice(pos + match.length, pos + match.length + 12);
    const parts = raw.split('点');
    const cue = numberCue.test(before);
    if (!prefix) {
      if (/(?:星期|周|礼拜)$/.test(before) || /^分(?:好|重|感|有|清|正|满|不|难|高|明|需)/.test(after)) return match;
      if (raw.includes('幺') && !cue && parts.length === 1 && raw.length < 3) return match;
      if (parts.length === 2 && (/(?:上午|下午|中午|晚上|早上|凌晨)$/.test(before) || /^(?:分|刻|开会|出发|钟)/.test(after))) return match;
      if (parts.length === 1 && !cue && !measured.test(after) &&
          !(/^[零〇幺一二三四五六七八九]{3,}$/.test(raw)) && !(/^(?:年|月|日)/.test(after) && raw.length > 1)) return match;
      if (parts.length === 1 && raw.length === 2 && !/[十百千]/.test(raw) && !cue) return match;
      if (raw === '一' && /^(?:起|下|个|般|定|直|样|些|致|边|遍|次|共|整|步)/.test(after) && !/第$/.test(before)) return match;
    }
    const converted = parts.map(decimal);
    if (converted.some(n => !/^\d+$/.test(n))) return match;
    return (prefix === '负' ? '-' : '') + converted.join('.') +
      (prefix === '百分之' ? '%' : prefix === '千分之' ? '‰' : '');
  });
}

// Only collapse explicit, adjacent corrections of values of the same kind.
export function correctSpokenValue(text) {
  // “红色不对” alone can be a comment. Require an explicit colour
  // setting and a second value before treating a missing comma as a restart.
  text = text.replace(/((?:颜色|背景色|字体色|配色)(?:改成|改为|设为|设置为)[红橙黄绿青蓝紫黑白灰粉]色)不对[，,](?=(?:改成|改为|设为|设置为)[红橙黄绿青蓝紫黑白灰粉]色)/g,
    (match, part, pos) => /[不别无没勿禁否“「《"]/.test(text.slice(0, pos).split(/[。！？；\n]/).at(-1)) ? match : part + '，不对，');
  return text.replace(/(改成|改为|设为|设置为)\s*([红橙黄绿青蓝紫黑白灰粉]色|\d{1,5})\s*(?:[,，]\s*不对\s*[,，]|不对(?=改成|改为|设为|设置为)|[,，]?\s*我?说错了\s*[,，]?)\s*(?:改成|改为|设为|设置为)\s*([红橙黄绿青蓝紫黑白灰粉]色|\d{1,5})(?=$|[，。！？；,.!?;])/g,
    (match, action, oldValue, newValue, pos) => {
      const clause = text.slice(Math.max(0, pos - 64), pos).split(/[。！？；\n]/).at(-1);
      if (/[不别无没勿禁否“「《"]/.test(clause) || /\d/.test(oldValue) !== /\d/.test(newValue)) return match;
      return action + newValue;
    });
}

// Keep objects, conditions and order in multi-step or negative instructions.
function instruction(text, negatives) {
  const words = text.replace(/改成|改为|设置为/g, '设为');
  const actions = words.match(/备份|删除|移除|覆盖|清空|重置|还原|恢复|执行|运行|检查|测试|重启|停止|启动|提交|推送|合并|部署|发布|上传|下载|安装|卸载|打包|回滚|打开|关闭|修改|设为|允许|保留|\b(?:backup|delete|restore|commit|push|deploy|restart|remove|run|drop|merge|install)\b/gi) || [];
  const sensitive = /删除|清空|重置|覆盖|提交|推送|部署|发布|卸载|\b(?:delete|drop|remove|commit|push|deploy)\b/i;
  const temporal = words.match(/^.*(?:之前|之后|以前|以后)/s);
  if (negatives.length || actions.length > 1 || (temporal && actions.length) || sensitive.test(words) || /(?:只有|只要|除非|如果|先.+再|才允许|切勿|无需|禁止|别再|不可|不得|勿|仅限|\b(?:unless|before|after|then|until)\b)/is.test(words)) {
    return words.replace(/[\s，。！？、；：,.!?;:]/g, '');
  }
  // Preserve the time condition itself in narrative speech without locking
  // the spelling of every word that follows it.
  if (temporal) return [temporal[0].replace(/[\s，。！？、；：,.!?;:]/g, '')];
  return actions;
}

function facts(text) {
  const protectedText = protectLiterals(text);
  // Canonicalize only for verification. Do not rewrite conversational
  // "一次" in the composer or treat a change of unit as a spelling edit.
  const normalized = normalizeSpokenNumbers(protectedText.masked)
    .replace(/(?<![\d第零〇幺一二两三四五六七八九十百千万])([零〇幺一二两三四五六七八九十百千]{1,9})[ \t]*次(?!数|要)/g,
      (all,n)=>/^\d+$/.test(decimal(n)) ? decimal(n)+'次' : all)
    .replace(/(\d)[ \t]+(?=次(?!数)|毫秒|秒钟?|分钟|小时|天|元)/g,'$1');
  const numbers = normalized.match(/[-+]?\d+(?:\.\d+)*(?:[%‰]|[ \t]*(?:ms|px|[KMGT]i?B|(?:s|secs?|seconds?|mins?|minutes?|hours?)\b|秒钟?|分钟|毫秒|小时|天|次(?!数)|元))?/gi) || [];
  const negatives = normalized.match(/不对|并未|并没有?|还没有?|不需要|不应该|不支持|不启用|不使用|不想|不希望|不会|不应|不行|未曾|未完成|没有|不用|勿|不要|不得|不许|不允许|(?<!能)不能|无需|禁止|严禁|避免|不再|暂不|先不|暂缓|切勿|尚未|未经|不必|不准|不可以|不(?=改|动|删|推|重启|执行|提交|发布|上传|打开|关闭|打包|安装|部署|允许)|别(?=动|改|删|推|发|重启|执行|打包|安装|提交|部署)|\b(?:no|never|not|don't)\b/gi) || [];
  const identifiers = normalized.match(/\b(?:[a-z]+[A-Z]\w*|[A-Z]{2,}[A-Za-z\d]*|[A-Z][a-z]+[A-Z]\w*)\b/g) || [];
  // Also keep the number of standalone negative characters. They can
  // change meaning even outside an imperative ("准确" vs "不准确").
  const polarity = (normalized.replace(/不点符号/g, '标点符号').match(/[不没勿未]/g) || []).join('');
  return [text.match(literals) || [], identifiers, numbers.map(n => n.replace(/\s/g, '')), polarity, negatives, instruction(normalized, negatives)];
}

// Re-recognition and LLM output are candidates, never authoritative edits.
export function revisionGuard(source, result) {
  if (!result?.trim() || result.length > 6000 || /<\/?think\b/i.test(result)) return 'invalid';
  if (!source?.trim()) return '';
  const size = text => text.replace(/[\s\p{P}]/gu, '').length;
  const n = size(source), m = size(result);
  if ((n >= 8 && m < n * 0.55) || m > Math.max(20, n * 2.1)) return 'length';
  const before = facts(source), after = facts(result);
  const reasons = ['literal','identifier','number','negative','negative','action'];
  for (let i = 0; i < reasons.length; i++)
    if (JSON.stringify(before[i]) !== JSON.stringify(after[i])) return reasons[i];
  return '';
}

export function safeSpeechRevision(source, result) {
  return !revisionGuard(source, result);
}

// A number or identifier may be wrong elsewhere in the same sentence.
// Copy only one small, anchored correction in a separate narrative clause.
// Preserve every source separator and revalidate the reassembled sentence.
function checkedClause(source, result) {
  if (!/[，,]/.test(source) || source.length > 800 ||
      /[“”「」『』"'\x60]|原文|逐字|翻译|举例|假如|只要|如果|只有|除非|先.+再|之前|之后|然后|不|没|勿|未|禁止|必须|允许|取消|撤销|分别|或者|还是|否则/.test(source+result) ||
      protectLiterals(source).hasLiterals || protectLiterals(result).hasLiterals) return '';
  const split = text => text.split(/([，,。！？；])/);
  const a = split(source), b = split(result);
  if (a.length !== b.length || a.length > 31) return '';
  let index = -1;
  for (let i=0;i<a.length;i++) {
    if (a[i] === b[i]) continue;
    if (i%2 || !a[i] || !b[i]) return '';
    const left = a[i].replace(/\s/g,''), right = b[i].replace(/\s/g,'');
    if (left === right) continue;
    if (left.slice(0,3) !== right.slice(0,3) && left.slice(-3) !== right.slice(-3)) return '';
    if (!/^[\u3400-\u9fff]{7,80}$/.test(a[i]) || !/^[\u3400-\u9fff]{7,80}$/.test(b[i]) ||
        instruction(left,[]).length || instruction(right,[]).length) continue;
    let j=0, k=0;
    while (j < left.length && left[j] === right[j]) j++;
    while (k < Math.min(left.length,right.length)-j && left.at(-1-k) === right.at(-1-k)) k++;
    if (Math.max(left.length,right.length)-j-k > 2 || j+k < 6 ||
        /[零〇幺一二两三四五六七八九十百千万左右前后上下增减少大小开关高低]|发送|保存|删除|提交|推送|执行/.test(
          left.slice(j,left.length-k) + right.slice(j,right.length-k)) ||
        !safeSpeechRevision(left,right)) continue;
    if (index >= 0) return '';
    index = i;
  }
  if (index < 0) return '';
  a[index] = b[index];
  const merged = a.join('');
  return safeSpeechRevision(source,merged) ? merged : '';
}

// Independent sentences can be salvaged if one proposed change is unsafe.
// Require stable boundaries and matching anchors. Do not splice code, lists
// of operations, or a condition that could modify the following sentence.
function checkedLine(source, result) {
  const reason = revisionGuard(source,result);
  if (!reason) return result;
  if (['number','identifier'].includes(reason)) {
    const partial = checkedClause(source,result);
    if (partial) return partial;
  }
  if (!/[。！？]./.test(source) || protectLiterals(source).hasLiterals || protectLiterals(result).hasLiterals ||
      /(?:除非|之前|之后|以前|以后|如果|只有|只要|先.+再|然后|才允许)/.test(source + result)) return '';
  const split = line => line.split(/(?<=[。！？])(?=[^。！？])/);
  const original = split(source), proposed = split(result);
  if (original.length !== proposed.length || original.length > 64) return '';
  const key = text => text.replace(/[\s\p{P}]/gu, '');
  const keys = new Set(original.map(key));
  const revised = original.map((sentence, i) => {
    const next = proposed[i];
    const a = key(sentence), b = key(next);
    const actions = instruction(sentence, []);
    const attribute = actions.length === 1 && /^(?:检查|测试)$/.test(actions[0]) &&
      a.replace(/的/g, '') === b.replace(/的/g, '');
    if (a !== b && actions.length && !attribute) return sentence;
    if (a !== b && (keys.has(b) || a.length < 5 || b.length < 5 ||
        (a.slice(0, 3) !== b.slice(0, 3) && a.slice(-3) !== b.slice(-3)))) return sentence;
    if (!safeSpeechRevision(sentence, next)) return sentence;
    return next;
  }).join('');
  return revised !== source && revised.length <= 6000 ? revised : '';
}

// A second recognizer or text editor may flatten the draft. Match the start
// or end of each paragraph against the new text, ignoring punctuation. If a
// boundary is ambiguous, keep the draft instead of guessing where to cut.
export function checkedSpeechRevision(source, result) {
  if (!result?.trim() || result.length > 6000 || /<\/?think\b/i.test(result)) return '';
  const lines = source.trim().split(/\r?\n+/);
  if (lines.length < 2 || source === result || source.includes('\x60\x60\x60') || result.includes('\x60\x60\x60')) {
    return checkedLine(source, result);
  }
  const proposed = result.trim().split(/\r?\n+/);
  const letters = /[\p{L}\p{N}]/gu;
  const tokens = text => (text.match(letters) || []).join('').toLowerCase();
  if (proposed.length === lines.length) {
    const originals = new Set(lines.map(tokens));
    const revised = lines.map((line, i) => {
      const candidate = checkedLine(line, proposed[i]);
      if (!candidate) return line;
      // Do not import a neighbouring paragraph if the model shifted lines.
      const a = tokens(line), b = tokens(candidate);
      if (a !== b && (originals.has(b) || !Array.from(a).some((ch, j) => j && b.includes(a[j - 1] + ch)))) return line;
      return candidate;
    }).join('\n');
    return revised.length <= 6000 ? revised : '';
  }
  if (!safeSpeechRevision(source, result)) return '';
  const target = tokens(result);
  const offsets = [...result.matchAll(letters)].map(match => match.index);
  const parts = [];
  let start = 0, position = 0;
  for (let i = 1; i < lines.length; i++) {
    const left = tokens(lines[i - 1]).slice(-6);
    const right = tokens(lines[i]).slice(0, 6);
    if (!left || !right) return '';
    let cut = -1;
    for (const needle of [left + right, right, left]) {
      if (needle.length < 3) continue;
      const at = target.indexOf(needle, position);
      if (at < 0 || target.indexOf(needle, at + 1) >= 0) continue;
      cut = at + (needle === right ? 0 : left.length);
      if (cut > position && cut < offsets.length) break;
    }
    if (cut <= position || cut >= offsets.length) return '';
    const end = offsets[cut];
    const part = result.slice(start, end).trim();
    if (!safeSpeechRevision(lines[i - 1], part)) return '';
    parts.push(part);
    start = end;
    position = cut;
  }
  const tail = result.slice(start).trim();
  if (!safeSpeechRevision(lines.at(-1), tail)) return '';
  const restored = [...parts, tail].join('\n');
  return restored.length <= 6000 ? restored : '';
}
