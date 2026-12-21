"""Build the offline comparison and the short Chinese report from signed aggregates."""
import argparse
import hashlib
import json
from pathlib import Path

HERE=Path(__file__).resolve().parent
TEMPLATE=HERE.parent/'release19'/'comparison.html.in'
SCRIPT=HERE/'views19.mjs'
NEW={
    'primary':'SpeechIO 主集',
    'chatshow19':'SpeechIO 02 和 09',
    'livemix19':'SpeechIO 07 和 16',
    'lesson19':'SpeechIO 00 和 08',
    'product19':'SpeechIO 10 和 23',
    'casual19':'AliMeeting 近讲诊断',
}
OLD={
    'archive':'早期原录音与旧测试集',
    'history':'历史实录汇总（含早期样本）',
    'rooms':'AISHELL-4 会议回归',
    'desktop':'桌面实录回归',
    'development':'口语实录回归',
    'third':'日常语音回归',
}
TEXT={'errand19':'新题一 · 日常事务','radio19':'新题二 · 口述表达',
      'evening19':'旧题 · 日常场景','commute19':'旧题 · 通勤场景'}
CLOCK={'g':'新录音','f':'会议与近讲回归','e':'桌面实录回归','d':'口语实录回归'}
SYSTEMS={'Qwen':'Qwen 初稿','1.8':'MORAI 1.8','4B':'说吧 4B','auto':'MORAI 1.9'}
TEXT_SYSTEMS={'1.8':'1.8 保真','1.8-preview':'1.8 改口','4B':'说吧 4B',
              '1.9':'1.9 保真','1.9-preview':'1.9 改口'}
TURN_SYSTEMS={'Qwen':'Qwen 初稿','1.8':'1.8 保真','1.8-explicit':'1.8 改口','4B':'说吧 4B',
              'auto':'1.9 保真','explicit':'1.9 改口','readable':'1.9 顺稿'}


def read(p):
    return json.loads(p.read_bytes())


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def take(item,*keys):
    return {k:item[k]for k in keys if k in item}


def require(ok,description):
    if not ok:
        raise ValueError(description)


def measure(group,name,k,ear=True):
    p=group['panels'][k]
    m=p['metrics']
    require(all(m[n]['n']==m['Qwen']['n'] for n in (*SYSTEMS,'text')),'Unpaired audio '+name)
    listen=group.get('listening',{}).get('groups',{}).get(k) if ear else None
    gap=listen.get('gap',{}) if listen else {}
    ctl=listen.get('intact',{}) if listen else {}
    cluster=p.get('clustered',{})
    delta=cluster.get('values',{}).get('differences',{}).get('Qwen',{}).get('cer')
    audit=p['audit']
    meta=take(audit,'n','retry','trigger','triggerHanGap','hasHanGap','visible','visibleHanGap',
              'manualShown','manualShownHanGap','manualShownClean','accepted','acceptedRow','incompleteCheck')
    require(meta['n']==m['auto']['n'] and meta['manualShown']<=meta['visible'],'Audio counters')
    prev=group.get('predecessor',{}).get('panels',{}).get(k,{}).get('metrics',{}).get('auto')
    views=group.get('postHocViews',{}).get(k)
    if views:
        require(views['spans']==m['Qwen']['hanSpans'] and views['n']==meta['n'],'Full re-decodes')
    return dict(views=views,name=name,m=take(m,*SYSTEMS,'text'),audit=meta,capped=p.get('capped4B',p.get('capped')),
                gaps=take(gap,'all','strict','strictNonNumeric'),intact=take(ctl,'all','strict','strictNonNumeric'),
                groups=cluster.get('groups'),delta=delta,previous=prev,
                withoutCap=p.get('withoutCapped4B',{}).get('metrics',{}).get('4B'))


def summarize(voice,written,timing,checks):
    fresh,old=voice['independent'],voice['development']
    scopes={x.get('scope','full') for x in (voice,written,timing,checks)}
    require(len(scopes)==1 and scopes<={'full','core'},'Mixed evaluation runs')
    core='core'in scopes
    if core:
        require('archive'in old and all(k in written['panels'] for k in ('errand19','radio19'))
                and 'g' in timing['speech'],'Core comparison incomplete')
    audio={k:dict(measure(fresh,v,k),stage='primary' if k=='primary' else
                  ('diagnostic' if k=='casual19' else 'subset'))for k,v in NEW.items()}
    views=fresh.get('postHocViews',{})
    if views:
        selected=[views[k] for k in NEW if k not in ('primary','casual19')]
        combined={k:sum(t[k] for t in selected) for k in views['all']}
        require(combined['spans']==audio['primary']['m']['auto']['hanSpans'] and
                all(views['all'][k]==v+views['casual19'][k] for k,v in combined.items()),'View totals')
        audio['primary']['views']=combined
    oral={'casual19':dict(fresh['oral'],name=NEW['casual19'])}
    for k,v in OLD.items():
        if core and k not in old:continue
        key={'archive':'archive','history':'recorded'}.get(k,'primary')
        audio[k]=dict(measure(old[k],v,key,ear=k!='archive'),stage='regression')
        if 'oral' in old[k]:oral[k]=dict(old[k]['oral'],name=v)
    if 'rooms' in old:
        for name,title in (('chorus19','AISHELL-4 多人重叠回归'),('lapel19','AliMeeting 近讲回归')):
            audio[name]=dict(measure(old['rooms'],title,name),stage='regression')
    sources=fresh['sources']
    total=sum(row['n']for row in sources.values())
    seconds=sum(row['seconds']for row in sources.values())
    require(audio['primary']['m']['Qwen']['n']==sum(v['n'] for k,v in sources.items() if k!='casual19'),
            'Primary count')
    require(voice['trainingUsedForNewSpeech'] is False,'Invalid evaluation')
    require((written['heldOut'],written['extra'])==('errand19','radio19'),'Text panels')
    text={}
    for k,label in TEXT.items():
        if core and k not in written['panels']:continue
        panel=written['panels'][k]
        keep=take(panel['scores'],'all','gaps','unchanged','semantic','revision',
                  *('gap'+str(n) for n in range(2,9)))
        for section in ('all','unchanged','revision','gaps','semantic'):
            require(set(TEXT_SYSTEMS)<=keep[section].keys(),'Missing text results')
        text[k]=dict(name=label,s=keep,offers=panel['offers'],fresh=k in ('errand19','radio19'))
    speech={}
    for k,name in CLOCK.items():
        if core and k not in timing['speech']:continue
        cut={}
        for label,item in timing['speech'][k].items():
            require(item['sameDraft'] and item['sameTranscript'],'Timing inputs changed')
            cut[label]=dict(take(item,'n','summary','realTimeFactor','audioSeconds','capped','afterDraft'),
                            load=take(item['startup'],'editorMs','recognizerMs','firstTurnMs','firstDraftMs'))
        speech[k]=dict(name=name,s=cut)
    gates=checks['suites']
    return dict(
        audio=audio,oral=oral,text=text,speech=speech,clauses=written.get('clauses',{}),
        response=timing['response'],cold=timing['cold'],textTime=take(timing['text'],'text','revision'),
        systems=SYSTEMS,stages=TURN_SYSTEMS,writers=TEXT_SYSTEMS,
        meta=dict(viewSupport=views.get('all'),total=total,seconds=round(seconds,2),repeats=fresh['repeats'],sources=sources,
                  history=old.get('history',{}).get('evaluations'),core=core,crops=gates.get('crops'),
                  model=voice['model'],bytes=voice['bytes'],
                  lock=voice['lock'],runtime=voice['runtime'],bindings=voice['bindings'],
                  suite=checks['verification'],checks={k:gates[k]['n'] for k in ('statements','negative','protect')},
                  live=gates['requests'],roles=take(gates['roles'],'n','positive','exact','deferred','intactSequences','repairedSequences')))


def html(data):
    template=TEMPLATE.read_text('utf8')
    for mark in ('__RENDER__','__DATA__'):
        require(template.count(mark)==1,'Template slot '+mark)
    js=SCRIPT.read_text('utf8')
    require('</script' not in js.lower(),'Invalid JS')
    payload=json.dumps(data,ensure_ascii=False,allow_nan=False,separators=(',',':'))
    for c in ('<','>','&','\u2028','\u2029'):
        payload=payload.replace(c,'\\u%04x'%ord(c))
    return template.replace('__RENDER__',js).replace('__DATA__',payload)


def table(fields,rows):
    def fmt(line):
        return '| '+' | '.join(map(str,line))+' |'
    return '\n'.join([fmt(fields),fmt(['---']+['---:']*(len(fields)-1)),*(fmt(row) for row in rows)])


def frac(a,b):
    return f'{a}/{b}'if b else '无样本'


def pct(v):
    return f'{v:.3f}%'


def interval(audio):
    delta=audio.get('delta')
    if not delta or not delta.get('interval'):return ''
    lo,hi=delta['interval']
    note='区间覆盖零，尚不能确认整体字错率有差异。'if lo<=0<=hi else ''
    return f"相对 Qwen 初稿的字错率差是 {delta['delta']:+.4f} 个百分点，按组重采样的 95% 区间为 [{lo:+.4f}, {hi:+.4f}]。{note}"


def report(data):
    meta=data['meta']
    main=data['audio']['primary']
    old=data['audio']['archive']
    history=data['audio'].get('history')
    if history:
        rec=history['m']['auto']
        watched=history['audit']
    m=main['m']['auto']
    audit=main['audit']
    strict=main['gaps'].get('strictNonNumeric',{})
    blind=(f"盲听后有 {strict['n']} 处可明确定位、排除数字格式差异的缺口。"
           f"1.9 完整恢复 {strict['auto']} 处，1.8 恢复 {strict['1.8']} 处，说吧 4B 恢复 {strict['4B']} 处。"
           if strict.get('n') else '这轮盲听中没有满足严格口径的样本。')
    turn=data['oral']['casual19']
    stage=turn['systems']
    s=stage['explicit']
    g=data['speech']['g']['s']
    ready=g['1.9']['summary']
    clock=ready['final']
    cold=data['cold']
    off=cold['median']['off']
    on=cold['median']['during']
    coverage=meta.get('viewSupport')
    extra=g['1.9'].get('afterDraft')
    tags={**SYSTEMS,'text':'1.9 只读初稿'}
    h=meta['seconds']
    tones=meta['suite']
    lines=[
        '# MORAI-Polish 1.9 本机实测',
        '可打开同目录的 [离线对比页](comparison.html) 切换分组。运行与复现说明见 [README](README.md) 和 [REPRODUCE](REPRODUCE.md)。',
        '## 如何使用',
        '推荐 Qwen3-ASR 1.7B 配合 1.9 保真模式。日常听写先看初稿，复核完成后再复制。明确有口头改口时打开改口预览，遇到时间、姓名、否定、数量以及多人抢话时保留原声核对。顺稿需要逐句审阅。',
        f"模型参数文件合计 {meta['bytes']:,} 字节（{meta['bytes']/2**20:.2f} MiB），与本机 1.8 等大。共享的识别模型、Python 环境和桌面代码另计。",
        '## 本轮新实录',
        f"共 {meta['total']:,} 段，约 {int(h//3600)} 小时 {int(h%3600//60)} 分钟。主集为 SpeechIO 的 8 个分组，共 {m['n']:,} 段。另有 {stage['Qwen']['n']} 段 AliMeeting 近讲语音用于口语诊断，部分来自用过的会议，时间段独立。模型、评分规则与清单先行锁定，听辨与改口标注在查看模型输出前完成。",
        f"1.9 保真使 {m['better']} 条字错减少，{m['worse']} 条增加。初稿本来正确的 {m['clean']} 条中，改错了 {m['damage']} 条。"+interval(main),
        table(['系统','字错率','较初稿改善','退步','正确稿误改','连续漏字完整恢复'],
              ([label,pct(v['cer']),v['better'],v['worse'],frac(v['damage'],v['clean']),
                frac(v['hanRestored'],v['hanSpans'])]for k,label in tags.items()for v in [main['m'][k]])),
        '字错率按规范化参考字数加权。逐字评分也会扣掉合乎口语整理习惯的删改，不能用来替代语义评分。4B 是说吧 2.2.1 的本地文字后处理器，与各系统使用同一份 Qwen 初稿。1.8 和 1.9 可复听原声。'
        f"主集有 {main['capped']} 条 4B 触及长度保护，按回退结果计分。对照不涵盖商业应用完整体验。",
        '### 真实连续漏字',
        f"初稿中 {audit['hasHanGap']} 条包含参考对齐的连续汉字缺口。其中 {audit['triggerHanGap']} 条触发内部复核，{audit['manualShownHanGap']} 条显示手动回听标记。共显示 {audit['manualShown']} 条手动标记，{audit['manualShownClean']} 条出现在字面正确的稿件上。触发或标记命中一条录音不表示找准了缺口。自动恢复按缺口位置完整一致计数，分母按缺口数计算。",
        blind+' 每条候选最多取一处，混入初稿正确的对照。盲听和语义标注均由助手完成，未经过外部双人复核。',
        *(['### 两种整段复听能提供多少线索',
           f"主集与近讲组总共 {coverage['n']:,} 段，其中 {coverage['rows']} 段包含 {coverage['spans']} 处连续汉字缺口。"
           f"两种整段复听中，至少一次完整出现缺字的有 {coverage['atLeastOnce']} 处，两次都出现的有 {coverage['both']} 处。"
           f"同时使整句错误数下降的有 {coverage['fewerErrors']} 处。含正确信号且该段触发内部复核的有 {coverage['inTriggered']} 处。"
           "这是评分后用参考答案核对同一识别器的两次输出。两次识别并不独立，也没有统计局部复听。线上处理没有参考答案，不能把候选命中算作自动恢复。"] if coverage else []),
        '### 新近讲录音',
        '近讲组单独计分。与上方主集的录音条件和参考转写习惯不同。',
        table(['系统','字错率','改善','退步','正确稿误改','连续漏字完整恢复'],
              ([label,pct(v['cer']),v['better'],v['worse'],frac(v['damage'],v['clean']),
                frac(v['hanRestored'],v['hanSpans'])] for k,label in SYSTEMS.items()
               for v in [data['audio']['casual19']['m'][k]])),
        '### 真实口语改口',
        f"近讲诊断中明确可整理 {s['repairs']} 条，另有 {s['hold']} 条应保留、{s['ambiguous']} 条存在歧义。成功需要保留最终意思并删去作废内容。新增成功单独排除初稿已经处理好的情况。",
        table(['系统','成功','新增成功','丢失必要信息','应保留稿未改','歧义稿未改'],
              ([label,frac(u['resolved'],u['repairs']),u['newResolution'],u['lostRequired'],
                frac(u['holdUnchanged'],u['hold']),frac(u['ambiguousUnchanged'],u['ambiguous'])]
               for k,label in TURN_SYSTEMS.items()for u in [stage[k]])),
        '## 新纯文字题',
        '两套题均在锁定程序后独立撰写。缺字由人工构造，恢复只统计完整还原指定缺口。语义纠错看整句规范化一致。改口看最终意图，未采纳的提示不计入自动修复。']
    for k in ('errand19','radio19'):
        book=data['text'][k]
        q=book['s']
        a=book['offers']
        lines.extend([
            f"### {book['name']}（{q['all']['1.9']['n']} 题）",
            table(['系统','保留正确输入','完整补回','语义整句正确','改口成功','改口尝试有误'],
                  ([label,frac(b['unchanged'][key]['exact'],b['unchanged'][key]['n']),
                    frac(b['gaps'][key]['recovered'],b['gaps'][key]['intervals']),
                    frac(b['semantic'][key]['exact'],b['semantic'][key]['n']),
                    frac(b['revision'][key]['resolved'],b['revision'][key]['scored']),
                    b['revision'][key]['attemptedWrong']]for key,label in TEXT_SYSTEMS.items()for b in [q])),
            f"1.9 对未自动修改的稿件另给出 {a['offered']} 个需确认的候选。其中 {a['helpful']} 个可整句精确补全，{a['unsuitable']} 个不符合参考答案。"])
    if data.get('clauses'):
        lines.extend([
            '### 单独提供前文的效果',
            '这是一项事后诊断。按原有切分规则，从两套新题中取出前后可分的句子或分句。先只传入后半句，再把前半句原文作为只读上下文提供。两次都只评后半句，要求规范化后整句一致。只计算同题配对结果，不把它们再算成新样本。说吧的本地文字接口没有单独提供只读前文的参数。',
            table(['版本','类别','只给后句','附带前文','新增正确','原本正确变错'],
                  ([version,label,frac(c['solo'],c['n']),frac(c['context'],c['n']),c['gained'],c['lost']]
                   for version in ('1.8','1.9')
                   for k,label in (('semantic','语义纠错'),('gap','连续漏字'),('safe','正确输入'))
                   for c in [data['clauses'][version]['groups'][k]]))
        ])
    lines.extend([
        '## RTX 4080 的实际等待',
        f"按固定顺序逐条实测 {g['1.9']['n']} 段新录音。所有系统都重新读取并识别，热机数据排除启动。1.9 只读初稿的中位耗时为 {ready['first']['medianMs']:.0f} 毫秒。下表统计复核结束、结果可用的总耗时。",
        table(['组合','中位数（毫秒）','P95','最慢','实时系数'],
              ([label,round(j['final']['medianMs']),round(j['final']['p95Ms']),round(j['final']['maxMs']),
                f"{v['realTimeFactor']:.3f}"]for k,label in (('1.8','MORAI 1.8'),('4B','说吧 4B'),('1.9','MORAI 1.9'))
               for v in [g[k]]for j in [v['summary']])),
        *([f"从初稿出现到终稿返回，逐条计算的额外等待中位数为 {extra['medianMs']:.0f} 毫秒，P95 为 {extra['p95Ms']:.0f} 毫秒。"
           f"其中 {extra['overOneSecond']} 条超过一秒。该阶段占总计时的 {extra['share']:.1%}，包括复听、文字核验和结果返回。"] if extra else []),
        *([f"带复核标记的 {extra['review']['n']} 条终稿中位数 {extra['review']['medianMs']:.0f} 毫秒，"
           f"其余 {extra['ordinary']['n']} 条为 {extra['ordinary']['medianMs']:.0f} 毫秒。两组音频难度和长度不同。"]
           if extra and 'review' in extra and 'ordinary' in extra else []),
        f"首句另测。对同一段 {cold['ms']/1000:.2f} 秒的 WAV，每种条件均重启进程 {cold['rounds']} 次。"
        f"窗口就绪后，模拟录音时预加载，停止录音至初稿的中位耗时从 {off['draftMs']} 变为 {on['draftMs']} 毫秒，终稿从 {off['doneMs']} 变为 {on['doneMs']} 毫秒。"
        f"预加载条件下，启动至后台报告就绪另需 {on['openMs']} 毫秒。该测试没有启用麦克风。实际等待取决于说话长度与可用显存。",
        '### 新纯文字输入耗时',
        '两套题各取 120 条。连续漏字、完整对照、口头改口、保留题、语义纠错和对比题各占六分之一。改口题使用改口模式，其他题使用保真模式。4B 使用固定文字处理器。1.9 计入桌面请求与候选提示，1.8 调用原模型接口，4B 计入本机调用。均已预热，各次输出与相应内容测试核对。',
        table(['版本','中位数（毫秒）','P95','缺字题中位数','改口题中位数'],
              ([label,round(a[k]['medianMs'],1),round(a[k]['p95Ms'],1),
                round(a[k+'-gap']['medianMs'],1),round(a[k+'-revision']['medianMs'],1)]
               for name,k,label in (('1.8','on','1.8'),('4B','on','说吧 4B'),('1.9','off','1.9 关闭复用'),('1.9','on','1.9 默认'))
               for a in [data['response'][name]])),
        '复用仅限同一次文字请求、同一个计算后端及完全一致的输入张量。每条请求交替测量开关状态，同时核对文本与提示标记。',
        '## 旧录音复测',
        f"沿用早期可读取的原录音与历史测试集共 {old['m']['auto']['n']} 条。早期另有一段约 141.984 秒的咖啡馆私有录音已失效，未补造或计入。以下属于开发回归，不能作为独立泛化结果。",
        table(['系统','字错率','改善','退步','正确稿误改','连续漏字完整恢复'],
              ([label,pct(v['cer']),v['better'],v['worse'],frac(v['damage'],v['clean']),
                frac(v['hanRestored'],v['hanSpans'])] for k,label in SYSTEMS.items() for v in [old['m'][k]])),
        *(['### 会议与近讲回归',
           '本组用于开发期间排查问题。近讲、多人重叠和其他会议的参考转写不同，分别列出，不合并成一个总分。4B 按文字整理后的结果评分。',
           table(['组别','段数','Qwen 字错率','1.8 字错率','4B 字错率','1.9 字错率','1.9 改善','1.9 退步','1.9 连续漏字补回'],
                 ([entry['name'],u['n'],*[pct(entry['m'][v]['cer']) for v in SYSTEMS],
                   u['better'],u['worse'],frac(u['hanRestored'],u['hanSpans'])]
                  for key in ('rooms','chorus19','lapel19') for entry in [data['audio'][key]]
                  for u in [entry['m']['auto']]))] if 'rooms' in data['audio'] else []),
        *(['### 更多历史实录',
        f"历史实录合计 {rec['n']:,} 条，包含上表的早期样本和部分重合录音，排除了合成语音。连续缺口 {rec['hanSpans']:,} 处，分布在 {watched['hasHanGap']:,} 条录音中。1.9 在其中 {watched['triggerHanGap']} 条触发复核，{watched['manualShownHanGap']} 条显示回听标记。触发或显示标记仅表示同一条录音上存在复核信号。",
        table(['系统','字错率','改善','退步','正确稿误改','连续漏字完整恢复'],
              ([label,pct(v['cer']),v['better'],v['worse'],frac(v['damage'],v['clean']),
                frac(v['hanRestored'],v['hanSpans'])] for k,label in SYSTEMS.items() for v in [history['m'][k]]))] if history else [
        '本次按一小时交付要求缩短历史回归。未重跑所有历史批次，不计入未完成的压力测试。新录音、两套新文字题和旧录音组均按完整清单计分。',
        '### 回归检查']),
        f"桌面自检 {tones['portable']} 项。另做了 {meta['checks']['negative']:,} 条反例、{meta['checks']['statements']:,} 条表达保护样本，以及 {meta['live']['n']} 条实际识别和重放一致性检查。各组可重叠，未相加为独立录音数。",
        f"另用 {meta['roles']['n']} 条构造题检查双角色和连续改口。需要整理的 {meta['roles']['positive']} 条里，{meta['roles']['exact']} 条逐字命中，{meta['roles']['deferred']} 条涉及收货信息而保留原稿。"
        f"在先后顺序对照中，{meta['roles']['intactSequences']} 条保留原话，{meta['roles']['repairedSequences']} 条仅去掉已撤回的一步。两种结果都完整保留了后续两步。此组未用于和 4B 比分。",
        '## 复核边界',
        '真实语音中，参考转写可能包含多人对话、口头重复或书写规范差异。未得到足够声学支持的内容保留初稿。大段无声、同音关键信息、跨说话人改口以及纯文字缺失的未知事实仍需人工核对。本轮不足以认定已全面达到商业版体验。',
        '音频来自 [SpeechIO](https://github.com/SpeechColab/Leaderboard/blob/master/README.md)、[AliMeeting](https://www.openslr.org/119/)、[AISHELL-4](https://www.openslr.org/111/) 等公开评测语料及本机可用的旧素材。交付文件不附录音或逐条转写。',
        f"评测锁定摘要为 `{meta['lock']}`。详见 evaluation 目录中的汇总与校验文件。"
    ])
    if meta.get('crops'):
        view=meta['crops']
        lines.extend(['## 局部复听的对照',f"另选 {view['n']} 条容易触发多次复听的开发录音，提速前后逐条对比。"
                      f"文字、操作类型和提示区间一致。{view['fewer']} 条记录的复听窗口数减少。"
                      f"去掉各自首条加载后，中位耗时为 {view['before']['warmMedianMs']:.0f} 毫秒和 {view['after']['warmMedianMs']:.0f} 毫秒。这批样本偏慢，不计入随机延迟对比。"])
    return '\n\n'.join(lines)+'\n'


def build(home,verify=False):
    folder=home/'evaluation'
    parts=[read(folder/(name+'.json')) for name in ('voice','written','timing','checks')]
    deployment=read(folder/'deployment.json')
    lock=digest(folder/'lock.json')
    for item in parts:
        require(item['lock']==lock and item['model']==deployment['model'] and item['bytes']==deployment['bytes']
                and item['runtime']==deployment['files'],'Results do not match build')
    data=summarize(*parts)
    for name,content in (('comparison.html',html(data)),('report.md',report(data))):
        dest=home/name
        payload=content.encode('utf8')
        if dest.exists() or verify:
            require(dest.read_bytes()==payload,'Different output '+name)
        else:
            dest.write_bytes(payload)
        print(name,len(payload),digest(dest))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('home',type=Path)
    parser.add_argument('--verify',action='store_true')
    args=parser.parse_args()
    build(args.home,args.verify)
