import { protectLiterals, normalizeSpokenNumbers } from './speech-text.js';

// Only compare explicitly labelled fields. The source text remains the
// authority for everything around the value, including units and conditions.
const field = /(端口号?|\bport\b|版本号?|(?:连接|请求|读取)?超时(?:时间)?|重试间隔|(?:最大)?重试次数|金额|价格|费用)[ \t]*(?:设置为?|调整为|改成|改为|升级到|更新到|设为?|是|为|用|[:：=])?[ \t]*([0-9零〇幺一二两三四五六七八九十百千万漏陆溜洞][0-9零〇幺一二两三四五六七八九十百千万漏陆溜洞点. \t]{0,38})(?![\w点])/gi;
const chinese = '零一二三四五六七八九';
const aliases = {幺:1,两:2,〇:0,漏:6,陆:6,溜:6,洞:0};
const asDigits = s => s.replace(/[点 \t]/g,c=>c==='点'?'.':'').replace(/[零〇幺一二两三四五六七八九漏陆溜洞]/g,
  c=>String(aliases[c] ?? chinese.indexOf(c)));
const validPort = value => /^(?:0|[1-9]\d{0,4})$/.test(value) && +value <= 65535;
const validVersion = value => /^\d{1,4}(?:\.\d{1,6}){2,3}$/.test(value);
const caution = /[“”「」『』"']|逐字|原文|拼写|举例|字面|否定|不要|不能|禁止|除非|如果|保留|分别|或是|对比|不是|而非|不对/;

export function numericFields(text) {
  if (typeof text !== 'string' || !text || text.length > 6000) return [];
  const rows=[];
  const plain=text.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\n]*(?:\x60|$)/g,code=>' '.repeat(code.length));
  for (const m of plain.matchAll(field)) {
    const label=m[1], raw=m[2].trimEnd().replace(/\.$/,'').trimEnd();
    const start=m.index+m[0].length-m[2].length, end=start+raw.length;
    const before=text.slice(0,start).split(/[。！？；\n]/).at(-1);
    const after=text.slice(end).split(/[。！？；\n]/)[0];
    // Port suggestions always require a click. A separate clause about
    // another setting should not hide them. Keep the full sentence guard
    // for version repairs, which can be applied automatically.
    const context=/端口|port/i.test(label) ? before.split(/[，,]/).at(-1)+after.split(/[，,]/)[0] : before+after;
    if (caution.test(context) || protectLiterals(before+raw+after).hasLiterals ||
        /^(?:[\w%‰％-]|\.\d|[ \t]*[至到~～])/.test(after) ||
        /(?:[“「『"])[^”」』"]*$/.test(text.slice(0,start))) continue;
    const kind=/端口|port/i.test(label)?'port':label.startsWith('版本')?'version':
      /金额|价格|费用/.test(label)?'money':label.includes('次数')?'count':label.includes('间隔')?'interval':'timeout';
    const unit=after.match(/^[ \t]*(毫秒|秒钟?|分钟|小时|元|块钱|次)/)?.[1] || '';
    if (['money','count','interval','timeout'].includes(kind) && !unit) continue;
    if ((kind==='port'||kind==='version') && (unit || !/^(?:[ \t]*$|[ \t]*[，,、.!?]|[ \t]*(?:然后|并且|以及|同时))/.test(after))) continue;
    const value=/[十百千万]/.test(raw)?normalizeSpokenNumbers(raw+unit).slice(0,unit?-unit.length:undefined):asDigits(raw);
    if (!/^\d+(?:\.\d+){0,3}$/.test(value) || kind==='port' && value.includes('.')) continue;
    rows.push({kind, label, raw, start, end, value, unit, suspect:/[漏陆溜洞]/.test(raw)});
  }
  return rows;
}

function collapsed(value) {
  // Only suggest removing a repeated digit when the token itself is
  // too wide. 65536, for example, is also a common intentional limit.
  if (value.length!==6) return [];
  const choices=new Set();
  for (const m of value.matchAll(/(\d)\1+/g)) {
    const shorter=value.slice(0,m.index)+value.slice(m.index+1);
    if (validPort(shorter)) choices.add(shorter);
  }
  return [...choices];
}
function versionEcho(row) {
  const last=row.value.split('.').at(-1);
  if (!validVersion(row.value) || last.length<4 || last.length%2) return '';
  const half=last.slice(last.length/2);
  if (last!==half+half || /^(\d)\1+$/.test(half)) return '';
  return row.value.slice(0,-half.length);
}
const sameField=(a,b)=>a.kind===b.kind && a.unit===b.unit;
function one(row,rows) {
  const matches=rows.filter(item=>sameField(row,item));
  return matches.length===1 ? matches[0] : null;
}
function nearby(a,b) {
  if (a.length<b.length) return nearby(b,a);
  if (a.length-b.length>1) return false;
  for(let i=0;i<a.length;i++) if(a[i]!==b[i])
    return a.slice(i+1)===b.slice(i+(a.length===b.length?1:0));
  return true;
}

// Pick an extra short local listen only for a suspect field, never send a
// separate audio request. Positions are estimates used to keep context.
export function numberProbePlan(draft,heard) {
  const primary=numericFields(draft), refined=numericFields(heard);
  for(const [rows,other,line] of [[primary,refined,draft],[refined,primary,heard]]) {
    for(const row of rows) {
      const alt=one(row,other);
      if (!(row.suspect || row.kind==='port' && +row.value>65535 ||
          row.kind==='version' && versionEcho(row) || alt && alt.value!==row.value)) continue;
      const center=(row.start+row.end)/2/line.length;
      return {kind:row.kind, center};
    }
  }
  // A decoder sometimes attaches the next field ("连接超时…") to a
  // port without a separator. Use this reading only to ask for a probe,
  // never to accept or offer a value in the editor.
  if (draft && heard && draft.length<=6000 && heard.length<=6000 &&
      !caution.test(draft+heard) && !protectLiterals(draft+heard).hasLiterals) {
    const read=s=>numericFields(s.replace(/([\d幺零〇一二两三四五六七八九])[ \t]*(?=(?:连接|请求|读取)?超时|重试间隔)/g,'$1，'))
      .filter(row=>row.kind==='port');
    const a=read(draft), b=read(heard);
    if (a.length===1 && b.length===1 && a[0].value!==b[0].value)
      return {kind:'port',center:Math.min(1,(a[0].start+a[0].end)/2/draft.length)};
  }
}

// A PC proposal and its acoustic transcript may come from the same
// decoder. A contrary reading on the short window vetoes an automatic
// port completion, even if the proposed longer number is valid.
export function conflictingPort(source,repaired,probe) {
  if (!probe || !repaired || source===repaired || !/端口/.test(source)) return false;
  const ports=s=>numericFields(s).filter(row=>row.kind==='port');
  const a=ports(source), b=ports(repaired), c=ports(probe);
  return a.length===1 && b.length===1 && a[0].value!==b[0].value &&
    c.some(row=>row.value!==b[0].value);
}

// Never silently alter a well-formed port, amount or release identifier.
// For a broken version word require two realizations of the same suffix
// AND an independent literal reading of the digits in the audio.
export function reviewNumbers(text, {computer, heard, probe}={}, options={}) {
  const rows=numericFields(text), sources=[computer,heard,probe].map(numericFields);
  const choices=[], repairs=[];
  let out='',at=0;
  for (const row of rows) {
    const {kind,value,raw,start,end,label,unit}=row;
    const unique=one(row,rows);
    const observations=unique ? sources.map(list=>one(row,list)) : [];
    const witnesses=observations.filter(x=>x && !x.suspect);
    const values=[...new Set(witnesses.map(x=>x.value))];
    const candidates=new Set();
    const echo=kind==='version' && versionEcho(row);
    const malformed=row.suspect || kind==='version' && /\d[ \t]+[零〇一二三四五六七八九]/.test(raw);
    const outOfRange=kind==='port' && +value>65535;
    if (outOfRange) for (const v of collapsed(value)) candidates.add(v);
    const repairAllowed=kind==='version' && malformed && options.autoClean!==false &&
      options.autoFixTypos!==false && options.normalizeNumbers!==false && !/[十百千]/.test(raw);
    const acoustic=observations.slice(1).filter(x=>x && !x.suspect);
    const confirmedEcho=echo && acoustic.length && values.every(v=>v===value||v===echo);
    const confirmedWord=!echo && validVersion(value) && acoustic.length===2 &&
      values.length===1 && values[0]===value;
    if (repairAllowed && (confirmedEcho||confirmedWord)) {
      const to=confirmedEcho ? echo : value;
      out+=text.slice(at,start)+to;
      at=end;
      repairs.push({kind,from:raw,to});
      continue;
    }
    if (echo && (malformed || values.includes(echo))) candidates.add(echo);
    if (row.suspect && values.includes(value) && !echo && !outOfRange) candidates.add(value);
    for (const v of values) {
      if (v===value || !nearby(value,v)) continue;
      if (kind==='port' && validPort(v) || kind==='version' && validVersion(v) ||
          !['version','port'].includes(kind) && /^\d+(?:\.\d+)?$/.test(v)) candidates.add(v);
    }
    if (candidates.size || outOfRange) choices.push({label,kind,unit,from:raw,start,end,
      outOfRange,candidates:[...candidates].slice(0,3)});
  }
  return {text:out+text.slice(at),choices,repairs};
}

// Locate the same field again after paragraph formatting and speaker
// filtering. Duplicated or removed values cannot inherit another hint.
export function finalNumberChoices(text,hints=[]) {
  const rows=numericFields(text);
  const result=reviewNumbers(text).choices;
  for (const hint of hints) {
    const matches=rows.filter(x=>sameField(x,hint) && x.raw===hint.from);
    if (matches.length!==1 || hints.filter(x=>sameField(x,hint)&&x.from===hint.from).length!==1) continue;
    const row=matches[0], previous=result.find(x=>x.start===row.start);
    if(previous) previous.candidates=[...new Set([...previous.candidates,...hint.candidates])].slice(0,3);
    else result.push({...hint,start:row.start,end:row.end});
  }
  return result.sort((a,b)=>a.start-b.start);
}
