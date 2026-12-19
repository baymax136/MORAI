import { normalizeSpokenNumbers, protectLiterals } from './speech-text.js';

// Only the audio recognizer can supply this evidence. A text editor is never
// allowed to infer a unit from a number or a time restriction from a command.
const timing = /(?:超时(?:时间|时长)?|等待(?:时间)?|间隔(?:时间)?|延迟|时长|耗时|用时|限时|倒计时)(?:设置为|设置成|调整为|调整到|改成|改为|设为|为|是|到|约)?[ \t]*([\d零〇幺一二两三四五六七八九十百千]{1,8})(?:[ \t]*(毫|小))?(?=[ \t]*(?:$|[，。！？、；,.!?;](?!\d)|然后|之后|再|并且|同时))/g;
const timeUnit = /^(毫秒|秒钟?|分钟|小时)(?!钟|表|针|数)/;
const ending = /(?:输入框|对话框|文本框|复选框|工具栏|快捷键|输入法|麦克风|浏览器|滚动条|扬声器|代码|按钮|页面|模型|接口|配置|网络连接|开源项目|代码仓库|远程仓库|准确率|识别率|连接状态|超时时间|重试间隔|操作体验|完整内容|相关信息|[的面段些行入]文字|[何有行关]操作|(?:提交或(?:者)?|不要|禁止)推送)$/;
const compact = text => normalizeSpokenNumbers(text).replace(/[\s，。！？、；：,!?;:]|(?<!\d)\.|\.(?!\d)/g, '');
const unique = (text, key) => text.includes(key) && text.indexOf(key) === text.lastIndexOf(key);

// The phone may be offline. Use the last character actually heard on the
// second stream only when the preceding four characters agree uniquely.
export function recoverPhoneEnding(source, replay) {
  if (!source || !replay || source.length > 6000 || replay.length > 100 ||
      /[“”「」『』"']|原文|拼写|逐字/.test(source) || protectLiterals(source).hasLiterals) return source;
  const before = compact(source), heard = compact(replay);
  const anchor = before.slice(-4);
  if (!/^[\u3400-\u9fff]{4}$/.test(anchor) || !unique(before,anchor) || !unique(heard,anchor) ||
      !heard.endsWith(anchor + heard.at(-1)) || !(ending.test(heard) ||
        /(?:聊天项目|软件项目|颜色|发送消息|输入内容|(?:语音|文字|键盘)输入)$/.test(heard))) return source;
  const at = source.replace(/[\s，。！？,.!?]+$/, '').length;
  return source.slice(0,at) + heard.at(-1) + source.slice(at);
}

// Propose small edits at the original offsets, even when punctuation, a term
// or another clause differs. Never use a position inferred from the model.
export function recoveryPlan(source, candidate, { confirmRestart = false, normalizeNumbers = true } = {}) {
  if (!candidate || !source || source.length > 6000 || candidate.length > 6000 ||
      protectLiterals(source).hasLiterals || protectLiterals(candidate).hasLiterals) return;
  const after = compact(candidate), before = compact(source);
  const edits = [];
  // A dropped "不" must not be inferred from "对". The acoustic replay
  // must repeat both colour names and explicitly negate the first one,
  // and the cleaned pass must agree on the entire corrected sentence.
  if (confirmRestart && !/[不没勿别禁未“「『"']|保留|举例|如果|除非|原文|先.*再/.test(source)) {
    const m = source.match(/(?:颜色|配色|背景色|字体色)(?:改成|改为|设为|设置为)([红橙黄绿青蓝紫黑白灰粉]色)[，,。]\s*对[，,。]\s*(?:改成|改为|设为|设置为)([红橙黄绿青蓝紫黑白灰粉]色)(?=$|[，,。！？；])/);
    if (m && m[1] !== m[2]) {
      const at = m.index + m[0].indexOf(m[1]);
      const size = m.index + m[0].length - at - m[2].length;
      const corrected = source.slice(0, at) + source.slice(at + size);
      const spoken = before.replace(m[1] + '对', m[1] + '不对');
      if (after === compact(corrected) && unique(before, m[1] + '对') && unique(before, m[2])) {
        edits.push({ at, size, value: '', final: false, agrees: heard => heard === spoken });
      }
    }
  }
  // Never pick a port by range or frequency alone. A six-digit value
  // may have one doubled digit, but the same explicit port setting must
  // be heard on both acoustic passes, without another competing value.
  for (const m of source.matchAll(/端口号?(?:设置为|设为|改成|改为|是|为)[ \t]*([1-9]\d{5})(?=[ \t]*(?:$|[，。！？；,!?;]|\.(?!\d)))/g)) {
    if (/[“”「」『』"']|不要|不应|禁止|保留|原文|举例|错误|无效|测试用例/.test(source)) continue;
    const digits = m[1], at = m.index + m[0].length - digits.length;
    const label = compact(m[0].slice(0, -digits.length));
    if (!unique(before, '端口') || !unique(after, '端口')) continue;
    const value = after.slice(after.indexOf(label) + label.length).match(/^[1-9]\d{4}(?![\d.])/)?.[0];
    if (!value || Number(value) > 65535 || !after.includes(label + value)) continue;
    if (![...digits].some((digit, i) => digit === digits[i + 1] && digits.slice(0, i) + digits.slice(i + 1) === value)) continue;
    const confirmed = before.replace(label + digits, label + value);
    if (after !== confirmed) continue;
    edits.push({ at, size: digits.length, value, final: false, agrees: heard => heard === confirmed });
  }
  // A four-digit port can be perfectly valid. Only restore a single
  // missing final digit if two acoustic passes agree on the entire value.
  for (const m of source.matchAll(/端口号?(?:设置为|设为|改成|改为|是|为)?[ \t]*([1-9]\d{2,3})(?=[ \t]*(?:$|[，。！？；,!?;]|\.(?!\d)))/g)) {
    const prefix = compact(m[0]), n = m[1];
    if (!unique(before, prefix) || !unique(after, prefix) || !unique(before, n)) continue;
    const rest = after.slice(after.indexOf(prefix) + prefix.length);
    const digit = rest.match(/^\d(?![\d.])/)?.[0];
    if (!digit || Number(n + digit) > 65535) continue;
    const at = m.index + m[0].length;
    const next = compact(source.slice(at)).slice(0, 3);
    if (next ? !rest.slice(1).startsWith(next) : rest.length !== 1) continue;
    edits.push({ at, size: 0, value: digit, final: false, agrees: heard => {
      const key = prefix + digit;
      return unique(heard, key) && (next ? heard.includes(key + next) : heard.endsWith(key));
    } });
  }
  // A damaged negative instruction may contain a spurious syllable before
  // "更不要". Never remove a prohibition or change its object based on text
  // alone. Require both acoustic passes to repeat the same complete phrase.
  for (const m of source.matchAll(/(?:幺不|一不)?更不要新(?=打包(?:安装|发布))/g)) {
    const action = source.slice(m.index + m[0].length, m.index + m[0].length + 4);
    const target = '更不要重新' + action;
    if (!unique(after, target) || !unique(before, action) || !/不要|不得|禁止/.test(before.slice(0, before.indexOf(action) - 4))) continue;
    edits.push({ at: m.index, size: m[0].length, value: '更不要重新', final: false,
      agrees: heard => unique(heard, target) && unique(heard, action) });
  }
  for (const m of source.matchAll(timing)) {
    const partial = m[2] || '';
    // A number at the end of the phone draft has no unit yet, so the
    // ordinary normalizer deliberately leaves it in Chinese. Compare its
    // value only inside this field. Never invent a duration or a unit.
    if (/^[零〇幺一二两三四五六七八九十百千]+$/.test(m[1]) && !partial) {
      const value=normalizeSpokenNumbers('编号'+m[1]).slice(2);
      const prefix=compact(m[0].slice(0,m[0].lastIndexOf(m[1])));
      const at=m.index+m[0].lastIndexOf(m[1]);
      const final=!source.slice(at+m[1].length).replace(/[\s。！？.!?]/g,'');
      if (!/^(?:0|[1-9]\d{0,4})$/.test(value) || !final ||
          /[“”「」『』"']|逐字|原文|举例|不要|禁止|除非|如果/.test(source) ||
          !unique(before,prefix) || !unique(after,prefix)) continue;
      const unit=after.slice(after.indexOf(prefix)+prefix.length+value.length).match(timeUnit)?.[1];
      const exact=prefix+value+unit;
      if (!unit || !after.endsWith(exact) || compact(source.slice(0,at))+value+unit!==after) continue;
      edits.push({at,size:m[1].length,value:normalizeNumbers ? value+' '+unit : m[1]+unit,final:true,
        agrees:heard=>heard.endsWith(exact) && unique(heard,prefix)});
      continue;
    }
    const key = compact(m[0].slice(0, m[0].length - partial.length));
    const digits = key.match(/\d+$/)?.[0];
    if (!digits) continue;
    if (!unique(before, key) || !unique(after, key)) continue;
    const suffix = after.slice(after.indexOf(key) + key.length);
    const unit = suffix.match(timeUnit)?.[1];
    const at = m.index + m[0].length;
    const final = !source.slice(at).replace(/[\s。！？.!?]/g, '');
    if (!unit || !unit.startsWith(partial) || (final && suffix !== unit)) continue;
    // Include a Chinese character before the entire number: 130 ≠ 30.
    const anchor = unique(before, digits) ? key.slice(-digits.length - 1) : key;
    edits.push({ at, size: 0, value: unit.slice(partial.length), final, agrees: heard => {
      const pos = heard.lastIndexOf(anchor);
      if (pos < 0) return false;
      const rest = heard.slice(pos + anchor.length);
      return final ? rest === unit : rest.match(timeUnit)?.[1] === unit && unique(heard, anchor);
    } });
  }
  // "已经完成" is valid by itself. Restore an omitted recognition verb
  // only with two acoustic matches at the same unambiguous location.
  for (const m of source.matchAll(/(?:已经|已)(?=完成的(?:内容|文字|部分))/g)) {
    const at = m.index + m[0].length;
    const left = compact(source.slice(0, at)).slice(-5);
    const right = compact(source.slice(at)).slice(0, 5);
    if (left.length < 3 || !unique(before, left + right)) continue;
    const key = left + '识别' + right;
    if (unique(after, key)) edits.push({ at, size: 0, value: '识别', final: false, agrees: heard => unique(heard, key) });
  }
  // Only restore dropped qualifiers from matching audio at the same
  // location. Never finish a list by guessing a plausible adjective.
  if (!/[“”「」『』"']|原文|翻译|举例|删除|推送|提交|不要|禁止/.test(source)) {
    for (const m of source.matchAll(/(?:内存|磁盘|空间|带宽)(?=减少|增加|降低|提升)|我(?:们)?希望(?=进一步|继续优化)/g)) {
      const at = m.index + m[0].length;
      const value = m[0].endsWith('希望') ? '能够' : '占用';
      const left = compact(source.slice(0, at)).slice(-5), right = compact(source.slice(at)).slice(0,6);
      const key = left + value + right;
      if (right.length < 3 || !unique(before, left + right) || !unique(after, key)) continue;
      edits.push({ at, size: 0, value, final: false, agrees: heard => unique(heard, key) });
    }
    const tail = before.match(/[\u3400-\u9fff]{3,8}(?:和|与|以及)$/)?.[0];
    if (tail && after.startsWith(before) && unique(before,tail)) {
      const value = after.slice(before.length);
      if (/^[\u3400-\u9fff]{2,5}$/.test(value) && !/[非无不别勿禁未没否]|删除|推送|执行|提交|清空|安装|下载/.test(value)) {
        const at = source.replace(/[\s。！？.!?]+$/, '').length;
        edits.push({ at, size: 0, value, final: true, agrees: heard => heard.endsWith(tail + value) });
      }
    }
  }
  const word = after.match(ending)?.[0];
  if (word && before.length >= 3) {
    const stem = word.slice(0, -1);
    const repeated = before.endsWith(stem + stem.at(-1));
    const base = repeated ? before.slice(0, -1) : before;
    if (base.endsWith(stem) && after.endsWith(base.slice(-3) + word.at(-1))) {
      const size = repeated ? 1 : 0;
      const at = source.replace(/[\s。！？.!?]+$/, '').length - size;
      edits.push({ at, size, value: word.at(-1), final: true, agrees: heard => heard.endsWith(after.slice(-4)) });
    }
  }
  // A connective and a time qualification can sound alike. Require the
  // same prohibition and action on all passes, with one unique occurrence.
  for (const m of source.matchAll(/但是(?=(不要|不得|不能)[ \t]*(修改|提交|推送|执行|操作|重启|部署|删除|发布|安装|更改))/g)) {
    const key = m[1] + m[2];
    if (!unique(before, key) || !unique(after, key) || !after.includes('暂时' + key)) continue;
    edits.push({ at: m.index, size: 2, value: '暂时', final: false,
      agrees: heard => unique(heard, key) && heard.includes('暂时' + key) });
  }
  if (!edits.length) return;
  return {
    seconds: edits.every(edit => edit.final) ? 2.4 : 10,
    apply(replay) {
      const heard = compact(replay);
      let text = source;
      for (const { at, size, value, agrees } of edits.sort((a, b) => b.at - a.at)) {
        if (agrees(heard)) text = text.slice(0, at) + value + text.slice(at + size);
      }
      return text;
    }
  };
}
