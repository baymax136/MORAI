import { normalizeSpokenNumbers, protectLiterals } from './speech-text.js';
import { suspicion, cleanFieldRestarts } from './speech-intent.js';

const literal = s => /[\x60“”「」『』"‘’]|逐字|原文|示例|引用|拼写|照抄|不要纠错/.test(s) || protectLiterals(s).hasLiterals;
const compact = s => s.replace(/[，。！、；：,!?;:\s]/g,'');
const ambiguous = /(?:同事|童事|同时|重拾|重试)间隔|最大(?:重视|重是|重拾|重试)次数|语[音言]输入|(?:需要|以上)内容仅|(?:不对|说错了)[，,。\s]*(?:哎|改|成)/;

// The position is a hint only. The model must recognize both the phrase
// and its local context for a replay to contribute to an edit.
export function phraseProbePlan(first, second) {
  if (!first || !second || literal(first+second)) return;
  const odd=suspicion(first) || suspicion(second);
  if (odd) return odd;
  if (compact(first)===compact(second)) return;
  for (const [a,b] of [[first,second],[second,first]]) {
    const m = a.match(ambiguous);
    if (m && !compact(b).includes(compact(m[0]))) return {center:(m.index+m[0].length/2)/a.length};
  }
}

const quantity = s => normalizeSpokenNumbers('编号'+s).slice(2);
const retry = /((?:同事|童事|同时|重拾|从[实室时事])间隔|最大(?:重视|重是|重拾)次数)((?:设置为|设为|调整为|改成|改为|为|是)?\s*)([\d幺零〇一二两三四五六七八九十百千]+)\s*(毫秒|秒|次)/g;
const color = /^(不对|我?说错了)[，,。\s]*(?:哎|诶|唉|改)?成成+([红橙黄绿青蓝紫黑白灰粉]色)(?=[，,。！\s]|$)/;

// Keep numbers, units, polarity and the rest of the phone sentence intact
// even when the full computer pass fails a guard elsewhere in the segment.
export function consensusPhrases(source, {computer,heard,phrase,previous=''}={}, format={}) {
  const keep = {text:source};
  if (!source || source.length>6000 || format.autoFixTypos===false || literal(source) ||
      /(?:逐字|示例|原文|引用|照抄)[，,。：:\s]*$/.test(previous)) return keep;
  const evidence = [heard,phrase,computer].filter(s=>typeof s==='string' && s && s.length<=6000 && !literal(s)).map(compact);
  if (!evidence.length) return keep;
  const supports = re => evidence.some(s=>re.test(s));
  let decision;
  let text = source.replace(retry,(all,label,link,n,unit)=>{
    const key = label.endsWith('间隔') ? '重试间隔' : '最大重试次数';
    if ((unit==='次') !== key.endsWith('次数')) return all;
    const re = new RegExp(key+'(?:设置为|设为|调整为|改成|改为|为|是)?([\\d幺零〇一二两三四五六七八九十百千]+)(毫秒|秒|次)');
    const votes=evidence.map(s=>s.match(re)).filter(Boolean);
    if (!votes.length || !/^\d+$/.test(quantity(n)) ||
        votes.some(m=>quantity(m[1])!==quantity(n) || m[2]!==unit)) return all;
    decision='retry';
    return key+all.slice(label.length);
  });
  // 重置 is a real operation. Only correct the count label in a spoken
  // retry configuration with an independent matching quantity and unit.
  if (heard && !literal(heard) && !/重置(?:密码|设备|设置|连接|系统)|如果|除非|禁止|不要|不能/.test(text+heard)) {
    const count=/(?:重试间隔(?:设置为|调整为|设为|为|是)?)([\d零〇幺一二两三四五六七八九十百千]+)(毫秒|秒|分钟)最大(重试|重置)次数(?:设置为|为|是)?([\d零〇幺一二两三四五六七八九十百千]+)次/;
    const a=compact(text).match(count), b=compact(heard).match(count);
    const pc=compact(computer||'').replace(/最大大(?=重[试置]次数)/,'最大');
    const attempts=pc.match(/最大重试次数(?:设置为|为|是)?([\d零〇幺一二两三四五六七八九十百千]+)次/);
    if (a?.[3]==='重置' && b?.[3]==='重试' && a[2]===b[2] && [1,4].every(i=>quantity(a[i])===quantity(b[i])) &&
        text.indexOf('最大重置次数')===text.lastIndexOf('最大重置次数') &&
        attempts && quantity(attempts[1])===quantity(b[4]) && !/最大重置次数/.test(pc)) {
      text=text.replace('最大重置次数','最大重试次数');
      decision='retry';
    }
  }
  if (/(?:结束|停止|开始|继续)(?:了)?(?:这次|本次|这段)语言输入/.test(text) &&
      supports(/(?:这次|本次|这段|次)语音输入/)) {
    text=text.replace(/((?:结束|停止|开始|继续)了?(?:这次|本次|这段))语言输入/,'$1语音输入');
    decision='dictation';
  }
  if (/^需要内容仅(?:用于|供)/.test(text) && supports(/^以上内容仅(?:用于|供)/)) {
    text='以上'+text.slice(2);
    decision='reference';
  }
  const m=text.match(color);
  if (m && format.autoClean!==false && !literal(previous) && !/没|不|如果|禁止|除非|勿/.test(previous) &&
      /(?:颜色|背景色|字体色|配色)要?(?:改成|改为|设为|设置为)[红橙黄绿青蓝紫黑白灰粉]色[。！,，]?$/.test(previous)) {
    const votes=evidence.map(s=>s.match(/^(?:不对|我?说错了)(?:改成|改为|设为|设置为)([红橙黄绿青蓝紫黑白灰粉]色)/)).filter(Boolean);
    if (votes.length && votes.every(v=>v[1]===m[2])) {
      text=text.replace(color,'$1，改成$2');
      decision='restart';
    }
  }
  return {text,decision};
}

// A discarded interjection is not proof of a restart. Require the two
// owner turns to repeat the very same unfinished clause, including polarity,
// and keep everything before it (even a question in the same frame).
export function resumedClause(left,right,format={}) {
  if (format.autoClean===false || format.autoFixTypos===false || format.autoPunctuation===false ||
      ![left,right].every(p=>p?.outcome==='success' && p.raw && p.heard && p.text) ||
      left.log?.boundary!=='pause' || !(right.log?.gap>=100 && right.log.gap<=3500) ||
      !(right.audioStartMs>=left.audioEndMs && right.audioStartMs-left.audioEndMs<=4200)) return;
  const views=[left.text,left.raw,left.heard,right.text,right.raw,right.heard];
  if (views.some(s=>s.length>240 || literal(s) || /重复|再说|强调|原样|对比|如果|除非|假如|引用|例子|逐字/.test(s))) return;
  const start=left.text.match(/(?:^|[，。？！,?!]\s*)((?:但是|但|不过|可是)?(?:我|我们)(?:并|还)?(?:没有|未曾|正在|已经|打算|想要)(?:结束|开始|暂停|停止|完成|继续|取消)(?:这次|本次|这段|本轮)的?)[。,.，]?$/);
  if (!start) return;
  const stem=start[1], at=left.text.lastIndexOf(stem);
  if (left.text.indexOf(stem)!==at || ![left.raw,left.heard].every(s=>compact(s).endsWith(stem)) ||
      !right.text.startsWith(stem) || !/^(?:语音输入|文字输入|语音识别|听写|录音|转写|测试|发言|通话)[。.]?$/.test(right.text.slice(stem.length))) return;
  const full=compact(right.text);
  if (compact(right.heard)!==full || !(compact(right.raw)===full ||
      right.log.ending==='restored' && compact(right.raw)===full.slice(0,-1))) return;
  return {kind:'resume',replacement:left.text.slice(0,at)+right.text};
}

// Repeated modifiers may span more than one decode. Accept a clipped last
// syllable, but only if both acoustic transcripts agree on the modifier
// and the following predicate. A complete repeated sentence is untouched.
function repeatedModifier(left,right) {
  if (![left,right].every(p=>p.outcome==='success' && p.heard && p.raw && p.text) ||
      !(right.log?.gap>=0 && right.log.gap<=1400 && right.audioStartMs>=left.audioEndMs &&
        right.audioStartMs-left.audioEndMs<=600)) return;
  const views=[left.text,left.raw,left.heard,right.text,right.raw,right.heard];
  if (views.some(s=>s.length>180 || literal(s) || /刻意|重复|强调|再说|原样|如果|除非|禁止|不|没|否|勿|[？?！!]/.test(s))) return;
  const m=right.text.match(/^(完整|准确|清晰|自然|正确|直接|自动|手动|错误)[的地](?:保留|保存|记录|显示|写入|衔接|理解|识别|输入|输出|插入|转写)[\u3400-\u9fff]{0,18}[。.]?$/);
  if (!m) return;
  const canonical=s=>compact(s).replaceAll(m[1]+'的',m[1]+'地');
  const end=canonical(right.text);
  if (![right.raw,right.heard].every(s=>canonical(s)===end)) return;
  const tail=new RegExp('(?:'+m[1]+'[的地]?[、，, ]*){1,3}[。.]?$');
  const first=left.text.match(tail);
  if (!first || first.index<6 || !/(?:把|将|希望|应该|需要|能够|务必|避免|防止)/.test(left.text)) return;
  const prefix=left.text.slice(0,first.index);
  if (prefix.includes(m[1]) || ![left.raw,left.heard].every(s=>{
    const part=s.trim().match(tail);
    return part && canonical(s.trim().slice(0,part.index))===canonical(prefix);
  })) return;
  return {kind:'modifier',replacement:prefix+m[1]+'地'+right.text.slice(3)};
}

// A phrase abandoned at a pause can have a slightly different first
// decoding. Keep the complete clause, never infer a new verb or a negative.
function interruptedSpeech(left,right) {
  const gap=right.audioStartMs-left.audioEndMs;
  if (left.outcome!=='success' || right.outcome!=='success' || !left.heard || !right.heard ||
      !(gap>=0 && gap<=1200 && right.log?.gap>=0 && right.log.gap<=1850)) return;
  const views=[left.text,left.raw,left.heard,right.text,right.raw,right.heard];
  if (views.some(s=>!s || s.length>180 || /重复|再说|强调|原样|示例|例如|对比|除非|如果|是否|只有|禁止|密码|指令/.test(s))) return;
  const [a,x,u,b,y,v]=views.map(compact);
  // For a location split, an ASR quote in a later, unrelated sentence
  // cannot affect the leading relative clause. Keep both drafts literal.
  if (left.log?.boundary==='pause' && right.log.gap>=100 &&
      !views.slice(0,5).some(literal) && !literal(right.heard.split(/[，。！？]/)[0]) &&
      /(?:这|那|就)是(?:我|我们|他|她)(?:身后|身旁|旁边|面前|附近)的?[。.]$/.test(left.text) &&
      /^(?:播放|录制|拍摄|展示|显示)的(?:视频|节目|音乐|画面|照片|影片|内容)/.test(b) &&
      [y,v].every(s=>s.startsWith(b.slice(0,5))) && (x===a || x===a.replace(/的$/,'')) &&
      (u===x || u===a))
    return {kind:'clause',replacement:left.text.replace(/的?[。.]$/,'')+right.text};
  if (views.some(literal)) return;
  // Do not let an earlier question make the final, unfinished modal
  // look like a second question. A question actually spoken at the
  // boundary is preserved, as is a natural pause.
  if (gap<=96 && right.log.gap<=96 && ['valley','speaker','limit'].includes(left.log?.boundary) &&
      /(?:接下来|下一步|然后)(?:应该|可以|需要|打算|准备)[。？?.]$/.test(left.text) &&
      (/[？?].+/.test(left.text) || /(?:正在想|考虑|思考|想一下)/.test(left.text)) &&
      [left.raw,left.heard].every(s=>!/[？?！!]\s*$/.test(s) && compact(s).endsWith(a.replace(/？$/,'').slice(-4))) &&
      /^(?:怎么|如何|怎样)[\u3400-\u9fff]{2}/.test(b) && [y,v].every(s=>s.startsWith(b.slice(0,4))))
    return {kind:'clause',replacement:left.text.slice(0,-1)+right.text};
  // A continuous forced split after a modal is not a sentence boundary.
  if (gap<=96 && right.log.gap<=96 && ['valley','speaker','limit'].includes(left.log?.boundary) &&
      /[。.]$/.test(left.text) && !/[？?！!]/.test(left.text) &&
      /(?:接下来|下一步|之后|然后|我们|我)(?:应该|可以|需要|打算|准备)$/.test(a) &&
      [x,u].every(s=>s.endsWith(a.slice(-4))) && /^(?:怎么|如何|怎样)[\u3400-\u9fff]{2}/.test(b) &&
      [y,v].every(s=>s.startsWith(b.slice(0,4))))
    return {kind:'clause',replacement:left.text.slice(0,-1)+right.text};
  if (left.log?.boundary!=='pause' || right.log.gap<100 ||
      views.some(s=>/[？?！!；;]|\S[。！!]\s*\S|[\dA-Za-z零〇幺二两三四五六七八九十百千万亿]|删除|执行|修改|提交|推送|下载|覆盖|支付|撤销|确认|同意/.test(s))) return;
  // Only a dangling demonstrative is incomplete. A complete object,
  // a different subject or a change in polarity vetoes the merge.
  const full=b.match(/^((?:但是|但|不过|可是)?(?:我|我们)(?:并)?(?:没有|还没有|未曾|没有要))(结束|开始|暂停|停止|完成|取消)(这次|本次|这段|本轮)的?(?:语音输入|听写|录音|语音识别|转写|测试|发言)$/);
  if (full && b===y && b===v) {
    const prefix=full[1]+full[2]+full[3]+'的';
    const abandoned=s=>s===prefix || (full[2]==='结束' && s===full[1]+'接受'+full[3]+'的');
    if ([a,x,u].every(abandoned) && (u===prefix || compact(left.proposal||'')===prefix))
      return {kind:'restart',replacement:right.text};
  }
  // A speaker repeats an adverb before completing a verb. Require the
  // same unique modifier on both sides and agreement on the object.
  const modifier=/((?:错误|意外|重复|直接|自动|手动|准确|正确|完整)[地的])(?:输|识|转|插|添|填|输[入出])?$/;
  const m=a.match(modifier);
  if (!m || m.index<6 || m[0]!==m[1] || !/(?:避免|防止|尽量|希望|应该|需要|能够|务必)/.test(a) ||
      /不|没|否|禁止|勿|之前|之后/.test(a+b) || a.indexOf(m[1])!==m.index) return;
  const stem=m[1].slice(0,-1);
  const canonical=s=>s.replace(/的/g,'地');
  if (canonical(a)!==canonical(x) ||
      canonical(u.replace(modifier,''))!==canonical(a.slice(0,m.index)) ||
      !u.match(modifier)?.[1].startsWith(stem) ||
      !/^(?:输入|插入|识别|填写|添加|转写|输出|保存|显示|写入)[\u3400-\u9fff]{2,22}$/.test(b.slice(m[1].length)) ||
      !b.startsWith(stem) || !/[地的]/.test(b[stem.length]) || ![y,v].every(s=>canonical(s)===canonical(b))) return;
  const pos=left.text.lastIndexOf(m[1]);
  if (pos<0 || !right.text.startsWith(b.slice(0,m[1].length))) return;
  return {kind:'restart',replacement:left.text.slice(0,pos)+stem+'地'+right.text.slice(m[1].length)};
}

// A restart is two different acoustic intervals, not a duplicate network
// packet. Require both endpoints, a completed review and a unique pair
// in the editor. Retain the raw frames for "restore original".
function spokenRestart(left,right) {
  if (left.outcome!=='success' || right.outcome!=='success' ||
      !left.heard || !right.heard || left.log?.boundary!=='pause' ||
      !(right.log?.gap>=100 && right.log.gap<=3000 &&
        right.audioStartMs>=left.audioEndMs && right.audioStartMs-left.audioEndMs<=2400) ||
      [left.text,right.text,left.raw,right.raw,left.heard,right.heard].some(s=>
        !s || s.length>100 || literal(s) || /[？?；;]|\S[。！!]\S|[\dA-Za-z零〇幺二两三四五六七八九十百千万亿]|如果|除非|只有|之前|之后|原样|再说|再来|重复|强调|分别|或者|对比|例如|注意|照着|第二|第三/.test(s))) return;
  const a=compact(left.text), b=compact(right.text), x=compact(left.heard), y=compact(right.heard);
  if (a===b || a!==x || !/^[\u3400-\u9fff]+$/.test(a+b+x+y)) return;
  // Incomplete prohibition followed by the SAME explicit prohibition and
  // a complete object. Never remove a complete instruction or its scope.
  const command=a.match(/^((?:请)?(?:不要|不得|禁止|切勿)(?:执行|运行|删除|修改|提交|发送|上传|下载|覆盖))((?:其中|上述|这里|以上|这些)(?:的)?)(任何|所有|相关)$/);
  if (command && b===y && compact(left.raw)===a && compact(right.raw)===b) {
    const prefix=command[1]+command[2];
    const rest=b.slice(prefix.length);
    if (b.startsWith(prefix) && new RegExp('^(?:(?:提到|列出|包含|描述|涉及)的)?'+command[3]+'(?:操作|指令|命令|步骤|内容|文件|任务|消息)$').test(rest))
      return {kind:'restart',replacement:right.text};
  }
  if (/[不没勿未禁否]|不要|避免|务必|取消|停止|执行|删除|提交|推送|覆盖|打开|关闭|密码|授权|保密|备份|替换|改成|改为|暂时|随后|先.+再/.test(a+b+x+y+left.raw+right.raw)) return;
  // An optional modal and a relocated 的 may change, but not the target,
  // object order, or any content word. Identical repetition stays intact.
  const intent=/^(?:(?:另外|其次|还有|然后|同时))?(?:我|我们)(?:希望|想要|准备|打算|计划|需要|建议)/;
  const modal=/(希望|想要|准备|打算|计划|需要|建议)(?:[进尽]?能够|可以|能)/;
  const fold=s=>s.replace(modal,'$1').replace(/的/g,'');
  if (a.length>=14 && b.length>=14 && intent.test(a) && intent.test(b) &&
      a.slice(0,5)===b.slice(0,5) && a.slice(-2)===b.slice(-2) &&
      [a,compact(left.raw),b,compact(right.raw)].every(s=>fold(s)===fold(y)) &&
      a.replace(/(手机端|电脑端|网页端|客户端|移动端|界面|页面|用户)的?([\u3400-\u9fff]{2})的(?=体验|效果|性能|速度|质量|效率)/g,'$1的$2')
        .replace(modal,'$1')===b.replace(modal,'$1') && (modal.test(a) || modal.test(b))) {
    let replacement=right.text.replace(/(希望|想要|准备|打算|计划|需要|建议)[进尽](?=能够)/,'$1');
    // Keep a modal dropped by the refiner only when both phone passes
    // actually contain it, at exactly the same position.
    const stem=a.match(intent)[0];
    if (!modal.test(b) && b.startsWith(stem) && a.startsWith(stem+'能够') &&
        compact(left.raw).startsWith(stem+'能够') &&
        compact(right.raw).replace(/[进尽]能够/,'能够')===stem+'能够'+b.slice(stem.length))
      replacement=replacement.replace(/(希望|想要|准备|打算|计划|需要|建议)/,'$1能够');
    return {kind:'restart',replacement};
  }
  // A fragment is restarted from its predicate, e.g. measuring a metric
  // again with a qualifier inserted. Only splice a corroborated completion.
  const start=a.match(/^(.{3,18}(?:用于|用来|需要|准备|打算|希望|想要))((?:测试|检查|评估|验证|测量|统计|分析|比较))(.{2,9})$/);
  if (!start || !y.startsWith(start[2]) || y.length<start[2].length+start[3].length+1 || y.length>22 ||
      !/(?:率|时间|速度|效果|质量|能力|性能|耗时|结果|情况|状态|体验|占用)$/.test(y)) return;
  const metric=y.slice(start[2].length), raw=compact(right.raw);
  const restated=(s,target)=>s.endsWith(target) && s.length-target.length<=4;
  if (compact(left.raw)!==a || !(restated(raw,metric) || restated(raw,metric.slice(0,-1))) ||
      !restated(b,metric) || !right.text.endsWith(metric+(right.text.match(/[。！？]$/)?.[0]||''))) return;
  const head=start[3].slice(0,2), tail=start[3].slice(2);
  if (!y.startsWith(start[2]+head) || (tail && !y.slice(start[2].length+2).includes(tail)) ||
      (left.text.match(new RegExp(start[2],'g'))||[]).length!==1) return;
  return {kind:'restart',replacement:left.text.slice(0,left.text.indexOf(start[2]))+y+(right.text.match(/[。！？]$/)?.[0]||'')};
}

// Finalization only. A complete repeat alone is not a restart. Require a
// close endpoint, phone evidence for the restart and a completed object.
const foldTurn=s=>(s||'').replace(/[\s，。！？、；,!?;]/g,'').replace(/\.$/,'');
function closeRestart(left,right,format) {
  const gap=right.audioStartMs-left.audioEndMs;
  if (!(gap>=0 && gap<=1200 && right.log?.gap>=0 && right.log.gap<=2200) ||
      [left,right].some(p=> !p.raw || !p.text || p.text.length>140 || p.raw.length>160 ||
        literal(p.raw+p.text) || /列出|两个|分别|或者|依次|如果|除非|禁止|重复|再读|保留原|举例|端口范围/.test(p.raw+p.text))) return;
  const a=foldTurn(left.text), b=foldTurn(right.text), x=foldTurn(left.raw), y=foldTurn(right.raw);
  const same=(p,s)=>!p.heard || foldTurn(p.heard).replace(/^[啊嗯]/,'')===s;
  // A dangling possessive cannot finish a request. The repeated negative,
  // actor, operation and scope must appear verbatim in both audio drafts.
  if (gap<=320 && /^(?:但|但是|不过)?我(?:们)?(?:并)?(?:还)?没有(?:结束|暂停|完成|停止)(?:这次|本次|这段|本轮)的$/.test(a) &&
      x===a && y===b && b.startsWith(a) && /^(?:语音输入|听写|录音|测试|转写|发言)$/.test(b.slice(a.length)) &&
      same(left,a) && same(right,b) && !/[?？]/.test(left.raw+right.raw+left.text+right.text))
    return {kind:'restart',replacement:right.text};
  const thought=a.match(/^((?:接下来|下一步|然后|之后|现在|下一句))(?:我|我们)?(应该|需要|可以)\1(?:我|我们)?\2(?:怎么|如何)(?:去|来)?$/);
  if (thought && x===a && same(left,a) && same(right,b) && y.replace(/^[啊嗯]/,'')===b &&
      b.startsWith(thought[1]+thought[2]) && /^(?:怎么|如何)[\u3400-\u9fff]{3,35}$/.test(b.slice(thought[1].length+thought[2].length)) &&
      !/[不没勿别禁否]|删除|提交|推送|修改|保存/.test(b))
    return {kind:'restart',replacement:right.text};
  // Narrow transposition: the speaker restarts the same predicate, swaps
  // two adjacent nouns, then finishes on the actual object.
  const order=a.match(/((?:找到|看到|发现|新建|打开|查看)(?:了)?(?:一个|这个|那个|一套))((?:项目|应用|程序|组件|模块|工具|系统|页面|文件))([\u3400-\u9fff]{2,4})$/);
  if (order && !/[不没别禁止]|删除|修改|覆盖|执行/.test(a+b) && !/[?？]/.test(left.text+right.text) &&
      b===order[1]+order[3]+order[2] && y.replace(/^[啊嗯]/,'')===b && x.endsWith(order[0]) &&
      !/[的和或及再也]/.test(order[3]) && same(right,b) &&
      (left.heard?foldTurn(left.heard).endsWith(order[0]):foldTurn(left.computer).endsWith(order[0])) &&
      left.text.includes(order[0]) && left.text.indexOf(order[0])===left.text.lastIndexOf(order[0]))
    return {kind:'restart',replacement:left.text.slice(0,left.text.indexOf(order[0]))+right.text};
  // Both values must actually be spoken. Only accept a contiguous,
  // explicitly restarted, single port slot with a repeated digit prefix.
  if (format.normalizeNumbers===false || gap>96 || right.log.gap>850 ||
      /[?？、；;:：/]|以及|并且|另外|还要|也要|两个|同时|和|到\d|[不没勿否]|备用|第二|另一个|端口组/.test(left.text+right.text.replace(/^不对[，,]?/,'')) ||
      !/^(?:啊|呃|嗯|不对|改成|应该是)/.test(y)) return;
  const port=a.match(/端口号?(?:设置为|调整为|设为|改为|是|为)(\d{4,5})$/);
  const digits=s=>quantity(foldTurn(s).replace(/^(?:啊|呃|嗯|不对|改成|应该是)/,''));
  const w=digits(b), v=port?.[1];
  if (!v || !/^[1-9]\d{3,4}$/.test(w) || w===v || v.length!==w.length || w.slice(0,-1)!==v.slice(0,-1) ||
      +v>65535 || +w>65535 || digits(y)!==w || (a.match(/端口/g)||[]).length!==1 ||
      !normalizeSpokenNumbers(x).endsWith(v) || !left.text.includes(v)) return;
  const confirmation=right.heard || right.computer;
  if (!confirmation || digits(confirmation)!==w ||
      left.heard && !normalizeSpokenNumbers(foldTurn(left.heard)).endsWith(v)) return;
  return {kind:'port',replacement:left.text.slice(0,left.text.lastIndexOf(v))+w+'。'};
}

// For other names require successively longer prefixes and a separately
// confirmed complete spelling. Never swallow standalone terms like Java.
function growingSpelling(parts,id) {
  const last=parts.get(id), first=parts.get(id-2), middle=parts.get(id-1);
  if (!last?.heard || !first?.raw || !middle?.raw || !last.raw) return;
  const rows=[first,middle,last];
  if (rows.some(r=>!r.text || literal(r.raw+r.text) || r.raw.length>100 || r.text.length>100 ||
    /原样|那个|单词|字母|拼读|[不没否禁]|\d|分别|举例|删除|修改|输入|重复/.test(r.raw)) ||
    rows.slice(1).some((r,i)=>!(r.audioStartMs>=rows[i].audioEndMs && r.audioStartMs-rows[i].audioEndMs<=2000))) return;
  const word=s=>foldTurn(s).toLowerCase();
  const full=word(last.raw);
  if (!/^(typescript|javascript|github|gitlab|docker|python|kubernetes|postgresql|websocket|androidstudio|electron)$/.test(full) ||
      word(last.heard)!==full || word(last.text)!==full) return;
  const start=first.text.match(/(?:采用|使用|支持|写着|叫作|叫做|用的)[ \t]*([a-z ]{3,18})[，。,.]?$/i);
  if (!start || !word(first.raw).endsWith(word(start[1]))) return;
  const a=word(start[1]),b=word(middle.raw);
  if (a.length<3 || b!==word(middle.text) || /^(java|git|android|web|post|type|go)$/.test(a) ||
      !(b.length>a.length && full.length>b.length && b.startsWith(a) && full.startsWith(b))) return;
  return {kind:'spelling',frames:rows.map(r=>r.text),replacement:first.text.slice(0,first.text.lastIndexOf(start[1])).trimEnd()+' '+last.text};
}

// A run of short attempts at spelling a technical name can span several
// recognizer endpoints. Only a final, explicit spelling in the phone audio
// can settle the slot. An isolated, valid alternative is never discarded.
export function spellingRestart(parts,id,format={}) {
  if (format.autoClean===false || format.autoFixTypos===false || format.autoPunctuation===false) return;
  const last=parts.get(id);
  const final=foldTurn(last?.raw).match(/^(?:啊|嗯)?(?:web){1,4}(sql|socket)$/i);
  if (!final) return growingSpelling(parts,id);
  if (last.raw.length>60 || literal(last.raw) || !last.text ||
      !/^[a-z，。, .？?啊嗯呃]+$/i.test(last.text)) return;
  const storage=final[1].toLowerCase()==='sql';
  const next=parts.get(id+1)?.raw || '';
  if (literal(next) || /比较|区别|分别|别名|替换|切换|以及|不要|不能|或者|拼写/.test(next) ||
      !(storage ? /本地数据|离线数据|浏览器数据库|数据表|存储|储存/.test(next) :
        /实时连接|双向连接|长连接|实时通信/.test(next))) return;
  const frames=[last];
  for (let j=id-1;j>=id-5;j--) {
    const p=parts.get(j);
    if (!p?.raw || !p.text || p.raw.length>140 || literal(p.raw) || frames[0].audioStartMs-p.audioEndMs>2800 ||
        frames[0].audioStartMs<p.audioEndMs || last.audioEndMs-p.audioStartMs>24000 ||
        /举例|两种|分别|原文|对比|代码|命令|修改|禁止|不要|删除|比较|或者|切换|[\d]/.test(p.raw)) return;
    const slot=p.raw.match(/((?:怎么|为什么)(?:还|又)?(?:写着|使用|用的|叫做|显示)[的了]?)\s*(web[ a-z]{1,14})[。？? ]*$/i);
    if (slot) {
      if (frames.length<2 || /^(?:web\s*)?(?:sql|socket|rtc|gpu|gl|api|assembly|audio|worker|view|kit|soccer)$/i.test(slot[2]) ||
          !/^web\s*s[oaei][a-z]{1,7}$/i.test(slot[2]) || /[不没否]/.test(p.raw)) return;
      const end=p.text.indexOf(slot[1])+slot[1].length;
      const prefix=p.text.slice(0,end);
      if (!p.text.includes(slot[1]) || !/^[ “"]*web[ a-z]{1,15}[”" ?？。.]*$/i.test(p.text.slice(end)) ||
          foldTurn(prefix)!==foldTurn(p.raw.slice(0,slot.index)+slot[1])) return;
      frames.unshift(p);
      let head=prefix;
      const prior=parts.get(j-1);
      const place=prefix.slice(0,prefix.indexOf(slot[1])).trim();
      if (prior && /^[\u3400-\u9fff]{2,6}$/.test(place) && p.audioStartMs>=prior.audioEndMs &&
          p.audioStartMs-prior.audioEndMs<=1250 && !literal(prior.raw) && !/[不没否]|举例|修改|替换/.test(prior.raw)) {
        const pos=prior.text.lastIndexOf(place);
        if (pos>0 && prior.text.indexOf(place)===pos && prior.raw.includes(place) &&
            /^[\u3400-\u9fff]{0,3}怎么(?:还|又)?(?:写着|使用|用的|叫做|显示)[。？?]?$/.test(prior.text.slice(pos+place.length))) {
          head=prior.text.slice(0,pos).replace(/[，, ]*$/,'')+'，'+head;
          frames.unshift(prior);
        }
      }
      return {kind:'spelling',frames:frames.map(f=>f.text),replacement:head+(storage?' Web SQL？':' WebSocket？')};
    }
    const token=foldTurn(p.raw).toLowerCase();
    // A partial spelling may sound like Chinese. Require two Web onsets
    // in both PC passes, a matching alphabetic suffix on the phone, and
    // an independently spelled final name. Do not consume a command.
    const doubled=s=>/^(?:web(?:搜|收|so|sho|sq)){2}$/i.test(foldTurn(s));
    const phonetic=storage && /^(?:我也?|外)(?:不|部)[搜收]websq$/i.test(token) &&
      doubled(p.heard) && doubled(p.computer) && /websql$/i.test(foldTurn(last.heard));
    if (!phonetic && !/^(?:web(?:so|sho|s|circuit|soccer|socker|skill|sq|soirc?|socc)?){1,3}$/.test(token)) return;
    if (!phonetic && !/^[a-z ,，。.?？]+$/i.test(p.text)) return;
    frames.unshift(p);
  }
}

export function adjacentRepair(left,right,format={}) {
  if (left && right && format.autoClean!==false && format.autoFixTypos!==false &&
      format.autoPunctuation!==false) {
    const restart=interruptedSpeech(left,right) || spokenRestart(left,right) || closeRestart(left,right,format) ||
      repeatedModifier(left,right) || (right.audioStartMs-left.audioEndMs<=1200 && resumedClause(left,right,format));
    if (restart) return restart;
  }
  if (left && right && format.autoClean!==false && format.autoPunctuation!==false && format.autoFixTypos!==false &&
      right.log.gap>=0 && right.log.gap<=1350 && Math.abs(right.audioStartMs-left.audioEndMs)<=320 &&
      !literal(left.text+right.text) && !/不要|除非|如果|禁止|原文|请再|然后再/.test(left.text)) {
    const lead=left.text.match(/(看看|看一下|测试一下|试试)[，,]?[ \t]*[再在]((?:比较|很|非常|特别|相对)?[\u3400-\u9fff]{1,6}的)[。，]?$/);
    const broken=left.text.match(/(?:^|[，。；])(间隔|次数|时间|大小|长度|速度|端口)[。，]?$/);
    if (broken && right.log.gap<=720 && right.heard && !left.paragraphBreak &&
        compact(right.heard).startsWith(compact(right.text).slice(0,4))) {
      const joined=left.text+right.text, fixed=cleanFieldRestarts(joined,format);
      if (fixed!==joined) return {kind:'field',replacement:fixed};
    }
    const tail=right.text.match(/^(环境|场景|条件|情况)(下|中|里)/);
    if (lead && tail) {
      const phrase=lead[1]+'在'+lead[2];
      const expected=phrase+tail[0];
      const confirmed=right.context && compact(right.context).includes(expected);
      if (confirmed || compact(left.raw).endsWith(phrase.slice(0,-1)) || compact(left.raw).endsWith(phrase)) {
        return {kind:'clause',replacement:left.text.slice(0,lead.index)+phrase+right.text};
      }
    }
  }
  if (!left || !right || format.autoClean===false || format.autoFixTypos===false ||
      !(right.log.gap>=0 && right.log.gap<=800) ||
      !(Math.abs(right.audioStartMs-left.audioEndMs)<=96) ||
      !right.heard || literal(left.text+right.text) || /原来|如果|除非|不|没|否|勿|禁止|保留|对比|分别|以及|或者/.test(left.text)) return;
  const a=left.text, b=right.text;
  const prefix=a.match(/版本号?(?:是|为|[:：])\s*(\d{2,5})[。，]?$/);
  const full=b.match(/^(\d{1,3}\.\d{1,4}\.\d{1,5})[。，]?$/);
  if (prefix && full && format.normalizeNumbers!==false && ['valley','limit','speaker'].includes(left.log.boundary)) {
    const digits=full[1].replaceAll('.','');
    const version = s=>compact(normalizeSpokenNumbers(s||''));
    if (digits.startsWith(prefix[1]) && digits.length===prefix[1].length+1 &&
        [right.raw,right.heard].every(s=>version(s)===full[1]) &&
        version(left.heard).match(/版本号?(?:是|为)(\d+)$/)?.[1]===prefix[1]) {
      return {kind:'version',replacement:a.slice(0,a.lastIndexOf(prefix[1])).trimEnd()+' '+b};
    }
  }
  // A standalone false start repeated immediately in a forecast. Do not
  // collapse an intentional full sentence or a repeated number.
  const fragment = a.match(/^(整体|总体|运行效率|性能|内存占用|响应速度|平均耗时|成功率)。?$/)?.[1];
  const restart=b.match(/^(预计|预估|估计|预计能|大约)(.{2,8})/);
  if (fragment && restart && restart[2].startsWith(fragment) && compact(left.heard)===fragment &&
      compact(right.heard).startsWith(restart[1]+fragment)) return {kind:'fragment',replacement:b};
}
