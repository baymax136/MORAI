(() => {
  "use strict";
  const $ = selector => document.querySelector(selector);
  const data = JSON.parse($("#payload").textContent);
  const panel = $("#panel");
  function appendPanel(...nodes) {
    panel.append(...nodes.filter(node=>node!=null));
  }
  const tabs = $("#tabs");
  const meta = data.meta;
  const entries = Object.entries;
  const fmt = (n, places = 0) => Number.isFinite(n)
    ? n.toLocaleString("zh-CN", {minimumFractionDigits: places, maximumFractionDigits: places}) : "—";
  const pct = (v, p = 3) => fmt(v,p) + "%";
  const ratio = (n, total) => total && n != null ? fmt(n) + " / " + fmt(total) : "—";
  const ms = value => fmt(value) + " ms";
  const chosen = {audio:"primary", oral:"casual19", text:"errand19", speech:"g"};
  const bright = key => ["auto","explicit","1.9","1.9-preview"].includes(key);

  function el(tag, style, ...kids) {
    const x=document.createElement(tag);
    if (style) x.className=style;
    for(const kid of kids) if(kid != null) x.append(kid);
    return x;
  }
  const box=(style,...nodes)=>el("div",style,...nodes);
  const note=content=>el("p","small",content);
  const hint=content=>el("p","hint",content);
  const tile=(title,...nodes)=>el("section","card",el("h3",null,title),...nodes);
  const detail=(title,...nodes)=>el("details","detail",el("summary",null,title),...nodes);

  function heading(title, description, optionKey) {
    const children = [box("",el("h2",null,title),el("p","lead",description))];
    if (optionKey) {
      const selector=el("select");
      selector.id="choose-"+optionKey;
      for(const [key,group] of entries(data[optionKey])) {
        const item=el("option",null,group.name);
        item.value=key;
        item.selected=key===chosen[optionKey];
        selector.append(item);
      }
      selector.onchange=()=>{
        chosen[optionKey]=selector.value;
        redraw();
        $("#"+selector.id).focus({preventScroll:true});
      };
      children.push(el("label","picker","切换样本",selector));
    }
    return box("heading",...children);
  }
  function stats(...items) {
    return box("band",...items.map(([title,amount,desc])=>
      box("stat",el("small",null,title),box("num",amount),el("small",null,desc))));
  }
  function table(labels,rows) {
    const head=el("tr");
    for(const label of labels) {
      const cell=el("th",null,label);
      cell.scope="col";
      head.append(cell);
    }
    const body=el("tbody");
    for(const [key,...cells] of rows) {
      const row=el("tr",bright(key)?"own":"");
      cells.forEach((cell,i)=>{
        const td=el(i?"td":"th",null,cell ?? "—");
        if (!i) td.scope="row";
        row.append(td);
      });
      body.append(row);
    }
    const out=box("scroll",el("table","",el("thead","",head),body));
    out.setAttribute("role","region");
    out.setAttribute("aria-label",labels.slice(1).join("、")+"对比");
    out.tabIndex=0;
    return out;
  }
  function graph(rows,display,limit) {
    const high=limit || Math.max(...rows.map(t=>t[2]),0.00001);
    return box("rail",...rows.map(([key,name,val])=>{
      const fill=el("span");
      fill.style.setProperty("--w",Math.max(0,Math.min(100,100*val/high))+"%");
      fill.style.setProperty("--bar",bright(key)?"var(--teal)":key==="4B"?"var(--ink2)":"var(--gray)");
      return box(bright(key)?"row own":"row",el("span",null,name),box("track",fill),el("b",null,display(val)));
    }));
  }
  function terms(items) {
    const dl=el("dl","terms");
    for(const [a,b] of items) dl.append(el("dt",null,a),el("dd",null,b));
    return dl;
  }
  function sourceInfo(a) {
    const extra="每条以同一份 Qwen 初稿为起点。";
    if (chosen.audio==="history") return "历史实录合并统计，包含早期样本，排除合成语音。部分录音来自相同场次或重合时段。";
    if (a.stage==="regression") return "开发回归，样本曾用于定位问题。"+extra;
    if (a.stage==="diagnostic") return "近讲诊断，取自曾使用的会议中未使用的时段。"+extra;
    if (a.stage==="subset") return "新主集的分组，包含两个不同来源的测试子集。"+extra;
    return "模型锁定后评估的独立主集，含 8 个 SpeechIO 测试分组。"+extra;
  }
  function audio() {
    const a=data.audio[chosen.audio], m=a.m, u=m.auto;
    const rows=entries(data.systems);
    const qty="共 "+fmt(u.n)+" 段";
    const reg=a.previous;
    const cap=(a.capped!=null)?"4B 触及长度限制并回退 "+fmt(a.capped)+" 条。":"";
    const range=a.delta?.interval;
    appendPanel(
      heading(a.name+" · "+qty,sourceInfo(a),"audio"),
      stats(["1.9 字错率",pct(u.cer),fmt(u.characters)+" 个规范化参考字符"],
            ["原本正确的稿件被改错",ratio(u.damage,u.clean),"各系统使用相同分母"],
            ["1.9 改善 / 退步",fmt(u.better)+" / "+fmt(u.worse),"逐条与识别初稿比较"]),
      box("grid",
        tile("字错率越低，越接近逐字参考",
          graph(rows.map(([k,n])=>[k,n,m[k].cer]),v=>pct(v)),
          note("按全部参考字数加权。顺稿时主动删除的口头表达也会计为差异。")),
        tile("正确初稿误改条数", graph(rows.map(([k,n])=>[k,n,m[k].damage]),v=>fmt(v)+" 条"),
          note("初稿完全正确、处理后出现字符错误才计入误改。整体退步另列在下表。"))),
      tile("同一批语音的处理结果",
        table(["版本","字错率","去嗯呃后","整句正确","改善","退步","误改正确稿","连续漏字补回"],
          [...rows,["text","1.9 纯文字"]].map(([k,n])=>{
            const v=m[k];
            return [k,n,pct(v.cer),pct(v.noFillerCer),ratio(v.exact,v.n),fmt(v.better),fmt(v.worse),
                    ratio(v.damage,v.clean),ratio(v.hanRestored,v.hanSpans)];
          })),
        note("1.9 纯文字只能使用识别初稿。说吧 4B 为本地文字后处理器。1.8 和 1.9 保真链路可复听原声。"+cap),
        a.withoutCap && a.capped?note("去掉触及长度限制的样本后，4B 在其余 "+fmt(a.withoutCap.n)+" 条上的字错率为 "+pct(a.withoutCap.cer)+"。"):null),
      detail("误差构成与统计边界",
        table(["版本","替换","多字","漏字","总计"],rows.map(([k,n])=>[k,n,...["substitutions","insertions","deleted","edits"].map(code=>fmt(m[k][code]))])),
        range?note("1.9 减去 Qwen 初稿的字错率差为 "+fmt(a.delta.delta,4)+" 个百分点。按 "+fmt(a.groups)+" 组重采样的 95% 区间为 ["+fmt(range[0],4)+", "+fmt(range[1],4)+"]。"+(range[0]<=0 && range[1]>=0?"区间包含零，尚不能确认整体改善。":"")):null,
        reg?note("同组上一轮 1.9 候选的字错率为 "+pct(reg.cer)+"，退步 "+fmt(reg.worse)+" 条，误改正确稿 "+fmt(reg.damage)+" 条。"):null,
        chosen.audio==="archive"?note("早期约 141.984 秒的咖啡馆原声已不可用，未计入分母。"):null,
        note("各组覆盖的说话人、录音长度与噪声条件不同。主集和子集、历史回归不能相加。")));
  }

  function gaps() {
    const a=data.audio[chosen.audio], u=a.m.auto, b=a.audit;
    const g=a.gaps.strictNonNumeric, ok=a.intact.strictNonNumeric;
    const rows=entries(data.systems);
    appendPanel(
      heading(a.name+" · 连续漏字","按参考文本对齐，连续漏掉至少两个汉字算一处。"+sourceInfo(a),"audio"),
      stats(["1.9 完整恢复",ratio(u.hanRestored,u.hanSpans),"分母为所有连续汉字缺口"],
            ["含缺口且触发内部检查",ratio(b.triggerHanGap,b.hasHanGap),"分母为含缺口的录音"],
            ["需要手动回听",ratio(b.manualShown,u.n),"其中字面正确 "+fmt(b.manualShownClean)+" 条"]),
      hint("同一段录音可能有多处漏字。在这段录音上触发复核或显示标记，并不能证明已经定位到漏字。候选词与手动确认均不计为自动恢复。"),
      tile("自动恢复的范围",
        table(["版本","汉字缺口","所有连续缺口","至少四字的缺口","新增多字的录音"],rows.map(([k,n])=>{
          const m=a.m[k];
          return [k,n,ratio(m.hanRestored,m.hanSpans),ratio(m.restored,m.spans),
            ratio(m.longRestored,m.longSpans),fmt(m.falseInsertionRows)];
        })),
        note("自动恢复以最终输出与参考位置整段相符为准。所有连续缺口包含数字与英文，书写差异也可能计入。新增多字指对齐后至少一个位置比识别初稿多插入了字符。")),
      a.views ? tile("评分后核对两种整段复听",
        table(["缺口数","至少一次完整出现","两次都出现","出现且整句错误减少"],
          [["support",fmt(a.views.spans),fmt(a.views.atLeastOnce),fmt(a.views.both),fmt(a.views.fewerErrors)]]),
        note("在两次整段识别里查找参考文本中的缺字，未计局部复听。两个候选来自同一识别器，实际使用中没有参考答案可供选择。")) : null,
      tile("复核标志按录音计",
        table(["处理阶段","标记总数","含缺口的录音中命中","其余标记"],
          [["trigger","内部检查"],["visible","可见时间标记"],["manualShown","手动回听"]].map(([k,n])=>
            [k,n,fmt(b[k]),ratio(b[k+"HanGap"],b.hasHanGap),fmt(b[k]-b[k+"HanGap"])])),
        note("复核也会提示重叠语音、语义歧义等风险，因此其余标记不一定都是错误警报。")));
    if (g && ok) {
      appendPanel(tile("盲听复核",
        table(["版本","严格可听缺口补回","正确对照保留"],rows.map(([k,n])=>[k,n,ratio(g[k],g.n),ratio(ok[k],ok.n)])),
        note("先混入正确稿，再随机播放。每段候选最多抽取一处。严格口径要求能听辨和定位，并排除数字格式差异。此次由助手独立听辨。"),
        note("共抽听疑似缺口 "+fmt(a.gaps.all?.n)+" 处、完整对照 "+fmt(a.intact.all?.n)+" 处。严格口径保留了 "+fmt(g.n)+" 处缺口和 "+fmt(ok.n)+" 处对照。")));
    } else appendPanel(hint("该分组没有可用的成对盲听统计，仅展示逐字参考对齐结果。"));
  }

  function oral() {
    const a=data.oral[chosen.oral], m=a.systems, u=m.explicit;
    const rows=entries(data.stages);
    appendPanel(
      heading(a.name+" · 口语改口","先确定必要信息和已经作废的内容，再核对最终意思。"+(chosen.oral==="casual19"?"本轮诊断录音与 SpeechIO 主集分开统计。":"此处为开发回归。"),"oral"),
      stats(["1.9 改口模式成功",ratio(u.resolved,u.repairs),"初稿已正确解决 "+fmt(m.Qwen.resolved)+" 条"],
            ["新增成功",fmt(u.newResolution)+" 条","排除初稿已正确的录音"],
            ["改后丢失必要信息",fmt(u.lostRequired)+" 条","仅统计初稿中已有的必要信息"]),
      tile("明确改口的最终结果",
        table(["版本","保留必要信息","成功","新增成功","由对变错","丢失必要信息"],rows.map(([k,n])=>{
          const v=m[k];
          return [k,n,ratio(v.required,v.repairs),ratio(v.resolved,v.repairs),fmt(v.newResolution),fmt(v.lostResolution),fmt(v.lostRequired)];
        })), note("成功需同时保留最终意思、去掉作废内容。改口不明和原本应保留的录音另计。")),
      tile("没有明确改口时",
        table(["版本","应保留且未改","有歧义且未改","全部改动"],rows.map(([k,n])=>{
          const v=m[k];
          return [k,n,ratio(v.holdUnchanged,v.hold),ratio(v.ambiguousUnchanged,v.ambiguous),ratio(v.changed,v.n)];
        })), note("未改按规范化字符一致计算。改动也可能包含正确纠错，不能全部算成损伤。")),
      hint("1.9 默认保真。确有改口时再切换到改口预览，顺稿允许整理更多停顿和重复。语义标签由助手独立判定，小样本结果仅供诊断。"));
  }

  function text() {
    const a=data.text[chosen.text], s=a.s, h=a.offers;
    const rows=entries(data.writers);
    const auto=s.gaps["1.9"], revise=s.revision["1.9-preview"], clean=s.unchanged["1.9"];
    const lengths=Array.from({length:7},(_,i)=>i+2).filter(n=>s["gap"+n]?.["1.9"]?.intervals);
    appendPanel(
      heading(a.name+" · "+fmt(h.n)+" 题",(a.fresh?"程序锁定后编写，未用于调参。":"曾用于调试的回归样本。")+"缺口由人工构造，所有系统只接收同一份文字。","text"),
      stats(["1.9 保真自动补回",ratio(auto.recovered,auto.intervals),"指定缺口内每个字都恢复"],
            ["1.9 保真保留正确输入",ratio(clean.exact,clean.n),"忽略规范化差异"],
            ["1.9 改口模式成功",ratio(revise.resolved,revise.scored),"须保留必要信息并去掉旧说法"]),
      tile("纯文字处理结果",
        table(["版本","正确稿保留","连续漏字补回","语义纠错整句正确","改口成功","改口尝试有误"],rows.map(([k,n])=>{
          const c=s.unchanged[k], g=s.gaps[k], e=s.semantic[k], r=s.revision[k];
          return [k,n,ratio(c.exact,c.n),ratio(g.recovered,g.intervals),ratio(e.exact,e.n),ratio(r.resolved,r.scored),fmt(r.attemptedWrong)];
        })),
        note("语义纠错包括跨句词义与同音表达。整句正确要求规范化后与参考一致。改口允许不同表述，只评必要信息与作废片段。")),
      tile("按连续缺字长度查看",
        table(["版本",...lengths.map(n=>n+" 字")],rows.map(([k,n])=>[k,n,...lengths.map(d=>{
          const v=s["gap"+d][k];
          return ratio(v.recovered,v.intervals);
        })])),
        note("语言上合理的补法可能不唯一，缺少前文或原声支持时应保留原稿。")),
      data.clauses?.["1.9"] ? tile("只读前文对后句的帮助 · 两套新题合计",
        table(["版本","类别","只给后句","附带前文","新增正确","正确变错"],
          ["1.8","1.9"].flatMap(k=>[["semantic","语义纠错"],["gap","连续漏字"],["safe","正确输入"]].map(([key,n])=>{
            const y=data.clauses[k].groups[key];
            return [k,k,n,ratio(y.solo,y.n),ratio(y.context,y.n),fmt(y.gained),fmt(y.lost)];
          }))),
        note("事后按相同规则切分原题，只评后半句，需规范化后整句正确。切换上方题组时此表固定。说吧本机接口不接受独立的只读前文。")) : null,
      hint("1.9 另给出 "+fmt(h.offered)+" 个需要确认的文字候选。若逐条采用，"+fmt(h.helpful)+" 个能整句准确恢复，"+fmt(h.unsuitable)+" 个不符合参考。候选只产生在未自动修改的输入上。"));
  }
  function speed() {
    const a=data.speech[chosen.speech], m=a.s, v=m["1.9"], f=v.summary.first, g=v.summary.final;
    const rows=[["1.8","MORAI 1.8"],["4B","说吧 4B"],["1.9","MORAI 1.9"]];
    const cold=data.cold, t=data.textTime;
    appendPanel(
      heading(a.name+" · "+fmt(v.n)+" 段","同一台 RTX 4080，按相同顺序逐条重新识别。计时从读取音频至完成复核，单独列出启动耗时。","speech"),
      stats(["1.9 只读初稿中位数",ms(f.medianMs),"P95 为 "+ms(f.p95Ms)],
            ["1.9 终稿中位数",ms(g.medianMs),"可以复制的最终结果"],
            ["1.9 终稿 P95",ms(g.p95Ms),"最慢一条 "+ms(g.maxMs)]),
      box("grid",
        tile("热机终稿中位数",graph(rows.map(([k,n])=>[k,n,m[k].summary.final.medianMs]),ms),
             note("同一批音频合计 "+fmt(v.audioSeconds,1)+" 秒，越短越好。")),
        tile("热机终稿 P95",graph(rows.map(([k,n])=>[k,n,m[k].summary.final.p95Ms]),ms),
             note("约 95% 的请求在这个时间内完成。两图按各自最高值绘制。"))),
      tile("从读入音频到终稿",
        table(["组合","中位数","平均值","P95","最慢","实时系数"],rows.map(([k,n])=>{
          const q=m[k],y=q.summary.final;
          return [k,n,ms(y.medianMs),ms(y.meanMs),ms(y.p95Ms),ms(y.maxMs),fmt(q.realTimeFactor,3)];
        })), note("实时系数为全部处理耗时除以音频总时长。识别初稿与内容评测逐条核对，计时不复用转写缓存。")),
      v.afterDraft ? tile("1.9 从初稿到终稿",
        note("逐条计算后，中位数再等 "+ms(v.afterDraft.medianMs)+"，P95 再等 "+ms(v.afterDraft.p95Ms)+"。超过一秒的有 "+fmt(v.afterDraft.overOneSecond)+" 条。复听、文字核验和返回结果占总耗时的 "+pct(100*v.afterDraft.share,1)+"。"),
        table(["终稿分组","条数","全程中位数","全程 P95"],
          [["review","带复核标记"],["ordinary","其余录音"]].filter(([k])=>v.afterDraft[k]).map(([k,n])=>{
            const y=v.afterDraft[k];return [k,n,fmt(y.n),ms(y.medianMs),ms(y.p95Ms)];
          })),
        note("两组录音的时长和难度不同。表中从读入音频开始计时。")) : null,
      tile("1.9 首句等待 · 独立冷启动实验",
        table(["录音开始后的策略","启动到就绪","重叠时长","结束到初稿","结束到终稿"],
          [["off","关闭预加载"],["instant","立即提交"],["during","边录边加载"]].map(([k,n])=>{
            const q=cold.median[k];return [k,n,ms(q.openMs),ms(q.overlapMs),ms(q.draftMs),ms(q.doneMs)];
          })),
        note("同一段 "+fmt(cold.ms/1000,2)+" 秒 WAV。每种策略重启后台 "+fmt(cold.rounds)+" 次，取中位数。按原时长模拟录音，未接触麦克风。每次初稿、终稿和标记一致。该实验固定样本，独立于上方录音选择。")),
      tile("新纯文字输入 · 独立计时",
        table(["组合","中位数","P95","缺字题中位数","改口题中位数"],[
          ["1.8","on","1.8"],["4B","on","说吧 4B"],["1.9","off","1.9 关闭复用"],["1.9","on","1.9 默认"]
        ].map(([version,option,name])=>{
          const x=data.response[version],y=x[option];
          return [option==="off"?"prior":version,name,ms(y.medianMs),ms(y.p95Ms),ms(x[option+"-gap"].medianMs),ms(x[option+"-revision"].medianMs)];
        })),
        note("两套新题各 120 条，六类等量。改口题单独切换模式。4B 使用固定处理器。1.9 包含预览窗口的后台请求和候选检查，1.8 使用原模型接口。"),
        note("复用只在同一条文字请求内生效。交替开关并逐条核对文字和标记。该实验与上方录音选择无关。")),
      detail("各系统加载与文字处理",
        table(["组合","整理器启动","识别器启动","首条处理"],rows.map(([k,n])=>{
          const q=m[k].load;return [k,n,ms(q.editorMs),ms(q.recognizerMs),ms(q.firstTurnMs)];
        })), note("各阶段分别计时，测试入口不同，不能直接相加推算桌面启动速度。"),
        t.text ? table(["1.9 文字步骤","条数","中位数","P95"],
          [["text","保真处理"],["revision","追加改口步骤"]].filter(([k])=>t[k]).map(([k,n])=>
            [k,n,fmt(t[k].timed),ms(t[k].medianMs),ms(t[k].p95Ms)])) : null,
        note("文字耗时采用固定样本，和上方录音选择无关。")));
  }
  function proof() {
    const h=meta.seconds;
    const hashed=[
      ["权重",meta.model],["评测版本",meta.runtime],["评测清单",meta.lock],["盲听标注",meta.bindings]];
    appendPanel(
      heading("测试口径与核验","1.9 默认启用保真模式。真实语音、人工缺字与口语意图各有不同的判断标准。"),
      stats(["本轮新实录",fmt(meta.total)+" 段",Math.floor(h/3600)+" 小时 "+Math.floor(h%3600/60)+" 分钟"],
            ["整理模型体积",fmt(meta.bytes/1048576,2)+" MiB","与本机 1.8 相同"],
            ["桌面自检",fmt(meta.suite.portable)+" 项","另有 "+fmt(meta.live.n)+" 条原声重放核对"]),
      tile("本轮录音清单",
        table(["测试分组","录音段数","音频时长（分）"],entries(data.audio).filter(([,v])=>["subset","diagnostic"].includes(v.stage))
          .map(([k,v])=>[k,v.name,fmt(meta.sources[k].n),fmt(meta.sources[k].seconds/60,2)])),
        note("前四项属于 SpeechIO 主集。最后一项来自 AliMeeting，用于改口诊断。旧语音另行回归，部分测试会重复使用相同的音频，不能简单相加。")),
      tile("怎样读这些结果",terms([
        ["公平比较","全部组合起于同一份 Qwen3-ASR 1.7B 初稿。说吧是本机 2.2.1 的 4B 文字处理器。1.8 和 1.9 可访问原声，另有纯文字对比。"],
        ["独立性","程序、模型、音频样本与规则先锁定。盲听与意图标注在查看各系统结果之前完成。没有把新录音用来训练。"],
        ["盲听与分组","每条录音最多抽一处，混入正确初稿作对照。助手独立标注，未经过外部人工复核。按说话人字段或会议分组重采样 "+fmt(meta.repeats)+" 次。"],
        ["正确稿保留","逐字参考忽略规范化差异，顺稿可能因此被扣分。需要结合改口意图和应保留样本一起看。空分母显示为长横线。"],
        ["体积","模型参数文件共 "+fmt(meta.bytes)+" 字节。共享的 Qwen 语音模型、可执行文件和 Python 依赖另计。"],
        ["开发回归","另用 "+fmt(meta.checks.negative)+" 条易错反例、"+fmt(meta.checks.statements)+" 条表达保护样本、"+fmt(meta.checks.protect)+" 条保护规则用例复查。各组可能重叠。"],
        ["角色与顺序","另有 "+fmt(meta.roles.n)+" 条专项构造题。应整理的 "+fmt(meta.roles.positive)+" 条中，"+fmt(meta.roles.exact)+" 条逐字命中，"+fmt(meta.roles.deferred)+" 条涉及收货而保留原话。未与 4B 比分。"],
        ["限制",(meta.core?"本轮重测早期可用录音，未重跑全部历史批次。":"")+"咖啡馆旧录音中一段约 141.984 秒的素材已失效。纯文字无法可靠恢复没有线索的事实。严重重叠语音和多人改口仍需人工核对。"]
      ])),
      detail("版本校验值",terms(hashed.map(([name,v])=>[name,el("span","sha",v)])),
             note("以上为 SHA-256 摘要。源清单、统计与构建校验文件随包保存，页面不包含录音和逐条转写。")));
  }

  const pages=[["实录对比",audio],["连续漏字",gaps],["口语改口",oral],
               ["纯文字",text],["响应速度",speed],["口径与核验",proof]];
  let current=0;
  function redraw() {
    panel.replaceChildren();
    for(const [idx,button] of Array.from(tabs.children).entries()) {
      button.tabIndex=idx===current?0:-1;
      button.setAttribute("aria-selected",String(idx===current));
    }
    panel.setAttribute("aria-labelledby","page-"+current);
    pages[current][1]();
    $("#announcer").textContent=pages[current][0]+"，"+panel.querySelector("h2").textContent;
  }
  for(const [i,[label]] of pages.entries()) {
    const button=el("button",null,label);
    button.type="button";
    button.setAttribute("role","tab");
    button.setAttribute("aria-controls","panel");
    button.id="page-"+i;
    button.onclick=()=>{current=i;redraw();};
    button.onkeydown=event=>{
      const target={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:pages.length-1}[event.key];
      if (target===undefined) return;
      event.preventDefault();
      current=(target+pages.length)%pages.length;
      redraw();
      tabs.children[current].focus();
    };
    tabs.append(button);
  }
  $("#print").onclick=()=>window.print();
  redraw();
})();

