"""Resolve a first-person correction across adjacent lines in explicit preview.

Line breaks can be ASR cuts or speaker changes. A new line is never a
license to drop the previous one. Require an explicit retraction, a unique
replaceable value, a second check of its role and an intact sentence tail.
"""
from collections import Counter
import re
from audio18 import clean
from scope19 import DAY,CLOCK,PERIOD
from spoken19 import NUM,UNIT,STATUS,QUOTED,MISTAKE
from clauses19 import MODIFIERS
from layered19 import consistent
from restate19 import pair

PAUSE=r'[，。；,;！! ]'
OPEN=re.compile(r'^(?:[哦啊嗯呃哎噢]{1,2}[，, ]?)?我(?:又|刚才|刚刚)?(?:把顺序)?'
                r'(?:(?:说|讲|记|写|念|弄|看|算|报|读|数|搞)(?:反|错|颠倒|混|岔)了?|口误了?|嘴瓢了?|'
                r'改主意了|更正一下|纠正一下)'+PAUSE+r'+')
CONFLICT=re.compile(r'上次|原文|免改|原封|刻意|假设|有可能|以为|并非|当时|示例|举例|教材|台词|不要整理|照着|'
                    r'我也|其实|没错|反问|问题|答案|猜|好像|好比|好比说|不对劲|两人|另一个|另有|没定|错了吗|'
                    r'不确定|别记|你说|您说|你问|问我|回答|讲话|保留|他说|她说|对方|俩|大概|或许|大约|'
                    r'最少|至少|至多|最多|大约|原本|上限|下限|不能|除非|原来|各自|分别|可能|说话人|主持人|'
                    r'发言人|采访|复述|轮到|听到|人家|[甲乙丙丁][，,]|(?<!其)[你他她您][的们]?|两种')
FORBID=re.compile(r'不|没|无|还要|是否|先别|至少|至多|只限|还得|暂定|撤销|取消|并且|各|之前|以前|原来|'
                  r'之前|但是|只要|要求|过了|被|却|只能|听说|提醒|指令|设置|服用|收件|请问|能否|记得|提到')
LATER=re.compile(r'改成|换成|更正|等一下|等等|说反|说错|不对|不行|或者|还是说|错了|不一定|两个|都要|先别|得问|记录下来')
# Once the speaker withdraws a proposed replacement, changes the referent
# or asks to keep the spoken record, no earlier pair is safe to collapse.
# A trailing negation about a *named different item* still belongs to the
# next clause ("椅子别动"). Do not treat its noun as a repair of the value.
KEEP_FORM=re.compile(r'(?:别|不要|不许|不用|无需|不能|不必)(?:再|替我|帮我|给我|自动|擅自|随便)?(?:整理|润色|改写|改动|概括|省略|修饰|'
                     r'调整|归纳|重写|加工|纠正|删|改我|省掉|去掉|合并|缩写)|原封不动|照原样|保留.{0,6}(?:语气|停顿|改口|说法)')
RESET=re.compile(r'各.{0,4}各(?:的|自)|(?:前|上|这|那|原来)面?.{0,6}(?:无关|没关系|没关联|不相干|两回事)|各算|'
                 r'另外一个|另一个|其他(?:的|人|东西|事情)|(?:指|说|讲|提|算|问|答)的?是(?:别的|其他|另一|另外)|无关|'
                 r'别的(?:事|东西|地方|人|情况|意思)|前后.{0,6}(?:分开|两件|不同|分别)|两个版本')
UNSETTLED=re.compile(r'(?:[，。！,;；! ]|^)(?:(?:呃|哦|哎|欸|啊|诶|唉|嗯|等等|等会)[，, ]*)*'
                     r'(?:(?:这|那)(?:个|种|次|样|句|话)?(?:也|又|就|还|先|都)?(?:不对|不行|错了|算了|算错|有误)|'
                     r'不不|不对|不行|不是|不算|不成|不要|不用|不选|不一定|不买|不去|不妥|还是不|又错|错了|算了|'
                     r'甭|别(?!把(?!这|那|它|前|原|上|刚|我|第|更正|改|两|旧|新|时间|方向|地点|数量|字|话|内容|数字|日期|名字|位置)'
                     r'[一-鿿]{2,6}(?:挡|遮|摔|弄|碰|撞|压|挤|打碎|忘|落下|烧|蹭|淋|划|踩)[一-鿿]{0,3}(?:[，。！,;；! ]|$))|'
                     r'先别|没说|作废|收回|撤回|再想|待定|难说|都不|都没|都错|都用|都要|'
                     r'不(?:[，,。！!]|$)|不太对|未定|改天再|我又|我还没|没确定|没确认|再等等|开玩笑|打比方)')
CUT=re.compile(PAUSE)
POINT=r'(?:(?:'+DAY+r')(?:'+PERIOD+r')?)'
MONTH=r'(?:[一二三四五六七八九十\d]{1,2}月[一二三四五六七八九十廿三\d]{1,3}[号日])'
PAIR=r'(?:[上下前后左右东西南北][边侧方门厅端排座区翼面]|[左右][脚手眼耳肩腿]|[东西南北][楼口岸])'
ROUTE=re.compile(r'(?P<verb>沿着|顺着|走|绕过|经过|途经|到|沿)(?P<road>[一-鿿]{1,5}(?:路|街|巷))')
PATTERNS=[('month',MONTH),('date',POINT),('clock',CLOCK),('amount',NUM+UNIT),('axis',PAIR),
          ('colour',MODIFIERS[-1]+r'的?'),('size',MODIFIERS[1])]
FIELDS=[(k,re.compile(p)) for k,p in PATTERNS]
LEAD=re.compile(r'^(?:(?:应该|其实|就)?是|一共|换成|改成|改为|定在|应该为|要|用|选|订|拿|买|去)')



ROLE_LABEL=re.compile(r'(?:^|\n)\s*(?:甲|乙|丙|丁|主持人|采访者|发言人[一二三四五六七八九十\d]?|[A-Za-z])(?:说)?[，,:：]')
# Both attributes have to be repeated by name. Never infer the second
# change from an unlabelled final quantity, even for a simple swap.
BUNDLE=re.compile(r'(?P<a>[一-鿿]{1,10}?(?:拿|取|选|订|买|借|用|要|放))'
                  r'(?P<x>'+NUM+UNIT+r')(?P<first>[一-鿿]{1,4})'
                  r'(?P<b>[，,](?:再|然后|接着|另外|还要)?(?:拿|取|选|订|买|借|用|要|放))'
                  r'(?P<y>'+NUM+UNIT+r')(?P<last>[一-鿿]{1,4})')
DIRECTION=re.compile(r'(?P<head>[一-鿿]{1,16}?)从(?P<x>'+NUM+r')(?P<unit>圈|趟|次|组|题|页|公里|小时|分钟|场|米)'
                     r'(?P<verb>减到|加到|增加到|减少到|降低到|提高到)(?P<y>'+NUM+r')(?P=unit)')
OPPOSITE={'减到':'加到','加到':'减到','增加到':'减少到','减少到':'增加到','降低到':'提高到','提高到':'降低到'}


def interchange(editor,prior,content):
    if not (m:=BUNDLE.fullmatch(prior)):
        return
    a,x,one,b,y,two=m.groups()
    if x==y or one in two or two in one or x[-1]!=y[-1] or x in a or y in a:
        return
    z=re.fullmatch(re.escape(one+y)+r'[，,]'+re.escape(two+x)+r'([。！!]?)',content)
    if not z or not common(editor,a,(x+one,y+one)) or not common(editor,b[1:],(y+two,x+two)):
        return
    return a+y+one+b+x+two+z[1]

def slots(old,new):
    """Enumerate exact replacements of a single value without moving other words."""
    for kind,rule in FIELDS:
        if not rule.fullmatch(new):
            continue
        values=list(rule.finditer(old))
        if kind=='date' and len(values)==2:
            # A source date embedded in the event name must stay intact.
            a,b=values
            if (old[a.end():].startswith('的') and b.end()==len(old) and
                    re.search(r'(推到|调到|挪到|延到|移到|定到|顺延到)$',old[a.end():b.start()])):
                values=[b]
        if len(values)!=1:
            continue
        m=values[0]
        left,initial,tail=old[:m.start()],m[0],old[m.end():]
        replacement=new
        if not left or initial==new or new in left+tail:
            continue
        if kind=='amount':
            if re.sub('^'+NUM,'',initial)!=re.sub('^'+NUM,'',new):
                continue
            if (left[-1:] in '另各几近多约第每零百千万亿半' or
                    re.search(NUM+UNIT,old[:m.start()]+old[m.end():])):
                continue
        elif kind=='axis':
            if initial[-1]!=new[-1] or not any(set((initial[0],new[0]))<=set(z)
                                    for z in ('前后','左右','东西南北','上下')):
                continue
        elif kind=='clock':
            period=re.match(PERIOD,initial)
            if period and not re.match(PERIOD,new):
                replacement=period[0]+new
        elif kind=='date':
            period=re.search(PERIOD+'$',initial)
            if period and not re.search(PERIOD+'$',new):
                replacement=new+period[0]
            if re.search('(?:上|下|这|本)周',initial) and re.fullmatch('周.',new):
                continue
        elif kind=='colour':
            if not initial.endswith('的') and new.endswith('的'):
                replacement=new[:-1]
            if initial.endswith('的') and not new.endswith('的'):
                replacement=new+'的'
        if replacement!=initial:
            yield kind,left,initial,replacement,tail
    if re.fullmatch('[一-鿿]{1,5}[路街巷]',new):
        roads=list(ROUTE.finditer(old))
        if len(roads)==1 and roads[0]['road']!=new and new not in old:
            z=roads[0]
            yield 'route',old[:z.start('road')],z['road'],new,old[z.end():]


def common(editor,prefix,items):
    original,answer=items
    return bool(consistent(editor,prefix,original,answer) or pair(editor,prefix,original,answer))


def value(editor,old,answer,spoken):
    potential={}
    for kind,left,before,after,right in slots(old,answer):
        if not common(editor,left,(before,after)):
            continue
        out=left+after+right
        if kind=='axis' and len(before)==2 and after[0] in left+right:
            continue
        if after in left+right or before in after or after==before:
            continue
        potential[out]=kind
    if len(potential)==1:
        return next(iter(potential.items()))
    if potential:
        return
    # A restatement can itself repeat an action and the rest of the frame.
    if answer.startswith('在') and answer.count('在')==old.count('在')==1:
        prefix,rest=old.split('在')
        option=answer[1:]
        for k in range(2,min(len(option),len(rest))):
            if option[k:]!=rest[k:] or len(option[k:])<2:
                continue
            if re.fullmatch(PAIR,rest[:k]) and re.fullmatch(PAIR,option[:k]) and rest[k-1]==option[k-1]:
                if common(editor,prefix+'在',(rest[:k],option[:k])):
                    return prefix+answer,'axis'
    if '反' in spoken and (z:=DIRECTION.fullmatch(old)):
        head,x,unit,verb,y=z.groups()
        if x!=y and answer=='从'+y+unit+OPPOSITE[verb]+x+unit:
            if common(editor,head,(old[len(head):],answer)):
                return head+answer,'order'
    if '反' in spoken and (m:=re.fullmatch(r'(.{0,5}先)(去|拿|取|看|走|做|放|到)([一-鿿]{1,5})再\2([一-鿿]{1,5})',old)):
        head,verb,one,two=m.groups()
        if one!=two and answer in ('先'+two+'再'+one,'先'+verb+two+'再'+verb+one):
            if common(editor,head+verb,(one,two)):
                return head+verb+two+'再'+verb+one,'order'


def combined(editor,a,b,run,cross):
    import revise19 as rev
    if (not (marker:=OPEN.match(b)) or not 4<=len(a)<=56 or len(a)+len(b)>94 or
            not re.fullmatch(r'[一-鿿0-9。！；，,;! ]+',a+b)):
        return
    joined=a+b if a[-1] in '，,。！；;! ' else a+'。'+b
    if any(p.search(joined) for p in (STATUS,CONFLICT,QUOTED,MISTAKE,rev.RISK)) or rev.protected(joined):
        return
    origin=a.rstrip('，,。；;!！ ')
    prior=origin[max(origin.rfind('。'),origin.rfind('！'),origin.rfind('；'))+1:]
    opening=origin[:-len(prior)] if prior else ''
    if (not prior or FORBID.search(prior) or rev.MARKER.search(re.sub(r'(?<=[一-鿿])(?:换成|改成|改到)', '',prior)) or
            rev.SLIP.search(prior) or not 3<=len(prior)<=42):
        return
    content=b[marker.end():]
    cut=CUT.search(content)
    segment=content[:cut.start()] if cut else content
    tail=content[len(segment):]
    if (not segment or len(segment)>20 or LATER.search(tail) or
            unsafe_tail(tail)):
        return
    lead=LEAD.match(segment)
    corrected=segment[lead.end():] if lead else segment
    if not corrected or FORBID.search(corrected):
        return
    candidates=value(editor,prior,corrected,marker[0])
    swap=interchange(editor,prior,content) if cross else None
    if swap:
        out=opening+swap
    elif candidates:
        line,role=candidates
        if lead and lead[0] in ('去','拿','选','订','用','买','要') and lead[0] not in prior:
            return
        if not cross and role not in ('order','route','axis'):
            return
        out=opening+line+tail
        if tail and tail[0] in '，,' and (check:=re.fullmatch(r'[，,]还是('+NUM+UNIT+r')([。！!]?)',tail)):
            if check[1] in line:
                out=opening+line+check[2]
    elif cross:
        # A repeated verb or quantity anchors a changed noun. Require the
        # learned preview to agree with both possible boundary marks.
        if (not (v:=re.fullmatch(r'(.{1,18})([一两三四五六七八九十\d]+[枝束支份杯个件把套双]|去)([一-鿿]{2,6})',prior))
                or len(corrected)>9 or any(p.search(corrected) for p in (rev.NEG,rev.CONDITION))):
            return
        start,common_word,noun=v.groups()
        if common_word=='去':
            if not lead or lead[0]!='去' or noun[-1]!=corrected[-1]:
                return
            target=corrected
        else:
            if not corrected.startswith(common_word):
                return
            target=corrected[len(common_word):]
        if not re.fullmatch('[一-鿿]{2,6}',target) or target==noun:
            return
        out=opening+start+common_word+target+tail
        if any(clean(run(editor,origin+mark+b)[0])!=clean(out) for mark in '。，'):
            return
        role='noun'
    else:
        return
    if (not clean(out) or Counter(clean(out))-Counter(clean(joined)) or
            not rev.disciplined(joined,out) or rev.spoken19.reject(joined,out) or
            not rev.cadence19.intact(joined,out) or not rev.scope19.allows(joined,out) or
            not rev.adjudicate.maintain(joined,out) or not rev.clauses.maintain(joined,out)):
        return
    return out,dict(explicitRevision=1,roleCheck=1,adjacentRepair=int(cross),alignedValue=1)


# Decline to collapse a correction around an impossible time or day. This
# validates only the written form; it never normalizes the speaker's numbers.
DAYS=re.compile(r'([一二两三四五六七八九十零〇\d]{1,3})月([一二两三四五六七八九十廿零〇\d]{1,3})[日号]')
HOURS=re.compile(r'([一二两三四五六七八九十零〇\d]{1,3})点([一二两三四五六七八九十零〇\d]{1,3})?')
DIGITS=str.maketrans('零〇一二两三四五六七八九','001223456789')


def number(s):
    s=s.replace('廿','二十').translate(DIGITS)
    if s.isdecimal():
        return int(s)
    if re.fullmatch(r'[1-9]?十[0-9]?',s):
        tens,ones=s.split('十')
        return 10*int(tens or '1')+int(ones or '0')
    return -1


def invalid_time(text):
    for m in DAYS.finditer(text):
        month,day=map(number,m.groups())
        if not (1<=month<=12 and 1<=day<=(31,29,31,30,31,30,31,31,30,31,30,31)[month-1]):
            return True
    for m in HOURS.finditer(text):
        if not (0<=number(m[1])<=23 and 0<=number(m[2] or '0')<=59):
            return True
    return False


def unsafe_tail(tail):
    return (UNSETTLED.search(tail) or RESET.search(tail)
            or re.search(r'也可能|也许|备选|改天再|再核对|等.{0,6}(?:回复|回信)|有待确认|[?？]',tail))


def hard_break(editor,text,run):
    # ASR may render the same pause as a period instead of a line break.
    # Never let the generic editing pass remove a spatial or time qualifier
    # after a role-specific value, or join marked changes of speaker.
    stops=[]
    for mark in re.finditer(r'[。！；;!]',text):
        rest=text[mark.end():]
        cue=OPEN.match(rest)
        if cue:
            stops.append((mark,rest,cue))
    if not stops:
        return
    if ROLE_LABEL.search(text) or RESET.search(text):
        return text,dict(revisionDeferred=1)
    mark,rest,cue=stops[0]
    continuation=rest[cue.end():]
    stop=CUT.search(continuation)
    if unsafe_tail(continuation[stop.start():] if stop else continuation):
        return text,dict(revisionDeferred=1)
    prior=text[:mark.end()]
    if len(stops)>1:
        # Two independent retractions are ambiguous. In particular do not
        # remove a qualifier on a value that has reverted to the first one.
        last=stops[-1][1][stops[-1][2].end():].strip('，。！,; ')
        if last and last in prior:
            return text,dict(revisionDeferred=1)
        return
    if len(stops)==1 and len(text)<=94 and not prior[:-1].count('。'):
        result=combined(editor,prior,rest,run,True)
        if result:
            return result[0],dict(result[1],adjacentRepair=0,linkedSentence=1)


def apply(editor,text,run):
    if not isinstance(text,str):
        raise TypeError('Expected a text draft')
    if KEEP_FORM.search(text) or ROLE_LABEL.search(text) or invalid_time(text):
        return text,dict(revisionDeferred=1)
    if '\n' not in text:
        if '我' in text and (linked:=hard_break(editor,text,run)):
            return linked
        # Protect direction and route slots even when no line break is present.
        if '我' in text and re.search(r'(?:手|脚|眼|路|街|巷|先.{1,8}再).{0,15}[，。；,;]我',text):
            for z in CUT.finditer(text):
                b=text[z.end():]
                if not OPEN.match(b):
                    continue
                resolved=combined(editor,text[:z.end()],b,run,False)
                if resolved:
                    return resolved
        return run(editor,text)
    lines=text.split('\n')
    # Do not interpret a quoted example, labelled dialogue or an unsettled
    # second repair as a collection of independent dictation requests.
    import revise19 as rev
    whole=text.replace('\n','。')
    if RESET.search(whole) or ROLE_LABEL.search(text) or any(p.search(whole) for p in (QUOTED,STATUS,rev.QUOTE,rev.WAIT,rev.SPEAKER,rev.RISK)):
        return text,dict(revisionDeferred=1)
    starts=[i for i in range(1,len(lines)) if OPEN.match(lines[i])]
    if starts:
        if len(starts)==1 and len(lines)<=8:
            i=starts[0]
            adjacent=lines[i-1:i+1]
            other='。'.join(lines[:i-1]+lines[i+1:])
            # Neighbouring narration may stay untouched. Further corrections,
            # metalinguistic instructions or unlabelled dialogue veto the join.
            if (not all(v.strip() for v in lines) or
                    other and (any(p.search(other) for p in (rev.SLIP,rev.MARKER,CONFLICT,LATER)) or
                               re.search('说|叫|提议|两句|句子|新闻|演示|以下|引号|另一|示范|发言|台词|原话',other))):
                return text,dict(revisionDeferred=1)
            proposal=combined(editor,*adjacent,run,True)
            if proposal:
                return '\n'.join([*lines[:i-1],proposal[0],*lines[i+1:]]),proposal[1]
        return text,dict(revisionDeferred=1)
    stats=Counter()
    edited=[]
    for line in lines:
        value,trace=run(editor,line)
        stats.update({k:int(v) for k,v in trace.items() if isinstance(v,(int,bool))})
        edited.append(value)
    return '\n'.join(edited),dict(stats)

