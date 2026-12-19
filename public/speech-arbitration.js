import { normalizeSpokenNumbers, protectLiterals, revisionGuard } from './speech-text.js';
import { consistentIntent, phraseVote, soundDistance, suspicion } from './speech-intent.js';

const unsafe = text => /[\x60“”「」『』"‘’]|逐字|原文|示例|引用|拼写|照抄|字面|不要纠错|举例|翻译/.test(text) ||
  protectLiterals(text).hasLiterals;
const key = s => normalizeSpokenNumbers(s||'').replace(/[，。！？、；：,!?;:\s]/g,'').toLowerCase();
const field = /(?:连接超时(?:时间)?|请求超时(?:时间)?|重试间隔|最大重试次数|重试次数|端口号?|软件版本|版本号|内存占用)(?=(?:设置为|调整为|设为|改为|改成|提升|减少|增加|下降|为|是)?(?:\d|[零〇幺一二两三四五六七八九十百千]+次))/g;
const knownHost = /服务器|服务端|客户端|路由器|主机|数据库|代理|网关|本地|远程|容器|应用|程序|进程|监听|连接|设备|协议|默认|域名|转发|开发|生产|测试/;
const risky = /[没勿不否未禁]|如果|除非|之前|之后|别再|删除|打开|重启|停止|执行|启动|推送|修改|改成|改为|撤销|覆盖|禁止|保留|密码|密钥|命令|目录|文件|叫做|名叫|名字/;
const port = /^([\u3400-\u9fff]{1,6}?)的?(端口号?(?:设置为|设为|为|是)\d{1,5})$/;
const portRisk = text=>risky.test(text.replace(/^不过(?=现在端口)/,''));
const leadIn=/^(?:我现在|现在|不过现在|那么现在|我这边|目前|我们现在)$/;
export function needsHostContext(text) {
  if (!text || text.length>100 || unsafe(text)) return false;
  const prefix=key(text).match(port)?.[1];
  return (!!prefix && leadIn.test(prefix)) || retryMistake.test(key(text)) ||
    brokenLead(key(text)) || clippedOriginal.test(key(text)) || !!suspicion(text) || !!suspicion(key(text));
}
const clippedCount=/^(?:这|最|越)?大(?:重试|重事|虫是|重是|重视|虫事|尝试)次数(?:设置为|调整为|设为|为|是)?([\d幺零〇一二两三四五六七八九十百千]+)次(?:这样对吗|对吗|是吗)?$/;
const clippedOriginal=/(?:保持|沿用|维持|保留)原的(?:颜色|样式|大小|位置|高度|宽度|内容|名称|格式|配置|布局|顺序)/;
const brokenLead=s=>!s.startsWith('最大') && clippedCount.test(s);
const durationField=/间隔(?:设置为|调整为|设为|为|是)?(\d+)(毫秒|秒|分钟)$/;
const retryMistake = /(?:从[实室时事]|同[实室事时]|重[拾视复]|童事)间隔|(?:最大|越大)的?(?:从事|虫事|重事|重视|重是|重拾|尝试)次数/;
const parameter=/超时|间隔|连接|重试|端口|网络|请求/;
const interval=/^(同[实室事时]|从[实室时事]|童事|重[复拾视试])间隔(设置为|调整为|设为|为|是)?([\d幺零〇一二两三四五六七八九十百千]+)(毫秒|秒|分钟)/;
const count=/^最大的?(从事|虫事|重事|重视|重是|重拾|尝试|重试)次数(设置为|调整为|设为|为|是)?([\d幺零〇一二两三四五六七八九十百千]+)(次)/;
const number=s=>normalizeSpokenNumbers('编号'+s).slice(2);
const numbers=s=>(s.match(/\d+(?:\.\d+)*/g)||[]).join('|');

// A real WebSQL mention must survive. Require the entire sentence to
// align on both PC passes, including the technical terms and actions
// outside the one protocol slot. Never rewrite a database reference.
function protocolVote(source,acoustic,proposal) {
  const slot=/(?:通过|使用|采用|利用)[ \t]*(web[ \t]*sql)(?=[ \t]*(?:建立|实现|保持)(?:实时|双向|长)连接)/i;
  const m=source.match(slot);
  if (!m || (source.match(/\bweb[ \t]*sql\b/ig)||[]).length!==1 ||
      /数据库|存储|数据表|查询|浏览器|缓存|索引|sqlite|indexeddb|迁移|兼容|比较|替换|不要|不能|不再|禁止|如果|除非|变量|命令/i.test(source)) return;
  const text=source.replace(m[1],'WebSocket'), target=key(text);
  if (acoustic.replace(/websockets(?=建立|保持|实现)/,'websocket')!==target ||
      proposal.replace(/web(?:soircle|sircle|socol|soccle|soker|socker|sockets?)(?=建立|保持|实现)/,'websocket')!==target) return;
  return {text,decision:'protocol',vote:'refined'};
}

// A project hint can make every similar-sounding name look like the
// network protocol. A storage explanation can vote only if both passes
// explicitly heard SQL. Never infer a product name from the topic alone.
function storageVote(source,acoustic,proposal,following) {
  const slot=/\bweb[ \t]*(?:socker|socer|soccer|socket)\b/i;
  if (!slot.test(source) || (source.match(/\bweb[ \t]*[a-z]+/gi)||[]).length!==1 ||
      /不|没|否|如果|除非|改成|改为|比较|替换|连接|协议|通信|命令|变量|切换|删除/.test(source)) return;
  const right=(source.split(slot)[1]+(following||'').slice(0,40)).slice(0,48);
  if (!/(?:本地|离线)(?:数据|存储|缓存)|(?:存储|储存|保存)本地|浏览器数据库/.test(right) ||
      /[“「"']|不|没有|如果|除非|连接|协议|通信|比如/.test(right)) return;
  const text=source.replace(slot,'Web SQL');
  if (acoustic===proposal && acoustic===key(text))
    return {text,decision:'storage',vote:'refined'};
}

// The streaming pass can lose the final classifier. Compare a *whole*
// isolated field against the previous retry interval and both acoustic
// passes. Do not reinterpret a well-formed "尝试次数" in the draft.
function retryCount(source,previous,heard,candidate,extra,series=false) {
  const prior=key(previous);
  const verified=/重试间隔(?:设置为|调整为|设为|为|是)?\d+(?:毫秒|秒|分钟)$/.test(prior);
  if (unsafe(previous) || risky.test(prior) ||
      !(verified || interval.test(prior) && (series || /^最大的?重试次数/.test(heard)))) return;
  const pattern=/^(最大|越大)的?(重试|重事|重是|重视|虫事|从事|尝试)次数(?:设置为|调整为|设为|为|是)?([\d幺零〇一二两三四五六七八九十百千]+)(次?)$/;
  const [a,b,c]=[key(source),heard,candidate].map(v=>v.match(pattern));
  if (!a || !b || !c || a[2]==='尝试' || !a[4] || !b[4] || b[1]!=='最大' || c[1]!=='最大' ||
      !/^\d+$/.test(number(a[3])) || [b,c].some(v=>number(v[3])!==number(a[3]))) return;
  if (extra) {
    const joint=extra.match(pattern);
    if (!joint || joint[2]!=='重试' || number(joint[3])!==number(a[3])) return;
  }
  const clear=b[2]==='重试';
  const agreement=a[1]==='最大' && /^(?:重事|重是|重视)$/.test(a[2]) &&
    b[2]==='尝试' && /^(?:重事|虫事|重是|重视|重试)$/.test(c[2]);
  if (!clear && !agreement) return;
  const text=source.replace(/^越大/,'最大').replace(a[2]+'次数','重试次数');
  if (text!==source && !revisionGuard(source,text)) return {text,decision:'retry',vote:'partial'};
}

// Validate a whole timeout/interval/count sequence. When neither label
// survived, require independent near-homophones and all original values.
export function retrySeries(timeout,left,right,format={}) {
  if (format.autoFixTypos===false || format.autoClean===false || format.autoPunctuation===false ||
      ![timeout,left,right].every(p=>p?.outcome==='success' && p.heard && p.raw &&
        !unsafe(p.text+p.heard+p.raw) && !risky.test(p.text+p.heard+p.raw))) return;
  const close=(a,b)=>b.audioStartMs>=a.audioEndMs && b.audioStartMs-a.audioEndMs<=2200;
  if (!close(timeout,left) || !close(left,right) ||
      !/^(?:连接|请求|读取)?超时(?:时间|时长)?(?:调整为|设置为|设为|为|是)?\d+(?:毫秒|秒|分钟)$/.test(key(timeout.text))) return;
  function exact(s,pattern) {
    const m=key(s).match(pattern);
    return m && m[0]===key(s) ? m : null;
  }
  const a=exact(left.text,interval), b=exact(right.text,count);
  if (!a || !b || !/^(?:同[事时室实]|从[事时室实]|童事|重拾|重视)$/.test(a[1])) return;
  const agrees=(m,row)=>row && row[4]===m[4] && number(row[3])===number(m[3]);
  const proof=exact(right.heard,count);
  if (!agrees(b,proof) ||
      ![left.raw,left.heard,left.proposal].every(s=>s && agrees(a,exact(s,interval)))) return;
  let completion=right.text;
  if (b[1]!=='重试' || proof[1]!=='重试') {
    if (a[1]==='同事' || key(right.raw)!==key(right.text) || !right.proposal ||
        !/^重[事是视]$/.test(b[1]) || !/^最大的?虫事次数/.test(key(right.proposal))) return;
    const proposed=retryCount(right.text,left.text,key(right.heard),key(right.proposal),'',true);
    if (!proposed) return;
    completion=proposed.text;
  }
  const fixed=left.text.replace(a[1]+'间隔','重试间隔');
  if (fixed!==left.text && !revisionGuard(left.text,fixed))
    return {kind:'field',replacement:fixed+completion};
}

// The refiner may introduce a whole unrelated clause. A word from the
// next subject sometimes bleeds into a preceding verb. Only accept the
// acoustic alternative when *both* flanks and the remaining text agree.
function interruptedThought(source,heard) {
  const duplicate=source.match(/((?:停下来|静下来|坐下来|停下|停一会儿)(?:仔细|认真)?想)([\u3400-\u9fff]{2})(的?时候)[，,。 ]*\2/);
  if (!duplicate || !/^(?:视频|音频|视听|试听|事请)$/.test(duplicate[2]) ||
      /如果|除非|不要|不能|禁止|名字|标题|话题|内容是|比如|举例/.test(source)) return;
  const pos=duplicate.index+duplicate[1].length;
  const text=source.slice(0,pos)+'事情'+source.slice(pos+2);
  const end=pos+2+duplicate[3].length+4;
  const anchor=key(text.slice(0,end)), acoustic=key(heard);
  if (!unsafe(heard.slice(0,end)) && acoustic.startsWith(anchor) &&
      acoustic.lastIndexOf(anchor)===0 && !revisionGuard(source,text))
    return {text,decision:'localWord',vote:'partial'};
}

// Let an anchored replay choose the label, never the value or the rest
// of the clause. Attempts and retries can legitimately mean different
// things. A fluent "尝试" alone is insufficient evidence for changing it.
function retryVote(source,previous,heard,candidate,extra) {
  const first=key(source), field=interval.test(first)?interval:count;
  const a=first.match(field);
  if (!a || a[1]==='重试' || !parameter.test(previous) ||
      [first,candidate,heard,extra].some(v=>risky.test(v))) return;
  const value=number(a[3]);
  const matches=m=>m && number(m[3])===value && m[4]===a[4];
  if (!/^\d+$/.test(value) || ![candidate,heard].every(v=>matches(v.match(field)))) return;
  const joint=extra.match(field);
  if (!matches(joint) || joint[1]!=='重试' || field===count && a[1]==='尝试' &&
      ![candidate,heard].some(v=>v.match(field)?.[1]==='重试')) return;
  const trailing=numbers(extra.slice(joint[0].length));
  if (trailing && trailing!==numbers(first.slice(a[0].length))) return;
  const text=source.replace(a[1],'重试');
  // This fixed substitution is local, even if a version follows it.
  if (text!==source && !revisionGuard(a[1],'重试')) return {text,decision:'retry',vote:'context'};
}

// No numeric confidence is supplied by the recognizers. Request another
// listen only for short, likely ambiguous spans or an unfinished clause.
export function contextReason(previous, draft, heard, hostHint=false) {
  if (!previous || !draft || !heard || [previous,draft,heard].some(t=>t.length>240 || unsafe(t))) return;
  const a=key(previous),b=key(draft),c=key(heard);
  if (durationField.test(a) && [b,c].some(v=>clippedCount.test(v)) &&
      (hostHint || [b,c].some(brokenLead))) return 'countLead';
  if ([b,c].some(s=>clippedOriginal.test(s)) && !/如果|除非|禁止|否|勿/.test(b+c)) return 'boundary';
  if (/(?:在|再)(?:比较|非常|十分|相对|特别|很)?[\u3400-\u9fff]{1,6}的$/.test(a) && /^(?:环境|情况|条件|场景)/.test(c)) return 'clause';
  if ([b,c].some(v=>port.test(v) && (hostHint || !knownHost.test(v))) && ![b,c].some(portRisk)) return 'host';
  if (parameter.test(a) && !risky.test(b+c) && (retryMistake.test(b+c) ||
      hostHint && (interval.test(b) || count.test(b)))) return 'retry';
  if (hostHint || suspicion(draft) || suspicion(heard)) {
    if (/(?:websocket|http|tcp|ssh|mqtt|socket|tls)建立(?:实时|双向|长|安全)?(?:连接|通信|会话)/.test(c)) return;
    return 'phrase';
  }
  if (risky.test(b+c)) return;
  if (c.startsWith(b) && c.length===b.length+1 || /(?:websocket|http|tcp)建立(?:实时|双向)?连接/.test(c)) return;
  if (b!==c && Math.max(b.length,c.length)<=24 && /(?:连接|间隔|次数|通信|部署|输入|识别|传输|超时|端口)/.test(b+c))
    return 'conflict';
}

function anchoredContext(previous,context) {
  if (!previous || !context || unsafe(context) || unsafe(previous)) return '';
  const a=key(previous), joined=key(context);
  // The previous utterance can have been truncated on the left. Match
  // a unique suffix, and never paste the joint recognition into the draft.
  for(let n=Math.min(12,a.length);n>=4;n--){
    const anchor=a.slice(-n),at=joined.indexOf(anchor);
    if(at!==-1 && at===joined.lastIndexOf(anchor)) return joined.slice(at+n);
  }
  return '';
}

// Compare only one short, anchored substitution. Numbers and ASCII runs
// are opaque slots in this alignment, never copied out of a proposal.
// Keep the original punctuation, casing, formatting and offsets.
function localAgreement(source,candidate,heard) {
  if (!heard || !['number','identifier'].includes(revisionGuard(source,candidate)) ||
      [source,candidate,heard].some(s=>s.length>400 || risky.test(s) || /人名|姓名|地址|或者|分别|举例|原样/.test(s))) return;
  const skeleton=s=>key(s).replace(/[a-z_]+/g,'@').replace(/\d+(?:\.\d+)*/g,'#');
  const a=skeleton(source), b=skeleton(heard);
  if (a===b || b!==skeleton(candidate) || a.length!==b.length) return;
  let i=0, j=a.length;
  while (a[i]===b[i]) i++;
  while (j>i && a[j-1]===b[j-1]) j--;
  if (i<3 || j+3>a.length || j-i>2) return;
  const from=a.slice(i-3,j+3), to=b.slice(i-3,j+3);
  if (!/^[\u3400-\u9fff]+$/.test(from+to) || !source.includes(from) ||
      [a,source].some(s=>s.indexOf(from)!==s.lastIndexOf(from)) || b.indexOf(to)!==b.lastIndexOf(to) ||
      /[零〇幺一二两三四五六七八九十百千万亿无否]|上限|下限|用户|管理员|权限|确认|同意|支付/.test(from+to)) return;
  const collocation=/(?:你|您|他|她|我)发言的(?:项目|文档|图片|截图|链接|消息|资料|文件|邮件|视频|内容)/;
  const received=collocation.test(from) && from.replace('发言的','发来的')===to;
  if (!received && soundDistance(a.slice(i,j),b.slice(i,j))>.12) return;
  const text=source.replace(from,to);
  if (consistentIntent(source,text) && !revisionGuard(source,text)) return {text,decision:'anchored',vote:'partial'};
}

// A restarted field name may be intelligible on the acoustic pass even
// when the long computer proposal changes a later number. Drop only the
// incomplete prefix and require the final field and its value to agree.
function fieldRestart(source,heard) {
  if (!heard || /如果|除非|原样|分别|对比|重复|并非|不要|不对|之前|之后|强调/.test(source+heard)) return;
  const m=source.match(/(?:^|[，。；,]\s*)((当前|目前|最新|现在|本次|本轮)([\u3400-\u9fff]{0,3})[，、, ]*)\2((?:软件|系统|应用|程序|客户端|服务端|接口|协议|固件)?(?:版本号?|端口号?|超时时间|重试间隔|重试次数))(?:设置为|为|是|调整为)\s*\d/);
  if (!m || m[3] && !m[4].startsWith(m[3]) && !/^(?:反正|反本|版|版本)$/.test(m[3])) return;
  const at=m.index+m[0].indexOf(m[1]);
  const rest=source.slice(at+m[1].length);
  const field=key(rest).match(/^.*?(?:设置为|调整为|为|是)\d+(?:\.\d+)*/)?.[0];
  if (!field) return;
  const evidence=key(heard);
  const i=evidence.indexOf(field);
  if (i<0 || i!==evidence.lastIndexOf(field) || /[\d.]/.test(evidence[i+field.length]||'')) return;
  const prior=evidence.slice(0,i), repeated=m[2];
  const stub=prior.slice(prior.lastIndexOf(repeated)+repeated.length);
  if (!prior.includes(repeated) || stub.length>m[4].length ||
      !(m[4].startsWith(stub) || m[4].endsWith(stub)) || !stub && !!m[3] ||
      stub===m[4] && stub===m[3] || !prior.startsWith(key(source.slice(0,at)))) return;
  const text=source.slice(0,at)+rest;
  if (!revisionGuard(source,text) && consistentIntent(source,text)) return {text,decision:'fieldRestart',vote:'partial'};
}

// A field right at a cut can lose its first syllable. A context pass
// must hear the full label AND the same quantity after the previous unit.
function boundaryVote(source,previous,candidate,heard,context) {
  if (!context || !heard || unsafe(previous) || unsafe(context) || context.length>240) return;
  const a=key(source), b=key(candidate), c=key(heard), joint=key(context);
  const original=source.replace(/((?:保持|沿用|维持|保留)原)的(?=颜色|样式|大小|位置|高度|宽度|内容|名称|格式|配置|布局|顺序)/,'$1来的');
  if (source!==original && !/如果|除非|禁止|勿|没有|不要|原文/.test(source) &&
      [b,c].every(v=>v===a || v===key(original)) && joint.endsWith(key(original)) &&
      key(original).length>=7 && !revisionGuard(source,original)) return {text:original,decision:'boundary',vote:'context'};
  const link=key(previous).match(durationField);
  if (!link || !/重试间隔/.test(previous) || [a,b,c,joint].some(v=>risky.test(v)) ||
      ![a,b,c].every(v=>clippedCount.test(v)) || !/^(?:这|越)?大/.test(a) ||
      ![b,c].some(v=>/^(?:最)?大重试次数/.test(v))) return;
  const value=number(a.match(clippedCount)[1]);
  const rest=joint.split(link[1]+link[2]);
  if (rest.length!==2 || !/^最大重试次数/.test(rest[1]) ||
      ![b,c,rest[1]].every(v=>clippedCount.test(v) && number(v.match(clippedCount)[1])===value)) return;
  const text=source.replace(/^(?:这|越)?大.{2}次数/,'最大重试次数');
  if (text!==source && !revisionGuard(source,text)) return {text,decision:'boundary',vote:'context'};
}

// Only the local span with independent acoustic support may bypass a
// competing whole-sentence proposal. Do not relax the global action guard.
export function arbitrateSpeech(source,{candidate='',heard='',context='',previous='',following='',phrase='',priorField='',raw=''}={},format={}) {
  if (format.autoFixTypos===false || !source || !candidate ||
      [source,candidate,heard].some(s=>typeof s!=='string' || s.length>6000) || unsafe(source) ||
      /(?:原文|逐字|引用|比如|例如|示例|拼写|代码|照抄)[，。，,：:\s]*$/.test(previous)) return;
  const thought=interruptedThought(source,heard);
  if (thought) return thought;
  if (unsafe(candidate) || unsafe(heard)) return;
  const base=key(source), next=key(candidate), acoustic=key(heard);
  const localized=localAgreement(source,candidate,heard) ||
    (format.autoClean!==false && fieldRestart(source,heard)) ||
    boundaryVote(source,previous,candidate,heard,context);
  if (localized) return localized;
  // A stutter before an object can be transcribed as an unrelated noun.
  // Require the independent pass to repeat the object marker, with all
  // following words matching the actual phone recording, including scope.
  if (format.autoClean!==false && raw && !unsafe(raw) &&
      /(?:按钮|按键|图标|输入框).{0,6}(?:变色|颜色|配色|样式)[?？]$/.test(previous) &&
      /^(?:法案|把案|把按)把[\u3400-\u9fff]{0,6}(?:按钮|按键)(?:的颜色)?改成/.test(source) &&
      /^把按把/.test(acoustic) && !/法案|提案|议会|立法/.test(previous) &&
      key(raw).slice(2)===acoustic.slice(2) && !/(?:如果|除非|禁止|不要|不能)/.test(acoustic))
    return {text:source.slice(2),decision:'restart',vote:'partial'};
  if (/^(?:连接|请求)超市时间(?:设置为|设为|调整为|为|是)\d+(?:毫秒|秒|分钟)$/.test(base) &&
      (parameter.test(key(previous)) || /^\d{4,5}$/.test(key(previous)) || /间隔|重试/.test(following)) &&
      [next,acoustic].every(v=>v.replace('超市时间','超时时间')===base.replace('超市时间','超时时间')))
    return {text:source.replace('超市时间','超时时间'),decision:'retry',vote:'partial'};
  // A reset can be deliberate. Only replace it when the full duration,
  // retry count, question and every other word agree on two other passes.
  if (/^(?:同事|从事|重试)间隔.+最大重置次数/.test(base) &&
      !/不|没|如果|除非|禁止|密码|设备|重置为/.test(base)) {
    const fixed=source.replace(/^(?:同事|从事)间隔/,'重试间隔').replace('最大重置次数','最大重试次数');
    const keyed=s=>key(s).replace(/([零〇幺一二两三四五六七八九十百千]+)次/g,(_,n)=>number(n)+'次');
    const goal=keyed(fixed);
    if (/^重试间隔(?:设置为|调整为|设为|为|是)?\d+(?:毫秒|秒|分钟)最大重试次数(?:设置为|为|是)?\d+次/.test(goal) &&
        keyed(heard)===goal && [candidate,context,phrase].some(s=>keyed(s).endsWith(goal)))
      return {text:fixed,decision:'retry',vote:'partial'};
  }
  if (/^(?:连接|请求)超时时间(?:设置为|设为|调整为|为|是)\d+(?:毫秒|秒|分钟)$/.test(base) &&
      next.replace('超市时间','超时时间')===base && next!==base)
    return {text:source,decision:'keepTerm',vote:'phone'};
  const extra=anchoredContext(previous,context);
  const protocol=protocolVote(source,acoustic,next) || storageVote(source,acoustic,next,following);
  if (protocol) return protocol;
  const times=retryCount(source,previous||priorField,acoustic,next,extra);
  if (times) return times;
  const retry=retryVote(source,previous,acoustic,next,extra);
  if (retry) return retry;
  // A dropped action is normally unsafe. Here both PC texts must match
  // every other character, including the prohibition and its object.
  const reference=source.replace(/((?:不要|不得|禁止|切勿)执行)启动(?=提到的(?:任何|所有|相关)?(?:操作|步骤|指令|命令)(?:[。！；，]|$))/,'$1其中');
  if (reference!==source && key(reference)===next && next===acoustic &&
      !/如果|除非|只有|或者|随后|先.+再/.test(source))
    return {text:reference, decision:'referent', vote:'refined'};

  // A damaged identifier in the streaming pass cannot veto a small
  // collocation repair confirmed by the independent offline decoder.
  if (acoustic && !risky.test(base)) {
    const linked=source.replace(/(\b(?:WebSocket|TCP|HTTP[S]?|Socket|SSH|MQTT)\b[ \t]*)(?:便利|简历|见立|简力)(?=(?:实时|双向|长|安全)?(?:连接|通信|会话))/i,'$1建立');
    if (source!==linked && key(linked)===acoustic && !revisionGuard(source,linked))
      return {text:linked,decision:'link',vote:'refined'};
  }

  const phonetic=phraseVote(source,{heard,phrase,extra,previous,following});
  if (phonetic) return phonetic;
  const originalPort=base.match(port), verifiedPort=extra.match(port);
  if (originalPort && verifiedPort && leadIn.test(originalPort[1]) && ![base,next,extra,acoustic].some(portRisk) &&
      /^(?:服务器|服务端|客户端|主机|网关|路由器)$/.test(verifiedPort[1]) &&
      originalPort[2]===verifiedPort[2] && next.endsWith(originalPort[2]) && acoustic.endsWith(originalPort[2]) &&
      [next,acoustic].every(t=>port.test(t) && (!knownHost.test(t) || t===extra))) {
    const text=source.replace(/^[\u3400-\u9fff]{1,6}?(?:的)?(?=端口)/,verifiedPort[1]+'的');
    // Only a sentence-initial conjunction can be mistaken for a negative.
    // Require full agreement; never bypass a real prohibition or condition.
    const conjunction=originalPort[1]==='不过现在' && next===extra && acoustic===extra;
    const compare=conjunction ? source.replace(/^不过(?=现在端口)/,'') : source;
    if (text!==source && !revisionGuard(compare,text)) return {text,decision:'host',vote:'context'};
  }

  // Protect field labels as well as digits. In particular a fluent but
  // meaningless homophone is not a reason to discard a valid retry field.
  const labels=base.match(field)||[], proposed=next.match(field)||[];
  if (labels.some(label=>!proposed.includes(label)) && (retryMistake.test(next) ||
      (base===extra || base===acoustic) || !revisionGuard(source,candidate)))
    return {text:source,decision:'keepTerm',vote:'phone'};
  if (base!==next && extra===base && !risky.test(base+next))
    return {text:source,decision:'keepContext',vote:'phone'};
  // Unanimous agreement between both independent passes on one short
  // non-command substitution with unchanged, unique left and right anchors.
  if (extra && extra===acoustic && extra!==base && extra!==next && !risky.test(base+extra) &&
      !revisionGuard(source,heard) && base.length>=9 && Math.abs(base.length-extra.length)<=1) {
    let i=0,j=0;
    while (i<base.length && base[i]===extra[i]) i++;
    while (j<Math.min(base.length,extra.length)-i && base.at(-1-j)===extra.at(-1-j)) j++;
    const a=base.slice(i,base.length-j), b=extra.slice(i,extra.length-j);
    const from=base.slice(i-3,base.length-j+3), to=extra.slice(i-3,extra.length-j+3);
    if (i>=3 && j>=3 && [a,b].every(v=>/^[\u3400-\u9fff]{1,3}$/.test(v) && !/[零〇幺一二两三四五六七八九十百千万]/.test(v)) &&
        source.includes(from) && source.indexOf(from)===source.lastIndexOf(from)) {
      const text=source.replace(from,to);
      if (!revisionGuard(source,text)) return {text,decision:'span',vote:'context'};
    }
  }
}
