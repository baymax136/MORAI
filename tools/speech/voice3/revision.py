"""Detect corrections in short utterances and validate the final roles and amounts."""
from collections import Counter
import re
from clocks import DATE, CLOCK, DELAY, Schedule, daykey, clocks
from facts import QUANTITY, inspect
from notation import NUMBER, compact, number

PROMPT="""将听写文本中的自我纠正合并，写出说话人最终要说的原句。直接输出整理后的文字，别回答、解释或加标题。保留第一人称、细节、时间、数量、条件和未更改的其他内容。只删除被明确替代的旧信息、犹豫词和纠正过程。原话是问题时保留问题。不要擅自新增、改写或总结。
例：明天送两箱水，啊不，三箱，送到前台。→ 明天送三箱水到前台。
例：小林煮面，小张做汤。面条换我来煮。→ 我煮面，小张做汤。
例：我带伞你带帽子，说反了，你带伞我带帽子。→ 你带伞，我带帽子。"""
# Require something both before and after the repair. A quoted "不对",
# an unaccepted suggestion or a described contrast is not a new instruction.
ANCHOR=re.compile(r'[零一二三四五六七八九十两\d]{1,5}(?:个|把|张|箱|桶|卷|袋|位|份|件|点|分|楼|号|杯|瓶|次|天|间|台|套|本|辆|组|场|排|种|米)')
SEPARATE=re.compile(r'同时|此外|另有|分别|还有|其中|里面|剩下|其他|各[有买开订发拿]|另外一|还有一|原有|原来那')
LINK=re.compile(r'反了|错了|纠正|更正|不[对是]|算了|口误|改|还是|最后|最终|换|调整|[，。](?:呃|哦|啊|哎|嗯)[，。]')
LINGER=re.compile(r'我说反了|说错了|改口|我记错|[，。](?:哦|啊|呃)?不对[，。]|还是改成|刚才说|等一下[，。]')
ARTICLES=re.compile(r'名叫|原话|原文|把这句话|下面这句话|别回答|叫作|写作|我看[了看]{0,2}[^，。]{0,5}不对|有点不对|哪儿不对|好像不对|不对劲')
EXTRA_UNIT=re.compile(rf'({NUMBER})\s*(把|卷|袋|桶|瓶|排|本)')


# Short utterances need a local replacement signal. A repeated participant
# may identify which clause to revise even with an implied subject.
EXPLICIT=re.compile(
    r'我说的[^，。]{1,7}不对|[说报听记写弄搞]错了|说反了|搞反了|记反了|颠倒了|我?口误|[，。]重说|说颠倒|'
    r'我没说清楚|我想起来了|更正|纠正一下|撤回|收回这[个句话]|这[个句话]收回|上一句|最后[改定]|'
    r'对调|互换|交换一下|我们.{0,3}换一下|[顺前]序?反了|后(?:面那个|半句|一句).{0,8}[改换]|'
    r'换(?:成|到|为)|换[我你他她小老阿]|改为由|改成由|改回|换成[一-鿿]来|的人[改换]|[一-鿿]改(?:给|带|去|坐|用|拿|喝|穿|接|到|写|换|走|买|送|成|由|为|[拍读听演唱]|[周一二三四五六七八九十\d])|改一下[，。]|'
    r'准确地说|应该是|应该说|[，。][^，。]{1,12}才对[，。]|说错[^，。]{1,5}[，。]|顺序.{0,4}换一下|最后敲定|'
    r'[，。][^，。]{1,6}换(?!一|个|套|上|下|班|衣|鞋|来|走|回|乘|好|新)[一-鿿]{2,5}[，。]|[，。](?:最后|又|再)?挪(?:到|周|明|下)|[，。](?:等一?下|等会儿)[，。].{0,8}(?:要留|换|还是|取消|改变)|'
    r'([一-鿿]{1,4})的不要[，。].{1,8}的留|[，。]不要[一二三四五六七八九十两\d].{0,4}[，。]|'
    r'[，。]不对[，。]|[，。](?:呃|哎|哦|啊)[，。]第[一二三四五六七八九十两\d]')
BOUNDARY=re.compile(
    r'[，。；！, ](?:噢|啊|哦|呃|嗯|哎|诶|唉)?(?:不|不是|不对|错了|算了|反了|改口|改下|重来|说错了|还是改|我重说)[，。！, ]|'
    r'[，。](?:啊|哦|呃|嗯|哎|唉)?不是[^，。]{1,9}[，](?:是|[第一二三四五六七八九十两]|应该|改|叫|换)|'
    r'[，。](?:哎|啊|哦|唉|嗯)?(?:改(?:成|为|到|去|由)?|换成|还是改|另改)(?!造|变|进|革|装|善|小|大|过|正)|'
    r'[，。]最后(?:还是|确定|就|要|[一二三四五六七八九十两\d]{1,3}(?:份|人|件|个|张|台|箱|条|桶|瓶|杯))|'
    r'[，。](?:呃|噢|哎|啊|哦|嗯)[，。](?:还是|再|改)|[，。]用[^，。]{1,10}替换')
INDIRECT=re.compile(r'我没说过|请保留|别改|先不改|不要改|别把|没有说错|没有说反|没有改|没改|没有同意|没同意|不想改|'
                    r'说错了吗|说反了吗|算了[吗么]|这[句个]话|你(?:说|觉得|认为)|别人说|她说|他说|有人说|有人建议|有人提议|据说|'
                    r'打算改|建议改|不行再|换成.+也可以|要不要|保持原样|先问问|问一下|改个说法|请问|好像不对|如果我说|引用|以前|后来改变|[一-鿿]说改|改成了|还没答应|就改|以前用|'
                    r'后来换|换成了|我想问|再换成|原[本定].{1,12}(?:今天|版本|今日|[一-鿿]版).{0,5}改|[上前]半.{0,16}[下后]半|先.{1,12}再换|听到.{0,7}说|不是说|别回答|同一个人|不是要改')


def requested(text):
    size=len(compact(text))
    if not 6<=size<=54 or ARTICLES.search(text) or (DELAY.search(text) and not re.search("说错|口误|不对[，。]",text)):
        return False
    if INDIRECT.search(text) or re.search('最后验收|调模型|还在询价|最后还是|这句收回|保留原|职位|客户|倒是|禁止|逐字|号教室|会议室|发给.{0,6}组',text):
        return False
    if re.search(r'^[^，。]{0,2}(?:啊|哦)?不[，。]',text):return False
    strong=EXPLICIT.search(text)
    if strong and '才对' in strong[0]:
        before,after=text[:strong.start()],strong[0]
        if sum((Counter(compact(before)) & Counter(compact(after))).values())<2:return False
    if strong and compact(text[:strong.start()]) and len(compact(text[strong.start():]))>=3:
        if not re.search('是否|怎么|为什么|[?？]|不对劲|不确定|或者|原话',text):
            return True
    if re.search('算了[，。].{0,14}只问',text):return True
    if re.search('只问|能不能|[?？]|假如|如果|尚未|也许|要是|不一定|可能|原话|假设|才可以|自己说|我没说',text):
        return False
    cue=BOUNDARY.search(text)
    if cue and compact(text[:cue.start()]) and len(compact(text[cue.start():]))>=3:
        if re.search(r'最后一个(?![，。；！])',cue[0]+text[cue.end():cue.end()+1]):return False
        if re.search('还是|换成|改|还没到|不对|不是|算了',cue[0]) or not text[cue.end():].startswith('不'):
            return True
    echo=re.search(r'[，。](?:哦|诶|呃|唉|啊)?不是([^，。]{1,8})[，。]',text)
    if echo and echo[1] in text[:echo.start()]:return True
    for m in re.finditer(r'[。，](?:等一?下|刚才|哎|呃|啊|嗯|哦|就说|我想想|应该说)[，。]',text):
        a,b=compact(text[:m.start()]),compact(text[m.end():])
        if min(len(a),len(b))<2:continue
        if len(a)>=5 and len(b)>=5 and sum((Counter(a)&Counter(b)).values())>=min(len(a),len(b))*.65:
            return True
        if DATE.search(a) and DATE.search(b) or any(z[-1]==k[-1] for z in ANCHOR.findall(a) for k in ANCHOR.findall(b)):
            return True
        if re.search('不用|不要|改|去掉|重来|换|不了|算了|撤回',b):return True
    return False


# A filler followed by a number and an ordinal such as “最后一个” are
# common in uninterrupted speech. A typed draft can carry deliberately
# placed punctuation. Live ASR invents the punctuation, so demand more.
STRONG=re.compile(r'(?:先后|顺序|方向|顺序说|前后|位置)(?:弄|搞|写|说)?反了|说[反错]了|报错了|我记错|颠倒了|口误|改口|搞错了|(?:最后|最终)(?:定在|确定|决定|还是)|[这那]句收回|'
                  r'改[成到为由穿]|改一下|换成|纠正|更正|我重说|不是[^，。]{1,12}[，。]是|'
                  r'替换|[，。]改(?:周|星期|明天|后天)|(?:刚才|上面).{1,8}不对')


def spoken_change(text):
    if STRONG.search(text):return True
    # A bare “不” can be a restart or the first half of a prohibition.
    match=re.search(r'[，。；！, ](?:哎|啊|哦|嗯|噢)?(?:不对|不是|错了|算了|反了|不|等一下|应该说)[，。！, ]',text)
    if not match:return False
    left,right=text[:match.start()],text[match.end():]
    if not left or not right or right.startswith(('不','算了','等一下')):return False
    first={m[0][-1] for m in ANCHOR.finditer(left)}
    second={m[0][-1] for m in ANCHOR.finditer(right)}
    if first&second or DATE.search(left) and DATE.search(right):
        return True
    # Repeat the affected action or subject on both sides of a correction.
    actions=re.compile(r'买|带|去|拿|要|订|定|交给|通知|负责|换|取消|保留|打开|关闭|先|再|发给|写|选|找|叫|坐|喝|吃')
    if set(actions.findall(left)) & set(actions.findall(right)):
        return True
    return bool(re.search('不对|反了|错了',match[0]) and len(compact(right))>=3)


def reassign(text,terms=()):
    """Substitute an owner only for an unqualified, unique task assignment.

    Reject any nonterminal reassignment, hedge, nested list or repeated task.
    Preserve every other clause verbatim and do not infer a reciprocal swap.
    """
    if len(text)>160 or INDIRECT.search(text) or re.search('假如|要是|可能|如果|或者|同意|是否|未定|建议|[?？]|不要|先不|别|不能|能否|考虑|建议|好像|据说|希望|认为|原来|目前|暂定|尝试|先让|原先|之前|本来|昨天|去年|已经|已由|除非|虽然|但是|其实',text):
        return None
    from facts import ROLE
    from notation import PERSON
    pattern=rf'[，,。；\n]+(?P<task>{ROLE})(?:工作|的人|的)?(?:换成|改成|改由|换为|交给)(?P<new>{PERSON}|我|你)(?:来|负责|来负责)?[。！ ]*$'
    after=re.search(pattern,text)
    if not after:return None
    before=text[:after.start()]
    task=after['task']
    if before.count(task)!=1 or re.search('换成|改成|改由|改为|改到|换为|交给|不对|错了|说反',before):return None
    first=re.search(rf'(?:^|[，,。；\n])(?P<old>{PERSON}|我|你)(?:来)?负责'+task+r'(?=[，,。；\n]|$)',before)
    if not first or first['old']==after['new']:return None
    result=before[:first.start('old')]+after['new']+before[first.end('old'):]+'。'
    if any(text.count(t)!=result.count(t) for t in terms):return None
    return result


def sequence(matches,source,keys):
    # A replacement must be explicitly linked to each superseded value.
    # Require a single resolved target and no parallel bookings.
    if len(matches)<2 or len(set(keys))==1:
        return False
    if len(matches)>4 or SEPARATE.search(source):return False
    if not LINK.search(source[matches[0].end():matches[-1].start()]):return False
    if len(matches)>2 and not re.search('最终|最后|还是|不是|改[为成到]?|就定',source):
        return False
    return True


def reduce_anchors(source,candidate):
    mask=set()
    def supersede(items,keys,chosen):
        if not sequence(items,source,keys) or set(chosen)!={keys[-1]}:return
        for m,key in zip(items,keys):
            if key!=keys[-1]:mask.update(range(m.start(),m.end()))

    times=list(CLOCK.finditer(source))
    parsed=clocks(source)
    if len(parsed)==len(times) and len(times)>1:
        # Carry a unique day period only when the final value is otherwise bare.
        periods={c.period for c in parsed if c.period}
        if len(periods)<=1:
            if periods and not any(c.period in periods for c in clocks(candidate)):
                return source
            supersede(times,[c.minutes%720 for c in parsed],[c.minutes%720 for c in clocks(candidate)])
    days=list(DATE.finditer(source))
    supersede(days,[daykey(d[0]) for d in days],[daykey(d[0]) for d in DATE.finditer(candidate)])
    for rx in (QUANTITY,EXTRA_UNIT):
        seq=list(rx.finditer(source))
        for unit in {m[2] for m in seq}:
            items=[m for m in seq if m[2]==unit]
            if unit in ('楼','层','号') and re.search('同一层|同层|上午.{0,30}下午',source):continue
            supersede(items,[number(m[1]) for m in items],
                      [number(m[1]) for m in rx.finditer(candidate) if m[2]==unit])
    return ''.join(c for i,c in enumerate(source) if i not in mask)


def evidence(source,candidate):
    t=source
    # Remove only an explicit restatement of something the speaker rejected.
    echo=re.search(r'[，。](?:哦|哎|啊|噢)?不是([^，。；]{1,9})[，。](?:是|要|应该|改|换|第)',t)
    if echo and echo[1] in t[:echo.start()]:
        t=t[:echo.start()]+'，纠正'+t[echo.end(1):]
    t=reduce_anchors(t,candidate)
    if '不是' in t:
        # Only cancel an explicit echo, such as X，不是 X，是 Y。
        for m in re.finditer(r'不是([^。；，]{1,9})(?=[，。](?:是|要|应该|改|换|第))',t):
            if m[1] in t[:m.start()] and m[1] not in candidate:
                t=t[:m.start()]+t[m.end():]
                break
    t=re.sub(r'([，。])(?:噢|哦|啊|哎)?不是[，。]',r'\1',t)
    t=re.sub(r'([，。])(?:呃|嗯|哦|啊|哎)?(?:口误|我说反了|反了|我记错了|说错了|我说错了|更正一下|纠正一下|不对|错了|我想起来了)[，。]',r'\1',t)
    return t


RESTART=re.compile(
    r'(?P<sep>[，。；！, ])(?:啊|嗯|呃|哎|噢|哦)?'
    r'(?P<signal>不对|不|我说反了|说错了|我说错了|反了|口误|更正一下|重新说|重说|收回这句)[，。！, ]+')
PERSONAL=r'(?:[小老阿][一-鿿]|[一-鿿](?:老师|经理|主任|姐|哥))'
OWNER=re.compile(rf'(?P<name>{PERSONAL})[的]?\s*(?P<n>{NUMBER})\s*(?P<unit>张|份|件|箱|辆|个|支|把|桶|袋|瓶|套|杯|本|条)')


def restore_scope(source,candidate):
    """Copy only a unique introductory time qualifier or ordering topic."""
    start=re.match(r'^(晚点|晚些时候|过一会儿|稍后|待会儿|出门时|到家时|出发前|回来后|出发时|到站时)',source)
    if start and start[0] not in candidate and re.search('还是|我说反了|不对|顺序|改[为成]',source):
        if not re.search('马上|现在|立刻|以后|明天|今天|稍后|先别|改时间|时间改|到时|过会|一会儿|回头|晚点|晚些|尽快|[点时分]',candidate):
            candidate=start[0]+candidate
    title=re.match('^([一-鿿]{1,6}顺序)(?:是|为)',source)
    if (title and title[1] not in candidate and
            re.search('先|在前|第一个',candidate) and re.search('后|第二个',candidate)):
        candidate=title[0]+candidate
    return candidate


def restated(source,candidate):
    """An entire clause re-spoken after an explicit correction can replace
    the old clause. Require exact ASR support for the whole resulting line,
    and shared action/context on both sides of the changed span.
    """
    hits=list(RESTART.finditer(source))
    if len(hits)!=1 or re.search('禁止|严禁|绝不能|条件|如果|除非|唯一|不要发|别发|保密|不能公开|必须|不得|通知|合同|付款|客户|转账',source):
        return None
    m=hits[0]
    before=source[:m.start()].strip('，。！, ')
    after=source[m.end():].strip('，。！, ')
    if (re.search('[。！？；，, ]',before+after) or min(len(after),len(before))<4
            or compact(after)!=compact(candidate)):return None
    if re.search('还有|也要|另外|一并|并且|再加|后面|第二|改成|同样|此外',after):return None
    a,b=compact(before),compact(after)
    if a==b:return None
    left=right=0
    while left<min(len(a),len(b)) and a[left]==b[left]:left+=1
    while right<min(len(a),len(b))-left and a[-right-1]==b[-right-1]:right+=1
    base=a[:left]+a[len(a)-right:]
    x,y=a[left:len(a)-right],b[left:len(b)-right]
    if not x or not y:
        # Do not silently publish a truncated prefix instead of a correction.
        return None
    if (left>=1 and right>=1 and len(base)>=3 and max(len(x),len(y))<=6
            and not re.search('还|顺便|先|另外|同时|而且|并且|必须|不|别|没|才|只',x+y)):
        return after
    if m['signal'] in ('说错了','我说错了','我说反了','收回这句','反了'):
        unnegated=re.sub('不要|先别|别','',a)
        if len(unnegated)>=4 and unnegated!=a and b in (unnegated,unnegated+'一下'):
            return after
    return None


def changed_owner(source,candidate):
    old=list(OWNER.finditer(source))
    if len({m['name'] for m in old})<2:return False
    changed={m['name']:m for m in OWNER.finditer(candidate)}
    for m in old:
        n=changed.get(m['name'])
        if n and m['unit']==n['unit'] and number(m['n'])!=number(n['n']):
            # With several recipients a bare new amount cannot migrate to
            # the closest person. The person must also occur in the revision.
            later=source[m.end():]
            if m['name'] not in later:return True
    return False


def assignment_warning(source,candidate):
    """Reject a newly invented pairing between a known actor and object."""
    rx=re.compile(rf'(?:^|[，。；, ]|让|由)({PERSONAL}|我|你)(?:负责|帮忙|来|去)?'
                  r'(录制|拍摄|拿|录|送|买|搬|带|借给|准备|写|打印|提交|收集|领取|接|管理|通知)'
                  r'([一-鿿]{1,8})(?=[，。；, ]|$)')
    pairs=[m.groups() for m in rx.finditer(source)]
    if len(pairs)<2:return ''
    for who,verb,obj in (m.groups() for m in rx.finditer(candidate)):
        if (who,verb,obj) in pairs:continue
        if any(v==verb and t==obj and p!=who for p,v,t in pairs):
            # Reverse word order is common: “盒子让小王拿” is evidence
            # for the same pair, but a distant unrelated mention is not.
            if not re.search(re.escape(obj)+r'(?:改|就|再)?(?:让|由|交给)'+re.escape(who)+
                             r'(?:来|负责)?'+re.escape(verb),source):
                return '未能核实人物和任务'
    if re.search(r'也让(?:我|你|他|她)|换成(?:我|你|他|她)[来做]',candidate) and any(
            all(x in candidate for x in t) for t in pairs):
        return '还有两种负责人说法'
    return ''


def validate(source,candidate,terms):
    if not candidate or LINGER.search(candidate) or compact(source)==compact(candidate):
        return '改口没有合并'
    if changed_owner(source,candidate):return '人员与数量的对应有变化'
    if re.search('算上|计入|包括|算入|另加|不含|扣除',source) and not re.search('包括|算上|算入|计入|另加|包含|含|扣除|加上|除去',candidate):
        return '合计所含的范围可能有变化'
    warning=assignment_warning(source,candidate)
    if warning:return warning
    if re.search(r'(?:去掉|删掉|删除|取消)',source) and not re.search(r'去掉|删|取消|不再|不留|不用|不要',candidate):
        if re.search('保留|留下|仍然|照旧|只留',source):
            return '删除与保留的范围需确认'
    if re.search(r'不要了.{0,16}要的|不要的是|要的.{0,12}不要的',source):
        if '不要了' in candidate and '要的' in candidate:return '前后要求仍有冲突'
    if re.search(r'只用|只需|只要|只让',source) and not re.search(r'只|仅',candidate):
        return '原来的范围限制没有保留'
    if re.search(r'[，。](?:哎|呃|嗯|啊|哦)[，。]',source):
        parts=re.split(r'[，。](?:哎|呃|嗯|啊|哦)[，。]',source)
        if len(parts)==2 and compact(parts[0])==compact(candidate) and compact(parts[0])!=compact(parts[1]):
            return '后半句的改口可能被忽略'
    a,b=compact(source),compact(candidate)
    if len(b)<max(3,len(a)*.25) or len(b)>len(a)+3:
        return '改写幅度过大'
    if len(list((Counter(b)-Counter(a)).elements()))>min(3,max(1,len(b)//6)):
        return '改口引入了新说法'
    if re.search('别删|不要删|不能删|不准删|不删除|禁止删除|先不删',source) and not re.search('别删|不要删|不能删|不准删|不删除|禁止删除|先不删',candidate):
        return '保留禁止删除的限制'
    if re.search('共|总计|合计|一共',candidate) and not re.search('共|总计|合计|一共',source):
        return '不能补充未口述的合计'
    if re.search('先.{1,8}再.{1,8}[，。].{0,2}先.{1,8}再',candidate):
        return '有两种执行顺序'
    t=restated(source,candidate) or evidence(source,candidate)
    if '这句不要' in t and re.search(r'算了[，。]这句不要[，。]',t):
        t=t.replace('这句不要','这句收回')
    if re.search(r'[，。](?:呃|啊)?我想想[，。]',t):
        t=re.sub(r'[，。](?:呃|啊)?我想想[，。]','，',t)
    for m in EXTRA_UNIT.finditer(t):
        if not any(m[2]==n[2] and number(m[1])==number(n[1]) for n in EXTRA_UNIT.finditer(candidate)):
            return '数量未能核实'
    for m in EXTRA_UNIT.finditer(candidate):
        if not any(m[2]==n[2] and number(m[1])==number(n[1]) for n in EXTRA_UNIT.finditer(source)):
            return '数量有变化'
    return inspect(t,candidate,Schedule(t),terms,brief=True)
