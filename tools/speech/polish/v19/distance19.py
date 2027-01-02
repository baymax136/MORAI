"""Retrieve an earlier *explicit* mention when the two turns do not fit in one context window.

The proposal head sees the two clauses, the safety checks see the full request.
Abridgment is inference-only. The result is a single edit on the original string.
"""
import re
from collections import defaultdict
import refer19 as near

HISTORY=384
DELIMITER=re.compile(r'[^，。！？；,.!?;\n]+')
HAN=re.compile('[一-鿿]+')
COMPETING=re.compile('换个话题|说到别的|再看别的|说回另一个|新的话题|无关|另[一有个]|另外|其他的|对应的是|有一个叫|'
                    '原来是|不再|另起|改口|简称|缩略|简称为|短一点|之前提过.+?现在|(?:请|帮我)?(?:对比|比较)|'
                    '其他人|还有个|再换|不要合并|新款|老款|旧款|听写原文|前后不|两[个种台份家座]|不是同|[甲乙丙丁]方')
REQUEST=re.compile('我想|这个|刚才|上面|刚刚|这次|那[家个套处条份座]|前面|说到|提到|回来|讲到|回到|再|请|想了解|'
                   '开通|帮|找|查看|查下|查询|位置|入口|维护|修好|申请|说明书|操作|记录|进度|怎么|在哪里|在哪|如何|能否|吗|呢')
ROLE=re.compile(r'台|站|系统|中心|设施|服务|装置|项目|软件|平台|程序|管理|方案|数据|工具|网络|文档|表格|手册|'
                r'申请|记录|指标|监控|报告|计划|工程|设备|功能|测试|文件|问卷|模块|界面|流程|库|园|室|厅|馆|通道|公园|区')


def pairs(full,start):
    """At most three pairs. Require ordered Han anchors on both sides of the anomaly."""
    clauses=[m for m in DELIMITER.finditer(full) if 5<=len(m[0])<=54]
    result={}
    bigrams=defaultdict(list)
    for j,part in enumerate(clauses):
        line=part[0]
        covered=set()
        candidates=defaultdict(int)
        for z in HAN.finditer(line):
            for i in range(z.start(),z.end()-1):
                key=line[i:i+2]
                if key in covered or set(key)<=near.COMMON:
                    continue
                covered.add(key)
                for k in bigrams[key]:
                    candidates[k]+=1
                bigrams[key].append(j)
        if part.start()<start or not REQUEST.search(line):
            continue
        for k,n in candidates.items():
            old=clauses[k]
            if (n<2 or part.start()-old.end()<36 or part.end()-old.start()<=84
                    or len(old[0])+len(line)>92 or not ROLE.search(old[0]+line)):
                continue
            # Count possible non-adjacent repeated pairs; overlapping bigrams alone
            # could be an ordinary three-character word.
            works=False
            for pos in range(2,len(line)-1):
                if not HAN.fullmatch(line[pos-2:pos+2]):
                    continue
                before=line[pos-2:pos]
                for right in (pos,pos+1):
                    if right+2>len(line):
                        continue
                    after=line[right:right+2]
                    if before==after or not HAN.fullmatch(after):
                        continue
                    if re.search(re.escape(before)+r'[一-鿿]{1,8}'+re.escape(after),old[0]):
                        works=True
                        break
                if works:
                    break
            if works:
                result[k,j]=(old,part)
                if len(result)>3:
                    return []
    return list(result.values())


def grounded(full,a,b,y,idx):
    src=b[0]
    left=0
    while left<min(len(src),len(y)) and src[left]==y[left]:
        left+=1
    suffix=0
    while suffix<min(len(src),len(y))-left and src[-1-suffix]==y[-1-suffix]:
        suffix+=1
    orig=src[left:len(src)-suffix]
    added=y[left:len(y)-suffix]
    if (not HAN.fullmatch(added) or near.RISK.search(added) or not (
           not orig and 2<=len(added)<=8 or len(orig)==len(added)==1 and idx.distance(orig,added)==0)):
        return False
    # Elided material is admissible only if a compact, specific mention
    # straddles it. Competing expansions anywhere in the history veto it.
    for width in range(10,3,-1):
        for n in range(2,width-1):
            m=width-n
            if left<n or suffix<m:
                continue
            p=src[left-n:left]
            q=src[len(src)-suffix:len(src)-suffix+m]
            if not HAN.fullmatch(p+q) or set(p)<=near.COMMON or set(q)<=near.COMMON:
                continue
            term=p+added+q
            short=p+orig+q
            if (len(term)<6 or term not in a[0] or full.count(term)!=1 or full.count(short)!=1
                    or not ROLE.search(term) or idx.words.get(short,0)>=6
                    or near.RISK.search(term.replace('零','') if near.repeated_zero(term,short) else term)):
                continue
            pattern=re.compile(r'(?=('+re.escape(p)+r'[一-鿿]{0,8}?'+re.escape(q)+r'))')
            forms={match[1] for match in pattern.finditer(full)}
            return forms=={term,short}
    return False


def retrieve(editor,text,context):
    prior=context[-HISTORY:].rstrip()
    if prior and prior[-1] not in near.BREAKS:
        prior+='。'
    full=prior+text
    start=len(prior)
    if (not 95<=len(full)<=HISTORY+482 or COMPETING.search(full) or near.blocked(full)
            or near.AGAINST.search(full) or not REQUEST.search(text)):
        return
    choices={}
    for a,b in pairs(full,start):
        lead=a[0]+'。'
        phrase=lead+b[0]+'。'
        if not near.possible(phrase):
            continue
        answer=near.propose(phrase,editor.score('context',phrase),editor.index,len(lead),editor.semantic)
        if not answer:
            continue
        out,trace=answer
        if (not out.endswith('。') or trace['referenceConfidence']<.979 or
                trace['referenceBoundary']<-.32 or not grounded(full,a,b,out[:-1],editor.index)):
            continue
        left,right=b.start()-start,b.end()-start
        if not 0<=left<right<=len(text):
            continue
        y=text[:left]+out[:-1]+text[right:]
        choices[y]=dict(trace,distantReference=1,externalContext=int(a.start()<start),
                        referenceDistance=b.start()-a.end())
    if len(choices)==1:
        return next(iter(choices.items()))

