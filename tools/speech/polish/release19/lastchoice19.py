"""Confirm a late replacement by aligning both independent turn taggers.

Only used by the opt-in rewrite. A candidate supplies the exact source
offsets of the withdrawn and surviving spans. Context, an unresolved
audio marker, a competing speaker or a later condition prevents a cut.
"""
import re
import math
from dataclasses import dataclass
import boundaries19 as guard
from decide import RevisionFilter as R


RISK = re.compile(
    r'[；;？?\s\d、+/-]|费用|账户|签收|快递|地址|电话号|人名|名字|先生|女士|师傅|电话联系|'
    r'患者|至少|大约|左右|也许|其实|不确定|可能|估计|大概|不见得|不算|前面|后面|看情况|先别|'
    r'都行|可以不|能否|另[一外]|一起|还得|两[人个种位项套件]|都要|同时|分开|有的|原先|'
    r'等[他她你]|他[会说问]|她[会说问]|分别|轮流|换回来|还是得|候选|选项|答案|谁说|一共|'
    r'暂时|听说|还没|昨天|这两个|三个|我说的|意思是|比如|保留|不要|不让|没说|反对|连同|两边|'
    r'或[者是]|再说|下次|各自|先后|前者|后者|不同|都[能可以]|一起|之一|也要|还有|仍[然旧]')
TAIL = re.compile(
    r'[1-9一二三四五六七八九零两十百]|又|也|还|谁|还是|改|换|都|并|等等|不|否|而|再|别|选|下周|'
    r'这周|星期|周[末天日]|以后|先|刚才|的话|如果|否则|之前|另外|给[他她]|[他她]们?|等我')
VALUE = re.compile(r'[一-鿿]{2,5}')
UNSAFE = re.compile(r'[你他她它我您谁没无未不非别都仅才也应要和给新旧那这某须号或零〇两一二三四五六七八九十百千万]|'
                    r'数量|数额|岁数|字数|总数|分数|公司|同事|老师|学生|老板|经理|阿姨|师傅|大哥|朋友|老[王李陈赵]|小[王李陈赵]|小时|分钟')
CUE = re.compile(r'(?:[啊哦呃嗯唉诶噢哎]{0,3})(?:不对|说错了?|错了|不是|不|口误|不对不对|我说错了|我弄错了)')
VERIFIED = re.compile(r'(?:哦|哎|呃|啊)?我(?:刚刚?|又|已经|再)?(?:确认|核实|核对|查|看|翻到|查到|找到了?)'
                      r'(?:过了|过|了|了一下|过一遍|清楚了|完了|好了)')
DAY = r'(?:上|下|本|这)?(?:周|星期|礼拜)[一二三四五六日天]'
TRIP = re.compile(r'(?P<date>'+DAY+r')(?P<action>开会|见面|碰面|集合|出发|休息|彩排|训练|录制|上课|排练|'
                  r'开场|上台|比赛|聚餐|开业|完工|开工|到货|送到|上线|开幕|放假|上班|交稿|发布|开学|报到|返回)')
BUY = re.compile(r'(?P<who>我|咱们|我们|咱)?(?P<verb>买|选|穿|拿|用|订|要|挑|点|换|吃|喝)(?P<first>[一-鿿]{2,5}?)(?:吧)?')
SLOT = re.compile(r'(?P<key>第[一二三四五六七八九十](?:节课?|堂课?|门|科|场|轮|排|组|项|段|节课|题|个节目|首歌))'
                  r'(?P<verb>是|选|用|上|叫|安排|改成)(?P<first>[一-鿿]{2,5})')
ACT = re.compile(r'(?P<person>小伙子|小朋友|姑娘|小姑娘|师兄|师姐|哥哥|姐姐|弟弟|妹妹|爸爸|妈妈|'
                 r'他|她|他们|她们|你|你们|同学|同事)(?P<action>(?:陪|带|帮|教|领|送|接)你(?:们)?'
                 r'(?:过去|回去|上去|下来|回来|去|来|走|一下|找|看|拿|取|买|做|练习|看看))')
SAID = re.compile(r'(?:[哦呃哎噢啊]{0,2})(?:不对|不是|说错了|我说错了|我记错了|我弄错了|我说反了)')


@dataclass(frozen=True)
class Replace:
    kind: int
    old: tuple
    new: tuple
    value: str
    moved: tuple = ()


def clean_choices(*words):
    return (len(set(words))==len(words)
            and all(VALUE.fullmatch(w) and not UNSAFE.search(w) for w in words)
            and not any(i!=j and u in v for i,u in enumerate(words) for j,v in enumerate(words)))


def tail(text, parts, last):
    if last>=len(parts) or len(parts)>last+2:
        return
    rest = text[parts[last][2]:]
    if len(parts)>last+1 and (TAIL.search(rest) or len(parts[-1][0])>10):
        return
    return rest


def candidates(text, parts):
    # A complete final decision after naming an interim alternative.
    v = [p[0] for p in parts]
    if len(v) in (4,5) and R.filler.fullmatch(v[1]) and (first:=BUY.fullmatch(v[0])):
        middle = re.fullmatch(r'(?:换|改成|换成|改买|改选)([一-鿿]{2,5})',v[2])
        final = re.fullmatch(r'(?:我)?(?:想了想|想了一下|考虑了一下|想想|最后|决定了)(还是|就)'
                             r'('+first['verb']+r')([一-鿿]{2,5}?)(吧|呢)?',v[3])
        after = tail(text,parts,3)
        if (final and middle and after is not None and not v[3].startswith('我')
                and clean_choices(first['first'],middle[1],final[3])):
            start = parts[3][1]
            yield Replace(21,first.span('first'),(start+final.start(2),start+final.end(3)),
                          (first['who'] or '')+v[3][final.start(1):]+after)
    # A date was revised twice and checked explicitly. Copy the sole
    # predicate, never transfer another speaker, time or obligation.
    if len(v) in (5,6) and CUE.fullmatch(v[1]) and VERIFIED.fullmatch(v[3]):
        first = TRIP.fullmatch(v[0])
        final = re.fullmatch(r'(?:是|确认是|定在|确定是|就定在)('+DAY+r')',v[4])
        after = tail(text,parts,4)
        if (first and final and after is not None and re.fullmatch(DAY,v[2])
                and len({first['date'],v[2],final[1]})==3 and not any(w in after for w in (first['action'],first['date'],v[2]))):
            j = parts[4][1]
            yield Replace(22,first.span('date'),(j+final.start(1),j+final.end(1)),
                          final[1]+first['action']+after,first.span('action'))
    # An explicitly corrected schedule entry with an identical key. The
    # intermediate alternative must itself be labelled as withdrawn.
    if len(v) in (5,6) and R.filler.fullmatch(v[1]) and SAID.fullmatch(v[3]):
        first = SLOT.fullmatch(v[0])
        final = SLOT.fullmatch(v[4])
        after = tail(text,parts,4)
        if (first and final and after is not None and first['key']==final['key']
                and first['verb']==final['verb'] and text.count(first['key'])==2
                and clean_choices(first['first'],v[2],final['first'])):
            yield Replace(23,first.span('first'),(parts[4][1],parts[4][2]),v[4]+after,parts[2][1:])
    # A self-correction naming the speaker explicitly. Keep the entire
    # repeated predicate, including its object, in the second clause.
    if len(v) in (3,4) and SAID.fullmatch(v[1]) and (first:=ACT.fullmatch(v[0])):
        after = tail(text,parts,2)
        if (v[1] not in ('不','不是') and v[2]=='我'+first['action'] and after is not None
                and not R.actors.match(after.lstrip('，,')) and not re.search('他|她|你|我|们|让|叫|给|请|问|找',after)
                and text.count(first['action'])==2):
            yield Replace(24,(0,len(v[0])),parts[2][1:],v[2]+after)


def agrees(choice, plans):
    a,b = choice.old
    c,d = choice.new
    if not 0<=a<b<c<d or len(plans)!=2:
        return False
    for p in plans:
        if (not math.isfinite(p.score) or not math.isfinite(p.minimum)
                or p.mode!=(2 if choice.kind==23 else 1) or p.minimum<.48
                or p.score<(.55 if choice.kind==23 else .91)):
            return False
        def marked(pair,role):
            i,j = pair
            return any(k==role and left<=i<j<=right for k,left,right in p.groups)
        if not marked((a,b),1) or not marked((c,d),3):
            return False
        if choice.moved and not marked(choice.moved,1 if choice.kind==23 else 5):
            return False
        if not any(k==2 and left>=b and right<=c for k,left,right in p.groups):
            return False
        if any(k==4 and left<c for k,left,_ in p.groups):
            return False
    return max(p.score for p in plans)>=.94


def review(editor,text,result,*,context='',terms=(),audit=None,plans=None):
    if (context or terms or not isinstance(text,str) or not 10<=len(text)<=68
            or result[0]!=text or guard.reserved(audit)
            or R.literal(text) or R.separate.search(text) or RISK.search(text)
            or not re.fullmatch('[一-鿿，,。！!]+',text)
            or any(result[1].get(k) for k in ('verbatim','reportedSpeech','keepSpeaker','keepTerm'))
            or any(v and 'fallback'in key.lower()for key,v in result[1].items())):
        return result
    parts = list(R.clauses(text))
    if not 3<=len(parts)<=6 or any(text[b:c] not in ('，',',') for (_,_,b),(_,c,_) in zip(parts,parts[1:])):
        return result
    choices = list(candidates(text,parts))
    if len(choices)!=1:
        return result
    choice = choices[0]
    # The ordinal key must appear twice. Ignore this single repetition
    # when scanning for multiple alternatives and independent decisions.
    surface = text
    if choice.kind==23:
        key = SLOT.fullmatch(parts[0][0])['key']
        surface = text.replace(key,'同项')
    if (guard.hold(surface) or R.stop.search(surface)
            or any(k in choice.value for k in ('还是还是','是是','了了','的的'))
            or not 5<=len(choice.value)<len(text) or len(choice.value)<.30*len(text)):
        return result
    if plans is None:
        if not hasattr(editor,'heads') or not all(n in editor.heads.text for n in ('dialog','turn')):
            return result
        from argument19 import Evidence
        plans = Evidence(editor,text).plans()
    if not agrees(choice, plans):
        return result
    return choice.value,dict(explicitRevision=1,sourceProjection=int(choice.kind!=22),
                             retainedAction=int(choice.kind==22),structuredRepair=choice.kind,
                             agreementHeads=2)
