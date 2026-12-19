"""Resolve a named correction after an intervening sentence in explicit preview.

Locate the named field, verify that only one earlier constituent can
bind it, then use the ordinary learned role gate. A later statement or
a change of topic is not a correction. Reuse the text around the value
verbatim, including sentence breaks. Never used in faithful dictation.
"""
import re
import across19 as across
import paragraph19 as scope
import projection19 as guard
import revise19 as rev

TYPES={'日期':('date','month'),'日子':('date','month'),'星期':('date',),
       '时间':('clock',),'时刻':('clock',),'几点':('clock',),
       '数量':('amount',),'份数':('amount',),'张数':('amount',),'件数':('amount',),
       '颜色':('colour',),'位置':('axis',),'方位':('axis',),'方向':('axis',),
       '尺码':('size',),'型号':('size',),'尺寸':('size',)}
ITEMS={'份数':'份','件数':'件','张数':'张'}
LABEL='(?:'+'|'.join(TYPES)+')'
SLIP=r'(?:说|讲|报|记|写|念|弄|读)(?:错了|错啦)'
PAST='(?:刚才|刚刚|前面|之前|前头)'
SUBJECT=r'(?:(?P<entity>[一-鿿]{2,9})的)?(?P<role>'+LABEL+r')'
BEGIN=r'^(?:(?:等一下|等会儿|等等|噢|哦|哎|啊|呃)[，, ]+)?'
SIGNALS=[
    re.compile(BEGIN+PAST+'?'+SUBJECT+'我'+PAST+'?'+SLIP+r'[，, ]+'),
    re.compile(BEGIN+'我'+PAST+'?把'+SUBJECT+SLIP+r'[，, ]+'),
    re.compile(BEGIN+'我'+PAST+'?'+SLIP+r'[，, ]+'+SUBJECT+r'[，, ]*')]
ATTR=re.compile(LABEL)
PREDICATE=re.compile(r'(?:的?(?:'+LABEL+r'))?(?:这次|这边|就|要|先|请|统一)?'
                     r'(?:计划|准备|需要|安排|预定|约|定|选|放|摆|贴|刷|涂|印|穿|带|拿|留|买|订|取|装|挂|做|用|是)?'
                     r'(?:在|成|为|到|用|要|买|拿|印|订)?')
UNCLEAR=re.compile(r'上一版|原计划|老方案|前一版|不|没|另(?:外|有)|无关|注意|小心|免得|仅供|备选|示意|'
                   r'可能|暂|别|或|[吗呢吧]|然后看|最[早晚]|按原|得问|随后再|考虑|例[题子]|两种|'
                   r'还需|还要|等通知|打算|计划中|原定|暂定|起码|每[人个张]|只能|只要|条件|猜|'
                   r'以.{0,6}为准|举个|大致|接近|其他|上面是|无效|应该|要是|除非|试着|负责[人说]|'
                   r'到时再|过去|以前|曾经|昨天|据说|好像|大概|也许|貌似|照原|沿用|约莫')
LEFTOVER=re.compile(r'说|讲(?!义|台|桌|堂)|读|念|记错|更正|改|换|保留|口误|示范|报道|答复|刚才|方才|确认|最终|'
                     r'资料上|日程上|为例|发言|留言|录音|上面|前面|刚刚|选项|两件|另外|作废|撤销|这两')
BLOCKS=(scope.UNSAFE,rev.RISK,rev.QUOTE,rev.KEEP,rev.SPEAKER,rev.WAIT,
        guard.BOUND,guard.REFUSED,guard.REPORTED,guard.ASK,guard.UNCERTAIN,guard.UNCLEAR,
        guard.BLAME,across.KEEP_FORM,across.ROLE_LABEL,across.RESET)


# A second speech act can invalidate an otherwise certain repair. It may
# refer to a position in the dialogue rather than repeating the old value.
# Inspect the complete request before either neural head can discard a turn.
ORDER=r'(?:最(?:早|先|初)|开头|起初|原(?:有|先|来|定)?|旧|第[一二两12]|头一?|前一?|后一?|上[一个]?|刚才)'
VERSION=r'(?:半句|[个套份]?(?:说法|方案|数字|安排|时间|版本|选择|选项|提法|答案|计划)|那[一份个版]|[遍次回句版种项稿个条])'
REFER=ORDER+r'(?:[那这]一?|的)?'+VERSION
WITHDRAW=re.compile(
    r'(?:采纳|采信|照着?|按照?|还是|依照|用|听|选|看|取|就要|以|回归|维持|沿用|回到|退回|保留|算|支持)'
    r'(?:之前|回去|照|按|用|取|上|回)?(?:'+REFER+r'(?=$|[，,。！？；\n ]|的|走|来|办|算|为准|就|吧)|原先的|最初的|初稿|原稿|头一个)|'
    r'(?:^|[，,。；\n])(?:还是|按|改回|照|沿用|保留|用|选)旧的|'
    r'(?:'+REFER+r'|原稿|初稿|后半段|前半段|头一个|旧的)(?:更|也|才|仍然|还|比较|先|为|算|是|有|生效|正确|靠谱|有效|不算|作废(?=[。；\n]|$)|[，, ]?对的)|'
    r'(?:首选|最终|最后|确定|决定|就|仍)(?:还|仍|继续)?(?:按|选|用|是)(?:原来的?|旧的|开头|之前的|最初的)|'
    r'(?:[这那]一?[句段条项]|前后[两二]句|刚.{0,4}(?:更正|改).{0,2})(?:先|暂时|也|有|又|都)?'
    r'(?:划[去掉]|划了|抹掉|作废|删掉|去掉|收回|撤[回销]|不算|有误|错了)|'
    r'反过来|正好相反|又反了|可能.{0,4}反了|当我没.{0,3}(?:改|说|讲|提)|前者|后者|二选一|'
    r'两(?:个|项|种|句|套)(?:都|都要|皆)|都(?:记录|算数|有效|记上|要保留)|另[一1]个|另[外一]件')
UNCERTAIN_ACT=re.compile(
    r'(?:待[核定审]|有待|待确认|尚未|纯属|假设|参考而已|仅供|试读|反例|角色扮演|引述|复述|演练|演示|模拟|'
    r'分角色|引号|按字面|逐句|发言全文|全文照|原封不动|试念|朗读|背诵|情景剧|独白)|'
    r'(?:接着|继续|再|先|照着)(?:念|抄|读)(?:这|那|一遍)|'
    r'(?:同事|朋友|同学|同桌|老师|班长|对方|她们?|他们?|同伴|客户|旁人|领导|老板)(?:的)?'
    r'(?:答复|回答|原句|发言|说辞|说法|意见|回复|要求|原文|观点)|'
    r'(?:可能|没准|也许|好像|恐怕|说不定|容我|还得|需要|要不|有待).{0,6}'
    r'(?:核(?:对|实)|确认|问|查|再想|再看|考虑|改动|会变|记混|弄错|记岔|不对|搞反|眼花)')


def disputed(text):
    if isinstance(text,str):
        return bool(WITHDRAW.search(text) or UNCERTAIN_ACT.search(text))
    return False


def mentions(segment,kinds):
    return any(pattern.search(segment) for label,pattern in across.FIELDS if label in kinds)


def entry(editor,text):
    if (not isinstance(text,str) or not 10<=len(text)<=600 or '我' not in text or
            not ATTR.search(text) or not re.search(SLIP,text)):
        return
    clauses=scope.PIECE.findall(text)
    if not 2<=len(clauses)<=12:
        return
    sites=[(i,m) for i,c in enumerate(clauses) for f in SIGNALS if (m:=f.match(c))]
    if not sites:
        return
    hold=text,dict(revisionDeferred=1,lateDeferred=1)
    if (len(sites)!=1 or ''.join(clauses)!=text or
            not re.fullmatch(r'[一-鿿0-9，,。！；;!\n ]+',text) or
            any(rule.search(text) for rule in BLOCKS) or across.invalid_time(text)):
        return hold
    index,signal=sites[0]
    role=signal['role']
    entity=signal['entity']
    types=TYPES[role]
    all_else=''.join(clauses[:index]+clauses[index+1:])
    answer=clauses[index][signal.end():].rstrip(scope.PAUSES)
    if (not index or not answer or len(answer)>15 or UNCLEAR.search(all_else) or
            LEFTOVER.search(all_else) or across.unsafe_tail(all_else) or
            any(p.search(all_else) for p in (rev.MARKER,rev.SLIP,across.LATER))):
        return hold
    if entity and (all_else.count(entity)!=1 or re.search('另|其他|这个|那个|上次|本来|原来|前面|之前|上面|第',entity)):
        return hold
    # Do not choose between two different targets by picking the most
    # recent compatible value, or by dropping the one with the wrong unit.
    sources=[i for i,chunk in enumerate(clauses[:index]) if mentions(chunk,types)
             and (not entity or entity in chunk)]
    if len(sources)!=1 or index-sources[0]>4:
        return hold
    at=sources[0]
    if not entity:
        others=''.join(c for i,c in enumerate(clauses) if i not in (at,index)
                       and not (i==index+1==len(clauses)-1 and role in ('日期','日子','星期')
                                and re.fullmatch(r'(?:明天|后天|今天|今晚|明早)[一-鿿]{2,9}[。！]?',c)
                                and independent(''.join(clauses[:i]),c)))
        if (ATTR.search(others) or mentions(others,types) or
                role in ('位置','方位','方向') and re.search(r'在|放|摆|搬|转|楼|门|边|侧|旁|对面|附近|大厅',others) or
                role in ('时间','日期','星期','日子') and mentions(others,('clock','date','month'))):
            return hold
    origin=clauses[at]
    terminator=origin[len(origin.rstrip(scope.PAUSES)):]
    if not terminator or not origin.endswith(('。','\n','；',';')):
        return hold
    # The nominal cue has been resolved. Run the same single-slot
    # validator with the literal answer and preserve the old line ending.
    changed=scope.resolve(editor,origin,'我说错了，'+answer+terminator)
    if not changed or changed.kind not in types:
        return hold
    if entity:
        left=changed.left
        if not left.startswith(entity) or not PREDICATE.fullmatch(left[len(entity):]):
            return hold
    if role in ITEMS and not changed.after.endswith(ITEMS[role]):
        return hold
    if role=='星期' and not re.fullmatch('(?:礼拜|周|星期)[一二三四五六日天]',changed.after):
        return hold
    if any(c in text for c in ('到时再说','大约','周围','还得确认')):
        return hold
    clauses[at]=changed.result
    # Erasing a complete last line must not leave an empty record.
    if (index+1==len(clauses) and clauses[index-1].endswith('\n')
            and not clauses[index].endswith('\n')):
        clauses[index-1]=clauses[index-1][:-1]
    del clauses[index]
    out=''.join(clauses)
    if (not guard.valid(text,out) or not out or '\n\n' in out or
            out.count(changed.before)!=text.count(changed.before)-1):
        return hold
    return out,dict(explicitRevision=1,roleCheck=1,linkedSentence=1,
                    adjacentRepair=int('\n' in text),namedField=1,skippedSentences=index-at-1)

# An approximated count is not a ceiling. Reversals apply to the entire
# preview. A numeric slip in a two-period statement must keep its unit,
# approximation and the independent value for the second period.
REVERT=re.compile(r'(?:还是|算了|照旧|照|改回|换回|再用|回到|以|按|听|就按|我要|我选|我用|保留)'
                  r'(?:用|选|要|按|照|回|之前说的)?(?:前(?:面|头)?(?:一个|一种|一句|一项|一版|一个数|那个|那次|那个数)|'
                  r'原(?:来|先)的|最(?:初|开始)(?:的)?|第一(?:次|个|种|版)说的)')
NUMBER=r'[零〇一二两三四五六七八九十百千万亿0-9]{1,12}'
UNIT=r'(?:人次|小时|分钟|公里|千米|公斤|千克|平方米|人|支|件|个|次|场|本|份|台|张|分|吨|箱|册|包|套|米|页|所|班|组)'
ESTIMATE=re.compile(NUMBER+r'[一-鿿]{0,5}?(?:左右|上下|大约|以内|以上|以下|以外|前后|出头|不到|多一点|来个)')
MARK=re.compile(r'(?:哦|噢|哎|啊|嗯|呃)?[，, ]*(?:不是|不对|我说错了|我口误了)[，, ]')
PERIODS=(('去年','今年'),('今年','明年'),('上月','本月'),('上个月','这个月'),('这个月','下个月'),
         ('上周','这周'),('上周','本周'),('本周','下周'),('上学期','这学期'),
         ('上半年','下半年'),('上个季度','这个季度'),('上季度','本季度'),('昨天','今天'))
HEADER=re.compile(r'([一-鿿]{2,5}?)的(?:一个)?[一-鿿]{2,8}[，, ](?:[呃嗯啊][，, ])?(?:大概|大约|就是|是)')
FIGURE=re.compile('在('+NUMBER+')('+UNIT+')(左右|上下)')
TAIL=re.compile(r'[。；，,](?:然后|而|那|到)?([一-鿿]{2,5}?)是(?:在)?('+NUMBER+')('+UNIT+')(?:左右|上下)?[嘛啊呢]?[。！]?')


# A complete earlier correction is not invalidated by the ASR joining
# the next utterance to the request. Reject a continuation with another
# value, a repeated topic, attribution, modality or a backward reference.
DEPENDENT=re.compile(
    r'[还仍才再只就但也或按该得若别让需会从仅想像又请等那这其未照要错猜估算疑核]|'
    r'以上|照旧|指的|生效|算数|有效|正确|靠谱|第一|第二|保持|同样|反之|固定|改动|'
    r'一共|最终|最后|初步|原来|原稿|顺序|之前|目前|大约|大概|不变|变了|数字|估[计算]|'
    r'左右|上下|大致|大多|都行|口误|表达|代表|别人|最高|最低|预算|方案|比较|超过|决定|例外|'
    r'当时|有误|当真|记得|指代|安排|内容|搞错|大意|听清|含义|结果|指令|对了|对的|办法|数据|'
    r'继续用|数量|多少|准确|为主|异常|依旧|之外|算了|目[前标]|以[前后]|真正|过期|冲突|重来|合计|多了|少了')


def independent(s,after):
    if not re.fullmatch(r'[一-鿿]{4,24}[。！]?',after):
        return False
    if (disputed(after) or re.search('[前后](?:半|一(?!起)|个|两|句|面|者)|'
            '有点悬|存疑|有问题|有偏差|恐怕|似乎|真[的假]|有效|成立|取消|作废|[偏略][高低多少]|变动|待查|撤销|再议|算数|'
            '都(?:对|行|是|可以|保留|算|有效|记|存|留|有|能|可|作|写|选|用)|两者|可选|记反|无效|颠倒|变卦|打住|例子|超了',after) or
            any(p.search(after) for p in (*BLOCKS,UNCLEAR,LEFTOVER,DEPENDENT,scope.UNRELATED,ATTR,
            rev.MARKER,rev.SLIP,across.LATER)) or across.unsafe_tail(after)):
        return False
    body=after.rstrip('。！')
    if re.search(r'[零〇一二三四五六七八九十百千万亿两半]',body.replace('一起','')):
        return False
    return not any(body[i:i+2] in s for i in range(len(body)-1))


def appended(s):
    """Only split after a complete and independent second time period."""
    if not s or len(s)>116:
        return
    for m in TAIL.finditer(s):
        if m[0].endswith('。') and m.end()<len(s):
            a,b=s[:m.end()],s[m.end():]
            if independent(a,b):
                return a,b


def periods(editor,s):
    """Require agreement between the base head and the speech adaptation."""
    import repairframe19 as frame
    if not isinstance(s,str):
        return
    hold=s,dict(revisionDeferred=1,keepRecord=1)
    if REVERT.search(s):
        return hold
    if not (MARK.search(s) and ESTIMATE.search(s)):
        return
    suffix=appended(s)
    if suffix:
        core,tail=suffix
        checked=periods(editor,core)
        if checked and checked[1].get('periodCheck'):
            return checked[0]+tail,dict(checked[1],independentTail=1)
        return hold
    if (not 15<=len(s)<=90 or any(p.search(s) for p in BLOCKS[1:]) or
            re.search('要是|如果|条件|或者|除非|只要|别人|比如|尽量|特意|我看|我想|至多|最多|至少|可能|猜|应该|等一等',s)
            or frame.PROTECTED.search(s) or 'spoken' not in getattr(getattr(editor,'heads',None),'text',{})):
        return hold
    base=frame.predict(editor,s)
    alt=frame.predict(editor,s,'spoken')
    if (not base or not alt or base.event or alt.event or
            (base.prior,base.old,base.link,base.new,base.rest)!=(alt.prior,alt.old,alt.link,alt.new,alt.rest)
            or min(base.prob,alt.prob)<.985 or min(base.strength,alt.strength)<-.15):
        return hold
    h=HEADER.fullmatch(base.prior)
    a=FIGURE.fullmatch(base.old.removesuffix('吧'))
    b=FIGURE.fullmatch(base.new)
    c=TAIL.fullmatch(base.rest)
    if (not h or not a or not b or not c or (h[1],c[1]) not in PERIODS
            or a[2]!=b[2] or a[3]!=b[3] or a[2]!=c[3] or len({a[1],b[1],c[2]})!=3
            or not MARK.fullmatch(base.link.lstrip('。；，, '))):
        return hold
    out=base.trim()
    if not guard.valid(s,out):
        return hold
    return out,dict(explicitRevision=1,learnedRepair=1,spontaneous=1,linkedSentence=1,
                    periodCheck=1,revisionConfidence=round(min(base.prob,alt.prob),5))


