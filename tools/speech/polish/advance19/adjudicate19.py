"""Adjudicate a spoken restart in the explicit preview only.

The projections below use original source offsets. They never infer a
replacement from a previous turn, use test labels or complete a clause
from a vocabulary. Cancel an edit when a premise or condition was lost.
"""
import re
from argument19 import (Evidence,RISK,BAD,FORK,HEAR,NUMBER,NEG,prior,reported19,
                        literalspan19,respect19,downstream19)
from turnspan19 import DIRECT,MULTIPLE,IMPLICIT,REPEAT,NEW,OUT,TRAIL,REASON,CUE
from phonetic13 import clean

PAUSE=r'[，,。]'
FILL=r'(?:[啊哎诶哦呃嗯唉噢][，,]?){0,2}'
NO=r'(?:不是|不对|不|等一下|等下|等等|算了|(?:我)?(?:说错|看错|记错|弄错)了?)'
WITHDRAW=PAUSE+FILL+NO+r'[，,]'+FILL
DELIM=r'(?=[，,。！？?!；;]|$)'
TAIL=r'(?P<tail>(?:[，,。！？?!；;].*)?)'
WAIVER=re.compile(r'不[是对](?:说|吗|么|吧|啊|呀|嘛)|我说的不是|不一定|没定|再说吧|也行|应该都|再选|都[行好用]|'
                  r'不知道|要不然|未必|好像是|选择|备选|原[先来定]|当初|上次说|本来|保[持存留]|之前说|改不改|'
                  r'写着|实际写|逐[条个句段]|一字不|全都|不要动|修改前|两边都|前后都|发言人|说话人|区别|字形|标点|'
                  r'血压|手术|投资|借出|预付|欠款|账户|发货|现金|收钱|多退少补|金额|欠我|他给|代收|定价|付款|紧急|'
                  r'转述|他说|她说|他们说|她们说|你说|有人讲|有人提|先说|然后说|[a-zA-Z+%$<>“”‘’～~…]')
META=('keepRecord','reportedSpeech','verbatim','disputedIntent','keepTerm','keepLiteral','keepIdentity','keepSpeaker')
ENDANGERED=re.compile(r'(?:清点|盘点|检查|查询|核对|复核|查证|检验|看过|看了|问过|问了|确认|查过|查了|数完|算完|'
                       r'看完|清点完|开完|等到|等他|等她|等你|等我|等大家|商量|讨论|沟通|谈完|商定|结清|收齐)'
                       r'(?:[一-鿿]{0,4}?(?:后|以后|完了?|之后|过了?|好了?|之前|才能|再|才|[了的]))?')
MONEY=re.compile(r'每人|每位|每个|均摊|分摊|多退少补|收费|收取|付给|转给|交款|缴纳|到账|借给|退给|转出|还我|买入|卖出')
VALUE=r'[一二三四五六七八九十零〇两百千万0-9]{1,5}'
NUMBERS=re.compile(VALUE)
THEN=re.compile(r'先.{0,11}(?:再|然后|以后|才能|才会|之后|接着)|先后|先是|原来|从前|以前|已经|曾经|正在|[两三]次|一开始')
SHIFT=re.compile(r'刚才|我说错|不对|不是|错了|说反|我口误|等下|等等|等一下|[哎哦呃诶]不|算了|还是|改[为成]|'
                 r'最后|换成|换到|[，,]不[，,]|[呃嗯]|一([个本张件场首次])[二三四五六七八九两]\1|([一-鿿]{2,5})[，,]\2')


# A bare first-person lookup interjection followed by an intermediate
# time and a superseding final decision has no factual result or premise.
# A completed lookup, an object of verification or a conditional never
# qualifies. The upstream edit must already carry the decision verb.
ASIDE=re.compile(
    r'[，,]我(?P<act>核对|检查|查|看|确认|复核)一下[，,]'
    r'(?:周[一二三四五六日天]|星期[一二三四五六日天]|[一二三四五六七八九十0-9]{1,3}点半?)[，,]'
    r'(?:不对|不|说错了)[，,](?P<final>(?:最终|最后)(?:确定|决定|定)[一-鿿0-9]{2,12})(?=[，,。！!]|$)')
def aside(text,y,at):
    if re.search(r'核实后|过后|需要|才[能可行]|如果|等到|等我|之前|先别|还要|以后|之后|除非|是否|等会儿|[？?]',text):
        return False
    return any(m.start('act')==at and m['final'] in y for m in ASIDE.finditer(text))


def loss(text,y):
    """Refuse silent changes to payment sequences and factual checks."""
    if y==text:return False
    if (MONEY.search(text) and len(NUMBERS.findall(text))>=3 and len(NUMBERS.findall(y))<len(NUMBERS.findall(text))):
        return True
    for event in ENDANGERED.finditer(text):
        if event[0] not in y and re.search(r'[，,。](?:哎|诶|呃|哦|嗯|我)?(?:不|等等|等一下|算了|说错|错了|等下)',text):
            if aside(text,y,event.start()):continue
            before=text[:event.start()]
            if re.search(r'[，,。](?:等一下|等下|等等|我|刚才|刚|再|刚刚|先|已经)?(?:我|刚|刚刚|刚才|又|已经|再)?$',before):
                return True
    return False


def edit_reason(text,ev):
    """Keep a stand-alone explanation plus the final request.

    No elided subject may be reconstructed. The surviving clause must
    contain the repeated noun or express an independent obstacle.
    """
    m=re.fullmatch(r'(?P<start>[一-鿿]{2,14})'+WITHDRAW+
                   r'(?P<why>[一-鿿]{3,16})[，,](?P<end>(?:(?:我们|咱们|那就|那|就|所以)?(?:还是|改成|改为|换成)|'
                   r'(?:请|让|叫|找|由|换)[一-鿿])[一-鿿]{1,16})'+TAIL,text)
    if not m or not ev.paired((DIRECT,),.91,.39):return
    start,why,end=m['start'],m['why'],m['end']
    if (re.search(r'他|她|给|让你|他们|顾客|客户|你们|帮|陪|请|告诉|叫我|这[个一份]|[没否不未别无莫]',start)
            or THEN.search(start) or re.search(r'[？?]',text) or not ev.agrees(*m.span('start'),OUT,.4)):
        return
    if not ev.agrees(*m.span('end'),NEW,.37):return
    # A speaker switching the requested person while also explaining why.
    who=re.fullmatch(r'(?:让|请|叫|找|由)(?P<person>小[一-鿿]|老[一-鿿]|[一-鿿]{1,2}(?:哥|姐|老师|师傅))'
                     r'(?P<act>[一-鿿]{2,7}?)(?:吧)?',start)
    if (who and why.startswith(who['person']) and re.search('没|不能|太忙|不在|还在|出差|有事|有课',why)
            and end[0]==start[0] and end.rstrip('吧').endswith(who['act']) and who['person'] not in end
            and not NUMBER.search(start+end)):
        return text[m.start('why'):],'explainedSubject'
    if NUMBER.search(start) and not re.fullmatch(r'(?:(?:今|明|后)天|今晚|今天下午|今天早上)(?:就)?[一-鿿]{1,5}',start):return
    common=re.search(r'(?:试一下|试试|先发|发|使用|用|拿|买|点|试用|走|开|选)([一-鿿]{2,6})$',start)
    stated=common and why.startswith(common[1])
    obstacle=re.search(r'还[没未]|不[够行能好合便稳适通完在开了]|没[法有开完好传带拿]|太[堵慢远近晚贵忙难大小挤高低热冷重多快长短]|来不及|赶不上|下雨|坏了|有点',why)
    if not (obstacle and (stated or re.match(r'(?:(?:今天|明天|晚上|上午|下午|现在|路上|外面|这里|外头|实在|这会儿|刚好|刚刚|时间|网络|天气|材料|文件|资料|附件|地方|车上|车里|家里|那边|人手|路况))',why))):return
    if not (ev.agrees(*m.span('why'),REASON,.15) or stated):return
    subject=re.match(r'我们|咱们|我|你',start)
    lead=subject[0] if subject else ''
    if lead and lead not in end:
        if not end.startswith('还是') or not re.fullmatch(r'(?:我们|咱们|我|你)(?:就|先)?[一-鿿]{1,6}',start):return
        return why+text[m.end('why')]+lead+text[m.start('end'):],'explainedAction'
    if not lead and not re.match(r'(?:(?:今天|明天|后天)(?:就)?|先|要不)?(?:试|用|发|交|去|走|拿|买|点|开|选|做|坐|乘|开车|寄|骑|看|听|打|吃|喝|订|定|办|看|约)',start):return
    return text[m.start('why'):],'explainedConclusion'

def modifier(text,ev):
    """A replacement modifier ending in 的 cannot stand in for its noun."""
    m=re.fullmatch(r'(?P<lead>[一-鿿]{1,14}?)'
                   r'(?P<old>[一-鿿]{1,6})的(?P<noun>[一-鿿]{1,6}?)'
                   r'(?P<verb>换了|换掉|拿来|拿走|收好|带上|带来|挂上|搬来|找来|取来|取走|交上去)?'
                   +WITHDRAW+r'(?:是|要|换成|拿|改成)?(?P<new>[一-鿿]{1,6}的)'+TAIL,text)
    # Use a learned boundary for the left edge. A greedy split after a
    # one-character prefix would silently drop a verb such as "拿".
    if not m or not ev.paired((DIRECT,),.87,.53):return
    a=m.start('noun')-1
    branches=[]
    for p in ev.plans():
        starts=[i for k,i,j in p.groups if k==OUT and i<a<=j]
        if len(starts)!=1:return
        branches.append(starts[0])
    if len(set(branches))>1:return
    i=branches[0]
    lead=text[:i]
    old=text[i:a]
    new=m['new'][:-1]
    noun=m['noun']
    if (not lead or not old or not noun or old==new or len(old)>6 or not re.fullmatch('[一-鿿]+',old)
            or not ev.agrees(*m.span('new'),NEW,.58) or not ev.agrees(*m.span('noun'),TRAIL,.8)
            or not re.search(r'(?:买|拿|用|选|取|带|换|选用|找|预订|订|定|想办|办理|要|借|留|试|看|办|把|租|穿|挑|送|说的是|要的是|想要的|请给我|帮我)(?:一[张套件杯块封种本支只条个份])?$',lead)
            or NEG.search(old+new+lead+noun) or NUMBER.search(noun)
            or re.search(r'和|或者|及|又|也|先|还|旧的|新的|远的|近的|原来|刚才|然后|剩下|别的|第[一二三]',old+new)
            or re.search(r'你|我|他|她|们|另|一样|分别|手机|账户|费用|日期|数字|钱|几点|收款|卡号|姓名|位置|人名',noun)
            or (lead.endswith('把') != bool(m['verb']))):return
    if NUMBER.search(old+new) and not (re.fullmatch(VALUE+r'楼',old) and re.fullmatch(VALUE+r'楼',new)):return
    if (re.search(r'我|你|他|她|它|们|别人|客户|老板|本人|自己',old+new)
            or re.search(r'换成|替换|改为|换做|交给|替我|送到|换到|转到|以前',lead)):return
    if m['verb'] and not re.fullmatch(r'换了|换掉|收好|带上|挂上|搬来|拿来|带来|找来|取来|取走|拿走',m['verb']):return
    if re.match(r'[，,](?:也|还|并且|跟|以及|或者|和|两个|拿来|换成|拿走|换掉)',m['tail']) and not m['tail'].startswith('，还是要'):return
    return lead+m['new']+noun+(m['verb'] or '')+m['tail'],'restoredObject'


def chained(text,ev):
    """Distinguish a counted result from the action used to obtain it."""
    m=re.fullmatch(r'(?P<count>总共|一共|总数|合计|合起来|总计)(?:有|是)?(?P<old>'+VALUE+r'(?P<u>套|杯|个|箱|张|把|条|包|盒|支|桶|件|本|份|袋|组|台|座|辆))'
                   +WITHDRAW+r'(?:是)?(?P<second>'+VALUE+r'(?P=u))[，,](?:等等|等一下|等下|不对|我数错了)[，,]'
                   r'(?P<check>(?:清点|核对|盘点|数|点|算|复核)(?:完|好了|完了|过了|完之后|过之后))(?P<verb>是|有|一共是|总共是)(?P<last>'+VALUE+r'(?P=u))'+TAIL,text)
    if (m and ev.paired((DIRECT,MULTIPLE),.85,.51) and ev.agrees(*m.span('last'),NEW,.83)
            and ev.agrees(*m.span('old'),OUT) and len({m[x] for x in ('old','last','second')})==3):
        return text[m.start('check'):],'verifiedCount'
    # A partial month followed by an expanded date and one correction.
    m=re.fullmatch(r'(?P<lead>[^，,。！？]{1,14}?)(?P<first>'+VALUE+r'月)[，,](?P<old>(?P=first)'
                   +VALUE+r'(?P<u>日|号))'+WITHDRAW+r'(?:是)?(?P<new>'+VALUE+r'月'+VALUE+r'(?P=u))'+TAIL,text)
    if (m and ev.paired((DIRECT,MULTIPLE),.91,.52) and ev.agrees(*m.span('old'),OUT,.76)
            and ev.agrees(*m.span('new'),NEW,.71) and re.search(r'(?:是|定在|约在|选在|放在|安排在|定到|排在|改到|到|就在)$',m['lead'])
            and not re.search(r'从|之前|期间|还有|已经|分别|各自|到时|第一',m['lead']) and not m['new'].startswith(m['first'])):
        return m['lead']+m['new']+m['tail'],'monthRestart'
    # An explicit final decision after a second abandoned variant.
    m=re.fullmatch(r'(?P<action>(?:咱们|我们|这次|我|先|就|准备|打算|要|想){0,3}(?:买|挑|选|用|拿|订|定|做|改用|借|带|租))'
                   r'(?P<a>[一-鿿]{2,7})[，,。]'+FILL+r'(?:不[，,])?(?:换成|改成|改为|换|改用|选|用)(?P<b>[一-鿿]{2,7})'
                   +WITHDRAW+r'(?:最后|最终)(?:还是|就)?(?:选用|选|定|用|拿|买|改成|确定|挑)(?P<c>[一-鿿]{2,7})'+TAIL,text)
    if (m and ev.paired((MULTIPLE,),.89,.61) and ev.agrees(*m.span('a'),OUT) and ev.agrees(*m.span('b'),OUT)
            and ev.agrees(*m.span('c'),NEW) and len({m[k][-1] for k in 'abc'})==1 and len({m[k] for k in 'abc'})==3
            and not (NEG.search(text) or NUMBER.search(text[:m.end('c')]))):
        return m['action']+m['c']+m['tail'],'finalChoice'

# Resumptive anchors, as opposed to "分别给甲、给乙".  All changes
# need a repeated lexical stem or a time slot occupying the same role.
REPEATED=re.compile(r'(?P<stem>[一-鿿]{3,9})[，,](?:呃[，,]?)?(?P=stem)(?P<more>[一-鿿]{2,16})')
JOIN=re.compile(r'的[一-鿿]{1,5}|[一-鿿]{1,5}的[一-鿿]+|[一-鿿]{1,3}(?:打电话|发信息|开会|报名|打招呼|见面|回家|参加|一起|集合)[一-鿿]*')
REENTER=re.compile(r'(?P<first>我们|我|咱们|你们|你|大家)(?P<stumble>[一-鿿]{2,8})[，,]呃[，,]'
                   r'(?P=first)(?P<whole>[一-鿿]{3,20})')
TOPIC=re.compile(r'(?P<old>(?:这个|那个|这些|那些)[一-鿿]{2,5}的话)[，,](?:呃[，,]?){1,3}'
                 r'(?P<new>(?:这个|那个|这些|那些)[一-鿿]{2,5}的话)[，,]')


def restart(text,ev):
    if re.search(r'几个|哪个|分开|每[个次]|一直|各|再[次来]|先后|然后是|再是|一样的|同时|还有|也有|反复|强调|各自|多次|、|……',text):return
    found=[]
    for m in REPEATED.finditer(text):
        stem,more=m['stem'],m['more']
        if (NUMBER.search(stem) or NEG.search(stem) or not JOIN.fullmatch(more)
                or re.match('和|及|也|或|又|再|还|才|都|然后|只是|不过|可是|不是',more)):continue
        left=text[:m.start()]
        # Continued object of one explicit verb, or a continued noun
        # followed by a possessive. No list of standalone alternatives.
        if not (re.fullmatch(r'(?:给|请|跟|让|帮|找|向)[一-鿿]{2,6}',stem)
                and re.search(r'说的是|可以|需要|应该|得|打算|要|就|最好|想|打算|计划|记得|记住|准备|还是|去|先|必须|去请|决定|建议',left[-5:])
                or stem.startswith(('整个','所有的','全体')) and re.search(r'(?:把|将|看|整理|统计|梳理)$',left)
                and re.search(r'的.{1,4}(?:都|整理|找|看|拿|处理|交|放|发送|统计|进行)',more)):continue
        # If both planners see a literal reading, require a real incomplete
        # compound crossing the boundary, not simply an identical noun.
        anchor=stem[-1]+more[0]
        if (not ev.editor.index.words.get(anchor,0)>0
                and not any(ev.editor.index.words.get(stem[-j:]+more[:i],0)>0
                            for j in (1,2) for i in (1,2,3))):continue
        if not ev.paired((IMPLICIT,REPEAT),.80,.48):
            if not (ev.paired((0,),.94,.48) and not re.match('的|是|在|说|就|还|再|又|要|有|也|他|她|我|你',more)
                    and len(more)>3 and not text[:m.start()].endswith(('先给','先说'))):continue
        found.append((left+text[m.end('stem')+1:].lstrip('呃，,'),'compoundResumption'))
    for m in REENTER.finditer(text):
        a,b=m.span('stumble')
        part=m['stumble']
        if (NUMBER.search(part) or NEG.search(part) or re.search('他|她|跟|让|以前|刚才|去年|昨天|上午|早上|每次|将来|都|又|先',part)
                or part[-2:] not in m['whole'] or m['whole'].endswith(part[-2:])):continue
        if not (re.search(r'(?:坐|搭|乘|乘坐|买|拿|看|去|带|用|到|办|做|打)[一-鿿]$',part) and
                re.fullmatch(r'(?:坐|搭|乘|乘坐|买|拿|看|去|带|用|到|办|做|打|过去|过去坐|准备|过去搭|想|去坐|是|就|要|这次|打算|得|先|还是|可以|去买)*[一-鿿]',part)):continue
        at=m['whole'].index(part[-2:])+2
        if not ev.editor.index.words.get(m['whole'][at-1:at+1],0):continue
        if (any(p.mode==IMPLICIT and p.score>=.70 and p.tags[b-1]==OUT
                and p.tags[m.start('whole')+at-1]==NEW for p in ev.plans())
                and all(p.mode in (0,IMPLICIT,REPEAT) for p in ev.plans())):
            found.append((text[:m.start()]+m['first']+text[m.start('whole'):],'abandonedStem'))
    for m in TOPIC.finditer(text):
        if (m['old'][:2]!=m['new'][:2] or m['new']==m['old']
                or NUMBER.search(m['old']+m['new']) or NEG.search(m['old']+m['new'])):continue
        if (not re.match(r'(?:那|我们|就|先|暂时|咱们|还是){1,3}(?:定|这样|先定|看|按|用|选|确定|照|说好)',text[m.end():])
                or not ev.paired((IMPLICIT,),.94,.49)
                or not ev.agrees(*m.span('old'),OUT,.83) or not ev.agrees(*m.span('new'),NEW,.83)):continue
        found.append((text[:m.start()]+text[m.start('new'):],'topicRestart'))
    if len(found)==1:return found[0]

# Preserve an intervening validation instead of dropping it with the
# speaker's cancelled options. Join a whole clause only once.
RECALLED=re.compile(r'[，,。](?P<lead>(?:等我|等你|等他|等她|我|他|她)?(?:刚才|刚刚|刚|又|已经|再)?'
                    r'(?:我|他|她|我们)?(?:看了|看完|看过|确认过|确认了|查了|查过|查询了|核对过|核对了|问过|问了|'
                    r'商量过|讨论过|确认过|盘点过|复核过|清点过|数过|点过)[一-鿿]{0,9}?)(?P<sep>[，,])')
def recall(text,y):
    if clean(y)==clean(text) or len(y)>len(text)-5:return
    choices=[m for m in RECALLED.finditer(text) if m['lead'] not in y]
    if not choices:
        inline=re.search(r'[，,](?P<lead>(?:我)?(?:看了下|查了下|查了一下|核对过|查过|确认过|确认了))是(?P<last>[^，,。！？]{2,14})(?=[，,。！？]|$)',text)
        if (inline and inline['last'] in y and inline['lead'] not in y and re.search(r'说早了|说晚了|说错了|记错了|搞错了|不对',text[:inline.start()])
                and not re.search(r'还没|没有|不确定|如果|要是|再看|不知道|还要|可能|大概|他说|她说|对方|问过|改天|以后|来了再|别的|[?？]',text)):
            return inline['lead']+'，'+y
        return
    if len(choices)!=1:return
    m=choices[0]
    if (not re.search(r'不[对是，,]|[，,](?:哦|哎|诶)不|我说错了|不对',text[:m.start()])
            or re.search(r'不是|或者|可能|不够|才行|待定|没[有过]|再[问看查]|[，,。][？?]|答应|如果|要是',text)
            or re.search(r'财务|钱|金额|医[院疗]|剂量|药|合同|报价|缴费|[：:《》“”]|通知他|交给|住址|发往|禁止|收件',text)
            or re.search(r'不是|不对|[，,](?:不是|哎不)|收回|犹豫|待定',y)
            or not re.match(r'(?:最终|最后|确定|那就|还是|是|决定|所以|定为|交给|选|改为|确认)',text[m.end():])):return
    if re.match('等',m['lead']):
        decision=re.match(r'(?:确定|确认)',text[m.end():])
        if not decision:return
        return m['lead']+m['sep']+decision[0]+y
    if re.search(r'才|就|后|先|前|再|[零一二三四五六七八九十百千0-9]|还是|那个|改成',m['lead']):return
    if '吧' in y and '吧' not in text[m.end():] and y.count('吧')==1:
        if '吧' not in text[:m.start()] or not re.match('是',text[m.end():]):return
        y=re.sub(r'吧(?=[，,。]|$)','',y)
    return m['lead']+m['sep']+y


def aligned_slot(text,ev):
    """Concordant changes to a single activity, slot or mode."""
    if re.search('又要|之前|先后|还想|先去|前后|往返|一共|合计|分别|轮流|以及|还有|计划过|订单|发到|快递|运费|把手|他人|客户|收件|送去|快递|寄给',text):return
    m=re.fullmatch(r'(?P<lead>(?:咱们|我们|我|这次|准备|就|打算|想|决定|比赛|运动会|下周|明天|今天){0,5})'
                   r'(?P<old>(?P<verb>报|报名|参加|选|选择|跑|骑行|走|投|报名参加)'+VALUE+
                   r'(?P<unit>公里|千米|百米|米|公里组|公里赛|公里的|小时的|分钟的))'+WITHDRAW+
                   r'(?P<new>(?P=verb)'+VALUE+r'(?P=unit))'+TAIL,text)
    if (m and m['old']!=m['new'] and ev.paired((DIRECT,),.96,.82)
            and ev.agrees(*m.span('old'),OUT,.97) and ev.agrees(*m.span('new'),NEW,.97)
            and not NUMBER.search(m['lead']) and not NEG.search(m['tail'])):
        return m['lead']+m['new']+m['tail'],'activityLength'
    m=re.fullmatch(r'(?P<lead>(?:我们|咱们|我|下周|明天|今天|下午|晚上|上午|这次|准备|就|打算|想|应该|需要|要){1,5}'
                   r'(?:安排|推荐|买|准备|挑选|选择|举办|选|找|请|带|拿|挑|加|做|编|设置|设计|讲|拿出))'
                   r'(?P<old>一(?P<u>个|本|张|件|场|首|次))(?P<new>[二三四五六七八九两](?P=u))'
                   r'(?P<noun>[一-鿿]{2,7})'+TAIL,text)
    if (m and ev.paired((IMPLICIT,),.97,.69)
            and not re.search(r'一个个|每|组|都|依次|轮|一个接|单|各|来|[队排列]|一次次|顺序|分别|行|摞|份|桌|班|放|出场|拍|齐|[多几]',m['noun']+m['tail'])
            and not re.search('个个|成对|排好|一排|轮流|两两|分组|之前|打算再',text)
            and not NUMBER.search(m['noun'])
            and ev.agrees(*m.span('old'),OUT,.98) and ev.agrees(*m.span('new'),NEW,.98)
            and m['noun'].endswith(('游戏','故事','节目','演讲','活动','笑话','比赛','节目单','节目表','话题','环节','话剧','歌曲','歌谣','童谣','问题','谜语','实验','讲座','故事书','小说'))):
        return m['lead']+text[m.start('new'):],'immediateClassifier'
    m=re.fullmatch(r'(?P<lead>(?:我们|咱们|大家|你们|我|明天|后天|今天|下周|星期[一二三四五六日]|周[一二三四五六日]|上午|下午|晚上|早上){1,4})'
                   r'(?P<old>'+VALUE+r'点(?:半)?)(?P<verb>开会|见面|出发|上课|下课|聚餐|去吃饭|开始|集合|上班|下班|开门|关门)'
                   +WITHDRAW+r'(?:是)?(?P<mid>'+VALUE+r'点(?:半)?)[，,]'+FILL+r'(?:(?:我看|我想)?还是|最终|最后)(?:定在|定|就|选)?'
                   r'(?P<new>'+VALUE+r'点(?:半)?)'+TAIL,text)
    if (m and len({m[k]for k in ('old','mid','new')})==3 and not re.search('或者|改天|问问|行吗|可以吗|航班|车次|票|预约|合同|时间段|会不会|还要|待定|改成|如果|要是|延长|截止|最晚|[？?]',text)
            and ev.paired((MULTIPLE,DIRECT),.92,.51) and ev.agrees(*m.span('old'),OUT,.94)
            and ev.agrees(*m.span('new'),NEW,.94) and ev.agrees(*m.span('verb'),TRAIL,.94)):
        return m['lead']+m['new']+m['verb']+m['tail'],'scheduledEvent'
    m=re.fullmatch(r'(?P<who>(?:我|咱们|我们|你|你们)?(?:跟|和|与)(?:你|你们|他|她|他们|她们|我|大家))'
                   r'(?P<a>视频|语音|文字|电话|在线|当面|线下|线上|远程)(?P<act>聊|聊天|谈|联系|通话|沟通|发消息)'
                   +WITHDRAW+r'(?P<why>[一-鿿]{3,12})[，,](?:换成|改成|改为)(?P<b>视频|语音|文字|电话|在线|当面|线下|线上|远程)'
                   r'(?P<soft>吧|好了|就行|啊|行吗)?'+TAIL,text)
    if (m and m['a']!=m['b'] and ev.paired((DIRECT,),.9,.46) and ev.agrees(*m.span('a'),OUT)
            and ev.agrees(*m.span('b'),NEW) and ev.agrees(*m.span('act'),TRAIL)
            and not re.search('他|你|她|我|他们|不想|不同意|对方|不愿意|不许|转告|通知',m['why'])
            and re.search('信号|网络|网速|声音|环境|线路|画面|太吵|太远|听不|连不|有点卡',m['why'])
            and not (m['act']=='通话' and m['b'] in ('文字','线下','当面'))):
        return m['why']+'，'+m['who']+m['b']+m['act']+(m['soft'] or '')+m['tail'],'sameParticipants'

def review(editor,text,result):
    y,info=result
    if not (isinstance(text,str) and 5<=len(text)<=94 and hasattr(editor,'heads')
            and all(k in editor.heads.text for k in ('turn','dialog'))):
        return result
    if any(info.get(k) for k in META) or any(v and 'fallback' in k.lower() for k,v in info.items()):return result
    from polish19 import LITERAL,CONTRAST,VERSIONS
    from textguard19 import NO_EDIT
    protected=loss(text,y)
    safe=prior.keep(text) if protected else result
    if protected and not any(r.search(text) for r in (prior.RECORD,LITERAL,CONTRAST,VERSIONS,NO_EDIT,WAIVER,respect19.EXACT,literalspan19.EXACT,MONEY)):
        recalled=recall(text,y)
        if recalled and prior.original(text,recalled) and not loss(text,recalled):
            safe=recalled,dict(info,keptVerification=1)
    if not SHIFT.search(text):return safe
    if (any(rule.search(text) for rule in (prior.RECORD,NO_EDIT,LITERAL,CONTRAST,VERSIONS,
                                         respect19.EXACT,literalspan19.EXACT,RISK,WAIVER,FORK))
            or reported19.retain(text) or downstream19.hold(text)):
        return safe
    ev=Evidence(editor,text)
    for fn in (chained,aligned_slot,modifier,edit_reason,restart):
        output=fn(text,ev)
        if not output:continue
        proposal,kind=output
        if (not prior.original(text,proposal) or loss(text,proposal)
                or any(m[0] not in text for m in BAD.finditer(proposal))
                or any(proposal.count(mark)!=text.count(mark) for mark in ('吗','？','?','没','未','别','无','禁止'))
                or proposal==y):
            continue
        return proposal,dict(explicitRevision=1,spontaneous=1,retainedContext=1,planType=kind)
    return safe

