"""Narrow acoustic confirmation for a dropped Mandarin rhotic suffix.

A merged vowel is not a free-standing assertion and not a missing
multi-character phrase. Keep lexical 儿/二, quantities and names separate.
No changes to user edits or to an uncertain, already edited or marked turn.
"""
from dataclasses import dataclass
from statistics import median
import re
import numpy as np
from audio18 import CRITICAL,NAME_BEFORE,NAME_AFTER,NOISE,clean,review
from choices19 import OPEN,RISK,TITLE
from support19 import SENSITIVE
from phase19 import ORIGINAL,PHASES,audio_views
from tempo19 import balance
from qualifier19 import stretch
from listen19 import moment,waveform
from relisten19 import mute


ENDING=re.compile(r'(?:[一有差这那多少]点|[一这那]块|[里外上下左右前后这那]边|[一这那等]会|'
                  r'[大好坏小实]事|[这那件]事|[里外前后上下]面|[里外前后]头|哪|[在到往从去]这|[在到往从去]那)$')
GUARD=re.compile(
    r'名字|叫做|转述|台词|不要改|保持原样|指令|合同|照读|念成|听写|发给|说错|改口|改作|改成|改为|原话|'
    r'剂量|浓度|服用|药|签署|付款|收款|价格|零钱|几块|称呼|姓氏|命令|学校|小孩|人名|外号|昵称|艺名|网名|代号|小名|乳名|幼儿|二号|单价|货币|读音|对应的字|拼音|'
    r'儿化|尾音|语气词|店名|书名|公司名|保留|对话|原文|责任|认真听|更正|收回|不对|没说|应该说|核实')
NEAR=re.compile(
    r'[零〇二三四五六七八九十百千万亿两半元角分岁钟倍第]|小数|号楼|[幺贰俩]|没说|叫|姓|念|改|[小老阿]$')
AFTER=re.compile(r'[儿童女孙子科媳郎歌时月号钱块多几亿万千百十人成岁%点]|美金|人民币|小孩|左右|上下|开始|结束|之前|以后|以内|以外')
VIEWS=((400,425,1.,2700),(870,740,.94,3200),(1210,1320,1.,4300),
       (1740,1890,.86,2500),(2380,2090,.98,1500),(1250,1800,1.,1800),
       (750,1120,1.,3700),(2600,2700,1.,2900))


@dataclass(frozen=True)
class Site:
    index:int
    offset:int
    phrase:str
    result:str


def valid(text):
    return bool(OPEN.fullmatch(text) and not any(m.search(text) for m in (
        RISK,TITLE,NOISE,SENSITIVE,GUARD)) and re.fullmatch('[一-鿿]{6,90}',clean(text)))


def spelling(text,x,j,offset):
    a,b=x[:j],x[j:]
    if (min(len(a),len(b))<2 or not ENDING.search(a) or NEAR.search(a[-4:]+b[:2]) or
            AFTER.match(b) or NAME_BEFORE.search(a[-5:]) or NAME_AFTER.match(b[:4]) or
            '儿' in a[-3:]+b[:3] or x.count(x[j-2:j+2])!=1 or a[-1] in '这那哪' and b[0] in '些个种样里么边后'):
        return
    if a.endswith('一点') and re.search('下午|早上|凌晨|中午|时间|上午|晚上|明天|明早|大约|约在|约到|定在|开会|一点(?:见|走|到|出发|集合|开|准时|前|后|整|十分|多|半|过|上班|下班|来)',a[-9:]+b[:4]):
        return
    if a.endswith('一块') and (re.search('元|钱|贵|便宜|价|成本|买|卖|赚|交|每|涨|降|打折|优惠',x) or
                             b.startswith(('一','五','都要','还要','一斤','一张'))):
        return
    y=text[:offset]+'儿'+text[offset:]
    if (clean(y)!=a+'儿'+b or CRITICAL.findall(text)!=CRITICAL.findall(y)
            or NOISE.search(y) or SENSITIVE.search(y)):
        return
    return Site(j,offset,a[-1]+'儿'+b[0],y)


def detect(track,text):
    if not valid(text) or getattr(track,'simultaneous',None) is None:
        return
    x=clean(text)
    units,_,pairs=track.hypotheses(text)
    if len(units)!=len(x) or len(pairs)<.69*len(x):
        return
    er=track.alphabet.phones('儿')[0]
    options=[]
    ev=track.events
    for (i,f),(j,g) in zip(pairs,pairs[1:]):
        if i+1!=j or g-f!=2 or ev[f+1].phone!=er or ev[f+1].probability<.55:
            continue
        if (min(ev[f].probability,ev[g].probability)<.40 or
                text[units[i].end:units[j].start] not in ('','，',',') or
                max(ev[f+1].frame-ev[f].frame,ev[g].frame-ev[f+1].frame)>11 or
                np.max(track.simultaneous[ev[f].frame:ev[g].frame+1,:2])>.12):
            continue
        s=spelling(text,x,j,units[i].end)
        if s:
            options.append(s)
    if len(options)==1:
        return options[0]


def locate(track,text,s,plan):
    _,_,pairs=track.hypotheses(text)
    j=s.index
    indexes=dict(pairs)
    f=indexes.get(j-1)
    if f is None or indexes.get(j)!=f+2:
        return
    ev=track.events
    a,b,c=ev[f:f+3]
    if (b.phone!=track.alphabet.phones('儿')[0] or a.phone==b.phone or b.phone==c.phone
            or not 2<=c.frame-a.frame<=13 or getattr(track,'simultaneous',None) is None):
        return
    gain=track.likelihood(clean(s.result))
    prev=track.likelihood(clean(text))
    if gain is None or prev is None:
        return
    scale,pad,_=plan
    ticks=[round((moment(t)-pad)*scale/16)for t in (a,b,c)]
    return (*ticks,b.probability,gain-prev,np.max(track.simultaneous[a.frame:c.frame+1,:2]))


def bounds(rows,ms):
    ok=[row for row in rows if row]
    if len(rows)!=6 or len(ok)<5 or not rows[0]:
        return
    m=np.asarray(ok,dtype=float)
    if (not np.isfinite(m).all() or np.ptp(m[:,1])>145 or max(m[:,5])>.15 or
            median(m[:,3])<.75 or median(m[:,4])<1.15 or min(m[:,4])<-.8):
        return
    a,t,b=(round(float(median(seq)))for seq in m[:,:3].T)
    lo=a-60
    hi=min(t+75,b-16)
    if not (40<=t-a<=240 and 40<=b-t<=900 and min(lo,ms-hi)>hi-lo>=80):
        return
    return a,t,b,lo,hi


def crops(pcm,a,b):
    for n,(l,r,rate,pad) in enumerate(VIEWS):
        start=max(0,a-l)
        s=np.frombuffer(pcm,'<i2')[start*16:(b+r)*16]
        if n in (2,3,4,6):
            s=balance(s)
        if n>=4:
            v=stretch(s,max(0,a-start-42),b-start,.70 if n<6 else .55,215)
            if v is None:
                return
            s=v
        z=waveform(s,rate,pad)
        if not z:
            return
        yield z


def confirmed(s,hypotheses,parts):
    if (len(hypotheses)!=2 or len(parts)!=8 or any(NOISE.search(x) for x in (*parts,*hypotheses))):
        return
    u=s.phrase
    x=clean(s.result)
    wide=x[s.index-2:s.index+3]
    if x.count(u)!=1:
        return
    sides=[clean(t) for t in hypotheses]
    crops=[clean(t) for t in parts]
    broad=sum(t.count(wide)==1 for t in crops)
    prefix=sum(t.count(wide)==1 for t in sides)
    normal,slow=[sum(t.count(u)==1 for t in part)for part in (crops[:4],crops[4:])]
    longer=x[s.index-3:s.index+2] if s.index>=3 else wide
    left=sum(t.count(longer)==1 for t in crops)
    if (broad>=1 and ((prefix==2 and normal+slow>=1) or
                     (prefix and normal+slow>=2 and broad>=2) or
                     (normal+slow>=4 and broad>=3 and normal and slow) or
                     (normal+slow>=6 and left>=5 and normal and slow))):
        return prefix,normal+slow


def response(track,plan,low,high,phone):
    rate,pad,_=plan
    frames=np.arange(len(track.logp))
    tick=(frames//13*1000+frames%13*80-pad/16)*rate
    region=track.logp[(low<=tick)&(tick<high),phone]
    return float(np.exp(region.max())) if region.size else float('nan')


def isolated(scores):
    m=np.asarray(scores,dtype=float)
    if m.shape!=(3,6) or not np.isfinite(m).all():
        return False
    center,left,right=m
    return bool((center<.3).sum()>=5 and median(center)<.15 and
                min(median(left),median(right))>.55 and
                min(median(left-center),median(right-center))>.35)


def recheck(editor,rec,pcm,text,state,result):
    value,info=result
    if (value!=text or any(info.get(k) for k in ('accepted','manual','important','overlap',
            'presence','staleAudio','mismatch','spellingReview','incompleteCheck','hiddenSpeech','keepTerm',
            'weakWord','sameDraft','silent','protected','verbatim','keepFact','keepSpoken'))):
        return result
    track=state['track']
    s=detect(track,text)
    if not s:
        return result
    others=state.get('views')
    if not others:
        waves=list(audio_views(pcm))
        if len(waves)!=5:
            return result
        others=[track,*editor.shifted(rec.models,waves)]
    plans=(ORIGINAL,*PHASES)
    if len(others)!=len(plans):
        return result
    rows=[locate(t,text,s,p) for t,p in zip(others,plans)]
    timing=bounds(rows,len(pcm)//32)
    if not timing:
        return result
    a,t,b,lo,hi=timing
    packet=state.get('packet') or review(rec,pcm,initial=text)
    if packet['heard'][0]!=text:
        return result
    clips=list(crops(pcm,a,b))
    if len(set(clips))!=8:
        return result
    views=[rec.decode(z) for z in clips]
    log=dict(info,windows=info.get('windows',0)+len(views))
    confirm=confirmed(s,packet['heard'][1:],views)
    if not confirm:
        return text,log
    gain=[q[4] for q in rows if q]
    if median(gain)<1.5 and (min(gain)<.4 or confirm[1]<5 or not confirm[0] and confirm[1]<6):
        return text,log
    phone=track.alphabet.phones('儿')[0]
    scores=[]
    for shift in (0,lo-hi,hi-lo):
        source=mute(pcm,lo+shift,hi+shift)
        batch=[source,*audio_views(source)]
        if len(batch)!=6:
            return text,log
        altered=editor.shifted(rec.models,batch)
        scores.append([response(v,p,a-30,min(t+150,b+15),phone)
                       for v,p in zip(altered,plans)])
    if not isolated(scores):
        return text,log
    return s.result,dict(rhoticPatch=1,accepted=1,added=1,review=1,detected=1,
                         position=s.index,agreement=confirm[0],localVotes=confirm[1],
                         phaseVotes=sum(bool(row)for row in rows),maskPhases=6,
                         windows=log['windows'],reviewMs=[max(0,lo-140),min(len(pcm)//32,hi+155)])

