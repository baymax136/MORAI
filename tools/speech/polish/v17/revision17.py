"""Optional explicit self-correction for dictation. Does not invent a value."""
import re
from engine import REPEAT, STRONG, NOT
from polish import COLOR

# A correction is a local speech act. Do not treat "不对" inside a judgment,
# or a separate speaker disagreeing with the first, as an instruction.
CUE=re.compile(r'(?P<lead>^|[，,、\s]+)(?:(?:哦|啊|嗯|呃|哎|不|等一下|等等|等下|不好意思)[，,、\s]*)?'
               r'(?P<cue>(?:我?(?:刚才|刚刚|刚)?(?:说|读|讲|写|数|记|看|算|报|念|听)(?:错|反|漏)了?)|'
               r'不对(?:不对)?|不是(?=[，,、\s])|不不不|不(?=[，,、\s])|口误(?:了)?|更正(?:一下)?|改口(?:说)?|'
               r'改一下|等一下|等等|等下|算了|我是说|(?:哎|啊|哦)[，, ]*应该)'
               r'(?=[，,、\s]|(?:是|改成|应该是|换成)|(?<=应该))')
BLOCK=re.compile(r'[“”‘’「」《》『』"？?]|他说|她说|你说|原话|写着|照抄|照读|原封|原样|不要改|保留原|'
                 r'刚才说的|二选一|不是说|分别|故意|引用|举例|台词|如果|假如|要是|除非|否则|'
                 r'可能|或者|还是说|反例|未定|不一定|不确定|不应该|暂时|都要|比较|不改|两种|'
                 r'银行|账号|户名|转账|汇款|身份证|收款|金额|价格|报价|密码|药量|药品|剂量|毫克|人民币|支付')
INTRO=re.compile(r'^(?:我想说的是|我说的是|准确地说|应该(?:是|为)?|正确的是|最后|最终|还是|就|'
                 r'改成|改为|换成|换为|调整到|改到|改在|改用|改选|改去|改坐|换到|换|改订|改定|是|为){0,3}')
DIGITS=r'[零〇一二三四五六七八九十百千万两\d]+'
UNIT=r'毫秒|分钟|小时|星期|个月|公斤|千克|公里|厘米|毫米|米|张|杯|份|把|个|瓶|间|次|天|秒|页|本|支|条|件|趟|辆|套|台|箱|包|盏|组|楼|幕|排|节|班|名|人|座|层|场|期|行|列|号|日|月|年'
DAY=r'(?:(?:这|本|下下|下|上)?(?:周|星期|礼拜)[一二三四五六日天]|[今明后]天|大后天)'
PERIOD=r'(?:清晨|早上|上午|中午|下午|傍晚|晚上|夜里|凌晨|今晚|明早|明晚)'
TIME=rf'(?:{PERIOD})?{DIGITS}(?:点(?:半|整|[一三13]刻|{DIGITS}分?)?|[:：]\d{{2}})'
PART_DAY=re.compile(PERIOD)
TYPES=[('clock',TIME),('date',rf'{DIGITS}月{DIGITS}[日号]'),('day',DAY),
       ('period',PERIOD),('color',COLOR),('quantity',rf'{DIGITS}(?:{UNIT})'),
       ('code',r'[A-Za-z]{1,8}[-_]?\d{1,5}(?:\.\d+){0,2}'),
       ('transport',r'公交车?|地铁|高铁|火车|出租车|动车|大巴|飞机|汽车|轮船|自行车|步行|打车|骑车|开车'),
       ('percent',rf'(?:百分之{DIGITS}|{DIGITS}[%％])'),
       ('format',r'PDF|Word|Excel|PPT|CSV|JSON|PNG|JPG|Markdown|TXT|横版|竖版|横向|纵向')]

SHAPES=[(kind,re.compile(pattern,re.I)) for kind,pattern in TYPES]
BREAK=re.compile(r'[,，。！!；;、\n]')
ACTIONS=re.compile(r'交给|交到|发给|发到|寄到|送到|打印|准备|预留|安排在|选择|看|拿|点|换|调到|'
                   r'见面|见|开会|开|碰面|碰头|出发|开始|结束|带|播放|排练|设为|选用|'
                   r'找|写|选|去|给|到|是|用|订|买|吃|喝|坐|搭|要|补|让|叫|在|发|放|改|为')
SUBJECT=re.compile('他|她|它|咱|你|我|别|没|不能|不|还要|同时|并且|另|原来|刚才|之前|以为|都|再|也|才|要是|只要|应该|分别')
TARGET=re.compile(r'(?:选用|选择|放在|放到|设为|定为|定在|订在|约在|叫做|改成|改为|换成|写成|安排在|'
                  r'寄到|交给|发给|发到|联系|前往|送到|买|点|吃|喝|选|用|要|叫|去|找|写|订|到|为|是|坐|在)'
                  rf'(?:{DIGITS}(?:{UNIT}))?([一-鿿A-Za-z]{{2,8}})$')
POST=re.compile(r'^(?:好|就行|即可|吧|谢谢|就好|就可以了|啦|了)?$')


def typed(before,after):
    """Identify a common argument type. Keep the old action or noun complement
    only if the new value is elliptical and there is no conflicting detail."""
    matches=[]
    for kind,rx in SHAPES:
        left=list(rx.finditer(before))
        right=rx.search(after)
        if not left or not right:
            continue
        old=left[-1]
        prefix=after[:right.start()]
        if prefix and not (len(prefix)<=6 and before[:old.start()].endswith(prefix)):
            continue
        if kind=='quantity' and re.sub(DIGITS,'',old[0])!=re.sub(DIGITS,'',right[0]):
            continue
        leading=old.start()
        if kind=='clock' and PART_DAY.match(old[0]) and not PART_DAY.match(right[0]):
            leading+=PART_DAY.match(old[0]).end()
        tail,rest=before[old.end():],after[right.end():]
        if kind=='clock' and any(re.match('刻|半|整|分|秒',t) for t in (tail,rest)):
            continue
        if len(tail)>9 or SUBJECT.search(rest) or SUBJECT.search(tail.replace('叫我','')):
            continue
        if tail and rest!=tail and not POST.fullmatch(rest):
            continue
        if not tail and rest and not POST.fullmatch(rest) and not (
                re.match('见|开|到|出发|碰|开始|结束|举行|集合|的|左右|准时',rest)
                or (kind=='day' and re.match(PERIOD,rest))):
            continue
        if tail and rest!=tail and (re.search(DIGITS,tail) or tail.endswith(('在','和','给','去','到','对'))):
            continue
        out=before[:leading]+right[0]+(tail+rest if rest!=tail else rest)
        matches.append((leading,out))
    if matches:
        return min(matches,key=lambda item:item[0])[1]


def mirrored(before,after):
    # A partial rerun often begins with a repeated verb. Locate it in the
    # previous clause and keep the unspoken leading subject.
    for n in range(min(10,len(after)-1),0,-1):
        anchor=after[:n]
        if not ACTIONS.search(anchor):
            continue
        start=before.rfind(anchor)
        if start<0 or before.find(anchor)!=start:
            continue
        old,new=before[start+n:],after[n:]
        if (not 1<=len(old)<=10 or not 1<=len(new)<=12 or re.search(DIGITS,old+new)
                or SUBJECT.search(old+new) or len(old)>len(new)+4):
            continue
        # Matching verb frames with different objects. A repeated predicate
        # can be followed by material that was only spoken the first time.
        common=''
        for count in range(min(len(old),len(new))-1,0,-1):
            if old.endswith(new[-count:]):
                common=new[-count:]
                break
        extra=''
        if not common:
            for count in range(len(new)-1,1,-1):
                if new[-count:] in old:
                    extra=old.split(new[-count:],1)[1]
                    break
        return before[:start]+after+extra


def noun(before,after):
    match=TARGET.search(before)
    if not match or not re.fullmatch('[一-鿿A-Za-z]{2,9}',after):
        return
    x=match[1]
    if (SUBJECT.search(x+after) or re.search(DIGITS,x+after) or len(x)>len(after)+3
            or re.search('因为|所以|应该|知道|有问题|本来|好像|并非|原因|当然|怎么|可以|意见',after)):
        return
    if any(bool(rx.fullmatch(x))!=bool(rx.fullmatch(after)) for _,rx in SHAPES):
        return
    return before[:match.start(1)]+after


def resolve(text):
    if not 5<=len(text)<=240 or BLOCK.search(text) or REPEAT.search(text):
        return text
    markers=list(CUE.finditer(text))
    if len(markers)!=1:
        return text
    cue=markers[0]
    left=text[:cue.start()]
    right=text[cue.end():].lstrip('，,、 ')
    before=BREAK.split(left)[-1].strip()
    spoken=BREAK.split(right)[0].strip()
    if not before or not spoken or len(before)>58 or len(spoken)>35:
        return text
    if (STRONG.search(before+spoken) or NOT.search(before+spoken)
            or re.search('未|两个|分别|换一种说法|两个都|或者|同时|假如|以为|改前|改后',before+spoken)):
        return text
    intro=INTRO.match(spoken)[0]
    if cue['cue'] in ('等等','等下','等一下','算了') and not intro:
        return text
    after=spoken[len(intro):].strip()
    if not after or re.match('因为|所以|也|否则|反而|而是|再|但是|但|不过|不|而且|另外|还要',after):
        return text
    if re.match('发给|发到|寄给|寄到|送到|送给|交给',after):
        delivery=re.search(r'(?:发给|发到|寄给|寄到|送到|送给|交给)[一-鿿]{2,8}$',before)
        if delivery and not SUBJECT.search(after):
            return left[:left.rfind(before)]+before[:delivery.start()]+after+right[len(spoken):]
    for rule in (typed,mirrored,noun):
        out=rule(before,after)
        if out and out!=before:
            # Do not regenerate any text outside the two aligned clauses.
            return left[:left.rfind(before)]+out+right[len(spoken):]
    return text


def revise(editor,text):
    out=resolve(text)
    if out!=text:
        return out,dict(explicitRevision=1)
    if CUE.search(text) or BLOCK.search(text):
        return text,dict(revisionDeferred=1)
    return editor.analyze(text,faithful=True)
