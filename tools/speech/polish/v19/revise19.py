"""Explicit correction preview. Parse a single self-repair, preserving the untouched tail."""
from dataclasses import dataclass
from collections import Counter
import re
import numpy as np
from delivery18 import KEEP,CONFLICT,CONTRAST,revise as original
from final18 import MEASURE,FRAME,PERSON,UNSETTLED
from audio18 import clean
from spans19 import positions, PUNCT, BREAKS
from context18 import SPEAKER
import resolve19 as syntax
import settle19 as adjudicate
import clauses19 as clauses
import scope19
import cadence19
import discourse19
import reframe19
import restate19
import layered19
import spoken19

QUOTE=re.compile(r'[“”"《》「」【】‘’『』〈〉\x27\x60]|照写|别改|不要改|逐句|全部留|(?<!保持)原样|当时.{0,3}说|引用|台词|转述|原句|'
                 r'不要整理|听写|原样复述|照着念|故意|例子|举例|念给|习题|演示|练习(?!册|本)|照着读|原封|说过的|你刚才说|他说的|她说的|'
                 r'他说过|她说过|当时说|上次说|录音里|对话中|有人说|人家说|要是我说|假如我说|如果我说|上面那句|'
                 r'两种说法|两个选项|都行|两个都|后面也|前面也|都写|都记|两个都|任一个|都可以|全留下|原来的也')
WAIT=re.compile(r'还没定|没决定|没想好|也行|也可以|都可以|也不错|不确定|拿不定|拿不准|待定|再说吧|商量|你选|任选|先别|暂时|你看呢|你觉得|'
                r'哪一?个.{0,4}[好呢吧呀啊]|还得问|等我确定|等通知|再决定|问问|两者|备选|或者|还是说|如果不对|'
                r'万一不对|说错了也|说错了就|你说错|他(?:也|又|刚才)?说错|她说错|没(?:有)?说错|不对劲|还不能确定|'
                r'等.*再定|再考虑|再想想[。！,，]?$|等.{0,7}确认再|先不[改换选]|打个比方|是不是|是吗|怎么选|可以吗')
RISK=re.compile(r'https?|[:：@\\/#￥$%]|订单|银行卡|收款|支付|价钱|价格|报价|申请|撤销|删除|转发|签署|投资|授权|汇款|'
                r'转账|付款|取消|批准|病历|医嘱|药|密码|验证码|口令|账户|账号|证件|身份证|门禁|车牌|密钥|编[码号]|'
                r'手机号|金额|总额|账单|退款|定金|利率|合同|收据|实名|真名|签名|人名|收件人|收件地址|拨打|紧急|'
                r'(?<!用词)不准|不许|禁止|不得|必须|不能|千万|不可|毫[克升]|血压|剂量|元钱|块钱|万[元块]|美元|人民币|'
                r'[零一二三四五六七八九\d]{5,}|[零一二三四五六七八九十百千万两\d]+[块元]|发给|发到|邮件|微信|发群|群发|发送|'
                r'执行|停机|关机|开机|关掉|打开|关上|设置|开通|下单|解锁|房号|门牌|转交给')
END=re.compile(r'[，,。；;！？?!\n]')
FILL='啊呀嗯呃哦诶哎哟噢唉欸唔哈'
SLIP=re.compile(r'(?:我|刚才?|刚刚|又|给|一下|嘴|把[一-鿿]{1,6}){0,4}(?:说|讲|念|弄|搞|读|写|记|算|指|报|打|看|想|数|叫|听)'
                r'(?:的|得|成|了|给)?(?:错|反|混|岔|颠倒|多了|少了|串|快了|早了|晚了|不对|不准)|'
                r'我?嘴[瓢快]|口误|笔误|更正|纠正|顺序反了|颠倒了|改口|我改主意|我改变主意|'
                r'我(?:再|来)?改一?下|准确[地点]?说|确切地说|收回[上刚前那这]|上[一句条]+作废|前面[那一条句]+作废|'
                r'用词不准|[多少漏](?:说|算|报|看|念|写)了|我刚说的不算|我?忘了算|我刚才说的不算|[我这]这?嘴[啊呀，,]|刚接到通知|刚收到通知|拿错了|传达错|'
                r'重(?:新)?(?:说|来|讲|念)|从头说|前面说的不算|刚才那句不对|又确认了|没说清|没说明白|看错了|说成.{1,7}了')
FINAL=re.compile(r'(?:最终|最后)(?:决定|定在|确定|还|就|选|要|决定选|改成|定|说定|一共|确认|用|改为)|决定[选用定]|就这么定')
MARKER=re.compile(r'不对|等一?下|等等|等一等|等会|停一下|算了|不行|改一?下|改成|改为|换成|改到|错了|不是|刚才|不好意思|'
                  r'对不起|抱歉|准确|更正|口误|作废|最后|最终|改主意|说反|说错|我重|再说一遍|我收回|不不|'
                  r'我刚说|最新|弄反了|调整为|应该说|换一下|'
                  r'(?:[，,。;；]|['+FILL+r'])不(?=[，,。;；\s])')
FURTHER=re.compile(r'(?:[，,。；;]|^)(?:['+FILL+r']+[，,。；;]?)*(?:不对|等下|再等|等等|等会|等一|不行|再换|重来|我说错|'
                   r'我收回|算了|改成|改为|(?:这个|那个|这也|这又|也)?不行|还是(?:用|换|按|改|选|买|去|定)|又不对|最终|最后(?:选|就|定|决定|改|要))')
CONDITION=re.compile('要是|假如|如果|除非|万一|否则|只有|才会|才能|只要|虽然|因为|所以|然后|另外|但是|需要|所有|全部|同时|还有|顺便|必须|一定要')
NEG=re.compile('不|没|禁止|别|莫|未|无|不要|取消|严禁|拒绝|不得|勿')
UNSAFE_JOIN=re.compile('(?:给给|去去|在在|来来|他她|她他|你他|你她|我她|我他|了了|改改|走走走|叫叫|买买|用用|的的|'
                       r'我你|你我|我[小老阿][一-鿿]|我我们|我他们|是是|定在在|拿拿|要要|又再再|用改成|是换成|让让|再才|'
                       r'(?:把|要|在|到|改成|拿|给|放|去|用|了|换成|让我|想要|告诉|就|对|是|有|从|先|我|他|你|她)[，,。；;][，,。；;])')
MODAL=re.compile(r'如果|要是|可能|也许|大概|大约|将近|一定|估计|必须|不一定|应该|千万|能否|只好|暂时|先不|等到|至少|至多|提前|目前|之后|之前|以前|以后')
FRAMEWORD=re.compile(r'预订|约在|改到|打算|安排|寄到|换到|印在|送到|放到|点份|买|坐|改|要|选|印|写|拿|订|送|交|放|吃|喝|去|带|找|加|住|走|给|用|到|来|等|接|开|打|往|叫|穿|去|订|留|是|住|挑')
LEADER=re.compile(r'(?:[，,。；;、\s]|['+FILL+r']|那个|等一?下|等等|先等等|停一下|等会儿|抱歉|不好意思|对不起)*')

def protected(text,*,local=False):
    return (not 5<=len(text)<=256 or QUOTE.search(text) or discourse19.protected(text) or scope19.protect(text) or clauses.protected(text) or KEEP.search(re.sub(
            r'(分辨率|地点|时间|尺寸|其他|其余|格式|字号|颜色|大小|间距|宽度|高度|样式|款式|背景|图标|比例)保持原样(?=[，,。;；！!]|$)','',text)) or CONTRAST.search(text)
            or WAIT.search(re.sub('(?:先别|暂时)','',text) if local else text) or SPEAKER.search(text) or adjudicate.ATTRIBUTION.search(text))


def strength(link):
    """Slip, correction or mere hesitation. Reject ordinary negation and delay."""
    compact=link.strip(PUNCT)
    core=compact.lstrip(FILL).lstrip(PUNCT)
    if not core or re.search(r'不对劲|不对吗|没说错|并不是|不是说|你说|他说|她说|如果|要是|万一|有可能|不好说|是不是',link):
        return 0
    if re.fullmatch(r'(?:最终|最后|还是|那就|换一下|应该说)',core):
        return 1
    if SLIP.search(core) and not re.search('没[有]?说错|也没|不是我|别说|不是说|不算错|如果|假如',core):
        return 3
    if re.match(r'(?:(?:也|又)?不对|不是|不不+|不|错了|改一?下|改成|改为|换成|改到|算了|重来|换一下|准确点说)'
                r'(?:[，,。;；、\s]|$|[啊了哦呀]|应该是|还是|换成|改成|改为|是|我想|就|再)',core):
        # "A，不是B" explicitly rejects B. A comma (or an explicit repair)
        # has to separate a freestanding negation from the corrected value.
        if re.fullmatch('不|不是',core) and link[-1:] not in PUNCT:
            return 0
        return 2
    if re.match('(?:改成|换成|改为).{1,12}[，,。；;].*(?:最终|最后|等等)',core):
        return 2
    if re.match(r'(?:等一?下|等一等|等等|等会儿?|算了|不行|稍等|对不起|不好意思|抱歉|停一下)(?:[，,。；;\s]|$|我|是|还是|应该)',core):
        return 1
    return 0


@dataclass(frozen=True)
class Edit:
    at:tuple
    probability:float
    boundary:float
    quality:float


def decode(text,scores):
    """Enumerate coherent boundaries on the learned edit lattice. Keep uncertainty explicit."""
    if not np.isfinite(scores).all():
        return []
    kind,labels,pointer,_=positions('revision',scores)
    if kind[0]>-.85:
        return []
    opts=[[(int(i),float(z[i])) for i in np.argsort(-z)[:3] if z[i]>=-5.8] for z in pointer.T]
    # Sum log role scores for a whole segment without allocating a mask per candidate.
    costs=np.vstack([np.zeros((1,6)),labels.cumsum(0)])
    result=[]
    for q,qv in opts[2]:
        for u,uv in opts[3]:
            if not 0<q<u<len(text) or u-q>48:
                continue
            if not strength(text[q:u]) and not (q+1==u and text[q] in PUNCT):
                continue
            for p,pv in opts[0]:
                for e,ev in opts[1]:
                    if not 0<=p<e<=q or e-p>36 or q-e>16 or text[p] in PUNCT or text[e-1] in PUNCT:
                        continue
                    mode=1+int(e<q)
                    conf=float(np.exp(kind[mode]))
                    if conf<.65:
                        continue
                    for v,vv in opts[4]:
                        if not u<v<=len(text) or v-u>42 or text[u] in PUNCT:
                            continue
                        edges=pv+ev+qv+uv+vv
                        if edges<-4.2:
                            continue
                        at=(p,e,q,u,v)
                        role=sum(costs[b,j]-costs[a,j] for j,(a,b) in
                                 enumerate(zip((0,*at),(*at,len(text)))))
                        adj=edges+.25*float(role)+.8*float(kind[mode])
                        result.append(Edit(at,conf,edges/5,adj))
    return sorted(result,key=lambda v:-v.quality)


def parallel(a,b):
    if not a or not b:
        return False
    if a[0]==b[0] or a[-1]==b[-1] and a[-1] not in '的了吧呢嘛啊':
        return True
    first=list(MEASURE.finditer(a))
    second=list(MEASURE.finditer(b))
    if first and len(first)==len(second) and all(v.lastgroup==w.lastgroup for v,w in zip(first,second)):
        return True
    if set(FRAMEWORD.findall(a))&set(FRAMEWORD.findall(b)):
        return True
    if len(a)>=2 and len(a)==len(b) and sum(c==d for c,d in zip(a,b))>=len(a)-1:
        return True
    return False


def disciplined(text,out):
    if not out.strip() or len(out)>len(text) or CONFLICT.search(out):
        return False
    if any(out.count(m)>text.count(m) for m in ('不要','别','不能','只能','必须','禁止','未','没有','不许')):
        return False
    if any(m[0] not in text for m in UNSAFE_JOIN.finditer(out)):
        return False
    if any(m[0] not in text for m in re.finditer(r'(.{2,6})\1|[，,。；;][，,。；;]',out)):
        return False
    return True


def render(text,proposal):
    p,e,q,u,v=proposal.at
    intro=text[:p]
    old=text[p:e]
    move=text[e:q]
    link=text[q:u]
    new=text[u:v]
    tail=text[v:]
    weight=strength(link)
    if (move and proposal.probability>.79 and proposal.boundary>-.16 and len(move)<21 and
            not NEG.search(old+new) and not END.search(new+old) and not syntax.LIMIT.search(move)
            and link.strip(PUNCT) in ('改','换','改成','更正为') and old[0]==new[0] and
            re.fullmatch(r'(?:[，,。；;嗯呃哦啊]|\s|那个|呃那个)*(?:我)?刚(?:刚)?(?:接到|收到|看了|看到)(?:新|最新的?)?(?:通知|公告|消息)',move)):
        return syntax.decorate(intro,old,'',move+link,new,tail)
    if (proposal.probability>.9 and proposal.boundary>-.1 and syntax.qualifier(move+link[:1])
            and not syntax.LIMIT.search(move) and weight==3 and MEASURE.fullmatch(old) and MEASURE.fullmatch(new)):
        return syntax.decorate(intro,old,'',move+link,new,tail)
    if (move and proposal.probability>.985 and proposal.boundary>-.35 and
            not RISK.search(text) and not syntax.STAGE.search(tail) and not UNSETTLED.search(tail)):
        why=syntax.trailing_choice(intro,old,move,link,new,tail)
        if why and disciplined(text,why):
            return why
    if not link.strip(PUNCT) or not weight:
        return
    if not move and proposal.probability>=.96 and proposal.boundary>-.35 and not END.search(old+new):
        new=adjudicate.inherit(old,new,intro)
    a,b=clean(old),clean(new)
    b=b.rstrip('吧呢啊呀')
    if (not a or not b or a==b or e==p or not weight or RISK.search(text) or
            re.search('[A-Za-z]',old+move+link+new) or re.search('[?？!！]',old+move+link+new) or
            text[q] not in PUNCT and not (weight==3 and len(clean(link))>=3)):
        return
    if (syntax.STAGE.search(tail) or FURTHER.search(tail[:42]) or UNSETTLED.search(tail[:42]) or
            FURTHER.search(new[1:]) or re.search('等一?下|又不对|算了|重来|我说错|口误|最后决定|最终',new)):
        return
    certain=proposal.probability>.97 and proposal.boundary>-.36
    if certain and weight==3 and syntax.swap(old,new,link) and not move:
        return intro+new+tail
    if certain and not move:
        phrase=syntax.complete(intro,old,new)
        if phrase and weight==3 and not NEG.search(old+new):
            return phrase+tail
        phrase=syntax.before_after(old,new,link)
        if phrase:
            return intro+phrase+tail
        phrase=syntax.quantities(intro,old,link,new,move)
        if phrase:
            return intro+phrase+tail
        shared=syntax.shared(old,new)
        if shared:
            a=a[:-len(shared)]
            old=old[:-len(shared)]
            move=shared
    if proposal.probability>.915 and proposal.boundary>-.25 and weight==3 and not END.search(old+new):
        candidate=adjudicate.carried(old,new)
        if candidate!=new and not candidate.endswith(move or ' '):
            if (not move or len(move)<=8 and not END.search(move)) and not NEG.search(old+new+move):
                new=candidate
                b=clean(new)
        if old.startswith('是') and not new.startswith('是') and link.endswith('是') and old[-2:]==new[-2:]:
            new='是'+new
            b=clean(new)
    if syntax.unsafe(intro,old,move,link,new,tail):
        return
    if (len(a)>17 or END.search(old+move)) and not (
            weight==3 and (Counter(a)==Counter(b) or a[:3]==b[:3] or '作废' in link)):
        return
    for marker in (MODAL,CONDITION):
        if marker.findall(a)!=marker.findall(b):
            return
    if NEG.findall(a)!=NEG.findall(b):
        return
    inspect=re.sub('没说明白|没说清楚|没说清|没讲明白|没讲清楚','',link)
    if (re.search(r'不要|别|不是|不能|没|千万|收回|当时|没错|才行|只有|还得|才对|下次|之前|之后|不吃|不在|再去|不方便',inspect)
            and not re.fullmatch(r'[，,。；;、\s啊呀嗯呃哦诶哎哟噢唉欸]*不是[，,。；;、\s]*(?:是|应该是)?',link)):
        return
    if re.search(r'因为|所以|但是|还有|同时|要是|不确定|不记得|不清楚|的话|如果|万一|不一定|只能|不许|必须',link):
        return
    if move and (re.search(r'[，。！？；、,\n]|[没别未不]|虽然|如果|因为|一定|得先|而且|然后|先去',move)
                 or move in b or len(move)>11 or re.search('[，。！？；,\n]',new)):
        return
    if (len(a)>6 and len(b)<len(a)*.42 or len(a)>=4 and len(b)>len(a)*2.5 or
            len(a)==1 and len(b)>6 or len(a)>len(b)+5 and not move):
        return
    symmetric=parallel(a,b)
    if b.startswith('最') and b.endswith(a) and re.search('底下|上面|下边',intro):
        return
    if intro.endswith('过完') and a[:2]==b[:2] and '当天' in b and '当天' not in a:
        intro=intro[:-2]
    if not move and len(b)>len(a) and b.startswith(a) and a[-1] in '放到选学看做':
        return
    relation=bool(re.search('是|给|到|让|把|拿|用|要|写|选|叫|找|订|买|去|吃|加|放|住|定|在|带|换|做|借|倒|成|约|点|请|喝|为|向|往|调|杯|份|把',intro[-3:]))
    if (weight==2 and certain and a in ('放大','缩小','加深','减轻','加快','减慢','拉长','缩短') and
            re.fullmatch('(?:放大|缩小|加深|减轻|加快|减慢|拉长|缩短)一?点儿?',b)):
        relation=True
        symmetric=True
    if not symmetric and not relation and weight<3 and not (
            certain and weight>=2 and abs(len(a)-len(b))<=1 and len(a)>=2 and not move
            and link.strip(PUNCT).lstrip(FILL) in ('改成','换成','改为','改一下')):
        return
    if (weight==1 and certain and relation and len(a)==len(b) and 2<=len(a)<=5 and
            re.search('还是(?:按.+)?[用选定穿拿买]|最终(?:选|要|定|用)|最后决定',link)
            and not NEG.search(link) and not move):
        weight=2
    if weight==1 and (not symmetric or proposal.probability<.96 or proposal.boundary<-.27):
        return
    if not symmetric and (proposal.probability<.945 or proposal.boundary<-.36 or abs(len(a)-len(b))>3):
        return
    if proposal.probability<.83 or proposal.boundary<-.56:
        return
    if '的' in a and a.endswith('的')!=b.endswith('的') and (not move and len(a)>2 and len(b)<len(a)):
        return
    # Do not delete the shared object in "订三张车票，改成四张" or a shared predicate.
    if not move:
        for m in MEASURE.finditer(a):
            if m.end()==len(a):
                continue
            head=m[0]
            if any(z.lastgroup==m.lastgroup and not b[z.end():] for z in MEASURE.finditer(b)):
                return
    if re.search(r'把[一-鿿]{0,2}$',intro) and old.endswith('了') and not FRAMEWORD.search(new):
        return
    if re.search(r'我|你|他|她|咱',intro[-1:]) and not PERSON.match(a) and (
            PERSON.match(b) or re.match('[小老阿][一-鿿]',b)):
        return
    for exp in (r'把',r'让',r'叫',r'因',r'趁',r'别',r'只能',r'我想',r'要求',r'每'):
        if intro.endswith(exp) and (b.startswith(exp) or a.startswith(exp)):
            return
    out=syntax.decorate(intro,old,move,link,new,tail)
    if (not out or not disciplined(text,out) or len(clean(out))<2 or
            re.search(r'(?:[，,；;]|^)(?:应该是|才对|应该说|是说|等一?下)[，,。；;]',out)):
        return
    return out


def propose(text,scores):
    if protected(text) or RISK.search(text) or not (MARKER.search(text) or SLIP.search(text)):
        return
    kind,_,ptr,_=positions('revision',scores)
    confidence=float(np.exp(kind.max()))
    at=tuple(int(i) for i in ptr.argmax(0))
    mode=int(kind.argmax())
    boundary=float(ptr.max(0).mean())
    supported=reframe19.complete(text,at,confidence,boundary) if mode else None
    if supported and disciplined(text,supported) and cadence19.intact(text,supported):
        return supported,dict(explicitRevision=1,learnedRepair=1,frameComplete=1,
                              revisionConfidence=round(confidence,5),revisionBoundary=round(boundary,3))
    if mode and mode==1+int(at[1]!=at[2]):
        for validate in (scope19.slot,clauses.modifiers,clauses.parallel,clauses.reason):
            y=validate(text,at,confidence,boundary)
            if y and disciplined(text,y) and adjudicate.maintain(text,y) and clauses.maintain(text,y):
                return y,dict(explicitRevision=1,learnedRepair=1,clause=validate.__name__,
                              multiStage=int(validate!=clauses.reason),reasonKept=int(validate==clauses.reason),
                              revisionConfidence=round(confidence,5),revisionBoundary=round(boundary,3))
        staged=adjudicate.stage(text,at,confidence,boundary)
        if staged:
            y,role=staged
            if disciplined(text,y) and adjudicate.maintain(text,y):
                return y,dict(explicitRevision=1,learnedRepair=1,reasonKept=int(role=='reason'),
                              multiStage=int(role=='stage'),revisionConfidence=round(confidence,5),
                              revisionBoundary=round(boundary,3))
    edits=decode(text,scores)
    if not edits:
        return
    primary=edits[0]
    y=render(text,primary)
    if y is None or not disciplined(text,y):
        return
    for variant in edits[1:]:
        if variant.quality<primary.quality-1.6:
            break
        value=render(text,variant)
        if value and value!=y:
            return
    # A surname described inside an explicit repair is not a second name.
    if re.search('姓.{0,3}错|姓.{0,3}说反',text):
        return
    refined=syntax.cleanup(text,y)
    if disciplined(text,refined):
        y=refined
    p,e,q,u,v=primary.at
    return y,dict(explicitRevision=1,learnedRepair=1,
                  doubleSwap=int(syntax.swap(text[p:e],text[u:v],text[q:u])),
                  reasonKept=int(bool(e<q and END.search(text[e:q]) and text[e:q].strip(PUNCT) in y)),
                  revisionConfidence=round(primary.probability,5),revisionBoundary=round(primary.boundary,3))


def inherited(text,out):
    if out!=text and disciplined(text,out):
        keep=syntax.legacy(text,out)
        if keep and disciplined(text,keep):
            return keep


def select(text,prior,learned):
    if protected(text):
        return text
    keep=inherited(text,prior)
    if (learned and cadence19.intact(text,learned[0]) and scope19.allows(text,learned[0]) and clauses.maintain(text,learned[0]) and adjudicate.maintain(text,learned[0]) and
            (learned[1].get('frameComplete') or adjudicate.choose(text,keep,learned))):
        return learned[0]
    if keep and scope19.allows(text,keep) and clauses.maintain(text,keep) and adjudicate.maintain(text,keep):
        return keep
    return text


def parse(editor,text):
    if not isinstance(text,str):
        raise TypeError('Expected a text draft')
    if not RISK.search(text) and not protected(text,local=True):
        exact=restate19.located(editor,text)
        if exact:
            target=exact[0]
            if (disciplined(text,target) and scope19.allows(text,target) and cadence19.intact(text,target)
                    and adjudicate.maintain(text,target) and clauses.maintain(text,target)):
                return exact
    if protected(text):
        return text,dict(revisionDeferred=1)
    if not RISK.search(text):
        specific=spoken19.solve(editor,text)
        if specific:
            target,info=specific
            if (disciplined(text,target) and scope19.allows(text,target) and cadence19.intact(text,target) and
                    adjudicate.maintain(text,target) and clauses.maintain(text,target)):
                return target,info
        bundle=layered19.propose(editor,text,revise)
        if bundle:
            target,info=bundle
            if (target and disciplined(text,target) and scope19.allows(text,target)
                    and cadence19.intact(text,target) and adjudicate.maintain(text,target)
                    and clauses.maintain(text,target)):
                return target,dict(explicitRevision=1,learnedRepair=1,**info)
            return text,dict(revisionDeferred=1,incompleteBundle=1)
    prior,trace=original(editor,text)
    learned=None
    if len(text)<=94 and not RISK.search(text) and (MARKER.search(text) or SLIP.search(text)):
        learned=propose(text,editor.score('revision',text))
    out=select(text,prior,learned)
    if not RISK.search(text):
        full=discourse19.anchor(text)
        if (full and full!=out and disciplined(text,full) and scope19.allows(text,full) and
                adjudicate.maintain(text,full) and clauses.maintain(text,full) and cadence19.intact(text,full)):
            return full,dict(explicitRevision=1,sharedArgument=1)
    if out!=text:
        info=learned[1] if learned and learned[0]==out else trace
        complete=cadence19.reason(text,out)
        if (complete!=out and disciplined(text,complete) and scope19.allows(text,complete)
                and cadence19.intact(text,complete)):
            return complete,dict(info,reasonRestored=1)
        if cadence19.intact(text,out):
            return out,info
    assisted=None if RISK.search(text) else cadence19.restore(editor,text,propose,disciplined,protected)
    if assisted:
        return assisted
    if not RISK.search(text):
        residual=layered19.reconsider(editor,text) or restate19.reconstruct(editor,text)
        if residual:
            target=residual[0]
            if (disciplined(text,target) and scope19.allows(text,target) and cadence19.intact(text,target)
                    and adjudicate.maintain(text,target) and clauses.maintain(text,target)):
                return residual
    return text,dict(revisionDeferred=1)

def revise(editor,text):
    if not isinstance(text,str):
        raise TypeError('Expected a text draft')
    if spoken19.QUOTED.search(text):
        return text,dict(revisionDeferred=1,reported=1)
    if spoken19.MISTAKE.search(text):
        return text,dict(revisionDeferred=1,spokenTime=1)
    value,stats=parse(editor,text)
    if text!=value:
        compact=spoken19.tidy(text,value)
        if (compact!=value and disciplined(text,compact) and scope19.allows(text,compact)
                and cadence19.intact(text,compact) and adjudicate.maintain(text,compact)
                and clauses.maintain(text,compact)):
            value=compact
    if spoken19.reject(text,value):
        return text,dict(revisionDeferred=1,unresolvedScope=1)
    return value,stats

