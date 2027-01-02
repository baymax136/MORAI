"""Reconcile unfinished and superseded fields in the explicit preview.

A late correction is scoped to a matching field, never the last number in
the paragraph. Ambiguity, assertion of two directions or a request to keep
both always wins. No part of the recognizer's automatic transcript uses
these rewrites.
"""
from collections import Counter
from dataclasses import dataclass
import re
from boundaries19 import reserved,STAKE
from decide import RevisionFilter
from audio18 import LITERAL

from reported19 import retain as cited

NOTICE=re.compile(r'旁白|排练|表演|念稿|照实|原记录|证词|笔录|证言|商量|再定|另有安排|猜测|猜想|推测|假设|备选|备用|另选|计划之一|'
                  r'两人|两个(?![一-鿿]{1,5}[，,]不对)|三个人|两位|两个不同|两地|两个地方|两条都|两段|双方|各说|各一|各自|分给|分头|依次|各记|各留|区别|不同|独立|都说|'
                  r'反复|再说一遍|这词|几位|质疑|上次|临时|等确认|尚未|还在想|有待|有条件|再决定|考虑一下|听意见|等结果|没决定|等消息|'
                  r'先不要|还要等|还得等|没核对|请示|建议|他说的是|只是想|只是一|一句话|他本来|需要核实|考虑后|不一定|还得问|先问问|没有定|分开')
WARNING=re.compile(r'(?:千万|请|切记|可)?(?:别|不要|不能|不许|禁止|避免|莫|切勿|不要再)(?:把|将|给|让|再)?[^，,。！？\n]{1,24}'
                   r'(?:记|说|写|搞|填|讲|放|贴|弄|读|听|排|拿|看|标|订|寄|发)(?:颠倒|混淆|颠|反|错|混|乱)')
REPORT=re.compile(
    r'(?<![跟给对向和替帮听])(?:[你他她您]们?|同事|朋友|[老小][一-鿿]|爸爸|妈妈|父亲|母亲|爷爷|奶奶|'
    r'哥哥|弟弟|妹妹|姐姐|孩子|小孩|同学|学生|老师|师傅|阿姨|姑姑|舅舅|老板|外婆|领导|经理|主任|客户|客服|家属|亲戚|同桌|导游|讲师|组长|校长|队长|店长|助手|同伴|孩子|邻居|同事|嘉宾|当事人|主持人|发言人|负责人|记者|顾客|客人|来宾|司机|老师傅)'
    r'(?:(?:刚才|方才|刚刚|当时|反复|先|原来|原本|之前|一开始|昨天才|接着|最初|这次|一再|随后|今天|昨天|先前|上次|亲口|总是|刚|曾经|还|也|又|一直|跟我|对我|提早|又来|刚刚还|正在)){0,3}'
    r'(?:说|讲|提到|提议|表示|答复|问我|问过|回答|写道|留言|通知)(?!服|清|明|究|理|课|解|笑|故事|反了)')
LITERAL_CUE=re.compile(
    r'保留|刻意|特意|口令|人名|外号|姓名|指令|照念|原声|照读|照录|一字|逐[条字句行个]|原[文句话样封]|强调|念两遍|'
    r'重复|台本|申诉|口供|词典|不要删|不要动|别删|别改|别动|别省|漏记|漏掉|对照|录音|再说一次|原来的|'
    r'同音|发音|前后两|逐一|有意|故意|语气|举例|例子|示范|段子|排比|台词|朗读|语法|造句|例句|'
    r'曾经说|别人说|转述|原先说|(?<![跟向对和])她说|(?<![跟向对和])他说|他们说|她们说|同事说|有人说|我听说|保密|角色|签名|标记|'
    r'不确定|不太清楚|不清楚|听不清|对比|也可能|或许|或者|好像|可能|至于|各自|前者|后者|哪[个天种条位次]|'
    r'待定|如果|要是|万一|假如|只要|因为|除非|才可以|说不定|等确认|条件|暂[定缓]|还要问|没答应|'
    r'也要|另[一外]|已经说|再次提醒|两次|两遍|两种|都有|不能改|未定|看情况|没决定|问问|(?<!我)是否|究竟|'
    r'同时|都要|对方|原意|申请单|试题|题目|学名|法规|所有人|医嘱|书名|演示|同一句|句子里|文案|姓氏|通知书')
PROHIBIT=re.compile(r'不要|不能|没说|不许|无须|不用|不必|并非|绝对|请勿|并不|否定|不可|拒绝|保留|不可以|别再|不应该')
HOLD_KEYS=('verbatim','reported','reportedSpeech','keepTerm','keepLiteral','keepSpeaker','keepHistory',
           'spokenTime','keepQuotes','keepIdentity','disputedIntent')
HAN=r'[一-鿿]'
FILL=r'(?:啊|哦|噢|呃呃?|额|嗯嗯?|哎|唉|诶)'
FIX=r'(?:不对(?:不对)?|(?:啊|哎|诶|呃)?不(?:是)?|我?(?:刚才)?(?:记|讲|说|看|弄|听|算)(?:反|错)了?|更正(?:一下)?|更准确地说)'
CHECK=r'(?:我?(?:刚才|刚刚|重新|刚|再)?(?:核对|翻|查|看|数|确认|对|算)(?:过|了|完|一下|清楚了|过了)(?:下|一下|一遍)?[一-鿿]{0,5}|说清楚点|再说清楚)'
CLOCK=r'(?:今[天早晚]|明[天早晚]|后天|昨天|前天|大后天|上上?周[一二三四五六日天]|下下?周[一二三四五六日天]|(?:星期|周|礼拜)[一二三四五六日天])'
DAY=r'(?:上午|中午|下午|晚上|凌晨|夜里|夜间|早晨|傍晚|早上|清晨|半夜|白天)'
NUM=r'(?:[零一二两三四五六七八九十百千万\d]{1,5})'
HOUR=NUM+r'点(?:半|整|一刻|三刻|'+NUM+'分)?'
WHEN='(?:'+CLOCK+'(?:'+DAY+')?(?:'+HOUR+')?|'+DAY+'(?:'+HOUR+')?|'+HOUR+'|(?:上上?|下下?|这)个?月|(?:前|今|去|明|后)年)'
TIME=re.compile(WHEN)
UNIT=r'(?:小时|分钟|星期|个月|公斤|厘米|张|位|人|台|辆|次|只|卷|条|箱|包|袋|份|个|套|把|件|桌|场|杯|碗|瓶|排|块|根|棵|桶|盒|双|支|名|册|组|本|年|天|层|栋|种|间|期|节|圈|封|趟|批|段|架|门|首|次|盘|盏|朵|面)'
AMOUNT=re.compile('(?P<number>'+NUM+')(?P<unit>'+UNIT+')')
APPROX=r'(?:大约|大概|约有|估[计算]|差不多|可能有|预计|也许有|好像有|约|将近)'
EXACT=r'(?:准确(?:地说)?|确切|实际(?:上)?|精确|确定|一共|总计)'
ENDING=re.compile('[。！!？?]$')
STOPS=r'(?:[，,。]|$)'
PUNC=r'[，,。]'
SHORTEN=lambda s:re.sub('[^一-鿿0-9]','',s)


@dataclass(frozen=True)
class Edit:
    body:str
    group:str


def guard(text,context,terms,audit):
    return (not terms and not context and not reserved(audit) and not NOTICE.search(text) and not cited(text)
        and not WARNING.search(text) and not REPORT.search(text)
        and not (audit and any(audit.get(k)for k in ('crowded','speakerConflict','hiddenSpeech',
            'crossTalk','speakerReview','keepRecord','keepOriginalSpan','multipleSpeakers','quoted','spellingReview')))
        and not STAKE.search(text) and not LITERAL.search(text) and not LITERAL_CUE.search(text)
        and not RevisionFilter.literal(text) and re.fullmatch('[一-鿿，,。！？?!0-9、]+',text))


def broken(text,value):
    """Reject misattached predicates and unresolved later corrections."""
    if text==value:
        return False
    if REPORT.search(text) and re.search(PUNC+FIX+PUNC,text):
        return True
    if WARNING.search(text) and (re.match('^(?:千万|请|切记|可)?(?:别|不要|不能|不许|禁止|避免|莫|切勿)',text) or not re.search(PUNC+FIX+PUNC,text)):
        return True
    if any(word in value and word not in text for word in
           ('在在','给给','把把','到到','是是','改成是','在把','我们你','你我们','你我给','把的是')):
        return True
    if re.search(r'(?:在|给|是|交给)(小[一-鿿]|老[一-鿿])(?:在|给|把|去|来)',value):
        if not re.search(r'(?:在|给|是|交给)(小[一-鿿]|老[一-鿿])(?:在|给|把|去|来)',text):
            return True
    if (re.search(APPROX,text) and re.search(EXACT,text) and re.search(APPROX,value)
            and not re.search(EXACT,value) and AMOUNT.search(value)):
        return True
    if re.search(PUNC+'(?:'+FIX+'|刚说错了)'+PUNC,text):
        if re.search(PUNC+'(?:再说清楚|刚查|刚翻|我刚看|我看了|我刚数|我又数|重新核对).{0,8}'+PUNC+
                     r'(?:还是|改成|是|实际|准确|确定)',value):
            return True
        if re.search(r'[一-鿿]{1,5}门(?:今天)?(?:没开|关了|关着|不开)',value) and value.count('门')>=3:
            return True
        if (re.search(r'是(?:去|在|到)[一-鿿]{1,6}[取送拿]',value)
                and re.search(r'[人地]改成',value)):
            return True
    return False


def same_precision(a,b):
    if any(re.search(rx,a) and not re.search(rx,b)for rx in (CLOCK,DAY,HOUR)):
        return False
    if re.search('(?:年|月)$',a):
        return a[-1:]==b[-1:]
    return True


def replace_typed(s):
    """A new value repeats the predicate or has a local repair cue."""
    check='(?:'+CHECK+'|'+FILL+'|'+FIX+')'
    found=re.fullmatch('(?P<old>[^，,。]{2,39})[，,](?P<cue>'+check+')[，,](?P<new>[^，,。]{2,39})',s)
    if not found:
        return
    old,cue,fresh=found.groups()
    if re.search(r'现在|可能|按计划|原定|后来|以前|本来|刚才|原本|不[能要]|一个是|也是|还是|还有|说过|刚说|当时|旧的|上次|刚刚|提到|当日|从前|专门',old):
        return
    if re.search(r'又|也|再|分别|都|才|同时|而|不|另外',fresh):
        return
    def strip_lead(t):
        return re.sub(r'^(?:应该是|准确是|其实是|是|改到|改成|改在)','',t)
    first=list(TIME.finditer(old))
    next_=list(TIME.finditer(fresh))
    if len(first)==len(next_)==1:
        a,b=first[0],next_[0]
        left,right=old[:a.start()],old[a.end():]
        prefix,end=fresh[:b.start()],fresh[b.end():]
        if (a[0]==b[0] or not same_precision(a[0],b[0]) or
                re.search(r'^[至到]|^左右|^以前|^以后|^前|^后',right)):
            return
        if prefix not in ('','是','应该是','改成','改在','改到') and not left.endswith(prefix):
            return
        if end!=right and end and (not right or not end.startswith(right) or len(end)>len(right)+4):
            return
        if (re.fullmatch(FILL,cue) and (not left or not left.endswith(('是','在','到','定','约','于','订','选')))):
            return
        if not left and not right or not end and right and re.fullmatch(FILL,cue):
            return
        if re.search('说|念|报|提|通知|说起|讲|问|写|答复|想起|记住|提醒|原定|当时|当年|一直|又|还|也',left):
            return
        return Edit(left+b[0]+(end or right),'calendar')
    # Reciprocal roles are allowed only when the second clause supplies
    # both endpoints and the exact predicate. A bare "反了" does not.
    if not (re.fullmatch(FIX,cue) or re.match('应该是',fresh)):
        return
    second=strip_lead(fresh)
    mark=re.fullmatch(r'(?P<who>[你我他她])(?P<first>[^，,。]{1,9})(?P<other>[你我他她])(?P<last>[^，,。]{0,8})',old)
    if mark:
        a,p,b,end=mark.groups()
        if ((a!=b and second==b+p+a+end) or
                p.startswith('是把') and a!=b and second==b+p[1:]+a+end):
            return Edit(second,'participants')
    a=list(AMOUNT.finditer(old))
    b=list(AMOUNT.finditer(second))
    if len(a)==len(b)==1 and a[0]['unit']==b[0]['unit'] and a[0][0]!=b[0][0]:
        l,m=a[0],b[0]
        x,y=old[:l.start()],second[:m.start()]
        tail=old[l.end():]
        if (not x or not tail or tail!=second[m.end():] or not re.fullmatch(HAN+'{1,7}',tail)
                or re.search(r'剩|还有|够|一共|总共|每|另外|先|后|分别|预计|估计',old)):
            return
        if y and x.endswith(y) and re.fullmatch(r'(?:我|你|他|她|咱们|我们|请|麻烦)?',x[:-len(y)]):
            return Edit(x+second[m.start():],'count')
    return None


def exact_count(s):
    m=re.fullmatch(r'(?P<left>(?:(?:嗯)?我(?:刚|刚才)?(?:数|量|看|查|翻)(?:了下|一下|了|了一下|过)[，,])?[^，,。]{0,21}?)(?P<approx>'+APPROX+r')(?P<verb>有|能装|是|用|要|需要|剩|还有|准备|大约有)?'
          r'(?P<n>'+NUM+r')(?P<u>'+UNIT+r')(?P<tail>[一-鿿]{0,7})[，,]'
          r'(?:(?:'+FIX+'|'+CHECK+r'|刚装完|刚量完)[，,])?(?P<exact>'+EXACT+r')(?:是|有|为)?'
          r'(?P<new>'+NUM+r')(?P=u)(?P<suffix>[一-鿿]{0,7})',s)
    if not m:
        return
    v=m.groupdict()
    if (v['n']==v['new'] or re.search(r'[二三四五六七八九十百千万\d]'+'|原价|先|以前|之前|剩下|再买|不是',v['left'])
            or re.search(r'以上|至少|左右|不到|不到|超过|以下|以内|之外|不够|半|和|又|还有|每|需要',v['tail'])
            or v['suffix'] and v['suffix']!=v['tail']):
        return
    left=re.sub(r'^(?:嗯|呃)(?:我看一下|我想一下)?[，,]','',v['left'])
    return Edit(left+v['exact']+(v['verb'] or '是')+v['new']+v['u']+v['tail'],'precise')


def last_date(s):
    m=re.fullmatch(r'(?P<a>[^，,。]{0,17}?)(?P<old>'+WHEN+r')(?P<b>[一-鿿]{0,10})[，,]'+FIX+
           r'[，,](?:是)?(?P<mid>'+WHEN+r')(?:的)?[，,]'+CHECK+r'[，,](?:还是|确定是|才发现是|实际是|原来是|是)'
           r'(?P<last>'+WHEN+r')',s)
    if (not m or m['last']==m['mid'] or not same_precision(m['old'],m['last'])
            or not same_precision(m['mid'],m['last']) or TIME.search(m['a']+m['b'])
            or re.search(r'到|至|或者|另外|还有|[前后]一天|以前|之后',m['b'])):
        return
    return Edit(m['a']+m['last']+m['b'],'verifiedDate')


# Require the same syntactic field in two different clauses. Only replace
# the selected value, leaving the other clause and its order untouched.
KIN=r'(?:姐姐|哥哥|弟弟|妹妹|叔叔|小叔|姑姑|舅舅|爸爸|妈妈|爷爷|奶奶|外婆|外公|阿姨|同学|老师|师傅|[老小阿][一-鿿])'
INDEX=r'(?:第'+NUM+r'(?:组|位|个|间|袋|排|批|场|队|天|站|节|次|辆|桌)|'+NUM+r'号(?:桌|车|线|房|厅|组|场)|[早中午晚]饭|早餐|中餐|晚餐)'
ROOM=r'(?:[一二三四五六七八九十]楼|[东西南北前后]门|[主次]卧|卧室|客厅|阳台|厨房|书房|卫生间|办公室|餐厅|门口|走廊|教室|车库|院子|门厅)'
FIELD='(?:'+KIN+'|'+INDEX+'|'+ROOM+'|'+CLOCK+'|'+DAY+')'
VERB=r'(?:打算|准备|想|要|去|来|负责|先)?(?:放|吃|用|装|带|摆|买|取|送|修|贴|裁|找|刷|擦|查|洗|运|借|教|换|改|修理|上|选|分|端|走|坐|看|喝|住|拿|穿|订|点|做|打|放在|排在|安排|到|去|给|在|选用|改|用上|收|学|借|烧|开|画|乘|领|叫|逛)'
KEYED=re.compile(r'(?P<field>'+FIELD+')(?P<verb>'+VERB+r')(?P<value>[一-鿿0-9]{1,10})$')
NO_NOUN=re.compile(r'不|没|也|又|再|仅|还|和|跟|与|或|都|别|相同|一样|各|一起|除了|最多|至少|至多|建议|行吗|应[该当]|以[前后]|预[计估]|另|分别|只限|原计划')
DELTA=re.compile(r'^(?:改(?:成|为|用|到|坐|上|装|吃|买|去|放|选|订|点|带|在)|换(?:成|为|到)?|只(?:放|要|带|装|拿|订|买|用|上)|调整[成为到])')
LATE=r'(?:等(?:一?下|会儿?)|[啊呃哎诶]?不(?:对|是)?|我?(?:刚才|刚刚|刚)?(?:说|记|念|写|看|算|报)错了?|更正(?:一下)?)'
COLOR=r'(?:(?:深|浅|淡)?[红黄蓝绿橙紫粉白黑灰棕褐金银青]色)'
REST=r'(?:照旧|照常|不变|不动|不用改|不改|照带|还是原来那样|保持不变|时间不变|地点不变|数量不变)'


def parallel(s):
    # A correction for one of two owners can occur after the sentence
    # boundary. Keep punctuation literal, never map by nearest mention.
    m=re.fullmatch(r'(?P<x>[^，,。]{3,20})(?P<comma>[，,。])(?P<y>[^，,。]{3,20})[，,。]'
                   r'(?:(?P<cue>'+LATE+r')[，,])?(?P<new>[^，,。]{3,23})(?:[，,](?P<hold>[^，,。]{2,16}))?',s)
    if not m:
        return
    x,y,cue,tail,hold=(m[k]for k in ('x','y','cue','new','hold'))
    if NO_NOUN.search(x+y+tail) or re.search(r'今明|依次|之后|然后|只有|先后|次序|原定|打算|预计|原来|过去',x+y):
        return
    # Accept a complete restatement of a single fact after an admission
    # of error. A stable predicate and subject must both be present.
    def parse(z):
        return KEYED.fullmatch(z)
    a,b=parse(x),parse(y)
    if not a or not b or a['field']==b['field']:
        return
    for left,right in ((a,b),(b,a)):
        key,prop,old=left.groups()
        other=right['field']
        if (not tail.startswith(key) or hold and not re.fullmatch(re.escape(other)+REST,hold)
                or sum(s_.count(key) for s_ in (x,y))!=1 or other in tail):
            continue
        if not any(re.fullmatch(k,key) and re.fullmatch(k,other) for k in (KIN,INDEX,ROOM,CLOCK,DAY)):
            return
        body=tail[len(key):]
        value=None
        if cue and re.search('错|不对|更正',cue) and body.startswith(prop):
            if prop in ('在','到','去','给'):
                # A locative phrase must retain its final verb.
                if left['verb']!=right['verb'] or len(old)<2 or body[-1:]!=old[-1:]:
                    return
            value=body[len(prop):]
        elif (d:=DELTA.match(body)):
            act=d[0]
            rest=body[d.end():]
            if re.search('就行|吧$',rest):
                return
            if act in ('改成','改为','换成','换为','调整成','调整为'):
                if rest.startswith(prop):
                    value=rest[len(prop):]
                elif prop in ('想吃','吃','选','买','订','装','坐','上','用','喝','带','穿','看','点'):
                    if not re.match(VERB,rest) and not re.match(NUM,old):
                        value=rest
            elif act in ('换到','改到','调整到') and prop in ('去','到','在','排在','放在'):
                value=rest
            elif act=='换' and re.fullmatch(COLOR,rest) and (c:=re.fullmatch(COLOR+r'([一-鿿]{1,5})',old)):
                value=rest+c[1]
            elif act.endswith(prop[-1]):
                # Elliptical classifier + noun. The noun may be inherited
                # only if the unit stays identical.
                am=AMOUNT.fullmatch(rest)
                orig=AMOUNT.match(old)
                if am or orig:
                    if am and orig and am['unit']==orig['unit'] and not re.search(NUM,old[orig.end():]):
                        value=rest+old[orig.end():]
                elif act.startswith('改'):
                    value=rest
        if (not value or value==old or len(value)>10 or TIME.search(value+old) or re.search('的$|了$|吧$|吗$|就行|可以|因为|得了',value)
                or re.search(AMOUNT.pattern,old) and not AMOUNT.match(value)):
            return
        if any(term in value for term in ('改成','换成','更正','不动','照旧')):
            return
        revised=key+prop+value
        return Edit((revised if left is a else x)+m['comma']+(revised if left is b else y),'namedAssignment')


def order_items(s):
    # Two distinct quantities joined by 和. A final, explicit item name
    # and an unchanged classifier point to one and only one quantity.
    m=re.fullmatch(r'(?P<left>(?:[你我他她]们?|咱们)?(?:想|先|要|准备|需要|记得|打算|请)?'
                   r'(?:买|带|准备|订|拿|放|送|选|取|装|抬|搬|定|要)(?:了|上|来|走|好|出|去|回)?)'
                   r'(?P<a>'+NUM+r')(?P<u>'+UNIT+r')(?P<x>[一-鿿]{1,5})和'
                   r'(?P<b>'+NUM+r')(?P<v>'+UNIT+r')(?P<y>[一-鿿]{1,5})[，,。]'
                   r'(?P<item>[一-鿿]{1,5})(?:改[成为]|换成|调整[成为])(?P<q>'+NUM+r')(?P<unit>'+UNIT+r')'
                   r'(?:[，,](?P<keep>[一-鿿]{1,5})'+REST+r')?',s)
    if not m or any(NO_NOUN.search(m[k]) or re.search(NUM,m[k])for k in ('x','y')):
        return
    if m['x'] in m['y'] or m['y'] in m['x']:
        return
    for a,u,x,y in [('a','u','x','y'),('b','v','y','x')]:
        if m['item']==m[x] and m['unit']==m[u] and m['q']!=m[a] and (not m['keep']or m['keep']==m[y]):
            return Edit(s[:m.start(a)]+m['q']+s[m.end(a):m.end('y')],'itemCount')


def adjudicated(s):
    # A third, explicitly checked value supersedes both prior attempts.
    # The three heads must be interchangeable units or place suffixes.
    m=re.fullmatch(r'(?P<prefix>[^，,。]{1,21}?)(?P<old>(?:'+NUM+UNIT+'|[东西南北左右前后正侧][门站楼区排座厅口]))[，,]'+FIX+
                   r'[，,](?:是)?(?P<mid>[^，,。]{2,7})[，,]'+CHECK+
                   r'[，,](?P<precision>准确|实际|确定|确切|最终|应该|还是)?是(?P<final>[^，,。]{2,7})',s)
    if m and not re.search(r'每|共计|也|另|别|前后|第|至少|合计|还差|差了|剩|以前|后[来面]|原本|原来',m['prefix']):
        vals=[m[k]for k in ('old','mid','final')]
        amounts=[AMOUNT.fullmatch(x)for x in vals]
        anchored=all(amounts) and len(set(a['unit']for a in amounts))==1
        places=all(re.fullmatch(r'[东西南北左右前后正侧][门站楼区排座厅口]',v)for v in vals)
        if ((anchored or places and len(set(v[-1]for v in vals))==1)
                and vals[0]!=vals[1] and vals[1]!=vals[2]):
            return Edit(m['prefix']+m['final'],'checkedField')
    # Subject first, then object. The middle predicate must occur in
    # both revisions and the last subject must already be established.
    m=re.fullmatch(r'(?P<x>'+KIN+')(?P<p>(?:帮|替|给|带|请)[你我他她]们?'+VERB+r')(?P<old>[一-鿿]{1,5})[，,]'+FIX+
                   r'[，,](?P<y>'+KIN+r')(?P=p)(?P=old)[，,]'+CHECK+
                   r'[，,](?:确定|应该|实际)?是(?P<last>(?P=y)(?P=p)(?P<new>[一-鿿]{1,5}))',s)
    if m and m['x']!=m['y'] and m['old']!=m['new'] and not NO_NOUN.search(m['old']+m['new']):
        return Edit(m['last'],'samePredicate')


def swapped(s):
    """A full retraction reuses every predicate and reverses exactly two roles."""
    pieces=re.split('[，,。]',s)
    if not 3<=len(pieces)<=4 or len(pieces)==4 and not re.fullmatch(FILL,pieces[1]):
        return
    if not re.fullmatch('(?:哦|啊|哎|呃|诶|噢)?(?:不对|不对不对|我说反了|说反了|我刚才说反了)',pieces[-2]):
        return
    old,new=pieces[0],pieces[-1]
    if len(old)<5 or len(old)>23 or len(old)!=len(new):
        return
    def parse(x):
        parts=re.split('([你您他她我]们?)',x,maxsplit=2)
        if len(parts)!=5 or parts[0] or parts[1]==parts[3]:
            return
        if not re.fullmatch('(?:负责|会|要|来|先|可以)?(?:教|给|送|帮|带|接|领|替|陪|找|喊|请|借给|告诉|问|帮着|跟|向|通知|提醒|邀请|拜访|看望|联系)',parts[2]):
            return
        if re.search('^[你您他她我]|没|别|不|未|也|再|都|另|又|或者|还|说|问|才|应该|只有|也许|从来|一起|各自|先后|轮流|刚才',parts[4]):
            return
        return parts[1],parts[2],parts[3],parts[4]
    a,b=parse(old),parse(new)
    if a and b and a==(b[2],b[1],b[0],b[3]):
        return Edit(new,'retractedRoles')


def plan_slots(s):
    """Two distinct time slots, one explicit replacement, no new time or actor."""
    parts=re.split('([，,。])',s)
    if len(parts)!=5:return
    x,sep,y,_,target=parts
    def slot(t):
        return re.fullmatch(r'(?P<key>早上|上午|中午|下午|晚上|清早|傍晚|清晨|早饭|午饭|晚饭|早餐|午餐|晚餐)'
                            r'(?P<verb>想吃|吃|喝|去|看|买|学|做|准备|要吃|想喝|练|上|点|选)(?P<obj>[一-鿿]{2,7})',t)
    owner=re.match('(?:(?:今天|明天|后天)?(?:[我你他她]们?|咱们|大家)?)',x)[0]
    first,second=slot(x[len(owner):]),slot(y)
    if not first or not second or first['key']==second['key'] or first['verb']!=second['verb']:
        return
    modal=target.endswith('吧')
    m=re.fullmatch(r'(.{2})(?:改成|调整为|改为|换成)([一-鿿]{2,8})',target[:-1] if modal else target)
    if not m:return
    k,chosen=m.groups()
    pair=[first,second]
    if sum(key['key']==k for key in pair)!=1:return
    index=int(k==second['key'])
    if modal and not index:return
    a,b=pair[index],pair[1-index]
    meals=('早饭','午饭','晚饭','早餐','午餐','晚餐')
    if (a['key']in meals)!=(b['key']in meals):return
    prop=a['verb']
    if chosen.startswith(prop):chosen=chosen[len(prop):]
    objects=[a['obj'],b['obj'],chosen]
    if (len(set(objects))!=3 or any(len(v)<2 or NO_NOUN.search(v) or TIME.search(v)
            or re.search('要|了|吗|行|吧|再|着|也|先|[我他她你谁]|可以|能否|都|得|去|成|给|从|有|[两一二三四五六七八九十]',v)
            for v in objects)):
        return
    if prop=='去':
        # All three values have to be parallel verb phrases.
        if not all(re.fullmatch('(买|看|配|拿|取|选|学|修|送|接|问|办|借|换|找|上|听|领|打|吃|喝|练|逛|还)[一-鿿]{1,5}',v)for v in objects):
            return
    elif any(re.match(VERB,v)for v in objects):
        return
    values=[first[0],second[0]]
    values[index]=k+prop+chosen+('吧' if modal else '')
    return Edit(owner+sep.join(values),'scheduleSlot')


def related_quantity(s):
    # Two independent, explicitly named fields, in either order.
    m=re.fullmatch(r'(?P<prefix>(?:[你他她我]们?|咱们)?(?:想|先|要|请|打算)?(?:订|买|带|送|取|留|准备|安排|定|预订)了?)'
                   r'(?P<n>'+NUM+r')(?P<u>'+UNIT+r')(?P<t>'+WHEN+r')(?P<item>(?:要|来)?(?:送|拿|取|送到|到|买|用)?的[一-鿿]{1,6})[，,。]'
                   r'(?:(?:份数|数量|个数|数目)?改[成为])(?P<new>'+NUM+r')(?P=u)[，,]'
                   r'(?:日期|时间|星期|日子)(?:也)?(?:说错了?|记错了?|改一下|换一下|写错了?|不对)[，,]'
                   r'(?:改到|改成|是|换成)?(?P<when>'+WHEN+r')(?P<verb>送|拿|取|用|到)?',s)
    if (m and m['n']!=m['new'] and m['when']!=m['t'] and same_precision(m['t'],m['when'])
        and (not m['verb'] or m['item'].startswith(m['verb'])) and not NO_NOUN.search(m['item'])):
        return Edit(m['prefix']+m['new']+m['u']+m['when']+m['item'],'scheduleAndCount')


# Constrain a fragment to syntax which still expects an argument.
# Never fold standalone content words just because they were repeated.
OPEN=re.compile(
    r'(?:[我你他她]们?|咱们|您|大家|这里|这边|那个|这个|然后|待会儿?|等会儿?|要不|请|麻烦|今天|明天|先|现在)*'
    r'(?:把|给|能把|需要|看到|打算|想要|想|找|要去|想去|在找|看见|有|买了?|给我买了|收到|订了|拿着|拿了|等了|到了|去了|有了|带了|放在|准备|希望|在|到|等你|看了|帮我|给你|给他|给她|待会|收了|刚刚|找到|这边的|我觉得|打算先|想先|说的是|这次的|你能|我先|想要先|这次是|想把|准备把|打算把|有的|我想说|要不咱们先)?'
    r'(?:一[件箱瓶条只把双个份卷位家颗间盒辆张包桶块册对根种支本]|这[件个家盒种条位本张辆]|那[件个家盒种条位本张辆])?$')
INTRO=re.compile(r'^(?:呃|嗯|然后|今天|当时|刚才|现在|我|他|她|你|咱们|我们|大家|这边|我给|我想|我刚才|他给我|刚刚|早上|这里|刚|今天上午|上午|晚上|先|等会儿?)')
TRUNCATE=re.compile(r'(?:着呢|吧|对吧|好吧|啊|怎么样|行不行|对不对|怎么|吗|问|了没有|说完|重要|区别|大声|喊|提醒|请求|一会儿|千万|真的|赶快|快点|慢点|谢谢|再三|务必|还[是有]|好好|没|不想|本来|原本|是指|上次|前面|后面|各|二者|都|还要|依次|强调|先后|有的|无论|别的|等于|另外|和|一句|只是|比较|两人|同时|同样|第[一二三])')
UNSAFE_RESTART=re.compile(r'应该|也|又|就不|另外|再|还[是有]|一定|也许|才有|是吧|诶|然后|更|都|和|跟|非|不|没|别|分别|先后|[^等]等$|还要|可[能以]|分别|其[余他]|叫作|几个|一个人|[零\d一二三四五六七八九十两].{0,3}个[都各]|^[人地事也不是的来先就会都这那才了对和去要还所我你他她咱每]|[吗吧呢]$')
FINAL_HANDLER=re.compile(r'(?:[，,。]|^)(?:[哦噢啊呃嗯唉哎诶]?不对|不是|说错|说反|不对劲|更正|改[成为到用]|算了|啊不|不[，,。])')


def continuation(s):
    if (TRUNCATE.search(s) or FINAL_HANDLER.search(s) or len(s)>48 or s.count('。') or re.search('并|否|当然|难道|真的|都要|不能|没有|不是|你说|等一下',s)):
        return
    m=re.fullmatch(r'(?P<left>[^，,。]{2,20})[，,](?:(?P<cue>'+FILL+')[，,])?(?P<right>[^，,。]{4,32})',s)
    if not m:
        return
    a,_,b=m.groups()
    for n in range(min(len(a),len(b)-2,12),1,-1):
        if a[-n:]!=b[:n]:
            continue
        echo=b[:n]
        after=b[n:]
        before=a[:-n]
        if (echo in after or echo in before or UNSAFE_RESTART.search(after)
            or not OPEN.fullmatch(echo) or not re.search('把|在|给|能|这|那|要|到|想|等|一|先|有|打算|希望|了|准备|麻烦|待会',echo)):
            return
        if before and (len(before)>10 or not INTRO.match(before) and not re.search('的|买了|着|看见|看到|找|有|想|拿|等|到|上午|过|收到|带来',before)):
            return
        if re.search(NUM,echo) and re.match(NUM,after):
            return
        if echo.endswith('了') and not m['cue'] and not re.match(NUM+'|很久|好久|一会',after):
            return
        if echo in ('有的','这个','那个','然后','这里','这边','先','咱们','你们','我们','今天','明天'):
            return
        if not m['cue'] and echo.endswith(('有','等你','等他','等她','等我','想','给你','给我','给他','给她')):
            if not re.search('^[几一二三四五六七八九十两]+|好了|完了|好以后|好了再|好后|才|准备好|回来|了再',after):
                return
        if not before and not re.search('把|想|打算|找|先|等|一|有|看见|看到|的|给',echo):
            return
        return Edit(before+b,'unfinishedCopy')


# Keep a syntactic frame only when both fragments name the same kind
# of orientation, grade, size, interval or other property. Never drop
# an object from an otherwise complete clause without an explicit cue.
ATTRIBUTE=(r'靠(?:左|右|外|里|内|窗|门|墙|边|中间)',r'往(?:左|右|外|里|内|前|后|东|西|北|南)',
           r'[左右上下内外前后东西南北](?:边|面|方|侧|头)',r'(?:大|中|小|特大|加大|超大|最小)号',
           r'(?:短|长|中)期',r'(?:大|中|小)型',r'(?:高|低|中)[筋档级层速温频]',r'[前后今明去]年',
           COLOR,r'[男女]生',r'(?:上上?|下下?)个?(?:星期|周|月)',r'(?:早晨|白天|早上|上午|下午|晚上|凌晨|傍晚|中午)')
LOCATION=r'(?:厨房|客厅|卧室|走廊|阳台|浴室|楼下|楼上|院子|书房|房间|餐厅|教室|办公室|宿舍|车站|楼道|大厅|门口)'
PAIR_PROP=re.compile(r'(?:放在|放|填在|坐在|摆在|挂在|站在|贴在|开在|放到|挂到|选|申请|买|订|选用|用|放进|穿|换|拿|领|坐|搬|住|装|涂|做|要|到|在|是)(?:的?是)?$')


def unfinished(s):
    m=re.fullmatch(r'(?P<p>[^，,。]{2,28})[，,](?P<fill>'+FILL+r')[，,](?:是)?(?P<q>[^，,。]{2,24})',s)
    if not m or re.search(r'并|但是|另|都|还|原定|又|曾|以前|各|已经|只有|也|先后|一起|没|不|不是|再|至少|恰好|现在|之前|和|比较',m['p']+m['q']):
        return
    p,q=m['p'],m['q']
    for prop in (*ATTRIBUTE,LOCATION):
        a=re.search('(?:'+prop+')$',p)
        b=re.search(prop,q)
        if not a or not b or a[0]==b[0] or a.start()==0:
            continue
        old=p[:a.start()]
        lead=q[:b.start()]
        end=q[b.end():]
        if (not PAIR_PROP.search(old) or lead and not old.endswith(lead)
            or not end or len(end)<2 or not re.search('的|上|下|了|里|着|完|所|过|外|[箭座架格板台区处面栏头门盒子窗口]|本|证|时',end)
            or re.search(prop,end) or re.match(r'或|也|有|才|就|已经|先|另|还|第|得|能|比|和|比较|跟|再|去|同时|又|却|没|加|要|太|为',end)
            or TIME.search(end)):
            continue
        if prop==LOCATION and (not lead.endswith('在') or not old.endswith('在')):
            return
        if not lead and not re.search(r'(?:是|在|用|放|挂|坐)$',old):
            return
        if len(old)<=1 and old=='是':
            return
        return Edit(old+q[b.start():],'matchingProperty')
    pack=re.search(r'(?P<kind>是|收到|拿到|给了|带来|买了|订了)一(?P<unit>[包袋箱盒桶瓶筐卷捆提篮罐])$',p)
    new=re.fullmatch(r'一([包袋箱盒桶瓶筐卷捆提篮罐])([一-鿿]{2,6})',q)
    if (pack and new and pack['unit']!=new[1] and not re.search(NUM,new[2])
            and not re.search('多|少|的话|就|装|放|够|其他|比较|之间|很|能|这种',new[2])
            and not re.search('各|和|才|共|另|每|分别|两份',p)):
        return Edit(p[:-2]+q,'classifier')
    if re.fullmatch(r'[你我他她]们?在',p) and q.startswith(p[:-1]+'是在') and q.endswith('的'):
        return Edit(q,'adverb')
    return None


def interrupted(s):
    """Verbatim fragments from live speech, inside a single clause.

    Restrict the edit to a matched interruption. No global normalisation
    of a real conversational sentence or external substitution is allowed.
    """
    edits=[]
    def one(regex,head,kind):
        for m in re.finditer(regex,s):
            if m.start()==0 and m.end()==len(s):
                continue
            edits.append(Edit(s[:m.start()]+head(m)+s[m.end():],kind))
    one(r'(?P<n>[二三四五六七八九][三四五六七八九])(?:[，,]?\s*(?:呃呃?|嗯嗯?|额)[，,]?)(?P=n)(?=[十百千][个名条份场页套辆张位户斤项笔只把支人件次家本杯盒天米岁批组栋座家所辆])',
        lambda m:m['n'],'unfinishedMagnitude')
    one(r'(?<![上下])(?P<m>上|下)(?P<u>个?(?:月|星期|礼拜|周))(?:[，,]?(?:呃呃?|额|嗯嗯?)[，,]?)(?P=m)(?P=m)(?P=u)(?=的|在|开|卖|买|有|要|来|去|走|才|进|做|到|能|[一二三四五六日])',
        lambda m:m['m']*2+m['u'],'adjacentPeriod')
    one(r'(?P<aux>是|在|就)(?P<d>'+DAY+r')(?P=aux)(?P<t>'+DAY+r')(?=是|有|的|到|才|开|能|去|用|要|做|给)',
        lambda m:m['aux']+m['t'] if m['d']!=m['t'] else m[0],'timeRestart')
    one(r'(?P<p>给|向|跟|问|替)(?P<w>[你我他她])们[，,]?(?:'+FILL+r'[，,])?(?P=p)(?P=w)(?=讲[一讲]|说[一说下]|解释|介绍|看[一下看]|聊聊|讲解|听听|演示|汇报)',
        lambda m:m['p']+m['w'],'personRestart')
    one(r'(?P<p>[你我他她]们|咱们|大家)是(?P<t>应该|需要|可以|要|能|得)[，,](?:'+FILL+r'[，,])?是不是(?P=t)(?=[一-鿿]{2,32}(?:吗|[？?]|$))',
        lambda m:m['p']+'是不是'+m['t'],'questionRestart')
    one(r'(?P<p>[你我他她]们|咱们|大家)(?P<x>这|那)(?P<w>[一-鿿])[，,](?P=p)(?P=x)个(?=[一-鿿]{3,10}(?:的|是|对于|就是|里面|来说))',
        lambda m:m['p']+m['x']+'个' if m['w'] not in '些家项件段份类款块里场次种个时天边面人套只笔点台样部么' else m[0],
        'interruptedDemonstrative')
    # A stranded subject or predicate, followed by a fresh finite
    # clause. Do not carry an object across two speakers or a list.
    one(r'(?P<p>[我他她你]们|咱们|大家)不是[，,](?P=p)(?P<q>就是|是要|想要|正在|只是|都在)(?=[一-鿿]{3,})',
        lambda m:m['p']+m['q'] if m.start()==0 and '而是' not in s and '吗' not in s else m[0],'copularRestart')
    one(r'(?P<prep>给|替|帮|跟|向)(?P<p>我|他|她|你)(?P<aux>会|将|要|应该|准备|可以|想|能)(?P=prep)(?P<q>您|你|我|他|她)(?=一[个位份张本条袋台封把件支盒瓶]([一-鿿]{2,7})(?:[，,。]|$))',
        lambda m:m['aux']+m['prep']+m['q'] if m['p']!=m['q'] and m['p'] in '我他她' and m.start()>=2 and s[m.start()-2:m.start()] in ('到时','然后','我也','我想','我再','到后','这边','那边','回头') else m[0],'dativeRestart')
    one(r'(?P<p>[我他她你])们(?P<place>这边儿?|那边儿?|这儿|那儿)[，,](?P=p)(?P=place)(?=知道了|明白了|收到了|看到了|清楚了|看过了|听见了|收下了|看见了)',
        lambda m:m['p']+m['place'],'subjectRestart')
    one(r'(?P<verb>[一-鿿]{2,4})(?:的)?(?:过程当?中|期间)[，,]'+FILL+r'[，,](?P=verb)(?P<after>结束|完了|完成|好|完)(?P<when>以后|之后|后)(?=[，,][一-鿿]{3,})',
        lambda m:m['verb']+m['after']+m['when'] if m.start()==0 and not re.search(r'和|及|[都也各]|同时|分别|都要|都可以|无论|之[前中]',s) else m[0],'temporalRestart')
    one(r'(?P<degree>大部分|大多数|绝大多数|少数|一部分|很多|好多)(?P<brief>人|户|村|家|工)[，,](?P=degree)(?P<target>公司|企业|员工|人员|学校|机构|工人|学生|家庭|老师|商家|居民|住户|地方|部门)(?=[一-鿿]{2,14}的)',
        lambda m:m['degree']+m['target'] if m.start()==0 and not re.search('和|各|两种|以及|分别|少部分|另一|包括|或者|都要|其他|占|人均|不同|人数|比较|相关|从业',s) else m[0],'quantifierRestart')
    one(r'(?P<a>一个|这[一个]|那[一个])(?P<first>[一-鿿])(?P=a)(?P<last>[一-鿿]{1,2})[，,](?P<who>[你我他她]们?|咱们|大家)是(?P=a)(?P=first)(?P<tail>[一-鿿])(?=[。！]|$)',
        lambda m:m['a']+m['last']+'，'+m['who']+'是'+m['a']+m['first']+m['tail'] if s[:m.start()].endswith('不是') and m['last']!=m['first'] and m['last']!=m['tail'] else m[0],'negativeContrast')
    one(r'(?P<pron>[你我他她]们|咱们|大家|[你我他她])(?P<modal>可能|可以|应该|能够|愿意|需要)(?P<ref>自己|亲自|直接|主动|提前|及时)不(?P=modal)(?P=ref)(?=[一-鿿]{2,})',
        lambda m:m['pron']+'不'+m['modal']+m['ref'] if re.search('做不到|办不到|没有办法|不会去|做不了|不现实|来不及',s[m.end():]) and not re.search(r'[吗呢谁]|[？?]|[是否]不[是否]',s) else m[0],'modalRestart')
    # An explicit hesitation and repeated predicate followed by a more
    # specific noun with the same head. Without a pause it can be a list.
    one(r'(?P<p>清理|清洁|打扫|搬动|修理|更换|检查|整理|维修|打开|清洗|处理|安装|修补|拆除|擦洗|打理|打包|搬运|清扫|参观|购买|订购|准备|查看|关闭|确认|设置|选择|统计|使用|调整|制作|搭建|联系)'
        r'(?P<old>[一-鿿]{1,3})(?P<head>[厂店园池厅墙门窗房间台机板车线道路带水缸子盘器具账卡票表室馆库柜床灯箱架桶站区场厅队组架厅员校网])'
        r'[，,]'+FILL+r'[，,](?P=p)(?P<new>(?:这|那)个[一-鿿]{1,4}(?P=head))(?=[，,。]|$)',
        lambda m:m['p']+m['new'] if not re.search(NUM+'|也|他|并|又|再|各|另|或|原|和|新|旧|给|点|完|其他|先|还|所有|全部',m['old']+m['new']) else m[0],
        'interruptedPredicate')
    changes={x.body:x for x in edits if x.body!=s}
    return next(iter(changes.values()))if len(changes)==1 else None


HIGH_RISK=re.compile(
    r'读数|不许|一定要|严禁|格式|钱|元整|千克|密码|紧急|资金|合同|成交|金额|资费|款项|患者|订单|危险|病人|凭据|危险|签约|安检|票号|'
    r'证件|地址|法规|处罚|工号|航班|卡号|电话|手机号|账号|收款|账单|账号|股价|财产|欠款|手术|指示|裁判|利率|村名|地图上|'
    r'单独|甲方|乙方|听写|照打|跟读|照抄|照实|誓词|解释一下这句话|课堂|演练|练习|原词|原字|口供|章程|发言人|旧版|剧本|我记下|'
    r'模拟|复述|口号|都写|都记|全记|全留|说过|别弄|建议|反复|再三|故意|没想好|备选|作废|没有定|暂时|未确认|批准|原先|取消|问过|撤[回销]|暂[缓停]|'
    r'为什么|确认一下|比较一下|传言|刚才[他她]说|老板说|前面|后面那句|算数|原[来先]的|不算|照旧的|上次的|每次|轮流|分开|各[自算记]|两边|分批|'
    r'依次|第[一二]次|加起来|总额|两种|两个方案|没定|两[次者]|条件|前提|假[如设]|无论|不管|拒绝|未通过|留着|原版|词[条语]|意思是|反问|'
    r'读[作为]|称[作为]|翻译|示例|比方|比喻|不对劲|区别|照着|实录|重音|朗诵|第一句|字面|意[思义]不同|叫作|姓[氏名]|故[意事]|名称|暗号|'
    r'(?<![跟向对和])(?:[老小][一-鿿]|[你他她您]们?|领导|主任|经理|同事|师傅|同学|顾客|客户|大家|老师|朋友|老板|有人|别人|父亲|母亲|爸妈|爸爸|妈妈|老爸|老妈|阿姨|爷爷|奶奶|[外公婆叔舅姑姨哥弟姐妹妹]{2,3})(?:刚才|刚刚|曾经|一再|当时|刚|又|还|也|昨天|当面|一直|总|再三|反复|刚刚还|还在)?(?:问|说|讲|提议|表示|认为|决定|宣布|提醒|要求|强调|想法|答复)')
AGAIN=re.compile(r'要不然|来回|待[审批]|好不好|对不对|还没有|不[知明]|记不[得清]|是不是说|一边|哪怕|似乎|不是说|会不会|都行|不见得|不一定|要么|换回来|改回|以后再|能否|每[人数个次位组种件份]|和另|恐怕|分给|另[外一个]|二选一|二者|否则|满[足了]|当时|我们说|我说过|我说的[话不]|没错|算了|好不好|合适吗|别定|了吗|行吗|先不|按计划|两个都')
CANDIDATE=re.compile(r'[，,。]|呃|额|不对|改成|说错|是(?:白天|早上|晚上|上午|下午|夜间)是')


# A separately named field can change while its companion remains fixed.
# Replace only its exact value and carry the original qualifier forward.
UNCHANGED=r'(?:不用动|不用改|保持原样|不用变|不要动|不要改|没变|不调整|照旧|照常|不动|不改|保持不变|不变)'
UNCHANGED_FIELD=r'(?:场地|地点|球场|会场|日期|时间|位置|数量|数目|个数|颜色|尺寸|尺码|大小|规格)'
MEASURE=r'(?:英寸|寸|厘米|毫米|公分|码)'
DENY_SCOPE=re.compile(
    r'原[本定来先]|假定|旧的|刚才|上回|已经|曾经|之前|过去|昨天|目前|本来|先前|刚刚|以后|以前|上次|'
    r'明确|后面还有|规定|问|觉得|以为|提醒|通知|同意|确实|听到|写|告诉|说|讲|念|报过|记录|登记|例子|'
    r'不要|不能|至少|左右|大约|大概|估计|差不多|多于|不超过|到时候|各|分别|之后|另|只有|还没|没来|想好|'
    r'取消|改回|记得|后来|仅限|试用|车票|机票|火车|药|挂号|时刻表|车次|发车|到达|起飞|下班|早班|机位|'
    r'日记|台本|票价|剂量|读作|限额|下单|收款|报名|约定好|过敏|算错|禁止|指令|还不是|显然|只剩|多说|少说')


def named_field(s):
    if not re.search(r'(?:时间|时刻|尺寸|大小|尺码|规格)改[为到成]',s):return
    parts=re.split(r'([，,。])',s)
    if len(parts) not in (3,5) or DENY_SCOPE.search(parts[0]):return
    old,_,change=parts[:3]
    if (not 5<=len(old)<=32 or re.search(r'和|又|也|不|别|再|没|共|第二|还是|或者|前后|万一|可能|两场|他|她|老[一-鿿]|小[一-鿿][说想要让请]|让|应该|都|反复|起初|要么|每|至|好像|应该是',old)
            or re.search('各|都|每|另',change)):return
    suffix=''
    if len(parts)==5:
        m=re.fullmatch('('+UNCHANGED_FIELD+')'+UNCHANGED,parts[-1])
        if not m:return
        suffix=parts[-2]+parts[-1]
        steady=m[1]
    else:
        steady=''
    clock=re.fullmatch(r'(?:时间|时刻)改(?:成|为|到)('+HOUR+r')',change)
    size=re.fullmatch(r'(?:尺寸|大小|尺码|规格)改(?:成|为)('+NUM+r')('+MEASURE+r')',change)
    if clock:
        if steady=='时间' or not re.search('预订|定[在于]|订[在于]|约|定下|安排|集合|见面|预约|订|碰头|出发|开会|开始|上课|入场|比赛',old):
            return
        hits=list(re.finditer(HOUR,old))
        if len(hits)!=1 or len(list(TIME.finditer(old)))>1:return
        prior=hits[0]
        value=clock[1]
        regular=r'(?:[一二两三四五六七八九十]|十[一二]|[1-9]|1[012])点(?:半|整|一刻|三刻)?'
        if any(not re.fullmatch(regular,e) for e in (prior[0],value)):return
        if (re.search('点[零一二三四五六七八九十几多]|[前后至到过半]$',old[:prior.start()])
                or re.match('前|后|到|至|几|多|钟|过|再|开始到|结束|整|半|零|一|二|三|四|五|六|七|八|九|十',old[prior.end():])):
            return
    elif size:
        if steady in ('尺寸','尺码','大小','规格') or not re.search('买|拿|选|要|冲印|冲洗|打印|定做|做|订|挑|换|裁|制作',old):
            return
        hits=list(re.finditer('('+NUM+')('+MEASURE+')',old))
        if len(hits)!=1 or hits[0][2]!=size[2]:return
        prior=hits[0]
        if re.search('长|宽|高|厚|半|多|少|到|至|带|大于|小于|点|第|间隔|乘|加|减|除|万|零',old[:prior.start()]) or re.match('左右|半|长|宽|高|厚|至|到|多',old[prior.end():]):return
        value=size[1]+size[2]
    else:return
    if prior[0]!=value and not re.search(r'(?<![0-9一二两三四五六七八九十])'+re.escape(value),old):
        return Edit(old[:prior.start()]+value+old[prior.end():]+suffix,'namedProperty')


def swapped_message(s):
    """Exact repeated message with explicit reversal of both participants."""
    pieces=re.split('([，,。])',s)
    if len(pieces) not in (5,7):return
    old,_,marker,_,new=pieces[:5]
    if not re.fullmatch(r'(?:哎|啊|呃|哦|噢|诶|唉)?(?:我)?(?:刚才)?(?:说|讲|弄|记)反了',marker):return
    m=re.fullmatch(r'是?([你我您]们?)(把[一-鿿]{1,8}?(?:发给|寄给|交给|转给|送给|递给|还给|拿给|带给|留给|回给))([你我您]们?)',old)
    if not m or m[1].rstrip('们')==m[3].rstrip('们') or new!=m[3]+m[2]+m[1]:
        return
    if re.search('谁|他|她|我|你|您|别|不|没|也|再|给.+给|先|还在|或者|另|都|跟|和|那边|刚刚|钱|礼金|钥匙|卡|票|信封|原件|包裹|凭据',m[2]):return
    if len(pieces)==7 and (not re.fullmatch('[一-鿿]{3,19}',pieces[-1]) or
            re.search('反|不|还|没|说|记|讲|给|也|先|寄|送|发给|都|别|换|改|才|让|确定|问|拿|交|带',pieces[-1])):return
    return Edit(''.join(pieces[4:]),'messageDirection')


def retraced_amount(s):
    """Only an exact, explicit rejection of the former count."""
    subject=r'(?:请|帮我|你帮我|你|我要|我想|我|我们|麻烦|今天|咱们|这次|一批|给我|现在|这边|那就|那我|先|想|准备|就|把[一-鿿]{1,5})'
    action=r'(?:摆|放|买|点|订|递|做|发|印|洗|备|选|挑|带|拿|送|需要|搬|留|要|取|准备|切|排|装|做成|挑出|选出|拿出|做出|定做|取出|拍|打包|配)'
    m=re.fullmatch(r'(?P<left>'+subject+r'{0,3})(?P<act>'+action+r')(?P<old>'+NUM+r')(?P<unit>'+UNIT+r')'
                   r'(?P<tail>[一-鿿]{0,6})[，,]不是(?P=old)(?P=unit)[，,](?P=act)?(?P<new>'+NUM+r')'
                   r'(?P=unit)(?P=tail)(?P<after>[，,][一-鿿]{2,14})?',s)
    if not m or m['old']==m['new'] or DENY_SCOPE.search(s):return
    rest=m['tail']+(m['after']or'')
    if (re.search(r'有|才|剩|少|差|够|每|也|没|还|都|一起|或者|不|错|[说念讲]|共|总|之前|记错|只是|后来|别|最低|至少|最多|比较|多|以下|以上|起步',s.replace('不是','',1))
            or re.search(NUM,rest) or m['unit'] in ('年','月','日','天','星期','个月','小时','分钟')):return
    return Edit(m['left']+m['act']+m['new']+m['unit']+rest,'rejectedAmount')


def false_start(s):
    """An unfinished subject is retraced *without* a change of speaker."""
    m=re.fullmatch(r'(?P<begin>(?:等会儿?|一会儿?|那个时候|等一下|要不这样|到时候|待会儿?|今天晚上|明天早上|明天上午|明天下午)'
                   r'(?:我|你|您|咱们|我们|大家|他们|你们))[，,](?:'+FILL+r'[，,])?(?P=begin)'
                   r'(?P<end>(?:会|就|先|再去|过来|把|帮|准备|打算|需要|可以|想要|打电话|回去)[一-鿿]{2,22})',s)
    if m and not re.search(r'没|不|别|其实|就是我|同时|一起|[你他她我]们?也|同意|强调|说|字|当时|有点|各|跟|和|可能|讲|重复|不同',m['end']):
        return Edit(m['begin']+m['end'],'unfinishedOwner')


def assemble(text):
    mark=ENDING.search(text)
    end=mark[0] if mark else ''
    s=text[:-1] if mark else text
    if AGAIN.search(s) or re.search(r'[！？!?]',s) and not re.fullmatch('.*[？?](?:就是[，,])?(?:咱们|他们|大家|我们)是(?:应该|需要|可以|要|能|得)[，,].+',s):
        return
    if end not in ('？','?'):
        designated=named_field(s)
        if designated:return Edit(designated.body+end,designated.group)
    if end not in ('？','?') and not PROHIBIT.search(s):
        # Independent selectors must not disagree on which operand to
        # remove. Only complete one-sentence interventions qualify.
        edits=[p for fn in (parallel,order_items,adjudicated,related_quantity,swapped,plan_slots,
                            exact_count,last_date,replace_typed,unfinished,swapped_message,retraced_amount,false_start)if(p:=fn(s))]
        if len({p.body for p in edits})>1:
            return
        if edits:
            return Edit(edits[0].body+end,edits[0].group)
    if (not re.search(r'别|不对|改成|说错|该不该|并非|难道|改好|算了|还没|或者|不许|没法|看起来|问题是|为什么',s)
            and not PROHIBIT.search(s)):
        p=continuation(s) or interrupted(s)
        if not p:
            # Incomplete openers with an obligatory object or predicate.
            # No reduction for complete verbs, questions repeated for
            # emphasis, utterance-final tags or quotations.
            m=re.fullmatch(r'(?P<begin>(?:然后|其实|等会儿?|一会儿?|到时候|那时候|接下来|所以)?'
                           r'(?:[你我他她]们?|咱们|大家)(?:可不可以|能不能|可以|能|再|想|请|先|会|要)?'
                           r'(?:帮我把|给我把|把|就|打算把|要把|先把|准备把|是想把|想请))'
                           r'[，,](?:'+FILL+r'[，,])?(?P=begin)(?P<finish>[一-鿿]{4,40})',s)
            if m and len(m['begin'])>=3 and not re.search('人称|谁|他人|我说|每次|再念|又要|刚才|别的|[，,。]|两次|[我你他她]们?就[我你他她]们?就',m['finish']):
                p=Edit(m['begin']+m['finish'],'openPredicate')
        if p and not (p.group=='questionRestart'and end not in ('？','?')):
            return Edit(p.body+end,p.group)


# Earlier stages also generate revisions. Check the whole utterance here
# so a suffix outside the edited clause can still cancel that proposal.
KEEP_READING=re.compile(
    r'[两多]个?角色|分角色|排练用|两人各|各说|逐条|各自说|说法不同|千万别动|(?:原文|原话|这句|上面|文本|全文)别动|不用纠正|不必纠正|不用更正|无需纠正|两遍|三遍|'
    r'照实(?:记|写|录|转)|(?:依|照|按)原样|别改(?:动|字|写)?(?=[，。、！？,!?]|$)|不要修改|'
    r'处方|病历|证词|处罚|操作指令|原始凭|过敏|法律依据|录音核|照录|别删|不要处理|分开记|分开来记|凭证|'
    r'[，,。](?:要是|如果|假如).{0,12}(?:同意|确认|允许|可以|答应)(?:的话)?[。！!]?$|假设|等(?:他|她|你|对方).{0,6}(?:同意|确定|确认|答复)')

def keep_utterance(text,audit):
    return (audit and any(audit.get(k)for k in ('multipleSpeakers','speakerConflict','speakerReview',
            'crossTalk','quoted','keepSpeaker','keepOriginalSpan','hiddenSpeech','incompleteCheck'))
        or REPORT.search(text) or KEEP_READING.search(text))


def review(editor,text,result,*,context='',terms=(),audit=None):
    value,meta=result
    if (not isinstance(text,str) or not isinstance(value,str) or not 5<=len(text)<=240
            or any(v and 'fallback' in k.lower() for k,v in meta.items())):
        return result
    # An earlier repeated-subject edit sees the clause without its neighbours.
    # Apply the same whole-utterance exclusions used by the fluency pass.
    if value!=text and meta.get('structuredRepair')==3:
        import fluent19
        check=text
        # A sole final question mark is normal in a direct question.
        # Conditional, reported, repeated, and quoted questions still
        # receive all the exclusions below.
        if re.fullmatch(r'(?:请问|想问|我想问)(?:一下)?(?:你们你们|咱们咱们|我们我们)[一-鿿]{4,32}[？?]',text):
            check=text[:-1]
        if (fluent19.veto(check) or (context and
                (KEEP_READING.search(context[-384:]) or fluent19.PRESERVE.search(context[-384:])))):
            return text,dict(keepRecord=1,revisionDeferred=1)
    if keep_utterance(text,audit):
        return (text,dict(keepOriginalSpan=1,revisionDeferred=1)) if value!=text else result
    # A clause-local result may contain the middle of three attempts or
    # attach the replacement to the wrong role. Arbitrate on the untouched
    # input even if a previous pass already proposed a change.
    if 10<=len(text)<=124 and CANDIDATE.search(text):
        import repeatedslot19
        ending=ENDING.search(text)
        mark=ending[0] if ending else ''
        amended=(repeatedslot19.select(text[:-1] if ending else text)
                 if mark not in ('？','?') and not AGAIN.search(text) and not PROHIBIT.search(text) else None)
        if amended:
            body,category=amended
            if (not guard(text,context,terms,audit) or HIGH_RISK.search(text) or
                    any(meta.get(k)for k in (*HOLD_KEYS,'keepQuoted','keepAddress','unsafeInput')) or
                    not 4<=len(body)<len(text) or Counter(SHORTEN(body))-Counter(SHORTEN(text))
                    or broken(text,body) or re.search(r'，。|[，,]{2}|^(?:[，,。]|不对|是是)',body)):
                return (text,dict(keepArguments=1,revisionDeferred=1)) if value!=text else result
            return body+mark,dict(explicitRevision=1,sourceProjection=1,**{'scope_'+category:1})
        if repeatedslot19.multiple_roles(text):
            return (text,dict(keepArguments=1,revisionDeferred=1)) if value!=text else result
    if broken(text,value):
        result=text,dict(keepArguments=1,revisionDeferred=1)
    if (result[0]!=text or len(text)>124 or not CANDIDATE.search(text)
            or not guard(text,context,terms,audit) or any(meta.get(k)for k in HOLD_KEYS)
            or HIGH_RISK.search(text) or any(meta.get(k)for k in ('keepQuoted','keepAddress','unsafeInput'))):
        return result
    pick=assemble(text)
    if (not pick or not 4<=len(pick.body)<len(text)
            or Counter(SHORTEN(pick.body))-Counter(SHORTEN(text))
            or broken(text,pick.body) or re.search(r'，。|[，,]{2}|^(?:[，,。]|不对|是是)',pick.body)):
        return result
    return pick.body,dict(explicitRevision=1,sourceProjection=1,**{'scope_'+pick.group:1})


