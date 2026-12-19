import {normalizeSpokenNumbers, protectLiterals, revisionGuard} from './speech-text.js';

// A small domain lexicon shared by the phone and the offline recognizer.
// Unknown syllables never compare equal. Do not treat arbitrary names as
// misspellings or force Mandarin readings onto identifiers.
const sound=new Map();
for (const group of [
  'jian 建见件间简键坚检健监渐兼减剪尖箭鉴践', 'bian 遍编便边变辩辨扁',
  'lian 连联练链脸廉恋', 'li 立力利历理里李礼丽例离粒励梨',
  'jie 接节解结街届借界截介洁捷阶杰', 'xie 协写谢卸斜些',
  'shi 试时事是识视十实拾室始式适示师市世使失释势', 'ci 次词此辞刺磁',
  'chong 重充冲虫', 'tong 同通童统桶', 'cong 从丛聪', 'zhong 中种终钟众',
  'zhi 之质只制至知值置指志纸直支职智治执致', 'zi 字子自资',
  'yu 语鱼遇于预玉与余域御育雨欲', 'yi 疑已以意义易议译艺依衣亿益宜移异',
  'yin 音因引银印饮隐', 'ying 应影英映营硬迎', 'yan 言验延研演眼颜严',
  'shu 输书数术述树属熟鼠署殊舒', 'ru 入如乳', 'qu 区去取曲驱趣',
  'qi 器起期气其七齐启企骑奇', 'wu 务五物无误武午舞屋吴悟', 'fu 服复付符附府负幅辅副福富浮',
  'fa 发法罚', 'song 送松宋', 'qing 清请情轻青庆晴', 'qiu 求球秋',
  'huan 缓换环还欢', 'cun 存村寸', 'du 读度独都督毒', 'xian 线限现显先险闲',
  'shuai 率帅摔', 'lü 绿旅律虑', 'lu 路录陆露卢鲁', 'jing 径经景境静精京净竟',
  'duan 端段短断', 'dian 点电店典垫', 'zai 在再载', 'zuo 作做坐左',
  'pei 配陪培佩', 'shuo 说硕', 'suo 所锁缩索'
]) {
  const [syllable,chars]=group.split(' ');
  for (const ch of chars) sound.set(ch,syllable);
}

function cost(a,b) {
  if (a===b) return 0;
  const x=sound.get(a),y=sound.get(b);
  if (!x || !y) return 1;
  if (x===y) return .04;
  const split=s=>s.match(/^(zh|ch|sh|[bpmfdtnlgkhjqxrzcswy])?(.*)$/).slice(1);
  const [i,r]=split(x),[j,s]=split(y);
  if (r===s) {
    if (i?.[0]===j?.[0]) return .16;
    if ([i,j].every(v=>/^(?:z|c|s)h?$/.test(v))) return .24;
    return .42;
  }
  if (i===j && r.replace(/n$/,'')===s.replace(/n$/,'')) return .24;
  if (i===j && (r.replace(/g$/,'')===s.replace(/g$/,'') || r[0]===s[0])) return .32;
  return 1;
}

// Alignment permits one missing syllable. A visually similar character or
// a single matching syllable alone cannot authorize a replacement.
export function soundDistance(a,b) {
  if (!a || !b || Math.max(a.length,b.length)>12 || Math.abs(a.length-b.length)>1) return 1;
  let prev=Array.from({length:b.length+1},(_,j)=>j*.79);
  for (const ch of a) {
    const row=[prev[0]+.79];
    for (let j=0;j<b.length;j++)
      row.push(Math.min(prev[j]+cost(ch,b[j]),prev[j+1]+.79,row[j]+.79));
    prev=row;
  }
  return prev[b.length]/Math.max(a.length,b.length);
}

const literal=s=>/[\x60“”「」『』"‘’]|逐字|原文|示例|引用|拼写|照抄|字面|不要纠错|举例|翻译|叫做|名叫|命令/.test(s) ||
  protectLiterals(s).hasLiterals;
const compact=s=>s.replace(/[，。！？、；：,!?;:\s]/g,'').toLowerCase();
const locked=/[A-Za-z\d零〇幺一二两三四五六七八九十百千万亿不没无否勿未禁]|删除|撤销|启动|停止|修改|改为|改成|执行|提交|推送|确认|保存|允许|如果|除非|只有|开关|关闭|开启/;
const network=/(?:连接|超时|重试|网络|请求|服务器|端口|客户端|协议|网关|接口)/;
const speaking=/(?:语音|听写|录音|说话|识别|麦克风|口述|朗读|转写)/;
// Change only the slot between both anchors. A probe may return just the
// local phrase, but its surrounding words must match the same occurrence.
const slots=[
  {pattern:/(\b(?:WebSocket|TCP|HTTPS?|Socket|SSH|MQTT|UDP|TLS|RPC)\b[ \t]*)([\u3400-\u9fff]{2})((?:实时|双向|长|安全|持久|远程)?(?:连接|通信|会话))/ig,
    target:'建立',limit:.27},
  {pattern:/((?:开始|继续|暂停|结束|停止|恢复)了?(?:这|本|那))([\u3400-\u9fff]{2,3})(输入|识别|听写|转写)/g,
    target:'次语音',limit:.44,topic:speaking},
  {pattern:/((?:读取|清理|刷新|更新|清空)(?:本地|浏览器|页面|磁盘|内存)?)([\u3400-\u9fff]{2})(数据|文件|目录|记录|内容)/g,
    target:'缓存',limit:.10},
  {pattern:/((?:文件|项目|安装|输出|下载|工作区)的?)([\u3400-\u9fff]{2})(错误|不存在|过长|无效|为空)/g,
    target:'路径',limit:.10},
  {pattern:/((?:重新|再次|正在|尝试|需要))([\u3400-\u9fff]{2})(服务器|客户端|数据库|网络|网关)/g,
    target:'连接',limit:.10,topic:network}
];

function* oddSlots(text) {
  for (const rule of slots) {
    for (const m of text.matchAll(rule.pattern)) {
      const [,left,word,right]=m;
      if (word===rule.target || locked.test(word) || soundDistance(word,rule.target)>rule.limit) continue;
      yield {...rule,left,right,word,at:m.index+left.length};
    }
  }
}

const hostGlitch=/(?:^|[，。；\n])((?:[服符付复][物伍误务][去区气期]|[我务物误无][去区气期])[的了])(端口号?(?:设置为|设为|为|是)\s*\d{1,5})(?!\d)/g;
export function suspicion(text) {
  if (!text || text.length>400 || literal(text)) return;
  const span=oddSlots(text).next().value;
  if (span) return {center:(span.at+span.word.length/2)/text.length};
  const port=text.match(hostGlitch)?.[0];
  if (port) return {center:(text.indexOf(port)+port.length/2)/text.length};
}

export function phraseVote(source,{heard='',phrase='',extra='',previous='',following=''}={}) {
  if (!source || source.length>600 || literal(source) || /(?:示例|逐字|原文|照抄|引用)[，。:\s]*$/.test(previous)) return;
  const evidence=[heard,phrase,extra].map(s=>typeof s==='string' && s.length<=600 && !literal(s)?compact(s):'');
  const nearby=previous.slice(-70)+source+following.slice(0,70);
  let result=source;
  for (const {left,right,target,topic,word,at} of [...oddSlots(source)].reverse()) {
    if (topic && !topic.test(nearby) && !evidence.some(s=>s.includes(target+right))) continue;
    const anchor=compact(left+target+right);
    if (!evidence.some(s=>s.includes(anchor) && s.indexOf(anchor)===s.lastIndexOf(anchor))) continue;
    const original=compact(left+word+right);
    if (compact(source).indexOf(original)!==compact(source).lastIndexOf(original)) continue;
    // A proposal containing a different instruction or literal cannot
    // supply evidence for a whole-sentence change.
    if (!evidence.some((s,i)=>s.includes(anchor) && (i>0 ||
      !revisionGuard(source,heard) || compact(source).replace(original,anchor)===s))) continue;
    result=result.slice(0,at)+target+result.slice(at+word.length);
  }
  if (network.test(nearby)) result=result.replace(hostGlitch,(all,prefix,field)=>{
    const label='服务器的'+compact(field);
    // A proper name is high-risk. Demand two separate listening passes
    // that both heard the host noun and the same complete port number.
    const supports=s=>s.includes(label) && s.indexOf(label)===s.lastIndexOf(label) &&
      !/\d/.test(s[s.indexOf(label)+label.length]||'') && !/客户端|路由器|代理|网关|不|禁止|勿/.test(s);
    const [heardHost,localHost,jointHost]=evidence.map(s=>supports(normalizeSpokenNumbers(s)));
    if (!heardHost || !(localHost || jointHost)) return all;
    return all.replace(prefix,'服务器的');
  });
  if (result!==source && !revisionGuard(source,result)) return {text:result,decision:'sound',vote:'partial'};
}

// A broken start that repeats the noun at the end of a longer field name.
// A preceding modifier ("采样间隔") or a deliberate comparison is not a restart.
export function cleanFieldRestarts(text,format={}) {
  if (!text || text.length>6000 || format.autoClean===false || format.autoFixTypos===false || literal(text)) return text;
  const next=text.replace(/(^|[，,。；！\n]\s*)(间隔|次数|时间|大小|长度|速度|地址|端口)[，,。 \t]*(重试|刷新|采样|请求|超时|等待|缓存|文件|下载|上传|服务|监听)\2(?=(?:设置为|设为|调整为|改为|为|是)\s*[\d零一二三四五六七八九十])/g,
    (all,sep,key,word,at)=>{
      if (/(?:保留|原样|不要|禁止|分别|比较|对比|如果|除非)[^，。；\n]{0,14}$/.test(text.slice(Math.max(0,at-18),at))) return all;
      const known=/^(?:重试间隔|重试次数|刷新间隔|采样间隔|请求次数|超时时间|等待时间|缓存大小|文件大小|文件长度|下载速度|上传速度|服务端口|监听端口)$/;
      return known.test(word+key) && !revisionGuard(all,sep+word+key)?sep+word+key:all;
    });
  return next;
}

// Keep role and object order stable even when two actions have the same
// verb or a model keeps the number of negations but moves their scope.
const roles=/生产(?:环境|库|服务器)|测试(?:环境|库|服务器)|预发布环境|开发环境|源目录|目标目录|原文件|备份文件|客户端|服务端|服务器|公网|内网|本地|远程|只读|读写|允许|拒绝|禁止|不要|不得|取消|之前|之后|除非|仅当|否则|成功|失败|增加|减少|升高|降低|上限|下限|最大|最小|启用|禁用|导入|导出|上传|下载/g;
export function consistentIntent(before,after) {
  if (!before || !after || before.length>6000 || after.length>6000) return false;
  const a=compact(before),b=compact(after);
  if (a===b) return true;
  const sequence=s=>(s.match(roles)||[]).join('|');
  if (sequence(a)!==sequence(b)) return false;
  if (suspicion(after) && !suspicion(before)) return false;
  // Verify direction as well as the verbs. Never exchange two endpoints
  // or two options of the same kind in an otherwise fluent rewrite.
  const groups=s=>Array.from(s.matchAll(/(?:从|把|将|由|到|至|为|成)(红色|蓝色|橙色|绿色|黄色|白色|黑色|手机端|电脑端|网页端|安卓端|来源|目标|线上|线下|左侧|右侧|左边|右边)/g),m=>m[1]).join('|');
  return groups(a)===groups(b);
}

// Read both sides of a break. Only join a syntactically unfinished clause,
// never a question, quoted example, or the end of a complete instruction.
export function contextualDraft(text,format={}) {
  if (!text || text.length>6000 || literal(text)) return text;
  let draft=cleanFieldRestarts(text,format);
  if (format.autoClean!==false) {
    // Only after a named tool or language. A boundary like 主编编写
    // or a deliberate spoken repetition must survive normal cleanup.
    draft=draft.replace(/((?:使用|采用|通过|利用|用)(?:的是)?[ \t]*[A-Za-z][A-Za-z0-9+#.-]{0,31}(?:[ \t]*(?:和|与|、)[ \t]*[A-Za-z][A-Za-z0-9+#.-]{0,31}){0,4}[ \t]*(?:进行)?)(?:编(?=编写|编译)|构(?=构建)|部(?=部署)|调(?=调试)|开(?=开发))/g,'$1');
    draft=draft.replace(/(^|[，。；！\n])(请把|请帮我|我希望|我准备|我们需要|我想先|麻烦把|能否把)[，, \t]*\2(?=[\u3400-\u9fffA-Za-z])/g,'$1$2');
    if (format.autoPunctuation!==false) draft=draft
      .replace(/((?:因为|由于|既然|当我|如果)[^。！？；\n]{4,42})。[ \t]*\n?(?=所以|因此|那么|就需要|就应该)/g,'$1，')
      .replace(/(即使[^。！？；\n]{3,36})。[ \t]*\n?(?=(?:我们|我|系统|程序|用户)也(?:能|会|应该|需要|可以))/g,'$1，')
      .replace(/(尽可能)[的地](准确|正确|完整|自然|清晰)(?=识别|理解|还原|呈现|转写|表达|显示)/g,'$1$2地')
      .replace(/((?:考虑|思考|想)一下)。[ \t]*\n?(?=接下来(?:应该|该|要|怎么|如何))/g,'$1，')
      .replace(/((?:我们|我|系统|程序|用户)(?:仍然|也|还|就)?(?:希望|需要|应该|能够))。[ \t]*\n?(?=继续|尽可能|尽量|进一步|根据|通过)/g,'$1');
  }
  if (format.autoFixTypos!==false) {
    if (format.autoClean!==false) draft=draft.replace(/((?:保留|显示|沿用|恢复|接着|继续))自(?=(?:前面|刚才|上文)已经(?:识别|保存|整理|输入|处理|完成|生成|确认))/g,'$1');
    // Require the speech domain on both sides of a broken word. No
    // identifier, verb, quantity or negation is inside the replacement.
    draft=draft.replace(/((?:开始|继续|暂停|结束|恢复)了?[这本那])([质知只志][疑意音因])(输入|识别|转写)/g,
      (all,lead,part,tail,at)=>{
        const left=draft.slice(Math.max(0,at-128),at),right=draft.slice(at+all.length,at+100);
        if (!/(?:说话|听写|语音|录音|口述|表达|朗读)/.test(left) ||
            !/(?:识别|录音|转写|听写|说话|上屏)/.test(right) || soundDistance(part,'次语音')>.44) return all;
        const replacement=lead+'次语音'+tail;
        return revisionGuard(all,replacement)?all:replacement;
      });
  }
  // The only replacements above are bounded, fixed slots. Validate a
  // slot locally so an unrelated instruction in a later paragraph cannot
  // veto it. Free-form ASR/LLM proposals still pass the full global guard.
  return draft!==text && consistentIntent(text,draft) ? draft : text;
}
