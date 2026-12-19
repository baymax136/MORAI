"""Conservative scope checks for spontaneous self-correction in preview.

Preserve the complete reason for a change, including its original date.
Do not let a date attached to a speech verb become the subject of a
correction. A rejected proposal leaves the complete utterance intact.
"""
from collections import Counter
import re
from audio18 import clean
from restate19 import frame,pair
from layered19 import consistent
from scope19 import DAY,CLOCK,PERIOD
from clauses19 import FILL,MODIFIERS

STOP='，,。；;！! '
CUT='['+STOP+']{1,3}'
SEP=re.compile(CUT)
DISCOURSE='['+FILL+'噢欸呀]{0,3}'
LEAD=DISCOURSE+'(?:'+CUT+')?'
NUM=r'(?:[一二三四五六七八九十百两零〇]{1,6}|[0-9]{1,3})'
UNIT=r'(?:人|位|名|台|套|张|件|项|份|棵|只|瓶|桶|盒|把|本|支|次|条|辆|箱|间|个|所|天|周|年|班|组|日|号|楼|层|点|秒钟|小时|分钟|米|公里|厘米|千米|碗|双|杯|袋|桌|家|包|页|字)'
QUANTITY=NUM+UNIT
NEGATOR=re.compile('不要|不再|拒绝|不能|不许|没[有去来]|别[去来拿把]|尚未|除非|不一定|不需要|并不|没法|不行|不想|未必|不用|避免')
STATUS=re.compile('模拟|演示|可以吗|反问|原话|教材|引用|读一遍|读两遍|故意|台词|对话|复述|说一遍试试|别人|个人说|打比方|例如|比如|提问|'
                  '还没定|拿不准|说不准|没想好|不确定|不一定|听说|根本|如果|要是|万一|除非|假如|之一|先别|两种|'
                  '应该问|或者|到底|怎么说|是吗|(?<!不)对不对|不对吗|没说错|那时候我说|转述|逐字|保留|[？?：:\\n“”「」《》]')
# The date is an adjunct of 说错, not the thing being corrected.
WHEN=r'(?:'+DAY+r'|[今昨明前]晚|那天|当天|上周|前几天|昨天晚上|上次|去年|当时)'
MISTAKE=re.compile(r'^(?:[嗯哦对啊是好 ，。；,;]{0,9})(?:是|对|怪|因为|可能|其实)?(?:我|你|他|她|咱)?(?:们)?(?:在|就|也|又)?'
                   r'(?:啊|哦|嗯|对|是)?(?:'+WHEN+r')(?:我|你|他|她)?(?:的确|就|又|也|给)?(?:记|看|写|念|弄|算|听|搞|讲|说)错了?'
                   r'(?=[，,。；;！! ]|$)')
# A pasted statement with two independent topics may otherwise be
# partially consolidated even when a later repair is still pending.
UNRESOLVED=re.compile(r'(?:^|[，,。；; ])'+DISCOURSE+r'(?:(?:我|我又|我刚才|又)?(?:把顺序)?(?:说|弄|记|写|算|念|讲|看)(?:早了|晚了|反了|错了|多了|少了|混了)|不对不对|哦不|啊不)(?=[，,。；; ])')
CIRCUMSTANCE=re.compile(r'('+DAY+r')((?:[一-鿿]{0,6})?(?:有课|上课|有事|有会|开会|很忙|有约|没空|出差|值班|休息|休馆|赶不及|来不及|回不来|来不了|关门|没时间|有安排|不开门|要加班))')
FRAGMENT=re.compile('(?:从往|从向|从到|在在|在从|定在是|是改在|原先想还是|留留|到去|往往[东西南北]边|我我们|放在放)')
UNCERTAIN=re.compile(r'我(?:记得|印象里|想|猜|觉得|好像)|好像|反正|大概|估计|可能|也许|差不多')
REVIEW=re.compile(r'说|记|改|更正|不对|不是|忘了|漏算|少算|没算上|[啊噢哦呃]不|还是|算了|等一下|等等|等会儿')


def reject(text,value):
    if value==text:
        return False
    if (m:=COUNT_CORRECTION.search(text)) and m[2]!=m[3] and m[0] in value:
        return True
    if (m:=DESCRIPTOR.fullmatch(text)) and SPEAKER_CONFIRM.match(m[6]) and m[3] not in value:
        return True
    if any(m[0] not in text for m in FRAGMENT.finditer(value)):
        return True
    # "We planned X. On X I have class. Change to Y." A reason
    # repeats the earlier slot and must not acquire the new date. A
    # correction such as "closed Tuesday, sorry, closed Friday" does
    # not have such a separate reason.
    for m in CIRCUMSTANCE.finditer(text):
        if m[0] not in value and (m[1] in text[:m.start()] or not
                any(v[2]==m[2] and v[0] in text for v in CIRCUMSTANCE.finditer(value))):
            return True
    for m in CIRCUMSTANCE.finditer(value):
        if m[0] not in text and not ('那天'+m[2] in text and m[1] in text[:text.index('那天'+m[2])]):
            return True
    if any(m[0] in text for m in UNRESOLVED.finditer(value)):
        return True
    if UNCERTAIN.search(text) and '应该是' in text and '应该' not in value:
        return True
    return False



# Scope of the whole utterance takes precedence over an apparently
# unambiguous local correction, including the legacy fallback.
QUOTED=re.compile(
    r'(?:我|咱们?|我们|请你|让我)?(?:重读|读|念|朗读|复读|抄录|摘录|引用|读出|听写|照念|转述|复述|转达|重放|回放|播放|重复)'
    r'(?:一下|了|一遍|一小?段|一条|一份|一则|的|的是|一遍刚才的)?(?:速记|刚刚|刚才|听到|那段|别人|对方|这段|消息|内容|文本|语音|视频|留言|资料|台词|原文|文字|录音|录了|原句|对话|这句|例句|摘录)|'
    r'(?:这(?:里|段|个|次)?|录音里|下面|接下来|刚才|那段|转写的|上面)(?:有|是|有的是|是有)?(?:两|三|多|好几|不同的|几个)(?:个|位|方|种)?'
    r'(?:人|声音|嘉宾|同事|说话人|参与者|同学|发言人)(?:同时|先后|正在|在|的|说(?!反了|颠倒了)|对|交替|轮流|聊|商量|一起)|'
    r'(?:发|传|寄|转|播|读|收到|听到|给|看见|听见|摘)(?:给我|来的?|过来|出来|过|着)?了?(?:这|那|一|几|的)?(?:小?段|条|次|则|句|份)?'
    r'(?:语音|录音|聊天记录|视频里|短信|原文|原话|对白|速记|对话|留言|原句)(?:里|上|中|的内容|内容|说|是|讲|如下|[，,。;；：:])|'
    r'(?:这段|他们的|两人的|那段|一段|一条)(?:语音|录音|对话|对白|聊天|通话|文字|速记|留言)(?:[，,。；;：:]|是|里|原文|写|说)|'
    r'不太(?:确定|肯定|敢肯定)|没(?:怎么)?记(?:住|准|清)|先(?:不要|别)(?:定|下结论|改|动|处理)|待(?:核实|核对|确认)|'
    r'还(?:得|需|要)(?:问问|核实|再确认|核对|再核实|再核对)|有争议|只是(?:设想|提议|建议|例句|假设|举例)|'
    r'(?:说错|改口|前后两|两种|两句|两条|两次|原来)(?:的|时|那|这个|这|过程){0,3}(?:都|也)?(?:记下|保留|留着|别删|都别|不要删)|'
    r'(?:原意|原话|原文|前后|两段|两个|两个版本|整个|说错|出错|改口|停顿)(?:说法|措辞|过程)?(?:我)?(?:也|都)?(?:给我)?(?:留下来|保留|记住|留着|列出|记录|照录|别改)')

# Type 2 marks an interrupted decision with material outside the
# replacement. Retain that material. A restart or hesitation by itself
# is not sufficient evidence that a different action supersedes it.
UNDO=re.compile(r'(?:不对啊?|等一下|等会儿?|等等|算了|算了吧|我说错了?|临时改了|临时有变)')
NEW_ACTION=re.compile(r'(?:还是|那就|咱们还是|我们还是|就|得|只好|改成|改到|改为)?')
ACT=re.compile(r'(改用|用|去|做|拿|买|穿|喝|吃|带|坐|租|看|留|订|选|准备|安排|寄|放|选用|搭|坐|乘|骑|走|借|穿|印|备|取|上|下)([一-鿿]{1,10})')
NOMINAL=re.compile('(?:这|那|一个|另外|原来|之前|别的|他|她|您|自己|要不|最好|不能|而且|一边|不如|我|你|得|都|也|没|别|不|而是|代替|只好|可能|建议|因为|如果|之后|希望|想|还是|先|再|就|让|又|加|和|跟|谁|能|有|却)')
WHY=re.compile('太|很|来不及|没(?!说)|不能|不够|不好|赶不上|会迟到|不开|不方便|不行|不合适|不太|少了|坏了|修路|施工|不多|'
               '下雨|下雪|怕|有会|有事|有课|约了|出差|看不清|关门|停电|停水|卖完|关了|迟到|不在|约满|堵车|满了|故障|过期|下班|休息|没法')
BAD_REASON=re.compile('说错|改成|改为|选择|问问|确认|待定|作废|不对|不是|忘了说|看看|问一下|怎么|只要|听说|改口|你看|解释|要么|即使|假设|可能|应该|保留|旧的|谁|有点像')
DEICTIC=re.compile(r'(那(?:边|儿|个|一?间|栋|里|一?家|一?块|一?层|一?站|一?台|一?座|条路))')
FLOOR=re.compile(r'('+NUM+r'楼)(?:的|那间|那一间|那层)?')
CARRY=re.compile(r'(?:(?:原先|开始|本来|原本|刚才|最初)(?:是)?(?:准备|打算|计划|想|要)|先想|就)$')
PLAIN_TIME=re.compile(DAY+'|'+CLOCK)
RANGE=re.compile(r'[上中下]旬|之前|以后|以前|至少|最晚|最早|大约|能否|有可能|一定要|已经|正在|一共|一边|还有|另外|同时|接着|也要|记得|不能|别忘|改口|一起|都要')


def sideline(editor,text,at):
    a,b,d,c,e=at
    if not 0<=a<b<d<=c<e<=len(text):
        return
    prefix=text[:a]
    pieces=SEP.split(text[a:b].strip(STOP))
    span=pieces[0].rstrip('吧啊呐呀')
    cause=text[b:d].strip(STOP)
    connect=text[d:c].strip(STOP)
    final=text[c:e].rstrip('吧啊')
    tail=text[c+len(final):]
    if (len(pieces)>2 or not 2<=len(span)<=14 or not 2<=len(final)<=14 or
            not 3<=len(cause)<=18 or SEP.search(final) or BAD_REASON.search(cause)
            or BAD_REASON.search(tail) or NEGATOR.search(span+final) or
            RANGE.search(prefix+span+final) or span==final or
            not NEW_ACTION.fullmatch(connect)):
        return
    # "Today's date conflicts with another event, change to tomorrow".
    # A date appearing in both fields belongs to the first field too.
    if (PLAIN_TIME.fullmatch(span) and PLAIN_TIME.fullmatch(final) and
            span in cause and final not in cause and WHY.search(cause)
            and prefix and not SEP.search(cause) and not PLAIN_TIME.search(prefix)
            and connect in ('改成','改到','改为') and CIRCUMSTANCE.search(cause)
            and len(pieces)<=2 and (len(pieces)==1 or not pieces[1].strip(FILL))
            and (consistent(editor,prefix,span,final) or pair(editor,prefix,span,final))):
        return cause+'。'+prefix+connect+final+tail
    if not SEP.search(cause) and len(pieces)==2 and UNDO.fullmatch(pieces[1].lstrip(FILL)) and WHY.search(cause):
        one,two=ACT.fullmatch(span),ACT.fullmatch(final)
        if not one or not two or one[1]!=two[1]:
            return
        first,last=one[2],two[2]
        if (last in cause or first in tail or final in tail or first in last or last in first
                or ('还是' in connect and '还' in prefix[-2:])):
            return
        if near:=DEICTIC.match(cause):
            old,new=FLOOR.fullmatch(first),FLOOR.fullmatch(last)
            if old and new and near[1] in ('那间','那一间','那层'):
                cause=old[1]+cause
            else:
                return
        elif DEICTIC.search(cause) and first not in cause:
            return
        # An explicit reason can repeat exactly the old version. Another
        # object with a demonstrative cannot otherwise take its place.
        tied=cause.startswith(first) and cause.count(first)==1 and not NOMINAL.search(last)
        floors=bool(FLOOR.fullmatch(first) and FLOOR.fullmatch(last))
        if NOMINAL.search(first+last) and not (tied or floors):
            return
        verb=one[1]
        if not (tied or consistent(editor,prefix+verb,first,last) or pair(editor,prefix,span,final)):
            return
        join=connect if connect in ('还是','就','得','只好') else ''
        return cause+'，'+CARRY.sub('',prefix)+join+final+tail
    # An explicit reason with a repeated verb and counter. Never move
    # the number across different nouns, units or recipients.
    former=re.fullmatch(r'(留|带|做|订|备|拿|选|印|借|准备|买)('+NUM+')('+UNIT+')',span)
    latter=re.fullmatch(r'(留|带|做|订|备|拿|选|印|借|准备|买)('+NUM+')('+UNIT+')',final)
    aside=re.fullmatch(r'([一-鿿]{1,5}?)[呀啊吧]?'+CUT+r'((?:我)?(?:忘了|没算上|忘了算|漏算了|少算了)[一-鿿]{2,11})',text[b:d].strip(STOP))
    if (former and latter and aside and former[1]==latter[1] and former[3]==latter[3]
            and not connect and not NOMINAL.search(aside[1]) and not re.search(NUM+'|说|要不要|同时',aside[2])
            and not re.search('这次|上次|和|或者|他|她|都|再|就|先|没|不要',prefix)
            and consistent(editor,prefix,span,final,aside[1],carry=True)):
        return aside[2]+'，'+prefix+final+aside[1]+tail


# Explicit negation followed by an immediate repetition of the very
# span being rejected. Never remove a single-sided "A，不是 B" contrast.
REJECTED=re.compile(r'(?:'+LEAD+r')?(?:不是'+CUT+r')?不是([一-鿿]{2,12})'+CUT+'(是?)')
STUTTER=re.compile(CUT+DISCOURSE+CUT+r'([一-鿿]{2,12})'+CUT+'(?:'+DISCOURSE+r')不对(?:不对)?'+CUT)
UNDO_ORDER=re.compile(CUT+LEAD+r'(?:(?:我|我又|刚才我|我刚才)?把?(?:先后|前后)?顺序(?:说|弄|讲|记|搞|排|写)?反了)'+CUT)
HISTORY=re.compile(r'上一次|早先|当时|先前|以前|本来|过去|从前|原来|当初|我以前|我们说|他们说|他刚|她刚|原本|别人|后来又|曾经|以前|刚才说的|其实|另|上回')
FORBIDDEN=re.compile('不是|别|不|再|不能|我们|可能|据说|没|还是|或者|其他|比起|和|两边|大家|有人|这个|那里|哪里|这次|有些|但是|提到|应该|都|每|还要|另外|仅限|分别|也要|加上|同时|不同|都要')
SEQUENCE=re.compile(r'(?:先|首先)?([一-鿿])(?:完|好|到|熟|了)?(?:以后|之后|后)?再([一-鿿])(?:完|好|熟|了)?的?')


def repeated(editor,text,at):
    a,b,d,c,e=at
    if not 0<=a<b<=d<c<e<=len(text) or e-b>32:
        return
    prefix,old,link,new,tail=text[:a],text[a:b],text[b:c],text[c:e],text[e:]
    if (SEP.search(old+new) or not link or HISTORY.search(prefix)
            or re.search('也不|同时|改成|改为|另外|等会儿|不一定|改口|再说|不对|更正|确定|刚才|你看',tail)
            or re.search('要是|还是|再说|为什么|也|才|都|最|只能|需要|一定|还要',prefix)
            or re.search('不|没|要不要|和|也|如果|等一下|或者|可能|听说|别',old+new)):
        return
    focus=link.lstrip('啊呀吧哦').lstrip(STOP)
    cue=REJECTED.fullmatch(focus)
    if cue and prefix and len(old)<=15 and 2<=len(new)<=15:
        echo=cue[1]
        if old.count(echo)!=1 or echo in new or len(set(echo))==1:
            return
        if FORBIDDEN.search(old+new) or re.search('他|她|我|你|谁|两者|哪|这|名字|姓|叫',echo+new):
            return
        if old.startswith('是')!=new.startswith('是'):
            return
        if old!=echo:
            lead,end=old.split(echo)
            if lead not in ('','是') or not (not end or new.endswith(end)):
                return
            if not (new.startswith(lead) or cue[2]):
                return
        elif not cue[2] and not new.startswith('是'):
            return
        if not (re.search('是|朝|去|到|在|用|有|选|做|写|看|听|往|买',prefix[-6:]+old[:1])):
            return
        if not (consistent(editor,prefix,old,new,carry=True) or pair(editor,prefix,old,new)):
            return
        if re.search('(去|到|在|用|买|选|看)了?那个$',prefix) and not re.search('这个|哪个',text):
            prefix=prefix[:-2]
        return prefix+new+tail
    if st:=STUTTER.fullmatch(link):
        repeated=st[1]
        if (repeated.startswith(old) and re.fullmatch(NUM,old) and re.fullmatch(QUANTITY+'人?',repeated)
                and re.sub('^'+NUM,'',repeated)==re.sub('^'+NUM,'',new) and re.fullmatch(QUANTITY+'人?',new)
                and not re.search(NUM,prefix) and prefix and consistent(editor,prefix,repeated,new)):
            return prefix+new+tail
    if UNDO_ORDER.fullmatch(link):
        q,r=SEQUENCE.fullmatch(old),SEQUENCE.fullmatch(new)
        if q and r and q[1]!=q[2] and (q[1],q[2])==(r[2],r[1]) and prefix.endswith(('是','要','得','应该','需要')):
            return prefix+new+tail


def restrict_task(editor,text,at):
    """Only a following explicit exception can narrow an earlier universal."""
    a,b,d,c,e=at
    if not 1<=a<b<=d<c<e<=len(text) or not text[:a].endswith('都'):
        return
    old,new,rest=text[a:b],text[c:e],text[e:]
    if (not re.fullmatch(CUT+DISCOURSE+r'不对'+CUT+r'只有',text[b:c]) or not new.endswith(old)
            or not re.fullmatch(r'[一-鿿]{1,5}的',new[:-len(old)]) or not 2<=len(old)<=8
            or not re.fullmatch(CUT+r'(?:其余|剩下|其他)的?[一-鿿]{2,11}[。！! ]?',rest)
            or re.search('同样|一样|也|还|要是|假如|或者|还是|可能|不一定|分别',text)
            or not re.search('(?:几|这|那|这些|那些|所有|每)',text[:a]) or '每' in text[:a]
            or old in rest or NEGATOR.search(old+new)):
        return
    if not re.match('放|留|收|装|放在|拿|带|用|搬|贴|借|选|放到|摆|挂|收好',old):
        return
    return text[:a-1]+'只有'+new+rest



SAME_KIND=tuple(re.compile(q) for q in MODIFIERS)
SPEAKER_CONFIRM=re.compile(CUT+r'(?:(?:我|你|他|她|它|您|咱|别人)(?:们)?(?:那个|这[个双件套杯张]|的那[个双件套杯张]|的)?|另[一二两]?[个双件套杯张])'
                           r'(?:才|还|也|本来|原来|仍然|要)?(?:是|要|用|穿|喝|拿|买了?|点了?|定了?)')
ITEM=re.compile(r'的([一-鿿]{1,5})')
ANOTHER=re.compile(r'[嗯啊哦呃哈哎咦诶欸]*[，,。；; ]?(?:不|不对|我说错了|说错了|口误|我是说|我记错了|我弄错了)[，,。；; ]+')


def referent(editor,text,at):
    """The old adjective can be true about a second, independent object."""
    a,b,d,c,e=at
    if not 1<=a<b<d<c<e<len(text):
        return
    prefix,old,given=text[:a],text[a:b],text[b:d]
    new=text[c:e].removesuffix('的')
    tail=text[e:]
    obj=ITEM.fullmatch(given)
    m=SPEAKER_CONFIRM.match(tail)
    if (not obj or not m or old==new or not tail[m.end():].startswith(old)
            or not ANOTHER.fullmatch(text[d:c].lstrip(STOP)) or
            not any(z.fullmatch(old) and z.fullmatch(new) for z in SAME_KIND)
            or not re.search('买|选|留|拿|穿|喝|要|订|定|带|放|做|是|准备|用',prefix)
            or re.search('不|没|换|或|可能|她|他|你|给|各|都|两|别的',prefix+given)
            or re.search('说|改|也想|还要|不是|别的|另外|算了|再要|哪|可以|换成|一样',tail)
            or new in tail or not consistent(editor,prefix,old,new,given,carry=True)):
        return
    return prefix+new+given+tail


# Match both predicates *separately*. A unit must be either consistently
# timed, consistently counted or a pair of explicit directions.
AXIS=r'(?:东|西|南|北|左|右|前|后)(?:边|侧|面|方|门|口)?'
FINE=r'(?:开始|出发|往前|进去|出去|走|拐|转|面|进|出|起步)'
ORIENTATION=re.compile(r'(从|往|靠|向|朝)('+AXIS+r')('+FINE+r')')
VALUE=re.compile(r'('+CLOCK+'|'+DAY+'|'+NUM+UNIT+r')$')
CORRECTION=r'(?:不对|不|说错了|(?:我|我又|又)?(?:说|念|记|弄|数|算|讲)(?:反了|错了|早了|晚了)|更正一下)'
STEP=re.compile(r'([一-鿿0-9]{3,18})('+CUT+LEAD+CORRECTION+CUT+r')([一-鿿0-9]{2,13})')
CONTINUE=re.compile(r'(?:，|。|；|,|;| )')
REPEAT= r'(?:(?:还是|也|再|先|都)?(?:为|是|改到|定在|选|要|拿|选用|带|买|留|用|点|放|做|安排|备|印|有|订|定))'
REST=r'(?:[，,。；; ][一-鿿]{2,9}(?:照旧|不动|不变|即可|就行|照常))?[。！!]?'


def axis_value(s):
    if re.fullmatch(CLOCK,s):
        return 'hour'
    if re.fullmatch(DAY,s):
        return 'day'
    if re.fullmatch(QUANTITY,s):
        return re.sub('^'+NUM,'',s)


def replacement(editor,m):
    first,marker,answer=m.groups()
    a=VALUE.search(first)
    b=VALUE.search(answer)
    if a and b and a.start() and a[1]!=b[1] and axis_value(a[1])==axis_value(b[1]):
        prefix=first[:a.start()]
        entry=answer[:b.start()]
        if (not entry or prefix.endswith(entry) and re.fullmatch(REPEAT,entry)):
            if consistent(editor,prefix,a[1],b[1]) or pair(editor,prefix,a[1],b[1]):
                period=re.match(PERIOD,a[1])
                carry=period[0] if period is not None and not re.match(PERIOD,b[1]) else ''
                if axis_value(a[1])=='day' and not re.fullmatch(DAY,b[1]):
                    return
                return prefix+carry+b[1],prefix,axis_value(a[1])
    point=None
    for i in range(len(first)):
        if z:=ORIENTATION.fullmatch(first[i:]):
            point=(i,z)
            break
    if point:
        i,z=point
        if not (after:=ORIENTATION.fullmatch(answer if answer.startswith(z[1]) else z[1]+answer)):
            return
        if (z[1]==after[1] and z[3]==after[3] and z[2]!=after[2]
                and z[2][1:]==after[2][1:] and
                (consistent(editor,first[:i]+z[1],z[2]+z[3],after[2]+z[3])
                 or pair(editor,first[:i]+z[1],z[2]+z[3],after[2]+z[3]))):
            return first[:i]+after[0],first[:i]+z[1],z[3]


def two_frames(editor,text):
    if (not 14<=len(text)<=110 or not re.search('不对|说反|说早了|说晚了|记错|说错',text)
            or NEGATOR.search(text) or re.search('还是|谁|同时|给|同样|应该|已经|还要|另|前面|后面|两边|两者|原来|之前|说的|哪|刚才|还没|算了',text)):
        return
    one=STEP.match(text)
    if not one or not (sep:=CONTINUE.match(text,one.end())):
        return
    two=STEP.match(text,sep.end())
    if (not two or not re.fullmatch(REST,text[two.end():]) or one[1]==two[1]
            or one[3]==two[3] or len(one[1])<3 or len(two[1])<3):
        return
    first=replacement(editor,one)
    second=replacement(editor,two)
    if not first or not second:
        return
    a,head,k=first
    b,other,l=second
    if head==other or head in other or other in head or head in b or other in a:
        return
    if k==l and (len(head)<2 or len(other)<2 or head[:2]==other[:2]):
        return
    if re.search('不对|不是|别|没|先|又|和|原先|也|再|第|然后|那就|觉得|大概|估计|好像|刚才',head+other):
        return
    return a+sep[0]+b+text[two.end():]


LOCATOR=re.compile(r'(?P<verb>放在|摆在|留在|送到|放到|摆到|挂在|贴在|拿到|约在|住在|安排在|等在|见面在)'
                   r'(?P<item>[一-鿿]{2,5})'+CUT+r'(?P<detail>(?:'+NUM+r'楼|[东西南北正][区侧门]))(?P=item)')
CLARIFY=re.compile(r'^(我|你|他|她|我们|他们|她们|咱们)呢\1(?=是|有|打算|想|负责|准备|住|要|去)')


def tidy(text,y):
    """Collapse a repeated head only after both its role and modifier were settled."""
    if y==text:
        return y
    if (a:=LOCATOR.search(text)) and (b:=LOCATOR.search(y)):
        if (text[:a.start()]==y[:b.start()] and a['item']==b['item'] and a['verb']==b['verb']
                and a['detail']!=b['detail'] and text[a.end():].lstrip(STOP).startswith(tuple(FILL+'不我'))
                and b['detail']+b['item'] in text[a.end():] and text.endswith(y[b.end():])):
            y=y[:b.start('item')]+y[b.start('detail'):]
    if CLARIFY.match(y) and CLARIFY.match(text) and not re.search(r'[？?]',text):
        y=CLARIFY.sub(r'\1',y,1)
    if '，嗯，' in y and text.count('，嗯，')==1:
        y=re.sub(r'(?<=是)，嗯，(?='+NUM+UNIT+')','',y,count=1)
    return y



# The adjective is repeated about a different item in the following
# statement. Keep the noun and the second speaker's value independently.
DESCRIPTOR=re.compile(r'([一-鿿]{1,12}?(?:选的是|拿的是|买的是|带的是|穿的是|订的是|要的是|喝的是|挑的是|用的是|做的是))'
                      r'([一-鿿]{2,5})的([一-鿿]{1,5})('+CUT+LEAD+r'(?:不对|不|我说错了|我是说)'+CUT+r')'
                      r'([一-鿿]{2,5}?)的?('+CUT+r'.+)')
TOPIC=r'[一-鿿]{2,6}'
COUNT_CORRECTION=re.compile(r'(?:^|[，。；,;])('+TOPIC+r')(?:也|同样)?是('+QUANTITY+')'
                           +CUT+DISCOURSE+CUT+r'\1(?:拿|买|要|留|用|订|点|带|做)('+QUANTITY+r')')


def specified(editor,text):
    m=DESCRIPTOR.fullmatch(text)
    if not m or not SPEAKER_CONFIRM.match(m[6]):
        return
    a,original,noun,link,new,after=m.groups()
    if (original==new or not any(z.fullmatch(original) and z.fullmatch(new) for z in SAME_KIND)
            or not after[SPEAKER_CONFIRM.match(after).end():].startswith(original)
            or re.search('想|都|我说的是|没|不要|不对|再|也|还|说过|你|她|他|给|另|各|刚才',a+noun)
            or new in after or re.search('说|换|哪|可能|改|算了|还要|不对|不是|应该',after)):
        return
    if consistent(editor,a,original,new,'的'+noun,carry=True) or pair(editor,a,original,new):
        return a+new+'的'+noun+after



# Keep the attributes separate even if their values occur in reverse order.
# Every counter, noun and role in a repeated clause must agree verbatim.
AMEND=r'(?:不对(?:不对)?|我说错了|说错了|说反了|我记错了|我数错了|不|不是)'
NOUN=r'[一-鿿]{1,6}?'
ORDER=r'(?:我|我们|咱们)?(?:想|打算|准备|需要|再)?(?:要|拿|买|选|带|来|留|用|订|点|做|准备|备)'
ITEM_COUNT=NUM+r'(?:'+UNIT+r'|捆|笼|盘|筐|篮|罐|串|部|顶|根|壶|颗|块|摞|副|桶|粒|卷|架|瓶|束|枝|盆|枚)'
ONE_OF_TWO=re.compile(
    r'(?P<lead>[一-鿿]{0,7}?'+ORDER+r')(?P<qa>'+ITEM_COUNT+r')(?P<a>'+NOUN+r')(?P<qb>'+ITEM_COUNT+r')(?P<b>'+NOUN+r')'
    +CUT+LEAD+AMEND+CUT+r'(?P=b)(?:改成|要|留|拿|点|是)?(?P<qc>'+ITEM_COUNT+r')'
    +CUT+r'(?P=a)(?:仍然是|还是|不变还是|照旧|仍要)(?P=qa)(?P<tail>(?:'+CUT+r'[^。！？]{2,18})?[。！!]?)')
TALLY=re.compile(
    r'(?P<subject>[一-鿿]{1,9}?)(?P<sum>一共|总共|总计|合计)(?P<action>到了|来了|来了有|到场了?|参加了?|到会了?|出席了?|报到了?|收到了?|交了|交来|通过了|完成了|交齐了|交上来)'
    r'(?P<before>'+NUM+r')(?P<unit>位|人|名|家|组|份|件|个|套|批|项|本|封|张|台)'
    +CUT+LEAD+r'(?:(?:不对|说错了|等一下|我算错了)'+CUT+r')?(?P=before)(?P=unit)?是'
    r'(?P<set>报名|登记|受邀|通知|预订|预定|申请|预计|预估|要求|计划|安排|注册|发出|预备|提交|邀请|入选|原定)的'
    +CUT+r'(?P=action)(?P<after>'+NUM+r')(?P=unit)(?P<end>[。！!]?)')
ATTR_ORDER=re.compile(
    r'(?P<verb>'+ORDER+r')(?P<count>'+QUANTITY+r')(?P<old>[一-鿿]{1,5})的'
    +CUT+LEAD+AMEND+CUT+r'(?P<repeat>要|拿|买|带|用|点|选|是)?(?P<new>[一-鿿]{1,5})的'
    +CUT+r'(?P<first>[一-鿿]{1,4})'+CUT+LEAD+
    r'(?:等等|等一下|不对|等会儿|算了|说错了|最后)(?:'+CUT+r')?(?:还是|要|就要|就|换成|改成)'
    r'(?P<last>[一-鿿]{1,4})(?P<tail>(?:'+CUT+r'(?:加|配|再加|带上|配上|搭配|加上)[一-鿿0-9]{1,10})?[。！!]?)')
REPLAN=re.compile(
    r'(?P<topic>[一-鿿]{1,9}?)(?:原本|原先|本来|原来|最初|开始|之前)(?P<v>定在|安排在|约在|暂定|定了|定的|选在|定的是)'
    r'(?P<first>'+DAY+r'|'+CLOCK+r')[呢啊呀吧]?'+CUT+LEAD+
    r'(?:我|让我|我再)?(?:看|查|核实|确认|瞧|对|核对)(?:一下|下|一眼|一遍)'+CUT+
    r'(?P<second>'+DAY+r'|'+CLOCK+r')'+CUT+LEAD+AMEND+CUT+
    r'(?P<decision>(?:最后|最终)(?:决定|确认|改到|定在|改成|就定|确定|定|确定在|约在|安排在))'
    r'(?P<last>'+DAY+r'|'+CLOCK+r')(?P<tail>[吧了]?(?:'+CUT+r'[一-鿿0-9]{1,9}(?:不变|照旧|保持原样|照常|不动))?[。！!]?)')
CAREFUL=re.compile('你|他|她|曾经|刚才|上一次|以前|一边|过去|还没|没说|说的|说过|告诉|至少|至多|不同|分别|和|比较|想过|每|都|跟|给|只要|只能|已经|可能|不再|应该|听说|好像|各|大约|差不多|最多|最少|只剩|这几|大概|原价|据说|昨天|上周')
NO_ITEM=re.compile(r'[零〇一二三四五六七八九十百两0-9]|有|要|和|他|她|你|我|另|还|再|就|都|的|不|也|以上|以下|是|各|给|没|每|加|去|先|后')


def same_axis(a,b):
    return [i for i,z in enumerate(SAME_KIND) if z.fullmatch(a) and z.fullmatch(b)]


def dimensions(editor,text):
    if not 13<=len(text)<=90 or NEGATOR.search(text) or CAREFUL.search(text):
        return
    if z:=ONE_OF_TWO.fullmatch(text):
        head,p,a,q,b,r,rest=z.groups()
        if (a in b or b in a or q==r or a in rest or b in rest or NO_ITEM.search(a+b)
                or re.sub("^"+NUM,"",q)!=re.sub("^"+NUM,"",r) or re.search('不|还是|另|也|或者|再|改|我|他|她|你|还|换|算|错|等|说',rest)
                or re.search('各|每|分别|或|也|不|另|再|先|如果|除了|第|其他|同时',head)
                or not consistent(editor,head+b,q,r)
                or not (pair(editor,head+p+a,q+b,b+r) or consistent(editor,head+p+a,q+b,r+b))):
            return
        return head+p+a+r+b+rest,'parallelCount'
    if z:=TALLY.fullmatch(text):
        subject,total,verb,before,unit,group,after,end=z.groups()
        if (before==after or verb.startswith(group) or group in subject
                or re.search('我|一家|第|至少|另|再|没|不|但|明天|昨天|上回|去年|上学期|那天|这几',subject)
                or not consistent(editor,subject+total+verb,before+unit,after+unit)
                or not pair(editor,subject+total,verb+before+unit,verb+after+unit)):
            return
        return subject+total+verb+after+unit+'，'+before+unit+'是'+group+'的'+end,'quantityScope'
    if z:=ATTR_ORDER.fullmatch(text):
        verb,count,old,repeat,new,first,last,tail=z.groups()
        one,two=same_axis(old,new),same_axis(first,last)
        if (not one or not two or set(one)&set(two) or old==new or first==last
                or (repeat and repeat!='是' and not verb.endswith(repeat))
                or any(q in tail for q in (first,last,old,new))
                or re.search('不|改|还是|换|另|应该|或者|算|再要|说',tail)
                or not re.fullmatch(r'(?:一|1)(?:杯|份|瓶|件|壶|碗|盒|袋|个|双|套|包|只|盘|条|块|顶)',count)
                or not consistent(editor,verb+count,old+'的',new+'的')
                or not consistent(editor,verb,first,last)):
            return
        return verb+count+new+'的，'+last+tail,'independentModifiers'
    if z:=REPLAN.fullmatch(text):
        topic,v,a,b,decision,c,tail=z.groups()
        if (len({a,b,c})<3 or len({axis_value(k) for k in (a,b,c)})>1
                or any(k in tail or k in topic for k in (a,b,c))
                or re.search('说|告诉|我记得|第|上次|那次|应该|先|打算|好像|印象|刚|最晚|最早|那天|可能|回忆',topic)
                or any(re.match(PERIOD,k) for k in (a,b)) and not re.match(PERIOD,c)
                or any(re.match(r'(?:上|下|这|本)',k) for k in (a,b)) and not re.match(r'(?:上|下|这|本)',c)
                or not pair(editor,topic+v,a,c) or not consistent(editor,topic+decision,b,c)):
            return
        return topic+decision+c+tail,'finalSchedule'


def solve(editor,text):
    if (not 10<=len(text)<=94 or STATUS.search(text) or not (REVIEW.search(text) or re.search('一共|总共|总计|合计',text))
            or not re.fullmatch('[一-鿿0-9，。；！ ;!,]+',text)):
        return
    if result:=dimensions(editor,text):
        y,role=result
        if not Counter(clean(y))-Counter(clean(text)) and not reject(text,y):
            return y,dict(explicitRevision=1,learnedRepair=1,roleCheck=1,**{role:1})
    if pairwise:=two_frames(editor,text):
        if not reject(text,pairwise):
            return pairwise,dict(explicitRevision=1,learnedRepair=1,roleCheck=1,repairCount=2)
    value=frame(editor,text)
    if not value:
        return
    kind,confidence,margin,at=value
    if not kind or confidence<.94 or margin<-.20:
        return
    if y:=specified(editor,text):
        return y,dict(explicitRevision=1,learnedRepair=1,roleCheck=1,sharedItem=1)
    if kind==2:
        y=sideline(editor,text,at) or referent(editor,text,at)
    else:
        y=repeated(editor,text,at) or restrict_task(editor,text,at)
    if y and not Counter(clean(y))-Counter(clean(text)) and not reject(text,y):
        return y,dict(explicitRevision=1,learnedRepair=1,roleCheck=1,asideKept=int(kind==2),
                      revisionConfidence=round(confidence,4),revisionBoundary=round(margin,4))

