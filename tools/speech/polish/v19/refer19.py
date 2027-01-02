"""Constrained reference repair. Only copy a contiguous mention in another clause."""
from dataclasses import dataclass
from collections import Counter
import re
import numpy as np

from spans19 import positions,inputs,BREAKS
from phonetic13 import clean,HAN
from context18 import SPEAKER
from audio18 import LITERAL,NAME_AFTER,NAME_BEFORE,NOISE

EDGE=re.compile('['+re.escape(BREAKS)+']')
BLOCK=re.compile(r'各自|不同|不一样|两种|两个(?:都|词|名字|字|人|村|地方|概念)|都保留|照抄|别改|不改|原意|不是一个人|他俩不是|她俩不是|两个人物|两回事|原话|逐字|原封|'
                 r'保留原|必须保留|按原|不要动|原文|一字|照录|前者|后者|前半|后半|原样|谐音|音相同|同音|同名|读音|故意|'
                 r'区分|对比|对照|分别|搞混|弄混|拿错|别搞错|混淆|不等于|而非|而是|另外|另有|另一个|另一家|另一边|另一种|'
                 r'也叫|原名|旧名|改名|替代|别称|原来叫|旧版|现在叫|普通|通常叫|简称|全称|简称为|只称|缩写|小名|别名|简写|'
                 r'短的|短名|短称|只写|只说|只念|少写|少念|字面|拼音|写作|姓氏|我姓|他姓|她姓|收件人|联系人|人名|叫做|'
                 r'哪里一样|各有|两边|两处|一样的读法|也有个|两家|各是|其实是|叫作|不叫|说错|改口|我记错|口误|等一下|等等|'
                 r'不对|搞错|换成|改成|改为|不是说|先不要|不要改|不许|作废|更正|取消|算了|没决定|不确定|不发|别发|写错|'
                 r'一种是|并非|并不|对比|备用|两样|都叫|前面那|后面那|两套|有区别|不一样|比较一下|相比|同一组|对面那|隔壁那|'
                 r'备选|原先|分成|原先叫|第二个|同一个音|一个叫|一个是|那家叫|一个写|一边是|还是说|过去叫|本来叫|只用|不要合|混为|'
                 r'姓名|真实名字|外号|昵称|笔名|账号|存款|收款|金额|合同|验证码|身份证|银行卡|密码|敏感|药物|剂量|疾病|病历|'
                 r'同时|非要|也可以|可以叫|两个都|两本|两个字|当成|同样|有点像|有点类似|写的是|叫他|叫她|两样|都写|都记|'
                 r'http|[《》“”‘’「」『』"\'\\/@#\x60]',re.I)
PAIR=re.compile(r'早.{0,12}晚|上午.{0,15}下午|过去.{0,18}现在|以前.{0,14}现在|先前.{0,12}现在|左边.{0,12}右边|'
                r'东门.{0,18}西门|南门.{0,18}北门|小的.{0,15}大的|前面.{0,14}后面|旧的.{0,20}新的|'
                r'这[里边家个].{0,12}那[里边家个]|我说.{0,15}你说|有的.{0,15}有的|比.{1,9}(?:长|短|少|多|好)|'
                r'发给|转给|交给|寄给|交到|寄到|送给|写给|签署|授权|收件|联系[一-鿿]{2,3}(?:，|。)|她叫|他叫')
RISK=re.compile(r'朱|姓|先生|女士|老师|主任|教授|董事|医生|总监|警官|师傅|律师|经理|(?:小|老|阿)[张王林钱赵陈李刘孙邓杨周胡许吕吴马黄何罗郭蒋朱付高戴]|'
                r'不|勿|未|无|否|非要|没|别|取消|至少|除非|否则|申请|同意|发送|拒绝|提出|明天|今天|昨天|后天|'
                r'要求|允许|修改|已经|必须|同事|下午|上午|早上|明早|晚上|本周|下周|提醒|通知|就是|可能|'
                r'价格|支付|元钱|我|你|他|她|它|咱|谁|因为|他们|这样|那个|这个|为什么|所以|应该|时候|可以|不用|'
                r'一样|觉得|然后|才是|知道|似乎|已经|目前|注意|真的|怎么|看到|之前|之后|两个|一个|关于|其他|刚才|'
                r'[壹贰叁肆伍陆柒捌玖拾佰仟一二三四五六七八九十百千万零两亿〇]')
BAD_FIRST=set('了的得着吧吗么呀在从把给到被和去就用看跟说要会也很是让拿为能先来啦嗯呃')
BAD_LAST=set('了吧着的还啊吗嘛呢呀在是被和从给跟去把将对让用拿先就很要嗯呃')
COMMON=set('了得的个这那还有和是都就着又被对很会可以行去来把谁能好我你她他它在于从给向上中下后里要到做再呢啊呀人们也说把嘛为叫吗')
POSSIBLE=re.compile('这|那|刚|前面|上面|其中|也|再|继续|旁边|它|提到|里面|门口|刚才|怎么|刚刚|哪|下次|先|同事|上次|谁|'
                    '从|给我|得|试|一起|还要|看了|开张|回|进入|帮我|出来|结束|之后|最近|发给|刚好|怎么|恢复|入口|操作|'
                    '查|找|问|听|附件|联系|使用|就能|就可以|网上|在家就|了解|好不好|有没有|参加|怎么走|打开|报名|带我|准备|提过|好像|价格|才|去过|还没')
AGAINST=re.compile('更[多好大少小]|还有另|都有|的模板|另一|另外|用的是|两个|也要一份|再来一份|还有一|另做|各自|各有|换了|'
                   '分开|分别|另请|两边|对照|同时要|要两|放在一起|看起来|完全不同|对应|挨着|别弄错|两回事|两份|不是同|两个版本')


@dataclass(frozen=True)
class Reference:
    donor:tuple
    removed:tuple
    recipient:tuple
    mode:int
    confidence:float
    boundary:float
    score:float


def proposals(text,logits,index,start=0):
    kind,roles,bounds,width=positions('context',logits)
    mode=int(kind.argmax())
    if not mode or kind[mode]<-1. or not np.isfinite(logits).all():
        return []
    top=[np.argsort(-row)[:3].tolist() for row in bounds.T]
    pool=[]
    n=len(text)
    for a in top[0]:
        for d in top[3]:
            if not 2<=d-a<=14 or not HAN.fullmatch(text[a:d]):
                continue
            for i in top[4]:
                for j in top[5]:
                    if i<start or not 1<=j-i<=11 or not (j<a or i>d) or not HAN.fullmatch(text[i:j]):
                        continue
                    if not EDGE.search(text[min(d,j):max(a,i)]):
                        continue
                    missing=d-a-j+i
                    if (mode==1 and not 1<=missing<=8) or (mode==2 and missing):
                        continue
                    for l in range(a,d):
                        r=l+(missing if mode==1 else 1)
                        if r>d or l not in top[1] or r not in top[2]:
                            continue
                        k=i+l-a
                        if text[a:l]!=text[i:k] or text[r:d]!=text[k+(mode==2):j]:
                            continue
                        if mode==2 and (text[l]==text[k] or index.distance(text[l],text[k])!=0):
                            continue
                        at=(a,l,r,d,i,j)
                        probs=bounds[at,range(6)]
                        best=float(probs.mean())
                        if best< -2. or probs.min()<-6.:
                            continue
                        q=float(sum(roles[u:v,c].sum() for u,v,c in
                                [(a,l,1),(l,r,2),(r,d,3),(i,k,4),(k,j,5)]))
                        score=float(probs.sum())+.25*q+(.3*float(width[missing-1]) if mode==1 and missing>1 else 0.)
                        pool.append(Reference((a,d),(l,r),(i,j),mode,float(np.exp(kind[mode])),best,score))
    pool.sort(reverse=True,key=lambda z:z.score)
    return pool


def fractured(text,x,idx):
    """The break cuts a known two-character unit, leaving a weak loose end.
    A shorter term built from intact words is a plausible abbreviation.
    """
    a,d=x.donor
    i,j=x.recipient
    l,r=x.removed
    if (x.mode!=1 or min(l-a,d-r)<2 or d-a<6 or x.confidence<.995 or
            x.boundary<-.07 or not a<=l<r<=d or text.count(text[i:j])!=1):
        return False
    k=i+l-a
    freq=lambda pair:idx.words.get(pair,0)
    if freq(text[k-1:k+1])>=4:
        return False
    return ((freq(text[l-1:l+1])>=8 and freq(text[k-2:k])<5) or
            (freq(text[r-1:r+1])>=8 and freq(text[k:k+2])<5))


# An initial function word can belong to a complete noun ("在", "在线").
# Only with a clear break inside another known word and a technical noun
# ending may the syntax, rather than the individual character, decide.
TECHNICAL=re.compile(r'(?:系统|设备|工具|平台|程序|手册|软件|界面|仪器|终端|模型|装置|面板|模块|数据集|服务器|控制器|数据库|应用)$')
NOMINAL_ONSET=re.compile(r'在线|在职|在校|用户|用品|从业|把手|给水')
QUERY=re.compile(r'请(?:打开|查看|查找|介绍|讲解|展示|查询|搜索|列出|看看|解释)$')
PART=re.compile(r'零(?:部件|配件|件|售|食|星|散|基础)(?=[一-鿿])')


def repeated_zero(term,short):
    """Recognize a retained lexical 零. Never insert or remove any numeral."""
    m=PART.search(term)
    return bool(m and term.count('零')==short.count('零')==1 and
                m.start()==short.index('零')>=2 and term[:m.start()+1]==short[:m.start()+1]
                and TECHNICAL.search(term) and TECHNICAL.search(short))


def sensitive(text,x,idx):
    a,d=x.donor
    i,j=x.recipient
    term,word=text[a:d],text[i:j]
    if not RISK.search(term+word):
        return False
    if not fractured(text,x,idx):
        return True
    # In a repeated compound these two syllables are part of a noun.
    # A separate negative marker or a newly supplied negative still vetoes.
    l,r=x.removed
    if term.startswith('无线') and word.startswith('无线') and l>=a+2:
        term,word=term[2:],word[2:]
    if repeated_zero(term,word) and l>term.index('零')+a:
        term,word=term.replace('零',''),word.replace('零','')
    if '识别' in text[l:r]:
        term=term.replace('识别','')
    return bool(RISK.search(term+word))


def single(text,x,idx,semantic):
    a,d=x.donor
    l,r=x.removed
    i,j=x.recipient
    if (semantic is None or not fractured(text,x,idx) or a>i or
            re.search('选|买|叫|付|要换|订单|给谁|改用|请用|地址|款式|型号',text)):
        return False
    # Mask the interior character without showing the earlier mention.
    # The lexical model must predict it first by a clear margin on its own.
    model=semantic.load()
    row=model.encode(text[a:d])
    p=l-a
    token=row[1+p]
    if token<5:
        return False
    row[1+p]=4
    logits=model.predict([row])[0,p]
    return (int(logits.argmax())==token and
            float(logits[token]-np.partition(logits,-2)[-2])>3.8)


def eligible(text,x,idx):
    a,d=x.donor
    l,r=x.removed
    i,j=x.recipient
    term=text[a:d]
    word=text[i:j]
    add=text[l:r]
    n=len(word)
    between=text[min(d,j):max(a,i)]
    prefix=text[max(0,i-6):i]
    suffix=text[j:j+8]
    technical=bool(x.mode==1 and TECHNICAL.search(term) and TECHNICAL.search(word)
                   and fractured(text,x,idx) and l-a>=2)
    nominal=bool(technical and NOMINAL_ONSET.match(term) and word[:2]==term[:2]
                 and idx.words.get(term[:2],0)>=7)
    if (not 1<=len(between)<=130 or len(EDGE.findall(between))>8 or
            sensitive(text,x,idx) or NOISE.search(term)
            or NAME_BEFORE.search(prefix[-3:]) and not (technical and QUERY.search(prefix))
            or NAME_AFTER.match(suffix) or word[0] in BAD_FIRST and not nominal or word[-1] in BAD_LAST):
        return False
    if text.count(term)!=1 or term[0] in BAD_FIRST and not nominal or term[-1] in BAD_LAST:
        return False
    # Do not treat a complete predicate or coordinated term as a missing modifier.
    if x.mode==1 and (
            re.search('提示|还是|一直|出现|还在|处于|位于|原来是|已经|缺少|发现|包括|必须|还没|正在|的时候|是因为|要不要|打算|应该|所以|可以',term)
            or re.search('及其|并且|以及|和|与|或者|或是|还有|及|跟',add)
            or re.search('分别|各自|各有|并排|相邻|分属|旁边那|另一|那边那|共同|各在|还在旧|放在不同|原先的',between+suffix)
            or n==1 and (len(add)>6 or text[:i].endswith(('把','拿','让','用','将','选','给','那张')))):
        return False
    if x.mode==2:
        # A different, equally valid standalone spelling is not enough evidence.
        if (n<2 or x.confidence<.945 or x.boundary<-.72 or
                (n==2 and idx.words.get(word,0)>=6 and x.confidence<.9999)):
            return False
        if re.search('(?:叫|找|指|请|让|姓|给|同学|问|麻烦)$',prefix) and n<=3:
            return False
    else:
        if (x.confidence<.87 or x.boundary<-.66 or set(word)<=COMMON or
                add[0] in BAD_FIRST or add[-1] in BAD_LAST or len(term)<4):
            return False
        if (l==a or r==d):
            # Do not upgrade an ordinary compound into a longer proper name.
            if (n>1 or len(term)<5 or x.confidence<.992 or x.boundary<-.38
                    or text[:i].endswith(term) or suffix.startswith(term)):
                return False
        if (l-a>=2 and d-r>=2):
            if (AGAINST.search(text) or not (POSSIBLE.search(text) or re.search('哪儿|多久|多久能|多长|要有|怎么用|记得|用多久|还在|检修|维护',text)) or
                    text[d:d+1] in ('在','是','有','叫') and text[j:j+1]==text[d:d+1]):
                return False
            if x.confidence<.97 and len(add)<3:
                return False
        if text[i:j+len(add)]==term or text[max(i-len(add),0):j]==term:
            return False
        if len(word)>=3 and idx.words.get(word,0)>=6:
            return False
    return True


def blocked(text):
    # An isolated *opening* interjection cannot retract a preceding
    # proposition within this window. A later hesitation still vetoes.
    tested=re.sub(r'^(?:等一下|等等)[，, ]+(?=[一-鿿]{3,20}(?:怎么|在[哪几]|去[哪几]|能不能|有几|在哪儿))','',text)
    return bool(LITERAL.search(text) or BLOCK.search(tested) or SPEAKER.search(text) or PAIR.search(text))


def possible(text):
    """Avoid evaluating the new head for text without any recurring nontrivial glyph."""
    if len(text)<7 or not EDGE.search(text.strip(BREAKS)) or blocked(text):
        return False
    known=set()
    for clause in EDGE.split(text):
        group={c for c in clause if '一'<=c<='鿿' and c not in COMMON}
        if known&group:
            return True
        known.update(group)
    return False


def spelling(text,x,index,semantic,start):
    """Mask both spellings together. Neither may serve as a visible hint to the other."""
    a,d=x.donor
    l,r=x.removed
    i,j=x.recipient
    k=i+l-a
    if not (0<=l<len(text) and i<=k<j and r==l+1):
        return
    model=semantic.load()
    ids=model.encode(text)
    src,dst=ids[l+1],ids[k+1]
    if min(src,dst)<5 or src==dst:
        return
    ids[l+1]=ids[k+1]=4
    logit=model.predict([ids])[0]
    margin=[float(logit[p,src]-logit[p,dst]) for p in (l,k)]
    if min(margin)>.42 or max(margin)>3.6 and min(margin)>-.25:
        return x
    if max(margin)>=-1.25 or min(margin)>-2.1 or a<start:
        return
    # The other direction requires evidence from both contexts and is subject
    # to the same entity, name and quotation guards. Prior turns are read-only.
    inverse=Reference((i,j),(k,k+1),(a,d),2,x.confidence,x.boundary,x.score)
    if eligible(text,inverse,index):
        return inverse


def propose(text,logits,index,start=0,semantic=None):
    if not possible(text):
        return None
    candidates=proposals(text,logits,index,start)
    if not candidates or not eligible(text,candidates[0],index):
        return None
    def output(x):
        a,b=x.donor
        i,j=x.recipient
        return text[:i]+text[a:b]+text[j:]
    x=candidates[0]
    if any(v.score>x.score-1.6 and output(v)!=output(x) for v in candidates[1:]):
        return None
    if x.mode==1 and x.removed[1]-x.removed[0]==1 and not single(text,x,index,semantic):
        return None
    if x.mode==2 and semantic is not None:
        x=spelling(text,x,index,semantic,start)
        if x is None:
            return None
    y=output(x)
    if (text.count(text[slice(*x.donor)])!=1 or y.count(text[slice(*x.donor)])!=2 or
            text[:start]!=y[:start]):
        return None
    details=dict(referenceCopy=int(x.mode==1),referenceSpelling=int(x.mode==2),
                 referenceConfidence=round(x.confidence,5),referenceBoundary=round(x.boundary,3))
    if x.mode==1:
        details.update(textCharacters=len(y)-len(text),textRestored=1,textMulti=int(len(y)-len(text)>=2))
    return y[start:],details
