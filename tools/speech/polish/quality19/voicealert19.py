"""Time-only warnings for substantial local disagreements, never repairs.

If the full sentence is unreliable, two whole renders must disagree
with it in a common, anchored four-character stretch. A trailing clause
needs redecodes with different spectra. A swallowed predicate also has
to line up with an extra weak CTC event. Candidate text stays local.
"""
from audio18 import LITERAL,clean
from listen19 import moment
import re
import numpy as np
from retakecheck19 import BARRIERS
from collections import Counter
import retake19 as rt
from relisten19 import mute

STOP=re.compile(r'[A-Za-z0-9@/#%《》“”「」『』:：]|报价|密码|医疗|姓名|账号|账户|地址|住址|原文|证据|合同|口误|逐字|不要改|保留')
BROKEN=re.compile(r'(?:其实|我也|那我|根本|就是|我|我们|你|他|她|大家|怎么|总是|经常|还|都|本来|也)?(?:不|没|是|要|可以|应该|没有|觉得很|一个很|就会|一点都|按照|主要是|只不过)$')


def energy(raw,lo,hi):
    frames=np.frombuffer(raw,'<i2').astype('f')
    frames=frames[:len(frames)//320*320].reshape(-1,320)
    rms=np.sqrt((frames*frames).mean(1))
    q=np.percentile(rms,85)
    if q<45:return
    part=rms[max(0,lo//20):hi//20]
    if len(part)<7:return
    return tuple(np.quantile(part/q,[.2,.5,.8]))


def spots(u,q,text):
    if (u is None or not q or not u.events or getattr(u,'simultaneous',None) is None
            or LITERAL.search(text) or STOP.search(text) or not re.fullmatch('[一-鿿，。！？、,?! ]+',text)
            or len(text)>102):return
    x=clean(text)
    n=len(x)
    ms=len(q)//32
    if not 4<=n<=84 or not 950<=ms<=15900:return
    tokens,_,steps=u.hypotheses(text)
    if len(tokens)!=n:return
    quality=len(steps)/n
    route=dict(steps)
    events=u.events
    if (quality<.56 and ms<=4100 and n<=18 and 2.6<=n*1000/ms<=7.8 and len(events)>=.74*n
            and len(events)<=1.65*n and len(steps)>=2 and sum(e.probability>=.66 for e in events)>=2):
        data=energy(q,0,ms)
        if data and data[1]>=.21:yield 'unclear',0,ms,0
    if quality<.71:return
    if n>=6 and n-1 in route and n-2 in route and n-3 in route:
        l,h=route[n-3],route[n-1]
        b=moment(events[h])//16
        a=moment(events[l])//16
        if (h==len(events)-1 and h==l+2 and 415<=ms-b<=1290 and events[h].probability<.65 and
                735<=ms-a<=2120 and events[l].probability>.67 and not re.search(r'[？?]$',text)):
            stats=energy(q,b+80,ms)
            side=u.simultaneous[b//80:,:2]
            if stats and side.size and side.max()<.65 and stats[1]>=.19 and stats[2]>=.32:
                yield 'trailing',a,ms,n-2
    if n<10 or quality<.81:return
    for (i,l),(j,h)in zip(steps,steps[1:]):
        if not(2<=i<=n-5 and j==i+1 and h==l+2 and min(events[l].probability,events[h].probability)>.67):continue
        a,b=moment(events[l])//16,moment(events[h])//16
        if not 405<=b-a<=1120 or events[l+1].probability<.3:continue
        left=tokens[i].end;right=tokens[j].start
        if text[left:right] not in ('，',',','。') or not BROKEN.search(x[:i+1]):continue
        if np.max(u.simultaneous[a//80:b//80+1,:2])>.3:continue
        stats=energy(q,a+100,b-70)
        if stats and stats[1]<.18 and stats[2]>=.025:yield 'faint',a,b,j

def amplify(q,lo,hi):
    left=16*(lo+105)
    right=16*(hi-85)
    s=np.frombuffer(q,'<i2').astype('f')
    piece=s[left:right]
    if len(piece)<1024:return
    rise=np.ones(len(piece),'f')
    rise[:480]=np.linspace(0,1,480)
    rise[-480:]=np.linspace(1,0,480)
    s[left:right]=29000*np.tanh(piece*(1+6*rise)/29000)
    return np.rint(s).astype('<i2').tobytes()


def odd(x,other,n):
    return {other[i:i+n] for i in range(len(other)-n+1) if other[i:i+n] not in x}


def compare(rec,x,pcm,item):
    kind,a,b,pos=item
    if kind=='unclear':
        # Reject a confidently repeated short utterance. Multiple new,
        # mutually consistent characters are needed on a real anchor.
        plans=(('plain',1.,'pitch',350,490),rt.UP,rt.GAIN,rt.DOWN,rt.RELAX)
        diffs=Counter()
        for plan in plans:
            s=clean(rec.mandarin(rt.render(pcm,plan)))
            if s==x:return
            if not re.fullmatch('[一-鿿]{4,24}',s) or len(s)<len(x)-1:continue
            if not any(x[i:i+2] in s for i in range(len(x)-1)):continue
            # Demand a genuinely new unit in addition to a new splice.
            added=odd(x,s,4)
            diffs.update({g for g in added if any(c not in x for c in g)
                          and len(set(g))>=3 and sum(1 for c in g if c not in x)>=2})
        return max(diffs.values(),default=0) if max(diffs.values(),default=0)>=2 else 0
    if kind=='trailing':
        votes=Counter()
        anchor=x[pos-3:pos]
        plans=(rt.GAIN,rt.UP,rt.RISE,rt.SLOW,rt.WIDE,rt.RELAX)
        for plan in plans:
            sample=rt.render(pcm,plan)
            if not sample:continue
            y=clean(rec.mandarin(sample))
            if y.count(anchor)!=1:continue
            suffix=y.split(anchor)[1]
            if (3<=len(suffix)<=6 and not any(word in x for word in (suffix[:2],suffix[-2:]))
                    and re.fullmatch('[一-鿿]+',suffix)):
                votes[suffix]+=1
        if not votes:return
        term,total=votes.most_common(1)[0]
        if total<3:return
        mask=mute(pcm,a+85,b)
        if term in clean(rec.mandarin(rt.render(mask,rt.GAIN))):return
        return total
    if kind=='faint':
        start=max(a-2290,0)
        altered=amplify(pcm[start*32:b*32],a-start,b-start)
        if not altered:return
        anchor=x[pos-4:pos]
        answers=Counter()
        onsets=Counter()
        for plan in (rt.LOCAL,rt.EDGE,rt.GAIN,rt.SLOW):
            sample=rt.render(altered,plan)
            if not sample:continue
            z=clean(rec.mandarin(sample))
            if z.count(anchor)!=1:continue
            tail=z.split(anchor)[1]
            if not re.fullmatch('[一-鿿]{1,6}',tail) or re.search('[嗯呃啊唉诶哎哦]',tail):continue
            # The boundary is the onset of the right anchor. A local
            # decode can include the first syllable of that anchor.
            if tail.endswith(x[pos]) and len(tail)>2:tail=tail[:-1]
            onsets[tail[0]]+=1
            if 2<=len(tail)<=5 and tail not in x:answers[tail]+=1
        if not answers:return
        term,total=answers.most_common(1)[0]
        if total<2 or onsets[term[0]]<3:return
        # Suppress the entire event. Silencing the quiet tail alone can
        # leave enough of the onset to produce a premature completion.
        against=mute(pcm[start*32:b*32],a-start+30,b-start-70)
        for plan in (rt.LOCAL,rt.EDGE):
            if term in clean(rec.mandarin(rt.render(against,plan))):return
        return total


def check(rec,text,state,trace):
    if (not hasattr(rec,'mandarin') or not state or
            any(trace.get(k) for k in (*BARRIERS,'reviewMs','manual'))):
        return
    pcm=state.get('pcm')
    areas=list(spots(state.get('track'),pcm,text))
    if len(areas)!=1:return
    item=areas[0]
    votes=compare(rec,clean(text),pcm,item)
    if not votes:return
    kind,a,b,_=item
    return dict(trace,detected=1,manual=1,possibleMulti=1,review=1,gapReview=1,
                reviewMs=[max(0,a-280),min(len(pcm)//32,b+330)],
                acousticAmbiguity=kind,voiceCheck=1,variantVotes=votes)

