"""Optional explicit self-correction for dictation. Does not invent a value."""
import re
from engine import REPEAT, STRONG, NOT
from semantic15 import LITERAL
from phonetic13 import forbidden
from polish import COLOR

CUE=re.compile(r'(?:(?:哦|啊|嗯|呃|哎)[，, ]*)?(?:不对(?:不对)?|不不不|'
               r'我?(?:刚才|刚刚)?说错了?|口误(?:了)?|更正(?:一下)?|改口(?:说)?|哦不|啊不|'
               r'(?<=[，,])不(?=[，,](?:是|改|换|应该))|(?<=[，,])我是说)')
BLOCK=re.compile(r'[?“”‘’？?「」《》『』]|(?:不对)(?:劲|称|应|等|吗|吧|的|头|呀|啊|才|就|或|你|了|她|他|我)|'
                 r'对不对|说错话|他说|她说|你说|别人说|听说|写着|引用|原话|照抄|两个都|都要|分别|只是|'
                 r'如果|假如|要是|除非|否则|可能|或者|还是说|还没|保留|举例|例如|比较|选择|也行|也可以|'
                 r'不能|不要|取消|拒绝|未定|没说|不确定|不改|更正表|不一定|不应该|暂时|不喜欢|'
                 r'户名|账号|汇款|转账|地址|收件|身份证|车牌|金额|报价|价钱|支付|药|剂量|毫克|密码|订单号|元钱|美元|人民币')
INTRO=re.compile(r'(?:(?:我(?:是说|说的是)|准确地说|应该(?:是|为)?|正确的是|最后|最终|请|还是|就|'
                 r'改成|改为|换成|换为|调整到|改到|改在|改用|改选|改去|改坐|订在|定在|选用|约在|'
                 r'换到|放在|放到|改订|改定|是|用|选|去|在|到|为|要|订|坐)[，,、 ]*){0,4}')
DIGITS=r'[零〇一二三四五六七八九十百千万两\d]+'
UNIT=r'毫秒|分钟|小时|星期|个月|公斤|千克|公里|厘米|毫米|米|张|杯|份|把|个|瓶|间|次|天|秒|页|本|支|条|件|趟|辆|套|台|箱|包|盏|组|名|人|座|层|场|期|行|列|号|日|月|年'
DAY=r'(?:(?:这|本|下下|下|上)?(?:周|星期|礼拜)[一二三四五六日天]|[今明后]天|大后天)'
PERIOD=r'(?:清晨|早上|上午|中午|下午|傍晚|晚上|夜里|凌晨|今晚|明早|明晚)'
TIME=rf'(?:{PERIOD})?{DIGITS}(?:点(?:半|整|{DIGITS}分?)?|[:：]\d{{2}})'
PART_DAY=re.compile(PERIOD)
TYPES=[('clock',TIME),('date',rf'{DIGITS}月{DIGITS}[日号]'),('day',DAY),
       ('period',PERIOD),('color',COLOR),('quantity',rf'{DIGITS}(?:{UNIT})'),
       ('code',r'[A-Za-z]{1,8}[-_]?\d{1,5}(?:\.\d+){0,2}'),
       ('transport',r'公交车?|地铁|高铁|火车|出租车|动车|大巴|飞机|汽车|轮船|自行车|步行|打车|骑车|开车'),
       ('percent',rf'(?:百分之{DIGITS}|{DIGITS}[%％])'),
       ('format',r'PDF|Word|Excel|PPT|CSV|JSON|PNG|JPG|Markdown|TXT|横版|竖版|横向|纵向')]
SHAPES=[(name,re.compile(pattern+'$',re.I),re.compile(pattern,re.I)) for name,pattern in TYPES]
TRAIL=re.compile(r'^(?:$|[，,。；;！!\s]|吧|啊|就好|就行|谢谢|即可|然后|再把|和|其他|的|出发|开始|结束|开会|开|见面|见|到达|去|来|举行|碰面|集合|准时|之前|以后|以后再|送到|交给|发出|到场|打印|作为|完成|左右|上午|下午|晚上|早上|中午|点|可以了)')
SUFFIX=re.compile(r'(?:出发|开始|结束|开会|开|见面|见|到达|举行|碰面|集合|交稿|完成)$')
OPEN=re.compile(r'(?:目的地是|主题是|标题是|改成|改为|换成|换为|搬到|前往|选用|安排在|定在|约在|改去|设为|换到|放在|放到|定为|订在|颜色是|去|到|选|用|在|订|喝|吃|买|要|拿|坐|找|叫)([一-鿿]{2,7})$')
CLOSE=re.compile(r'^([一-鿿]{2,7}?)(?=吧|就好|就行|谢谢|即可|然后|[，,。；;！!\s]|$)')
LINK=re.compile(r'[,，、\s]+$')
UNSAFE=re.compile(r'他|她|它|你|我|咱|他们|我们|你们|要|想|别|只|都|却|因为|其实|不是|就是|也|再|才|以前|以后|一直|必须|应该|的|给|对|让|才|先|跟|一样|一起|开会|准备|原本|计划|之前|之后|还有|以及|和|或者|而且|同时|然后|另外|保持|其他|已经|看到|知道')


def pair(before, after):
    """Return a source suffix and an exact prefix of the spoken correction."""
    candidates=[]
    for name,left,right in SHAPES:
        old,new=left.search(before),right.match(after)
        if not old or not new or not TRAIL.match(after[new.end():]):
            continue
        if name=='quantity' and re.sub(DIGITS,'',old[0])!=re.sub(DIGITS,'',new[0]):
            continue
        if name=='clock' and PART_DAY.match(old[0]) and not PART_DAY.match(new[0]):
            start=old.start()+PART_DAY.match(old[0]).end()
        else:
            start=old.start()
        candidates.append((start,new.end()))
    if candidates:
        return min(candidates,key=lambda ab:(ab[0],-ab[1]))
    old,new=OPEN.search(before),CLOSE.match(after)
    if not old or not new:
        return
    x,y=old[1],new[1]
    if (UNSAFE.search(x+y) or NOT.search(x+y) or re.search(DIGITS,x+y)
            or any(a.fullmatch(x) or a.fullmatch(y) for _,a,_ in SHAPES)):
        return
    return old.start(1),new.end(1)


def resolve(text):
    if (not 5<=len(text)<=240 or LITERAL.search(text) or forbidden(text) or REPEAT.search(text)
            or STRONG.search(text) or BLOCK.search(text)):
        return text
    cues=list(CUE.finditer(text))
    if len(cues)!=1:
        return text
    cue=cues[0]
    before=LINK.sub('',text[:cue.start()])
    after=text[cue.end():].lstrip('，,、 ')
    intro=INTRO.match(after)[0]
    repeated=re.match(r'(?:我想喝|我想吃|我想去|我想要|我要|我选|我要去|我准备去|我打算去|订|点|选|喝|吃)',after)
    if repeated and repeated[0] in before[-10:]:
        intro=repeated[0]
    if not before or not after or NOT.search(before[-10:]) or NOT.search(after):
        return text
    # In fluent speech "不对" can predicate the previous noun. A detached
    # correction marker or an explicit change verb is required.
    if cue[0]=='不对' and not (LINK.search(text[:cue.start()]) or intro.startswith(('改','换','应该'))):
        return text
    for skip in dict.fromkeys([len(intro),0]):
        revised=after[skip:]
        selection=pair(before,revised)
        if selection is None and (verb:=SUFFIX.search(before)):
            if match:=pair(before[:verb.start()],revised):
                l,r=match
                if revised[r:].startswith(verb[0]):
                    selection=l,r
        if selection is None:
            continue
        start,end=selection
        if before[start:]==revised[:end] or re.search('不|没|再|还|都|也|另|每|各|原本|之前|原来|例子',before[max(0,start-5):start]):
            continue
        if re.match('或者|还是|才|也|并且|的意思|不|仍然|还要',revised[end:]):
            continue
        # The entire output is a deletion, including any separator before
        # the repair cue. Preserve every symbol outside this local edit.
        return before[:start]+revised
    return text


def revise(editor,text):
    out=resolve(text)
    if out!=text:
        return out,dict(explicitRevision=1)
    if CUE.search(text):
        return text,dict(revisionDeferred=1)
    return editor.analyze(text,faithful=True)

