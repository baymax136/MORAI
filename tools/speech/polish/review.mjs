/** Build an offline comparison for the synthetic suites. No private replay data. */
import {readFileSync, writeFileSync} from 'node:fs';

const [source, target, third, fourthArg] = process.argv.slice(2);
const initial = third === '--initial';
const reserve=third==='--reserve';
const [dictation,audit] = initial||reserve ? [] : [third,fourthArg];
const {rows, holdout, acceptanceId, layoutId, modelSHA256, model, test, sha256, layout, summary} = JSON.parse(readFileSync(source,'utf8'));
const sixth=test==='04c5cec8feb63b27dab6f3c0eeece514ed64472f92e1b86971341c942e1e50a0';
const fifth=sixth||test==='d952d9a7d84f8d1dfbf234f92b36b47b189051790efa09d18f8f7890cca3b40c';
const fourth=test==='37145d81dd11770fb61f50da0c5d09bb5e84d38067015b95f0e52b93ab803fa9' &&
  layoutId==='0a68102f0a3edbc1d2b1ad918f868101acc0f939f947b624d687de057d43b095';
const current = acceptanceId === '6b237851e00cf5d730a1de99d2b2b0acd1718edc408f7de4e2f47e64aab7e6ef' &&
  layoutId === '50bf26264bb3ada968dc1842b755643e2158a787c9c318abfb8730e3f726b53b';
const required = sixth ? {text:80,voice:160} : fifth ? {text:64,voice:128} : fourth ? {text4:72,voice4:144,layout4:10} : current ? {new:100, audio:192, previous:162, layout:8} : {holdout:40, text:60, voice:32, old:30};
if ((!fifth && !fourth && !current && holdout !== 'b307ff778ded824dec428017da4d99f8e2d95873f6553cccf7c6388baccc72fd') ||
    rows.length !== (sixth ? 240 : fifth ? 192 : fourth ? 226 : current ? 462 : 162) ||
    Object.entries(required).some(([suite,n])=>rows.filter(r=>r.suite===suite).length!==n)) {
  throw Error('Expected a complete public comparison report');
}
if (fifth) {
  for(const r of rows) {
    if(!['voice','text'].includes(r.suite) || typeof r.expected!=='string') throw Error('Unexpected speech input');
    r.expected=[r.expected];
    r.suite+='5';
  }
}
if (initial) {
  const pre=JSON.parse(readFileSync(fourthArg,'utf8'));
  if (!fourth || pre.test!==test || pre.layoutId!==layoutId || !sha256 || pre.sha256!==sha256 ||
      pre.rows.length!==rows.length) throw Error('Mismatched initial evaluation');
  for (const [i,r] of rows.entries()) {
    const original=pre.rows[i];
    if (original.id!==r.id || original.input!==r.input || original.suite!==r.suite ||
        original.group!==r.group || JSON.stringify(original.expected)!==JSON.stringify(r.expected) ||
        typeof original.output['0.4']!=='string' || typeof original.exact['0.4']!=='boolean')
      throw Error('Mismatched initial row');
    r.output.original=original.output['0.4'];
    r.exact.original=original.exact['0.4'];
  }
  layout.original=pre.layout['0.4'];
}
if (reserve) {
  const extra=JSON.parse(readFileSync(fourthArg,'utf8'));
  if(!sixth || extra.model!==model || extra.test!=='16a1b1e4dc7ca585709ff06300be5c55693a198d5e9faa0bebb1c37f2b11b53a' ||
     extra.rows.length!==80 || ['extraText','extraVoice'].some(k=>extra.rows.filter(r=>r.suite===k).length!==40))
    throw Error('Missing or mismatched post-fix checks');
  for(const r of extra.rows) {
    if(typeof r.expected!=='string') throw Error('Missing reference');
    rows.push({...r,expected:[r.expected]});
  }
}
if (dictation) {
  const extra=JSON.parse(readFileSync(dictation,'utf8'));
  if(!current || extra.modelSHA256!==modelSHA256 || extra.panel!=='d92df72b80ccddaaacb1a0e0f28928ec7c9b74dc39d56ae372ac73498e654dcc' ||
     extra.rows.length!==108 || extra.rows.filter(r=>r.suite==='transcript').length!==36 ||
     extra.rows.filter(r=>r.suite==='dictation').length!==72) throw Error('Unexpected dictation report');
  for(const row of extra.rows) rows.push({...row,id:String(rows.length+1)});
}
if (audit) {
  const extra=JSON.parse(readFileSync(audit,'utf8'));
  if(!current || extra.modelSHA256!==modelSHA256 || extra.panel!=='f8e37e211a9817caa99ac2ace145bcd5829ca9430a1c1f60f057425987e9aade' ||
     extra.rows.length!==180 || extra.rows.filter(r=>r.suite==='transcript').length!==60 ||
     extra.rows.filter(r=>r.suite==='dictation').length!==120) throw Error('Unexpected final panel');
  for(const row of extra.rows) rows.push({...row,id:String(rows.length+1),suite:'audit-'+row.suite});
}

function buildViewer(rows, current, fourth, layout, fifth, field, sixth) {
  const names = sixth ? {'0.6':'MORAI 0.6','0.5':'MORAI 0.5','4B':'说吧 4B',asr:'未经整理'} : fifth ? {'0.5':'MORAI 0.5','0.4':'MORAI 0.4','4B':'说吧 4B',asr:'未经整理',unformatted:'0.5 保留数词写法'} : {...(fourth ? {'0.4':'MORAI 0.4','0.3':'MORAI 0.3',policy:'只换规则',weights:'只换权重'} :
    current ? {'0.3':'MORAI 0.3','0.2':'MORAI 0.2', raw:'0.3 无保护'} :
    {'0.1':'MORAI 0.1',first:'0.2 第一轮',raw:'0.2 无保护',MORAI:'MORAI 0.2'}),
    '1.7B':'说吧 1.7B', '4B':'说吧 4B', '9B':'说吧 9B', asr:'未经整理'};
  if(current && rows.every(r=>typeof r.output.original==='string')) names.original='0.3 初版规则';
  if(fourth && rows.every(r=>typeof r.output.original==='string')) names.original='0.4 首测';
  const byId = id => document.getElementById(id);
  const box = (tag, content, cls='') => {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = content;
    return el;
  };
  function modelOptions(id, initial) {
    const sel = byId(id);
    for (const key of Object.keys(names)) sel.add(new Option(names[key], key));
    sel.value = initial;
  }
  modelOptions('left',sixth?'0.6':fifth?'0.5':fourth?'0.4':current?'0.3':'MORAI');
  modelOptions('right',fourth?'0.3':'4B');
  if(fifth) byId('mode').add(new Option('A 误改正确稿','damage'));
  const labels = sixth ? {voice5:'合成语音 160 条',text5:'文字原稿 80 句'} : fifth ? {voice5:'合成语音 128 条',text5:'文字原稿 64 句'} : fourth ? {text4:'文字原稿 72 句',voice4:'语音转写 144 条',layout4:'长文 10 篇'} :
    current ? {new:'验收 100 题',audio:'合成口述 192 条',previous:'旧版回归 162 题',layout:'长文 8 篇'} :
    {holdout:'追加 40 题', text:'首批 60 题', voice:'合成语音 32 条', old:'旧版回归 30 题'};
  if(sixth && rows.some(r=>r.suite==='extraVoice')) {
    labels.extraVoice='定稿后追加语音 40 条';
    labels.extraText='定稿后追加原稿 40 句';
  }
  if(rows.some(r=>r.suite==='dictation')) {
    labels.transcript='调试原稿 36 句';
    labels.dictation='调试语音 72 条';
  }
  if(rows.some(r=>r.suite==='audit-dictation')) {
    labels['audit-transcript']='追加原稿 60 句';
    labels['audit-dictation']='追加语音 120 条';
  }
  for (const [key,label] of Object.entries(labels)) byId('suite').add(new Option(label,key));
  function groups() {
    const sel = byId('group');
    sel.replaceChildren(new Option('全部类别',''));
    for (const k of new Set(rows.filter(r=>r.suite===byId('suite').value).map(r=>r.group)))
      sel.add(new Option(byId('suite').value==='voice' ? '音色 '+k : k,k));
  }
  function paint() {
    const [suite, group, a, b, mode] = ['suite','group','left','right','mode'].map(id=>byId(id).value);
    const all = rows.filter(r=>r.suite===suite && (!group || r.group===group));
    byId('summary').replaceChildren();
    for (const who of [a,b]) {
      const n = all.filter(r=>r.exact[who]).length;
      const bar = box('div','','score');
      bar.append(box('span',names[who]),box('b',n+' / '+all.length));
      const meter = box('div','','track');
      const fill = box('div','');
      fill.style.width = 100*n/all.length+'%';
      meter.append(fill);
      bar.append(meter);
      if (suite==='layout4' && !group && layout?.[who]) {
        const {hit,wanted,placed,f1}=layout[who];
        bar.append(box('small','分段命中 '+hit+' / '+wanted+' · 多分 '+(placed-hit)+' 处 · F1 '+(100*f1).toFixed(1)+'%'));
      }
      if(fifth){
        const clean=all.filter(r=>r.exact.asr);
        bar.append(box('small','误改正确稿 '+clean.filter(r=>!r.exact[who]).length+' / '+clean.length));
      }
      byId('summary').append(bar);
    }
    if(fifth) {
      const table=byId('field');
      table.replaceChildren();
      const series=[['field/all','原有录音'],['alternate/all','同文另读']];
      if(sixth) series.push(['splice/all','模拟句首重说'],['break/all','新模拟中断重说']);
      for(const [id,label] of series){
        for(const who of [a,b]){
          const data=field[id][who];
          const cell=box('div','','score');
          cell.append(box('span',label+' · '+names[who]),box('b',data.exact+' / '+data.n),
            box('small','字错率 '+data.cer.toFixed(3)+'% · 纠错后更好 '+data.better+' 句 · 更差 '+data.worse+' 句'));
          table.append(cell);
        }
      }
    }
    const results = all.filter(r=>mode==='any'||(mode==='miss'&&!r.exact[a])||
      (mode==='damage'&&r.exact.asr&&!r.exact[a])||(mode==='difference'&&r.exact[a]!==r.exact[b])||(mode==='both'&&!r.exact[a]&&!r.exact[b]));
    byId('count').textContent = '显示 '+results.length+' 条 · 上方分数按整个所选类别计算'+
      (suite.startsWith('layout')?' · 分数只计文字，请对照空行检查分段，分段得分见报告':'');
    const feed = byId('feed');
    feed.replaceChildren();
    if (!results.length) feed.append(box('p','这个筛选条件下没有样本。'));
    for (const r of results) {
      const article = box('article','');
      const head = box('div','','head');
      head.append(box('b','#'+String(+r.id+(current||fourth||fifth?0:1)).padStart(3,'0')),
        box('span',['voice5','extraVoice'].includes(suite)?r.group+' · 音色 '+r.voice:suite==='voice'?'合成语音 · 音色 '+r.group:r.group));
      article.append(head,box('small',['voice5','extraVoice','voice','voice4','audio','dictation','audit-dictation'].includes(suite)?'语音识别稿':'输入'),box('p',r.input,'source'),
        box('small','目标稿'),box('p',r.expected.join(' 或 ')));
      const pair = box('div','','pair');
      for (const key of [a,b]) {
        const ok = r.exact[key];
        const cell = box('section','',ok?'ok':'miss');
        const caption = box('div','','caption');
        caption.append(box('b',names[key]),box('span',ok?'匹配':'有差异'));
        cell.append(caption,box('p',r.output[key]));
        pair.append(cell);
      }
      article.append(pair);
      feed.append(article);
    }
  }
  groups();
  byId('suite').addEventListener('change',groups);
  for (const el of document.querySelectorAll('select')) el.addEventListener('change',paint);
  paint();
}

writeFileSync(target,`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>MORAI-Polish ${sixth?'0.6':fifth?'0.5':fourth?'0.4':current?'0.3':'0.2'} · 听写纠错逐条对照</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f7fa;color:#16283c;font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif}
main{max-width:1024px;margin:auto;padding:36px 25px 60px}header{margin-bottom:24px}
header b,.head b{color:#14685d;font-variant-numeric:tabular-nums}h1{margin:8px 0 2px;font-size:clamp(23px,4vw,30px);letter-spacing:.03em}
header p,#count,small,label,.head span{color:#51647a}p{margin:0 0 12px;overflow-wrap:anywhere;white-space:pre-wrap}
nav{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px}label,small,#count,.head{font-size:13px}
select{margin:5px 0 12px;width:100%;padding:9px;border:1px solid #c7d1db;border-radius:8px;background:white;font:inherit;font-size:14px;color:#1b3046}
#field{margin:12px 0}details{margin-bottom:18px}summary{cursor:pointer;color:#14685d}.pair,#summary,#field{display:grid;grid-template-columns:1fr 1fr;gap:16px}#summary{margin:8px 0 12px}
.score,article{background:white;border:1px solid #dfe7ed;border-radius:13px;padding:17px 21px}
.score,.caption,.head{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px}
.score b{font-size:23px;font-variant-numeric:tabular-nums}.track{width:100%;height:6px;background:#e9eff5;border-radius:3px}
.track div{background:#137b6a;height:100%;border-radius:3px}.score+div .track div{background:#4b69a4}
article{margin-bottom:14px}.head{justify-content:flex-start;gap:14px;border-bottom:1px solid #ecf0f2;margin-bottom:10px;padding-bottom:9px}
section{padding:12px 15px;border-radius:9px;min-width:0}.caption{font-size:13px;margin-bottom:5px}
section p{margin:0;color:#16283c}.ok{background:#edf8f4;color:#116c56}.miss{background:#fff4e9;color:#9d4b14}
@media(max-width:720px){main{padding:22px 14px}nav{grid-template-columns:repeat(2,minmax(0,1fr));gap:0 10px}
.pair,#field{grid-template-columns:1fr;gap:9px}.score,article{padding:13px}#summary{gap:10px}.score b{font-size:20px}}
</style><main><header><b>MORAI-Polish · ${sixth?'0.6':fifth?'0.5':fourth?'0.4':current?'0.3':'0.2'}</b><h1>听写纠错逐条对照</h1>
<p>每个模型处理相同的输入。按整句匹配计分，忽略空格和常见标点。措辞不同也可能失分。</p>
<p>${sixth?'80 条新口述，每条用两种合成音色另做测试。分数按整句匹配，忽略常规标点、大小写和空格。后两组真人录音的重说由程序拼接，不能当成自然口误。':fifth?'64 个口述场景，每句另有两种合成音色。切换下方模型可同步查看公开录音得分。整句匹配忽略常规标点、大小写和空格。':fourth?'同一批 72 句分别以原稿和两种合成音色的转写验收。可以切换模型，查看仅更新规则或权重的效果。':current?'100 道验收题和 8 篇长文在训练前固定，192 条合成口述和旧题参与选型。':'追加题在最后一次校准前固定，其余三组用于回归检查。'}${initial?'首测发现比较句误删后，增加了保护。选「0.4 首测」可查看修复前的结果。':''}${dictation?'36 句调试稿用于检查改口规则。':''}${audit?'另用 60 句和两种新音色验收。':''}页面不含个人录音或听写稿。</p></header>
<nav><label>样本组<select id="suite"></select></label><label>类别<select id="group"></select></label>
<label>模型 A<select id="left"></select></label><label>模型 B<select id="right"></select></label>
<label>查看范围<select id="mode"><option value="any">全部结果</option><option value="miss">A 有差异</option>
<option value="difference">仅一方匹配</option><option value="both">双方均有差异</option></select></label></nav>
${fifth?'<details><summary>查看普通话真实录音的整句命中和字错率</summary><div id="field"></div><small>上方两个模型同步切换。第二组为相同句子的其他录音，两组分开统计。更好、更差均以未经整理的识别稿为基准。</small></details>':''}
<div id="summary"></div><p id="count" aria-live="polite"></p><div id="feed"></div></main>
<script>(${buildViewer.toString()})(${JSON.stringify(rows).replaceAll('<','\\u003c')},${current},${fourth},${JSON.stringify(fourth?layout:null).replaceAll('<','\\u003c')},${fifth},${JSON.stringify(sixth?summary:fifth?{'field/all':summary['field/all'],'alternate/all':summary['alternate/all']}:null).replaceAll('<','\\u003c')},${sixth})</script></html>`,'utf8');
