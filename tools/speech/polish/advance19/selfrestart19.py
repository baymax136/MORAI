"""Bounded resumptions anchored in two copies of a lexical stem.

A mechanical interruption is distinct from a change of intent. Protect
the latter unless both plans locate the withdrawal. Only a preview may
use these projections. None participates in automatic dictation.
"""
import re
from turnspan19 import IMPLICIT,REPEAT,NEW,OUT,SAME
import adjudicate19 as base

CUE=re.compile(r'(?P<first>[一-鿿]{2,9}的)[，,](?:不[，,])?(?P<cue>不是说|不是)(?P=first)[，,]'
               r'(?:应该说是|而是|是说|就是说|我想说|我是说|就说|应该说|准确地说)(?P<second>[一-鿿]{3,15}的)')
REPHRASE=re.compile(
    r'(?P<scope>[一-鿿]{2,8}?)(?P<prep>跟|和|或|及)(?P<edge>以上|以下|以内|以外)[，,]'
    r'(?:呃[，,]?)?(?P=scope)(?P<again>及|或)(?P=edge)(?P<next>的|才能|才行|就行|才可以|都可以)')
LIMIT=re.compile(r'正好|前后|两样|两[种次]|两个(?!月|星期|小时|季度|礼拜)|都要|以及|分别|不同|同时|含不含|包不包|包括|并列|列举|列出|单独|区别|'
                 r'有区别|不一样|字眼|原文|原话|对比|反复|[第每]一|一遍|说了|说的这两个|第一次|纪录|提到|正是|强调|一字|各自|各是')
EDUCATION=re.compile(r'高中|大专|中专|本科|研究生|硕士|博士|大学|小学|初中|技校|本科生|中学生|大学生|专科|职业高中|职业学校|中职|学士')
STEM=re.compile(r'(?P<prior>就是|说的是|需要|是|去找|联系|请|由|订|用|听|开|参加|购买|选用|拿|应该是|让|我们去|准备去)'
                r'(?P<part>[一-鿿]{1,2})[，,](?:呃[，,]?)?(?P<full>(?P=part)[一-鿿]{1,9})')
SKIP=re.compile(r'不|非|别|没|无|又|未|的|称为|叫|同姓|他|她|它|我|你|正好|还|另|和|或|同|左|右|后|前|个|再|了|就|是|'
                r'这|哪|那|都|中|连|当|会|要|先生|老|老师|小|姓|名字|哥哥|弟弟|姐妹|说|我家|隔壁|自己')
UNITS=r'(?:一|两|二|三|四|五|六|七|八|九|十|十一|十二|十三|十四|十五|十六|十七|十八|十九|二十|三十|四十|五十|六十|七十|八十|九十|一百)'
RANGE=re.compile(
    r'(?P<lead>(?:差不多|大约|大概|大致|估计|我估计)(?:就是|是|就|一共|需要|要|有|来了|算下来)?(?:是|有)?)'
    r'(?P<a>'+UNITS+r')(?P<tail>(?:个|位|间|种|家|名|组|批|所|份|项)[一-鿿]{1,4}左右)[，,]'
    r'(?:(?:可能|呃|也就是|就是)[，,]?)?(?P<range>(?P=a)(?:到|至)(?P<b>'+UNITS+r')(?P=tail))(?=[，。！？,!?]|$)')
RISK=re.compile(r'大于|小于|不少于|至少|约好|至少要|最多|起码|先后|[分总预]配|另有|分别|分别是|加起来|加上|第二|轮流|不同的|另外|与|分别来|减去|各|按|'
                r'金额|钱|款|支付|岗位|录用|元|费用|学费|税|住址|地址|号码|人名|签名|安全|承诺|赔偿|医疗|治疗|剂量|证词|药|'
                r'工资|薪资|病人|受伤|账|预算|投资|票数|投票|责任|赔偿|正式|考核|门槛|硬性|学历限制|紧急|财务')
PAIRED=re.compile(r'(?P<lead>(?:咱们|我们|我|大家|你们|你|我和你|咱们俩|我俩)(?:明天|后天|今天|周末|这次|下周)?)'
                  r'(?P<old>上午|下午|晚上|早上|中午)[，,](?:呃|啊|哎)[，,]?(?P<new>上午|下午|晚上|早上|中午)'
                  r'(?P<act>(?:去|回|到|来|一起|就去)[一-鿿]{2,10})[，,](?P<repeat>上午|下午|早上|晚上|中午)'
                  r'(?:还要|得先|需要|还得|已经|正好有)(?P<why>[一-鿿]{2,10})(?:[。！!]|$)')
COARSE={'上午':'上午','早上':'上午','中午':'中午','下午':'下午','晚上':'晚上'}
CONCRETE=re.compile(r'(?:志愿者|同事|管理员|工作人员|专家|研究员|研究生|家长|负责人|居民|职工|摄影师|志愿者协会|协会|工作组|学生会|俱乐部|服务队|居委会|团委|代表|教练|主持人|工程师|设计师|老师|学员|同学|运动员|裁判|供应商|后勤部|秘书处|管理部门|班主任)'
                    r'(?:们|那边|协会|中心|组织|自己|和家长|一起|联合|帮忙|共同|那边的人|小组|一起组织){0,2}(?:办|做|组织|安排|负责|推荐|带|拿|找|送|制作|设计|画|举办|筹备|准备|参加|带队|提供|联系|报名|交|选|发)')
REPEATED_GROUP=re.compile(r'(?P<old>[一-鿿]{2,6})(?P<base>[一-鿿]{2,5})(?:，[呃嗯]，|[呃嗯]，?)'
                          r'(?P<new>[一-鿿]{1,4})(?P=base)(?P<rest>呢|呀|一起|一起去|到场|加入|过来|来参加|参加|参加这次活动)')
PIVOT=re.compile(r'(?:能|可以|需要|应该|准备|要|也能|可不可以|会)(?:受|被|给|跟|和|带|让)')
CHANGE=re.compile(r'引导|吸引|带动|邀请|接待|帮助|组织|招呼|调动|鼓励|带领|联系|提醒|通知|说服')
NEVER=r'除非|不一定|未必|不同|不一致|或者|怎么写|是写|字样|搞错|原句|重复|读音|姓|联系人|你说的|他说的是|一个是|两种|两个|多种|先后|换个人|还在犹豫'
HINT=re.compile(r'不是说|以上|以下|以内|以外|左右|时候|呃|啊|[，,]([一-鿿])|(?:[一-鿿]{2})[，,]')


def ascending(a,b):
    """Require an adjacent or small increase, never a reversed range."""
    def number(x):
        if x=='一百':return 100
        if '十' in x:
            l,_,r=x.partition('十')
            return (number(l) if l else 1)*10+(number(r) if r else 0)
        return '零一二三四五六七八九'.index(x.replace('两','二'))
    size=number(a)
    return 0<number(b)-size<=max(1,min(10,size//2))


def within(plans,interval,tag,p=.66):
    a,b=interval
    return all(all(plan.tags[t]==tag and plan.confidence[t]>=p for t in range(a,b))for plan in plans)


def marked(text,ev):
    for m in CUE.finditer(text):
        # "Not X but Y" is usually a deliberate contrast. Only accept
        # a duplicated, non-numeric modifier and a confirmed new instance
        # of the same attribute. No replacement of the subject itself.
        first,second=m['first'],m['second']
        stem=first[:2]
        if (first==second or stem!=second[:2] or first in second or second in first or
                not re.fullmatch('年龄|个子|身高|长度|大小|尺寸|层次|水准|水平|规模|场地|面积|距离|时间|程度|位置|条件|个头|方向',stem)
                or not re.fullmatch('(?:比较|稍微|相对|很|有点)?(?:大小|大|小|高|低|远|近|短|长|早|晚|少|多|慢|快)(?:一点儿?|一些)?的',first[2:])
                or not re.search(r'一些|一点儿?|稍微|差不多|相近|相仿|接近|差不离|差不太多|差不了多少|跟.{1,6}一样',second)
                or base.NUMBER.search(first+second) or not re.search(r'有些|那些|有的|这样|有一些|还有些|有一部分|比如|有几个|有很多',text[max(0,m.start()-6):m.start()])
                or not all(p.mode==REPEAT and p.score>=.90 for p in ev.plans())
                or not within(ev.plans(),m.span('first'),OUT)
                or not within(ev.plans(),(m.start('second'),m.start('second')+2),NEW)):
            continue
        if any(re.search(pattern,text[:m.start()]+text[m.end():]) for pattern in ('是不是说|也不是说|并不是|怎么说|不能说|不是说|不对|但是说|而不是|你说','[：:《》“”]')):continue
        yield m.start(),m.start('second'),'markedAttribute'

def surface(text,ev):
    idx=ev.editor.index.words
    for m in STEM.finditer(text):
        part,full=m['part'],m['full']
        if (not CONCRETE.match(full) or SKIP.search(part) or base.NUMBER.search(part)
                or not any(idx.get(full[:i],0)>=6 for i in range(len(part)+1,min(6,len(full))+1))
                or re.search(r'[等和跟同旁并也说写]\Z|叫作|名叫|原来|姓名|这个字|故意|读作|怎么念|之前',text[:m.start()])
                or not ev.paired((SAME,IMPLICIT,REPEAT),.9,.56)):
            continue
        # Require a head which cannot be a person's surname or title.
        if (re.fullmatch(r'(?:找|去找|联系|请|由|让)',m['prior']) and not
                all(s.mode!=SAME and s.tags[m.start('full')]==NEW for s in ev.plans())):continue
        if len(part)==1 and not re.search(r'是|参加|用|办|需要',m['prior']):continue
        yield m.start('part'),m.start('full'),'interruptedNoun'
    for m in REPHRASE.finditer(text):
        if (m['prep'] not in ('和','跟') or m['again']!='及' or not EDUCATION.fullmatch(m['scope'])
            or re.search(r'有区别|有差别|算不算|是指|两种|学历限制|可以吗|该怎么|怎么读|怎么讲|怎么说',text)
            or not re.search(r'要求|有|需|学历|文化|条件|想要',text)):
            continue
        if ev.paired((SAME,IMPLICIT,REPEAT),.88,.51):
            yield m.start(),m.start('again')-len(m['scope']),'rephrasedBound'
    for m in base.REENTER.finditer(text):
        partial=m['stumble']
        whole=m['whole']
        if (not re.fullmatch(r'(?:过去|去|要|想要|准备|打算|打算去|要去|一起|过去要|先去|会|可以去|需要)?(?:坐|乘|买|拿|用|办|搭|开|看|做)[一-鿿]',partial)
                or base.NUMBER.search(partial+whole) or base.NEG.search(partial+whole)
                or re.search(r'以前|原先|之前|平日|过去一|平常|平时|一直|回来|往返|另外|下次|另外一次|上次|往常|有时候|还要|以前|每天|今天|明天|另一个|回程|去程|通常|一般|天天|经常',text[max(0,m.start()-12):m.end()])
                or not re.search(r'时候|出发|过去|那会儿|我说|准备|到时|打算|应该|要去|想去|要用|是要|需要',whole)
                or whole.count(partial[-2:])!=1 or whole.endswith(partial[-2:])):continue
        at=whole.index(partial[-2:])+2
        if (idx.get(partial[-2:],0)>4 or max([idx.get(whole[at-1:at+i],0) for i in range(1,5)])<7
                or re.search(r'低|高低|一点|一些|大点|小点|的人|的车|的事|不|分开',whole[at:])):continue
        if (any(p.mode==IMPLICIT and p.score>.70 and p.tags[m.start('whole')+at-1]==NEW and
                 p.confidence[m.start('whole')+at-1]>.49 for p in ev.plans()) and
                all(p.mode in (SAME,IMPLICIT,REPEAT)for p in ev.plans())):
            yield m.start(),m.start('whole')-len(m['first']),'completedCompound'
    for m in PAIRED.finditer(text):
        if (COARSE[m['old']]!=COARSE[m['repeat']] or COARSE[m['new']]==COARSE[m['repeat']]
                or m['act']==m['why'] or re.search('先后|两次|分别|再|也|都|不|还想|又|换班|分开|或者|轮流|白天|每天|周末都',text)
                or not ev.paired((IMPLICIT,),.95,.60) or not ev.agrees(*m.span('old'),OUT,.99)
                or not ev.agrees(*m.span('new'),NEW,.99)):continue
        yield m.start('old'),m.start('new'),'rescheduled'
    for m in RANGE.finditer(text):
        if (not ascending(m['a'],m['b']) or not re.search(r'家[庭长]|来宾|人员|例子|游客|演员|同学|朋友|观众|员工|孩子|队员|成员|同事|代表|小组|节目|选手|学生|小朋友|商户|志愿者',m['tail'])
                or re.search(r'另[一有]|还有|两个组|第[一二三]|各|已经|上次|[两三]次|昨天|上周|每[一个组]|都要|再来|分别|先后|同时|本来|原来|以后|只是|目标|必须|估算|限制|至少|最低|最高',text)):continue
        pair=ev.plans()
        # With literally the same qualified group, the first count is
        # repeated at the start of a more precise range. No alternative
        # participant, transaction, confirmed number or split series.
        if (all(p.mode==SAME and p.score>.96 for p in pair) and len(m['tail'])>=5
                and re.fullmatch('(?:个|位|名|家|组)(?:家庭|家长|游客|同学|朋友|观众|员工|演员|队员|同事|代表|小组|节目|学生|小朋友|志愿者)左右',m['tail'])
                and not re.search('名额|名单|第一|另外|请问|待定|想好|比较|需要确认|还在|或|举例|说过|听说|每|[？?、]',text)
                and text[m.end():] in ('','。','！','!')):
            yield m.start('a'),m.start('range'),'qualifiedRange'
        elif (any(p.mode==IMPLICIT and p.score>=.88 and p.tags[m.start('a')]==OUT
                and p.tags[m.start('b')]==NEW and p.confidence[m.start('a')]>.68 for p in pair)
                and all(p.mode in (IMPLICIT,REPEAT,SAME)for p in pair)):
            yield m.start('a'),m.start('range'),'clarifiedRange'
    for m in REPEATED_GROUP.finditer(text):
        if not (PIVOT.fullmatch(m['old']) and CHANGE.fullmatch(m['new']) and not SKIP.search(m['base'])
                and idx.get(m['base'][:2],0)>=5 and not base.NUMBER.search(m['base'])
                and not re.search('一边|各自|同时|之前|还需要|两个|另外|分别|请|指派|派人|协助|帮忙|已经|告诉',text)):continue
        left=m.end('old')-1
        if any(p.mode in (REPEAT,IMPLICIT) and p.score>.90 and p.tags[left]==OUT
               and p.tags[m.start('new')]==NEW for p in ev.plans()):
            yield left,m.start('new'),'restartedPredicate'


def review(editor,text,result):
    if (not isinstance(text,str) or result[0]!=text or not 7<=len(text)<=94
            or any(result[1].get(k) for k in base.META) or not HINT.search(text)
            or any(v and 'fallback' in k.lower() for k,v in result[1].items())
            or not hasattr(editor,'heads') or not all(k in editor.heads.text for k in ('turn','dialog'))):
        return result
    from polish19 import LITERAL, CONTRAST, VERSIONS
    from textguard19 import NO_EDIT
    if (any(rx.search(text)for rx in (NO_EDIT,base.prior.RECORD,LITERAL,CONTRAST,VERSIONS,base.respect19.EXACT,
                                      base.literalspan19.EXACT,base.RISK,RISK,LIMIT))
            or base.reported19.retain(text) or base.downstream19.hold(text)):return result
    e=base.Evidence(editor,text)
    offers=list(marked(text,e))
    if not (base.WAIVER.search(text) or re.search(NEVER,text)):
        offers+=list(surface(text,e))
    if len(offers)!=1:return result
    a,b,kind=offers[0]
    if kind!='rescheduled' and base.FORK.search(text):return result
    part=text[a:b]
    if kind!='markedAttribute' and base.NEG.search(part):return result
    y=text[:a]+text[b:]
    if (not base.prior.original(text,y) or base.loss(text,y)
            or any(m[0]not in text for m in base.BAD.finditer(y))
            or any(y.count(mark)!=text.count(mark)for mark in ('吗','？','?','没','未','别','无','禁止'))):
        return result
    return y,dict(explicitRevision=1,spontaneous=1,resumption=1,planType=kind)

