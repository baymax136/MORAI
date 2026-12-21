"""Selective restoration of compressed particles and quiet sentence edges.

A shifted decode is a proposal, never a vote from an independent speaker.
The disputed time interval must be visible before any variant is requested.
An edit must be the only textual difference across whole utterances, survive
cutting and disappear when the corresponding audio is suppressed.
"""
from dataclasses import dataclass
import re
import numpy as np
from audio18 import clean,LITERAL,NOISE
from listen19 import moment
from support19 import SENSITIVE
from weakword19 import STAKES
from relisten19 import mute
from collections import Counter
import retake19 as take

@dataclass(frozen=True)
class Zone:
    place:str
    i:int
    j:int
    lo:int
    hi:int
    quality:float
    peaks:tuple
    side:float
    energy:tuple
    ms:int

def zones(track,pcm,text):
    x=clean(text)
    if not (4<=len(x)<=78 and re.fullmatch(r'[一-鿿，,。！？?!、 ]+',text)
            and 980<=len(pcm)//32<=17100 and track is not None and track.events
            and getattr(track,'simultaneous',None) is not None):
        return
    u,_,path=track.hypotheses(text)
    n=len(x)
    if len(u)!=n or len(path)<max(3,.68*n):
        return
    route=dict(path)
    frames=track.events
    strength=len(path)/n
    raw=None
    ms=len(pcm)//32
    for (a,l),(b,r) in zip([(-1,-1),*path],[*path,(n,len(frames))]):
        i=a+1
        gap=b-i
        if gap>2 or r-l>7:
            continue
        lo=moment(frames[l])//16 if l>=0 else 0
        hi=moment(frames[r])//16 if b<n else ms
        dur=hi-lo
        peaks=frames[l+1:r]
        confidence=max([v.probability for v in peaks]or[0.])
        if i==0 and b<n and b in route and route.get(b+1)==r+1 and strength>=.75:
            if not 420+70*gap<=dur<=1230 or frames[r].probability<.52:continue
            place='start'
        elif b==n and gap<=1 and i>=3 and strength>=.73:
            if not (750+gap*235<=dur<=2670 and confidence>.28 and len(peaks)>=gap+1):continue
            place='end'
        elif 1<=i<=b<n and gap==1 and dur<=360 and len(peaks)==1 and strength>.78:
            token=track.alphabet.names[peaks[0].phone]
            if (token not in ('jiang','yang','niang','zhang','zhe','zhei')
                    or peaks[0].probability>=.62 or x[i] not in '家将讲酱像相样那这张真'):continue
            place='fast'
        elif 2<=i<b<=n-2 and 650<=dur<=1380 and gap==1 and len(peaks)<=2:
            if min(frames[l].probability,frames[r].probability)<.48:continue
            if x[i] not in '的得地了在是就个给着跟和呢' or not peaks or confidence>.56:continue
            place='mid'
        else:continue
        start=lo+(75 if i else 0)
        end=hi-(85 if b<n else 0)
        s=track.simultaneous[max(0,start//80):min(len(track.simultaneous),end//80+1),:2]
        if not len(s) or not np.isfinite(s).all():continue
        side=float(s.max())
        if side>(.84 if place in ('start','end') else .28):continue
        if raw is None:
            samples=np.frombuffer(pcm,'<i2').astype('f')
            samples=samples[:len(samples)//320*320].reshape(-1,320)
            rms=np.sqrt((samples*samples).mean(1))
            norm=float(np.percentile(rms,85))
            if norm<25: return
            raw=rms/norm
        roi=raw[start//20:max(start//20+1,end//20)]
        if not len(roi):continue
        low,mid,high=np.quantile(roi,[.19,.50,.80])
        if place=='start' and (mid<.48 or low<.2 or high<.65):continue
        if place=='end' and (high<.42 or mid<.125 or low<.018):continue
        if place=='mid' and (high<.4 or mid<.21 or low<.088):continue
        if place=='fast' and mid<.29:continue
        yield Zone(place,i,b,lo,hi,strength,tuple(peaks),side,(low,mid,high),ms)

# Allow only bounded discourse functions. The acoustics supply the actual
# string. A speaker, negation, degree, date, amount or command is never
# inferred from the surrounding topic.
OPEN=re.compile(r'你好|您好|喂你好|喂您好|大家好|各位好|请问|那个|然后|所以|就是|那个就是')
CLOSE=re.compile(r'(?:你|您|大家)?(?:知道|明白|懂)(?:了)?吗|(?:你|您)看|是吧|对吧|对不对|是不是|是不是啊')
INNER=re.compile(r'然后|那个|就是|就是说|比如说?|这个|一下|一些|给大家|跟大家|和大家|给大伙|跟大伙|和大伙')
BLOCK=re.compile(r'替我|提醒|请他|付款|发票|价格|费用|需要确认|本人|收货|入账|电话|地址|门牌|名字|姓名|账户|背书|'
                 r'支付|下单|发给|转给|条件|批准|处方|血压|授权|批准|承诺|声明|老实说|下令|取消|事故|告诉他|告诉她|'
                 r'接线|借款|危害|紧急|字面|转述|念一遍|别改|对照|保留|原意|写的是|不要写|说错|指令|改成')
BARRIERS=('accepted','protected','overlap','presence','hiddenSpeech','staleAudio','mismatch','silent',
          'spellingReview','incompleteCheck','sameDraft','keepTerm','important','keepRestart','keepRecord',
          'keepSpeaker','keepIdentity','keepLiteral','clockReview','junctionReview')
NUMBER=re.compile('[一二三四五六七八九十百千万亿两零]+')
HAN=re.compile('[一-鿿]{2,5}')


def propose(x,y,p):
    if p.place=='start':
        if not y.endswith(x):return
        word=y[:-len(x)]
        if OPEN.fullmatch(word):return word
        return
    if p.place=='end':
        if not y.startswith(x):return
        word=y[len(x):]
        if CLOSE.fullmatch(word):return word
        return
    if not (y.startswith(x[:p.i]) and y.endswith(x[p.j:])):return
    word=y[p.i:-(len(x)-p.j)]
    if p.place=='fast':
        if word in ('这样','那样','这样的','那样的','这样子','那样子'):return word
    elif INNER.fullmatch(word):
        return word


def edge(word,place):
    return place in ('start','end') and word in ('你好','您好','喂你好','喂您好','大家好','各位好','请问')


def verified(x,p,word,track):
    if word in x or not HAN.fullmatch(word) or p.side>.68:
        return False
    matches=track.alphabet.phones(word)
    aligned=any(v.probability>.53 and v.phone in matches for v in p.peaks)
    if p.place=='end':
        # Do not append a second, independent question. A trailing echo
        # needs one anchored syllable and at least one anchored neighbour.
        return (aligned and len(word)>=3 and p.quality>=.82 and p.hi-p.lo>=230+135*len(word)
                and p.hi-p.lo<=2450 and not re.search(r'(?:吗|吗啊|么|吧|是不是|对不对|知道)$',x))
    if p.place=='start':
        if p.j or p.quality<.83 or p.hi>1050 or min(p.energy)<.27:return False
        return edge(word,p.place) or (aligned and p.side<.23)
    if p.place=='fast':
        # Mandarin zhe-yang and na-yang can contract into one syllable.
        # Refuse possessives, verbs of speech and plausible household counts.
        token=track.alphabet.names[p.peaks[0].phone]
        contracted={'这样':('jiang','zhang','zhe','zhei'),'那样':('niang','yang')}
        before=x[:p.i]
        after=x[p.j:]
        following=re.match(r'就|子就|才|的话|也就|可以|比较|差不多|就能|都|挺|会|做|安排',after)
        if not (p.quality>=.82 and token in contracted[word[:2]] and following
                and x[p.i] in '家讲将酱那这' and p.side<.16):return False
        if re.search(r'店|商家|住户|村|门口|上门|走访|家庭|房|厂家|老家|单位|机构|公司|学校|客户|几家|户人家|人家说|人家的|请客|菜|食品|吃|买|卖|烹',x):
            return False
        if x[p.i]=='家':
            people=re.search(r'(?:几|[二三四五六七八九十百千两])多?个?人$',before)
            explicit=re.search(r'(?:人[数员]|同学|老师|学生|员工|参加|个?人到场|成员|选手|来宾|座位|人参加|同事|人参与)',x)
            return bool(people and explicit and re.search(r'个人',after))
        return (before.endswith(('大概','差不多','按','照','像','就','先','按照'))
                and not re.match('将|讲',x[p.i]))
    if p.place=='mid':
        if p.side>.17 or p.hi-p.lo<260+125*len(word) or p.quality<.73:return False
        if word.endswith(('大家','大伙')):
            return bool(x[p.i] in '的得地在给跟和' and re.match(r'开|讲|演示|分享|做|介绍|唱|表演|示范|表述|说',x[p.j:])
                        and re.search(r'咱们|我们|各位|大家|集体|全体',x[:p.i])
                        and not re.search(r'[不没未别无莫非]|个人|只[能给]|给谁|发言|钱|购买|通知|代表|代替|传达|奖品|发放',x))
        return aligned and x[p.i] in word
    return False


def surface(track,text,x,p,word,peers):
    if p.place=='start':
        if not edge(word,p.place) and not all(s.startswith(word+'，') for s in peers):
            return
        if sum(s.startswith((word+'，',word+',')) for s in peers)<2:return
        return word+'，'+text
    if p.place=='end':
        if not text.endswith(('。','，',',')) or text[-2] in '，,。！？?! ':return
        if sum(s.endswith((word+'？',word+'?')) and re.search(r'[，,。]'+word+r'[？?]$',s) is not None for s in peers)<2:
            return
        return text[:-1]+'，'+word+'？'
    units=track.alphabet.split(text)
    a,b=units[p.i].start,units[p.j-1].end
    if b-a!=1 or text[a-1] in '。！？?!、' or text[b] in '。！？?!、':return
    local=text[a-2:a]+word+text[b:b+2]
    if sum(local in s for s in peers)<2:return
    return text[:a]+word+text[b:]


def supports(x,y,p,word):
    if p.place=='start':return y.startswith(word+x[:3])
    if p.place=='end':return y.endswith(x[-3:]+word)
    return x[p.i-2:p.i]+word+x[p.j:p.j+2] in y


def proof(rec,pcm,x,p,word):
    """Move both boundaries, then remove only the disputed audio."""
    votes=set()
    for margin,plan in take.CROPS[p.place]:
        a=max(0,p.lo-margin)
        b=min(p.ms,p.hi+margin)
        raw=pcm[32*a:32*b]
        if raw==pcm:continue
        sample=take.render(raw,plan)
        if sample and supports(x,clean(rec.mandarin(sample)),p,word):votes.add((a,b))
        if len(votes)>=2:break
    if len(votes)<2:return False
    left=p.lo+(45 if p.place!='start' else 0)
    right=p.hi-(45 if p.place!='end' else 0)
    if right-left<52:return False
    removed=mute(pcm,left,right)
    for plan in (take.LOCAL,take.EDGE):
        muted=take.render(removed,plan)
        if not muted:return False
        y=clean(rec.mandarin(muted))
        if word in y or len(y)<max(3,len(x)*.52):return False
    return True


def prefix_uncertain(rec,x,p,pcm,info):
    """Flag a disagreement between an inserted conjunction and the first
    noun. The word boundary is unresolved, so never output either option."""
    if (p.place!='start' or p.j==0 or info.get('manual') or not 1<=p.j<=2
            or p.quality<.77 or len(x)-p.j<6 or p.energy[1]<.60):
        return
    cues=Counter()
    for plan in (take.GAIN,take.BASS,take.SHORT,take.EDGE):
        variant=take.render(pcm,plan)
        if not variant:continue
        y=clean(rec.mandarin(variant))
        m=OPEN.match(y)
        if m and m[0] not in x and len(y)>=len(x)+1 and y.endswith(x[-4:]):
            cues[m[0]]+=1
    if len(cues)!=1:return
    cue,count=cues.most_common(1)[0]
    if count<3:return
    for context,plan in ((720,take.LOCAL),(1150,take.BASS)):
        raw=pcm[:(p.hi+context)*32]
        if raw==pcm or not clean(rec.mandarin(take.render(raw,plan))).startswith(cue):return
    neg=take.render(mute(pcm,0,p.hi-45),take.LOCAL)
    if not neg or cue in clean(rec.mandarin(neg)):return
    return dict(info,manual=1,review=1,detected=1,gapReview=1,possibleMulti=1,
                uncertainStart=1,voiceCheck=1,variantVotes=count,reviewMs=[0,min(p.ms,p.hi+380)])


def review(rec,text,state,info):
    if (not hasattr(rec,'mandarin') or not state or any(info.get(k) for k in BARRIERS)
            or ((info.get('manual') or info.get('reviewMs')) and not info.get('uncertainWord'))
            or len(text)>110 or any(v.search(text) for v in (LITERAL,NOISE,SENSITIVE,STAKES,BLOCK))):
        return
    pcm=state.get('pcm')
    track=state.get('track')
    if not pcm or track is None:return
    x=clean(text)
    choices=list(zones(track,pcm,text))
    if len(choices)!=1:return
    region=choices[0]
    if info.get('uncertainWord'):
        times=info.get('reviewMs')
        if region.place!='mid' or not times or not times[0]<=region.lo<region.hi<=times[1]:return
    if region.place=='start' and region.j:
        warning=prefix_uncertain(rec,x,region,pcm,info)
        return (text,warning) if warning else None
    options={}
    hits=Counter()
    for step,plan in enumerate(take.FRAMES[region.place]):
        variant=take.render(pcm,plan)
        if not variant:continue
        raw=rec.mandarin(variant)
        other=clean(raw)
        proposal=propose(x,other,region)
        if proposal:
            options.setdefault(proposal,[]).append(raw)
            hits[proposal]+=1
        # No late majority can undo an ambiguous first half.
        if step==2 and not hits:return
    if len(hits)!=1:return
    word,total=hits.most_common(1)[0]
    if total<4 or not verified(x,region,word,track):return
    value=surface(track,text,x,region,word,options[word])
    if not value:return
    if not proof(rec,pcm,x,region,word):return
    trace={k:v for k,v in info.items() if k not in ('manual','gapReview','uncertainWord','restart','keepSpoken','unfinished','dropped','proposed')}
    trace.update(accepted=1,review=1,detected=1,possibleMulti=1,voiceCheck=1,
                 added=len(clean(value))-len(x),acousticRecovery=1,acousticKind=region.place,
                 wholeViews=total,localChecks=2,mutedChecks=2,
                 reviewMs=[max(0,region.lo-270),min(region.ms,region.hi+270)])
    return value,trace

