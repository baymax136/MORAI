import { checkedSpeechRevision, correctSpokenValue, normalizeSpokenNumbers, protectLiterals, repairDurationEcho } from './speech-text.js';
import { confirmedSpeechTerms, contextualTerms, repairSocketPhrase, repairTechnicalList } from './speech-tools.js';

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
const listBreakCue = /^(?:第[一二三四五六七八九十\d]+(?:[、，,：:\s]|点(?![零一二三四五六七八九\d])|步|条|件事|个问题|个方面|个是)|(?:首先|其次|再次|最后|另外|接下来|总之|总的来说|总结一下)[，,：:\s])/;
const topicCue = /^(?:换个话题|再说一下|(?:然后[，,]?)?还有(?:另外)?一个(?:(?:非常|特别|比较|很)?重要的)?(?:问题|地方|需求|建议)|接下来(?:我|咱|请|再|要|需要|看|说|讲)|另外(?:我|还有|需要|请|想|关于|再)|最后(?:我|再|请|还要|一点|先)|另一方面|除此之外|总的来说)/;
const unfinished = /(?:一个|这个|那个|这种|以及|或者|并且|但是|因为|如果|关于|通过|使用|帮我|需要|想要|可以|改成|设为|设置为|然后|比如|包括|把|将|和|与|或|的|[，、,:：])$/;

export const PARAGRAPH_PAUSE_MS = 1600;

// Only use explicit discourse markers when a punctuation model misses
// boundaries. Never treat a pause inside an unfinished phrase as a sentence.
function clauseBreaks(line) {
  if (line.length < 14 || !cjkPresent.test(line)) return line;
  let start = 0;
  return line.replace(/[。！？；\n]|[，,]?(?:整体(?:的|上|来看|感觉|效果)|有时候(?:我|我们|可能|会)|顺便(?:再|请|帮|检查|看)|比如(?:说|输入|我们|可以)|还有(?:另外)?一个(?:(?:非常|特别|比较|很)?重要的)?(?:问题|需求|建议)|接下来(?:我|我们|请|再)|另外(?:我|还有|需要)|最后(?:我|再|请|先)|另一方面|除此之外|换个话题|总的来说)/g,
    (match, pos) => {
      if (match.length === 1) { start = pos + 1; return match; }
      const before = line.slice(start, pos).trimEnd();
      const cue = match.replace(/^[，,]/, '');
      if (before.length < 10 || unfinished.test(before) || /[：；“「"'（(]$/.test(before) ||
          /(?:考虑|关注|包括|以及|改善|优化|提高|提升|影响|从|对|看|是|说|让|觉得|认为|并|还|也|跟|在|想)$/.test(before)) return match;
      if (cue.startsWith('整体')) {
        return /(?:功能|系统|版本|产品|应用|工具|之后|以后|下来)$/.test(before) ? '，' + cue : match;
      }
      if (/^(有时候|顺便|比如)/.test(cue) && (before.length < 18 || !/^[，,]/.test(match))) return match;
      start = pos;
      return '。' + cue;
    });
}

// Work on masked text. Some offline dictation engines return no punctuation
// at all. In that case only split explicit enumerations or strong topic cues.
function startsTopic(next, length) {
  return topicCue.test(next) || (length >= 36 &&
    /^(?:(?:服务器|客户端|服务端)的?(?:端口号?|连接超时)(?:设|改|为|是)|以上内容(?:仅|只))/.test(next));
}

function paragraphLines(line) {
  if (!cjkPresent.test(line)) return line;
  if (!/[，。！？；：!?]./.test(line)) {
    const numbered = /第一(点|条|步|件事|个问题|个方面).{3,}第二\1/.test(line);
    const ordered = /首先.{3,}其次/.test(line);
    return line.replace(/第[二三四五六七八九十](?:点|条|步|件事|个问题|个方面)|其次|最后|另外还有一个问题|还有一个问题是|接下来我想说|换个话题/g,
      (cue, pos) => {
        if (!pos || unfinished.test(line.slice(0, pos))) return cue;
        const split = cue.startsWith('第') ? numbered : cue.length === 2 ? ordered : pos >= 12;
        return split ? '\n' + cue : cue;
      });
  }
  const lines = [];
  let start = 0, sentences = 0;
  for (const match of line.matchAll(/[。！？!?]+[”’」』）】》"]*|[，；：]/g)) {
    const end = match.index + match[0].length;
    const next = line.slice(end).trimStart();
    if (!next) break;
    const terminal = /^[。！？!?]/.test(match[0]);
    if (terminal) sentences++;
    const length = end - start;
    const newTopic = listBreakCue.test(next) || (terminal && (startsTopic(next, length) ||
      length >= 40 && /^(?:(?:我|我们)希望(?:即使|无论|在|能够|接下来)|以上(?:内容|信息)|(?:服务器|客户端|服务端)的?(?:端口|超时)|关于(?:另一个|下一个))/.test(next)));
    const continuation = /^(?:后端|前端)(?:主要|使用|采用)/.test(next) &&
      /(?:前端|后端).{1,64}(?:编写|开发|实现)。$/.test(line.slice(start,end)) && length<110;
    const long = terminal && !continuation && !/^(?:比如|例如|也就是说|其中|特别是|所以|因此|还可以|还支持|同时也)/.test(next) && (length >= 96 || (length >= 60 && sentences >= 2) ||
      (sentences >= 4 && length >= 36)) && next.length >= 12;
    if (!newTopic && !long) continue;
    lines.push(line.slice(start, end).trim());
    start = end;
    sentences = 0;
  }
  lines.push(line.slice(start).trim());
  return lines.join('\n');
}

// Re-evaluate the complete phone draft once local inserts have been removed.
// Respect existing speaker paragraphs and explicit formatting preferences.
export function formatPhoneParagraphs(text, { autoFormat = true, autoPunctuation = true } = {}) {
  if (!autoFormat || !text || text.length > 6000 || protectLiterals(text).hasLiterals ||
      /[“”「」『』"‘’']|逐字|保留原文/.test(text.replace(/(?<=[a-z])['’](?=[a-z])/gi,''))) return text;
  if (autoPunctuation) text = text
    // Keep a stack description together across short spoken pauses, then
    // start a new paragraph for the next subject. Respect blank lines.
    .replace(/((?:项目|应用|程序|工具|平台)。)[ \t]*\n(?=(?:它的|该项目的|这个项目的)?(?:前端|后端)(?:主要|使用|采用))/g,'$1')
    .replace(/((?:编写|开发|实现)。)[ \t]*\n(?=(?:后端|前端)(?:主要|使用|采用))/g,'$1')
    .replace(/((?:编写|开发|实现))。[ \t]*\n?[ \t]*(?=同时支持(?:通过|使用|在|用))/g,'$1，')
    .replace(/((?:实时连接|双向通信|长连接))。[ \t]*\n?(?=还(?:可以|支持|能)使用)/g,'$1，')
    // Keep a spoken sequence of numeric network settings together. Only
    // combine neighbouring statements with explicit fields and units.
    .replace(/((?:端口号?|连接超时(?:时间)?|重试间隔)(?:设置为|调整为|改为|设为|是|为)\s*\d{1,5}(?:\s*(?:毫秒|秒|分钟))?)。[ \t]*\n?[ \t]*(?=(?:连接超时(?:时间)?|重试间隔|最大重试次数)(?:设置为|调整为|改为|设为|是|为)\s*[\d零一二三四五六七八九十两]+\s*(?:毫秒|秒|分钟|次))/g,'$1，')
    .replace(/(重试次数(?:设置为|调整为|改为|设为|是|为)\s*[\d零一二三四五六七八九十两]+\s*次)，(?=当前(?:软件)?版本)/g,'$1。')
    .replace(/((?:增长|降低|提升|提高|减少)\s*\d+(?:\.\d+)?[%％](?:左右)?)。[ \t]*\n?(?=(?:内存|磁盘|带宽|CPU|显存)(?:占用|消耗|使用率)?(?:提升|下降|减少|降低))/g,'$1，')
    .replace(/(部署|配置完成|连接成功)[，,](?=(?:服务器|客户端|服务端)的?(?:端口号?|连接超时)(?:设|改|为|是))/g,'$1。')
    .replace(/(稍微|稍稍|适当)?(增加|减少|提高|降低|增大|缩小)一点。\s*(?=让(?:整个|这个|界面|页面|用户))/g,'$1$2一点，')
    .replace(/(声音|内容|信息|文字)。[ \t]*(?=避免将|避免把)/g,'$1，');
  return text.split('\n').map(line => line.length >= 48 ? paragraphLines(line) : line).join('\n');
}

// Common natural Chinese ABAB verb reduplications that must NOT be collapsed as stutters.
const naturalAbab = new Set([
  '讨论', '研究', '测试', '检查', '整理', '确认', '思考', '考虑', '沟通', '交流',
  '商量', '学习', '练习', '体验', '了解', '分析', '比较', '打扫', '收拾', '活动',
  '放松', '休息', '锻炼', '观察', '感受', '体会', '总结', '回顾', '梳理', '排查',
  '非常', '特别', '真的', '千万', '一定', '绝对', '重要', '反复', '务必', '再三',
  '验证', '演示', '调试', '琢磨', '核对', '核实', '复习', '预习', '准备', '安排'
]);

// A repeated syllable inside a known compound is different from a natural
// reduplication or two words sharing a character, e.g. “功能能用”.
const compounds = new Set([
  '莫名其妙', '不知不觉', '一模一样', '连续不断', '自然而然', '与此同时', '毫无疑问',
  '语音输入', '语音识别', '识别结果', '识别准确率', '使用体验', '智能分段', '自动纠错',
  '输入框', '麦克风', '快捷键', '连接状态', '操作逻辑', '开源项目', '超时时间', '准确率', '确认方案', '确认之后', '确认以后',
  '特别是', '比较快', '比较慢', '有时候', '然后再', '接下来', '下一步', '实际上', '基本上'
]);
function insideCompound(match, ch, pos, text) {
  for (const word of compounds) {
    const index = word.indexOf(ch);
    if (index < 0 || index === word.length - 1 || pos < index) continue;
    if (!index && (!/[输连麦快准识]/.test(ch) ||
        /(?:传输|运输|输出|相连|直连|语速快|正确识|认识|标准|允许连)$/.test(text.slice(Math.max(0, pos - 2), pos + 1)) ||
        (ch === '连' && /^(?:都|也)/.test(text.slice(pos + word.length + 1))))) continue;
    if (text.startsWith(word.slice(0, index), pos - index) && text.startsWith(word.slice(index), pos + 1)) return ch;
  }
  return match;
}

// Retain complete parallel clauses. An implicit restart must repeat the
// intent verb, abandon a bare platform name and continue with a predicate.
const restart = /(我(?:们)?(?:希望|想让|建议|觉得|认为|需要))(云端|本地端?|手机端?|电脑端?|移动端|桌面端|客户端|服务端|网页端|前端|后端|安卓端?)[，、,。][ \t\n]*(?:不对[，,]?)?\1(?=(?:手机|电脑|移动|桌面|客户|服务|网页|前|后|安卓|云|本地)端?[^，、。！？\n]{0,18}(?:可以|能够|应该|支持|保持|需要|都能|也能|能用|一致))/g;
const explicitRestart = /(我(?:们)?(?:希望|想让|建议|觉得|认为|需要|想要))([\u3400-\u9fff]{2,8})[，、,](?:不对|我?说错了|应该说|我的意思是)[，,]?\1(?=[\u3400-\u9fff])/g;

// Closed pairs only. Do not apply general prefix overlap to repeated
// instructions, quoted examples, numbers or natural Chinese reduplication.
// A false start and its replacement must be adjacent, share a specific
// object, and have no second value, quotation or list construction.
function repairCorrections(text) {
  return text.replace(/(当前|最新|目前|原来)版本号?[，,、。 \t\n]*(?=\1(?:软件|应用|系统|客户端|程序|固件|产品|项目)版本号?(?:是|为|已经|更新到|升级到|[ \t]*\d))|连接((?:实时|网络|远程|长|双向|安全)连接)[，,、。 \t\n]*(?=(?:建立|创建|保持|恢复)\2)/g,
    (match, version, connection, pos, input) => {
      const left = input.slice(Math.max(0, pos - 72), pos).split(/[。！？；\n]/).at(-1);
      if (/[不勿禁否未没别“「『"'‘]|保留|原文|强调|重复|列出|分别|如果|除非|对比|比较|查看|检查|删除|提交|推送|执行|先|再|之后|并且$/.test(left)) return match;
      if (connection && !/(?:WebSocket|TCP|MQTT|网络|客户端|协议|服务端|服务器|支持|通过|实现|使用|能够|可以)/i.test(left)) return match;
      return '';
    });
}

// Join only grammatically unfinished clauses with a matching predicate.
// A technical name by itself, a quoted example or an explicit break stays put.
function joinDictationClauses(text) {
  if (text.length > 6000 || /[“”「」『』"\x60]|逐字|原文|举例|翻译|字面|原样/.test(text)) return text;
  return text
    .replace(/(使用|通过|采用|基于|借助|支持)。[ \t]*\n?[ \t]*(?=[A-Za-z][\w+#-]{1,30}\b[ \t]*(?:和|与|或|、|编写|开发|进行|部署|实现|连接|提供|建立|构建|完成|创建|保持|来[一-鿿]))/g, '$1 ')
    .replace(/(预计|预期|估计)。[ \t]*\n?[ \t]*(?=(?:整体|总体|系统|运行|平均|性能|效率|速度|内存|成本|耗时)[^。！？\n]{0,16}(?:提升|提高|降低|减少|增加|缩短|下降|增长))/g, '$1')
    .replace(/((?:前端|客户端)[^。！？\n]{0,80}(?:编写|开发))(?=(?:后端|服务端)(?:主要)?(?:使用|采用|通过|用|基于))/g,'$1，')
    .replace(/(当我[^。！？\n]{2,48}时)。[ \t]*(?=我(?:可能|会|需要|希望|想))/g,'$1，');
}

// A long thinking pause may cause the recognizer to append a full stop
// or its fallback question mark halfway through an unfinished question.
const unfinishedHow = /(?:应该|可以|需要|接下来|考虑|想想|思考)(?:要)?(?:怎么|如何)$/;
const continueHow = /^(?:表达|描述|解释|说明|处理|解决|操作|设置|实现|优化|调整|安排|使用|做|说|写|改进)/;
function joinThinkingPause(text) {
  return text.replace(/(?:。|？|[.?](?!\d)|\n)[ \t]*\n?[ \t]*(?=[\u3400-\u9fff])/g, (separator, pos) => {
    const left = text.slice(Math.max(0, pos - 64), pos).split(/[。！？；\n]/).at(-1);
    const right = text.slice(pos + separator.length);
    const incomplete = /(?:我|我们)(?:希望|想要|打算|计划|需要)$/.test(left) &&
      /^(?:能够|可以|进一步|继续|尽量|把|让|在这个|为这个|优化|改进|支持|增加)/.test(right);
    return (incomplete || unfinishedHow.test(left) && continueHow.test(right)) &&
      !/[“「『"'‘]|原文|保留|举例|标题|翻译/.test(left) ? '' : separator;
  });
}

function repairPhraseEcho(text) {
  text = repairCorrections(text);
  // A false start must repeat its object after a more specific verb.
  text = text.replace(/((?:通过|使用|基于|借助)[ \t]*[A-Za-z][\w-]{1,28})[ \t]+(连接|通信|传输)(?:是|就是)[，,]?[ \t]*(?=(?:建立|实现|进行)(?:实时|双向|长|安全|远程)?\2)/g,
    (match, start, _, pos) => /[“「『"'不没勿禁]|原文|举例|翻译|定义|假如|如果/.test(text.slice(Math.max(0,pos-64),pos).split(/[。！？；\n]/).at(-1))
      ? match : start+' ');
  text = text.replace(/填写(?=编写)|整(?=简洁|简明|清晰|清爽|美观)/g, (match, pos, line) => {
    const left = line.slice(Math.max(0, pos - 96), pos).split(/[。！？；\n]/).at(-1);
    if (/[“「"']|原文|字样|拼写|翻译|不要|禁止|并非/.test(left)) return match;
    if (match === '整') return /(?:更加|看起来|显得|变得|更为|尽量|比较)$/.test(left) ? '' : match;
    return /(?:使用|采用|通过|用)[^，；]{0,64}\b(?:TypeScript|JavaScript|Python|C\+\+|Java|Go|Rust|Kotlin|Swift)[ \t]*$/i.test(left) ? '' : match;
  });
  text = text.replace(/(这次|本次|刚才|这个|当前)的[，。]?[ \t]*\1(?=的?(?:语音|录音|听写|输入|操作|任务|测试|设置|版本|请求|问题))|重新[，。]?(?=重试间隔)|有可[，。]?(?=有时候)|仅仅(?=用于(?:测试|验证|演示|调试))|更加的(?=协调|自然|流畅|稳定|清晰|方便|顺畅)/g,
    (match, start, pos) => {
      const left = text.slice(Math.max(0, pos - 48), pos).split(/[。！？；\n]/).at(-1);
      if (/[“「"']|原文|举例|比如|不是|不[仅只]|禁止|不得|并非|绝非|并不|[不没]$/.test(left)) return match;
      return start || (match === '仅仅' ? '仅' : match === '更加的' ? '更加' : '');
    });
  return text.replace(/(准确识别率|准确)(?:[，。][ \t]*)?识别准确率|服务端服务器(?=的?(?:端口|连接超时|重试间隔))|((?:增加|提高|降低|减小|增大|缩小|调整)一点)[，。][ \t]*\2(?=[，。！？；]|$)/g,
    (match, restart, repeated, pos) => {
      const left = text.slice(Math.max(0, pos - 80), pos).split(/[。！？；\n]/).at(-1);
      if (/[“「"']|原文|举例|比如|如果|不要|禁止|不得|分别|每次|客户端/.test(left)) return match;
      return repeated || (restart ? '识别准确率' : '服务器');
    });
}

function removeRestarts(text) {
  text = repairPhraseEcho(text);
  // Narrow incomplete restarts: require a completed grammatical continuation,
  // not just a repeated n-gram. Never remove a number or a negation.
  text = text.replace(/(?:非常|特别|比较)(?:有|是|的)[，, \t]*(?=(?:非常|特别|比较)(?:复杂|重要|清楚|准确|简单|方便|详细))|(?:重新|重复)(?=重试(?:间隔|次数|上限))|(?:间隔[，, \t]*)?重复间隔(?=[，,。 \t]*(?:设为|设置为|调整为|改为|是|为)[ \t]*[\d一二三四五六七八九十百千万]+[ \t]*(?:毫秒|秒|分钟))|(?:有可|有时可)(?=有时候(?:我|可能|会))/g,
    (word,pos,all)=>{
      const before=all.slice(0,pos).split(/[。！？；\n]/).at(-1);
      if (/[“「『"']|逐字|原文|举例|强调|保留|不要|禁止|如果|命令|变量名/.test(before)) return word;
      if (word.endsWith('重复间隔')) {
        const context=all.slice(Math.max(0,pos-64),pos+64);
        return /(?:连接|请求)超时/.test(context) && /重试次数|重试上限/.test(context) ? '重试间隔' : word;
      }
      return '';
    });
  // A restarted verb needs a matching verb and a new modifier. A bare
  // repetition, a negation or a quoted example should survive verbatim.
  text = text.replace(/(尽可能|尽量|尽快)地?(识别|处理|理解|表达|完成|显示|保存)[，。,\n]\s*(?:就|就是|我是说|应该)?\1(?:的|地)?(准确|快速|完整|清楚|清晰|及时|稳定|自然)(?:的|地)?\2(?=[\u3400-\u9fff])/g,
    (match, adverb, verb, how, pos) => /[不无没否别勿禁未“「『"']|原文|举例|翻译|重复/.test(text.slice(Math.max(0,pos-40),pos).split(/[。！？；\n]/).at(-1)) ? match : adverb + how + '地' + verb);
  text = text.replace(/(我(?:们)?(?:希望|需要|想让))\s*(?:android|安卓|手机|电脑|网页|移动|桌面)\s*(?:端|就能)[，、,]?\1(?=(?:手机|电脑|网页|移动|桌面|安卓)端(?:和|与|跟)[^，。！？]{1,15}(?:能够|可以|应该|保持|支持))/gi,
    (match, intent, pos) => /[不没勿禁别否“「"]/.test(text.slice(Math.max(0, pos - 12), pos)) ? match : intent);
  text = text.replace(/(暂时不要|先不要|暂时不|先不)进行[，,]\1(?=修改|提交|推送|安装|部署|打包|执行|操作)/g, '$1');
  const replace = (match, intent, fragment, pos) => {
    const prefix = text.slice(Math.max(0, pos - 32), pos).split(/[。！？；\n]/).at(-1);
    if (/[不无没勿禁别否未“「"零〇幺一二两三四五六七八九十百千]|删除|提交|推送|安装|重启|部署|执行|备份|如果|除非|先|再|保留|仅|只/.test(prefix + fragment)) return match;
    if (/^(?:手机|电脑|移动|桌面|客户|服务|网页|前|后|安卓|云|本地)端?(?:都|也|同样|一样)/.test(text.slice(pos + match.length))) return match;
    return intent;
  };
  return text.replace(restart, replace).replace(explicitRestart, replace);
}

// High-precision single characters that indicate spoken stutters when doubled (excludes natural AA like 看看/试试/想想/慢慢/等等/刚刚/常常/谢谢).
const stutterSingleChar = /([我你他她它这那的了是在就都也还把被让给和跟但要会能去来对从向为因所再又特然现没不只最更])\1+/g;
const compoundEnd = /(?:[功性智才全潜节动]能|[现正实存所]在|[需重主只]要|[机社学开]会|[显当虽既]然|[原所]因|[发出体]现)$/;
const stutterPrefixWord = /可(?=可以|可能|可是)|(?<!星期|周|礼拜|第|[零〇一二三四五六七八九十])一(?=一下|一起|一般|一直|一定|一个|一些)/g;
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

// Known tech acronyms often split into single spaced letters by bilingual streaming ASR (e.g. "A P I" -> "API").
const spacedAcronyms = Object.freeze({
  api: 'API', cdp: 'CDP', mcp: 'MCP', exe: 'EXE', ui: 'UI', ux: 'UX', ai: 'AI',
  cpu: 'CPU', gpu: 'GPU', ram: 'RAM', fps: 'FPS', ip: 'IP', ws: 'WS', wss: 'WSS',
  http: 'HTTP', https: 'HTTPS', url: 'URL', uri: 'URI', ssh: 'SSH', sql: 'SQL',
  sdk: 'SDK', vpn: 'VPN', pdf: 'PDF', npm: 'NPM', css: 'CSS', html: 'HTML',
  json: 'JSON', yaml: 'YAML', xml: 'XML', js: 'JS', ts: 'TS', os: 'OS', id: 'ID',
  app: 'App', vs: 'VS', vscode: 'VS Code', ipv4: 'IPv4', ipv6: 'IPv6'
});
const spacedLetterRun = /\b(?:[A-Za-z][ \t]+){1,5}[A-Za-z0-9]\b/g;

// Keep ambiguous pairs out of the global replacement list.
const builtinTypoRules = Object.freeze([
  ['语音转血', '语音转写'], ['语音转斜', '语音转写'], ['语音专写', '语音转写'],
  ['标点符浩', '标点符号'], ['标点福号', '标点符号'], ['不点符号', '标点符号'], ['表点符号', '标点符号'], ['白点符号', '标点符号'],
  ['断据', '断句'],
  ['流逝语音', '流式语音'], ['留式语音', '流式语音'],
  ['按住说化', '按住说话'],
  ['语音借口', '语音接口'], ['云端借口', '云端接口'], ['服务端借口', '服务端接口'],
  ['电击说话', '点击说话'], ['电击按钮', '点击按钮'], ['电击开始', '点击开始'],
  ['电击发送', '点击发送'], ['电击设置', '点击设置'],
  ['输入法框', '输入框'], ['输人框', '输入框'], ['快捷健', '快捷键'],
  ['错别子', '错别字'], ['错别自', '错别字'], ['语气此', '语气词'], ['语气次', '语气词'],
  ['麦可风', '麦克风'], ['卖克风', '麦克风'], ['扣得克斯', 'Codex'], ['考德克斯', 'Codex'],
  ['科德克斯', 'Codex'], ['扣德克斯', 'Codex'], ['吉特哈布', 'GitHub'], ['给特哈布', 'GitHub'],
  ['盖特哈布', 'GitHub'], ['查特GPT', 'ChatGPT'], ['查特gpt', 'ChatGPT'], ['恰特GPT', 'ChatGPT'],
  ['维埃斯科德', 'VS Code'], ['诺德JS', 'Node.js'], ['诺德js', 'Node.js'],
  ['莫莱', 'MORAI'], ['摩莱', 'MORAI'], ['磨莱', 'MORAI'], ['默莱', 'MORAI'], ['墨莱', 'MORAI'], ['魔莱', 'MORAI'],
  ['派森', 'Python'], ['拍森', 'Python'],
  ['以经', '已经'], ['做为', '作为'],
  ['哪么', '那么'], ['什吗', '什么'], ['怎吗', '怎么'],
  ['从启', '重启'], ['安庄', '安装'], ['按装', '安装'],
  ['下栽', '下载'],
  ['托盼', '托盘'], ['按牛', '按钮'], ['暗钮', '按钮'], ['延持', '延迟'], ['沿迟', '延迟'],
  ['长暗', '长按'],
  ['步署', '部署'],
  ['侧试', '测试'], ['策试', '测试'], ['文建', '文件'], ['配至', '配置'], ['赔置', '配置'],
  ['借面', '界面'], ['刷心', '刷新'], ['发颂', '发送'], ['取销', '取消'],
  ['保村', '保存'], ['删处', '删除'], ['山除', '删除'], ['修该', '修改'],
  ['工能', '功能'], ['摸型', '模型'], ['模形', '模型'], ['语因', '语音'],
  ['电闹', '电脑'], ['社置', '设置'], ['设至', '设置'], ['问提', '问题'],
  ['罗辑', '逻辑'], ['缓村', '缓存'], ['悬符', '悬浮']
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

// Flag suspicious port values without guessing which digit the speaker intended.
export function invalidSpeechPorts(text) {
  if (!text || !/端口|\bport\b/i.test(text)) return 0;
  const masked = protectLiterals(text).masked.replace(/“[^”]*”|「[^」]*」|"[^"\n]*"|'[^'\n]*'/g, ' ');
  const ports = /(?:端口号?|\bport\b)[ \t]*(?:(?:设置为?|改成|改为|设为?|是|为|用|[:：=])[ \t]*)?(-?\d+)(?![\w%％]|[.,]\d)/gi;
  let count = 0;
  for (const match of masked.matchAll(ports)) {
    const value = Number(match[1]);
    if (value < 0 || value > 65535) count++;
  }
  return count;
}

// Only repair homophones with supporting context. Durations alone do
// not distinguish a timeout setting from repeated failed connections.
function repairRetryInterval(text) {
  return text.replace(/(?<![不共合相协])(?:同时|同事|重拾|重式|重视)间隔(?=(?:时间)?(?:设置为|设为|改成|改为|为|是)[ \t]*\d+(?:\.\d+)?[ \t]*(?:毫秒|秒|分钟))/g,
    (word, pos) => {
      const left = text.slice(Math.max(0, pos - 72), pos).split(/[！？；]|\n\n/).at(-1);
      const next = text.slice(pos + word.length, pos + 70).split(/[！？；]|\n\n/)[0];
      if (/[“「『"']|原文|举例|保留|间隔相同|每隔|定时|采样|同步|心跳|不应|禁止|不要/.test(left + next)) return word;
      if (word === '同事间隔' && (!/(?:连接|请求|读取)超时/.test(left) || !/重试(?:次数|上限)|重连次数/.test(next))) return word;
      return /(?:连接|请求|读取)超时|重试次数|自动重试|失败重试|重连次数/.test(left + next) ? '重试间隔' : word;
    });
}

function repairSpokenContext(text) {
  // Adjacent native frames can put a sentence mark between the protocol
  // and its predicate. Restrict cross-frame spelling repair to network cues.
  text = repairSocketPhrase(text).replace(/(?<![\w./-])web[ \t]*(?:sircle|sirkle|socer|socker|circle|s[iy]rcu?it)[。.\n][ \t]*\n?(?=(?:建立|保持|进行|提供|实现)(?:实时|双向|长)?(?:连接|通信|通讯|推送))/gi,
    (phrase,pos) => /(?:通过|使用|支持|采用|基于|检查)[ \t]*$/.test(text.slice(Math.max(0,pos-12),pos)) &&
      !/[“「『"']|原文|举例|翻译/.test(text.slice(Math.max(0,pos-40),pos)) ? 'WebSocket ' : phrase);
  text = repairRetryInterval(text);
  text = text.replace(/连接超市时间(?=(?:设置为|设为|改为|改成|为|是)[ \t]*[\d零一二三四五六七八九十百两.]+[ \t]*(?:毫秒|秒|分钟))|其中[。 \t\n]*(?:切|取)到(?=的(?:任何|所有|相关)?(?:操作|步骤|指令|命令))|准确识别率|尽可能的准确的(?=识别|理解|表达|描述|判断|记录|转写)/g,
    (match, pos, line) => {
      const left = line.slice(Math.max(0, pos - 72), pos).split(/[。！？；\n]/).at(-1);
      if (/[“「『"']|原文|举例|保留字面|比如|字样|翻译/.test(left)) return match;
      if (match === '连接超市时间') return '连接超时时间';
      if (match === '尽可能的准确的') return '尽可能准确地';
      if (match === '准确识别率') return /(?:技术名词|技术术语|英文单词|专有名词)的?$/.test(left) ? '识别准确率' : match;
      return /(?:不要|不得|禁止|切勿)执行$/.test(left) ? '其中提到' : match;
    });
  return text.replace(/连续超时(?:时间)?(?=(?:设置为|设为|改为|改成|为|是)[ \t]*[\d零一二三四五六七八九十百两.]+[ \t]*(?:毫秒|秒|分钟))|所谓(?=系统(?:应该|需要|应当|就会|必须|可以|要)(?:自动|保留|继续|恢复|重新|记录|等待|保存|停止|处理|识别))|((?:能够|可以|希望|能|更|更加|尽量|尽可能|非常)准确)的(?=(?:理解|识别|表达|判断|描述|记录|预测|定位|转写)(?!率|力|度|结果|能力|方式|方法|模型|系统|工具|[，。！？；\n]|$))/g,
    (match, modifier, pos) => {
      const left = text.slice(Math.max(0, pos - 96), pos);
      const clause = left.split(/[。！？；\n]/).at(-1);
      if (/[“「"']|原文|举例|保留字面|比如|术语|字样/.test(clause)) return match;
      if (modifier) return /(?:一个|有|得到|做出|获得|形成|需要|要求|提供|追求)$/.test(clause) ? match : modifier + '地';
      if (match === '所谓') return /[，,。；\n]\s*$/.test(left) &&
        /(?:因为|既然|还没|没有|并未|还在|正在|已经|停顿|暂停|停下来|说完|结束|断开|离线)/.test(left) ? '所以' : match;
      const around = clause + text.slice(pos + match.length, pos + 60).split(/[。！？；\n]/)[0];
      return /端口|重试间隔|服务器|客户端|网络配置|WebSocket|请求地址/i.test(around) &&
        !/(?:次|发生|出现|故障|累计|连续失败)$/.test(clause) ? '连接超时时间' : match;
    });
}

export function fixAsrTypos(raw, { autoFixTypos = true, customReplacements = '' } = {}) {
  if (typeof raw !== 'string' || !raw) return '';
  const literals = protectLiterals(raw);
  let text = literals.masked;
  if (autoFixTypos) {
    text = text.replace(spacedLetterRun, match => {
      const joined = match.replace(/\s+/g, '').toLowerCase();
      return spacedAcronyms[joined] || match;
    });
    text = repairSpokenContext(contextualTerms(repairTechnicalList(text))).replace(/\bvscode\b/gi, 'VS Code');
    text = text.replace(/\bdocker\b(?=[ \t]*(?:进行|完成|实现|来)?(?:容器化|容器部署|部署|镜像|构建镜像))/gi,
      (word, pos) => /(?:使用|通过|借助|用|采用|支持|安装)[ \t]*$/.test(text.slice(0, pos)) &&
        !/[“「『"']|原文|拼写|翻译/.test(text.slice(Math.max(0, pos - 40), pos)) ? 'Docker' : word);
    text = text.replace(/(?:间重[复试]|重试重[复试])间隔(?=(?:时间)?(?:设为|设置为|是|为)?[ \t]*\d+[ \t]*(?:毫秒|秒|分钟))/g, '重试间隔')
      .replace(/以项内容(?=仅供|仅用于|只用于|仅限于)/g, '以上内容');
    text = text.replace(/自然的(?=衔接|连接起来|过渡到)/g, '自然地')
      .replace(/((?:不要|不得|禁止|暂不)提交(?:或(?:者)?|和|、))退送(?=[，。！？；]|$)/g, '$1推送');
    text = text.replace(/\bweb[ \t]*socket\b/gi, 'WebSocket').replace(/\bgithub\b/gi, 'GitHub');
    text = text.replace(/(?<!经|正|通|异|平|日|常)常按(?=说话|按钮|屏幕|图标|麦克风|语音键)/g, '长按')
      .replace(/(语音|文字|图像|人脸|自动|重新)(?:时别|实别)/g, '$1识别')
      .replace(/(?:时别|实别)(?=率|准确率|精度|引擎|模型|结果)/g, '识别')
      .replace(/(语音|文字|图像|人脸|自动|重新|觉得|感觉|认为|提高|提升|影响|优化)(?:是别|时别|实别)(?=的?(?:准确率|精度|结果|效果|速度|能力|成功率|错误率))/g, '$1识别')
      .replace(/^是别(?=的?(?:准确率|精度|结果|效果|速度|能力|成功率|错误率))/g, '识别')
      .replace(/(说|读|讲|跑|走|写|打字|输入|回答|反应|加载)的(?=(?:比较|特别|非常|太|很|有点|稍微|越来越)?[快慢](?:了|些|点|一点儿?)?(?:的时候|的话|时|就|[，。！？、]|$))/g, '$1得')
      .replace(/(莫名其妙|不知不觉|不由自主|自然而然|悄悄|慢慢|轻轻|逐渐)的(?=消失|出现|变化|变成|开始|结束|说话|说出|走开|离开|增加|减少|打开|关闭)/g, '$1地')
      .replace(/(GitHub\s*上(?:面)?的?)源项目(?!标)/g, (match, prefix, pos) =>
        /(?:移植|迁移|导入|复制|目标项目|目标仓库|原项目|源项目和)/.test(text.slice(Math.max(0, pos - 25), pos + 36)) ? match : prefix + '开源项目')
      .replace(/(自动|重新|一键|本地|远程)部属/g, '$1部署')
      .replace(/(提交|编写|源|修改|生成|检查)(?:带码|代吗)/g, '$1代码')
      .replace(/(错误|弹出|显示|操作|语音)提式/g, '$1提示')
      .replace(/我觉的(?=这|那|还|应|可|有|很|不)/g, '我觉得');
    text = text.replace(/先辈分(?=[，、。\s]*(?:然后再?|再)(?:删除|清空|重置|覆盖|更新|升级|修改|部署|执行|迁移))/g, '先备份');
    text = text.replace(/(语音|听写|转写|识别结果|文字|实时|自动)上[平瓶](?=$|[，。！？、\s]|模式|延迟|速度)/g, '$1上屏');
    text = text.replace(/自动排班/g, (match, pos) => {
      const clause = text.slice(Math.max(0, pos - 52), pos).split(/[。！？；\n]/).at(-1);
      if (/(员工|值班|轮班|班次|工时|考勤|不要|禁止)/.test(clause) || /^功能/.test(text.slice(pos + 4))) return match;
      return /(?:排版|格式|文字|文本|段落|错别字|错别子|标点|文档)[^，]{0,14}$/.test(clause) ||
        (clause.endsWith('并') && /错别[字子]|标点/.test(clause)) ? '自动排版' : match;
    });
    text = text.replace(/点鸡(?=按钮|设置|发送|开始|链接)/g, '点击');
    for (const [wrong, right] of builtinTypoRules) {
      if (text.includes(wrong)) text = text.split(wrong).join(right);
    }
  }
  const customRules = Array.isArray(customReplacements) ? customReplacements : parseReplacementRules(customReplacements);
  for (const [wrong, right] of customRules) {
    if (text.includes(wrong)) text = text.split(wrong).join(right);
  }
  return literals.restore(text);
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

export function cleanSpokenText(raw, { isFinal = true, autoFormat = true, autoPunctuation = true } = {}) {
  const literals = protectLiterals(typeof raw === 'string' ? raw : '');
  let text = cleanAsrSpaces(literals.masked);
  if (!text) return '';
  if (text.includes('\n')) {
    return literals.restore(text.split('\n').map(line => cleanSpokenText(line, { isFinal, autoFormat, autoPunctuation })).filter(Boolean).join('\n'));
  }

  // 1. Remove pure hesitation fillers and spoken pause particles.
  text = text.replace(leadingFillers, '');
  text = text.replace(inlineHesitation, '');
  text = text.replace(boundedFillers, '$1');
  if (isFinal) {
    if (autoPunctuation) text = text.replace(/((?:改成|改为|设为|设置为)[红橙黄绿青蓝紫黑白灰粉]色)(?=(?:输入框|文本框|按钮|页面|窗口|字体)的(?:宽度|高度|大小|间距|颜色))/g, '$1。');
    text = correctSpokenValue(text);
    text = removeRestarts(text);
    text = text.replace(midClauseNeParticle, '$1');
    text = text.replace(clausePauseParticle, '$1');
    text = text.replace(trailingFillerAfterPunct, '');
    text = text.replace(danglingPeriodBeforeContinue, '$1');
  } else {
    text = text.replace(midClauseNeParticle, '$1');
  }

  // 2. Collapse spoken stutters and repeated words/phrases (preserving natural Chinese reduplications).
  const collapse = (match, phrase, pos, line) => {
    if (naturalAbab.has(phrase) || /[零〇幺一二两三四五六七八九十百千\d不勿没别禁否未]/.test(phrase)) return match;
    const left = line.slice(Math.max(0, pos - 40), pos);
    if (/[“「『"']|原文|重复说|强调|逐字|一遍遍/.test(left)) return match;
    return phrase;
  };
  let previous;
  let guard = 0;
  do {
    previous = text;
    text = text
      .replace(tripleSingleChar, collapse)
      .replace(/([\u3400-\u9fff])\1/g, insideCompound)
      .replace(stutterSingleChar, (match, word, pos, value) =>
        compoundEnd.test(value.slice(Math.max(0, pos - 1), pos + 1)) ? word + word : word)
      .replace(stutterPrefixWord, '')
      .replace(consecutivePhraseRepeat, collapse)
      .replace(crossPunctPhraseRepeat, collapse);
    guard++;
  } while (text !== previous && guard < 4);

  // 3. Tidy punctuation artifacts left after filler removal and format inline numbered lists.
  text = text
    .replace(/^[，、；：。]+/, '')
    .replace(/[，、]{2,}/g, '，')
    .replace(/[，、]([。！？])/g, '$1')
    .replace(/([。！？])[，、]+/g, '$1');

  if (isFinal && autoFormat) text = paragraphLines(text);

  return literals.restore(text.trim());
}

export function formatAsrText(raw, { autoFormat = true, isFinal = true, autoPunctuation = true } = {}) {
  const literals = protectLiterals(typeof raw === 'string' ? raw : '');
  const text = cleanAsrSpaces(literals.masked);
  if (!autoFormat || !text) return literals.restore(text);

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

    if (isFinal && autoPunctuation) {
      // A pause can finalize the first half of a setting before the speaker
      // supplies its value. Rejoin only these adjacent parts on the same line.
      out = joinThinkingPause(out).replace(/(改成|改为|设为|设置为)。[ \t]*(?=\d)/g, '$1 ')
        .replace(/(看看|想想|考虑一下)(接下来|下面|之后)。(?=(?:应该|可以|需要|要)?怎么)/g, '$1$2')
        .replace(/(端口号?(?:改成|改为|设为|设置为)?\s*\d{1,5})\s*连接[，,](?=超时(?:时间|时长)?(?:改成|改为|设为|设置为|为|是))/g, '$1，连接')
        .replace(/(根据(?:上下文|语义|内容))、(?=智能分段|自动分段|自动纠错)/g, '$1')
        .replace(/(分段|纠错|转写|识别|排版)等(?=(?:用户|我|对方)(?:继续|再次|开始|重新)[^，。！？]{1,10}的时候)/g, '$1。等')
        .replace(/(\d)。[ \t]*(?=(?:毫秒|秒钟?|分钟|小时|像素)(?:[，。！？、]|后|内|再|$))/g, '$1 ');
      out = clauseBreaks(out)
        .replace(/的时候。(?=有时候(?:我|可能|会))/g, '的时候，')
        .replace(/[，,](?=以上内容(?:仅供|仅用于|只用于|仅限于))/g, '。')
        .replace(/(识别准确率|识别率|测试结果)(?=服务器的?端口|连接超时时间|重试间隔)/g, '$1。');
    }
    return isFinal ? paragraphLines(out) : out;
  }).filter(Boolean);

  return literals.restore(lines.join('\n'));
}

export function applyFallbackPunctuation(raw) {
  const text = cleanAsrSpaces(raw);
  if (!text || text.length < 2 || terminalPunct.test(text)) return text;
  if (!cjkPresent.test(text)) return text + '.';
  if (questionSuffix.test(text) || questionCue.test(text)) return text + '？';
  return text + '。';
}

function joinPercentage(text) {
  return text.replace(/(提升|提高|增长|增加|下降|降低|减少)。\s*(?=\d+(?:\.\d+)?[ \t]*[%％])/g,
    (word, verb, pos) => /[“「『"']|原文|举例/.test(text.slice(Math.max(0, pos - 48), pos).split(/[。！？；\n]/).at(-1)) ? word : verb + ' ');
}

// Repair only explicit restarts that straddle a confirmed pause. Numbers,
// commands, quoted examples and code do not participate in a value rewrite.
export function repairPauseText(text, { autoClean = true, normalizeNumbers = true, autoPunctuation = true, autoFixTypos = true } = {}) {
  if (!text || text.length > 6000 || protectLiterals(text).hasLiterals) return text;
  if (autoClean && autoPunctuation) text = joinDictationClauses(text);
  if (autoFixTypos) text = repairSpokenContext(repairTechnicalList(text));
  if (!autoClean) return text;
  if (normalizeNumbers) text = repairDurationEcho(text);
  text = removeRestarts(text);
  if (autoPunctuation) text = joinThinkingPause(joinPercentage(text)).replace(/的时候。(?=有时候(?:我|可能|会))/g, '的时候，');
  if (autoPunctuation && !/[“”「」『』"'‘’]|原文|逐字|照抄/.test(text)) {
    text=text.replace(/(看看|看一下|测试一下|试试)[，,]?(在[\u3400-\u9fff]{1,8}的)。[ \t]*\n?(?=(?:环境|场景|条件|情况)(?:下|中|里))/g,'$1$2')
      .replace(/((?:测试|试试|体验|检查)[^。！？\n]{0,20}(?:功能|效果|表现))。(?=看看[，,]?(?:在|能否|能不能|是否))/g,'$1，')
      .replace(/((?:系统|程序|设备|应用|客户端|服务端|用户|我们|它)(?:也|还|都|就)?(?:能够|可以|应该|需要))。[ \t]*\n?(?=尽可能|尽量|自动|及时|准确地|继续|直接)/g,'$1')
      .replace(/((?:完成|保存|识别|输入|修改|生成)的(?:内容|文字|信息|数据))。[ \t]*\n?(?=并且(?:根据|按照|继续|自动|保留))/g,'$1，')
      .replace(/(思考一下|想一想|想一下|考虑一下)。[ \t]*\n?[ \t]*(?=接下来[，,]?(?:应该怎么|该怎么|怎么|如何|要不要))/g,'$1，');
  }
  if (autoFixTypos && !/[\x60“”「」『』"'‘’]|原文|逐字|照抄|字面|举例|翻译/.test(text)) {
    // Require a real network transport and a connection predicate. A
    // link to a live page, document or address must stay a link.
    text=text.replace(/(\b(?:WebSocket|TCP|SSH|MQTT)\b[ \t]*(?:建立|保持|维持|创建)(?:实时|双向|长|安全))链接(?=[，。！；、\s]|$)/gi,'$1连接')
      .replace(/(把[^，。！？\n]{2,20}?)完整的(?=(?:保留|保存|记录|显示|还原|传输|呈现)(?:下来|起来|出来|到|在))/g,'$1完整地');
    // The first clause has a transitive verb without an object; the
    // second asks for the object. Never merge two complete requests.
    if (autoPunctuation) text=text.replace(/(^|[，。！？,!?；;\n]|的时候)([ \t]*)((?:你|您|你们)(?:希望|想要|打算))改[，,][ \t]*\3(?=哪(?:个|些|一项|一处)[\u3400-\u9fff]{0,12}(?:变|改|调整|显示|增加|减少))/g,
      (word,mark,space,subject,pos,line)=>/如果|除非|不要|禁止|比如|是否|重复|强调|原样/.test(line.slice(0,pos).split(/[。！？\n]/).at(-1)) ?
        word : mark+space+subject);
    text=text.replace(/((?:已经|刚刚|目前已)(?:识别|生成|保存|处理|转写|输入|修改|翻译))的完成的(?=内容|文字|数据|结果|部分|信息|文件)/g, '$1完成的')
      .replace(/(尽可能|尽量)[地的]?准确[地的](?=(?:识别|理解|转写|判断|表达|描述|记录)(?:我|你|他|她|其|这|每|所|用|出|到))/g,'$1准确地')
      .replace(/(更加|更为)的(?=简洁|清晰|准确|直观|协调|流畅|稳定|自然)/g,'$1');
  }
  const guarded = /[“”「」『』"'不别无没勿禁否未]|如果|除非|假如|原文|举例|比如|提交|推送|删除|执行/;
  const rewrite = (match, left, right, pos, input) => {
    const prefix = input.slice(0, pos).split(/[。！？；\n]/).at(-1);
    // A marked restart in the speaker's own request can follow 比如.
    // Preserve literal examples, conditions, negatives and quoted commands.
    const request = /我(?:希望|想要|想让|需要|建议)[^。！？]{0,64}比如(?:说)?[，,]?把[^，,]{1,18}$/.test(prefix)
      && /色要?(?:改|设)/.test(left);
    return guarded.test(request ? prefix.replace(/比如(?:说)?(?=[，,]?把)/, '') : prefix) ? match : left + right;
  };
  return text
    .replace(/((?:颜色|背景色|字体色|配色)要?(?:改成|改为|设为|设置为))[红橙黄绿青蓝紫黑白灰粉]色[。！？,，\n]\s*(?:不对|我?说错了)[。！,，\s]*(?:改成|改为|设为|设置为)([红橙黄绿青蓝紫黑白灰粉]色)(?=$|[，。！？；,.!?;\n])/g, rewrite)
    .replace(/(我(?:们)?(?:希望|想让|需要))\s*(?:Android|安卓|手机|电脑|网页|移动|桌面)\s*(?:端|就能)[。！？,，\n]\s*\1((?:手机|电脑|网页|移动|桌面|安卓)端(?:和|与|跟)(?:手机|电脑|网页|移动|桌面|安卓)端(?=能够|可以|应该|保持|支持|使用))/gi, rewrite)
    .replace(/(看看接下来|想想接下来|考虑一下接下来|思考一下)[。\n]\s*(?=应该怎么|该怎么|如何|要不要)/g, '$1')
    .replace(/((?:超时(?:时间)?|重试间隔|等待时间|延迟)(?:设置为|改成|设为|为|是)?\s*\d+)[。\n]\s*(?=毫秒|秒钟?|分钟|小时)/g, '$1 ')
    .replace(/((?:端口号?|超时时间|重试间隔)(?:设置为|改成|改为|设为))[。\n]\s*(?=\d)/g, '$1 ');
}

export function shouldStartNewParagraph(text, { hasPrevious, previousText = '', pauseGapMs, autoFormat = true } = {}) {
  if (!autoFormat || !hasPrevious) return false;
  if (pauseGapMs <= 96 && /颜[。，]?$/.test(previousText) && /^(?:色|是)要?(?:改|设)/.test(text)) return false;
  if (/(?:设为|改成|改为|设置为|端口号?|版本号?)\s*[，。,:：]?$/.test(previousText) &&
      /^\s*[\d零〇幺一二两三四五六七八九十百千]/.test(text)) return false;
  if (/\d\s*[，。,:：]?$/.test(previousText) && /^(?:毫秒|秒钟?|分钟|小时|像素)(?:[，。！？、]|后|内|再|$)/.test(text)) return false;
  if (/^(?:不对|我?说错了)[，,。\s]*(?:改成|改为|设为|设置为)/.test(text)) return false;
  if (/(?:看看接下来|想想接下来|思考一下)[。？]?$/.test(previousText) && /^(?:应该怎么|该怎么|如何|要不要)/.test(text)) return false;
  if (/(?:我|我们)(?:希望|想要|打算|计划|需要)[。？]?$/.test(previousText) &&
      /^(?:能够|可以|进一步|继续|优化|改进|支持|增加)/.test(text.trimStart())) return false;
  if (unfinishedHow.test(previousText.replace(/[。？?.]$/, '')) && continueHow.test(text.trimStart())) return false;
  if (pauseGapMs < 3000 && unfinished.test(previousText.replace(/[。！？]$/, ''))) return false;
  if (pauseGapMs >= PARAGRAPH_PAUSE_MS) return true;
  // Noise can bridge a pause. A complete sentence followed by a clear
  // change of subject is the same boundary as in paragraphLines().
  const length = previousText.trim().length;
  if (length >= 12 && /[。！？!?]$/.test(previousText.trimEnd()) && startsTopic(text.trimStart(), length)) return true;
  return pauseGapMs >= 750 && (listBreakCue.test(text) || topicCue.test(text));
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
  normalizeNumbers = true,
  autoFormat = true,
  autoPunctuation = true,
  autoFixTypos = true,
  customReplacements = ''
} = {}) {
  let text = typeof raw === 'string' ? raw : '';
  if (!text.trim()) return '';
  if (autoClean && autoPunctuation && text.includes('。') && !protectLiterals(text).hasLiterals)
    text = joinDictationClauses(text);
  if (normalizeNumbers) {
    const literals = protectLiterals(text);
    text = literals.restore(normalizeSpokenNumbers(autoClean ? repairDurationEcho(literals.masked) : literals.masked));
  }
  if (autoClean) {
    // Decide sentence boundaries once, after term and typo correction.
    text = cleanSpokenText(text, { isFinal: true, autoFormat: false, autoPunctuation });
  }
  if (autoFixTypos || customReplacements) {
    text = fixAsrTypos(text, { autoFixTypos, customReplacements });
  }
  if (autoPunctuation && /[。？\n]/.test(text)) {
    const literals = protectLiterals(text);
    text = literals.restore(joinThinkingPause(joinPercentage(literals.masked)));
  }
  return formatAsrText(text, { autoFormat, autoPunctuation });
}

// Apply the same term agreement test at every handoff. A client checking a
// server correction must not discard a valid spelling, or trust new numbers.
export function checkTranscriptRevision(source, candidate, { autoFixTypos = true } = {}) {
  if (!candidate?.trim() || candidate.length > 6000) return '';
  // A late pass ending in a conjunction or missing a measured object
  // cannot remove a complete tail from an otherwise matching draft.
  const compact = value => value.replace(/[\s，。！？、；：,.!?;:]/g,'');
  const original = compact(source || ''), next = compact(candidate);
  if (original.startsWith(next) && original.length===next.length+1 &&
      /(?:项目|颜色|内容|操作|消息|输入|文字|连接|状态|时间|间隔|版本|数据|按钮|识别|完成|保持|超时)$/.test(original)) return '';
  if (original.startsWith(next) && original.length > next.length &&
      /(?:和|与|以及|或者|并且|希望|需要|能够|应该|可以|通过|设置为|我的|的)$/.test(next)) return '';
  if (/(?:内存|磁盘|空间|带宽)占用(?:减少|增加|降低|提升)/.test(original) &&
      !next.includes('占用') && original.replace('占用','') === next) return '';
  let baseline = autoFixTypos ? confirmedSpeechTerms(source, candidate) : source;
  if (autoFixTypos && !protectLiterals(baseline).hasLiterals) {
    // Only admit an independently confirmed spelling. All other facts
    // (including every number, negation and operation) still have to match.
    const corrected = repairRetryInterval(repairSocketPhrase(baseline));
    if (corrected !== baseline && corrected.replace(/\s/g,'') === candidate.replace(/\s/g,'')) baseline = corrected;
  }
  return checkedSpeechRevision(baseline, candidate);
}
