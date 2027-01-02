"""Recheck short, high-confidence disagreements on a single active voice.

Two other whole-wave readings may propose a word. They cannot prove it.
The ranker can only reject a proposal. Require an isolated, strong acoustic
path on different time bases and free local decodes of the disputed phrase.
"""
import re
from dataclasses import dataclass
import numpy as np

from audio18 import clean,NOISE,LITERAL,CRITICAL
from choices19 import OPEN,RISK,TITLE,PERSON,choices,describe
from support19 import SENSITIVE,UNCERTAIN
from agreement19 import LIMIT
from phase19 import PHASES,audio_views
from listen19 import moment,waveform
import preference19

SCOPE=re.compile('开户|签约|贷款|买卖|授权|申请|恢复原样|逐字|照抄|照写|别改|原字|原话|原句|保留|货款|账单|凭证|保密|'
                 '型号|厂牌|译名|验证码|合同|电话|联系人|签证|车票|快递|资料|订票|用量|药|手术|投票|态度|更改|指令|'
                 '别动|发送|删掉|删除|取消|撤销|按下|设置|登录|密码|下单|成交|退款|账户|支付|金额|汇款|通知|执行|'
                 '我重说|请问|说错|我收回|不对|算了|改成|换成|地名|姓名|人名|[《》“”‘’「」『』:：；;\\n]')
SLOT=re.compile(r'他|她|它|我|你|谁|您|们|咱|自己|这里|那里|这个|那个|这些|那些|某|这|那|就|才|都|要|能|敢|愿|也|给|'
                r'还|又|更|太|再|已|该|应|可|会|得|让|几|何|多少|却|去|来|想|过|称|单|新|旧|真|假|很|不|非|没|无|'
                r'先|后|只|曾|早|晚|今|前|左右|上|下|第|最|年|月|日|点|时|分|秒|期|号|元|钱|款|金|千|岁|个|比|'
                r'从|如果|等|找|开|关|停|回|进|出|买|卖|收|送|发|缩|放|交|改|调|加|减|带|叫|借|付|取|换|儿|哪|'
                r'的|地|得|吗|吧|啊|呀|呃|嗯|嘛|呢|了|着|[零一二三四五六七八九十百千万亿两〇半]')
ENTITY=re.compile(r'名字|名叫|地名|单位叫|牌子|品牌|称作|叫做|姓|村|镇|街|路口|公路|医院|大学|小学|中学|学校|学院|广场|园区|'
                  r'车站|小区|集团|中心|公司|酒店|地铁|商品|研究所|省|市|县|老师|主任|小[一-鿿]|老[一-鿿]|阿[一-鿿]')
PROTECTED=re.compile(r'否|未|莫|勿|别|非|除非|除了|始终|绝|是否|若|如|一定|应该|要求|建议|同意|批准|基本|只有|可以|禁止|至少|至多|必须|拒绝|反对|没|不|无')
VIEWS=((1420,1590,1.,5600),(1930,1140,1.031,6660),(2210,2370,.944,4760),(3050,3750,.974,3760))


@dataclass(frozen=True)
class Seed:
    a:int
    b:int
    phone:int
    center:int
    confidence:float


def plausible(alpha,left,right,phone):
    # A frequent word crossing one of the disputed boundaries is necessary.
    # This reverse index contains only the fixed public pronunciation table.
    if not hasattr(alpha,'joint'):
        joint={}
        for c,v in alpha.mapping.items():
            if v and not SLOT.search(c):
                joint.setdefault(v[0],[]).append(c)
        alpha.joint=joint
    get=alpha.index.words.get
    return any(max(get(left+c,0),get(c+right,0),get(left+c+right,0))>=9
               for c in alpha.joint.get(phone,()))


def locate(track,text):
    if (not OPEN.fullmatch(text) or any(p.search(text) for p in
            (SCOPE,NOISE,LITERAL,RISK,SENSITIVE,LIMIT))):
        return
    x=clean(text)
    units,_,pairs=track.hypotheses(text)
    if not (7<=len(x)<=90 and len(units)==len(x) and len(pairs)>=.78*len(x)):
        return
    side=getattr(track,'simultaneous',None)
    for (i,j),(k,h) in zip(pairs,pairs[1:]):
        if h-j!=2 or k-i not in (1,2):
            continue
        events=track.events[j:h+1]
        u,event,v=events
        if (min(u.probability,v.probability)<.70 or event.probability<.79 or
                v.frame-u.frame>10 or any(t.number for t in units[i:k+1]) or
                side is not None and np.max(side[max(0,u.frame-2):v.frame+3,:2])>.68):
            continue
        a=i+1
        if (SLOT.search(x[a:k]) or ENTITY.search(x[max(0,i-3):k+4]) or
                PROTECTED.search(x[max(0,i-1):k+2]) or PERSON.search(x[:a]) or
                text[units[i].end:units[k].start]!=x[a:k] or
                not plausible(track.alphabet,x[i],x[k],event.phone)):
            continue
        yield Seed(a,k,event.phone,moment(event)//16,event.probability)


def licensed(track,seed,z):
    if z.votes!=2 or (z.a,z.b)!=(seed.a,seed.b) or len(z.word)!=1 or z.boundary:
        return False
    a,b,c=z.a,z.b,z.c
    left,right=z.y[:a],z.y[c:]
    if (min(z.left,z.right)<1 or z.left+z.right<7 or z.confidence<.75 or
            SLOT.search(z.prev+z.word) or z.word in left[-1:]+right[:1] or
            SCOPE.search(z.y) or CRITICAL.findall(z.x)!=CRITICAL.findall(z.y) or
            any(p.search(z.y[max(a-4,0):c+4]) for p in (TITLE,ENTITY)) or
            any(p.search(z.y[max(a-2,0):c+2]) for p in (UNCERTAIN,PROTECTED)) or
            z.prev and track.alphabet.phones(z.prev)==track.alphabet.phones(z.word)):
        return False
    # Resolve a word surrounded by stable text, never an arbitrary occurrence.
    short=z.x[a-1:b+1]
    phrase=z.y[a-1:c+1]
    if z.x.count(short)!=1 or z.y.count(phrase)!=1 or phrase in z.x:
        return False
    if re.search(r'(.{1,4})\1',z.y[max(0,a-3):c+3]):
        return False
    return track.alphabet.phones(z.word)==(seed.phone,)


def candidate(state,v,replace):
    matrix=preference19.predict(state,np.asarray([v]))
    rank=float(preference19.scores(matrix)[0])
    worst=float(matrix[:,0,0].max())
    good=(rank>=.62 and worst<=.23 and v[19]>=.18 and v[52]==1 and v[53]>=.69
          and v[57]>=.1 and v[69]>=.7 and v[-1]>=.5 and v[-2]>=0.
          and (not replace or v[19]>=.44 and v[-4]>=.2))
    return rank,worst,bool(good)


def corroborate(tracks,z,seed):
    a=z.a
    matches=strong=0
    gains=[]
    for tr,(rate,pad,_) in zip(tracks,((1.,0,False),*PHASES),strict=True):
        lo=tr.likelihood(z.x)
        hi=tr.likelihood(z.y)
        if lo is None or hi is None:
            return
        gains.append(hi-lo)
        path=dict(tr.hypotheses(z.y)[2])
        mark=path.get(a)
        if mark is None or mark<1 or path.get(a-1)!=mark-1 or path.get(a+1)!=mark+1:
            continue
        event=tr.events[mark]
        ms=(moment(event)-pad)*rate/16
        if event.phone!=seed.phone or abs(ms-seed.center)>130:
            continue
        matches+=int(event.probability>=.54)
        strong+=int(event.probability>=.78)
    return matches,strong,sum(t>=1. for t in gains),float(np.median(gains))


def windows(pcm,center):
    x=np.frombuffer(pcm,'<i2')
    for l,r,rate,pad in VIEWS:
        clip=waveform(x[max(0,center-l)*16:(center+r)*16],rate,pad)
        if clip is not None:
            yield clip


def evidence(z,outputs):
    phrase=z.y[z.a-1:z.c+1]
    old=z.x[z.a-1:z.b+1]
    hits=conflict=0
    for text in outputs:
        plain=clean(text)
        if (NOISE.search(text) or SCOPE.search(text) or len(plain)>86
                or plain.count(phrase)>1 or old in plain):
            conflict+=1
        elif phrase in plain:
            a=plain.index(phrase)
            if PROTECTED.search(plain[max(0,a-1):a+4]):
                conflict+=1
            else:
                hits+=1
    return hits,conflict


def verify(editor,track,text,seeds,pcm,rec,heard,tracks):
    state=editor.heads.choice
    if state is None or not seeds:
        return
    pool=[(s,z) for z in choices(text,heard) for s in seeds if licensed(track,s,z)]
    if len(pool)!=1:
        return
    seed,z=pool[0]
    v=describe(editor,track,z)
    if v is None:
        return
    score,worst,good=candidate(state,v,bool(z.prev))
    if not good:
        return
    if not tracks:
        clips=list(audio_views(pcm))
        if len(clips)!=len(PHASES):
            return
        tracks=[track,*editor.shifted(rec.models,clips)]
    if len(tracks)!=len(PHASES)+1:
        return
    checks=corroborate(tracks,z,seed)
    if not checks:
        return
    matches,strong,wins,delta=checks
    if matches<4 or strong<2 or wins<2 or delta<.35:
        return
    clips=list(windows(pcm,seed.center))
    if len(clips)!=len(VIEWS):
        return
    readings=[rec.decode(wave) for wave in clips]
    hits,conflict=evidence(z,readings)
    if hits<3 or conflict:
        return
    trace=dict(dualPass=1,rank=round(score,4),acousticVotes=matches,
               localHits=hits,windows=len(clips),
               reviewMs=[max(0,seed.center-280),min(len(pcm)//32,seed.center+320)])
    if matches>=5 and strong>=3 and wins>=5 and delta>=2.:
        if z.prev:
            # A well-formed word must not turn into a more popular neighbour
            # on an unstable final consonant. All phase offsets and all
            # independently cut phrases must agree about a real word pair.
            from lexical19 import frequency,attested
            common=min(frequency(editor,z.x,z.a),frequency(editor,z.y,z.a))>=5
            if (common and not attested(z.x,z.y,z.a,z.c,'') and
                    (matches!=len(tracks) or hits!=len(VIEWS) or wins!=len(tracks))):
                return text,dict(trace,manual=1,rankReview=1,otherReading=1)
        return z.out,dict(trace,verifiedWord=1,rankConfirmed=1,
                          accepted=int(z.c>z.b),added=z.c-z.b)
    if not z.prev and hits==len(VIEWS) and score>=.78:
        # Stable local decodes with inconsistent peaks warrant a time
        # marker only. The unverified candidate never leaves this function.
        return text,dict(trace,manual=1,rankReview=1)

