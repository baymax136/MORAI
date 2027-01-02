"""Validate interrupted short noun phrases with two independently damaged edges.

Only a literal, unique insertion can be made, into a trailing utterance.
The shared model runs twice with reversed order and once on the complete
short turn. Drop the donor when checking that the standalone joins are
implausible. A recognized shorter word, an ambiguity or a scope change
wins over the restoration irrespective of the model's score.
"""
import re
import carry19 as carry, distance19, guardrail19 as gr, fracture19 as cut
import refer19 as near, respect19, relations19, reported19, nounedge19 as names

# Two surviving characters are insufficient for arbitrary subjects.
# Require a recognizable head and evidence for both edges of a common noun.
HEAD=re.compile(r'(?:工作站|服务站|救助站|回收站|服务台|工作台|大厅|会场|中心|系统|'
                r'设备|装置|控制器|仪器|检测器|传感器|校准仪|手册|操作规程|大赛|比赛|锦标赛|竞赛|'
                r'登记表|记录表|调查表|统计表|流程|指导书|规划|文件|方案|器材|记录仪|光谱仪|通知书|'
                r'技术要求|终端|操作指南|说明书|展览|活动室|实验室|教室|展示厅|放映厅|播放器|工具包)$')
CONTENT=re.compile(r'我们|上午|下午|前面|怎么|故意|变成|直接|首先|现在|然后|在于|因为|专门|如果|所有|都是|还要|还有|一个|另有|'
                   r'没有|这个|就是|作为|那个|联系|[的地了过要被给把说到在向和可以吗呢得]|\d')
EXCLUDE=re.compile(r'简称|缩称|缩写|简写|简化|叫惯|土话|口头|代号|短名|简便|称作|名字|店名|姓氏|俱乐部|昵称|兄弟|同事|朋友|'
                   r'下令|医疗|安全|事故|疾病|医院|法律|金额|位置|定金|转账|支付|交易|价格|地址|报警|风险|危险|天然气|燃气|'
                   r'外号|化名|姓|负责人|带队|词汇|词条|课本|字面|方言|题目|别名|转交|曾经|去年的|前几次|上次|旧的|新的|旧版|'
                   r'换了|改成|改为|退回|取消|改写|口误|改口|纠错|同名|其他|甲方|乙方|刚认识|地图|交给|同时|分别|[a-zA-Z0-9%]')
DELIMITER=re.compile(r'[。！？；!?;]\s*')
NEIGHBOR=re.compile(r'^(?:街|路|号|巷|园|站|市|镇|省|区|县|楼|村|店|场|有限公司|公司|同学|主任|老师|师傅|同志|经理|集团|学校|先生|女士|兄|姐|哥|叔|弟|家)')
EXPLICIT=re.compile(r'(?:叫|姓|小|大|阿|老|我叫|我们叫|写|喊|认得|找|这位|那位|同志|联系|提起|给|同事|选|发给|说的|对比|车牌|接到|户主|来自|搬到)$')


PURCHASE=re.compile(r'[买卖]|另购|订购|贵不贵|报价|一[本张盒]新|多少钱|出租|特价|下单')
FORM=re.compile(r'架[子上]|放[在到哪]|手里|桌[子面上下]|纸质|打[印出]|填[写了报完]|填写|签收|领取|交[上回到]|订书|带来|这[张份]|上次那张')
LOCATION=re.compile(r'附近|门口|后面|前面|走到|走过|绕到|绕过|经过|前往|对面|搬到|靠近|那边|那儿|进去|出发|楼[上下]|进门|[在哪][里儿层边]|在哪里|怎么走|营业|几点开|排队|借[个一下]')
MATCH=re.compile(r'举办|赛程|[今去明]年|报名|分组|分[几年]|年龄组|比赛|场次|几场|参加|开幕|教练|选手|队员|冠军|裁判|轮次')
TOPIC=re.compile(r'专有名词|专名|旧称|简称|别做改动|别加工|不做修改|别纠错|不[许要]动|第[一二三四五六七八九十0-9]家|'
                 r'交换机|路由器|数据包|网络协议|网络设备|匹配项|转发规则|服务器|别解读|别做修改|备份|配置项|寄存器|网卡|协议栈|网关|'
                 r'清除|下发|删除|脚本|终端命令|录入|接口调用|路由表|新名字|不同人|别名|取名')


def pertinent(term,clause):
    if term.endswith('表'):return bool(FORM.search(clause))
    if term.endswith(('室','站','中心','台','厅','场')):return bool(LOCATION.search(clause))
    if term.endswith('赛'):return bool(MATCH.search(clause))
    return False


SUBJECT=re.compile(r'换(?:成|了|个|一)?(?:一?个)?叫|说的[那这]个叫|个叫|(?:这|那|他|她|它|别人|我们)(?:就|也|还|都)?叫|住在|这人|换了招牌|说的是负责人|专有名词|用户名称|称谓')
BUSINESS=re.compile(r'(?:公司|工作室|小区|街道|村|镇|公园|大厦|图书馆|商务楼|公寓|店|招牌|巷|校区|商标|牌子|字号|型号|路口|小学|医院|学校|街|区|站点)')
CONTRAST=re.compile(r'有(?:一)?个|又看到|另有|还有(?:一)?[件个份种样条把]|(?:我们|我|他|她|你|别人|谁)家也有|[我他她你]有个|有人叫|另[有一]|[左对]面还有|又有个|之外|还有个')
DESCRIBE=re.compile(r'附近|好不好|看了[一几](?:眼|回|次)|好看|漂亮|挺不错|[好很挺真]大|[也挺真]好|挺[好美]|不错|[我他她你]家|看过|喜欢|照片|看了看|也有|另有|挺有意思|也很|也不错|很不错|很有趣|我们家|长得像|一样|[看瞧]一眼')
BARE=re.compile(r'^(?:表|室|馆|店|所|商场|处|亭|院|局|台|站|组|科|班|队|课|部|会)$')


def competing_sources(text,prior,at):
    """Two distinct terms sharing an informative three-glyph beginning
    or ending make the earlier reference ambiguous. Use only complete
    clauses; an unrelated occurrence of common function words is ignored.
    """
    from collections import defaultdict
    pivot=max((m.end()for m in re.finditer(r'[，。；！？?!,;\n]',text[:at])),default=0)
    clauses=list(cut.CLAUSE.finditer(prior[-distance19.HISTORY:]+'。'+text[:pivot]))
    if len(clauses)<2:return False
    seen=defaultdict(set)
    for n,m in enumerate(clauses):
        s=m[0]
        for i in range(len(s)-2):
            q=s[i:i+3]
            if len(set(q)-near.COMMON)<2:continue
            seen[q].add(n)
    around=text[max(0,at-6):at+7]
    for anchor,indices in seen.items():
        if len(indices)<2:continue
        for i in indices:
            first=clauses[i][0]
            pos=first.index(anchor)
            for k in indices:
                if k==i:continue
                other=clauses[k][0];p=other.index(anchor)
                for a,b in ((first[:pos][::-1],other[:p][::-1]),
                            (first[pos+3:],other[p+3:])):
                    width=0
                    while width<min(len(a),len(b)) and a[width]==b[width]:width+=1
                    if width>=len(a):continue
                    nearest=a[width]
                    if nearest in near.COMMON or nearest not in around:continue
                    # Variants either disagree at this noun boundary, or
                    # one carries an extra modifier up to eight chars.
                    if (a[width]+anchor[-1] in around or nearest in b[width+1:width+9]
                            or width>0 and len(set(around)&set(anchor+a[:width])-near.COMMON)>=2):
                        return True
    return False


def protect(text,prior,value,editor):
    """A multi-character completion must be a contiguous mention.

    A flat-text completion can otherwise splice the start of one term
    with the end of another and accidentally synthesize a third name.
    """
    if not 95<=len(text)+len(prior)<=480:return False
    from recovery17 import changed_region
    from phonetic13 import clean
    full=prior+'。'+text
    if SUBJECT.search(full):return True
    if any(x in full for x in ('看到','看见','找到','看了','听到','想到','另','又','还有','以及','同时','还说','后面','前面')):
        start=next((i for i,(a,b) in enumerate(zip(text,value))if a!=b),min(len(text),len(value)))
        if competing_sources(text,prior,start):return True
    if not 2<=len(value)-len(text)<=8:return False
    i,j,k=changed_region(text,value)
    if i!=j or not near.HAN.fullmatch(value[i:k]):return False
    if TOPIC.search(full) or names.REFERENT.search(full):return True
    if not i or k==len(value) or value[i-1:k+1] not in full:return True
    pos=len(clean(text[:i]))
    link=gr.links(text,prior,pos,pos,value[i:k])
    if not link:return True
    body,donor,at,l,r,previous=link
    short=body[at-l:at+r]
    if not l or not r or full.count(short)!=1:return True
    if PURCHASE.search(body) or PURCHASE.search(donor) or BUSINESS.match(body[at+r:]):return True
    if CONTRAST.search(body[:at-l]):return True
    # Expanding an earlier phrase from a *later* variant is especially
    # hazardous if the following clauses introduce another object.
    if not previous and (len(text)-i>76 or CONTRAST.search(donor)):return True
    if '也有' in body or '另有' in body:return True
    if l<2:return False
    expanded=short[:l]+value[i:k]+short[l:]
    idx=editor.index
    if (BARE.fullmatch(short[l:]) and gr.prefix_evidence(idx,short,l)>=10
            and gr.joined(idx,expanded,l+k-i)<=6):return True
    if not DESCRIBE.search(body) or r<2:return False
    if gr.suffix_evidence(idx,short,l)>=5:
        margins=gr.local_score(editor,short,l,value[i:k])
        if margins is None or min(margins[:2])>=-5 or sum(margins[:2])>=sum(margins[2:])-3:return True
    return False


def dual(editor,src,body,term,short,word):
    for order,line in enumerate((src+'。'+body,body+'。'+src)):
        hits=near.proposals(line,editor.score('context',line),editor.index)
        if not hits:return False
        h=hits[0]
        if (h.mode!=1 or h.confidence<(.99 if order else .998) or h.boundary<-.08 or line[slice(*h.donor)]!=term
                or line[slice(*h.removed)]!=word or line[slice(*h.recipient)]!=short):return False
        if any(v.score>=h.score-2 for v in hits[1:] if
               (v.donor,v.recipient,v.removed)!=(h.donor,h.recipient,h.removed)):return False
    return True


def broken(editor,s,i,part):
    v=gr.local_score(editor,s,i,part)
    if not v:return False
    a,b,c,d=v
    # Both surviving letters must be surprising. Test jointly and
    # individually to avoid inserting into a perfectly good short noun.
    return a<-6.5 and b<-2 and c-a>=3.5 and d-b>=2. and c+d-a-b>=11 and min(c,d)>=-6.5


def match(idx,prior,text):
    # Index plausible missing interiors, including heads longer than two
    # characters. Edges cannot span clauses in either direction.
    slots={}
    for m in cut.CLAUSE.finditer(text):
        for i in range(1,len(m[0])):
            left,right=m[0][i-1:i+1]
            if left==right or left in near.COMMON or right in near.COMMON:continue
            if idx.words.get(left+right,0)>0:continue
            slots.setdefault(left+right,[]).append((m.start(),m[0],i))
    if not slots:return
    for src in cut.CLAUSE.finditer(prior):
        if src.end()+38>len(prior):continue
        a=src[0]
        for i in range(1,len(a)-2):
            for k in range(i+2,min(len(a),i+9)):
                for offset,b,j in slots.get(a[i-1]+a[k],()):
                    l=r=1
                    while i>l and j>l and a[i-l-1]==b[j-l-1]:l+=1
                    while k+r<len(a) and j+r<len(b) and a[k+r]==b[j+r]:r+=1
                    term=a[i-l:k+r]
                    short=b[j-l:j+r]
                    if not 5<=len(term)<=14 or len(short)>8 or short in prior or term in text:continue
                    if not HEAD.search(term) or CONTENT.search(term):continue
                    if EXPLICIT.search(b[:j-l]) or NEIGHBOR.match(b[j+r:]):continue
                    if EXPLICIT.search(a[:i-l]) or NEIGHBOR.match(a[k+r:]):continue
                    if (idx.words.get(short,0) or gr.joined(idx,b,j) or
                            gr.joined(idx,term,l+k-i)<5):continue
                    # Require a missing portion in a high-frequency word.
                    # With only two anchors both cuts must split words.
                    if len(short)==2 and (k-i<3 or gr.joined(idx,term,l)<9 or not pertinent(term,b)):continue
                    if len(short)>2 and (r<2 or gr.suffix_evidence(idx,short,l)):continue
                    yield a,b,offset+j,j,term,short,l,a[i:k]


def apply(editor,prior,text):
    import polish19
    if len(text)>76 or len(prior)>distance19.HISTORY:return
    if (not 4<=len(text) or len(prior)<60 or not text.strip()):return
    body=prior+'。'+text
    if (any(w.search(body) for w in (TOPIC,EXCLUDE,cut.LIMIT,cut.CONFLICT,distance19.COMPETING,carry.HARD,near.SPEAKER,
                    near.LITERAL,near.PAIR,respect19.EXACT,relations19.LABEL,polish19.SCOPE_BREAK,polish19.LITERAL))
            or names.literal(text,prior) or near.blocked(carry.waiting(prior)) or near.blocked(text)
            or reported19.retain(body) or polish19.multiple(text,prior)
            or relations19.distinction(text,prior) or respect19.different(text,prior)):return
    good=[]
    for hit in match(editor.index,prior,text):
        good.append(hit)
        if len(good)>1:return
    if not good:return
    a,b,at,j,term,short,l,word=good[0]
    if (PURCHASE.search(b) or PURCHASE.search(a) or len(a)+len(text)>90 or len(set(short)-near.COMMON)<2 or text.count(short)!=1 or prior.count(term)!=1
            or any(w.search(term)for w in (gr.SITE,gr.DELICATE,near.RISK,cut.RISK))
            or carry.UNSAFE.search(re.sub('青少年|青年|少年|成年|老年','',term))
            or gr.NAMES.search(a+'。'+b) or gr.NEUTRAL.search(a+'。'+b) or gr.opposed(a,b)
            or relations19.OPPOSITION.search(a+b)):return
    forms=re.compile(r'(?=('+re.escape(short[:l])+r'[一-鿿]{0,8}?'+re.escape(short[l:])+'))')
    if {m[1]for m in forms.finditer(body)}!={term,short}:return
    if not broken(editor,short,l,word) or not broken(editor,b,j,word):return
    if not dual(editor,a,b,term,short,word):return
    y=text[:at]+word+text[at:]
    src=a+'。'
    value,info=editor.analyze(src+text,context='',faithful=True)
    if (value!=src+y or not (info.get('contextCopy') or info.get('referenceCopy'))
            or gr.shorthand(editor,text,prior,y,info) or polish19.competing(text,y,prior)
            or editor.keep_entity(text,y)):return
    return y,dict(info,crossTurnAnchor=1,maskedSupport=1,externalContext=1)


def review(editor,text,prior,result):
    value,trace=result
    if (value!=text or not 95<=len(text)+len(prior)<=480 or 'context' not in editor.heads.text
            or any(trace.get(k)for k in cut.STOP)
            or any(v and 'fallback'in k.lower()for k,v in trace.items())):return result
    if prior:return apply(editor,prior,text) or result
    pivots=[m.end()for m in DELIMITER.finditer(text)if 4<=len(text)-m.end()<=76 and m.end()>=60]
    if not pivots:return result
    boundary=pivots[-1]
    checked=apply(editor,text[:boundary],text[boundary:])
    if not checked:return result
    y,details=checked
    return text[:boundary]+y,dict(details,paragraphContext=1,externalContext=0)
