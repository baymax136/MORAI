"""Bind a broken compound only after an unambiguous ordinal choice.

Both members of an explicit two-item list must independently explain the
same damaged characters. Keep normal short names, comparisons and lists
without an explicit selection verbatim. No free generation, speaker guesses
or rewriting of history.
"""
import re
import refer19 as near

SEP=r'[，,。；;！!\n ]{1,4}'
TERM=r'[一-鿿]{6,18}'
PAIR=(r'(?:(?:候选(?:项|方案)?|备选(?:项|方案)?|可选(?:项|方案)?|两个选项|两个候选|两种选择)(?:有|是|为|分别是|包括|如下)?[：: ]?'
      r'('+TERM+r')(?:(?:和|与|以及|还有|或|、)|'+SEP+r'(?:和|以及|还有))('+TERM+r')|'
      r'(?:(?:候选|备选)(?:项)?(?:有|是|为)?[：: ]?)?(?:第一个|第一项|一个)是('+TERM+r')'+SEP+
      r'(?:第二个|第二项|另一个|另一个选项)是('+TERM+r'))')
LIST=re.compile(PAIR+r'(?=[，。；,;！!?\n ]|$)')
ORDINAL=r'(前者|后者|第一[个项套种款台]|第二[个项套种款台]|前面(?:那个|那项)|后面(?:那个|那项))'
INTRO=(r'(?:我|我们|咱们)?(?:先|就|这次|现在)?(?:选定|选择|选|说的是|指的是|看看|看|想看|打算用|想了解|决定看|决定用|要看|说|查|查一下|了解|用)'
       r'(?:了|的是)?')
SOURCE=re.compile(r'(?:^|[。；;！？!?\n])(?:现在|这里|有)?'+PAIR+SEP+INTRO+ORDINAL+
                  r'(?:吧|好了|就好)?'+SEP+r'([一-鿿]{5,40}[。！？!? ]{0,2})$')
ASK=re.compile(r'(?:可以|麻烦|麻烦你|能不能|能|请|我想|想|能否)?(?:再|帮忙|帮我|再帮我|给我)?'
               r'(?:查找|查看|查|找|了解|介绍|看|说|讲|说说|看看|讲讲|问|解释|列出|介绍介绍|展示|打开|搜索)(?:一下|下|一遍|一下这个)?')
TAIL=re.compile(r'(?:的)?(?:介绍|资料|使用说明|说明|操作说明|相关资料|负责人|介绍文档|文档|功能|配置|入口|情况|规格|原理|特点|流程|进度|用法|信息|设计|维护流程|使用方法|使用流程|目录|演示|网址|地址|位置|开放时间|使用时间|最新进度|申请流程|详细资料|说明书|操作流程|详情|用途|参数|版本|尺寸|结构|功能介绍)?(?:吗|呢|吧)?[。！？!? ]{0,2}')
GUARD=re.compile(r'无关|不确定|不是|不要|没选|不选|都选|不想|还没|别|都要|如果|假如|还是|换个|然后又|确认一下|'
                 r'报价|签署|合同|身份|取款|下单|成交|支付|密码|口令|药|转账|急救|执行|部署|发送|'
                 r'简称|简称为|缩写|简写|简称叫|名字|一般叫|叫作|原话|逐字|照录|保留|对比|比较|对照|各自|'
                 r'同时|上一个|说错|这是另|说回|[“”「」《》‘’"\'\x60#/@\\\dA-Za-z]')
BAD=re.compile(r'和|与|跟|或者?|以及|另|还有|分别|两个|指的是|[的是着了说要想给呢吧有在把请问等]')
CATEGORY=re.compile(r'(?:平台|中心|工具|面板|控制器|系统|项目|工程|计划|软件|装置|设备|仪器|终端|基地|检测仪|'
                    r'办法|程序|后台|服务台|方案|页面|手册|指南|文档|报告|数据集|模型|模块|程序|应用)$')


def competing(text,context):
    """A two-item construction remains ambiguous if the selector failed."""
    full=(context+'。' if context else '')+text
    if not re.search(r'候选|备选|可选|两个选项|两种选择|一个是|第一项是',full):
        return False
    for item in LIST.finditer(full):
        a,b,c,d=item.groups()
        x,y=(a,b) if a else (c,d)
        if x!=y and (x[:2]==y[:2] or x[-2:]==y[-2:]):
            return True
    return False


def fractured(source,short,idx):
    # A gap must cut through a strong bigram, not just omit intact modifiers.
    options=[]
    for l in range(2,len(short)-1):
        a,b=short[:l],short[l:]
        if not source.startswith(a) or not source.endswith(b):
            continue
        add=source[l:len(source)-len(b)]
        if not 2<=len(add)<=8 or set(a)<=near.COMMON or set(b)<=near.COMMON:
            continue
        f=lambda s:idx.words.get(s,0)
        if f(short[l-1:l+1])>=4 or f(short)>=4:
            continue
        if ((f(a[-1]+add[0])>=8 and f(a[-2:])<4) or
                (f(add[-1]+b[0])>=8 and f(b[:2])<4)):
            options.append((l,add))
    return options


def confirm(editor,source,line):
    lead=source+'。'
    sample=lead+line
    result=near.propose(sample,editor.score('context',sample),editor.index,len(lead),editor.semantic)
    if not result:
        return
    value,trace=result
    if (trace.get('referenceCopy') and trace['referenceConfidence']>=.985
            and trace['referenceBoundary']>=-.18 and value.count(source)==1):
        return value,trace


def resolve(editor,text,context):
    if not 5<=len(text)<=480:
        return
    prior=context.rstrip()
    if prior and prior[-1] not in near.BREAKS:
        prior+='。'
    full=prior+text
    match=SOURCE.search(full)
    if (not match or match.start(6)<len(prior) or GUARD.search(full)
            or near.SPEAKER.search(full) or near.LITERAL.search(full)):
        return
    a,b,c,d,which,line=match.groups()
    first,second=(a,b) if a else (c,d)
    # A lexical onset shared by both items can start with a preposition.
    # The shortened word must retain it and pass both independent checks.
    onset=2 if (near.NOMINAL_ONSET.match(first) and editor.index.words.get(first[:2],0)>=7) else 0
    if (first in second or second in first or first[-2:]!=second[-2:] or first[:2]!=second[:2] or
            any(near.RISK.search(s) or BAD.search(s[onset:]) or not CATEGORY.search(s)
                or full.count(s)!=1 for s in (first,second))):
        return
    lead=ASK.match(line)
    if not lead:
        return
    readings=[]
    for end in range(lead.end()+4,min(lead.end()+16,len(line))+1):
        short=line[lead.end():end]
        if (not TAIL.fullmatch(line[end:]) or not near.HAN.fullmatch(short) or
                full.count(short)!=1 or near.RISK.search(short)):
            continue
        cuts=[fractured(s,short,editor.index) for s in (first,second)]
        if all(len(v)==1 for v in cuts) and cuts[0][0][0]==cuts[1][0][0]:
            readings.append((lead.end(),end))
    if len(readings)!=1:
        return
    u,v=readings[0]
    confirmations=[]
    for phrase in (first,second):
        test=confirm(editor,phrase,line)
        if not test or test[0]!=line[:u]+phrase+line[v:]:
            return
        confirmations.append(test)
    slot=int(which.startswith(('后','第二')))
    changed,trace=confirmations[slot]
    left=match.start(6)-len(prior)
    return text[:left]+changed,dict(trace,ordinalReference=1,externalContext=int(match.start()<len(prior)))

