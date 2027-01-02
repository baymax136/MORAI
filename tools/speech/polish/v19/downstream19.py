"""Proofs for downstream corrections with reasons and restated arguments.

Only used by the explicit revision preview. Both small edit planners must
find a retraction and a continuation. The proof also requires a second
literal mention of an argument or a checkable relation. The speaker's last
turn, later qualifiers and all surviving reasons are copied from the input.
"""
import re
from turnrules19 import (DIRECT,MULTIPLE,REPEAT,IMPLICIT,OUT,CUE,NEW,
                         USER,NEG,PRONOUN,ORDINAL,result,tight,avoid,FORBID)
import reported19
import respect19

PENDING=re.compile(r'？|\?|问|他说|她说|你说|说过|当时说|发言|另一个|两个人|另一位|另外|不同意|没有同意|同不同意|反对|'
                   r'原计划|最初|最早|本来是|原来是|原定|先前|还是算了|俩人|争论|对比|比较一下|练习|别改|不要删|'
                   r'改了又|刚才的|到底|好像|说不定|也许|要不然|不一定|不清楚|反正不|等消息|我再想|下次再说|不作数|'
                   r'假如|除非|只要|要是|万一|否则|如果|无论|不管|修改前|前面那|保留|两个都|备选|两种|说法|没错|选项|'
                   r'唯一|必须|禁止|批准|下单|签收|签字|立刻|马上执行|价钱|欠款|费用|证件|保险|钱|预算|款项|票数|'
                   r'警告|开锁|消防|中毒|治疗|过敏|安全|危险|孩子吃|宝宝吃|酒精|起飞|投票|授权|地址|姓名|登记|报名|证书')
DROP=re.compile(r'没有|不|没|先|别|其实|并且|再|已经|刚才|另外|却|还|另|原先|当时|不同|现在|彼此|谁|并非|从前|可能|曾经|同时|或者|备选|之后|上次|只|又|能|会|要|每|各|跟|和|与|他们|她们')
AGAINST=re.compile(r'再改|算了|算啦|还没|不对|不行|不成|不是|不算|还是|依旧|以前|[都也]是|要不|再想|说不准|暂定|这事再|还要看|原来|保持|改回|先不|没说|改了|考虑|不用|[吧呢吗]$')


def approved(plans,start,end,role,cover=.60):
    return all(tight(p,start,end,role,cover) for p in plans)


def plain(word):
    return bool(2<=len(word)<=9 and not any(t.search(word) for t in (DROP,NEG,PRONOUN,ORDINAL))
                and not re.search(r'[零一二三四五六七八九十百千万0-9哪几么]',word))


def defer(t,plans):
    """An item explicitly moved to a later session after a change of plan."""
    pattern=(r'(?P<time>(?:这|本|今)(?:次|一期|期|节|场|轮|回|天|堂课|一节课|一集|集|一场|周|个月))'
             r'(?P<focus>就|先)?(?P<act>讲|播|上|做|学|讨论|学习|分享|介绍|演示|练习|聊|谈|展示|看|听|唱|读|表演|放映|排练)'
             r'(?P<a>[一-鿿]{2,8})[。。，,](?:[哦啊呃嗯哎，,]|那个|这个){0,6}'
             r'(?P<note>(?:刚刚?|刚才|现在|临时|突然)?(?:收到|接到|得到|看了|看到|看到了|接到了|收到了)(?:新|新的|临时)?'
             r'(?:通知|消息|安排|要求|提醒|回复|回信|变更通知|调整通知))[,，。](?P<change>(?:那就|那|就|咱们|我们)?改(?:成|为)?(?P=act))(?P<b>[一-鿿]{2,9})[，,。]'
             r'(?P<remain>(?P=a)(?:就|再)?(?:放|挪|移|留|推迟|延|改|安排)(?:给|到|在)?(?:下(?:个|一|一堂|一节)?(?:周|次|期|集|节|回|天|月|轮|场|课)|明天|后天|以后|后面).*)')
    m=re.fullmatch(pattern,t)
    if not m or m['a']==m['b'] or any(not plain(w) for w in (m['a'],m['b'])) or AGAINST.search(m['remain']):return
    if not approved(plans,m.start('act'),m.end('a'),OUT):return
    if not approved(plans,m.start('b')-len(m['act']),m.end('b'),NEW):return
    if not approved(plans,m.end('a'),m.start('note'),CUE):return
    return m['note']+'，'+m['time']+t[m.start('change'):],'defer'


def reduced(t,plans):
    """The destination is stated three times and the other one canceled by name."""
    m=re.fullmatch(r'(?P<who>我|我们|咱们|咱|你|你们)先(?P<go>去|到|逛|走|跑|看)(?P<a>[一-鿿]{2,6})再(?P=go)'
                   r'(?P<b>[一-鿿]{2,6})[，,。][唔啊诶哦哎]?不(?:是|对)?[，,]先(?P=go)(?P=b)[，,]'
                   r'(?:算了|算啦|不对|不用了)[，,]?(?P<cancel>(?P=a)(?:今[天晚]|明天|这次|现在)?(?:先|就)?不(?P=go)(?:了|啦)?)'
                   r'[，,。](?P<stay>(?P=who)(?:就|只|就只)(?P=go)(?P=b))(?P<tail>[，。,！].*)?',t)
    if not m or m['a']==m['b'] or any(not plain(w) for w in (m['a'],m['b'])):return
    if AGAINST.search(m['tail']or''):return
    if not approved(plans,*m.span('a'),OUT) or not approved(plans,*m.span('b'),OUT):return
    if not approved(plans,m.end('stay')-len(m['b']),m.end('stay'),NEW):return
    return t[m.start('cancel'):],'cancel'


def portion(t,plans):
    """One initial item plus an extra request and an explicit grand total.

    Never infer a new number. The visible total must already be present and
    agree with the corrected number and the separate, attributed addition.
    """
    num='[一二两三四五六七八九]'
    m=re.fullmatch(r'(?P<pre>(?:请|麻烦|帮忙)?(?:给我|帮我|替我|给我们|咱们|咱|我们|我)?)(?P<act>拿|带|留|准备|找|借|买|印|装|搬|做|订|取)'
                   r'(?P<a>'+num+r')(?P<u>[件盒张套卷份个本支瓶袋包箱双块把条])(?P<obj>[一-鿿]{2,6})[，,][哎啊诶哦]?不对[，,]'
                   r'(?P<b>'+num+r')(?P=u)[，,。][哎诶哦啊]?(?P<why>'+USER+r'(?:也|还|再|又)(?:想要|需要|要)'
                   r'(?P<c>'+num+r')(?P=u))[，,。](?:那|最后|那就|这样|所以)?(?P<all>(?:一共|总共|合计|总计)(?P=act)(?P<d>'+num+r')(?P=u))'
                   r'(?P<tail>吧|啦|啊|了)?(?P<after>[，,。！].*)?',t)
    if not m or m['a']==m['b'] or m['d']==m['a'] or not plain(m['obj']):return
    if re.search(r'斤|克|钱|元|油|气|刀|火|电|燃|酒|票|卡|人|码|名额|个数|用量|订金|定金|证|食物|时间|送给|票据|报销|合同',m['obj']):return
    if m['why'][0]in '我你' or NEG.search(m['after']or'') or AGAINST.search(m['after']or''):return
    n=lambda k:'一二三四五六七八九'.index(m[k].replace('两','二'))+1
    if n('b')+n('c')!=n('d') or n('a')==n('b'):return
    if not approved(plans,m.start('act'),m.end('u'),OUT):return
    if not approved(plans,m.start('d')-1,m.end('all'),NEW):return
    if not approved(plans,m.end('obj'),m.start('b'),CUE):return
    return (m['pre']+m['act']+m['b']+m['u']+m['obj']+'，'+m['why']+'，'+t[m.start('all'):]),'addition'


def excluded(t,plans):
    """A rejected intermediate option recurs in a reason for a third choice."""
    m=re.fullmatch(r'(?:我(?:想)?|给我)?(?:拿|选|要|来|买)(?P<x>[一-鿿]{2,6})的[，,。](?:还是|算了|不对|换成|改成)[，,]?'
                   r'(?P<y>[一-鿿]{2,6})的(?:吧|啊)?[，。,][哎啊对了哦诶，,]{0,4}(?P<reason>'+USER+
                   r'(?:从来)?不(?:吃|爱吃|喜欢|穿|用|喝|要|爱喝)(?P=y)(?:的)?)[，,。](?P<ask>(?:最后|还是|那就|最终)'
                   r'(?:给我|帮我|麻烦|给我们|替我)?(?:打包|拿|换成|选|要|来|买|带|选个|点|装)(?:一[个件份杯套盒双支壶块瓶])?'
                   r'(?P<z>[一-鿿]{2,6})的)(?P<tail>[，,。！].*)?',t)
    if not m or AGAINST.search(m['tail']or''):return
    nouns=[m[k]for k in 'xyz']
    if len(set(nouns))<3 or not all(plain(w)for w in nouns):return
    if any(a in b for a in nouns for b in nouns if a!=b):return
    if not approved(plans,*m.span('x'),OUT) or not approved(plans,*m.span('z'),NEW):return
    if not approved(plans,m.end('x')+1,m.start('y'),CUE):return
    if re.search(r'或|以及|也要|都要|一份.+一份|其他|单独|分开|这份|那份',t):return
    return t[m.start('reason'):],'preference'

def qualification(t,plans):
    """A modifier is expressly disowned after the entire noun phrase.

    Keep the denial intact. In particular a prefix such as 不是 means
    exactly that; it cannot be interpreted as licence to reverse polarity.
    """
    pattern=(r'(?P<pre>(?:嗯|呃|啊|对|是的|然后|那个|这个|就是|其实|[，,]){0,7}(?:我们|咱们|咱|这个|那个|这次|我们这个|他们|他们那个))'
             r'(?P<modifier>[一-鿿]{2,5}(?:级|型|类|版|制|式|级别|业务))的(?P<det>这个|那个|这一项|那一个|这类|那类|这种|那种|这份|那份)'
             r'(?P<noun>[一-鿿]{3,12}?)(?:呐|呀|啊|吧|呢|嘛)?[，,。](?:哎|哦|啊)?(?P<denial>不是(?P=modifier)的)'
             r'(?P<tail>[，,。！].*)')
    m=re.fullmatch(pattern,t)
    if not m or re.search(r'[一二三四五六七八九十百零0-9]|认定|认证|职称|表格|清单|名单|证件|评定|合同|原件|曾经|以前|以前的|上次|原先',t):return
    if not plain(m['modifier']) or not plain(m['noun'].rstrip('呐呀啊吧呢嘛')):return
    if AGAINST.search(re.sub(r'还是(?=(?:呃|嗯)?(?:很|挺|比较|蛮|相当|非常))','',m['tail'][1:])) or re.search('而是|却|相反|另|其中|同样|也都|也有|各自|反而|或者|并且|有的',t):return
    if not approved(plans,*m.span('noun'),OUT,.54) or not approved(plans,m.start('denial')+2,m.end('denial')-1,NEW,.75):return
    if not approved(plans,m.start('denial'),m.start('denial')+2,CUE):return
    # Remove only the first, contradicted attributive. Its explicit denial
    # and the entire head noun are outside the removed interval.
    return m['pre']+t[m.start('det'):],'retractedModifier'


def example(t,plans):
    """An abandoned tentative example, restarted with the topic twice."""
    m=re.fullmatch(r'(?P<prefix>(?:[嗯呃啊，,]|对|然后|那么|就是){0,5}(?:比如说|譬如说|比方说|像是说))'
                   r'(?P<discard>[一-鿿]{2,5})(?P<cancel>[，,][嗯啊呃哎哦][，,]不是[，,](?:就是|应该是|我是说))'
                   r'(?P<start>(?:我们|咱们|他们|大家|咱)(?:是|就是|这个|那个|这边是))[，,]'
                   r'(?P<rest>(?:毕竟|既然|因为|毕竟我们|毕竟这)(?:是|有)(?P<topic>[一-鿿]{2,6})(?:嘛|啊|呀|呢)[，,]'
                   r'(?P=topic)[一-鿿]{4,20}[，,][一-鿿]{3,16}(?:之类的|什么的|等等|这些东西)[。！]?)',t)
    if not m or not plain(m['discard']) or not (plain(m['topic']) or re.fullmatch('[一-鿿]{1,4}会',m['topic']) and not DROP.search(m['topic'][:-1])):return
    if m['discard'] in m['rest'] or NEG.search(m['rest']) or AGAINST.search(m['rest']):return
    if any(s in t for s in ('列举','以往','开头','讲的','说的','之前','那个时候')):return
    if not approved(plans,*m.span('discard'),OUT,.9) or not approved(plans,*m.span('cancel'),CUE,.9):return
    if not approved(plans,m.start('start'),m.start('start')+1,NEW):return
    return m['prefix']+'，'+m['rest'],'exampleRestart'



DIGITS=r'[一二三四五六七八九十百千萬零万亿〇两0-9]'
MANY=re.compile('('+DIGITS+r'{1,7})(?:[.点]'+DIGITS+r'{1,6})?(公斤|分钟|小时|个月|公里|毫升|千克|毫克|厘米|公分|张|支|卷|盒|套|包|件|只|份|箱|袋|瓶|杯|双|组|条|页|次|人|本|桌|批|天|间|个|把|位|名|米|碗|块|元|分|排|桶|场|轮|台|节|罐|袋|辆|枚|盆|枝)')
TOTAL=re.compile('总计|总共|合计|一共|加起来|总数|合起来|统共|加一块儿?|共计')
EXTRA=re.compile(r'也要|还要|另[有外]|再给|还得|加上|再加|多拿|还有|再拿|另外|再算|加起来|分给|每[位个份]|人均|多[用加给]|额外|另加|[也又还再](?:想要|需要|带|买|拿|领|要|来|算|准备|留|得|吃|订|搬|喝|用|加|有|分|给)')
HELD=re.compile(r'字幕|待选|(?:所有|全部|每个|人人|每人|全组|全员).{0,5}(?:同意|批准|答应|点头|认可|决定|确认)|'
                r'只是.{0,4}(?:想法|说法|设想|选项|假设|打算)|我还没.{0,3}(?:决定|想好|定好)|'
                r'不(?:是|要|用)让.{0,3}(?:整理|编辑|修改|改动)|先别(?:处理|执行|照做|当真|安排)|'
                r'等.{1,13}(?:再说|同意|批准|确认|通过|核算|商量)|不作数|待会再定|没有确定|'
                r'(?:原话|原句|原来的|每个字|过程|两种说法|每一步).{0,6}(?:照录|照念|照抄|留下|保留|记下|记录|记住|写上|写明|都要|原样)')
RETRACTION=re.compile(r'(?P<attribute>[一-鿿]{2,7})的(?:这|那)[个些一项类份种本批件]{1,3}[一-鿿]{2,16}[，,。](?:哦|啊)?不是(?P=attribute)的')


def number(v):
    if v.isascii() and v.isdigit():return int(v)
    if v=='两':return 2
    if len(v)==1 and v in '一二三四五六七八九十':return '一二三四五六七八九十'.index(v)+1
    return None


def conflict(t):
    """Stop before *any* earlier planner gets a chance to collapse a sum.

    No attempt to parse ranges, accounting units, conversions or implicit
    participants. Ambiguous additions leave all stated counts intact.
    """
    last=list(TOTAL.finditer(t))
    if not last:return False
    p=last[-1].start()
    values=list(MANY.finditer(t))
    before=[m for m in values if m.end()<=p]
    after=[m for m in values if m.start()>=p]
    if not after or len(before)<2:return False
    total=after[0]
    involved=[m for m in before if m[2]==total[2]]
    if len(involved)<2 or not EXTRA.search(t[before[0].end():p]):return False
    if len(before)!=len(involved) or len(involved)not in (2,3) or len(last)!=1:return True
    sub,extra=involved[-2:]
    if not EXTRA.search(t[sub.end():extra.start()]):return True
    if len(involved)==3 and not re.search('不对|[，,][诶哎啊哦]?[不改][，,成]|口误|说错|更正|不[是对]|换成|改成',t[involved[0].end():sub.start()]):return True
    if re.search(r'多|少|到|共[有需]|至|每|平均|另算|不算|不足|减|除开|扣|不要|可能|大约|大概|差不多|左右|不够',t[sub.start():total.end()]):return True
    if any(m[0]!=m[1]+m[2]for m in (*involved,total)):return True
    x,y,z=[number(v[1])for v in (sub,extra,total)]
    return None in (x,y,z) or x+y!=z


def hold(t):
    if not isinstance(t,str)or not 7<=len(t)<=5000:return
    import restated19,groundedit19
    if groundedit19.held(t):return t,dict(keepRecord=1,revisionDeferred=1,magnitudeConflict=1)
    if restated19.uncertain(t):return t,dict(keepRecord=1,revisionDeferred=1,uncertainThought=1)
    if HELD.search(t):return t,dict(keepRecord=1,revisionDeferred=1,retainedContext=1)
    if conflict(t):return t,dict(keepRecord=1,revisionDeferred=1,conflictingCount=1)


def review(editor,t,initial):
    """Retraction of an attribute must not replace its own head noun."""
    import turnrules19,dialogrule19,restated19
    import groundedit19,estimate19
    if v:=estimate19.match(editor,t,initial,PENDING):return v
    if v:=groundedit19.consider(editor,t,initial,PENDING):return v
    if v:=restated19.consider(editor,t,initial,PENDING):return v
    if not isinstance(t,str)or not 7<=len(t)<=94 or not RETRACTION.search(t):return
    kept=t,dict(keepRecord=1,revisionDeferred=1,negativeModifier=1)
    if (avoid(t,initial)or PENDING.search(t)or 'turn' not in editor.heads.text
        or 'dialog' not in editor.heads.text):return kept
    plans=turnrules19.predict(editor,t),dialogrule19.predict(editor,t)
    if not all(p.mode==DIRECT and p.score>=.9 and p.minimum>=.63 for p in plans):return kept
    result0=qualification(t,plans)
    if result0:
        y,tag=result0
        return result(y,plans[0],tag,dualPlan=1,dialogPlan=1)
    return kept


def verify(t,initial,a,b):
    if (initial[0]!=t or avoid(t,initial) or PENDING.search(t)or respect19.EXACT.search(t)
        or FORBID.search(t)or reported19.retain(t)):return
    plans=(a,b)
    if not all(p.mode in (DIRECT,MULTIPLE,REPEAT,IMPLICIT)and p.score>.81 and p.minimum>.38 for p in plans):return
    if len(t)<12 or len(t)>94 or '\n' in t:return
    for proof in (defer,reduced,portion,excluded,example):
        proposal=proof(t,plans)
        if not proposal:continue
        y,tag=proposal
        if not y or y==t or len(y)<7 or len(y)<.30*len(t):continue
        if any(w in y and w not in t for w in ('，，','。！','，。','，！','，,','是是','的的','的。的','把，','。吧','我我','就就','要要')):continue
        if re.search('[，。,][，。,]|^[，,。]',y):continue
        return result(y,min(plans,key=lambda p:p.score),tag,dualPlan=1,dialogPlan=1)

