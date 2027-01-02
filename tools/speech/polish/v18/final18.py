"""Explicit-only final choice. Ambiguous later corrections invalidate intermediate edits."""
from collections import Counter
import re
from polish18 import Editor
import revision18 as first
from judge18 import scores

UNSETTLED=re.compile(r'也不行|都不合适|都不行|都不要|也别|还是.{1,7}(?:方便|合适|好些|更好)|'
                     r'[，,。](?:等一等|等等|等下|等会|算了|不行|重来|确定(?:选|用|要|定|买|留)|(?:我)?(?:最终|最后)(?:还|想|要|定|决定|选|用|改|换|再))')
BLOCK=re.compile(r'当时|转述|如实|照录|都写|都记|这个词|意思是吗|好像|备选|还没|没想|商量|可以吗|再问|问问|两次都|'
                 r'你觉得|要不|还是得看|没说|另一|另一个|并非|先确认|听到|听见|对话|建议|原来|原先|上次|以前|打算|'
                 r'合同|钱|价格|价钱|出价|金额|税率|剂量|一共|总共|药|付款|卡号|订单|真名|编号|密码|证件|电话|'
                 r'原稿|有意|故意|或者|暂时|对比|相比|分别|保留|提示|播报|模仿|有人说|别动原|照念|写的是|说的是|'
                 r'不许|不准|禁止|作废|取消|别碰|下一句|两句|例子|不可以|撤销|紧急|发送|删除|转发|收款|发短信|发消息')
EXTRA=(r'(?:我)?(?:刚才?|刚刚|又)?(?:说|讲|记|念|报|写|看)(?:早|晚|快|慢|少|多)了(?:[一二两三四五六七八九十\d]+[天日个月小时分钟年个]+)?'
       r'|(?:我)?刚?(?:又|重新)?(?:数|看|算|查|想|核对)了(?:下|一下|一遍)|'
       r'我?刚才?嘴快了|用词不准|我?看的是旧(?:表|版|的)|(?:我)?说错一个字|我?再说一次|(?:我)?口误')
SIGNAL=re.compile(rf'[，,。；;](?:(?:{first.FILL}|{first.WEAK.pattern}|我看一眼)[，,、\s]{{0,2}}){{0,4}}'
                  rf'(?P<cue>{EXTRA}|{first.SLIP}|对不起|不好意思|抱歉)[，,、\s]{{1,3}}')
NUM=r'[零〇一二三四五六七八九十百千万两半\d]+'
DAY=rf'(?:{first.DAY}|{NUM}月{NUM}[号日]?)'
UNIT=rf'{NUM}(?:公分|公斤|公里|分钟|小时|厘米|毫米|毫升|个|本|盒|碗|箱|卷|件|张|团|把|个|页|双|包|趟|碟|勺|份|支|根|袋|罐|箱|瓶|杯|壶|辆|台|段|盆|本|米|层|圈|天|条|套|本|页|份|片|斤|排|门|床|把|桶|朵|包|幅|场|站|位|座|捆|只|节|副)(?:半)?'
MEASURE=re.compile(rf'(?P<date>{DAY})|(?P<clock>{first.grammar.CLOCK})|(?P<temp>零[上下]{NUM}度)|(?P<count>{UNIT})')
FRAME=re.compile(r'寄给|交给|递给|送给|通知|交到|定在|放在|约在|调成|换成|设为|改为|去往|搬到|移到|寄到|送到|订到|放到|借到|'
                 r'当作|叫做|选用|帮我|带上|拿到|住在|写上|用|晾|找|打|给|拿|买|坐|做|要|吃|穿|放|喝|开|去|选|叫|是|订|带|往|走|写|停|到|加')
PERSON=re.compile('我们|你们|他们|她们|我|他|她|你|您|咱')
LIMIT=re.compile('才|再|等|不能|也|没有|都|不|没|别|还|一定|得|后|先|从|再|必须|如果|假如|要是|万一|才行|可以|或者|同时|用来|保留|给我|一起|之前|以后|但是|只要')
DIRECTION=re.compile(r'右转|左转|向右|向左|朝北|朝南|往东|往西|往南|往北|向上|向下|左边|右边|上面|下面|楼上|楼下|上铺|下铺|左手|右手')
STYLE=re.compile(r'^(?:我记得|我印象中|我刚才记得)')
SWITCH=re.compile(r'^(?:是|得是|应该是|其实是|改为|更正为|改成|应该改成|应该|应该为|那就|就选|最后选|换成)')


def anchored(x,y,tag):
    """Yield a complete edit and the new span. Only copy a value said by the speaker."""
    swap=re.fullmatch(r'([一-鿿]{2,6})(?:换成|改成|改为|替换为)([一-鿿]{2,6})',y)
    if swap and x.count(swap[1])==1 and swap[2] not in x and not LIMIT.search(swap[1]+swap[2]):
        at=x.index(swap[1])
        return x[:at]+swap[2]+x[at+len(swap[1]):],at,len(swap[2])
    if any(w in tag for w in ('反','倒','顺序')):
        if DIRECTION.fullmatch(y) and len(list(DIRECTION.finditer(x)))==1:
            match=DIRECTION.search(x)
            if match[0][0]==y[0] or match[0][-1]==y[-1]:
                return x[:match.start()]+y+x[match.end():],match.start(),len(y)
        # Reversal with identical character counts cannot introduce a new subject.
        if len(y)>=4 and Counter(x[:len(y)])==Counter(y) and x[:len(y)]!=y and not LIMIT.search(y):
            return y+x[len(y):],0,len(y)
    m=MEASURE.fullmatch(y)
    if m:
        options=[p for p in MEASURE.finditer(x) if p.lastgroup==m.lastgroup]
        if len(options)!=1:
            return
        a=options[0]
        if m.lastgroup=='count' and re.sub(NUM,'',a[0])!=re.sub(NUM,'',y):
            return
        if m.lastgroup=='date' and ('月' in a[0])!=('月' in y):
            return
        if m.lastgroup=='clock' and re.match(first.grammar.PERIOD,a[0]) and not re.match(first.grammar.PERIOD,y):
            return
        if (a[0].startswith(('上','下','本','这')) and y.startswith(('周','星期','礼拜'))) or a[0]==y:
            return
        if a.start()>0 and x[a.start()-1] in '第负少多超约近减' and not x[:a.start()].endswith('预约'):
            return
        if a.end()<len(x) and x[a.end()] in '点半到至多几左右零一二三四五六七八九十':
            return
        return x[:a.start()]+y+x[a.end():],a.start(),len(y)
    # Accept an explicit re-statement with the same predicate at the same scope.
    if y.startswith('人家叫') and '叫' in x:
        y=y[2:]
    if not 2<=len(y)<=14 or LIMIT.search(y) or first.NUMBER.search(y):
        return
    if '反' in tag or '错' in tag or '混' in tag or '岔' in tag:
        for n in range(min(6,len(x)-1,len(y)-1),0,-1):
            if x.endswith(y[-n:]) and len(y)-n>=2 and y[:2] in ('明早','今晚','明晚','昨晚','今天','明天','后天'):
                a=re.search(r'(?:明早|今晚|明晚|昨晚|今天|明天|后天)'+re.escape(y[-n:])+'$',x)
                if a and len(y)==n+2:
                    return x[:a.start()]+y,a.start(),len(y)
    p=FRAME.match(y)
    if not p or len(y)==p.end() or x.count(p[0])!=1:
        return
    i=x.index(p[0])
    tail=x[i+p.end():]
    replacement=y[p.end():]
    if not tail or len(tail)>7 or abs(len(tail)-len(replacement))>3 or LIMIT.search(tail) or first.NUMBER.search(tail):
        return
    if PERSON.findall(tail)!=PERSON.findall(replacement) or re.search('负责|安排|帮忙|报名|接我|签收|拿下来|拿过来|代领|之前|上班|以后|回去|着|了',tail):
        return
    if p[0] in ('是','给','用','拿','要','叫') and len(tail)>4:
        return
    if i and x[i-1] in '不别没无再':
        return
    return x[:i]+y,i+p.end(),len(replacement)


def finish(editor,text):
    hits=list(SIGNAL.finditer(text))
    if len(hits)!=1 or BLOCK.search(text) or UNSETTLED.search(text):
        return
    m=hits[0]
    before,after=text[:m.start()],text[m.end():]
    x=first.BREAK.split(before)[-1]
    spoken=first.BREAK.split(after)[0]
    if not x or not spoken or len(x)>54 or len(spoken)>24 or first.BAD_NEXT.search(spoken):
        return
    if re.search(r'(?:(?:如果|假如|万一|除非|要是).{0,12})$',x) and not re.search(r'就|的话',x):
        return
    y=first.TRAIL.sub('',SWITCH.sub('',spoken))
    post=first.PART.search(y)
    suffix=post[0] if post else ''
    y=y.removesuffix(suffix)
    if not y or first.NEG.search(y) or re.search(r'[_0-9a-zA-Z]',x+y):
        return
    result=anchored(x,y,m['cue'])
    if not result:
        return
    z,start,size=result
    if z==x or first.NEG.findall(x)!=first.NEG.findall(z) or first.REPETITION.search(z) and not first.REPETITION.search(x):
        return
    if m['cue'] in ('不','不是','不对','不好意思','抱歉','对不起') and re.search('对比|不算|以为|也好|也对|别人|没有|有点|一会|另一|不如|怎么办|不一定',after):
        return
    if not 0<=start<start+size<=len(z):
        return
    # Calibrated neural judge rejects improbable splices of free-form text.
    if not MEASURE.fullmatch(y) and not DIRECTION.fullmatch(y) and not re.search('换成|改成|改为|替换为',y):
        v=scores(editor.semantic,[(z,start,start+size),(text,*m.span('cue'))])
        if v[0,1]<-6 and v[1,2]<0:
            return
    if '记' in m['cue']:
        z=STYLE.sub('',z)
    return before[:-len(x)]+z+suffix+after[len(spoken):]


def last_choice(text):
    """Collapse a series only when all discarded values are the same kind."""
    if BLOCK.search(text) or re.search('还是说|也要|另|一起|再加|保留|两|都要|都行',text):
        return
    parts=first.BREAK.split(text)
    for i in range(1,len(parts)-2):
        if not re.fullmatch(r'(?:啊|哦|诶|哎|嗯|呃)?(?:不|不对|不是|错了|说错了)',parts[i]):
            continue
        before=parts[i-1]
        middle=SWITCH.sub('',parts[i+1])
        pos=i+2
        reject=bool(re.fullmatch(r'(?:也|还)?(?:不行|不对|错了|不合适)',parts[pos]))
        if reject:
            pos+=1
        if pos>=len(parts) or not parts[pos]:
            return
        last=re.fullmatch(r'(?:啊|哦|诶|哎|嗯|呃)?(?:我)?(?P<final>最后|最终|确定|还是|就定)?(?:决定|还是)?(?:选|要|定|拿|用|换成|改成)?(?P<value>[一-鿿]{2,9}?)(?:就定这天|就定这个|吧|就行)?',parts[pos])
        if not last or not (reject or last['final']):
            return
        new=last['value']
        if re.search('或者|也行|可能|想|如果|还是|再改|也不|等|改成|算了|先别|然后|就要',','.join(parts[pos+1:])):
            return
        result=None
        if MEASURE.fullmatch(middle) and MEASURE.fullmatch(new) and anchored(before,middle,'改口'):
            result=anchored(before,new,'改口')
        elif last['final'] and re.fullmatch(r'[一-鿿]{1,3}的',middle) and re.fullmatch(r'[一-鿿]{1,3}的',new):
            m=re.fullmatch(r'(.*(?:选|要|拿|买|用|点|订|挑))([一-鿿]{1,3}的)',before)
            if m and not LIMIT.search(m[2]+middle+new):
                result=(m[1]+new,)
        if not result:
            return
        a=sum(map(len,parts[:i-1]))+i-1
        b=sum(map(len,parts[:pos+1]))+pos
        return text[:a]+result[0]+text[b:]


def revise(editor,text):
    out,trace=first.revise(editor,text)
    if not 5<=len(text)<=256 or first.REPORTED.search(text):
        return out,trace
    if first.HARD.search(text):
        # Separate, already terminated fields may be kept verbatim while a
        # final unrelated sentence is resolved by the established parser.
        piece=re.fullmatch(r'(.{2,190}[。！])([^。！]{5,56}[。！]?)',text)
        if (piece and not first.HARD.search(piece[2]) and not re.search(
                r'原文|照抄|逐字|原话|保留|引号|[“”"‘’「」]|举例|别改|不要改|转述|台词|他说|她说|听说|你说|记录|例句|不确定|假如|如果',piece[1])):
            changed=first.release17.resolve(piece[2])
            if (changed!=piece[2] and not UNSETTLED.search(changed) and
                    not re.search(r'[0-9a-zA-Z]|[一二三四五六七八九十]月|别|不要|不许|没|取消|必须',piece[2])):
                return piece[1]+changed,dict(explicitRevision=1)
        return out,trace
    chain=last_choice(text)
    if chain and not (first.MARK.search(chain) or UNSETTLED.search(chain)):
        return chain,dict(explicitRevision=1,lastChoice=1)
    if out!=text and not (UNSETTLED.search(out) or
            re.search(r'(?:更正|纠正|我说错了|我搞错了|口误|不是)(?:一下)?[，,][一-鿿]{2,6}(?:换成|替换为)',text) or
            re.search(r'拿(?:下来|过来|上来|回去)[，,]',text) and '拿错' in text):
        return out,trace
    z=finish(editor,text)
    if z and z!=text and not (UNSETTLED.search(z) or first.MARK.search(z) or first.release17.LATE.search(z)):
        return z,dict(explicitRevision=1,anchoredRevision=1)
    return text,dict(revisionDeferred=1)


