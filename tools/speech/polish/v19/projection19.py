"""Reconstruct arguments of a confirmed self-correction for the opt-in preview.

Only the revision head's final answer can supply a new value. Recover a
shared predicate, object or qualifier by alignment with the old frame. Keep
the material after the repair verbatim, including any negative constraint.
If there is a second reading of a slot or the repair is conditional, defer.
"""
from dataclasses import dataclass
from collections import Counter
import re
import numpy as np

from audio18 import clean
from spans19 import positions,PUNCT
from scope19 import DAY,PERIOD,CLOCK
from spoken19 import NUM,UNIT
from settle19 import REASON
import revise19 as rev
import across19 as across

CUT=re.compile('[，,。；;！! ]+')
FILL=rev.FILL
SPLIT='，,。；;！! '
BOUND=re.compile(r'(?:改口|更正|纠正|口误|前后两句|原来的?|说错.{0,2}|讲错.{0,2})(?:也|都|一起|那段|的部分|还是|的话|时|过程|要|得|请|给我|需要|要给我|也要|也得|还得){0,4}(?:留下|记录|写下|保留|记下|录下|记着)|'
                 r'原话|当时的|剧中|故事里|写着|提示词|背[了一着]|背诵|朗诵|模仿|(?:排练|彩排)(?:这|那|时|过|了|中|的[那这])|还原|'
                 r'停顿|练过|练了|示例|举例|故事情节|历史记录|念一遍|转述|版本变更|两种说法|对话|原来叫|'
                 r'以前叫|从前叫|当年叫|上个?版本|前后顺序|(?<!收回)[那这]句话|台词|语气词|'
                 r'(?:换成|改成|改为|改到|换到)[一-鿿]{1,14}(?:(?:了|的)?(?:以后|之后|那年|那天|的时候|的事|这件事)|后(?:来|就|效果|才|又|再|更|一直|一直都))')
ASK=re.compile(r'[?？](?:$|[^。？！?]{0,4}$)|(改成|换成|改为).{0,10}了?吗|(?:还|也|都)?没定|定了没|还要看|拿不准|听谁的|未定|还没决定|'
               r'别.{0,3}改成|先不改|有没有|不一定|没说要|不是说让|不同意|不代表|没让|没说过|没说要|不接受|'
               r'如果不|若是|还是说|只是(?:说|建议|问)|谁也|还在讨论|备选|旧版本|当初|原先是|不同意见|还没想好|'
               r'假定|假使|本来是|其实是说|再决定|原本是|两种都|两次都|都要去|也要去|轮换|轮流|我也说过')
DENIED=re.compile('没|不要|别|不必|不用|不可|不准|未|只能|不再|不想|不能|不肯|拒绝|否认|千万|一定|并非|不能|要求|禁止|避免|万一|除非|否则')
FLOW=re.compile('(?<!最)后来|以后又|上次是|原来是|那时|当时|那一年|上一[场次版]|第一次|后来才|本来叫|先是|旧的叫|曾经')
AGENT=re.compile(r'人家|有人说|听说|你说|转告|大家说|(?<![给向对跟])(?:别人|他|她|他们|她们|爸爸|妈妈|老师|师傅|同学|经理|朋友)说')
REPORTED=re.compile(
    r'(?<![给向对跟和让叫请托找喊])(?:爸爸|妈妈|家长|老师|班长|同事|同学|同桌|朋友|领导|主管|老板|师傅|同伴|邻居|队长|组长|客户|'
    r'我[爸妈哥姐弟妹爷奶叔姨舅姑]|老[师板]|助理|前台|导游|别人|对方|家里人|同组的人|他(?:们)?|她(?:们)?|'
    r'小[一-鿿]|老[一-鿿]|[一-鿿](?:主任|经理|医生|教授|队长|老师|师傅|同学|女士|先生))'
    r'(?:当时|还|再|也|就|刚|刚才|已经|上次|现在|总|经常|之前|昨天|今天|刚刚|当面|明确|明确地|悄悄|又|才|曾|'
    r'跟我|和我|跟我们|对我|对大家|给我|发消息|来电话|打电话|当面|微信上|原来|本来|是|一直|亲口|特意|专门|这样){0,4}'
    r'(?:说|讲|提到|告诉我|回复|提醒|叮嘱|要求|交代|叫我|表示|通知我)(?:过|了|的|是|要|我们|我)?'
    r'(?=[，,。：:；;]|[一-鿿]{1,16}[，,。；;])')
FINAL=re.compile(r'最后|最终|确定是|确实|确认是|就定|干脆|还是按|到底选')
WHY=re.compile(r'在修|风大|有风|下雾|台风|有雨|降雪|没开|还在修|关闭|封了|值班|上课|限行|太.{1,2}了|太晚|'
               r'有点挤|提前|太紧|停[水电]|哑了|卖光|赶不|歇着|来不|有车|不方便|晚班|太硬|要用|不够|'
               r'坏了|还要|出门|得去|用不|赶车|不开|有点事|只剩|还剩|不喝|不吃|不去|都满|得上班|'
               r'放了|客满|有雾|[无没]票|[扭摔]了|[腿腰脚头]疼')
PAUSE=re.compile(r'(?:(?:啊|哎|呃|嗯|唉|哦|诶|噢|呀|欸|不不)+|不|不对(?:不对|了)?|不是|不行|等会儿?|等等|等一下|'
                 r'等下|先等等|再等一下|再等会|算了|别|改一?下吧?|改成|我忘了|忘了|我刚想起来了?|我想起来了?|'
                 r'抱歉|不好意思|对不起|我改主意了|我再想想|我再看一遍|我看看|想错了|又记错了|哎呀|我收回)')
META=re.compile(r'(?:我)?(?:刚|刚刚|刚才|又|再)?(?:查|对|核对|看|算|称|量|确认|问|想|数|估)(?:过|好了?|了一下|了一遍|了|少了|清楚了?|完了?)')
LABEL=re.compile('(?:我)?(?:说|指|讲)的是[一-鿿]{1,3}(?:数|号|量|间|格|码|度|次)')
VALUE=re.compile(r'^(?:哎|诶|嗯|呃|哦|啊|不好意思|等一下|等等|等会儿?|还是|我看|那就|要不|不对|我确认了|'
                 r'最后|最终|干脆|才是|改成|换成|改为|改到|改用|确定|确实|决定|其实|应该是|是|一共|就|要|得|还得|就定|要用|就用|还是要|用|拿|带|换|买|选|来|订|定|约|称|写|留|取|给)*')
CLOSE=re.compile('(?:就够了?|就行了?|可以了?|正好|吧|才对|才是|好了?|啊|呀|就好|就可以|就可以了)$')
THEN=re.compile(r'(?:吃完|等到|过了|下完|开完|看完|上完|做完)[一-鿿]{1,5}?(?:之后|以后|后|就)')
JOIN=re.compile('(?:不对|等下|等等|等一下|改成|换成|等会儿|算了|不行|还是不|不是|改一下|说错|口误|后悔|作废|再改)')
# Prefixes including the day and period are kept when the speaker only
# corrects the clock. A corrected day is not a corrected hour.
WHEN=re.compile(r'(?:(?:'+DAY+r')(?:(?:'+CLOCK+r')|(?:'+PERIOD+r'))?|'+CLOCK+r'|'+PERIOD+r'|今晚|今早|明早|明晚)')
LARGE=r'(?:'+UNIT+r'|根|包|排|晚|个|朵|趟|盆|箱|个半|分钟|趟|斤|圈|档|行|列|座|顿|扇|双|场|串|支|本|张|罐|杯|袋|节|天|首|周|公里|月|秒|分|厘米|毫米|小时)'
QUANTITY=re.compile(r'第?(?:'+NUM+r'|半)(?P<unit>'+LARGE+r')(?:半|多|左右)?')
DIRECTION=re.compile('[东西南北左右前后](?:边|侧|门|排|面|区|厅|口|座|楼|站|方|岸|段|端)')
SCALE=re.compile('(?:[大中小]号|[上下中]铺|[大中小]杯|[大小中]份|[大中小]码)')
AXES=[('time',WHEN),('amount',QUANTITY),('direction',DIRECTION),('scale',SCALE)]


@dataclass(frozen=True)
class Parts:
    text:str
    head:str
    body:str
    moving:str
    cue:str
    new:str
    rest:str
    probability:float
    boundary:float


def predicted(editor,s):
    scores=editor.score('revision',s)
    kind,_,ptr,_=positions('revision',scores)
    p,e,q,u,v=map(int,ptr.argmax(0))
    confidence=float(np.exp(kind.max()))
    bound=float(ptr.max(0).mean())
    timed=bool(re.search('之前|以前',s[p:e]) and re.search('之后|以后',s[u:v]) and '改' in s[q:u])
    if (not 0<=p<e<=q<=u<v<=len(s) or int(kind.argmax())!=1+int(q>e)
            or confidence<(.90 if timed else .963) or bound<-.30 or np.min(ptr.max(0))<-.92 or not np.isfinite(scores).all()):
        return
    answer,tail=s[u:v],s[v:]
    if (not 1<=len(answer)<=22 or s[p] in PUNCT or answer[0] in PUNCT or
            re.search('[?？:：]',s) or JOIN.search(tail) or tail and tail[0] not in PUNCT+'啊哦呀嘛呗了吧的呢才就'):
        return
    return Parts(s,s[:p],s[p:e],s[e:q],s[q:u],answer,tail,confidence,bound)


def filler(s):
    t=s.lstrip(FILL)
    return bool(PAUSE.fullmatch(s) or PAUSE.fullmatch(t) or
                re.fullmatch(r'(?:[我刚才又是的嘴顺序还把这下不好意思前一说个]{0,10})?'
                             r'(?:[讲说记弄叫报算读看想数搞量选称](?:的|得)?(?:错|反|岔|混|颠倒|多|少|不对)|口误|嘴瓢)了?(?:一下)?',t))


def temporal(old,new):
    """Replace a date or hour, retaining any independent field."""
    def parts(s):
        if s in ('明早','明晚','今早','今晚'):
            return s[0]+'天','早上' if s[1]=='早' else '晚上',''
        day=re.match(DAY,s)
        date=day[0] if day else ''
        t=s[len(date):]
        period=re.match(PERIOD,t)
        part=period[0] if period else ''
        return date,part,t[len(part):]
    a,b,c=parts(old)
    x,y,z=parts(new)
    if not (a and x or c and z or b and y or b and z or a and y and c and z):
        return
    if (b and not y and z and re.match('十[三四五六七八九]|二十|1[3-9]|2[0-3]',z)) or (
            c and not z and y and b!=y and not x):
        return
    if a and a[0] in ('上','下','本','这') and x and re.match('周|星期|礼拜',x):
        x=a[0]+x
    return (x or a)+(y or b)+(z or c)


def substitute(old,new,kind):
    if old==new:
        return new
    if kind=='time':
        return temporal(old,new)
    if kind=='amount':
        a,b=QUANTITY.fullmatch(old),QUANTITY.fullmatch(new)
        if not a or not b or a['unit']!=b['unit'] or a['unit'] in ('点','周') or (
                old.endswith(('多','左右')) and not new.endswith(('多','左右'))):
            return
        return ('第' if old.startswith('第') and not new.startswith('第') else '')+new
    if old[-1]==new[-1]:
        return new


def objects(old,short):
    """The repeated verb is an anchor, not permission to drop the rest."""
    if not short or old==short:
        return old
    if old.startswith(short) and len(old)-len(short)<=10:
        return old
    if short.startswith(('再来','再去')) and old.startswith(('过来','过去')) and old[1]==short[1]:
        return short+old[2:]
    if len(short) in (2,3) and short[0] in '去来给在到找带帮向' and old.startswith(short[0]):
        predicate=short[1:]
        if (old.count(predicate)==1 and predicate[0] in '接拿找买订讲送借还取挑带看办开搬领' and
                not DENIED.search(old) and not WHEN.search(old) and old.index(predicate)<=5):
            return old
    if old.endswith(short) and len(short)>=2:
        return old


def slot(origin,answer):
    """One replaceable field and all its remaining words, or no answer."""
    candidates=set()
    for kind,pattern in AXES:
        prev=list(pattern.finditer(origin))
        nxt=list(pattern.finditer(answer))
        if len(prev)!=1 or len(nxt)!=1:
            continue
        a,b=prev[0],nxt[0]
        value=substitute(a[0],b[0],kind)
        if value is None:
            continue
        left,right=origin[:a.start()],origin[a.end():]
        first,last=answer[:b.start()],answer[b.end():]
        last=CLOSE.sub('',last)
        if len(first)>9:
            continue
        if (first and not left.endswith(first) and not VALUE.fullmatch(first)) or (
                first in ('给','要','来') and left and first!=left[-1]):
            continue
        if kind=='direction' and (m:=re.fullmatch('([这那][间台个排家栋只张座件层])',last)):
            if not right.startswith('的') or len(right)<3:
                continue
            last=m[1]+right[1:]
        elif kind=='time' and last and not right and re.match('(?:才|就|再|来|到|走|去|出发)',last):
            pass
        elif last!=right:
            last=objects(right,last)
        if last is not None:
            candidates.add(left+value+last)
    if len(candidates)==1:
        return candidates.pop()


AT_PLACE=re.compile(r'(?P<verb>去|到|往|在|从|走|沿|逛)(?P<where>[一-鿿]{1,8}?)(?P<action>接|送|写|学|跑|打|吃|拍|买|拿|领|喝|做|取|看|找|骑|练)(?P<thing>[一-鿿]{0,5})')
ORIENTATION=re.compile(r'(?:放|放到|放在|定在|设在|摆到|摆在|摆|安排在|约在|挂到|挂在|挂|停在|停靠在|移到|挪到|搬到|换到|交给|搬去|移去|订在|停|换到|改在)')
ACTION=re.compile(r'(?P<verb>带|订|拿|选|用|看|去|给|让|叫|找|约|留|送|画|做|买|点|租|喝|穿|走|坐|上|开|写|挑|打|来|换|拍|住|吃|蒸|煮)(?P<object>[一-鿿]{1,10})')
ANIMATE=r'(?:[小老阿][一-鿿]|[一-鿿](?:老师|师傅|经理|工)|姐姐|妹妹|弟弟|哥哥|爸爸|妈妈|孩子|小孩|[我你他她])'
ASSIGN=re.compile(r'(?:请|叫|让|换|找|由|给)?('+ANIMATE+r')(?:来|帮忙|帮着|去)?(组织|主持|开车|带队|拍|接|送|讲|取|买|拿|做|领|值|签)([一-鿿]{0,6})')
QUALIFIER=re.compile(r'限制|只有|才可以|之后|之前|以前|以后|都|一起|需要|先|再|在家|恰好|正好|原来|等到|各|仅|也|只|又|大概|可能|还得')
COPY_OBJECT=re.compile(r'[^一-鿿]|[有的地得着了又再先才跟和去给了完后去来想用]|要|也|别|刚|今天|明天|应该|如果|孩子们|[零一二三四五六七八九十两百]')
LOCATION=re.compile(r'(?:边|侧|口|前|后|路|头|层|楼|下面?|上[边面]?|里[面头]?|旁边|站|厅|间|台|馆|公园|室|场|处|家|心|外|中|中间|门|桌|房|店|屋|柜|梯|墙|面|街|市|院|那儿)$')


def normalize(value):
    value=re.sub('^(?:(?:还是|改成|换成|改为|改到|改用|最终|最后|干脆|那就|确定|确实|决定|应该是|要不就|那就|是|最终就|就))+','',value)
    return CLOSE.sub('',value)


def anchored_task(a,b):
    """Both the type of action and its retraced object must agree."""
    x,y=AT_PLACE.fullmatch(a),AT_PLACE.fullmatch(b)
    if x and y and x['action']==y['action'] and x['verb'] in '去到在' and y['verb'] in '去到在':
        if not y['thing'] and x['thing'] and not COPY_OBJECT.search(x['thing']):
            return b+x['thing']
        if x['thing']==y['thing'] and x['thing']:
            return b
    first,second=ORIENTATION.match(a),ORIENTATION.match(b)
    if first and second:
        old,new=a[first.end():],b[second.end():]
        if not (1<=len(old)<=8 and 1<=len(new)<=9) or QUALIFIER.search(old+new):
            return
        if ((first[0]==second[0] and (LOCATION.search(old) or LOCATION.search(new))) or
                first[0]!='交给' and second[0]!='交给' and LOCATION.search(old) and LOCATION.search(new)):
            return b
    x,y=ASSIGN.fullmatch(a),ASSIGN.fullmatch(b)
    if x and y and x[2]==y[2] and x[1]!=y[1] and (x[3] in ('过去','过来','回去','回来') or not COPY_OBJECT.search(x[3])):
        if x[3]==y[3]:
            return b
        if x[3] and not y[3] and len(x[3])<=4:
            return b+x[3]


def geometry(parts,origin,solution,reason):
    """Complement of a retraced action. Splice only at predicted boundaries."""
    head=parts.head
    if not origin.startswith(head):
        return
    old=origin[len(head):]
    if not old or len(old)>18:
        return
    core=normalize(solution)
    if not core or DENIED.search(old+core):
        return
    if (head and head.endswith(('我','你','我们','咱们','我想','他','她','他们','她们'))
            and core[0] in '我你他她咱' and core[0] in head[-2:] and len(core)>2):
        core=core[1:]
    # A specific condition that was present before the repair remains literal.
    if (core==old or old.endswith(core)) and reason:
        return
    if reason and old.startswith('你') and re.fullmatch('[小老阿][一-鿿]',head) and reason.startswith('你') and '换' in parts.cue:
        task=anchored_task(old,parts.new)
        if task:
            return '换'+task
    direct=anchored_task(old,core)
    if direct and reason:
        return head+direct
    if reason:
        m=re.fullmatch('我给('+ANIMATE+')(讲|送|拿|买|找|读|做)([一-鿿]{1,4})',old)
        if (m and core=='你给他'+m[2] and m[1] not in ('我','你','她','他')
                and not COPY_OBJECT.search(m[3]) and reason.startswith('我') and '他' not in reason):
            return head+'你'+old[1:]
        earlier=re.match(r'^(今晚|明晚|今早|明早|后天|今天|明天|昨天|晚上|中午|下午|上午)(.+)',origin)
        later=THEN.match(core)
        if earlier and later and len(core)>later.end():
            task=objects(earlier[2],core[later.end():])
            if task:
                return core[:later.end()]+task
        # Earlier recipient is an argument, not part of the withdrawn time.
        older=re.fullmatch(r'('+DAY+'|'+PERIOD+r')(给[一-鿿]{1,4}?)(洗|讲|送|买|拿|取|看|找|做|写|读)([一-鿿]{1,4})',origin)
        if older and re.fullmatch('(?:'+DAY+'|'+PERIOD+')'+older[3],core) and not COPY_OBJECT.search(older[4]):
            return core[:-1]+older[2]+older[3]+older[4]
    if old[:2]==core[:2] and len(old)>=4 and len(core)>=4 and rev.SLIP.search(parts.cue):
        # Command and subject are both repeated around a change of order.
        if re.search('之前|以前',old) and re.search('之后|以后',core):
            return head+core
    # A complete second predicate may replace the first. An embedded subject
    # or unmentioned purpose, direction or patient must not disappear.
    a,b=ACTION.fullmatch(old),ACTION.fullmatch(core)
    if (a and b and ('改' in parts.cue or '换' in parts.cue or FINAL.search(parts.cue))
            and a[1]==b[1] and len(a[2])<=6 and len(b[2])<=7 and
            not QUALIFIER.search(a[2]+b[2]) and not WHEN.search(old+core) and
            not re.search('给|替|从|到|带|替|接|拿|找|帮',a[2])):
        if (a[2][0]==b[2][0] or a[2][-1]==b[2][-1] or
                a[1]=='去' and reason and a[2][0] in '看逛游玩赏吃喝' and b[2][0] in '看逛游玩赏吃喝'):
            return head+core
    # Same subject, same destination and explicit retraction of transport.
    who=re.match('^(我们|咱们|我|你|他|她)',old)
    if (who and core.startswith(who[0]) and not reason and
            re.fullmatch(r'(?:走|搭车|坐车|开车|骑车|步行|打车|坐公交|坐地铁)(?:去|回来|来|回去)',old[who.end():]) and
            old[-2:]==core[-2:] and core[who.end():-2] in ('走','搭车','坐车','开车','骑车','步行','打车','坐公交','坐地铁')):
        return head+core


BLAME=re.compile(r'(?:怕|担心|免得|防止|提醒|以为|避免|可能是|是不是|万一|要是|如果)?'
                 r'(?:你们?|您|他[们]?|她们?|对方|别人|人家|同事|朋友|老师|助理|大家)'
                 r'(?:会|也|又|都|还|再|总|刚才|上次|之前|自己|可能|肯定|是不是|老是|不小心|又一次){0,3}'
                 r'(?:记|写|念|说|认|讲|读|听|抄|报|搞|弄|想)(?:错|反|岔|混|漏|颠倒)')
UNFINISHED=re.compile(r'(?:想了想|想了一下|想一想|我再想想|考虑了?一下|(?:我)?再考虑一下|最终|最后)(?:我|就)?还是(?:要|写|去|用|做|订|选|换|定|按|买|吃|拿|来|坐|穿)')
SHARED=re.compile(
    r'(?P<side>[东西南北左右前后](?:侧|面|边|区|排|门))'
    r'(?P<noun>通道|过道|走廊|大厅|入口|出口|停车场|楼梯|楼梯口|电梯|电梯口|路口|门口|座位|看台|窗台|窗口|车站|站台|教室|会议室|办公室|墙上|桌子|架子|柜子|箱子|房间|仓库|展位|花坛|亭子|平台|长椅|花园|停车位)$')
BAD_JOIN=re.compile(r'请让|让请|往往[东西南北]|请叫|找让|让找|叫请|给让|请找请|在从|让由|给由|让换|请由')
SHIFTED=re.compile(r'把(?P<noun>[一-鿿]{1,6}?)(?P<act>喝|吃|拿|取|买|收|交|送|洗|带|领|看|取|贴|放|写|读|拿走|送走)(?:了|完了?|好)?$')


def preserve_action(a,b):
    """An after/before correction changes the time, never the missing object."""
    old=SHIFTED.search(a)
    if not old:
        return b
    noun,act=old['noun'],old['act']
    if noun in b:
        return b
    if (len(noun)<2 or DENIED.search(noun) or COPY_OBJECT.search(noun)
            or not re.search(r'(?:之后|以后)(?:就|再|去|才|再去|才去)?'+act+'$',b)):
        return
    return b+noun


def projection_check(s,proposed):
    """Audit any preview, including inherited edits with no predicted span."""
    y,meta=proposed
    if y==s:
        return proposed
    if (any(m[0] not in s for m in BAD_JOIN.finditer(y)) or
            UNFINISHED.search(y) and UNFINISHED.search(s) or
            re.search(r'(?:你|他|她|您)说的不是',s) and '不是' not in y):
        return s,dict(revisionDeferred=1,unresolvedScope=1)
    first=CUT.split(s)[0]
    old=SHARED.search(first)
    if old and old['noun'] not in y:
        candidates=[m for m in DIRECTION.finditer(y) if m[0][-1]==old['side'][-1] and m[0]!=old['side']]
        if len(candidates)==1:
            pos=candidates[0].end()
            if (pos==len(y) or y[pos] in SPLIT+'吧啊哦呢啦！!' ) and y[:candidates[0].start()]==first[:old.start()]:
                value=y[:pos]+old['noun']+y[pos:]
                if valid(s,value):
                    return value,dict(meta,sharedLocation=1)
            return s,dict(revisionDeferred=1,keepArgument=1)
    if (before:=SHIFTED.search(first)) and before['noun'] not in y and ('以前' in first or '之前' in first):
        if re.search('之后|以后',y):
            return s,dict(revisionDeferred=1,keepArgument=1)
    return proposed


def final_attribute(z):
    """An intervening 'X 的' is not the end when a second value is explicit.

    The model supplies the original attribute and noun boundaries. Inspect
    only the same axis after the pause and preserve all other requests.
    """
    if not z.moving or not rev.clauses.COUNTED.search(z.head) or not rev.clauses.CONCRETE.search(z.moving):
        return
    if not re.fullmatch(r'[一-鿿]{1,7}',z.moving) or rev.clauses.UNLIKELY.search(z.moving):
        return
    clause=z.cue+z.new+z.rest
    for pattern in rev.clauses.MODIFIERS:
        if not re.fullmatch(pattern,z.body):
            continue
        a=r'(?:'+pattern+r')'
        first=re.fullmatch(
            r'[，,。](?:啊|哦|诶|哎|嗯)?(?:不对|不|说错了|我说错了|换成)[，,]?(?P<mid>'+a+r')的[，,。]'
            r'(?:等等[，,]|等一下[，,]|那)?(?:还是|最后(?:决定)?|最终)(?:要|选|用)?(?P<final>'+a+r')的'
            r'(?P<tail>[吧啊哦]?(?:[，,。！!].*)?)',clause)
        if not first or first['mid'] in (z.body,first['final']):
            continue
        tail=first['tail']
        if (rev.clauses.OPTION.search(tail) or JOIN.search(tail) or FINAL.search(tail)
                or DENIED.search(tail) or re.search('改|确定|还是|或者|再选|那个|那杯|另|两种|一杯|还有|算了|别|等|这句',tail)):
            continue
        return z.head+first['final']+z.moving+tail


def direct(parts):
    h,a,m,k,b,t=parts.head,parts.body,parts.moving,parts.cue,parts.new,parts.rest
    if CUT.search(a+m+b) or DENIED.search(a+m+b):
        return
    cue=re.sub('['+FILL+SPLIT+']','',k)
    rejected=re.fullmatch('不是(.{1,8}?)是',cue)
    if rejected and rejected[1]==a and h.endswith(('只','把','件','个','台','根','套','块','包','瓶','杯','壶','盆','本','张','盒','袋','碗','支','双','条','辆','是')):
        if 1<=len(b)<=6 and not re.search('也|另|都|还|让|给|跟|或|和',b):
            return h+b+m+t
    # Preserve the order of the unchanged subject and all its dependents.
    if (rev.SLIP.search(k) or '改' in cue) and len(a)>=4 and len(b)>=4 and a[:2]==b[:2] and not m:
        if re.fullmatch(r'[一-鿿]{2,6}(?:之前|以前).+',a) and re.fullmatch(r'[一-鿿]{2,6}(?:之后|以后).+',b):
            extended=preserve_action(a,b)
            if extended:
                return h+extended+t
    return


def swapped(s):
    # Explicit two-row inversion. Require both attributes, both values and
    # both revised assignments verbatim, including any final restriction.
    z=re.fullmatch(r'(?P<a>[上下前后左右](?:边|面|方|侧))(?P<q>那[排行个列层]?|的那[排个层])?'
                   r'(?P<verb>放|摆|写|挂|贴|装|印|放着|摆着)(?P<x>[一-鿿]{2,5})[，,]'
                   r'(?P<b>[上下前后左右](?:边|面|方|侧))(?P=verb)(?P<y>[一-鿿]{2,5})[，,。]'
                   r'[啊哦哎嗯]?(?:我)?(?:顺序)?(?:说|讲|弄|记)(?:反|颠倒)了?[，,]'
                   r'(?P<final>(?P=a)(?P=verb)(?P=y)[，,](?P=b)(?P=verb)(?P=x))(?P<tail>[，,。！!].*|)',s)
    if not z or z['a']==z['b'] or z['x']==z['y'] or JOIN.search(z['tail']) or DENIED.search(z['x']+z['y']):
        return
    return z['final']+z['tail']


def compatible(original,extra,answer):
    """An intermediate alternative has to occupy the same role. Do not
    mistake a new command, qualification or justification for that value."""
    extra=normalize(extra)
    if not extra or len(extra)>8 or DENIED.search(extra) or QUALIFIER.search(extra):
        return False
    for name,pattern in AXES:
        first=list(pattern.finditer(original))
        last=list(pattern.finditer(answer))
        mid=pattern.fullmatch(extra)
        if (mid and len(first)==len(last)==1 and substitute(first[0][0],mid[0],name)
                and substitute(mid[0],last[0][0],name)):
            return True
    if (len(extra)<=4 and extra[-1] in '站口门厅楼茶路街室面房店' and
            original.endswith(extra[-1]) and answer.endswith(extra[-1])):
        return True
    if (len(extra) in (2,3) and (m:=ACTION.fullmatch(re.sub('^(?:我们|咱们|你|我|先|再)+','',original))) and (n:=ACTION.fullmatch(answer))
            and m[1]==n[1] and m[1] in '画挑选订买吃喝拿' and
            re.fullmatch(r'一[份件杯壶只套个碗张串把][一-鿿]{2,3}',m[2]) and m[2][:2]==n[2][:2]):
        return True
    if (len(extra)<=5 and original.endswith(extra[-1]) and re.match('(?:点|买|拿|给我来)[杯壶瓶碗份]',original)
            and re.match('(?:点|买|拿|来)[杯壶瓶碗份]',answer) and original[1]==answer[1]):
        return True
    if len(extra) in (2,3) and extra[-1] in '室区堂舍楼馆场店站' and LOCATION.search(answer) and ORIENTATION.search(original):
        return True
    return False


def chunk(parts):
    """Split only at pauses preceding the *predicted* answer."""
    before=parts.head+parts.body+parts.moving+parts.cue
    pieces=CUT.split(before.strip(SPLIT))
    if len(pieces)<2 or len(pieces)>9:
        return
    # The head sometimes carries an independent sentence. Avoid moving a
    # reason across it, even when the first word of that sentence repeats.
    origin=pieces[0]
    if not origin or len(origin)>32 or DENIED.search(origin):
        return
    answer=parts.new
    last=pieces[-1].lstrip(FILL)
    terminal=bool(FINAL.search(last))
    if last and len(last)<=10 and re.fullmatch(r'(?:最后|还是|最终|再|确定|确实|干脆|那就|就|应该|就是|其实|换|要|改|改成|换成|改到|改用|才是|是|麻烦|来|得|一共|选|用|定|订|按|买|拿|请|给|找|换到|只|写|留|想|再来|就用|来点|就选|挑|来一|最终要|来一份|确认|决定|写成|约|调到|要用|就定|改成用|改为)+(?:了)?',last):
        pieces.pop()
        if last in ('换','用','选','订','找','约','买','拿','要','留','得','给') and not answer.startswith(last):
            answer=last+answer
    if not pieces[1:] or not answer or CUT.search(answer) or re.search('(?:不是|不要|别|不去|不叫|不拿|不|不用)$',before):
        return
    strong=bool(rev.SLIP.search(before) or re.search('不对|不是|不行|[哦啊哎呃嗯]不|算了|换成|改[成到]|改一下|我忘了|最终|最后|确实',before))
    pause=bool(re.search(r'(?:[,，。；;]|^)(?:['+FILL+']*)?(?:等会儿?|等一下|等等|等下)',before))
    reason=[]
    intermediate=[]
    for part in pieces[1:]:
        token=part.lstrip(FILL)
        if not token or filler(part) or META.fullmatch(token):
            continue
        if LABEL.fullmatch(token) and terminal:
            continue
        if ('等' in token[:1] or token.startswith('算了')):
            token=re.sub('^(?:等会儿?|等一?下|等等|算了)','',token)
        if not token or META.fullmatch(token):
            continue
        if terminal and re.fullmatch('我(?:刚才|刚刚|刚|又)?(?:选|看|挑|记|弄)错[一-鿿]{2,4}',token):
            reason.append(token)
        elif (WHY.search(token) or REASON.search(token)) and not (JOIN.search(token) or rev.SLIP.search(token)):
            reason.append(token)
        elif compatible(origin,token,answer):
            intermediate.append(token)
        else:
            return
    if len(reason)>1 or len(intermediate)>1 or intermediate and not terminal and not reason:
        return
    if (reason and last=='还是' and parts.probability>=.998 and any(
            m[0] in reason[0] for m in WHEN.finditer(origin)) and WHEN.search(answer)):
        strong=True
    if not (strong or pause and reason):
        if not pause or not (WHEN.search(origin) and WHEN.search(answer)):
            return
    if reason and not (strong or pause or parts.cue.strip(SPLIT) in ('还是','那就','改成')):
        return
    if not strong and '还是' in before and not reason:
        return
    if (len(pieces)==2 and pieces[1].lstrip(FILL)=='' and not terminal and not strong) or (
            not any(filler(x) or rev.SLIP.search(x) or x.startswith(('换成','改成','改到')) for x in pieces[1:])
            and not (terminal and intermediate)):
        return
    return origin,answer,(reason[0] if reason else ''),bool(intermediate)


def reconstitute(z):
    simple=final_attribute(z) or direct(z)
    if simple:
        return simple,'specified'
    pieces=chunk(z)
    if not pieces:
        return
    origin,answer,reason,stage=pieces
    action=slot(origin,answer)
    if stage and answer==z.new and z.head+answer==origin:
        action=origin
    if action and z.rest.startswith('才是') and z.body.endswith('是') and z.moving and CUT.search(z.moving) is None:
        return z.head+answer+'才是'+z.moving+z.rest[2:],'focus'
    role='typed'
    if stage and not action and z.head+z.body==origin:
        old=ACTION.fullmatch(z.body)
        other=ACTION.fullmatch(answer)
        if (old and other and old[1]==other[1] and old[1] in '画挑选订买吃喝拿' and
                not DENIED.search(old[2]+other[2]) and old[2][:2]==other[2][:2]
                and re.fullmatch('一[份件杯壶只套个碗张串把][一-鿿]{2,3}',other[2])):
            action=z.head+answer
    if not action:
        action=geometry(z,origin,answer,reason)
        role='predicate'
    if stage and reason:
        # "把小号的……，中号，……，大号的……" may have split
        # the subject itself. Do not paste a second predicate inside it.
        old=SCALE.search(origin)
        new=SCALE.search(answer)
        if old and new and old[0][-1]==new[0][-1] and old[0]!=new[0]:
            common=origin[old.end():old.end()+2]
            if (origin.startswith('把') and old.start()==1 and len(common)==2 and
                    common==answer[new.end():new.end()+2] and new.start()==1 and answer[0] in '带选拿买用'):
                action=answer
                role='object'
    if not action and stage and re.fullmatch('(?:点|买|拿)[杯壶瓶碗份].{1,4}',origin) and re.fullmatch('(?:点|拿|买|来)'+origin[1]+'.{1,4}',answer):
        action=answer
    if not action:
        return
    if reason and reason.startswith('你') and re.fullmatch('[小老阿][一-鿿]',z.head) and action.startswith('换'):
        reason=z.head+reason
    if reason and re.match('那儿|那里|那边|这边',reason):
        # Anchor a deictic explanation, but never change its polarity.
        place=ORIENTATION.search(origin) or re.search('去|到',origin)
        if place:
            where=origin[place.end():]
            if task:=AT_PLACE.fullmatch(origin):
                where=task['where']
            if 2<=len(where)<=8 and LOCATION.search(where) and not DENIED.search(where):
                reason=where+reason
            else:
                return
        else:
            return
    if reason and (len(reason)>16 or '如果' in reason or '要是' in reason):
        return
    if z.rest and z.rest[0] not in SPLIT and z.rest[0] in '的才就呢' and z.new not in action:
        return
    return (reason+'，' if reason else '')+action+z.rest,('chain' if stage else 'reason' if reason else role)


def unsafe(s,y,parts):
    if y==s:
        return False
    # A partially deleted word or an unretired third value invalidates the
    # whole edit. Leave it intact instead of keeping the first replacement.
    for k,pattern in AXES:
        if k not in ('time','scale','direction','amount'):
            continue
        x=pattern.findall(s)
        if len(x)<2:
            continue
        for m in pattern.finditer(y):
            if m[0] not in s:
                continue
            after=y[m.end():]
            second=pattern.match(re.sub('^(?:去|来|拿|放|带|给|把|要|在|到|开|选|换|用|买)','',after))
            if second and k!='amount' and m[0]!=second[0] and m[0]+after[:len(second[0])+1] not in s:
                return True
    if parts:
        a,b,f=parts.body,parts.new,parts.head
        if len(f)>=1 and a and b and f+a[:max(1,len(a)-1)]+b in y:
            return True
        if parts.rest.startswith('才是') and '是'+parts.moving+'才是' in y and parts.body.endswith('是'):
            return True
        if parts.rest.startswith('才是') and parts.moving+'才是' in y and parts.body.endswith('是'):
            return True
        for kind,pattern in AXES:
            target=pattern.search(b)
            old=pattern.search(a)
            if (target and FINAL.search(parts.cue) and target[0] in y and FINAL.search(y) and
                    any(t[0]!=target[0] and t[0] in y and t[0] not in parts.rest for t in pattern.finditer(parts.cue))):
                return True
            if kind=='scale' and target and target[0] in y and any(t[0]!=target[0] and t[0] in y and t[0] not in parts.rest for t in pattern.finditer(f)):
                return True
            if target and old and target[0]!=old[0] and target[0] in y and old[0] in y:
                if ((kind=='scale' or kind=='direction') and target[0][-1]==old[0][-1]
                        and re.search(re.escape(old[0])+'[^。；，,]{0,7}'+re.escape(target[0]),y)):
                    return True
    return False


def valid(s,y):
    if not y or y==s or not clean(y) or len(y)>=len(s) or any(ch in y and ch not in s for ch in '没不无别莫未'):
        return False
    diff=Counter(clean(y))-Counter(clean(s))
    if diff and not (diff=={'天':1} and re.search('明早|明晚|今早|今晚',s)):
        return False
    if any(s.count(w)>y.count(w) for w in ('如果','要是','必须','至少','不能','禁止','不要','只有','才可以','只能','不许','除非','没空','不在家','不去','不让','不需要')):
        return False
    return (rev.disciplined(s,y) and rev.cadence19.intact(s,y) and rev.adjudicate.maintain(s,y)
            and rev.clauses.maintain(s,y) and not across.invalid_time(y))


# A retraction or unresolved qualifier in the tail overrides any amount
# of confidence in the first pair. Distinguish attribution from follow-up
# tasks about the retired *subject* ("旧部门是另一组" is independent).
UNCERTAIN=re.compile(
    r'(?:当[作做]?我没说|[这那]一?[句话条项个].{0,4}(?:撤回|作废|撤销|别用|收回)(?:[。！]|$)|'
    r'只是(?:个?建议|问问|打比方|想法|设想|备选)|(?:我|咱|都|俩)(?:也|还)?(?:随口|乱猜|没把握|不清楚|搞不清|还在想|没决定)|'
    r'还(?:差|得|要|等).{0,10}(?:点头|问|核实|确认|同意|批准|答复|回复)|也许|也可能|有待|'
    r'先(?:不要|别)(?:改|定|写|记|算)|之前的也|条件不变|要是.{0,9}还是|(?:小|老)[一-鿿]说|'
    r'念.{0,6}留言|示例|(?:我|你|他|她)说错的部分|不是[让叫][你他她]|别换成|'
    r'(?:(?:又|也)(?:记|讲|说|写)?错了?|也别.{0,3}|不不+)(?:[。！]|$)|'
    r'(?:上个?|上一个|前一个)(?:月|礼拜|星期|版本)的.{0,6}(?:[。！]|$)|'
    r'是(?:我[家哥姐弟妹爸妈朋友]+|其他[人组]|隔壁.{0,3}|另一.{1,5})的(?:[。！]|$)|'
    r'(?:说的|指的)是另|(?:改成|换成).{1,8}的是.{1,8}(?:[。！]|$))')


def pending(parts):
    tail=parts.rest
    if re.search('回头再|再对一下|我再确认|那就算了',tail):
        return True
    if not across.unsafe_tail(tail):
        return False
    # Only a separate, explicit prohibition with a different object. Keep
    # the prohibition verbatim. "别用" or "别去了" veto the repair.
    m=re.fullmatch(r'[，,。；;]别(?:进|碰|动|晒|忘记|打扰|叫醒)([一-鿿]{2,6})[。！!]?',tail)
    if not m or m[1] in parts.new or parts.moving=='' or across.RESET.search(tail):
        return True
    return bool(re.search(r'这个|那个|原来|前面|(?:别|不|没)|[这那][些个边里]|刚才|上面',m[1]))


def safe_request(s):
    if (rev.QUOTE.search(s) or rev.WAIT.search(s) or rev.RISK.search(s) or rev.SPEAKER.search(s)
            or rev.spoken19.QUOTED.search(s) or rev.spoken19.MISTAKE.search(s)
            or rev.adjudicate.ATTRIBUTION.search(s) or rev.KEEP.search(s)
            or FLOW.search(s) or AGENT.search(s) or across.RESET.search(s)
            or re.search('万一|除非|只有|因此|不如|如果说|这次不|要不|(?:去|请|叫|找|让|麻烦|跟)他[们]?说完',s)):
        return False
    return True


# A negative request to change a field is not a correction. A break after
# an interjection ("哦不，改成…") is a separate spoken construction.
REFUSED=re.compile(
    r'(?:别|勿|莫|没|并非|并不|不|未|禁止|拒绝|无需|无须|不能|不要|不是|不再|不可|不必|不许|不用|不准|不想|没有)'
    r'(?:再|要|得|先|去|给我|随便|擅自|随意|直接|真的|主张|建议|同意|允许|决定|让[他她你我]){0,3}'
    r'(?:改|换|调|变|挪|移|延|转)(?:成|到|为|作|回|去|用|在|至)')


def retained_field(source,previous):
    """Check an already shortened proposal against an explicit field change.

    Only the value was retraced. Keep the complete old action when it
    contains a destination or a named object. Never infer a second task.
    """
    if previous==source:
        return False
    parts=CUT.split(source.strip(SPLIT))
    if len(parts)<3 or not parts[0]:
        return False
    # Secondary repairs to a different field, or to the same value
    # again, have a separate validation path.
    if any(JOIN.search(t) or FINAL.search(t) or rev.SLIP.search(t) or
           re.search('(?:换|改)(?:一下|一[换改]|掉|到|为)',t) for t in parts[3:]):
        return False
    first=parts[0]
    cue=parts[1].lstrip(FILL)
    if not (filler(parts[1]) or rev.SLIP.fullmatch(cue)):
        return False
    answer=parts[2]
    if not answer or len(answer)>12:
        return False
    for kind,axis in AXES:
        prior=list(axis.finditer(first))
        new=axis.match(answer)
        if len(prior)!=1 or not new or prior[0][0]==new[0]:
            continue
        a=prior[0]
        after=first[a.end():]
        if not after or new[0] not in previous:
            continue
        rest=answer[new.end():]
        if rest:
            if kind!='time' or len(rest)>3 or rest[:1] not in '去来给找在到':
                continue
            if not after.startswith(rest[0]) or rest[1:] not in after:
                continue
        # An unchanged object cannot disappear or turn into a duplicate
        # predicate, even when the span model was too uncertain to act.
        if (new[0]+after not in previous or
                a[0] in previous and a[0] not in ''.join(parts[3:])):
            return True
    return False


WEEKDAY=re.compile(r'(?P<when>上上|下下|上|这|本|下)?(?:个)?(?:周|星期|礼拜)(?P<day>[一二三四五六日天1-7])')
WEEK_RESTART=re.compile(r'[哦哎诶啊呀呃嗯哈了吧来就那是为改对说记错岔应该口误成才下等我刚有不一下想起来更正]+')

def same_weekday(text):
    """A change in the way a day is pronounced need not change the day."""
    occurrences=list(WEEKDAY.finditer(text))
    def identity(m):
        when=m['when'] or ''
        return (when.replace('本','这'),m['day'].translate(str.maketrans('1234567天','一二三四五六日日')))
    for a,b in zip(occurrences,occurrences[1:]):
        link=text[a.end():b.start()]
        if (len(link)>26 or not re.search('不对|口误|我记|说[错反]|改成|更正|不，|不,',link)
                or identity(a)!=identity(b)):
            continue
        phrase=re.sub(r'[。！,，、；;! ]','',link)
        if WEEK_RESTART.fullmatch(phrase) and not re.match(r'上[午半]|下[午半]|晚|中午|早|[一二三四五六七八九十\d]+点',text[b.end():]):
            return True
    return False


UNCLEAR=re.compile(
    r'(?:没(?:有)?(?:什么|多大|太大|十足)?把握|拿不定(?:主意)?|记不(?:清|准|全)|说不(?:太)?准|'
    r'还?得再(?:问问?|看看?|想想?|商量|核实|确认|查查?)|还要核对|(?:没|未)(?:有|最终)?确定|'
    r'说不定|尚未(?:定|敲定|决定)|还在犹豫|等.{0,6}再决定|还不(?:好说|确定)|只是暂定|不能作准|'
    r'先别当真|不作准|撤回(?:刚才|上面|这些|这句)|都不作数|别(?:擅自|自己|替我|随便|自动)?改(?:动|写|了)?[。！! ]?$|'
    r'不(?:准|要|用|许|得)(?:擅自|自己|替我|随便|自动)?(?:改写|省略|整理|删改)|按原样|'
    r'保留(?:原|口误|更正|说错|所有|全部|两|这次|错误|改口)|(?:更正|改口|说错)(?:的)?过程)')


def apply(editor,s,run):
    if not isinstance(s,str):
        raise TypeError('Expected a text draft')
    if UNCLEAR.search(s) or BOUND.search(s) or REFUSED.search(s) or REPORTED.search(s) or same_weekday(s) or BLAME.search(s):
        return s,dict(revisionDeferred=1,keepRecord=1)
    original=across.apply(editor,s,run)
    if (not 6<=len(s)<=94 or '\n' in s or not CUT.search(s)
            or across.KEEP_FORM.search(s) or across.ROLE_LABEL.search(s)
            or across.invalid_time(s) or not (rev.SLIP.search(s) or rev.MARKER.search(s)
                                               or re.search('换成|我忘了|我想起来了|[，。；,;]还是',s))):
        return original
    old,proof=original
    if ASK.search(s) or UNCERTAIN.search(s):
        return s,dict(revisionDeferred=1,unresolvedScope=1)
    if re.search(r'(?:^|[，,。；;])(?:[啊嗯呃哦哎诶]*)不是[^，,。;； ]{1,14}(?:[，,。;；]|$)',s) and (
            not re.search(r'不是[^，,。;；]{1,8}[，,。;；](?:应该|而)?是',s)):
        return s,dict(revisionDeferred=1,negationPreserved=1)
    lost_argument=retained_field(s,old)
    if lost_argument:
        original=s,dict(revisionDeferred=1,keepArgument=1)
    if not safe_request(s):
        return original
    if not (z:=predicted(editor,s)):
        return original
    if pending(z):
        return original
    item=swapped(s)
    candidate=(item,'reversed') if item else reconstitute(z)
    risk=lost_argument or unsafe(s,old,z)
    if candidate and candidate[1]=='chain' and z.new in old and re.search('(?:不对|我再看一遍|还是要)',old):
        risk=True
    if candidate:
        target,mode=candidate
        if old!=s and old!=target and not risk:
            # A longer proposal can only supersede an accepted edit when
            # it preserves the entire existing statement plus lost arguments.
            remaining=iter(clean(target))
            if not all(t in remaining for t in clean(old)):
                return original
        if target!=old and valid(s,target) and not retained_field(s,target):
            return target,dict(explicitRevision=1,learnedRepair=1,roleCheck=1,
                               argumentProjection=1,**{'projection_'+mode:1},
                               revisionConfidence=round(z.probability,5),
                               revisionBoundary=round(z.boundary,3))
    if risk:
        return s,dict(revisionDeferred=1,unresolvedScope=1)
    return original

