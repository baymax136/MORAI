"""Late self-corrections in explicit mode. All retained arguments are source spans.

Parse two named operands or one repeated predicate with three successive
arguments. A later proposal alone cannot authorize dropping an earlier one.
No acoustic draft or automatic transcription enters this pass.
"""
import re

SEP=r'[，,。]'
FILL=r'[啊哦噢呃嗯哎诶唉]'
CHANGE=r'(?:'+FILL+r'?(?:不对|不|不是|我?说错了|我?记错了|我?弄错了|更正一下|改一下))'
REPEAT=r'(?:'+FILL+r'?(?:又|也|我又|我又给)?(?:不对|说错了|记错了|搞错了|弄反了|错了))'
CHECK=r'(?:我)?(?:刚才|刚|又|再|重新|刚刚)?(?:翻|查|对|数|核实|核对|确定|看|确认)(?:了|过了|到了|一下|清楚了|完了|好了)'
STILL=r'(?:时间|日期|安排|那天)?(?:照旧|不动|没动|不变|没变|不改|不调整|保持不变|还是原来那样)'
DECISION=r'(?:最后|最终|结果|确定|还是|最后还是|就|改成|改为|改到)'
STOP=re.compile(r'选项|接下来|两种|都可以|两份都|先后|另一[笔项个]|再来|来回|也行|几种|商量|征求|能不能|有没有|'
                r'走完|下一站|第二天|再发|然后再|同时|试试|各|分别|另|双方|每|两个|一边|不确定|再看|确认后|可能|'
                r'不要|禁止|不准|不能|别[写改动发转寄问弄删]|切记|留底|记录下|分开|问号|按顺序|第一次|第二次|还要|'
                r'先别|没定|猜|方案[甲乙一二]|提议|同意|了吗|还是要|例子|演|接口|金额|派单|手术|投票|药|买卖|指令')
PERSON=r'(?:[老小阿][一-鿿]|[一-鿿](?:师傅|老师|主任|同学|经理|队长|师兄|师姐|先生|女士))'
ORDINAL=r'(?:[一二三四五六七八九十百零两\d]{1,4})'
DAY=r'(?:(?:星期|礼拜|周)[一二三四五六日天])'
ACT=r'(?:(?:去|要)?(?:提交|整理|安排|练|绘制|取|写|读|上|听|还|修|交|看|接|送|打|买|洗|擦|扫|拖|换|发|搬|做|拍|改|录|回|开|跑|检查|参加|处理|讨论|打扫)[一-鿿]{1,6})'
DIRS=('出发地 起点 始发地 发货地 出发站 起点站 发站 始发站 寄出地'.split(),
      '目的地 终点 到达地 收货地 到达站 终点站 到站 收件地'.split())
ROLES=(('发件人','收件人'),('寄件人','收件人'),('寄件人','取件人'),('发货人','收货人'),
       ('发送人','接收人'),('寄件人','签收人'),('发件人','签收人'),('寄件方','收件方'))
PLACE_RE=re.compile(r'[一-鿿]{2,6}')
BLOCKED=re.compile('发[到往]|来自|从|经过|途经|转车|到达|最后|还是|改|有|再|不|别|后天|还有|也|和|与|或|跟|将|但|经由|你|他|我|她|给|先|错|没|等|而|必须|要是|[这那]里|一共|原来|应该|实际|叫做|未知|待|另外|改过|相反|自己|都|只|读|叫|不是|填|说|写|的是|也去')
NO_NOUN=re.compile('不同|重复|错|新旧|朋友|同学们|小的|大的|我|他|是|你|她|先|别|要|不|过|没|才|的|想|和|而|到|在|了|再|只|比|暂|算|还有|老小|大小|小心|老实|小时|小区|小孩|阿姨|可能|以及|跟|一直|等|应该')
ASSIGN=r'(?:是|填|写|写成|填成|留|选|记为|写上|填上|填的是|写的是)'


def clean_value(word):
    return (PLACE_RE.fullmatch(word) and not BLOCKED.search(word)
            and not re.search(r'取消|原地|照旧|直接|明天|下周|星期|礼拜|哪儿|哪天|周[末一二三四五六日天]|后天|昨天|今日|今天|时间|[后上下午早晚]午|'
                              r'晚上|日期|延后|提早|推迟|另行|重新|延期|延迟|未定|未确|准时|确[定认]|待定|'
                              r'一个|别处|替换|无限|空白|哪[里个]|回程|下一|不限|原点|同上|原址|也许|之后|收货|接收|原件|收件|暂缓|[限只]能|'
                              r'[一二三四五六七八九十](?:[点号年月日天分周]|[一二三四五六七八九十])|错了|经过|[去到]了|来回|改过|了$|[吧呢吗]',word))


def fields(s):
    """One field changes and a different, explicitly named field stays fixed."""
    if not re.search('改成|改为|改到',s):
        return
    parts=re.split(SEP,s)
    if not 3<=len(parts)<=7 or any(not v for v in parts):
        return
    *plan,changed,fixed=parts
    while plan and re.fullmatch('(?:'+CHANGE+'|'+FILL+')',plan[-1]):
        plan.pop()
    if not plan or len(plan)>2:
        return
    edit=re.fullmatch(r'([一-鿿]{2,8}?)(改到|改成|改为)([一-鿿]{2,6})',changed)
    guard=re.fullmatch('([一-鿿]{2,8}?)'+STILL,fixed)
    if not edit or not guard or edit[1]==guard[1]:
        return
    target,new,retained=edit[1],edit[3],guard[1]
    prefix=s[:sum(len(v)+1 for v in plan)-1]
    def replace(old,explicit=False):
        if (old==new or new in prefix or prefix.count(old)!=1 or
                not all(clean_value(v) or (explicit and re.fullmatch(DAY,v)) for v in (old,new))):
            return
        return prefix.replace(old,new,1)+('' if explicit else s[-len(fixed)-1:])
    if len(plan)==1:
        m=re.fullmatch(r'(?:(?:这|本|那)(?:批货物?|趟车|次|班车|次行程|件包裹|趟|张票|单|趟行程)|我们|咱们|我|行李|货物|包裹)?'
                       r'(?:由|从)([一-鿿]{2,6}?)(?:发往|寄往|去往|送往|前往|运往|飞往|开往|到达|飞到|开到|到)([一-鿿]{2,6})',prefix)
        if not m or not all(map(clean_value,m.groups())) or m[1]==m[2]:
            return
        if re.search('中途|经停|再到|经[过由]|转[乘机]|去程|回程|往返|接着|路过|直达|换乘|中转|发车|出发|到[了的就后]|[上下]车|[收寄发]件',prefix):
            return
        if ({target,retained}.intersection(('发货地','寄出地','收货地','收件地')) and
                not re.search('货|[寄运送发]往|包裹|行李',prefix)):
            return
        for i in (0,1):
            if target in DIRS[i] and retained in DIRS[1-i] and m[2-i] not in new and new not in m[2-i]:
                return replace(m[1+i])
        return
    # Allow either enumeration order. Do not reinterpret a reversal as
    # an edit, or a second occurrence of a label as the second endpoint.
    if {target,retained} in [set(pair)for pair in ROLES]:
        if edit[2]=='改到' or not re.fullmatch(PERSON,new) or NO_NOUN.search(new):
            return
        prior={}
        for clause in plan:
            m=re.fullmatch('('+target+'|'+retained+')'+ASSIGN+'('+PERSON+')',clause)
            if not m or NO_NOUN.search(m[2]) or m[1] in prior:return
            prior[m[1]]=m[2]
        if len(set(prior.values()))==2:
            return replace(prior[target],explicit=True)
        return
    if not re.fullmatch(DAY,new):
        return
    days={}
    for clause in plan:
        m=re.fullmatch('('+DAY+')('+ACT+')',clause)
        if not m or m[2] in days or BLOCKED.search(m[2]) or re.search('周|星期|礼拜|计划|以后|之前|完了|明天|需要|安排好|提前',m[2]):
            return
        days[m[2]]=m[1]
    if set(days)=={target,retained} and len(set(days.values()))==2:
        norm=lambda d:'日'if d[-1]=='天'else d[-1]
        if len({norm(d) for d in [*days.values(),new]})==3:
            return replace(days[target],explicit=True)

# A repeated predicate may be omitted once, but all three values must
# match its type. A relative time, a second argument, a different action
# or a forward instruction cannot silently become a discarded value.
PRED=r'(?:发给|转给|交给|寄给|送给|拿给|传给|给|联系|询问|问|找|请|通知|约在|约|叫|去|在|定在|改在|选在|住在|住|走|放到|放在|送到|寄到|发到|开到|停在|运到|前往|去到|到|翻到|打开|看|翻开|读到|选|填|用)'
START=r'(?:请|麻烦|帮我|你帮我|给我|咱|咱们|我们|我|你|大家|请你|记一下我|记一下|这回|这次|那就|今天|明天|这边)?(?:先)?'
SITE=r'(?:[东西南北左右前后正侧][门站楼区排座厅口馆院面]|[一-鿿]{1,4}(?:宿舍|办公室|办事处|仓库|车站|门口|楼下|车库|校区|大厅|广场|车间|中心|酒店|学校|厂区|车场|库房|前台|仓|门|站|楼|区|厅|馆|园|院)|宿舍|办公室|办事处|仓库|前台|车库|车间|车站|大厅|宾馆|酒店|家里|公司|学校|库房|楼下)'
INDEX=r'(?:(?:第)?'+ORDINAL+r'(?:号楼|号门|楼|层|页|行|排|章|列|组|单元|号房|号厅|号线|号口|号桌))'
VALUE='(?:'+INDEX+'|'+SITE+'|'+PERSON+')'
ENDING=r'(?:就行了?|就好|吧|啊|了|好了|[看读找]第?[一二三四五六七八九十]{1,3}[页行段章]|看[左右上下中]{1,2}(?:边|角|间))?'
NAME_VERB=re.compile('发给|转给|交给|寄给|送给|拿给|传给|给|联系|询问|问|找|请|通知|约|叫')
PLACE_VERB=re.compile('去|在|约在|定在|改在|选在|住在|住|走|放到|放在|送到|寄到|发到|开到|停在|运到|前往|去到|到|选')
CHECKED=re.compile(r'(?:'+CHECK+'|等我(?:再)?(?:看|查|核对)(?:一下|一眼)|等一下我'+CHECK+'|等等我'+CHECK+')')
EXPLANATION=r'(?:这会儿?|今天|这两天|现在|刚才|刚刚|明天|那天|星期[一二三四五六日天]|周[一二三四五六日天])?(?:还|也)?(?:请假|休假|出差|调休|不在|没[在空]|不方便|回家|离开|休息|不收件|关着|没开放|没开|关门|锁了|修路|封了|封闭|不开|进不去|没通|在修|不通|太挤|停运|施工|来不了|不接收)(?:着呢|呢|了|的)?'


def category(v):
    idx=re.fullmatch(r'(第)?('+ORDINAL+')(.*)',v)
    if idx and re.fullmatch(INDEX,v):
        if idx[2].startswith(('零','0')) or re.search('两[一二三四五六七八九]|[三四五六七八九][一二三四五六七八九]',idx[2]):
            return
        return ('order',bool(idx[1]),idx[3])
    if NO_NOUN.search(v) or BLOCKED.search(v):
        return
    if re.fullmatch(SITE,v):
        return 'place'
    if re.fullmatch(PERSON,v):
        return 'name'


def accept_tail(tail,values):
    # Only independent, non-conditional continuations. Check that a
    # tail naming an old argument explains why that choice fell through.
    if not tail:return True
    if any(k in tail for k in values):
        return bool(re.fullmatch(re.escape(values[1])+EXPLANATION,tail))
    if re.search(CHANGE+'|'+REPEAT+'|'+DECISION+'|不|没|还|把|却|再|发给|寄给|然后|换|等一下|对了|或者|但|别|其实|说|选|原来|计划|先|记下|两个|确认|问|让|如果|改|第|名字|[是有会]谁|[老小][一-鿿]',tail):
        return False
    return bool(re.fullmatch(r'(?:门口|楼下|外面|里面|路口|原地|到时|门外|那儿|在那里|在那|那边)?(?:等我|等一下|等着|等|见|碰头|集合|见面|等我们)|'
                             r'(?:步行|走楼梯|坐电梯|开车|骑车|坐车)(?:去|来|上去|下来|上来|下去|过去|过来)?|'
                             r'我记串了|我弄混了|我搞混了|我记混了|我看岔了|他来取|她来取|[看读找][左右上下中]{1,2}(?:边|角|间)',tail))


def series(s):
    if not re.search(CHANGE,s) or s.count('。')>1:
        return
    parts=re.split(SEP,s)
    if not 4<=len(parts)<=8 or not all(parts):
        return
    m=re.fullmatch('('+START+')('+PRED+')('+VALUE+')吧?',parts[0])
    if not m:
        return
    pre,verb,old=m.groups()
    kind=category(old)
    if (not kind or kind=='name' and not NAME_VERB.fullmatch(verb)
            or kind=='place' and not PLACE_VERB.fullmatch(verb)):
        return
    if isinstance(kind,tuple):
        valid={'页':'打开 翻到 翻开 看 读到 选', '章':'打开 翻到 翻开 看 读到 选',
               '行':'翻到 看 读到 选', '楼':'住在 住 在 到 去 停在', '层':'住在 住 在 到 去 停在',
               '号楼':'住在 住 在 到 去', '排':'在 选', '号厅':'在 到 去 选'}
        if verb not in valid.get(kind[-1],'').split():return
    def same(a):
        return a==verb or (a in ('约在','定在','选在','改在') and verb in ('约在','定在','选在','改在'))
    alternates=parts[1:]
    clear=bool(re.fullmatch(CHANGE,alternates[0]))
    if clear:alternates.pop(0)
    mid=re.fullmatch(FILL+'?(?:是)?('+PRED+')?('+VALUE+')',alternates.pop(0))
    if (not mid or (mid[1] and not same(mid[1])) or category(mid[2])!=kind
            or mid[2]==old or not alternates):
        return
    middle=mid[2]
    again=seen=False
    reason=''
    if re.fullmatch(REPEAT,alternates[0]):
        again=True
        alternates.pop(0)
    if alternates and re.fullmatch('等下|等会儿?|等一下|等等',alternates[0]):
        alternates.pop(0)
    if alternates and CHECKED.fullmatch(alternates[0]):
        seen=True
        alternates.pop(0)
    elif alternates and clear and re.fullmatch(re.escape(middle)+EXPLANATION,alternates[0]):
        reason=alternates.pop(0)
    if not (1<=len(alternates)<=2 and (clear or (again and seen and isinstance(kind,tuple)))):
        return
    final=re.fullmatch('('+DECISION+')?(?:是)?('+PRED+')?('+VALUE+')('+ENDING+')',alternates[0])
    if not final:return
    choice,last,word,after=final.groups()
    values=(old,middle,word)
    if (len(set(values))!=3 or category(word)!=kind or (last and not same(last))
            or not (seen or again or reason or choice) or not (last or seen)
            or not accept_tail(alternates[1] if len(alternates)==2 else '',values)):
        return
    if choice and not (reason or seen or again):
        # Ordering ("最后") and an either/or question ("还是") can
        # independently be misread as a third replacement.
        if not (last==verb==mid[1] and choice in ('还是','最后还是','改成','改到','改为')
                and len(alternates)==2 and middle in alternates[1]):
            return
    if (after and after.startswith(('看','读','找')) and not (isinstance(kind,tuple) and kind[-1] in ('页','章'))):
        return
    if not reason and len(alternates)==2 and middle in alternates[1] and not choice:
        return
    if kind=='place':
        # Different compass directions may be substituted only with a
        # matching suffix. General locations require all three predicates.
        dirs=[re.fullmatch('[东西南北左右前后正侧].',v) for v in values]
        if any(dirs):
            if not all(dirs) or len({v[-1]for v in values})!=1:return
        elif not (last==verb==mid[1] and verb in ('发到','放到','送到','寄到','运到','放在','住在','停在')):
            return
    if kind=='name' and (not last or len({re.sub('^[老小阿]','',v)for v in values})!=3):return
    prefix=reason+'，' if reason else ''
    if choice in ('最后','最后还是','最终') and pre.endswith('先'):
        pre=pre[:-1]
    keep=choice if choice in ('最后','最终') else ''
    suffix=s[-len(alternates[1])-1:] if len(alternates)==2 else ''
    return prefix+pre+keep+(last or verb)+word+after+suffix


AGENTS=re.compile('|'.join(sorted({v for pair in ROLES for v in pair})))
MODIFY=re.compile('(?:不对|更正|改到|改成|改为|说错|写错|填错|弄反|说反)')


def multiple_roles(text):
    return MODIFY.search(text) and len(AGENTS.findall(text))>1


def select(s):
    if (not 10<=len(s)<=84 or len(re.findall(SEP,s))<2
            or not re.search(r'不对|说错|记错|[，,。][啊哦噢呃嗯哎诶唉]?不[，,是。]|改[为成到]|更正',s)
            or STOP.search(s) or not re.fullmatch('[一-鿿，,。0-9]+',s)):
        return
    new=fields(s)
    if new:return new,'amendedAssignment'
    new=series(s)
    if new:return new,'latestOperand'

