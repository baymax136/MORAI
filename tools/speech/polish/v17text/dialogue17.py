"""Opt-in, deterministic self-correction on the original draft.

Parse only the adjacent repair, never replace a word in later explanations.
Refuse unresolved changes atomically, including chains with an unsafe step.
"""
import re
import spoken17 as grammar
import explicit_release as previous

# Do not consume either clause while recognizing hesitations and parentheticals.
SEP = r'[，,、 \t]{1,4}'
MISTAKE = (r'我?(?:刚才|刚|刚刚|前面)?又?(?:(?:说|算|弄|报|数|看|听|念|讲|写|记|读|打|排|搞)'
           r'(?:岔|混|漏|反|错|颠倒|倒|差|串|花眼|走眼|糊涂)(?:啦|了)?|口误了?|嘴瓢了?)')
HINT = (rf'(?:{MISTAKE}|{grammar.SLIP}|{grammar.FIX}|说反了|不对劲儿?(?=，我说)|说得不对|'
        r'重说(?:一下)?|更准确地说|重新说(?:一遍)?|应该改成|不对(?:不对)?|不是|不不不?|不)')
FILL = rf'(?:{grammar.WAIT}|不好意思|抱歉|对不起|[呃啊哎哦噢欸诶唉嗯嗨呸])'
ASIDE = (rf'(?:{FILL}|{MISTAKE}|我?(?:多|少)(?:数|算|看|记|报)(?:了)?{grammar.NUM}[一-鿿]{{0,3}}|'
         r'我?(?:重新|再|又)?(?:确认|数|算|看|查|核对)了(?:一下|一遍|下))')
REPAIR = re.compile(rf'{SEP}(?:{FILL}[，,、 \t]{{0,3}}){{0,3}}(?P<cue>{HINT}|{grammar.WAIT})'
                    rf'(?:{SEP}{ASIDE}){{0,3}}{SEP}')
DEFER = re.compile('也可能|还没想好|不一定|不确定|我再想想|拿不准|好像|待确认|还没定|再确认|不清楚|未必|'
                   '猜的|还在考虑|先别改|先别动|等通知|有可能|不太确定|没准|也可以|看情况|待核|备选|都算|'
                   '不作数|保留.{0,5}(?:个|项|条|版|种|句|值)|原封|怎么说|转述|照搬|第二种|用来举|'
                   '上次说|有人说|不是让|正在讨论|并不是|是对的|没说错|前后两|都记|都对|并列|另加|都需要|'
                   '也得|后者|前者|密件|私钥|保密|手术|过敏|安全码|签订|转款|公章|发工资|病历|处置|用量')
INTRO = re.compile(r'^(?:确切地说|应该(?:改成|改为|是|为)?|正确的是|其实是|我的意思是|应该要|得是|才是|要改成|'
                   r'改成|更正为|还是|那就|要换成|换成|换为|改为|改回|改到|换到|是|为){0,3}')
QTY = re.compile(rf'(?P<value>(?:{grammar.DEC}|半))\s*(?P<unit>{grammar.UNIT}|{previous.UNITS}|勺|亩|碗|捆|筐|捧|壶|节|段|成|排|幅|碟|篮|扎|包|箱|桶|架|列|盘|壶|把|册|顶|朵|串|匹|袋|把)')
AXIS = {'左':'右','上':'下','东':'西','南':'北','前':'后','里':'外','正':'反','内':'外',
        '左边':'右边','上面':'下面','前面':'后面','左侧':'右侧','上方':'下方','前边':'后边',
        '左面':'右面','内部':'外部','里面':'外面','前排':'后排','左手':'右手','顺时针':'逆时针'}
OPPOSITES = {**{v:k for k,v in AXIS.items()},**AXIS}
RESTART = re.compile('(?:准备|改用|改到|安排在|约在|定在|放在|放到|排在|放到|拿到|换到|移到|只在|'
                     '出发去|出发到|抵达|经过|搭乘|乘坐|选择|准备|练习|学习|选用|打印|预订|预留|'
                     '从|往|朝|向|到|沿|坐|搭|穿|用|选|买|画|订|唱|练|读|听|装|做|订|去|搭|看|种|养|吃|喝|穿|拿|加|添|点|取|租|带|写|放|摆|站|叫|住|借|换|学|弹|吹|拉|跳|寄|走|骑|放|挂)')
ARGUMENT = re.compile('(?P<verb>交给|寄给|送给|递给|请|让|通知|安排|叫|找|麻烦|拜托|联系|提醒|给|由)'
                      '(?P<who>[一-鿿]{2,5}?)(?P<task>(?:负责|帮忙|来|去|帮|主持|检查|准备|接待|整理|拿|买|送|带|交|讲|汇报|签收|打印|代领|参加|处理|核对|取|领|做|浇|开|讲|搬|统计|值班|确认|布置|发言|演示|管|看|收|分|喂|排练)[一-鿿]{0,10})$')
MODIFY = re.compile('(?P<verb>把|将)(?P<noun>[一-鿿]{2,8}?)(?P<act>(?:剪|切|改|调|换|打|移|挪|磨|翻|放|拉|写|画|涂|染|装|放|推|往|向|朝)[一-鿿]{1,7})$')
DIRECT = re.compile('(?:剪|切|改|调|换|打|移|挪|磨|翻|放|拉|写|画|涂|染|装|放|推|往|向|朝)[一-鿿]{1,9}$')
NOUN = re.compile('[一-鿿]{1,10}$')
TAIL = re.compile('(?:才对了?|才是对的|就够了?|才准确|才正确|才行)$')
REJECT_TAIL = re.compile('改口|记错|说错|照旧.*改|也[用去要留买]|要不要|是吗|说的对|等一下|错了|前一种|下一种|不对|原来的|和之前|都可以|也对|还得|可能|不行')


def aligned(before, spoken, cue):
    intro = INTRO.match(spoken)[0]
    after = TAIL.sub('', spoken[len(intro):].strip())
    if (not before or not after or len(before)>64 or len(spoken)>45 or grammar.FILLER.fullmatch(after)
            or grammar.CONFLICT.search(before+spoken) or grammar.NEG.search(before+after)
            or REJECT_TAIL.search(after) or (grammar.NEW_CLAUSE.match(after) and not before.startswith(after[:2]))):
        return
    weak = bool(re.fullmatch(grammar.WAIT,cue)) and not intro
    # Preserve the reference landmark when only the relative position is repeated.
    if not weak and (location := previous.frame(before,after)):
        return location
    for d, opposite in OPPOSITES.items():
        if before.endswith(d) and after.endswith(opposite):
            lead = after[:-len(opposite)]
            if len(d)>=2 and (not lead or lead in ('排在','在','放在','放到','移到','摆在','挪到','靠','站在','坐在')) and lead in before:
                return before[:-len(d)]+opposite
    old, new = list(QTY.finditer(before)), QTY.search(after)
    if new and len(old)==1 and old[0]['unit']==new['unit']:
        slot = old[0]
        restart = after[:new.start()]
        suffix = after[new.end():]
        if (not restart or restart in ('来','改要','要') or before[:slot.start()].endswith(restart)):
            if not suffix or suffix==before[slot.end():]:
                return before[:slot.start()]+new[0]+before[slot.end():]
    if weak:
        return
    # Correct a participant without discarding the associated predicate.
    who = ARGUMENT.search(before)
    if who:
        person = after.removeprefix(who['verb'])
        for size in range(min(len(who['task']),len(person)-2),0,-1):
            if person.endswith(who['task'][:size]):
                person=person[:-size]
                break
        if (2<=len(person)<=5 and NOUN.fullmatch(person) and not grammar.NUMERIC.search(person)
                and (after!=person or intro or re.fullmatch(previous.NAME,person))
                and not grammar.ACTION.match(person) and previous.same_title(person,who['who'])
                and not grammar.ROLE.search(person)
                and (len(person)<=3 or re.fullmatch(previous.NAME,person))):
            return before[:who.start('who')]+person+who['task']
    obj = MODIFY.search(before)
    if obj and DIRECT.fullmatch(after) and not grammar.NUMERIC.search(obj['act']):
        return before[:obj.start('act')]+after
    if not new and len(old)==1 and intro and NOUN.fullmatch(after):
        value = before[old[0].end():]
        if NOUN.fullmatch(value) and not grammar.NUMERIC.search(after+value) and not grammar.ACTION.match(after):
            return before[:old[0].end()]+after
    # The same actor, action and measure can be restarted with a different object.
    k = 0
    while k<min(len(after),len(before)) and after[k]==before[k]:
        k += 1
    if (k>=3 and k<len(before) and k<len(after) and (RESTART.search(before[:k]) or QTY.search(before[:k]))
            and not grammar.NUMERIC.search(before[k:]+after[k:]) and not grammar.ROLE.search(before[k:])):
        return after
    if lead := RESTART.match(after):
        word = lead[0]
        if before.count(word)==1:
            i = before.index(word)
            x,y = before[i+len(word):],after[len(word):]
            if (NOUN.fullmatch(x) and NOUN.fullmatch(y) and not grammar.ROLE.search(x+y)
                    and not grammar.GIVING.search(x+y) and len(x)<=len(y)+2 and
                    (not grammar.NUMERIC.search(x+y) or (x.startswith('第') and y.startswith(('第','最后')) and x[-1]==y[-1]))
                    and (len(x)>=2 and len(y)>=2 or x[-1]==y[-1])):
                if word in ('从','沿','到','向','朝','往') and len(x)>len(y) and x[-1]!=y[-1]:
                    return
                return before[:i]+after
    if (intro or cue not in ('不','不是')) and '是' in before and NOUN.fullmatch(after):
        left, slot = before.rsplit('是',1)
        if (2<=len(slot)<=9 and not grammar.NUMERIC.search(slot+after)
                and not grammar.ROLE.search(slot+after) and not grammar.ACTION.match(after)):
            return left+'是'+after


def step(before,spoken,cue):
    value = aligned(before,spoken,cue)
    if not value:
        simple = TAIL.sub('',spoken)
        if simple.startswith('得是'):
            simple=simple[1:]
        tag = cue if re.fullmatch(grammar.WAIT,cue) or '收回' in cue else ('我说反了' if '反' in cue else '我说错了')
        segment = before+'，'+tag+'，'+simple
        value = previous.resolve(segment)
        if value==segment or grammar.BREAK.search(value):
            return
    if value!=before and grammar.PRONOUN.findall(value)==grammar.PRONOUN.findall(before):
        return value


def resolve(text):
    if (not 5<=len(text)<=256 or grammar.BLOCK.search(text) or DEFER.search(text)
            or previous.REVIEW.search(text.replace('才是',''))):
        return text
    src = text
    edits = 0
    while edits<4:
        marker = REPAIR.search(src)
        if not marker:
            break
        prefix, rest = src[:marker.start()], src[marker.end():]
        before = grammar.BREAK.split(prefix)[-1].strip()
        spoken = grammar.BREAK.split(rest,1)[0].strip()
        if not before or not spoken:
            return text
        value = step(before,spoken,marker['cue'])
        if not value:
            return previous.resolve(text) if edits==0 and not REPAIR.search(rest) else text
        src = prefix[:prefix.rfind(before)]+value+rest[len(spoken):]
        edits+=1
    if not edits:
        return previous.resolve(text)
    return text if grammar.CUE.search(src) or REPAIR.search(src) else src


def revise(editor,text):
    value=resolve(text)
    if value!=text:
        return value,dict(explicitRevision=1)
    if DEFER.search(text) or REPAIR.search(text) or grammar.CUE.search(text) or previous.ASIDE.search(text) or grammar.BLOCK.search(text):
        return text,dict(revisionDeferred=1)
    return editor.analyze(text,faithful=True)

