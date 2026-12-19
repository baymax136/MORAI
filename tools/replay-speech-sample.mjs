// Read the paired computer's latest sample locally. No remote API can
// return audio or transcripts. A time range requests another raw decode.
import { moraiData } from '../lib/long-pairing.mjs';
import { speechTestStore } from '../lib/speech-test.mjs';
import { createLocalStreamingAsr } from '../lib/local-streaming-asr.mjs';
import { diagnosticText } from '../public/speech-diagnostics.js';
import { replaySpeechSample } from '../lib/speech-regression.mjs';
import { readFileSync } from 'node:fs';
import { compareReplay } from './speech/compare-replay.mjs';

const [action, first, last] = process.argv.slice(2);
const store = speechTestStore({dataDir:moraiData});
const sample = store.read();
function compareReference(lanes) {
  const file=process.argv.find(arg=>arg.startsWith('--reference='))?.slice('--reference='.length);
  if(!file) return;
  const expected=readFileSync(file==='-' ? 0 : file,'utf8');
  for(const row of compareReplay(expected,sample,lanes))
    console.log(row.label+' · 范本 '+row.characters+' 字符 · 差异 '+row.edits+' · 文字匹配 '+row.match.toFixed(2)+'%');
}
if (!sample) {
  console.log('当前没有未过期的测试录音。');
} else {
  const {pcm,segments,duration,results,truncated,expires} = sample;
  try {
    if (!action || action === '--status') {
      console.log({durationMs:duration,truncated,segments:segments.length,
        reviewed:results?.length ?? 0,expires:new Date(expires).toISOString()});
    } else if (action === '--open') {
      const {openReplay}=await import('./speech/open-replay.mjs');
      await openReplay({pcm,segments},process.argv.slice(3));
    } else if (action === '--stats') {
      console.log(sample.stats ? diagnosticText(sample.stats) : '没有随录音保存的统计。');
    } else if (action === '--report') {
      if (!sample.report) console.log('配对电脑尚未完成复听。');
      else {
        const {summary:r,rows,gaps}=sample.report;
        if(r.supplemented?.length) console.log('电脑空闲时补听上下文的分段',r.supplemented.join('、'));
        if(r.conflicts?.length) console.log('电脑修改后，独立复听与手机初稿一致的分段',r.conflicts.join('、'));
        const labels={same:'内容一致',different:'内容有差异',empty:'无独立识别文字',failed:'复听失败',
          number:'数字或单位',identifier:'技术名称',action:'操作或条件',negative:'否定含义',literal:'字面内容',tail:'尾字保护'};
        console.log('录音对照报告 · '+r.total+' 段 · 文字差异 '+r.different+' 段 · 无结果 '+r.missing+' 段 · 数字需核对 '+r.numbers.length+' 段');
        for (const row of rows) {
          console.log(['第 '+row.frame+' 段',row.start+'–'+row.end+' 毫秒',labels[row.state],
            row.changed && '上屏有调整',row.guard && '原稿保护（'+(labels[row.guard]||'其他')+'）',
            row.reason && '复听差异（'+(labels[row.reason]||'其他')+'）',
            ...row.numeric.map(n=>n.from+' → '+(n.values.join(' / ')||'请核对'))].filter(Boolean).join(' · '));
        }
        console.log('停顿或尾部识别到文字的时段（毫秒）',gaps.map(g=>g.start+'–'+g.end).join('，')||'无');
      }
    } else if (action === '--models') {
      const {replayModels}=await import('./speech/replay-models.mjs');
      const {native,recorded,fresh}=await replayModels(sample,createLocalStreamingAsr({dataDir:moraiData}),first,last);
      console.log('本机离线复测 · 沿用原分段和尾字线索 · 重算声纹及词时间戳 · 原稿不同的低音量片段仅按唯一相邻文字对齐 · 不模拟手机负载、网络和热词');
      console.log('原记录过滤',recorded.original,'本次声纹候选',native.filteredFrames);
      for (const row of native.speakerLog) if(row.reason==='candidate') console.log(JSON.stringify(row));
      const lanes=[['沿用原候选',recorded],['重新识别',fresh]];
      compareReference(lanes);
      for(const [label,r] of lanes) {
        console.log(label,'过滤',r.omitted);
        console.log('分段采纳',r.review.votes,'跨段复听',r.log.filter(x=>x.contextState)
          .map(({frame,contextState,contextMs})=>({frame,contextState,contextMs})));
        for(const change of r.changes) console.log(JSON.stringify(change));
        console.log(r.text);
      }
    } else if (action === '--regression') {
      const r=await replaySpeechSample(sample);
      const lanes=[['当前规则',r]];
      if(results?.some(row=>row.context)){
        const byId=new Map(results.map(row=>[row.frame,row.context]));
        const extra=await replaySpeechSample({...sample,segments:segments.map(p=>({...p,context:p.context || byId.get(p.frame)}))});
        lanes.push(['增加离线补听',extra]);
        console.log('补听后相对于实时规则的差异',extra.changes.filter(c=>!r.changes.some(v=>v.frame===c.frame && v.now===c.now)));
      }
      compareReference(lanes);
      console.log('同录音文字回归 · 沿用已保存的手机分段和电脑候选，使用当前默认纠错规则。未重算声纹和局部音频裁剪。');
      for (const change of r.changes) console.log(JSON.stringify(change));
      console.log('跨段整理后全文\n'+r.text);
    } else if (action === '--compare') {
      if (!results) console.log('配对电脑尚未完成复听。');
      const clips = results || segments;
      for (const {frame,start,end,text,failed,context} of clips) {
        const row = segments.find(item=>item.frame===frame);
        console.log(JSON.stringify({frame,start,end,...row,replay:text,failed,supplementalContext:row?.context?undefined:context}));
      }
    } else if (action === '--range') {
      const start=Number(first),end=Number(last);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start<0 || end>duration ||
          end<=start || end-start>25000) throw Error('请指定录音内起止毫秒，单次最长 25 秒。');
      const decoder=createLocalStreamingAsr({dataDir:moraiData}).testDecoder;
      console.log(await decoder.decode(pcm.subarray(start*32,end*32),new AbortController().signal));
    } else throw Error('可用参数为 --status、--stats、--report、--compare、--regression、--open --root 模型目录、--models XASR目录 CAM文件 或 --range 起始毫秒 结束毫秒。');
  } finally { pcm.fill(0); }
}
