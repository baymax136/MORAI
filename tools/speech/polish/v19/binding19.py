"""Bind a broken name to an explicitly repeated team or location.

The previous assignments must be parallel and complete, not a list
of candidates. Every term has to explain the same damaged characters
at the same internal joint. Only the user-specified owner can break
the tie. Origins, modifiers and all surrounding text remain untouched.
"""
import re
import ordinal19
import refer19
from audio18 import CRITICAL,NOISE
from support19 import SENSITIVE


UNIT=r'[一-鿿]{1,5}?(?:车间|部门|团队|小组|分部|分区|校区|分厂|实验室|组|区|部|厂|站|馆|厅|室|队|科|处|院|场|店|线|班|楼)'
VERB=r'用的是|负责的是|负责维护|负责|使用的是|使用|在使用|在用|管理的是|管理|采用的是|采用|维护的是|维护'
ASSIGN=re.compile(r'('+UNIT+r')('+VERB+r')([一-鿿]{6,14})')
BREAKS=re.compile('[，,。；;！!\n ]+')
LEAD=r'(?:可以|麻烦|能不能|我想|请|请你|能否)?(?:再|帮我|给我|帮忙|再帮我)?'
ASK=re.compile(r'('+LEAD+r'(?:介绍|说说|讲讲|讲解|看看|看|查看|查找|查|解释|了解|展示)(?:一下|一遍)?)('+UNIT+r')的')
NOTE=re.compile(r'(?:(?:相关)?(?:设备|机器|资料|材料|手册|文档|演示|电脑|工具|样品|场地|投影仪|桌椅)'
                r'(?:现在|刚刚|刚|都|已经|也|已|早就|全部){0,3}(?:准备好|备好|送到|到齐|送来|放在楼上|放在楼下|在桌上|在手边|整理好)(?:了|啦)?)')
VETO=re.compile(
    r'如果|要是|比如|可能|准备让|假如|曾经|原先|原来|上次|草案|暂时|旧的|提过|或是|或者|预备|还没|'
    r'改(?:为|成|用|回|了)|调换|换成|各自|互换|转交|移交|交换|交接|换了|两边|兼用|说错|指代|两个|'
    r'对比|比较|逐字|简称|别称|简写|别名|缩写|原话|示例|通知|交换了|引号|申请|不是|不再|没有|'
    r'不(?:再|负责|使用|用|维护|在用|管理|采用)|未(?:负责|使用|用|维护|在用|管理|采用)|不归|执行|指令|停用|安装|部署|购买|支付|批准|价格|删除|安全|禁用|合约|转账|密码|开始用|据说|听说|负责的人')
ROLE_RISK=re.compile('^(?:[他她我你谁您]|也|旧|原|换|让|请|要|给|把|假设|[不否没若如无别或前后同])|'
                     r'指的|一起|分别|另|那个|这个|他们|本来|可能|任意|某|上一个|新来的|备选|刚才')
TYPE=re.compile(r'(?:系统|装置|仪表|仪器|检测仪|设备|中心|工具|软件|应用|资料库|样本库|数据库|终端|'
                r'服务台|面板|工作台|平台|组件|模块|文档|说明书|程序|后台|方案|计划|指南|手册|文件夹|数据集|控制器)$')
STRIP=re.compile(r'[和与或跟也的给把是了想呢着叫吗让]|说(?!明)|指(?!标|针|南|纹|数|示)|(?:以及|除了|自己|继续|项目是|为了|而且|另外|并且|仅仅|刚刚)')


def confirm(editor,term,request,offset,short,cut):
    # Omit the owner only while scoring the name itself. The learned
    # context head has to identify the donor, the removed span AND the
    # recipient. A conflicting top candidate vetoes the repair.
    lead=term+'。'
    sample=lead+request
    start=len(lead)+offset
    end=start+len(short)
    candidates=refer19.proposals(sample,editor.score('context',sample),editor.index,len(lead))
    if not candidates:
        return
    candidate=candidates[0]
    a,add=cut
    expected=(a,a+len(add))
    if (candidate.mode!=1 or candidate.donor!=(0,len(term)) or candidate.removed!=expected
            or candidate.recipient!=(start,end) or candidate.confidence<.985 or candidate.boundary<-.22
            or any(q.score>candidate.score-1.6 and
                   (q.donor!=candidate.donor or q.recipient!=candidate.recipient) for q in candidates[1:])):
        return
    return candidate


def resolve(editor,text,context):
    if not 5<=len(text)<=320:
        return
    history=context.rstrip()
    if history and not BREAKS.fullmatch(history[-1]):
        history+='。'
    raw=history+text
    if len(raw)>384 or len(re.findall(VERB,raw))<2:
        return
    groups=BREAKS.split(raw.strip('。；;！!\n ，,'))
    pairs=[ASSIGN.fullmatch(piece)for piece in groups[:-1]]
    mentions=[p for p in pairs if p]
    if len(mentions)<2:
        # A non-parallel statement (negative, conditional, quoted or
        # qualified) must not escape to the single-donor text editor.
        # Even one incomplete relationship makes the selection ambiguous.
        if (len(groups)>=3 and ASK.match(groups[-1]) and
                sum(bool(re.search(UNIT,z) and re.search(VERB,z)) for z in groups[:-1])>=2):
            return text,dict(keepScope=1,parallelOwners=1)
        return
    names=[p[3]for p in mentions]
    if len({s[:2]for s in names})>1 or len({s[-2:]for s in names})>1:
        return
    hold=text,dict(keepScope=1,parallelOwners=1)
    line=groups[-1]
    request=ASK.match(line)
    if (not request or not text.rstrip('。！!').endswith(line) or
            not re.fullmatch(r'[一-鿿，,。；;！!\n ]+[。！!]?',raw) or VETO.search(raw) or
            refer19.LITERAL.search(raw) or refer19.SPEAKER.search(raw) or
            NOISE.search(raw) or SENSITIVE.search(raw) or
            len(mentions)>4 or len(mentions)!=len(set(names)) or len({k[2]for k in mentions})!=1 or
            len(pairs)>len(mentions)+2 or any(not p and not NOTE.fullmatch(s)
                    for p,s in zip(pairs,groups[:-1],strict=True))):
        return hold
    owners=[p[1]for p in mentions]
    if (len(set(owners))!=len(owners) or request[2]not in owners or
            any(ROLE_RISK.search(k) or any(k in other for other in owners if k!=other) or
                raw.count(k)!=(1+int(k==request[2])) for k in owners)):
        return hold
    if any(not TYPE.search(s) or STRIP.search(s) or refer19.RISK.search(s) or
           raw.count(s)!=1 or s[-1] in refer19.BAD_LAST or (s[0] in refer19.BAD_FIRST and
           editor.index.words.get(s[:2],0)<8) for s in names):
        return hold
    candidates=[]
    for end in range(request.end()+4,min(request.end()+11,len(line))+1):
        short=line[request.end():end]
        if (not ordinal19.TAIL.fullmatch(line[end:]) or raw.count(short)!=1 or
                refer19.RISK.search(short) or editor.index.words.get(short,0)>=4):
            continue
        cuts=[ordinal19.fractured(name,short,editor.index)for name in names]
        if (not all(len(v)==1 for v in cuts) or len({v[0][0]for v in cuts})!=1 or
                any(CRITICAL.findall(name)!=CRITICAL.findall(short)for name in names)):
            continue
        candidates.append((short,[z[0]for z in cuts]))
    if len(candidates)!=1:
        return hold
    short,cuts=candidates[0]
    probe=request[1]+line[request.end():]
    matches=[confirm(editor,s,probe,len(request[1]),short,cut)
             for s,cut in zip(names,cuts,strict=True)]
    if not all(matches):
        return hold
    selected=owners.index(request[2])
    chosen=names[selected]
    x=text.rfind(line)+request.end()
    if text[x:x+len(short)]!=short or text.count(short)!=1:
        return hold
    value=text[:x]+chosen+text[x+len(short):]
    added=len(chosen)-len(short)
    return value,dict(ownerReference=1,referenceCopy=1,externalContext=int(bool(history)),
                      textCharacters=added,textMulti=int(added>1),textRestored=1,
                      referenceConfidence=round(min(m.confidence for m in matches),5),
                      referenceBoundary=round(min(m.boundary for m in matches),4))

