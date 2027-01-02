"""Opt-in, extractive clean-up of a single abandoned constituent.

None of these paths run on faithful output. The output contains only
speaker-supplied material. Ambiguous restarts and parallel alternatives
are kept. An application may still veto after checking the recording.
"""
import re
from phonetic13 import clean
import turnrules19 as tr
from turnspan19 import OUT, NEW, REASON, MULTIPLE, DIRECT, REPEAT, IMPLICIT

NEVER = re.compile(
    r'原样|记录|保留|经过|假如|如果|要是|除非|否则|最后决定再|可能还|另一个|争论|两种|一起用|同时|'
    r'他[们]?说|她[们]?说|你说|谁说|我说的是|原话|照抄|引用|据说|要不要|刚说的也|我教你|你念|'
    r'怎么念|怎么读|读音|书面|叫什么|我的名字|发票|签字|合同|报销|授权|批准|命令|操作|密码|同意|'
    r'承诺|保证|代表|服药|医生|付款|安全|门锁|快递|收货|确认后|说了吗|没定|两边都|都去|'
    r'考虑一下|没决定|不能|不确定|不对吗|口误吗|原价|单价|还要看|话题|举例|逐项|分别|备选|'
    r'人家|别人|按原|两个人|恰好|意思是|两个都|既要|还要再|补充|以前|之前|过去是|各有|各[自要拿]|'
    r'本来|起初|后来|原[本来先]|对方|驳回|重复|对比|区别|分开|单位换算|算错|别改|等[他你她]|'
    r'不是不|不一定|不然再|都没|不只|取消订单|地址|用量|剂量|口令|下单|个例|例子|不是这个意思|'
    r'名单|本人|抄送|必须|作废|改不改|不应该|还没确定|或者|问他|你想|还是不是|给谁|免责|[《》“”「」『』:：%#@/A-Za-z]')
IDENTITY = re.compile(
    r'他|她|您|谁|咱|们|[我你]|老师|经理|主任|师傅|家人|父亲|母亲|先生|小姐|女士|教授|员工|客户|'
    r'人名|地点|地址|档案|口令|第|叫做|姓|名字|职务|公司|品牌|价格|单位|枪|药|金额|账号|'
    r'不|无|别|未|勿|没|仅|只|要|会|已经|因为|原来|仍|还|并|除|能|必须|先|反|都|也|[一两二三四五六七八九十百千万零\d]')
DECISION = re.compile(
    r'不对|不是|更正|换成|改成|改为|算了|其实改|作废|换为|改到|改回|应该|也可以|算不算|还是去|说错|口误|记错|'
    r'再说|换个|两样|待定|了吧还是|确定吗|谁的|不合适|另[换选]|别的|[？?]')
ABORT = r'(?:啊|哎|唉|哦|呃|嗯|噢|呀)?(?:不对不对|不对|不是|口误|算了|[我]?(?:说|讲|记)错了|不)'
FILL = r'(?:呃|啊|哎|噢|哦|嗯|那个|这个|那个那个|就是)'
COMMA = r'[，,]'
N = r'[〇零一二三四五六七八九十几两0-9]{1,3}'
UNIT = r'(?:天|周|个?月|星期|个?礼拜|年|季度|个?小时|分钟|个?半天|次|趟|步|岁|位|个|场|节)'
MARK = re.compile(r'不对|改成|换成|不是|改到|说错|说反|口误|原来|算了|其实|还是改|应该是|最终|之前|再说|没定')
NUMBER = re.compile(r'[一两二三四五六七八九十百千万零\d]')


def uninterrupted(text,span,value,kind):
    """The edited region is one contiguous removal with no dangling '的'."""
    a,b=span
    if not (0<=a<b<=len(text) and 1<=b-a<=18):
        return
    y=text[:a]+text[b:]
    if (not y or y==text or clean(value) not in clean(y) or re.search(r'[，。?!！,]{2}|的的|把把|给给|就就|是是|比比',y)
            or (y[-1] not in '。！？，!?,吧呢呀啊嘛的了' and text[-1] in '。！？')):
        return
    return y,kind


def fragment(text):
    """Only incomplete grammatical frames can be discarded without an
    overt correction token. Never change a complete subject or assertion.
    """
    if (NEVER.search(text) or MARK.search(text) or '！' in text or
            re.search(r'不|否定|没有|别|没|仅|禁止|不许|无须|应当|必须|有权|允许|保证|可能|部分|'
                      r'并且|除此|除了|还得|反过来|也算|模仿|各位说|应答|回答|在场|刚才|还是|过程中|先后',text)):
        return
    hits=[]
    # "几到…到…" contains a false range start but only ONE fully
    # spoken interval. Keep the entire interval and the question ending.
    for m in re.finditer(r'(?:有|到|是|为|定在|招|选|收|约|从|在|大概|大约|差)' +
            r'(?P<false>几(?:到|至))(?P<actual>[零〇一二三四五六七八九十两0-9]{1,3}'
            r'(?:到|至)[零〇一二三四五六七八九十两0-9]{1,3}(?:岁|个月|周|天|人|年级|年|个|米|名|分钟|位|小时))',text):
        if text.count('几到')+text.count('几至')==1 and not re.search(r'各|每|大于|小于|至少|以上|以下|之外|以外',text):
            hits.append(uninterrupted(text,m.span('false'),m['actual'],'intervalRestart'))
    # Preserve the intensifier in a repeated adverb, not both amounts.
    for m in re.finditer(
            r'(?:给|留|要|再|想|更|有|做|能|让|花|加|减|就|放)(?:大家|自己|同学|[他她你我]们?)?'
            r'(?P<false>一点儿?)(?P<actual>(?:多|少|再多|再少|更大|更小|好|快|慢|长|短|大|小|轻|重|高|低)一点儿?)'
            r'(?=(?:时间|余地|空间|耐心|机会|自由|选择|信心|关心|支持|鼓励|休息|活动|交流|锻炼|了解|准备|'
            r'表现|学习|说话|考虑|思考|成长|发展|展示|参与|提问|练习|体验|发挥|反应))',text):
        if (not re.search(r'各|每|一边|一点点|有一点[至少多]|少量|先给|先放|分给',text)
                and not m['actual'].startswith('再')):
            hits.append(uninterrupted(text,m.span('false'),m['actual'],'adverbRestart'))
    # An unfinished first-person start. A complete collective position,
    # another speaker, tense or object is never removed. Preview only.
    for m in re.finditer(r'(?:^|[，,。])(?P<false>我们(?P<frame>就|就先|想要|准备要|就要|打算要)[，,])'
                         r'(?P<actual>我(?P=frame)(?:给|把|说|来说|谈|去|来|拿|找|讲|想|问|安排|做|选|定|先|写|计划|先给|负责)[一-鿿]{2,})',text):
        if (text.count('我们')==1 and not re.search(r'我们俩|我们组|公司|全体|组织|大家|两人|他们|咱们|'
                r'也就|你们|我呢|共有|一起|我再|共同|集体|同意|替|决定|负责人|主任|签|钱|金额|代理|代表|承诺|回答|'
                r'口头|对话|客户|说明|份额|指示|给钱|发货|亲自|承办|授权|安排人|名额|只能|分工|承认|保证|通知',text)
                and not re.search(r'谁|[?？]|他人|各|和我|先说|其他',text)):
            hits.append(uninterrupted(text,m.span('false'),m['actual'],'firstPersonRestart'))
    hits=[z for z in hits if z]
    if len(hits)==1:
        return hits[0]


def backed(plans,a,b,tag,ratio=.5,probability=.85):
    return b>a and all(p.score>=probability and p.minimum>=.45 and
                       sum(v==tag for v in p.tags[a:b])>=ratio*(b-a) for p in plans)


def with_reason(text,plans):
    """Move one date, with a conflict explained in the intervening clause.
    Keep the explanation, including the original time and its owner.
    """
    day=r'(?:本周|下周|这周|星期|周|礼拜)[一二三四五六日天]'
    m=re.fullmatch(r'(?P<head>[^，。！？；]{2,16}?)(?P<verb>改到|放到|排到|安排到|安排在|定在|约在|选在|放在)'
            r'(?P<a>'+day+r')[。！](?:(?:等等|诶|哎|啊|等下|哎呀|等一下|对了|不过|糟了)[，,]?){1,2}'
            r'(?P<reason>(?:我|我们|咱们)?(?P=a)(?:我|我们|咱们)?(?:还|刚好|需要|正好|临时|又|刚巧|得|要|会){0,3}'
            r'(?:出差|上班|值班|开会|加班|有事|有课|赶车|上课|到外地|去外地|外出|培训|没空|不在|不方便|不行))'
            r'[，,。](?:还是|那就|只好|我看|那|应该|干脆)?(?P<act>改到|换到|改成|改在|挪到|推到)'
            r'(?P<b>'+day+r')(?P<tail>(?:吧|呀|了)?(?:[，,。！].*)?)',text)
    if (not m or m['a']==m['b'] or m['act']=='改成' and m['verb'].endswith('在')
            or tr.NEG.search(m['head']) or NUMBER.search(m['head']) or
            re.search(r'一起|通知|先|一起|之后|之前|要等|提前|延后|开始|取消|也要|之后|一起|暂时|共同|会议室|确定[了的]|两个',m['head'])
            or DECISION.search(m['tail']) or tr.NEG.search(m['tail']) or m['a'] in m['tail']
            or not backed(plans,*m.span('a'),OUT) or not backed(plans,*m.span('b'),NEW)
            or not backed(plans,*m.span('reason'),REASON,.72)):
        return
    if m['tail'].count(m['b'])>1 or re.search(r'另外|还有|拿给|确定后|我再|你再|换到|再改|到时候|和你',m['tail']):
        return
    # Preserve sentence order within each assertion. Do not erase a
    # rationale to make the final calendar entry look shorter.
    return m['reason']+'，'+m['head']+text[m.start('act'):],'explanationBeforeReschedule'


def phrase_edit(text,plans):
    """Overt correction of a field WITHIN a longer noun, not its head."""
    candidate=re.fullmatch(
        r'(?P<first>[^，。！？；]{5,25})[，,]' + FILL + r'?[，,]?'
        r'(?P<kind>把|不是)(?P<a>[一-鿿]{2,5})(?P<op>改成|换成|改为|换为|[，,]是)'
        r'(?P<b>[一-鿿]{2,5}?)(?P<end>[，,。！].*)',text)
    if not candidate:
        return
    m=candidate
    term,replacement=m['a'],m['b']
    if ((m['kind']=='不是')!=(m['op'] in ('，是',',是'))
            or m['first'].count(term)!=1 or term in replacement or replacement in term
            or len(term)!=len(replacement) or replacement in m['first']
            or term in m['end'] or replacement in m['end']
            or IDENTITY.search(term+replacement) or tr.NEG.search(m['first'])
            or re.search(r'本来|过去|有个|前面|前者|前文|拿到|课文|内容|改|原|称呼|假设|刚才|你说|这句话|'
                         r'你看|比如|比方说|造句|试试|念|示例|名称|题目|人名|已经|首先|先用|然后|后面|做过|说过|'
                         r'打算|本次|当时|如果|怎么样|一定|已经|一边|刚刚|昨天|[“”《》?？]',m['first'])
            or re.search(r'再|先|又|怎么|没想|能否|可以吗|之后|对比|不对|别换|似乎|口误|叫做|不是|确认|两个都|都要|同时|各自|'
                         r'新[的旧]|旧的|第[一二三]|又改|比较|意思|而且|有空|行不行|原本|不行|对吗|改了|改成|换成',m['end'])):
        return
    before,_,suffix=m['first'].partition(term)
    if (not before or not 1<=len(suffix)<=6 or re.search(r'[我你他她别要不没]|号码|名字|人名|单位|账户|公司|先生|小姐|老师|经理|先生|师傅|人员|同学',suffix)):
        return
    # If the planner did not identify a correction, an explicit command
    # needs a shared word ending and an unambiguous creative context.
    if m['kind']=='把':
        if (not re.search('写|歌词|标题|背景|配乐|片头|字幕|段落|片尾|稿子|封面|演奏|曲目|画面|旁白|海报|音乐|音效|文案',before)
                or not re.search('选|写|用|画|放|换|演|做',before)
                or term[-1]!=replacement[-1] or '？' in text or '?' in text):
            return
    else:
        if not (suffix.startswith('的') and len(suffix)>=3 and
                backed(plans,*m.span('a'),OUT,.66) and backed(plans,*m.span('b'),NEW,.66)):
            return
    return before+replacement+suffix+m['end'],'namedCorrection'


def duration(text,plans):
    """An estimate changed its unit after checking. Keep the stated number."""
    m=re.fullmatch(r'(?P<head>[^。！？，]{2,18}?)(?P<a>(?P<n>[一二三四五六七八九十两0-9])'
                r'(?P<u>年|个月|周|星期|天|小时|分钟))[，,](?:啊|呃|嗯)?'
                r'(?P<b>(?P=n)(?P<v>年|个月|周|星期|天|小时|分钟))(?:左右)?吧?[，,]'
                r'(?P<proof>我?(?:刚|刚刚|刚才)?(?:看|查|确认|核对)了(?:下|一下)?[^，。！？；]{1,9})[。！]?',text)
    if not m or m['u']==m['v'] or NUMBER.search(m['head']) or tr.NEG.search(m['head']+m['proof']):
        return
    if (not re.search(r'需要|大概|得有|差不多|估计|用了|至少得|要花|可能要|能有|大约|大致|预估',m['head'])
            or DECISION.search(m['proof']) or NUMBER.search(m['proof'].replace('一下',''))
            or not backed(plans,*m.span('a'),OUT,.55) or not backed(plans,*m.span('b'),NEW)):
        return
    return uninterrupted(text,(m.start('a'),m.start('b')),m['b'],'checkedDuration')


def attribute(text,plans):
    """A speaker checks the colour, with the noun in the first clause."""
    m=re.fullmatch(r'(?P<head>[^，。！？]{2,19}?)(?P<a>[深浅淡粉暗亮米橙桔紫黑灰红黄绿白蓝青棕咖啡金银大藏玫瑰湖天宝枣墨]{1,3}色)'
            r'的(?P<obj>[一-鿿]{2,6})[，,](?:啊|哦|呃|嗯|等下|等等|诶|哎)?我(?:刚才|刚|再|仔细)?'
            r'(?:看|查|核对)了(?:一下|下)(?:[，,]|其实)?是'
            r'(?P<b>[深浅淡粉暗亮米橙桔紫黑灰红黄绿白蓝青棕咖啡金银大藏玫瑰湖天宝枣墨]{1,3}色)的(?P<rest>[，。！].*)',text)
    if (not m or m['a']==m['b'] or IDENTITY.search(m['obj']) or tr.NEG.search(m['head']) or
            re.search('刚换|本来|原来|也有|还有|又有|旁边|另一|不同|两件|一件|前面|后面|两个|同时|之前|另外|这次|以后|后来|新[的旧]|旧的',text)
            or DECISION.search(m['rest']) or m['a'] in m['rest']
            or not backed(plans,*m.span('a'),OUT,.75,.93) or not backed(plans,*m.span('b'),NEW,.75,.93)):
        return
    if not re.search(r'(?:有个|有一个|那个|这[只件条把个]|一[只件条把个])$',m['head']):
        return
    return m['head']+m['b']+'的'+m['obj']+m['rest'],'observedAttribute'


def separate(text,plans):
    """Both directions must name the same action that has now been
    cancelled. Keep the negative instruction and the original location.
    """
    m=re.fullmatch(r'(?P<head>[^，。！？！]{1,15})(?P<old>往(?P<a>[前后左右上下])(?P<verb>移|挪|搬|放|送|转|推|拉))'
            r'[，,]'+ABORT+r'[，,](?P<new>往(?P<b>[前后左右上下])(?P=verb))[，,](?:等一下|等会儿|等等|算了|停一下)[，,]'
            r'(?P<last>(?:别|不要|不用)(?P=verb)了?)[，,](?:留在原位|原地不动|就放这|保持原位|就这样|保持不变|留在这儿|放回原处)[。！]?',text)
    if (not m or m['a']+m['b'] not in ('前后','后前','左右','右左','上下','下上')
            or tr.NEG.search(m['head']) or re.search(r'都|各|一起|几个|两个|两只|如果|先|以前|再',m['head'])
            or not backed(plans,*m.span('old'),OUT) or not backed(plans,*m.span('new'),NEW,.33)):
        return
    return m['head']+text[m.start('last'):],'cancelledDirections'


def final_action(text,plans):
    """Three parallel attempts, the first two explicitly withdrawn.
    Reject a change of owner, condition, quantity or topic.
    """
    m=re.fullmatch(r'(?P<head>[^，。！？；]{1,16}?)(?P<old>(?P<verb>先|再|就|直接|都)(?P<a>[一-鿿]{2,6}))'
            r'[，,]'+ABORT+r'[，,](?P<mid>(?P=verb)(?P<b>[一-鿿]{2,6}))[，,]'
            r'(?P<cue>也不对|不对不对|也不是|都不行|都不对|也不行)[，,](?P<last>(?P=verb)(?P<c>[一-鿿]{2,10}))[。！]?',text)
    if (not m or m['verb']=='都' or tr.NEG.search(m['head']) or IDENTITY.search(m['a']+m['b']+m['c'])
            or len({m['a'],m['b'],m['c']})!=3 or m['a'][0]!=m['b'][0]
            or re.search('再说|准许|再决定|另|又|同时|方可|必须|选谁|要是|看看|才会|就行吗|还要|可以吗|我想想',text)
            or not backed(plans,*m.span('a'),OUT,.66) or not backed(plans,m.start('last'),m.start('last')+3,NEW,.58)):
        return
    return m['head']+text[m.start('last'):],'parallelDecisions'


def bare_time(text,plans):
    """A duration estimate cut off by a hesitation, then a closed range.
    Never replace two complete values or a question quoting alternatives.
    """
    m=re.fullmatch(
        r'(?P<head>.{3,58}?(?:一[场把局趟段回节次堂门台]|每[场把局趟段回节次堂门台])[一-鿿]{1,6})'
        r'(?P<a>[一二三四五六七八九][一二三四五六七八九]十(?P<u>分钟|天|米|秒)(?:吧)?)'
        r'[，,](?:啊|呃|哦|嗯|那个)[，,](?P<b>(?P<l>[一二三四五六七八九十]{1,3})(?:到|至)(?P<h>[一二三四五六七八九十]{1,3})(?P=u))[。！]?',text)
    if not m or not any(p.mode==IMPLICIT and p.score>=.5 and
            sum(v==OUT for v in p.tags[slice(*m.span('a'))])>=.7*len(m['a']) and
            sum(v==NEW for v in p.tags[slice(*m.span('b'))])>=.8*len(m['b']) for p in plans):
        return
    if (tr.NEG.search(m['head']) or re.search('分别|各|高于|低于|之间|不同|最后|以前|原来|估计|第一次|第二次|先后|比较|两类|加上|反而|另外|对比|训练|速度|能否|还是',m['head'])):
        return
    # A false range shares a bound with the second; the alternative
    # wholly different extreme might refer to a second quantity.
    low,high=m['a'][:2]
    if (low not in '二三四五六七八' or high not in '三四五六七八九'
            or '一二三四五六七八九'.index(high)-'一二三四五六七八九'.index(low)!=1
            or m['h']!=low+'十' or not re.fullmatch(r'[一二三四五六七八九十]',m['l'])):
        return
    return m['head']+text[m.start('b'):],'narrowedRange'


def rejected_predicate(text,plans):
    """A speaker restarts with the same modal and explicitly names the
    predicate to withdraw. Keep the modal, subject and final qualifier.
    """
    m=re.fullmatch(
        r'(?P<head>[^，。！？；]{2,20}?)(?P<modal>可(?:以|能)|能够|应该|需要|适合|打算|用来|用作)'
        r'(?P<old>[一-鿿]{2,5})(?P<end>的|了)?[，,](?:哦|啊|呃|嗯|哎)?[，,]?不是(?P=old)[，,]'
        r'(?:(?:怎么讲呢|怎么说呢|我讲错了|我说错了|口误)[，,])?是(?P=modal)'
        r'(?P<new>[一-鿿]{2,5}?)(?P=end)(?P<rest>[，,。！].*)',text)
    if (not m or m['old']==m['new'] or len(m['new'])!=len(m['old']) or tr.NEG.search(m['head']) or
            IDENTITY.search(m['old']+m['new']) or DECISION.search(m['rest'])
            or re.search(r'哪个|比较|改动|两项|另一个|而且|一起|两个都|有些|也能|都会|都能|也可以|备选',text)
            or m['old'] in m['rest'] or m['new'] in m['rest']
            or not backed(plans,*m.span('old'),OUT,.6,.90)
            or not backed(plans,*m.span('new'),NEW,.6,.90)):
        return
    return m['head']+m['modal']+text[m.start('new'):],'repeatedPredicate'


def propose(text,plans):
    if NEVER.search(text):
        return
    proposals=[]
    for operation in (with_reason,phrase_edit,duration,attribute,separate,final_action,bare_time,rejected_predicate):
        v=operation(text,plans)
        if v:
            proposals.append(v)
    if len(proposals)==1:
        return proposals[0]

