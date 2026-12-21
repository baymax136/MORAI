"""Resolve the scope of a correction using two predicted span sequences.

Every proposed result has an ordered pair of evidence spans. Per-field
operators have to account for extra subjects and for continuation words.
In particular no adjacent correction is applied in isolation.
"""
from dataclasses import dataclass
import math
import re
from closingcheck19 import OWNER,DATE,MEASURE
from boundaries19 import DECISION, SEPARATE

FIX = r'(?:[哦噢啊呃诶哎唉嗯]{0,2}(?:(?:我)?(?:又|刚刚|刚才)?(?:说|记|搞|弄|报|看|讲|打|算)错了?|不对|不是|等等|等一下|说错话了|纠正一下|更正一下))'
SWAP = r'(?:[哎啊哦噢]?我?(?:又|刚才|刚刚)?(?:弄|说|记|搞|讲|写|报|看)反了?)'
ACTION = r'(?:安排|预订|负责|准备|拿|送|上|放|带|要|订|点|换|选|买|喝|吃|用|坐|定|开|发|做|洗|查|装|取|拍|讲|学|看|读|交|收|送到|去|选用|住|订了)'
TIME = r'(?:凌晨|清早|早上|早晨|上午|中午|午后|下午|傍晚|晚上|白天|夜里|夜间|半夜)'
HOUR = r'(?:(?:明天|后天|今天|明早|明晚|今晚|今早)?'+TIME+r'?[一二两三四五六七八九十\d]{1,3}点(?:半|[一二三四五六七八九十\d]{1,3}分?|一刻|三刻|钟)?)'
CHECK = r'(?:(?:我)?(?:刚|刚才|刚刚)?(?:又|重新|才)?(?:看|看过|看到|查|查过|查到|核对|核实|确认|对|读|翻|收到|翻过|检查)(?:过|了|清楚|清楚了|一下|了一下)?(?:日程表?|日历|邮件|短信|记录|票|通知|时间表|屏幕|消息|安排|行程|表格|订单|清单|群里|群消息|备忘录|手机|行程单|课表|时间)?)'
CUE = r'(?:确定|确认|实际|最后|确实|应该|结果|正确的|原来|最终|准确|准确地说|准确说)?是'
SHORT = r'[一-鿿]{1,10}'
WHO = r'(?:我|你|他|她|我[们俩]|你们|他们|她们|大家|咱们|您|[老小阿][一-鿿]|[一-鿿]{1,3}(?:师傅|老师|同学|经理|同事|师兄|姐|哥|组|班|队|部|科|家)|爸爸|妈妈|弟弟|妹妹|哥哥|姐姐|爷爷|奶奶)'
LIGHT = r'(?:先|就|再|请|帮我|麻烦[你您]?|让[我你]|记得|快)?'
MISMATCH = re.compile(r'可能是|不一定|并非|只是|大概|估计|还没|不准|差不多|原来|过后|分别|所有|过去|两者|上次|当时|整段|每|总计|共计|[不没别和或而与再都也均各]')


@dataclass(frozen=True)
class Change:
    tag: str
    old: tuple
    new: tuple
    out: str
    modes: tuple = (1,)
    score: float = .91
    edge: float = .46
    fraction: float = .52
    cue: bool = True


def evidence(choice, plans):
    if not plans or len(plans)!=2 or any(p is None for p in plans):
        return False
    a,b=choice.old
    c,d=choice.new
    if not 0<=a<b<c<d:
        return False
    for p in plans:
        if (not math.isfinite(p.score) or not math.isfinite(p.minimum) or
                p.mode not in choice.modes or p.score<choice.score or p.minimum<choice.edge):
            return False
        for i,j,role in ((a,b,1),(c,d,3)):
            n=sum(max(0,min(right,j)-max(left,i)) for k,left,right in p.groups if k==role)
            if n<choice.fraction*(j-i):
                return False
        if choice.cue and not any(k==2 and u<c and v>b for k,u,v in p.groups):
            return False
        if any(k==4 and a<r and l<c for k,l,r in p.groups) and choice.tag!='changedAgain':
            return False
    return max(p.score for p in plans)>=.93


def slots(t):
    """Select a replacement that binds exactly one fact across all clauses."""
    body=t.rstrip('。！!')
    end=t[len(body):]
    if len(end)>1 or body.count('。')>1 or re.search(r'[？?、；;]|^.{62}',body):
        return
    v=re.split('[，,。]',body)
    if not 3<=len(v)<=6 or not all(v) or not all(s.isalpha() or s.isalnum() for s in v):
        return
    offset=[0]
    for s in v:
        offset.append(offset[-1]+len(s)+1)
    def point(n,word):
        start=offset[n]+v[n].index(word)
        return start,start+len(word)
    def edit(tag,i,x,j,y,out,*args):
        return Change(tag,point(i,x),point(j,y),out+end,*args)
    def ok(*words):
        return len(set(words))==len(words) and not any(MISMATCH.search(s) for s in words)
    # A transposition is an involution. All four endpoints must be present;
    # no inference of who owns an unmentioned half is allowed.
    if len(v)==5 and re.fullmatch(SWAP,v[2]) and not DECISION.search(body.replace(v[2],'更正')):
        f,g,_,u,z=v
        m=re.fullmatch('('+WHO+')(负责|来|负责去|负责来)('+SHORT+')',f)
        n=re.fullmatch('('+WHO+')(负责|来|负责去|负责来)('+SHORT+')',g)
        if m and n and m[2]==n[2] and ok(m[1],n[1],m[3],n[3]):
            for (actor1,act1),(actor2,act2) in (((m[1],n[3]),(n[1],m[3])),((n[1],m[3]),(m[1],n[3]))):
                if u in (actor1+act1,actor1+m[2]+act1) and z in (actor2+act2,actor2+m[2]+act2):
                    if (u==actor1+act1)==(z==actor2+act2):
                        yield edit('reassign',1,g,3,u,actor1+m[2]+act1+'，'+actor2+m[2]+act2)
        pattern='(?:把|将)?([一-鿿]{1,7}?)的?(给|交给|留给|送给|分给|归|由|分到|放到|放在|送到)([一-鿿]{1,7})'
        m,n=(re.fullmatch(pattern,k) for k in (f,g))
        if m and n and m[2]==n[2] and ok(m[1],n[1],m[3],n[3]):
            pairs=[re.fullmatch(pattern,k) for k in (u,z)]
            if all(p and p[2]==m[2] for p in pairs) and {(p[1],p[3]) for p in pairs}=={(m[1],n[3]),(n[1],m[3])}:
                yield edit('transpose',1,g,3,u,u+'，'+z)
        return
    if len(v)==3 and re.fullmatch(FIX,v[1]):
        a,_,b=v
        # The same predicate is explicitly copied in the final statement.
        flip=re.fullmatch('('+WHO+')(帮|帮着|给|替|带|教|带着|陪|陪着|请|找|接|送|等|向)('+WHO+')('+SHORT+')',a)
        if flip and ok(flip[1],flip[3]) and not MISMATCH.search(flip[4]) and b==flip[3]+flip[2]+flip[1]+flip[4]:
            yield edit('reverse',0,a,2,b,b,(1,),.97,.78,.9)
        m=re.fullmatch('([这那](?:一|两|几)?[份件个项次本张套类批段场])((由|给|让)([一-鿿]{2,7}?)(来(?:做|处理|负责|安排|准备|整理|跟进|接手|完成)|负责|处理|接手|承办|制作|来办))',a)
        if m and (n:=re.fullmatch('(?:改|换)?('+m[3]+'([一-鿿]{2,7})'+m[5]+')',b)) and ok(m[4],n[2]):
            yield edit('keepOwner',0,m[2],2,n[1],m[1]+n[1])
        m=DATE.search(a);n=DATE.match(b)
        if m and n and len(DATE.findall(body))==2 and m[0]!=n[0] and a[m.end():]==b[n.end():] and a.endswith(('吧','呢','呀','啦','了','啊')):
            if not MISMATCH.search(a) and not re.search(r'个|一天|半|明天|今天|后天|有空|行吗|的话|改成|已经|刚才|两个',a):
                if not m.start() or re.fullmatch(WHO+'(?:就|在|定在|约在|安排在|去|可以)?',a[:m.start()]):
                    yield edit('sameEnding',0,a[m.start():],2,b,a[:m.start()]+b)
        # Contrast before/after the same event, with the subject left intact.
        m=re.fullmatch('('+WHO+'(?:是|在|要在|打算在|安排在|想在))([一-鿿]{2,6}?)(之前|以前|之后|以后|前|后)',a)
        if m and b.startswith(m[2]) and v[1] not in ('等等','等一下'):
            n=re.fullmatch(m[2]+'(?:开始|结束|完成|完|办完|开完|举行|进行)?(之前|以前|之后|以后|前|后)(?:就|才|再|去|开始|要)[一-鿿]{2,14}',b)
            if n and m[3][-1]!=n[1][-1] and not MISMATCH.search(m[2]) and not re.search('不能|不行|没|不是|的话|还是',b):
                yield edit('timing',0,m[2],2,m[2],m[1]+b)
    # A checked value overrides even a previous self-repair. All implied
    # modifiers are literal source fragments; drop no day or zone prefix.
    if len(v)==5 and re.fullmatch(FIX,v[1]) and re.fullmatch(CHECK,v[3]):
        lead=DATE.match(v[0])
        m=re.fullmatch(CUE+'('+DATE.pattern+')',v[4])
        if lead and m and DATE.fullmatch(v[2]) and len(DATE.findall(body))==3:
            dates=(lead[0],v[2],m[1])
            event=v[0][lead.end():]
            if (ok(*dates) and len({s[:-1] for s in dates})==1 and re.fullmatch('[一-鿿]{2,7}',event)
                    and not MISMATCH.search(event) and not MEASURE.search(event) and not re.search('前|后|起|到|结束|至|是|在|开头|为准|截止',event)):
                yield edit('lastChecked',0,lead[0],4,m[1],m[1]+event,(1,),.88,.49,.95)
    if len(v)==3 and re.fullmatch(CHECK,v[1]):
        n=re.fullmatch(CUE+'('+HOUR+')',v[2])
        m=re.fullmatch('((?:'+WHO+')?(?:预约|约|预订|订|定|记|安排|通知|写|报|说|查|选|要|想|打算)(?:的)?(?:时间|日期)?(?:是|在|到|定在))('+HOUR+')',v[0])
        if m and n and ok(m[2],n[1]):
            if re.findall('今天|明天|后天|明早|明晚|今晚|今早',m[2])==re.findall('今天|明天|后天|明早|明晚|今晚|今早',n[1]):
                if not re.search(TIME,m[2]) or re.search(TIME,n[1]):
                    yield edit('checkedTime',0,m[2],2,n[1],m[1]+n[1])
    if len(v)==4 and re.fullmatch(FIX,v[2]):
        m,n=[re.fullmatch('('+OWNER.pattern+')('+ACTION+')('+SHORT+')',s) for s in v[:2]]
        if m and n and m[1]!=n[1] and m[2]==n[2] and not MISMATCH.search(m[3]):
            for i,item in enumerate((m,n)):
                z=re.fullmatch(item[1]+'(?:改|换)('+item[2]+'('+SHORT+'))',v[3])
                if z and ok(item[3],z[2]) and len(OWNER.findall(body))==3:
                    kept=v[:2]
                    kept[i]=item[1]+z[1]
                    yield edit('indexed',i,item[2]+item[3],3,z[1],'，'.join(kept))
    if len(v)==5 and re.fullmatch(FIX,v[2]):
        m,n=[re.fullmatch('('+TIME+')('+ACTION+')([一-鿿]{2,7})',s) for s in v[:2]]
        if m and n and m[1]!=n[1] and ok(m[3],n[3]) and m[2]==n[2]:
            for i,(item,other) in enumerate(((m,n),(n,m))):
                z=re.fullmatch(item[3]+'(?:改到|改在|改为|改成|换到)('+TIME+')了?',v[3])
                if z and z[1]!=item[1] and re.fullmatch(other[3]+'(?:的)?(?:时间|安排)?(?:不变|照旧)',v[4]):
                    kept=v[:2]
                    kept[i]=z[1]+item[2]+item[3]
                    yield edit('reschedule',i,item[1],3,z[1],'，'.join(kept))

def final_pass(t):
    """A complete last predicate after two aborted versions."""
    body=t.rstrip('。！!')
    if len(body)<len(t)-1 or re.search(r'[。？！!、；;?]|[，,]{2}|^.{62}',body):
        return
    tail=t[len(body):]
    parts=re.split('[，,]',body)
    if not all(parts):
        return
    first,last=parts[0],parts[-1]
    left=len(body)-len(last)
    def direct(tag,old,new,out,score=.91,modes=(1,),minimum=.46):
        a=first.index(old)
        b=left+last.index(new)
        return Change(tag,(a,a+len(old)),(b,b+len(new)),out+tail,modes,score,minimum)
    if len(parts)==5 and re.fullmatch(FIX,parts[3]):
        cue,mid=parts[1:3]
        m=re.fullmatch('(?:先|请先|请|麻烦)?((打开|翻到|读到|看|找到|选|点击|放到|从)(第)([一二三四五六七八九十\d]{1,3})([页行章节条列段册项题组格次栏部分]))',first)
        if m and re.fullmatch(FIX,cue):
            key=m[3]+'[一二三四五六七八九十\\d]{1,3}'+m[5]
            n=re.fullmatch('('+m[2]+'('+key+'))([一-鿿]{0,12})',last)
            if n and re.fullmatch(key,mid) and len({mid,n[2],m[1][len(m[2]):]})==3:
                if not re.search('第|[和都同也再并仍没不别才还另到去从]|原来|前面|后面|[两三四五六七八九十\d]个',n[3]):
                    yield direct('ordinal',m[1],n[1],first[:first.index(m[1])].removesuffix('先')+last,.75)
        if cue in ('呃','嗯','啊','哦') and not MISMATCH.search(mid):
            m=re.fullmatch('('+OWNER.pattern+'(?:'+ACTION+'))([一-鿿]{2,6})',first)
            if (m and last.startswith(m[1]) and 2<=len(mid)<=6 and 2<=len(last)-len(m[1])<=6
                    and not MISMATCH.search(m[2]+last[len(m[1]):]) and len(OWNER.findall(body))==2
                    and len({m[2],mid,last[len(m[1]):]})==3 and not any(MEASURE.search(s) for s in (m[2],mid,last[len(m[1]):]))):
                yield direct('lastItem',first,last,last)
    if len(parts)==4 and parts[1] in ('呃','嗯','啊','哦') and parts[2].startswith(('换','改')):
        m=re.fullmatch('('+WHO+')('+ACTION+')([一-鿿]{1,6})',first)
        if m and re.fullmatch('(?:换|改)(?:成|为)?[一-鿿]{1,6}',parts[2]):
            n=re.fullmatch('(?:我)?(?:想了想|想了一下|想想|考虑了一下|想过之后|考虑以后|看了下|看了一下|最后|最终|最后决定)(还是'+m[2]+'([一-鿿]{1,6}))',last)
            if (n and not MISMATCH.search(m[3]+n[2]+parts[2]) and not MEASURE.search(body)
                    and not re.search('第|先|一[起样]|[我你他她]|别|[不没]|除了|为了',m[3]+n[2]+parts[2])):
                yield direct('changedAgain',m[2]+m[3],n[1][2:],m[1]+last.removeprefix('我'),.56,(1,2),.55)
    if len(parts)==4 and re.fullmatch('(?:数量|人数|日期|时间|天数)?(?:我|也|我也)?(?:记|说|弄|写|搞|看|报|讲)错了?',parts[2]):
        num=r'[一二三四五六七八九十两百零\d]{1,5}'
        m=re.fullmatch('((?:'+WHO+')?(?:要|买|预订|订|定|准备|留|需要|安排|拿))('+num+')([张个份桌人杯位本件座])('+DATE.pattern+')(的?)',first)
        if m:
            n=re.fullmatch('(?:改为|换成|改成|换为)('+num+m[3]+')',parts[1])
            p=re.fullmatch(CUE+'('+DATE.pattern+')'+m[5],last)
            if n and p and parts[2].startswith(('日期','时间')) and p[1][:-1]==m[4][:-1] and p[1]!=m[4] and m[2]+m[3]!=n[1]:
                yield direct('twoFields',m[4],p[1],m[1]+n[1]+p[1]+m[5],.76,(1,2),.56)


def restart(t):
    """A constituent breaks off in a syntactically incomplete state.

    Do not infer that two quantities in a list, or two complete nouns, are
    revisions. The old boundary is required in both neural tag sequences.
    """
    def remove(m,tag,modes=(4,),score=.91,edge=.46,cue=True):
        start=m.start('old')
        end=m.start('new')
        return Change(tag,m.span('old'),m.span('new'),t[:start]+t[end:],modes,score,edge,.66,cue)
    for m in re.finditer(r'(?P<old>(?P<stem>[一-鿿]{1,4}(?:一点|一些|几个|个|些|一个|一种|一本|份|一份|两件|那种|这种|这个|那个))(?:比较|很|稍微|特别|非常|相当|挺|有点|更|更为|大概|差不多|相对))'
                         r'[，,]?(?:不是|不对|说错了)[，,](?:就是|我是说)?(?P<new>(?P=stem))[一-鿿]{2,}',t):
        if not MISMATCH.search(m['stem']) and not re.search('(?:进行|不是|不能|没有|不[该算是能])',m[0][m.end('new')-m.start():]):
            yield remove(m,'unfinishedModifier',(1,),.96,.52)
    for m in re.finditer('(?P<old>'+TIME+')是(?P<new>'+TIME+'是)[一-鿿]{2,}',t):
        a,b=m['old'],m['new'][:-1]
        if (m.start()==0 or t[m.start()-1] in '，,。？！?！') and a!=b and re.search('早|午|夜|晚|晨',a) and b in ('白天','夜间','晚上','早上','上午','下午'):
            if not re.search('是[指说]|有|都|两|就是|意思|不知道|还是|不是|问|正好|决定|[？?]',t[m.start():]):
                yield remove(m,'timeCopula',(4,),.93,.44,False)
    for m in re.finditer(r'(?:^|[，,。]|[我你他她]们|咱们|大家|就是(?:[我你他她]们|咱们|大家)?|原定在|本来在|定在|对于|打算在)(?P<old>[一-鿿]{2,5}的时)[，,](?:呃[，,])?(?P<new>[一-鿿]{2,5}的时候)',t):
        if (m['old'][:-2]!=m['new'][:-3] and not MISMATCH.search(m['old']+m['new'])
                and not re.search('时[间钟刻]|时的|的时[，,]时|到|从|给|叫|喊|写|要求|请|向|问|规定',m[0])):
            yield Change('unfinishedTime',m.span('old'),m.span('new'),t[:m.start('old')]+t[m.start('new'):],(4,),.98,.88,1.)
    for m in re.finditer(r'(?P<old>(?P<stem>放在|摆在|位于|坐在|站在|在|设在|放到|摆到|安排在)(?:靠|临|紧挨着|挨着|离|接近|贴着|对着|面向)[一-鿿]{1,2})[，,]呃[，,](?:是)?(?P<new>(?P=stem)(?:靠|临|紧挨着|挨着|离|接近|贴着|对着|面向)[一-鿿]{1,2})的[一-鿿]{2,}',t):
        if (m['new']!=m['old'] and not MISMATCH.search(m['new']+m['old']) and
                (t[m.end('old'):m.start('new')].endswith('是')==(m.start()>0 and t[m.start()-1]=='是'))):
            yield remove(m,'attachment',(4,),.96,.61)
    for m in re.finditer(r'(?P<old>(?P<n>[一二三四五六七八九十两百零\d]{1,5}))[，,](?:更?准确地?说|精确地?说|准确数字|确切地?说)是(?P<new>[一二三四五六七八九十两百零\d]{1,5})(?:个|人|位|份|名|张|家|把|件|本|条|支|台|桌)',t):
        start=re.search('(?:约有|差不多有|大约有|大概有|差不多是|大概是|大约是|约为|大约为|大约|大概|差不多)$',t[:m.start()])
        if start and not re.search(r'有|是|为',start[0][:-1]) and not re.search('不确定|可能|左右|也许|还是|或者|大概',t[m.end():]):
            verb=start[0][-1] if start[0][-1] in '有是为' else ''
            yield Change('exactCount',m.span('old'),m.span('new'),t[:start.start()]+verb+t[m.start('new'):],(4,),.97,.8)
    for m in re.finditer(r'(?P<old>(?P<verb>(?:马上|很快|即将|准备|已经|现在|当时|接下来)?(?:就|要|会|已经)?(?:开始|进入|推出|完成|到了|转到|接到|开展|进行|涉及|实现|交给|安排|准备|启用))(?:这个|那个|这些|那些))[，,]呃[，,](?:不对|不是)(?:这个|那个|这些|那些)?(?P<new>[一-鿿]{2,8}?)(?:已经|还没有|快要|刚刚|刚才|马上就|刚结束)',t):
        # A fresh predicate after the retraction must resume the unfinished
        # phrase later in the same sentence with its object supplied.
        resume=t[m.end():].split('。')[0]
        if not re.search('[，,]'+m['verb']+'(?:就是|这个|那个)?[一-鿿]{2,}',resume):
            continue
        if not re.search(r'的[时话]|[不没有否问么吗]|原本|谁|哪',m['new']):
            yield remove(m,'resumed', (1,),.91,.47)



