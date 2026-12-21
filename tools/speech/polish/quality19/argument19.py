"""Cross-check grammatical arguments in the explicit revision preview.

Only surface spans of the supplied draft may survive. The default acoustic
and plain-text paths do not call this module. It may veto an existing plan
when the plans agree that the sentence still needs its object or reason.
"""
import re
import closing19 as prior
import dialogrule19
import turnrules19
import respect19
import literalspan19
import reported19
import downstream19
from phonetic13 import clean
from turnspan19 import DIRECT, IMPLICIT, REPEAT, OUT, NEW, TRAIL, CUE, REASON

RISK = re.compile(
    r'照录|原话|照抄|一字|逐字|对话|如实|朗读|复述|重读|跟读|练习|照读|连读|录音里|不要改|不要删|别删|原封|全部留|'
    r'两个都|两种|两个方案|两个版本|选择题|选项|分别|依次|依序|各[用有要给]?[一二三四五六七八九]|对比|对照|强调|字面|反义|同音|'
    r'模仿|同一个|重复|第[一二三]遍|口头禅|前后|不确定|犹豫|尚未|决定之前|没决定|没想好|没想清楚|'
    r'不是不|也不是|说得没错|后面那个才|[他她你您]们?说(?:过|了|的|错|，)|(?:老师|那位|同事|那人|对方|对面|有人)说|'
    r'财务|核对收据|对账|收据|结算|计费|报销|支付|借据|汇款|借条|流水|资金|收付款|发款|转给|发给|交给|审批|立即执行|删除|开机|关机|停用|打开锁|手机号|号码|地址|姓名|全名|收货|寄[送出到给]|'
    r'快递|邮寄|密码|签名|签收|授权|身份证|账号|账户|发票|开票|预付款|定金|借款|汇款|转账|支付|扣费|账单|'
    r'退[费款]|批准|税务|费用|合同|药[物丸品量]|剂量|服用|毫[克升]|医[疗生院]|病[人史例]|伤亡|安全|受伤|赔偿|'
    r'禁[止用]|不许|严禁|不得|务必|必须|允许|证词|立场|[：:《》“”「」『』【】（）\[\]@#%/\\\r\n]')
FORK = re.compile(r'假如|如果|要是|只要|除非|即使|万一|不然|或者|还要|优先|要不要|能不能|同时|同样|也要|其[一二]|两边|另[一外]|分别|以及')
NEG = re.compile(r'[不无未别莫非没否]|拒绝|取消|去掉|禁止')
NUMBER = re.compile(r'[一二三四五六七八九十百千万亿两零〇0-9]')
SPLIT = re.compile(r'[，,。！？?!；;]')
PAUSE = r'[，,]?(?:[啊哦呃哎诶嗯唉噢][，,]?){0,2}'
BAD = re.compile(r'的的|是是|要要|让让|把把|去去|给给|去地方了|去地点了|[，,。！？][，,。！？]|(?:我|你|他|她)们(?:我|你|他|她)们')
END = r'(?=[，,。!?！？；;]|$)'


class Evidence:
    def __init__(self, editor, text):
        self.editor, self.text, self.cache = editor, text, None

    def plans(self):
        if self.cache is None:
            self.cache = (turnrules19.predict(self.editor,self.text),dialogrule19.predict(self.editor,self.text))
        return self.cache

    def agrees(self, a, b, role, fraction=.7):
        return prior.agree(self.plans(),a,b,role,fraction)

    def paired(self, modes=(DIRECT, REPEAT), threshold=.83, minimum=.47):
        return prior.pair(self.plans(),modes,threshold,minimum)

    def common(self, role):
        first,second=self.plans()
        for k,a,b in first.groups:
            if k!=role:continue
            for j,c,d in second.groups:
                left,right=max(a,c),min(b,d)
                if j==role and right>left:yield left,right


def dropped(editor, text, result, evidence):
    """A modifier can be corrected while its original noun survives."""
    y,meta=result
    if y==text:return result
    if any(m[0] not in text for m in BAD.finditer(y)):
        return prior.keep(text)
    if not evidence.paired((DIRECT,),.76,.42):return result
    for a,b in evidence.common(TRAIL):
        noun=text[a:b].removeprefix('的')
        if (not 2<=len(noun)<=6 or noun in y or not noun.isalpha()
                or NEG.search(noun) or NUMBER.search(noun) or text.count(noun)!=1):
            continue
        if text[:a+1].endswith('的') or text[:a].endswith('的'):
            for left,right in evidence.common(NEW):
                new=text[left:right]
                if (left<b or not 2<=len(new)<=9 or not new.endswith('的')
                        or not re.fullmatch(r'[一-鿿]+',new) or y.count(new)!=1):
                    continue
                pos=y.index(new)+len(new)
                if y[pos:]!=text[right:] or not re.match(END,y[pos:]):continue
                joined=y[:pos]+noun+y[pos:]
                if prior.original(text,joined):
                    return joined,dict(meta,retainedNoun=1)
            # A substantivized modifier should not silently lose the object.
            if re.search(r'的[，,。！？!]?$',y) and not re.search(r'的[，,。！？!]?$',text):
                return prior.keep(text)
    for a,b in evidence.common(REASON):
        reason=text[a:b].strip('，,。 ')
        if len(reason)<3 or reason in y or not NEG.search(reason):continue
        before=text[:a]
        # A rejected suggestion followed by the explicit explanation and
        # conclusion can stand on its own when the explanation names it.
        m=re.fullmatch(r'(?:那就|先|要不)?(?:试试|试一下|尝试一下|试用|用|选|选用|开|去|换成|挑|看看)'
                       r'(?P<name>[一-鿿]{2,7})[。！，,]'+PAUSE+r'(?:不行|不对|不|算了|不是)[，,]',before)
        if (m and reason.startswith(m['name']) and re.match(r'[，,](?:还是|所以|那就|就用|我看)',text[b:])
                and not NUMBER.search(m['name']) and prior.original(text,text[a:])):
            return text[a:],dict(meta,retainedReason=1)
        if re.search('不行|不[够便好合清能适了在]|没[能有法空]|[去看听来读送做]不|来不及|不能|没有',reason):
            return prior.keep(text)
    return result


def explicit(text, ev):
    """A correction and its immediate consequences must fit the same verb."""
    if FORK.search(text) or re.search(r'[？?]',text):return
    # An abandoned destination followed by a restarted trip, with
    # an explicit correction of the place rather than of the action.
    m=re.fullmatch(r'(?P<lead>[^，,。！？]{0,12}?)(?P<go>去|到|带到|约在|定在|放在|放到|放到那|放回|拿到|送到|摆到)'
                   r'(?P<old>[一-鿿]{2,8})[，,。]'+PAUSE+r'(?:我)?(?:说错|记错|弄错)(?:地方|地点|位置|目的地|地名)了?[，,]'
                   r'(?P<new>(?P=go)[一-鿿]{2,17})(?:[，,。！].*)?',text)
    if m and not (NEG.search(text[:m.start('new')]) or NUMBER.search(m['old'])):
        if ev.paired() and ev.agrees(*m.span('old'),OUT) and ev.agrees(*m.span('new'),NEW,.5):
            return m['lead']+text[m.start('new'):],'newDestination'
    # A negative correction carries the exact same subject and predicate.
    # No inferred negation. Leave the full corrected clause and its tail.
    m=re.fullmatch(r'(?P<subj>(?:我们|我|咱们|今天|明天|后天|这次|下次|下周|上午|下午|晚上|今晚|周[一二三四五六日天]){1,3})'
                   r'(?P<act>(?:去|看|开|参加|上|做|办|买|拿|用|举办|安排)[一-鿿]{1,7})[，,。]'+PAUSE+
                   r'(?:不对|我说错了|错了)[，,](?P<new>(?P=subj)(?:不|没|没有)(?P=act))(?:[，,。！].*)?',text)
    if (m and not NEG.search(m['act']) and not NUMBER.search(m['act']) and ev.paired()
            and ev.agrees(*m.span('act'),OUT,.65)):
        return text[m.start('new'):],'negativeRestart'
    # Keep a destination or complement omitted after the restarted subject.
    m=re.fullmatch(r'(?P<first>我|我们|他|她|你|咱们)(?P<verb>带|领|陪|送|帮)(?P<object>他|她|你|他们|她们|你们|大家)'
                   r'(?P<go>去|到|回)(?P<tail>[一-鿿]{2,6})[，,]'+PAUSE+r'(?:不[，,])?不是(?P=first)(?P=verb)[，,]是'
                   r'(?P<new>(?:我|你|他|她)(?:们|[爸妈哥姐弟妹]|爸爸|妈妈|哥哥|姐姐|弟弟|妹妹|朋友|同学|同事)?'
                   r'(?P=verb)(?P=object)(?P=go))(?P<suffix>(?:[，,。！].*)?)',text)
    if (m and not NEG.search(m['tail']) and not NUMBER.search(m['tail']) and ev.paired()
            and ev.agrees(*m.span('first'),OUT) and ev.agrees(*m.span('tail'),TRAIL) and ev.agrees(*m.span('new'),NEW)):
        return m['new']+m['tail']+m['suffix'],'retainedDestination'
    # Rescinding one proposal and retaining its topic. Neither a negative
    # imperative nor a conditional clause is inferred from a filler word.
    m=re.fullmatch(r'(?P<lead>(?:咱们|我们|那就|我|周末|下午|明天|今天|今晚|下周|要不|一起|打算|安排|准备|计划|想|就){1,6})'
                   r'(?P<go>去|来|一起)(?P<old>[一-鿿]{2,5})[，,。]'+PAUSE+
                   r'(?:算了|错了|说错了|我说错了)[，,](?P<new>(?:看|听|学|玩|逛|散|买|吃|游|骑|拍|赏|喝|练|打|唱|踢|爬|跑)[一-鿿]{1,5})'
                   r'(?P<suffix>(?:[，,。！].*)?)',text)
    if (m and not (NUMBER.search(m['old']+m['new']) or NEG.search(m['old']+m['new']))
            and ev.paired() and ev.agrees(*m.span('old'),OUT) and ev.agrees(*m.span('new'),NEW)):
        return m['lead']+m['go']+text[m.start('new'):],'retainedDirection'

# Retracing an incomplete phrase is different from switching between
# standalone alternatives separated by a comma. Require an interrupted
# stem plus a continuation or two aligned learned plans.
STEM=re.compile(r'(?P<base>[一-鿿]{2,11}?)(?P<first>[一-鿿]{1,3})'
                r'(?P<pause>[，,]?[呃嗯][，,]?)(?P<again>(?P=base))(?P<next>[一-鿿]{2,3})')
MEASURE=re.compile(r'(?P<old>[一二三四五六七八九十百两零0-9]{1,6}(?P<unit>元|块|点|时|分|岁|周|天|年|月|公里|公斤|小时))'
                   r'(?P<extra>(?P=old)(?P<last>[一二三四五六七八九两0-9](?:[分角毛秒刻月日天点]|[十百][一二三四五六七八九]?分)?|半|多|钟))'+END)
RUN=re.compile(r'(?P<discard>[一二三四五六七八九十百两]{1,3}呃)?'
               r'(?P<count>[一二三四五六七八九十百两]{1,3}(?:单|个|本|张|件|双|杯|幅|位|次|名|袋|盒|组|只|套|条|本|台|门))'
               r'(?P<head>[一-鿿])呃(?P<next>(?P=count)[一-鿿]{2,4})'+END)
DANGER=re.compile(r'[没不无否莫非谁别去来给要只得都跟和或也未已他她它我你您咱]|[一二三四五六七八九十百千万亿零〇两0-9]')
HEAR=re.compile(r'说(?:得|的|了|过)|称|讲的|叫作|原句|读音|读法|不一样|念|两个|各个|一点一点|一家一家|逐个|每个人都')
VERBS=r'(?:给|拿|拿着|看|选|用|选用|让|打开|换|换成|买|带|找|挑|借|把|往|放|放上|加|放在|就是|做|先做|准备|发|见)'
AFTER=r'(?:起|亮|开|做|用|留|看|放|挂|来|发|能|比较|来做|里面|过来|上去|装|安|拿|当|弄|当作|用于)'


def restarts(text, ev):
    for m in RUN.finditer(text):
        a,b=m.span()
        if (DANGER.search(m['head']) or re.search(r'分别|各|另|或者|包含|加上|一共|总共|两个|给|按|分开|两边',text[max(0,a-11):b+3])
                or not ev.paired((IMPLICIT,),.93,.52)
                or not ev.agrees(m.start('count'),m.end('head'),OUT,.84) or not ev.agrees(*m.span('next'),NEW,.76)):
            continue
        if m['discard'] and not ev.agrees(a,m.start('count')-1,OUT):continue
        return text[:a]+text[m.start('next'):],'measureRestart'
    matches=[]
    for m in STEM.finditer(text):
        a,b=m.span('base')
        start=m.start('again')
        base=m['base']
        part=m['first']
        if (DANGER.search(part) or FORK.search(text[max(0,a-8):m.end()+5])
                or re.search('和|又|还有|还是|分别|或者|以及|不是|另外|也|同时|还有|不对|两样|两种',text[m.end('again'):m.end()+5])
                or m['next'].startswith(part) or m['next'][0] in '或跟和又也无不没'):
            continue
        if (re.search(r'[。，,、！？；]$',text[:a]) and len(base)<3
                or re.fullmatch(r'(?:这个|那个|这|那|每个|还有|就是|可能|是|也|就|做|选|买|再|还有|要|准备|一[个套张本份])*',base)
                or re.search(r'[一两三四五六七八九十]呃$',text[:a])
                or ('嗯' in m['pause'] and ('，' in m['pause'] or ',' in m['pause']))
                or (re.search(r'[，,]',m['pause']) and not (len(base)>=4 and ('的' in base or base.startswith(('这几','那几')))))):
            continue
        if (ev.paired((IMPLICIT,REPEAT),.90,.51) and ev.agrees(a,m.end('first'),OUT,.78)
                and ev.agrees(start,m.end('again'),NEW,.79) and not re.search(r'[不没无别莫非]',base)):
            # The repeated anchor can be meaningful, e.g. "这几位".
            # Require a true parallel modifier or the beginning of a noun.
            if (len(base)>=3 or len(part)==2
                    or m['pause']=='呃' and not HEAR.search(part)):
                matches.append((a,start,'sharedStem'))
                continue
        # A broken compound can be completely inside a noun slot.
        # No list punctuation, no split of a bare predicate.
        if (m['pause']!='呃' or len(base)<2 or len(part)!=1
                or DANGER.search(base) or not re.search(VERBS+r'(?:这|那|这个|那个|个|一[个只台])?$',text[:a])
                or not re.match(AFTER,text[m.end('again')+1:])):
            continue
        old=base+part
        new=base+m['next'][0]
        if (old[-1]==new[-1] or re.search(r'后|前|上下|左右|里外|正反|大小|内外|开关|买卖|强弱|冷热|早晚|多少|好坏',old[-1]+new[-1])
                or HEAR.search(text[max(0,a-10):m.end()+4])
                or not (ev.editor.index.words.get(new[-2:],0)>0 or ev.editor.index.words.get(new,0)>0)):
            continue
        matches.append((a,start,'compoundRestart'))
    if len(matches)==1:
        a,b,k=matches[0]
        return text[:a]+text[b:],k
    if matches:return
    for m in MEASURE.finditer(text):
        left=text[:m.start()]
        unit,last=m['unit'],m['last']
        if (re.search(r'[零一二三四五六七八九十千万百两0-9]$|各|分别|从|总共|合计|一起|两个|一个是|按|每隔|再加|先后|一共|分开|或者',left[-15:])
                or re.match(r'[，,]?(?:再|还|也要|然后|两个|分别|还有|也有|另[一外]|各|加上|共计|一共|总共)',text[m.end():])
                or not ev.paired((IMPLICIT,),.95,.76) or not ev.agrees(*m.span('old'),OUT,.95)
                or not ev.agrees(*m.span('extra'),NEW,.83)):
            continue
        if unit in ('元','块'):
            if (len(m['old'])<3 or not re.fullmatch(r'[零一二三四五六七八九0-9][角毛]?',last)
                    or re.search('实际|报价|交易|刷卡|定价|标价|原价|收款|金额|定单|订单|预算|便宜了|找零|赔偿|发放|结算|清单|收了|售价|差价',text)):
                continue
        elif not re.fullmatch(r'半|钟|多|[一二三四五六七八九十0-9][分秒月日天刻]',last):continue
        return left+text[m.start('extra'):],'refinedMeasure'


def review(editor,text,result):
    if not (isinstance(text,str) and 5<=len(text)<=94 and hasattr(editor,'heads')
            and all(k in editor.heads.text for k in ('turn','dialog'))):
        return result
    from polish19 import LITERAL, CONTRAST, VERSIONS
    from textguard19 import NO_EDIT
    if (any(r.search(text) for r in (prior.RECORD, NO_EDIT, LITERAL, CONTRAST, VERSIONS, respect19.EXACT, literalspan19.EXACT))
            or result[1].get('verbatim') or result[1].get('reportedSpeech')
            or result[1].get('disputedIntent') or any(v and 'fallback' in k.lower() for k,v in result[1].items())):
        return result
    if (re.search(r'财务|核对收据|对账|收据|结算|报销|借据|流水|资金|账款|发票|记账|收款',text)
            and re.search(r'[一二三四五六七八九十百两0-9](?:块|元|点|分|百|万)',text)):
        return prior.keep(text) if result[0]!=text else result
    ev=Evidence(editor,text)
    checked=dropped(editor,text,result,ev)
    if checked[0]!=text or result[1].get('keepRecord'):return checked
    if RISK.search(text) or reported19.retain(text) or downstream19.hold(text):
        return checked
    if not re.search(r'呃|嗯|不对|说错|算了|记错|弄错|不是|错了|说反|等一下|等下|还是|([一二三四五六七八九十百零两0-9]{1,6}(?:块|元|点|时|分|周|岁|月|年|天|小时|公里|公斤))\1',text):
        return checked
    import amend19
    for fn in (explicit,restarts,amend19.propose):
        value=fn(text,ev)
        if not value:continue
        y,kind=value
        if (not prior.original(text,y) or any(m[0] not in text for m in BAD.finditer(y))
                or any(y.count(flag)!=text.count(flag) for flag in ('吗','？','?','没','未','别','无','禁止'))):
            continue
        return y,dict(explicitRevision=1,spontaneous=1,checkedArguments=1,planType=kind)
    return checked

