"""Find a second, stable sequence of syllables the draft did not explain.

With simultaneous voices there may be no safe way to interleave the two
sentences. Compute a review interval only. Do not turn phonetic predictions
into a transcript, or expose the identity or words of another speaker.
"""
from dataclasses import dataclass
import re
import numpy as np
from collections import Counter
from alignment19 import LATIN
from listen19 import moment,waveform
from audio18 import clean,HAN,NOISE,NAME_BEFORE,NAME_AFTER
from support19 import SENSITIVE
from edges19 import clean_wave
from tempo19 import balance
from phase19 import ORIGINAL,PHASES


@dataclass(frozen=True)
class Interval:
    source:int
    first:int
    stop:int
    extra:int
    units:tuple
    quality:float


def uncovered(track,view,text,ms):
    units,_,path=track.hypotheses(text)
    if not 4<=len(units)<=135 or len(path)<max(3,len(units)*.25):
        return
    rate,pad,_=(ORIGINAL,*PHASES)[view]
    def clock(e):
        return min(ms,max(0,round((moment(e)-pad)*rate/16)))
    boundaries=[(-1,-1),*path,(len(units),len(track.events))]
    for (l,a),(r,b) in zip(boundaries,boundaries[1:]):
        extra=b-a-r+l
        if extra<2 or not 4<=b-a<=36:
            continue
        if any(u.number or u.phone in (LATIN,-1) for u in units[max(0,l):r+1]):
            continue
        observed=[(e.phone,clock(e),e.probability) for e in track.events[a+1:b]]
        if any(p==LATIN for p,t,q in observed) or len(set(p for p,t,q in observed))<2:
            continue
        duration=observed[-1][1]-observed[0][1]
        if not 60*(b-a-2)<=duration<=max(1600,420*len(observed)):
            continue
        # A pronunciation split (one written character with several events)
        # has much less evidence than a stretch with several distinct phones.
        yield Interval(view,l+1,r,extra,tuple(observed),
                       sum(q for p,t,q in observed)/len(observed))


def stable(case,other):
    """Monotone local support under a small clock drift. Match each event once."""
    low=0
    out=[]
    for k,(p,t,q) in enumerate(case.units):
        for j in range(low,len(other.units)):
            ph,at,prob=other.units[j]
            if at>t+190:
                break
            if p==ph and abs(at-t)<=190 and min(q,prob)>.25:
                out.append(k)
                low=j+1
                break
    return out


def evidence(tracks,text,ms):
    if len(tracks)!=len(PHASES)+1:
        return
    bank=[v for i,tr in enumerate(tracks) for v in uncovered(tr,i,text,ms)]
    acknowledged=tracks[0].alphabet.phones(text)
    for current in bank:
        a,b=current.units[0][1],current.units[-1][1]
        hit=Counter()
        support={}
        for peer in bank:
            if (current.source==peer.source or peer.units[0][1]>b-40 or
                    peer.units[-1][1]<a+40):
                continue
            positions=stable(current,peer)
            if len(positions)<3:
                continue
            prev=support.get(peer.source,())
            if len(positions)>len(prev):
                support[peer.source]=positions
        if not support:
            continue
        for positions in support.values():
            hit.update(positions)
        points=sorted(hit)
        # Avoid repeating the ASR's neighbouring material, e.g. a stutter.
        phones=tuple(current.units[k][0] for k in points)
        if any(phones==acknowledged[i:i+len(phones)] for i in range(len(acknowledged)-len(phones)+1)):
            continue
        times=[current.units[k][1] for k in points]
        quality=sum(current.units[k][2] for k in points)/len(points)
        start,end=times[0],times[-1]
        yield dict(lo=start,hi=end,votes=1+len(support),
                   primary=int(not current.source or 0 in support),
                   span=len(points),strong=sum(z>=2 for z in hit.values()),
                   dense=sum(z>=3 for z in hit.values()),distinct=len(set(phones)),
                   quality=round(quality,3),mean=round(current.quality,3),
                   extra=current.extra,competing=current.stop-current.first,
                   covered=points[-1]-points[0]+1,pauses=max(t-s for s,t in zip(times,times[1:])),
                   phones=phones)


def locate(tracks,text,ms):
    ranked=[]
    for z in evidence(tracks,text,ms):
        n=z['span']
        if (n<3 or z['distinct']<3 or z['quality']<.65 or z['mean']<.57 or
                z['hi']-z['lo']<175 or z['pauses']>730 or
                n<.64*z['covered'] or z['strong']<3 and n<5):
            continue
        if z['extra']<3 and not (n>=4 and z['dense']>=4 and z['votes']>=5 and z['quality']>.85):
            continue
        if n==3 and z['dense']<3:
            continue
        ranked.append((z['strong']+n+z['primary']+z['quality'],z))
    if ranked:
        return max(ranked,key=lambda x:x[0])[1]


def check(tracks,text,ms):
    event=locate(tracks,text,ms)
    if event:
        return dict(manual=1,detected=1,possibleMulti=1,presence=1,
                    acousticVotes=event['votes'],persistentPhones=event['span'],
                    reviewMs=[max(0,event['lo']-280),min(ms,event['hi']+350)])


# A separate, opt-in listen-back caption. Never used in the draft, as
# context for other sentences, in the editor or to determine acceptance.
RISK=re.compile(r'[零〇一二三四五六七八九十百千万亿两几\d％%]|周[日末]|年|元|钱|号|'
                r'删除|发送|发给|请|取消|转账|密码|地址|执行|用药|先生|女士|老师|'
                r'可以吗|未必|并非|不|没|别|勿|甭|否|从未|改成|可能|是否|要不要|叫做')
# Only a fragment, never a complete assertion. A single isolated negation
# in any nearby reading disqualifies the quote.
NEGATIVE=re.compile('[没不别勿甭否]|从未|并非|禁止')
PLANS=((120,240,1.),(300,340,.958),(50,160,1.024),(450,550,1.),(188,265,1.),
       (250,480,.932),(580,830,1.),(220,315,1.046),(800,1060,1.),(1580,1400,.98))


def pieces(src,lo,hi):
    x=np.frombuffer(src,'<i2')
    for n,(l,r,rate) in enumerate(PLANS):
        y=x[max(0,lo-l)*16:(hi+r)*16]
        if n==4:
            y=clean_wave(y)
        if n in (3,5):
            y=balance(y)
        if n==7:
            y=y.astype('f')
            p=y-np.r_[y[0],y[:-1]]*.91
            y=np.clip(np.rint(p*min(6,18000/max(np.percentile(abs(p),99.92),1))),
                      -32766,32766).astype('<i2')
        v=waveform(y,rate,5344+(n%4)*1200)
        if v is not None:
            yield v


# The two voices are unordered. A pronoun and an abrupt restart with
# another first-person subject can indicate two simultaneous fragments.
# Reject that concatenation before ranking shorter, intact candidates.
SECOND_SUBJECT=re.compile(
    r'(?:咱们?|[我你他她您]们?)(?:[一-鿿]{1,9})(?:咱们?|[我你他她您]们?)(?:觉[得着]|认为|看|来|说|想|这边|希望|要|自己|是)'
    r'|.{2,}(?<!因为)(?<!所以)(?<!但是)(?:我觉得|我认为|我想说|我这边|你觉得|您看|我来说|听我说)(?:.{0,3})$')
UNFINISHED=re.compile(r'^(?:们|这个的|了的)|(?:我|你|他|她|您|有的|在这|其实是|说的是|就把|跟着就|的话就|在那|那么就|还是得|要是|那就|接下来要)$')


def near_original(t,main,outputs):
    """Avoid attributing an alternate reading of the main line to a new voice.

    Require an actual continuation of the same left context or its mirror
    image. Repeated words alone do not prove that the two speakers agree.
    """
    if not t or not main:
        return False
    def aligned(target,script,heard):
        left,found,_=heard.partition(target)
        if not found or len(left)<3:
            return False
        edge=left[-3:]+target[:1]
        offset=script.find(edge)
        while offset!=-1:
            start=offset+3
            for n in range(max(3,len(t)-2),len(t)+3):
                candidate=script[start:start+n]
                if len(candidate)==n and candidate.endswith(target[-2:]):
                    return True
            offset=script.find(edge,offset+1)
        return False
    matches=0
    for raw in outputs:
        y=clean(raw)
        if aligned(t,main,y) or aligned(t[::-1],main[::-1],y[::-1]):
            matches+=1
    return matches>=2


def single_clause(phrase,heard,minimum):
    """Do not join across a stop, even if normalization removes it."""
    return (not SECOND_SUBJECT.search(phrase) and not UNFINISHED.search(phrase)
            and sum(phrase in s for s in heard)>=minimum)


def permitted(t,*,short_question=False):
    return (isinstance(t,str) and (4 if short_question else 5)<=len(t)<=14 and len(set(t))>=4 and
            HAN.fullmatch(t) and not SECOND_SUBJECT.search(t) and not UNFINISHED.search(t) and not (RISK.search(t) or SENSITIVE.search(t) or
                                     NAME_BEFORE.search(t) or NAME_AFTER.search(t)))


def corroborate(tracks,text,lo,hi,heard,local=None):
    """Use untouched local ASR fragments only, never a phonetic reconstruction."""
    if (len(tracks)!=len(PHASES)+1 or len(heard)!=len(PLANS) or SENSITIVE.search(text)
            or any(not v or len(v)>95 or NOISE.search(v) or NEGATIVE.search(v) for v in heard)):
        return
    base=clean(text)
    bank=Counter()
    for s in heard:
        y=clean(s)
        bank.update({y[i:i+n] for i in range(len(y)-4) for n in range(5,min(14,len(y)-i)+1)})
    clocks=[]
    alpha=tracks[0].alphabet
    veto={alpha.codes[k] for k in ('bu','mei','bie','fou') if k in alpha.codes}
    for tr,(rate,pad,_) in zip(tracks,(ORIGINAL,*PHASES)):
        active=[e for e in tr.events if lo-220<=round((moment(e)-pad)*rate/16)<=hi+330]
        if any(e.phone in veto and e.probability>.43 for e in active):
            return
        clocks.append(active)
    def support(path,ph):
        n=len(ph)
        ids=tuple(v.phone for v in path)
        for pos in range(len(path)-n+1):
            if ids[pos:pos+n]!=ph:
                continue
            qs=[v.probability for v in path[pos:pos+n]]
            if min(qs)>=.35 and sum(qs)>=.76*n:
                return 1
        return 0
    approved=[]
    for t,votes in bank.items():
        if (not permitted(t) or t in base or votes<6 or
                t[0] in '个的着们了所么' or t[-1] in '的着个那这所之' or
                any(side and bank[side]>=.85*votes for side in
                    (t+c for c in set(''.join(heard)) if '一'<=c<='鿿' and len(t)<14))):
            continue
        ph=alpha.phones(t)
        n=len(ph)
        if len(t)!=n or -1 in ph or LATIN in ph:
            continue
        if near_original(t,base,heard):
            continue
        confirmed=sum(support(path,ph) for path in clocks)
        full=sum(clean(s)==t or t+'。' in s or t+'，' in s for s in heard)
        if not full or n<7 and votes<8 or not single_clause(t,heard,max(5,votes-2)):
            continue
        if confirmed>=4 and votes>=7:
            approved.append((n*3+votes+confirmed,votes,confirmed,t))
        elif n>=8 and full>=4 and local:
            # A window may retain a final syllable that the stronger voice
            # masks in a full decode. Never extend a fragment from text.
            prefix=sum(support(path,ph[:-1]) for path in clocks)
            if prefix>=4 and any(support(tr.events,ph) for tr in local()):
                approved.append((n*3+votes+prefix,votes,prefix,t))
    if approved:
        _,votes,proof,t=max(approved)
        return dict(excerpt=t,excerptViews=votes,excerptPhones=proof)


def review(tracks,text,wave,recognizer,*,full=False,terms=(),editor=None):
    ms=len(wave)//32
    mark=check(tracks,text,ms)
    if mark and full and not terms and not SENSITIVE.search(text):
        event=locate(tracks,text,ms)
        lo,hi=event['lo'],event['hi']
        if 220<=hi-lo<=4000:
            clips=list(pieces(wave,lo,hi))
            heard=[recognizer.decode(c) for c in clips]
            mark['windows']=len(heard)
            extra=[]
            def local():
                if not extra and editor:
                    extra.extend(editor.shifted(recognizer.models,clips))
                return extra
            mark.update(corroborate(tracks,text,lo,hi,heard,local) or {})
    return mark
