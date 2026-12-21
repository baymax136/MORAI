"""Explicit preview only. Resolve a single, self-contained restart in a turn.

Candidates are deletions with exact positions. Different speakers, lists,
quotes and separate decisions are out of scope. No reference or glossary
can supply the surviving words. Ambiguous alternatives remain as spoken.
"""
from dataclasses import dataclass
import re

import boundaries19 as guard
from decide import RevisionFilter as R

KEEP = re.compile(
    r'[\n<>《》“”「」‘’=%/@#$a-zA-Z]|身份证|药|病历|剂量|门牌|医生|签字|合同|证[件书]|银行卡|转账|打款|汇款|报销|'
    r'收费|税|单价|金额|利息|成本|利润|费用|工资|现金|钱|万元|千元|支付|退款|收款|欠款|授信|额度|车牌|编号|'
    r'账户|交易|删除|下令|指示|要求|指令|验证码|电话号码|姓名|密码|操作|保密|授权|保险|托管|事故|免责声明|'
    r'记者|引用|们?说过|他[们]?(?:说|讲|问)|她[们]?(?:说|讲|问)|据说|听说|原版|规定|对照|举个例子|'
    r'意思不同|第一种|第二种|两种|并列|分别|各自|个别|同时|取决于|备选|可选|各有|不同|并非|一共|合计|总共|'
    r'如果|假如|假设|除非|要不然|要么|否则|或是|[换另]一家|另一个|不确定|没定|再说吧|对半|一边|一种是|另有|'
    r'与其|不仅|不只|都要|都行|都可以|也都|都得|都需要|各要|各个|包括|建议|上一次|上次|这回|上回|按照之前|原定|'
    r'我问|他说|她说|你说|有人说|不要|禁止|不能|不许|不该|不得|必须|勿|没有|并不|决不|不可|不需要|不要紧|'
    r'控诉|付款|收货|购买|打电话|定位|收件|寄给|发给|送给|好比|例如|之分|一起|总价|发票|命令|作废|撤销')
REPORT = re.compile(r'(?:老板|主任|经理|老师|领导|总监|医生|同事|朋友|主管|大家|有人|他们|他|你们|你|您|她们|她)的?(?:意思|提议|想法|计划|选择|方案)')
SEPARATE = re.compile(r'先[后再]|前后|与此同时|再来|明天|昨天|两个地方|[各另]一|两次|两边|每次|每天|每个都|其中|一方面|另一方面|还是说')
SLOT = re.compile(r'[零〇一二三四五六七八九十百千万亿两0-9]')
TOOL = re.compile(r'第[一二三四五六七八九十0-9]|号[楼线]|[年月日]份?|[点时分秒码]钟?|约定|再约|之前说|是不是|或者|后来|计划|尽量|还需|先要|但[是凡]|[?？]')
MONEY = re.compile(r'(?:[一二三四五六七八九十百千万两0-9])(?:元|块|角|毛|分[钱钟]|万|亿|千|吨|米|公斤|千克|升|毫升|克|斤)')
STOP = re.compile(r'不|没|非|未|是|以后|之后|都|也|再|要|在|[他她你我您]|因为|所以|还有|如果|地|第一|增加|减少|可能|本来|别|前|后|且|以及|和|而|同样|仍然|按|另外|都|还|明明')

# Retract one qualifier in the same unfinished frame. Both the quantifier
# and a non-trivial, unfinished predicate must be repeated verbatim.
CORRECT = re.compile(
    r'(?:^|(?<=[，,。；;]))(?P<left>(?P<head>许多|很多|有些|这些|不少|部分|那个|这个|一般的|一些|所有的?|每[家个次位份]|这[位家次个些]|那[些家个组])'
    r'(?P<old>[一-鿿]{2,5}?)(?P<frame>都(?:会|是|应该|比较|慢慢的?|渐渐的?|可以|在|已经|有点|还在|变得|特别|需要|准备)|是比较|应该会|'
    r'准备要|已经在|是需要|可以去|还没有|都会去|要继续|会慢慢))[，,](?:啊[，,])?(?:不|不对|不是|哦不|我说错了)[，,]?'
    r'(?P<right>(?P=head)(?P<new>[一-鿿]{2,5}?)(?P=frame))(?=[，,]|[一-鿿]{2})')
# A time adjunct is left hanging. Both versions must be in the same
# clause and share an identical event. No competing schedule is removed.
WHEN = re.compile(
    r'(?P<intro>(?:^|(?<=[，,。]))(?:就是|应该是|大概是|那就是|具体是|[哦嗯啊呃])|[呃嗯][，,]?)'
    r'(?P<old>(?P<event>[一-鿿]{2,6}?)(?P<when>过后|之前|之后|以后|结束后|开始前|之前的?时候))[，,]'
    r'(?P<cue>就是|实际是|不对[，,]?是?|应该是|也就是|我指的是)(?P=event)'
    r'(?P<now>中间|中途|的时候|时|期间|进行中|进行的时候|刚开始的时候)(?=[一-鿿]{2})')
# "各个 / 每个 <noun>" abandoned just before a second, fuller verb
# phrase. An actual parallel list has different complete predicates.
EACH = re.compile(
    r'(?:^|(?<=[，,。]))(?P<left>(?P<lead>然后|再就是|接着|就是|比如说)'
    r'(?P<every>每个|每项|这次的|这一个|那一[次个]|每一次)(?P<noun>[一-鿿]{1,2}))[，,]'
    r'(?P<right>(?P=lead)(?P=every)[一-鿿]{2,6}(?:发|评|拿|选|分|用|写|改|看|设|做|给|付|交|买|领|排|去)(?P=noun))')
# The same exact duration is repeated before a different verb ending.
AGAIN = re.compile(
    r'(?:^|(?<=[，,。]))(?P<old>(?P<root>[一二三四五六七八九十半两0-9]{1,3}个?(?:月|天|星期|礼拜|小时|季度|周))'
    r'(?P<first>[一-鿿])(?P<tail>[一-鿿]))(?:就|呃|嗯)[，,]?(?P=root)(?P=first)(?P<end>来|去|完|好)(?=的|了|以后|左右|差不多)')
FRAGMENT = re.compile(
    r'(?:^|(?<=[，,。])|(?<=是)|(?<=说))(?P<old>(?P<stem>[一-鿿]{2,4}?)(?P<discard>[一-鿿])'
    r'(?P<last>[一-鿿]))[，,][呃哦嗯啊][，,](?P<new>(?P=stem)(?P=last)[一-鿿]{1,3}?)(?=期间|的时候|的|之前|上面|在|之后|[，,。]|$)')
# A restarted enumeration may only extend an identical consecutive run.
EXTENSION = re.compile(
    r'(?P<pre>设|把|分|有|包括|安排|定|就是|从)(?P<old>(?P<seq>[一二三四五六七八九]{2,5})'
    r'(?P<group>等奖|年级|班|组|楼|场|排|项|期|队|册|章|线|页|号线|号楼|届|部门))'
    r'(?:就[是说]|也就是|不对[，,]?|我是说|应该是)(?P<new>(?P=seq)(?P<extra>[一二三四五六七八九]{1,2})(?P=group))'
    r'(?=都|全|设|排|一并|加|放|还|算|分|弄|叫|[，,。]|$)')
# A bare count is immediately expanded and repeated with an identical
# physical counting unit. Ignore prices, operation counts and schedules.
ROUND = re.compile(
    r'(?P<lead>刚好|大概|差不多|也就|估计|算下来|加起来)(?:有|就|是|一共是|应该有)?'
    r'(?P<number>[二三四五六七八九]十|十)[，,](?P<approx>差不多|大概|应该是|更准确的说|约摸|估计)'
    r'(?:就|有|得|是)?(?P<full>(?P=number)[一二三四五六七八九](?:个[人组班]|位|名|张|台|份|套|箱|人|场|桌|件|个))'
    r'[啊嘛吧呀]?[，,](?P=full)(?=[啊嘛吧呀，,。]|就|的话|差不多|才|都)')


@dataclass(frozen=True)
class Cut:
    left:int
    right:int
    kind:int
    mode:int=0
    both:bool=False


def match_cuts(text):
    for m in CORRECT.finditer(text):
        if (m['old']==m['new'] or STOP.search(m['old']+m['new']) or SLOT.search(m[0])
                or text.count(m['frame'])!=2 or re.search(r'要么|两个|两种|相反|相对|两者',text)):
            continue
        yield Cut(m.start('left'),m.start('right'),11,1,True)
    for m in EACH.finditer(text):
        if (STOP.search(m['noun']) or SLOT.search(m['noun']) or text.count(m['every'])!=2
                or len(m['right'])<len(m['left'])+3):
            continue
        yield Cut(m.start('left'),m.start('right'),12,4)
    for m in AGAIN.finditer(text):
        if (m['tail']==m['end'] or STOP.search(m['first']+m['tail'])
                or m['tail'] not in '面边了次内外间' or text.count(m['root'])!=2):
            continue
        yield Cut(m.start('old'),m.start('end')-len(m['root'])-1,13,4,True)
    for m in FRAGMENT.finditer(text):
        if (m['discard'] not in '小大新长短高低上前中全总老本'
                or m['last']==m['discard'] or STOP.search(m['last'])
                or text.count(m['stem'])!=2 or re.search('旧款|别家|也要|都要|两[个件样]|分别|对比|一对',text)):
            continue
        yield Cut(m.start('old'),m.start('new'),14,4,True)
    for m in WHEN.finditer(text):
        event = m['event']
        if (STOP.search(event) or SLOT.search(event) or event.startswith(('再','先','就','等','到'))
                or re.search('之前[，,].*(?:之后|以后)|之后[，,].*之前|先去|还要|之后再|之间|上午|下午|晚上|都要|我要|地点|时间表|宣布|说过|先把|用完|过了|分开|刚才|排期',text)
                or text.count(event)!=2 or m['when'].startswith(m['now']) or m['cue']=='也就是'):
            continue
        if m['intro']!=m['cue'] and m['intro'][-1] not in '呃嗯' and m['cue']=='就是':
            continue
        if not re.search('开|说|去|做|拍|吃|定|安排|加|找|拿|上|插|带|发|来|问|招|分|领|交|讲|集合|确认|一起|接|写|放|换|提|穿|选|表演|开始',text[m.end():m.end()+6]):
            continue
        yield Cut(m.start('old'),m.end('cue'),15)
    for m in EXTENSION.finditer(text):
        seq=m['seq']+m['extra']
        if (seq not in '一二三四五六七八九' or text.count(m['group'])!=2
                or re.search('多[出少]|不变|减少|变化|[原之以]前|过去|增[加至]|改[成到]|现在|本来|又来|等于|一样|相比|原[来本]',text)):
            continue
        yield Cut(m.start('old'),m.start('new'),16)
    for m in ROUND.finditer(text):
        if (text.count(m['full'])!=2 or TOOL.search(text) or re.search('分别|起码|至少|至多|最多|还差|多[余了]|另一|不算|总数|最低|少了|多出|其中',text)):
            continue
        yield Cut(m.start(),m.start('approx'),17)


def fragment_supported(editor,text,cut,plans):
    """Both heads see a restart, one also locates its cue and continuation.

    A bare modifier at the end of an abandoned phrase can leave a one
    character uncertainty in the first boundary. The cue and the resumed
    stem must be fully aligned. An alternative actor or size is a veto.
    """
    import math
    if cut.kind!=14 or len(plans)!=2 or not hasattr(editor,'index'):
        return False
    hits=[m for m in FRAGMENT.finditer(text)
          if (m.start('old'),m.start('new'))==(cut.left,cut.right)]
    if len(hits)!=1:
        return False
    m=hits[0]
    freq=editor.index.words
    restored=m['new'][len(m['stem']):]
    if (not re.fullmatch(r'[，,](?:呃|嗯)[，,]',text[m.end('old'):cut.right])
            or len(restored)<2 or freq.get(restored,0)<7 or freq.get(m['old'],0)
            or freq.get(m['discard']+m['last'],0) or freq.get(m['old'][-3:],0)
            or m['discard'] not in '大小新总本' or re.search('[我你他她不非前后]',m['stem'])
            or SLOT.search(restored) or len(m['new'])<4
            or re.search('原来|牌子|尺寸|型号|名字|编号|年龄|大号|小号|大[小人]|小的|大的|颜色|'
                         '老[师生]|新[的款]|小孩|学生|同学|换[了家]|人名|师傅|两边|同名|叫|[公斤米]|'
                         '短袖|长袖|小码|大码|[小大]型|[新旧]版|[长短]款|货号|等级|地点|[地场]名',text)
            or not re.match(r'期间|之前|之后|的时候|中间|结束|开始|当[天日]|那几天',text[m.end('new'):])):
        return False
    good=False
    for p in plans:
        if (p.mode!=4 or not math.isfinite(p.score) or p.score<.9
                or not math.isfinite(p.minimum) or p.minimum<.42):
            return False
        local=[(k,a,b) for k,a,b in p.groups if b>m.start('old') and a<m.end('new') and k]
        if local:
            if len(local)!=3:
                return False
            (lhs,a,b),(cue,c,d),(rhs,e,f)=local
            if (lhs!=1 or cue!=2 or rhs!=3 or not m.start('old')-1<=a<=m.start('old')+1
                    or b!=c or b!=m.end('old') or d!=e or d!=cut.right or f<m.end('new')):
                return False
            good=True
    return good


def review(editor,text,result,*,context='',terms=(),audit=None,plans=None):
    if (context or terms or not isinstance(text,str) or not 9<=len(text)<=94 or result[0]!=text
            or not re.search('[，,呃嗯]|就是|应该是',text)
            or guard.reserved(audit) or guard.hold(text) or R.literal(text) or R.separate.search(text)
            or KEEP.search(text) or REPORT.search(text) or MONEY.search(text) or SEPARATE.search(text)
            or any(result[1].get(k) for k in ('verbatim','reportedSpeech','keepRecord','keepSpeaker','keepTerm'))
            or any(v and 'fallback' in k.lower() for k,v in result[1].items())
            or (audit and any(audit.get(k) for k in ('manual','overlap','presence','important','incompleteCheck','hiddenSpeech','pairedReview')))):
        return result
    options = list(match_cuts(text))
    if len(options)!=1:
        return result
    cut = options[0]
    a,b = cut.left,cut.right
    if not 0<=a<b<len(text) or b-a>len(text)*.58:
        return result
    dropped = text[a:b]
    if (re.search(r'[\s。！？?!；;]|未|无|不能|不要|她|他|我|你|但是|别|都得|还得|也要|[新旧]款',dropped)
            or cut.kind!=11 and '不' in dropped):
        return result
    if cut.mode:
        if plans is None:
            if not hasattr(editor,'heads') or not all(k in editor.heads.text for k in ('dialog','turn')):
                return result
            from argument19 import Evidence
            plans = Evidence(editor,text).plans()
        qualified = 0
        for p in plans:
            if p.mode!=cut.mode or p.score<.82 or p.minimum<.38:
                continue
            if any(k==1 and min(b,r)-max(a,l)>=min(2,b-a) for k,l,r in p.groups):
                qualified+=1
        if qualified<(2 if cut.both else 1) and not fragment_supported(editor,text,cut,plans):
            return result
    value = text[:a]+text[b:]
    if (len(value)<5 or re.search('^[，,。]|[，,。]{2}|的的|就就|要要|是是|还还|个个',value)
            or any(value.count(s)!=text.count(s) for s in ('吗','必须','可以不','不要','没','无','非'))):
        return result
    return value,dict(explicitRevision=1,spontaneous=1,structuredRepair=cut.kind,
                      sourceProjection=1,removedCharacters=b-a)

