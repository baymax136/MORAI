"""Resolve more than one explicit change in one utterance, or abstain.

This module runs only in the optional self-correction preview. The small
pointer model reads the original utterance and each local correction. The
values themselves must be copied. A correction to the quantity cannot be
used as evidence for a change to the item or the other way round.
"""
from collections import Counter
import re
from audio18 import clean
from scope19 import DAY,PERIOD
from restate19 import frame
from cadence19 import FILL

CUT=r'[，,。；; ]{1,3}'
BREAKS=re.compile(CUT)
CUE=(r'['+FILL+r']{0,2}(?:不对|不|我是说|更正一下|我?口误|'
     r'(?:我(?:刚才|刚)?)?(?:说|讲|记|算|数|看|念|弄|写)(?:错|反)了?)')
FIRST=re.compile(CUT+CUE+CUT)
REVISE=r'(?:不对|说错了?|记错了?|弄错了?|改一下|换一下|得改|得换|改了|换了)'
PROPERTY=r'(?:颜色|色彩|色号|尺寸|大小|分量|份量|杯型|规格|型号|温度|冷热|房型|座位|席位|座席|舱位|班次|车次|车型|桌子|桌型|床型|款式)'
AGAIN=re.compile(CUT+r'('+PROPERTY+r')(?:我)?也'+REVISE+CUT)
PENDING=re.compile(r'(?:(?:我)?也(?:不对|说错了?|记错了?|弄错了?|改一下|换一下)|'
                   r'也别[选订买点用带]|也不要[选订买点用带])')
TIME=DAY+'(?:'+PERIOD+')?'
COUNT=r'(?:[一二三四五六七八九十两]{1,3}|[1-9]\d?)(?:件|张|杯|个|台|床|套|箱|本|把|份|瓶|碗|双|顶|条|盒|款|只|包|支|卷|桶|块|盆|辆|朵|排)'
SIZE=r'(?:加大|特大|超大|加小|大|中|小)号'
FIRST_SLOT=re.compile('('+TIME+'|'+COUNT+'|'+SIZE+')(的?)')
MODIFIERS=(
    (r'颜色|色彩',r'(?:浅|深|淡|米|橘|藏|天|湖|墨|酒|粉|亮|暗|纯|银|草|鹅|棕)?[红黄蓝绿青紫橙白黑灰棕粉金银]色',True),
    (r'分量|份量|大小|规格',r'(?:超大|特大|大|中|小)份',True),
    (r'杯型|大小|规格',r'(?:超大|特大|大|中|小)杯',True),
    (r'温度|冷热',r'(?:常温|微热|冰|热|温|冷|凉)',True),
    (r'尺寸|大小|规格',SIZE,True),
    (r'房型|床型',r'(?:单人|双人|三人|四人|标准|大床|双床|家庭|豪华|普通|套)(?:房|间)',False),
    (r'座位|席位|座席',r'(?:硬座|软座|硬卧|软卧|卧铺|二等座|一等座|商务座|无座)',False),
    (r'舱位',r'(?:经济|商务|头等|公务|普通|超级经济)舱',False),
    (r'班次',r'(?:早|晚|末|首|午)(?:班车|班|班机|班船)',False),
    (r'桌子|桌型',r'(?:方|圆|长|折叠|长方)桌',False))
PARTS=[(re.compile(a),re.compile(b),c) for a,b,c in MODIFIERS]
SHOP=re.compile(r'(?:(?:我|帮我|给我|麻烦|请|这次|这边|我们|咱们|想|给|会场|去程|回程|返程|来回|酒店|帮忙|就|那就|还|再|得|要|先|需要|打算|准备|请你|麻烦你){0,5})'
                r'(?:买|带|备|准备|取|选|挑|拿|订|预订|定|点|要|来|做|预留|留|安排|换|换成|预备|准备好|借|租|穿|送|印|打印|加)')
OBJECT=re.compile(r'[一-鿿]{1,8}')
BAD=re.compile(r'原来|之前|本来|曾经|两个都|另|或|还要|顺便|只有|还有|我|你|他|她|它|[了的把给对要才却得再还也先就让及跟和与有在都挺很不未没别无莫非]|'
               r'[一二三四五六七八九十两零\d]|[红黄蓝绿青紫橙白黑灰]色|热|凉|冰|大杯|中杯|小杯|大份|小份')
KEEP=re.compile(r'(?:[，,。；; ]{1,3}(?:(?:去程|回程|返程|其他|其余|剩下的?|[一-鿿]{1,5})(?:照旧|照常|不变|不动|保持不变)|'
                r'(?:别|不要)(?:放|加|带|忘了?)[一-鿿]{1,6})){0,1}[。！! ]{0,2}')
CHANGE=re.compile(r'(?:改成|换成|改为|换为|改用|换|用|选|要|订|定|拿|是)?([一-鿿]{1,7}?)(的?)(吧?)')
DANGER=re.compile(r'先不|[？?]|名字|收件|帮[他她]|全部换|有可能|或许|也许|不一定|要是|如果|万一|否则|另外|各自|我们说|你说|他说|她说|我没说|不想|不要了|还要|或者|也要|不是|没有|可能|还没|不确定|不一定|应该|改口|要不要|别再|除了|对吗|一起|另[一有]|都要|另一|短语|引号|例句|复述|照着|读一遍|听写|取消')


def consistent(editor,left,old,new,suffix='',*,carry=False):
    """Collapsed and expanded readings must both assign replacement roles."""
    for u in ('，不对，','，我说错了，'):
        v,tail=new,'。'
        line=left+old+suffix+u+v+tail
        check=frame(editor,line)
        if not check:
            continue
        k,p,q,(a,b,d,c,e)=check
        m=len(left)+len(old)
        n=m+len(suffix)
        if (k and p>=.86 and q>=-.21 and abs(b-m)<=int(carry)
                and abs(d-n)<=1 and c==n+len(u) and e==len(line)-1 and
                max(0,len(left)-4)<=a<m and a<=len(left)+1):
            return True
    return False


def slot(s):
    if re.fullmatch(TIME,s):
        return 'day',s[-2:] if re.search(PERIOD+'$',s) else ''
    if re.fullmatch(SIZE,s):
        return 'size',''
    if re.fullmatch(COUNT,s):
        return 'count',s[-1]


def stacked(editor,text):
    """One noun, two corrections. Bind both or neither."""
    links=list(FIRST.finditer(text))
    second=list(AGAIN.finditer(text))
    if len(links)!=1 or len(second)!=1 or DANGER.search(text):
        return
    m,n=links[0],second[0]
    if not (m.end()<n.start() and n.end()<len(text)):
        return
    head=text[:m.start()]
    change=FIRST_SLOT.fullmatch(text[m.end():n.start()])
    values=list(FIRST_SLOT.finditer(head))
    last=BREAKS.split(text[n.end():],1)[0].rstrip('！!')
    value=CHANGE.fullmatch(last)
    tail=text[n.end()+len(last):]
    if not (value and change and len(values)==1 and KEEP.fullmatch(tail)):
        return
    initial=values[0]
    left=head[:initial.start()]
    word=head[initial.end():]
    if (not SHOP.fullmatch(left) or slot(initial[1])!=slot(change[1]) or initial[1]==change[1]
            or change[2] and not initial[2] or not word or initial[1] in tail or change[1] in tail):
        return
    # Do not drop a week specification or a period of day on the second mention.
    if slot(initial[1])[0]=='day':
        a,b=[re.match(r'((?:上上|下下|上|下|这|本)?)(?:周|星期|礼拜)',z[1]) for z in (initial,change)]
        if a and a[1] and not (b and b[1]):
            return
    matches=[]
    for category,pattern,adjective in PARTS:
        if not category.fullmatch(n[1]) or not pattern.fullmatch(value[1]):
            continue
        prior=pattern.match(word)
        if not prior or prior[0]==value[1] or prior[0] in tail or value[1] in tail:
            continue
        shared=word[prior.end():]
        obj=shared.removeprefix('的')
        if (adjective and (not OBJECT.fullmatch(obj) or BAD.search(obj)) or
                not adjective and shared or re.search(r'你|他|她|其他人|[一二三四五六七八九十两\d]',tail)):
            continue
        if not (consistent(editor,left,initial[1],change[1],initial[2]+word,carry=True) or
                consistent(editor,left,initial[1]+initial[2]+word,change[1]+initial[2]+word,carry=True)):
            continue
        intro=left+change[1]+initial[2]
        if not (consistent(editor,intro,prior[0],value[1],shared,carry=True) or
                consistent(editor,intro,prior[0]+shared,value[1]+shared,carry=True)):
            continue
        matches.append(intro+value[1]+shared+value[3]+tail)
    if len(matches)==1:
        value=frame(editor,text)
        if value and value[0] and value[1]>=.62 and value[2]>=-.29:
            return matches[0]

# The two spans may be separated by a comma, a full stop or a semicolon
# inserted by ASR. Recognize the starts independently before splitting.
SINGLE=re.compile(r'([一-鿿]{3,19})'+CUT+r'('+CUE+r'|等一下|等等|改一下|更正一下)'
                  r'(?:(?<=(?:我是说))|'+CUT+r')([一-鿿]{2,18})')
TOPIC=re.compile(r'(?:也|都|改|换|不|还|就|又|再|想|或者|最后|我刚才|前面|原来|刚才|之前|这个|那个|刚刚|上面|刚说|同样|前者|后者|他|她|它)')
IRREVERSIBLE=re.compile(r'作废|不算|收回|取消|说反|颠倒|反了|说的是|给[我你他她]|第[一二三]个|最[终后]|先别|别再|'
                        r'前面|上面|上次|刚才那|以.+为准|都改|整个|全部|都算|没说|不[更改换]|后悔|算了|对了|再加|还得|应该')
OK_TAIL=re.compile(r'(?:[，,。；; ]{1,3}(?:[一-鿿]{1,7}(?:照旧|不变|不要动|不动|别忘了)|'
                   r'(?:记得|别忘了|不要忘了|别|不许|不要)[一-鿿]{1,9}))?[。！! ]{0,2}')


def parallel(text):
    """Parse complete, non-overlapping corrections anchored to distinct topics."""
    if not 16<=len(text)<=160 or DANGER.search(text) or IRREVERSIBLE.search(text):
        return
    marks=[]
    pos=0
    for _ in range(4):
        item=SINGLE.match(text,pos)
        if not item:
            break
        m=BREAKS.match(text,item.end())
        marks.append(item)
        if not m:
            break
        pos=m.end()
    if not 2<=len(marks)<=4:
        return
    if not OK_TAIL.fullmatch(text[marks[-1].end():]):
        return
    if any(TOPIC.match(m[1]) or re.search('没|别|不要|不再|[吗呢]|你说|说过|不行|不对|你要|也要|也换',m[1]+m[3])
           for m in marks):
        return
    if len({m[1][:2] for m in marks})!=len(marks):
        return
    if any(m[1][:2] in n[1] or m[1][:2] in n[3] for m in marks for n in marks if m!=n):
        return
    return marks


def independent(editor,text,marks,resolve):
    parts=[]
    pos=0
    for m in marks:
        sub=m[0]+'。'
        check=frame(editor,sub)
        if not check:
            return
        k,p,q,(a,b,d,c,e)=check
        end=len(m[1])
        at=m.start(3)-m.start()
        if not (k and p>=.94 and q>=-.19 and 0<=a<b<=d==end and at<=c<e<=len(m[0])):
            return
        raw=sub[a:b]
        new=sub[c:e]
        ans,_=resolve(editor,sub)
        head=sub[:a] if a else m[1][:2]
        # Never remove the second topic, its modifier or a shared noun.
        if (ans==sub or not ans.endswith('。') or len(head)<1 or
                not ans.startswith(head) or new not in ans or
                sub[b:d] not in ans or raw==new or
                raw in ans and raw not in new or
                (Counter(clean(ans))-Counter(clean(sub)))):
            return
        parts.extend((text[pos:m.start()],ans[:-1]))
        pos=m.end()
    return ''.join(parts)+text[pos:]


def propose(editor,text,resolve):
    if not 14<=len(text)<=160 or '\n' in text:
        return
    if FIRST.search(text) and any(
            (head:=BREAKS.split(text[:m.start()])[-1]) and head not in ('我','又','嗯','哦','哎','那','这个','那个')
            for m in PENDING.finditer(text)):
        # Do not leak either operation through the old single-edit preview.
        out=stacked(editor,text) if len(text)<=94 else None
        return out,dict(dualSlot=1,repairCount=2)
    marks=parallel(text)
    if marks:
        return independent(editor,text,marks,resolve),dict(disjointClauses=1,repairCount=len(marks))

# The reason belongs to the user. Keep it verbatim. "那边" before a
# change of route is tied to the *old* location, not the destination.
AFTER=r'(?:[，,。；; ][一-鿿]{2,15})?[。！! ]{0,2}'
WHEN=r'(?:'+TIME+'|'+PERIOD+r'|周末|月初|月底|下个月|下周|下星期|下礼拜|周末上午|周末下午)'
DELAY=re.compile(
    r'([一-鿿]{1,9}?)('+WHEN+r')(再|就)?(寄|送|印|做|拍|交|写|买|洗|修|拿|搬|送去|挂|画|准备|打印|寄出|取|装|收)'+CUT+
    r'['+FILL+r']{0,2}算了(?:'+CUT+r')?(怕[一-鿿]{2,9})'+CUT+
    r'(('+WHEN+r')(?:提前|单独|抓紧|马上|就|直接|再)?\4)('+AFTER+r')')
ROUTE=re.compile(
    r'(咱们|咱|我们|我)(?:走|从|经过)([一-鿿]{1,5}?(?:路|门|桥|街|巷|道|入口|出口|通道|地库))'
    r'(?:出去|进去|过去|穿过去|进|出|走)?(?:吧|啊)?'+CUT+
    r'['+FILL+r']{0,2}算了(?:'+CUT+r')?(那边(?:太[一-鿿]{1,3}|在施工|没信号|修路|封路了?|堵车|堵得慌|进不去|人多|路不通))'+CUT+
    r'((?:走|从|经过)([一-鿿]{1,6}?)(?:出去|进去|过去|穿过去|进|出|走)?(?:吧|啊)?)('+AFTER+r')')
# An explicit cancellation must refer to the plan as a whole. "刚才那句"
# could retract the pickup only and is deliberately not accepted here.
PLAN=re.compile(
    r'我把([一-鿿]{1,7}?)(放在|留在|送到|放到|带到|留到|放去|放|送去)([一-鿿]{1,7})'+CUT+
    r'你(?:下班|放学|中午|下午|傍晚|晚上|明早|明天|周末|午休|有空|到时候|顺路)(?:再)?(?:过来|来|去|过去)(?:拿|取|带走|取走|拿走)'+CUT+
    r'['+FILL+r']{0,2}(?:刚才|前面|之前)?(?:这个|那个|整个)(?:安排|计划|方案)(?:都|全部)?作废(?:了)?'+CUT+
    r'我(直接(?:送到|送去|带去|带到|拿去|拿到)([一-鿿]{1,9})[。！! ]{0,2})')
UNCERTAIN=re.compile(r'另|没定|[？?]|不对|改口|不是|如果|要是|看情况|也许|可能|还要|尤其|已经|要不要|恐怕|算了吧|再想|'
                     r'愿意|第三|第二|第一个|问问|或者|同时|别忘了说|只有|因为|其余|确定吗|不是说|大家说|没说|错了|哪里|'
                     r'不能|绝对|还得|改成|换成|有点像|等我|需要|很想|我说|听说|他说|她说|你说|听写|录音|商量|打算')
NOMINAL=re.compile(r'[把先没也的就只别不随看请我你他她它拿帮还才会用叫让问得说或给从放到和跟有能及去想写印做买要送取交再是订修过]|需要|应该|告诉'
                  r'|[一二三四五六七八九十百千万\d两]|原本|开始|还是|已经|这样|应该|前面|上次|今天|昨天')
PLAIN=re.compile(r'(?:(?:你|咱们?|我们)?(?:家里?|单位|办公室|住处|店里|小区|公司|学校|教室|操场|前台|柜台|楼下|楼上|会议室|活动室|门口|车站|宿舍|仓库|图书馆|场馆|停车场|体育馆|会场|展厅|家门口))')
PLAN_BAD=re.compile(r'(?<![这那])[个名张位]|药|款|钱|钥匙|门卡|私|章|证|票|信|银行卡|文件|合同|公章|人|小孩|孩子|客人|手机|礼金|现金|资料|包裹|地址|寄件|卡|合同|印鉴|订单|单据|证件')


def reconsider(editor,text):
    if not 12<=len(text)<=94 or UNCERTAIN.search(text) or '\n' in text:
        return
    answer=kind=None
    match=DELAY.fullmatch(text)
    if match:
        obj,old,particle,verb,cause,new,day,rest=match.groups()
        if (NOMINAL.search(obj) or old==day or re.search(r'我|你|他|她|也|就|别|要|才|先|的|有|一|两|算了|时候|再|又|以后|之前|[第\d]',cause)
                or re.search(r'除非|单独算|别再|也要|可能|或者|换|也不|作废|算了|先不|暂时|那就|[他她]',rest)
                or obj in rest or (verb in rest and not re.match(CUT+r'(?![你他她我])[一-鿿]{2,6}还是',rest))):
            return
        if not (consistent(editor,obj,old+(particle or '')+verb,new,carry=True)
                or consistent(editor,obj,old,day)):
            return
        answer=cause+'，'+obj+new+rest
        kind='schedule'
    match=ROUTE.fullmatch(text)
    if match:
        subject,prior,cause,new,place,rest=match.groups()
        if (prior in new+rest or place in prior or NOMINAL.search(prior+place) or
                re.search('别|不要|还|或者|换|谁|再说|今天|明天|作废|算了',rest) or
                not re.search('路|门|街|道|桥|入口|地面|地库|走廊|通道|巷|出口',place)):
            return
        old=BREAKS.split(text)[0][len(subject):].rstrip('吧啊')
        if not (consistent(editor,subject,old,new.rstrip('吧啊'),carry=True)
                or consistent(editor,subject+'走',prior,place)):
            return
        answer=prior+cause+'，'+subject+new+rest
        kind='route'
    match=PLAN.fullmatch(text)
    if match:
        obj,verb,old,new,where=match.groups()
        if (not PLAIN.fullmatch(old) or not PLAIN.fullmatch(where) or old in where or where in old or
                PLAN_BAD.search(obj) or NOMINAL.search(obj) or obj in new or '给' in text or
                not consistent(editor,'我把'+obj,verb+old,new.rstrip('。！! '),carry=True)):
            return
        answer='我把'+obj+new
        kind='retractedPlan'
    if not answer or Counter(clean(answer))-Counter(clean(text)):
        return
    check=frame(editor,text)
    if check and check[0] and check[1]>=.64 and check[2]>=-.22:
        return answer,dict(explicitRevision=1,argumentVerified=1,learnedRepair=1,
                           reasonKept=int(kind!='retractedPlan'),structure=kind)



